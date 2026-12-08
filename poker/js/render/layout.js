// Table layout: pure geometry, no DOM. Everything is in CSS pixels of the canvas.
//
// Coordinate system
//   - Origin top-left, y down (canvas convention). W x H = canvas client size.
//   - One unit `u` is derived from the canvas size and every element is sized in units of `u`
//     (chip radius 0.36u, board card width <= 2.2u, figure body unit b = 1.06u x perspective ...).
//       portrait  (H > 1.05 W): u = min(W / 21.5, H / 27)
//       landscape / desktop:     u = min(W / 36,   H / 18.5)      clamped to 8..42
//   - The table is an ellipse centred at (cx, cy) with OUTER rail radii (rx, ry). The felt is the inner
//     ellipse (rx - railW, ry - railW). Margins around it (in u) leave room for the figures and plates:
//     top 3.85u, bottom 2.95u, sides 3.25u (portrait) / 3.7u (landscape). Portrait ovals are at most
//     1.95x taller than wide, landscape ovals at most 2.9x wider than tall.
//   - Positions around the table use a perimeter fraction t in [0,1): t = 0 is bottom-centre and t grows
//     CLOCKWISE on screen (bottom -> left -> top -> right). t is converted to the ellipse angle with an
//     arc-length table, so seats are evenly spaced in screen distance on both tall and wide ovals.
//   - The dealer stands at t = 0.5 (top-centre). The hero (or seat 0 for a spectator) is at t = 0.
//
// Seat mapping: rel = (seat - heroSeat + n) % n. rel 1..kL go up the left side, rel n-1..n-kR go up the
// right side, leaving a gap at the top for the dealer.

import { clamp } from './tween.js';

const TAU = Math.PI * 2;
const CARD_H = 1.4; // card height / width

/** Arc-length lookup for an ellipse, starting at bottom-centre and going clockwise on screen. */
export function arcTable(rx, ry, N = 360) {
  const th = new Float64Array(N + 1);
  const s = new Float64Array(N + 1);
  let acc = 0, px = 0, py = 0;
  for (let i = 0; i <= N; i++) {
    const a = Math.PI / 2 + (i / N) * TAU;
    const x = rx * Math.cos(a), y = ry * Math.sin(a);
    if (i > 0) acc += Math.hypot(x - px, y - py);
    th[i] = a; s[i] = acc; px = x; py = y;
  }
  return { th, s, total: acc };
}

/** Ellipse angle (canvas convention, y down) for perimeter fraction t. */
export function thetaAt(tab, t) {
  t = ((t % 1) + 1) % 1;
  const target = t * tab.total;
  let lo = 0, hi = tab.s.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (tab.s[mid] < target) lo = mid; else hi = mid;
  }
  const span = tab.s[hi] - tab.s[lo] || 1;
  return tab.th[lo] + (tab.th[hi] - tab.th[lo]) * ((target - tab.s[lo]) / span);
}

/**
 * Perimeter fractions for rel seats 0..n-1. rel 0 (hero) is at 0, the dealer gap is centred at 0.5.
 * Each side is spaced independently so the dealer gap stays centred for even n as well.
 * DEALER_HALF_GAP is the half-width of the dealer gap measured in seat spacings.
 */
const DEALER_HALF_GAP = 0.82;
export function seatFractions(n) {
  const out = new Array(n).fill(0);
  if (n <= 1) return out;
  if (n === 2) { out[1] = 0.385; return out; } // heads-up: opponent upper-left, clear of the dealer
  const kL = Math.ceil((n - 1) / 2);
  const kR = n - 1 - kL;
  const sL = 0.5 / (kL + DEALER_HALF_GAP);
  const sR = kR > 0 ? 0.5 / (kR + DEALER_HALF_GAP) : 0;
  for (let j = 1; j <= kL; j++) out[j] = j * sL;
  for (let j = 1; j <= kR; j++) out[n - j] = 1 - j * sR;
  return out;
}

