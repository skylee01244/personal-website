// adviseHero: the "Coach" hint for the human player.
//
// Runs the pro strategy at 'hard' strength in a deterministic "main line" mode: every mixed
// choice takes its most likely branch (a stub decision rng with next() = 0.5), there is no
// equity noise and no mistakes, while the Monte Carlo uses its own seeded rng (seeded from
// the view, so the same spot gives the same advice). The decision's explanation is turned
// into a short plain-English reason and the key numbers:
//   equity   - vs the estimated range(s) (preflop matrix or postflop Monte Carlo)
//   potOdds  - equity needed to call (call / (pot + call))
//   mRatio   - stack / (SB + BB + antes per hand), the classic "orbits left"
//   bb       - stack in big blinds
//   chart    - push/fold chart note when short (<= ~20 BB effective)

import { createRng, hashString } from '../engine/rng.js';
import { resolveProfile } from './profiles.js';
import { OpponentModel } from './opponents.js';
import { decideDetailed, sanitize } from './bot.js';
import { shoveModel, shoveWidth, shoveChart, handShoveEV } from './pushfold.js';
import { className } from './ranges.js';
import { describePressure } from './icm.js';
import { pct } from './util.js';

const MAIN_LINE_RNG = {
  next: () => 0.5,
  chance: (p) => p > 0.5,
  normal: (mean = 0) => mean,
  int: (n) => Math.floor(n / 2),
  pick: (arr) => arr[0],
  float: (a, b) => (a + b) / 2,
};

function seedOf(view) {
  return hashString(`${(view.holeCards || []).join('')}|${(view.board || []).join('')}|${view.pot}|${(view.actions || []).length}|${view.seat}`);
}

/** 'BTN' -> 'on the button', 'SB' -> 'in the small blind', 'UTG+1' -> 'in UTG+1', ... */
export function posPhrase(label) {
  switch (label) {
    case 'BTN': return 'on the button';
    case 'CO': return 'in the cutoff';
    case 'HJ': return 'in the hijack';
    case 'LJ': return 'in the lojack';
    case 'SB': return 'in the small blind';
    case 'BB': return 'in the big blind';
    case 'UTG': return 'under the gun';
    default: return `in ${label}`;
  }
}

/**
 * The reason for a call or a fold facing a bet, built from what the decision actually compared (QA-04):
 *   call iff equity x R >= need, i.e. raw equity >= need / R
 * where need = pot odds + the strategy's extra points (needWhy: position, players behind, ICM, implied /
 * reverse implied odds, the profile's margin) and R the preflop realisation factor. The printed numbers can
 * never contradict the action: a fold never shows "need X%, you have more than X%" without naming the reason
 * the price alone is not enough, and a call never shows less equity than it needs without the reason.
 */
export function priceReason(ctx, d, action) {
  const odds = `Getting ${(ctx.cappedPot / ctx.toCall).toFixed(1)}:1`;
  const po = ctx.potOdds;
  const eq = d.equity;
  const R = d.R > 0 ? d.R : 1;
  const parts = d.needWhy || [];
  const need = typeof d.need === 'number' ? d.need : po;
  const reqRaw = Number.isFinite(need) ? Math.min(0.99, need / R) : Infinity; // raw equity this spot needs
  const hand = d.hand ? ` (${d.hand})` : '';
  const vs = `vs their estimated range${hand}`;
  const P = (x) => Math.round(x * 100);
  const isFold = action.type === 'fold';
  const pushfold = parts.find((x) => x.k === 'pushfold');
  if (isFold && pushfold) return `${odds}, but ${pushfold.label}, and ${className(ctx.cls)} is not strong enough to re-shove -> fold`;
  // what pushes the requirement up (for folds) or down (for calls), largest first, in raw-equity points
  const drivers = [];
  if (R < 0.985 && Number.isFinite(need)) {
    drivers.push({ add: need / R - need, label: d.ip === false || d.ip === undefined
      ? `out of position you only realise ~${P(R)}% of your equity`
      : `this hand only realises ~${P(R)}% of its equity after the flop` });
  }
  for (const x of parts) drivers.push({ add: x.add / R, label: x.label });
  const ups = drivers.filter((x) => x.add > 0.004).sort((a, b) => b.add - a.add);
  const downs = drivers.filter((x) => x.add < -0.004).sort((a, b) => a.add - b.add);
  const joinTop = (list) => list.slice(0, 2).map((x) => x.label).join(' and ');
  const marginal = Math.abs(eq - reqRaw) < 0.03 || P(eq) === P(reqRaw);
  if (isFold) {
    if (P(eq) < P(po)) return `${odds}, need ${P(po)}% equity; you have ~${P(eq)}% ${vs} -> fold${marginal ? '. Close: folding is fine' : ''}`;
    // the raw price would be enough: say what makes it a fold
    const why = ups.length ? joinTop(ups) : 'the margin for error is too thin';
    return `${odds}: the price alone needs ${P(po)}% and you have ~${P(eq)}% ${vs}, but ${why}, so you need ~${Math.max(P(eq) + 1, P(reqRaw))}% -> fold${marginal ? '. Marginal: folding is fine' : ''}`;
  }
  // calls
  if (d.lockNoFold) return `${odds}: ${d.hand || 'your hand'} is too strong to fold on the river (the nuts or the nut flush) -> call`;
  if (P(eq) >= P(reqRaw)) {
    if (Math.abs(P(reqRaw) - P(po)) <= 1) return `${odds}, need ${P(po)}% equity; you have ~${P(eq)}% ${vs} -> call${marginal ? '. Close: calling is fine' : ''}`;
    // what pushes the requirement up, plus the biggest thing pulling it down (e.g. position, change 0015)
    const offset = downs.length ? `; ${downs[0].label}` : '';
    if (P(reqRaw) > P(po)) return `${odds}: you need ~${P(reqRaw)}% here (${joinTop(ups) || 'a small edge'}${offset}) and you have ~${P(eq)}% ${vs} -> call${marginal ? '. Close: calling is fine' : ''}`;
    return `${odds}: the price needs ${P(po)}%, but ${joinTop(downs) || 'the odds are good'}, so ~${P(reqRaw)}% is enough; you have ~${P(eq)}% ${vs} -> call`;
  }
  // a call with less than the requirement: only premium pairs / locks get here
  return `${odds}, need ~${P(reqRaw)}%; you have ~${P(eq)}% ${vs}, but ${d.why && /never fold/i.test(d.why) ? 'AA and KK never fold preflop' : 'this hand is too strong to fold here'} -> call`;
}

