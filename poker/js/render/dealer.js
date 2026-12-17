// The dealer: a stick figure in a white shirt, black vest, silk bow tie and brass pin, standing behind
// the top-centre of the table facing the players. It reuses the Stickman skeleton/IK; the renderer
// drives its hands (pitch cards, burn, spread and flip the board, push pots).
// Also draws the dealer's props on the felt: the deck, the burn pile and the muck.

import { Stickman } from './stickman.js';

export class Dealer extends Stickman {
  constructor() {
    super({ id: 'dealer-figure', name: 'Dealer', profile: null, kind: 'dealer',
      avatar: { face: 'male', tone: 1, cut: 1, color: 0 } });
    // a little more reach than the players: the dealer gathers the pot in front of him and pushes it (QA-13)
    this.maxReach = 4.2;
  }

  /** A seat-like layout entry for the dealer (used by pose()). */
  seatEntry(L) {
    if (!this._entry || this._entryL !== L) {
      this._entryL = L;
      this._entry = {
        anchor: L.dealer, view: 'front', facing: 0, scale: 1.04, nx: 0, ny: -1,
        rest: L.dealerRest,
        // how deep the dealer may lean in to draw the pot (change 0016: never under a card or label)
        leanMax: L.dealerLean ? L.dealerLean.leanMax : 1, leanDir: L.dealerLean ? L.dealerLean.leanDir : null,
      };
    }
    return this._entry;
  }

  _shirtColors() { return { fill: '#f3f0e8', edge: '#8f8a80' }; }

  _drawShirtDetail(ctx) {
    const sk = this.sk, b = sk.b;
    // vest: two dark panels leaving a V of shirt
    ctx.fillStyle = '#17171b';
    ctx.beginPath();
    ctx.moveTo(sk.sA.x - 0.02 * b, sk.sA.y + 0.05 * b);
    ctx.lineTo(sk.sh.x - 0.12 * b, sk.sh.y + 0.18 * b);
    ctx.lineTo(sk.hip.x - 0.04 * b, sk.hip.y - 0.25 * b);
    ctx.lineTo(sk.hip.x - 0.36 * b, sk.hip.y);
    ctx.closePath();
    ctx.moveTo(sk.sB.x + 0.02 * b, sk.sB.y + 0.05 * b);
    ctx.lineTo(sk.sh.x + 0.12 * b, sk.sh.y + 0.18 * b);
    ctx.lineTo(sk.hip.x + 0.04 * b, sk.hip.y - 0.25 * b);
    ctx.lineTo(sk.hip.x + 0.36 * b, sk.hip.y);
    ctx.closePath();
    ctx.fill();
    // Brass badge on the lapel
    ctx.fillStyle = '#f1cd79';
    ctx.fillRect(sk.sh.x + .19*b, sk.sh.y + .39*b, .22*b, .1*b);
    // buttons
    ctx.fillStyle = '#d9c27a';
    for (let k = 0; k < 2; k++) {
      ctx.beginPath();
      ctx.arc(sk.hip.x + 0.13 * b, sk.sh.y + (0.75 + k * 0.32) * b, 0.05 * b, 0, Math.PI * 2);
      ctx.fill();
    }
    // bow tie
    const x = sk.sh.x, y = sk.sh.y + 0.12 * b;
    ctx.fillStyle = '#842633';
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(x - 0.26 * b, y - 0.13 * b);
    ctx.lineTo(x - 0.26 * b, y + 0.13 * b);
    ctx.closePath();
    ctx.moveTo(x, y);
    ctx.lineTo(x + 0.26 * b, y - 0.13 * b);
    ctx.lineTo(x + 0.26 * b, y + 0.13 * b);
    ctx.closePath();
    ctx.fill();
    ctx.beginPath();
    ctx.arc(x, y, 0.07 * b, 0, Math.PI * 2);
    ctx.fill();
  }

}

/** Deck: a squared stack of backs. */
export function drawDeck(ctx, art, x, y, w, layers = 6) {
  for (let i = 0; i < layers; i++) art.draw(ctx, null, x - i * 0.35, y - i * 0.55, w, -0.06, 1);
}

/** Burn pile: face-down cards turned sideways, slightly fanned (one per burn). */
export function drawBurn(ctx, art, x, y, w, n) {
  for (let i = 0; i < n; i++) art.draw(ctx, null, x + i * w * 0.14, y + i * w * 0.06, w, Math.PI / 2 - 0.12 + i * 0.1, 1);
}

/** Muck: messy face-down cards. */
export function drawMuck(ctx, art, x, y, w, n) {
  const m = Math.min(n, 14);
  for (let i = 0; i < m; i++) {
    const a = Math.sin(i * 12.9898) * 43758.5453;
    const f = a - Math.floor(a);
    const g = Math.sin(i * 78.233) * 12345.678;
    const f2 = g - Math.floor(g);
    art.draw(ctx, null, x + (f - 0.5) * w * 0.9, y + (f2 - 0.5) * w * 0.5, w, (f - 0.5) * 1.6, 1);
  }
}
