// Action bar: Fold / Check|Call / Bet|Raise, the bet-sizing sheet, pre-action toggles,
// keyboard shortcuts and the turn timer.
//
//   const action = await actionbar.prompt(legal, { street, pot, bb, heroStack, toCall, deadline?, totalMs? });
//   // -> { type:'fold'|'check'|'call'|'bet'|'raise'|'allin', amount? }   (amount = raise-TO total for bet/raise)
//   // -> null if cancelPrompt() was called (e.g. the host timed the turn out)
//
// States (data-state on .actionbar): 'idle' (message), 'pre' (pre-action toggles), 'act' (decision buttons),
// 'size' (bet sheet open; the bar shows Back + the big Confirm button).
import { h, Emitter } from './dom.js';
import { iconSvg } from './icons.js';
import * as B from './betsizing.js';
import { chips, bb as bbLabel, parseAmount, pct } from './format.js';

/** Clicks within this many ms of a prompt appearing are ignored (protects against double-taps). */
const GUARD_MS = 250;
/** Width of the slider thumb in css/styles.css (.betsheet__range::-webkit-slider-thumb). */
const RANGE_THUMB_PX = 30;

export class ActionBar extends Emitter {
  /**
   * @param {object} deps
   * @param {(opts) => Promise<boolean>} [deps.confirm]  confirm dialog (Overlays.confirm)
   * @param {() => boolean} [deps.isBlocked]            true while a modal/panel should swallow shortcuts
   * @param {(text: string) => void} [deps.announce]    screen-reader announcement
   */
  constructor({ confirm, isBlocked, announce } = {}) {
    super();
    this._confirm = confirm || (async ({ message }) => window.confirm(message));
    this._isBlocked = isBlocked || (() => false);
    this._announce = announce || (() => {});
    this.opts = { haptics: true, confirmFold: true, keyboard: true };
    this.state = 'idle';
    this._legal = null;
    this._ctx = null;
    this._resolve = null;
    this._pre = null;
    this._preInfo = { toCall: 0 };
    this._amount = 0;
    this._sizes = [];
    this._shownAt = 0;
    this._busy = false;
    this._build();
    this._onKey = this._onKey.bind(this);
    document.addEventListener('keydown', this._onKey);
  }

  // ---------------------------------------------------------------- public API

  /** { haptics, confirmFold, keyboard } */
  setOptions(opts) { Object.assign(this.opts, opts); }

  get isPrompting() { return !!this._resolve; }

  /**
   * Ask the hero for an action. Resolves with a contract Action, or null if cancelPrompt() is called.
   * ctx: { street: 'preflop'|'flop'|'turn'|'river', pot?, bb?, heroStack?, toCall?, deadline? (ms epoch), totalMs?,
   *        unit? (smallest chip in play: sizes are whole chips), limpers? (preflop limpers: iso-raise sizes) }
   * Missing ctx values fall back to the LegalActions fields (pot, bigBlind, stack, callAmount).
   * Note: prompt() discards any pre-action. Call resolvePreAction(legal) first if you want to honour it.
   */
  prompt(legal, ctx = {}) {
    if (this._resolve) this._finish(null, true);
    this._legal = legal;
    this._sz = null;
    this._ctx = {
      ...ctx,
      street: ctx.street || 'preflop',
      bb: ctx.bb ?? legal.bigBlind,
      pot: ctx.pot ?? legal.pot,
      heroStack: ctx.heroStack ?? legal.stack,
      toCall: ctx.toCall ?? legal.callAmount,
    };
    this._pre = null;
    this._syncPre();
    this._renderMain();
    this._setState('act');
    this._shownAt = performance.now();
    this._startTimer(ctx.deadline, ctx.totalMs);
    if (this.opts.haptics) { try { navigator.vibrate?.(10); } catch { /* unsupported */ } }
    const callTxt = legal.canCheck ? 'You can check.' : legal.canCall ? `${chips(Math.min(legal.callAmount, legal.stack))} to call.` : '';
    this._announce(`Your turn. ${callTxt} Pot ${chips(this._ctx.pot)}.`);
    this.emit('prompt', { legal, ctx: this._ctx });
    return new Promise((resolve) => { this._resolve = resolve; });
  }

  /** Abort the pending prompt (resolves it with null) and go idle. */
  cancelPrompt() {
    if (this._resolve) this._finish(null);
  }

