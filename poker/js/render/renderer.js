// TableRenderer: canvas poker table with stick-figure players, scaled chip piles, a dealer who deals,
// burns and flips, and an animation for every engine / tournament event (docs/ARCHITECTURE.md, RENDER).
//
// Structure
//   - model per seat (stack, bet, folded, allIn, cards ...) updated from events / snapshots;
//   - display values (dStack, dBet, card visual states, pot piles) that animations move between;
//     every play() ends with _settle(), which snaps display values to the model, so the picture can
//     never drift from the game state even if an animation is skipped or interrupted;
//   - flying objects (cards, chip piles, single chips) live in this.fly while they travel;
//   - one requestAnimationFrame loop drives tweens (tween.js), idle life and effects; it stops when
//     nothing moves and idle animation is off, and idles at ~25 fps otherwise.

import { Animator, Ease, lerp, clamp, bump, seg } from './tween.js';
import {
  computeLayout, potSpots, cardSlots, occupancyScale, plateRect, rectsOverlap,
  tableCards, placeHandPills, placeBetLabels, placePotLabels, placeFloater, placeBadge,
} from './layout.js';
import { withStackSlots, fitPile } from './pile-layout.js';
import { ChipArt, visualGroups, minDenomFor, discList, fmtAmount } from './chips.js';
import { CardArt } from './cards.js';
import { drawMoods } from './tableMoods.js';
import { Stickman } from './stickman.js';
import { Dealer, drawDeck, drawBurn, drawMuck } from './dealer.js';
import { Effects, Pills, Plates, makeStyles, drawTurnRing, drawTurnPlate, drawThinkingBar, drawBubble } from './effects.js';
import { SoundFX } from './sound.js';

/** Bet animation variant weights per bot profile. */
export const VARIANT_WEIGHTS = {
  tag: { push: 4, flick: 2.5, count: 3.5 },
  lag: { push: 3, flick: 4.5, count: 2 },
  nit: { push: 5, flick: 0.5, count: 4.5 },
  station: { push: 6, flick: 1, count: 3 },
  maniac: { push: 1.5, flick: 3.5, count: 0.5, splash: 4.5 },
  pro: { push: 2.5, flick: 3, count: 4.5 },
  default: { push: 4, flick: 3, count: 3 },
};

/** Pick a bet animation variant for a profile ('push' | 'flick' | 'count' | 'splash'). */
export function pickVariant(profile, rnd = Math.random) {
  const w = VARIANT_WEIGHTS[profile] || VARIANT_WEIGHTS.default;
  let total = 0;
  for (const k in w) total += w[k];
  let r = rnd() * total;
  for (const k in w) { r -= w[k]; if (r <= 0) return k; }
  return 'push';
}

function mkCardV() { return { state: 'none', card: null, flip: 1, fly: false, lift: 0 }; }

function mkSeat(i) {
  return {
    seat: i, occ: false, id: null, name: '', profile: null, kind: 'bot',
    stack: 0, bet: 0, folded: false, allIn: false, inHand: false, hasCards: false, cards: null, busted: false,
    dStack: 0, dBet: 0, pileKey: '', pileSprite: null, betKey: '', betSprite: null,
    pileAlpha: 1, pileHide: false, betHide: false,
    cardsV: [mkCardV(), mkCardV()], revealP: 0, revealed: false,
    man: null, plateAlpha: 1, handLabel: null, handWin: false, win: 0, badgePop: 0,
  };
}

const TAU = Math.PI * 2;
/** Frame rate when only the turn ring / chat bubbles / idle life move (QA-16: battery). */
export const AMBIENT_FPS = 24;

export class TableRenderer {
  constructor(canvas, opts = {}) {
    this.drawReactions = null;
    this.reducedMotion = typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches;
    this.awayIds = new Set();
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d', { alpha: false }) || canvas.getContext('2d');
    this.opts = { seatCount: 9, heroSeat: 0, fourColor: false, speed: 1, sound: false, idle: true, showBB: false, autoResize: true, ...opts };
    if (this.opts.idle === true && typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches) this.opts.idle = false;
    this.n = clamp(this.opts.seatCount | 0 || 9, 2, 10);
    this.hero = this.opts.heroSeat == null ? null : this.opts.heroSeat;
    this.anim = new Animator(() => this._wake());
    this.anim.setSpeed(this.opts.speed == null ? 1 : this.opts.speed);
    this.sound = new SoundFX();
    this.sound.setEnabled(!!this.opts.sound);
    this.chipArt = new ChipArt();
    this.cardArt = new CardArt();
    this.pills = new Pills();
    this.plates = new Plates();
    this.fx = new Effects();
    this.dealer = new Dealer();
    this.seats = [];
    for (let i = 0; i < this.n; i++) this.seats.push(mkSeat(i));
    this.board = [];
    for (let i = 0; i < 5; i++) this.board.push(mkCardV());
    this.pots = [];          // model [{amount, eligible}]
    this.potV = [];          // display [{amount, alpha, sprite, key}]
    this.dead = 0;           // antes posted before the first collect (display only)
    this.level = { sb: 100, bb: 200, ante: 0 };
    this.bb = 200;
    this.minD = minDenomFor(200);
    this.button = null;
    this.btn = { x: 0, y: 0, rot: 0, visible: false, seat: null };
    this.burnN = 0;
    this.muckN = 0;
    this.fly = [];
    this.turn = null;
    this.chats = [];
    this._gen = 0;
    this._chain = Promise.resolve();
    this._raf = 0;
    this._ambT = 0;
    this._lastT = 0;
    this._lastDraw = 0;
    /** Drawn frames by kind (perf tests / battery checks): full-rate animation vs ambient (ring, idle). */
    this.frameStats = { anim: 0, ambient: 0 };
    this._shake = { x: 0, y: 0 };
    this._artGen = 0;
    this._destroyed = false;
    this._frameCb = (t) => this._frame(t);
    this._onVis = () => { if (document.hidden) { this.anim.finishAll(); } else this._wake(); };
    document.addEventListener('visibilitychange', this._onVis);
    if (this.opts.autoResize && typeof ResizeObserver !== 'undefined') {
      this._ro = new ResizeObserver(() => this.resize());
      this._ro.observe(canvas);
    }
    this.resize();
  }

  // =============================================================================================
  // Public API
  // =============================================================================================

  resize() {
    if (this._destroyed) return;
    const W = Math.max(1, this.canvas.clientWidth || this.canvas.width || 1);
    const H = Math.max(1, this.canvas.clientHeight || this.canvas.height || 1);
    let dpr = Math.min(typeof devicePixelRatio === 'number' ? devicePixelRatio : 1, this.opts.maxDpr || 2);
    const maxPx = this.opts.maxPixels || 3.2e6; // backing-store budget (fill rate on phones)
    if (W * H * dpr * dpr > maxPx) dpr = Math.max(1, Math.sqrt(maxPx / (W * H)));
    if (this.L && W === this._W && H === this._H && dpr === this.dpr) return;
    this._W = W; this._H = H; this.dpr = dpr;
    this.canvas.width = Math.round(W * dpr);
    this.canvas.height = Math.round(H * dpr);
    this._relayout();
  }

  setHeroSeat(seat) {
    this.hero = seat == null || seat < 0 ? null : seat;
    this._relayout();
  }

  setSeatCount(n) {
    n = clamp(n | 0, 2, 10);
    if (n === this.n) return;
    this.n = n;
    while (this.seats.length < n) this.seats.push(mkSeat(this.seats.length));
    this.seats.length = n;
    if (this.button != null && this.button >= n) this.button = null;
    this._relayout();
  }

  setSpeed(mult) { this.anim.setSpeed(mult); }

  setOptions(o = {}) {
    if (o.fourColor != null) { this.opts.fourColor = !!o.fourColor; this.cardArt.configure(this.dpr, this.opts.fourColor); }
    if (o.sound != null) { this.opts.sound = !!o.sound; this.sound.setEnabled(this.opts.sound); }
    if (o.idle != null) this.opts.idle = !!o.idle;
    if (o.showBB != null) this.opts.showBB = !!o.showBB;
    this._wake();
  }

  /** Jump to a TableSnapshot instantly (initial state, reconnect, seat fill). */
  syncState(snap) {
    if (!snap) return;
    this._gen++;
    this.anim.finishAll();
    this.fly.length = 0;
    this.fx.clear();
    if (snap.seatCount && snap.seatCount !== this.n) this.setSeatCount(snap.seatCount);
    if (snap.level) this._setLevel(snap.level);
    this.button = snap.button == null ? null : snap.button;
    this.sbSeat = snap.sbSeat; this.bbSeat = snap.bbSeat;
    this.street = snap.street || 'idle';
    const board = snap.board || [];
    for (let i = 0; i < 5; i++) {
      const b = this.board[i];
      b.card = board[i] || null; b.state = board[i] ? 'up' : 'none'; b.flip = 1; b.fly = false;
    }
    this.pots = (snap.pots || []).map((p) => ({ amount: p.amount, eligible: p.eligible || [] }));
    this.dead = 0;
    const seats = snap.seats || [];
    let deadMoney = 0;
    for (let i = 0; i < this.n; i++) {
      const sv = this.seats[i];
      const p = seats[i];
      this._resetHandVisuals(sv);
      if (!p) { this._clearSeat(sv); continue; }
      this._occupy(sv, p);
      sv.stack = p.stack || 0; sv.bet = p.bet || 0;
      sv.folded = !!p.folded; sv.allIn = !!p.allIn; sv.inHand = !!p.inHand;
      sv.hasCards = !!p.hasCards && !p.folded;
      sv.cards = p.cards && p.cards.length === 2 ? p.cards.slice() : null;
      sv.busted = false;
      for (let k = 0; k < 2; k++) {
        const cv = sv.cardsV[k];
        cv.state = sv.hasCards ? (sv.cards ? 'up' : 'down') : 'none';
        cv.card = sv.cards ? sv.cards[k] : null;
      }
      sv.revealed = !!sv.cards && i !== this.hero;
      sv.revealP = sv.revealed ? 1 : 0;
      sv.man.dim = sv.folded ? 1 : 0;
      deadMoney += Math.max(0, (p.totalIn || 0) - (p.bet || 0));
    }
    this._updateScale(false); // owner item C: the occupied-seat count sets the seat scale
    const potSum = this.pots.reduce((s, p) => s + p.amount, 0);
    if (!potSum && deadMoney > 0) this.dead = deadMoney;
    this.burnN = board.length >= 5 ? 3 : board.length === 4 ? 2 : board.length >= 3 ? 1 : 0;
    this.muckN = this.seats.filter((s) => s.occ && s.folded).length * 2;
    this._settle(true);
    this._placeButton();
    this.turn = null;
    if (snap.toAct != null) this.setTurn(snap.toAct);
    this._wake();
  }

  /** Animate one event. Always resolves (errors are logged, never thrown). */
  play(event) {
    const p = this._chain.then(() => this._play(event)).catch((err) => console.error('[render] play failed', event && event.t, err));
    this._chain = p;
    return p;
  }

  setTurn(seat, o = {}) {
    if (seat == null || !this.seats[seat] || !this.seats[seat].occ) { this.turn = null; this._wake(); return; }
    const total = o.total || (o.deadline ? Math.max(1, o.deadline - Date.now()) : 0);
    this.turn = { seat, deadline: o.deadline || 0, total };
    // the hero must act: banners (level-up, bubble, ITM ...) fade out so nothing sits over the table (F-06)
    if (seat === this.hero) this.fx.dismissBanners();
    this._wake();
  }

  showChat(seat, text) {
    if (!this.seats[seat] || !text) return;
    this.chats = this.chats.filter((c) => c.seat !== seat);
    this.chats.push({ seat, text: String(text).slice(0, 60), age: 0, life: 3.2 });
    this._wake();
  }

  destroy() {
    this._destroyed = true;
    this._gen++;
    this.anim.finishAll();
    if (this._raf) cancelAnimationFrame(this._raf);
    this._raf = 0;
    if (this._ambT) clearTimeout(this._ambT);
    this._ambT = 0;
    document.removeEventListener('visibilitychange', this._onVis);
    if (this._ro) this._ro.disconnect();
    this.sound.destroy();
  }

  // =============================================================================================
  // Layout / static layers
  // =============================================================================================

  _relayout() {
    if (!this._W) return;
    this._layout();
    this._renderStatic();
    this._draw(performance.now() / 1000);
    this._wake();
  }

  /** Seat geometry + size-dependent sprite caches (no static layer: the table does not change with the scale). */
  _layout() {
    this.L = withStackSlots(computeLayout(this._W, this._H, this.n, this.hero, { scale: this._scaleCur || 1, occupied: this._occupiedSeats() }));
    this.chipArt.configure(this.L.chipR, this.dpr);
    this.cardArt.configure(this.dpr, this.opts.fourColor);
    this.cardArt.clear();
    this.pills.configure(this.dpr); this.pills.clear();
    this.plates.configure(this.dpr); this.plates.clear();
    this.styles = makeStyles(this.L);
    this._artGen++;
    if (this.btn.seat != null || this.button != null) this._placeButton();
  }

  _occupiedSeats() {
    const out = [];
    for (const sv of this.seats || []) if (sv.occ && !sv.leaving) out.push(sv.seat);
    return out;
  }

  /**
   * Owner item C: as players are eliminated everything at the seats grows (occupancyScale: 1.0 at 8-10
   * occupied seats up to 1.5 at 2-3). The change animates over ~500 ms (not awaited, never blocks play());
   * instant mode / hidden tabs jump.
   */
  _updateScale(animate = true) {
    if (!this._W) return;
    const occ = this._occupiedSeats().length;
    const target = occupancyScale(occ || this.n);
    const from = this._scaleCur || 1;
    if (Math.abs(target - from) < 0.005 && this._scaleKey === occ) return;
    this._scaleKey = occ;
    const tok = (this._scaleTok = (this._scaleTok || 0) + 1);
    if (!animate || this.anim.skipping) {
      this._scaleCur = target;
      this._layout();
      this._wake();
      return;
    }
    this._tw(500, (k) => {
      if (this._scaleTok !== tok) return;
      // 0.025 steps: at most ~20 distinct layouts per tween (computeLayout caches them; change 0014)
      const s = k >= 1 ? target : Math.round(lerp(from, target, k) * 40) / 40;
      if (s === this._scaleCur && k < 1) return;
      this._scaleCur = s;
      this._layout();
    }, Ease.inOutCubic);
  }

