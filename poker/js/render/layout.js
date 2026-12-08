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
 * @param {{ scale?: number, occupied?: number[] }} [opts]
 *   scale    occupancy scale (occupancyScale(count of occupied seats)): seat elements (figures, plates,
 *            cards, chips, labels) grow up to 1.6x while the table, the seats' positions and the board stay;
 *   occupied seats that are taken (default: all). The scale is fitted PER SEAT so an occupied seat's plate
 *            never leaves the canvas or overlaps another occupied seat's plate (S.k = the seat's own scale).
 */
export function computeLayout(W, H, seatCount, heroSeat, opts = {}) {
  W = Math.max(160, W || 0);
  H = Math.max(140, H || 0);
  const n = clamp(seatCount | 0 || 9, 2, 10);
  const hero = heroSeat == null || heroSeat < 0 || heroSeat >= n ? null : heroSeat;
  const portrait = H > W * 1.05;
  const sc = clamp(Number(opts.scale) || 1, 1, 1.6);
  const occupied = Array.isArray(opts.occupied) ? new Set(opts.occupied) : null;
  const isOcc = (s) => !occupied || occupied.has(s);

  let u = portrait ? Math.min(W / 21.5, H / 27) : Math.min(W / 36, H / 18.5);
  u = clamp(u, 8, 42);

  // dealer + top players' heads and name plates (4.3u: the front-view figures sit up above the rail, owner A)
  const mTop = 4.3 * u;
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

  // Element sizes. Chips and labels follow the occupancy scale (fewer players -> bigger everything).
  const chipR = 0.36 * u * sc;
  const bw = Math.min(2.2 * u, (2 * feltRx * (portrait ? 0.76 : 0.8)) / 5.5, (2 * feltRy * 0.5) / 1.4);
  const bh = bw * 1.4;
  const smallW = 0.98 * u;                              // opponents' face-down cards (x the seat's scale)
  const revealW = clamp(bw * 0.8, 1.45 * u, 1.75 * u);  // opponents' cards once tabled (x the seat's scale)
  const heroW = 2.45 * u;                               // hero's hole cards
  const fig = 1.06;                                     // figure body unit relative to u

  const L = {
    W, H, u, portrait, n, hero, cx, cy, rx, ry, railW, feltRx, feltRy, scale: sc,
    chipR, chipRy: chipR * 0.55, chipTh: chipR * 0.34,
    bw, bh, smallW, revealW, heroW, fig,
    font: {
      name: Math.max(10, Math.round(0.62 * u * sc)),
      stack: Math.max(10, Math.round(0.68 * u * sc)),
      label: Math.max(10, Math.round(0.66 * u * sc)),
      small: Math.max(9, Math.round(0.56 * u * sc)),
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

  // The dealer's props (deck, burn pile, muck): nothing of the seats is placed there (the portrait button
  // used to hide under the muck).
  L.propsRect = { x0: L.deck.x - 1.0 * u, x1: L.burn.x + 1.0 * u, y0: topFelt - 0.3 * u, y1: L.muck.y + 0.9 * u };

  // ---- seats -----------------------------------------------------------------------------------
  const tab = arcTable(rx, ry);
  const fr = seatFractions(n);
  const frames = [];
  for (let seat = 0; seat < n; seat++) {
    const rel = relSeat(seat, hero, n);
    const t = fr[rel];
    const th = thetaAt(tab, t);
    const ox = Math.cos(th), oy = Math.sin(th);
    // outward normal of the ellipse
    let nx = ox / rx, ny = oy / ry;
    const nl = Math.hypot(nx, ny) || 1;
    nx /= nl; ny /= nl;
    const view = ny < -0.5 ? 'front' : ny > 0.55 ? 'back' : 'side';
    frames.push({
      seat, rel, t, th, nx, ny, tx: -ny, ty: nx, view, facing: view === 'side' ? (nx < 0 ? 1 : -1) : 0,
      outer: { x: cx + rx * ox, y: cy + ry * oy }, felt: { x: cx + feltRx * ox, y: cy + feltRy * oy },
      persp: 1 + 0.1 * ny, // mild perspective: far seats a little smaller
      isHero: hero != null && seat === hero,
    });
  }

  /** Geometry of one seat at seat scale k (1 = the normal size). */
  const geom = (F, k) => {
    const { seat, nx, ny, tx, ty, view, facing, outer, felt, persp, isHero } = F;
    const uk = u * k;
    const b = u * fig * persp * k; // body unit for this seat
    const pw = 4.1 * uk, ph = 1.32 * uk;
    // anchor = hip.
    //   Front (behind the table): the hip just inside the rail, so the chest, head and arms are clearly above the
    //   rail line (owner item A: heads were clipped by the rail, and slumped folders sank behind it).
    //   Side: on a stool beside the rail.
    //   Back (in front of the table, seen from behind): sitting up at the rail, head about level with the
    //   rail line, forearms resting on the rail (QA-15).
    let anchor;
    if (view === 'front') anchor = { x: outer.x - nx * 0.45 * u, y: outer.y - ny * 0.45 * u };
    else if (view === 'side') anchor = { x: outer.x + nx * 1.25 * u * persp * k, y: outer.y + 0.6 * uk };
    else {
      // shoulders about level with the rail's outer edge, the head above the rail: a seated player's head is
      // higher than the table edge, and the folded forearms lie on the rail at shoulder height
      const d = 0.08 * u + 1.05 * b;
      anchor = { x: outer.x + nx * d, y: outer.y + ny * d };
    }
    const inX = -nx, inY = -ny;
    const at = (d, s) => ({ x: felt.x + inX * d + tx * s, y: felt.y + inY * d + ty * s });
    let stack = at(1.2 * uk, -0.95 * uk);
    let cards = at(1.2 * uk, 1.15 * uk);
    let bet = at(2.95 * uk, 0.05 * uk);
    let button = at(2.15 * u, -2.35 * uk); // pile side: clear of the hole cards, tabled or not
    const cardRot = view === 'side' ? (facing > 0 ? -0.16 : 0.16) : 0;
    const hk = 1 + (k - 1) * 0.5; // the hero's cards are big already: they grow half as much
    if (isHero) {
      stack = { x: felt.x - 2.75 * uk, y: felt.y - 1.0 * uk };
      cards = { x: felt.x + 2.6 * u * hk, y: felt.y - 2.0 * u * hk };
      bet = { x: felt.x, y: felt.y - (portrait ? 4.2 : 3.3) * uk };
      button = { x: felt.x - 4.7 * uk, y: felt.y - 2.3 * uk };
    }
    // Keep bets and buttons clear of the board and pot, the button also of the dealer's props.
    const outN = { x: nx, y: ny };
    for (const p of [bet, button]) {
      pushOutOfRect(p, outN, L.boardRect);
      pushOutOfRect(p, outN, L.potRect);
    }
    // the button's own radius (0.5u) clear of the board and of the dealer's props
    const br = 0.55 * u, grow = (r) => ({ x0: r.x0 - br, x1: r.x1 + br, y0: r.y0 - br, y1: r.y1 + br });
    pushOutOfRect(button, outN, grow(L.boardRect));
    pushOutOfRect(button, { x: Math.sign(button.x - cx) || 1, y: 0 }, grow(L.propsRect));
    // the top seats' piles and cards (bigger when short-handed) stay clear of the deck / burn / muck
    const pr = 1.3 * chipR * k;
    pushOutOfRect(stack, { x: Math.sign(stack.x - cx) || 1, y: 0 }, { x0: L.propsRect.x0 - pr, x1: L.propsRect.x1 + pr, y0: L.propsRect.y0 - pr, y1: L.propsRect.y1 + pr });
    pushOutOfRect(cards, { x: Math.sign(cards.x - cx) || 1, y: 0 }, { x0: L.propsRect.x0 - 0.6 * u * k, x1: L.propsRect.x1 + 0.6 * u * k, y0: L.propsRect.y0, y1: L.propsRect.y1 + 0.6 * u * k });

    // Rest positions for the two hands.
    //   Back views (QA-15): forearms on the padded rail, elbows out, hands near the rail line either side of the
    //   head (not raised above it: the old pose read as "hands up").
    //   Side / front views: on the felt edge either side of the pile and cards.
    let rest, restElbow = null;
    if (view === 'back') {
      // forearms folded on the rail: elbows wide on the rail, hands in front of the chest (hidden behind the
      // head, since back-view arms are drawn before the body); the upper arms angle out and up from the shoulders
      const rail = { x: outer.x - nx * 0.15 * u, y: outer.y - ny * 0.15 * u };
      const off = (d, down) => ({ x: rail.x + tx * d + nx * down, y: rail.y + ty * d + ny * down });
      const a = off(0.32 * b, 0.05 * b), c = off(-0.32 * b, 0.05 * b);
      const ea = off(1.28 * b, 0.16 * b), ec = off(-1.28 * b, 0.16 * b);
      if (a.x < c.x) { rest = [a, c]; restElbow = [ea, ec]; } else { rest = [c, a]; restElbow = [ec, ea]; }
    } else {
      const restA = at(0.55 * uk, -1.3 * uk), restB = at(0.55 * uk, 1.4 * uk);
      if (view === 'side') rest = restA.y < restB.y ? [restA, restB] : [restB, restA];
      else rest = restA.x < restB.x ? [restA, restB] : [restB, restA];
    }

    // Tabled (revealed) cards: a little further onto the felt, and never over the board.
    const sW = smallW * k, rW = revealW * k;
    const revealAt = { x: cards.x - nx * 0.25 * uk, y: cards.y - ny * 0.25 * uk };
    if (!isHero) {
      const rr = L.boardRect, ex = rW * 0.95, ey = rW * 0.85;
      pushOutOfRect(revealAt, outN, { x0: rr.x0 - ex, x1: rr.x1 + ex, y0: rr.y0 - ey, y1: rr.y1 + ey });
    }

    // Name plate: above the head for players behind the table, under the hips otherwise
    // (for back views it is the chair back, covering the lower torso).
    let plate;
    if (view === 'front') plate = { x: anchor.x, y: anchor.y - (1.55 + 0.2 + 1.1) * b - 0.22 * u - ph / 2 };
    else if (view === 'side') plate = { x: anchor.x - nx * 0.3 * uk, y: anchor.y + 0.95 * uk };
    else plate = { x: anchor.x, y: anchor.y + 0.2 * b }; // the chair back: the shoulders and chest stay visible
    // where the head is at rest (approximate; keep-out for everyone's cards)
    const head = view === 'front' ? { x: anchor.x, y: anchor.y - 2.3 * b }
      : view === 'side' ? { x: anchor.x - nx * 0.3 * b, y: anchor.y - 2.35 * b }
        : { x: anchor.x, y: anchor.y - 1.85 * b };
    const px = clamp(plate.x, pw / 2 + 2, W - pw / 2 - 2), py = clamp(plate.y, ph / 2 + 2, H - ph / 2 - 2);
    const clampDist = Math.abs(px - plate.x) + Math.abs(py - plate.y);
    plate = { x: px, y: py, w: pw, h: ph };
    return {
      // behind: the figure sits behind the table (upper half) and is drawn clipped by the rail. Side seats on the
      // lower half sit IN FRONT of the table edge: clipping them by the rail line removed their torso ("players
      // under the table", owner item A).
      seat, rel: F.rel, t: F.t, theta: F.th, view, facing, scale: persp, k, b, behind: view !== 'back' && ny < 0, hero: isHero,
      nx, ny, tx, ty, outer, felt, anchor, head, stack, cards, revealAt, cardRot, bet, button, rest, restElbow, plate, clampDist,
      smallW: sW, revealW: rW, heroW: heroW * hk,
      // floating action labels sit just above the top edge of the name plate (see Effects.drawFloaters)
      label: { x: plate.x, y: plate.y - ph / 2 },
    };
  };

  // Fit the occupancy scale per seat: an occupied seat's plate may not be pushed off the canvas, and two
  // occupied seats' plates may not overlap (owner item C). Seats that do not fit shrink 0.05 at a time.
  const ks = frames.map((F) => (isOcc(F.seat) ? sc : 1));
  let seats = frames.map((F, s) => geom(F, ks[s]));
  for (let it = 0; it < 14 && sc > 1; it++) {
    let changed = false;
    const shrink = (s) => { if (ks[s] > 1) { ks[s] = Math.max(1, ks[s] - 0.05); changed = true; } };
    for (const S of seats) if (isOcc(S.seat) && S.clampDist > 1 && ks[S.seat] > 1) shrink(S.seat);
    for (let i = 0; i < n; i++) {
      for (let j = i + 1; j < n; j++) {
        if (!isOcc(i) || !isOcc(j)) continue;
        if (rectsOverlap(plateRect(seats[i].plate, 3), plateRect(seats[j].plate, 3))) { shrink(i); shrink(j); }
      }
    }
    if (!changed) break;
    seats = frames.map((F, s) => geom(F, ks[s]));
  }
  L.seats = seats;
  // Empty seats keep a small "Empty seat" plate; it is hidden when it would cover an occupied seat's plate or
  // chip pile (those grow with the occupancy scale).
  for (const S of seats) {
    const pr = plateRect(S.plate, 2);
    S.plateHidden = !isOcc(S.seat) && seats.some((O) => O !== S && isOcc(O.seat) && (rectsOverlap(pr, plateRect(O.plate, 2))
      || rectsOverlap(pr, { x0: O.stack.x - 1.4 * u * O.k, x1: O.stack.x + 1.4 * u * O.k, y0: O.stack.y - 1.6 * u * O.k, y1: O.stack.y + 0.6 * u * O.k })));
  }

  // Keep-outs for the cards (owner item B, QA-08):
  //  1. every seat's tabled and face-down cards stay off every name plate and every occupied seat's head
  //     (they slide inward, toward the felt), so cards drawn above the figures never hide a face;
  const plates = seats.filter((S) => !S.plateHidden).map((S) => plateRect(S.plate, 3));
  const heads = seats.filter((S) => isOcc(S.seat)).map((S) => ({ x0: S.head.x - 0.72 * S.b, x1: S.head.x + 0.72 * S.b, y0: S.head.y - 0.72 * S.b, y1: S.head.y + 0.72 * S.b }));
  const blocks = plates.concat(heads);
  for (const S of seats) {
    if (S.hero) continue;
    for (const [p, w, spread] of [[S.revealAt, S.revealW, 0.54], [S.cards, S.smallW, 0.3]]) {
      const hx = w * (spread + 0.55), hy = w * CARD_H * 0.55;
      for (let pass = 0; pass < 3; pass++) {
        for (const r of blocks) pushOutOfRect(p, { x: -S.nx, y: -S.ny }, { x0: r.x0 - hx, x1: r.x1 + hx, y0: r.y0 - hy, y1: r.y1 + hy });
      }
    }
  }
  //  1b. two seats' tabled cards never overlap: overlapping pairs are pushed apart along the line between them
  //      (a few passes), then kept on the felt;
  const tabled = seats.filter((S) => !S.hero && isOcc(S.seat));
  const trect = (S) => {
    const hx = S.revealW * 1.1, hy = S.revealW * CARD_H * 0.55;
    return { x0: S.revealAt.x - hx, x1: S.revealAt.x + hx, y0: S.revealAt.y - hy, y1: S.revealAt.y + hy };
  };
  for (let pass = 0; pass < 6; pass++) {
    let moved = false;
    for (let i = 0; i < tabled.length; i++) {
      for (let j = i + 1; j < tabled.length; j++) {
        const A = tabled[i], B = tabled[j], ra = trect(A), rb = trect(B);
        const ox = Math.min(ra.x1, rb.x1) - Math.max(ra.x0, rb.x0), oy = Math.min(ra.y1, rb.y1) - Math.max(ra.y0, rb.y0);
        if (ox <= 0 || oy <= 0) continue;
        // separate along the axis that needs the smaller move
        if (ox < oy) { const s = A.revealAt.x < B.revealAt.x ? -1 : 1; A.revealAt.x += s * (ox / 2 + 1); B.revealAt.x -= s * (ox / 2 + 1); }
        else { const s = A.revealAt.y < B.revealAt.y ? -1 : 1; A.revealAt.y += s * (oy / 2 + 1); B.revealAt.y -= s * (oy / 2 + 1); }
        moved = true;
      }
    }
    if (!moved) break;
  }
  for (const S of tabled) {
    const hx = S.revealW * 1.1, hy = S.revealW * CARD_H * 0.55;
    S.revealAt.x = clamp(S.revealAt.x, hx + 2, W - hx - 2);
    S.revealAt.y = clamp(S.revealAt.y, hy + 2, H - hy - 2);
    // the board always wins: tabled cards never cover a community card (outward, toward the player)
    const rr = L.boardRect, ex = S.revealW * 0.95, ey = S.revealW * 0.85;
    const boardBlock = { x0: rr.x0 - ex, x1: rr.x1 + ex, y0: rr.y0 - ey, y1: rr.y1 + ey };
    pushOutOfRect(S.revealAt, { x: S.nx, y: S.ny }, boardBlock);
  }
  //  2. the hero's big cards stay off the neighbours' plates and the floater band above them (QA-08: the right
  //     neighbour's name and FOLD tag were under the hero's card): move the cards left/up a little, then
  //     shrink them, whichever clears first;
  if (hero != null) fitHeroCards(L, seats[hero], seats, u);
  //  3. the neighbours' cards stay out of the hero's card zone.
  if (hero != null) {
    const Hs = seats[hero];
    const hw = Hs.heroW * 1.45, hh = Hs.heroW * CARD_H * 0.75;
    for (const S of seats) {
      if (S.hero) continue;
      for (const p of [S.revealAt, S.cards]) {
        const w = p === S.revealAt ? S.revealW : S.smallW;
        const ex = w * 0.85, ey = w * 0.8;
        const r = { x0: Hs.cards.x - hw - ex, x1: Hs.cards.x + hw + ex, y0: Hs.cards.y - hh - ey, y1: Hs.cards.y + hh + ey };
        const dx = p.x - Hs.cards.x, dy = p.y - Hs.cards.y, dl = Math.hypot(dx, dy) || 1;
        pushOutOfRect(p, { x: dx / dl, y: dy / dl }, r);
      }
    }
  }
  //  4. last resort: tabled cards that still sit on a plate (the pushes above can conflict when seats are
  //     scaled up) slide sideways along the rail to the nearest spot clear of plates, the board and the hero's cards
  {
    const br = L.boardRect;
    const Hs = hero != null ? seats[hero] : null;
    const heroZone = Hs ? heroCardsRect(Hs.cards.x, Hs.cards.y, Hs.heroW) : null;
    for (const S of tabled) {
      const hx = S.revealW * 1.05, hy = S.revealW * CARD_H * 0.5;
      const box = (p) => ({ x0: p.x - hx, x1: p.x + hx, y0: p.y - hy, y1: p.y + hy });
      const bad = (p) => plates.some((r) => rectsOverlap(r, box(p))) || heads.some((r) => rectsOverlap(r, box(p)))
        || rectsOverlap(br, box(p)) || (heroZone && rectsOverlap(heroZone, box(p)))
        || p.x < hx || p.x > W - hx || p.y < hy || p.y > H - hy;
      if (!plates.some((r) => rectsOverlap(r, box(S.revealAt)))) continue;
      let found = null;
      const s2 = Math.SQRT1_2;
      const dirs = [[S.tx, S.ty], [-S.tx, -S.ty], [-S.nx, -S.ny],
        [(S.tx - S.nx) * s2, (S.ty - S.ny) * s2], [(-S.tx - S.nx) * s2, (-S.ty - S.ny) * s2]];
      for (let step = 1; step <= 32 && !found; step++) {
        const d = step * 0.25 * u;
        for (const [ax, ay] of dirs) {
          const p = { x: S.revealAt.x + ax * d, y: S.revealAt.y + ay * d };
          if (!bad(p)) { found = p; break; }
        }
      }
      if (found) S.revealAt = found;
    }
  }
  L.heroW = hero != null ? seats[hero].heroW : heroW;
  // Draw order for bodies: far (top) first.
  L.depthOrder = seats.slice().sort((a, b) => a.anchor.y - b.anchor.y).map((s) => s.seat);
  return L;
}

/** Rect {x0,x1,y0,y1} of a centred {x,y,w,h} box, grown by `pad`. */
export function plateRect(P, pad = 0) {
  return { x0: P.x - P.w / 2 - pad, x1: P.x + P.w / 2 + pad, y0: P.y - P.h / 2 - pad, y1: P.y + P.h / 2 + pad };
}

export function rectsOverlap(a, b) {
  return a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1;
}

function overlapArea(a, b) {
  const w = Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0), h = Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0);
  return w > 0 && h > 0 ? w * h : 0;
}

