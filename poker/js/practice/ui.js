import { h, setChildren } from '../ui/dom.js';
import { iconSvg } from '../ui/icons.js';
import { PREFLOP } from './preflop.js';
import { POSTFLOP } from './postflop.js';
import { BUBBLE } from './bubble.js';
import { PracticeSession, stats } from './session.js';
import { amount, pct, matrix, ranges, actionsTable, sources } from './charts.js';
import { card, table, reveal } from './table.js';

const catalogue = [...PREFLOP,...POSTFLOP,...BUBBLE];
const modes = {normal:'Normal',hard:'Hard',review:'Review'};
const box = (cls,...children) => h('div',{class:'pt-'+cls},...children);
const icon = name => h('span',{html:iconSvg(name,{size:19}),'aria-hidden':'true'});
const button = (label,onclick,cls='') => h('button',{type:'button',class:'pt-btn '+cls,onclick},label);
const note = text => h('p',{},text);
const tag = text => h('div',{class:'pt-tag'},text);

function options(title,values,current,onPick) {
  const group = h('div',{class:'pt-options',role:'group','aria-label':title});
  for (const [value,label] of values) {
    const btn = button(label,()=>{
      for (const el of group.children) el.setAttribute('aria-pressed',String(el===btn));
      onPick(value);
    });
    btn.setAttribute('aria-pressed',String(current===value));
    group.append(btn);
  }
  return group;
}

function feedback(spot, answer) {
  const best = answer.status==='best';
  const close = answer.status==='close';
  const headline = best?'Best move':close?'Close decision':'Missed decision';
  return box('analysis',
    h('div',{class:'pt-grade '+answer.status,role:'status'},
      tag(headline+' · '+amount(answer.loss,spot.icm)+' EV lost'),
      h('h2',{},best?answer.label:'Best play · '+answer.target),
      !best && note('You chose '+answer.label+'. '+(close?'Within the grading margin.':'')),
      spot.equity!=null && box('equity',
        answer.estimate!=null && h('span',{},'Your read ',h('b',{},answer.estimate+'%')),
        h('span',{},spot.matrix && spot.hero.position==='SB'?'Equity when called ':'Equity ',h('b',{},pct(spot.equity))),
        spot.toCall>0 && spot.actions.some(a=>a.id==='call') ? h('span',{},spot.icm?'ICM target ':'Call needs ',h('b',{},pct(spot.threshold ?? spot.toCall/(spot.pot+spot.toCall)))) : null)),
    h('h3',{},'Expected value per decision'),
    note((spot.icm?'Prize pool percentage points':'Big blinds')+' · Tap any move for its reasoning.'),
    actionsTable(spot,answer),
    h('h3',{},spot.title),spot.explanation.map(note),
    spot.matrix ? matrix(spot) : ranges(spot),
    h('h3',{},'Model & limits'),note(spot.assumption),
    note('Moves within '+amount(spot.tolerance??.01,spot.icm)+' of the top EV count as close.'),
    reveal(spot),sources());
}

function briefing(spot, input) {
  return box('brief',
    tag(spot.icm?'Prize equity · ICM':'Chip EV · Big blinds'),
    h('h2',{},spot.toCall?spot.matrix && spot.hero.position!=='BB'?'First to act · '+spot.hero.position:spot.toCall+' BB to call':'Checked to you'),
    note(spot.context),
    h('h3',{},'Action so far'),h('ol',{},spot.history.map(line=>h('li',{},line))),
    h('h3',{},'Table reads'),
    spot.opponents.filter(o=>!o.folded || spot.icm).map(o=>h('p',{},h('strong',{},o.position+' · '+o.name+'  '),o.read)),
    spot.policy && h('details',{},h('summary',{},spot.matrix?'AI response frequencies':'Inspect assumed ranges'),note(spot.policy),
      note(spot.matrix?'Percentages refer to all starting combinations before card removal.':
        'Each combination has the indicated weight. Exclude cards in view. A small s means suited and o means offsuit.')),
    input && h('label',{class:'pt-estimate'},'Estimate your equity',h('small',{},'Optional'),input,'%'));
}

