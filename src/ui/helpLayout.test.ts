import { describe, it, expect } from "vitest";
import { MEASURED, pickLayout } from "./helpLayout";
import { HELP_GROUPS } from "./keymap";

describe("help layout measurement", () => {
  it("keeps every help group visible exactly once in every packing", () => {
    const groups = HELP_GROUPS.map((_, index) => index);
    for (const measured of MEASURED) {
      expect(measured.layout.flat().sort((a, b) => a - b)).toEqual(groups);
      expect(measured.gridH).toBeGreaterThan(0);
    }
  });

  it("uses the widest packing that fits without horizontal overflow", () => {
    for (const cols of [40, 60, 72, 75, 76, 80, 108, 109, 130, 137, 138, 140]) {
      const selected = pickLayout(cols);
      if (selected.width > cols - 2) expect(selected.layout).toHaveLength(1);
      else {
        expect(selected.width).toBeLessThanOrEqual(cols - 2);
        for (const wider of MEASURED.filter((m) => m.layout.length > selected.layout.length))
          expect(wider.width).toBeGreaterThan(cols - 2);
      }
    }
  });
});
