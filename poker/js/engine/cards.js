// Card helpers.
//
// A card is a 2-character string: rank from RANKS + suit from SUITS, e.g. 'As', 'Td', '9c'.
// Card index (0..51) = rankIndex * 4 + suitIndex, with rankIndex 0..12 for '2'..'A' and
// suitIndex 0..3 for 'c','d','h','s'. This layout is what evaluator.scoreIndices() expects:
// rank = idx >> 2, suit = idx & 3.

export const RANKS = '23456789TJQKA';
export const SUITS = 'cdhs';

export const SUIT_SYMBOLS = { c: '♣', d: '♦', h: '♥', s: '♠' };
export const RANK_NAMES = ['Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Jack', 'Queen', 'King', 'Ace'];
export const RANK_PLURALS = ['Twos', 'Threes', 'Fours', 'Fives', 'Sixes', 'Sevens', 'Eights', 'Nines', 'Tens', 'Jacks', 'Queens', 'Kings', 'Aces'];

const DECK = [];
for (let r = 0; r < 13; r++) for (let s = 0; s < 4; s++) DECK.push(RANKS[r] + SUITS[s]);
const INDEX = new Map(DECK.map((c, i) => [c, i]));

/** True if `card` is a valid 2-character card string. */
export function isCard(card) {
  return typeof card === 'string' && INDEX.has(card);
}

function check(card) {
  const i = INDEX.get(card);
  if (i === undefined) throw new Error(`Invalid card: ${JSON.stringify(card)}`);
  return i;
}

/** A fresh, ordered 52-card deck (index order: 2c 2d 2h 2s 3c ... As). */
export function makeDeck() {
  return DECK.slice();
}

/** 2..14 (Ace = 14). */
export function rankValue(card) {
  return (check(card) >> 2) + 2;
}

/** 'c' | 'd' | 'h' | 's' */
export function suitOf(card) {
  check(card);
  return card[1];
}

/** Stable index 0..51 (rankIndex * 4 + suitIndex). */
export function cardIndex(card) {
  return check(card);
}

/** Inverse of cardIndex. */
export function cardFromIndex(i) {
  if (!Number.isInteger(i) || i < 0 || i > 51) throw new Error(`Invalid card index: ${i}`);
  return DECK[i];
}

/** 'A♠', '10♥' (T is shown as 10), 'K♦'. */
export function prettyCard(card) {
  check(card);
  const r = card[0] === 'T' ? '10' : card[0];
  return r + SUIT_SYMBOLS[card[1]];
}

/** Parse 'AsKd' or 'As Kd' or ['As','Kd'] into a validated array of cards. */
export function parseCards(input) {
  if (Array.isArray(input)) {
    input.forEach(check);
    return input.slice();
  }
  const s = String(input).replace(/[\s,]+/g, '');
  if (s.length % 2 !== 0) throw new Error(`Cannot parse cards: ${JSON.stringify(input)}`);
  const out = [];
  for (let i = 0; i < s.length; i += 2) {
    const c = s[i].toUpperCase() + s[i + 1].toLowerCase();
    check(c);
    out.push(c);
  }
  return out;
}
