'use strict';
/*
 * TAPE slice editor renderer (DESIGN §A1 rev 2). Interaction code ported from design/editor-mockup.html;
 * the mockup's simulations are replaced by the real thing: files and peaks from main, playback through the
 * effects engine (M9: fx/fx-bar.mjs + fx-engine.mjs over tape-media://; the dry path is the old behaviour, and
 * <audio> stays only as the fallback when the engine can't run), export through main (audio/slicer.js).
 * All system access goes through window.tapeEditor.
 */
(() => {
  const $ = s => document.querySelector(s), $$ = s => [...document.querySelectorAll(s)];
  const T = window.tapeEditor, N = window.TapeNames, SG = window.TapeSuggest;
  const log = (level, where, msg) => T.log(level, where, msg);
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const pad = (n, w = 2) => String(Math.floor(n)).padStart(w, '0');
  function fmtT(t, ms = true) { t = Math.max(0, t); const m = Math.floor(t / 60), s = t - m * 60; return `${pad(m)}:${pad(s)}${ms ? '.' + pad(Math.round((s % 1) * 1000) % 1000, 3) : ''}`; }
  function fmtLen(t) { return t < 60 ? `${t.toFixed(3)} s` : `${Math.floor(t / 60)}:${pad(t % 60)}.${pad(Math.round((t % 1) * 1000) % 1000, 3)}`; }
  const mmss = t => `${Math.floor(t / 60)}:${pad(t % 60)}`;
  const mb = b => { const v = b / 1e6; return `${v >= 10 ? v.toFixed(0) : v.toFixed(1)} MB`; };
  const esc = v => String(v).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
  const baseName = p => String(p || '').split(/[\\/]/).pop();
  function css(v) { return getComputedStyle($('#win')).getPropertyValue(v).trim(); }

  /* ---------- state ---------- */
  const S = {
    settings: {}, defaults: {}, file: null, peaks: null, bucket: 1, blocks: null, bd: 0.01,
    view: { s: 0, d: 1 }, regions: [], sel: null, nextId: 1, play: false, ph: 0, playEnd: null, playStart: null,
    fmt: 'wav', undo: [], redo: [], ghost: null, exportState: null, exported: false,
    folderOverride: null, lib: { folder: '', items: [], total: 0 }, cache: {}, closeAfter: false, loading: null,
    fileFx: null, fileUrl: null, viaFx: false, playSlice: false, session: '',
  };
  let FX = null; // effects bar (fx/fx-bar.mjs), installed at boot; null = effects unavailable, editor works as A1
  const MIN_LEN = 0.05; // s
  const set = k => S.settings[k];

  function shortFolder(p) {
    if (!p) return '';
    const desktop = (S.defaults['general.folder'] || '').replace(/[\\/][^\\/]+$/, '');
    if (desktop && p.toLowerCase().startsWith(desktop.toLowerCase())) return 'Desktop' + p.slice(desktop.length);
    const parts = p.split(/[\\/]/).filter(Boolean);
    return parts.length > 2 ? '…\\' + parts.slice(-2).join('\\') : p;
  }
  const lastPart = p => String(p).split(/[\\/]/).filter(Boolean).pop() || p;

  /* ---------- appearance ---------- */
  function applySettings(s) {
    S.settings = s;
    document.body.dataset.theme = set('appearance.theme');
    document.body.dataset.accent = set('appearance.accent');
    document.documentElement.style.setProperty('--text-scale', set('appearance.textScale'));
    $('#win').style.setProperty('--panel-w', set('editor.panelWidth') + 'px');
    $('#win').classList.toggle('panel-off', !set('editor.panelOpen'));
    $('#btnPanel').setAttribute('aria-pressed', String(!!set('editor.panelOpen')));
    requestAnimationFrame(renderAll);
  }

  /* ---------- file ---------- */
  function setFile(res) {
    const f = res.file;
    S.file = {
      ...f, dur: f.seconds, ch: f.channels,
      fmtLabel: f.decoded ? `${f.ext.toUpperCase()} → decoded` : 'WAV', size: mb(f.bytes), where: shortFolder(f.dir),
    };
    S.peaks = res.peaks; S.bucket = res.bucket; S.blocks = res.blocks; S.bd = res.blockFrames / f.rate;
    const c = S.cache[f.path];
    S.view = { s: 0, d: f.seconds }; S.ph = 0; S.exportState = null; S.folderOverride = null; S.ghost = null;
    if (c) { S.regions = c.regions; S.sel = c.sel; S.undo = c.undo; S.redo = c.redo; S.exported = c.exported; S.fileFx = c.fileFx || null; S.nextId = Math.max(S.nextId, ...S.regions.map(r => r.id + 1)); delete S.cache[f.path]; }
    else { S.regions = []; S.sel = null; S.undo = []; S.redo = []; S.exported = false; S.fileFx = null; }
    S.fmt = set('editor.lastFormat') || 'wav';
    S.fileUrl = res.url; playErrShown = false;
    $('#tbFile').textContent = f.name; $('#tbFile').title = f.path;
    const pl = $('#player'); pl.removeAttribute('src'); if (!FX) { pl.src = res.url; pl.load(); } // <audio> only as the fallback
    overlay(null); enable(true);
    if (FX) FX.onFileOpened();
    renderAll(); pushDirty();
    log('info', 'open', `opened ${f.path}: ${f.rate} Hz ${f.bits}-bit ${f.channels} ch ${f.seconds.toFixed(3)} s${c ? `, restored ${S.regions.length} slices from earlier` : ''}`);
  }

  /** Keep the current file's slices when switching files, so opening it again brings them back. */
  function stashFile() {
    if (!S.file) return;
    if (S.regions.length || (FX && FX.active(S.fileFx))) {
      S.cache[S.file.path] = { regions: S.regions, sel: S.sel, undo: S.undo, redo: S.redo, exported: S.exported, fileFx: S.fileFx };
      if (!S.exported && S.regions.length) toast(`Your ${S.regions.length} slice${S.regions.length > 1 ? 's' : ''} on ${S.file.name} are kept. Open it again to get them back.`);
    }
    S.file = null; S.regions = []; S.sel = null; S.peaks = null; S.exportState = null; S.ghost = null; S.fileFx = null; S.fileUrl = null;
    $('#player').removeAttribute('src');
  }

  let loadShow = 0;
  async function openPath(p) {
    if (!p) return;
    if (S.exportState && S.exportState.phase === 'run') { toast('Wait for the export to finish first.', null, null, true); return; }
    if (S.file && S.file.path === p) { closePops(); overlay(null); return; }
    closePops(); stop();
    const ext = (p.split('.').pop() || '').toLowerCase();
    S.loading = { name: baseName(p), ext, decodeDone: false };
    $('#loadName').textContent = baseName(p);
    loadingText({ step: ext === 'wav' ? 'draw' : 'decode', pct: 0, done: 0, total: 0 });
    clearTimeout(loadShow);
    loadShow = setTimeout(() => overlay('ovLoad'), 200); // short opens don't flash the overlay
    const t0 = performance.now();
    log('info', 'open', `opening ${p}`);
    const res = await T.open(p);
    clearTimeout(loadShow);
    S.loading = null;
    if (res.cancelled) { overlay(S.file ? null : 'ovLib'); if (!S.file) enable(false); toast('Opening cancelled'); return; }
    stashFile();
    if (!res.ok) {
      log('warn', 'open', `can't open ${p}: ${res.code}`);
      $('#tbFile').textContent = ''; renderAll(); enable(false); pushDirty();
      const what = ext === 'mp3' ? 'an MP3' : 'a WAV file';
      $('#errBody').innerHTML = res.human ? esc(res.human)
        : `TAPE couldn't read <b style="font-weight:600;color:var(--text-1)">${esc(baseName(p))}</b>. It may be damaged, still downloading, or not really ${what}. Nothing was changed.`;
      $('#dOpen').textContent = res.detail || ''; $('#dOpen').classList.remove('on');
      $('#ovOpenErr [data-details]').textContent = 'Show details';
      overlay('ovOpenErr');
      return;
    }
    setFile(res);
    log('info', 'open', `ready in ${Math.round(performance.now() - t0)} ms`);
  }

  function loadingText(m) {
    const L = S.loading || {};
    const pct = Math.max(0, Math.min(100, m.pct || 0));
    $('#loadBar').style.width = pct + '%';
    if (m.step === 'decode') {
      $('#loadTxt').textContent = `Decoding ${(L.ext || 'audio').toUpperCase()}… ${Math.round(pct)}%`;
      $('#loadTime').textContent = m.total ? `${mmss(m.done || 0)} of ${mmss(m.total)}` : '';
      $('#loadSteps').innerHTML = `<b>Decoding ${esc((L.ext || '').toUpperCase())}</b> with Windows' decoder (the original stays as it is)<br>Then: drawing the waveform`;
    } else {
      if (L.ext && L.ext !== 'wav') { L.decodeDone = true; }
      $('#loadTxt').textContent = `Drawing waveform… ${Math.round(pct)}%`;
      $('#loadTime').textContent = m.total ? `${mmss(m.done || 0)} of ${mmss(m.total)}` : '';
      $('#loadSteps').innerHTML = L.decodeDone ? `<span class="ok">Decoded</span><br><b>Drawing the waveform</b>` : '<b>Reading the waveform</b> (the original stays as it is)';
    }
  }
  T.onLoading(m => { if (S.loading) loadingText(m); });

  /* ---------- geometry ---------- */
  const waveEl = () => $('#wave');
  const t2x = t => (t - S.view.s) / S.view.d * waveEl().clientWidth;
  const x2t = x => S.view.s + x / waveEl().clientWidth * S.view.d;
  function clampView() { const f = S.file; S.view.d = Math.min(f.dur, Math.max(Math.min(0.25, f.dur), S.view.d)); S.view.s = Math.min(f.dur - S.view.d, Math.max(0, S.view.s)); }
  function zoomAt(factor, tCenter) { const f = S.file; if (!f) return; tCenter ??= S.view.s + S.view.d / 2; const rel = (tCenter - S.view.s) / S.view.d; S.view.d *= factor; clampView(); S.view.s = tCenter - rel * S.view.d; clampView(); renderAll(); }

  /* ---------- drawing ---------- */
  function sizeCanvas(c) { const r = c.getBoundingClientRect(), d = devicePixelRatio || 1; if (c.width !== Math.round(r.width * d) || c.height !== Math.round(r.height * d)) { c.width = Math.round(r.width * d); c.height = Math.round(r.height * d); } return { w: c.width, h: c.height, d }; }
  function peaksBetween(t0, t1) {
    const p = S.peaks, k = S.file.rate / S.bucket;
    const a = Math.max(0, Math.floor(t0 * k)), b = Math.min(p.length, Math.max(a + 1, Math.ceil(t1 * k)));
    let m = 0; for (let i = a; i < b; i++) if (p[i] > m) m = p[i]; return m;
  }
  function inRegion(t) { for (const r of S.regions) if (t >= r.s && t <= r.e) return r; return null; }
  // Three ink tiers (DESIGN §A1.2): selected slice = accent, other slices = text-2, unsliced = wave-ink
  function inkAt(t, c) { if (S.ghost) return S.ghost.some(g => t >= g.s && t <= g.e) ? c.sl : c.ink; const r = inRegion(t); return !r ? c.ink : r.id === S.sel ? c.mark : c.sl; }
  function drawWave() {
    const cv = $('#waveCanvas'), { w, h } = sizeCanvas(cv), g = cv.getContext('2d'); g.clearRect(0, 0, w, h); if (!S.file) return;
    const ink = css('--wave-ink'), mark = css('--accent-mark'), c = { ink, mark, sl: css('--text-2') }, mid = h / 2, amp = h / 2 - 10 * (devicePixelRatio || 1);
    g.fillStyle = ink; g.globalAlpha = .35; g.fillRect(0, Math.round(mid), w, 1); g.globalAlpha = 1;
    const tPer = S.view.d / w;
    for (let x = 0; x < w; x++) {
      const t0 = S.view.s + x * tPer, p = peaksBetween(t0, t0 + tPer), y = Math.max(.5, p * amp);
      g.fillStyle = inkAt(t0 + tPer / 2, c); g.fillRect(x, mid - y, 1, y * 2);
    }
  }
  function drawOverview() {
    const cv = $('#ovCanvas'), { w, h } = sizeCanvas(cv), g = cv.getContext('2d'); g.clearRect(0, 0, w, h); if (!S.file) return;
    const f = S.file, ink = css('--wave-ink'), mark = css('--accent-mark'), c = { ink, mark, sl: css('--text-2') }, tPer = f.dur / w, mid = h / 2;
    for (const r of S.regions) { g.fillStyle = mark; g.globalAlpha = .10; g.fillRect(r.s / tPer, 0, Math.max(1, (r.e - r.s) / tPer), h); g.globalAlpha = 1; }
    for (let x = 0; x < w; x++) { const t0 = x * tPer, p = peaksBetween(t0, t0 + tPer), y = Math.max(.5, p * (h / 2 - 4)); g.fillStyle = inkAt(t0 + tPer / 2, c); g.fillRect(x, mid - y, 1, y * 2); }
    const v = $('#ovView'); v.style.left = (S.view.s / f.dur * 100) + '%'; v.style.width = Math.max(.6, S.view.d / f.dur * 100) + '%';
  }
  function niceStep(d, px) { const target = d / (px / 90); const steps = [0.01, 0.02, 0.05, 0.1, 0.2, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900]; return steps.find(s => s >= target) || 1800; }
  function drawRuler() {
    const c = $('#rulerCanvas'), { w, h, d } = sizeCanvas(c), g = c.getContext('2d'); g.clearRect(0, 0, w, h); if (!S.file) return;
    const step = niceStep(S.view.d, w / d), t3 = css('--text-3'), t2 = css('--text-2');
    g.font = `500 ${10 * d * Number(set('appearance.textScale') || 1)}px "JetBrains Mono", Consolas, monospace`; g.textBaseline = 'middle';
    for (let t = Math.ceil(S.view.s / step) * step; t <= S.view.s + S.view.d; t += step) {
      const x = Math.round(t2x(t) * d); g.fillStyle = t3; g.fillRect(x, h - 6 * d, d, 6 * d);
      const lbl = step < 1 ? fmtT(t).replace(/^00:/, '').replace(/0+$/, '').replace(/\.$/, '') : fmtT(t, false);
      g.fillStyle = t2; g.fillText(lbl, x + 4 * d, h / 2 - 2 * d);
      for (let k = 1; k < 5; k++) { const xs = Math.round(t2x(t + step * k / 5) * d); g.fillStyle = t3; g.globalAlpha = .5; g.fillRect(xs, h - 3 * d, d, 3 * d); g.globalAlpha = 1; }
    }
  }

  /* ---------- regions (DOM) ---------- */
  function sorted() { return [...S.regions].sort((a, b) => a.s - b.s); }
  // PLAN A2: {source}_SLICE_{NN}[_{name}].{ext} — NN by time order, renumbered live; a typed name is appended.
  const stemTail = (r, i, total = S.regions.length) => N.tail(i, total, r && r.label, S.fmt);
  function nameOf(r) { const i = sorted().indexOf(r) + 1; return N.sliceName(S.file.base, i, S.regions.length, r.label, S.fmt); }
  function renderRegions() {
    const host = $('#regions'); host.innerHTML = ''; host.classList.toggle('previewing', !!S.ghost); if (!S.file) return;
    const W = waveEl().clientWidth;
    sorted().forEach((r, i) => {
      const x0 = t2x(r.s), x1 = t2x(r.e); if (x1 < -8 || x0 > W + 8) return;
      const el = document.createElement('div'); el.className = 'rg' + (x1 - x0 < 30 ? ' narrow' : ''); el.style.left = x0 + 'px'; el.style.width = Math.max(2, x1 - x0) + 'px';
      el.tabIndex = -1; el.dataset.id = r.id; el.setAttribute('aria-selected', String(S.sel === r.id)); el.setAttribute('aria-label', `Slice ${i + 1}, ${fmtT(r.s)} to ${fmtT(r.e)}`);
      el.innerHTML = `<span class="tag">${i + 1}</span><span class="h l" data-edge="s"></span><span class="h r" data-edge="e"></span>`;
      host.appendChild(el);
    });
    if (S.ghost) for (const gr of S.ghost) { const x0 = t2x(gr.s), x1 = t2x(gr.e); if (x1 < 0 || x0 > W) continue; const el = document.createElement('div'); el.className = 'rg ghost'; el.style.left = x0 + 'px'; el.style.width = Math.max(2, x1 - x0) + 'px'; host.appendChild(el); }
    if (FX) FX.decorate();
  }
  function placePlayhead() {
    const ph = $('#playhead'); if (!S.file) { ph.style.display = 'none'; $('#readout').innerHTML = `00:00.000 <span class="of">/ 00:00.000</span>`; return; }
    const x = t2x(S.ph); ph.style.display = (x < 0 || x > waveEl().clientWidth) ? 'none' : 'block'; ph.style.left = x + 'px';
    $('#readout').innerHTML = `${fmtT(S.ph)} <span class="of">/ ${fmtT(S.file.dur)}</span>`;
  }

  /* ---------- panel ---------- */
  const ICON = (id, cls = '') => `<svg class="${cls}"><use href="#${id}"/></svg>`;
  const nameHtml = (r, i, total) => `<bdi>${esc(S.file.base)}_<b>${esc(stemTail(r, i, total))}</b></bdi>`;
  function renderPanel() {
    const list = $('#list');
    if (!S.file) { list.innerHTML = ''; $('#count').textContent = '0'; $('#clearAll').style.visibility = 'hidden'; $('#detail').style.display = 'none'; $('#export').innerHTML = ''; return; }
    const rs = S.ghost ? S.ghost : sorted(); $('#count').textContent = rs.length; $('#clearAll').style.visibility = rs.length && !S.exportState ? 'visible' : 'hidden';
    if (S.ghost) {
      list.innerHTML = rs.map((r, i) => `<div class="sl" role="option" aria-disabled="true"><span class="n">${i + 1}</span><span class="nm">${nameHtml(null, i + 1, rs.length)}</span><span class="len">${fmtLen(r.e - r.s)}</span><span class="tm">${fmtT(r.s)} → ${fmtT(r.e)}</span></div>`).join('');
      $('#clearAll').style.visibility = 'hidden'; renderDetail(); renderExport(); return;
    }
    if (!rs.length) {
      list.innerHTML = `<div class="p-empty">${ICON('i-scissors')}<h3>No slices yet</h3><p>Drag across the waveform to mark a slice, or let TAPE split on the quiet parts.</p>
        <button class="btn" id="emptySuggest">${ICON('i-wand')}Suggest slices</button><p style="font-size:var(--fs-caption);color:var(--text-3)">Or press <kbd>I</kbd> and <kbd>O</kbd> at the playhead.</p></div>`;
      $('#emptySuggest').onclick = openSuggest;
    } else {
      const ex = S.exportState && S.exportState.phase !== 'folder' ? S.exportState : null; // folder error: slices stay as they were
      list.innerHTML = rs.map((r, i) => {
        const st = ex ? ex.status[r.id] : null, stIco = st === 'ok' ? ICON('i-check-c', 'st ok') : st === 'bad' ? ICON('i-x-c', 'st bad') : st === 'run' ? '<span class="st run"></span>' : st === 'wait' ? ICON('i-dot', 'st wait') : '';
        return `<div class="sl${ex ? ' exp' : ''}" role="option" tabindex="${S.sel === r.id || (!S.sel && i === 0) ? 0 : -1}" data-id="${r.id}" aria-selected="${S.sel === r.id}">
          <span class="n">${i + 1}</span><span class="nm" title="${esc(nameOf(r))}">${nameHtml(r, i + 1)}</span><span class="len">${fmtLen(r.e - r.s)}</span>
          <span class="tm">${fmtT(r.s)} → ${fmtT(r.e)}</span>
          <span class="acts"><button tabindex="-1" data-act="play" aria-label="Play slice ${i + 1}" title="Play (Shift+Space)">${ICON('i-play')}</button><button tabindex="-1" data-act="del" aria-label="Delete slice ${i + 1}" title="Delete (Del)">${ICON('i-trash')}</button></span>${stIco}</div>`;
      }).join('');
    }
    if (FX) FX.decorate();
    renderDetail(); renderExport();
  }
  function renderDetail() {
    const d = $('#detail'), r = S.regions.find(x => x.id === S.sel);
    if (!r || S.exportState || S.ghost) { d.style.display = 'none'; d.innerHTML = ''; return; }
    // Don't rebuild while the user is typing in it (keeps focus + caret); values refresh on blur.
    // Focus is inside the detail for this same slice (typing, or Tab moving between its fields/buttons): don't rebuild it,
    // or the element focus just moved to is destroyed and focus drops to <body> (m5-accept run #2, tab order).
    if (d.contains(document.activeElement) && d.dataset.id === String(r.id)) { refreshDetailValues(r); return; }
    d.style.display = 'grid'; d.dataset.id = r.id; const i = sorted().indexOf(r) + 1;
    d.innerHTML = `
      <div class="fld name" data-k="label"><label for="f-label">Slice ${i} name <span style="color:var(--text-3);font-weight:400">· optional · F2</span></label><div class="num txt"><input id="f-label" value="${esc(r.label || '')}" placeholder="e.g. chorus" spellcheck="false" maxlength="80" aria-describedby="fe-label f-prev"></div>
        <div class="ferr" id="fe-label"></div><div class="fprev" id="f-prev" title="${esc(nameOf(r))}">${nameHtml(r, i)}</div></div>
      ${fld('s', 'Start', r.s)}${fld('e', 'End', r.e)}
      <div class="row2"><button class="btn" id="dPlay">${ICON('i-play')}Play slice</button><button class="btn ghost" id="dZoom">Zoom to slice</button><button class="ico-btn" id="dDel" style="margin-left:auto;color:var(--err)" aria-label="Delete slice (Del)" title="Delete slice (Del)">${ICON('i-trash', 'i')}</button></div>`;
    function fld(k, label, v) { return `<div class="fld" data-k="${k}"><label for="f-${k}">${label}</label><div class="num"><input id="f-${k}" value="${fmtT(v)}" spellcheck="false" aria-describedby="fe-${k}" title="↑/↓ nudges 10 ms · Shift 100 ms"><button data-nudge="-0.01" aria-label="${label} earlier 10 ms" tabindex="-1"><svg style="transform:rotate(180deg)"><use href="#i-up"/></svg></button><button data-nudge="0.01" aria-label="${label} later 10 ms" tabindex="-1"><svg><use href="#i-up"/></svg></button></div><div class="ferr" id="fe-${k}"></div></div>`; }
    $('#dPlay').onclick = () => playSlice(r); $('#dZoom').onclick = () => zoomTo(r); $('#dDel').onclick = () => delRegion(r.id);
    const nf = $('#detail .fld.name'), ni = $('#f-label');
    ni.addEventListener('input', () => {
      const v = ni.value, err = N.checkLabel(v); nf.classList.toggle('invalid', !!err); $('#fe-label').textContent = err || '';
      if (!err) $('#f-prev').innerHTML = nameHtml({ label: v.trim() }, i);
    });
    const commitName = () => {
      const v = ni.value.trim(); if (N.checkLabel(v) || v === (r.label || '')) return;
      snap(); log('info', 'rename', `slice ${i} name ${JSON.stringify(r.label || '')} -> ${JSON.stringify(v)}`); r.label = v; S.exported = false; renderAll(); pushDirty();
    };
    ni.addEventListener('change', commitName);
    ni.addEventListener('blur', () => setTimeout(renderPanel, 0));
    ni.addEventListener('keydown', e => {
      if (e.key === 'Enter') { commitName(); ni.blur(); }
      if (e.key === 'Escape') { ni.value = r.label || ''; ni.dispatchEvent(new Event('input')); ni.blur(); }
      e.stopPropagation();
    });
    $$('#detail .fld:not(.name)').forEach(f => {
      const k = f.dataset.k, inp = f.querySelector('input');
      const commit = v => { const ok = setEdge(r, k, v, true); if (!ok.ok) { f.classList.add('invalid'); f.querySelector('.ferr').textContent = ok.msg; } else { f.classList.remove('invalid'); } };
      inp.addEventListener('change', () => { const v = parseT(inp.value); if (v == null) { f.classList.add('invalid'); f.querySelector('.ferr').textContent = 'Use mm:ss.mmm, like 01:04.250.'; return; } commit(v); });
      inp.addEventListener('blur', () => setTimeout(() => { if (!f.classList.contains('invalid')) renderPanel(); }, 0));
      inp.addEventListener('keydown', e => {
        if (e.key === 'ArrowUp' || e.key === 'ArrowDown') { e.preventDefault(); commit(r[k] + (e.key === 'ArrowUp' ? 1 : -1) * (e.shiftKey ? 0.1 : 0.01)); inp.value = fmtT(r[k]); }
        if (e.key === 'Enter') inp.blur();
        if (e.key === 'Escape') { inp.value = fmtT(r[k]); f.classList.remove('invalid'); inp.blur(); }
        e.stopPropagation();
      });
      f.querySelectorAll('[data-nudge]').forEach(b => b.onclick = () => commit(r[k] + Number(b.dataset.nudge)));
    });
  }
  function refreshDetailValues(r) {
    for (const k of ['s', 'e']) { const inp = $('#f-' + k); if (inp && inp !== document.activeElement && !inp.closest('.fld').classList.contains('invalid')) inp.value = fmtT(r[k]); }
    const i = sorted().indexOf(r) + 1, lbl = $('#detail label[for="f-label"]'), prev = $('#f-prev');
    if (lbl && lbl.firstChild) lbl.firstChild.nodeValue = `Slice ${i} name `;
    if (prev && document.activeElement !== $('#f-label')) { prev.innerHTML = nameHtml(r, i); prev.title = nameOf(r); }
  }
  function parseT(s) { const m = String(s).trim().match(/^(?:(\d+):)?(\d+(?:\.\d+)?)$/); if (!m) return null; return (Number(m[1] || 0) * 60) + Number(m[2]); }

  function renderExport() {
    const ex = $('#export'), n = S.regions.length, st = S.exportState, f = S.file; if (!f) { ex.innerHTML = ''; return; }
    const folder = S.folderOverride || f.dir, folderShort = shortFolder(folder), sameDir = folder === f.dir;
    if (st && st.phase === 'run' && st.whole) { // D28 whole-file export with effects
      const p = Math.round((st.pct || 0) * 100);
      ex.innerHTML = `<div class="ex-msg">Rendering the whole file through its effects… <b class="pct">${p}%</b></div><div class="bar"><i style="width:${p}%"></i></div>
        <div class="ex-row"><span class="path">${fmtT(f.dur * (st.pct || 0), false)} of ${fmtT(f.dur, false)} · then saving as ${st.fmt.toUpperCase()}</span></div>
        <button class="btn block" id="exStop" ${st.stopping ? 'disabled' : ''}>${st.stopping ? 'Cancelling…' : 'Cancel'}</button>`;
      $('#exStop').onclick = () => { st.stopping = true; T.cancelExport(); renderExport(); }; return;
    }
    if (st && st.phase === 'run') {
      const done = Object.values(st.status).filter(v => v === 'ok').length, total = Object.keys(st.status).length;
      const cur = sorted().find(r => st.status[r.id] === 'run'), fx = cur && FX && FX.active(cur.fx);
      const frac = (done + (fx ? st.pct || 0 : 0)) / total;
      ex.innerHTML = `<div class="ex-msg">${fx ? `Rendering slice <b>${sorted().indexOf(cur) + 1}</b> of <b>${total}</b> through its effects, then saving as ${st.fmt.toUpperCase()}…` : `Saving slice <b>${Math.min(done + 1, total)}</b> of <b>${total}</b> as ${st.fmt.toUpperCase()}${st.fmt === 'mp3' ? ' · 320 kbps' : ''}…`}</div>
        <div class="bar"><i style="width:${frac * 100}%"></i></div><div class="ex-row"><span class="path" title="${esc(st.folder)}"><bdi>${esc(shortFolder(st.folder))}</bdi></span></div>
        <button class="btn block" id="exStop" ${st.stopping ? 'disabled' : ''}>${st.stopping ? 'Stopping after this slice…' : 'Stop after this slice'}</button>`;
      $('#exStop').onclick = () => { st.stopping = true; T.stopExport(); renderExport(); }; return;
    }
    if (st && st.phase === 'done' && st.whole) {
      const w = st.written[0];
      ex.innerHTML = `<div class="ex-msg ok">${ICON('i-check-c')}<div>Saved <span style="font-family:var(--font-mono);font-size:var(--fs-caption)">${esc(w ? baseName(w.path) : '')}</span> ${st.folder === f.dir ? 'next to the original' : `in ${esc(lastPart(st.folder))}`}. The original is untouched.</div></div>
        <div style="display:flex;gap:8px"><button class="btn primary" id="exShow" style="flex:1;justify-content:center">${ICON('i-folder')}Show in folder</button><button class="btn" id="exBack">Keep editing</button></div>`;
      $('#exShow').onclick = () => { if (w) T.reveal(w.path).then(ok => { if (!ok) toast('That file was moved or deleted', null, null, true); }); };
      $('#exBack').onclick = () => { S.exportState = null; renderAll(); }; return;
    }
    if (st && st.phase === 'done') {
      const where = esc(lastPart(st.folder));
      ex.innerHTML = `<div class="ex-msg ok">${ICON('i-check-c')}<div>Saved <b>${st.written.length} slice${st.written.length > 1 ? 's' : ''}</b> ${st.folder === f.dir ? 'next to the original in' : 'in'} <span style="font-family:var(--font-mono);font-size:var(--fs-caption)">${where}</span>. The original is untouched.</div></div>
        <div style="display:flex;gap:8px"><button class="btn primary" id="exShow" style="flex:1;justify-content:center">${ICON('i-folder')}Show in folder</button><button class="btn" id="exBack">Keep editing</button></div>`;
      $('#exShow').onclick = () => { const first = st.written.slice().sort((a, b) => a.index - b.index)[0]; if (first) T.reveal(first.path).then(ok => { if (!ok) toast('That file was moved or deleted', null, null, true); }); };
      $('#exBack').onclick = () => { S.exportState = null; renderAll(); }; return;
    }
    if (st && (st.phase === 'partial' || st.phase === 'stopped')) {
      const ok = Object.values(st.status).filter(v => v === 'ok').length, total = Object.keys(st.status).length;
      const msg = st.whole ? `The file with effects wasn't saved: ${esc(st.reasons.join('; ') || 'it was cancelled')}.${st.phase === 'partial' ? ' The original is untouched.' : ''}`
        : st.phase === 'stopped'
        ? `Stopped. Saved <b>${ok} of ${total}</b>; the rest weren't saved.`
        : `Saved <b>${ok} of ${total}</b>. Slice${st.failed.length > 1 ? 's' : ''} ${st.failed.join(' and ')} ${st.failed.length > 1 ? 'weren\'t' : 'wasn\'t'} saved: ${esc(st.reasons.join('; '))}.${st.reasons.includes('the drive ran out of space') ? ' Free some space, then try the rest.' : ''}`;
      ex.innerHTML = `<div class="ex-msg bad" style="display:flex;gap:8px">${ICON('i-alert')}<div>${msg}</div></div>
        <div style="display:flex;gap:8px"><button class="btn primary" id="exRest" style="flex:1;justify-content:center">${st.whole ? 'Try again' : st.phase === 'stopped' ? 'Save the rest' : 'Try the rest'}</button><button class="btn ghost" id="exBack">Back</button></div>
        ${st.details ? '<button class="btn ghost" id="exDet" style="justify-self:start;height:24px;font-size:var(--fs-caption)">Show details</button><div class="details" id="dRf"></div>' : ''}`;
      if (st.details) { $('#dRf').textContent = st.details; $('#exDet').onclick = function () { const on = $('#dRf').classList.toggle('on'); this.textContent = on ? 'Hide details' : 'Show details'; }; }
      $('#exRest').onclick = () => (st.whole ? runExport() : runExport(st.restIds, st.folder)); $('#exBack').onclick = () => { S.exportState = null; renderAll(); }; return;
    }
    if (st && st.phase === 'folder') {
      ex.innerHTML = `<div class="ov-card" role="alert"><div class="head"><svg><use href="#i-alert"/></svg><div><h3>Can't save to ${esc(lastPart(st.folder))}</h3>
        <p style="margin-top:4px">${st.missing ? 'TAPE can\'t find that folder. It may have been moved or renamed, or it\'s on a drive that isn\'t plugged in.' : 'Windows won\'t let TAPE write there.'} Your slices are still marked — nothing was lost.</p></div></div>
        <div class="actions"><button class="btn primary" id="efChoose">Choose folder…</button><button class="btn" id="efRetry">Try again</button><button class="btn ghost" id="efDetails">Show details</button></div>
        <div class="details" id="dEx"></div></div>`;
      $('#dEx').textContent = st.detail || '';
      $('#efChoose').onclick = async () => { const dir = await T.chooseFolder(f.dir); if (dir) { S.folderOverride = dir; runExport(st.ids, dir); } };
      $('#efRetry').onclick = () => runExport(st.ids, st.folder);
      $('#efDetails').onclick = function () { const on = $('#dEx').classList.toggle('on'); this.textContent = on ? 'Hide details' : 'Show details'; };
      return;
    }
    const fades = !!set('editor.edgeFades');
    const withFx = FX ? S.regions.filter(r => FX.active(r.fx)).length : 0, whole = !n && !!FX && FX.active(S.fileFx);
    ex.innerHTML = `<div class="ex-row"><span class="lbl">Format</span><div class="seg" id="fmtSeg" role="radiogroup" aria-label="Export format"><span class="thumb"></span><button role="radio" aria-checked="${S.fmt === 'wav'}" tabindex="${S.fmt === 'wav' ? 0 : -1}" data-f="wav">WAV</button><button role="radio" aria-checked="${S.fmt === 'mp3'}" tabindex="${S.fmt === 'mp3' ? 0 : -1}" data-f="mp3">MP3</button></div>
        <span class="kbps" title="${S.fmt === 'mp3' ? 'MP3, 320 kbps CBR' : `WAV, ${f.rate / 1000} kHz ${f.bits}-bit — same as the source, no re-encode`}">${S.fmt === 'mp3' ? '320 kbps' : 'as source'}</span></div>
      <div class="ex-row"><span class="lbl">Save to</span><span class="path" title="${sameDir ? 'Same folder as the original: ' : 'This export only: '}${esc(folder)}"><bdi>${esc(folderShort)}</bdi></span><button class="ico-btn" id="exFolder" style="width:26px;height:24px" aria-label="Change folder for this export" title="Change folder (this export only)">${ICON('i-folder', 'i')}</button></div>
      <div class="ex-row fade"><span class="lbl"></span><span class="note">${fades ? '5 ms edge fades' : 'No edge fades'} · <a id="fadeLink" tabindex="-1">Settings</a></span></div>
      ${whole ? `<div class="ex-row"><span class="lbl">Name</span><span class="outname" title="${esc(f.base)}_FX.${S.fmt}"><bdi>${esc(f.base)}_<b>FX.${S.fmt}</b></bdi></span></div>` : ''}
      <button class="btn primary block" id="exGo" ${n || whole ? '' : 'disabled'} title="Export (Ctrl+E)">${n ? `Export ${n} slice${n > 1 ? 's' : ''}${withFx ? ` · ${withFx} with effects` : ''}` : whole ? 'Export with effects' : 'Mark a slice to export'}</button>`;
    placeThumb();
    $$('#fmtSeg button').forEach(b => b.onclick = () => { S.fmt = b.dataset.f; log('debug', 'export', `format ${S.fmt}`); renderAll(); $(`#fmtSeg [data-f="${S.fmt}"]`).focus(); });
    $('#fmtSeg').onkeydown = e => { if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key)) { e.preventDefault(); e.stopPropagation(); $(`#fmtSeg [data-f="${S.fmt === 'wav' ? 'mp3' : 'wav'}"]`).click(); } };
    $('#exFolder').onclick = async () => { const dir = await T.chooseFolder(folder); if (dir) { S.folderOverride = dir === f.dir ? null : dir; renderExport(); } };
    $('#fadeLink').onclick = () => T.openSettings();
    $('#exGo').onclick = () => runExport();
  }
  function placeThumb() { const seg = $('#fmtSeg'); if (!seg) return; const b = seg.querySelector('[aria-checked="true"]'), t = seg.querySelector('.thumb'); t.style.width = b.offsetWidth + 'px'; t.style.transform = `translateX(${b.offsetLeft - 2}px)`; }
  function renderStatus() {
    const f = S.file, s = $('#status'); if (!f) { s.innerHTML = '<span class="hint">Open a recording to start · <span class="kbd">Ctrl</span>+<span class="kbd">O</span></span>'; return; }
    const r = S.regions.find(x => x.id === S.sel);
    s.innerHTML = `<span>${f.rate / 1000} kHz · ${f.bits}-bit${f.float ? ' float' : ''} · ${f.ch === 2 ? 'stereo' : f.ch === 1 ? 'mono' : f.ch + ' ch'} · ${esc(f.fmtLabel)}</span><span>${fmtT(f.dur)}</span><span>${f.size}</span>${r ? `<span style="color:var(--text-2)">slice ${sorted().indexOf(r) + 1}: ${fmtLen(r.e - r.s)}${FX ? FX.statusTail(r) : ''}</span>` : !S.regions.length && FX && FX.statusTail(null) ? `<span style="color:var(--text-2)">whole file${FX.statusTail(null)}</span>` : ''}
      <span class="hint"></span>`;
    // hint = whole segments only: drop trailing ones until the status bar fits (no keycap cut mid-word at 820 px)
    const segs = S.regions.length ? [...(set('editor.clickToPlay') ? ['Click a slice to hear it'] : []), 'Drag edges to adjust', '<span class="kbd">Shift</span>+<span class="kbd">Space</span> plays the slice', '<span class="kbd">Del</span> removes it'] : ['Drag across the waveform to make a slice'];
    const h = s.querySelector('.hint');
    for (let k = segs.length; k >= 0; k--) { h.innerHTML = segs.slice(0, k).join(' · '); if (s.scrollWidth <= s.clientWidth + 1 && h.scrollWidth <= h.clientWidth + 1) break; }
  }
  function renderAll() {
    const has = !!S.file; drawWave(); drawOverview(); drawRuler(); renderRegions(); placePlayhead(); renderPanel(); renderStatus();
    $('#zLbl').textContent = has ? (S.view.d >= S.file.dur - 1e-6 ? 'Fit' : `${(S.file.dur / S.view.d).toFixed(S.file.dur / S.view.d < 10 ? 1 : 0)}×`) : 'Fit';
    $('#btnUndo').disabled = !has || !S.undo.length; $('#dirty').style.display = (S.regions.length || (FX && FX.active(S.fileFx))) && !S.exported ? 'block' : 'none';
    if (FX) FX.render();
  }
  function enable(on) { $('#toolbar').querySelectorAll('button:not(#btnOpen)').forEach(b => b.disabled = !on); if (on) $('#btnUndo').disabled = !S.undo.length; }

  /** Tell main how many slices would be lost on close (A1.6 close prompt). */
  let lastDirty = -1;
  /** Unexported work for the close prompt: the slices, or — no slices — a whole-file chain with effects (D28; M9 gap closed in M13). */
  function pushDirty() {
    const whole = !!S.file && !S.exported && !S.regions.length && !!FX && FX.active(S.fileFx), n = S.file && !S.exported ? (S.regions.length || (whole ? 1 : 0)) : 0, key = `${n}${whole ? 'w' : ''}`;
    if (key !== lastDirty) { lastDirty = key; T.dirty(n, whole); }
  }

  /* ---------- edits (with session undo) ---------- */
  // Session undo (200 steps). Effect chains ride along: per slice on r.fx, whole file on S.fileFx (A3.3 Undo).
  const undoState = () => JSON.stringify({ r: S.regions, sel: S.sel, fx: S.fileFx });
  function restoreState(o) { S.regions = o.r; S.sel = o.sel; S.fileFx = o.fx === undefined ? S.fileFx : o.fx; S.exported = false; if (FX) FX.pushChains(); }
  function snap() { S.undo.push(undoState()); if (S.undo.length > 200) S.undo.shift(); S.redo = []; }
  function undo() { if (!S.undo.length || S.exportState) return; S.redo.push(undoState()); restoreState(JSON.parse(S.undo.pop())); renderAll(); if (FX) FX.render(true); pushDirty(); toast('Undone'); log('debug', 'undo', `undo -> ${S.regions.length} slices`); }
  function redo() { if (!S.redo.length || S.exportState) return; S.undo.push(undoState()); restoreState(JSON.parse(S.redo.pop())); renderAll(); if (FX) FX.render(true); pushDirty(); log('debug', 'undo', `redo -> ${S.regions.length} slices`); }
  function neighbors(r, self = r) { const rs = sorted().filter(x => x !== self); let lo = 0, hi = S.file.dur; for (const x of rs) { if (x.e <= r.s + 1e-9) lo = Math.max(lo, x.e); if (x.s >= r.e - 1e-9) hi = Math.min(hi, x.s); } return { lo, hi }; }
  function setEdge(r, k, v, withUndo) {
    const { lo, hi } = neighbors(r);
    if (k === 's') { if (v < lo - 1e-9) return { ok: false, msg: v < 0 ? 'Start can\'t be before 00:00.000.' : `Starts inside slice ${sorted().indexOf(r)}. Earliest is ${fmtT(lo)}.` }; if (v > r.e - MIN_LEN + 1e-9) return { ok: false, msg: 'Start must be at least 50 ms before End.' }; }
    else { if (v > hi + 1e-9) return { ok: false, msg: v > S.file.dur ? `The file ends at ${fmtT(S.file.dur)}.` : `Runs into the next slice. Latest is ${fmtT(hi)}.` }; if (v < r.s + MIN_LEN - 1e-9) return { ok: false, msg: 'End must be at least 50 ms after Start.' }; }
    if (withUndo) snap(); r[k] = Math.round(v * 1000) / 1000; S.exported = false; renderAll(); pushDirty(); return { ok: true };
  }
  function addRegion(s, e) { snap(); const r = { id: S.nextId++, s, e }; S.regions.push(r); S.sel = r.id; S.exported = false; renderAll(); pushDirty(); log('info', 'slice', `slice added ${fmtT(s)}–${fmtT(e)} (I/O)`); return r; }
  function delRegion(id) {
    const r = S.regions.find(x => x.id === id); if (!r || S.exportState) return; snap(); const i = sorted().indexOf(r) + 1;
    S.regions = S.regions.filter(x => x.id !== id); if (S.sel === id) S.sel = null; S.exported = false; renderAll(); pushDirty();
    log('info', 'slice', `slice ${i} deleted (${fmtT(r.s)}–${fmtT(r.e)})`); toast(`Slice ${i} deleted`, 'Undo', undo);
  }
  function select(id, focusList) { S.sel = id; renderAll(); if (focusList) $(`.sl[data-id="${id}"]`)?.focus(); const r = S.regions.find(x => x.id === id); if (r && (r.e < S.view.s || r.s > S.view.s + S.view.d)) zoomTo(r, true); }
  function zoomTo(r, keepZoom) { const len = r.e - r.s; if (!keepZoom) S.view.d = Math.max(0.25, len * 1.3); S.view.s = r.s - (S.view.d - len) / 2; clampView(); renderAll(); }

  /* ---------- pointer on waveform ---------- */
  let drag = null;
  $('#wave').addEventListener('pointerdown', e => {
    if (!S.file || S.exportState || e.button !== 0) return; const rect = waveEl().getBoundingClientRect(), x = e.clientX - rect.left, t = x2t(x);
    const rgEl = e.target.closest('.rg'), edge = e.target.dataset.edge;
    if (rgEl && !rgEl.classList.contains('ghost')) {
      const r = S.regions.find(q => q.id === Number(rgEl.dataset.id)); S.sel = r.id; snap();
      drag = edge ? { kind: 'edge', r, k: edge, orig: r[edge] } : { kind: 'move', r, off: t - r.s, len: r.e - r.s, moved: false, x0: x };
    } else {
      if (S.ghost || inRegion(t)) return;
      drag = { kind: 'new', t0: t, x0: x, r: null };
    }
    waveEl().setPointerCapture(e.pointerId); renderAll();
  });
  $('#wave').addEventListener('pointermove', e => {
    if (!S.file) return; const rect = waveEl().getBoundingClientRect(), x = e.clientX - rect.left, t = Math.min(S.file.dur, Math.max(0, x2t(x)));
    const hl = $('#hoverline'); hl.style.display = 'block'; hl.style.left = x + 'px'; hl.querySelector('span').textContent = fmtT(t);
    if (!drag) return;
    if (drag.kind === 'new') {
      if (!drag.r && Math.abs(x - drag.x0) < 4) return;
      if (!drag.r) { drag.r = { id: S.nextId++, s: drag.t0, e: drag.t0 + MIN_LEN }; snap(); S.regions.push(drag.r); S.sel = drag.r.id; }
      const { lo, hi } = neighbors({ s: drag.t0, e: drag.t0 }, drag.r);
      const a = Math.max(lo, Math.min(drag.t0, t)), b = Math.min(hi, Math.max(drag.t0, t)); drag.r.s = a; drag.r.e = Math.min(hi, Math.max(a + MIN_LEN, b));
    } else if (drag.kind === 'edge') {
      const { lo, hi } = neighbors(drag.r);
      if (drag.k === 's') drag.r.s = Math.max(lo, Math.min(t, drag.r.e - MIN_LEN)); else drag.r.e = Math.min(hi, Math.max(t, drag.r.s + MIN_LEN));
    } else if (drag.kind === 'move') {
      if (Math.abs(x - drag.x0) > 3) drag.moved = true; if (!drag.moved) return;
      const { lo, hi } = neighbors(drag.r); let s = t - drag.off; s = Math.max(lo, Math.min(hi - drag.len, s)); drag.r.s = s; drag.r.e = s + drag.len;
    }
    S.exported = false; renderAll();
  });
  $('#wave').addEventListener('pointerleave', () => { $('#hoverline').style.display = 'none'; });
  const endDrag = () => {
    if (!drag) return;
    if (drag.kind === 'new' && !drag.r) { S.ph = drag.t0; S.sel = null; seekPlaying(S.ph); }
    if (drag.kind === 'move' && !drag.moved) { S.undo.pop(); clickPreview(drag.r); }
    if (drag.kind === 'edge' && drag.r[drag.k] === drag.orig) S.undo.pop();
    if (drag.r) {
      drag.r.s = Math.round(drag.r.s * 1000) / 1000; drag.r.e = Math.round(drag.r.e * 1000) / 1000;
      if (drag.kind === 'new' || drag.moved || (drag.kind === 'edge' && drag.r[drag.k] !== drag.orig)) log('info', 'slice', `${drag.kind === 'new' ? 'slice drawn' : drag.kind === 'edge' ? 'edge dragged' : 'slice moved'}: ${fmtT(drag.r.s)}–${fmtT(drag.r.e)}`);
    }
    drag = null; renderAll(); pushDirty();
  };
  $('#wave').addEventListener('pointerup', endDrag);
  $('#wave').addEventListener('pointercancel', endDrag);
  $('#wave').addEventListener('wheel', e => {
    if (!S.file) return; e.preventDefault(); const rect = waveEl().getBoundingClientRect();
    if (e.ctrlKey) zoomAt(e.deltaY > 0 ? 1.25 : 0.8, x2t(e.clientX - rect.left)); else { S.view.s += (e.deltaY + e.deltaX) / rect.width * S.view.d; clampView(); renderAll(); }
  }, { passive: false });
  $('#ruler').addEventListener('pointerdown', e => { if (!S.file) return; const rect = $('#ruler').getBoundingClientRect(); S.ph = Math.max(0, Math.min(S.file.dur, x2t(e.clientX - rect.left))); seekPlaying(S.ph); placePlayhead(); });
  // overview: click jumps, drag frame pans
  let ovDrag = null;
  $('#overview').addEventListener('pointerdown', e => {
    if (!S.file) return; const rect = $('#overview').getBoundingClientRect(), t = (e.clientX - rect.left) / rect.width * S.file.dur;
    if (!e.target.closest('#ovView')) { S.view.s = t - S.view.d / 2; clampView(); renderAll(); } ovDrag = { x: e.clientX, s: S.view.s }; $('#overview').setPointerCapture(e.pointerId);
  });
  $('#overview').addEventListener('pointermove', e => { if (!ovDrag) return; const rect = $('#overview').getBoundingClientRect(); S.view.s = ovDrag.s + (e.clientX - ovDrag.x) / rect.width * S.file.dur; clampView(); renderAll(); });
  $('#overview').addEventListener('pointerup', () => ovDrag = null);
  // splitter
  let spDrag = null, panelSave = 0;
  $('#splitter').addEventListener('pointerdown', e => { spDrag = { x: e.clientX, w: parseInt(css('--panel-w')) }; $('#splitter').classList.add('drag'); $('#splitter').setPointerCapture(e.pointerId); });
  $('#splitter').addEventListener('pointermove', e => { if (!spDrag) return; setPanelW(spDrag.w - (e.clientX - spDrag.x)); });
  $('#splitter').addEventListener('pointerup', () => { spDrag = null; $('#splitter').classList.remove('drag'); });
  $('#splitter').addEventListener('keydown', e => { if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') { e.preventDefault(); setPanelW(parseInt(css('--panel-w')) + (e.key === 'ArrowLeft' ? 20 : -20)); } });
  function setPanelW(w) {
    w = Math.round(Math.max(240, Math.min(420, w)));
    $('#win').style.setProperty('--panel-w', w + 'px'); requestAnimationFrame(renderAll);
    clearTimeout(panelSave); panelSave = setTimeout(() => T.set('editor.panelWidth', w), 400);
  }

  /* ---------- list interactions ---------- */
  $('#list').addEventListener('click', e => {
    const row = e.target.closest('.sl'); if (!row || S.exportState || !row.dataset.id) return; const id = Number(row.dataset.id), act = e.target.closest('[data-act]')?.dataset.act;
    if (act === 'del') return delRegion(id); if (act === 'play') { select(id); return playSlice(S.regions.find(r => r.id === id)); } select(id, true);
    clickPreview(S.regions.find(r => r.id === id));
  });
  $('#list').addEventListener('dblclick', e => { const row = e.target.closest('.sl'); if (row && row.dataset.id && !S.exportState) { select(Number(row.dataset.id)); setTimeout(() => $('#f-label')?.focus(), 0); } });
  $('#list').addEventListener('keydown', e => {
    const rs = sorted(); if (!rs.length || S.ghost) return; let i = rs.findIndex(r => r.id === S.sel);
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); i = Math.max(0, Math.min(rs.length - 1, i + (e.key === 'ArrowDown' ? 1 : -1))); select(rs[i].id, true); }
  });
  $('#clearAll').onclick = () => { if (!S.regions.length || S.exportState) return; snap(); const n = S.regions.length; S.regions = []; S.sel = null; S.exported = false; renderAll(); pushDirty(); log('info', 'slice', `cleared ${n} slices`); toast(`Cleared ${n} slices`, 'Undo', undo); };

  /* ---------- playback ----------
   * Through the effects engine (fx-bar.mjs -> fx-engine.mjs): each slice through its own chain, gaps dry (A3.3).
   * Fallback, only when the engine can't run: <audio> on tape-media:// (the A1 path), dry. */
  const player = $('#player');
  let raf = 0, lastDraw = 0, playErrShown = false, playSeq = 0;
  function setPlayIcon() { $('#btnPlay').innerHTML = `<svg><use href="#${S.play ? 'i-pause' : 'i-play'}"/></svg>`; $('#btnPlay').setAttribute('aria-label', S.play ? 'Pause (Space)' : 'Play (Space)'); }
  /** slice = this is a Play slice (loops while tuning, D24). */
  function play(from, end, slice) {
    if (!S.file) return;
    if (from != null) S.ph = from;
    S.playEnd = end ?? null; S.playStart = from ?? S.ph; S.playSlice = !!slice;
    const seq = ++playSeq;
    if (FX && FX.state.state !== 'engine') {
      if (S.play && !S.viaFx) player.pause();
      S.viaFx = true; S.play = true; setPlayIcon(); cancelAnimationFrame(raf); raf = requestAnimationFrame(tick);
      FX.play(S.ph, S.playEnd, !!slice).then(ok => { if (!ok && seq === playSeq && S.play) { log('warn', 'play', 'effects engine unavailable -> <audio> fallback (dry)'); audioPlay(); } });
      return;
    }
    audioPlay();
  }
  function audioPlay() {
    if (S.viaFx && FX) FX.stop();
    S.viaFx = false;
    if (!player.getAttribute('src') && S.fileUrl) { player.src = S.fileUrl; player.load(); }
    seekTo(S.ph);
    // Not loaded yet (first play right after opening): seek once the file's length is known.
    if (player.readyState < 1) player.addEventListener('loadedmetadata', () => seekTo(S.playStart), { once: true });
    S.play = true; setPlayIcon(); cancelAnimationFrame(raf); raf = requestAnimationFrame(tick);
    player.play().catch(err => { log('warn', 'play', `play() refused: ${err && err.message}`); playFailed(); });
  }
  function seekTo(t) { try { player.currentTime = t; } catch (e) { log('warn', 'play', `seek to ${t} failed: ${e.message}`); } }
  function stop() { if (!S.play) return; S.play = false; playSeq++; if (S.viaFx && FX) FX.stop(); else player.pause(); cancelAnimationFrame(raf); setPlayIcon(); }
  /** A seek while playing: the engine restarts at t (E14 cold start); <audio> just jumps. */
  function seekPlaying(t) { if (!S.play) return; S.playEnd = null; if (S.viaFx) play(t); else seekTo(t); }
  /** Effects engine finished a (non-loop) program. */
  function onPlayDone() { if (!S.play || !S.viaFx) return; S.play = false; cancelAnimationFrame(raf); setPlayIcon(); S.ph = S.playEnd != null ? S.playStart : S.file.dur; placePlayhead(); }
  function onPlayFailed() { if (!S.viaFx) return; S.play = false; cancelAnimationFrame(raf); setPlayIcon(); placePlayhead(); toast('TAPE couldn\'t play through the effects. The effects bar says what happened.', null, null, true); }
  function tick(now) {
    if (!S.play) return;
    if (S.viaFx) {
      const p = FX.position(); if (p != null) S.ph = Math.min(S.file.dur, p);
      if (S.ph > S.view.s + S.view.d || S.ph < S.view.s - 0.05) { S.view.s = S.ph; clampView(); renderAll(); }
      if (!reduce || now - lastDraw > 250) { lastDraw = now; placePlayhead(); FX.frame(); }
      raf = requestAnimationFrame(tick); return;
    }
    // A slice preview must start inside the slice. If the seek hasn't landed yet, wait for it instead of showing 0:00.
    if (S.playEnd != null && player.currentTime + 0.05 < S.playStart) { if (player.seeking === false) seekTo(S.playStart); raf = requestAnimationFrame(tick); return; }
    S.ph = player.currentTime;
    const end = S.playEnd ?? S.file.dur;
    if (S.ph >= end - 0.002 || player.ended) {
      stop(); S.ph = S.playEnd != null ? S.playStart : Math.min(S.file.dur, S.ph); placePlayhead(); return;
    }
    if (S.ph > S.view.s + S.view.d) { S.view.s = S.ph; clampView(); renderAll(); }
    if (!reduce || now - lastDraw > 250) { lastDraw = now; placePlayhead(); } // reduced motion: 4 fps playhead
    raf = requestAnimationFrame(tick);
  }
  function playFailed() {
    stop();
    if (!playErrShown) { playErrShown = true; toast('TAPE couldn\'t play this file here. Slicing and export still work.', null, null, true); }
  }
  player.addEventListener('error', () => { const e = player.error; if (!player.getAttribute('src')) return; log('error', 'play', `audio element error ${e && e.code}: ${e && e.message}`); playFailed(); });
  /** Grant 2026-11-18: clicking a slice (waveform or list) previews it; clicking the playing slice again stops it. */
  function clickPreview(r) {
    if (!r || !set('editor.clickToPlay') || S.exportState || S.ghost) return;
    if (S.play && S.playEnd === r.e && S.playStart === r.s) { stop(); S.ph = r.s; placePlayhead(); log('debug', 'play', 'slice click -> stop preview'); return; }
    log('debug', 'play', `slice click -> preview ${fmtT(r.s)}–${fmtT(r.e)}`);
    playSlice(r);
  }
  function playSlice(r) { if (!r) return; if (r.s < S.view.s || r.e > S.view.s + S.view.d) zoomTo(r, r.e - r.s < S.view.d); play(r.s, r.e, true); }
  $('#btnPlay').onclick = () => (S.play ? stop() : play(S.ph >= (S.file?.dur ?? 0) - 0.01 ? 0 : null));
  $('#btnPlaySl').onclick = () => playSlice(S.regions.find(r => r.id === S.sel) || sorted()[0]);
  $('#zIn').onclick = () => zoomAt(0.5, S.play ? S.ph : undefined); $('#zOut').onclick = () => zoomAt(2); $('#zFit').onclick = () => { if (!S.file) return; S.view = { s: 0, d: S.file.dur }; renderAll(); };
  $('#btnUndo').onclick = undo;
  $('#btnPanel').onclick = togglePanel;
  function togglePanel() {
    const off = $('#win').classList.toggle('panel-off'); $('#btnPanel').setAttribute('aria-pressed', String(!off));
    T.set('editor.panelOpen', !off); setTimeout(renderAll, reduce ? 0 : 440);
  }

  /* ---------- suggest ---------- */
  function openSuggest() {
    if (!S.file || S.exportState) return; closePops(); if ($('#win').classList.contains('panel-off')) togglePanel();
    $('#thr').value = set('editor.suggestThreshold'); $('#gap').value = set('editor.suggestGap');
    $('#panel').classList.add('suggesting'); $('#sugPop').classList.add('on'); $('#btnSuggest').setAttribute('aria-pressed', 'true'); $('#thrTop').classList.add('on'); $('#thrBot').classList.add('on');
    updSuggest(); setTimeout(() => $('#thr').focus(), 30);
    log('info', 'suggest', 'Suggest opened');
  }
  function updSuggest() {
    const thr = Number($('#thr').value), gap = Number($('#gap').value);
    $('#thrVal').textContent = `${thr < 0 ? '−' : ''}${Math.abs(thr)} dBFS`; $('#gapVal').textContent = `${gap.toFixed(1)} s`;
    $('#thr').style.setProperty('--fill', ((thr + 70) / 40 * 100) + '%'); $('#gap').style.setProperty('--fill', ((gap - 0.2) / 4.8 * 100) + '%');
    S.ghost = SG.suggest(S.blocks, S.bd, S.file.dur, thr, gap); const n = S.ghost.length, had = S.regions.length;
    $('#found').innerHTML = `<div>Finds <b>${n}</b> slice${n === 1 ? '' : 's'}${n ? `, ${fmtLen(Math.min(...S.ghost.map(r => r.e - r.s)))} to ${fmtLen(Math.max(...S.ghost.map(r => r.e - r.s)))}` : ' — try a lower threshold'}.${had ? `<span class="warnline">Replaces your ${had} slice${had > 1 ? 's' : ''}. Ctrl+Z brings them back.</span>` : ''}</div>`;
    $('#sugApply').disabled = !n;
    const h = waveEl().clientHeight, amp = h / 2 - 10, y = Math.pow(10, thr / 20) * amp; $('#thrTop').style.top = (h / 2 - Math.max(1, y)) + 'px'; $('#thrBot').style.top = (h / 2 + Math.max(1, y)) + 'px'; $('#thrLbl').textContent = $('#thrVal').textContent;
    renderAll();
  }
  function closeSuggest(apply) {
    if (apply && S.ghost?.length) {
      snap(); S.regions = S.ghost.map(r => ({ id: S.nextId++, s: r.s, e: r.e })); S.sel = sorted()[0].id; S.exported = false;
      log('info', 'suggest', `applied ${S.regions.length} slices at ${$('#thr').value} dBFS / ${$('#gap').value} s: ${JSON.stringify(S.regions.map(r => [r.s, r.e]))}`);
      toast(`${S.regions.length} slices suggested`, 'Undo', undo);
    }
    S.ghost = null; $('#panel').classList.remove('suggesting'); $('#btnSuggest').removeAttribute('aria-pressed'); $('#sugPop').classList.remove('on'); $('#thrTop').classList.remove('on'); $('#thrBot').classList.remove('on'); renderAll(); pushDirty();
  }
  $('#thr').oninput = updSuggest; $('#gap').oninput = updSuggest;
  $('#btnSuggest').onclick = () => ($('#panel').classList.contains('suggesting') ? closeSuggest(false) : openSuggest());
  $('#sugCancel').onclick = () => closeSuggest(false); $('#sugApply').onclick = () => closeSuggest(true);

  /* ---------- export ---------- */
  async function runExport(onlyIds, folder) {
    if (!S.file || (S.exportState && S.exportState.phase === 'run')) return;
    const whole = !S.regions.length && !!FX && FX.active(S.fileFx); // D28: no slices + effects = the whole file, {source}_FX
    if (!S.regions.length && !whole) return;
    closePops(); stop(); if (FX) FX.closePresets();
    const rs = sorted(), ids = whole ? ['file'] : onlyIds || rs.map(r => r.id);
    const st = { phase: 'run', status: {}, failed: [], reasons: [], written: [], ids, fmt: S.fmt, folder: folder || S.folderOverride || S.file.dir, whole, pct: 0 };
    if (whole) st.status.file = 'wait';
    const prev = onlyIds && S.exportState ? S.exportState : null;
    rs.forEach(r => { st.status[r.id] = ids.includes(r.id) ? 'wait' : 'ok'; });
    if (prev) st.written = prev.written.filter(w => !ids.includes(w.id));
    S.exportState = st; S.sel = null; renderAll();
    const slices = whole ? [{ id: 'file', s: 0, e: S.file.dur, label: '', index: 1, whole: true, chain: S.fileFx.c }]
      : rs.filter(r => ids.includes(r.id)).map(r => ({ id: r.id, s: r.s, e: r.e, label: r.label || '', index: rs.indexOf(r) + 1, chain: FX && FX.active(r.fx) ? r.fx.c : null }));
    log('info', 'export', whole ? `Export pressed: whole file with effects as ${S.fmt} to ${st.folder}` : `Export pressed: ${slices.length} of ${rs.length} slices (${slices.filter(x => x.chain).length} with effects) as ${S.fmt} to ${st.folder}`);
    const res = await T.exportSlices({ slices, total: whole ? 1 : rs.length, fmt: S.fmt, folder: st.folder });
    if (!res.ok) {
      log('warn', 'export', `export refused: ${res.code}`);
      S.exportState = null; S.closeAfter = false; renderAll();
      toast(res.human || 'Export didn\'t start. Show details is in Settings › Logging.', null, null, true);
      return;
    }
    st.written.push(...res.written);
    if (res.folderError) { st.phase = 'folder'; st.detail = res.folderDetail; st.missing = ['ENOENT', 'ENOTDIR'].includes(res.folderError.code); S.closeAfter = false; }
    else if (res.failed.length) {
      st.phase = 'partial'; st.failed = res.failed.map(f => f.index); st.reasons = [...new Set(res.failed.map(f => f.human))];
      st.restIds = res.failed.map(f => f.id).concat(rs.filter(r => st.status[r.id] === 'wait').map(r => r.id)); S.closeAfter = false;
      st.details = res.failed.filter(f => f.detail).map(f => `${f.id === 'file' ? 'whole file' : `slice ${f.index}`}: ${f.detail}`).join('\n') + `\nsee app.log session ${S.session}`;
      const rf = res.failed.find(f => f.code === 'render_failed'); // D35: the fix on screen
      if (rf && FX) setTimeout(() => FX.showFailure(rf.id, rf.stage), 0);
    } else if (res.stopped && whole) {
      S.exportState = null; renderAll(); pushDirty(); toast('Cancelled — nothing was saved'); return;
    } else if (res.stopped) {
      st.phase = 'stopped'; st.restIds = rs.filter(r => st.status[r.id] !== 'ok').map(r => r.id);
    } else {
      st.phase = 'done'; S.exported = true;
      toast(`Saved ${st.written.length} slice${st.written.length > 1 ? 's' : ''}`);
    }
    if (st.phase !== 'folder' && st.phase !== 'done') rs.forEach(r => { if (st.status[r.id] === 'wait' || st.status[r.id] === 'run') st.status[r.id] = 'wait'; });
    renderAll(); pushDirty();
    if (S.closeAfter && st.phase === 'done') T.closeNow();
  }
  T.onExport(m => {
    const st = S.exportState; if (!st || st.status[m.id] === undefined) return;
    const was = st.status[m.id]; st.status[m.id] = m.status;
    if (m.pct != null) { st.pct = m.pct; if (FX) FX.onRenderProgress(m.pct); if (was === 'run') { renderExport(); return; } }
    else if (m.status === 'run') { st.pct = 0; if (FX) FX.onRenderProgress(0); }
    renderPanel(); if (FX) FX.render();
  });
  T.onExportThenClose(() => { S.closeAfter = true; runExport(); });

  /* ---------- library / open ---------- */
  function dateLabel(ms) {
    const d = new Date(ms), now = new Date(), t = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
    const day = x => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
    const diff = Math.round((day(now) - day(d)) / 86400000);
    if (diff === 0) return `Today ${t}`; if (diff === 1) return `Yesterday ${t}`;
    return d.toLocaleDateString([], { month: 'short', day: 'numeric', year: d.getFullYear() === now.getFullYear() ? undefined : 'numeric' });
  }
  const durLabel = s => (s == null ? '—' : `${Math.floor(s / 60)}:${(s % 60).toFixed(1).padStart(4, '0')}`);
  function fileRows(host, compact) {
    const items = S.lib.items;
    if (!items.length) {
      host.innerHTML = `<div class="empty-lib">${S.lib.error === 'missing' ? `${esc(shortFolder(S.lib.folder))} doesn't exist yet. Record something first, or import a WAV or MP3.` : S.lib.error ? `TAPE can't read ${esc(shortFolder(S.lib.folder))}. Import a WAV or MP3 instead.` : `No recordings in ${esc(shortFolder(S.lib.folder))} yet. Record something, or import a WAV or MP3.`}</div>`;
      return;
    }
    host.innerHTML = items.map((it, i) => `<button class="fr" role="option" data-i="${i}">${ICON('i-wav')}<span class="fn" title="${esc(it.path)}">${esc(it.name)}</span><span class="du${it.fmt === 'MP3' && it.seconds != null ? ' est' : ''}">${durLabel(it.seconds)}</span>${compact ? '' : `<span class="dt">${esc(dateLabel(it.mtime))}</span>`}<span class="fx">${it.fmt}</span></button>`).join('');
    host.querySelectorAll('.fr').forEach(b => b.onclick = () => { closePops(); openPath(items[Number(b.dataset.i)].path); });
    host.onkeydown = e => {
      const rows = [...host.querySelectorAll('.fr')], i = rows.indexOf(document.activeElement);
      if (i < 0 || !['ArrowDown', 'ArrowUp'].includes(e.key)) return;
      e.preventDefault(); e.stopPropagation(); rows[Math.max(0, Math.min(rows.length - 1, i + (e.key === 'ArrowDown' ? 1 : -1)))].focus();
    };
  }
  async function loadLibrary() {
    S.lib = await T.library();
    const n = S.lib.total || 0;
    $('#libFoot').textContent = `${shortFolder(S.lib.folder)} · ${n} recording${n === 1 ? '' : 's'}`;
    $('#popFoot').textContent = shortFolder(S.lib.folder);
    fileRows($('#libFiles')); fileRows($('#popFiles'), true);
  }
  async function showLibrary() { await loadLibrary(); overlay('ovLib'); enable(false); setTimeout(() => ($('#libFiles .fr') || $('#libImport')).focus(), 30); }
  async function importFile() { closePops(); const p = await T.chooseImport(); if (p) openPath(p); }
  $('#btnOpen').onclick = async () => {
    if (!S.file) { showLibrary(); return; }
    const on = $('#openPop').classList.contains('on'); closePops();
    if (!on) { await loadLibrary(); $('#openPop').classList.add('on'); ($('#popFiles .fr') || $('#popImport')).focus(); }
  };
  $('#libImport').onclick = importFile; $('#popImport').onclick = importFile;
  $('#errOpenOther').onclick = () => showLibrary();
  $('#loadCancel').onclick = () => { log('info', 'open', 'Cancel pressed while opening'); T.cancelOpen(); };
  $$('[data-details]').forEach(b => b.onclick = () => { const d = $('#' + b.dataset.details), on = d.classList.toggle('on'); b.textContent = on ? 'Hide details' : 'Show details'; });
  let dragDepth = 0;
  $('#win').addEventListener('dragenter', e => { e.preventDefault(); dragDepth++; $('#drop').classList.add('on'); });
  $('#win').addEventListener('dragover', e => { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; });
  $('#win').addEventListener('dragleave', e => { e.preventDefault(); if (--dragDepth <= 0) { dragDepth = 0; $('#drop').classList.remove('on'); } });
  $('#win').addEventListener('drop', e => {
    e.preventDefault(); dragDepth = 0; $('#drop').classList.remove('on');
    const f = e.dataTransfer.files && e.dataTransfer.files[0]; if (!f) return;
    const p = T.pathForFile(f);
    log('info', 'drop', `file dropped: ${p || f.name}`);
    if (!p || !/\.(wav|mp3)$/i.test(p)) { toast('TAPE opens WAV and MP3 files.', null, null, true); return; }
    openPath(p);
  });
  function closePops() { $('#openPop').classList.remove('on'); if ($('#panel').classList.contains('suggesting')) closeSuggest(false); }
  document.addEventListener('pointerdown', e => { if (!e.target.closest('#openPop,#btnOpen')) $('#openPop').classList.remove('on'); });
  function overlay(id) { $$('.overlay').forEach(o => o.classList.toggle('on', o.id === id)); }
  T.onOpenFile(p => openPath(p));

  /* ---------- toast / sheet ---------- */
  let toastT = 0;
  function toast(msg, action, fn, warn) {
    const t = $('#toast'); $('#toastTxt').textContent = msg; t.classList.toggle('warn', !!warn);
    t.querySelector('use').setAttribute('href', warn ? '#i-alert' : '#i-check');
    t.querySelector('.btn')?.remove();
    if (action) { const b = document.createElement('button'); b.className = 'btn'; b.textContent = action; b.onclick = () => { fn(); t.classList.remove('on'); }; t.appendChild(b); }
    t.classList.add('on'); clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove('on'), action ? 4000 : warn ? 4000 : 2400);
  }
  const KEYS = [
    ['Playback', [['Play / pause', ['Space']], ['Play selected slice', ['Shift', 'Space']], ['Playhead −/+ 0.1 s', ['←', '→']], ['Playhead −/+ 1 s', ['Shift', '←/→']], ['Start / end of file', ['Home', 'End']]]],
    ['Slices', [['Mark start at playhead', ['I']], ['Mark end at playhead', ['O']], ['Previous / next slice', ['[', ']']], ['Nudge field 10 ms (100 ms)', ['↑/↓', '(Shift)']], ['Rename selected slice', ['F2']], ['Delete selected slice', ['Del']], ['Suggest slices', ['S']], ['Undo / redo', ['Ctrl', 'Z / Y']]]],
    ['View', [['Zoom in / out', ['Ctrl', '= / −']], ['Fit whole file', ['Ctrl', '0']], ['Zoom to selected slice', ['Z']], ['Zoom at pointer', ['Ctrl', 'wheel']], ['Show / hide slices panel', ['Ctrl', '\\']]]],
    ['File', [['Open a recording', ['Ctrl', 'O']], ['Export slices', ['Ctrl', 'E']], ['Shortcuts', ['?']], ['Close popover / deselect', ['Esc']]]],
  ];
  const keyGroup = (g, rows) => `<div class="kgroup"><h5>${g}</h5>${rows.map(([l, ks]) => `<div class="krow"><span>${l}</span><span>${ks.map(k => `<span class="kbd">${k}</span>`).join('')}</span></div>`).join('')}</div>`;
  $('#keysBody').innerHTML = KEYS.map(([g, rows]) => keyGroup(g, rows)).join('');
  let keysReturn = null;
  function openKeys() { closePops(); keysReturn = document.activeElement; $('#scrim').classList.add('on'); $('#sheetKeys').classList.add('on'); setTimeout(() => $('#sheetKeys [data-close]').focus(), 50); }
  function closeKeys() { const was = $('#sheetKeys').classList.contains('on'); $('#scrim').classList.remove('on'); $('#sheetKeys').classList.remove('on'); if (was) (keysReturn && keysReturn.isConnected ? keysReturn : $('#btnKeys')).focus(); }
  $('#btnKeys').onclick = openKeys; $('#scrim').onclick = closeKeys; $('[data-close]').onclick = closeKeys;

  /* ---------- global keys (DESIGN §A1.10) ---------- */
  let markIn = null;
  document.addEventListener('keydown', e => {
    if ($('#sheetKeys').classList.contains('on')) { if (e.key === 'Escape' || e.key === '?') { e.preventDefault(); closeKeys(); } return; }
    if (FX && FX.keys(e)) return; // effects bar first (A3.11): its keys, and A1 single keys swallowed inside the bar
    if (e.target.matches('input:not([type=range])')) return;
    const k = e.key, ctrl = e.ctrlKey || e.metaKey;
    if (k === '?') { e.preventDefault(); return openKeys(); }
    if (k === 'Escape') {
      if (S.loading) { T.cancelOpen(); return; }
      if (S.exportState && S.exportState.phase !== 'run') { S.exportState = null; renderAll(); return; }
      if ($('#panel').classList.contains('suggesting') || $('#openPop').classList.contains('on')) closePops(); else if (S.sel) { S.sel = null; renderAll(); }
      return;
    }
    if (ctrl && k.toLowerCase() === 'o') { e.preventDefault(); return $('#btnOpen').click(); }
    if (!S.file) return;
    if (ctrl && k.toLowerCase() === 'e') { e.preventDefault(); return runExport(); }
    if (ctrl && k.toLowerCase() === 'z') { e.preventDefault(); return e.shiftKey ? redo() : undo(); }
    if (ctrl && k.toLowerCase() === 'y') { e.preventDefault(); return redo(); }
    if (ctrl && (k === '=' || k === '+')) { e.preventDefault(); return zoomAt(0.5, S.play ? S.ph : undefined); }
    if (ctrl && k === '-') { e.preventDefault(); return zoomAt(2); }
    if (ctrl && k === '0') { e.preventDefault(); return $('#zFit').click(); }
    if (ctrl && k === '\\') { e.preventDefault(); return togglePanel(); }
    if (ctrl || e.altKey) return;
    if (e.target.matches('input[type=range]') && k.startsWith('Arrow')) return;
    if (k === ' ') { if (e.target.matches('button:not(.sl button)') && !e.shiftKey) return; e.preventDefault(); return e.shiftKey ? $('#btnPlaySl').click() : $('#btnPlay').click(); }
    if (k === 'ArrowLeft' || k === 'ArrowRight') {
      if (e.target.closest('#list,.seg,#splitter')) return; e.preventDefault();
      S.ph = Math.max(0, Math.min(S.file.dur, S.ph + (k === 'ArrowRight' ? 1 : -1) * (e.shiftKey ? 1 : 0.1)));
      seekPlaying(S.ph);
      if (S.ph < S.view.s || S.ph > S.view.s + S.view.d) { S.view.s = S.ph - S.view.d / 2; clampView(); renderAll(); } return placePlayhead();
    }
    if (k === 'Home' || k === 'End') { if (e.target.closest('#list')) return; S.ph = k === 'Home' ? 0 : S.file.dur; seekPlaying(S.ph); return placePlayhead(); }
    if (S.exportState) return; // the rest edit slices
    if (k === 'Delete' || k === 'Backspace') { if (S.sel) delRegion(S.sel); return; }
    if (k === 'F2') { e.preventDefault(); if (S.sel) $('#f-label')?.focus(); return; }
    if (k === '[' || k === ']') { const rs = sorted(); if (!rs.length) return; let i = rs.findIndex(r => r.id === S.sel); i = i < 0 ? 0 : Math.max(0, Math.min(rs.length - 1, i + (k === ']' ? 1 : -1))); return select(rs[i].id, true); }
    if (k.toLowerCase() === 's') return openSuggest();
    if (k.toLowerCase() === 'z') { const r = S.regions.find(x => x.id === S.sel); if (r) zoomTo(r); return; }
    if (k.toLowerCase() === 'i' || k.toLowerCase() === 'o') {
      const r = S.regions.find(x => x.id === S.sel);
      if (r) { const res = setEdge(r, k.toLowerCase() === 'i' ? 's' : 'e', S.ph, true); if (!res.ok) toast(res.msg, null, null, true); return; }
      if (k.toLowerCase() === 'i') { markIn = S.ph; toast(`Start marked at ${fmtT(S.ph)} — press O at the end`); return; }
      if (markIn == null) { toast('Press I at the start first', null, null, true); return; }
      const a = Math.min(markIn, S.ph), b = Math.max(markIn, S.ph);
      if (b - a < MIN_LEN) { toast('A slice has to be at least 50 ms long.', null, null, true); return; }
      const { lo, hi } = neighbors({ s: a, e: b }, null);
      if (inRegion(a) || inRegion(b) || S.regions.some(x => x.s > a && x.e < b) || lo > a || hi < b) { toast('That would overlap another slice.', null, null, true); return; }
      addRegion(Math.round(a * 1000) / 1000, Math.round(b * 1000) / 1000); markIn = null;
    }
  });
  new ResizeObserver(() => { renderAll(); if (S.ghost) updSuggest(); }).observe($('#win'));

  /* ---------- boot ---------- */
  window.addEventListener('error', e => log('error', 'window.onerror', `${e.message} @ ${e.filename}:${e.lineno}`));
  window.addEventListener('unhandledrejection', e => log('error', 'unhandledrejection', String(e.reason && e.reason.stack || e.reason)));
  T.onSettings(s => {
    const before = S.settings; applySettings(s);
    if (before['editor.edgeFades'] !== s['editor.edgeFades']) renderExport();
    if (FX && before['editor.fxLoop'] !== s['editor.fxLoop']) FX.state.loop = !!s['editor.fxLoop'];
  });

  /** Load the effects bar (tape-app://, E12). If it can't load, the editor still works exactly as A1. */
  async function loadFx() {
    try {
      const m = await import(`${T.fxBase || 'tape-app://dsp/'}renderer/fx/fx-bar.mjs`); // fxBase: off-device test harness only
      FX = m.install({
        S, $, $$, T, log, toast, esc, fmtLen, fmtT, ICON, sorted, renderAll, select, snap, undo, pushDirty, sizeCanvas, css, reduce, set,
        play, stop, playSlice, position: () => S.ph, onPlayDone, onPlayFailed, session: () => S.session,
        addKeyGroup: (g, rows) => $('#keysBody').insertAdjacentHTML('beforeend', keyGroup(g, rows)),
      });
      log('info', 'fx', 'effects bar loaded');
    } catch (e) {
      FX = null;
      log('error', 'fx', `effects bar couldn't load; editor runs without effects: ${e && e.stack || e}`);
    }
  }

  T.init().then(async init => {
    S.defaults = init.defaults; S.session = init.session || '';
    applySettings(init.settings);
    await loadFx();
    renderAll(); setPlayIcon();
    await document.fonts.ready;
    log('info', 'boot', `editor ui ready; fonts ok=${document.fonts.check('13px Inter') && document.fonts.check('11px "JetBrains Mono"')}; open ${init.file || 'library'}`);
    if (init.file) { enable(false); openPath(init.file); } else showLibrary();
    window.__tapeEditorReady = true; // acceptance harness waits for this
  });

  // Acceptance harness hooks (tools\m5-run.cmd). Read-only views + the same entry points a click uses.
  window.__ed = { S, openPath, runExport, openSuggest, closeSuggest, select, renderAll, sorted, play, stop, playSlice, undo, get FX() { return FX; } };
})();
