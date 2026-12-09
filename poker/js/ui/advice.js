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

/** Layouts where the coach is the always-open bubble above the aids row (keep in sync with css/styles.css). */
export const WIDE_COACH_MQ = '(min-width: 900px) and (min-height: 521px)';

/** Which aids pills may be dropped, in order, so the bottom-left stack clears the seats (F-07). */
export const AID_FIT_ORDER = [[], ['stack'], ['stack', 'odds']];

const hits = (a, b, pad = 0) => a.x0 < b.x1 + pad && a.x1 > b.x0 - pad && a.y0 < b.y1 + pad && a.y1 > b.y0 - pad;

/**
 * F-07 (change 0015): fit the phone stack in the bottom-left corner of the table (coach pill on top of the aids
 * pills, bottom-anchored) clear of every keep-out (opponents' name plates and heads, the hero's cards).
 * rows: [{ key, w, h }] top to bottom (key 'coach' | 'odds' | 'stack'); anchor { left, bottom, gap }; keepOuts in
 * the same coordinates. Tries AID_FIT_ORDER: all rows, then without the stack/M pill (the HUD shows the stack,
 * BB and M too), then without the pot-odds pill (the open coach repeats pot odds then). The coach pill itself is
 * never dropped. Returns { hide: [keys], rects: [{ key, x0, y0, x1, y1 }], ok } (ok false: nothing fitted, the
 * smallest stack is used).
 */
export function fitAidStack(rows, { left, bottom, gap = 3 }, keepOuts = [], pad = 3) {
  let last = null;
  for (const hide of AID_FIT_ORDER) {
    const vis = rows.filter((r) => !hide.includes(r.key));
    const rects = [];
    let y = bottom;
    for (let i = vis.length - 1; i >= 0; i--) {
      const r = vis[i];
      rects.unshift({ key: r.key, x0: left, x1: left + r.w, y0: y - r.h, y1: y });
      y -= r.h + gap;
    }
    last = { hide, rects, ok: !rects.some((R) => keepOuts.some((K) => hits(R, K, pad))) };
    if (last.ok) return last;
  }
  return last;
}

/**
 * F-07: the open coach is a bottom sheet (phones). Its height stops `pad` px below the lowest keep-out it would
 * overlap horizontally (opponents' plates and heads, the hero's cards; the HUD in the landscape column), never
 * less than `min`. sheet: { x0, x1, bottom } (viewport px). Returns null when nothing limits it.
 */
export function sheetMaxHeight({ x0, x1, bottom }, keepOuts = [], { min = 96, pad = 6 } = {}) {
  let top = -Infinity;
  for (const K of keepOuts) if (K.x1 > x0 && K.x0 < x1 && K.y1 < bottom) top = Math.max(top, K.y1 + pad);
  return top === -Infinity ? null : Math.max(min, Math.round(bottom - top));
}

/**
 * F-07, wide layouts: the always-open bubble in the bottom-left corner. Step 1: the widest it may be so its right
 * edge stops `pad` px left of every keep-out that intrudes from the right at its height (the hero's left
 * neighbour's plate / head), never under `min`. B = the bubble's natural rect. Returns null when nothing intrudes.
 */
export function bubbleMaxWidth(B, keepOuts = [], { min = 160, pad = 8, lookUp = 220 } = {}) {
  let right = Infinity;
  for (const K of keepOuts) {
    if (K.x0 <= B.x0 + min * 0.75) continue;           // something above/left of the corner: step 2 handles it
    if (K.y1 < B.y0 - lookUp || K.y0 > B.y1) continue; // not at the bubble's height (allowing it to grow taller)
    right = Math.min(right, K.x0 - pad);
  }
  return right === Infinity ? null : Math.max(min, Math.round(right - B.x0));
}

/**
 * F-07, wide layouts, step 2: the highest the bubble's top may reach: `pad` px below the lowest keep-out above it
 * that overlaps it horizontally. Returns null when nothing is above it.
 */
export function bubbleTopLimit(B, keepOuts = [], { pad = 6 } = {}) {
  let top = -Infinity;
  for (const K of keepOuts) if (K.x1 > B.x0 && K.x0 < B.x1 && K.y0 < B.y1 && K.y1 < B.y1) top = Math.max(top, K.y1 + pad);
  return top === -Infinity ? null : top;
}

