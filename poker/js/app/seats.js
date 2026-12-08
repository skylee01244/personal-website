// Seat drivers and observers: the two extension points GameController uses (docs/ARCHITECTURE.md,
// INTEGRATION; change/0006-integration.md "Extension points for NET").
//
// A SEAT DRIVER decides for one seat:
//   { kind: 'human'|'bot'|'remote', seat, async getAction(view, legal, ctx) -> Action|null, cancel?(), onEvent?(event) }
//     view  = table.getBotView(seat) + { tournament: td.botInfo() }
//     legal = LegalActions of this turn
//     ctx   = { handNo, deadline? (ms epoch), totalMs?, thinkScale (1/speed; 0 = instant), sleep(ms),
//               elapsedMs (time already spent showing the events that led to this turn) }
//   Returning null (or an illegal action) is fine: the controller sanitises every action and uses
//   check/fold for null. cancel() is called when a shot clock expires or the game is destroyed.
//
// An OBSERVER receives every event, redacted for its seat, before the next decision is asked for:
//   { seat: number|null, deliver(event, meta) -> void|Promise }
//     meta = { kind: 'engine'|'tournament'|'status', handNo }
//   'engine'      HoldemTable events (deal redacted with redactEvent(e, seat))
//   'tournament'  TournamentDirector TEvents (bust events carry the table seat)
//   'status'      controller events: { t:'snapshot', snapshot, info }, { t:'status', summary, progress },
//                 { t:'handHistory', handNo, title, meta, text, heroName }
//   The controller awaits deliver() (all observers in parallel), so a local renderer paces the game and a
//   network observer just sends and returns.
import { safeFallback } from './actions.js';

export { sanitizeAction, legalizeAction, safeFallback } from './actions.js';

/** Upper bound for a bot's think time at 1x (ms), whatever the bot asks for. */
export const MAX_THINK_MS = 4000;

/** A bot never acts sooner than this (ms at 1x) after its turn starts, so it does not look robotic. */
export const MIN_THINK_GAP_MS = 300;

/**
 * The same floor for a fold (change 0011, QA-01): live players muck quickly, and at a 9-handed table the
 * folds are most of the dead time of a hand (QA measured ~1.05 s per bot fold at 1x).
 */
export const FOLD_GAP_MS = 150;

/** The local hero: decisions come from the UI through a LocalView (resolvePreAction, then prompt). */
export class HumanSeat {
  /** @param {{ view: import('./local-view.js').LocalView, id?: string }} o */
  constructor({ view, id = 'hero' } = {}) {
    this.kind = 'human';
    this.id = id;
    this.view = view;
    this._seat = null;
  }

  /** The seat; setting it also tells the LocalView which seat it presents. */
  get seat() { return this._seat; }
  set seat(s) {
    this._seat = s;
    if (this.view) this.view.seat = s;
  }

  async getAction(view, legal, ctx = {}) {
    return this.view.promptHero(legal, { view, deadline: ctx.deadline, totalMs: ctx.totalMs });
  }

  cancel() { this.view.cancelPrompt(); }
}

/** A computer player: waits a realistic think time (scaled by the animation speed), then decides. */
export class BotSeat {
  /** @param {{ bot: { profile, decide(view), thinkTimeMs?(view) }, id?: string }} o */
  constructor({ bot, id = null } = {}) {
    this.kind = 'bot';
    this.id = id;
    this.seat = null;
    this.bot = bot;
    this.profile = bot && bot.profile;
  }

  async getAction(view, legal, ctx = {}) {
    // The bot's work is always the same, whatever the pace (QA-01: a skipped hand must play out exactly as
    // a watched one): thinkTimeMs(view) then decide(view), in that order, on the same view. Only the wait
    // that follows depends on the speed (ctx.thinkScale: 1/speed, 0 = instant or a skipped hand).
    let ms = 0;
    try { ms = Number(this.bot.thinkTimeMs ? this.bot.thinkTimeMs(view) : 0) || 0; } catch { ms = 0; }
    let action;
    try {
      action = this.bot.decide(view);
    } catch (err) {
      console.warn('[poker] bot decide() failed; checking/folding instead', err);
      action = safeFallback(legal);
    }
    const scale = Number.isFinite(ctx.thinkScale) ? ctx.thinkScale : 1;
    // The think time overlaps the animations of the events that led to this turn (ctx.elapsedMs: a player
    // starts thinking while the previous chips are still moving); the action is still revealed only after
    // every observer has been shown those events, and at least MIN_THINK_GAP_MS (FOLD_GAP_MS for a fold)
    // after the turn glow appears.
    const think = Math.max(0, Math.min(MAX_THINK_MS, ms)) * scale;
    const gap = (action && action.type === 'fold' ? FOLD_GAP_MS : MIN_THINK_GAP_MS) * scale;
    const wait = Math.max(think - (Number(ctx.elapsedMs) || 0), gap);
    if (ctx.sleep) await ctx.sleep(wait);
    return action;
  }
}

