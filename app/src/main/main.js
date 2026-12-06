'use strict';
/**
 * TAPE main process: splash -> helper -> browsers -> main window. Owns settings, logging,
 * the tape-capture.exe sidecar and every OS touchpoint (dialogs, shell, clipboard, icon).
 * The renderer never touches the filesystem or spawns anything; it asks over IPC.
 */
const { app, BrowserWindow, ipcMain, dialog, shell, clipboard, nativeImage, screen } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { spawn } = require('child_process');
const log = require('./logger');
const settings = require('./settings');
const Helper = require('./helper');
const icon = require('./icon');
const editor = require('./editor');
editor.registerScheme(); // tape-media:// must be registered before app 'ready'

// --accept=1|2: M4 acceptance harness (tools\m4-accept.cmd). Inert in normal launches.
const ACCEPT = (process.argv.find(a => a.startsWith('--accept=')) || '').split('=')[1] || null;
// --accept=ed: M5 slice-editor acceptance (tools\m5-run.cmd).
const accept = ACCEPT ? require(ACCEPT === 'ed' ? './accept-editor' : './accept') : null;
if (accept) accept.setPhase(ACCEPT);

const VERSION = require('../../package.json').version;
const DATA_DIR = path.join(process.env.LOCALAPPDATA || app.getPath('userData'), 'TAPE');
const LOG_DIR = path.join(DATA_DIR, 'logs');
const HELPER_EXE = app.isPackaged
  ? path.join(process.resourcesPath, 'tape-capture.exe')
  : path.join(__dirname, '..', '..', '..', 'build', 'tape-capture.exe');
const PRELOAD = path.join(__dirname, '..', 'preload', 'preload.js');
const RENDERER = path.join(__dirname, '..', 'renderer');

const THEME = {
  graphite: { bg: '#151518', symbol: '#A9A9B3' },
  paper: { bg: '#F4F3F0', symbol: '#55555C' },
  kammer: { bg: '#18120E', symbol: '#BBA98E' },
};
const BROWSER_EXE = { Chrome: 'chrome', Edge: 'msedge', Firefox: 'firefox', Brave: 'brave', Opera: 'opera', Vivaldi: 'vivaldi' };

let splashWin = null;
let mainWin = null;
let helper = null;
let firstBrowsers = [];
let quitting = false;
let busy = 'idle';           // helper state mirror: idle | starting | recording | stopping | encoding
const crashTimes = [];

// ---------------------------------------------------------------- startup

const QUIT_ARG = process.argv.includes('--quit'); // TAPE.vbs --quit: ask a running TAPE to shut down cleanly
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else if (QUIT_ARG) {
  app.exit(0); // nothing was running, so there is nothing to quit
} else {
  app.on('second-instance', (_e, argv) => {
    if (argv.includes('--quit')) { log.info('second launch passed --quit -> shutting down'); shutdown('quit requested by a second launch (--quit)'); return; }
    log.info('second launch -> focusing the existing window');
    const w = mainWin || splashWin;
    if (w) { if (w.isMinimized()) w.restore(); w.show(); w.focus(); }
  });
  app.setAppUserModelId('com.dawunderkammer.tape');
  app.whenReady().then(boot).catch(e => {
    log.critical(`boot crashed: ${e.stack}`);
    dialog.showErrorBox('TAPE couldn\'t start', `Something went wrong while starting. Details are in ${log.file}.`);
    app.exit(1);
  });
}

/** Startup sequence: settings, logging, splash, helper, browser list, main window. Failures stay on the splash with Try again. */
async function boot() {
  const t0 = Date.now();
  log.init(LOG_DIR);
  settings.load(DATA_DIR);
  log.setLevel(settings.get('logging.level'));
  log.info(`TAPE ${VERSION} start | electron ${process.versions.electron} | node ${process.versions.node} | chrome ${process.versions.chrome} | ${os.type()} ${os.release()} ${os.arch()} | cwd ${process.cwd()} | data ${DATA_DIR} | helper ${HELPER_EXE} | packaged ${app.isPackaged}`);
  log.info(`config: ${JSON.stringify(settings.all())}`);
  editor.init({
    settings, DATA_DIR, THEME,
    helper: () => helper,
    isBusy: () => busy !== 'idle',
    icon: () => icon.current(DATA_DIR, settings.get('appearance.customIcon')).img,
    logTail,
    openRecorderSettings: section => {
      if (!mainWin || mainWin.isDestroyed()) return;
      if (mainWin.isMinimized()) mainWin.restore();
      mainWin.show(); mainWin.focus();
      mainWin.webContents.send('open-settings', section);
    },
  });
  createSplash();
  log.info(`splash shown ${Date.now() - t0} ms after boot`);
  await runStartup();
}

