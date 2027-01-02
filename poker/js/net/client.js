// Client session: joins a host's room, keeps the connection alive (heartbeat, reconnect with backoff), and
// feeds the host's game stream into a ClientGame, which drives the very same LocalView (renderer + UI) as
// single player. DOM-free: the browser glue (js/net/ui.js) supplies the real UI/renderer; Node tests use stubs.
//
//   state:  idle -> connecting -> lobby <-> game -> ended          (any) -> reconnecting -> (previous)
//                                                                  (any) -> closed (left, kicked, host gone)
// The client never decides anything: it shows what the host sends, and answers `turn` messages with an
// action for that exact turn (handNo + turnId). See change/0007-multiplayer.md.
import { LocalView } from '../app/local-view.js';
import { safeFallback } from '../app/actions.js';
import { evaluate } from '../engine/evaluator.js';
import { Emitter } from './emitter.js';
import { NetError } from './transport.js';
import {
  PROTOCOL_VERSION, APP_ID, REJECT_TEXT, CHAT_RATE, TokenBucket, parseHostMessage, cleanChat, cleanName,
} from './protocol.js';

export const CLIENT_DEFAULTS = Object.freeze({
  helloTimeoutMs: 12000,       // joined/reject must arrive this long after the channel opened
  pingMs: 3000,                // heartbeat (the host drops a silent client after 15 s)
  deadMs: 11000,               // nothing from the host for this long: the connection is presumed dead
  backoffMs: [1000, 2000, 3000, 5000, 8000, 10000],
  maxAttempts: 14,             // about 2 minutes of retries, then "Connection lost" with a manual Retry
  notFoundLimit: 4,            // the host's id is gone from the broker this many times in a row: room closed
  catchUpQueue: 40,            // more queued messages than this: play them instantly until caught up
  catchUpMs: 4000,             // or the oldest queued message is older than this
  ackMs: 80,                   // acks are coalesced: at most one per 80 ms...
  urgentAckMs: 12,             // ...except after a turn (the host is waiting): at most one per 12 ms
});

const STORE_KEY = 'poker.net.v1';

/** Rejoin tokens per room code, in localStorage (or any Storage-like object). */
export class TokenStore {
  constructor(storage = null) { this.storage = storage; }

  _all() {
    try { return JSON.parse(this.storage?.getItem(STORE_KEY) || '{}') || {}; } catch { return {}; }
  }

  get(code) {
    const e = this._all()[code];
    return e && typeof e.token === 'string' && Date.now() - (e.at || 0) < 24 * 3600 * 1000 ? e : null;
  }

  set(code, entry) {
    if (!this.storage) return;
    const all = this._all();
    all[code] = { ...entry, at: Date.now() };
    const keep = Object.entries(all).sort((a, b) => (b[1].at || 0) - (a[1].at || 0)).slice(0, 6);
    try { this.storage.setItem(STORE_KEY, JSON.stringify(Object.fromEntries(keep))); } catch { /* private mode */ }
  }

  forget(code) {
    if (!this.storage) return;
    const all = this._all();
    delete all[code];
    try { this.storage.setItem(STORE_KEY, JSON.stringify(all)); } catch { /* ignore */ }
  }
}

export class JoinError extends Error {
  constructor(code, message) {
    super(message || REJECT_TEXT[code] || code);
    this.name = 'JoinError';
    this.code = code;
  }
}

