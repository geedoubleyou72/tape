'use strict';
/**
 * M9 gate spike (docs/M8-ARCH.md "Build order" step 1, PLAN A3 kill criterion), Electron side.
 * Run: tools\m9-gate.cmd  (electron.exe tools\m9-gate\main.js). Hands off, ~1 minute, muted.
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
const lib = require('./lib');
const appscheme = require(path.join(lib.APP, 'main', 'appscheme.js'));

const OUT = path.join(lib.ROOT, 'proof', 'm9-gate');
const REPORT = path.join(lib.ROOT, 'proof', 'm9-gate.txt');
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
  say(`TAPE M9 gate spike — ${new Date().toString()}`);
  say(`Electron ${process.versions.electron} · Chromium ${process.versions.chrome} · Node ${process.versions.node} · V8 ${process.versions.v8}`);
  say('Core = every M9 stage (pitch/speed, EQ, 808 tone, chorus, flanger, echo, delay, volume + limiter) + 5 ms edge fades. Preview = AudioWorklet capture tap; export = render.worker.');
  protocol.handle(appscheme.SCHEME, appscheme.makeHandler((lvl, msg) => { if (lvl !== 'debug') tlog.push(`${lvl} ${msg}`); }));
  protocol.handle('tape-media', serveMedia);

  // allowlist unit checks (main side)
  const refused = ['tape-app://dsp/main/main.js', 'tape-app://dsp/shared/dsp/../../main/main.js', 'tape-app://dsp/shared/dsp/%2e%2e/x.mjs', 'tape-app://other/shared/dsp/core.mjs', 'tape-app://dsp/shared/slicenames.js'];
  const okUrl = 'tape-app://dsp/shared/dsp/core.mjs';
  add('tape-app allowlist', !!appscheme.resolve(okUrl) && refused.every(u => appscheme.resolve(u) === null), `serves ${okUrl}; refuses ${refused.length} outside/escaping URLs`);

  const { jobs, realMissing } = lib.makeJobs(OUT);
  if (realMissing) add('real TAPE recording', null, 'no audible TAPE_*.wav in Desktop\\sounds — synth sources only');
  for (const j of jobs) { const t = crypto.randomBytes(8).toString('hex'); media.set(t, j.src); j.url = `tape-media://audio/${t}`; }
  say(`Jobs: ${jobs.length} (${[...new Set(jobs.map(j => j.label.split(' · ')[0]))].join(' | ')})`);

  const win = new BrowserWindow({
    width: 520, height: 160, show: false, title: 'TAPE M9 gate',
    webPreferences: { preload: path.join(__dirname, 'gate-preload.js'), contextIsolation: true, sandbox: true, spellcheck: false, backgroundThrottling: false },
  });
  let cursor = 0;
  const timer = setTimeout(() => { add('gate finished in time', false, 'no finish after 400 s'); finish(1); }, 400000);
  win.webContents.on('console-message', (_e, level, msg) => { if (level >= 2) tlog.push(`renderer console: ${msg}`); });
  win.webContents.on('render-process-gone', (_e, d) => { add('renderer alive', false, `renderer gone: ${d.reason}`); finish(1); });

  ipcMain.handle('gate:hello', (_e, h) => {
    add('fx engine loads over tape-app:// (sandboxed renderer)', h.ok, h.ok ? 'import fx-engine.mjs OK' : h.message);
    if (h.ok) add('renderer cannot fetch outside the allowlist', h.forbidden.every(s => s !== 200), `tape-app://dsp/main/main.js -> ${h.forbidden[0]}, tape-app://dsp/main/editor.js -> ${h.forbidden[1]}`);
    if (h.csp.length) add('CSP clean', false, h.csp.join('; '));
    if (!h.ok) finish(1);
  });
  ipcMain.handle('gate:next', () => {
    const j = jobs[cursor++];
    if (!j) return null;
    return { id: j.id, label: j.label, url: j.url, fmt: j.fmt, a: j.a, b: j.b, chain: j.chain, fadeFrames: j.fadeFrames };
  });
  let workletShown = false;
  ipcMain.handle('gate:result', async (_e, id, r) => {
    const j = jobs.find(x => x.id === id);
    if (!workletShown && r.ok) { workletShown = true; add('worklet runs the core', true, `AudioWorklet 'tape-fx' at ${r.workletRate} Hz (context ${r.ctxRate} Hz), output latency ${(r.outputLatency * 1000).toFixed(1)} ms`); }
    if (r.csp && r.csp.length) add(`${j.label} · CSP clean`, false, r.csp.join('; '));
    for (const row of await lib.checkJob(j, r, OUT)) add(row.id, row.ok, row.note);
  });
  ipcMain.handle('gate:finished', (_e, f) => {
    clearTimeout(timer);
    add('CSP clean (whole run)', !rows.some(x => /CSP clean/.test(x.id) && x.ok === false) && !(f.csp && f.csp.length), f.csp && f.csp.length ? f.csp.join('; ') : 'no securitypolicyviolation events');
    const orig = jobs.filter(j => j.real);
    if (orig.length) add('original untouched', lib.md5(fs.readFileSync(orig[0].src)) === orig[0].md5Before, `md5 ${orig[0].md5Before}`);
    setTimeout(() => finish(rows.some(x => x.ok === false) ? 1 : 0), 50);
  });
  for (const j of jobs) if (j.real) j.md5Before = lib.md5(fs.readFileSync(j.src));
  win.loadFile(path.join(__dirname, 'gate.html'));
});
