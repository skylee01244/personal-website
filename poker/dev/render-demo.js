// Renderer demo harness: replays hand-crafted, contract-conformant engine events through TableRenderer.
//
// The events are produced by a tiny "script builder" (HandScript below) that tracks stacks, street bets
// and side pots, so every number in every event is consistent, exactly like the engine would emit them.
// The same script adapts to 6/8/9/10 seats (actors are chosen by role).
//
// URL params: ?seats=9&hero=0&speed=1&frame=1&ui=0&scene=stacks&autoplay=0
// window.__demo exposes hooks for Playwright screenshots (see dev/shoot.mjs).

import { TableRenderer } from '../js/render/renderer.js';

const qs = new URLSearchParams(location.search);
const state = {
  seats: Number(qs.get('seats')) || 9,
  hero: qs.has('hero') ? (qs.get('hero') === 'none' ? null : Number(qs.get('hero'))) : 0,
  speed: qs.get('speed') || '1',
  scene: qs.get('scene') || 'hand',
  paused: false,
};
if (qs.get('frame') === '1') document.body.classList.add('frame');
if (qs.get('ui') === '0') document.getElementById('panel').style.display = 'none';

const canvas = document.getElementById('table');
const renderer = new TableRenderer(canvas, {
  seatCount: state.seats,
  heroSeat: state.hero,
  fourColor: qs.get('four') === '1',
  speed: state.speed === 'instant' ? 0 : Number(state.speed),
  sound: false,
});

// ------------------------------------------------------------------------------------------------
// Script builder
// ------------------------------------------------------------------------------------------------

const START = 30000;
const LEVEL3 = { sb: 200, bb: 400, ante: 400 };

function roster(n) {
  const raiser = n - 1 === 5 ? 1 : n - 1;
  const fill = [
    { id: 'p-mina', name: 'Mina', profile: 'tag', stack: 41200 },
    { id: 'p-daeho', name: 'Dae-ho', profile: 'lag', stack: 7500 },
    { id: 'p-sofia', name: 'Sofia', profile: 'nit', stack: 30000 },
    { id: 'p-omar', name: 'Omar', profile: 'pro', stack: 60000 },
    { id: 'p-jiwoo', name: 'Ji-woo', profile: 'tag', stack: 15000 },
    { id: 'p-aiko', name: 'Aiko', profile: 'nit', stack: 22000 },
    { id: 'p-ravi', name: 'Ravi', profile: 'station', stack: 36000 },
  ];
  const out = new Array(n).fill(null);
  out[0] = { id: 'p-you', name: 'You', profile: null, kind: 'human', stack: START };
  out[4] = { id: 'p-kenji', name: 'Kenji', profile: 'station', stack: 52700 };
  out[5] = { id: 'p-lena', name: 'Lena', profile: 'maniac', stack: 9600 };
  out[raiser] = { id: 'p-pablo', name: 'Pablo', profile: 'lag', stack: 150000 };
  let k = 0;
  for (let s = 0; s < n; s++) if (!out[s]) out[s] = { ...fill[k++ % fill.length] };
  for (const p of out) p.kind = p.kind || 'bot';
  return { players: out, raiser };
}

