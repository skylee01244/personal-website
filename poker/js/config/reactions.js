// Only fixed IDs cross the wire. The host supplies the sender and verifies
// the target against the current table, including when a seat was refilled.
export const REACTIONS = [
  ['laugh', '😂', 'Laugh'], ['cool', '😎', 'Cool'], ['fire', '🔥', 'On fire'],
  ['shock', '😱', 'Shocked'], ['love', '❤️', 'Love'], ['clap', '👏', 'Applaud'],
];
export const THROWS = [
  ['tomato', '🍅', 'Tomato'], ['water', '💧', 'Splash'], ['rose', '🌹', 'Rose'],
];
export const COOLDOWN = 1800;
export function validReaction(kind, targetId) {
  if (THROWS.some(([id]) => id === kind)) return typeof targetId === 'string' && targetId.length > 0 && targetId.length <= 64;
  return targetId == null && (kind === 'dance' || REACTIONS.some(([id]) => id === kind));
}
