/**
 * M14 proofs (docs/M12-ARCH.md "Build order" M14 + "Proof plan"). Step 1 = the tracker kill gate:
 *   [A] tracker on synthetic voices: glide + vibrato, vowel, gap -> f0 vs truth, voicing, octave errors.
 *   [B] Robot pitch on synthetic voices: Monotone holds A2, Hard tune lands on scale notes (±10 cents, measured on the
 *       OUTPUT by an independent autocorrelation measurer, not by the tracker).
 *   [C] KILL GATE: Grant's own recording (default TAPE_2026-12-01_1512.wav; M14_REAL=path overrides) — tracker stats,
 *       then Monotone (strength 100, glide 0) at A2 and at the note nearest the voice's median -> voiced hops ±10 cents.
 *       Pass line (fixed before the first run): ≥ 90 % of steady voiced hops within ±10 cents AND median |error| ≤ 5 cents.
 *   [D] Robot pitch off == M13 (Formant-only bit-identical vs the M13 voice engine), determinism, block-split independence.
 *   [E] export path: main/audio/track.js (worker) == trackPitch direct; slicer.renderSlice (real render.worker + track)
 *       of a 10 s slice of the recording with Monotone A2 == the core rendered here, byte for byte.
 *   [F] M14 step 2: Vocoder Follow voice — carrier on the voice's own pitch (tune off) and on Robot pitch's output
 *       (Monotone A2), measured on the vocoder OUTPUT ±10 cents; no track = the set note bit-identical; block-split
 *       independent. R19 late track: SliceRenderer.setTrack mid-render == pass-through before, held A2 after.
 * Run: node tools/m14-proof.mjs (or electron with ELECTRON_RUN_AS_NODE=1). Report: proof/m14-proof.txt. Reads Desktop\sounds, never writes it.
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
import { SliceRenderer, BLOCK } from '../app/src/shared/dsp/core.mjs';
import { validate } from '../app/src/shared/dsp/chain.mjs';
import { trackPitch, HOP } from '../app/src/shared/dsp/lib/pitchtrack.mjs';
import { buildTuneCurve, nearestScaleNote, SCALE_STEPS } from '../app/src/shared/dsp/lib/tunecurve.mjs';
import { mtof, ftom } from '../app/src/shared/dsp/lib/notes.mjs';
import { decode, encode } from '../app/src/shared/dsp/pcm.mjs';

const require = createRequire(import.meta.url);
const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const wav = require(path.join(ROOT, 'app', 'src', 'main', 'audio', 'wav.js'));
const REPORT = path.join(ROOT, 'proof', 'm14-proof.txt');
const FS = 48000;
const rows = [], log = [];
const say = s => { log.push(s); console.log(s); };
const check = (id, ok, note) => { rows.push({ id, ok }); say(`${ok === null ? 'SKIP' : ok ? 'PASS' : 'FAIL'}  ${id}: ${note}`); };
const pct = (a, p) => { const s = [...a].sort((x, y) => x - y); return s.length ? s[Math.min(s.length - 1, Math.floor(p * s.length))] : NaN; };

function findReal() {
  const name = 'TAPE_2026-12-01_1512.wav';
  const c = [process.env.M14_REAL, path.join(os.homedir(), 'Desktop', 'sounds', name), path.join(os.homedir(), 'mnt', 'sounds', name)].filter(Boolean);
  return c.find(f => fs.existsSync(f)) || null;
}
function readWav(file) {
  const i = wav.readInfo(file), fd = fs.openSync(file, 'r'), b = Buffer.alloc(i.dataBytes);
  fs.readSync(fd, b, 0, i.dataBytes, i.dataOffset); fs.closeSync(fd);
  return { rate: i.rate, ch: decode(b, i, i.frames) };
}
function renderArr(chain, input, { splits = [BLOCK], track = null, rate = FS } = {}) {
  const ch = input.length, r = new SliceRenderer(chain, { rate, channels: ch, frames: input[0].length }, { track });
  let pos = 0; const pull = (bufs, k) => { for (let c = 0; c < ch; c++) bufs[c].set(input[c].subarray(pos, pos + k)); pos += k; return k; };
  const out = Array.from({ length: ch }, () => new Float32Array(r.outFrames)); let w = 0, q = 0;
  while (!r.done) { const k = r.render(out, splits[q++ % splits.length], pull, w); if (!k) break; w += k; }
  return out;
}
const same = (a, b) => a.length === b.length && a.every((x, i) => Buffer.compare(Buffer.from(x.buffer), Buffer.from(b[i].buffer)) === 0);
const mono = chs => { const n = chs[0].length, m = new Float64Array(n); for (const c of chs) for (let i = 0; i < n; i++) m[i] += c[i] / chs.length; return m; };

/**
 * Independent f0 measurer (not the tracker, not the core): normalised autocorrelation over [a, b), lag range from
 * [lo, hi] Hz, first peak within 0.9 of the best (avoids sub-octave picks), parabolic. Returns { f, r }.
 */
