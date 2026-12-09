// Table layout: pure geometry, no DOM. Everything is in CSS pixels of the canvas.
//
// Coordinate system
//   - Origin top-left, y down (canvas convention). W x H = canvas client size.
//   - One unit `u` is derived from the canvas size and every element is sized in units of `u`
//     (chip radius 0.36u, board card width <= 2.2u, figure body unit b = 1.06u x perspective ...).
//       portrait  (H > 1.05 W): u = min(W / 21.5, H / 30)
//       landscape / desktop:     u = min(W / 36,   H / 18.5)      clamped to 8..42
//   - The table is an ellipse centred at (cx, cy) with OUTER rail radii (rx, ry). The felt is the inner
//     ellipse (rx - railW, ry - railW). Margins around it (in u) leave room for the figures and plates:
//     top 4.3u, bottom 3.2u, sides 3.25u (portrait) / 3.7u (landscape). Portrait ovals are at most
//     1.95x taller than wide, landscape ovals at most 2.9x wider than tall.
//   - Positions around the table use a perimeter fraction t in [0,1): t = 0 is bottom-centre and t grows
//     CLOCKWISE on screen (bottom -> left -> top -> right). t is converted to the ellipse angle with an
//     arc-length table, so seats are evenly spaced in screen distance on both tall and wide ovals.
//   - The dealer stands at t = 0.5 (top-centre). The hero (or seat 0 for a spectator) is at t = 0.
//
// Seat mapping: rel = (seat - heroSeat + n) % n. rel 1..kL go up the left side, rel n-1..n-kR go up the
// right side, leaving a gap at the top for the dealer.
//
// Placement of everything drawn ABOVE the figures (change 0014, owner: "some players don't have heads ... some
// cards are hidden below other stuff ... make sure everything on top should be on top")
// -------------------------------------------------------------------------------------------------------------
// Cards, hand pills, amount labels, floaters and banners are drawn above the stick figures, so they are placed by
// ONE priority-ordered constraint solve instead of a chain of pushes (the old chain let a later push undo an
// earlier one: the hero-card keep-out pushed the right neighbour's cards back onto his head, F-01).
//
// Hard invariants, highest priority first:
//   P1 HEADS: no card, plate, pill or label overlaps any head (every occupied seat at rest AND slumped, plus the
//      dealer; the keep-out includes the hat; change 0016: and along every deep pose, a shove, a rake, a hop);
//   P2 the hero's hole cards are never covered;
//   P3 two seats' tabled cards never overlap (checked for EVERY pair of seats, so any subset can show down);
//   P4 cards never cover the board or the pot label;
//   P5 hand pills never cover board cards, name plates or heads; cards never cover a name plate;
//   P6 bet labels never sit under cards; face-down cards keep off each other and off the dealer's props;
//   P7 everything stays inside the canvas.
//
// Algorithm ("place once, in priority order, lexicographic fallback"):
//   1. Fixed geometry first: table, board, pot zone, seat anchors, the uniform occupancy scale k (the largest
//      k <= the occupancy scale at which no occupied plate overlaps another or covers a head), heads, plates.
//   2. Movable elements are placed ONE AT A TIME, in priority order: the hero's cards, every seat's face-down
//      cards, every seat's tabled cards. Each is placed exactly once and is then an obstacle for everything
//      placed after it, so no later step can move it back (by construction).
//   3. Each element picks from a candidate grid (inward / along the rail / smaller, in the seat's own frame)
//      sorted by cost (distance moved, shrink). It takes the cheapest candidate that violates NO constraint.
//      If none exists, it takes the candidate whose violation vector [P1, P2, ..., P7] is lexicographically
//      smallest, so it never breaks a higher-priority rule to satisfy a lower one (e.g. cards would rather
//      shrink, then leave the board margin, than touch a head).
//   4. Seats that could not be placed cleanly are retried first (placement order matters for greedy solves).
//   5. Final invariant pass: layoutViolations(L) re-checks every invariant on the finished layout and stores the
//      list in L.violations (empty on every layout of the test matrix: tests/render/invariants.test.js).
//   Draw-time elements whose size is only known when drawn (hand pills, bet labels, pot labels, floaters) use
//   the same solve (solvePlacement) against the same obstacles: placeHandPills, placeBetLabels, placePotLabels,
//   placeFloater. The canvas banner band is L.banner.
//
// Change 0016 additions
//   - Deep poses (the all-in shove, the winner's rake and hop, the splash): after the cards, placeLeans gives every
//     seat a lean lane (straight in, else tilted toward its own chips, else shortened) that is clear of every card,
//     plate, reserved label and other head, for the betting phase and for the award (tabled cards out). Stickman
//     .pose follows it (leanVector / hopLift); the draw-time elements keep off it (L.headRects / headRectsBet /
//     headRectsShow, see step 5c). Tests: tests/render/leans.test.js.
//   - Ownership ("whose shown hand is whose"): soft costs keep every seat's cards and bets where they read as its
//     own (ownershipPenalty), hand pills follow two lowest-priority rules (P8 reads as the owner's, P9 off other
//     players' chip stacks), and the renderer frames shown cards / strips pills in the owner's colour. Tests:
//     tests/render/ownership.test.js.
//
// Adding a new element drawn above the figures: give it a rect, add the obstacles it must respect in priority
// order (at least L.headRects for P1), place it with solvePlacement, and add it to the invariant tests.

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

// ---------------------------------------------------------------------------------------------------------------
// Rect helpers ({x0, y0, x1, y1})
// ---------------------------------------------------------------------------------------------------------------

export function rectsOverlap(a, b) {
  return a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1;
}

function hitPad(a, b, p) {
  return a.x0 < b.x1 + p && b.x0 < a.x1 + p && a.y0 < b.y1 + p && b.y0 < a.y1 + p;
}

function overlapArea(a, b) {
  const w = Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0), h = Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0);
  return w > 0 && h > 0 ? w * h : 0;
}

const growRect = (r, px, py = px) => ({ x0: r.x0 - px, x1: r.x1 + px, y0: r.y0 - py, y1: r.y1 + py });
const unionRect = (a, b) => ({ x0: Math.min(a.x0, b.x0), x1: Math.max(a.x1, b.x1), y0: Math.min(a.y0, b.y0), y1: Math.max(a.y1, b.y1) });
const boxAt = (x, y, w, h) => ({ x0: x - w / 2, x1: x + w / 2, y0: y - h / 2, y1: y + h / 2 });
const inCanvas = (r, W, H, m = 1) => r.x0 >= m && r.y0 >= m && r.x1 <= W - m && r.y1 <= H - m;

/** Rect {x0,x1,y0,y1} of a centred {x,y,w,h} box, grown by `pad`. */
export function plateRect(P, pad = 0) {
  return { x0: P.x - P.w / 2 - pad, x1: P.x + P.w / 2 + pad, y0: P.y - P.h / 2 - pad, y1: P.y + P.h / 2 + pad };
}

/** Axis-aligned bounds of one card slot {x, y, w, rot} (the card is w x 1.4w, rotated). */
export function slotRect(c) {
  const co = Math.abs(Math.cos(c.rot)), si = Math.abs(Math.sin(c.rot));
  const hw = c.w / 2, hh = (c.w * CARD_H) / 2;
  const ex = hw * co + hh * si, ey = hw * si + hh * co;
  return { x0: c.x - ex, x1: c.x + ex, y0: c.y - ey, y1: c.y + ey };
}

/** Bounds of a list of card slots. */
export function slotsRect(slots) {
  let r = null;
  for (const s of slots) r = r ? unionRect(r, slotRect(s)) : slotRect(s);
  return r;
}

/** The two card slots of an opponent (face-down: tight fan; tabled: spread), centred at `at`. */
function fanSlots(at, w, rot, revealed) {
  const spread = revealed ? w * 0.54 : w * 0.3, dr = revealed ? 0.05 : 0.12;
  const c = Math.cos(rot), sn = Math.sin(rot);
  return [
    { x: at.x - c * spread, y: at.y - sn * spread, rot: rot - dr, w },
    { x: at.x + c * spread, y: at.y + sn * spread, rot: rot + dr, w },
  ];
}

/** The hero's two big cards centred at `at`. */
function heroSlots(at, w) {
  return [
    { x: at.x - w * 0.36, y: at.y + w * 0.04, rot: -0.12, w },
    { x: at.x + w * 0.36, y: at.y - w * 0.02, rot: 0.1, w },
  ];
}

/** Bounding rect of the hero's two cards (see cardSlots) around centre (x, y) at card width w. */
export function heroCardsRect(x, y, w) {
  return slotsRect(heroSlots({ x, y }, w));
}

// ---------------------------------------------------------------------------------------------------------------
// Figures: where the stick figure's head really is (mirrors Stickman.pose at rest, see stickman.js)
// ---------------------------------------------------------------------------------------------------------------

/**
 * Deep poses (change 0016). Leaning in up to LEAN_KNEE (bets, calls, checks, counting chips out) goes straight in
 * along the seat's inward normal, exactly as in change 0014. Beyond the knee (the all-in shove, the winner's
 * rake, the maniac's splash) the head follows the seat's own lean lane: S.leanDir (the inward normal tilted
 * toward the player's own chip stack when the straight path is taken by cards, labels or plates) and S.leanMax
 * (the deepest lean whose head is clear of everything drawn above the figures; a raw lean of 1 maps to it, so the
 * motion keeps its timing and just goes less deep). The winner's hop is scaled by S.hopK (signed: a seat whose
 * name plate sits right above its head bobs down instead of hopping into the plate). All three are computed by
 * placeLeans; a seat without them (tests, a bare seat-like object) leans straight in to 1.
 */
export const LEAN_KNEE = 0.5;
export const HOP_PEAK = 0.8; // the celebration hop peaks at ~0.77 (renderer _onAward)

/**
 * The lean offset of the shoulders from the hip (px, before the per-view vertical foreshortening), for a raw lean
 * channel value `lean` and an effective slump `sl`. Shared by headAt and Stickman.pose (so the layout's head model
 * is the drawn head). Returns {x, y, inward}: inward = the lean's inward share (the rail clip follows it).
 */
export function leanVector(S, lean, sl, b, lane = S) {
  const inX = -S.nx, inY = -S.ny;
  const l1 = lean < LEAN_KNEE ? lean : LEAN_KNEE;
  const lw = ((S.view === 'side' ? 0.3 : 0.1) + l1 * 0.95 - sl * 0.05) * b;
  let x = inX * lw, y = inY * lw, inward = l1;
  if (lean > LEAN_KNEE) {
    const max = lane.leanMax == null ? 1 : lane.leanMax;
    const deep = ((lean - LEAN_KNEE) * (max - LEAN_KNEE)) / (1 - LEAN_KNEE);
    const D = lane.leanDir || { x: inX, y: inY };
    x += D.x * deep * 0.95 * b;
    y += D.y * deep * 0.95 * b;
    inward += deep * (D.x * inX + D.y * inY);
  }
  return { x, y, inward };
}

/** The hip's vertical lift (px, up = positive) for a raw hop channel value (signed by S.hopK). */
export function hopLift(S, hop, b) {
  return hop * (S.hopK == null ? 1 : S.hopK) * 0.45 * b;
}

/**
 * Head centre of a seated figure at rest (slump 0), slumped (slump 1: a showdown loser / a player who mucked),
 * leaning in (raw lean channel 0..1, deep leans follow the lane: S's betting lane, or `lane` = S.award while the
 * winner rakes) and hopping (raw hop channel), plus the shoulders. S needs {anchor, view, facing, nx, ny, b}.
 * Mirrors Stickman.pose exactly (the tests compare them); breathing moves it by < 0.04 b.
 */
export function headAt(S, slump = 0, lean = 0, hop = 0, lane = S) {
  const b = S.b, r = 0.55 * b, view = S.view;
  const sl = view === 'front' ? slump * 0.35 : slump;
  const torso = (view === 'back' ? 1.1 : 1.55) * b * (1 - 0.12 * sl);
  const V = leanVector(S, lean, sl, b, lane);
  const shx = S.anchor.x + V.x;
  const shy = S.anchor.y - (hop ? hopLift(S, hop, b) : 0) - torso + V.y * (view === 'front' ? 0.75 : 0.6) + sl * 0.22 * b;
  return {
    x: shx + V.x * 0.22 + (view === 'side' ? (S.facing || 0) * 0.06 * b : 0),
    y: shy - 0.2 * b - r + sl * 0.28 * b + (V.y > 0 ? V.y * 0.15 : 0),
    r, sh: { x: shx, y: shy },
  };
}

/** The keep-out box of ONE head pose (the disk, the hat crown above it, the look-around beside it). */
function headPoseBox(S, h) {
  const b = S.b, r = h.r;
  return { x0: h.x - r - 0.2 * b, x1: h.x + r + 0.2 * b, y0: h.y - 1.4 * r - 0.04 * b, y1: h.y + r + 0.12 * b };
}

/**
 * Head keep-out (P1): the head disk at rest, slumped and leaning in to bet (lean up to 0.5: bets, calls, counting
 * chips out), the hat crown above it (up to 1.4 r: the beanie's pom-pom), the cap brim and the idle look-around
 * beside it. The deeper poses (a shove or the winner's rake, ~1 s; the winner's hop) have their own lane, placed
 * after the cards (placeLeans): S.leanRects, added to L.headRects for everything placed at draw time.
 */
