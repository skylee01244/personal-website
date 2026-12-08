// GameController: owns the engine (HoldemTable + TournamentDirector) and runs a whole tournament.
// docs/ARCHITECTURE.md (INTEGRATION) and change/0006-integration.md describe the flow in detail.
//
//   GameController  DOM-independent. Renderer, UI, clock and tab visibility are injected, so a Node test
//                   can run complete tournaments with stub objects. Seat DRIVERS decide (HumanSeat, BotSeat,
//                   RemoteSeat) and OBSERVERS present (LocalView = renderer + UI; RemoteObserver = network).
//   startGame()     The browser entry point used by js/main.js: builds the TableRenderer and the controller,
//                   shows results, "Play again", the error overlay, and tears everything down on leave.
import { HoldemTable, redactEvent } from '../engine/table.js';
import { TournamentDirector } from '../engine/tournament.js';
import { createRng } from '../engine/rng.js';
import { formatHandHistory } from '../engine/history.js';
import { evaluate } from '../engine/evaluator.js';
import { sanitizeAction, safeFallback } from './actions.js';
import { HumanSeat, BotSeat } from './seats.js';
import { LocalView, speedOf } from './local-view.js';
import * as fallbackBots from './fallback-bot.js';

export { sanitizeAction, legalizeAction, safeFallback } from './actions.js';
export { HumanSeat, BotSeat, RemoteSeat, RemoteObserver } from './seats.js';
export { LocalView } from './local-view.js';

/** Optional live shot clock (settings.shotClock): 30 s per decision plus a 60 s time bank per player. */
export const SHOT_CLOCK_MS = 30000;
export const TIME_BANK_MS = 60000;

/** Pause between hands at 1x (ms): longer after a showdown so the result can be read. */
export const HAND_PAUSE_MS = { normal: 900, showdown: 1600, instant: 60 };

/** Give up (results with status 'error') after this many errors in a row. */
const MAX_ERRORS = 5;

class Aborted extends Error {
  constructor() { super('game destroyed'); this.name = 'Aborted'; }
}

/**
 * Load the bot AI: js/bots/index.js (change 0005) when it exists and works, otherwise the
 * always-legal fallback bot in js/app/fallback-bot.js. Resolves { createBot, adviseHero, source }.
 */
export async function loadBotModule(importer = () => import('../bots/index.js')) {
  try {
    const mod = await importer();
    if (mod && typeof mod.createBot === 'function') {
      return {
        createBot: mod.createBot,
        adviseHero: typeof mod.adviseHero === 'function' ? mod.adviseHero : fallbackBots.adviseHero,
        PROFILES: mod.PROFILES || fallbackBots.PROFILES,
        source: 'bots',
      };
    }
    console.info('[poker] js/bots/index.js has no createBot(); using the fallback bot');
  } catch (err) {
    console.info('[poker] js/bots is not available yet; using the fallback bot.', (err && err.message) || err);
  }
  return { createBot: fallbackBots.createBot, adviseHero: fallbackBots.adviseHero, PROFILES: fallbackBots.PROFILES, source: 'fallback' };
}

function pickWeighted(rng, weights) {
  const entries = Object.entries(weights || {}).filter(([, w]) => Number(w) > 0);
  const total = entries.reduce((a, [, w]) => a + Number(w), 0);
  if (!total) return null;
  let x = rng.next() * total;
  for (const [k, w] of entries) { x -= Number(w); if (x < 0) return k; }
  return entries[entries.length - 1][0];
}

function tdOptions(config) {
  if (config.td) return { ...config.td };
  return {
    preset: config.presetId || (config.preset && config.preset.id) || 'sc-day1',
    seatCount: config.seatCount, fieldSize: config.fieldSize, mode: config.format, pace: config.pace,
  };
}

