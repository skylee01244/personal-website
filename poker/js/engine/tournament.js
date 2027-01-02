// TournamentDirector: levels and pace, the simulated MTT field, refills, payouts,
// bubble / ITM / final table, busts and the end of the tournament.
//
// Pure: no timers (clock pace is driven by tick(nowMs)), no Math.random (injected rng).
// Emits JSON-serialisable TEvents:
//   { t:'levelUp', level } | { t:'break', minutes, colorUp? } | { t:'bust', id, name, place, payout }
//   | { t:'seatFill', seat, player } | { t:'bubble' } | { t:'itm' } | { t:'finalTable' }
//   | { t:'tournamentEnd', standings }
//
// Typical controller loop:
//   const td = new TournamentDirector({ preset: 'sc-day1', fieldSize: 150, pace: { mode: 'live' }, rng, heroId: 'hero' });
//   const bots = td.createBots(8);                 // optional helper: realistic opponents
//   ...seat hero + bots on a HoldemTable...
//   td.registerTablePlayers(table.seats);
//   loop:
//     const L = td.level;  table.startHand({ sb: L.sb, bb: L.bb, ante: L.ante, anteType: td.preset.anteType });
//     ...play the hand; on the engine's handEnd event:
//     remove busted seats (handEnd.busted) from the table, then
//     for (const e of td.onHandEnd(handEnd, table.seats)) {
//       if (e.t === 'seatFill') table.seatPlayer(e.seat, e.player);   // remove a busted occupant first
//       ...animate / show the rest...
//     }

import { getPreset, levelsFor, chipUnitFor, chipUnitForLevel } from '../config/structures.js';
import { FieldModel, makeBotPlayer, estimateRank, computePayouts, drawStack } from './field.js';
import { createRng } from './rng.js';

const PACE_MODES = new Set(['live', 'fast', 'clock', 'hands']);
export const FAST_HANDS_PER_LEVEL = 5;
export const REFERENCE_HANDS_PER_HOUR = 30; // live full-ring pace the field simulation is calibrated to

export class TournamentDirector {
  /**
   * @param {{ preset: string|object, seatCount?: number, fieldSize?: number, mode?: 'mtt'|'sng',
   *           pace?: { mode: 'live'|'fast'|'clock'|'hands', handsPerLevel?: number, handsPerHour?: number },
   *           rng?: object, heroId?: string|null }} opts
   */
  constructor({ preset = 'sc-day1', seatCount, fieldSize, mode, pace, rng, heroId = null } = {}) {
    this.preset = getPreset(preset);
    this.mode = mode || this.preset.mode || 'mtt';
    if (this.mode !== 'mtt' && this.mode !== 'sng') throw new Error(`TournamentDirector: bad mode ${this.mode}`);
    this.seatCount = seatCount ?? this.preset.seatsPerTable ?? 9;
    this.rng = rng || createRng();
    this._fieldRng = typeof this.rng.fork === 'function' ? this.rng.fork('field') : this.rng;
    this.heroId = heroId ?? null;

    const p = pace || {};
    const paceMode = p.mode || 'live';
    if (!PACE_MODES.has(paceMode)) throw new Error(`TournamentDirector: bad pace ${paceMode}`);
    if (paceMode === 'hands' && !(Number.isInteger(p.handsPerLevel) && p.handsPerLevel > 0)) {
      throw new Error('TournamentDirector: pace "hands" needs a positive integer handsPerLevel');
    }
    this.pace = { mode: paceMode, handsPerHour: p.handsPerHour || 30, handsPerLevel: p.handsPerLevel ?? null };

    this._levels = levelsFor(this.preset);
    this._cursor = this._levels.findIndex((l) => !l.isBreak);
    this._levelIndex = 0;
    this._handsThisLevel = 0;
    this._handsPlayed = 0;
    this._fieldSizeOpt = fieldSize;

    // clock pace
    this._levelEndsAt = null;
    this._pausedAt = null;

    // filled by registerTablePlayers
    this._registered = false;
    this._ended = false;
    this._known = new Map();      // id -> { id, name, stack, seat }
    this._finishers = [];         // { id, name, place, payout }
    this._finishedIds = new Set();
    this._usedNames = new Set();
    this._nextId = 1;
    this._bubbleEmitted = false;
    this._itmEmitted = false;
    this._finalTable = false;
    this._fieldBusts = 0;
  }

