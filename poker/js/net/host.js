// Host session: the room (lobby), the players, and the network side of a host-mode GameController.
// DOM-free: the browser glue (js/net/ui.js) feeds it a PeerJsTransport and the lobby UI; Node tests feed it a
// MemoryTransport and stub UIs. change/0007-multiplayer.md describes the state machine and the protocol.
//
//   phase:  'lobby' --start()--> 'game' --finish()--> 'ended' --backToLobby()--> 'lobby'      close() -> 'closed'
//
// Security model (the host is the only authority):
//   - a peer must send `hello` within helloTimeoutMs, then every message is validated (protocol.js) and
//     rate-limited per peer; garbage is counted and a peer that keeps sending it is dropped;
//   - a message can only ever affect the player bound to THAT peer: actions go to that player's own NetSeat,
//     which accepts one only for its pending turn (same handNo and turnId); the controller then sanitises it
//     and the engine checks legality again;
//   - each client gets the event stream redacted for its own seat by the controller (NetObserver.seat), and
//     a player who busts becomes a spectator (seat null) before a bot can be moved into that seat.
import { GameController, RemoteSeat, RemoteObserver, safeFallback } from '../app/controller.js';
import { COOLDOWN, DEALER_TARGET, validReaction } from '../config/reactions.js';
import { Emitter } from './emitter.js';
import {
  PROTOCOL_VERSION, TokenBucket, MSG_RATE, CHAT_RATE, REJECT_TEXT, LIMITS,
  parseClientMessage, cleanName, cleanChat, randomToken,
} from './protocol.js';

export const HOST_DEFAULTS = Object.freeze({
  turnMs: 30000,          // per decision, remote AND local humans (online games always run a clock)
  bankMs: 60000,          // time bank per player for the whole tournament
  helloTimeoutMs: 10000,  // a new connection must say hello within this time
  idleTimeoutMs: 15000,   // no message (clients ping every 3 s) for this long -> the connection is dropped
  watchdogMs: 2000,
  graceMs: 8000,          // a disconnected player's turn waits this long for a reconnect, then check/fold
  settleMs: 2500,         // max wait for a client's screen to catch up before the next decision
  settleMisses: 2,        // after this many missed catch-ups in a row a client counts as lagging (no waiting)
  allowSpectators: true,
  maxSpectators: 16,
  maxGarbage: 30,         // invalid messages tolerated per connection
  maxDropped: 400,        // rate-limited messages tolerated per connection
  closeFlushMs: 250,      // let the last 'end' message leave before the transport closes
  rebuyMs: 20000,         // one shared choice window for simultaneous busts
  msgRate: MSG_RATE,      // per-connection inbound token bucket (protocol.js)
});

const MAX_SEATS = 10;

/** Per-player outgoing channel: binds to the player's current peer; numbers game-stream messages. */
class Link {
  constructor(session, player) {
    this.session = session;
    this.player = player;
    this.peerId = null;
    this.seq = 0;          // last game-stream message sent on this connection
    this.acked = 0;        // last game-stream message the client finished presenting
    this.misses = 0;
    this.lagging = false;
    this._waiters = new Set();
    this.stats = { waits: 0, waitedMs: 0, missed: 0 };
  }

  get live() { return !!this.peerId && this.player.connected && !this.session.closed; }

  bind(peerId) {
    this.peerId = peerId;
    this.seq = 0;
    this.acked = 0;
    this.misses = 0;
    this.lagging = false;
    this._wake(true);
  }

  unbind() { this.peerId = null; this._wake(true); }

  /** Send one message. stream: a game-stream message (numbered; the client acks it after presenting it). */
  send(msg, { stream = false } = {}) {
    if (!this.peerId) return false;
    const m = { v: PROTOCOL_VERSION, ...msg };
    if (stream) m.seq = ++this.seq;
    return this.session.transport.send(this.peerId, m) !== false;
  }

  ack(seq) {
    if (!(seq > this.acked && seq <= this.seq)) return;
    this.acked = seq;
    if (this.lagging && this.seq - this.acked <= 3) { this.lagging = false; this.misses = 0; }
    this._wake(false);
  }

  /** Resolves when the client has presented everything sent so far, or after maxMs (a miss). */
  settle(maxMs) {
    if (!this.live || this.lagging || this.acked >= this.seq) return Promise.resolve();
    const target = this.seq;
    const t0 = Date.now();
    return new Promise((resolve) => {
      const w = { target, done: null };
      const timer = setTimeout(() => w.done(false), maxMs);
      w.done = (ok) => {
        clearTimeout(timer);
        this._waiters.delete(w);
        this.stats.waits += 1;
        this.stats.waitedMs += Date.now() - t0;
        if (ok) this.misses = 0;
        else { this.stats.missed += 1; if (++this.misses >= this.session.opts.settleMisses) this.lagging = true; }
        resolve();
      };
      this._waiters.add(w);
    });
  }