export class ClientSession extends Emitter {
  /**
   * @param {object} o
   * @param {string} o.code        room code
   * @param {string} o.name        display name
   * @param {(code) => Promise<Transport>} o.connect   e.g. (c) => PeerJsTransport.join(c)
   * @param {Storage} [o.storage]  localStorage (rejoin token); null = none
   * @param {object} [o.options]   overrides for CLIENT_DEFAULTS
   * Events: 'state' (state), 'lobby' ({ players, info }), 'start' (game), 'stream' (msg), 'end' (msg),
   *         'closed' ({ reason, message }), 'reconnecting' ({ attempt, delayMs }), 'reconnected', 'lost',
   *         'chat' (msg), 'presence' (players), 'speed' (n), 'error' (msg)
   */
  constructor({ code, name, avatar, connect, storage = null, options = {}, now = () => Date.now() }) {
    super();
    this.code = code;
    this.avatar = avatar;
    this.name = cleanName(name, 'Player');
    this.connectFn = connect;
    this.tokens = new TokenStore(storage);
    this.opts = { ...CLIENT_DEFAULTS, ...options };
    this.now = now;
    this.state = 'idle';
    this.transport = null;
    this.playerId = null;
    this.role = null;
    this.room = null;
    this.players = [];
    this.info = {};
    this.game = null;
    this.result = null;
    this.speed = 1;
    this.rtt = null;
    this.lastHeard = 0;
    this.attempt = 0;
    this._offs = [];
    this._hello = null;
    this._heartbeat = null;
    this._retry = null;
    this._notFound = 0;
    this._chatRate = new TokenBucket({ ...CHAT_RATE, now });
    this.stats = { received: 0, invalid: 0, reconnects: 0 };
  }

  get token() { return this.tokens.get(this.code)?.token || null; }

  /** First connection. Resolves with the joined message; throws NetError / JoinError. */
  async connect() {
    if (this.state !== 'idle') throw new Error('already connecting');
    this._setState('connecting');
    try {
      return await this._open();
    } catch (err) {
      this._teardownTransport();
      this._setState('closed');
      throw err;
    }
  }

