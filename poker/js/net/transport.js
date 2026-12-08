// Transports: how host and clients exchange protocol messages (js/net/protocol.js).
//
// Interface (both roles; docs/ARCHITECTURE.md NET, change/0007-multiplayer.md "Transport"):
//   id                         own peer id
//   role                       'host' | 'client'
//   hostId                     the host's peer id (clients: the only peer they talk to)
//   send(peerId, msg)          one message to one peer (clients: peerId is ignored, it always goes to the host)
//   broadcast(msg)             host: to every connected client; client: same as send
//   disconnect(peerId)         host: drop one client
//   onMessage(cb(peerId, msg)) parsed JSON objects only (frames that fail to decode go to onGarbage)
//   onPeerJoin(cb(peerId))     host: a client's channel opened
//   onPeerLeave(cb(peerId, reason))  host: a client's channel closed; client: the channel to the host closed
//   onStatus(cb(status, detail))     'open' | 'signalling-lost' | 'signalling-restored' | 'closed' | 'error'
//   onGarbage(cb(peerId, error))     an undecodable / oversized frame (the host counts these per peer)
//   close()                    tear everything down (idempotent)
// Every on*() returns an unsubscribe function. Messages are plain objects; the transport does the JSON and
// the framing (encodeFrames / FrameDecoder), so a future WsTransport only has to move strings.
//
//   PeerJsTransport  WebRTC data channels (reliable + ordered) via the public PeerJS broker 0.peerjs.com.
//                    PeerJS is vendored (js/vendor/peerjs.min.js) and loaded lazily, only for multiplayer.
//   MemoryHub        In-process hub for Node tests: a host + N clients, optional latency/jitter, message
//                    loss and abrupt connection drops. Uses the same framing as the real thing.
import { Emitter } from './emitter.js';
import { LIMITS, encodeFrames, FrameDecoder, hostPeerId, randomRoomCode } from './protocol.js';

export class NetError extends Error {
  /** code: 'not-found' | 'timeout' | 'network' | 'server' | 'unsupported' | 'id-taken' | 'closed' | 'load' */
  constructor(code, message, cause = null) {
    super(message || code);
    this.name = 'NetError';
    this.code = code;
    this.cause = cause;
  }
}

/** Human-readable text for NetError codes (join screen, host status line). */
export const NET_ERROR_TEXT = Object.freeze({
  'not-found': 'Room not found. Check the code — the host must keep their page open.',
  timeout: 'Could not reach the host in time. Check your connection and try again.',
  network: 'Network problem: could not reach the matchmaking server.',
  server: 'The matchmaking server is not answering right now. Try again in a minute.',
  unsupported: 'This browser cannot play online (WebRTC is not available).',
  'id-taken': 'Could not find a free room code. Try again.',
  closed: 'The connection was closed.',
  load: 'Could not load the multiplayer library. Check your connection and reload.',
});

const PEER_ERROR_CODES = {
  'peer-unavailable': 'not-found',
  'unavailable-id': 'id-taken',
  'browser-incompatible': 'unsupported',
  network: 'network',
  'socket-error': 'network',
  'socket-closed': 'network',
  'server-error': 'server',
  'ssl-unavailable': 'server',
  'invalid-key': 'server',
  'invalid-id': 'server',
  webrtc: 'network',
  'negotiation-failed': 'network',
};

function peerError(err) {
  const code = PEER_ERROR_CODES[err && err.type] || 'network';
  return new NetError(code, (err && err.message) || code, err);
}

const nextTick = typeof setImmediate === 'function' ? (fn) => setImmediate(fn) : (fn) => setTimeout(fn, 0);

// =============================================================================================
// Shared plumbing
// =============================================================================================

class BaseTransport extends Emitter {
  constructor(role) {
    super();
    this.role = role;
    this.id = null;
    this.hostId = null;
    this.closed = false;
    this.stats = { msgsOut: 0, framesOut: 0, charsOut: 0, msgsIn: 0, framesIn: 0, charsIn: 0, garbage: 0 };
    this._decoders = new Map();
  }

  onMessage(cb) { return this.on('message', cb); }
  onPeerJoin(cb) { return this.on('join', cb); }
  onPeerLeave(cb) { return this.on('leave', cb); }
  onStatus(cb) { return this.on('status', cb); }
  onGarbage(cb) { return this.on('garbage', cb); }

