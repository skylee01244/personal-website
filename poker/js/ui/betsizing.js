// Bet-sizing maths for the action bar. Pure (no DOM), unit-tested in tests/ui/betsizing.test.js.
//
// LegalActions (docs/ARCHITECTURE.md):
//   { seat, canFold, canCheck, canCall, callAmount /*chips to add*/, canBet, canRaise,
//     minRaiseTo, maxRaiseTo /*= stack + current street bet (all-in)*/, currentBet, myBet, stack,
//     pot /*all pots + all street bets*/, bigBlind }
// Action = { type: 'fold'|'check'|'call'|'bet'|'raise'|'allin', amount? /*raise-TO total for bet/raise*/ }
//
// Chip unit (QA-02, changes 0010/0011): the prompt context carries `unit`, the smallest chip in play
// (js/app/local-view.js computes it with config/structures.js chipUnitFor(level)). With unit > 1 the slider
// steps in units, the +/- steps and the quick sizes are whole units, and the slider's low end is the minimum
// snapped up (sizingLegal). Snapping follows config/structures.js snapRaiseTo exactly (roundToUnit below is
// a mirror, pinned by a test, because js/ui does not import structures.js statically: change 0004). All-in
// is never rounded. Typed amounts are only clamped (an explicit choice). unit = 1 keeps the old behaviour.

/** Largest 1/2/5 x 10^k that is <= x (0 for x <= 0). niceFloor(240) = 200, niceFloor(30) = 20. */
export function niceFloor(x) {
  if (!(x > 0)) return 0;
  const p = Math.pow(10, Math.floor(Math.log10(x) + 1e-9));
  const m = x / p;
  const n = m >= 5 ? 5 : m >= 2 ? 2 : 1;
  return n * p;
}

/**
 * Fine slider increment for a big blind: about a tenth of a BB, rounded down to a 1/2/5 value,
 * and never below 100 once the big blind is 200 or more (tournament chips start at T100).
 * bb 200 -> 100, bb 1,000 -> 100, bb 2,400 -> 200, bb 20,000 -> 2,000, bb 50 -> 5.
 */
export function sizingStep(bigBlind, unit = 1) {
  if (unit > 1) return Math.round(unit); // whole chips: the slider steps one chip of the smallest denomination
  const b = Math.max(1, Math.round(bigBlind || 0));
  return Math.max(1, Math.floor(niceFloor(b / 10)), b >= 200 ? 100 : 1);
}

/** Coarse increment for the +/- buttons and Shift+arrows: about half a big blind. bb 1,000 -> 500. */
export function bigStep(bigBlind, unit = 1) {
  const b = Math.max(1, Math.round(bigBlind || 0));
  return toUnitGrid(Math.max(sizingStep(b), Math.floor(niceFloor(b / 2))), unit);
}

/** A step rounded up to a whole number of chip units (unit <= 1: unchanged). */
export function toUnitGrid(step, unit = 1) {
  if (!(unit > 1)) return step;
  return Math.max(unit, Math.ceil(step / unit) * unit);
}

/**
 * Snap a bet/raise "to" amount to whole chips: the same rule as config/structures.js
 * snapRaiseTo(to, { minRaiseTo: min, maxRaiseTo: max }, unit, mode) (tests/ui/betsizing.test.js pins it):
 * at or above max it is the all-in (max, never rounded); otherwise the nearest ('up' / 'down') multiple of the
 * unit, the next one up when that is below min; a multiple that reaches max is the all-in.
 */
export function roundToUnit(to, min, max, unit = 1, mode = 'nearest') {
  const mn = Math.min(min, max);
  const x = Math.round(Number(to));
  if (!Number.isFinite(x)) return roundToUnit(mn, min, max, unit, 'up');
  if (x >= max) return max;
  const u = Number(unit) > 0 ? Number(unit) : 1;
  const q = x / u;
  let v = (mode === 'down' ? Math.floor(q + 1e-9) : mode === 'up' ? Math.ceil(q - 1e-9) : Math.round(q)) * u;
  if (v < mn) v = Math.ceil(mn / u - 1e-9) * u;
  return v >= max ? max : v;
}