  async _open() {
    const t = await this.connectFn(this.code);
    if (this.state === 'closed') { try { t.close(); } catch { /* ignore */ } throw new NetError('closed', 'left'); }
    this.transport = t;
    this.epoch = (this.epoch || 0) + 1; // stream seq numbers restart on every connection
    this.lastHeard = this.now();
    this._offs.push(
      t.onMessage((_pid, msg) => this._onMessage(msg)),
      t.onPeerLeave(() => {
        if (this._hello) { const h = this._hello; this._hello = null; h.reject(new NetError('closed', 'The connection closed during the handshake')); return; }
        this._onLost('closed');
      }),
      t.onGarbage((_pid, err) => { this.stats.invalid += 1; console.warn('[net] ignored an invalid frame from the host:', err); }),
    );
    const joined = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this._hello = null; reject(new NetError('timeout', 'The host did not answer')); }, this.opts.helloTimeoutMs);
      this._hello = { resolve: (m) => { clearTimeout(timer); resolve(m); }, reject: (e) => { clearTimeout(timer); reject(e); } };
      t.send(t.hostId, { v: PROTOCOL_VERSION, type: 'hello', app: APP_ID, avatar: this.avatar, name: this.name, token: this.token });
    });
    this._startHeartbeat();
    return joined;
  }

  // ---------------------------------------------------------------- actions

  setReady(ready) { this._send({ type: 'ready', ready: !!ready }); }

  rebuy(offerId, accept) {
    return this.state === 'game' && this._send({ type:'rebuy', offerId, accept });
  }

  sendAction(handNo, turnId, action) { return this._send({ type: 'action', handNo, turnId, action }); }

  ack(seq) { if (Number.isSafeInteger(seq) && seq > 0) this._send({ type: 'ack', seq }); }

  setAway(on) { return this._send({ type:'away', on }); }

  react(kind, targetId = null) {
    return this._send({ type: 'reaction', kind, targetId });
  }

  /** Chat (rate-limited here too, so the host never has to drop our messages). Returns false when limited. */
  chat(text) {
    const t = cleanChat(text);
    if (!t || !this._chatRate.take()) return false;
    return this._send({ type: 'chat', text: t });
  }

  /** Leave the room on purpose (the host frees a lobby slot; mid-game the seat keeps checking/folding). */
  leave() {
    if (this.state === 'closed') return;
    this._send({ type: 'bye' });
    this._close('left');
  }

  /** Reconnect now (manual "Retry"), resetting the attempt counter after a give-up. */
  retryNow() {
    if (this.state === 'closed') return;
    if (this.state !== 'reconnecting' && this.state !== 'lost') return;
    clearTimeout(this._retry);
    this._retry = null;
    if (this.state === 'lost') { this.attempt = 0; this._notFound = 0; this._setState('reconnecting'); }
    this._attemptReconnect();
  }

  // ---------------------------------------------------------------- inbound

  _onMessage(raw) {
    this.lastHeard = this.now();
    const r = parseHostMessage(raw);
    if (!r.ok) { this.stats.invalid += 1; console.warn('[net] ignored an invalid message from the host:', r.error); return; }
    const m = r.msg;
    m.receivedAt = this.now();
    m.epoch = this.epoch;
    this.stats.received += 1;
    switch (m.type) {
      case 'joined': this._joined(m); break;
      case 'reject': {
        const err = new JoinError(m.code, m.message || REJECT_TEXT[m.code]);
        if (m.code === 'kicked' || m.code === 'closed') this.tokens.forget(this.code);
        if (this._hello) { const h = this._hello; this._hello = null; h.reject(err); } else this._close(m.code, err.message);
        break;
      }
      case 'lobby':
        this.players = m.players;
        this.info = m.info || {};
        if (this.state === 'game' || this.state === 'ended') this._setState('lobby');
        this.emit('lobby', { players: this.players, info: this.info });
        break;
      case 'start':
        this.game = m.game;
        this.result = null;
        this.speed = Number.isFinite(m.game.speed) ? m.game.speed : this.speed;
        this._setState('game');
        this.tablePresence = [];
        this.emit('start', m.game, { rejoin: false });
        break;
      case 'welcome': case 'event': case 'tevent': case 'status': case 'turn':
        this.emit('stream', m);
        break;
      case 'rebuy': this.emit('rebuy', m); break;
      case 'presence':
        this.tablePresence = m.players;
        this.emit('presence', m.players);
        break;
      case 'reaction':
        if (m.kind==='complain' && this.game) this.game.dealerShift=m.dealerShift;
        this.emit('reaction', m);
        break;
      case 'chat': this.emit('chat', m); break;
      case 'speed': this.speed = m.speed; this.emit('speed', m.speed); break;
      case 'kicked':
        this.tokens.forget(this.code);
        this._close('kicked', REJECT_TEXT.kicked);
        break;
      case 'end':
        if (m.reason === 'finished') {
          this.result = m.result || null;
          this._setState('ended');
          this.emit('end', m);
        } else {
          this._close(m.reason === 'host-left' ? 'host-left' : 'closed', m.reason === 'host-left' ? 'The host left, so the game is over.' : 'The host closed the room.');
        }
        break;
      case 'pong': if (Number.isFinite(m.t)) this.rtt = this.now() - m.t; break;
      case 'error':
        if (m.code === 'replaced') this._close('replaced', 'You joined this room from another tab or device.');
        else this.emit('error', m);
        break;
      default: break;
    }
  }

  _joined(m) {
    this.playerId = m.playerId;
    this.role = m.role;
    this.name = m.name || this.name;
    this.room = m.room || null;
    this.players = m.lobby?.players || [];
    this.info = m.lobby?.info || {};
    if (Number.isFinite(m.speed)) this.speed = m.speed;
    this.tokens.set(this.code, { token: m.token, playerId: m.playerId, name: this.name });
    const wasReconnecting = this.state === 'reconnecting';
    this.attempt = 0;
    this._notFound = 0;
    if (m.phase === 'game') {
      this.game = m.game;
      this._setState('game');
      // rejoin: the UI keeps (or builds) the table and resyncs it; a snapshot follows on this connection
      this.emit('start', m.game, { rejoin: true });
    } else if (m.phase === 'ended') {
      this.result = m.result;
      this._setState('ended');
      this.emit('end', { type: 'end', reason: 'finished', result: m.result });
    } else {
      this._setState('lobby');
      this.emit('lobby', { players: this.players, info: this.info });
    }
    if (wasReconnecting) { this.stats.reconnects += 1; this.emit('reconnected'); }
    if (this._hello) { const h = this._hello; this._hello = null; h.resolve(m); }
  }

  // ---------------------------------------------------------------- connection health

  _startHeartbeat() {
    clearInterval(this._heartbeat);
    this._heartbeat = setInterval(() => {
      if (!this.transport) return;
      if (this.now() - this.lastHeard > this.opts.deadMs) { this._onLost('silent'); return; }
      this._send({ type: 'ping', t: this.now() });
    }, this.opts.pingMs);
  }

  /** The page became visible again (mobile app switch): check the connection at once. */
  checkAlive() {
    if (this.transport && this.now() - this.lastHeard > this.opts.pingMs * 2) this._send({ type: 'ping', t: this.now() });
    if (this.transport && this.now() - this.lastHeard > this.opts.deadMs) this._onLost('silent');
  }

  _onLost(why) {
    if (this.state === 'closed' || this.state === 'reconnecting' || this.state === 'lost') return;
    if (this._hello) return; // still in the handshake: connect()/the reconnect attempt handles it
    console.info(`[net] connection to the host lost (${why}); reconnecting`);
    this._teardownTransport();
    this._prevState = this.state;
    this._setState('reconnecting');
    this.attempt = 0;
    this._scheduleReconnect();
  }

  _scheduleReconnect() {
    if (this.state !== 'reconnecting') return;
    if (this.attempt >= this.opts.maxAttempts) { this._setState('lost'); this.emit('lost'); return; }
    const b = this.opts.backoffMs;
    const delayMs = b[Math.min(this.attempt, b.length - 1)];
    this.emit('reconnecting', { attempt: this.attempt + 1, delayMs });
    clearTimeout(this._retry);
    this._retry = setTimeout(() => { this._retry = null; this._attemptReconnect(); }, delayMs);
  }

  async _attemptReconnect() {
    if (this.state !== 'reconnecting' || this._reconnecting) return;
    this._reconnecting = true;
    this.attempt += 1;
    try {
      await this._open();
    } catch (err) {
      this._teardownTransport();
      this._reconnecting = false;
      if (this.state !== 'reconnecting') return;
      if (err instanceof JoinError) { this._close(err.code, err.message); return; }
      if (err && err.code === 'not-found') {
        this._notFound += 1;
        if (this._notFound >= this.opts.notFoundLimit) { this._close('host-gone', 'The room is gone: the host has closed their page.'); return; }
      } else this._notFound = 0;
      this._scheduleReconnect();
      return;
    }
    this._reconnecting = false;
  }

  // ---------------------------------------------------------------- plumbing

  _send(msg) {
    const t = this.transport;
    if (!t) return false;
    return t.send(t.hostId, { v: PROTOCOL_VERSION, ...msg }) !== false;
  }

  _setState(s) {
    if (this.state === s) return;
    this.state = s;
    this.emit('state', s);
  }

  _teardownTransport() {
    clearInterval(this._heartbeat);
    this._heartbeat = null;
    for (const off of this._offs.splice(0)) { try { off(); } catch { /* ignore */ } }
    if (this.transport) { try { this.transport.close(); } catch { /* ignore */ } }
    this.transport = null;
  }

  _close(reason, message) {
    if (this.state === 'closed') return;
    clearTimeout(this._retry);
    if (this._hello) { const h = this._hello; this._hello = null; h.reject(new JoinError(reason, message)); }
    const t = this.transport;
    this.transport = null;
    clearInterval(this._heartbeat);
    for (const off of this._offs.splice(0)) { try { off(); } catch { /* ignore */ } }
    // let a final 'bye' leave before the channel closes
    if (t) setTimeout(() => { try { t.close(); } catch { /* ignore */ } }, 60);
    this._setState('closed');
    this.emit('closed', { reason, message: message || '' });
  }
}

