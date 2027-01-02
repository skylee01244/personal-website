// Preflop exercises. The chart, opponents' possible hands and explanations
// share one policy per scenario. See preSolver.js for the equilibrium game
// and preModel.js for the separate, explicitly exploitative sizing trees.
import { cardFromIndex } from '../engine/cards.js';
import { CLASS_INFO, CLASS_COMBO_LIST, COMBO_C1, COMBO_C2, COMBO_CLASS,
  className, rangePct, topRange } from '../bots/ranges.js';
import { solveBlinds, COMBOS_LEFT } from './preSolver.js';
import { against, buildTree } from './preModel.js';

const ALL = topRange(1);
const pct = n => (100*n).toFixed(1)+'%';
const bb = n => Number(n.toFixed(2))+' BB';
const profit = n => (n >= .005 ? '+' : '') + bb(n);
const names = ['Seo-jun','Kaito','Eun-chae','Akari','Chenxi','Xiaoyu','Linh','Nour','Niran','Lorenzo','Zara','Amara'];
const caveat = 'The equity table estimates each starting-hand matchup from 50,000 runouts with split pots shared. Small EV differences can be noise. These are chip values with no rake or payout pressure.';
const solved = new Map();
const charts = new Map();

function chooseCards(rng, dead, weights) {
  // Weight each surviving physical combination, not each class equally.
  const choices = [];
  let total = 0;
  for (let k=0; k<COMBO_CLASS.length; k++) {
    const weight = weights[COMBO_CLASS[k]];
    if (!weight || dead.has(COMBO_C1[k]) || dead.has(COMBO_C2[k])) continue;
    total += weight;
    choices.push([total,k]);
  }
  const point = rng.next()*total;
  const [,k] = choices.find(([end]) => point < end);
  dead.add(COMBO_C1[k]); dead.add(COMBO_C2[k]);
  return [cardFromIndex(COMBO_C1[k]),cardFromIndex(COMBO_C2[k])];
}

function deal(d, h, prior, rng) {
  const combo = rng.pick(CLASS_COMBO_LIST[h]);
  const dead = new Set([COMBO_C1[combo],COMBO_C2[combo]]);
  const hero = { position: d.position, bet: d.posted, cards: [...dead].map(cardFromIndex), stack: d.depth-d.posted };
  const shuffled = rng.shuffle(names.slice());
  const opponents = [];
  // Sample the bettor first. A prior fold carries no information in this
  // drill. Deal folded cards last so they cannot bias the range we face.
  function seat(position, bet, read, weights = ALL, folded = false) {
    opponents.push({ name:shuffled.pop(), position, stack:d.depth-bet, bet, read, folded, cards:chooseCards(rng,dead,weights) });
  }
  const fold = pos => seat(pos, pos === 'SB' ? .5 : 0, 'Folded before your decision.', ALL, true);
  const history = ['SB posts 0.5 BB and BB posts 1 BB.'+(d.ante ? ' BB also posts a 1 BB ante.' : ' No ante.')];
  if (d.position === 'BTN') {
    seat('SB',.5,d.smallRead);
    seat('BB',1,d.read);
    history.push('Three-handed. You act first on the button with both blinds behind.');
  } else if (d.position === 'SB') {
    seat('BB',1,d.read);
    fold('BTN');
    history.push('BTN folds. You act first against the big blind.');
  } else if (d.solve) {
    seat('SB',d.depth,d.read,prior);
    fold('BTN');
    history.push('BTN folds. SB moves all in for '+bb(d.depth)+'.');
  } else {
    seat('BTN',d.facing,d.read,prior);
    fold('SB');
    if (d.four) fold('CO');
    history.push((d.four ? 'CO folds. ' : '')+'BTN raises to '+bb(d.facing)+'. SB folds. You close the action if you call.');
  }
  return { hero, opponents, history };
}

function handNote(h) {
  const { pair, suited, hi } = CLASS_INFO[h];
  if (pair) return hi >= 9
    ? 'Each card in your pair removes one copy of that rank from the opposing range. Compare your equity against every hand that would continue, including worse pairs and unpaired high cards.'
    : 'Your pair is already a made hand, but a larger pair is a serious problem. A range rich in unpaired hands can price you in where a pair-heavy range would push you out.';
  const blocker = hi === 12 ? 'Your ace cuts AA from six possible combinations to three and removes a quarter of the combinations of each other ace holding that does not share your kicker. '
    : hi === 11 ? 'Holding a king halves the possible combinations of KK and removes one quarter of AK. '
    : '';
  const texture = suited ? 'Two cards of one suit give you extra ways to win at showdown. That extra share already appears in the equity estimate.'
    : 'Offsuit cards lose the chance to make a flush using both hole cards. Check the suited counterpart in the chart to see how much that costs here.';
  return blocker + texture;
}