  _wake(all) {
    for (const w of [...this._waiters]) if (all || this.acked >= w.target) w.done(true);
  }
}

/**
 * Seat driver for a remote player (extends the js/app RemoteSeat stub). Each turn gets a turnId; the client
 * must echo handNo + turnId, so a late answer can never be applied to a later decision. Deadlines travel as
 * "ms left" (clocks differ between devices). A disconnected player's turn waits graceMs for a reconnect; once
 * the player has been gone longer than that, their turns check/fold at once (they keep seat and chips).
 */
export class NetSeat extends RemoteSeat {
  constructor({ session, player, graceMs = HOST_DEFAULTS.graceMs, timeoutMs = 60000 }) {
    super({ transport: { send: (_peer, msg) => player.link.send(msg, { stream: true }) }, peerId: player.id, id: player.id, timeoutMs });
    this.session = session;
    this.player = player;
    this.graceMs = graceMs;
    this.connected = !!player.connected;
    this.disconnectedAt = this.connected ? null : session.now();
    this._turnSeq = 0;
    this.stats = { turns: 0, answered: 0, timeouts: 0, rejected: 0 };
  }

  getAction(view, legal, ctx = {}) {
    this.cancel();
    this.stats.turns += 1;
    return new Promise((resolve) => {
      const p = {
        turnId: ++this._turnSeq, handNo: ctx.handNo ?? null, legal, view: view || null,
        deadline: Number.isFinite(ctx.deadline) ? ctx.deadline : null, totalMs: ctx.totalMs ?? null,
        resolve, timer: null, grace: null,
      };
      this._pending = p;
      // Without a controller deadline (no turn timer) the stub's own timeout applies.
      if (p.deadline == null) p.timer = setTimeout(() => { this.stats.timeouts += 1; this._settle(p, safeFallback(legal)); }, this.timeoutMs);
      if (this.connected) this._sendTurn(p);
      else this._waitForReconnect(p);
    });
  }

  get pendingTurn() { return this._pending ? { turnId: this._pending.turnId, handNo: this._pending.handNo } : null; }

  _sendTurn(p) {
    if (this.player.awaitingSnapshot) return; // sent once the reconnect snapshot is out (session._rejoinGame)
    const now = this.session.now();
    const msLeft = p.deadline != null ? Math.max(0, p.deadline - now) : null;
    const ok = this.player.link.send({
      type: 'turn', handNo: p.handNo, turnId: p.turnId, legal: p.legal, view: p.view, msLeft, totalMs: p.totalMs,
    }, { stream: true });
    if (!ok) this._waitForReconnect(p);
  }

  _waitForReconnect(p) {
    clearTimeout(p.grace);
    const now = this.session.now();
    const gone = this.disconnectedAt == null ? 0 : now - this.disconnectedAt;
    let wait = this.graceMs - gone;
    if (p.deadline != null) wait = Math.min(wait, p.deadline - now);
    if (wait <= 0) { this.stats.timeouts += 1; this._settle(p, safeFallback(p.legal)); return; }
    p.grace = setTimeout(() => { this.stats.timeouts += 1; this._settle(p, safeFallback(p.legal)); }, wait);
  }

  /** An action from this seat's own peer. Returns 'ok' | 'no-turn' | 'stale'. */
  receive(msg) {
    const p = this._pending;
    if (!p || !msg || msg.type !== 'action') { this.stats.rejected += 1; return 'no-turn'; }
    if (msg.handNo !== p.handNo || msg.turnId !== p.turnId) { this.stats.rejected += 1; return 'stale'; }
    this.stats.answered += 1;
    this._settle(p, msg.action || null);
    return 'ok';
  }

  setConnected(on) {
    if (!on) {
      if (this.connected) this.disconnectedAt = this.session.now();
      this.connected = false;
      if (this._pending) this._waitForReconnect(this._pending);
      return;
    }
    this.connected = true;
    this.disconnectedAt = null;
    const p = this._pending;
    if (p) { clearTimeout(p.grace); this._sendTurn(p); }
  }

  /** The reconnect snapshot has been delivered: (re)send a pending turn now. */
  resendTurn() {
    const p = this._pending;
    if (p && this.connected) this._sendTurn(p);
  }

  _settle(p, action) {
    if (this._pending !== p) return;
    this._pending = null;
    clearTimeout(p.timer);
    clearTimeout(p.grace);
    p.resolve(action);
  }
}

/**
 * Observer for one remote viewer (extends the js/app RemoteObserver stub). The controller redacts every engine
 * event for `seat` before deliver() sees it; this class only translates to protocol messages:
 *   snapshot -> welcome, engine -> event, tournament -> tevent (with opts), status/handHistory/clock -> status.
 * Clock deadlines become msLeft. settle() is the catch-up barrier the controller awaits before decisions.
 */
