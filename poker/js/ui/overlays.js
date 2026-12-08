// Toasts, level-up toast, stage banners (bubble / ITM / final table), break overlay, results screen,
// confirm / alert / notice dialogs and the busy spinner.
import { h, trapFocus, focusables, wait, setChildren } from './dom.js';
import { iconSvg } from './icons.js';
import { chips, krw, ordinal, duration, blinds, ante, mmss, plural, compact } from './format.js';

const BANNERS = {
  bubble: { title: 'Bubble', subtitle: 'Next elimination — everyone else is in the money', cls: 'banner--bubble' },
  itm: { title: 'In the money', subtitle: 'Every player left is guaranteed a payout', cls: 'banner--itm' },
  finalTable: { title: 'Final table', subtitle: '', cls: 'banner--ft' },
  headsUp: { title: 'Heads-up', subtitle: 'One opponent left', cls: 'banner--ft' },
  winner: { title: 'Champion!', subtitle: 'You won the tournament', cls: 'banner--ft' },
  custom: { title: '', subtitle: '', cls: '' },
};

export class Overlays {
  /**
   * @param {{ modalLayer: HTMLElement, toastRegion: HTMLElement, stageOverlay: HTMLElement, srRegion: HTMLElement, busyEl: HTMLElement }} els
   */
  constructor({ modalLayer, toastRegion, stageOverlay, srRegion, busyEl }) {
    this.layer = modalLayer;
    this.toasts = toastRegion;
    this.stage = stageOverlay;
    this.sr = srRegion;
    this.busyEl = busyEl;
    this._break = null;
    this._modals = [];
    this._onKey = (e) => {
      const top = this._modals[this._modals.length - 1];
      if (e.key === 'Escape' && top?.dismissible) { e.preventDefault(); e.stopPropagation(); top.close(top.dismissValue); }
    };
    document.addEventListener('keydown', this._onKey, true);
  }

  /** True while any modal (confirm, break, results...) is open. */
  get modalOpen() { return this._modals.length > 0; }

  /** Polite screen-reader announcement (not shown visually). */
  announce(text) {
    if (!this.sr) return;
    this.sr.textContent = '';
    setTimeout(() => { this.sr.textContent = text; }, 30);
  }

  // ---------------------------------------------------------------- toasts

  /** Small transient message. kind: 'info' | 'success' | 'warn' | 'error'. Returns the element. */
  toast(text, { kind = 'info', ms = 2600, icon } = {}) {
    const el = h('div', { class: `toast toast--${kind}`, role: kind === 'error' ? 'alert' : 'status' },
      icon ? h('span', { class: 'toast__icon', html: iconSvg(icon, { size: 18 }) }) : null,
      h('span', { class: 'toast__text' }, text));
    return this._pushToast(el, ms);
  }

  /** Prominent "Level up" toast. level = { index, sb, bb, ante }, next = next Level (optional). */
  levelUp(level, { next, ms = 3400 } = {}) {
    const el = h('div', { class: 'toast toast--level', role: 'status' },
      h('span', { class: 'toast__badge' }, 'Level ', h('b', null, String(level.index ?? ''))),
      h('span', { class: 'toast__main' },
        h('span', { class: 'toast__row' },
          h('b', { class: 'toast__blinds' }, blinds(level)),
          level.ante ? h('span', { class: 'toast__ante' }, ` · ante ${ante(level)}`) : null),
        next && !next.isBreak ? h('span', { class: 'toast__next' }, `Next ${blinds(next, { short: true })}`) : null));
    return this._pushToast(el, ms);
  }

  _pushToast(el, ms) {
    this.toasts.append(el);
    while (this.toasts.children.length > 3) this.toasts.firstElementChild.remove();
    requestAnimationFrame(() => el.classList.add('is-in'));
    const remove = () => {
      el.classList.remove('is-in');
      el.classList.add('is-out');
      setTimeout(() => el.remove(), 260);
    };
    if (ms > 0) setTimeout(remove, ms);
    el.addEventListener('click', remove);
    return el;
  }