export class GameController {
  /**
   * @param {object} o
   * @param {object} [o.renderer]   TableRenderer (or stub) for the local hero's view; null = headless
   * @param {object} [o.ui]         createUI() facade (or stub); null = headless
   * @param {'single'|'host'} [o.mode]
   * @param {object} o.config       the lobby config (change/0004-ui-shell.md, "Config objects")
   * @param {object} [o.transport]  NET transport (kept for drivers/observers; the core never uses it)
   * @param {Array}  [o.players]    humans: [{ id, name, kind:'human'|'remote', seat?, driver?, observer?, local? }].
   *                                Default (single): one local hero with a LocalView + HumanSeat.
   * @param {Array}  [o.observers]  extra observers ({ seat|null, deliver(event, meta) }), e.g. spectators
   * @param {object} [o.bots]       { createBot, adviseHero } (default: loadBotModule())
   * @param {number|string} [o.seed] RNG seed (default config.seed, else crypto)
   * @param {object} [o.clock]      { now(): ms, sleep?(ms): Promise } (tests: sleep resolves at once)
   * @param {object} [o.visibility] { hidden(): boolean, onChange(cb): unsubscribe }
   * @param {object} [o.alerts]     { heroTurn(), heroTurnEnd() } (e.g. tab-title flash)
   * @param {object} [o.hooks]      { onError(err, { canRestartHand }) -> 'restart'|'continue'|'lobby' }
   * @param {string|null} [o.heroId] TournamentDirector heroId (default 'hero'; null = play until a winner)
   * @param {{ ms?: number, bankMs?: number, always?: boolean }} [o.shotClock] shot-clock lengths when
   *        settings.shotClock is on; always: true (host mode, NET) puts every human seat on the clock
   *        regardless of the setting, and announces each deadline to all observers ({t:'clock'} status event)
   */
  constructor({
    renderer = null, ui = null, mode = 'single', config = {}, transport = null, players = null, observers = [],
    bots = null, seed, clock = null, visibility = null, alerts = null, hooks = {}, heroId = 'hero', shotClock = null,
  } = {}) {
    this.renderer = renderer;
    this.ui = ui;
    this.mode = mode;
    this.config = config || {};
    this.transport = transport;
    this.heroId = heroId;
    this.seed = seed !== undefined ? seed : this.config.seed;
    this.clock = { now: () => Date.now(), ...(clock || {}) };
    this.visibility = visibility;
    this.alerts = alerts;
    this.hooks = hooks || {};
    this.shot = { ms: SHOT_CLOCK_MS, bankMs: TIME_BANK_MS, always: false, ...(shotClock || {}) };
    this._botsOpt = bots;
    this._playersOpt = players;
    this.observers = [...(observers || [])];
    this.drivers = [];
    this.localViews = [];
    this.table = null;
    this.td = null;
    this.heroSeat = null;
    this.heroPlayerId = null;

    this.handNo = 0;
    this.stats = { biggestPot: 0, peakStack: 0, bestScore: -1, bestHand: null, potsWon: 0 };
    this._finishes = new Map(); // id -> { place, payout }
    this._bank = new Map();     // seat id -> time bank ms (shot clock)
    this._timers = new Set();
    this._waiters = new Set();
    this._offs = [];
    this._destroyed = false;
    this._paused = false;
    this._started = false;
    this._errors = 0;
    this._phase = 'idle';
    this._handStart = null;
    this._lastHandShowdown = false;
    this._inBatch = false;      // delivering events whose effects the engine already has (no snapshots now)
    this._resyncs = new Map();  // observer -> [resolve] waiting for a snapshot at the next safe point
    this.startedAt = 0;
  }

  // =============================================================================================
  // Public API
  // =============================================================================================

  /** Run the tournament. Resolves with the result when it ends (or { status:'destroyed' }). */
  start() {
    if (!this._started) {
      this._started = true;
      this._done = this._main();
    }
    return this._done;
  }

  /** Stop dealing / deciding until resume() (the hero's pending prompt stays open). */
  pause() {
    if (this._paused) return;
    this._paused = true;
    if (this.td && this.td.pace.mode === 'clock') this.td.pause(this.clock.now());
  }

  resume() {
    if (!this._paused) return;
    this._paused = false;
    if (this.td && this.td.pace.mode === 'clock' && !this._hidden()) this.td.resume(this.clock.now());
    this._release();
  }

  get paused() { return this._paused; }
  get destroyed() { return this._destroyed; }

  /**
   * Add an observer ({ seat, deliver }). If the game is running it receives a snapshot (and the HUD status)
   * at the next safe point (see requestSnapshot), so the snapshot never runs ahead of the events it gets.
   * Pass { snapshot: false } to request it yourself (requestSnapshot returns a promise).
   */
  addObserver(obs, { snapshot = true } = {}) {
    this.observers.push(obs);
    if (this.table && snapshot) this.requestSnapshot(obs);
    return () => this.removeObserver(obs);
  }

  /**
   * NET (reconnect, late spectator): send `obs` a fresh snapshot + status. The engine state can be ahead of
   * what observers have been shown while a batch of events is being delivered, so the snapshot is taken only
   * at a SAFE POINT: at once when no batch is in flight (waiting for a decision, between hands), otherwise
   * right after the batch. Resolves when the snapshot has been delivered.
   */
  requestSnapshot(obs) {
    if (!this.table || this._destroyed) return Promise.resolve();
    if (!this._inBatch) return this._resyncTo(obs);
    return new Promise((resolve) => {
      if (!this._resyncs.has(obs)) this._resyncs.set(obs, []);
      this._resyncs.get(obs).push(resolve);
    });
  }

  removeObserver(obs) {
    this.observers = this.observers.filter((o) => o !== obs);
  }

  /** Replace the driver of a seat (NET: a remote player reconnects, or a bot takes over a seat). */
  setSeatDriver(seat, driver) {
    if (driver) driver.seat = seat;
    this.drivers[seat] = driver;
  }

  /** Stop everything: no timers, listeners or pending prompts are left behind. Idempotent. */
  destroy() {
    if (this._destroyed) return;
    this._destroyed = true;
    for (const d of this.drivers) { try { d && d.cancel && d.cancel(); } catch { /* ignore */ } }
    for (const v of this.localViews) { try { v.destroy(); } catch { /* ignore */ } }
    for (const off of this._offs.splice(0)) { try { off(); } catch { /* ignore */ } }
    for (const id of this._timers) clearTimeout(id);
    this._timers.clear();
    for (const list of this._resyncs.values()) for (const r of list) r();
    this._resyncs.clear();
    this._release();
  }

  // =============================================================================================
  // Setup
  // =============================================================================================