  // -------------------------------------------------------------------------
  // Level / pace
  // -------------------------------------------------------------------------

  /** Current level (never a break). */
  get level() {
    return { ...this._levels[this._cursor] };
  }

  /** 0-based number of levels advanced since the start (level.index is the ladder number). */
  get levelIndex() {
    return this._levelIndex;
  }

  /** The level after the current one (or null at the end of the ladder). */
  get nextLevel() {
    for (let i = this._cursor + 1; i < this._levels.length; i++) if (!this._levels[i].isBreak) return { ...this._levels[i] };
    return null;
  }

  /** Hands per level for hand-based paces (null for clock pace). */
  handsPerLevel(level = this._levels[this._cursor]) {
    switch (this.pace.mode) {
      case 'live': return Math.max(1, Math.round((level.minutes * this.pace.handsPerHour) / 60));
      case 'fast': return FAST_HANDS_PER_LEVEL;
      case 'hands': return this.pace.handsPerLevel;
      default: return null;
    }
  }

  handsUntilNextLevel() {
    const hpl = this.handsPerLevel();
    return hpl === null ? null : Math.max(0, hpl - this._handsThisLevel);
  }

  msUntilNextLevel(now) {
    if (this.pace.mode !== 'clock' || this._levelEndsAt === null) return null;
    const ref = this._pausedAt !== null ? this._pausedAt : now;
    return Math.max(0, this._levelEndsAt - ref);
  }

  /** Clock pace: start (first call) and advance levels by wall time. Breaks are skipped. */
  tick(nowMs) {
    if (this.pace.mode !== 'clock' || this._ended) return [];
    if (this._levelEndsAt === null) {
      this._levelEndsAt = nowMs + this._levels[this._cursor].minutes * 60000;
      return [];
    }
    if (this._pausedAt !== null) return [];
    const ev = [];
    let guard = 0;
    while (nowMs >= this._levelEndsAt && guard++ < 1000) {
      if (!this._advanceLevel(ev)) { this._levelEndsAt = Infinity; break; }
      this._levelEndsAt += this._levels[this._cursor].minutes * 60000;
    }
    return ev;
  }

  /** Clock pace: pause / resume the level clock. */
  pause(nowMs) {
    if (this._pausedAt === null) this._pausedAt = nowMs;
  }

  resume(nowMs) {
    if (this._pausedAt === null) return;
    if (this._levelEndsAt !== null && Number.isFinite(this._levelEndsAt)) this._levelEndsAt += nowMs - this._pausedAt;
    this._pausedAt = null;
  }

  _advanceLevel(ev) {
    let i = this._cursor + 1;
    const breaks = [];
    while (i < this._levels.length && this._levels[i].isBreak) { breaks.push(this._levels[i]); i++; }
    if (i >= this._levels.length) return false; // end of the ladder: stay on the last level
    for (const b of breaks) {
      const e = { t: 'break', minutes: b.minutes };
      if (b.colorUp) e.colorUp = b.colorUp;
      ev.push(e);
    }
    this._cursor = i;
    this._levelIndex += 1;
    this._handsThisLevel = 0;
    ev.push({ t: 'levelUp', level: { ...this._levels[i] } });
    return true;
  }

  /** Field hands simulated per hero-table hand (keeps the field's progress per level pace-independent). */
  _fieldSteps() {
    const lvl = this._levels[this._cursor];
    const hpl = this.handsPerLevel(lvl);
    if (hpl === null) return 1; // clock: assume the hero's table deals at the reference pace
    return (lvl.minutes * REFERENCE_HANDS_PER_HOUR) / 60 / hpl;
  }

  // -------------------------------------------------------------------------
  // Players
  // -------------------------------------------------------------------------

  _newId() {
    let id;
    do { id = `f${String(this._nextId++).padStart(4, '0')}`; } while (this._known.has(id) || this._finishedIds.has(id));
    return id;
  }

