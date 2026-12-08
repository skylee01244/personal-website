// No-Limit Hold'em hand state machine (TDA-style live tournament rules).
//
// Pure ES module: no DOM, no timers, no Math.random (the injected rng shuffles).
// Every public method returns plain JSON-serialisable events (see docs/ARCHITECTURE.md
// "Events"). The controller owns one HoldemTable and feeds viewers redacted copies
// (redactEvent).
//
// Rules implemented (details and rationale: change/0002-engine.md):
//   Positions  - dead button: the BB moves to the next active player after last hand's BB;
//                the SB is last hand's BB seat, posted by whoever sits there with chips (a
//                new player included, TDA "Breaking Tables"); if nobody does, the SB is dead
//                (no SB posted, sbSeat = null); the button moves to last hand's SB position
//                (may be an empty seat). A new player seated strictly between the button and
//                the SB is not dealt in until the button passes them. Heads-up: the
//                button posts the SB, acts first preflop and last postflop; the BB still
//                moves forward one player, so nobody posts the BB twice in a row.
//   Forced bets- anteType 'bb': the BB player posts the blind first, then the ante (= level
//                ante) from what remains; the ante is dead money in the main pot and not
//                part of the BB's bet. 'all': every dealt-in player antes first (antes take
//                priority over blinds), then the blinds. 'none': blinds only. Posting may
//                put a player all-in. A short BB still makes the full BB the amount to call.
//   Dealing    - two passes, starting with the first dealt-in seat left of the button.
//                A card is burned before the flop, turn and river.
//   Betting    - preflop action starts left of the BB, postflop with the first live player
//                left of the button. Min bet = BB. A raise must be at least the last full
//                bet/raise increment on the street (preflop the BB is the opening bet). An
//                all-in for less than a full raise does not reopen the betting to players who
//                already acted unless the cumulative amount they now face is at least a full
//                raise over the bet they last acted on (TDA Rule 43). Bet/raise "to"
//                maxRaiseTo is normalised to 'allin'; a call for more than the stack is an
//                all-in call. Raising is not offered when no other live player has chips, and
//                then only the largest other live bet has to be matched.
//   Pots       - uncalled bets are returned ('return' event) before the street's 'collect'.
//                Side pots via pots.buildPots; ties split with pots.splitPot down to the
//                smallest chip in play on the ladder (odd chips to the first winner left of
//                the button). Pots are awarded from the LAST side pot down to the main pot.
//   Showdown   - the last aggressor on the final betting street shows first; with no bet on
//                that street the first live player left of the button; then clockwise. When
//                betting is over before the river (at most one player can still act), every
//                live hand is tabled ('reveal', reason 'allin') before the runout.
//                muckLosers: a player whose hand is beaten, in every pot they contest, by a
//                hand already shown mucks ('muck') instead of revealing - except when any
//                live player is all-in (TDA Rule 16: all hands are tabled).
//   Busts      - handEnd.busted lists players left with 0 chips, worst finish first: fewer
//                chips at the start of the hand finishes lower; equal starting stacks are
//                ordered by seat index (lower seat = lower finish).

import { makeDeck, isCard } from './cards.js';
import { evaluate } from './evaluator.js';
import { buildPots, splitPot } from './pots.js';
import { chipUnitFor, raceOffStack } from '../config/structures.js';
import { createRng } from './rng.js';

const STREETS = ['preflop', 'flop', 'turn', 'river'];
const ACTION_TYPES = new Set(['fold', 'check', 'call', 'bet', 'raise', 'allin']);
const ANTE_TYPES = new Set(['bb', 'all', 'none']);

/**
 * Copy of an engine event that a given viewer may see. Only 'deal' carries private data:
 * hole cards of other seats are removed. viewerSeat null (spectator) sees no hole cards.
 */
export function redactEvent(event, viewerSeat) {
  if (!event || event.t !== 'deal') return event;
  const cards = {};
  if (viewerSeat !== null && viewerSeat !== undefined && event.cards && event.cards[viewerSeat]) {
    cards[viewerSeat] = event.cards[viewerSeat].slice();
  }
  return { t: 'deal', order: event.order.slice(), cards };
}

function isNonNegInt(x) {
  return Number.isInteger(x) && x >= 0;
}

export class HoldemTable {
  /**
   * @param {{ seatCount: number, rng?: object, muckLosers?: boolean }} opts
   */
  constructor({ seatCount, rng, muckLosers = false } = {}) {
    if (!Number.isInteger(seatCount) || seatCount < 2 || seatCount > 10) {
      throw new Error(`HoldemTable: seatCount must be 2..10, got ${seatCount}`);
    }
    this._n = seatCount;
    this._rng = rng || createRng();
    this.muckLosers = !!muckLosers;
    this._seats = new Array(seatCount).fill(null);
    this._handNo = 0;
    this._prev = null;        // last hand's positions: { button, sbPos, bb, bbId }
    this._nextButton = null;  // set by setButton(): forces a fresh position start
    this._h = null;           // current (or last) hand
    this._out = null;         // events of the call in progress
  }

