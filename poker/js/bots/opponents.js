// Session opponent statistics (HUD-style), keyed by player name.
//
// Two feeds:
//   observe(event)   - the full engine event stream (exact). The controller's seat driver can
//                      forward every event to bot.observe (seat drivers have onEvent).
//   observeView(view)- fallback used automatically by decide(): the actions visible in the
//                      bot's own views. A hand is closed when a new hand is seen, so actions
//                      after the bot's last decision in a hand are missed (VPIP/PFR still fine).
// Stats: hands, VPIP, PFR, 3-bet% (3-bets / chances to 3-bet), postflop aggression factor
// (bets+raises / calls), WTSD (showdowns / hands that saw a flop).
// Only hands where the player started with >= DEEP_BB big blinds count toward the
// preflop/showdown stats: at short stacks everyone's VPIP rises (push/fold, BB defence), and
// reading a short-stacked TAG as a LAG/maniac made the pro call it down far too light.

const AGG = new Set(['bet', 'raise', 'allin']);
export const DEEP_BB = 25;

function blank() {
  return { hands: 0, vpip: 0, pfr: 0, threeBet: 0, threeBetOpp: 0, aggr: 0, calls: 0, flops: 0, showdowns: 0 };
}

export class OpponentModel {
  constructor() {
    this.raw = new Map();
    this._ev = null;          // hand state built from events
    this._usingEvents = false;
    this._vHand = null;       // hand state built from views
  }

  _rec(name) {
    let r = this.raw.get(name);
    if (!r) { r = blank(); this.raw.set(name, r); }
    return r;
  }

  /** Ratios for a player (null if never seen). */
  statsFor(name) {
    if (name === undefined || name === null) return null;
    const r = this.raw.get(name);
    if (!r || r.hands === 0) return null;
    return {
      hands: r.hands,
      vpip: r.vpip / r.hands,
      pfr: r.pfr / r.hands,
      threeBet: r.threeBetOpp > 0 ? r.threeBet / r.threeBetOpp : 0.025,
      af: r.calls > 0 ? r.aggr / r.calls : r.aggr > 0 ? 4 : 1.5,
      wtsd: r.flops > 0 ? r.showdowns / r.flops : 0.3,
    };
  }

  /**
   * Rough read: 'station' | 'maniac' | 'nit' | 'lag' | 'reg' | null (too few hands).
   * Thresholds follow the live-field profiles of change 0015 (F-08: fewer isolations and 3-bets, so every
   * PFR is lower than in change 0005): maniac ~53/22 (AF 4), LAG ~30/16, TAG/pro ~18/11, nit ~15/7,
   * station ~50/5 in the 40-100 BB ring game.
   */
  classify(name) {
    const s = this.statsFor(name);
    if (!s || s.hands < 20) return null;
    if (s.vpip >= 0.4 && s.pfr >= 0.18 && s.af >= 2.5) return 'maniac';
    if (s.vpip >= 0.34 && s.pfr / Math.max(0.01, s.vpip) < 0.35) return 'station';
    if (s.vpip <= 0.165) return 'nit';
    if (s.vpip >= 0.26 && s.pfr >= 0.14) return 'lag';
    return 'reg';
  }