/** Show the splash window (themed, frameless) as early as possible. */
function createSplash() {
  const theme = settings.get('appearance.theme');
  splashWin = new BrowserWindow({
    width: 360, height: 240, frame: false, resizable: false, show: false, center: true,
    backgroundColor: THEME[theme].bg, skipTaskbar: false, title: 'TAPE',
    icon: icon.current(DATA_DIR, settings.get('appearance.customIcon')).img,
    webPreferences: { preload: PRELOAD, contextIsolation: true, sandbox: true },
  });
  splashWin.loadFile(path.join(RENDERER, 'splash.html'), {
    query: { theme, accent: settings.get('appearance.accent'), scale: String(settings.get('appearance.textScale')) },
  });
  splashWin.once('ready-to-show', () => splashWin && splashWin.show());
  splashWin.on('closed', () => { splashWin = null; if (!mainWin && !quitting) shutdown('splash closed'); });
}

/** Advance the splash bar to pct with a human status line; logged. */
function splashStep(pct, text) {
  log.info(`startup ${pct}%: ${text}`);
  if (splashWin) splashWin.webContents.send('splash', { pct, text });
  if (accept && splashWin) accept.onSplashStep(splashWin, pct);
}

/** Real startup steps. Any failure lands on the splash's error panel. */
async function runStartup() {
  const started = Date.now();
  try {
    splashStep(8, 'Starting the audio helper…');
    await ensureHelper();
    splashStep(34, 'Looking for browsers…');
    firstBrowsers = await askOnce({ cmd: 'list_browsers' }, 'browsers', 6000).then(e => e.items).catch(() => []);
    log.info(`startup browsers: ${JSON.stringify(firstBrowsers)}`);
    splashStep(70, 'Applying your settings…');
    await createMain();
    splashStep(100, 'Ready');
    // Let the reveal animation finish (~1 s) — showmanship, not fake progress.
    const wait = Math.max(0, 1150 - (Date.now() - started));
    await new Promise(r => setTimeout(r, wait));
    if (splashWin) splashWin.webContents.send('splash', { fade: true });
    await new Promise(r => setTimeout(r, 420));
    mainWin.show();
    mainWin.focus();
    if (splashWin) splashWin.destroy();
    log.info(`startup done in ${Date.now() - started} ms`);
    ensureShortcuts();
    if (accept) {
      ipcMain.on('ui-ready', () => accept.onUiReady());
      accept.run(ACCEPT, { mainWin: () => mainWin, helper: () => helper, settings, icon, DATA_DIR, finishIcon, shutdown, suspendSaves: () => settings.freeze() }).catch(e => { log.error(`acceptance crashed: ${e.stack}`); shutdown('acceptance crashed'); });
    }
  } catch (e) {
    log.error(`startup failed: ${e.message} | ${e.detail || ''} ${e.stack || ''}`);
    if (splashWin) splashWin.webContents.send('splash', { error: { human: e.message, detail: e.detail || '' } });
  }
}

/** Start tape-capture.exe if it is not running and wait for its first event. */
async function ensureHelper() {
  if (helper && helper.running) return;
  helper = new Helper(HELPER_EXE);
  helper.on('event', onHelperEvent);
  helper.on('exit', onHelperExit);
  await helper.start(settings.get('logging.level'));
}

/** Send a command and wait for the first event of a type. */
function askOnce(cmd, eventName, timeoutMs) {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => { helper.off('event', on); reject(new Error(`timeout waiting for ${eventName}`)); }, timeoutMs);
    const on = e => { if (e.event === eventName) { clearTimeout(t); helper.off('event', on); resolve(e); } };
    helper.on('event', on);
    helper.send(cmd);
  });
}