class HandScript {
  constructor(n, players, level) {
    this.n = n;
    this.p = players.map((p) => (p ? { ...p } : null));
    this.level = level;
    this.ev = [];
    this.handNo = 0;
  }
  _reset() {
    const n = this.n;
    this.bet = new Array(n).fill(0);
    this.tin = new Array(n).fill(0);
    this.folded = new Array(n).fill(false);
    this.allIn = new Array(n).fill(false);
    this.inHand = this.p.map((p) => !!p && p.stack > 0);
    this.startStack = this.p.map((p) => (p ? p.stack : 0));
    this.dead = 0;
    this.board = [];
    this.pots = [];
  }
  push(e, label) { if (label) e._label = label; this.ev.push(e); return e; }
  snapshotSeats() {
    return this.p.map((p, s) => (p ? { seat: s, id: p.id, name: p.name, stack: p.stack } : null)).filter(Boolean);
  }
  start(button, sb, bb, label) {
    this._reset();
    this.handNo++;
    this.button = button;
    this.push({ t: 'handStart', handNo: this.handNo, button, sbSeat: sb, bbSeat: bb, level: { ...this.level }, seats: this.snapshotSeats() }, label);
  }
  post(seat, kind, amount, label) {
    const p = this.p[seat];
    const a = Math.min(amount, p.stack);
    p.stack -= a;
    if (kind === 'ante') this.dead += a;
    else { this.bet[seat] += a; this.tin[seat] += a; }
    if (p.stack === 0) this.allIn[seat] = true;
    this.push({ t: 'post', seat, kind, amount: a, stack: p.stack, bet: this.bet[seat], allIn: p.stack === 0 }, label);
  }
  deal(hero, heroCards, label) {
    const order = [];
    for (let k = 1; k <= this.n; k++) {
      const s = (this.button + k) % this.n;
      if (this.p[s] && this.inHand[s]) order.push(s);
    }
    const cards = {};
    if (hero != null && heroCards) cards[hero] = heroCards;
    this.push({ t: 'deal', order, cards }, label);
  }
  legal(seat) {
    const p = this.p[seat];
    const cur = Math.max(...this.bet);
    const toCall = Math.max(0, cur - this.bet[seat]);
    const pot = this.pots.reduce((s, x) => s + x.amount, 0) + this.bet.reduce((s, x) => s + x, 0) + this.dead;
    return {
      seat, canFold: toCall > 0, canCheck: toCall === 0, canCall: toCall > 0, callAmount: Math.min(toCall, p.stack),
      canBet: cur === 0, canRaise: cur > 0 && p.stack > toCall, minRaiseTo: Math.max(cur * 2, this.level.bb), maxRaiseTo: p.stack + this.bet[seat],
      currentBet: cur, myBet: this.bet[seat], stack: p.stack, pot, bigBlind: this.level.bb,
    };
  }
  turn(seat, label) { this.push({ t: 'turn', seat, legal: this.legal(seat) }, label); }
  act(seat, action, to, fx, label) {
    this.turn(seat);
    const p = this.p[seat];
    const cur = this.bet[seat];
    let add = 0;
    if (action === 'call') add = Math.min(Math.max(...this.bet) - cur, p.stack);
    else if (action === 'bet' || action === 'raise') add = Math.min(to - cur, p.stack);
    else if (action === 'allin') add = p.stack;
    if (action === 'fold') this.folded[seat] = true;
    p.stack -= add;
    this.bet[seat] += add;
    this.tin[seat] += add;
    const allIn = add > 0 && p.stack === 0;
    // like the engine: all-in bets/raises become 'allin', all-in calls stay 'call' with allIn: true
    if (allIn) { this.allIn[seat] = true; if (action !== 'call') action = 'allin'; }
    const e = { t: 'act', seat, action, amount: add, to: this.bet[seat], stack: p.stack, allIn };
    if (fx) e.fx = fx; // renderer hint (demo only): force a bet animation variant
    this.push(e, label);
  }
  ret(seat, amount, label) {
    this.bet[seat] -= amount; this.tin[seat] -= amount; this.p[seat].stack += amount;
    this.push({ t: 'return', seat, amount }, label);
  }
  collect(label) {
    // side pots from total contributions (antes are dead money in the main pot)
    const c = this.tin.map((a, s) => ({ s, a })).filter((x) => x.a > 0);
    const caps = [...new Set(c.filter((x) => !this.folded[x.s] && this.allIn[x.s]).map((x) => x.a))].sort((a, b) => a - b);
    const live = c.filter((x) => !this.folded[x.s]).map((x) => x.a);
    const top = Math.max(0, ...live);
    if (!caps.length || caps[caps.length - 1] < top) caps.push(top);
    const pots = [];
    let prev = 0;
    for (const cap of caps) {
      let amount = 0;
      for (const x of c) amount += Math.max(0, Math.min(x.a, cap) - Math.min(x.a, prev));
      const eligible = c.filter((x) => !this.folded[x.s] && x.a >= cap).map((x) => x.s);
      if (amount > 0) {
        const last = pots[pots.length - 1];
        if (last && last.eligible.join() === eligible.join()) last.amount += amount;
        else pots.push({ amount, eligible });
      }
      prev = cap;
    }
    if (pots.length) pots[0].amount += this.dead;
    this.pots = pots;
    this.bet.fill(0);
    this.push({ t: 'collect', pots: pots.map((p) => ({ amount: p.amount, eligible: p.eligible.slice() })) }, label);
  }
  burn(label) { this.push({ t: 'burn' }, label); }
  boardCards(street, cards, label) {
    this.board.push(...cards);
    this.push({ t: 'board', street, cards: cards.slice(), board: this.board.slice() }, label);
  }
  reveal(seat, cards, hand, reason = 'showdown', label) { this.push({ t: 'reveal', seat, cards, hand, reason }, label); }
  muck(seat, label) { this.push({ t: 'muck', seat }, label); }
  award(potIndex, winners, hand, label) {
    let amount = 0;
    for (const [s, a] of winners) { this.p[s].stack += a; amount += a; }
    this.push({ t: 'award', potIndex, amount, winners: winners.map(([seat, a]) => ({ seat, amount: a })), hand }, label);
  }
  end(label) {
    const stacks = {};
    const busted = [];
    this.p.forEach((p, s) => {
      if (!p) return;
      stacks[s] = p.stack;
      if (p.stack === 0 && this.inHand[s]) busted.push({ seat: s, id: p.id, name: p.name });
    });
    // finishing order, worst first: the smaller starting stack finishes lower
    busted.sort((a, b) => this.startStack[a.seat] - this.startStack[b.seat] || a.seat - b.seat);
    this.push({ t: 'handEnd', stacks, busted }, label);
  }
  /** Snapshot (TableSnapshot) of the current table, between hands. */
  snapshot(viewer) {
    return {
      seatCount: this.n, handNo: this.handNo, button: this.button ?? 1, sbSeat: null, bbSeat: null, street: 'idle',
      board: [], pots: [], toAct: null, level: { ...this.level },
      seats: this.p.map((p, s) => (p ? {
        seat: s, id: p.id, name: p.name, kind: p.kind, profile: p.profile, avatar: null, stack: p.stack, bet: 0, totalIn: 0,
        folded: false, allIn: false, inHand: false, hasCards: false, cards: null,
      } : null)),
    };
  }
}

