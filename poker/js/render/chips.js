// Casino chips: denominations, colour-up, realistic breakdown, visual pile scaling, and sprite rendering.
//
// Pure functions (no DOM): DENOMS, minDenomFor, breakdown, visualCount, visualGroups, columnize, pileLayout,
// stackHeights, columnizeStack, pileGeometry. Sprite rendering (ChipArt) only touches the DOM when its methods are
// called.
//
// Pile scaling rule (change/0003-renderer.md, retuned in change/0014 for F-09):
//   visible discs N(amount) = clamp(round(2.4 * (amount / bb) ^ 0.6), 1, 150)
//   - strictly monotonic in amount (for a fixed big blind), so more chips never look smaller;
//   - sub-linear, so 0.25x / 0.5x / 1x / 2x / 3x / 5x / 10x of a 150 BB starting stack give 21 / 32 / 49 / 74 /
//     94 / 127 / 150 discs;
//   - a player's STACK is grown one disc at a time onto the shortest of 1-5 towers in one row (stackHeights), so
//     its sprite never gets narrower or lower as the stack grows and every step above is visibly bigger (sprite
//     area x1.5 / x1.3 / x1.4 / x1.2 / x1.3 from 0.25x to 5x; it used to be identical for 0.25x / 0.5x);
//   - capped at 150 discs: a chip leader's towers grow upward, never into the neighbouring seats.
//   The disc COLOURS come from a realistic breakdown of the amount (what a live player would hold), scaled to N.

import { BLIND_LADDER, chipUnitForLevel } from '../config/structures.js';

export const DENOMS = [
  { v: 100, base: '#202026', edge: '#f2f2f2', inlay: '#3c3c46', ink: '#ffffff' },
  { v: 500, base: '#6b3fa8', edge: '#ffffff', inlay: '#8f6ac8', ink: '#ffffff' },
  { v: 1000, base: '#f1c232', edge: '#24357f', inlay: '#f8db7a', ink: '#24357f' },
  { v: 5000, base: '#e2552a', edge: '#ffffff', inlay: '#f0875f', ink: '#ffffff' },
  { v: 25000, base: '#17a356', edge: '#ffffff', inlay: '#55c98a', ink: '#ffffff' },
  { v: 100000, base: '#5a7ea8', edge: '#ffffff', inlay: '#90abcb', ink: '#ffffff' },
  { v: 500000, base: '#d0428a', edge: '#ffe28c', inlay: '#e57fb3', ink: '#ffffff' },
  { v: 1000000, base: '#eee6d2', edge: '#c39226', inlay: '#fff8e8', ink: '#8a6510' },
];
const VALUES = DENOMS.map((d) => d.v);

export function denomIndex(v) {
  const i = VALUES.indexOf(v);
  return i < 0 ? 0 : i;
}

/**
 * Colour-up rule (change 0010): the smallest chip in play follows the tournament's colour-up schedule in
 * config/structures.js (the single source of truth the bots and the engine also use): the unit of the
 * highest ladder level whose big blind is <= bb. bb 200..3,000 -> 100 (T100 is needed up to 1,500/3,000),
 * 4,000..8,000 -> 500, 10K..20K -> 1K, 30K..160K -> 5K, 200K..800K -> 25K, 1.2M+ -> 100K.
 * Monotonic in bb, so small chips disappear as the blinds rise and never come back.
 */
export function minDenomFor(bb) {
  const b = Number(bb) || 0;
  let lvl = 1;
  for (let i = 0; i < BLIND_LADDER.length; i++) if (BLIND_LADDER[i].bb <= b) lvl = i + 1;
  const u = chipUnitForLevel(lvl);
  let d = VALUES[0];
  for (const v of VALUES) if (v <= u) d = v;
  return d;
}

/**
 * Break an amount into chips the way a live player holds them: a little change in the small
 * denominations, the bulk in the top two colours. Returns [{v, n}] from LARGEST to smallest.
 * Stack mode: the top denomination is the largest one worth at least 3 chips, and one "next colour"
 * worth of change is kept in each smaller colour. Greedy mode (bets): fewest chips, like a bet.
 */
