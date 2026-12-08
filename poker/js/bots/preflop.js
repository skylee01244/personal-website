// Preflop strategy.
//
// Situations (from context.pre):
//   facing an all-in / a call that commits half the stack -> vsAllIn: equity vs the
//       estimated shove range (push model from the shover's seat) against pot odds + ICM
//       premium + profile margin; multiway uses Monte Carlo.
//   unopened, folded to me                -> firstIn: push/fold at <= pushFoldBB, otherwise
//       a raise-first-in range by position (fromBtn) x profile, open sizes 2.5x deep (live
//       festival sizing, change 0010), 2.25x at 25-40 BB, 2x shallower, SB 2.5-3x, x sizeOpen,
//       +1 BB per limper, snapped to whole chips; open-shoves at 13-18 BB only with a clear
//       edge; limps for the limping profiles (station, maniac, LAG, some nit set-mining from
//       early position); SB completes sometimes.
//   limpers in front                      -> iso-raise / over-limp / complete.
//   BB with limpers                       -> raise for value or check (never fold).
//   facing one open                       -> <= 26 BB: re-shove model (fold equity vs the
//       opener's range and players behind) or fold, sometimes flat; deeper: 3-bet value
//       (strength order, width tied to the opener's width), 3-bet bluffs (suited wheel aces,
//       suited connectors), flat by equity x realization vs pot odds (BB defence gets the
//       BB-ante odds), squeeze adjustments when there are callers.
//   I opened and face a 3-bet / 4-bet     -> 4-bet value / bluff, shove when shallow, call by
//       equity, else fold.
//   cold facing a 3-bet+                  -> 4-bet/shove the top, rare calls.
// AA and KK never fold preflop.

import { classId, inTopProb, inTopProbWith, rangePct, CLASS_INFO, className } from './ranges.js';
import { pfEquityHand, mcEquityVsClassRanges, STRENGTH_ORDER } from './equity.js';
import { shoveModel, handShoveEV, shoveWidth, shoveChart } from './pushfold.js';
import { openRangeOf, preflopRangeOf, shoveRangeOf, baseOpenWidth, BLUFF_3BET } from './rangeest.js';
import { icmPremium, firstInWidthMult, bubblePressure, stackShape } from './icm.js';
import { actsAfter } from './context.js';
import {
  clamp, raiseAction, allinAction, callAction, foldAction, realization, pct, bbs,
} from './util.js';

const AA = classId(12, 12, false), KK = classId(11, 11, false);
// At or below this depth every profile plays strictly push/fold first in (no limps, no
// min-raise-folds), apart from rare AA/KK min-raise traps.
export const PUSH_FOLD_FLOOR = 10.5;
// Minimum realised equity (equity x realization) for calling an open, whatever the margins.
export const TRASH_FLOOR = 0.17;

const strengthProb = (cls, w) => inTopProbWith(STRENGTH_ORDER.start, STRENGTH_ORDER.end, cls, w);

function soft(x, width) {
  const v = x / width + 0.5;
  return v <= 0 ? 0 : v >= 1 ? 1 : v;
}

/**
 * What a call/fold decision compared, for the coach (QA-04): the equity the price alone needs (pot odds),
 * the extra points on top (`needWhy`: [{ k, add, label }], positive = harder to call), and the realisation
 * factor R when the decision compares eq x R. The decision is "call iff eq x R >= need" (main line), i.e.
 * the raw equity needed is need / R.
 */
function priceInfo(ctx, eq, parts, R = 1) {
  let need = ctx.potOdds;
  const needWhy = [];
  for (const p of parts) if (p && Math.abs(p.add) > 1e-9) { need += p.add; needWhy.push(p); }
  return { equity: eq, potOdds: ctx.potOdds, need, needWhy, R, realized: eq * R };
}
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;

export function preflopDecide(ctx, B) {
  const pre = ctx.pre;
  const lr = pre.lastRaise;
  let res;
  const lrAllIn = lr && ctx.bySeat[lr.seat] && ctx.bySeat[lr.seat].allIn;
  if (ctx.toCall > 0 && lr && (lrAllIn || ctx.toCall >= ctx.stack * 0.5)) res = vsAllIn(ctx, B);
  else if (pre.nRaises === 0) {
    if (ctx.toCall === 0) res = bbOption(ctx, B);
    else if (pre.limpers.length === 0) res = firstIn(ctx, B);
    else res = vsLimpers(ctx, B);
  } else if (!pre.iRaised) {
    res = pre.nRaises === 1 ? vsOpen(ctx, B) : vsColdRaises(ctx, B);
  } else res = vsReraise(ctx, B);
  // AA / KK never fold preflop
  if ((ctx.cls === AA || ctx.cls === KK) && res.type === 'fold') {
    res = ctx.canRaise ? allinAction(ctx, 'Premium pair: never fold') : callAction(ctx, 'Premium pair: never fold');
  }
  return res;
}

