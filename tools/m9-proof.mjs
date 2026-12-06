/**
 * M9 stage proofs (docs/M8-ARCH.md "Proof plan"): each effect measured on generated test signals through the
 * real DSP core (app/src/shared/dsp/core.mjs). Host-independent maths; "preview == export" per stage is
 * tools/m9-gate (Electron). Run: node tools/m9-proof.mjs  (or electron with ELECTRON_RUN_AS_NODE=1).
 * Report: proof/m9-proof.txt (RESULT line).
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { SliceRenderer, BLOCK, stageKeys, outFramesFor } from '../app/src/shared/dsp/core.mjs';
import { validate, defaults, VERSION } from '../app/src/shared/dsp/chain.mjs';
import { delayMs } from '../app/src/shared/dsp/stages/delay.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const REPORT = process.argv.includes('--report') ? process.argv[process.argv.indexOf('--report') + 1] : path.join(ROOT, 'proof', 'm9-proof.txt');
const rows = [], log = [];
const say = s => { log.push(s); console.log(s); };
const check = (id, ok, note) => { rows.push({ id, ok }); say(`${ok === null ? 'SKIP' : ok ? 'PASS' : 'FAIL'}  ${id}: ${note}`); };

// ---------------------------------------------------------------- helpers
const FS = 48000;
const chainOf = over => { const c = defaults({ limiter: false }); for (const [g, v] of Object.entries(over)) c[g] = { ...c[g], ...v }; return validate(c).chain; };
const sine = (f, db, sec, fs = FS, ph = 0) => { const a = 10 ** (db / 20), n = Math.round(sec * fs), d = new Float32Array(n); for (let i = 0; i < n; i++) d[i] = a * Math.sin(2 * Math.PI * f * i / fs + ph); return d; };
const zeros = (sec, fs = FS) => new Float32Array(Math.round(sec * fs));
const clicks = (sec, at, amp = 0.5, fs = FS) => { const d = zeros(sec, fs); for (const t of at) d[Math.round(t * fs)] = amp; return d; };
function pink(sec, db, seed = 1, fs = FS) {
  let s = seed >>> 0; const rnd = () => { s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0; return s / 2147483648 - 1; };
  const n = Math.round(sec * fs), d = new Float32Array(n); let b0 = 0, b1 = 0, b2 = 0, pk = 0;
  for (let i = 0; i < n; i++) { const w = rnd(); b0 = 0.99765 * b0 + w * 0.099046; b1 = 0.963 * b1 + w * 0.2965164; b2 = 0.57 * b2 + w * 1.0526913; d[i] = b0 + b1 + b2 + w * 0.1848; pk = Math.max(pk, Math.abs(d[i])); }
  const g = 10 ** (db / 20) / pk; for (let i = 0; i < n; i++) d[i] *= g; return d;
}
/** Render planar input through the core in 128-frame blocks (exactly as both hosts do). */
function render(chain, input, fs = FS, opts = {}) {
  const ch = input.length, frames = input[0].length;
  const r = new SliceRenderer(chain, { rate: fs, channels: ch, frames }, { fadeFrames: opts.fadeFrames || 0 });
  const out = Array.from({ length: ch }, () => new Float32Array(r.outFrames));
  let pos = 0;
  const pull = (bufs, k) => { for (let c = 0; c < ch; c++) bufs[c].set(input[c].subarray(pos, pos + k)); pos += k; return k; };
  const view = Array.from({ length: ch });
  let w = 0;
  while (!r.done) { for (let c = 0; c < ch; c++) view[c] = out[c]; const k = r.render(view, BLOCK, pull, w); if (!k) break; w += k; }
  return { out, frames: w, renderer: r };
}
const rmsDb = (d, a = 0, b = d.length) => { let s = 0; for (let i = a; i < b; i++) s += d[i] * d[i]; return 10 * Math.log10(s / (b - a)); };
function goertzelDb(d, f, fs, a, b) { // amplitude of f in d[a..b) (Hann), dB re full scale sine
  const w = 2 * Math.PI * f / fs, n = b - a; let re = 0, im = 0, ws = 0;
  for (let i = 0; i < n; i++) { const h = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / n); ws += h; re += d[a + i] * h * Math.cos(w * i); im -= d[a + i] * h * Math.sin(w * i); }
  return 20 * Math.log10(2 * Math.hypot(re, im) / ws);
}
function freqZc(d, fs, a, b) { // frequency by interpolated rising zero crossings
  let first = -1, last = -1, count = 0;
  for (let i = a + 1; i < b; i++) if (d[i - 1] < 0 && d[i] >= 0) { const t = i - 1 + d[i - 1] / (d[i - 1] - d[i]); if (first < 0) first = t; else count++; last = t; }
  return count > 0 ? count * fs / (last - first) : 0;
}
function envelope(d, fs, winMs) { const w = Math.round(fs * winMs / 1000), n = Math.floor(d.length / w), e = new Float64Array(n); for (let k = 0; k < n; k++) { let s = 0; for (let i = 0; i < w; i++) s += d[k * w + i] ** 2; e[k] = Math.sqrt(s / w); } return { e, dt: winMs / 1000 }; }
function period(e, dt, expect) { // autocorrelation peak near `expect` seconds, parabolic refinement
  const m = e.reduce((a, b) => a + b, 0) / e.length, x = e.map(v => v - m);
  const ac = lag => { let s = 0; for (let i = 0; i + lag < x.length; i++) s += x[i] * x[i + lag]; return s / (x.length - lag); };
  const lo = Math.floor(0.75 * expect / dt), hi = Math.ceil(1.25 * expect / dt);
  let best = lo, bv = -Infinity; for (let l = lo; l <= hi; l++) { const v = ac(l); if (v > bv) { bv = v; best = l; } }
  const y0 = ac(best - 1), y1 = bv, y2 = ac(best + 1), off = (y0 - y2) / (2 * (y0 - 2 * y1 + y2)) || 0;
  return (best + off) * dt;
}
function truePeakDb(d) { // independent reference: 8× oversampling, 64-tap Blackman-windowed sinc per phase
  const H = 32; let p = 0;
  for (let i = 0; i < d.length; i++) {
    p = Math.max(p, Math.abs(d[i]));
    for (let ph = 1; ph < 8; ph++) {
      const f = ph / 8; let s = 0;
      for (let k = -H + 1; k <= H; k++) { const j = i + k; if (j < 0 || j >= d.length) continue; const u = k - f, x = (u + H) / (2 * H); const w = 0.42 - 0.5 * Math.cos(2 * Math.PI * x) + 0.08 * Math.cos(4 * Math.PI * x); s += d[j] * (Math.sin(Math.PI * u) / (Math.PI * u)) * w; }
      p = Math.max(p, Math.abs(s));
    }
  }
  return 20 * Math.log10(p);
}
const md5 = arr => { const h = crypto.createHash('md5'); for (const a of arr) h.update(Buffer.from(a.buffer, a.byteOffset, a.byteLength)); return h.digest('hex'); };
const peakNear = (d, fs, t, ms = 5) => { const a = Math.max(0, Math.round((t - ms / 1000) * fs)), b = Math.min(d.length, Math.round((t + ms / 1000) * fs)); let bi = a, bv = 0; for (let i = a; i < b; i++) if (Math.abs(d[i]) > bv) { bv = Math.abs(d[i]); bi = i; } return { t: bi / fs, v: bv }; };