  _newDecoder() {
    return this.role === 'host'
      ? new FrameDecoder({ maxFrameChars: LIMITS.clientFrameChars, allowFragments: false })
      : new FrameDecoder({ maxFrameChars: LIMITS.frameChars + 64, maxMessageChars: LIMITS.hostMessageChars, allowFragments: true });
  }

  _encode(msg) {
    // Clients never fragment (the host refuses fragments); a client message is always one small frame.
    const frames = encodeFrames(msg, this.role === 'host' ? LIMITS.frameChars : Infinity);
    this.stats.msgsOut += 1;
    this.stats.framesOut += frames.length;
    for (const f of frames) this.stats.charsOut += f.length;
    return frames;
  }

  _receive(peerId, frame) {
    if (this.closed) return;
    let dec = this._decoders.get(peerId);
    if (!dec) { dec = this._newDecoder(); this._decoders.set(peerId, dec); }
    this.stats.framesIn += 1;
    if (typeof frame === 'string') this.stats.charsIn += frame.length;
    const r = dec.push(frame);
    if (r.error) { this.stats.garbage += 1; this.emit('garbage', peerId, r.error); return; }
    if (r.pending) return;
    this.stats.msgsIn += 1;
    this.emit('message', peerId, r.msg);
  }
}

// =============================================================================================
// PeerJS (WebRTC) transport
// =============================================================================================

let peerJsPromise = null;

/**
 * Load the vendored PeerJS UMD build once (classic <script>, relative URL) and return window.Peer.
 * Nothing is fetched until multiplayer is actually used.
 */
export function loadPeerJs() {
  if (typeof window === 'undefined') return Promise.reject(new NetError('unsupported', 'PeerJS needs a browser'));
  if (window.Peer) return Promise.resolve(window.Peer);
  if (!peerJsPromise) {
    peerJsPromise = new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = new URL('../vendor/peerjs.min.js', import.meta.url).href;
      s.async = true;
      s.onload = () => (window.Peer ? resolve(window.Peer) : reject(new NetError('load', 'PeerJS did not define window.Peer')));
      s.onerror = () => { peerJsPromise = null; s.remove(); reject(new NetError('load', 'Could not load js/vendor/peerjs.min.js')); };
      document.head.appendChild(s);
    });
  }
  return peerJsPromise;
}

/** Create a Peer and wait for the broker to register it. Rejects with a NetError. */
function openPeer(Peer, id, timeoutMs) {
  return new Promise((resolve, reject) => {
    let peer;
    try {
      // Default PeerJS options on purpose: cloud broker 0.peerjs.com and the default ICE servers
      // (Google STUN + PeerJS TURN relays, needed behind symmetric NAT on mobile networks).
      peer = id ? new Peer(id, { debug: 0 }) : new Peer({ debug: 0 });
    } catch (err) {
      reject(new NetError('unsupported', err && err.message, err));
      return;
    }
    const timer = setTimeout(() => { done(); try { peer.destroy(); } catch { /* ignore */ } reject(new NetError('timeout', 'The matchmaking server did not answer')); }, timeoutMs);
    const onOpen = () => { done(); resolve(peer); };
    const onError = (err) => { done(); try { peer.destroy(); } catch { /* ignore */ } reject(peerError(err)); };
    function done() { clearTimeout(timer); peer.off('open', onOpen); peer.off('error', onError); }
    peer.on('open', onOpen);
    peer.on('error', onError);
  });
}

export class PeerJsTransport extends BaseTransport {
  constructor({ role, peer, code, conn = null }) {
    super(role);
    this.peer = peer;
    this.code = code;
    this.id = peer.id;
    this.hostId = hostPeerId(code);
    this._conns = new Map(); // host: peerId -> DataConnection
    this._conn = conn;       // client: the DataConnection to the host
    this._brokerRetry = null;
    this._brokerDelay = 1000;
    if (role === 'host') this._wireHost();
    else this._wireClient();
  }

