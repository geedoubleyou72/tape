/**
 * Chorus (D19 #4): 2–4 voices of a modulated delay (base 20 ms, swing up to ±6 ms at Depth 100), voices
 * spread evenly in LFO phase, right channel +90° (width). Mix = wet share. LFO phase starts at
 * 2π·rate·t0/fs (E9: same phase for the same frame) and then accumulates, so live Rate changes don't click.
 * M13 (R16): LFOs on chorus.rate (log) and chorus.depth, per sample around the smoothed set values.
 */
import { DelayLine } from '../lib/delayline.mjs';
import { Smoother } from '../lib/smooth.mjs';

const BASE_MS = 20, SWING_MS = 6;

export class ChorusStage {
  constructor(chain, rate, channels) {
    this.rate = rate; this.ch = channels;
    this.lines = Array.from({ length: channels }, () => new DelayLine(Math.ceil((BASE_MS + SWING_MS + 2) * rate / 1000)));
    this.voices = chain.chorus.voices;
    this.rateHz = new Smoother(rate, chain.chorus.rate);
    this.depth = new Smoother(rate, chain.chorus.depth / 100);
    this.mix = new Smoother(rate, chain.chorus.mix / 100);
    this.phi = null;
    this.mod = null; this.lup = 0;
  }
  get latency() { return 0; }
  update(chain) {
    if (chain.chorus.voices !== this.voices) return false; // structural (E15)
    this.rateHz.set(chain.chorus.rate); this.depth.set(chain.chorus.depth / 100); this.mix.set(chain.chorus.mix / 100);
    return true;
  }
  process(x, n, t) {
    const fs = this.rate, V = this.voices, ch = this.ch, TWO_PI = 2 * Math.PI;
    if (this.phi === null) this.phi = (TWO_PI * this.rateHz.v * t / fs) % TWO_PI;
    const base = BASE_MS * fs / 1000, swing = SWING_MS * fs / 1000;
    const M = this.mod, t0 = t - this.lup, mR = M && M.has('chorus.rate') ? M : null, mD = M && M.has('chorus.depth') ? M : null;
    for (let i = 0; i < n; i++) {
      let r = this.rateHz.next(); if (mR) r = mR.value('chorus.rate', t0 + i, r);
      let d = this.depth.next(); if (mD) d = mD.value('chorus.depth', t0 + i, d * 100) / 100;
      const dep = d * swing, m = this.mix.next();
      for (let c = 0; c < ch; c++) {
        const line = this.lines[c], v = x[c][i];
        line.write(v);
        const off = c === 1 ? Math.PI / 2 : 0;
        let wet = 0;
        for (let k = 0; k < V; k++) wet += line.frac(base + dep * Math.sin(this.phi + off + TWO_PI * k / V));
        x[c][i] = (1 - m) * v + m * (wet / V);
      }
      this.phi += TWO_PI * r / fs;
      if (this.phi >= TWO_PI) this.phi -= TWO_PI;
    }
  }
}
