import { promises as fs } from "node:fs";
import path from "node:path";
import { describe, it, expect, afterEach } from "vitest";
import { loadConfig, defaultCompletedDir } from "./config";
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