  /**
   * Realistic bot opponents for the initial table: starting stack for Day-1 presets, a
   * lognormal spread around the average bag for presets that start later (Day 2 / Final Day).
   * Call before registerTablePlayers.
   */
  createBots(count, reservedNames = []) {
    for (const name of reservedNames) this._usedNames.add(name);
    const out = [];
    const usedCuts = new Set();
    // On a regular six-handed or larger practice table, sample each group
    // once and draw the remaining names freely. Seats are shuffled separately.
    const groups = this.preset.practice && count >= 5 ? ['KR','JP','CN'] : [];
    const late = (this.preset.startLevel || 1) > 1;
    // late starts (Day 2 / Final Day) bag whole chips of the first level's smallest denomination
    const round = chipUnitForLevel(this.preset.startLevel || 1);
    for (let i = 0; i < count; i++) {
      const stack = late
        ? drawStack(this._fieldRng, this.preset.startingStack, { sigma: 0.55, minFrac: 0.2, maxFrac: 3.5, round })
        : this.preset.startingStack;
      const p = makeBotPlayer(this._fieldRng, { id: this._newId(), stack, usedNames: this._usedNames, usedCuts, practice: this.preset.practice, nameGroup: groups[i] });
      out.push(p);
    }
    return out;
  }

  /**
   * Register the hero's table at the start. Accepts table.seats (array with nulls) or a
   * list of { id, name, stack, seat? }. Returns TEvents (e.g. finalTable for tiny fields).
   */
  registerTablePlayers(players) {
    if (this._registered) throw new Error('registerTablePlayers: already registered');
    const list = [];
    (players || []).forEach((p, i) => {
      if (!p) return;
      const seat = Number.isInteger(p.seat) ? p.seat : i;
      list.push({ id: p.id, name: p.name, stack: p.stack, seat });
    });
    if (list.length < 2) throw new Error('registerTablePlayers: need at least two players');
    for (const p of list) {
      if (this._known.has(p.id)) throw new Error(`registerTablePlayers: duplicate id ${p.id}`);
      this._known.set(p.id, { ...p });
      this._usedNames.add(p.name);
    }
    const tableChips = list.reduce((a, p) => a + p.stack, 0);
    if (this.mode === 'sng') {
      this.playersLeft = list.length;
      this.totalEntries = list.length;
      this._field = new FieldModel({ players: 0, chips: 0, rng: this._fieldRng });
      this.totalChips = tableChips;
    } else {
      let fieldSize = this._fieldSizeOpt ?? this.preset.defaultFieldSize;
      if (!Number.isInteger(fieldSize) || fieldSize < list.length) fieldSize = Math.max(list.length, fieldSize | 0);
      this.playersLeft = fieldSize;
      this.totalEntries = this.preset.survivorRate ? Math.round(fieldSize / this.preset.survivorRate) : fieldSize;
      const fieldPlayers = fieldSize - list.length;
      let fieldChips = fieldSize * this.preset.startingStack - tableChips;
      if (fieldPlayers === 0) fieldChips = 0;
      else if (fieldChips < fieldPlayers * 100) fieldChips = fieldPlayers * this.preset.startingStack;
      this._field = new FieldModel({ players: fieldPlayers, chips: fieldChips, rng: this._fieldRng });
      this.totalChips = tableChips + fieldChips;
    }
    const pay = computePayouts({
      entries: this.totalEntries,
      buyIn: this.preset.entryPoints ?? this.preset.buyInKRW,
      gtd: this.preset.gtdKRW,
      rake: this.preset.rake ?? 0.15,
      paidFraction: this.preset.paidFraction ?? 0.15,
      percents: this.mode === 'sng' ? (this.preset.payoutPercents || [50, 30, 20]) : null,
    });
    this.prizePool = pay.prizePool;
    this.paidPlaces = pay.paidPlaces;
    this._payouts = pay.payouts;
    this._registered = true;

    const ev = [];
    this._milestones(ev);
    const seats = new Array(this.seatCount).fill(null);
    for (const p of list) if (p.seat >= 0 && p.seat < this.seatCount) seats[p.seat] = p;
    this._formFinalTable(ev, seats);
    return ev;
  }

