'use strict';
/**
 * M9 gate spike (docs/M8-ARCH.md build order 1) — the host-independent half: test sources, jobs, the export
 * render through main/audio/render.worker.mjs, and the preview-vs-export comparison.
 * Used by tools/m9-gate/main.js (Electron, the real proof) and by an off-device pre-check harness.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { Worker } = require('worker_threads');

const ROOT = path.join(__dirname, '..', '..');
const APP = path.join(ROOT, 'app', 'src');
const wav = require(path.join(APP, 'main', 'audio', 'wav.js'));
const WORKER = path.join(APP, 'main', 'audio', 'render.worker.mjs');
const SOUNDS = path.join(os.homedir(), 'Desktop', 'sounds');
const FADE_S = 0.005; // = slicer.FADE_S (A1 edge fades)

const md5 = b => crypto.createHash('md5').update(b).digest('hex');
let pcm = null, core = null;
const imp = f => import(require('url').pathToFileURL(path.join(APP, 'shared', 'dsp', f)).href);
const loadPcm = async () => { pcm = pcm || await imp('pcm.mjs'); core = core || await imp('core.mjs'); };

/** Write a test WAV: L 440 Hz −18 dBFS, R (if stereo) 1 kHz −24 dBFS with a 0.5 Hz swell. */
function makeSynth(file, { rate, bits, float = false, channels, seconds }) {
  const frames = Math.round(rate * seconds), bps = bits / 8, ba = channels * bps;
  const fmt = Buffer.alloc(16);
  fmt.writeUInt16LE(float ? 3 : 1, 0); fmt.writeUInt16LE(channels, 2); fmt.writeUInt32LE(rate, 4);
  fmt.writeUInt32LE(rate * ba, 8); fmt.writeUInt16LE(ba, 12); fmt.writeUInt16LE(bits, 14);
  const data = Buffer.alloc(frames * ba);
  const aL = Math.pow(10, -18 / 20), aR = Math.pow(10, -24 / 20), S = 2 ** (bits - 1);
  for (let i = 0, o = 0; i < frames; i++) {
    const t = i / rate;
    const v = [aL * Math.sin(2 * Math.PI * 440 * t), aR * (0.6 + 0.4 * Math.sin(2 * Math.PI * 0.5 * t)) * Math.sin(2 * Math.PI * 1000 * t)];
    for (let c = 0; c < channels; c++, o += bps) {
      if (float) data.writeFloatLE(v[c], o);
      else if (bits === 16) data.writeInt16LE(Math.round(v[c] * S), o);
      else if (bits === 24) data.writeIntLE(Math.round(v[c] * S), o, 3);
      else data.writeInt32LE(Math.round(v[c] * S), o);
    }
  }
  fs.writeFileSync(file, Buffer.concat([wav.header(fmt, data.length), data]));
  return file;
}

/** Grant's longest audible TAPE recording in Desktop\sounds (read-only), or null. Same rule as m5-proof. */
function pickReal() {
  try {
    const c = fs.readdirSync(SOUNDS).filter(n => /^TAPE_.*\.wav$/i.test(n) && !/_(SLICE|FX)/i.test(n)).map(n => path.join(SOUNDS, n));
    c.sort((a, b) => fs.statSync(b).size - fs.statSync(a).size);
    return c.find(f => { try { const i = wav.readInfo(f); return wav.computePeaks(f, i).blocks.some(v => v > 0.03); } catch { return false; } }) || null;
  } catch { return null; }
}

