import { h } from '../ui/dom.js';
import { paintAvatar } from '../render/portrait.js';
import { botAvatar } from '../config/avatar.js';
import { hashString } from '../engine/rng.js';

const suits = {s:'♠',h:'♥',d:'♦',c:'♣'};
const names = {s:'spades',h:'hearts',d:'diamonds',c:'clubs'};
export function card(code) {
  if (!code) return h('span',{class:'pt-card pt-empty'});
  const [rank,suit] = code;
  return h('span',{class:'pt-card pt-'+suit,role:'img','aria-label':rank+' of '+names[suit]},
    h('b',{},rank),h('i',{},suits[suit]));
}

function portrait(avatar) {
  const canvas = h('canvas',{width:128,height:128,'aria-hidden':'true'});
  paintAvatar(canvas,avatar);
  return canvas;
}

export function table(spot, settings) {
  const {hero,board,opponents,pot} = spot;
  return h('div',{class:'pt-table'},
    h('div',{class:'pt-seats'},opponents.map(o=>h('div',{class:'pt-villain'+(o.folded?' pt-folded':'')},
      h('div',{},portrait(botAvatar(hashString(o.name), undefined, o.name)), !o.folded && h('i',{class:'pt-backs'})),
      h('b',{},o.name),h('span',{},o.position+' · '+(o.folded?o.stack+' BB · Fold':o.stack===0?'All-in':o.stack+' BB'))))),
    h('div',{class:'pt-felt'},
      h('div',{class:'pt-pot'},h('i',{}),'Pot  '+pot+' BB'),
      h('div',{class:'pt-board'},board.length?Array.from({length:5},(_,i)=>card(board[i])):
        h('span',{class:'pt-pre'},'♠  Preflop')),
      h('div',{class:'pt-pocket'},hero.cards.map(card))),
    h('div',{class:'pt-hero'},portrait(settings.value('avatar')),
      h('div',{},h('strong',{},'You · '+hero.position),h('div',{},hero.stack+' BB behind'))));
}

export function reveal(spot) {
  return h('details',{class:'pt-showdown'},
    h('summary',{},spot.showdown?'See one possible showdown':'See one possible deal'),
    h('p',{},'The grade uses all the hands the AI could hold. These are a single sample.'),
    spot.opponents.filter(o=>!o.folded).map(o=>h('div',{},o.cards.map(card),o.name+' · '+o.position)),
    spot.runout?.length>0 ? h('div',{},spot.runout.map(card),'Remaining board') : null,
    spot.showdown && h('p',{},spot.showdown));
}
