// Practice aids on the hero's turn:
//  - an "aids" strip (pot odds, M-ratio, stack in BB), shown when the matching settings are on;
//  - a dismissible "Coach" bubble showing a hint from adviseHero(): { action, reason, equity?, potOdds?, mRatio?, bb?, chart? }.
import { h, setChildren } from './dom.js';
import { iconSvg } from './icons.js';
import { chips, pct, mLabel } from './format.js';

function actionText(a) {
  if (!a) return '';
  switch (a.type) {
    case 'fold': return 'Fold';
    case 'check': return 'Check';
    case 'call': return 'Call';
    case 'bet': return `Bet ${chips(a.amount)}`;
    case 'raise': return `Raise to ${chips(a.amount)}`;
    case 'allin': return 'All-in';
    default: return String(a.type || '');
  }
}

export class Coach {
  constructor() {
    this.opts = { showPotOdds: true, showM: true, showHints: false };
    this.aidsEl = h('div', { class: 'aids', hidden: true, 'aria-live': 'off' });
    this.actionEl = h('span', { class: 'coach__action' });
    this.reasonEl = h('p', { class: 'coach__reason' });
    this.metricsEl = h('div', { class: 'coach__metrics' });
    this.closeBtn = h('button', { type: 'button', class: 'icon-btn coach__close', 'aria-label': 'Dismiss coach hint', html: iconSvg('close', { size: 18 }), onclick: () => this.hide(true) });
    this.el = h('aside', { class: 'coach', hidden: true, role: 'note', 'aria-label': 'Coach hint' },
      h('div', { class: 'coach__head' },
        h('span', { class: 'coach__icon', html: iconSvg('coach', { size: 18 }) }),
        h('span', { class: 'coach__title' }, 'Coach'),
        this.actionEl,
        this.closeBtn),
      this.reasonEl,
      this.metricsEl);
    this.dismissed = false;
  }

  /** { showPotOdds, showM, showHints } (from settings). */
  setOptions(opts) {
    Object.assign(this.opts, opts);
    if (!this.opts.showHints) this.hide();
    if (!this.opts.showPotOdds && !this.opts.showM) this.hideAids();
  }

  /** Show the aids strip: { potOdds?: 0..1, mRatio?, bb? (stack in BB), toCall? }. Respects settings. */
  showAids({ potOdds, mRatio, bb } = {}) {
    const items = [];
    if (this.opts.showPotOdds && Number.isFinite(potOdds)) items.push(['Pot odds', pct(potOdds)]);
    if (this.opts.showM && Number.isFinite(bb)) items.push(['Stack', `${bb >= 100 ? Math.round(bb) : Math.round(bb * 10) / 10} BB`]);
    if (this.opts.showM && Number.isFinite(mRatio)) items.push(['M', mLabel(mRatio)]);
    if (!items.length) { this.hideAids(); return; }
    setChildren(this.aidsEl, items.map(([k, v]) => h('span', { class: 'aid' }, h('span', { class: 'aid__k' }, k), h('b', { class: 'aid__v' }, v))));
    this.aidsEl.hidden = false;
  }

  hideAids() { this.aidsEl.hidden = true; }

  /** Show a coach hint (only when the "Coach hints" setting is on). Re-shows after a dismissal. */
  show(hint) {
    if (!hint || !this.opts.showHints) return;
    this.dismissed = false;
    this.actionEl.textContent = actionText(hint.action);
    this.reasonEl.textContent = hint.reason || '';
    this.reasonEl.hidden = !hint.reason;
    const m = [];
    if (Number.isFinite(hint.equity)) m.push(['Equity', pct(hint.equity)]);
    if (Number.isFinite(hint.potOdds)) m.push(['Pot odds', pct(hint.potOdds)]);
    if (Number.isFinite(hint.mRatio)) m.push(['M', mLabel(hint.mRatio)]);
    if (Number.isFinite(hint.bb)) m.push(['Stack', `${Math.round(hint.bb * 10) / 10} BB`]);
    if (hint.chart) m.push(['Chart', String(hint.chart)]);
    setChildren(this.metricsEl, m.map(([k, v]) => h('span', { class: 'metric' }, h('span', { class: 'metric__k' }, k), h('b', null, v))));
    this.metricsEl.hidden = !m.length;
    this.el.hidden = false;
    requestAnimationFrame(() => this.el.classList.add('is-in'));
  }

  hide(byUser = false) {
    if (byUser) this.dismissed = true;
    this.el.classList.remove('is-in');
    this.el.hidden = true;
  }
}
