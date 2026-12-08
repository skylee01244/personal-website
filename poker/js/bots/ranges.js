// Hand-class utilities and preflop range tables for the bots.
//
// Hand classes ("169 classes")
//   Rank indices r = 0..12 for '2'..'A' (cards.js layout: card index = r * 4 + suit).
//   A class id is a cell of a 13x13 grid:
//     pair      (r, r)          id = r * 13 + r
//     suited    hi > lo         id = hi * 13 + lo     (upper part of the grid)
//     offsuit   hi > lo         id = lo * 13 + hi     (lower part of the grid)
//   CLASS_COMBOS[id] = 6 (pair) | 4 (suited) | 12 (offsuit); the 169 classes hold 1326 combos.
//
// Ranges are Float64Array(169) weights in [0, 1] (the fraction of each class's combos that
// is in the range). parseRange() reads the usual notation ("22+, A2s+, KTo+, K9s-K6s, AK,
// QJs:0.5"); rangeToString() prints a compact form of a range.
//
// Orders
//   OPEN_TIERS is a hand-written list of tiers in the order hands enter a raise-first-in
//   range as it widens (GTO-inspired 9-max charts with a big-blind ante: the top ~12% is a
//   UTG range, ~21% HJ, ~27% CO, ~44% BTN). topRange(pct) takes whole tiers and a fraction of
//   the last one, so any width maps to a sensible, playability-ordered range; inTopProb(cls,
//   pct) is the probability that one class is in it. Other orders (by raw equity, by equity
//   against strong ranges) are built in equity.js from the precomputed equity matrix.

export const RANK_CHARS = '23456789TJQKA';
export const NUM_CLASSES = 169;

export function classId(r1, r2, suited) {
  const hi = r1 >= r2 ? r1 : r2;
  const lo = r1 >= r2 ? r2 : r1;
  if (hi === lo) return hi * 13 + hi;
  return suited ? hi * 13 + lo : lo * 13 + hi;
}

/** Class of two card indices (0..51). */
export function classOfIdx(c1, c2) {
  return classId(c1 >> 2, c2 >> 2, (c1 & 3) === (c2 & 3));
}

const CHAR_RANK = {};
for (let r = 0; r < 13; r++) CHAR_RANK[RANK_CHARS[r]] = r;
const SUIT_IDX = { c: 0, d: 1, h: 2, s: 3 };

/** Card string -> index (same as cards.cardIndex, without validation cost). */
export function idxOf(card) {
  return CHAR_RANK[card[0]] * 4 + SUIT_IDX[card[1]];
}

/** Class of two card strings. */
export function classOfCards(cards) {
  return classOfIdx(idxOf(cards[0]), idxOf(cards[1]));
}

/** { hi, lo, pair, suited } for a class id. */
export function classInfo(id) {
  const a = Math.floor(id / 13), b = id % 13;
  if (a === b) return { hi: a, lo: a, pair: true, suited: false };
  if (a > b) return { hi: a, lo: b, pair: false, suited: true };
  return { hi: b, lo: a, pair: false, suited: false };
}

/** 'AKs', 'T9o', '77'. */
export function className(id) {
  const { hi, lo, pair, suited } = classInfo(id);
  if (pair) return RANK_CHARS[hi] + RANK_CHARS[lo];
  return RANK_CHARS[hi] + RANK_CHARS[lo] + (suited ? 's' : 'o');
}

export const CLASS_INFO = [];
export const CLASS_COMBOS = new Uint8Array(NUM_CLASSES);
for (let id = 0; id < NUM_CLASSES; id++) {
  const info = classInfo(id);
  CLASS_INFO.push(info);
  CLASS_COMBOS[id] = info.pair ? 6 : info.suited ? 4 : 12;
}

