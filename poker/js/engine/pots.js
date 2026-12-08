// Side-pot maths.
//
// buildPots(contributions)
//   contributions: [{ seat, amount, folded }] = total chips each player put into the pot
//   this hand (only chips that compete for pots: the table passes BB-ante dead money
//   separately). Returns [{ amount, eligible: seat[] }] with the main pot first.
//
//   Algorithm: the pot "levels" are the distinct contribution amounts of players who
//   have NOT folded (an all-in player caps a level). For each level L (ascending), the pot
//   holds sum(min(c, L) - min(c, prevL)) over EVERY contributor (folded chips count) and
//   is contested by the non-folded players whose contribution is >= L.
//   Chips a folded player put in above the highest live level (only possible with odd
//   forced-bet situations, e.g. a partial ante against an all-in) are added to the last
//   pot so chips are always conserved.
//   If nobody is live (degenerate input) everything goes into one pot with eligible [].
//
// splitPot(amount, winnerSeats, buttonSeat, seatCount)
//   Equal shares; the odd chips (amount % winners) go one each to the winners in
//   clockwise order starting from the first seat to the left of the button
//   (TDA: odd chip to the first winner left of the button). The button seat may be a
//   dead/empty seat index. Returns [{ seat, amount }] in that clockwise order.

/**
 * @param {{seat:number, amount:number, folded:boolean}[]} contributions
 * @returns {{amount:number, eligible:number[]}[]}
 */
export function buildPots(contributions) {
  const contribs = contributions.filter((c) => c.amount > 0);
  for (const c of contribs) {
    if (!Number.isInteger(c.amount)) throw new Error(`buildPots: non-integer amount ${c.amount}`);
  }
  const live = contribs.filter((c) => !c.folded);
  const total = contribs.reduce((s, c) => s + c.amount, 0);
  if (total === 0) return [];
  if (live.length === 0) return [{ amount: total, eligible: [] }];

  const levels = [...new Set(live.map((c) => c.amount))].sort((a, b) => a - b);
  const pots = [];
  let prev = 0;
  for (const level of levels) {
    let amount = 0;
    for (const c of contribs) amount += Math.min(c.amount, level) - Math.min(c.amount, prev);
    const eligible = live.filter((c) => c.amount >= level).map((c) => c.seat).sort((a, b) => a - b);
    if (amount > 0) pots.push({ amount, eligible });
    prev = level;
  }
  // Folded chips above the highest live level (rare): add to the last pot.
  let over = 0;
  for (const c of contribs) if (c.amount > prev) over += c.amount - prev;
  if (over > 0) pots[pots.length - 1].amount += over;
  return pots;
}

/**
 * Split a pot between tied winners. The pot is broken down to the smallest chip in play (`unit`, TDA:
 * "split down to the lowest denomination in play"): each winner gets an equal number of those chips and the
 * odd chip(s) go one at a time to the winners clockwise from the button. A part of the pot below one
 * `unit` (only possible after an odd all-in) is split the same way in single chips. unit = 1 is the plain
 * 1-chip split.
 * @param {number} amount
 * @param {number[]} winnerSeats
 * @param {number} buttonSeat
 * @param {number} seatCount
 * @param {number} [unit=1] smallest chip in play (config/structures.js chipUnitFor)
 * @returns {{seat:number, amount:number}[]}
 */
export function splitPot(amount, winnerSeats, buttonSeat, seatCount, unit = 1) {
  if (!winnerSeats || winnerSeats.length === 0) throw new Error('splitPot: no winners');
  if (!Number.isInteger(amount) || amount < 0) throw new Error(`splitPot: bad amount ${amount}`);
  const n = winnerSeats.length;
  const btn = Number.isInteger(buttonSeat) ? buttonSeat : -1;
  // clockwise distance from the button: the seat left of the button is 1, the button itself is seatCount
  const dist = (s) => {
    const d = (((s - btn) % seatCount) + seatCount) % seatCount;
    return d === 0 ? seatCount : d;
  };
  const ordered = [...new Set(winnerSeats)].sort((a, b) => dist(a) - dist(b));
  if (ordered.length !== n) throw new Error('splitPot: duplicate winner seats');
  const u = Number.isInteger(unit) && unit > 1 ? unit : 1;
  const rest = amount % u;              // below one chip of the unit (odd all-ins only)
  const chips = (amount - rest) / u;    // whole chips of the smallest denomination in play
  const share = Math.floor(chips / n);
  let odd = chips - share * n;
  const restShare = Math.floor(rest / n);
  let oddRest = rest - restShare * n;
  return ordered.map((seat) => {
    let a = share * u + restShare;
    if (odd > 0) { a += u; odd--; }
    if (oddRest > 0) { a += 1; oddRest--; }
    return { seat, amount: a };
  });
}

/** Sum of pot amounts. */
export function potTotal(pots) {
  return pots.reduce((s, p) => s + p.amount, 0);
}