export class NetObserver extends RemoteObserver {
  constructor({ session, player, seat = null }) {
    super({ transport: { send: (_peer, msg) => player.link.send(msg, { stream: true }) }, peerId: player.id, seat });
    this.session = session;
    this.player = player;
  }

  deliver(event, meta = {}) {
    const link = this.player.link;
    if (!link.live || !event) return;
    let type = 'status';
    if (meta.kind === 'engine') type = 'event';
    else if (meta.kind === 'tournament') type = 'tevent';
    else if (event.t === 'snapshot') type = 'welcome';
    let ev = event;
    if (event.t === 'clock') ev = { t: 'clock', seat: event.seat, msLeft: Math.max(0, event.deadline - this.session.now()), totalMs: event.totalMs };
    const msg = { type, handNo: meta.handNo ?? null, seat: this.seat, event: ev };
    if (meta.opts && Object.keys(meta.opts).length) msg.opts = meta.opts;
    link.send(msg, { stream: true });
    // Defence in depth (the controller does the same after a bust): never see that seat's cards again.
    if (type === 'tevent' && event.t === 'bust' && event.id === this.player.id) this.seat = null;
  }

  settle() {
    return this.player.link.settle(this.session.opts.settleMs);
  }
}

export class HostSession extends Emitter {
  /**
   * @param {object} o
   * @param {object} o.transport   a host transport (PeerJsTransport.host / MemoryHub#createHost)
   * @param {string} [o.hostName]
   * @param {object} [o.options]   overrides for HOST_DEFAULTS
   * @param {() => number} [o.now]
   * Events: 'players' (lobby list for the host UI), 'presence' ({ player, what: 'joined'|'left'|'back'|'kicked' }),
   *         'chat' ({ from: {id,name,seat}, text }), 'status' (transport status), 'garbage' ({ peerId, error }), 'closed'
   */
  constructor({ transport, hostName = 'Host', options = {}, now = () => Date.now() } = {}) {
    super();
    this.transport = transport;
    this.code = transport.code;
    this.opts = { ...HOST_DEFAULTS, ...options };
    this.now = now;
    this.phase = 'lobby';
    this.closed = false;
    this.players = new Map();
    this.peers = new Map();
    this.banned = new Set();
    this.info = {};
    this.speed = 1;
    this.gc = null;
    this.gameConfig = null;
    this.result = null;
    this.stats = { garbage: 0, dropped: 0, rejected: 0 };
    this._n = 0;
    this._rebuyId = 0;
    this._offer = null;
    this._usedRebuys = new Set();
    this._lobbyDirty = false;
    const host = this._addPlayer({ id: 'host', name: cleanName(hostName, 'Host'), isHost: true, role: 'player' });
    host.connected = true;
    host.ready = true;
    this._offs = [
      transport.onPeerJoin((pid) => this._onJoin(pid)),
      transport.onPeerLeave((pid, reason) => this._onLeave(pid, reason)),
      transport.onMessage((pid, msg) => this._onMessage(pid, msg)),
      transport.onGarbage((pid, err) => { const pc = this.peers.get(pid); if (pc) this._garbage(pc, err); }),
      transport.onStatus((s, d) => this.emit('status', s, d)),
    ];
    this._watchdog = setInterval(() => this._checkIdle(), this.opts.watchdogMs);
  }

  // =============================================================================================
  // Public API (host UI)
  // =============================================================================================

  get hostPlayer() { return this.players.get('host'); }

  setHostName(name) {
    const next = this._uniqueName(cleanName(name, 'Host'), this.hostPlayer);
    if (next === this.hostPlayer.name) return;
    this.hostPlayer.name = next;
    this._lobbyChanged();
  }

  /** The lobby settings changed: { summary, seatCount, botCount, presetName, turnMs, bankMs } for the clients. */
  setInfo(info = {}) {
    this.info = { ...info };
    this._lobbyChanged();
  }

  /** The host's animation speed: clients play the same animations at the same pace. */
  setSpeed(speed) {
    const v = Number(speed);
    this.speed = Number.isFinite(v) && v >= 0 ? v : 1;
    if (this.phase === 'game') this._broadcast({ type: 'speed', speed: this.speed });
  }

  /** Lobby list (the host's view): [{ id, name, ready, isHost, isYou, connected, role }]. */
  lobbyPlayers(forId = 'host') {
    const out = [];
    for (const p of this.players.values()) {
      if (p.role !== 'player' && this.phase === 'lobby') continue;
      out.push({ id: p.id, name: p.name, ready: !!p.ready, isHost: !!p.isHost, isYou: p.id === forId, connected: !!p.connected, role: p.role });
    }
    return out;
  }

