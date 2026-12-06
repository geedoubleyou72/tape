/**
 * Robot pitch tune curve (docs/M12-ARCH.md R6/R7). Built from output frame 0 every time (seek-proof), per 256-frame
 * output hop over the whole slice:
 *   inS  = the voice's pitch at that output hop, MIDI semitones (NaN = unvoiced): track f0 at source frame τ·speed,
 *          plus the Pitch stage's st (its LFO value at τ when one drives pitch.st) and 12·log2(speed) (R6, no 2nd pass)
 *   corr = correction in semitones the voice engine applies (ρ = 2^(corr/12))
 *   outS = inS + corr; voiced = 1/0; tgt = the (glided) target note the correction aims at (NaN unvoiced); s = strength.
 *   The voice engine (TD-PSOLA, stages/voice.mjs) reads outS through buildMarks(): out marks one outS period apart.
 * Monotone: target = note; Glide = one-pole on the target (starts from the voice at each voiced onset).
 * Hard tune: target = nearest note of key + scale, 15-cent hysteresis; Speed = one-pole on the target (0 = instant).
 * Strength scales the correction (both modes). Unvoiced: the correction eases linearly to 0 over 20 ms.
 * Vocoder Follow voice (M14 step 2) will read outS: while voiced, the last voiced value after, the set note before the first.
 */
import { ftom } from './notes.mjs';
import { f0At } from './pitchtrack.mjs';

export const HOP = 256;
export const SCALE_STEPS = {
  major: [0, 2, 4, 5, 7, 9, 11],
  minor: [0, 2, 3, 5, 7, 8, 10],
  pentatonic: [0, 3, 5, 7, 10],        // minor pentatonic (default scale is Minor; flagged M14 pick)
  chromatic: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11],
};
const HYST = 0.15, EASE_S = 0.02;

/** Nearest note (integer MIDI) to m whose pitch class is in key + scale. */
export function nearestScaleNote(m, key, scale) {
  const steps = SCALE_STEPS[scale] || SCALE_STEPS.chromatic, base = Math.round(m);
  let best = base, bd = Infinity;
  for (let n = base - 7; n <= base + 7; n++) {
    const pc = (((n - key) % 12) + 12) % 12;
    if (!steps.includes(pc)) continue;
    const d = Math.abs(m - n);
    if (d < bd - 1e-12 || (Math.abs(d - bd) <= 1e-12 && n < best)) { bd = d; best = n; }
  }
  return best;
}

/**
 * track: trackPitch() result for the slice (null -> pass-through curve) · chain: validated v2 chain
 * opts: { rate, outFrames, pitch (true when the Pitch stage is built), mod (ModBus or null) }
 */
export function buildTuneCurve(track, chain, opts) {
  const rate = opts.rate, n = Math.max(1, Math.ceil(opts.outFrames / HOP) + 1);
  const inS = new Float32Array(n).fill(NaN), outS = new Float32Array(n).fill(NaN), corr = new Float32Array(n), voiced = new Uint8Array(n);
  const tgtA = new Float32Array(n).fill(NaN);
  const t = chain.robot.tune, dt = HOP / rate;
  if (!track) return { hop: HOP, n, inS, outS, corr, voiced, tgt: tgtA, s: t.strength / 100, hasTrack: false };
  const pitchOn = !!opts.pitch, speed = pitchOn ? chain.pitch.speed : 1, mod = opts.mod;
  const stMod = pitchOn && mod && mod.has('pitch.st');
  const shiftSemis = pitchOn ? 12 * Math.log2(speed) : 0;
  const s = t.strength / 100;
  const tc = (t.mode === 'mono' ? t.glide : t.speed) / 1000;
  const a = tc > 0 ? 1 - Math.exp(-dt / tc) : 1;
  const ease = dt / EASE_S;
  let tgt = NaN, c = 0, cAtOff = 0, wasV = false, cur = NaN;
  for (let j = 0; j < n; j++) {
    const tau = j * HOP, f = f0At(track, (tau * speed) / track.hop);
    if (f > 0) {
      const st = pitchOn ? (stMod ? mod.value('pitch.st', tau, chain.pitch.st) : chain.pitch.st) : 0;
      const m = ftom(f) + st + shiftSemis;
      let note;
      if (t.mode === 'mono') note = t.note;
      else {
        const cand = nearestScaleNote(m, t.key, t.scale);
        if (!wasV || Number.isNaN(cur) || Math.abs(m - cand) + HYST < Math.abs(m - cur)) cur = cand;
        note = cur;
      }
      if (!wasV) tgt = m;               // glide / speed starts from where the voice is
      tgt += (note - tgt) * a;
      c = (tgt - m) * s;
      inS[j] = m; outS[j] = m + c; voiced[j] = 1; tgtA[j] = tgt; wasV = true;
    } else {
      if (wasV) cAtOff = c;
      wasV = false;
      const step = Math.abs(cAtOff) * ease;
      c = c > 0 ? Math.max(0, c - step) : Math.min(0, c + step);
    }
    corr[j] = c;
  }
  return { hop: HOP, n, inS, outS, corr, voiced, tgt: tgtA, s, hasTrack: true };
}

