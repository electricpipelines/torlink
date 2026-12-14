import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it, expect } from "vitest";
import { probeDest } from "./probe";

describe("probeDest", () => {
  it("reports ok for a directory that answers", async () => {
    expect(await probeDest(os.tmpdir())).toBe("ok");
  });

  it("reports missing for a path that does not exist", async () => {
    expect(await probeDest(path.join(os.tmpdir(), `torlink-no-such-${Date.now()}`))).toBe("missing");
  });

  it("reports missing for a file", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "torlink-probe-"));
    const file = path.join(dir, "f");
    await fs.writeFile(file, "x");
    expect(await probeDest(file)).toBe("missing");
    await fs.rm(dir, { recursive: true, force: true });
  });

  it("reports timeout when the check does not answer in time", async () => {
    const started = Date.now();
    // Stand-in for a hung mount: a check that outlives the deadline.
    expect(await probeDest("/ignored", 200, ["sleep", "5"])).toBe("timeout");
    expect(Date.now() - started).toBeLessThan(2000);
  });
});