  /** Remove a player. In the lobby they are gone (and their token banned); mid-game they keep checking/folding. */
  kick(playerId) {
    const p = this.players.get(playerId);
    if (!p || p.isHost) return false;
    if (p.token) this.banned.add(p.token);
    p.link.send({ type: 'kicked', reason: 'host' });
    const peerId = p.peerId;
    p.kicked = true;
    this._declineRebuy(p);
    this._unbind(p);
    if (this.phase === 'game' && p.seatDriver) {
      p.seatDriver.graceMs = 0;
      p.seatDriver.setConnected(false);
    } else {
      if (p.observer && this.gc) this.gc.removeObserver(p.observer);
      this.players.delete(p.id);
    }
    if (peerId) {
      const pc = this.peers.get(peerId);
      if (pc) pc.playerId = null;
      setTimeout(() => this.transport.disconnect(peerId), 120);
    }
    this.emit('presence', { player: this._public(p), what: 'kicked' });
    this._lobbyChanged();
    this._presenceChanged();
    return true;
  }

  setAway(on) { return this._setAway(this.hostPlayer, on); }

  _setAway(player, on) {
    if (this._seatOf(player) == null || player.busted || typeof on !== 'boolean') return false;
    if (this.gc.awayIds.has(player.id) === on) return true;
    if (!this.gc.setAway(player.id, on)) return false;
    this._presenceChanged();
    return true;
  }

  react(kind, targetId = null) {
    return this._react(this.hostPlayer, kind, targetId);
  }

  _react(player, kind, targetId) {
    if (!validReaction(kind, targetId) || this._seatOf(player) == null || player.busted) return false;
    if (targetId != null && targetId !== DEALER_TARGET && (targetId === player.id || !this.gc.table.seats.some(s => s && s.id === targetId))) return false;
    // One switch at a time. Never accept a dealer number from a peer.
    if (kind==='complain' && this.now()<this.nextComplaint) return false;
    if (!player.reactionRate.take()) return false;
    const message = { type: 'reaction', kind, targetId, fromId: player.id };
    if (kind==='complain') {
      message.dealerShift = ++this.dealerShift;
      this.nextComplaint = this.now()+2000;
    }
    this._broadcast(message);
    this.emit('reaction', message);
    return true;
  }

  /** Host chat line (shown to everyone, including the host's own UI via the 'chat' event). */
  chat(text) {
    const t = cleanChat(text);
    if (t) this._broadcastChat(this.hostPlayer, t);
  }

  /**
   * Start the game: freeze the player list, build the remote seat drivers/observers, tell the clients.
   * Returns the game config (botCount clamped; SNG field = humans + bots). Then build the controller with
   * createController(base) (or controllerOptions(base)) and finish(result) when it ends.
   */
  start(config) {
    if (this.closed) throw new Error('room closed');
    if (this.phase !== 'lobby') throw new Error(`cannot start from phase ${this.phase}`);
    const seatCount = Math.min(MAX_SEATS, Math.max(2, config.seatCount || 9));
    // A guest can disappear between the host tapping Start and the lobby
    // updating. Keep their reservation and respect a friends-only table.
    if (config.botCount === 0 && this._lobbyHumans() < 2) {
      throw new Error('Wait for a friend to connect or add an AI player.');
    }
    for (const p of [...this.players.values()]) {
      if (!p.isHost && (!p.connected || p.role !== 'player')) { this._unbind(p); this.players.delete(p.id); }
    }
    const remotes = [...this.players.values()].filter((p) => !p.isHost);
    const humans = 1 + remotes.length;
    if (humans > seatCount) throw new Error(`${humans} players do not fit a ${seatCount}-max table`);
    const botCount = Math.max(Math.max(0, 2 - humans), Math.min(seatCount - humans, Math.round(Number(config.botCount) || 0)));
    const td = { ...(config.td || {}) };
    const cfg = { ...config, seatCount, botCount, td };
    td.seatCount = seatCount;
    if ((cfg.format || td.mode) === 'sng') {
      cfg.fieldSize = td.fieldSize = humans + botCount;
      // The room capacity is a limit. Sit the actual group around the whole
      // rail, including the dedicated heads-up layout for two friends.
      if (cfg.preset?.practice) cfg.seatCount = td.seatCount = cfg.fieldSize;
    }
    const tt = config.turnTimer || {};
    if (Number.isFinite(tt.ms) && tt.ms >= 1) this.opts.turnMs = tt.ms;
    if (Number.isFinite(tt.bankMs) && tt.bankMs >= 0) this.opts.bankMs = tt.bankMs;
    this.gameConfig = cfg;
    this._usedRebuys.clear();
    this.dealerShift = 0;
    this.nextComplaint = 0;
    this.phase = 'game';
    this.result = null;
    this.gc = null;
    for (const p of remotes) {
      p.busted = false;
      p.awaitingSnapshot = false;
      p.seatDriver = new NetSeat({ session: this, player: p, graceMs: this.opts.graceMs });
      p.observer = new NetObserver({ session: this, player: p, seat: null });
    }
    const game = this._gameInfo();
    for (const p of remotes) p.link.send({ type: 'start', game });
    this._lobbyChanged();
    return cfg;
  }

