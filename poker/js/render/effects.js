// Overlay effects: text pills (cached sprites), name plates, floating action labels, banners,
// confetti/spark particles, screen shake, turn glow + timer ring, speech bubbles.
// Everything here is time based and independent of the tween system: effects never block play().

const FONT = 'system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif';

function rr(c, x, y, w, h, r) {
  r = Math.min(r, h / 2, w / 2);
  c.beginPath();
  c.moveTo(x + r, y);
  c.arcTo(x + w, y, x + w, y + h, r);
  c.arcTo(x + w, y + h, x, y + h, r);
  c.arcTo(x, y + h, x, y, r);
  c.arcTo(x, y, x + w, y, r);
  c.closePath();
}
export { rr as roundRectPath };

/** Text pill sprites, cached by text + style. */
export class Pills {
  constructor() { this.dpr = 1; this._c = new Map(); this._m = null; }
  configure(dpr) { if (dpr !== this.dpr) { this.dpr = dpr; this._c.clear(); } }
  clear() { this._c.clear(); }
  _measure() {
    if (!this._m) this._m = document.createElement('canvas').getContext('2d');
    return this._m;
  }
  /**
   * style: {size, weight, fg, bg, border, padX, padY, radius, shadow}
   * returns {canvas, w, h}
   */
  get(text, style) {
    const key = text + '\u0001' + style.key;
    let s = this._c.get(key);
    if (s) return s;
    const m = this._measure();
    const font = `${style.weight || 700} ${style.size}px ${FONT}`;
    m.font = font;
    const tw = m.measureText(text).width;
    const padX = style.padX != null ? style.padX : style.size * 0.55;
    const padY = style.padY != null ? style.padY : style.size * 0.28;
    const w = Math.ceil(tw + padX * 2), h = Math.ceil(style.size * 1.15 + padY * 2);
    const sp = style.shadow ? 4 : 1;
    const cv = document.createElement('canvas');
    cv.width = Math.ceil((w + sp * 2) * this.dpr);
    cv.height = Math.ceil((h + sp * 2) * this.dpr);
    const c = cv.getContext('2d');
    c.scale(this.dpr, this.dpr);
    c.translate(sp, sp);
    if (style.bg) {
      if (style.shadow) { c.shadowColor = 'rgba(0,0,0,0.5)'; c.shadowBlur = 4 * this.dpr; c.shadowOffsetY = 1 * this.dpr; }
      rr(c, 0, 0, w, h, style.radius != null ? style.radius : h / 2);
      c.fillStyle = style.bg;
      c.fill();
      c.shadowColor = 'transparent';
      if (style.border) { c.lineWidth = 1; c.strokeStyle = style.border; c.stroke(); }
      if (style.strip) {
        // the owner's colour on the left end, like the name plate's strip (change 0016: whose hand is whose); it
        // sits in the left padding, so the pill keeps its size
        c.save();
        rr(c, 0, 0, w, h, style.radius != null ? style.radius : h / 2);
        c.clip();
        c.fillStyle = style.strip;
        c.fillRect(0, 0, Math.max(3, style.size * 0.34), h);
        c.restore();
      }
    }
    c.font = font;
    c.textAlign = 'center';
    c.textBaseline = 'middle';
    if (!style.bg) { c.lineWidth = Math.max(2, style.size * 0.22); c.strokeStyle = 'rgba(0,0,0,0.75)'; c.lineJoin = 'round'; c.strokeText(text, w / 2, h / 2 + 0.5); }
    c.fillStyle = style.fg || '#fff';
    c.fillText(text, w / 2, h / 2 + 0.5);
    s = { canvas: cv, w: w + sp * 2, h: h + sp * 2 };
    if (this._c.size > 400) this._c.clear();
    this._c.set(key, s);
    return s;
  }
  /** Draw centred at (x, y) with optional scale and alpha. */
  draw(ctx, text, style, x, y, scale = 1, alpha = 1) {
    if (!text || alpha <= 0) return null;
    const s = this.get(text, style);
    const w = s.w * scale, h = s.h * scale;
    if (alpha !== 1) ctx.globalAlpha = alpha;
    ctx.drawImage(s.canvas, x - w / 2, y - h / 2, w, h);
    if (alpha !== 1) ctx.globalAlpha = 1;
    return s;
  }
}

