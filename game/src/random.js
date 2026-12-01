// ============================================================================
// Sunnybrook Garden — random.js
// ----------------------------------------------------------------------------
// The game's only source of randomness: a small, fast, seeded PRNG
// (mulberry32) plus the helpers the rest of the game draws from.
//
// Why mulberry32: it is 12 lines, it has a full 2^32 period for practical
// purposes, it passes the usual smoke tests for a game, and — most
// importantly — it is a pure function of its 32-bit seed. Given the same
// seed it produces the same stream on every machine, in every browser,
// on every run. That is the property the whole entry depends on:
//
//   * the kit requires two runs of main.ts to be byte-identical;
//   * a screenshot taken on day N must show the same weather, prices,
//     weeds and pests every time it is re-taken;
//   * a bug report that says "seed 7, day 12" must be reproducible.
//
// Rules enforced by this module (and by code review, not by the runtime):
//   1. Game logic NEVER calls Math.random() and NEVER calls Date.now().
//      Every random draw goes through an RNG instance created here.
//   2. An RNG instance is cheap and disposable: create one per day, per
//      roll, per simulation — as long as the seed is derived from the
//      world's seed and the day (see rngForDay), the result is stable.
//   3. The world's long-lived RNG lives in state.rngState (a single
//      uint32). world.js advances it with `nextUint32` and stores the
//      new value back, so a saved game resumes the exact same stream.
//
// Usage:
//   import { RNG, hashSeed, rngForDay, pick, range, shuffle } from './random.js';
//   const rng = new RNG(12345);        // deterministic stream from a seed
//   rng.next();                        // float in [0, 1)
//   rng.int(1, 6);                     // integer in [1, 6]
//   const dayRng = rngForDay(7, 12);   // the stream for world seed 7, day 12
// ============================================================================

/**
 * mulberry32 — a tiny 32-bit seeded PRNG.
 *
 * Reference algorithm (public domain, widely used):
 *   state += 0x6D2B79F5; let t = state;
 *   t = Math.imul(t ^ (t >>> 15), t | 1);
 *   t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
 *   return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
 *
 * All arithmetic is done with Math.imul and >>> 0 so the state stays an
 * exact unsigned 32-bit integer — no floating-point drift, no platform
 * differences. The constructor normalises any input (negative numbers,
 * floats, huge numbers, 0) to a valid uint32 seed, so a caller can pass
 * almost anything and still get a deterministic stream.
 */
export class RNG {
  /**
   * @param {number} seed - Any number. It is coerced to a uint32.
   *   Seed 0 is legal (it is mixed up inside nextUint32 before use),
   *   but the world never uses 0: createWorld defaults to seed 1.
   */
  constructor(seed = 1) {
    // >>> 0 converts to uint32; the | 0 first drops any fractional part
    // and folds values outside the 32-bit range down deterministically.
    this.state = (seed | 0) >>> 0;
  }

