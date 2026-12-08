// Postflop strategy.
//
// 1. Read the hand (handinfo.analyzeHand): made-hand class, draws and outs, board texture.
// 2. Estimate every live opponent's range (rangeest.villainComboRange: preflop role, then
//    street-by-street narrowing by their actions, believed with strength `read`), and run
//    a Monte Carlo against all of them at once (equity.mcEquity).
// 3. Decide:
//    No bet to face
//      value bet when eq >= fair + (1 - fair) * k + valueShift  (fair = 1/(opponents+1);
//        k = .30 flop, .33 turn, .40 river), occasionally slow-play dry-board monsters;
//      otherwise c-bet / barrel / stab / river-bluff with frequencies from texture,
//        position, number of opponents and the hand (draws and backdoors bluff first, hands
//        with showdown value check more), times the profile's cbet/barrel/stab/bluff knobs.
//      Shallow (stack <= 1.2 pots) with a decent hand: just get it in.
//    Facing a bet
//      need = pot odds - implied odds for strong draws (flop 6, turn 4 points when stacks
//        behind cover the pot) + reverse implied odds for one-pair hands on the flop
//        + 3 points per player still to act + profile callMargin + ICM premium for big calls.
//      raise for value at eq >= .76/.80/.84 (flop/turn/river, +.05 multiway) + raiseShift;
//      semi-bluff raise strong draws (check-raise more often), rare pure bluff raises
//        (maniacs); call if eq >= need (soft boundary: mixed near the threshold, wider on the
//        river so bluff-catchers fold to big bets at sensible frequencies); else fold.
//      Never fold the nuts / the nut flush on the river.
// Sizes: 33% pot on dry boards, 50% medium, 70% wet; turn >= 55%, river 65%; bigger
// multiway and with very strong hands; x profile sizing; maniacs overbet; easy bots and
// stations leak sizing tells; bets that would leave less than ~1/3 pot behind become shoves.

import { analyzeHand } from './handinfo.js';
import { villainComboRange } from './rangeest.js';
import { ComboSampler, mcEquity } from './equity.js';
import { icmPremium } from './icm.js';
import { scoreIndices } from '../engine/evaluator.js';
import { clamp, raiseAction, allinAction, callAction, foldAction, pct } from './util.js';

function soft(x, width) {
  const v = x / width + 0.5;
  return v <= 0 ? 0 : v >= 1 ? 1 : v;
}

/** True if no two-card holding beats our hand on a 5-card board. */
export function isNuts(hole, board) {
  if (board.length < 5) return false;
  const c = new Int8Array(7);
  c[0] = hole[0]; c[1] = hole[1];
  for (let i = 0; i < 5; i++) c[2 + i] = board[i];
  const mine = scoreIndices(c, 7);
  const dead = new Uint8Array(52);
  for (let i = 0; i < 7; i++) dead[c[i]] = 1;
  for (let a = 0; a < 52; a++) {
    if (dead[a]) continue;
    for (let b = a + 1; b < 52; b++) {
      if (dead[b]) continue;
      c[0] = a; c[1] = b;
      if (scoreIndices(c, 7) > mine) return false;
    }
  }
  return true;
}

function readFor(B, villain) {
  let r = B.p.read;
  if (B.p.exploit && B.opp) {
    const c = B.opp.classify(villain.name);
    if (c === 'maniac') r *= 0.75;
    else if (c === 'lag') r *= 0.92;
    else if (c === 'station') r *= 1.15;
    else if (c === 'nit') r *= 1.2;
  }
  return Math.round(r * 20) / 20;
}

/** Exploit summary vs the live opponents (pro only). */
function exploitMods(ctx, B) {
  const m = { bluff: 1, value: 0, sizing: 1, slowplay: 1, call: 0 };
  if (!B.p.exploit || !B.opp) return m;
  const kinds = ctx.opps.map((o) => B.opp.classify(o.name));
  const hu = kinds.length === 1;
  if (kinds.some((k) => k === 'station')) {
    m.bluff *= 0.35;
    if (hu) { m.value -= 0.04; m.sizing *= 1.15; }
  }
  if (kinds.length && kinds.every((k) => k === 'nit')) { m.bluff *= 1.3; m.value += 0.02; }
  if (hu && kinds[0] === 'maniac') { m.slowplay *= 1.8; m.bluff *= 0.6; m.call -= 0.015; }
  return m;
}