// ---------------------------------------------------------------------------
// helpers
// ---------------------------------------------------------------------------

function noise(B, sd) {
  return B.p.noise > 0 ? B.rng.normal(0, sd * (B.p.noise / 0.02)) : 0;
}

/** Caller margin for an opponent in the push model (population calls a bit tight). */
function callerMargin(ctx, seat, B) {
  let m = 0.025;
  const t = ctx.tournament;
  if (t) {
    const pr = bubblePressure(t);
    if (pr > 0) {
      const p = ctx.bySeat[seat];
      const ratio = (p.stack + (p.totalIn || 0)) / Math.max(1, t.avgStack || 1);
      m += 0.08 * pr * stackShape(ratio);
    }
  }
  if (B.p.exploit && B.opp) {
    const c = B.opp.classify(ctx.bySeat[seat] && ctx.bySeat[seat].name);
    if (c === 'station' || c === 'maniac') m -= 0.05;
    else if (c === 'nit') m += 0.05;
  }
  return m;
}

/** ICM equity premium the hero pays when called by a player with `vTotal` chips. */
function shovePremium(ctx, vTotal, B) {
  const t = ctx.tournament;
  if (!t || B.p.icm <= 0) return 0;
  const pr = bubblePressure(t);
  if (pr <= 0) return 0;
  const avg = t.avgStack || ctx.stackTotal;
  const ratio = (ctx.stack + (ctx.me.totalIn || 0)) / Math.max(1, avg);
  const covers = vTotal >= ctx.stackTotal ? 1 : 0.45;
  return 0.09 * B.p.icm * pr * stackShape(ratio) * covers;
}

/** Push-model situation for an all-in now: everyone live who can still call. */
function shoveSituation(ctx, B, priors = {}) {
  const villains = [];
  const meIdx = ctx.order.indexOf(ctx.seat);
  for (let k = 1; k < ctx.order.length; k++) {
    const s = ctx.order[(meIdx + k) % ctx.order.length];
    const p = ctx.bySeat[s];
    if (!p || p.folded || p.allIn || s === ctx.seat) continue;
    const v = { total: p.stack + p.bet, bet: p.bet, margin: callerMargin(ctx, s, B), prem: 0 };
    v.prem = shovePremium(ctx, v.total, B);
    if (priors[s]) { v.prior = priors[s].range; v.priorKey = priors[s].key; }
    villains.push(v);
  }
  return { bb: ctx.bb, heroTotal: ctx.stackTotal, heroBet: ctx.myBet, pot: ctx.pot, villains };
}

function shoveEVFor(ctx, B, priors) {
  const sit = shoveSituation(ctx, B, priors);
  if (!sit.villains.length) return null;
  const model = shoveModel(sit);
  const h = handShoveEV(model, ctx.hole[0], ctx.hole[1]);
  return { model, ev: h.ev, pFold: h.pFold, eqCalled: h.eqCalled };
}

function limperPriors(ctx) {
  const pri = {};
  for (const s of ctx.pre.limpers) {
    const pos = ctx.pos[s] || {};
    pri[s] = { range: preflopRangeOf(ctx, s, null), key: pos.blind === 'sb' ? 'sbcomplete' : 'limp' };
  }
  return pri;
}

/**
 * How much of a profile's additive widening (openAdd) applies at a position (QA-04): all of it on the
 * button, less and less toward early position, so a 9-max UTG range stays a real UTG range (~13-18% for
 * the regs, not ~25-28%) while late positions keep the live population's wide steals. fromBtn 0 = BTN.
 */
export const OPEN_ADD_BY_POS = [1, 0.9, 0.7, 0.5, 0.35];

