// Procedural stick-figure players.
//
// Skeleton (all lengths in body units b = layout.u * seat.scale):
//   hip -> (torso 1.55b) -> shoulder centre -> neck -> head (r 0.5b)
//   two arms: shoulder -> elbow -> hand, upper arm 1.4b, forearm 1.35b, solved with 2-bone IK toward hand
//   targets; elbows bend outward (front/back views) or downward (profile).
//   seated legs + stool in profile; walking legs when standing/walking.
// Views (from the seat layout): 'front' (behind the table, we see the face), 'back' (in front of the
// table, we see the back of the head), 'side' (profile, facing the table).
//
// Animation channels (tweened by the renderer):
//   lean 0..1 (toward the table), hand[i] = {x, y, w, lift} (target + blend from the rest pose),
//   look -1..1, lookDown 0..1, slump 0..1, cheer 0..1, hop 0..1, stand 0..1, walk {x, y, dir, phase},
//   alpha, dim (folded).
// Idle life (cheap, time based): breathing, blinks, look-arounds, glancing at the cards, finger drums.

import { clamp, lerp } from './tween.js';
import { leanVector, hopLift, LEAN_KNEE } from './layout.js';

export function hashStr(s) {
  s = String(s == null ? '' : s);
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

const SKINS = ['#f6dfc4', '#eccaa6', '#ddb08a', '#c28f66', '#9b6a46', '#f3d2b5', '#e5bb94'];
const HAIRS = ['#2a1d14', '#4a3020', '#6b4428', '#1c1c1f', '#8a6a3a', '#3b2a22'];
const HATS = ['cap', 'beanie', 'headband', 'hair', 'cap', 'hair', 'beanie', 'cap'];

/** Distinct accent colour per player id (golden-angle hue spacing on the hash). */
export function accentFor(id) {
  const h = hashStr(id);
  const hue = Math.round(((h % 360) * 137.508) % 360);
  return {
    hue,
    main: `hsl(${hue} 72% 52%)`,
    dark: `hsl(${hue} 64% 32%)`,
    light: `hsl(${hue} 85% 72%)`,
  };
}

const INK = 'rgba(18,14,12,0.92)';

function v2() { return { x: 0, y: 0 }; }

/**
 * Two-bone IK. Writes elbow + hand into out. Of the two possible elbows, picks the one maximising
 * (ex - sx) * side + (ey - sy) * vPref: side -1/+1 = elbow out to the left/right, vPref > 0 prefers
 * lower elbows, < 0 higher ones.
 */
function solveArm(sx, sy, tx, ty, l1, l2, side, vPref, out) {
  let dx = tx - sx, dy = ty - sy;
  let d = Math.hypot(dx, dy);
  if (d < 1e-6) { dx = 0; dy = 1; d = 1e-6; }
  const ux = dx / d, uy = dy / d;
  const dc = clamp(d, Math.abs(l1 - l2) + 0.01, (l1 + l2) * 0.999);
  const a = (l1 * l1 - l2 * l2 + dc * dc) / (2 * dc);
  const h = Math.sqrt(Math.max(0, l1 * l1 - a * a));
  const bx = sx + ux * a, by = sy + uy * a;
  const px = -uy, py = ux;
  const e1x = bx + px * h, e1y = by + py * h;
  const e2x = bx - px * h, e2y = by - py * h;
  const pick1 = (e1x - sx) * side + (e1y - sy) * vPref >= (e2x - sx) * side + (e2y - sy) * vPref;
  out.ex = pick1 ? e1x : e2x;
  out.ey = pick1 ? e1y : e2y;
  out.hx = sx + ux * dc;
  out.hy = sy + uy * dc;
}

export class Stickman {
  constructor(info = {}) {
    this.id = null;
    this.setInfo(info);
    this.lean = 0;
    this.hand = [{ x: 0, y: 0, w: 0, lift: 0 }, { x: 0, y: 0, w: 0, lift: 0 }];
    this.look = 0;
    this.lookDown = 0;
    this.slump = 0;
    this.cheer = 0;
    this.hop = 0;
    this.stand = 0;
    this.walk = null;
    this.alpha = 1;
    this.dim = 0;
    this.shock = 0; // wide eyes (all-in moments)
    this.awardPose = false; // raking a pot in: deep leans follow the seat's award lane (layout.placeLeans)
    this.leanIn = 0; // the inward share of the lean actually posed (the rail clip follows it)
    // idle state
    this._t = 0;
    this._blink = 0;
    this._nextBlink = 1 + (this.seed % 300) / 100;
    this._lookT = 0;
    this._lookTarget = 0;
    this._nextLook = 2 + (this.seed % 500) / 100;
    this._glance = 0;
    this._nextGlance = 5 + (this.seed % 700) / 100;
    this._drum = 0;
    this._nextDrum = 6 + (this.seed % 900) / 100;
    this.hasCards = false;
    // skeleton (preallocated, written by pose())
    this.sk = {
      b: 10, view: 'front', facing: 0, headR: 5,
      hip: v2(), sh: v2(), head: v2(), sA: v2(), sB: v2(),
      arms: [{ ex: 0, ey: 0, hx: 0, hy: 0 }, { ex: 0, ey: 0, hx: 0, hy: 0 }],
      knee: [v2(), v2()], foot: [v2(), v2()],
    };
  }

  setInfo(info) {
    const id = info.id != null ? String(info.id) : info.name || 'p';
    if (id !== this.id) {
      this.id = id;
      this.seed = hashStr(id);
      this.accent = accentFor(id);
      this.skin = SKINS[(this.seed >>> 3) % SKINS.length];
      this.hair = HAIRS[(this.seed >>> 7) % HAIRS.length];
      this.hat = HATS[(this.seed >>> 11) % HATS.length];
    }
    this.name = info.name || '';
    this.profile = info.profile || null;
    this.kind = info.kind || 'bot';
    this.shades = this.profile === 'maniac';
  }

  /** Advance idle timers. dt in seconds. idle=false freezes idle life. */
  update(dt, idle) {
    if (!idle) { this._blink = 0; return; }
    this._t += dt;
    const r = (k) => ((Math.sin(this.seed * 0.001 + this._t * k) + 1) / 2);
    // blink
    if (this._blink > 0) this._blink = Math.max(0, this._blink - dt);
    this._nextBlink -= dt;
    if (this._nextBlink <= 0) { this._blink = 0.13; this._nextBlink = 2.2 + r(1.3) * 4; }
    // look around
    this._nextLook -= dt;
    if (this._nextLook <= 0) {
      const x = r(2.7);
      this._lookTarget = x < 0.4 ? 0 : (x - 0.7) * 2.2;
      this._nextLook = 2.5 + r(0.9) * 5;
    }
    this._lookT += (this._lookTarget - this._lookT) * Math.min(1, dt * 4);
    // glance at the cards
    this._nextGlance -= dt;
    if (this._nextGlance <= 0) {
      if (this.hasCards) this._glance = 1.1;
      this._nextGlance = 6 + r(1.7) * 8;
    }
    if (this._glance > 0) this._glance = Math.max(0, this._glance - dt);
    // finger drum / chip fiddle
    this._nextDrum -= dt;
    if (this._nextDrum <= 0) { this._drum = 1.2; this._nextDrum = 7 + r(0.6) * 9; }
    if (this._drum > 0) this._drum = Math.max(0, this._drum - dt);
  }

  /**
   * Compute the skeleton for this frame.
   * @param S seat layout entry (anchor, view, facing, scale, nx, ny, rest[2])
   * @param u layout unit
   * @param t seconds (for breathing)
   */
  pose(S, u, t) {
    const sk = this.sk;
    const b = S.b || u * 1.06 * S.scale;
    sk.b = b;
    let view = S.view, facing = S.facing;
    let hx = S.anchor.x, hy = S.anchor.y;
    let inX = -S.nx, inY = -S.ny;
    const w = this.walk;
    if (w) {
      hx = w.x; hy = w.y; view = 'side'; facing = w.dir; inX = w.dir; inY = 0;
    }
    sk.view = view;
    sk.facing = facing;
    const headR = 0.55 * b;
    sk.headR = headR;
    const breath = Math.sin(t * 1.7 + (this.seed % 100)) * 0.02;
    // the winner's hop follows the seat's hop scale (change 0016: S.hopK, a seat whose plate sits right above
    // its head bobs down instead of hopping into the plate)
    hy -= this.stand * 0.95 * b + (w ? this.hop * 0.45 * b : hopLift(S, this.hop, b));
    if (w) hy -= Math.abs(Math.sin(w.phase)) * 0.09 * b;
    sk.hip.x = hx; sk.hip.y = hy;
    // A player behind the table who slumps (folded, lost a showdown) only droops a little: sinking the
    // whole torso hid their heads behind the rail (owner item A, "some players don't have heads").
    const slump = view === 'front' && !w ? this.slump * 0.35 : this.slump;
    // seen from behind and above, a seated torso is foreshortened; standing/walking restores it
    const torsoK = S.view === 'back' ? lerp(1.1, 1.55, w ? 1 : this.stand) : 1.55;
    const torso = torsoK * b * (1 + breath) * (1 - 0.12 * slump);
    // the lean (change 0016, layout.leanVector): straight in up to the knee, then along the seat's lean lane
    // (S.leanDir) and only as deep as is clear (S.leanMax): the head is never under the player's own cards
    let Vx, Vy;
    // a winner raking the pot leans along the seat's award lane (tabled cards may be out then), else the betting one
    const lane = this.awardPose && S.award ? S.award : S;
    if (w) {
      const Lw = (0.08 + this.lean * 0.95 - slump * 0.05) * b;
      Vx = inX * Lw; Vy = inY * Lw; this.leanIn = this.lean;
    } else {
      const V = leanVector(S, this.lean, slump, b, lane);
      Vx = V.x; Vy = V.y; this.leanIn = V.inward;
    }
    sk.sh.x = hx + Vx;
    sk.sh.y = hy - torso + Vy * (view === 'front' ? 0.75 : 0.6) + slump * 0.22 * b;
    const lookX = this.look + this._lookT;
    const down = Math.max(this.lookDown, this._glance > 0 ? Math.sin(Math.min(1, this._glance) * Math.PI) : 0);
    sk.head.x = sk.sh.x + Vx * 0.22 + lookX * 0.1 * b + (view === 'side' ? facing * 0.06 * b : 0);
    sk.head.y = sk.sh.y - 0.2 * b - headR + slump * 0.28 * b + down * 0.1 * b + (Vy > 0 ? Vy * 0.15 : 0);
    // a shortened deep lean leaves the arms the reach the lean would have given (elastic arms: they still meet
    // the chips they push or rake)
    const lost = !w && this.lean > LEAN_KNEE && lane.leanMax != null && lane.leanMax < 1 ? ((this.lean - LEAN_KNEE) * (1 - lane.leanMax)) / (1 - LEAN_KNEE) : 0;
    if (view === 'side') {
      sk.sA.x = sk.sh.x - facing * 0.1 * b; sk.sA.y = sk.sh.y + 0.12 * b;
      sk.sB.x = sk.sh.x + facing * 0.12 * b; sk.sB.y = sk.sh.y + 0.16 * b;
    } else {
      sk.sA.x = sk.sh.x - 0.47 * b; sk.sA.y = sk.sh.y + 0.14 * b;
      sk.sB.x = sk.sh.x + 0.47 * b; sk.sB.y = sk.sh.y + 0.14 * b;
    }
    // hands. Arms are "elastic": the bone lengths follow the reach distance with 14% slack, which
    // stands in for foreshortening (an arm reaching across the felt is long on screen, a resting arm
    // that points toward the viewer is short) and keeps every pose relaxed instead of over-bent.
    let l1 = 1.3 * b, l2 = 1.25 * b;
    for (let i = 0; i < 2; i++) {
      const s = i === 0 ? sk.sA : sk.sB;
      const H = this.hand[i];
      let tx, ty;
      if (w) {
        const sw = Math.sin(w.phase + (i ? Math.PI : 0));
        tx = s.x + facing * sw * 0.55 * b;
        ty = s.y + 1.75 * b;
      } else {
        const R = S.rest[i];
        let rx = R.x, ry = R.y;
        // idle micro-motion
        rx += Math.sin(t * 0.9 + i * 2 + (this.seed % 37)) * 0.06 * b;
        ry += Math.sin(t * 1.3 + i * 1.3 + (this.seed % 53)) * 0.05 * b;
        if (this._drum > 0 && i === (this.seed & 1)) ry -= Math.abs(Math.sin(this._drum * 14)) * 0.18 * b;
        tx = lerp(rx, H.x, H.w);
        ty = lerp(ry, H.y, H.w) - H.lift * b;
      }
      if (this.cheer > 0) {
        const side = view === 'side' ? (i === 0 ? -0.3 : 0.5) * facing : i === 0 ? -1 : 1;
        const wave = Math.sin(t * 9 + i * 1.7) * 0.18 * b;
        tx = lerp(tx, sk.sh.x + side * 0.95 * b + wave, this.cheer);
        ty = lerp(ty, sk.sh.y - 1.85 * b + Math.abs(wave), this.cheer);
      }
      const reach = Math.hypot(tx - s.x, ty - s.y);
      // seen from behind, resting arms bend more (elbows out on the rail, hands together in front)
      const slack = view === 'back' && !w ? 1.32 : 1.14;
      const total = clamp(reach * slack, 1.45 * b, ((this.maxReach || 3.2) + lost * 1.2) * b);
      l1 = total * 0.5; l2 = total * 0.5;
      if (view === 'side' || w) solveArm(s.x, s.y, tx, ty, l1, l2, 0, 1, sk.arms[i]);
      else solveArm(s.x, s.y, tx, ty, l1, l2, i === 0 ? -1 : 1, view === 'back' ? 0.15 : 0.25, sk.arms[i]);
      // Back views at rest (QA-15): the elbow lies on the rail out to the side, so the forearm runs along the
      // rail to the hand (arms resting on the table, not raised). Blends out as the hand is used.
      if (S.restElbow && view === 'back' && !w) {
        const r = (1 - H.w) * (1 - this.cheer);
        if (r > 0) {
          const E = S.restElbow[i], A = sk.arms[i];
          A.ex = lerp(A.ex, E.x, r); A.ey = lerp(A.ey, E.y, r);
        }
      }
    }
    // legs (profile only: seated on a stool, or standing / walking)
    if (view === 'side') {
      const st = w ? 1 : this.stand;
      for (let i = 0; i < 2; i++) {
        const k = sk.knee[i], f = sk.foot[i];
        const side = i === 0 ? -0.08 : 0.08;
        // seated: thigh forward, shin down
        const skx = hx + facing * 0.85 * b, sky = hy + 0.08 * b + side * b;
        const sfx = hx + facing * 0.95 * b, sfy = hy + 1.0 * b;
        // standing / walking
        let ph = w ? Math.sin(w.phase + (i ? Math.PI : 0)) : 0;
        const fx = hx + facing * ph * 0.5 * b, fy = hy + 1.75 * b - (w ? Math.max(0, Math.cos(w.phase + (i ? Math.PI : 0))) * 0.15 * b : 0);
        const kx = (hx + fx) / 2 + facing * 0.14 * b, ky = hy + 0.88 * b;
        k.x = lerp(skx, kx, st); k.y = lerp(sky, ky, st);
        f.x = lerp(sfx, fx, st); f.y = lerp(sfy, fy, st);
      }
    }
    return sk;
  }

  // ------------------------------------------------------------------------------------------
  // drawing
  // ------------------------------------------------------------------------------------------

  /** Torso, legs, head, face and hat. Arms are drawn separately (they go over the felt). */
  drawBody(ctx, opts = {}) {
    const sk = this.sk, b = sk.b;
    const a = this.alpha * (1 - 0.45 * this.dim);
    if (a <= 0.01) return;
    ctx.globalAlpha = a;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    if (sk.view === 'side') this._drawLegs(ctx, opts);
    this._drawShirt(ctx);
    this._drawHead(ctx);
    ctx.globalAlpha = 1;
  }

  _drawLegs(ctx, opts) {
    const sk = this.sk, b = sk.b, hip = sk.hip;
    const seated = !this.walk && this.stand < 0.5;
    if (seated && !opts.noStool) {
      // stool
      ctx.strokeStyle = 'rgba(70,45,28,0.95)';
      ctx.lineWidth = 0.22 * b;
      ctx.beginPath();
      ctx.moveTo(hip.x - 0.45 * b, hip.y + 0.22 * b);
      ctx.lineTo(hip.x + 0.45 * b, hip.y + 0.22 * b);
      ctx.moveTo(hip.x, hip.y + 0.22 * b);
      ctx.lineTo(hip.x, hip.y + 1.25 * b);
      ctx.moveTo(hip.x - 0.4 * b, hip.y + 1.3 * b);
      ctx.lineTo(hip.x + 0.4 * b, hip.y + 1.3 * b);
      ctx.stroke();
    }
    for (let i = 0; i < 2; i++) {
      const k = sk.knee[i], f = sk.foot[i];
      ctx.strokeStyle = INK;
      ctx.lineWidth = 0.34 * b;
      ctx.beginPath(); ctx.moveTo(hip.x, hip.y); ctx.lineTo(k.x, k.y); ctx.lineTo(f.x, f.y); ctx.stroke();
      ctx.strokeStyle = i === 0 ? '#3d4250' : '#4a5060'; // trousers
      ctx.lineWidth = 0.22 * b;
      ctx.beginPath(); ctx.moveTo(hip.x, hip.y); ctx.lineTo(k.x, k.y); ctx.lineTo(f.x, f.y); ctx.stroke();
      // shoe
      ctx.fillStyle = '#1b1b1b';
      ctx.beginPath();
      ctx.ellipse(f.x + sk.facing * 0.12 * b, f.y + 0.02 * b, 0.22 * b, 0.11 * b, 0, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  _shirtColors() { return { fill: this.accent.main, edge: this.accent.dark }; }

  _drawShirt(ctx) {
    const sk = this.sk, b = sk.b;
    const { fill, edge } = this._shirtColors();
    ctx.fillStyle = fill;
    ctx.strokeStyle = edge;
    ctx.lineWidth = 0.1 * b;
    ctx.beginPath();
    if (sk.view === 'side') {
      const f = sk.facing;
      ctx.moveTo(sk.sh.x - f * 0.28 * b, sk.sh.y + 0.05 * b);
      ctx.quadraticCurveTo(sk.sh.x, sk.sh.y - 0.12 * b, sk.sh.x + f * 0.3 * b, sk.sh.y + 0.08 * b);
      ctx.lineTo(sk.hip.x + f * 0.28 * b, sk.hip.y);
      ctx.quadraticCurveTo(sk.hip.x, sk.hip.y + 0.12 * b, sk.hip.x - f * 0.3 * b, sk.hip.y - 0.02 * b);
    } else {
      ctx.moveTo(sk.sA.x - 0.06 * b, sk.sA.y + 0.02 * b);
      ctx.quadraticCurveTo(sk.sh.x, sk.sh.y - 0.16 * b, sk.sB.x + 0.06 * b, sk.sB.y + 0.02 * b);
      ctx.lineTo(sk.hip.x + 0.36 * b, sk.hip.y);
      ctx.quadraticCurveTo(sk.hip.x, sk.hip.y + 0.12 * b, sk.hip.x - 0.36 * b, sk.hip.y);
    }
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    this._drawShirtDetail(ctx);
    // neck (one stroke; the head outline caps it)
    ctx.strokeStyle = this.skin;
    ctx.lineWidth = 0.18 * b;
    ctx.beginPath();
    ctx.moveTo(sk.sh.x, sk.sh.y);
    ctx.lineTo(sk.head.x, sk.head.y + sk.headR * 0.8);
    ctx.stroke();
  }

  _drawShirtDetail(ctx) {
    // collar / scarf stripe in the light accent
    const sk = this.sk, b = sk.b;
    if (sk.view === 'back') return;
    ctx.strokeStyle = this.accent.light;
    ctx.lineWidth = 0.12 * b;
    ctx.beginPath();
    if (sk.view === 'side') {
      ctx.moveTo(sk.sh.x - sk.facing * 0.15 * b, sk.sh.y + 0.08 * b);
      ctx.lineTo(sk.sh.x + sk.facing * 0.2 * b, sk.sh.y + 0.12 * b);
    } else {
      ctx.moveTo(sk.sh.x - 0.24 * b, sk.sh.y + 0.02 * b);
      ctx.lineTo(sk.sh.x, sk.sh.y + 0.22 * b);
      ctx.lineTo(sk.sh.x + 0.24 * b, sk.sh.y + 0.02 * b);
    }
    ctx.stroke();
  }

  _drawHead(ctx) {
    const sk = this.sk, b = sk.b, h = sk.head, r = sk.headR;
    // head
    ctx.fillStyle = this.skin;
    ctx.strokeStyle = INK;
    ctx.lineWidth = 0.09 * b;
    ctx.beginPath();
    ctx.arc(h.x, h.y, r, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    this._drawHair(ctx);
    if (sk.view !== 'back') this._drawFace(ctx);
    else {
      // ears
      ctx.fillStyle = this.skin;
      ctx.beginPath();
      ctx.arc(h.x - r * 0.98, h.y + r * 0.05, r * 0.2, 0, Math.PI * 2);
      ctx.arc(h.x + r * 0.98, h.y + r * 0.05, r * 0.2, 0, Math.PI * 2);
      ctx.fill();
    }
    this._drawHat(ctx);
  }

  _drawHair(ctx) {
    if (this.hat !== 'hair' && this.hat !== 'headband') return;
    const sk = this.sk, h = sk.head, r = sk.headR;
    ctx.fillStyle = this.hair;
    ctx.beginPath();
    if (sk.view === 'back') {
      ctx.arc(h.x, h.y, r * 0.98, Math.PI * 0.92, Math.PI * 2.08);
      ctx.quadraticCurveTo(h.x, h.y + r * 0.55, h.x - r * 0.98, h.y + r * 0.12);
    } else if (sk.view === 'side') {
      const f = sk.facing;
      ctx.arc(h.x, h.y, r * 1.02, f > 0 ? Math.PI * 0.95 : Math.PI * 1.55, f > 0 ? Math.PI * 1.45 + 0.6 : Math.PI * 2.05);
      ctx.lineTo(h.x - f * r * 0.2, h.y - r * 0.2);
    } else {
      ctx.arc(h.x, h.y, r * 1.02, Math.PI * 1.02, Math.PI * 1.98);
      ctx.quadraticCurveTo(h.x + r * 0.3, h.y - r * 0.45, h.x - r * 0.2, h.y - r * 0.6);
      ctx.quadraticCurveTo(h.x - r * 0.6, h.y - r * 0.45, h.x - r * 1.0, h.y - r * 0.1);
    }
    ctx.closePath();
    ctx.fill();
  }

  _drawFace(ctx) {
    const sk = this.sk, b = sk.b, h = sk.head, r = sk.headR;
    const lookX = (this.look + this._lookT) * r * 0.16;
    const down = this.lookDown * r * 0.12;
    const blink = this._blink > 0;
    const eyeR = r * (0.12 + this.shock * 0.06);
    ctx.fillStyle = INK;
    ctx.strokeStyle = INK;
    ctx.lineWidth = Math.max(0.8, 0.07 * b);
    const eyes = sk.view === 'side' ? [h.x + sk.facing * r * 0.42] : [h.x - r * 0.36 + lookX, h.x + r * 0.36 + lookX];
    const ey = h.y - r * 0.02 + down;
    if (this.shades) {
      ctx.fillStyle = '#111';
      for (const ex of eyes) {
        ctx.beginPath();
        ctx.ellipse(ex, ey, r * 0.3, r * 0.2, 0, 0, Math.PI * 2);
        ctx.fill();
      }
      if (eyes.length === 2) {
        ctx.beginPath(); ctx.moveTo(eyes[0] + r * 0.25, ey - r * 0.05); ctx.lineTo(eyes[1] - r * 0.25, ey - r * 0.05); ctx.stroke();
      }
      ctx.fillStyle = 'rgba(255,255,255,0.6)';
      for (const ex of eyes) { ctx.beginPath(); ctx.arc(ex - r * 0.1, ey - r * 0.07, r * 0.05, 0, Math.PI * 2); ctx.fill(); }
    } else {
      ctx.beginPath();
      for (const ex of eyes) {
        if (blink) { ctx.moveTo(ex - eyeR, ey); ctx.lineTo(ex + eyeR, ey); }
        else { ctx.moveTo(ex + eyeR, ey); ctx.arc(ex, ey, eyeR, 0, Math.PI * 2); }
      }
      if (blink) ctx.stroke(); else ctx.fill();
    }
    // mouth
    const mx = sk.view === 'side' ? h.x + sk.facing * r * 0.45 : h.x + lookX * 0.6;
    const my = h.y + r * 0.42 + down * 0.5;
    ctx.beginPath();
    if (this.cheer > 0.3 || this.shock > 0.5) {
      ctx.fillStyle = '#5a1a1a';
      ctx.ellipse(mx, my, r * 0.2, r * 0.16 * (0.6 + this.cheer * 0.5), 0, 0, Math.PI * 2);
      ctx.fill();
    } else if (this.slump > 0.3) {
      ctx.arc(mx, my + r * 0.16, r * 0.2, Math.PI * 1.2, Math.PI * 1.8);
      ctx.stroke();
    } else {
      ctx.arc(mx, my - r * 0.12, r * 0.2, Math.PI * 0.2, Math.PI * 0.8);
      ctx.stroke();
    }
  }

  _drawHat(ctx) {
    const sk = this.sk, b = sk.b, h = sk.head, r = sk.headR;
    const A = this.accent;
    if (this.hat === 'cap') {
      ctx.fillStyle = A.dark;
      ctx.beginPath();
      ctx.arc(h.x, h.y - r * 0.08, r * 1.04, Math.PI, Math.PI * 2);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = A.main;
      ctx.beginPath();
      ctx.arc(h.x, h.y - r * 0.12, r * 0.96, Math.PI * 1.04, Math.PI * 1.96);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = A.dark;
      if (sk.view === 'front') {
        ctx.beginPath();
        ctx.ellipse(h.x, h.y - r * 0.1, r * 1.15, r * 0.22, 0, 0, Math.PI);
        ctx.fill();
      } else if (sk.view === 'side') {
        const f = sk.facing;
        ctx.beginPath();
        ctx.ellipse(h.x + f * r * 0.95, h.y - r * 0.12, r * 0.72, r * 0.15, 0, 0, Math.PI * 2);
        ctx.fill();
      } else {
        ctx.fillRect(h.x - r * 0.25, h.y - r * 0.14, r * 0.5, r * 0.12);
      }
      ctx.fillStyle = A.light;
      ctx.beginPath(); ctx.arc(h.x, h.y - r * 1.1, r * 0.12, 0, Math.PI * 2); ctx.fill();
    } else if (this.hat === 'beanie') {
      ctx.fillStyle = A.main;
      ctx.beginPath();
      ctx.arc(h.x, h.y - r * 0.05, r * 1.06, Math.PI * 1.0, Math.PI * 2);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = A.dark;
      ctx.fillRect(h.x - r * 1.08, h.y - r * 0.28, r * 2.16, r * 0.32);
      ctx.fillStyle = A.light;
      ctx.beginPath(); ctx.arc(h.x, h.y - r * 1.15, r * 0.26, 0, Math.PI * 2); ctx.fill();
    } else if (this.hat === 'headband') {
      ctx.strokeStyle = A.main;
      ctx.lineWidth = r * 0.3;
      ctx.lineCap = 'butt';
      ctx.beginPath();
      ctx.arc(h.x, h.y + r * 0.1, r * 0.98, Math.PI * 1.12, Math.PI * 1.88);
      ctx.stroke();
      ctx.lineCap = 'round';
    }
  }

  /** Arms + hands. Drawn after the felt objects so hands rest on chips and cards. */
  drawArms(ctx) {
    const sk = this.sk, b = sk.b;
    const a = this.alpha * (1 - 0.45 * this.dim);
    if (a <= 0.01) return;
    ctx.globalAlpha = a;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    // Both arms share each path so a figure costs 6 draw calls: shadow, outline, skin, sleeves, hands
    // fill + outline (perf: the figures dominate frame time on phones).
    const A0 = sk.arms[0], A1 = sk.arms[1], s0 = sk.sA, s1 = sk.sB;
    const ox = 0.1 * b, oy = 0.16 * b;
    ctx.beginPath();
    ctx.moveTo(s0.x + ox, s0.y + oy); ctx.lineTo(A0.ex + ox, A0.ey + oy); ctx.lineTo(A0.hx + ox, A0.hy + oy);
    ctx.moveTo(s1.x + ox, s1.y + oy); ctx.lineTo(A1.ex + ox, A1.ey + oy); ctx.lineTo(A1.hx + ox, A1.hy + oy);
    ctx.strokeStyle = 'rgba(0,0,0,0.22)';
    ctx.lineWidth = 0.3 * b;
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(s0.x, s0.y); ctx.lineTo(A0.ex, A0.ey); ctx.lineTo(A0.hx, A0.hy);
    ctx.moveTo(s1.x, s1.y); ctx.lineTo(A1.ex, A1.ey); ctx.lineTo(A1.hx, A1.hy);
    ctx.strokeStyle = INK;
    ctx.lineWidth = 0.32 * b;
    ctx.stroke();
    ctx.strokeStyle = this.skin;
    ctx.lineWidth = 0.18 * b;
    ctx.stroke();
    // short sleeves
    ctx.beginPath();
    ctx.moveTo(s0.x, s0.y); ctx.lineTo(lerp(s0.x, A0.ex, 0.42), lerp(s0.y, A0.ey, 0.42));
    ctx.moveTo(s1.x, s1.y); ctx.lineTo(lerp(s1.x, A1.ex, 0.42), lerp(s1.y, A1.ey, 0.42));
    ctx.strokeStyle = this._shirtColors().fill;
    ctx.lineWidth = 0.34 * b;
    ctx.stroke();
    // hands
    const hr = 0.2 * b;
    ctx.beginPath();
    ctx.moveTo(A0.hx + hr, A0.hy); ctx.arc(A0.hx, A0.hy, hr, 0, Math.PI * 2);
    ctx.moveTo(A1.hx + hr, A1.hy); ctx.arc(A1.hx, A1.hy, hr, 0, Math.PI * 2);
    ctx.fillStyle = this.skin;
    ctx.fill();
    ctx.strokeStyle = INK;
    ctx.lineWidth = 0.08 * b;
    ctx.stroke();
    ctx.globalAlpha = 1;
  }

  /** Hand position (after pose()). */
  handPos(i) { const a = this.sk.arms[i]; return { x: a.hx, y: a.hy }; }
}

