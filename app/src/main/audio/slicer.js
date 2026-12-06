'use strict';
/**
 * Slice export (PLAN A1/A2, DESIGN §A1.6). One slice at a time, in time order:
 *   frames [round(s*rate), round(e*rate)) copied from the source data chunk (opened read-only)
 *   -> optional 5 ms linear edge fades -> temp WAV in TAPE's tmp folder
 *   -> WAV: moved into place · MP3: encoded by the audio helper (320 kbps), then moved into place.
 * Final names come from shared/slicenames.js; an existing file gets -02, -03… (never overwritten).
 * Effects (M9, docs/M8-ARCH.md): a slice whose chain is neutral (or absent) is the A1 straight copy above (E5);
 * any other chain renders through audio/render.worker.mjs (the same DSP core the preview runs) into the temp WAV,
 * fades included (E8). Whole-file export (no slices, D28) is one item { whole: true } named {source}_FX.{ext}.
 * No Electron dependency: the helper's encode is passed in, so tools/m5-proof.js runs this exact code.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { Worker } = require('worker_threads');
const { pathToFileURL } = require('url');
const { writeSlice } = require('./wav');
const names = require('../../shared/slicenames');
const tracks = require('./track');

const FADE_S = 0.005;
const FOLDER_CODES = new Set(['EACCES', 'EPERM', 'EROFS', 'ENOENT', 'ENOTDIR']);
const RENDER_WORKER = path.join(__dirname, 'render.worker.mjs');
const STAGE_NAMES = { pitch: 'Pitch', eq: 'EQ', tone808: '808 Tone', chorus: 'Chorus', flanger: 'Flanger', echo: 'Echo', delay: 'Delay', out: 'Output',
  'robot.tune': 'Robot pitch', 'robot.formant': 'Formant', 'robot.vocoder': 'Vocoder', 'robot.ring': 'Ring mod', 'robot.reson': 'Resonator', 'robot.crush': 'Bitcrusher', chain: 'the effect settings', source: 'reading the original', host: 'the renderer', core: 'the renderer' };
let chainLib = null;
const chainMod = async () => (chainLib ||= await import(pathToFileURL(path.join(__dirname, '..', '..', 'shared', 'dsp', 'chain.mjs')).href));

/**
 * Acceptance only (D35 proof): the next renders fail in this core stage key ('ring', 'voice', 'eq', …) as a real
 * CoreError would, so the editor's failure path (select the slice, open the effect) is exercised end to end.
 * Set by main/accept-editor.js; null in normal use.
 */
const forceFail = { stage: null };
function setForceFail(stage) { forceFail.stage = stage || null; }

/**
 * Render frames [a, b) of src through `chain` into dst (a new WAV in the source's format) on a worker thread.
 * cancel: Int32Array on a SharedArrayBuffer (1 = abort now). onProgress(pct 0..1). Resolves { frames, ms, latency, fixes };
 * rejects with { code: 'render_failed' | 'cancelled', stage, frame }. The worker removes a partly written dst.
 */
function renderSlice({ src, info, a, b, chain, fadeFrames, dst, cancel, onProgress, track = null }) {
  return new Promise((resolve, reject) => {
    const fmt = { rate: info.rate, channels: info.channels, bits: info.bits, float: info.float, blockAlign: info.blockAlign, dataOffset: info.dataOffset, fmtBody: new Uint8Array(info.fmtBody) };
    const w = new Worker(RENDER_WORKER, { workerData: { src, fmt, a, b, chain, fadeFrames, dst, cancel, failStage: forceFail.stage, track } });
    let settled = false;
    const end = (fn, v) => { if (settled) return; settled = true; fn(v); w.terminate().catch(() => {}); };
    w.on('message', m => {
      if (m.type === 'progress') { if (onProgress) onProgress(m.pct); }
      else if (m.type === 'done') end(resolve, m);
      else if (m.type === 'error') end(reject, Object.assign(new Error(m.message), { code: m.code === 'cancelled' ? 'cancelled' : 'render_failed', stage: m.stage, frame: m.frame }));
    });
    w.on('error', e => end(reject, Object.assign(e, { code: 'render_failed', stage: 'core', frame: 0 })));
    w.on('exit', c => end(reject, Object.assign(new Error(`render worker exited (${c})`), { code: 'render_failed', stage: 'host', frame: 0 })));
  });
}

