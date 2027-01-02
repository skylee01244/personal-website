import { DANCES, REACTIONS, validReaction } from '../config/reactions.js';
import { burst, ease, limit, prop, soaked, tau } from './reactionArt.js';
import { adjacentSeats, character, peek, stageFor } from './reactionMoves.js';

const symbols = new Map(REACTIONS.map(([k,emoji]) => [k,emoji]));
const dances = new Set(DANCES.map(([k]) => k));
const response = { tomato:1.98, pie:1.98, chair:2.7, table:2.7, rose:2.35, water:8 };
const release = .28, impact = .94;

export function duration(kind,reduced) {
  if (reduced) return 1.1;
  if (dances.has(kind)) return 2.55;
  if (kind==='peek') return 2.1;
  return symbols.has(kind) ? 1.45 : impact+response[kind];
}

function emoji(c, symbol, x, y, size) {
  c.save();
  c.font = size + 'px "Apple Color Emoji","Segoe UI Emoji","Noto Color Emoji",sans-serif';
  c.textAlign = 'center';
  c.textBaseline = 'middle';
  c.shadowColor = '#071e1bd9';
  c.shadowBlur = 6;
  c.fillText(symbol,x,y);
  c.restore();
}

// A prop winds up in the sender's hand before following a ballistic arc.
// A short tail tapers toward the release point. Limit lift near the top edge.
function launch(c,kind,start,end,dir,t,size) {
  const sw=ease((t-.15)/.14);
  const x=start.x+dir*start.k*(-4+44*sw), y=start.y+start.k*(-45+30*sw);
  const u=limit((t-release)/(impact-release));
  const lift=Math.min(140,Math.min(y,end.y)*.64,Math.hypot(end.x-x,end.y-y)*.34);
  const point=p=>[x+(end.x-x)*p,y+(end.y-y)*p-4*lift*p*(1-p)];
  const big=kind==='chair' || kind==='table';
  const scale=(big?1.25:1)*size*(.66+.34*sw);
  c.save();
  if (u>0) for (let i=1;i<7;i++) {
    const a=Math.max(0,u-i*.033);
    const [xx,yy]=point(a);
    c.beginPath(); c.arc(xx,yy,(7-i)*.024*size,0,tau);
    c.fillStyle='#fff1ba94'; c.fill();
  }
  prop(c,kind,...point(u),scale,dir*(tau*(big?1:2)*u-.33*(1-sw)));
  c.restore();
}