export const HEAD_LEAN = LEAN_KNEE;
export function headKeepOut(S) {
  const b = S.b, hs = [headAt(S, 0), headAt(S, 1), headAt(S, 0, HEAD_LEAN)], r = hs[0].r;
  const xs = hs.map((h) => h.x), ys = hs.map((h) => h.y);
  return {
    x0: Math.min(...xs) - r - 0.2 * b, x1: Math.max(...xs) + r + 0.2 * b,
    y0: Math.min(...ys) - 1.4 * r - 0.04 * b, y1: Math.max(...ys) + r + 0.12 * b,
  };
}

// Soft-cost weights of change 0016 (in the same units as the candidate grids' move costs: 1 = moving 1 u inward).
const LANE_W = 2;        // per unit of deep lean a card / bet label takes from any seat (a full one: 0.5 -> 1)
const LANE_OWN_W = 4;    // ... extra from the seat's OWN lean (its own cards are the usual obstacle)
const OWN_W = 2.2;       // tabled cards: per u*k of missing ownership margin
const OWN_W_DOWN = 1.2;  // face-down cards: the same, gentler (face-down cards are anonymous until shown)
const OWN_MARGIN = 0.8;  // u*k: a seat's cards sit at least this much nearer their owner than any other player
const OWN_NEAR = 3;      // u*k: beyond this from the owner's figure every extra unit costs 0.35
const REORDER_SOFT = 2;  // tabled cards: seats whose ownership cost exceeds this (~0.9 u*k of missing margin) choose first once more

/** Distance from (x, y) to a seated figure: its hip-to-head segment (rest pose). */
export function figureDist(S, x, y) {
  return Math.sqrt(figureDist2(S, x, y));
}
function figureDist2(S, x, y) {
  const a = S.anchor, h = S.head;
  const dx = h.x - a.x, dy = h.y - a.y, l2 = dx * dx + dy * dy || 1;
  let t = ((x - a.x) * dx + (y - a.y) * dy) / l2;
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  const ex = x - (a.x + t * dx), ey = y - (a.y + t * dy);
  return ex * ex + ey * ey;
}

/**
 * How much a card group centred at (x, y) fails to read as seat S's own (0 = clearly its own): the missing margin
 * (in u*k) by which it should be nearer S's figure than any other occupied seat's, plus a gentle charge for every
 * u*k beyond OWN_NEAR from S. Used as a soft cost by the card placements and by the ownership test.
 */
export function ownershipPenalty(S, occSeats, x, y, u, margin = OWN_MARGIN, near = OWN_NEAR) {
  const uk = u * (S.k || 1);
  const dOwn = figureDist(S, x, y);
  let d2 = Infinity;
  for (const O of occSeats) if (O !== S) { const d = figureDist2(O, x, y); if (d < d2) d2 = d; }
  const dOther = Math.sqrt(d2);
  return Math.max(0, margin * uk - (dOther - dOwn)) / uk + (near < Infinity ? 0.35 * Math.max(0, dOwn / uk - near) : 0);
}

/** Upper torso (soft keep-out: cards prefer not to hide a player's chest). */
function chestRect(S) {
  const h = headAt(S, 0), b = S.b;
  return { x0: h.sh.x - 0.55 * b, x1: h.sh.x + 0.55 * b, y0: h.sh.y - 0.05 * b, y1: h.sh.y + 0.75 * b };
}

// ---------------------------------------------------------------------------------------------------------------
// The solver
// ---------------------------------------------------------------------------------------------------------------

/**
 * Lexicographic constraint placement (the core of change 0014).
 *   cands   candidates sorted by ascending base `cost`
 *   rectOf  (cand) => rect of the element at that candidate
 *   cons    priority-ordered constraint list: each (rect) => true when VIOLATED (index 0 = highest priority)
 *   soft    optional (rect) => extra cost >= 0 (preferences that are not invariants)
 * Returns { cand, rect, mask } for the cheapest candidate violating nothing; if every candidate violates
 * something, the one with the lexicographically smallest violation vector (it never breaks a higher-priority
 * constraint to satisfy a lower one), cheapest among equals. mask has bit (cons.length - 1 - i) set when
 * constraint i is violated.
 */
export function solvePlacement(cands, rectOf, cons, soft = null) {
  let best = null, cap = Infinity;
  const K = cons.length;
  for (const c of cands) {
    if (best && best.mask === 0 && c.cost >= best.total) break; // sorted by cost: nothing cheaper remains
    // with soft costs: no further than SOFT_SPAN beyond the first clean candidate (bounds the scan when every clean
    // spot carries a big soft cost, change 0016)
    if (c.cost > cap) break;
    const r = rectOf(c);
    let mask = 0;
    for (let i = 0; i < K; i++) {
      // once the partial mask exceeds the best one this candidate cannot win: stop testing it
      if (cons[i](r)) { mask |= 1 << (K - 1 - i); if (best && mask > best.mask) break; }
    }
    if (best && mask > best.mask) continue;
    const total = c.cost + (soft ? soft(r) : 0);
    if (mask === 0 && cap === Infinity) cap = c.cost + SOFT_SPAN;
    if (!best || mask < best.mask || (mask === best.mask && total < best.total)) best = { cand: c, rect: r, mask, total, K };
    if (best.mask === 0 && !soft) break;
  }
  return best;
}
const SOFT_SPAN = 6;

/**
 * Weight of a fallback for choosing the occupancy scale: the violation mask of a K-constraint solve aligned so
 * that every kind of element's P1 bit weighs 64 (a head covered outweighs any number of lesser violations).
 */
function severity(mask, K) {
  return mask ? mask * 2 ** (7 - K) : 0;
}

const range = (a, b, step) => { const o = []; for (let v = a; v <= b + 1e-9; v += step) o.push(Math.round(v * 1000) / 1000); return o; };
const sym = (max, step) => { const o = [0]; for (const v of range(step, max, step)) o.push(v, -v); return o; };

/** Candidate grid in a seat's frame: d inward (toward the felt centre), s along the rail, f = size factor. */
function grid(ds, ss, fs, wIn, wOut, wS, wF) {
  const out = [];
  for (const d of ds) for (const s of ss) for (const f of fs) {
    const move = (d >= 0 ? d * wIn : -d * wOut) + Math.abs(s) * wS;
    out.push({ d, s, f, move, wF, cost: move + (1 - f) * wF });
  }
  out.sort((a, b) => a.cost - b.cost || Math.abs(a.s) - Math.abs(b.s) || a.d - b.d);
  return out;
}
// Distances are in units of u x the seat's scale k. Sizes: f x the seat's grown size, never below 80 % of the
// full-table size (gridFor: the rank stays >= 10 px on a phone).
// Face-down cards: up to 4.4 inward, 6 along the rail.
const DOWN_GRID = { id: 'down', list: grid([-1.2, -0.8, -0.4, ...range(0, 4.4, 0.4)], sym(6, 0.4), [1, 0.9, 0.8, 0.7, 0.6], 1, 2.5, 1.15, 10) };
// Tabled cards: up to 5.2 inward, 6.4 along the rail.
const TABLED_GRID = { id: 'tabled', list: grid([-1.2, -0.8, -0.4, ...range(0, 5.2, 0.4)], sym(6.4, 0.4), [1, 0.92, 0.85, 0.8, 0.72, 0.64, 0.56], 1, 2.5, 1.3, 9) };
// Bet spots: 1.6 back toward the player to 2 further in, 3 along the rail (no shrinking: chips are chips).
const BET_GRID = { id: 'bet', list: grid(range(-1.6, 2.4, 0.2), sym(4.8, 0.25), [1], 1, 1, 1.2, 0) };
// ... with the label's side: toward the table's centre line (0), the other side (1), under (2) / over (3) the chips
const BET_CANDS = [1, 0.8].flatMap((lf) => [0, 1, 2, 3].flatMap((side) => BET_GRID.list.map((c) => ({ ...c, side, lf, cost: c.cost + side * 0.8 + (1 - lf) * 12 })))).sort((a, b) => a.cost - b.cost);
// The hero's cards: d = up (onto the felt), s = sideways (far enough to reach the hero's other side), down to
// 70 % of the grown size.
const HERO_GRID = { id: 'hero', list: grid([-1.6, -1.2, -0.8, -0.4, ...range(0, 2.4, 0.25)], sym(6, 0.3), [1, 0.95, 0.9, 0.85, 0.8, 0.75, 0.7, 0.62, 0.55], 1, 2, 1, 8) };

/**
 * Compute the full table layout.
 * @param {number} W canvas CSS width
 * @param {number} H canvas CSS height
 * @param {number} seatCount 2..10
 * @param {number|null} heroSeat hero seat index, or null for a spectator (seat 0 at the bottom)
 * @param {{ scale?: number, occupied?: number[] }} [opts]
 *   scale    occupancy scale (occupancyScale(count of occupied seats)): seat elements (figures, plates, cards,
 *            the hero's cards, chips, labels) grow up to 1.6x while the table, the seats' positions and the board
 *            stay. The scale is UNIFORM (F-05): every occupied seat gets the same k = the largest value <= scale
 *            at which the occupied plates neither overlap each other nor cover a head (S.k);
 *   occupied seats that are taken (default: all).
 */
export function computeLayout(W, H, seatCount, heroSeat, opts = {}) {
  // The solve costs ~1-5 ms (more on a crowded tiny canvas, where the occupancy scale is searched); the renderer
  // re-lays out on every frame of the occupancy-scale tween, so identical requests come from a small cache.
  // Nothing mutates a layout after it is returned.
  const key = [W, H, seatCount, heroSeat, Array.isArray(opts.occupied) ? opts.occupied.slice().sort((a, b) => a - b).join(',') : '*', (Number(opts.scale) || 1).toFixed(3)].join('|');
  const hit = LAYOUT_CACHE.get(key);
  if (hit) { LAYOUT_CACHE.delete(key); LAYOUT_CACHE.set(key, hit); return hit; }
  const L = solveLayout(W, H, seatCount, heroSeat, opts);
  LAYOUT_CACHE.set(key, L);
  if (LAYOUT_CACHE.size > 48) LAYOUT_CACHE.delete(LAYOUT_CACHE.keys().next().value);
  return L;
}
const LAYOUT_CACHE = new Map();

