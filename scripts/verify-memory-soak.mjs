import { EventEmitter } from "node:events";
import Torrent from "webtorrent/lib/torrent.js";

const BATCH_SIZE = 10_000;
const MEASURED_BATCHES = 5;
const MAX_RETAINED_GROWTH = 8 * 1024 * 1024;
const MAX_SAMPLE_GROWTH = 16 * 1024 * 1024;
const CHOKE_TIMEOUT_MS = 5_000;

if (typeof global.gc !== "function") {
  throw new Error("memory soak requires Node.js --expose-gc");
}

const realSetTimeout = globalThis.setTimeout;

function createContext() {
  return {
    destroyed: false,
    done: false,
    _numQueued: 20,
    _numConns: 5,
    _numPending: 0,
    numPeers: 1,
    client: { maxConns: 5, dht: null },
    pieces: [],
    bitfield: { buffer: new Uint8Array(0) },
    alwaysChokeSeeders: false,
    store: { get() {} },
    _hasAllPieces() {
      return false;
    },
    _hasNoPieces() {
      return false;
    },
    _update() {},
    _updateWireInterest() {},
  };
}

function createWire(onDestroy) {
  const wire = new EventEmitter();
  wire.destroyed = false;
  wire.amInterested = false;
  wire.peerInterested = false;
  wire.peerPieces = { buffer: new Uint8Array(0), get() {} };
  wire.lt_donthave = new EventEmitter();
  wire.hasFast = false;
  wire.peerExtensions = {};
  wire.type = "tcp";
  wire.bitfield = () => {};
  wire.haveAll = () => {};
  wire.haveNone = () => {};
  wire.port = () => {};
  wire.choke = () => {};
  wire.unchoke = () => {};
  wire.destroy = () => {
    if (wire.destroyed) return;
    wire.destroyed = true;
    onDestroy();
    wire.emit("close");
  };
  return wire;
}

async function runBatch() {
  let destroyed = 0;

  for (let index = 0; index < BATCH_SIZE; index += 1) {
    const context = createContext();
    const wire = createWire(() => {
      destroyed += 1;
    });
    Torrent.prototype._onWireWithMetadata.call(context, wire);
  }

  await new Promise((resolve) => realSetTimeout(resolve, 25));
  if (destroyed !== BATCH_SIZE) {
    throw new Error(`memory soak destroyed ${destroyed} of ${BATCH_SIZE} peers`);
  }
}

async function measureHeap() {
  for (let pass = 0; pass < 3; pass += 1) global.gc();
  await new Promise((resolve) => setImmediate(resolve));
  global.gc();
  return process.memoryUsage().heapUsed;
}

globalThis.setTimeout = (callback, delay, ...args) =>
  realSetTimeout(callback, delay === CHOKE_TIMEOUT_MS ? 0 : delay, ...args);

try {
  await runBatch();
  const baseline = await measureHeap();
  const samples = [];

  for (let batch = 0; batch < MEASURED_BATCHES; batch += 1) {
    await runBatch();
    samples.push(await measureHeap());
  }

  const retainedGrowth = samples.at(-1) - baseline;
  const largestGrowth = Math.max(...samples) - baseline;
  if (retainedGrowth > MAX_RETAINED_GROWTH || largestGrowth > MAX_SAMPLE_GROWTH) {
    throw new Error(
      `memory soak exceeded bounds: baseline=${baseline}, samples=${samples.join(",")}`,
    );
  }

  process.stdout.write(
    `${JSON.stringify({ baseline, samples, retainedGrowth, largestGrowth })}\n`,
  );
} finally {
  globalThis.setTimeout = realSetTimeout;
}