export function breakdown(amount, minD = 100, greedy = false) {
  amount = Math.max(0, Math.floor(Number(amount) || 0));
  if (amount <= 0) return [];
  let vals = VALUES.filter((v) => v >= minD);
  if (!vals.length) vals = [VALUES[VALUES.length - 1]];
  let rem = amount - (amount % vals[0]);
  const odd = amount - rem;
  if (rem <= 0) return [{ v: vals[0], n: 1 }];
  let top = 0;
  for (let i = 0; i < vals.length; i++) if (vals[i] * (greedy ? 1 : 3) <= rem) top = i;
  const counts = new Array(top + 1).fill(0);
  for (let i = 0; i < top; i++) {
    const d = vals[i], next = vals[i + 1];
    const r = rem % next;
    let k = r / d;
    if (!greedy && rem - r >= 2 * next) k += next / d; // keep one "next" worth as change
    counts[i] = k;
    rem -= k * d;
  }
  counts[top] += rem / vals[top];
  if (odd * 2 >= vals[0]) counts[0] += 1; // odd chips: show one more small chip
  const out = [];
  for (let i = top; i >= 0; i--) if (counts[i] > 0) out.push({ v: vals[i], n: counts[i] });
  return out;
}

export const MAX_DISCS = 150;

/** Number of discs drawn for an amount (see header). bb falls back to 200. */
export function visualCount(amount, bb) {
  amount = Number(amount) || 0;
  if (amount <= 0) return 0;
  const b = Number(bb) > 0 ? Number(bb) : 200;
  return Math.max(1, Math.min(MAX_DISCS, Math.round(2.4 * Math.pow(amount / b, 0.6))));
}

/**
 * Visual groups for an amount: the realistic breakdown re-scaled so that the total disc count equals
 * visualCount(amount, bb). Returns [{v, n}] from largest to smallest denomination.
 */
export function visualGroups(amount, bb, minD, greedy = false) {
  const N = visualCount(amount, bb);
  if (N <= 0) return [];
  const real = breakdown(amount, minD == null ? minDenomFor(bb) : minD, greedy);
  if (!real.length) return [];
  let gs = real.map((g) => ({ v: g.v, n: g.n }));
  // Too many colours for the number of discs: keep the most valuable groups.
  if (gs.length > N) gs = gs.slice(0, N);
  const C = gs.reduce((s, g) => s + g.n, 0);
  if (N >= C) {
    // Growing: small "change" chips keep their real count; the extra discs go to the top two colours
    // (60/40), like a deep stack that is mostly big chips.
    const extra = N - C;
    if (gs.length === 1) gs[0].n += extra;
    else {
      const a = Math.round(extra * 0.6);
      gs[0].n += a;
      gs[1].n += extra - a;
    }
  } else {
    for (const g of gs) g.n = Math.max(1, Math.round((g.n * N) / C));
  }
  let sum = gs.reduce((s, g) => s + g.n, 0);
  // Fix rounding so the total is exactly N: adjust the biggest group(s).
  while (sum !== N) {
    let bi = 0;
    for (let i = 1; i < gs.length; i++) if (gs[i].n > gs[bi].n) bi = i;
    if (sum < N) { gs[bi].n++; sum++; }
    else if (gs[bi].n > 1) { gs[bi].n--; sum--; }
    else { gs.pop(); sum = gs.reduce((s, g) => s + g.n, 0); }
  }
  return gs.filter((g) => g.n > 0);
}

export const PILE_STYLES = {
  stack: { maxCols: 8, minPer: 8 },
  bet: { maxCols: 6, minPer: 7 },
  pot: { maxCols: 7, minPer: 9 },
  fly: { maxCols: 3, minPer: 6 },
};

/**
 * Split groups into single-colour columns, at most maxCols of them. Column height starts at
 * max(minPer, total / maxCols); when the colours do not fit, the smallest colour is folded into the
 * next one (visual only) before columns are allowed to grow taller (towers).
 */
