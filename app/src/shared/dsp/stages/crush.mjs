/**
 * Bitcrusher (A4.2, docs/M12-ARCH.md R11): sample-and-hold at Rate (phase accumulator, fractional; Rate ≥ fs = no
 * hold), then a mid-tread quantizer with step 2^−(bits−1) (zero stays zero: no DC on silence). No anti-aliasing:
 * the aliasing is the effect. Mix per sample. LFO target crush.rate (log, per sample). The hold clock starts at the
 * slice start (R12): a cold start at τ0 begins at frac(rate·τ0/fs).
 */
import { Smoother } from '../lib/smooth.mjs';

export class CrushStage {
  constructor(chain, rate, channels) {
    const c = chain.robot.crush;
    this.rate = rate; this.ch = channels;
    this.bits = c.bits;
    this.hz = new Smoother(rate, c.rate);
    this.mix = new Smoother(rate, c.mix / 100);
    this.held = new Float64Array(channels);
    this.acc = null;
    this.mod = null; this.lup = 0;
  }
  get latency() { return 0; }
  update(chain) {
    const c = chain.robot.crush;
    this.bits = c.bits; this.hz.set(c.rate); this.mix.set(c.mix / 100);
    return true;
  }
  process(x, n, t) {
    const fs = this.rate, ch = this.ch, t0 = t - this.lup, M = this.mod;
    const mR = M && M.has('crush.rate') ? M : null;
    const step = Math.pow(2, -(this.bits - 1)), inv = 1 / step, held = this.held;
    for (let i = 0; i < n; i++) {
      let r = this.hz.next(); if (mR) r = mR.value('crush.rate', t0 + i, r);
      const m = this.mix.next();
      if (this.acc === null) { const p = r * t0 / fs; this.acc = p - Math.floor(p); for (let c = 0; c < ch; c++) held[c] = x[c][i]; }
      else if (r >= fs) { for (let c = 0; c < ch; c++) held[c] = x[c][i]; }
      else {
        this.acc += r / fs;
        if (this.acc >= 1) { this.acc -= Math.floor(this.acc); for (let c = 0; c < ch; c++) held[c] = x[c][i]; }
      }
      for (let c = 0; c < ch; c++) {
        const q = Math.round(held[c] * inv) * step;
        x[c][i] = x[c][i] * (1 - m) + q * m;
      }
    }
  }
}