function acF0(d, a, b, lo = 50, hi = 600, rate = FS) {
  const ac = lag => { let s = 0, e1 = 0, e2 = 0; for (let i = a; i + lag < b; i++) { s += d[i] * d[i + lag]; e1 += d[i] * d[i]; e2 += d[i + lag] * d[i + lag]; } return s / Math.sqrt(e1 * e2 + 1e-30); };
  const l0 = Math.floor(rate / hi), l1 = Math.ceil(rate / lo), v = new Float64Array(l1 + 2);
  for (let lag = l0 - 1; lag <= l1 + 1; lag++) v[lag] = ac(lag);
  let best = l0; for (let lag = l0; lag <= l1; lag++) if (v[lag] > v[best]) best = lag;
  let pick = best;
  for (let lag = l0 + 1; lag < best; lag++) if (v[lag] >= 0.9 * v[best] && v[lag] >= v[lag - 1] && v[lag] >= v[lag + 1]) { pick = lag; break; }
  const y0 = v[pick - 1], y1 = v[pick], y2 = v[pick + 1], den = y0 - 2 * y1 + y2, p = den < 0 ? 0.5 * (y0 - y2) / den : 0;
  return { f: rate / (pick + p), r: y1 };
}

/** Synthetic voice: band-limited pulse-ish source with given f0(t) through two formant resonators; gaps = silence. */
function synthVoice(sec, f0fn, gaps = [], F = [[700, 80], [1200, 90]]) {
  const n = Math.round(sec * FS), y = new Float64Array(n), f0 = new Float64Array(n);
  let ph = 0;
  for (let i = 0; i < n; i++) {
    const t = i / FS, f = f0fn(t); f0[i] = f; ph += f / FS;
    let s = 0; for (let k = 1; k * f < 5000; k++) s += Math.sin(2 * Math.PI * k * ph) / Math.sqrt(k);
    y[i] = gaps.some(([g0, g1]) => t >= g0 && t < g1) ? 0 : s;
  }
  let z = y;
  for (const [fc, bw] of F) {
    const r = Math.exp(-Math.PI * bw / FS), a1 = -2 * r * Math.cos(2 * Math.PI * fc / FS), a2 = r * r, o = new Float64Array(n);
    for (let i = 0; i < n; i++) o[i] = z[i] - a1 * (o[i - 1] || 0) - a2 * (o[i - 2] || 0);
    z = o;
  }
  let pk = 0; for (const v of z) pk = Math.max(pk, Math.abs(v));
  return { x: Float32Array.from(z, v => 0.25 * v / pk), f0 };
}
const glideVib = t => 110 * Math.pow(2, t / 3) * Math.pow(2, (0.3 / 12) * Math.sin(2 * Math.PI * 5.5 * t)); // 110 -> 220 Hz over 3 s, ±30 cents vibrato

