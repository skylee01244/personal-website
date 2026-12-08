// Texas Hold'em hand evaluator (5, 6 or 7 cards).
//
// Two entry points share ONE score ordering:
//   scoreIndices(idx, n)  fast path for bots/Monte Carlo: card indices (cards.js layout,
//                         rank = idx >> 2, suit = idx & 3), returns an integer score.
//   evaluate(cards)       friendly path: card strings, returns { score, category, name,
//                         description, best5 }.
// Higher score wins, equal scores tie.
//
// Score layout (fits in 24 bits, always a non-negative integer):
//   score = category << 20 | r1 << 16 | r2 << 12 | r3 << 8 | r4 << 4 | r5
// where category is 0..8 (CATEGORY_NAMES) and r1..r5 are rank indices 0..12 ('2'..'A')
// in order of significance:
//   High Card       r1..r5 = the five highest ranks
//   One Pair        r1 = pair, r2..r4 = kickers
//   Two Pair        r1 = high pair, r2 = low pair, r3 = kicker
//   Three of a Kind r1 = trips, r2..r3 = kickers
//   Straight        r1 = top card (wheel A-2-3-4-5 -> '5')
//   Flush           r1..r5 = the five flush ranks
//   Full House      r1 = trips, r2 = pair
//   Four of a Kind  r1 = quads, r2 = kicker
//   Straight Flush  r1 = top card (steel wheel -> '5'; A-high = Royal Flush)
// Unused nibbles are 0; the category fixes how many nibbles are meaningful, so the
// ordering is exact.
//
// Algorithm: bit-parallel rank masks per suit plus 8192-entry lookup tables (popcount,
// highest bit, best straight, top-five encoding). With at most 7 cards a flush excludes
// quads and full houses, and a straight excludes quads and full houses, so the checks run
// in the order flush -> straight -> paired hands without backtracking.

import { RANKS, SUITS, RANK_NAMES, RANK_PLURALS, cardIndex, cardFromIndex } from './cards.js';

export const CATEGORY_NAMES = [
  'High Card', 'One Pair', 'Two Pair', 'Three of a Kind', 'Straight',
  'Flush', 'Full House', 'Four of a Kind', 'Straight Flush',
];

export const HIGH_CARD = 0, ONE_PAIR = 1, TWO_PAIR = 2, THREE_OF_A_KIND = 3, STRAIGHT = 4,
  FLUSH = 5, FULL_HOUSE = 6, FOUR_OF_A_KIND = 7, STRAIGHT_FLUSH = 8;

// ---------------------------------------------------------------------------
// Lookup tables over 13-bit rank masks
// ---------------------------------------------------------------------------
const POPCOUNT = new Uint8Array(8192);
const TOPBIT = new Int8Array(8192);        // index of highest set bit, -1 for 0
const STRAIGHT_TOP = new Int8Array(8192);  // top rank index of best straight, -1 if none
const TOP5 = new Int32Array(8192);         // top five ranks encoded r1<<16|..|r5

(function buildTables() {
  for (let m = 0; m < 8192; m++) {
    let c = 0, top = -1;
    for (let r = 0; r < 13; r++) if (m & (1 << r)) { c++; top = r; }
    POPCOUNT[m] = c;
    TOPBIT[m] = top;
    let st = -1;
    for (let hi = 12; hi >= 4; hi--) {
      const run = 0x1f << (hi - 4);
      if ((m & run) === run) { st = hi; break; }
    }
    if (st < 0 && (m & 0x100f) === 0x100f) st = 3; // A-2-3-4-5 wheel, top card '5'
    STRAIGHT_TOP[m] = st;
    let enc = 0, taken = 0;
    for (let r = 12; r >= 0 && taken < 5; r--) {
      if (m & (1 << r)) { enc |= r << (4 * (4 - taken)); taken++; }
    }
    TOP5[m] = enc;
  }
})();

const C_SHIFT = 20;

/**
 * Fast score for n (5..7) card indices. Same ordering as evaluate().score.
 * @param {Int8Array|Uint8Array|number[]} idx
 * @param {number} [n]
 */
