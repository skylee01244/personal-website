// Postflop hand reading: made-hand class, draws (with outs), board texture.
//
// All inputs are card indices (rank = idx >> 2, suit = idx & 3). Used for c-bet/bluff
// choices, sizing and the coach's plain-English explanations; the actual win probability
// always comes from the Monte Carlo in equity.js.

import { scoreIndices } from '../engine/evaluator.js';
import { RANK_CHARS } from './ranges.js';
import { RANK_PLURALS as PL } from '../engine/cards.js';

const RANK_NAME = ['Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Jack', 'Queen', 'King', 'Ace'];

// HAS_STRAIGHT[mask]: 1 if the 13-bit rank mask contains a straight (wheel included).
export const HAS_STRAIGHT = new Uint8Array(8192);
// STRAIGHT_OUTS[mask]: bitmask of ranks that would complete a straight (mask has none yet).
export const STRAIGHT_OUTS = new Uint16Array(8192);
(function build() {
  for (let m = 0; m < 8192; m++) {
    let s = 0;
    for (let hi = 12; hi >= 4; hi--) {
      const run = 0x1f << (hi - 4);
      if ((m & run) === run) { s = 1; break; }
    }
    if (!s && (m & 0x100f) === 0x100f) s = 1;
    HAS_STRAIGHT[m] = s;
  }
  for (let m = 0; m < 8192; m++) {
    if (HAS_STRAIGHT[m]) continue;
    let outs = 0;
    for (let r = 0; r < 13; r++) if (!(m & (1 << r)) && HAS_STRAIGHT[m | (1 << r)]) outs |= 1 << r;
    STRAIGHT_OUTS[m] = outs;
  }
})();

const POP = new Uint8Array(8192);
for (let m = 0; m < 8192; m++) { let c = 0; for (let x = m; x; x &= x - 1) c++; POP[m] = c; }

/** Board texture summary. */
export function boardTexture(board) {
  const suitCount = [0, 0, 0, 0];
  let mask = 0, paired = false, trips = false;
  const rc = new Uint8Array(13);
  let high = 0;
  for (const c of board) {
    const r = c >> 2;
    suitCount[c & 3]++;
    if (rc[r]) paired = true;
    rc[r]++;
    if (rc[r] >= 3) trips = true;
    mask |= 1 << r;
    if (r > high) high = r;
  }
  const maxSuit = Math.max(...suitCount);
  const flushSuit = maxSuit >= 3 ? suitCount.indexOf(maxSuit) : -1;
  // connectivity: max number of distinct board ranks inside any 5-rank straight window
  let maxInWindow = 0;
  for (let lo = -1; lo <= 8; lo++) {
    let cnt = 0;
    for (let r = lo; r < lo + 5; r++) {
      const rr = r < 0 ? 12 : r; // wheel: ace plays low
      if (mask & (1 << rr)) cnt++;
    }
    if (cnt > maxInWindow) maxInWindow = cnt;
  }
  const n = board.length;
  const monotone = n >= 3 && maxSuit >= 3 && (n === 3 || maxSuit >= n - 1);
  const twoTone = maxSuit === 2;
  const straightPossible = maxInWindow >= 3;
  const fourStraight = maxInWindow >= 4;
  let wet = 0;
  if (maxSuit >= 3) wet += 0.45; else if (maxSuit === 2 && n <= 4) wet += 0.25;
  if (maxInWindow >= 4) wet += 0.4; else if (maxInWindow === 3) wet += 0.3; else if (maxInWindow === 2) wet += 0.1;
  if (paired) wet -= 0.1;
  if (high >= 10 && maxInWindow <= 2 && maxSuit < 3) wet -= 0.05; // A-high / K-high rainbow disconnected = dry
  wet = Math.max(0, Math.min(1, wet));
  return {
    suitCount, maxSuit, flushSuit, flushPossible: maxSuit >= 3, fourFlush: maxSuit >= 4,
    monotone, twoTone, rainbow: maxSuit <= 1 || (n === 3 && maxSuit === 1),
    paired, trips, mask, high, maxInWindow, straightPossible, fourStraight,
    wet, dry: wet < 0.25,
  };
}