export function columnize(groups, maxCols = 6, minPer = 8) {
  let gs = groups.filter((g) => g.n > 0).map((g) => ({ v: g.v, n: g.n }));
  if (!gs.length) return [];
  const total = gs.reduce((s, g) => s + g.n, 0);
  let per = Math.max(1, minPer, Math.ceil(total / maxCols));
  const need = (p) => gs.reduce((s, g) => s + Math.ceil(g.n / p), 0);
  while (need(per) > maxCols) {
    if (gs.length > 2) {
      const last = gs.pop();
      gs[gs.length - 1].n += last.n; // fold the smallest colour into the next one
    } else per++;
  }
  const cols = [];
  for (const g of gs) {
    const k = Math.ceil(g.n / per);
    const base = Math.floor(g.n / k), extra = g.n % k;
    for (let j = 0; j < k; j++) cols.push({ v: g.v, n: base + (j < extra ? 1 : 0) });
  }
  return cols;
}

function hash01(i) {
  const x = Math.sin(i * 127.1 + 311.7) * 43758.5453;
  return x - Math.floor(x);
}

/**
 * Column positions relative to the pile anchor. Each entry {x, y, v, n}: (x, y) is the centre of the
 * top face of the BOTTOM disc. Back row first (draw order). Large denominations go to the back row.
 */
export function pileLayout(cols, style, rc, ry, seed = 0) {
  const k = cols.length;
  const out = [];
  if (!k) return out;
  const dx = rc * 2.1;
  const rows = k <= 3 ? [cols] : [cols.slice(0, Math.ceil(k / 2)), cols.slice(Math.ceil(k / 2))];
  const rowY = rows.length === 1 ? [0] : [-ry * 1.45, ry * 0.5];
  const rowX = rows.length === 1 ? [0] : [-dx * 0.25, dx * 0.25];
  for (let ri = 0; ri < rows.length; ri++) {
    const row = rows[ri];
    const w = (row.length - 1) * dx;
    for (let i = 0; i < row.length; i++) {
      let x = -w / 2 + i * dx + rowX[ri];
      let y = rowY[ri];
      if (style === 'pot') {
        x += (hash01(seed * 31 + ri * 7 + i) - 0.5) * rc * 0.5;
        y += (hash01(seed * 17 + ri * 5 + i + 3) - 0.5) * ry * 0.5;
      }
      out.push({ x, y, v: row[i].v, n: row[i].n });
    }
  }
  return out;
}

/**
 * Geometry of a pile sprite without drawing it (pure; ChipArt.pile draws exactly this): the columns, their
 * positions and the sprite's bounds. rc / ry / th = chip radius, its vertical radius and thickness.
 * Returns { cols, pos, x0, x1, y0, y1, w, h } (bounds relative to the anchor, 3 px of padding).
 */
export function pileGeometry(groups, style = 'stack', rc = 6, ry = rc * 0.55, th = rc * 0.34, seed = 0) {
  const st = PILE_STYLES[style] || PILE_STYLES.stack;
  const total = groups.reduce((s, g) => s + g.n, 0);
  let cols, pos;
  if (style === 'stack') {
    // one row of towers (stackHeights); each tower is one or more colour segments stacked on each other
    cols = columnizeStack(groups, total);
    const k = stackHeights(total).length, dx = rc * 2.1, w = (k - 1) * dx;
    pos = cols.map((c) => ({ x: -w / 2 + c.col * dx, y: -c.base * th, v: c.v, n: c.n }));
  } else {
    cols = columnize(groups, st.maxCols, st.minPer);
    pos = pileLayout(cols, style, rc, ry, seed);
  }
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
  for (const p of pos) {
    x0 = Math.min(x0, p.x - rc); x1 = Math.max(x1, p.x + rc);
    y0 = Math.min(y0, p.y - (p.n - 1) * th - ry); y1 = Math.max(y1, p.y + th + ry);
  }
  const pad = 3;
  x0 -= pad; x1 += pad; y0 -= pad; y1 += pad;
  return { cols, pos, x0, x1, y0, y1, w: x1 - x0, h: y1 - y0 };
}

