// Fallback bot: used only while js/bots/index.js (the real AI, change 0005) is not available.
// Same interface as the BOTS contract:
//   createBot(profile, rng, { difficulty }) -> { profile, decide(view) -> Action, thinkTimeMs(view) -> ms }
//   adviseHero(view) -> { action: null, reason, potOdds?, mRatio?, bb? }
// It is deliberately simple but ALWAYS legal (every result goes through legalizeAction) and fast
// (one evaluate() call per decision, no Monte Carlo):
//   - preflop: Chen-formula hand strength turned into a "top x% of hands" percentile, profile ranges
//     (VPIP / PFR) adjusted for position and the number of raises; short stacks (<= 12 BB) play push/fold;
//   - postflop: made-hand strength from evaluate() (does the hand use the hole cards? top pair? overpair?),
//     flush / straight draw equity, pot odds, a profile aggression level and occasional bluffs.
import { evaluate } from '../engine/evaluator.js';
import { legalizeAction } from './actions.js';

const RANKS = '23456789TJQKA';
const rv = (c) => RANKS.indexOf(c[0]) + 2; // 2..14

/** Profile parameters: vpip/pfr = share of hands played/raised from middle position (9-max). */
export const PROFILES = Object.freeze({
  tag: { label: 'TAG', description: 'Tight-aggressive regular', vpip: 0.2, pfr: 0.16, aggr: 0.62, bluff: 0.08, sticky: 0.35 },
  lag: { label: 'LAG', description: 'Loose-aggressive', vpip: 0.3, pfr: 0.24, aggr: 0.74, bluff: 0.16, sticky: 0.4 },
  nit: { label: 'Nit', description: 'Very tight, rarely bluffs', vpip: 0.12, pfr: 0.09, aggr: 0.48, bluff: 0.03, sticky: 0.25 },
  station: { label: 'Calling station', description: 'Calls too much, rarely raises', vpip: 0.4, pfr: 0.07, aggr: 0.22, bluff: 0.03, sticky: 0.85 },
  maniac: { label: 'Maniac', description: 'Raises and bluffs a lot', vpip: 0.52, pfr: 0.4, aggr: 0.88, bluff: 0.3, sticky: 0.55 },
  pro: { label: 'Pro', description: 'Solid, positional, balanced', vpip: 0.24, pfr: 0.19, aggr: 0.68, bluff: 0.12, sticky: 0.4 },
});

const DIFFICULTY = {
  easy: { noise: 0.1, foldTooMuch: 0.1 },
  normal: { noise: 0.04, foldTooMuch: 0 },
  hard: { noise: 0.015, foldTooMuch: 0 },
};

// ------------------------------------------------------------------ preflop strength

/** Chen formula score for two hole cards (-1 .. 20). */
export function chenScore(c1, c2) {
  let a = rv(c1), b = rv(c2);
  if (b > a) [a, b] = [b, a];
  const high = a === 14 ? 10 : a === 13 ? 8 : a === 12 ? 7 : a === 11 ? 6 : a / 2;
  let s = high;
  if (a === b) return Math.max(5, high * 2);
  if (c1[1] === c2[1]) s += 2;
  const gap = a - b - 1;
  s -= gap === 0 ? 0 : gap === 1 ? 1 : gap === 2 ? 2 : gap === 3 ? 4 : 5;
  if (gap <= 1 && a < 12) s += 1;
  return Math.ceil(s);
}

// Percentile table: for each of the 169 classes, the share of all 1326 combos that are at least
// as strong (by Chen score, ties broken by high card). 0 = best hand, 1 = worst.
const PCT = (() => {
  const classes = [];
  for (let i = 0; i < 13; i++) {
    for (let j = 0; j <= i; j++) {
      const hi = RANKS[i], lo = RANKS[j];
      if (i === j) classes.push({ key: hi + lo, combos: 6, score: chenScore(hi + 'c', lo + 'd'), hi: i });
      else {
        classes.push({ key: hi + lo + 's', combos: 4, score: chenScore(hi + 'c', lo + 'c'), hi: i });
        classes.push({ key: hi + lo + 'o', combos: 12, score: chenScore(hi + 'c', lo + 'd'), hi: i });
      }
    }
  }
  classes.sort((x, y) => y.score - x.score || y.hi - x.hi);
  const out = new Map();
  let acc = 0;
  for (const c of classes) { acc += c.combos; out.set(c.key, acc / 1326); }
  return out;
})();

