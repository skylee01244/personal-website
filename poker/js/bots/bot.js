// createBot: the Bot object the controller drives.
//
//   const bot = createBot('pro', rng.fork('bot-3'), { difficulty: 'normal' });
//   bot.decide(view)        -> { type, amount? }  always legal for view.legal
//   bot.thinkTimeMs(view)   -> realistic delay hint (ms, before animation-speed scaling)
//   bot.observe(event)      -> optional: feed engine events for exact opponent stats
//
// decide() pipeline: buildContext -> preflop/postflop strategy -> rare mistakes (by
// difficulty) -> no-fold locks (AA/KK preflop, the nuts / nut flush on the river) ->
// sanitize() against view.legal. Any internal error falls back to a safe legal action
// (check, else fold) unless opts.strict is set (tests).

import { createRng } from '../engine/rng.js';
import { resolveProfile } from './profiles.js';
import { buildContext } from './context.js';
import { preflopDecide } from './preflop.js';
import { postflopDecide } from './postflop.js';
import { OpponentModel } from './opponents.js';
import { classId, classOfCards, inTopProb } from './ranges.js';
import { clamp } from './util.js';
import { chipUnitFor, snapRaiseTo, roundToChip } from '../config/structures.js';

const AA = classId(12, 12, false), KK = classId(11, 11, false);

/** Smallest chip in play for a BotView (see config/structures.js chipUnitFor). */
export function viewChipUnit(view) {
  if (!view) return 1;
  const bb = view.bigBlind || (view.legal && view.legal.bigBlind) || 0;
  return chipUnitFor({ sb: view.smallBlind || 0, bb, ante: view.ante || 0 });
}

/**
 * Coerce any action into a legal one for `legal` (the final safety net). With `unit` (the smallest chip
 * in play) a bet/raise is also snapped to the chip grid: a multiple of `unit`, at least minRaiseTo, or the
 * all-in (QA-02: live bets are whole chips; only all-ins can be odd amounts).
 */
export function sanitize(a, legal, unit = 0) {
  if (!legal) return { type: 'fold' };
  const canAgg = legal.canBet || legal.canRaise;
  const t = a && a.type;
  if (t === 'fold' || t === 'check') return legal.canCheck ? { type: 'check' } : { type: 'fold' };
  if (t === 'call') return legal.canCall ? { type: 'call' } : { type: 'check' };
  if (t === 'allin') {
    if (canAgg) return { type: 'allin' };
    return legal.canCall ? { type: 'call' } : { type: 'check' };
  }
  if (t === 'bet' || t === 'raise') {
    if (!canAgg) return legal.canCall ? { type: 'call' } : { type: 'check' };
    let amt = Math.round(Number(a.amount));
    if (!Number.isFinite(amt)) amt = legal.minRaiseTo;
    amt = clamp(amt, legal.minRaiseTo, legal.maxRaiseTo);
    if (unit > 1) amt = snapRaiseTo(amt, legal, unit);
    if (amt >= legal.maxRaiseTo) return { type: 'allin' };
    if (amt <= legal.currentBet) return legal.canCall ? { type: 'call' } : { type: 'check' };
    return { type: legal.currentBet > 0 ? 'raise' : 'bet', amount: amt };
  }
  return legal.canCheck ? { type: 'check' } : { type: 'fold' };
}

/** Is `action` legal for `legal`? (mirrors HoldemTable.applyAction validation) */
export function isLegalAction(a, legal) {
  if (!a || !legal) return false;
  switch (a.type) {
    case 'fold': return true;
    case 'check': return legal.canCheck;
    case 'call': return legal.canCall;
    // The engine only accepts 'allin' without raise rights when it is really an all-in call
    // (the stack does not exceed the bet); after an incomplete all-in that did not reopen the
    // betting, or when nobody can respond, an 'allin' with chips behind throws.
    case 'allin': return legal.canBet || legal.canRaise || (legal.canCall && legal.maxRaiseTo <= legal.currentBet);
    case 'bet':
    case 'raise':
      if (!(legal.canBet || legal.canRaise)) return false;
      if (!Number.isInteger(a.amount)) return false;
      if (a.amount <= legal.currentBet || a.amount > legal.maxRaiseTo) return false;
      return a.amount >= legal.minRaiseTo || a.amount === legal.maxRaiseTo;
    default: return false;
  }
}

function applyMistake(d, ctx, B) {
  const p = B.p;
  if (!(p.mistake > 0) || !B.rng.chance(p.mistake)) return d;
  if (d.lockNoFold) return d;
  const preflopPremium = ctx.street === 'preflop' && (ctx.cls === AA || ctx.cls === KK);
  if (ctx.street === 'preflop' && ctx.effBB <= 12) {
    // short-stack mistakes stay push/fold: a loose shove or a tight fold, never a limp/min-raise
    if (d.type === 'fold' && ctx.canRaise) return { ...d, type: 'allin', why: `${d.why} [mistake: loose shove]`, mistake: true };
    if (d.type === 'allin' && !preflopPremium && ctx.toCall < ctx.stack * 0.5) return { ...d, type: 'fold', why: `${d.why} [mistake: tight fold]`, mistake: true };
    return d;
  }
  switch (d.type) {
    case 'fold':
      if (ctx.toCall > 0 && ctx.toCall <= ctx.stack * 0.3) return { ...d, type: 'call', why: `${d.why} [mistake: loose call]`, mistake: true };
      return d;
    case 'call':
      if (preflopPremium) return d;
      if (B.rng.chance(0.5) && ctx.toCall <= ctx.pot * 0.6) return { ...d, type: 'fold', why: `${d.why} [mistake: weak fold]`, mistake: true };
      if (ctx.canRaise) return { type: 'raise', amount: snapRaiseTo(ctx.minRaiseTo, ctx, ctx.chipUnit, 'up'), why: `${d.why} [mistake: odd min-raise]`, mistake: true };
      return d;
    case 'check':
      if (ctx.canRaise && ctx.street !== 'preflop') {
        const stab = roundToChip(ctx.pot * (0.3 + 0.5 * B.rng.next()), ctx.chipUnit);
        return { type: 'bet', amount: snapRaiseTo(Math.max(ctx.minRaiseTo, stab), ctx, ctx.chipUnit), why: '[mistake: random stab]', mistake: true };
      }
      return d;
    case 'bet':
    case 'raise':
      // a badly judged size is still a size you can make with chips
      return { ...d, amount: snapRaiseTo(d.amount * (0.6 + B.rng.next()), ctx, ctx.chipUnit), why: `${d.why} [mistake: odd sizing]`, mistake: true };
    default:
      return d;
  }
}

