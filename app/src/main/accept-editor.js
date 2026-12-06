'use strict';
/**
 * Editor acceptance harness (M5 slice editor + M9 effects bar). Runs ONLY when TAPE is launched with --accept=ed
 * (tools\m5-run.cmd, through TAPE.vbs — Grant's launcher). Drives the real editor window (real IPC, real helper,
 * real files), screenshots it with capturePage, checks results on disk and in app.log, then restores Grant's
 * settings.json and presets.json and quits. Works on a COPY of a recording in proof\accept-ed\work so nothing
 * lands in Desktop\sounds. Report: proof\m5-accept.txt (A1 checks, the "fx ·" effects phase, then the "a4 ·" robot +
 * modulator phase, DESIGN §A4 / M13).
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const log = require('./logger');
const editor = require('./editor');
const slicer = require('./audio/slicer');
const wav = require('./audio/wav');
const names = require('../shared/slicenames');

const ROOT = path.join(__dirname, '..', '..', '..');
const OUT = path.join(ROOT, 'proof', 'accept-ed');
const WORK = path.join(OUT, 'work');
const REPORT = path.join(ROOT, 'proof', 'm5-accept.txt');
const ERR_FOLDER = 'C:\\Windows\\System32\\TAPE-accept-test';
const sleep = ms => new Promise(r => setTimeout(r, ms));
const results = [];

function mark(id, status, note) { results.push({ id, status, note }); log.info(`accept-ed ${id}: ${status} - ${note}`); }
const pass = (id, ok, note) => mark(id, ok ? 'PASS' : 'FAIL', note);

async function shot(win, name) {
  try {
    const img = await win.webContents.capturePage();
    fs.writeFileSync(path.join(OUT, `${name}.png`), img.toPNG());
    log.info(`accept-ed shot ${name}.png ${img.getSize().width}x${img.getSize().height}`);
  } catch (e) { log.warn(`accept-ed shot ${name}: ${e.message}`); }
}
const js = (win, code) => win.webContents.executeJavaScript(`(async () => { ${code} })()`, true);
async function until(fn, ms, step = 100) { const t = Date.now(); while (Date.now() - t < ms) { try { const v = await fn(); if (v) return v; } catch { /* page busy */ } await sleep(step); } return null; }
function key(win, keyCode, modifiers = []) {
  win.webContents.sendInputEvent({ type: 'keyDown', keyCode, modifiers });
  if (!modifiers.length && keyCode.length === 1) win.webContents.sendInputEvent({ type: 'char', keyCode, modifiers });
  win.webContents.sendInputEvent({ type: 'keyUp', keyCode, modifiers });
}

/** Same rule as tools/m5-proof.js: the M3 proof recording if present, else the longest TAPE WAV in the save folder. */
function pickSource(folder) {
  const m3 = path.join(folder, 'TAPE_2026-11-18_1138.wav');
  if (fs.existsSync(m3)) return m3;
  const c = fs.readdirSync(folder).filter(n => /^TAPE_.*\.wav$/i.test(n) && !/_SLICE_/i.test(n)).map(n => path.join(folder, n));
  c.sort((a, b) => fs.statSync(b).size - fs.statSync(a).size);
  const audible = f => { try { const i = wav.readInfo(f); return wav.computePeaks(f, i).blocks.some(v => v > 0.03); } catch { return false; } };
  return c.find(audible) || c[0]; // longest one that isn't silence
}

async function layoutCheck(win, where) {
  const r = await js(win, `
    const W = innerWidth, bad = [];
    for (const el of document.querySelectorAll('.win *')) {
      const cs = getComputedStyle(el); if (cs.visibility === 'hidden' || cs.display === 'none' || el.closest('.overlay:not(.on),.sheet:not(.on),.popover:not(.on),.toast:not(.on)')) continue;
      const b = el.getBoundingClientRect(); if (!b.width || !b.height) continue;
      if (b.right > W + 1 && !el.closest('.list,.files,#regions,.ov-view')) bad.push((el.id || el.className || el.tagName) + ' right=' + Math.round(b.right));
    }
    return { W, bad: bad.slice(0, 6), top: document.querySelector('.titlebar').getBoundingClientRect().top };`);
  pass(`layout ${where}`, !r.bad.length && r.top === 0, `width ${r.W}, titlebar top ${r.top}, past right edge: ${r.bad.join(', ') || 'none'}`);
}

async function run(_phase, ctx) {
  const t0 = Date.now();
  fs.rmSync(OUT, { recursive: true, force: true });
  fs.mkdirSync(WORK, { recursive: true });
  const settingsFile = path.join(ctx.DATA_DIR, 'settings.json');
  const backup = path.join(OUT, 'settings.backup.json');
  fs.copyFileSync(settingsFile, backup);
  const presetsFile = path.join(ctx.DATA_DIR, 'presets', 'presets.json'), presetsBackup = path.join(OUT, 'presets.backup.json');
  const hadPresets = fs.existsSync(presetsFile);
  if (hadPresets) fs.copyFileSync(presetsFile, presetsBackup);
  try {
    await body(ctx);
  } catch (e) {
    log.error(`accept-ed crashed: ${e.stack}`);
    mark('harness', 'FAIL', `harness crashed: ${e.message}`);
  }
  // restore Grant's settings exactly
  ctx.suspendSaves();
  fs.copyFileSync(backup, settingsFile);
  mark('settings restored', fs.readFileSync(settingsFile).equals(fs.readFileSync(backup)) ? 'PASS' : 'FAIL', `settings.json restored from ${path.basename(backup)}`);
  try {
    if (hadPresets) fs.copyFileSync(presetsBackup, presetsFile); else fs.rmSync(presetsFile, { force: true });
    pass('presets restored', hadPresets ? fs.readFileSync(presetsFile).equals(fs.readFileSync(presetsBackup)) : !fs.existsSync(presetsFile), hadPresets ? 'presets.json restored from backup' : 'no presets.json before the run; the test one is removed');
  } catch (e) { mark('presets restored', 'FAIL', e.message); }
  const all = results;
  const txt = [
    `TAPE editor acceptance (M5 slices + M9 effects) - ${new Date().toISOString()} - session ${log.session} - ${Math.round((Date.now() - t0) / 1000)} s`,
    ...all.map(r => `${String(r.status).padEnd(4)}  ${r.id}: ${r.note}`),
    `RESULT: ${all.every(r => r.status === 'PASS') ? 'PASS' : all.some(r => r.status === 'FAIL') ? 'FAIL' : 'PARTIAL'} (${all.filter(r => r.status === 'PASS').length}/${all.length} pass)`,
    `screenshots: proof\\accept-ed\\*.png`,
  ].join('\r\n');
  fs.writeFileSync(REPORT, txt + '\r\n');
  fs.writeFileSync(path.join(OUT, 'done'), new Date().toISOString());
  ctx.shutdown('editor acceptance finished');
}