function openWidth(ctx, B) {
  const p = B.p;
  const pos = ctx.myPos;
  let w;
  if (ctx.hu) w = 0.8 * Math.min(1.25, Math.max(0.55, p.openMult));
  else if (pos.blind === 'sb') w = p.sbOpen;
  else w = baseOpenWidth(pos, false) * p.openMult + p.openAdd * OPEN_ADD_BY_POS[Math.min(Math.max(0, pos.fromBtn), OPEN_ADD_BY_POS.length - 1)];
  w *= firstInWidthMult(ctx, p.icm);
  if (ctx.effBB < 25) w *= 0.92;
  if (p.exploit && B.opp && pos.fromBtn >= 0 && pos.fromBtn <= 1) {
    // steal more vs tight blinds, less vs sticky ones
    let adj = 1;
    for (const s of ctx.order.slice(-2)) {
      const c = B.opp.classify(ctx.bySeat[s] && ctx.bySeat[s].name);
      if (c === 'nit') adj *= 1.1; else if (c === 'station' || c === 'maniac') adj *= 0.93;
    }
    w *= adj;
  }
  return clamp(w, 0.01, 0.95);
}

/**
 * Open size in BB (QA-12: a live festival field opens 2.5-3x deep, not the online 2.2x). Deep 2.5x
 * (3x from the SB), 25-40 BB 2.25x, shallower 2x, times the profile's sizeOpen (nit 2.75x, station 3x,
 * maniac 3.25x deep). raiseAction then snaps the amount to whole chips (500 at 100/200, 800 at 100/300).
 */
function openSizeBB(ctx, B) {
  const effBB = ctx.effBB;
  const sb = ctx.myPos.blind === 'sb';
  let s;
  if (effBB > 40) s = sb ? 3.0 : 2.5;
  else if (effBB > 25) s = sb ? 2.75 : 2.25;
  else s = sb ? 2.5 : 2.0;
  s *= B.p.sizeOpen;
  if (B.p.sizeTell > 0) {
    if (strengthProb(ctx.cls, 0.035) > 0.5) s *= 1 + B.p.sizeTell;
    else if (inTopProb(ctx.cls, 0.2) < 0.5) s *= 1 - 0.3 * B.p.sizeTell;
  }
  return Math.max(2, s);
}

function openRaise(ctx, B, why) {
  const limpers = ctx.pre.limpers.length;
  const sizeBB = openSizeBB(ctx, B) + limpers;
  const to = sizeBB * ctx.bb;
  if (to >= 0.42 * ctx.stackTotal) return allinAction(ctx, `${why} (a raise would commit me: shove)`);
  return raiseAction(ctx, to, why);
}

// ---------------------------------------------------------------------------
// situations
// ---------------------------------------------------------------------------

function pushFold(ctx, B, priors = {}, label = 'shove') {
  const p = B.p;
  const r = shoveEVFor(ctx, B, priors);
  if (!r) return callAction(ctx, 'Nobody left to act');
  const evBB = r.ev / ctx.bb;
  const thr = p.pushAdj + noise(B, 0.15);
  const prob = soft(evBB - thr, 0.4);
  const chart = `${bbs(ctx.eff, ctx.bb)} ${ctx.myPos.label}: ${label} range ~${pct(shoveWidth(r.model))} (${shoveChart(r.model)})`;
  const premium = ctx.cls === AA || ctx.cls === KK;
  if (premium && ctx.effBB >= 7 && ctx.canRaise && B.rng.chance(0.04) && ctx.pre.nRaises === 0) {
    return { ...raiseAction(ctx, 2 * ctx.bb, `Trap: min-raise ${className(ctx.cls)} at ${bbs(ctx.eff, ctx.bb)}`), chart };
  }
  if (B.rng.next() < prob) {
    return { ...allinAction(ctx, `${bbs(ctx.eff, ctx.bb)} in ${ctx.myPos.label}: ${className(ctx.cls)} is a +EV ${label} (${evBB >= 0 ? '+' : ''}${evBB.toFixed(2)} BB vs folding)`), chart, evBB };
  }
  return { ...foldAction(ctx, `${bbs(ctx.eff, ctx.bb)} in ${ctx.myPos.label}: ${className(ctx.cls)} is outside the ${label} range (${evBB.toFixed(2)} BB)`), chart, evBB };
}