  /**
   * Pre-render the room background and the table (rail, trim, felt, betting line) into ONE offscreen
   * canvas; redrawn only on resize. One full-screen blit per frame instead of two (fill rate is what
   * limits phones at DPR 2).
   */
  _renderStatic() {
    const L = this.L, dpr = this.dpr;
    if (!this.tableLayer) this.tableLayer = document.createElement('canvas');
    this.tableLayer.width = Math.round(L.W * dpr); this.tableLayer.height = Math.round(L.H * dpr);
    const c = this.tableLayer.getContext('2d', { alpha: false });
    c.setTransform(dpr, 0, 0, dpr, 0, 0);
    // background
    const R = Math.hypot(L.W, L.H) * 0.62;
    let g = c.createRadialGradient(L.cx, L.cy, 0, L.cx, L.cy, R);
    g.addColorStop(0, '#1d3a2b');
    g.addColorStop(0.55, '#10231a');
    g.addColorStop(1, '#060d0a');
    c.fillStyle = g;
    c.fillRect(0, 0, L.W, L.H);
    // soft spotlight above the table
    g = c.createRadialGradient(L.cx, L.cy - L.ry * 0.4, 0, L.cx, L.cy - L.ry * 0.4, L.rx * 1.3);
    g.addColorStop(0, 'rgba(255,240,200,0.06)');
    g.addColorStop(1, 'rgba(255,240,200,0)');
    c.fillStyle = g;
    c.fillRect(0, 0, L.W, L.H);

    // table
    const { cx, cy, rx, ry, feltRx, feltRy, u } = L;
    // drop shadow
    c.save();
    c.shadowColor = 'rgba(0,0,0,0.6)';
    c.shadowBlur = u * 1.2 * dpr;
    c.shadowOffsetY = u * 0.45 * dpr;
    c.fillStyle = '#1a0f08';
    c.beginPath(); c.ellipse(cx, cy, rx, ry, 0, 0, TAU); c.fill();
    c.restore();
    // padded leather rail
    g = c.createLinearGradient(0, cy - ry, 0, cy + ry);
    g.addColorStop(0, '#6a4428');
    g.addColorStop(0.5, '#4a2d19');
    g.addColorStop(1, '#2f1c10');
    c.fillStyle = g;
    c.beginPath(); c.ellipse(cx, cy, rx, ry, 0, 0, TAU); c.fill();
    // rail padding highlight
    const mid = L.railW * 0.5;
    g = c.createLinearGradient(0, cy - ry, 0, cy + ry);
    g.addColorStop(0, 'rgba(255,230,200,0.22)');
    g.addColorStop(0.45, 'rgba(255,230,200,0.05)');
    g.addColorStop(1, 'rgba(0,0,0,0.25)');
    c.strokeStyle = g;
    c.lineWidth = L.railW * 0.5;
    c.beginPath(); c.ellipse(cx, cy, rx - mid, ry - mid, 0, 0, TAU); c.stroke();
    // stitching
    c.save();
    c.setLineDash([Math.max(2, u * 0.18), Math.max(2, u * 0.2)]);
    c.strokeStyle = 'rgba(255,225,190,0.28)';
    c.lineWidth = Math.max(0.8, u * 0.05);
    c.beginPath(); c.ellipse(cx, cy, rx - L.railW * 0.2, ry - L.railW * 0.2, 0, 0, TAU); c.stroke();
    c.beginPath(); c.ellipse(cx, cy, rx - L.railW * 0.8, ry - L.railW * 0.8, 0, 0, TAU); c.stroke();
    c.restore();
    // outer edge line
    c.strokeStyle = 'rgba(0,0,0,0.55)';
    c.lineWidth = 1.2;
    c.beginPath(); c.ellipse(cx, cy, rx, ry, 0, 0, TAU); c.stroke();
    // wood trim
    const trim = u * 0.16;
    g = c.createLinearGradient(0, cy - feltRy, 0, cy + feltRy);
    g.addColorStop(0, '#b07a3e');
    g.addColorStop(1, '#6e4520');
    c.fillStyle = g;
    c.beginPath(); c.ellipse(cx, cy, feltRx + trim, feltRy + trim, 0, 0, TAU); c.fill();
    // felt
    c.save();
    c.beginPath(); c.ellipse(cx, cy, feltRx, feltRy, 0, 0, TAU); c.clip();
    c.translate(cx, cy);
    c.scale(1, feltRy / feltRx);
    g = c.createRadialGradient(0, -feltRx * 0.15, 0, 0, 0, feltRx * 1.05);
    g.addColorStop(0, '#2f9a5a');
    g.addColorStop(0.6, '#1f7a45');
    g.addColorStop(1, '#125130');
    c.fillStyle = g;
    c.fillRect(-feltRx * 1.1, -feltRx * 1.1, feltRx * 2.2, feltRx * 2.2);
    c.setTransform(dpr, 0, 0, dpr, 0, 0);
    // felt texture (deterministic speckle)
    let seed = 1234567;
    const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
    const count = Math.min(9000, Math.round((feltRx * feltRy) / 14));
    for (let i = 0; i < count; i++) {
      const x = cx + (rnd() * 2 - 1) * feltRx, y = cy + (rnd() * 2 - 1) * feltRy;
      c.fillStyle = rnd() < 0.5 ? 'rgba(255,255,255,0.035)' : 'rgba(0,0,0,0.05)';
      c.fillRect(x, y, 1, 1);
    }
    // inner vignette near the rail
    c.translate(cx, cy);
    c.scale(1, feltRy / feltRx);
    g = c.createRadialGradient(0, 0, feltRx * 0.72, 0, 0, feltRx);
    g.addColorStop(0, 'rgba(0,0,0,0)');
    g.addColorStop(1, 'rgba(0,0,0,0.34)');
    c.fillStyle = g;
    c.fillRect(-feltRx * 1.1, -feltRx * 1.1, feltRx * 2.2, feltRx * 2.2);
    c.restore();
    c.setTransform(dpr, 0, 0, dpr, 0, 0);
    // rail shadow onto felt
    c.save();
    c.beginPath(); c.ellipse(cx, cy, feltRx, feltRy, 0, 0, TAU); c.clip();
    c.shadowColor = 'rgba(0,0,0,0.6)';
    c.shadowBlur = u * 0.5 * dpr;
    c.shadowOffsetY = u * 0.12 * dpr;
    c.strokeStyle = 'rgba(0,0,0,0.6)';
    c.lineWidth = u * 0.3;
    c.beginPath(); c.ellipse(cx, cy, feltRx + u * 0.15, feltRy + u * 0.15, 0, 0, TAU); c.stroke();
    c.restore();
    // betting line
    c.strokeStyle = 'rgba(235,255,240,0.17)';
    c.lineWidth = Math.max(1, u * 0.07);
    const bl = 2.05 * u;
    c.beginPath(); c.ellipse(cx, cy, Math.max(u, feltRx - bl), Math.max(u, feltRy - bl), 0, 0, TAU); c.stroke();
  }

  // =============================================================================================
  // Seat / model helpers
  // =============================================================================================

  _setLevel(level) {
    if (!level) return;
    this.level = { sb: level.sb || 0, bb: level.bb || this.level.bb || 200, ante: level.ante || 0 };
    this.bb = this.level.bb > 0 ? this.level.bb : 200;
    this.minD = minDenomFor(this.bb);
  }

  _occupy(sv, p) {
    sv.occ = true;
    sv.id = p.id != null ? String(p.id) : sv.id || 'seat' + sv.seat;
    sv.name = p.name || sv.name || 'Player';
    sv.profile = p.profile || sv.profile || null;
    sv.kind = p.kind || sv.kind || 'bot';
    const info = { id: sv.id, name: sv.name, profile: sv.profile, kind: sv.kind, avatar: p.avatar };
    if (!sv.man || sv.man.id !== sv.id) sv.man = new Stickman(info);
    else sv.man.setInfo(info);
    sv.man.walk = null; sv.man.stand = 0; sv.man.alpha = 1;
    sv.plateAlpha = 1;
  }

  _clearSeat(sv) {
    sv.occ = false; sv.id = null; sv.man = null; sv.stack = 0; sv.bet = 0; sv.dStack = 0; sv.dBet = 0;
    sv.folded = false; sv.allIn = false; sv.inHand = false; sv.hasCards = false; sv.cards = null; sv.busted = false;
    for (const cv of sv.cardsV) { cv.state = 'none'; cv.card = null; cv.fly = false; }
  }

  _resetHandVisuals(sv) {
    sv.dizzy = 0;
    if (sv.man) sv.man.sobbing = null;
    sv.revealP = 0; sv.revealed = false; sv.handLabel = null; sv.handWin = false; sv.win = 0; sv.badgePop = 0; sv.shoving = false;
    sv.pileHide = false; sv.betHide = false; sv.pileAlpha = 1;
    for (const cv of sv.cardsV) { cv.flip = 1; cv.fly = false; cv.lift = 0; }
    if (sv.man) { sv.man.dim = 0; sv.man.slump = 0; sv.man.cheer = 0; sv.man.hop = 0; sv.man.lean = 0; sv.man.shock = 0; sv.man.lookDown = 0; sv.man.awardPose = false; for (const h of sv.man.hand) { h.w = 0; h.lift = 0; } }
    // a seated player whose bust / seat-fill walk was cut short (a new hand, a sync) sits with his plate shown
    if (sv.occ && sv.man && !sv.man.walk) { sv.man.stand = 0; sv.plateAlpha = 1; }
  }

  /** Snap every display value to the model. */
  _settle(hard = false) {
    for (const sv of this.seats) {
      if (!sv.occ) continue;
      sv.dStack = sv.stack;
      sv.dBet = sv.bet;
      sv.pileHide = false; sv.betHide = false; sv.pileAlpha = 1;
      const show = sv.hasCards && !sv.folded;
      for (let k = 0; k < 2; k++) {
        const cv = sv.cardsV[k];
        cv.fly = false; cv.flip = 1;
        if (!show) { cv.state = 'none'; continue; }
        if (sv.cards) { cv.card = sv.cards[k]; cv.state = (sv.seat === this.hero || sv.revealed) ? 'up' : 'down'; }
        else cv.state = 'down';
      }
      if (sv.man) {
        sv.man.dim = sv.folded || sv.busted ? 1 : 0;
        sv.man.hasCards = show;
        // hands are released by their own (possibly overlapping) tweens; only a hard settle resets them
        if (hard && !sv.man.walk) { for (const h of sv.man.hand) { h.w = 0; h.lift = 0; h.tok = (h.tok || 0) + 1; } sv.man.lean = 0; }
      }
    }
    for (const b of this.board) { b.fly = false; b.flip = 1; if (b.card) b.state = 'up'; }
    this._syncPotV();
    const dm = this.dealer;
    if (hard) { for (const h of dm.hand) { h.w = 0; h.tok = (h.tok || 0) + 1; } dm.lean = 0; }
  }

  _syncPotV() {
    const amounts = this.pots.length ? this.pots.map((p) => p.amount) : this.dead > 0 ? [this.dead] : [];
    this.potV = amounts.map((a) => ({ amount: a, alpha: 1, hide: false }));
  }

  _seatPile(sv) {
    if (sv.dStack <= 0) return null;
    const key = sv.dStack + '|' + this.bb + '|' + this._artGen;
    if (sv.pileKey !== key) {
      sv.pileKey = key;
      sv.pileSprite = fitPile(this.chipArt.pile(visualGroups(sv.dStack, this.bb, this.minD), 'stack', sv.seat), this.L, this.L.seats[sv.seat], false);
    }
    return sv.pileSprite;
  }

  _betPile(sv) {
    if (sv.dBet <= 0) return null;
    const key = sv.dBet + '|' + this.bb + '|' + this._artGen;
    if (sv.betKey !== key) {
      sv.betKey = key;
      sv.betSprite = fitPile(this.chipArt.pile(visualGroups(sv.dBet, this.bb, this.minD, true), 'bet', sv.seat + 20), this.L, this.L.seats[sv.seat], true);
    }
    return sv.betSprite;
  }

  _pileFor(amount, style = 'bet', seed = 0, greedy = true) {
    if (amount <= 0) return null;
    return this.chipArt.pile(visualGroups(amount, this.bb, this.minD, greedy), style, seed);
  }

  _potPile(pv, i) {
    if (pv.amount <= 0) return null;
    const key = pv.amount + '|' + this.bb + '|' + this._artGen;
    if (pv.key !== key) { pv.key = key; pv.sprite = this.chipArt.pile(visualGroups(pv.amount, this.bb, this.minD), 'pot', 50 + i); }
    return pv.sprite;
  }

  _placeButton() {
    const L = this.L;
    if (!L || this.button == null || !L.seats[this.button]) { this.btn.visible = false; return; }
    const p = L.seats[this.button].button;
    this.btn.x = p.x; this.btn.y = p.y; this.btn.visible = true; this.btn.seat = this.button;
  }

  _seatOfId(id) {
    if (id == null) return -1;
    id = String(id);
    for (const sv of this.seats) if (sv.occ && sv.id === id) return sv.seat;
    return -1;
  }

  /** Index of the hand closest to a point. */
  _handNear(s, p) {
    const S = this.L.seats[s];
    const d0 = Math.hypot(S.rest[0].x - p.x, S.rest[0].y - p.y);
    const d1 = Math.hypot(S.rest[1].x - p.x, S.rest[1].y - p.y);
    return d0 <= d1 ? 0 : 1;
  }

  _restOf(man, i) {
    if (man === this.dealer) return this.L.dealerRest[i];
    for (const sv of this.seats) if (sv.man === man) return this.L.seats[sv.seat].rest[i];
    return { x: 0, y: 0 };
  }

  /** Current effective hand target. */
  _handAt(man, i) {
    const H = man.hand[i], R = this._restOf(man, i);
    return { x: lerp(R.x, H.x, H.w), y: lerp(R.y, H.y, H.w) };
  }

  /** Move hand i of a figure to (tx, ty) (absolute). */
  /**
   * Move hand i of a figure to (tx, ty) (absolute). Each hand carries an ownership token: a newer
   * move/release takes the hand over and older tweens stop writing to it, so a release that is not
   * awaited (to overlap gestures) can never fight the next gesture.
   */
  _moveHand(man, i, tx, ty, dur, ease = Ease.inOutQuad) {
    const H = man.hand[i];
    const from = this._handAt(man, i);
    const tok = (H.tok = (H.tok || 0) + 1);
    H.x = from.x; H.y = from.y; H.w = 1;
    return this._tw(dur, (e) => { if (H.tok === tok) { H.x = lerp(from.x, tx, e); H.y = lerp(from.y, ty, e); } }, ease);
  }

  _releaseHand(man, i, dur = 220) {
    const H = man.hand[i];
    const w0 = H.w;
    const tok = (H.tok = (H.tok || 0) + 1);
    return this._tw(dur, (e) => { if (H.tok === tok) H.w = w0 * (1 - e); }, Ease.inOutQuad);
  }

  /** Take over a hand for a custom per-frame tween; returns the token to check. */
  _grabHand(man, i) {
    const H = man.hand[i];
    const from = this._handAt(man, i);
    H.x = from.x; H.y = from.y; H.w = 1;
    return (H.tok = (H.tok || 0) + 1);
  }

  _tween(obj, key, to, dur, ease = Ease.inOutQuad, delay = 0) {
    const from = obj[key];
    return this._tw(dur, (e) => { obj[key] = lerp(from, to, e); }, ease, delay);
  }

  _tw(dur, fn, ease, delay) { return this.anim.tween(dur, fn, ease, delay); }
  _wait(ms) { return this.anim.wait(ms); }

  _addFly(o) { this.fly.push(o); return o; }
  _removeFly(o) { const i = this.fly.indexOf(o); if (i >= 0) this.fly.splice(i, 1); }

  /** Effects (floaters, bursts, banners, confetti) are skipped in instant mode / hidden tabs. */
  get _fxOn() { return !this.anim.skipping; }

  /**
   * Action floater ("FOLD", "RAISE TO 1,200", layer 9) for seat s: above the seat's plate, else above the head
   * (players seen from behind), below or beside the plate; never over a head, the hero's cards or another plate
   * (layout.placeFloater, change 0014).
   */
  _floater(s, text, style, life = 1.5) {
    const S = this.L.seats[s];
    if (!S || !this._fxOn) return;
    const st = this.styles[style] || this.styles.action;
    const pill = this.pills.get(text, st);
    const rise = this.L.u * 0.35;
    // where it can, off the hand pills and the shown cards on the table now (the last frame's: change 0016)
    const avoid = (this._handRects || []).concat(this._tableCards().shown.map((c) => c.R));
    const pos = placeFloater(this.L, s, pill.w, pill.h, rise, avoid);
    if (!pos) return;
    this.fx.floater(text, st, pos.x, pos.y, { seat: s, life, rise, scale: pos.scale, R: pos.R });
    this._wake();
  }

  /**
   * Seat s is about to lean in deep (change 0016): other seats' floaters in its lean lane fade out first (the
   * cards, labels, pills and plates never are in it: layout.placeLeans).
   */
  _clearLane(s) {
    const S = this.L && this.L.seats[s];
    if (S && S.leanRects) this.fx.dismissFloatersIn(S.leanRects, s);
  }

  // =============================================================================================
  // Event dispatch
  // =============================================================================================

