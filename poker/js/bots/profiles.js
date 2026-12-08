// Bot profiles: a realistic live-festival mix (see change/0005-bots.md for the design and change/0015 for the
// F-08 live-field retune and the measured stats).
//
// Every profile is a flat parameter set read by preflop.js / pushfold.js / postflop.js.
//
// Preflop aggression (change 0015, F-08: a ₩600K Asian live field at 100-150 BB, 9-handed): limpers are isolated
// about half the time (isoMult = a fraction of the seat's open width; over-limps and BB checks are common), a
// 3-bet happens in ~10% of hands dealt (value3BetWidth in preflop.js: QQ+/AK vs an early open at TAG strength),
// nits and TAGs 3-bet almost only for value (threeBetBluff 0 / 0.05), and everyone flats more deep and in
// position (`ipFlat`: equity points off the price for a flat in position at > 40 BB). Targets are the 40-100 BB
// ring game of dev/bot-sim.mjs (tests/bots/calibration.test.js checks them +-4).
// Widths are fractions of the 1326 combos; "margins" are added to the equity a call needs
// (positive = tighter); "shifts" move value/raise equity thresholds (negative = thinner).
//
// Difficulty (createBot opts.difficulty):
//   easy   - mistakes x3, equity noise +-6%, fewer Monte Carlo iterations, sizing tells
//            (bigger bets with strong hands, smaller with bluffs/draws).
//   normal - as designed.
//   hard   - mistakes x0.25, no equity noise, more iterations, and every numeric parameter
//            drifts 25% of the way toward the 'pro' profile, except style knobs (limping,
//            sizes, overbets), so characters stay recognisable.

