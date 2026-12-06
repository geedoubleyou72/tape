/**
 * Voice engine = Robot pitch + Formant on ONE STFT (docs/M12-ARCH.md R1/R8). N 2048, hop 256 (overlap 8), Hann
 * analysis + Hann synthesis, frames on the absolute stage-time grid (block-split independent), latency N.
 * Per frame: cepstral envelope E of the mono mix (lifter 3 ms; R8 said 1 ms, which smoothed
 * over 1 kHz and could not move F1 apart from F2 — measured in tools/m13-proof.mjs), then every channel's spectrum X is reshaped to
 * X · E(k/α) / E(k), α = 2^(formant/12): vowel peaks move by α, the harmonics (the note) stay where they are.
 * Robot pitch (M14) = TD-PSOLA, not the R8 peak-locked STFT shift (M14 tuning pass: the STFT kept the voice's
 * within-frame swoops, the gate measured the held note warbling 20–40 cents; see STATE.md session 14). Grains = the
 * voice's own periods (Hann, half-width ≤ one in-period ÷ α and ≤ the out-mark spacing), laid one TARGET period apart
 * (lib/tunecurve.mjs buildMarks, precomputed from τ = 0 -> seek-proof). Formant: each grain is read α× faster
 * (α = 2^(shift/12)), so the vowel moves and the note doesn't. Unvoiced / no track yet (R19): in marks 1:1 = the input.
 * Latency LAT_TUNE (4096) while Robot pitch is on; 2048 otherwise.
 * Robot pitch off -> the M13 STFT Formant path below, untouched (Formant-only renders stay bit-identical).
 * Formant 0 with no LFO on it and ρ = 1 = straight resynthesis (perfect reconstruction, delayed by N).
 * LFO target formant.shift: evaluated per frame at the frame centre, τ = centre − lup (R16).
 */
import { FFT } from '../lib/fft.mjs';
import { Smoother } from '../lib/smooth.mjs';
import { buildTuneCurve, buildMarks } from '../lib/tunecurve.mjs';

export const N = 2048, HOP = 256, LAT_TUNE = 4096;
const PR = 16384, PMASK = PR - 1;   // PSOLA rings (in + out), ≥ LAT_TUNE + the widest grain reach
const MASK_IN = N - 1, OUT = 2 * N, MASK_OUT = OUT - 1, NH = N / 2;

const WIN = (() => { const w = new Float64Array(N); for (let i = 0; i < N; i++) w[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / N); return w; })();
const OLA = (() => { let s = 0; for (let k = 0; k < N / HOP; k++) s += WIN[k * HOP] ** 2; return s; })(); // Σ w² over the overlaps (= 3)

