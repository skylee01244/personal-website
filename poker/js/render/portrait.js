// Head radius = 40. Each style has a silhouette, a separate fringe and
// a highlight following the direction of growth. Existing cut IDs stay stable.
import { HAIR_COLORS, TONES, cleanAvatar } from '../config/avatar.js';

const ink = '#271922';
const cuts = [
  { // crew cut
    crown: 'M-38 4Q-44-39-18-41Q10-49 30-36Q42-29 38 4',
    fringe: 'L31-13Q28-24 20-24Q0-19-23-24L-31-16L-35 5Z',
    light: 'M-28-28Q-15-39 4-36M10-36L17-34',
  },
  { // combed side part
    crown: 'M-38 6Q-44-9-40-21L-44-28L-36-27C-33-45 3-56 21-41Q44-40 38 5',
    fringe: 'L33 7Q32-17 19-27C8-13-14-5-31-11L-35 7Z',
    light: 'M-31-22Q-3-22 13-37M-29-28Q-20-39-3-40M26-34Q35-30 34-18',
    detail: 'M-34-16Q-3-12 19-33L22-40M22-30Q27-18 35-15',
  },
  { // curls
    crown: 'M-38 8Q-48 3-42-7C-53-10-48-27-40-27Q-41-41-27-40Q-22-53-9-47Q1-57 12-48Q26-53 31-40Q47-41 44-25Q54-16 44-8Q48 3 38 8',
    fringe: 'Q30 4 31-10Q20-6 16-17Q6-6-5-15Q-18-5-27-15Q-25 2-38 8Z',
    light: 'M-37-21Q-36-30-27-27M-21-35Q-18-43-10-39M1-30Q5-39 13-33M23-27Q31-32 35-24',
    detail: 'M-30-19Q-22-14-18-22M-9-28Q-15-18-4-18M17-41Q26-35 18-29M13-21Q20-16 24-22',
  },
  { // chin-length bob
    crown: 'M-42 2C-42-32-28-48 1-48C35-48 44-21 42 3',
    length: 'Q42 28 46 37Q26 48 0 46Q-30 48-46 37Q-41 23-42 2Z',
    fringe: 'Q43 29 46 37L27 41Q36 26 28-12L10-13L6-22L5-12Q-9-10-28-14Q-31 15-26 41L-46 37Q-41 18-42 2Z',
    light: 'M-35-11Q-33-33-14-39M-26-21L-23-27M32-20Q35-13 35-6',
    detail: 'M-10-38Q-18-33-18-17M20-33Q27-27 27-16M-38 5L-38 30M37 1L38 31',
  },
  { // soft long layers
    crown: 'M-44 0C-43-39-16-52 4-45C29-49 46-29 43 5',
    length: 'C41 24 54 45 50 61Q29 80 0 71Q-32 80-50 61C-55 43-43 21-44 0Z',
    fringe: 'Q40 41 54 55Q36 59 29 40Q31 55 39 65C16 57 44 2 6-32Q1-19-26-10Q-36 9-25 36L-33 31Q-31 52-43 63L-41 49L-53 56Q-40 42-44 0Z',
    light: 'M-36-8Q-28-32-8-37M18-36Q33-28 35-9M-40 18L-40 27',
    detail: 'M4-42Q-5-21-31-16M-36-2Q-40 13-32 23M29-26Q42-6 36 26',
  },
  { // bun
    crown: 'M-38 6C-51-59 51-59 38 6',
    fringe: 'Q31-18 1-28Q-14-17-32-14L-37 10Z',
    light: 'M-32-18Q-27-32-11-36M-21-22L-14-26M16-31Q29-27 31-16',
    detail: 'M-6-43Q-17-30-33-24M6-41Q14-28 29-22',
  },
  null, // shaved
  {
    crown: 'M-38 6Q-50-7-42-29Q-27-54 0-42Q25-55 42-29Q50-10 38 6',
    fringe: 'L33-7Q28-1 15 1Q21-13 0-29Q-17-25-12-2Q-30-4-33-12Z',
    light: 'M-34-19Q-30-34-15-36M-23-15Q-22-26-14-29M14-36Q32-33 34-15',
    detail: 'M0-41L0-29M-5-36Q-19-35-18-9M9-36Q30-24 21-6',
  },
  {
    crown: 'M-38 6C-46-53 43-55 38 7',
    fringe: 'Q34-20 14-29Q5-17-24-18Q-30-16-34 7Z',
    light: 'M-31-17Q-20-34 3-34M23-29L30-21',
    detail: 'M-34-23Q-20-39 7-39M-22-24Q3-22 13-34',
  },
  { // high fade
    crown: 'M-37 4L-39-21L-43-36L-32-33Q-14-51 19-49L18-44L38-47L34-36Q42-24 37 4',
    fringe: 'L29-22Q24-31 11-27L-25-22L-34 6Z',
    light: 'M-29-31Q-14-33-3-42M-10-32L7-40M20-33L27-35',
    detail: 'M-32-25Q-14-26 11-30',
  },
  {
    crown: 'M-38 5Q-48-11-38-33L-28-32Q-11-53 20-44L16-40Q41-40 42-17L46-10L39 4',
    fringe: 'L33-5L24-2L26-12Q16-4 1-5L5-13Q-6-3-18-4L-16-13L-32-8L-35 6Z',
    light: 'M-32-17Q-25-29-11-35M-11-20L-4-26M8-36Q24-37 29-24',
    detail: 'M-20-14L-7-27M2-12Q13-19 11-31M26-15L33-22',
  },
  {
    crown: 'M-43 3C-50-27-28-53 0-43C25-55 49-27 43 4',
    length: 'C65 23 35 35 54 52Q51 75 26 67Q0 79-24 66Q-48 75-54 52C-35 35-65 23-43 3Z',
    fringe: 'C65 23 35 35 54 52Q35 67 27 48C47 30 13 21 30-5Q6-13 0-30Q-8-10-27-6C-12 18-46 22-29 45Q-35 64-54 52C-35 35-65 23-43 3Z',
    light: 'M-37-7Q-35-28-14-36M13-34Q31-30 34-12M39 8Q45 14 40 23M-39 10L-41 19',
    detail: 'M-6-37Q-15-20-31-15M6-37Q14-19 30-14M-37 0C-24 18-48 24-40 45M38-2C26 21 46 24 40 44',
  },
];