export function scoreIndices(idx, n = idx.length) {
  let m0 = 0, m1 = 0, m2 = 0, m3 = 0;
  for (let i = 0; i < n; i++) {
    const c = idx[i];
    const bit = 1 << (c >> 2);
    switch (c & 3) {
      case 0: m0 |= bit; break;
      case 1: m1 |= bit; break;
      case 2: m2 |= bit; break;
      default: m3 |= bit;
    }
  }
  // Flush (at most one suit can hold 5+ of 7 cards).
  let fm = 0;
  if (POPCOUNT[m0] >= 5) fm = m0;
  else if (POPCOUNT[m1] >= 5) fm = m1;
  else if (POPCOUNT[m2] >= 5) fm = m2;
  else if (POPCOUNT[m3] >= 5) fm = m3;
  if (fm !== 0) {
    const sf = STRAIGHT_TOP[fm];
    if (sf >= 0) return (STRAIGHT_FLUSH << C_SHIFT) | (sf << 16);
    return (FLUSH << C_SHIFT) | TOP5[fm];
  }
  const ranks = m0 | m1 | m2 | m3;
  const st = STRAIGHT_TOP[ranks];
  if (st >= 0) return (STRAIGHT << C_SHIFT) | (st << 16);

  if (POPCOUNT[ranks] === n) return TOP5[ranks]; // all distinct: high card (category 0)

  const quads = m0 & m1 & m2 & m3;
  if (quads !== 0) {
    const q = TOPBIT[quads];
    return (FOUR_OF_A_KIND << C_SHIFT) | (q << 16) | (TOPBIT[ranks & ~(1 << q)] << 12);
  }
  const atLeast2 = (m0 & m1) | (m0 & m2) | (m0 & m3) | (m1 & m2) | (m1 & m3) | (m2 & m3);
  const trips = (m0 & m1 & m2) | (m0 & m1 & m3) | (m0 & m2 & m3) | (m1 & m2 & m3);
  const pairs = atLeast2 & ~trips;
  if (trips !== 0) {
    const t = TOPBIT[trips];
    const rest = (trips & ~(1 << t)) | pairs;
    if (rest !== 0) return (FULL_HOUSE << C_SHIFT) | (t << 16) | (TOPBIT[rest] << 12);
    return (THREE_OF_A_KIND << C_SHIFT) | (t << 16) | ((TOP5[ranks & ~(1 << t)] >> 12) << 8);
  }
  const p1 = TOPBIT[pairs];
  const lower = pairs & ~(1 << p1);
  if (lower !== 0) {
    const p2 = TOPBIT[lower];
    const kick = TOPBIT[ranks & ~(1 << p1) & ~(1 << p2)];
    return (TWO_PAIR << C_SHIFT) | (p1 << 16) | (p2 << 12) | (kick << 8);
  }
  return (ONE_PAIR << C_SHIFT) | (p1 << 16) | ((TOP5[ranks & ~(1 << p1)] >> 8) << 4);
}

/** Category (0..8) of a score. */
export function categoryOf(score) {
  return score >> C_SHIFT;
}

/** Score for an array of card strings (5..7). */
export function scoreCards(cards) {
  const idx = new Int8Array(cards.length);
  for (let i = 0; i < cards.length; i++) idx[i] = cardIndex(cards[i]);
  return scoreIndices(idx, cards.length);
}

/** Compare two scores or card arrays: >0 if a wins, <0 if b wins, 0 tie. */
export function compareHands(a, b) {
  const sa = typeof a === 'number' ? a : scoreCards(a);
  const sb = typeof b === 'number' ? b : scoreCards(b);
  return sa - sb;
}

function nib(score, k) {
  // k = 1..5, r1 is the most significant
  return (score >> (4 * (5 - k))) & 15;
}

/**
 * Human-readable name/description of a score (no cards needed). `name` is the category (unchanged API);
 * `description` adds the deciding ranks, including the top kicker for the categories that have kickers
 * (change 0010, QA-17): "One Pair, Aces (Queen kicker)", "High Card, Ace (King kicker)",
 * "Two Pair, Kings and Sevens (Ace kicker)", "Three of a Kind, Sixes (Nine kicker)",
 * "Four of a Kind, Nines (King kicker)".
 */
