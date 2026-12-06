'use strict';
/**
 * M13 gate (docs/M12-ARCH.md build order step 1, PLAN A4 kill criterion), Electron side. Same harness as the M9 gate
 * (tools/m9-gate/lib.js, gate.html, gate.js, gate-preload.js), with the M13 core:
 *   - the 20 M9 jobs, real recording pinned to the one the golden files came from: preview == export through the new
 *     core, AND the export data == proof/m9-golden/job*.wav (A3 unchanged, R17)
 *   - LFO jobs: LFOs on Output › Volume, alone, with the limiter, and behind every M9 stage (LFO clock through latency)
 *   - robot jobs (step 2): every robot stage, LFOs on stage targets incl. pitch.st (PV ratio per hop) and formant.shift
 *   - M14 step 2 jobs: Robot pitch (Monotone, Hard tune + Formant, under Pitch −2 st) and Vocoder Follow voice (alone,
 *     after Robot pitch, + LFO) with the slice's pitch track from main/audio/track.js handed to BOTH the worklet and the
 *     export (preview == export), on the synth, the real recording and Grant's voice clip (TAPE_2026-12-01_1512.wav).
 *     R19 job: Play first, track 600 ms later -> engages mid-play (trackOn.late), no underruns, full length.
 * Run: tools\m13-gate.cmd. Hands off, ~3 minutes, muted. Never touches proof\m9-golden or Desktop\sounds.
 *   - registers tape-app:// (the real app/src/main/appscheme.js) + a Range-serving tape-media:// with CORS
 *   - a sandboxed, context-isolated window with the editor's planned CSP loads the fx engine + worklet over tape-app://
 *   - each job: the worklet plays a 4 s slice through the core (Output volume only) with the capture tap on;
 *     main renders the same slice through main/audio/render.worker.mjs; the two are compared.
 * Report: proof\m9-gate.txt (RESULT line). Work files: proof\m9-gate\. Nothing is written to Desktop\sounds.
 */