/** Steady voiced hops: tracker voiced, and voiced for ≥ `edge` hops on both sides (onsets/offsets excluded). */
function steadyHops(track, edge = 6) {
  const f = track.f0, out = [];
  for (let h = edge; h < f.length - edge; h++) { let ok = true; for (let d = -edge; d <= edge && ok; d++) if (!(f[h + d] > 0)) ok = false; if (ok) out.push(h); }
  return out;
}
/** Goertzel power of d[a..b) (Hann) at f Hz. */
function gpow(d, a, b, f, rate = FS) {
  const w = 2 * Math.PI * f / rate, cw = 2 * Math.cos(w), n = b - a; let s1 = 0, s2 = 0;
  for (let i = 0; i < n; i++) { const s = d[a + i] * (0.5 - 0.5 * Math.cos(2 * Math.PI * i / n)) + cw * s1 - s2; s2 = s1; s1 = s; }
  return s1 * s1 + s2 * s2 - cw * s1 * s2;
}
/**
 * Measure output pitch at hops vs target(h) (MIDI) -> cent errors. Window 40 ms centred on the hop. Pitch = acF0 searched
 * ±6 semitones around the target (an output an octave off can't hide inside that: its error shows, or it fails the
 * octave test). Octave test: an output really at 2× the target has no odd harmonics of the target -> power at target
 * harmonics 1,3,5,7 must be within 25 dB of harmonics 2,4,6,8, else the hop counts as an octave error (err = 1200).
 */
function measure(outMono, hops, targetFn, lo = 50, hi = 600, rate = FS) {
  const W = Math.round(0.04 * rate), errs = [], weak = [];
  for (const h of hops) {
    const c = h * HOP, a = c - (W >> 1), b = c + (W >> 1), tg = targetFn(h), fT = mtof(tg);
    if (a < 0 || b + Math.ceil(rate / (fT / 1.5)) >= outMono.length) continue;
    let odd = 0, even = 0;
    for (let k = 1; k <= 8; k++) { if (k * fT > rate / 2) break; const p = gpow(outMono, a, b, k * fT, rate); if (k & 1) odd += p; else even += p; }
    if (odd < even * Math.pow(10, -2.5)) { errs.push(1200); weak.push(0); continue; }
    const m = acF0(outMono, a, b, fT / Math.pow(2, 0.5), fT * Math.pow(2, 0.5), rate);
    errs.push(100 * (ftom(m.f) - tg));
    weak.push(m.r);
  }
  return { errs, weak };
}
const summ = e => { const a = e.map(Math.abs); return { n: a.length, in10: a.filter(v => v <= 10).length / Math.max(1, a.length), med: pct(a, 0.5), p90: pct(a, 0.9), oct: a.filter(v => v >= 600).length }; };
const fmtS = s => `${s.n} hops, ${(100 * s.in10).toFixed(1)} % within ±10 cents, median |err| ${s.med.toFixed(2)} c, p90 ${s.p90.toFixed(1)} c, octave errors ${s.oct}`;