const H = (name, description, best5) => ({ name, description, best5 });

function buildScript(n, hero) {
  const { players, raiser } = roster(n);
  const sc = new HandScript(n, players, LEVEL3);
  sc.button = 1;
  const initial = sc.snapshot(hero);
  const ord = (from) => { const o = []; for (let k = 0; k < n; k++) o.push((from + k) % n); return o; };

  // ---------------- Hand 1: short-stack shove, isolation raise, all-in call, 3 pots, 2 busts --------
  const BTN = 2, SB = 3, BB = 4, SHOVE = 5;
  const SHORT = sc.p.findIndex((p) => p && p.id === 'p-daeho'); // 7,500 stack: calls all-in
  sc.start(BTN, SB, BB, 'hand1');
  sc.post(SB, 'sb', 200, 'post-sb');
  sc.post(BB, 'bb', 400);
  sc.post(BB, 'ante', 400, 'post-ante');
  sc.deal(0, ['7c', '2d'], 'deal');
  for (const s of ord(BB + 1)) {
    if (s === SHOVE) sc.act(s, 'allin', null, null, 'allin');
    else if (s === raiser) sc.act(s, 'raise', 22000, 'count', 'raise');
    else if (s === SHORT) sc.act(s, 'call', null, null, 'allin-call'); // engine shape: action 'call', allIn true
    else if (s === BB) sc.act(s, 'call', null, 'push', 'call-allin');
    else sc.act(s, 'fold', null, null, s === 0 ? 'hero-fold' : s === SB ? 'fold-sb' : null);
  }
  sc.collect('collect-pre');
  sc.burn('burn-flop');
  sc.boardCards('flop', ['Kh', '7d', '7c'], 'flop');
  sc.act(BB, 'check', null, null, 'check');
  sc.act(raiser, 'bet', 15000, 'flick', 'bet-flick');
  sc.act(BB, 'call', null, 'count', 'call-count');
  sc.collect('collect-flop');
  sc.burn('burn-turn');
  sc.boardCards('turn', ['2s'], 'turn');
  sc.act(BB, 'check');
  sc.act(raiser, 'check');
  sc.burn('burn-river');
  sc.boardCards('river', ['Qh'], 'river');
  sc.act(BB, 'bet', 12000, 'push', 'river-bet');
  sc.act(raiser, 'fold', null, null, 'river-fold');
  sc.ret(BB, 12000, 'return');
  sc.collect('collect-river');
  sc.reveal(BB, ['Kc', 'Qd'], H('Two Pair', 'Two Pair, Kings and Queens', ['Kh', 'Kc', 'Qh', 'Qd', '7d']), 'showdown', 'reveal');
  sc.reveal(SHOVE, ['Kd', 'As'], H('Two Pair', 'Two Pair, Kings and Sevens', ['Kh', 'Kd', '7d', '7c', 'As']));
  sc.reveal(SHORT, ['9s', '9d'], H('Two Pair', 'Two Pair, Nines and Sevens', ['9s', '9d', '7d', '7c', 'Kh']));
  // the engine awards side pots first (highest index down to the main pot)
  const KQ = H('Two Pair', 'Two Pair, Kings and Queens', ['Kh', 'Kc', 'Qh', 'Qd', '7d']);
  const labels = ['award-main', 'award-side1', 'award-side'];
  for (let i = sc.pots.length - 1; i >= 0; i--) {
    const pot = sc.pots[i];
    sc.award(i, [[BB, pot.amount]], pot.eligible.length > 1 ? KQ : null, i === sc.pots.length - 1 ? 'award-side' : labels[i]);
  }
  sc.end('handEnd1');
  // tournament events, as the controller passes them on: busts worst first, then refills
  const lena = sc.p[SHOVE], daeho = sc.p[SHORT];
  sc.push({ t: 'bust', id: daeho.id, name: daeho.name, place: 88, payout: 0 }, 'bust');
  sc.push({ t: 'bust', id: lena.id, name: lena.name, place: 87, payout: 0 }, 'bust2');
  const yuki = { id: 'p-yuki', name: 'Yuki', profile: 'maniac', kind: 'bot', stack: 61500 };
  const noah = { id: 'p-noah', name: 'Noah', profile: 'tag', kind: 'bot', stack: 45200 };
  sc.p[SHOVE] = { ...yuki };
  sc.p[SHORT] = { ...noah };
  sc.push({ t: 'seatFill', seat: SHOVE, player: { ...yuki } }, 'seatFill');
  sc.push({ t: 'seatFill', seat: SHORT, player: { ...noah } }, 'seatFill2');

  // ---------------- Hand 2: multiway, splash raise, three streets, muck, split pot ---------------
  const BTN2 = 3, SB2 = 4, BB2 = 5;
  const opener = n >= 7 ? 6 : 2;
  sc.start(BTN2, SB2, BB2, 'hand2');
  sc.post(SB2, 'sb', 200);
  sc.post(BB2, 'bb', 400);
  sc.post(BB2, 'ante', 400);
  sc.deal(0, ['Ad', '9c'], 'deal2');
  for (const s of ord(BB2 + 1)) {
    if (s === opener) sc.act(s, 'raise', 1000, 'count', 'open-count');
    else if (s === raiser) sc.act(s, 'call', null, 'flick', 'call-flick');
    else if (s === 0) sc.act(s, 'call', null, 'push', 'hero-call');
    else if (s === BB2) sc.act(s, 'raise', 4000, 'splash', 'splash');
    else sc.act(s, 'fold');
  }
  // action back around: opener folds, the raiser and the hero call
  for (const s of ord(BB2 + 1)) {
    if (s === opener) sc.act(s, 'fold');
    else if (s === raiser) sc.act(s, 'call', null, 'push');
    else if (s === 0) sc.act(s, 'call', null, 'count', 'hero-call-count');
  }
  sc.collect('collect2');
  sc.burn();
  sc.boardCards('flop', ['Ts', 'Jd', 'Qs'], 'flop2');
  for (const s of ord(BB2)) {
    if (s === BB2) sc.act(s, 'bet', 6000, 'flick');
    else if (s === raiser) sc.act(s, 'call', null, 'count');
    else if (s === 0) sc.act(s, 'call', null, 'push');
  }
  sc.collect();
  sc.burn();
  sc.boardCards('turn', ['Kd']);
  for (const s of ord(BB2)) if (s === BB2 || s === raiser || s === 0) sc.act(s, 'check');
  sc.burn();
  sc.boardCards('river', ['Ac'], 'river2');
  for (const s of ord(BB2)) {
    if (s === BB2) sc.act(s, 'check');
    else if (s === raiser) sc.act(s, 'bet', 10000, 'flick', 'river2-bet');
    else if (s === 0) sc.act(s, 'call', null, 'push', 'hero-river-call');
  }
  sc.act(BB2, 'call', null, 'count', 'yuki-call');
  sc.collect('collect2-river');
  sc.reveal(raiser, ['8h', '8s'], H('Straight', 'Straight, Ace high', ['Ac', 'Kd', 'Qs', 'Jd', 'Ts']), 'showdown', 'reveal2');
  sc.reveal(0, ['Ad', '9c'], H('Straight', 'Straight, Ace high', ['Ac', 'Kd', 'Qs', 'Jd', 'Ts']));
  sc.muck(BB2, 'muck');
  const pot2 = sc.pots[0].amount;
  const half = Math.floor(pot2 / 2);
  sc.award(0, [[raiser, pot2 - half], [0, half]], H('Straight', 'Straight, Ace high', ['Ac', 'Kd', 'Qs', 'Jd', 'Ts']), 'split');
  sc.end('handEnd2');
  sc.push({ t: 'levelUp', level: { index: 4, sb: 200, bb: 500, ante: 500, minutes: 20, isBreak: false } }, 'levelUp');
  sc.push({ t: 'break', minutes: 15, colorUp: 100 }, 'break');
  sc.push({ t: 'finalTable' }, 'finalTable');
  sc.push({ t: 'someFutureEvent', note: 'unknown events resolve immediately' });
  return { initial, events: sc.ev, raiser };
}

