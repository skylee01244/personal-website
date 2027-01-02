// A single decision at a time. No information about the sampled hole cards
// or remaining board enters the recommendation or the explanations.
import { evaluate } from '../engine/evaluator.js';
import { parseCards, prettyCard, SUITS } from '../engine/cards.js';
import { solve, riverEV } from './postcalc.js';
import { spots } from './postspots.js';

const names = ['Ji-won','Yuki','Ren','Jiahao','Yuna','Jae-min','Linh','Sora','Elena','Matteo','Thiago','Ananya','Inés','Ari'];
import { suitText } from './suits.js';
const streets = {3:'Flop',4:'Turn',5:'River'};
const pct = n => (n*100).toFixed(1)+'%';
const bb = n => Number(n.toFixed(3))+' BB';
const delta = n => (n > 0 ? '+' : '') + bb(n);

function choices(rows, pot, call, sizes, equity) {
  const callEV = equity*(pot+call)-call;
  const breakEven = call/(pot+call);
  const actions = call ? [
    { id:'fold', label:'Fold', ev:0,
      reason:'Folding risks zero additional chips. Your earlier contributions are already in the pot. ' +
      (callEV > 0 ? 'Even a flat call earns '+bb(callEV)+' on average, so folding gives up that edge.' :
        'Against these ranges, calling instead would cost '+bb(-callEV)+' on average. A fold can be right even when the revealed hand was a bluff.') },
    { id:'call', label:'Call '+bb(call), ev:callEV,
      reason:'A call pays '+bb(call)+' to contest '+bb(pot+call)+'. You need '+pct(breakEven)+' of the final pot. ' +
        'The full range gives you '+pct(equity)+', '+(Math.abs(equity-breakEven)*100).toFixed(1)+' percentage points '+(equity>=breakEven?'above':'below')+
        ' that threshold. This makes calling worth '+delta(callEV)+' relative to folding.' },
  ] : [
    { id:'check', label:'Check', ev:equity*pot,
      reason:'Checking back ends the hand immediately. You collect your '+pct(equity)+' share of '+bb(pot)+' at showdown, worth '+bb(equity*pot)+' on average. Compare that to what each bet extracts from worse hands or wins by making better ones fold.' },
  ];
  for (const amount of sizes || []) {
    const row = riverEV(rows,pot,call,amount);
    const { ev, called, equity:share, calledPot } = row;
    actions.push({
      id:(call ? 'raise-' : 'bet-')+amount,
      label:(call ? 'Raise to ' : 'Bet ')+bb(amount), ev,
      reason:'At '+bb(amount)+', the opponent folds '+pct(1-called)+' of the time. A fold wins the '+bb(pot)+' already out there. ' +
        (called ? 'When called, your share is '+pct(share)+' of '+bb(calledPot)+
          ', worth '+delta(share*calledPot-amount)+' after your '+bb(amount)+' goes in. ' : 'No hands call at this size in the model. ')+
        'Combining both branches gives '+delta(ev)+' per attempt.',
    });
  }
  return actions;
}