/**
 * The LegalActions the sizing controls work with: the same, except that the minimum is snapped up to whole
 * chips (a min-raise to 4,740 becomes 4,800 when T100 is the smallest chip; when no whole-chip raise fits
 * below the all-in, the minimum is the all-in).
 */
export function sizingLegal(legal, unit = 1) {
  if (!legal || !(unit > 1) || !(legal.minRaiseTo < legal.maxRaiseTo)) return legal;
  const r = roundToUnit(legal.minRaiseTo, legal.minRaiseTo, legal.maxRaiseTo, unit, 'up');
  return r !== legal.minRaiseTo ? { ...legal, minRaiseTo: r } : legal;
}

/** Rounding unit for preflop multiples (2.2x etc.), finer than the slider step so 2.2x stays 2.2x. */
export function fineStep(bigBlind) {
  const b = Math.max(1, Math.round(bigBlind || 0));
  return Math.max(1, Math.floor(niceFloor(b / 20)));
}

export function canAggress(legal) {
  return !!legal && !!(legal.canBet || legal.canRaise) && legal.maxRaiseTo > 0;
}

/** True when the only legal bet/raise is all-in (the stack is smaller than a full min-raise). */
export function isAllInOnly(legal) {
  return canAggress(legal) && legal.minRaiseTo >= legal.maxRaiseTo;
}

/** Clamp a raw "to" amount into [minRaiseTo, maxRaiseTo] without snapping. */
export function clampTo(x, legal) {
  const min = legal.minRaiseTo;
  const max = legal.maxRaiseTo;
  if (min >= max) return max;
  const v = Math.round(x);
  return v >= max ? max : v <= min ? min : v;
}

/**
 * Snap a "to" amount to a multiple of `step`, keeping the exact min and max reachable.
 * (A min-raise like 1,100 is not a multiple of 200; it must stay selectable, and so must all-in.)
 */
export function snapTo(x, legal, step = sizingStep(legal.bigBlind)) {
  const min = legal.minRaiseTo;
  const max = legal.maxRaiseTo;
  if (min >= max) return max;
  if (!Number.isFinite(x)) return min;
  const v = Math.round(x);
  if (v >= max) return max;
  if (v <= min) return min;
  let s = Math.round(v / step) * step;
  // Prefer the exact min/max when they are nearer than the nearest grid point.
  if (max - v < Math.abs(v - s)) s = max;
  if (v - min < Math.abs(v - s)) s = min;
  if (s < min) s = min;
  if (s > max) s = max;
  return s;
}

/** Step an amount up/down by `delta` (signed), landing on the step grid but never skipping min/max. */
export function stepAmount(current, delta, legal, step = sizingStep(legal.bigBlind)) {
  const min = legal.minRaiseTo;
  const max = legal.maxRaiseTo;
  if (min >= max) return max;
  const grid = Math.abs(delta) || step;
  let next;
  if (delta > 0) {
    next = Math.floor(current / grid) * grid + grid;
    if (next <= current) next = current + grid;
  } else {
    next = Math.ceil(current / grid) * grid - grid;
    if (next >= current) next = current - grid;
  }
  return clampTo(next, legal);
}

/** Slider curve exponent: quadratic when the range is wide, so small sizes stay precise on a phone. */
export function sliderExponent(min, max) {
  return max > min * 4 ? 2 : 1;
}

/** Slider position 0..1 -> raw amount (not snapped). */
export function amountFromSlider(p, min, max) {
  if (max <= min) return max;
  const k = sliderExponent(min, max);
  const q = Math.min(1, Math.max(0, p));
  return min + (max - min) * Math.pow(q, k);
}

/** Amount -> slider position 0..1 (inverse of amountFromSlider). */
export function sliderFromAmount(a, min, max) {
  if (max <= min) return 1;
  const k = sliderExponent(min, max);
  const q = Math.min(1, Math.max(0, (a - min) / (max - min)));
  return Math.pow(q, 1 / k);
}