/** Build the pill styles for a layout (font sizes scale with u). */
export function makeStyles(L) {
  const f = L.font;
  const mk = (o) => ({ ...o, key: Object.values(o).join('|') });
  return {
    bet: mk({ size: f.small, weight: 700, fg: '#fff8e1', bg: 'rgba(8,14,10,0.78)', padX: f.small * 0.5, padY: f.small * 0.12 }),
    pot: mk({ size: f.label, weight: 800, fg: '#ffe9a6', bg: 'rgba(8,14,10,0.8)', border: 'rgba(255,220,140,0.35)', padY: f.label * 0.14 }),
    potTotal: mk({ size: Math.max(9, Math.round(f.small * 0.92)), weight: 700, fg: '#d9eadf', bg: 'rgba(8,14,10,0.72)', padY: f.small * 0.08, padX: f.small * 0.45 }),
    action: mk({ size: f.label, weight: 800, fg: '#ffffff', bg: 'rgba(20,24,30,0.92)', border: 'rgba(255,255,255,0.25)', shadow: true, padY: f.label * 0.16 }),
    fold: mk({ size: f.label, weight: 800, fg: '#d6d6d6', bg: 'rgba(60,60,64,0.92)', shadow: true, padY: f.label * 0.16 }),
    check: mk({ size: f.label, weight: 800, fg: '#ffffff', bg: 'rgba(40,120,200,0.95)', shadow: true, padY: f.label * 0.16 }),
    call: mk({ size: f.label, weight: 800, fg: '#ffffff', bg: 'rgba(28,140,80,0.95)', shadow: true, padY: f.label * 0.16 }),
    raise: mk({ size: f.label, weight: 800, fg: '#2b1a00', bg: 'rgba(255,190,40,0.97)', shadow: true, padY: f.label * 0.16 }),
    allin: mk({ size: Math.round(f.label * 1.05), weight: 900, fg: '#ffffff', bg: 'rgba(214,30,48,0.97)', border: 'rgba(255,220,220,0.7)', shadow: true, padY: f.label * 0.16 }),
    badge: mk({ size: Math.max(9, Math.round(f.small * 0.95)), weight: 900, fg: '#ffffff', bg: '#d21e30', border: 'rgba(255,255,255,0.6)', padX: f.small * 0.45, padY: f.small * 0.06 }),
    hand: mk({ size: f.small, weight: 800, fg: '#1a1300', bg: 'rgba(255,214,90,0.96)', shadow: true, padY: f.small * 0.12 }),
    handDim: mk({ size: f.small, weight: 700, fg: '#f0f0f0', bg: 'rgba(30,30,34,0.88)', padY: f.small * 0.12 }),
    win: mk({ size: Math.round(f.label * 1.05), weight: 900, fg: '#1a1300', bg: 'rgba(255,214,90,0.98)', border: '#fff3c4', shadow: true, padY: f.label * 0.16 }),
    small: mk({ size: f.small, weight: 700, fg: 'rgba(255,255,255,0.8)', bg: null }),
    burn: mk({ size: Math.max(9, Math.round(f.small * 0.9)), weight: 800, fg: '#ffd7a0', bg: 'rgba(40,20,10,0.82)', padY: 1 }),
    chat: mk({ size: f.small, weight: 600, fg: '#16161a', bg: '#ffffff', radius: 8, shadow: true }),
    bannerT: mk({ size: f.big, weight: 900, fg: '#ffffff', bg: null }),
    bannerS: mk({ size: f.label, weight: 700, fg: '#ffe9a6', bg: null }),
    out: mk({ size: f.label, weight: 800, fg: '#ffffff', bg: 'rgba(120,20,30,0.95)', shadow: true, padY: f.label * 0.16 }),
  };
}

