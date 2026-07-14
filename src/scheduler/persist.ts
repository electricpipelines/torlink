import { promises as fs, mkdirSync, writeFileSync, renameSync } from "node:fs";
import path from "node:path";
import { schedulesFile } from "../config/paths";
import { serializeWrites, writeJsonAtomic } from "../util/atomic";
import type { Schedule } from "./types";

const write = serializeWrites();

export function saveSchedules(items: Schedule[]): Promise<void> {
  return write(() => writeJsonAtomic(schedulesFile, items));
}

export function saveSchedulesSync(items: Schedule[]): void {
  try {
    mkdirSync(path.dirname(schedulesFile), { recursive: true });
    const tmp = `${schedulesFile}.sync.tmp`;
    writeFileSync(tmp, JSON.stringify(items, null, 2), "utf8");
    renameSync(tmp, schedulesFile);
  } catch {}
}

function isSchedule(v: unknown): v is Schedule {
  if (!v || typeof v !== "object") return false;
  const r = v as Record<string, unknown>;
  return (
    typeof r.id === "string" &&
    typeof r.query === "string" &&
    typeof r.source === "string" &&
    (r.status === "active" || r.status === "satisfied")
  );
}

export async function loadSchedules(): Promise<Schedule[]> {
  let raw: string;
  try {
    raw = await fs.readFile(schedulesFile, "utf8");
  } catch {
    return [];
  }
  try {
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? parsed.filter(isSchedule) : [];
  } catch {
    return [];
  }
}