// Every one of the 1326 two-card combos: COMBO_C1/COMBO_C2 card indices, COMBO_CLASS class id.
export const NUM_COMBOS = 1326;
export const COMBO_C1 = new Uint8Array(NUM_COMBOS);
export const COMBO_C2 = new Uint8Array(NUM_COMBOS);
export const COMBO_CLASS = new Uint8Array(NUM_COMBOS);
export const CLASS_COMBO_LIST = Array.from({ length: NUM_CLASSES }, () => []);
{
  let k = 0;
  for (let a = 0; a < 52; a++) {
    for (let b = a + 1; b < 52; b++) {
      COMBO_C1[k] = b; // higher index first
      COMBO_C2[k] = a;
      const cls = classOfIdx(a, b);
      COMBO_CLASS[k] = cls;
      CLASS_COMBO_LIST[cls].push(k);
      k++;
    }
  }
}

/**
 * Number of combos of class `cls` that do not use any card in `dead` (a 52-bit mask stored
 * as two 26-bit numbers would be faster; a Uint8Array(52) of 0/1 flags is simple enough).
 */
export function combosAvailable(cls, deadFlags) {
  const list = CLASS_COMBO_LIST[cls];
  let n = 0;
  for (let i = 0; i < list.length; i++) {
    const k = list[i];
    if (!deadFlags[COMBO_C1[k]] && !deadFlags[COMBO_C2[k]]) n++;
  }
  return n;
}

/** Flags array for a list of dead card indices. */
export function deadFlagsOf(idxList) {
  const f = new Uint8Array(52);
  for (const c of idxList) f[c] = 1;
  return f;
}

// ---------------------------------------------------------------------------
// Range parsing / printing
// ---------------------------------------------------------------------------

function parseToken(tok, out) {
  let w = 1;
  const colon = tok.indexOf(':');
  if (colon >= 0) {
    w = Number(tok.slice(colon + 1));
    tok = tok.slice(0, colon);
    if (!(w >= 0 && w <= 1)) throw new Error(`parseRange: bad weight in ${tok}`);
  }
  const set = (id) => { out[id] = Math.max(out[id], w); };
  const plus = tok.endsWith('+');
  if (plus) tok = tok.slice(0, -1);
  const dash = tok.indexOf('-');
  if (dash >= 0) {
    // 'K9s-K6s' or '99-66'
    const a = tok.slice(0, dash), b = tok.slice(dash + 1);
    const A = parseHandToken(a), B = parseHandToken(b);
    if (A.pair && B.pair) {
      const hi = Math.max(A.hi, B.hi), lo = Math.min(A.hi, B.hi);
      for (let r = lo; r <= hi; r++) set(classId(r, r, false));
      return;
    }
    if (A.hi !== B.hi || A.kind !== B.kind) throw new Error(`parseRange: bad span ${tok}`);
    const hi = Math.max(A.lo, B.lo), lo = Math.min(A.lo, B.lo);
    for (let r = lo; r <= hi; r++) addKinds(A.hi, r, A.kind, set);
    return;
  }
  const H = parseHandToken(tok);
  if (H.pair) {
    if (plus) for (let r = H.hi; r < 13; r++) set(classId(r, r, false));
    else set(classId(H.hi, H.hi, false));
    return;
  }
  if (plus) {
    for (let r = H.lo; r < H.hi; r++) addKinds(H.hi, r, H.kind, set);
  } else addKinds(H.hi, H.lo, H.kind, set);
}

function addKinds(hi, lo, kind, set) {
  if (kind === 's' || kind === '') set(classId(hi, lo, true));
  if (kind === 'o' || kind === '') set(classId(hi, lo, false));
}

function parseHandToken(t) {
  if (t.length < 2 || t.length > 3) throw new Error(`parseRange: bad hand ${t}`);
  const r1 = CHAR_RANK[t[0].toUpperCase()], r2 = CHAR_RANK[t[1].toUpperCase()];
  if (r1 === undefined || r2 === undefined) throw new Error(`parseRange: bad hand ${t}`);
  const kind = t.length === 3 ? t[2].toLowerCase() : '';
  if (kind !== '' && kind !== 's' && kind !== 'o') throw new Error(`parseRange: bad hand ${t}`);
  if (r1 === r2) return { pair: true, hi: r1, lo: r1, kind: '' };
  return { pair: false, hi: Math.max(r1, r2), lo: Math.min(r1, r2), kind };
}