say(`TAPE M9 stage proofs — ${new Date().toString()}`);
say(`node ${process.version} · ${process.platform}/${process.arch}`);
say('');

// ---------------------------------------------------------------- chain rules
{
  const v = validate({ v: 1, out: { vol: 40, ceil: -9 }, echo: { repeats: 3.6, time: 5 }, eq: { g: [1, 2] }, bogus: 1 });
  check('chain validate clamps + fills', v.ok && v.chain.out.vol === 12 && v.chain.out.ceil === -6 && v.chain.echo.repeats === 4 && v.chain.echo.time === 50 && v.chain.eq.g.length === 10 && !('bogus' in v.chain),
    `${v.fixes.length} fixes: ${v.fixes.join('; ')}`);
  const nv = validate({ v: VERSION + 1 }); // M13: chain v2 is current
  check('chain from a newer TAPE refused', !nv.ok && /newer TAPE/.test(nv.error), nv.error);
  const id = chainOf({ pitch: { on: true, st: 0, speed: 1 }, eq: { on: true }, chorus: { on: true, mix: 0 } });
  check('identity stages skipped (E4)', stageKeys(id).join(',') === 'out', `pitch 0/1.00×, EQ flat, chorus mix 0 -> stages [${stageKeys(id)}]`);
}

// ---------------------------------------------------------------- output volume
{
  const x = [sine(440, -18, 2)], c = chainOf({ out: { vol: 6, lim: false } });
  const { out } = render(c, x);
  const d = rmsDb(out[0], 4800, 91200) - rmsDb(x[0], 4800, 91200);
  check('volume +6 dB', Math.abs(d - 6) <= 0.1, `RMS change ${d.toFixed(3)} dB (want 6.0 ± 0.1)`);
}

