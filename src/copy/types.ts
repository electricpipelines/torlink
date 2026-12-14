import type { SourceId } from "../sources/types";

export type CopyStatus = "queued" | "copying" | "failed" | "done";

export interface CopyJob {
  // The torrent's info hash — one copy job per download.
  id: string;
  name: string;
  source?: SourceId;
  // Kept so history recorded after the copy still supports re-download / seed.
  magnet: string;
  // Absolute top-level paths webtorrent wrote in the download dir; rsync copies
  // each into `dest` and they are removed only after the whole job succeeds.
  roots: string[];
  dest: string;
  sizeBytes: number;
  status: CopyStatus;
  // Live transfer numbers from rsync --info=progress2. `progress` is rsync's
  // own percentage (0-100): on a resumed job already-copied files are skipped,
  // so bytes-vs-size math would overshoot or stall where rsync's number won't.
  copiedBytes: number;
  progress: number;
  speed: number;
  error?: string;
  // The next run should compare file contents (rsync --checksum) instead of
  // trusting size + time: set when a run failed on close with the data
  // probably all there, cleared when the job finishes.
  verify?: boolean;
  // Live only: the running pass is a verify pass.
  verifying?: boolean;
  addedAt: number;
}
