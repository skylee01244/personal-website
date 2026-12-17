import { practicePresets } from '../config/practice.js';
// Tournament presets and the blind ladder.
//
// Source of truth for the facts: docs/TOURNAMENT-FORMAT.md (research date 2026-12-09).
// Everything not published by the organiser is flagged in each preset's `estimated`
// object and explained in `notes`. When the official structure sheet appears, update the
// ladder/level lengths here and flip the flags.
//
// Pure data + small helpers: levelsFor, and the chip-unit API (chipUnitFor, chipUnitForLevel,
// snapRaiseTo, roundToChip, raceOffStack, colorUpSchedule). Imported by the engine
// (TournamentDirector, field), the bots, the renderer and the UI shell for preset metadata.

/**
 * Shared estimated ladder for the 30k and 40k presets (big-blind ante = BB).
 * Levels 1-30 are exactly the table in docs/TOURNAMENT-FORMAT.md. Levels 31-40 extend it
 * by x1.5-x1.67 per level so a simulated tournament can always finish.
 * Index i holds level i + 1.
 */
export const BLIND_LADDER = [
  { sb: 100, bb: 200, ante: 200 },               // 1
  { sb: 100, bb: 300, ante: 300 },               // 2
  { sb: 200, bb: 400, ante: 400 },               // 3
  { sb: 200, bb: 500, ante: 500 },               // 4   -- break
  { sb: 300, bb: 600, ante: 600 },               // 5
  { sb: 400, bb: 800, ante: 800 },               // 6
  { sb: 500, bb: 1000, ante: 1000 },             // 7
  { sb: 600, bb: 1200, ante: 1200 },             // 8   -- break (T100 stays: L9 is 800/1,600)
  { sb: 800, bb: 1600, ante: 1600 },             // 9
  { sb: 1000, bb: 2000, ante: 2000 },            // 10
  { sb: 1200, bb: 2400, ante: 2400 },            // 11
  { sb: 1500, bb: 3000, ante: 3000 },            // 12  -- break (colour-up T100: later blinds are multiples of 500)
  { sb: 2000, bb: 4000, ante: 4000 },            // 13
  { sb: 2500, bb: 5000, ante: 5000 },            // 14
  { sb: 3000, bb: 6000, ante: 6000 },            // 15
  { sb: 4000, bb: 8000, ante: 8000 },            // 16  -- break (colour-up T500: later blinds are multiples of 1,000)
  { sb: 5000, bb: 10000, ante: 10000 },          // 17
  { sb: 6000, bb: 12000, ante: 12000 },          // 18
  { sb: 8000, bb: 16000, ante: 16000 },          // 19
  { sb: 10000, bb: 20000, ante: 20000 },         // 20  -- break (colour-up T1000: later blinds are multiples of 5,000)
  { sb: 15000, bb: 30000, ante: 30000 },         // 21
  { sb: 20000, bb: 40000, ante: 40000 },         // 22
  { sb: 25000, bb: 50000, ante: 50000 },         // 23
  { sb: 30000, bb: 60000, ante: 60000 },         // 24  -- break (T5000 stays: L25 is 40,000/80,000)
  { sb: 40000, bb: 80000, ante: 80000 },         // 25
  { sb: 50000, bb: 100000, ante: 100000 },       // 26
  { sb: 60000, bb: 120000, ante: 120000 },       // 27
  { sb: 80000, bb: 160000, ante: 160000 },       // 28  -- break (colour-up T5000: later blinds are multiples of 25,000)
  { sb: 100000, bb: 200000, ante: 200000 },      // 29
  { sb: 150000, bb: 300000, ante: 300000 },      // 30
  // ---- extension past the published estimate (x1.5 - x1.67 per level) ----
  { sb: 250000, bb: 500000, ante: 500000 },      // 31
  { sb: 400000, bb: 800000, ante: 800000 },      // 32  -- break (colour-up T25000)
  { sb: 600000, bb: 1200000, ante: 1200000 },    // 33
  { sb: 1000000, bb: 2000000, ante: 2000000 },   // 34
  { sb: 1500000, bb: 3000000, ante: 3000000 },   // 35
  { sb: 2500000, bb: 5000000, ante: 5000000 },   // 36  -- break (colour-up T100000)
  { sb: 4000000, bb: 8000000, ante: 8000000 },   // 37
  { sb: 6000000, bb: 12000000, ante: 12000000 }, // 38
  { sb: 10000000, bb: 20000000, ante: 20000000 },// 39
  { sb: 15000000, bb: 30000000, ante: 30000000 },// 40
];

