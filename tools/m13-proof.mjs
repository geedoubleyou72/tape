/**
 * M13 proofs (docs/M12-ARCH.md "Build order" + "Proof plan"). Step 1 = the kill gate:
 *   [A] regression: the 20 M9 gate jobs re-rendered by the M13 core through the real render.worker are byte-identical
 *       to proof/m9-golden/job*.wav (+ .f32 core floats). Not identical -> stop (PLAN A4 kill criterion).
 *   [B] chain v2: migration (R2), Robot gating (R3), stageKeys / isNeutral with LFOs (R18), summary (A4.14).
 *   [C] LFO on out.vol: closed-form value per sample (R13–R15), rate, depth, sync, clamp, sum of 2, shapes, slew, random
 *       seed, block-split independence and seek exactness (what preview == export rests on; the worklet half is m13-gate).
 *   [D] robot stages (M13 step 2): ring, bitcrusher, resonator, formant, vocoder — measured on test signals.
 *   [E] LFOs on stage targets: ring.freq (rate + swing), pitch.st, eq band, every stage + 2 LFOs (block splits,
 *       determinism), Robot bypass == plain chain, CPU everything on.
 * Run: node tools/m13-proof.mjs  (or electron with ELECTRON_RUN_AS_NODE=1 — the Windows run; same V8 as the M9 golden files).
 * Report: proof/m13-proof.txt (RESULT line). Writes only under proof/m13-proof/. Desktop\sounds is read, never written.
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { SliceRenderer, BLOCK, stageKeys, CoreError } from '../app/src/shared/dsp/core.mjs';
import { validate, defaults, isNeutral, summary, DRUMS_REMOVED, TARGET_IDS, LFO_SEEDS } from '../app/src/shared/dsp/chain.mjs';
import { ModBus, shape, hashUnit } from '../app/src/shared/dsp/lib/mod.mjs';
import { delayMs } from '../app/src/shared/dsp/stages/delay.mjs';
import { builtins } from '../app/src/shared/dsp/builtins.mjs';
import { FFT } from '../app/src/shared/dsp/lib/fft.mjs';
import { Biquad, coeffs } from '../app/src/shared/dsp/lib/biquad.mjs';
import { bandCentres } from '../app/src/shared/dsp/stages/vocoder.mjs';
import { mtof } from '../app/src/shared/dsp/lib/notes.mjs';

const require = createRequire(import.meta.url);
const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const lib = require(path.join(ROOT, 'tools', 'm9-gate', 'lib.js'));
const wav = require(path.join(ROOT, 'app', 'src', 'main', 'audio', 'wav.js'));
const REPORT = path.join(ROOT, 'proof', 'm13-proof.txt');
const WORK = process.env.M13_WORK || path.join(ROOT, 'proof', 'm13-proof'); // M13_WORK: off-device precheck (no delete there)
const GOLDEN = path.join(ROOT, 'proof', 'm9-golden');
const REAL = path.join(lib.SOUNDS, 'TAPE_2026-11-27_2038.wav'); // the recording the M9 golden jobs 13–20 came from
const rows = [], log = [];
const say = s => { log.push(s); console.log(s); };
const check = (id, ok, note) => { rows.push({ id, ok }); say(`${ok === null ? 'SKIP' : ok ? 'PASS' : 'FAIL'}  ${id}: ${note}`); };
const FS = 48000;

// ---------------------------------------------------------------- [A] regression vs the M9 golden files
async function regression() {
  const { jobs, realMissing } = lib.makeJobs(WORK, { realFile: REAL });
  if (realMissing) check('A · real recording', null, `${path.basename(REAL)} not in Desktop\\sounds — jobs 13–20 skipped`);
  const data = f => { const i = wav.readInfo(f); return fs.readFileSync(f).subarray(i.dataOffset, i.dataOffset + i.dataBytes); };
  let same = 0;
  for (const j of jobs) {
    const g = path.join(GOLDEN, `job${j.id}.wav`), dst = path.join(WORK, `job${j.id}.wav`), raw = path.join(WORK, `job${j.id}.f32`);
    if (!fs.existsSync(g)) { check(`A · job${j.id}`, false, `golden ${g} missing`); continue; }
    const r = await lib.render(j, dst, raw);
    if (!r.ok) { check(`A · job${j.id} ${j.label}`, false, `render failed: ${r.error.stage}: ${r.error.message}`); continue; }
    const wOk = lib.md5(data(dst)) === lib.md5(data(g));
    const fOk = lib.md5(fs.readFileSync(raw)) === lib.md5(fs.readFileSync(g.replace(/\.wav$/, '.f32')));
    if (wOk && fOk) same++;
    check(`A · job${j.id} ${j.label}`, wOk && fOk, `data md5 ${lib.md5(data(dst))} ${wOk ? '==' : '≠'} golden; core floats ${fOk ? 'bit-identical' : 'DIFFER'} (${r.ms} ms)`);
  }
  check('A · regression gate (kill criterion)', same === jobs.length && jobs.length >= 12, `${same}/${jobs.length} M9 jobs byte-identical with the M13 core${realMissing ? ' (synth only)' : ''}`);
}

// ---------------------------------------------------------------- [B] chain v2
function chainV2() {
  const v1on = { v: 1, delay: { on: true, sync: true, note: '1/4', mix: 30 }, drums: { on: true, bpm: 96, swing: 10, steps: { kick: '1000100010001000' } }, out: { vol: 0, lim: true, ceil: -1 } };
  const a = validate(v1on);
  check('B · v1 drums on migrates', a.ok && a.chain.v === 2 && a.chain.tempo === 96 && !('drums' in a.chain) && a.fixes.includes(DRUMS_REMOVED) && Math.abs(delayMs(a.chain) - 625) < 1e-9,
    `v ${a.chain.v}, tempo ${a.chain.tempo}, drums key ${'drums' in a.chain ? 'kept' : 'gone'}, fixes [${a.fixes.join('; ')}], delay 1/4 = ${delayMs(a.chain)} ms`);
  const b = validate({ ...v1on, drums: { on: false, bpm: 140 } });
  check('B · v1 drums off: no "drums removed"', b.ok && b.chain.tempo === 140 && !b.fixes.includes(DRUMS_REMOVED), `tempo ${b.chain.tempo}, fixes [${b.fixes.join('; ') || 'none'}]`);
  const c = validate({ v: 1, eq: { on: true, g: [1, 0, 0, 0, 0, 0, 0, 0, 0, 0] } }, { bpm: 101 });
  check('B · v1 without drums: tempo from Settings', c.chain.tempo === 101 && c.fixes.length === 0, `tempo ${c.chain.tempo}, fixes ${c.fixes.length}`);
  const n = validate({ v: 3 });
  check('B · newer format refused', !n.ok && /newer TAPE \(format 3\)/.test(n.error), n.error);
  const d = defaults({ bpm: 110, lfoSync: true }), rt = validate(d, { bpm: 110, lfoSync: true }), rt2 = validate(JSON.parse(JSON.stringify(rt.chain)));
  check('B · v2 defaults round-trip clean', rt.fixes.length === 0 && JSON.stringify(rt.chain) === JSON.stringify(d) && rt2.fixes.length === 0 && d.lfo.every((l, i) => l.sync && l.seed === LFO_SEEDS[i]) && d.robot.on && isNeutral(d),
    `fixes ${rt.fixes.length}/${rt2.fixes.length}, robot.on ${d.robot.on}, lfo seeds ${d.lfo.map(l => l.seed.toString(16)).join('/')}, synced ${d.lfo.map(l => l.sync).join('/')}, neutral ${isNeutral(d)}`);
  const bad = validate({ v: 2, robot: { on: 'x', ring: { on: true, freq: 99999, shape: 'tri' }, vocoder: { bands: 13 }, crush: { bits: 3.4 } }, lfo: [{ on: true, target: 'drums.bpm', depth: 300, hz: 0 }, { shape: 'wobble', seed: -5 }] });
  const br = bad.chain;
  check('B · v2 clamps + rejects', br.robot.on === true && br.robot.ring.freq === 2000 && br.robot.ring.shape === 'sine' && br.robot.vocoder.bands === 12 && br.robot.crush.bits === 3 && br.lfo[0].target === null && br.lfo[0].depth === 100 && br.lfo[0].hz === 0.05 && br.lfo[1].shape === 'sine' && br.lfo[1].seed === LFO_SEEDS[1],
    `${bad.fixes.length} fixes: ${bad.fixes.join('; ')}`);
  // gating
  const ring = validate({ v: 2, robot: { ring: { on: true } } }).chain;
  const bypass = validate({ v: 2, robot: { on: false, ring: { on: true }, crush: { on: true } } }).chain;
  check('B · Robot bypass = neutral, settings kept (R3)', !isNeutral(ring) && stageKeys(ring).join() === 'ring,out' && isNeutral(bypass) && bypass.robot.ring.on && stageKeys(bypass).join() === 'out',
    `ring on -> [${stageKeys(ring)}], bypassed -> [${stageKeys(bypass)}] neutral ${isNeutral(bypass)}`);
  const voice = validate({ v: 2, robot: { formant: { on: true, shift: 3 }, tune: { on: true } } }).chain;
  const all = validate({ v: 2, pitch: { on: true, st: 1 }, robot: { tune: { on: true }, vocoder: { on: true }, ring: { on: true }, reson: { on: true }, crush: { on: true } }, eq: { on: true, g: [1, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, tone808: { on: true }, chorus: { on: true }, flanger: { on: true }, echo: { on: true }, delay: { on: true } }).chain;
  check('B · stage order R1 (D38)', stageKeys(voice).join() === 'voice,out' && stageKeys(all).join() === 'pitch,voice,vocoder,ring,reson,crush,eq,tone808,chorus,flanger,echo,delay,out', `[${stageKeys(all)}]`);
  const lv = validate({ v: 2, lfo: [{ on: true, target: 'out.vol', depth: 40 }] }).chain;
  const lOff = validate({ v: 2, lfo: [{ on: true, target: 'chorus.depth', depth: 40 }] }).chain;
  const lMix0 = validate({ v: 2, chorus: { on: true, mix: 0 }, lfo: [{ on: true, target: 'chorus.depth', depth: 40 }] }).chain;
  const lEq = validate({ v: 2, eq: { on: true }, lfo: [{ on: true, target: 'eq.4', depth: 40 }] }).chain;
  const lPitch = validate({ v: 2, pitch: { on: true }, lfo: [{ on: true, target: 'pitch.st', depth: 40 }] }).chain;
  const lZero = validate({ v: 2, lfo: [{ on: true, target: 'out.vol', depth: 0 }] }).chain;
  check('B · LFOs and neutral (R18)', !isNeutral(lv) && isNeutral(lOff) && isNeutral(lZero) && stageKeys(lMix0).join() === 'chorus,out' && stageKeys(lEq).join() === 'eq,out' && stageKeys(lPitch).join() === 'pitch,out' && stageKeys(validate({ v: 2, chorus: { on: true, mix: 0 } }).chain).join() === 'out',
    `out.vol LFO neutral ${isNeutral(lv)}; LFO on an off chorus neutral ${isNeutral(lOff)}; depth 0 neutral ${isNeutral(lZero)}; chorus mix 0 + LFO -> [${stageKeys(lMix0)}]; flat EQ + LFO -> [${stageKeys(lEq)}]; pitch 0 st + LFO -> [${stageKeys(lPitch)}]`);
  const sm = summary(validate({ v: 2, robot: { ring: { on: true, freq: 30 } }, lfo: [{ on: true, target: 'ring.freq', shape: 'sine', hz: 2, depth: 40 }] }).chain);
  check('B · summary lists robot stages + LFOs (A4.14)', /ring 30 Hz sine/.test(sm) && /lfo1 ring\.freq sine 2\.0 Hz 40%/.test(sm), sm);
  check('B · LFO target list', TARGET_IDS.length === 24 && TARGET_IDS.includes('reson.tune') && !TARGET_IDS.includes('reson.hz'), `${TARGET_IDS.length} targets: ${TARGET_IDS.join(' ')}`);
  const bi = builtins({ bpm: 120 });
  check('B · built-ins are v2 chains', bi.every(p => p.chain.v === 2 && validate(p.chain).fixes.length === 0), bi.map(p => p.name).join(', '));
  // a robot stage failing mid-render carries its robot.* name (R22 -> D35 opens Robot on that tab)
  const names = [];
  for (const [key, chainOver, want] of [['ring', { ring: { on: true } }, 'robot.ring'], ['crush', { crush: { on: true } }, 'robot.crush'], ['reson', { reson: { on: true } }, 'robot.reson'], ['vocoder', { vocoder: { on: true } }, 'robot.vocoder'], ['voice', { formant: { on: true, shift: 2 } }, 'robot.formant'], ['voice', { tune: { on: true } }, 'robot.tune']]) {
    const r = new SliceRenderer(validate({ v: 2, robot: chainOver }).chain, { rate: FS, channels: 1, frames: 4800 });
    const st = r.stages.find(x => x.key === key); st.obj.process = () => { throw new Error('forced failure'); };
    let err = null; try { r.render([new Float32Array(BLOCK)], BLOCK, (b, k) => { b[0].fill(0.1, 0, k); return k; }); } catch (e) { err = e; }
    names.push({ want, got: err instanceof CoreError ? err.stage : String(err) });
  }
  check('B · robot stage failures carry robot.* names (R22)', names.every(n => n.want === n.got), names.map(n => n.got).join(', '));
}

// ---------------------------------------------------------------- [C] LFO on out.vol
function renderArr(chain, input, { start = 0, splits = [BLOCK], fadeFrames = 0 } = {}) {
  const ch = input.length, r = new SliceRenderer(chain, { rate: FS, channels: ch, frames: input[0].length }, { fadeFrames, start });
  let pos = start; const pull = (bufs, k) => { for (let c = 0; c < ch; c++) bufs[c].set(input[c].subarray(pos, pos + k)); pos += k; return k; };
  const out = Array.from({ length: ch }, () => new Float32Array(r.outFrames)); let w = r.emitted, q = 0;
  while (!r.done) { const k = r.render(out, splits[q++ % splits.length], pull, w); if (!k) break; w += k; }
  return { out, r };
}
const dc = (sec, v = 0.5) => [new Float32Array(Math.round(sec * FS)).fill(v)];
const lfoChain = (lfo, out = { vol: 0, lim: false, ceil: -1 }, extra = {}) => validate({ v: 2, out, lfo, ...extra }).chain;
const toDb = (o, v = 0.5) => Array.from(o, s => 20 * Math.log10(s / v));
const mx = a => { let m = -Infinity; for (const v of a) if (v > m) m = v; return m; }, mn = a => { let m = Infinity; for (const v of a) if (v < m) m = v; return m; };
const same = (a, b) => a.length === b.length && a.every((x, i) => Buffer.compare(Buffer.from(x.buffer), Buffer.from(b[i].buffer)) === 0);

function lfo() {
  // exact closed form, per sample
  const c1 = lfoChain([{ on: true, target: 'out.vol', shape: 'sine', hz: 2, depth: 40 }]);
  const { out } = renderArr(c1, dc(3));
  const db = toDb(out[0]); let maxErr = 0;
  for (let i = 0; i < db.length; i++) maxErr = Math.max(maxErr, Math.abs(db[i] - 7.2 * Math.sin(2 * Math.PI * 2 * i / FS)));
  check('C · value = centre + A·w per sample (R15)', maxErr < 1e-4, `sine 2 Hz depth 40 on Volume 0 dB: A = 0.4 × 18 = 7.2 dB; max error vs formula ${maxErr.toExponential(2)} dB (float32 output)`);
  // measured rate + swing (independent of the formula)
  let ups = []; for (let i = 1; i < db.length; i++) if (db[i - 1] < 0 && db[i] >= 0) ups.push(i - 1 + db[i - 1] / (db[i - 1] - db[i]));
  const per = (ups[ups.length - 1] - ups[0]) / (ups.length - 1) / FS, hi = mx(db), lo = mn(db);
  check('C · LFO rate', Math.abs(per - 0.5) / 0.5 < 0.01, `measured period ${(per * 1000).toFixed(3)} ms (want 500 ±1 %) over ${ups.length - 1} cycles`);
  check('C · LFO depth', Math.abs(hi - 7.2) / 7.2 < 0.02 && Math.abs(-lo - 7.2) / 7.2 < 0.02, `swing ${lo.toFixed(3)} … +${hi.toFixed(3)} dB (want ±7.2 ±2 %)`);
  // sync to tempo: 120 bpm 1/4 = 2 Hz; 90 bpm 1 bar = 0.375 Hz
  const cs = validate({ v: 2, tempo: 90, out: { vol: 0, lim: false }, lfo: [{ on: true, target: 'out.vol', sync: true, note: '1bar', depth: 50 }] }).chain;
  const ds = toDb(renderArr(cs, dc(6)).out[0]); let e2 = 0;
  for (let i = 0; i < ds.length; i++) e2 = Math.max(e2, Math.abs(ds[i] - 9 * Math.sin(2 * Math.PI * 0.375 * i / FS)));
  check('C · LFO sync (tempo 90, 1 bar)', e2 < 1e-4, `= 0.375 Hz; max error ${e2.toExponential(2)} dB`);
  // clamp + set value moves the centre
  const cc = lfoChain([{ on: true, target: 'out.vol', shape: 'sine', hz: 1, depth: 100 }], { vol: 6, lim: false });
  const dcl = toDb(renderArr(cc, dc(2, 0.05), {}).out[0], 0.05);
  check('C · clamped at the range ends, centred on the set value', Math.abs(mx(dcl) - 12) < 1e-4 && Math.abs(mn(dcl) - (6 - 18)) < 1e-3, `Volume +6 dB, depth 100 (±18): ${mn(dcl).toFixed(3)} … ${mx(dcl).toFixed(3)} dB (want −12 … +12 clamped)`);
  // two LFOs on one target add (D41)
  const c2 = lfoChain([{ on: true, target: 'out.vol', shape: 'sine', hz: 1, depth: 30 }, { on: true, target: 'out.vol', shape: 'triangle', hz: 0.5, depth: 20 }]);
  const d2 = toDb(renderArr(c2, dc(4)).out[0]); let e3 = 0;
  for (let i = 0; i < d2.length; i++) { const w = shape('triangle', 0.5 * i / FS, 0, 0); e3 = Math.max(e3, Math.abs(d2[i] - (5.4 * Math.sin(2 * Math.PI * i / FS) + 3.6 * w))); }
  check('C · two LFOs on one target add (D41)', e3 < 1e-4, `sine 1 Hz 30 % + triangle 0.5 Hz 20 %: max error ${e3.toExponential(2)} dB`);
  // shapes + slew
  const A = 9, maxStep = 2 * A / (0.001 * FS);
  for (const sh of ['triangle', 'square', 'saw', 'random']) {
    const cx = lfoChain([{ on: true, target: 'out.vol', shape: sh, hz: 3, depth: 50 }]);
    const d = toDb(renderArr(cx, dc(2)).out[0]); let step = 0, e = 0;
    for (let i = 1; i < d.length; i++) step = Math.max(step, Math.abs(d[i] - d[i - 1]));
    for (let i = 0; i < d.length; i++) e = Math.max(e, Math.abs(d[i] - A * shape(sh, 3 * i / FS, Math.min(0.25, 0.001 * 3 / 2), LFO_SEEDS[0])));
    const lo = mn(d), hi = mx(d);
    check(`C · shape ${sh}`, e < 1e-4 && step <= maxStep * 1.001 + 1e-6 && (sh === 'random' || (hi > A * 0.99 && lo < -A * 0.99)),
      `3 Hz depth 50: range ${lo.toFixed(2)} … ${hi.toFixed(2)} dB, largest step ${step.toFixed(4)} dB/sample (1 ms slew limit ${maxStep.toFixed(4)}), formula error ${e.toExponential(1)}`);
  }
  // random: seeded, stored per LFO, same pattern every render; different seed -> different pattern; held per cycle
  const cr = s => lfoChain([{ on: true, target: 'out.vol', shape: 'random', hz: 4, depth: 60, seed: s }]);
  const r1 = renderArr(cr(1234), dc(2)).out, r2 = renderArr(cr(1234), dc(2)).out, r3 = renderArr(cr(99), dc(2)).out;
  const mid = toDb(r1[0]).filter((_, i) => i % (FS / 4) === FS / 8).map(v => v.toFixed(4));
  const want = Array.from({ length: mid.length }, (_, k) => (10.8 * hashUnit(1234, k)).toFixed(4));
  check('C · random LFO seeded (R14)', same(r1, r2) && !same(r1, r3) && mid.join() === want.join(), `seed 1234 twice identical; seed 99 differs; mid-cycle values ${mid.slice(0, 4).join(', ')} … = 10.8 × hash(seed, k)`);
  // preview == export rests on: any block split, and a cold start mid-slice (seek, E14) lands on the same samples
  const noise = (() => { let s = 7; const d = new Float32Array(5 * FS); for (let i = 0; i < d.length; i++) { s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0; d[i] = (s / 4294967296 - 0.5) * 0.4; } return [d, d.map(v => -v * 0.7)]; })();
  const cn = lfoChain([{ on: true, target: 'out.vol', shape: 'random', hz: 5, depth: 70, seed: 42 }, { on: true, target: 'out.vol', shape: 'saw', hz: 1.3, depth: 30 }], { vol: -3, lim: true, ceil: -1 });
  const base = renderArr(cn, noise, { fadeFrames: 240 }).out;
  const split = renderArr(cn, noise, { fadeFrames: 240, splits: [1, 37, 128, 91, 7, 128, 64] }).out;
  check('C · block-split independent (worklet quanta vs worker blocks)', same(base, split), `2 LFOs on Volume + limiter, stereo noise 5 s: 128-frame blocks == 1/37/128/91/7/128/64 splits, bit-identical`);
  const cnl = lfoChain(cn.lfo, { vol: -3, lim: false, ceil: -1 });
  const full = renderArr(cnl, noise).out, at = Math.round(2.345 * FS), seek = renderArr(cnl, noise, { start: at }).out;
  check('C · seek lands on the same samples (closed-form phase)', seek.every((d, c) => Buffer.compare(Buffer.from(d.buffer, at * 4), Buffer.from(full[c].buffer, at * 4)) === 0),
    `cold start at frame ${at} (2.345 s) == the full render from there, bit-identical (limiter off: its look-ahead state is E14's known seek difference)`);
  // latency in front: LFO clock = output frame (R13) — with the limiter (latency 104) the swing still starts at output frame 0
  const cl = lfoChain([{ on: true, target: 'out.vol', shape: 'sine', hz: 2, depth: 40 }], { vol: -12, lim: true, ceil: -1 });
  const dl = toDb(renderArr(cl, dc(1)).out[0]); let e4 = 0;
  for (let i = 200; i < dl.length; i++) e4 = Math.max(e4, Math.abs(dl[i] - (-12 + 7.2 * Math.sin(2 * Math.PI * 2 * i / FS))));
  check('C · LFO phase = output frame through latency (R13)', e4 < 1e-3, `limiter on (latency 104, no reduction at −12 dB): output dB vs −12 + 7.2·sin(2π·2·i/fs), max error ${e4.toExponential(2)} dB`);
  // CPU of the modulated path
  const time = ch => { renderArr(ch, noise); const t0 = process.hrtime.bigint(); renderArr(ch, noise); return Number(process.hrtime.bigint() - t0) / 1e6 / 5; };
  const plain = validate({ ...cn, lfo: undefined }).chain, mWith = time(cn), mWithout = time(plain);
  check('C · cost of the modulated path', mWith - mWithout < 10, `Volume + limiter, stereo: ${mWithout.toFixed(1)} ms per audio s plain, ${mWith.toFixed(1)} with 2 LFOs on Volume (+${(mWith - mWithout).toFixed(1)}; pass < +10)`);
}

// ---------------------------------------------------------------- [D] robot stages
const sine = (f, db, sec, ph = 0) => { const a = 10 ** (db / 20), n = Math.round(sec * FS), d = new Float32Array(n); for (let i = 0; i < n; i++) d[i] = a * Math.sin(2 * Math.PI * f * i / FS + ph); return d; };
function white(sec, db, seed = 1) { let s = seed >>> 0; const n = Math.round(sec * FS), d = new Float32Array(n), g = 10 ** (db / 20) * Math.sqrt(3); for (let i = 0; i < n; i++) { s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0; d[i] = g * (s / 2147483648 - 1); } return d; }
function pink(sec, db, seed = 1) {
  let s = seed >>> 0; const rnd = () => { s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0; return s / 2147483648 - 1; };
  const n = Math.round(sec * FS), d = new Float32Array(n); let b0 = 0, b1 = 0, b2 = 0, ss = 0;
  for (let i = 0; i < n; i++) { const w = rnd(); b0 = 0.99765 * b0 + w * 0.099046; b1 = 0.963 * b1 + w * 0.2965164; b2 = 0.57 * b2 + w * 1.0526913; d[i] = b0 + b1 + b2 + w * 0.1848; ss += d[i] * d[i]; }
  const g = 10 ** (db / 20) / Math.sqrt(ss / n); for (let i = 0; i < n; i++) d[i] *= g; return d;
}
const rmsDb = (d, a = 0, b = d.length) => { let s = 0; for (let i = a; i < b; i++) s += d[i] * d[i]; return 10 * Math.log10(s / (b - a)); };
function goertzelDb(d, f, a, b) {
  const w = 2 * Math.PI * f / FS, n = b - a; let re = 0, im = 0, ws = 0;
  for (let i = 0; i < n; i++) { const h = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / n); ws += h; re += d[a + i] * h * Math.cos(w * i); im -= d[a + i] * h * Math.sin(w * i); }
  return 20 * Math.log10(2 * Math.hypot(re, im) / ws + 1e-30);
}
/** Averaged power spectrum (Hann, 50 % overlap), size N: { db[], hz per bin }. */
function spectrum(d, N, a = 0, b = d.length) {
  const f = new FFT(N), P = new Float64Array(N / 2 + 1), re = new Float64Array(N), im = new Float64Array(N); let cnt = 0;
  for (let s = a; s + N <= b; s += N / 2) {
    for (let i = 0; i < N; i++) { re[i] = d[s + i] * (0.5 - 0.5 * Math.cos(2 * Math.PI * i / N)); im[i] = 0; }
    f.transform(re, im); for (let k = 0; k <= N / 2; k++) P[k] += re[k] * re[k] + im[k] * im[k]; cnt++;
  }
  return { db: Array.from(P, v => 10 * Math.log10(v / cnt + 1e-30)), bin: FS / N };
}
/** Peak frequency of spectrum S between lo and hi Hz (parabolic on dB). */
function peakHz(S, lo, hi) {
  let kb = -1, vb = -Infinity;
  for (let k = Math.ceil(lo / S.bin); k <= Math.floor(hi / S.bin); k++) if (S.db[k] > vb) { vb = S.db[k]; kb = k; }
  const a = S.db[kb - 1], b = S.db[kb], c = S.db[kb + 1], p = 0.5 * (a - c) / (a - 2 * b + c);
  return (kb + p) * S.bin;
}
/** Fundamental by normalised autocorrelation (independent of the DSP core): f in [lo, hi]. */
function acF0(d, a, b, lo = 60, hi = 500) {
  const n = b - a, best = { lag: 0, v: -Infinity }, ac = lag => { let s = 0, e1 = 0, e2 = 0; for (let i = a; i + lag < b; i++) { s += d[i] * d[i + lag]; e1 += d[i] * d[i]; e2 += d[i + lag] * d[i + lag]; } return s / Math.sqrt(e1 * e2 + 1e-30); };
  for (let lag = Math.floor(FS / hi); lag <= Math.ceil(FS / lo); lag++) { const v = ac(lag); if (v > best.v) { best.v = v; best.lag = lag; } }
  const y0 = ac(best.lag - 1), y1 = best.v, y2 = ac(best.lag + 1), p = 0.5 * (y0 - y2) / (y0 - 2 * y1 + y2);
  return FS / (best.lag + p);
}
/** Synthetic vowel: 120 Hz pulse train through formant resonators F1 700 / F2 1200 (bandwidths 80 / 90 Hz). */
function vowel(sec, f0 = 120, F = [[700, 80], [1200, 90]]) {
  const n = Math.round(sec * FS), d = new Float64Array(n), P = FS / f0;
  for (let i = 0; i < n; i++) d[i] = (i % P) < 1 ? 1 : 0;
  let y = d;
  for (const [fc, bw] of F) {
    const r = Math.exp(-Math.PI * bw / FS), a1 = -2 * r * Math.cos(2 * Math.PI * fc / FS), a2 = r * r, o = new Float64Array(n);
    for (let i = 0; i < n; i++) o[i] = y[i] - a1 * (o[i - 1] || 0) - a2 * (o[i - 2] || 0);
    y = o;
  }
  let pk = 0; for (const v of y) pk = Math.max(pk, Math.abs(v));
  return Float32Array.from(y, v => 0.3 * v / pk);
}
/** F1 of a harmonic signal: harmonic amplitudes (Goertzel at h·f0), parabolic peak in lo..hi. */
function harmonicPeak(d, f0, lo, hi, a, b) {
  const hs = []; for (let h = 1; h * f0 < 3000; h++) hs.push({ f: h * f0, db: goertzelDb(d, h * f0, a, b) });
  let j = -1; for (let i = 1; i < hs.length - 1; i++) if (hs[i].f >= lo && hs[i].f <= hi && (j < 0 || hs[i].db > hs[j].db)) j = i;
  const p = 0.5 * (hs[j - 1].db - hs[j + 1].db) / (hs[j - 1].db - 2 * hs[j].db + hs[j + 1].db);
  return (j + 1 + p) * f0;
}