/** Name plate sprites. */
export class Plates {
  constructor() { this.dpr = 1; this._c = new Map(); }
  configure(dpr) { if (dpr !== this.dpr) { this.dpr = dpr; this._c.clear(); } }
  clear() { this._c.clear(); }
  /** info: {name, line2, accent, empty, hero} */
  get(w, h, info, L) {
    const key = [w, h, info.name, info.line2, info.accent, info.empty ? 1 : 0, info.hero ? 1 : 0].join('|');
    let s = this._c.get(key);
    if (s) return s;
    const pad = 4;
    const cv = document.createElement('canvas');
    cv.width = Math.ceil((w + pad * 2) * this.dpr);
    cv.height = Math.ceil((h + pad * 2) * this.dpr);
    const c = cv.getContext('2d');
    c.scale(this.dpr, this.dpr);
    c.translate(pad, pad);
    const r = h * 0.32;
    if (info.empty) {
      rr(c, 0.5, 0.5, w - 1, h - 1, r);
      c.fillStyle = 'rgba(0,0,0,0.25)';
      c.fill();
      c.setLineDash([4, 3]);
      c.strokeStyle = 'rgba(255,255,255,0.28)';
      c.stroke();
      c.setLineDash([]);
      c.fillStyle = 'rgba(255,255,255,0.45)';
      c.font = `600 ${Math.max(9, Math.round(h * 0.42))}px ${FONT}`;
      c.textAlign = 'center';
      c.textBaseline = 'middle';
      c.fillText(info.name || 'Empty seat', w / 2, h / 2);
    } else {
      c.shadowColor = 'rgba(0,0,0,0.55)';
      c.shadowBlur = 5 * this.dpr;
      c.shadowOffsetY = 1.5 * this.dpr;
      rr(c, 0, 0, w, h, r);
      const g = c.createLinearGradient(0, 0, 0, h);
      g.addColorStop(0, info.hero ? 'rgba(42,38,24,0.96)' : 'rgba(22,49,44,0.98)');
      g.addColorStop(1, info.hero ? 'rgba(20,18,10,0.96)' : 'rgba(9,29,25,0.98)');
      c.fillStyle = g;
      c.fill();
      c.shadowColor = 'transparent';
      c.lineWidth = 1;
      c.strokeStyle = info.hero ? 'rgba(255,214,110,0.75)' : 'rgba(255,255,255,0.16)';
      c.stroke();
      // accent strip
      c.save();
      rr(c, 0, 0, w, h, r);
      c.clip();
      c.fillStyle = info.accent;
      c.fillRect(0, 0, Math.max(3, h * 0.13), h);
      c.restore();
      const fx = w / 2 + h * 0.06;
      c.textAlign = 'center';
      c.textBaseline = 'middle';
      // fonts follow the plate height, so plates scaled up for short-handed tables (owner item C) get bigger text
      c.fillStyle = '#ffffff';
      c.font = `700 ${Math.max(10, Math.round(h * 0.405))}px ${FONT}`;
      c.fillText(ellipsize(c, info.name, w - h * 0.5), fx, h * 0.3);
      c.fillStyle = info.hero ? '#ffe08a' : '#9fe0b0';
      c.font = `700 ${Math.max(10, Math.round(h * 0.45))}px ${FONT}`;
      c.fillText(ellipsize(c, info.line2, w - h * 0.4), fx, h * 0.71);
    }
    s = { canvas: cv, w: w + pad * 2, h: h + pad * 2 };
    if (this._c.size > 120) this._c.clear();
    this._c.set(key, s);
    return s;
  }
  draw(ctx, P, info, L, alpha = 1) {
    const s = this.get(P.w, P.h, info, L);
    if (alpha !== 1) ctx.globalAlpha = alpha;
    ctx.drawImage(s.canvas, P.x - s.w / 2, P.y - s.h / 2, s.w, s.h);
    if (alpha !== 1) ctx.globalAlpha = 1;
  }
}