  /** GameController options for host mode (merge the browser's renderer/ui/alerts/hooks in `base`). */
  controllerOptions(base = {}) {
    if (this.phase !== 'game') throw new Error('start() first');
    const host = this.hostPlayer;
    const players = [{ id: host.id, name: host.name, avatar: this.gameConfig.settings?.avatar, kind: 'human', local: true }];
    for (const p of this.players.values()) {
      if (p.seatDriver) players.push({ id: p.id, name: p.name, avatar: p.avatar, kind: 'remote', driver: p.seatDriver, observer: p.observer });
    }
    return {
      ...base,
      mode: 'host',
      ...(this.gameConfig.rebuy === true || this.gameConfig.rebuy === 'unlimited' ? { hooks: {
        ...base.hooks,
        offerRebuys: (busts, stack) => this._offerRebuys(busts, stack),
        cancelRebuys: () => this._closeRebuys(true),
      } } : {}),
      config: this.gameConfig,
      transport: this.transport,
      players,
      heroId: null,         // play until one winner: a human busting does not end the game for the others
      visibility: null,     // the game goes on for everyone while the host's tab is in the background
      shotClock: { ms: this.opts.turnMs, bankMs: this.opts.bankMs, always: true },
    };
  }

  createController(base = {}) {
    const gc = new GameController(this.controllerOptions(base));
    this.attachController(gc);
    return gc;
  }

  attachController(gc) { this.gc = gc; }

  /** The tournament ended (GameController result): tell everyone. */
  finish(result = {}) {
    if (this.phase !== 'game') return;
    this.phase = 'ended';
    this.result = {
      status: result.status || 'finished',
      standings: (result.standings || []).map((s) => ({ id: s.id, name: s.name, place: s.place ?? null, payout: s.payout ?? null, stack: s.stack ?? 0, busted: !!s.busted })),
      handsPlayed: result.handsPlayed || 0,
      durationMs: result.durationMs || 0,
      practice: !!result.practice,
      presetName: result.presetName || null,
      entries: result.entries ?? null,
      paidPlaces: result.paidPlaces ?? null,
    };
    this._broadcast({ type: 'end', reason: 'finished', result: this.result });
    this._endGame();
  }

  /** Back to the room after a game: everyone still connected returns to the waiting room. */
  backToLobby() {
    if (this.closed) return;
    if (this.phase === 'game') this._endGame();
    this.phase = 'lobby';
    for (const p of [...this.players.values()]) {
      if (p.isHost) continue;
      if (!p.connected) { this.players.delete(p.id); continue; }
      p.role = 'player';
      p.ready = false;
    }
    this._lobbyChanged(true);
  }

  /** Close the room: everyone gets end { reason }, then the transport closes. */
  close(reason = 'closed') {
    if (this.closed) return Promise.resolve();
    this._closeRebuys(true);
    this._broadcast({ type: 'end', reason });
    this.closed = true;
    this.phase = 'closed';
    clearInterval(this._watchdog);
    for (const p of this.players.values()) { clearTimeout(p._t); if (p.seatDriver) { try { p.seatDriver.setConnected(false); } catch { /* ignore */ } } }
    for (const pc of this.peers.values()) clearTimeout(pc.helloTimer);
    for (const off of this._offs.splice(0)) { try { off(); } catch { /* ignore */ } }
    this.emit('closed', reason);
    return new Promise((resolve) => setTimeout(() => { try { this.transport.close(); } catch { /* ignore */ } resolve(); }, this.opts.closeFlushMs));
  }

  // =============================================================================================
  // Connections
  // =============================================================================================

  _onJoin(peerId) {
    if (this.closed) { this.transport.disconnect(peerId); return; }
    const pc = {
      peerId, playerId: null, lastHeard: this.now(), garbage: 0, dropped: 0, warned: 0,
      rate: new TokenBucket({ ...(this.opts.msgRate || MSG_RATE), now: this.now }),
      actionRate: new TokenBucket({ burst: 6, refillMs: 400, now: this.now }), helloTimer: null,
    };
    pc.helloTimer = setTimeout(() => { if (!pc.playerId) this._drop(pc, 'no hello'); }, this.opts.helloTimeoutMs);
    this.peers.set(peerId, pc);
  }

  _onLeave(peerId, reason) {
    const pc = this.peers.get(peerId);
    if (!pc) return;
    this.peers.delete(peerId);
    clearTimeout(pc.helloTimer);
    const p = pc.playerId ? this.players.get(pc.playerId) : null;
    if (p && p.peerId === peerId) this._disconnected(p, reason);
  }

