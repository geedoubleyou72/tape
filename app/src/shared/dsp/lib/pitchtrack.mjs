/**
 * Pitch tracker for Robot pitch + Vocoder "Follow voice" (docs/M12-ARCH.md R4) — offline pYIN-lite.
 *   mono mix -> zero-phase HP 60 Hz + LP 1.2 kHz (analysis only, forward-backward: no time shift)
 *   -> YIN CMNDF per hop (window W = 1024 @ 48 k, lags up to fs/55, correlation by FFT)
 *   -> up to 8 candidates per hop (local minima, parabolic), pYIN threshold weights (Beta(2,18) over 0.01..1, pa 0.01)
 *   -> Viterbi over 10-cent bins 55–1000 Hz × {voiced, unvoiced} (pYIN mirrored states), max ±1 semitone per hop,
 *      voicing stays with p 0.99.
 * Output per hop h (source frame h·HOP from the slice start = the centre of that hop's window):
 *   f0[h] Hz (0 = unvoiced), conf[h] = voiced probability Σp, silent[h] = window below −70 dBFS.
 * Pure function of the samples (no state, no Math.random) -> identical in main, the worker and the proofs.
 */
import { FFT } from './fft.mjs';
import { coeffs } from './biquad.mjs';

export const TRACK_V = 1;           // bump when the output for the same bytes changes (cache key, R5)
export const HOP = 256;
export const FMIN = 55, FMAX = 1000;
const CENTS = 10, B = Math.floor(1200 * Math.log2(FMAX / FMIN) / CENTS) + 1; // 503 pitch bins
const JUMP = 10;                    // ±1 semitone per hop
const STAY = Math.log(0.99), SWITCH = Math.log(0.01), PA = 0.01, NCAND = 8, SILENT_DB = -70;

const binOf = f => Math.round(1200 * Math.log2(f / FMIN) / CENTS);
export const binHz = b => FMIN * Math.pow(2, b * CENTS / 1200);

/** pYIN threshold prior: Beta(2,18) at s = 0.01..1.00, normalised. */
const THR = (() => {
  const s = [], p = []; let sum = 0;
  for (let i = 1; i <= 100; i++) { const x = i / 100, v = x * Math.pow(1 - x, 17); s.push(x); p.push(v); sum += v; }
  return { s, p: p.map(v => v / sum) };
})();
/** log triangular transition weights for d = −JUMP..JUMP. */
const LTRI = (() => {
  const w = []; let sum = 0;
  for (let d = -JUMP; d <= JUMP; d++) { const v = JUMP + 1 - Math.abs(d); w.push(v); sum += v; }
  return Float64Array.from(w, v => Math.log(v / sum));
})();

/** Zero-phase biquad (forward, then backward) in place. */
function filtfilt(x, c) {
  for (let pass = 0; pass < 2; pass++) {
    let z1 = 0, z2 = 0;
    const n = x.length;
    for (let k = 0; k < n; k++) {
      const i = pass ? n - 1 - k : k, v = x[i], y = c.b0 * v + z1;
      z1 = c.b1 * v - c.a1 * y + z2; z2 = c.b2 * v - c.a2 * y; x[i] = y;
    }
  }
}

/**
 * chans: Float32Array|Float64Array per channel · rate · opts { start, end } (source frames, default whole).
 * Returns { v, rate, hop, start, f0: Float32Array, conf: Float32Array, silent: Uint8Array, stats }.
 */
