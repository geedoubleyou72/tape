/**
 * Flanger (D19 #5): modulated delay sweeping 0.1 ms → 0.1 + 4.9·Depth ms, feedback −95…+95 %, right channel
 * LFO +90°. Mix = wet share (50 = deepest notches). LFO phase rule as Chorus (E9).
 * M13 (R16): LFOs on flanger.rate (log) and flanger.depth, per sample around the smoothed set values.
 */
import { DelayLine } from '../lib/delayline.mjs';
import { Smoother } from '../lib/smooth.mjs';

const MIN_MS = 0.1, SPAN_MS = 4.9;

export class FlangerStage {
  constructor(chain, rate, channels) {
    this.rate = rate; this.ch = channels;
    this.lines = Array.from({ length: channels }, () => new DelayLine(Math.ceil((MIN_MS + SPAN_MS) * rate / 1000) + 4));
    this.rateHz = new Smoother(rate, chain.flanger.rate);
    this.depth = new Smoother(rate, chain.flanger.depth / 100);
    this.fb = new Smoother(rate, chain.flanger.fb / 100);
    this.mix = new Smoother(rate, chain.flanger.mix / 100);
    this.phi = null;
    this.mod = null; this.lup = 0;
  }
  get latency() { return 0; }
  update(chain) {
    const f = chain.flanger;
    this.rateHz.set(f.rate); this.depth.set(f.depth / 100); this.fb.set(f.fb / 100); this.mix.set(f.mix / 100);
    return true;
  }
  process(x, n, t) {
    const fs = this.rate, ch = this.ch, TWO_PI = 2 * Math.PI;
    if (this.phi === null) this.phi = (TWO_PI * this.rateHz.v * t / fs) % TWO_PI;
    const lo = Math.max(2, MIN_MS * fs / 1000), span = SPAN_MS * fs / 1000;
    const M = this.mod, t0 = t - this.lup, mR = M && M.has('flanger.rate') ? M : null, mD = M && M.has('flanger.depth') ? M : null;
    for (let i = 0; i < n; i++) {
      let r = this.rateHz.next(); if (mR) r = mR.value('flanger.rate', t0 + i, r);
      let dep = this.depth.next(); if (mD) dep = mD.value('flanger.depth', t0 + i, dep * 100) / 100;
      const fb = this.fb.next(), m = this.mix.next();
      for (let c = 0; c < ch; c++) {
        const line = this.lines[c], v = x[c][i];
        const d = lo + dep * span * (0.5 + 0.5 * Math.sin(this.phi + (c === 1 ? Math.PI / 2 : 0)));
        // read before write: the newest sample is 1 write ago after write(), so read d+... with the line state
        // before this sample's write (delay d measured from the current input).
        line.write(0); // reserve slot for the current input, then read relative to it
        const wet = line.frac(d + 1);
        line.b[(line.w - 1) & line.mask] = v + fb * wet;
        x[c][i] = (1 - m) * v + m * wet;
      }
      this.phi += TWO_PI * r / fs;
      if (this.phi >= TWO_PI) this.phi -= TWO_PI;
    }
  }
}