  /**
   * Host: register 'skylee-poker-v1-' + CODE at the broker. On an id collision (someone already uses that
   * code) a new random code is tried, up to `tries` times. Network/server errors are thrown (NetError).
   */
  static async host({ code = null, Peer = null, tries = 6, timeoutMs = 15000, makeCode = randomRoomCode } = {}) {
    const P = Peer || await loadPeerJs();
    let last = null;
    for (let i = 0; i < tries; i++) {
      const c = i === 0 && code ? code : makeCode();
      try {
        const peer = await openPeer(P, hostPeerId(c), timeoutMs);
        return new PeerJsTransport({ role: 'host', peer, code: c });
      } catch (err) {
        last = err;
        if (err.code !== 'id-taken') throw err;
      }
    }
    throw last || new NetError('id-taken');
  }

  /** Client: get a random id from the broker, then open a reliable, ordered data channel to the room's host. */
  static async join(code, { Peer = null, timeoutMs = 20000 } = {}) {
    const P = Peer || await loadPeerJs();
    const t0 = Date.now();
    const peer = await openPeer(P, null, timeoutMs);
    const conn = peer.connect(hostPeerId(code), { reliable: true, serialization: 'raw', metadata: { app: 'skylee-poker', v: 1 } });
    try {
      await new Promise((resolve, reject) => {
        const timer = setTimeout(() => fail(new NetError('timeout', 'The host did not answer')), Math.max(3000, timeoutMs - (Date.now() - t0)));
        const onOpen = () => { done(); resolve(); };
        const onPeerErr = (err) => fail(peerError(err));
        const onConnErr = (err) => fail(new NetError('network', err && err.message, err));
        const onClose = () => fail(new NetError('closed', 'The host closed the connection'));
        function done() { clearTimeout(timer); conn.off('open', onOpen); conn.off('error', onConnErr); conn.off('close', onClose); peer.off('error', onPeerErr); }
        function fail(e) { done(); reject(e); }
        conn.on('open', onOpen);
        conn.on('error', onConnErr);
        conn.on('close', onClose);
        peer.on('error', onPeerErr);
      });
    } catch (err) {
      try { peer.destroy(); } catch { /* ignore */ }
      throw err;
    }
    return new PeerJsTransport({ role: 'client', peer, code, conn });
  }

  // ---------------------------------------------------------------- host side

  _wireHost() {
    const peer = this.peer;
    peer.on('connection', (conn) => this._accept(conn));
    peer.on('disconnected', () => {
      if (this.closed || peer.destroyed) return;
      // Lost the broker (signalling) socket: existing data channels keep working, but nobody new can join.
      this.emit('status', 'signalling-lost');
      this._scheduleBrokerRetry();
    });
    peer.on('open', () => {
      if (this.closed) return;
      if (this._brokerRetry !== null || this._brokerLost) { this._brokerLost = false; this._brokerDelay = 1000; this.emit('status', 'signalling-restored'); }
    });
    peer.on('error', (err) => {
      if (this.closed) return;
      const e = peerError(err);
      this.emit('status', 'error', e);
      if (peer.disconnected && !peer.destroyed) this._scheduleBrokerRetry();
    });
    peer.on('close', () => { if (!this.closed) this.emit('status', 'closed'); });
  }

  _scheduleBrokerRetry() {
    this._brokerLost = true;
    if (this._brokerRetry !== null || this.closed) return;
    const wait = this._brokerDelay;
    this._brokerDelay = Math.min(15000, this._brokerDelay * 2);
    this._brokerRetry = setTimeout(() => {
      this._brokerRetry = null;
      if (this.closed || this.peer.destroyed || !this.peer.disconnected) return;
      try { this.peer.reconnect(); } catch { this._scheduleBrokerRetry(); }
    }, wait);
  }

  _accept(conn) {
    if (this.closed) { try { conn.close(); } catch { /* ignore */ } return; }
    const pid = conn.peer;
    const openTimer = setTimeout(() => { if (!conn.open) { try { conn.close(); } catch { /* ignore */ } } }, 30000);
    conn.on('open', () => {
      clearTimeout(openTimer);
      if (this.closed) { try { conn.close(); } catch { /* ignore */ } return; }
      const prev = this._conns.get(pid);
      if (prev && prev !== conn) {
        this._conns.delete(pid);
        try { prev.close(); } catch { /* ignore */ }
        this.emit('leave', pid, 'replaced');
      }
      this._conns.set(pid, conn);
      this._decoders.set(pid, this._newDecoder());
      this.emit('join', pid);
    });
    conn.on('data', (d) => { if (this._conns.get(pid) === conn) this._receive(pid, d); });
    conn.on('close', () => {
      clearTimeout(openTimer);
      if (this._conns.get(pid) !== conn) return;
      this._conns.delete(pid);
      this._decoders.delete(pid);
      this.emit('leave', pid, 'closed');
    });
    conn.on('error', () => { /* a 'close' follows when the channel is really gone */ });
  }