/** A mid-hand snapshot showing pile scaling (0.1x .. 10x the starting stack) and syncState coverage. */
function stacksSnapshot(n) {
  const mult = [1, 0.25, 0.5, 2, 5, 0.1, 3, 0.75, 10, 1.5];
  const names = ['You', 'Aiko', 'Ji-woo', 'Omar', 'Pablo', 'Lena', 'Kenji', 'Sofia', 'Whale', 'Mina'];
  const profiles = [null, 'nit', 'tag', 'pro', 'lag', 'maniac', 'station', 'nit', 'lag', 'tag'];
  const seats = [];
  for (let s = 0; s < n; s++) {
    const m = mult[s];
    const stack = Math.round((START * m) / 100) * 100;
    const p = {
      seat: s, id: 'st-' + s, name: `${names[s]} ${m}x`, kind: s === 0 ? 'human' : 'bot', profile: profiles[s], avatar: null,
      stack, bet: 0, totalIn: 400, folded: false, allIn: false, inHand: true, hasCards: true, cards: s === 0 ? ['Js', 'Jh'] : null,
    };
    seats.push(p);
  }
  // a few mid-hand details
  if (seats[1]) { seats[1].folded = true; seats[1].hasCards = false; }
  if (seats[5]) { seats[5].bet = seats[5].stack; seats[5].stack = 0; seats[5].allIn = true; seats[5].totalIn = seats[5].bet + 400; }
  if (seats[3]) { seats[3].bet = 2400; seats[3].stack -= 2400; }
  if (seats[4]) { seats[4].bet = 7200; seats[4].stack -= 7200; }
  if (seats[2]) { seats[2].cards = ['Qc', 'Td']; }
  return {
    seatCount: n, handNo: 12, button: 2, sbSeat: 3, bbSeat: 4, street: 'flop',
    board: ['9h', '8h', '2c'], pots: [{ amount: 18400, eligible: seats.map((s) => s.seat) }], toAct: 0,
    level: { ...LEVEL3 }, seats,
  };
}