/** Map a seat index to its position index around the table (0 = bottom centre). */
export function relSeat(seat, heroSeat, n) {
  const h = heroSeat == null || heroSeat < 0 || heroSeat >= n ? 0 : heroSeat;
  return (((seat - h) % n) + n) % n;
}

function pushOutOfRect(p, dir, r) {
  // Move point p along unit vector dir until it leaves rect r ({x0,y0,x1,y1}). No-op if outside.
  if (p.x < r.x0 || p.x > r.x1 || p.y < r.y0 || p.y > r.y1) return;
  let best = Infinity;
  if (dir.x > 1e-3) best = Math.min(best, (r.x1 - p.x) / dir.x);
  if (dir.x < -1e-3) best = Math.min(best, (r.x0 - p.x) / dir.x);
  if (dir.y > 1e-3) best = Math.min(best, (r.y1 - p.y) / dir.y);
  if (dir.y < -1e-3) best = Math.min(best, (r.y0 - p.y) / dir.y);
  if (!Number.isFinite(best)) return;
  p.x += dir.x * (best + 0.5);
  p.y += dir.y * (best + 0.5);
}

/**
 * Compute the full table layout.
 * @param {number} W canvas CSS width
 * @param {number} H canvas CSS height
 * @param {number} seatCount 2..10
 * @param {number|null} heroSeat hero seat index, or null for a spectator (seat 0 at the bottom)
 */