  async _setup() {
    const cfg = this.config;
    this.bots = this._botsOpt || await loadBotModule();
    this._check();

    this.rng = createRng(this.seed === undefined || this.seed === null ? undefined : this.seed);
    this.seed = this.rng.seed;
    const rTable = this.rng.fork('table');
    const rTd = this.rng.fork('td');
    this._rBots = this.rng.fork('bots');
    this._rSeats = this.rng.fork('seats');
    this._rTable = rTable;

    this.td = new TournamentDirector({ ...tdOptions(cfg), rng: rTd, heroId: this.heroId });
    const td = this.td;
    const seatCount = cfg.seatCount || td.seatCount || 9;
    this.seatCount = seatCount;
    this.table = new HoldemTable({ seatCount, rng: rTable });
    this.drivers = new Array(seatCount).fill(null);
    this.difficulty = (cfg.bots && cfg.bots.difficulty) || 'normal';
    this.title = (td.preset && (td.preset.event || td.preset.name)) || 'Tournament';

    // ---- humans (random seats, as at a real tournament draw)
    const humans = this._humanSpecs();
    const seats = this._rSeats.shuffle([...Array(seatCount).keys()]);
    const taken = new Set();
    const stack = td.preset.startingStack;
    for (const hsp of humans) {
      let seat = Number.isInteger(hsp.seat) && hsp.seat >= 0 && hsp.seat < seatCount && !taken.has(hsp.seat) ? hsp.seat : null;
      if (seat == null) seat = seats.find((s) => !taken.has(s));
      taken.add(seat);
      this.table.seatPlayer(seat, { id: hsp.id, name: hsp.name, stack: hsp.stack || stack, kind: hsp.kind || 'human' });
      // a remote player without a driver (NET not wired yet) checks/folds instead of prompting locally
      const driver = hsp.driver || (hsp.kind === 'remote'
        ? { kind: 'remote', id: hsp.id, seat: null, getAction: async (v, legal) => safeFallback(legal) }
        : this._localHuman(hsp));
      this.setSeatDriver(seat, driver);
      if (hsp.observer) { hsp.observer.seat = seat; this.observers.push(hsp.observer); }
      if (hsp.id === this.heroId || this.heroSeat == null) { this.heroSeat = seat; this.heroPlayerId = hsp.id; }
    }

    // ---- bots
    const maxPlayers = Math.min(seatCount, td.mode === 'sng' ? (tdOptions(cfg).fieldSize || seatCount) : seatCount);
    let botCount = this.mode === 'host' && Number.isInteger(cfg.botCount) ? cfg.botCount : maxPlayers - humans.length;
    botCount = Math.max(Math.max(0, 2 - humans.length), Math.min(seatCount - humans.length, botCount));
    const botPlayers = td.createBots(botCount);
    for (const p of botPlayers) {
      const seat = seats.find((s) => !taken.has(s));
      taken.add(seat);
      p.profile = this._pickProfile() || p.profile;
      this.table.seatPlayer(seat, p);
      this.setSeatDriver(seat, this._makeBot(p));
    }

    // ---- tournament registration (tiny fields may form the final table right away)
    const startEvents = td.registerTablePlayers(this.table.seats);
    const later = [];
    for (const e of startEvents) {
      if (e.t === 'seatFill') this._seatFill(e);
      else later.push(e);
    }
    if (td.pace.mode === 'clock') td.tick(this.clock.now()); // starts the level clock

    // ---- presentation
    this._watchSettings();
    this._watchVisibility();
    this._inBatch = true;
    for (const o of this.observers) await this._snapshotTo(o, true);
    await this._status();
    for (const e of later) await this._tournamentEvent(e, later);
    await this._endBatch();
    this._check();
  }

  _humanSpecs() {
    const cfg = this.config;
    if (Array.isArray(this._playersOpt) && this._playersOpt.length) {
      return this._playersOpt.map((p, i) => ({ kind: 'human', ...p, id: p.id ?? (i === 0 ? this.heroId : `p${i}`), name: p.name || `Player ${i + 1}` }));
    }
    const name = String(cfg.playerName || (cfg.settings && cfg.settings.playerName) || 'Hero').trim().slice(0, 16) || 'Hero';
    return [{ id: this.heroId ?? 'hero', name, kind: 'human', local: true }];
  }

  _localHuman(spec) {
    if (!this.ui) return { kind: 'human', seat: null, getAction: async (v, legal) => safeFallback(legal) };
    const view = new LocalView({ ui: this.ui, renderer: this.renderer, advise: (v) => this.bots.adviseHero(v), alerts: this.alerts });
    this.localViews.push(view);
    this.observers.push(view);
    return new HumanSeat({ view, id: spec.id }); // setSeatDriver() sets driver.seat, which sets view.seat
  }

  _pickProfile() {
    const w = this.config.bots && this.config.bots.weights;
    return w ? pickWeighted(this._rBots, w) : null;
  }

  _makeBot(p) {
    let bot;
    try {
      bot = this.bots.createBot(p.profile || 'tag', this._rBots.fork(`bot:${p.id}`), { difficulty: this.difficulty });
    } catch (err) {
      console.warn('[poker] createBot failed; using the fallback bot', err);
      bot = fallbackBots.createBot(p.profile || 'tag', this._rBots.fork(`fb:${p.id}`), { difficulty: this.difficulty });
    }
    return new BotSeat({ bot, id: p.id });
  }

  _seatFill(e) {
    const p = { ...e.player };
    p.profile = this._pickProfile() || p.profile;
    if (this.table.seats[e.seat]) this.table.removePlayer(e.seat);
    this.table.seatPlayer(e.seat, p);
    this.setSeatDriver(e.seat, this._makeBot(p));
    return p;
  }

  _gameInfo() {
    const td = this.td;
    const cfg = this.config;
    return {
      preset: td.preset, payouts: td.payouts(), prizePool: td.prizePool, paidPlaces: td.paidPlaces,
      entries: td.totalEntries, levelIndex: td.level.index, seatCount: this.seatCount,
      format: td.mode, pace: cfg.pace || { ...td.pace },
    };
  }

