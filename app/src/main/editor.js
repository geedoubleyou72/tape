'use strict';
/**
 * Slice editor, main-process side (PLAN A1/A2, DESIGN §A1, docs/M5-ARCH.md).
 * One editor window, opened from the recorder. Owns: opening files (MP3 -> decoded temp WAV via the helper),
 * peaks (worker thread), playback streaming (tape-media:// with HTTP Range), export (audio/slicer.js),
 * the close prompt, and the library list. PCM never crosses into IPC: the effects preview (M9) fetches it from
 * tape-media:// by Range and runs the DSP core served read-only on tape-app:// (appscheme.js, E12).
 * Effects export renders through audio/render.worker.mjs (slicer.js); presets live in presets.js.
 */
const { BrowserWindow, ipcMain, dialog, shell, protocol, screen } = require('electron');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { Worker } = require('worker_threads');
const { Readable } = require('stream');
const log = require('./logger');
const wav = require('./audio/wav');
const slicer = require('./audio/slicer');
const tracks = require('./audio/track');
const names = require('../shared/slicenames');
const appscheme = require('./appscheme');
const presetsLib = require('./presets');

const SCHEME = 'tape-media';
const RENDERER = path.join(__dirname, '..', 'renderer');
const PRELOAD = path.join(__dirname, '..', 'preload', 'preload-editor.js');
const HELPER_ERRORS = new Set(['encode_failed', 'decode_failed', 'busy', 'bad_args', 'internal', 'mp3_unavailable', 'not_encoding', 'format_unsupported']);

let ctx = null;          // from main.js: settings, helper(), isBusy(), DATA_DIR, THEME, icon(), logTail(n), openRecorderSettings()
let win = null;
let pendingFile = null;  // file to open once the renderer is ready
let cur = null;          // { path, wavPath, decoded, info, token }
let dirty = 0;           // slices not exported yet (renderer reports it)
let dirtyWhole = false;  // ...or, with no slices, the whole file's effects chain (dirty = 1)
let exporting = false, stopFlag = false, closeAfterExport = false, closeAllowed = false;
let openSeq = 0, opening = null; // { seq, worker?, decoding? }
let job = null;          // helper job owned by the editor: { kind, dst, resolve, reject, onProgress }
let presets = null;      // presets.js store (DATA_DIR\presets)
let cancelBuf = null;    // Int32Array(SharedArrayBuffer): 1 = abort the effects render running now
const media = new Map(); // token -> file served on tape-media://audio/<token>

/** Must run before app 'ready'. One call for both schemes (a second call would replace the first). */
function registerScheme() {
  protocol.registerSchemesAsPrivileged([
    { scheme: SCHEME, privileges: { standard: true, secure: true, stream: true, supportFetchAPI: true, corsEnabled: true } },
    appscheme.PRIVILEGES,
  ]);
}

/** Wire the editor into main: register the tape-media:// handler and the editor IPC. Called once at boot. */
function init(c) {
  ctx = c;
  protocol.handle(SCHEME, serveMedia);
  protocol.handle(appscheme.SCHEME, appscheme.makeHandler((level, msg) => (log[level] || log.info)(msg)));
  presets = presetsLib.create(path.join(ctx.DATA_DIR, 'presets'), log);
  registerIpc();
  log.info('editor: ready (schemes tape-media + tape-app registered)');
}

const tmpDir = () => path.join(ctx.DATA_DIR, 'tmp');
const send = (ch, msg) => { if (win && !win.isDestroyed()) win.webContents.send(ch, msg); };

// ------------------------------------------------------------------ playback streaming

/**
 * Serves the open file with Range support, read-only: to the effects engine's fetch() (PCM windows, E10) and to
 * the fallback <audio>. CORS header: the editor page is file:// and fetch() to a custom scheme needs it.
 */