  /**
   * Show the pre-action toggles while it is not the hero's turn (hero still in the hand).
   * info: { toCall } = chips the hero would have to call right now (0 if nothing to call).
   * A selected "Check" pre-action is dropped if a bet comes in; a "Call X" is dropped if X changes.
   */
  showPreActions({ toCall = 0 } = {}) {
    if (this._resolve) return;
    this._preInfo = { toCall };
    // A selected "Check" (a bet came in) or "Call X" (the amount changed) no longer applies. It is cleared,
    // visibly (the button flashes and screen readers hear why), never silently (QA-11).
    let dropped = null;
    if (this._pre?.type === 'check' && toCall > 0) dropped = `Check cancelled: ${chips(toCall)} to call now`;
    else if (this._pre?.type === 'call' && this._pre.amount !== toCall) {
      dropped = `Call ${chips(this._pre.amount)} cancelled: ${toCall > 0 ? `${chips(toCall)} to call now` : 'nothing to call now'}`;
    }
    if (dropped) {
      this._pre = null;
      this._flashPre(this.pre.check);
      this._announce(dropped);
      this.emit('preaction', null);
    }
    this.pre.checkfold._lab.textContent = toCall > 0 ? 'Fold' : 'Check/Fold';
    this.pre.check._lab.textContent = toCall > 0 ? `Call ${chips(toCall)}` : 'Check';
    this.pre.callany._lab.textContent = 'Call any';
    this._syncPre();
    this._setState('pre');
  }

  _flashPre(b) {
    b.classList.remove('is-changed');
    void b.offsetWidth; // restart the animation
    b.classList.add('is-changed');
    clearTimeout(b._flashT);
    b._flashT = setTimeout(() => b.classList.remove('is-changed'), 900);
  }

  /** Currently selected pre-action: { type:'checkfold'|'check'|'call'|'callany', amount? } or null. */
  getPreAction() { return this._pre ? { ...this._pre } : null; }

  clearPreAction() {
    this._pre = null;
    this._syncPre();
    this.emit('preaction', null);
  }

  /**
   * Turn the selected pre-action into a contract Action for this decision (or null if it no longer
   * applies), and clear it. checkfold -> check if free else fold; check -> check only if free;
   * call X -> call only if the amount is unchanged; callany -> call (or check if free).
   */
  resolvePreAction(legal) {
    const p = this._pre;
    if (!p || !legal) return null;
    this.clearPreAction();
    switch (p.type) {
      case 'checkfold': return legal.canCheck ? { type: 'check' } : { type: 'fold' };
      case 'check': return legal.canCheck ? { type: 'check' } : null;
      case 'call':
        if (legal.canCall && legal.callAmount === p.amount) return { type: 'call' };
        return null;
      case 'callany':
        if (legal.canCall) return { type: 'call' };
        return legal.canCheck ? { type: 'check' } : null;
      default: return null;
    }
  }

  /**
   * Idle state with an optional message ("Waiting for the next hand…"). Clears any pre-action.
   * opts.action = { label, onClick, title? }: a prominent button next to the message, e.g. "Skip ⏭" after the
   * hero folds (QA-01). It acts once (then disables itself); a later setIdle() replaces or removes it.
   * Desktop: the S key presses it.
   */
  setIdle(text = '', { action = null } = {}) {
    if (this._resolve) this._finish(null);
    this._pre = null;
    this._syncPre();
    this._setIdleContent(text, action);
    this._setState('idle');
  }

  /** The idle message (and optional button) without changing the state. */
  _setIdleContent(text = '', action = null) {
    this.idleText.textContent = text;
    this._idleAction = action && typeof action.onClick === 'function' ? action : null;
    const b = this.idleBtn;
    if (this._idleAction) {
      b._lab.textContent = action.label || 'Skip';
      b.title = action.title || '';
      b.setAttribute('aria-label', action.title || action.label || 'Skip');
      b.disabled = false;
      b.hidden = false;
    } else {
      b.hidden = true;
    }
    this.idleEl.classList.toggle('has-action', !!this._idleAction);
  }

  /** Press the idle action button (tap, click or the S key). */
  _pressIdle() {
    const a = this._idleAction;
    if (!a || this.idleBtn.hidden || this.idleBtn.disabled) return;
    this._idleAction = null;
    this.idleBtn.disabled = true;
    try { a.onClick(); } catch (err) { console.error(err); }
  }