async function body(ctx) {
  const mainWin = ctx.mainWin();
  const S = ctx.settings;
  // the export checks expect WAV first; Grant's own editor.lastFormat may be mp3 (run() restores his settings after)
  S.set('editor.lastFormat', 'wav');
  // ---- entry point: the recorder's titlebar Edit button
  await js(mainWin, `document.querySelector('#btnEdit').click()`);
  const win = await until(() => editor.window(), 8000);
  pass('open from Edit', !!win, win ? 'titlebar Edit opened the editor window' : 'no editor window after 8 s');
  if (!win) return;
  const ready = await until(() => js(win, 'return window.__tapeEditorReady === true'), 10000);
  await sleep(600);
  const lib = await js(win, `return { on: document.querySelector('#ovLib').classList.contains('on'), rows: document.querySelectorAll('#libFiles .fr').length, foot: document.querySelector('#libFoot').textContent }`);
  pass('library', !!ready && lib.on && lib.rows > 0, `library shown=${lib.on}, ${lib.rows} rows, foot "${lib.foot}"`);
  await shot(win, 'ed-01-library');
  const b0 = win.getBounds();
  pass('window size', b0.width >= 820 && b0.height >= 480, `editor ${b0.width}x${b0.height} (min 820x480)`);

  // ---- open a copy of a real recording
  const srcReal = pickSource(S.get('general.folder'));
  const md5Real = crypto.createHash('md5').update(fs.readFileSync(srcReal)).digest('hex');
  const src = path.join(WORK, path.basename(srcReal));
  fs.copyFileSync(srcReal, src);
  const info = wav.readInfo(src);
  await js(win, `window.__ed.openPath(${JSON.stringify(src)})`);
  const opened = await until(() => js(win, 'return window.__ed.S.file && window.__ed.S.file.name'), 15000);
  await sleep(500);
  const st = await js(win, `return { status: document.querySelector('#status').textContent.replace(/\\s+/g,' '), title: document.querySelector('#tbFile').textContent, dur: window.__ed.S.file.dur }`);
  pass('open WAV', opened === path.basename(src) && Math.abs(st.dur - info.seconds) < 1e-6, `"${st.title}" ${st.dur.toFixed(3)} s; status bar: ${st.status.slice(0, 80)}`);
  await shot(win, 'ed-02-opened');

  // ---- playback: through the effects engine (M9; the dry path = A1's behaviour), PCM from tape-media://
  await until(() => js(win, 'return !!(window.__ed.FX && window.__ed.FX.state.eng)'), 8000);
  await js(win, `document.querySelector('#btnPlay').click()`);
  await sleep(1500);
  const pl = await js(win, `const S = window.__ed.S, F = window.__ed.FX && window.__ed.FX.state; return { ph: S.ph, play: S.play, viaFx: S.viaFx, under: F && F.pos ? F.pos.underruns : null, pk: F ? F.meter.pk : 0 }`);
  await js(win, `if (window.__ed.S.play) document.querySelector('#btnPlay').click()`);
  pass('playback', pl.play && pl.viaFx && pl.ph > 0.8 && pl.under === 0, `after 1.5 s: through the effects engine=${pl.viaFx}, playhead ${pl.ph.toFixed(3)} s, underruns ${pl.under}, meter peak ${pl.pk.toFixed(3)}`);

  // ---- Suggest with the real keyboard (S), then Use these
  win.focus(); await js(win, 'document.activeElement && document.activeElement.blur()');
  key(win, 's');
  const ghost = await until(() => js(win, 'return window.__ed.S.ghost'), 3000);
  await sleep(400);
  await shot(win, 'ed-03-suggest');
  await js(win, `document.querySelector('#sugApply').click()`);
  const regs = await js(win, 'return window.__ed.sorted().map(r => [r.s, r.e])');
  pass('suggest', !!ghost && ghost.length > 0 && regs.length === ghost.length, `S key -> card with ${ghost ? ghost.length : 0} ghosts at ${S.get('editor.suggestThreshold')} dBFS / ${S.get('editor.suggestGap')} s; Use these -> ${JSON.stringify(regs)}`);
  if (!regs.length) return;

  // ---- rename slice 1 through the Name field
  await js(win, `const r = window.__ed.sorted()[0]; window.__ed.select(r.id); await new Promise(x => setTimeout(x, 50));
    const i = document.querySelector('#f-label'); i.focus(); i.value = 'intro'; i.dispatchEvent(new Event('input')); i.dispatchEvent(new Event('change')); i.blur();`);
  await sleep(200);
  const nm = await js(win, `return [...document.querySelectorAll('.sl .nm')].map(e => e.textContent)`);
  const base = names.baseOf(src);
  pass('rename', nm[0] === `${base}_SLICE_01_intro.wav`, `list shows ${JSON.stringify(nm)}`);
  await shot(win, 'ed-04-slices');

  // ---- click a slice in the list -> it previews; click again -> it stops (Grant 2026-11-18)
  await js(win, `window.__ed.S.sel = null; window.__ed.renderAll(); document.querySelector('.sl[data-id="' + window.__ed.sorted()[1].id + '"] .tm').click()`);
  await sleep(900);
  const pv = await js(win, `const r = window.__ed.sorted()[1], S = window.__ed.S; return { play: S.play, ph: S.ph, s: r.s, e: r.e, end: S.playEnd, sel: S.sel === r.id }`);
  await js(win, `document.querySelector('.sl[data-id="' + window.__ed.sorted()[1].id + '"] .tm').click()`);
  await sleep(200);
  const pv2 = await js(win, `const S = window.__ed.S, r = window.__ed.sorted()[1]; return { play: S.play, ph: S.ph, s: r.s }`);
  pass('click to preview', pv.play && pv.sel && pv.end === pv.e && pv.ph > pv.s && pv.ph < pv.e && !pv2.play && Math.abs(pv2.ph - pv2.s) < 1e-6,
    `click slice 2 -> playing ${pv.play}, playhead ${pv.ph.toFixed(3)} inside ${pv.s}-${pv.e}; click again -> playing ${pv2.play}, parked at ${pv2.ph}`);

  // ---- export WAV with Ctrl+E
  await js(win, 'document.activeElement && document.activeElement.blur()');
  key(win, 'E', ['control']);
  const doneW = await until(() => js(win, `const e = window.__ed.S.exportState; return e && e.phase !== 'run' && e.phase`), 30000);
  await sleep(300);
  await shot(win, 'ed-05-exported-wav');
  const want = regs.map((r, i) => path.join(WORK, names.sliceName(base, i + 1, regs.length, i === 0 ? 'intro' : '', 'wav')));
  const okW = want.every((p, i) => {
    if (!fs.existsSync(p)) return false;
    const oi = wav.readInfo(p); return oi.frames === Math.round(regs[i][1] * info.rate) - Math.round(regs[i][0] * info.rate);
  });
  pass('export WAV', doneW === 'done' && okW, `phase ${doneW}; ${want.map(p => path.basename(p) + (fs.existsSync(p) ? '' : ' MISSING')).join(', ')}; frame counts ${okW ? 'match' : 'WRONG'}`);
  const msg = await js(win, `return document.querySelector('#export').textContent.replace(/\\s+/g, ' ').trim()`);
  pass('export done panel', /next to the original/.test(msg) && /untouched/.test(msg), msg.slice(0, 120));

  // ---- export MP3 (helper encode)
  await js(win, `document.querySelector('#exBack').click(); await new Promise(x => setTimeout(x, 100)); document.querySelector('#fmtSeg [data-f="mp3"]').click()`);
  await sleep(200);
  await js(win, `document.querySelector('#exGo').click()`);
  const doneM = await until(() => js(win, `const e = window.__ed.S.exportState; return e && e.phase !== 'run' && e.phase`), 90000, 250);
  await shot(win, 'ed-06-exported-mp3');
  const wantM = want.map(p => p.replace(/\.wav$/, '.mp3'));
  pass('export MP3', doneM === 'done' && wantM.every(p => fs.existsSync(p) && fs.statSync(p).size > 1000), `phase ${doneM}; ${wantM.map(p => `${path.basename(p)} ${fs.existsSync(p) ? fs.statSync(p).size + ' B' : 'MISSING'}`).join(', ')}`);
  pass('lastFormat remembered', S.get('editor.lastFormat') === 'mp3', `editor.lastFormat = ${S.get('editor.lastFormat')}`);

  // ---- real error 1: unwritable folder
  await js(win, `document.querySelector('#exBack').click(); await new Promise(x => setTimeout(x, 100)); window.__ed.runExport(null, ${JSON.stringify(ERR_FOLDER)})`);
  const ph = await until(() => js(win, `const e = window.__ed.S.exportState; return e && e.phase !== 'run' && e.phase`), 10000);
  await sleep(300);
  const card = await js(win, `return document.querySelector('#export').textContent.replace(/\\s+/g, ' ').trim()`);
  await shot(win, 'ed-07-folder-error');
  pass('folder error', ph === 'folder' && /Can't save to/.test(card) && !/Exception|EACCES|EPERM|System32/.test(card.replace(/Show details.*/, '')), `phase ${ph}; card: ${card.slice(0, 110)}`);
  await js(win, `document.querySelector('#efDetails').click()`);
  await sleep(200);
  await shot(win, 'ed-08-folder-error-details');
  await js(win, `window.__ed.S.exportState = null; window.__ed.renderAll()`);

  // ---- real error 2: a file that isn't audio
  const bogus = path.join(WORK, 'not-really-audio.mp3');
  fs.writeFileSync(bogus, crypto.randomBytes(4096));
  await js(win, `window.__ed.openPath(${JSON.stringify(bogus)})`);
  const errOn = await until(() => js(win, `return document.querySelector('#ovOpenErr').classList.contains('on')`), 20000);
  await sleep(300);
  const errTxt = await js(win, `return document.querySelector('#errBody').textContent`);
  await shot(win, 'ed-09-open-error');
  pass('open error', !!errOn && /can't|couldn't/i.test(errTxt) && !/0x|Exception|HRESULT/.test(errTxt), `overlay shown=${!!errOn}: ${errTxt.slice(0, 120)}`);

  // ---- back to the file: slices kept for this session
  await js(win, `window.__ed.openPath(${JSON.stringify(src)})`);
  await until(() => js(win, 'return window.__ed.S.file && !document.querySelector(".overlay.on")'), 10000);
  await sleep(400);
  const back = await js(win, 'return window.__ed.sorted().map(r => [r.s, r.e])');
  pass('slices kept on re-open', JSON.stringify(back) === JSON.stringify(regs), `re-opened after the error: ${JSON.stringify(back)}`);
  if (!back.length) { await js(win, `window.__ed.openSuggest(); window.__ed.closeSuggest(true)`); await sleep(200); }
  await layoutCheck(win, '1100x660');

  // ---- resize: maximize -> restore, and minimum size
  const cv0 = await js(win, `const r = document.querySelector('#waveCanvas').getBoundingClientRect(); return [Math.round(r.width), Math.round(r.height)]`);
  win.maximize(); await sleep(900);
  const cv1 = await js(win, `const r = document.querySelector('#waveCanvas').getBoundingClientRect(); return [Math.round(r.width), Math.round(r.height)]`);
  await shot(win, 'ed-10-maximized');
  win.unmaximize(); await sleep(900);
  const cv2 = await js(win, `const r = document.querySelector('#waveCanvas').getBoundingClientRect(); return [Math.round(r.width), Math.round(r.height)]`);
  pass('resize', cv1[0] > cv0[0] && Math.abs(cv2[0] - cv0[0]) <= 2 && Math.abs(cv2[1] - cv0[1]) <= 2, `waveform ${cv0} -> maximized ${cv1} -> restored ${cv2}`);
  const prevB = win.getBounds();
  win.setBounds({ ...prevB, width: 820, height: 480 }); await sleep(700);
  await shot(win, 'ed-11-min-820x480');
  await layoutCheck(win, '820x480');
  win.setBounds(prevB); await sleep(500);

  // ---- keyboard: Tab order
  await js(win, `const r = window.__ed.sorted()[0]; if (r) window.__ed.select(r.id); document.activeElement && document.activeElement.blur()`);
  const order = [];
  for (let i = 0; i < 60; i++) { key(win, 'Tab'); await sleep(40); order.push(await js(win, `const e = document.activeElement; return e.id || (e.closest('#fmtSeg') ? 'fmtSeg' : e.className) || e.tagName`)); }
  const expected = ['btnOpen', 'btnPlay', 'btnPlaySl', 'zOut', 'zIn', 'zFit', 'btnUndo', 'btnSuggest', 'btnPanel', 'fx-grip', 'fxPreset', 'fxLoop', 'fxColl', 'mod', 'splitter', 'clearAll', 'sl', 'f-label', 'f-s', 'f-e', 'dPlay', 'dZoom', 'dDel', 'fmtSeg', 'exFolder', 'exGo'];
  const seq = order.join(' > ');
  const inOrder = expected.every((id, i) => i === 0 || seq.indexOf(id, seq.indexOf(expected[i - 1])) >= 0);
  pass('tab order', inOrder, seq);
  await js(win, `document.querySelector('#btnKeys').click()`); await sleep(600);
  await shot(win, 'ed-12-shortcuts');
  key(win, 'Escape'); await sleep(300);

  await effectsPhase(win, src, info, base);
  await robotPhase(win, info);

  // ---- settings: Editor group in the recorder, applied live to the editor
  const rows = await js(mainWin, `return [...document.querySelectorAll('.row[data-key^="editor."]')].map(r => ({ k: r.dataset.key, t: !!r.querySelector('.t').textContent.trim(), d: !!r.querySelector('.d').textContent.trim(), c: !!r.querySelector('select,.toggle'), reset: !!r.querySelector('.reset') }))`);
  pass('settings rows', rows.length === 11 && rows.every(r => r.t && r.d && r.c && r.reset), JSON.stringify(rows.map(r => r.k)));
  const pf = await js(mainWin, `return !!document.querySelector('#openPresets') && document.querySelector('#grpEffects').textContent`);
  pass('fx · settings rows (A3.12)', !!pf && ['editor.fxShowOnOpen', 'editor.fxLoop', 'editor.fxLimiter', 'editor.fxCeiling', 'editor.fxTempo', 'editor.fxDelaySync', 'editor.fxLfoSync'].every(k => rows.some(r => r.k === k)), `group "${pf}" with Open presets folder; ${rows.filter(r => /fx/.test(r.k)).length} effects rows`);
  await js(mainWin, `const s = document.querySelector('.row[data-key="editor.fxTempo"] select'); s.value = '95'; s.dispatchEvent(new Event('change'))`);
  await sleep(400);
  const nb = await js(win, `const c = window.__ed.FX.newFx().c; return c.tempo`);
  pass('fx · settings apply live', S.get('editor.fxTempo') === 95 && nb === 95, `recorder Settings tempo 95 -> new chains in the editor start at ${nb} bpm`);
  await js(mainWin, `document.querySelector('.row[data-key="editor.edgeFades"] .toggle').click()`);
  await sleep(500);
  const note = await js(win, `return document.querySelector('.ex-row.fade .note') ? document.querySelector('.ex-row.fade .note').textContent : ''`);
  pass('edge fades live', S.get('editor.edgeFades') === false && /No edge fades/.test(note), `toggle in recorder Settings -> editor.edgeFades=${S.get('editor.edgeFades')}, editor footer "${note}"`);
  for (const th of ['paper', 'kammer']) {
    await js(mainWin, `const s = document.querySelector('.row[data-key="appearance.theme"] select'); s.value = '${th}'; s.dispatchEvent(new Event('change'))`);
    await sleep(800);
    const bodyTheme = await js(win, 'return document.body.dataset.theme');
    await shot(win, `ed-13-theme-${th}`);
    pass(`theme ${th}`, bodyTheme === th, `recorder Settings theme -> editor body data-theme=${bodyTheme}`);
  }

  // ---- originals untouched, log traceable
  pass('original untouched', crypto.createHash('md5').update(fs.readFileSync(srcReal)).digest('hex') === md5Real, `${path.basename(srcReal)} md5 ${md5Real} unchanged`);
  const appLog = fs.readFileSync(log.file, 'utf8').split('\n').filter(l => l.includes(log.session));
  const need = { open: /editor: opened /, peaks: /editor: .*frames \(/, suggest: /applied \d+ slices at/, export: /editor: export done/, slice: /export: slice 1 /, mp3: /helper encode finished/, folder: /export: folder not writable/, openfail: /editor: open .* failed/,
    fxEngine: /preview engine ready/, fxChain: /export: slice 2: .*echo/, fxRender: /export: slice 2 rendered \d+ frames in \d+ ms/, fxPreset: /presets: saved "Accept test"/, a4Stage: /: robot stage ring on/, a4Lfo: /LFO 1 → ring\.freq/, a4Drums: /its drums block was dropped on load/, a4Fail: /render failed: slice \d+, effect robot\.ring, frame \d+/, fxLoaded: /editor\.presets \| \w+ \| loaded "Telephone"/, fxWhole: /export: whole file rendered/ };
  const got = Object.fromEntries(Object.entries(need).map(([k, re]) => [k, appLog.some(l => re.test(l))]));
  pass('log', Object.values(got).every(Boolean), `session ${log.session}: ${JSON.stringify(got)} (${appLog.length} lines)`);
}

/**
 * M13 robot stages + modulators (DESIGN §A4, docs/M12-ARCH.md) in the real window: Robot rack + stage tabs by keys,
 * a stage on, Robot bypass, Modulators (0) with the target picker, the moving control, preview through the robot
 * chain, preview == export for that slice, a v1 preset with drums (D47), a forced render failure in Ring mod
 * (D35/R22) and the whole-file close prompt (M9 gap). Screenshots ed-26… . Runs after effectsPhase (n slices back).
 */
async function robotPhase(win, info) {
  const E = 'window.__ed';
  if (!(await js(win, `return !!${E}.FX`))) { pass('a4 · robot phase', false, 'effects bar not loaded'); return; }
  const n = await js(win, `return ${E}.sorted().length`), k = n > 1 ? 1 : 0;
  await js(win, `${E}.select(${E}.sorted()[${k}].id); document.querySelector('#btnPlay').focus()`);
  key(win, '2'); await sleep(250);
  const rb = await js(win, `return { mod: ${E}.FX.state.mod, tabs: [...document.querySelectorAll('.rtab')].map(t => t.dataset.rst).join(','), chips: [...document.querySelectorAll('#fx .mod')].map(m => m.dataset.mod).join(','), side: !!document.querySelector('#fx .fx-side [data-mod=mod]') }`);
  pass('a4 · key 2 = Robot, 6 stage tabs, Mod in the side well', rb.mod === 'robot' && rb.tabs === 'tune,formant,vocoder,ring,reson,crush' && rb.chips === 'pitch,robot,eq,tone808,chorus,flanger,echo,delay,out,mod' && rb.side, JSON.stringify(rb));
  // Ring mod: select the tab, power it with Enter, 55 Hz quick pick
  await js(win, `document.querySelector('[data-fid=rst-ring]').click()`); await sleep(150);
  await js(win, `document.querySelector('[data-fid=rst-ring]').focus()`); key(win, 'Return'); await sleep(200);
  await js(win, `document.querySelector('[data-qm=ring][data-qv="55"]').click()`); await sleep(150);
  const rc = await js(win, `const c = ${E}.sorted()[${k}].fx.c; return { on: c.robot.on, ring: c.robot.ring, pips: document.querySelectorAll('[data-mod=robot] .pips i.on').length }`);
  pass('a4 · Ring mod on by Enter on its tab, 55 Hz', rc.on && rc.ring.on && rc.ring.freq === 55 && rc.pips === 1, JSON.stringify(rc));
  await shot(win, 'ed-26-robot-ring');
  await js(win, `document.querySelector('[data-fid=mod-robot]').focus()`); key(win, 'Return'); await sleep(200);
  const by = await js(win, `return { on: ${E}.sorted()[${k}].fx.c.robot.on, chip: document.querySelector('[data-mod=robot]').classList.contains('byp'), note: document.querySelector('#rdesc').textContent }`);
  await shot(win, 'ed-27-robot-bypassed');
  key(win, 'Return'); await sleep(200);
  const back = await js(win, `return ${E}.sorted()[${k}].fx.c.robot.on`);
  pass('a4 · Enter on the Robot chip bypasses all six (D37)', by.on === false && by.chip && /bypassed/.test(by.note) && back === true, `bypass -> robot.on ${by.on}, chip grey ${by.chip}, "${by.note.slice(0, 60)}"; Enter again -> ${back}`);
  // Modulators: 0, LFO 1 on -> picker opens -> Ring mod › Frequency
  await js(win, `document.querySelector('#btnPlay').focus()`); key(win, '0'); await sleep(250);
  await js(win, `document.querySelector('[data-lsw="0"]').click()`); await sleep(300);
  const popOpen = await js(win, `return document.querySelector('#lfoPop').classList.contains('on')`);
  await shot(win, 'ed-28-lfo-picker');
  await js(win, `document.querySelector('#lfoPop [data-tid="ring.freq"]').click()`); await sleep(250);
  const lf = await js(win, `const l = ${E}.sorted()[${k}].fx.c.lfo[0]; return { l, range: document.querySelector('[data-lsr="0"]').textContent, chip: document.querySelector('[data-mod=mod] .mv').textContent }`);
  pass('a4 · 0 = Modulators; LFO on opens the picker; Ring mod › Frequency', popOpen && lf.l.on && lf.l.target === 'ring.freq' && /–/.test(lf.range), `picker opened ${popOpen}; LFO 1 ${JSON.stringify(lf.l)}; range "${lf.range}"; chip "${lf.chip}"`);
  await shot(win, 'ed-29-lfo-ring');
  await js(win, `document.querySelector('[data-lgo="0"]').click()`); await sleep(250);
  const mv = await js(win, `const v = document.querySelector('[data-fid="vb-ring-freq"]'); return { mod: ${E}.FX.state.mod, st: ${E}.FX.state.rStage, focus: document.activeElement.dataset.fid, badge: v && v.querySelector('.lfn') && v.querySelector('.lfn').textContent, band: !!(v && v.querySelector('.lfb')), marker: !!(v && v.querySelector('.lfm')), tab: !!document.querySelector('[data-fid=rst-ring] .lft') }`);
  pass('a4 · ↗ opens Ring, moving control: band + marker + ∿1 (A4.4)', mv.mod === 'robot' && mv.st === 'ring' && mv.focus === 'vb-ring-freq' && mv.badge === '∿1' && mv.band && mv.marker && mv.tab, JSON.stringify(mv));
  // live preview through ring + LFO 1, marker moves with the playhead
  await js(win, `${E}.select(${E}.sorted()[${k}].id); ${E}.playSlice(${E}.sorted()[${k}])`);
  await sleep(600); const m1 = await js(win, `return document.querySelector('.lfm') && document.querySelector('.lfm').style.left`);
  await sleep(700); const m2 = await js(win, `return document.querySelector('.lfm') && document.querySelector('.lfm').style.left`);
  await sleep(700);
  const pv = await js(win, `const S = ${E}.S, F = ${E}.FX.state; return { play: S.play, viaFx: S.viaFx, wet: F.pos && F.pos.wet, under: F.pos && F.pos.underruns, slow: F.pos && F.pos.slow, state: F.state }`);
  await shot(win, 'ed-30-robot-playing');
  await js(win, `${E}.stop()`); await sleep(200);
  pass('a4 · preview through Ring mod + LFO 1, marker moving', pv.play && pv.viaFx && pv.wet && pv.under === 0 && !pv.state && m1 !== m2, `${JSON.stringify(pv)}; marker ${m1} -> ${m2}`);
  // preview == export for the robot slice
  await js(win, `document.querySelector('#fmtSeg [data-f="wav"]').click()`); await sleep(100);
  await js(win, `document.querySelector('#exGo').click()`);
  const dx = await until(() => js(win, `const e = ${E}.S.exportState; return e && e.phase !== 'run' && e.phase`), 180000, 250);
  const w = await js(win, `const r = ${E}.sorted()[${k}]; return (${E}.S.exportState.written || []).find(x => x.id === r.id)`);
  let same = 'not written';
  if (w) {
    const pvh = await js(win, `const S = ${E}.S, f = S.file, r = ${E}.sorted()[${k}], eng = ${E}.FX.state.eng, pcm = await import('tape-app://dsp/shared/dsp/pcm.mjs');
      const fmt = { bits: f.bits, float: f.float, channels: f.ch, blockAlign: f.blockAlign, dataOffset: f.dataOffset };
      const x = await eng.playSlice({ url: S.fileUrl, fmt, a: Math.round(r.s * f.rate), b: Math.round(r.e * f.rate), chain: r.fx.c, fadeFrames: S.settings['editor.edgeFades'] ? Math.round(0.005 * f.rate) : 0, capture: true });
      const u = new Uint8Array(x.frames * f.blockAlign); pcm.encode(x.captured, fmt, x.frames, 0, u);
      const h = await crypto.subtle.digest('SHA-256', u); return { sha: [...new Uint8Array(h)].map(b => b.toString(16).padStart(2, '0')).join(''), frames: x.frames, under: x.underruns };`);
    const eh = dataHash(w.path);
    same = `${pvh.sha === eh.sha ? 'identical' : 'DIFFERENT'} (${pvh.frames} vs ${eh.frames} frames, underruns ${pvh.under})`;
  }
  pass('a4 · preview == export, Ring mod + LFO (byte-identical)', dx === 'done' && /^identical/.test(same), `export ${dx}; slice ${k + 1}: ${same}`);
  await js(win, `document.querySelector('#exBack') && document.querySelector('#exBack').click()`); await sleep(150);

  // v1 preset with drums on (D47): row note + toast; drums-off v1 preset: no note
  const pfile = path.join(path.dirname(log.file), '..', 'presets', 'presets.json');
  let cur = { v: 1, presets: [] }; try { cur = JSON.parse(fs.readFileSync(pfile, 'utf8')); } catch { /* none yet */ }
  cur.presets.push({ name: 'Accept legacy 808', created: '2026-11-27T20:00:00Z', chain: { v: 1, tone808: { on: true, sub: 70, boom: 900 }, delay: { on: true, mix: 18 }, drums: { on: true, bpm: 96 } } });
  fs.mkdirSync(path.dirname(pfile), { recursive: true }); fs.writeFileSync(pfile, JSON.stringify(cur, null, 2));
  await js(win, `${E}.select(${E}.sorted()[0].id); document.querySelector('#btnPlay').focus()`);
  key(win, 'p');
  await until(() => js(win, `return [...document.querySelectorAll('#fxPop.on .pr')].some(r => r.textContent.includes('Accept legacy 808'))`), 3000);
  const row = await js(win, `return ([...document.querySelectorAll('#fxPop .pr')].find(r => r.textContent.includes('Accept legacy 808')) || {}).textContent || ''`);
  await shot(win, 'ed-31-legacy-preset');
  await js(win, `[...document.querySelectorAll('#fxPop .pr')].find(r => r.textContent.includes('Accept legacy 808')).click()`); await sleep(250);
  const lg = await js(win, `const c = ${E}.sorted()[0].fx.c; return { toast: document.querySelector('#toastTxt').textContent, tempo: c.tempo, drums: 'drums' in c, t808: c.tone808.on }`);
  pass('a4 · v1 preset with drums loads, "drums removed" (D47)', /drums removed/.test(row) && /drum pattern was left out/.test(lg.toast) && lg.tempo === 96 && !lg.drums && lg.t808, `row "${row}"; toast "${lg.toast}"; tempo ${lg.tempo}`);
  key(win, 'Z', ['control']); await sleep(150);

  // forced render failure in Ring mod (D35 + R22): the failed slice is selected, Robot opens on Ring
  const fk = n > 1 ? n - 1 : 0;
  await js(win, `${E}.select(${E}.sorted()[${fk}].id); ${E}.FX.state.mod = 'robot'; ${E}.FX.state.rStage = 'ring'; ${E}.FX.render(true)`); await sleep(150);
  const ringOn = await js(win, `return !!${E}.sorted()[${fk}].fx && ${E}.sorted()[${fk}].fx.c.robot.ring.on`);
  if (!ringOn) { await js(win, `document.querySelector('[data-fid=rst-ring] .led').click()`); await sleep(150); }
  await js(win, `${E}.select(${E}.sorted()[0].id); ${E}.FX.state.mod = 'eq'; ${E}.FX.render(true)`); await sleep(100);
  slicer.setForceFail('ring');
  try {
    await js(win, `document.querySelector('#exGo').click()`);
    const fx = await until(() => js(win, `const e = ${E}.S.exportState; return e && e.phase !== 'run' && e.phase`), 180000, 250);
    await sleep(400);
    const fl = await js(win, `const e = ${E}.S.exportState; return { phase: e.phase, sel: ${E}.S.sel, want: (${E}.sorted().find(r => r.fx && r.fx.c.robot.on && r.fx.c.robot.ring.on) || {}).id, /* D35 selects the FIRST slice whose render failed: every slice with Ring mod heard fails */ mod: ${E}.FX.state.mod, st: ${E}.FX.state.rStage, reasons: e.reasons || [] }`);
    await shot(win, 'ed-32-forced-failure');
    pass('a4 · forced Ring mod failure: slice selected, Robot opens on Ring (D35/R22)', fx === 'partial' && fl.sel === fl.want && fl.mod === 'robot' && fl.st === 'ring' && fl.reasons.some(r => /Ring mod stopped/.test(r)), JSON.stringify(fl));
  } finally { slicer.setForceFail(null); }
  await js(win, `document.querySelector('#exBack') && document.querySelector('#exBack').click()`); await sleep(150);

  // whole file (M9 gap): no slices + an unsaved chain -> the close prompt counts it
  await js(win, `document.querySelector('#clearAll').click()`); await sleep(200);
  await js(win, `document.querySelector('#btnPlay').focus()`); key(win, '2'); await sleep(200);
  await js(win, `document.querySelector('[data-fid=rst-crush] .led').click()`); await sleep(400);
  const ds = editor.dirtyState();
  pass('a4 · close prompt counts an unsaved whole-file chain', ds.dirty === 1 && ds.whole === true, JSON.stringify(ds));
  key(win, 'Z', ['control']); await sleep(150); key(win, 'Z', ['control']); await sleep(200); // crush, then Clear all
  const nb = await js(win, `return ${E}.sorted().length`);
  pass('a4 · undo restores the slices', nb === n, `${nb} of ${n} slices back`);
  void info;
}

/** sha256 of a WAV's data chunk (what the export wrote, header excluded). */
function dataHash(file) {
  const i = wav.readInfo(file), fd = fs.openSync(file, 'r'), b = Buffer.alloc(i.dataBytes);
  fs.readSync(fd, b, 0, i.dataBytes, i.dataOffset); fs.closeSync(fd);
  return { sha: crypto.createHash('sha256').update(b).digest('hex'), frames: i.frames };
}

/**
 * M9 effects bar (DESIGN §A3) in the real window: bar states, keys, live preview through the engine, Original/Effects,
 * presets (Grant's presets.json is backed up and restored by run()), export with effects, preview == export on the
 * written files, 820x480, whole-file export (D28). Screenshots ed-20… .
 */
async function effectsPhase(win, src, info, base) {
  const E = 'window.__ed', fxOk = await until(() => js(win, `return !!(${E}.FX && ${E}.FX.state.eng)`), 8000);
  pass('fx · effects bar loaded', !!fxOk, fxOk ? 'fx-bar.mjs + preview engine over tape-app:// (CSP script-src tape-app:)' : 'FX module or engine missing - see app.log');
  if (!fxOk) return;
  const csp0 = await js(win, `window.__cspFx = []; document.addEventListener('securitypolicyviolation', e => window.__cspFx.push(e.violatedDirective + ' ' + e.blockedURI)); return true`);
  const n = await js(win, `return ${E}.sorted().length`);
  const k = n > 1 ? 1 : 0, kp = n > 2 ? 2 : k;
  const b0 = await js(win, `const el = document.querySelector('#fx'); return { shown: !el.hidden, chips: el.querySelectorAll('.mod').length, order: [...el.querySelectorAll('.mod .f')].map(x => x.textContent).join(' > '), h: Math.round(el.getBoundingClientRect().height) }`);
  pass('fx · bar docked under the waveform', b0.shown && b0.chips === 10, `${b0.chips} chips in signal order: ${b0.order}; bar ${b0.h} px`);
  await shot(win, 'ed-20-fx-bar');

  // Echo on slice k by keys (7 = Echo since A4 renumbered: 2 = Robot), power by the switch, Mix +20 with Shift+→ twice
  await js(win, `${E}.select(${E}.sorted()[${k}].id); document.querySelector('#btnPlay').focus()`);
  key(win, '7'); await sleep(200);
  await js(win, `document.querySelector('#modSw').click()`); await sleep(100);
  await js(win, `document.querySelector('[data-fid="vb-echo-mix"]').focus()`);
  key(win, 'Right', ['shift']); await sleep(60); key(win, 'Right', ['shift']); await sleep(150);
  const ec = await js(win, `const r = ${E}.sorted()[${k}]; return r.fx && r.fx.c.echo`);
  pass('fx · keys: 7 selects Echo, Shift+→ steps ×10', !!ec && ec.on && ec.mix === 50, `slice ${k + 1} echo ${JSON.stringify(ec)}`);
  // Del inside the bar resets the control, never the slice
  key(win, 'Delete'); await sleep(150);
  const afterDel = await js(win, `return { n: ${E}.sorted().length, mix: ${E}.sorted()[${k}].fx.c.echo.mix }`);
  key(win, 'Z', ['control']); await sleep(150);
  const mixBack = await js(win, `return ${E}.sorted()[${k}].fx.c.echo.mix`);
  pass('fx · Del inside the bar + undo', afterDel.n === n && afterDel.mix === 30 && mixBack === 50, `Del -> slices ${afterDel.n} (was ${n}), mix reset to ${afterDel.mix}; Ctrl+Z -> mix ${mixBack}`);
  if (kp !== k) { // Tape speed 0.85 on the next slice (quick pick)
    await js(win, `${E}.select(${E}.sorted()[${kp}].id); document.querySelector('#btnPlay').focus()`);
    key(win, '1'); await sleep(200);
    await js(win, `document.querySelector('#modSw').click(); document.querySelector('[data-qk="speed"][data-qv="0.85"]').click()`); await sleep(150);
    const pr = await js(win, `const r = ${E}.sorted()[${kp}]; return { sp: r.fx.c.pitch.speed, on: r.fx.c.pitch.on, plays: (document.querySelector('.fx-plays') || {}).textContent || '', len: r.e - r.s }`);
    pass('fx · Tape speed 0.85 + plays readout', pr.on && pr.sp === 0.85 && pr.plays === `plays ${(pr.len / 0.85).toFixed(3)} s`, `slice ${kp + 1}: ${pr.plays} (source ${pr.len.toFixed(3)} s)`);
  }

  // live preview of slice k through its chain, looping while tuning (D24)
  await js(win, `${E}.select(${E}.sorted()[${k}].id); ${E}.playSlice(${E}.sorted()[${k}])`);
  await sleep(2200);
  const pv = await js(win, `const S = ${E}.S, F = ${E}.FX.state, r = ${E}.sorted()[${k}]; return { play: S.play, viaFx: S.viaFx, ph: S.ph, s: r.s, e: r.e, loop: !!(F.run && F.run.loop), under: F.pos && F.pos.underruns, slow: F.pos && F.pos.slow, wet: F.pos && F.pos.wet, pk: F.meter.pk }`);
  await shot(win, 'ed-21-fx-playing');
  pass('fx · preview through the chain', pv.play && pv.viaFx && pv.wet && pv.under === 0 && pv.ph >= pv.s - 0.05 && pv.ph <= pv.e + 0.05 && pv.loop, `playing ${pv.play}, wet ${pv.wet}, loop ${pv.loop}, playhead ${pv.ph.toFixed(3)} in ${pv.s}-${pv.e}, underruns ${pv.under}, slow quanta ${pv.slow}, peak ${pv.pk.toFixed(3)}`);
  await js(win, `document.querySelector('#btnPlay').focus()`);
  key(win, 'b'); await sleep(350);
  const xo = await js(win, `return ${E}.FX.state.pos.xf`);
  key(win, 'b'); await sleep(350);
  const xf = await js(win, `return ${E}.FX.state.pos.xf`);
  pass('fx · B: Original / Effects (E13)', xo === 0 && xf === 1, `B -> crossfade ${xo} (original), B -> ${xf} (effects), same position, no re-seek`);
  await js(win, `${E}.stop()`); await sleep(200);

  // presets: save, then a built-in onto slice 1
  await js(win, `${E}.select(${E}.sorted()[${k}].id); document.querySelector('#btnPlay').focus()`);
  key(win, 'p');
  await until(() => js(win, `return document.querySelector('#fxPop').classList.contains('on') && !!document.querySelector('#pName')`), 3000);
  await sleep(200);
  await shot(win, 'ed-22-fx-presets');
  await js(win, `const i = document.querySelector('#pName'); i.value = 'Accept test'; document.querySelector('#pSave').click()`);
  await sleep(500);
  const pfile = path.join(path.dirname(log.file), '..', 'presets', 'presets.json');
  let saved = null; try { saved = JSON.parse(fs.readFileSync(pfile, 'utf8')).presets.find(p => p.name === 'Accept test'); } catch { /* */ }
  const pn = await js(win, `return ${E}.sorted()[${k}].fx.pn`);
  pass('fx · preset saved', !!saved && saved.chain.echo.on && pn === 'Accept test', `${pfile}: ${saved ? 'has "Accept test" (echo on)' : 'MISSING'}; head shows "${pn}"`);
  await js(win, `${E}.select(${E}.sorted()[0].id); document.querySelector('#btnPlay').focus()`);
  key(win, 'p');
  await until(() => js(win, `return !!document.querySelector('#fxPop.on .pr[data-bp="0"]')`), 3000);
  await js(win, `document.querySelector('#fxPop .pr[data-bp="0"]').click()`); await sleep(300);
  const tel = await js(win, `const f = ${E}.sorted()[0].fx; return f && { pn: f.pn, eq: f.c.eq.on }`);
  pass('fx · built-in preset loads', !!tel && tel.pn === 'Telephone' && tel.eq, `slice 1 -> ${JSON.stringify(tel)}`);

  // 820x480 with the bar open: slice list keeps ≥ 2 rows, detail doesn't overlap (A1 fix from STATE session 6)
  const prevB = win.getBounds();
  win.setBounds({ ...prevB, width: 820, height: 480 }); await sleep(800);
  const sm = await js(win, `const L = document.querySelector('#list').getBoundingClientRect(), D = document.querySelector('#detail').getBoundingClientRect(); return { rows: [...document.querySelectorAll('#list .sl')].filter(r => r.getBoundingClientRect().bottom <= L.bottom + 1).length, overlap: D.height > 0 && D.top < L.bottom - 1, listH: Math.round(L.height), short: document.querySelector('#win').classList.contains('short') }`);
  await shot(win, 'ed-23-fx-820x480');
  pass('fx · 820x480 slice list', sm.rows >= Math.min(2, n) && !sm.overlap, `${sm.rows} whole rows in a ${sm.listH} px list, detail overlaps: ${sm.overlap}, short-window mode ${sm.short}`);
  await layoutCheck(win, '820x480 with effects');
  win.setBounds(prevB); await sleep(500);

  // export with effects (WAV), then preview == export on the written files
  await js(win, `document.querySelector('#fmtSeg [data-f="wav"]').click()`); await sleep(100);
  const lbl = await js(win, `return document.querySelector('#exGo').textContent`);
  await js(win, `document.querySelector('#exGo').click()`);
  await sleep(250);
  const lock = await js(win, `return { body: document.querySelector('#fx .fx-body').textContent.replace(/\\s+/g, ' ').trim().slice(0, 120), chips: [...document.querySelectorAll('#fx .mod')].every(m => m.disabled) }`);
  await shot(win, 'ed-24-fx-rendering');
  const doneX = await until(() => js(win, `const e = ${E}.S.exportState; return e && e.phase !== 'run' && e.phase`), 180000, 250);
  const written = await js(win, `return (${E}.S.exportState.written || []).map(w => ({ id: w.id, path: w.path }))`);
  pass('fx · export label + lock (D34)', /with effects/.test(lbl) && (lock.chips || doneX), `"${lbl}"; while rendering: chips locked ${lock.chips}, bar says "${lock.body}"`);
  const regs = await js(win, `return ${E}.sorted().map(r => ({ id: r.id, s: r.s, e: r.e, sp: r.fx && r.fx.c.pitch.on ? r.fx.c.pitch.speed : 1 }))`);
  const frameOk = regs.every(r => { const w = written.find(x => x.id === r.id); if (!w) return false; const len = Math.round(r.e * info.rate) - Math.round(r.s * info.rate); return wav.readInfo(w.path).frames === (r.sp === 1 ? len : Math.round(len / r.sp)); });
  pass('fx · export with effects', doneX === 'done' && written.length === n && frameOk, `phase ${doneX}; ${written.map(w => path.basename(w.path)).join(', ')}; frame counts ${frameOk ? 'match (speed changes length)' : 'WRONG'}`);
  const same = [];
  for (const idx of [...new Set([k, kp])]) {
    const r = regs[idx], w = written.find(x => x.id === r.id); if (!w) { same.push(`slice ${idx + 1} missing`); continue; }
    const pvh = await js(win, `const S = ${E}.S, f = S.file, r = ${E}.sorted()[${idx}], eng = ${E}.FX.state.eng, pcm = await import('tape-app://dsp/shared/dsp/pcm.mjs');
      const fmt = { bits: f.bits, float: f.float, channels: f.ch, blockAlign: f.blockAlign, dataOffset: f.dataOffset };
      const x = await eng.playSlice({ url: S.fileUrl, fmt, a: Math.round(r.s * f.rate), b: Math.round(r.e * f.rate), chain: r.fx.c, fadeFrames: S.settings['editor.edgeFades'] ? Math.round(0.005 * f.rate) : 0, capture: true });
      const u = new Uint8Array(x.frames * f.blockAlign); pcm.encode(x.captured, fmt, x.frames, 0, u);
      const h = await crypto.subtle.digest('SHA-256', u); return { sha: [...new Uint8Array(h)].map(b => b.toString(16).padStart(2, '0')).join(''), frames: x.frames, under: x.underruns };`);
    const eh = dataHash(w.path);
    same.push(`slice ${idx + 1}: ${pvh.sha === eh.sha ? 'identical' : 'DIFFERENT'} (${pvh.frames} vs ${eh.frames} frames, underruns ${pvh.under})`);
  }
  pass('fx · preview == export (byte-identical)', same.every(x => /identical/.test(x) && !/DIFFERENT/.test(x)), same.join('; '));
  await js(win, `document.querySelector('#exBack') && document.querySelector('#exBack').click()`); await sleep(200);

  // whole file (D28): no slices + a chain -> {source}_FX.wav
  await js(win, `document.querySelector('#clearAll').click()`); await sleep(200);
  await js(win, `document.querySelector('#btnPlay').focus()`);
  key(win, 'p');
  await until(() => js(win, `return !!document.querySelector('#fxPop.on .pr[data-bp="3"]')`), 3000);
  await js(win, `document.querySelector('#fxPop .pr[data-bp="3"]').click()`); await sleep(300);
  const wl = await js(win, `return { tgt: document.querySelector('.fx-tgt').textContent.trim(), go: document.querySelector('#exGo').textContent, name: (document.querySelector('.outname') || {}).textContent }`);
  await shot(win, 'ed-25-fx-whole-file');
  await js(win, `document.querySelector('#exGo').click()`);
  const doneW = await until(() => js(win, `const e = ${E}.S.exportState; return e && e.phase !== 'run' && e.phase`), 240000, 250);
  const ww = await js(win, `return (${E}.S.exportState.written || [])[0]`);
  const wf = ww && fs.existsSync(ww.path) ? wav.readInfo(ww.path).frames : -1;
  pass('fx · whole-file export (D28)', wl.tgt === 'Whole file' && wl.go === 'Export with effects' && doneW === 'done' && ww && /_FX\.wav$/.test(ww.path) && wf === info.frames, `target "${wl.tgt}", button "${wl.go}", name "${wl.name}"; phase ${doneW}; ${ww ? path.basename(ww.path) : 'nothing written'} ${wf} frames (source ${info.frames})`);
  await js(win, `document.querySelector('#exBack') && document.querySelector('#exBack').click()`); await sleep(100);
  key(win, 'Z', ['control']); key(win, 'Z', ['control']); await sleep(200); // preset, then Clear all
  const back = await js(win, `return ${E}.sorted().length`);
  const csp = await js(win, 'return window.__cspFx || []');
  pass('fx · undo + CSP', back === n && !csp.length, `Ctrl+Z ×2 -> ${back} slices back; CSP violations during the effects phase: ${csp.length ? csp.join('; ') : 'none'}`);
  void csp0; void src; void base;
}

module.exports = {
  run, setPhase() {}, onSplashStep() {}, onHelperEvent() {}, onUiReady() {},
};
