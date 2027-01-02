import { h } from './dom.js';
import { iconSvg } from './icons.js';

// The controller (the host for network games) owns the decision. A mobile
// client may sleep after leaving the table and still gets checked/folded.
export function mountAway(ui, renderer, session, solo) {
  const id = () => solo?.heroPlayerId ?? session?.playerId ?? session?.hostPlayer?.id;
  const host = !!session?.hostPlayer;
  const label = h('span',{},'Auto-fold');
  const toggle = h('button',{type:'button',class:'away-toggle',title:'Auto-fold · check when free',
    'aria-label':'Auto-fold', 'aria-pressed':'false', onclick:()=>request(!active)},
    h('span',{html:iconSvg('coffee',{size:19})}), label);
  const resume = h('button',{type:'button',class:'away-return',onclick:()=>request(false)},'I’m back');
  const notice = h('div',{class:'away-notice',role:'status',hidden:true},
    h('div',{},h('strong',{},'Auto-fold on'),h('small',{},'Check when free. Blinds still apply.')),resume);
  let active=false, eliminated=false;
  let ids=new Set();
  const off=[];
  ui.hud.tools.prepend(toggle);
  ui.actionbar.el.append(notice);
  function paint() {
    const r=renderer();
    if (r) { r.opts.reactions=ui.settings.value('reactions'); r.awayIds=ids; r._wake?.(); }
  }
  function sync(players) {
    ids=new Set(players.filter(p=>p.away).map(p=>p.id));
    paint();
    const wasAway=active;
    active=!eliminated && ids.has(id());
    toggle.hidden = eliminated || session?.role==='spectator';
    toggle.setAttribute('aria-pressed',String(active));
    label.textContent=active?'Back':'Auto-fold';
    notice.hidden=!active;
    ui.actionbar.el.classList.toggle('is-away',active);
    if (wasAway!==active) ui.actionbar.clearPreAction();
  }
  function request(on) {
    if (solo) {
      if (solo.setAway(id(),on)) sync([{id:id(),away:on}]);
      else ui.overlays.toast('Wait until you’re seated.');
    } else if (!session.setAway(on)) ui.overlays.toast('Could not change auto-fold. Check your connection.');
  }
  paint();
  off.push(ui.on('settings',paint));
  off.push(ui.on('eliminated',playerId=>{
    if (playerId!==id()) return;
    eliminated=true;
    ids.delete(playerId);
    sync([...ids].map(id=>({id,away:true})));
  }));
  if (session) {
    off.push(session.on(host?'tablePresence':'presence',sync));
    off.push(session.on('rendererReady',paint));
    sync(session.tablePresence || []);
  }
  return ()=>{
    for (const stop of off) stop();
    toggle.remove();
    notice.remove();
    ui.actionbar.el.classList.remove('is-away');
  };
}