function ellipsize(c, text, maxW) {
  text = String(text == null ? '' : text);
  if (c.measureText(text).width <= maxW) return text;
  let t = text;
  while (t.length > 1 && c.measureText(t + '…').width > maxW) t = t.slice(0, -1);
  return t + '…';
}

// ------------------------------------------------------------------------------------------------
// Time-based overlays
// ------------------------------------------------------------------------------------------------

const CONFETTI = ['#ffd84a', '#ff5a6a', '#4ad6ff', '#7dff8a', '#ffffff', '#c68bff', '#ff9f43'];

export class Effects {
  constructor() {
    this.floaters = [];
    this.banners = [];
    this.parts = [];
    for (let i = 0; i < 160; i++) this.parts.push({ on: false, x: 0, y: 0, vx: 0, vy: 0, r: 0, vr: 0, s: 0, c: '#fff', age: 0, life: 1, kind: 0 });
    this.shakeT = 0;
    this.shakeAmp = 0;
    this.shakeDur = 0;
    this.bursts = [];
  }

  get active() {
    return this.floaters.length > 0 || this.banners.length > 0 || this.bursts.length > 0 || this.shakeT > 0 || this._anyParts();
  }

  /**
   * True while something MOVES (needs full-rate frames, QA-16): a floater popping/rising, a banner popping
   * in, ray bursts, particles, screen shake. Held floaters/banners and their fade-outs render fine at the
   * ambient rate.
   */
  get motion() {
    if (this.bursts.length > 0 || this.shakeT > 0 || this._anyParts()) return true;
    for (const f of this.floaters) if (f.age < 0.25) return true; // the pop; the slow rise is fine at 24 fps
    for (const b of this.banners) if (b.age < 0.35) return true;
    return false;
  }
  _anyParts() { for (const p of this.parts) if (p.on) return true; return false; }

  clear() {
    this.floaters.length = 0;
    this.banners.length = 0;
    this.bursts.length = 0;
    for (const p of this.parts) p.on = false;
    this.shakeT = 0;
  }

  /** Floating label (e.g. "RAISE 1,200") that pops, holds and fades. */
  floater(text, style, x, y, opts = {}) {
    // opts.below: for a seat floater, y is the plate's top edge and `below` its bottom edge; the pill sits above
    // the plate (never over the name) or, with no room above, below it
    this.floaters.push({ text, style, x, y, below: opts.below, age: 0, life: opts.life || 1.6, rise: opts.rise != null ? opts.rise : 10, seat: opts.seat, scale: opts.scale || 1, R: opts.R || null });
    if (opts.seat != null) {
      // one live floater per seat: drop older ones
      for (let i = this.floaters.length - 2; i >= 0; i--) if (this.floaters[i].seat === opts.seat) this.floaters.splice(i, 1);
    }
  }

  /**
   * A seat is about to lean in deep (a shove, a splash, raking a pot): every OTHER seat's floater whose rect (the
   * placement's swept rect, R) touches that seat's lean lane fades out within ~0.2 s, before the head gets there
   * (change 0016: a head never goes under anything; floaters are transient and keep off only their own lane).
   */
  dismissFloatersIn(rects, seat) {
    if (!rects || !rects.length) return;
    for (const f of this.floaters) {
      if (f.seat === seat || !f.R) continue;
      if (rects.some((q) => q.x0 < f.R.x1 && f.R.x0 < q.x1 && q.y0 < f.R.y1 && f.R.y0 < q.y1)) {
        // jump to the fade-out phase (the last 25 % of the life) and keep it short
        const life = Math.min(f.life, f.age + 0.2);
        if (life < f.life) { f.life = life; f.fadeFrom = f.fadeFrom == null ? f.age : f.fadeFrom; }
      }
    }
  }