  // ---------------------------------------------------------------- client side

  _wireClient() {
    const conn = this._conn;
    this._decoders.set(this.hostId, this._newDecoder());
    conn.on('data', (d) => this._receive(this.hostId, d));
    conn.on('close', () => {
      if (this.closed) return;
      this.emit('leave', this.hostId, 'closed');
      this.emit('status', 'closed');
    });
    conn.on('error', () => { /* followed by close */ });
    this.peer.on('error', (err) => { if (!this.closed) this.emit('status', 'error', peerError(err)); });
    // 'disconnected' (broker socket lost) does not affect an open data channel: nothing to do.
  }

  // ---------------------------------------------------------------- interface

  send(peerId, msg) {
    if (this.closed) return false;
    const conn = this.role === 'host' ? this._conns.get(peerId) : this._conn;
    if (!conn || !conn.open) return false;
    try {
      for (const f of this._encode(msg)) conn.send(f);
      return true;
    } catch (err) {
      console.warn('[net] send failed', err && err.message);
      return false;
    }
  }

  broadcast(msg) {
    if (this.role !== 'host') return this.send(this.hostId, msg);
    for (const pid of this._conns.keys()) this.send(pid, msg);
    return true;
  }

  disconnect(peerId) {
    const conn = this._conns.get(peerId);
    if (!conn) return;
    this._conns.delete(peerId);
    this._decoders.delete(peerId);
    try { conn.close(); } catch { /* ignore */ }
    this.emit('leave', peerId, 'kicked');
  }

  peers() { return [...this._conns.keys()]; }

  close() {
    if (this.closed) return;
    this.closed = true;
    clearTimeout(this._brokerRetry);
    for (const c of this._conns.values()) { try { c.close(); } catch { /* ignore */ } }
    this._conns.clear();
    if (this._conn) { try { this._conn.close(); } catch { /* ignore */ } }
    try { this.peer.destroy(); } catch { /* ignore */ }
    this.removeAll();
  }
}

// =============================================================================================
// In-memory transport (tests)
// =============================================================================================

/**
 * An in-process "broker + network" connecting one host per room code with N clients.
 *   const hub = new MemoryHub({ latencyMs: 2, jitterMs: 3, lossRate: 0 });
 *   const host = hub.createHost('ABCDE');            // MemoryTransport, role 'host'
 *   const client = await hub.connect('ABCDE');       // MemoryTransport, role 'client' (NetError 'not-found')
 *   hub.drop(client.id);                             // abrupt network loss: both sides get onPeerLeave
 * Delivery is asynchronous and FIFO per direction (like a reliable ordered data channel). lossRate > 0 drops
 * random frames: only for robustness tests (a real reliable channel never loses messages).
 */
export class MemoryHub {
  constructor({ latencyMs = 0, jitterMs = 0, lossRate = 0, random = Math.random } = {}) {
    this.latencyMs = latencyMs;
    this.jitterMs = jitterMs;
    this.lossRate = lossRate;
    this.random = random;
    this.hosts = new Map();    // code -> host transport
    this.nodes = new Map();    // id -> transport
    this.links = new Map();    // 'a>b' -> { open, queue, last, timer }
    this._n = 0;
  }

  createHost(code) {
    if (this.hosts.has(code)) throw new NetError('id-taken', `room ${code} exists`);
    const t = new MemoryTransport(this, 'host', hostPeerId(code), code);
    this.hosts.set(code, t);
    this.nodes.set(t.id, t);
    return t;
  }

