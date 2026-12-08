// Saved single-player tournament (QA-05, change/0011-qa-fixes-app-ui.md "Save format").
//
// iOS discards background tabs and a reload used to lose the whole tournament. The controller snapshots the
// game to localStorage at every hand end (a safe point between hands: GameController#snapshotState) and the
// home screen offers "Resume tournament". This module owns the storage key, the format version, validation
// and the small helpers shared by js/main.js (home screen) and js/app/controller.js (save / restore).
//
// Format (JSON, key SAVE_KEY):
//   { v: SAVE_VERSION, app: SAVE_APP, kind: 'single', savedAt,
//     config: lobby config without the preset object (presetId stays; main.js re-attaches the preset),
//     meta:   { presetName, levelIndex, sb, bb, ante, playersLeft, totalEntries, heroStack, heroName, handNo },
//     game:   GameController#snapshotState().game }
// A save with another version, another app marker or a broken shape is discarded (loadSave -> status).
import { createRng } from '../engine/rng.js';

export const SAVE_KEY = 'poker.save.v1';
export const SAVE_VERSION = 1;
export const SAVE_APP = 'incheon-poker-practice';
/** Hands of hand history kept in a save (newest last). */
export const SAVE_HISTORY_CAP = 30;

/** localStorage, or null (private modes, Node). */
export function defaultStorage() {
  try {
    const s = globalThis.localStorage;
    if (!s) return null;
    const k = '__poker_probe__';
    s.setItem(k, '1');
    s.removeItem(k);
    return s;
  } catch {
    return null;
  }
}

/**
 * Read the save. Returns { status: 'none'|'ok'|'incompatible'|'corrupt', save?, reason? }. An incompatible
 * or corrupt save is left in place: call clearSave() (main.js does, with a toast).
 */
export function loadSave(storage = defaultStorage()) {
  if (!storage) return { status: 'none' };
  let raw = null;
  try { raw = storage.getItem(SAVE_KEY); } catch { return { status: 'none' }; }
  if (raw == null) return { status: 'none' };
  let save;
  try { save = JSON.parse(raw); } catch { return { status: 'corrupt', reason: 'not JSON' }; }
  const why = validateSave(save);
  if (why === 'version') return { status: 'incompatible', reason: `format ${save && save.v} (this build reads ${SAVE_VERSION})` };
  if (why) return { status: 'corrupt', reason: why };
  return { status: 'ok', save };
}

/** null when the save looks resumable, otherwise a short reason ('version' for another format version). */
export function validateSave(s) {
  if (!s || typeof s !== 'object') return 'not an object';
  if (s.app !== SAVE_APP) return 'version';
  if (s.v !== SAVE_VERSION) return 'version';
  if (s.kind !== 'single') return 'not a single-player game';
  const g = s.game;
  if (!g || typeof g !== 'object') return 'no game';
  if (!g.table || !g.td || !Array.isArray(g.table.seats)) return 'no table or director';
  if (g.table.inProgress) return 'saved mid-hand';
  if (!Number.isInteger(g.heroSeat) || !g.table.seats[g.heroSeat] || g.table.seats[g.heroSeat].id !== g.heroPlayerId) return 'hero not seated';
  if (g.td.ended) return 'tournament already over';
  if (!s.config || typeof s.config !== 'object' || !(s.config.presetId || (s.config.td && s.config.td.preset))) return 'no config';
  return null;
}

/** Write a save (adds the envelope). Returns true on success; storage errors (quota) are logged once. */
let warned = false;
export function writeSave(data, storage = defaultStorage()) {
  if (!storage || !data) return false;
  try {
    storage.setItem(SAVE_KEY, JSON.stringify({ v: SAVE_VERSION, app: SAVE_APP, kind: 'single', savedAt: Date.now(), ...data }));
    return true;
  } catch (err) {
    if (!warned) { warned = true; console.warn('[poker] could not save the tournament (storage full or blocked)', err && err.message); }
    return false;
  }
}