  _normalizeSeats(tableSeats) {
    const seats = new Array(this.seatCount).fill(null);
    (tableSeats || []).forEach((p, i) => {
      if (!p) return;
      const seat = Number.isInteger(p.seat) ? p.seat : i;
      if (seat >= 0 && seat < this.seatCount) seats[seat] = { id: p.id, name: p.name, stack: p.stack, seat };
    });
    return seats;
  }

  _payoutFor(place) {
    const p = this._payouts[place - 1];
    return p ? p.amount : 0;
  }

  payouts() {
    return (this._payouts || []).map((p) => ({ ...p }));
  }

  // -------------------------------------------------------------------------
  // Hand end
  // -------------------------------------------------------------------------

  /**
   * Call after every hand with the engine's handEnd event and the table's seats
   * (after or before removing busted players: zero stacks count as empty).
   */
  onHandEnd(handEnd, tableSeats, rebuys = null) {
    if (!this._registered) throw new Error('onHandEnd: call registerTablePlayers first');
    if (this._ended) return [];
    const ev = [];
    this._handsPlayed += 1;
    this._handsThisLevel += 1;
    const seats = this._normalizeSeats(tableSeats);
    for (const s of seats) {
      if (!s) continue;
      const k = this._known.get(s.id);
      if (k) { k.stack = s.stack; k.seat = s.seat; } else this._known.set(s.id, { ...s });
    }

    // 1. busts at the hero's table, worst finish first
    let heroOut = false;
    for (const b of (handEnd && handEnd.busted) || []) {
      if (this._finishedIds.has(b.id)) continue;
      // A friends-table rebuy adds play chips to the same participant.
      // Keep the original standings, field size and payouts intact.
      if (rebuys?.has(b.id) && seats[b.seat]?.id === b.id && seats[b.seat].stack === this.preset.startingStack) {
        this.totalChips += this.preset.startingStack;
        continue;
      }
      this._recordFinish(b.id, b.name, ev);
      if (this.heroId !== null && b.id === this.heroId) heroOut = true;
      this._milestones(ev);
    }
    if (heroOut || this.playersLeft <= 0) {
      // The hero is out. If only one player is left the event is decided: record the
      // champion as well, so places 1..N are each assigned exactly once.
      if (this.playersLeft === 1) {
        const alive = seats.filter((s) => s && s.stack > 0 && !this._finishedIds.has(s.id));
        if (alive.length === 1) this._recordWinner(alive[0]);
      }
      this._end(ev);
      return ev;
    }

    // 2. the rest of the field plays
    if (this.mode === 'mtt' && !this._finalTable && this._field.players >= 2) {
      let maxBusts = this._field.players - 1;
      if (this.paidPlaces > 0) {
        if (this.playersLeft > this.paidPlaces + 1) maxBusts = Math.min(maxBusts, this.playersLeft - (this.paidPlaces + 1));
        else if (this.playersLeft === this.paidPlaces + 1) maxBusts = Math.min(maxBusts, 1); // hand-for-hand bubble
      }
      const busts = this._field.simulate({ bb: this.level.bb, steps: this._fieldSteps(), maxBusts });
      for (let i = 0; i < busts; i++) {
        this.playersLeft -= 1;
        this._fieldBusts += 1;
        this._milestones(ev);
      }
    }

    // 3. final table: merge the last field players into the hero's table
    this._formFinalTable(ev, seats);

    // 4. winner
    if (this.playersLeft === 1) {
      const alive = seats.filter((s) => s && s.stack > 0 && !this._finishedIds.has(s.id));
      if (alive.length === 1) {
        this._recordWinner(alive[0]);
        this._end(ev);
        return ev;
      }
    }

    // 5. refills from broken tables
    if (this.mode === 'mtt' && !this._finalTable) {
      for (let s = 0; s < this.seatCount; s++) {
        if (seats[s] && seats[s].stack > 0) continue;
        if (!(this.playersLeft > this.seatCount) || this._field.players <= 0) break;
        const player = this._takeFromField(s);
        seats[s] = { id: player.id, name: player.name, stack: player.stack, seat: s };
        ev.push({ t: 'seatFill', seat: s, player });
      }
    }

    // 6. level clock (hand-based paces)
    const hpl = this.handsPerLevel();
    if (hpl !== null && this._handsThisLevel >= hpl) this._advanceLevel(ev);
    return ev;
  }