  banner(title, sub, life = 2.4) {
    this.banners.length = 0;
    this.banners.push({ title, sub, age: 0, life });
  }

  /** Radial burst of rays (all-in moment). */
  burst(x, y, r, color = 'rgba(255,90,70,', life = 0.7) {
    this.bursts.push({ x, y, r, color, age: 0, life });
  }

  shake(amp, dur = 0.35) { this.shakeAmp = amp; this.shakeDur = dur; this.shakeT = dur; }

  confetti(x, y, n, spread, power) {
    let k = 0;
    for (const p of this.parts) {
      if (p.on) continue;
      if (k++ >= n) break;
      const a = -Math.PI / 2 + (Math.random() - 0.5) * spread;
      const v = power * (0.55 + Math.random() * 0.6);
      p.on = true; p.kind = 0;
      p.x = x + (Math.random() - 0.5) * 6; p.y = y;
      p.vx = Math.cos(a) * v; p.vy = Math.sin(a) * v;
      p.r = Math.random() * 6; p.vr = (Math.random() - 0.5) * 14;
      p.s = 2.5 + Math.random() * 3.5;
      p.c = CONFETTI[(Math.random() * CONFETTI.length) | 0];
      p.age = 0; p.life = 1.3 + Math.random() * 0.8;
    }
  }

  sparks(x, y, n, power, color = '#ffcf6a') {
    let k = 0;
    for (const p of this.parts) {
      if (p.on) continue;
      if (k++ >= n) break;
      const a = Math.random() * Math.PI * 2;
      const v = power * (0.4 + Math.random() * 0.8);
      p.on = true; p.kind = 1;
      p.x = x; p.y = y; p.vx = Math.cos(a) * v; p.vy = Math.sin(a) * v - power * 0.2;
      p.r = 0; p.vr = 0; p.s = 1.5 + Math.random() * 2;
      p.c = color; p.age = 0; p.life = 0.45 + Math.random() * 0.35;
    }
  }

  update(dt) {
    for (let i = this.floaters.length - 1; i >= 0; i--) {
      const f = this.floaters[i];
      f.age += dt;
      if (f.age >= f.life) this.floaters.splice(i, 1);
    }
    for (let i = this.banners.length - 1; i >= 0; i--) {
      const b = this.banners[i];
      b.age += dt;
      if (b.age >= b.life || (b.fadeAt != null && b.age - b.fadeAt >= 0.25)) this.banners.splice(i, 1);
    }
    for (let i = this.bursts.length - 1; i >= 0; i--) {
      const b = this.bursts[i];
      b.age += dt;
      if (b.age >= b.life) this.bursts.splice(i, 1);
    }
    for (const p of this.parts) {
      if (!p.on) continue;
      p.age += dt;
      if (p.age >= p.life) { p.on = false; continue; }
      p.vy += (p.kind === 0 ? 520 : 300) * dt;
      p.vx *= 1 - (p.kind === 0 ? 1.6 : 2.5) * dt;
      p.x += p.vx * dt; p.y += p.vy * dt; p.r += p.vr * dt;
    }
    if (this.shakeT > 0) this.shakeT = Math.max(0, this.shakeT - dt);
  }

  shakeOffset(out) {
    if (this.shakeT <= 0) { out.x = 0; out.y = 0; return out; }
    const k = this.shakeT / this.shakeDur;
    const a = this.shakeAmp * k * k;
    out.x = (Math.random() - 0.5) * 2 * a;
    out.y = (Math.random() - 0.5) * 2 * a;
    return out;
  }