/** "22+, A2s+, KTo+, K9s-K6s, AK, QJs:0.5" -> Float64Array(169) weights. */
export function parseRange(str) {
  const out = new Float64Array(NUM_CLASSES);
  for (const raw of String(str).split(',')) {
    const tok = raw.trim();
    if (tok) parseToken(tok, out);
  }
  return out;
}

/** Number of combos in a weighted range (no card removal). */
export function rangeCombos(w) {
  let n = 0;
  for (let i = 0; i < NUM_CLASSES; i++) n += w[i] * CLASS_COMBOS[i];
  return n;
}

/** Fraction (0..1) of all 1326 combos in a weighted range. */
export function rangePct(w) {
  return rangeCombos(w) / NUM_COMBOS;
}

/**
 * Compact text of a range: classes with weight >= threshold, grouped as '22+', '55-77',
 * 'A2s+', 'K9s-K6s', 'KTo+'. Example: '22+, A2s+, K8s+, ATo+, KJo+'.
 */
export function rangeToString(w, threshold = 0.5) {
  const parts = [];
  const inR = (id) => w[id] >= threshold;
  // pairs
  {
    let r = 12;
    while (r >= 0) {
      if (!inR(classId(r, r, false))) { r--; continue; }
      let end = r;
      while (end - 1 >= 0 && inR(classId(end - 1, end - 1, false))) end--;
      const top = RANK_CHARS[r] + RANK_CHARS[r], bot = RANK_CHARS[end] + RANK_CHARS[end];
      if (r === 12 && end < 12) parts.push(`${bot}+`);
      else if (r === end) parts.push(top);
      else parts.push(`${top}-${bot}`);
      r = end - 1;
    }
  }
  for (const suited of [true, false]) {
    const k = suited ? 's' : 'o';
    for (let hi = 12; hi >= 1; hi--) {
      let lo = hi - 1;
      while (lo >= 0) {
        if (!inR(classId(hi, lo, suited))) { lo--; continue; }
        let end = lo;
        while (end - 1 >= 0 && inR(classId(hi, end - 1, suited))) end--;
        const H = RANK_CHARS[hi];
        if (lo === hi - 1 && end < lo) parts.push(`${H}${RANK_CHARS[end]}${k}+`);
        else if (lo === end) parts.push(`${H}${RANK_CHARS[lo]}${k}`);
        else parts.push(`${H}${RANK_CHARS[lo]}${k}-${H}${RANK_CHARS[end]}${k}`);
        lo = end - 1;
      }
    }
  }
  return parts.join(', ');
}

// ---------------------------------------------------------------------------
// Raise-first-in order (tiers)
// ---------------------------------------------------------------------------

// Hands in the order they join a raise-first-in range. Cumulative widths are noted.
export const OPEN_TIERS = [
  'AA, KK, QQ, AKs',                                              //  1.7%
  'JJ, AKo, AQs',                                                 //  3.3%
  'TT, AJs, KQs, AQo',                                            //  5.3%
  '99, ATs, KJs, AJo, QJs',                                       //  7.5%
  '88, KTs, QTs, JTs, KQo, A5s, A9s',                             // 10.4%
  '77, 66, A8s, A4s, T9s, ATo, KJo',                              // 14.0%  (UTG 9-max ~12%)
  '55, A7s, A6s, A3s, K9s, Q9s, J9s, 98s, QJo',                   // 17.5%
  '44, 33, A2s, K8s, T8s, 87s, KTo, A9o',                         // 21.4%  (HJ)
  '22, K7s, Q8s, J8s, 97s, 76s, QTo, JTo, A8o',                   // 26.1%  (CO)
  'K6s, K5s, Q7s, T7s, 86s, 65s, 54s, A7o, K9o, A5o',             // 30.9%
  'K4s, K3s, Q6s, Q5s, J7s, 96s, 75s, 64s, A6o, A4o, Q9o, J9o, T9o', // 37.9%
  'K2s, Q4s, Q3s, J6s, T6s, 85s, 53s, 43s, A3o, A2o, K8o, 98o',   // 43.9%  (BTN)
  'Q2s, J5s, J4s, 95s, 74s, 63s, 52s, K7o, Q8o, J8o, T8o, 87o',   // 50.5%
  'J3s, J2s, T5s, T4s, 84s, 73s, 42s, K6o, K5o, Q7o, 97o, 76o',   // 57.2%
  'T3s, T2s, 94s, 93s, 62s, 32s, K4o, K3o, Q6o, J7o, T7o, 86o, 65o', // 65.3%
  '92s, 83s, 82s, 72s, K2o, Q5o, Q4o, J6o, T6o, 96o, 75o, 54o',   // 73.8%
  '*',                                                            // 100% (everything else)
];

