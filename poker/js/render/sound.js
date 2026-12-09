// Tiny WebAudio-synthesised table sounds. No audio files.
// - chip(n): short bright clacks (band-passed noise + a high click), n clacks staggered
// - card(): a soft "fwip" (high-passed noise sweep)
// - knock(): two low thumps (check)
// - shuffle(): a riffle of short card ticks
// - flip(): short snap; win(): two-note chime; allin(): low whoosh + chip cascade
// The AudioContext is created/resumed on the first user gesture, as browsers require. When disabled, every method is
// a no-op. iOS / iPadOS Safari (change 0018) only lets a gesture that ENDS (touchend / pointerup / click) or a key
// start audio, never touchstart / pointerdown (they may begin a scroll): the context is resumed on every one of them
// until it runs, a silent one-sample buffer is started inside the gesture (older iOS needed a played source), and an
// 'interrupted' context (a call, Siri, the app going to the background) is resumed on the next gesture.

const GESTURES = ['pointerdown', 'pointerup', 'touchstart', 'touchend', 'click', 'keydown'];

export class SoundFX {
  constructor() {
    this.enabled = false;
    this.ctx = null;
    this._noise = null;
    this._unlocked = false;
    this._onGesture = () => this._unlock();
    if (typeof window !== 'undefined') {
      for (const ev of GESTURES) window.addEventListener(ev, this._onGesture, { passive: true });
    }
    this._last = 0;
  }

  setEnabled(on) {
    this.enabled = !!on;
    if (this.enabled && this._unlocked) this._ensure();
  }

  destroy() {
    if (typeof window !== 'undefined') {
      for (const ev of GESTURES) window.removeEventListener(ev, this._onGesture);
    }
    if (this.ctx && this.ctx.close) this.ctx.close().catch(() => {});
    this.ctx = null;
  }

  _unlock() {
    this._unlocked = true;
    if (this.enabled) this._ensure();
  }

  _ensure() {
    try {
      if (!this.ctx) {
        const AC = window.AudioContext || window.webkitAudioContext;
        if (!AC) return null;
        this.ctx = new AC();
        const len = Math.floor(this.ctx.sampleRate * 0.6);
        const buf = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
        const d = buf.getChannelData(0);
        for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
        this._noise = buf;
        this.master = this.ctx.createGain();
        this.master.gain.value = 0.55;
        this.master.connect(this.ctx.destination);
      }
      if (this.ctx.state === 'suspended' || this.ctx.state === 'interrupted') {
        this.ctx.resume().catch(() => {});
        this._kick();
      }
      return this.ctx;
    } catch {
      return null;
    }
  }

  /** Start a silent one-sample buffer: inside a gesture this unlocks audio on older iOS. */
  _kick() {
    try {
      const c = this.ctx;
      const src = c.createBufferSource();
      src.buffer = c.createBuffer(1, 1, c.sampleRate);
      src.connect(c.destination);
      src.start(0);
    } catch { /* not allowed yet: the next gesture tries again */ }
  }

  _ok() {
    if (!this.enabled || !this._unlocked) return null;
    if (typeof document !== 'undefined' && document.hidden) return null;
    return this._ensure();
  }

  _noiseHit(t, dur, freq, q, gain, type = 'bandpass') {
    const c = this.ctx;
    const src = c.createBufferSource();
    src.buffer = this._noise;
    src.playbackRate.value = 0.9 + Math.random() * 0.2;
    const f = c.createBiquadFilter();
    f.type = type; f.frequency.value = freq; f.Q.value = q;
    const g = c.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(gain, t + 0.004);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    src.connect(f); f.connect(g); g.connect(this.master);
    src.start(t, Math.random() * 0.3, dur + 0.02);
    return f;
  }

  _tone(t, dur, freq, gain, type = 'sine', slideTo = 0) {
    const c = this.ctx;
    const o = c.createOscillator();
    o.type = type;
    o.frequency.setValueAtTime(freq, t);
    if (slideTo) o.frequency.exponentialRampToValueAtTime(slideTo, t + dur);
    const g = c.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(gain, t + 0.006);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g); g.connect(this.master);
    o.start(t); o.stop(t + dur + 0.02);
  }

  chip(n = 1, spacing = 0.045) {
    const c = this._ok(); if (!c) return;
    const t0 = c.currentTime + 0.005;
    n = Math.min(n, 8);
    for (let i = 0; i < n; i++) {
      const t = t0 + i * spacing * (0.8 + Math.random() * 0.4);
      this._noiseHit(t, 0.05, 3200 + Math.random() * 1800, 6, 0.32);
      this._tone(t, 0.035, 5200 + Math.random() * 900, 0.05, 'triangle');
    }
  }

  card() {
    const c = this._ok(); if (!c) return;
    const t = c.currentTime + 0.005;
    const f = this._noiseHit(t, 0.11, 1800, 0.8, 0.2, 'highpass');
    f.frequency.setValueAtTime(1200, t);
    f.frequency.exponentialRampToValueAtTime(5200, t + 0.1);
  }

  flip() {
    const c = this._ok(); if (!c) return;
    const t = c.currentTime + 0.005;
    this._noiseHit(t, 0.05, 2600, 2, 0.25);
  }

  knock() {
    const c = this._ok(); if (!c) return;
    const t = c.currentTime + 0.005;
    for (let i = 0; i < 2; i++) {
      this._tone(t + i * 0.13, 0.09, 150, 0.5, 'sine', 70);
      this._noiseHit(t + i * 0.13, 0.04, 500, 1, 0.15, 'lowpass');
    }
  }

  shuffle() {
    const c = this._ok(); if (!c) return;
    const t = c.currentTime + 0.005;
    for (let i = 0; i < 14; i++) this._noiseHit(t + i * 0.022, 0.02, 4000, 3, 0.12);
  }

  win() {
    const c = this._ok(); if (!c) return;
    const t = c.currentTime + 0.01;
    this._tone(t, 0.25, 784, 0.16, 'triangle');
    this._tone(t + 0.12, 0.4, 1175, 0.14, 'triangle');
  }

  allin() {
    const c = this._ok(); if (!c) return;
    const t = c.currentTime + 0.005;
    const f = this._noiseHit(t, 0.5, 400, 0.7, 0.35, 'lowpass');
    f.frequency.setValueAtTime(300, t);
    f.frequency.exponentialRampToValueAtTime(2400, t + 0.45);
    this._tone(t, 0.35, 90, 0.35, 'sine', 55);
    setTimeout(() => this.chip(6, 0.035), 380);
  }
}
