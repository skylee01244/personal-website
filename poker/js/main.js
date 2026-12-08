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

function goHost() {
  const lobby = ui.lobby.showHostLobby({
    onBack: () => { hostRoom?.close?.(); hostRoom = null; goHome(); },
    onStart: (config) => startGame(config),
    onKick: (player) => hostRoom?.kick?.(player.id),
    onChange: (config) => hostRoom?.updateLobby?.(config),
  });
  setupHostRoom(lobby);
}

function goJoin(prefill = {}) {
  const join = ui.lobby.showJoin({
    onJoin: ({ name, code }) => joinRoom(join, { name, code }),
    onCancel: () => { clientRoom?.close?.(); clientRoom = null; goHome(); },
    onReady: (ready) => clientRoom?.setReady?.(ready),
    onLeave: () => { clientRoom?.close?.(); clientRoom = null; },
  }, prefill);
}

// ---------------------------------------------------------------- INTEGRATION HOOKS

/**
 * INTEGRATION HOOK: start a game.
 * js/app/controller.js (INTEGRATION owner) should export:
 *     export async function startGame({ ui, config, structures }) -> { destroy() }   (preferred)
 * or  export class GameController { constructor({ renderer, ui, mode, config, transport }); start(); destroy() }
 * config is the object produced by the lobby (see change/0004-ui-shell.md, "Config objects").
 */
async function startGame(config) {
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
      const onExit = () => { controller = null; ui.resetGame(); goHome(); };
      controller = await mod.startGame({ ui, config, structures: structures.module, onExit });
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
}

ui.on('leave', () => {
  try { controller?.destroy?.(); } catch (err) { console.error(err); }
  controller = null;
  ui.resetGame();
  goHome();
});

let hostRoom = null;
let clientRoom = null;

/**
 * INTEGRATION HOOK (NET): create a room and keep the host lobby updated.
 * Replace the placeholder with js/net: create the PeerJS room, then call
 *   lobby.setRoom(code), lobby.setStatus('Online — waiting for friends', 'ok'), lobby.setPlayers([...]) on every change.
 */
function setupHostRoom(lobby) {
  const code = randomRoomCode();
  lobby.setRoom(code);
  lobby.setPlayers([{ id: 'host', name: ui.settings.value('playerName') || 'You', isHost: true, isYou: true, ready: true, connected: true }]);
  lobby.setStatus('Offline preview — multiplayer networking is not connected yet', 'wait');
  hostRoom = null;
}

/**
 * INTEGRATION HOOK (NET): connect to a host. On success call join.setJoined({ roomCode, players }),
 * on failure join.setError(message). Keep the connection in `clientRoom` ({ close, setReady }).
 */
function joinRoom(join, { code }) {
  join.setConnecting(`Connecting to room ${code}…`);
  setTimeout(() => {
    if (ui.screen === 'join') join.setError('Multiplayer is not available in this build yet. It is coming soon!');
  }, 1200);
}

function randomRoomCode() {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const bytes = new Uint8Array(5);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => alphabet[b % alphabet.length]).join('');
}

// ---------------------------------------------------------------- boot

const params = new URLSearchParams(location.search);
const room = normaliseCode(params.get('room') || '');
if (room) goJoin({ code: room });
else goHome();
document.documentElement.classList.add('is-ready');