// Figure cues share the normal player layer, below the plates, stack labels
// and cards. Moving props and emoji have a small independent overlay. The
// demo also works with just the overlay and no poker renderer attached.
export function reactionLayer(stage,renderer) {
  const layer=document.createElement('canvas');
  layer.className='reaction-fx';
  layer.setAttribute('aria-hidden','true');
  const ctx=layer.getContext('2d');
  let active=[], frame, attached;
  const poses=new Map();
  const wet=new Map();
  const hidden=new Set();
  function restore() {
    for (const man of hidden) man.reactionHidden=false;
    hidden.clear();
  }
  function detach() {
    restore();
    if (attached?.drawReactions===drawBodies) {
      attached.drawReactions=null;
      // Also repaint a motionless table with idle animation turned off.
      attached._lastDraw=0;
      attached._wake();
    }
    attached=null;
  }
  function clear() {
    cancelAnimationFrame(frame);
    active=[];
    poses.clear();
    wet.clear();
    detach();
    layer.remove();
    layer.width=layer.height=0;
  }
  function drawBodies(c,boardVisible=true) {
    const L=renderer()?.L;
    if (!L) return;
    c.save();
    if (boardVisible && L.boardRect) {
      const {x0,y0,x1,y1}=L.boardRect;
      c.beginPath(); c.rect(0,0,L.W,L.H); c.rect(x0,y0,x1-x0,y1-y0); c.clip('evenodd');
    }
    for (const [man,q] of poses) {
      if (man.walk) continue;
      if (q.kind==='peek') peek(c,man,q.from,q.to,q.unit,q.t,q.adjacent,q.heroRect);
      else character(c,man,q.spot,q.kind,q.t,q.dir);
    }
    c.restore();
  }
  function draw(now) {
    const r=renderer(), L=r?.L;
    if (!L || document.hidden) return clear();
    const size=limit(L.u*1.79,34,61);
    const dpr=Math.min(2,window.devicePixelRatio || 1);
    const w=Math.round(L.W*dpr), h=Math.round(L.H*dpr);
    if (layer.width!==w || layer.height!==h) { layer.width=w; layer.height=h; }
    ctx.setTransform(dpr,0,0,dpr,0,0);
    ctx.clearRect(0,0,L.W,L.H);
    poses.clear();
    wet.clear();
    const seat=id=>r.seats.find(s=>s.occ && s.id===id && s.man && !s.leaving && !s.busted);
    active=active.filter(effect=>{
      const {fromId,targetId,kind,born,life,reduced}=effect;
      const age=Math.max(0,(now-born)/1000);
      if (age>=life) return false;
      const actor=seat(fromId), target=targetId && seat(targetId);
      if (!actor || (targetId && !target)) return false;
      const S=L.seats[actor.seat], T=target && L.seats[target.seat];
      const start=S.head, end=T?.head;
      const dir=(end && Math.sign(end.x-start.x)) || (start.x<L.W/2 ? 1 : -1);
      ctx.save();
      ctx.globalAlpha=reduced?1:Math.min(1,age*14,(life-age)*6);
      if (symbols.has(kind)) {
        const up=start.y<size*1.9 ? 1 : -1;
        const lift=reduced?0:Math.sin(Math.min(age*3.5,1)*Math.PI*.5)*.5+age*.32;
        const y=limit(start.y+up*size*(.88+lift),size*.65,L.H-size*.65);
        emoji(ctx,symbols.get(kind),limit(start.x,size*.58,L.W-size*.58),y,size*1.1);
      } else if (dances.has(kind)) {
        poses.set(actor.man,{kind,t:reduced ? .117 : age,dir:1,spot:stageFor(L,S)});
      } else if (kind==='peek') {
        if (reduced) emoji(ctx,'👀',start.x,start.y,size);
        else poses.set(actor.man,{kind,t:age,from:start,to:{x:end.x,y:Math.max(L.u,end.y-L.u)},unit:L.u,
          heroRect:S.hero ? L.heroCardsRect : null,
          adjacent:adjacentSeats(actor.seat,target.seat,L.seats.length)});
      } else if (reduced) {
        prop(ctx,kind,end.x,limit(end.y-size*.65,size*.62,L.H-size*.62),size);
      } else if (age<impact) {
        const spot=stageFor(L,S);
        if (age<release+.22) poses.set(actor.man,{kind:'throw',t:age,dir,spot});
        launch(ctx,kind,spot,end,dir,age,size);
      } else {
        const t=age-impact;
        if (t<.59) burst(ctx,kind,end,t/.59,size);
        // Long-lasting wet hair follows the regular animated figure. It
        // never reserves the sender's next move or suppresses another dance.
        if (kind==='water') {
          const sk=target.man.sk;
          const posed=T.b && sk?.headR>0;
          wet.set(target.man,{head:posed?sk.head:end,r:posed?sk.headR:1.1*L.u,t});
        } else {
          // Fall into open space when a seat is on the edge of the screen.
          const spot=stageFor(L,T);
          const side=end.x<L.W*.21?1:end.x>L.W*.79?-1:dir;
          poses.set(target.man,{kind,t,dir:side,spot});
        }
      }
      ctx.restore();
      return true;
    });
    if (!active.length) return clear();
    for (const [man,q] of wet) if (!poses.has(man)) soaked(ctx,q.head,q.r,q.t);
    if (attached && (attached!==r || !poses.size)) detach();
    if (poses.size && 'drawReactions' in r) {
      restore();
      for (const man of poses.keys()) {
        man.reactionHidden=true;
        hidden.add(man);
      }
      if (!attached) {
        attached=r;
        r.drawReactions=drawBodies;
        r._wake();
      }
    } else if (poses.size) drawBodies(ctx);
    frame=requestAnimationFrame(draw);
  }
  function play({fromId,targetId,kind}) {
    if (!validReaction(kind,targetId) || fromId===targetId) return;
    const reduced=matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (!active.length) {
      stage.append(layer);
      frame=requestAnimationFrame(draw);
    }
    // A splash refreshes existing wet hair on that seat on impact.
    active.push({fromId,targetId,kind,born:performance.now(),life:duration(kind,reduced),reduced});
  }
  return {play,clear};
}