function solveLayout(W, H, seatCount, heroSeat, opts) {
  W = Math.max(160, W || 0);
  H = Math.max(140, H || 0);
  const n = clamp(seatCount | 0 || 9, 2, 10);
  const hero = heroSeat == null || heroSeat < 0 || heroSeat >= n ? null : heroSeat;
  const portrait = H > W * 1.05;
  const sc = clamp(Number(opts.scale) || 1, 1, 1.6);
  const occupied = Array.isArray(opts.occupied) ? new Set(opts.occupied) : null;
  const isOcc = (s) => !occupied || occupied.has(s) || s === hero;

  // portrait: at least 30 u of height (squarish portrait canvases such as a tablet were only 27 u tall and too
  // crowded once the seats grow; phones are limited by their width and unchanged)
  let u = portrait ? Math.min(W / 21.5, H / 30) : Math.min(W / 36, H / 18.5);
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

  // Element sizes. Chips and labels follow the occupancy scale (fewer players -> bigger everything): setScale()
  // sizes them with the uniform seat scale k finally chosen (L.scale), so chips, amounts and plates match.
  const bw = Math.min(2.2 * u, (2 * feltRx * (portrait ? 0.76 : 0.8)) / 5.5, (2 * feltRy * 0.5) / 1.4);
  const bh = bw * 1.4;
  const smallW = 0.98 * u;                              // opponents' face-down cards (x the seat's scale)
  const revealW = clamp(bw * 0.8, 1.45 * u, 1.75 * u);  // opponents' cards once tabled (x the seat's scale)
  const heroW = 2.45 * u;                               // hero's hole cards (x the seat's scale)
  const fig = 1.06;                                     // figure body unit relative to u

  const L = {
    W, H, u, portrait, n, hero, cx, cy, rx, ry, railW, feltRx, feltRy,
    bw, bh, smallW, revealW, heroW, fig,
    font: { big: Math.max(16, Math.round(1.45 * u)) },
    seats: [],
    board: [],
  };
  const setScale = (s) => {
    L.scale = s;
    L.chipR = 0.36 * u * s; L.chipRy = L.chipR * 0.55; L.chipTh = L.chipR * 0.34;
    L.font.name = Math.max(10, Math.round(0.62 * u * s));
    L.font.stack = Math.max(10, Math.round(0.68 * u * s));
    L.font.label = Math.max(10, Math.round(0.66 * u * s));
    L.font.small = Math.max(9, Math.round(0.56 * u * s));
  };
  setScale(sc);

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
  // The pot zone (P4): the main pot's amount label and the "total" line, at a nominal label width (the widest
  // realistic "Pot 999,999"). Nothing drawn above the felt may cover it. Its side of the pile (below by default)
  // is chosen after the hero's cards are placed (step 3b).
  L.potLabelSide = 'below';
  L.potZone = potZoneRect(L);
  // the main pot's chip pile (soft keep-out for the hero's cards)
  L.potPileRect = { x0: L.pot.x - 1.7 * u * sc, x1: L.pot.x + 1.7 * u * sc, y0: L.pot.y - 1.4 * u * sc, y1: L.pot.y + 0.45 * u * sc };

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
    if (isHero) {
      // the hero's cards grow with the table like everything else (F-05: they used to stay at 44 px)
      stack = { x: felt.x - 2.75 * uk, y: felt.y - 1.0 * uk };
      cards = { x: felt.x + 2.6 * uk, y: felt.y - 2.0 * uk };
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
    const br = 0.55 * u;
    pushOutOfRect(button, outN, growRect(L.boardRect, br));
    pushOutOfRect(button, { x: Math.sign(button.x - cx) || 1, y: 0 }, growRect(L.propsRect, br));
    // the top seats' piles (bigger when short-handed) stay clear of the deck / burn / muck
    const pr = 1.3 * 0.36 * u * k; // the pile's chip radius at this seat's scale
    pushOutOfRect(stack, { x: Math.sign(stack.x - cx) || 1, y: 0 }, growRect(L.propsRect, pr));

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

    // Name plate: above the head for players behind the table, under the hips otherwise
    // (for back views it is the chair back, covering the lower torso).
    let plate;
    if (view === 'front') plate = { x: anchor.x, y: anchor.y - (1.55 + 0.2 + 1.1) * b - 0.22 * u - ph / 2 };
    else if (view === 'side') plate = { x: anchor.x - nx * 0.3 * uk, y: anchor.y + 0.95 * uk };
    else plate = { x: anchor.x, y: anchor.y + 0.2 * b }; // the chair back: the shoulders and chest stay visible
    // a plate that would leave the canvas slides inside it (F-05: the seat used to shrink instead)
    const px = clamp(plate.x, pw / 2 + 2, W - pw / 2 - 2), py = clamp(plate.y, ph / 2 + 2, H - ph / 2 - 2);
    plate = { x: px, y: py, w: pw, h: ph };
    const S = {
      // behind: the figure sits behind the table (upper half) and is drawn clipped by the rail. Side seats on the
      // lower half sit IN FRONT of the table edge: clipping them by the rail line removed their torso ("players
      // under the table", owner item A).
      seat, rel: F.rel, t: F.t, theta: F.th, view, facing, scale: persp, k, b, behind: view !== 'back' && ny < 0, hero: isHero,
      nx, ny, tx, ty, outer, felt, anchor, stack, cards, revealAt: { x: cards.x, y: cards.y }, cardRot, bet, button, rest, restElbow, plate,
      smallW: smallW * k, revealW: revealW * k, heroW: heroW * k,
      // floating action labels sit just above the top edge of the name plate (see Effects.drawFloaters)
      label: { x: plate.x, y: plate.y - ph / 2 },
    };
    const h = headAt(S, 0);
    S.head = { x: h.x, y: h.y };
    S.headR = h.r;
    S.headRect = headKeepOut(S);
    S.chestRect = chestRect(S);
    return S;
  };

  // ---- 1. the uniform occupancy scale (F-05) ----------------------------------------------------------------
  // Every occupied seat (and the hero's cards) gets the same k: the largest k <= sc (0.05 steps) at which the
  // WHOLE priority-ordered placement below (plates, the hero's cards + pot label, bet spots, face-down and tabled
  // cards) is clean, i.e. no element had to fall back to a violation. If no k is clean, the k with the fewest
  // fallbacks (the largest among equals) is used. Empty seats keep k = 1.
  const dealerS = { anchor: L.dealer, view: 'front', facing: 0, nx: 0, ny: -1, b: u * fig * 1.04 };
  const dealerKeep = headKeepOut(dealerS);
  // the dealer's body (shoulders to hip) and props: no plate goes over them (a heads-up top seat's plate used to)
  const dsh = headAt(dealerS, 0).sh;
  const dealerBody = { x0: dsh.x - 0.75 * dealerS.b, x1: dsh.x + 0.75 * dealerS.b, y0: dsh.y - 0.1 * dealerS.b, y1: L.dealer.y };
  const pot0 = { pot: { ...L.pot }, potAlt: L.potAlt ? { ...L.potAlt } : null, potRect: { ...L.potRect }, potPileRect: { ...L.potPileRect } };
  let bestK = null;
  const kLog = [];
  for (let kAll = sc; ; kAll = Math.max(1, Math.round((kAll - 0.05) * 100) / 100)) {
    const fails = placeAll(kAll);
    kLog.push([kAll, fails, L.fallbackLog.join(' ')]);
    if (!bestK || fails < bestK.fails) bestK = { k: kAll, fails };
    if (fails === 0 || kAll <= 1 + 1e-9) break;
  }
  if (Math.abs(bestK.k - L.seatK) > 1e-9) placeAll(bestK.k);
  L._sidePots();
  delete L._sidePots;
  L.placementFallbacks = bestK.fails;
  L.kLog = kLog; // [k tried, weighted fallbacks, which elements] (debugging / tests)
  const seats = L.seats;

  /** Place everything at the uniform seat scale kAll; returns the number of elements that had to fall back. */
  function placeAll(kAll) {
  let fails = 0;
  const log = (L.fallbackLog = []);
  L.pot = { ...pot0.pot }; L.potRect = { ...pot0.potRect }; L.potPileRect = { ...pot0.potPileRect };
  if (pot0.potAlt) L.potAlt = { ...pot0.potAlt };
  setScale(kAll);
  L.potLabelSide = 'below'; L.potZone = potZoneRect(L); L.potSpotsFor = null;
  L.potPileRect = { x0: L.pot.x - 1.7 * u * kAll, x1: L.pot.x + 1.7 * u * kAll, y0: L.pot.y - 1.4 * u * kAll, y1: L.pot.y + 0.45 * u * kAll };
  const seats = frames.map((F) => geom(F, isOcc(F.seat) ? kAll : 1));
  const plateFails = placePlates(seats, isOcc, W, H, cx, dealerKeep, L.boardRect, [dealerBody, L.propsRect]);
  if (plateFails) log.push('plates x' + plateFails);
  fails += plateFails * 128; // a plate on a head (P1) outweighs everything
  L.seatK = kAll;
  L.seats = seats;
  L.seatScale = Math.round(kAll * 1000) / 1000;
  L.occupied = seats.filter((S) => isOcc(S.seat)).map((S) => S.seat);

  // ---- 2. fixed obstacles -----------------------------------------------------------------------------------
  const occSeats = seats.filter((S) => isOcc(S.seat));
  const dh = headAt(dealerS, 0);
  L.dealerHead = { x: dh.x, y: dh.y, r: dh.r };
  L.headRects = occSeats.map((S) => S.headRect).concat([dealerKeep]);
  const plates = occSeats.map((S) => plateRect(S.plate, 2));
  const chests = occSeats.map((S) => S.chestRect);

  const hitsAny = (list, pad) => (r) => { for (const q of list) if (hitPad(q, r, pad)) return true; return false; };
  const offCanvas = (r) => !inCanvas(r, W, H, 1);
  const softArea = (list, wgt) => (r) => { let a = 0; for (const q of list) a += overlapArea(q, r); return (a / (u * u)) * wgt; };
  // Deep-lean lanes (change 0016): the straight path of every occupied seat's head from the knee to a full lean
  // (a shove, the winner's rake). A soft preference: an element placed in a lane costs the lean it would take away
  // (1 - the deepest lean still clear of it), so cards, bet labels and the hero's cards leave the lanes clear where
  // that is cheap and most players still shove and rake straight in at full depth (placeLeans finds the lane
  // clear; elsewhere it tilts the lane toward the player's chips or shortens it). Bounded: a card in front of its
  // owner never costs more than its ownership is worth.
  const laneOf = new Map();
  for (const S of occSeats) {
    const boxes = LEAN_STEPS.map((l) => headPoseBox(S, headAt(S, 0, l)));
    laneOf.set(S, { boxes, all: boxes.reduce((a, q) => unionRect(a, q)) });
  }
  const laneLoss = (S, r) => {
    const ln = laneOf.get(S);
    if (!rectsOverlap(ln.all, r)) return 0;
    for (let i = 0; i < ln.boxes.length; i++) if (rectsOverlap(ln.boxes[i], r)) return 1 - (i ? LEAN_STEPS[i - 1] : LEAN_KNEE);
    return 0;
  };
  const laneCost = (r) => { let c = 0; for (const S of occSeats) c += laneLoss(S, r); return c * LANE_W; };
  // a seat's own cards are the usual obstacle in its own lane: a stronger preference there
  const ownLane = (S) => (r) => laneLoss(S, r) * LANE_OWN_W;
  // Ownership (change 0016, "whose shown hand is whose"): a seat's cards should read as its own, i.e. sit nearer
  // their owner's figure than any other player's and not far from it (Task B: a neighbour's J-T sat beside the
  // hero's head). Soft: never at the expense of an invariant.
  const ownCost = (S, wgt) => (r) => wgt * ownershipPenalty(S, occSeats, (r.x0 + r.x1) / 2, (r.y0 + r.y1) / 2, u);
  const chestsOf = (S) => occSeats.filter((O) => O !== S).map((O) => O.chestRect);

  // ---- 3. the hero's cards (P2) and the main pot's label (P4), solved jointly ---------------------------------
  // Both want the bottom centre of the felt (on tall portrait felts at a high occupancy scale they cannot both
  // have it). For every side of the pot pile where the label itself is clear of heads, the board and the canvas
  // (below, below-left, below-right, above, right, left), the hero's cards are solved with that label as a hard
  // obstacle; the best combination wins (the hero's violations first, then the hero's cost, then the side).
  // If no side works, the pot itself slides along the felt (portrait felts: +-0.3 / +-0.55 of the felt radius).
  let heroRect = null;
  const sides = ['below', 'belowL', 'belowR', 'above', 'right', 'left'];
  const labelOk = (z) => !hitsAny(L.headRects, 0)(z) && !hitsAny([L.boardRect], 0)(z) && !hitsAny(plates, 1)(z) && !offCanvas(z);
  const optionsAt = (dx, base, swap = false) => {
    const at = swap ? L.potAlt : L.pot;
    const Lp = dx || swap ? { ...L, pot: { x: at.x + dx, y: at.y } } : L;
    const ddx = at.x + dx - L.pot.x;
    const pile = { ...L.potPileRect, x0: L.potPileRect.x0 + ddx, x1: L.potPileRect.x1 + ddx };
    // the label at full size, then at 85 % (placePotLabels shrinks it the same way at draw time)
    return [1, 0.85].flatMap((f) => sides.map((side, i) => ({ side, dx, swap, pile, cost: base + i * 0.75 + (1 - f) * 13, zone: potZoneRect(Lp, side, f) })))
      .filter((o) => labelOk(o.zone)).sort((a, b) => a.cost - b.cost);
  };
  // Short landscape tables keep the pots beside the board: the main pot goes on the side AWAY from the hero's
  // cards (the hero's right-hand neighbours need that room for their cards), the other side if that fails.
  const swapFirst = potSide && hero != null && seats[hero].cards.x > cx;
  const tiers = potSide ? [optionsAt(0, 0, swapFirst), optionsAt(0, 2, !swapFirst)] : [optionsAt(0, 0)];
  if (!potSide) for (const f of [0.3, -0.3, 0.55, -0.55]) tiers.push(optionsAt(f * feltRx, 3 + Math.abs(f) * 6));
  if (!tiers.some((t) => t.length)) tiers.unshift([{ side: 'below', dx: 0, pile: L.potPileRect, cost: 0, zone: potZoneRect(L, 'below') }]);
  let chosen = null;
  if (hero != null) {
    const Hs = seats[hero];
    // neighbours' plates (P5) and the band above them where "FOLD" / "RAISE TO ..." pop (QA-08; soft now: the
    // floaters themselves are placed off the hero's cards by placeFloater)
    const heroPlates = occSeats.filter((S) => !S.hero).map((S) => plateRect(S.plate, 3));
    const bands = occSeats.filter((S) => !S.hero).map((S) => { const r = plateRect(S.plate, 3); r.y1 = r.y0; r.y0 -= 1.0 * u * S.k; return r; });
    const p0 = Hs.cards, w0 = Hs.heroW, uk = u * Hs.k;
    const bandSoft = softArea(bands, 0.4);
    const heroGrid = gridFor(HERO_GRID, Hs.k, 0.7, false);
    const heroLane = ownLane(Hs);
    let best = null;
    for (const tier of tiers) {
      for (const o of tier) {
        // the pot's chips (layer 2, under everything) are only a preference: covering a few chips beats leaving
        // the canvas
        const pileSoft = softArea([o.pile], 0.8);
        const res = solvePlacement(heroGrid, (c) => heroCardsRect(p0.x + c.s * uk, p0.y - c.d * uk, w0 * c.f), [
          hitsAny(L.headRects, 0),     // P1
          hitsAny([L.boardRect], 0),   // P4 board
          hitsAny([o.zone], 2),        // P4 pot label
          hitsAny(heroPlates, 0),      // P5
          offCanvas,                   // P7
        ], (r) => bandSoft(r) + pileSoft(r) + laneCost(r) + heroLane(r));
        const total = res.total + o.cost;
        if (!best || res.mask < best.res.mask || (res.mask === best.res.mask && total < best.total)) best = { res, total, o };
        if (best.res.mask === 0 && o.cost === 0) break; // the default spot works
      }
      if (best && best.res.mask === 0) break; // shift the pot only if no side of the centred pot works
    }
    const c = best.res.cand;
    fails += severity(best.res.mask, 5); if (best.res.mask) log.push('hero:' + best.res.mask);
    Hs.cards = { x: p0.x + c.s * uk, y: p0.y - c.d * uk };
    Hs.revealAt = { x: Hs.cards.x, y: Hs.cards.y };
    Hs.heroW = w0 * c.f;
    heroRect = best.res.rect;
    chosen = best.o;
  } else chosen = tiers.find((t) => t.length)[0];
  L.potLabelSide = chosen.side;
  L.potZone = chosen.zone;
  if (chosen.swap) {
    // the main pot (and every even-numbered side pot, potSpots) on the other side of the board
    const p = L.pot;
    L.pot = L.potAlt; L.potAlt = p;
    L.potPileRect = chosen.pile;
  }
  if (chosen.dx) {
    L.pot = { x: L.pot.x + chosen.dx, y: L.pot.y };
    L.potRect = { ...L.potRect, x0: L.potRect.x0 + chosen.dx, x1: L.potRect.x1 + chosen.dx };
    L.potPileRect = chosen.pile;
  }
  L.heroCardsRect = heroRect;
  const heroList = heroRect ? [heroRect] : [];
  const center = [L.boardRect, L.potZone];

  // ---- 4. face-down cards of every other occupied seat ------------------------------------------------------
  // Crowded seats first: the hero's neighbours (next to the hero's cards and the pot), then outward around the
  // table (rel 1, n-1, 2, n-2, ...); a spectator's bottom seat (rel 0) first of all.
  const others = occSeats.filter((S) => !S.hero).sort((a, b) => crowdRank(a.rel, n) - crowdRank(b.rel, n));
  const props = [L.propsRect];
  const onHeads = hitsAny(L.headRects, 0), onHero = hitsAny(heroList, 1.5), onBoard = hitsAny([L.boardRect], 0), onPotZ = hitsAny([L.potZone], 1.5);
  const onCentre = (r) => onBoard(r) || onPotZ(r); // the pot label keeps 1 px off cards at draw time
  const onPlates = hitsAny(plates, 0), onProps = hitsAny(props, 0), chestCost = softArea(chests, 0.6);
  // every seat's bet spot: the chips pushed forward and the amount label beside them, placed before the face-down
  // cards (which then keep off it: P6, a bet label must not hide under cards), clear of heads, the hero's cards,
  // the board, the pot label, plates and each other.
  const betZones = [];
  {
    const onB = hitsAny(betZones, 2);
    for (const S of occSeats.slice().sort((a, b) => crowdRank(a.rel, n) - crowdRank(b.rel, n))) {
      const p0 = { x: S.bet.x, y: S.bet.y }, uk = u * S.k, myLane = ownLane(S);
      const res = solvePlacement(BET_CANDS, (c) => betZone(L, S, frameAt(S, p0, c, uk), c.side, c.lf), [
        onHeads,
        onHero,
        onCentre,
        (r) => onPlates(r) || onB(r),
        offCanvas,
      ], (r) => laneCost(r.lab) + myLane(r.lab)); // the amount label (drawn above the figures) prefers to keep off the lean lanes
      fails += severity(res.mask, 5); if (res.mask) log.push('bet' + S.seat + ':' + res.mask);
      S.bet = frameAt(S, p0, res.cand, uk);
      S.betSide = res.cand.side; S.betScale = res.cand.lf; // the label's side and size, tried first by placeBetLabels
      S.betZone = res.rect;
      betZones.push(res.rect);
    }
  }
  L.betZones = betZones;
  const onBets = hitsAny(betZones, 0), betCost = softArea(betZones, 0.4);
  const down0 = new Map(others.map((S) => [S, { x: S.cards.x, y: S.cards.y }]));
  fails += placeGroup(others, (S, placed) => {
    const p0 = down0.get(S), w0 = smallW * S.k, uk = u * S.k;
    const grid = gridFor(DOWN_GRID, S.k), rectOf = fanRectFn(S, p0, uk, w0, false);
    // every obstacle list cut to what this seat's candidates can reach (exact: a speed-up only)
    const near = reachFilter(grid, rectOf, 2);
    const onPlaced = hitsAny(near(placed), 1), onHd = hitsAny(near(L.headRects), 0), onPl = hitsAny(near(plates), 0), onBt = hitsAny(near(betZones), 0);
    const own = ownCost(S, OWN_W_DOWN), chestNear = softArea(near(chests), 0.6), otherChest = softArea(near(chestsOf(S)), 0.6), myLane = ownLane(S);
    const res = solvePlacement(grid, rectOf, [
      onHd,                               // P1
      onHero,                             // P2
      onCentre,                           // P4
      onPl,                               // P5
      (r) => onProps(r) || onPlaced(r) || onBt(r), // P6
      offCanvas,                          // P7
    ], (r) => chestNear(r) + otherChest(r) + laneCost(r) + myLane(r) + own(r));
    return { res, apply: () => { S.cards = frameAt(S, p0, res.cand, uk); S.smallW = w0 * res.cand.f; S.cardsRect = res.rect; }, soft: res.total - res.cand.cost };
  }, log, 'down');
  const downRects = others.map((S) => S.cardsRect);

  // ---- 5. tabled cards: pairwise apart for EVERY pair of seats (any subset can show down) -------------------
  fails += placeGroup(others, (S, placed) => {
    const uk = u * S.k;
    // around the NOMINAL spot in front of the owner (change 0016: anchored on the placed face-down cards, a seat whose
    // face-down cards had to go far away could not bring its shown hand back to its owner)
    const n0 = down0.get(S), p0 = { x: n0.x - S.nx * 0.25 * uk, y: n0.y - S.ny * 0.25 * uk }, w0 = revealW * S.k;
    const myDown = S.cardsRect;
    const grid = gridFor(TABLED_GRID, S.k), rectOf = fanRectFn(S, p0, uk, w0, true);
    const near = reachFilter(grid, rectOf, 2);
    const downCost = softArea(near(downRects.filter((r) => r !== myDown)), 0.5);
    const onPlaced = hitsAny(near(placed), 1.5), onHd = hitsAny(near(L.headRects), 0), onPl = hitsAny(near(plates), 0);
    const own = ownCost(S, OWN_W), chestNear = softArea(near(chests), 0.6), otherChest = softArea(near(chestsOf(S)), 0.6), myLane = ownLane(S);
    const bets = softArea(near(betZones), 0.4);
    const res = solvePlacement(grid, rectOf, [
      onHd,                               // P1
      onHero,                             // P2
      onPlaced,                           // P3
      onCentre,                           // P4
      onPl,                               // P5
      onProps,                            // P6
      offCanvas,                          // P7
    ], (r) => downCost(r) + chestNear(r) + otherChest(r) + bets(r) + laneCost(r) + myLane(r) + own(r));
    return { res, apply: () => { S.revealAt = frameAt(S, p0, res.cand, uk); S.revealW = w0 * res.cand.f; S.revealRect = res.rect; }, soft: res.total - res.cand.cost, own: own(res.rect) };
  }, log, 'tabled', REORDER_SOFT);

  // ---- 5b. side pots: for 2-4 pots, every pot (its pile + amount label) is placed in turn, starting from the
  // usual row under the board, clear of heads, every card that can be on the table, the board, the plates, the
  // bet spots and the pots placed before it (P4: a pot label is never under a card). They never make the
  // occupancy scale fail, so they are placed once, for the scale finally chosen (L._sidePots(), change 0016).
  L._sidePots = () => {
    const allCards = heroList.concat(downRects, others.map((S) => S.revealRect));
    const onHd = hitsAny(L.headRects, 0), onCards = hitsAny(allCards, 1), onBoard2 = hitsAny([L.boardRect], 0), onPl = hitsAny(plates, 1), onBz = hitsAny(betZones, 0);
    const N = nominalPotLabel(L);
    const lw = N.w * 1.08; // "Side 2 1.25M" is a little wider than "Pot 999,999"
    const zoneAt = (p) => ({ x0: p.x - Math.max(lw / 2, 1.7 * L.chipR), x1: p.x + Math.max(lw / 2, 1.7 * L.chipR), y0: p.y - 2.6 * L.chipR, y1: p.y + L.chipRy + L.chipTh + L.font.label * 0.95 + N.h / 2, p });
    // the pile stays on the felt
    const offFelt = (r) => { const ex = (r.p.x - cx) / (feltRx - 1.2 * L.chipR), ey = (r.p.y - cy) / (feltRy - 1.2 * L.chipR); return ex * ex + ey * ey > 1; };
    const OFFS = [];
    for (const dy of range(-3, 6, 0.5)) for (const dx of sym(7, 0.5)) OFFS.push({ dx, dy, cost: Math.abs(dx) * 0.8 + Math.abs(dy) });
    OFFS.sort((a, b) => a.cost - b.cost);
    L.potSpotsFor = {};
    for (let k = 2; k <= 4; k++) {
      const base = potSpots(L, k, lw + 0.4 * u);
      const placed = [];
      const onPlacedPot = hitsAny(placed, 2);
      let clean = true;
      const spots = base.map((p) => {
        const res = solvePlacement(OFFS, (c) => zoneAt({ x: p.x + c.dx * u, y: p.y + c.dy * u }), [
          onHd,
          onCards,
          (r) => onBoard2(r) || onPlacedPot(r) || offFelt(r),
          onPl,
          (r) => onBz(r) || offCanvas(r),
        ]);
        if (res.mask) clean = false;
        placed.push(res.rect);
        return { x: p.x + res.cand.dx * u, y: p.y + res.cand.dy * u };
      });
      // a crowded full table has no spot clear of every card that MIGHT be shown: keep the classic row there
      // (placePotLabels still keeps each label off the cards actually on the table)
      if (clean) L.potSpotsFor[k] = spots;
    }
  };

  // Empty seats keep a small "Empty seat" plate (lowest priority): hidden when it would cover anything placed.
  const taken = plates.concat(L.headRects, [L.boardRect, L.potZone], heroList, downRects, others.map((S) => S.revealRect),
    occSeats.map((O) => ({ x0: O.stack.x - 1.4 * u * O.k, x1: O.stack.x + 1.4 * u * O.k, y0: O.stack.y - 1.6 * u * O.k, y1: O.stack.y + 0.6 * u * O.k })));
  for (const S of seats) {
    S.plateHidden = !isOcc(S.seat) && taken.some((r) => hitPad(r, plateRect(S.plate, 2), 0));
  }
  return fails;
  } // placeAll

  // ---- 5c. deep poses: every seat's lean lane and hop, clear of everything placed above (change 0016) -------
  L.leanShort = placeLeans(L, seats.filter((S) => isOcc(S.seat)), dealerS, dealerKeep);
  // P1 for everything placed from here on: every head at rest, slumped, leaning to bet (L.keepOuts, change 0014) and
  // along its deep-lean lanes (L.headRects: pot labels, badges, the banner). Elements that exist in one phase only
  // keep off that phase's lanes: bet labels (only while betting) the betting lanes, hand pills (only once cards
  // are shown) the award lanes. A floater keeps off its own seat's lanes (placeFloater; the renderer fades another
  // seat's floater out of the way when a deep lean starts).
  L.keepOuts = L.headRects;
  // the reveal (renderer: the cards slide from the face-down spot to the tabled one in ~0.3 s): a seat whose straight
  // path would pass over a head (its own, mostly) crossfades instead (S.revealCross). Nobody leans in during a
  // reveal: the heads at rest and slumped (players who folded or mucked), and the dealer's
  {
    const still = [];
    for (const S of seats) if (isOcc(S.seat)) still.push(headDisksAt(S, headAt(S, 0)), headDisksAt(S, headAt(S, 1)));
    still.push(headDisksAt(dealerS, headAt(dealerS, 0)), headDisksAt(dealerS, headAt(dealerS, 0, 0.5)));
    for (const S of seats) if (isOcc(S.seat) && !S.hero) S.revealCross = revealCrosses(S, still);
  }
  L.headRects = L.keepOuts.concat(L.betLanes, L.showLanes);
  L.headRectsBet = L.keepOuts.concat(L.betLanes);
  L.headRectsShow = L.keepOuts.concat(L.showLanes);

  L.heroW = hero != null ? seats[hero].heroW : heroW * L.seatK;
  // Draw order for bodies: far (top) first.
  L.depthOrder = seats.slice().sort((a, b) => a.anchor.y - b.anchor.y).map((s) => s.seat);
  // The canvas banner band (level-up, break, bubble, ITM, final table): over the board, clear of every head and
  // occupied plate (F-06).
  L.banner = bannerBand(L);
  // ---- 6. final invariant pass --------------------------------------------------------------------------------
  L.violations = layoutViolations(L);
  return L;
}