  // -------------------------------------------------------------------------
  // Seating
  // -------------------------------------------------------------------------

  /** Seat a player: { id, name, stack, kind: 'human'|'bot'|'remote', profile?, avatar? } */
  seatPlayer(seat, player) {
    this._checkSeat(seat);
    if (this._seats[seat]) throw new Error(`Seat ${seat} is occupied`);
    if (!player || player.id === undefined || player.id === null) throw new Error('seatPlayer: player.id required');
    if (!isNonNegInt(player.stack)) throw new Error(`seatPlayer: stack must be a non-negative integer, got ${player.stack}`);
    if (this._seats.some((p) => p && p.id === player.id)) throw new Error(`seatPlayer: id ${player.id} already seated`);
    const rec = {
      id: player.id,
      name: player.name ?? String(player.id),
      stack: player.stack,
      kind: player.kind || 'bot',
      profile: player.profile ?? null,
      avatar: player.avatar ?? null,
      seat,
    };
    this._seats[seat] = rec;
    return { ...rec };
  }

  /** Remove a player. Throws if they are still involved in a hand in progress. */
  removePlayer(seat) {
    this._checkSeat(seat);
    const rec = this._seats[seat];
    if (!rec) return null;
    const h = this._h;
    if (h && h.inProgress) {
      const p = h.ps[seat];
      if (p && p.id === rec.id && !p.folded) throw new Error(`removePlayer: seat ${seat} is live in the current hand`);
    }
    this._seats[seat] = null;
    return { ...rec };
  }

  /** Choose the button for the next hand (fresh position start; dead-button history is reset). */
  setButton(seat) {
    this._checkSeat(seat);
    if (this._h && this._h.inProgress) throw new Error('setButton: hand in progress');
    this._nextButton = seat;
  }

  /**
   * Chip race at a colour-up break (between hands only, change 0010): every seated stack becomes whole
   * chips of the new smallest denomination `unit` (config/structures.js raceOffStack: an odd remainder of
   * at least half a chip becomes one chip, the rest is raced off; nobody is raced out). Call it when a
   * 'break' TEvent carries colorUp, with unit = chipUnitFor(the next level).
   * @returns {{ seat:number, id:*, from:number, to:number }[]} the stacks that changed
   */
  colorUp(unit) {
    if (this._h && this._h.inProgress) throw new Error('colorUp: hand in progress');
    if (!Number.isInteger(unit) || unit < 1) throw new Error(`colorUp: bad unit ${unit}`);
    const out = [];
    for (const rec of this._seats) {
      if (!rec || rec.stack <= 0) continue;
      const to = raceOffStack(rec.stack, unit);
      if (to !== rec.stack) { out.push({ seat: rec.seat, id: rec.id, from: rec.stack, to }); rec.stack = to; }
    }
    return out;
  }

  get seats() {
    return this._seats.map((p) => (p ? { ...p } : null));
  }

  get seatCount() { return this._n; }
  get handNo() { return this._handNo; }
  get button() { return this._h ? this._h.button : this._nextButton; }
  get sbSeat() { return this._h ? this._h.sbSeat : null; }
  get bbSeat() { return this._h ? this._h.bbSeat : null; }
  get street() { return this._h ? this._h.street : 'idle'; }
  get board() { return this._h ? this._h.board.slice() : []; }
  get level() { return this._h ? { ...this._h.level } : null; }
  get handInProgress() { return !!(this._h && this._h.inProgress); }
  get toAct() { return this._h && this._h.inProgress ? this._h.toAct : null; }

  // -------------------------------------------------------------------------
  // Hand start
  // -------------------------------------------------------------------------