// ---------------------------------------------------------------- [A] tracker on synthetic voices
function trackerSynth() {
  const v = synthVoice(3, glideVib, [[2.0, 2.3]]);
  const t0 = performance.now(), t = trackPitch([v.x], FS), ms = performance.now() - t0;
  const errs = []; let missed = 0, falseV = 0, oct = 0;
  for (let h = 0; h < t.f0.length; h++) {
    const c = h * HOP, tsec = c / FS, inGap = tsec >= 1.98 && tsec < 2.32, nearGap = tsec >= 1.95 && tsec < 2.35;
    if (inGap) { if (t.f0[h] > 0 && tsec >= 2.021 && tsec < 2.279) falseV++; continue; }  // whole ±20 ms window inside the gap
    if (nearGap || c < 1024 || c > v.x.length - 1024) continue;
    if (!(t.f0[h] > 0)) { missed++; continue; }
    let lm = 0; for (let i = c - 512; i < c + 512; i++) lm += Math.log2(v.f0[i]); lm /= 1024;   // truth over the tracker's 21 ms window
    const e = 1200 * (Math.log2(t.f0[h]) - lm); errs.push(e); if (Math.abs(e) > 600) oct++;
  }
  const s = summ(errs);
  check('A · tracker glide + vibrato', s.in10 >= 0.98 && missed === 0 && oct === 0,
    `110→220 Hz over 3 s, ±30 c vibrato 5.5 Hz, truth = mean over the 21 ms window: ${fmtS(s)}; voiced hops missed ${missed}; ${(ms).toFixed(0)} ms for 3 s`);
  check('A · tracker gap = unvoiced', falseV === 0, `300 ms silent gap: ${falseV} hops whose whole window is in the gap reported voiced`);
  // octave trap: strong 2nd harmonic (sub-octave / octave confusion)
  const n = FS * 2, x = new Float32Array(n); let ph = 0;
  for (let i = 0; i < n; i++) { ph += 150 / FS; x[i] = 0.05 * Math.sin(2 * Math.PI * ph) + 0.2 * Math.sin(4 * Math.PI * ph) + 0.08 * Math.sin(6 * Math.PI * ph); }
  const t2 = trackPitch([x], FS), v2 = [...t2.f0].filter(f => f > 0), bad = v2.filter(f => Math.abs(1200 * Math.log2(f / 150)) > 50).length;
  check('A · tracker weak fundamental', bad === 0 && v2.length > 0.9 * t2.f0.length, `150 Hz with 2nd harmonic 12 dB above the fundamental: ${v2.length}/${t2.f0.length} voiced, ${bad} off by > 50 c (octave errors)`);
  // determinism
  const t3 = trackPitch([v.x], FS);
  check('A · tracker deterministic', Buffer.compare(Buffer.from(t.f0.buffer), Buffer.from(t3.f0.buffer)) === 0, 'same samples twice -> identical f0 arrays');
}

// ---------------------------------------------------------------- [B] Robot pitch on synthetic voices
const tuneChain = (tune, extra = {}) => validate({ v: 2, robot: { on: true, tune: { on: true, ...tune } }, ...extra }).chain;
function robotSynth() {
  const v = synthVoice(3, glideVib, [[2.0, 2.3]]);
  const track = trackPitch([v.x], FS), hops = steadyHops(track);
  const mono45 = tuneChain({ mode: 'mono', note: 45, strength: 100, glide: 0 });
  const o = renderArr(mono45, [v.x], { track });
  const m = measure(o[0], hops, () => 45);
  const s = summ(m.errs);
  check('B · Monotone A2 (synth glide + vibrato)', s.in10 >= 0.98 && s.med <= 5, `in 110→220 Hz, out held at A2 110 Hz: ${fmtS(s)}`);
  // Hard tune, A minor: output on the nearest scale note of the input (with hysteresis the target is the curve's note)
  const hard = tuneChain({ mode: 'hard', key: 9, scale: 'minor', speed: 0, strength: 100 });
  const curve = buildTuneCurve(track, hard, { rate: FS, outFrames: v.x.length, pitch: false, mod: null });
  const o2 = renderArr(hard, [v.x], { track });
  // a 40 ms window straddling a note change can't measure either note: score hops whose target is the same ±20 ms around
  const hopsT = hops.filter(h => { for (let d = -4; d <= 4; d++) if (curve.outS[h + d] !== curve.outS[h]) return false; return true; });
  const m2 = measure(o2[0], hopsT, h => curve.outS[h]);
  const s2 = summ(m2.errs);
  const onScale = hops.every(h => !curve.voiced[h] || SCALE_STEPS.minor.includes((((Math.round(curve.outS[h]) - 9) % 12) + 12) % 12) && Math.abs(curve.outS[h] - Math.round(curve.outS[h])) < 1e-6);
  check('B · Hard tune A minor (synth)', s2.in10 >= 0.95 && s2.med <= 5 && onScale, `curve targets all on A-minor notes: ${onScale}; output vs target (hops ≥ 20 ms from a note change, ${hops.length - hopsT.length} excluded): ${fmtS(s2)}`);
  // pass-through: strength 0 builds no voice stage -> output == input exactly
  const o3 = renderArr(tuneChain({ mode: 'mono', strength: 0 }), [v.x], { track });
  check('B · Strength 0 = untouched', same(o3, [v.x]), 'Robot pitch on, strength 0 -> output bit-identical to input');
  // no track yet (R19): ρ = 1 -> STFT resynthesis only (perfect reconstruction within float error)
  const o4 = renderArr(mono45, [v.x], { track: null });
  let e4 = 0; for (let i = 2048; i < v.x.length - 2048; i++) e4 = Math.max(e4, Math.abs(o4[0][i] - v.x[i]));
  check('B · no track = pass-through (R19)', e4 < 1e-5, `Monotone on, track missing: max |out − in| ${e4.toExponential(2)} (resynthesis only)`);
}

