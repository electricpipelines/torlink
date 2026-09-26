import path from "node:path";
import WebTorrent, { type Torrent, type Wire } from "webtorrent";

export interface TorrentProgress {
  progress: number;
  downloaded: number;
  total: number;
  speed: number;
  uploadSpeed: number;
  uploaded: number;
  peers: number;
  timeRemaining: number;
  name: string;
}

export interface TorrentMeta {
  name: string;
  total: number;
  files: number;
  // The .torrent metadata (piece hashes), available once metadata arrives. We
  // persist it so a later re-seed can verify the on-disk file without having to
  // re-fetch metadata from the swarm (which a bare magnet would require).
  torrentFile?: Uint8Array;
}

// `roots` are the real top-level on-disk paths webtorrent wrote (the file or
// folder under the download dir), derived from its own file list — never
// guessed from the torrent name. Callers that relocate a finished download copy
// these.
export interface DoneInfo {
  roots: string[];
}

export interface AddHandlers {
  onMetadata?: (meta: TorrentMeta) => void;
  onDone?: (info: DoneInfo) => void;
  onError?: (message: string) => void;
}

export function message(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

// The distinct top-level entries webtorrent created on disk for this torrent:
// the first path segment of each file, resolved against the download dir. A
// single-file torrent yields the file itself; a multi-file torrent yields its
// container folder. Empty only if webtorrent reports no files (should never
// happen at "done").
function onDiskRoots(torrent: Torrent): string[] {
  const segments = new Set<string>();
  for (const f of torrent.files) {
    const first = f.path.split(/[\\/]/)[0];
    if (first) segments.add(first);
  }
  return [...segments].map((s) => path.join(torrent.path, s));
}

// Leech-only guard: keep every peer choked so no piece data ever leaves.
// `uploads: 0` stops the periodic rechoke loop from opening slots, but
// webtorrent still unchokes each peer once, unconditionally, on its first
// "interested" — blanking wire.unchoke() covers that path too. While a wire
// stays choked (amChoking), bittorrent-protocol rejects every piece request,
// and webtorrent never grants BEP6 allowed-fast pieces, so the choke is total.
function muzzle(torrent: Torrent): void {
  torrent.on("wire", (wire: Wire) => {
    wire.unchoke = () => {};
  });
}

export class TorrentEngine {
  private client: WebTorrent | null = null;
  private torrents = new Map<string, Torrent>();
  // When false, every torrent is added leech-only (see muzzle).
  private seedEnabled = true;

  setSeedEnabled(enabled: boolean): void {
    this.seedEnabled = enabled;
  }

  private ensureClient(): WebTorrent {
    if (!this.client) {
      // On macOS, mDNSResponder occupies UDP port 5350 — the NAT-PMP
      // client port. Binding it fails asynchronously with EADDRINUSE,
      // and since the PMP client is a raw EventEmitter with no error
      // listener, the error surfaces as an uncaughtException that kills
      // the app the moment a download starts. NAT-PMP can never succeed
      // on macOS because the port is permanently taken, so disable it
      // and let UPnP handle NAT traversal instead.
      //
      // TORLINK_NO_UTP turns uTP off. It stays on by default, the way every
      // major client ships it, but webtorrent can exhaust the socket pool with
      // it: `utp-native` multiplexes perfectly well (UTP.prototype.connect
      // reuses an existing binding) and webtorrent already holds a bound uTP
      // socket on the TCP port, yet lib/torrent.js dials through the
      // module-level `UTP.connect`, which allocates a fresh UDP socket per
      // outgoing peer. Sockets then scale with peer count until the ephemeral
      // port pool or buffer space runs out (WSAENOBUFS on Windows, EMFILE
      // against the fd limit elsewhere), and a failed bind is re-emitted on an
      // emitter nothing listens to, so it arrives as an uncaughtException and
      // kills the process. The opt-out is a workaround until that dial path is
      // fixed upstream.
      const opts = {
        ...(process.env.TORLINK_NO_UTP ? { utp: false } : {}),
        ...(process.platform === "darwin" ? { natPmp: false } : {}),
      };
      this.client = new WebTorrent(opts);
      this.client.on("error", () => {});
    }
    return this.client;
  }

  // `source` is a magnet URI, an infoHash, or a path to a .torrent file. Seeding
  // an existing file passes the stored .torrent path so webtorrent can verify it
  // locally instead of re-fetching metadata from the swarm.
  // `announce` supplements whatever trackers are already in the source URI;
  // webtorrent dedupes internally.
  add(
    id: string,
    source: string,
    dir: string,
    handlers: AddHandlers,
    announce?: string[],
  ): void {
    const client = this.ensureClient();
    const existing = this.torrents.get(id);
    if (existing) {
      this.torrents.delete(id);
      try {
        existing.destroy();
      } catch {}
    }

    const opts: { path: string; announce?: string[]; uploads?: number } = { path: dir };
    if (announce && announce.length > 0) opts.announce = announce;
    if (!this.seedEnabled) opts.uploads = 0;
    let torrent: Torrent;
    try {
      torrent = client.add(source, opts);
    } catch (e) {
      handlers.onError?.(message(e));
      return;
    }
    if (!this.seedEnabled) muzzle(torrent);
    this.torrents.set(id, torrent);

    torrent.on("metadata", () => {
      handlers.onMetadata?.({
        name: torrent.name,
        total: torrent.length,
        files: torrent.files?.length ?? 0,
        torrentFile: torrent.torrentFile,
      });
    });
    torrent.on("done", () => {
      // A finished torrent is a complete, verified torrent: keep it alive so it
      // can seed. The queue owns its lifetime from here (remove/destroy/copy).
      handlers.onDone?.({ roots: onDiskRoots(torrent) });
    });
    torrent.on("error", (err: unknown) => {
      handlers.onError?.(message(err));
      this.torrents.delete(id);
      try {
        torrent.destroy();
      } catch {}
    });
  }

  // The TCP port the client accepts incoming peers on (diagnostics / tests).
  listenPort(): number | null {
    return this.client?.torrentPort ?? null;
  }

  // A torrent's file paths relative to its download dir, top-level folder
  // included; empty before metadata arrives or once the torrent is gone.
  filePaths(id: string): string[] {
    return (this.torrents.get(id)?.files ?? []).map((file) => file.path);
  }

  stats(id: string): TorrentProgress | null {
    const t = this.torrents.get(id);
    if (!t) return null;

    let progress = 0;
    let downloaded = 0;
    let total = 0;
    let speed = 0;
    let uploadSpeed = 0;
    let uploaded = 0;
    let peers = 0;
    let timeRemaining = Infinity;
    let name = "";

    try {
      progress = t.progress || 0;
      downloaded = t.downloaded || 0;
      total = t.length || 0;
      speed = t.downloadSpeed || 0;
      uploadSpeed = t.uploadSpeed || 0;
      uploaded = t.uploaded || 0;
      peers = t.numPeers || 0;
      timeRemaining = typeof t.timeRemaining === "number" && !isNaN(t.timeRemaining) ? t.timeRemaining : Infinity;
      name = t.name || "";
    } catch {
      // Every stat is read inside this try on purpose: webtorrent getters can
      // throw before metadata parses and on a torrent in an error state, and
      // stats() runs from the poll interval, where an escaping throw is an
      // uncaught exception. Partial numbers beat a dead poller.
    }

    return {
      progress,
      downloaded,
      total,
      speed,
      uploadSpeed,
      uploaded,
      peers,
      timeRemaining,
      name,
    };
  }

  remove(id: string): void {
    const t = this.torrents.get(id);
    this.torrents.delete(id);
    if (t) {
      try {
        t.destroy();
      } catch {}
    }
  }

  // Like remove(), but resolves only once webtorrent has finished tearing the
  // torrent down (its destroy callback), so the file handles are closed before
  // a caller copies or relocates the files. Resolves immediately if the id is
  // unknown.
  release(id: string): Promise<void> {
    const t = this.torrents.get(id);
    this.torrents.delete(id);
    if (!t) return Promise.resolve();
    return new Promise<void>((resolve) => {
      try {
        t.destroy(() => resolve());
      } catch {
        resolve();
      }
    });
  }

  destroy(): void {
    this.torrents.clear();
    // Never block shutdown on webtorrent's async teardown: hand off the client
    // destroy to a later tick and let the OS reclaim sockets if we exit first.
    const client = this.client;
    this.client = null;
    if (client) {
      setImmediate(() => {
        try {
          client.destroy();
        } catch {}
      });
    }
  }
}