function robot() {
  const R = (robotOver, extra = {}) => validate({ v: 2, out: { vol: 0, lim: false, ceil: -1 }, robot: robotOver, ...extra }).chain;
  // ring mod
  {
    const x = sine(440, -6, 2), o = renderArr(R({ ring: { on: true, freq: 100 } }), [x]).out[0];
    const l340 = goertzelDb(o, 340, FS / 2, 2 * FS), l540 = goertzelDb(o, 540, FS / 2, 2 * FS), l440 = goertzelDb(o, 440, FS / 2, 2 * FS);
    check('D · ring mod (sine)', Math.abs(l340 + 12) < 0.5 && Math.abs(l540 + 12) < 0.5 && Math.min(l340, l540) - l440 > 40,
      `440 Hz × 100 Hz: 340 Hz ${l340.toFixed(1)} dB, 540 Hz ${l540.toFixed(1)} dB (want −12), 440 Hz ${l440.toFixed(1)} dB (> 40 dB under)`);
    const q = renderArr(R({ ring: { on: true, freq: 100, shape: 'square' } }), [x]).out[0];
    const s1 = goertzelDb(q, 340, FS / 2, 2 * FS), s3a = goertzelDb(q, 140, FS / 2, 2 * FS), s3b = goertzelDb(q, 740, FS / 2, 2 * FS), s5 = goertzelDb(q, 940, FS / 2, 2 * FS);
    check('D · ring mod (square)', s3a - s1 > -12 && s3b - s1 > -12 && s5 - s1 > -16 && s3a - s1 < -7,
      `fc sidebands ${s1.toFixed(1)} dB; 3fc 140/740 Hz ${s3a.toFixed(1)}/${s3b.toFixed(1)} dB (square: −9.5 under); 5fc 940 Hz ${s5.toFixed(1)} dB`);
  }
  // bitcrusher
  {
    const x = sine(440, -1, 1), o = renderArr(R({ crush: { on: true, bits: 5, rate: 6000 } }), [x]).out[0];
    const step = 2 ** -4; let off = 0; for (const v of o) off = Math.max(off, Math.abs(v / step - Math.round(v / step)));
    const runs = []; let last = 0; for (let i = 1; i < o.length; i++) if (o[i] !== o[i - 1]) { runs.push(i - last); last = i; }
    const bad = runs.filter(r => r % 8 > 1 && r % 8 < 7).length, short = runs.filter(r => r < 7).length;
    const im = goertzelDb(o, 6000 - 440, 0, FS), fu = goertzelDb(o, 440, 0, FS);
    const z = renderArr(R({ crush: { on: true, bits: 3, rate: 3000 } }), [new Float32Array(FS)]).out[0].every(v => v === 0);
    check('D · bitcrusher', off < 1e-6 && bad === 0 && short === 0 && im - fu > -40 && z,
      `5 bit / 6 kHz on 440 Hz: every sample on the 2^−4 grid (max off ${off.toExponential(1)} steps); ${runs.length} holds, all 8 ±1 frames (or multiples where the level repeats), ${short} shorter; alias at 5560 Hz ${(im - fu).toFixed(1)} dB re 440 Hz; silence stays 0: ${z}`);
  }
  // resonator
  {
    const x = white(6, -20), o = renderArr(R({ reson: { on: true, note: 57, fb: 85, damp: 30, mix: 100 } }), [x]).out[0];
    const S = spectrum(o, 32768, FS), p1 = peakHz(S, 150, 300), p2 = peakHz(S, 400, 480), p3 = peakHz(S, 620, 700);
    const e = [p1 / 220, p2 / 440, p3 / 660].map(v => Math.abs(v - 1));
    check('D · resonator', e.every(v => v < 0.01), `white noise, A3: peaks ${p1.toFixed(1)} / ${p2.toFixed(1)} / ${p3.toFixed(1)} Hz (want 220 / 440 / 660 ±1 %)`);
    const h = renderArr(R({ reson: { on: true, by: 'hz', hz: 1000, fb: 90, damp: 0, mix: 100 } }), [x]).out[0], ph = peakHz(spectrum(h, 32768, FS), 900, 1100);
    check('D · resonator (Hz mode, no damping)', Math.abs(ph / 1000 - 1) < 0.01, `1000 Hz: peak ${ph.toFixed(1)} Hz`);
  }
  // formant
  {
    const x = vowel(3), a = FS, b = 3 * FS;
    const o = renderArr(R({ formant: { on: true, shift: 4 } }), [x]).out[0], d = renderArr(R({ formant: { on: true, shift: -4 } }), [x]).out[0];
    const f1i = harmonicPeak(x, 120, 400, 1000, a, b), f1o = harmonicPeak(o, 120, 500, 1200, a, b), f1d = harmonicPeak(d, 120, 300, 900, a, b);
    const f0i = acF0(x, a, a + FS / 2), f0o = acF0(o, a, a + FS / 2), cents = 1200 * Math.log2(f0o / f0i);
    const r = f1o / f1i, rd = f1d / f1i, want = 2 ** (4 / 12);
    check('D · formant', Math.abs(r / want - 1) < 0.05 && Math.abs(rd * want - 1) < 0.05 && Math.abs(cents) < 10,
      `vowel 120 Hz F1 ${f1i.toFixed(0)} Hz: +4 st -> ${f1o.toFixed(0)} Hz (×${r.toFixed(3)}, want ×${want.toFixed(3)} ±5 %), −4 st -> ${f1d.toFixed(0)} Hz (×${rd.toFixed(3)}); f0 ${f0i.toFixed(2)} -> ${f0o.toFixed(2)} Hz (${cents.toFixed(1)} cents, autocorrelation)`);
    const id = renderArr(R({ formant: { on: true, shift: 0 }, tune: { on: true } }), [x, x]);
    let md = 0; for (let i = 0; i < x.length; i++) md = Math.max(md, Math.abs(id.out[0][i] - x[i]));
    check('D · voice engine at identity', md < 1e-6 && id.r.latency === 4096, `formant 0 (stage built by Robot pitch on, no track: PSOLA 1:1, latency 4096 since M14): max |out − in| ${md.toExponential(1)}, latency ${id.r.latency} compensated`);
  }
  // vocoder
  {
    const p = pink(6, -18, 11);
    const lv = [];
    for (const B of [8, 16, 32]) for (const car of ['saw', 'buzz', 'chord']) lv.push(`${B}/${car} ${rmsDb(renderArr(R({ vocoder: { on: true, bands: B, carrier: car, sib: 0 } }), [p]).out[0], FS, 6 * FS).toFixed(2)}`);
    check('D · vocoder level (make-up)', lv.every(s => Math.abs(+s.split(' ')[1] + 18) <= 1), `pink −18 dBFS in -> ${lv.join(', ')} dBFS (want −18 ±1)`);
    const o = renderArr(R({ vocoder: { on: true, bands: 16, carrier: 'saw', note: 38 } }), [p]).out[0];
    const S = spectrum(o, 32768, FS), f0 = mtof(38), pk = [];
    for (let k = Math.ceil(110 / S.bin); k < Math.floor(4000 / S.bin); k++) if (S.db[k] > S.db[k - 1] && S.db[k] >= S.db[k + 1] && S.db[k] > Math.max(...S.db.slice(k - 20, k + 21).filter((_, j) => j !== 20)) && S.db[k] > -90) pk.push(k * S.bin);
    const off = pk.map(f => Math.abs(f / (f0 * Math.round(f / f0)) - 1)), worst = Math.max(...off);
    check('D · vocoder carrier = D2 harmonics', pk.length >= 20 && worst < 0.01, `${pk.length} spectral peaks 110 Hz–4 kHz, all within ${(worst * 100).toFixed(2)} % of k × ${f0.toFixed(2)} Hz (want ±1 %)`);
    // per-band envelopes: bursts gated independently in 4 separated bands -> each output band follows its own input
    const B = 16, { f, q } = bandCentres(B, FS), test = [1, 5, 9, 13], n = 4 * FS, x = new Float32Array(n), env = {};
    for (const k of test) {
      const nz = white(4, -14, 100 + k), bp1 = new Biquad(1, coeffs('bp', FS, f[k], q)), bp2 = new Biquad(1, coeffs('bp', FS, f[k], q));
      let s = 0x1234 + k; const gate = Array.from({ length: 40 }, () => { s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0; return s & 1; });
      env[k] = gate;
      for (let i = 0; i < n; i++) x[i] += bp2.tick(bp1.tick(nz[i], 0), 0) * gate[Math.floor(i / (FS / 10))];
    }
    const ov = renderArr(R({ vocoder: { on: true, bands: B, carrier: 'buzz', note: 30, att: 2, rel: 20, sib: 0 } }), [x]).out[0];
    const bandEnv = (d, k) => {
      const bp1 = new Biquad(1, coeffs('bp', FS, f[k], q)), bp2 = new Biquad(1, coeffs('bp', FS, f[k], q)), e = [];
      let acc = 0; for (let i = 0; i < n; i++) { const v = bp2.tick(bp1.tick(d[i], 0), 0); acc += v * v; if ((i + 1) % (FS / 10) === 0) { e.push(Math.sqrt(acc)); acc = 0; } }
      return e;
    };
    const corr = test.map(k => {
      const g = bandEnv(x, k), e = bandEnv(ov, k), mg = g.reduce((a, b) => a + b) / g.length, me = e.reduce((a, b) => a + b) / e.length;
      let sxy = 0, sxx = 0, syy = 0; for (let i = 0; i < g.length; i++) { sxy += (g[i] - mg) * (e[i] - me); sxx += (g[i] - mg) ** 2; syy += (e[i] - me) ** 2; }
      return sxy / Math.sqrt(sxx * syy);
    });
    check('D · vocoder band envelopes', corr.every(c => c > 0.9), `16 bands, noise bursts gated independently in bands ${test.join('/')} (${test.map(k => f[k].toFixed(0)).join('/')} Hz): output band envelope vs input band envelope (100 ms windows) corr ${corr.map(c => c.toFixed(3)).join(' / ')} (want > 0.9)`);
  }
}

