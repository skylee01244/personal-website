// UI shell demo harness: loads the real CSS + js/ui modules with MOCK data.
// Open http://localhost:8080/dev/ui-demo.html (npm run dev). Every screen, panel, overlay and action-bar
// situation is reachable from the purple DEV button, or programmatically via window.demo (used by dev/shoot-ui.mjs).
//   ?screen=game&situation=facing-bet&hud=bubble&clean=1    (URL shortcuts)
import { createUI, presetShortName } from '../js/ui/index.js';
import { chips } from '../js/ui/format.js';

// Real presets when js/config/structures.js exists (after the engine merge); otherwise the UI's verbatim copy.
async function loadPresets() {
  try {
    const m = await import('../js/config/structures.js');
    return { PRESETS: m.PRESETS, ORDER: m.PRESET_ORDER || Object.keys(m.PRESETS), levelsFor: m.levelsFor, real: true };
  } catch {
    const m = await import('../js/ui/fallback-presets.js');
    return { PRESETS: m.FALLBACK_PRESETS, ORDER: m.FALLBACK_PRESET_ORDER, levelsFor: m.fallbackLevelsFor, real: false };
  }
}
const S = await loadPresets();
const PRESET = S.PRESETS['sc-day1'];
const LEVELS = S.levelsFor(PRESET);
const PLAY_LEVELS = LEVELS.filter((l) => !l.isBreak);
const lvl = (i) => PLAY_LEVELS.find((l) => l.index === i);

const ui = createUI(document.getElementById('app'), { presets: S.ORDER.map((id) => S.PRESETS[id]), levelsFor: S.levelsFor });
window.ui = ui;

// ------------------------------------------------------------------ placeholder table canvas
function drawPlaceholder({ width, height, dpr }) {
  const c = ui.getCanvas();
  c.width = Math.round(width * dpr);
  c.height = Math.round(height * dpr);
  const g = c.getContext('2d');
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.clearRect(0, 0, width, height);
  const portrait = height > width * 1.15;
  const rx = (portrait ? width * 0.40 : width * 0.40);
  const ry = (portrait ? height * 0.36 : height * 0.34);
  const cx = width / 2;
  const cy = height * (portrait ? 0.47 : 0.48);
  g.save();
  g.translate(cx, cy);
  g.fillStyle = '#3a2b1d';
  g.beginPath(); g.ellipse(0, 0, rx + 12, ry + 12, 0, 0, Math.PI * 2); g.fill();
  const grad = g.createRadialGradient(0, -ry * 0.2, 10, 0, 0, Math.max(rx, ry));
  grad.addColorStop(0, '#5f6b63');
  grad.addColorStop(1, '#3f4943');
  g.fillStyle = grad;
  g.beginPath(); g.ellipse(0, 0, rx, ry, 0, 0, Math.PI * 2); g.fill();
  g.restore();
  // Seat markers
  const seats = 9;
  g.fillStyle = 'rgba(255,255,255,0.12)';
  for (let i = 0; i < seats; i++) {
    const a = Math.PI / 2 + (i / seats) * Math.PI * 2;
    const x = cx + Math.cos(a) * (rx + 4);
    const y = cy + Math.sin(a) * (ry + 4);
    g.beginPath(); g.arc(x, y, Math.min(width, height) * 0.045, 0, Math.PI * 2); g.fill();
  }
  g.fillStyle = 'rgba(255,255,255,0.6)';
  g.font = '600 13px system-ui';
  g.textAlign = 'center';
  g.fillText('Table canvas (js/render draws here)', cx, cy - 8);
  g.fillStyle = 'rgba(255,255,255,0.4)';
  g.font = '12px system-ui';
  g.fillText(`${width} × ${height} CSS px · DPR ${dpr}`, cx, cy + 12);
}
ui.onCanvasResize(drawPlaceholder);