  async _snapshotTo(o, withInfo) {
    const snapshot = this.table.getState(o.seat ?? null);
    const ev = { t: 'snapshot', snapshot, info: withInfo ? this._gameInfo() : null };
    try { await o.deliver(ev, { kind: 'status', handNo: this.handNo }); } catch (err) { console.error('[poker] observer failed on snapshot', err); }
  }

  _watchSettings() {
    if (!this.ui || typeof this.ui.on !== 'function') return;
    const off = this.ui.on('settings', (s, changed) => {
      for (const v of this.localViews) v.applySettings(s, changed || []);
    });
    if (typeof off === 'function') this._offs.push(off);
  }

  _watchVisibility() {
    const vis = this.visibility;
    if (!vis || typeof vis.onChange !== 'function') return;
    const off = vis.onChange(() => {
      if (!this.td || this.td.pace.mode !== 'clock') { this._release(); return; }
      const now = this.clock.now();
      if (this._hidden()) this.td.pause(now);
      else if (!this._paused) this.td.resume(now);
      this._release();
    });
    if (typeof off === 'function') this._offs.push(off);
  }

  // =============================================================================================
  // Main loop
  // =============================================================================================

  async _main() {
    this.startedAt = this.clock.now();
    try {
      await this._setup();
      while (!this.td.ended) {
        await this._gate(true);
        await this._clockTick();
        if (this.td.ended) break;
        if (!this._canDeal()) {
          console.warn('[poker] fewer than two players with chips but the tournament has not ended; stopping');
          break;
        }
        try {
          await this._playHand();
          this._errors = 0;
        } catch (err) {
          if (err instanceof Aborted || this._destroyed) throw err;
          await this._handleError(err);
        }
        if (this.td.ended) break;
        await this._pauseBetweenHands();
      }
      return this._result('finished');
    } catch (err) {
      if (err instanceof Aborted || this._destroyed) return this._result('destroyed');
      console.error('[poker] the game stopped after an error', err);
      return this._result('error', err);
    } finally {
      for (const off of this._offs.splice(0)) { try { off(); } catch { /* ignore */ } }
    }
  }

  _canDeal() {
    return this.table.seats.filter((p) => p && p.stack > 0).length >= 2;
  }

  async _playHand() {
    const td = this.td;
    const L = td.level;
    this._phase = 'hand';
    this._handStart = { seats: this.table.seats, button: null };
    this.handNo += 1;
    this._lastHandShowdown = false;
    this._potThisHand = 0;
    let events = this.table.startHand({ sb: L.sb, bb: L.bb, ante: L.ante, anteType: td.preset.anteType || 'bb' });
    if (events[0] && events[0].t === 'handStart') this._handStart.button = events[0].button;
    let handEnd = null;
    for (;;) {
      this._batchStart = this.clock.now(); // a bot's think time overlaps the animations of this batch
      this._inBatch = true;
      for (const e of events) {
        this._observeStats(e);
        await this._deliver(e, { kind: 'engine', handNo: this.handNo });
        if (e.t === 'handEnd') handEnd = e;
      }
      if (handEnd) break;
      await this._endBatch();
      const turn = events[events.length - 1];
      if (!turn || turn.t !== 'turn') throw new Error(`engine returned neither a turn nor handEnd (last event ${turn && turn.t})`);
      const action = await this._decide(turn.seat, turn.legal);
      events = this._apply(turn.seat, action, turn.legal);
    }
    this._phase = 'after';
    await this._afterHand(handEnd);
    await this._endBatch();
    this._phase = 'idle';
  }

  /** A batch of events has been delivered: the engine state is what observers have seen (a safe point). */
  async _endBatch() {
    this._inBatch = false;
    if (!this._resyncs.size) return;
    const list = [...this._resyncs.entries()];
    this._resyncs.clear();
    for (const [obs, waiters] of list) {
      if (this.observers.includes(obs)) await this._resyncTo(obs);
      for (const r of waiters) r();
    }
  }

  /** Snapshot (with the game info) + the current HUD status, for one observer only. */
  async _resyncTo(obs) {
    if (!this.table || !this.td) return;
    await this._snapshotTo(obs, true);
    const td = this.td;
    const summary = td.summary();
    const progress = td.pace.mode === 'clock'
      ? { msToNext: td.msUntilNextLevel(this.clock.now()) ?? undefined }
      : { handsToNext: summary.handsUntilNextLevel };
    try { await obs.deliver({ t: 'status', summary, progress }, { kind: 'status', handNo: this.handNo }); } catch (err) { console.error('[poker] observer failed on status', err); }
  }

  /**
   * Observers that pace the game (network clients, NET) may expose settle(): it resolves when that viewer has
   * caught up with the events sent so far (capped by the observer itself). Awaited before every decision and
   * before the next hand, so remote screens stay in step with the host's.
   */
  async _settle() {
    const jobs = [];
    for (const o of this.observers) {
      if (typeof o.settle !== 'function') continue;
      try { jobs.push(Promise.resolve(o.settle()).catch(() => {})); } catch { /* ignore */ }
    }
    if (jobs.length) await Promise.all(jobs);
    this._check();
  }