export function computeLayout(W, H, seatCount, heroSeat) {
  W = Math.max(160, W || 0);
  H = Math.max(140, H || 0);
  const n = clamp(seatCount | 0 || 9, 2, 10);
  const hero = heroSeat == null || heroSeat < 0 || heroSeat >= n ? null : heroSeat;
  const portrait = H > W * 1.05;

  let u = portrait ? Math.min(W / 21.5, H / 27) : Math.min(W / 36, H / 18.5);
  u = clamp(u, 8, 42);

  const mTop = 3.85 * u;     // dealer + top players' heads and name plates
  const mBot = 3.2 * u;      // bottom players (seen from behind) + name plates
  const mSide = (portrait ? 3.25 : 3.7) * u;
  let rx = W / 2 - mSide;
  let ry = (H - mTop - mBot) / 2;
  if (portrait) ry = Math.min(ry, rx * 1.95);
  else rx = Math.min(rx, ry * 2.9);
  rx = Math.max(rx, 4 * u);
  ry = Math.max(ry, 3 * u);
  const cx = W / 2;
  const cy = mTop + (H - mTop - mBot) / 2;
  const railW = 0.86 * u;
  const feltRx = rx - railW, feltRy = ry - railW;

  // Element sizes
  const chipR = 0.36 * u;
  const bw = Math.min(2.2 * u, (2 * feltRx * (portrait ? 0.76 : 0.8)) / 5.5, (2 * feltRy * 0.5) / 1.4);
  const bh = bw * 1.4;
  const smallW = 0.98 * u;                              // opponents' face-down cards
  const revealW = clamp(bw * 0.8, 1.45 * u, 1.75 * u);  // opponents' cards once tabled
  const heroW = 2.45 * u;                               // hero's hole cards
  const fig = 1.06;                                     // figure body unit relative to u

  const L = {
    W, H, u, portrait, n, hero, cx, cy, rx, ry, railW, feltRx, feltRy,
    chipR, chipRy: chipR * 0.55, chipTh: chipR * 0.34,
    bw, bh, smallW, revealW, heroW, fig,
    font: {
      name: Math.max(10, Math.round(0.62 * u)),
      stack: Math.max(10, Math.round(0.68 * u)),
      label: Math.max(10, Math.round(0.66 * u)),
      small: Math.max(9, Math.round(0.56 * u)),
      big: Math.max(16, Math.round(1.45 * u)),
    },
    seats: [],
    board: [],
  };

  // ---- centre: board, pot, dealer, deck, burn, muck -------------------------------------------
  const topFelt = cy - feltRy;
  const gap = bw * 0.16;
  const boardW = 5 * bw + 4 * gap;
  // Short landscape tables: the pots go beside the board instead of under it.
  const potSide = !portrait && feltRy < bh * 1.75 + 2.4 * u;
  const boardY = portrait ? cy - 0.6 * u : potSide ? cy + 0.2 * u : cy - 0.25 * u;
  for (let i = 0; i < 5; i++) L.board.push({ x: cx - boardW / 2 + bw / 2 + i * (bw + gap), y: boardY });
  L.boardRect = { x0: cx - boardW / 2 - 0.35 * u, x1: cx + boardW / 2 + 0.35 * u, y0: boardY - bh / 2 - 0.3 * u, y1: boardY + bh / 2 + 0.3 * u };
  L.potSide = potSide;
  if (potSide) {
    L.pot = { x: cx + boardW / 2 + 2.25 * u, y: boardY - 0.1 * u };
    L.potAlt = { x: cx - boardW / 2 - 2.25 * u, y: boardY - 0.1 * u };
    L.potRect = { x0: L.potAlt.x - 2.4 * u, x1: L.pot.x + 2.4 * u, y0: L.pot.y - 1.6 * u, y1: L.pot.y + 1.2 * u };
  } else {
    const potY = boardY + bh / 2 + (portrait ? 1.75 : 1.25) * u;
    L.pot = { x: cx, y: potY };
    L.potRect = { x0: cx - 4.6 * u, x1: cx + 4.6 * u, y0: potY - 1.5 * u, y1: potY + 1.0 * u };
  }
  L.potSpacing = 3.6 * u;

  L.dealer = { x: cx, y: cy - ry + 0.3 * u, scale: 1, view: 'front', facing: 0 };
  L.deck = { x: cx - 1.1 * u, y: topFelt + 0.95 * u };
  L.burn = { x: cx + 1.3 * u, y: topFelt + 0.95 * u };
  L.muck = { x: cx + 0.1 * u, y: topFelt + 2.45 * u };
  L.dealerRest = [{ x: cx - 1.05 * u, y: topFelt + 0.6 * u }, { x: cx + 1.05 * u, y: topFelt + 0.6 * u }];

  // ---- seats -----------------------------------------------------------------------------------
  const tab = arcTable(rx, ry);
  const fr = seatFractions(n);
  const pw = 4.1 * u, ph = 1.32 * u;
  for (let seat = 0; seat < n; seat++) {
    const rel = relSeat(seat, hero, n);
    const t = fr[rel];
    const th = thetaAt(tab, t);
    const ox = Math.cos(th), oy = Math.sin(th);
    const outer = { x: cx + rx * ox, y: cy + ry * oy };
    const felt = { x: cx + feltRx * ox, y: cy + feltRy * oy };
    // outward normal of the ellipse
    let nx = ox / rx, ny = oy / ry;
    const nl = Math.hypot(nx, ny) || 1;
    nx /= nl; ny /= nl;
    const tx = -ny, ty = nx; // clockwise tangent (at the bottom it points left)
    const view = ny < -0.5 ? 'front' : ny > 0.55 ? 'back' : 'side';
    const facing = view === 'side' ? (nx < 0 ? 1 : -1) : 0;
    const scale = 1 + 0.1 * ny; // mild perspective: far seats a little smaller
    const b = u * fig * scale;  // body unit for this seat
    const isHero = hero != null && seat === hero;

    // anchor = hip. Front: hidden behind the rail (chest up visible). Side: on a stool beside the rail.
    // Back: in front of the rail, seen from behind, head just below the rail line so the arms visibly
    // reach over the rail onto the felt (torso drawn foreshortened, 1.1b).
    let anchor;
    if (view === 'front') anchor = { x: outer.x - nx * 0.95 * u, y: outer.y - ny * 0.95 * u };
    else if (view === 'side') anchor = { x: outer.x + nx * 1.25 * u * scale, y: outer.y + 0.6 * u };
    else {
      const d = 0.08 * u + (1.1 + 0.2 + 1.1) * b;
      anchor = { x: outer.x + nx * d, y: outer.y + ny * d };
    }

    const inX = -nx, inY = -ny;
    const at = (d, s) => ({ x: felt.x + inX * d + tx * s, y: felt.y + inY * d + ty * s });
    let stack = at(1.2 * u, -0.95 * u);
    let cards = at(1.2 * u, 1.15 * u);
    let bet = at(2.95 * u, 0.05 * u);
    let button = at(2.15 * u, -2.35 * u); // pile side: clear of the hole cards, tabled or not
    const cardRot = view === 'side' ? (facing > 0 ? -0.16 : 0.16) : 0;

    if (isHero) {
      stack = { x: felt.x - 2.75 * u, y: felt.y - 1.0 * u };
      cards = { x: felt.x + 2.6 * u, y: felt.y - 1.6 * u };
      bet = { x: felt.x, y: felt.y - (portrait ? 4.2 : 3.3) * u };
      button = { x: felt.x - 4.7 * u, y: felt.y - 2.3 * u };
    }

    // Keep bets and buttons clear of the board and pot.
    const outN = { x: nx, y: ny };
    for (const p of [bet, button]) {
      pushOutOfRect(p, outN, L.boardRect);
      pushOutOfRect(p, outN, L.potRect);
    }

    // Rest positions for the two hands (on the felt edge either side of the pile + cards).
    const restA = at(0.55 * u, -1.3 * u);
    const restB = at(0.55 * u, 1.4 * u);
    let rest;
    // back views (we see their backs): arms reach over the rail, hands on the felt near pile and cards
    // (forearms on the padded rail, hands together just over the felt edge: reads as "leaning on the
    // table" from behind rather than "hands up")
    if (isHero) rest = [{ x: felt.x - 0.4 * u, y: felt.y - 0.3 * u }, { x: felt.x + 0.5 * u, y: felt.y - 0.4 * u }];
    else if (view === 'back') {
      const a = at(0.3 * u, -0.35 * u), c = at(0.3 * u, 0.45 * u);
      rest = a.x < c.x ? [a, c] : [c, a];
    } else if (view === 'side') rest = restA.y < restB.y ? [restA, restB] : [restB, restA];
    else rest = restA.x < restB.x ? [restA, restB] : [restB, restA];

    // Tabled (revealed) cards: a little further onto the felt, and never over the board.
    const revealAt = { x: cards.x - nx * 0.25 * u, y: cards.y - ny * 0.25 * u };
    if (!isHero) {
      const rr = L.boardRect, ex = revealW * 0.95, ey = revealW * 0.85;
      pushOutOfRect(revealAt, outN, { x0: rr.x0 - ex, x1: rr.x1 + ex, y0: rr.y0 - ey, y1: rr.y1 + ey });
    }

    // Name plate: above the head for players behind the table, under the hips otherwise
    // (for back views it is the chair back, covering the lower torso).
    let plate;
    if (view === 'front') plate = { x: anchor.x, y: anchor.y - (1.55 + 0.2 + 1.1) * b - 0.22 * u - ph / 2 };
    else if (view === 'side') plate = { x: anchor.x - nx * 0.3 * u, y: anchor.y + 0.95 * u };
    else plate = { x: anchor.x, y: anchor.y - 0.3 * b };
    plate.x = clamp(plate.x, pw / 2 + 2, W - pw / 2 - 2);
    plate.y = clamp(plate.y, ph / 2 + 2, H - ph / 2 - 2);
    plate.w = pw; plate.h = ph;

    L.seats.push({
      seat, rel, t, theta: th, view, facing, scale, b, behind: view !== 'back', hero: isHero,
      nx, ny, tx, ty, outer, felt, anchor, stack, cards, revealAt, cardRot, bet, button, rest, plate,
      // floating action labels pop on the top edge of the name plate
      label: { x: plate.x, y: plate.y - ph / 2 - 0.1 * u },
    });
  }
  // The hero's big cards are a keep-out zone for the neighbours' cards (tabled or not).
  if (hero != null) {
    const H = L.seats[hero];
    const hw = heroW * 1.45, hh = heroW * CARD_H * 0.75;
    for (const S of L.seats) {
      if (S.hero) continue;
      for (const p of [S.revealAt, S.cards]) {
        const ex = (p === S.revealAt ? revealW : smallW) * 0.85, ey = (p === S.revealAt ? revealW : smallW) * 0.8;
        const r = { x0: H.cards.x - hw - ex, x1: H.cards.x + hw + ex, y0: H.cards.y - hh - ey, y1: H.cards.y + hh + ey };
        const dx = p.x - H.cards.x, dy = p.y - H.cards.y, dl = Math.hypot(dx, dy) || 1;
        pushOutOfRect(p, { x: dx / dl, y: dy / dl }, r);
      }
    }
  }
  // Draw order for bodies: far (top) first.
  L.depthOrder = L.seats.slice().sort((a, b) => a.anchor.y - b.anchor.y).map((s) => s.seat);
  return L;
}

