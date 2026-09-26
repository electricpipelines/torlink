import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);
const {
  PATCHED_SHA256,
  WEBTORRENT_VERSION,
  transformSource,
  verifyInstalledPatch,
} = require("./apply-webtorrent-peer-churn-patch.cjs");

describe("WebTorrent peer-churn install patch", () => {
  it("pins the dependency version that the patch was authored against", () => {
    const packageJson = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));

    expect(packageJson.dependencies.webtorrent).toBe(WEBTORRENT_VERSION);
  });

  it("verifies the installed dependency by its complete patched hash", () => {
    expect(PATCHED_SHA256).toHaveLength(64);
    expect(() => verifyInstalledPatch()).not.toThrow();
  });

  it("fails when the expected upstream source is absent", () => {
    expect(() => transformSource("unrecognized source")).toThrow(
      "missing pending-connection dependency source",
    );
  });
});
