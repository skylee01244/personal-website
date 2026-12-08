// Opponent range estimation.
//
// Preflop: each opponent's range comes from their last voluntary preflop action and the
// situation it was taken in (open from a position, limp, flat, 3-bet, 4-bet, shove, BB
// check, SB complete). Widths start from population defaults (a live field plays a little
// looser than the charts) and, for exploit-aware bots, are scaled by the opponent's tracked
// VPIP/PFR.
//
// Postflop: the preflop range is expanded to 1326 combos (minus dead cards) and narrowed
// street by street with action multipliers keyed on each combo's hand-strength percentile
// inside the range on that street's board (plus a draw flag):
//   bet    f = 0.22 + 0.78 * pct^1.6   (draws >= 0.75, gutshots >= 0.45)
//   raise  f = 0.10 + 0.90 * pct^2.6   (draws >= 0.55)
//   call   f = 0.30 if pct < 0.25 (air), 0.8 if pct > 0.93 (would often raise), else 1;
//          draws 1.0
//   check  f = 0.6 if pct > 0.9 (most strong hands bet), else 1
// Each factor is raised to the power `read` (the observer's belief in the action: a
// station barely narrows, a nit narrows hard; the pro adapts to the opponent's aggression).
// States at the end of finished streets are cached per hand, so a river decision only
// narrows the river.

import {
  NUM_CLASSES, NUM_COMBOS, COMBO_C1, COMBO_C2, topRange, topRangeWith, subtractRange, parseRange,
  mixRanges,
} from './ranges.js';
import { STRENGTH_ORDER, comboWeights } from './equity.js';
import { scoreIndices } from '../engine/evaluator.js';
import { boardInfo, quickDraw } from './handinfo.js';
import { shoveModel } from './pushfold.js';

/** Raise-first-in widths by fromBtn (0 = BTN, 1 = CO, ...), 9-max charts with a BB ante. */
export const BASE_OPEN = [0.44, 0.27, 0.205, 0.17, 0.145, 0.13, 0.12, 0.11, 0.10, 0.10];
export const SB_OPEN = 0.42;   // SB first in vs the BB
export const HU_SB_OPEN = 0.8; // heads-up button
const POP_LOOSE = 1.12;        // live population opens a bit wider than the charts

export function baseOpenWidth(pos, hu) {
  if (hu) return HU_SB_OPEN;
  if (pos.fromBtn === -1) return SB_OPEN;
  if (pos.fromBtn < 0) return 0.3;
  return BASE_OPEN[Math.min(pos.fromBtn, BASE_OPEN.length - 1)];
}

export const BLUFF_3BET = parseRange('A5s-A2s, K9s-K6s, Q9s, J9s, T8s, 98s, 87s, 76s, 65s, 54s, KJo:0.5, QJo:0.5, ATo:0.5');
const LIMP_RANGE = subtractRange(topRange(0.45), topRange(0.045), 0.8);
const SB_COMPLETE = subtractRange(topRange(0.65), topRange(0.06), 0.8);
const BB_CHECK = subtractRange(new Float64Array(NUM_CLASSES).fill(1), topRange(0.1), 0.85);
const strengthTop = (w) => topRangeWith(STRENGTH_ORDER.start, STRENGTH_ORDER.end, Math.max(0, Math.min(1, w)));

/**
 * Stats-based looseness multiplier for an opponent (1 = population default). The baselines are the live
 * field of change 0015 (F-08): PFR ~11% for a regular (fewer isolations and 3-bets than in change 0005, same
 * opening ranges), VPIP - PFR ~8% (more flats and over-limps), 3-bet ~2.3% per chance.
 */
function loosenessOf(B, seat, ctx, kind) {
  if (!B || !B.p.exploit || !B.opp) return 1;
  const st = B.opp.statsFor(ctx.bySeat[seat] && ctx.bySeat[seat].name);
  if (!st || st.hands < 20) return 1;
  if (kind === 'open') return Math.max(0.45, Math.min(3, (st.pfr + 0.02) / 0.14));
  if (kind === 'call') return Math.max(0.5, Math.min(2.5, (st.vpip - st.pfr + 0.03) / 0.11));
  if (kind === 'agg') return Math.max(0.6, Math.min(3, (st.threeBet + 0.01) / 0.033));
  return 1;
}

/** Chips each seat had in front of them before preflop action index `idx`. */
function betsBefore(ctx, idx) {
  const bets = {};
  for (const p of ctx.inHand) {
    const total = p.stack + p.bet;
    if (p.seat === ctx.view.sbSeat) bets[p.seat] = Math.min(ctx.sb, total);
    else if (p.seat === ctx.view.bbSeat) bets[p.seat] = Math.min(ctx.bb, total);
    else bets[p.seat] = 0;
  }
  const pre = ctx.streetInfo.preflop.actions;
  for (let i = 0; i < idx && i < pre.length; i++) bets[pre[i].seat] = pre[i].to;
  return bets;
}

