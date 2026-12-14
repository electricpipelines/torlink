import { promises as fs } from "node:fs";
import path from "node:path";
import { describe, it, expect, afterEach } from "vitest";
import { loadConfig, defaultCompletedDir, DEFAULT_SEASON_WAIT_HOURS } from "./config";
import { DEFAULT_COPY_STALL_SECONDS } from "../copy/rsync";
import { configFile } from "./paths";

async function writeConfig(data: unknown): Promise<void> {
  await fs.mkdir(path.dirname(configFile), { recursive: true });
  await fs.writeFile(configFile, JSON.stringify(data), "utf8");
}

afterEach(async () => {
  await fs.rm(configFile, { force: true }).catch(() => {});
});

describe("loadConfig seed/completedDir defaults", () => {
  it("defaults to leech-only with the Plex completed folder when no config exists", async () => {
    const cfg = await loadConfig();
    expect(cfg.seed).toBe(false);
    expect(cfg.completedDir).toBe(defaultCompletedDir);
  });

  it("a config without the new keys gets the same defaults", async () => {
    await writeConfig({ downloadDir: "/dl", trackers: [] });
    const cfg = await loadConfig();
    expect(cfg.seed).toBe(false);
    expect(cfg.completedDir).toBe(defaultCompletedDir);
  });

  it("seed: true opts back into seeding", async () => {
    await writeConfig({ seed: true });
    const cfg = await loadConfig();
    expect(cfg.seed).toBe(true);
  });

  it('an explicit "" completedDir disables the copy pipeline (not defaulted away)', async () => {
    await writeConfig({ completedDir: "" });
    const cfg = await loadConfig();
    expect(cfg.completedDir).toBe("");
  });

  it("a custom completedDir is honored", async () => {
    await writeConfig({ completedDir: "/Volumes/media/tv" });
    const cfg = await loadConfig();
    expect(cfg.completedDir).toBe("/Volumes/media/tv");
  });
});

describe("loadConfig seasonWaitHours", () => {
  it("defaults when the key is missing", async () => {
    await writeConfig({ downloadDir: "/dl" });
    expect((await loadConfig()).seasonWaitHours).toBe(DEFAULT_SEASON_WAIT_HOURS);
  });

  it("honors a custom wait, including 0", async () => {
    await writeConfig({ seasonWaitHours: 0 });
    expect((await loadConfig()).seasonWaitHours).toBe(0);
    await writeConfig({ seasonWaitHours: 12.5 });
    expect((await loadConfig()).seasonWaitHours).toBe(12.5);
  });

  it.each([["6"], [-1], [169], [null]])("rejects %j instead of silently using the default", async (value) => {
    await writeConfig({ seasonWaitHours: value });
    await expect(loadConfig()).rejects.toThrow("seasonWaitHours");
  });
});

describe("loadConfig copyStallSeconds", () => {
  it("defaults when the key is missing", async () => {
    await writeConfig({ downloadDir: "/dl" });
    expect((await loadConfig()).copyStallSeconds).toBe(DEFAULT_COPY_STALL_SECONDS);
  });

  it("honors a custom value", async () => {
    await writeConfig({ copyStallSeconds: 300 });
    expect((await loadConfig()).copyStallSeconds).toBe(300);
  });

  it.each([["120"], [14], [3601], [60.5], [null]])("rejects %j instead of silently using the default", async (value) => {
    await writeConfig({ copyStallSeconds: value });
    await expect(loadConfig()).rejects.toThrow("copyStallSeconds");
  });
});