  async connect(code) {
    await new Promise((r) => nextTick(r));
    const host = this.hosts.get(code);
    if (!host || host.closed) throw new NetError('not-found', `room ${code} not found`);
    const t = new MemoryTransport(this, 'client', `mem-${++this._n}`, code);
    this.nodes.set(t.id, t);
    this._open(t.id, host.id);
    this._open(host.id, t.id);
    host._clients.add(t.id);
    nextTick(() => { if (!host.closed && this._isOpen(host.id, t.id)) host.emit('join', t.id); });
    return t;
  }

  /** Abrupt disconnect (network loss) of a client: queued frames are lost, both sides see onPeerLeave. */
  drop(clientId, reason = 'network') {
    const c = this.nodes.get(clientId);
    if (!c || c.role !== 'client') return;
    this._cut(clientId, c.hostId, reason);
  }

  _key(a, b) { return `${a}>${b}`; }
  _open(a, b) { this.links.set(this._key(a, b), { open: true, queue: [], last: 0, timer: null }); }
  _isOpen(a, b) { const l = this.links.get(this._key(a, b)); return !!(l && l.open); }

  _cut(clientId, hostId, reason) {
    let changed = false;
    for (const k of [this._key(clientId, hostId), this._key(hostId, clientId)]) {
      const l = this.links.get(k);
      if (l && l.open) { l.open = false; l.queue.length = 0; clearTimeout(l.timer); changed = true; }
      this.links.delete(k);
    }
    if (!changed) return;
    const host = this.nodes.get(hostId);
    const client = this.nodes.get(clientId);
    if (host) host._clients.delete(clientId);
    nextTick(() => {
      if (host && !host.closed) host.emit('leave', clientId, reason);
      if (client && !client.closed) { client.emit('leave', hostId, reason); client.emit('status', 'closed'); }
    });
  }

  _transmit(from, to, frames) {
    const l = this.links.get(this._key(from, to));
    if (!l || !l.open) return false;
    const now = Date.now();
    for (const f of frames) {
      if (this.lossRate > 0 && this.random() < this.lossRate) continue;
      const t = Math.max(l.last, now + this.latencyMs + (this.jitterMs ? this.random() * this.jitterMs : 0));
      l.last = t;
      l.queue.push({ t, f });
    }
    this._pump(from, to, l);
    return true;
  }

  _pump(from, to, l) {
    if (l.timer !== null || !l.queue.length) return;
    const wait = l.queue[0].t - Date.now();
    const run = () => {
      l.timer = null;
      if (!l.open) return;
      const target = this.nodes.get(to);
      const now = Date.now();
      while (l.queue.length && l.queue[0].t <= now + 0.5) {
        const { f } = l.queue.shift();
        if (target && !target.closed) target._receive(from, f);
        if (!l.open) return;
      }
      this._pump(from, to, l);
    };
    l.timer = wait <= 0 ? (nextTick(run), 0) : setTimeout(run, wait);
  }
}

export class MemoryTransport extends BaseTransport {
  constructor(hub, role, id, code) {
    super(role);
    this.hub = hub;
    this.id = id;
    this.code = code;
    this.hostId = hostPeerId(code);
    this._clients = new Set();
  }

  send(peerId, msg) {
    if (this.closed) return false;
    const to = this.role === 'host' ? peerId : this.hostId;
    return this.hub._transmit(this.id, to, this._encode(msg));
  }

  broadcast(msg) {
    if (this.role !== 'host') return this.send(this.hostId, msg);
    for (const id of this._clients) this.send(id, msg);
    return true;
  }

  /** Test helper: push a raw frame (string or anything) as if it came from this client. */
  sendRaw(frame) {
    const l = this.hub.links.get(this.hub._key(this.id, this.hostId));
    if (!l || !l.open) return false;
    l.queue.push({ t: Math.max(l.last, Date.now()), f: frame });
    this.hub._pump(this.id, this.hostId, l);
    return true;
  }

  disconnect(peerId) {
    if (this.role === 'host') this.hub._cut(peerId, this.id, 'kicked');
  }

  peers() { return [...this._clients]; }

  close() {
    if (this.closed) return;
    if (this.role === 'host') {
      for (const id of [...this._clients]) this.hub._cut(id, this.id, 'host-closed');
      this.hub.hosts.delete(this.code);
    } else {
      this.hub._cut(this.id, this.hostId, 'closed');
    }
    this.closed = true;
    this.hub.nodes.delete(this.id);
    this.removeAll();
  }
}