export class VoiceStage {
  constructor(chain, rate, channels, opts = {}) {
    this.rate = rate; this.ch = channels;
    this.track = opts.track || null; this.pitchBuilt = !!opts.pitch; this.outFrames = opts.outFrames || 0;
    this.chain = chain; this.curve = null; this.marks = null; this.gk = -1;
    this.tuneOn = chain.robot.on && chain.robot.tune.on && chain.robot.tune.strength > 0;
    this.pin = Array.from({ length: channels }, () => new Float64Array(PR));
    this.pout = Array.from({ length: channels }, () => new Float64Array(PR));
    this.shift = new Smoother(rate, chain.robot.formant.shift);
    this.formOn = chain.robot.on && chain.robot.formant.on;
    this.fft = new FFT(N);
    this.inR = Array.from({ length: channels }, () => new Float64Array(N));
    this.outR = Array.from({ length: channels }, () => new Float64Array(OUT));
    this.xr = Array.from({ length: channels }, () => new Float64Array(N));
    this.xi = Array.from({ length: channels }, () => new Float64Array(N));
    this.er = new Float64Array(N); this.ei = new Float64Array(N);
    this.logE = new Float64Array(NH + 1);
    this.gain = new Float64Array(NH + 1);
    this.nc = Math.max(4, Math.round(0.003 * rate)); // lifter: quefrencies below 3 ms (1 ms per R8 blurred F1/F2 together; M14 may adapt it to the track)
    this.mod = null; this.lup = 0;
  }
  get latency() { return this.tuneOn ? LAT_TUNE : N; }
  update(chain, opts = {}) {
    this.shift.set(chain.robot.formant.shift);
    this.formOn = chain.robot.on && chain.robot.formant.on;
    const tuneOn = chain.robot.on && chain.robot.tune.on && chain.robot.tune.strength > 0;
    if (tuneOn !== this.tuneOn) return false;          // engine + latency change -> rebuild (E15)
    this.chain = chain; this.curve = null; this.marks = null; this.gk = -1;
    if ('track' in opts) this.track = opts.track || null;
    if ('pitch' in opts) this.pitchBuilt = !!opts.pitch;
    if (opts.outFrames) this.outFrames = opts.outFrames;
    return true;
  }
  /** A track that arrived after Play (R19): engages from the next grain. */
  setTrack(track) { this.track = track || null; this.curve = null; this.marks = null; this.gk = -1; }
  _marks() {
    if (!this.marks) {
      this.curve = buildTuneCurve(this.track, this.chain, { rate: this.rate, outFrames: this.outFrames || 1, pitch: this.pitchBuilt, mod: this.mod });
      this.marks = buildMarks(this.curve, this.rate, Math.max(1, this.outFrames));
    }
    return this.marks;
  }
  /** Cepstral log-envelope of the mono mix of the current frame spectra into this.logE[0..N/2]. */
  _envelope() {
    const ch = this.ch, er = this.er, ei = this.ei, g = 1 / ch;
    for (let k = 0; k < N; k++) {
      let re = 0, im = 0; for (let c = 0; c < ch; c++) { re += this.xr[c][k]; im += this.xi[c][k]; }
      re *= g; im *= g;
      er[k] = Math.log(Math.max(Math.hypot(re, im), 1e-9)); ei[k] = 0;
    }
    this.fft.transform(er, ei, true);             // real cepstrum × N
    const nc = this.nc;
    for (let q = 0; q < N; q++) {
      const keep = q < nc || q > N - nc;
      er[q] = keep ? er[q] / N : 0; ei[q] = 0;
    }
    this.fft.transform(er, ei, false);            // smoothed log magnitude
    for (let k = 0; k <= NH; k++) this.logE[k] = er[k];
  }
  /** One frame covering stage times [T1 − N, T1). */
  _frame(T1) {
    const ch = this.ch, fft = this.fft;
    for (let c = 0; c < ch; c++) {
      const r = this.xr[c], im = this.xi[c], src = this.inR[c];
      for (let j = 0; j < N; j++) { r[j] = src[(T1 - N + j) & MASK_IN] * WIN[j]; im[j] = 0; }
      fft.transform(r, im, false);
    }
    let shift = this.formOn ? this.shift.v : 0;
    const M = this.mod;
    if (this.formOn && M && M.has('formant.shift')) shift = M.value('formant.shift', T1 - NH - this.lup, shift);
    if (shift !== 0) {
      this._envelope();
      const a = Math.pow(2, shift / 12), L = this.logE, G = this.gain;
      for (let k = 0; k <= NH; k++) {
        const s = k / a, i = Math.floor(s);
        const ls = i >= NH ? L[NH] : L[i] + (L[i + 1] - L[i]) * (s - i);
        G[k] = Math.exp(ls - L[k]);
      }
      for (let c = 0; c < ch; c++) {
        const r = this.xr[c], im = this.xi[c];
        for (let k = 0; k <= NH; k++) { r[k] *= G[k]; im[k] *= G[k]; }
        for (let k = 1; k < NH; k++) { r[N - k] = r[k]; im[N - k] = -im[k]; }
        im[0] = 0; im[NH] = 0;
      }
    }
    const g = 1 / (N * OLA);
    for (let c = 0; c < ch; c++) {
      const r = this.xr[c], im = this.xi[c], out = this.outR[c];
      fft.transform(r, im, true);
      for (let j = 0; j < N; j++) out[(T1 - N + j) & MASK_OUT] += r[j] * WIN[j] * g;
    }
  }
  /** Hermite read of PSOLA input ring at fractional stage time s. */
  _rd(buf, s) {
    const i = Math.floor(s), f = s - i;
    if (f === 0) return buf[i & PMASK];
    const y0 = buf[(i - 1) & PMASK], y1 = buf[i & PMASK], y2 = buf[(i + 1) & PMASK], y3 = buf[(i + 2) & PMASK];
    const c1 = 0.5 * (y2 - y0), c2 = y0 - 2.5 * y1 + 2 * y2 - 0.5 * y3, c3 = 0.5 * (y3 - y0) + 1.5 * (y1 - y2);
    return ((c3 * f + c2) * f + c1) * f + y1;
  }
  /** Grain g of the marks into the out ring (stage times = τ + lup). */
  _grain(g) {
    const M = this.marks, lup = this.lup, k = M.src[g], ip = M.inPos[k], op = M.oPos[g];
    let shift = this.formOn ? this.chain.robot.formant.shift : 0;
    if (this.formOn && this.mod && this.mod.has('formant.shift')) shift = this.mod.value('formant.shift', op, shift);
    const a = Math.pow(2, shift / 12);
    const pinL = k > 0 ? ip - M.inPos[k - 1] : M.inPos[k + 1] - ip, pinR = k + 1 < M.inPos.length ? M.inPos[k + 1] - ip : pinL;
    const oL = g > 0 ? op - M.oPos[g - 1] : pinL, oR = g + 1 < M.oPos.length ? M.oPos[g + 1] - op : pinR;
    const hL = Math.min(oL, pinL / a), hR = Math.min(oR, pinR / a);
    const n0 = Math.ceil(op - hL + 1e-9), n1 = Math.floor(op + hR - 1e-9), ch = this.ch;
    const c = M.oV[g] && M.inV[k] ? this._align(ip + lup, pinL, pinR, k) : ip + lup;
    for (let nn = n0; nn <= n1; nn++) {
      const u = nn - op, w = u < 0 ? 0.5 + 0.5 * Math.cos(Math.PI * u / hL) : 0.5 + 0.5 * Math.cos(Math.PI * u / hR);
      const s = c + u * a, o = (nn + lup) & PMASK;
      for (let c = 0; c < ch; c++) this.pout[c][o] += this._rd(this.pin[c], s) * w;
    }
  }
  /** Mono input at integer stage time. */
  _m(i) { let v = 0; for (let c = 0; c < this.ch; c++) v += this.pin[c][i & PMASK]; return v; }
  /**
   * Source centre for a voiced grain at in mark ip (stage time): the shift δ ∈ ±⅓ period whose waveform best matches
   * the previous voiced grain's (normalised cross-correlation over one period, parabolic to a fraction of a frame).
   * Same in mark as last time (a repeat) -> same δ. First grain of a voiced run -> δ = 0.
   */
  _align(ip, pinL, pinR, k) {
    const P = 0.5 * (pinL + pinR), D = Math.max(1, Math.floor(P / 3)), L = Math.max(24, Math.min(1024, Math.round(P))), h = L >> 1;
    let c = ip;
    if (this.prevK === k) c = ip + this.prevD;
    else if (this.prevC != null && ip - this.prevC < 2.5 * P && ip > this.prevC) {
      const r0 = Math.round(this.prevC), b0 = Math.round(ip);
      let e1 = 0; for (let j = -h; j < h; j++) { const v = this._m(r0 + j); e1 += v * v; }
      const sc = new Float64Array(2 * D + 3);
      for (let d = -D - 1; d <= D + 1; d++) {
        let s = 0, e2 = 0;
        for (let j = -h; j < h; j++) { const a = this._m(r0 + j), b = this._m(b0 + d + j); s += a * b; e2 += b * b; }
        sc[d + D + 1] = s / Math.sqrt(e1 * e2 + 1e-30);
      }
      let bi = 1; for (let i = 2; i <= 2 * D + 1; i++) if (sc[i] > sc[bi]) bi = i;
      const y0 = sc[bi - 1], y1 = sc[bi], y2 = sc[bi + 1], den = y0 - 2 * y1 + y2, p = den < 0 ? Math.max(-0.5, Math.min(0.5, 0.5 * (y0 - y2) / den)) : 0;
      c = b0 + (bi - D - 1) + p;
    }
    this.prevK = k; this.prevD = c - ip; this.prevC = c;
    return c;
  }
  /** Robot pitch path: buffer input, lay every grain whose input is complete, emit LAT_TUNE frames late. */
  _psola(x, n, t) {
    const ch = this.ch, M = this._marks(), lup = this.lup;
    if (this.gk < 0) {                                   // first block (or after a rebuild/seek): skip grains already past
      let g = 0; while (g < M.oPos.length && M.inPos[M.src[g]] + lup < t) g++;
      this.gk = g; this.prevC = null; this.prevK = -1; this.prevD = 0;
    }
    for (let i = 0; i < n; i++) {
      const T = t + i;
      for (let c = 0; c < ch; c++) this.pin[c][T & PMASK] = x[c][i];
      // grain g is ready once its input reaches past in mark + its right half-period (+2 for the Hermite read)
      while (this.gk < M.oPos.length) {
        const k = M.src[this.gk], ip = M.inPos[k], pinR = k + 1 < M.inPos.length ? M.inPos[k + 1] - ip : PR;
        if (ip + lup + Math.min(pinR, 1024) * 1.9 + 4 > T) break;    // grain reach + ⅓-period search + half segment
        this._grain(this.gk++);
      }
      const o = (T - LAT_TUNE) & PMASK;
      for (let c = 0; c < ch; c++) { x[c][i] = this.pout[c][o]; this.pout[c][o] = 0; }
    }
  }
  process(x, n, t) {
    if (this.tuneOn) { this._psola(x, n, t); return; }
    const ch = this.ch;
    for (let i = 0; i < n; i++) {
      const T = t + i;
      for (let c = 0; c < ch; c++) this.inR[c][T & MASK_IN] = x[c][i];
      this.shift.next();
      if (((T + 1) & (HOP - 1)) === 0) this._frame(T + 1);
      const o = (T - N) & MASK_OUT;
      for (let c = 0; c < ch; c++) { const out = this.outR[c]; x[c][i] = out[o]; out[o] = 0; }
    }
  }
}