// ---------------------------------------------------------------------------------------------
// Chips in play: denominations, colour-ups and the chip unit (single source of truth)
// ---------------------------------------------------------------------------------------------
// Live tournaments bet in multiples of the smallest chip on the table. A small chip is coloured up
// (raced off) at a break only when it is no longer needed: every LATER blind and ante must be a
// multiple of the next denomination. On the shared ladder that gives:
//   L1-L12   100/200 .. 1,500/3,000         unit 100   (L9 800/1,600 and L11 1,200/2,400 need T100)
//   break after L12: colour-up T100   ->  L13-L16 (2,000/4,000 .. 4,000/8,000)        unit 500
//   break after L16: colour-up T500   ->  L17-L20 (5,000/10,000 .. 10,000/20,000)     unit 1,000
//   break after L20: colour-up T1000  ->  L21-L28 (15,000/30,000 .. 80,000/160,000)   unit 5,000
//   (nothing after L24: L25 is 40,000/80,000, not a multiple of 25,000)
//   break after L28: colour-up T5000  ->  L29-L32 unit 25,000
//   break after L32: colour-up T25000 ->  L33-L36 unit 100,000
//   break after L36: colour-up T100000 -> L37+    unit 500,000
// The schedule is DERIVED from BLIND_LADDER (colorUpSchedule), so it stays consistent when the official
// structure sheet changes the ladder. Users: the bots round every bet/raise to chipUnitFor(level) (except
// true all-ins), the field draws refill stacks in whole units, the renderer's smallest chip follows it,
// and the action sanitiser / bet slider should snap with snapRaiseTo (see change/0010).

/** Chip denominations of the live set (smallest first). js/render/chips.js DENOMS draws the same set. */
export const CHIP_DENOMS = Object.freeze([100, 500, 1000, 5000, 25000, 100000, 500000, 1000000]);

// Finer and bigger chips, only for blinds that are not on the ladder (tests, custom structures: 25/50, 5/10).
const ALL_DENOMS = Object.freeze([1, 5, 25, ...CHIP_DENOMS, 5000000, 25000000]);

const blindsOf = (l) => [l.sb, l.bb, l.ante].filter((x) => Number(x) > 0);
const allMultiples = (levels, d) => levels.every((l) => blindsOf(l).every((x) => x % d === 0));

/**
 * Colour-up schedule for a ladder with a break after every `every` levels: { [afterLevel]: chipRemoved }.
 * The starting chip is the largest denomination that divides every blind/ante of the whole ladder (chips
 * are only ever removed, never added). At the break after level L the smallest chip goes when every
 * blind/ante of the levels after L is a multiple of the next denomination (one denomination per break).
 */
export function colorUpSchedule(ladder = BLIND_LADDER, every = 4, denoms = CHIP_DENOMS) {
  const out = {};
  if (!ladder.length || !(every > 0)) return out;
  let di = -1;
  for (let i = 0; i < denoms.length; i++) if (allMultiples(ladder, denoms[i])) di = i;
  if (di < 0) return out; // the ladder needs chips finer than the live set: no colour-ups
  for (let L = every; L < ladder.length; L += every) {
    if (di + 1 >= denoms.length) break;
    if (allMultiples(ladder.slice(L), denoms[di + 1])) { out[L] = denoms[di]; di++; }
  }
  return out;
}

/**
 * Chip coloured up (raced off) at the break after the given level, derived from BLIND_LADDER:
 * { 12: 100, 16: 500, 20: 1000, 28: 5000, 32: 25000, 36: 100000 }.
 */
export const COLOR_UPS = Object.freeze(colorUpSchedule(BLIND_LADDER, 4));

// The smallest chip in play at each ladder level (index i = level i + 1).
const LADDER_UNITS = (() => {
  const units = [];
  let di = -1;
  for (let i = 0; i < CHIP_DENOMS.length; i++) if (allMultiples(BLIND_LADDER, CHIP_DENOMS[i])) di = i;
  let unit = di >= 0 ? CHIP_DENOMS[di] : 1;
  for (let L = 1; L <= BLIND_LADDER.length; L++) {
    units.push(unit);
    if (COLOR_UPS[L]) unit = CHIP_DENOMS[CHIP_DENOMS.indexOf(COLOR_UPS[L]) + 1];
  }
  return units;
})();
const LADDER_BY_BB = new Map(BLIND_LADDER.map((l, i) => [l.bb, i]));

