'use strict';

const { createHash } = require('node:crypto');
const { readFileSync, writeFileSync } = require('node:fs');
const { dirname, join } = require('node:path');

const WEBTORRENT_VERSION = '2.8.5';
const ORIGINAL_SHA256 = '5a2276641f93c1bfc55778dbacb9afd2d30bec15e0cb1c7822f968abc7511102';
const PATCHED_SHA256 = '28e785af1f999b5bfe609903e4dd1d0225c37039fc3dc3af1d6e988d4c0fec8f';

// Backports https://github.com/webtorrent/webtorrent/pull/3063 at 48107ac.
// WebTorrent 2.8.5 predates the upstream _numPending prerequisite, so that
// connection accounting is backported alongside the two-line PR itself.
const REPLACEMENTS = [
  {
    label: 'pending-connection dependency',
    before: `import Piece from 'torrent-piece'
import queueMicrotask from 'queue-microtask'`,
    after: `import Piece from 'torrent-piece'
import once from 'once'
import queueMicrotask from 'queue-microtask'`,
  },
  {
    label: 'queued-peer accounting',
    before: `  get _numQueued () {
    return this._queue.length + (this._peersLength - this._numConns)
  }

  _numConns = 0`,
    after: `  get _numQueued () {
    return this._peersLength - this._numConns
  }

  _numConns = 0
  _numPending = 0`,
  },
  {
    label: 'choked-peer capacity guard',
    before: `      if (this._numQueued > 2 * (this._numConns - this.numPeers) &&
        wire.amInterested) {`,
    after: `      if (this._numQueued > 2 * (this._numConns - this.numPeers) &&
        this._numConns + this._numPending >= this.client.maxConns &&
        !(this.done && wire.peerInterested)) {`,
  },
  {
    label: 'connection-capacity accounting',
    before: `    this._debug('_drain numConns %s maxConns %s _peersLength %s', this._numConns, this.client.maxConns, this._peersLength)
    if (typeof net.connect !== 'function' || this.destroyed || this.paused ||
        this._numConns >= this.client.maxConns) {`,
    after: `    this._debug('_drain numConns %s maxConns %s _peersLength %s _numPending %s', this._numConns, this.client.maxConns, this._peersLength, this._numPending)
    if (typeof net.connect !== 'function' || this.destroyed || this.paused ||
        this._numConns + this._numPending >= this.client.maxConns) {`,
  },
  {
    label: 'pending-connection lifecycle',
    before: `    const conn = peer.conn

    conn.once('connect', () => { if (!this.destroyed) peer.onConnect() })
    conn.once('error', err => { peer.destroy(err) })
    peer.startConnectTimeout()`,
    after: `    const conn = peer.conn

    this._numPending += 1
    const donePending = once(() => { this._numPending -= 1 })

    conn.once('connect', () => {
      donePending()
      if (!this.destroyed) peer.onConnect()
    })
    conn.once('error', err => {
      donePending()
      peer.destroy(err)
    })
    conn.once('close', donePending)
    peer.startConnectTimeout()`,
  },
];

function sha256(source) {
  return createHash('sha256').update(source).digest('hex');
}

function replaceExactlyOnce(source, replacement) {
  const first = source.indexOf(replacement.before);
  if (first === -1) {
    throw new Error(`webtorrent patch: missing ${replacement.label} source`);
  }
  if (source.indexOf(replacement.before, first + replacement.before.length) !== -1) {
    throw new Error(`webtorrent patch: duplicate ${replacement.label} source`);
  }

  return source.slice(0, first) + replacement.after + source.slice(first + replacement.before.length);
}

function transformSource(source) {
  return REPLACEMENTS.reduce(replaceExactlyOnce, source);
}

function resolveInstalledTorrentPath() {
  const packagePath = require.resolve('webtorrent/package.json');
  const metadata = JSON.parse(readFileSync(packagePath, 'utf8'));
  if (metadata.version !== WEBTORRENT_VERSION) {
    throw new Error(
      `webtorrent patch: expected ${WEBTORRENT_VERSION}, installed ${String(metadata.version)}`,
    );
  }
  return join(dirname(packagePath), 'lib', 'torrent.js');
}

function applyInstalledPatch() {
  const torrentPath = resolveInstalledTorrentPath();
  const source = readFileSync(torrentPath, 'utf8');
  const sourceHash = sha256(source);

  if (sourceHash === PATCHED_SHA256) return false;
  if (sourceHash !== ORIGINAL_SHA256) {
    throw new Error(`webtorrent patch: unrecognized torrent.js SHA-256 ${sourceHash}`);
  }

  const patched = transformSource(source);
  const patchedHash = sha256(patched);
  if (patchedHash !== PATCHED_SHA256) {
    throw new Error(`webtorrent patch: generated unexpected SHA-256 ${patchedHash}`);
  }

  writeFileSync(torrentPath, patched, 'utf8');
  return true;
}

function verifyInstalledPatch() {
  const torrentPath = resolveInstalledTorrentPath();
  const installedHash = sha256(readFileSync(torrentPath, 'utf8'));
  if (installedHash !== PATCHED_SHA256) {
    throw new Error(`webtorrent patch: expected patched SHA-256, found ${installedHash}`);
  }
}

if (require.main === module) {
  applyInstalledPatch();
}

module.exports = {
  ORIGINAL_SHA256,
  PATCHED_SHA256,
  WEBTORRENT_VERSION,
  applyInstalledPatch,
  transformSource,
  verifyInstalledPatch,
};
