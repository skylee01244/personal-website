// Decision context: everything the strategy modules need, derived once from a BotView.
//
// Positions (dead-button aware)
//   Preflop action order = dealt-in seats starting left of the BB, ending with the BB.
//   The SB is view.sbSeat (null = dead SB), the BB is view.bbSeat. Every other dealt-in seat
//   gets fromBtn = number of non-blind players acting after it (0 = BTN, 1 = CO, 2 = HJ,
//   3 = LJ, ...), so range widths keyed on fromBtn adapt to 6-10 handed tables
//   automatically (6-max UTG has fromBtn 3, like a 9-max LJ: both open ~17%).
//   Labels: first to act at 4+ non-blind players is UTG, then UTG+1.., the last four are
//   LJ/HJ/CO/BTN. Heads-up, the button posts the SB and acts first preflop ('SB', hu: true).
//   Postflop order starts left of the (possibly dead) button.
//
// Amounts: stackTotal = stack + street bet; effective stack = min(my total, biggest live
// opponent total). cappedPot counts each player's chips only up to what I can still match,
// so pot odds are right when an opponent has me covered.

import { idxOf, classOfIdx } from './ranges.js';
import { chipUnitFor } from '../config/structures.js';

const AGG = new Set(['bet', 'raise', 'allin']);
const STREETS = ['preflop', 'flop', 'turn', 'river'];

export function positionLabel(k, nNonBlind, fromBtn) {
  if (fromBtn === 0) return 'BTN';
  if (k === 0 && nNonBlind >= 4) return 'UTG';
  if (fromBtn === 1) return 'CO';
  if (fromBtn === 2) return 'HJ';
  if (fromBtn === 3) return 'LJ';
  return k === 0 ? 'UTG' : `UTG+${k}`;
}

