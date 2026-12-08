// Short-stack push/fold and re-shove model (Nash-inspired, antes and positions included).
//
// shoveModel(sit) computes, for every one of the 169 classes, the chip EV of going all-in
// now compared with folding:
//     EV(h) = P(all fold) * pot
//           + sum_i P(i is the first caller) * ((eq(h vs C_i) - prem_i) * finalPot_i - risk_i)
// where for each opponent i who can still act (in acting order):
//     E_i        = min(hero total, i's total)           effective stack
//     risk_i     = E_i - heroBet                         what the hero adds when called
//     finalPot_i = pot + risk_i + (E_i - bet_i)          heads-up pot after the call
//     req_i      = (E_i - bet_i) / finalPot_i + margin_i  equity i needs to call
//     C_i        = prior_i x [eq(v vs R) >= req_i]       i's calling range vs our range R
// prior_i is "any two" for players yet to act, or an estimated range for an opener/limper.
// The hero's range R and the callers' ranges are solved together by best-response
// iteration (6 damped rounds from a push-order guess), which lands close to Nash push/call
// charts for 2..10 players with any ante. Calls are soft-thresholded (2 percentage points)
// so the EVs vary smoothly. prem_i is an optional ICM equity premium when i covers us.
//
// Results are cached (LRU) by a rounded key of the situation, so repeated spots are free.
// The hero's actual hand gets an exact EV with card removal (handShoveEV): blockers change
// both the callers' calling frequencies and the equity when called.

import { NUM_CLASSES, CLASS_COMBOS, topRangeWith, rangeCombos, rangeToString } from './ranges.js';
import { PF_EQ, pfEquityTable, EQ_RANDOM_ORDER, availableCounts } from './equity.js';

const CACHE = new Map();
const CACHE_MAX = 400;

function softCall(eq, req) {
  const x = (eq - req) / 0.02 + 0.5;
  return x <= 0 ? 0 : x >= 1 ? 1 : x;
}

// Cache key: amounts in BB on a log scale (~4% buckets: the EVs are smooth in stack size),
// villains by their EFFECTIVE stack (a caller covering us at 80 BB or at 300 BB is the same
// spot), small amounts (bets) to 0.25 BB, margins/premiums to 0.001.
function cacheKey(sit) {
  const b = sit.bb;
  const lg = (x) => Math.round(Math.log1p(Math.max(0, x) / b) * 25);
  const r = (x) => Math.round(x / b / 0.25);
  let k = `${lg(sit.heroTotal)}|${r(sit.heroBet)}|${lg(sit.pot)}|${sit.iters || 6}`;
  for (const v of sit.villains) {
    k += `;${lg(Math.min(sit.heroTotal, v.total))},${r(v.bet)},${v.priorKey || '-'},${Math.round((v.margin || 0) * 1000)},${Math.round((v.prem || 0) * 1000)}`;
  }
  return k;
}

const round3 = (x) => Math.round((x || 0) * 1000) / 1000;

/**
 * @param {{ bb:number, heroTotal:number, heroBet:number, pot:number,
 *           villains: { total:number, bet:number, prior?:Float64Array|null, priorKey?:string,
 *                       margin?:number, prem?:number }[] }} sit
 * @returns {{ ev: Float64Array, range: Float64Array, callRanges: Float64Array[], groups: object[] }}
 */