/** Plain-language reason for a failed slice. */
function human(e) {
  switch (e && e.code) {
    case 'ENOSPC': return 'the drive ran out of space';
    case 'EBUSY': return 'a file with that name is open in another program';
    case 'EACCES': case 'EPERM': return 'Windows wouldn\'t let TAPE write there';
    case 'ESHORT': return 'the original file ended early (it may still be downloading)';
    case 'encode_failed': return 'the MP3 encoder stopped';
    case 'mp3_unavailable': return 'MP3 isn\'t available on this PC';
    case 'helper_busy': return 'TAPE\'s audio helper was busy with a recording';
    case 'render_failed': return `it couldn't be rendered with its effects (${STAGE_NAMES[e.stage] || e.stage || 'the renderer'} stopped)`;
    case 'bad_chain': return 'its effect settings couldn\'t be read';
    default: return 'something went wrong while writing it';
  }
}

/** Can we create files in folder? Writes and removes a tiny probe file. Returns null or the error. */
async function probeFolder(folder) {
  const p = path.join(folder, `.tape-write-test-${crypto.randomBytes(4).toString('hex')}`);
  try { await fs.promises.writeFile(p, ''); await fs.promises.unlink(p); return null; }
  catch (e) { return e; }
}

/** First file name in folder not on disk and not taken in this export; adds -02, -03 on collision. */
function freeName(folder, name, taken) {
  let cand = name, n = 1;
  while (taken.has(cand.toLowerCase()) || fs.existsSync(path.join(folder, cand))) cand = names.withSuffix(name, ++n);
  taken.add(cand.toLowerCase());
  return cand;
}

/** Rename, falling back to copy+delete across drives. */
async function place(tmp, final) {
  try { await fs.promises.rename(tmp, final); }
  catch (e) {
    if (e.code !== 'EXDEV') throw e;
    await fs.promises.copyFile(tmp, final, fs.constants.COPYFILE_EXCL);
    await fs.promises.unlink(tmp).catch(() => {});
  }
}

/**
 * opts: {
 *   src, info (wav.readInfo of src — for an MP3 this is the decoded temp WAV), base (original's name w/o ext),
 *   slices: [{id, s, e, label, index, chain?, whole?}] (index = 1-based time order; chain = effects chain JSON or
 *     null/absent = straight copy; whole = the whole-file export, named {base}_FX.{ext}),
 *   total (slice count for NN width), folder, fmt 'wav'|'mp3', fades bool, tmpDir,
 *   encode(srcWav, dstMp3) -> Promise (MP3 only), onStatus(id, status, extra), shouldStop() -> bool,
 *   cancel (Int32Array on a SharedArrayBuffer: 1 = abort the render running now), log
 * }
 * onStatus extra: { fx: chain summary } when a slice starts, { pct } while it renders, { path } when saved.
 * Resolves {written:[{id,path}], failed:[{id,index,code,human,detail,stage?,frame?}], stopped, cancelled, folderError}
 */
