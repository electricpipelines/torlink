import { execFile } from "node:child_process";

// The copy pipeline requires real rsync ≥ 3.1: --partial for resumable
// transfers and --info=progress2 for whole-transfer progress. macOS 15.4+
// ships openrsync, which supports neither flag's semantics — it reports
// itself as "rsync version 2.6.9 compatible", so the version gate catches it.
// No fallback: an unusable rsync fails every job with this message.
export const RSYNC_MIN = { major: 3, minor: 1 };

// A transfer that moves no bytes for this long is failed (config.json
// "copyStallSeconds"). Long enough to ride out a Wi-Fi roam or a slow flush
// of buffered writes, short enough that a dead share is reported in minutes.
export const DEFAULT_COPY_STALL_SECONDS = 120;
export const COPY_STALL_SECONDS_MIN = 15;
export const COPY_STALL_SECONDS_MAX = 3600;

export const RSYNC_INSTALL_HINT =
  "needs rsync ≥ 3.1 with --info=progress2 (macOS ships openrsync) — brew install rsync";

// Returns null when the given `rsync --version` output is usable, else the
// reason it isn't. Pure so tests can feed it real openrsync/rsync banners.
export function rsyncVersionError(versionOutput: string): string | null {
  const m = versionOutput.match(/rsync\s+version\s+(\d+)\.(\d+)/i);
  if (!m) return `unrecognized rsync on PATH — ${RSYNC_INSTALL_HINT}`;
  const major = Number(m[1]);
  const minor = Number(m[2]);
  if (major > RSYNC_MIN.major) return null;
  if (major === RSYNC_MIN.major && minor >= RSYNC_MIN.minor) return null;
  return `rsync ${major}.${minor} on PATH is too old — ${RSYNC_INSTALL_HINT}`;
}

// Probe the PATH rsync once; resolves with null (usable) or an error message.
export function checkRsync(): Promise<string | null> {
  return new Promise((resolve) => {
    execFile("rsync", ["--version"], { timeout: 10_000 }, (err, stdout) => {
      if (err && !stdout) {
        resolve(`rsync not found on PATH — ${RSYNC_INSTALL_HINT}`);
        return;
      }
      resolve(rsyncVersionError(String(stdout)));
    });
  });
}

// rsync stderr for a close() that failed with EAGAIN. macOS returns this for
// files on SMB shares whose data did reach the server, so it marks a run
// worth verifying rather than a run that lost data.
export function isFalseCloseFailure(stderr: string): boolean {
  return /close failed on [^\n]*Resource temporarily unavailable/.test(stderr);
}

export interface RsyncProgress {
  copiedBytes: number;
  // rsync's own whole-transfer percentage (0-100).
  progress: number;
  // Bytes per second, decoded from rsync's "12.34MB/s" style rate.
  speed: number;
}

// --info=progress2 lines look like:
//   "  1,442,120,315  42%  109.23MB/s    0:00:12 (xfr#3, ir-chk=1010/1200)"
// separated by \r while a transfer runs. Rates use decimal units (kB=10^3).
const PROGRESS_RE = /([\d,]+)\s+(\d+)%\s+([\d.]+)(B|kB|MB|GB|TB)\/s/;

const RATE_UNIT: Record<string, number> = {
  B: 1,
  kB: 1e3,
  MB: 1e6,
  GB: 1e9,
  TB: 1e12,
};

// Parse the most recent progress line in a stdout chunk; null when the chunk
// carries no progress (file lists, blank keepalives).
export function parseProgress(chunk: string): RsyncProgress | null {
  let latest: RsyncProgress | null = null;
  for (const line of chunk.split(/[\r\n]+/)) {
    const m = line.match(PROGRESS_RE);
    if (!m) continue;
    latest = {
      copiedBytes: Number(m[1]!.replace(/,/g, "")),
      progress: Number(m[2]),
      speed: Number(m[3]) * (RATE_UNIT[m[4]!] ?? 1),
    };
  }
  return latest;
}
