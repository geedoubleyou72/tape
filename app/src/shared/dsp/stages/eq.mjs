/**
 * EQ (D19 #2): 10 peaking bands at the ISO octave centres, Q 1.41, ±12 dB. Gains are smoothed (20 ms) and the
 * coefficients recomputed every 32 output frames while a band is moving (on the absolute frame grid, so the
 * result doesn't depend on host block size). A band settled at 0 dB is skipped.
 * M13 (R16/R17): an LFO on eq.i swings that band's gain (±12 dB × depth) around its smoothed set value; the gain is
 * evaluated per sample, the coefficients still only on the 32-frame grid. A modulated band is never skipped.
 */
import { EQ_HZ } from '../chain.mjs';
import { Biquad, coeffs } from '../lib/biquad.mjs';
import { Smoother } from '../lib/smooth.mjs';

export const EQ_Q = 1.41;
const IDS = EQ_HZ.map((_, i) => `eq.${i}`);

export class EqStage {
  constructor(chain, rate, channels) {
    this.rate = rate; this.ch = channels;
    this.mod = null; this.lup = 0;
    this.bands = EQ_HZ.map((f, i) => {
      const g = chain.eq.g[i];
      return { f, sm: new Smoother(rate, g), bq: new Biquad(channels, coeffs('peak', rate, f, EQ_Q, g)), cur: g };
    });
  }
  get latency() { return 0; }
  update(chain) { this.bands.forEach((b, i) => b.sm.set(chain.eq.g[i])); return true; }
  process(x, n, t) {
    const ch = this.ch, M = this.mod, t0 = t - this.lup;
    for (let bi = 0; bi < this.bands.length; bi++) {
      const b = this.bands[bi], id = IDS[bi], mB = M && M.has(id) ? M : null;
      if (!mB && b.sm.settled && b.cur === 0 && b.sm.t === 0) continue;
      const bq = b.bq;
      for (let i = 0; i < n; i++) {
        let g = b.sm.next(); if (mB) g = mB.value(id, t0 + i, g);
        if (((t + i) & 31) === 0 && g !== b.cur) { b.cur = g; bq.set(coeffs('peak', this.rate, b.f, EQ_Q, g)); }
        for (let c = 0; c < ch; c++) x[c][i] = bq.tick(x[c][i], c);
      }
    }
  }
}
