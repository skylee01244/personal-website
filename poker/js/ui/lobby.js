import { identity, profileButton } from './profile.js';
// Lobby screens: home (the "All In" start screen), single-player setup, host lobby, join screen.
// Presets are INJECTED (they come from js/config/structures.js, owned by the engine).
import { h, Emitter, setChildren, loadJSON, saveJSON, copyText } from './dom.js';
import { iconSvg, heroArtSvg } from './icons.js';
import { segmented, stepper, field } from './controls.js';
import { renderSettingsForm } from './settings.js';
import { chips, krwCompact, plural } from './format.js';

/** The app's name and descriptor (change 0017). index.html and manifest.webmanifest carry the same strings. */
export const APP_NAME = 'All In';
export const APP_KIND = 'Texas Hold’em';

export const SETUP_KEY = 'poker.setup.v1';

/** Bot profile weights per "table style" (profiles from the BOTS contract). */
export const STYLE_WEIGHTS = Object.freeze({
  mixed: { tag: 3, lag: 2, nit: 2, station: 2, maniac: 1, pro: 2 },
  tight: { tag: 4, lag: 1, nit: 4, station: 1, maniac: 0, pro: 2 },
  loose: { tag: 1, lag: 3, nit: 0, station: 4, maniac: 2, pro: 1 },
  aggressive: { tag: 2, lag: 4, nit: 0, station: 1, maniac: 2, pro: 3 },
});

/** Hands per level for the "Fast" pace. */
export const FAST_HANDS_PER_LEVEL = 5;
export const SEAT_OPTIONS = [2, 3, 4, 5, 6, 7, 8, 9, 10];
/** Host lobby: online turn timer and time bank choices (ms). */
export const TURN_TIMER_OPTIONS = [15000, 30000, 45000, 60000];
export const TIME_BANK_OPTIONS = [0, 30000, 60000, 120000];
export const FIELD_MIN = 10;
export const FIELD_MAX = 3000;

/** Presets may be an object keyed by id (contract) or an array. Returns an array. */
export function presetList(presets) {
  if (!presets) return [];
  const arr = Array.isArray(presets) ? presets : Object.values(presets);
  return arr.filter((p) => p && p.id);
}

export function liveHandsPerLevel(levelMinutes) {
  return Math.max(1, Math.round((levelMinutes || 20) * 30 / 60));
}

/** Short card title: the part after " - " in the engine's long names ("Somuchpoker Championship - Day 1A/1B" -> "Day 1A/1B"). */
export function presetTitle(p) {
  const name = String(p?.name || '');
  const i = name.indexOf(' - ');
  return i >= 0 ? name.slice(i + 3) : name;
}

/** Compact label for summaries: "SC · Day 1A/1B", "Main Event · Day 2", "Quick 9-max Sit & Go". */
export function presetShortName(p) {
  return String(p?.name || '').replace('Somuchpoker Championship', 'SC').replace(' - ', ' · ');
}

/** Single-table preset (structures.js: mode 'sng'). */
export function isSngPreset(p) {
  return p?.mode === 'sng' || /^sng/.test(p?.id || '');
}

/** Total entries for a field size. Day-2 presets (survivorRate): fieldSize = players left, entries = fieldSize / survivorRate. */
export function entriesFor(p, fieldSize) {
  return p?.survivorRate ? Math.round(fieldSize / p.survivorRate) : fieldSize;
}

/**
 * Prize-pool / paid-places estimate for the setup hint, using the same formula as the engine's computePayouts():
 * pool = max(GTD, floor1000(entries x buy-in x (1 - rake))), paid = round(entries x paidFraction) (SNG: payoutPercents).
 */
export function estimatePool(preset, fieldSize) {
  const entries = entriesFor(preset, fieldSize);
  const rake = Number.isFinite(preset?.rake) ? preset.rake : 0.15;
  const paidFraction = Number.isFinite(preset?.paidFraction) ? preset.paidFraction : 0.15;
  const pool = Math.max(preset?.gtdKRW || 0, Math.floor((entries * (preset?.entryPoints ?? preset?.buyInKRW ?? 0) * (1 - rake)) / 1000) * 1000);
  const paid = isSngPreset(preset) ? (preset.payoutPercents?.length || 3) : Math.max(1, Math.round(entries * paidFraction));
  return { pool, paid, entries };
}

/**
 * The card's badge (QA-22): a festival preset is never wholly "Estimated" (its stack, buy-in, GTD and schedule
 * are published), so a preset with any estimated item is "Partly estimated", and the badge's title lists what
 * is official and what is estimated. The per-item marks (amber "~" values, the note line) stay.
 */
function presetBadge(p) {
  if (isSngPreset(p)) return { cls: 'badge--practice', text: 'Practice', title: 'A practice format, not a festival event' };
  const est = estimatedList(p);
  const off = officialList(p);
  if (est.length) {
    return { cls: 'badge--est', text: 'Partly estimated', title: `${off.length ? `Official: ${off.join(', ')}. ` : ''}Estimated: ${est.join(', ')}.` };
  }
  return { cls: 'badge--off', text: 'Official', title: off.length ? `Official: ${off.join(', ')}.` : 'Official' };
}

function estimatedList(p) {
  const e = p.estimated || {};
  return [e.levelMinutes && 'level length', e.structure && 'blind ladder', e.seats && 'table size',
    e.startingStack && 'starting bag', e.startLevel && 'start level'].filter(Boolean);
}

function officialList(p) {
  const o = p.official || {};
  const e = p.estimated || {};
  return [o.startingStack && !e.startingStack && 'stack', o.buyIn && 'buy-in', o.gtd && 'GTD', o.schedule && 'schedule',
    o.levelMinutes && !e.levelMinutes && 'level length'].filter(Boolean);
}

function topbar(title, onBack, extra) {
  return h('header', { class: 'topbar' },
    h('button', { type: 'button', class: 'icon-btn topbar__back', 'aria-label': 'Back', html: iconSvg('back'), onclick: onBack }),
    h('h1', { class: 'topbar__title' }, title),
    extra || h('span', { class: 'topbar__spacer' }));
}