/**
 * The bet amount label's reserved slot (layer 5, drawn above the figures): the label part of betZone without the
 * chip pile (the pile is a felt object, under the figures: a leaning head may pass over it).
 */
function betLabelSlot(L, S) {
  return betZone(L, S, S.bet, S.betSide || 0, S.betScale || 1).lab;
}

// Lean lane directions tried (degrees from the inward normal toward the player's own chip stack), most natural
// first: straight in (as before), then over the chips being pushed / raked, then the other way.
const LEAN_TILTS = [0, 15, 30, 45, -15, 60, -30].map((d) => (d * Math.PI) / 180);
const LEAN_STEPS = [0.55, 0.6, 0.65, 0.7, 0.75, 0.8, 0.85, 0.9, 0.95, 1];
const HOP_STEPS = [0.25, 0.5, 0.75, 1];

/**
 * Deep poses (change 0016, owner: "some players don't have heads"): for every occupied seat (and the dealer), the
 * lane its head follows beyond LEAN_KNEE and how deep it may go, so that the head at EVERY lean of a shove / rake /
 * splash and every height of the winner's hop is clear of everything drawn above the figures that can be on the
 * table then: every card (face-down, tabled, the hero's), every name plate, the reserved bet-label slots, the pot
 * label zone, the board, and the other figures' heads. Placed AFTER the cards (they outrank a deep lean, which lasts
 * ~1 s), so nothing placed before can move; everything placed at draw time (pills, labels, floaters, badges, the
 * banner) keeps off the lanes through L.headRects.
 * Two lanes per seat, because what can be on the table differs:
 *   betting (the shove, the splash, counting chips out): only face-down cards (and the hero's) are out;
 *   the award (the winner's rake, then the hop): tabled cards too (anyone may have shown), and face-down ones (a
 *   winner nobody called keeps his cards face down).
 *   S.leanDir / S.leanMax   the betting lane: its direction (unit vector; the first of LEAN_TILTS that reaches the
 *                           full lean, else the deepest) and the effective lean at a raw lean of 1 (0.5..1;
 *                           leanVector maps the raw 0.5..1 onto 0.5..leanMax). Stickman.pose uses it by default.
 *   S.award {leanDir, leanMax} the award lane (the renderer flags the winners while they rake: man.awardPose);
 *   S.hopK     the hop's signed scale (1 = the full hop; a seat with its plate right above its head bobs down);
 *   S.leanRects every lane box of the seat (also pushed into L.headRects).
 * Returns the number of seats whose betting or award lean had to be shortened (debug / tests).
 */
