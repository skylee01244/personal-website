// UI shell facade. createUI(root) builds every screen, panel and overlay into `root` and returns one object
// that the GameController (js/app/controller.js) drives. The full API is documented in change/0004-ui-shell.md.
import { h, Emitter, copyText } from './dom.js';
import { iconSvg } from './icons.js';
import { Settings, renderSettingsForm } from './settings.js';
import { Panels } from './sheet.js';
import { Hud } from './hud.js';
import { ActionBar } from './actionbar.js';
import { HandHistory } from './history.js';
import { InfoPanel } from './info.js';
import { Overlays } from './overlays.js';
import { Coach } from './advice.js';
import { Lobby } from './lobby.js';
import { potOdds } from './betsizing.js';
import { mRatio, bbValue, ordinal, krwCompact } from './format.js';

export { presetTitle, presetShortName, buildGameConfig } from './lobby.js';

export const SCREENS = Object.freeze(['home', 'setup', 'host', 'join', 'game', 'practice']);

/** Layouts where the hand-history side panel can be shown (keep in sync with css/styles.css). */
export const WIDE_MQ = '(min-width: 1100px) and (min-height: 600px)';

const SHORTCUTS = [
  ['F', 'Fold'], ['C', 'Check / call'], ['R', 'Bet / raise (opens sizing)'], ['A', 'All-in (opens sizing at max)'],
  ['Enter', 'Confirm bet size'], ['Esc', 'Cancel sizing / close panel'], ['← → ↑ ↓', 'Adjust size (Shift = ½ BB+)'],
  ['PgUp / PgDn', '±5 BB'], ['1 – 5', 'Quick sizes'], ['S', 'Skip the rest of a hand you are out of'],
];

/**
 * Build the UI.
 * @param {HTMLElement} root  container (index.html uses <div id="app">)
 * @param {object} [opts]
 * @param {object|object[]} [opts.presets]  PRESETS from js/config/structures.js
 * @param {(preset) => object[]} [opts.levelsFor]  levelsFor from js/config/structures.js (used for the info panel)
 * @param {Settings} [opts.settings]  inject a Settings store (tests); default reads localStorage 'poker.settings.v1'
 */