/** Antes (dead money not in street bets) during preflop. */
function deadPreflop(ctx) {
  if (ctx.street !== 'preflop') {
    // reconstruct from totals: antes are what the BB / everyone put in beyond the preflop bets
    return ctx.anteTotal;
  }
  let bets = 0;
  for (const p of ctx.players) bets += p.bet;
  return Math.max(0, ctx.pot - bets);
}

/**
 * Estimated shove range of `seat` for the all-in raise at preflop action index `idx`
 * (an open-shove or a re-shove over one raise uses the push model from the shover's seat;
 * deeper raise wars use strength order).
 */
export function shoveRangeOf(ctx, seat, idx, B) {
  const pre = ctx.streetInfo.preflop.actions;
  let nRaisesBefore = 0, limpsBeforeOpen = 0;
  let cur = ctx.bb;
  let openerSeat = null, openTo = 0;
  for (let i = 0; i < idx; i++) {
    const a = pre[i];
    if ((a.action === 'raise' || a.action === 'bet' || a.action === 'allin') && a.to > cur) {
      nRaisesBefore++; cur = a.to;
      if (nRaisesBefore === 1) { openerSeat = a.seat; openTo = a.to; }
    } else if (a.action === 'call' && nRaisesBefore === 0) limpsBeforeOpen++;
  }
  const shover = ctx.bySeat[seat];
  const total = shover.stack + shover.bet;
  const loose = loosenessOf(B, seat, ctx, nRaisesBefore === 0 ? 'open' : 'agg');
  if (nRaisesBefore >= 2) {
    const w = (nRaisesBefore === 2 ? 0.05 : 0.03) * Math.max(1, ctx.bb * 25 / Math.max(total, 1)) * loose;
    return strengthTop(Math.min(0.5, w));
  }
  const bets = betsBefore(ctx, idx);
  const dead = deadPreflop(ctx);
  let pot = dead;
  for (const s in bets) pot += bets[s];
  const heroBet = bets[seat] || 0;
  // players who could still call the shove at that time: everyone not folded before idx
  const foldedBefore = new Set();
  for (let i = 0; i < idx; i++) if (pre[i].action === 'fold') foldedBefore.add(pre[i].seat);
  const order = ctx.order;
  const sIdx = order.indexOf(seat);
  const villains = [];
  for (let k = 1; k < order.length; k++) {
    const s = order[(sIdx + k) % order.length];
    if (foldedBefore.has(s) || s === seat) continue;
    const p = ctx.bySeat[s];
    if (!p) continue;
    const v = { total: p.stack + p.bet, bet: bets[s] || 0 };
    if (s === openerSeat) { v.prior = openRangeOf(ctx, s, B, limpsBeforeOpen); v.priorKey = `open${ctx.pos[s]?.fromBtn}${limpsBeforeOpen ? `iso${limpsBeforeOpen}` : ''}`; }
    villains.push(v);
  }
  if (!villains.length) return strengthTop(0.3);
  const m = shoveModel({ bb: ctx.bb, heroTotal: total, heroBet, pot, villains });
  // population: a bit tighter than the solver at <= 15 BB; scaled by tracked looseness
  const thr = (loose >= 1 ? -0.3 * (loose - 1) : 0.6 * (1 - loose)) * ctx.bb + 0.1 * ctx.bb;
  const w = new Float64Array(NUM_CLASSES);
  for (let h = 0; h < NUM_CLASSES; h++) {
    const x = (m.ev[h] - thr) / (0.5 * ctx.bb) + 0.5;
    w[h] = x <= 0 ? 0 : x >= 1 ? 1 : x;
  }
  // nobody shoves 100% of hands except tiny stacks; keep the premiums
  for (const h of PREMIUMS) w[h] = 1;
  return w;
}

const PREMIUMS = [];
{ const w = parseRange('TT+, AQs+, AKo'); for (let i = 0; i < NUM_CLASSES; i++) if (w[i] > 0) PREMIUMS.push(i); }

/**
 * Isolation raises are narrower than opens (F-08, change 0015): the population isolates `nLimpers` limpers with
 * about half its open width from that seat, minus 18% per extra limper (floor 40%), like preflop.js isoWidth.
 */