// ---------------------------------------------------------------- EQ
{
  const HZ = [31, 62, 125, 250, 500, 1000, 2000, 4000, 8000, 16000], sec = 3;
  const mix = new Float32Array(sec * FS);
  for (const f of HZ) { const s = sine(f, -30, sec); for (let i = 0; i < mix.length; i++) mix[i] += s[i]; }
  const a = FS, b = 3 * FS - 4800; // steady region
  const base = HZ.map(f => goertzelDb(mix, f, FS, a, b));
  let worst = '', ok = true;
  for (let k = 0; k < 10; k++) {
    const g = new Array(10).fill(0); g[k] = 12;
    const { out } = render(chainOf({ eq: { on: true, g } }), [mix]);
    const gain = HZ.map((f, i) => goertzelDb(out[0], f, FS, a, b) - base[i]);
    const nb = [k - 1, k + 1].filter(i => i >= 0 && i < 10).map(i => gain[i]);
    const bandOk = Math.abs(gain[k] - 12) <= 1 && nb.every(v => v < 6);
    if (!bandOk) ok = false;
    worst += `${HZ[k] >= 1000 ? HZ[k] / 1000 + 'k' : HZ[k]}: ${gain[k].toFixed(2)} (nb ${nb.map(v => v.toFixed(1)).join('/')})  `;
  }
  check('EQ each band +12 dB', ok, worst.trim());
}

// ---------------------------------------------------------------- echo
{
  const x = [clicks(7, [0.5])], c = chainOf({ echo: { on: true, time: 380, repeats: 4, tone: 12000, mix: 50 } });
  const { out } = render(c, x);
  const wet = out[0].map((v, i) => v - x[0][i]);
  const pk = [1, 2, 3, 4].map(k => peakNear(wet, FS, 0.5 + 0.38 * k));
  const errs = pk.map((p, k) => Math.abs(p.t - (0.5 + 0.38 * (k + 1))) * 1000);
  const fifth = peakNear(wet, FS, 0.5 + 0.38 * 5, 20).v;
  check('echo 380 ms × 4', errs.every(e => e <= 1) && pk.every(p => p.v > 1e-3) && fifth < 1e-6,
    `peaks at ${pk.map(p => (p.t * 1000 - 500).toFixed(1)).join(', ')} ms after the click (errors ${errs.map(e => e.toFixed(2)).join('/')} ms), levels ${pk.map(p => (20 * Math.log10(p.v / 0.5)).toFixed(1)).join('/')} dB; 5th slot peak ${fifth.toExponential(1)}`);
}

// ---------------------------------------------------------------- delay
{
  const cl = clicks(3, [0.25]);
  const c = chainOf({ delay: { on: true, sync: true, note: '1/8d', fb: 50, mix: 50, pp: true }, drums: { bpm: 120 } });
  const ms = delayMs(c);
  const { out } = render(c, [cl, cl]);
  const wl = out[0].map((v, i) => v - cl[i]), wr = out[1].map((v, i) => v - cl[i]);
  const t1 = 0.25 + ms / 1000, t2 = 0.25 + 2 * ms / 1000, t3 = 0.25 + 3 * ms / 1000;
  const l1 = peakNear(wl, FS, t1), r1 = peakNear(wr, FS, t1), l2 = peakNear(wl, FS, t2), r2 = peakNear(wr, FS, t2), l3 = peakNear(wl, FS, t3);
  check('delay 1/8 dot @ 120 bpm', ms === 375 && Math.abs(l1.t - t1) * 1000 <= 1, `time ${ms} ms; first repeat at ${((l1.t - 0.25) * 1000).toFixed(2)} ms`);
  check('delay ping-pong alternates L/R', l1.v > 0.1 && r1.v < 1e-6 && r2.v > 0.05 && l2.v < 1e-6 && l3.v > 0.02,
    `repeat 1 L ${l1.v.toFixed(3)} / R ${r1.v.toExponential(0)} · repeat 2 L ${l2.v.toExponential(0)} / R ${r2.v.toFixed(3)} · repeat 3 L ${l3.v.toFixed(3)}`);
}