  /**
   * Start a hand. Moves the button (dead-button rule), posts, deals and runs until the
   * first 'turn' (or to 'handEnd' if no decision is possible).
   * Test/replay hook: `deck` may list cards to put on top of the deck, in dealing order
   * (hole-card pass 1, pass 2, burn, flop x3, burn, turn, burn, river); the rest is shuffled.
   */
  startHand({ sb, bb, ante = 0, anteType = 'bb', deck } = {}) {
    if (this._h && this._h.inProgress) throw new Error('startHand: a hand is already in progress');
    if (!isNonNegInt(sb) || !Number.isInteger(bb) || bb <= 0 || sb > bb) {
      throw new Error(`startHand: bad blinds sb=${sb} bb=${bb}`);
    }
    if (!isNonNegInt(ante)) throw new Error(`startHand: bad ante ${ante}`);
    if (!ANTE_TYPES.has(anteType)) throw new Error(`startHand: bad anteType ${anteType}`);
    const active = new Set();
    this._seats.forEach((p, s) => { if (p && p.stack > 0) active.add(s); });
    if (active.size < 2) throw new Error('startHand: need at least two players with chips');

    // Build the deck before mutating anything (validates the hook).
    let cards;
    if (deck !== undefined) {
      if (!Array.isArray(deck) || deck.length > 52 || !deck.every(isCard) || new Set(deck).size !== deck.length) {
        throw new Error('startHand: deck must be a list of distinct valid cards');
      }
      const top = new Set(deck);
      const rest = this._rng.shuffle(makeDeck().filter((c) => !top.has(c)));
      cards = deck.concat(rest);
    } else {
      cards = this._rng.shuffle(makeDeck());
    }

    let pos = this._positions(active);
    if (pos.sitOut && pos.sitOut.length > 0 && active.size - pos.sitOut.length >= 2) {
      for (const s of pos.sitOut) active.delete(s);
      if (active.size === 2) {
        // only two players are left to deal in: play it heads-up (button = SB, BB unchanged)
        const other = [...active].find((s) => s !== pos.bb);
        pos = { button: other, sbPos: other, sbSeat: other, bb: pos.bb };
      }
    }
    this._handNo += 1;
    const n = this._n;
    const level = { sb, bb, ante: anteType === 'none' ? 0 : ante };
    const ps = new Array(n).fill(null);
    for (const s of active) {
      const rec = this._seats[s];
      ps[s] = {
        id: rec.id, inHand: true, folded: false, allIn: false, bet: 0, totalIn: 0, potIn: 0,
        cards: null, acted: false, actedAt: null, revealed: false, mucked: false,
        startStack: rec.stack, hand: null,
      };
    }
    const h = {
      handNo: this._handNo, level, anteType,
      button: pos.button, sbPos: pos.sbPos, sbSeat: pos.sbSeat, bbSeat: pos.bb,
      inProgress: true, street: 'preflop', showdown: false,
      deck: cards, deckPos: 0, board: [], burns: [],
      ps, dead: 0, currentBet: 0, lfrs: bb, lastAggressor: null, toAct: null,
      actions: [], log: [], pots: [], dealOrder: [],
      startPlayers: [],
    };
    this._h = h;
    this._prev = { button: pos.button, sbPos: pos.sbPos, bb: pos.bb, bbId: this._seats[pos.bb].id };
    this._out = [];

    const dealOrder = [];
    for (let i = 1; i <= n; i++) {
      const s = (pos.button + i) % n;
      if (ps[s]) dealOrder.push(s);
    }
    h.dealOrder = dealOrder;
    h.startPlayers = dealOrder.slice().sort((a, b) => a - b).map((s) => {
      const r = this._seats[s];
      return { seat: s, id: r.id, name: r.name, stack: r.stack, kind: r.kind };
    });

    this._emit({
      t: 'handStart', handNo: h.handNo, button: h.button, sbSeat: h.sbSeat, bbSeat: h.bbSeat,
      level: { ...level },
      seats: h.startPlayers.map((p) => ({ seat: p.seat, id: p.id, name: p.name, stack: p.stack })),
    });

    // Forced bets
    if (anteType === 'all' && level.ante > 0) {
      for (const s of dealOrder) this._post(s, 'ante', level.ante);
    }
    if (h.sbSeat !== null && sb > 0) this._post(h.sbSeat, 'sb', sb);
    this._post(h.bbSeat, 'bb', bb);
    if (anteType === 'bb' && level.ante > 0) this._post(h.bbSeat, 'ante', level.ante);

    // Deal two passes starting left of the button
    const hole = {};
    for (const s of dealOrder) hole[s] = [];
    for (let pass = 0; pass < 2; pass++) {
      for (const s of dealOrder) hole[s].push(h.deck[h.deckPos++]);
    }
    for (const s of dealOrder) ps[s].cards = hole[s];
    const dealCards = {};
    for (const s of dealOrder) dealCards[s] = hole[s].slice();
    this._emit({ t: 'deal', order: dealOrder.slice(), cards: dealCards });

    // Preflop: the full big blind is the bet to call even if the BB is short.
    h.currentBet = bb;
    h.lfrs = bb;
    this._continue(h.bbSeat);
    return this._finishCall();
  }

  /** Dead-button position logic. Returns { button, sbPos, sbSeat, bb }. */
  _positions(active) {
    const n = this._n;
    const isActive = (s) => active.has(s);
    const nextActive = (from) => {
      for (let i = 1; i <= n; i++) {
        const s = (((from + i) % n) + n) % n;
        if (isActive(s)) return s;
      }
      return null;
    };
    const prevActive = (from) => {
      for (let i = 1; i <= n; i++) {
        const s = (((from - i) % n) + n) % n;
        if (isActive(s)) return s;
      }
      return null;
    };
    const count = active.size;
    const prev = this._prev;

    if (this._nextButton !== null || !prev) {
      let b = this._nextButton;
      this._nextButton = null;
      if (b === null) b = this._rng.pick([...active].sort((x, y) => x - y));
      const button = isActive(b) ? b : nextActive(b);
      if (count === 2) return { button, sbPos: button, sbSeat: button, bb: nextActive(button) };
      const sbPos = nextActive(button);
      return { button, sbPos, sbSeat: sbPos, bb: nextActive(sbPos) };
    }

    const bb = nextActive(prev.bb);
    if (count === 2) {
      const button = nextActive(bb); // the other active player
      return { button, sbPos: button, sbSeat: button, bb };
    }
    const sbPos = prev.bb;
    const button = prev.sbPos;
    const dist = (s) => (((s - button) % n) + n) % n;
    const valid = button !== sbPos && sbPos !== bb && button !== bb && dist(sbPos) < dist(bb);
    if (valid) {
      // TDA (Breaking Tables): a new player takes on the position they sit in. Whoever sits
      // in the SB position posts the SB, including a player who just arrived there. The
      // SB is dead only when that seat has no player with chips. The one place a new
      // player cannot be dealt in is strictly between the button and the SB: they sit
      // out (sitOut) until the button passes them.
      const sbSeat = isActive(sbPos) ? sbPos : null;
      const sitOut = [];
      for (let s = (button + 1) % n; s !== sbPos; s = (s + 1) % n) if (isActive(s)) sitOut.push(s);
      return { button, sbPos, sbSeat, bb, sitOut };
    }
    // Irregular seating change (e.g. heads-up -> 3 players with the new player between the
    // button and the BB): keep the BB moving forward one player and seat SB/button behind it.
    const sb = prevActive(bb);
    return { button: prevActive(sb), sbPos: sb, sbSeat: sb, bb };
  }

