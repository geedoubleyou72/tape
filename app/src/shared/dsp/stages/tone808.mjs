/**
 * 808 Tone (D19 #3, E20): an 808-style sine sub under the hits.
 *  - Transient detector on the mono sum: fast envelope (0.5 ms attack / 10 ms release) over 2× a slow one
 *    (30 ms / 150 ms), above −40 dBFS, at most one hit per 60 ms. Velocity = fast envelope × 2 (max 1).
 *  - Sub: sine at Tune Hz, phase continuous; Punch adds a pitch drop from Tune·(1 + 2·Punch) with a 3 ms time
 *    constant; amplitude Sub·0.6·velocity, decaying −60 dB over Boom ms.
 *  - Drive: tanh on (low band < 120 Hz + sub); above 120 Hz passes untouched (x − low + shaped). At Drive 0 the
 *    stage adds the sub only.
 */
import { Biquad, coeffs } from '../lib/biquad.mjs';
import { Smoother } from '../lib/smooth.mjs';

const LN1000 = Math.log(1000);

export class Tone808Stage {
  constructor(chain, rate, channels) {
    this.rate = rate; this.ch = channels;
    const fs = rate;
    this.fastA = 1 - Math.exp(-1 / (0.0005 * fs)); this.fastR = 1 - Math.exp(-1 / (0.010 * fs));
    this.slowA = 1 - Math.exp(-1 / (0.030 * fs)); this.slowR = 1 - Math.exp(-1 / (0.150 * fs));
    this.fast = 0; this.slow = 0; this.since = 1e9; this.refractory = Math.round(0.060 * fs);
    this.punchK = Math.exp(-1 / (0.003 * fs));
    this.low = new Biquad(channels, coeffs('lp', fs, 120, Math.SQRT1_2));
    this.phase = 0; this.amp = 0; this.drop = 0;
    this.p = { ...chain.tone808 };
    this.sub = new Smoother(rate, chain.tone808.sub / 100);
    this.drive = new Smoother(rate, chain.tone808.drive / 100);
    this.hits = 0;
  }
  get latency() { return 0; }
  update(chain) { this.p = { ...chain.tone808 }; this.sub.set(chain.tone808.sub / 100); this.drive.set(chain.tone808.drive / 100); return true; }
  process(x, n) {
    const fs = this.rate, ch = this.ch, p = this.p;
    const decay = Math.exp(-LN1000 / (p.boom * fs / 1000));
    for (let i = 0; i < n; i++) {
      let mono = 0;
      for (let c = 0; c < ch; c++) mono += x[c][i];
      const a = Math.abs(mono / ch);
      this.fast += (a > this.fast ? this.fastA : this.fastR) * (a - this.fast);
      this.slow += (a > this.slow ? this.slowA : this.slowR) * (a - this.slow);
      this.since++;
      const subLvl = this.sub.next(), drv = this.drive.next();
      if (this.since >= this.refractory && this.fast > 0.01 && this.fast > 2 * this.slow) {
        this.since = 0; this.hits++;
        this.amp = Math.max(this.amp, subLvl * 0.6 * Math.min(1, this.fast * 2));
        this.drop = 2 * p.punch / 100;
      }
      const f = p.tune * (1 + this.drop);
      this.drop *= this.punchK;
      const s = this.amp * Math.sin(this.phase);
      this.phase += 2 * Math.PI * f / fs;
      if (this.phase > 2 * Math.PI) this.phase -= 2 * Math.PI;
      this.amp *= decay;
      const k = 1 + drv * 9;
      for (let c = 0; c < ch; c++) {
        const v = x[c][i];
        if (drv === 0) { x[c][i] = v + s; this.low.tick(v, c); continue; }
        const lo = this.low.tick(v, c);
        x[c][i] = v - lo + Math.tanh(k * (lo + s)) / Math.pow(k, 0.7);
      }
    }
  }
}