  // ---------------------------------------------------------------- banners

  /**
   * Big centred banner over the table. kind: 'bubble' | 'itm' | 'finalTable' | 'headsUp' | 'winner' | 'custom'.
   * Resolves when it has finished (so the controller can await it for pacing). Non-blocking for input.
   */
  async banner(kind, { title, subtitle, ms = 2600 } = {}) {
    const def = BANNERS[kind] || BANNERS.custom;
    const el = h('div', { class: `banner ${def.cls}`, role: 'status' },
      h('span', { class: 'banner__rule', 'aria-hidden': 'true' }),
      h('span', { class: 'banner__title' }, title ?? def.title),
      (subtitle ?? def.subtitle) ? h('span', { class: 'banner__sub' }, subtitle ?? def.subtitle) : null,
      h('span', { class: 'banner__rule', 'aria-hidden': 'true' }));
    this.stage.append(el);
    this.announce(`${title ?? def.title}. ${subtitle ?? def.subtitle}`);
    await wait(20);
    el.classList.add('is-in');
    await wait(ms);
    el.classList.remove('is-in');
    el.classList.add('is-out');
    await wait(400);
    el.remove();
  }

  // ---------------------------------------------------------------- modal plumbing

  _modal({ cls = '', content, dismissible = true, dismissValue, label, role = 'dialog' }) {
    let resolve;
    const done = new Promise((r) => { resolve = r; });
    const card = h('div', { class: 'modal__card', role, 'aria-modal': 'true', 'aria-label': label || null, tabindex: '-1' }, content);
    const el = h('div', { class: `modal ${cls}` }, h('div', { class: 'modal__backdrop', 'aria-hidden': 'true' }), card);
    const opener = document.activeElement;
    const untrap = trapFocus(card);
    const entry = {
      el, dismissible, dismissValue, closed: false,
      close: (value) => {
        if (entry.closed) return;
        entry.closed = true;
        untrap();
        this._modals = this._modals.filter((m) => m !== entry);
        el.classList.remove('is-open');
        setTimeout(() => el.remove(), 220);
        if (opener && document.contains(opener) && !this._modals.length) opener.focus?.({ preventScroll: true });
        resolve(value);
      },
    };
    if (dismissible) el.firstChild.addEventListener('click', () => entry.close(dismissValue));
    this._modals.push(entry);
    this.layer.append(el);
    requestAnimationFrame(() => {
      el.classList.add('is-open');
      const target = card.querySelector('[data-autofocus]') || focusables(card)[0] || card;
      target.focus({ preventScroll: true });
    });
    entry.done = done;
    return entry;
  }

  /** Confirm dialog. Resolves true (OK) or false (Cancel / Esc / backdrop). */
  confirm({ title = 'Are you sure?', message = '', okText = 'OK', cancelText = 'Cancel', danger = false } = {}) {
    let m;
    const ok = h('button', { type: 'button', class: `btn ${danger ? 'btn--danger' : 'btn--gold'}`, onclick: () => m.close(true) }, okText);
    const cancel = h('button', { type: 'button', class: 'btn btn--ghost', 'data-autofocus': '', onclick: () => m.close(false) }, cancelText);
    m = this._modal({
      cls: 'modal--dialog', role: 'alertdialog', label: title, dismissValue: false,
      content: [h('h2', { class: 'modal__title' }, title), message ? h('p', { class: 'modal__msg' }, message) : null,
        h('div', { class: 'modal__actions' }, cancel, ok)],
    });
    return m.done;
  }

  /** Simple message with one button. */
  alert({ title = '', message = '', okText = 'OK' } = {}) {
    let m;
    m = this._modal({
      cls: 'modal--dialog', label: title, dismissValue: undefined,
      content: [title ? h('h2', { class: 'modal__title' }, title) : null, h('p', { class: 'modal__msg' }, message),
        h('div', { class: 'modal__actions' }, h('button', { type: 'button', class: 'btn btn--gold', onclick: () => m.close() }, okText))],
    });
    return m.done;
  }