export function trackPitch(chans, rate, opts = {}) {
  const len = chans[0].length, start = Math.max(0, opts.start | 0), end = Math.min(len, opts.end == null ? len : opts.end | 0);
  const n = Math.max(0, end - start), ch = chans.length;
  const raw = new Float64Array(n);
  for (let i = 0; i < n; i++) { let s = 0; for (let c = 0; c < ch; c++) s += chans[c][start + i]; raw[i] = s / ch; }
  const x = Float64Array.from(raw);
  filtfilt(x, coeffs('hp', rate, 60, Math.SQRT1_2));
  filtfilt(x, coeffs('lp', rate, 1200, Math.SQRT1_2));

  const W = Math.round(1024 * rate / 48000), tMax = Math.ceil(rate / FMIN) + 1, tMin = Math.max(2, Math.floor(rate / FMAX) - 1);
  let NF = 1; while (NF < W + tMax + 1) NF <<= 1;
  const fft = new FFT(NF);
  const ar = new Float64Array(NF), ai = new Float64Array(NF), br = new Float64Array(NF), bi = new Float64Array(NF);
  const L = W + tMax, seg = new Float64Array(L), pre = new Float64Array(L + 1), dp = new Float64Array(tMax + 2);
  const hops = n > 0 ? Math.floor((n - 1) / HOP) + 1 : 0;
  const silentTh = Math.pow(10, SILENT_DB / 20);
  const f0 = new Float32Array(hops), conf = new Float32Array(hops), silent = new Uint8Array(hops);
  const cF = new Float64Array(hops * NCAND), cP = new Float64Array(hops * NCAND), cN = new Uint8Array(hops);

  for (let h = 0; h < hops; h++) {
    const c0 = h * HOP, s0 = c0 - (L >> 1);
    let e = 0;
    for (let j = 0; j < L; j++) { const i = s0 + j; seg[j] = i >= 0 && i < n ? x[i] : 0; const r = i >= 0 && i < n ? raw[i] : 0; e += r * r; }
    if (Math.sqrt(e / L) < silentTh) { silent[h] = 1; continue; }
    pre[0] = 0; for (let j = 0; j < L; j++) pre[j + 1] = pre[j] + seg[j] * seg[j];
    for (let j = 0; j < NF; j++) { ar[j] = j < W ? seg[j] : 0; ai[j] = 0; br[j] = j < L ? seg[j] : 0; bi[j] = 0; }
    fft.transform(ar, ai, false); fft.transform(br, bi, false);
    for (let k = 0; k < NF; k++) { // conj(A)·B -> Σ a[j] b[j+τ]
      const re = ar[k] * br[k] + ai[k] * bi[k], im = ar[k] * bi[k] - ai[k] * br[k];
      ar[k] = re; ai[k] = im;
    }
    fft.transform(ar, ai, true);
    const e0 = pre[W];
    dp[0] = 1; let run = 0;
    for (let t = 1; t <= tMax; t++) {
      const d = Math.max(0, e0 + (pre[t + W] - pre[t]) - 2 * ar[t] / NF);
      run += d; dp[t] = run > 0 ? d * t / run : 1;
    }
    // local minima of d' in [tMin, tMax − 1], parabolic refinement
    const mins = [];
    for (let t = Math.max(tMin, 2); t < tMax; t++) {
      if (dp[t] < dp[t - 1] && dp[t] <= dp[t + 1]) {
        const a = dp[t - 1], b = dp[t], c = dp[t + 1], den = a - 2 * b + c;
        const p = den > 0 ? 0.5 * (a - c) / den : 0;
        mins.push({ tau: t + p, v: b - 0.25 * (a - c) * p, pr: 0 });
      }
    }
    if (!mins.length) continue;
    let gi = 0; for (let i = 1; i < mins.length; i++) if (mins[i].v < mins[gi].v) gi = i;
    for (let k = 0; k < THR.s.length; k++) {
      const s = THR.s[k]; let hit = -1;
      for (let i = 0; i < mins.length; i++) if (mins[i].v < s) { hit = i; break; }
      if (hit >= 0) mins[hit].pr += THR.p[k]; else mins[gi].pr += THR.p[k] * PA;
    }
    const keep = mins.filter(m => m.pr > 0 && rate / m.tau >= FMIN && rate / m.tau <= FMAX).sort((a, b) => b.pr - a.pr || a.tau - b.tau).slice(0, NCAND);
    cN[h] = keep.length;
    let sp = 0;
    keep.forEach((m, i) => { cF[h * NCAND + i] = rate / m.tau; cP[h * NCAND + i] = m.pr; sp += m.pr; });
    conf[h] = Math.min(1, sp);
  }

  // Viterbi: states 0..B−1 voiced, B..2B−1 unvoiced (same pitch bin)
  const NEG = -1e300, LOGFLOOR = Math.log(1e-30);
  let dv = new Float64Array(B), du = new Float64Array(B), nv = new Float64Array(B), nu = new Float64Array(B);
  const back = new Int8Array(hops * 2 * B);      // (d + JUMP) * 2 + fromVoiced
  const obsV = new Float64Array(B);
  const fillObs = h => {
    obsV.fill(LOGFLOOR);
    const pv = conf[h], lu = Math.log(Math.max((1 - pv) / B, 1e-30));
    const acc = new Float64Array(B);
    for (let i = 0; i < cN[h]; i++) { const b = binOf(cF[h * NCAND + i]); if (b >= 0 && b < B) acc[b] += cP[h * NCAND + i]; }
    for (let b = 0; b < B; b++) if (acc[b] > 0) obsV[b] = Math.log(acc[b]);
    return lu;
  };
  if (hops) {
    const lu = fillObs(0), l0 = Math.log(1 / (2 * B));
    for (let b = 0; b < B; b++) { dv[b] = l0 + obsV[b]; du[b] = l0 + lu; }
  }
  for (let h = 1; h < hops; h++) {
    const lu = fillObs(h), base = h * 2 * B;
    for (let b = 0; b < B; b++) {
      let bvV = NEG, bvD = 0, buV = NEG, buD = 0;   // best from voiced / from unvoiced, over d
      for (let d = -JUMP; d <= JUMP; d++) {
        const s = b + d; if (s < 0 || s >= B) continue;
        const t = LTRI[d + JUMP];
        if (dv[s] + t > bvV) { bvV = dv[s] + t; bvD = d; }
        if (du[s] + t > buV) { buV = du[s] + t; buD = d; }
      }
      // into voiced b
      if (bvV + STAY >= buV + SWITCH) { nv[b] = bvV + STAY + obsV[b]; back[base + b] = (bvD + JUMP) * 2 + 1; }
      else { nv[b] = buV + SWITCH + obsV[b]; back[base + b] = (buD + JUMP) * 2; }
      // into unvoiced b
      if (buV + STAY >= bvV + SWITCH) { nu[b] = buV + STAY + lu; back[base + B + b] = (buD + JUMP) * 2; }
      else { nu[b] = bvV + SWITCH + lu; back[base + B + b] = (bvD + JUMP) * 2 + 1; }
    }
    [dv, nv] = [nv, dv]; [du, nu] = [nu, du];
    // renormalise (keeps magnitudes small; argmax unchanged)
    let m = NEG; for (let b = 0; b < B; b++) { if (dv[b] > m) m = dv[b]; if (du[b] > m) m = du[b]; }
    for (let b = 0; b < B; b++) { dv[b] -= m; du[b] -= m; }
  }
  const when = new Float64Array(hops);
  if (hops) {
    let sb = 0, sv = 1, m = NEG;
    for (let b = 0; b < B; b++) { if (dv[b] > m) { m = dv[b]; sb = b; sv = 1; } if (du[b] > m) { m = du[b]; sb = b; sv = 0; } }
    for (let h = hops - 1; h >= 0; h--) {
      if (sv && !silent[h]) {
        // exact frequency: the candidate nearest the path bin (within 1 semitone), else the bin centre
        let best = binHz(sb), bd = JUMP + 1;
        for (let i = 0; i < cN[h]; i++) { const d = Math.abs(binOf(cF[h * NCAND + i]) - sb); if (d < bd) { bd = d; best = cF[h * NCAND + i]; } }
        f0[h] = best;
        // YIN at lag τ compares [s0, s0 + W) with [s0 + τ, s0 + τ + W): its centre is s0 + (W + τ)/2, not the hop centre
        when[h] = h * HOP - (L >> 1) + (W + rate / best) / 2;
      }
      if (h === 0) break;
      const code = back[h * 2 * B + (sv ? 0 : B) + sb];
      sb += (code >> 1) - JUMP; sv = code & 1; // source bin = b + d
    }
  }
  retime(f0, when);
  let voiced = 0, sil = 0; for (let h = 0; h < hops; h++) { if (f0[h] > 0) voiced++; if (silent[h]) sil++; }
  const loud = hops - sil;
  return {
    v: TRACK_V, rate, hop: HOP, start, f0, conf, silent,
    stats: { hops, voiced, silent: sil, unvoicedPct: loud ? Math.round(100 * (loud - voiced) / loud) : 0 },
  };
}

