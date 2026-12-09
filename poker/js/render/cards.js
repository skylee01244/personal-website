// Playing cards drawn with vector shapes on the canvas, cached as sprites.
//
// Face layout ("index" style, readable on phones): big rank top-left, small suit under it,
// big suit pip bottom-right. Two-colour (red/black) or four-colour deck (spades black, hearts red,
// diamonds blue, clubs green). Backs: maroon lattice with a gold inner border.
// Card height = 1.4 x width. Sprites include a soft drop shadow and are keyed by (card, width, colours).

const RANK_TEXT = { T: '10', J: 'J', Q: 'Q', K: 'K', A: 'A' };
const COLORS_2 = { s: '#16161a', c: '#16161a', h: '#d0202e', d: '#d0202e' };
const COLORS_4 = { s: '#16161a', c: '#13853c', h: '#d0202e', d: '#1d5fd1' };

export const CARD_RATIO = 1.4;

/** Trace a suit shape of height s centred at (x, y). Caller fills. */
export function suitPath(c, suit, x, y, s) {
  c.beginPath();
  if (suit === 'h') {
    c.moveTo(x, y + 0.46 * s);
    c.bezierCurveTo(x - 0.2 * s, y + 0.28 * s, x - 0.56 * s, y + 0.02 * s, x - 0.5 * s, y - 0.22 * s);
    c.bezierCurveTo(x - 0.44 * s, y - 0.5 * s, x - 0.08 * s, y - 0.52 * s, x, y - 0.24 * s);
    c.bezierCurveTo(x + 0.08 * s, y - 0.52 * s, x + 0.44 * s, y - 0.5 * s, x + 0.5 * s, y - 0.22 * s);
    c.bezierCurveTo(x + 0.56 * s, y + 0.02 * s, x + 0.2 * s, y + 0.28 * s, x, y + 0.46 * s);
    c.closePath();
  } else if (suit === 'd') {
    c.moveTo(x, y - 0.5 * s);
    c.quadraticCurveTo(x + 0.14 * s, y - 0.16 * s, x + 0.4 * s, y);
    c.quadraticCurveTo(x + 0.14 * s, y + 0.16 * s, x, y + 0.5 * s);
    c.quadraticCurveTo(x - 0.14 * s, y + 0.16 * s, x - 0.4 * s, y);
    c.quadraticCurveTo(x - 0.14 * s, y - 0.16 * s, x, y - 0.5 * s);
    c.closePath();
  } else if (suit === 's') {
    c.moveTo(x, y - 0.5 * s);
    c.bezierCurveTo(x + 0.2 * s, y - 0.28 * s, x + 0.56 * s, y - 0.06 * s, x + 0.5 * s, y + 0.16 * s);
    c.bezierCurveTo(x + 0.44 * s, y + 0.4 * s, x + 0.12 * s, y + 0.42 * s, x + 0.03 * s, y + 0.2 * s);
    c.quadraticCurveTo(x + 0.08 * s, y + 0.42 * s, x + 0.2 * s, y + 0.5 * s);
    c.lineTo(x - 0.2 * s, y + 0.5 * s);
    c.quadraticCurveTo(x - 0.08 * s, y + 0.42 * s, x - 0.03 * s, y + 0.2 * s);
    c.bezierCurveTo(x - 0.12 * s, y + 0.42 * s, x - 0.44 * s, y + 0.4 * s, x - 0.5 * s, y + 0.16 * s);
    c.bezierCurveTo(x - 0.56 * s, y - 0.06 * s, x - 0.2 * s, y - 0.28 * s, x, y - 0.5 * s);
    c.closePath();
  } else {
    // clubs: three lobes + stem
    const r = 0.215 * s;
    c.moveTo(x + r, y - 0.26 * s);
    c.arc(x, y - 0.26 * s, r, 0, Math.PI * 2);
    c.moveTo(x - 0.24 * s + r, y + 0.07 * s);
    c.arc(x - 0.24 * s, y + 0.07 * s, r, 0, Math.PI * 2);
    c.moveTo(x + 0.24 * s + r, y + 0.07 * s);
    c.arc(x + 0.24 * s, y + 0.07 * s, r, 0, Math.PI * 2);
    c.moveTo(x - 0.1 * s, y - 0.05 * s);
    c.lineTo(x + 0.1 * s, y - 0.05 * s);
    c.lineTo(x + 0.1 * s, y + 0.1 * s);
    c.lineTo(x - 0.1 * s, y + 0.1 * s);
    c.closePath();
    c.moveTo(x - 0.03 * s, y + 0.05 * s);
    c.quadraticCurveTo(x + 0.02 * s, y + 0.38 * s, x + 0.2 * s, y + 0.5 * s);
    c.lineTo(x - 0.2 * s, y + 0.5 * s);
    c.quadraticCurveTo(x - 0.02 * s, y + 0.38 * s, x + 0.03 * s, y + 0.05 * s);
    c.closePath();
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

function paintFace(c, card, w, h, colors) {
  const rank = card[0], suit = card[1];
  const col = colors[suit] || '#111';
  roundRect(c, 0, 0, w, h, w * 0.1);
  c.fillStyle = '#fdfcf7';
  c.fill();
  c.lineWidth = Math.max(0.6, w * 0.02);
  c.strokeStyle = 'rgba(0,0,0,0.28)';
  c.stroke();
  // subtle paper gradient
  const g = c.createLinearGradient(0, 0, 0, h);
  g.addColorStop(0, 'rgba(255,255,255,0)');
  g.addColorStop(1, 'rgba(0,0,0,0.06)');
  c.fillStyle = g;
  roundRect(c, 0, 0, w, h, w * 0.1);
  c.fill();
  // rank
  const txt = RANK_TEXT[rank] || rank;
  const fs = txt.length > 1 ? w * 0.42 : w * 0.5;
  c.fillStyle = col;
  c.textAlign = 'center';
  c.textBaseline = 'alphabetic';
  c.font = `800 ${fs}px system-ui, -apple-system, "Segoe UI", Roboto, Arial, sans-serif`;
  const rx = w * 0.27;
  if (txt.length > 1) {
    // squeeze "10" so it stays inside the index column
    c.save();
    c.translate(rx, w * 0.5);
    c.scale(0.82, 1);
    c.fillText(txt, 0, 0);
    c.restore();
  } else c.fillText(txt, rx, w * 0.5);
  // small suit under the rank
  suitPath(c, suit, rx, w * 0.73, w * 0.28);
  c.fill();
  // big pip
  suitPath(c, suit, w * 0.62, h * 0.66, w * 0.56);
  c.fill();
  // face cards get a little frame accent around the big pip
  if (rank === 'J' || rank === 'Q' || rank === 'K') {
    c.strokeStyle = col;
    c.globalAlpha = 0.35;
    c.lineWidth = Math.max(0.6, w * 0.025);
    roundRect(c, w * 0.32, h * 0.43, w * 0.6, h * 0.48, w * 0.06);
    c.stroke();
    c.globalAlpha = 1;
  }
}

function paintBack(c, w, h) {
  roundRect(c, 0, 0, w, h, w * 0.1);
  c.fillStyle = '#fbf8f0';
  c.fill();
  c.lineWidth = Math.max(0.6, w * 0.02);
  c.strokeStyle = 'rgba(0,0,0,0.3)';
  c.stroke();
  const ins = w * 0.075;
  c.save();
  roundRect(c, ins, ins, w - ins * 2, h - ins * 2, w * 0.06);
  c.fillStyle = '#9b1730';
  c.fill();
  c.clip();
  // lattice
  c.strokeStyle = 'rgba(255,214,150,0.42)';
  c.lineWidth = Math.max(0.5, w * 0.022);
  const step = w * 0.15;
  c.beginPath();
  for (let k = -h; k < w + h; k += step) {
    c.moveTo(k, 0); c.lineTo(k + h, h);
    c.moveTo(k, h); c.lineTo(k + h, 0);
  }
  c.stroke();
  // centre emblem
  c.fillStyle = 'rgba(255,224,170,0.9)';
  suitPath(c, 's', w / 2, h / 2, w * 0.36);
  c.fill();
  c.restore();
  c.strokeStyle = 'rgba(255,214,150,0.85)';
  c.lineWidth = Math.max(0.5, w * 0.02);
  roundRect(c, ins * 1.5, ins * 1.5, w - ins * 3, h - ins * 3, w * 0.05);
  c.stroke();
}

export class CardArt {
  constructor() {
    this.dpr = 1;
    this.fourColor = false;
    this._cache = new Map();
  }

  configure(dpr, fourColor) {
    if (dpr === this.dpr && !!fourColor === this.fourColor) return;
    this.dpr = dpr;
    this.fourColor = !!fourColor;
    this._cache.clear();
  }

  clear() { this._cache.clear(); }

  /**
   * Sprite for a card face (card = 'As') or the back (card = null). w is the card width in CSS px. `frame`: an
   * optional colour for a thin frame inside the card's outline (change 0016: a shown hand wears its owner's colour;
   * baked into the sprite, so a framed card costs one drawImage like any other).
   * Returns {canvas, w, h, pad}: the card occupies (pad, pad, w, h) inside the sprite.
   */
  sprite(card, w, frame = null) {
    const wq = Math.max(6, Math.round(w * 2) / 2);
    const key = (card || 'back') + '|' + wq + (frame ? '|' + frame : '');
    let s = this._cache.get(key);
    if (s) return s;
    const h = wq * CARD_RATIO;
    const pad = Math.max(2, wq * 0.08);
    const dpr = this.dpr;
    const cv = document.createElement('canvas');
    cv.width = Math.ceil((wq + pad * 2) * dpr);
    cv.height = Math.ceil((h + pad * 2) * dpr);
    const c = cv.getContext('2d');
    c.scale(dpr, dpr);
    c.translate(pad, pad);
    // drop shadow
    c.save();
    c.shadowColor = 'rgba(0,0,0,0.45)';
    c.shadowBlur = Math.max(2, wq * 0.07) * dpr;
    c.shadowOffsetY = Math.max(1, wq * 0.03) * dpr;
    roundRect(c, 0, 0, wq, h, wq * 0.1);
    c.fillStyle = '#000';
    c.fill();
    c.restore();
    if (card) paintFace(c, card, wq, h, this.fourColor ? COLORS_4 : COLORS_2);
    else paintBack(c, wq, h);
    if (frame) {
      const lw = Math.max(1.5, wq * 0.075);
      roundRect(c, lw / 2, lw / 2, wq - lw, h - lw, Math.max(1, wq * 0.1 - lw / 2));
      c.strokeStyle = frame;
      c.lineWidth = lw;
      c.stroke();
    }
    s = { canvas: cv, w: wq, h, pad };
    if (this._cache.size > 300) this._cache.clear();
    this._cache.set(key, s);
    return s;
  }

  /**
   * Draw a card centred at (x, y) with width w, rotation rot (radians) and horizontal scale sx
   * (flip animation: |sx| goes 1 -> 0 -> 1 while the face swaps). card = null draws the back. frame: see sprite().
   */
  draw(ctx, card, x, y, w, rot = 0, sx = 1, alpha = 1, frame = null) {
    if (w <= 0 || alpha <= 0) return;
    const s = this.sprite(card, w, frame);
    const k = w / s.w;
    const fw = (s.w + s.pad * 2) * k, fh = (s.h + s.pad * 2) * k;
    ctx.save();
    if (alpha !== 1) ctx.globalAlpha = alpha;
    ctx.translate(x, y);
    if (rot) ctx.rotate(rot);
    if (sx !== 1) ctx.scale(Math.max(0.001, Math.abs(sx)), 1);
    ctx.drawImage(s.canvas, -fw / 2, -fh / 2, fw, fh);
    ctx.restore();
  }
}

/** Human-friendly card text, e.g. 'A♠'. */
export function cardLabel(card) {
  if (!card) return '';
  const sym = { s: '♠', h: '♥', d: '♦', c: '♣' }[card[1]] || '';
  return (RANK_TEXT[card[0]] || card[0]) + sym;
}