/** Share of starting hands at least as strong as these two cards (0 = aces, 1 = the worst). */
export function handPercentile(cards) {
  if (!cards || cards.length !== 2) return 1;
  let [c1, c2] = cards;
  if (rv(c2) > rv(c1)) [c1, c2] = [c2, c1];
  const key = rv(c1) === rv(c2) ? c1[0] + c2[0] : c1[0] + c2[0] + (c1[1] === c2[1] ? 's' : 'o');
  return PCT.get(key) ?? 1;
}

// ------------------------------------------------------------------ helpers

function liveOpponents(view) {
  return view.players.filter((p) => p.seat !== view.seat && p.inHand && !p.folded);
}

/** Players still to act after this seat this street, roughly: 0 = last (button), up to 8. */
function playersBehind(view) {
  const n = view.seatCount;
  const order = [];
  const start = view.street === 'preflop' && view.bbSeat != null ? view.bbSeat : view.button;
  for (let i = 1; i <= n; i++) {
    const s = (start + i) % n;
    const p = view.players.find((q) => q.seat === s);
    if (p && p.inHand && !p.folded && !p.allIn) order.push(s);
  }
  const idx = order.indexOf(view.seat);
  return idx < 0 ? 0 : order.length - 1 - idx;
}

function raisesThisStreet(view) {
  return view.actions.filter((a) => a.street === view.street && (a.action === 'bet' || a.action === 'raise' || a.action === 'allin')).length;
}

function chipUnit(bb) {
  return bb >= 2000 ? 500 : bb >= 400 ? 100 : bb >= 100 ? 50 : 1;
}

function roundTo(x, unit) {
  return Math.max(unit, Math.round(x / unit) * unit);
}

function boardStats(board) {
  const counts = new Map();
  for (const c of board) counts.set(c[0], (counts.get(c[0]) || 0) + 1);
  const ranks = board.map(rv).sort((a, b) => b - a);
  return { paired: [...counts.values()].some((n) => n >= 2), top: ranks[0] || 0, second: ranks[1] || 0, ranks };
}