// =============================================================================================
// ClientGame: the host's game stream -> LocalView (renderer + UI), exactly like single player
// =============================================================================================

export class ClientGame extends Emitter {
  /**
   * @param {object} o
   * @param {ClientSession} o.session
   * @param {object} o.ui          createUI() facade (or the stub from tests/app/stubs.js)
   * @param {object|Promise<object>} [o.renderer]  TableRenderer (or stub), or a promise of one
   * @param {(view) => object} [o.advise]   adviseHero for the Coach (the turn carries the player's BotView)
   * @param {object} [o.alerts]    { heroTurn, heroTurnEnd }
   * @param {number} [o.speed]     the room's animation speed (0 = instant)
   * Events: 'turn' (msg), 'busted' ({ place, payout }), 'hand' (log entry)
   */
  constructor({ session, ui, renderer = null, advise = null, alerts = null, speed = 1, now = () => Date.now() }) {
    super();
    this.session = session;
    this.ui = ui;
    this.now = now;
    this.renderer = null;
    this.view = new LocalView({ ui, renderer: null, advise, alerts });
    this.queue = [];
    this.synced = false;
    this.lastSeq = 0;
    this.ackedSeq = 0;
    this.handNo = 0;
    this.roomSpeed = speed;
    this.userSpeed = null;      // set when the player changes the speed in Settings during the game
    this.busted = null;
    this.destroyed = false;
    this.handLog = [];          // [{ handNo, board, awarded, myCards, seat }] (sync checks, e2e)
    this.stats = { hands: 0, biggestPot: 0, peakStack: 0, bestScore: -1, bestHand: null, startedAt: now(), prompts: 0, actionsSent: 0, catchUps: 0 };
    this._prompt = null;
    this._fast = false;
    this._hand = null;
    this.epoch = session.epoch || 0;
    this.ready = Promise.resolve(renderer).then((r) => {
      if (this.destroyed) return;
      this.renderer = r || null;
      this.view.renderer = this.renderer;
      if (this.renderer) {
        this.renderer.setSpeed(this._speed());
        this.session.emit?.('rendererReady');
      }
    }).catch((err) => console.error('[net] the table renderer failed to load; continuing without animations', err));
  }

