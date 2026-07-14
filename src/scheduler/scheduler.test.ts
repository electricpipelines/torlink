import { describe, it, expect, vi } from "vitest";
import { Scheduler, pickCandidate, alreadyKnown, scheduleDue, SCHEDULE_INTERVAL_MS } from "./scheduler";
import type { Schedule } from "./types";
import type { DownloadQueue } from "../download/queue";
import type { TorrentResult } from "../sources/types";

function result(over: Partial<TorrentResult> = {}): TorrentResult {
  return {
    infoHash: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    name: "Show S01E01",
    sizeBytes: 1e9,
    seeders: 10,
    leechers: 2,
    source: "eztv",
    magnet: "magnet:?xt=urn:btih:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    ...over,
  };
}

function fakeQueue(over: Partial<Record<string, unknown>> = {}): DownloadQueue {
  return {
    has: () => false,
    getSeed: () => undefined,
    getHistory: () => [],
    add: vi.fn(),
    ...over,
  } as unknown as DownloadQueue;
}

describe("pickCandidate", () => {
  it("prefers the healthiest result (seeders, then recency)", () => {
    const a = result({ infoHash: "a".repeat(40), seeders: 5, added: 100 });
    const b = result({ infoHash: "b".repeat(40), seeders: 50, added: 1 });
    const c = result({ infoHash: "c".repeat(40), seeders: 50, added: 200 });
    expect(pickCandidate([a, b, c])?.infoHash).toBe("c".repeat(40));
  });

  it("returns null on no results", () => {
    expect(pickCandidate([])).toBeNull();
  });
});

describe("alreadyKnown", () => {
  it("sees active downloads, seeds, and history", () => {
    expect(alreadyKnown(fakeQueue({ has: () => true }), "x")).toBe(true);
    expect(alreadyKnown(fakeQueue({ getSeed: () => ({ id: "x" }) }), "x")).toBe(true);
    expect(alreadyKnown(fakeQueue({ getHistory: () => [{ id: "x" }] }), "x")).toBe(true);
    expect(alreadyKnown(fakeQueue(), "x")).toBe(false);
  });
});

describe("scheduleDue", () => {
  const base: Schedule = {
    id: "s1",
    query: "show",
    group: "all",
    source: "eztv",
    status: "active",
    addedAt: 0,
  };

  it("a never-run active schedule is due", () => {
    expect(scheduleDue(base, 1000)).toBe(true);
  });

  it("waits out the 15-minute interval", () => {
    const s = { ...base, lastRunAt: 1_000_000 };
    expect(scheduleDue(s, 1_000_000 + SCHEDULE_INTERVAL_MS - 1)).toBe(false);
    expect(scheduleDue(s, 1_000_000 + SCHEDULE_INTERVAL_MS)).toBe(true);
  });

  it("a satisfied schedule is never due", () => {
    expect(scheduleDue({ ...base, status: "satisfied" }, Number.MAX_SAFE_INTEGER)).toBe(false);
  });
});

