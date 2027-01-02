import { REACTIONS, THROWS } from '../config/reactions.js';
import { drawPortrait } from './portrait.js';
import { TONES } from '../config/avatar.js';

const clamp = (x, min, max) => Math.max(min, Math.min(max, x));
const tau = Math.PI * 2;
const symbols = new Map([...REACTIONS,...THROWS].map(([k,emoji]) => [k,emoji]));

function emoji(c, symbol, x, y, size, angle = 0) {
  c.save();
  c.translate(x, y);
  c.rotate(angle);
  c.font = size + 'px "Apple Color Emoji","Segoe UI Emoji","Noto Color Emoji",sans-serif';
  c.textAlign = 'center';
  c.textBaseline = 'middle';
  c.shadowColor = '#071e1bd9';
  c.shadowBlur = 6;
  c.fillText(symbol,0,0);
  c.restore();
}

// A miniature of the sender. Alternate the planted leg and the kick,
// counter-rotate the shoulders, then hold a large finger L over the brow.
function dance(c, man, time, size) {
  const beat = Math.sin(time * tau * 2.15);
  const hop = Math.abs(beat);
  const skin = TONES[man.avatar.tone];
  const ink = '#171823';
  c.scale(size / 120, size / 120);
  c.lineJoin = c.lineCap = 'round';
  function line(points, width, color) {
    c.beginPath();
    for (const [x,y] of points) c.lineTo(x,y);
    c.strokeStyle = ink; c.lineWidth = width + 4; c.stroke();
    c.strokeStyle = color; c.lineWidth = width; c.stroke();
  }
  // A spotlight separates the dancer from the seated pose underneath.
  const glow = c.createRadialGradient(0,-2,6,0,-2,56);
  glow.addColorStop(0, '#2c584b');
  glow.addColorStop(1, '#08231e');
  c.fillStyle = glow;
  c.beginPath(); c.arc(0,-2,56,0,tau); c.fill();
  c.lineWidth = 2; c.strokeStyle = '#ffda89'; c.stroke();
  c.fillStyle = '#ffdf96'; c.font = 'bold 23px Georgia';
  c.fillText('♪',30,-21+beat*4);
  c.fillText('♫',-50,11-beat*4);
  c.fillStyle = '#0007';
  c.beginPath(); c.ellipse(0,50,29-hop*5,5,0,0,tau); c.fill();
  const hip = [beat * 6,17 - hop * 8];
  for (const side of [-1,1]) {
    const lift = Math.max(0, beat * side);
    const foot = [side * (12 + 29*lift), 46-32*lift];
    line([hip,[side*(15 + 9*lift), 30 - 23*lift],foot],10,'#3c5160');
    line([foot,[foot[0]+side*9,foot[1]-5*lift]],8,'#fff5d8');
  }
  c.translate(...hip); c.rotate(-beat*.2);
  line([[7,-24],[28,-23+6*beat],[37,-34+11*beat]],9,skin);
  line([[0,0],[0,-23]],25,man.accent.main);
  line([[-8,-24],[0,-19],[8,-24]],3,man.accent.light);
  drawPortrait(c,man.avatar,0,-43,19,'front',1,{cheer:1});
  line([[-10,-22],[-34,-28],[-18,-50]],9,skin);
  // The L is drawn in the foreground, with the other fingers curled.
  line([[-18,-51],[-18,-75]],7,skin);
  line([[-18,-52],[2,-52]],7,skin);
  line([[-23,-51],[-23,-55]],6,skin);
  line([[-28,-50],[-28,-53]],5,skin);
}