  _takeFromField(seat) {
    const stack = this._field.drawRefillStack({ unit: chipUnitFor(this.level) });
    this._field.take(stack);
    const player = makeBotPlayer(this._fieldRng, { id: this._newId(), stack, usedNames: this._usedNames, practice: this.preset.practice });
    this._known.set(player.id, { id: player.id, name: player.name, stack, seat });
    return player;
  }

  _formFinalTable(ev, seats) {
    if (this.mode !== 'mtt' || this._finalTable || this.playersLeft > this.seatCount) return;
    this._finalTable = true;
    ev.push({ t: 'finalTable' });
    for (let s = 0; s < this.seatCount && this._field.players > 0; s++) {
      if (seats[s] && seats[s].stack > 0) continue;
      const player = this._takeFromField(s);
      seats[s] = { id: player.id, name: player.name, stack: player.stack, seat: s };
      ev.push({ t: 'seatFill', seat: s, player });
    }
  }

  _recordFinish(id, name, ev) {
    const place = this.playersLeft;
    const payout = this._payoutFor(place);
    this.playersLeft -= 1;
    this._finishers.push({ id, name, place, payout });
    this._finishedIds.add(id);
    const k = this._known.get(id);
    if (k) k.stack = 0;
    ev.push({ t: 'bust', id, name, place, payout });
  }

  _recordWinner(p) {
    this._finishers.push({ id: p.id, name: p.name, place: 1, payout: this._payoutFor(1) });
    this._finishedIds.add(p.id);
  }

  _milestones(ev) {
    // Winner-takes-all practice has no payout jump before the final hand.
    if (this.paidPlaces <= 0 || (this.preset.practice && this.mode === 'sng')) return;
    if (!this._bubbleEmitted && this.playersLeft === this.paidPlaces + 1) {
      this._bubbleEmitted = true;
      ev.push({ t: 'bubble' });
    }
    if (!this._itmEmitted && this.playersLeft <= this.paidPlaces) {
      this._itmEmitted = true;
      this._bubbleEmitted = true;
      ev.push({ t: 'itm' });
    }
  }

  _end(ev) {
    this._ended = true;
    ev.push({ t: 'tournamentEnd', standings: this.standings() });
  }

  // -------------------------------------------------------------------------
  // Reports
  // -------------------------------------------------------------------------

  get ended() {
    return this._ended;
  }

  /**
   * Known players (everyone who ever sat at the hero's table): still alive first (by stack),
   * then finishers by place. Field players who never reached the table are not listed.
   */
  standings() {
    const alive = [];
    for (const k of this._known.values()) {
      if (!this._finishedIds.has(k.id) && k.stack > 0 && k.seat !== null) {
        alive.push({ id: k.id, name: k.name, place: null, payout: null, stack: k.stack, busted: false });
      }
    }
    alive.sort((a, b) => b.stack - a.stack);
    const done = this._finishers
      .slice()
      .sort((a, b) => a.place - b.place)
      .map((f) => ({ id: f.id, name: f.name, place: f.place, payout: f.payout, stack: f.place === 1 ? this.totalChips : 0, busted: f.place !== 1 }));
    return [...alive, ...done];
  }

