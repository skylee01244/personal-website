// Light ICM / bubble-pressure model.
//
// Two tools:
// 1. Exact Malmuth-Harville ICM (icmEquities) when the whole tournament sits at this table
//    (final table, or a sit & go): every remaining player and the payouts are known. A
//    call-off decision then needs   eq >= (EV_fold - EV_lose) / (EV_win - EV_lose)
//    instead of the chip-EV pot odds; the difference is the "ICM premium".
// 2. A heuristic for big MTT fields where only one table is visible:
//       pressure = 1 on the bubble (playersLeft = paid + 1), fading to 0 about
//                  max(3, 25% of paid) eliminations before it; 0.12 in the money
//                  (pay jumps), 0.5 at the final table;
//       premium  = 0.11 * icmFactor * pressure * shape(stack / average) * cover * risk
//    shape favours medium stacks (0.5-1.6x average = 1.0), short stacks still gamble
//    (0.35 below 0.25x), big stacks feel less (0.45 above 2.5x); cover = 1 when the
//    opponent covers us (we can bust), 0.45 otherwise; risk = share of our stack at risk.
// Big stacks also get an aggression boost on first-in decisions near the bubble, medium
// stacks a slight squeeze. Everything returns 0 when view.tournament is missing.

/**
 * Malmuth-Harville equities. stacks: chips per player (>0), payouts: prize per place
 * (index 0 = 1st). Returns an array of expected prizes. O(2^n * n) with n <= ~12.
 */
export function icmEquities(stacks, payouts) {
  const n = stacks.length;
  const out = new Array(n).fill(0);
  if (n === 0) return out;
  const total = stacks.reduce((a, b) => a + b, 0);
  if (total <= 0) return out;
  const k = Math.min(payouts.length, n);
  if (n > 14) {
    // fallback: chip-proportional for 1st, crude for the rest
    for (let i = 0; i < n; i++) out[i] = (stacks[i] / total) * payouts.slice(0, k).reduce((a, b) => a + b, 0);
    return out;
  }
  const size = 1 << n;
  const prob = new Float64Array(size);
  const sum = new Float64Array(size);
  const pop = new Uint8Array(size);
  for (let m = 1; m < size; m++) {
    const low = m & -m;
    const i = 31 - Math.clz32(low);
    sum[m] = sum[m ^ low] + stacks[i];
    pop[m] = pop[m ^ low] + 1;
  }
  prob[0] = 1;
  // process masks in increasing popcount (masks of size p finish places 1..p)
  const byPop = Array.from({ length: n + 1 }, () => []);
  for (let m = 0; m < size; m++) byPop[pop[m]].push(m);
  for (let p = 0; p < k; p++) {
    for (const m of byPop[p]) {
      const pm = prob[m];
      if (pm === 0) continue;
      const rest = total - sum[m];
      if (rest <= 0) continue;
      for (let i = 0; i < n; i++) {
        if (m & (1 << i)) continue;
        const q = pm * (stacks[i] / rest);
        out[i] += q * payouts[p];
        if (p + 1 < k) prob[m | (1 << i)] += q;
      }
    }
  }
  return out;
}

function payoutAmounts(t) {
  if (!t || !Array.isArray(t.payouts)) return [];
  return t.payouts.map((p) => (typeof p === 'number' ? p : p.amount)).filter((x) => x > 0);
}

/** Players still in the tournament at this table (chips behind or in the pot). */
function aliveAtTable(ctx) {
  return ctx.players.filter((p) => p.stack + (p.totalIn || 0) > 0);
}

/** True when the whole remaining field sits at this table and payouts are known. */
export function exactIcmAvailable(ctx) {
  const t = ctx.tournament;
  if (!t || !t.paidPlaces || !payoutAmounts(t).length) return false;
  const alive = aliveAtTable(ctx);
  return alive.length >= 2 && alive.length >= t.playersLeft && alive.length <= 12;
}

/** 0..1 bubble pressure (see header). */
export function bubblePressure(t) {
  if (!t || !t.paidPlaces || !t.playersLeft) return 0;
  const d = t.playersLeft - t.paidPlaces;
  if (d <= 0) {
    if (t.playersLeft <= 1) return 0;
    return t.isFinalTable ? 0.5 : 0.12;
  }
  const scale = Math.max(3, t.paidPlaces * 0.25);
  return Math.max(0, Math.min(1, 1 - (d - 1) / scale));
}

export function stackShape(ratio) {
  if (ratio < 0.25) return 0.35;
  if (ratio < 0.5) return 0.75;
  if (ratio < 1.6) return 1.0;
  if (ratio < 2.5) return 0.7;
  return 0.45;
}