/** Bounding rect of the hero's two cards (see cardSlots) around centre (x, y) at card width w. */
export function heroCardsRect(x, y, w) {
  return { x0: x - w * 0.36 - w * 0.58, x1: x + w * 0.36 + w * 0.58, y0: y - w * CARD_H * 0.55, y1: y + w * CARD_H * 0.55 };
}

/** Keep-out rects the hero's cards must avoid: the other seats' plates plus the floater band above them. */
export function heroCardKeepOuts(seats, u) {
  const out = [];
  for (const S of seats) {
    if (S.hero) {
      // the hero's own head (the cards are drawn above the figures)
      out.push({ x0: S.head.x - 0.65 * S.b, x1: S.head.x + 0.65 * S.b, y0: S.head.y - 0.65 * S.b, y1: S.head.y + 0.65 * S.b });
      continue;
    }
    if (S.plateHidden) continue;
    const r = plateRect(S.plate, 3);
    r.y0 -= 1.0 * u * (S.k || 1); // action floaters ("FOLD", "RAISE TO ...") pop just above the plate
    out.push(r);
  }
  return out;
}

function fitHeroCards(L, Hs, seats, u) {
  const keep = heroCardKeepOuts(seats, u);
  const cost0 = (x, y, w) => keep.reduce((a, r) => a + overlapArea(heroCardsRect(x, y, w), r), 0);
  if (cost0(Hs.cards.x, Hs.cards.y, Hs.heroW) === 0) return;
  let best = null;
  for (const f of [1, 0.95, 0.9, 0.85, 0.8]) {
    for (const dy of [0, -0.25, -0.5, -0.75, -1]) {
      for (const dx of [0, -0.3, 0.3, -0.6, 0.6, -0.9]) {
        const x = Hs.cards.x + dx * u, y = Hs.cards.y + dy * u, w = Hs.heroW * f;
        const c = cost0(x, y, w);
        const pen = Math.abs(dx) + Math.abs(dy) + (1 - f) * 8;
        if (!best || c < best.c - 1e-6 || (Math.abs(c - best.c) < 1e-6 && pen < best.pen)) best = { c, pen, x, y, w };
      }
    }
    if (best && best.c === 0) break;
  }
  Hs.cards = { x: best.x, y: best.y };
  Hs.heroW = best.w;
}

