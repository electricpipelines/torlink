import { EventEmitter } from "node:events";
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { promises as fs } from "node:fs";
import path from "node:path";
import { checkRsync, parseProgress, DEFAULT_COPY_STALL_SECONDS } from "./rsync";
import { probeDest, DEST_PROBE_TIMEOUT_MS } from "./probe";
import { saveCopies, saveCopiesSync } from "./persist";
import type { CopyJob } from "./types";
import type { SourceId } from "../sources/types";

export interface CopyInput {
  id: string;
  name: string;
  source?: SourceId;
  magnet: string;
  sizeBytes: number;
  roots: string[];
}

function message(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

// How much stderr to keep for a failure message.
const STDERR_TAIL = 400;

// How often a running transfer is checked for a stall.
const STALL_CHECK_MS = 5_000;

/**
 * Serial rsync pipeline: finished downloads are copied into the completed
 * folder with `rsync -a --partial --info=progress2`, and the source files are
 * removed only after the whole job exits 0. --partial keeps interrupted files
 * on disk, so a killed/crashed copy resumes where it left off when the job is
 * re-run — jobs persist to copies.json and restore on launch.
 *
 * Fail-hard by design: an unusable rsync (openrsync, < 3.1), an rsync error,
 * or a missing destination marks the job failed with the real reason. The
 * destination is stat-ed, never created — auto-creating /Volumes/... while the
 * volume is unmounted would "successfully" copy to the boot disk and then
 * delete the source.
 *
 * Fail-fast on a dead share: the destination has to answer a directory check
 * within DEST_PROBE_TIMEOUT_MS before a job starts, and a transfer whose byte
 * count stops moving for `stallSeconds` is killed and failed with that reason
 * instead of sitting on "copying" until the OS gives up on the mount.
 */
export class CopyQueue extends EventEmitter {
  private jobs = new Map<string, CopyJob>();
  private dest = "";
  private child: ChildProcessWithoutNullStreams | null = null;
  private runningId: string | null = null;
  // One PATH probe per process; every job shares the verdict.
  private rsyncProbe: Promise<string | null> | null = null;
  private stallSeconds = DEFAULT_COPY_STALL_SECONDS;

  setDest(dir: string): void {
    this.dest = dir;
  }

  // Seconds a transfer may go without moving a byte before it is failed.
  setStallSeconds(seconds: number): void {
    this.stallSeconds = seconds;
  }

  getJobs(): CopyJob[] {
    return [...this.jobs.values()].sort((a, b) => b.addedAt - a.addedAt);
  }

  // Queued + transferring, for the sidebar badge.
  get activeCount(): number {
    let n = 0;
    for (const j of this.jobs.values()) {
      if (j.status === "queued" || j.status === "copying") n++;
    }
    return n;
  }

  enqueue(input: CopyInput): void {
    const existing = this.jobs.get(input.id);
    // A live job for this torrent already exists — the re-handoff after a
    // crash-restart lands here; the restored job already carries the work.
    if (existing && existing.status !== "done") return;
    this.jobs.set(input.id, {
      id: input.id,
      name: input.name,
      source: input.source,
      magnet: input.magnet,
      roots: input.roots,
      dest: this.dest,
      sizeBytes: input.sizeBytes,
      status: "queued",
      copiedBytes: 0,
      progress: 0,
      speed: 0,
      addedAt: Date.now(),
    });
    this.changed();
    void this.persist();
    this.ensureRunning();
  }

  retry(id: string): void {
    const j = this.jobs.get(id);
    if (!j || j.status !== "failed") return;
    j.status = "queued";
    j.error = undefined;
    j.speed = 0;
    this.changed();
    void this.persist();
    this.ensureRunning();
  }

  // Cancel a running/queued job (the transfer stops; --partial keeps what
  // copied so far and a retry resumes it), or drop a finished/failed one from
  // the list. Source files are never touched by a cancel.
  cancel(id: string): void {
    const j = this.jobs.get(id);
    if (!j) return;
    if (j.status === "copying") {
      this.killChild();
      j.status = "failed";
      j.error = "canceled — press r to resume";
      j.speed = 0;
      this.changed();
      void this.persist();
      this.ensureRunning();
      return;
    }
    this.jobs.delete(id);
    this.changed();
    void this.persist();
  }

  restore(jobs: CopyJob[]): void {
    for (const j of jobs) {
      // A job caught mid-transfer by quit/crash goes back to the queue; rsync
      // skips completed files and resumes the partial one.
      const status = j.status === "copying" ? "queued" : j.status;
      this.jobs.set(j.id, { ...j, status, speed: 0 });
    }
    this.changed();
    this.ensureRunning();
  }

  private nextQueued(): CopyJob | null {
    let oldest: CopyJob | null = null;
    for (const j of this.jobs.values()) {
      if (j.status !== "queued") continue;
      if (!oldest || j.addedAt < oldest.addedAt) oldest = j;
    }
    return oldest;
  }

  private ensureRunning(): void {
    if (this.runningId) return;
    const job = this.nextQueued();
    if (!job) return;
    this.runningId = job.id;
    void this.run(job).finally(() => {
      this.runningId = null;
      this.ensureRunning();
    });
  }

  private async run(job: CopyJob): Promise<void> {
    const fail = (msg: string): void => {
      // The job object may have been dropped by cancel() while we ran.
      const cur = this.jobs.get(job.id);
      if (!cur || cur.status === "failed") return;
      cur.status = "failed";
      cur.error = msg;
      cur.speed = 0;
      this.emit("failed", { ...cur });
      this.changed();
      void this.persist();
    };

    if (!this.rsyncProbe) this.rsyncProbe = checkRsync();
    const rsyncError = await this.rsyncProbe;
    if (rsyncError) {
      fail(rsyncError);
      return;
    }

    // The destination must already exist. Creating it here would fabricate
    // /Volumes/... on the boot disk whenever the media volume isn't mounted.
    // The check must not be able to hang either: a mounted-but-dead share
    // answers nothing, so it gets a deadline (see probeDest).
    const probe = await probeDest(job.dest);
    if (probe === "timeout") {
      fail(
        `destination did not answer within ${DEST_PROBE_TIMEOUT_MS / 1000}s ` +
          `(share hung or network down?): ${job.dest}`,
      );
      return;
    }
    if (probe === "missing") {
      fail(`destination missing or not a directory (volume not mounted?): ${job.dest}`);
      return;
    }

    job.status = "copying";
    job.error = undefined;
    this.changed();
    void this.persist();

    const dest = job.dest.endsWith(path.sep) ? job.dest : job.dest + path.sep;
    const stallSeconds = this.stallSeconds;
    const exitCode = await new Promise<number | null>((resolve) => {
      let stderrTail = "";
      let child: ChildProcessWithoutNullStreams;
      try {
        child = spawn("rsync", [
          "-a",
          "--partial",
          "--info=progress2",
          `--timeout=${stallSeconds}`,
          ...job.roots,
          dest,
        ]);
      } catch (e) {
        fail(`rsync failed to start: ${message(e)}`);
        resolve(null);
        return;
      }
      this.child = child;

      // Stall watchdog. rsync's own --timeout does not fire while its receiver
      // is blocked writing to a dead mount, so the byte count is watched here.
      // The job is failed and the queue released right away rather than on
      // rsync's exit: a process stuck in a kernel write can outlive the kill.
      let lastBytes = -1;
      let lastMoved = Date.now();
      let stalled = false;
      const watchdog = setInterval(() => {
        if (Date.now() - lastMoved < stallSeconds * 1000) return;
        stalled = true;
        clearInterval(watchdog);
        if (this.child === child) this.child = null;
        fail(
          `no data moved for ${stallSeconds}s at ${job.progress}% ` +
            `(share hung or network too slow?) — press r to resume`,
        );
        try {
          child.kill("SIGKILL");
        } catch {}
        resolve(null);
      }, STALL_CHECK_MS);
      watchdog.unref();

      child.stdout.setEncoding("utf8");
      child.stdout.on("data", (chunk: string) => {
        const p = parseProgress(chunk);
        if (!p) return;
        if (p.copiedBytes !== lastBytes) {
          lastBytes = p.copiedBytes;
          lastMoved = Date.now();
        }
        job.copiedBytes = p.copiedBytes;
        job.progress = p.progress;
        job.speed = p.speed;
        this.changed();
      });
      child.stderr.setEncoding("utf8");
      child.stderr.on("data", (chunk: string) => {
        stderrTail = (stderrTail + chunk).slice(-STDERR_TAIL);
      });
      child.on("error", (e) => {
        clearInterval(watchdog);
        if (this.child === child) this.child = null;
        fail(`rsync failed to start: ${message(e)}`);
        resolve(null);
      });
      child.on("close", (code) => {
        clearInterval(watchdog);
        if (this.child === child) this.child = null;
        // A stalled run was already failed and released; by the time its
        // process finally exits the job may be copying again under a retry.
        if (stalled) return;
        if (code !== 0 && this.jobs.get(job.id)?.status === "copying") {
          const detail = stderrTail.trim();
          fail(`rsync exited ${code ?? "by signal"}${detail ? `: ${detail}` : ""}`);
        }
        resolve(code);
      });
    });

    if (exitCode !== 0) return; // fail() already ran (or cancel() claimed the job)

    // Exit 0 = every file transferred and verified by rsync; only now do the
    // sources leave the download dir.
    try {
      for (const root of job.roots) await fs.rm(root, { recursive: true, force: true });
    } catch (e) {
      fail(`copied, but removing source failed: ${message(e)} — retry re-verifies and re-deletes`);
      return;
    }

    job.status = "done";
    job.progress = 100;
    job.speed = 0;
    this.emit("done", { ...job });
    this.changed();
    void this.persist();
  }

  private killChild(): void {
    const child = this.child;
    this.child = null;
    if (!child) return;
    try {
      child.kill();
    } catch {}
  }

  private changed(): void {
    this.emit("update");
  }

  private persist(): Promise<void> {
    return saveCopies(this.getJobs()).catch(() => {});
  }

  persistSync(): void {
    saveCopiesSync(this.getJobs());
  }

  // Quit: stop the transfer (rsync's --partial keeps the progress on disk) and
  // flush the queue so the job restores as queued and resumes next launch.
  suspend(): void {
    const running = this.runningId ? this.jobs.get(this.runningId) : null;
    if (running && running.status === "copying") {
      running.status = "queued";
      running.speed = 0;
    }
    this.killChild();
    this.persistSync();
  }
}
