import { useEffect, useState } from "react";
import { Text } from "ink";
import { COLOR, ICON, lerpHex } from "../theme";

// Nintendo-style juice for the notice line: a sparkle burst pops in, the color
// pulses bright→green a couple of times, then everything settles. The point is
// that a download added from the results list registers in the corner of the
// eye without yanking the user over to the Downloads tab.
const BURST = ["✧", "✦", "✹", "✸", "✶", "✦"];
const TICK_MS = 80;
const PULSE_FRAMES = 16; // two full bright↔green swings after the burst
const TOTAL = BURST.length + PULSE_FRAMES;

export function JuicyNotice({ text }: { text: string }) {
  const [frame, setFrame] = useState(0);
  useEffect(() => {
    setFrame(0);
    const timer = setInterval(() => {
      setFrame((f) => {
        const next = f + 1;
        if (next >= TOTAL) clearInterval(timer);
        return Math.min(next, TOTAL);
      });
    }, TICK_MS);
    timer.unref?.();
    return () => clearInterval(timer);
  }, [text]);

  const animating = frame < TOTAL;
  let color: string = COLOR.good;
  if (frame < BURST.length) {
    color = lerpHex(COLOR.bright, COLOR.good, frame / BURST.length);
  } else if (animating) {
    const t = (frame - BURST.length) / PULSE_FRAMES;
    // Cosine swing between green and bright, decaying back to green.
    const swing = Math.abs(Math.cos(t * Math.PI * 2)) * (1 - t);
    color = lerpHex(COLOR.good, COLOR.bright, swing);
  }
  const icon = frame < BURST.length ? BURST[frame] : ICON.done;

  return (
    <Text bold={animating} color={color} wrap="truncate-end">
      {`${icon} ${text}`}
    </Text>
  );
}