const CHAINS = [
  { name: 'vol +3.5 dB', chain: { v: 1, out: { vol: 3.5, lim: false, ceil: -1 } }, db: 3.5 },
  { name: 'vol −12 dB', chain: { v: 1, out: { vol: -12, lim: false, ceil: -1 } }, db: -12 },
];
/** One chain per M9 stage (preview == export for every effect). Run on the stereo synth + the real recording. */
const STAGE_CHAINS = [
  { name: 'pitch −2 st + EQ', chain: { v: 1, pitch: { on: true, st: -2, speed: 1 }, eq: { on: true, g: [3, 2, 0, -2, 0, 1, 2, 4, 2, 0] }, out: { vol: 0, lim: true, ceil: -1 } } },
  { name: 'tape speed 0.85×', chain: { v: 1, pitch: { on: true, st: 0, speed: 0.85 }, out: { vol: 0, lim: true, ceil: -1 } } },
  { name: 'chorus + flanger', chain: { v: 1, chorus: { on: true, rate: 0.8, depth: 40, mix: 35, voices: 3 }, flanger: { on: true, rate: 0.25, depth: 60, fb: 50, mix: 50 }, out: { vol: 0, lim: true, ceil: -1 } } },
  { name: 'echo + delay', chain: { v: 1, echo: { on: true, time: 380, repeats: 4, tone: 4500, mix: 30 }, delay: { on: true, sync: true, note: '1/8d', fb: 35, mix: 25, pp: true }, out: { vol: 0, lim: true, ceil: -1 } } },
  { name: '808 tone + limiter +12 dB', chain: { v: 1, tone808: { on: true, sub: 70, tune: 45, boom: 400, drive: 40, punch: 30 }, out: { vol: 12, lim: true, ceil: -1 } } },
  { name: 'every stage on', chain: { v: 1, pitch: { on: true, st: 3, speed: 1.15 }, eq: { on: true, g: [2, 2, 0, 0, 0, 0, 0, 2, 2, 2] }, tone808: { on: true }, chorus: { on: true, voices: 4 }, flanger: { on: true }, echo: { on: true, repeats: 12 }, delay: { on: true }, out: { vol: 3, lim: true, ceil: -1 } } },
];

/**
 * Sources + jobs. outDir is wiped and refilled.
 * realFile (M13): pin the real recording (the M9 golden files were made from TAPE_2026-11-27_2038.wav); missing -> no real jobs.
 * extra (M13): more { name, chain, db? } run on the stereo synth + the real recording, numbered after the M9 jobs.
 */
function makeJobs(outDir, { real = true, realFile = null, extra = [] } = {}) {
  fs.rmSync(outDir, { recursive: true, force: true });
  fs.mkdirSync(outDir, { recursive: true });
  const srcs = [
    { label: 'synth 48k/16 stereo', file: makeSynth(path.join(outDir, 'synth_48k16_st.wav'), { rate: 48000, bits: 16, channels: 2, seconds: 6 }) },
    { label: 'synth 44.1k/24 mono', file: makeSynth(path.join(outDir, 'synth_44k24_mono.wav'), { rate: 44100, bits: 24, channels: 1, seconds: 6 }) },
    { label: 'synth 48k/32f stereo', file: makeSynth(path.join(outDir, 'synth_48k32f_st.wav'), { rate: 48000, bits: 32, float: true, channels: 2, seconds: 6 }) },
  ];
  const r = !real ? null : realFile ? (fs.existsSync(realFile) ? realFile : null) : pickReal();
  if (r) srcs.push({ label: `real ${path.basename(r)}`, file: r, real: true });
  const jobs = [];
  for (const s of srcs) {
    const info = wav.readInfo(s.file);
    let a = Math.round(1.0 * info.rate), b = Math.round(5.0 * info.rate);
    if (s.real) { const mid = Math.floor(info.frames / 2); a = Math.max(0, mid - 2 * info.rate); b = Math.min(info.frames, a + 4 * info.rate); }
    const set = s.label.startsWith('synth 48k/16') || s.real ? CHAINS.concat(STAGE_CHAINS) : CHAINS;
    for (const c of set) {
      jobs.push({
        id: jobs.length + 1, label: `${s.label} · ${c.name}`, src: s.file, real: !!s.real, info, a, b, chain: c.chain, db: c.db,
        fadeFrames: Math.round(FADE_S * info.rate),
        fmt: { rate: info.rate, channels: info.channels, bits: info.bits, float: info.float, blockAlign: info.blockAlign, dataOffset: info.dataOffset },
      });
    }
  }
  for (const s of srcs.filter(x => x.label.startsWith('synth 48k/16') || x.real)) {
    const info = wav.readInfo(s.file);
    let a = Math.round(1.0 * info.rate), b = Math.round(5.0 * info.rate);
    if (s.real) { const mid = Math.floor(info.frames / 2); a = Math.max(0, mid - 2 * info.rate); b = Math.min(info.frames, a + 4 * info.rate); }
    for (const c of extra) {
      jobs.push({
        id: jobs.length + 1, label: `${s.label} · ${c.name}`, src: s.file, real: !!s.real, info, a, b, chain: c.chain, db: c.db, extra: true,
        fadeFrames: Math.round(FADE_S * info.rate),
        fmt: { rate: info.rate, channels: info.channels, bits: info.bits, float: info.float, blockAlign: info.blockAlign, dataOffset: info.dataOffset },
      });
    }
  }
  return { srcs, jobs, realMissing: real && !r };
}

