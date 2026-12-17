// Local coordinates in head radii. The same shapes work in the picker and
// in all three seated views. The caller supplies the current expression.
import { HAIR_COLORS, TONES, cleanAvatar } from '../config/avatar.js';

const ink = '#241b1e';
const cuts = [
  'M-1 .2Q-1.21-1.16 0-1.1Q1.15-1.15 .97 .24L.76-.44Q.18-.25-.61-.5L-.83 .2Z',
  'M-.96 .32Q-1.35-.87-.6-.94Q-.29-1.37 .49-1.04L.96-1.1L.82-.84Q1.23-.58 .9 .28L.68-.54Q.27-.14-.65-.33L-.76 .21Z',
  'M-.94 .3Q-1.21-.01-1.06-.34Q-1.35-.78-.81-.86Q-.76-1.3-.34-1.1Q0-1.42 .27-1.09Q.74-1.27 .79-.87Q1.31-.82 1.04-.38Q1.27-.09 .93 .28L.74-.27Q.48-.1 .37-.4Q.05-.13-.19-.39Q-.5-.12-.74-.36Z',
  'M-1.04 1Q-1.5-1.18 .03-1.15Q1.36-1.15 1.01 1.04L.68 .86L.75-.29L.44-.61L.49-.28L-.67-.26L-.75 .92Z',
  'M-1.06 1.75Q-.89 1.35-1.06 .58Q-1.42-1.14-.07-1.12Q1.02-1.26 1.04-.11Q1.05 1.09 1.27 1.55L.68 1.73Q1.01 .99 .76-.16Q.41-.29 .26-.7Q.03-.27-.71-.16Q-.96 .97-.59 1.74Z',
  'M-.92 .1Q-1.32-1.1 0-1.1Q1.21-1.14 .96 .14L.74-.16Q.34-.25 .11-.71Q-.13-.38-.72-.24Z',
];
const paths = new Map();
function path(d) {
  if (!paths.has(d)) paths.set(d, new Path2D(d));
  return paths.get(d);
}

export function drawPortrait(c, a, x, y, r, view = 'front', facing = 1, mood = {}) {
  const side = view === 'side', back = view === 'back', female = a.face === 'female';
  const skin = TONES[a.tone], hair = HAIR_COLORS[a.color];
  c.save();
  c.translate(x, y);
  c.scale(side && facing < 0 ? -r : r, r);
  c.lineJoin = c.lineCap = 'round';
  function shape(d, fill, stroke = ink, width = .065) {
    const p = path(d);
    if (fill) { c.fillStyle = fill; c.fill(p); }
    if (stroke) { c.strokeStyle = stroke; c.lineWidth = width; c.stroke(p); }
  }
  function oval(cx, cy, rx, ry, fill, stroke = null) {
    c.beginPath(); c.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2);
    c.fillStyle = fill; c.fill();
    if (stroke) { c.strokeStyle = stroke; c.lineWidth = .06; c.stroke(); }
  }
  if (a.cut === 5) oval(side ? -.75 : -.34, -.92, .43, .37, hair, ink);
  if (a.cut === 4) shape('M-.98-.22Q-1.1 .96-1.21 1.58Q0 2.24 1.16 1.46L.91-.46Z', hair);
  const jaw = a.face === 'male'
    ? 'M-.92 .16Q-1.09-1 .02-1Q1.12-1 .91 .19L.72 .72Q0 1.21-.71 .72Z'
    : 'M-.89 .15Q-1.07-.99 0-.99Q1.09-.99 .89 .18Q.73 .89 .02 .97Q-.69 .89-.89 .15Z';
  oval(-.89, .16, .19, .24, skin, ink);
  if (!side) oval(.89, .16, .19, .24, skin, ink);
  shape(jaw, skin);
  shape('M-.87-.04Q-.52 .97 .68 .55Q-.05 1.37-.79 .57Z', '#68312c38', null);
  if (back && a.cut !== 6) oval(0, -.02, .95, .94, hair);
  if (cuts[a.cut]) {
    shape(cuts[a.cut], hair);
    shape('M-.78-.55Q-.65-.91-.17-.89M-.6-.53L-.41-.66', null, '#fff2cb48', .085);
    if (back && (a.cut === 3 || a.cut === 4)) oval(0, .36, .96, a.cut === 4 ? 1.36 : .79, hair);
    if (side) {
      shape('M-.94-.45L.11-.74Q-.44-.03-.24 .74Q-1.1 .39-.94-.45Z', hair, null);
      oval(-.21, .23, .16, .21, skin, ink);
    }
  }
  if (back && a.cut !== 6) {
    // Back view is the local player's main view. Part and contour highlights
    // distinguish the cuts even while the turn indicator is lit.
    shape('M-.77-.08Q-.57-.86 .16-.83M-.69-.06Q-.53-.53-.31-.59', null, '#f8dcb541', .06);
    if (a.cut === 4 || a.cut === 3) shape('M.64-.42Q.97 .43 .67 1.16M-.69 .36L-.66 .95', null, '#2c171b55', .08);
  }
  if (!back) {
    c.translate(side ? .43 : ((mood.look || 0) + (mood._lookT || 0)) * .12, (mood.lookDown || 0) * .1);
    if (female) {
      oval(-.56, .34, .16, .07, '#cc4f494d');
      if (!side) oval(.56, .34, .16, .07, '#cc4f494d');
    }
    if (mood.shades) shape('M-.73-.04H.71L.6 .26Q.28 .51 .09 .22L0 .03L-.09 .22Q-.31 .51-.62 .26Z', ink);
    else for (const ex of side ? [.11] : [-.38,.38]) {
      c.save(); c.translate(ex, .09); if (ex < 0) c.scale(-1,1);
      shape('M-.15-.21Q.01-.29 .19-.21', null, ink, female ? .056 : .09);
      if (mood._blink > 0) shape('M-.11 0H.11', null);
      else {
        oval(0, 0, .102, .132 + (mood.shock || 0) * .05, ink);
        oval(.03,-.05,.033,.035,'white');
        if (female) shape('M.03-.09L.16-.12', null);
      }
      c.restore();
    }
    if (!side) shape('M0 .19L-.05 .3L.04 .32', null, '#71392e88', .046);
    if (mood.cheer > .3 || mood.shock > .5) oval(0, .54, .19, .14, '#65242b');
    else shape(mood.slump > .3 ? 'M-.19 .59Q0 .43 .18 .59' : 'M-.21 .49Q0 .67 .22 .46', null, female ? '#8e3640' : ink, .08);
  }
  c.restore();
}

export function paintAvatar(canvas, avatar) {
  const ctx = canvas.getContext('2d');
  ctx.clearRect(0,0,128,128);
  ctx.fillStyle = '#457875';
  ctx.beginPath(); ctx.arc(64,154,63,0,Math.PI*2); ctx.fill();
  drawPortrait(ctx, cleanAvatar(avatar),64,60,37);
}