function foldReason(best, run) {
  if (best.id === 'fold') return 'Folding costs no more chips. The next best play (“'+run.label+'”) returns '+profit(run.ev)+' relative to folding. The chips already in the middle do not have to be defended at any price.';
  return 'Folding preserves the stack behind, but gives up the '+bb(best.ev)+' expected gain from choosing “'+best.label+'”.';
}

function binaryChart(d) {
  const key = [d.depth,d.ante].join('/');
  if (!solved.has(key)) solved.set(key, solveBlinds(d.depth,d.ante));
  const solution = solved.get(key);
  const pushing = d.position === 'SB';
  const prior = pushing ? ALL : solution.shove;
  const antagonist = pushing ? solution.defend : solution.shove;
  const active = pushing ? 'jam' : 'call';
  const cost = d.depth-d.posted;
  const final = 2*d.depth+d.ante;
  const list = COMBOS_LEFT.map((counts,h) => {
    const { n,eq } = against(h,counts,antagonist);
    const reach = n/1225;
    const p = pushing ? solution.shove[h] : solution.defend[h];
    const called = eq*final-cost;
    const ev = pushing ? (1-reach)*d.pot + reach*called : called;
    const row = { hand:className(h), best:ev > 0 ? active : 'fold', evs:{fold:0,[active]:ev}, frequencies:{fold:1-p,[active]:p} };
    return { row, reach, eq, called, p, ev };
  });
  function review(h) {
    const { reach,eq,called,p,ev } = list[h];
    const label = pushing ? 'All-in '+bb(d.depth) : 'Call '+bb(cost);
    const breakeven = cost/final;
    const odds = 'When the chips go in, your expected pot share is '+pct(eq)+' × '+bb(final)+' ≈ '+bb(eq*final)+'. Subtract the '+bb(cost)+' you have to add for '+profit(called)+' versus folding.';
    const reason = pushing
      ? 'A shove wins the '+bb(d.pot)+' already out there '+pct(1-reach)+' of the time. When called, your share against the continuing hands is '+pct(eq)+'. Combining the two branches gives '+pct(1-reach)+' × '+bb(d.pot)+' + '+pct(reach)+' × ('+profit(called)+') ≈ '+profit(ev)+'.'
      : 'A call closes the betting. You need '+bb(cost)+' ÷ '+bb(final)+' = '+pct(breakeven)+' equity to break even. Your '+pct(eq)+' is '+(Math.abs(eq-breakeven)*100).toFixed(1)+' percentage points '+(eq>=breakeven?'above':'below')+' that price.';
    const move = { id:active,label,ev,reason };
    const fold = { id:'fold',label:'Fold',ev:0 };
    fold.reason = ev>0 ? foldReason(move,fold) : foldReason(fold,move);
    const response = pushing ? 'calls a shove' : 'shoves';
    const explanation = [
      handNote(h),
      'The opposing strategy '+response+' with '+pct(rangePct(antagonist))+' of starting combinations before your cards are removed. With '+className(h)+' known, that becomes '+pct(reach)+' out of 1,225 possible combinations. Grade the range, even if the revealed hand looks much stronger or weaker.',
      odds+' '+(pushing && called<0 ? 'You lose chips on average when called. To compensate, you need folds at least '+pct(-called/(d.pot-called))+' of the time. Here you get '+pct(1-reach)+'.' :
        pushing ? 'Even the calling range gives you enough equity. Folds contribute additional value.' : 'Your posted big blind is already in the pot. Counting it again as a new cost would make you overfold.'),
      'For '+className(h)+', the computed strategy '+(pushing?'shoves ':'calls ')+pct(p)+' of the time and folds the rest. '+(p>.01 && p<.99 ? 'This cell mixes. Either action can be reasonable when the values are this close.' : 'Try the neighbouring ranks to locate the boundary.'),
      'We ran '+solution.iterations+' alternating CFR+ iterations. Each player learns from the value of the action they passed up. The two best-response bounds are '+solution.gap.toFixed(6)+' BB apart per deal, averaged over the whole game. This measures convergence in the restricted model only. It does not bound simulation error for your hand.',
    ];
    return {
      actions:[fold,move], explanation, equity:eq,
      assumption:'Two active blinds, shove or fold versus call or fold. The button’s fold gives no information. No limping or smaller raises in this exercise. '+caveat,
    };
  }
  return { list, prior, review };
}

