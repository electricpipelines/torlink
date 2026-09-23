import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { SeasonFollower, SEASON_INTERVAL_MS, type FollowerDeps } from "./follower";
import { SeasonStorage } from "./persist";
import { matchEpisode, validateSeasonInput, type SeasonInput } from "./types";
import type { TorrentResult } from "../sources/types";

const input: SeasonInput = { show: "Example Show", season: 2, startingEpisode: 3, quality: "1080p" };
const temporary: string[] = [];
const followers: SeasonFollower[] = [];
afterEach(() => { followers.splice(0).forEach((f) => f.suspend()); temporary.splice(0).forEach((p) => rmSync(p, { recursive: true, force: true })); vi.useRealTimers(); });

function torrent(episode: number, id = episode, seeders = 10): TorrentResult {
  const hash = id.toString(16).padStart(40, "0");
  return { infoHash: hash, name: `Example.Show.S02E${String(episode).padStart(2, "0")}.1080p.WEB`,
    magnet: `magnet:?xt=urn:btih:${hash}`, sizeBytes: 100, seeders, leechers: 0, source: "tpb-tv" };
}

function setup(search: FollowerDeps["search"] = async () => []) {
  const dir = mkdtempSync(path.join(os.tmpdir(), "torlink-seasons-")); temporary.push(dir);
  const storage = new SeasonStorage(path.join(dir, "seasons.json"));
  const known: { id: string; name: string }[] = [];
  const add = vi.fn((entry: { id: string; name: string }) => { known.push(entry); });
  const queue = { getItems: () => known, getSeeds: () => [], getHistory: () => [], add } as unknown as FollowerDeps["queue"];
  const deps = { storage, queue, getDownloadDir: () => dir, getCopyJobs: () => [], search };
  const follower = new SeasonFollower(deps); followers.push(follower);
  return { follower, deps, storage, add, known, dir };
}
async function idle(follower: SeasonFollower) {
  await vi.waitFor(() => expect(follower.list()[0]?.lastRunAt).toBeDefined());
  // runNow serializes per season; use the completed update, not elapsed time.
  await vi.waitFor(() => expect(follower.list().some((s) => follower.isChecking(s.id))).toBe(false));
}

describe("episode matching and validation", () => {
  it.each(["Example.Show.S02E03.1080p.WEB", "Example Show - s2e3 1080p"])('matches %s', (name) => {
    expect(matchEpisode(name, input)).toBe(3);
  });
  it.each(["Other Show S02E03 1080p", "Example Show US S02E03 1080p", "Example Show S01E03 1080p",
    "Example Show S02E02 1080p", "Example Show S02E03 720p", "Example Show S02 Complete 1080p",
    "Example Show S02E03E04 1080p", "Example Show S02E03-E04 1080p", "Example Show S02E03-04 1080p",
    "Example Show S02E03 S02E04 1080p", "Example Show S02E0300 1080p"])("rejects %s", (name) => {
    expect(matchEpisode(name, input)).toBeNull();
  });
  it.each([{ show: "" }, { show: "x".repeat(121) }, { show: "bad\x1btitle" }, { season: 0 },
    { season: 1.5 }, { startingEpisode: 1000 }, { quality: "4k" }])("rejects invalid settings %j", (over) => {
    expect(() => validateSeasonInput({ ...input, ...over } as SeasonInput)).toThrow();
  });
});