/** Route a helper event: editor jobs to the editor, everything else to the recorder window. */
function onHelperEvent(evt) {
  if (accept) accept.onHelperEvent(evt);
  if (editor.onHelperEvent(evt)) return; // encode/decode jobs the slice editor started
  if (evt.event === 'state') busy = evt.state;
  if (evt.event === 'saved') {
    settings.set('recording.lastFile', { path: evt.path, seconds: evt.seconds, bytes: evt.bytes, format: evt.format });
    if (settings.get('general.revealAfterSave')) { log.info(`reveal after save: ${evt.path}`); shell.showItemInFolder(evt.path); }
  }
  if (mainWin && !mainWin.isDestroyed()) mainWin.webContents.send('helper-event', evt);
}

/** Helper exited: reset state; unexpected exits restart it (max 3 per minute) and tell the UI. */
function onHelperExit({ code, expected }) {
  busy = 'idle';
  editor.onHelperGone();
  if (expected || quitting) return;
  const now = Date.now();
  crashTimes.push(now);
  while (crashTimes.length && now - crashTimes[0] > 60000) crashTimes.shift();
  const human = 'TAPE\'s audio helper stopped unexpectedly. If you were recording, the captured audio is in TAPE\'s temp folder.';
  if (mainWin) mainWin.webContents.send('helper-event', { event: 'error', code: 'helper_crash', human, detail: `exit code ${code}` });
  if (crashTimes.length > 3) {
    log.critical('helper crashed 4 times in a minute; not restarting');
    if (mainWin) mainWin.webContents.send('helper-event', { event: 'helper_dead', human: 'TAPE\'s audio helper keeps crashing. Restart TAPE; if it happens again, Copy diagnostics from Settings.' });
    return;
  }
  log.warn(`restarting helper (crash ${crashTimes.length} in the last minute)`);
  setTimeout(() => ensureHelper().then(() => {
    if (mainWin) mainWin.webContents.send('helper-event', { event: 'helper_restarted' });
  }).catch(e => log.error(`helper restart failed: ${e.message} ${e.detail || ''}`)), 500);
}

// ---------------------------------------------------------------- main window

/** Saved main window bounds if still on a connected screen, else the default size centered. */
function restoreBounds() {
  const b = settings.get('window.bounds');
  const def = { width: 520, height: 368 };
  if (!b) return def;
  const area = screen.getDisplayMatching(b).workArea;
  const visible = b.x < area.x + area.width - 60 && b.x + b.width > area.x + 60 && b.y >= area.y - 8 && b.y < area.y + area.height - 40;
  if (!visible) { log.info(`saved window bounds ${JSON.stringify(b)} are off-screen; centering`); return def; }
  return { x: b.x, y: b.y, width: Math.max(440, b.width), height: Math.max(320, b.height) };
}

/**
 * TAPE.lnk in MY AI APPS and in the TAPE folder -> wscript tools\TAPE.vbs (no console window), with the current
 * icon (custom .ico if set and present, else the bundled one). Rewritten on every launch and on icon change, so
 * it self-heals if moved or deleted. Failure is logged and never blocks startup.
 */
function ensureShortcuts() {
  if (process.platform !== 'win32' || app.isPackaged) return;
  const root = path.join(__dirname, '..', '..', '..');
  const vbs = path.join(root, 'tools', 'TAPE.vbs');
  // Same rule as icon.current() (which checks custom.png): a half-deleted custom icon falls back to the bundled one.
  const custom = icon.current(DATA_DIR, settings.get('appearance.customIcon')).custom && fs.existsSync(icon.paths(DATA_DIR).ico);
  const ico = custom ? icon.paths(DATA_DIR).ico : path.join(root, 'app', 'assets', 'icon.ico');
  const opts = {
    target: path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'wscript.exe'),
    args: `"${vbs}"`, cwd: root, icon: ico, iconIndex: 0,
    description: 'TAPE: record what your browser plays', appUserModelId: 'com.dawunderkammer.tape',
  };
  for (const dir of [path.dirname(root), root]) {
    const lnk = path.join(dir, 'TAPE.lnk');
    const t0 = Date.now();
    try {
      const ok = shell.writeShortcutLink(lnk, fs.existsSync(lnk) ? 'replace' : 'create', opts);
      log.info(`shortcut ${ok ? 'written' : 'NOT written'}: ${lnk} -> ${opts.target} ${opts.args} icon=${custom ? 'custom' : 'bundled'} (${Date.now() - t0} ms)`);
    } catch (e) { log.warn(`shortcut ${lnk} failed: ${e.message}`); }
  }
}

