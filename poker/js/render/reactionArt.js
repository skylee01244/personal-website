// Local vector props. The same object can be held, thrown, or left on the
// floor. All coordinates in prop() are relative to a 64-unit drawing.
export const tau = 2 * Math.PI;
export const ink = '#211924';
export const limit = (x, a=0, b=1) => Math.min(b, Math.max(a,x));
export function ease(t) { t = limit(t); return t*t*(3-2*t); }
export function ellipse(c,x,y,rx,ry,fill,angle=0,edge=0) {
  c.beginPath(); c.ellipse(x,y,rx,ry,angle,0,tau);
  c.fillStyle=fill; c.fill();
  if (edge) { c.strokeStyle=ink; c.lineWidth=edge; c.stroke(); }
}
export function stroke(c, points, w, color, edge=0) {
  c.lineCap=c.lineJoin='round';
  c.beginPath();
  for (const p of points) c.lineTo(...p);
  if (edge) { c.strokeStyle=ink; c.lineWidth=w+edge*2; c.stroke(); }
  c.strokeStyle=color; c.lineWidth=w; c.stroke();
}
const art = new Map();
export function shape(c, d, fill, edge=0) {
  if (!art.has(d)) art.set(d,new Path2D(d));
  const path=art.get(d);
  c.fillStyle=fill; c.fill(path);
  if (edge) { c.lineWidth=edge; c.strokeStyle=ink; c.stroke(path); }
}
export function heart(c,x,y,size,angle=0) {
  c.save(); c.translate(x,y); c.rotate(angle); c.scale(size/28,size/28);
  shape(c,'M0-7C-9-21-24-5 0 13C24-5 9-21 0-7Z','#ff4a70',1.8);
  ellipse(c,-7,-6,3,1.5,'#ffdbdd',-.8);
  c.restore();
}
export function drop(c,x,y,size,angle=0) {
  c.save(); c.translate(x,y); c.rotate(angle); c.scale(size/20,size/20);
  shape(c,'M0-11Q-14 9 0 10Q14 9 0-11Z','#4cc9ff',1.3);
  ellipse(c,-3,2,1.2,3,'#f7ffff',.25);
  c.restore();
}
export function star(c,x,y,size,angle=0) {
  c.save(); c.translate(x,y); c.rotate(angle); c.scale(size/24,size/24);
  shape(c,'M0-13L4-4L13-3L6 3L8 12L0 7L-8 12L-6 3L-13-3L-4-4Z','#ffe37e',2);
  c.restore();
}
export function prop(c,kind,x,y,size,angle=0) {
  c.save(); c.translate(x,y); c.rotate(angle); c.scale(size/64,size/64);
  c.lineJoin=c.lineCap='round';
  if (kind==='chair') {
    for (const side of [-1,1]) {
      stroke(c,[[side*10,3],[side*15,27]],4,'#995031',2);
      stroke(c,[[side*17-5,6],[side*20-5,31]],5,'#edab66',2);
    }
    stroke(c,[[-20,7],[-24,-28]],5,'#d7894b',2);
    stroke(c,[[7,3],[3,-29]],5,'#d7894b',2);
    shape(c,'M-26-29Q-9-35 6-30L8-14Q-9-17-24-12Z','#f7bd74',2.7);
    stroke(c,[[-21,-23],[-2,-25]],2.4,'#fff0ae');
    shape(c,'M-21 0L11-3L25 4L25 10L-10 13L-22 9Z','#c2723d',2.8);
    shape(c,'M-21 0L11-4L25 4L-10 7Z','#ffd18a',1.7);
  } else if (kind==='table') {
    for (const s of [-1,1]) {
      stroke(c,[[s*18,-8],[s*20,16]],5,'#995031',2);
      stroke(c,[[s*24,-2],[s*26,24]],6,'#e69652',2);
    }
    shape(c,'M-34-6L-25-19H25L34-6V2H-34Z','#c5713e',3);
    shape(c,'M-34-6L-25-19H25L34-6Z','#ffcc88',2);
    stroke(c,[[-19,-12],[9,-12]],2,'#ffeba2');
    stroke(c,[[-29,-2],[20,-2]],2,'#eb9654');
  } else if (kind==='rose') {
    stroke(c,[[-12,30],[4,-10]],4,'#58bc6c',2);
    shape(c,'M-7 18Q-2 0 21 6Q14 20-7 18M-6 10Q-22 8-22-8Q-8-6-6 10Z','#51ca78',2);
    shape(c,'M1 1C-13-3-17-31 6-28C26-31 29-6 12 2Z','#f13b63',2.8);
    shape(c,'M-9-24Q2-27 11-10Q0-11-9-24M19-25Q17-10-4-5Q0-17 19-25Z','#af1649',1.8);
    stroke(c,[[-4,-24],[3,-21]],3,'#ffa2a9');
  } else if (kind==='tomato') {
    ellipse(c,0,3,25,22,'#ee4026',0,3);
    shape(c,'M-25 2Q-11 26 22 10Q14 26-4 24Q-21 23-25 2Z','#be2826');
    shape(c,'M-19-17L-6-20L-2-29L4-21L19-20L7-15L12-8L-1-13L-13-9L-10-16Z','#77bf4f',2);
    ellipse(c,-13,-3,7,3,'#ffb586',-.65);
  } else if (kind==='water') {
    drop(c,0,0,56);
    ellipse(c,5,13,6,2,'#82efff',-.63);
  } else if (kind==='pie') {
    shape(c,'M-28 2Q-30-10-19-11Q-16-19-10-17Q-4-25 6-17Q20-19 21-9Q29-8 28 3Z','#fff4d7',3);
    stroke(c,[[1,-22],[6,-29]],2,'#55a66a',1);
    ellipse(c,0,-20,6,6,'#f93f53',0,2);
    shape(c,'M-29 2H29L21 16Q0 23-21 16Z','#d98946',3);
    stroke(c,[[-28,2],[28,2]],6,'#ffc676',2);
    for (const x of [-14,-4,6,16]) stroke(c,[[x,8],[x-2,13]],2,'#925338');
  }
  c.restore();
}

