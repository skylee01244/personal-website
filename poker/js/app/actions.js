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
// Whenever the result differs from the input, a console.warn names the seat and both actions.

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
export function legalizeAction(action, legal) {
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
      const to = Math.max(min, Math.min(max, Math.round(raw)));
      if (to >= max) return { type: 'allin' };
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
 * legalizeAction + a console.warn when the action had to change.
 * @param {object} action  what the seat driver returned
 * @param {object} legal   the LegalActions of the turn
 * @param {{ seat?: number, who?: string, warn?: (msg: string) => void }} [opts]
 */
export function sanitizeAction(action, legal, { seat, who, warn } = {}) {
  const out = legalizeAction(action, legal);
  if (!sameIgnoringBetName(action, out)) {
    const label = who || (seat != null ? `seat ${seat}` : 'a seat');
    const msg = `[poker] sanitised ${label}'s action ${safeJson(action)} -> ${safeJson(out)}`;
    (warn || ((m) => console.warn(m)))(msg);
  }
  return out;
}

function safeJson(v) {
  try { return JSON.stringify(v); } catch { return String(v); }
}