// ------------------------------------------------------------------ mock data
const SUMMARIES = {
  normal: { playersLeft: 87, totalEntries: 150, avgStack: 51724, paidPlaces: 23, prizePool: 76500000, isBubble: false, isFinalTable: false, heroRank: 34 },
  bubble: { playersLeft: 24, totalEntries: 150, avgStack: 187500, paidPlaces: 23, prizePool: 76500000, isBubble: true, isFinalTable: false, heroRank: 15 },
  itm: { playersLeft: 19, totalEntries: 150, avgStack: 236842, paidPlaces: 23, prizePool: 76500000, isBubble: false, isFinalTable: false, heroRank: 8 },
  ft: { playersLeft: 9, totalEntries: 150, avgStack: 500000, paidPlaces: 23, prizePool: 76500000, isBubble: false, isFinalTable: true, heroRank: 4 },
};

const PAY_PCT = [22, 14, 10, 7.5, 6, 4.8, 3.9, 3.2, 2.7, 2.1, 2.1, 2.1, 1.8, 1.8, 1.8, 1.5, 1.5, 1.5, 1.5, 1.3, 1.3, 1.3, 1.3];
const PAY_SUM = PAY_PCT.reduce((a, b) => a + b, 0);
const PAYOUTS = PAY_PCT.map((p, i) => ({ place: i + 1, amount: Math.round((76500000 * p) / PAY_SUM / 1000) * 1000 }));

// Level 7: 500/1,000, BB ante 1,000.
const SITUATIONS = {
  'facing-bet': {
    label: 'Facing a flop bet',
    level: 7, street: 'flop', stack: 42300,
    legal: { seat: 4, canFold: true, canCheck: false, canCall: true, callAmount: 2400, canBet: false, canRaise: true, minRaiseTo: 4800, maxRaiseTo: 42300, currentBet: 2400, myBet: 0, stack: 42300, pot: 8900, bigBlind: 1000 },
    hint: { action: { type: 'call' }, reason: 'Top pair, good kicker on a dry board: calling keeps his bluffs in. Raising folds out worse hands.', equity: 0.62, potOdds: 0.21, mRatio: 16.9, bb: 42.3 },
  },
  'free-check': {
    label: 'Checked to you (turn)',
    level: 7, street: 'turn', stack: 38100,
    legal: { seat: 4, canFold: true, canCheck: true, canCall: false, callAmount: 0, canBet: true, canRaise: false, minRaiseTo: 1000, maxRaiseTo: 38100, currentBet: 0, myBet: 0, stack: 38100, pot: 12600, bigBlind: 1000 },
    hint: { action: { type: 'bet', amount: 8400 }, reason: 'Your flush draw picked up a pair: bet two thirds for value and protection.', equity: 0.58, mRatio: 15.2, bb: 38.1 },
  },
  'short-allin': {
    label: 'Short stack: shove or fold',
    level: 12, street: 'preflop', stack: 4500,
    legal: { seat: 4, canFold: true, canCheck: false, canCall: true, callAmount: 3000, canBet: false, canRaise: true, minRaiseTo: 6000, maxRaiseTo: 4500, currentBet: 3000, myBet: 0, stack: 4500, pot: 7500, bigBlind: 3000 },
    hint: { action: { type: 'allin' }, reason: '1.5 BB with A7 offsuit on the button: an easy shove (push/fold chart).', equity: 0.55, mRatio: 0.6, bb: 1.5, chart: 'Push: top 60%' },
  },
  'call-allin': {
    label: 'Facing a shove (call all-in)',
    level: 9, street: 'preflop', stack: 9200,
    legal: { seat: 4, canFold: true, canCheck: false, canCall: true, callAmount: 9200, canBet: false, canRaise: false, minRaiseTo: 0, maxRaiseTo: 0, currentBet: 24000, myBet: 0, stack: 9200, pot: 28000, bigBlind: 1600 },
    hint: { action: { type: 'call' }, reason: 'You are getting better than 3:1; any pair or ace is a call.', equity: 0.41, potOdds: 0.25, mRatio: 2.3, bb: 5.8 },
  },
  'bb-option': {
    label: 'Big blind option (limped)',
    level: 7, street: 'preflop', stack: 40300,
    legal: { seat: 4, canFold: true, canCheck: true, canCall: false, callAmount: 0, canBet: false, canRaise: true, minRaiseTo: 2000, maxRaiseTo: 41300, currentBet: 1000, myBet: 1000, stack: 40300, pot: 4500, bigBlind: 1000 },
    hint: { action: { type: 'raise', amount: 5000 }, reason: 'Two limpers and you hold KQ: isolate to about 5x.', equity: 0.44, mRatio: 16.1, bb: 40.3 },
  },
  'preflop-open': {
    label: 'Unopened pot (UTG)',
    level: 1, street: 'preflop', stack: 30000,
    legal: { seat: 4, canFold: true, canCheck: false, canCall: true, callAmount: 200, canBet: false, canRaise: true, minRaiseTo: 400, maxRaiseTo: 30000, currentBet: 200, myBet: 0, stack: 30000, pot: 500, bigBlind: 200 },
    hint: { action: { type: 'raise', amount: 500 }, reason: 'Pocket nines under the gun at 150 BB: open to 2.5x.', equity: 0.52, mRatio: 60, bb: 150 },
  },
  'facing-open': {
    label: 'Facing an open (3-bet spot)',
    level: 4, street: 'preflop', stack: 28750,
    legal: { seat: 4, canFold: true, canCheck: false, canCall: true, callAmount: 1250, canBet: false, canRaise: true, minRaiseTo: 2000, maxRaiseTo: 28750, currentBet: 1250, myBet: 0, stack: 28750, pot: 2450, bigBlind: 500 },
    hint: { action: { type: 'raise', amount: 3750 }, reason: 'AQ suited on the button vs a cutoff open: 3-bet to 3x.', equity: 0.6, mRatio: 23, bb: 57.5 },
  },
};