async function serveMedia(req) {
  const token = new URL(req.url).pathname.replace(/^\//, '');
  const file = media.get(token);
  const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Expose-Headers': 'Content-Range, Content-Length' };
  if (!file) { log.warn(`media: unknown token ${token}`); return new Response('not found', { status: 404, headers: cors }); }
  let size;
  try { size = fs.statSync(file).size; } catch (e) { log.warn(`media: stat ${file}: ${e.message}`); return new Response('gone', { status: 404, headers: cors }); }
  const range = req.headers.get('range');
  const type = 'audio/wav';
  if (!range) {
    return new Response(Readable.toWeb(fs.createReadStream(file)), { status: 200, headers: { ...cors, 'Content-Type': type, 'Content-Length': String(size), 'Accept-Ranges': 'bytes' } });
  }
  const m = /bytes=(\d*)-(\d*)/.exec(range) || [];
  let start = m[1] ? Number(m[1]) : 0, end = m[2] ? Number(m[2]) : size - 1;
  if (!m[1] && m[2]) { start = Math.max(0, size - Number(m[2])); end = size - 1; }
  end = Math.min(end, size - 1);
  if (start > end || start >= size) return new Response('', { status: 416, headers: { ...cors, 'Content-Range': `bytes */${size}` } });
  log.debug(`media: ${path.basename(file)} bytes ${start}-${end}/${size}`);
  return new Response(Readable.toWeb(fs.createReadStream(file, { start, end })), {
    status: 206,
    headers: { ...cors, 'Content-Type': type, 'Content-Length': String(end - start + 1), 'Content-Range': `bytes ${start}-${end}/${size}`, 'Accept-Ranges': 'bytes' },
  });
}

// ------------------------------------------------------------------ helper jobs (encode / decode)

/** True while an editor encode/decode job owns the helper (the recorder refuses Record then). */
function jobActive() { return !!job; }

/** Main forwards every helper event here first. Returns true when the event belongs to an editor job. */
function onHelperEvent(evt) {
  if (!job) return false;
  const j = job;
  if (evt.event === 'progress' && (evt.job === 'encode' || evt.job === 'decode')) { if (j.onProgress) j.onProgress(evt); return true; }
  if (evt.event === 'encoded' || evt.event === 'decoded') { job = null; j.resolve(evt); return true; }
  if (evt.event === 'cancelled') { job = null; j.reject(Object.assign(new Error('cancelled'), { code: 'cancelled' })); return true; }
  if (evt.event === 'error' && HELPER_ERRORS.has(evt.code)) {
    job = null;
    j.reject(Object.assign(new Error(evt.human || evt.code), { code: evt.code, human: evt.human, detail: evt.detail }));
    return true;
  }
  return false;
}

/** Helper process exited: fail the job instead of waiting forever. */
function onHelperGone() {
  if (!job) return;
  const j = job; job = null;
  j.reject(Object.assign(new Error('audio helper stopped'), { code: 'encode_failed', human: 'TAPE\'s audio helper stopped.' }));
}

/** Send one encode/decode command to the shared helper; resolves on saved, rejects on error/exit. Refuses if a recording owns it. */
function helperRun(cmd, onProgress) {
  return new Promise((resolve, reject) => {
    if (ctx.isBusy()) return reject(Object.assign(new Error('helper busy with a recording'), { code: 'helper_busy' }));
    const h = ctx.helper();
    if (!h || !h.running) return reject(Object.assign(new Error('helper not running'), { code: 'helper_missing' }));
    if (job) return reject(Object.assign(new Error(`helper already running ${job.kind}`), { code: 'helper_busy' }));
    const t0 = Date.now();
    job = {
      kind: cmd.cmd, dst: cmd.dst, onProgress,
      resolve: v => { log.info(`editor: helper ${cmd.cmd} finished in ${Date.now() - t0} ms`); resolve(v); },
      reject: e => { log.warn(`editor: helper ${cmd.cmd} failed after ${Date.now() - t0} ms: ${e.code} ${e.message} ${e.detail || ''}`); reject(e); },
    };
    log.info(`editor: helper ${cmd.cmd} ${cmd.src} -> ${cmd.dst}`);
    if (!h.send(cmd)) { job = null; reject(Object.assign(new Error('helper refused the command'), { code: 'helper_missing' })); }
  });
}

// ------------------------------------------------------------------ window

/** Saved editor window bounds if still on a connected screen, else the default size centered. */
function restoreBounds() {
  const b = ctx.settings.get('editor.bounds');
  if (!b) return { width: 1100, height: 660 };
  const area = screen.getDisplayMatching(b).workArea;
  const visible = b.x < area.x + area.width - 60 && b.x + b.width > area.x + 60 && b.y >= area.y - 8 && b.y < area.y + area.height - 40;
  if (!visible) { log.info(`editor: saved bounds ${JSON.stringify(b)} are off-screen; centering`); return { width: 1100, height: 660 }; }
  return { x: b.x, y: b.y, width: Math.max(820, b.width), height: Math.max(480, b.height) };
}

/** Open (or focus) the editor. file = a recording to open straight away, or nothing for the library. */
function open(file) {
  log.info(`editor: open requested ${file ? `with ${file}` : '(library)'}`);
  if (win && !win.isDestroyed()) {
    if (win.isMinimized()) win.restore();
    win.show(); win.focus();
    if (file) send('ed:openFile', file);
    return;
  }
  pendingFile = file || null;
  dirty = 0; dirtyWhole = false; closeAllowed = false; closeAfterExport = false;
  const theme = ctx.settings.get('appearance.theme');
  win = new BrowserWindow({
    ...restoreBounds(), minWidth: 820, minHeight: 480, show: false, title: 'TAPE Editor',
    backgroundColor: ctx.THEME[theme].bg, titleBarStyle: 'hidden',
    titleBarOverlay: { color: ctx.THEME[theme].bg, symbolColor: ctx.THEME[theme].symbol, height: 32 },
    icon: ctx.icon(),
    webPreferences: { preload: PRELOAD, contextIsolation: true, sandbox: true, spellcheck: false },
  });
  win.removeMenu();
  win.loadFile(path.join(RENDERER, 'editor.html'));
  win.once('ready-to-show', () => { if (win) { win.show(); win.focus(); } });
  let t = null;
  const remember = () => {
    clearTimeout(t);
    t = setTimeout(() => { if (win && !win.isDestroyed() && !win.isMinimized() && !win.isMaximized()) ctx.settings.set('editor.bounds', win.getBounds()); }, 400);
  };
  win.on('resize', remember);
  win.on('move', remember);
  win.on('close', onClose);
  win.on('closed', () => { win = null; releaseFile(); dirty = 0; dirtyWhole = false; log.info('editor: window closed'); });
  win.webContents.on('render-process-gone', (_e, d) => log.critical(`editor renderer gone: ${JSON.stringify(d)}`));
  win.webContents.on('console-message', (_e, level, message, line, src) => {
    if (level >= 2) log.warn(`editor console: ${message} (${path.basename(src || '')}:${line})`, 'editor.console:0');
  });
}

/** Editor close handler: asks before abandoning a running export or unexported slices. */
async function onClose(e) {
  if (closeAllowed) return;
  if (exporting) {
    e.preventDefault();
    const r = await dialog.showMessageBox(win, {
      type: 'question', buttons: ['Stop after this slice and close', 'Keep exporting'], defaultId: 1, cancelId: 1, noLink: true,
      title: 'TAPE is saving slices', message: 'TAPE is still saving slices.', detail: 'Slices already saved stay where they are.',
    });
    log.info(`editor: close during export -> ${r.response === 0 ? 'stop and close' : 'keep exporting'}`);
    if (r.response === 0) { stopFlag = true; closeAfterExport = true; }
    return;
  }
  if (dirty > 0) {
    e.preventDefault();
    const n = dirty, whole = dirtyWhole;
    const r = await dialog.showMessageBox(win, whole ? {
      type: 'question', buttons: ['Export with effects', 'Close without exporting', 'Cancel'], defaultId: 0, cancelId: 2, noLink: true,
      title: 'TAPE Editor', message: 'Export the whole file with its effects before closing?', detail: 'The effects you set on this file are lost when the editor closes. The original stays as it is.',
    } : {
      type: 'question', buttons: [`Export ${n} slice${n > 1 ? 's' : ''}`, 'Close without exporting', 'Cancel'], defaultId: 0, cancelId: 2, noLink: true,
      title: 'TAPE Editor', message: `Export ${n} slice${n > 1 ? 's' : ''} before closing?`, detail: 'Slices you marked but didn\'t export are lost when the editor closes.',
    });
    log.info(`editor: close with ${whole ? 'an unexported whole-file effects chain' : `${n} unexported slices`} -> ${['export', 'close without exporting', 'cancel'][r.response]}`);
    if (r.response === 0) send('ed:exportThenClose');
    if (r.response === 1) { closeAllowed = true; win.close(); }
  }
}

/** Recorder is closing the whole app: give unexported slices a chance. Resolves true to go ahead. */
async function confirmAppClose(parent) {
  if (!win || win.isDestroyed() || (!dirty && !exporting)) return true;
  win.show(); win.focus();
  const r = await dialog.showMessageBox(win, {
    type: 'question', buttons: ['Close TAPE anyway', 'Go back to the editor'], defaultId: 1, cancelId: 1, noLink: true,
    title: 'TAPE Editor', message: exporting ? 'TAPE is still saving slices.' : dirtyWhole ? 'The whole file\'s effects aren\'t exported yet.' : `${dirty} slice${dirty > 1 ? 's aren\'t' : ' isn\'t'} exported yet.`,
    detail: 'Closing TAPE closes the editor too.',
  });
  log.info(`editor: app close with ${dirtyWhole ? 'whole-file effects' : dirty} unexported (exporting=${exporting}) -> ${r.response === 0 ? 'close anyway' : 'back to editor'}`);
  if (r.response === 0) { closeAllowed = true; stopFlag = true; }
  return r.response === 0;
}

/** Push theme, titlebar colors, icon and editor settings into the open editor window. */
function applySettings() {
  if (!win || win.isDestroyed()) return;
  const theme = ctx.settings.get('appearance.theme');
  try { win.setTitleBarOverlay({ color: ctx.THEME[theme].bg, symbolColor: ctx.THEME[theme].symbol, height: 32 }); win.setBackgroundColor(ctx.THEME[theme].bg); } catch (e) { log.warn(`editor overlay: ${e.message}`); }
  try { win.setIcon(ctx.icon()); } catch { /* ignore */ }
  send('ed:settings', ctx.settings.all());
}

/** App shutdown hook: release the open file and delete its decoded temp copy. */
function cleanup() { releaseFile(); }

/** Forget the open file: stop serving it, delete its decoded temp WAV. */
function releaseFile() {
  if (!cur) return;
  media.delete(cur.token);
  if (cur.decoded) fs.promises.unlink(cur.decoded).then(() => log.info(`editor: removed decoded temp ${cur && cur.decoded || ''}`)).catch(() => {});
  cur = null;
}

// ------------------------------------------------------------------ files

/** Duration of an MP3 without decoding it: Xing/Info frame count when present, else CBR size / bitrate. */
function mp3Seconds(file, bytes) {
  try {
    const fd = fs.openSync(file, 'r'), b = Buffer.alloc(65536);
    const n = fs.readSync(fd, b, 0, b.length, 0); fs.closeSync(fd);
    let o = 0;
    if (b.toString('ascii', 0, 3) === 'ID3') o = 10 + ((b[6] & 0x7f) << 21 | (b[7] & 0x7f) << 14 | (b[8] & 0x7f) << 7 | (b[9] & 0x7f));
    for (; o + 4 < n; o++) {
      if (b[o] !== 0xff || (b[o + 1] & 0xe0) !== 0xe0) continue;
      const ver = (b[o + 1] >> 3) & 3, layer = (b[o + 1] >> 1) & 3, bi = b[o + 2] >> 4, si = (b[o + 2] >> 2) & 3;
      if (layer !== 1 || bi === 0 || bi === 15 || si === 3 || ver === 1) continue;
      const v1 = ver === 3;
      const kbps = (v1 ? [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320] : [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160])[bi];
      const sr = [[11025, 12000, 8000], null, [22050, 24000, 16000], [44100, 48000, 32000]][ver][si];
      const spf = v1 ? 1152 : 576;
      const x = b.indexOf('Xing', o), i = b.indexOf('Info', o);
      const xo = x > 0 && x < o + 64 ? x : i > 0 && i < o + 64 ? i : -1;
      if (xo > 0 && (b.readUInt32BE(xo + 4) & 1)) return b.readUInt32BE(xo + 8) * spf / sr;
      return (bytes - o) * 8 / (kbps * 1000);
    }
  } catch (e) { log.debug(`mp3Seconds ${file}: ${e.message}`); }
  return null;
}

/** List TAPE recordings in the save folder (newest first), hiding _SLICE_ files. */
function library() {
  const t0 = Date.now();
  const folder = ctx.settings.get('general.folder');
  let items = [];
  try {
    for (const name of fs.readdirSync(folder)) {
      const ext = path.extname(name).toLowerCase();
      if (ext !== '.wav' && ext !== '.mp3') continue;
      if (/_SLICE_\d{2,3}/i.test(name)) continue; // slices live beside their originals; the library lists recordings
      const p = path.join(folder, name);
      let st; try { st = fs.statSync(p); } catch { continue; }
      if (!st.isFile()) continue;
      let seconds = null;
      if (ext === '.wav') { try { seconds = wav.readInfo(p).seconds; } catch { seconds = null; } }
      else seconds = mp3Seconds(p, st.size);
      items.push({ path: p, name, fmt: ext.slice(1).toUpperCase(), seconds, mtime: st.mtimeMs, bytes: st.size });
    }
  } catch (e) {
    log.warn(`editor: library ${folder}: ${e.code} ${e.message}`);
    return { folder, items: [], error: e.code === 'ENOENT' ? 'missing' : 'unreadable' };
  }
  items.sort((a, b) => b.mtime - a.mtime);
  const total = items.length;
  items = items.slice(0, 300);
  log.info(`editor: library ${folder}: ${total} recordings (${Date.now() - t0} ms)`);
  return { folder, items, total };
}

/** Compute waveform peaks in a worker thread so the main process never stalls on long files. */
function peaksInWorker(file, info, seq) {
  return new Promise((resolve, reject) => {
    const w = new Worker(path.join(__dirname, 'audio', 'peaks.worker.js'), { workerData: { file, info: { ...info, fmtBody: null } } });
    if (opening && opening.seq === seq) opening.worker = w;
    w.on('message', m => {
      if (m.type === 'progress') send('ed:loading', { step: 'draw', pct: m.done / m.total * 100, done: m.done / info.rate, total: m.total / info.rate });
      else if (m.type === 'done') { resolve(m); w.terminate(); }
      else if (m.type === 'cancelled') { reject(Object.assign(new Error('cancelled'), { code: 'cancelled' })); w.terminate(); }
      else if (m.type === 'error') { reject(Object.assign(new Error(m.message), { code: m.code || 'peaks_failed', detail: m.stack })); w.terminate(); }
    });
    w.on('error', e => reject(Object.assign(e, { code: 'peaks_failed' })));
  });
}

const OPEN_HUMAN = {
  helper_busy: 'TAPE is recording right now. MP3 files open once the recording stops (WAV files open any time).',
  helper_missing: 'TAPE\'s audio helper isn\'t running, so MP3 files can\'t be opened right now. Restart TAPE.',
  open_failed: 'TAPE couldn\'t open this file. It may have been moved, or another program has it locked.',
};

/** Open a WAV/MP3 for slicing: decode MP3 via the helper, read the header, build peaks. Cancellable via cancelOpen. */
async function openFile(file) {
  const seq = ++openSeq, t0 = Date.now();
  opening = { seq };
  log.info(`editor: opening ${file}`);
  let decoded = null;
  try {
    let st;
    try { st = fs.statSync(file); } catch (e) { throw Object.assign(new Error(e.message), { code: 'open_failed', detail: `${e.code}: ${e.message}` }); }
    const ext = path.extname(file).toLowerCase();
    let wavPath = file;
    if (ext !== '.wav') {
      fs.mkdirSync(tmpDir(), { recursive: true });
      decoded = path.join(tmpDir(), `dec_${crypto.randomBytes(5).toString('hex')}.wav`);
      opening.decoding = true;
      send('ed:loading', { step: 'decode', pct: 0, done: 0, total: mp3Seconds(file, st.size) || 0 });
      const r = await helperRun({ cmd: 'decode', src: file, dst: decoded }, p => send('ed:loading', { step: 'decode', pct: p.pct, done: p.done, total: p.total }));
      opening.decoding = false;
      log.info(`editor: decoded ${file} -> ${decoded}: ${JSON.stringify(r)}`);
      wavPath = decoded;
    }
    if (seq !== openSeq) throw Object.assign(new Error('superseded'), { code: 'cancelled' });
    const info = wav.readInfo(wavPath);
    log.info(`editor: ${path.basename(wavPath)} ${info.rate} Hz ${info.bits}-bit${info.float ? ' float' : ''} ${info.channels} ch, ${info.frames} frames (${info.seconds.toFixed(3)} s), data @${info.dataOffset}`);
    send('ed:loading', { step: 'draw', pct: 0, done: 0, total: info.seconds });
    const p = await peaksInWorker(wavPath, info, seq);
    if (seq !== openSeq) throw Object.assign(new Error('superseded'), { code: 'cancelled' });
    releaseFile();
    const token = crypto.randomBytes(12).toString('hex');
    media.set(token, wavPath);
    cur = { path: file, wavPath, decoded, info, token };
    decoded = null; // owned by cur now
    opening = null;
    log.info(`editor: opened ${file} in ${Date.now() - t0} ms (bucket ${p.bucket}, ${p.peaks.length} peaks, ${p.blocks.length} blocks)`);
    return {
      ok: true, url: `${SCHEME}://audio/${token}`,
      file: {
        path: file, name: path.basename(file), base: names.baseOf(file), dir: path.dirname(file), ext: ext.slice(1),
        decoded: !!cur.decoded, rate: info.rate, bits: info.bits, float: info.float, channels: info.channels,
        seconds: info.seconds, frames: info.frames, bytes: st.size, blockAlign: info.blockAlign, dataOffset: info.dataOffset,
      },
      peaks: p.peaks, bucket: p.bucket, blocks: p.blocks, blockFrames: p.blockFrames,
    };
  } catch (e) {
    if (decoded) fs.promises.unlink(decoded).catch(() => {});
    if (opening && opening.seq === seq) opening = null;
    if (e.code === 'cancelled') { log.info(`editor: open of ${file} cancelled after ${Date.now() - t0} ms`); return { ok: false, cancelled: true }; }
    log.error(`editor: open ${file} failed after ${Date.now() - t0} ms: ${e.code} ${e.message} | ${e.detail || ''}`);
    return { ok: false, code: e.code || 'internal', human: OPEN_HUMAN[e.code] || null, detail: `${e.code || 'error'}: ${e.detail || e.message}\nsource ${file}\nsee app.log session ${log.session}` };
  }
}

/** Abort the in-progress open (stops the peaks worker and any helper decode). */
function cancelOpen() {
  if (!opening) return;
  log.info('editor: cancel open requested');
  openSeq++;
  if (opening.decoding && job && job.kind === 'decode') ctx.helper() && ctx.helper().send({ cmd: 'cancel_encode' });
  if (opening.worker) opening.worker.postMessage('cancel');
  opening = null;
}

// ------------------------------------------------------------------ export

/** Export the requested slices as WAV or MP3 next to the original; returns per-slice results. */
async function runExport(req) {
  if (!cur) return { ok: false, code: 'no_file' };
  if (exporting) return { ok: false, code: 'already' };
  const folder = req.folder || path.dirname(cur.path);
  if (req.fmt === 'mp3' && ctx.isBusy()) {
    return { ok: false, code: 'helper_busy', human: 'TAPE is recording right now. MP3 export uses the same audio helper — export as WAV, or wait for the recording to stop.' };
  }
  exporting = true; stopFlag = false;
  cancelBuf = new Int32Array(new SharedArrayBuffer(4));
  const t0 = Date.now();
  const whole = req.slices.length === 1 && req.slices[0].whole;
  log.info(`editor: export ${whole ? 'whole file with effects' : `${req.slices.length} slices (${req.slices.filter(s => s.chain).length} with a chain)`} as ${req.fmt} to ${folder} (fades ${!!ctx.settings.get('editor.edgeFades')}) from ${cur.path}: ${JSON.stringify(req.slices.map(s => [s.index, s.s, s.e, s.label || '']))}`);
  try {
    const res = await slicer.exportSlices({
      src: cur.wavPath, info: cur.info, base: names.baseOf(cur.path), slices: req.slices, total: req.total,
      folder, fmt: req.fmt, fades: !!ctx.settings.get('editor.edgeFades'), tmpDir: tmpDir(),
      encode: (src, dst) => helperRun({ cmd: 'encode', src, dst, kbps: 320 }),
      onStatus: (id, status, extra) => send('ed:export', { id, status, ...(extra || {}) }),
      shouldStop: () => stopFlag, cancel: cancelBuf, log,
    });
    log.info(`editor: export done in ${Date.now() - t0} ms: ${res.written.length} written, ${res.failed.length} failed, stopped=${res.stopped}, cancelled=${res.cancelled}, folderError=${res.folderError ? res.folderError.code : 'none'}`);
    if (!res.folderError && !res.failed.length) ctx.settings.set('editor.lastFormat', req.fmt);
    return { ok: true, folder, ...res, folderDetail: res.folderError ? `folder_unwritable: ${folder}\n${res.folderError.detail}\nsee app.log session ${log.session}` : null };
  } catch (e) {
    log.error(`editor: export crashed: ${e.stack}`);
    return { ok: false, code: 'internal', human: 'Something went wrong while saving slices.', detail: `${e.message}\nsee app.log session ${log.session}` };
  } finally {
    exporting = false; cancelBuf = null;
    if (closeAfterExport && win && !win.isDestroyed()) { closeAllowed = true; win.close(); }
  }
}

/** Settings › Effects "Open presets folder" and the presets popover's footer button. */
async function openPresetsFolder() {
  const dir = path.join(ctx.DATA_DIR, 'presets');
  try { fs.mkdirSync(dir, { recursive: true }); } catch (e) { log.warn(`presets: mkdir ${dir}: ${e.code}`); }
  const err = await shell.openPath(dir);
  if (err) log.warn(`presets: open folder ${dir}: ${err}`); else log.info(`presets: opened folder ${dir}`);
  return !err;
}

// ------------------------------------------------------------------ IPC

/** Register editor IPC handlers; every handler ignores senders other than the editor window. */
function registerIpc() {
  const fromEditor = e => win && !win.isDestroyed() && e.sender === win.webContents;
  const guard = fn => (e, ...a) => (fromEditor(e) ? fn(...a) : null);

  ipcMain.handle('ed:init', guard(() => {
    const f = pendingFile; pendingFile = null;
    return { settings: ctx.settings.all(), defaults: ctx.settings.defaults(), file: f, session: log.session, folder: ctx.settings.get('general.folder') };
  }));
  ipcMain.on('ed:log', (e, level, where, msg) => { if (fromEditor(e)) (log[level] || log.info)(String(msg).slice(0, 2000), `editor.${where}`); });
  ipcMain.handle('ed:library', guard(library));
  ipcMain.handle('ed:open', guard(file => openFile(String(file))));
  ipcMain.handle('ed:cancelOpen', guard(cancelOpen));
  ipcMain.handle('ed:export', guard(req => runExport(req)));
  ipcMain.handle('ed:track', guard(async (a, b) => {   // R5: preview asks when a chain first needs the slice's pitch
    if (!cur) return { ok: false, code: 'no_file' };
    const A = Math.max(0, Math.min(cur.info.frames, a | 0)), B = Math.max(A, Math.min(cur.info.frames, b | 0));
    try { return { ok: true, track: await tracks.get({ src: cur.wavPath, info: cur.info, a: A, b: B }, log) }; }
    catch (e) { log.warn(`editor: pitch track [${A}, ${B}) failed: ${e.message} — Robot pitch / Follow voice pass through`); return { ok: false, code: 'track_failed', human: 'TAPE couldn\'t find the voice\'s pitch in this slice. It plays as it is.' }; }
  }));
  ipcMain.handle('ed:stopExport', guard(() => { log.info('editor: stop after this slice'); stopFlag = true; }));
  ipcMain.handle('ed:cancelExport', guard(() => { log.info('editor: cancel the render running now'); stopFlag = true; if (cancelBuf) Atomics.store(cancelBuf, 0, 1); }));
  ipcMain.handle('ed:presets', guard(() => presets.list()));
  ipcMain.handle('ed:presetSave', guard((name, chain, replace) => presets.save(name, chain, !!replace)));
  ipcMain.handle('ed:presetDelete', guard(name => presets.remove(name)));
  ipcMain.handle('ed:presetRestore', guard((preset, index) => presets.restore(preset, index)));
  ipcMain.handle('ed:openPresets', guard(() => openPresetsFolder()));
  ipcMain.handle('ed:set', guard((key, value) => {
    if (!/^editor\./.test(key)) return { ok: false };
    return ctx.settings.set(key, value);
  }));
  ipcMain.handle('ed:dirty', guard((n, whole) => { dirty = Math.max(0, Number(n) || 0); dirtyWhole = dirty > 0 && whole === true; }));
  ipcMain.handle('ed:closeNow', guard(() => { closeAllowed = true; if (win) win.close(); }));
  ipcMain.handle('ed:chooseFolder', guard(async current => {
    const r = await dialog.showOpenDialog(win, { title: 'Save these slices to', defaultPath: current, properties: ['openDirectory', 'createDirectory'] });
    if (r.canceled) return null;
    log.info(`editor: export folder picked (this export only): ${r.filePaths[0]}`);
    return r.filePaths[0];
  }));
  ipcMain.handle('ed:chooseImport', guard(async () => {
    const r = await dialog.showOpenDialog(win, { title: 'Import a WAV or MP3', defaultPath: ctx.settings.get('general.folder'), properties: ['openFile'], filters: [{ name: 'Audio', extensions: ['wav', 'mp3'] }] });
    if (r.canceled) return null;
    log.info(`editor: import picked ${r.filePaths[0]}`);
    return r.filePaths[0];
  }));
  ipcMain.handle('ed:reveal', guard(file => {
    if (!fs.existsSync(file)) { log.warn(`editor: reveal ${file}: gone`); return false; }
    shell.showItemInFolder(file); log.info(`editor: revealed ${file}`); return true;
  }));
  ipcMain.handle('ed:openSettings', guard(() => { log.info('editor: open Settings > Editor in the recorder'); ctx.openRecorderSettings('editor'); }));
  ipcMain.handle('ed:logTail', guard(n => ctx.logTail(n)));
}

module.exports = { registerScheme, init, open, openPresetsFolder, onHelperEvent, onHelperGone, jobActive, confirmAppClose, applySettings, cleanup, isOpen: () => !!win, window: () => win, dirtyState: () => ({ dirty, whole: dirtyWhole }) };