// ---------------------------------------------------------------- chorus / flanger
{
  const rate = 1.0, x = sine(1000, -12, 8);
  const fl = render(chainOf({ flanger: { on: true, rate, depth: 60, fb: 0, mix: 50 } }), [x]).out[0];
  const ef = envelope(fl.subarray(FS), FS, 2), pf = period(ef.e, ef.dt, 1 / rate);
  check('flanger modulation period', Math.abs(pf * rate - 1) <= 0.02, `${pf.toFixed(4)} s for rate ${rate} Hz (want ${(1 / rate).toFixed(3)} ± 2 %)`);
  const ccr = render(chainOf({ chorus: { on: true, rate, depth: 40, mix: 100, voices: 2 } }), [x]).out[0];
  const ec = envelope(ccr.subarray(FS), FS, 2), pc = period(ec.e, ec.dt, 0.5 / rate);
  check('chorus modulation period', Math.abs(2 * pc * rate - 1) <= 0.02, `2 voices repeat every ${pc.toFixed(4)} s -> LFO period ${(2 * pc).toFixed(4)} s for rate ${rate} Hz (want ± 2 %)`);
}

// ---------------------------------------------------------------- pitch / tape speed
{
  const x = sine(440, -12, 4), mid = [FS, 3 * FS];
  for (const st of [12, -5, -2]) {
    const c = chainOf({ pitch: { on: true, st, speed: 1 } }), { out, frames } = render(c, [x]);
    const want = 440 * 2 ** (st / 12), f = freqZc(out[0], FS, mid[0], mid[1]);
    const lvl = rmsDb(out[0], mid[0], mid[1]) - rmsDb(x, mid[0], mid[1]), tail = rmsDb(out[0], frames - 4800 - 2400, frames - 2400);
    check(`pitch ${st > 0 ? '+' : ''}${st} st`, Math.abs(f / want - 1) <= 0.005 && frames === x.length && Math.abs(lvl) < 1.5 && tail > -20,
      `${f.toFixed(2)} Hz (want ${want.toFixed(2)} ± 0.5 %), length ${frames}/${x.length} frames, level ${lvl.toFixed(2)} dB, last 0.1 s ${tail.toFixed(1)} dBFS`);
  }
  const c = chainOf({ pitch: { on: true, st: 0, speed: 0.85 } }), { out, frames } = render(c, [x]);
  const f = freqZc(out[0], FS, FS, 3 * FS), want = Math.round(x.length / 0.85);
  check('tape speed 0.85×', Math.abs(frames - want) <= 1 && Math.abs(f / (440 * 0.85) - 1) <= 0.005,
    `length ${frames} (want ${want} ± 1 = len/0.85), ${f.toFixed(2)} Hz (want ${(440 * 0.85).toFixed(1)} ± 0.5 %)`);
  for (const [st, sp] of [[12, 2], [-12, 0.5], [7, 1.25]]) {
    const cc = chainOf({ pitch: { on: true, st, speed: sp } }), r = render(cc, [x]);
    const fin = r.out[0].every(Number.isFinite), wantN = outFramesFor(cc, x.length), ff = freqZc(r.out[0], FS, 2400, r.frames - 2400), wf = 440 * 2 ** (st / 12) * sp;
    check(`pitch ${st > 0 ? '+' : ''}${st} st + speed ${sp}×`, fin && r.frames === wantN && Math.abs(ff / wf - 1) <= 0.01,
      `${r.frames}/${wantN} frames, ${ff.toFixed(1)} Hz (want ${wf.toFixed(1)} ± 1 %), all finite ${fin}`);
  }
}