const HAND_SAMPLE = [
  ['Hand #41', 'Lv 7 · 500/1,000 (1,000)', [
    ['Seat 4: Sky (42,300) is in the cutoff', 'info'],
    ['Dealt to Sky: A♠ K♦', 'deal'],
    ['Mina raises to 2,200', 'action'],
    ['Sky raises to 6,600', 'hero'],
    ['Mina calls 4,400', 'action'],
    ['*** FLOP *** K♣ 7♦ 2♠', 'board'],
    ['Mina checks', 'action'],
    ['Sky bets 5,200', 'hero'],
    ['Mina folds', 'action'],
    ['Sky wins 19,200', 'win'],
  ]],
  ['Hand #40', 'Lv 7 · 500/1,000 (1,000)', [
    ['Dealt to Sky: 9♥ 4♣', 'deal'],
    ['Sky folds', 'hero'],
    ['Jae-won raises to 2,500, Bot Tag calls', 'action'],
    ['*** FLOP *** Q♥ Q♣ 3♦', 'board'],
    ['Jae-won wins 7,000', 'win'],
  ]],
];

let currentSummary = 'normal';
let currentLevel = 7;
let heroStack = 42300;

// Mirrors TournamentDirector.summary(): the HUD derives level, next level, hero stack and hands-to-go from it.
function setHud(kind = currentSummary, levelIndex = currentLevel, stack = heroStack, progress) {
  currentSummary = kind;
  currentLevel = levelIndex;
  heroStack = stack;
  const summary = {
    ...SUMMARIES[kind],
    isITM: SUMMARIES[kind].playersLeft <= SUMMARIES[kind].paidPlaces,
    level: lvl(levelIndex),
    nextLevel: lvl(levelIndex + 1) || null, // like the TD: never a break (the HUD spots breaks from setGameInfo's levels)
    heroStack: stack,
    handsUntilNextLevel: 4,
  };
  ui.setGameInfo({ preset: PRESET, payouts: PAYOUTS, prizePool: 76500000, paidPlaces: 23, entries: 150, levelIndex, seatCount: 9, format: 'mtt', pace: { mode: 'live', handsPerHour: 30 } });
  if (progress) ui.hud.update(summary, undefined, undefined, undefined, progress);
  else ui.hud.update(summary);
  ui.info.setLevel(levelIndex);
}