function placeLeans(L, occSeats, dealerS, dealerKeep) {
  // phase: 'bet' = only while betting (bet labels), 'show' = only once cards are shown (tabled cards), else both
  const obs = [];
  for (const S of occSeats) {
    if (S.hero) { if (L.heroCardsRect) obs.push({ seat: S.seat, R: L.heroCardsRect }); }
    else { if (S.cardsRect) obs.push({ seat: S.seat, R: S.cardsRect }); if (S.revealRect) obs.push({ seat: S.seat, R: S.revealRect, phase: 'show' }); }
    obs.push({ seat: S.seat, R: plateRect(S.plate, 1) });
    if (S.betZone) obs.push({ seat: S.seat, R: growRect(betLabelSlot(L, S), 2), phase: 'bet' }); // the drawn label may sit 1-2 px off its slot
    obs.push({ seat: S.seat, R: S.headRect, own: true }); // another figure's head (skipped for the seat itself)
  }
  obs.push({ seat: -1, R: growRect(L.potZone, 2) }, { seat: -1, R: L.boardRect }, { seat: 'dealer', R: dealerKeep, own: true });
  const clearOf = (phase) => (B, seat) => {
    for (const o of obs) if (!(o.own && o.seat === seat) && (!o.phase || o.phase === phase) && rectsOverlap(o.R, B)) return false;
    return true;
  };
  // the dealer's lean (drawing the pot in, dealing) and the winner's hop must be clear in either phase
  const clearBet = clearOf('bet'), clearShow = clearOf('show'), clearAll = (B, seat) => clearBet(B, seat) && clearShow(B, seat);
  let short = 0;
  const betLanes = [], showLanes = [];
  /** The best lane for S against `clear`: {leanDir, leanMax, rects}. */
  const fit = (S, tilts, clear) => {
    const inX = -S.nx, inY = -S.ny;
    // the side of the inward normal where the player's own chips are (the hero's pile is on the left)
    const side = Math.sign((S.stack ? (S.stack.x - S.felt.x) * S.tx + (S.stack.y - S.felt.y) * S.ty : 0)) || -1;
    let best = null;
    for (const th of tilts) {
      const c = Math.cos(th), s = Math.sin(th) * side;
      const T = { ...S, leanDir: { x: inX * c + S.tx * s, y: inY * c + S.ty * s }, leanMax: 1 };
      let lam = LEAN_KNEE;
      for (const l of LEAN_STEPS) { if (!clear(headPoseBox(S, headAt(T, 0, l)), S.seat)) break; lam = l; }
      if (!best || lam > best.leanMax + 1e-9) best = { leanMax: lam, leanDir: T.leanDir };
      if (lam >= 1) break;
    }
    // the lane's head boxes, every 0.1 of effective lean (the box margins cover the steps in between)
    const T = { ...S, ...best }, lam = best.leanMax;
    best.rects = [];
    if (lam > LEAN_KNEE + 1e-9) {
      for (let l = LEAN_KNEE + 0.1; l < lam - 1e-9; l += 0.1) best.rects.push(headPoseBox(S, headAt(T, 0, LEAN_KNEE + ((l - LEAN_KNEE) * (1 - LEAN_KNEE)) / (lam - LEAN_KNEE))));
      best.rects.push(headPoseBox(S, headAt(T, 0, 1))); // the deepest pose (raw lean 1 = leanMax)
    }
    return best;
  };
  for (const S of occSeats) {
    const bet = fit(S, LEAN_TILTS, clearBet), award = fit(S, LEAN_TILTS, clearShow);
    S.leanDir = bet.leanDir; S.leanMax = bet.leanMax;
    S.award = { leanDir: award.leanDir, leanMax: award.leanMax };
    if (bet.leanMax < 1 || award.leanMax < 1) short++;
    // the winner's hop (with the rake's lean dying away, <= 0.3): up if there is room above the head, else a bob
    // down (a plate right above the head: the players behind the table), else as high as it goes
    const hopOk = (k) => { const T = { ...S, hopK: k }; return HOP_STEPS.every((h) => [0, 0.3].every((l) => clearShow(headPoseBox(S, headAt(T, 0, l, h * HOP_PEAK)), S.seat))); };
    let hopK = 0;
    for (const k of [1, 0.8, 0.6, 0.5, -1, -0.8, -0.6, -0.5, 0.4, 0.3, 0.2, 0.1]) if (hopOk(k)) { hopK = k; break; }
    S.hopK = hopK;
    const hops = hopK ? [0, 0.3].map((l) => headPoseBox(S, headAt(S, 0, l, HOP_PEAK))) : [];
    S.betLaneRects = bet.rects;
    S.showLaneRects = award.rects.concat(hops);
    S.leanRects = S.betLaneRects.concat(S.showLaneRects);
    betLanes.push(...S.betLaneRects);
    showLanes.push(...S.showLaneRects);
  }
  // the dealer leans straight down to draw the pot in (lean 1) and to deal (0.5): as deep as is clear
  const D = { ...dealerS, seat: 'dealer', stack: null, felt: dealerS.anchor, tx: 1, ty: 0 };
  const dl = fit(D, [0], clearAll);
  L.dealerLean = { leanMax: dl.leanMax, leanDir: dl.leanDir };
  L.dealerLanes = dl.rects;
  betLanes.push(...dl.rects);
  showLanes.push(...dl.rects);
  L.betLanes = betLanes;   // while betting: shoves, splashes, counting chips out (+ the dealer)
  L.showLanes = showLanes; // once cards are shown: the winner's rake and hop (+ the dealer)
  return short;
}

// samples of the reveal tween (renderer _onReveal: revealP 0 -> 1 in 300 ms, Ease.outBack, overshoots to ~1.1)
const REVEAL_T = (() => { const s = 1.70158, o = []; for (let i = 1; i < 24; i++) { const t = i / 24, v = t - 1; o.push(v * v * ((s + 1) * v + s) + 1); } return o; })();

/**
 * Would seat S's cards, sliding from the face-down spot to the tabled one (the renderer interpolates centre, width
 * and rotation by revealP), pass over any head keep-out (its own included)? Then the renderer crossfades them.
 */
function revealCrosses(S, heads) {
  if (!S.cardsRect || !S.revealRect) return false;
  const a = fanSlots(S.cards, S.smallW, S.cardRot, false), b = fanSlots(S.revealAt, S.revealW, S.cardRot, true);
  // every interpolation value the tween visits (0 .. its overshoot), no further apart than 0.04 b along the path
  const vmax = Math.max(...REVEAL_T), len = Math.hypot(S.revealAt.x - S.cards.x, S.revealAt.y - S.cards.y) * vmax;
  const steps = Math.max(24, Math.ceil(len / (0.04 * S.b)));
  for (let i = 1; i <= steps; i++) {
    const t = (vmax * i) / steps;
    for (let k = 0; k < 2; k++) {
      const c = { x: a[k].x + (b[k].x - a[k].x) * t, y: a[k].y + (b[k].y - a[k].y) * t, w: a[k].w + (b[k].w - a[k].w) * t, rot: a[k].rot + (b[k].rot - a[k].rot) * t };
      const R = slotRect(c);
      for (const h of heads) if (rectsOverlap(R, h.box) && h.disks.some((d) => diskOnCard(d, c))) return true;
    }
  }
  return false;
}

/** A disk {x, y, r} over a card {x, y, w, rot} (w x 1.4 w, rotated)? Exact. */
function diskOnCard(d, c) {
  const co = Math.cos(c.rot), si = Math.sin(c.rot), dx = d.x - c.x, dy = d.y - c.y;
  const lx = dx * co + dy * si, ly = -dx * si + dy * co, hw = c.w / 2, hh = (c.w * CARD_H) / 2;
  const qx = Math.max(Math.abs(lx) - hw, 0), qy = Math.max(Math.abs(ly) - hh, 0);
  return qx * qx + qy * qy < d.r * d.r;
}

/** A head pose for revealCrosses: its keep-out box (quick reject) and the disks drawn (head + look-around, hat). */
function headDisksAt(S, h) {
  const b = S.b, r = h.r;
  return { box: headPoseBox(S, h), disks: [{ x: h.x, y: h.y, r: r + 0.08 * b }, { x: h.x, y: h.y - 0.45 * r, r: 0.95 * r + 0.08 * b }] };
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

/** Placement order rank: a spectator's bottom seat, then the hero's neighbours, then outward (rel 1, n-1, 2, ...). */
function crowdRank(rel, n) {
  if (rel === 0) return 0;
  const d = Math.min(rel, n - rel);
  return d * 2 - (rel <= n - rel ? 1 : 0);
}

/**
 * Place a group of elements of one kind (every seat's face-down cards, or every seat's tabled cards) one at a
 * time, each one an obstacle for the next. placeOne(S, placedRects) returns { res: solvePlacement result, apply }.
 * If some element had to violate a constraint, the group is placed again with the offenders first and the better
 * pass is kept (lexicographically smaller list of violation masks, worst first). Nothing is moved after apply().
 */
function placeGroup(order, placeOne, log = null, tag = '', reorderSoft = 0) {
  const run = (ord) => {
    const placed = [];
    const out = [];
    for (const S of ord) { const r = placeOne(S, placed); r.seat = S.seat; placed.push(r.res.rect); out.push(r); }
    return out;
  };
  const score = (rs) => rs.map((r) => r.res.mask).sort((a, b) => b - a);
  const better = (a, b) => { for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i] < b[i]; return false; };
  let best = run(order);
  const fails = order.filter((S, i) => best[i].res.mask);
  if (fails.length) {
    const again = run(fails.concat(order.filter((S) => !fails.includes(S))));
    if (better(score(again), score(best))) best = again;
  } else if (reorderSoft > 0) {
    // all clean: the seats whose spot reads worst as their own (ownership cost r.own) choose first once more,
    // and the run with the smaller total soft cost is kept (change 0016: a crowded side of the table no longer
    // cascades one seat's hand in front of the next player)
    const soft = (rs) => rs.reduce((a, r) => a + (r.soft || 0), 0);
    const worst = best.filter((r) => (r.own || 0) > reorderSoft).sort((a, b) => b.own - a.own).map((r) => order.find((S) => S.seat === r.seat));
    if (worst.length) {
      const again = run(worst.concat(order.filter((S) => !worst.includes(S))));
      if (!score(again).some((m) => m) && soft(again) < soft(best) - 1e-9) best = again;
    }
  }
  for (const r of best) r.apply();
  if (log) best.forEach((r, i) => { if (r.res.mask) log.push(tag + (r.seat ?? i) + ':' + r.res.mask); });
  return best.reduce((a, r) => a + severity(r.res.mask, r.res.K || 7), 0); // weighted fallbacks
}

/**
 * The candidate grid for a seat at scale k: cards may shrink back toward (never below 80 % of) their size on a
 * full table, so a grown seat can trade some of its growth for a spot near its owner.
 */
const gridCache = new Map();
function gridFor(G, k, base = 0.8, cheapGrowth = true) {
  const kk = Math.max(1, Math.round(k * 20) / 20);
  const minF = Math.min(base, 0.8 / kk) - 1e-9;
  const key = G.id + ':' + kk + ':' + base + ':' + cheapGrowth;
  let g = gridCache.get(key);
  if (!g) {
    // giving back occupancy growth is cheap (a third of the usual price); shrinking below the full-table size
    // costs the full price, so a grown seat keeps its cards near its owner rather than sending them along the rail
    // (the hero's own cards pay the full price: the owner wants them to grow)
    const fBase = cheapGrowth ? 1 / kk : 1;
    g = G.list.filter((c) => c.f >= minF).map((c) => {
      const given = Math.max(0, Math.min(1 - c.f, 1 - fBase)), below = Math.max(0, Math.min(1 - c.f, fBase - c.f));
      return { ...c, cost: c.move + (given / 3 + below) * c.wF };
    });
    g.sort((a, b) => a.cost - b.cost || Math.abs(a.s) - Math.abs(b.s) || a.d - b.d);
    gridCache.set(key, g);
  }
  return g;
}