export const ISO_POP = 0.5;
export function isoFactor(nLimpers) {
  return nLimpers > 0 ? ISO_POP * Math.max(0.4, 1 - 0.18 * (nLimpers - 1)) : 1;
}

/** Raise-first-in range estimate of an opener (`nLimpers` > 0: an isolation raise over that many limpers). */
export function openRangeOf(ctx, seat, B, nLimpers = 0) {
  const pos = ctx.pos[seat] || { fromBtn: 3 };
  const w = baseOpenWidth(pos, ctx.hu) * POP_LOOSE * loosenessOf(B, seat, ctx, 'open') * isoFactor(nLimpers);
  return topRange(Math.min(0.95, w));
}

/** Preflop class range of `seat` from their preflop actions. */
export function preflopRangeOf(ctx, seat, B) {
  const acts = ctx.pre.seatActions[seat] || [];
  const pre = ctx.streetInfo.preflop.actions;
  // replay preflop to find the situation of each of this seat's actions
  let cur = ctx.bb, nR = 0, nLimps = 0, limpsAtRole = 0;
  let role = null, roleIdx = -1, openerSeat = null;
  pre.forEach((a, i) => {
    const agg = (a.action === 'raise' || a.action === 'bet' || a.action === 'allin') && a.to > cur;
    if (a.seat === seat) {
      if (agg) role = a.action === 'allin' ? `shove${nR}` : `raise${nR}`;
      else if (a.action === 'call') role = nR === 0 ? 'limp' : `call${nR}`;
      else if (a.action === 'check') role = 'check';
      roleIdx = i;
      limpsAtRole = nLimps;
    }
    if (agg) { nR++; cur = a.to; if (nR === 1) openerSeat = a.seat; }
    else if (a.action === 'call' && nR === 0) nLimps++;
  });
  if (!acts.length || role === null) {
    // no voluntary action yet: a blind who has not acted, or someone who has not acted
    return topRange(0.5);
  }
  const pos = ctx.pos[seat] || { fromBtn: 3, blind: null };
  if (role.startsWith('shove')) return shoveRangeOf(ctx, seat, roleIdx, B);
  switch (role) {
    case 'raise0': {
      return openRangeOf(ctx, seat, B, limpsAtRole);
    }
    case 'raise1': {
      // F-08 (change 0015): the population 3-bets mostly for value (QQ+/AK vs early opens, ~6% vs the button)
      // with few bluffs; change 0005 assumed 3.5% + 9% x the opener's width plus 30% of the bluff candidates.
      const ow = openerSeat !== null ? baseOpenWidth(ctx.pos[openerSeat] || { fromBtn: 3 }, ctx.hu) : 0.2;
      const loose = loosenessOf(B, seat, ctx, 'agg');
      const value = strengthTop((0.025 + 0.075 * ow) * loose);
      return mixRanges(value, 1, BLUFF_3BET, 0.15 * Math.min(1.5, loose));
    }
    case 'raise2': return mixRanges(strengthTop(0.028 * loosenessOf(B, seat, ctx, 'agg')), 1, parseRange('A5s-A4s'), 0.3);
    case 'limp': return pos.blind === 'sb' ? SB_COMPLETE : LIMP_RANGE;
    case 'check': return BB_CHECK;
    case 'call1': {
      const ow = openerSeat !== null ? baseOpenWidth(ctx.pos[openerSeat] || { fromBtn: 3 }, ctx.hu) : 0.2;
      const bbBonus = pos.blind === 'bb' ? 0.22 : pos.blind === 'sb' ? 0.04 : 0.02;
      const width = Math.min(0.75, (ow * 0.75 + bbBonus) * loosenessOf(B, seat, ctx, 'call'));
      return subtractRange(topRange(width), strengthTop(0.025), 0.7);
    }
    default: {
      // called a 3-bet or more
      const width = role === 'call2' ? 0.11 : 0.06;
      return subtractRange(strengthTop(width * loosenessOf(B, seat, ctx, 'call')), strengthTop(0.018), 0.6);
    }
  }
}

// ---------------------------------------------------------------------------
// Postflop narrowing
// ---------------------------------------------------------------------------

const _pack = new Float64Array(NUM_COMBOS);
const _score = new Int32Array(NUM_COMBOS);
const _pct = new Float64Array(NUM_COMBOS);
const _cards = new Int8Array(7);