  async _play(e) {
    if (!e || typeof e !== 'object' || this._destroyed) return;
    const g = this._gen;
    switch (e.t) {
      case 'handStart': await this._onHandStart(e, g); break;
      case 'post': await this._onPost(e, g); break;
      case 'deal': await this._onDeal(e, g); break;
      case 'turn': this.setTurn(e.seat, { deadline: e.deadline, total: e.total }); break;
      case 'act': await this._onAct(e, g); break;
      case 'return': await this._onReturn(e, g); break;
      case 'collect': await this._onCollect(e, g); break;
      case 'burn': await this._onBurn(e, g); break;
      case 'board': await this._onBoard(e, g); break;
      case 'reveal': await this._onReveal(e, g); break;
      case 'muck': await this._onMuck(e, g); break;
      case 'award': await this._onAward(e, g); break;
      case 'handEnd': await this._onHandEnd(e, g); break;
      case 'bust': await this._onBust(e, g); break;
      case 'seatFill': await this._onSeatFill(e, g); break;
      case 'levelUp': await this._onLevelUp(e, g); break;
      case 'break': await this._onBreak(e, g); break;
      case 'finalTable': this._banner('FINAL TABLE', 'Good luck!', 3); this._confettiCenter(); this.sound.win(); await this._wait(900); break;
      case 'bubble': this._banner('BUBBLE', 'Next elimination is out of the money', 2.6); await this._wait(600); break;
      case 'itm': this._banner('IN THE MONEY', 'Everyone left gets paid', 2.6); this._confettiCenter(); await this._wait(600); break;
      case 'tournamentEnd': this._banner('TOURNAMENT OVER', null, 3); await this._wait(600); break;
      default: break; // unknown events resolve immediately
    }
    if (g === this._gen) this._settle();
    this._wake();
  }

  // ---------------------------------------------------------------------------------------------
  async _onHandStart(e, g) {
    this.turn = null;
    this.fx.clear();
    // gather last hand's cards back to the dealer
    const L = this.L;
    const gathers = [];
    const flyBack = (x, y, w, rot, card, up, delay) => {
      const o = this._addFly({ type: 'card', x, y, w, rot, sx: 1, alpha: 1, card, faceUp: up });
      gathers.push(this._tw(330, (k) => {
        o.x = lerp(x, L.deck.x, k); o.y = lerp(y, L.deck.y, k); o.rot = lerp(rot, 0, k); o.w = lerp(w, L.smallW, k);
        o.alpha = 1 - seg(k, 0.7, 1); if (k > 0.35) o.faceUp = false;
      }, Ease.inOutCubic, delay).then(() => this._removeFly(o)));
    };
    let d = 0;
    for (let i = 0; i < 5; i++) {
      const b = this.board[i];
      if (b.state !== 'none') { flyBack(L.board[i].x, L.board[i].y, L.bw, 0, b.card, b.state === 'up', d); d += 25; }
      b.state = 'none'; b.card = null;
    }
    for (const sv of this.seats) {
      if (!sv.occ) continue;
      const slots = cardSlots(L, sv.seat, sv.revealP > 0.5);
      for (let k = 0; k < 2; k++) {
        const cv = sv.cardsV[k];
        if (cv.state !== 'none') { flyBack(slots[k].x, slots[k].y, slots[k].w, slots[k].rot, cv.card, cv.state === 'up', d); d += 18; }
        cv.state = 'none'; cv.card = null;
      }
    }
    if (this.burnN || this.muckN) {
      const n = this.burnN + this.muckN;
      if (n) { flyBack(L.burn.x, L.burn.y, L.smallW, 0.3, null, false, 0); flyBack(L.muck.x, L.muck.y, L.smallW, -0.4, null, false, 30); }
    }
    this.burnN = 0; this.muckN = 0;
    if (gathers.length) this.sound.shuffle();

    // seats
    if (e.level) this._setLevel(e.level);
    const listed = new Set();
    for (const p of e.seats || []) {
      if (!this.seats[p.seat]) continue;
      listed.add(p.seat);
      const sv = this.seats[p.seat];
      if (!sv.occ || sv.id !== String(p.id)) this._occupy(sv, p);
      else { sv.name = p.name || sv.name; if (sv.man) sv.man.name = sv.name; }
      sv.stack = p.stack; sv.dStack = p.stack;
    }
    for (const sv of this.seats) {
      // A seated player with chips who is not listed is SITTING OUT this hand (engine 0008: a new player
      // between the button and the SB waits one hand): keep them seated, just not dealt in. Only clear
      // unlisted seats that hold no chips (a bust the controller never announced).
      if (sv.occ && !listed.has(sv.seat) && (e.seats || []).length && !(sv.stack > 0)) this._clearSeat(sv);
      sv.bet = 0; sv.dBet = 0; sv.folded = false; sv.allIn = false; sv.cards = null; sv.hasCards = false; sv.busted = false;
      sv.inHand = listed.has(sv.seat);
      this._resetHandVisuals(sv);
    }
    this.pots = []; this.dead = 0; this.potV = [];
    this.sbSeat = e.sbSeat; this.bbSeat = e.bbSeat;
    this.street = 'preflop';
    this._updateScale(true);

    // dealer button slides to its new seat
    const prev = this.btn.visible ? { x: this.btn.x, y: this.btn.y } : null;
    this.button = e.button;
    const target = L.seats[e.button] ? L.seats[e.button].button : null;
    let moveBtn = Promise.resolve();
    if (target) {
      if (!prev) { this.btn.x = target.x; this.btn.y = target.y; }
      const from = prev || target;
      this.btn.visible = true;
      this.btn.seat = e.button;
      moveBtn = this._tw(480, (k) => {
        this.btn.x = lerp(from.x, target.x, k);
        this.btn.y = lerp(from.y, target.y, k) - bump(k) * L.u * 0.6;
        this.btn.rot = k * TAU;
      }, Ease.inOutCubic, 80);
    }
    await Promise.all([...gathers, moveBtn]);
  }

  // ---------------------------------------------------------------------------------------------
  async _onPost(e, g) {
    const sv = this.seats[e.seat];
    if (!sv || !sv.occ) return;
    sv.stack = e.stack;
    if (e.kind === 'ante') {
      this.dead += e.amount;
      await this._pushChips(e.seat, e.amount, 'pot', { quick: true, g });
    } else {
      sv.bet = e.bet;
      await this._pushChips(e.seat, e.amount, 'bet', { quick: true, g, toBet: e.bet });
    }
    if (g !== this._gen) return;
    this._floater(e.seat, e.kind === 'sb' ? 'SB ' + fmtAmount(e.amount) : e.kind === 'bb' ? 'BB ' + fmtAmount(e.amount) : 'ANTE ' + fmtAmount(e.amount), 'bet', 1.0);
    if (e.allIn) { sv.allIn = true; this._allInMoment(e.seat, false); }
  }

  // ---------------------------------------------------------------------------------------------
  async _onDeal(e, g) {
    const L = this.L;
    const order = (e.order || []).filter((s) => this.seats[s] && this.seats[s].occ);
    const cards = e.cards || {};
    const n = order.length;
    if (!n) return;
    for (const s of order) {
      const sv = this.seats[s];
      sv.hasCards = true; sv.inHand = true;
      const known = cards[s] || cards[String(s)];
      sv.cards = known && known.length === 2 ? known.slice() : null;
      for (const cv of sv.cardsV) { cv.state = 'none'; cv.card = null; cv.flip = 1; }
    }
    this.sound.shuffle();
    const stagger = 85, flight = 300;
    const total = 2 * n;
    const dm = this.dealer;
    const jobs = [];
    // dealer's right hand pitches: one swing per card
    const H = dm.hand[1];
    this._grabHand(dm, 1); H.x = L.deck.x + L.u * 0.4; H.y = L.deck.y;
    const targets = [];
    for (let i = 0; i < total; i++) {
      const s = order[i % n], k = Math.floor(i / n);
      targets.push(cardSlots(L, s, false)[k]);
    }
    const swingDur = (total - 1) * stagger + 160;
    jobs.push(this._tw(swingDur, (kk, p) => {
      const tt = p * swingDur;
      const idx = Math.min(total - 1, Math.floor(tt / stagger));
      const local = clamp((tt - idx * stagger) / stagger, 0, 1);
      const tg = targets[idx];
      const dx = tg.x - L.deck.x, dy = tg.y - L.deck.y;
      const dl = Math.hypot(dx, dy) || 1;
      const reach = bump(local) * L.u * 1.1;
      H.x = L.deck.x + L.u * 0.35 + (dx / dl) * reach;
      H.y = L.deck.y + L.u * 0.1 + (dy / dl) * reach;
      dm.lean = 0.25 + 0.15 * bump(local);
    }, Ease.linear));
    for (let i = 0; i < total; i++) {
      const s = order[i % n], k = Math.floor(i / n);
      const sv = this.seats[s];
      const tg = targets[i];
      const o = { type: 'card', x: L.deck.x, y: L.deck.y, w: L.smallW, rot: 0, sx: 1, alpha: 0, card: null, faceUp: false };
      const spin = (Math.random() < 0.5 ? -1 : 1) * (Math.PI * (1 + Math.random()));
      jobs.push(this._tw(flight, (q) => {
        if (q > 0 && o.alpha === 0) { this._addFly(o); o.alpha = 1; }
        o.x = lerp(L.deck.x, tg.x, q);
        o.y = lerp(L.deck.y, tg.y, q) - bump(q) * L.u * 0.35;
        o.rot = lerp(spin, tg.rot, q);
        o.w = lerp(L.smallW * 0.9, tg.w, q);
      }, Ease.outCubic, i * stagger).then(() => {
        this._removeFly(o);
        sv.cardsV[k].state = 'down';
        if (s === this.hero && sv.cards) sv.cardsV[k].card = sv.cards[k];
        if (sv.man) sv.man.hasCards = true;
        if (i % 3 === 0) this.sound.card();
      }));
    }
    // first card leaves immediately so the flight list never starts empty
    await Promise.all(jobs);
    if (g !== this._gen) return;
    await this._releaseHand(dm, 1, 160);
    dm.lean = 0;
    // hero peeks: flip own cards face up
    const hs = this.hero != null ? this.seats[this.hero] : null;
    if (hs && hs.cards && hs.hasCards) {
      hs.man && (hs.man.lookDown = 1);
      await Promise.all([0, 1].map((k) => this._flipCard(hs.cardsV[k], hs.cards[k], 260, k * 90)));
      if (hs.man) this._tween(hs.man, 'lookDown', 0, 400);
    }
  }

  _flipCard(cv, card, dur = 260, delay = 0) {
    let swapped = false;
    return this._tw(dur, (k) => {
      cv.flip = Math.abs(Math.cos(Math.PI * k));
      cv.lift = bump(k) * this.L.u * 0.25;
      if (!swapped && k >= 0.5) { swapped = true; cv.state = 'up'; cv.card = card; this.sound.flip(); }
    }, Ease.inOutSine, delay).then(() => { cv.flip = 1; cv.lift = 0; cv.state = 'up'; cv.card = card; });
  }

  // ---------------------------------------------------------------------------------------------
  async _onAct(e, g) {
    const s = e.seat;
    const sv = this.seats[s];
    if (!sv || !sv.occ) return;
    if (this.turn && this.turn.seat === s) this.turn = null;
    const a = e.action;
    const prevBet = sv.bet;
    if (e.stack != null) sv.stack = e.stack;
    if (e.to != null && a !== 'fold' && a !== 'check') sv.bet = e.to;
    if (a === 'fold') {
      sv.folded = true;
      this._floater(s, 'FOLD', 'fold');
      await this._foldAnim(s, g);
      return;
    }
    if (a === 'check') {
      this._floater(s, 'CHECK', 'check');
      await this._checkAnim(s, g);
      return;
    }
    const amount = Math.max(0, e.amount || 0);
    const allIn = a === 'allin' || !!e.allIn;
    if (allIn) {
      sv.allIn = true;
      await this._shoveAnim(s, amount, e.to != null ? e.to : prevBet + amount, g);
      return;
    }
    const label = a === 'call' ? 'CALL ' + fmtAmount(amount) : a === 'bet' ? 'BET ' + fmtAmount(e.to) : 'RAISE TO ' + fmtAmount(e.to);
    this._floater(s, label, a === 'call' ? 'call' : 'raise');
    const variant = e.fx || pickVariant(sv.profile);
    await this._betAnim(s, amount, e.to != null ? e.to : prevBet + amount, variant, g);
  }

  async _foldAnim(s, g) {
    const L = this.L, sv = this.seats[s], man = sv.man;
    const slots = cardSlots(L, s, sv.revealP > 0.5);
    const hasCards = sv.cardsV.some((c) => c.state !== 'none');
    if (!man || !hasCards) { if (man) this._tween(man, 'dim', 1, 300); return; }
    const mid = { x: (slots[0].x + slots[1].x) / 2, y: (slots[0].y + slots[1].y) / 2 };
    const i = this._handNear(s, mid);
    await this._moveHand(man, i, mid.x, mid.y, 140, Ease.outQuad);
    if (g !== this._gen) return;
    // flick: the hand snaps toward the muck, the cards slide there face down
    const tgt = L.muck;
    const jobs = [];
    for (let k = 0; k < 2; k++) {
      const cv = sv.cardsV[k];
      if (cv.state === 'none') continue;
      const sl = slots[k];
      const o = this._addFly({ type: 'card', x: sl.x, y: sl.y, w: sl.w, rot: sl.rot, sx: 1, alpha: 1, card: cv.card, faceUp: cv.state === 'up' });
      cv.state = 'none';
      const spin = (Math.random() - 0.5) * 4;
      const ex = tgt.x + (Math.random() - 0.5) * L.u, ey = tgt.y + (Math.random() - 0.5) * L.u * 0.5;
      jobs.push(this._tw(300, (q) => {
        o.x = lerp(sl.x, ex, q); o.y = lerp(sl.y, ey, q) - bump(q) * L.u * 0.5;
        o.rot = lerp(sl.rot, spin, q); o.w = lerp(sl.w, L.smallW, q);
        if (o.faceUp) { o.sx = Math.abs(Math.cos(Math.PI * Math.min(1, q * 2))); if (q > 0.25) o.faceUp = false; }
        else o.sx = Math.max(0.15, Math.abs(Math.cos(Math.PI * seg(q, 0.25, 0.75))));
      }, Ease.outQuad, k * 40).then(() => { this._removeFly(o); this.muckN++; }));
    }
    this.sound.card();
    const H = man.hand[i];
    const hx = H.x, hy = H.y;
    jobs.push(this._tw(160, (q) => { H.x = lerp(hx, lerp(hx, tgt.x, 0.18), q); H.y = lerp(hy, lerp(hy, tgt.y, 0.18), q); }, Ease.outQuad));
    jobs.push(this._tween(man, 'dim', 1, 320, Ease.inOutQuad, 100));
    await Promise.all(jobs);
    if (g !== this._gen) return;
    await this._releaseHand(man, i, 150);
  }

  async _checkAnim(s, g) {
    const L = this.L, S = L.seats[s], sv = this.seats[s], man = sv.man;
    if (!man) return;
    const p = { x: S.felt.x - S.nx * 1.7 * L.u + S.tx * 0.3 * L.u, y: S.felt.y - S.ny * 1.7 * L.u + S.ty * 0.3 * L.u };
    if (S.hero) { p.x = S.felt.x + 0.2 * L.u; p.y = S.felt.y - 2.2 * L.u; }
    const i = this._handNear(s, p);
    await this._moveHand(man, i, p.x, p.y, 170, Ease.outQuad);
    if (g !== this._gen) return;
    const H = man.hand[i];
    let k1 = false, k2 = false;
    this.sound.knock();
    await this._tw(320, (q) => {
      const t2 = q * 2;
      H.lift = 0.5 * Math.abs(Math.sin(t2 * Math.PI));
      if (!k1 && t2 > 0.95) { k1 = true; }
      if (!k2 && t2 > 1.95) { k2 = true; }
      man.lean = 0.25 * bump(q);
    }, Ease.linear);
    H.lift = 0;
    if (g !== this._gen) return;
    await this._releaseHand(man, i, 180);
  }

