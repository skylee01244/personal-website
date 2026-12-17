import { practicePresets } from '../config/practice.js';
// FALLBACK / MOCK ONLY. The real presets live in js/config/structures.js (ENGINE owner).
// This is a verbatim copy of main:js/config/structures.js (engine commit e69c4f1, merged in e87bb99) with the
// exports renamed, used:
//   - by js/main.js only if ./config/structures.js fails to load (it logs a warning), and
//   - by dev/ui-demo.js as mock data when the real module is not present.
// If structures.js changes shape, refresh this file:  git show main:js/config/structures.js  (then rename exports).
//
// Tournament presets and the blind ladder.
//
// Source of truth for the facts: docs/TOURNAMENT-FORMAT.md (research date 2026-12-09).
// Everything not published by the organiser is flagged in each preset's `estimated`
// object and explained in `notes`. When the official structure sheet appears, update the
// ladder/level lengths here and flip the flags.
//
// Pure data + one helper (levelsFor). Imported by the engine (TournamentDirector) and by
// the UI shell for preset metadata.

/**
 * Shared estimated ladder for the 30k and 40k presets (big-blind ante = BB).
 * Levels 1-30 are exactly the table in docs/TOURNAMENT-FORMAT.md. Levels 31-40 extend it
 * by x1.5-x1.67 per level so a simulated tournament can always finish.
 * Index i holds level i + 1.
 */
export const FALLBACK_BLIND_LADDER = [
  { sb: 100, bb: 200, ante: 200 },               // 1
  { sb: 100, bb: 300, ante: 300 },               // 2
  { sb: 200, bb: 400, ante: 400 },               // 3
  { sb: 200, bb: 500, ante: 500 },               // 4   -- break
  { sb: 300, bb: 600, ante: 600 },               // 5
  { sb: 400, bb: 800, ante: 800 },               // 6
  { sb: 500, bb: 1000, ante: 1000 },             // 7
  { sb: 600, bb: 1200, ante: 1200 },             // 8   -- break (colour-up T100)
  { sb: 800, bb: 1600, ante: 1600 },             // 9
  { sb: 1000, bb: 2000, ante: 2000 },            // 10
  { sb: 1200, bb: 2400, ante: 2400 },            // 11
  { sb: 1500, bb: 3000, ante: 3000 },            // 12  -- break
  { sb: 2000, bb: 4000, ante: 4000 },            // 13
  { sb: 2500, bb: 5000, ante: 5000 },            // 14
  { sb: 3000, bb: 6000, ante: 6000 },            // 15
  { sb: 4000, bb: 8000, ante: 8000 },            // 16  -- break (colour-up T500, estimated)
  { sb: 5000, bb: 10000, ante: 10000 },          // 17
  { sb: 6000, bb: 12000, ante: 12000 },          // 18
  { sb: 8000, bb: 16000, ante: 16000 },          // 19
  { sb: 10000, bb: 20000, ante: 20000 },         // 20  -- break (colour-up T1000, estimated)
  { sb: 15000, bb: 30000, ante: 30000 },         // 21
  { sb: 20000, bb: 40000, ante: 40000 },         // 22
  { sb: 25000, bb: 50000, ante: 50000 },         // 23
  { sb: 30000, bb: 60000, ante: 60000 },         // 24  -- break (colour-up T5000, estimated)
  { sb: 40000, bb: 80000, ante: 80000 },         // 25
  { sb: 50000, bb: 100000, ante: 100000 },       // 26
  { sb: 60000, bb: 120000, ante: 120000 },       // 27
  { sb: 80000, bb: 160000, ante: 160000 },       // 28  -- break
  { sb: 100000, bb: 200000, ante: 200000 },      // 29
  { sb: 150000, bb: 300000, ante: 300000 },      // 30
  // ---- extension past the published estimate (x1.5 - x1.67 per level) ----
  { sb: 250000, bb: 500000, ante: 500000 },      // 31
  { sb: 400000, bb: 800000, ante: 800000 },      // 32  -- break
  { sb: 600000, bb: 1200000, ante: 1200000 },    // 33
  { sb: 1000000, bb: 2000000, ante: 2000000 },   // 34
  { sb: 1500000, bb: 3000000, ante: 3000000 },   // 35
  { sb: 2500000, bb: 5000000, ante: 5000000 },   // 36  -- break
  { sb: 4000000, bb: 8000000, ante: 8000000 },   // 37
  { sb: 6000000, bb: 12000000, ante: 12000000 }, // 38
  { sb: 10000000, bb: 20000000, ante: 20000000 },// 39
  { sb: 15000000, bb: 30000000, ante: 30000000 },// 40
];

/** Chip denomination coloured up at the break after the given level (informational only). */
// Kept equal to structures.js COLOR_UPS (derived there from the ladder since change 0010; refreshed in 0011).
export const FALLBACK_COLOR_UPS = { 12: 100, 16: 500, 20: 1000, 28: 5000, 32: 25000, 36: 100000 };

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
export const FALLBACK_PRESETS = {
  ...practicePresets(FALLBACK_BLIND_LADDER),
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
export const FALLBACK_PRESET_ORDER = ['home-game', 'short-stack', 'main-practice', 'sc-day1', 'sc-turbo', 'sc-final', 'main-day1', 'main-turbo', 'main-day2', 'mini-main', 'sng-9'];

/** Look up a preset by id (or return the object if one is passed). */
function getPreset(idOrPreset) {
  if (idOrPreset && typeof idOrPreset === 'object') return idOrPreset;
  const p = FALLBACK_PRESETS[idOrPreset];
  if (!p) throw new Error(`Unknown preset ${idOrPreset}`);
  return p;
}

/**
 * Levels of a preset starting at preset.startLevel, with breaks inserted after every
 * `breakEveryLevels` ladder levels (by absolute level number: after 4, 8, 12, ...).
 * Level = { index (1-based ladder level), sb, bb, ante, minutes, isBreak: false }
 * Break = { isBreak: true, minutes, afterLevel, colorUp? }
 */
export function fallbackLevelsFor(presetOrId) {
  const preset = getPreset(presetOrId);
  const ladder = preset.ladder || FALLBACK_BLIND_LADDER;
  const start = Math.max(1, preset.startLevel || 1);
  const every = preset.breakEveryLevels || 0;
  const out = [];
  for (let i = start; i <= ladder.length; i++) {
    const l = ladder[i - 1];
    const ante = preset.anteType === 'none' ? 0 : l.ante;
    out.push({ index: i, sb: l.sb, bb: l.bb, ante, minutes: preset.levelMinutes, isBreak: false });
    if (every > 0 && i % every === 0 && i < ladder.length && preset.breakMinutes > 0) {
      const brk = { isBreak: true, minutes: preset.breakMinutes, afterLevel: i };
      if (FALLBACK_COLOR_UPS[i]) brk.colorUp = FALLBACK_COLOR_UPS[i];
      out.push(brk);
    }
  }
  return out;
}