export function clearSave(storage = defaultStorage()) {
  try { storage && storage.removeItem(SAVE_KEY); } catch { /* ignore */ }
}

/** The saveStore a GameController takes: { save(data), clear() }. */
export function makeSaveStore(storage = defaultStorage()) {
  return { save: (data) => writeSave(data, storage), clear: () => clearSave(storage) };
}

/** Text for the home screen's resume card: { title, detail, ago }. */
export function describeSave(save, now = Date.now()) {
  const m = (save && save.meta) || {};
  const num = (n) => (Number.isFinite(n) ? n.toLocaleString('en-US') : '–');
  const parts = [];
  if (Number.isFinite(m.levelIndex)) parts.push(`Level ${m.levelIndex}`);
  if (Number.isFinite(m.playersLeft)) parts.push(`${num(m.playersLeft)} players left`);
  if (Number.isFinite(m.heroStack)) parts.push(`your stack ${num(m.heroStack)}`);
  const mins = save && save.savedAt ? Math.max(0, Math.round((now - save.savedAt) / 60000)) : null;
  let ago = '';
  if (mins != null) ago = mins < 1 ? 'saved just now' : mins < 60 ? `saved ${mins} min ago` : mins < 48 * 60 ? `saved ${Math.round(mins / 60)} h ago` : `saved ${Math.round(mins / 1440)} days ago`;
  const title = String(m.presetName || 'Tournament').replace('Somuchpoker Championship', 'SC').replace(' - ', ' · ');
  return { title, detail: parts.join(', '), ago };
}

/** { seed, state } of an engine RNG (js/engine/rng.js getState), or null. */
export function rngSave(rng) {
  return rng && typeof rng.getState === 'function' ? { seed: rng.seed, state: rng.getState() } : null;
}

/** The RNG saved by rngSave: same seed, same position (fork counter and the normal() spare included). */
export function rngLoad(s) {
  if (!s || s.seed === undefined || s.seed === null) throw new Error('rngLoad: no saved RNG');
  const r = trackedRng(createRng(s.seed));
  if (Array.isArray(s.state)) r.setState(s.state);
  return r;
}

/**
 * An engine RNG whose whole state can be saved. createRng()'s getState() covers the sfc32 words and the
 * fork counter but not the Gaussian spare that normal() caches between calls, so a game saved between two
 * normal() calls would continue differently. This wrapper delegates everything to the engine RNG but runs
 * normal() itself (the same Marsaglia polar method, drawing the same next() values, so the numbers are
 * identical) and keeps the spare in getState()[5]. Forks are wrapped too. Used for every RNG the controller
 * creates (table, director + field, seats, bots).
 */
export function trackedRng(inner) {
  if (!inner || inner.__tracked) return inner;
  let spare = null;
  const w = {
    __tracked: true,
    get seed() { return inner.seed; },
    next: () => inner.next(),
    int: (n) => inner.int(n),
    pick: (arr) => inner.pick(arr),
    shuffle: (arr) => inner.shuffle(arr),
    float: (min, max) => inner.float(min, max),
    chance: (p) => inner.chance(p),
    normal(mean = 0, sd = 1) {
      if (spare !== null) {
        const v = spare;
        spare = null;
        return mean + sd * v;
      }
      let u, v, s;
      do {
        u = inner.next() * 2 - 1;
        v = inner.next() * 2 - 1;
        s = u * u + v * v;
      } while (s >= 1 || s === 0);
      const m = Math.sqrt((-2 * Math.log(s)) / s);
      spare = v * m;
      return mean + sd * u * m;
    },
    fork: (label) => trackedRng(inner.fork(label)),
    getState: () => [...inner.getState().slice(0, 5), spare],
    setState(st) {
      inner.setState(st);
      spare = Array.isArray(st) && typeof st[5] === 'number' && Number.isFinite(st[5]) ? st[5] : null;
    },
  };
  return w;
}