/** Correction (semitones) at output frame τ, linear between hops. */
export function corrAt(curve, tau) {
  if (tau <= 0) return curve.corr[0];
  const p = tau / curve.hop, i = Math.floor(p);
  if (i >= curve.n - 1) return curve.corr[curve.n - 1];
  return curve.corr[i] + (curve.corr[i + 1] - curve.corr[i]) * (p - i);
}

export const PSEUDO = 256;   // mark spacing where there's no voice (1:1 grains = perfect reconstruction)
const pitchAt = (arr, curve, tau) => {               // linear between hops, null when the nearest hop is unvoiced
  const p = tau / curve.hop, i = Math.min(curve.n - 1, Math.max(0, Math.round(p)));
  if (!curve.voiced[i]) return null;
  const a = Math.min(curve.n - 1, Math.max(0, Math.floor(p))), b = Math.min(curve.n - 1, a + 1), f = p - a;
  const va = curve.voiced[a] ? arr[a] : arr[i], vb = curve.voiced[b] ? arr[b] : arr[i];
  return va + (vb - va) * f;
};
/**
 * TD-PSOLA marks for Robot pitch (M14 tuning pass, replaces the R8 peak-locked shift — see STATE.md session 14).
 * In marks: one per voice cycle (phase of curve inS integrated from τ = 0) where voiced, PSEUDO apart elsewhere.
 * Out marks: one TARGET period apart (curve outS) where voiced; where unvoiced they are the in marks themselves (1:1).
 * Each out mark takes the grain of the in mark nearest to it (the voice engine then slides a voiced grain ≤ 1/3 period
 * to line its waveform up with the previous grain's — WSOLA-style — so the pulses land exactly one target period apart). Pure function of the curve -> seek-proof, preview == export.
 * Returns { inPos: Float64Array, oPos: Float64Array, src: Int32Array (index into inPos per out mark) }.
 */
export function buildMarks(curve, rate, outFrames) {
  // in marks: one per voice cycle by integrating the phase ∫ f dt sample by sample (f linear in Hz inside each hop),
  // so marks stay on the cycle grid through fast swoops (Euler steps of one period drifted ~1.5 frames per period)
  const ins = [], iv = [], end = outFrames + 2 * PSEUDO, hz = j => (curve.hasTrack && j < curve.n && curve.voiced[j] ? 440 * Math.pow(2, (curve.inS[j] - 69) / 12) : 0);
  let next = 0, ph = -1;                     // ph < 0: not in a voiced run
  for (let j = 0; j * curve.hop < end; j++) {
    const fa = hz(j), fb = hz(j + 1) || fa, t0 = j * curve.hop;
    for (let i = 0; i < curve.hop; i++) {
      const t = t0 + i;
      if (!fa) { ph = -1; if (t >= next) { ins.push(t); iv.push(0); next = t + PSEUDO; } continue; }
      if (ph < 0) { if (t < next - PSEUDO / 2 && ins.length) continue; ins.push(t); iv.push(1); ph = 0; continue; } // voice starts on a mark
      const f = fa + (fb - fa) * (i / curve.hop), d = f / rate;
      if (ph + d >= 1) { const frac = (1 - ph) / d; ins.push(t - 1 + frac); iv.push(1); ph = ph + d - 1; } else ph += d;
      next = t + PSEUDO;
    }
  }
  const inPos = Float64Array.from(ins), inV = Uint8Array.from(iv), oPos = [], src = [], ov = [];
  const nearest = t => { let lo = 0, hi = inPos.length - 1; while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (inPos[mid] <= t) lo = mid; else hi = mid; } return t - inPos[lo] <= inPos[hi] - t ? lo : hi; };
  let t = 0;
  while (t < outFrames + PSEUDO) {
    const m = curve.hasTrack ? pitchAt(curve.outS, curve, t) : null;
    if (m == null) {                                  // unvoiced: snap to the in mark grid, 1:1
      let k = nearest(t); if (inPos[k] < t - 1e-9) k++;
      if (k >= inPos.length) break;
      t = inPos[k]; oPos.push(t); src.push(k); ov.push(0);
      if (k + 1 >= inPos.length) break;
      // the next out mark: next in mark, unless the voice starts before it
      const nx = inPos[k + 1];
      let s = t + 1; while (s < nx && (curve.hasTrack ? pitchAt(curve.outS, curve, s) : null) == null) s += 32;
      t = s < nx ? s : nx;
      continue;
    }
    oPos.push(t); src.push(nearest(t)); ov.push(1);
    t += Math.max(24, rate / (440 * Math.pow(2, (m - 69) / 12)));
  }
  return { inPos, inV, oPos: Float64Array.from(oPos), src: Int32Array.from(src), oV: Uint8Array.from(ov) };
}