/**
 * Full analysis of hero's hand on a board (3..5 cards).
 * @returns {{ score, cat, made: string, madeRank: number, desc: string, draws: object, tex: object,
 *            nutFlush: boolean, showdown: number }}
 *   made: 'sf'|'quads'|'boat'|'flush'|'straight'|'set'|'trips'|'twopair'|'overpair'|'toppair'|
 *         'secondpair'|'weakpair'|'underpair'|'boardpair'|'acehigh'|'overcards'|'nothing'
 *   madeRank: rough 0..10 strength ladder of `made` (used for sizing/bluff choices)
 *   showdown: 0..1 rough showdown value (does the hand beat bluffs?)
 */
export function analyzeHand(hole, board) {
  const cards = hole.concat(board);
  const n = cards.length;
  const score = scoreIndices(cards, n);
  const cat = score >> 20;
  const tex = boardTexture(board);
  const h1 = Math.max(hole[0] >> 2, hole[1] >> 2), h2 = Math.min(hole[0] >> 2, hole[1] >> 2);
  const pocketPair = h1 === h2;
  const bRanks = [];
  for (let r = 12; r >= 0; r--) if (tex.mask & (1 << r)) bRanks.push(r);
  const top = bRanks[0], second = bRanks[1] ?? -1, bottom = bRanks[bRanks.length - 1];
  const boardCount = new Uint8Array(13);
  for (const c of board) boardCount[c >> 2]++;

  let made = 'nothing', madeRank = 0, desc = '';
  let nutFlush = false;
  const boardScore = board.length === 5 ? scoreIndices(board, 5) : -1;
  const playsBoard = boardScore === score;

  if (cat >= 4) {
    // straight or better
    if (cat === 8) { made = 'sf'; madeRank = 10; desc = 'a straight flush'; }
    else if (cat === 7) { made = 'quads'; madeRank = 10; desc = `four ${PL[(score >> 16) & 15]}`; }
    else if (cat === 6) {
      made = 'boat'; madeRank = 9;
      desc = `a full house, ${PL[(score >> 16) & 15]} full`;
      if (tex.trips && !pocketPair && boardCount[h1] === 0 && boardCount[h2] === 0) { madeRank = 6; desc += ' (mostly the board)'; }
    } else if (cat === 5) {
      made = 'flush'; madeRank = 8;
      // nut-ness: is our highest card of the flush suit the best missing card of that suit?
      const fs = tex.flushSuit >= 0 ? tex.flushSuit : (hole[0] & 3);
      let best = -1;
      for (let r = 12; r >= 0; r--) {
        const onBoard = board.some((c) => (c >> 2) === r && (c & 3) === fs);
        if (!onBoard) { best = r; break; }
      }
      const ours = hole.filter((c) => (c & 3) === fs).map((c) => c >> 2);
      const myTop = ours.length ? Math.max(...ours) : -1;
      nutFlush = myTop === best;
      if (ours.length === 0) { madeRank = 4; desc = 'a flush on the board'; }
      else {
        if (!nutFlush && myTop < 9) madeRank = 7;
        desc = nutFlush ? 'the nut flush' : `a ${RANK_NAME[myTop]}-high flush`;
      }
    } else {
      made = 'straight'; madeRank = 7;
      const topCard = (score >> 16) & 15;
      desc = `a straight, ${RANK_NAME[topCard]} high`;
      if (playsBoard) { madeRank = 4; desc = 'a straight on the board'; }
      else if (tex.flushPossible) madeRank = 6;
    }
  } else if (cat === 3) {
    if (pocketPair && boardCount[h1] === 1) { made = 'set'; madeRank = 8; desc = `a set of ${PL[h1]}`; }
    else if (!pocketPair && (boardCount[h1] === 2 || boardCount[h2] === 2)) {
      made = 'trips'; madeRank = 7;
      const tr = boardCount[h1] === 2 ? h1 : h2;
      const kick = tr === h1 ? h2 : h1;
      desc = `trip ${PL[tr]}` + (kick >= 10 ? ' with a good kicker' : '');
      if (kick < 8) madeRank = 6;
    } else { made = 'boardpair'; madeRank = 2; desc = 'trips on the board'; }
  } else if (cat === 2) {
    const p1 = (score >> 16) & 15, p2 = (score >> 12) & 15;
    const usesH1 = boardCount[h1] >= 1 || (pocketPair && h1 === p1) || (pocketPair && h1 === p2);
    const both = !pocketPair && boardCount[h1] === 1 && boardCount[h2] === 1;
    if (both) {
      made = 'twopair'; madeRank = 7; desc = `two pair, ${PL[p1]} and ${PL[p2]}`;
      if (tex.paired) madeRank = 6;
    } else if (pocketPair && tex.paired) {
      // pocket pair + board pair
      if (h1 > top) { made = 'overpair'; madeRank = 5; desc = `an overpair (${PL[h1]}) on a paired board`; }
      else { made = 'underpair'; madeRank = 2; desc = `${PL[h1]} on a paired board`; }
    } else if (!pocketPair && tex.paired && usesH1) {
      // one hole card pairs the board + a board pair
      const mine = boardCount[h1] >= 1 ? h1 : h2;
      if (mine === top) { made = 'toppair'; madeRank = 5; desc = `top pair (${PL[mine]}) on a paired board`; }
      else { made = 'secondpair'; madeRank = 3; desc = `a pair of ${PL[mine]} on a paired board`; }
    } else if (!pocketPair && tex.paired && (boardCount[h2] >= 1)) {
      made = 'secondpair'; madeRank = 3; desc = `a pair of ${PL[h2]} on a paired board`;
    } else {
      made = 'boardpair'; madeRank = 1; desc = 'two pair on the board (playing the board)';
    }
  } else if (cat === 1) {
    const p = (score >> 16) & 15;
    if (pocketPair) {
      if (h1 > top) { made = 'overpair'; madeRank = 6; desc = `an overpair (${PL[h1]})`; }
      else if (h1 > second) { made = 'secondpair'; madeRank = 3; desc = `${PL[h1]} below the top card`; }
      else { made = 'underpair'; madeRank = 2; desc = `an underpair (${PL[h1]})`; }
    } else if (boardCount[p] >= 2) {
      made = h1 >= 12 ? 'acehigh' : 'boardpair'; madeRank = h1 >= 12 ? 1 : 0;
      desc = h1 >= 12 ? 'ace high (pair on the board)' : 'only the board pair';
    } else if (p === top) {
      const kick = p === h1 ? h2 : h1;
      made = 'toppair'; madeRank = kick >= 10 ? 5 : kick >= 7 ? 4 : 4;
      const kd = kick >= 11 ? 'a top kicker' : kick >= 9 ? 'a good kicker' : 'a weak kicker';
      desc = `top pair (${PL[p]}) with ${kd}`;
      if (kick >= 9) madeRank = 5;
    } else if (p === second) { made = 'secondpair'; madeRank = 3; desc = `second pair (${PL[p]})`; }
    else { made = 'weakpair'; madeRank = 2; desc = `a weak pair (${PL[p]})`; }
  } else {
    if (h1 > top && h2 > top) { made = 'overcards'; madeRank = 1; desc = 'two overcards'; }
    else if (h1 === 12) { made = 'acehigh'; madeRank = 1; desc = 'ace high'; }
    else { made = 'nothing'; madeRank = 0; desc = `${RANK_NAME[h1]} high`; }
  }

  const draws = drawInfo(hole, board, tex, cat);
  let showdown = Math.min(1, madeRank / 6);
  if (made === 'acehigh' || made === 'overcards') showdown = 0.2;
  return { score, cat, made, madeRank, desc, draws, tex, nutFlush, showdown, pocketPair, h1, h2 };
}

