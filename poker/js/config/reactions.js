// Only fixed IDs cross the wire. The host supplies the sender and verifies
// the target against the current table, including when a seat was refilled.
export const REACTIONS = [
  ['laugh', '😂', 'Laugh'], ['cool', '😎', 'Cool'], ['fire', '🔥', 'On fire'],
  ['shock', '😱', 'Shocked'], ['love', '❤️', 'Love'], ['clap', '👏', 'Applaud'],
];
export const THROWS = [
  ['tomato', '🍅', 'Tomato'], ['water', '💧', 'Splash'], ['rose', '🌹', 'Rose'],
  ['chair', '🪑', 'Chair'], ['table', '🪵', 'Table'], ['pie', '🥧', 'Cream pie'],
];
export const DANCES = [
  ['dance', 'L', 'Take the L'], ['chicken', '🐔', 'Chicken'], ['shuffle', '🕺', 'Smug strut'],
];
export const PEEK = ['peek', '👀', 'Sneak a peek'];
export const DIRECTED = [...THROWS, PEEK];
export const DEALER_TARGET = '@dealer';
export const COMPLAINT = ['complain','📣','Complain to dealer'];
export const SOLO = [...REACTIONS, ...DANCES, COMPLAINT];
export const COOLDOWN = 1800;
export function validReaction(kind, targetId) {
  if (targetId===DEALER_TARGET) return THROWS.some(([id])=>id===kind);
  if (DIRECTED.some(([id]) => id === kind)) return typeof targetId === 'string' && targetId.length > 0 && targetId.length <= 64;
  return targetId == null && SOLO.some(([id]) => id === kind);
}