export function describeScore(score) {
  const cat = categoryOf(score);
  const r1 = nib(score, 1), r2 = nib(score, 2);
  const kicker = (k) => ` (${RANK_NAMES[nib(score, k)]} kicker)`;
  let name = CATEGORY_NAMES[cat];
  let description;
  switch (cat) {
    case HIGH_CARD: description = `High Card, ${RANK_NAMES[r1]}${kicker(2)}`; break;
    case ONE_PAIR: description = `One Pair, ${RANK_PLURALS[r1]}${kicker(2)}`; break;
    case TWO_PAIR: description = `Two Pair, ${RANK_PLURALS[r1]} and ${RANK_PLURALS[r2]}${kicker(3)}`; break;
    case THREE_OF_A_KIND: description = `Three of a Kind, ${RANK_PLURALS[r1]}${kicker(2)}`; break;
    case STRAIGHT: description = `Straight, ${RANK_NAMES[r1]} High`; break;
    case FLUSH: description = `Flush, ${RANK_NAMES[r1]} High`; break;
    case FULL_HOUSE: description = `Full House, ${RANK_PLURALS[r1]} full of ${RANK_PLURALS[r2]}`; break;
    case FOUR_OF_A_KIND: description = `Four of a Kind, ${RANK_PLURALS[r1]}${kicker(2)}`; break;
    case STRAIGHT_FLUSH:
      if (r1 === 12) { name = 'Royal Flush'; description = 'Royal Flush'; }
      else description = `Straight Flush, ${RANK_NAMES[r1]} High`;
      break;
    default: throw new Error(`Bad score ${score}`);
  }
  return { category: cat, name, description };
}

/** Ranks (as indices 0..12) of a straight topped by `top` (wheel when top = 3). */
function straightRanks(top) {
  if (top === 3) return [3, 2, 1, 0, 12];
  return [top, top - 1, top - 2, top - 3, top - 4];
}

/**
 * Full evaluation of 5..7 card strings.
 * @param {string[]} cards
 * @returns {{score:number, category:number, name:string, description:string, best5:string[]}}
 */
export function evaluate(cards) {
  if (!Array.isArray(cards) || cards.length < 5 || cards.length > 7) {
    throw new Error(`evaluate: need 5..7 cards, got ${cards && cards.length}`);
  }
  const idx = new Int8Array(cards.length);
  for (let i = 0; i < cards.length; i++) idx[i] = cardIndex(cards[i]);
  if (new Set(idx).size !== idx.length) throw new Error(`evaluate: duplicate cards in ${cards.join(' ')}`);
  const score = scoreIndices(idx, cards.length);
  const { category, name, description } = describeScore(score);

  // Pick the actual five cards. Prefer suits in input order for determinism.
  const used = new Set();
  const take = (rank, suit = -1) => {
    for (let i = 0; i < idx.length; i++) {
      const c = idx[i];
      if (used.has(c)) continue;
      if ((c >> 2) === rank && (suit < 0 || (c & 3) === suit)) { used.add(c); return cardFromIndex(c); }
    }
    throw new Error('evaluate: internal best5 selection failed');
  };
  const r = [1, 2, 3, 4, 5].map((k) => nib(score, k));
  let best5;
  if (category === FLUSH || category === STRAIGHT_FLUSH) {
    const suitCounts = [0, 0, 0, 0];
    for (const c of idx) suitCounts[c & 3]++;
    const fs = suitCounts.findIndex((n) => n >= 5);
    const ranks = category === FLUSH ? r : straightRanks(r[0]);
    best5 = ranks.map((rk) => take(rk, fs));
  } else if (category === STRAIGHT) {
    best5 = straightRanks(r[0]).map((rk) => take(rk));
  } else if (category === FOUR_OF_A_KIND) {
    best5 = [take(r[0]), take(r[0]), take(r[0]), take(r[0]), take(r[1])];
  } else if (category === FULL_HOUSE) {
    best5 = [take(r[0]), take(r[0]), take(r[0]), take(r[1]), take(r[1])];
  } else if (category === THREE_OF_A_KIND) {
    best5 = [take(r[0]), take(r[0]), take(r[0]), take(r[1]), take(r[2])];
  } else if (category === TWO_PAIR) {
    best5 = [take(r[0]), take(r[0]), take(r[1]), take(r[1]), take(r[2])];
  } else if (category === ONE_PAIR) {
    best5 = [take(r[0]), take(r[0]), take(r[1]), take(r[2]), take(r[3])];
  } else {
    best5 = r.map((rk) => take(rk));
  }
  return { score, category, name, description, best5 };
}

// Re-export for convenience of callers that only import the evaluator.
export { RANKS, SUITS };
