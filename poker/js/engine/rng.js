// Deterministic, seedable pseudo-random number generator for the engine.
//
// Pure ES module: no DOM, no Node-only imports. Runs unchanged in Node 22 and browsers.
//
// Algorithm: sfc32 (Small Fast Counting, 128-bit state, from PractRand). It passes
// PractRand/BigCrush, is fast in JS (32-bit integer ops only) and its state is four
// uint32 words, so it can be saved and restored (getState/setState).
//
// Seeding:
//   - number or string seed: the seed is converted to a string and hashed with cyrb128
//     into the four state words. createRng(42) and createRng('42') therefore produce the
//     same stream (documented, intentional: seeds round-trip through URLs/JSON as text).
//   - no seed: a random uint32 is drawn from crypto.getRandomValues (available as
//     globalThis.crypto in Node >= 19 and every modern browser). That number becomes
//     rng.seed, so an unseeded game can still be replayed by passing rng.seed back in.

/** cyrb128 string hash: returns four well-mixed uint32 words. */
function cyrb128(str) {
  let h1 = 1779033703, h2 = 3144134277, h3 = 1013904242, h4 = 2773480762;
  for (let i = 0; i < str.length; i++) {
    const k = str.charCodeAt(i);
    h1 = h2 ^ Math.imul(h1 ^ k, 597399067);
    h2 = h3 ^ Math.imul(h2 ^ k, 2869860233);
    h3 = h4 ^ Math.imul(h3 ^ k, 951274213);
    h4 = h1 ^ Math.imul(h4 ^ k, 2716044179);
  }
  h1 = Math.imul(h3 ^ (h1 >>> 18), 597399067);
  h2 = Math.imul(h4 ^ (h2 >>> 22), 2869860233);
  h3 = Math.imul(h1 ^ (h3 >>> 17), 951274213);
  h4 = Math.imul(h2 ^ (h4 >>> 19), 2716044179);
  h1 ^= (h2 ^ h3 ^ h4);
  h2 ^= h1;
  h3 ^= h1;
  h4 ^= h1;
  return [h1 >>> 0, h2 >>> 0, h3 >>> 0, h4 >>> 0];
}

/** A random uint32 from the platform CSPRNG (used only when no seed is given). */
function cryptoSeed() {
  const c = globalThis.crypto;
  if (c && typeof c.getRandomValues === 'function') {
    const buf = new Uint32Array(1);
    c.getRandomValues(buf);
    return buf[0];
  }
  throw new Error('createRng: no seed given and crypto.getRandomValues is unavailable');
}

/** Hash an arbitrary string to a uint32 (exported for callers that need stable ids). */
export function hashString(str) {
  return cyrb128(String(str))[0];
}

/**
 * Create a generator.
 * @param {number|string} [seed]
 * @returns {{ seed: number|string, next(): number, int(n: number): number, pick<T>(arr: T[]): T,
 *            shuffle<T>(arr: T[]): T[], float(min: number, max: number): number, chance(p: number): boolean,
 *            normal(mean?: number, sd?: number): number, fork(label?: string): object,
 *            getState(): number[], setState(s: number[]): void }}
 */
export function createRng(seed) {
  const usedSeed = seed === undefined || seed === null ? cryptoSeed() : seed;
  let [a, b, c, d] = cyrb128(String(usedSeed));
  let forks = 0;
  let spareNormal = null;

  function nextU32() {
    // sfc32 step
    const t = (((a + b) | 0) + d) | 0;
    d = (d + 1) | 0;
    a = b ^ (b >>> 9);
    b = (c + (c << 3)) | 0;
    c = (c << 21) | (c >>> 11);
    c = (c + t) | 0;
    return t >>> 0;
  }

  // Discard the first outputs so that similar seeds diverge immediately.
  for (let i = 0; i < 15; i++) nextU32();

  const rng = {
    seed: usedSeed,

    /** Uniform float in [0, 1). */
    next() {
      return nextU32() / 4294967296;
    },

    /** Uniform integer in 0..n-1. n must be a positive integer (up to 2^32). */
    int(n) {
      if (!Number.isInteger(n) || n <= 0) throw new Error(`rng.int: n must be a positive integer, got ${n}`);
      if (n <= 4294967296) {
        // Rejection sampling removes modulo bias entirely.
        const limit = 4294967296 - (4294967296 % n);
        let x;
        do { x = nextU32(); } while (x >= limit);
        return x % n;
      }
      return Math.floor(rng.next() * n);
    },

    /** Uniform element of a non-empty array. */
    pick(arr) {
      if (!arr || arr.length === 0) throw new Error('rng.pick: empty array');
      return arr[rng.int(arr.length)];
    },

    /** In-place Fisher-Yates shuffle. Returns the same array. */
    shuffle(arr) {
      for (let i = arr.length - 1; i > 0; i--) {
        const j = rng.int(i + 1);
        const tmp = arr[i];
        arr[i] = arr[j];
        arr[j] = tmp;
      }
      return arr;
    },

    /** Uniform float in [min, max). */
    float(min, max) {
      return min + (max - min) * rng.next();
    },

    /** true with probability p. */
    chance(p) {
      return rng.next() < p;
    },

    /** Gaussian sample (Marsaglia polar method). */
    normal(mean = 0, sd = 1) {
      if (spareNormal !== null) {
        const v = spareNormal;
        spareNormal = null;
        return mean + sd * v;
      }
      let u, v, s;
      do {
        u = rng.next() * 2 - 1;
        v = rng.next() * 2 - 1;
        s = u * u + v * v;
      } while (s >= 1 || s === 0);
      const m = Math.sqrt((-2 * Math.log(s)) / s);
      spareNormal = v * m;
      return mean + sd * u * m;
    },

    /**
     * Derive an independent child generator. Deterministic: the n-th fork with a given
     * label of a given seed is always the same stream. Useful to give the dealer and the
     * field simulation separate streams so that one does not perturb the other.
     */
    fork(label = '') {
      forks += 1;
      return createRng(`${String(usedSeed)}|fork|${label}|${forks}`);
    },

    /** Snapshot of the 128-bit state (JSON-serialisable). */
    getState() {
      return [a >>> 0, b >>> 0, c >>> 0, d >>> 0, forks];
    },

    /** Restore a snapshot taken with getState(). */
    setState(s) {
      if (!Array.isArray(s) || s.length < 4) throw new Error('rng.setState: bad state');
      a = s[0] | 0; b = s[1] | 0; c = s[2] | 0; d = s[3] | 0;
      forks = s[4] | 0;
      spareNormal = null;
    },
  };
  return rng;
}