// ------------------------------------------------------------------------------------------------
// Player
// ------------------------------------------------------------------------------------------------

let script = buildScript(state.seats, state.hero);
let cursor = 0;
let runToken = 0;
const stepEl = document.getElementById('step');

function speedMult() { return state.speed === 'instant' ? 0 : Number(state.speed); }
function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

function gapAfter(e) {
  const m = speedMult();
  if (!m || document.hidden) return 0;
  const base = e.t === 'turn' ? (e.seat === state.hero ? 900 : 260) : e.t === 'handEnd' ? 900 : e.t === 'award' ? 350 : 140;
  return base / m;
}

async function playOne(e) {
  stepEl.textContent = `${cursor}/${script.events.length} ${e.t}${e.action ? ':' + e.action : ''}${e._label ? ' [' + e._label + ']' : ''}`;
  const p = renderer.play(e);
  if (e.t === 'turn' && e.seat === state.hero && speedMult()) {
    renderer.setTurn(e.seat, { deadline: Date.now() + 9000, total: 15000 });
  }
  await p;
}

async function run(token) {
  while (cursor < script.events.length && token === runToken) {
    if (state.paused) { await sleep(100); continue; }
    const e = script.events[cursor++];
    await playOne(e);
    const gap = gapAfter(e);
    if (gap) await sleep(gap);
  }
  if (token === runToken && cursor >= script.events.length) stepEl.textContent = `done (${script.events.length} events)`;
}

function reset() {
  runToken++;
  script = buildScript(state.seats, state.hero);
  cursor = 0;
  renderer.setSeatCount(state.seats);
  renderer.setHeroSeat(state.hero);
  renderer.syncState(script.initial);
}