  _post(seat, kind, amount) {
    const h = this._h;
    const rec = this._seats[seat];
    const p = h.ps[seat];
    const amt = Math.min(amount, rec.stack);
    if (amt <= 0) return;
    rec.stack -= amt;
    p.totalIn += amt;
    if (kind === 'ante') {
      if (h.anteType === 'bb') h.dead += amt;
      else p.potIn += amt;
    } else {
      p.bet += amt;
      p.potIn += amt;
    }
    if (rec.stack === 0) p.allIn = true;
    this._emit({ t: 'post', seat, kind, amount: amt, stack: rec.stack, bet: p.bet, allIn: p.allIn });
  }

  // -------------------------------------------------------------------------
  // Actions
  // -------------------------------------------------------------------------

  /** LegalActions for the seat to act, else null. */
  getLegalActions(seat) {
    const h = this._h;
    if (!h || !h.inProgress || h.toAct !== seat) return null;
    return this._legalFor(seat);
  }

  /**
   * The street bet `seat` has to match. Normally the current bet; but when no other live
   * player can act any more (all-in or folded), only the largest other live bet matters
   * (e.g. heads-up SB facing a BB who is all-in for less than the SB: nothing to call).
   */
  _callTarget(seat) {
    const h = this._h;
    let othersCanAct = false, maxOther = 0;
    for (let s = 0; s < this._n; s++) {
      const q = h.ps[s];
      if (s === seat || !q || q.folded) continue;
      if (!q.allIn) othersCanAct = true;
      if (q.bet > maxOther) maxOther = q.bet;
    }
    return { target: othersCanAct ? h.currentBet : Math.min(h.currentBet, maxOther), othersCanAct };
  }

  _legalFor(seat) {
    const h = this._h;
    const p = h.ps[seat];
    const stack = this._seats[seat] ? this._seats[seat].stack : 0;
    const { target, othersCanAct: othersCanRespond } = this._callTarget(seat);
    const toCall = Math.max(0, target - p.bet);
    const callAmount = Math.min(toCall, stack);
    const maxRaiseTo = p.bet + stack;
    const reopened = !p.acted || h.currentBet - p.actedAt >= h.lfrs;
    const canAggress = !p.folded && !p.allIn && stack > toCall && othersCanRespond && reopened;
    return {
      seat,
      canFold: true,
      canCheck: toCall === 0,
      canCall: toCall > 0,
      callAmount,
      canBet: canAggress && h.currentBet === 0,
      canRaise: canAggress && h.currentBet > 0,
      minRaiseTo: Math.min(h.currentBet + h.lfrs, maxRaiseTo),
      maxRaiseTo,
      currentBet: h.currentBet,
      myBet: p.bet,
      stack,
      pot: this._potTotal(),
      bigBlind: h.level.bb,
    };
  }

  _potTotal() {
    let t = 0;
    for (const p of this._h.ps) if (p) t += p.totalIn;
    return t;
  }

