import { cleanAvatar, DEFAULT_AVATAR } from '../config/avatar.js';
// User settings: persisted in localStorage under 'poker.settings.v1', with change events,
// plus the settings form used by both the Settings panel and the single-player setup screen.
import { Emitter, h, loadJSON, saveJSON, safeStorage } from './dom.js';
import { segmented, toggle, field } from './controls.js';

export const SETTINGS_KEY = 'poker.settings.v1';

/** Animation speeds offered in the UI. 0 means "instant" (skip animations). */
export const ANIM_SPEEDS = [0.5, 1, 1.5, 2, 3, 0];

export const DEFAULT_SETTINGS = Object.freeze({
  avatar: DEFAULT_AVATAR,
  playerName: '',         // last name used (lobby pre-fill); max 16 chars
  animSpeed: 1,           // 0.5 | 1 | 1.5 | 2 | 3, or 0 = instant
  fourColor: false,       // four-colour deck (renderer)
  sound: true,            // sound effects (renderer)
  reactions: true,        // emoji, animated throws and victory dances
  haptics: true,          // navigator.vibrate(10) when it is your turn
  confirmFold: true,      // ask before folding when checking is free
  showPotOdds: true,      // practice aid: pot odds on your turn
  showM: true,            // practice aid: M-ratio / BB stack readout on your turn
  showHints: false,       // practice aid: coach hints (equity, suggested action)
  sidePanel: true,        // desktop: keep the hand-history side panel open
  shotClock: false,       // live shot clock on your decisions: 30 s plus a 60 s time bank (js/app/controller.js)
  autoSkip: false,        // single player: skip (fast-forward) the rest of a hand as soon as you fold (QA-01)
});

const BOOL_KEYS = ['fourColor', 'sound', 'reactions', 'haptics', 'confirmFold', 'showPotOdds', 'showM', 'showHints', 'sidePanel', 'shotClock', 'autoSkip'];

/** Validate/normalise a (possibly partial or corrupt) settings object. */
export function normaliseSettings(input) {
  const src = input && typeof input === 'object' ? input : {};
  const out = { ...DEFAULT_SETTINGS };
  out.avatar = Object.freeze(cleanAvatar(src.avatar));
  if (typeof src.playerName === 'string') out.playerName = src.playerName.trim().slice(0, 16);
  if (ANIM_SPEEDS.includes(Number(src.animSpeed))) out.animSpeed = Number(src.animSpeed);
  for (const k of BOOL_KEYS) if (typeof src[k] === 'boolean') out[k] = src[k];
  return out;
}

export class Settings extends Emitter {
  /** @param {{ storage?: Storage|null, key?: string }} [opts] */
  constructor({ storage = safeStorage(), key = SETTINGS_KEY } = {}) {
    super();
    this.key = key;
    this.storage = storage;
    this._v = normaliseSettings(loadJSON(key, {}, storage));
  }

  /** A copy of the current settings. */
  get() { return { ...this._v }; }

  /** Read one value. */
  value(key) { return this._v[key]; }

  /** Merge a patch, validate, persist, and emit 'change' (settings, changedKeys) if anything changed. */
  set(patch) {
    const next = normaliseSettings({ ...this._v, ...patch });
    if (JSON.stringify(next.avatar) === JSON.stringify(this._v.avatar)) next.avatar = this._v.avatar;
    const changed = Object.keys(next).filter((k) => next[k] !== this._v[k]);
    if (!changed.length) return [];
    this._v = next;
    saveJSON(this.key, this._v, this.storage);
    this.emit('change', this.get(), changed);
    return changed;
  }

  reset() { return this.set({ ...DEFAULT_SETTINGS, playerName: this._v.playerName, avatar: this._v.avatar }); }

  /** Subscribe to changes: cb(settings, changedKeys). Returns an unsubscribe function. */
  onChange(cb) { return this.on('change', cb); }
}

const SPEED_OPTS = ANIM_SPEEDS.map((v) => ({ value: v, label: v === 0 ? 'Instant' : `${v}x` }));

/**
 * Build a settings form bound to a Settings store. Controls update the store immediately and
 * follow external changes (so the setup screen and the in-game panel stay in sync).
 * groups: which blocks to include: 'display', 'aids', 'table'.
 */
export function renderSettingsForm(settings, { groups = ['display', 'aids', 'table'] } = {}) {
  const s = settings.get();
  const controls = {};
  const bindToggle = (key, label, desc) => {
    controls[key] = toggle({ label, desc, checked: s[key], onChange: (v) => settings.set({ [key]: v }) });
    return controls[key];
  };

  const blocks = [];
  if (groups.includes('display')) {
    controls.animSpeed = segmented({
      name: 'Animation speed', options: SPEED_OPTS, value: s.animSpeed, cls: 'seg--compact',
      onChange: (v) => settings.set({ animSpeed: v }),
    });
    blocks.push(h('div', { class: 'form-block' },
      h('h4', { class: 'form-block__title' }, 'Table & animation'),
      field('Animation speed', controls.animSpeed),
      bindToggle('fourColor', 'Four-colour deck', 'Blue diamonds and green clubs'),
      bindToggle('sound', 'Sound effects'),
      bindToggle('reactions', 'Table reactions', 'Show emoji, throws and dances'),
      bindToggle('haptics', 'Vibrate on your turn', 'Phones that support it'),
      bindToggle('autoSkip', 'Auto-skip hands after I fold', 'Practice vs bots: the rest of the hand plays instantly'),
    ));
  }
  if (groups.includes('aids')) {
    blocks.push(h('div', { class: 'form-block' },
      h('h4', { class: 'form-block__title' }, 'Practice aids'),
      bindToggle('showPotOdds', 'Show pot odds', 'The price you are getting on a call'),
      bindToggle('showM', 'Show M-ratio & BB stack', 'Harrington M and effective big blinds'),
      bindToggle('showHints', 'Coach hints', 'Equity estimate and a suggested play'),
    ));
  }
  if (groups.includes('table')) {
    blocks.push(h('div', { class: 'form-block' },
      h('h4', { class: 'form-block__title' }, 'Controls'),
      bindToggle('confirmFold', 'Confirm folds when checking is free'),
      bindToggle('shotClock', 'Live shot clock', '30 s per decision plus a 60 s time bank; time out = check or fold'),
      bindToggle('sidePanel', 'Hand history side panel', 'Desktop and wide screens'),
    ));
  }

  const el = h('div', { class: 'settings-form' }, ...blocks);
  const off = settings.onChange((v) => {
    for (const [k, c] of Object.entries(controls)) {
      if (c.setChecked) c.setChecked(v[k]);
      else if (c.setValue) c.setValue(v[k]);
    }
  });
  el.dispose = off;
  return el;
}