/** Create the recorder window (hidden titlebar + overlay); resolves when the renderer reports ready. */
function createMain() {
  return new Promise(resolve => {
    const theme = settings.get('appearance.theme');
    mainWin = new BrowserWindow({
      ...restoreBounds(),
      minWidth: 440, minHeight: 320, show: false, title: 'TAPE',
      backgroundColor: THEME[theme].bg,
      titleBarStyle: 'hidden',
      titleBarOverlay: { color: THEME[theme].bg, symbolColor: THEME[theme].symbol, height: 32 },
      icon: icon.current(DATA_DIR, settings.get('appearance.customIcon')).img,
      alwaysOnTop: settings.get('behavior.alwaysOnTop'),
      webPreferences: { preload: PRELOAD, contextIsolation: true, sandbox: true, spellcheck: false },
    });
    mainWin.removeMenu();
    mainWin.loadFile(path.join(RENDERER, 'index.html'));
    ipcMain.once('ui-ready', () => { log.info('renderer ready'); resolve(); });
    let saveTimer = null;
    const remember = () => {
      clearTimeout(saveTimer);
      saveTimer = setTimeout(() => {
        if (!mainWin || mainWin.isDestroyed() || mainWin.isMinimized() || mainWin.isMaximized()) return;
        settings.set('window.bounds', mainWin.getBounds());
      }, 400);
    };
    mainWin.on('resize', remember);
    mainWin.on('move', remember);
    mainWin.on('close', onCloseRequest);
    mainWin.on('closed', () => { mainWin = null; });
    mainWin.webContents.on('render-process-gone', (_e, d) => log.critical(`renderer gone: ${JSON.stringify(d)}`));
    mainWin.webContents.on('console-message', (_e, level, message, line, src) => {
      if (level >= 2) log.warn(`renderer console: ${message} (${path.basename(src || '')}:${line})`, 'renderer.console:0');
    });
  });
}

/** Main close handler: asks before closing while recording or while the editor has unexported work. */
async function onCloseRequest(e) {
  if (quitting) return;
  e.preventDefault();
  if (busy === 'recording' && settings.get('behavior.confirmClose')) {
    const r = await dialog.showMessageBox(mainWin, {
      type: 'question', buttons: ['Stop and save', 'Keep recording'], defaultId: 0, cancelId: 1,
      title: 'TAPE is recording', message: 'TAPE is still recording.',
      detail: 'Closing stops the recording and saves what was captured.', noLink: true,
    });
    log.info(`close while recording -> ${r.response === 0 ? 'stop and save' : 'keep recording'}`);
    if (r.response === 1) return;
  }
  if (!(await editor.confirmAppClose())) return;
  await shutdown(busy === 'encoding' ? 'close during MP3 encode (helper finishes first)' : 'window closed');
}

/** Clean exit: stop the helper, release editor temp files, flush settings, quit. Idempotent. */
async function shutdown(reason) {
  if (quitting) return;
  quitting = true;
  log.info(`shutdown: ${reason}; helper state=${busy}`);
  if (mainWin && !mainWin.isDestroyed()) mainWin.hide();
  editor.cleanup();
  if (helper) await helper.quit(120000);
  log.info('shutdown complete');
  app.exit(0);
}

app.on('window-all-closed', () => { if (!quitting) shutdown('all windows closed'); });

// ---------------------------------------------------------------- IPC

ipcMain.handle('init', () => {
  const last = settings.get('recording.lastFile');
  const cur = icon.current(DATA_DIR, settings.get('appearance.customIcon'));
  return {
    version: VERSION,
    helper: helper && helper.ready,
    settings: settings.all(),
    defaults: settings.defaults(),
    nameRe: settings.NAME_RE_SOURCE,
    browsers: firstBrowsers,
    lastFile: last && fs.existsSync(last.path) ? last : null,
    logsDir: LOG_DIR,
    iconUrl: cur.img.resize({ width: 64, height: 64 }).toDataURL(),
    iconCustom: cur.custom,
  };
});

ipcMain.on('ui-log', (_e, level, where, msg) => {
  const fn = log[level] || log.info;
  fn(String(msg).slice(0, 2000), `renderer.${where}`);
});

ipcMain.on('helper', (_e, cmd) => {
  if (cmd && cmd.cmd === 'start' && editor.jobActive()) {
    // One helper: an MP3 slice export/import is running. Say so instead of the helper's generic "busy".
    log.info('record pressed while the editor has a helper job -> refused');
    if (mainWin) mainWin.webContents.send('helper-event', { event: 'error', code: 'busy', human: 'TAPE is converting MP3 slices in the editor. Record again when that finishes.', detail: 'editor helper job active' });
    return;
  }
  if (helper) helper.send(cmd);
});