export const PROFILES = {
  nit: {
    id: 'nit',
    label: 'Nit',
    description: 'Very tight and straightforward. Plays premiums and big pairs, rarely bluffs, folds to pressure; a bet usually means a real hand.',
    targets: { vpip: [12, 16], pfr: [6, 10], af: [1.4, 2.2] },
    aggression: 'low-medium', bluffFreq: 0.12,
    // preflop
    openMult: 0.85, openAdd: 0.06, sbOpen: 0.3,
    // live nit: limps small pairs / suited aces it will not open from early position (set-mining)
    limp: 0.3, limpWidth: 0.2, isoMult: 0.26, overLimp: 0.45, sbComplete: 0.1,
    threeBet: 0.6, threeBetBluff: 0, flatMargin: 0.11, bbMargin: 0.11, ipFlat: 0.05,
    fourBet: 0.7, fourBetBluff: 0.0, threeBetCallMargin: 0.08, callShoveMargin: 0.07,
    sizeOpen: 1.1, size3bet: 1.0, sizeTell: 0,
    pushFoldBB: 10, pushAdj: 0.35, reshoveAdj: 1.6,
    // postflop
    cbet: 0.75, barrel: 0.55, bluff: 0.12, valueShift: 0.05, callMargin: 0.05, raiseShift: 0.03,
    semiBluffRaise: 0.08, checkRaise: 0.35, slowplay: 0.12, read: 1.35, sizing: 0.95, overbet: 0,
    stab: 0.25, riverBluff: 0.05,
    icm: 1.25, exploit: false, mistake: 0.012, tankProb: 0.02,
  },
  tag: {
    id: 'tag',
    label: 'TAG',
    description: 'Solid tight-aggressive regular. Opens or folds first in, 3-bets for value, flats in position, c-bets often, value-bets well, bluffs mostly with draws.',
    targets: { vpip: [17, 22], pfr: [10, 14], af: [1.8, 3.0] },
    aggression: 'medium-high', bluffFreq: 0.3,
    openMult: 1.1, openAdd: 0.11, sbOpen: 0.52,
    limp: 0.05, limpWidth: 0.22, isoMult: 0.28, overLimp: 0.4, sbComplete: 0.12,
    threeBet: 1.0, threeBetBluff: 0.05, flatMargin: 0.11, bbMargin: 0.095, ipFlat: 0.07,
    fourBet: 1.0, fourBetBluff: 0.08, threeBetCallMargin: 0.04, callShoveMargin: 0.02,
    sizeOpen: 1.0, size3bet: 1.0, sizeTell: 0,
    pushFoldBB: 11.5, pushAdj: 0.05, reshoveAdj: 0.9,
    cbet: 1.25, barrel: 1.1, bluff: 0.32, valueShift: 0.0, callMargin: 0.04, raiseShift: -0.03,
    semiBluffRaise: 0.35, checkRaise: 0.9, slowplay: 0.1, read: 1.0, sizing: 1.0, overbet: 0,
    stab: 0.7, riverBluff: 0.25,
    icm: 1.0, exploit: false, mistake: 0.01, tankProb: 0.03,
  },
  lag: {
    id: 'lag',
    label: 'LAG',
    description: 'Loose-aggressive. Opens wide, isolates limpers, 3-bets lighter than the regs, barrels scare cards and puts people to tough decisions; can be caught bluffing.',
    targets: { vpip: [26, 33], pfr: [14, 20], af: [2.3, 3.6] },
    aggression: 'high', bluffFreq: 0.5,
    openMult: 1.5, openAdd: 0.165, sbOpen: 0.72,
    limp: 0.3, limpWidth: 0.45, isoMult: 0.38, overLimp: 0.4, sbComplete: 0.2,
    threeBet: 1.5, threeBetBluff: 0.3, flatMargin: 0.05, bbMargin: 0.03, ipFlat: 0.05,
    fourBet: 1.3, fourBetBluff: 0.2, threeBetCallMargin: 0.01, callShoveMargin: 0.0,
    sizeOpen: 1.0, size3bet: 1.0, sizeTell: 0,
    pushFoldBB: 11, pushAdj: -0.25, reshoveAdj: 0.5,
    cbet: 1.45, barrel: 1.45, bluff: 0.55, valueShift: -0.03, callMargin: 0.045, raiseShift: -0.08,
    semiBluffRaise: 0.65, checkRaise: 1.2, slowplay: 0.08, read: 0.85, sizing: 1.05, overbet: 0.05,
    stab: 0.85, riverBluff: 0.45,
    icm: 0.7, exploit: false, mistake: 0.012, tankProb: 0.04,
  },
  station: {
    id: 'station',
    label: 'Calling station',
    description: 'Loose-passive recreational player. Limps, over-limps and limp-calls, calls a lot, rarely raises or bluffs, pays off value bets and chases draws.',
    targets: { vpip: [42, 54], pfr: [3, 8], af: [0.5, 1.2] },
    aggression: 'low', bluffFreq: 0.04,
    openMult: 0.6, openAdd: 0.012, sbOpen: 0.13,
    limp: 1.0, limpWidth: 0.5, isoMult: 0.18, overLimp: 0.9, sbComplete: 0.85,
    threeBet: 0.3, threeBetBluff: 0.0, flatMargin: -0.07, bbMargin: -0.06, ipFlat: 0.03,
    fourBet: 0.5, fourBetBluff: 0.0, threeBetCallMargin: -0.08, callShoveMargin: -0.05,
    sizeOpen: 1.2, size3bet: 0.9, sizeTell: 0.3,
    pushFoldBB: 9, pushAdj: 0.6, reshoveAdj: 1.8,
    cbet: 0.4, barrel: 0.3, bluff: 0.04, valueShift: 0.02, callMargin: -0.1, raiseShift: 0.03,
    semiBluffRaise: 0.03, checkRaise: 0.15, slowplay: 0.3, read: 0.35, sizing: 0.75, overbet: 0,
    stab: 0.2, riverBluff: 0.02,
    icm: 0.3, exploit: false, mistake: 0.03, tankProb: 0.03,
  },
  maniac: {
    id: 'maniac',
    label: 'Maniac',
    description: 'Hyper-aggressive. Raises and re-raises far more than anyone else, bluffs too much with big sizes and overbets; dangerous but spewy.',
    targets: { vpip: [45, 60], pfr: [20, 32], af: [3.5, 6] },
    aggression: 'very high', bluffFreq: 0.85,
    openMult: 2.2, openAdd: 0.2, sbOpen: 0.82,
    limp: 0.45, limpWidth: 0.7, isoMult: 0.5, overLimp: 0.45, sbComplete: 0.6,
    threeBet: 1.8, threeBetBluff: 0.6, flatMargin: -0.07, bbMargin: -0.08, ipFlat: 0.03,
    fourBet: 2.2, fourBetBluff: 0.35, threeBetCallMargin: -0.04, callShoveMargin: -0.05,
    sizeOpen: 1.3, size3bet: 1.2, sizeTell: 0.15,
    pushFoldBB: 12, pushAdj: -0.5, reshoveAdj: 0.1,
    cbet: 1.75, barrel: 2.0, bluff: 1.3, valueShift: -0.1, callMargin: 0.06, raiseShift: -0.2,
    semiBluffRaise: 1.0, checkRaise: 1.6, slowplay: 0.04, read: 0.6, sizing: 1.45, overbet: 0.3,
    stab: 1.5, riverBluff: 0.9,
    icm: 0.1, exploit: false, mistake: 0.03, tankProb: 0.01,
  },
  pro: {
    id: 'pro',
    label: 'Pro',
    description: 'The strongest regular. Position-aware, balanced c-bets and barrels, sharp push/fold and ICM, and adjusts to what it sees: bluffs stations less and calls maniacs lighter.',
    targets: { vpip: [17, 23], pfr: [10, 15], af: [2.0, 3.2] },
    aggression: 'balanced', bluffFreq: 0.35,
    openMult: 1.12, openAdd: 0.145, sbOpen: 0.56,
    limp: 0, limpWidth: 0, isoMult: 0.32, overLimp: 0.35, sbComplete: 0.12,
    threeBet: 1.15, threeBetBluff: 0.15, flatMargin: 0.095, bbMargin: 0.07, ipFlat: 0.07,
    fourBet: 1.1, fourBetBluff: 0.12, threeBetCallMargin: 0.03, callShoveMargin: 0.0,
    sizeOpen: 1.0, size3bet: 1.0, sizeTell: 0,
    pushFoldBB: 12.5, pushAdj: 0.0, reshoveAdj: 0.5,
    cbet: 1.2, barrel: 1.15, bluff: 0.38, valueShift: -0.04, callMargin: 0.025, raiseShift: -0.04,
    semiBluffRaise: 0.3, checkRaise: 1.0, slowplay: 0.1, read: 1.0, sizing: 1.0, overbet: 0.03,
    stab: 0.7, riverBluff: 0.3,
    icm: 1.0, exploit: true, mistake: 0.004, tankProb: 0.03,
  },
};

