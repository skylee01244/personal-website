// Simulated MTT field (everything outside the hero's table), payouts, and helpers.
//
// Model
//   The field is aggregated: a player count and a chip count (chips are conserved; the
//   hero's table holds the rest). Between hero-table hands every other table also plays.
//   Each field player busts with a per-hand probability (hazard) that depends only on
//   the field's average stack measured in big blinds:
//       p(S) = clamp(P100 * (100 / S) ^ ALPHA, P_MIN, P_MAX)
//   so deep stacks (S >> 20 BB) rarely bust and short stacks bust often. Busts per step
//   are Poisson(players * p * steps). A bust only removes a player; their chips stay in
//   the field (they went to other field players), so the average rises.
//
// Calibration (see tests/engine/tournament.test.js and change/0002-engine.md):
//   P100 = 0.003, ALPHA = 1.2 puts the final table (<= 9 left) of a 150-entry, 30k-stack
//   field on the shared ladder with 20-minute levels at ~30 hands/hour around level 21
//   (10th-90th percentile ~ levels 20-22), with the average stack ~20-25 BB in the late
//   stages, close to a real 1.5-day festival event.

import { randomName } from './names.js';

export const HAZARD = Object.freeze({ P100: 0.003, ALPHA: 1.2, P_MIN: 0.0002, P_MAX: 0.12 });

/** Per-player, per-hand bust probability for an average stack of `avgBB` big blinds. */
export function bustHazard(avgBB) {
  if (!(avgBB > 0)) return HAZARD.P_MAX;
  const p = HAZARD.P100 * Math.pow(100 / avgBB, HAZARD.ALPHA);
  return Math.min(HAZARD.P_MAX, Math.max(HAZARD.P_MIN, p));
}

/** Poisson sample (Knuth for small lambda, normal approximation for large). */
export function poisson(rng, lambda) {
  if (!(lambda > 0)) return 0;
  if (lambda > 30) return Math.max(0, Math.round(rng.normal(lambda, Math.sqrt(lambda))));
  const L = Math.exp(-lambda);
  let k = 0, p = 1;
  do { k++; p *= rng.next(); } while (p > L);
  return k - 1;
}

/** Standard normal CDF (Abramowitz & Stegun 7.1.26, |error| < 1.5e-7). */
export function normalCdf(z) {
  const t = 1 / (1 + 0.3275911 * Math.abs(z) / Math.SQRT2);
  const y = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t
    * Math.exp(-(z * z) / 2);
  return z >= 0 ? 0.5 * (1 + y) : 0.5 * (1 - y);
}

export const STACK_SIGMA = 0.6; // lognormal sigma of the modelled field stack distribution

/**
 * Stack drawn from a lognormal distribution with mean `avg`, clamped to
 * [minFrac * avg, maxFrac * avg] (and to `max` if given), rounded to `round` chips (pass the
 * level's chip unit, config/structures.js chipUnitFor, so stacks are whole chips in play).
 * Only when `max` is below one `round` is the result not a multiple of `round`.
 */
export function drawStack(rng, avg, { sigma = STACK_SIGMA, minFrac = 0.15, maxFrac = 4, round = 100, max = Infinity } = {}) {
  const raw = avg * Math.exp(sigma * rng.normal() - (sigma * sigma) / 2);
  let s = Math.min(Math.max(raw, avg * minFrac), avg * maxFrac, max);
  s = Math.round(s / round) * round;
  if (s < round) s = Math.min(round, Math.floor(max));
  if (s > max) s = Math.floor(max / round) * round || Math.floor(max);
  return Math.max(1, Math.floor(s));
}

export const PROFILE_WEIGHTS = [['tag', 30], ['lag', 14], ['nit', 18], ['station', 18], ['maniac', 5], ['pro', 15]];

/** Weighted random bot profile. */
export function pickProfile(rng) {
  const total = PROFILE_WEIGHTS.reduce((a, [, w]) => a + w, 0);
  let x = rng.next() * total;
  for (const [p, w] of PROFILE_WEIGHTS) { if ((x -= w) < 0) return p; }
  return 'tag';
}