/** Smallest chip in play at ladder level `index` (1-based): 100 for L1-12, 500 for L13-16, 1,000 for L17-20 ... */
export function chipUnitForLevel(index) {
  const i = Math.max(1, Math.min(BLIND_LADDER.length, Math.floor(Number(index) || 1)));
  return LADDER_UNITS[i - 1];
}

/**
 * The chip unit for a level: every bet and raise is a multiple of it, except all-ins.
 * Accepts a Level-like object { sb, bb, ante } (a BotView's { smallBlind, bigBlind, ante } works too) or a
 * big blind number.
 *   - Blinds on BLIND_LADDER follow the colour-up schedule (L1-12 -> 100, L13-16 -> 500, L17-20 -> 1,000 ...).
 *   - Other blinds: the largest denomination (1, 5, 25, 100, 500, ...) that divides the blinds and the ante.
 * The result always divides sb, bb and ante, so the blinds can be posted in whole chips.
 * opts.ladderOnly: return 1 for blinds that are not on BLIND_LADDER (the engine's split-pot rule uses this,
 * so custom test structures keep exact 1-chip splits).
 */
export function chipUnitFor(level, opts = {}) {
  let sb = 0, bb = 0, ante = 0;
  if (typeof level === 'number') bb = level;
  else if (level && typeof level === 'object') {
    sb = Number(level.sb ?? level.smallBlind) || 0;
    bb = Number(level.bb ?? level.bigBlind) || 0;
    ante = Number(level.ante) || 0;
  }
  if (!(bb > 0)) return CHIP_DENOMS[0];
  const blinds = [sb, bb, ante].filter((x) => x > 0);
  const divides = (d) => blinds.every((x) => x % d === 0);
  const li = LADDER_BY_BB.get(bb);
  let u = 1;
  if (li !== undefined) u = LADDER_UNITS[li];
  else if (opts.ladderOnly) return 1;
  else for (const d of ALL_DENOMS) if (d <= bb && divides(d)) u = d;
  // never a chip the blinds cannot be posted in (e.g. a ladder big blind with an unusual small blind)
  let k = ALL_DENOMS.indexOf(u);
  while (u > 1 && !divides(u)) u = k > 0 ? ALL_DENOMS[--k] : 1;
  return u;
}

/** Round `amount` to a multiple of `unit`: mode 'nearest' (default), 'down' or 'up'. */
export function roundToChip(amount, unit, mode = 'nearest') {
  const u = Number(unit) > 0 ? Number(unit) : 1;
  const q = (Number(amount) || 0) / u;
  const n = mode === 'down' ? Math.floor(q + 1e-9) : mode === 'up' ? Math.ceil(q - 1e-9) : Math.round(q);
  return n * u;
}

/**
 * A legal bet/raise "to" amount on the chip grid (bots, the action sanitiser, the bet slider):
 *   - `to` >= maxRaiseTo returns maxRaiseTo (the all-in, whatever its amount);
 *   - otherwise `to` is rounded to a multiple of `unit` (mode 'nearest' | 'down' | 'up'), then raised to the
 *     first multiple >= minRaiseTo;
 *   - a rounded amount that reaches maxRaiseTo becomes maxRaiseTo (all-in).
 * `legal` = { minRaiseTo, maxRaiseTo } (LegalActions). A result equal to maxRaiseTo means all-in; every other
 * result is a multiple of `unit` and lies in [minRaiseTo, maxRaiseTo).
 */
export function snapRaiseTo(to, legal, unit, mode = 'nearest') {
  const max = legal.maxRaiseTo;
  const min = Math.min(legal.minRaiseTo, max);
  const x = Math.round(Number(to));
  if (!Number.isFinite(x)) return snapRaiseTo(min, legal, unit, 'up');
  if (x >= max) return max;
  let v = roundToChip(x, unit, mode);
  if (v < min) v = roundToChip(min, unit, 'up');
  return v >= max ? max : v;
}