// ---------------------------------------------------------------- [C] KILL GATE on Grant's recording
function killGate() {
  const file = findReal();
  if (!file) { check('C · KILL GATE', false, 'TAPE_2026-12-01_1512.wav not found (Desktop\\sounds); set M14_REAL'); return; }
  const { rate, ch } = readWav(file);
  const t0 = performance.now(), track = trackPitch(ch, rate), ms = performance.now() - t0;
  const v = [...track.f0].filter(f => f > 0), med = pct(v, 0.5);
  say(`INFO  C · recording ${path.basename(file)}: ${(ch[0].length / rate).toFixed(2)} s, ${ch.length} ch, ${rate} Hz; tracked in ${ms.toFixed(0)} ms`);
  say(`INFO  C · track: ${track.stats.voiced}/${track.stats.hops} hops voiced, ${track.stats.silent} silent, unvoiced ${track.stats.unvoicedPct} % of non-silent (warning line 25 %); f0 p5 ${pct(v, .05).toFixed(1)} / median ${med.toFixed(1)} / p95 ${pct(v, .95).toFixed(1)} Hz`);
  let jumps = 0; for (let h = 1; h < track.f0.length; h++) if (track.f0[h] > 0 && track.f0[h - 1] > 0 && Math.abs(1200 * Math.log2(track.f0[h] / track.f0[h - 1])) > 100) jumps++;
  say(`INFO  C · adjacent voiced hops jumping > 1 semitone: ${jumps} (Viterbi caps a step at ±1 st; these are candidate snaps)`);
  const hops = steadyHops(track);
  // input check: tracker vs the independent measurer on the untouched recording (tracker sanity on real audio)
  const inM = mono(ch), mi = measure(inM, hops, h => ftom(track.f0[h]), 50, 600, rate), si = summ(mi.errs);
  say(`INFO  C · tracker vs independent measurer on the input: ${fmtS(si)}`);
  const notes = [45, Math.round(ftom(med))];
  const res = [];
  for (const note of notes) {
    const c = tuneChain({ mode: 'mono', note, strength: 100, glide: 0 });
    const r0 = performance.now(), o = renderArr(c, ch, { track, rate }), rms = performance.now() - r0;
    const m = measure(mono(o), hops, () => note, 50, 600, rate), s = summ(m.errs);
    res.push(s);
    if (process.env.M14_DIAG) {   // per-second breakdown (diagnosis only)
      const by = new Map();
      const hs = hops.filter(h => { const c = h * HOP, W = Math.round(0.04 * rate); return c - (W >> 1) >= 0 && c + (W >> 1) + Math.ceil(rate / (mtof(note) / 1.5)) < ch[0].length; });
      hs.forEach((h, i) => { const sec = Math.floor(h * HOP / rate); if (!by.has(sec)) by.set(sec, []); by.get(sec).push(m.errs[i]); });
      say('DIAG  ' + [...by].map(([sec, e]) => { const a = e.map(Math.abs).sort((x, y) => x - y); return `${sec}s ${a.length}:${Math.round(100 * a.filter(v => v <= 10).length / a.length)}%/${a[a.length >> 1].toFixed(0)}c`; }).join(' '));
    }
    check(`C · Monotone ${note === 45 ? 'A2 (default)' : `${note} (${mtof(note).toFixed(1)} Hz, nearest the median)`}`, s.in10 >= 0.9 && s.med <= 5,
      `${fmtS(s)}; render ${(rms / (ch[0].length / rate)).toFixed(0)} ms per audio s`);
    if (process.env.M14_WRITE) fs.writeFileSync(path.join(ROOT, 'proof', `m14-gate-note${note}.f32`), Buffer.from(Float32Array.from(mono(o)).buffer));
  }
  check('C · KILL GATE (tracker holds a note on Grant\'s recording)', res.every(s => s.in10 >= 0.9 && s.med <= 5),
    `pass line ≥ 90 % of steady voiced hops within ±10 c AND median ≤ 5 c, at A2 and at the median note`);
}