  /**
   * Advance the stream one step and return the raw uint32.
   * This is the primitive everything else is built on.
   * @returns {number} An unsigned 32-bit integer in [0, 4294967295].
   */
  nextUint32() {
    // mulberry32 core. `this.state` is kept uint32 by the >>> 0.
    this.state = (this.state + 0x6d2b79f5) >>> 0;
    let t = this.state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0);
  }

  /**
   * Advance the stream and return a float in [0, 1).
   * @returns {number} A float in [0, 1). Never exactly 1.
   */
  next() {
    // 2^32 = 4294967296. Dividing a uint32 by it gives [0, 1).
    return this.nextUint32() / 4294967296;
  }

  /**
   * Advance the stream and return a float in [min, max).
   * @param {number} min - Inclusive lower bound.
   * @param {number} max - Exclusive upper bound.
   * @returns {number} A float in [min, max).
   */
  float(min = 0, max = 1) {
    return min + this.next() * (max - min);
  }

  /**
   * Advance the stream and return an integer in [min, max] (both ends
   * inclusive). The classic off-by-one trap is avoided by using
   * (max - min + 1) as the range width.
   * @param {number} min - Inclusive lower bound (integer).
   * @param {number} max - Inclusive upper bound (integer).
   * @returns {number} An integer in [min, max].
   */
  int(min, max) {
    const lo = Math.ceil(min);
    const hi = Math.floor(max);
    if (hi < lo) return lo; // degenerate range: return the lower bound
    return lo + Math.floor(this.next() * (hi - lo + 1));
  }

  /**
   * Roll a percentage chance.
   * @param {number} probability - Chance in [0, 1]. 0.12 = 12%.
   * @returns {boolean} True with the given probability.
   */
  chance(probability) {
    if (probability <= 0) return false;
    if (probability >= 1) return true;
    return this.next() < probability;
  }

  /**
   * Pick one element from an array, uniformly at random.
   * @template T
   * @param {T[]} arr - Non-empty array to pick from.
   * @returns {T|undefined} The picked element, or undefined for [].
   */
  pick(arr) {
    if (!arr || arr.length === 0) return undefined;
    return arr[Math.floor(this.next() * arr.length)];
  }

  /**
   * Pick one element from an array, weighted by the given weights.
   * @template T
   * @param {T[]} arr - Non-empty array to pick from.
   * @param {number[]} weights - Same length as arr; non-negative numbers.
   *   Weights need not sum to 1; they are normalised internally.
   * @returns {T|undefined} The picked element, or undefined for [].
   */
  weightedPick(arr, weights) {
    if (!arr || arr.length === 0) return undefined;
    let total = 0;
    for (let i = 0; i < weights.length; i++) total += Math.max(0, weights[i] || 0);
    if (total <= 0) return this.pick(arr); // all weights zero: fall back to uniform
    let roll = this.next() * total;
    for (let i = 0; i < arr.length; i++) {
      roll -= Math.max(0, weights[i] || 0);
      if (roll <= 0) return arr[i];
    }
    return arr[arr.length - 1]; // floating-point safety net
  }

  /**
   * Return a shuffled copy of an array (Fisher-Yates). The input array
   * is never mutated — callers can shuffle a constant safely.
   * @template T
   * @param {T[]} arr - Array to shuffle.
   * @returns {T[]} A new array with the same elements in random order.
   */
  shuffle(arr) {
    const out = arr.slice();
    for (let i = out.length - 1; i > 0; i--) {
      const j = Math.floor(this.next() * (i + 1));
      const tmp = out[i];
      out[i] = out[j];
      out[j] = tmp;
    }
    return out;
  }

  /**
   * Pick `count` distinct elements from an array (sampling without
   * replacement). Implemented as a partial Fisher-Yates on a copy, so
   * it is O(n) and never mutates the input.
   * @template T
   * @param {T[]} arr - Array to sample from.
   * @param {number} count - How many distinct elements to take.
   * @returns {T[]} Up to `count` distinct elements (fewer if arr is short).
   */
  sample(arr, count) {
    if (!arr || arr.length === 0 || count <= 0) return [];
    const shuffled = this.shuffle(arr);
    return shuffled.slice(0, Math.min(count, shuffled.length));
  }

  /**
   * Return the current raw state, so a caller can snapshot and resume
   * the stream later (this is how state.rngState works in world.js).
   * @returns {number} The current uint32 state.
   */
  getState() {
    return this.state >>> 0;
  }

  /**
   * Restore a previously snapshotted state.
   * @param {number} state - A uint32 from getState().
   */
  setState(state) {
    this.state = (state | 0) >>> 0;
  }

  /**
   * Fork a child RNG whose stream is independent of this one but still
   * deterministic: the child seed is drawn from this stream, so two
   * runs that reach the same fork point produce the same child.
   * Useful when a subsystem (e.g. the market) needs its own stream
   * without disturbing the main one.
   * @returns {RNG} A new RNG seeded from this stream.
   */
  fork() {
    return new RNG(this.nextUint32());
  }
}

// ---------------------------------------------------------------------------
// Standalone helpers (for callers that do not want to hold an RNG instance)
// ---------------------------------------------------------------------------

/**
 * Hash two integers into a single uint32 seed.
 *
 * This is the workhorse of the game's determinism: every per-day roll
 * (weather, prices, weeds, pests, quests) is seeded from
 * `hashSeed(worldSeed, day)` — or `hashSeed(worldSeed, day * 1000 + salt)`
 * when one day needs several independent streams. Mixing is done with
 * the same multiply-xor-shift pattern as mulberry32, and the final
 * avalanche step spreads the input bits so that neighbouring days
 * (day 12 vs day 13) produce unrelated streams instead of correlated
 * ones — without it, the weather would visibly drift in runs.
 *
 * @param {number} a - First integer (usually the world seed).
 * @param {number} b - Second integer (usually the day number).
 * @returns {number} A uint32 suitable as an RNG seed.
 */
export function hashSeed(a, b) {
  let h = ((a | 0) ^ Math.imul((b | 0) + 0x9e3779b9, 0x85ebca6b)) >>> 0;
  h = Math.imul(h ^ (h >>> 16), 0x45d9f3b) >>> 0;
  h = Math.imul(h ^ (h >>> 16), 0x45d9f3b) >>> 0;
  h ^= h >>> 16;
  return h >>> 0;
}

/**
 * Hash three integers into a uint32 seed. Same idea as hashSeed, with a
 * third input for the "salt" that separates streams used on the same
 * day — e.g. weather (salt 1), prices (salt 2), weeds (salt 3), pests
 * (salt 4), quests (salt 5). Two streams that share (seed, day) but
 * differ in salt are independent.
 *
 * @param {number} a - First integer (world seed).
 * @param {number} b - Second integer (day number).
 * @param {number} c - Third integer (stream salt).
 * @returns {number} A uint32 suitable as an RNG seed.
 */
