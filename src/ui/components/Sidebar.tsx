import { Box, Text, useInput } from "ink";
import {
  useStore,
  useQueueItems,
  useCopyJobs,
  useSchedules,
  useSeasons,
  CATEGORIES,
  type Section,
} from "../store";
import { wrapStep } from "../move";
import { ACCENT_RAMP, COLOR, GUTTER, ICON, RULE } from "../theme";

interface NavItem {
  key: Section;
  label: string;
}

const FILTERS: NavItem[] = CATEGORIES.map((c) => ({
  key: c.key as Section,
  label: c.label,
}));
const LIBRARY: NavItem[] = [
  { key: "downloads", label: "Downloads" },
  { key: "copying", label: "Copying" },
  { key: "seeding", label: "Seeding" },
  { key: "scheduled", label: "Scheduled" },
  { key: "seasons", label: "Seasons" },
];

const BADGED = (key: Section): boolean =>
  key === "downloads" || key === "copying" || key === "seeding" || key === "scheduled" || key === "seasons";

const BADGE_W = " (00)".length;

// Sized over every possible item (including Seeding) so the rail never
// changes width with the seed flag.
export const RAIL_WIDTH =
  GUTTER +
  Math.max(
    ...[...FILTERS, ...LIBRARY].map((n) => n.label.length + (BADGED(n.key) ? BADGE_W : 0)),
  );

export function Sidebar() {
  const { section, setSection, region, setRegion, queue, copy, scheduler, seasons, config } = useStore();
  const focused = region === "sidebar";
  // Leech-only mode has no Seeding section.
  const library = config.seed ? LIBRARY : LIBRARY.filter((n) => n.key !== "seeding");
  const groups: NavItem[][] = [FILTERS, library];
  const nav: NavItem[] = groups.flat();
  const idx = Math.max(0, nav.findIndex((n) => n.key === section));
  useQueueItems(queue);
  const copyJobs = useCopyJobs(copy);
  const schedules = useSchedules(scheduler);
  const followed = useSeasons(seasons);
  const active = queue.activeCount;
  const seeding = queue.seedingCount;
  const copying = copyJobs.filter((j) => j.status === "queued" || j.status === "copying").length;
  const scheduled = schedules.filter((s) => s.status === "active").length;

  useInput(
    (input, key) => {
      if (key.upArrow || input === "k") setSection(nav[wrapStep(idx, -1, nav.length)]!.key);
      else if (key.downArrow || input === "j") setSection(nav[wrapStep(idx, 1, nav.length)]!.key);
      else if (key.return) setRegion("content");
    },
    { isActive: focused },
  );

  const badge = (key: Section): number => {
    if (key === "downloads") return active;
    if (key === "copying") return copying;
    if (key === "seeding") return seeding;
    if (key === "scheduled") return scheduled;
    if (key === "seasons") return followed.filter((s) => s.status === "active").length;
    return 0;
  };

  return (
    <Box flexDirection="column" width={RAIL_WIDTH} marginRight={1}>
      {groups.map((items, gi) => (
        <Box key={gi} flexDirection="column" marginTop={gi > 0 ? 1 : 0}>
          {items.map((item) => {
            const selected = item.key === section;
            const n = badge(item.key);
            return (
              <Box key={item.key}>
                <Box width={GUTTER} flexShrink={0}>
                  {selected ? (
                    <Text color={focused ? ACCENT_RAMP[1] : RULE} bold={focused}>
                      {ICON.bar}
                    </Text>
                  ) : null}
                </Box>
                <Text
                  color={selected ? (focused ? COLOR.accent : COLOR.alt) : undefined}
                  dimColor={!selected}
                  bold={selected && focused}
                >
                  {item.label}
                </Text>
                {n > 0 ? (
                  <Box flexShrink={0}>
                    <Text dimColor>{` (${n})`}</Text>
                  </Box>
                ) : null}
              </Box>
            );
          })}
        </Box>
      ))}
    </Box>
  );
}
