// Tween / timeline system for the table renderer.
//
// - Time based: progress = (now - start) / duration, so dropped frames never slow a hand down.
// - One global speed multiplier (0.25..4). Speed 0 / 'instant' skips every animation: the update
//   callback is called once with progress 1 and the promise resolves in the same microtask turn.
// - Promises ALWAYS resolve:
//     * when document.hidden, new tweens complete immediately,
//     * the renderer calls finishAll() on visibilitychange -> hidden and on syncState(),
//     * every tween also has a setTimeout safety net (duration + 500 ms) in case
//       requestAnimationFrame stops firing for any other reason.
// - No per-frame allocations: the active list is compacted in place.

export const Ease = {
  linear: (t) => t,
  inQuad: (t) => t * t,
  outQuad: (t) => t * (2 - t),
  inOutQuad: (t) => (t < 0.5 ? 2 * t * t : -1 + (4 - 2 * t) * t),
  inCubic: (t) => t * t * t,
  outCubic: (t) => { const u = t - 1; return u * u * u + 1; },
  inOutCubic: (t) => (t < 0.5 ? 4 * t * t * t : (t - 1) * (2 * t - 2) * (2 * t - 2) + 1),
  outQuart: (t) => { const u = t - 1; return 1 - u * u * u * u; },
  inOutSine: (t) => 0.5 - 0.5 * Math.cos(Math.PI * t),
  outSine: (t) => Math.sin((Math.PI / 2) * t),
  outBack: (t) => { const s = 1.70158; const u = t - 1; return u * u * ((s + 1) * u + s) + 1; },
  inBack: (t) => { const s = 1.70158; return t * t * ((s + 1) * t - s); },
  outElastic: (t) => (t <= 0 ? 0 : t >= 1 ? 1 : Math.pow(2, -10 * t) * Math.sin((t * 10 - 0.75) * ((2 * Math.PI) / 3)) + 1),
};

export const lerp = (a, b, t) => a + (b - a) * t;
export const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
/** 0..1 -> 0..1..0 bump (sin half wave). */
export const bump = (t) => Math.sin(Math.PI * clamp(t, 0, 1));
/** Remap t from [a,b] to [0,1], clamped. Handy for sub-phases inside one tween. */
export const seg = (t, a, b) => clamp((t - a) / (b - a), 0, 1);

function isHidden() {
  return typeof document !== 'undefined' && !!document.hidden;
}

const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());

export class Animator {
  /** @param {() => void} [onWake] called whenever a tween starts, so the owner can (re)start its RAF loop. */
  constructor(onWake) {
    this.speed = 1;
    this.instant = false;
    this._tweens = [];
    this._onWake = onWake || null;
  }

  /** mult in 0.25..4. 0, 'instant', NaN or negative -> instant mode (all animation skipped). */
  setSpeed(mult) {
    const n = mult === 'instant' ? 0 : Number(mult);
    if (!Number.isFinite(n) || n <= 0) { this.instant = true; return; }
    this.instant = false;
    this.speed = clamp(n, 0.25, 4);
  }

  /** True when animations must be skipped right now. */
  get skipping() { return this.instant || isHidden(); }
  get busy() { return this._tweens.length > 0; }
  /** True while a tween that actually changes something runs (plain waits do not count; QA-16). */
  get moving() {
    for (const tw of this._tweens) if (tw.update && !tw.done) return true;
    return false;
  }

  /**
   * Run update(easedProgress, rawProgress) for `dur` ms (at 1x speed), after `delay` ms.
   * Resolves when finished. update(1, 1) is always the last call.
   */
  tween(dur, update, ease = Ease.inOutQuad, delay = 0) {
    return new Promise((resolve) => {
      if (this.skipping || dur + delay <= 0) {
        safeUpdate(update, 1, 1);
        resolve();
        return;
      }
      const d = Math.max(1, dur / this.speed);
      const dl = Math.max(0, delay / this.speed);
      const tw = { start: now() + dl, dur: d, update, ease, resolve, done: false, timer: 0 };
      tw.timer = setTimeout(() => this._finish(tw), d + dl + 500);
      this._tweens.push(tw);
      if (this._onWake) this._onWake();
    });
  }

  /** Plain delay that respects speed / instant / hidden. */
  wait(ms) { return this.tween(ms, null, Ease.linear); }

  /** Advance all tweens to time t (performance.now() clock). Called from the RAF loop. */
  step(t) {
    const list = this._tweens;
    let anyDone = false;
    for (let i = 0; i < list.length; i++) {
      const tw = list[i];
      if (tw.done) { anyDone = true; continue; }
      if (t < tw.start) continue;
      const p = (t - tw.start) / tw.dur;
      if (p >= 1) { this._finish(tw); anyDone = true; }
      else if (tw.update) safeUpdate(tw.update, tw.ease(p), p);
    }
    if (anyDone) {
      let w = 0;
      for (let r = 0; r < list.length; r++) if (!list[r].done) list[w++] = list[r];
      list.length = w;
    }
  }

  _finish(tw) {
    if (tw.done) return;
    tw.done = true;
    clearTimeout(tw.timer);
    safeUpdate(tw.update, 1, 1);
    tw.resolve();
  }

  /** Jump every running tween to its end state and resolve it. */
  finishAll() {
    const list = this._tweens.slice();
    this._tweens.length = 0;
    for (const tw of list) this._finish(tw);
  }
}

function safeUpdate(fn, e, p) {
  if (!fn) return;
  try { fn(e, p); } catch (err) { console.error('[render] tween update failed', err); }
}
