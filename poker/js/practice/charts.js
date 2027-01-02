import { h, setChildren } from '../ui/dom.js';

export const pct = n => (100*n).toFixed(1)+'%';
export const amount = (n, icm) => (Math.abs(n) > 0 && Math.abs(n) < .005 ? n.toFixed(4) : n.toFixed(2)) + (icm?' pp':' BB');
const signed = (n, icm) => (n > 0 ? '+' : '') + amount(n,icm);
const color = (a,i) => a.id==='fold' ? '#44618a' : /call|check/.test(a.id) ? '#157357' :
  /jam|shove|all.in/i.test(a.id+' '+a.label) ? '#983648' : ['#b74c32','#944675','#7b4697','#845315'][i%4];

export function actionsTable(spot, answer) {
  const rows = spot.actions.slice().sort((a,b)=>b.ev-a.ev);
  return h('div',{class:'pt-lines'},rows.map(a => {
    const chosen = answer.choice===a.id;
    const top = rows[0].ev-a.ev < 1e-7;
    return h('details',{open:chosen && !top},
      h('summary',{},a.label, top && h('small',{},'Best'), chosen && h('small',{},'You'),
        h('b',{},signed(a.ev,spot.icm))),
      h('p',{},a.reason));
  }));
}

export function ranges(spot) {
  return h('section',{class:'pt-ranges'},
    h('h3',{},'Opponent range'),
    h('p',{},'Share of possible deals after removing known cards and applying the AI weights.'),
    spot.chart.map(g=>h('div',{},h('strong',{},g.label),h('b',{},pct(g.weight)),
      h('div',{class:'pt-bar'},h('i',{style:{width:pct(g.weight)}})),g.detail)));
}

export function matrix(spot) {
  const ranks = [...'AKQJT98765432'];
  const byName = new Map(spot.matrix.map(cell=>[cell.hand,cell]));
  const list = h('div',{class:'pt-legend','aria-live':'polite'});
  const colors = Object.fromEntries(spot.actions.map((a,i)=>[a.id,color(a,i)]));
  let selected;
  const select = (btn, cell) => {
    selected?.setAttribute('aria-pressed','false');
    selected = btn;
    btn.setAttribute('aria-pressed','true');
    setChildren(list,h('b',{},cell.hand),spot.actions.map(a=>
      h('span',{},h('i',{style:{background:colors[a.id]}}),a.label,
        cell.frequencies && ' · '+pct(cell.frequencies[a.id]),h('strong',{},signed(cell.evs[a.id])))));
  };
  const grid = h('div',{class:'pt-grid','aria-label':'Starting hand chart'});
  for (let i=0;i<13;i++) for (let j=0;j<13;j++) {
    const name = i===j ? ranks[i].repeat(2) : i<j ? ranks[i]+ranks[j]+'s' : ranks[j]+ranks[i]+'o';
    const cell = byName.get(name);
    let background = colors[cell.best];
    if (cell.frequencies) {
      let left = 0;
      const segments = spot.actions.map(a=>{
        const start = left;
        left += cell.frequencies[a.id]*100;
        return colors[a.id]+' '+start+'% '+left+'%';
      });
      background = 'linear-gradient(to right,'+segments.join(',')+')';
    }
    const btn = h('button',{class:spot.hand===name?'pt-dealt':'',style:{background},
      'aria-pressed':'false', onclick:()=>select(btn,cell)},name);
    grid.append(btn);
    if (name===spot.hand) select(btn,cell);
  }
  return h('section',{class:'pt-matrix'},h('h3',{},'Starting hands · '+spot.hand+' dealt'),
    h('p',{},'Select a hand for each move’s expected value. Suited hands (s) are above the pairs, offsuit (o) below. '+
      (spot.matrix[0].frequencies?'Split colors show how often the solver plays each action.':'Colors show the highest estimated EV against this AI.')),
    grid,list);
}

const study = [
  ['MIT · Preflop analysis','https://ocw.mit.edu/courses/15-s50-poker-theory-and-analytics-january-iap-2015/resources/preflop-analysis/'],
  ['MIT · Tournament play','https://ocw.mit.edu/courses/15-s50-poker-theory-and-analytics-january-iap-2015/resources/tournament-play/'],
  ['Tammelin · CFR+','https://arxiv.org/abs/1407.5042'],
  ['Brown & Sandholm · Multiplayer poker','https://noambrown.com/papers/19-Science-Superhuman.pdf'],
  ['GTO Wizard · ICM basics','https://blog.gtowizard.com/icm-basics/'],
  ['GTO Wizard · Reading charts','https://help.gtowizard.com/study-mode/'],
];
export function sources() {
  return h('details',{class:'pt-sources'},h('summary',{},'How decisions are graded & further reading'),
    h('p',{},'Expected value (EV) is the average gain over repeated deals. We grade the best of the moves offered, ignoring chips already spent. BB means big blinds. Bubble drills use percentage points (pp) of the prize pool. Close decisions count toward accuracy.'),
    h('p',{},'Blind vs blind shove/fold uses an approximate two-player equilibrium computed with CFR+. Preflop values use sampled showdown equities. Other sizing drills assume specific AI responses. Postflop we count every legal deal and runout within the listed ranges. Bubble hands use the Independent Chip Model (ICM).'),
    h('p',{},'An unrestricted multiplayer game can have different answers. Changing a range, adding another raise size or allowing future bets can change the ranking. The charts here are calculated locally.'),
    study.map(([label,href])=>h('a',{href,target:'_blank',rel:'noopener noreferrer'},label+' ↗')));
}
