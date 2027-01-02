// Only these choices cross the room boundary. All actual artwork is local.
export const HAIRSTYLES = ['Crew cut', 'Side part', 'Curls', 'Bob', 'Layers', 'High bun', 'Shaved', 'Curtains', 'Ponytail', 'Fade', 'Fringe', 'Waves'];
export const TONES = ['#ffe0bc', '#f0b78c', '#cd8c60', '#a26748', '#754737', '#512f25'];
export const HAIR_COLORS = ['#231b21', '#553124', '#9f4828', '#d39a51', '#cac1b7', '#583869'];
export const DEFAULT_AVATAR = Object.freeze({ face: 'neutral', cut: 1, tone: 1, color: 1 });

export function cleanAvatar(a) {
  const pick = (k, options) => Number.isInteger(a?.[k]) && a[k] >= 0 && a[k] < options.length ? a[k] : DEFAULT_AVATAR[k];
  return {
    face: ['male', 'female'].includes(a?.face) ? a.face : 'neutral',
    ...([1, 2].includes(a?.beard) ? { beard: a.beard } : {}),
    cut: pick('cut', HAIRSTYLES), tone: pick('tone', TONES), color: pick('color', HAIR_COLORS),
  };
}

// Seeded looks also support older saved seats which have only seed and country.
// Avoid repeated silhouettes in the opening lineup without drawing more game RNG.
export function botAvatar(seed, usedCuts) {
  let cut = (seed >>> 11) % HAIRSTYLES.length;
  if (usedCuts && usedCuts.size < HAIRSTYLES.length) {
    while (usedCuts.has(cut)) cut = (cut + 1) % HAIRSTYLES.length;
    usedCuts.add(cut);
  }
  return cleanAvatar({
    cut, tone: (seed >>> 3) % TONES.length, color: (seed >>> 7) % 5,
    beard: seed & 1 ? 0 : (seed >>> 20) % 3,
    face: seed & 1 ? 'female' : 'male',
  });
}
