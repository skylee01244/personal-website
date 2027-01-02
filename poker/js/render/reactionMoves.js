import { drawPortrait } from './portrait.js';
import { ease, ellipse, heart, ink, limit, prop, shape, star, stroke, tau } from './reactionArt.js';

// A full figure has its head at y=-30, shoes at y=46. Keep it in the
// player's own space, with the hero shifted away from the hole cards.
export function stageFor(L,S) {
  const d = Math.min(limit((S.b || L.u)*5.1,77,160), L.H*.46,L.W*.37);
  const k = d/112;
  let {x,y}=S.head;
  y+=d*.18;
  if (S.plate) {
    const p=S.plate;
    if (p.y>S.head.y) y=Math.min(y,p.y-p.h/2-d*.47);
    else y=Math.max(y,p.y+p.h/2+d*.49);
  }
  if (S.hero && L.heroCardsRect) x=Math.min(x,L.heroCardsRect.x0-d*.38);
  return {x:limit(x,d*.45,L.W-d*.45),y:limit(y,d*.55,L.H-d*.46),k};
}

function angry(c,t) {
  stroke(c,[[-12,-5],[-3,-1]],3,ink);
  stroke(c,[[12,-5],[3,-1]],3,ink);
  stroke(c,[[-23,-13],[-22,-20],[-16,-21]],3,'#ff4936',1);
  stroke(c,[[-27,-18],[-28,-23],[-33,-25]],3,'#ff4936',1);
  stroke(c,[[-23,-26],[-19,-30],[-19,-34]],3,'#ff4936',1);
  for (const s of [-1,1]) for (let i=0;i<3;i++) {
    const p=(t*2.1+i*.33)%1;
    ellipse(c,s*(23+10*p),4-22*p*p,5*(1-p),4*(1-p),'#fffde7df');
  }
}

function splat(c,kind,t) {
  const pie=kind==='pie', fill=pie?'#fff9e4':'#ed3425';
  c.save(); c.globalAlpha*=1-ease((t-1.4)/.5);
  ellipse(c,0,3,16,11,fill,0,1.1);
  for (let i=0;i<11;i++) {
    const a=tau*i/11;
    ellipse(c,Math.cos(a)*13,Math.sin(a)*10+3,7,5,fill,a);
  }
  for (let i=0;i<3;i++) {
    const h=5+3*t*(i+1);
    stroke(c,[[-10+i*10,9],[-10+i*10,9+h]],5,fill);
    ellipse(c,-10+i*10,8+h,3,4,fill);
  }
  if (pie) ellipse(c,1,-12,4,4,'#ec3741',0,1);
  else for (const x of [-11,-2,9]) ellipse(c,x,7+x*.4,2,1,'#ffdb6b',.72);
  if (t>.35) for (const s of [-1,1]) {
    ellipse(c,s*7,1,4,4.5,'#fffff8',0,1);
    ellipse(c,s*7+Math.sin(10*t)*2,1,2,3,ink);
  }
  c.restore();
}

function arm(c,man,side,elbow,hand) {
  const shoulder=[side*9,-7];
  stroke(c,[shoulder,elbow,hand],8,man.skin,1.8);
  stroke(c,[shoulder,[(elbow[0]+side*9)/2,(elbow[1]-7)/2]],11,man.accent.main);
  ellipse(c,...hand,5,5,man.skin,0,1.5);
}
function leg(c,side,knee,foot,toe) {
  stroke(c,[[5*side,16],knee,foot],9,'#35445a',2);
  stroke(c,[foot,toe],8,'#fff5df',2);
}