  /** One-hand push of `amount` from the pile to the bet spot (dest 'bet') or the pot (dest 'pot'). */
  async _pushChips(s, amount, dest, o = {}) {
    const L = this.L, S = L.seats[s], sv = this.seats[s], man = sv.man;
    const g = o.g == null ? this._gen : o.g;
    const toBet = o.toBet != null ? o.toBet : sv.dBet + amount;
    const q = o.quick ? 0.6 : 1;
    if (!man || amount <= 0) { if (dest === 'bet') sv.dBet = toBet; return; }
    this._clearLane(s);
    const from = { x: S.stack.x, y: S.stack.y + L.chipRy * 0.6 };
    const to = dest === 'pot' ? this._potTarget() : { x: S.bet.x, y: S.bet.y };
    const i = this._handNear(s, from);
    // reach behind the pile
    const back = { x: from.x + S.nx * 0.5 * L.u, y: from.y + S.ny * 0.5 * L.u };
    await this._moveHand(man, i, back.x, back.y, 190 * q, Ease.outQuad);
    if (g !== this._gen) return;
    sv.dStack = sv.stack;
    const sprite = this._pileFor(amount, 'fly', s);
    const f = this._addFly({ type: 'pile', sprite, x: from.x, y: from.y, alpha: 1 });
    this.sound.chip(2);
    const rel = { x: lerp(from.x, to.x, 0.62), y: lerp(from.y, to.y, 0.62) };
    const H = man.hand[i];
    const hx0 = H.x, hy0 = H.y;
    await this._tw(330 * q, (k) => {
      f.x = lerp(from.x, rel.x, k); f.y = lerp(from.y, rel.y, k);
      H.x = lerp(hx0, rel.x + S.nx * 0.5 * L.u, k); H.y = lerp(hy0, rel.y + S.ny * 0.5 * L.u, k);
      man.lean = 0.55 * k;
    }, Ease.inOutQuad);
    if (g !== this._gen) { this._removeFly(f); return; }
    // release: chips glide on, the hand comes home
    const glide = this._tw(230 * q, (k) => { f.x = lerp(rel.x, to.x, k); f.y = lerp(rel.y, to.y, k); }, Ease.outCubic);
    const home = Promise.all([this._releaseHand(man, i, 260 * q), this._tween(man, 'lean', 0, 260 * q)]);
    await glide;
    this._removeFly(f);
    if (dest === 'bet') sv.dBet = toBet;
    else this._syncDeadPot();
    this.sound.chip(1);
    await home;
  }

  _syncDeadPot() {
    if (this.pots.length) return;
    if (!this.potV.length) this.potV.push({ amount: 0, alpha: 1, hide: false });
    this.potV[0].amount = this.dead;
  }

  _potTarget() {
    const k = Math.max(1, this.potV.length);
    return this._potSpots(k)[0];
  }

  async _betAnim(s, amount, to, variant, g) {
    if (variant === 'flick') return this._flickAnim(s, amount, to, g);
    if (variant === 'count') return this._countAnim(s, amount, to, g);
    if (variant === 'splash') return this._splashAnim(s, amount, to, g);
    return this._pushChips(s, amount, 'bet', { g, toBet: to });
  }

  /** (b) flick / flip chips one or a few at a time in little arcs with spin. */
  async _flickAnim(s, amount, to, g) {
    const L = this.L, S = L.seats[s], sv = this.seats[s], man = sv.man;
    if (!man || amount <= 0) { sv.dBet = to; return; }
    const startBet = sv.dBet;
    const from = { x: S.stack.x, y: S.stack.y };
    const i = this._handNear(s, from);
    await this._moveHand(man, i, from.x, from.y - L.u * 0.2, 140, Ease.outQuad);
    if (g !== this._gen) return;
    sv.dStack = sv.stack;
    const discs = discList(visualGroups(amount, this.bb, this.minD, true), 10);
    const tosses = clamp(Math.ceil(discs.length / 3), 1, 4);
    const per = Math.ceil(discs.length / tosses);
    // the hand moves up to a "flick point" a little toward the bet
    const fp = { x: lerp(from.x, S.bet.x, 0.35), y: lerp(from.y, S.bet.y, 0.35) - L.u * 0.3 };
    await this._moveHand(man, i, fp.x, fp.y, 110, Ease.outQuad);
    if (g !== this._gen) return;
    const H = man.hand[i];
    const jobs = [];
    let landed = 0;
    for (let t = 0; t < tosses; t++) {
      const chunk = discs.slice(t * per, (t + 1) * per);
      const delay = t * 110;
      // wrist flick
      jobs.push(this._tw(130, (k) => { H.x = fp.x + (S.bet.x - fp.x) * 0.12 * bump(k); H.y = fp.y + (S.bet.y - fp.y) * 0.12 * bump(k) - bump(k) * L.u * 0.15; }, Ease.linear, delay));
      chunk.forEach((di, j) => {
        const ox = (Math.random() - 0.5) * L.chipR * 1.2, oy = (Math.random() - 0.5) * L.chipRy;
        const o = { type: 'disc', di, x: fp.x, y: fp.y, sy: 1, var: (j + t) % 3, alpha: 0 };
        const spins = 2 + Math.random() * 2;
        const h = L.u * (0.9 + Math.random() * 0.6);
        jobs.push(this._tw(290, (k) => {
          if (o.alpha === 0) { this._addFly(o); o.alpha = 1; }
          o.x = lerp(fp.x, S.bet.x + ox, k);
          o.y = lerp(fp.y, S.bet.y + oy, k) - bump(k) * h;
          o.sy = Math.cos(k * spins * TAU); o.scale = 1 + 0.5 * bump(k);
        }, Ease.linear, delay + 30 + j * 35).then(() => {
          this._removeFly(o);
          landed++;
          sv.dBet = Math.round(startBet + ((to - startBet) * landed) / discs.length);
          this.sound.chip(1);
        }));
      });
    }
    await Promise.all(jobs);
    sv.dBet = to;
    if (g !== this._gen) return;
    await this._releaseHand(man, i, 170);
  }

  /** (c) count & drop: pick chips off the pile, carry them over the bet spot and drop them one by one. */
  async _countAnim(s, amount, to, g) {
    const L = this.L, S = L.seats[s], sv = this.seats[s], man = sv.man;
    if (!man || amount <= 0) { sv.dBet = to; return; }
    this._clearLane(s);
    const startBet = sv.dBet;
    const from = { x: S.stack.x, y: S.stack.y };
    const i = this._handNear(s, from);
    await this._moveHand(man, i, from.x, from.y - L.u * 0.25, 150, Ease.outQuad);
    if (g !== this._gen) return;
    sv.dStack = sv.stack;
    const discs = discList(visualGroups(amount, this.bb, this.minD, true), 8).reverse();
    const col = this._addFly({ type: 'discs', list: discs.slice(), x: from.x, y: from.y - L.u * 0.25, alpha: 1 });
    this.sound.chip(2);
    const H = man.hand[i];
    const over = { x: S.bet.x, y: S.bet.y - L.u * 0.7 };
    const h0 = { x: H.x, y: H.y };
    // carry
    await this._tw(260, (k) => {
      H.x = lerp(h0.x, over.x, k); H.y = lerp(h0.y, over.y, k) - bump(k) * L.u * 0.3;
      col.x = H.x; col.y = H.y + L.u * 0.15;
      man.lean = 0.6 * k;
    }, Ease.inOutQuad);
    if (g !== this._gen) { this._removeFly(col); return; }
    // drop one by one
    const n = discs.length;
    const stepMs = Math.max(30, Math.min(65, 300 / n));
    for (let j = 0; j < n; j++) {
      const di = col.list.shift();
      const o = this._addFly({ type: 'disc', di, x: col.x, y: col.y, sy: 1, var: j % 3, alpha: 1 });
      const y0 = col.y;
      this._tw(stepMs * 1.4, (k) => { o.y = lerp(y0, S.bet.y, k * k); o.x = lerp(col.x, S.bet.x, k); }, Ease.linear).then(() => {
        this._removeFly(o);
        sv.dBet = Math.round(startBet + ((to - startBet) * (j + 1)) / n);
        this.sound.chip(1);
      });
      await this._wait(stepMs);
      if (g !== this._gen) { this._removeFly(col); return; }
    }
    await this._wait(stepMs * 1.4);
    this._removeFly(col);
    sv.dBet = to;
    await Promise.all([this._releaseHand(man, i, 180), this._tween(man, 'lean', 0, 180)]);
  }

  /** (d) splash (maniac): a showy throw, chips scatter around the bet spot, then get tidied. */
  async _splashAnim(s, amount, to, g) {
    const L = this.L, S = L.seats[s], sv = this.seats[s], man = sv.man;
    if (!man || amount <= 0) { sv.dBet = to; return; }
    this._clearLane(s);
    const startBet = sv.dBet;
    const from = { x: S.stack.x, y: S.stack.y };
    const i = this._handNear(s, from);
    await this._moveHand(man, i, from.x, from.y - L.u * 0.2, 150, Ease.outQuad);
    if (g !== this._gen) return;
    sv.dStack = sv.stack;
    const H = man.hand[i];
    // wind up
    const wind = { x: from.x + S.nx * 0.8 * L.u, y: from.y + S.ny * 0.8 * L.u - L.u * 0.4 };
    await this._moveHand(man, i, wind.x, wind.y, 150, Ease.outQuad);
    if (g !== this._gen) return;
    man.shock = 0.6;
    const thr = { x: lerp(from.x, S.bet.x, 0.5), y: lerp(from.y, S.bet.y, 0.5) };
    const discs = discList(visualGroups(amount, this.bb, this.minD, true), 14);
    const jobs = [this._moveHand(man, i, thr.x, thr.y, 120, Ease.inQuad), this._tween(man, 'lean', 0.9, 120)];
    const spots = [];
    discs.forEach((di, j) => {
      const a = Math.random() * TAU, r = L.u * (0.35 + Math.random() * 0.95);
      const ex = S.bet.x + Math.cos(a) * r, ey = S.bet.y + Math.sin(a) * r * 0.55;
      const o = { type: 'disc', di, x: wind.x, y: wind.y, sy: 1, var: j % 3, alpha: 0 };
      spots.push(o);
      const spins = 1.5 + Math.random() * 2.5;
      jobs.push(this._tw(380, (k) => {
        if (o.alpha === 0) { this._addFly(o); o.alpha = 1; }
        o.x = lerp(thr.x, ex, k); o.y = lerp(thr.y, ey, k) - bump(k) * L.u * (0.8 + Math.random() * 0.05);
        o.sy = Math.cos(k * spins * TAU); o.scale = 1 + 0.55 * bump(k);
      }, Ease.outQuad, 90 + j * 14).then(() => { o.sy = 1; this.sound.chip(1); }));
    });
    await Promise.all(jobs);
    man.shock = 0;
    if (g !== this._gen) { for (const o of spots) this._removeFly(o); return; }
    const home = Promise.all([this._releaseHand(man, i, 260), this._tween(man, 'lean', 0, 260)]);
    await this._wait(90);
    // tidy into the bet stack
    await Promise.all(spots.map((o, j) => {
      const x0 = o.x, y0 = o.y;
      return this._tw(180, (k) => { o.x = lerp(x0, S.bet.x, k); o.y = lerp(y0, S.bet.y, k); }, Ease.inOutQuad, j * 8).then(() => {
        this._removeFly(o);
        sv.dBet = Math.round(startBet + ((to - startBet) * (j + 1)) / spots.length);
      });
    }));
    sv.dBet = to;
    await home;
  }

  /**
   * All-in shove (QA-14): both hands cup the back of the WHOLE pile, the player leans in over the rail and slides
   * every column all the way to the betting line in ~900 ms (1x), the hands staying behind the chips; the big
   * "ALL IN" floater pops as the chips start to move and the burst / shake hit when they reach the line. The plate
   * badge waits for the shove (sv.shoving), so it can no longer appear ~850 ms before the chips move.
   */
  async _shoveAnim(s, amount, to, g) {
    const L = this.L, S = L.seats[s], sv = this.seats[s], man = sv.man;
    const before = sv.dStack;
    if (!man) { sv.dBet = to; this._allInMoment(s, true); return; }
    sv.shoving = true;
    this._clearLane(s);
    const pileAmt = Math.max(before, amount);
    const groups = visualGroups(pileAmt, this.bb, this.minD);
    const cols = this._columnsFor(groups, 'stack', s);
    const P = { x: S.stack.x, y: S.stack.y };
    const dest = { x: S.bet.x, y: S.bet.y };
    // push direction (pile -> betting line) and its perpendicular
    const dl = Math.hypot(dest.x - P.x, dest.y - P.y) || 1;
    const ux = (dest.x - P.x) / dl, uy = (dest.y - P.y) / dl, px = -uy, py = ux;
    const half = Math.max(L.u * 0.5 * S.k, cols.halfW + L.chipR * 0.55);
    const back = L.chipR * 1.25 + L.u * 0.12;
    const hA = { x: P.x - ux * back + px * half, y: P.y - uy * back + py * half };
    const hB = { x: P.x - ux * back - px * half, y: P.y - uy * back - py * half };
    // map hands: hand 0 is the screen-left (or upper) one
    const pickA = S.view === 'side' ? (hA.y <= hB.y ? hA : hB) : (hA.x <= hB.x ? hA : hB);
    const pickB = pickA === hA ? hB : hA;
    man.shock = 1;
    // 1. both hands to the back corners of the pile, starting to lean in
    await Promise.all([
      this._moveHand(man, 0, pickA.x, pickA.y, 280, Ease.outQuad),
      this._moveHand(man, 1, pickB.x, pickB.y, 280, Ease.outQuad),
      this._tween(man, 'lean', 0.5, 280),
    ]);
    if (g !== this._gen) { sv.shoving = false; return; }
    // 2. the whole pile becomes flying columns; the ALL IN floater pops with the push
    sv.dStack = sv.stack;
    const flies = cols.list.map((c) => this._addFly({ type: 'col', v: c.v, n: c.n, x: P.x + c.x, y: P.y + c.y, ox: c.x, oy: c.y, alpha: 1 }));
    const scat = flies.map((_, j) => ({ x: (Math.sin(j * 12.9898) * 0.5) * L.chipR * 1.2, y: (Math.cos(j * 78.233) * 0.5) * L.chipRy * 1.2, d: ((j * 37) % 10) / 100 }));
    this.sound.allin();
    this._floater(s, 'ALL IN ' + fmtAmount(to), 'allin', 2.1);
    const H0 = man.hand[0], H1 = man.hand[1];
    const a0 = { x: H0.x, y: H0.y }, a1 = { x: H1.x, y: H1.y };
    // 3. the slide: all the way to the line, the hands behind the chips, the chest coming over the rail
    await this._tw(900, (k, raw) => {
      const dx = (dest.x - P.x) * k, dy = (dest.y - P.y) * k;
      H0.x = a0.x + dx; H0.y = a0.y + dy; H1.x = a1.x + dx; H1.y = a1.y + dy;
      flies.forEach((f, j) => {
        const kk = clamp(k * (1 + scat[j].d) - scat[j].d * 0.5, 0, 1);
        const spread = 0.3 + 0.7 * raw; // the columns loosen a little as they slide
        f.x = P.x + f.ox * (1 - 0.15 * raw) + (dest.x - P.x) * kk + scat[j].x * spread;
        f.y = P.y + f.oy * (1 - 0.15 * raw) + (dest.y - P.y) * kk + scat[j].y * spread;
      });
      man.lean = 0.5 + 0.5 * Math.min(1, raw * 1.4);
    }, Ease.inOutQuad);
    if (g !== this._gen) { for (const f of flies) this._removeFly(f); sv.shoving = false; return; }
    // 4. impact at the line: burst, sparks, shake; the chips settle into the bet pile
    this._allInMoment(s, true, false);
    for (const f of flies) this._removeFly(f);
    sv.dBet = to;
    sv.shoving = false;
    // 5. sit back
    await Promise.all([this._releaseHand(man, 0, 380), this._releaseHand(man, 1, 380), this._tween(man, 'lean', 0, 420)]);
    man.shock = 0;
    man.lean = 0;
  }