function replay() {
  state.scene = 'hand';
  reset();
  run(runToken);
}

function showStacks() {
  state.scene = 'stacks';
  runToken++;
  renderer.setSeatCount(state.seats);
  renderer.setHeroSeat(state.hero);
  renderer.syncState(stacksSnapshot(state.seats));
  stepEl.textContent = 'stack sizes (syncState mid-hand)';
}

// Hooks for Playwright
window.__demo = {
  renderer,
  get events() { return script.events; },
  get cursor() { return cursor; },
  labels() { return script.events.map((e, i) => [i, e._label]).filter((x) => x[1]); },
  /** Play everything before `label` instantly, then stop there. */
  async jumpTo(label) {
    reset();
    const idx = script.events.findIndex((e) => e._label === label);
    if (idx < 0) throw new Error('no label ' + label);
    const keep = state.speed;
    renderer.setSpeed(0);
    for (; cursor < idx; cursor++) await renderer.play(script.events[cursor]);
    state.speed = keep;
    renderer.setSpeed(speedMult() || 0);
    return idx;
  },
  /** Start playing from the current cursor at the current speed (does not wait). */
  go() { const t = ++runToken; run(t); },
  async step(k = 1) { for (let i = 0; i < k && cursor < script.events.length; i++) await playOne(script.events[cursor++]); },
  setSpeed(s) { state.speed = String(s); renderer.setSpeed(s === 'instant' ? 0 : Number(s)); },
  stacks: showStacks,
  replay,
  done: () => cursor >= script.events.length,
};

// ------------------------------------------------------------------------------------------------
// Controls
// ------------------------------------------------------------------------------------------------

const $ = (s) => document.querySelector(s);
const heroSel = $('#hero');
function fillHero() {
  heroSel.innerHTML = '';
  const none = document.createElement('option');
  none.value = 'none'; none.textContent = 'spectator';
  heroSel.appendChild(none);
  for (let s = 0; s < state.seats; s++) {
    const o = document.createElement('option');
    o.value = String(s); o.textContent = 'seat ' + s;
    heroSel.appendChild(o);
  }
  heroSel.value = state.hero == null ? 'none' : String(state.hero);
}
fillHero();
heroSel.addEventListener('change', () => {
  state.hero = heroSel.value === 'none' ? null : Number(heroSel.value);
  state.scene === 'stacks' ? showStacks() : replay();
});
$('#toggle').addEventListener('click', () => $('#panel').classList.toggle('min'));
$('#replay').addEventListener('click', replay);
$('#stacks').addEventListener('click', showStacks);
$('#pause').addEventListener('click', (ev) => { state.paused = !state.paused; ev.target.textContent = state.paused ? 'Resume' : 'Pause'; });
for (const b of document.querySelectorAll('[data-speed]')) {
  b.addEventListener('click', () => {
    state.speed = b.dataset.speed;
    renderer.setSpeed(speedMult());
    for (const x of document.querySelectorAll('[data-speed]')) x.classList.toggle('on', x === b);
  });
}
for (const b of document.querySelectorAll('[data-seats]')) {
  b.addEventListener('click', () => {
    state.seats = Number(b.dataset.seats);
    if (state.hero != null && state.hero >= state.seats) state.hero = 0;
    for (const x of document.querySelectorAll('[data-seats]')) x.classList.toggle('on', x === b);
    fillHero();
    state.scene === 'stacks' ? showStacks() : replay();
  });
}
for (const b of document.querySelectorAll('[data-speed]')) b.classList.toggle('on', b.dataset.speed === state.speed);
for (const b of document.querySelectorAll('[data-seats]')) b.classList.toggle('on', Number(b.dataset.seats) === state.seats);
$('#four').addEventListener('change', (e) => renderer.setOptions({ fourColor: e.target.checked }));
$('#sound').addEventListener('change', (e) => renderer.setOptions({ sound: e.target.checked }));
$('#idle').addEventListener('change', (e) => renderer.setOptions({ idle: e.target.checked }));
$('#bb').addEventListener('change', (e) => renderer.setOptions({ showBB: e.target.checked }));
$('#frame').checked = document.body.classList.contains('frame');
$('#frame').addEventListener('change', (e) => { document.body.classList.toggle('frame', e.target.checked); renderer.resize(); });
window.addEventListener('resize', () => renderer.resize());

if (state.scene === 'stacks') showStacks();
else if (qs.get('autoplay') === '0') reset();
else replay();