  /** Everything the HUD needs. */
  summary() {
    const hero = this.heroId !== null ? this._known.get(this.heroId) : null;
    const heroFinish = this.heroId !== null ? this._finishers.find((f) => f.id === this.heroId) : null;
    let heroRank = null;
    if (hero && !heroFinish && hero.stack > 0) {
      const others = [];
      for (const k of this._known.values()) {
        if (k.id !== this.heroId && !this._finishedIds.has(k.id) && k.seat !== null && k.stack > 0) others.push(k.stack);
      }
      heroRank = Math.min(this.playersLeft, Math.max(1, estimateRank(hero.stack, {
        otherStacks: others, fieldPlayers: this._field.players, fieldAvg: this._field.avgStack,
      })));
    }
    const lvl = this.level;
    return {
      playersLeft: this.playersLeft,
      totalEntries: this.totalEntries,
      avgStack: this.playersLeft > 0 ? Math.round(this.totalChips / this.playersLeft) : 0,
      totalChips: this.totalChips,
      paidPlaces: this.paidPlaces,
      practice: !!this.preset.practice,
      prizePool: this.prizePool,
      isBubble: !(this.preset.practice && this.mode === 'sng') && this.paidPlaces > 0 && this.playersLeft === this.paidPlaces + 1,
      isITM: this.paidPlaces > 0 && this.playersLeft <= this.paidPlaces,
      isFinalTable: this._finalTable,
      level: lvl,
      levelIndex: this._levelIndex,
      nextLevel: this.nextLevel,
      handsPerLevel: this.handsPerLevel(),
      handsThisLevel: this._handsThisLevel,
      handsUntilNextLevel: this.handsUntilNextLevel(),
      handsPlayed: this._handsPlayed,
      pace: this.pace.mode,
      mode: this.mode,
      fieldPlayers: this._field ? this._field.players : 0,
      heroId: this.heroId,
      heroStack: hero ? hero.stack : null,
      heroRank,
      heroPlace: heroFinish ? heroFinish.place : null,
      heroPayout: heroFinish ? heroFinish.payout : null,
      ended: this._ended,
    };
  }

  /** The `tournament` object the controller adds to BotView. */
  botInfo() {
    const s = this.summary();
    return {
      playersLeft: s.playersLeft, totalEntries: s.totalEntries, paidPlaces: s.paidPlaces, avgStack: s.avgStack,
      levelIndex: s.levelIndex, payouts: this.payouts(), isBubble: s.isBubble, isFinalTable: s.isFinalTable,
    };
  }

  // -------------------------------------------------------------------------
  // Serialisation (change 0011, QA-05: resume a single-player tournament after a reload). Additive.
  // -------------------------------------------------------------------------

  /**
   * JSON-serialisable state: preset id, mode, pace, the level ladder as played (copied, so a later change
   * to structures.js cannot shift a saved game), the level cursor and hand counters, every known player,
   * the finishers, the milestones, the payouts, the simulated field (players + chips) and both RNG states
   * (the director's and the field's). Clock pace: the time left in the current level (the clock does not
   * run while the game is closed).
   * @param {{ now?: number }} [opts]  wall-clock ms, for the clock pace
   */
  toJSON({ now = 0 } = {}) {
    let clock = null;
    if (this.pace.mode === 'clock') {
      const started = this._levelEndsAt !== null;
      const ms = started ? this.msUntilNextLevel(now) : null;
      clock = { started, ladderEnded: this._levelEndsAt === Infinity, msLeft: Number.isFinite(ms) ? ms : null };
    }
    return {
      v: 1,
      preset: this.preset.id,
      mode: this.mode,
      seatCount: this.seatCount,
      heroId: this.heroId,
      pace: { ...this.pace },
      levels: this._levels.map((l) => ({ ...l })),
      cursor: this._cursor,
      levelIndex: this._levelIndex,
      handsThisLevel: this._handsThisLevel,
      handsPlayed: this._handsPlayed,
      fieldSizeOpt: this._fieldSizeOpt ?? null,
      clock,
      registered: this._registered,
      ended: this._ended,
      known: [...this._known.values()].map((k) => ({ ...k })),
      finishers: this._finishers.map((f) => ({ ...f })),
      finishedIds: [...this._finishedIds],
      usedNames: [...this._usedNames],
      nextId: this._nextId,
      bubbleEmitted: this._bubbleEmitted,
      itmEmitted: this._itmEmitted,
      finalTable: this._finalTable,
      fieldBusts: this._fieldBusts,
      playersLeft: this.playersLeft ?? null,
      totalEntries: this.totalEntries ?? null,
      totalChips: this.totalChips ?? null,
      prizePool: this.prizePool ?? null,
      paidPlaces: this.paidPlaces ?? null,
      payouts: (this._payouts || []).map((p) => ({ ...p })),
      field: this._field ? { players: this._field.players, chips: this._field.chips } : null,
      rng: tdRngState(this.rng),
      fieldRng: this._fieldRng === this.rng ? 'same' : tdRngState(this._fieldRng),
    };
  }