/** Fills _pct[k] with each live combo's weighted strength percentile on `board`. */
function percentiles(w, board) {
  const nb = board.length;
  for (let i = 0; i < nb; i++) _cards[2 + i] = board[i];
  let n = 0;
  for (let k = 0; k < NUM_COMBOS; k++) {
    if (w[k] <= 0) continue;
    _cards[0] = COMBO_C1[k]; _cards[1] = COMBO_C2[k];
    const s = scoreIndices(_cards, nb + 2);
    _score[k] = s;
    _pack[n++] = s * 2048 + k;
  }
  const arr = _pack.subarray(0, n).sort();
  let total = 0;
  for (let i = 0; i < n; i++) total += w[arr[i] % 2048];
  let cum = 0, i = 0;
  while (i < n) {
    const s = Math.floor(arr[i] / 2048);
    let j = i, grp = 0;
    while (j < n && Math.floor(arr[j] / 2048) === s) { grp += w[arr[j] % 2048]; j++; }
    const pct = total > 0 ? (cum + grp / 2) / total : 0.5;
    for (let q = i; q < j; q++) _pct[arr[q] % 2048] = pct;
    cum += grp;
    i = j;
  }
  return n;
}

function factorFor(action, pct, draw) {
  switch (action) {
    case 'bet': {
      let f = 0.22 + 0.78 * Math.pow(pct, 1.6);
      if (draw === 2) f = Math.max(f, 0.75); else if (draw === 1) f = Math.max(f, 0.45);
      return f;
    }
    case 'raise':
    case 'allin': {
      let f = 0.1 + 0.9 * Math.pow(pct, 2.6);
      if (draw === 2) f = Math.max(f, 0.55);
      return f;
    }
    case 'call':
      if (draw === 2) return 1;
      if (pct < 0.25) return draw === 1 ? 0.6 : 0.3;
      if (pct > 0.93) return 0.8;
      return 1;
    case 'check':
      return pct > 0.9 ? 0.6 : 1;
    default:
      return 1;
  }
}

/** Apply one street of a villain's actions to combo weights `w` (in place). */
function narrowStreet(w, board, acts, read) {
  if (!acts.length) return;
  percentiles(w, board);
  const bi = boardInfo(board);
  // classify each action: a 'bet' after someone else's bet on this street is a raise
  for (const a of acts) {
    const kind = a.kind;
    if (kind === 'fold') continue;
    for (let k = 0; k < NUM_COMBOS; k++) {
      if (w[k] <= 0) continue;
      const d = quickDraw(COMBO_C1[k], COMBO_C2[k], bi);
      const f = factorFor(kind, _pct[k], d);
      w[k] *= read === 1 ? f : Math.pow(f, read);
    }
  }
}

const STREET_BOARD = { flop: 3, turn: 4, river: 5 };

/**
 * Narrowed combo weights for `seat` at the current decision point.
 * cache: per-hand Map (bot state) or null.
 */
export function villainComboRange(ctx, seat, B, read = 1, cache = null) {
  const dead = new Uint8Array(52);
  dead[ctx.hole[0]] = 1; dead[ctx.hole[1]] = 1;
  for (const c of ctx.board) dead[c] = 1;
  const streets = ['flop', 'turn', 'river'].slice(0, Math.max(0, ctx.streetNo));
  let w = null, startAt = 0;
  if (cache) {
    for (let i = streets.length - 1; i >= 0; i--) {
      const hit = cache.get(`${seat}|end:${streets[i]}|${read.toFixed(2)}`);
      if (hit && i < streets.length - 1) { w = Float64Array.from(hit); startAt = i + 1; break; }
    }
  }
  if (!w) {
    const classW = preflopRangeOf(ctx, seat, B);
    w = comboWeights(classW, dead);
  } else {
    for (let k = 0; k < NUM_COMBOS; k++) if (dead[COMBO_C1[k]] || dead[COMBO_C2[k]]) w[k] = 0;
  }
  for (let i = startAt; i < streets.length; i++) {
    const st = streets[i];
    const info = ctx.streetInfo[st];
    const acts = [];
    let betSeen = false;
    for (const a of info.actions) {
      const aggr = a.action === 'bet' || a.action === 'raise' || a.action === 'allin';
      if (a.seat === seat) {
        let kind = a.action;
        if (aggr) kind = betSeen ? 'raise' : 'bet';
        acts.push({ kind });
      }
      if (aggr) betSeen = true;
    }
    const board = ctx.board.slice(0, STREET_BOARD[st]);
    narrowStreet(w, board, acts, read);
    if (cache && i < streets.length - 1) cache.set(`${seat}|end:${st}|${read.toFixed(2)}`, Float64Array.from(w));
  }
  // never let a range vanish completely
  let tot = 0;
  for (let k = 0; k < NUM_COMBOS; k++) tot += w[k];
  if (tot <= 1e-9) return comboWeights(new Float64Array(NUM_CLASSES).fill(1), dead);
  return w;
}

export { strengthTop };
