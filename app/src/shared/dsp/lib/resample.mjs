/**
 * Windowed-sinc interpolation (E3): 32 taps at full band, Kaiser β 8.6, prototype tabled at 256 phases per
 * sample with linear interpolation between phases. For a read ratio R > 1 (decimating) the kernel widens by R
 * and its cutoff drops to 1/R (anti-aliasing), so taps = 32·R.
 */
export const HALF = 16;          // half-width in prototype samples
const PH = 256;                  // phases per sample
const BETA = 8.6;

function i0(x) { // modified Bessel function of the first kind, order 0 (series)
  let s = 1, t = 1;
  for (let k = 1; k < 50; k++) { t *= (x / (2 * k)) * (x / (2 * k)); s += t; if (t < 1e-12 * s) break; }
  return s;
}

const TABLE = (() => {
  const n = HALF * PH, t = new Float64Array(n + 2), i0b = i0(BETA);
  for (let i = 0; i <= n; i++) {
    const u = i / PH, r = u / HALF;
    const sinc = u === 0 ? 1 : Math.sin(Math.PI * u) / (Math.PI * u);
    t[i] = sinc * i0(BETA * Math.sqrt(Math.max(0, 1 - r * r))) / i0b;
  }
  return t;
})();

/** Prototype h0(u), |u| < HALF. */
function h0(u) {
  const a = (u < 0 ? -u : u) * PH;
  const i = a | 0;
  if (i >= HALF * PH) return 0;
  const f = a - i;
  return TABLE[i] + (TABLE[i + 1] - TABLE[i]) * f;
}

/** Cutoff for a read ratio R (source samples advanced per output sample), with a 3% guard band below Nyquist. */
export const cutoffFor = R => (R > 1 ? 0.97 / R : 0.97);
/** Half-width in source samples for cutoff c. */
export const reach = c => Math.ceil(HALF / c) + 1;

/**
 * Interpolate buf at absolute position tau. buf[k] holds absolute sample base + k; indices outside
 * [base, base + len) read as 0. c = cutoff (cutoffFor(R)).
 */
export function interp(buf, base, len, tau, c) {
  const w = HALF / c;
  let j0 = Math.ceil(tau - w), j1 = Math.floor(tau + w);
  if (j0 < base) j0 = base;
  if (j1 > base + len - 1) j1 = base + len - 1;
  let s = 0;
  for (let j = j0; j <= j1; j++) s += buf[j - base] * h0(c * (tau - j));
  return s * c;
}
