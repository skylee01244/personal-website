// Fit chip sprites to the table in CSS pixels. Keep the cached layout immutable.
import { plateRect, rectsOverlap } from './layout.js';

const candidates = [];
for (let i = -12; i <= 12; i++) {
  for (let j = -12; j <= 12; j++) {
    const d = Math.hypot(i, j);
    if (d <= 12) candidates.push({ i, j, d });
  }
}
candidates.sort((a, b) => a.d - b.d);

// Reserve a spot for the full starting stack, even after some chips have moved.
// Animations and labels then use the same stable anchors as the settled piles.
export function withStackSlots(layout) {
  const L = { ...layout, seats: layout.seats.map(s => ({ ...s })) };
  const live = L.seats.filter(s => s.betZone);
  const cards = [L.boardRect, L.heroCardsRect, ...live.flatMap(s => [s.cardsRect, s.revealRect])].filter(Boolean);
  const fixed = [L.potZone, ...L.keepOuts, ...live.map(s => plateRect(s.plate))];
  const bets = live.map(s => s.betZone);
  const stacks = [];
  const unit = L.chipR / 0.36;
  for (const s of live) {
    let best = Infinity;
    for (const factor of [1, .82, .66, .52, .4, .3]) {
      const cost = (1 - factor) * (live.length > 7 ? 8 : 11);
      if (cost >= best) break;
      const w = 1.56 * unit * factor, h = 1.47 * unit * factor;
      for (const { i, j, d } of candidates) {
        if (cost + d >= best) break;
        const x = s.stack.x + i * unit * .4, y = s.stack.y + j * unit * .4;
        const edge = ((x - L.cx) / L.feltRx) ** 2 + ((y - L.cy) / L.feltRy) ** 2;
        if (edge > 1) continue;
        const R = { x0: x - w, x1: x + w, y0: y - h, y1: y + .33 * unit * factor };
        if (cards.some(r => rectsOverlap(r, R))) continue;
        // Check the outer corners too. On a narrow phone a centre on the
        // felt can still leave half the chips sitting on the rail.
        const rim = ((Math.abs(x - L.cx) + w) / L.feltRx) ** 2
          + (Math.max(Math.abs(R.y0 - L.cy), Math.abs(R.y1 - L.cy)) / L.feltRy) ** 2;
        // A distant stack can look like the pot or another seat's chips.
        const distance = Math.hypot(x - s.anchor.x, y - s.anchor.y) / unit;
        const score = cost + d + Math.max(0, distance - 3.7) * 4 + (fixed.some(r => rectsOverlap(r, R)) ? 24 : 0)
          + (stacks.some(r => rectsOverlap(r, R)) ? 18 : 0)
          + (bets.some(r => rectsOverlap(r, R)) ? 21 : 0)
          + (rectsOverlap(L.propsRect, R) ? 10 : 0) + Math.max(0, rim - 1) * 15;
        if (score >= best) continue;
        best = score;
        s.stackSlot = R;
        s.stackPoint = { x, y };
      }
    }
    if (s.stackSlot) {
      stacks.push(s.stackSlot);
      s.stack = s.stackPoint;
    }
  }
  return L;
}

// ax,ay mark the bottom chip. The raster sprite includes 3px transparent
// padding on each side. Preserve the aspect ratio and the bottom anchor.
export function fitPile(sp, L, seat, bet) {
  if (!sp) return sp;
  const slot = seat.stackSlot;
  if (!bet && !slot) return sp;
  const width = bet ? 1.48 * L.chipR : slot.x1 - seat.stack.x;
  const up = bet ? 2.38 * L.chipR : seat.stack.y - slot.y0;
  const down = bet ? L.chipRy + 1.9 : slot.y1 - seat.stack.y;
  const scale = Math.min(1, width / Math.max(1, sp.ax - 3, sp.w - sp.ax - 3),
    up / Math.max(1, sp.ay - 3), down / Math.max(1, sp.h - sp.ay - 3));
  return scale === 1 ? sp : { ...sp, top: sp.top * scale, padding: 3 * scale, w: sp.w * scale, h: sp.h * scale, ax: sp.ax * scale, ay: sp.ay * scale };
}