export function hashSeed3(a, b, c) {
  let h = hashSeed(a, b);
  h = ((h ^ Math.imul((c | 0) + 0x9e3779b9, 0x85ebca6b)) >>> 0);
  h = Math.imul(h ^ (h >>> 16), 0x45d9f3b) >>> 0;
  h ^= h >>> 16;
  return h >>> 0;
}

/**
 * Build the RNG for a specific (world seed, day) pair.
 * This is the canonical way world.js gets its per-day randomness:
 *   const rng = rngForDay(state.seed, state.day);
 * Two worlds with the same seed see the same weather on the same day.
 *
 * @param {number} worldSeed - The world's seed.
 * @param {number} day - The day number (1-based).
 * @param {number} [salt=0] - Stream salt; see hashSeed3.
 * @returns {RNG} A fresh RNG for that day/stream.
 */
export function rngForDay(worldSeed, day, salt = 0) {
  return new RNG(hashSeed3(worldSeed, day, salt));
}

/**
 * One-shot float in [0, 1) from a seed, without keeping an instance.
 * Handy for tiny pure helpers that need exactly one draw.
 *
 * @param {number} seed - Any number; coerced to uint32.
 * @returns {number} A float in [0, 1).
 */
export function seededFloat(seed) {
  return new RNG(seed).next();
}

/**
 * Pick one element from an array using a one-shot RNG built from a seed.
 * @template T
 * @param {T[]} arr - Non-empty array.
 * @param {number} seed - Seed for the one-shot draw.
 * @returns {T|undefined} The picked element.
 */
export function pick(arr, seed) {
  return new RNG(seed).pick(arr);
}

/**
 * One-shot float in [min, max) from a seed.
 * @param {number} min - Inclusive lower bound.
 * @param {number} max - Exclusive upper bound.
 * @param {number} seed - Seed for the one-shot draw.
 * @returns {number} A float in [min, max).
 */
export function range(min, max, seed) {
  return new RNG(seed).float(min, max);
}

/**
 * One-shot shuffle of an array from a seed. Returns a new array.
 * @template T
 * @param {T[]} arr - Array to shuffle.
 * @param {number} seed - Seed for the one-shot draw.
 * @returns {T[]} A shuffled copy.
 */
export function shuffle(arr, seed) {
  return new RNG(seed).shuffle(arr);
}

/**
 * Roll a percentage chance from a one-shot seed.
 * @param {number} probability - Chance in [0, 1].
 * @param {number} seed - Seed for the one-shot draw.
 * @returns {boolean} True with the given probability.
 */
export function chance(probability, seed) {
  return new RNG(seed).chance(probability);
}

/**
 * Clamp a number into [min, max]. Not random, but it lives here because
 * almost every consumer of randomness needs it right after a draw.
 * @param {number} value - Value to clamp.
 * @param {number} min - Lower bound.
 * @param {number} max - Upper bound.
 * @returns {number} The clamped value.
 */
export function clamp(value, min, max) {
  if (value < min) return min;
  if (value > max) return max;
  return value;
}

// ---------------------------------------------------------------------------
// String seeds — let a word be a world
// ---------------------------------------------------------------------------

/**
 * Hash an arbitrary string to a uint32 (FNV-1a, 32-bit). Used by
 * seedFromString so a screenshot script or a player can type a word
 * ("sunnybrook") instead of a number and still get a deterministic
 * world. FNV-1a is tiny, fast, and avalanches well enough for seeds:
 * one changed letter gives a completely different garden.
 *
 * @param {string} str - Any string.
 * @returns {number} A uint32 hash.
 */
export function hashString(str) {
  let h = 0x811c9dc5;
  const s = String(str ?? '');
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  // Final avalanche so short strings do not cluster in the low bits.
  h = Math.imul(h ^ (h >>> 16), 0x45d9f3b) >>> 0;
  h ^= h >>> 16;
  return h >>> 0;
}

/**
 * Turn a string (or number) into a world seed. Numbers pass through
 * unchanged; strings are hashed. An empty string seeds world 1, the
 * same as createWorld() with no argument.
 *
 * @param {string|number} value - Seed word or number.
 * @returns {number} A uint32 world seed.
 */
export function seedFromString(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return (value | 0) >>> 0;
  const s = String(value ?? '').trim();
  if (s === '') return 1;
  const asNumber = Number(s);
  if (Number.isFinite(asNumber) && s !== '') return (asNumber | 0) >>> 0;
  return hashString(s);
}

/**
 * Build an RNG from a string seed in one call.
 * @param {string|number} value - Seed word or number.
 * @returns {RNG} A fresh RNG.
 */
export function rngFromString(value) {
  return new RNG(seedFromString(value));
}
