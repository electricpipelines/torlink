import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import { seasonsFile } from "../config/paths";
import { matchEpisode, validateSeasonInput, type FollowedSeason } from "./types";

export function validateSeasons(value: unknown): asserts value is FollowedSeason[] {
  if (!Array.isArray(value) || value.length > 100) throw new Error("Invalid followed seasons file.");
  const ids = new Set<string>();
  for (const item of value) {
    if (!item || typeof item !== "object") throw new Error("Invalid followed season.");
    validateSeasonInput(item);
    if (typeof item.id !== "string" || !item.id || ids.has(item.id) ||
        !["active", "paused"].includes(item.status) || !Number.isFinite(item.addedAt) ||
        (item.lastRunAt !== undefined && !Number.isFinite(item.lastRunAt)) ||
        (item.lastError !== undefined && typeof item.lastError !== "string") ||
        !Array.isArray(item.episodes) || item.episodes.length > 999)
      throw new Error("Invalid followed season state.");
    ids.add(item.id);
    const episodes = new Set<number>();
    for (const entry of item.episodes) {
      if (!entry || !Number.isInteger(entry.episode) || entry.episode < item.startingEpisode ||
          entry.episode > 999 || episodes.has(entry.episode) ||
          typeof entry.id !== "string" || !/^[a-f0-9]{40}$/.test(entry.id) ||
          typeof entry.name !== "string" || entry.name.length > 2000 ||
          typeof entry.magnet !== "string" || entry.magnet.length > 16000 ||
          !entry.magnet.startsWith("magnet:?") ||
          new URL(entry.magnet).searchParams.get("xt") !== `urn:btih:${entry.id}` ||
          !Number.isFinite(entry.sizeBytes) || entry.sizeBytes < 0 ||
          !["pending", "queued"].includes(entry.state) || matchEpisode(entry.name, item) !== entry.episode)
        throw new Error("Invalid followed episode state.");
      episodes.add(entry.episode);
    }
  }
}

export class SeasonStorage {
  constructor(private file = seasonsFile) {}

  load(): FollowedSeason[] {
    // Absence is the explicit first-run state; unreadable or corrupt files fail.
    let raw: string;
    try { raw = readFileSync(this.file, "utf8"); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw error;
    }
    const value: unknown = JSON.parse(raw);
    validateSeasons(value);
    return value;
  }

  save(items: FollowedSeason[]): void {
    validateSeasons(items);
    mkdirSync(path.dirname(this.file), { recursive: true });
    const temp = `${this.file}.tmp`;
    writeFileSync(temp, JSON.stringify(items, null, 2), { encoding: "utf8", mode: 0o600 });
    renameSync(temp, this.file);
  }
}