/** Rough postflop equity estimate (0..1) for the hand against one opponent. */
export function postflopStrength(hole, board) {
  const all = hole.concat(board);
  const res = evaluate(all);
  const cat = res.category;
  const bs = boardStats(board);
  const h1 = rv(hole[0]), h2 = rv(hole[1]);
  const usesHole = res.best5.some((c) => c === hole[0] || c === hole[1]);
  let boardCat = -1;
  if (board.length >= 5) boardCat = evaluate(board).category;

  let made;
  if (cat >= 4) { // straight or better
    made = boardCat >= cat && !usesHole ? 0.35 : cat >= 6 ? 0.97 : cat === 5 ? 0.9 : 0.85;
  } else if (cat === 3) { // trips / set
    made = h1 === h2 ? 0.9 : usesHole ? 0.8 : 0.4;
  } else if (cat === 2) { // two pair
    const holePairs = [h1, h2].filter((r) => bs.ranks.includes(r)).length;
    made = holePairs === 2 ? 0.76 : h1 === h2 && h1 > bs.top ? 0.7 : holePairs === 1 ? 0.5 : 0.25;
  } else if (cat === 1) { // one pair
    if (h1 === h2) made = h1 > bs.top ? 0.68 : h1 > bs.second ? 0.45 : 0.32;
    else if (!usesHole || (!bs.ranks.includes(h1) && !bs.ranks.includes(h2))) made = 0.2; // board pair only
    else {
      const pr = bs.ranks.includes(h1) ? h1 : h2;
      const kicker = pr === h1 ? h2 : h1;
      if (pr === bs.top) made = 0.55 + (kicker >= 12 ? 0.1 : kicker >= 10 ? 0.05 : 0);
      else if (pr === bs.second) made = 0.42;
      else made = 0.32;
    }
  } else {
    made = Math.max(h1, h2) === 14 ? 0.22 : Math.max(h1, h2) >= 12 ? 0.16 : 0.1;
  }

  // draws (only with cards to come)
  let draw = 0;
  if (board.length < 5 && cat < 5) {
    const suits = {};
    for (const c of all) suits[c[1]] = (suits[c[1]] || 0) + 1;
    const fdSuit = Object.keys(suits).find((s) => suits[s] === 4);
    if (fdSuit && (hole[0][1] === fdSuit || hole[1][1] === fdSuit)) draw = Math.max(draw, board.length === 3 ? 0.35 : 0.19);
    if (cat < 4) {
      const set = new Set(all.map(rv));
      if (set.has(14)) set.add(1);
      let open = false, gut = false;
      for (let lo = 1; lo <= 10; lo++) {
        let have = 0;
        for (let k = 0; k < 5; k++) if (set.has(lo + k)) have++;
        if (have === 4) {
          const missingEnd = !set.has(lo) || !set.has(lo + 4);
          if (missingEnd && lo > 1 && lo < 10) open = true; else gut = true;
        }
      }
      if (open) draw = Math.max(draw, board.length === 3 ? 0.31 : 0.17);
      else if (gut) draw = Math.max(draw, board.length === 3 ? 0.16 : 0.09);
    }
  }
  return { equity: Math.max(made, draw + made * 0.4), made, draw, category: cat };
}

// ------------------------------------------------------------------ the bot

/**
 * @param {string} profile 'tag'|'lag'|'nit'|'station'|'maniac'|'pro'
 * @param {object} rng     engine Rng ({ next() })
 * @param {{ difficulty?: 'easy'|'normal'|'hard' }} [opts]
 */
