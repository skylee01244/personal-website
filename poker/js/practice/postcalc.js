// A finite response tree, not a claim about unrestricted NLHE equilibrium.
// Weights are likelihoods per available concrete combination. For multiple
// opponents multiply *before* normalizing so shared cards have zero mass.
import { makeDeck, cardIndex, parseCards, SUITS } from '../engine/cards.js';
import { evaluate, scoreIndices } from '../engine/evaluator.js';

const deck = makeDeck();

function expand(token) {
  if (token.length === 4) return [parseCards(token)];
  if (!/^[2-9TJQKA]{2}[os]?$/.test(token)) throw new Error('Invalid combo ' + token);
  const [a,b,kind] = token;
  const hands = [];
  for (const s of SUITS) for (const t of SUITS) {
    if (a === b && s >= t) continue;
    if (kind === 's' && s !== t || kind === 'o' && s === t) continue;
    hands.push([a + s, b + t]);
  }
  return hands;
}

function combinations(groups, known) {
  const seen = new Set(), out = [];
  for (const group of groups) {
    if (!(group.weight > 0)) throw new Error('Invalid weight');
    for (const token of group.hands.split(' ')) for (const cards of expand(token)) {
      if (cards.some(c => known.has(c))) continue;
      const key = cards.slice().sort().join('');
      if (seen.has(key)) throw new Error('Repeated hand ' + token);
      seen.add(key);
      out.push({ cards, group });
    }
  }
  return out;
}

// Exact fractional share of the final pot, including ties. The caller always
// closes the action on draws. Burn cards remain unknown and integrated out.
export function equityAgainst(hero, board, hands) {
  const known = new Set([...hero,...board,...hands.flat()]);
  const missing = 5 - board.length;
  const remaining = missing ? deck.filter(c => !known.has(c)).map(cardIndex) : [];
  const rows = [hero,...hands].map(cards => [...cards,...board].map(cardIndex));
  let share = 0, trials = 0;
  function evaluateOne() {
    const score = scoreIndices(rows[0]);
    trials++;
    let ties = 1;
    for (let k = 1; k < rows.length; k++) {
      const other = scoreIndices(rows[k]);
      if (score < other) return;
      if (score === other) ties++;
    }
    share += 1 / ties;
  }
  if (!missing) evaluateOne();
  else for (let i = 0; i < remaining.length; i++) {
    for (const row of rows) row[7 - missing] = remaining[i];
    if (missing === 1) evaluateOne();
    else for (let j = i + 1; j < remaining.length; j++) {
      for (const row of rows) row[6] = remaining[j];
      evaluateOne();
    }
  }
  return share / trials;
}

export function solve(hero, board, ranges, rng) {
  evaluate([...hero,...board]); // validates public cards
  const known = new Set([...hero,...board]);
  const pools = ranges.map(groups => combinations(groups,known));
  const groups = new Map();
  let total = 0, sample = null, deals = 0;
  const selected = [];
  function visit(i, weight) {
    if (i === pools.length) {
      const hands = selected.map(s => s.cards);
      const share = equityAgainst(hero,board,hands);
      const key = selected[0].group;
      const row = groups.get(key) || { group:key, mass:0, share:0, deals:0 };
      row.share += share * weight;
      row.mass += weight;
      row.deals++;
      groups.set(key,row);
      total += weight;
      deals++;
      // Weighted reservoir sampling avoids retaining the full joint tree.
      if (rng.next() * total < weight) sample = hands;
      return;
    }
    for (const choice of pools[i]) {
      const [a,b] = choice.cards;
      if (known.has(a) || known.has(b)) continue;
      known.add(a); known.add(b);
      selected.push(choice);
      visit(i+1,weight * choice.group.weight);
      selected.pop();
      known.delete(a); known.delete(b);
    }
  }
  visit(0,1);
  if (!total) throw new Error('No legal deals');
  const rows = Array.from(groups.values(), r => ({
    group:r.group, weight:r.mass/total, equity:r.share/r.mass, deals:r.deals,
  }));
  const equity = rows.reduce((sum,r) => sum + r.weight*r.equity,0);
  const unseen = deck.filter(c => !known.has(c) && !sample.some(cards => cards.includes(c)));
  const n = unseen.length;
  const runouts = board.length === 5 ? 1 : board.length === 4 ? n : n*(n-1)/2;
  const runout = board.length < 5 ? rng.shuffle(unseen).slice(0,5-board.length) : [];
  return { equity, rows, deals, runouts, sample, runout };
}

// Only heads-up river spots offer bets or raises. All other nodes terminate
// in a check, call or fold. "amount" includes a call when facing a bet.
export function riverEV(rows, pot, toCall, amount) {
  let called = 0, shares = 0;
  for (const row of rows) {
    if (row.group.ceiling >= amount) {
      called += row.weight;
      shares += row.weight*row.equity;
    }
  }
  const calledPot = pot + amount + (amount - toCall);
  const ev = (1-called)*pot + shares*calledPot - called*amount;
  return { ev, called, equity:called ? shares/called : null, calledPot };
}
