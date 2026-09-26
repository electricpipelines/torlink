// Offline release simulation with real torrent transfers. All state and payloads
// are temporary; no public torrent index or user queue is accessed.
import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { TorrentResult } from "../src/sources/types";

async function main(): Promise<void> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "torlink-season-transfer-"));
  process.env.TORLINK_STATE_DIR = path.join(root, "state");
  const [{ default: WebTorrent }, { DownloadQueue }, { SeasonFollower }, { SeasonStorage }] = await Promise.all([
    import("webtorrent"), import("../src/download/queue"), import("../src/seasons/follower"), import("../src/seasons/persist"),
  ]);
  const seed = new WebTorrent({ dht: false, tracker: false, lsd: false, natPmp: false, natUpnp: false });
  const queue = new DownloadQueue();
  queue.setSeedEnabled(false);
  const storage = new SeasonStorage();
  let released = 1;
  const torrents: TorrentResult[] = [];
  const downloadDir = path.join(root, "downloads");
  const names = ["Fixture.Show.S01E01.1080p.txt", "Fixture.Show.S01E02.1080p.txt"];
  const payloads = [Buffer.alloc(128 * 1024, 65), Buffer.alloc(128 * 1024, 66)];
  for (let i = 0; i < names.length; i++) {
    const file = path.join(root, names[i]!);
    await fs.writeFile(file, payloads[i]!);
    const torrent = await new Promise<import("webtorrent").Torrent>((resolve, reject) => {
      seed.once("error", reject);
      seed.seed(file, { announce: [] }, resolve);
    });
    torrents.push({ name: names[i]!, infoHash: torrent.infoHash, source: "tpb-tv" as const,
      magnet: `magnet:?xt=urn:btih:${torrent.infoHash}&x.pe=127.0.0.1:${seed.torrentPort}`,
      sizeBytes: payloads[i]!.length, seeders: 1, leechers: 0, added: Math.floor(Date.now() / 1000) });
  }
  const deps = { queue, storage, getDownloadDir: () => downloadDir, getCopyJobs: () => [],
    search: async () => torrents.slice(0, released), waitMs: 0 };
  let follower = new SeasonFollower(deps);
  const waitForHistory = async (count: number): Promise<void> => {
    const deadline = Date.now() + 20_000;
    while (queue.getHistory().length < count) {
      const failed = queue.getItems().find((item) => item.status === "failed");
      if (failed) throw new Error(failed.error);
      if (Date.now() > deadline) throw new Error(`Timed out waiting for ${count} completed episodes`);
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  };
  try {
    const id = follower.add({ show: "Fixture Show", season: 1, startingEpisode: 1, quality: "1080p" });
    await waitForHistory(1);
    assert.deepEqual(await fs.readFile(path.join(downloadDir, names[0]!)), payloads[0]);
    assert.equal(storage.load()[0]!.status, "active");
    released = 2;
    await follower.runNow(id);
    await waitForHistory(2);
    assert.deepEqual(await fs.readFile(path.join(downloadDir, names[1]!)), payloads[1]);
    follower.suspend();
    follower = new SeasonFollower(deps);
    await follower.runNow(id);
    assert.equal(queue.getHistory().length, 2);
    assert.equal(queue.getItems().length, 0);
    assert.deepEqual(storage.load()[0]!.episodes.map((e) => e.episode), [1, 2]);
    process.stdout.write(JSON.stringify({ result: "pass", completedEpisodes: 2, bytesVerified: 262144, restartDuplicates: 0 }) + "\n");
  } finally {
    follower.suspend();
    queue.suspend();
    await new Promise<void>((resolve) => seed.destroy(() => resolve()));
    await fs.rm(root, { recursive: true, force: true });
  }
}

main().then(() => process.exit(0), (error: unknown) => {
  process.stderr.write(JSON.stringify({ result: "fail", error: String(error) }) + "\n");
  process.exit(1);
});