function fillHistory() {
  ui.history.clear();
  for (const [title, meta, lines] of [...HAND_SAMPLE].reverse()) {
    ui.history.startHand({ title, meta });
    for (const [t, k] of lines) ui.history.log(t, k);
  }
}

async function situation(name) {
  const s = SITUATIONS[name];
  if (!s) throw new Error(`unknown situation ${name}`);
  ui.showScreen('game');
  setHud(currentSummary, s.level, s.stack);
  ui.advice.show(s.hint);
  const action = await ui.actionbar.prompt(s.legal, { street: s.street });
  if (action) {
    const text = JSON.stringify(action);
    out(`prompt(${name}) -> ${text}`);
    ui.overlays.toast(`Action sent: ${text}`, { kind: 'success', icon: 'check' });
    ui.history.log(`Sky: ${action.type}${action.amount ? ' to ' + chips(action.amount) : ''}`, 'hero');
    ui.actionbar.showPreActions({ toCall: 0 });
  }
  window.lastAction = action;
  return action;
}

function out(text) {
  const pre = document.querySelector('#devpanel pre');
  if (pre) pre.textContent = `${text}\n${pre.textContent}`.slice(0, 2000);
  console.log('[demo]', text);
}

// ------------------------------------------------------------------ lobby flows
async function homeFlow() {
  const mode = await ui.lobby.showHome();
  out(`showHome() -> ${mode}`);
  if (mode === 'single') {
    const config = await ui.lobby.showSingleSetup();
    out(`showSingleSetup() -> ${JSON.stringify(config, (k, v) => (k === 'preset' || k === 'settings' ? `[${k}]` : v))}`);
    window.lastConfig = config;
    if (!config) return homeFlow();
    await situation('preflop-open');
  } else if (mode === 'host') {
    hostFlow();
  } else if (mode === 'join') {
    joinFlow();
  }
  return undefined;
}

function hostFlow() {
  const host = ui.lobby.showHostLobby({
    onBack: () => homeFlow(),
    onStart: (config) => { window.lastConfig = config; out(`host onStart -> ${JSON.stringify({ ...config, preset: '[preset]', settings: '[settings]' })}`); situation('preflop-open'); },
    onKick: (p) => { out(`kick ${p.name}`); host.setPlayers(players.filter((x) => x.id !== p.id)); },
    onChange: (c) => out(`host onChange: ${c.botCount} bots, ${c.seatCount}-max`),
  });
  const players = [
    { id: 'h', name: 'Sky', isHost: true, isYou: true, ready: true, connected: true },
    { id: 'a', name: 'Mina', ready: true, connected: true },
    { id: 'b', name: 'Jae-won', ready: false, connected: true },
  ];
  host.setRoom('K7XQ2');
  host.setStatus('Online — waiting for friends', 'ok');
  host.setPlayers(players);
  window.hostLobby = host;
  return host;
}

function joinFlow(prefill = { code: 'K7XQ2' }) {
  const join = ui.lobby.showJoin({
    onJoin: ({ name, code }) => {
      join.setConnecting();
      setTimeout(() => join.setJoined({ roomCode: code, players: [{ name: 'Sky', isHost: true }, { name, isYou: true }, { name: 'Mina', ready: true }] }), 900);
    },
    onCancel: () => homeFlow(),
    onReady: (r) => out(`ready=${r}`),
    onLeave: () => out('left room'),
  }, prefill);
  window.joinScreen = join;
  return join;
}

