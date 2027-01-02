import { suitText } from './suits.js';
import { icmEquities } from '../bots/icm.js';
import { evaluate } from '../engine/evaluator.js';
import { makeDeck, parseCards, SUITS } from '../engine/cards.js';

// A short field with known payouts, unlike an aggregate MTT field. The
// non-participating button folds before posting. No ante, no rake, no ties.
const cases = [
  {id:'bubble-kings', board:'Kc 9h 4h 3s 2d', hero:'Kd Qs', value:['9s9c','Ks9d','AhKs','4d4c','Kh3h','2h2s'],
    bluff:['AhJh','QhTh','JhTh','8h7h'], hole:'top pair', misses:'Hearts missed, but the low river completed ace-five. The king in your hand removes some strong king combinations and also blocks weaker kings.',
    read:'Polar river bets. Roughly four missed draws for every six value hands.', short:3, behind:12, cover:25, prizes:[65,35]},
  {id:'bubble-aces', board:'Qh 8c 2d 6h 3s', hero:'As Ad', value:['QdQc','8h8s','6d6c','2c2s','Qd8d'],
    bluff:['AhKh','JhTh','9h7h','KhJh','Th9h','AhJh'], hole:'an overpair', misses:'You do not hold a heart, so missed heart draws remain possible. Aces still lose to every set and two pair here.',
    read:'Very aggressive. Six missed draws for every five made hands on this line.', short:10, behind:8, cover:26, prizes:[70,30]},
  {id:'bubble-flush', board:'Qd 9d 2d 5c Jc', hero:'8d 7d', value:['AdKd','KdTd','Ad4d','Td6d','Kd4d','Ad3d','AdTd'],
    bluff:['AdQh','AdKs','KdJh','AdJs','AdQc'], hole:'a small flush', misses:'The ace of diamonds is a powerful bluff blocker. You do not hold it, but your two diamonds also remove small flushes a loose player might overvalue.',
    read:'Can bluff with a single high diamond. Five blocker bluffs for every seven higher flushes.', short:2, behind:14, cover:32, prizes:[55,45]},
  {id:'bubble-trips', board:'Jc 7d 3s Js 9h', hero:'Jh Qh', value:['7c7h','3d3c','9s9d','JdAd','Jd7s','JdKc'],
    bluff:['As5s','KsTs','8s6s','KsQs','Ts6s'], hole:'trip jacks', misses:'You hold one of the last two jacks. The other can still make a better kicker or a full house. Spades missed and you block none of them.',
    read:'Five missed draws per six better made hands. Weaker trips usually check.', short:4, behind:15, cover:24, prizes:[60,40]},
];
const pct = x => (100*x).toFixed(1)+'%';
const points = x => x.toFixed(2)+' pp';
export const BUBBLE = cases.map(d => ({
  id:d.id, title:'On the bubble', icm:true, hard:true,
  make(rng) {
    const {behind:call, cover, short, prizes} = d;
    const suits = rng.shuffle([...SUITS]);
    const translate = suitText(s => suits[SUITS.indexOf(s)]);
    const swap = str => parseCards(str).map(c => c[0]+suits[SUITS.indexOf(c[1])]);
    const board = swap(d.board), cards = swap(d.hero);
    const value = d.value.map(swap), bluff = d.bluff.map(swap);
    const pool = [...value,...bluff];
    const equity = bluff.length/pool.length;
    const sample = rng.pick(pool);
    const dead = rng.shuffle(makeDeck()
      .filter(c => ![...board,...cards,...sample].includes(c))).slice(0,2);
    const pot = 10+call;
    // Seat order is hero, covering small blind, folded button.
    const fold = icmEquities([call,cover+pot,short],prizes)[0];
    const won = icmEquities([pot+call,cover,short],prizes)[0];
    const ev = equity*won-fold, chipEV=equity*(pot+call)-call;
    const odds = call/(pot+call), threshold=fold/won;
    const wins = evaluate([...cards,...board]).score > evaluate([...sample,...board]).score;
    return {
      id:d.id, title:'Two paid · three left', street:'River', icm:true, tolerance:.005,
      hero:{position:'BB',cards,stack:call}, board, pot, toCall:call, equity, threshold,
      opponents:[
        {name:'Hye-jin',position:'SB',stack:cover,cards:sample,read:translate(d.read),bet:call},
        {name:'Haru',position:'BTN',stack:short,cards:dead,read:short+' BB left after folding. Two places pay.',bet:0,folded:true},
      ],
      context:'Three left. First gets '+prizes[0]+'%, second '+prizes[1]+'%, third nothing. You are covered. Maximise expected prize share under ICM.',
      history:['BTN folds. SB opens to 2.5 BB. You call.','Flop · SB bets 2.5 BB. You call.','Turn · Both check.','River · SB bets your last '+call+' BB.'],
      actions:[
        {id:'fold',label:'Fold',ev:0,reason:'Folding preserves '+call+' BB against a '+short+' BB stack. Independent Chip Model (ICM) values your remaining stack at '+fold.toFixed(2)+'% of the prize pool.'},
        {id:'call',label:'Call '+call+' BB',ev,reason:'You bust for zero when beaten. Winning leaves you '+(pot+call)+' BB and an estimated '+won.toFixed(2)+'% of the pool. Your weighted share after calling is '+(equity*won).toFixed(2)+'%, versus '+fold.toFixed(2)+'% after folding.'},
      ],
      explanation:[
        'With '+d.hole+', you need to beat bluffs. '+translate(d.misses)+' The model gives equal weight to each listed hand. You beat '+bluff.length+' of '+pool.length+' combinations with no ties.',
        'For chips alone, you risk '+call+' to play for '+(pot+call)+' BB. You need '+pct(odds)+' equity. Calling gains '+chipEV.toFixed(2)+' BB on average. The payout structure changes how much those chips are worth.',
        'ICM estimates your share of the prizes from all three stacks. Folding leaves stacks of '+[call,cover+pot,short].join(', ')+' BB in seat order (you, SB, BTN). A win leaves '+[pot+call,cover,short].join(', ')+'. Divide '+fold.toFixed(2)+' by '+won.toFixed(2)+' to get the payout break-even point of '+pct(threshold)+'.',
        'That raises the required equity by '+points(100*(threshold-odds))+'. Your '+pct(equity)+' is '+(ev<0?'below':'above')+' the new threshold. '+(ev<0?'Let the shorter stack face elimination first.':'Enough bluffs survive to justify calling even with the pay jump at risk.'),
      ],
      assumption:'Three-player ICM, no ante or rake. Equal future skill and no bounties. EV is the change in percentage points (pp) of the prize pool relative to folding.',
      chart:[{label:'Value',weight:1-equity,detail:value.map(h=>h.join('')).join(' · ')},{label:'Bluffs',weight:equity,detail:bluff.map(h=>h.join('')).join(' · ')}],
      showdown:wins?'You would win this showdown.':'You would lose this showdown.',
    };
  },
}));