  _columnsFor(groups, style, seed) {
    // mirror ChipArt.pile() geometry so flying columns line up with the pile they replace
    const sprite = this.chipArt.pile(groups, style, seed);
    const list = (sprite && sprite.cols) || [];
    let halfW = 0;
    for (const c of list) halfW = Math.max(halfW, Math.abs(c.x));
    return { sprite, list, halfW };
  }

  _allInMoment(s, big, floater = true) {
    const L = this.L, S = L.seats[s], sv = this.seats[s];
    sv.badgePop = 1;
    const at = big ? S.bet : S.stack;
    if (this._fxOn) {
      this.fx.burst(at.x, at.y, L.u * (big ? 4.2 : 2.6));
      this.fx.sparks(at.x, at.y, big ? 26 : 10, L.u * 9);
      if (big) this.fx.shake(L.u * 0.28, 0.4);
    }
    if (floater) this._floater(s, 'ALL IN' + (sv.bet ? ' ' + fmtAmount(sv.bet) : ''), 'allin', 1.9);
    this._tw(500, (k) => { sv.badgePop = 1 - k; }, Ease.outQuad);
    this._wake();
  }

  // ---------------------------------------------------------------------------------------------
  async _onReturn(e, g) {
    const L = this.L, s = e.seat, sv = this.seats[s];
    if (!sv || !sv.occ) return;
    const S = L.seats[s];
    sv.bet = Math.max(0, sv.bet - e.amount);
    sv.stack += e.amount;
    if (sv.stack > 0) sv.allIn = false; // an uncalled all-in is no longer all-in
    const sprite = this._pileFor(e.amount, 'fly', s);
    sv.dBet = sv.bet;
    const f = this._addFly({ type: 'pile', sprite, x: S.bet.x, y: S.bet.y, alpha: 1 });
    this._floater(s, 'RETURNED ' + fmtAmount(e.amount), 'small', 1.2);
    await this._tw(420, (k) => { f.x = lerp(S.bet.x, S.stack.x, k); f.y = lerp(S.bet.y, S.stack.y, k); }, Ease.inOutCubic);
    this._removeFly(f);
    sv.dStack = sv.stack;
    this.sound.chip(2);
  }

  async _onCollect(e, g) {
    const L = this.L;
    const newPots = (e.pots || []).map((p) => ({ amount: p.amount, eligible: p.eligible || [] }));
    const center = this._potSpots(Math.max(1, this.potV.length))[0] || L.pot;
    const jobs = [];
    let d = 0;
    for (const sv of this.seats) {
      if (!sv.occ || sv.dBet <= 0) continue;
      const S = L.seats[sv.seat];
      const sprite = this._betPile(sv);
      const f = this._addFly({ type: 'pile', sprite, x: S.bet.x, y: S.bet.y, alpha: 1 });
      sv.dBet = 0;
      const tx = center.x + (Math.random() - 0.5) * L.u * 0.8, ty = center.y + (Math.random() - 0.5) * L.u * 0.3;
      jobs.push(this._tw(430, (k) => { f.x = lerp(S.bet.x, tx, k); f.y = lerp(S.bet.y, ty, k); }, Ease.inOutCubic, d).then(() => this._removeFly(f)));
      d += 35;
    }
    for (const sv of this.seats) sv.bet = 0;
    if (jobs.length) this.sound.chip(4, 0.06);
    await Promise.all(jobs);
    if (g !== this._gen) return;
    // pots re-form (side pots slide apart)
    const prevAmounts = this.potV.map((p) => p.amount);
    this.pots = newPots;
    this.dead = 0;
    this._syncPotV();
    if (this.potV.length > 1 && prevAmounts.length <= 1) {
      const spots = this._potSpots(this.potV.length);
      for (const pv of this.potV) pv.alpha = 0;
      await this._tw(240, (k) => { for (const pv of this.potV) pv.alpha = k; }, Ease.outQuad);
      void spots;
    }
  }

  // ---------------------------------------------------------------------------------------------
  async _onBurn(e, g) {
    const L = this.L, dm = this.dealer;
    await this._moveHand(dm, 1, L.deck.x + L.u * 0.15, L.deck.y - L.u * 0.1, 110, Ease.outQuad);
    if (g !== this._gen) return;
    const o = this._addFly({ type: 'card', x: L.deck.x, y: L.deck.y - 2, w: L.smallW, rot: -0.06, sx: 1, alpha: 1, card: null, faceUp: false });
    const H = dm.hand[1];
    const h0 = { x: H.x, y: H.y };
    const end = { x: L.burn.x + this.burnN * L.smallW * 0.14, y: L.burn.y + this.burnN * L.smallW * 0.06 };
    // burnt cards lie sideways: instantly distinguishable from dealt or mucked cards
    const endRot = Math.PI / 2 - 0.12 + this.burnN * 0.1;
    this.sound.card();
    if (this._fxOn) this.fx.floater('BURN', this.styles.burn, L.burn.x, L.burn.y - L.smallW * 1.05, { life: 1.3, rise: L.u * 0.3 });
    // slow, deliberate palm-down slide (distinct from a pitched card): lift off the deck, glide, tuck
    await this._tw(400, (k) => {
      o.x = lerp(L.deck.x, end.x, k); o.y = lerp(L.deck.y - 2, end.y, k) - bump(k) * L.u * 0.25; o.rot = lerp(-0.06, endRot, k);
      H.x = lerp(h0.x, end.x + L.u * 0.1, k); H.y = lerp(h0.y, end.y - L.u * 0.15, k) - bump(k) * L.u * 0.25;
      dm.lean = 0.35 * bump(k);
    }, Ease.inOutCubic);
    this._removeFly(o);
    this.burnN++;
    this._releaseHand(dm, 1, 160); // not awaited: the next dealer gesture takes the hand over
  }

  async _onBoard(e, g) {
    const L = this.L, dm = this.dealer;
    const all = e.board || [];
    const newCards = e.cards || [];
    // hand names tabled earlier (all-in reveals) are stale once more board cards come; the award
    // re-labels the winner with the final hand
    for (const sv of this.seats) if (sv.handLabel && !sv.handWin) sv.handLabel = null;
    const start = Math.max(0, all.length - newCards.length);
    const idxs = newCards.map((_, k) => start + k).filter((i) => i < 5);
    if (!idxs.length) return;
    // slide face down from the deck to the board spots
    const H = dm.hand[1];
    this._grabHand(dm, 1); const h0 = { x: H.x, y: H.y };
    const jobs = [];
    idxs.forEach((bi, k) => {
      const spot = L.board[bi];
      const o = { type: 'card', x: L.deck.x, y: L.deck.y, w: L.smallW, rot: 0, sx: 1, alpha: 0, card: null, faceUp: false };
      jobs.push(this._tw(220, (q) => {
        if (o.alpha === 0) { this._addFly(o); o.alpha = 1; }
        o.x = lerp(L.deck.x, spot.x, q); o.y = lerp(L.deck.y, spot.y, q); o.w = lerp(L.smallW, L.bw, q);
        if (k === 0) { H.x = lerp(h0.x, lerp(L.deck.x, spot.x, 0.45), q); H.y = lerp(h0.y, lerp(L.deck.y, spot.y, 0.45), q); dm.lean = 0.5 * q; }
      }, Ease.outCubic, k * 100).then(() => {
        this._removeFly(o);
        this.board[bi].state = 'down'; this.board[bi].card = null; this.board[bi].flip = 1;
        this.sound.card();
      }));
    });
    await Promise.all(jobs);
    if (g !== this._gen) return;
    // flip (flop: one by one with a slight stagger)
    const flips = idxs.map((bi, k) => this._flipBoard(bi, newCards[k], 250, k * 85));
    const hand = this._tw(250 + (idxs.length - 1) * 85, (q) => {
      const span = idxs.length > 1 ? L.board[idxs[idxs.length - 1]].x - L.board[idxs[0]].x : 0;
      H.x = L.board[idxs[0]].x + span * q; H.y = L.board[idxs[0]].y - L.bh * 0.2 - bump(q) * L.u * 0.4;
    }, Ease.inOutSine);
    await Promise.all([...flips, hand]);
    this._releaseHand(dm, 1, 180); // not awaited (overlaps the next event)
    this._tween(dm, 'lean', 0, 180);
  }

  _flipBoard(bi, card, dur, delay) {
    const b = this.board[bi];
    let sw = false;
    return this._tw(dur, (k) => {
      b.flip = Math.abs(Math.cos(Math.PI * k));
      b.lift = bump(k) * this.L.u * 0.35;
      if (!sw && k >= 0.5) { sw = true; b.state = 'up'; b.card = card; this.sound.flip(); }
    }, Ease.inOutSine, delay).then(() => { b.flip = 1; b.lift = 0; b.state = 'up'; b.card = card; });
  }

  // ---------------------------------------------------------------------------------------------
  async _onReveal(e, g) {
    const s = e.seat, sv = this.seats[s];
    if (!sv || !sv.occ) return;
    const cards = e.cards && e.cards.length === 2 ? e.cards.slice() : sv.cards;
    sv.cards = cards;
    sv.hasCards = true;
    const label = handPill(e.hand);
    if (s === this.hero) {
      for (let k = 0; k < 2; k++) { sv.cardsV[k].state = 'up'; sv.cardsV[k].card = cards ? cards[k] : null; }
      sv.handLabel = label;
      if (sv.man) { sv.man.lookDown = 0; }
      await this._wait(350);
      return;
    }
    sv.revealed = true;
    for (const cv of sv.cardsV) if (cv.state === 'none') cv.state = 'down';
    const grow = this._tween(sv, 'revealP', 1, 300, Ease.outBack);
    const flips = [0, 1].map((k) => (sv.cardsV[k].state === 'up' ? Promise.resolve() : this._flipCard(sv.cardsV[k], cards ? cards[k] : null, 280, 60 + k * 100)));
    await Promise.all([grow, ...flips]);
    sv.handLabel = label;
    await this._wait(220);
  }

  async _onMuck(e, g) {
    const L = this.L, s = e.seat, sv = this.seats[s];
    if (!sv || !sv.occ) return;
    const slots = cardSlots(L, s, sv.revealP > 0.5);
    const jobs = [];
    for (let k = 0; k < 2; k++) {
      const cv = sv.cardsV[k];
      if (cv.state === 'none') continue;
      const sl = slots[k];
      const o = this._addFly({ type: 'card', x: sl.x, y: sl.y, w: sl.w, rot: sl.rot, sx: 1, alpha: 1, card: cv.card, faceUp: cv.state === 'up' });
      cv.state = 'none';
      jobs.push(this._tw(380, (q) => {
        o.x = lerp(sl.x, L.muck.x, q); o.y = lerp(sl.y, L.muck.y, q); o.w = lerp(sl.w, L.smallW, q); o.rot = lerp(sl.rot, 1.2, q);
        if (q > 0.3) o.faceUp = false;
      }, Ease.inOutCubic, k * 50).then(() => { this._removeFly(o); this.muckN++; }));
    }
    sv.hasCards = false;
    sv.handLabel = null;
    if (sv.man) this._tween(sv.man, 'slump', 1, 400);
    await Promise.all(jobs);
  }

