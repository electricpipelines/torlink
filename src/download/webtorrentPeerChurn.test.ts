import { EventEmitter } from "node:events";
import { afterEach, describe, expect, it, vi } from "vitest";
import Torrent from "webtorrent/lib/torrent.js";

type PeerAccounting = {
  _queue: unknown[];
  _peersLength: number;
  _numConns: number;
  readonly _numQueued: number;
};

type ChokeContextOptions = {
  connections: number;
  pending: number;
  maxConnections: number;
  connectedPeers?: number;
  queuedPeers?: number;
  done?: boolean;
};

function createChokeContext({
  connections,
  pending,
  maxConnections,
  connectedPeers = 1,
  queuedPeers = 20,
  done = false,
}: ChokeContextOptions) {
  return {
    destroyed: false,
    done,
    _numQueued: queuedPeers,
    _numConns: connections,
    _numPending: pending,
    numPeers: connectedPeers,
    client: { maxConns: maxConnections, dht: null },
    pieces: [],
    bitfield: { buffer: new Uint8Array(0) },
    alwaysChokeSeeders: false,
    store: { get: vi.fn() },
    _hasAllPieces: vi.fn(() => false),
    _hasNoPieces: vi.fn(() => false),
    _update: vi.fn(),
    _updateWireInterest: vi.fn(),
  };
}

function createWire({ peerInterested = false }: { peerInterested?: boolean } = {}) {
  const wire = new EventEmitter() as EventEmitter & Record<string, any>;
  wire.destroyed = false;
  wire.amInterested = false;
  wire.peerInterested = peerInterested;
  wire.peerPieces = { buffer: new Uint8Array(0), get: vi.fn() };
  wire.lt_donthave = new EventEmitter();
  wire.hasFast = false;
  wire.peerExtensions = {};
  wire.type = "tcp";
  wire.bitfield = vi.fn();
  wire.haveAll = vi.fn();
  wire.haveNone = vi.fn();
  wire.port = vi.fn();
  wire.choke = vi.fn();
  wire.unchoke = vi.fn();
  wire.destroy = vi.fn(() => {
    if (wire.destroyed) return;
    wire.destroyed = true;
    wire.emit("close");
  });
  return wire;
}

function attachWire(context: ReturnType<typeof createChokeContext>, wire: ReturnType<typeof createWire>) {
  const attach = (Torrent.prototype as unknown as {
    _onWireWithMetadata(this: typeof context, wire: ReturnType<typeof createWire>): void;
  })._onWireWithMetadata;
  attach.call(context, wire);
}

afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
});

describe("WebTorrent peer-churn correction", () => {
  it("counts each disconnected peer once instead of counting the FIFO queue twice", () => {
    const torrent = Object.create(Torrent.prototype) as PeerAccounting;
    torrent._queue = [{}, {}];
    torrent._peersLength = 5;
    torrent._numConns = 2;

    expect(torrent._numQueued).toBe(3);
  });

  it("keeps choked peers while the connection pool has capacity", () => {
    vi.useFakeTimers();
    const context = createChokeContext({ connections: 4, pending: 0, maxConnections: 5 });
    const wire = createWire();

    attachWire(context, wire);
    vi.advanceTimersByTime(5_000);

    expect(wire.destroy).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(1);
    wire.emit("close");
    expect(vi.getTimerCount()).toBe(0);
  });

  it("counts pending connections when deciding whether the pool is full", () => {
    vi.useFakeTimers();
    const context = createChokeContext({ connections: 4, pending: 1, maxConnections: 5 });
    const wire = createWire();

    attachWire(context, wire);
    vi.advanceTimersByTime(5_000);

    expect(wire.destroy).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("keeps an interested peer when the torrent is seeding", () => {
    vi.useFakeTimers();
    const context = createChokeContext({
      connections: 5,
      pending: 0,
      maxConnections: 5,
      done: true,
    });
    const wire = createWire({ peerInterested: true });

    attachWire(context, wire);
    vi.advanceTimersByTime(5_000);

    expect(wire.destroy).not.toHaveBeenCalled();
    wire.emit("close");
    expect(vi.getTimerCount()).toBe(0);
  });

  it("releases every choke timer across 2,000 peer lifecycles", () => {
    vi.useFakeTimers();
    const wires: ReturnType<typeof createWire>[] = [];

    for (let index = 0; index < 2_000; index += 1) {
      const context = createChokeContext({ connections: 5, pending: 0, maxConnections: 5 });
      const wire = createWire();
      attachWire(context, wire);
      wires.push(wire);
    }

    expect(vi.getTimerCount()).toBe(2_000);
    vi.advanceTimersByTime(5_000);
    expect(wires.every((wire) => wire.destroyed)).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });
});