/**
 * Tower heights of a player's stack of N discs (F-09: 0.25x and 0.5x, or 2x and 3x, of a starting stack looked the
 * same: every colour took its own column, so any stack past ~0.75x was 8 short columns, 67 px wide).
 * The stack is GROWN one disc at a time: the active tower count C(m) = ceil(sqrt(m) / 1.75), 1..5, never shrinks,
 * and each disc goes onto the shortest active tower. So neither the width (towers) nor the height (the tallest
 * tower) can ever decrease as the stack grows: the sprite is monotonic by construction. N 12 -> 2 towers of 6,
 * 21 -> 3 x ~7, 33 -> 4 x ~9, 52 -> 5 x ~11, 82 -> ~17, 106 -> ~22, 148 -> ~30.
 */
const STACK_HEIGHTS = [[]];
export function stackHeights(total) {
  total = Math.max(0, Math.min(MAX_DISCS, Math.round(total)));
  while (STACK_HEIGHTS.length <= total) {
    const m = STACK_HEIGHTS.length;
    const hts = STACK_HEIGHTS[m - 1].slice();
    const c = Math.max(1, Math.min(5, Math.ceil(Math.sqrt(m) / 1.75)));
    while (hts.length < c) hts.push(0);
    let bi = 0;
    for (let i = 1; i < hts.length; i++) if (hts[i] < hts[bi]) bi = i;
    hts[bi]++;
    STACK_HEIGHTS.push(hts);
  }
  return STACK_HEIGHTS[total];
}

/**
 * Colour segments of a player's stack: the towers of stackHeights() filled from the left with the most valuable
 * chips first (a tower may end with the next colour on top, like a real stack topped with change).
 * Returns [{ col, base, v, n }] (base = discs under the segment).
 */
export function columnizeStack(groups, total = groups.reduce((s, g) => s + g.n, 0)) {
  const hts = stackHeights(total);
  const gs = groups.filter((g) => g.n > 0).map((g) => ({ v: g.v, n: g.n }));
  const out = [];
  let gi = 0;
  hts.forEach((h, col) => {
    let base = 0;
    while (base < h && gi < gs.length) {
      const take = Math.min(h - base, gs[gi].n);
      out.push({ col, base, v: gs[gi].v, n: take });
      base += take;
      gs[gi].n -= take;
      if (!gs[gi].n) gi++;
    }
  });
  return out;
}

// ---------------------------------------------------------------------------------------------
// Sprites
// ---------------------------------------------------------------------------------------------

export function shade(hex, amt) {
  const n = parseInt(hex.slice(1), 16);
  let r = (n >> 16) & 255, g = (n >> 8) & 255, b = n & 255;
  if (amt < 0) { r *= 1 + amt; g *= 1 + amt; b *= 1 + amt; }
  else { r += (255 - r) * amt; g += (255 - g) * amt; b += (255 - b) * amt; }
  return `rgb(${r | 0},${g | 0},${b | 0})`;
}

function makeCanvas(w, h) {
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.ceil(w));
  c.height = Math.max(1, Math.ceil(h));
  return c;
}

