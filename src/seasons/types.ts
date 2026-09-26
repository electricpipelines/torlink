export const QUALITIES = ["any", "720p", "1080p", "2160p"] as const;
export type Quality = typeof QUALITIES[number];

export interface SeasonInput {
  show: string;
  season: number;
  startingEpisode: number;
  quality: Quality;
}

export interface EpisodeRecord {
  episode: number;
  id: string;
  name: string;
  magnet: string;
  sizeBytes: number;
  state: "pending" | "queued";
}

export interface FollowedSeason extends SeasonInput {
  id: string;
  status: "active" | "paused";
  addedAt: number;
  lastRunAt?: number;
  lastError?: string;
  episodes: EpisodeRecord[];
}

export function normalizeShow(value: string): string {
  return value.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

export function validateSeasonInput(value: SeasonInput): void {
  if (typeof value.show !== "string" || value.show.trim() !== value.show ||
      value.show.length < 1 || value.show.length > 120 ||
      /[\p{C}]/u.test(value.show) || !normalizeShow(value.show)) {
    throw new Error("Show title must contain 1–120 characters, without control characters.");
  }
  if (!Number.isInteger(value.season) || value.season < 1 || value.season > 99)
    throw new Error("Season must be a whole number from 1 to 99.");
  if (!Number.isInteger(value.startingEpisode) || value.startingEpisode < 1 || value.startingEpisode > 999)
    throw new Error("Starting episode must be a whole number from 1 to 999.");
  if (!QUALITIES.includes(value.quality)) throw new Error("Choose any, 720p, 1080p, or 2160p.");
}

// Release groups disagree on whether a show's year belongs in the name
// ("Lanterns 2026 S01E05" vs "Lanterns S01E06"). A followed title without a
// year accepts either; a year the user typed must match exactly.
function titleMatches(releaseTitle: string, show: string): boolean {
  const release = normalizeShow(releaseTitle);
  const wanted = normalizeShow(show);
  return release === wanted || release.replace(/ (?:19|20)\d\d$/, "") === wanted;
}

// Require a single, unambiguous SxxExx release. Packs and multi-episode
// releases need manual selection; guessing here can download the wrong files.
export function matchEpisode(name: string, input: SeasonInput, checkQuality = true): number | null {
  const match = /^(.*?)(?<![a-z0-9])S(\d{1,2})E(\d{1,3})(?![a-z0-9])/i.exec(name);
  if (!match || !titleMatches(match[1]!, input.show) ||
      Number(match[2]) !== input.season) return null;
  const tail = name.slice(match[0].length);
  if (/^[ ._-]*(?:E\d|S\d|\d{1,3}(?![a-z0-9])|to\b|&|\+)/i.test(tail) ||
      /\bS\d{1,2}E\d|\b(?:complete|pack|batch)\b/i.test(tail)) return null;
  const episode = Number(match[3]);
  if (episode < input.startingEpisode || episode > 999) return null;
  if (checkQuality && input.quality !== "any" &&
      !new RegExp(`(?:^|[^a-z0-9])${input.quality}(?:$|[^a-z0-9])`, "i").test(tail)) return null;
  return episode;
}