function verb(a) {
  switch (a.type) {
    case 'fold': return 'fold';
    case 'check': return 'check';
    case 'call': return 'call';
    case 'allin': return 'go all-in';
    case 'bet': return 'bet';
    case 'raise': return 'raise';
    default: return a.type;
  }
}

/**
 * @param {object} view BotView for the human's seat (legal must be present)
 * @param {{ rng?: object, opponents?: OpponentModel }} [opts]
 */
export function adviseHero(view, opts = {}) {
  const legal = view && view.legal;
  if (!legal) return { action: { type: 'check' }, reason: 'Not your turn.' };
  const p = resolveProfile('pro', 'hard');
  p.noise = 0;
  p.iters = 1400;
  const mcRng = opts.rng || createRng(seedOf(view));
  const B = {
    p, rng: MAIN_LINE_RNG, mcRng, opp: opts.opponents || new OpponentModel(),
    handKey: null, handCache: new Map(), noMistakes: true,
  };
  let d;
  try {
    d = decideDetailed(view, B);
  } catch (err) {
    const action = legal.canCheck ? { type: 'check' } : { type: 'fold' };
    return { action, reason: 'Coach unavailable for this spot.' };
  }
  const ctx = d.ctx;
  const action = sanitize(d, legal, ctx.chipUnit);
  const out = {
    action,
    reason: '',
    equity: d.equity,
    potOdds: ctx.toCall > 0 && (ctx.street !== 'preflop' || ctx.pre.nRaises > 0) ? ctx.potOdds : undefined,
    mRatio: Number.isFinite(ctx.mRatio) ? Math.round(ctx.mRatio * 10) / 10 : undefined,
    bb: Math.round(ctx.stackBB * 10) / 10,
  };

  // ---- push/fold chart note when short ----
  if (ctx.street === 'preflop' && ctx.effBB <= 20 && ctx.hole) {
    let chart = d.chart;
    if (!chart && ctx.pre.nRaises === 0) {
      const villains = [];
      const meIdx = ctx.order.indexOf(ctx.seat);
      for (let k = 1; k < ctx.order.length; k++) {
        const s = ctx.order[(meIdx + k) % ctx.order.length];
        const pl = ctx.bySeat[s];
        if (!pl || pl.folded || pl.allIn) continue;
        villains.push({ total: pl.stack + pl.bet, bet: pl.bet, margin: 0.025 });
      }
      if (villains.length) {
        const m = shoveModel({ bb: ctx.bb, heroTotal: ctx.stackTotal, heroBet: ctx.myBet, pot: ctx.pot, villains });
        const ev = handShoveEV(m, ctx.hole[0], ctx.hole[1]).ev / ctx.bb;
        const inR = ev > 0;
        chart = `${Math.round(ctx.effBB)} BB ${ctx.myPos.label} shove range ~${pct(shoveWidth(m))}: ${shoveChart(m)}. ${className(ctx.cls)} ${inR ? 'is in it' : 'is not'} (${ev >= 0 ? '+' : ''}${ev.toFixed(2)} BB).`;
      }
    }
    if (chart) out.chart = chart;
  }

  // ---- reason ----
  const parts = [];
  const pressure = describePressure(ctx);
  const why = (d.why || '').replace(/\s*\[mistake[^\]]*\]/g, '');
  if (ctx.street === 'preflop' && ctx.effBB <= 20 && d.chart && (action.type === 'allin' || action.type === 'fold')) {
    const inRange = action.type === 'allin';
    parts.push(`${Math.round(ctx.effBB)} BB ${posPhrase(ctx.myPos.label)}: the ${ctx.pre.nRaises ? 're-shove' : 'shove'} range ${inRange ? 'includes' : 'does not include'} ${className(ctx.cls)}`);
  } else if (ctx.toCall > 0 && typeof d.equity === 'number' && (action.type === 'call' || action.type === 'fold')) {
    parts.push(priceReason(ctx, d, action));
  } else {
    parts.push(why || `Recommended: ${verb(action)}`);
  }
  if (d.icm && d.icm > 0.01 && !(d.needWhy || []).some((x) => x.k === 'icm' && parts[0] && parts[0].includes('ICM adds'))) {
    parts.push(`ICM adds ~${pct(d.icm)} to the equity a call needs`);
  }
  if (pressure) parts.push(`(${pressure})`);
  if (ctx.mRatio < 6 && ctx.street === 'preflop') parts.push(`M = ${out.mRatio}: push/fold territory`);
  out.reason = parts.join('. ').replace(/\.\s*\(/g, ' (');
  if (out.equity === undefined) delete out.equity;
  if (out.potOdds === undefined) delete out.potOdds;
  if (out.mRatio === undefined) delete out.mRatio;
  return out;
}

