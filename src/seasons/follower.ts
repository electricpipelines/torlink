import { EventEmitter } from "node:events";
import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import type { CopyQueue } from "../copy/queue";
import type { DownloadQueue } from "../download/queue";
import { tpbTv } from "../sources/piratebay";
import { HttpError, NetworkError, RETRY_STATUS } from "../util/net";
import type { SearchOptions, TorrentResult } from "../sources/types";
import { SeasonStorage } from "./persist";
import { matchEpisode, normalizeShow, validateSeasonInput, type FollowedSeason, type SeasonInput } from "./types";

export const SEASON_INTERVAL_MS = 15 * 60 * 1000;
const SEARCH_TIMEOUT_MS = 45_000;

export interface FollowerDeps {
  queue: Pick<DownloadQueue, "getItems" | "getHistory" | "getSeeds" | "add">;
  getDownloadDir: () => string;
  getCopyJobs: () => { id: string; name: string }[];
  storage: Pick<SeasonStorage, "load" | "save">;
  search: (query: string, opts: SearchOptions) => Promise<TorrentResult[]>;
  // How long after an episode's first matching upload to wait before picking
  // the most-seeded release. The first release of an episode is rarely the
  // one the swarm ends up preferring.
  waitMs: number;
}

// An episode with matching releases that is still inside the wait window.
export interface WaitingEpisode {
  episode: number;
  pickAt: number;
}

export function createSeasonFollower(queue: DownloadQueue, copy: CopyQueue, getDownloadDir: () => string, waitHours: number): SeasonFollower {
  return new SeasonFollower({ queue, getDownloadDir, getCopyJobs: () => copy.getJobs(), storage: new SeasonStorage(),
    search: tpbTv.search, waitMs: waitHours * 60 * 60 * 1000 });
}

// The source was unreachable or overloaded. The next scheduled check is the
// retry; anything else (bad data, storage) pauses the follow.
function isTransient(error: unknown, timedOut: boolean): boolean {
  return timedOut || error instanceof NetworkError || (error instanceof HttpError && RETRY_STATUS.has(error.status));
}

export class SeasonFollower extends EventEmitter {
  private items: FollowedSeason[];
  private timer: ReturnType<typeof setInterval> | undefined;
  private running = new Map<string, AbortController>();
  private waiting = new Map<string, WaitingEpisode[]>();
  private stopped = false;
  fatalError: string | undefined;

  constructor(private deps: FollowerDeps) {
    super();
    this.items = deps.storage.load();
  }

  isChecking(id: string): boolean { return this.running.has(id); }

  get waitMs(): number { return this.deps.waitMs; }

  // From the latest check only; not persisted, since the wait is measured
  // from upload times the source reports on every search.
  waitingFor(id: string): WaitingEpisode[] { return this.waiting.get(id) ?? []; }

  list(): FollowedSeason[] { return structuredClone(this.items); }

  private commit(items: FollowedSeason[]): void {
    this.deps.storage.save(items);
    this.items = items;
    this.emit("update");
  }

  private change(id: string, update: (item: FollowedSeason) => void): void {
    const items = this.list();
    const item = items.find((s) => s.id === id);
    if (!item) throw new Error("Followed season no longer exists.");
    update(item);
    this.commit(items);
  }

  add(input: SeasonInput): string {
    validateSeasonInput(input);
    if (this.fatalError) throw new Error(this.fatalError);
    if (this.items.length >= 100) throw new Error("You can follow up to 100 seasons.");
    if (this.items.some((s) => normalizeShow(s.show) === normalizeShow(input.show) && s.season === input.season))
      throw new Error("This season is already followed. Remove it before changing its settings.");
    const id = randomUUID();
    this.commit([...this.list(), { ...input, id, status: "active", addedAt: Date.now(), episodes: [] }]);
    void this.runNow(id);
    return id;
  }

  remove(id: string): void {
    this.running.get(id)?.abort();
    this.waiting.delete(id);
    this.commit(this.list().filter((s) => s.id !== id));
  }

  togglePause(id: string): void {
    if (this.fatalError) throw new Error(this.fatalError);
    this.running.get(id)?.abort();
    this.waiting.delete(id);
    this.change(id, (s) => {
      s.status = s.status === "active" ? "paused" : "active";
      delete s.lastError;
      delete s.lastRunAt;
    });
    if (!this.running.has(id)) void this.runNow(id);
  }

  start(): void {
    if (this.timer) return;
    if (this.fatalError) throw new Error(this.fatalError);
    this.stopped = false;
    const tick = (): void => {
      for (const item of this.items) {
        if (item.status === "active" && (item.lastRunAt === undefined || Date.now() - item.lastRunAt >= SEASON_INTERVAL_MS))
          void this.runNow(item.id);
      }
    };
    this.timer = setInterval(tick, 60_000);
    this.timer.unref();
    tick();
  }

  suspend(): void {
    this.stopped = true;
    clearInterval(this.timer);
    this.timer = undefined;
    for (const ctrl of this.running.values()) ctrl.abort();
  }

  private known() {
    return [...this.deps.queue.getItems(), ...this.deps.queue.getHistory(), ...this.deps.queue.getSeeds(), ...this.deps.getCopyJobs()];
  }