/**
 * A seat's bet spot: the chip pile (up to ~2.4 chip radii tall) and a nominal amount label ("12.5K") beside it on
 * the side placeBetLabels tries first (toward the table's centre line).
 */
function betZone(L, S, b = S.bet, side = 0, lf = 1) {
  // label: the widest compact amount ("12.5K", "1.25M": 5 characters) at the bet font, beside the pile (side
  // 0 = toward the table's centre line, 1 = the other side; placeBetLabels' first two spots) or under it (2);
  // 1 px of margin all round (the labels keep 1 px off the cards). zone.lab is the label's own slot (the pile is a
  // felt object under the figures; the label is drawn above them).
  const r = L.chipR, lw = 4.2 * L.font.small * lf, lh = (1.45 * L.font.small + 3) * lf;
  let dir = betDir(L, S, b);
  let z;
  if (side === 2 || side === 3) {
    // under the chips (2) or over them (3)
    const hw = Math.max(r * 1.5, lw / 2);
    if (side === 3) {
      z = { x0: b.x - hw - 1, x1: b.x + hw + 1, y0: b.y - r * 2.4 - lh - 2, y1: b.y + L.chipRy + 2 };
      z.lab = { x0: b.x - lw / 2 - 1, x1: b.x + lw / 2 + 1, y0: z.y0, y1: b.y - r * 2.4 };
    } else {
      z = { x0: b.x - hw - 1, x1: b.x + hw + 1, y0: b.y - r * 2.4 - 1, y1: b.y + L.chipRy + 2 + lh + 1 };
      z.lab = { x0: b.x - lw / 2 - 1, x1: b.x + lw / 2 + 1, y0: b.y + L.chipRy + 1, y1: z.y1 };
    }
    return z;
  }
  if (side === 1) dir = -dir;
  z = { x0: b.x - r * 1.5 - (dir < 0 ? lw : 0) - 1, x1: b.x + r * 1.5 + (dir > 0 ? lw : 0) + 1, y0: b.y - r * 2.4 - 1, y1: Math.max(b.y + L.chipRy + 2, b.y + L.chipRy * 0.4 + lh / 2) + 1 };
  const mid = b.y + L.chipRy * 0.4;
  z.lab = dir > 0 ? { x0: b.x + r * 1.5 - 1, x1: z.x1, y0: mid - lh / 2 - 1, y1: mid + lh / 2 + 1 }
    : { x0: z.x0, x1: b.x - r * 1.5 + 1, y0: mid - lh / 2 - 1, y1: mid + lh / 2 + 1 };
  return z;
}

/** The side of the bet pile its label tries first: toward the table's centre line (the hero's: left). */
function betDir(L, S, b = S.bet) {
  return S.hero ? -1 : S.view === 'side' ? (b.x <= L.cx ? 1 : -1) : (b.x < L.cx ? -1 : 1);
}

/**
 * A filter for obstacle lists: keeps the rects (grown by pad) that some candidate of `grid` can touch, from the
 * bounds of the extreme candidates (the grids are boxes in d, s, f). Exact, a speed-up only.
 */
function reachFilter(grid, rectOf, pad) {
  if (!grid.ext) {
    // the grids are cached (gridFor): their extremes once
    let d0 = Infinity, d1 = -Infinity, s0 = Infinity, s1 = -Infinity, f1 = -Infinity;
    for (const c of grid) { if (c.d < d0) d0 = c.d; if (c.d > d1) d1 = c.d; if (c.s < s0) s0 = c.s; if (c.s > s1) s1 = c.s; if (c.f > f1) f1 = c.f; }
    grid.ext = { ds: [d0, d1], ss: [s0, s1], f: f1 };
  }
  const { ds, ss, f } = grid.ext;
  let R = null;
  for (const d of ds) for (const s of ss) { const q = rectOf({ d, s, f }); R = R ? unionRect(R, q) : q; }
  R = growRect(R, pad + 1);
  return (list) => list.filter((q) => q && rectsOverlap(q, R));
}

/**
 * rectOf for a seat's two cards on a candidate grid: the AABB of the fan at the candidate's spot, from extents
 * precomputed per size factor (the fan's rotation is fixed per seat), so a solve allocates one rect per candidate
 * (change 0016: the soft costs make the solver look at more candidates).
 */
function fanRectFn(S, p0, uk, w0, revealed) {
  const ext = new Map();
  const ax = (-S.nx) * uk, ay = (-S.ny) * uk, bx = S.tx * uk, by = S.ty * uk;
  return (c) => {
    let e = ext.get(c.f);
    if (!e) { const R = slotsRect(fanSlots({ x: 0, y: 0 }, w0 * c.f, S.cardRot, revealed)); e = { x0: R.x0, x1: R.x1, y0: R.y0, y1: R.y1 }; ext.set(c.f, e); }
    const x = p0.x + ax * c.d + bx * c.s, y = p0.y + ay * c.d + by * c.s;
    return { x0: x + e.x0, x1: x + e.x1, y0: y + e.y0, y1: y + e.y1 };
  };
}

/** A point in seat S's frame: p0 moved c.d u inward (toward the felt centre) and c.s u along the rail. */
function frameAt(S, p0, c, u) {
  return { x: p0.x + (-S.nx * c.d + S.tx * c.s) * u, y: p0.y + (-S.ny * c.d + S.ty * c.s) * u };
}

/**
 * Name plates of the occupied seats (layer 4, drawn over the figures): each takes the first of its candidate spots
 * that is inside the canvas, off every occupied head (P1) and apart from the plates placed before it (P5).
 *   front view: above the head (nominal), else beside the head (outward, then inward);
 *   side / back view: under the hips / the chair back (nominal), else slid sideways or down a little.
 * Returns the number of plates that found no valid spot (they keep the nominal one).
 */
function placePlates(seats, isOcc, W, H, cx, dealerKeep, board, avoid = []) {
  const occ = seats.filter((S) => isOcc(S.seat)).sort((a, b) => a.rel - b.rel);
  const heads = occ.map((S) => S.headRect).concat([dealerKeep]);
  const placed = [];
  let fails = 0;
  for (const S of occ) {
    const P = S.plate, pw = P.w, ph = P.h, b = S.b;
    const cands = [{ x: P.x, y: P.y }];
    if (S.view === 'front') {
      const out = Math.sign(S.head.x - cx) || -1;
      for (const d of [out, -out]) for (const dy of [-0.35, 0.25]) cands.push({ x: S.head.x + d * (0.75 * b + pw / 2 + 3), y: S.head.y + dy * b });
      // last: a name card on the felt in front of the player (no room above or beside the head at a big scale)
      cands.push({ x: S.anchor.x, y: S.anchor.y + ph / 2 + 2 });
    } else {
      // slide up over the seat's own hips / legs, down, or sideways (crowded portrait sides: 10 seats on a tablet)
      for (const dy of [-0.4, -0.8, 0.5, -1.2, 0.9]) cands.push({ x: P.x, y: P.y + dy * ph });
      for (const d of [1, -1]) for (const dy of [0, -0.6, 0.5]) cands.push({ x: P.x + d * pw * 0.3, y: P.y + dy * ph });
    }
    let ok = null;
    for (const c of cands) {
      const x = clamp(c.x, pw / 2 + 2, W - pw / 2 - 2), y = clamp(c.y, ph / 2 + 2, H - ph / 2 - 2);
      const r = { x0: x - pw / 2, x1: x + pw / 2, y0: y - ph / 2, y1: y + ph / 2 };
      // off every head (P1), off the board (plates are drawn over the felt: P4) and apart from the other plates
      if (heads.some((h) => rectsOverlap(r, h)) || rectsOverlap(r, board) || avoid.some((a) => rectsOverlap(r, a)) || placed.some((q) => hitPad(q, r, 3))) continue;
      ok = { x, y, r };
      break;
    }
    if (!ok) { fails++; placed.push(plateRect(P, 0)); continue; }
    S.plate = { x: ok.x, y: ok.y, w: pw, h: ph };
    S.label = { x: ok.x, y: ok.y - ph / 2 };
    placed.push(ok.r);
  }
  return fails;
}

/** Nominal pot-label size (the widest realistic label, "Pot 999,999") and the "total 999K" line under it. */
function nominalPotLabel(L) {
  const f = L.font.label, s = L.font.small;
  return { w: 7.8 * f, h: f * 1.43 + 4, tw: 6.6 * s, th: s * 1.3 + 4 };
}

/** The main pot's amount label + the "total" line, at the nominal size, on `side` of the pile (P4). */
function potZoneRect(L, side = 'below', f = 1) {
  const N = nominalPotLabel(L);
  const spots = potSpots(L, 1);
  let r = null;
  for (const R of potLabelRects(L, spots, [{ w: N.w * f, h: N.h * f }], { w: N.tw * f, h: N.th * f }, side)) r = r ? unionRect(r, R) : R;
  return r;
}

/**
 * Pot amount labels (layer 5) for pot piles at `spots`, on `side` of each pile (L.potLabelSide: 'below' normally;
 * 'above' / 'right' / 'left' when the hero's cards need the space below the pot). With `total` ({w, h}) a compact
 * "total 1,720" line goes under the lowest label (over the highest one for 'above'). Returns the rects in order
 * (labels, then the total line). Pure: the renderer draws exactly these rects.
 */
export function potLabelRects(L, spots, sizes, total = null, side = L.potLabelSide || 'below') {
  const out = [];
  let ext = null; // the label the total line attaches to
  const below = side === 'below' || side === 'belowL' || side === 'belowR';
  const vertical = below || side === 'above';
  spots.forEach((p, i) => {
    const s = sizes[i] || sizes[0];
    let x = p.x, y;
    if (side === 'above') y = p.y - L.chipR * 2.2 - s.h / 2;
    else if (!vertical) { x = p.x + (side === 'right' ? 1 : -1) * (L.chipR * 2.6 + s.w / 2); y = p.y - L.chipRy; }
    else {
      y = p.y + L.chipRy + L.chipTh + L.font.label * 0.95;
      if (side === 'belowL') x = p.x - s.w / 2 + L.chipR; else if (side === 'belowR') x = p.x + s.w / 2 - L.chipR;
    }
    x = clamp(x, s.w / 2 + 2, L.W - s.w / 2 - 2);
    out.push(boxAt(x, y, s.w, s.h));
    if (!ext || (side === 'above' ? y < ext.y : y > ext.y) || (y === ext.y && i === 0)) ext = { x: spots.length > 1 && !L.potSide && vertical ? L.pot.x : x, y, h: s.h };
  });
  if (total && ext) {
    const off = (ext.h + total.h) / 2; // touching the label (it used to tuck 1 px under it)
    const y = side === 'above' ? ext.y - off : ext.y + off;
    out.push(boxAt(clamp(ext.x, total.w / 2 + 2, L.W - total.w / 2 - 2), y, total.w, total.h));
  }
  return out;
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
  // 2-4 pots: the spots computeLayout placed clear of every card, head, plate and bet (step 5b)
  if (L.potSpotsFor && L.potSpotsFor[k]) return L.potSpotsFor[k].map((p) => ({ x: p.x, y: p.y }));
  const sp = Math.max(L.potSpacing, minSpacing);
  if (L.potSide) {
    const rowH = 2.5 * L.u * (L.scale || 1); // labels and chips grow with the occupancy scale: so do the rows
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
    out.push({ x: L.pot.x + (c - (inRow - 1) / 2) * sp, y: L.pot.y + r * (L.portrait ? 2.15 : 2.4) * L.u * (L.scale || 1) });
  }
  return out;
}

/** Slot positions for a seat's two hole cards (centre + rotation), small (opponent) or hero size. */
export function cardSlots(L, s, revealed) {
  const S = L.seats[s];
  if (!S) return null;
  if (S.hero) return heroSlots(S.cards, S.heroW || L.heroW);
  const w = revealed ? (S.revealW || L.revealW) : (S.smallW || L.smallW);
  return fanSlots(revealed ? S.revealAt : S.cards, w, S.cardRot, revealed);
}

/** Keep-out rects the hero's cards must avoid: the other seats' plates plus the floater band above them. */
export function heroCardKeepOuts(seats, u) {
  const out = [];
  for (const S of seats) {
    if (S.hero) { out.push(S.headRect); continue; }
    if (S.plateHidden) continue;
    const r = plateRect(S.plate, 3);
    r.y0 -= 1.0 * u * (S.k || 1); // action floaters ("FOLD", "RAISE TO ...") pop just above the plate
    out.push(r);
  }
  return out;
}

// ---------------------------------------------------------------------------------------------------------------
// Final invariant pass (also used by the tests)
// ---------------------------------------------------------------------------------------------------------------

/**
 * Check the layout's own model of every invariant that does not depend on what is currently drawn. Returns a list
 * of human-readable violations (empty = all invariants hold).
 */