// Persistent water follows the live head and shoulders, including during
// normal poker animations. The bright rim and separate drips read at phone size.
export function soaked(c,head,r,age) {
  c.save(); c.translate(head.x,head.y); c.scale(r/20,r/20);
  c.globalAlpha *= 1-ease((age-6.5)/1.5);
  shape(c,'M-19 2Q-23-22-1-22Q22-23 19 9L14-3L11 4L6-9L1-5L-7-9L-14 5L-15-4Z','#1071aaad');
  shape(c,'M-15 22Q-2 33 16 22L10 46L5 36L2 47L-5 35L-11 40Z','#03579170');
  stroke(c,[[-16,-7],[-12,-14],[-6,-16]],2.8,'#a8efff');
  stroke(c,[[9,-14],[15,-9],[17,-4]],2,'#57c8ff');
  for (let i=0;i<5;i++) {
    const p=(age*(.68+.12*i)+i*.38)%1;
    const x=[-16,19,-10,13,1][i], y=i===4?-10:3;
    c.save(); c.globalAlpha *= 1-ease((p-.65)/.35);
    drop(c,x,y+p*p*61,6+6*Math.sin(p*Math.PI)); c.restore();
  }
  c.restore();
}

export function burst(c,kind,point,p,size) {
  const colors = {
    tomato:['#ff552b','#bc2a1a','#ffbf61'], water:['#3fb9ff','#93e9ff','#e0ffff'],
    pie:['#fff7db','#f1d7a7','#fffaf5'], rose:['#ff7892','#ef3767','#ffd2dc'],
    wood:['#ffd475','#ffefbb','#d16f47'],
  };
  const palette=colors[kind] || colors.wood;
  c.save(); c.translate(point.x,point.y); c.scale(size/48,size/48);
  c.globalAlpha *= 1-ease((p-.5)*2);
  for (let i=0;i<15;i++) {
    const a=tau*i/15, dist=(19+i%4*8)*(2*p-p*p)+6;
    const x=Math.cos(a)*dist, y=Math.sin(a)*dist+53*p*p-22*p;
    if (kind==='water' && i%3===0) drop(c,x,y,11,a+1.7);
    else if (kind==='rose' && i%4===0) heart(c,x,y,14,.3*Math.sin(i));
    else if (!colors[kind] && i%2===0) star(c,x,y,15,a+p*3);
    else ellipse(c,x,y,3+i%4,2,palette[i%3],a+p*2);
  }
  c.restore();
}