// ---------------------------------------------------------------- [D] identity / determinism / splits
async function identity() {
  const v = synthVoice(2, t => 140 + 20 * Math.sin(2 * Math.PI * 0.7 * t));
  const formant = validate({ v: 2, robot: { on: true, formant: { on: true, shift: 3 } } }).chain;
  const oNew = renderArr(formant, [v.x]);
  const orig = path.join(ROOT, '_to_delete', 'm14s1-originals', 'voice.mjs');
  if (fs.existsSync(orig)) {
    const tmp = path.join(ROOT, 'app', 'src', 'shared', 'dsp', 'stages', '_m13voice.tmp.mjs');
    fs.copyFileSync(orig, tmp);
    try {
      const { VoiceStage: Old } = await import(pathToFileURL(tmp).href);
      const st = new Old(formant, FS, 1); const x = [Float64Array.from(v.x)], out = new Float32Array(v.x.length + 2048);
      let t = 0; const blk = [new Float64Array(BLOCK)];
      for (let p = 0; p < v.x.length + 2048; p += BLOCK) { const k = Math.min(BLOCK, v.x.length + 2048 - p); for (let i = 0; i < k; i++) blk[0][i] = p + i < v.x.length ? x[0][p + i] : 0; st.process(blk, k, t); for (let i = 0; i < k; i++) out[p + i] = blk[0][i]; t += k; }
      const oOld = out.subarray(2048, 2048 + v.x.length);
      let eq = oNew[0].length === oOld.length; for (let i = 0; eq && i < oOld.length; i++) if (Math.fround(oOld[i]) !== oNew[0][i]) eq = false;
      check('D · Formant only == M13 engine', eq, 'Formant +3 st, Robot pitch off: new voice.mjs vs the M13 original, bit-identical');
    } finally { try { fs.unlinkSync(tmp); } catch { fs.renameSync(tmp, path.join(ROOT, '_to_delete', `_m13voice.${Date.now()}.tmp.mjs`)); } }
  } else check('D · Formant only == M13 engine', null, 'M13 original voice.mjs not in _to_delete/m14s1-originals');
  const g = synthVoice(3, glideVib), track = trackPitch([g.x], FS);
  const c = tuneChain({ mode: 'hard', key: 0, scale: 'chromatic', speed: 30 }, { robot: { on: true, tune: { on: true, mode: 'hard', key: 0, scale: 'chromatic', speed: 30 }, formant: { on: true, shift: -2 } } });
  const a = renderArr(c, [g.x], { track }), b = renderArr(c, [g.x], { track }), s = renderArr(c, [g.x], { track, splits: [128, 77, 1, 33, 100] });
  check('D · deterministic', same(a, b), 'Hard tune + Formant −2, same input twice -> identical');
  check('D · block-split independent', same(a, s), 'blocks 128 vs 128/77/1/33/100 -> identical');
}