async function exportSlices(opts) {
  const { src, info, base, slices, total, folder, fmt, fades, tmpDir, encode, onStatus, shouldStop, cancel } = opts;
  const log = opts.log || { info() {}, warn() {}, error() {} };
  const result = { written: [], failed: [], stopped: false, cancelled: false, folderError: null };
  const C = slices.some(sl => sl.chain) ? await chainMod() : null;
  const bad = await probeFolder(folder);
  if (bad) {
    result.folderError = { code: bad.code || 'EACCES', detail: bad.message.startsWith(bad.code || '\0') ? bad.message : `${bad.code}: ${bad.message}` };
    log.warn(`export: folder not writable ${folder}: ${bad.code} ${bad.message}`);
    return result;
  }
  fs.mkdirSync(tmpDir, { recursive: true });
  const taken = new Set();
  const fadeFrames = fades ? Math.round(FADE_S * info.rate) : 0;
  for (let k = 0; k < slices.length; k++) {
    const sl = slices[k];
    if (k > 0 && shouldStop && shouldStop()) { result.stopped = true; break; }
    let chain = null;
    if (sl.chain) {
      const v = C.validate(sl.chain);
      if (!v.ok) {
        result.failed.push({ id: sl.id, index: sl.index, code: 'bad_chain', human: human({ code: 'bad_chain' }), detail: `bad_chain: ${v.error}`, stage: 'chain', frame: 0 });
        onStatus && onStatus(sl.id, 'bad', { human: human({ code: 'bad_chain' }) });
        continue;
      }
      if (v.fixes.length) log.warn(`export: slice ${sl.index} chain fixed: ${v.fixes.join('; ')}`);
      if (!C.isNeutral(v.chain)) chain = v.chain;
    }
    const fxLine = chain ? C.summary(chain) : 'no effects (straight copy)';
    onStatus && onStatus(sl.id, 'run', { fx: fxLine });
    const t0 = Date.now();
    const a = Math.max(0, Math.min(info.frames, Math.round(sl.s * info.rate)));
    const b = Math.max(0, Math.min(info.frames, Math.round(sl.e * info.rate)));
    const tag = crypto.randomBytes(4).toString('hex');
    const tmpWav = path.join(tmpDir, `slice_${tag}.wav`), tmpMp3 = path.join(tmpDir, `slice_${tag}.mp3`);
    let final = null;
    try {
      if (b - a < 1) throw Object.assign(new Error(`empty slice ${a}..${b}`), { code: 'EEMPTY' });
      const want = sl.whole ? `${base}_FX.${fmt}` : names.sliceName(base, sl.index, total, sl.label, fmt);
      final = path.join(folder, freeName(folder, want, taken));
      if (chain) {
        log.info(`export: ${sl.whole ? 'whole file' : `slice ${sl.index}`}: ${fxLine}`);
        let last = -1, track = null;
        if (C.needsTrack(chain)) {            // export always waits for the track (R19); a tracker failure = pass-through (R22)
          try { track = await tracks.get({ src, info, a, b }, log); }
          catch (e) { log.warn(`export: ${sl.whole ? 'whole file' : `slice ${sl.index}`}: pitch track failed (${e.message}) — Robot pitch / Follow voice pass through`); }
        }
        const r = await renderSlice({ src, info, a, b, chain, fadeFrames, dst: tmpWav, cancel, track, onProgress: pct => { const p = Math.floor(pct * 100); if (p !== last) { last = p; onStatus && onStatus(sl.id, 'run', { pct }); } } });
        log.info(`export: ${sl.whole ? 'whole file' : `slice ${sl.index}`} rendered ${r.frames} frames in ${r.ms} ms (latency ${r.latency} frames${r.fixes && r.fixes.length ? `, fixes ${r.fixes.join('; ')}` : ''})`);
      } else {
        await writeSlice(src, info, a, b, tmpWav, fadeFrames);
      }
      if (fmt === 'mp3') {
        await encode(tmpWav, tmpMp3);
        await fs.promises.unlink(tmpWav).catch(() => {});
        await place(tmpMp3, final);
      } else {
        await place(tmpWav, final);
      }
      result.written.push({ id: sl.id, index: sl.index, path: final, frames: b - a, fx: !!chain });
      log.info(`export: ${sl.whole ? 'whole file' : `slice ${sl.index}`} [${a}, ${b}) ${b - a} frames${chain ? ' with effects' : ''} -> ${final} (${Date.now() - t0} ms)`);
      onStatus && onStatus(sl.id, 'ok', { path: final });
    } catch (e) {
      for (const p of [tmpWav, tmpMp3]) await fs.promises.unlink(p).catch(() => {});
      const code = e.code || 'internal';
      if (code === 'cancelled') {
        log.info(`export: ${sl.whole ? 'whole file' : `slice ${sl.index}`} cancelled; partial file removed`);
        result.cancelled = true; result.stopped = true; onStatus && onStatus(sl.id, 'wait'); break;
      }
      if (code === 'render_failed') log.error(`export: render failed: slice ${sl.index}, effect ${e.stage}, frame ${e.frame}: ${e.message} | chain ${fxLine}`);
      else log.error(`export: slice ${sl.index} -> ${final || folder} failed: ${code} ${e.message} ${e.detail || ''}`);
      // The folder went away or turned read-only mid-way: stop, the rest would fail the same way.
      if (FOLDER_CODES.has(code) && !result.written.length && k === 0) {
        result.folderError = { code, detail: String(e.message).startsWith(code) ? e.message : `${code}: ${e.message}` };
        onStatus && onStatus(sl.id, 'wait');
        return result;
      }
      result.failed.push({ id: sl.id, index: sl.index, code, human: human(e), detail: `${code}: ${code === 'render_failed' ? `effect "${e.stage}" stopped at frame ${e.frame}: ` : ''}${e.message}${e.detail ? ' | ' + e.detail : ''}${chain ? `\nchain: ${fxLine} · partial file removed` : ''}`, stage: e.stage, frame: e.frame });
      onStatus && onStatus(sl.id, 'bad', { human: human(e) });
    }
  }
  return result;
}

module.exports = { setForceFail, exportSlices, renderSlice, human, FADE_S };
