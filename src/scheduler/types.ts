import type { SourceGroup, SourceId } from "../sources/types";

export type ScheduleStatus = "active" | "satisfied";

export interface Schedule {
  id: string;
  query: string;
  // The category tab the schedule was created from ("all" or a group) — kept
  // for display; the search itself runs against the single chosen source.
  group: SourceGroup | "all";
  source: SourceId;
  status: ScheduleStatus;
  addedAt: number;
  lastRunAt?: number;
  // The most recent run's failure (source unreachable, timeout); the schedule
  // stays active and tries again next interval.
  lastError?: string;
  // What satisfied it: the enqueued torrent.
  satisfiedBy?: string;
  satisfiedName?: string;
  satisfiedAt?: number;
}
