import { useState } from "react";
import { Box, Text, useInput } from "ink";
import { useStore, useSeasons } from "../store";
import { Panel } from "./Panel";
import { wrapStep, windowStart } from "../move";
import { cleanText, truncate } from "../../util/format";
import { COLOR } from "../theme";
import type { WaitingEpisode } from "../../seasons/follower";

function formatWait(ms: number): string {
  return ms === 0 ? "immediately" : `${+(ms / 3_600_000).toFixed(1)}h`;
}

function formatWaiting(waiting: WaitingEpisode[]): string {
  return waiting.map((w) => ` · E${String(w.episode).padStart(2, "0")} picks at ${
    new Date(w.pickAt).toLocaleTimeString([], { weekday: "short", hour: "numeric", minute: "2-digit" })}`).join("");
}

export function Seasons() {
  const { seasons, region, contentWidth, listRows, setNotice } = useStore();
  const items = useSeasons(seasons);
  const [cursor, setCursor] = useState(0);
  const selected = Math.min(cursor, Math.max(0, items.length - 1));
  const focused = region === "content";
  useInput((input, key) => {
    if (key.upArrow || input === "k") setCursor(wrapStep(selected, -1, items.length));
    else if (key.downArrow || input === "j") setCursor(wrapStep(selected, 1, items.length));
    else {
      const item = items[selected];
      if (!item) return;
      try {
        if (input === "p") seasons.togglePause(item.id);
        if (input === "r") void seasons.runNow(item.id);
        if (input === "x") seasons.remove(item.id);
      } catch (e) { setNotice(`Season action failed: ${String(e)}`); }
    }
  }, { isActive: focused });
  const visibleCount = Math.max(1, Math.floor((listRows - 6) / 2));
  const start = windowStart(selected, items.length, visibleCount);
  return <Panel title="followed seasons" width={contentWidth} focused={focused} height={Math.max(5, listRows - 1)}>
    <Text dimColor>F follow · p pause/resume · r check · x remove</Text>
    <Text dimColor>TPB TV · every 15 min while open · picks most-seeded {formatWait(seasons.waitMs)} after first upload</Text>
    {seasons.fatalError ? <Text color={COLOR.warn}>{cleanText(seasons.fatalError)}</Text> : null}
    {items.length === 0 ? <Text>No followed seasons. Press F to add one.</Text> : null}
    {items.slice(start, start + visibleCount).map((item, i) => <Box key={item.id} flexDirection="column">
      <Text bold={start + i === selected} color={start + i === selected ? COLOR.accent : undefined} wrap="truncate-end">
        {start + i === selected ? "› " : "  "}{truncate(cleanText(item.show), Math.max(8, contentWidth - 42))} S{String(item.season).padStart(2, "0")} · {item.quality} · {seasons.isChecking(item.id) ? "checking" : item.status} · {item.episodes.filter((e) => e.state === "queued").length} episodes
      </Text>
      <Text color={item.lastError ? COLOR.warn : undefined} dimColor={!item.lastError} wrap="truncate-end">
        {item.lastError
          ? `${cleanText(item.lastError)}${item.status === "active" ? " · retrying next check" : ""}`
          : item.lastRunAt === undefined ? "Waiting for first check"
          : `Last check: ${new Date(item.lastRunAt).toLocaleString()} · from episode ${item.startingEpisode}${formatWaiting(seasons.waitingFor(item.id))}`}
      </Text>
    </Box>)}
  </Panel>;
}