export function layoutViolations(L) {
  const out = [];
  const occ = L.seats.filter((S) => L.occupied.includes(S.seat));
  const cards = [];
  for (const S of occ) {
    if (S.hero) { if (L.heroCardsRect) cards.push({ S, kind: 'hero', R: L.heroCardsRect }); continue; }
    cards.push({ S, kind: 'down', R: S.cardsRect }, { S, kind: 'tabled', R: S.revealRect });
  }
  // tabled cards are only out once cards are shown: they keep off the heads' award lanes, not the betting ones
  const showHeads = L.headRectsShow || L.headRects;
  for (const c of cards) {
    if (!c.R) continue;
    for (const h of c.kind === 'tabled' ? showHeads : L.headRects) if (rectsOverlap(c.R, h)) { out.push(`P1 seat ${c.S.seat} ${c.kind} cards on a head`); break; }
  }
  for (const S of occ) for (const h of L.headRects) if (rectsOverlap(plateRect(S.plate, 0), h)) { out.push(`P1 plate ${S.seat} on a head`); break; }
  for (const S of occ) if (rectsOverlap(plateRect(S.plate, 0), L.boardRect)) out.push(`P4 plate ${S.seat} on the board`);
  for (let i = 0; i < occ.length; i++) for (let j = i + 1; j < occ.length; j++) if (rectsOverlap(plateRect(occ[i].plate, 1), plateRect(occ[j].plate, 1))) out.push(`P5 plates ${occ[i].seat} and ${occ[j].seat} overlap`);
  const tabled = cards.filter((c) => c.kind === 'tabled');
  if (L.heroCardsRect) for (const t of tabled) if (rectsOverlap(t.R, L.heroCardsRect)) out.push(`P2 seat ${t.S.seat} tabled cards on the hero's cards`);
  for (let i = 0; i < tabled.length; i++) for (let j = i + 1; j < tabled.length; j++) if (rectsOverlap(tabled[i].R, tabled[j].R)) out.push(`P3 seats ${tabled[i].S.seat} and ${tabled[j].S.seat} tabled cards overlap`);
  for (const c of cards) if (c.R && (rectsOverlap(c.R, L.boardRect) || rectsOverlap(c.R, L.potZone))) out.push(`P4 seat ${c.S.seat} ${c.kind} cards on the board / pot`);
  for (const c of cards) if (c.R && !inCanvas(c.R, L.W, L.H, 0)) out.push(`P7 seat ${c.S.seat} ${c.kind} cards off the canvas`);
  return out;
}

// ---------------------------------------------------------------------------------------------------------------
// Draw-time placements (sizes known only when drawn). All pure; the renderer passes what is on the table now.
// ---------------------------------------------------------------------------------------------------------------

/**
 * The cards on the table now, as obstacle rects for the draw-time placements (the layout's final card rects, so
 * labels do not jump while cards fly). states: [{ seat, cards: 'none' | 'down' | 'shown' }] (the hero's seat:
 * any state but 'none' means the hero's cards are out).
 * Returns { shown: [{seat, R}], down: [{seat, R}], hero: R | null, all: [R] }.
 */
export function tableCards(L, states) {
  const out = { shown: [], down: [], hero: null, all: [] };
  for (const st of states) {
    const S = L.seats[st.seat];
    if (!S || !st.cards || st.cards === 'none') continue;
    if (S.hero) { if (L.heroCardsRect) { out.hero = L.heroCardsRect; out.all.push(out.hero); } continue; }
    const R = st.cards === 'shown' ? S.revealRect : S.cardsRect;
    if (!R) continue;
    (st.cards === 'shown' ? out.shown : out.down).push({ seat: st.seat, R });
    out.all.push(R);
  }
  return out;
}

/** Occupied seats' plate rects (layer 4). */
function occPlates(L, pad = 1) {
  return L.seats.filter((S) => L.occupied.includes(S.seat)).map((S) => ({ seat: S.seat, R: plateRect(S.plate, pad) }));
}

const anyHit = (list, r, pad = 0) => { for (const q of list) if (q && hitPad(q, r, pad)) return true; return false; };

// ring of candidate offsets around an anchor box: [dirX, dirY] in {-1, 0, 1}, preferred directions first
const RING = [[0, -1], [0, 1], [-1, 0], [1, 0], [-1, -1], [1, -1], [-1, 1], [1, 1]];

/**
 * Candidates for a w x h box beside the anchor rect A: on each side of A (in the order of `dirs`), slid along
 * that side, at increasing gaps, at decreasing scales. Each candidate {x, y, f, cost}.
 */
function besideCands(A, w, h, dirs, u, { steps = [0, 0.5, 1, 1.6, 2.4, 3.4, 4.6, 6], fs = [1, 0.9, 0.82, 0.75], g = 2 } = {}) {
  const out = [];
  const acx = (A.x0 + A.x1) / 2, acy = (A.y0 + A.y1) / 2;
  dirs.forEach(([dx, dy], di) => {
    for (const st of steps) {
      for (const f of fs) {
        const ww = w * f, hh = h * f;
        const slides = dx === 0 ? [0, -0.25, 0.25, -0.5, 0.5, -0.8, 0.8, -1.1, 1.1] : dy === 0 ? [0, -0.5, 0.5, -1, 1, -1.6, 1.6] : [0];
        slides.forEach((sl, si) => {
          let x = acx, y = acy;
          if (dx < 0) x = A.x0 - g - ww / 2 - st * u; else if (dx > 0) x = A.x1 + g + ww / 2 + st * u;
          if (dy < 0) y = A.y0 - g - hh / 2 - st * u; else if (dy > 0) y = A.y1 + g + hh / 2 + st * u;
          if (dx === 0) x += sl * ww; else if (dy === 0) y += sl * hh;
          out.push({ x, y, f, cost: di * 0.6 + st + si * 0.25 + (1 - f) * 10 });
        });
      }
    }
  });
  out.sort((a, b) => a.cost - b.cost);
  return out;
}

/**
 * Hand-name pills (layer 8, P5): never over a head, the hero's cards, any shown cards, the board, a pot label,
 * a name plate or another pill; inside the canvas; beside the seat's own cards (above them for the hero and the
 * players in front of / beside the table, below for the players behind it), shrinking to 82 % if needed. Then
 * (change 0016, lowest priority) where it reads as the owner's (P8) and off other players' chip stacks (P9).
 *   reqs: [{ seat, w, h, alt?: {w, h} }] in draw order (the pill sprite size at scale 1; alt = the abbreviated text);
 *   vis:  { shown: [{seat, R}] tabled card rects on the table now, down: [{seat, R}] face-down rects,
 *           hero: rect|null the hero's cards if dealt, potLabels: [R], betLabels: [R], board: bool,
 *           stacks: [{seat, R}] the chip stacks as drawn }
 * Returns [{ seat, x, y, scale, R }].
 */
export function placeHandPills(L, reqs, vis = {}) {
  const u = L.u;
  const placed = [];
  const out = [];
  const shown = (vis.shown || []).map((c) => c.R);
  const down = (vis.down || []).map((c) => c.R);
  const heroR = vis.hero ? [vis.hero] : [];
  const plates = occPlates(L, 1).map((p) => p.R);
  const centre = [vis.board === false ? null : L.boardRect, ...(vis.potLabels || [])].filter(Boolean);
  const heads = L.headRectsShow || L.headRects;
  const stacks = vis.stacks || []; // [{seat, R}] the chip stacks as drawn
  const occS = L.seats.filter((S) => L.occupied.includes(S.seat));
  for (const q of reqs) {
    const S = L.seats[q.seat];
    if (!S) continue;
    const own = S.hero ? (vis.hero || L.heroCardsRect) : ((vis.shown || []).find((c) => c.seat === q.seat) || {}).R || S.revealRect;
    if (!own) continue;
    const pref = S.hero || S.view !== 'front' ? [[0, -1], [0, 1]] : [[0, 1], [0, -1]];
    const toward = (S.hero ? -1 : -Math.sign(S.nx) || 1);
    const dirs = pref.concat([[toward, 0], [-toward, 0]], RING.filter(([a, b]) => a !== 0 && b !== 0));
    // change 0016 ("whose shown hand is whose"), below every rule of 0014:
    //   P8 the pill reads as its owner's: not nearer another player's figure than its owner's, and not right
    //      against another player's name plate (it read as that player's subtitle);
    //   P9 not over another player's chip stack.
    const otherPlates = occPlates(L, 1).filter((p) => p.seat !== q.seat).map((p) => growRect(p.R, 0.4 * u, 0.25 * u));
    const otherStacks = stacks.filter((s) => s.seat !== q.seat).map((s) => s.R);
    const cons = [
      (r) => anyHit(heads, r),                  // P1 heads (and their award-phase lanes: pills exist only then)
      (r) => anyHit(heroR, r, 1),               // P2 the hero's cards
      (r) => anyHit(shown, r, 1),               // P3 shown cards (incl. this seat's own)
      (r) => anyHit(centre, r, 1),              // P4 board, pot labels
      (r) => anyHit(plates, r) || anyHit(placed, r, 1), // P5 plates, other pills
      (r) => anyHit(down, r) || anyHit(vis.betLabels || [], r), // P6 face-down cards, bet labels
      (r) => !inCanvas(r, L.W, L.H, 2),         // P7
      // P8 (the hero's pill belongs with the hero's big cards, wherever they are: only the plate part)
      (r) => (!S.hero && ownershipPenalty(S, occS, (r.x0 + r.x1) / 2, (r.y0 + r.y1) / 2, u, 0, Infinity) > 0) || anyHit(otherPlates, r),
      (r) => anyHit(otherStacks, r, -1),        // P9
    ];
    // every candidate is slid inside the canvas (a pill near the edge moves in rather than out); the full text
    // first (down to 82 %), then the abbreviated text ("Pair 7s, A") if the full one cannot go anywhere clean (the
    // abbreviation is for the rules of 0014 only: P8 / P9 alone never shorten a hand name)
    const solve = (w, h) => solvePlacement(besideCands(own, w, h, dirs, u), (c) => clampBox(L, c.x, c.y, w * c.f, h * c.f, 3), cons);
    let res = solve(q.w, q.h), alt = false;
    if (res.mask >> 2 && q.alt) {
      const r2 = solve(q.alt.w, q.alt.h);
      if (r2.mask >> 2 < res.mask >> 2) { res = r2; alt = true; }
    }
    const c = res.cand, R = res.rect;
    placed.push(R);
    out.push({ seat: q.seat, x: (R.x0 + R.x1) / 2, y: (R.y0 + R.y1) / 2, scale: c.f, alt, R, mask: res.mask });
  }
  return out;
}

/** A w x h box centred at (x, y), slid inside the canvas with margin m. */
function clampBox(L, x, y, w, h, m = 2) {
  return boxAt(clamp(x, w / 2 + m, L.W - w / 2 - m), clamp(y, h / 2 + m, L.H - h / 2 - m), w, h);
}

/**
 * Bet amount labels (layer 5, P6): beside the bet pile (toward the table's centre line first, then the other
 * side, below, above, then further out), never under any card (drawn later), never over a head, a plate, the
 * board, a pot label or another bet label; inside the canvas.
 *   reqs: [{ seat, w, h, ext: {l, r, t} }] (the pile's extent left / right / up from the bet spot; optional)
 *   vis:  { cards: [R] every card rect on the table now, potLabels: [R] }
 * Returns [{ seat, x, y, R }].
 */
export function placeBetLabels(L, reqs, vis = {}) {
  const u = L.u;
  const out = [];
  const placed = [];
  const cards = vis.cards || [];
  const pots = vis.potLabels || [];
  const plates = occPlates(L, 1).map((p) => p.R);
  const heads = L.headRectsBet || L.headRects; // bet labels are out only while betting: the betting lanes
  for (const q of reqs) {
    const S = L.seats[q.seat];
    if (!S) continue;
    const e = q.ext || { l: L.chipR, r: L.chipR, t: L.chipR };
    const bx = S.bet.x, by = S.bet.y;
    const dir = betDir(L, S);
    const mid = by + L.chipRy * 0.4;
    const cands = [];
    // the side and size the layout reserved for this label first (S.betSide: 0 toward the centre line, 1 the
    // other side, 2 under the chips, 3 over them; S.betScale: 1 or 0.8 on crowded small tables)
    const pc = [[0, 0.5, 1, 1.5], [0.5, 0, 1, 1.5], [1, 1.5, 0, 2], [1, 1.5, 2, 0]][S.betSide || 0];
    for (const f of [1, 0.8]) {
      const w = q.w * f, h = q.h * f, fc = (S.betScale || 1) === f ? 0 : 1.2;
      const sideX = (d) => bx + d * ((d > 0 ? e.r : e.l) + w / 2 - 1);
      const yBelow = by + L.chipRy + h / 2 + 1, yAbove = by - e.t - h / 2 - 1;
      const add = (x, y, cost) => cands.push({ x, y, f, cost: cost + fc });
      [0, 0.4, 0.9, 1.5, 2.2, 3].forEach((st, si) => {
        const o = st * u;
        add(sideX(dir) + dir * o, mid, si + pc[0]);
        add(sideX(-dir) - dir * o, mid, si + pc[1]);
        add(bx, yBelow + o, si + pc[2]);
        add(bx, yAbove - o, si + pc[3]);
        for (const dy of [-1, 1]) { add(sideX(dir) + dir * o, mid + dy * h, si + 2); add(sideX(-dir) - dir * o, mid + dy * h, si + 2.5); }
        for (const dx of [-0.5, 0.5]) { add(bx + dx * w, yBelow + o, si + 3); add(bx + dx * w, yAbove - o, si + 3.5); }
      });
    }
    cands.sort((a, b) => a.cost - b.cost);
    const res = solvePlacement(cands, (c) => clampBox(L, c.x, c.y, q.w * c.f, q.h * c.f, 2), [
      (r) => anyHit(heads, r),                       // P1
      (r) => anyHit(cards, r, 1),                    // P2/P3/P6: under no card (hero, shown or face-down)
      (r) => anyHit(pots, r, 1) || anyHit([L.boardRect], r), // P4
      (r) => anyHit(plates, r) || anyHit(placed, r, 1), // P5
      (r) => !inCanvas(r, L.W, L.H, 2),              // P7
    ]);
    const R = res.rect;
    placed.push(R);
    out.push({ seat: q.seat, x: (R.x0 + R.x1) / 2, y: (R.y0 + R.y1) / 2, scale: res.cand.f, R, mask: res.mask });
  }
  return out;
}