function newHandKey(view) {
  return `${view.button}|${view.bbSeat}|${view.sbSeat}|${(view.holeCards || []).join('')}`;
}

/**
 * Full decision with explanation (no sanitizing): { type, amount?, why, equity?, ... }.
 * Exposed for the coach and for debugging.
 */
export function decideDetailed(view, B) {
  B.opp.observeView(view);
  const key = newHandKey(view);
  if (B.handKey !== key) { B.handKey = key; B.handCache = new Map(); }
  const ctx = buildContext(view);
  let d = ctx.street === 'preflop' ? preflopDecide(ctx, B) : postflopDecide(ctx, B);
  if (!B.noMistakes) d = applyMistake(d, ctx, B);
  if (d.type === 'fold' && (d.lockNoFold || (ctx.street === 'preflop' && (ctx.cls === AA || ctx.cls === KK)))) {
    d = { ...d, type: ctx.toCall > 0 ? 'call' : 'check' };
  }
  d.ctx = ctx;
  return d;
}

/**
 * @param {string} profile 'tag'|'lag'|'nit'|'station'|'maniac'|'pro' (unknown -> 'tag')
 * @param {object} [rng] engine rng (createRng); unseeded if omitted
 * @param {{ difficulty?: 'easy'|'normal'|'hard', strict?: boolean, params?: object }} [opts]
 *        params: per-bot overrides of the resolved profile parameters (tuning / A-B tests)
 */
export function createBot(profile = 'tag', rng, opts = {}) {
  const difficulty = (opts && opts.difficulty) || 'normal';
  const p = { ...resolveProfile(profile, difficulty), ...((opts && opts.params) || {}) };
  const r = rng || createRng();
  const thinkRng = typeof r.fork === 'function' ? r.fork('think') : r;
  const B = { p, rng: r, mcRng: r, opp: new OpponentModel(), handKey: null, handCache: new Map(), noMistakes: false };
  const strict = !!(opts && opts.strict);

  function safe(view) {
    const legal = view && view.legal;
    if (!legal) return { type: view && view.toCall > 0 ? 'fold' : 'check' };
    return legal.canCheck ? { type: 'check' } : { type: 'fold' };
  }

  return {
    profile: p.id,
    difficulty: p.difficulty,
    label: p.label,
    params: p,
    opponents: B.opp,

    decide(view) {
      if (!view || !view.legal) return safe(view);
      try {
        const d = decideDetailed(view, B);
        this.lastDecision = { type: d.type, amount: d.amount, why: d.why, equity: d.equity };
        return sanitize(d, view.legal, d.ctx ? d.ctx.chipUnit : viewChipUnit(view));
      } catch (err) {
        if (strict) throw err;
        return safe(view);
      }
    },

    /** Explained decision (same logic, not sanitized; consumes rng like decide). */
    explain(view) {
      const d = decideDetailed(view, B);
      const { ctx, ...rest } = d;
      return { ...rest, action: sanitize(d, view.legal, ctx ? ctx.chipUnit : viewChipUnit(view)) };
    },

    thinkTimeMs(view) {
      try {
        return thinkTime(view, p, thinkRng);
      } catch {
        return 1000;
      }
    },

    observe(event) {
      B.opp.observe(event);
    },
  };
}

/**
 * Human-ish delay: quick preflop folds 0.4-1.2 s, routine actions ~0.8-2.5 s, big decisions
 * (all-in calls, big river bets) 2-5 s, and an occasional tank up to ~8 s.
 */
export function thinkTime(view, p, rng) {
  const legal = view && view.legal;
  if (!legal) return 800;
  const span = (lo, hi) => lo + (hi - lo) * Math.pow(rng.next(), 1.4);
  const stack = legal.stack;
  const toCall = legal.callAmount;
  const pot = Math.max(1, legal.pot);
  let ms;
  let big = false;
  if (view.street === 'preflop') {
    let weak = false;
    if (view.holeCards && view.holeCards.length === 2) weak = inTopProb(classOfCards(view.holeCards), 0.45) < 0.5;
    if (toCall > 0 && toCall >= 0.35 * stack) { ms = span(1800, 5000); big = true; }
    else if (weak && toCall > 0) ms = span(400, 1200);
    else if (toCall === 0 && !legal.canBet && !legal.canRaise) ms = span(400, 900);
    else if (weak) ms = span(500, 1300);
    else ms = span(900, 2600);
  } else {
    const ratio = toCall / pot;
    if (toCall === 0) ms = span(700, 2200);
    else if ((view.street === 'river' && ratio >= 0.45) || toCall >= 0.4 * stack) { ms = span(2000, 5000); big = true; }
    else ms = span(1000, 3000);
  }
  if (rng.chance((p.tankProb || 0.03) * (big ? 4 : 1))) ms = span(5000, 8000);
  return Math.round(ms);
}