const { app, BrowserWindow, protocol, ipcMain } = require('electron');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { Readable } = require('stream');
const lib = require('../m9-gate/lib');
const GATE = path.join(__dirname, '..', 'm9-gate');
const GOLDEN = path.join(lib.ROOT, 'proof', 'm9-golden');
const REAL = path.join(lib.SOUNDS, 'TAPE_2026-11-27_2038.wav');
const EVERY = { pitch: { on: true, st: 3, speed: 1.15 }, eq: { on: true, g: [2, 2, 0, 0, 0, 0, 0, 2, 2, 2] }, tone808: { on: true }, chorus: { on: true, voices: 4 }, flanger: { on: true }, echo: { on: true, repeats: 12 }, delay: { on: true } };
const LFO_JOBS = [
  { name: 'LFO sine 2 Hz 40 % on Volume', chain: { v: 2, out: { vol: 0, lim: false, ceil: -1 }, lfo: [{ on: true, target: 'out.vol', shape: 'sine', hz: 2, depth: 40 }] } },
  { name: 'LFO random 5 Hz + saw 1.3 Hz on Volume + limiter', chain: { v: 2, out: { vol: -3, lim: true, ceil: -1 }, lfo: [{ on: true, target: 'out.vol', shape: 'random', hz: 5, depth: 70, seed: 42 }, { on: true, target: 'out.vol', shape: 'saw', hz: 1.3, depth: 30 }] } },
  { name: 'LFO square 1/8 @128 bpm on Volume behind every M9 stage', chain: { v: 2, tempo: 128, ...EVERY, out: { vol: 0, lim: true, ceil: -1 }, lfo: [{ on: true, target: 'out.vol', shape: 'square', sync: true, note: '1/8', depth: 50 }, { on: false, target: null }] } },
  // M13 step 2: robot stages + LFOs on stage targets
  { name: 'Ring square 55 Hz + Bitcrusher 8 bit 8 kHz + LFO random on ring.freq', chain: { v: 2, robot: { ring: { on: true, shape: 'square', freq: 55, mix: 80 }, crush: { on: true, bits: 8, rate: 8000 } }, out: { vol: 0, lim: true, ceil: -1 }, lfo: [{ on: true, target: 'ring.freq', shape: 'random', hz: 4, depth: 40, seed: 7 }] } },
  { name: 'Resonator A3 + Vocoder 16 saw D2 mix 70 + LFO on vocoder.note', chain: { v: 2, robot: { vocoder: { on: true, mix: 70 }, reson: { on: true } }, out: { vol: 0, lim: true, ceil: -1 }, lfo: [{ on: true, target: 'vocoder.note', shape: 'square', sync: true, note: '1/4', depth: 20 }] } },
  { name: 'Formant −4 st + LFO on formant.shift + LFO on EQ 500 Hz', chain: { v: 2, robot: { formant: { on: true, shift: -4 } }, eq: { on: true }, out: { vol: 0, lim: true, ceil: -1 }, lfo: [{ on: true, target: 'formant.shift', shape: 'triangle', hz: 0.7, depth: 30 }, { on: true, target: 'eq.4', shape: 'sine', hz: 2, depth: 60 }] } },
  { name: 'Every stage + LFO on pitch.st + LFO on chorus.depth', chain: { v: 2, tempo: 100, ...EVERY, pitch: { on: true, st: 0, speed: 1 }, robot: { formant: { on: true, shift: 2 }, vocoder: { on: true, mix: 40 }, ring: { on: true, freq: 30, mix: 50 }, reson: { on: true, mix: 30 }, crush: { on: true, bits: 12, mix: 50 } }, out: { vol: 0, lim: true, ceil: -1 }, lfo: [{ on: true, target: 'pitch.st', shape: 'sine', hz: 0.5, depth: 20 }, { on: true, target: 'chorus.depth', shape: 'saw', hz: 1, depth: 50 }] } },
];
// M14 step 2: jobs that need the pitch track (preview and export both get it from main/audio/track.js)
const M14_JOBS = [
  { name: 'Robot pitch Monotone A2', chain: { v: 2, robot: { tune: { on: true, mode: 'mono', note: 45, strength: 100, glide: 0 } }, out: { vol: 0, lim: true, ceil: -1 } } },
  { name: 'Robot pitch Hard tune A minor 20 ms + Formant +3', chain: { v: 2, robot: { tune: { on: true, mode: 'hard', key: 9, scale: 'minor', speed: 20, strength: 100 }, formant: { on: true, shift: 3 } }, out: { vol: 0, lim: true, ceil: -1 } } },
  { name: 'Vocoder Follow voice chord after Robot pitch Hard tune pentatonic', chain: { v: 2, robot: { tune: { on: true, mode: 'hard', key: 4, scale: 'pentatonic', speed: 0, strength: 80 }, vocoder: { on: true, carrier: 'chord', follow: true, mix: 80 } }, out: { vol: 0, lim: true, ceil: -1 } } },
  { name: 'Vocoder Follow voice saw (voice pitch) + Ring + LFO on vocoder.note', chain: { v: 2, robot: { vocoder: { on: true, follow: true, mix: 100 }, ring: { on: true, freq: 30, mix: 40 } }, out: { vol: 0, lim: true, ceil: -1 }, lfo: [{ on: true, target: 'vocoder.note', shape: 'triangle', hz: 1.5, depth: 15 }] } },
  { name: 'Pitch −2 st + Robot pitch Monotone D3 + Follow voice buzz', chain: { v: 2, pitch: { on: true, st: -2, speed: 1 }, robot: { tune: { on: true, mode: 'mono', note: 50, strength: 100, glide: 30 }, vocoder: { on: true, carrier: 'buzz', follow: true, mix: 60 } }, out: { vol: 0, lim: true, ceil: -1 } } },
];
const LATE_JOB = { name: 'R19 late track: Monotone A2, track 600 ms after Play', lateMs: 600, chain: M14_JOBS[0].chain };
const VOICE = path.join(lib.SOUNDS, 'TAPE_2026-12-01_1512.wav');
const tracks = require(path.join(lib.APP, 'main', 'audio', 'track.js'));
let CH = null;
const appscheme = require(path.join(lib.APP, 'main', 'appscheme.js'));

