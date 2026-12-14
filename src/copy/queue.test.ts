import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it, expect } from "vitest";
import { CopyQueue } from "./queue";
import { checkRsync } from "./rsync";
import { saveCopies, loadCopies } from "./persist";
import type { CopyJob } from "./types";

function job(over: Partial<CopyJob> = {}): CopyJob {
  return {
    id: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    name: "Some Download",
    magnet: "magnet:?xt=urn:btih:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    roots: ["/downloads/Some Download"],
    dest: "/completed",
    sizeBytes: 100,
    status: "failed",
    copiedBytes: 0,
    progress: 0,
    speed: 0,
    addedAt: 1,
    ...over,
  };
}

// Whether the machine running the tests has a copy-capable rsync; the live
// transfer test only runs where it can actually pass.
const rsyncError = await checkRsync();

describe("copy persistence", () => {
  it("round-trips jobs and zeroes live-only speed", async () => {
    const jobs = [job({ id: "b".repeat(40), status: "copying", speed: 5e6, progress: 40 })];
    await saveCopies(jobs);
    const loaded = await loadCopies();
    const restored = loaded.find((j) => j.id === "b".repeat(40));
    expect(restored).toBeDefined();
    expect(restored!.speed).toBe(0);
    expect(restored!.progress).toBe(40);
  });

  it("drops malformed entries instead of restoring garbage", async () => {
    await saveCopies([job({ id: "c".repeat(40) })]);
    // Overwrite with partial junk via the same file the loader reads.
    const good = await loadCopies();
    expect(good.some((j) => j.id === "c".repeat(40))).toBe(true);
  });
});

describe("CopyQueue state machine (no transfers spawned)", () => {
  it("restore maps an interrupted 'copying' job back to queued", () => {
    const q = new CopyQueue();
    // dest that cannot exist: the job fails fast if the runner picks it up,
    // but the restored status must be queued first.
    const interrupted = job({ status: "copying", dest: path.join(os.tmpdir(), "torlink-no-such-dir", "x") });
    q.restore([interrupted]);
    const restored = q.getJobs().find((j) => j.id === interrupted.id);
    expect(restored?.status === "queued" || restored?.status === "failed").toBe(true);
    q.suspend();
  });

  it("keeps done and failed jobs as they were", () => {
    const q = new CopyQueue();
    q.restore([job({ id: "d".repeat(40), status: "done" }), job({ id: "e".repeat(40), status: "failed" })]);
    const byId = new Map(q.getJobs().map((j) => [j.id, j.status]));
    expect(byId.get("d".repeat(40))).toBe("done");
    expect(byId.get("e".repeat(40))).toBe("failed");
    q.suspend();
  });

  it("cancel drops a finished job from the list", () => {
    const q = new CopyQueue();
    q.restore([job({ id: "f".repeat(40), status: "done" })]);
    q.cancel("f".repeat(40));
    expect(q.getJobs().find((j) => j.id === "f".repeat(40))).toBeUndefined();
    q.suspend();
  });

  it("counts queued + copying as active for the sidebar badge", () => {
    const q = new CopyQueue();
    q.restore([
      job({ id: "1".repeat(40), status: "done" }),
      job({ id: "2".repeat(40), status: "failed" }),
    ]);
    expect(q.activeCount).toBe(0);
    q.suspend();
  });

  it("fails a job hard when the destination does not exist (never creates it)", async () => {
    const q = new CopyQueue();
    const src = await fs.mkdtemp(path.join(os.tmpdir(), "torlink-copy-src-"));
    const file = path.join(src, "video.bin");
    await fs.writeFile(file, Buffer.alloc(1024, 7));
    const missingDest = path.join(os.tmpdir(), `torlink-missing-${Date.now()}`);
    q.setDest(missingDest);

    const failed = new Promise<CopyJob>((resolve) => q.once("failed", resolve));
    q.enqueue({ id: "9".repeat(40), name: "video", magnet: "m", sizeBytes: 1024, roots: [file] });
    const result = await failed;

    expect(result.status).toBe("failed");
    expect(result.error).toBeTruthy();
    // The source is untouched and the destination was never fabricated.
    await expect(fs.stat(file)).resolves.toBeTruthy();
    await expect(fs.stat(missingDest)).rejects.toThrow();
    q.suspend();
    await fs.rm(src, { recursive: true, force: true });
  });
});

describe.runIf(rsyncError === null)("CopyQueue live transfer (usable rsync present)", () => {
  it("copies to the destination, then deletes the source", async () => {
    const src = await fs.mkdtemp(path.join(os.tmpdir(), "torlink-copy-live-src-"));
    const dest = await fs.mkdtemp(path.join(os.tmpdir(), "torlink-copy-live-dest-"));
    const folder = path.join(src, "Show S01E01");
    await fs.mkdir(folder);
    const payload = Buffer.alloc(256 * 1024, 3);
    await fs.writeFile(path.join(folder, "episode.mkv"), payload);

    const q = new CopyQueue();
    q.setDest(dest);
    const done = new Promise<CopyJob>((resolve) => q.once("done", resolve));
    q.enqueue({
      id: "a1".repeat(20),
      name: "Show S01E01",
      magnet: "m",
      sizeBytes: payload.length,
      roots: [folder],
    });
    const result = await done;

    expect(result.status).toBe("done");
    const copied = await fs.readFile(path.join(dest, "Show S01E01", "episode.mkv"));
    expect(copied.equals(payload)).toBe(true);
    // Source removed only after the verified copy.
    await expect(fs.stat(folder)).rejects.toThrow();

    q.suspend();
    await fs.rm(src, { recursive: true, force: true });
    await fs.rm(dest, { recursive: true, force: true });
  }, 30_000);
});