// Placement (QA-03, change 0011; F-07, change 0015):
//  - phones: the coach is one more pill on top of the aids column in the bottom-left corner of the table, which
//    the layout leaves free; the column is fitted at every turn against the live seat positions (fitAidStack),
//    so neither the pill nor the aids ever sit on a name plate at 6-10 handed. Tapping the pill opens the reason
//    as a bottom sheet that belongs to the hero: it slides up over the action bar (and the hero's own strip),
//    sized so it never reaches the hero's cards or an opponent's plate (sheetMaxHeight); a tap anywhere outside,
//    on the sheet, the x, Esc or acting closes it. In the landscape column layout the sheet covers the action
//    column only.
//  - wide screens: the bubble above the aids row, always open (no sheet).
// It never repeats the pot odds / stack / M pills (those metrics show only when their pill is switched off or
// dropped to fit).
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
    this.open = false;
    this._hint = null;
    this._keepOut = () => [];   // () => viewport rects the stack / sheet must not cover (set by createUI)
    this._fitRaf = 0;
    this._compact = false;      // wide screen, but the bubble cannot sit clear of the seats: pill + sheet (0018)

    // F-07: the phone bottom sheet (mounted by createUI next to the action bar) and its tap-outside scrim
    this.sheetActionEl = h('b', { class: 'coach-sheet__action' });
    this.sheetMetricsEl = h('div', { class: 'coach-sheet__metrics' });
    this.sheetReasonEl = h('p', { class: 'coach-sheet__reason' });
    this.sheetEl = h('section', { class: 'coach-sheet', hidden: true, role: 'dialog', 'aria-label': 'Coach hint', tabindex: '-1' },
      h('div', { class: 'coach-sheet__head' },
        h('span', { class: 'coach-sheet__icon', html: iconSvg('coach', { size: 18 }) }),
        h('span', { class: 'coach-sheet__title' }, 'Coach'),
        this.sheetActionEl,
        h('button', { type: 'button', class: 'icon-btn coach-sheet__close', 'aria-label': 'Close the coach hint', html: iconSvg('close', { size: 16 }),
          onclick: (e) => { e.stopPropagation(); this.toggle(false); } })),
      this.sheetMetricsEl,
      this.sheetReasonEl);
    this.scrimEl = h('div', { class: 'coach-scrim', hidden: true, 'aria-hidden': 'true' });
    // quick to dismiss: a tap anywhere outside the sheet, or on the sheet itself (scrolling the reason does not)
    this.scrimEl.addEventListener('pointerdown', (e) => { e.preventDefault(); this.toggle(false); });
    this.sheetEl.addEventListener('click', () => this.toggle(false));
    this.sheetEl.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); this.toggle(false); } });
  }

  /** `fn()` -> viewport rects ({ x0, y0, x1, y1 }) of what the coach must not cover (createUI wires the table's). */
  setKeepOut(fn) {
    this._keepOut = typeof fn === 'function' ? fn : () => [];
    this.refit();
  }

  /** The bubble layout: a wide screen where the bubble fits clear of the seats (else `_compact`, see _fit). */
  _wide() {
    return !this._compact && this._wideMQ();
  }

  _wideMQ() {
    return typeof matchMedia === 'function' && matchMedia(WIDE_COACH_MQ).matches;
  }

  /**
   * Change 0018: on a wide screen whose bottom-left corner holds seats (an iPad in landscape, 1024 x 768 or
   * 1194 x 834; a small laptop window), the always-open bubble covered the hero's left-hand neighbours' name plates
   * and the narrowing of F-07 could not clear them. There the coach becomes the phone's pill + bottom sheet
   * (`is-compact`, css/styles.css), fitted the same way (fitAidStack, sheetMaxHeight).
   */
  _setCompact(on) {
    on = !!on;
    if (!!this._compact === on) return;
    this._compact = on;
    for (const el of [this.el, this.aidsEl, this.sheetEl, this.scrimEl]) el.classList.toggle('is-compact', on);
    if (this.open) this.toggle(false);
  }

  _keepOuts() {
    try { return (this._keepOut() || []).filter((R) => R && Number.isFinite(R.x0) && Number.isFinite(R.y1)); } catch { return []; }
  }

  /**
   * Expand / collapse the reason. Phones: the bottom sheet (F-07). Wide screens: the bubble is always open.
   */
  toggle(open = !this.open) {
    open = !!open && !this.el.hidden;
    this.open = open;
    const sheet = open && !this._wide();
    // phones: the pill stays one line (hidden under the sheet); wide screens: the bubble (always open anyway)
    this.el.classList.toggle('is-open', open && !sheet);
    this.el.classList.toggle('is-sheet', sheet);
    this.aidsEl.classList.toggle('is-sheet', sheet); // the sheet shows their numbers itself
    this.el.setAttribute('aria-expanded', String(open));
    if (sheet) {
      this.scrimEl.hidden = false;
      this.sheetEl.hidden = false;
      this._sizeSheet();
      requestAnimationFrame(() => { this.sheetEl.classList.add('is-in'); this.sheetEl.focus?.({ preventScroll: true }); });
    } else if (!this.sheetEl.hidden) {
      const hadFocus = typeof document !== 'undefined' && this.sheetEl.contains(document.activeElement);
      this.sheetEl.classList.remove('is-in');
      this.sheetEl.hidden = true;
      this.scrimEl.hidden = true;
      if (hadFocus && !this.el.hidden) this.el.focus?.({ preventScroll: true });
    }
  }

  /** The sheet's height: down to just below the lowest seat element / hero card above it (sheetMaxHeight). */
  _sizeSheet() {
    this.sheetEl.style.maxHeight = '';
    if (typeof innerHeight !== 'number') return;
    const b = this.sheetEl.getBoundingClientRect();
    const mh = sheetMaxHeight({ x0: b.left, x1: b.right, bottom: innerHeight }, this._keepOuts());
    if (mh) this.sheetEl.style.maxHeight = `${mh}px`;
  }

  /** Re-fit the phone stack (and the open sheet) to the current seats, once per frame. */
  refit() {
    if (this._fitRaf || typeof requestAnimationFrame !== 'function') return;
    this._fitRaf = requestAnimationFrame(() => {
      this._fitRaf = 0;
      this._fit();
      if (this.open && !this.sheetEl.hidden) this._sizeSheet();
    });
  }

  _fit() {
    const pills = [...this.aidsEl.children];
    for (const p of pills) p.classList.remove('is-fitted-out');
    this.aidsEl.classList.remove('is-fitted-out');
    this._fitHidden = [];
    this.el.style.maxWidth = '';
    this.reasonEl.style.maxHeight = '';
    if (this._wideMQ()) {
      // wide: the always-open bubble when it can sit clear of the seats, else the pill + sheet (change 0018).
      // An open sheet stays a sheet until it is closed (a refit must not snatch it from under the reader).
      if (!(this._compact && this.open)) {
        this._setCompact(false);
        if (this._fitWide()) return;
        this.el.style.maxWidth = '';
        this.reasonEl.style.maxHeight = '';
        this._setCompact(true);
      }
    } else this._setCompact(false);
    const stack = this.el.parentElement;
    if (!stack || !stack.getBoundingClientRect) return;
    const rows = [];
    const coachShown = !this.el.hidden;
    if (coachShown) rows.push({ key: 'coach', el: this.el, w: this.el.offsetWidth, h: this.el.offsetHeight });
    if (!this.aidsEl.hidden) for (const p of pills) rows.push({ key: p.dataset.k || 'aid', el: p, w: p.offsetWidth, h: p.offsetHeight });
    if (!rows.length) return;
    const s = stack.getBoundingClientRect();
    const gap = parseFloat(getComputedStyle(stack).rowGap) || 3;
    const res = fitAidStack(rows, { left: s.left, bottom: s.bottom, gap }, this._keepOuts());
    for (const r of rows) if (r.key !== 'coach' && res.hide.includes(r.key)) r.el.classList.add('is-fitted-out');
    if (pills.length && pills.every((p) => p.classList.contains('is-fitted-out'))) this.aidsEl.classList.add('is-fitted-out');
    // a dropped pill's number moves into the open coach (the metrics line)
    this._fitHidden = res.hide;
    if (this._hint) this._renderMetrics(this._hint);
  }

  /**
   * Wide layouts: keep the always-open bubble clear of the seats (F-07) by narrowing it (bubbleMaxWidth) and, if
   * it then grows into a seat above, by capping its reason's height so the reason scrolls (bubbleTopLimit).
   * Returns true when the bubble and the aids row end up clear of every seat; false means: use the compact pill.
   */
  _fitWide() {
    if (!this.el.getBoundingClientRect) return true;
    const keep = this._keepOuts().filter((K) => K.kind !== 'hud');
    if (!keep.length) return true;
    const rectOf = (el) => { const b = el.getBoundingClientRect(); return { x0: b.left, y0: b.top, x1: b.right, y1: b.bottom }; };
    // the bubble and the aids row must both sit clear of every seat (change 0018: the row is checked too)
    const clear = () => [this.el, this.aidsEl].filter((el) => !el.hidden).every((el) => {
      const R = rectOf(el);
      return R.x1 - R.x0 < 1 || !keep.some((K) => hits(R, K, 4));
    });
    if (clear()) return true;
    if (this.el.hidden) return false;
    let B = rectOf(this.el);
    const mw = bubbleMaxWidth(B, keep);
    if (mw && mw < B.x1 - B.x0) {
      this.el.style.maxWidth = `${mw}px`;
      B = rectOf(this.el);
      // too narrow to say what to do ("Coach B…"): the pill shows the whole action instead (change 0018)
      if (this.actionEl.scrollWidth > this.actionEl.clientWidth + 1) return false;
    }
    if (clear()) return true;
    const top = bubbleTopLimit(B, keep);
    if (top != null && top > B.y0 && !this.reasonEl.hidden) {
      const rh = this.reasonEl.getBoundingClientRect().height;
      this.reasonEl.style.maxHeight = `${Math.max(36, Math.floor(rh - (top - B.y0)))}px`;
    }
    return clear();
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
    if (this.opts.showPotOdds && Number.isFinite(potOdds)) items.push(['odds', 'Pot odds', pct(potOdds)]);
    // The stack in BB and M share one pill ("148 BB · M 59"): on phones the coach line takes the corner
    // space the third pill used (QA-03), so the stack stays clear of the nearest seats' name plates.
    const stackBB = this.opts.showM && Number.isFinite(bb) ? `${bb >= 100 ? Math.round(bb) : Math.round(bb * 10) / 10} BB` : null;
    const m = this.opts.showM && Number.isFinite(mRatio) ? `M ${mLabel(mRatio)}` : null;
    if (stackBB || m) items.push(['stack', null, [stackBB, m].filter(Boolean).join(' · ')]);
    if (!items.length) { this.hideAids(); return; }
    setChildren(this.aidsEl, items.map(([key, k, v]) => h('span', { class: 'aid', dataset: { k: key } }, k ? h('span', { class: 'aid__k' }, k) : null, h('b', { class: 'aid__v' }, v))));
    this.aidsEl.hidden = false;
    this.refit();
  }

  hideAids() { this.aidsEl.hidden = true; }

  /** Show a coach hint (only when the "Coach hints" setting is on). Re-shows after a dismissal. */
  show(hint) {
    if (!hint || !this.opts.showHints) return;
    this.dismissed = false;
    this._hint = hint;
    this.actionEl.textContent = actionText(hint.action);
    this.sheetActionEl.textContent = actionText(hint.action);
    this.reasonEl.textContent = hint.reason || '';
    this.reasonEl.hidden = !hint.reason;
    this.sheetReasonEl.textContent = hint.reason || '';
    this.sheetReasonEl.hidden = !hint.reason;
    this._renderMetrics(hint);
    this.toggle(false);
    this.el.hidden = false;
    requestAnimationFrame(() => this.el.classList.add('is-in'));
    this.refit();
  }

  /**
   * Only what the aids pills do not already show (QA-03): equity and the chart always; pot odds, M and the
   * stack in BB when their pill is switched off or was dropped to keep the corner clear of the seats (F-07).
   */
  _renderMetrics(hint) {
    const dropped = this._fitHidden || [];
    const showOdds = this.opts.showPotOdds && !dropped.includes('odds');
    const showStack = this.opts.showM && !dropped.includes('stack');
    const m = [];
    if (Number.isFinite(hint.equity)) m.push(['Equity', pct(hint.equity)]);
    if (Number.isFinite(hint.potOdds) && !showOdds) m.push(['Pot odds', pct(hint.potOdds)]);
    if (Number.isFinite(hint.mRatio) && !showStack) m.push(['M', mLabel(hint.mRatio)]);
    if (Number.isFinite(hint.bb) && !showStack) m.push(['Stack', `${Math.round(hint.bb * 10) / 10} BB`]);
    if (hint.chart) m.push(['Chart', String(hint.chart)]);
    const chips = (list) => list.map(([k, v]) => h('span', { class: 'metric' }, h('span', { class: 'metric__k' }, k), h('b', null, v)));
    setChildren(this.metricsEl, chips(m));
    this.metricsEl.hidden = !m.length;
    // the phone sheet hides the aids pills while it is open, so it carries every number itself
    const all = [];
    if (Number.isFinite(hint.equity)) all.push(['Equity', pct(hint.equity)]);
    if (Number.isFinite(hint.potOdds)) all.push(['Pot odds', pct(hint.potOdds)]);
    if (Number.isFinite(hint.bb)) all.push(['Stack', `${Math.round(hint.bb * 10) / 10} BB`]);
    if (Number.isFinite(hint.mRatio)) all.push(['M', mLabel(hint.mRatio)]);
    if (hint.chart) all.push(['Chart', String(hint.chart)]);
    setChildren(this.sheetMetricsEl, chips(all));
    this.sheetMetricsEl.hidden = !all.length;
  }

  hide(byUser = false) {
    if (byUser) this.dismissed = true;
    this.toggle(false);
    this.el.classList.remove('is-in');
    this.el.hidden = true;
    this._hint = null;
  }
}