  _onMessage(peerId, raw) {
    const pc = this.peers.get(peerId);
    if (!pc || this.closed) return;
    pc.lastHeard = this.now();
    const r = parseClientMessage(raw); // bounded work: frames over 4 KB never get here
    // Rate limit per connection. An action is never collateral damage of the client's own ack traffic: it
    // has a separate small bucket (a real player sends one per turn).
    if (!pc.rate.take() && !(r.ok && r.msg.type === 'action' && pc.actionRate.take())) {
      this.stats.dropped += 1;
      if (++pc.dropped > this.opts.maxDropped) this._drop(pc, 'flooding');
      return;
    }
    if (!r.ok) {
      if (r.error === 'version' && !pc.playerId) { this._reject(pc, 'version'); return; }
      this._garbage(pc, r.error);
      return;
    }
    const msg = r.msg;
    if (msg.type === 'hello') { this._hello(pc, msg); return; }
    const p = pc.playerId ? this.players.get(pc.playerId) : null;
    if (!p || p.peerId !== peerId) { this._garbage(pc, `${msg.type} before hello`); return; }
    p.lastHeard = pc.lastHeard;
    switch (msg.type) {
      case 'ready':
        if (this.phase === 'lobby' && p.role === 'player' && p.ready !== msg.ready) { p.ready = msg.ready; this._lobbyChanged(); }
        break;
      case 'action': this._action(p, msg); break;
      case 'rebuy': this._answerRebuy(p, msg.offerId, msg.accept); break;
      case 'away':
        this._setAway(p, msg.on);
        break;
      case 'reaction':
        this._react(p, msg.kind, msg.targetId);
        break;
      case 'chat':
        if (!p.chatRate.take()) { p.link.send({ type: 'error', code: 'chat-rate', message: 'Slow down a little.' }); break; }
        this._broadcastChat(p, msg.text);
        break;
      case 'ack': p.link.ack(msg.seq); break;
      case 'ping': p.link.send({ type: 'pong', t: msg.t }); break;
      case 'bye': this._bye(p, pc); break;
      default: break;
    }
  }

  _hello(pc, msg) {
    if (pc.playerId) { this._garbage(pc, 'second hello'); return; }
    if (this.closed) { this._reject(pc, 'closed'); return; }
    if (msg.token && this.banned.has(msg.token)) { this._reject(pc, 'kicked'); return; }
    let p = msg.token ? this._byToken(msg.token) : null;
    if (p) {
      // The same player from a new connection (reload, network change, reconnect): the old one is replaced.
      if (p.peerId && p.peerId !== pc.peerId) {
        const old = p.peerId;
        p.link.send({ type: 'error', code: 'replaced', message: 'You joined this room from another tab or device.' });
        const oldPc = this.peers.get(old);
        if (oldPc) oldPc.playerId = null;
        this._unbind(p);
        setTimeout(() => this.transport.disconnect(old), 120);
      }
    } else if (this.phase === 'lobby') {
      if (this._lobbyHumans() >= this._seatLimit()) { this._reject(pc, 'full'); return; }
      p = this._addPlayer({ avatar: msg.avatar, name: this._uniqueName(cleanName(msg.name)), token: randomToken(), role: 'player' });
    } else {
      if (!this.opts.allowSpectators || this._spectators() >= this.opts.maxSpectators) { this._reject(pc, 'started'); return; }
      p = this._addPlayer({ name: this._uniqueName(cleanName(msg.name)), token: randomToken(), role: 'spectator' });
    }
    const back = p.joinedOnce;
    p.joinedOnce = true;
    clearTimeout(pc.helloTimer);
    pc.playerId = p.id;
    p.peerId = pc.peerId;
    p.connected = true;
    p.lastHeard = this.now();
    p.link.bind(pc.peerId);
    p.link.send({
      type: 'joined', playerId: p.id, token: p.token, role: p.role, name: p.name, phase: this.phase,
      room: { code: this.code, hostName: this.hostPlayer.name },
      lobby: { players: this.lobbyPlayers(p.id), info: this.info },
      game: this.phase === 'game' ? this._gameInfo() : null,
      result: this.phase === 'ended' ? this.result : null,
      speed: this.speed,
    });
    if (this.phase === 'game') this._rejoinGame(p);
    this.emit('presence', { player: this._public(p), what: back ? 'back' : 'joined' });
    this._lobbyChanged();
    this._presenceChanged();
  }

  /** (Re)join a running game: snapshot at the controller's next safe point, then a pending turn. */
  _rejoinGame(p) {
    if (!p.observer) p.observer = new NetObserver({ session: this, player: p, seat: null });
    const gc = this.gc;
    if (!gc) { p.seatDriver?.setConnected(true); return; }
    p.awaitingSnapshot = true;
    p.seatDriver?.setConnected(true); // a pending turn is held back until the snapshot is out
    if (!gc.observers.includes(p.observer)) gc.addObserver(p.observer, { snapshot: false });
    gc.requestSnapshot(p.observer).then(() => {
      p.awaitingSnapshot = false;
      if (this._offer?.deadline) this._sendRebuy(p);
      p.seatDriver?.resendTurn();
    });
  }