export const PROFILE_IDS = Object.keys(PROFILES);

const NON_NUMERIC = new Set(['id', 'label', 'description', 'targets', 'aggression', 'exploit']);
// Style-defining knobs that do not drift on 'hard': a hard station still limps, a hard maniac
// still overbets; only the decision quality improves.
const NO_DRIFT = new Set(['limp', 'limpWidth', 'sizeOpen', 'size3bet', 'sizing', 'overbet', 'sizeTell']);

export const DIFFICULTY = {
  easy: { mistakeMult: 3, noise: 0.06, iters: 260, drift: 0, sizeTell: 0.35 },
  normal: { mistakeMult: 1, noise: 0.02, iters: 480, drift: 0, sizeTell: 0 },
  hard: { mistakeMult: 0.25, noise: 0, iters: 900, drift: 0.25, sizeTell: 0 },
};

/**
 * Resolved parameter set for a profile and difficulty. Unknown profiles fall back to 'tag'.
 * Hard bots drift `drift` of the way toward the pro's numbers (mistake rates are scaled
 * separately).
 */
export function resolveProfile(id, difficulty = 'normal') {
  const base = PROFILES[id] || PROFILES.tag;
  const diff = DIFFICULTY[difficulty] || DIFFICULTY.normal;
  const pro = PROFILES.pro;
  const p = { ...base };
  if (diff.drift > 0 && base.id !== 'pro') {
    for (const k of Object.keys(base)) {
      if (NON_NUMERIC.has(k) || NO_DRIFT.has(k) || typeof base[k] !== 'number' || typeof pro[k] !== 'number') continue;
      p[k] = base[k] + (pro[k] - base[k]) * diff.drift;
    }
  }
  p.mistake = base.mistake * diff.mistakeMult;
  p.noise = diff.noise;
  p.iters = diff.iters;
  p.sizeTell = Math.max(base.sizeTell, diff.sizeTell);
  p.difficulty = DIFFICULTY[difficulty] ? difficulty : 'normal';
  return p;
}
