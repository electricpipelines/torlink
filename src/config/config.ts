import { promises as fs } from "node:fs";
import { configFile, defaultDownloadDir } from "./paths";
import { serializeWrites, writeJsonAtomic } from "../util/atomic";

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
}

export const defaultCompletedDir = "/Volumes/video/plex/";

export const defaultConfig: Config = {
  downloadDir: defaultDownloadDir,
  trackers: [],
  completedDir: defaultCompletedDir,
  seed: false,
};

export async function loadConfig(): Promise<Config> {
  let raw: string;
  try {
    raw = await fs.readFile(configFile, "utf8");
  } catch {
    return { ...defaultConfig, trackers: [] };
  }
  try {
    const parsed = JSON.parse(raw) as Partial<Config>;
    const cfg: Config = {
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
    return cfg;
  } catch {
    return { ...defaultConfig, trackers: [] };
  }
}

const write = serializeWrites();

export function saveConfig(config: Config): Promise<void> {
  return write(() => writeJsonAtomic(configFile, config));
}