export function createBot(profile, rng, { difficulty = 'normal' } = {}) {
  const P = PROFILES[profile] || PROFILES.tag;
  const D = DIFFICULTY[difficulty] || DIFFICULTY.normal;
  const rnd = () => (rng && typeof rng.next === 'function' ? rng.next() : 0.5);

  function decide(view) {
    const legal = view.legal;
    if (!legal) return { type: 'fold' };
    const raw = view.street === 'preflop' ? preflop(view, legal) : postflop(view, legal);
    return legalizeAction(raw, legal);
  }

  function preflop(view, legal) {
    const bb = view.bigBlind || 1;
    const unit = chipUnit(bb);
    const pct = handPercentile(view.holeCards) + (rnd() - 0.5) * 2 * D.noise;
    const behind = playersBehind(view);
    const posAdj = behind <= 1 ? 1.45 : behind <= 2 ? 1.2 : behind >= 6 ? 0.8 : 1; // looser late
    const raises = raisesThisStreet(view);
    const opps = liveOpponents(view);
    const effStack = Math.min(legal.stack + legal.myBet, Math.max(0, ...opps.map((p) => p.stack + p.bet)));
    const effBB = effStack / bb;
    const toCall = legal.callAmount;
    const potOdds = toCall > 0 ? toCall / (legal.pot + toCall) : 0;

    // short stack: push / fold
    if (effBB <= 12 || legal.stack / bb <= 10) {
      const stackBB = (legal.stack + legal.myBet) / bb;
      if (raises === 0) {
        const range = Math.min(0.6, (0.1 + (12 - Math.min(12, stackBB)) * 0.03) * posAdj * (0.7 + P.vpip * 1.5));
        if (pct <= range) return { type: 'allin' };
        return legal.canCheck ? { type: 'check' } : { type: 'fold' };
      }
      const allInsAhead = view.players.filter((p) => p.seat !== view.seat && p.allIn && !p.folded).length;
      const callRange = Math.min(0.35, 0.05 + potOdds * 0.25 + P.sticky * 0.06 + (stackBB < 4 ? 0.15 : 0)) / (1 + 0.7 * Math.max(0, allInsAhead - 1));
      if (pct <= callRange * 0.6) return { type: 'allin' };
      if (pct <= callRange) return { type: 'call' };
      return legal.canCheck ? { type: 'check' } : { type: 'fold' };
    }

    if (raises === 0) {
      // unopened (limpers possible)
      const limpers = view.actions.filter((a) => a.street === 'preflop' && a.action === 'call').length;
      if (pct <= P.pfr * posAdj) {
        const open = roundTo(bb * (2.2 + 0.25 * (rnd() < 0.5 ? 1 : 0) + limpers), unit);
        return { type: 'raise', amount: open };
      }
      if (legal.canCheck) return { type: 'check' };
      if (pct <= P.vpip * posAdj * (limpers ? 1.2 : 0.75) && P.pfr < 0.12) return { type: 'call' }; // stations limp
      if (view.seat === view.sbSeat && pct <= P.vpip * 1.1 && rnd() < 0.35) return { type: 'call' };
      return { type: 'fold' };
    }

    // facing a big bet (an all-in or a raise that commits a large part of the stack): call off or fold
    const commit = Math.min(toCall, legal.stack) / Math.max(1, legal.stack + legal.myBet);
    if (commit >= 0.33) {
      const allInsAhead = view.players.filter((p) => p.seat !== view.seat && p.allIn && !p.folded).length;
      const stackBB = (legal.stack + legal.myBet) / bb;
      const callOff = (0.025 + potOdds * 0.1 + P.sticky * 0.035 + (stackBB < 15 ? 0.05 : 0)) / (1 + 0.7 * Math.max(0, allInsAhead - 1));
      if (pct <= callOff * 0.45 && (legal.canRaise || legal.canBet)) return { type: 'allin' };
      if (pct <= callOff) return { type: 'call' };
      return legal.canCheck ? { type: 'check' } : { type: 'fold' };
    }

    // facing a raise
    const threeBet = P.pfr * 0.28 * (raises >= 2 ? 0.35 : 1);
    if (pct <= threeBet || (pct <= threeBet * 2.5 && rnd() < P.bluff * 0.5 && raises === 1)) {
      if (raises >= 2 || legal.maxRaiseTo <= legal.currentBet * 3.2 || effBB < 30) return { type: 'allin' };
      return { type: 'raise', amount: roundTo(legal.currentBet * (rnd() < 0.5 ? 3 : 3.3), unit) };
    }
    const sizeBB = toCall / bb;
    const callRange = P.vpip * (raises >= 2 ? 0.25 : 0.55) * (sizeBB > 15 ? 0.5 : 1) * (view.seat === view.bbSeat ? 1.5 : 1) + P.sticky * 0.03 - D.foldTooMuch * 0.1;
    if (pct <= callRange) return { type: 'call' };
    return legal.canCheck ? { type: 'check' } : { type: 'fold' };
  }

  function postflop(view, legal) {
    const bb = view.bigBlind || 1;
    const unit = chipUnit(bb);
    const opps = liveOpponents(view).length;
    const s = postflopStrength(view.holeCards, view.board);
    const eq = Math.max(0.02, s.equity * (1 - 0.07 * Math.max(0, opps - 1)) + (rnd() - 0.5) * 2 * D.noise);
    const pot = legal.pot;
    const stack = legal.stack;
    const aggressor = lastPreflopAggressor(view) === view.seat;
    const size = (f) => {
      const amt = roundTo(pot * f, unit);
      if (amt >= stack * 0.6) return { type: 'allin' };
      return { type: legal.canBet ? 'bet' : 'raise', amount: legal.currentBet + amt };
    };

    if (legal.canCheck) {
      // nobody has bet
      if (eq >= 0.62 && rnd() < P.aggr + 0.15) return size(view.street === 'river' ? 0.7 : 0.55 + rnd() * 0.2);
      if (eq >= 0.4 && rnd() < P.aggr * 0.55) return size(0.5);
      const bluffy = P.bluff * (aggressor && view.street === 'flop' ? 2.2 : 1) * (opps > 1 ? 0.5 : 1);
      if (s.draw > 0.15 && rnd() < P.aggr * 0.6) return size(0.55);
      if (rnd() < bluffy) return size(0.45 + rnd() * 0.25);
      return { type: 'check' };
    }

    const toCall = legal.callAmount;
    const potOdds = toCall / (pot + toCall);
    const need = potOdds * (1 - P.sticky * 0.35) + D.foldTooMuch * 0.1;
    if (eq >= 0.8 && (legal.canRaise || legal.canBet) && rnd() < P.aggr) {
      return { type: 'raise', amount: roundTo(legal.currentBet * 2.6 + pot * 0.3, unit) };
    }
    if (eq >= need || (toCall <= bb && eq >= 0.15)) {
      if (eq >= 0.55 && (legal.canRaise || legal.canBet) && rnd() < P.aggr * 0.25) {
        return { type: 'raise', amount: roundTo(legal.currentBet * 2.5 + pot * 0.2, unit) };
      }
      return { type: 'call' };
    }
    if ((legal.canRaise || legal.canBet) && rnd() < P.bluff * 0.25 && opps === 1 && view.street !== 'river') {
      return { type: 'raise', amount: roundTo(legal.currentBet * 2.7, unit) };
    }
    return { type: 'fold' };
  }

  function thinkTimeMs(view) {
    const legal = view.legal;
    let base = 550, spread = 800;
    if (legal) {
      const big = legal.callAmount > (legal.bigBlind || 1) * 6 || legal.callAmount > legal.stack * 0.3;
      if (view.street === 'preflop' && !big) { base = 300; spread = 500; }
      if (big) { base = 1000; spread = 1300; }
      if (view.street === 'river') { base += 200; }
    }
    if (difficulty === 'hard') base += 150;
    return Math.round(base + rnd() * spread);
  }

  return { profile: profile in PROFILES ? profile : 'tag', decide, thinkTimeMs };
}

