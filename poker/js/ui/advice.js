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

// Placement (QA-03, change 0011): on phones the coach is a compact card in the bottom-right corner of the
// table, which the layout leaves free (the aids pills use the bottom-left one), so it never covers the
// hero's hole cards. Its reason is clamped to two lines and expands on tap. It no longer repeats the pot
// odds / stack / M pills (those metrics show only when their pill is switched off). Wide screens keep the
// bubble above the aids row.
export class Coach {
  constructor() {
    this.opts = { showPotOdds: true, showM: true, showHints: false };
    this.aidsEl = h('div', { class: 'aids', hidden: true, 'aria-live': 'off' });
    this.actionEl = h('span', { class: 'coach__action' });
    this.reasonEl = h('p', { class: 'coach__reason' });
    this.metricsEl = h('div', { class: 'coach__metrics' });
    this.closeBtn = h('button', { type: 'button', class: 'icon-btn coach__close', 'aria-label': 'Dismiss coach hint', html: iconSvg('close', { size: 16 }), onclick: (e) => { e.stopPropagation(); this.hide(true); } });
    this.el = h('aside', { class: 'coach', hidden: true, role: 'note', 'aria-label': 'Coach hint' },
      h('div', { class: 'coach__head' },
        h('span', { class: 'coach__icon', html: iconSvg('coach', { size: 18 }) }),
        h('span', { class: 'coach__title' }, 'Coach'),
        this.actionEl,
        this.closeBtn),
      this.metricsEl,
      this.reasonEl);
    // tap (or Enter) to read the whole reason; tap again to fold it back
    this.el.tabIndex = 0;
    this.el.setAttribute('aria-expanded', 'false');
    this.el.addEventListener('click', () => this.toggle());
    this.el.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); this.toggle(); } });
    this.dismissed = false;
  }

  /** Expand / collapse the reason (compact phone card). */
  toggle(open = !this.el.classList.contains('is-open')) {
    this.el.classList.toggle('is-open', !!open);
    this.el.setAttribute('aria-expanded', String(!!open));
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
    // The stack in BB and M share one pill ("148 BB · M 59"): on phones the coach line takes the corner
    // space the third pill used (QA-03), so the stack stays clear of the nearest seats' name plates.
    const stackBB = this.opts.showM && Number.isFinite(bb) ? `${bb >= 100 ? Math.round(bb) : Math.round(bb * 10) / 10} BB` : null;
    const m = this.opts.showM && Number.isFinite(mRatio) ? `M ${mLabel(mRatio)}` : null;
    if (stackBB || m) items.push([null, [stackBB, m].filter(Boolean).join(' · ')]);
    if (!items.length) { this.hideAids(); return; }
    setChildren(this.aidsEl, items.map(([k, v]) => h('span', { class: 'aid' }, k ? h('span', { class: 'aid__k' }, k) : null, h('b', { class: 'aid__v' }, v))));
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
    // Only what the aids pills do not already show (QA-03): equity and the chart always; pot odds, M and
    // the stack in BB only when their pill is switched off.
    const m = [];
    if (Number.isFinite(hint.equity)) m.push(['Equity', pct(hint.equity)]);
    if (Number.isFinite(hint.potOdds) && !this.opts.showPotOdds) m.push(['Pot odds', pct(hint.potOdds)]);
    if (Number.isFinite(hint.mRatio) && !this.opts.showM) m.push(['M', mLabel(hint.mRatio)]);
    if (Number.isFinite(hint.bb) && !this.opts.showM) m.push(['Stack', `${Math.round(hint.bb * 10) / 10} BB`]);
    if (hint.chart) m.push(['Chart', String(hint.chart)]);
    setChildren(this.metricsEl, m.map(([k, v]) => h('span', { class: 'metric' }, h('span', { class: 'metric__k' }, k), h('b', null, v))));
    this.metricsEl.hidden = !m.length;
    this.toggle(false);
    this.el.hidden = false;
    requestAnimationFrame(() => this.el.classList.add('is-in'));
  }

  hide(byUser = false) {
    if (byUser) this.dismissed = true;
    this.el.classList.remove('is-in');
    this.el.hidden = true;
  }
}