  // ---------------------------------------------------------------------------------------------
  /**
   * Pot award (QA-13). At 1x:
   *   1. the dealer leans in and draws the pot in front of him with both hands (~340 ms; the pot is out of reach);
   *   2. a split pot divides into one pile per winner (~200 ms);
   *   3. the dealer PUSHES: hands and chips move together toward the winner for the first part of the trip, then
   *      the chips glide on the full distance to the winner's betting line (~820 ms in all, readable on a phone);
   *      the winner already reaches out with both arms to meet them;
   *   4. the winner rakes the chips in with both arms, leaning over the table (~480 ms), then cheers (not awaited).
   */
  async _onAward(e, g) {
    const L = this.L, dm = this.dealer;
    const winners = (e.winners || []).filter((w) => this.seats[w.seat] && this.seats[w.seat].occ);
    if (!this.potV.length && e.amount) { this.potV = [{ amount: e.amount, alpha: 1 }]; }
    const pi = clamp(e.potIndex | 0, 0, Math.max(0, this.potV.length - 1));
    const spots = this._potSpots(Math.max(1, this.potV.length));
    const spot = spots[pi] || L.pot;
    const pv = this.potV[pi];
    this.turn = null;
    // winner highlight + hand name
    for (const w of winners) {
      const sv = this.seats[w.seat];
      sv.handWin = true;
      if (e.hand) sv.handLabel = handPill(e.hand);
      this._tween(sv, 'win', 1, 250);
      this._floater(w.seat, '+' + fmtAmount(w.amount), 'win', 2.2);
    }
    // losers who showed: slump
    const winSet = new Set(winners.map((w) => w.seat));
    for (const sv of this.seats) if (sv.occ && sv.revealed && !winSet.has(sv.seat) && sv.man && !sv.handWin) this._tween(sv.man, 'slump', 1, 450);
    const shares = winners.length ? winners : [];
    // where each share is pushed to (between the winner's pile and betting line) and the main push direction
    const rake = shares.map((w) => {
      const S = L.seats[w.seat];
      return { x: lerp(S.stack.x, S.bet.x, 0.5), y: lerp(S.stack.y, S.bet.y, 0.5) };
    });
    // 1. the dealer leans in and draws the pot in front of him (the pot sits far down the felt, out of reach):
    //    the hands come forward and the chips slide up into them (~340 ms)
    const G = { x: L.cx, y: L.deck.y + L.u * 2.4 };
    const main = rake.length ? rake[0] : { x: G.x, y: G.y + L.u };
    const dl = Math.hypot(main.x - G.x, main.y - G.y) || 1;
    const ux = (main.x - G.x) / dl, uy = (main.y - G.y) / dl, px = -uy, py = ux;
    const back = L.chipR * 1.7 + L.u * 0.15, spread = L.u * 0.7;
    const b0 = { x: G.x - ux * back + px * spread, y: G.y - uy * back + py * spread };
    const b1 = { x: G.x - ux * back - px * spread, y: G.y - uy * back - py * spread };
    const [hl, hr] = b0.x <= b1.x ? [b0, b1] : [b1, b0];
    if (pv) pv.amount = 0;
    const flies = shares.map((w, j) => {
      const sprite = this._pileFor(w.amount, 'pot', 70 + j, false);
      return this._addFly({ type: 'pile', sprite, x: spot.x, y: spot.y, alpha: 1, w });
    });
    this.sound.chip(4, 0.05);
    await Promise.all([
      this._moveHand(dm, 0, hl.x, hl.y, 300, Ease.outQuad),
      this._moveHand(dm, 1, hr.x, hr.y, 300, Ease.outQuad),
      this._tween(dm, 'lean', 1, 300),
      this._tw(340, (k) => { for (const f of flies) { f.x = lerp(spot.x, G.x, k); f.y = lerp(spot.y, G.y, k); } }, Ease.inOutQuad),
    ]);
    if (g !== this._gen) { for (const f of flies) this._removeFly(f); return; }
    // 2. a split pot visibly divides in front of the dealer
    if (shares.length > 1) {
      await this._tw(220, (k) => { flies.forEach((f, j) => { f.x = G.x + (j - (shares.length - 1) / 2) * L.u * 1.2 * k; }); }, Ease.outQuad);
    }
    const starts = flies.map((f) => ({ x: f.x, y: f.y }));
    // 3. the push: both hands stay on the back of the chips and push them toward the winner (they stop at full
    //    reach, the chips glide on the full distance to the winner's betting line); the winners reach out to meet
    //    the chips from about halfway.
    const D0 = { x: dm.hand[0].x, y: dm.hand[0].y }, D1 = { x: dm.hand[1].x, y: dm.hand[1].y };
    const reach = shares.map(async (w, j) => {
      const sv = this.seats[w.seat], S = L.seats[w.seat], man = sv.man;
      if (!man) return;
      await this._wait(360);
      if (g !== this._gen) return;
      const r = rake[j], side = L.u * 0.9 * S.k;
      const t1 = S.view === 'side' ? { x: r.x, y: r.y - side } : { x: r.x - side, y: r.y };
      const t2 = S.view === 'side' ? { x: r.x, y: r.y + side } : { x: r.x + side, y: r.y };
      const [q0, q1] = (S.view === 'side' ? t1.y <= t2.y : t1.x <= t2.x) ? [t1, t2] : [t2, t1];
      // the winner leans in along the seat's award lane (clear of the shown cards, change 0016); other seats'
      // floaters in that lane fade first
      man.awardPose = true;
      this._clearLane(w.seat);
      await Promise.all([
        this._moveHand(man, 0, q0.x, q0.y, 380, Ease.outQuad),
        this._moveHand(man, 1, q1.x, q1.y, 380, Ease.outQuad),
        this._tween(man, 'lean', 0.95, 380),
      ]);
    });
    const PUSH = 820;
    const reachMax = 3.2 * this.dealer.sk.b; // how far the hands can follow the chips from where they start
    await this._tw(PUSH, (k, raw) => {
      flies.forEach((f, j) => { f.x = lerp(starts[j].x, rake[j].x, k); f.y = lerp(starts[j].y, rake[j].y, k); });
      // the hands ride on the back of the main pile until they run out of reach, then hold the follow-through
      const d = Math.min(Math.hypot(main.x - starts[0].x, main.y - starts[0].y) * k, reachMax);
      const back2 = raw > 0.7 ? (raw - 0.7) / 0.3 : 0;
      const dx = ux * d * (1 - back2 * 0.5), dy = uy * d * (1 - back2 * 0.5);
      dm.hand[0].x = D0.x + dx; dm.hand[0].y = D0.y + dy; dm.hand[1].x = D1.x + dx; dm.hand[1].y = D1.y + dy;
    }, Ease.inOutCubic);
    if (g !== this._gen) { for (const f of flies) this._removeFly(f); return; }
    const dHome = Promise.all([this._releaseHand(dm, 0, 300), this._releaseHand(dm, 1, 300), this._tween(dm, 'lean', 0, 300)]);
    await reach;
    // 4. the winners rake the chips into their pile with both arms
    await Promise.all(shares.map(async (w, j) => {
      const sv = this.seats[w.seat], S = L.seats[w.seat], man = sv.man, f = flies[j];
      if (!man) { this._removeFly(f); sv.dStack += w.amount; return; }
      if (g !== this._gen) return;
      const H0 = man.hand[0], H1 = man.hand[1];
      const a0 = { x: H0.x, y: H0.y }, a1 = { x: H1.x, y: H1.y };
      const fx0 = f.x, fy0 = f.y;
      await this._tw(480, (k) => {
        const dx = (S.stack.x - fx0) * k, dy = (S.stack.y - fy0) * k;
        f.x = fx0 + dx; f.y = fy0 + dy;
        // the arms sweep in together, closing around the chips
        H0.x = lerp(a0.x, S.stack.x - (S.view === 'side' ? 0 : L.u * 0.5), k); H0.y = lerp(a0.y + dy * 0, S.stack.y - (S.view === 'side' ? L.u * 0.5 : 0), k);
        H1.x = lerp(a1.x, S.stack.x + (S.view === 'side' ? 0 : L.u * 0.5), k); H1.y = lerp(a1.y, S.stack.y + (S.view === 'side' ? L.u * 0.5 : 0), k);
        man.lean = 0.95 * (1 - k * 0.7);
      }, Ease.inOutCubic);
      this._removeFly(f);
      sv.dStack += w.amount; // the model catches up below and at handEnd
      this.sound.chip(3);
      if (g !== this._gen) return;
      // a little celebration: arms up + hop. Not awaited, so the next event (another pot, handEnd) starts
      // while the winner is still cheering.
      const big = w.seat === this.hero || w.amount >= this.bb * 20;
      if (big && this._fxOn) { const S2 = L.seats[w.seat]; this.fx.confetti(S2.anchor.x, S2.anchor.y - L.u * 2.4, w.seat === this.hero ? 60 : 30, 1.6, L.u * 16); this.sound.win(); }
      this._tw(600, (k) => { man.cheer = bump(k); man.hop = Math.abs(Math.sin(k * Math.PI * 2)) * (1 - k); }, Ease.linear)
        .then(() => { man.cheer = 0; man.hop = 0; });
      await Promise.all([this._releaseHand(man, 0, 180), this._releaseHand(man, 1, 180), this._tween(man, 'lean', 0, 220)]);
      man.awardPose = false; // sat back: the betting lane again (change 0016)
    }));
    for (const f of flies) this._removeFly(f);
    await dHome;
    // keep the model in sync for stacks we already displayed
    for (const w of shares) { const sv = this.seats[w.seat]; sv.stack = Math.max(sv.stack, sv.dStack); }
    // the awarded pot is now empty (indices stay stable until handEnd)
    if (this.pots[pi]) this.pots[pi] = { ...this.pots[pi], amount: 0 };
    else if (!this.pots.length) this.dead = 0;
  }

  async _onHandEnd(e, g) {
    this.turn = null;
    const stacks = e.stacks || {};
    for (const k of Object.keys(stacks)) {
      const sv = this.seats[k];
      if (sv && sv.occ) { sv.stack = stacks[k]; }
    }
    const cry = [];
    const expressive = this.opts.reactions !== false && !this.reducedMotion && this._fxOn;
    for (const b of e.busted || []) {
      const s = b.seat != null ? b.seat : this._seatOfId(b.id);
      const sv = this.seats[s];
      if (expressive && sv?.occ && sv.allIn && sv.man) cry.push(sv.man);
      if (sv && sv.occ) { sv.busted = true; if (sv.man) this._tween(sv.man, 'slump', 1, 350); }
    }
    this.pots = this.pots.filter((p) => p.amount > 0);
    if (!this.pots.length) this.potV = [];
    for (const sv of this.seats) {
      sv.bet = 0;
      if (expressive && sv.revealed && !sv.handWin && !sv.busted) {
        sv.dizzy=0;
        this._tween(sv,'dizzy',1,1200,Ease.linear);
      }
    }
    if (cry.length) {
      // One timeline even when several players bust together.
      try {
        await this._tw(1650,k=>{ for (const man of cry) man.sobbing=k; },Ease.linear);
      } finally { for (const man of cry) man.sobbing=null; }
    } else await this._wait(250);
    if (g !== this._gen) return;
    for (const sv of this.seats) { if (sv.man && !sv.busted && !sv.handWin) this._tween(sv.man, 'slump', 0, 400, Ease.inOutQuad, 600); }
  }

  // ---------------------------------------------------------------------------------------------
  async _onBust(e, g) {
    let s = e.seat != null && this.seats[e.seat] && this.seats[e.seat].occ ? e.seat : this._seatOfId(e.id);
    if (s < 0) return;
    const L = this.L, sv = this.seats[s], S = L.seats[s], man = sv.man;
    if (!man) { this._clearSeat(sv); return; }
    const place = e.place ? ordinal(e.place) : '';
    this._floater(s, (sv.name || 'Player') + ' out' + (place ? ' · ' + place : '') + (e.payout ? ' · +' + fmtAmount(e.payout) : ''), 'out', 2.2);
    sv.hasCards = false;
    for (const cv of sv.cardsV) cv.state = 'none';
    man.slump = 0;
    man.dim = 0.2;
    // stand up. A player behind the table has his name plate right above his head: it fades out first, so he
    // never stands up into it (change 0016: a head never goes under anything)
    const behindPlate = S.view === 'front';
    if (behindPlate) await this._tw(160, (k) => { sv.plateAlpha = Math.min(sv.plateAlpha, 1 - k); }, Ease.outQuad);
    if (g !== this._gen) return;
    await this._tween(man, 'stand', 1, 380, Ease.outQuad);
    if (g !== this._gen) return;
    const dir = S.anchor.x < L.cx ? -1 : 1;
    const endX = dir < 0 ? -L.u * 3 : L.W + L.u * 3;
    man.walk = { x: S.anchor.x, y: S.anchor.y, dir, phase: 0 };
    const x0 = S.anchor.x;
    const dist = Math.abs(endX - x0);
    const dur = clamp(dist / (L.u * 7) * 1000, 700, 1500);
    const pa0 = sv.plateAlpha;
    await this._tw(dur, (k) => {
      man.walk.x = lerp(x0, endX, k);
      man.walk.phase = (dist * k) / (L.u * 0.55);
      sv.plateAlpha = Math.min(pa0, 1 - seg(k, 0, 0.5));
    }, Ease.inQuad);
    if (g !== this._gen) return;
    this._clearSeat(sv);
    this._updateScale(true); // one player fewer: the table grows (owner item C), not awaited
  }

  async _onSeatFill(e, g) {
    const s = e.seat;
    const p = e.player || {};
    if (!this.seats[s]) return;
    const sv = this.seats[s];
    this._resetHandVisuals(sv);
    this._occupy(sv, p);
    sv.stack = p.stack || 0; sv.dStack = sv.stack; sv.bet = 0; sv.dBet = 0;
    sv.folded = false; sv.allIn = false; sv.busted = false; sv.hasCards = false; sv.cards = null;
    // one player more: the seats shrink back while the newcomer walks in (owner item C)
    this._updateScale(true);
    const L = this.L, S0 = L.seats[s];
    const man = sv.man;
    const dir = S0.anchor.x < L.cx ? 1 : -1; // walking toward the seat
    const startX = dir > 0 ? -L.u * 3 : L.W + L.u * 3;
    man.stand = 1;
    man.walk = { x: startX, y: S0.anchor.y, dir, phase: 0 };
    sv.plateAlpha = 0;
    sv.pileAlpha = 0;
    const dist = Math.abs(S0.anchor.x - startX);
    const dur = clamp(dist / (L.u * 7) * 1000, 700, 1500);
    this._floater(s, 'NEW PLAYER: ' + (sv.name || ''), 'action', 2.0);
    // a newcomer behind the table would stand under his own plate (right above his head): it fades in once he sits
    const behindPlate = S0.view === 'front';
    await this._tw(dur, (k) => {
      const A = this.L.seats[s].anchor; // live: the layout may still be re-scaling
      man.walk.x = lerp(startX, A.x, k);
      man.walk.y = A.y;
      man.walk.phase = (dist * k) / (L.u * 0.55);
      sv.plateAlpha = behindPlate ? 0 : seg(k, 0.6, 1);
    }, Ease.outQuad);
    if (g !== this._gen) return;
    man.walk = null;
    await Promise.all([this._tween(man, 'stand', 0, 320, Ease.inOutQuad), this._tw(320, (k) => { sv.pileAlpha = k; }, Ease.outQuad)]);
    if (behindPlate && g === this._gen) await this._tw(200, (k) => { sv.plateAlpha = k; }, Ease.outQuad);
    this.sound.chip(3);
  }

  async _onLevelUp(e, g) {
    const lv = e.level || {};
    if (lv.bb) this._setLevel(lv);
    const title = lv.index ? 'LEVEL ' + lv.index : 'BLINDS UP';
    const sub = lv.bb ? `${fmtAmount(lv.sb)} / ${fmtAmount(lv.bb)}` + (lv.ante ? ` · ante ${fmtAmount(lv.ante)}` : '') : null;
    this._banner(title, sub, 2.6);
    await this._wait(700);
  }

  async _onBreak(e, g) {
    const sub = (e.minutes ? e.minutes + ' minute break' : 'Break') + (e.colorUp ? ` · colour-up T${fmtAmount(e.colorUp)}` : '');
    this._banner('BREAK', sub, 2.8);
    await this._wait(700);
  }

  _confettiCenter() {
    if (!this._fxOn) return;
    const L = this.L;
    this.fx.confetti(L.cx - L.u * 4, L.cy, 40, 1.4, L.u * 18);
    this.fx.confetti(L.cx + L.u * 4, L.cy, 40, 1.4, L.u * 18);
  }

  _banner(title, sub, life) {
    if (this._fxOn) { this.fx.banner(title, sub, life); this._wake(); }
  }

  // =============================================================================================
  // Frame loop
  // =============================================================================================

  /** Request a frame now (a tween started, state changed). Cancels a pending low-rate (ambient) timer. */
  _wake() {
    if (this._destroyed) return;
    if (this._ambT) { clearTimeout(this._ambT); this._ambT = 0; }
    if (this._raf) return;
    if (typeof requestAnimationFrame === 'undefined') return;
    this._raf = requestAnimationFrame(this._frameCb);
  }

  _walking() {
    for (const sv of this.seats) if (sv.man && sv.man.walk) return true;
    return false;
  }

  /**
   * Frame loop (QA-16, battery). Two rates:
   *   - animating (tweens, flying chips/cards, floaters/particles/banners/shake, walking figures): every
   *     display frame (60 fps);
   *   - ambient only (the turn glow/ring, chat bubbles, idle breathing/blinks): AMBIENT_FPS (24 fps), and the
   *     loop sleeps on a timer between those frames instead of spinning requestAnimationFrame at 60 Hz.
   * The loop stops entirely when nothing moves and idle life is off.
   */
  _frame(now) {
    this._raf = 0;
    if (this._destroyed) return;
    const dt = this._lastT ? clamp((now - this._lastT) / 1000, 0, 0.1) : 0.016;
    this._lastT = now;
    this.anim.step(now);
    this.fx.update(dt);
    for (let i = this.chats.length - 1; i >= 0; i--) { this.chats[i].age += dt; if (this.chats[i].age > this.chats[i].life) this.chats.splice(i, 1); }
    const animating = this.anim.moving || this.fx.motion || this.fly.length > 0 || this._walking() || !!this.drawReactions;
    const idle = this.opts.idle;
    // plain waits (anim.busy without motion) still need frames to step the clock, at the ambient rate
    const ambient = this.turn != null || this.chats.length > 0 || idle || this.fx.active || this.anim.busy;
    const gap = 1000 / AMBIENT_FPS;
    if (animating || now - this._lastDraw >= gap - 8) {
      const dtDraw = this._lastDraw ? clamp((now - this._lastDraw) / 1000, 0, 0.1) : dt;
      for (const sv of this.seats) if (sv.man) sv.man.update(dtDraw, idle);
      this.dealer.update(dtDraw, idle);
      this._lastDraw = now;
      this.frameStats[animating ? 'anim' : 'ambient']++;
      this._draw(now / 1000);
    }
    if (animating) this._raf = requestAnimationFrame(this._frameCb);
    else if (ambient && typeof setTimeout !== 'undefined') {
      // sleep until the next ambient frame is due, then ask for a display frame
      // the timer fires a little early: the display frame that follows adds up to one vsync
      const wait = Math.max(4, gap - (performance.now() - this._lastDraw) - 10);
      this._ambT = setTimeout(() => { this._ambT = 0; if (!this._raf && !this._destroyed) this._raf = requestAnimationFrame(this._frameCb); }, wait);
    }
  }

  // =============================================================================================
  // Drawing
  // =============================================================================================