  async runNow(id: string): Promise<void> {
    const item = this.items.find((s) => s.id === id);
    if (!item || item.status !== "active" || this.running.has(id) || this.stopped || this.fatalError) return;
    const ctrl = new AbortController();
    this.running.set(id, ctrl);
    const current = (): boolean => !ctrl.signal.aborted && !this.stopped &&
      this.items.some((s) => s.id === id && s.status === "active");
    let timeout: ReturnType<typeof setTimeout> | undefined;
    let abortSearch: (() => void) | undefined;
    let timedOut = false;
    try {
      this.change(id, (s) => { s.lastRunAt = Date.now(); delete s.lastError; });
      const dir = this.deps.getDownloadDir();
      if (!dir) throw new Error("Download folder is required.");
      await fs.mkdir(dir, { recursive: true });
      if (!current()) return;

      // Persist the intent before queueing. A crash before queue.add leaves a
      // pending intent which is resumed next run, without picking another release.
      const enqueuePending = (): void => {
        const pending = this.items.find((s) => s.id === id)!.episodes.filter((e) => e.state === "pending");
        for (const entry of pending) {
          if (!current()) return;
          if (!this.known().some((k) => k.id === entry.id || matchEpisode(k.name, item, false) === entry.episode)) {
            this.deps.queue.add({ id: entry.id, name: entry.name, magnet: entry.magnet,
              source: "tpb-tv", sizeBytes: entry.sizeBytes }, dir);
          }
          this.change(id, (s) => { s.episodes.find((e) => e.episode === entry.episode)!.state = "queued"; });
        }
      };
      enqueuePending();

      // TPB indexes S02 and S02E01 as distinct words. A season-only query
      // finds packs, not episode releases. Search the title for newly released
      // episodes, plus the earliest missing episode to catch older releases
      // even when a long-running show's broad results reach the source cap.
      const recorded = new Set(this.items.find((s) => s.id === id)!.episodes.map((e) => e.episode));
      for (const known of this.known()) {
        const episode = matchEpisode(known.name, item, false);
        if (episode !== null) recorded.add(episode);
      }
      let next = item.startingEpisode;
      while (recorded.has(next) && next <= 999) next++;
      const queries = [item.show];
      if (next <= 999) queries.push(`${item.show} S${String(item.season).padStart(2, "0")}E${String(next).padStart(2, "0")}${item.quality === "any" ? "" : ` ${item.quality}`}`);
      const aborted = new Promise<never>((_, reject) => {
        abortSearch = () => reject(new Error("Season search cancelled."));
        ctrl.signal.addEventListener("abort", abortSearch, { once: true });
      });
      const deadline = new Promise<never>((_, reject) => {
        timeout = setTimeout(() => { timedOut = true; reject(new Error("Season search timed out after 45 seconds.")); ctrl.abort(); }, SEARCH_TIMEOUT_MS);
        timeout.unref();
      });
      const searches = Promise.all(queries.map((query) => this.deps.search(query, { signal: ctrl.signal })));
      const results = (await Promise.race([searches, deadline, aborted])).flat();
      if (!current()) return;
      const candidates = new Map<number, { best: TorrentResult; firstUploadMs: number }>();
      for (const result of results) {
        const episode = matchEpisode(result.name, item);
        if (episode === null) continue;
        if (!/^[a-f0-9]{40}$/.test(result.infoHash) ||
            !result.magnet.startsWith("magnet:?") || result.magnet.length > 16000 ||
            new URL(result.magnet).searchParams.get("xt") !== `urn:btih:${result.infoHash}` ||
            result.source !== "tpb-tv" || !Number.isFinite(result.sizeBytes) || result.sizeBytes < 0 ||
            !Number.isFinite(result.seeders) || result.name.length > 2000 ||
            typeof result.added !== "number" || !Number.isFinite(result.added) || result.added <= 0)
          throw new Error("Source returned an invalid episode torrent.");
        const previous = candidates.get(episode);
        const firstUploadMs = result.added * 1000;
        if (!previous) candidates.set(episode, { best: result, firstUploadMs });
        else {
          if (result.seeders > previous.best.seeders) previous.best = result;
          previous.firstUploadMs = Math.min(previous.firstUploadMs, firstUploadMs);
        }
      }
      const now = Date.now();
      const waiting: WaitingEpisode[] = [];
      for (const [episode, { best: candidate, firstUploadMs }] of [...candidates].sort(([a], [b]) => a - b)) {
        if (!current()) return;
        if (this.items.find((s) => s.id === id)!.episodes.some((e) => e.episode === episode)) continue;
        const known = this.known().some((k) => k.id === candidate.infoHash || matchEpisode(k.name, item, false) === episode);
        // Already downloaded by hand: record it now, nothing to choose.
        if (!known && now - firstUploadMs < this.deps.waitMs) {
          waiting.push({ episode, pickAt: firstUploadMs + this.deps.waitMs });
          continue;
        }
        this.change(id, (s) => { s.episodes.push({ episode, id: candidate.infoHash,
          name: candidate.name, magnet: candidate.magnet, sizeBytes: candidate.sizeBytes,
          state: known ? "queued" : "pending" }); });
        enqueuePending();
      }
      if (current()) this.waiting.set(id, waiting);
    } catch (error) {
      // Cancellation from pause/remove/quit is intentional. A timeout still
      // reports an error; transport or storage failures never switch sources.
      if ((ctrl.signal.aborted && !timedOut) || this.stopped || !this.items.some((s) => s.id === id && s.status === "active")) return;
      const message = error instanceof Error ? error.message : String(error);
      const transient = isTransient(error, timedOut);
      try {
        this.change(id, (s) => { if (!transient) s.status = "paused"; s.lastError = message; });
      } catch (storageError) {
        this.fatalError = `Season monitoring stopped: ${String(storageError)}`;
        this.suspend();
        this.emit("update");
      }
    } finally {
      clearTimeout(timeout);
      if (abortSearch) ctrl.signal.removeEventListener("abort", abortSearch);
      ctrl.abort();
      this.running.delete(id);
      this.emit("update");
    }
  }
}
