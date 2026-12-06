/**
 * Echo (D19 #6, E16): exactly N repeats. A cascade of N (delay Time → one-pole low-pass Tone) stages; repeat k is
 * the k-th stage's output at gain mix·g^(k−1), g chosen so the last repeat sits 36 dB under the first.
 * Dry passes at unity (echo adds). Time / Repeats changes rebuild the stage (E15).
 */
import { Smoother } from '../lib/smooth.mjs';

export const TAIL_DB = -36;

export class EchoStage {
  constructor(chain, rate, channels) {
    const e = chain.echo;
    this.rate = rate; this.ch = channels;
    this.T = Math.max(1, Math.round(e.time * rate / 1000));
    this.N = e.repeats;
    this.time = e.time;
    this.g = this.N > 1 ? Math.pow(10, TAIL_DB / (20 * (this.N - 1))) : 1;
    this.lines = Array.from({ length: channels }, () => Array.from({ length: this.N }, () => new Float32Array(this.T)));
    this.lp = Array.from({ length: channels }, () => new Float64Array(this.N));
    this.idx = 0;
    this.mix = new Smoother(rate, e.mix / 100);
    this.tone = new Smoother(rate, e.tone);
    this.a = this._a(e.tone);
    this.mod = null; this.lup = 0;
  }
  _a(fc) { return 1 - Math.exp(-2 * Math.PI * fc / this.rate); }
  get latency() { return 0; }
  update(chain) {
    const e = chain.echo;
    if (e.time !== this.time || e.repeats !== this.N) return false;
    this.mix.set(e.mix / 100); this.tone.set(e.tone);
    return true;
  }
  process(x, n, t) {
    const N = this.N, ch = this.ch, g = this.g;
    const M = this.mod, t0 = t - this.lup, mM = M && M.has('echo.mix') ? M : null; // M13 (R16): LFO on echo.mix, per sample
    for (let i = 0; i < n; i++) {
      let m = this.mix.next(); if (mM) m = mM.value('echo.mix', t0 + i, m * 100) / 100;
      const fc = this.tone.next();
      if (((t + i) & 31) === 0) this.a = this._a(fc);
      const a = this.a, idx = this.idx;
      for (let c = 0; c < ch; c++) {
        const lines = this.lines[c], lp = this.lp[c];
        let v = x[c][i], acc = 0, gk = m;
        const dry = v;
        for (let k = 0; k < N; k++) {
          const d = lines[k][idx];
          lines[k][idx] = v;
          lp[k] += a * (d - lp[k]);
          v = lp[k];
          acc += gk * v;
          gk *= g;
        }
        x[c][i] = dry + acc;
      }
      this.idx = idx + 1 === this.T ? 0 : idx + 1;
    }
  }
}
