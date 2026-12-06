'use strict';
/* TAPE renderer — drives the UI from helper events. All system access goes through window.tape (preload). */
(() => {
  const $ = s => document.querySelector(s), $$ = s => [...document.querySelectorAll(s)];
  const body = document.body;
  const T = window.tape;
  const log = (level, where, msg) => T.log(level, where, msg);

  const S = {
    settings: {}, defaults: {}, nameRe: null, logsDir: '',
    browsers: [], sel: null, manual: false,
    fmt: 'wav', state: 'idle', recStart: 0, recDate: null, recFmt: null,
    level: { l: 0, r: 0, at: 0 }, heard: 0,
    lastFile: null, encTotal: 0, cancelling: false,
    lastSaved: null, helperOk: true,
  };

  /* ---------- helpers ---------- */
  const pad = n => String(n).padStart(2, '0');
  const hms = s => `${pad(Math.floor(s / 3600))}:${pad(Math.floor(s % 3600 / 60))}:${pad(Math.floor(s % 60))}`;
  const ms = s => s >= 3600 ? hms(s) : `${Math.floor(s / 60)}:${pad(Math.floor(s % 60))}`;
  const baseName = p => (p || '').split(/[\\/]/).pop();
  const mb = b => { const v = b / 1e6; return `${v >= 10 ? v.toFixed(0) : v.toFixed(1)} MB`; };
  const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const set = k => S.settings[k];
  const displayName = n => ({ Chrome: 'Google Chrome', Edge: 'Microsoft Edge' }[n] || n);
  const baseBrowser = n => (n || '').replace(/\s*\(\d+\)$/, '');
  const busy = () => S.state !== 'idle';
  const recording = () => S.state === 'recording' || S.state === 'starting';

  function expandName(pattern, d = new Date()) {
    const date = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
    const time = `${pad(d.getHours())}${pad(d.getMinutes())}`;
    return (pattern || 'TAPE_{date}_{time}').split('{date}').join(date).split('{time}').join(time);
  }
  function shortFolder(p) {
    const desktop = (S.defaults['general.folder'] || '').replace(/[\\/][^\\/]+$/, '');
    if (desktop && p.toLowerCase().startsWith(desktop.toLowerCase())) return 'Desktop' + p.slice(desktop.length);
    const parts = p.split(/[\\/]/).filter(Boolean);
    return parts.length > 2 ? '…\\' + parts.slice(-2).join('\\') : p;
  }

  /* ---------- format control ---------- */
  function placeThumb() {
    const on = $(`#fmtSeg [data-fmt="${S.fmt}"]`), th = $('#fmtThumb');
    th.style.width = on.offsetWidth + 'px';
    th.style.transform = `translateX(${on.offsetLeft - 2}px)`;
  }
  function setFmt(f, persist = true) {
    if (busy()) return;
    S.fmt = f;
    $$('#fmtSeg button').forEach(b => b.setAttribute('aria-checked', b.dataset.fmt === f));
    placeThumb(); updateSpec(); updateNamePreview();
    if (persist) { log('info', 'setFmt', `format -> ${f}`); T.setSetting('recording.lastFormat', f).then(r => { S.settings = r.settings; }); }
  }
  $$('#fmtSeg button').forEach(b => b.addEventListener('click', () => setFmt(b.dataset.fmt)));

  function specIdle() {
    if (S.fmt === 'mp3') { const k = set('recording.mp3Kbps'); return `MP3 · ${k} kbps · ${set('recording.wavRate') / 1000} kHz · about ${(k * 60 / 8 / 1000).toFixed(1)} MB per minute`; }
    const r = set('recording.wavRate'), b = set('recording.wavBits');
    return `${r / 1000} kHz · ${b}-bit stereo · about ${(r * b / 8 * 2 * 60 / 1e6).toFixed(1)} MB per minute`;
  }
  function bytesPerSec() {
    return S.recFmt === 'mp3' ? set('recording.mp3Kbps') * 1000 / 8 : set('recording.wavRate') * set('recording.wavBits') / 8 * 2;
  }
  function updateSpec() {
    if (recording()) return;
    $('#spec').textContent = specIdle();
  }

  /* ---------- waveform + meters ---------- */
  const cv = $('#wave'), cx = cv.getContext('2d');
  let bars = [], peakL = 0, peakR = 0;
  const toUnit = lin => lin <= 0.001 ? 0 : Math.max(0, Math.min(1, (20 * Math.log10(lin) + 60) / 60)); // -60..0 dBFS
  function sizeCanvas() {
    const r = cv.getBoundingClientRect(), d = window.devicePixelRatio || 1;
    cv.width = Math.max(1, r.width * d); cv.height = Math.max(1, r.height * d);
    cx.setTransform(d, 0, 0, d, 0, 0);
    const n = Math.floor(r.width / 4);
    while (bars.length < n) bars.unshift(0);
    bars = bars.slice(-n);
  }
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
  let lastFrame = 0;
  function frame(ts) {
    if (ts - lastFrame > (reduce ? 250 : 33)) {
      lastFrame = ts;
      const fresh = performance.now() - S.level.at < 200;
      const l = fresh ? toUnit(S.level.l) : 0, r = fresh ? toUnit(S.level.r) : 0;
      bars.push(Math.max(l, r)); bars.shift();
      draw();
      peakL = Math.max(l, peakL - 0.01); peakR = Math.max(r, peakR - 0.01);
      const mh = $('#mL').parentElement.offsetHeight;
      $('#mL').style.setProperty('--mh', mh + 'px'); $('#mR').style.setProperty('--mh', mh + 'px');
      $('#mL').style.height = (l * 100) + '%'; $('#mR').style.height = (r * 100) + '%';
      $('#pL').style.bottom = `calc(${peakL * 100}% - 2px)`; $('#pR').style.bottom = `calc(${peakR * 100}% - 2px)`;
      if (S.state === 'recording') {
        const el = (performance.now() - S.recStart) / 1000;
        $('#timer').textContent = hms(el);
        $('#spec').textContent = `${S.recFmt === 'mp3' ? `MP3 · ${set('recording.mp3Kbps')} kbps` : `WAV · ${set('recording.wavRate') / 1000} kHz · ${set('recording.wavBits')}-bit`} · ${(el * bytesPerSec() / 1e6).toFixed(1)} MB so far`;
      }
    }
    requestAnimationFrame(frame);
  }
  function draw() {
    const w = cv.clientWidth, h = cv.clientHeight, mid = h / 2;
    cx.clearRect(0, 0, w, h);
    const cs = getComputedStyle(body);
    cx.strokeStyle = cs.getPropertyValue('--hairline'); cx.lineWidth = 1;
    cx.beginPath(); cx.moveTo(0, mid + .5); cx.lineTo(w, mid + .5); cx.stroke();
    // Accent only while recording; gray while listening (DESIGN.md §9)
    cx.fillStyle = S.state === 'recording' ? cs.getPropertyValue('--accent-mark').trim() : cs.getPropertyValue('--wave-idle').trim();
    const bw = 2, gap = 2, maxH = h * 0.36;
    bars.forEach((v, i) => {
      const bh = Math.max(1, v * maxH);
      cx.beginPath();
      if (cx.roundRect) cx.roundRect(i * (bw + gap), mid - bh, bw, bh * 2, 1); else cx.rect(i * (bw + gap), mid - bh, bw, bh * 2);
      cx.fill();
    });
  }
  new ResizeObserver(() => { sizeCanvas(); draw(); placeThumb(); }).observe($('#canvasWrap'));

  /* ---------- overlays, label, source ---------- */
  function overlay(id) { $$('.overlay').forEach(o => o.classList.toggle('on', o.id === id)); }
  const overlayOn = () => $('.overlay.on')?.id || null;

  function srcState(b) {
    if (!b) return 'none';
    const loud = b.pid === S.heard && performance.now() - S.level.at < 1500;
    return b.audio || loud ? 'playing' : 'silent';
  }
  function label() {
    const L = $('#canvasLabel'), b = S.sel;
    if (recording() || S.state === 'stopping') L.innerHTML = `<span class="rec-dot"></span>RECORDING ${esc((b ? displayName(baseBrowser(b.name)) : 'BROWSER').toUpperCase())}`;
    else if (b && srcState(b) === 'silent') L.textContent = `${displayName(baseBrowser(b.name)).toUpperCase()} IS OPEN BUT SILENT · RECORDING STILL WORKS`;
    else L.textContent = 'LISTENING · NOT RECORDING';
  }
  function renderSource() {
    const b = S.sel, st = srcState(b);
    $('#srcName').textContent = b ? displayName(b.name) : 'No browser';
    const p = $('#srcStatus');
    p.className = 'status-pill' + (st === 'silent' ? ' silent' : st === 'none' ? ' none' : '');
    p.querySelector('span').textContent = st === 'playing' ? 'Playing' : st === 'silent' ? 'Silent' : 'Not running';
    $('#recBtn').disabled = !S.helperOk || (S.state === 'idle' ? !b : S.state !== 'recording');
    const def = displayName(set('recording.defaultBrowser'));
    $('#emptyName').textContent = def;
    $('#openBrowser').textContent = `Open ${def}`;
    const ov = overlayOn();
    if (!b && !busy() && !(ov && ov.startsWith('ovErr'))) overlay('ovEmpty');
    else if (b && ov === 'ovEmpty') overlay(null);
    label(); renderFooter();
  }
  function renderOptions() {
    const box = $('#srcOpts');
    box.innerHTML = '';
    S.browsers.forEach(b => {
      const st = srcState(b);
      const o = document.createElement('button');
      o.className = 'opt'; o.setAttribute('role', 'option');
      o.setAttribute('aria-selected', !!(S.sel && S.sel.pid === b.pid));
      o.innerHTML = `<svg class="tick"><use href="#i-check"/></svg>${esc(displayName(b.name))}<span class="status-pill ${st === 'silent' ? 'silent' : ''}"><i></i>${st === 'playing' ? 'Playing' : 'Silent'}</span>`;
      o.addEventListener('click', () => { choose(b, true); closePop(); $('#srcBtn').focus(); });
      box.appendChild(o);
    });
    if (!S.browsers.length) box.innerHTML = '<div class="foot" style="border:0;margin:0">No browsers are running.</div>';
  }

  /** Pick the browser to record: the user's pick if still running, else the default browser's playing root. */
  function autoPick(list) {
    if (S.sel && S.manual && list.some(b => b.pid === S.sel.pid)) return list.find(b => b.pid === S.sel.pid);
    const pref = set('recording.defaultBrowser');
    const ofPref = list.filter(b => baseBrowser(b.name) === pref);
    const cur = S.sel && list.find(b => b.pid === S.sel.pid);
    // Chrome can run several root processes; follow the one actually playing (M3 finding).
    if (cur && (cur.audio || !list.some(b => b.audio && baseBrowser(b.name) === baseBrowser(cur.name)))) {
      if (!ofPref.length || baseBrowser(cur.name) === pref) return cur;
    }
    return ofPref.find(b => b.audio) || (cur && list.find(b => b.audio && baseBrowser(b.name) === baseBrowser(cur.name)))
      || ofPref[0] || list.find(b => b.audio) || list[0] || null;
  }
  function choose(b, manual) {
    const changed = (S.sel && S.sel.pid) !== (b && b.pid);
    S.sel = b; if (manual) S.manual = true;
    if (changed) {
      log('info', 'choose', `browser -> ${b ? `${b.name} pid=${b.pid} audio=${b.audio}` : 'none'} (${manual ? 'user' : 'auto'})`);
      bars = bars.map(() => 0);
      if (!busy()) T.helper(b ? { cmd: 'monitor', pid: b.pid } : { cmd: 'monitor_stop' });
    }
    renderSource(); renderOptions();
  }
  function onBrowsers(items) {
    S.browsers = items || [];
    if (S.sel && !S.browsers.some(b => b.pid === S.sel.pid)) S.manual = false;
    if (!busy()) choose(autoPick(S.browsers), false);
    else { renderOptions(); renderSource(); }
  }

  /* ---------- footer & destination ---------- */
  function renderFooter() {
    const f = $('#footer'), dest = shortFolder(set('general.folder'));
    $('#destPath').textContent = dest; $('#destPath').title = set('general.folder');
    const key = JSON.stringify([S.lastFile, dest, !!S.sel]);
    if (f.dataset.key === key) return; // avoid rebuilding (and losing focus) every tick
    f.dataset.key = key;
    if (S.lastFile) {
      const lf = S.lastFile;
      f.innerHTML = `<span>Last</span><span class="file" title="${esc(lf.path)}">${esc(baseName(lf.path))}</span><span class="meta">· ${ms(lf.seconds || 0)} · ${mb(lf.bytes || 0)}</span><button class="link push" id="footReveal">Show in folder</button><button class="btn foot-btn" id="footEdit" title="Slice this recording in the editor"><svg><use href="#i-scissors"/></svg>Edit</button>`;
      $('#footReveal').addEventListener('click', () => T.reveal(lf.path).then(ok => { if (!ok) toast('That file was moved or deleted', true); }));
      $('#footEdit').addEventListener('click', () => { log('info', 'footer', `Edit pressed for ${lf.path}`); T.openEditor(lf.path); });
    } else {
      f.innerHTML = `<span>Recordings save to ${esc(dest)}</span>` + (S.sel ? '<span class="kbd-hint">Press <kbd>Space</kbd> to record</span>' : '<span class="kbd-hint">Open a browser to start</span>');
    }
  }

  /* ---------- record / stop ---------- */
  function toggleRecord() {
    if (S.state === 'recording') { log('info', 'toggleRecord', 'stop pressed'); T.helper({ cmd: 'stop' }); return; }
    if (S.state !== 'idle' || !S.sel || !S.helperOk) return;
    closeSheets(); closePop(); overlay(null);
    S.recFmt = S.fmt; S.recDate = new Date();
    const cmd = {
      cmd: 'start', pid: S.sel.pid, format: S.fmt, path: set('general.folder'), name: set('general.namePattern'),
      rate: set('recording.wavRate'), bits: set('recording.wavBits'), kbps: set('recording.mp3Kbps'),
    };
    log('info', 'toggleRecord', `record pressed: ${JSON.stringify(cmd)}`);
    T.helper(cmd);
  }
  $('#recBtn').addEventListener('click', toggleRecord);

  function applyState(st, evt) {
    const prev = S.state;
    S.state = st;
    const rec = st === 'recording' || st === 'starting' || st === 'stopping';
    $('#recBtn').classList.toggle('recording', st === 'recording' || st === 'stopping');
    const lbl = st === 'recording' ? 'Stop (Space)' : 'Record (Space)';
    $('#recBtn').setAttribute('aria-label', lbl); $('#recBtn').title = lbl;
    $('#timer').classList.toggle('idle', !rec);
    if (st === 'recording' && prev !== 'recording') { S.recStart = performance.now(); bars = bars.map(() => 0); }
    if (st === 'idle') $('#timer').textContent = '00:00:00';
    if (rec || st === 'encoding') { $('#fmtSeg').setAttribute('aria-disabled', 'true'); $('#srcBtn').disabled = true; }
    else { $('#fmtSeg').removeAttribute('aria-disabled'); $('#srcBtn').disabled = false; }
    if (st === 'encoding') {
      S.encTotal = (evt && evt.seconds) || 0; S.cancelling = false;
      $('#encName').textContent = expandName(set('general.namePattern'), S.recDate || new Date()) + '.mp3';
      $('#encBar').style.width = '0%';
      $('#encMeta').textContent = `0:00 of ${ms(S.encTotal)} · 0%`;
      $('#encCancel').disabled = false; $('#encCancel').textContent = 'Cancel — keep the WAV instead';
      overlay('ovEncode');
      $('#encCancel').focus();
    } else if (overlayOn() === 'ovEncode') overlay(null);
    if (st === 'idle' && prev !== 'idle') {
      if (S.sel) T.helper({ cmd: 'monitor', pid: S.sel.pid });
      T.helper({ cmd: 'list_browsers' });
    }
    updateSpec(); renderSource(); draw();
  }

  $('#encCancel').addEventListener('click', () => {
    if (S.state !== 'encoding' || S.cancelling) return;
    S.cancelling = true;
    $('#encCancel').disabled = true; $('#encCancel').textContent = 'Cancelling…';
    log('info', 'encCancel', 'cancel encode pressed');
    T.helper({ cmd: 'cancel_encode' });
  });

  /* ---------- helper events ---------- */
  T.onHelper(evt => {
    switch (evt.event) {
      case 'browsers': onBrowsers(evt.items); break;
      case 'level':
        S.level = { l: evt.l, r: evt.r, at: performance.now() };
        if (Math.max(evt.l, evt.r) > 0.001 && S.sel && S.heard !== S.sel.pid) { S.heard = S.sel.pid; renderSource(); }
        break;
      case 'state': applyState(evt.state, evt); break;
      case 'progress':
        if (S.state === 'encoding') {
          $('#encBar').style.width = evt.pct + '%';
          $('#encMeta').textContent = `${ms(evt.done)} of ${ms(evt.total)} · ${Math.round(evt.pct)}%`;
        }
        break;
      case 'saved': onSaved(evt); break;
      case 'save_failed': onSaveFailed(evt); break;
      case 'source_gone': T.helper({ cmd: 'list_browsers' }); break;
      case 'error': onError(evt); break;
      case 'helper_restarted': S.helperOk = true; applyState('idle'); T.helper({ cmd: 'list_browsers' }); break;
      case 'helper_dead': S.helperOk = false; showGeneric('The audio helper keeps crashing', evt.human); renderSource(); break;
      default: break;
    }
  });

  function onSaved(e) {
    S.lastFile = { path: e.path, seconds: e.seconds, bytes: e.bytes, format: e.format };
    renderFooter();
    const name = baseName(e.path);
    S.lastSaved = e.path;
    if (e.source_exited) {
      const who = S.sel ? displayName(baseBrowser(S.sel.name)) : 'The browser';
      $('#closedTitle').textContent = `${who} closed while recording`;
      $('#closedBody').innerHTML = `TAPE stopped and saved the ${ms(e.seconds)} it captured to <b style="font-weight:600;color:var(--text-1)">${esc(name)}</b>. Nothing was lost.`;
      resetDetails('dClosed');
      overlay('ovErrClosed');
    } else if (e.faulted) {
      showGeneric('Recording stopped unexpectedly', `TAPE saved the ${ms(e.seconds)} it captured to ${name}.`);
    } else if (e.cancelled) {
      toast(`MP3 cancelled — saved ${name}`);
    } else {
      toast(`Saved ${name}`);
    }
  }

  function onSaveFailed(e) {
    $('#folderTitle').textContent = `Can't save to ${shortFolder(e.folder)}`;
    $('#folderBody').textContent = e.human;
    resetDetails('dFolder');
    overlay('ovErrFolder');
  }

  const QUIET = new Set(['not_recording', 'not_encoding', 'nothing_pending', 'bad_json', 'unknown_cmd']);
  function onError(e) {
    if (QUIET.has(e.code)) return;
    if (e.code === 'no_process') { toast(e.human, true); T.helper({ cmd: 'list_browsers' }); return; }
    if (e.code === 'encode_failed') { toast(e.human, true); return; }
    const titles = {
      folder_unwritable: `Can't save to ${shortFolder(set('general.folder'))}`,
      activate_failed: 'TAPE couldn\'t attach to the browser\'s audio',
      os_too_old: 'This version of Windows is too old',
      mp3_unavailable: 'MP3 isn\'t available on this PC',
      capture_fault: 'Recording stopped unexpectedly',
      helper_crash: 'The audio helper stopped',
      busy: 'TAPE is still busy',
    };
    showGeneric(titles[e.code] || 'Something went wrong', e.human);
  }

  function showGeneric(title, bodyText) {
    $('#genTitle').textContent = title; $('#genBody').textContent = bodyText || '';
    resetDetails('dGeneric');
    overlay('ovErrGeneric');
  }

  function resetDetails(id) {
    const el = $('#' + id); el.classList.remove('open'); el.textContent = '';
    const b = $(`[data-details="${id}"]`); if (b) b.textContent = 'Show details';
  }

  document.addEventListener('click', e => {
    const d = e.target.closest('[data-details]');
    if (d) {
      const el = $('#' + d.dataset.details);
      const open = el.classList.toggle('open');
      d.textContent = open ? 'Hide details' : 'Show details';
      if (open) T.logTail(14).then(t => { el.textContent = t || 'The log is empty.'; el.scrollTop = el.scrollHeight; });
    }
    if (e.target.closest('[data-dismiss]')) { overlay(null); renderSource(); }
  });
  $('#closedReveal').addEventListener('click', () => { if (S.lastSaved) T.reveal(S.lastSaved); overlay(null); renderSource(); });
  $('#retrySave').addEventListener('click', () => { log('info', 'retrySave', 'try again'); overlay(null); T.helper({ cmd: 'retry_save' }); });
  $('#chooseFolder').addEventListener('click', async () => {
    const dir = await T.chooseFolder(set('general.folder'));
    if (!dir) return;
    log('info', 'chooseFolder', `retry save into ${dir} (this recording only)`);
    overlay(null);
    T.helper({ cmd: 'retry_save', path: dir });
  });
  $('#openBrowser').addEventListener('click', () => { T.openBrowser(set('recording.defaultBrowser')); toast(`Opening ${displayName(set('recording.defaultBrowser'))}…`); });
  $('#openFolder').addEventListener('click', () => T.openFolder(set('general.folder')));

  /* ---------- popover ---------- */
  function openPop() {
    if (busy()) return;
    T.helper({ cmd: 'list_browsers' });
    renderOptions();
    $('#srcPop').classList.add('on'); $('#srcBtn').setAttribute('aria-expanded', 'true');
    const first = $('#srcPop .opt[aria-selected="true"]') || $('#srcPop .opt');
    if (first) first.focus();
  }
  function closePop() { $('#srcPop').classList.remove('on'); $('#srcBtn').setAttribute('aria-expanded', 'false'); }
  $('#srcBtn').addEventListener('click', e => { e.stopPropagation(); $('#srcPop').classList.contains('on') ? closePop() : openPop(); });
  $('#srcPop').addEventListener('keydown', e => {
    const opts = $$('#srcPop .opt'), i = opts.indexOf(document.activeElement);
    if (!opts.length) return;
    if (e.key === 'ArrowDown') { e.preventDefault(); opts[(i + 1) % opts.length].focus(); }
    if (e.key === 'ArrowUp') { e.preventDefault(); opts[(i - 1 + opts.length) % opts.length].focus(); }
  });
  document.addEventListener('click', e => { if (!e.target.closest('#srcPop')) closePop(); });

  /* ---------- sheets ---------- */
  let returnFocus = null;
  function openSheet(id) {
    closePop(); returnFocus = document.activeElement;
    if (id === 'settings') populateSettings();
    $('#scrim').classList.add('on'); $('#' + id).classList.add('on');
    setTimeout(() => $(`#${id} [data-close]`).focus(), 60);
  }
  function closeSheets() {
    const was = $$('.sheet.on').length;
    $$('.sheet').forEach(s => s.classList.remove('on')); $('#scrim').classList.remove('on');
    if (was && returnFocus) returnFocus.focus();
  }
  const sheetOpen = () => $('.sheet.on');
  $('#btnSettings').addEventListener('click', () => openSheet('settings'));
  $('#btnKeys').addEventListener('click', () => openSheet('shortcuts'));
  $('#btnEdit').addEventListener('click', () => { log('info', 'titlebar', 'Edit pressed -> editor library'); T.openEditor(); });
  T.onOpenSettings(section => {
    log('info', 'settings', `opened from the editor (section ${section})`);
    if (!sheetOpen()) openSheet('settings');
    const g = section === 'editor' ? $('#grpEditor') : null;
    if (g) setTimeout(() => g.scrollIntoView({ block: 'start', behavior: 'smooth' }), 120);
  });
  $$('[data-close]').forEach(b => b.addEventListener('click', closeSheets));
  $('#scrim').addEventListener('click', closeSheets);

  /* ---------- settings ---------- */
  function applyAppearance() {
    body.dataset.theme = set('appearance.theme');
    body.dataset.accent = set('appearance.accent');
    document.documentElement.style.setProperty('--text-scale', set('appearance.textScale'));
    setTimeout(() => { placeThumb(); draw(); }, 30);
  }
  function updateNamePreview() { $('#namePrev').textContent = expandName($('#nameInput').value || set('general.namePattern')) + '.' + S.fmt; }

  function populateSettings() {
    $$('.row[data-key]').forEach(row => {
      const k = row.dataset.key, v = set(k);
      row.classList.toggle('changed', JSON.stringify(v) !== JSON.stringify(S.defaults[k]));
      const sel = row.querySelector('select'); if (sel) sel.value = String(v);
      const tg = row.querySelector('.toggle'); if (tg) tg.setAttribute('aria-checked', String(!!v));
    });
    $('#setPath').textContent = set('general.folder');
    if (document.activeElement !== $('#nameInput')) { $('#nameInput').value = set('general.namePattern'); $('.row[data-key="general.namePattern"]').classList.remove('invalid'); }
    $$('.swatch').forEach(x => x.setAttribute('aria-checked', String(x.dataset.acc === set('appearance.accent'))));
    $('#logsDir').textContent = S.logsDir;
    updateNamePreview();
  }

  async function save(key, value) {
    const r = await T.setSetting(key, value);
    if (!r.ok) { toast(r.error || 'That setting was not saved.', true); return false; }
    S.settings = r.settings;
    afterSettingsChange(key);
    return true;
  }
  function afterSettingsChange(key) {
    if (!key || key.startsWith('appearance.')) applyAppearance();
    if (!key || key === 'recording.defaultBrowser') { S.manual = false; onBrowsers(S.browsers); }
    populateSettings(); updateSpec(); renderFooter(); renderSource();
  }

  $$('.row[data-key] select').forEach(sel => sel.addEventListener('change', () => {
    const row = sel.closest('.row');
    save(row.dataset.key, row.hasAttribute('data-num') ? Number(sel.value) : sel.value);
  }));
  $$('.row[data-key] .toggle').forEach(t => t.addEventListener('click', () => {
    const row = t.closest('.row');
    save(row.dataset.key, t.getAttribute('aria-checked') !== 'true');
  }));
  $$('.swatch').forEach(s => s.addEventListener('click', () => save('appearance.accent', s.dataset.acc)));
  $('.swatches').addEventListener('keydown', e => {
    const sw = $$('.swatch'), i = sw.indexOf(document.activeElement);
    if (i < 0) return;
    const n = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 0;
    if (!n) return;
    e.preventDefault();
    const next = sw[(i + n + sw.length) % sw.length]; next.focus(); next.click();
  });
  let nameTimer = null;
  $('#nameInput').addEventListener('input', e => {
    const v = e.target.value, ok = S.nameRe.test(v) && v.length <= 80 && !/[.\s]$/.test(v);
    e.target.closest('.row').classList.toggle('invalid', !ok);
    if (ok) updateNamePreview();
    clearTimeout(nameTimer);
    if (ok) nameTimer = setTimeout(() => save('general.namePattern', v), 500);
  });
  $('#changeFolder').addEventListener('click', async () => {
    const dir = await T.chooseFolder(set('general.folder'));
    if (dir) save('general.folder', dir);
  });
  $('#chooseIcon').addEventListener('click', async () => {
    const r = await T.chooseIcon();
    if (r.canceled) return;
    if (!r.ok) { toast(r.error, true); return; }
    let res = r;
    if (r.svg) {
      try { res = await T.setIconPng(await rasterize(r.svg), r.source); }
      catch (e) { log('warn', 'chooseIcon', `svg rasterize failed: ${e}`); toast('TAPE couldn\'t draw that SVG.', true); return; }
      if (!res.ok) { toast(res.error, true); return; }
    }
    $('#iconPrev').src = res.iconUrl;
    S.settings['appearance.customIcon'] = true;
    populateSettings(); toast('Icon updated');
  });
  function rasterize(svgUrl) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => {
        const c = document.createElement('canvas'); c.width = c.height = 256;
        const g = c.getContext('2d');
        const iw = img.naturalWidth || 256, ih = img.naturalHeight || 256, s = Math.min(256 / iw, 256 / ih);
        g.drawImage(img, (256 - iw * s) / 2, (256 - ih * s) / 2, iw * s, ih * s);
        resolve(c.toDataURL('image/png'));
      };
      img.onerror = () => reject(new Error('image load failed'));
      img.src = svgUrl;
    });
  }

  $$('.row .reset').forEach(r => r.addEventListener('click', async () => {
    const k = r.closest('.row').dataset.key;
    if (k === 'appearance.customIcon') {
      const res = await T.resetIcon(); $('#iconPrev').src = res.iconUrl; S.settings['appearance.customIcon'] = false; populateSettings(); return;
    }
    if (k === 'general.namePattern') $('#nameInput').value = S.defaults[k];
    save(k, S.defaults[k]);
  }));
  async function resetSection(section) {
    S.settings = await T.resetSettings(section);
    const fresh = await T.init();
    $('#iconPrev').src = fresh.iconUrl;
    $('#nameInput').value = set('general.namePattern');
    if (set('recording.startFormat') !== 'last') setFmt(set('recording.startFormat'), false);
    afterSettingsChange(null);
  }
  $$('[data-reset-section]').forEach(b => b.addEventListener('click', () => {
    const sec = b.dataset.resetSection;
    log('info', 'resetSection', sec);
    resetSection(sec).then(() => toast(`${sec[0].toUpperCase() + sec.slice(1)} settings reset`));
  }));
  $('#advToggle').addEventListener('click', e => { const o = $('#adv').classList.toggle('open'); e.target.textContent = o ? 'Hide' : 'Show'; e.target.setAttribute('aria-expanded', String(o)); });
  let resetArm = null;
  $('#resetAll').addEventListener('click', e => {
    const b = e.currentTarget;
    if (!resetArm) {
      b.textContent = 'Click again to reset everything';
      resetArm = setTimeout(() => { resetArm = null; b.textContent = 'Reset all…'; }, 4000);
      return;
    }
    clearTimeout(resetArm); resetArm = null; b.textContent = 'Reset all…';
    log('warn', 'resetAll', 'user reset every setting');
    resetSection('all').then(() => toast('All settings reset'));
  });
  $('#copyDiag').addEventListener('click', () => T.diagnostics().then(() => toast('Diagnostics copied — last 200 log lines')));
  $('#openLogs').addEventListener('click', () => T.openLogs());
  $('#openPresets').addEventListener('click', () => { log('info', 'settings', 'Open presets folder pressed'); T.openPresets(); });
  $('#exportSettings').addEventListener('click', async () => {
    const r = await T.exportSettings();
    if (r.ok) toast('Settings exported'); else if (!r.canceled) toast(r.error, true);
  });
  $('#importSettings').addEventListener('click', async () => {
    const r = await T.importSettings();
    if (r.canceled) return;
    if (!r.ok) { toast(r.error, true); return; }
    S.settings = r.settings;
    const fresh = await T.init(); $('#iconPrev').src = fresh.iconUrl;
    afterSettingsChange(null); toast('Settings imported');
  });

  /* ---------- toast ---------- */
  let tt;
  function toast(msg, warn = false) {
    $('#toastText').textContent = msg;
    $('#toast').classList.toggle('warn', !!warn);
    $('#toast use').setAttribute('href', warn ? '#i-alert' : '#i-check');
    $('#toast').classList.add('on'); clearTimeout(tt);
    tt = setTimeout(() => $('#toast').classList.remove('on'), 2400);
  }

  /* ---------- keyboard ---------- */
  document.addEventListener('keydown', e => {
    const tag = (e.target.tagName || '').toLowerCase();
    const typing = tag === 'input' || tag === 'select' || tag === 'textarea';
    if (e.key === 'Escape') {
      if ($('#srcPop').classList.contains('on')) { closePop(); $('#srcBtn').focus(); return; }
      if (sheetOpen()) { closeSheets(); return; }
      const ov = overlayOn();
      if (ov && ov.startsWith('ovErr')) { overlay(null); renderSource(); }
      return;
    }
    if (e.key === 'Tab' && sheetOpen()) { // focus trap
      const f = [...sheetOpen().querySelectorAll('button, select, input')].filter(x => x.offsetParent !== null && !x.disabled);
      if (!f.length) return;
      const i = f.indexOf(document.activeElement);
      if (e.shiftKey && i <= 0) { e.preventDefault(); f[f.length - 1].focus(); }
      else if (!e.shiftKey && i === f.length - 1) { e.preventDefault(); f[0].focus(); }
      return;
    }
    if (e.ctrlKey && e.key === ',') { e.preventDefault(); sheetOpen() ? closeSheets() : openSheet('settings'); return; }
    if (e.ctrlKey && (e.key === 'o' || e.key === 'O')) { e.preventDefault(); T.openFolder(set('general.folder')); return; }
    if (e.ctrlKey && (e.key === 'e' || e.key === 'E')) { e.preventDefault(); log('info', 'keys', 'Ctrl+E -> editor'); T.openEditor(); return; }
    if (typing || e.ctrlKey || e.altKey || e.metaKey || sheetOpen()) return;
    if (e.key === '?') { openSheet('shortcuts'); return; }
    if (e.key === ' ' && tag === 'button') return; // Space presses the focused button (incl. Record)
    if (e.key === ' ' || e.key === 'r' || e.key === 'R') { e.preventDefault(); toggleRecord(); return; }
    if (e.key === 'm' || e.key === 'M') { setFmt(S.fmt === 'wav' ? 'mp3' : 'wav'); return; }
    if (e.key === 'b' || e.key === 'B') { e.preventDefault(); openPop(); }
  });

  /* ---------- refresh loop: browsers come and go ---------- */
  setInterval(() => {
    if (document.visibilityState === 'visible' && !busy() && !$('#srcPop').classList.contains('on')) T.helper({ cmd: 'list_browsers' });
    renderSource();
  }, 3000);

  /* ---------- boot ---------- */
  window.addEventListener('error', e => log('error', 'window.onerror', `${e.message} @ ${e.filename}:${e.lineno}`));
  window.addEventListener('unhandledrejection', e => log('error', 'unhandledrejection', String(e.reason && e.reason.stack || e.reason)));

  T.init().then(init => {
    S.settings = init.settings; S.defaults = init.defaults; S.nameRe = new RegExp(init.nameRe);
    S.logsDir = init.logsDir; S.lastFile = init.lastFile;
    $('#iconPrev').src = init.iconUrl;
    applyAppearance();
    const sf = set('recording.startFormat');
    setFmt(sf === 'last' ? set('recording.lastFormat') : sf, false);
    sizeCanvas();
    onBrowsers(init.browsers);
    renderFooter();
    populateSettings();
    requestAnimationFrame(frame);
    log('info', 'boot', `ui ready: v${init.version}, ${init.browsers.length} browser roots, format ${S.fmt}`);
    // Fonts in before the window shows: no unstyled flash.
    document.fonts.ready.then(() => {
      const fontsOk = document.fonts.check('13px Inter') && document.fonts.check('11px "JetBrains Mono"');
      log(fontsOk ? 'info' : 'warn', 'boot', `bundled fonts loaded=${fontsOk}`);
      T.ready();
    });
  });
})();
