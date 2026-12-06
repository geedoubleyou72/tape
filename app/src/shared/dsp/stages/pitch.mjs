/**
 * Pitch + Tape speed (D19 #1, E2 + E3). The one stage that changes length and pulls its own source.
 *
 *   r = 2^(st/12) (pitch ratio), s = speed, R = r·s.
 *   Pitch ≠ 0: a phase vocoder stretches the source by r into S (FFT 2048, synthesis hop 512, Hann/Hann,
 *     identity phase locking, phase reset on transients by spectral flux); then output n = S(n·R) through the
 *     windowed-sinc reader. S(τ) corresponds to source time τ/r, so output n = source time n·s, pitch × r.
 *   Pitch = 0: output n = source(n·s) through the sinc reader only (no PV, artifact-free tape speed).
 * Live ratio changes continue from the current position (smooth for preview; an export never changes).
 * A switch between the two modes rebuilds the stage (E15).
 * M13 (R16): an LFO on pitch.st forces the PV path and sets r per synthesis frame (hop 512) from the LFO at that
 * frame's output time τ_k = out0 + aPos_k / s (out0 = output frame the render started at, set by the core).
 * Output n then reads S at p(u), u = n·s source frames, by inverting the piecewise-linear frame map
 * (kHS <-> aPos_k), with the sinc cutoff for the local rate s·HS/Ha_k. Without the LFO: the M9 code, untouched.
 */
import { FFT } from '../lib/fft.mjs';
import { interp, cutoffFor, reach } from '../lib/resample.mjs';
import { modulated } from '../chain.mjs';

const N = 2048, HS = 512, NB = N / 2 + 1, OLA_NORM = 1 / 1.5, FLUX_RESET = 0.4, PULL = 4096;

/** Planar float64 window over an absolute index range [base, base + len). */
class Stream {
  constructor(ch, cap, base = 0) { this.ch = ch; this.cap = cap; this.base = base; this.len = 0; this.b = Array.from({ length: ch }, () => new Float64Array(cap)); }
  get end() { return this.base + this.len; }
  /** Forget everything before absolute index lo. */
  discard(lo) {
    const k = Math.min(lo - this.base, this.len);
    if (k <= 0) return;
    for (const a of this.b) { a.copyWithin(0, k, this.cap); a.fill(0, this.cap - k); }
    this.base += k; this.len -= k;
  }
  /** Make absolute indices up to hi (exclusive) addressable; new space is zero. */
  reserve(hi) {
    const need = hi - this.base;
    if (need <= this.cap) return;
    let cap = this.cap; while (cap < need) cap *= 2;
    this.b = this.b.map(a => { const n = new Float64Array(cap); n.set(a); return n; });
    this.cap = cap;
  }
}

export class PitchStage {
  constructor(chain, rate, channels) {
    this.ch = channels;
    this.modSt = modulated(chain, 'pitch');
    this.pv = chain.pitch.st !== 0 || this.modSt;
    this.mod = null; this.lup = 0; this.out0 = 0;
    this.u = 0; this.kr = 0; this.aRing = new Float64Array(64);
    this.tmp = Array.from({ length: channels }, () => new Float32Array(PULL));
    this.src = new Stream(channels, 1 << 16, this.pv ? -N : -64);
    this.src.len = this.pv ? N : 64; // zeros before the slice start
    this._set(chain);
    this.tau0 = 0; this.count = 0;
    if (this.pv) {
      this.fft = new FFT(N);
      this.win = new Float64Array(N);
      for (let i = 0; i < N; i++) this.win[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / N);
      this.S = new Stream(channels, 1 << 16, -N / 2);
      this.Sfinal = -N / 2;   // S is final below this absolute index
      this.k = 0;             // next synthesis frame
      this.aPos = 0;          // analysis centre accumulator (source frames)
      this.prevAc = 0;
      this.re = new Float64Array(N); this.im = new Float64Array(N);
      this.mag = Array.from({ length: channels }, () => new Float64Array(NB));
      this.prevMag = Array.from({ length: channels }, () => new Float64Array(NB));
      this.ana = Array.from({ length: channels }, () => new Float64Array(NB));
      this.prevAna = Array.from({ length: channels }, () => new Float64Array(NB));
      this.syn = Array.from({ length: channels }, () => new Float64Array(NB));
      this.peakOf = new Int32Array(NB);
      this.adv = new Float64Array(NB);
      this.peaks = new Int32Array(NB);
      this.sKeep = -N / 2;
      this.resets = 0;
    }
  }