/**
 * Exact ICM required equity for calling an all-in from `villainSeat` (heads-up confrontation;
 * everyone else keeps their current stack). Returns { required, chipRequired } or null.
 */
export function icmCallRequirement(ctx, villainSeat) {
  if (!exactIcmAvailable(ctx)) return null;
  const t = ctx.tournament;
  const pays = payoutAmounts(t);
  const alive = aliveAtTable(ctx);
  const hi = alive.findIndex((p) => p.seat === ctx.seat);
  const vi = alive.findIndex((p) => p.seat === villainSeat);
  if (hi < 0 || vi < 0) return null;
  const callAmt = ctx.toCall;
  const pot = ctx.pot;
  const capped = ctx.cappedPot;
  const base = alive.map((p) => p.stack);
  const fold = base.slice();
  fold[vi] += pot;
  const win = base.slice();
  win[hi] = base[hi] + capped;
  win[vi] = base[vi] + (pot - capped);
  const lose = base.slice();
  lose[hi] = base[hi] - callAmt;
  lose[vi] = base[vi] + pot + callAmt;
  const ev = (st) => {
    const idx = [], s = [];
    st.forEach((x, i) => { if (x > 0) { idx.push(i); s.push(x); } });
    const eq = icmEquities(s, pays);
    // busted players: they take the lowest remaining place among the busted (approximate as
    // the prize for place = number alive in that scenario + 1)
    const out = new Array(st.length).fill(0);
    idx.forEach((i, j) => { out[i] = eq[j]; });
    const bustPlace = s.length + 1;
    st.forEach((x, i) => { if (x <= 0) out[i] = pays[bustPlace - 1] || 0; });
    return out[hi];
  };
  const eFold = ev(fold), eWin = ev(win), eLose = ev(lose);
  const chipRequired = callAmt / (capped + callAmt);
  if (!(eWin > eLose)) return { required: chipRequired, chipRequired };
  const required = Math.max(0, Math.min(1, (eFold - eLose) / (eWin - eLose)));
  return { required, chipRequired };
}

/**
 * Equity premium (0..~0.2) to add to the equity a big call needs. `villainSeat` is the
 * aggressor; `callAmt` defaults to the current call. Uses exact ICM when possible.
 */
export function icmPremium(ctx, villainSeat, icmFactor = 1) {
  const t = ctx.tournament;
  if (!t || icmFactor <= 0) return 0;
  const villain = ctx.bySeat[villainSeat];
  const callAmt = ctx.toCall;
  if (!villain || callAmt <= 0) return 0;
  const vTotal = villain.stack + villain.bet;
  const risk = Math.min(1, Math.max(0.3, callAmt / Math.max(1, ctx.stackTotal)));
  if (exactIcmAvailable(ctx) && (villain.allIn || callAmt >= ctx.stack * 0.9 || vTotal <= ctx.stackTotal)) {
    const r = icmCallRequirement(ctx, villainSeat);
    if (r) return Math.max(0, r.required - r.chipRequired) * Math.min(1.2, icmFactor);
  }
  const pressure = bubblePressure(t);
  if (pressure <= 0) return 0;
  const avg = t.avgStack || ctx.stackTotal;
  const ratio = (ctx.stack + (ctx.me.totalIn || 0)) / Math.max(1, avg);
  const covers = vTotal >= ctx.stackTotal ? 1 : 0.45;
  return 0.11 * icmFactor * pressure * stackShape(ratio) * covers * risk;
}

/**
 * Multiplier for first-in opening/shoving widths near the bubble: big stacks open up,
 * medium stacks tighten slightly, short stacks unchanged.
 */
export function firstInWidthMult(ctx, icmFactor = 1) {
  const t = ctx.tournament;
  if (!t || icmFactor <= 0) return 1;
  const pressure = bubblePressure(t);
  if (pressure <= 0) return 1;
  const avg = t.avgStack || ctx.stackTotal;
  const ratio = (ctx.stack + (ctx.me.totalIn || 0)) / Math.max(1, avg);
  const f = Math.min(1, icmFactor);
  if (ratio >= 1.6) return 1 + 0.3 * pressure * f;
  if (ratio >= 0.5) return 1 - 0.12 * pressure * f;
  return 1;
}

/** Short text for the coach. */
export function describePressure(ctx) {
  const t = ctx.tournament;
  if (!t) return '';
  if (t.isBubble) return 'bubble';
  if (t.isFinalTable) return 'final table';
  const p = bubblePressure(t);
  if (p >= 0.5 && t.playersLeft > t.paidPlaces) return 'near the bubble';
  return '';
}
