// Keep hand-reading advice aligned with the randomly permuted suits.
const suitNames = { c:'clubs',d:'diamonds',h:'hearts',s:'spades' };
export function suitText(mapSuit) {
  return str => str.replace(/\b(?:club|diamond|heart|spade)s?\b/gi, word => {
    const suit = suitNames[mapSuit(word[0].toLowerCase())];
    const result = word.endsWith('s') ? suit : suit.slice(0,-1);
    return word[0] === word[0].toUpperCase() ? result[0].toUpperCase()+result.slice(1) : result;
  });
}
