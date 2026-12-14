import { spawn } from "node:child_process";

// How long the destination gets to answer before a job is failed. A healthy
// share answers a directory check in well under a second, even over Wi-Fi.
export const DEST_PROBE_TIMEOUT_MS = 10_000;

export type DestProbe = "ok" | "missing" | "timeout";

/**
 * Ask whether `dir` is a directory that answers, without trusting it to
 * answer. A hung network mount blocks the calling thread inside the kernel, so
 * the check runs in a child process (`test -d`) instead of fs.stat — a stuck
 * fs.stat would hold a libuv pool thread for as long as the share stays hung.
 * The timer settles the result on its own: a child blocked in the kernel may
 * ignore the kill and never exit.
 */
export function probeDest(
  dir: string,
  timeoutMs: number = DEST_PROBE_TIMEOUT_MS,
  argv: readonly string[] = ["test", "-d", dir],
): Promise<DestProbe> {
  return new Promise((resolve) => {
    let settled = false;
    const settle = (r: DestProbe): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(r);
    };
    const child = spawn(argv[0]!, argv.slice(1), { stdio: "ignore" });
    const timer = setTimeout(() => {
      try {
        child.kill("SIGKILL");
      } catch {}
      child.unref();
      settle("timeout");
    }, timeoutMs);
    child.on("error", () => settle("missing"));
    child.on("exit", (code) => settle(code === 0 ? "ok" : "missing"));
  });
}