/**
 * Chip race at a colour-up: the chips below the new `unit` are raced off. Expected-value rounding (an odd
 * remainder of at least half a unit becomes one new chip), and nobody is raced out of the tournament (a
 * stack below one unit keeps one chip). A stack of 0 stays 0.
 */
export function raceOffStack(stack, unit) {
  const s = Math.max(0, Math.floor(Number(stack) || 0));
  if (s <= 0) return 0;
  return Math.max(unit, roundToChip(s, unit, 'nearest'));
}

const SOURCES = [
  'https://somuchpoker.com/events-calendar/ip/2027/infinity-poker-incheon-2027-schedule-venue-and-event-guide',
  'https://somuchpoker.com/events-calendar/ip/2027/infinity-poker-incheon-2027-schedule-venue-and-event-guide/schedule',
  'https://somuchpoker.com/news/infinity-poker-incheon-2027-paradise-city-debut',
  'https://somuchpoker.com/news/infinity-poker-2027-incheon-launch',
];

const FESTIVAL = 'Infinity Poker Incheon 2027 (Paradise City, Incheon, 5-14 March 2027)';

// Shared defaults for all presets.
const BASE = {
  festival: FESTIVAL,
  anteType: 'bb',
  seatsPerTable: 9,
  breakEveryLevels: 4,
  breakMinutes: 15,
  startLevel: 1,
  mode: 'mtt',
  rake: 0.15,          // prize pool = max(GTD, entries x buy-in x (1 - rake)); rake not published
  paidFraction: 0.15,  // ~15% of the field paid (estimated)
  survivorRate: null,  // only for Day-2 presets: share of total entries still alive at the start
  sources: SOURCES,
};

/**
 * Presets. Fields (contract + additions):
 *   id, name, event, buyInKRW, gtdKRW, startingStack, levelMinutes, breakEveryLevels,
 *   breakMinutes, anteType, defaultFieldSize, seatsPerTable,
 *   estimated: { levelMinutes, structure, seats, ... } (true = not published, app assumption),
 *   official:  { ... } (true = published by the organiser),
 *   notes, sources,
 *   additions: festival, flight, schedule[], mode ('mtt'|'sng'), startLevel (1-based ladder
 *   level the preset starts at), rake, paidFraction, survivorRate (Day-2 presets),
 *   payoutPercents (SNG), ladder (optional override of BLIND_LADDER).
 */