  async _decide(seat, legal) {
    const driver = this.drivers[seat];
    const isBot = !driver || driver.kind === 'bot';
    await this._gate(isBot); // bots wait while the tab is hidden or the game is paused
    await this._settle();    // NET: remote screens catch up before anyone acts (no-op without such observers)
    const view = this.table.getBotView(seat);
    view.tournament = this.td.botInfo();
    const rec = this.table.seats[seat];
    const who = rec ? `${rec.name} (seat ${seat + 1})` : `seat ${seat + 1}`;
    if (!driver) return sanitizeAction(safeFallback(legal), legal, { who });

    const s = this._settings();
    const ctx = {
      handNo: this.handNo, thinkScale: this._thinkScale(), sleep: (ms) => this._sleep(ms),
      elapsedMs: Math.max(0, this.clock.now() - (this._batchStart || this.clock.now())), // time spent showing the events before this turn
    };
    const started = this.clock.now();
    let bank = 0;
    if (!isBot && (s.shotClock || this.shot.always)) {
      bank = this._bank.has(rec.id) ? this._bank.get(rec.id) : this.shot.bankMs;
      ctx.totalMs = this.shot.ms + bank;
      ctx.deadline = started + ctx.totalMs;
      // Everyone sees the acting player's timer ring (LocalView -> renderer.setTurn; NET -> 'clock').
      if (this.shot.always) await this._deliver({ t: 'clock', seat, deadline: ctx.deadline, totalMs: ctx.totalMs }, { kind: 'status', handNo: this.handNo });
    }

    let action;
    const ask = Promise.resolve().then(() => driver.getAction(view, legal, ctx)).catch((err) => {
      console.warn(`[poker] ${who}: getAction failed; checking/folding`, err);
      return safeFallback(legal);
    });
    if (Number.isFinite(ctx.deadline)) {
      const timeout = this._delay(ctx.deadline - started);
      const TIMEOUT = {};
      const r = await Promise.race([ask, timeout.promise.then(() => TIMEOUT)]);
      timeout.cancel();
      if (r === TIMEOUT) {
        try { driver.cancel && driver.cancel(); } catch { /* ignore */ }
        action = safeFallback(legal);
        console.info(`[poker] ${who} ran out of time: ${action.type}`);
      } else action = r;
      const used = this.clock.now() - started;
      if (used > this.shot.ms) this._bank.set(rec.id, Math.max(0, bank - (used - this.shot.ms)));
    } else {
      action = await ask;
    }
    this._check();
    if (action == null) action = safeFallback(legal);
    return sanitizeAction(action, legal, { who });
  }

  _apply(seat, action, legal) {
    try {
      return this.table.applyAction(seat, action);
    } catch (err) {
      console.warn(`[poker] engine rejected ${JSON.stringify(action)} for seat ${seat}: ${err.message}. Checking/folding instead.`);
      return this.table.applyAction(seat, safeFallback(legal));
    }
  }

  _observeStats(e) {
    if (e.t === 'reveal') this._lastHandShowdown = true;
    if (e.t === 'award') {
      this._potThisHand += e.amount;
      if (this._heroSeated() && e.winners.some((w) => w.seat === this.heroSeat)) {
        const won = e.winners.filter((w) => w.seat === this.heroSeat).reduce((a, w) => a + w.amount, 0);
        this._heroWonThisHand = (this._heroWonThisHand || 0) + won;
      }
    }
    if (e.t === 'handStart') this._heroWonThisHand = 0;
  }

  async _afterHand(handEnd) {
    const table = this.table;
    // ---- statistics for the results screen
    const hero = this.heroSeat != null ? table.seats[this.heroSeat] : null;
    if (this._heroWonThisHand > 0) {
      this.stats.potsWon += 1;
      this.stats.biggestPot = Math.max(this.stats.biggestPot, this._potThisHand);
    }
    if (hero && hero.id === this._heroIdAtSeat()) this.stats.peakStack = Math.max(this.stats.peakStack, hero.stack);
    const hh = table.handHistory();
    this._bestHand(hh);

    // ---- hand history for every observer (formatted for its own seat)
    if (hh) {
      hh.handNo = this.handNo;
      const L = hh.level || {};
      const meta = `Lv ${this.td.level.index} · ${num(L.sb)}/${num(L.bb)}${L.ante ? ` (${num(L.ante)})` : ''}`;
      await this._deliverEach((o) => ({
        t: 'handHistory', handNo: this.handNo, title: `Hand #${this.handNo}`, meta,
        text: formatHandHistory(hh, { viewerSeat: o.seat ?? null, title: this.title }),
        heroName: o.seat != null && table.seats[o.seat] ? table.seats[o.seat].name : null,
      }), { kind: 'status', handNo: this.handNo });
    }

    // ---- tournament director: busts, field, refills, levels
    const tevents = this.td.onHandEnd(handEnd, table.seats);
    for (const e of tevents) await this._tournamentEvent(e, tevents);
    await this._status();
  }

  _heroSeated() {
    const p = this.heroSeat != null && this.table ? this.table.seats[this.heroSeat] : null;
    return !!p && p.id === this._heroIdAtSeat();
  }

  /** The local hero's player id (the first human, or the one whose id is heroId). */
  _heroIdAtSeat() {
    return this.heroPlayerId ?? this.heroId;
  }

  _bestHand(hh) {
    if (!hh || !this._heroSeated()) return;
    const cards = hh.holeCards && hh.holeCards[this.heroSeat];
    if (!cards || !hh.board || hh.board.length < 3) return;
    const folded = hh.events.some((e) => e.t === 'act' && e.seat === this.heroSeat && e.action === 'fold');
    if (folded) return;
    try {
      const r = evaluate(cards.concat(hh.board));
      if (r.score > this.stats.bestScore) { this.stats.bestScore = r.score; this.stats.bestHand = r.description; }
    } catch { /* ignore */ }
  }