  /** Open the bet sheet (only while prompting and when betting/raising is legal). */
  openSizing(amount) {
    const L = this._legal;
    if (!this._resolve || !B.canAggress(L)) return;
    const sizeOpts = this._sizeOpts();
    // The sizing controls work in whole chips (QA-02): the slider's low end is the smallest legal multiple
    // of the chip unit; the real minimum still applies to typed amounts.
    this._sz = B.sizingLegal(L, sizeOpts.unit);
    this._sizes = B.quickSizes(L, sizeOpts);
    this.sChips.replaceChildren(...this._sizes.map((s, i) => h('button', {
      type: 'button', class: `qchip${s.id === 'allin' ? ' qchip--allin' : ''}`, title: s.title,
      'aria-pressed': 'false', dataset: { id: s.id }, disabled: (s.capped && s.id !== 'allin') || null,
      onclick: () => this._setAmount(s.amount),
    }, h('span', { class: 'qchip__label' }, s.label), h('kbd', { class: 'qchip__kbd', 'aria-hidden': 'true' }, String(i + 1)))));
    const min = this._sz.minRaiseTo;
    const max = L.maxRaiseTo;
    this.sMin.textContent = chips(Math.min(min, max));
    this.sMax.textContent = chips(max);
    this.sRange.disabled = min >= max;
    this._setState('size');
    this._setAmount(amount ?? B.defaultSize(L, sizeOpts));
  }

  /** Quick-size options from the prompt context: street, limpers (iso-raise sizes), unit (smallest chip). */
  _sizeOpts() {
    const c = this._ctx || {};
    const unit = Number.isFinite(c.unit) && c.unit > 1 ? Math.round(c.unit) : 1;
    const limpers = Number.isFinite(c.limpers) && c.limpers > 0 ? Math.floor(c.limpers) : 0;
    return { street: c.street, limpers, unit };
  }

  closeSizing() {
    if (this.state === 'size') this._setState('act');
  }

  /**
   * The hero's hole cards, shown small in the bet sheet header: on portrait phones the sheet covers the
   * bottom of the table, where the hero's cards are drawn. cards = ['As','Kd'] or null; fourColor follows
   * the deck setting. (Added by the integration, change 0006.)
   */
  setHoleCards(cards, { fourColor = false } = {}) {
    const SUIT = { s: '♠', h: '♥', d: '♦', c: '♣' };
    const ok = Array.isArray(cards) && cards.length === 2 && cards.every((c) => typeof c === 'string' && c.length === 2);
    this.sCards.replaceChildren(...(ok ? cards.map((c) => h('span', { class: `mcard mcard--${c[1]}` },
      c[0] === 'T' ? '10' : c[0], h('i', { 'aria-hidden': 'true' }, SUIT[c[1]] || ''))) : []));
    this.sCards.hidden = !ok;
    this.sCards.setAttribute('aria-label', ok ? `Your cards: ${cards.join(' ')}` : '');
    this.sheetEl.classList.toggle('is-4c', !!fourColor);
  }

  destroy() {
    document.removeEventListener('keydown', this._onKey);
    this._stopTimer();
  }

  // ---------------------------------------------------------------- DOM

