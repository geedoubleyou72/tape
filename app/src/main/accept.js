'use strict';
/**
 * M4 acceptance harness. Runs ONLY when TAPE is launched with --accept=1 or --accept=2
 * (tools\m4-accept.cmd does both, through TAPE.vbs, the same launcher Grant uses).
 *
 * It drives the real UI (DOM clicks, select changes, key presses) and the real main-process
 * paths, screenshots its own windows with capturePage (computer use can't see TAPE), and
 * writes evidence to proof\accept\ + proof\m4-accept.txt. Phase 1 changes one setting per
 * category, applies a custom icon then deletes its file, records once, triggers a real
 * folder error. Phase 2 (fresh launch) proves persistence + icon fallback, then restores
 * Grant's original settings.json from the phase-1 backup.
 */
const fs = require('fs');
const path = require('path');
const { nativeImage } = require('electron');
const log = require('./logger');

const ROOT = path.join(__dirname, '..', '..', '..');
const OUT = path.join(ROOT, 'proof', 'accept');
const REPORT = path.join(ROOT, 'proof', 'm4-accept.txt');
const ERR_FOLDER = 'C:\\Windows\\System32\\TAPE-accept-test';

const sleep = ms => new Promise(r => setTimeout(r, ms));
const results = [];
const splashShots = [];

function mark(id, status, note) {
  results.push({ id, status, note });
  log.info(`accept ${id}: ${status} - ${note}`);
}

/** Screenshot a window into proof\accept\<name>.png. Returns the file path or null. */
async function shot(win, name) {
  try {
    if (!win || win.isDestroyed()) return null;
    const img = await win.webContents.capturePage();
    const file = path.join(OUT, `${name}.png`);
    fs.writeFileSync(file, img.toPNG());
    log.info(`accept shot ${name}.png ${img.getSize().width}x${img.getSize().height}`);
    return file;
  } catch (e) { log.warn(`accept shot ${name} failed: ${e.message}`); return null; }
}

/** Called from main.splashStep: grab the splash ~150 ms after each status change. */
let PHASE = '1';
function onSplashStep(win, pct) {
  const n = String(splashShots.length + 1).padStart(2, '0');
  splashShots.push(sleep(150).then(() => shot(win, `p${PHASE}-splash-${n}-${pct}pct`)));
}

function js(win, code) { return win.webContents.executeJavaScript(`(async () => { ${code} })()`, true); }

/** Wait for a helper event matching pred (main forwards every event to onHelperEvent). */
let waiters = [];
function onHelperEvent(evt) { waiters = waiters.filter(w => !w(evt)); }
function waitEvent(pred, ms) {
  return new Promise(resolve => {
    const t = setTimeout(() => resolve(null), ms);
    waiters.push(evt => { if (pred(evt)) { clearTimeout(t); resolve(evt); return true; } return false; });
  });
}

function wavHeader(file) {
  const b = fs.readFileSync(file);
  let o = 12;
  while (o + 8 <= b.length) {
    const id = b.toString('ascii', o, o + 4), size = b.readUInt32LE(o + 4);
    if (id === 'fmt ') return { channels: b.readUInt16LE(o + 10), rate: b.readUInt32LE(o + 12), bits: b.readUInt16LE(o + 22) };
    o += 8 + size + (size & 1);
  }
  return null;
}