/**
 * Draws for hero (only those that need a hole card). Board of 3 or 4 cards; on the river
 * every draw is empty.
 */
export function drawInfo(hole, board, tex = boardTexture(board), cat = -1) {
  const out = { fd: false, nfd: false, bdfd: false, oesd: false, gutshot: false, straightOuts: 0, outs: 0, combo: false, desc: '' };
  if (board.length >= 5) return out;
  const cards = hole.concat(board);
  // flush draw
  const sc = [0, 0, 0, 0];
  for (const c of cards) sc[c & 3]++;
  for (let s = 0; s < 4; s++) {
    const mine = (hole[0] & 3) === s || (hole[1] & 3) === s;
    if (!mine) continue;
    if (sc[s] === 4 && cat < 5) {
      out.fd = true;
      // nut flush draw: we hold the best missing card of the suit
      let best = -1;
      for (let r = 12; r >= 0; r--) {
        if (!board.some((c) => c === r * 4 + s)) { best = r; break; }
      }
      out.nfd = hole.some((c) => (c & 3) === s && (c >> 2) === best);
    } else if (sc[s] === 3 && board.length === 3 && (hole[0] & 3) === s && (hole[1] & 3) === s) out.bdfd = true;
  }
  // straight draws (ranks completing a straight for us but not for the board alone)
  if (cat < 4) {
    let mask = 0;
    for (const c of cards) mask |= 1 << (c >> 2);
    const outsMask = STRAIGHT_OUTS[mask] & ~(board.length === 4 ? STRAIGHT_OUTS[tex.mask] : 0);
    const k = POP[outsMask];
    out.straightOuts = k;
    if (k >= 2) out.oesd = true; else if (k === 1) out.gutshot = true;
  }
  let outs = 0;
  if (out.fd) outs += 9;
  if (out.oesd) outs += out.fd ? 6 : 8;
  else if (out.gutshot) outs += out.fd ? 3 : 4;
  out.outs = outs;
  out.combo = out.fd && (out.oesd || out.gutshot);
  const parts = [];
  if (out.fd) parts.push(out.nfd ? 'nut flush draw' : 'flush draw');
  if (out.oesd) parts.push('open-ended straight draw');
  else if (out.gutshot) parts.push('gutshot');
  if (!parts.length && out.bdfd) parts.push('backdoor flush draw');
  out.desc = parts.join(' + ');
  return out;
}