ipcMain.handle('editor:open', (_e, file) => { editor.open(file || null); });

ipcMain.handle('splash:retry', async () => {
  log.info('splash: user pressed Try again');
  if (helper && helper.running) await helper.quit(5000);
  helper = null;
  runStartup();
});

ipcMain.handle('settings:set', (_e, key, value) => {
  const r = settings.set(key, value);
  if (r.ok) { applySideEffects(key, value); editor.applySettings(); }
  return { ...r, settings: settings.all() };
});

ipcMain.handle('settings:reset', (_e, section) => {
  const before = settings.all();
  settings.reset(section);
  const after = settings.all();
  for (const k of Object.keys(after)) if (JSON.stringify(before[k]) !== JSON.stringify(after[k])) applySideEffects(k, after[k]);
  editor.applySettings();
  return settings.all();
});

ipcMain.handle('settings:export', async () => {
  const r = await dialog.showSaveDialog(mainWin, { title: 'Export TAPE settings', defaultPath: path.join(app.getPath('documents'), 'TAPE-settings.json'), filters: [{ name: 'TAPE settings', extensions: ['json'] }] });
  if (r.canceled) return { ok: false, canceled: true };
  try { settings.exportTo(r.filePath); return { ok: true, path: r.filePath }; }
  catch (e) { log.error(`export failed: ${e.stack}`); return { ok: false, error: 'Couldn\'t write the settings file there.' }; }
});

ipcMain.handle('settings:import', async () => {
  const r = await dialog.showOpenDialog(mainWin, { title: 'Import TAPE settings', properties: ['openFile'], filters: [{ name: 'TAPE settings', extensions: ['json'] }] });
  if (r.canceled) return { ok: false, canceled: true };
  const before = settings.all();
  try { settings.importFrom(r.filePaths[0]); }
  catch (e) { log.warn(`import failed ${r.filePaths[0]}: ${e.message}`); return { ok: false, error: 'That file isn\'t a TAPE settings file.' }; }
  const after = settings.all();
  for (const k of Object.keys(after)) if (JSON.stringify(before[k]) !== JSON.stringify(after[k])) applySideEffects(k, after[k]);
  editor.applySettings();
  return { ok: true, settings: after };
});

/** Apply a changed setting to live windows (theme, top-most, log level, icon, shortcuts). */
function applySideEffects(key, value) {
  if (!mainWin || mainWin.isDestroyed()) return;
  switch (key) {
    case 'behavior.alwaysOnTop': mainWin.setAlwaysOnTop(!!value); break;
    case 'appearance.theme':
      mainWin.setTitleBarOverlay({ color: THEME[value].bg, symbolColor: THEME[value].symbol, height: 32 });
      mainWin.setBackgroundColor(THEME[value].bg);
      break;
    case 'logging.level':
      log.setLevel(value);
      if (helper) helper.send({ cmd: 'set_log', level: value });
      log.warn(`log level now ${value}`); // WARNING so the switch is visible even at "error"
      break;
    case 'appearance.customIcon': {
      const cur = icon.current(DATA_DIR, value);
      mainWin.setIcon(cur.img);
      ensureShortcuts(); // shortcut icon follows the app icon
      break;
    }
    default: break;
  }
}

ipcMain.handle('dialog:folder', async (_e, current) => {
  const r = await dialog.showOpenDialog(mainWin, { title: 'Save recordings to', defaultPath: current, properties: ['openDirectory', 'createDirectory'] });
  if (r.canceled) return null;
  log.info(`folder picked: ${r.filePaths[0]}`);
  return r.filePaths[0];
});

ipcMain.handle('shell:openFolder', async (_e, dir) => {
  try { fs.mkdirSync(dir, { recursive: true }); } catch (e) { log.warn(`openFolder mkdir ${dir}: ${e.message}`); }
  const err = await shell.openPath(dir);
  if (err) log.warn(`openPath ${dir}: ${err}`); else log.info(`opened folder ${dir}`);
  return !err;
});

ipcMain.handle('shell:reveal', (_e, file) => {
  if (!fs.existsSync(file)) { log.warn(`reveal: ${file} no longer exists`); return false; }
  shell.showItemInFolder(file);
  log.info(`revealed ${file}`);
  return true;
});