const POT_SIDES = ['below', 'belowL', 'belowR', 'above', 'right', 'left'];

/**
 * Pot labels (layer 5): on the layout's side of each pot pile (L.potLabelSide, chosen with the hero's cards);
 * if a card, a head, the board or another pot label is there (3+ pots), on another side of the pile, then a
 * little further out. The "total" line goes next to the lowest label (the highest for 'above'), else beside it.
 *   spots: pile positions; sizes: [{w, h}] per label; total: {w, h} | null; vis: { cards: [R] }
 * Returns { labels: [{x, y, R}], total: {x, y, R} | null }.
 */
export function placePotLabels(L, spots, sizes, total, vis = {}) {
  const side0 = L.potLabelSide || 'below';
  const cards = vis.cards || [];
  const labels = [];
  const taken = [];
  const plates = occPlates(L, 0).map((p) => p.R);
  const cons = (extra) => [
    (r) => anyHit(L.headRects, r),
    (r) => anyHit(cards, r, 1),
    (r) => anyHit(taken, r, 0) || anyHit([L.boardRect], r) || anyHit(extra, r, 1), // touching is fine (the "total" line sits right under its label)
    (r) => anyHit(plates, r),
    (r) => !inCanvas(r, L.W, L.H, 2),
  ];
  spots.forEach((p, i) => {
    const s = sizes[i] || sizes[0];
    const cands = [];
    for (const f of [1, 0.85, 0.72]) {
      const fs = { w: s.w * f, h: s.h * f }, fc = (1 - f) * 20;
      [side0, ...POT_SIDES.filter((x) => x !== side0)].forEach((side, si) => {
        const R = potLabelRects(L, [p], [fs], null, side)[0];
        for (const [k, d] of [[0, 0], [1, 0.6], [2, 1.2], [3, 2]]) {
          const dy = side === 'above' ? -d : side === 'right' || side === 'left' ? 0 : d;
          const dx = side === 'right' ? d : side === 'left' ? -d : 0;
          cands.push({ x: (R.x0 + R.x1) / 2 + dx * L.u, y: (R.y0 + R.y1) / 2 + dy * L.u, f, cost: si + k * 1.5 + fc });
        }
      });
      // further around the pile
      for (const r of [2.6, 3.6, 4.8, 6.2, 7.6]) for (const [dx, dy] of RING.concat([[0.5, -1], [-0.5, -1], [0.5, 1], [-0.5, 1], [1, -0.5], [-1, -0.5], [1, 0.5], [-1, 0.5]])) cands.push({ x: p.x + dx * (r * L.u + fs.w * 0.3), y: p.y + dy * r * L.u, f, cost: 8 + r + fc });
    }
    cands.sort((a, b) => a.cost - b.cost);
    const res = solvePlacement(cands, (c) => clampBox(L, c.x, c.y, s.w * c.f, s.h * c.f, 2), cons([]));
    taken.push(res.rect);
    labels.push({ x: (res.rect.x0 + res.rect.x1) / 2, y: (res.rect.y0 + res.rect.y1) / 2, scale: res.cand.f, R: res.rect, mask: res.mask });
  });
  let tot = null;
  if (total && labels.length) {
    // next to the lowest label (the highest one for 'above'), which may have moved
    const ext = labels.reduce((a, l) => (side0 === 'above' ? l.y < a.y : l.y > a.y) ? l : a, labels[0]);
    const lh = ext.R.y1 - ext.R.y0, off = (lh + total.h) / 2;
    const x = spots.length > 1 && !L.potSide && (side0 !== 'right' && side0 !== 'left') ? L.pot.x : ext.x;
    const cands = [
      { x, y: side0 === 'above' ? ext.y - off : ext.y + off, f: 1, cost: 0 },
      { x, y: side0 === 'above' ? ext.y + off : ext.y - off, f: 1, cost: 1 },
      { x: ext.R.x1 + 2 + total.w / 2, y: ext.y, f: 1, cost: 2 },
      { x: ext.R.x0 - 2 - total.w / 2, y: ext.y, f: 1, cost: 2.5 },
      { x, y: (side0 === 'above' ? ext.y - off : ext.y + off) + 0.6 * L.u, f: 1, cost: 3 },
    ];
    for (const f of [1, 0.85]) for (const r of [1.6, 2.6, 3.6]) for (const [dx, dy] of RING) cands.push({ x: ext.x + dx * (r * L.u + total.w * 0.4), y: ext.y + dy * r * L.u, f, cost: 5 + r + (1 - f) * 20 });
    cands.sort((a, b) => a.cost - b.cost);
    const res = solvePlacement(cands, (c) => clampBox(L, c.x, c.y, total.w * c.f, total.h * c.f, 2), cons([]));
    tot = { x: (res.rect.x0 + res.rect.x1) / 2, y: (res.rect.y0 + res.rect.y1) / 2, scale: res.cand.f, R: res.rect, mask: res.mask };
  }
  return { labels, total: tot };
}

/**
 * Action floater ("FOLD", "RAISE TO 1,200", layer 9) for seat s: a w x h pill that rises by `rise` px. Above the
 * seat's plate (behind-the-table players: their plate is above the head), above the head for players seen from
 * behind, otherwise below / beside the plate; never over a head, the hero's cards (their zone, dealt or not) or
 * another plate. Returns {x, y} (the centre at the start of the rise) and R (the rect swept by the rise).
 */
export function placeFloater(L, s, w, h, rise = 0, avoid = []) {
  const S = L.seats[s];
  if (!S) return null;
  const P = S.plate, u = L.u;
  const heroR = L.heroCardsRect ? [L.heroCardsRect] : [];
  // every head at rest / slumped / leaning to bet, the dealer's lean, and this seat's own deep lanes (it is the
  // one acting: "ALL IN", "+12,500"); another seat that leans deep later fades this floater out of its lane
  // (renderer _clearLane)
  const heads = L.keepOuts ? L.keepOuts.concat(L.dealerLanes || [], S.leanRects || []) : L.headRects;
  const plates = occPlates(L, 1).map((p) => p.R);
  const cands = [];
  const HR = S.headRect, hy = (HR.y0 + HR.y1) / 2, uk = u * (S.k || 1);
  for (const f of [1, 0.85]) {
    const ww = w * f, hh = h * f, fc = (1 - f) * 12;
    const add = (x, y, cost) => cands.push({ x, y, f, cost: cost + fc });
    add(P.x, P.y - P.h / 2 - hh / 2 - 1, 0);
    if (S.view === 'back') add(S.head.x, HR.y0 - hh / 2 - 1, 0.5);
    add(P.x, P.y + P.h / 2 + hh / 2 + 1 + rise, 1);
    for (const d of [1, -1]) {
      add(P.x + d * (P.w / 2 + ww / 2 + 2), P.y - rise / 2, 1.5);
      // beside the head (the hero's plate is at the bottom edge, its head and cards above it)
      add(d > 0 ? HR.x1 + 2 + ww / 2 : HR.x0 - 2 - ww / 2, hy, 1.8);
    }
    if (S.hero && L.heroCardsRect) add((L.heroCardsRect.x0 + L.heroCardsRect.x1) / 2, L.heroCardsRect.y0 - hh / 2 - 2, 2);
    for (const st of [0.6, 1.2, 2, 3]) {
      add(P.x, P.y - P.h / 2 - hh / 2 - 1 - st * u, 2 + st);
      for (const d of [1, -1]) {
        add(P.x + d * (P.w / 2 + ww / 2 + 2 + st * u), P.y - rise / 2, 2.5 + st);
        add((d > 0 ? HR.x1 + 2 + ww / 2 : HR.x0 - 2 - ww / 2) + d * st * u, hy, 2.8 + st);
        add(S.head.x + d * st * u, HR.y0 - hh / 2 - 1 - st * u * 0.5, 3 + st);
      }
    }
    // toward the felt, between the player and the table centre (crowded portrait tables)
    for (const d of [0.5, 1.5, 2.5, 3.5, 4.5, 5.5]) {
      for (const t of [0, -1.2, 1.2, -2.4, 2.4]) add(S.felt.x + (-S.nx * d + S.tx * t) * uk, S.felt.y + (-S.ny * d + S.ty * t) * uk, 4 + d + Math.abs(t) * 0.5);
    }
  }
  cands.sort((a, b) => a.cost - b.cost);
  const rectOf = (c) => {
    const ww = w * c.f, hh = h * c.f;
    const x = clamp(c.x, ww / 2 + 3, L.W - ww / 2 - 3), y = clamp(c.y, hh / 2 + rise + 3, L.H - hh / 2 - 3);
    return { x0: x - ww / 2, x1: x + ww / 2, y0: y - hh / 2 - rise, y1: y + hh / 2 };
  };
  const res = solvePlacement(cands, rectOf, [
    (r) => anyHit(heads, r),
    (r) => anyHit(heroR, r, 1),
    (r) => anyHit(plates, r),
    // change 0016: where it can, off what else is on the table now (the renderer passes the hand pills and the
    // shown cards: a winner's "+12,500" kept off his own hop path landed on the next player's pill)
    (r) => anyHit(avoid, r, 1),
    (r) => !inCanvas(r, L.W, L.H, 2),
  ]);
  const hh = h * res.cand.f;
  return { x: (res.rect.x0 + res.rect.x1) / 2, y: res.rect.y1 - hh / 2, scale: res.cand.f, R: res.rect, mask: res.mask };
}

/**
 * The ALL IN badge (layer 9) of seat s, a w x h pill: above the right end of the plate (not over the name), else
 * above its left end, beside the plate, or below it; never over a head, the hero's cards or another plate.
 */
export function placeBadge(L, s, w, h) {
  const S = L.seats[s];
  if (!S) return null;
  const P = S.plate;
  const heroR = L.heroCardsRect ? [L.heroCardsRect] : [];
  const plates = occPlates(L, 0).filter((p) => p.seat !== s).map((p) => p.R);
  const top = P.y - P.h / 2 - h / 2 + 2, bot = P.y + P.h / 2 + h / 2 - 2;
  const cands = [
    { x: P.x + P.w / 2 - w / 2, y: top, cost: 0 },
    { x: P.x - P.w / 2 + w / 2, y: top, cost: 1 },
    { x: P.x + P.w / 2 + w / 2 - 2, y: P.y, cost: 2 },
    { x: P.x - P.w / 2 - w / 2 + 2, y: P.y, cost: 2.5 },
    { x: P.x + P.w / 2 - w / 2, y: bot, cost: 3 },
    { x: P.x - P.w / 2 + w / 2, y: bot, cost: 3.5 },
  ];
  const res = solvePlacement(cands, (c) => boxAt(clamp(c.x, w / 2 + 1, L.W - w / 2 - 1), c.y, w, h), [
    (r) => anyHit(L.headRects, r),
    (r) => anyHit(heroR, r, 1),
    (r) => anyHit(plates, r),
    (r) => !inCanvas(r, L.W, L.H, 0),
  ]);
  return { x: (res.rect.x0 + res.rect.x1) / 2, y: (res.rect.y0 + res.rect.y1) / 2, R: res.rect, mask: res.mask };
}

/**
 * The canvas banner band (level-up, break, bubble, ITM, final table, layer 9): centred over the board, as wide as
 * min(1.7 felt radius, 86 % of the canvas) but narrowed (then moved along the felt's vertical axis) until it
 * covers no head, no occupied plate and not the hero's cards (F-06). The text scales down to fit the band.
 */
function bannerBand(L) {
  const u = L.u;
  const h = L.font.big * 2.5;
  const plates = occPlates(L, 1).map((p) => p.R);
  const heroR = L.heroCardsRect ? [L.heroCardsRect] : [];
  const w0 = Math.min(L.feltRx * 1.7, L.W * 0.86);
  const yb = (L.boardRect.y0 + L.boardRect.y1) / 2;
  const cands = [];
  for (const dy of [0, -0.6, 0.6, -1.2, 1.2, -2, 2, -3, 3]) {
    for (const f of [1, 0.9, 0.8, 0.7, 0.6, 0.5]) cands.push({ y: yb + dy * u, w: w0 * f, cost: Math.abs(dy) * 0.4 + (1 - f) * 2 });
  }
  cands.sort((a, b) => a.cost - b.cost);
  const res = solvePlacement(cands, (c) => boxAt(L.cx, c.y, c.w, h), [
    (r) => anyHit(L.headRects, r),
    (r) => anyHit(heroR, r) || anyHit(plates, r),
    (r) => !inCanvas(r, L.W, L.H, 0),
  ]);
  return { x: L.cx, y: res.cand.y, w: res.cand.w, h, R: res.rect };
}