  /**
   * Generic notice with custom actions: actions = [{ label, value, kind: 'gold'|'ghost'|'felt'|'danger' }].
   * Resolves with the chosen action's value (or undefined when dismissed).
   */
  notice({ title, message, icon, actions = [{ label: 'OK', value: 'ok', kind: 'gold' }], dismissible = true } = {}) {
    let m;
    const btns = actions.map((a) => h('button', { type: 'button', class: `btn btn--${a.kind || 'ghost'}`, onclick: () => m.close(a.value) }, a.label));
    m = this._modal({
      cls: 'modal--dialog modal--notice', label: title, dismissible,
      content: [icon ? h('div', { class: 'modal__icon', html: iconSvg(icon, { size: 30 }) }) : null,
        h('h2', { class: 'modal__title' }, title), message ? h('p', { class: 'modal__msg' }, message) : null,
        h('div', { class: 'modal__actions' }, ...btns)],
    });
    return m.done;
  }

  // ---------------------------------------------------------------- break

  /**
   * Break overlay. { minutes, colorUp? (chip value removed, e.g. 100), nextLevel?, endsAt? (ms epoch, real clock),
   *                  autoContinue? (resolve automatically when endsAt passes) }
   * Without endsAt it shows the nominal break length and a Continue button (practice paces skip the wait).
   * Resolves when the player continues (or the break ends with autoContinue). hideBreak() also resolves it.
   */
  showBreak({ minutes = 15, colorUp, nextLevel, endsAt, autoContinue = false } = {}) {
    this.hideBreak();
    const clock = h('div', { class: 'break__clock', 'aria-live': 'off' }, mmss(Number.isFinite(endsAt) ? endsAt - Date.now() : minutes * 60000));
    const status = h('p', { class: 'break__status' }, Number.isFinite(endsAt) ? 'Break in progress' : 'Practice pace: continue whenever you are ready');
    let m;
    const cont = h('button', { type: 'button', class: 'btn btn--gold btn--lg', 'data-autofocus': '', onclick: () => m.close('continue') }, 'Continue');
    m = this._modal({
      cls: 'modal--break', label: 'Break', dismissible: false,
      content: [
        h('div', { class: 'break__icon', html: iconSvg('coffee', { size: 34 }) }),
        h('p', { class: 'eyebrow' }, 'Tournament break'),
        h('h2', { class: 'modal__title' }, `${minutes}-minute break`),
        clock,
        status,
        colorUp ? h('p', { class: 'break__note' }, `Colour-up: T${chips(colorUp)} chips are raced off and removed.`) : null,
        nextLevel && !nextLevel.isBreak ? h('p', { class: 'break__next' }, 'Next: ', h('b', null, `Level ${nextLevel.index} · ${blinds(nextLevel)}${nextLevel.ante ? ' (' + ante(nextLevel) + ')' : ''}`)) : null,
        h('div', { class: 'modal__actions' }, cont),
      ],
    });
    let timer = null;
    if (Number.isFinite(endsAt)) {
      timer = setInterval(() => {
        const left = endsAt - Date.now();
        clock.textContent = mmss(left);
        if (left <= 0) {
          clearInterval(timer);
          status.textContent = 'Break is over — shuffle up and deal';
          clock.classList.add('is-done');
          if (autoContinue) m.close('auto');
        }
      }, 250);
    }
    this._break = m;
    return m.done.then(() => { clearInterval(timer); if (this._break === m) this._break = null; });
  }

  hideBreak() {
    this._break?.close('hidden');
    this._break = null;
  }

  // ---------------------------------------------------------------- results