// Short table names for narrow plates. Festival events retain their published
// regional mix. Each practice draw consumes just one value from the field RNG.
const PRACTICE_NAMES = Object.entries({
  KR: 'Seo-jun Min-ji Ha-neul Ji-won Do-yun Ye-rin Si-woo Jae-min Eun-chae Hyun-woo Na-ri Su-bin Hye-jin Ji-hoon Sun-woo Tae-oh Bo-ra Joon-seo Yu-jin Min-seok Soo-ah Jae-won Chae-rin Seo-yeon So-ra Jun-ho Da-eun Hyeon-jin',
  JP: 'Haruto Akari Kaito Sakura Sōta Hinata Yuzuki Daichi Yui Aoi Itsuki Haruka Kōhei Ayaka Kazuki Shiori Riku Natsuki Ryota Koharu Takumi Nanami Tsubasa Hikari',
  CN: 'Xiaoyu Zihao Yuting Minghao Xinyi Wenjie Haoran Meilin Tianyu Yuchen Ruoxi Zihan Jiahao Jingyi Zhiwei Xiaohan Yifan Lihua Chenxi Yuxuan Xinyue Jianwei Qinghe Ziqi',
  TW: 'Yu-Hsuan Chia-Lin Wei-Chen I-Ting',
  HK: 'Ka-Yan Chun-Kit Wing-Yee Wai-Lun',
  VN: 'Linh Quang Minh-Anh Bảo Ngọc Duy',
  TH: 'Niran Ploy Mali Chai Kanya Narin',
  IN: 'Ishaan Kavya Rohan Ananya Vihaan Diya',
  PH: 'Luningning Paolo Tala Amihan',
  ID: 'Putri Bima Aditya Sari',
  BR: 'Thiago Luzia Caio Iara',
  MX: 'Ximena Mateo Gael Lucía',
  AR: 'Valentín Milagros',
  TR: 'Deniz Ece Arda Leyla',
  EG: 'Youssef Nour Salma Karim',
  NG: 'Chidi Amara Temi Kelechi',
  KE: 'Amani Njeri Wanjiku Baraka',
  ZA: 'Thabo Zola',
  FR: 'Élodie Bastien Maëlle Rémi',
  IT: 'Lorenzo Giulia Enzo Chiara',
  SE: 'Linnéa Sören Freja Nils',
  PL: 'Zofia Łukasz',
  ES: 'Inés Javier Alba Iker',
  IE: 'Aoife Cian Niamh Ronan',
  AU: 'Matilda Lachie Banjo Indie',
  US: 'Marlowe Jackson Avery Sienna',
  CA: 'Jasper Amélie',
  GB: 'Otis Imogen Alfie Pippa',
  // Occasional online handles alongside given names.
  handle: 'RiverRat SeoulRoll LateReg TaroTilt PocketFox SlowBrew NoKicker KoiFlush AcePilot LowOrbit Turnip GGatsby SnapCall MochiBB OddDuck ColdDeck',
}).flatMap(([code, list]) => list.split(' ').map(name => ({ name, country: code === 'handle' ? null : code })));

function nickname(rng, used, group) {
  const taken = new Set(Array.from(used || [], n => n.toLowerCase()));
  const eligible = PRACTICE_NAMES.filter(entry => !taken.has(entry.name.toLowerCase()));
  if (!eligible.length) return randomName(rng, used);
  const preferred = group ? eligible.filter(entry => entry.country === group) : eligible;
  const pool = preferred.length ? preferred : eligible;
  const entry = pool[rng.int(pool.length)];
  used?.add(entry.name);
  return entry;
}

/**
 * A new bot player record ready for HoldemTable#seatPlayer.
 * avatar = { seed, country }: the renderer derives looks deterministically from the seed.
 */
export function makeBotPlayer(rng, { id, stack, usedNames = null, profile, practice = false, nameGroup } = {}) {
  const { name, country } = practice ? nickname(rng, usedNames, nameGroup) : randomName(rng, usedNames);
  return {
    id,
    name,
    stack,
    kind: 'bot',
    profile: profile || pickProfile(rng),
    avatar: { seed: rng.int(2147483647), country },
  };
}

/**
 * Estimated rank of a stack: 1 + players with more chips. Table stacks are known exactly;
 * the field is modelled as lognormal(mean = fieldAvg, sigma).
 */
export function estimateRank(heroStack, { otherStacks = [], fieldPlayers = 0, fieldAvg = 0, sigma = STACK_SIGMA } = {}) {
  let above = 0;
  for (const s of otherStacks) if (s > heroStack) above++;
  if (fieldPlayers > 0 && fieldAvg > 0) {
    if (heroStack <= 0) above += fieldPlayers;
    else {
      const mu = Math.log(fieldAvg) - (sigma * sigma) / 2;
      const z = (Math.log(heroStack) - mu) / sigma;
      above += fieldPlayers * (1 - normalCdf(z));
    }
  }
  return 1 + Math.round(above);
}

export class FieldModel {
  constructor({ players, chips, rng }) {
    if (!Number.isInteger(players) || players < 0) throw new Error(`FieldModel: bad players ${players}`);
    if (!Number.isInteger(chips) || chips < 0) throw new Error(`FieldModel: bad chips ${chips}`);
    this.players = players;
    this.chips = chips;
    this.rng = rng;
  }

  get avgStack() {
    return this.players > 0 ? this.chips / this.players : 0;
  }

  /**
   * Simulate `steps` hands at every other table. Returns the number of field busts
   * (chips stay in the field). Never eliminates the last field player and never more
   * than maxBusts.
   */
  simulate({ bb, steps = 1, maxBusts = Infinity }) {
    if (this.players < 2 || !(steps > 0) || !(bb > 0)) return 0;
    const lambda = this.players * bustHazard(this.avgStack / bb) * steps;
    const k = Math.max(0, Math.min(poisson(this.rng, lambda), this.players - 1, maxBusts));
    this.players -= k;
    return k;
  }