const paths = new Map();
function path(d) {
  if (!paths.has(d)) paths.set(d, new Path2D(d));
  return paths.get(d);
}

export function drawPortrait(c, a, x, y, r, view = 'front', facing = 1, mood = {}) {
  const side = view === 'side', back = view === 'back';
  const female = a.face === 'female', male = a.face === 'male';
  const skin = TONES[a.tone], hair = HAIR_COLORS[a.color], cut = cuts[a.cut];
  c.save();
  c.translate(x, y);
  c.scale((side && facing < 0 ? -r : r) / 40, r / 40);
  c.lineJoin = c.lineCap = 'round';
  function shape(d, fill, stroke = ink, width = 2.3) {
    const p = path(d);
    if (fill) { c.fillStyle = fill; c.fill(p); }
    if (stroke) { c.strokeStyle = stroke; c.lineWidth = width; c.stroke(p); }
  }
  function oval(cx, cy, rx, ry, fill, stroke = null) {
    c.beginPath(); c.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2);
    c.fillStyle = fill; c.fill();
    if (stroke) { c.strokeStyle = stroke; c.lineWidth = 2; c.stroke(); }
  }
  const shine = '#fff3cd60', shade = '#20101a55';
  function tiedHair() {
    if (a.cut === 5 && !a.beanie) {
      const bx = side ? -25 : -3;
      oval(bx, -43, 20, 15, hair, ink);
      oval(bx-4, -47, 11, 6, shade);
      oval(bx-8, -50, 6, 2, shine);
      oval(bx, -33, 15, 4, '#c38744', ink);
    }
    if (a.cut === 8) {
      c.save();
      c.translate(side ? -33 : back ? 13 : -23, a.beanie ? -12 : -27);
      if (!side && !back) c.rotate(.17);
      shape('M0 0C-43-15-14 62-31 76Q-19 77-13 65L-18 85Q14 52 0 0Z',hair);
      shape('M-16 9Q-13 35-19 53', null, shine, 4);
      oval(-6,3,10,5,'#c38744',ink);
      c.restore();
    }
  }
  if (!back) tiedHair();
  if (cut?.length && !back) {
    shape(cut.crown + cut.length, hair);
    shape(cut.crown + cut.length, shade, null);
  }
  function ear(ex) {
    oval(ex,8,7,10,skin,ink);
    oval(ex,9,3,5,'#863b354d');
    if (female) oval(ex,17,3,3,'#fbd684',ink);
  }
  ear(-35);
  if (!side) ear(35);
  const jaw = male ? 'M-36 5C-42-53 42-53 36 5L31 26L14 39H-13L-31 26Z'
    : female ? 'M-35 4C-40-52 40-52 35 4Q33 29 5 39Q0 41-5 39Q-33 29-35 4Z'
    : 'M-36 4C-41-53 41-53 36 4Q35 36 0 38Q-35 36-36 4Z';
  shape(jaw, skin);
  c.save(); c.clip(path(jaw));
  shape('M-40-30Q-31 48 36 20L36 41H-41Z','#76312c26',null);
  if (!back && a.beard) {
    c.globalAlpha *= a.beard === 1 ? .32 : .93;
    shape('M-36 3L-29 11Q-25 21-16 20L-8 16H8L17 20Q29 20 36 3L37 47H-38ZM-13 25Q0 33 13 25Q0 16-13 25Z',hair,null);
  }
  c.restore();
  if (cut) {
    const nape = a.cut === 9 || a.cut === 0 ? 'Q30 26 0 28Q-31 28-38 4Z'
      : a.cut === 2 ? 'Q39 24 27 23Q20 37 9 32Q1 42-10 33Q-23 37-27 24Q-39 21-38 8Z'
      : 'Q32 38 1 38Q-34 38-38 5Z';
    const hairPath = cut.crown + (back ? cut.length || nape : cut.fringe);
    shape(hairPath, hair);
    c.save(); c.clip(path(hairPath));
    shape('M-60-10Q-23 13 50-14V85H-60Z', '#1e102929', null);
    shape(cut.light, null, shine, 4);
    if (cut.detail) shape(cut.detail, null, shade, 2);
    if (back) {
      shape(cut.length ? 'M-18-16C-29 5-17 40-27 66M5-10Q20 24 8 63M24-7Q38 12 30 48'
        : 'M-34 7Q-5 27 33 4M-21 22Q-2 32 13 25', null, shade, 3);
      shape(cut.length ? 'M-10-7Q-8 7-10 24M17 5L20 18' : 'M-23-4Q-8 4 8-2', null, '#fff3cd35', 4);
    }
    c.restore();
    if (side) {
      shape('M-38-11L0-22Q-10-8-9 19L-12 33Q-37 22-38-11Z',hair,null);
      ear(-9);
    }
    if (back) tiedHair();
  }
  // Use the same head coordinates for all three views, including the back of
  // the hero's head. The headphones sit over the knit cuff and glasses arms.
  function headgear() {
    if (a.beanie) {
      shape('M-44-12Q-48-53-13-56Q16-62 33-45Q46-33 44-11Z', '#99344a');
      shape('M-35-25Q-32-46-15-49M-15-25Q-14-46-6-51M6-24Q6-41 3-48M28-22Q25-45 14-49', null, '#e26873', 3);
      shape('M-43-26Q-5-36 43-26Q49-24 46-6Q45-2 39-4Q-1-12-39-4Q-46-2-46-8Q-49-23-43-26Z', '#c64756');
      shape('M-38-21Q0-31 38-21', null, '#fa9587', 3);
      shape('M-37-16V-9M-29-18V-11M-21-19V-12M-13-20V-13M-5-20V-13M3-20V-13M11-20V-13M19-19V-12M27-18V-11M35-16V-9', null, '#7d203e', 2.3);
      if (!back) {
        c.save(); c.translate(side ? 22 : 0, -17);
        shape('M-9-9H9V9H-9Z','#f6cf88',ink,1.5);
        shape('M0-6C-11 1-4 5-1 2L-3 6H3L1 2C4 5 11 1 0-6Z',ink,null);
        c.restore();
      }
    }
    if (a.headphones) {
      const top = a.beanie ? -56 : cut ? -49 : -39;
      c.save();
      c.translate(side ? -10 : 0, 0);
      c.scale(1, -top / 50);
      const band = side ? 'M-2 3Q-13-29 7-50' : 'M-44 4Q-49-50 0-50Q49-50 44 4';
      shape(band, null, '#101723', 10);
      shape(band, null, '#7893a7', 4);
      c.restore();
      for (const px of side ? [-10] : [-42, 42]) {
        const width = side ? 15 : 10;
        oval(px, 6, width + 2, 18, '#141c27', ink);
        oval(px, 5, width, 15, '#45c8c1', '#0e1d29');
        oval(px, 5, width - 3, 12, '#223344');
        oval(px - 2, -1, (width - 4) * .55, 2.3, '#92b8d4');
      }
    }
  }
  const shades = a.sunglasses || mood.shades;
  if (back) {
    if (shades) shape('M-34-4L-43-1V8M34-4L43-1V8',null,'#131e2d',5);
    headgear();
    c.restore();
    return;
  }
  c.save();
  c.translate(side ? 17 : ((mood.look || 0) + (mood._lookT || 0)) * 4, (mood.lookDown || 0) * 4);
  if (female) {
    if (!side) oval(-21,14,7,3,'#da494e60');
    oval(side ? 0 : 21,14,7,3,'#da494e60');
  }
  if (shades) {
    shape(side ? 'M-26-1L20-3' : 'M-34-3Q0 1 34-3',null,'#10141c',5);
    for (const ex of side ? [8] : [-16, 16]) {
      c.save(); c.translate(ex, 3);
      if (ex < 0) c.scale(-1,1);
      if (side) c.scale(.82,1);
      shape('M-13-6Q0-11 15-7L12 4Q10 12-3 10Q-11 9-13-6Z','#14324a','#0c121c',3);
      shape('M-8-3L0-5L-7 4ZM4-5L8-5L-2 6Z','#87d9f5',null);
      c.restore();
    }
  } else for (const ex of side ? [5] : [-15,15]) {
    c.save(); c.translate(ex, 4); if (ex < 0) c.scale(-1,1);
    if (male) shape('M-8-10L3-14L10-12L3-10L-7-6Z',ink,null);
    else shape(female ? 'M-8-11Q2-17 10-11' : 'M-7-10Q1-14 8-10',null,ink,female ? 2 : 3);
    if (mood._blink > 0) shape('M-6 1Q0 4 7 1',null,ink,3);
    else {
      const eh = (female ? 7 : male ? 4.7 : 5.8) + (mood.shock || 0) * 2;
      oval(0,0,female ? 7 : 6,eh,'#fff9e9');
      oval(0,0,female ? 5.7 : 4.3,eh,ink);
      oval(1,2,2.6,2,'#955141');
      oval(-1.6,-2,1.7,1.7,'white');
      if (female) shape('M-7-2Q-2-9 6-5L10-7L7-3M5-5L7-9',null,ink,2.8);
      if (male) shape('M-6-4H6',null,ink,2.3);
    }
    c.restore();
  }
  if (side) shape('M17 6L21 12L16 13',skin,ink,1.8);
  else shape(male ? 'M0 6L-3 13L2 14' : 'M-2 12L1 13', null,'#733428a8',2);
  if (mood.cheer > .3 || mood.shock > .5) oval(0,22,7,6,'#65242b');
  else if (mood.slump > .3) shape('M-7 25Q0 18 7 25',null,ink,2.8);
  else if (female) shape('M-10 20Q-3 21 0 19Q5 21 10 19Q1 33-10 20Z','#ad424f','#78323c',1.2);
  else shape(male ? 'M-8 21Q-1 25 8 19' : 'M-8 20Q0 28 8 20',null,ink,3);
  c.restore();
  headgear();
  c.restore();
}

export function paintAvatar(canvas, avatar, view = 'front') {
  const ctx = canvas.getContext('2d');
  ctx.clearRect(0,0,128,128);
  ctx.fillStyle = '#457875';
  ctx.beginPath(); ctx.arc(64,154,64,0,Math.PI*2); ctx.fill();
  ctx.fillStyle = TONES[avatar.tone];
  ctx.fillRect(54,78,20,18);
  drawPortrait(ctx, cleanAvatar(avatar),64,59,38,view);
}
