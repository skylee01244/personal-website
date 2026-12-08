// Hand-history text formatter (PokerStars-like layout).
//
// formatHandHistory(hh, opts) turns HoldemTable#handHistory() data into readable text.
// The structured record contains every hole card; by default only the viewer's own cards
// (opts.viewerSeat) and hands tabled at showdown / all-in are printed. Pass
// { showAll: true } for a full "god view" (e.g. for debugging or post-game review).
//
// Seats are printed 1-based ("Seat 1".."Seat 9") like real hand histories; the engine's
// seat indices are 0-based.

// Show-down order (change 0010, QA-17): like PokerStars, the runout streets come first and the
// "*** SHOW DOWN ***" block (every 'reveal' / 'muck', in engine order) is printed just before the first
// pot is collected, even though the engine tables all-in hands BEFORE the runout. A hand tabled before
// the runout is described with its FINAL five cards (hole cards + the whole board), with the kicker.

import { evaluate } from './evaluator.js';

const STREET_TITLES = { flop: 'FLOP', turn: 'TURN', river: 'RIVER' };

function cardsStr(cards) {
  return `[${cards.join(' ')}]`;
}

/**
 * @param {object} hh  HoldemTable#handHistory() result
 * @param {{ viewerSeat?: number|null, showAll?: boolean, tableName?: string, title?: string }} [opts]
 * @returns {string}
 */