export function openPractice(ui, leave) {
  const root = ui.root.querySelector('.screen--practice');
  root.classList.toggle('pt-four',ui.settings.value('fourColor'));
  const session = new PracticeSession(catalogue);
  let length=10, focus='mix', preFocus='pre', generation=0, destroyed=false, keys=[];
  function screen(back,label,right,body,foot) {
    const scroll = h('div',{class:'screen__scroll pt-scroll',tabindex:'-1'},body);
    setChildren(root,box('header',button([icon('back'),label],back,'pt-back'),right),
      scroll,foot && box('dock',foot));
    scroll.focus({preventScroll:true});
  }
  function keydown(e) {
    if (ui.screen!=='practice' || e.repeat || e.altKey || e.ctrlKey || e.metaKey || e.target.matches('input, textarea, select') ||
      document.querySelector('[aria-modal="true"]')) return;
    if (/^[1-5]$/.test(e.key)) keys[Number(e.key)-1]?.click();
  }
  document.addEventListener('keydown',keydown);
  const review = () => session.misses.length ?
    button([icon('history'),'Review misses ('+session.misses.length+')'],()=>start('review'),'pt-review') : null;
  async function start(mode) {
    if (session.active && !(await ui.overlays.confirm({title:'Start a new set?',
      message:'This replaces the unfinished set. Missed decisions stay in your review list.',okText:'Start new set'}))) return;
    if (destroyed) return;
    session.start(mode,length,focus==='pre'?preFocus:focus);
    play();
  }
  function home() {
    generation++;
    keys=[];
    const {active,results} = session;
    const last = results.at(-1);
    const sub = options('Preflop focus',[['pre','All'],['sizes','Sizing'],['push','Push / fold']],preFocus,v=>preFocus=v);
    sub.hidden = focus!=='pre';
    const normal = box('mode pt-normal',box('art',card('As'),card('Kh')),
      tag('Normal'),h('h2',{},'Find the best move'),
      note('Work on opening sizes, all-ins and postflop decisions against the AI.'),
      options('Normal focus',[['mix','Mixed'],['pre','Preflop'],['post','Postflop']],focus,v=>{ focus=v; sub.hidden=v!=='pre'; }),sub,
      button('Start normal',()=>start('normal'),'pt-primary'));
    const hard = box('mode pt-hard',box('art',box('backcard'),box('backcard')),
      tag('Hard'),h('h2',{},'Know when to fold'),
      note('Read strong ranges, catch bluffs and protect your tournament life. Pick off the bluffs worth calling.'),
      box('hint',icon('trophy'),'Includes tournament bubble hands'),
      button('Start hard',()=>start('hard'),'pt-gold'));
    screen(leave,'Home',tag('All In   /   Practice'),box('home',
      h('h1',{},'Practice room'),
      note('One decision at a time. Get instant feedback and study the math behind each move.'),
      active && button('Resume '+modes[active.mode].toLowerCase()+' · Hand '+(active.index+1)+' of '+active.rows.length,play,'pt-resume'),
      box('length','Hands per set',options('Hands per set',[[5,'5'],[10,'10'],[20,'20']],length,v=>length=v)),
      box('modes',normal,hard),
      last && box('recent',box('record',tag('Last set · '+modes[last.mode]),h('b',{},last.accuracy+'% accuracy · '+last.total+' hands')),review()),
      !last && review(),sources()));
  }
  function finish(set) {
    const score = stats(set.rows);
    screen(home,'Practice',tag('Set complete'),box('home pt-finish',
      tag(modes[set.mode]+' · '+score.total+' decisions'),h('h1',{},score.accuracy+'% accuracy'),
      note((score.total-score.errors-score.close)+' best · '+score.close+' close · '+score.errors+' missed'),
      box('score',h('b',{},amount(score.chips)+' chip EV lost'),
        set.rows.some(r=>r.answer.icm) && h('b',{},amount(score.points,true)+' prize EV lost')),
      box('summary-actions',review(),button('New set',home,'pt-primary')),
      h('h3',{},'Your moves → Best moves'),
      set.rows.map((r,i)=>box('row',h('b',{},i+1),box('record',r.title || catalogue.find(t=>t.id===r.id).title,
        h('strong',{},r.answer.label+(r.answer.status==='best'?' ✓':' → '+r.answer.target))),
        h('span',{},amount(r.answer.loss,r.answer.icm)))),
      note('Progress is stored on this device. Review replays the same missed decisions until you clear them.')));
  }
  async function play() {
    keys=[];
    const ticket = ++generation;
    const set = session.active;
    const {mode,rows,index} = set;
    const row = rows[index];
    const progress = box('progress',modes[mode]+' · '+(index+1)+' / '+rows.length);
    screen(home,'Practice',progress,box('loading','Dealing…'));
    try {
      // Let a loading frame paint before cold range enumeration.
      await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
      if (ticket!==generation) return;
      const spot = await session.deal(row);
      if (ticket!==generation) return;
      function render() {
        const answer = row.answer;
        const input = spot.equity!=null && catalogue.find(t=>t.id===row.id).hard ?
          h('input',{type:'number',min:0,max:100,step:'any',inputmode:'decimal',placeholder:'–'}) : null;
        function act(id) {
          if (ticket!==generation || row.answer || (input && !input.reportValidity())) return;
          session.answer(spot,id,input?.value ? Number(input.value) : null);
          keys=[];
          render();
        }
        function next() {
          if (ticket!==generation) return;
          session.next();
          if (session.active) play();
          else finish(set);
        }
        const moves = answer ? [button(index+1===rows.length?'View results':'Next hand →',next,'pt-primary pt-next')] :
          spot.actions.map((a,i)=>button([h('kbd',{},i+1),a.label],()=>act(a.id),'pt-action'));
        if (!answer) keys=moves;
        const scenario = box('situation',tag(spot.street+'  ·  '+(spot.icm?'Bubble':'Texas Hold’em')),table(spot,ui.settings));
        const pane = answer ? feedback(spot,answer) : briefing(spot,input);
        screen(home,'Practice',progress,box('play'+(answer?' pt-reviewed':''),scenario,pane),
          box('moves',moves));
      }
      render();
    } catch (error) {
      console.error('[practice]',error);
      home();
      ui.overlays.toast('Could not open this hand. Try another set.');
    }
  }
  home();
  return { destroy(){
    generation++;
    destroyed=true;
    document.removeEventListener('keydown',keydown);
    root.replaceChildren();
  }};
}
