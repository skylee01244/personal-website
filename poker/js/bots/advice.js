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
  const action = sanitize(d, legal);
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
    const odds = (ctx.cappedPot / ctx.toCall).toFixed(1);
    parts.push(`Getting ${odds}:1, need ${pct(ctx.potOdds)} equity; you have ~${pct(d.equity)} vs their estimated range${d.hand ? ` (${d.hand})` : ''} -> ${verb(action)}`);
  } else {
    parts.push(why || `Recommended: ${verb(action)}`);
  }
  if (d.icm && d.icm > 0.01) parts.push(`ICM adds ~${pct(d.icm)} to the equity a call needs`);
  if (pressure) parts.push(`(${pressure})`);
  if (ctx.mRatio < 6 && ctx.street === 'preflop') parts.push(`M = ${out.mRatio}: push/fold territory`);
  out.reason = parts.join('. ').replace(/\.\s*\(/g, ' (');
  if (out.equity === undefined) delete out.equity;
  if (out.potOdds === undefined) delete out.potOdds;
  if (out.mRatio === undefined) delete out.mRatio;
  return out;
}