/** Paint one chip (oblique view) with its top-face centre at (x, y). */
function paintDisc(c, x, y, rc, ry, th, d, variant) {
  const side = shade(d.base, -0.32);
  // side band
  c.fillStyle = side;
  c.beginPath();
  c.ellipse(x, y + th, rc, ry, 0, 0, Math.PI * 2);
  c.fill();
  c.fillRect(x - rc, y, rc * 2, th);
  // edge spots on the side band
  c.fillStyle = d.edge;
  const phase = variant * (Math.PI / 12);
  for (let k = 0; k < 8; k++) {
    const a = phase + (k * Math.PI) / 4;
    const s = Math.sin(a);
    if (s <= 0.12) continue;
    const ex = x + rc * Math.cos(a);
    const w = Math.max(0.6, rc * 0.28 * s);
    c.fillRect(ex - w / 2, y + ry * s, w, th * 0.95);
  }
  // thin dark seam at the bottom of the disc
  c.strokeStyle = 'rgba(0,0,0,0.35)';
  c.lineWidth = Math.max(0.5, th * 0.18);
  c.beginPath();
  c.ellipse(x, y + th, rc, ry, 0, 0.05, Math.PI - 0.05);
  c.stroke();
  // top face
  c.fillStyle = d.base;
  c.beginPath();
  c.ellipse(x, y, rc, ry, 0, 0, Math.PI * 2);
  c.fill();
  // rim spots on the face (dashed ellipse)
  const per = Math.PI * 2 * Math.sqrt((rc * rc + ry * ry) / 2) * 0.86;
  c.save();
  c.setLineDash([per / 16, per / 16]);
  c.lineDashOffset = variant * (per / 40);
  c.strokeStyle = d.edge;
  c.lineWidth = Math.max(0.8, rc * 0.2);
  c.beginPath();
  c.ellipse(x, y, rc * 0.84, ry * 0.84, 0, 0, Math.PI * 2);
  c.stroke();
  c.restore();
  // inlay
  c.fillStyle = d.inlay;
  c.beginPath();
  c.ellipse(x, y, rc * 0.55, ry * 0.55, 0, 0, Math.PI * 2);
  c.fill();
  c.strokeStyle = 'rgba(0,0,0,0.25)';
  c.lineWidth = Math.max(0.4, rc * 0.05);
  c.stroke();
  // highlight + outline
  c.strokeStyle = 'rgba(255,255,255,0.28)';
  c.lineWidth = Math.max(0.4, rc * 0.06);
  c.beginPath();
  c.ellipse(x, y, rc * 0.96, ry * 0.94, 0, Math.PI * 1.05, Math.PI * 1.7);
  c.stroke();
  c.strokeStyle = 'rgba(0,0,0,0.55)';
  c.lineWidth = Math.max(0.5, rc * 0.07);
  c.beginPath();
  c.ellipse(x, y, rc, ry, 0, 0, Math.PI * 2);
  c.stroke();
}

/** Paint a chip seen straight from above (used for coins spinning in the air). */
function paintFace(c, x, y, r, d) {
  c.fillStyle = d.base;
  c.beginPath(); c.arc(x, y, r, 0, Math.PI * 2); c.fill();
  const per = Math.PI * 2 * r * 0.84;
  c.save();
  c.setLineDash([per / 16, per / 16]);
  c.strokeStyle = d.edge; c.lineWidth = r * 0.2;
  c.beginPath(); c.arc(x, y, r * 0.84, 0, Math.PI * 2); c.stroke();
  c.restore();
  c.fillStyle = d.inlay;
  c.beginPath(); c.arc(x, y, r * 0.55, 0, Math.PI * 2); c.fill();
  c.strokeStyle = 'rgba(0,0,0,0.55)'; c.lineWidth = Math.max(0.5, r * 0.07);
  c.beginPath(); c.arc(x, y, r, 0, Math.PI * 2); c.stroke();
}

export class ChipArt {
  constructor() {
    this.dpr = 1;
    this.rc = 6;
    this.ry = 3.3;
    this.th = 2;
    this._discs = new Map();
    this._piles = new Map();
  }

  /** Set chip radius (CSS px) and device pixel ratio. Clears caches when they change. */
  configure(rc, dpr) {
    if (Math.abs(rc - this.rc) < 1e-6 && dpr === this.dpr) return;
    this.rc = rc;
    this.ry = rc * 0.55;
    this.th = rc * 0.34;
    this.dpr = dpr;
    this._discs.clear();
    this._piles.clear();
  }

  /** Oblique disc sprite. The top-face centre is at (pad + rc, pad + ry) in CSS px. */
  disc(di, variant = 0) {
    const key = di * 4 + (variant % 3);
    let s = this._discs.get(key);
    if (s) return s;
    const { rc, ry, th, dpr } = this;
    const pad = 1.5;
    const w = rc * 2 + pad * 2, h = ry * 2 + th + pad * 2;
    const cv = makeCanvas(w * dpr, h * dpr);
    const c = cv.getContext('2d');
    c.scale(dpr, dpr);
    paintDisc(c, pad + rc, pad + ry, rc, ry, th, DENOMS[di], variant % 3);
    s = { canvas: cv, w, h, ox: pad + rc, oy: pad + ry };
    this._discs.set(key, s);
    return s;
  }

