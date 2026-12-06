/**
 * Output stage (D19 #9): Volume (smoothed) → E17 true-peak limiter (when on) → meters.
 * Limiter: 8× oversampled peak detection (windowed-sinc phases ⅛…⅞, ±16 taps), stereo-linked, 1.5 ms
 * look-ahead. Needed gain = min(1, ceiling / true peak); a running minimum over the look-ahead window followed
 * by a moving average of the same length reaches the full reduction exactly when the peak sample leaves
 * (no overshoot by construction); the minimum also spans ±16 samples around each peak, so every sample the
 * interpolation touches is held down too. Release is a 100 ms one-pole. Latency = look-ahead + 32.
 * The target sits 0.1 dB under the ceiling to absorb the detector's residual error between its 8 points.
 * M13 (R15–R17): an LFO on out.vol swings the volume per sample around the 20 ms-smoothed set value in dB
 * (± 18 dB × depth, clamped to −24…+12 dB), evaluated at output frame τ = t + i − lup. Without it: the M9 path.
 */
import { Smoother } from '../lib/smooth.mjs';

export const limiterBuilt = true;
const dbToGain = db => Math.pow(10, db / 20);
const TP_H = 16; // detector half-width (samples)
const MARGIN = Math.pow(10, -0.1 / 20);

const TP_PHASES = (() => { // 7 fractional phases × 32 taps, Kaiser β 8
  const i0 = x => { let s = 1, t = 1; for (let k = 1; k < 40; k++) { t *= (x / (2 * k)) ** 2; s += t; } return s; };
  const ph = [];
  for (const f of [1, 2, 3, 4, 5, 6, 7].map(k => k / 8)) {
    const taps = new Float64Array(2 * TP_H);
    let sum = 0;
    for (let k = 0; k < 2 * TP_H; k++) {
      const u = k - (TP_H - 1) - f; // offsets of samples j-15..j+16 relative to j+f
      const r = u / (TP_H + 0.5);
      const w = i0(8 * Math.sqrt(Math.max(0, 1 - r * r))) / i0(8);
      taps[k] = (u === 0 ? 1 : Math.sin(Math.PI * u) / (Math.PI * u)) * w;
      sum += taps[k];
    }
    for (let k = 0; k < taps.length; k++) taps[k] /= sum;
    ph.push(taps);
  }
  return ph;
})();

export class OutputStage {
  constructor(chain, rate, channels) {
    this.ch = channels;
    this.rate = rate;
    this.gain = new Smoother(rate, dbToGain(chain.out.vol));
    this.volDb = new Smoother(rate, chain.out.vol); // modulated path only (centre of the LFO swing, in dB)
    this.mod = null; this.lup = 0;                  // set by the core after build/update (R13)
    this.lim = !!chain.out.lim;
    this.ceil = new Smoother(rate, dbToGain(chain.out.ceil) * MARGIN);
    this.peak = new Float64Array(channels);  // since last readMeters()
    this.sumSq = new Float64Array(channels);
    this.count = 0;
    this.grMin = 1;
    if (this.lim) {
      this.L = Math.round(0.0015 * rate);
      this.W = this.L + 2 * TP_H + 1;         // need window: a peak limits every sample its interpolation touches
      this.D = this.L + 2 * TP_H;             // total delay
      this.HN = 64; while (this.HN < this.D + 2 * TP_H + 2) this.HN <<= 1;
      this.hist = Array.from({ length: channels }, () => new Float64Array(this.HN));
      this.hw = 0;                            // samples written
      this.need = new Float64Array(this.W);   // last W needed gains (ring)
      this.mins = new Float64Array(this.L + 1); // last L+1 window minima (ring)
      this.boxSum = this.L + 1;
      this.mins.fill(1); this.need.fill(1);
      this.g = 1;
      this.rel = 1 - Math.exp(-1 / (0.1 * rate));
    }
  }
  get latency() { return this.lim ? this.D : 0; }
  update(chain) {
    if (!!chain.out.lim !== this.lim) return false; // latency changes -> rebuild (E15)
    this.gain.set(dbToGain(chain.out.vol)); this.volDb.set(chain.out.vol); this.ceil.set(dbToGain(chain.out.ceil) * MARGIN);
    return true;
  }
  _truePeak(j) { // max |signal| at sample j and j+⅛ … j+⅞, over channels (j = absolute written index)
    const m = this.HN - 1;
    let p = 0;
    for (let c = 0; c < this.ch; c++) {
      const h = this.hist[c];
      const v0 = Math.abs(h[j & m]); if (v0 > p) p = v0;
      for (const taps of TP_PHASES) {
        let s = 0;
        for (let k = 0; k < taps.length; k++) s += taps[k] * h[(j - (TP_H - 1) + k) & m];
        const a = s < 0 ? -s : s; if (a > p) p = a;
      }
    }
    return p;
  }
  /** In place on planar Float64 buffers x[c][0..n); t = stage-time index of x[.][0]. */
  process(x, n, t = 0) {
    const ch = this.ch, g = this.gain;
    const mod = this.mod && this.mod.has('out.vol') ? this.mod : null, t0 = t - this.lup;
    for (let i = 0; i < n; i++) {
      let k;
      if (mod) { g.next(); k = dbToGain(mod.value('out.vol', t0 + i, this.volDb.next())); }
      else { k = g.next(); this.volDb.next(); }
      if (this.lim) {
        const m = this.HN - 1, w = this.hw;
        for (let c = 0; c < ch; c++) this.hist[c][w & m] = x[c][i] * k;
        this.hw = w + 1;
        const j = w - TP_H;                         // detector sample (needs j+6 written)
        const ceil = this.ceil.next();
        const tp = j >= 0 ? this._truePeak(j) : 0;
        const L1 = this.L + 1, W = this.W, r = w % L1;
        this.need[w % W] = tp > ceil ? ceil / tp : 1;
        let mn = 1;
        for (let q = 0; q < W; q++) if (this.need[q] < mn) mn = this.need[q];
        this.boxSum += mn - this.mins[r];
        this.mins[r] = mn;
        const box = Math.min(1, this.boxSum / L1);
        this.g = box < this.g ? box : this.g + (box - this.g) * this.rel;
        if (this.g < this.grMin) this.grMin = this.g;
        const o = w - this.D;                       // sample leaving now
        for (let c = 0; c < ch; c++) x[c][i] = o >= 0 ? this.hist[c][o & m] * this.g : 0;
      } else {
        for (let c = 0; c < ch; c++) x[c][i] *= k;
      }
      for (let c = 0; c < ch; c++) {
        const v = x[c][i], a = v < 0 ? -v : v;
        if (a > this.peak[c]) this.peak[c] = a;
        this.sumSq[c] += v * v;
      }
    }
    this.count += n;
  }
  /** { peak[], rms[], gr (dB, ≤ 0) } since the last call, then reset. */
  readMeters() {
    const r = {
      peak: Array.from(this.peak), rms: Array.from(this.sumSq, s => (this.count ? Math.sqrt(s / this.count) : 0)),
      gr: this.lim ? 20 * Math.log10(this.grMin) : 0,
    };
    this.peak.fill(0); this.sumSq.fill(0); this.count = 0; this.grMin = 1;
    return r;
  }
}
