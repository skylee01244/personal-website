// Blind-vs-blind shove/fold subgame. All values in big blinds. Strategies
// condition on one of 169 classes. The payoff matrix folds in card removal
// and the project's offline showdown estimates. No board or private AI hand
// sampled by the exercise is ever used as an input to the strategy.
import { PF_EQ, availableCounts } from '../bots/equity.js';
import { CLASS_COMBOS, CLASS_COMBO_LIST, COMBO_C1, COMBO_C2, NUM_CLASSES as N } from '../bots/ranges.js';

export const COMBOS_LEFT = Array.from({ length: N }, (_, h) => {
  const k = CLASS_COMBO_LIST[h][0];
  return availableCounts([COMBO_C1[k], COMBO_C2[k]]);
});

// Reconcile quantisation and Float32 rounding so the two sides always
// share exactly one pot, including same-class contests.
export const equity = (h, v) => (1 + PF_EQ[h*N+v] - PF_EQ[v*N+h])/2;

function player() {
  const vector = () => new Float64Array(N);
  return { move: vector().fill(.5), passive: vector(), active: vector(), values: vector(), sum: vector() };
}

function update(side, matrix, other, base, weight) {
  // Each person acts only once. Regret matching+ at each information set
  // therefore needs just two regrets and no earlier own reach probability.
  for (let h = 0; h < N; h++) {
    let v = base;
    for (let j = 0, row = h*N; j < N; j++) v += matrix[row+j]*other.move[j];
    side.values[h] = v;
    if (!weight) continue;
    const p = side.move[h];
    const a = side.active[h] = Math.max(0,side.active[h] + (1-p)*v);
    const b = side.passive[h] = Math.max(0,side.passive[h] - p*v);
    side.move[h] = a+b > 0 ? a/(a+b) : .5;
    side.sum[h] += weight*side.move[h];
  }
}

// depth excludes the dead ante. Posting blinds leaves depth-.5 and depth-1.
export function solveBlinds(depth, ante, iterations = 512) {
  const pot = 1.5 + ante, finalPot = 2*depth + ante;
  const push = player(), call = player();
  const pushPay = new Float64Array(N*N), callPay = new Float64Array(N*N);
  for (let h=0; h<N; h++) for (let v=0; v<N; v++) {
    // Shoving earns the current pot less the opponent's gain from calling.
    // A call gains the expected final pot share less the additional chips.
    const gain = (1-equity(h,v))*finalPot - (depth-1);
    pushPay[h*N+v] = -gain * COMBOS_LEFT[h][v]/1225;
    callPay[v*N+h] = gain * COMBOS_LEFT[v][h]/1225;
  }
  for (let i=1; i<=iterations; i++) {
    update(push,pushPay,call,pot,i);
    update(call,callPay,push,0,i);
  }
  const total = iterations*(iterations+1)/2;
  for (const side of [push, call]) {
    for (let h=0; h<N; h++) side.move[h] = side.sum[h]/total;
  }
  update(push,pushPay,call,pot,0);
  update(call,callPay,push,0,0);
  // Best-response upper and lower bounds on SB value, across *all* deals.
  // BB values here include the chance of facing a shove. A decision chart
  // must divide that value by reach before displaying conditional call EV.
  let upper = 0, lower = 0;
  for (let h=0; h<N; h++) {
    const p = CLASS_COMBOS[h]/1326;
    upper += p*Math.max(0,push.values[h]);
    lower += p*(pot*push.move[h] - Math.max(0,call.values[h]));
  }
  return { shove: push.move, defend: call.move, gap: upper - lower, upper, lower, iterations };
}