// ------------------------------------------------------------------ public demo API
const demo = {
  ui,
  SITUATIONS: Object.keys(SITUATIONS),
  home: () => { ui.resetGame(); return homeFlow(); },
  setup: () => { ui.lobby.showSingleSetup().then((c) => { window.lastConfig = c; out(`config: ${JSON.stringify(c && { ...c, preset: '[preset]', settings: '[settings]' })}`); }); },
  host: () => hostFlow(),
  join: (code) => joinFlow({ code: code ?? 'K7XQ2' }),
  joinConnecting: () => { const j = joinFlow(); j.setConnecting(); return j; },
  joinJoined: () => { const j = joinFlow(); j.setJoined({ roomCode: 'K7XQ2', players: [{ name: 'Sky', isHost: true }, { name: 'Mina', ready: true }, { name: 'You', isYou: true }] }); return j; },
  joinError: () => { const j = joinFlow(); j.setError('Room K7XQ2 was not found. Check the code with the host.'); return j; },
  game: () => { ui.showScreen('game'); setHud(); fillHistory(); ui.actionbar.showPreActions({ toCall: 2400 }); },
  situation,
  openSizing: (amount) => ui.actionbar.openSizing(amount),
  pre: (toCall = 0) => { ui.actionbar.cancelPrompt(); ui.showScreen('game'); setHud(); ui.actionbar.showPreActions({ toCall }); },
  idle: (text = 'Waiting for the next hand…') => { ui.showScreen('game'); setHud(); ui.actionbar.setIdle(text); },
  hud: (kind = 'normal', progress) => { ui.showScreen('game'); setHud(kind, currentLevel, heroStack, progress); },
  clockHud: () => { ui.showScreen('game'); setHud(currentSummary, currentLevel, heroStack, { msToNext: 754000 }); },
  breakNext: () => { ui.showScreen('game'); setHud(currentSummary, 4, 33800); },
  tevent: (e, opts) => ui.playTournamentEvent(e, opts),
  panel: (name) => { ui.showScreen('game'); setHud(); fillHistory(); ui.openPanel(name); if (name === 'info') ui.info.showTab('event'); },
  infoTab: (tab) => { demo.panel('info'); ui.info.showTab(tab); },
  closePanel: () => ui.closePanel(),
  levelUp: () => ui.overlays.levelUp(lvl(8), { next: lvl(9) }),
  toast: (kind = 'info') => ui.overlays.toast(kind === 'success' ? 'Invite link copied' : 'Mina moved to your table from table 7', { kind, icon: kind === 'success' ? 'check' : 'users' }),
  banner: (kind = 'bubble') => ui.overlays.banner(kind, kind === 'finalTable' ? { subtitle: '9 players left · avg 500K' } : {}),
  holdBanner: (kind = 'bubble') => ui.overlays.banner(kind, { ms: 60000, ...(kind === 'finalTable' ? { subtitle: '9 players left · avg 500K' } : {}) }),
  breakOverlay: (clock = false) => ui.overlays.showBreak({ minutes: 15, colorUp: 100, nextLevel: lvl(9), endsAt: clock ? Date.now() + 15 * 60000 : undefined }),
  results: (cashed = true) => ui.overlays.showResults(cashed
    ? { place: 7, entries: 150, payoutKRW: 2978000, handsPlayed: 214, biggestPot: 186400, durationMs: 7.2 * 3600000, presetName: presetShortName(PRESET), bestHand: 'Full house, kings full', peakStack: 412000 }
    : { place: 31, entries: 150, payoutKRW: 0, handsPlayed: 96, biggestPot: 48200, durationMs: 3.1 * 3600000, presetName: presetShortName(PRESET), placesFromMoney: 8 }),
  confirm: () => ui.overlays.confirm({ title: 'Check is free', message: 'Nobody has bet, so you can check for free. Fold anyway?', okText: 'Fold anyway', cancelText: 'Keep playing', danger: true }).then((v) => out(`confirm -> ${v}`)),
  notice: () => ui.overlays.notice({ icon: 'spade', title: 'Game engine integration pending', message: 'The lobby, table layout and controls are ready, but the poker engine has not been connected to this build yet.', actions: [{ label: 'Back to lobby', value: 'lobby', kind: 'gold' }, { label: 'Look around the table', value: 'stay', kind: 'ghost' }] }),
  busy: (ms = 1500) => { ui.setBusy('Loading the table…'); setTimeout(() => ui.setBusy(null), ms); },
  coach: () => ui.advice.show(SITUATIONS['facing-bet'].hint),
  fillHistory,
  hidePanel: () => document.body.classList.add('demo-clean'),
  closeAll: () => { ui.overlays.closeAll(); ui.closePanel(); },
};
window.demo = demo;

