import { promises as fs, mkdirSync, writeFileSync, renameSync } from "node:fs";
import path from "node:path";
import { copiesFile } from "../config/paths";
import { serializeWrites, writeJsonAtomic } from "../util/atomic";
import type { CopyJob } from "./types";

const write = serializeWrites();

// Live-only numbers (speed) are zeroed on the way out: a restored job is not
// transferring until its rsync is respawned.
function toDisk(jobs: CopyJob[]): CopyJob[] {
  return jobs.map((j) => ({ ...j, speed: 0, verifying: false }));
}

export function saveCopies(jobs: CopyJob[]): Promise<void> {
  return write(() => writeJsonAtomic(copiesFile, toDisk(jobs)));
}

export function saveCopiesSync(jobs: CopyJob[]): void {
  try {
    mkdirSync(path.dirname(copiesFile), { recursive: true });
    const tmp = `${copiesFile}.sync.tmp`;
    writeFileSync(tmp, JSON.stringify(toDisk(jobs), null, 2), "utf8");
    renameSync(tmp, copiesFile);
  } catch {}
}

function isCopyJob(v: unknown): v is CopyJob {
  if (!v || typeof v !== "object") return false;
  const r = v as Record<string, unknown>;
  return (
    typeof r.id === "string" &&
    typeof r.dest === "string" &&
    Array.isArray(r.roots) &&
    r.roots.every((p) => typeof p === "string")
  );
}

export async function loadCopies(): Promise<CopyJob[]> {
  let raw: string;
  try {
    raw = await fs.readFile(copiesFile, "utf8");
  } catch {
    return [];
  }
  try {
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? parsed.filter(isCopyJob) : [];
  } catch {
    return [];
  }
}