// ---------------------------------------------------------------- [E] LFOs on stage targets
function zcFreqs(d, a, b) { // per-cycle frequency from interpolated rising zero crossings: [{t (frames), f}]
  const z = []; for (let i = a + 1; i < b; i++) if (d[i - 1] < 0 && d[i] >= 0) z.push(i - 1 + d[i - 1] / (d[i - 1] - d[i]));
  return z.slice(1).map((t, j) => ({ t: (t + z[j]) / 2, f: FS / (t - z[j]) }));
}
function stageLfos() {
  // ring.freq: DC in -> output = carrier; its frequency must follow 200·2^(A·w), A = 0.4 × half of log2(2000/20)
  {
    const c = validate({ v: 2, out: { vol: 0, lim: false }, robot: { ring: { on: true, freq: 200 } }, lfo: [{ on: true, target: 'ring.freq', shape: 'sine', hz: 0.5, depth: 40 }] }).chain;
    const o = renderArr(c, dc(6)).out[0], A = 0.4 * Math.log2(100) / 2;
    const fr = zcFreqs(o, 0, o.length); let err = 0; for (const { t, f } of fr) err = Math.max(err, Math.abs(f / (200 * 2 ** (A * Math.sin(2 * Math.PI * 0.5 * t / FS))) - 1));
    const lo = Math.min(...fr.map(v => v.f)), hi = Math.max(...fr.map(v => v.f));
    const ups = []; for (let j = 1; j < fr.length; j++) { const p = Math.log2(fr[j - 1].f / 200), q = Math.log2(fr[j].f / 200); if (p < 0 && q >= 0) ups.push(fr[j - 1].t + (fr[j].t - fr[j - 1].t) * (-p) / (q - p)); }
    const per = (ups[ups.length - 1] - ups[0]) / (ups.length - 1) / FS;
    check('E · LFO on ring.freq: rate', Math.abs(per - 2) / 2 < 0.01, `carrier frequency swings with period ${(per * 1000).toFixed(1)} ms (want 2000 ±1 %)`);
    check('E · LFO on ring.freq: swing (log scale)', err < 0.02 && Math.abs(lo / (200 * 2 ** -A) - 1) < 0.02 && Math.abs(hi / (200 * 2 ** A) - 1) < 0.02,
      `200 Hz, depth 40 = ±${A.toFixed(3)} oct: measured ${lo.toFixed(1)} … ${hi.toFixed(1)} Hz (want ${(200 * 2 ** -A).toFixed(1)} … ${(200 * 2 ** A).toFixed(1)}), per-cycle max error ${(err * 100).toFixed(2)} % (want < 2 %)`);
  }
  // pitch.st: 440 Hz through the PV with an LFO ±3 st at 0.5 Hz -> measured pitch follows it
  {
    const c = validate({ v: 2, out: { vol: 0, lim: false }, pitch: { on: true, st: 0 }, lfo: [{ on: true, target: 'pitch.st', shape: 'sine', hz: 0.5, depth: 25 }] }).chain;
    const x = sine(440, -12, 5), o = renderArr(c, [x]).out[0], W = 960; let err = 0, n = 0;
    for (let a = FS / 4; a + W < o.length - FS / 4; a += W) {
      const fr = zcFreqs(o, a, a + W); if (fr.length < 3) continue;
      const f = fr.reduce((s, v) => s + v.f, 0) / fr.length, t = a + W / 2, want = 440 * 2 ** (3 * Math.sin(2 * Math.PI * 0.5 * t / FS) / 12);
      err = Math.max(err, Math.abs(1200 * Math.log2(f / want))); n++;
    }
    check('E · LFO on pitch.st', err < 25 && o.length === x.length, `440 Hz, Pitch 0 st + LFO ±3 st at 0.5 Hz: ${n} windows of 20 ms, measured pitch vs 440·2^(3·sin/12) max ${err.toFixed(1)} cents (per-hop steps, pass < 25); length ${o.length} = source`);
  }
  // eq band: 1 kHz band swings ±6 dB around its set value
  {
    const c = validate({ v: 2, out: { vol: 0, lim: false }, eq: { on: true }, lfo: [{ on: true, target: 'eq.5', shape: 'square', hz: 0.5, depth: 50 }] }).chain;
    const x = sine(1000, -20, 4), o = renderArr(c, [x]).out[0];
    const up = rmsDb(o, Math.round(0.1 * FS), Math.round(0.9 * FS)) - rmsDb(x, Math.round(0.1 * FS), Math.round(0.9 * FS));
    const dn = rmsDb(o, Math.round(1.1 * FS), Math.round(1.9 * FS)) - rmsDb(x, Math.round(1.1 * FS), Math.round(1.9 * FS));
    check('E · LFO on an EQ band', Math.abs(up - 6) < 0.3 && Math.abs(dn + 6) < 0.3, `1 kHz band flat + square LFO depth 50 (±6 dB): 1 kHz tone ${up.toFixed(2)} dB in the high half, ${dn.toFixed(2)} dB in the low half`);
  }
  // every stage + 2 LFOs: block-split independent, deterministic, robot bypass == plain chain
  const every = {
    v: 2, tempo: 128, pitch: { on: true, st: 2, speed: 1.1 },
    robot: { formant: { on: true, shift: -3 }, vocoder: { on: true, mix: 40 }, ring: { on: true, freq: 55, mix: 50 }, reson: { on: true, mix: 30 }, crush: { on: true, bits: 10, rate: 16000, mix: 50 } },
    eq: { on: true, g: [2, 0, 0, 0, 0, 0, 0, 0, 0, 2] }, tone808: { on: true }, chorus: { on: true }, flanger: { on: true }, echo: { on: true }, delay: { on: true },
    out: { vol: 0, lim: true, ceil: -1 },
    lfo: [{ on: true, target: 'ring.freq', shape: 'random', sync: true, note: '1/8', depth: 60, seed: 9 }, { on: true, target: 'formant.shift', shape: 'triangle', hz: 0.7, depth: 30 }],
  };
  const st = [sine(220, -12, 6), sine(330, -15, 6, 1)].map((d, c) => { const w = white(6, -30, 5 + c); return d.map((v, i) => v + w[i]); });
  const ce = validate(every).chain;
  const a1 = renderArr(ce, st, { fadeFrames: 240 }), a2 = renderArr(ce, st, { fadeFrames: 240 }), a3 = renderArr(ce, st, { fadeFrames: 240, splits: [1, 37, 128, 91, 7, 128, 64] });
  check('E · everything on + 2 LFOs: deterministic + block-split independent', same(a1.out, a2.out) && same(a1.out, a3.out),
    `[${stageKeys(ce)}], latency ${a1.r.latency}: render twice identical, odd block splits identical (${a1.out[0].length} frames)`);
  const plain = validate({ ...every, robot: undefined, lfo: undefined }).chain, byp = validate({ ...every, robot: { ...every.robot, on: false }, lfo: [{ on: false }, { on: false }] }).chain;
  check('E · Robot bypass == the chain without robot stages', same(renderArr(plain, st).out, renderArr(byp, st).out), `bypass keys [${stageKeys(byp)}]`);
  const time = ch => { const t0 = process.hrtime.bigint(); renderArr(ch, st); return Number(process.hrtime.bigint() - t0) / 1e6 / 6; };
  const v32 = validate({ ...every, robot: { ...every.robot, vocoder: { on: true, bands: 32, mix: 40 } } }).chain; time(v32);
  const ms = time(v32);
  check('E · CPU everything on (32-band vocoder, 2 LFOs, stereo)', ms <= 300, `${ms.toFixed(0)} ms per audio s (pass ≤ 300 on wut-da-shop)`);
}