function deal(d,rng) {
  // Suit-isomorphic deals give the same strategic problem a fresh appearance.
  const permutation = rng.shuffle([...SUITS]);
  const mapSuit = s => permutation[SUITS.indexOf(s)];
  const translate = suitText(mapSuit);
  const change = cards => cards.map(c => c[0]+mapSuit(c[1]));
  const board = parseCards(d.board), hero = parseCards(d.hole);
  const street = streets[board.length];
  const positions = [['BB'],['SB','BB'],['SB','BB','CO']][d.foes.length-1];
  const call = Array.isArray(d.facing) ? rng.pick(d.facing) : d.facing;
  const stack = d.sizes ? d.sizes[d.sizes.length-1] : call;
  const roster = rng.shuffle(names.slice());
  // All hands start with a 1 BB ante. Dealer has last action on every street.
  const history = [];
  let pot = [6,7,9][d.foes.length-1];
  const open = d.foes.length === 1 ? 'You open to 2.25 BB. SB folds and BB calls.' :
    d.foes.length === 2 ? 'You open to 2 BB. Both blinds call.' :
      'CO opens to 2 BB. You call and both blinds come along.';
  history.push(open+' The pot is '+bb(pot)+' including the 1 BB ante.');
  for (const [i,size] of d.path.entries()) {
    const phase = i ? 'Turn' : 'Flop';
    pot += (1+d.foes.length)*size;
    const earlier = d.foes.length === 1 ? 'BB checks.' : 'Everyone checks to you.';
    const later = d.foes.length === 1 ? 'BB calls.' : 'All call.';
    history.push(phase+' · '+(size ? earlier+' You bet '+bb(size)+'. '+later : 'Checks all around.')+' Pot '+bb(pot)+'.');
  }
  const ranges = d.foes.map(o => o.groups);
  const result = solve(hero,board,ranges,rng);
  const { equity,runout,rows,deals,runouts,sample } = result;
  const opponents = d.foes.map((foe,i) => ({
    position:positions[i], name:roster[i], stack:stack-call, cards:change(sample[i]),
    read:translate(foe.read), bet:call,
  }));
  const line = call ? positions[0]+(d.sizes ? ' bets ' : ' moves all in for ')+bb(call)+'. '+
    positions.slice(1).map(p => p+' calls all in. ').join('') : 'BB checks. ';
  history.push(street+' · '+line+'Action is on you.');
  pot += call*opponents.length;
  const actions = choices(rows,pot,call,d.sizes,equity);
  const best = actions.reduce((a,b) => b.ev > a.ev ? b : a);
  for (const a of actions) {
    if (a !== best && !(a.id === 'fold' && best.id === 'call')) {
      a.reason += ' Choosing “'+best.label+'” instead earns '+bb(best.ev-a.ev)+' more on average.';
    }
  }
  const known = new Set([...hero,...board]);
  const describe = group => group.hands.split(' ').map(token => {
    if (token.length !== 4) return token;
    const cards = parseCards(token);
    if (cards.some(c => known.has(c))) return null;
    return change(cards).map(prettyCard).join('');
  }).filter(Boolean).join(', ')+' ×'+group.weight;
  const chart = rows.map(({group,weight,equity:share,deals:count}) => ({
    label:positions[0]+' · '+translate(group.label), weight,
    detail:describe(group)+' · '+count+(opponents.length>1?' joint deals':' combos')+' · Your equity '+pct(share)+(d.sizes ?
      (group.ceiling ? ' · Calls through '+bb(group.ceiling) : ' · Folds to all offered sizes') : ''),
  }));
  const policy = ranges.map((groups,i) => positions[i]+' · '+groups.map(group => describe(group)+
    (d.sizes ? group.ceiling ? ' (calls through '+bb(group.ceiling)+')' : ' (folds to all bets)' : '')).join(' / ')+'.').join(' ');
  const side = ranges.slice(1).map((groups,i) => positions[i+1]+' holds one of '+groups.map(describe).join(' or ')+'.').join(' ');
  const assumption = [
    'This exercise measures chip EV against a fixed AI model. The assigned weights are assumptions. No rake, later betting or tournament payout adjustments.',
    d.sizes ? 'The opponent calls or folds at each offered size and never raises. The last size is all in.' : 'Calling closes the action with equal effective stacks.',
    'Weights apply per available combination. ×0.5 gives a hand half the weight of ×1. “s” means suited and “o” means offsuit. Two distinct ranks alone include both.',
    side, side && 'The chart groups joint deals by '+positions[0]+' after accounting for the other players’ cards.',
  ].filter(Boolean).join(' ');
  const byHand = [hero,...sample].map(cards => evaluate([...cards,...board,...runout]));
  const highest = Math.max(...byHand.map(h => h.score));
  const winners = byHand.map((h,i) => h.score === highest ? (i ? positions[i-1] : 'BTN') : null).filter(Boolean);
  const showdown = (call ? 'If you call, ' : 'If you check back, ')+winners.join(' and ')+(winners.length>1 ? ' split with ' : ' wins with ')+
    byHand.find(h => h.score === highest).description.toLowerCase()+'.';
  const formula = call ? pct(equity)+' × '+bb(pot+call)+' − '+bb(call)+' ≈ '+delta(equity*(pot+call)-call)+
    '. You need '+bb(call)+' ÷ '+bb(pot+call)+' = '+pct(call/(pot+call))+' to break even on a call.' :
    'Check EV is '+pct(equity)+' × '+bb(pot)+' ≈ '+bb(equity*pot)+'. A bet also wins when BB folds, but the hands that call have a different mix.';
  const nextBest = actions.filter(a => a !== best).sort((a,b) => b.ev-a.ev)[0];
  const margin = best.ev-nextBest.ev;
  const explanation = [
    'You hold '+evaluate([...hero,...board]).description.toLowerCase()+'. '+translate(d.read),
    'Across '+deals.toLocaleString('en-US')+' legal '+(opponents.length>1?'joint deals':'opponent combinations')+
      (runouts>1?' and every one of the '+runouts+' possible runouts per deal':'')+
      ', your weighted share is '+pct(equity)+' including splits. '+formula,
    d.sizes ?
      'The top two choices are “'+best.label+'” at '+delta(best.ev)+' and “'+nextBest.label+
      '” at '+delta(nextBest.ev)+'. Their difference is '+bb(margin)+'.' : '',
    translate(d.lesson),
    margin <= .05 ? 'This decision is close. A small change in the opponent’s frequencies could reverse the ranking.' : '',
  ].filter(Boolean);
  return {
    id:d.id, title:translate(d.title),tolerance:.05,street,hero:{position:'BTN',cards:change(hero),stack},board:change(board),opponents,
    pot,toCall:call,history,policy,context:translate(d.context),actions,explanation,assumption,chart,equity,
    runout:change(runout),showdown,
  };
}

export const POSTFLOP = spots.map(d => ({
  id:d.id,title:d.title,hard:!!d.hard,make:rng => deal(d,rng),
}));