/**
 * Touch on the slider's track (change 0018, iOS / iPadOS): the slider position 0..1 under a finger at `clientX` on a
 * range input whose box is `rect` and whose thumb is `thumbPx` wide. The thumb's centre travels from
 * left + thumb/2 to right - thumb/2, as in WebKit and Blink. null when the box is too small to tell.
 */
export function sliderFractionAt(clientX, rect, thumbPx = 30) {
  if (!rect || !(rect.width > thumbPx) || !Number.isFinite(clientX)) return null;
  const f = (clientX - rect.left - thumbPx / 2) / (rect.width - thumbPx);
  return Math.min(1, Math.max(0, f));
}

/** The thumb's centre x for slider position `p` (inverse of sliderFractionAt). */
export function sliderThumbX(p, rect, thumbPx = 30) {
  return rect.left + thumbPx / 2 + Math.min(1, Math.max(0, p)) * (rect.width - thumbPx);
}

/** Chips the hero must add to call (uncapped by stack). */
export function toCallOf(legal) {
  return Math.max(0, (legal.currentBet || 0) - (legal.myBet || 0));
}

/**
 * "To" amount for a bet/raise of fraction f of the pot, using the standard pot-limit formula:
 * call first, then raise by f x (pot after the call). Postflop with no bet this is simply f x pot.
 */
export function potFractionTo(legal, f) {
  const call = toCallOf(legal);
  const potAfterCall = (legal.pot || 0) + call;
  return (legal.currentBet || 0) + f * potAfterCall;
}

/** Pot odds as a fraction (call / (pot + call)), or null when nothing to call. */
export function potOdds(legal) {
  const call = Math.min(legal.callAmount || 0, legal.stack || Infinity);
  if (!legal.canCall || !(call > 0)) return null;
  return call / ((legal.pot || 0) + call);
}

const FRACTIONS = [
  { id: 'p33', label: '⅓', f: 1 / 3, title: 'One third pot' },
  { id: 'p50', label: '½', f: 1 / 2, title: 'Half pot' },
  { id: 'p66', label: '⅔', f: 2 / 3, title: 'Two thirds pot' },
];

/**
 * Quick-size chips for the raise sheet.
 * Preflop unopened (currentBet <= BB): 2.2x / 2.5x / 3x BB, Pot, All-in. In a limped pot every limper adds
 *   1 BB (an iso-raise; "3x+2" = 5 BB with two limpers). `limpers` comes from the prompt context.
 * Preflop facing a raise: 2.5x / 3x / 4x the raise, Pot, All-in.
 * Postflop: ⅓ / ½ / ⅔ / Pot / All-in.
 * With a chip unit (> 1) every amount is a multiple of it. A multiple whose amount moved is relabelled with
 * the real multiple ("2x" when 2.2x of 200 rounds to 400), and a multiple that lands on the same amount as
 * an earlier one is shown once.
 * Returns [{ id, label, title, amount (snapped, clamped to the legal range), raw, capped (>= all-in), belowMin }].
 */