  /**
   * Apply an action for the seat to act. Throws (without changing state) on an illegal
   * action. Returns events up to the next 'turn' or the 'handEnd'.
   * 'bet' and 'raise' are accepted interchangeably; the emitted name follows the situation.
   */
  applyAction(seat, action) {
    const h = this._h;
    if (!h || !h.inProgress) throw new Error('applyAction: no hand in progress');
    if (seat !== h.toAct) throw new Error(`applyAction: it is not seat ${seat}'s turn (to act: ${h.toAct})`);
    if (!action || !ACTION_TYPES.has(action.type)) throw new Error(`applyAction: unknown action ${JSON.stringify(action)}`);
    const legal = this._legalFor(seat);
    const rec = this._seats[seat];
    const p = h.ps[seat];
    const type = action.type;

    // ---- validate (no mutation before this block ends) ----
    let kind; // 'fold' | 'check' | 'call' | 'raise'
    let to = 0;
    if (type === 'fold') kind = 'fold';
    else if (type === 'check') {
      if (!legal.canCheck) throw new Error(`applyAction: cannot check, facing ${legal.callAmount} to call`);
      kind = 'check';
    } else if (type === 'call') {
      if (!legal.canCall) throw new Error('applyAction: nothing to call (check instead)');
      kind = 'call';
    } else {
      if (type === 'allin') to = legal.maxRaiseTo;
      else {
        to = action.amount;
        if (!Number.isInteger(to)) throw new Error(`applyAction: ${type} needs an integer 'to' amount, got ${action.amount}`);
      }
      if (to <= h.currentBet) {
        if (type !== 'allin') throw new Error(`applyAction: ${type} to ${to} must exceed the current bet ${h.currentBet}`);
        if (!legal.canCall) throw new Error('applyAction: nothing to call');
        kind = 'call'; // all-in that does not exceed the bet is an all-in call
      } else {
        if (!legal.canBet && !legal.canRaise) {
          throw new Error('applyAction: raising is not allowed here (betting not reopened, or no opponent can call)');
        }
        if (to > legal.maxRaiseTo) throw new Error(`applyAction: ${type} to ${to} exceeds the stack (max ${legal.maxRaiseTo})`);
        if (to < legal.minRaiseTo && to !== legal.maxRaiseTo) {
          throw new Error(`applyAction: ${type} to ${to} is below the minimum ${legal.minRaiseTo}`);
        }
        kind = 'raise';
      }
    }

    // ---- apply ----
    this._out = [];
    if (kind === 'fold') {
      p.folded = true;
      p.acted = true;
      this._emitAct(seat, 'fold', 0);
    } else if (kind === 'check') {
      p.acted = true;
      p.actedAt = h.currentBet;
      this._emitAct(seat, 'check', 0);
    } else if (kind === 'call') {
      const add = Math.min(this._callTarget(seat).target - p.bet, rec.stack);
      rec.stack -= add;
      p.bet += add;
      p.totalIn += add;
      p.potIn += add;
      if (rec.stack === 0) p.allIn = true;
      p.acted = true;
      p.actedAt = h.currentBet;
      this._emitAct(seat, 'call', add);
    } else {
      const prevBet = h.currentBet;
      const add = to - p.bet;
      rec.stack -= add;
      p.bet = to;
      p.totalIn += add;
      p.potIn += add;
      if (rec.stack === 0) p.allIn = true;
      const inc = to - prevBet;
      if (inc >= h.lfrs) h.lfrs = inc; // full bet/raise: new minimum increment
      h.currentBet = to;
      h.lastAggressor = seat;
      p.acted = true;
      p.actedAt = to;
      this._emitAct(seat, p.allIn ? 'allin' : prevBet === 0 ? 'bet' : 'raise', add);
    }
    h.toAct = null;
    this._continue(seat);
    return this._finishCall();
  }

  _emitAct(seat, action, amount) {
    const h = this._h;
    const p = h.ps[seat];
    const rec = this._seats[seat];
    this._emit({ t: 'act', seat, action, amount, to: p.bet, stack: rec.stack, allIn: p.allIn });
    h.actions.push({ seat, street: h.street, action, amount, to: p.bet });
  }

  // -------------------------------------------------------------------------
  // Flow
  // -------------------------------------------------------------------------

  _liveSeats() {
    const out = [];
    const ps = this._h.ps;
    for (let s = 0; s < this._n; s++) if (ps[s] && !ps[s].folded) out.push(s);
    return out;
  }

  _canActCount() {
    let c = 0;
    for (const p of this._h.ps) if (p && !p.folded && !p.allIn) c++;
    return c;
  }

  _needsAction(seat, canAct) {
    const h = this._h;
    const p = h.ps[seat];
    if (!p || p.folded || p.allIn) return false;
    // nobody left to bet against: only a call decision against a bigger all-in remains
    if (canAct <= 1) return p.bet < this._callTarget(seat).target;
    return !p.acted || p.bet < h.currentBet;
  }

  _nextToAct(from) {
    const canAct = this._canActCount();
    for (let i = 1; i <= this._n; i++) {
      const s = (from + i) % this._n;
      if (this._needsAction(s, canAct)) return s;
    }
    return null;
  }

  _continue(from) {
    const h = this._h;
    if (this._liveSeats().length === 1) { this._finishUncontested(); return; }
    const next = this._nextToAct(from);
    if (next !== null) {
      h.toAct = next;
      this._emit({ t: 'turn', seat: next, legal: this._legalFor(next) });
      return;
    }
    this._endRound();
  }

  _endRound() {
    const h = this._h;
    this._returnUncalled();
    this._collect();
    if (h.street === 'river') { this._showdown(); return; }
    if (this._canActCount() <= 1) { this._runout(); return; }
    this._nextStreet();
    this._continue(h.button);
  }

  _returnUncalled() {
    const h = this._h;
    let max = 0, maxSeat = null, second = 0;
    for (let s = 0; s < this._n; s++) {
      const p = h.ps[s];
      if (!p) continue;
      if (p.bet > max) { second = max; max = p.bet; maxSeat = s; }
      else if (p.bet > second) second = p.bet;
    }
    if (maxSeat !== null && max > second) {
      const excess = max - second;
      const p = h.ps[maxSeat];
      p.bet -= excess;
      p.totalIn -= excess;
      p.potIn -= excess;
      this._seats[maxSeat].stack += excess;
      if (p.allIn && this._seats[maxSeat].stack > 0) p.allIn = false;
      this._emit({ t: 'return', seat: maxSeat, amount: excess });
    }
  }