  get seat() { return this.view.seat; }

  /** A new connection: ignore the stream until its snapshot (welcome) arrives. */
  resync() {
    this.synced = false;
    this.queue.length = 0;
    this.lastSeq = 0;
    this.ackedSeq = 0;
    clearTimeout(this._ackTimer);
    this._ackTimer = null;
    this.epoch = this.session.epoch || 0;
    this._cancelPrompt();
  }

  setRoomSpeed(v) {
    this.roomSpeed = v;
    if (this.renderer && !this._fast) this.renderer.setSpeed(this._speed());
  }

  /** The player changed settings mid-game (LocalView applies renderer options; we remember their speed). */
  applySettings(s, changed = []) {
    if (changed.includes('animSpeed')) this.userSpeed = Number(s.animSpeed) || 0;
    this.view.applySettings(s, changed.filter((k) => k !== 'animSpeed'));
    if (changed.includes('animSpeed') && this.renderer && !this._fast) this.renderer.setSpeed(this._speed());
  }

  _speed() { return this.userSpeed ?? this.roomSpeed; }

  push(m) {
    if (this.destroyed) return;
    this.queue.push(m);
    this._pump();
  }

  async _pump() {
    if (this._pumping) return;
    this._pumping = true;
    try {
      await this.ready;
      while (this.queue.length && !this.destroyed) {
        const head = this.queue[0];
        const behind = this.queue.length > this.session.opts.catchUpQueue || this.now() - head.receivedAt > this.session.opts.catchUpMs;
        if (behind && !this._fast && this.renderer) { this._fast = true; this.stats.catchUps += 1; this.renderer.setSpeed(0); }
        const m = this.queue.shift();
        if (m.epoch !== this.epoch) continue; // from a previous connection
        this._urgent = m.type === 'turn' || (m.type === 'event' && m.event.t === 'turn');
        try { await this._process(m); } catch (err) { console.error('[net] failed to present', m.type, m.event && m.event.t, err); }
        if (m.epoch === this.epoch && Number.isSafeInteger(m.seq) && m.seq > this.lastSeq) this.lastSeq = m.seq;
      }
    } finally {
      this._pumping = false;
    }
    if (this.destroyed) return;
    if (this._fast) { this._fast = false; if (this.renderer) this.renderer.setSpeed(this._speed()); }
    this._scheduleAck();
  }

