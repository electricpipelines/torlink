import { EventEmitter } from "node:events";
import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import { getSource, SOURCES } from "../sources/registry";
import type { SearchOptions, SourceGroup, SourceId, TorrentResult } from "../sources/types";
import type { DownloadQueue } from "../download/queue";
import { saveSchedules, saveSchedulesSync } from "./persist";
import type { Schedule } from "./types";

// A schedule re-runs its search this often until it is satisfied.
export const SCHEDULE_INTERVAL_MS = 15 * 60 * 1000;

// The sweep that finds due schedules. Fine-grained so a 15-minute deadline is
// honored to within a minute, and so schedules restored mid-interval fire on
// their remembered clock instead of a fresh one.
const SWEEP_MS = 60 * 1000;

const SEARCH_TIMEOUT_MS = 45_000;

// The result a schedule downloads: the healthiest first — same default order
// the results view uses (seeders, then recency).
export function pickCandidate(results: TorrentResult[]): TorrentResult | null {
  if (results.length === 0) return null;
  return [...results].sort((a, b) => {
    if (b.seeders !== a.seeders) return b.seeders - a.seeders;
    return (b.added ?? 0) - (a.added ?? 0);
  })[0]!;
}

// The sources an "any" schedule polls: every source feeding the category (the
// same set the category tab searches).
export function sourcesForGroup(group: SourceGroup | "all"): SourceId[] {
  if (group === "all") return SOURCES.map((s) => s.id);
  return SOURCES.filter((s) => s.groups?.includes(group)).map((s) => s.id);
}

// Cross-source dedupe, same rule the results view uses: one row per infohash,
// keeping whichever sighting reports the most seeders.
export function dedupeByHash(list: TorrentResult[]): TorrentResult[] {
  const byHash = new Map<string, TorrentResult>();
  for (const r of list) {
    const existing = byHash.get(r.infoHash);
    if (!existing || r.seeders > existing.seeders) byHash.set(r.infoHash, r);
  }
  return [...byHash.values()];
}

// Satisfied only by something NEW: a candidate already downloading, seeding,
// or in history leaves the schedule active until the search surfaces a fresh
// first result (e.g. next week's episode).
export function alreadyKnown(queue: DownloadQueue, infoHash: string): boolean {
  if (queue.has(infoHash)) return true;
  if (queue.getSeed(infoHash)) return true;
  return queue.getHistory().some((h) => h.id === infoHash);
}

export function scheduleDue(s: Schedule, now: number): boolean {
  if (s.status !== "active") return false;
  if (!s.lastRunAt) return true;
  return now - s.lastRunAt >= SCHEDULE_INTERVAL_MS;
}

export interface SchedulerDeps {
  queue: DownloadQueue;
  getDownloadDir: () => string;
  // Injection seam for tests; production resolves through the source registry.
  search?: (source: SourceId, query: string, opts?: SearchOptions) => Promise<TorrentResult[]>;
}

function registrySearch(
  source: SourceId,
  query: string,
  opts?: SearchOptions,
): Promise<TorrentResult[]> {
  return getSource(source).search(query, opts);
}

/**
 * Scheduled searches: each active schedule re-runs its query against its
 * chosen source every 15 minutes and downloads the first (healthiest) result
 * that isn't already downloaded. Enqueueing one download satisfies the
 * schedule; a satisfied schedule stays listed (dim) until removed.
 */
export class Scheduler extends EventEmitter {
  private schedules = new Map<string, Schedule>();
  private sweep: ReturnType<typeof setInterval> | null = null;
  private running = new Set<string>();

  constructor(private deps: SchedulerDeps) {
    super();
  }

  list(): Schedule[] {
    return [...this.schedules.values()].sort((a, b) => b.addedAt - a.addedAt);
  }

  get activeCount(): number {
    let n = 0;
    for (const s of this.schedules.values()) if (s.status === "active") n++;
    return n;
  }

