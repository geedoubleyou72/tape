/**
 * Vocoder (A4.2, docs/M12-ARCH.md R9/R10): IIR channel vocoder. B bands (8–32) log-spaced 100 Hz – min(8 kHz, 0.4·fs),
 * each = two cascaded RBJ band-passes (4th order, bandwidth = band spacing) on the modulator (mono mix of the input)
 * and on the carrier. Envelope = squared → attack/release one-pole → √. Band out = carrierBand × modEnv ÷
 * max(carEnv, 1e-4). Sibilance = 2nd-order HP 5 kHz of the modulator × amount. Wet is mono to every channel, Mix
 * per channel; MAKEUP_DB calibrated so pink noise at −18 dBFS comes out at −18 ± 1 dB (tools/m13-proof.mjs checks it).
 * Carrier (in code, no samples): Saw = PolyBLEP saw · Buzz = PolyBLEP pulse 10 % · Chord = 3 saws at root, +7, +12 st,
 * −4.8 dB each. Pitch = the set note, or Follow voice (M14): the tune curve (lib/tunecurve.mjs, same curve Robot pitch
 * uses) — outS when Robot pitch is heard, else the voice's own inS — linear between 256-frame hops; unvoiced holds the
 * last voiced note; before the first voiced hop (or with no track yet, R19) the set note.
 * LFO target vocoder.note (note scale, per sample; with Follow voice it swings around the followed note).
 * Carrier phases accumulate from the slice start (R12).
 */
import { Biquad, coeffs } from '../lib/biquad.mjs';
import { Smoother } from '../lib/smooth.mjs';
import { saw, pulse } from '../lib/osc.mjs';
import { mtof } from '../lib/notes.mjs';
import { buildTuneCurve, HOP } from '../lib/tunecurve.mjs';

export const LO_HZ = 100, HI_HZ = 8000, SIB_HZ = 5000;
/** Make-up gain (dB) per band count 8, 12 … 32: pink noise −18 dBFS in -> −18 dBFS out, mean of the 3 carriers
 * (measured 2026-11-28, 3 noise seeds × 6 s at 48 k; 44.1 k within 0.1 dB; carriers spread ±0.6 dB around it). */
export const MAKEUP_DB = [9.28, 9.43, 10.07, 9.88, 10.00, 9.10, 8.26];
const CHORD = [0, 7, 12], CHORD_G = Math.pow(10, -4.8 / 20), DUTY = 0.1, FLOOR = 1e-4;

/** Band centres (Hz) for B bands at fs. */
export function bandCentres(B, fs) {
  const hi = Math.min(HI_HZ, 0.4 * fs), r = Math.pow(hi / LO_HZ, 1 / (B - 1));
  return { f: Array.from({ length: B }, (_, k) => LO_HZ * Math.pow(r, k)), q: 1 / (Math.sqrt(r) - 1 / Math.sqrt(r)) };
}

