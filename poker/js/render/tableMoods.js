// Short expressions run on the renderer clock. No gameplay or private card inputs.
import { stageFor } from './reactionMoves.js';
import { drawPortrait } from './portrait.js';
import { ellipse, stroke, drop, ease, tau, ink } from './reactionArt.js';

// In b units, in front of the seated player's right shoulder. Both wrists
// use the existing inverse-kinematics solver to follow the same handset.
export function handset(sk,t) {
  const {view,head,b,facing}=sk;
  const side=view==='side'?facing:1;
  const bob=.035*Math.sin(t*3);
  return {x:head.x+side*b*(view==='side'?1.08:.86),y:head.y+b*(.43+bob),side,
    tap:Math.max(0,Math.sin(t*5.5))};
}

export function drawPhone(c,man,t) {
  const {sk}=man, {b}=sk;
  const {x,y,side,tap}=handset(sk,t);
  c.save();
  c.translate(x,y);
  c.scale(side*b/100,b/100);
  c.rotate(.11);
  const glow=c.createRadialGradient(-13,0,8,-13,0,72);
  glow.addColorStop(0,'#40deff90'); glow.addColorStop(1,'#40deff00');
  ellipse(c,-13,0,72,72,glow);
  c.fillStyle='#16182d';
  c.beginPath(); c.roundRect(-30,-51,60,102,11); c.fill();
  c.strokeStyle='#87a8c2'; c.lineWidth=3; c.stroke();
  c.fillStyle='#afeaff';
  c.beginPath(); c.roundRect(-24,-44,48,88,7); c.fill();
  stroke(c,[[-6,-40],[6,-40]],4,'#141633');
  c.save();
  c.beginPath(); c.rect(-23,-33,46,67); c.clip();
  const scroll=24*((t*.67)%1);
  for(let j=0;j<4;j++) {
    const top=-30+j*24-scroll;
    stroke(c,j%2?[[-15,top],[4,top]]:[[-4,top],[15,top]],12,j%2?'#fff':'#007ccc');
  }
  c.restore();
  stroke(c,[[-6,39],[6,39]],3,'white');
  ellipse(c,-26,18,8,13,man.skin,-.1,2);
  ellipse(c,17,21-19*tap,9,13,man.skin,.5,2);
  c.restore();
}

// Drop to both knees, rub eyes, sob in pulses and rise for the exit walk.
// The head and torso stay within the seat, below plates and shown cards.
function cry(c,man,p,layout,seat) {
  const {head}=man.sk;
  const spot=stageFor(layout,seat);
  const reach=ease(p/.17)*(1-ease((p-.8)/.2));
  const b=man.sk.b+(spot.k*30-man.sk.b)*reach;
  const down=ease((p-.07)/.23)*(1-ease((p-.8)/.2));
  const shake=Math.sin(12*tau*p)*down;
  const rest=head.y/b+2.48;
  const base=Math.min(layout.H/b-.12,rest+(spot.y/b+1.36-rest)*reach);
  const hip=base-.87+down*.52;
  const face=hip-1.6+.53*down+.04*shake;
  const sway=.055*shake;
  const shirt=man.accent.main;
  c.save();
  c.translate(head.x+(spot.x-head.x)*reach,0); c.scale(b,b);
  ellipse(c,0,base,.9,.14,'#0004');
  for(const d of [-1,1]) {
    const kx=d*(.32+.25*down), ky=hip+.42-.15*down;
    stroke(c,[[d*.18,hip],[kx,ky],[d*.29,base-.12],[d*.56,base-.07]],.25,'#35445a',.045);
    ellipse(c,kx,ky,.19,.15,'#445874',0,.026);
    ellipse(c,d*.51,base-.075,.22,.09,'#161923');
  }
  stroke(c,[[0,hip-.12],[sway,face+.58]],.79,shirt,.055);
  drawPortrait(c,man.avatar,sway,face,.59,'front',1,{slump:1,_blink:down>.25?1:0});
  if(down>.1) ellipse(c,sway,face+.29,.105,.07+.05*down,'#65242b');
  for(const d of [-1,1]) {
    const x=sway+d*.34, y=face+.59-.46*down+.06*shake*d;
    stroke(c,[[sway+d*.34,face+.59],[d*.67,face+.95-.36*down]],.26,shirt,.045);
    stroke(c,[[d*.67,face+.95-.36*down],[x,y]],.18,man.skin,.04);
    ellipse(c,x,y,.15,.15,man.skin,0,.035);
    if(down>.1) for(let i=0;i<4;i++) {
      const f=(p*4+i/4)%1;
      drop(c,sway+d*(.24+.97*f*down),face+.12+1.45*f*f-.31*f,.24*down,-d*.55);
    }
    if(p>.25 && p<.42) {
      const t=(p-.25)/.17;
      ellipse(c,d*(.53+.46*t),base-.07-.21*t,.22*(1-t),.14*(1-t),'#f8e8d6bf');
    }
  }
  c.restore();
}

export function drawMoods(c,seats,layout,t) {
  for(const sv of seats) {
    const man=sv.man;
    if(!sv.occ || !man || man.walk || man.reactionHidden) continue;
    if(man.sobbing!=null) { cry(c,man,man.sobbing,layout,layout.seats[sv.seat]); continue; }
    if(man.phone) drawPhone(c,man,t);
    if(!(sv.dizzy>0 && sv.dizzy<1)) continue;
    const {head,b}=man.sk;
    c.save();
    c.translate(head.x,head.y-.68*b);
    c.scale(b,b);
    c.globalAlpha=Math.min(1,Math.sin(sv.dizzy*Math.PI)*3);
    for(let i=0;i<3;i++) {
      const theta=(sv.dizzy*1.25+i/3)*tau;
      const x=.74*Math.cos(theta), y=.17*Math.sin(theta);
      ellipse(c,x,y,.16,.12,'#ffd749',0,.025);
      ellipse(c,x+.08,y-.09,.103,.10,'#ffea76',0,.019);
      ellipse(c,x+.11,y-.11,.022,.022,ink);
      ellipse(c,x+.19,y-.06,.057,.028,'#fb8836');
    }
    c.restore();
  }
}