  /**
   * Rebuild a director from toJSON() data: the same level, counters, field, standings and RNG streams.
   * @param {object} data  toJSON() output
   * @param {{ now?: number, makeRng?: (saved: { seed, state }) => object }} [opts]
   *   now: wall-clock ms (clock pace: the saved time left starts counting now);
   *   makeRng: rebuilds a saved RNG (default: createRng(seed) + setState(state))
   */
  static fromJSON(data, { now = 0, makeRng = tdRngRestore } = {}) {
    if (!data || data.v !== 1) throw new Error('TournamentDirector.fromJSON: unsupported data');
    const rng = makeRng(data.rng);
    const td = new TournamentDirector({
      preset: data.preset, seatCount: data.seatCount, mode: data.mode, heroId: data.heroId ?? null,
      fieldSize: data.fieldSizeOpt ?? undefined,
      pace: { mode: data.pace.mode, handsPerLevel: data.pace.handsPerLevel ?? undefined, handsPerHour: data.pace.handsPerHour },
      rng,
    });
    // the constructor forked the field stream: put both streams back where they were
    if (data.rng && Array.isArray(data.rng.state)) td.rng.setState(data.rng.state);
    td._fieldRng = data.fieldRng === 'same' ? td.rng : makeRng(data.fieldRng);
    if (!Array.isArray(data.levels) || !data.levels.length) throw new Error('TournamentDirector.fromJSON: no levels');
    td._levels = data.levels.map((l) => ({ ...l }));
    if (!(data.cursor >= 0 && data.cursor < td._levels.length) || td._levels[data.cursor].isBreak) throw new Error('TournamentDirector.fromJSON: bad level cursor');
    td._cursor = data.cursor;
    td._levelIndex = data.levelIndex | 0;
    td._handsThisLevel = data.handsThisLevel | 0;
    td._handsPlayed = data.handsPlayed | 0;
    td._registered = !!data.registered;
    td._ended = !!data.ended;
    td._known = new Map((data.known || []).map((k) => [k.id, { ...k }]));
    td._finishers = (data.finishers || []).map((f) => ({ ...f }));
    td._finishedIds = new Set(data.finishedIds || []);
    td._usedNames = new Set(data.usedNames || []);
    td._nextId = Number.isInteger(data.nextId) ? data.nextId : 1;
    td._bubbleEmitted = !!data.bubbleEmitted;
    td._itmEmitted = !!data.itmEmitted;
    td._finalTable = !!data.finalTable;
    td._fieldBusts = data.fieldBusts | 0;
    if (td._registered) {
      td.playersLeft = data.playersLeft;
      td.totalEntries = data.totalEntries;
      td.totalChips = data.totalChips;
      td.prizePool = data.prizePool;
      td.paidPlaces = data.paidPlaces;
      td._payouts = (data.payouts || []).map((p) => ({ ...p }));
      const f = data.field || { players: 0, chips: 0 };
      td._field = new FieldModel({ players: f.players, chips: f.chips, rng: td._fieldRng });
    }
    if (data.clock && td.pace.mode === 'clock') {
      td._pausedAt = null;
      if (!data.clock.started) td._levelEndsAt = null;
      else if (data.clock.ladderEnded) td._levelEndsAt = Infinity;
      else td._levelEndsAt = now + Math.max(0, Number(data.clock.msLeft) || 0);
    }
    return td;
  }
}

/** { seed, state } of an engine RNG (createRng: getState/setState), or null. Used by toJSON. */
function tdRngState(rng) {
  return rng && typeof rng.getState === 'function' ? { seed: rng.seed, state: rng.getState() } : null;
}

/** The RNG saved by tdRngState (same seed, same position in the stream). */
function tdRngRestore(s) {
  if (!s || s.seed === undefined || s.seed === null) return createRng();
  const r = createRng(s.seed);
  if (Array.isArray(s.state)) r.setState(s.state);
  return r;
}
