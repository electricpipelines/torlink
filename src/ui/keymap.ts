import type { DownloadFocus, Region, ResultFocus, Section, SeedFocus } from "./store";

export interface Hint {
  keys: string;
  label: string;
}

interface HelpGroup {
  title: string;
  hints: Hint[];
}

export const HELP_GROUPS: HelpGroup[] = [
  {
    title: "Navigate",
    hints: [
      { keys: "↑↓←→ / hjkl", label: "Navigate panes and lists" },
      { keys: "↵", label: "Open" },
      { keys: "tab", label: "Switch pane" },
      { keys: "1/2/3", label: "Search / Downloads / Copying" },
      { keys: "esc", label: "Back" },
      { keys: "o", label: "Default download folder" },
      { keys: "t", label: "Extra trackers" },
      { keys: "q", label: "Quit" },
    ],
  },
  {
    title: "Search",
    hints: [
      { keys: "/", label: "Search (works from any tab)" },
      { keys: "f", label: "Filter list" },
      { keys: "d", label: "Download (shift+d picks folder)" },
      { keys: "S", label: "Schedule search (every 15 min)" },
      { keys: "F", label: "Follow season (while open)" },
      { keys: "s", label: "Sort results" },
      { keys: "z", label: "Hide dead torrents" },
      { keys: "y", label: "Copy magnet" },
      { keys: "↵", label: "Open details" },
      { keys: "e", label: "Export as .torrent" },
      { keys: "m", label: "Paste magnet" },
    ],
  },
  {
    title: "Downloads",
    hints: [
      { keys: "p", label: "Pause/resume" },
      { keys: "c", label: "Cancel or remove (shift+c: all)" },
      { keys: "f", label: "Retry failed" },
      { keys: "d", label: "Download again" },
      { keys: "e", label: "Open folder" },
      { keys: "s", label: "Export torrent file" },
    ],
  },
  {
    title: "Copying",
    hints: [
      { keys: "r", label: "Retry / resume copy" },
      { keys: "c", label: "Cancel or remove" },
      { keys: "e", label: "Open completed folder" },
    ],
  },
  {
    title: "Seeding",
    hints: [
      { keys: "p", label: "Pause/resume" },
      { keys: "c", label: "Remove (shift+c: all)" },
      { keys: "e", label: "Open folder" },
    ],
  },
  {
    title: "Scheduled / Seasons",
    hints: [
      { keys: "r", label: "Run search now" },
      { keys: "x", label: "Remove schedule / season" },
      { keys: "p", label: "Pause/resume season" },
    ],
  },
];

// Footer labels stay terse so the contextual hint row never wraps; the `?`
// overlay (HELP_GROUPS) carries the full, descriptive list. Rare or
// self-announcing actions (z) stay `?`-only to keep every row inside 80 cols.
const NAVIGATE: Hint = { keys: "↑↓←→", label: "Move" };

const ALWAYS: Hint = { keys: "?", label: "Keys" };

const SWITCH: Hint = { keys: "tab", label: "Switch" };

// Advertised on every library row so the global tab jumps are discoverable
// from the bottom of the screen; the results row is the one exception — it's
// already at the 80-col budget and is the tab the jumps land on.
const TABS: Hint = { keys: "1-3", label: "Tabs" };

const FOLDER: Hint = { keys: "e", label: "Folder" };

const TORRENT: Hint = { keys: "s", label: "Export" };

const EXPORT: Hint = { keys: "e", label: "Export" };

export function footerHints(
  region: Region,
  section: Section,
  downloadFocus?: DownloadFocus | null,
  seedFocus?: SeedFocus | null,
  resultFocus?: ResultFocus | null,
): Hint[] {
  if (region === "sidebar") {
    return [
      NAVIGATE,
      { keys: "↵", label: "Open" },
      TABS,
      SWITCH,
      ALWAYS,
      { keys: "q", label: "Quit" },
    ];
  }
  if (section === "seeding") {
    const label =
      seedFocus === "seeding" ? "Pause" : seedFocus === "missing" ? "Retry" : "Resume";
    return [{ keys: "p", label }, { keys: "c", label: "Remove from list" }, FOLDER, TABS, SWITCH, ALWAYS];
  }
  if (section === "copying") {
    return [
      { keys: "r", label: "Retry" },
      { keys: "c", label: "Cancel" },
      FOLDER,
      TABS,
      SWITCH,
      ALWAYS,
    ];
  }
  if (section === "seasons") {
    return [{ keys: "F", label: "Follow" }, { keys: "p", label: "Pause" },
      { keys: "r", label: "Check" }, { keys: "x", label: "Remove" }, SWITCH, ALWAYS];
  }
  if (section === "scheduled") {
    return [
      { keys: "r", label: "Run now" },
      { keys: "x", label: "Remove" },
      TABS,
      SWITCH,
      ALWAYS,
    ];
  }
  if (section === "downloads") {
    if (downloadFocus === "paused") {
      return [{ keys: "p", label: "Resume" }, { keys: "c", label: "Cancel" }, FOLDER, TORRENT, TABS, SWITCH, ALWAYS];
    }
    if (downloadFocus === "failed") {
      return [{ keys: "f", label: "Retry" }, { keys: "c", label: "Remove" }, FOLDER, TORRENT, TABS, SWITCH, ALWAYS];
    }
    if (downloadFocus === "recent") {
      // Removal is list bookkeeping, never file deletion, and the label says
      // so. Clear-all (shift+c) and s (export .torrent) stay `?`-only: with the
      // longer label and the tab-jump hint, the row would pass 80 cols.
      return [
        { keys: "d", label: "Redownload" },
        { keys: "c", label: "Remove from list" },
        FOLDER,
        TABS,
        SWITCH,
        ALWAYS,
      ];
    }
    return [{ keys: "p", label: "Pause" }, { keys: "c", label: "Cancel" }, FOLDER, TORRENT, TABS, SWITCH, ALWAYS];
  }
  return [
    NAVIGATE,
    // The footer advertises only the default download key; D (download to a
    // chosen folder) and y (copy magnet) stay bound but live in the `?` sheet
    // alone — S earns the slot because shift+s next to s (sort) is otherwise
    // undiscoverable.
    { keys: "d", label: "Download" },
    { keys: "S", label: "Schedule" },
    resultFocus === "detail" ? EXPORT : { keys: "s", label: "Sort" },
    { keys: "/", label: "Search" },
    { keys: "f", label: "Filter" },
    SWITCH,
    ALWAYS,
  ];
}