function firstIn(ctx, B) {
  const p = B.p;
  const cls = ctx.cls;
  const pos = ctx.myPos;
  if (ctx.effBB <= Math.max(PUSH_FOLD_FLOOR, p.pushFoldBB + noise(B, 0.6))) return pushFold(ctx, B);
  const w = openWidth(ctx, B);
  const inOpen = inTopProb(cls, w);
  // 13-18 BB: open-shove hands that do not want to face a 3-bet shove. Live players do this only with a
  // clear edge (QA-12: the Final Day had far more all-ins than a live table), hence the 1 BB hurdle.
  if (ctx.effBB <= 18 && p.pushAdj < 0.5 && strengthProb(cls, 0.05) < 0.5) {
    const r = shoveEVFor(ctx, B, {});
    if (r && r.ev / ctx.bb > 1.0 + p.pushAdj && (inOpen < 0.5 || B.rng.chance(0.5))) {
      return { ...allinAction(ctx, `${bbs(ctx.eff, ctx.bb)} ${pos.label}: open-shove ${className(cls)} (+${(r.ev / ctx.bb).toFixed(2)} BB), too shallow to raise-fold`), chart: shoveChart(r.model) };
    }
  }
  if (B.rng.next() < inOpen) {
    return { ...openRaise(ctx, B, `${className(cls)} is in my ${pos.label} opening range (~${pct(w)})`), openWidth: w };
  }
  if (pos.blind === 'sb') {
    const cw = p.limp > 0 ? 0.85 : 0.7;
    if (B.rng.next() < p.sbComplete * inTopProb(cls, cw)) return callAction(ctx, 'Complete the small blind: cheap price vs the BB');
    return foldAction(ctx, `${className(cls)}: fold the small blind`);
  }
  if (p.limp > 0 && B.rng.next() < p.limp * inTopProb(cls, p.limpWidth)) {
    return callAction(ctx, `Limp ${className(cls)}`);
  }
  return foldAction(ctx, `${className(cls)} is outside my ${pos.label} opening range (~${pct(w)})`);
}

/**
 * Isolation width facing `nL` limpers (F-08, change 0015). A live field isolates far less than it opens: the
 * limper usually calls, everyone behind still acts, and over-limping is cheap. Width = the seat's open width x
 * the profile's isoMult (0.3 station ... 0.8 maniac) x a limper factor (each extra limper -18%, floor 40%).
 * At TAG strength that is ~7% from early position and ~27% on the button vs one limper (change 0005 used
 * isoMult 1.1-2.0, i.e. wider than the open range: 27 of 27 limps were raised in the 0013 run).
 */
export function isoWidth(ctx, B, nL) {
  return clamp(openWidth(ctx, B) * B.p.isoMult * Math.max(0.4, 1 - 0.18 * (nL - 1)), 0.01, 0.9);
}

function vsLimpers(ctx, B) {
  const p = B.p;
  const cls = ctx.cls;
  const nL = ctx.pre.limpers.length;
  if (ctx.effBB <= Math.max(PUSH_FOLD_FLOOR, p.pushFoldBB + noise(B, 0.6))) return pushFold(ctx, B, limperPriors(ctx), 'shove over limps');
  const iso = isoWidth(ctx, B, nL);
  if (B.rng.next() < inTopProb(cls, iso)) {
    const ip = ctx.myPos.fromBtn >= 0 && ctx.myPos.fromBtn <= 1;
    const sizeBB = (3 + nL) * (ip ? 1 : 1.15) * Math.sqrt(p.sizeOpen);
    const to = sizeBB * ctx.bb;
    if (to >= 0.42 * ctx.stackTotal) return allinAction(ctx, `Isolate ${nL} limper(s): shove`);
    return raiseAction(ctx, to, `Isolate ${nL} limper(s) with ${className(cls)}`);
  }
  const { pair, suited, hi, lo } = CLASS_INFO[cls];
  const playable = pair || (suited && (hi - lo <= 2 || hi === 12)) || inTopProb(cls, 0.12) > 0.5;
  const limpW = p.limpWidth > 0 ? p.limpWidth + 0.1 : 0.3;
  if (B.rng.next() < p.overLimp * (playable || p.limpWidth > 0 ? 1 : 0) * inTopProb(cls, limpW)) {
    return callAction(ctx, `Over-limp ${className(cls)} for implied odds`);
  }
  if (ctx.myPos.blind === 'sb' && B.rng.next() < p.sbComplete * inTopProb(cls, 0.6)) {
    return callAction(ctx, 'Complete the small blind in a limped pot');
  }
  return foldAction(ctx, `${className(cls)}: fold behind limpers`);
}