export const PRESETS = {
  ...practicePresets(BLIND_LADDER),
  'sc-day1': {
    ...BASE,
    id: 'sc-day1',
    name: 'Somuchpoker Championship - Day 1A/1B',
    event: 'Event #2 Somuchpoker Championship',
    flight: 'Day 1A / Day 1B',
    schedule: ['Day 1A: Thu 5 Mar 2027 12:00', 'Day 1B: Thu 5 Mar 2027 16:00', 'Final Day: Fri 6 Mar 2027 11:00'],
    buyInKRW: 600000,
    gtdKRW: 50000000,
    startingStack: 30000,
    levelMinutes: 20,
    defaultFieldSize: 150,
    estimated: { levelMinutes: true, structure: true, seats: true, breaks: true, payouts: true, fieldSize: true },
    official: { buyIn: true, gtd: true, startingStack: true, schedule: true, levelMinutes: false },
    notes: 'Buy-in, GTD, 30,000 starting stack and the schedule are official. The 20-minute level, the blind ladder '
      + '(big-blind ante), 9-handed tables, 15-minute breaks every 4 levels and the payout curve are estimates: '
      + 'no structure sheet was published at research time (2026-12-09). Default field 150 entries '
      + '(50M GTD / 600K = ~84 entries cover the guarantee; ~99 after the assumed 15% rake).',
  },
  'sc-turbo': {
    ...BASE,
    id: 'sc-turbo',
    name: 'Somuchpoker Championship - Day 1C Turbo',
    event: 'Event #2 Somuchpoker Championship',
    flight: 'Day 1C (Turbo)',
    schedule: ['Day 1C (Turbo): Thu 5 Mar 2027 20:30', 'Final Day: Fri 6 Mar 2027 11:00'],
    buyInKRW: 600000,
    gtdKRW: 50000000,
    startingStack: 30000,
    levelMinutes: 15,
    defaultFieldSize: 150,
    estimated: { levelMinutes: true, structure: true, seats: true, breaks: true, payouts: true, fieldSize: true },
    official: { buyIn: true, gtd: true, startingStack: true, schedule: true, levelMinutes: false },
    notes: 'Same official facts as Day 1A/1B; the flight is labelled Turbo. 15-minute levels are an estimate '
      + '(one step faster than the Main Event turbo flight\'s official 20 minutes).',
  },
  'sc-final': {
    ...BASE,
    id: 'sc-final',
    name: 'Somuchpoker Championship - Final Day',
    event: 'Event #2 Somuchpoker Championship',
    flight: 'Final Day',
    schedule: ['Final Day: Fri 6 Mar 2027 11:00'],
    buyInKRW: 600000,
    gtdKRW: 50000000,
    startingStack: 100000,
    levelMinutes: 25,
    startLevel: 13,
    survivorRate: 0.3,
    defaultFieldSize: 45,
    estimated: { levelMinutes: true, structure: true, seats: true, breaks: true, payouts: true, fieldSize: true, startLevel: true, startingStack: true },
    official: { buyIn: true, gtd: true, startingStack: false, schedule: true, levelMinutes: false },
    notes: 'Practice the Final Day: you start with an average bag. Estimates: Day 1 flights play 12 levels, so the '
      + 'Final Day starts at level 13 (2,000/4,000/4,000); about 30% of entries survive Day 1 (45 of 150), so the '
      + 'average bag is ~100,000 (25 BB). 25-minute levels are an estimate. Prize pool and paid places are '
      + 'computed from the total entries (fieldSize / survivorRate).',
  },
  'main-day1': {
    ...BASE,
    id: 'main-day1',
    name: 'Main Event - Day 1 (flights 1A-1F)',
    event: 'Event #47 Main Event',
    flight: 'Day 1A-1F',
    schedule: ['Day 1A-1F: 10-12 Mar 2027 at 11:00 and 16:00/17:00', 'Day 2: 13 Mar 2027 11:00', 'Final Table: 14 Mar 2027 11:00'],
    buyInKRW: 1500000,
    gtdKRW: 600000000,
    startingStack: 40000,
    levelMinutes: 25,
    defaultFieldSize: 500,
    estimated: { levelMinutes: false, structure: true, seats: true, breaks: true, payouts: true, fieldSize: true },
    official: { buyIn: true, gtd: true, startingStack: true, schedule: true, levelMinutes: true },
    notes: '25-minute levels, 40,000 stack, buy-in and GTD are official. The blind ladder, 9-handed tables and '
      + 'payouts are estimates. Default field 500 entries across all flights (600M GTD / 1.5M = 400 entries; '
      + '~471 after the assumed 15% rake). Real Day 1 flights stop after a fixed number of levels; the app plays '
      + 'on to the end.',
  },
  'main-turbo': {
    ...BASE,
    id: 'main-turbo',
    name: 'Main Event - Day 1G Turbo',
    event: 'Event #47 Main Event',
    flight: 'Day 1G (Turbo, final flight)',
    schedule: ['Day 1G (Turbo): 12 Mar 2027 20:00', 'Day 2: 13 Mar 2027 11:00'],
    buyInKRW: 1500000,
    gtdKRW: 600000000,
    startingStack: 40000,
    levelMinutes: 20,
    defaultFieldSize: 500,
    estimated: { levelMinutes: false, structure: true, seats: true, breaks: true, payouts: true, fieldSize: true },
    official: { buyIn: true, gtd: true, startingStack: true, schedule: true, levelMinutes: true },
    notes: '20-minute levels on the 1G turbo flight are official; the ladder and payouts are estimates.',
  },
  'main-day2': {
    ...BASE,
    id: 'main-day2',
    name: 'Main Event - Day 2',
    event: 'Event #47 Main Event',
    flight: 'Day 2 (all flights combined)',
    schedule: ['Day 2: 13 Mar 2027 11:00', 'Final Table: 14 Mar 2027 11:00'],
    buyInKRW: 1500000,
    gtdKRW: 600000000,
    startingStack: 160000,
    levelMinutes: 30,
    startLevel: 17,
    survivorRate: 0.25,
    defaultFieldSize: 125,
    estimated: { levelMinutes: false, structure: true, seats: true, breaks: true, payouts: true, fieldSize: true, startLevel: true, startingStack: true },
    official: { buyIn: true, gtd: true, startingStack: false, schedule: true, levelMinutes: true },
    notes: '30-minute levels on Day 2 are official (all flights combine, largest bag forward). Estimates: Day 1 '
      + 'flights play 16 levels, so Day 2 starts at level 17 (5,000/10,000/10,000); ~25% of 500 entries survive '
      + '(125), average bag ~160,000 (16 BB). Prize pool and paid places use the total entries.',
  },
  'mini-main': {
    ...BASE,
    id: 'mini-main',
    name: 'Mini Main Event',
    event: 'Event #6 Mini Main Event',
    flight: 'One-day flights (5-13 Mar), Day 2 on 14 Mar',
    schedule: ['Flights: 5-13 Mar 2027', 'Day 2: 14 Mar 2027 (all players paid, largest bag)'],
    buyInKRW: 450000,
    gtdKRW: 150000000,
    startingStack: 30000,
    levelMinutes: 20,
    defaultFieldSize: 400,
    estimated: { levelMinutes: true, structure: true, seats: true, breaks: true, payouts: true, fieldSize: true },
    official: { buyIn: true, gtd: true, startingStack: true, schedule: true, levelMinutes: false },
    notes: 'Buy-in KRW 450,000, GTD KRW 150,000,000 and the 30,000 stack are official. Level length (20 min), '
      + 'ladder and payouts are estimates. Default field 400 entries (150M / 450K = 334 entries; ~392 after the '
      + 'assumed 15% rake).',
  },
  'sng-9': {
    ...BASE,
    id: 'sng-9',
    name: 'Quick 9-max Sit & Go',
    event: 'Practice Sit & Go',
    flight: 'Single table',
    schedule: [],
    mode: 'sng',
    buyInKRW: 100000,
    gtdKRW: 0,
    rake: 0,
    startingStack: 10000,
    levelMinutes: 10,
    breakEveryLevels: 0,
    breakMinutes: 0,
    defaultFieldSize: 9,
    payoutPercents: [50, 30, 20],
    estimated: { levelMinutes: false, structure: false, seats: false, breaks: false, payouts: false, fieldSize: false },
    official: {},
    notes: 'Not a festival event: a quick single-table practice format on the shared ladder (10,000 chips = 50 BB '
      + 'at level 1, 10-minute levels = 5 hands per level at live pace, no breaks). Top 3 paid 50/30/20 of a '
      + 'nominal KRW 900,000 pool.',
  },
};