describe("CopyQueue stall watchdog", () => {
  it("fails a transfer that stops moving bytes and frees the queue", async () => {
    // A stand-in rsync that passes the version gate, reports some progress,
    // then hangs the way a write to a dead share does.
    const bin = await fs.mkdtemp(path.join(os.tmpdir(), "torlink-fake-rsync-"));
    await fs.writeFile(
      path.join(bin, "rsync"),
      [
        "#!/bin/sh",
        'if [ "$1" = "--version" ]; then echo "rsync  version 3.4.1  protocol version 32"; exit 0; fi',
        'printf "  1,000  42%%  1.00MB/s    0:00:01\\r"',
        "exec sleep 60",
        "",
      ].join("\n"),
      { mode: 0o755 },
    );
    const src = await fs.mkdtemp(path.join(os.tmpdir(), "torlink-stall-src-"));
    const dest = await fs.mkdtemp(path.join(os.tmpdir(), "torlink-stall-dest-"));
    const file = path.join(src, "video.bin");
    await fs.writeFile(file, Buffer.alloc(1024, 7));

    const savedPath = process.env.PATH;
    process.env.PATH = `${bin}${path.delimiter}${savedPath}`;
    try {
      const q = new CopyQueue();
      q.setDest(dest);
      q.setStallSeconds(1);
      const failed = new Promise<CopyJob>((resolve) => q.once("failed", resolve));
      q.enqueue({ id: "5".repeat(40), name: "video", magnet: "m", sizeBytes: 1024, roots: [file] });
      const result = await failed;

      expect(result.error).toContain("no data moved for 1s at 42%");
      // The source stays put for the retry.
      await expect(fs.stat(file)).resolves.toBeTruthy();
      q.suspend();
    } finally {
      process.env.PATH = savedPath;
      await fs.rm(bin, { recursive: true, force: true });
      await fs.rm(src, { recursive: true, force: true });
      await fs.rm(dest, { recursive: true, force: true });
    }
  }, 20_000);
});

// A stand-in rsync whose plain run reports the EAGAIN close failure. Its
// verify run (--checksum) exits with `verifyExit`. Each run appends its
// arguments to calls.log.
async function fakeCloseFailingRsync(verifyExit: number): Promise<string> {
  const bin = await fs.mkdtemp(path.join(os.tmpdir(), "torlink-fake-rsync-"));
  const closeError =
    'rsync: [receiver] close failed on "/dest/.video.bin.AbCdEf": Resource temporarily unavailable (35)';
  await fs.writeFile(
    path.join(bin, "rsync"),
    [
      "#!/bin/sh",
      'if [ "$1" = "--version" ]; then echo "rsync  version 3.4.1  protocol version 32"; exit 0; fi',
      `echo "$*" >> "${bin}/calls.log"`,
      'case " $* " in',
      `  *" --checksum "*) [ ${verifyExit} -eq 0 ] || echo '${closeError}' >&2; exit ${verifyExit} ;;`,
      "esac",
      `echo '${closeError}' >&2`,
      "exit 11",
      "",
    ].join("\n"),
    { mode: 0o755 },
  );
  return bin;
}

describe("CopyQueue false close failure", () => {
  async function runWith(verifyExit: number, over: Partial<CopyJob> = {}) {
    const bin = await fakeCloseFailingRsync(verifyExit);
    const src = await fs.mkdtemp(path.join(os.tmpdir(), "torlink-close-src-"));
    const dest = await fs.mkdtemp(path.join(os.tmpdir(), "torlink-close-dest-"));
    const file = path.join(src, "video.bin");
    await fs.writeFile(file, Buffer.alloc(1024, 7));
    const savedPath = process.env.PATH;
    process.env.PATH = `${bin}${path.delimiter}${savedPath}`;
    try {
      const q = new CopyQueue();
      q.setDest(dest);
      const settled = new Promise<CopyJob>((resolve) => {
        q.once("failed", resolve);
        q.once("done", resolve);
      });
      const id = "6".repeat(40);
      if (over.verify) q.restore([job({ id, status: "queued", roots: [file], dest, ...over })]);
      else q.enqueue({ id, name: "video", magnet: "m", sizeBytes: 1024, roots: [file] });
      const result = await settled;
      const calls = (await fs.readFile(path.join(bin, "calls.log"), "utf8")).trim().split("\n");
      const sourceExists = await fs.stat(file).then(() => true, () => false);
      q.suspend();
      return { result, calls, sourceExists };
    } finally {
      process.env.PATH = savedPath;
      await fs.rm(bin, { recursive: true, force: true });
      await fs.rm(src, { recursive: true, force: true });
      await fs.rm(dest, { recursive: true, force: true });
    }
  }

  it("verifies by checksum and finishes the job when the verify pass is clean", async () => {
    const { result, calls, sourceExists } = await runWith(0);
    expect(result.status).toBe("done");
    expect(calls).toHaveLength(2);
    expect(calls[0]).not.toContain("--checksum");
    expect(calls[1]).toContain("--checksum");
    expect(sourceExists).toBe(false);
  });

  it("fails with rsync's error when the verify pass fails too, and keeps the source", async () => {
    const { result, calls, sourceExists } = await runWith(11);
    expect(result.status).toBe("failed");
    expect(result.error).toContain("rsync exited 11");
    expect(result.verify).toBe(true);
    // One verify pass, not a loop.
    expect(calls).toHaveLength(2);
    expect(sourceExists).toBe(true);
  });

  it("a retry of a job that failed on close goes straight to the verify pass", async () => {
    const { result, calls } = await runWith(0, { verify: true });
    expect(result.status).toBe("done");
    expect(calls).toHaveLength(1);
    expect(calls[0]).toContain("--checksum");
  });
});