function bbOption(ctx, B) {
  const p = B.p;
  const nL = ctx.pre.limpers.length;
  const onlySB = nL === 1 && ctx.pos[ctx.pre.limpers[0]] && ctx.pos[ctx.pre.limpers[0]].blind === 'sb';
  // F-08: the BB raises limpers for value (~7% at TAG strength, ~5% for a nit, ~10% for a maniac) and
  // checks its option otherwise; vs a lone SB completion it attacks wider.
  const w = clamp((onlySB ? 0.2 : 0.07) * Math.pow(p.threeBet, 0.6), 0.02, 0.5);
  if (ctx.canRaise && B.rng.next() < strengthProb(ctx.cls, w)) {
    if (ctx.effBB <= p.pushFoldBB) return allinAction(ctx, 'Shove over the limp(s) from the BB');
    return raiseAction(ctx, (3.5 + nL) * ctx.bb, `Raise ${className(ctx.cls)} from the BB vs ${nL} limper(s)`);
  }
  return { type: 'check', why: 'Check my option in the big blind' };
}

/**
 * Value 3-bet width (strength order) vs one open whose estimated width is `oWidth` (F-08, change 0015):
 * 0.08 x oWidth^0.75 x threeBet. At TAG strength (threeBet 1.0): ~1.6% vs a 9-max UTG open (QQ+, AKs),
 * ~2.7% vs the HJ, ~3.2% vs the CO, ~4.7% vs the button (some of it flats in position instead, below). Change 0005 used 0.2 x oWidth^1.25 x threeBet with
 * threeBet 2.1 for the TAG: ~17% "value" vs a button open, and with ~5 players acting behind every open the
 * field 3-bet 28% of all hands dealt (0013 F-08).
 */
export function value3BetWidth(oWidth, threeBet) {
  return clamp(VALUE_3BET_K * Math.pow(oWidth, 0.75) * threeBet, 0.008, 0.3);
}
export const VALUE_3BET_K = 0.08;