  _collect() {
    const h = this._h;
    for (const p of h.ps) if (p) p.bet = 0;
    h.pots = this._computePots();
    this._emit({ t: 'collect', pots: h.pots.map((p) => ({ amount: p.amount, eligible: p.eligible.slice() })) });
  }

  /** Pots from chips already swept (excludes current street bets), incl. BB-ante dead money. */
  _computePots() {
    const h = this._h;
    const contribs = [];
    for (let s = 0; s < this._n; s++) {
      const p = h.ps[s];
      if (p) contribs.push({ seat: s, amount: p.potIn - p.bet, folded: p.folded });
    }
    let pots = buildPots(contribs);
    if (h.dead > 0) {
      if (pots.length === 0) pots = [{ amount: h.dead, eligible: this._liveSeats() }];
      else pots[0] = { amount: pots[0].amount + h.dead, eligible: pots[0].eligible };
    }
    return pots;
  }

  _nextStreet() {
    const h = this._h;
    h.street = STREETS[STREETS.indexOf(h.street) + 1];
    for (const p of h.ps) {
      if (p) { p.acted = false; p.actedAt = null; }
    }
    h.currentBet = 0;
    h.lfrs = h.level.bb;
    h.lastAggressor = null;
    this._dealBoard(h.street);
  }

  _dealBoard(street) {
    const h = this._h;
    h.burns.push(h.deck[h.deckPos++]);
    this._emit({ t: 'burn' });
    const count = street === 'flop' ? 3 : 1;
    const cards = h.deck.slice(h.deckPos, h.deckPos + count);
    h.deckPos += count;
    h.board.push(...cards);
    this._emit({ t: 'board', street, cards: cards.slice(), board: h.board.slice() });
  }

  /** Live seats in showdown order. */
  _showOrder() {
    const h = this._h;
    const live = this._liveSeats();
    let start;
    if (h.lastAggressor !== null && live.includes(h.lastAggressor)) start = h.lastAggressor;
    else {
      for (let i = 1; i <= this._n; i++) {
        const s = (h.button + i) % this._n;
        if (live.includes(s)) { start = s; break; }
      }
    }
    const order = [];
    for (let i = 0; i < this._n; i++) {
      const s = (start + i) % this._n;
      if (live.includes(s)) order.push(s);
    }
    return order;
  }

  _handInfo(seat) {
    const h = this._h;
    if (h.board.length < 3) return null;
    const p = h.ps[seat];
    if (!p.hand || p.hand.boardLen !== h.board.length) {
      const e = evaluate(p.cards.concat(h.board));
      p.hand = { boardLen: h.board.length, score: e.score, name: e.name, description: e.description, best5: e.best5 };
    }
    return { name: p.hand.name, description: p.hand.description, best5: p.hand.best5.slice() };
  }

  _runout() {
    const h = this._h;
    for (const s of this._showOrder()) {
      const p = h.ps[s];
      p.revealed = true;
      this._emit({ t: 'reveal', seat: s, cards: p.cards.slice(), hand: this._handInfo(s), reason: 'allin' });
    }
    while (h.street !== 'river') {
      h.street = STREETS[STREETS.indexOf(h.street) + 1];
      this._dealBoard(h.street);
    }
    this._showdown();
  }

  _showdown() {
    const h = this._h;
    h.street = 'showdown';
    h.showdown = true;
    const pots = this._computePots();
    for (const s of this._liveSeats()) this._handInfo(s); // fills p.hand.score
    const score = (s) => h.ps[s].hand.score;
    // TDA Rule 16 (Face Up for All-Ins): once a player is all-in and all betting is over,
    // every live hand is tabled, so nobody may muck - also when the all-in came on the river
    // or a side pot was checked down to the river.
    const allInShowdown = this._liveSeats().some((s) => h.ps[s].allIn);
    const shown = [];
    for (const s of this._showOrder()) {
      const p = h.ps[s];
      if (p.revealed) { shown.push(s); continue; }
      if (this.muckLosers && !allInShowdown && shown.length > 0) {
        const beatenEverywhere = pots
          .filter((pot) => pot.eligible.includes(s))
          .every((pot) => shown.some((o) => pot.eligible.includes(o) && score(o) > score(s)));
        if (beatenEverywhere) {
          p.mucked = true;
          this._emit({ t: 'muck', seat: s });
          continue;
        }
      }
      p.revealed = true;
      shown.push(s);
      this._emit({ t: 'reveal', seat: s, cards: p.cards.slice(), hand: this._handInfo(s), reason: 'showdown' });
    }
    for (let i = pots.length - 1; i >= 0; i--) {
      const pot = pots[i];
      const contenders = pot.eligible;
      let winners, hand = null;
      if (contenders.length === 1) {
        winners = contenders.slice();
      } else {
        let best = -1;
        for (const s of contenders) best = Math.max(best, score(s));
        winners = contenders.filter((s) => score(s) === best);
        hand = this._handInfo(winners[0]);
      }
      this._award(i, pot.amount, winners, hand);
    }
    this._finishHand();
  }