  /**
   * Tell the host how far we have presented (its catch-up barrier waits for this). Coalesced: at most one
   * ack per ackMs, so a fast stream (instant speed) never trips the host's per-peer rate limit.
   */
  _scheduleAck() {
    if (this.lastSeq <= this.ackedSeq) return;
    // The host waits for us right after a turn (its catch-up barrier): answer that one quickly.
    const gap = this._urgent ? this.session.opts.urgentAckMs : this.session.opts.ackMs;
    this._urgent = false;
    const wait = Math.max(0, (this._lastAckAt || 0) + gap - this.now());
    if (wait === 0) { clearTimeout(this._ackTimer); this._ackTimer = null; this._sendAck(); return; }
    if (this._ackTimer) return;
    this._ackTimer = setTimeout(() => { this._ackTimer = null; this._sendAck(); }, wait);
  }

  _sendAck() {
    if (this.destroyed || this.lastSeq <= this.ackedSeq) return;
    this.ackedSeq = this.lastSeq;
    this._lastAckAt = this.now();
    this.session.ack(this.lastSeq);
  }

  async _process(m) {
    const view = this.view;
    if (m.type === 'welcome') {
      this.synced = true;
      this._cancelPrompt();
      try { this.ui.overlays?.hideBreak?.(); } catch { /* ignore */ }
      view.seat = Number.isInteger(m.seat) ? m.seat : null;
      this.handNo = m.handNo ?? this.handNo;
      await view.deliver(m.event, { kind: 'status', handNo: m.handNo });
      return;
    }
    if (!this.synced) return;
    // A busted player becomes a spectator: the host stops sending that seat's cards; stop presenting it as ours.
    if (m.seat === null && view.seat !== null && (m.type === 'event' || m.type === 'tevent')) view.seat = null;
    switch (m.type) {
      case 'event': {
        const e = m.event;
        if (e.t === 'handStart') {
          this._cancelPrompt();
          try { this.ui.overlays?.hideBreak?.(); } catch { /* ignore */ }
          this.handNo = m.handNo ?? this.handNo;
        }
        // The host acted for us (turn timer, disconnect): close the stale prompt BEFORE the view sees the act.
        // LocalView answers our own fold/all-in with actionbar.setIdle(), which resolves an open prompt with
        // null; that null must read as "cancelled", not as "no answer" (_turn answers those with check/fold).
        if (e.t === 'act' && e.seat === view.seat) this._cancelPrompt();
        this._track(e, m.handNo);
        await view.deliver(e, { kind: 'engine', handNo: m.handNo });
        return;
      }
      case 'tevent': {
        const e = m.event;
        const meta = { kind: 'tournament', handNo: m.handNo, opts: m.opts || {} };
        if (e.t === 'bust' && e.id === this.session.playerId) {
          this.busted = { place: e.place, payout: e.payout || 0 };
          this.emit('busted', this.busted);
        }
        // The host's break overlay waits for the HOST's Continue; ours must not block the stream.
        if (e.t === 'break') { view.deliver(e, meta); return; }
        await view.deliver(e, meta);
        if (e.t === 'bust' && e.id === this.session.playerId) view.seat = null;
        return;
      }
      case 'status': {
        let e = m.event;
        if (e.t === 'clock') e = { t: 'clock', seat: e.seat, deadline: m.receivedAt + (Number(e.msLeft) || 0), totalMs: e.totalMs };
        await view.deliver(e, { kind: 'status', handNo: m.handNo });
        return;
      }
      case 'turn':
        await this._turn(m);
        return;
      default:
    }
  }

  async _turn(m) {
    if (this.view.seat == null) return;
    if (this._prompt) { const old = this._prompt; this._cancelPrompt(); await old.done; }
    this.emit('turn', m);
    this.stats.prompts += 1;
    const deadline = Number.isFinite(m.msLeft) ? m.receivedAt + m.msLeft : undefined;
    const p = { turnId: m.turnId, handNo: m.handNo, cancelled: false, done: null };
    this._prompt = p;
    p.done = (async () => {
      let action = null;
      try {
        action = await this.view.promptHero(m.legal, { view: m.view || null, deadline, totalMs: Number.isFinite(m.totalMs) ? m.totalMs : undefined });
      } catch (err) {
        console.error('[net] prompt failed', err);
      }
      if (this._prompt === p) this._prompt = null;
      if (p.cancelled || this.destroyed) return;
      if (!action) {
        // The prompt ended without a choice, yet nobody cancelled this turn: the host is still waiting for it.
        // Answer check/fold now, as the host's controller does with a null from a local seat, instead of
        // leaving the whole table to wait out the turn timer and this player's time bank (change 0012).
        action = safeFallback(m.legal);
        console.warn(`[net] the prompt for turn ${p.turnId} ended without an action; answering ${action.type}`);
      }
      this.stats.actionsSent += 1;
      this.session.sendAction(p.handNo, p.turnId, action);
    })();
  }