/** Classes of each tier, START/END cumulative fraction of the 1326 combos for each class. */
export const OPEN_TIER_CLASSES = [];
export const OPEN_START = new Float64Array(NUM_CLASSES);
export const OPEN_END = new Float64Array(NUM_CLASSES);
export const OPEN_ORDER = [];
{
  const seen = new Uint8Array(NUM_CLASSES);
  let cum = 0;
  for (const tier of OPEN_TIERS) {
    let ids = [];
    if (tier === '*') {
      for (let id = 0; id < NUM_CLASSES; id++) if (!seen[id]) ids.push(id);
    } else {
      const w = parseRange(tier);
      for (let id = 0; id < NUM_CLASSES; id++) if (w[id] > 0) ids.push(id);
    }
    let combos = 0;
    for (const id of ids) {
      if (seen[id]) throw new Error(`OPEN_TIERS: ${className(id)} listed twice`);
      seen[id] = 1;
      combos += CLASS_COMBOS[id];
    }
    const start = cum / NUM_COMBOS;
    cum += combos;
    const end = cum / NUM_COMBOS;
    for (const id of ids) { OPEN_START[id] = start; OPEN_END[id] = end; OPEN_ORDER.push(id); }
    OPEN_TIER_CLASSES.push(ids);
  }
  if (cum !== NUM_COMBOS) throw new Error('OPEN_TIERS do not cover all 1326 combos');
}

/** Probability that class `cls` is inside a top-`pct` (0..1) range of the given start/end tables. */
export function inTopProbWith(start, end, cls, pct) {
  if (pct <= start[cls]) return 0;
  if (pct >= end[cls]) return 1;
  return (pct - start[cls]) / (end[cls] - start[cls]);
}

/** Probability that `cls` is in the top-`pct` raise-first-in range. */
export function inTopProb(cls, pct) {
  return inTopProbWith(OPEN_START, OPEN_END, cls, pct);
}

/** Weighted top-`pct` range of an order given by start/end tables. */
export function topRangeWith(start, end, pct) {
  const w = new Float64Array(NUM_CLASSES);
  for (let id = 0; id < NUM_CLASSES; id++) w[id] = inTopProbWith(start, end, id, pct);
  return w;
}

/** Weighted top-`pct` raise-first-in range. */
export function topRange(pct) {
  return topRangeWith(OPEN_START, OPEN_END, pct);
}

/**
 * Start/end tables for an order given as a sorted list of class ids (best first): each class
 * occupies its own combos' slice of [0, 1].
 */
export function orderTables(order) {
  const start = new Float64Array(NUM_CLASSES), end = new Float64Array(NUM_CLASSES);
  let cum = 0;
  for (const id of order) {
    start[id] = cum / NUM_COMBOS;
    cum += CLASS_COMBOS[id];
    end[id] = cum / NUM_COMBOS;
  }
  return { start, end };
}

/** a * x + b * y element-wise (clamped to [0, 1]). */
export function mixRanges(x, a, y = null, b = 0) {
  const w = new Float64Array(NUM_CLASSES);
  for (let i = 0; i < NUM_CLASSES; i++) w[i] = Math.min(1, Math.max(0, a * x[i] + (y ? b * y[i] : 0)));
  return w;
}

/** x minus k * y (clamped): e.g. a flatting range = top 20% minus most of the top 4%. */
export function subtractRange(x, y, k = 1) {
  const w = new Float64Array(NUM_CLASSES);
  for (let i = 0; i < NUM_CLASSES; i++) w[i] = Math.max(0, x[i] - k * y[i]);
  return w;
}

/** Rank-index helpers used by several modules. */
export function isBroadway(r) { return r >= 8; } // T..A