  _finishUncontested() {
    const h = this._h;
    this._returnUncalled();
    this._collect();
    const winner = this._liveSeats()[0];
    const pots = h.pots;
    for (let i = pots.length - 1; i >= 0; i--) this._award(i, pots[i].amount, [winner], null);
    this._finishHand();
  }

  _award(potIndex, amount, winners, hand) {
    const h = this._h;
    // Ties split down to the smallest chip in play (TDA), so stacks stay whole chips: 1,500 two ways at
    // 100/200 is 800 + 700, not 750 + 750. Only for pots that are whole chips of a ladder level's unit (every
    // pot once all bets are on the chip grid); off-ladder (test) blinds and odd pots keep the 1-chip split.
    let unit = winners.length > 1 ? chipUnitFor(h.level, { ladderOnly: true }) : 1;
    if (amount % unit !== 0) unit = 1;
    const shares = splitPot(amount, winners, h.button, this._n, unit);
    for (const sh of shares) this._seats[sh.seat].stack += sh.amount;
    this._emit({ t: 'award', potIndex, amount, winners: shares, hand });
  }

  _finishHand() {
    const h = this._h;
    h.inProgress = false;
    h.toAct = null;
    h.pots = [];
    const busted = [];
    for (let s = 0; s < this._n; s++) {
      const p = h.ps[s];
      const rec = this._seats[s];
      if (p && rec && p.id === rec.id && rec.stack === 0) busted.push({ seat: s, id: rec.id, name: rec.name, start: p.startStack });
    }
    busted.sort((a, b) => a.start - b.start || a.seat - b.seat);
    const stacks = {};
    this._seats.forEach((rec, s) => { if (rec) stacks[s] = rec.stack; });
    this._emit({ t: 'handEnd', stacks, busted: busted.map(({ seat, id, name }) => ({ seat, id, name })) });
  }

  _emit(ev) {
    this._h.log.push(ev);
    if (this._out) this._out.push(ev);
  }

  _finishCall() {
    const out = this._out;
    this._out = null;
    return out;
  }

  _checkSeat(seat) {
    if (!Number.isInteger(seat) || seat < 0 || seat >= this._n) throw new Error(`Bad seat ${seat}`);
  }

  // -------------------------------------------------------------------------
  // Views
  // -------------------------------------------------------------------------

  /** Redacted snapshot: hole cards only for the viewer and for hands tabled at showdown/all-in. */
  getState(viewerSeat = null) {
    const h = this._h;
    const seats = this._seats.map((rec, s) => {
      if (!rec) return null;
      const p = h && h.ps[s] && h.ps[s].id === rec.id ? h.ps[s] : null;
      const visible = !!(p && p.cards && (s === viewerSeat || p.revealed));
      return {
        seat: s, id: rec.id, name: rec.name, kind: rec.kind, profile: rec.profile, avatar: rec.avatar,
        stack: rec.stack,
        bet: p ? p.bet : 0,
        totalIn: p ? p.totalIn : 0,
        folded: p ? p.folded : false,
        allIn: p ? p.allIn : false,
        inHand: p ? p.inHand : false,
        hasCards: !!(p && p.cards && !p.folded && !p.mucked),
        cards: visible ? p.cards.slice() : null,
      };
    });
    return {
      seatCount: this._n,
      handNo: this._handNo,
      button: this.button,
      sbSeat: h ? h.sbSeat : null,
      bbSeat: h ? h.bbSeat : null,
      street: h ? h.street : 'idle',
      board: h ? h.board.slice() : [],
      pots: h && h.inProgress ? this._computePots().map((p) => ({ amount: p.amount, eligible: p.eligible.slice() })) : [],
      toAct: this.toAct,
      level: h ? { ...h.level } : { sb: 0, bb: 0, ante: 0 },
      seats,
    };
  }