// ------------------------------------------------------------------ dev panel
const panel = document.getElementById('devpanel');
const toggle = document.getElementById('devtoggle');
toggle.addEventListener('click', () => {
  panel.hidden = !panel.hidden;
  toggle.setAttribute('aria-expanded', String(!panel.hidden));
});
const group = (title, items) => {
  const row = document.createElement('div');
  row.className = 'row';
  for (const [label, fn] of items) {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = label;
    b.addEventListener('click', () => { fn(); });
    row.append(b);
  }
  const h = document.createElement('h3');
  h.textContent = title;
  panel.append(h, row);
};
group('Screens', [['Home', demo.home], ['Setup', demo.setup], ['Host', demo.host], ['Join', () => demo.join()], ['Join: connecting', demo.joinConnecting], ['Join: joined', demo.joinJoined], ['Join: error', demo.joinError], ['Game', demo.game]]);
group('Action bar', [...Object.entries(SITUATIONS).map(([k, s]) => [s.label, () => situation(k)]), ['Open sizing', () => demo.openSizing()], ['Pre (no bet)', () => demo.pre(0)], ['Pre (bet 2,400)', () => demo.pre(2400)], ['Idle', () => demo.idle()]]);
group('HUD', [['Normal', () => demo.hud('normal')], ['Bubble', () => demo.hud('bubble')], ['ITM', () => demo.hud('itm')], ['Final table', () => demo.hud('ft')], ['Clock pace', demo.clockHud], ['Break next', demo.breakNext]]);
group('Panels', [['Status', () => demo.panel('status')], ['History', () => demo.panel('history')], ['Info', () => demo.panel('info')], ['Blinds', () => demo.infoTab('blinds')], ['Payouts', () => demo.infoTab('payouts')], ['Settings', () => demo.panel('settings')], ['Menu', () => demo.panel('menu')]]);
group('Overlays', [['Level up', demo.levelUp], ['Toast', () => demo.toast()], ['Bubble', () => demo.banner('bubble')], ['ITM', () => demo.banner('itm')], ['Final table', () => demo.banner('finalTable')], ['Break', () => demo.breakOverlay()], ['Break (clock)', () => demo.breakOverlay(true)], ['Results (cash)', () => demo.results(true)], ['Results (bust)', () => demo.results(false)], ['Confirm', demo.confirm], ['Notice', demo.notice], ['Busy', () => demo.busy()], ['Coach', demo.coach]]);
const pre = document.createElement('pre');
pre.textContent = 'Output appears here.';
panel.append(pre);

// ------------------------------------------------------------------ URL shortcuts
const q = new URLSearchParams(location.search);
if (q.has('clean')) demo.hidePanel();
if (q.get('screen') === 'game' || q.get('situation')) {
  demo.game();
  if (q.get('hud')) demo.hud(q.get('hud'));
  if (q.get('situation')) situation(q.get('situation'));
} else if (q.get('screen') && demo[q.get('screen')]) {
  demo[q.get('screen')]();
} else {
  homeFlow();
}
