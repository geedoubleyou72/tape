/**
 * Resonator (A4.2, docs/M12-ARCH.md R11): feedback comb tuned to a note (C2–C6) or Hz (40–4000). Loop:
 *   y = x + fb · LP(y[n − D]),  LP = one-pole (a = 0.9·Damping), D = fs/f − (LP phase delay at f)
 * so the peak lands on the note; read with the existing Hermite DelayLine.frac. Wet × (1 − fb) keeps the level sane,
 * Mix per sample. LFO target reson.tune = reson.note (note scale) or reson.hz (log), per sample.
 */
import { DelayLine } from '../lib/delayline.mjs';
import { Smoother } from '../lib/smooth.mjs';
import { mtof } from '../lib/notes.mjs';

const MIN_HZ = 30; // lowest the loop must hold (C2 − 24 st clamps at C2 = 65 Hz; Hz mode clamps at 40)

export class ResonStage {
  constructor(chain, rate, channels) {
    const r = chain.robot.reson;
    this.rate = rate; this.ch = channels;
    this.by = r.by;
    this.tune = new Smoother(rate, r.by === 'note' ? r.note : r.hz);
    this.fb = new Smoother(rate, r.fb / 100);
    this.damp = new Smoother(rate, 0.9 * r.damp / 100);
    this.mix = new Smoother(rate, r.mix / 100);
    this.lines = Array.from({ length: channels }, () => new DelayLine(Math.ceil(rate / MIN_HZ) + 8));
    this.lp = new Float64Array(channels);
    this.mod = null; this.lup = 0;
  }
  get latency() { return 0; }
  update(chain) {
    const r = chain.robot.reson;
    if (r.by !== this.by) return false; // the smoothed tune value changes units
    this.tune.set(r.by === 'note' ? r.note : r.hz); this.fb.set(r.fb / 100); this.damp.set(0.9 * r.damp / 100); this.mix.set(r.mix / 100);
    return true;
  }
  process(x, n, t) {
    const fs = this.rate, ch = this.ch, t0 = t - this.lup, M = this.mod;
    const id = this.by === 'note' ? 'reson.note' : 'reson.hz', mT = M && M.has(id) ? M : null, note = this.by === 'note';
    for (let i = 0; i < n; i++) {
      let v = this.tune.next(); if (mT) v = mT.value(id, t0 + i, v);
      const f = note ? mtof(v) : v, fb = this.fb.next(), a = this.damp.next(), m = this.mix.next();
      const w = 2 * Math.PI * f / fs;
      const D = Math.max(2, fs / f - Math.atan2(a * Math.sin(w), 1 - a * Math.cos(w)) / w);
      const g = 1 - fb;
      for (let c = 0; c < ch; c++) {
        const line = this.lines[c], d = line.frac(D);
        const l = this.lp[c] = (1 - a) * d + a * this.lp[c];
        const s = x[c][i], y = s + fb * l;
        line.write(y);
        x[c][i] = s * (1 - m) + y * g * m;
      }
    }
  }
}
