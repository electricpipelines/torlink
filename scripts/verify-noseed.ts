/**
 * Proves leech-only mode (config `seed: false`) really never uploads piece
 * data: a peer wired straight to the engine stays choked and receives zero
 * bytes, while the same setup with seeding enabled transfers the whole file
 * (control, so a silent harness failure can't masquerade as a pass).
 *
 * Offline-deterministic like verify-seeding.ts: leechers run with
 * dht/tracker/lsd OFF and connect via addPeer, so the engine under test is the
 * only possible source of data.
 *
 *   npx tsx scripts/verify-noseed.ts
 */
import WebTorrent from "webtorrent";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { TorrentEngine } from "../src/download/engine";

const FILE_BYTES = 4 * 1024 * 1024; // 4 MB
const PULL_TIMEOUT = 20_000;
// How long a muzzled engine gets to (wrongly) start uploading. Generously past
// webtorrent's 10 s rechoke interval and its first-"interested" unchoke, so
// both leak paths would show up here if the guard missed them.
const CHOKE_WINDOW = 15_000;

function log(msg: string): void {
  process.stdout.write(`${msg}\n`);
}

function randomBytes(n: number): Buffer {
  const buf = Buffer.allocUnsafe(n);
  for (let i = 0; i < n; i++) buf[i] = (i * 31 + 7) & 0xff;
  return buf;
}

// Spin a leecher wired directly to the engine; resolve with what it managed to
// pull. Also reports whether the engine ever unchoked us — the protocol-level
// fact the guard is about. Event-driven (wire "unchoke"), not sampled: a 4 MB
// loopback transfer can complete faster than any polling interval.
function leech(
  source: string,
  port: number,
  dir: string,
  timeout: number,
): Promise<{ done: boolean; downloaded: number; everUnchoked: boolean }> {
  return new Promise((resolve) => {
    const client = new WebTorrent({ dht: false, tracker: false, lsd: false });
    const torrent = client.add(source, { path: dir, announce: [] });
    let settled = false;
    let everUnchoked = false;
    let rewire: ReturnType<typeof setInterval> | null = null;
    const timer = setTimeout(() => finish(false), timeout);
    const finish = (done: boolean): void => {
      if (settled) return;
      settled = true;
      const downloaded = client.torrents[0]?.downloaded ?? 0;
      clearTimeout(timer);
      if (rewire) clearInterval(rewire);
      client.destroy(() => resolve({ done, downloaded, everUnchoked }));
    };
    const wire = (): void => {
      torrent.addPeer(`[::1]:${port}`);
      torrent.addPeer(`127.0.0.1:${port}`);
    };
    torrent.on("wire", (w: { on(ev: string, fn: () => void): void }) => {
      w.on("unchoke", () => {
        everUnchoked = true;
      });
    });
    torrent.on("infoHash", () => {
      wire();
      rewire = setInterval(wire, 1000);
    });
    torrent.on("done", () => finish(true));
  });
}

async function waitSeederReady(
  engine: TorrentEngine,
  id: string,
  timeout: number,
): Promise<number> {
  const start = Date.now();
  for (;;) {
    const s = engine.stats(id);
    if (s && s.progress >= 1) return s.progress;
    if (Date.now() - start > timeout) return s?.progress ?? 0;
    await new Promise((r) => setTimeout(r, 200));
  }
}

async function main(): Promise<void> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "torlink-noseed-"));
  const seedDir = path.join(root, "seed");
  await fs.mkdir(seedDir, { recursive: true });
  const filePath = path.join(seedDir, "payload.bin");
  await fs.writeFile(filePath, randomBytes(FILE_BYTES));

  const minter = new WebTorrent({ dht: false, tracker: false, lsd: false });
  const { meta, infoHash } = await new Promise<{ meta: Uint8Array; infoHash: string }>(
    (resolve) => {
      minter.seed(filePath, { announce: [] }, (t) =>
        resolve({ meta: Uint8Array.from(t.torrentFile), infoHash: t.infoHash }),
      );
    },
  );
  await new Promise<void>((r) => minter.destroy(() => r()));
  const torrentPath = path.join(root, "meta.torrent");
  await fs.writeFile(torrentPath, meta);
  log(`payload ${FILE_BYTES} bytes, infoHash ${infoHash}`);

  let failures = 0;
  const check = (label: string, ok: boolean, detail: string): void => {
    log(`${ok ? "PASS" : "FAIL"}  ${label}  ${detail}`);
    if (!ok) failures++;
  };

  // 1) CONTROL — seeding enabled (default): the transfer must work, otherwise
  // a zero in the leech-only run below would prove nothing.
  {
    const engine = new TorrentEngine();
    engine.add(infoHash, torrentPath, seedDir, {
      onError: (m) => log(`control onError: ${m}`),
    });
    await waitSeederReady(engine, infoHash, 10_000);
    const port = engine.listenPort();
    const r = await leech(torrentPath, port ?? 0, path.join(root, "leech-ctl"), PULL_TIMEOUT);
    check(
      "control: seeding engine uploads",
      r.done && r.downloaded === FILE_BYTES && r.everUnchoked,
      `downloaded=${r.downloaded}/${FILE_BYTES} done=${r.done} everUnchoked=${r.everUnchoked}`,
    );
    engine.destroy();
    await new Promise((r) => setTimeout(r, 300));
  }

  // 2) LEECH-ONLY — same file, same wiring, seedEnabled(false): the peer must
  // stay choked for the whole window and receive nothing.
  {
    const engine = new TorrentEngine();
    engine.setSeedEnabled(false);
    engine.add(infoHash, torrentPath, seedDir, {
      onError: (m) => log(`noseed onError: ${m}`),
    });
    await waitSeederReady(engine, infoHash, 10_000);
    const port = engine.listenPort();
    log(`leech-only engine has the full file, listening on ${port}; wiring a peer for ${CHOKE_WINDOW / 1000}s`);
    const r = await leech(torrentPath, port ?? 0, path.join(root, "leech-mzl"), CHOKE_WINDOW);
    const s = engine.stats(infoHash);
    // engine "uploaded" counts raw wire bytes, so handshake/bitfield chatter
    // registers a few hundred bytes; any real piece transfer is ≥ one 16 KiB
    // block. The peer-side numbers are the exact ones: zero piece bytes, never
    // unchoked, never done.
    const BLOCK = 16 * 1024;
    check(
      "leech-only: peer stays choked, no piece data uploaded",
      !r.done && r.downloaded === 0 && !r.everUnchoked && (s?.uploaded ?? 0) < BLOCK,
      `downloaded=${r.downloaded} done=${r.done} everUnchoked=${r.everUnchoked} engineWireBytes=${s?.uploaded ?? 0} (< ${BLOCK})`,
    );
    engine.destroy();
  }

  await fs.rm(root, { recursive: true, force: true }).catch(() => {});

  log("");
  log(
    failures === 0
      ? "RESULT: leech-only is REAL ✓ (control uploads, muzzled engine uploads nothing)"
      : `RESULT: ${failures} check(s) FAILED`,
  );
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((e) => {
  log(`harness error: ${e instanceof Error ? e.stack : String(e)}`);
  process.exit(1);
});