  /** Process one TEvent: update the table, then present it to every observer. */
  async _tournamentEvent(e, list = []) {
    this._check();
    const td = this.td;
    const meta = { kind: 'tournament', handNo: this.handNo, opts: {} };
    switch (e.t) {
      case 'bust': {
        const seat = this.table.seats.findIndex((p) => p && p.id === e.id);
        if (seat >= 0 && !this.table.handInProgress) {
          this.table.removePlayer(seat);
          this.drivers[seat] = null;
        }
        this._finishes.set(e.id, { place: e.place, payout: e.payout });
        await this._deliver(seat >= 0 ? { ...e, seat } : { ...e }, meta);
        // The busted player's viewers become spectators: a bot moved into that seat later (seatFill) must
        // never have its hole cards shown to them (host mode keeps playing after a human busts).
        if (seat >= 0 && !this.table.seats[seat]) for (const o of this.observers) if (o.seat === seat) o.seat = null;
        break;
      }
      case 'seatFill': {
        const p = this._seatFill(e);
        await this._deliver({ ...e, player: { ...p } }, meta);
        break;
      }
      case 'break': {
        const after = list.slice(list.indexOf(e) + 1).find((x) => x.t === 'levelUp');
        meta.opts.nextLevel = after ? after.level : td.level;
        const clock = td.pace.mode === 'clock';
        if (clock) td.pause(this.clock.now()); // the break does not eat the next level
        try { await this._deliver(e, meta); } finally { if (clock && !this._paused && !this._hidden()) td.resume(this.clock.now()); }
        break;
      }
      case 'levelUp':
        meta.opts.nextLevel = td.nextLevel;
        await this._deliver(e, meta);
        break;
      case 'tournamentEnd':
        this.standings = e.standings;
        for (const s of e.standings || []) if (s.place != null && !this._finishes.has(s.id)) this._finishes.set(s.id, { place: s.place, payout: s.payout });
        await this._deliver(e, meta);
        break;
      default:
        meta.opts.summary = td.summary();
        await this._deliver(e, meta);
    }
  }

  async _clockTick() {
    if (!this.td || this.td.pace.mode !== 'clock') return;
    const ev = this.td.tick(this.clock.now());
    for (const e of ev) await this._tournamentEvent(e, ev);
    if (ev.length) await this._status();
  }

  async _status() {
    const td = this.td;
    const summary = td.summary();
    const progress = td.pace.mode === 'clock'
      ? { msToNext: td.msUntilNextLevel(this.clock.now()) ?? undefined }
      : { handsToNext: summary.handsUntilNextLevel };
    await this._deliver({ t: 'status', summary, progress }, { kind: 'status', handNo: this.handNo });
  }

  async _pauseBetweenHands() {
    const sp = this._speed();
    const ms = sp === 0 ? HAND_PAUSE_MS.instant : (this._lastHandShowdown ? HAND_PAUSE_MS.showdown : HAND_PAUSE_MS.normal) / sp;
    await this._sleep(ms);
    this._check();
    await this._settle(); // NET: remote screens have finished the showdown before the next deal
  }

  // =============================================================================================
  // Errors
  // =============================================================================================

  async _handleError(err) {
    console.error('[poker] error in the game loop', err);
    this._errors += 1;
    if (this._errors > MAX_ERRORS) throw err;
    const canRestartHand = this._phase === 'hand' && !!this._handStart;
    let choice = canRestartHand ? 'restart' : 'continue';
    if (this.hooks.onError) {
      try { choice = (await this.hooks.onError(err, { canRestartHand })) || choice; } catch (e2) { console.error(e2); }
    }
    this._check();
    if (choice === 'lobby') { this.destroy(); this._check(); }
    if (canRestartHand && choice === 'restart') await this._restartHand();
    await this._endBatch();
    this._phase = 'idle';
  }

  /** Put every player back to the stacks they had before the failed hand and deal again. */
  async _restartHand() {
    const snap = this._handStart;
    const t = new HoldemTable({ seatCount: this.seatCount, rng: this._rTable });
    for (const p of snap.seats) if (p) t.seatPlayer(p.seat, p);
    if (snap.button != null) { try { t.setButton(snap.button); } catch { /* keep the random button */ } }
    this.table = t;
    this.handNo = Math.max(0, this.handNo - 1);
    for (const o of this.observers) await this._snapshotTo(o, false);
    await this._status();
  }

  // =============================================================================================
  // Delivery, timing, results
  // =============================================================================================

  /** Send one event to every observer (engine events redacted per observer seat), in parallel. */
  async _deliver(event, meta) {
    const jobs = [];
    for (const o of this.observers) {
      const ev = meta.kind === 'engine' ? redactEvent(event, o.seat ?? null) : event;
      try {
        jobs.push(Promise.resolve(o.deliver(ev, meta)).catch((err) => console.error('[poker] observer failed', ev && ev.t, err)));
      } catch (err) {
        console.error('[poker] observer failed', ev && ev.t, err);
      }
    }
    await Promise.all(jobs);
    this._check();
  }

  /** Like _deliver, but each observer gets its own event from make(observer). */
  async _deliverEach(make, meta) {
    const jobs = [];
    for (const o of this.observers) {
      try {
        jobs.push(Promise.resolve(o.deliver(make(o), meta)).catch((err) => console.error('[poker] observer failed', err)));
      } catch (err) {
        console.error('[poker] observer failed', err);
      }
    }
    await Promise.all(jobs);
    this._check();
  }

  _settings() {
    try { return (this.ui && this.ui.settings && this.ui.settings.get && this.ui.settings.get()) || {}; } catch { return {}; }
  }