/**
 * Positions for k pot piles. Normally a row centred on the pot spot (spacing >= minSpacing so the
 * amount labels never overlap, wrapping to more rows when the felt is too narrow). On short landscape
 * tables (L.potSide) the pots sit either side of the board.
 */
export function potSpots(L, k, minSpacing = 0) {
  const out = [];
  if (k <= 0) return out;
  const sp = Math.max(L.potSpacing, minSpacing);
  if (L.potSide) {
    const rowH = 2.5 * L.u;
    for (let i = 0; i < k; i++) {
      const base = i % 2 === 0 ? L.pot : L.potAlt;
      const row = Math.floor(i / 2);
      out.push({ x: base.x, y: base.y + row * rowH - (k > 2 ? rowH * 0.5 : 0) });
    }
    return out;
  }
  // portrait felts are narrow: at most two pots per row, extra rows go downward (away from the board)
  const maxW = L.feltRx * (L.portrait ? 1.2 : 1.55);
  const perRow = Math.max(1, Math.min(k, Math.floor(maxW / sp) + 1, L.portrait ? 2 : 4));
  for (let i = 0; i < k; i++) {
    const r = Math.floor(i / perRow);
    const inRow = Math.min(perRow, k - r * perRow);
    const c = i - r * perRow;
    out.push({ x: L.pot.x + (c - (inRow - 1) / 2) * sp, y: L.pot.y + r * (L.portrait ? 2.15 : 2.4) * L.u });
  }
  return out;
}

/** Slot positions for a seat's two hole cards (centre + rotation), small (opponent) or hero size. */
export function cardSlots(L, s, revealed) {
  const S = L.seats[s];
  if (!S) return null;
  if (S.hero) {
    const w = L.heroW;
    return [
      { x: S.cards.x - w * 0.36, y: S.cards.y + w * 0.04, rot: -0.12, w },
      { x: S.cards.x + w * 0.36, y: S.cards.y - w * 0.02, rot: 0.1, w },
    ];
  }
  const w = revealed ? L.revealW : L.smallW;
  const spread = revealed ? w * 0.54 : w * 0.3;
  const c = Math.cos(S.cardRot), sn = Math.sin(S.cardRot);
  const at = revealed ? S.revealAt : S.cards;
  return [
    { x: at.x - c * spread, y: at.y - sn * spread, rot: S.cardRot - (revealed ? 0.05 : 0.12), w },
    { x: at.x + c * spread, y: at.y + sn * spread, rot: S.cardRot + (revealed ? 0.05 : 0.12), w },
  ];
}