function sizingChart(d) {
  const prior = topRange(d.open || 1);
  const tree = buildTree({...d,prior});
  const list = COMBOS_LEFT.map((_,h) => {
    const lines = tree.map(t => t.value(h));
    const evs = { fold:0 };
    let best = 'fold';
    for (const a of lines) {
      evs[a.id] = a.ev;
      if (a.ev>evs[best]) best = a.id;
    }
    return { row:{hand:className(h),best,evs}, lines };
  });
  const describe = line => {
    const parts = [];
    if (line.folds > .0001) parts.push('You take the current '+bb(d.pot)+' uncontested '+pct(line.folds)+' of the time');
    for (const b of line.branches) {
      const branch = b.pos+' ';
      if (b.reply) {
        const odds = (b.cost-line.add)/b.final;
        parts.push(branch+'shoves on '+pct(b.p)+' of deals. You then '+b.reply+' because you have '+pct(b.eq)+' equity and need '+pct(odds)+', giving '+profit(b.ev)+' from the original decision');
      } else {
        const response = line.id === 'call' && d.position==='BB' ? 'Your call takes you straight to showdown'
          : branch+(line.id==='call' ? 'checks' : 'calls')+' on '+pct(b.p)+' of deals';
        parts.push(response+'. Your equity there is '+pct(b.eq)+', so '+pct(b.eq)+' × '+bb(b.final)+' − '+bb(b.cost)+' ≈ '+profit(b.ev));
      }
    }
    return 'You add '+bb(line.add)+'. '+parts.join('. ')+'. Weighting these outcomes gives '+profit(line.ev)+'.';
  };
  function review(h) {
    const { lines } = list[h];
    const actions = [{id:'fold', label:'Fold', ev:0}, ...lines.map(a => ({id:a.id, label:a.label, ev:a.ev, reason:describe(a)}))];
    const [best,runner] = actions.slice().sort((a,b) => b.ev-a.ev);
    actions[0].reason = foldReason(best,runner);
    const line = lines.find(l => l.id === (best.id === 'fold' ? runner : best).id);
    const [call,small,large,jam] = lines;
    const smart = a => a.branches.reduce((total,b)=>total+(b.reply ? b.p : 0),0);
    const price = d.position === 'BB'
      ? 'You have '+pct(call.branches[0].eq)+' against the button’s opening range. Calling needs just '+pct(call.add/call.branches[0].final)+' if you can realise that full share. A raise filters the range that stays in.'
      : 'A limp gives the big blind a free check. Its value is '+profit(call.ev)+' after accounting for the times you face a shove. The cheapest raise wins the existing '+bb(d.pot)+' immediately '+pct(small.folds)+' of the time.';
    const explanation = [
      handNote(h)+' '+price,
      line.label+' is the '+(best.id==='fold' ? 'least costly way to continue' : 'highest-value line')+'. '+describe(line),
      'Moving from '+bb(small.to)+' to '+bb(large.to)+' changes the chance of everyone folding from '+pct(small.folds)+' to '+pct(large.folds)+'. The chance of facing an all-in changes from '+pct(smart(small))+' to '+pct(smart(large))+'. You put '+bb(large.add-small.add)+' more at stake. The net change is '+profit(large.ev-small.ev)+'.',
      'An immediate shove wins without a call '+pct(jam.folds)+' of the time and risks '+bb(jam.add)+' to do it. Its value is '+profit(jam.ev)+'. '+d.lesson,
      'The top two actions are '+bb(best.ev-runner.ev)+' apart. '+(best.ev-runner.ev <= .05 ? 'Treat this as a close choice. A small change in how often an opponent continues can reverse it.' : 'The hidden cards are a single example. The chart evaluates every hand against the entire response policy.'),
    ];
    return { actions, explanation, assumption:d.policy+' The AI ranges follow the app’s hand-strength tiers, with fractional boundary hands. A flat call checks through to showdown. Against a shove you choose the better of calling and folding. '+caveat };
  }
  return { list, prior, review };
}

function pickHand(list, rng, focus) {
  // Sample teaching examples, not a stream of unconditioned deals.
  const hands = list.map((_, h) => h);
  if (focus && rng.chance(.35)) return rng.pick(hands.filter(h => focus.includes(className(h))));
  if (rng.chance(.25)) {
    const marginal = hands.filter(h => {
      const [a,b] = Object.values(list[h].row.evs).sort((x,y) => y-x);
      return a-b > .03 && a-b < .25;
    });
    if (marginal.length) return rng.pick(marginal);
  }
  const action = rng.pick([...new Set(list.map(e => e.row.best))]);
  return rng.pick(hands.filter(h => list[h].row.best === action));
}