export function formatHandHistory(hh, opts = {}) {
  if (!hh) return '';
  const { viewerSeat = null, showAll = false, tableName = 'Table 1', title = 'Tournament' } = opts;
  const name = {};
  for (const p of hh.players) name[p.seat] = p.name;
  const nm = (s) => name[s] ?? `Seat ${s + 1}`;
  const lines = [];
  const lvl = hh.level || { sb: 0, bb: 0, ante: 0 };
  const anteTxt = lvl.ante > 0 ? ` - ante ${lvl.ante}${hh.anteType === 'bb' ? ' (big blind ante)' : ''}` : '';
  lines.push(`${title} Hand #${hh.handNo}: Hold'em No Limit (${lvl.sb}/${lvl.bb})${anteTxt}`);
  lines.push(`Table '${tableName}' ${hh.seatCount}-max Seat #${hh.button + 1} is the button`);
  for (const p of hh.players) lines.push(`Seat ${p.seat + 1}: ${p.name} (${p.stack} in chips)`);

  // Per-seat summary bookkeeping
  const folded = {};      // seat -> street name where folded
  const shown = {};       // seat -> { cards, hand }
  const mucked = {};
  const won = {};         // seat -> amount
  let streetName = 'preflop';
  let currentBet = lvl.bb;
  let finalPots = [];
  const seen = new Set(); // seats whose hole cards the reader knows
  const showLines = [];   // SHOW DOWN block, printed after the runout (before the first award)
  let showdownFlushed = false;
  const finalHand = (cards, hand) => {
    const board = hh.board || [];
    if (!cards || cards.length !== 2 || board.length < 3) return hand;
    try {
      const e = evaluate([...cards, ...board]);
      return { name: e.name, description: e.description, best5: e.best5 };
    } catch { return hand; }
  };
  const flushShowdown = () => {
    if (showdownFlushed) return;
    showdownFlushed = true;
    if (!showLines.length) return;
    lines.push('*** SHOW DOWN ***');
    for (const l of showLines) lines.push(l);
  };

  for (const ev of hh.events) {
    switch (ev.t) {
      case 'post': {
        const what = ev.kind === 'sb' ? 'small blind' : ev.kind === 'bb' ? 'big blind' : 'the ante';
        lines.push(`${nm(ev.seat)}: posts ${what} ${ev.amount}${ev.allIn ? ' and is all-in' : ''}`);
        break;
      }
      case 'deal': {
        lines.push('*** HOLE CARDS ***');
        for (const s of ev.order) {
          const c = ev.cards[s] || (hh.holeCards && hh.holeCards[s]);
          if (c && (showAll || s === viewerSeat)) {
            lines.push(`Dealt to ${nm(s)} ${cardsStr(c)}`);
            seen.add(s);
          }
        }
        break;
      }
      case 'act': {
        const who = nm(ev.seat);
        const allIn = ev.allIn ? ' and is all-in' : '';
        if (ev.action === 'fold') {
          lines.push(`${who}: folds`);
          folded[ev.seat] = streetName;
        } else if (ev.action === 'check') lines.push(`${who}: checks`);
        else if (ev.action === 'call') lines.push(`${who}: calls ${ev.amount}${allIn}`);
        else if (ev.to > currentBet) {
          if (currentBet === 0) lines.push(`${who}: bets ${ev.to}${allIn}`);
          else lines.push(`${who}: raises ${ev.to - currentBet} to ${ev.to}${allIn}`);
          currentBet = ev.to;
        } else {
          lines.push(`${who}: calls ${ev.amount}${allIn}`);
        }
        break;
      }
      case 'return':
        lines.push(`Uncalled bet (${ev.amount}) returned to ${nm(ev.seat)}`);
        break;
      case 'collect':
        finalPots = ev.pots;
        break;
      case 'board': {
        streetName = ev.street;
        currentBet = 0;
        const prev = ev.board.slice(0, ev.board.length - ev.cards.length);
        const title2 = STREET_TITLES[ev.street];
        if (ev.street === 'flop') lines.push(`*** ${title2} *** ${cardsStr(ev.cards)}`);
        else lines.push(`*** ${title2} *** ${cardsStr(prev)} ${cardsStr(ev.cards)}`);
        break;
      }
      case 'reveal': {
        const hand = ev.reason === 'allin' ? finalHand(ev.cards, ev.hand) : ev.hand;
        const desc = hand ? ` (${hand.description})` : '';
        showLines.push(`${nm(ev.seat)}: shows ${cardsStr(ev.cards)}${desc}`);
        shown[ev.seat] = { cards: ev.cards, hand };
        seen.add(ev.seat);
        break;
      }
      case 'muck':
        showLines.push(`${nm(ev.seat)}: mucks hand`);
        mucked[ev.seat] = true;
        break;
      case 'award': {
        flushShowdown();
        const potName = finalPots.length <= 1 ? 'pot' : ev.potIndex === 0 ? 'main pot' : `side pot-${ev.potIndex}`;
        for (const w of ev.winners) {
          lines.push(`${nm(w.seat)} collected ${w.amount} from ${potName}`);
          won[w.seat] = (won[w.seat] || 0) + w.amount;
        }
        if (ev.hand && shown[ev.winners[0].seat]) shown[ev.winners[0].seat].hand = ev.hand;
        break;
      }
      case 'handEnd': {
        flushShowdown();
        lines.push('*** SUMMARY ***');
        const total = finalPots.reduce((a, p) => a + p.amount, 0);
        let potLine = `Total pot ${total}`;
        if (finalPots.length > 1) {
          potLine += ` Main pot ${finalPots[0].amount}.`;
          for (let i = 1; i < finalPots.length; i++) potLine += ` Side pot-${i} ${finalPots[i].amount}.`;
        }
        lines.push(`${potLine} | Rake 0`);
        if (hh.board.length) lines.push(`Board ${cardsStr(hh.board)}`);
        for (const p of hh.players) {
          const s = p.seat;
          const tags = [];
          if (s === hh.button) tags.push('(button)');
          if (s === hh.sbSeat) tags.push('(small blind)');
          if (s === hh.bbSeat) tags.push('(big blind)');
          const tag = tags.length ? ` ${tags.join(' ')}` : '';
          let res;
          if (folded[s] !== undefined) {
            const where = folded[s] === 'preflop' ? 'before Flop' : `on the ${folded[s][0].toUpperCase()}${folded[s].slice(1)}`;
            res = `folded ${where}`;
          } else if (shown[s]) {
            const desc = shown[s].hand ? ` with ${shown[s].hand.description}` : '';
            res = won[s] ? `showed ${cardsStr(shown[s].cards)} and won (${won[s]})${desc}`
              : `showed ${cardsStr(shown[s].cards)} and lost${desc}`;
          } else if (mucked[s]) {
            res = seen.has(s) && hh.holeCards[s] ? `mucked ${cardsStr(hh.holeCards[s])}` : 'mucked';
          } else if (won[s]) {
            res = `collected (${won[s]})`;
          } else {
            res = 'did not show';
          }
          lines.push(`Seat ${s + 1}: ${p.name}${tag} ${res}`);
        }
        break;
      }
      default:
        break; // handStart, turn, burn: nothing to print
    }
  }
  return lines.join('\n');
}