  /** Animation speed from the settings (0 = instant). Headless controllers run instantly. */
  _speed() {
    if (!this.ui || !this.ui.settings) return 0;
    return speedOf(this._settings());
  }

  _thinkScale() {
    const sp = this._speed();
    return sp === 0 ? 0 : 1 / sp;
  }

  _hidden() {
    try { return !!(this.visibility && this.visibility.hidden()); } catch { return false; }
  }

  _check() {
    if (this._destroyed) throw new Aborted();
  }

  /** Cancellable timer: { promise, cancel }. Released (resolved) by destroy(). */
  _delay(ms) {
    let id = null;
    let done;
    const promise = new Promise((resolve) => {
      done = () => {
        if (id !== null) { clearTimeout(id); this._timers.delete(id); id = null; }
        this._waiters.delete(done);
        resolve();
      };
      this._waiters.add(done);
      id = setTimeout(done, Math.max(0, ms || 0));
      this._timers.add(id);
    });
    return { promise, cancel: () => done() };
  }

  _sleep(ms) {
    if (this._destroyed) return Promise.resolve();
    if (typeof this.clock.sleep === 'function') return this.clock.sleep(ms);
    return this._delay(ms).promise;
  }

  /** Wait while paused (and, for bots and between hands, while the tab is hidden). */
  async _gate(hiddenToo) {
    while (!this._destroyed && (this._paused || (hiddenToo && this._hidden()))) {
      await new Promise((resolve) => { this._waiters.add(resolve); });
    }
    this._check();
  }

  _release() {
    const list = [...this._waiters];
    this._waiters.clear();
    for (const w of list) { try { w(); } catch { /* ignore */ } }
  }

  _result(status, error = null) {
    const td = this.td;
    const now = this.clock.now();
    const summary = td && td.summary && td._registered ? td.summary() : null;
    const heroId = this._heroIdAtSeat();
    const fin = (heroId != null && this._finishes.get(heroId))
      || (summary && summary.heroPlace ? { place: summary.heroPlace, payout: summary.heroPayout } : null);
    const paid = summary ? summary.paidPlaces : 0;
    const place = fin ? fin.place : null;
    return {
      status, error,
      seed: this.seed,
      place,
      payoutKRW: fin ? fin.payout || 0 : 0,
      entries: summary ? summary.totalEntries : null,
      paidPlaces: paid,
      placesFromMoney: place != null && paid ? Math.max(0, place - paid) : null,
      handsPlayed: this.handNo,
      biggestPot: this.stats.biggestPot || null,
      peakStack: this.stats.peakStack || null,
      bestHand: this.stats.bestHand,
      durationMs: this.startedAt ? now - this.startedAt : 0,
      presetName: td && td.preset ? (td.preset.name || td.preset.event) : null,
      standings: td && td._registered ? td.standings() : [],
      summary,
    };
  }
}

function num(n) {
  return Number.isFinite(n) ? n.toLocaleString('en-US') : String(n);
}

// =============================================================================================
// Browser entry point
// =============================================================================================

/**
 * Called by js/main.js. Starts a single-player (or host, once NET supplies players/transport) tournament
 * on the game screen and returns at once with { destroy } (main.js calls it on "Leave table").
 * @param {{ ui, config, structures?, onExit?: () => void, createController?: (opts) => GameController,
 *           sessionHooks?: { onController?(gc), onResult?(result), onAgain?(), resultLabels?: object } }} o
 *   onExit: go back to the lobby (main.js).
 *   createController (NET host): builds the controller from the base options (renderer, ui, config,
 *     visibility, alerts, hooks), e.g. adding remote players, a transport and the turn timer.
 *   sessionHooks (NET host): onController(gc) once it exists; onResult(result) when the tournament ends
 *     (before the results screen); onAgain() replaces "Play again" (e.g. back to the room lobby);
 *     resultLabels: button labels for the results screen.
 */
export async function startGame({ ui, config, structures = null, onExit = null, createController = null, sessionHooks = null } = {}) {
  const session = new GameSession({ ui, config, structures, onExit, createController, sessionHooks });
  session.run();
  return {
    destroy: () => session.destroy(),
    get controller() { return session.controller; },
    session,
  };
}

/** DOM side of a game: renderer, tab visibility, title alerts, results, "Play again", error overlay. */
export class GameSession {
  constructor({ ui, config, onExit, createController = null, sessionHooks = null }) {
    this.ui = ui;
    this.config = config;
    this.onExit = onExit;
    this.createController = createController;
    this.sessionHooks = sessionHooks || {};
    this.controller = null;
    this.renderer = null;
    this.destroyed = false;
    this._offs = [];
    this._gameOffs = [];
    this._titleBase = typeof document !== 'undefined' ? document.title : '';
  }

  async run() {
    try {
      while (!this.destroyed) {
        await this._newGame();
        if (this.destroyed) return;
        const result = await this.controller.start();
        if (this.destroyed || result.status === 'destroyed') return;
        try { this.sessionHooks.onResult?.(result); } catch (err) { console.error('[poker] onResult hook failed', err); }
        if (result.status === 'error') {
          await this.ui.overlays.alert({ title: 'The game stopped', message: `Sorry, the table hit repeated errors (${result.error && result.error.message}). Your result so far is shown next.` });
          if (this.destroyed) return;
        }
        const choice = await this._results(result);
        if (this.destroyed) return;
        if (choice === 'again' && typeof this.sessionHooks.onAgain === 'function') {
          const again = this.sessionHooks.onAgain;
          this.destroy();
          again();
          return;
        }
        if (choice === 'again') {
          this._teardownGame();
          this.ui.resetGame();
          this.ui.showScreen('game');
          this.ui.actionbar.setIdle('Shuffling up and dealing…');
          continue;
        }
        this._exit();
        return;
      }
    } catch (err) {
      if (this.destroyed) return;
      console.error('[poker] could not run the game', err);
      const choice = await this.ui.overlays.notice({
        icon: 'spade', title: 'Could not start the game', message: String((err && err.message) || err),
        actions: [{ label: 'Back to lobby', value: 'lobby', kind: 'gold' }],
      });
      if (!this.destroyed && choice !== undefined) this._exit();
    }
  }