  /**
   * A realistic stack for a player leaving the field (refill), keeping the rest sensible.
   * `unit` = the smallest chip in play (config/structures.js chipUnitFor(level)): the stack is a whole
   * number of those chips, like a real bag moved from a broken table (QA-02).
   */
  drawRefillStack({ unit = 100 } = {}) {
    if (this.players <= 0) throw new Error('FieldModel: no players left');
    if (this.players === 1) return this.chips;
    const avg = this.avgStack;
    const keep = Math.ceil(avg * 0.25) * (this.players - 1); // the remaining players keep >= 25% of avg each
    const max = Math.max(1, this.chips - keep);
    return drawStack(this.rng, avg, { max, round: Math.max(1, unit | 0) });
  }

  /** Remove one player holding `stack` chips (moved to the hero's table). */
  take(stack) {
    if (this.players <= 0) throw new Error('FieldModel: no players left');
    if (!Number.isInteger(stack) || stack < 0 || stack > this.chips) throw new Error(`FieldModel: bad stack ${stack}`);
    this.players -= 1;
    this.chips -= stack;
  }
}

// ---------------------------------------------------------------------------
// Payouts
// ---------------------------------------------------------------------------

const roundDown1000 = (x) => Math.floor(x / 1000) * 1000;

/**
 * Prize structure. Amounts are KRW, multiples of 1,000, non-increasing, summing to the pool.
 *   pool       = max(gtd, floor1000(entries * buyIn * (1 - rake)))
 *   percents   = fixed percentages (SNG: [50, 30, 20]); otherwise
 *   paidPlaces = round(entries * paidFraction) (>= 1) and a power-law curve: min cash
 *                ~1.75x buy-in, 1st place ~18-25% of the pool (slightly more for small fields),
 *                places 10-18 paid in bands of 3 and 19+ in bands of 9 (like live payouts).
 * @returns {{ prizePool:number, paidPlaces:number, payouts:{place:number, amount:number}[] }}
 */
export function computePayouts({ entries, buyIn, gtd = 0, rake = 0.15, paidFraction = 0.15, percents = null }) {
  const prizePool = Math.max(gtd || 0, roundDown1000(entries * buyIn * (1 - rake)));
  if (prizePool <= 0 || entries <= 0) return { prizePool: 0, paidPlaces: 0, payouts: [] };
  let amounts;
  if (percents && percents.length) {
    const paid = Math.max(1, Math.min(percents.length, entries - 1));
    const pct = percents.slice(0, paid);
    const sum = pct.reduce((a, b) => a + b, 0);
    amounts = pct.map((p) => roundDown1000((prizePool * p) / sum));
  } else {
    const paid = Math.max(1, Math.min(entries, Math.round(entries * paidFraction)));
    if (paid === 1) amounts = [prizePool];
    else if (paid === 2) amounts = [0.65, 0.35].map((f) => roundDown1000(prizePool * f));
    else if (paid === 3) amounts = [0.5, 0.3, 0.2].map((f) => roundDown1000(prizePool * f));
    else amounts = curve(prizePool, paid, buyIn);
  }
  const rest = prizePool - amounts.reduce((a, b) => a + b, 0);
  amounts[0] += rest; // rounding remainder (a multiple of 1,000) to the winner
  return { prizePool, paidPlaces: amounts.length, payouts: amounts.map((amount, i) => ({ place: i + 1, amount })) };
}

function curve(pool, paid, buyIn) {
  const minCash = Math.min(roundDown1000(buyIn * 1.75), roundDown1000(pool / paid));
  // target share for 1st: ~22% at 23 paid, ~18% for very large fields, up to 30% for small ones
  const target = Math.min(0.3, Math.max(0.18, 0.22 - 0.03125 * (Math.log(paid) - Math.log(23))));
  const shape = (alpha) => {
    const raw = [];
    const last = Math.pow(paid, -alpha);
    for (let i = 1; i <= paid; i++) raw.push(Math.pow(i, -alpha) - last);
    const sum = raw.reduce((a, b) => a + b, 0);
    const spare = pool - paid * minCash;
    return raw.map((r) => minCash + (spare * r) / sum);
  };
  let lo = 0.05, hi = 4;
  for (let it = 0; it < 60; it++) {
    const mid = (lo + hi) / 2;
    if (shape(mid)[0] / pool < target) lo = mid; else hi = mid;
  }
  const exact = shape((lo + hi) / 2);
  // banding: 1-9 individually, 10-18 in threes, 19+ in nines (bands share the average)
  const out = new Array(paid);
  let i = 0;
  while (i < paid) {
    const size = i < 9 ? 1 : i < 18 ? 3 : 9;
    const end = Math.min(paid, i + size);
    let s = 0;
    for (let k = i; k < end; k++) s += exact[k];
    const amt = roundDown1000(s / (end - i));
    for (let k = i; k < end; k++) out[k] = amt;
    i = end;
  }
  return out;
}