function vsOpen(ctx, B) {
  const p = B.p;
  const cls = ctx.cls;
  const pre = ctx.pre;
  const lr = pre.lastRaise;
  const opener = lr.seat;
  const oPlayer = ctx.bySeat[opener];
  const oRange = openRangeOf(ctx, opener, B, pre.limpers.length);
  const oWidth = rangePct(oRange);
  const oTotal = oPlayer.stack + oPlayer.bet;
  const effBB = Math.min(ctx.stackTotal, oTotal) / ctx.bb;
  const nCallers = pre.callers.length;
  const ipVsOpener = actsAfter(ctx, ctx.seat, opener);
  const pos = ctx.myPos;
  const premium = cls === AA || cls === KK;
  const eq = pfEquityHand(ctx.hole[0], ctx.hole[1], oRange).eq;
  const ipReal = ipVsOpener && !pos.blind;
  const R = realization(cls, ipReal, 1 + nCallers, effBB);
  const parts = [{
    k: 'margin', add: pos.blind === 'bb' ? p.bbMargin : p.flatMargin,
    label: pos.blind === 'bb' ? 'calling a raise from the big blind needs an edge (you are often dominated)' : 'flatting a raise needs an edge (you are often dominated)',
  }];
  if (pos.blind === 'sb') parts.push({ k: 'sb', add: 0.03, label: 'from the small blind you play the whole hand out of position' });
  const behindN = ctx.behind.length * (pos.blind ? 0 : 1);
  if (behindN) parts.push({ k: 'behind', add: 0.02 * behindN, label: `${plural(behindN, 'player')} still to act can squeeze` });
  if (B.p.exploit && B.opp) {
    const c = B.opp.classify(oPlayer.name);
    if (c === 'maniac' || c === 'lag') parts.push({ k: 'read', add: -0.02, label: 'the raiser is loose' });
    else if (c === 'nit') parts.push({ k: 'read', add: 0.03, label: 'the raiser is tight' });
  }
  // F-08: deep and in position (not a blind), live players flat far more than they 3-bet: set value,
  // suited hands and broadways play the pot in position with implied odds. `ipFlat` points come off the need.
  if (ipReal && effBB > 40 && nCallers <= 1 && p.ipFlat > 0) {
    parts.push({ k: 'ip', add: -p.ipFlat, label: 'being deep and in position (implied odds) helps' });
  }
  const pi = priceInfo(ctx, eq, parts, R);
  // Even the loosest profile never calls a raise with junk whose realised equity is below
  // TRASH_FLOOR (e.g. 72o in the BB vs an UTG min-raise: 26% x 0.59 = 15%).
  if (pi.need < TRASH_FLOOR) { pi.needWhy.push({ k: 'trash', add: TRASH_FLOOR - pi.need, label: 'this hand is too weak to defend at any price' }); pi.need = TRASH_FLOOR; }
  let need = pi.need;
  pi.ip = ipReal;
  const info = pi;

  // ---- short: re-shove or fold (sometimes call with a great price) ----
  if (effBB <= 26) {
    const priors = { [opener]: { range: oRange, key: `open${(ctx.pos[opener] || {}).fromBtn}${pre.limpers.length ? `iso${pre.limpers.length}` : ''}` } };
    for (const s of pre.callers) priors[s] = { range: preflopRangeOf(ctx, s, B), key: 'flat' };
    const r = shoveEVFor(ctx, B, priors);
    const strong = strengthProb(cls, 0.03);
    if (premium && effBB > 18 && ipVsOpener && B.rng.chance(0.08)) return { ...callAction(ctx, `Trap-flat ${className(cls)}`), ...info };
    if (r) {
      const evBB = r.ev / ctx.bb;
      const thr = p.reshoveAdj + noise(B, 0.15);
      if (strong >= 0.5 || B.rng.next() < soft(evBB - thr, 0.4)) {
        return { ...allinAction(ctx, `${bbs(ctx.stackTotal, ctx.bb)} vs a ${pos.label === 'BB' ? 'steal' : 'raise'}: re-shove ${className(cls)} (${evBB >= 0 ? '+' : ''}${evBB.toFixed(2)} BB with fold equity)`), chart: `re-shove range ~${pct(shoveWidth(r.model))}: ${shoveChart(r.model)}`, ...info };
      }
    }
    // short: a flat call must be clearly profitable (+3 points); at 12 BB or less it is re-shove or fold
    const sInfo = effBB > 12
      ? { ...info, need: need + 0.03, needWhy: [...info.needWhy, { k: 'short', add: 0.03, label: `at ${Math.round(effBB)} BB a flat call must be clearly better than re-shoving or folding` }] }
      : { ...info, need: Infinity, needWhy: [...info.needWhy, { k: 'pushfold', add: 1, label: `at ${Math.round(effBB)} BB it is re-shove or fold` }] };
    if (effBB > 12 && eq * R >= need + 0.03 && B.rng.next() < soft(eq * R - need - 0.03, 0.03)) {
      return { ...callAction(ctx, `Call: ${pct(eq)} equity vs the opening range, need ~${pct(need)}`), ...sInfo };
    }
    return { ...foldAction(ctx, `${className(cls)} is not strong enough to re-shove or call at ${bbs(ctx.stackTotal, ctx.bb)}`), ...sInfo, shortFold: true };
  }

  // ---- deep: 3-bet value / bluff, flat, fold ----
  // value 3-bets (F-08): QQ+/AK vs an early open at TAG strength, ~8% vs the button; in position deep some
  // of the value range flats instead (JJ/TT/AQs like to see a flop in position in a live game)
  let valueW = value3BetWidth(oWidth, p.threeBet);
  if (nCallers > 0) valueW *= 0.5;  // squeezes: live players squeeze only for value
  if (ipReal && effBB > 40) valueW *= 0.85;
  let v3 = strengthProb(cls, valueW);
  if (premium) v3 = ipVsOpener && B.rng.chance(p.slowplay * 0.5) ? 0 : 1;
  if (B.rng.next() < v3) return { ...threeBet(ctx, B, lr, ipVsOpener, `3-bet ${className(cls)} for value vs a ~${pct(oWidth)} range`), ...info };
  const cand = BLUFF_3BET[cls];
  if (cand > 0 && ctx.canRaise) {
    const late = (ctx.pos[opener] || {}).fromBtn <= 1;
    const prob = p.threeBetBluff * cand * (late ? 1.4 : 0.6) * (nCallers ? 0.4 : 1) * (ipVsOpener ? 1 : 0.8);
    if (B.rng.next() < prob) return { ...threeBet(ctx, B, lr, ipVsOpener, `3-bet bluff with ${className(cls)} (blockers / playability)`), ...info };
  }
  if (premium) return { ...callAction(ctx, `Flat ${className(cls)} to trap`), ...info };
  const x = eq * R - need;
  if (B.rng.next() < soft(x, 0.03)) {
    return { ...callAction(ctx, `Call: ${pct(eq)} equity vs the opener's ~${pct(oWidth)} range (x${R.toFixed(2)} realization) vs ${pct(ctx.potOdds)} pot odds`), ...info };
  }
  return { ...foldAction(ctx, `Fold ${className(cls)}: ${pct(eq)} equity vs the opening range is not enough at this price`), ...info };
}

