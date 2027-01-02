import { h, setChildren } from './dom.js';
import { COOLDOWN, REACTIONS, THROWS, DANCES, PEEK, DIRECTED, SOLO, DEALER_TARGET, COMPLAINT } from '../config/reactions.js';
import { reactionLayer } from '../render/reactions.js';
import { paintAvatar } from '../render/portrait.js';

const smile = '<svg viewBox="0 0 24 24" width="23" height="23" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M8.5 14q3.5 4 7 0M9 9v1m6-1v1"/></svg>';
const tableIcon = '<svg viewBox="0 0 32 26" width="29" height="25" aria-hidden="true"><path d="M4 11h4v13H4zm20 0h4v13h-4z" fill="#bd7852" stroke="#683a2d"/><path d="M1 8h30v6H1z" fill="#965037"/><path d="M1 8 6 2h20l5 6v2H1z" fill="#ffbd75"/><path d="M6 6h15" stroke="#ffe09c" stroke-width="2"/></svg>';

// Multiplayer reuses the chat popover. In solo mode the same palette opens
// from a small smile button. No reaction ever pauses the turn clock.
export function mountReactions(ui, renderer, session = null, bar = null) {
  const stage = ui.getStage();
  const popup = bar?.pop || h('div', { class:'netchat', hidden:true });
  const trigger = bar?.el.querySelector('.netbar__chat') || h('button', {
    type:'button', class:'reaction-open', 'aria-label':'Table reactions', title:'Table reactions', html:smile,
  });
  const wrap = bar?.wrap || h('div', { class:'netwrap reactions-only', dataset:{seats:renderer().n} },trigger,popup);
  if (!bar) stage.querySelector('.stage__overlay').append(wrap);
  const effects = reactionLayer(stage,renderer);
  const status = h('span', { class:'reaction-status', role:'status' });
  wrap.append(status);
  let next = 0;
  const panel = h('div', { class:'reaction-panel' });
  popup.prepend(panel);
  const players = () => renderer()?.seats.filter(s => s.occ && !s.busted && !s.leaving) || [];
  const me = () => players().find(s => s.seat === renderer().hero && (!session || s.id === (session.playerId || session.hostPlayer?.id)));
  const syncDealer = () => {
    if (session) effects.syncDealer(session.dealerShift ?? session.game?.dealerShift ?? 0);
  };
  function show(m) {
    if (!ui.settings.value('reactions') || document.hidden) {
      if (m.kind==='complain') syncDealer();
      return;
    }
    const r = renderer();
    if (!r?.L) return;
    const actor = r.seats.find(s => s.occ && s.id === m.fromId);
    if (!actor) {
      if (m.kind==='complain') syncDealer();
      return;
    }
    const target = m.targetId===DEALER_TARGET ? r.dealer : m.targetId && r.seats.find(s => s.occ && s.id === m.targetId);
    if (m.targetId && !target) return;
    const label = [...SOLO,...DIRECTED].find(([id]) => id === m.kind)?.[2];
    if (!label) return;
    status.textContent = [actor.name,label,target?.name].filter(Boolean).join(' · ');
    effects.play(m);
  }
  function close() {
    popup.hidden = true;
    trigger.setAttribute('aria-expanded','false');
    popup.classList.remove('is-targeting');
  }
  function send(kind, targetId = null) {
    const actor = me();
    if (!actor || (targetId && targetId!==DEALER_TARGET && (actor.id === targetId || !players().some(p => p.id === targetId)))) { close(); return; }
    if (performance.now() < next) {
      ui.overlays.toast('Give it a second', { ms:950 });
      return;
    }
    close();
    if (session) {
      if (!session.react(kind,targetId)) { ui.overlays.toast('Reaction unavailable'); return; }
    } else show({ kind,fromId:actor.id,targetId });
    next = performance.now()+(kind==='complain' ? 2000 : COOLDOWN);
  }
  function targets(kind, label) {
    const choices = players().filter(s => s !== me());
    const dealer=renderer()?.dealer;
    if (kind!=='peek' && dealer) choices.push({id:DEALER_TARGET,name:'Dealer',man:dealer});
    popup.classList.add('is-targeting');
    setChildren(panel, h('button',{type:'button',class:'reaction-back',onclick:()=>{
      menu();
      panel.querySelector('[data-reaction="'+kind+'"]')?.focus({preventScroll:true});
    }},'‹  '+label+' · Choose a target'),
      kind === 'peek' && h('small',{class:'peek-note'},'Just for laughs. Cards stay hidden.'),
      !choices.length && h('small',{class:'peek-note'},'No other players at the table.'),
      choices.map(s => {
        const image = h('canvas',{width:128,height:128,'aria-hidden':'true'});
        paintAvatar(image,s.man.avatar);
        return h('button',{type:'button',class:'reaction-target'+(s.id===DEALER_TARGET?' reaction-dealer':''),dataset:{target:s.id},
          onclick:()=>send(kind,s.id)}, image,h('span',null,s.name));
      }));
    popup.scrollTop=0;
    panel.querySelector('.reaction-target')?.focus({preventScroll:true});
  }
  function menu() {
    popup.classList.remove('is-targeting');
    panel.hidden = !ui.settings.value('reactions') || !me();
    if (panel.hidden) return;
    const button = ([id,icon,label], style, directed = false) => h('button',{
      type:'button',class:'reaction-'+style,
      'aria-label':label, title:label, dataset:{reaction:id},
      onclick:()=>directed ? targets(id,label) : send(id),
    }, id==='table' ? h('span',{html:tableIcon}) : h('span',{'aria-hidden':'true'},icon),
      style==='emoji' ? null : label, style==='peek' && h('small',null,'Just for fun  ›'));
    setChildren(panel,
      h('div',{class:'reaction-row'},REACTIONS.map(item=>button(item,'emoji'))),
      h('div',{class:'reaction-caption'},'Dance at the table'),
      h('div',{class:'reaction-grid'},DANCES.map(item=>button(item,'dance'))),
      h('div',{class:'reaction-caption'},'Throw to a player or the dealer'),
      h('div',{class:'reaction-grid'},THROWS.map(item=>button(item,'throw',true))),
      button(PEEK,'peek',true),
      renderer()?.dealer && button(COMPLAINT,'complain'));
    popup.scrollTop=0;
  }
  function toggle() {
    if (!popup.hidden) { close(); return; }
    menu();
    if (!bar && panel.hidden) return;
    popup.hidden=false;
    trigger.setAttribute('aria-expanded','true');
    popup.scrollTop=0;
  }
  function outside(e) { if (!popup.hidden && !wrap.contains(e.target)) close(); }
  function escape(e) {
    if (e.key === 'Escape' && !popup.hidden) {
      close(); trigger.focus(); e.stopPropagation();
    }
  }
  function sync() {
    close();
    if (!bar) trigger.hidden=!ui.settings.value('reactions');
    if (!ui.settings.value('reactions')) effects.clear();
  }
  sync();
  syncDealer();
  const offReady=session?.on('rendererReady',syncDealer);
  const offStart=session?.on('start',syncDealer);
  const off = session?.on('reaction',show);
  const settingsOff = ui.settings.onChange((_,keys)=>{ if (keys.includes('reactions')) sync(); });
  document.addEventListener('pointerdown',outside,true);
  document.addEventListener('keydown',escape,true);
  trigger.addEventListener('click',toggle);
  return () => {
    offReady?.(); offStart?.(); off?.(); settingsOff(); effects.clear();
    trigger.removeEventListener('click',toggle);
    document.removeEventListener('pointerdown',outside,true);
    document.removeEventListener('keydown',escape,true);
    if (!bar) wrap.remove();
  };
}
