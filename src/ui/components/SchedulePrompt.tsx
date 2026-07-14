import { useState } from "react";
import { Box, Text, useInput } from "ink";
import { Panel } from "./Panel";
import { PromptHints } from "./PromptHints";
import { CATEGORIES } from "../store";
import { SOURCES } from "../../sources/registry";
import { wrapStep } from "../move";
import { COLOR, ICON, sourceStyle } from "../theme";
import { cleanText, truncate } from "../../util/format";
import type { Source, SourceGroup } from "../../sources/types";

export interface ScheduleChoice {
  group: SourceGroup | "all";
  // "any" = poll every source in the category (the default choice).
  source: Source | "any";
}

interface SchedulePromptProps {
  width: number;
  query: string;
  onSubmit: (choice: ScheduleChoice) => void;
  onCancel: () => void;
}

function sourcesFor(group: SourceGroup | "all"): Source[] {
  if (group === "all") return [...SOURCES];
  return SOURCES.filter((s) => s.groups?.includes(group));
}

// Two-step picker for a scheduled search: category first (narrows the list),
// then the single source the schedule polls. esc backs out one step at a time.
export function SchedulePrompt({ width, query, onSubmit, onCancel }: SchedulePromptProps) {
  const [group, setGroup] = useState<SourceGroup | "all" | null>(null);
  const [cursor, setCursor] = useState(0);

  const categories = CATEGORIES.map((c) => ({
    key: c.group ?? ("all" as const),
    label: c.label,
  }));
  const sources = group !== null ? sourcesFor(group) : [];
  // Row 0 of the source step is "Any source" — no torrent-site homework
  // required; picking one site stays available below it.
  const count = group === null ? categories.length : sources.length + 1;
  const clamped = Math.min(cursor, Math.max(0, count - 1));

  useInput((input, key) => {
    if (key.escape) {
      if (group !== null) {
        setGroup(null);
        setCursor(0);
        return;
      }
      onCancel();
      return;
    }
    if (key.upArrow || input === "k") setCursor(wrapStep(clamped, -1, count));
    else if (key.downArrow || input === "j") setCursor(wrapStep(clamped, 1, count));
    else if (key.return) {
      if (group === null) {
        const cat = categories[clamped];
        if (!cat) return;
        setGroup(cat.key);
        setCursor(0);
        return;
      }
      if (clamped === 0) {
        onSubmit({ group, source: "any" });
        return;
      }
      const src = sources[clamped - 1];
      if (src) onSubmit({ group, source: src });
    }
  });

  const title =
    group === null
      ? "schedule search · pick a category"
      : "schedule search · pick a source";

  return (
    <Box flexDirection="column" width={width}>
      <Panel title={title} width={width} focused height={count + 3}>
        <Box>
          <Text dimColor wrap="truncate-end">
            {`"${truncate(cleanText(query), width - 30)}"  ${ICON.dot}  every 15 min until downloaded`}
          </Text>
        </Box>
        <Box flexDirection="column" marginTop={1}>
          {group === null
            ? categories.map((c, i) => {
                const here = i === clamped;
                return (
                  <Box key={c.label}>
                    <Box width={2} flexShrink={0}>
                      <Text color={COLOR.accent} bold>{here ? ICON.pointer : ""}</Text>
                    </Box>
                    <Text bold={here} color={here ? COLOR.accent : undefined} dimColor={!here}>
                      {c.label}
                    </Text>
                  </Box>
                );
              })
            : [
                (() => {
                  const here = clamped === 0;
                  return (
                    <Box key="any">
                      <Box width={2} flexShrink={0}>
                        <Text color={COLOR.accent} bold>{here ? ICON.pointer : ""}</Text>
                      </Box>
                      <Box width={5} flexShrink={0}>
                        <Text color={COLOR.good} dimColor={!here}>ALL</Text>
                      </Box>
                      <Text bold={here} color={here ? COLOR.accent : undefined} dimColor={!here}>
                        Any source (best result wins)
                      </Text>
                    </Box>
                  );
                })(),
                ...sources.map((s, i) => {
                  const here = i + 1 === clamped;
                  const ss = sourceStyle(s.id);
                  return (
                    <Box key={s.id}>
                      <Box width={2} flexShrink={0}>
                        <Text color={COLOR.accent} bold>{here ? ICON.pointer : ""}</Text>
                      </Box>
                      <Box width={5} flexShrink={0}>
                        <Text color={ss.color} dimColor={!here}>{ss.tag}</Text>
                      </Box>
                      <Text bold={here} color={here ? COLOR.accent : undefined} dimColor={!here}>
                        {s.label}
                      </Text>
                    </Box>
                  );
                }),
              ]}
        </Box>
      </Panel>
      <Box marginTop={1}>
        <PromptHints submitLabel={group === null ? "pick category" : "schedule"} />
      </Box>
    </Box>
  );
}
