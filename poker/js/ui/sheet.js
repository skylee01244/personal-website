// Slide-in panels ("sheets"): bottom sheet on phones, right-hand drawer in landscape and on desktop.
// One panel is open at a time. Esc / backdrop / close button / swipe-down close it. Focus is trapped
// inside the open panel and restored to the opener on close.
import { h, Emitter, trapFocus, focusables } from './dom.js';
import { iconSvg } from './icons.js';

export class Sheet {
  constructor({ id, title, cls = '', manager }) {
    this.id = id;
    this.manager = manager;
    this.titleEl = h('h2', { class: 'sheet__title', id: `${id}-title` }, title);
    this.extra = h('div', { class: 'sheet__extra' });
    this.closeBtn = h('button', { type: 'button', class: 'icon-btn sheet__close', 'aria-label': 'Close', html: iconSvg('close'), onclick: () => this.close() });
    this.head = h('header', { class: 'sheet__head' }, this.titleEl, this.extra, this.closeBtn);
    this.body = h('div', { class: 'sheet__body' });
    this.el = h('div', {
      class: `sheet ${cls}`, id, role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': `${id}-title`,
      'aria-hidden': 'true', tabindex: '-1',
    }, h('div', { class: 'sheet__grip', 'aria-hidden': 'true' }), this.head, this.body);
    this._enableSwipe();
  }

  setTitle(t) { this.titleEl.textContent = t; }
  open() { this.manager.open(this.id); }
  close() { if (this.manager.current === this) this.manager.close(); }
  get isOpen() { return this.manager.current === this; }

  // Swipe the header/grip down to dismiss (bottom-sheet layout only).
  _enableSwipe() {
    let startY = null;
    let dy = 0;
    const isBottomSheet = () => getComputedStyle(this.el).getPropertyValue('--sheet-mode').trim() === 'bottom';
    const down = (e) => {
      if (!isBottomSheet() || e.target.closest('button')) return;
      startY = e.clientY;
      dy = 0;
      this.el.classList.add('is-dragging');
      this.head.setPointerCapture?.(e.pointerId);
    };
    const move = (e) => {
      if (startY == null) return;
      dy = Math.max(0, e.clientY - startY);
      this.el.style.transform = `translateY(${dy}px)`;
    };
    const up = () => {
      if (startY == null) return;
      startY = null;
      this.el.classList.remove('is-dragging');
      this.el.style.transform = '';
      if (dy > 70) this.close();
    };
    for (const t of [this.head, this.el.querySelector('.sheet__grip')]) {
      t.addEventListener('pointerdown', down);
      t.addEventListener('pointermove', move);
      t.addEventListener('pointerup', up);
      t.addEventListener('pointercancel', up);
    }
  }
}

export class Panels extends Emitter {
  constructor(layer) {
    super();
    this.layer = layer;
    this.sheets = new Map();
    this.current = null;
    this._opener = null;
    this._untrap = null;
    this.backdrop = h('div', { class: 'backdrop', 'aria-hidden': 'true', onclick: () => this.close() });
    layer.append(this.backdrop);
    this._onKey = (e) => {
      if (e.key === 'Escape' && this.current && !document.querySelector('.modal.is-open')) {
        e.preventDefault();
        this.close();
      }
    };
    document.addEventListener('keydown', this._onKey);
  }

  create(id, title, opts = {}) {
    const sheet = new Sheet({ id, title, manager: this, ...opts });
    this.sheets.set(id, sheet);
    this.layer.append(sheet.el);
    return sheet;
  }

  get(id) { return this.sheets.get(id); }

  open(id) {
    const sheet = this.sheets.get(id);
    if (!sheet) return;
    if (this.current === sheet) return;
    if (this.current) this._hide(this.current, false);
    else this._opener = document.activeElement;
    this.current = sheet;
    sheet.el.classList.add('is-open');
    sheet.el.setAttribute('aria-hidden', 'false');
    this.layer.classList.add('has-open');
    this._untrap = trapFocus(sheet.el);
    // Focus the first control after the slide starts (not the close button on touch, to avoid a focus ring flash).
    requestAnimationFrame(() => {
      const first = focusables(sheet.body)[0];
      (first && !matchMedia('(pointer: coarse)').matches ? first : sheet.el).focus({ preventScroll: true });
    });
    this.emit('open', id);
  }

  _hide(sheet) {
    sheet.el.classList.remove('is-open');
    sheet.el.setAttribute('aria-hidden', 'true');
    this._untrap?.();
    this._untrap = null;
  }

  close() {
    const sheet = this.current;
    if (!sheet) return;
    this._hide(sheet);
    this.current = null;
    this.layer.classList.remove('has-open');
    const opener = this._opener;
    this._opener = null;
    if (opener && document.contains(opener)) opener.focus({ preventScroll: true });
    this.emit('close', sheet.id);
  }

  toggle(id) {
    if (this.current?.id === id) this.close();
    else this.open(id);
  }

  destroy() {
    document.removeEventListener('keydown', this._onKey);
  }
}