/**
 * Bundle of game options shared by the single-player setup and the host lobby.
 * value: { presetId, seatCount, format: 'mtt'|'sng', fieldSize, paceMode: 'live'|'fast'|'clock', difficulty, style }
 */
class GameOptions extends Emitter {
  constructor({ presets, saved = {}, variant = 'single' }) {
    super();
    this.variant = variant;
    this.presets = presetList(presets);
    const p = this.presets.find((x) => x.id === saved.presetId) || this.presets[0] || null;
    this.v = {
      presetId: p?.id ?? null,
      seatCount: SEAT_OPTIONS.includes(saved.seatCount) ? saved.seatCount : (p?.seatsPerTable || 9),
      format: isSngPreset(p) ? 'sng' : saved.format === 'sng' || saved.format === 'mtt' ? saved.format : (variant === 'host' ? 'sng' : 'mtt'),
      fieldSize: Number.isFinite(saved.fieldSize) ? saved.fieldSize : (p?.defaultFieldSize || 150),
      paceMode: ['live', 'fast', 'clock'].includes(saved.paceMode) ? saved.paceMode : 'live',
      difficulty: ['easy', 'normal', 'hard'].includes(saved.difficulty) ? saved.difficulty : 'normal',
      style: STYLE_WEIGHTS[saved.style] ? saved.style : 'mixed',
    };
    this._build();
  }

  get preset() { return this.presets.find((x) => x.id === this.v.presetId) || null; }
  get value() { return { ...this.v }; }

  setPresets(presets) {
    this.presets = presetList(presets);
    if (!this.preset) this.v.presetId = this.presets[0]?.id ?? null;
    this._renderPresets();
    this._refresh();
  }

  _set(patch) {
    Object.assign(this.v, patch);
    this._refresh();
    this.emit('change', this.value);
  }

  _build() {
    this.presetGroup = h('div', { class: 'formats', role: 'radiogroup', 'aria-label': 'Tournament preset' });
    this.presetGroup.addEventListener('keydown', (e) => {
      const keys = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 };
      if (!(e.key in keys)) return;
      e.preventDefault();
      const i = this.presets.findIndex((p) => p.id === this.v.presetId);
      const next = this.presets[(i + keys[e.key] + this.presets.length) % this.presets.length];
      if (next) { this._choosePreset(next.id); this.presetSection.querySelector(`[data-id="${next.id}"]`)?.focus(); }
    });
    this._renderPresets();

    this.seats = segmented({
      name: 'Players per table', value: this.v.seatCount, cls: 'seat-count',
      options: SEAT_OPTIONS.map(n => ({ value: n, label: String(n) })),
      onChange: v => this._set({ seatCount: v }),
    });
    this.format = segmented({
      name: 'Format', value: this.v.format,
      options: [
        { value: 'mtt', label: 'Tournament', sub: 'Multiple tables' },
        { value: 'sng', label: 'Sit & Go', sub: 'One table only' },
      ],
      onChange: (v) => this._set({ format: v }),
    });
    this.field = stepper({
      value: this.v.fieldSize, min: FIELD_MIN, max: FIELD_MAX, step: 10, bigStep: { from: 500, step: 50 },
      format: (n) => chips(n), ariaLabel: 'Field size (entries)', onChange: (v) => this._set({ fieldSize: v }),
    });
    this.fieldHint = h('p', { class: 'field__note' });
    this.fieldLabel = h('span', null, 'Field size');
    this.fieldLabelHint = h('span', { class: 'field__hint' }, 'total entries');
    this.fieldRow = h('div', { class: 'field' },
      h('div', { class: 'field__label' }, this.fieldLabel, this.fieldLabelHint),
      h('div', { class: 'field__stack' }, this.field, this.fieldHint));
    this.pace = segmented({
      name: 'Pace', value: this.v.paceMode, options: this._paceOptions(),
      onChange: (v) => this._set({ paceMode: v }),
    });
    this.paceNote = h('p', { class: 'field__note' });
    this.difficulty = segmented({
      name: 'Bot difficulty', value: this.v.difficulty,
      options: [{ value: 'easy', label: 'Easy' }, { value: 'normal', label: 'Normal' }, { value: 'hard', label: 'Hard' }],
      onChange: (v) => this._set({ difficulty: v }),
    });
    this.style = segmented({
      name: 'Table style', value: this.v.style, cls: 'seg--wrap',
      options: [{ value: 'mixed', label: 'Mixed' }, { value: 'tight', label: 'Tight' }, { value: 'loose', label: 'Loose' }, { value: 'aggressive', label: 'Aggressive', title: 'Aggressive' }],
      onChange: (v) => this._set({ style: v }),
    });