function lastPreflopAggressor(view) {
  let s = null;
  for (const a of view.actions) if (a.street === 'preflop' && (a.action === 'bet' || a.action === 'raise' || a.action === 'allin')) s = a.seat;
  return s;
}

// ------------------------------------------------------------------ hero advice (aids only)

/**
 * Practice aids without a strategy engine: pot odds, stack in big blinds and Harrington M.
 * Returns { action: null, reason, potOdds?, bb?, mRatio? }.
 */
export function adviseHero(view) {
  const legal = view && view.legal;
  if (!legal) return null;
  const bigBlind = view.bigBlind || legal.bigBlind || 0;
  const players = view.players ? view.players.filter((p) => p.stack > 0 || p.inHand).length : 9;
  const anteCost = view.anteType === 'all' ? (view.ante || 0) * players : view.anteType === 'none' ? 0 : (view.ante || 0);
  const orbit = (view.smallBlind || 0) + bigBlind + anteCost;
  const stack = legal.stack + (legal.myBet || 0);
  const bb = bigBlind > 0 ? stack / bigBlind : undefined;
  const mRatio = orbit > 0 ? stack / orbit : undefined;
  const call = Math.min(legal.callAmount || 0, legal.stack);
  const potOdds = legal.canCall && call > 0 ? call / (legal.pot + call) : undefined;
  const parts = [];
  if (potOdds !== undefined) parts.push(`You need ${Math.round(potOdds * 100)}% equity to call ${call.toLocaleString('en-US')}.`);
  else if (legal.canCheck) parts.push('Checking is free.');
  if (mRatio !== undefined) {
    const zone = mRatio < 5 ? 'red zone: push or fold' : mRatio < 10 ? 'orange zone: look for spots to shove' : mRatio < 20 ? 'yellow zone' : 'green zone';
    parts.push(`M ${mRatio < 10 ? mRatio.toFixed(1) : Math.round(mRatio)} (${zone}).`);
  }
  return { action: null, reason: parts.join(' '), potOdds, bb, mRatio };
}
