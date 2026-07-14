import { useState } from "react";
import { Box, Text, useInput } from "ink";
import { useStore, useSchedules } from "../store";
import { Panel } from "./Panel";
import { wrapStep, windowStart } from "../move";
import { COLOR, GUTTER, ICON, sourceStyle } from "../theme";
import { cleanText, formatRelative, truncate } from "../../util/format";
import { SCHEDULE_INTERVAL_MS } from "../../scheduler/scheduler";
import type { Schedule } from "../../scheduler/types";

const MARK = 2;
const STATUS_W = 16;
const SRC_W = 4;

function statusCell(s: Schedule, now: number): { text: string; color?: string; dim: boolean } {
  if (s.status === "satisfied") {
    return { text: `${ICON.done} downloaded`, color: COLOR.good, dim: false };
  }
  if (s.lastError) return { text: "retrying", color: COLOR.warn, dim: false };
  if (!s.lastRunAt) return { text: "due now", dim: true };
  const nextIn = Math.max(0, s.lastRunAt + SCHEDULE_INTERVAL_MS - now);
  const min = Math.ceil(nextIn / 60_000);
  return { text: `next in ${min}m`, dim: true };
}

export function Scheduled() {
  const { scheduler, region, contentWidth, listRows, setNotice } = useStore();
  const schedules = useSchedules(scheduler);
  const focused = region === "content";

  const total = schedules.length;
  const [cursor, setCursor] = useState(0);
  const clamped = Math.min(cursor, Math.max(0, total - 1));

  useInput(
    (input, key) => {
      if (key.upArrow || input === "k") setCursor(wrapStep(clamped, -1, total));
      else if (key.downArrow || input === "j") setCursor(wrapStep(clamped, 1, total));
      else {
        const s = schedules[clamped];
        if (!s) return;
        if (input === "x" || input === "c") {
          scheduler.remove(s.id);
          setNotice(`Removed schedule: ${truncate(cleanText(s.query), 32)}`);
        } else if (input === "r" && s.status === "active") {
          scheduler.runNow(s.id);
          setNotice(`Searching now: ${truncate(cleanText(s.query), 32)}`);
        }
      }
    },
    { isActive: focused && total > 0 },
  );

  const panelH = Math.max(5, listRows - 1);
  const activeCount = schedules.filter((s) => s.status === "active").length;

  if (total === 0) {
    return (
      <Panel title="scheduled" width={contentWidth} focused={focused} height={panelH}>
        <Text dimColor>
          No scheduled searches. Search for something and press S to re-run it every 15 minutes
          until the first fresh result downloads.
        </Text>
      </Panel>
    );
  }

  const rows = Math.max(1, panelH - 2);
  const start = windowStart(clamped, total, rows);
  const visible = schedules.slice(start, start + rows);
  const now = Date.now();

  return (
    <Panel
      title="scheduled"
      width={contentWidth}
      focused={focused}
      count={activeCount > 0 ? `(${activeCount})` : undefined}
      height={panelH}
    >
      <Box>
        <Text dimColor>
          Every 15 minutes until satisfied. r runs one now, x removes it.
        </Text>
      </Box>

      <Box flexDirection="column" marginTop={1}>
        <Box>
          <Box width={MARK} flexShrink={0} />
          <Box width={GUTTER} flexShrink={0} />
          <Box flexGrow={1} minWidth={0} marginLeft={1}>
            <Text bold dimColor>Search</Text>
          </Box>
          <Box width={12} flexShrink={0} marginLeft={1} justifyContent="flex-end">
            <Text bold dimColor>Last run</Text>
          </Box>
          <Box width={STATUS_W} flexShrink={0} marginLeft={1} justifyContent="flex-end">
            <Text bold dimColor>Status</Text>
          </Box>
          <Box width={SRC_W} flexShrink={0} marginLeft={1} justifyContent="flex-end">
            <Text bold dimColor>Src</Text>
          </Box>
        </Box>

        {visible.map((s, i) => {
          const here = start + i === clamped && focused;
          const st = statusCell(s, now);
          const ss =
            s.source === "any"
              ? { tag: s.group === "all" ? "all" : s.group.toLowerCase().slice(0, 3), color: COLOR.good }
              : sourceStyle(s.source);
          const activeRow = s.status === "active";
          const label =
            s.status === "satisfied" && s.satisfiedName
              ? `${s.query}  ${ICON.dot}  ${cleanText(s.satisfiedName)}`
              : s.query;
          return (
            <Box key={s.id}>
              <Box width={MARK} flexShrink={0}>
                <Text color={COLOR.accent} bold>{here ? ICON.pointer : ""}</Text>
              </Box>
              <Box width={GUTTER} flexShrink={0}>
                <Text color={activeRow ? COLOR.accent : COLOR.good} dimColor={!activeRow && !here}>
                  {activeRow ? ICON.pending : ICON.done}
                </Text>
              </Box>
              <Box flexGrow={1} minWidth={0} marginLeft={1}>
                <Text
                  wrap="truncate-end"
                  bold={here}
                  color={here ? COLOR.accent : undefined}
                  dimColor={!here || !activeRow}
                >
                  {cleanText(label)}
                </Text>
              </Box>
              <Box width={12} flexShrink={0} marginLeft={1} justifyContent="flex-end">
                <Text dimColor>{s.lastRunAt ? formatRelative(s.lastRunAt / 1000) || "-" : "-"}</Text>
              </Box>
              <Box width={STATUS_W} flexShrink={0} marginLeft={1} justifyContent="flex-end">
                <Text color={st.color} dimColor={st.dim}>{truncate(st.text, STATUS_W)}</Text>
              </Box>
              <Box width={SRC_W} flexShrink={0} marginLeft={1} justifyContent="flex-end">
                <Text color={ss.color} dimColor={!here}>{ss.tag}</Text>
              </Box>
            </Box>
          );
        })}
      </Box>
    </Panel>
  );
}