  async _newGame() {
    const ui = this.ui;
    const { TableRenderer } = await import('../render/renderer.js');
    if (this.destroyed) return;
    const s = ui.settings.get();
    const renderer = new TableRenderer(ui.getCanvas(), {
      seatCount: this.config.seatCount || 9, heroSeat: 0,
      fourColor: !!s.fourColor, sound: !!s.sound, speed: speedOf(s),
    });
    this.renderer = renderer;
    this._gameOffs.push(ui.onCanvasResize(() => renderer.resize()));
    const visibility = {
      hidden: () => document.visibilityState === 'hidden',
      onChange: (cb) => { document.addEventListener('visibilitychange', cb); return () => document.removeEventListener('visibilitychange', cb); },
    };
    const base = this._titleBase;
    let flashing = false;
    const alerts = {
      heroTurn: () => { if (document.visibilityState === 'hidden') { flashing = true; document.title = `● Your turn · ${base}`; } },
      heroTurnEnd: () => { if (flashing) { flashing = false; document.title = base; } },
    };
    const restoreTitle = () => { if (document.visibilityState === 'visible' && flashing) alerts.heroTurnEnd(); };
    document.addEventListener('visibilitychange', restoreTitle);
    this._gameOffs.push(() => { document.removeEventListener('visibilitychange', restoreTitle); document.title = base; });

    const opts = {
      renderer, ui, mode: this.config.kind === 'host' ? 'host' : 'single', config: this.config,
      visibility, alerts, hooks: { onError: (err, info) => this._onError(err, info) },
    };
    this.controller = this.createController ? this.createController(opts) : new GameController(opts);
    window.__pokerGame = this.controller; // debugging aid (console / e2e)
    try { this.sessionHooks.onController?.(this.controller); } catch (err) { console.error('[poker] onController hook failed', err); }
  }

  async _onError(err, { canRestartHand }) {
    const actions = [
      canRestartHand ? { label: 'Restart hand', value: 'restart', kind: 'gold' } : { label: 'Continue', value: 'continue', kind: 'gold' },
      { label: 'Back to lobby', value: 'lobby', kind: 'ghost' },
    ];
    this.ui.actionbar.setIdle('');
    const choice = await this.ui.overlays.notice({
      icon: 'spade', title: 'Something went wrong',
      message: `The table hit an unexpected error: ${(err && err.message) || err}. ${canRestartHand ? 'You can replay the hand from its start (stacks as they were) or go back to the lobby.' : 'You can carry on with the next hand or go back to the lobby.'}`,
      actions, dismissible: false,
    });
    if (choice === 'lobby') this._exit();
    return choice;
  }

  async _results(r) {
    const ui = this.ui;
    ui.actionbar.setIdle(r.place === 1 ? 'You won the tournament!' : 'Tournament over');
    for (;;) {
      const choice = await ui.overlays.showResults({
        place: r.place || r.entries || 0, entries: r.entries, payoutKRW: r.payoutKRW, handsPlayed: r.handsPlayed,
        biggestPot: r.biggestPot ?? NaN, durationMs: r.durationMs, presetName: r.presetName,
        bestHand: r.bestHand || undefined, peakStack: r.peakStack ?? undefined, placesFromMoney: r.placesFromMoney ?? undefined,
        labels: this.sessionHooks.resultLabels || undefined,
      });
      if (this.destroyed) return 'destroyed';
      if (choice === 'history') {
        await this._viewHistory();
        if (this.destroyed) return 'destroyed';
        continue;
      }
      return choice || 'lobby';
    }
  }

  /** Open the hand-history panel and resolve when it closes. */
  _viewHistory() {
    return new Promise((resolve) => {
      let off = null;
      const done = () => { if (off) off(); this._offs = this._offs.filter((f) => f !== done); resolve(); };
      off = this.ui.on('panel', (name, open) => { if (name === 'history' && !open) done(); });
      this._offs.push(done);
      this.ui.openPanel('history');
    });
  }

  _teardownGame() {
    try { this.controller && this.controller.destroy(); } catch (err) { console.error(err); }
    try { this.renderer && this.renderer.destroy(); } catch (err) { console.error(err); }
    for (const off of this._gameOffs.splice(0)) { try { off(); } catch { /* ignore */ } }
    if (typeof window !== 'undefined' && window.__pokerGame === this.controller) window.__pokerGame = null;
    this.controller = null;
    this.renderer = null;
  }

  _exit() {
    if (this.destroyed) return;
    this.destroy();
    if (typeof this.onExit === 'function') this.onExit();
    else { this.ui.resetGame(); this.ui.showScreen('home'); }
  }

  destroy() {
    if (this.destroyed) return;
    this.destroyed = true;
    this._teardownGame();
    for (const off of this._offs.splice(0)) { try { off(); } catch { /* ignore */ } }
    try { this.ui.actionbar.cancelPrompt(); } catch { /* ignore */ }
    try { this.ui.overlays.hideBreak(); } catch { /* ignore */ }
  }
}