function threeBet(ctx, B, lr, ip, why) {
  const nCallers = ctx.pre.callers.length;
  let mult = ip ? 3.0 : ctx.myPos.blind ? 3.8 : 3.4;
  mult *= B.p.size3bet;
  const to = lr.to * mult + nCallers * lr.to;
  if (to >= 0.4 * ctx.stackTotal) return allinAction(ctx, `${why} (shove: a 3-bet would commit me)`);
  return raiseAction(ctx, to, why);
}

function vsReraise(ctx, B) {
  const p = B.p;
  const cls = ctx.cls;
  const pre = ctx.pre;
  const lr = pre.lastRaise;
  const villain = ctx.bySeat[lr.seat];
  const vRange = preflopRangeOf(ctx, lr.seat, B);
  const vWidth = rangePct(vRange);
  const vTotal = villain.stack + villain.bet;
  const effBB = Math.min(ctx.stackTotal, vTotal) / ctx.bb;
  const ip = actsAfter(ctx, ctx.seat, lr.seat);
  const eq = pfEquityHand(ctx.hole[0], ctx.hole[1], vRange).eq;
  const R = realization(cls, ip, 1, effBB);
  const premium = cls === AA || cls === KK;
  const parts = [{ k: 'margin', add: p.threeBetCallMargin, label: 'calling a re-raise needs an edge (their range is strong)' }];
  if (ctx.behind.length) parts.push({ k: 'behind', add: 0.02 * ctx.behind.length, label: `${plural(ctx.behind.length, 'player')} still to act` });
  if (p.exploit && B.opp) {
    const c = B.opp.classify(villain.name);
    if (c === 'maniac' || c === 'lag') parts.push({ k: 'read', add: -0.03, label: 'the re-raiser is loose' });
    else if (c === 'nit') parts.push({ k: 'read', add: 0.04, label: 'the re-raiser is tight' });
  }
  const pi = priceInfo(ctx, eq, parts, pre.nRaises === 2 ? R : 1);
  let need = pi.need;
  const info = pre.nRaises === 2 ? { ...pi, ip } : priceInfo(ctx, eq, [...parts, { k: 'margin4', add: 0.02, label: 'facing a 4-bet you need a clear edge' }], 1);
  if (pre.nRaises === 2) {
    const valueW = clamp(vWidth * 0.35 * p.fourBet, 0.012, 0.1);
    if (premium || B.rng.next() < strengthProb(cls, valueW)) {
      if (effBB <= 45) return { ...allinAction(ctx, `4-bet shove ${className(cls)} for value vs a ~${pct(vWidth)} 3-bet range`), ...info };
      return { ...raiseAction(ctx, lr.to * (ip ? 2.25 : 2.5), `4-bet ${className(cls)} for value`), ...info };
    }
    const bluffCand = CLASS_INFO[cls].suited && CLASS_INFO[cls].hi === 12 && CLASS_INFO[cls].lo <= 3;
    if (bluffCand && effBB > 45 && B.rng.chance(p.fourBetBluff)) {
      return { ...raiseAction(ctx, lr.to * (ip ? 2.25 : 2.5), `4-bet bluff with ${className(cls)} (ace blocker)`), ...info };
    }
    if (B.rng.next() < soft(eq * R - need, 0.03)) return { ...callAction(ctx, `Call the 3-bet: ${pct(eq)} equity vs the 3-bet range, need ~${pct(need)}`), ...info };
    return { ...foldAction(ctx, `Fold to the 3-bet: ${pct(eq)} equity vs a ~${pct(vWidth)} range`), ...info };
  }
  const valueW = clamp(vWidth * 0.5 * p.fourBet, 0.008, 0.06);
  if (premium || B.rng.next() < strengthProb(cls, valueW)) return { ...allinAction(ctx, `Get it in with ${className(cls)} vs the 4-bet`), ...info };
  if (B.rng.next() < soft(eq - need - 0.02, 0.03)) return { ...callAction(ctx, `Call: ${pct(eq)} equity is enough at this price`), ...info };
  return { ...foldAction(ctx, `Fold to the 4-bet: ${pct(eq)} equity vs a ~${pct(vWidth)} range`), ...info };
}