// ---------------------------------------------------------------- run
(async () => {
  say(`TAPE M13 proof (steps 1+2: chain v2, ModBus, regression gate, robot stages, stage LFOs) — ${new Date().toString()}`);
  say(`node ${process.versions.node} · V8 ${process.versions.v8}${process.versions.electron ? ` · electron ${process.versions.electron}` : ''} · ${os.type()} ${os.release()}`);
  say('');
  try { await regression(); } catch (e) { check('A · regression', false, `crashed: ${e.stack}`); }
  try { chainV2(); } catch (e) { check('B · chain v2', false, `crashed: ${e.stack}`); }
  try { lfo(); } catch (e) { check('C · LFO', false, `crashed: ${e.stack}`); }
  try { robot(); } catch (e) { check('D · robot stages', false, `crashed: ${e.stack}`); }
  try { stageLfos(); } catch (e) { check('E · stage LFOs', false, `crashed: ${e.stack}`); }
  const pass = rows.filter(r => r.ok === true).length, fail = rows.filter(r => r.ok === false).length, skip = rows.filter(r => r.ok === null).length;
  say('');
  say(`RESULT ${fail ? 'FAIL' : 'PASS'} ${pass}/${pass + fail}${skip ? ` (${skip} skipped)` : ''}`);
  fs.mkdirSync(path.dirname(REPORT), { recursive: true });
  fs.writeFileSync(REPORT, log.join('\r\n') + '\r\n');
  process.exitCode = fail ? 1 : 0;
})();