/** Export render of a job through render.worker.mjs. Resolves { ok, ms, frames, error? }. */
function render(job, dst, raw) {
  return new Promise(resolve => {
    const w = new Worker(WORKER, {
      workerData: { src: job.src, fmt: { ...job.fmt, fmtBody: new Uint8Array(job.info.fmtBody) }, a: job.a, b: job.b, chain: job.chain, fadeFrames: job.fadeFrames, dst, raw, track: job.track || null },
    });
    let res = null;
    w.on('message', m => { if (m.type === 'done') res = { ok: true, ...m }; else if (m.type === 'error') res = { ok: false, error: m }; });
    w.on('error', e => { res = { ok: false, error: { stage: 'worker', message: e.message } }; });
    w.on('exit', code => resolve(res || { ok: false, error: { stage: 'worker', message: `exited ${code} without a result` } }));
  });
}

const toF32 = x => {
  if (typeof x === 'string') { const b = Buffer.from(x, 'base64'); return new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.length)); }
  if (x instanceof ArrayBuffer) return new Float32Array(x);
  return new Float32Array(x.buffer.slice(x.byteOffset, x.byteOffset + x.byteLength));
};
const dbStr = v => (v === 0 ? '−inf' : `${(20 * Math.log10(v)).toFixed(1)}`);
const rmsDb = (ch, from, to) => { let s = 0, n = 0; for (const d of ch) for (let i = from; i < to; i++) { s += d[i] * d[i]; n++; } return n && s ? 10 * Math.log10(s / n) : -Infinity; };

/**
 * Compare one job: preview capture (planar, Float32Array/ArrayBuffer/base64 per channel) vs export render.
 * Returns check rows [{ id, ok, note }].
 */
