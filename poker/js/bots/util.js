// Small shared helpers: chip rounding, action builders, hand realization.

import { CLASS_INFO } from './ranges.js';
import { chipUnitFor, snapRaiseTo, roundToChip } from '../config/structures.js';

export function clamp(x, a, b) {
  return x < a ? a : x > b ? b : x;
}

/**
 * Smallest chip in play (every live bet is a multiple of it). Takes a level-like object
 * ({ sb, bb, ante } or a BotView's { smallBlind, bigBlind, ante }) or a big blind number; see
 * config/structures.js chipUnitFor (single source of truth, follows the colour-up schedule:
 * 100 at L1-12, 500 at L13-16, 1,000 at L17-20, 5,000 at L21-28 ...).
 */
export function chipUnit(levelOrBB) {
  return chipUnitFor(levelOrBB);
}

/** Round to the chip unit (never below one chip). `unit` may be a unit or omitted (then the bb's unit). */
export function roundChips(x, bb, unit = chipUnitFor(bb)) {
  return Math.max(unit, roundToChip(x, unit));
}

export function pct(x) {
  return `${Math.round(x * 100)}%`;
}

export function bbs(chips, bb) {
  const v = chips / bb;
  return v >= 10 ? `${Math.round(v)} BB` : `${(Math.round(v * 10) / 10)} BB`;
}

/**
 * Raise/bet to `to` chips: snapped to the chip grid (a multiple of the smallest chip in play, at least
 * minRaiseTo), all-in near the max. Only an all-in can be an odd amount (QA-02).
 */
export function raiseAction(ctx, to, why) {
  if (!ctx.canRaise) return ctx.toCall > 0 ? { type: 'call', why } : { type: 'check', why };
  if (to >= ctx.maxRaiseTo * 0.9) return { type: 'allin', why };
  const amt = snapRaiseTo(to, ctx, ctx.chipUnit || chipUnitFor(ctx.bb));
  if (amt >= ctx.maxRaiseTo * 0.9) return { type: 'allin', why };
  return { type: ctx.currentBet > 0 ? 'raise' : 'bet', amount: amt, why };
}

export function allinAction(ctx, why) {
  if (ctx.canRaise) return { type: 'allin', why };
  return ctx.toCall > 0 ? { type: 'call', why } : { type: 'check', why };
}

export function callAction(ctx, why) {
  return ctx.toCall > 0 ? { type: 'call', why } : { type: 'check', why };
}

export function foldAction(ctx, why) {
  return ctx.canCheck ? { type: 'check', why } : { type: 'fold', why };
}

/**
 * Equity realization factor of a preflop class (how much of its raw all-in equity it keeps
 * when the hand is played out): position, suitedness, connectedness, pairs (set value when
 * deep) and dominated offsuit junk. 72o out of position ~0.55, suited connectors in
 * position ~1.05.
 */
export function realization(cls, ip, nOpp = 1, effBB = 50) {
  const { hi, lo, pair, suited } = CLASS_INFO[cls];
  let r = ip ? 0.94 : 0.8;
  if (pair) r += 0.06 + (effBB > 40 ? 0.04 : 0);
  else {
    if (suited) r += 0.06;
    const gap = hi - lo - 1;
    if (gap === 0) r += 0.04; else if (gap === 1) r += 0.02; else if (gap >= 4) r -= 0.06;
    if (!suited && hi < 9 && lo < 5) r -= 0.1;
    if (!suited && hi < 10 && lo < 7) r -= 0.05;
    if (!suited && hi === 12 && lo < 7) r -= 0.05;
  }
  if (nOpp >= 2) r -= 0.05 * (nOpp - 1) * (pair || suited ? 0.4 : 1);
  return clamp(r, 0.45, 1.12);
}