  _cancelPrompt() {
    const p = this._prompt;
    if (!p) return;
    p.cancelled = true;
    this._prompt = null;
    try { this.view.cancelPrompt(); } catch { /* ignore */ }
  }

  /** Per-hand facts for the results screen and the sync checks (board, pots awarded, our cards). */
  _track(e, handNo) {
    const me = this.view.seat;
    switch (e.t) {
      case 'handStart':
        this._hand = { handNo, board: [], awarded: 0, won: 0, myCards: null, folded: false, seat: me, dealtIn: (e.seats || []).some((s) => s.seat === me) };
        if (this._hand.dealtIn) this.stats.hands += 1;
        break;
      case 'deal':
        if (this._hand && me != null && e.cards && e.cards[me]) this._hand.myCards = e.cards[me].slice();
        break;
      case 'board':
        if (this._hand) this._hand.board = (e.board || []).slice();
        break;
      case 'act':
        if (this._hand && e.seat === me && e.action === 'fold') this._hand.folded = true;
        break;
      case 'award':
        if (this._hand) {
          this._hand.awarded += e.amount || 0;
          for (const w of e.winners || []) if (w.seat === me) this._hand.won += w.amount;
        }
        break;
      case 'handEnd': {
        const h = this._hand;
        if (!h) break;
        if (h.won > 0) this.stats.biggestPot = Math.max(this.stats.biggestPot, h.awarded);
        const st = me != null && e.stacks ? e.stacks[me] : undefined;
        if (Number.isFinite(st)) this.stats.peakStack = Math.max(this.stats.peakStack, st);
        if (h.myCards && !h.folded && h.board.length >= 3) {
          try {
            const r = evaluate(h.myCards.concat(h.board));
            if (r.score > this.stats.bestScore) { this.stats.bestScore = r.score; this.stats.bestHand = r.description; }
          } catch { /* ignore */ }
        }
        const entry = { handNo: h.handNo, board: h.board, awarded: h.awarded, myCards: h.myCards, seat: h.seat };
        this.handLog.push(entry);
        if (this.handLog.length > 300) this.handLog.shift();
        this.emit('hand', entry);
        this._hand = null;
        break;
      }
      default: break;
    }
  }

  /** The result for the results screen, from the host's end message. Null for spectators. */
  resultFor(end) {
    const r = (end && end.result) || {};
    const me = (r.standings || []).find((s) => s.id === this.session.playerId);
    const place = me && me.place != null ? me.place : (this.busted ? this.busted.place : null);
    if (place == null) return null;
    const paid = r.paidPlaces || 0;
    return {
      place,
      entries: r.entries ?? (r.standings || []).length,
      practice: !!r.practice,
      payoutKRW: (me && me.payout) || (this.busted && this.busted.payout) || 0,
      handsPlayed: this.stats.hands,
      biggestPot: this.stats.biggestPot || NaN,
      durationMs: this.now() - this.stats.startedAt,
      presetName: r.presetName || undefined,
      bestHand: this.stats.bestHand || undefined,
      peakStack: this.stats.peakStack || undefined,
      placesFromMoney: paid ? Math.max(0, place - paid) : undefined,
    };
  }

  destroy() {
    if (this.destroyed) return;
    this._cancelPrompt();
    this.destroyed = true;
    clearTimeout(this._ackTimer);
    this.queue.length = 0;
    try { this.view.destroy(); } catch { /* ignore */ }
    this.removeAll();
  }
}