  /** Everything a bot needs to decide (its own hole cards only). */
  getBotView(seat) {
    this._checkSeat(seat);
    const h = this._h;
    const rec = this._seats[seat];
    const p = h && rec && h.ps[seat] && h.ps[seat].id === rec.id ? h.ps[seat] : null;
    const legal = this.getLegalActions(seat);
    const calc = p && h.inProgress && !p.folded ? this._legalFor(seat) : null;
    const players = [];
    this._seats.forEach((r, s) => {
      if (!r) return;
      const q = h && h.ps[s] && h.ps[s].id === r.id ? h.ps[s] : null;
      players.push({
        seat: s, stack: r.stack, bet: q ? q.bet : 0, totalIn: q ? q.totalIn : 0,
        folded: q ? q.folded : false, allIn: q ? q.allIn : false, inHand: q ? q.inHand : false,
        name: r.name, profile: r.profile,
      });
    });
    return {
      seat,
      holeCards: p && p.cards ? p.cards.slice() : null,
      board: h ? h.board.slice() : [],
      street: h ? h.street : 'idle',
      button: this.button,
      seatCount: this._n,
      sbSeat: h ? h.sbSeat : null,
      bbSeat: h ? h.bbSeat : null,
      bigBlind: h ? h.level.bb : 0,
      smallBlind: h ? h.level.sb : 0,
      ante: h ? h.level.ante : 0,
      anteType: h ? h.anteType : null,
      pot: h ? this._potTotal() : 0,
      toCall: calc ? calc.callAmount : 0,
      minRaiseTo: calc ? calc.minRaiseTo : 0,
      maxRaiseTo: calc ? calc.maxRaiseTo : 0,
      currentBet: h ? h.currentBet : 0,
      myBet: p ? p.bet : 0,
      stack: rec ? rec.stack : 0,
      players,
      actions: h ? h.actions.map((a) => ({ ...a })) : [],
      legal,
    };
  }

  /**
   * Structured record of the current or last hand (unredacted: includes every hole card).
   * Feed it to history.formatHandHistory(hh, { viewerSeat }) for a text log.
   */
  handHistory() {
    const h = this._h;
    if (!h) return null;
    const holeCards = {};
    h.ps.forEach((p, s) => { if (p && p.cards) holeCards[s] = p.cards.slice(); });
    return JSON.parse(JSON.stringify({
      v: 1,
      handNo: h.handNo,
      seatCount: this._n,
      level: h.level,
      anteType: h.anteType,
      button: h.button,
      sbSeat: h.sbSeat,
      bbSeat: h.bbSeat,
      players: h.startPlayers,
      holeCards,
      board: h.board,
      events: h.log,
      complete: !h.inProgress,
    }));
  }

  // -------------------------------------------------------------------------
  // Serialisation between hands (change 0011, QA-05: resume a single-player tournament after a reload or
  // an iOS tab eviction). Additive: nothing above depends on it.
  // -------------------------------------------------------------------------

  /**
   * JSON-serialisable state between hands: the seats (stacks, profiles, avatars), the dead-button history
   * (last hand's button / SB position / BB), the hand counter and the shuffling RNG's state. A table with a
   * hand in progress is marked inProgress: true and cannot be restored (save between hands only).
   * `lastHand` keeps the last hand's button/blind seats for display (getState() shows no button before the
   * first hand of a restored table).
   */
  toJSON() {
    const h = this._h;
    return {
      v: 1,
      seatCount: this._n,
      muckLosers: this.muckLosers,
      handNo: this._handNo,
      inProgress: !!(h && h.inProgress),
      prev: this._prev ? { ...this._prev } : null,
      nextButton: this._nextButton,
      lastHand: h ? { button: h.button, sbSeat: h.sbSeat, bbSeat: h.bbSeat } : null,
      seats: this._seats.map((p) => (p ? {
        id: p.id, name: p.name, stack: p.stack, kind: p.kind, profile: p.profile,
        avatar: p.avatar ? JSON.parse(JSON.stringify(p.avatar)) : null, seat: p.seat,
      } : null)),
      rng: tableRngState(this._rng),
    };
  }

  /**
   * Rebuild a table from toJSON() data. The next startHand() continues the dead-button rotation and the
   * shuffle sequence exactly where the saved table left off.
   * @param {object} data  toJSON() output
   * @param {{ rng?: object }} [opts]  the RNG to use (default: restored from data.rng)
   */
  static fromJSON(data, { rng } = {}) {
    if (!data || data.v !== 1) throw new Error('HoldemTable.fromJSON: unsupported data');
    if (data.inProgress) throw new Error('HoldemTable.fromJSON: cannot restore a hand in progress');
    const t = new HoldemTable({ seatCount: data.seatCount, rng: rng || tableRngRestore(data.rng), muckLosers: !!data.muckLosers });
    (data.seats || []).forEach((p, s) => {
      if (!p) return;
      t.seatPlayer(s, { ...p, avatar: p.avatar ? JSON.parse(JSON.stringify(p.avatar)) : null });
    });
    t._handNo = Number.isInteger(data.handNo) && data.handNo >= 0 ? data.handNo : 0;
    const pv = data.prev;
    t._prev = pv && Number.isInteger(pv.button) && Number.isInteger(pv.bb)
      ? { button: pv.button, sbPos: pv.sbPos, bb: pv.bb, bbId: pv.bbId ?? null } : null;
    t._nextButton = Number.isInteger(data.nextButton) ? data.nextButton : null;
    return t;
  }
}

/** { seed, state } of an engine RNG (createRng: getState/setState), or null. Used by toJSON. */
function tableRngState(rng) {
  return rng && typeof rng.getState === 'function' ? { seed: rng.seed, state: rng.getState() } : null;
}

/** The RNG saved by tableRngState (same seed, same position in the stream). */
function tableRngRestore(s) {
  if (!s || s.seed === undefined || s.seed === null) return createRng();
  const r = createRng(s.seed);
  if (Array.isArray(s.state)) r.setState(s.state);
  return r;
}