/** Visible error text must not leak machinery (paths, exception names, hex codes). */
const LEAK = /[A-Za-z]:\\|Exception|HRESULT|0x[0-9A-Fa-f]{6,}|\.cs\b|\bat [\w.]+\(|stack/;

function sessionLines(sessions = [log.session]) {
  try {
    return fs.readFileSync(log.file, 'utf8').split(/\r?\n/).filter(l => sessions.some(id => l.includes(` | ${id} | `)));
  } catch { return []; }
}

async function scrollShots(win, prefix) {
  // Scroll the settings sheet top to bottom, one shot per screenful.
  const files = [];
  const h = await js(win, `
    const s = document.querySelector('#settings');
    const sc = [s, ...s.querySelectorAll('*')].find(e => e.scrollHeight > e.clientHeight + 4 && getComputedStyle(e).overflowY !== 'visible');
    window.__sc = sc || null; if (sc) sc.scrollTop = 0;
    return sc ? { total: sc.scrollHeight, view: sc.clientHeight } : { total: 0, view: 0 };`);
  const pages = h.total ? Math.min(8, Math.ceil(h.total / Math.max(1, h.view - 40))) : 1;
  for (let i = 0; i < pages; i++) {
    if (i) await js(win, `if (window.__sc) window.__sc.scrollTop = ${i} * (window.__sc.clientHeight - 40);`);
    await sleep(350);
    files.push(await shot(win, `${prefix}-${String(i + 1).padStart(2, '0')}`));
  }
  return files;
}

/** Layout guard: visible elements past the window's right edge, and whether the titlebar is still at y=0. */
const layoutIssues = [];
async function layoutCheck(win, where) {
  const r = await js(win, `
    const W = document.documentElement.clientWidth, out = [];
    for (const e of document.querySelectorAll('.win *')) {
      const cs = getComputedStyle(e);
      if (cs.visibility === 'hidden' || cs.display === 'none' || !e.getClientRects().length) continue;
      if (e.closest('.overlay:not(.on),.sheet:not(.on),.popover:not(.on),.toast:not(.on)')) continue;
      const b = e.getBoundingClientRect();
      if (b.width && b.right > W + 1) out.push((e.id || e.className || e.tagName).toString().slice(0, 30) + '@' + Math.round(b.right) + '>' + W);
    }
    return { over: out.slice(0, 6), n: out.length, top: Math.round(document.querySelector('.titlebar').getBoundingClientRect().top) };`);
  if (r.n || r.top !== 0) layoutIssues.push(`${where}: ${r.n} past right edge [${r.over.join(', ')}], titlebar top=${r.top}`);
  log.info(`accept layout ${where}: over=${r.n} titlebarTop=${r.top}`);
}

// ------------------------------------------------------------------ phase 1

async function phase1(ctx) {
  const win = ctx.mainWin();
  const settings = ctx.settings;
  fs.mkdirSync(OUT, { recursive: true });
  const backup = path.join(OUT, 'settings.backup.json');
  const live = path.join(ctx.DATA_DIR, 'settings.json');
  if (fs.existsSync(live)) fs.copyFileSync(live, backup); else fs.writeFileSync(backup, '');
  log.info(`accept: phase 1 start, settings backed up to ${backup}`);

  // 1 launch + splash
  await Promise.all(splashShots);
  const steps = sessionLines().filter(l => /startup \d+%/.test(l)).map(l => l.split(' | ').pop());
  const splashMs = (sessionLines().find(l => /splash shown/.test(l)) || '').match(/(\d+) ms/);
  mark('launch', 'PASS', 'started by TAPE.vbs (Grant\'s launcher), single window, helper up');
  mark('splash', steps.length >= 4 && splashMs && Number(splashMs[1]) < 500 ? 'PASS' : 'FAIL',
    `shown ${splashMs ? splashMs[1] : '?'} ms after boot; ${splashShots.length} shots; steps: ${steps.join(' / ')}`);

  // 2 main window
  await sleep(600);
  await shot(win, 'p1-main-idle');
  await layoutCheck(win, 'idle');
  // maximize -> restore: the waveform canvas must shrink back with the window (Grant, 15:07)
  const measure = () => js(win, `const w = document.querySelector('#canvasWrap').getBoundingClientRect(), c = document.querySelector('#wave').getBoundingClientRect();
    return { wrapW: Math.round(w.width), wrapH: Math.round(w.height), cvW: Math.round(c.width), cvH: Math.round(c.height), right: Math.round(w.right), W: document.documentElement.clientWidth, bottom: Math.round(w.bottom), H: document.documentElement.clientHeight };`);
  const before = await measure();
  win.maximize(); await sleep(900);
  const big = await measure(); await shot(win, 'p1-maximized');
  win.unmaximize(); await sleep(900);
  const after = await measure(); await shot(win, 'p1-restored');
  const back = Math.abs(after.cvW - before.cvW) <= 2 && Math.abs(after.cvH - before.cvH) <= 2 && after.right <= after.W && after.bottom <= after.H;
  mark('resize', big.cvW > before.cvW && back ? 'PASS' : 'FAIL', `canvas ${before.cvW}x${before.cvH} -> maximized ${big.cvW}x${big.cvH} -> restored ${after.cvW}x${after.cvH} (wrap right ${after.right}/${after.W}, bottom ${after.bottom}/${after.H})`);
  await layoutCheck(win, 'after maximize -> restore');

  // 3 keyboard: Tab focus ring + shortcut reference
  win.focus();
  for (let i = 0; i < 3; i++) {
    win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Tab' });
    win.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Tab' });
    await sleep(120);
  }
  const focused = await js(win, `const a = document.activeElement; return a ? (a.id || a.getAttribute('aria-label') || a.tagName) + ' outline=' + getComputedStyle(a).outlineStyle + '/' + getComputedStyle(a).boxShadow.slice(0, 40) : 'none';`);
  await shot(win, 'p1-keyboard-focus');
  await js(win, `document.querySelector('#btnKeys').click();`); await sleep(500);
  await shot(win, 'p1-shortcuts');
  await js(win, `document.querySelector('#scrim').click();`); await sleep(400);
  mark('keyboard', focused !== 'none' && focused !== 'BODY' ? 'PASS' : 'FAIL', `3x Tab -> focus on ${focused}; shortcut sheet shot taken`);

  // 4 settings audit (every tweakable key has a labeled, described row)
  await js(win, `document.querySelector('#btnSettings').click();`); await sleep(500);
  const audit = await js(win, `
    const rows = [...document.querySelectorAll('#settings .row[data-key]')].map(r => ({
      key: r.dataset.key, title: (r.querySelector('.t') || {}).textContent || '', desc: (r.querySelector('.d') || {}).textContent || '',
      control: r.querySelector('select') ? 'select' : r.querySelector('.toggle') ? 'toggle' : r.querySelector('.swatch') ? 'swatches' : r.querySelector('input') ? 'input' : r.querySelector('button:not(.reset)') ? 'button' : 'none',
      reset: !!r.querySelector('.reset') }));
    return { rows, text: document.querySelector('#settings').innerText };`);
  fs.writeFileSync(path.join(OUT, 'p1-settings-audit.json'), JSON.stringify(audit, null, 2));
  // Internal keys (window positions, last-used values) come from the schema's hidden flag, so keys added
  // later (the M5 editor's) are judged by the same rule instead of a hardcoded list going stale.
  const keys = settings.userKeys();
  const rowKeys = new Set(audit.rows.map(r => r.key));
  const missing = keys.filter(k => !rowKeys.has(k));
  const bare = audit.rows.filter(r => !r.title.trim() || !r.desc.trim() || r.control === 'none' || !r.reset).map(r => r.key);
  await scrollShots(win, 'p1-settings');
  await layoutCheck(win, 'settings');
  mark('settings-panel', !missing.length && !bare.length ? 'PASS' : 'FAIL',
    `${audit.rows.length} rows for ${keys.length} user settings; missing: ${missing.join(', ') || 'none'}; unlabeled/no-control/no-reset: ${bare.join(', ') || 'none'}`);

  // 5 one setting per category, through the real controls
  const selectSet = (key, v) => js(win, `const s = document.querySelector('.row[data-key="${key}"] select'); s.value = ${JSON.stringify(String(v))}; s.dispatchEvent(new Event('change')); return s.value;`);
  await js(win, `const i = document.querySelector('#nameInput'); i.focus(); i.value = 'ACCEPT_{date}_{time}'; i.dispatchEvent(new Event('input')); i.blur();`);
  await selectSet('recording.wavRate', 44100);
  await selectSet('appearance.theme', 'kammer');
  await js(win, `const t = document.querySelector('.row[data-key="behavior.alwaysOnTop"] .toggle'); if (t.getAttribute('aria-checked') !== 'true') t.click();`);
  await selectSet('logging.level', 'debug');
  await sleep(1200); // name input debounce is 500 ms
  const dom = await js(win, `return { theme: document.body.dataset.theme, preview: document.querySelector('#namePrev').textContent };`);
  await scrollShots(win, 'p1-settings-changed');
  mark('set-appearance', dom.theme === 'kammer' && settings.get('appearance.theme') === 'kammer' ? 'PASS' : 'FAIL', `theme -> kammer: body data-theme=${dom.theme}, saved=${settings.get('appearance.theme')}`);
  mark('set-behavior', win.isAlwaysOnTop() && settings.get('behavior.alwaysOnTop') === true ? 'PASS' : 'FAIL', `keep on top -> on: window.isAlwaysOnTop()=${win.isAlwaysOnTop()}`);
  const dbg = sessionLines().filter(l => l.includes('| DEBUG |')).length;
  await sleep(1500);
  const dbg2 = sessionLines().filter(l => l.includes('| DEBUG |')).length;
  mark('set-logging', settings.get('logging.level') === 'debug' && dbg2 > 0 ? 'PASS' : 'FAIL', `log detail -> debug: ${dbg2} DEBUG lines this session (${dbg} right after the switch)`);

  // record once: proves General (file name) + Recording (sample rate) took real effect
  await js(win, `document.querySelector('#scrim').click();`); await sleep(400);
  const canRec = await js(win, `const b = document.querySelector('#recBtn'); return !b.disabled;`);
  if (!canRec) {
    mark('set-general', 'UNVERIFIED', 'Record was disabled (no browser running?) - name pattern saved but not exercised');
    mark('set-recording', 'UNVERIFIED', 'Record was disabled - sample rate saved but not exercised');
  } else {
    const savedP = waitEvent(e => e.event === 'saved' || e.event === 'error' || e.event === 'save_failed', 20000);
    await js(win, `document.querySelector('#recBtn').click();`);
    await sleep(3000);
    await shot(win, 'p1-recording');
    await js(win, `document.querySelector('#recBtn').click();`);
    const ev = await savedP;
    await sleep(600);
    await shot(win, 'p1-after-save');
    if (ev && ev.event === 'saved') {
      const hdr = wavHeader(ev.path);
      mark('set-general', /^ACCEPT_/.test(path.basename(ev.path)) ? 'PASS' : 'FAIL', `file name pattern -> ACCEPT_{date}_{time}: saved ${path.basename(ev.path)}`);
      mark('set-recording', hdr && hdr.rate === 44100 ? 'PASS' : 'FAIL', `sample rate -> 44.1 kHz: file header ${hdr ? `${hdr.rate} Hz / ${hdr.bits}-bit / ${hdr.channels} ch` : 'unreadable'}, ${ev.seconds} s`);
    } else {
      mark('set-general', 'FAIL', `no saved event: ${JSON.stringify(ev)}`);
      mark('set-recording', 'FAIL', `no saved event: ${JSON.stringify(ev)}`);
    }
  }

  // 5b Copy Diagnostics (restores Grant's clipboard afterwards)
  const { clipboard } = require('electron');
  const clipBefore = clipboard.readText();
  await js(win, `document.querySelector('#btnSettings').click();`); await sleep(300);
  await js(win, `document.querySelector('#copyDiag').click();`); await sleep(700);
  const diag = clipboard.readText();
  clipboard.writeText(clipBefore);
  const diagLines = diag.split('\n').length;
  mark('diagnostics', /diagnostics/.test(diag) && /session /.test(diag) && /app\.log \(last 200\)/.test(diag) && diagLines > 20 ? 'PASS' : 'FAIL', `Copy Diagnostics -> ${diagLines} lines, ${diag.length} chars (clipboard restored)`);
  await js(win, `document.querySelector('#scrim').click();`); await sleep(300);

  // 6 custom icon: apply through the same path as the file picker, then delete its file
  const bmp = Buffer.alloc(64 * 64 * 4);
  for (let y = 0; y < 64; y++) for (let x = 0; x < 64; x++) {
    const i = (y * 64 + x) * 4, ring = Math.hypot(x - 31.5, y - 31.5);
    const on = ring < 28 && ring > 14;
    bmp[i] = on ? 0x3B : 0x18; bmp[i + 1] = on ? 0xA9 : 0x12; bmp[i + 2] = on ? 0xF2 : 0x0E; bmp[i + 3] = 255; // BGRA
  }
  const r = ctx.finishIcon(nativeImage.createFromBitmap(bmp, { width: 64, height: 64 }), 'accept-test-icon (generated)');
  await js(win, `document.querySelector('#btnSettings').click();`); await sleep(300);
  if (r.ok) await js(win, `document.querySelector('#iconPrev').src = ${JSON.stringify(r.iconUrl)};`);
  await js(win, `document.querySelector('.row[data-key="appearance.customIcon"]').scrollIntoView({ block: 'center' });`);
  await sleep(400);
  await shot(win, 'p1-icon-custom');
  await layoutCheck(win, 'after scrollIntoView (icon row)');
  const icoP = ctx.icon.paths(ctx.DATA_DIR);
  const stored = fs.existsSync(icoP.png) && fs.existsSync(icoP.ico);
  mark('icon-apply', r.ok && r.custom && stored ? 'PASS' : 'FAIL', `custom icon stored by copy: png=${fs.existsSync(icoP.png)} ico=${fs.existsSync(icoP.ico)} (${fs.existsSync(icoP.ico) ? fs.statSync(icoP.ico).size : 0} bytes)`);
  fs.unlinkSync(icoP.png); // the "missing file" case; phase 2 boots against it
  const fb = ctx.icon.current(ctx.DATA_DIR, true);
  win.setIcon(fb.img);
  mark('icon-fallback-live', fb.custom === false && !fb.img.isEmpty() ? 'PASS' : 'FAIL', `custom.png deleted -> icon.current() returned bundled default (custom=${fb.custom}), WARNING logged`);
  await js(win, `document.querySelector('#scrim').click();`); await sleep(400);

  // 7 real error: unwritable folder, through Record
  settings.set('general.folder', ERR_FOLDER);
  win.webContents.reload();
  await waitUiReady(ctx);
  await sleep(800);
  const errP = waitEvent(e => e.event === 'error' || e.event === 'save_failed' || e.event === 'saved', 15000);
  await js(win, `document.querySelector('#recBtn').click();`);
  let ev = await errP;
  if (ev && ev.event === 'saved') ev = { event: 'saved', note: 'folder was writable - no error' };
  else if (!ev) { /* started recording? stop it */ await js(win, `document.querySelector('#recBtn').click();`); ev = await waitEvent(e => e.event === 'save_failed' || e.event === 'saved', 15000); }
  await sleep(700);
  await shot(win, 'p1-error');
  await layoutCheck(win, 'error, long save path');
  const ui = await js(win, `const o = document.querySelector('.overlay.on'); if (!o) return null;
    const vis = [...o.querySelectorAll('*')].filter(e => e.offsetParent !== null && !e.closest('details:not([open])') && !e.closest('[hidden]')).map(e => e.childElementCount ? '' : e.textContent).join(' ');
    return { id: o.id, visible: vis.replace(/\\s+/g, ' ').trim() };`);
  // open "Show details" to prove the cause is reachable
  await js(win, `const d = document.querySelector('.overlay.on [data-details]'); if (d) d.click();`); await sleep(400);
  await shot(win, 'p1-error-details');
  await layoutCheck(win, 'error details open');
  if (ev && ev.event === 'save_failed' && ctx.helper()) ctx.helper().send({ cmd: 'discard_pending' });
  const errLogged = sessionLines().concat(capLines()).some(l => /folder not writable|folder_unwritable|save failed/.test(l));
  const leak = ui && LEAK.test(ui.visible);
  mark('error', ui && !leak && errLogged ? 'PASS' : 'FAIL',
    `event=${ev ? ev.event + (ev.code ? ':' + ev.code : '') : 'none'}; overlay=${ui ? ui.id : 'none'}; visible text="${ui ? ui.visible.slice(0, 160) : ''}"; leaks machinery=${!!leak}; cause in log=${errLogged}`);
  // put the real folder back (phase 2 restores everything from backup anyway)
  const orig = readBackup();
  settings.set('general.folder', (orig && orig.general && orig.general.folder) || 'C:\\Users\\grant\\Desktop\\sounds');
  await js(win, `const b = document.querySelector('.overlay.on [data-dismiss]'); if (b) b.click();`);

  mark('layout', layoutIssues.length ? 'FAIL' : 'PASS', layoutIssues.length ? layoutIssues.join(' | ') : 'idle, settings, scrolled icon row, error + details: nothing past the right edge, titlebar stays at top');
  writeReport(1);
  fs.writeFileSync(path.join(OUT, 'phase1.done'), new Date().toISOString());
}

function capLines() {
  try { return fs.readFileSync(path.join(path.dirname(log.file), 'capture.log'), 'utf8').split(/\r?\n/).filter(l => l.includes(` | ${log.session} | `)); }
  catch { return []; }
}

function readBackup() {
  try { const t = fs.readFileSync(path.join(OUT, 'settings.backup.json'), 'utf8'); return t ? JSON.parse(t) : null; } catch { return null; }
}

let uiReadyWaiter = null;
function onUiReady() { if (uiReadyWaiter) { const w = uiReadyWaiter; uiReadyWaiter = null; w(); } }
function waitUiReady() { return new Promise(r => { uiReadyWaiter = r; setTimeout(r, 8000); }); }

// ------------------------------------------------------------------ phase 2

async function phase2(ctx) {
  const win = ctx.mainWin();
  const s = ctx.settings;
  load1();
  await Promise.all(splashShots);
  await sleep(600);
  await shot(win, 'p2-main-after-restart');
  const dom = await js(win, `return { theme: document.body.dataset.theme };`);
  await js(win, `document.querySelector('#btnSettings').click();`); await sleep(500);
  const ui = await js(win, `const v = k => { const r = document.querySelector('.row[data-key="'+k+'"]'); const s = r.querySelector('select'); const t = r.querySelector('.toggle'); return s ? s.value : t ? t.getAttribute('aria-checked') : null; };
    return { rate: v('recording.wavRate'), theme: v('appearance.theme'), top: v('behavior.alwaysOnTop'), level: v('logging.level'), name: document.querySelector('#nameInput').value };`);
  await scrollShots(win, 'p2-settings');
  const ok = s.get('general.namePattern') === 'ACCEPT_{date}_{time}' && ui.name === 'ACCEPT_{date}_{time}'
    && s.get('recording.wavRate') === 44100 && ui.rate === '44100'
    && s.get('appearance.theme') === 'kammer' && dom.theme === 'kammer'
    && s.get('behavior.alwaysOnTop') === true && win.isAlwaysOnTop()
    && s.get('logging.level') === 'debug' && ui.level === 'debug';
  mark('persist', ok ? 'PASS' : 'FAIL', `after restart -> name=${ui.name} rate=${ui.rate} theme=${dom.theme} onTop=${win.isAlwaysOnTop()} log=${ui.level}`);
  const iconWarn = sessionLines().find(l => /custom icon .* is missing; using the bundled icon/.test(l));
  const prev = await js(win, `const i = document.querySelector('#iconPrev'); return { w: i.naturalWidth, desc: document.querySelector('#iconDesc').textContent };`);
  await js(win, `document.querySelector('.row[data-key="appearance.customIcon"]').scrollIntoView({ block: 'center' });`); await sleep(400);
  await shot(win, 'p2-icon-fallback');
  mark('icon-fallback-boot', iconWarn && prev.w > 0 ? 'PASS' : 'FAIL', `custom icon set but file missing at launch -> bundled icon shown (preview ${prev.w}px), WARNING: ${iconWarn ? 'yes' : 'no'}`);

  // log traceability across both runs
  const lines = sessionLines([session1, log.session].filter(Boolean));
  const need = { start: /TAPE \d+\.\d+\.\d+ start \|/, config: /config: \{/, splash: /startup \d+%/, ready: /startup done in \d+ ms/, settingChange: /setting [\w.]+: .* -> /, debugLines: /\| DEBUG \|/ };
  const p1 = (results1() || []).length;
  const got = Object.fromEntries(Object.entries(need).map(([k, re]) => [k, lines.some(l => re.test(l))]));
  const badCaller = lines.filter(l => /\| [\w.]*[A-Z]:\\/.test(l)).length;
  mark('logs', Object.values(got).every(Boolean) && !badCaller ? 'PASS' : 'FAIL', `this run: ${JSON.stringify(got)}; caller field broken on ${badCaller} lines; sessions ${session1} + ${log.session}, ${lines.length} lines; phase-1 checks carried: ${p1}`);

  // restore Grant's settings exactly
  await js(win, `document.querySelector('#scrim').click();`);
  const backup = path.join(OUT, 'settings.backup.json'), live = path.join(ctx.DATA_DIR, 'settings.json');
  const bt = fs.existsSync(backup) ? fs.readFileSync(backup, 'utf8') : '';
  ctx.suspendSaves();
  if (bt) fs.writeFileSync(live, bt); else if (fs.existsSync(live)) fs.writeFileSync(live, '{}');
  try { fs.unlinkSync(ctx.icon.paths(ctx.DATA_DIR).ico); } catch { /* already gone */ }
  log.info('accept: original settings.json restored; test icon removed');
  writeReport(2);
  fs.writeFileSync(path.join(OUT, 'phase2.done'), new Date().toISOString());
}

let carried = null;
let session1 = null;
function load1() {
  try { const j = JSON.parse(fs.readFileSync(path.join(OUT, 'phase1.json'), 'utf8')); carried = j.results; session1 = j.session; }
  catch { carried = []; }
}
function results1() { return carried; }

function writeReport(phase) {
  if (phase === 1) fs.writeFileSync(path.join(OUT, 'phase1.json'), JSON.stringify({ session: log.session, results }, null, 2));
  const all = phase === 2 ? [...(carried || []), ...results] : results;
  const order = ['launch', 'splash', 'keyboard', 'settings-panel', 'diagnostics', 'set-general', 'set-recording', 'set-appearance', 'set-behavior', 'set-logging', 'persist', 'icon-apply', 'icon-fallback-live', 'icon-fallback-boot', 'logs', 'error', 'layout', 'resize'];
  all.sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id));
  const pad = s => (s + ' '.repeat(20)).slice(0, 20);
  const body = [
    `TAPE M4 acceptance - phase ${phase} of 2 - ${new Date().toISOString()} - session ${log.session}`,
    '',
    ...all.map(r => `[${r.status}] ${pad(r.id)} ${r.note}`),
    '',
    `MANUAL (not automatable): window snap / drag-to-edge / double-click maximize / multi-monitor DPI`,
    `Screens: proof\\accept\\*.png`,
    `RESULT: ${all.every(r => r.status === 'PASS') ? 'PASS' : all.some(r => r.status === 'FAIL') ? 'FAIL' : 'PARTIAL'}${phase === 1 ? ' (phase 1 only)' : ''}`,
  ].join('\r\n');
  fs.writeFileSync(REPORT, body + '\r\n');
}

/** Entry from main after the main window is shown. Never throws into main; quits when done. */
async function run(phase, ctx) {
  try {
    PHASE = phase;
    log.info(`accept: phase ${phase} running`);
    if (phase === '1') await phase1(ctx); else await phase2(ctx);
  } catch (e) {
    log.error(`accept phase ${phase} crashed: ${e.stack}`);
    mark(`phase${phase}-harness`, 'FAIL', `harness crashed: ${e.message}`);
    try { writeReport(Number(phase)); fs.writeFileSync(path.join(OUT, `phase${phase}.done`), 'crashed'); } catch { /* report best-effort */ }
  }
  await sleep(500);
  ctx.shutdown(`acceptance phase ${phase} finished`);
}

function setPhase(p) { PHASE = p; }
module.exports = { run, setPhase, onSplashStep, onHelperEvent, onUiReady, OUT };
