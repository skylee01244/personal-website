// Tiny DOM helpers shared by the UI modules. No framework.

/**
 * Create an element. props: class, dataset, style (object), html (trusted constant markup only),
 * on<Event> handlers, boolean attributes (true -> present, false/null -> absent), anything else -> attribute.
 * Children: nodes, strings (inserted as text, never as HTML), arrays, null/false (skipped).
 */
export function h(tag, props, ...children) {
  const el = document.createElement(tag);
  if (props) {
    for (const [k, v] of Object.entries(props)) {
      if (v == null || v === false) continue;
      if (k === 'class') el.className = v;
      else if (k === 'dataset') Object.assign(el.dataset, v);
      else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
      else if (k === 'html') el.innerHTML = v;
      else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v);
      else if (v === true) el.setAttribute(k, '');
      else el.setAttribute(k, String(v));
    }
  }
  appendChildren(el, children);
  return el;
}

export function appendChildren(el, children) {
  for (const c of children.flat(Infinity)) {
    if (c == null || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return el;
}

/** Replace all children of el. */
export function setChildren(el, ...children) {
  el.replaceChildren();
  return appendChildren(el, children);
}

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

/** Escape text for the rare template-string markup. Prefer h() with text children. */
export function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

/** Minimal event emitter. on() returns an unsubscribe function. */
export class Emitter {
  constructor() { this._handlers = new Map(); }
  on(type, cb) {
    if (!this._handlers.has(type)) this._handlers.set(type, new Set());
    this._handlers.get(type).add(cb);
    return () => this.off(type, cb);
  }
  off(type, cb) { this._handlers.get(type)?.delete(cb); }
  emit(type, ...args) {
    for (const cb of [...(this._handlers.get(type) || [])]) {
      try { cb(...args); } catch (err) { console.error(err); }
    }
  }
}

let uid = 0;
/** Unique id for aria wiring. */
export function nextId(prefix = 'ui') {
  uid += 1;
  return `${prefix}-${uid}`;
}

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/** Focusable descendants that are actually visible. */
export function focusables(root) {
  return $$(FOCUSABLE, root).filter((el) => el.offsetParent !== null || el === document.activeElement);
}

/** Keep Tab focus inside `root` while it is open. Returns a disposer. */
export function trapFocus(root) {
  const onKey = (e) => {
    if (e.key !== 'Tab') return;
    const list = focusables(root);
    if (!list.length) { e.preventDefault(); return; }
    const first = list[0];
    const last = list[list.length - 1];
    if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
  };
  root.addEventListener('keydown', onKey);
  return () => root.removeEventListener('keydown', onKey);
}

/** Read a JSON value from localStorage, tolerating privacy modes and corrupt data. */
export function loadJSON(key, fallback = null, storage = safeStorage()) {
  try {
    const raw = storage?.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

export function saveJSON(key, value, storage = safeStorage()) {
  try { storage?.setItem(key, JSON.stringify(value)); return true; } catch { return false; }
}

export function safeStorage() {
  try {
    const s = globalThis.localStorage;
    const probe = '__poker_probe__';
    s.setItem(probe, '1');
    s.removeItem(probe);
    return s;
  } catch {
    return null;
  }
}

/** True on touch-first devices (used for hints like keyboard shortcuts). */
export function isCoarsePointer() {
  return typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches;
}

export function prefersReducedMotion() {
  return typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/** Resolve after the next animation frame (or two), useful before triggering CSS transitions. */
export function nextFrame() {
  return new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
}

export function wait(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

/** Copy text to the clipboard with a legacy fallback. Resolves true on success. */
export async function copyText(text) {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch { /* fall through */ }
  try {
    // iOS (change 0018), as clipboard.js does it: select() alone does not select a textarea there, so
    // setSelectionRange too; read-only so no keyboard flashes up, 16 px so the page never zooms
    const ta = h('textarea', { style: { position: 'fixed', opacity: '0', top: '0', left: '0', fontSize: '16px' }, readonly: true });
    ta.value = text;
    document.body.append(ta);
    ta.select();
    ta.setSelectionRange(0, ta.value.length);
    const ok = document.execCommand('copy');
    ta.remove();
    return ok;
  } catch {
    return false;
  }
}
