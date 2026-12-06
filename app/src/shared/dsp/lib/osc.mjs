/**
 * Band-limited oscillators (docs/M12-ARCH.md R10/R11): PolyBLEP saw, square and pulse, phase in cycles [0, 1).
 * Stateless per sample: the caller owns the phase (R12: it accumulates from the slice start, so a swept frequency
 * stays deterministic in both hosts). dt = f / fs, 0 < dt < 0.5.
 */

/** PolyBLEP residual at phase p for step size dt (2-sample correction around a unit discontinuity at p = 0). */
export function blep(p, dt) {
  if (p < dt) { const t = p / dt; return t + t - t * t - 1; }
  if (p > 1 - dt) { const t = (p - 1) / dt; return t * t + t + t + 1; }
  return 0;
}

/** Rising saw −1…+1, drop at p = 0. */
export const saw = (p, dt) => 2 * p - 1 - blep(p, dt);

/** Pulse with duty d (+1 for p < d), DC removed. d = 0.5 is the square. */
export function pulse(p, dt, d = 0.5) {
  let q = p - d; if (q < 0) q += 1;
  return (p < d ? 1 : -1) + blep(p, dt) - blep(q, dt) - (2 * d - 1);
}

export const square = (p, dt) => pulse(p, dt, 0.5);