  add(input: { query: string; group: SourceGroup | "all"; source: SourceId | "any" }): Schedule {
    const s: Schedule = {
      id: randomUUID(),
      query: input.query,
      group: input.group,
      source: input.source,
      status: "active",
      addedAt: Date.now(),
    };
    this.schedules.set(s.id, s);
    this.changed();
    void this.persist();
    // First attempt right away; the interval only paces the retries.
    void this.run(s.id);
    return s;
  }

  remove(id: string): void {
    if (!this.schedules.delete(id)) return;
    this.changed();
    void this.persist();
  }

  runNow(id: string): void {
    const s = this.schedules.get(id);
    if (!s || s.status !== "active") return;
    void this.run(id);
  }

  restore(records: Schedule[]): void {
    for (const r of records) this.schedules.set(r.id, r);
    this.changed();
  }

  // Sweep for due schedules once a minute; lastRunAt persists, so a restart
  // resumes the 15-minute cadence instead of resetting it.
  start(): void {
    if (this.sweep) return;
    const tick = (): void => {
      const now = Date.now();
      for (const s of this.schedules.values()) {
        if (scheduleDue(s, now)) void this.run(s.id);
      }
    };
    tick();
    this.sweep = setInterval(tick, SWEEP_MS);
    this.sweep.unref();
  }

  suspend(): void {
    if (this.sweep) {
      clearInterval(this.sweep);
      this.sweep = null;
    }
    this.persistSync();
  }

  private async run(id: string): Promise<void> {
    const s = this.schedules.get(id);
    if (!s || s.status !== "active" || this.running.has(id)) return;
    this.running.add(id);
    s.lastRunAt = Date.now();

    try {
      const ctrl = new AbortController();
      const timeout = setTimeout(() => ctrl.abort(), SEARCH_TIMEOUT_MS);
      timeout.unref();
      const search = this.deps.search ?? registrySearch;
      const sourceIds = s.source === "any" ? sourcesForGroup(s.group) : [s.source];
      let results: TorrentResult[];
      try {
        // Sources fail independently (sites go down); a run only errors when
        // every source it polled failed.
        const settled = await Promise.allSettled(
          sourceIds.map((id) => search(id, s.query, { signal: ctrl.signal })),
        );
        const ok = settled.filter(
          (r): r is PromiseFulfilledResult<TorrentResult[]> => r.status === "fulfilled",
        );
        if (ok.length === 0 && settled.length > 0) {
          const first = settled[0] as PromiseRejectedResult;
          throw first.reason instanceof Error ? first.reason : new Error(String(first.reason));
        }
        results = dedupeByHash(ok.flatMap((r) => r.value));
      } finally {
        clearTimeout(timeout);
      }
      s.lastError = undefined;

      const candidate = pickCandidate(results);
      // No result, or the top result is already ours: stay active, try again
      // next interval.
      if (!candidate || alreadyKnown(this.deps.queue, candidate.infoHash)) return;

      const dir = this.deps.getDownloadDir();
      await fs.mkdir(dir, { recursive: true }).catch(() => {});
      this.deps.queue.add(
        {
          id: candidate.infoHash,
          name: candidate.name,
          magnet: candidate.magnet,
          source: candidate.source,
          sizeBytes: candidate.sizeBytes,
        },
        dir,
      );
      s.status = "satisfied";
      s.satisfiedBy = candidate.infoHash;
      s.satisfiedName = candidate.name;
      s.satisfiedAt = Date.now();
      this.emit("satisfied", { ...s });
    } catch (e) {
      s.lastError = e instanceof Error ? e.message : String(e);
    } finally {
      this.running.delete(id);
      this.changed();
      void this.persist();
    }
  }

  private changed(): void {
    this.emit("update");
  }

  private persist(): Promise<void> {
    return saveSchedules(this.list()).catch(() => {});
  }

  persistSync(): void {
    saveSchedulesSync(this.list());
  }
}