describe("Scheduler run (any source)", () => {
  it("polls every source in the category, dedupes, and takes the healthiest", async () => {
    const add = vi.fn();
    const queried: string[] = [];
    const sch = new Scheduler({
      queue: fakeQueue({ add }),
      getDownloadDir: () => "/tmp/torlink-sched-test",
      search: async (source) => {
        queried.push(source);
        if (source === "eztv")
          return [result({ infoHash: "a".repeat(40), seeders: 10, source: "eztv" })];
        if (source === "x1337-tv")
          return [
            // Same torrent sighted with more seeders + a better one.
            result({ infoHash: "a".repeat(40), seeders: 20, source: "x1337-tv" }),
            result({ infoHash: "b".repeat(40), seeders: 99, source: "x1337-tv" }),
          ];
        return [];
      },
    });
    const satisfied = new Promise<Schedule>((resolve) => sch.once("satisfied", resolve));
    sch.add({ query: "show s01e01", group: "TV", source: "any" });
    const s = await satisfied;

    // Both TV sources were asked; the 99-seeder result won.
    expect(queried).toContain("eztv");
    expect(queried).toContain("x1337-tv");
    expect(s.satisfiedBy).toBe("b".repeat(40));
    sch.suspend();
  });

  it("one dead source doesn't fail the run; all dead does", async () => {
    const sch = new Scheduler({
      queue: fakeQueue(),
      getDownloadDir: () => "/tmp/torlink-sched-test",
      search: async (source) => {
        if (source === "eztv") throw new Error("HTTP 521");
        return [result({ infoHash: "c".repeat(40), seeders: 3 })];
      },
    });
    const satisfied = new Promise<Schedule>((resolve) => sch.once("satisfied", resolve));
    sch.add({ query: "show", group: "TV", source: "any" });
    const s = await satisfied;
    expect(s.status).toBe("satisfied");
    expect(s.lastError).toBeUndefined();
    sch.suspend();

    const allDead = new Scheduler({
      queue: fakeQueue(),
      getDownloadDir: () => "/tmp/torlink-sched-test",
      search: async () => {
        throw new Error("HTTP 521");
      },
    });
    const errored = new Promise<void>((resolve) => {
      allDead.on("update", () => {
        if (allDead.list()[0]?.lastError) resolve();
      });
    });
    allDead.add({ query: "show", group: "TV", source: "any" });
    await errored;
    expect(allDead.list()[0]!.status).toBe("active");
    expect(allDead.list()[0]!.lastError).toContain("HTTP 521");
    allDead.suspend();
  });
});

describe("Scheduler run", () => {
  it("downloads the first fresh result and becomes satisfied", async () => {
    const add = vi.fn();
    const queue = fakeQueue({ add });
    const sch = new Scheduler({
      queue,
      getDownloadDir: () => "/tmp/torlink-sched-test",
      search: async () => [result({ seeders: 99 })],
    });
    const satisfied = new Promise<Schedule>((resolve) => sch.once("satisfied", resolve));
    sch.add({ query: "show s01e01", group: "TV", source: "eztv" });
    const s = await satisfied;

    expect(s.status).toBe("satisfied");
    expect(s.satisfiedBy).toBe("a".repeat(40));
    expect(add).toHaveBeenCalledWith(
      expect.objectContaining({ id: "a".repeat(40), name: "Show S01E01" }),
      "/tmp/torlink-sched-test",
    );
    sch.suspend();
  });

  it("stays active when the top result is already downloaded", async () => {
    const add = vi.fn();
    const queue = fakeQueue({ add, has: () => true });
    const sch = new Scheduler({
      queue,
      getDownloadDir: () => "/tmp/torlink-sched-test",
      search: async () => [result()],
    });
    const updated = new Promise<void>((resolve) => {
      sch.on("update", () => {
        if (sch.list()[0]?.lastRunAt) resolve();
      });
    });
    sch.add({ query: "show s01e01", group: "TV", source: "eztv" });
    await updated;

    const s = sch.list()[0]!;
    expect(s.status).toBe("active");
    expect(add).not.toHaveBeenCalled();
    sch.suspend();
  });

  it("records the failure and stays active when the source errors", async () => {
    const sch = new Scheduler({
      queue: fakeQueue(),
      getDownloadDir: () => "/tmp/torlink-sched-test",
      search: async () => {
        throw new Error("HTTP 503");
      },
    });
    const updated = new Promise<void>((resolve) => {
      sch.on("update", () => {
        if (sch.list()[0]?.lastError) resolve();
      });
    });
    sch.add({ query: "show", group: "all", source: "eztv" });
    await updated;

    const s = sch.list()[0]!;
    expect(s.status).toBe("active");
    expect(s.lastError).toContain("HTTP 503");
    sch.suspend();
  });
});