export function buildContext(view) {
  const legal = view.legal || null;
  const bb = view.bigBlind || (legal && legal.bigBlind) || 1;
  const sbAmt = view.smallBlind || 0;
  const ante = view.ante || 0;
  const anteType = view.anteType || (ante > 0 ? 'bb' : 'none');
  const n = view.seatCount;
  const players = view.players || [];
  const bySeat = new Array(n).fill(null);
  for (const p of players) bySeat[p.seat] = p;
  const seat = view.seat;
  const me = bySeat[seat] || { seat, stack: view.stack, bet: view.myBet, totalIn: 0, folded: false, allIn: false, inHand: true };
  const hole = view.holeCards && view.holeCards.length === 2 ? view.holeCards.map(idxOf) : null;
  const board = (view.board || []).map(idxOf);
  const cls = hole ? classOfIdx(hole[0], hole[1]) : -1;
  const street = view.street;
  const streetNo = Math.max(0, STREETS.indexOf(street));

  const inHand = players.filter((p) => p.inHand);
  const nDealt = inHand.length;
  const live = inHand.filter((p) => !p.folded);
  const opps = live.filter((p) => p.seat !== seat);
  const oppsActive = opps.filter((p) => !p.allIn);

  // ---- positions ----
  const bbSeat = Number.isInteger(view.bbSeat) ? view.bbSeat : view.button;
  const sbSeat = Number.isInteger(view.sbSeat) ? view.sbSeat : null;
  const order = [];
  for (let i = 1; i <= n; i++) {
    const s = (bbSeat + i) % n;
    if (bySeat[s] && bySeat[s].inHand) order.push(s);
  }
  const hu = nDealt === 2;
  const nonBlind = order.filter((s) => s !== sbSeat && s !== bbSeat);
  const pos = {};
  order.forEach((s, i) => {
    if (s === bbSeat) pos[s] = { label: 'BB', fromBtn: -2, idx: i, blind: 'bb' };
    else if (s === sbSeat) pos[s] = { label: hu ? 'SB' : 'SB', fromBtn: -1, idx: i, blind: 'sb' };
    else {
      const k = nonBlind.indexOf(s);
      const fromBtn = nonBlind.length - 1 - k;
      pos[s] = { label: positionLabel(k, nonBlind.length, fromBtn), fromBtn, idx: i, blind: null };
    }
  });
  const myPos = pos[seat] || { label: '?', fromBtn: 0, idx: order.length - 1, blind: null };

  const postOrder = [];
  for (let i = 1; i <= n; i++) {
    const s = (((view.button ?? 0) + i) % n + n) % n;
    if (bySeat[s] && bySeat[s].inHand) postOrder.push(s);
  }
  const activePost = postOrder.filter((s) => !bySeat[s].folded && !bySeat[s].allIn);
  const ip = activePost.length > 0 && activePost[activePost.length - 1] === seat;

  // ---- actions ----
  const acts = view.actions || [];
  const byStreet = { preflop: [], flop: [], turn: [], river: [] };
  for (const a of acts) if (byStreet[a.street]) byStreet[a.street].push(a);

  // preflop summary
  let cur = bb;
  const raises = [];
  const limpers = [];
  let callersSinceRaise = [];
  const seatPre = {};
  byStreet.preflop.forEach((a, i) => {
    (seatPre[a.seat] || (seatPre[a.seat] = [])).push(a);
    if (AGG.has(a.action) && a.to > cur) {
      raises.push({ seat: a.seat, to: a.to, allIn: a.action === 'allin', idx: i, prevBet: cur, callersBefore: callersSinceRaise.length });
      cur = a.to;
      callersSinceRaise = [];
    } else if (a.action === 'call') {
      if (raises.length === 0) limpers.push(a.seat);
      else callersSinceRaise.push(a.seat);
    }
  });
  const pre = {
    raises,
    nRaises: raises.length,
    limpers,
    callers: callersSinceRaise,
    lastRaise: raises.length ? raises[raises.length - 1] : null,
    opener: raises.length ? raises[0].seat : null,
    iRaised: raises.some((r) => r.seat === seat),
    myActions: seatPre[seat] || [],
    seatActions: seatPre,
    aggressor: raises.length ? raises[raises.length - 1].seat : null,
  };

  // per-street aggression summary (postflop)
  const streetInfo = {};
  for (const st of STREETS) {
    const list = byStreet[st];
    let bets = 0, aggressor = null, lastBetTo = 0;
    for (const a of list) {
      if (AGG.has(a.action)) { bets++; aggressor = a.seat; lastBetTo = a.to; }
    }
    streetInfo[st] = { actions: list, bets, aggressor, lastBetTo };
  }
  const cs = streetInfo[street] || { actions: [], bets: 0, aggressor: null };
  const myStreetActs = cs.actions.filter((a) => a.seat === seat);
  const iCheckedThisStreet = myStreetActs.some((a) => a.action === 'check');

  // players who still have to act after me on this street
  const actedThisStreet = new Set(cs.actions.map((a) => a.seat));
  const currentBet = legal ? legal.currentBet : view.currentBet;
  const stillToAct = oppsActive.filter((p) => !actedThisStreet.has(p.seat) || p.bet < currentBet);
  // ... of those, the ones positioned after me in this street's order
  const ordList = street === 'preflop' ? order : postOrder;
  const myOrd = ordList.indexOf(seat);
  const behind = stillToAct.filter((p) => ordList.indexOf(p.seat) > myOrd);

  // ---- amounts ----
  const stack = legal ? legal.stack : view.stack;
  const myBet = legal ? legal.myBet : view.myBet;
  const stackTotal = stack + myBet;
  let maxOpp = 0, maxOppActive = 0;
  for (const p of opps) {
    const t = p.stack + p.bet;
    if (t > maxOpp) maxOpp = t;
    if (!p.allIn && t > maxOppActive) maxOppActive = t;
  }
  const eff = Math.min(stackTotal, maxOpp);
  const myMaxTotal = (me.totalIn || 0) + stack;
  let cappedPot = 0;
  for (const p of players) cappedPot += Math.min(p.totalIn || 0, myMaxTotal);
  const toCall = legal ? legal.callAmount : view.toCall;
  const potOdds = toCall > 0 ? toCall / (cappedPot + toCall) : 0;
  const anteTotal = anteType === 'bb' ? ante : anteType === 'all' ? ante * nDealt : 0;
  const orbitCost = sbAmt + bb + anteTotal;
  const mRatio = orbitCost > 0 ? (stack + (me.totalIn || 0)) / orbitCost : Infinity;

  return {
    view, legal, seat, me, bb, sb: sbAmt, ante, anteType, anteTotal, street, streetNo,
    // smallest chip in play: every bet/raise is a multiple of it, except all-ins (QA-02)
    chipUnit: chipUnitFor({ sb: sbAmt, bb, ante }),
    hole, board, cls, holeCards: view.holeCards,
    players, bySeat, inHand, nDealt, live, opps, oppsActive, nOpps: opps.length,
    order, pos, myPos, hu, postOrder, activePost, ip,
    pre, streetInfo, cs, myStreetActs, iCheckedThisStreet, stillToAct, behind,
    stack, myBet, stackTotal, eff, effBB: eff / bb, maxOpp, maxOppActive,
    pot: view.pot, cappedPot, toCall, potOdds, currentBet,
    mRatio, stackBB: stackTotal / bb,
    tournament: view.tournament || null,
    canRaise: !!(legal && (legal.canRaise || legal.canBet)),
    canCheck: !!(legal && legal.canCheck),
    canCall: !!(legal && legal.canCall),
    minRaiseTo: legal ? legal.minRaiseTo : view.minRaiseTo,
    maxRaiseTo: legal ? legal.maxRaiseTo : view.maxRaiseTo,
  };
}

/** Is seat `s` in position (acts after) relative to seat `t` postflop? */
export function actsAfter(ctx, s, t) {
  return ctx.postOrder.indexOf(s) > ctx.postOrder.indexOf(t);
}

/** Chips of a player at the start of the hand (current stack + everything put in). */
export function startStackOf(p) {
  return p.stack + (p.totalIn || 0);
}
