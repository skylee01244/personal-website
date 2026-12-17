// Only these choices cross the room boundary. All actual artwork is local.
export const HAIRSTYLES = ['Short', 'Waves', 'Curls', 'Bob', 'Long', 'Bun', 'Shaved'];
export const TONES = ['#ffe0bc', '#f0b78c', '#cd8c60', '#a26748', '#754737', '#512f25'];
export const HAIR_COLORS = ['#231b21', '#553124', '#9f4828', '#d39a51', '#cac1b7', '#583869'];
export const DEFAULT_AVATAR = Object.freeze({ face: 'neutral', cut: 1, tone: 1, color: 1 });

export function cleanAvatar(a) {
  const pick = (k, options) => Number.isInteger(a?.[k]) && a[k] >= 0 && a[k] < options.length ? a[k] : DEFAULT_AVATAR[k];
  return {
    face: ['male', 'female'].includes(a?.face) ? a.face : 'neutral',
    cut: pick('cut', HAIRSTYLES), tone: pick('tone', TONES), color: pick('color', HAIR_COLORS),
  };
}