  _disconnected(p, reason) {
    this._unbind(p);
    if (this.phase === 'lobby' && reason === 'bye') this.players.delete(p.id);
    if (this.phase === 'game') {
      if (p.seatDriver) p.seatDriver.setConnected(false);
      else if (p.role === 'spectator') {
        if (p.observer && this.gc) this.gc.removeObserver(p.observer);
        this.players.delete(p.id);
      }
    }
    if (this.phase === 'ended' && p.role === 'spectator') this.players.delete(p.id);
    this.emit('presence', { player: this._public(p), what: 'left' });
    this._lobbyChanged();
    this._presenceChanged();
  }

  _unbind(p) {
    p.connected = false;
    p.peerId = null;
    p.link.unbind();
  }

  _bye(p, pc) {
    this._declineRebuy(p);
    pc.playerId = null;
    this._disconnected(p, 'bye');
    setTimeout(() => this.transport.disconnect(pc.peerId), 50);
  }

  _action(p, msg) {
    if (this.phase !== 'game' || !p.seatDriver) { p.link.send({ type: 'error', code: 'not-seated' }); return; }
    const r = p.seatDriver.receive(msg);
    if (r !== 'ok') p.link.send({ type: 'error', code: r === 'stale' ? 'stale-action' : 'not-your-turn' });
  }

  // All choices are private until the shared window closes. Peers never
  // supply a seat, a stack size or a timeout. Reconnects keep the deadline.
  rebuy(offerId, accept) {
    return this._answerRebuy(this.hostPlayer, offerId, accept);
  }

  _offerRebuys(busts, stack) {
    const pending = new Set(busts.map(b => b.id).filter(id => {
      const p = this.players.get(id);
      return p?.role === 'player' && !p.kicked &&
        (this.gameConfig.rebuy === 'unlimited' || !this._usedRebuys.has(id));
    }));
    if (!pending.size || this.phase !== 'game') return new Set();
    return new Promise(resolve => {
      const offer = this._offer = {
        id: ++this._rebuyId, stack, pending, accepted: new Set(), resolve, deadline: null,
      };
      // Give the showdown animation a beat before covering the table.
      offer.timer = setTimeout(() => {
        if (this._offer !== offer) return;
        offer.deadline = this.now() + this.opts.rebuyMs;
        offer.timer = setTimeout(() => this._closeRebuys(), this.opts.rebuyMs);
        for (const p of this._connected()) this._sendRebuy(p);
        this._sendRebuy(this.hostPlayer);
      }, this.speed > 0 ? 1000 : 0);
    });
  }

  _sendRebuy(p) {
    const o = this._offer;
    if (!o?.deadline) return;
    const msg = {
      type:'rebuy', offerId:o.id, stack:o.stack, eligible:o.pending.has(p.id),
      msLeft:Math.max(0, o.deadline - this.now()),
    };
    if (p.isHost) this.emit('rebuy', msg);
    else p.link.send(msg);
  }

  _answerRebuy(p, offerId, accept) {
    const o = this._offer;
    if (!o?.deadline || this.phase !== 'game' || o.id !== offerId || typeof accept !== 'boolean'
      || this.now() >= o.deadline || !o.pending.delete(p.id)) return false;
    if (accept) o.accepted.add(p.id);
    if (!o.pending.size) this._closeRebuys();
    else this._sendRebuy(p);
    return true;
  }

  _declineRebuy(p) {
    const o = this._offer;
    if (!o) return;
    o.accepted.delete(p.id);
    if (o.pending.delete(p.id) && !o.pending.size) this._closeRebuys();
  }

  _closeRebuys(cancel = false) {
    const o = this._offer;
    if (!o) return;
    this._offer = null;
    clearTimeout(o.timer);
    if (cancel) o.accepted.clear();
    const names = [];
    for (const id of o.accepted) {
      this._usedRebuys.add(id);
      names.push(this.players.get(id).name);
    }
    const msg = { type:'rebuy', offerId:o.id, stack:o.stack, msLeft:0, eligible:false, names };
    this._broadcast(msg);
    this.emit('rebuy', msg);
    o.resolve(o.accepted);
  }

  _broadcastChat(from, text) {
    const msg = { type: 'chat', from: { id: from.id, name: from.name, seat: this._seatOf(from) }, text };
    this._broadcast(msg);
    this.emit('chat', msg);
  }

  _reject(pc, code) {
    this.stats.rejected += 1;
    clearTimeout(pc.helloTimer);
    this.transport.send(pc.peerId, { v: PROTOCOL_VERSION, type: 'reject', code, message: REJECT_TEXT[code] || code });
    setTimeout(() => this.transport.disconnect(pc.peerId), 150);
  }

  _garbage(pc, error) {
    this.stats.garbage += 1;
    pc.garbage += 1;
    if (pc.warned < 3) { pc.warned += 1; console.warn(`[net] ignored an invalid message from ${pc.peerId}: ${error}`); }
    this.emit('garbage', { peerId: pc.peerId, error });
    if (pc.garbage > this.opts.maxGarbage) this._drop(pc, 'too many invalid messages');
  }