  /**
   * Results screen. r = { place, entries, payoutKRW, handsPlayed, biggestPot, durationMs?, presetName?, bestHand?,
   *                       placesFromMoney?, labels?: { again?, lobby? } (button texts, multiplayer) }
   * Resolves 'again' | 'lobby' | 'history'.
   */
  showResults(r = {}) {
    this.clearToasts(); // QA-10: the last busts / seat-fill toasts must not sit on top of the results card
    const cashed = r.payoutKRW > 0;
    const won = r.place === 1;
    const stats = [
      ['Hands played', chips(r.handsPlayed)],
      ['Biggest pot', Number.isFinite(r.biggestPot) ? chips(r.biggestPot) : '–'],
      r.durationMs != null ? ['Time played', duration(r.durationMs)] : null,
      r.bestHand ? ['Best hand', r.bestHand] : null,
      Number.isFinite(r.peakStack) ? ['Peak stack', compact(r.peakStack)] : null,
    ].filter(Boolean);
    let m;
    const btn = (label, value, kind) => h('button', { type: 'button', class: `btn btn--${kind}${kind === 'gold' ? ' btn--lg' : ''}`, 'data-autofocus': kind === 'gold' ? '' : null, onclick: () => m.close(value) }, label);
    m = this._modal({
      cls: `modal--results${cashed ? ' is-cashed' : ''}${won ? ' is-winner' : ''}`, label: 'Tournament results', dismissible: false,
      content: [
        h('div', { class: 'results__medal', html: iconSvg('trophy', { size: 40 }) }),
        h('p', { class: 'eyebrow' }, r.presetName || 'Tournament complete'),
        h('p', { class: 'results__lead' }, won ? 'You won the tournament!' : 'You finished'),
        h('div', { class: 'results__place' }, ordinal(r.place), h('span', { class: 'results__of' }, ` of ${chips(r.entries)}`)),
        h('div', { class: `results__payout${cashed ? '' : ' is-none'}` },
          cashed ? [h('span', { class: 'results__payk' }, 'Payout'), h('b', null, krw(r.payoutKRW))]
            : [h('b', null, 'No cash this time'),
              Number.isFinite(r.placesFromMoney) && r.placesFromMoney > 0 ? h('span', { class: 'results__payk' }, `${plural(r.placesFromMoney, 'place')} from the money`) : null]),
        h('dl', { class: 'results__stats' }, stats.map(([k, v]) => h('div', { class: 'results__stat' }, h('dt', null, k), h('dd', null, v)))),
        h('div', { class: 'modal__actions modal__actions--stack' },
          // r.labels (multiplayer): { again: 'Back to the room', lobby: 'Leave room' }
          btn(r.labels?.again || 'Play again', 'again', 'gold'), btn(r.labels?.lobby || 'Back to lobby', 'lobby', 'ghost'), btn('Review hand history', 'history', 'link')),
      ],
    });
    return m.done;
  }

  // ---------------------------------------------------------------- busy

  /** Full-screen spinner with a message; busy(null) hides it. */
  busy(text) {
    if (!this.busyEl) return;
    if (text) {
      setChildren(this.busyEl, h('span', { class: 'spinner', 'aria-hidden': 'true' }), h('span', { class: 'busy__text' }, text));
      this.busyEl.hidden = false;
      this.busyEl.setAttribute('aria-busy', 'true');
      requestAnimationFrame(() => this.busyEl.classList.add('is-on'));
    } else {
      this.busyEl.classList.remove('is-on');
      this.busyEl.removeAttribute('aria-busy');
      this.busyEl.hidden = true;
    }
  }

  /** Remove every toast at once (a new game should not show the last game's busts). */
  clearToasts() {
    this.toasts.replaceChildren();
  }

  /** Close every modal (e.g. when leaving the game). */
  closeAll() {
    for (const m of [...this._modals]) m.close(m.dismissValue);
    this._break = null;
  }

  destroy() {
    document.removeEventListener('keydown', this._onKey, true);
    this.closeAll();
  }
}