function cbetBase(tex, ip, nOpp) {
  let f = tex.wet < 0.25 ? 0.78 : tex.wet < 0.5 ? 0.62 : 0.45;
  if (!ip) f *= 0.75;
  if (nOpp === 2) f *= 0.5; else if (nOpp >= 3) f *= 0.3;
  return f;
}

function betSize(ctx, B, eq, info, kind, mods) {
  const p = B.p;
  const tex = info.tex;
  const street = ctx.street;
  let f = tex.wet < 0.25 ? 0.33 : tex.wet < 0.5 ? 0.5 : 0.7;
  if (street === 'turn') f = Math.max(f, 0.55) + (tex.wet > 0.5 ? 0.1 : 0);
  if (street === 'river') f = 0.65;
  if (ctx.opps.length >= 2) f += 0.1;
  if (kind === 'value' && eq > 0.85 && street !== 'flop') f += 0.15;
  f *= p.sizing;
  if (kind === 'value') f *= mods.sizing;
  if (p.overbet > 0 && street !== 'flop' && B.rng.chance(p.overbet)) f = 1.2 + 0.5 * B.rng.next();
  if (p.sizeTell > 0) f *= kind === 'value' ? 1 + p.sizeTell * clamp((eq - 0.6) * 2, 0, 0.8) : 1 - 0.4 * p.sizeTell;
  return clamp(f, 0.2, 2);
}

function makeBet(ctx, B, eq, info, kind, mods, why) {
  const f = betSize(ctx, B, eq, info, kind, mods);
  const amount = Math.max(ctx.bb, f * ctx.pot);
  // commit: a bet leaving less than ~1/3 of the resulting pot behind becomes a shove
  if (ctx.stack - amount < 0.35 * (ctx.pot + 2 * amount)) {
    if (kind === 'value' || B.p.overbet >= 0.1 || ctx.stack <= ctx.pot * 0.6) return allinAction(ctx, `${why} (all-in: the stack is small vs the pot)`);
    return { type: 'check', why: 'Check: a bluff would commit the stack' };
  }
  return raiseAction(ctx, ctx.currentBet + amount, `${why} (${Math.round(f * 100)}% pot)`);
}

