/**
 * Delay (D19 #7): feedback delay. Time = note at the slice's tempo (sync, D31; chain v2 top-level `tempo`) or milliseconds.
 * Ping-pong (stereo sources): the input (mono sum) enters the left line, repeats alternate L, R, L…, each × fb.
 * Without ping-pong (or a mono source) each channel feeds back into itself. Dry at unity, wet × mix.
 * Time / sync / ping-pong changes rebuild the stage (E15).
 */
import { Smoother } from '../lib/smooth.mjs';

const BEATS = { '1/4': 1, '1/8': 0.5, '1/8d': 0.75, '1/16': 0.25, '1/4t': 2 / 3 };

/** Delay time in ms for a chain (sync uses the chain tempo). */
export function delayMs(c) {
  return c.delay.sync ? BEATS[c.delay.note] * 60000 / c.tempo : c.delay.ms;
}

export class DelayStage {
  constructor(chain, rate, channels) {
    this.rate = rate; this.ch = channels;
    this.ms = delayMs(chain);
    this.D = Math.max(1, Math.round(this.ms * rate / 1000));
    this.pp = chain.delay.pp && channels === 2;
    this.lines = Array.from({ length: channels }, () => new Float64Array(this.D));
    this.idx = 0;
    this.fb = new Smoother(rate, chain.delay.fb / 100);
    this.mix = new Smoother(rate, chain.delay.mix / 100);
    this.mod = null; this.lup = 0;
  }
  get latency() { return 0; }
  update(chain) {
    if (delayMs(chain) !== this.ms || (chain.delay.pp && this.ch === 2) !== this.pp) return false;
    this.fb.set(chain.delay.fb / 100); this.mix.set(chain.delay.mix / 100);
    return true;
  }
  process(x, n, t = 0) {
    const ch = this.ch, L = this.lines;
    const M = this.mod, t0 = t - this.lup, mM = M && M.has('delay.mix') ? M : null; // M13 (R16): LFO on delay.mix
    for (let i = 0; i < n; i++) {
      const fb = this.fb.next(), k = this.idx;
      let m = this.mix.next(); if (mM) m = mM.value('delay.mix', t0 + i, m * 100) / 100;
      if (this.pp) {
        const wl = L[0][k], wr = L[1][k];
        L[0][k] = 0.5 * (x[0][i] + x[1][i]) + fb * wr;
        L[1][k] = fb * wl;
        x[0][i] += m * wl;
        x[1][i] += m * wr;
      } else {
        for (let c = 0; c < ch; c++) { const w = L[c][k]; L[c][k] = x[c][i] + fb * w; x[c][i] += m * w; }
      }
      this.idx = k + 1 === this.D ? 0 : k + 1;
    }
  }
}