/**
 * Occupancy scale (owner item C): with fewer players everything at the seats grows so the action is easier to
 * see. 1.0 at 8-10 occupied seats rising smoothly (smoothstep) to 1.5 at 3 or fewer:
 * 8 -> 1.0, 7 -> 1.05, 6 -> 1.18, 5 -> 1.32, 4 -> 1.45, 3 -> 1.5, 2 -> 1.5.
 */
export function occupancyScale(occupied) {
  const c = clamp(Math.round(Number(occupied) || 0), 2, 10);
  const t = clamp((8 - c) / 5, 0, 1);
  return 1 + 0.5 * t * t * (3 - 2 * t);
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
    const w = S.heroW || L.heroW;
    return [
      { x: S.cards.x - w * 0.36, y: S.cards.y + w * 0.04, rot: -0.12, w },
      { x: S.cards.x + w * 0.36, y: S.cards.y - w * 0.02, rot: 0.1, w },
    ];
  }
  const w = revealed ? (S.revealW || L.revealW) : (S.smallW || L.smallW);
  const spread = revealed ? w * 0.54 : w * 0.3;
  const c = Math.cos(S.cardRot), sn = Math.sin(S.cardRot);
  const at = revealed ? S.revealAt : S.cards;
  return [
    { x: at.x - c * spread, y: at.y - sn * spread, rot: S.cardRot - (revealed ? 0.05 : 0.12), w },
    { x: at.x + c * spread, y: at.y + sn * spread, rot: S.cardRot + (revealed ? 0.05 : 0.12), w },
  ];
}
