/** Circular delay line (float64) with integer and 4-point Hermite fractional reads. One per channel. */
export class DelayLine {
  constructor(size) {
    this.n = 1 << Math.ceil(Math.log2(Math.max(4, size + 4)));
    this.mask = this.n - 1;
    this.b = new Float64Array(this.n);
    this.w = 0;
  }
  write(v) { this.b[this.w] = v; this.w = (this.w + 1) & this.mask; }
  /** Sample written d writes ago (d >= 1 = the last one written). */
  at(d) { return this.b[(this.w - d) & this.mask]; }
  /** Fractional delay d >= 2 samples, Hermite interpolation. */
  frac(d) {
    const i = Math.floor(d), f = d - i, m = this.mask, b = this.b, w = this.w;
    const y0 = b[(w - i + 1) & m], y1 = b[(w - i) & m], y2 = b[(w - i - 1) & m], y3 = b[(w - i - 2) & m];
    const c1 = 0.5 * (y2 - y0), c2 = y0 - 2.5 * y1 + 2 * y2 - 0.5 * y3, c3 = 0.5 * (y3 - y0) + 1.5 * (y1 - y2);
    return ((c3 * f + c2) * f + c1) * f + y1;
  }
}