/**
 * Put each voiced run back on the hop grid: estimate h was measured at time when[h] (a few ms before the hop centre for
 * low voices); f0 at the hop centre = log-linear between the two estimates around it, inside the same run only.
 */
function retime(f0, when) {
  const n = f0.length, src = Float64Array.from(f0);
  let h = 0;
  while (h < n) {
    if (!(src[h] > 0)) { h++; continue; }
    let e = h; while (e + 1 < n && src[e + 1] > 0) e++;
    let k = h;
    for (let j = h; j <= e; j++) {
      const c = j * HOP;
      while (k + 1 <= e && when[k + 1] <= c) k++;
      if (when[k] > c || k === e) { f0[j] = src[k]; continue; }   // before the first estimate / after the last: hold
      const t = (c - when[k]) / (when[k + 1] - when[k]);
      f0[j] = src[k] * Math.pow(src[k + 1] / src[k], t);
    }
    h = e + 1;
  }
}

/** f0 (Hz, 0 = unvoiced) at a fractional hop position, linear between voiced neighbours (for the tune curve). */
export function f0At(track, hopPos) {
  const f = track.f0, i = Math.floor(hopPos);
  if (i < 0 || i >= f.length) return 0;
  const a = f[i], b = i + 1 < f.length ? f[i + 1] : 0, fr = hopPos - i;
  if (a > 0 && b > 0) return a * Math.pow(b / a, fr);
  return fr < 0.5 ? a : b;
}
