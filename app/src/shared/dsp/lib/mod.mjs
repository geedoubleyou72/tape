/**
 * ModBus (docs/M12-ARCH.md R13–R16): the two LFOs of a chain, evaluated in closed form at an output frame τ.
 * Host-agnostic and stateless per call: value(id, τ, centre) depends only on the chain and τ, never on block
 * splits, seeks or how often it is asked — that is what keeps preview == export and makes seeks exact.
 *
 *   τ = output frame of the audio at that stage = t − Lup (t = the core's stage-time index, Lup = latency before it)
 *   φ = τ · f / fs (cycles), f = Hz, or Sync: tempo/60 ÷ beats.  φ = 0 -> every shape at its centre, rising.
 *   w ∈ [−1, 1]; square / saw / random edges get a 1 ms linear slew (analytic), so gain/mix targets don't click.
 *   Random = counter-based hash of (seed, floor φ): no PRNG state.
 *   A = depth/100 × half the target's range in its own scale (D40); both LFOs on one target add, then clamp (D41).
 */
import { TARGETS, LFO_NOTES, lfoActive, resolveTarget, targetLive } from '../chain.mjs';

const TAU = 2 * Math.PI;
const SLEW_S = 0.001;

/** 32-bit counter hash -> [−1, 1). Same (seed, k) -> same value in every host. */
export function hashUnit(seed, k) {
  let h = (seed ^ Math.imul(k | 0, 0x9E3779B1)) >>> 0;
  h = Math.imul(h ^ (h >>> 16), 0x85EBCA6B) >>> 0;
  h = Math.imul(h ^ (h >>> 13), 0xC2B2AE35) >>> 0;
  h = (h ^ (h >>> 16)) >>> 0;
  return h / 2147483648 - 1;
}

/**
 * Shape value at phase φ (cycles). h = half the edge slew in cycles (≤ 0.25).
 * sine sin 2πφ · triangle 0→1→−1→0 · square +1 then −1 (edges at 0 and ½) · saw rising, drop at ½ · random held per cycle.
 */
export function shape(name, phi, h, seed) {
  const k = Math.floor(phi), p = phi - k;
  switch (name) {
    case 'sine': return Math.sin(TAU * p);
    case 'triangle': return p < 0.25 ? 4 * p : p < 0.75 ? 2 - 4 * p : 4 * p - 4;
    case 'square':
      if (p < h) return p / h;
      if (p > 1 - h) return (p - 1) / h;
      if (Math.abs(p - 0.5) < h) return -(p - 0.5) / h;
      return p < 0.5 ? 1 : -1;
    case 'saw':
      if (Math.abs(p - 0.5) < h) { const a = 1 - 2 * h; return a - 2 * a * (p - (0.5 - h)) / (2 * h); }
      return p < 0.5 ? 2 * p : 2 * p - 2;
    case 'random': {
      if (p < h) { const a = hashUnit(seed, k - 1), b = hashUnit(seed, k); return a + (b - a) * (p + h) / (2 * h); }
      if (p > 1 - h) { const a = hashUnit(seed, k), b = hashUnit(seed, k + 1); return a + (b - a) * (p - (1 - h)) / (2 * h); }
      return hashUnit(seed, k);
    }
    default: return 0;
  }
}

/** LFO frequency in Hz (R13). */
export const lfoHz = (l, tempo) => (l.sync ? tempo / 60 / LFO_NOTES[l.note] : l.hz);

export class ModBus {
  /** chain: validated v2 chain · rate: Hz. */
  constructor(chain, rate) {
    this.rate = rate;
    this.lfos = [];          // { f (cycles per frame), h, shape, seed, A (scaled depth), spec }
    this.by = new Map();     // resolved target id -> [lfo indexes]
    chain.lfo.forEach(l => {
      if (!lfoActive(l) || !targetLive(chain, l.target)) return;
      const spec = resolveTarget(chain, l.target), hz = lfoHz(l, chain.tempo);
      const o = { f: hz / rate, h: Math.min(0.25, (SLEW_S * hz) / 2), shape: l.shape, seed: l.seed >>> 0, A: (l.depth / 100) * spec.half, spec };
      this.lfos.push(o);
      if (!this.by.has(spec.id)) this.by.set(spec.id, []);
      this.by.get(spec.id).push(o);
    });
  }
  /** True when an active LFO moves target id (a concrete id: reson.note / reson.hz, not reson.tune). */
  has(id) { return this.by.has(id); }
  /** True when any active LFO targets something in group/stage g. */
  hasGroup(g) { for (const o of this.lfos) if (o.spec.g === g) return true; return false; }
  /** Sum of A·w over the LFOs on id at output frame τ (in the target's own scale units). */
  offset(id, tau) {
    const L = this.by.get(id); if (!L) return 0;
    let s = 0;
    for (const o of L) s += o.A * shape(o.shape, tau * o.f, o.h, o.seed);
    return s;
  }
  /** Modulated value of id at output frame τ around `centre` (the stage's smoothed set value), clamped (R15). */
  value(id, tau, centre) {
    const L = this.by.get(id); if (!L) return centre;
    const sp = L[0].spec, off = this.offset(id, tau);
    const v = sp.scale === 'log' ? centre * Math.pow(2, off) : centre + off;
    return v < sp.lo ? sp.lo : v > sp.hi ? sp.hi : v;
  }
}

export { TARGETS };