  _draw(t) {
    const L = this.L;
    if (!L) return;
    const ctx = this.ctx, dpr = this.dpr;
    const idleT = this.opts.idle ? t : 0;
    const sh = this.fx.shakeOffset(this._shake);
    ctx.globalAlpha = 1;
    if (sh.x || sh.y) {
      // the static layer moves with the shake: paint the uncovered edge strip
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.fillStyle = '#060d0a';
      ctx.fillRect(0, 0, L.W, L.H);
    }
    ctx.setTransform(dpr, 0, 0, dpr, sh.x * dpr, sh.y * dpr);
    // Strict layer order (owner item B), bottom to top:
    //   1 table                       background, rail, felt (one pre-rendered layer)
    //   2 felt objects                deck / burn / muck, seat chip piles and bets, pots, board, dealer button,
    //                                 all-in ray bursts
    //   3 figures                     bodies (those behind the table clipped by the rail), then all arms
    //   4 name plates                 + the acting player's glow / thinking bar and head ring
    //   5 amount labels               pot and bet amounts
    //   6 face-down cards near players
    //   7 revealed showdown cards and the hero's hole cards: never under a figure, an arm or a plate
    //   8 hand-name labels
    //   9 badges, floaters, banners, chat bubbles
    //  10 things in motion            flying chips / cards, confetti and sparks
    if (this.tableLayer) ctx.drawImage(this.tableLayer, 0, 0, L.W, L.H);

    // 2. felt objects. The players' stacks and bets first, then the pots and the board: a big stack of a side seat
    // at 1.5x reached over the first board card (P4: nothing covers the board, change 0016)
    drawDeck(ctx, this.cardArt, L.deck.x, L.deck.y, L.smallW, 6);
    if (this.burnN) drawBurn(ctx, this.cardArt, L.burn.x, L.burn.y, L.smallW, this.burnN);
    if (this.muckN) drawMuck(ctx, this.cardArt, L.muck.x, L.muck.y, L.smallW, this.muckN);
    for (const sv of this.seats) if (sv.occ) this._drawSeatChips(ctx, sv);
    this._drawPots(ctx);
    this._drawBoard(ctx);
    this._drawButton(ctx);
    this.fx.drawBursts(ctx);

    // 3. figures
    for (const sv of this.seats) if (sv.occ && sv.man) {
      sv.man.phone = this.awayIds.has(sv.id) && !sv.busted && !sv.man.walk && !sv.man.cheer;
      sv.man.pose(L.seats[sv.seat], L.u, idleT);
    }
    this.dealer.pose(this.dealer.seatEntry(L), L.u, idleT);
    // Players behind the rail. Seated: clipped by the rail line at their seat (see _drawBodyClipped).
    // Walking (bust / seat fill): clipped to everything outside the table oval, so the table hides
    // their legs as they pass behind it.
    this._drawBodyClipped(ctx, this.dealer, L.cx, L.cy - L.ry, 0, -1);
    for (const s of L.depthOrder) {
      const sv = this.seats[s];
      if (!sv || !sv.occ || !sv.man || !L.seats[s].behind) continue;
      this._drawWinGlow(ctx, sv);
      const S = L.seats[s];
      if (!sv.man.walk) { this._drawBodyClipped(ctx, sv.man, S.outer.x, S.outer.y, S.nx, S.ny); continue; }
      ctx.save();
      ctx.beginPath();
      ctx.rect(-L.W, -L.H, L.W * 3, L.H * 3);
      ctx.ellipse(L.cx, L.cy, L.rx, L.ry, 0, 0, TAU);
      ctx.clip('evenodd');
      sv.man.drawBody(ctx);
      sv.man.drawArms(ctx);
      ctx.restore();
    }
    // arms over the felt (hands rest on the chips) for the players behind / beside the table
    for (const s of L.depthOrder) {
      const sv = this.seats[s];
      if (sv && sv.occ && sv.man && L.seats[s].behind && !sv.man.walk) sv.man.drawArms(ctx);
    }
    // players in front of the table edge. Seen from behind, their head and back hide their own arms (the arms
    // reach away from the camera), so arms first, then the body (QA-15); in profile, body then arms.
    for (const s of L.depthOrder) {
      const sv = this.seats[s];
      if (!sv || !sv.occ || !sv.man || L.seats[s].behind) continue;
      this._drawWinGlow(ctx, sv);
      if (L.seats[s].view === 'back') { sv.man.drawArms(ctx); sv.man.drawBody(ctx); } else { sv.man.drawBody(ctx); sv.man.drawArms(ctx); }
    }
    this.dealer.drawArms(ctx);
    drawMoods(ctx,this.seats,L,idleT);
    this.drawReactions?.(ctx, this.board.some(b=>b.state!=='none'));

    // 4. name plates, turn indicator
    for (const sv of this.seats) this._drawPlate(ctx, sv, t);
    // 5. pot / bet amounts
    this._drawLabels(ctx);
    // 6. face-down cards, 7. revealed and hero cards
    for (const sv of this.seats) if (sv.occ) this._drawSeatCards(ctx, sv, false);
    for (const sv of this.seats) if (sv.occ) this._drawSeatCards(ctx, sv, true);
    // 8. hand names
    this._drawHandLabels(ctx);
    // 9. badges, floaters, banners, chat
    for (const sv of this.seats) if (sv.occ) this._drawBadge(ctx, sv);
    this.fx.drawFloaters(ctx, this.pills, L);
    this.fx.drawBanners(ctx, this.pills, this.styles, L);
    for (const c of this.chats) this._drawChat(ctx, c);
    // 10. things in motion
    for (const f of this.fly) this._drawFly(ctx, f);
    this.fx.drawParticles(ctx);
  }

  /**
   * Chat bubble (multiplayer quick chat) that never covers a name plate: above the plate for players behind
   * the table (their plate is above the head), beside the head for side seats (toward the table centre), above
   * the head for players seen from behind; always clamped inside the canvas.
   */
  _drawChat(ctx, c) {
    const sv = this.seats[c.seat];
    if (!sv || !sv.man) return;
    const L = this.L, S = L.seats[c.seat];
    const a = Math.min(1, c.age / 0.15, (c.life - c.age) / 0.3);
    const s = this.pills.get(c.text, this.styles.chat);
    const P = S.plate, h = sv.man.sk.head, hr = sv.man.sk.headR;
    let x, y, tip;
    if (S.view === 'front') { x = P.x; y = P.y - P.h / 2 - 6 - s.h / 2; tip = { x: P.x, y: P.y - P.h / 2 - 1 }; }
    else if (S.view === 'side') {
      const dir = S.outer.x < L.cx ? 1 : -1;
      x = h.x + dir * (hr + 8 + s.w / 2); y = h.y - hr * 0.4; tip = { x: h.x + dir * (hr + 2), y: h.y };
    } else { x = h.x; y = h.y - hr * 1.3 - 6 - s.h / 2; tip = { x: h.x, y: h.y - hr * 1.15 }; }
    const pad = 3;
    x = clamp(x, s.w / 2 + pad, L.W - s.w / 2 - pad);
    y = clamp(y, s.h / 2 + pad, L.H - s.h / 2 - pad);
    // never over a plate: nudge up (or down) out of any plate it touches
    for (const O of L.seats) {
      const r = plateRect(O.plate, 2);
      const b = { x0: x - s.w / 2, x1: x + s.w / 2, y0: y - s.h / 2, y1: y + s.h / 2 };
      if (!rectsOverlap(r, b)) continue;
      const up = r.y0 - s.h / 2 - 1, down = r.y1 + s.h / 2 + 1;
      y = up >= s.h / 2 + pad ? up : down;
    }
    drawBubble(ctx, this.pills, this.styles.chat, c.text, x, y, a, tip);
  }

  /**
   * Draw a seated figure that sits behind the rail. The rail hides everything on the table side of the
   * line tangent to the rail at the seat; as the player leans in, that line slides toward the felt, so
   * a shove visibly brings the chest over the rail instead of sinking behind it.
   */
  _drawBodyClipped(ctx, man, ox, oy, nx, ny) {
    const u = this.L.u;
    // the inward share of the lean actually posed (a deep lean follows the seat's lane, change 0016)
    const d = -0.08 * u + Math.max(0, man.leanIn != null ? man.leanIn : man.lean) * 1.25 * u;
    const px = ox - nx * d, py = oy - ny * d;
    const tx = -ny, ty = nx, B = 5000;
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(px + tx * B, py + ty * B);
    ctx.lineTo(px - tx * B, py - ty * B);
    ctx.lineTo(px - tx * B + nx * B, py - ty * B + ny * B);
    ctx.lineTo(px + tx * B + nx * B, py + ty * B + ny * B);
    ctx.closePath();
    ctx.clip();
    man.drawBody(ctx);
    ctx.restore();
  }

  _drawWinGlow(ctx, sv) {
    if (sv.win <= 0.01 || !sv.man) return;
    const sk = sv.man.sk;
    const r = sk.b * 3.2;
    const g = ctx.createRadialGradient(sk.sh.x, sk.sh.y, 0, sk.sh.x, sk.sh.y, r);
    g.addColorStop(0, `rgba(255,215,90,${(0.55 * sv.win).toFixed(3)})`);
    g.addColorStop(1, 'rgba(255,215,90,0)');
    ctx.fillStyle = g;
    ctx.beginPath(); ctx.arc(sk.sh.x, sk.sh.y, r, 0, TAU); ctx.fill();
  }

  _drawPots(ctx) {
    const L = this.L;
    const k = this.potV.length;
    if (!k) return;
    const spots = this._potSpots(k);
    for (let i = 0; i < k; i++) {
      const pv = this.potV[i];
      if (pv.amount <= 0 || pv.alpha <= 0) continue;
      const sp = this._potPile(pv, i);
      this.chipArt.drawPile(ctx, sp, spots[i].x, spots[i].y, pv.alpha);
    }
  }

  _potText(i, k, amount) {
    const name = k > 1 ? (i === 0 ? 'Main ' : k === 2 ? 'Side ' : 'Side ' + i + ' ') : 'Pot ';
    return name + fmtAmount(amount, k > 2);
  }

  /** Pot pile positions; spacing grows with the widest pot label so labels never overlap. */
  _potSpots(k) {
    if (this._potSpKey !== k + '|' + this._artGen) {
      let maxW = 0;
      for (let i = 0; i < k; i++) {
        const a = Math.max(this.potV[i] ? this.potV[i].amount : 0, this.pots[i] ? this.pots[i].amount : 0, 1000000 / 10);
        maxW = Math.max(maxW, this.pills.get(this._potText(i, k, a), this.styles.pot).w);
      }
      this._potSpMin = maxW + this.L.u * 0.4;
      this._potSpKey = k + '|' + this._artGen;
    }
    return potSpots(this.L, k, this._potSpMin);
  }

  /** Chips in play: the pots plus every bet still in front of a player (what the bet sheet calls the pot). */
  _totalInPlay() {
    let t = 0;
    for (const pv of this.potV) t += Math.max(0, pv.amount);
    for (const sv of this.seats) if (sv.occ) t += Math.max(0, sv.dBet);
    return t;
  }

  /**
   * The cards on the table now, as the layout's FINAL card rects (layout.tableCards): the obstacles every label
   * keeps off (labels are drawn under the cards, pills over them). Final rects, not the animated ones, so labels
   * do not jump while cards fly.
   */
  _tableCards() {
    const states = [];
    for (const sv of this.seats) {
      if (!sv.occ || !sv.cardsV.some((cv) => cv.state !== 'none')) continue;
      states.push({ seat: sv.seat, cards: sv.seat !== this.hero && sv.revealP > 0.5 ? 'shown' : 'down' });
    }
    return tableCards(this.L, states);
  }

  /**
   * Layer 5: pot and bet amounts, placed by the layout's solver (change 0014): never under a card, never over a
   * head, a plate, the board or each other (layout.placePotLabels / placeBetLabels).
   */
  _drawLabels(ctx) {
    const L = this.L;
    const tc = (this._tc = this._tableCards());
    // pot labels; with bets on the table a second compact line gives the total in play (QA-07: the felt said
    // "Pot 200" while the bet sheet said "Pot 1,720"), e.g. "Pot 200" over "total 1,720"
    const k = this.potV.length;
    let potSum = 0;
    const pots = [];
    if (k) {
      const spots = this._potSpots(k);
      for (let i = 0; i < k; i++) {
        const pv = this.potV[i];
        if (pv.amount <= 0 || pv.alpha <= 0) continue;
        potSum += pv.amount;
        const text = this._potText(i, k, pv.amount);
        const s = this.pills.get(text, this.styles.pot);
        pots.push({ text, alpha: pv.alpha, spot: spots[i], size: { w: s.w, h: s.h } });
      }
    }
    const total = this._totalInPlay();
    const totText = pots.length && total > potSum ? 'total ' + fmtAmount(total, total >= 1e5) : null;
    const totSize = totText ? this.pills.get(totText, this.styles.potTotal) : null;
    const potRects = [];
    // the placements depend only on the layout, the label sizes and the cards on the table: cached until one changes
    const cardKey = this._artGen + '|' + tc.all.map((r) => Math.round(r.x0) + ',' + Math.round(r.y0)).join(';');
    if (pots.length) {
      const pk = cardKey + '|' + pots.map((p) => `${Math.round(p.spot.x)},${Math.round(p.spot.y)},${p.size.w}`).join(';') + '|' + (totSize ? totSize.w : 0);
      if (this._potLabKey !== pk) { this._potLabKey = pk; this._potLabPos = placePotLabels(L, pots.map((p) => p.spot), pots.map((p) => p.size), totSize ? { w: totSize.w, h: totSize.h } : null, { cards: tc.all }); }
      const placed = this._potLabPos;
      placed.labels.forEach((pl, i) => { this.pills.draw(ctx, pots[i].text, this.styles.pot, pl.x, pl.y, pl.scale || 1, pots[i].alpha); potRects.push(pl.R); });
      if (placed.total) { this.pills.draw(ctx, totText, this.styles.potTotal, placed.total.x, placed.total.y, placed.total.scale || 1); potRects.push(placed.total.R); }
    }
    this._potLabelRects = potRects; // the hand names (drawn later, on top) keep off the pot labels
    // bet labels: beside the bet pile, on the side facing the table's centre line, else the other side, below /
    // above the pile, then further out (F-10: "?00" used to sit half under a heads-up opponent's cards)
    const reqs = [], texts = [];
    for (const sv of this.seats) {
      if (!sv.occ || sv.dBet <= 0 || sv.betHide) continue;
      const text = fmtAmount(sv.dBet, true);
      const lab = this.pills.get(text, this.styles.bet);
      const sp = this._betPile(sv);
      reqs.push({ seat: sv.seat, w: lab.w, h: lab.h, ext: sp ? { l: sp.ax - 2, r: sp.w - sp.ax - 2, t: sp.ay } : null });
      texts.push(text);
    }
    const betRects = [];
    if (reqs.length) {
      const bk = cardKey + '|' + reqs.map((q) => `${q.seat}:${q.w}:${q.ext ? Math.round(q.ext.l + q.ext.r + q.ext.t) : 0}`).join(';') + '|' + potRects.map((r) => Math.round(r.x0) + ',' + Math.round(r.y0)).join(';');
      if (this._betLabKey !== bk) { this._betLabKey = bk; this._betLabPos = placeBetLabels(L, reqs, { cards: tc.all, potLabels: potRects }); }
      this._betLabPos.forEach((pl, i) => {
        this.pills.draw(ctx, texts[i], this.styles.bet, pl.x, pl.y, pl.scale || 1);
        betRects.push(pl.R);
      });
    }
    this._betRects = betRects;
    this._labelRects = potRects.concat(betRects); // every amount label drawn (audits / tests)
  }