export function postflopDecide(ctx, B) {
  const p = B.p;
  const rng = B.rng;
  const street = ctx.street;
  const river = street === 'river';
  const info = analyzeHand(ctx.hole, ctx.board);
  const tex = info.tex;
  const nOpp = ctx.opps.length;
  const mods = exploitMods(ctx, B);

  // ---- equity vs narrowed ranges ----
  const samplers = ctx.opps.map((o) => new ComboSampler(villainComboRange(ctx, o.seat, B, readFor(B, o), B.handCache)));
  const iters = Math.max(120, Math.round(p.iters * (nOpp > 1 ? 0.75 : 1)));
  const mc = mcEquity(ctx.hole, ctx.board, samplers, iters, B.mcRng || rng);
  let eq = mc.eq;
  if (p.noise > 0) eq = clamp(eq + rng.normal(0, p.noise), 0, 1);
  const nuts = river ? isNuts(ctx.hole, ctx.board) : false;
  const lock = nuts || (info.nutFlush && river);
  const base = { equity: mc.eq, hand: `${info.desc}${info.draws.desc ? ` + ${info.draws.desc}` : ''}`, draws: info.draws.desc, lockNoFold: lock };
  if (nuts) eq = Math.max(eq, 0.99);

  const fair = 1 / (nOpp + 1);
  const k = street === 'flop' ? 0.3 : street === 'turn' ? 0.33 : 0.4;
  const valueTh = fair + (1 - fair) * k + p.valueShift + mods.value;
  const prev = street === 'flop' ? null : street === 'turn' ? 'flop' : 'turn';
  const wasAgg = prev === null ? ctx.pre.aggressor === ctx.seat : ctx.streetInfo[prev].aggressor === ctx.seat;
  const strongDraw = info.draws.outs >= 8;
  const weakDraw = !strongDraw && (info.draws.outs >= 4 || info.draws.bdfd);
  const label = `${info.desc}${info.draws.desc ? ` + ${info.draws.desc}` : ''}`;

  // ================= no bet to face =================
  if (ctx.toCall === 0) {
    // shallow: get it in with a good hand
    if (ctx.stack <= 1.2 * ctx.pot && eq >= Math.max(0.5, valueTh - 0.1) && ctx.canRaise) {
      return { ...allinAction(ctx, `${label}: ${pct(eq)} equity and a short stack vs the pot: all-in`), ...base };
    }
    if (eq >= valueTh || nuts) {
      const trapP = p.slowplay * mods.slowplay * (ctx.ip ? 0.8 : 1.2);
      if (!river && eq > 0.85 && (tex.dry || tex.paired) && rng.chance(trapP)) {
        return { type: 'check', why: `Slow-play ${label} on a dry board`, ...base };
      }
      return { ...makeBet(ctx, B, eq, info, 'value', mods, `Value bet ${label}: ~${pct(eq)} equity vs ${nOpp > 1 ? `${nOpp} opponents` : 'their range'}`), ...base };
    }
    let handMult;
    if (river) handMult = info.madeRank <= 1 ? 1 : 0.1;
    else if (strongDraw) handMult = 1.35;
    else if (weakDraw || info.made === 'overcards') handMult = 1.0;
    else if (info.madeRank >= 2) handMult = street === 'flop' ? 0.75 : 0.45;
    else handMult = street === 'flop' ? 0.85 : 0.55;
    let freq;
    let kind;
    if (river) {
      const blocker = (tex.flushPossible && ctx.hole.some((c) => (c & 3) === tex.flushSuit && (c >> 2) >= 10)) || ctx.hole.some((c) => (c >> 2) === 12);
      freq = p.riverBluff * (wasAgg ? 1 : 0.5) * handMult * (nOpp === 1 ? 1 : 0.2) * (blocker ? 1.3 : 1);
      kind = 'river bluff';
    } else if (wasAgg && street === 'flop') {
      freq = cbetBase(tex, ctx.ip, nOpp) * p.cbet * handMult;
      kind = 'c-bet';
    } else if (wasAgg) {
      freq = (ctx.ip ? 0.45 : 0.35) * (nOpp === 1 ? 1 : 0.4) * p.barrel * handMult;
      kind = 'barrel';
    } else {
      const checkedTo = ctx.cs.actions.length > 0 || ctx.ip;
      freq = checkedTo ? p.stab * 0.35 * (nOpp === 1 ? 1 : 0.3) * handMult : p.stab * 0.15 * handMult;
      kind = 'stab';
    }
    freq *= mods.bluff;
    if (ctx.canRaise && rng.chance(clamp(freq, 0, 0.95))) {
      const why = strongDraw ? `Semi-bluff ${kind} with ${label} (${info.draws.outs} outs)` : `${kind[0].toUpperCase()}${kind.slice(1)} with ${label}`;
      return { ...makeBet(ctx, B, eq, info, 'bluff', mods, why), ...base };
    }
    return { type: 'check', why: `Check ${label} (~${pct(eq)} equity)`, ...base };
  }

  // ================= facing a bet =================
  const aggSeat = ctx.cs.aggressor !== null ? ctx.cs.aggressor : (ctx.opps[0] && ctx.opps[0].seat);
  const stackAfter = ctx.stack - ctx.toCall;
  // Equity needed to call = pot odds + these parts (positive = harder to call). The parts are kept for the
  // coach (QA-04), so its reason names what really drove the decision.
  const parts = [];
  if (!river) {
    if (strongDraw && stackAfter > ctx.pot * 0.8) parts.push({ k: 'implied', add: street === 'flop' ? -0.06 : -0.04, label: `your draw (${info.draws.outs} outs) has implied odds` });
    else if (info.draws.outs >= 4 && stackAfter > ctx.pot) parts.push({ k: 'implied', add: -0.02, label: 'your draw has some implied odds' });
    if (street === 'flop' && info.madeRank >= 2 && info.madeRank <= 4) parts.push({ k: 'rio', add: 0.015, label: 'one pair has reverse implied odds (you pay off when beaten)' });
  }
  if (ctx.behind.length) parts.push({ k: 'behind', add: 0.03 * ctx.behind.length, label: `${ctx.behind.length} player${ctx.behind.length > 1 ? 's' : ''} still to act behind you` });
  // QA-23: loose callers (stations, negative call margins) are sticky with pairs and draws, not with air.
  const hasPair = info.madeRank >= 2;
  const drawing = !river && info.draws.outs >= 4;
  let callM = p.callMargin + mods.call;
  if (callM < 0 && !hasPair && !drawing) callM = 0.02;
  if (callM) parts.push({ k: 'margin', add: callM, label: callM > 0 ? 'a bet usually means a real hand' : 'they bluff enough to call wider' });
  // QA-23: no big call-offs with nothing. A call of >= 40 BB (or half the stack when that is >= 25 BB) with
  // no pair and no strong draw is a fold, unless the bettor is a known maniac (the pro's read) or we hold the
  // nuts; and a deep call with one pair needs a few points more (they rarely bet this much with worse).
  const toCallBB = ctx.toCall / ctx.bb;
  const bigCall = toCallBB >= 40 || (ctx.toCall >= 0.5 * ctx.stack && toCallBB >= 25);
  const aggName = aggSeat !== undefined && aggSeat !== null && ctx.bySeat[aggSeat] ? ctx.bySeat[aggSeat].name : null;
  const maniacRead = !!(p.exploit && B.opp && aggName && B.opp.classify(aggName) === 'maniac');
  if (bigCall && !hasPair && !(strongDraw && !river) && !lock && !maniacRead) {
    parts.push({ k: 'air', add: 1, label: `calling off ${Math.round(toCallBB)} BB with no pair and no draw is never right here` });
  } else if (toCallBB >= 30 && info.cat === 1 && !(strongDraw && !river) && !lock) {
    const add = clamp(0.03 * toCallBB / 30, 0.03, 0.08) * (callM < 0 ? 0.5 : 1);
    parts.push({ k: 'deep', add, label: `a ${Math.round(toCallBB)} BB call with one pair: big bets are rarely worse hands` });
  }
  let prem = 0;
  if (ctx.toCall >= 0.3 * ctx.stackTotal && aggSeat !== undefined && aggSeat !== null) prem = icmPremium(ctx, aggSeat, p.icm);
  if (prem) parts.push({ k: 'icm', add: prem, label: `ICM adds ~${pct(prem)} (busting costs more than doubling up gains)` });
  let need = ctx.potOdds;
  for (const q of parts) need += q.add;
  const oddsTxt = `getting ${((ctx.cappedPot) / ctx.toCall).toFixed(1)}:1, need ${pct(ctx.potOdds)}${prem > 0.005 ? ` (+${pct(prem)} ICM)` : ''}`;
  const info2 = { ...base, potOdds: ctx.potOdds, icm: prem, need, needWhy: parts, R: 1, realized: eq };

  const raiseTh = (river ? 0.84 : street === 'turn' ? 0.8 : 0.76) + p.raiseShift + (nOpp > 1 ? 0.05 : 0);
  const raiseTo = (f) => ctx.currentBet + f * (ctx.pot + ctx.toCall);
  const raise = (f, why) => {
    const to = raiseTo(f);
    if (to >= 0.55 * ctx.stackTotal) return allinAction(ctx, `${why}: all-in`);
    return raiseAction(ctx, to, why);
  };
  if (ctx.canRaise && (eq >= raiseTh || nuts)) {
    const slow = !river && !nuts && rng.chance(p.slowplay * 0.6 * mods.slowplay * (tex.dry ? 1 : 0.3));
    if (!slow) return { ...raise(0.75 * p.sizing, `Raise for value with ${label} (~${pct(eq)} equity)`), ...info2 };
    return { ...callAction(ctx, `Slow-play: just call with ${label}`), ...info2 };
  }
  if (ctx.canRaise && !river && strongDraw && nOpp >= 1) {
    const prob = p.semiBluffRaise * (ctx.iCheckedThisStreet ? p.checkRaise : 0.6) * (nOpp === 1 ? 1 : 0.3) * (street === 'flop' ? 1 : 0.6) * mods.bluff;
    if (rng.chance(clamp(prob, 0, 0.9))) {
      return { ...raise(0.8 * p.sizing, `${ctx.iCheckedThisStreet ? 'Check-raise' : 'Raise'} as a semi-bluff with ${label} (${info.draws.outs} outs)`), ...info2 };
    }
  }
  if (ctx.canRaise && eq < 0.25 && nOpp === 1) {
    const prob = p.bluff * 0.08 * (river ? 0.6 : 1) * (p.overbet >= 0.1 ? 2 : 1) * mods.bluff;
    if (rng.chance(prob)) return { ...raise(0.9 * p.sizing, `Bluff-raise with ${label}`), ...info2 };
  }
  const x = eq - need;
  if (lock || rng.next() < soft(x, river ? 0.05 : 0.03)) {
    if (ctx.canRaise && stackAfter < 0.25 * (ctx.pot + ctx.toCall) && eq >= 0.45) {
      return { ...allinAction(ctx, `${label}: committed, ${pct(eq)} equity: all-in`), ...info2 };
    }
    return { ...callAction(ctx, `Call: ${oddsTxt}; ~${pct(eq)} equity with ${label}`), ...info2 };
  }
  return { ...foldAction(ctx, `Fold: ${oddsTxt}; only ~${pct(eq)} equity with ${label}`), ...info2 };
}

