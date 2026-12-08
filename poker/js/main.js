// Bootstrap: build the UI, route ?room= links to the Join screen, wire the lobby navigation,
// and hand finished configs to the game controller (INTEGRATION HOOK below).
import { createUI } from './ui/index.js';
import { normaliseCode } from './ui/lobby.js';

/** Presets in display order (PRESET_ORDER when the module provides it). */
function ordered(presets, order) {
  const ids = Array.isArray(order) ? order : Object.keys(presets || {});
  return ids.map((id) => presets[id]).filter(Boolean);
}

/** Presets + blind ladders come from the engine's js/config/structures.js. */
async function loadStructures() {
  try {
    const mod = await import('./config/structures.js');
    if (mod && mod.PRESETS && typeof mod.levelsFor === 'function') {
      return { presets: ordered(mod.PRESETS, mod.PRESET_ORDER), levelsFor: mod.levelsFor, module: mod };
    }
  } catch (err) {
    console.warn('[poker] js/config/structures.js failed to load; using the UI fallback copy of the presets.', err?.message || err);
  }
  // Safety net only (a verbatim copy of structures.js with renamed exports): keeps the lobby usable.
  const fb = await import('./ui/fallback-presets.js');
  return { presets: ordered(fb.FALLBACK_PRESETS, fb.FALLBACK_PRESET_ORDER), levelsFor: fb.fallbackLevelsFor, module: null };
}

const structures = await loadStructures();
const ui = createUI(document.getElementById('app'), { presets: structures.presets, levelsFor: structures.levelsFor });
window.__pokerUI = ui; // handy for debugging in the console

let controller = null;

// ---------------------------------------------------------------- navigation

async function goHome() {
  const mode = await ui.lobby.showHome();
  if (mode === 'single') return goSingle();
  if (mode === 'host') return goHost();
  if (mode === 'join') return goJoin();
  return undefined;
}

async function goSingle() {
  const config = await ui.lobby.showSingleSetup();
  if (!config) return goHome();
  return startGame(config);
}

// ---------------------------------------------------------------- multiplayer (NET, change 0007)
// js/net/ui.js (and the vendored PeerJS it loads) is only fetched when someone hosts or joins.

let hostRoom = null;
let clientRoom = null;

async function loadNet() {
  ui.setBusy('Loading multiplayer…');
  try {
    return await import('./net/ui.js');
  } catch (err) {
    console.error('[poker] multiplayer failed to load', err);
    await ui.overlays.alert({ title: 'Multiplayer unavailable', message: 'Could not load the multiplayer module. Check your connection and reload the page.' });
    return null;
  } finally {
    ui.setBusy(null);
  }
}

async function goHost() {
  const net = await loadNet();
  if (!net) return goHome();
  hostRoom = new net.HostRoom({
    ui, startGame,
    goHome: () => { hostRoom = null; controller = null; ui.resetGame(); goHome(); },
    setController: (c) => { controller = c; },
  });
  hostRoom.open();
  return undefined;
}

async function goJoin(prefill = {}) {
  const net = await loadNet();
  if (!net) return goHome();
  clientRoom = new net.ClientRoom({
    ui,
    goHome: () => { clientRoom = null; controller = null; goHome(); },
    setController: (c) => { controller = c; },
  });
  clientRoom.open(prefill);
  return undefined;
}

// ---------------------------------------------------------------- INTEGRATION HOOKS

/**
 * INTEGRATION HOOK: start a game.
 * js/app/controller.js (INTEGRATION owner) should export:
 *     export async function startGame({ ui, config, structures }) -> { destroy() }   (preferred)
 * or  export class GameController { constructor({ renderer, ui, mode, config, transport }); start(); destroy() }
 * config is the object produced by the lobby (see change/0004-ui-shell.md, "Config objects").
 * extra (NET host, js/net/ui.js): { createController, sessionHooks, onExit } passed through to the controller's
 * startGame. Returns the running game handle ({ destroy }), also kept in `controller` for "Leave table".
 */
async function startGame(config, extra = {}) {
  ui.resetGame();
  ui.showScreen('game');
  ui.setGameInfo({
    preset: config.preset, seatCount: config.seatCount, entries: config.fieldSize,
    format: config.format, pace: config.pace,
  });
  ui.actionbar.setIdle('Shuffling up and dealing…');
  ui.setBusy('Loading the table…');
  try {
    const mod = await import('./app/controller.js');
    ui.setBusy(null);
    if (typeof mod.startGame === 'function') {
      // onExit: the game asks to go back to the lobby itself (results "Back to lobby", error overlay).
      const onExit = () => { controller = null; ui.resetGame(); if (extra.onExit) extra.onExit(); else goHome(); };
      controller = await mod.startGame({
        ui, config, structures: structures.module, onExit,
        createController: extra.createController || null, sessionHooks: extra.sessionHooks || null,
      });
      return controller;
    } else if (typeof mod.GameController === 'function') {
      controller = new mod.GameController({ ui, config, mode: config.kind === 'host' ? 'host' : 'single' });
      controller.start?.();
    } else {
      throw new Error('js/app/controller.js exports neither startGame nor GameController');
    }
  } catch (err) {
    ui.setBusy(null);
    console.info('[poker] Game controller not available yet:', err?.message || err);
    ui.actionbar.setIdle('Game engine integration pending');
    const choice = await ui.overlays.notice({
      icon: 'spade',
      title: 'Game engine integration pending',
      message: 'The lobby, table layout and controls are ready, but the poker engine has not been connected to this build yet. Check back soon!',
      actions: [{ label: 'Back to lobby', value: 'lobby', kind: 'gold' }, { label: 'Look around the table', value: 'stay', kind: 'ghost' }],
    });
    if (choice !== 'stay') { ui.showScreen('home'); goHome(); }
  }
  return null;
}

// "Leave table" (menu). For a host this ends the game for everyone; for a friend it leaves the room
// (their seat keeps checking/folding).
ui.on('leave', () => {
  try { controller?.destroy?.(); } catch (err) { console.error(err); }
  controller = null;
  if (hostRoom) { hostRoom.close('host-left'); hostRoom = null; }
  if (clientRoom) { clientRoom.leave(); clientRoom = null; }
  ui.resetGame();
  goHome();
});

// ---------------------------------------------------------------- boot

const params = new URLSearchParams(location.search);
const room = normaliseCode(params.get('room') || '');
if (room) goJoin({ code: room });
else goHome();
document.documentElement.classList.add('is-ready');