  _drawBoard(ctx) {
    const L = this.L;
    // empty spots
    ctx.strokeStyle = 'rgba(235,255,240,0.1)';
    ctx.lineWidth = 1;
    for (let i = 0; i < 5; i++) {
      const p = L.board[i];
      if (this.board[i].state !== 'none') continue;
      const w = L.bw, h = L.bh;
      ctx.beginPath();
      const r = w * 0.1;
      ctx.moveTo(p.x - w / 2 + r, p.y - h / 2);
      ctx.arcTo(p.x + w / 2, p.y - h / 2, p.x + w / 2, p.y + h / 2, r);
      ctx.arcTo(p.x + w / 2, p.y + h / 2, p.x - w / 2, p.y + h / 2, r);
      ctx.arcTo(p.x - w / 2, p.y + h / 2, p.x - w / 2, p.y - h / 2, r);
      ctx.arcTo(p.x - w / 2, p.y - h / 2, p.x + w / 2, p.y - h / 2, r);
      ctx.stroke();
    }
    for (let i = 0; i < 5; i++) {
      const b = this.board[i];
      if (b.state === 'none' || b.fly) continue;
      const p = L.board[i];
      this.cardArt.draw(ctx, b.state === 'up' ? b.card : null, p.x, p.y - (b.lift || 0), L.bw, 0, b.flip);
    }
  }

  _drawButton(ctx) {
    if (!this.btn.visible) return;
    const L = this.L, r = L.u * 0.5;
    const { x, y } = this.btn;
    ctx.fillStyle = 'rgba(0,0,0,0.35)';
    ctx.beginPath(); ctx.ellipse(x + 1, y + r * 0.35, r, r * 0.62, 0, 0, TAU); ctx.fill();
    ctx.fillStyle = '#d9d6cc';
    ctx.beginPath(); ctx.ellipse(x, y + r * 0.18, r, r * 0.62, 0, 0, TAU); ctx.fill();
    ctx.fillStyle = '#fbfaf5';
    ctx.beginPath(); ctx.ellipse(x, y, r, r * 0.62, 0, 0, TAU); ctx.fill();
    ctx.strokeStyle = 'rgba(0,0,0,0.35)'; ctx.lineWidth = 1; ctx.stroke();
    ctx.save();
    ctx.translate(x, y);
    ctx.scale(Math.cos(this.btn.rot) || 0.001, 0.62);
    ctx.fillStyle = '#1b1b1b';
    ctx.font = `900 ${Math.round(r * 1.25)}px system-ui, sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('D', 0, r * 0.06);
    ctx.restore();
  }

  _drawSeatChips(ctx, sv) {
    const L = this.L, S = L.seats[sv.seat];
    if (!sv.pileHide && sv.dStack > 0) this.chipArt.drawPile(ctx, this._seatPile(sv), S.stack.x, S.stack.y, sv.pileAlpha);
    if (!sv.betHide && sv.dBet > 0) this.chipArt.drawPile(ctx, this._betPile(sv), S.bet.x, S.bet.y);
  }

  /** Hole cards: `top` = the revealed / hero layer (7), otherwise the face-down layer (6). */
  _drawSeatCards(ctx, sv, top) {
    const L = this.L, s = sv.seat;
    const isTop = s === this.hero || sv.revealP > 0.01 || sv.cardsV.some((cv) => cv.state === 'up');
    if (isTop !== top) return;
    const a = cardSlots(L, s, false), b = cardSlots(L, s, true);
    const r = sv.revealP;
    const dim = sv.folded ? 0.5 : 1;
    // a shown hand wears its owner's colour (change 0016); the hero's own cards do not need it
    const owner = s !== this.hero && r > 0.01 && sv.man && sv.man.accent ? sv.man.accent.main : null;
    // a reveal whose straight slide would pass over a head (layout S.revealCross) crossfades instead: the backs fade
    // where they lay while the cards turn over at their tabled spot (change 0016)
    const cross = r > 0.001 && r < 0.999 && L.seats[s] && L.seats[s].revealCross && s !== this.hero;
    for (let k = 0; k < 2; k++) {
      const cv = sv.cardsV[k];
      if (cv.state === 'none' || cv.fly) continue;
      const up = cv.state === 'up', frame = owner && up ? owner : null;
      if (cross) {
        const fin = Math.min(1, Math.max(0, r));
        this.cardArt.draw(ctx, null, a[k].x, a[k].y - cv.lift, a[k].w, a[k].rot, 1, dim * (1 - fin));
        this.cardArt.draw(ctx, up ? cv.card : null, b[k].x, b[k].y - cv.lift, b[k].w, b[k].rot, cv.flip, dim * fin, frame);
        continue;
      }
      const x = lerp(a[k].x, b[k].x, r), y = lerp(a[k].y, b[k].y, r) - cv.lift;
      const w = lerp(a[k].w, b[k].w, r), rot = lerp(a[k].rot, b[k].rot, r);
      this.cardArt.draw(ctx, up ? cv.card : null, x, y, w, rot, cv.flip, dim, frame);
    }
  }

  _drawFly(ctx, f) {
    if (f.alpha <= 0) return;
    if (f.type === 'card') this.cardArt.draw(ctx, f.faceUp ? f.card : null, f.x, f.y, f.w, f.rot, f.sx, f.alpha);
    else if (f.type === 'pile') this.chipArt.drawPile(ctx, f.sprite, f.x, f.y, f.alpha);
    else if (f.type === 'disc') {
      if (f.alpha !== 1) ctx.globalAlpha = f.alpha;
      this.chipArt.drawDisc(ctx, f.di, f.x, f.y, f.var || 0, Math.max(0.12, Math.abs(f.sy == null ? 1 : f.sy)), f.scale || 1);
      ctx.globalAlpha = 1;
    } else if (f.type === 'discs') {
      for (let k = 0; k < f.list.length; k++) this.chipArt.drawDisc(ctx, f.list[k], f.x, f.y - k * this.L.chipTh, k % 3);
    } else if (f.type === 'col') {
      this.chipArt.drawColumn(ctx, f.v, f.n, f.x, f.y);
    }
  }

  /** Layer 4: the name plate; the acting player's plate glows and shows a thinking / time bar (QA-20). */
  _drawPlate(ctx, sv, t) {
    const L = this.L, S = L.seats[sv.seat];
    const P = S.plate;
    if (!sv.occ) {
      if (!S.plateHidden) this.plates.draw(ctx, P, { empty: true, name: 'Empty seat' }, L, 0.9);
      return;
    }
    const acting = this.turn && this.turn.seat === sv.seat && sv.man;
    if (acting) {
      const h = sv.man.sk.head;
      let frac = null;
      if (this.turn.deadline && this.turn.total) frac = (this.turn.deadline - Date.now()) / this.turn.total;
      if (!sv.man.reactionHidden && sv.man.sobbing == null) drawTurnRing(ctx, h.x, h.y, sv.man.sk.headR, frac, t);
      drawTurnPlate(ctx, P, frac, t);
    }
    let line2;
    if (sv.busted && sv.dStack <= 0) line2 = 'OUT';
    else if (sv.allIn && sv.dStack <= 0) line2 = 'ALL IN';
    else {
      line2 = fmtAmount(sv.dStack, this.opts.showBB);
      if (this.opts.showBB && this.bb > 0) line2 += ' · ' + (Math.round((sv.dStack / this.bb) * 10) / 10) + 'bb';
    }
    const isHero = sv.seat === this.hero;
    const alpha = sv.plateAlpha * (sv.folded && !isHero ? 0.62 : 1);
    this.plates.draw(ctx, P, { name: isHero ? (sv.name || 'You') : sv.name, line2, accent: sv.man ? sv.man.accent.main : '#888', hero: isHero, acting: !!acting }, L, alpha);
    if (acting) drawThinkingBar(ctx, P, this.turn.deadline && this.turn.total ? (this.turn.deadline - Date.now()) / this.turn.total : null, t, L.H - 1);
  }

  /**
   * Layer 9: the ALL IN badge. It appears with the shove (QA-14: it used to show ~850 ms before the chips
   * moved): hidden while the shove animation runs and while the big "ALL IN" floater is up.
   */
  _drawBadge(ctx, sv) {
    const L = this.L, P = L.seats[sv.seat].plate;
    if (sv.allIn && !sv.shoving && !sv.busted && sv.plateAlpha > 0.5 && !this.fx.floaters.some((f) => f.seat === sv.seat && f.style === this.styles.allin)) {
      // above the plate's right end, not over the name; else beside / below the plate, never over a head
      // (layout.placeBadge, change 0014)
      const b = this.pills.get('ALL IN', this.styles.badge);
      const pos = placeBadge(L, sv.seat, b.w, b.h);
      if (pos) this.pills.draw(ctx, 'ALL IN', this.styles.badge, pos.x, pos.y);
    }
  }

  /**
   * Layer 8: the hand names next to the cards (compact text with the deciding kicker, QA-17), placed together by
   * layout.placeHandPills (change 0014, F-04): never over a head, the hero's cards, anyone's shown cards, the
   * board, a pot label, a name plate or another pill; shrinking to 82 % before giving up a rule. The hero's pill is
   * placed first. Cached until the pills, the cards on the table or the layout change.
   */
  _drawHandLabels(ctx) {
    const reqs = [];
    for (const sv of this.seats) {
      if (!sv.occ || !sv.handLabel || sv.hasCards === false) continue;
      const st = this._ownerStyle(sv.handWin ? this.styles.hand : this.styles.handDim, sv);
      const p = this.pills.get(sv.handLabel, st);
      const short = handPillShort(sv.handLabel);
      const ps = short ? this.pills.get(short, st) : null;
      reqs.push({ seat: sv.seat, w: p.w, h: p.h, text: sv.handLabel, st, alt: ps ? { w: ps.w, h: ps.h, text: short } : null });
    }
    this._handRects = [];
    if (!reqs.length) return;
    reqs.sort((a, b) => (b.seat === this.hero) - (a.seat === this.hero) || a.seat - b.seat);
    const tc = this._tc || this._tableCards();
    const pots = this._potLabelRects || [], bets = this._betRects || [];
    const rk = (r) => Math.round(r.x0) + ',' + Math.round(r.y0) + ',' + Math.round(r.x1);
    const key = [this._artGen, reqs.map((q) => q.seat + ':' + q.w + 'x' + q.h).join(','), tc.shown.map((c) => c.seat).join(','),
      tc.down.map((c) => c.seat).join(','), tc.hero ? 1 : 0, pots.map(rk).join(';'), bets.map(rk).join(';')].join('|');
    if (this._pillKey !== key) {
      this._pillKey = key;
      // the chip stacks as they stand when the pills are placed (not part of the key: a winner's stack growing
      // during the rake must not make the pills jump)
      this._pillPos = placeHandPills(this.L, reqs, { shown: tc.shown, down: tc.down, hero: tc.hero, potLabels: pots, betLabels: bets, stacks: this._stackRects() });
    }
    for (const p of this._pillPos) {
      const q = reqs.find((r) => r.seat === p.seat);
      if (!q) continue;
      this.pills.draw(ctx, p.alt && q.alt ? q.alt.text : q.text, q.st, p.x, p.y, p.scale);
      this._handRects.push(p.R);
    }
  }

  /** Every occupied seat's chip stack as drawn (the sprite's box, 2 px of its shadow padding off): [{seat, R}]. */
  _stackRects() {
    const out = [];
    for (const sv of this.seats) {
      if (!sv.occ || sv.pileHide || !(sv.dStack > 0)) continue;
      const sp = this._seatPile(sv), S = this.L.seats[sv.seat];
      if (!sp || !S) continue;
      const x0 = S.stack.x - sp.ax, y0 = S.stack.y - sp.ay;
      out.push({ seat: sv.seat, R: { x0: x0 + 2, y0: y0 + 2, x1: x0 + sp.w - 2, y1: y0 + sp.h - 2 } });
    }
    return out;
  }

  /**
   * A pill style carrying the owner's colour strip (change 0016, "whose shown hand is whose"): the same colour as
   * the player's shirt and the strip on his name plate.
   */
  _ownerStyle(st, sv) {
    const accent = sv.man && sv.man.accent ? sv.man.accent.main : null;
    if (!accent) return st;
    const key = st.key + '|' + accent;
    let o = this._ownerStyles && this._ownerStyles.get(key);
    if (!o) {
      if (!this._ownerStyles || this._ownerStyles.size > 200) this._ownerStyles = new Map();
      o = { ...st, strip: accent, key };
      this._ownerStyles.set(key, o);
    }
    return o;
  }
}

function roundRect(c, x, y, w, h, r) {
  c.beginPath();
  c.moveTo(x + r, y);
  c.arcTo(x + w, y, x + w, y + h, r);
  c.arcTo(x + w, y + h, x, y + h, r);
  c.arcTo(x, y + h, x, y, r);
  c.arcTo(x, y, x + w, y, r);
  c.closePath();
}

/**
 * Compact hand name for the pill next to a player's cards (QA-17: pills said only "One Pair"), from the engine's
 * description: "One Pair, Aces (Queen kicker)" -> "Pair of Aces, Q kicker", "High Card, Ace (King kicker)" ->
 * "Ace high, K kicker", "Two Pair, Kings and Sevens (Ace kicker)" -> "Kings & Sevens", "Three of a Kind, Sixes
 * (Nine kicker)" -> "Trip Sixes", "Full House, Kings full of Sevens" -> "Kings full of Sevens", "Four of a Kind,
 * Nines" -> "Quad Nines". Anything else: the description (or the name).
 */
export function handPill(hand) {
  if (!hand) return null;
  const d = String(hand.description || '');
  const RANK = { Ace: 'A', King: 'K', Queen: 'Q', Jack: 'J', Ten: 'T', Nine: '9', Eight: '8', Seven: '7', Six: '6', Five: '5', Four: '4', Three: '3', Two: '2' };
  const kick = (s) => { const m = / \((\w+) kicker\)$/.exec(s); return m && RANK[m[1]] ? `, ${RANK[m[1]]} kicker` : ''; };
  const strip = (s) => s.replace(/ \(\w+ kicker\)$/, '');
  let m;
  if ((m = /^High Card, (\w+)/.exec(d))) return `${m[1]} high${kick(d)}`;
  if ((m = /^One Pair, (.+)$/.exec(d))) return `Pair of ${strip(m[1])}${kick(d)}`;
  if ((m = /^Two Pair, (\w+) and (\w+)/.exec(d))) return `${m[1]} & ${m[2]}`;
  if ((m = /^Three of a Kind, (\w+)/.exec(d))) return `Trip ${m[1]}`;
  if ((m = /^Four of a Kind, (\w+)/.exec(d))) return `Quad ${m[1]}`;
  if ((m = /^Full House, (.+)$/.exec(d))) return m[1];
  if (d) return strip(d);
  return hand.name || null;
}

/**
 * Abbreviated hand pill for crowded tables (change 0014: the pill shrinks before it may cover anything):
 * "Pair of Sevens, A kicker" -> "Pair 7s, A", "Kings full of Sevens" -> "Ks full of 7s", "Ace high, K kicker" ->
 * "A high, K", "Straight, Ace High" -> "Straight, A high". Returns null when nothing shortens.
 */
export function handPillShort(text) {
  if (!text) return null;
  const PL = { Aces: 'As', Kings: 'Ks', Queens: 'Qs', Jacks: 'Js', Tens: 'Ts', Nines: '9s', Eights: '8s', Sevens: '7s', Sixes: '6s', Fives: '5s', Fours: '4s', Threes: '3s', Twos: '2s' };
  const SG = { Ace: 'A', King: 'K', Queen: 'Q', Jack: 'J', Ten: 'T', Nine: '9', Eight: '8', Seven: '7', Six: '6', Five: '5', Four: '4', Three: '3', Two: '2' };
  const s = String(text)
    .replace(/\b(Aces|Kings|Queens|Jacks|Tens|Nines|Eights|Sevens|Sixes|Fives|Fours|Threes|Twos)\b/g, (m) => PL[m])
    .replace(/\b(Ace|King|Queen|Jack|Ten|Nine|Eight|Seven|Six|Five|Four|Three|Two)\b/g, (m) => SG[m])
    .replace(/^Pair of /, 'Pair ').replace(/ kicker$/, '').replace(/ High$/, ' high');
  return s !== text ? s : null;
}

function ordinal(n) {
  const s = ['th', 'st', 'nd', 'rd'], v = n % 100;
  return n + (s[(v - 20) % 10] || s[v] || s[0]);
}