// Choreography uses seconds elapsed since this actor's cue. Targets can
// perform their reaction independently of the next emote sent by the thrower.
export function character(c,man,spot,kind,t,dir) {
  c.save(); c.translate(spot.x,spot.y); c.scale(dir*spot.k,spot.k);
  const rant=kind==='rant';
  const hit=kind==='chair' || kind==='table';
  const dance=kind==='dance', strut=kind==='shuffle', chicken=kind==='chicken', joy=kind==='rose';
  const dancing=dance || strut || chicken || joy;
  const power=ease(t/.19);
  const beat=Math.sin(t*tau*(chicken?2.65:1.85)), step=Math.abs(beat);
  const fall=hit ? ease(t/.32)*(1-ease((t-.92)/.5)) : 0;
  const squash=kind==='table' ? fall : 0;
  const mad=rant || (hit && t>1.21);
  const sit=rant ? 1-ease(t/.19) : hit ? 1-ease((t-.93)/.33)+ease((t-2.15)/.38) : 0;
  const stunned=hit && t<1.21;
  const throwing=kind==='throw';
  const release=ease((t-.15)/.14);
  const hop=dancing ? (joy?11:7)*step*power : mad?(1-sit)*step*3:0;
  const rock=dancing ? beat*(strut ? .24 : .13) : mad ? .07*Math.sin(t*25) : throwing ? -.19+.35*release : 0;
  const x=dancing ? beat*(strut?11:5) : mad ? 1.7*Math.sin(t*42) : 0;
  ellipse(c,0,49,27-hop*.4,4,'#0006');
  if (hit) {
    // The stool tips separately, stays down, then springs upright.
    const tip=ease(t/.35)*(1-ease((t-1.72)/.46));
    prop(c,'chair',-10-tip*16,25+tip*6,51-tip*14,-1.55*tip);
  }
  if (dancing) {
    for (const s of [-1,1]) {
      if (joy) heart(c,35*s,-24+11*s*beat,15+s*beat*3,s*.34);
      else star(c,s*39,-21+s*beat*13,14+s*beat*3,t*3);
    }
  }
  c.translate(x,14-hop+sit*9+fall*10);
  if (kind==='chair') c.rotate(fall*1.42);
  c.scale(1+.22*squash,1-.66*squash);
  c.translate(0,-14);
  for (const s of [-1,1]) {
    const lift=Math.max(0,beat*s)*power;
    const kick=dance ? 26*lift : strut ? 19*lift : joy?13*lift : chicken ? 6*lift : 0;
    const rise=dance?30*lift : strut?17*lift:joy?22*lift : chicken?14*lift:0;
    const foot=[s*(12+kick+sit*3),44-rise-9*sit];
    leg(c,s,[s*(12+kick*.44+sit*12),29-rise*.71-sit*9],foot,[foot[0]+s*8,foot[1]-kick*.34]);
  }
  c.translate(0,14); c.rotate(rock); c.translate(0,-14);
  const uniform=man.kind==='dealer';
  const costume=uniform ? {main:'#191e29',dark:'#09121d',light:'#fff8f3'} : man.accent;
  shape(c,'M-10-10Q0-16 10-10L14 16Q0 21-14 16Z',costume.main,2);
  shape(c,'M-10-8Q-9 13 13 10L13 16Q-1 21-13 16Z',costume.dark);
  stroke(c,[[-8,-9],[0,-3],[8,-9]],3,costume.light);
  if (uniform) {
    shape(c,'M-8-10L8-10L0 7Z','#fff6ef');
    shape(c,'M-8-10L0-7L8-10L8-4L0-7L-8-4Z',man.tie,1);
    stroke(c,[[6,0],[10,0]],2,'#ffd384');
  }
  const dy=chicken ? 4*beat : 0;
  const dx=chicken ? 6*step : 0;
  stroke(c,[[0,-8],[dx,-19+dy]],7,man.skin);
  c.save(); c.translate(dx,-30+dy); c.rotate(-rock*.6);
  drawPortrait(c,man.avatar,0,0,18,'front',1,{
    shock:stunned || kind==='water' ? 1:0, slump:mad?1:0, cheer:joy || chicken?1:0,
    shades:strut, _blink:stunned && t<.32 ? 1:0,
  });
  if (mad) angry(c,t);
  if (rant) ellipse(c,0,9,4,2+2*step,'#70232a',0,1);
  if (kind==='tomato' || kind==='pie') splat(c,kind,t);
  if (joy) for (const s of [-1,1]) heart(c,s*7,1,12);
  if (dance) shape(c,'M-6 8Q3 11 9 6Q4 18-6 8Z','#fff9df',1.4);
  if (chicken) {
    // The beak opens on each wing beat.
    c.save(); c.translate(0,9); c.scale(1,.6+.45*step);
    shape(c,'M-10 0L0-5L10 0L1 9Z','#ffb62e',1.5);
    stroke(c,[[-8,0],[1,2+2*step],[8,0]],1.5,'#934828');
    c.restore();
  }
  c.restore();
  for (const s of [-1,1]) {
    if (rant && s===1) {
      const hand=[28,-27+beat*6];
      arm(c,man,s,[20,-9+beat*4],hand);
      stroke(c,[hand,[38,-38+beat*6]],5,man.skin,1.3);
    } else if (dance && s===-1) {
      arm(c,man,s,[-31,-14],[-15,-36]);
      stroke(c,[[-15,-35],[-15,-54]],6,man.skin,1.6);
      stroke(c,[[-15,-35],[2,-35]],6,man.skin,1.6);
      for (let i=0;i<2;i++) stroke(c,[[-20-i*5,-35],[-20-i*5,-39+i*2]],4,man.skin,1.3);
    } else if (chicken) {
      arm(c,man,s,[s*(23+3*beat),-6+beat*13],[s*11,4]);
    } else if (strut) {
      const swing=s*beat;
      arm(c,man,s,[s*(20+6*swing),3-16*swing],[s*(25+11*swing),-8-20*swing]);
    } else if (joy && s===1) {
      const hand=[24,-10+7*beat];
      prop(c,'rose',hand[0]+4,hand[1]-9,39,.22+beat*.2);
      arm(c,man,s,[18,3],hand);
    } else if (throwing && s===1) {
      arm(c,man,s,[22,-20+13*release],[-4+44*release,-45+30*release]);
    } else if (mad || stunned || kind==='water') {
      arm(c,man,s,[s*21,3],[s*(20+beat*4),-19-7*s*beat]);
    } else {
      arm(c,man,s,[s*23,-5+beat*5],[s*29,-22+s*beat*9]);
    }
  }
  c.restore();
  if (stunned) {
    c.save(); c.translate(spot.x,spot.y); c.scale(spot.k,spot.k);
    if (kind==='table') prop(c,'table',0,-37+fall*42,68,.05*Math.sin(t*21));
    for (let i=0;i<3;i++) {
      const a=i*tau/3+t*6;
      star(c,Math.cos(a)*25,-52+fall*27+Math.sin(a)*5,13,a);
    }
    c.restore();
  }
}

