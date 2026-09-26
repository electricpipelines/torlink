import { useState } from "react";
import { Box, Text, useInput } from "ink";
import { Panel } from "./Panel";
import { TextField } from "./TextField";
import { QUALITIES, validateSeasonInput, type SeasonInput } from "../../seasons/types";
import { COLOR } from "../theme";

export function SeasonPrompt({ width, query, onSubmit, onCancel }: {
  width: number; query: string; onSubmit: (input: SeasonInput) => void; onCancel: () => void;
}) {
  const [step, setStep] = useState(0);
  const [show, setShow] = useState(query);
  const [season, setSeason] = useState("1");
  const [episode, setEpisode] = useState("1");
  const [qualityIndex, setQualityIndex] = useState(0);
  const [error, setError] = useState("");
  const quality = QUALITIES[qualityIndex]!;
  const labels = ["show title (year optional: without it, releases with or without a year match)", "season (1–99)", "starting episode (1–999)", "quality", "review"];
  const values = [show, season, episode];

  function submitText(value: string): void {
    try {
      const trimmed = value.trim();
      const input = { show: step === 0 ? trimmed : show, season: 1, startingEpisode: 1, quality };
      if (step === 1 || step === 2) {
        if (!/^\d{1,3}$/.test(trimmed)) throw new Error("Enter a whole number.");
        if (step === 1) input.season = Number(trimmed);
        else input.startingEpisode = Number(trimmed);
      }
      validateSeasonInput(input);
      if (step === 0) setShow(trimmed);
      if (step === 1) setSeason(trimmed);
      if (step === 2) setEpisode(trimmed);
      setError("");
      setStep(step + 1);
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
  }

  useInput((_input, key) => {
    if (key.escape) { onCancel(); return; }
    if (step === 3) {
      if (key.upArrow) setQualityIndex((qualityIndex + QUALITIES.length - 1) % QUALITIES.length);
      if (key.downArrow) setQualityIndex((qualityIndex + 1) % QUALITIES.length);
      if (key.return) setStep(4);
    } else if (step === 4 && key.return) {
      try {
        const input = { show, season: Number(season), startingEpisode: Number(episode), quality };
        validateSeasonInput(input);
        onSubmit(input);
      } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    }
  });

  return <Box flexDirection="column" width={width}>
    <Panel title={`follow season · ${labels[step]}`} width={width} focused height={8}>
      {step < 3 ? <TextField key={step} defaultValue={values[step]} maxLength={step === 0 ? 120 : 3}
        width={width - 6} onSubmit={submitText} /> : step === 3 ?
        QUALITIES.map((q, index) => <Text key={q} color={index === qualityIndex ? COLOR.accent : undefined}>
          {index === qualityIndex ? "› " : "  "}{q === "any" ? "Any quality (one release per episode)" : q}
        </Text>) : <>
          <Text>{show} · season {season} · from episode {episode}</Text>
          <Text>Quality: {quality} · Source: TPB TV</Text>
          <Text>Checks every 15 minutes while Torlnk is open; picks the most-seeded release after a wait.</Text>
          <Text>Existing episodes from this starting number are included.</Text>
        </>}
      <Text dimColor>Matches single episodes named Show S01E01; no season packs.</Text>
      {error ? <Text color={COLOR.warn}>{error}</Text> : null}
    </Panel>
    <Text dimColor>{step === 3 ? "↑↓ choose · " : ""}enter {step === 4 ? "follow season" : "next"} · esc cancel</Text>
  </Box>;
}