export function createUI(root, { presets = {}, levelsFor = null, settings: injected } = {}) {
  const bus = new Emitter();
  const settings = injected || new Settings();
  root.classList.add('app');
  root.replaceChildren();

  // ------------------------------------------------------------------ skeleton
  const screens = Object.fromEntries(SCREENS.map((n) => [n, h('section', {
    class: `screen screen--${n}`, dataset: { screen: n }, 'aria-hidden': 'true',
  })]));
  const panelLayer = h('div', { class: 'panel-layer' });
  const modalLayer = h('div', { class: 'modal-layer' });
  const toastRegion = h('div', { class: 'toasts', 'aria-live': 'polite', 'aria-atomic': 'false' });
  const srRegion = h('div', { class: 'sr-only', 'aria-live': 'polite', 'aria-atomic': 'true' });
  const busyEl = h('div', { class: 'busy', hidden: true, role: 'status', 'aria-live': 'polite' });
  root.append(...Object.values(screens), panelLayer, modalLayer, toastRegion, srRegion, busyEl);

  // ------------------------------------------------------------------ modules
  const canvas = h('canvas', { id: 'table', class: 'table-canvas', role: 'img', 'aria-label': 'Poker table' });
  const stageOverlay = h('div', { class: 'stage__overlay' });
  const stage = h('div', { class: 'stage' }, canvas, stageOverlay);

  const overlays = new Overlays({ modalLayer, toastRegion, stageOverlay, srRegion, busyEl });
  const panels = new Panels(panelLayer);
  const hud = new Hud();
  const history = new HandHistory();
  const info = new InfoPanel();
  const advice = new Coach();
  const actionbar = new ActionBar({
    confirm: (o) => overlays.confirm(o),
    isBlocked: () => overlays.modalOpen || !!panels.current || currentScreen !== 'game',
    announce: (t) => overlays.announce(t),
  });
  // The coach and the aids pills share the bottom-left corner of the table (QA-03): the coach stacks above
  // the pills as one more (expandable) line, clear of the hero's cards, which sit at and right of the
  // bottom centre. On wide screens the same stack is the bubble above the pills row.
  stageOverlay.append(h('div', { class: 'aidstack' }, advice.el, advice.aidsEl));

  // Side panel (wide layouts): live hand history.
  const sideBody = h('div', { class: 'sidepanel__body' });
  const side = h('aside', { class: 'sidepanel', 'aria-label': 'Hand history' },
    h('header', { class: 'sidepanel__head' }, h('h2', null, 'Hand history'),
      h('button', { type: 'button', class: 'icon-btn', 'aria-label': 'Hide side panel', title: 'Hide side panel', html: iconSvg('close', { size: 18 }), onclick: () => settings.set({ sidePanel: false }) })),
    sideBody);
  history.mount(sideBody);

  // the coach's phone bottom sheet (F-07) sits with the action bar, above it, with its tap-outside scrim
  screens.game.append(hud.el, stage, side, actionbar.el, actionbar.sheetEl, advice.scrimEl, advice.sheetEl);
  screens.game.classList.add('game');

  // F-07: what the coach (pill stack and sheet) must not cover, in viewport px: the table's seats as reported by
  // the game view (canvas px: opponents' name plates and heads, the hero's cards; see LocalView#tableKeepOuts),
  // plus the HUD (it shares the landscape column with the sheet).
  let keepOutProvider = null;
  advice.setKeepOut(() => {
    const out = [];
    let rects = [];
    try { rects = (keepOutProvider && keepOutProvider()) || []; } catch (err) { console.warn('[poker] keep-outs failed', err); }
    if (rects.length) {
      const cv = canvas.getBoundingClientRect();
      for (const R of rects) out.push({ kind: R.kind, x0: cv.left + R.x0, x1: cv.left + R.x1, y0: cv.top + R.y0, y1: cv.top + R.y1 });
    }
    const hb = hud.el.getBoundingClientRect();
    if (hb.width > 0 && hb.height > 0) out.push({ kind: 'hud', x0: hb.left, x1: hb.right, y0: hb.top, y1: hb.bottom });
    return out;
  });

  // ------------------------------------------------------------------ panels
  const pStatus = panels.create('panel-status', 'Tournament status');
  pStatus.body.append(hud.details);

  const pHistory = panels.create('panel-history', 'Hand history');
  const copyHist = h('button', { type: 'button', class: 'btn btn--ghost btn--sm', html: `${iconSvg('copy', { size: 16 })}<span>Copy</span>` });
  copyHist.addEventListener('click', async () => {
    const ok = await copyText(history.toText());
    overlays.toast(ok ? 'Hand history copied' : 'Copy failed', { kind: ok ? 'success' : 'warn' });
  });
  pHistory.extra.append(copyHist);
  history.mount(pHistory.body);

  const pInfo = panels.create('panel-info', 'Tournament info', { cls: 'sheet--wide' });
  pInfo.body.append(info.el);

  const pSettings = panels.create('panel-settings', 'Settings');
  pSettings.body.append(
    renderSettingsForm(settings),
    h('div', { class: 'form-block shortcuts' },
      h('h4', { class: 'form-block__title' }, 'Keyboard shortcuts'),
      h('dl', { class: 'kbd-list' }, SHORTCUTS.map(([k, v]) => h('div', null, h('dt', null, h('kbd', null, k)), h('dd', null, v))))),
    h('button', { type: 'button', class: 'btn btn--ghost btn--block', onclick: () => { settings.reset(); overlays.toast('Settings reset to defaults'); } }, 'Reset to defaults'));

  const pMenu = panels.create('panel-menu', 'Menu', { cls: 'sheet--menu' });
  const menuItem = (ico, label, onclick, cls = '') => h('button', { type: 'button', class: `menu-item ${cls}`, onclick },
    h('span', { class: 'menu-item__icon', html: iconSvg(ico, { size: 20 }) }), h('span', null, label),
    h('span', { class: 'menu-item__chev', html: iconSvg('chevron', { size: 18 }) }));
  pMenu.body.append(h('nav', { class: 'menu' },
    menuItem('stack', 'Tournament status', () => openPanel('status')),
    menuItem('info', 'Tournament info', () => openPanel('info')),
    menuItem('history', 'Hand history', () => openPanel('history')),
    menuItem('settings', 'Settings', () => openPanel('settings')),
    menuItem('exit', 'Leave table', () => requestLeave(), 'menu-item--danger')));

  const PANEL_IDS = { status: 'panel-status', history: 'panel-history', info: 'panel-info', settings: 'panel-settings', menu: 'panel-menu' };
  function openPanel(name) {
    if (name === 'info') info.showTab(info.tab);
    panels.open(PANEL_IDS[name] || name);
  }
  function closePanel() { panels.close(); }
  function togglePanel(name) { panels.toggle(PANEL_IDS[name] || name); }
  panels.on('open', (id) => bus.emit('panel', Object.keys(PANEL_IDS).find((k) => PANEL_IDS[k] === id) || id, true));
  panels.on('close', (id) => bus.emit('panel', Object.keys(PANEL_IDS).find((k) => PANEL_IDS[k] === id) || id, false));

  async function requestLeave() {
    const ok = await overlays.confirm({
      title: 'Leave the table?', message: 'Your tournament will end. You can start a new one from the lobby.',
      okText: 'Leave table', cancelText: 'Stay', danger: true,
    });
    if (!ok) return;
    panels.close();
    bus.emit('leave');
  }

  // ------------------------------------------------------------------ wiring
  hud.on('expand', () => openPanel('status'));
  hud.on('payouts', () => { info.showTab('payouts'); openPanel('info'); });
  hud.on('tool', (name) => {
    if (name === 'history' && matchMedia(WIDE_MQ).matches) {
      settings.set({ sidePanel: !settings.value('sidePanel') });
      return;
    }
    openPanel(name);
  });

  actionbar.on('prompt', ({ legal, ctx }) => {
    const level = ctx.level || hud.data.level;
    advice.showAids({
      potOdds: potOdds(legal) ?? undefined,
      bb: bbValue(legal.stack, ctx.bb || legal.bigBlind) ?? undefined,
      mRatio: Number.isFinite(ctx.mRatio) ? ctx.mRatio : (level ? mRatio(legal.stack, level, { anteType: hud.opts.anteType }) ?? undefined : undefined),
    });
  });
  actionbar.on('state', (s) => {
    screens.game.dataset.bar = s;
    if (s === 'idle' || s === 'pre') { advice.hideAids(); advice.hide(); }
    if (s === 'size') advice.toggle(false); // the bet sheet replaces the coach sheet
    // F-06: while the hero has a live hand (pre-actions, the decision, the bet sheet) stage banners dock into
    // the HUD band instead of covering the table
    overlays.setHeroInHand(s !== 'idle');
  });

  const applySettings = (s) => {
    actionbar.setOptions({ haptics: s.haptics, confirmFold: s.confirmFold });
    advice.setOptions({ showPotOdds: s.showPotOdds, showM: s.showM, showHints: s.showHints });
    hud.setOptions({ showM: s.showM });
    root.classList.toggle('no-sidepanel', !s.sidePanel);
  };
  applySettings(settings.get());
  settings.onChange((s, changed) => { applySettings(s); bus.emit('settings', s, changed); });

  // ------------------------------------------------------------------ lobby
  const lobby = new Lobby({
    screens, presets, settings, overlays,
    showScreen: (n) => showScreen(n),
    openPanel: (n) => openPanel(n),
  });
  // Home "Tournament info": show the default preset's structure.
  const firstPreset = Array.isArray(presets) ? presets[0] : Object.values(presets || {})[0];

  // ------------------------------------------------------------------ screens & sizing
  let currentScreen = null;
  const stopGesture = (e) => e.preventDefault();
  function showScreen(name) {
    if (!screens[name] || name === currentScreen) return;
    if (name === 'home' && firstPreset) {
      info.setData({ preset: firstPreset, levels: safeLevels(levelsFor, firstPreset), levelIndex: null,
        payouts: [], paidPlaces: null, prizePool: null, entries: null, format: null, pace: null, seatCount: null });
      info.showTab('event');
    }
    const prev = currentScreen;
    currentScreen = name;
    for (const [n, el] of Object.entries(screens)) {
      const on = n === name;
      el.classList.toggle('is-active', on);
      el.setAttribute('aria-hidden', String(!on));
      el.inert = !on;
    }
    root.dataset.screen = name;
    document.documentElement.classList.toggle('is-game', name === 'game');
    if (name === 'game') document.addEventListener('gesturestart', stopGesture, { passive: false });
    else document.removeEventListener('gesturestart', stopGesture);
    panels.close();
    screens[name].querySelector('.screen__scroll')?.scrollTo?.(0, 0);
    bus.emit('screen', name, prev);
  }
  stage.addEventListener('dblclick', (e) => e.preventDefault());

  // iOS / iPadOS (change 0018): the app is one fixed, non-scrolling page, but when the on-screen keyboard opens
  // (the bet amount, a name, the room code) Safari scrolls the page to keep the field in view, and it does not
  // always scroll back when the keyboard closes: the HUD, the table and every tap target would stay shifted up.
  // Once nothing editable has focus, put the page back.
  const isEditable = (el) => !!el && (el.isContentEditable || (el.tagName === 'INPUT' && !/^(range|checkbox|radio|button|submit)$/.test(el.type)) || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT');
  const unshift = () => setTimeout(() => {
    if (isEditable(document.activeElement)) return;
    // a reader who pinch-zoomed the lobby pans the zoomed view: leave that alone
    if (window.visualViewport && window.visualViewport.scale > 1.01) return;
    if (window.scrollX || window.scrollY) window.scrollTo(0, 0);
  }, 80);
  root.addEventListener('focusout', unshift);
  window.visualViewport?.addEventListener('resize', unshift);

  const resizeCbs = new Set();
  let lastSize = { width: 0, height: 0, dpr: 1 };
  let rafPending = false;
  const ro = new ResizeObserver(() => {
    if (rafPending) return;
    rafPending = true;
    requestAnimationFrame(() => {
      rafPending = false;
      const r = stage.getBoundingClientRect();
      lastSize = { width: Math.round(r.width), height: Math.round(r.height), dpr: window.devicePixelRatio || 1 };
      root.style.setProperty('--hud-h', `${Math.round(hud.el.getBoundingClientRect().height)}px`);
      root.style.setProperty('--bar-h', `${Math.round(actionbar.el.getBoundingClientRect().height)}px`);
      if (lastSize.width && lastSize.height) for (const cb of resizeCbs) { try { cb(lastSize); } catch (err) { console.error(err); } }
      advice.refit(); // the seats moved: re-fit the coach stack (after the renderer's own resize callback)
    });
  });
  ro.observe(stage);
  ro.observe(hud.el);
  ro.observe(actionbar.el);

  /** Subscribe to canvas-container size changes: cb({ width, height, dpr }) (CSS px). Returns an unsubscribe. */
  function onCanvasResize(cb) {
    resizeCbs.add(cb);
    if (lastSize.width && lastSize.height) requestAnimationFrame(() => resizeCbs.has(cb) && cb(lastSize));
    return () => resizeCbs.delete(cb);
  }

  // ------------------------------------------------------------------ facade
  const ui = {
    root, settings, lobby, hud, actionbar, history, info, overlays, advice, panels,

    /** The table canvas (#table). Its CSS size fills the stage; the renderer handles DPR. */
    getCanvas: () => canvas,
    /** The element that contains the canvas (and the stage overlay). */
    getStage: () => stage,
    onCanvasResize,

    /** 'home' | 'setup' | 'host' | 'join' | 'game' */
    showScreen,
    get screen() { return currentScreen; },

    /** Full-screen spinner with text; setBusy(null) hides it. */
    setBusy: (text) => overlays.busy(text),

    /**
     * F-07: `fn()` -> rects in canvas CSS px ({ x0, y0, x1, y1, kind }) that the coach pill stack and its sheet
     * must keep clear of (the game view passes the seats' name plates, heads and the hero's cards). null clears.
     * Returns an unregister function (only clears if `fn` is still the current provider).
     */
    setKeepOutProvider(fn) {
      keepOutProvider = typeof fn === 'function' ? fn : null;
      advice.refit();
      return () => { if (keepOutProvider === fn) keepOutProvider = null; };
    },

    /** Panels: 'status' | 'history' | 'info' | 'settings' | 'menu' */
    openPanel, closePanel, togglePanel,

    /** Events: 'leave' (), 'screen' (name, prev), 'panel' (name, open), 'settings' (settings, changedKeys). */
    on: (type, cb) => bus.on(type, cb),

    /** Ask to leave the game (confirm dialog, then emits 'leave'). */
    requestLeave,

    /** Polite screen-reader announcement. */
    announce: (text) => overlays.announce(text),

    /**
     * Feed the info panel and HUD with the game's static data.
     * { preset, levels?, payouts?, prizePool?, paidPlaces?, entries?, levelIndex?, seatCount?, format?, pace? }
     * levels default to levelsFor(preset) when createUI got levelsFor.
     */
    setGameInfo(data = {}) {
      const d = { ...data };
      if (d.preset && !d.levels) d.levels = safeLevels(levelsFor, d.preset);
      info.setData(d);
      if (d.levels) hud.setLevels(d.levels);
      if (d.preset?.anteType) hud.setOptions({ anteType: d.preset.anteType });
    },

    /**
     * Present one TournamentDirector TEvent with the matching UI and resolve when it is done
     * (banners and the break overlay are awaited, toasts are not).
     * opts: { heroId, nextLevel (level after a levelUp/break), endsAt (clock-pace break end), autoContinue, summary }
     *   levelUp   -> level-up toast + info panel highlight
     *   break     -> break overlay (Continue button; countdown when endsAt is given)
     *   bubble / itm / finalTable -> stage banner
     *   bust      -> toast for opponents ("Mina Kim finished 23rd · ₩1.2M"); the hero's bust is left to the controller
     *   seatFill  -> toast ("Haruto Sato moved to your table")
     *   tournamentEnd and unknown types -> nothing (the controller shows overlays.showResults()).
     */
    async playTournamentEvent(e, opts = {}) {
      switch (e?.t) {
        case 'levelUp':
          overlays.levelUp(e.level, { next: opts.nextLevel });
          if (e.level?.index != null) info.setLevel(e.level.index);
          return undefined;
        case 'break':
          return overlays.showBreak({ minutes: e.minutes, colorUp: e.colorUp, nextLevel: opts.nextLevel, endsAt: opts.endsAt, autoContinue: opts.autoContinue });
        case 'bubble':
          return overlays.banner('bubble');
        case 'itm':
          return overlays.banner('itm');
        case 'finalTable':
          return overlays.banner('finalTable', opts.summary ? { subtitle: `${opts.summary.playersLeft} players left` } : {});
        case 'bust':
          bus.emit('eliminated', e.id);
          if (e.id !== opts.heroId) overlays.toast(`${e.name} finished ${ordinal(e.place)}${e.payout ? ' · ' + krwCompact(e.payout) : ''}`, { icon: 'exit' });
          return undefined;
        case 'seatFill':
          overlays.toast(`${e.player?.name || 'A new player'} moved to your table`, { icon: 'users' });
          return undefined;
        default:
          return undefined;
      }
    },

    /** Replace the injected presets (e.g. after a late import of structures.js). */
    setPresets(p, lf) {
      if (lf) levelsFor = lf;
      lobby.setPresets(p);
    },

    /** Clear per-game state: history, coach, overlays, action bar, HUD. */
    resetGame() {
      overlays.closeAll();
      overlays.clearToasts();
      panels.close();
      actionbar.setIdle('');
      advice.hide();
      advice.hideAids();
      history.clear();
      hud.update(null, null, null, null, null);
    },

    destroy() {
      ro.disconnect();
      actionbar.destroy();
      overlays.destroy();
      panels.destroy();
      hud.destroy();
      lobby.destroy();
      document.removeEventListener('gesturestart', stopGesture);
      window.visualViewport?.removeEventListener('resize', unshift);
      document.documentElement.classList.remove('is-game');
      root.replaceChildren();
    },
  };
  return ui;
}

function safeLevels(levelsFor, preset) {
  if (typeof levelsFor !== 'function' || !preset) return undefined;
  try { return levelsFor(preset); } catch (err) { console.warn('levelsFor failed', err); return undefined; }
}