/**
 * NET STUB: a player on another device. The host sends `turn` and waits for that peer's `action`.
 * Transport interface (docs/ARCHITECTURE.md, NET): { send(peerId, msg), broadcast(msg), onMessage, onPeerJoin/Leave }.
 * NET wires incoming messages to receive(msg). A timed-out or disconnected player checks if possible,
 * otherwise folds (the controller's shot clock calls cancel(); without a deadline, timeoutMs applies).
 */
export class RemoteSeat {
  /** @param {{ transport: { send(peerId, msg) }, peerId: string, id?: string, timeoutMs?: number }} o */
  constructor({ transport, peerId, id = null, timeoutMs = 60000 } = {}) {
    this.kind = 'remote';
    this.transport = transport;
    this.peerId = peerId;
    this.id = id;
    this.seat = null;
    this.timeoutMs = timeoutMs;
    this.connected = true;
    this._pending = null;
  }

  getAction(view, legal, ctx = {}) {
    this.cancel();
    if (!this.connected) return Promise.resolve(safeFallback(legal));
    return new Promise((resolve) => {
      const p = { handNo: ctx.handNo, legal, resolve, timer: null };
      const wait = Number.isFinite(ctx.deadline) ? null : this.timeoutMs;
      if (wait) p.timer = setTimeout(() => this._settle(p, safeFallback(legal)), wait);
      this._pending = p;
      try {
        this.transport.send(this.peerId, { v: 1, type: 'turn', handNo: ctx.handNo, legal, deadline: ctx.deadline ?? null });
      } catch (err) {
        console.warn('[poker] RemoteSeat: send failed', err);
        this._settle(p, safeFallback(legal));
      }
    });
  }

  /** NET: call with every message from this peer. Handles { type:'action', handNo, action }. */
  receive(msg) {
    const p = this._pending;
    if (!p || !msg || msg.type !== 'action') return;
    if (msg.handNo != null && p.handNo != null && msg.handNo !== p.handNo) return; // stale
    this._settle(p, msg.action || null);
  }

  /** NET: the peer disconnected (true) or came back (false). A pending turn is checked/folded. */
  setConnected(on) {
    this.connected = !!on;
    if (!on && this._pending) this._settle(this._pending, safeFallback(this._pending.legal));
  }

  cancel() {
    if (this._pending) this._settle(this._pending, null);
  }

  _settle(p, action) {
    if (this._pending !== p) return;
    this._pending = null;
    clearTimeout(p.timer);
    p.resolve(action);
  }
}

/**
 * NET STUB: forwards every event to one peer using the protocol in docs/ARCHITECTURE.md:
 * engine -> { type:'event' }, tournament -> { type:'tevent' }, snapshot -> { type:'welcome' },
 * other controller status events -> { type:'status' }. Events arrive already redacted for `seat`.
 */
export class RemoteObserver {
  /** @param {{ transport: { send(peerId, msg) }, peerId: string, seat?: number|null }} o */
  constructor({ transport, peerId, seat = null } = {}) {
    this.transport = transport;
    this.peerId = peerId;
    this.seat = seat;
  }

  deliver(event, meta = {}) {
    let type = 'status';
    if (meta.kind === 'engine') type = 'event';
    else if (meta.kind === 'tournament') type = 'tevent';
    else if (event && event.t === 'snapshot') type = 'welcome';
    try {
      this.transport.send(this.peerId, { v: 1, type, handNo: meta.handNo ?? null, seat: this.seat, event });
    } catch (err) {
      console.warn('[poker] RemoteObserver: send failed', err);
    }
  }
}