export class VocoderStage {
  constructor(chain, rate, channels, opts = {}) {
    const v = chain.robot.vocoder;
    this.rate = rate; this.ch = channels;
    this.chain = chain; this.follow = !!v.follow; this.fol = null;
    this.track = opts.track || null; this.pitchBuilt = !!opts.pitch; this.outFrames = opts.outFrames || 0;
    this.B = v.bands;
    this.G = Math.pow(10, MAKEUP_DB[(this.B - 8) / 4] / 20);
    const { f, q } = bandCentres(this.B, rate);
    this.fc = f;
    const mk = () => f.map(fk => { const c = coeffs('bp', rate, fk, q); return [new Biquad(1, c), new Biquad(1, c)]; });
    this.mbp = mk(); this.cbp = mk();
    this.me = new Float64Array(this.B); this.ce = new Float64Array(this.B);
    this.sib = new Biquad(1, coeffs('hp', rate, SIB_HZ, Math.SQRT1_2));
    this.carrier = v.carrier;
    this.note = new Smoother(rate, v.note);
    this.sibAmt = new Smoother(rate, v.sib / 100);
    this.mix = new Smoother(rate, v.mix / 100);
    this._env(v);
    this.ph = null;                 // carrier phases (3 for Chord)
    this.mod = null; this.lup = 0;
  }
  _env(v) {
    this.aA = 1 - Math.exp(-1 / (v.att * 0.001 * this.rate));
    this.aR = 1 - Math.exp(-1 / (v.rel * 0.001 * this.rate));
  }
  get latency() { return 0; }
  update(chain, opts = {}) {
    const v = chain.robot.vocoder;
    if (v.bands !== this.B) return false; // filter bank layout (E15)
    this.chain = chain; this.follow = !!v.follow; this.fol = null;
    if ('pitch' in opts) this.pitchBuilt = !!opts.pitch;
    if (opts.outFrames) this.outFrames = opts.outFrames;
    this.carrier = v.carrier; this.note.set(v.note); this.sibAmt.set(v.sib / 100); this.mix.set(v.mix / 100); this._env(v);
    return true;
  }
  /** A track that arrived after Play (R19): Follow voice engages from the next sample. */
  setTrack(track) { this.track = track || null; this.fol = null; }
  /** Followed note per hop (NaN = none yet -> set note), built from τ = 0 every time (seek-proof). */
  _follow() {
    if (!this.fol) {
      const c = this.chain, t = c.robot.tune;
      const cv = buildTuneCurve(this.track, c, { rate: this.rate, outFrames: Math.max(1, this.outFrames), pitch: this.pitchBuilt, mod: this.mod });
      const arr = c.robot.on && t.on && t.strength > 0 ? cv.outS : cv.inS, fol = new Float64Array(cv.n);
      let last = NaN;
      for (let j = 0; j < cv.n; j++) { if (cv.voiced[j]) last = arr[j]; fol[j] = last; }
      this.fol = fol;
    }
    return this.fol;
  }
  /** Followed note at output frame τ (NaN = use the set note). */
  _folAt(fol, tau) {
    const p = tau / HOP, j = Math.floor(p);
    if (j < 0) return NaN;
    if (j >= fol.length - 1) return fol[fol.length - 1];
    const a = fol[j], b = fol[j + 1];
    return Number.isNaN(a) ? NaN : Number.isNaN(b) ? a : a + (b - a) * (p - j);
  }
  /** Carrier phase at output frame t0 for a seek (start > 0, E14): Follow voice integrated per hop from 0. */
  _phaseAt(t0, st, fol) {
    if (!fol) { const p = mtof(this.note.v + st) * t0 / this.rate; return p - Math.floor(p); }
    let p = 0;
    for (let a = 0; a < t0; a += HOP) {
      const k = Math.min(HOP, t0 - a), f = this._folAt(fol, a + k / 2);
      p += mtof((Number.isNaN(f) ? this.note.v : f) + st) * k / this.rate; p -= Math.floor(p);
    }
    return p;
  }
  process(x, n, t) {
    const fs = this.rate, ch = this.ch, B = this.B, t0 = t - this.lup, M = this.mod;
    const mN = M && M.has('vocoder.note') ? M : null;
    const me = this.me, ce = this.ce, aA = this.aA, aR = this.aR, mbp = this.mbp, cbp = this.cbp;
    const fol = this.follow ? this._follow() : null;
    if (this.ph === null) this.ph = CHORD.map(st => this._phaseAt(t0, st, fol));
    const kind = this.carrier, ph = this.ph, gin = 1 / ch;
    for (let i = 0; i < n; i++) {
      let nt = this.note.next();
      if (fol) { const f = this._folAt(fol, t0 + i); if (!Number.isNaN(f)) nt = f; }
      if (mN) nt = mN.value('vocoder.note', t0 + i, nt);
      // carrier
      let car;
      if (kind === 'chord') {
        car = 0;
        for (let k = 0; k < 3; k++) { const dt = mtof(nt + CHORD[k]) / fs; car += CHORD_G * saw(ph[k], dt); const q = ph[k] + dt; ph[k] = q >= 1 ? q - 1 : q; }
      } else {
        const dt = mtof(nt) / fs, p = ph[0];
        car = kind === 'buzz' ? pulse(p, dt, DUTY) : saw(p, dt);
        const q = p + dt; ph[0] = q >= 1 ? q - 1 : q;
      }
      // modulator = mono mix
      let mval = 0; for (let c = 0; c < ch; c++) mval += x[c][i]; mval *= gin;
      let wet = 0;
      for (let k = 0; k < B; k++) {
        const mb = mbp[k][1].tick(mbp[k][0].tick(mval, 0), 0), cb = cbp[k][1].tick(cbp[k][0].tick(car, 0), 0);
        const ms = mb * mb, cs = cb * cb;
        me[k] += (ms - me[k]) * (ms > me[k] ? aA : aR);
        ce[k] += (cs - ce[k]) * (cs > ce[k] ? aA : aR);
        const cenv = Math.sqrt(ce[k]);
        wet += cb * Math.sqrt(me[k]) / (cenv > FLOOR ? cenv : FLOOR);
      }
      wet = wet * this.G + this.sib.tick(mval, 0) * this.sibAmt.next();
      const m = this.mix.next();
      for (let c = 0; c < ch; c++) x[c][i] = x[c][i] * (1 - m) + wet * m;
    }
  }
}