  /** Rays behind things (drawn under the overlays). */
  drawBursts(ctx) {
    for (const b of this.bursts) {
      const p = b.age / b.life;
      const a = (1 - p) * 0.8;
      const r = b.r * (0.5 + p * 1.1);
      ctx.save();
      ctx.translate(b.x, b.y);
      ctx.rotate(p * 0.6);
      const g = ctx.createRadialGradient(0, 0, 0, 0, 0, r);
      g.addColorStop(0, b.color + (a * 0.9).toFixed(3) + ')');
      g.addColorStop(1, b.color + '0)');
      ctx.fillStyle = g;
      ctx.beginPath();
      for (let k = 0; k < 12; k++) {
        const a0 = (k / 12) * Math.PI * 2, a1 = a0 + Math.PI / 24;
        ctx.moveTo(0, 0);
        ctx.lineTo(Math.cos(a0) * r, Math.sin(a0) * r);
        ctx.lineTo(Math.cos(a1) * r, Math.sin(a1) * r);
        ctx.closePath();
      }
      ctx.fill();
      ctx.restore();
    }
  }

  drawParticles(ctx) {
    for (const p of this.parts) {
      if (!p.on) continue;
      const a = Math.min(1, (p.life - p.age) / 0.35);
      ctx.globalAlpha = a;
      ctx.fillStyle = p.c;
      if (p.kind === 0) {
        ctx.save();
        ctx.translate(p.x, p.y);
        ctx.rotate(p.r);
        ctx.scale(1, Math.abs(Math.cos(p.r * 1.7)) + 0.15);
        ctx.fillRect(-p.s / 2, -p.s * 0.3, p.s, p.s * 0.6);
        ctx.restore();
      } else {
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.s, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    ctx.globalAlpha = 1;
  }

  /**
   * Floaters (QA-09): a seat floater sits just ABOVE its plate (it used to be centred on the plate's top edge,
   * covering the name), flips below the plate when there is no room above, and every floater is clamped inside
   * the canvas with a few pixels of padding ("RAISE TO 920" at x = 0, "Dae-ho out · 88th" cut at the edge).
   */
  drawFloaters(ctx, pills, L = null) {
    const pad = 3;
    for (const f of this.floaters) {
      const p = f.age / f.life;
      const pop = f.age < 0.18 ? 0.6 + 0.4 * easeOutBack(f.age / 0.18) : 1;
      let a = f.age < 0.1 ? f.age / 0.1 : p > 0.75 ? (1 - p) / 0.25 : 1;
      // dismissed (a deep lean is coming through): a straight 0.2 s fade from where it was
      if (f.fadeFrom != null) a = Math.min(a, Math.max(0, (f.life - f.age) / Math.max(0.01, f.life - f.fadeFrom)));
      const rise = f.rise * Math.min(1, p * 1.5);
      const s0 = pills.get(f.text, f.style), k = f.scale || 1;
      const s = { w: s0.w * k, h: s0.h * k };
      let x = f.x, y;
      if (f.below != null) {
        y = f.y - s.h / 2 - 1 - rise;
        if (y - s.h / 2 < pad) y = f.below + s.h / 2 + 1 + rise * 0.5;
      } else y = f.y - rise;
      if (L) {
        x = Math.min(Math.max(x, s.w / 2 + pad), L.W - s.w / 2 - pad);
        y = Math.min(Math.max(y, s.h / 2 + pad), L.H - s.h / 2 - pad);
      }
      pills.draw(ctx, f.text, f.style, x, y, pop * k, a);
    }
  }

  /**
   * Banners (level-up, break, bubble, ITM, final table) in the layout's banner band (L.banner, change 0014 /
   * F-06): over the board, narrowed / moved until it covers no head, no occupied plate and not the hero's cards;
   * the text shrinks to fit the band. dismissBanners() fades them out (the hero's turn).
   */
  drawBanners(ctx, pills, styles, L) {
    for (const b of this.banners) {
      const p = b.age / b.life;
      const inP = Math.min(1, b.age / 0.3);
      let a = p > 0.8 ? (1 - p) / 0.2 : inP;
      if (b.fadeAt != null) a *= Math.max(0, 1 - (b.age - b.fadeAt) / 0.25);
      if (a <= 0) continue;
      const band = L.banner;
      const y = band ? band.y : L.cy - L.bh * 0.15;
      const w = band ? band.w : Math.min(L.feltRx * 1.7, L.W * 0.86);
      const h = L.font.big * (b.sub ? 2.5 : 1.7);
      const tw = Math.max(pills.get(b.title, styles.bannerT).w, b.sub ? pills.get(b.sub, styles.bannerS).w : 0);
      const fit = Math.min(1, (w * 0.94) / Math.max(1, tw));
      ctx.globalAlpha = a * 0.92;
      const g = ctx.createLinearGradient(L.cx - w / 2, 0, L.cx + w / 2, 0);
      g.addColorStop(0, 'rgba(10,12,16,0)');
      g.addColorStop(0.18, 'rgba(10,12,16,0.88)');
      g.addColorStop(0.82, 'rgba(10,12,16,0.88)');
      g.addColorStop(1, 'rgba(10,12,16,0)');
      ctx.fillStyle = g;
      ctx.fillRect(L.cx - w / 2, y - h / 2, w, h);
      ctx.fillStyle = `rgba(255,214,110,${(0.8 * a).toFixed(3)})`;
      ctx.fillRect(L.cx - w * 0.32, y - h / 2, w * 0.64, 1.5);
      ctx.fillRect(L.cx - w * 0.32, y + h / 2 - 1.5, w * 0.64, 1.5);
      ctx.globalAlpha = 1;
      const sc = (0.85 + 0.15 * easeOutBack(inP)) * fit;
      pills.draw(ctx, b.title, styles.bannerT, L.cx, y - (b.sub ? L.font.big * 0.42 * fit : 0), sc, a);
      if (b.sub) pills.draw(ctx, b.sub, styles.bannerS, L.cx, y + L.font.big * 0.62 * fit, fit, a);
    }
  }

  /** Fade every banner out within 0.25 s (the hero must act: nothing may sit over the table, F-06). */
  dismissBanners() {
    for (const b of this.banners) if (b.fadeAt == null) b.fadeAt = b.age;
  }
}

function easeOutBack(t) { const s = 1.70158; const u = t - 1; return u * u * ((s + 1) * u + s) + 1; }

/** Pulsing turn glow under a seat plus a countdown ring. frac = remaining fraction (or null). */
export function drawTurnRing(ctx, x, y, r, frac, t) {
  const pulse = 0.5 + 0.5 * Math.sin(t * 5);
  const g = ctx.createRadialGradient(x, y, r * 0.4, x, y, r * 1.9);
  g.addColorStop(0, 'rgba(255,220,90,0)');
  g.addColorStop(.4, 'rgba(255,220,90,0)');
  g.addColorStop(.58, `rgba(255,220,90,${(0.28 + 0.16 * pulse).toFixed(3)})`);
  g.addColorStop(1, 'rgba(255,220,90,0)');
  ctx.fillStyle = g;
  ctx.beginPath();
  ctx.arc(x, y, r * 1.9, 0, Math.PI * 2);
  ctx.fill();
  ctx.lineCap = 'round';
  ctx.lineWidth = Math.max(2.5, r * 0.2);
  ctx.strokeStyle = 'rgba(0,0,0,0.5)';
  ctx.beginPath();
  ctx.arc(x, y, r * 1.28, 0, Math.PI * 2);
  ctx.stroke();
  if (frac != null) {
    const f = Math.max(0, Math.min(1, frac));
    const hue = Math.round(f * 120);
    ctx.strokeStyle = `hsl(${hue} 90% 55%)`;
    ctx.beginPath();
    ctx.arc(x, y, r * 1.28, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * f);
    ctx.stroke();
  } else {
    ctx.strokeStyle = `rgba(255,220,90,${(0.6 + 0.4 * pulse).toFixed(3)})`;
    ctx.beginPath();
    ctx.arc(x, y, r * 1.28, 0, Math.PI * 2);
    ctx.stroke();
  }
}

/**
 * Acting player's plate, under the plate (QA-20: "obvious who is acting" on a phone): a pulsing gold halo a few
 * pixels around the plate.
 */
export function drawTurnPlate(ctx, P, frac, t) {
  const pulse = 0.5 + 0.5 * Math.sin(t * 6);
  const g = 3 + 3 * pulse;
  rr(ctx, P.x - P.w / 2 - g, P.y - P.h / 2 - g, P.w + 2 * g, P.h + 2 * g, P.h * 0.32 + g);
  ctx.fillStyle = `rgba(255,205,70,${(0.28 + 0.32 * pulse).toFixed(3)})`;
  ctx.fill();
}

/**
 * Acting player's plate, over the plate: a crisp gold border and a bar under the plate. With a deadline the bar
 * shows the time left (green -> red); without one it is a "thinking" bar whose bright segment sweeps across.
 */
export function drawThinkingBar(ctx, P, frac, t, maxY = Infinity) {
  const pulse = 0.5 + 0.5 * Math.sin(t * 6);
  rr(ctx, P.x - P.w / 2 - 0.5, P.y - P.h / 2 - 0.5, P.w + 1, P.h + 1, P.h * 0.32);
  ctx.lineWidth = 2.5;
  ctx.strokeStyle = `rgba(255,215,90,${(0.75 + 0.25 * pulse).toFixed(3)})`;
  ctx.stroke();
  const bw = P.w * 0.84, bh = Math.max(3, P.h * 0.12);
  const x0 = P.x - bw / 2;
  let y0 = P.y + P.h / 2 + 2;
  if (y0 + bh > maxY) y0 = P.y - P.h / 2 - bh - 2; // no room under the plate (the hero's, at the bottom): above
  rr(ctx, x0, y0, bw, bh, bh / 2);
  ctx.fillStyle = 'rgba(0,0,0,0.6)';
  ctx.fill();
  if (frac != null) {
    const f = Math.max(0, Math.min(1, frac));
    rr(ctx, x0, y0, Math.max(bh, bw * f), bh, bh / 2);
    ctx.fillStyle = `hsl(${Math.round(f * 120)} 85% 52%)`;
    ctx.fill();
  } else {
    const seg = bw * 0.32;
    const k = 0.5 - 0.5 * Math.cos(t * 2.6); // smooth back-and-forth sweep
    rr(ctx, x0 + (bw - seg) * k, y0, seg, bh, bh / 2);
    ctx.fillStyle = '#ffd75a';
    ctx.fill();
  }
}

/**
 * Speech bubble. With `tip` the bubble is centred at (x, y) and its tail points at tip {x, y} (the renderer
 * places it off the name plates and inside the canvas); without it (legacy) the tail points at (x, y) and the
 * bubble sits above.
 */
export function drawBubble(ctx, pills, style, text, x, y, alpha, tip = null) {
  const s = pills.get(text, style);
  ctx.globalAlpha = alpha;
  let bx, by, tx, ty;
  if (tip) { bx = x - s.w / 2; by = y - s.h / 2; tx = tip.x; ty = tip.y; } else { bx = x - s.w / 2; by = y - s.h - 6; tx = x; ty = y; }
  // tail from the bubble edge nearest the tip
  const cx = clamp01(tx, bx + 8, bx + s.w - 8), cy = clamp01(ty, by + 6, by + s.h - 6);
  const dx = tx - cx, dy = ty - cy, d = Math.hypot(dx, dy) || 1;
  const px = (-dy / d) * 5, py = (dx / d) * 5;
  ctx.fillStyle = '#ffffff';
  ctx.beginPath();
  ctx.moveTo(cx + px, cy + py);
  ctx.lineTo(cx - px, cy - py);
  ctx.lineTo(tx, ty);
  ctx.closePath();
  ctx.fill();
  ctx.drawImage(s.canvas, bx, by, s.w, s.h);
  ctx.globalAlpha = 1;
}

function clamp01(v, lo, hi) { return v < lo ? lo : v > hi ? hi : v; }