describe("season following", () => {
  it("searches the title and next missing episode, even when broad results omit it", async () => {
    const search = vi.fn(async (query: string) => query.includes("S02E03") ? [torrent(3)] : []);
    const { follower, add } = setup(search);
    const id = follower.add(input); await idle(follower);
    expect(search.mock.calls.map(([query]) => query)).toEqual(["Example Show", "Example Show S02E03 1080p"]);
    expect(add).toHaveBeenCalledTimes(1);
    await follower.runNow(id);
    expect(search.mock.calls.at(-1)?.[0]).toBe("Example Show S02E04 1080p");
    expect(add).toHaveBeenCalledTimes(1);
  });
  it("downloads each new episode once across repeated checks, later releases, and restart", async () => {
    let results = [torrent(3, 30, 1), torrent(3, 31, 20), torrent(4), torrent(2), { ...torrent(5), name: "Other S02E05 1080p" }];
    const { follower, deps, add } = setup(async () => results);
    const id = follower.add(input); await idle(follower);
    expect(add.mock.calls.map(([r]) => r.id)).toEqual([torrent(3, 31).infoHash, torrent(4).infoHash]);
    expect(follower.list()[0]?.status).toBe("active");
    results = [torrent(3, 32, 99), torrent(4, 41), torrent(5)];
    await follower.runNow(id);
    expect(add).toHaveBeenCalledTimes(3);
    follower.suspend();
    const restarted = new SeasonFollower(deps); followers.push(restarted);
    await restarted.runNow(id);
    expect(add).toHaveBeenCalledTimes(3);
    expect(restarted.list()[0]?.episodes.map((e) => e.episode)).toEqual([3, 4, 5]);
  });
  it("recognizes an episode already in the queue under another release hash and quality", async () => {
    const { follower, known, add } = setup(async () => [torrent(3), torrent(4)]);
    known.push({ id: torrent(3, 999).infoHash, name: "Example Show S02E03 720p" });
    follower.add(input); await idle(follower);
    expect(add).toHaveBeenCalledTimes(1);
    expect(add.mock.calls[0]![0].id).toBe(torrent(4).infoHash);
  });
  it.each(["pause", "remove", "quit"])("does not enqueue when %s happens during a search", async (action) => {
    let finish!: (results: TorrentResult[]) => void;
    const search = vi.fn(() => new Promise<TorrentResult[]>((resolve) => { finish = resolve; }));
    const { follower, add } = setup(search);
    const id = follower.add(input);
    await vi.waitFor(() => expect(search).toHaveBeenCalled());
    if (action === "pause") follower.togglePause(id);
    if (action === "remove") follower.remove(id);
    if (action === "quit") follower.suspend();
    finish([torrent(3)]);
    await vi.waitFor(() => expect(follower.isChecking(id)).toBe(false));
    expect(add).not.toHaveBeenCalled();
  });
  it("persists pause across restart and resumes on request", async () => {
    const { follower, deps, add } = setup(async () => []);
    const id = follower.add(input); await idle(follower);
    follower.togglePause(id); follower.suspend();
    const restarted = new SeasonFollower({ ...deps, search: async () => [torrent(3)] }); followers.push(restarted);
    await restarted.runNow(id); expect(add).not.toHaveBeenCalled();
    restarted.togglePause(id); await idle(restarted);
    expect(add).toHaveBeenCalledTimes(1);
  });
  it("pauses and exposes source failures without another source or empty-result substitution", async () => {
    const { follower, add } = setup(async () => { throw new Error("HTTP 503"); });
    follower.add(input); await idle(follower);
    expect(follower.list()[0]).toMatchObject({ status: "paused", lastError: "HTTP 503" });
    expect(add).not.toHaveBeenCalled();
  });
  it("rejects a magnet whose hash does not match the selected episode", async () => {
    const { follower, add } = setup(async () => [{ ...torrent(3), magnet: torrent(4).magnet }]);
    follower.add(input); await idle(follower);
    expect(follower.list()[0]).toMatchObject({ status: "paused", lastError: "Source returned an invalid episode torrent." });
    expect(add).not.toHaveBeenCalled();
  });
  it("times out even if a provider ignores cancellation", async () => {
    const search = vi.fn(() => new Promise<TorrentResult[]>(() => {}));
    const { follower, add } = setup(search);
    vi.useFakeTimers();
    const id = follower.add(input);
    await vi.waitFor(() => expect(search).toHaveBeenCalled());
    await vi.advanceTimersByTimeAsync(45_000);
    expect(follower.list()[0]).toMatchObject({ status: "paused", lastError: "Season search timed out after 45 seconds." });
    expect(follower.isChecking(id)).toBe(false);
    expect(add).not.toHaveBeenCalled();
  });
  it("fails closed on corrupt storage and on failed writes", () => {
    const { storage, dir, follower, add } = setup();
    writeFileSync(path.join(dir, "seasons.json"), "not json");
    expect(() => storage.load()).toThrow();
    vi.spyOn(storage, "save").mockImplementation(() => { throw new Error("disk full"); });
    expect(() => follower.add(input)).toThrow("disk full");
    expect(follower.list()).toEqual([]);
    expect(add).not.toHaveBeenCalled();
  });
  it("stops all monitoring if episode state cannot be persisted", async () => {
    const { follower, storage, add } = setup(async () => [torrent(3)]);
    const save = storage.save.bind(storage);
    vi.spyOn(storage, "save").mockImplementation((items) => {
      if (items[0]?.episodes.length || items[0]?.lastError) throw new Error("disk full");
      save(items);
    });
    follower.add(input); await idle(follower);
    expect(follower.fatalError).toContain("disk full");
    expect(add).not.toHaveBeenCalled();
    expect(storage.load()[0]?.episodes).toEqual([]);
  });
  it("resumes a durable pending enqueue after interruption", async () => {
    const { follower, storage, add, deps } = setup(async () => [torrent(3)]);
    add.mockImplementationOnce(() => { throw new Error("queue unavailable"); });
    const id = follower.add(input); await idle(follower);
    expect(storage.load()[0]?.episodes[0]?.state).toBe("pending");
    follower.suspend();
    const restarted = new SeasonFollower(deps); followers.push(restarted);
    restarted.togglePause(id); await idle(restarted);
    expect(storage.load()[0]?.episodes[0]?.state).toBe("queued");
    expect(add).toHaveBeenCalledTimes(2);
  });
  it("uses the fifteen-minute timer and stops it on suspend", async () => {
    const search = vi.fn(async () => []);
    const { follower } = setup(search);
    follower.add(input); await idle(follower);
    vi.useFakeTimers(); follower.start();
    await vi.advanceTimersByTimeAsync(SEASON_INTERVAL_MS - 60_000);
    expect(search).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(60_000);
    vi.useRealTimers(); await idle(follower);
    expect(search).toHaveBeenCalledTimes(4);
    follower.suspend(); vi.useFakeTimers();
    await vi.advanceTimersByTimeAsync(SEASON_INTERVAL_MS);
    expect(search).toHaveBeenCalledTimes(4);
  });
});