// ---------------------------------------------------------------- [E] export path (track cache + render worker)
async function exportPath() {
  const file = findReal();
  if (!file) { check('E · export path', null, 'recording not found'); return; }
  const tracks = require(path.join(ROOT, 'app', 'src', 'main', 'audio', 'track.js'));
  const slicer = require(path.join(ROOT, 'app', 'src', 'main', 'audio', 'slicer.js'));
  const info = wav.readInfo(file), a = 5 * info.rate, b = 15 * info.rate;
  const { ch: all } = readWav(file), part = all.map(c => c.subarray(a, b));
  const t0 = performance.now(), tw = await tracks.get({ src: file, info, a, b }), ms = performance.now() - t0;
  const td = trackPitch(part, info.rate);
  const eqT = ['f0', 'conf', 'silent'].every(k => Buffer.compare(Buffer.from(tw[k].buffer, tw[k].byteOffset, tw[k].byteLength), Buffer.from(td[k].buffer)) === 0);
  const t1 = performance.now(), tw2 = await tracks.get({ src: file, info, a, b }), ms2 = performance.now() - t1;
  check('E · track cache', eqT && tw2 === tw, `track.js worker == trackPitch direct: ${eqT}; second get cached (same object ${tw2 === tw}, ${ms.toFixed(0)} ms then ${ms2.toFixed(1)} ms)`);
  const chain = tuneChain({ mode: 'mono', note: 45, strength: 100, glide: 0 });
  const tmp = path.join(os.tmpdir(), `m14-export-${process.pid}.wav`);
  const r = await slicer.renderSlice({ src: file, info, a, b, chain, fadeFrames: 240, dst: tmp, cancel: null, track: tw });
  const got = fs.readFileSync(tmp), gi = wav.readInfo(tmp), data = got.subarray(gi.dataOffset, gi.dataOffset + gi.dataBytes);
  const rr = new SliceRenderer(chain, { rate: info.rate, channels: info.channels, frames: b - a }, { fadeFrames: 240, track: td });
  let pos = 0; const pull = (bufs, k) => { for (let c = 0; c < part.length; c++) bufs[c].set(part[c].subarray(pos, pos + k)); pos += k; return k; };
  const out = part.map(() => new Float32Array(rr.outFrames)); let w = 0; while (!rr.done) { const k = rr.render(out, BLOCK, pull, w); if (!k) break; w += k; }
  const want = new Uint8Array(rr.outFrames * info.blockAlign); encode(out, info, rr.outFrames, 0, want);
  const eq = Buffer.compare(Buffer.from(want), data) === 0;
  try { fs.unlinkSync(tmp); } catch { /* VM: deletes may be off; tmp is outside the project */ }
  check('E · export == core', eq, `render.worker with the cached track, slice [5 s, 15 s), Monotone A2, 5 ms fades: ${r.frames} frames, latency ${r.latency}; WAV data ${eq ? 'byte-identical' : 'DIFFERS'} to the core rendered here (${r.ms} ms)`);
}