const OUT = path.join(lib.ROOT, 'proof', 'm13-gate');
const REPORT = path.join(lib.ROOT, 'proof', 'm13-gate.txt');
const wav = require(path.join(lib.APP, 'main', 'audio', 'wav.js'));
const dataMd5 = f => { const i = wav.readInfo(f); return lib.md5(fs.readFileSync(f).subarray(i.dataOffset, i.dataOffset + i.dataBytes)); };
const media = new Map();
const rows = [], head = [];
const say = s => { head.push(s); console.log(s); };
const add = (id, ok, note) => { rows.push({ id, ok, note }); console.log(`${ok === null ? 'SKIP' : ok ? 'PASS' : 'FAIL'}  ${id}: ${note}`); };
const tlog = [];

protocol.registerSchemesAsPrivileged([
  appscheme.PRIVILEGES,
  { scheme: 'tape-media', privileges: { standard: true, secure: true, stream: true, supportFetchAPI: true, corsEnabled: true } },
]);

/** Same Range rules as editor.js serveMedia, plus the CORS header fetch() needs (the editor gets this in M9). */
async function serveMedia(req) {
  const file = media.get(new URL(req.url).pathname.replace(/^\//, ''));
  const cors = { 'Access-Control-Allow-Origin': '*' };
  if (!file) return new Response('not found', { status: 404, headers: cors });
  const size = fs.statSync(file).size, range = req.headers.get('range');
  if (!range) return new Response(Readable.toWeb(fs.createReadStream(file)), { status: 200, headers: { ...cors, 'Content-Type': 'audio/wav', 'Content-Length': String(size), 'Accept-Ranges': 'bytes' } });
  const m = /bytes=(\d*)-(\d*)/.exec(range) || [];
  const start = m[1] ? Number(m[1]) : 0, end = Math.min(m[2] ? Number(m[2]) : size - 1, size - 1);
  if (start > end) return new Response('', { status: 416, headers: { ...cors, 'Content-Range': `bytes */${size}` } });
  return new Response(Readable.toWeb(fs.createReadStream(file, { start, end })), {
    status: 206, headers: { ...cors, 'Content-Type': 'audio/wav', 'Content-Length': String(end - start + 1), 'Content-Range': `bytes ${start}-${end}/${size}`, 'Accept-Ranges': 'bytes' },
  });
}

function finish(code) {
  const text = lib.report(head, rows);
  fs.mkdirSync(path.dirname(REPORT), { recursive: true });
  fs.writeFileSync(REPORT, text + (tlog.length ? `\r\n-- tape-app log --\r\n${tlog.join('\r\n')}\r\n` : ''));
  console.log(`\nreport: ${REPORT}`);
  app.exit(code);
}

app.whenReady().then(() => {
  say(`TAPE M13 gate (chain v2 + ModBus, robot stages, M14 step 2: Robot pitch + Follow voice with the pitch track) — ${new Date().toString()}`);
  say(`Electron ${process.versions.electron} · Chromium ${process.versions.chrome} · Node ${process.versions.node} · V8 ${process.versions.v8}`);
  say('Core = M13 (chain v2, LFOs) over every M9 stage + 5 ms edge fades. Preview = AudioWorklet capture tap; export = render.worker. M9 jobs also compared with proof/m9-golden.');
  protocol.handle(appscheme.SCHEME, appscheme.makeHandler((lvl, msg) => { if (lvl !== 'debug') tlog.push(`${lvl} ${msg}`); }));
  protocol.handle('tape-media', serveMedia);

  // allowlist unit checks (main side)
  const refused = ['tape-app://dsp/main/main.js', 'tape-app://dsp/shared/dsp/../../main/main.js', 'tape-app://dsp/shared/dsp/%2e%2e/x.mjs', 'tape-app://other/shared/dsp/core.mjs', 'tape-app://dsp/shared/slicenames.js'];
  const okUrl = 'tape-app://dsp/shared/dsp/core.mjs';
  add('tape-app allowlist', !!appscheme.resolve(okUrl) && refused.every(u => appscheme.resolve(u) === null), `serves ${okUrl}; refuses ${refused.length} outside/escaping URLs`);

  const { jobs, realMissing } = lib.makeJobs(OUT, { realFile: REAL, extra: LFO_JOBS.concat(M14_JOBS) });
  if (realMissing) add('real TAPE recording', null, `${path.basename(REAL)} not in Desktop\\sounds — synth sources only`);
  // M14: Grant's voice clip — 4 s of speech from 8 s in, every M14 job + the R19 late-track job
  if (fs.existsSync(VOICE)) {
    const info = wav.readInfo(VOICE), a = Math.min(8 * info.rate, Math.max(0, info.frames - 4 * info.rate)), b = Math.min(info.frames, a + 4 * info.rate);
    for (const c of M14_JOBS.concat([LATE_JOB])) jobs.push({
      id: jobs.length + 1, label: `voice ${path.basename(VOICE)} · ${c.name}`, src: VOICE, voice: true, info, a, b, chain: c.chain, extra: true, lateMs: c.lateMs || 0,
      fadeFrames: Math.round(0.005 * info.rate),
      fmt: { rate: info.rate, channels: info.channels, bits: info.bits, float: info.float, blockAlign: info.blockAlign, dataOffset: info.dataOffset },
    });
  } else add('voice recording (M14 jobs)', null, `${path.basename(VOICE)} not in Desktop\\sounds — M14 jobs on synth + real only`);
  for (const j of jobs) { const t = crypto.randomBytes(8).toString('hex'); media.set(t, j.src); j.url = `tape-media://audio/${t}`; }
  say(`Jobs: ${jobs.length} (${[...new Set(jobs.map(j => j.label.split(' · ')[0]))].join(' | ')})`);

  const win = new BrowserWindow({
    width: 520, height: 160, show: false, title: 'TAPE M13 gate',
    webPreferences: { preload: path.join(GATE, 'gate-preload.js'), contextIsolation: true, sandbox: true, spellcheck: false, backgroundThrottling: false },
  });
  let cursor = 0;
  const timer = setTimeout(() => { add('gate finished in time', false, 'no finish after 600 s'); finish(1); }, 600000);
  win.webContents.on('console-message', (_e, level, msg) => { if (level >= 2) tlog.push(`renderer console: ${msg}`); });
  win.webContents.on('render-process-gone', (_e, d) => { add('renderer alive', false, `renderer gone: ${d.reason}`); finish(1); });

  ipcMain.handle('gate:hello', (_e, h) => {
    add('fx engine loads over tape-app:// (sandboxed renderer)', h.ok, h.ok ? 'import fx-engine.mjs OK' : h.message);
    if (h.ok) add('renderer cannot fetch outside the allowlist', h.forbidden.every(s => s !== 200), `tape-app://dsp/main/main.js -> ${h.forbidden[0]}, tape-app://dsp/main/editor.js -> ${h.forbidden[1]}`);
    if (h.csp.length) add('CSP clean', false, h.csp.join('; '));
    if (!h.ok) finish(1);
  });
  ipcMain.handle('gate:next', async () => {
    const j = jobs[cursor++];
    if (!j) return null;
    CH = CH || await import(require('url').pathToFileURL(path.join(lib.APP, 'shared', 'dsp', 'chain.mjs')).href);
    if (CH.needsTrack(CH.validate(j.chain).chain)) {
      const t0 = Date.now();
      try { j.track = await tracks.get({ src: j.src, info: j.info, a: j.a, b: j.b }); j.trackMs = Date.now() - t0; }
      catch (e) { add(`${j.label} · pitch track`, false, e.message); j.track = null; }
    }
    return { id: j.id, label: j.label, url: j.url, fmt: j.fmt, a: j.a, b: j.b, chain: j.chain, fadeFrames: j.fadeFrames, track: j.track || null, lateMs: j.lateMs || 0 };
  });
  let workletShown = false;
  ipcMain.handle('gate:result', async (_e, id, r) => {
    const j = jobs.find(x => x.id === id);
    if (!workletShown && r.ok) { workletShown = true; add('worklet runs the core', true, `AudioWorklet 'tape-fx' at ${r.workletRate} Hz (context ${r.ctxRate} Hz), output latency ${(r.outputLatency * 1000).toFixed(1)} ms`); }
    if (r.csp && r.csp.length) add(`${j.label} · CSP clean`, false, r.csp.join('; '));
    if (j.track) add(`${j.label} · pitch track`, true, `${j.track.stats.hops} hops, ${j.track.stats.voiced} voiced, ${j.track.stats.unvoicedPct} % unvoiced (non-silent); ${j.trackMs} ms (cached after the first job on this range)`);
    if (j.lateMs) { // R19: not export-exact by design -> engagement, length and continuity only
      const n = j.b - j.a, on = r.ok && r.trackOn && r.trackOn[0];
      add(`${j.label} · engages mid-play`, !!on && on.late && on.at > 0, r.ok ? (on ? `trackOn at output frame ${on.at} (${(on.at / j.info.rate * 1000).toFixed(0)} ms), late ${on.late}` : 'no trackOn event') : `${r.stage}: ${r.message}`);
      add(`${j.label} · plays through`, r.ok && r.frames === n && r.underruns === 0, r.ok ? `${r.frames}/${n} frames, ${r.underruns} underruns, ${r.late} late quanta, slowest ${r.maxMs} ms` : 'failed');
      return;
    }
    for (const row of await lib.checkJob(j, r, OUT)) add(row.id, row.ok, row.note);
    if (!j.extra) {
      const mine = path.join(OUT, `job${j.id}.wav`), g = path.join(GOLDEN, `job${j.id}.wav`);
      if (!fs.existsSync(g)) add(`${j.label} · == M9 golden`, false, `missing ${g}`);
      else if (!fs.existsSync(mine)) add(`${j.label} · == M9 golden`, false, 'no export to compare');
      else { const a = dataMd5(mine), b = dataMd5(g); add(`${j.label} · == M9 golden (A3 unchanged)`, a === b, `data md5 ${a} ${a === b ? '==' : '≠'} job${j.id} golden ${b}`); }
    }
  });
  ipcMain.handle('gate:finished', (_e, f) => {
    clearTimeout(timer);
    add('CSP clean (whole run)', !rows.some(x => /CSP clean/.test(x.id) && x.ok === false) && !(f.csp && f.csp.length), f.csp && f.csp.length ? f.csp.join('; ') : 'no securitypolicyviolation events');
    const orig = jobs.filter(j => j.real);
    if (orig.length) add('original untouched', lib.md5(fs.readFileSync(orig[0].src)) === orig[0].md5Before, `md5 ${orig[0].md5Before}`);
    const vo = jobs.find(j => j.voice);
    if (vo) add('voice recording untouched', lib.md5(fs.readFileSync(vo.src)) === vo.md5Before, `md5 ${vo.md5Before}`);
    setTimeout(() => finish(rows.some(x => x.ok === false) ? 1 : 0), 50);
  });
  for (const j of jobs) if (j.real || j.voice) j.md5Before = lib.md5(fs.readFileSync(j.src));
  win.loadFile(path.join(GATE, 'gate.html'));
});