// ---------------------------------------------------------------- 808 tone
{
  const x = clicks(4, [0.5, 1.5, 2.5], 0.8);
  const c = chainOf({ tone808: { on: true, sub: 100, tune: 45, boom: 400, drive: 0, punch: 0 } });
  const { out, renderer } = render(c, [x]);
  const sub = out[0].map((v, i) => v - x[i]);
  const cyc = Math.round(FS / 45);
  const ampAt = t => { const a = Math.round(t * FS); let m = 0; for (let i = a; i < a + cyc; i++) m = Math.max(m, Math.abs(sub[i])); return m; };
  const hits = renderer.stages.find(s => s.key === 'tone808').obj.hits;
  const pre = ampAt(0.45), post = ampAt(0.52), late = ampAt(0.52 + 0.2);
  const drop = 20 * Math.log10(post / late), want = 60 * 0.2 / 0.4;
  const f = freqZc(sub, FS, Math.round(0.52 * FS), Math.round(0.9 * FS));
  check('808 tone: sub under each hit', hits === 3 && post > 10 * Math.max(pre, 1e-6), `${hits} hits detected (3 clicks); sub ${(20 * Math.log10(post)).toFixed(1)} dBFS after the click vs ${pre ? (20 * Math.log10(pre)).toFixed(1) : '−inf'} before; ${f.toFixed(1)} Hz (Tune 45)`);
  check('808 tone: decay follows Boom', Math.abs(drop / want - 1) <= 0.1, `${drop.toFixed(2)} dB over 200 ms with Boom 400 ms (want ${want.toFixed(1)} ± 10 %)`);
}

// ---------------------------------------------------------------- limiter
{
  const tests = [['sine 12 kHz −6 dBFS', sine(12000, -6, 2, FS, Math.PI / 4)], ['pink noise −3 dBFS', pink(2, -3)], ['sine 440 −6 dBFS', sine(440, -6, 2)]];
  for (const ceil of [-1, -0.3]) {
    for (const [name, sig] of tests) {
      const c = chainOf({ out: { vol: 12, lim: true, ceil } });
      const { out, frames } = render(c, [sig, sig]);
      const tp = Math.max(truePeakDb(out[0]), truePeakDb(out[1]));
      check(`limiter ${name} +12 dB, ceiling ${ceil}`, tp <= ceil + 0.1 && frames === sig.length, `true peak ${tp.toFixed(3)} dBTP (≤ ${(ceil + 0.1).toFixed(1)}), ${frames}/${sig.length} frames (latency compensated)`);
    }
  }
  const s = sine(440, -6, 1), { out, renderer: lr } = render(chainOf({ out: { vol: 0, lim: true, ceil: -1 }, eq: { on: true, g: [0, 0, 0, 0, 0, 1, 0, 0, 0, 0] } }), [s]);
  let lagOk = true; for (let i = 2400; i < 45000; i++) if (Math.abs(out[0][i] - s[i]) > 0.2) { lagOk = false; break; }
  check('limiter latency compensated', lagOk, `output lines up with the input sample for sample (limiter latency ${lr.latency} frames removed)`);
}

// ---------------------------------------------------------------- determinism + CPU
{
  const all = chainOf({
    pitch: { on: true, st: -2, speed: 1 }, eq: { on: true, g: [3, 2, 0, -2, 0, 1, 2, 3, 2, 1] },
    tone808: { on: true }, chorus: { on: true, voices: 4 }, flanger: { on: true }, echo: { on: true, repeats: 12 },
    delay: { on: true }, out: { vol: 3, lim: true, ceil: -1 },
  });
  const x = pink(6, -12, 7), y = pink(6, -12, 9);
  const t0 = process.hrtime.bigint(), a = render(all, [x, y]), ms = Number(process.hrtime.bigint() - t0) / 1e6;
  const b = render(all, [x, y]);
  check('determinism (every stage on, rendered twice)', md5(a.out) === md5(b.out), `md5 ${md5(a.out)}`);
  check('CPU, every stage on (stereo 48 kHz)', ms / 6 < 250, `${(ms / 6).toFixed(0)} ms per audio second (${(ms / 60).toFixed(1)} % of one core in realtime); budget 250 ms`);
  const fin = a.out.every(d => d.every(Number.isFinite));
  check('every stage on: output finite', fin, `stages [${stageKeys(all)}]`);
}

// ---------------------------------------------------------------- report
const pass = rows.filter(r => r.ok === true).length, fail = rows.filter(r => r.ok === false).length;
say('');
say(`RESULT ${fail ? 'FAIL' : 'PASS'} ${pass}/${pass + fail}`);
fs.mkdirSync(path.dirname(REPORT), { recursive: true });
fs.writeFileSync(REPORT, log.join('\r\n') + '\r\n');
process.exitCode = fail ? 1 : 0;