/**
 * Fast per-combo draw flag for range narrowing: 2 = strong draw (FD or OESD), 1 = gutshot,
 * 0 = none. `bInfo` = { suitCount, mask, n } of the board.
 */
export function quickDraw(c1, c2, bInfo) {
  if (bInfo.n >= 5) return 0;
  const s1 = c1 & 3, s2 = c2 & 3;
  const sc = bInfo.suitCount;
  if (s1 === s2) { if (sc[s1] + 2 === 4) return 2; }
  else if (sc[s1] + 1 === 4 || sc[s2] + 1 === 4) return 2;
  const mask = bInfo.mask | (1 << (c1 >> 2)) | (1 << (c2 >> 2));
  if (HAS_STRAIGHT[mask]) return 0;
  const outs = POP[STRAIGHT_OUTS[mask] & ~(bInfo.n === 4 ? STRAIGHT_OUTS[bInfo.mask] : 0)];
  return outs >= 2 ? 2 : outs === 1 ? 1 : 0;
}

export function boardInfo(board) {
  const suitCount = [0, 0, 0, 0];
  let mask = 0;
  for (const c of board) { suitCount[c & 3]++; mask |= 1 << (c >> 2); }
  return { suitCount, mask, n: board.length };
}

export function rankName(r) { return RANK_NAME[r]; }
export function rankChar(r) { return RANK_CHARS[r]; }