export function shoveModel(sit) {
  const key = cacheKey(sit);
  const hit = CACHE.get(key);
  if (hit) { CACHE.delete(key); CACHE.set(key, hit); return hit; }

  const { heroTotal, heroBet, pot, bb } = sit;
  const vs = sit.villains;
  // group identical villains (same effective stack, bet, prior, margin, premium)
  const groups = [];
  const gIndex = [];
  for (const v of vs) {
    const E = Math.min(heroTotal, v.total);
    const risk = Math.max(0, E - heroBet);
    const finalPot = pot + risk + Math.max(0, E - v.bet);
    const margin = round3(v.margin), prem = round3(v.prem);
    const req = Math.max(0, E - v.bet) / Math.max(1, finalPot) + margin;
    const gk = `${E}|${v.bet}|${v.priorKey || '-'}|${margin}|${prem}`;
    let gi = groups.findIndex((g) => g.key === gk);
    if (gi < 0) {
      gi = groups.length;
      groups.push({ key: gk, E, risk, finalPot, req, prior: v.prior || null, prem, call: null, pCall: 0, eqTab: null });
    }
    gIndex.push(gi);
  }

  // initial guess: push-order width shrinking with depth and players behind
  const effBB = Math.max(1, Math.min(heroTotal, Math.max(...vs.map((v) => v.total), 1)) / bb);
  const width0 = Math.max(0.04, Math.min(0.9, (1.4 / Math.sqrt(vs.length + 0.5)) * Math.pow(8 / effBB, 0.7)));
  let R = topRangeWith(EQ_RANDOM_ORDER.start, EQ_RANDOM_ORDER.end, width0);
  const ev = new Float64Array(NUM_CLASSES);
  const ROUNDS = sit.iters || 6;
  for (let round = 0; round < ROUNDS; round++) {
    const eqVsR = pfEquityTable(R);
    for (const g of groups) {
      const call = new Float64Array(NUM_CLASSES);
      for (let v = 0; v < NUM_CLASSES; v++) {
        const pr = g.prior ? g.prior[v] : 1;
        if (pr <= 0) continue;
        call[v] = pr * softCall(eqVsR[v], g.req);
      }
      const priorCombos = g.prior ? rangeCombos(g.prior) : 1326;
      g.call = call;
      g.pCall = priorCombos > 0 ? rangeCombos(call) / priorCombos : 0;
      g.eqTab = pfEquityTable(call);
    }
    for (let h = 0; h < NUM_CLASSES; h++) {
      let reach = 1, e = 0;
      for (let i = 0; i < vs.length; i++) {
        const g = groups[gIndex[i]];
        if (g.pCall > 0) e += reach * g.pCall * ((g.eqTab[h] - g.prem) * g.finalPot - g.risk);
        reach *= 1 - g.pCall;
      }
      e += reach * pot;
      ev[h] = e;
    }
    const next = new Float64Array(NUM_CLASSES);
    for (let h = 0; h < NUM_CLASSES; h++) {
      const x = ev[h] / (0.3 * bb) + 0.5;
      next[h] = x <= 0 ? 0 : x >= 1 ? 1 : x;
    }
    if (round === 0) R = next;
    else for (let h = 0; h < NUM_CLASSES; h++) R[h] = 0.5 * R[h] + 0.5 * next[h];
  }
  const range = new Float64Array(NUM_CLASSES);
  for (let h = 0; h < NUM_CLASSES; h++) range[h] = ev[h] > 0 ? 1 : 0;
  const res = { ev, range, groups, gIndex, sit };
  CACHE.set(key, res);
  if (CACHE.size > CACHE_MAX) CACHE.delete(CACHE.keys().next().value);
  return res;
}

/**
 * EV (chips) of shoving a specific hand, with card removal: callers' ranges lose the combos
 * our cards block, which changes how often they call and our equity when they do.
 */
export function handShoveEV(model, c1, c2) {
  const avail = availableCounts([c1, c2]);
  const hc = (() => {
    const r1 = c1 >> 2, r2 = c2 >> 2, s = (c1 & 3) === (c2 & 3);
    const hi = Math.max(r1, r2), lo = Math.min(r1, r2);
    return hi === lo ? hi * 13 + hi : s ? hi * 13 + lo : lo * 13 + hi;
  })();
  const { groups, gIndex, sit } = model;
  const gStats = groups.map((g) => {
    let num = 0, den = 0, priorDen = 0;
    const row = hc * NUM_CLASSES;
    for (let v = 0; v < NUM_CLASSES; v++) {
      const pr = g.prior ? g.prior[v] : 1;
      if (pr > 0) priorDen += pr * avail[v];
      const w = g.call[v];
      if (w <= 0) continue;
      const n = w * avail[v];
      den += n;
      num += n * PF_EQ[row + v];
    }
    return { pCall: priorDen > 0 ? den / priorDen : 0, eq: den > 0 ? num / den : 0.5 };
  });
  let reach = 1, e = 0;
  for (let i = 0; i < sit.villains.length; i++) {
    const g = groups[gIndex[i]], s = gStats[gIndex[i]];
    if (s.pCall > 0) e += reach * s.pCall * ((s.eq - g.prem) * g.finalPot - g.risk);
    reach *= 1 - s.pCall;
  }
  e += reach * sit.pot;
  return { ev: e, pFold: reach, eqCalled: gStats.length ? gStats[0].eq : 0.5 };
}

/** Width (fraction of combos) of a model's shove range. */
export function shoveWidth(model) {
  let c = 0;
  for (let h = 0; h < NUM_CLASSES; h++) c += model.range[h] * CLASS_COMBOS[h];
  return c / 1326;
}

/** Compact chart text of a model's shove range. */
export function shoveChart(model) {
  return rangeToString(model.range, 0.5);
}

/** Range shifted by an EV threshold (in chips): classes with EV > thr. */
export function rangeAbove(model, thr) {
  const w = new Float64Array(NUM_CLASSES);
  for (let h = 0; h < NUM_CLASSES; h++) w[h] = model.ev[h] > thr ? 1 : 0;
  return w;
}

export function clearPushFoldCache() { CACHE.clear(); }