// ---------------------------------------------------------------- [F] step 2: Follow voice + late track (R19)
const vocChain = (voc, tune = null) => validate({ v: 2, robot: { on: true, vocoder: { on: true, mix: 100, ...voc }, ...(tune ? { tune: { on: true, ...tune } } : {}) } }).chain;
function followVoice() {
  const v = synthVoice(3, glideVib, [[2.0, 2.3]]);
  const track = trackPitch([v.x], FS), hops = steadyHops(track);
  // 1) tune off: carrier follows the voice's own pitch (curve inS)
  const fol = vocChain({ follow: true });
  const curve = buildTuneCurve(track, fol, { rate: FS, outFrames: v.x.length, pitch: false, mod: null });
  const o = renderArr(fol, [v.x], { track });
  const m = measure(o[0], hops, h => curve.inS[h]), s = summ(m.errs);
  check('F · Follow voice tracks the voice (synth)', s.in10 >= 0.9 && s.med <= 5, `vocoder 16 saw, mix 100, carrier on the voice 110→220 Hz + vibrato, measured on the output: ${fmtS(s)}`);
  // 2) with Robot pitch heard: carrier follows the tuned output (Monotone A2)
  const folT = vocChain({ follow: true }, { mode: 'mono', note: 45, strength: 100, glide: 0 });
  const o2 = renderArr(folT, [v.x], { track });
  const s2 = summ(measure(o2[0], hops, () => 45).errs);
  check('F · Follow voice after Robot pitch (Monotone A2)', s2.in10 >= 0.9 && s2.med <= 5, `carrier = Robot pitch output (held A2): ${fmtS(s2)}`);
  // 3) no track (R19) = the set note, bit-identical to Fixed note
  const a = renderArr(vocChain({ follow: true, note: 38 }), [v.x], { track: null });
  const b = renderArr(vocChain({ follow: false, note: 38 }), [v.x], { track: null });
  check('F · Follow voice, no track = set note', same(a, b), 'follow on without a track renders bit-identical to Fixed note (D2)');
  // 4) block-split independent (seek-proof curve from τ = 0)
  const c = renderArr(fol, [v.x], { track, splits: [37, 128, 5, 64] });
  check('F · Follow voice block-split independent', same(o, c), 'blocks of 128 vs 37/128/5/64 -> identical output');
  // 5) determinism
  check('F · Follow voice deterministic', same(o, renderArr(fol, [v.x], { track })), 'same chain twice -> identical');
}
function lateTrack() {
  const v = synthVoice(3, glideVib, [[2.0, 2.3]]);
  const track = trackPitch([v.x], FS), hops = steadyHops(track);
  for (const [name, chain, tgt] of [['Robot pitch Monotone A2', tuneChain({ mode: 'mono', note: 45, strength: 100, glide: 0 }), () => 45],
    ['Follow voice', vocChain({ follow: true }), null]]) {
    const cv = buildTuneCurve(track, chain, { rate: FS, outFrames: v.x.length, pitch: false, mod: null });
    const tg = tgt || (h => cv.inS[h]);
    const pass = renderArr(chain, [v.x], { track: null });
    const r = new SliceRenderer(chain, { rate: FS, channels: 1, frames: v.x.length }, {});
    let pos = 0; const pull = (bufs, k) => { bufs[0].set(v.x.subarray(pos, pos + k)); pos += k; return k; };
    const out = [new Float32Array(r.outFrames)]; let w = 0, at = -1;
    while (!r.done) { if (at < 0 && w >= FS) { r.setTrack(track); at = w; } const k = r.render(out, BLOCK, pull, w); if (!k) break; w += k; }
    const before = Buffer.compare(Buffer.from(out[0].buffer, 0, at * 4), Buffer.from(pass[0].buffer, 0, at * 4)) === 0;
    const after = hops.filter(h => h * HOP >= at + 0.15 * FS);
    const sA = summ(measure(out[0], after, tg).errs);
    check(`F · late track (R19), ${name}`, before && sA.in10 >= 0.9 && sA.med <= 5, `setTrack at output frame ${at}: before == pass-through ${before}; from +150 ms on: ${fmtS(sA)}`);
  }
}

(async () => {
  say(`M14 proof — ${new Date().toISOString()} — node ${process.version}${process.versions.electron ? ` electron ${process.versions.electron}` : ''}`);
  for (const [name, f] of [['A', trackerSynth], ['B', robotSynth], ['C', killGate], ['D', identity], ['E', exportPath], ['F', followVoice], ['F', lateTrack]]) {
    try { await f(); } catch (e) { check(`${name} · crashed`, false, e.stack.split('\n').slice(0, 3).join(' | ')); }
  }
  const fail = rows.filter(r => r.ok === false).length, pass = rows.filter(r => r.ok).length;
  say(`RESULT ${fail ? 'FAIL' : 'PASS'} ${pass}/${rows.length}`);
  fs.mkdirSync(path.dirname(REPORT), { recursive: true });
  fs.writeFileSync(REPORT, log.join('\n') + '\n');
})();