function toss(c, kind, start, end, age, reduced, size) {
  const dx = end.x-start.x, dy = end.y-start.y;
  const t = reduced ? 1 : Math.min(1,age/.73);
  const lift = Math.min(Math.hypot(dx,dy)*.32,120,Math.min(start.y,end.y)*.8);
  const point = u => [start.x + dx*u, start.y + dy*u - 4*lift*u*(1-u)];
  if (t < 1) {
    c.save();
    c.strokeStyle = '#ffefc7ad'; c.lineWidth = 2.5; c.lineCap = 'round';
    c.setLineDash([2,7]); c.beginPath();
    for(let u=Math.max(0,t-.32);u<=t;u+=.012) c.lineTo(...point(u));
    c.stroke(); c.restore();
    emoji(c, symbols.get(kind), ...point(t), size, t*tau*Math.sign(dx || 1));
    return;
  }
  const p = reduced ? 0 : (age-.73)/.68;
  if (reduced || kind === 'rose') emoji(c,symbols.get(kind),end.x,end.y - size*.6 - p*26,size*1.1);
  if (reduced) return;
  c.translate(end.x,end.y);
  const colors = kind === 'tomato' ? ['#ff512f','#cc2718','#ffb44e'] :
    kind === 'rose' ? ['#ef305e','#ff8395','#ffdae4'] : ['#41b9ff','#b2edff','#ffffff'];
  for (let i=0;i<17;i++) {
    const a = tau*i/17, d = size*(.22 + (1.1+i%4*.3)*Math.sqrt(p));
    c.fillStyle = colors[i%3];
    c.beginPath();
    c.ellipse(Math.cos(a)*d,Math.sin(a)*d + size*(1.7*p*p-.36*p),
      size*(.08+i%3*.06)*(1-p), size*.08*(1-p), a+p*3, 0,tau);
    c.fill();
  }
}

// Lives outside the engine and animation queue. Re-read seat geometry every
// frame so a rotation or moved seat cannot redirect a throw to another player.
export function reactionLayer(stage, renderer) {
  // All active players share one surface and one frame request, even on a
  // full table. Keep neither a running timer nor a large buffer when idle.
  const layer = document.createElement('canvas');
  layer.className = 'reaction-fx';
  layer.setAttribute('aria-hidden','true');
  const ctx = layer.getContext('2d');
  const active = new Map();
  let frame;
  function clear() {
    cancelAnimationFrame(frame);
    active.clear();
    layer.remove();
    layer.width = layer.height = 0;
  }
  function draw(now) {
    const r = renderer(), L = r?.L;
    if (!L || document.hidden) return clear();
    const size = clamp(L.u*1.6,35,62);
    const dpr = Math.min(2,window.devicePixelRatio || 1);
    const w = Math.round(L.W*dpr), h = Math.round(L.H*dpr);
    if (layer.width !== w || layer.height !== h) { layer.width=w; layer.height=h; }
    ctx.setTransform(dpr,0,0,dpr,0,0);
    ctx.clearRect(0,0,L.W,L.H);
    for (const [id, effect] of active) {
      const { targetId, kind, born, duration, reduced } = effect;
      const age = Math.max(0,(now-born)/1000);
      const actor = r.seats.find(s => s.occ && s.id === id);
      const target = targetId && r.seats.find(s => s.occ && s.id === targetId);
      if (age >= duration || !actor?.man || (targetId && !target)) {
        active.delete(id);
        continue;
      }
      const seat = L.seats[actor.seat];
      const start = seat.head;
      ctx.save();
      ctx.globalAlpha = Math.min(1,age*14,(duration-age)*5);
      if (target) toss(ctx,kind,start,L.seats[target.seat].head,age,reduced,size);
      else if (kind === 'dance') {
        const d = clamp(size*2.65,96,156);
        const x = seat.hero && L.heroCardsRect ? Math.min(start.x, L.heroCardsRect.x0-d*.47) : start.x;
        const y = seat.hero ? Math.min(start.y,seat.plate.y-seat.plate.h/2-d*.48) : start.y;
        ctx.translate(clamp(x,d*.5,L.W-d*.5),clamp(y,d*.62,L.H-d*.5));
        dance(ctx,actor.man,reduced ? .09 : age,d);
      } else {
        const up = start.y < size * 1.9 ? 1 : -1;
        const lift = reduced ? 0 : Math.sin(Math.min(age*3.5,1)*Math.PI*.5)*.5 + age*.32;
        const y = clamp(start.y+up*size*(.88+lift),size*.65,L.H-size*.65);
        emoji(ctx,symbols.get(kind),start.x,y,size*1.12);
      }
      ctx.restore();
    }
    if (!active.size) return clear();
    frame = requestAnimationFrame(draw);
  }
  function play({fromId, targetId, kind}) {
    const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
    const duration = reduced ? 1 : targetId ? 1.4 : kind === 'dance' ? 2.35 : 1.45;
    if (!active.size) {
      stage.append(layer);
      frame = requestAnimationFrame(draw);
    }
    active.set(fromId,{targetId,kind,born:performance.now(),duration,reduced});
  }
  return { play,clear };
}