    this.presetSection = h('section', { class: 'card-sec' },
      h('h3', { class: 'card-sec__title' }, 'Choose a game'),
      this.presetGroup);
    this.seatHint = h('span');
    this.levelHint = h('p', { class: 'field__note' });
    this.tableSection = h('section', { class: 'card-sec' },
      h('h3', { class: 'card-sec__title' }, 'Table & format'),
      field('Seats', this.seats, { hint: this.seatHint }),
      field('Format', this.format),
      this.fieldRow, this.levelHint);
    this.paceSection = h('section', { class: 'card-sec' },
      h('h3', { class: 'card-sec__title' }, 'Pace'),
      this.pace, this.paceNote);
    this.botSection = h('section', { class: 'card-sec' },
      h('h3', { class: 'card-sec__title' }, 'Opponents'),
      field('Difficulty', this.difficulty),
      field('Table style', this.style));
    this._refresh();
  }

  _paceOptions() {
    const lm = this.preset?.levelMinutes || 20;
    const live = liveHandsPerLevel(lm);
    return [
      { value: 'live', label: 'Live pace', sub: `${live} hands/level` },
      // QA-22: with short levels (the 10-minute SNG) "Fast" is the same 5 hands/level as live: offer it once
      live !== FAST_HANDS_PER_LEVEL ? { value: 'fast', label: 'Fast', sub: `${FAST_HANDS_PER_LEVEL} hands/level` } : null,
      { value: 'clock', label: 'Real clock', sub: `${lm} min/level` },
    ].filter(Boolean);
  }

  _renderPresets() {
    const cards = this.presets.map((p) => {
      if (p.practice) {
        const on = p.id === this.v.presetId;
        const desc = p.mode === 'mtt' ? '300 BB · Simulated field' : p.id === 'short-stack' ? '20 BB · Fast levels' : '100 BB · One table';
        return h('button', {
          type: 'button', class: 'preset format' + (on ? ' is-on' : ''), role: 'radio',
          'aria-checked': String(on), tabindex: on ? '0' : '-1', dataset: { id: p.id }, onclick: () => this._choosePreset(p.id),
        }, h('span', { class: 'format__icon', html: iconSvg(p.mode === 'mtt' ? 'trophy' : p.id === 'short-stack' ? 'history' : 'spade') }),
        h('span', null, h('b', null, p.name), h('small', null, desc)),
        h('span', { class: 'preset__check', 'aria-hidden': 'true', html: iconSvg('check', { size: 16 }) }));
      }
      const b = presetBadge(p);
      const e = p.estimated || {};
      const estList = estimatedList(p);
      const on = p.id === this.v.presetId;
      const stat = (k, v, est) => h('span', { class: 'pstat' }, h('small', null, k), h('b', { class: est ? 'is-est' : null, title: est ? 'Estimated' : null }, v));
      const sng = isSngPreset(p);
      const lead = p.startLevel > 1 ? `Starts at level ${p.startLevel}. ` : '';
      return h('button', {
        type: 'button', class: `preset${on ? ' is-on' : ''}`, role: 'radio', 'aria-checked': String(on), tabindex: on ? '0' : '-1',
        dataset: { id: p.id }, onclick: () => this._choosePreset(p.id),
      },
      h('span', { class: 'preset__top' },
        h('span', { class: 'preset__event', title: p.event || '' }, String(p.event || '').replace(/^Event (#\d+) (.+)$/, '$2 $1')),
        h('span', { class: `badge ${b.cls}`, title: b.title || null }, b.text)),
      h('span', { class: 'preset__name', title: p.name }, presetTitle(p)),
      h('span', { class: 'preset__stats' },
        stat(p.survivorRate ? 'Avg bag' : 'Stack', `${e.startingStack ? '~' : ''}${chips(p.startingStack)}`, e.startingStack),
        stat('Levels', `${e.levelMinutes ? '~' : ''}${p.levelMinutes} min`, e.levelMinutes),
        p.buyInKRW ? stat('Buy-in', krwCompact(p.buyInKRW)) : stat('Seats', String(p.seatsPerTable || 9)),
        p.gtdKRW ? stat('GTD', krwCompact(p.gtdKRW)) : sng ? stat('Paid', `Top ${p.payoutPercents?.length || 3}`) : stat('Buy-in', 'Free')),
      estList.length ? h('span', { class: 'preset__note' }, `${lead}Estimated: ${estList.join(', ')}`)
        : h('span', { class: 'preset__note preset__note--plain' }, sng ? `${lead}One table, no breaks, top ${p.payoutPercents?.length || 3} paid.` : `${lead}Official structure.`),
      h('span', { class: 'preset__check', 'aria-hidden': 'true', html: iconSvg('check', { size: 16 }) }));
    });
    if (!cards.length) cards.push(h('p', { class: 'empty' }, 'No tournament presets available.'));
    const quick = cards.filter(c => c.classList.contains('format'));
    const other = cards.filter(c => !quick.includes(c));
    this.more = h('details', { class: 'formats__more', open: !this.preset?.practice, hidden: !other.length },
      h('summary', null, 'More tournaments'), h('div', { class: 'presets' }, other));
    this.presetGroup.replaceChildren(h('div', { class: 'formats__quick' }, quick), this.more);
  }

  _choosePreset(id) {
    const p = this.presets.find((x) => x.id === id);
    if (!p) return;
    if (id === this.v.presetId) return;
    const patch = { presetId: id, seatCount: SEAT_OPTIONS.includes(p.seatsPerTable) ? p.seatsPerTable : 9 };
    if (!p.practice) this.more.open = true;
    if (p.practice) patch.format = p.mode;
    else if (isSngPreset(p)) patch.format = 'sng';
    else if (this.variant !== 'host' && this.v.format === 'sng' && isSngPreset(this.preset)) patch.format = 'mtt';
    if (p.practice || this.variant !== 'host' || this.preset?.practice || this.preset?.survivorRate || p.survivorRate) patch.fieldSize = p.defaultFieldSize || this.v.fieldSize;
    this._set(patch);
    for (const c of this.presetGroup.querySelectorAll('.preset')) {
      const on = c.dataset.id === id;
      c.classList.toggle('is-on', on);
      c.setAttribute('aria-checked', String(on));
      c.tabIndex = on ? 0 : -1;
    }
  }

  _refresh() {
    const p = this.preset;
    this.seats.setValue(this.v.seatCount);
    this.levelHint.hidden = !p?.practice;
    if (p?.practice) this.levelHint.textContent = chips(p.startingStack) + ' chips per player · Blinds start at 100/200'
      + (p.id === 'main-practice' ? '. Unofficial practice based on the 2025 WSOP opener.' : '.');
    this.seatHint.textContent = this.variant === 'host' ? 'Room capacity' : this.v.seatCount === 2 ? 'Heads-up · 1 AI' : (this.v.seatCount - 1) + ' AI opponents';
    this.format.closest('.field').hidden = !!p?.practice && isSngPreset(p);
    this.format.setValue(this.v.format);
    this.field.setValue(this.v.fieldSize);
    const paces = this._paceOptions();
    if (!paces.some((o) => o.value === this.v.paceMode)) this.v.paceMode = 'live'; // "Fast" folded into "Live"
    this.pace.setOptions(paces, this.v.paceMode);
    this.difficulty.setValue(this.v.difficulty);
    this.style.setValue(this.v.style);
    this.fieldRow.hidden = this.v.format !== 'mtt';
    if (p && this.v.format === 'mtt') {
      const { pool, paid, entries } = estimatePool(p, this.v.fieldSize);
      const day2 = !!p.survivorRate;
      this.fieldLabel.textContent = day2 ? 'Players left' : 'Field size';
      this.fieldLabelHint.textContent = day2 ? `of ≈ ${chips(entries)} entries` : 'total entries';
      this.fieldHint.textContent = p.practice ? 'Simulated field · ' + paid + ' places earn points' : pool > 0 ? `≈ ${plural(paid, 'place')} paid · prize pool ≈ ${krwCompact(pool)} (est.)` : `≈ ${plural(paid, 'place')} paid (est.)`;
    }
    const lm = p?.levelMinutes || 20;
    this.paceNote.textContent = {
      live: 'Blinds increase every ' + liveHandsPerLevel(lm) + ' hands.',
      fast: 'Blinds increase every five hands.',
      clock: 'Blinds increase every ' + lm + ' minutes.',
    }[this.v.paceMode];
  }

  /** Description, e.g. "SC · Day 1A/1B · 9-max · 150 entries · Live pace". */
  summary(extraSeats) {
    return [this.preset ? presetShortName(this.preset) : 'No preset', this.details(extraSeats)].join(' · ');
  }

  /** The part after the preset name: "9-max · 150 entries · Live pace". */
  details(extraSeats) {
    const parts = [`${this.v.seatCount}-max`];
    parts.push(this.v.format === 'mtt' ? `${chips(this.v.fieldSize)} ${this.preset?.survivorRate ? 'left' : 'entries'}` : (extraSeats || 'Sit & Go'));
    parts.push({ live: 'Live pace', fast: 'Fast', clock: 'Real clock' }[this.v.paceMode]);
    return parts.join(' · ');
  }
}

/** Build the config object handed to startGame()/the controller. See change/0004-ui-shell.md. */
export function buildGameConfig(kind, v, preset, extra = {}) {
  const pace = v.paceMode === 'live' ? { mode: 'live', handsPerHour: 30 }
    : v.paceMode === 'fast' ? { mode: 'fast', handsPerLevel: FAST_HANDS_PER_LEVEL }
      : { mode: 'clock' };
  const presetId = preset?.id ?? v.presetId;
  const fieldSize = v.format === 'sng' ? (extra.sngFieldSize ?? v.seatCount) : v.fieldSize;
  return {
    kind,
    presetId,
    preset: preset || null,
    seatCount: v.seatCount,
    format: v.format,
    fieldSize,
    pace,
    // Ready for: new TournamentDirector({ ...config.td, rng, heroId })
    td: { preset: presetId, seatCount: v.seatCount, fieldSize, mode: v.format, pace: { ...pace } },
    bots: { difficulty: v.difficulty, style: v.style, weights: { ...STYLE_WEIGHTS[v.style] } },
    ...Object.fromEntries(Object.entries(extra).filter(([k]) => k !== 'sngFieldSize')),
  };
}

export class Lobby extends Emitter {
  /**
   * @param {object} o
   * @param {{home, setup, host, join}: HTMLElement} o.screens  the screen <section>s to render into
   * @param {object|object[]} o.presets  PRESETS from js/config/structures.js
   * @param {import('./settings.js').Settings} o.settings
   * @param {(name: string) => void} o.showScreen
   * @param {(name: string) => void} o.openPanel
   * @param {import('./overlays.js').Overlays} o.overlays
   */
  constructor({ screens, presets, settings, showScreen, openPanel, overlays }) {
    super();
    this.screens = screens;
    this.presets = presets;
    this.settings = settings;
    this._show = showScreen;
    this._openPanel = openPanel;
    this.overlays = overlays;
    this.saved = loadJSON(SETUP_KEY, {}) || {};
    this._homeResolve = null;
    this._setupResolve = null;
    this._buildHome();
  }

  setPresets(presets) {
    this.presets = presets;
    this._single?.opts.setPresets(presets);
    this._host?.opts.setPresets(presets);
  }

  // ================================================================= HOME

  /** Show the home screen. Resolves with the chosen mode: 'single' | 'practice' | 'host' | 'join' | 'resume'. */
  showHome() {
    this._show('home');
    this._homeResolve?.(null);
    return new Promise((resolve) => { this._homeResolve = resolve; });
  }

  _chooseMode(mode) {
    const r = this._homeResolve;
    this._homeResolve = null;
    r?.(mode);
    this.emit('mode', mode);
  }

  _buildHome() {
    const mode = (id, ico, title, sub, cls) => h('button', {
      type: 'button', class: `mode ${cls}`, dataset: { mode: id }, onclick: () => this._chooseMode(id),
    },
    h('span', { class: 'mode__icon', html: iconSvg(ico, { size: 24 }) }),
    h('span', { class: 'mode__text' }, h('span', { class: 'mode__title' }, title), h('span', { class: 'mode__sub' }, sub)),
    h('span', { class: 'mode__chev', html: iconSvg('chevron', { size: 20 }) }));

    // QA-05: "Resume tournament" card, filled by setResume() when a saved single-player game exists
    this.resumeEl = h('section', { class: 'resume', hidden: true, 'aria-label': 'Saved tournament' });

    this.homeEl = h('div', { class: 'home' },
      h('header', { class: 'home__top' },
        profileButton(this.settings),
        h('button', {
          type: 'button', class: 'home__info', 'aria-label': 'Tournament info', title: 'Blinds and payouts',
          html: `${iconSvg('info', { size: 18 })}<span>Tournament info</span>`, onclick: () => this._openPanel('info'),
        }),
        h('button', { type: 'button', class: 'icon-btn home__settings', 'aria-label': 'Settings', title: 'Settings', html: iconSvg('settings'), onclick: () => this._openPanel('settings') })),
      h('div', { class: 'home__hero' },
        h('div', { class: 'home__art', html: heroArtSvg() }),
        h('h1', { class: 'home__title' },
          h('span', { class: 'home__name' }, APP_NAME),
          ' ', // read as "All In Texas Hold’em", not "All InTexas…" (the flex layout ignores the space)
          h('span', { class: 'home__kind' }, APP_KIND)),
        h('p', { class: 'home__tagline' }, 'Play with friends or take on the AI.')),
      h('nav', { class: 'modes', 'aria-label': 'Choose how to play' },
        this.resumeEl,
        mode('single', 'bot', 'Play solo', 'Choose your AI opponents', 'mode--primary mode--play'),
        mode('practice', 'coach', 'Practice', 'Train your decisions', 'mode--practice'),
        mode('host', 'users', 'Host a table', 'Invite friends by link', 'mode--tile'),
        mode('join', 'join', 'Join a table', 'Enter a room code', 'mode--tile')),
      h('p', { class: 'home__foot' }, 'Play money only', h('span', { 'aria-hidden': 'true' }, '◆'), 'No account needed'));
    setChildren(this.screens.home, h('div', { class: 'screen__scroll' }, this.homeEl));
  }

  /**
   * QA-05: show (info) or hide (null) the "Resume tournament" card on the home screen.
   * info = { title (preset name), detail ("Level 3, 41 players left, your stack 41,200"), ago ("saved 5 min ago") }.
   * Tapping it resolves showHome() with 'resume'; "Discard" emits 'discard' (main.js confirms and clears).
   */
  setResume(info) {
    if (!info) {
      this.resumeEl.hidden = true;
      this.resumeEl.replaceChildren();
      this.homeEl.classList.remove('has-resume');
      return;
    }
    const label = `Resume tournament${info.detail ? ` (${info.detail})` : ''}`;
    setChildren(this.resumeEl,
      h('button', {
        type: 'button', class: 'mode mode--primary mode--resume', dataset: { mode: 'resume' }, 'aria-label': label,
        onclick: () => this._chooseMode('resume'),
      },
      h('span', { class: 'mode__icon', html: iconSvg('history', { size: 24 }) }),
      h('span', { class: 'mode__text' },
        h('span', { class: 'mode__title' }, 'Resume tournament'),
        h('span', { class: 'mode__sub' }, info.detail || resumeFormat(info.title) || ''),
        h('span', { class: 'resume__meta' }, [resumeFormat(info.title), info.ago].filter(Boolean).join(' · '))),
      h('span', { class: 'mode__chev', html: iconSvg('chevron', { size: 20 }) })),
      h('div', { class: 'resume__foot' },
        h('span', { class: 'resume__note' }, 'A new tournament replaces it.'),
        h('button', { type: 'button', class: 'btn btn--ghost btn--sm resume__discard', onclick: () => this.emit('discard') }, 'Discard')));
    this.resumeEl.hidden = false;
    this.homeEl.classList.add('has-resume');
  }

  // ================================================================= SINGLE-PLAYER SETUP

  /** Show the single-player setup. Resolves with a config object, or null if the user goes back. */
  showSingleSetup() {
    if (!this._single) this._buildSingle();
    this._single.name.value = this.settings.value('playerName') || '';
    this._show('setup');
    this._setupResolve?.(null);
    return new Promise((resolve) => { this._setupResolve = resolve; });
  }

  _buildSingle() {
    const opts = new GameOptions({ presets: this.presets, saved: this.saved.single, variant: 'single' });
    const name = h('input', { class: 'input', id: 'setup-name', maxlength: '16', autocomplete: 'nickname', placeholder: 'Player', enterkeyhint: 'done', spellcheck: 'false' });
    const summary = h('p', { class: 'foot__summary' });
    const start = h('button', { type: 'button', class: 'btn btn--gold btn--lg foot__go' }, h('span', { html: iconSvg('spade', { size: 18 }) }), 'Start game');
    const updateSummary = () => {
      setChildren(summary, h('b', null, opts.preset ? presetShortName(opts.preset) : 'Choose an event'), h('span', null, opts.details()));
      start.disabled = !opts.preset;
    };
    // QA-19: every change is remembered at once (Back or a reload no longer loses it), not only on Start
    const persist = () => { this.saved.single = opts.value; saveJSON(SETUP_KEY, this.saved); };
    opts.on('change', () => { updateSummary(); persist(); });
    name.addEventListener('input', () => this.settings.set({ playerName: name.value.trim().slice(0, 16) }));
    updateSummary();

    const back = () => {
      const r = this._setupResolve;
      this._setupResolve = null;
      r?.(null);
      this.emit('back', 'setup');
    };
    start.addEventListener('click', () => {
      if (!opts.preset) return;
      const playerName = (name.value.trim() || 'Player').slice(0, 16);
      this.settings.set({ playerName });
      this.saved.single = opts.value;
      saveJSON(SETUP_KEY, this.saved);
      const config = buildGameConfig('single', opts.value, opts.preset, { playerName, settings: this.settings.get() });
      const r = this._setupResolve;
      this._setupResolve = null;
      r?.(config);
      this.emit('start', config);
    });

    const you = h('section', { class: 'card-sec' },
      field(h('label', { for: 'setup-name' }, 'Your name'), identity(this.settings, name)));
    const display = h('section', { class: 'card-sec card-sec--form' },
      renderSettingsForm(this.settings, { groups: ['display', 'aids'] }));

    setChildren(this.screens.setup,
      topbar('New tournament', back),
      h('div', { class: 'screen__scroll' }, h('div', { class: 'screen__inner setup' },
        you, opts.presetSection,
        h('div', { class: 'setup__grid' }, opts.tableSection, opts.botSection, opts.paceSection, display))),
      h('footer', { class: 'screen__foot' }, summary, start));
    this._single = { opts, name, start };
  }

  // ================================================================= HOST LOBBY

  /**
   * Show the host lobby.
   * handlers: { onStart(config), onBack(), onKick(player), onChange(config) }
   * Returns a controller:
   *   setRoom(code, shareUrl?)  setStatus(text, kind: 'ok'|'wait'|'error')  setPlayers([{ id, name, ready, isHost, isYou, connected }])
   *   getConfig()  setStartEnabled(bool|null)  close()
   */
  showHostLobby(handlers = {}) {
    if (!this._host) this._buildHost();
    const H = this._host;
    H.handlers = handlers;
    H.name.value = this.settings.value('playerName') || '';
    H.resetRoom();
    this._show('host');
    H.refresh();
    return H.ctl;
  }

  _buildHost() {
    const H = { handlers: {}, players: [], code: '', url: '', startOverride: null };
    const opts = new GameOptions({ presets: this.presets, saved: this.saved.host, variant: 'host' });
    H.opts = opts;
    const savedBots = Number.isFinite(this.saved.hostBots) ? this.saved.hostBots : 0;
    // Online turn timer (NET, change 0007): every human acts within the timer + their time bank.
    const savedTimer = this.saved.hostTimer || {};
    const timer = segmented({
      name: 'Turn timer', value: TURN_TIMER_OPTIONS.includes(savedTimer.ms) ? savedTimer.ms : 30000, cls: 'seg--wrap',
      options: TURN_TIMER_OPTIONS.map((ms) => ({ value: ms, label: `${ms / 1000} s` })),
      onChange: () => { H.refresh(); H.changed(); },
    });
    const bank = segmented({
      name: 'Time bank', value: TIME_BANK_OPTIONS.includes(savedTimer.bankMs) ? savedTimer.bankMs : 60000, cls: 'seg--wrap',
      options: TIME_BANK_OPTIONS.map((ms) => ({ value: ms, label: ms ? (ms >= 120000 ? `${ms / 60000} min` : `${ms / 1000} s`) : 'None' })),
      onChange: () => { H.refresh(); H.changed(); },
    });

    const codeEl = h('div', { class: 'room__code', 'aria-live': 'polite' }, '·····');
    const status = h('p', { class: 'room__status is-wait' }, h('span', { class: 'room__dot', 'aria-hidden': 'true' }), h('span', null, 'Creating room…'));
    const link = h('input', { class: 'input input--link', readonly: true, 'aria-label': 'Invite link', value: '' });
    const copyBtn = h('button', { type: 'button', class: 'btn btn--ghost btn--sm', html: `${iconSvg('copy', { size: 18 })}<span>Copy</span>` });
    const shareBtn = h('button', { type: 'button', class: 'btn btn--felt btn--sm', hidden: !navigator.share, html: `${iconSvg('share', { size: 18 })}<span>Share</span>` });
    copyBtn.addEventListener('click', async () => {
      const ok = await copyText(H.url);
      this.overlays?.toast(ok ? 'Invite link copied' : 'Copy failed — select the link and copy it', { kind: ok ? 'success' : 'warn', icon: ok ? 'check' : 'info' });
    });
    shareBtn.addEventListener('click', async () => {
      try { await navigator.share({ title: `${APP_NAME} · ${APP_KIND}`, text: `Join my poker table on ${APP_NAME}: room ${H.code}`, url: H.url }); } catch { /* cancelled */ }
    });

    const list = h('ul', { class: 'players', 'aria-label': 'Players in the room' });
    const seatsLine = h('p', { class: 'players__seats' });
    const bots = stepper({
      value: savedBots, min: 0, max: Math.max(0, opts.value.seatCount - 1), ariaLabel: 'Bots',
      onChange: () => { H.refresh(); H.changed(); },
    });
    const name = h('input', { class: 'input', id: 'host-name', maxlength: '16', autocomplete: 'nickname', placeholder: 'Host', spellcheck: 'false' });
    H.name = name;
    name.addEventListener('input', () => {
      this.settings.set({ playerName: name.value.trim().slice(0, 16) });
      H.changed();
    });
    const summary = h('p', { class: 'foot__summary' });
    const start = h('button', { type: 'button', class: 'btn btn--gold btn--lg foot__go' }, 'Start game');
    const settingsSummary = h('span', { class: 'details__summary-text' });
    const rebuy = segmented({
      name:'Human buybacks', options:[
        {value:false,label:'Off'}, {value:true,label:'Once'}, {value:'unlimited',label:'Unlimited'},
      ],
      value:this.saved.hostRebuy==='unlimited' ? 'unlimited' : this.saved.hostRebuy===true,
      onChange:()=>H.changed(),
    });
    rebuy.id='host-rebuy';

    H.humans = () => Math.max(1, H.players.filter(p => p.isHost || p.connected !== false).length);
    H.maxBots = () => Math.max(0, opts.value.seatCount - H.humans());
    H.getConfig = () => {
      const humans = H.humans();
      const botCount = Math.min(bots.value, H.maxBots());
      const playerName = (name.value.trim() || 'Host').slice(0, 16);
      return buildGameConfig('host', opts.value, opts.preset, {
        sngFieldSize: humans + botCount, playerName, botCount, roomCode: H.code,
        players: H.players.map((p) => ({ ...p })), settings: this.settings.get(),
        turnTimer: { ms: timer.value, bankMs: bank.value },
        rebuy: rebuy.value,
      });
    };
    // QA-19: the host's choices (event, table, pace, bots, timer) are remembered on every change too
    H.persist = () => {
      this.saved.hostRebuy = rebuy.value;
      this.saved.host = opts.value;
      this.saved.hostBots = bots.value;
      this.saved.hostTimer = { ms: timer.value, bankMs: bank.value };
      saveJSON(SETUP_KEY, this.saved);
    };
    H.changed = () => { H.persist(); H.handlers.onChange?.(H.getConfig()); };
    H.refresh = () => {
      bots.setBounds(0, H.maxBots());
      const humans = H.humans();
      const total = humans + bots.value;
      seatsLine.textContent = `${plural(humans, 'player')} + ${plural(bots.value, 'bot')} = ${total} of ${opts.value.seatCount} seats`;
      if (total < 2) seatsLine.textContent = 'Invite a friend or add an AI player to start.';
      if (humans > opts.value.seatCount) seatsLine.textContent = 'Increase the seat count in Game settings to fit everyone.';
      settingsSummary.textContent = opts.summary(`${total} players`);
      setChildren(summary, h('b', null, opts.preset ? presetShortName(opts.preset) : 'Choose an event'), h('span', null, `${total} at the table · ${opts.value.seatCount}-max`));
      start.disabled = H.startOverride != null ? !H.startOverride : (total < 2 || humans > opts.value.seatCount || !opts.preset || !H.code);
    };
    H.renderPlayers = () => {
      const rows = H.players.length ? H.players : [{ id: 'you', name: name.value || 'You', isHost: true, isYou: true, ready: true, connected: true }];
      setChildren(list, rows.map((p) => h('li', { class: `player${p.connected === false ? ' is-away' : ''}` },
        h('span', { class: 'player__avatar', 'aria-hidden': 'true' }, (p.name || '?').trim().charAt(0).toUpperCase() || '?'),
        h('span', { class: 'player__name' }, p.name || 'Player',
          p.isHost ? h('span', { class: 'tag tag--gold' }, 'Host') : null,
          p.isYou && !p.isHost ? h('span', { class: 'tag' }, 'You') : null),
        h('span', { class: `player__ready ${p.ready || p.isHost ? 'is-ready' : ''}` }, p.connected === false ? 'Disconnected' : (p.ready || p.isHost ? 'Ready' : 'Not ready')),
        !p.isHost && H.handlers.onKick ? h('button', {
          type: 'button', class: 'icon-btn player__kick', 'aria-label': `Remove ${p.name}`, title: 'Remove player', html: iconSvg('kick', { size: 18 }),
          onclick: async () => {
            const ok = await this.overlays.confirm({ title: `Remove ${p.name}?`, message: 'They will be disconnected from the room.', okText: 'Remove', danger: true });
            if (ok) H.handlers.onKick?.(p);
          },
        }) : null)));
    };
    opts.on('change', () => { H.refresh(); H.changed(); });

    start.addEventListener('click', () => {
      this.saved.host = opts.value;
      this.saved.hostBots = bots.value;
      this.saved.hostTimer = { ms: timer.value, bankMs: bank.value };
      saveJSON(SETUP_KEY, this.saved);
      this.settings.set({ playerName: (name.value.trim() || 'Host').slice(0, 16) });
      const config = H.getConfig();
      H.handlers.onStart?.(config);
      this.emit('start', config);
    });
    const back = () => { H.handlers.onBack?.(); this.emit('back', 'host'); };

    H.resetRoom = () => {
      H.code = H.url = link.value = '';
      codeEl.textContent = '·····';
      codeEl.removeAttribute('aria-label');
      copyBtn.disabled = shareBtn.disabled = true;
      H.players = [];
      H.renderPlayers();
    };
    H.ctl = {
      setRoom: (code, shareUrl) => {
        H.code = String(code || '').toUpperCase();
        codeEl.textContent = H.code || '·····';
        codeEl.setAttribute('aria-label', `Room code ${H.code.split('').join(' ')}`);
        let url = shareUrl;
        if (!url) {
          const u = new URL(location.href);
          u.search = '';
          u.hash = '';
          u.searchParams.set('room', H.code);
          url = u.toString();
        }
        copyBtn.disabled = shareBtn.disabled = false;
        H.url = url;
        link.value = url;
        H.refresh();
      },
      setStatus: (text, kind = 'ok') => {
        status.className = `room__status is-${kind}`;
        status.lastChild.textContent = text;
      },
      setPlayers: (players) => {
        H.players = Array.isArray(players) ? players : [];
        H.renderPlayers();
        H.refresh();
      },
      getConfig: () => H.getConfig(),
      setStartEnabled: (v) => { H.startOverride = v; H.refresh(); },
      close: () => {},
      el: this.screens.host,
    };

    setChildren(this.screens.host,
      topbar('Host a table', back),
      h('div', { class: 'screen__scroll' }, h('div', { class: 'screen__inner host' },
        h('section', { class: 'card-sec room' },
          h('p', { class: 'eyebrow' }, 'Room code'),
          codeEl, status,
          h('div', { class: 'room__share' }, link, copyBtn, shareBtn),
          h('p', { class: 'field__note' }, 'Friends open the link (or enter the code under “Join a table”).')),
        h('section', { class: 'card-sec' },
          h('h3', { class: 'card-sec__title' }, 'Players'),
          list,
          field(h('span', { class: 'bots-label' }, h('span', { html: iconSvg('bot', { size: 18 }) }), 'Bots'), bots, { cls: 'field--inline' }),
          seatsLine,
          h('div', { class:'rebuy-option' }, h('strong', {}, 'Human buybacks'), rebuy,
            h('small', {}, 'Players have 20 seconds after busting to return with a fresh starting stack. Play chips only. Bots stay out.'))),
        h('section', { class: 'card-sec' },
          h('h3', { class: 'card-sec__title' }, 'You'),
          field(h('label', { for: 'host-name' }, 'Your name'), identity(this.settings, name))),
        h('section', { class: 'card-sec' },
          h('h3', { class: 'card-sec__title' }, 'Turn timer'),
          field('Time per decision', timer),
          field('Time bank', bank, { hint: 'per player, whole game' }),
          h('p', { class: 'field__note' }, 'Online games always run a clock, so nobody can stall the table. When time runs out the player checks if possible, otherwise folds. Disconnected players keep their seat and chips.')),
        h('details', { class: 'card-sec details' },
          h('summary', { class: 'details__summary' }, h('span', { class: 'card-sec__title' }, 'Game settings'), settingsSummary, h('span', { class: 'details__chev', html: iconSvg('chevron', { size: 18 }) })),
          h('div', { class: 'details__body' }, opts.presetSection, opts.tableSection, opts.paceSection, opts.botSection)))),
      h('footer', { class: 'screen__foot' }, summary, start));
    H.renderPlayers();
    this._host = H;
  }

  // ================================================================= JOIN

  /**
   * Show the join screen.
   * handlers: { onJoin({ name, code }), onCancel(), onReady(ready), onLeave() }
   * prefill:  { code?, name? }   (main.js passes the ?room= URL parameter)
   * Returns a controller: setConnecting(text?)  setError(message)  setJoined({ roomCode, hostName?, players })
   *                       setPlayers(players)  setInfo(text)  setReady(bool)  reset()  close()
   */
  showJoin(handlers = {}, prefill = {}) {
    if (!this._join) this._buildJoin();
    const J = this._join;
    J.handlers = handlers;
    J.reset();
    J.name.value = prefill.name ?? this.settings.value('playerName') ?? '';
    J.code.value = normaliseCode(prefill.code || '');
    J.validate();
    this._show('join');
    return J.ctl;
  }

  _buildJoin() {
    const J = { handlers: {}, ready: false };
    J.name = h('input', { class: 'input', id: 'join-name', maxlength: '16', autocomplete: 'nickname', placeholder: 'Your name', spellcheck: 'false', enterkeyhint: 'next' });
    J.code = h('input', {
      class: 'input input--code', id: 'join-code', maxlength: '5', autocomplete: 'off', autocapitalize: 'characters',
      spellcheck: 'false', placeholder: 'ABCDE', inputmode: 'text', enterkeyhint: 'go', 'aria-describedby': 'join-code-hint',
    });
    const err = h('p', { class: 'form-error', role: 'alert', hidden: true });
    const go = h('button', { type: 'submit', class: 'btn btn--gold btn--lg btn--block' }, 'Join room');
    const form = h('form', { class: 'join__form card-sec', novalidate: true },
      field(h('label', { for: 'join-name' }, 'Your name'), identity(this.settings, J.name)),
      field(h('label', { for: 'join-code' }, 'Room code'), J.code),
      h('p', { class: 'field__note', id: 'join-code-hint' }, 'Five letters or numbers. Opening the host’s invite link fills this in for you.'),
      err, go);
    const connText = h('p', { class: 'join__conn-text' }, 'Connecting…');
    const conn = h('div', { class: 'join__conn card-sec', hidden: true },
      h('span', { class: 'spinner spinner--lg', 'aria-hidden': 'true' }), connText,
      h('button', { type: 'button', class: 'btn btn--ghost', onclick: () => { J.handlers.onCancel?.(); J.reset(); } }, 'Cancel'));
    const roomCode = h('span', { class: 'join__room' });
    const info = h('p', { class: 'join__info', hidden: true });
    const list = h('ul', { class: 'players', 'aria-label': 'Players in the room' });
    const readyBtn = h('button', { type: 'button', class: 'btn btn--felt btn--lg btn--block', 'aria-pressed': 'false' }, 'I’m ready');
    readyBtn.addEventListener('click', () => { J.ctl.setReady(!J.ready); J.handlers.onReady?.(J.ready); });
    const joined = h('div', { class: 'join__joined', hidden: true },
      h('section', { class: 'card-sec join__welcome' },
        h('p', { class: 'eyebrow' }, 'You’re in'), h('p', { class: 'join__title' }, 'Room ', roomCode),
        h('p', { class: 'join__wait' }, h('span', { class: 'spinner', 'aria-hidden': 'true' }), 'Waiting for the host to start the game…'),
        info),
      h('section', { class: 'card-sec' }, h('h3', { class: 'card-sec__title' }, 'Players'), list),
      readyBtn,
      h('button', { type: 'button', class: 'btn btn--ghost btn--block', onclick: () => { J.handlers.onLeave?.(); J.reset(); } }, 'Leave room'));

    J.validate = () => {
      const code = normaliseCode(J.code.value);
      if (J.code.value !== code) J.code.value = code;
      go.disabled = !(J.name.value.trim() && /^[A-Z0-9]{5}$/.test(code));
    };
    J.name.addEventListener('input', J.validate);
    J.code.addEventListener('input', J.validate);
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      J.validate();
      if (go.disabled) return;
      const name = J.name.value.trim().slice(0, 16);
      this.settings.set({ playerName: name });
      err.hidden = true;
      J.handlers.onJoin?.({ name, code: J.code.value });
      this.emit('join', { name, code: J.code.value });
    });
    J.setState = (s) => {
      this.screens.join.dataset.state = s;
      form.hidden = s !== 'form';
      conn.hidden = s !== 'connecting';
      joined.hidden = s !== 'joined';
    };
    J.reset = () => { J.ready = false; readyBtn.setAttribute('aria-pressed', 'false'); readyBtn.textContent = 'I’m ready'; err.hidden = true; J.setState('form'); };
    const renderPlayers = (players = []) => setChildren(list, players.map((p) => h('li', { class: `player${p.connected === false ? ' is-away' : ''}` },
      h('span', { class: 'player__avatar', 'aria-hidden': 'true' }, (p.name || '?').charAt(0).toUpperCase()),
      h('span', { class: 'player__name' }, p.name, p.isHost ? h('span', { class: 'tag tag--gold' }, 'Host') : null, p.isYou ? h('span', { class: 'tag' }, 'You') : null),
      h('span', { class: `player__ready ${p.ready || p.isHost ? 'is-ready' : ''}` }, p.connected === false ? 'Disconnected' : (p.ready || p.isHost ? 'Ready' : 'Not ready')))));

    J.ctl = {
      setConnecting: (text) => { connText.textContent = text || `Connecting to room ${J.code.value}…`; J.setState('connecting'); },
      setError: (message) => { err.textContent = message; err.hidden = false; J.setState('form'); },
      setJoined: ({ roomCode: rc, players } = {}) => { roomCode.textContent = rc || J.code.value; renderPlayers(players); J.setState('joined'); },
      setPlayers: (players) => renderPlayers(players),
      /** Waiting room: one line about the game the host prepared (NET), e.g. "SC · Day 1A · 6-max · 3 bots". */
      setInfo: (text) => { info.textContent = text || ''; info.hidden = !text; },
      setReady: (v) => {
        J.ready = !!v;
        readyBtn.setAttribute('aria-pressed', String(J.ready));
        readyBtn.textContent = J.ready ? 'Ready ✓ (tap to undo)' : 'I’m ready';
        readyBtn.classList.toggle('is-on', J.ready);
      },
      reset: () => J.reset(),
      close: () => {},
    };

    const back = () => { J.handlers.onCancel?.(); this.emit('back', 'join'); };
    setChildren(this.screens.join,
      topbar('Join a table', back),
      h('div', { class: 'screen__scroll' }, h('div', { class: 'screen__inner join' },
        h('div', { class: 'join__intro' },
          h('span', { class: 'join__icon', html: iconSvg('join', { size: 28 }) }),
          h('p', null, 'Join a table hosted by a friend. Everyone plays in their own browser; the host runs the game.')),
        form, conn, joined)));
    this._join = J;
    J.setState('form');
  }

  destroy() {}
}

/**
 * The saved game's format for the home screen's Resume card. The festival preset names are shortened to "SC · …"
 * by describeSave() (js/app/save.js); the start screen carries no festival branding (change 0017), so the "SC · "
 * prefix is dropped there: "SC · Day 1C Turbo" -> "Day 1C Turbo". Other names ("Main Event · Day 2") are kept.
 */
export function resumeFormat(title) {
  return String(title || '').replace(/^SC · /, '').replace(/^Somuchpoker Championship(?: - | · )/, '');
}

export function normaliseCode(s) {
  return String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 5);
}