  _set(c) {
    this.st = c.pitch.st;
    this.r = Math.pow(2, c.pitch.st / 12);
    this.s = c.pitch.speed;
    this.R = this.pv ? this.r * this.s : this.s;
    this.Ha = HS / this.r;
    this.c = cutoffFor(this.R);
    this.w = reach(this.c);
  }

  get latency() { return 0; }

  update(chain) {
    const ms = modulated(chain, 'pitch');
    if (ms !== this.modSt || ((chain.pitch.st !== 0) || ms) !== this.pv) return false;
    const tau = this.tau0 + this.count * this.R;
    this._set(chain);
    this.tau0 = tau; this.count = 0;
    return true;
  }

  /** Pull source until index hi (exclusive) is in this.src. srcPull(bufs, k) always returns k (zeros past the end). */
  _fillSrc(hi, srcPull, keepFrom) {
    if (hi <= this.src.end) return;
    if (hi - this.src.base > this.src.cap) this.src.discard(keepFrom); // compact only when out of room
    this.src.reserve(hi);
    while (this.src.end < hi) {
      const k = Math.min(PULL, hi - this.src.end);
      srcPull(this.tmp, k);
      const at = this.src.len;
      for (let c = 0; c < this.ch; c++) { const d = this.src.b[c], t = this.tmp[c]; for (let i = 0; i < k; i++) d[at + i] = t[i]; }
      this.src.len += k;
    }
  }

  /** One phase-vocoder frame: analysis centred at round(aPos), synthesis centred at k·HS, overlap-added into S. */
  _frame(srcPull) {
    if (this.modSt) { // r for this frame from the LFO at its output time (R16)
      const st = this.mod && this.mod.has('pitch.st') ? this.mod.value('pitch.st', this.out0 + this.aPos / this.s, this.st) : this.st;
      this.Ha = HS / Math.pow(2, st / 12);
      this.aRing[this.k & 63] = this.aPos;
    }
    const ac = Math.round(this.aPos), ha = this.k === 0 ? 0 : ac - this.prevAc;
    const lo = ac - N / 2;
    this._fillSrc(lo + N, srcPull, lo);
    const S = this.S, sc = this.k * HS - N / 2;
    if (sc + N - S.base > S.cap) S.discard(Math.min(sc, this.sKeep));
    S.reserve(sc + N);
    const re = this.re, im = this.im, win = this.win;
    // transient check across channels (spectral flux) needs magnitudes first
    let flux = 0, tot = 0;
    for (let c = 0; c < this.ch; c++) {
      const s = this.src.b[c], off = lo - this.src.base;
      for (let i = 0; i < N; i++) { re[i] = s[off + i] * win[i]; im[i] = 0; }
      this.fft.transform(re, im, false);
      const mag = this.mag[c], ana = this.ana[c], pm = this.prevMag[c];
      for (let b = 0; b < NB; b++) {
        const m = Math.hypot(re[b], im[b]);
        mag[b] = m; ana[b] = Math.atan2(im[b], re[b]);
        const d = m - pm[b]; if (d > 0) flux += d; tot += m;
      }
    }
    const reset = this.k === 0 || ha <= 0 || (tot > 1e-6 && flux / tot > FLUX_RESET);
    if (reset && this.k > 0) this.resets++;
    for (let c = 0; c < this.ch; c++) {
      const mag = this.mag[c], ana = this.ana[c], pa = this.prevAna[c], syn = this.syn[c];
      if (reset) syn.set(ana);
      else {
        // advance each bin by its instantaneous frequency
        const adv = this.adv;
        for (let b = 0; b < NB; b++) {
          const wb = 2 * Math.PI * b / N;
          let d = ana[b] - pa[b] - wb * ha;
          d -= 2 * Math.PI * Math.round(d / (2 * Math.PI));
          adv[b] = syn[b] + (wb + d / ha) * HS;
        }
        // identity phase locking: each bin follows its region's peak
        const pk = this.peakOf;
        let last = -1, np = 0;
        const peaks = this.peaks;
        for (let b = 0; b < NB; b++) {
          const m = mag[b];
          if ((b < 1 || m > mag[b - 1]) && (b < 2 || m > mag[b - 2]) && (b > NB - 2 || m >= mag[b + 1]) && (b > NB - 3 || m >= mag[b + 2])) peaks[np++] = b;
        }
        if (!np) peaks[np++] = 0;
        for (let p = 0; p < np; p++) {
          const from = p === 0 ? 0 : last + 1;
          let to = NB - 1;
          if (p + 1 < np) { // boundary at the lowest bin between this peak and the next
            let mi = peaks[p], mv = Infinity;
            for (let b = peaks[p]; b <= peaks[p + 1]; b++) if (mag[b] < mv) { mv = mag[b]; mi = b; }
            to = mi;
          }
          for (let b = from; b <= to; b++) pk[b] = peaks[p];
          last = to;
        }
        for (let b = 0; b < NB; b++) { const p = pk[b]; syn[b] = adv[p] + (ana[b] - ana[p]); }
        for (let b = 0; b < NB; b++) syn[b] -= 2 * Math.PI * Math.round(syn[b] / (2 * Math.PI));
      }
      // resynthesis
      for (let b = 0; b < NB; b++) { re[b] = mag[b] * Math.cos(syn[b]); im[b] = mag[b] * Math.sin(syn[b]); }
      im[0] = 0; im[N / 2] = 0;
      for (let b = 1; b < N / 2; b++) { re[N - b] = re[b]; im[N - b] = -im[b]; }
      this.fft.transform(re, im, true);
      const out = S.b[c], o = sc - S.base, g = OLA_NORM / N;
      for (let i = 0; i < N; i++) out[o + i] += re[i] * win[i] * g;
      pa.set(ana);
      this.prevMag[c].set(mag);
    }
    S.len = Math.max(S.len, sc + N - S.base);
    this.prevAc = ac;
    this.k++;
    this.aPos += this.Ha;
    this.Sfinal = this.k * HS - N / 2; // frame k (next) starts here
  }

