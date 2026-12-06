/**
 * Ring mod (A4.2, docs/M12-ARCH.md R11): out = dry·(1 − mix) + x·carrier·mix. Carrier Sine, or a PolyBLEP square
 * (adds the 3fc, 5fc sidebands). Frequency 20–2000 Hz, smoothed 20 ms; LFO targets ring.freq (log, per sample) and
 * ring.mix (per sample). Carrier phase accumulates from the slice start (R12): a cold start at τ0 begins at
 * frac(f·τ0/fs), the phase a full render has there with an unswept frequency.
 */
import { Smoother } from '../lib/smooth.mjs';
import { square } from '../lib/osc.mjs';

const TWO_PI = 2 * Math.PI;

export class RingStage {
  constructor(chain, rate, channels) {
    const r = chain.robot.ring;
    this.rate = rate; this.ch = channels;
    this.shape = r.shape;
    this.freq = new Smoother(rate, r.freq);
    this.mix = new Smoother(rate, r.mix / 100);
    this.ph = null;
    this.mod = null; this.lup = 0;
  }
  get latency() { return 0; }
  update(chain) {
    const r = chain.robot.ring;
    this.shape = r.shape; this.freq.set(r.freq); this.mix.set(r.mix / 100);
    return true;
  }
  process(x, n, t) {
    const fs = this.rate, ch = this.ch, t0 = t - this.lup, M = this.mod;
    const mF = M && M.has('ring.freq') ? M : null, mM = M && M.has('ring.mix') ? M : null;
    if (this.ph === null) { const p = this.freq.v * t0 / fs; this.ph = p - Math.floor(p); }
    const sq = this.shape === 'square';
    for (let i = 0; i < n; i++) {
      let f = this.freq.next(); if (mF) f = mF.value('ring.freq', t0 + i, f);
      let m = this.mix.next(); if (mM) m = mM.value('ring.mix', t0 + i, m * 100) / 100;
      const dt = f / fs, p = this.ph;
      const car = sq ? square(p, dt) : Math.sin(TWO_PI * p);
      const a = 1 - m + car * m;
      for (let c = 0; c < ch; c++) x[c][i] *= a;
      const q = p + dt; this.ph = q >= 1 ? q - 1 : q;
    }
  }
}