export function quickSizes(legal, { street, limpers = 0, unit = 1 } = {}) {
  if (!canAggress(legal)) return [];
  const bbAmt = legal.bigBlind || 1;
  const max = legal.maxRaiseTo;
  const min = legal.minRaiseTo;
  const L = sizingLegal(legal, unit);
  const out = [];
  const add = (id, label, title, raw, snap, relabel = null) => {
    const snapped = snap(raw);
    const amount = unit > 1 ? roundToUnit(snapped, L.minRaiseTo, max, unit) : snapped;
    let lab = label;
    if (relabel && unit > 1 && amount < max) {
      if (out.some((s) => s.amount === amount)) return; // the same chip twice after rounding
      if (amount !== snapped) lab = relabel(amount);
    }
    out.push({ id, label: lab, title, raw, amount, capped: amount >= max, belowMin: raw < min });
  };
  const fine = fineStep(bbAmt);
  // Multiples keep exact half-BB values (3 x 1,250 = 3,750); others round to the fine grid (2.2 x 2,400 -> 5,300).
  const half = bbAmt / 2;
  const snapFine = (raw) => {
    const r = Math.round(raw);
    const v = Number.isInteger(half) && half > 0 && r % half === 0 ? r : Math.round(raw / fine) * fine;
    return clampTo(v, L);
  };
  const snapStep = (raw) => snapTo(raw, L, sizingStep(bbAmt, unit));
  const mult = (x) => `${Math.round(x * 10) / 10}x`;

  if (street === 'preflop') {
    const unopened = (legal.currentBet || 0) <= bbAmt;
    if (unopened) {
      const lim = Math.max(0, Math.floor(Number(limpers) || 0));
      const plus = lim ? `+${lim}` : '';
      const why = lim ? ` + 1 BB per limper (${lim})` : '';
      for (const m of [2.2, 2.5, 3]) {
        add(`x${m}`, `${m}x${plus}`, `${m}× the big blind${why}`, (m + lim) * bbAmt, snapFine, (a) => `${mult(a / bbAmt - lim)}${plus}`);
      }
    } else {
      for (const m of [2.5, 3, 4]) add(`r${m}`, `${m}x`, `${m}× the raise`, m * legal.currentBet, snapFine, (a) => mult(a / legal.currentBet));
    }
  } else {
    for (const fr of FRACTIONS) add(fr.id, fr.label, fr.title, potFractionTo(legal, fr.f), snapStep);
  }
  add('pot', 'Pot', 'Pot-size', potFractionTo(legal, 1), snapStep);
  out.push({ id: 'allin', label: 'All-in', title: 'All-in', raw: max, amount: max, capped: true, belowMin: false });
  return out;
}

/** Default amount when the raise sheet opens (options as for quickSizes: street, limpers, unit). */
export function defaultSize(legal, { street, limpers = 0, unit = 1 } = {}) {
  if (!canAggress(legal)) return 0;
  if (isAllInOnly(legal)) return legal.maxRaiseTo;
  const sizes = quickSizes(legal, { street, limpers, unit });
  const pick = (id) => sizes.find((s) => s.id === id) || null;
  let choice;
  if (street === 'preflop') {
    choice = (legal.currentBet || 0) <= (legal.bigBlind || 0) ? pick('x2.5') : pick('r3');
    // after rounding a multiple can merge into its neighbour: fall back to the middle chip
    if (!choice) choice = sizes.filter((s) => s.id !== 'pot' && s.id !== 'allin')[1] || null;
  } else if (toCallOf(legal) === 0) choice = pick('p50');
  if (choice && !choice.capped) return choice.amount;
  return sizingLegal(legal, unit).minRaiseTo;
}

/** 'bet' when betting is legal (no bet yet on the street), otherwise 'raise'. */
export function aggressiveType(legal) {
  if (legal.canBet) return 'bet';
  if (legal.canRaise) return 'raise';
  return null;
}

/**
 * Build the contract Action for a bet/raise "to" amount.
 * amount >= maxRaiseTo -> { type:'allin' }. Otherwise 'bet' or 'raise' (from legal.canBet / canRaise) with amount.
 */
export function buildAggressiveAction(legal, to) {
  if (!canAggress(legal)) return null;
  const amount = clampTo(to, legal);
  if (amount >= legal.maxRaiseTo) return { type: 'allin' };
  const type = aggressiveType(legal);
  return type ? { type, amount } : null;
}

/** All-in action: a shove when betting is open, otherwise an all-in call (the engine normalises it). */
export function allInAction(legal) {
  if (canAggress(legal)) return { type: 'allin' };
  if (legal.canCall) return { type: 'call' };
  return null;
}

/** True when calling commits the whole stack. */
export function isAllInCall(legal) {
  return !!legal.canCall && legal.callAmount >= legal.stack;
}

/** Text for the confirm button: "Raise to 2,400", "Bet 1,800", "All-in 30,000". */
export function confirmVerb(legal, to) {
  if (to >= legal.maxRaiseTo) return 'All-in';
  return aggressiveType(legal) === 'bet' ? 'Bet' : 'Raise to';
}