  /** Write n output frames into x (planar float64). */
  produce(x, n, srcPull) {
    if (this.modSt) { this._produceMod(x, n, srcPull); return; }
    const ch = this.ch, c = this.c, w = this.w;
    for (let i = 0; i < n; i++) {
      const tau = this.tau0 + this.count * this.R;
      const need = Math.floor(tau) + w + 1;
      if (this.pv) {
        while (this.Sfinal < need) this._frame(srcPull);
        this.sKeep = Math.floor(tau) - w - 2;
        const S = this.S;
        for (let k = 0; k < ch; k++) x[k][i] = interp(S.b[k], S.base, Math.min(S.len, this.Sfinal - S.base), tau, c);
      } else {
        this._fillSrc(need, srcPull, Math.floor(tau) - w - 2);
        const s = this.src;
        for (let k = 0; k < ch; k++) x[k][i] = interp(s.b[k], s.base, s.len, tau, c);
      }
      this.count++;
    }
  }
  /** produce() with an LFO on pitch.st: read S through the per-frame map (see header). */
  _produceMod(x, n, srcPull) {
    const ch = this.ch, ring = this.aRing, S = this.S;
    for (let i = 0; i < n; i++) {
      const u = this.u;
      while (this.k < 2 || ring[(this.k - 1) & 63] <= u) this._frame(srcPull);
      while (this.kr + 2 < this.k && ring[(this.kr + 1) & 63] <= u) this.kr++;
      const a0 = ring[this.kr & 63], a1 = ring[(this.kr + 1) & 63];
      const p = this.kr * HS + (u - a0) / (a1 - a0) * HS;
      const c = cutoffFor(this.s * HS / (a1 - a0)), w = reach(c);
      while (this.Sfinal < Math.floor(p) + w + 1) this._frame(srcPull);
      this.sKeep = Math.floor(p) - w - 2;
      for (let k = 0; k < ch; k++) x[k][i] = interp(S.b[k], S.base, Math.min(S.len, this.Sfinal - S.base), p, c);
      this.u = u + this.s;
      this.count++;
    }
  }
}
