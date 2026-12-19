/** Deterministic Mulberry32 PRNG driven by an integer seed. */
export class DeterministicRng {
  constructor(seed = 20260101) {
    this.initialSeed = (Number(seed) >>> 0) || 1;
    this.state = this.initialSeed;
    this.calls = 0;
  }

  /** Advance state and return an unsigned 32-bit integer. */
  nextUint32() {
    this.calls += 1;
    let t = (this.state += 0x6D2B79F5);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0);
  }

  /** Return integer in [min, max] inclusive. */
  randRange(min, max) {
    const lo = Math.floor(Number(min));
    const hi = Math.floor(Number(max));
    if (hi <= lo) return lo;
    const span = hi - lo + 1;
    return lo + (this.nextUint32() % span);
  }

  /** Return true with rate% probability (0..99 roll < rate). */
  rand100(rate) {
    const r = Number(rate);
    const roll = this.nextUint32() % 100;
    return roll < r;
  }
}