  _drop(pc, why) {
    console.warn(`[net] dropping ${pc.peerId}: ${why}`);
    this.transport.disconnect(pc.peerId);
  }

  _checkIdle() {
    const now = this.now();
    for (const p of this.players.values()) {
      if (p.isHost || !p.connected || !p.peerId) continue;
      if (now - (p.lastHeard || 0) > this.opts.idleTimeoutMs) {
        console.info(`[net] ${p.name} timed out (no message for ${Math.round((now - p.lastHeard) / 1000)} s)`);
        this.transport.disconnect(p.peerId);
      }
    }
  }

  // =============================================================================================
  // Helpers
  // =============================================================================================

  _addPlayer({ id = null, name, avatar, token = null, isHost = false, role = 'player' }) {
    const p = {
      id: id || `p${++this._n}`, name, avatar, token, isHost, role, ready: false, connected: false, peerId: null,
      seatDriver: null, observer: null, busted: false, kicked: false, joinedOnce: false, lastHeard: 0,
      reactionRate: new TokenBucket({ burst: 1, refillMs: COOLDOWN, now: this.now }),
      awaitingSnapshot: false, chatRate: new TokenBucket({ ...CHAT_RATE, now: this.now }),
    };
    p.link = new Link(this, p);
    this.players.set(p.id, p);
    return p;
  }

  _byToken(token) {
    for (const p of this.players.values()) if (p.token && p.token === token) return p;
    return null;
  }

  _uniqueName(name, except = null) {
    const taken = new Set([...this.players.values()].filter(p => p !== except).map((p) => p.name.toLowerCase()));
    if (!taken.has(name.toLowerCase())) return name;
    for (let i = 2; i < 100; i++) {
      const sfx = ` ${i}`;
      const n = Array.from(name).slice(0, LIMITS.nameChars - sfx.length).join('') + sfx;
      if (!taken.has(n.toLowerCase())) return n;
    }
    return name;
  }

  _seatLimit() {
    const n = Number(this.info && this.info.seatCount);
    return Math.min(MAX_SEATS, Number.isFinite(n) && n >= 2 ? n : MAX_SEATS);
  }

  _lobbyHumans() {
    let n = 0;
    for (const p of this.players.values()) if (p.role === 'player' && (p.isHost || p.connected)) n++;
    return n;
  }

  _spectators() {
    let n = 0;
    for (const p of this.players.values()) if (p.role === 'spectator') n++;
    return n;
  }

  _seatOf(p) {
    const t = this.gc && this.gc.table;
    if (!t || this.phase !== 'game') return null;
    const i = t.seats.findIndex((s) => s && s.id === p.id);
    return i >= 0 ? i : null;
  }

  _public(p) {
    return { id: p.id, name: p.name, role: p.role, seat: this._seatOf(p), connected: !!p.connected, away: !!this.gc?.awayIds?.has(p.id) };
  }

  _gameInfo() {
    const c = this.gameConfig || {};
    return {
      seatCount: c.seatCount || 9, speed: this.speed, turnMs: this.opts.turnMs, bankMs: this.opts.bankMs,
      presetName: (c.preset && (c.preset.name || c.preset.event)) || c.presetId || null,
      format: c.format || null, botCount: c.botCount ?? null,
      dealerShift: this.dealerShift,
      rebuy: c.rebuy === 'unlimited' ? 'unlimited' : c.rebuy === true,
    };
  }

  _connected() {
    return [...this.players.values()].filter((p) => !p.isHost && p.connected && p.peerId);
  }

  _broadcast(msg) {
    for (const p of this._connected()) p.link.send(msg);
  }

  /** Lobby list changed: tell the host UI now, and every client once per tick (coalesced). */
  _lobbyChanged(force = false) {
    this.emit('players', this.lobbyPlayers('host'));
    if (this._lobbyDirty && !force) return;
    this._lobbyDirty = true;
    Promise.resolve().then(() => {
      this._lobbyDirty = false;
      if (this.closed || this.phase !== 'lobby') return;
      for (const p of this._connected()) p.link.send({ type: 'lobby', phase: 'lobby', players: this.lobbyPlayers(p.id), info: this.info });
    });
  }

  _presenceChanged() {
    if (this.phase !== 'game' || this.closed) return;
    const players = [...this.players.values()].map((p) => this._public(p));
    this._broadcast({ type: 'presence', players });
    this.emit('tablePresence', players);
  }

  _endGame() {
    this._closeRebuys(true);
    for (const p of this.players.values()) {
      if (p.seatDriver) { try { p.seatDriver.cancel(); } catch { /* ignore */ } }
      p.seatDriver = null;
      p.observer = null;
      p.awaitingSnapshot = false;
    }
    this.gc = null;
  }
}