/** Preset ids in display order. */
export const PRESET_ORDER = ['home-game', 'short-stack', 'main-practice', 'sc-day1', 'sc-turbo', 'sc-final', 'main-day1', 'main-turbo', 'main-day2', 'mini-main', 'sng-9'];

/** Look up a preset by id (or return the object if one is passed). */
export function getPreset(idOrPreset) {
  if (idOrPreset && typeof idOrPreset === 'object') return idOrPreset;
  const p = PRESETS[idOrPreset];
  if (!p) throw new Error(`Unknown preset ${idOrPreset}`);
  return p;
}

/**
 * Levels of a preset starting at preset.startLevel, with breaks inserted after every
 * `breakEveryLevels` ladder levels (by absolute level number: after 4, 8, 12, ...).
 * Level = { index (1-based ladder level), sb, bb, ante, minutes, isBreak: false }
 * Break = { isBreak: true, minutes, afterLevel, colorUp? }
 */
export function levelsFor(presetOrId) {
  const preset = getPreset(presetOrId);
  const ladder = preset.ladder || BLIND_LADDER;
  const start = Math.max(1, preset.startLevel || 1);
  const every = preset.breakEveryLevels || 0;
  const out = [];
  for (let i = start; i <= ladder.length; i++) {
    const l = ladder[i - 1];
    const ante = preset.anteType === 'none' ? 0 : l.ante;
    out.push({ index: i, sb: l.sb, bb: l.bb, ante, minutes: preset.levelMinutes, isBreak: false });
    if (every > 0 && i % every === 0 && i < ladder.length && preset.breakMinutes > 0) {
      const brk = { isBreak: true, minutes: preset.breakMinutes, afterLevel: i };
      if (COLOR_UPS[i]) brk.colorUp = COLOR_UPS[i];
      out.push(brk);
    }
  }
  return out;
}