  /** Top-down face sprite (radius rc). */
  face(di) {
    const key = 100 + di;
    let s = this._discs.get(key);
    if (s) return s;
    const { rc, dpr } = this;
    const pad = 1;
    const w = rc * 2 + pad * 2;
    const cv = makeCanvas(w * dpr, w * dpr);
    const c = cv.getContext('2d');
    c.scale(dpr, dpr);
    paintFace(c, pad + rc, pad + rc, rc, DENOMS[di]);
    s = { canvas: cv, w, h: w, ox: pad + rc, oy: pad + rc };
    this._discs.set(key, s);
    return s;
  }

  /** Draw one oblique disc whose top-face centre is at (x, y). sy squashes vertically (flip in the air). */
  drawDisc(ctx, di, x, y, variant = 0, sy = 1, scale = 1) {
    const s = this.disc(di, variant);
    if (sy === 1 && scale === 1) ctx.drawImage(s.canvas, x - s.ox, y - s.oy, s.w, s.h);
    else ctx.drawImage(s.canvas, x - s.ox * scale, y - s.oy * sy * scale, s.w * scale, s.h * sy * scale);
  }

  /** Draw a column of n discs of denomination value v; (x, y) = top face of the bottom disc. */
  drawColumn(ctx, v, n, x, y) {
    const di = denomIndex(v);
    for (let i = 0; i < n; i++) this.drawDisc(ctx, di, x, y - i * this.th, (i * 7 + di) % 3);
  }

  /**
   * Render (and cache) a pile sprite for the given visual groups.
   * Returns {canvas, ax, ay, w, h, top} where (ax, ay) is the anchor inside the sprite (CSS px)
   * and `top` is the y offset of the pile's highest pixel relative to the anchor (negative).
   */
  pile(groups, style = 'stack', seed = 0) {
    if (!groups || !groups.length) return null;
    let key = style + seed;
    for (const g of groups) key += '|' + g.v + 'x' + g.n;
    let s = this._piles.get(key);
    if (s) return s;
    const { rc, ry, th, dpr } = this;
    const G = pileGeometry(groups, style, rc, ry, th, seed);
    const { pos, x0, y0, w, h } = G;
    const pad = 3;
    const cv = makeCanvas(w * dpr, h * dpr);
    const c = cv.getContext('2d');
    c.scale(dpr, dpr);
    c.translate(-x0, -y0);
    // contact shadows
    c.fillStyle = 'rgba(0,0,0,0.28)';
    for (const p of pos) {
      c.beginPath();
      c.ellipse(p.x + rc * 0.12, p.y + th + ry * 0.35, rc * 1.02, ry * 0.9, 0, 0, Math.PI * 2);
      c.fill();
    }
    for (const p of pos) this.drawColumn(c, p.v, p.n, p.x, p.y);
    s = { canvas: cv, ax: -x0, ay: -y0, w, h, top: y0 + pad, cols: pos };
    if (this._piles.size > 160) this._piles.clear();
    this._piles.set(key, s);
    return s;
  }

  /** Draw a pile sprite with its anchor at (x, y). */
  drawPile(ctx, sprite, x, y, alpha = 1) {
    if (!sprite) return;
    if (alpha !== 1) ctx.globalAlpha = alpha;
    ctx.drawImage(sprite.canvas, x - sprite.ax, y - sprite.ay, sprite.w, sprite.h);
    if (alpha !== 1) ctx.globalAlpha = 1;
  }
}

/** Flatten visual groups into a list of denomination indices, largest first (for flying chips). */
export function discList(groups, max = 999) {
  const out = [];
  for (const g of groups) {
    const di = denomIndex(g.v);
    for (let i = 0; i < g.n && out.length < max; i++) out.push(di);
  }
  return out;
}

/** Compact money formatting: 950, 12,500, 125K, 1.25M. `tight` forces compact above 9,999. */
export function fmtAmount(v, tight = false) {
  v = Math.round(Number(v) || 0);
  const a = Math.abs(v);
  const trim = (s) => (s.includes('.') ? s.replace(/0+$/, '').replace(/\.$/, '') : s);
  if (a >= 1e6) return trim((v / 1e6).toFixed(a >= 1e8 ? 0 : a >= 1e7 ? 1 : 2)) + 'M';
  if (tight && a >= 1e4) return trim((v / 1e3).toFixed(a >= 1e5 ? 0 : 1)) + 'K';
  return v.toLocaleString('en-US');
}
