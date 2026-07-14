import { describe, it, expect } from "vitest";
import { MEASURED, pickLayout } from "./helpLayout";

describe("help layout measurement", () => {
  it("derives packing widths and grid heights from HELP_GROUPS", () => {
    expect(MEASURED.map((m) => m.width)).toEqual([124, 103, 67, 41]);
    expect(MEASURED.map((m) => m.gridH)).toEqual([13, 18, 22, 40]);
  });

  it("picks the widest packing that fits inside cols - 2", () => {
    expect(pickLayout(140).layout).toHaveLength(4);
    expect(pickLayout(126).layout).toHaveLength(4);
    expect(pickLayout(125).layout).toHaveLength(3);
    expect(pickLayout(105).layout).toHaveLength(3);
    expect(pickLayout(104).layout).toHaveLength(2);
    expect(pickLayout(80).layout).toHaveLength(2);
    expect(pickLayout(69).layout).toHaveLength(2);
    expect(pickLayout(68).layout).toHaveLength(1);
    expect(pickLayout(60).layout).toHaveLength(1);
    expect(pickLayout(40).layout).toHaveLength(1);
  });
});