  // ---- event feed ----
  observe(e) {
    if (!e || !e.t) return;
    this._usingEvents = true;
    switch (e.t) {
      case 'handStart': {
        const names = {};
        const deep = new Set();
        const bb = (e.level && e.level.bb) || 1;
        for (const s of e.seats || []) { names[s.seat] = s.name; if (s.stack >= DEEP_BB * bb) deep.add(s.seat); }
        this._ev = { names, deep, street: 'preflop', raises: 0, vp: new Set(), pr: new Set(), tb: new Set(), tbOpp: new Set(), flop: new Set(), live: new Set(Object.keys(names).map(Number)), sd: new Set() };
        break;
      }
      case 'act': {
        const h = this._ev;
        if (!h) return;
        const name = h.names[e.seat];
        if (e.action === 'fold') h.live.delete(e.seat);
        if (h.street === 'preflop') {
          if (h.raises === 1 && !h.pr.has(e.seat)) h.tbOpp.add(e.seat);
          if (e.action === 'call' || AGG.has(e.action)) h.vp.add(e.seat);
          if (AGG.has(e.action)) {
            h.pr.add(e.seat);
            if (h.raises === 1) h.tb.add(e.seat);
            h.raises++;
          }
        } else if (name !== undefined) {
          const r = this._rec(name);
          if (AGG.has(e.action)) r.aggr++;
          else if (e.action === 'call') r.calls++;
        }
        break;
      }
      case 'board': {
        const h = this._ev;
        if (!h) return;
        if (e.street === 'flop') for (const s of h.live) h.flop.add(s);
        h.street = e.street;
        break;
      }
      case 'reveal': {
        const h = this._ev;
        if (h && e.reason === 'showdown') h.sd.add(e.seat);
        break;
      }
      case 'handEnd': {
        const h = this._ev;
        if (!h) return;
        this._close(h);
        this._ev = null;
        break;
      }
      default:
    }
  }

  _close(h) {
    for (const seat of Object.keys(h.names).map(Number)) {
      const name = h.names[seat];
      if (name === undefined) continue;
      if (h.deep && !h.deep.has(seat)) continue;
      const r = this._rec(name);
      r.hands++;
      if (h.vp.has(seat)) r.vpip++;
      if (h.pr.has(seat)) r.pfr++;
      if (h.tbOpp.has(seat)) r.threeBetOpp++;
      if (h.tb.has(seat)) r.threeBet++;
      if (h.flop.has(seat)) r.flops++;
      if (h.sd.has(seat)) r.showdowns++;
    }
  }

  // ---- view feed (fallback) ----
  observeView(view) {
    if (this._usingEvents || !view || !view.holeCards) return;
    const key = `${view.button}|${view.bbSeat}|${view.holeCards.join('')}`;
    if (!this._vHand || this._vHand.key !== key) {
      if (this._vHand) this._closeView(this._vHand);
      const names = {};
      const deep = new Set();
      const bb = view.bigBlind || 1;
      for (const p of view.players || []) {
        if (!p.inHand || p.seat === view.seat) continue;
        names[p.seat] = p.name;
        if (p.stack + (p.totalIn || 0) >= DEEP_BB * bb) deep.add(p.seat);
      }
      this._vHand = { key, names, deep, actions: [] };
    }
    this._vHand.actions = view.actions || [];
  }

  _closeView(vh) {
    const h = { names: vh.names, deep: vh.deep, street: 'preflop', raises: 0, vp: new Set(), pr: new Set(), tb: new Set(), tbOpp: new Set(), flop: new Set(), live: new Set(Object.keys(vh.names).map(Number)), sd: new Set() };
    for (const a of vh.actions) {
      if (a.street !== h.street) {
        if (a.street === 'flop' || (h.street === 'preflop' && a.street !== 'preflop')) for (const s of h.live) h.flop.add(s);
        h.street = a.street;
      }
      const name = h.names[a.seat];
      if (name === undefined) continue;
      if (a.action === 'fold') h.live.delete(a.seat);
      if (h.street === 'preflop') {
        if (h.raises === 1 && !h.pr.has(a.seat)) h.tbOpp.add(a.seat);
        if (a.action === 'call' || AGG.has(a.action)) h.vp.add(a.seat);
        if (AGG.has(a.action)) { h.pr.add(a.seat); if (h.raises === 1) h.tb.add(a.seat); h.raises++; }
      } else {
        const r = this._rec(name);
        if (AGG.has(a.action)) r.aggr++;
        else if (a.action === 'call') r.calls++;
      }
    }
    this._close(h);
  }
}
