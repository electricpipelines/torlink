import { useState } from "react";
import { Box, Text, useInput } from "ink";
import { useStore, useCopyJobs } from "../store";
import { Panel } from "./Panel";
import { ProgressBar } from "./ProgressBar";
import { wrapStep, windowStart } from "../move";
import { COLOR, GUTTER, ICON, sourceStyle } from "../theme";
import { cleanText, formatBytes, formatBytesPerSec, truncate } from "../../util/format";
import type { CopyJob } from "../../copy/types";

const ROWS_PER_JOB = 2;
const MARK = 2;
const QUEUED = "#7c7785";

function statusColor(status: CopyJob["status"]): string {
  if (status === "failed") return COLOR.bad;
  if (status === "done") return COLOR.good;
  if (status === "queued") return QUEUED;
  return COLOR.accent;
}

function statusIcon(status: CopyJob["status"]): string {
  if (status === "failed") return ICON.error;
  if (status === "done") return ICON.done;
  if (status === "queued") return ICON.pending;
  return ICON.up;
}

function rightStats(j: CopyJob): string {
  if (j.status === "copying") {
    const speed = formatBytesPerSec(j.speed) || "…";
    if (j.verifying) return j.copiedBytes > 0 ? `verifying  ${j.progress}%  ${speed}` : "verifying…";
    return `${j.progress}%  ${speed}  ${formatBytes(j.copiedBytes)}`;
  }
  if (j.status === "queued") return "queued";
  if (j.status === "done") return `copied to ${truncate(j.dest, 28)}`;
  return truncate(j.error || "failed", 40);
}

export function Copying() {
  const { copy, region, contentWidth, listRows, openDownloadFolder } = useStore();
  const jobs = useCopyJobs(copy);
  const focused = region === "content";

  const total = jobs.length;
  const [cursor, setCursor] = useState(0);
  const clamped = Math.min(cursor, Math.max(0, total - 1));

  useInput(
    (input, key) => {
      if (key.upArrow || input === "k") setCursor(wrapStep(clamped, -1, total));
      else if (key.downArrow || input === "j") setCursor(wrapStep(clamped, 1, total));
      else {
        const j = jobs[clamped];
        if (!j) return;
        if (input === "r") copy.retry(j.id);
        else if (input === "c") copy.cancel(j.id);
        else if (input === "e") openDownloadFolder(j.dest);
      }
    },
    { isActive: focused && total > 0 },
  );

  const panelH = Math.max(5, listRows - 1);

  if (total === 0) {
    return (
      <Panel title="copying" width={contentWidth} focused={focused} height={panelH}>
        <Text dimColor>
          Nothing to copy. Finished downloads are rsync-copied to the completed folder and show
          progress here.
        </Text>
      </Panel>
    );
  }

  const activeCount = jobs.filter((j) => j.status === "queued" || j.status === "copying").length;
  const maxJobs = Math.max(1, Math.floor(Math.max(1, panelH - 1) / ROWS_PER_JOB));
  const start = windowStart(clamped, total, maxJobs);
  const visible = jobs.slice(start, start + maxJobs);

  const inner = contentWidth - 4;
  const gap = 2;
  const barW = Math.max(8, Math.min(28, Math.floor(inner * 0.4)));
  const statsW = Math.max(6, inner - MARK - GUTTER - barW - gap);

  return (
    <Panel
      title="copying"
      width={contentWidth}
      focused={focused}
      count={activeCount > 0 ? `(${activeCount})` : undefined}
      height={panelH}
    >
      {visible.map((j, i) => {
        const here = start + i === clamped && focused;
        const sc = statusColor(j.status);
        const ss = sourceStyle(j.source);
        return (
          <Box key={j.id} flexDirection="column">
            <Box>
              <Box width={MARK} flexShrink={0}>
                <Text color={COLOR.accent} bold>
                  {here ? ICON.pointer : ""}
                </Text>
              </Box>
              <Box width={GUTTER} flexShrink={0}>
                <Text color={sc}>{statusIcon(j.status)}</Text>
              </Box>
              <Box flexGrow={1} minWidth={0}>
                <Text
                  wrap="truncate-end"
                  bold={here}
                  color={here ? COLOR.accent : undefined}
                  dimColor={!here}
                >
                  {cleanText(j.name)}
                </Text>
              </Box>
              <Box width={10} flexShrink={0} marginLeft={1} justifyContent="flex-end">
                <Text dimColor>{j.sizeBytes > 0 ? formatBytes(j.sizeBytes) : "-"}</Text>
              </Box>
              <Box width={4} flexShrink={0} marginLeft={1} justifyContent="flex-end">
                <Text color={j.source ? ss.color : undefined} dimColor={!j.source || !here}>
                  {j.source ? ss.tag : "mag"}
                </Text>
              </Box>
            </Box>
            <Box>
              <Box width={MARK + GUTTER} flexShrink={0} />
              <ProgressBar
                pct={j.status === "done" ? 100 : j.progress}
                width={barW}
                color={sc}
                animate={j.status === "copying"}
              />
              <Box marginLeft={gap} flexShrink={0}>
                <Text dimColor>{truncate(rightStats(j), statsW)}</Text>
              </Box>
            </Box>
          </Box>
        );
      })}
    </Panel>
  );
}
