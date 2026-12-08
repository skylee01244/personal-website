// Minimal event emitter for js/net (no DOM, so the sessions run in Node tests).
// on() returns an unsubscribe function; a throwing listener is logged and never breaks the emitter.
export class Emitter {
  constructor() { this._h = new Map(); }

  on(type, cb) {
    if (!this._h.has(type)) this._h.set(type, new Set());
    this._h.get(type).add(cb);
    return () => this.off(type, cb);
  }

  off(type, cb) { this._h.get(type)?.delete(cb); }

  emit(type, ...args) {
    for (const cb of [...(this._h.get(type) || [])]) {
      try { cb(...args); } catch (err) { console.error('[net] listener failed', type, err); }
    }
  }

  removeAll() { this._h.clear(); }
}

/** Promise-based sleep that can be cancelled (resolves early) by the owner. */
export function delay(ms) {
  let id = null;
  let done;
  const promise = new Promise((resolve) => { done = resolve; id = setTimeout(resolve, Math.max(0, ms)); });
  return { promise, cancel: () => { clearTimeout(id); done(); } };
}