  _build() {
    const actBtn = (cls, label, key, onclick) => {
      const lab = h('span', { class: 'act__label' }, label);
      const amt = h('span', { class: 'act__amt' });
      const b = h('button', { type: 'button', class: `act ${cls}`, onclick }, lab, amt,
        key ? h('kbd', { class: 'act__kbd', 'aria-hidden': 'true' }, key) : null);
      b._lab = lab;
      b._amt = amt;
      return b;
    };
    this.btnFold = actBtn('act--fold', 'Fold', 'F', () => this._fold());
    this.btnCall = actBtn('act--call', 'Check', 'C', () => this._checkCall());
    this.btnRaise = actBtn('act--raise', 'Raise', 'R', () => this._raiseButton());
    this.btnBack = actBtn('act--back', 'Back', 'Esc', () => this.closeSizing());
    this.btnConfirm = actBtn('act--confirm', 'Raise to', 'Enter', () => this._confirmSize());
    this.mainEl = h('div', { class: 'actionbar__main' }, this.btnFold, this.btnCall, this.btnRaise, this.btnBack, this.btnConfirm);

    const preBtn = (id) => {
      const lab = h('span', { class: 'pre__label' });
      const b = h('button', {
        type: 'button', class: 'pre', 'aria-pressed': 'false', dataset: { pre: id }, onclick: () => this._togglePre(id),
      }, h('span', { class: 'pre__box', 'aria-hidden': 'true', html: iconSvg('check', { size: 14 }) }), lab);
      b._lab = lab;
      return b;
    };
    this.pre = { checkfold: preBtn('checkfold'), check: preBtn('check'), callany: preBtn('callany') };
    this.preEl = h('div', { class: 'actionbar__pre', role: 'group', 'aria-label': 'Pre-select your next action' },
      this.pre.checkfold, this.pre.check, this.pre.callany);

    this.idleText = h('span', { class: 'actionbar__idletext' });
    const skipLab = h('span', { class: 'actionbar__skiplab' });
    this.idleBtn = h('button', {
      type: 'button', class: 'btn btn--gold actionbar__skip', hidden: true, onclick: () => this._pressIdle(),
    }, skipLab, h('span', { class: 'actionbar__skipico', 'aria-hidden': 'true', html: iconSvg('skip', { size: 20 }) }),
    h('kbd', { class: 'act__kbd', 'aria-hidden': 'true' }, 'S'));
    this.idleBtn._lab = skipLab;
    this.idleEl = h('div', { class: 'actionbar__idle' }, this.idleText, this.idleBtn);
    this.timerFill = h('i');
    this.timerEl = h('div', { class: 'actionbar__timer', 'aria-hidden': 'true' }, this.timerFill);
    this.el = h('div', { class: 'actionbar', dataset: { state: 'idle' }, role: 'region', 'aria-label': 'Your actions' },
      this.timerEl, this.idleEl, this.preEl, this.mainEl);

    // Bet-sizing sheet (placed by the shell over the bottom of the table / the side column).
    this.sInput = h('input', { class: 'betsheet__input', inputmode: 'numeric', autocomplete: 'off', enterkeyhint: 'done', 'aria-label': 'Amount in chips' });
    this.sBB = h('span', { class: 'betsheet__bb' });
    this.sVerb = h('span', { class: 'betsheet__verb' });
    this.sPot = h('span', { class: 'betsheet__pot' });
    this.sPct = h('span', { class: 'betsheet__pct' });
    this.sMin = h('span');
    this.sMax = h('span');
    this.sCards = h('span', { class: 'betsheet__cards', role: 'img', hidden: true });
    this.sChips = h('div', { class: 'betsheet__chips', role: 'group', 'aria-label': 'Quick sizes' });
    this.sRange = h('input', { type: 'range', class: 'betsheet__range', min: '0', max: '1000', step: '1', 'aria-label': 'Bet size' });
    const stepBtn = (dir) => h('button', {
      type: 'button', class: 'icon-btn betsheet__step', 'aria-label': dir > 0 ? 'Increase amount' : 'Decrease amount',
      html: iconSvg(dir > 0 ? 'plus' : 'minus'), onclick: () => this._nudge(dir, true),
    });
    this.sheetEl = h('div', { class: 'betsheet', role: 'group', 'aria-label': 'Choose your bet size', 'aria-hidden': 'true' },
      h('div', { class: 'betsheet__head' },
        h('label', { class: 'betsheet__amount' }, this.sVerb, h('span', { class: 'betsheet__field' }, this.sInput, this.sBB)),
        h('div', { class: 'betsheet__meta' }, this.sCards, this.sPot, this.sPct)),
      this.sChips,
      h('div', { class: 'betsheet__slider' }, stepBtn(-1),
        h('div', { class: 'betsheet__track' }, this.sRange,
          h('div', { class: 'betsheet__ends', 'aria-hidden': 'true' }, h('span', null, 'Min ', this.sMin), h('span', null, 'Max ', this.sMax))),
        stepBtn(1)));

    this.sRange.addEventListener('input', () => {
      const L = this._sz || this._legal;
      if (!L) return;
      const raw = B.amountFromSlider(Number(this.sRange.value) / 1000, L.minRaiseTo, L.maxRaiseTo);
      this._setAmount(B.snapTo(raw, L, B.sizingStep(this._ctx.bb, this._sizeOpts().unit)), 'range');
    });
    this.sInput.addEventListener('input', () => {
      const L = this._legal;
      if (!L) return;
      const v = parseAmount(this.sInput.value);
      if (Number.isFinite(v)) this._setAmount(B.clampTo(v, L), 'input');
    });
    this._enableTrackTouch();
    this.sInput.addEventListener('change', () => { if (this._legal) this.sInput.value = chips(this._amount); });
    // Select the whole amount so typing replaces it. iOS places the caret after the focusing tap and drops a
    // select() made during focus, so select again once the tap is over (change 0018).
    this.sInput.addEventListener('focus', () => {
      this.sInput.select();
      setTimeout(() => {
        if (document.activeElement !== this.sInput) return;
        try { this.sInput.setSelectionRange(0, this.sInput.value.length); } catch { /* not selectable */ }
      }, 0);
    });
    this.sInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); this._confirmSize(true); }
      else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); this.sInput.blur(); this.closeSizing(); }
    });
  }

  /**
   * Change 0018 (iPhone / iPad): Safari's range input only moves when its thumb is grabbed; a tap on the track does
   * nothing, so the slider felt dead unless the 30 px thumb was hit exactly. For touch and pen, the whole track is
   * live: a touch away from the thumb jumps the amount under the finger and drags from there. A touch that starts
   * on the thumb is left to the native control, so the two never fight over one drag. Mouse input is untouched.
   */
  _enableTrackTouch() {
    const r = this.sRange;
    let id = null;
    const setFrom = (x) => {
      const f = B.sliderFractionAt(x, r.getBoundingClientRect(), RANGE_THUMB_PX);
      if (f == null) return;
      const v = String(Math.round(f * 1000));
      if (r.value === v) return;
      r.value = v;
      r.dispatchEvent(new Event('input', { bubbles: true }));
    };
    r.addEventListener('pointerdown', (e) => {
      if (e.pointerType === 'mouse' || r.disabled || this.state !== 'size') return;
      const thumbX = B.sliderThumbX(Number(r.value) / 1000, r.getBoundingClientRect(), RANGE_THUMB_PX);
      if (Math.abs(e.clientX - thumbX) <= RANGE_THUMB_PX / 2 + 4) return; // on the thumb: the native drag
      id = e.pointerId;
      try { r.setPointerCapture(id); } catch { /* synthetic or unsupported */ }
      setFrom(e.clientX);
    });
    r.addEventListener('pointermove', (e) => { if (e.pointerId === id) setFrom(e.clientX); });
    const end = (e) => { if (e.pointerId === id) id = null; };
    r.addEventListener('pointerup', end);
    r.addEventListener('pointercancel', end);
    r.addEventListener('lostpointercapture', end);
  }

  _setState(s) {
    this.state = s;
    this.el.dataset.state = s;
    this.sheetEl.setAttribute('aria-hidden', String(s !== 'size'));
    this.sheetEl.classList.toggle('is-open', s === 'size');
    this.emit('state', s);
  }

  _renderMain() {
    const L = this._legal;
    let visible = 0;

    this.btnFold.hidden = !L.canFold;
    if (L.canFold) visible++;

    const call = this.btnCall;
    call.classList.remove('is-allin');
    if (L.canCheck) {
      call.hidden = false;
      call._lab.textContent = 'Check';
      call._amt.textContent = '';
      call.querySelector('kbd').textContent = 'C';
      visible++;
    } else if (L.canCall) {
      const allIn = B.isAllInCall(L);
      call.hidden = false;
      call._lab.textContent = allIn ? 'Call all-in' : 'Call';
      call._amt.textContent = chips(Math.min(L.callAmount, L.stack));
      call.classList.toggle('is-allin', allIn);
      visible++;
    } else {
      call.hidden = true;
    }

    const raise = this.btnRaise;
    raise.classList.remove('is-allin');
    if (B.canAggress(L)) {
      raise.hidden = false;
      visible++;
      if (B.isAllInOnly(L)) {
        raise._lab.textContent = 'All-in';
        raise._amt.textContent = chips(L.maxRaiseTo);
        raise.classList.add('is-allin');
      } else {
        raise._lab.textContent = B.aggressiveType(L) === 'bet' ? 'Bet' : 'Raise';
        raise._amt.textContent = '';
      }
    } else {
      raise.hidden = true;
    }
    this.mainEl.dataset.count = String(visible);
  }

  _setAmount(v, from) {
    const L = this._legal;
    if (!L) return;
    this._amount = v;
    const bigBlind = this._ctx.bb;
    const S = this._sz || L;
    if (from !== 'range') this.sRange.value = String(Math.round(B.sliderFromAmount(v, S.minRaiseTo, S.maxRaiseTo) * 1000));
    this.sRange.style.setProperty('--fill', `${Number(this.sRange.value) / 10}%`);
    if (from !== 'input') this.sInput.value = chips(v);
    this.sBB.textContent = bbLabel(v, bigBlind);
    const verb = B.confirmVerb(L, v);
    const allIn = v >= L.maxRaiseTo;
    this.sVerb.textContent = allIn ? 'All-in' : verb;
    this.btnConfirm._lab.textContent = verb;
    this.btnConfirm._amt.textContent = chips(v);
    this.btnConfirm.classList.toggle('is-allin', allIn);
    this.sheetEl.classList.toggle('is-allin', allIn);
    const adds = Math.max(0, v - (L.myBet || 0));
    // "Total pot": everything in play, street bets included (QA-07). The felt shows "Pot X · total Y".
    this.sPot.textContent = `Total pot ${chips(this._ctx.pot)}`;
    this.sPct.textContent = L.stack > 0 ? `${pct(Math.min(1, adds / L.stack))} of stack` : '';
    for (const b of this.sChips.children) {
      const s = this._sizes.find((x) => x.id === b.dataset.id);
      b.setAttribute('aria-pressed', String(!!s && s.amount === v && !b.disabled));
    }
    this.sRange.setAttribute('aria-valuetext', `${chips(v)} chips${bigBlind ? ', ' + bbLabel(v, bigBlind) : ''}`);
  }

  _nudge(dir, big) {
    const L = this._sz || this._legal;
    if (!L || this.state !== 'size') return;
    const unit = this._sizeOpts().unit;
    const delta = big ? B.bigStep(this._ctx.bb, unit) : B.sizingStep(this._ctx.bb, unit);
    this._setAmount(B.stepAmount(this._amount, dir * delta, L));
  }

  _canClick() {
    return !!this._resolve && !this._busy && performance.now() - this._shownAt > GUARD_MS;
  }

  async _fold() {
    if (!this._canClick() || !this._legal.canFold) return;
    if (this._legal.canCheck && this.opts.confirmFold) {
      this._busy = true;
      let ok = false;
      try {
        ok = await this._confirm({
          title: 'Check is free',
          message: 'Nobody has bet, so you can check for free. Fold anyway?',
          okText: 'Fold anyway', cancelText: 'Keep playing', danger: true,
        });
      } finally {
        this._busy = false;
      }
      if (!ok || !this._resolve) return;
    }
    this._finish({ type: 'fold' });
  }

  _checkCall() {
    if (!this._canClick()) return;
    const L = this._legal;
    if (L.canCheck) this._finish({ type: 'check' });
    else if (L.canCall) this._finish({ type: 'call' });
  }

  _raiseButton() {
    if (!this._canClick()) return;
    const L = this._legal;
    if (!B.canAggress(L)) return;
    if (B.isAllInOnly(L)) this._finish({ type: 'allin' });
    else this.openSizing();
  }

  _confirmSize(fromKeyboard) {
    if (!this._canClick() || this.state !== 'size') return;
    const L = this._legal;
    let v = this._amount;
    if (fromKeyboard && document.activeElement === this.sInput) {
      const typed = parseAmount(this.sInput.value);
      if (Number.isFinite(typed)) v = B.clampTo(typed, L);
    }
    const action = B.buildAggressiveAction(L, v);
    if (action) this._finish(action);
  }

  /** Resolve the pending prompt. silent: keep the current state (a new prompt replaces this one). */
  _finish(action, silent = false) {
    const resolve = this._resolve;
    this._resolve = null;
    this._stopTimer();
    if (!silent) {
      if (document.activeElement && this.el.parentElement?.contains(document.activeElement)) document.activeElement.blur?.();
      this._setIdleContent('');
      this._setState('idle');
    }
    this._legal = null;
    this._sz = null;
    if (action) this.emit('action', action);
    resolve?.(action);
  }

  // ---------------------------------------------------------------- pre-actions

  _preKey(p) { return p.type === 'call' || p.type === 'check' ? 'check' : p.type; }

  _togglePre(id) {
    const toCall = this._preInfo.toCall || 0;
    const want = id === 'check' ? (toCall > 0 ? { type: 'call', amount: toCall } : { type: 'check' }) : { type: id };
    this._pre = this._pre && this._preKey(this._pre) === id ? null : want;
    this._syncPre();
    this.emit('preaction', this.getPreAction());
  }

  _syncPre() {
    for (const [id, b] of Object.entries(this.pre)) {
      const on = !!this._pre && this._preKey(this._pre) === id;
      b.setAttribute('aria-pressed', String(on));
      b.classList.toggle('is-on', on);
    }
  }

  // ---------------------------------------------------------------- timer

  _startTimer(deadline, totalMs) {
    this._stopTimer();
    if (!Number.isFinite(deadline)) return;
    const remaining = Math.max(0, deadline - Date.now());
    const total = Math.max(remaining, totalMs || remaining) || 1;
    const f = this.timerFill;
    this.timerEl.classList.add('is-on');
    f.style.transition = 'none';
    f.style.transform = `scaleX(${remaining / total})`;
    f.getBoundingClientRect();
    f.style.transition = `transform ${remaining}ms linear`;
    f.style.transform = 'scaleX(0)';
    this._lowT = setTimeout(() => this.timerEl.classList.add('is-low'), Math.max(0, remaining - 5000));
  }

  _stopTimer() {
    clearTimeout(this._lowT);
    this.timerEl.classList.remove('is-on', 'is-low');
    this.timerFill.style.transition = 'none';
    this.timerFill.style.transform = 'scaleX(1)';
  }

  // ---------------------------------------------------------------- keyboard

  _onKey(e) {
    if (!this.opts.keyboard || this._isBlocked()) return;
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (!this._resolve) {
      // idle: S presses the "Skip" button when it is offered
      const tag = e.target && e.target.tagName;
      if (this.state === 'idle' && this._idleAction && (e.key === 's' || e.key === 'S') && tag !== 'INPUT' && tag !== 'TEXTAREA') {
        e.preventDefault();
        this._pressIdle();
      }
      return;
    }
    const t = e.target;
    const typing = t && ((t.tagName === 'INPUT' && t.type !== 'range' && t.type !== 'checkbox') || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable);
    const key = e.key;
    const lower = key.length === 1 ? key.toLowerCase() : key;

    if (this.state === 'size') {
      if (key === 'Escape') { e.preventDefault(); this.closeSizing(); return; }
      if (key === 'Enter') { e.preventDefault(); this._confirmSize(true); return; }
      if (typing && t !== this.sInput) return;
      const dirs = { ArrowUp: 1, ArrowRight: 1, ArrowDown: -1, ArrowLeft: -1 };
      if (key in dirs) {
        if (t === this.sInput && (key === 'ArrowLeft' || key === 'ArrowRight')) return; // caret movement
        e.preventDefault();
        this._nudge(dirs[key], e.shiftKey);
        return;
      }
      if (key === 'PageUp' || key === 'PageDown') {
        e.preventDefault();
        const L = this._sz || this._legal;
        this._setAmount(B.stepAmount(this._amount, (key === 'PageUp' ? 1 : -1) * 5 * this._ctx.bb, L));
        return;
      }
      if (typing) return;
      if (/^[1-9]$/.test(key)) {
        const s = this._sizes[Number(key) - 1];
        if (s && !(s.capped && s.id !== 'allin')) { e.preventDefault(); this._setAmount(s.amount); }
        return;
      }
      if (lower === 'a') { e.preventDefault(); this._setAmount(this._legal.maxRaiseTo); }
      return;
    }

    if (this.state !== 'act' || typing) return;
    const L = this._legal;
    if (lower === 'f') { e.preventDefault(); this._fold(); }
    else if (lower === 'c' || lower === 'k') { e.preventDefault(); this._checkCall(); }
    else if (lower === 'r' || lower === 'b') {
      e.preventDefault();
      if (B.canAggress(L) && this._canClick()) this.openSizing(B.isAllInOnly(L) ? L.maxRaiseTo : undefined);
    } else if (lower === 'a') {
      e.preventDefault();
      // All-in by keyboard always needs a confirming Enter: it opens the sheet at the maximum.
      if (B.canAggress(L) && this._canClick()) this.openSizing(L.maxRaiseTo);
    }
  }
}
