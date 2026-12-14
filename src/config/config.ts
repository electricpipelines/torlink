import { promises as fs } from "node:fs";
import { configFile, defaultDownloadDir } from "./paths";
import { serializeWrites, writeJsonAtomic } from "../util/atomic";
import {
  DEFAULT_COPY_STALL_SECONDS,
  COPY_STALL_SECONDS_MIN,
  COPY_STALL_SECONDS_MAX,
} from "../copy/rsync";

export interface Config {
  downloadDir: string;
  trackers: string[];
  // Where finished downloads are rsync-copied to (a Plex media volume). After a
  // verified copy the source files are removed from the download dir. Empty
  // disables the pipeline: a completed torrent then stays in the download dir.
  completedDir: string;
  // false = leech-only: peers stay choked while downloading (no piece data is
  // ever uploaded), finished torrents are torn down instead of seeding, and
  // the Seeding section disappears from the UI. Off by default; set
  // `"seed": true` in config.json to opt in.
  seed: boolean;
  // Followed seasons wait this many hours after an episode's first release
  // was uploaded before picking one, so seeders have time to settle on the
  // best release. 0 picks as soon as a matching release appears.
  seasonWaitHours: number;
  // A copy to completedDir that moves no bytes for this many seconds is
  // stopped and marked failed, so a hung share is reported instead of waited on.
  copyStallSeconds: number;
}

export const DEFAULT_SEASON_WAIT_HOURS = 6;

// A missing key takes the default like every other key; a present but
// malformed one is a typo and must not silently become the default.
function parseSeasonWaitHours(value: unknown): number {
  if (value === undefined) return DEFAULT_SEASON_WAIT_HOURS;
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > 168)
    throw new Error(`${configFile}: "seasonWaitHours" must be a number of hours from 0 to 168.`);
  return value;
}

function parseCopyStallSeconds(value: unknown): number {
  if (value === undefined) return DEFAULT_COPY_STALL_SECONDS;
  if (
    typeof value !== "number" ||
    !Number.isInteger(value) ||
    value < COPY_STALL_SECONDS_MIN ||
    value > COPY_STALL_SECONDS_MAX
  )
    throw new Error(
      `${configFile}: "copyStallSeconds" must be a whole number of seconds from ` +
        `${COPY_STALL_SECONDS_MIN} to ${COPY_STALL_SECONDS_MAX}.`,
    );
  return value;
}

export const defaultCompletedDir = "/Volumes/video/plex/";

export const defaultConfig: Config = {
  downloadDir: defaultDownloadDir,
  trackers: [],
  completedDir: defaultCompletedDir,
  seed: false,
  seasonWaitHours: DEFAULT_SEASON_WAIT_HOURS,
  copyStallSeconds: DEFAULT_COPY_STALL_SECONDS,
};

export async function loadConfig(): Promise<Config> {
  let raw: string;
  try {
    raw = await fs.readFile(configFile, "utf8");
  } catch {
    return { ...defaultConfig, trackers: [] };
  }
  let parsed: Partial<Config>;
  let cfg: Omit<Config, "seasonWaitHours" | "copyStallSeconds">;
  try {
    parsed = JSON.parse(raw) as Partial<Config>;
    cfg = {
      downloadDir:
        typeof parsed.downloadDir === "string" && parsed.downloadDir
          ? parsed.downloadDir
          : defaultDownloadDir,
      trackers: Array.isArray(parsed.trackers)
        ? parsed.trackers.filter((t): t is string => typeof t === "string" && t.length > 0)
        : [],
      // An explicit "" is a deliberate opt-out of the copy pipeline; only a
      // missing/invalid key falls back to the default destination.
      completedDir:
        typeof parsed.completedDir === "string" ? parsed.completedDir : defaultCompletedDir,
      seed: typeof parsed.seed === "boolean" ? parsed.seed : false,
    };
  } catch {
    return { ...defaultConfig, trackers: [] };
  }
  return {
    ...cfg,
    seasonWaitHours: parseSeasonWaitHours(parsed.seasonWaitHours),
    copyStallSeconds: parseCopyStallSeconds(parsed.copyStallSeconds),
  };
}

const write = serializeWrites();

export function saveConfig(config: Config): Promise<void> {
  return write(() => writeJsonAtomic(configFile, config));
}
