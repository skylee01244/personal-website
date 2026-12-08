// Action sanitiser: every action from every seat driver (hero UI, bots, remote players) passes
// through sanitizeAction(action, legal) before HoldemTable#applyAction. The engine is strict on
// purpose (an illegal action throws), so the controller turns anything odd into the closest legal
// action instead of crashing the game loop.
//
// Rules (agreed with the orchestrator, see change/0006-integration.md):
//   - 'fold' is always legal and passes through.
//   - 'check' when checking is not allowed: 'call' if callAmount is 0 (never happens with the current
//     engine), otherwise 'fold'.
//   - 'call' when there is nothing to call: 'check'.
//   - 'allin' when raising is not allowed (betting not reopened, or nobody can respond):
//     'call' if there is something to call, otherwise 'check'.
//   - 'bet' / 'raise' when raising is not allowed: same as 'allin' ('call' or 'check').
//     Otherwise the amount is rounded to an integer and clamped to [minRaiseTo, maxRaiseTo];
//     an amount equal to maxRaiseTo becomes { type: 'allin' }. The type follows the situation
//     ('bet' when nothing is bet yet, else 'raise'); the engine accepts both anyway.
//   - Anything unknown or malformed (null, missing type, NaN amount on a raise...): 'check' if
//     possible, otherwise 'fold'.
//   - Chip unit (QA-02, changes 0010/0011): with opts.unit > 1 (the smallest chip in play:
//     config/structures.js chipUnitFor(level)), a bet/raise is snapped to whole chips with
//     snapRaiseTo(raw, legal, unit, 'nearest'): the nearest multiple, the next one up when that is below the
//     min-raise; a result that reaches maxRaiseTo is an all-in. The controller passes the unit for bots and
//     remote players (a backstop: live tables only take whole chips); the hero's sizes come from the bet sheet.
// Whenever the result differs from the input, a console.warn names the seat and both actions. Snapping to
// whole chips alone is not reported (a snap from 440 to 400 is expected, not an error).

import { snapRaiseTo } from '../config/structures.js';

const TYPES = new Set(['fold', 'check', 'call', 'bet', 'raise', 'allin']);

/** The action to take when a seat cannot or does not decide: check if free, otherwise fold. */
export function safeFallback(legal) {
  return legal && legal.canCheck ? { type: 'check' } : { type: 'fold' };
}

function canAggress(legal) {
  return !!(legal && (legal.canBet || legal.canRaise));
}

function passive(legal) {
  if (legal.canCall) return { type: 'call' };
  if (legal.canCheck) return { type: 'check' };
  return { type: 'fold' };
}

/**
 * Pure: returns a contract Action that HoldemTable#applyAction accepts for this LegalActions.
 * Does not log (see sanitizeAction).
 */
export function legalizeAction(action, legal, { unit = 1 } = {}) {
  if (!legal) return { type: 'fold' };
  const type = action && typeof action === 'object' ? action.type : undefined;
  if (!TYPES.has(type)) return safeFallback(legal);
  switch (type) {
    case 'fold':
      return { type: 'fold' };
    case 'check':
      if (legal.canCheck) return { type: 'check' };
      if (!legal.callAmount) return legal.canCall ? { type: 'call' } : safeFallback(legal);
      return { type: 'fold' };
    case 'call':
      if (legal.canCall) return { type: 'call' };
      return legal.canCheck ? { type: 'check' } : { type: 'fold' };
    case 'allin':
      if (canAggress(legal)) return { type: 'allin' };
      return passive(legal);
    default: { // bet | raise
      if (!canAggress(legal)) return passive(legal);
      const raw = Number(action.amount);
      if (!Number.isFinite(raw)) return safeFallback(legal);
      const max = legal.maxRaiseTo;
      const min = Math.min(legal.minRaiseTo, max);
      let to = Math.max(min, Math.min(max, Math.round(raw)));
      if (to >= max) return { type: 'allin' };
      if (unit > 1) {
        to = snapRaiseTo(to, legal, unit, 'nearest');
        if (to >= max) return { type: 'allin' };
      }
      return { type: legal.canBet ? 'bet' : 'raise', amount: to };
    }
  }
}

function same(a, b) {
  if (!a || !b || a.type !== b.type) return false;
  if (b.type === 'bet' || b.type === 'raise') {
    // bet and raise are synonyms for the engine; only the amount matters
    return a.amount === b.amount;
  }
  return true;
}

function sameIgnoringBetName(a, b) {
  if (!a || !b) return false;
  const agg = (t) => t === 'bet' || t === 'raise';
  if (agg(a.type) && agg(b.type)) return a.amount === b.amount;
  return same(a, b);
}

/**
 * legalizeAction + a console.warn when the action had to change (other than rounding to the chip unit).
 * @param {object} action  what the seat driver returned
 * @param {object} legal   the LegalActions of the turn
 * @param {{ seat?: number, who?: string, warn?: (msg: string) => void, unit?: number }} [opts]
 *   unit: the chip unit to round bet/raise sizes to (1 = no rounding)
 */
export function sanitizeAction(action, legal, { seat, who, warn, unit = 1 } = {}) {
  const out = legalizeAction(action, legal, { unit });
  const unrounded = unit > 1 ? legalizeAction(action, legal) : out;
  if (!sameIgnoringBetName(action, unrounded)) {
    const label = who || (seat != null ? `seat ${seat}` : 'a seat');
    const msg = `[poker] sanitised ${label}'s action ${safeJson(action)} -> ${safeJson(out)}`;
    (warn || ((m) => console.warn(m)))(msg);
  }
  return out;
}

function safeJson(v) {
  try { return JSON.stringify(v); } catch { return String(v); }
}