async function checkJob(job, preview, outDir) {
  await loadPcm();
  const rows = [], add = (id, ok, note) => rows.push({ id: `${job.label} · ${id}`, ok, note });
  const ch = job.info.channels, n = core.outFramesFor((await imp('chain.mjs')).validate(job.chain).chain, job.b - job.a);
  const dst = path.join(outDir, `job${job.id}.wav`), raw = path.join(outDir, `job${job.id}.f32`);
  const dst2 = path.join(outDir, `job${job.id}_again.wav`);
  const r1 = await render(job, dst, raw);
  const r2 = await render(job, dst2, null);
  if (!r1.ok) { add('export render', false, `${r1.error.stage}: ${r1.error.message}`); return rows; }
  add('export render', true, `${r1.frames} frames in ${r1.ms} ms (${(r1.ms / (n / job.info.rate)).toFixed(1)} ms per audio s), latency ${r1.latency}`);
  if (!preview.ok) { add('preview (worklet)', false, `${preview.stage}: ${preview.message}`); return rows; }
  add('preview (worklet)', preview.frames === n && preview.underruns === 0,
    `${preview.frames}/${n} frames, ${preview.underruns} underruns, ${Math.round(preview.wallMs)} ms wall for ${(n / job.info.rate).toFixed(3)} s, ctx ${preview.ctxRate} Hz`);
  const quanta = Math.ceil(n / 128);
  if (preview.slow !== undefined) {
    const latMs = (preview.outputLatency || 0) * 1000, maxOk = Math.max(10, latMs / 2);
    add('realtime headroom (worklet)', preview.slow <= quanta * 0.05 && preview.maxMs < maxOk && !(preview.glitches > 0),
      `${preview.slow} of ${quanta} quanta took ≥ 2 ms (each has ${(128000 / job.info.rate).toFixed(2)} ms), slowest ${preview.maxMs} ms vs ${maxOk.toFixed(0)} ms allowed (half the ${latMs.toFixed(0)} ms output buffer), device glitches ${preview.glitches ?? 'not reported'}; pass ≤ 5 % slow`);
  }
  // floats: preview capture vs worker raw
  const rawB = fs.readFileSync(raw), rawI = new Float32Array(rawB.buffer.slice(rawB.byteOffset, rawB.byteOffset + rawB.length));
  const pv = preview.data.map(toF32);
  const ex = Array.from({ length: ch }, (_, c) => { const d = new Float32Array(n); for (let i = 0; i < n; i++) d[i] = rawI[i * ch + c]; return d; });
  let diff = 0, bad = 0, first = -1;
  const lenOk = pv.length === ch && pv.every(d => d.length === n) && rawI.length === n * ch;
  if (lenOk) {
    for (let c = 0; c < ch; c++) for (let i = 0; i < n; i++) {
      if (!Object.is(pv[c][i], ex[c][i])) { bad++; if (first < 0) first = i; const d = Math.abs(pv[c][i] - ex[c][i]); if (d > diff) diff = d; }
    }
  }
  const bitIdent = lenOk && bad === 0;
  add('preview == export (float)', lenOk && (bitIdent || diff <= 1e-6),
    !lenOk ? `length mismatch: preview ${pv.map(d => d.length).join('/')} vs export ${rawI.length / ch}` :
      bitIdent ? `bit-identical, ${n * ch} samples` : `${bad} samples differ, first at frame ${first}, max diff ${dbStr(diff)} dB (fail line −120 dB)`);
  // the exported file vs the preview, quantised by the same encoder
  const q = Buffer.from(pcm.encode(pv, job.fmt, n));
  const outInfo = wav.readInfo(dst), data = fs.readFileSync(dst).subarray(outInfo.dataOffset, outInfo.dataOffset + outInfo.dataBytes);
  add('export file == preview (encoded)', lenOk && Buffer.compare(q, data) === 0, `${outInfo.bits}-bit${outInfo.float ? ' float' : ''} ${outInfo.channels} ch ${outInfo.rate} Hz, ${outInfo.frames} frames; data md5 ${md5(data)} vs preview ${md5(q)}`);
  add('export format = source', outInfo.rate === job.info.rate && outInfo.bits === job.info.bits && outInfo.float === job.info.float && outInfo.channels === ch && outInfo.frames === n,
    `fmt chunk ${md5(outInfo.fmtBody)} vs source ${md5(job.info.fmtBody)}`);
  if (r2.ok) {
    const d2 = fs.readFileSync(dst2);
    add('determinism (render twice)', md5(d2) === md5(fs.readFileSync(dst)), `md5 ${md5(d2)}`);
  } else add('determinism (render twice)', false, `${r2.error.stage}: ${r2.error.message}`);
  // gain actually applied: RMS(out) − RMS(source) between the fades
  const srcBytes = fs.readFileSync(job.src).subarray(job.info.dataOffset + job.a * job.info.blockAlign, job.info.dataOffset + job.b * job.info.blockAlign);
  const sp = pcm.decode(srcBytes, job.fmt, job.b - job.a);
  const f = job.fadeFrames, sR = rmsDb(sp, f, n - f), oR = rmsDb(ex, f, n - f);
  if (job.db === undefined) {
    let md = 0; const m = Math.min(n, job.b - job.a);
    for (let c = 0; c < ch; c++) for (let i = 0; i < m; i++) md = Math.max(md, Math.abs(ex[c][i] - sp[c][i]));
    add('effect audible', md > 1e-3, `output vs source: max sample difference ${dbStr(md)} dB, out ${oR.toFixed(2)} dBFS vs source ${sR.toFixed(2)} dBFS, ${n} frames from ${job.b - job.a}`);
  }
  else if (sR < -90) add('gain applied', null, `source is near-silent in this slice (${sR.toFixed(1)} dBFS)`);
  else add('gain applied', Math.abs(oR - sR - job.db) <= 0.1,
    `out ${oR.toFixed(2)} dBFS − source ${sR.toFixed(2)} dBFS = ${(oR - sR).toFixed(3)} dB (want ${job.db} ± 0.1)`);
  for (const file of [dst2]) try { fs.unlinkSync(file); } catch { /* */ }
  return rows;
}

/** Format rows + summary as report text. */
function report(head, rows) {
  const L = [...head, ''];
  for (const r of rows) L.push(`${r.ok === null ? 'SKIP' : r.ok ? 'PASS' : 'FAIL'}  ${r.id}: ${r.note}`);
  const pass = rows.filter(r => r.ok === true).length, fail = rows.filter(r => r.ok === false).length, skip = rows.filter(r => r.ok === null).length;
  L.push('', `RESULT ${fail ? 'FAIL' : 'PASS'} ${pass}/${pass + fail}${skip ? ` (${skip} skipped)` : ''}`);
  return L.join('\r\n') + '\r\n';
}

module.exports = { ROOT, APP, SOUNDS, makeJobs, checkJob, report, render, md5 };
