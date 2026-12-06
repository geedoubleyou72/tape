/**
 * One-pole parameter smoother (E15: 20 ms on gains/mixes/EQ). State is per-sample, so the result does not
 * depend on how the host splits blocks. Starts AT the target (no ramp when a slice begins).
 */
export class Smoother {
  constructor(rate, target, ms = 20) {
    this.a = 1 - Math.exp(-1 / (ms * 0.001 * rate));
    this.v = target;
    this.t = target;
  }
  set(target) { this.t = target; }
  get settled() { return this.v === this.t; }
  /** Next value (snaps exactly onto the target once within 1e-9). */
  next() {
    if (this.v === this.t) return this.v;
    this.v += (this.t - this.v) * this.a;
    if (Math.abs(this.t - this.v) < 1e-9) this.v = this.t;
    return this.v;
  }
}
