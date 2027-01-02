// The dealer: a stick figure in a white shirt, black vest, silk bow tie and brass pin, standing behind
// the top-centre of the table facing the players. It reuses the Stickman skeleton/IK; the renderer
// drives its hands (pitch cards, burn, spread and flip the board, push pots).
// Also draws the dealer's props on the felt: the deck, the burn pile and the muck.

import { Stickman } from './stickman.js';

// Along each bone x runs from 0 to 100. The transverse axis stays in
// hundredths of a body unit, so a long reach never inflates the muscles.
let uniform;
function armArt() {
  return uniform ||= {
    bicep: new Path2D('M16-27C38-30 45-47 66-42Q82-38 91-22C117-22 116 20 98 22Q86 23 76 32C58 42 39 36 17 28Z'),
    contour: new Path2D('M37 25Q64 31 79 13Q82 6 94 5L103 15Q95 22 84 22Q60 42 37 30Z'),
    highlight: new Path2D('M39-22Q56-43 72-31Q58-32 48-20Z'),
    sleeve: new Path2D('M-12-19Q-4-36 28-33L29 35Q-14 41-16 7Z'),
    cuff: new Path2D('M22-35Q32 1 22 35L35 37Q47 1 35-38Z'),
    forearm: new Path2D('M-1-20C23-33 47-28 61-22L94-14L94 14C52 19 42 34 11 25Q-18 19-12-6'),
    underside: new Path2D('M-6 4Q23 24 44 16L83 10Q48 21 28 24Q0 26-6 4Z'),
  };
}

// Presentation only. Keep the same skeleton, deck and hand tween targets
// during a shift change, even if a card is in flight.
const crew = [
  {face:'male',tone:1,cut:1,color:0,tie:'#842633'},
  {face:'female',tone:2,cut:5,color:1,tie:'#256dbb'},
  {face:'male',tone:4,cut:9,color:0,beard:2,tie:'#ce9733'},
  {face:'female',tone:0,cut:3,color:2,tie:'#166f56'},
  {face:'male',tone:2,cut:7,color:4,beard:1,tie:'#6e4595'},
];

export class Dealer extends Stickman {
  constructor() {
    super({ id: 'dealer-figure', name: 'Dealer', profile: null, kind: 'dealer',
      avatar: crew[0] });
    this.shift=0;
    this.exit=0;
    // a little more reach than the players: the dealer gathers the pot in front of him and pushes it (QA-13)
    this.maxReach = 4.2;
  }

  setShift(n) {
    if (!Number.isSafeInteger(n) || n<0 || n===this.shift) return;
    this.shift=n;
    this.setInfo({id:'dealer-figure',kind:'dealer',name:'Dealer',avatar:crew[n%crew.length]});
  }

  get tie() { return crew[this.shift%crew.length].tie; }

  _step(ctx) {
    const p=Math.abs(this.exit), b=this.sk.b;
    ctx.translate(this.exit*b*2.5, -b*(p*4+.19*Math.abs(Math.sin(p*7))));
    ctx.translate(this.sk.sh.x,this.sk.sh.y);
    ctx.rotate(this.exit*.25);
    ctx.scale(1-.17*p,1-.17*p);
    ctx.translate(-this.sk.sh.x,-this.sk.sh.y);
  }

  drawBody(ctx) {
    if (!this.exit) return super.drawBody(ctx);
    ctx.save();
    this._step(ctx);
    super.drawBody(ctx);
    ctx.restore();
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

  // The dealer shares the same shoulder, elbow and card contact points as
  // Stickman. Draw a fitted short sleeve, flexed upper arm and tapered wrist.
  drawArms(ctx) {
    if (this.reactionHidden) return;
    const { b, sA, sB, arms } = this.sk;
    const art = armArt();
    ctx.save();
    if (this.exit) this._step(ctx);
    ctx.globalAlpha = this.alpha * (1 - .45 * this.dim);
    ctx.lineJoin = ctx.lineCap = 'round';
    ctx.strokeStyle = '#30212a';
    ctx.lineWidth = 4.5;
    const paint = (path, fill, outline = false) => {
      ctx.fillStyle = fill;
      ctx.fill(path);
      if (outline) ctx.stroke(path);
    };
    const axis = (x, y, endX, endY, side) => {
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(Math.atan2(endY - y, endX - x));
      ctx.scale(Math.hypot(endX - x, endY - y) / 100, side * b / 100);
    };
    for (let i = 0; i < 2; i++) {
      const s = i ? sB : sA, { ex, ey, hx, hy } = arms[i];
      const side = i ? -1 : 1;
      axis(s.x, s.y, ex, ey, side);
      paint(art.bicep, this.skin, true);
      paint(art.contour, '#ad503c83');
      paint(art.highlight, '#ffebbeaa');
      paint(art.sleeve, this._shirtColors().fill, true);
      paint(art.cuff, '#cdd2d8', true);
      ctx.restore();
      axis(ex, ey, hx, hy, side);
      paint(art.forearm, this.skin, true);
      paint(art.underside, '#ad503c83');
      ctx.restore();
      ctx.save();
      ctx.beginPath();
      ctx.arc(hx, hy, .22 * b, 0, 2 * Math.PI);
      ctx.fillStyle = this.skin;
      ctx.fill();
      ctx.lineWidth = .065 * b;
      ctx.stroke();
      ctx.restore();
    }
    ctx.restore();
  }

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
    ctx.fillStyle = this.tie;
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
