import { botFace } from './cast.js';

// Only these choices cross the room boundary. All actual artwork is local.
export const HAIRSTYLES = ['Crew cut', 'Side part', 'Curls', 'Bob', 'Layers', 'High bun', 'Shaved', 'Curtains', 'Ponytail', 'Fade', 'Fringe', 'Waves'];
export const TONES = ['#ffe0bc', '#f0b78c', '#cd8c60', '#a26748', '#754737', '#512f25'];
export const HAIR_COLORS = ['#231b21', '#553124', '#9f4828', '#d39a51', '#cac1b7', '#583869'];
export const DEFAULT_AVATAR = Object.freeze({ face: 'neutral', cut: 1, tone: 1, color: 1 });
export const ACCESSORIES = Object.freeze({ sunglasses: 'Sunglasses', beanie: 'Beanie', headphones: 'Headphones' });

export function cleanAvatar(a) {
  const pick = (k, options) => Number.isInteger(a?.[k]) && a[k] >= 0 && a[k] < options.length ? a[k] : DEFAULT_AVATAR[k];
  return {
    face: ['male', 'female'].includes(a?.face) ? a.face : 'neutral',
    ...([1, 2].includes(a?.beard) ? { beard: a.beard } : {}),
    ...(a?.sunglasses === true ? { sunglasses: true } : {}),
    ...(a?.beanie === true ? { beanie: true } : {}),
    ...(a?.headphones === true ? { headphones: true } : {}),
    cut: pick('cut', HAIRSTYLES), tone: pick('tone', TONES), color: pick('color', HAIR_COLORS),
  };
}

// Preferred cuts first, with extra looks in case the entire table shares a face.
const botCuts = {
  male: [0, 1, 2, 6, 7, 9, 10, 8, 11, 5, 4, 3],
  female: [3, 4, 5, 8, 11, 7, 2, 10, 1, 0, 9, 6],
};

// Seeded looks also support older saved seats which have only seed and country.
// Avoid repeated silhouettes in the opening lineup without drawing more game RNG.
export function botAvatar(seed, usedCuts, name) {
  const face = botFace(name) || (seed & 1 ? 'female' : 'male');
  const cuts = botCuts[face];
  const preferred = (seed >>> 11) % 7;
  let cut = cuts[preferred];
  if (usedCuts?.has(cut)) cut = cuts.find(id => !usedCuts.has(id)) ?? cut;
  usedCuts?.add(cut);
  return cleanAvatar({
    cut, tone: (seed >>> 3) % TONES.length, color: (seed >>> 7) % 5,
    beard: face === 'female' ? 0 : (seed >>> 20) % 3,
    face,
    sunglasses: ((seed >>> 16) & 7) === 0,
    beanie: ((seed >>> 23) & 7) === 0,
    headphones: ((seed >>> 26) & 7) === 0,
  });
}
