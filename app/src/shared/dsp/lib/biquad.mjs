/**
 * RBJ "Audio EQ Cookbook" biquads, transposed direct form II, float64, one state pair per channel.
 * Coefficients are normalised by a0.
 */
export function coeffs(type, fs, f, q, db = 0) {
  const w = 2 * Math.PI * Math.min(f, fs * 0.49) / fs, cw = Math.cos(w), sw = Math.sin(w);
  const alpha = sw / (2 * q), A = Math.pow(10, db / 40);
  let b0, b1, b2, a0, a1, a2;
  switch (type) {
    case 'peak': b0 = 1 + alpha * A; b1 = -2 * cw; b2 = 1 - alpha * A; a0 = 1 + alpha / A; a1 = -2 * cw; a2 = 1 - alpha / A; break;
    case 'lp': b0 = (1 - cw) / 2; b1 = 1 - cw; b2 = (1 - cw) / 2; a0 = 1 + alpha; a1 = -2 * cw; a2 = 1 - alpha; break;
    case 'hp': b0 = (1 + cw) / 2; b1 = -(1 + cw); b2 = (1 + cw) / 2; a0 = 1 + alpha; a1 = -2 * cw; a2 = 1 - alpha; break;
    case 'bp': b0 = alpha; b1 = 0; b2 = -alpha; a0 = 1 + alpha; a1 = -2 * cw; a2 = 1 - alpha; break; // 0 dB peak gain
    default: throw new Error(`biquad type ${type}`);
  }
  return { b0: b0 / a0, b1: b1 / a0, b2: b2 / a0, a1: a1 / a0, a2: a2 / a0 };
}

export class Biquad {
  constructor(channels, c) { this.z1 = new Float64Array(channels); this.z2 = new Float64Array(channels); this.c = c; }
  set(c) { this.c = c; }
  reset() { this.z1.fill(0); this.z2.fill(0); }
  /** One sample on channel ch. */
  tick(x, ch) {
    const c = this.c, y = c.b0 * x + this.z1[ch];
    this.z1[ch] = c.b1 * x - c.a1 * y + this.z2[ch];
    this.z2[ch] = c.b2 * x - c.a2 * y;
    return y;
  }
}

/** Magnitude response (dB) of a coefficient set at frequency f (for the EQ curve and proofs). */
export function magDb(c, fs, f) {
  const w = 2 * Math.PI * f / fs;
  const cr = Math.cos(w), ci = -Math.sin(w), c2r = Math.cos(2 * w), c2i = -Math.sin(2 * w);
  const nr = c.b0 + c.b1 * cr + c.b2 * c2r, ni = c.b1 * ci + c.b2 * c2i;
  const dr = 1 + c.a1 * cr + c.a2 * c2r, di = c.a1 * ci + c.a2 * c2i;
  return 10 * Math.log10((nr * nr + ni * ni) / (dr * dr + di * di));
}