ipcMain.handle('shell:openLogs', async () => { await shell.openPath(LOG_DIR); log.info(`opened logs ${LOG_DIR}`); });
ipcMain.handle('shell:openPresets', () => editor.openPresetsFolder());

ipcMain.handle('openBrowser', (_e, name) => {
  const exe = BROWSER_EXE[name] || 'chrome';
  log.info(`open browser ${name} (${exe})`);
  try {
    const p = spawn('cmd.exe', ['/d', '/c', 'start', '""', exe], { windowsHide: true, detached: true, stdio: 'ignore' });
    p.on('error', e => log.warn(`open browser failed: ${e.message}`));
    p.unref();
    return true;
  } catch (e) { log.warn(`open browser threw: ${e.message}`); return false; }
});

/** Path of the helper log (capture.log) beside app.log. */
function captureLog() { return path.join(LOG_DIR, 'capture.log'); }

/** Last lines of app.log + capture.log interleaved by timestamp (for "Show details"). */
ipcMain.handle('logTail', (_e, n) => logTail(n));
function logTail(n = 14) {
  // Meter "level" events arrive ~30/s at debug level and would bury the error's cause; drop them from the excerpt.
  const noise = l => l.includes('"event":"level"');
  const a = log.tail(log.file, n * 40).split('\n').filter(l => l && !noise(l));
  const c = log.tail(captureLog(), n * 40).split('\n').filter(l => l && !noise(l));
  return [...a, ...c].sort().slice(-n).join('\n');
}

ipcMain.handle('diagnostics', () => {
  const head = [
    `TAPE ${VERSION} diagnostics — ${new Date().toISOString()}`,
    `session ${log.session} | electron ${process.versions.electron} | node ${process.versions.node} | ${os.type()} ${os.release()} ${os.arch()}`,
    `helper ${helper && helper.ready ? JSON.stringify(helper.ready) : 'not running'} | exe ${HELPER_EXE}`,
    `state ${busy} | data ${DATA_DIR}`,
    `settings ${JSON.stringify(settings.all())}`,
    '', '---- app.log (last 200) ----', log.tail(log.file, 200),
    '', '---- capture.log (last 200) ----', log.tail(captureLog(), 200),
  ].join('\n');
  clipboard.writeText(head);
  log.info(`diagnostics copied (${head.length} chars)`);
  return true;
});

ipcMain.handle('icon:choose', async () => {
  const r = await dialog.showOpenDialog(mainWin, { title: 'Choose an app icon', properties: ['openFile'], filters: [{ name: 'Images', extensions: ['ico', 'png', 'svg'] }] });
  if (r.canceled) return { ok: false, canceled: true };
  const file = r.filePaths[0];
  if (/\.svg$/i.test(file)) {
    // SVG: the renderer rasterizes it (nativeImage can't read SVG) and calls icon:setPng.
    try { return { ok: true, svg: 'data:image/svg+xml;base64,' + fs.readFileSync(file).toString('base64'), source: file }; }
    catch (e) { log.warn(`icon svg read ${file}: ${e.message}`); return { ok: false, error: 'TAPE couldn\'t read that file.' }; }
  }
  return finishIcon(nativeImage.createFromPath(file), file);
});

ipcMain.handle('icon:setPng', (_e, dataUrl, source) => finishIcon(nativeImage.createFromDataURL(dataUrl), source));

/** Store a picked custom icon by copy, apply it to windows and shortcuts, report the result to the UI. */
function finishIcon(img, source) {
  const r = icon.storeCustom(DATA_DIR, img, source);
  if (!r.ok) return r;
  settings.set('appearance.customIcon', true);
  applySideEffects('appearance.customIcon', true);
  const cur = icon.current(DATA_DIR, true);
  return { ok: true, iconUrl: cur.img.resize({ width: 64, height: 64 }).toDataURL(), custom: cur.custom };
}

ipcMain.handle('icon:reset', () => {
  settings.set('appearance.customIcon', false);
  applySideEffects('appearance.customIcon', false);
  const cur = icon.current(DATA_DIR, false);
  return { iconUrl: cur.img.resize({ width: 64, height: 64 }).toDataURL(), custom: false };
});

process.on('uncaughtException', e => log.critical(`uncaught: ${e.stack}`));
process.on('unhandledRejection', e => log.error(`unhandled rejection: ${e && e.stack ? e.stack : e}`));