// Seat indices are clockwise, even when the local player's seat isn't zero.
// Two seats face each other and must use distance instead of adjacency.
export function adjacentSeats(a,b,n) {
  const gap=Math.abs(a-b);
  return n>2 && (gap===1 || gap===n-1);
}

// This gag takes geometry only. The nearby player gets a sideways lean.
// Across the felt the same neck keeps uncoiling into a double take.
export function peekPose(from,to,unit,t,adjacent=false) {
  const dx=to.x-from.x, dy=to.y-from.y, d=Math.hypot(dx,dy) || 1;
  const far=!adjacent && d>unit*11;
  const amount=ease((t-.08)/.65)*(1-ease((t-1.55)/.47));
  if (!far) {
    const x=from.x+(Math.sign(dx)||1)*Math.min(1.7*unit,d*.34)*amount;
    const y=from.y+amount*unit*(.29+.16*Math.sin(t*6));
    return {far,x,y,amount};
  }
  const reach=amount*Math.max(0,d-2.1*unit);
  const bend=amount*.8*unit*Math.sin(t*4);
  return {far, x:from.x+(dx*reach-dy*bend)/d, y:from.y+(dy*reach+dx*bend)/d, amount};
}

export function peek(c,man,from,to,b,t,adjacent,heroRect) {
  const p=peekPose(from,to,b,t,adjacent);
  const sign=Math.sign(to.x-from.x)||1;
  // On the button-side of the hero, step sideways first so the eyes stay
  // left of the hero's own cards, even when those cards are dealt face up.
  if (!p.far && heroRect) {
    const step=Math.max(0,p.x+b-heroRect.x0);
    from={x:from.x-step,y:from.y};
    p.x-=step;
  }
  const hip={x:from.x,y:from.y+1.85*b};
  const shoulder={x:from.x+(p.x-from.x)*(p.far ? .07 : .68),y:from.y+.72*b+(p.y-from.y)*(p.far ? .17 : .8)};
  c.save();
  stroke(c,[[hip.x,hip.y],[shoulder.x,shoulder.y]],b*.9,man.accent.main,2);
  for (const side of [-1,1]) {
    const sx=shoulder.x+side*.33*b, sy=shoulder.y+.1*b;
    const elbow=[hip.x+side*.91*b,hip.y-.48*b];
    const hand=[hip.x+side*.25*b,hip.y-.17*b];
    stroke(c,[[sx,sy],elbow,hand],b*.28,man.skin,1.5);
    stroke(c,[[sx,sy],[(sx+elbow[0])/2,(sy+elbow[1])/2]],b*.38,man.accent.main);
    ellipse(c,...hand,b*.19,b*.19,man.skin,0,1.4);
  }
  c.beginPath(); c.moveTo(shoulder.x,shoulder.y);
  if (p.far) c.bezierCurveTo(shoulder.x,shoulder.y-b,(p.x+shoulder.x)*.5,p.y-1.5*p.amount*b,p.x,p.y);
  else c.lineTo(p.x,p.y);
  c.strokeStyle=ink; c.lineWidth=b*.44; c.stroke();
  c.strokeStyle=man.skin; c.lineWidth=b*.31; c.stroke();
  c.translate(p.x,p.y); c.scale(sign*b/28,b/28); c.rotate(.28*p.amount);
  drawPortrait(c,man.avatar,0,0,22,'front',1,{look:p.amount, shock:1});
  if (p.amount>.05) {
    const gaze=4+Math.sin(t*12)*2;
    for (const x of [-6,12]) {
      ellipse(c,x,2,9,10,'#fffbea',0,1.5);
      ellipse(c,x+gaze,4,4,5,ink);
      ellipse(c,x+gaze,2,1.5,1.5,'white');
    }
    stroke(c,[[-21,8],[-28,-11],[-5,-13]],6,man.skin,1.5);
  }
  c.restore();
}