function vsColdRaises(ctx, B) {
  const p = B.p;
  const cls = ctx.cls;
  const lr = ctx.pre.lastRaise;
  const villain = ctx.bySeat[lr.seat];
  const vRange = preflopRangeOf(ctx, lr.seat, B);
  const vTotal = villain.stack + villain.bet;
  const effBB = Math.min(ctx.stackTotal, vTotal) / ctx.bb;
  const eq = pfEquityHand(ctx.hole[0], ctx.hole[1], vRange).eq;
  const ip = actsAfter(ctx, ctx.seat, lr.seat);
  const R = realization(cls, ip, 2, effBB);
  const parts = [{ k: 'margin', add: p.threeBetCallMargin + 0.05, label: 'cold-calling a raise and a re-raise needs a big edge (both ranges are strong)' }];
  if (ctx.behind.length) parts.push({ k: 'behind', add: 0.02 * ctx.behind.length, label: `${plural(ctx.behind.length, 'player')} still to act` });
  const info = { ...priceInfo(ctx, eq, parts, R), ip };
  const valueW = clamp(0.02 * p.fourBet, 0.006, 0.06);
  if (cls === AA || cls === KK || B.rng.next() < strengthProb(cls, valueW)) {
    if (effBB <= 50) return { ...allinAction(ctx, `Cold 4-bet shove ${className(cls)}`), ...info };
    return { ...raiseAction(ctx, lr.to * 2.4, `Cold 4-bet ${className(cls)} for value`), ...info };
  }
  const need = info.need;
  if (B.rng.next() < soft(eq * R - need, 0.03)) return { ...callAction(ctx, `Cold-call: ${pct(eq)} equity vs the raiser's range`), ...info };
  return { ...foldAction(ctx, `Fold ${className(cls)} to a raise and re-raise`), ...info };
}

function vsAllIn(ctx, B) {
  const p = B.p;
  const cls = ctx.cls;
  const lr = ctx.pre.lastRaise;
  const shover = ctx.bySeat[lr.seat];
  const range = shover.allIn ? shoveRangeOf(ctx, lr.seat, lr.idx, B) : preflopRangeOf(ctx, lr.seat, B);
  // other players already in for the full amount (callers after the raise)
  const others = ctx.opps.filter((o) => o.seat !== lr.seat && !o.folded && ctx.pre.callers.includes(o.seat));
  let eq;
  if (others.length === 0) eq = pfEquityHand(ctx.hole[0], ctx.hole[1], range).eq;
  else {
    const ranges = [range, ...others.map((o) => preflopRangeOf(ctx, o.seat, B))];
    eq = mcEquityVsClassRanges(ctx.hole, [], ranges, Math.round(p.iters * 0.8), B.mcRng || B.rng).eq;
  }
  const prem = icmPremium(ctx, lr.seat, p.icm);
  const parts = [
    { k: 'icm', add: prem, label: `ICM adds ~${pct(prem)} (busting costs more than doubling up gains)` },
    { k: 'margin', add: p.callShoveMargin, label: 'calling an all-in needs a small edge' },
  ];
  if (ctx.behind.length) parts.push({ k: 'behind', add: 0.025 * ctx.behind.length, label: `${plural(ctx.behind.length, 'player')} still to act could wake up with a hand` });
  if (p.exploit && B.opp) {
    const c = B.opp.classify(shover.name);
    if (c === 'maniac') parts.push({ k: 'read', add: -0.03, label: 'the shover is a maniac' });
    else if (c === 'nit') parts.push({ k: 'read', add: 0.03, label: 'the shover is tight' });
  }
  const info = { ...priceInfo(ctx, eq, parts, 1), icm: prem };
  const need = info.need;
  const toCallBB = ctx.toCall / ctx.bb;
  const icmNote = prem > 0.005 ? ` (+${pct(prem)} ICM)` : '';
  const premium = cls === AA || cls === KK;
  const x = eq - need + noise(B, 0.02);
  if (premium || B.rng.next() < soft(x, 0.03)) {
    if (ctx.canRaise && ctx.behind.length > 0 && eq > need + 0.12 && !shover.allIn) {
      return { ...allinAction(ctx, `Shove: ${pct(eq)} equity vs ${pct(need)} needed`), ...info };
    }
    if (ctx.canRaise && shover.allIn && ctx.behind.length > 0 && eq > need + 0.15 && ctx.stack > ctx.toCall * 1.5) {
      return { ...allinAction(ctx, `Isolate: ${pct(eq)} equity vs the all-in`), ...info };
    }
    return { ...callAction(ctx, `Call ${toCallBB.toFixed(1)} BB: ${pct(eq)} equity vs the shove range, need ${pct(need)}${icmNote}`), ...info };
  }
  return { ...foldAction(ctx, `Fold: ${pct(eq)} equity vs the shove range, need ${pct(need)}${icmNote}`), ...info };
}
