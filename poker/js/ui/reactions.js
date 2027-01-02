import { h, setChildren } from './dom.js';
import { COOLDOWN, REACTIONS, THROWS } from '../config/reactions.js';
import { reactionLayer } from '../render/reactions.js';
import { paintAvatar } from '../render/portrait.js';

const smile = '<svg viewBox="0 0 24 24" width="23" height="23" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M8.5 14q3.5 4 7 0M9 9v1m6-1v1"/></svg>';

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
  function show(m) {
    if (!ui.settings.value('reactions') || document.hidden) return;
    const r = renderer();
    if (!r?.L) return;
    const actor = r.seats.find(s => s.occ && s.id === m.fromId);
    if (!actor) return;
    const target = m.targetId && r.seats.find(s => s.occ && s.id === m.targetId);
    if (m.targetId && !target) return;
    const label = [...REACTIONS,...THROWS].find(([id]) => id === m.kind)?.[2] || 'Take the L';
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
    if (!actor || (targetId && !players().some(p => p.id === targetId))) { close(); return; }
    if (performance.now() < next) {
      ui.overlays.toast('Give it a second', { ms:950 });
      return;
    }
    close();
    if (session) {
      if (!session.react(kind,targetId)) { ui.overlays.toast('Reaction unavailable'); return; }
    } else show({ kind,fromId:actor.id,targetId });
    next = performance.now()+COOLDOWN;
  }
  function targets(kind, label) {
    const choices = players().filter(s => s !== me());
    popup.classList.add('is-targeting');
    setChildren(panel, h('button',{type:'button',class:'reaction-back',onclick:menu},'‹  '+label+' · Choose a player'),
      choices.map(s => {
        const image = h('canvas',{width:128,height:128,'aria-hidden':'true'});
        paintAvatar(image,s.man.avatar);
        return h('button',{type:'button',class:'reaction-target',dataset:{target:s.id},
          onclick:()=>send(kind,s.id)}, image,h('span',null,s.name));
      }));
    popup.scrollTop=0;
    panel.querySelector('.reaction-target')?.focus({preventScroll:true});
  }
  function menu() {
    popup.classList.remove('is-targeting');
    panel.hidden = !ui.settings.value('reactions') || !me();
    if (panel.hidden) return;
    const button = ([id,icon,label], directed) => h('button',{
      type:'button',class:directed?'reaction-throw':'reaction-emoji',
      'aria-label':label, title:label, dataset:{reaction:id},
      onclick:()=>directed ? targets(id,label) : send(id),
    },h('span',{'aria-hidden':'true'},icon),directed ? label : null);
    setChildren(panel,
      h('div',{class:'reaction-row'},REACTIONS.map(item=>button(item,false))),
      h('button',{type:'button',class:'reaction-dance',dataset:{reaction:'dance'},onclick:()=>send('dance')},
        h('b',{'aria-hidden':'true'},'L'), 'Take the L', h('small',null,'Dance ♫')),
      h('div',{class:'reaction-caption'},'Throw to a player'),
      h('div',{class:'reaction-row'},THROWS.map(item=>button(item,true))));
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
  const off = session?.on('reaction',show);
  const settingsOff = ui.settings.onChange((_,keys)=>{ if (keys.includes('reactions')) sync(); });
  document.addEventListener('pointerdown',outside,true);
  document.addEventListener('keydown',escape,true);
  trigger.addEventListener('click',toggle);
  return () => {
    off?.(); settingsOff(); effects.clear();
    trigger.removeEventListener('click',toggle);
    document.removeEventListener('pointerdown',outside,true);
    document.removeEventListener('keydown',escape,true);
    if (!bar) wrap.remove();
  };
}