function scenario(spec) {
  const d = { ante:0, facing:1, ...spec };
  d.posted = { BTN:0, SB:.5, BB:1 }[d.position];
  d.pot = d.ante + (d.position==='BB' ? d.facing+(d.solve ? 1 : 1.5) : 1.5);
  return {
    id:d.id,title:d.title,hard:false,pre:true,solver:!!d.solve,
    make(rng) {
      if (!charts.has(d.id)) charts.set(d.id,d.solve ? binaryChart(d) : sizingChart(d));
      const { list, prior, review } = charts.get(d.id);
      const h = pickHand(list,rng,d.focus);
      return {
        id:d.id,title:d.title,street:'Preflop',board:[],hand:className(h),
        ...deal(d,h,prior,rng), ...review(h),
        policy:d.policy, context:d.context, pot:d.pot, toCall:d.facing-d.posted,
        tolerance:.05, matrix:list.map(e => e.row),
      };
    },
  };
}

// All percentages refer to the whole deck before card removal. Generate
// notes directly from the arrays that drive both the chart and feedback.
function sizing(spec) {
  const btn = spec.position==='BTN';
  const policy = spec.sizes.map(([to,sb,defend,jam]) => {
    const start = 'At '+bb(to)+', '+(btn ? 'SB continues with '+pct(sb)+', then ' : '');
    const opponent = spec.position==='BB' ? 'BTN' : 'BB';
    return start+opponent+' continues with '+pct(defend)+(jam?' including '+pct(jam)+' shoves':'')+'.';
  }).join(' ');
  return scenario({...spec, policy:policy+(btn?' If SB continues, BB folds. The model adjusts the ranges for card removal but averages showdown equity over unknown folded cards.':'')});
}

function defence(depth, facing, open, sizes, four) {
  return sizing({
    id:'pre-bb'+depth, title:'Big blind · '+depth+' BB', position:'BB', depth, facing, open, sizes, four,
    read:'Opens '+pct(open)+'. Reshoves the top '+pct(sizes[1][3])+' over '+bb(sizes[1][0])+' or '+pct(sizes[2][3])+' over '+bb(sizes[2][0])+'. Calls all-in with the top '+pct(sizes[3][2])+'.',
    context:'Choose against a button open. Calls check down to the river in this simplified sizing exercise. Future bets in a real hand can make marginal calls unprofitable.',
    lesson:'Calling keeps weaker opens involved. In a live hand you act first after the flop, so your realised share may fall short of the check-down estimate.',
  });
}

function blinds(depth,ante) {
  return ['SB','BB'].map(position => {
    const sb = position==='SB';
    return scenario({
      id:'pre-push-'+position.toLowerCase()+depth, title:(sb?'Small':'Big')+' blind · '+depth+' BB',
      position, depth, ante, solve:true, facing:sb ? 1 : depth,
      read:sb?'Defends against shoves using the computed push/fold strategy.':'Shoves according to the computed push/fold strategy.',
      context:'Blind versus blind at '+bb(depth)+' effective'+(ante?' after the ante':'')+'. '+(sb?'Choose between shoving and folding.':'Decide whether to call off your stack.'),
    });
  });
}

export const PREFLOP = [
  sizing({
    id:'pre-btn20', title:'Button · 20 BB', position:'BTN', depth:20,
    sizes:[[1,.10,1,.085],[2,.125,.64,.13],[3,.095,.60,.105],[20,.075,.125,0]],
    focus:['TT','JJ','QQ','KK','AA'],
    smallRead:'Shoves the top 10% over a limp, 12.5% over 2 BB and 9.5% over 3 BB. Calls all-in with the top 7.5%.',
    read:'Defends 64% against 2 BB and 60% against 3 BB. Reshoves more against the smaller size. Calls all-in with the top 12.5%.',
    context:'Both blinds are live. SB plays all-in or fold, and BB steps aside if SB enters. A flat call checks down to showdown.',
    lesson:'Look at the reshove rate as well as the fold rate. A small raise can invite extra action from hands that would fold to an immediate shove.',
  }),
  sizing({
    id:'pre-sb14', title:'Small blind · 14 BB', position:'SB', depth:14,
    sizes:[[1,0,1,.33],[2,0,.76,.26],[3,0,.60,.20],[14,0,.27,0]],
    read:'Shoves 33% over a limp. Defends 76% against 2 BB and 60% against 3 BB. Calls a shove with 27%.',
    context:'The big blind can check or shove over a completion. Flat calls and checks lead straight to showdown.',
    lesson:'The small blind is already spent. Completing costs half a blind, and the price of a raise is its total size less that same half blind.',
  }),
  defence(22,2,.44,[[2,0,.44,0],[6,0,.28,.10],[8,0,.20,.05],[22,0,.12,0]],false),
  defence(30,3.5,.32,[[3.5,0,.32,0],[9,0,.23,.098],[12,0,.17,.05],[30,0,.105,0]],true),
  ...blinds(6,0), ...blinds(9,1), ...blinds(10,0),
];
