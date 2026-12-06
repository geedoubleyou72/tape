/**
 * Offline host for the DSP core (export, docs/M8-ARCH.md). Runs in a Node worker thread in main.
 * Streams source frames [a, b) in 64k-frame reads -> core.SliceRenderer(chain) -> temp WAV in the source's
 * format (E18). Same core, same 128-frame blocks, same pcm conversion as the preview worklet.
 *
 * workerData: { src, fmt: {rate, channels, bits, float, blockAlign, dataOffset, fmtBody}, a, b, chain,
 *               fadeFrames, dst, raw?, cancel?: Int32Array(SharedArrayBuffer), failStage?, track? }
 *   track (M14): the slice's pitch track from main/audio/track.js (Robot pitch / Follow voice), handed to the core.
 *   failStage (acceptance only, slicer.setForceFail): that core stage throws on its first block, like a real CoreError.
 *   raw (proof only): also write the core's float output, interleaved Float32 LE, to this path.
 * Posts: progress {pct, frames, of} (≤4/s) · done {frames, ms, latency, fixes} · error {stage, frame, message, code}
 * A failed or cancelled render removes its partly written file(s).
 */
import { parentPort, workerData } from 'node:worker_threads';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { SliceRenderer, BLOCK } from '../../shared/dsp/core.mjs';
import { decode, encode } from '../../shared/dsp/pcm.mjs';

const require = createRequire(import.meta.url);
const { header } = require('./wav.js');
const READ = 65536;

function run({ src, fmt, a, b, chain, fadeFrames, dst, raw, cancel, failStage, track }) {
  const t0 = Date.now(), ch = fmt.channels, ba = fmt.blockAlign;
  const r = new SliceRenderer(chain, { rate: fmt.rate, channels: ch, frames: b - a }, { fadeFrames, track: track || null });
  if (failStage) { const st = r.stages.find(x => x.key === failStage); if (st) st.obj.process = () => { throw new Error('forced failure (acceptance test)'); }; }
  const outFrames = r.outFrames;
  const inFd = fs.openSync(src, 'r');
  let outFd = null, rawFd = null;
  const made = [];
  try {
    outFd = fs.openSync(dst, 'wx'); made.push(dst);
    if (raw) { rawFd = fs.openSync(raw, 'wx'); made.push(raw); }
    const hdr = header(Buffer.from(fmt.fmtBody), outFrames * ba);
    fs.writeSync(outFd, hdr, 0, hdr.length, 0);
    let outPos = hdr.length;
    // source window
    const inBytes = Buffer.alloc(READ * ba);
    const win = Array.from({ length: ch }, () => new Float32Array(READ));
    let winN = 0, winRd = 0, srcRead = 0;
    const pull = (bufs, k) => {
      let got = 0;
      while (got < k) {
        if (winRd === winN) {
          const want = Math.min(READ, (b - a) - srcRead);
          if (want <= 0) break;
          const n = fs.readSync(inFd, inBytes, 0, want * ba, fmt.dataOffset + (a + srcRead) * ba);
          if (n < want * ba) throw Object.assign(new Error(`short read at source frame ${a + srcRead}: ${n} of ${want * ba} bytes`), { stage: 'source' });
          decode(inBytes, fmt, want, win, 0);
          winN = want; winRd = 0; srcRead += want;
        }
        const t = Math.min(k - got, winN - winRd);
        for (let c = 0; c < ch; c++) bufs[c].set(win[c].subarray(winRd, winRd + t), got);
        winRd += t; got += t;
      }
      return got;
    };
    // output window
    const ob = Array.from({ length: ch }, () => new Float32Array(READ));
    const obBytes = new Uint8Array(READ * ba);
    const rawI = raw ? new Float32Array(READ * ch) : null;
    let obN = 0, done = 0, lastPost = 0;
    const flush = () => {
      if (!obN) return;
      encode(ob, fmt, obN, 0, obBytes);
      fs.writeSync(outFd, obBytes, 0, obN * ba, outPos); outPos += obN * ba;
      if (rawFd !== null) {
        for (let i = 0, o = 0; i < obN; i++) for (let c = 0; c < ch; c++) rawI[o++] = ob[c][i];
        fs.writeSync(rawFd, new Uint8Array(rawI.buffer, 0, obN * ch * 4));
      }
      obN = 0;
    };
    const view = Array.from({ length: ch }, () => null);
    while (!r.done) {
      if (cancel && Atomics.load(cancel, 0)) throw Object.assign(new Error('cancelled'), { code: 'cancelled', stage: 'host' });
      if (obN + BLOCK > READ) flush();
      for (let c = 0; c < ch; c++) view[c] = ob[c];
      const w = r.render(view, BLOCK, pull, obN);
      obN += w; done += w;
      if (w === 0) break;
      const now = Date.now();
      if (now - lastPost >= 250) { lastPost = now; parentPort.postMessage({ type: 'progress', pct: done / outFrames, frames: done, of: outFrames }); }
    }
    flush();
    if ((outFrames * ba) & 1) { fs.writeSync(outFd, Buffer.alloc(1), 0, 1, outPos); }
    if (done !== outFrames) throw Object.assign(new Error(`rendered ${done} of ${outFrames} frames`), { stage: 'host' });
    return { frames: done, ms: Date.now() - t0, latency: r.latency, fixes: r.fixes };
  } catch (e) {
    for (const fd of [outFd, rawFd]) if (fd !== null) try { fs.closeSync(fd); } catch { /* */ }
    outFd = rawFd = null;
    for (const f of made) try { fs.unlinkSync(f); } catch { /* already gone */ }
    throw e;
  } finally {
    fs.closeSync(inFd);
    if (outFd !== null) fs.closeSync(outFd);
    if (rawFd !== null) fs.closeSync(rawFd);
  }
}

try {
  parentPort.postMessage({ type: 'done', ...run(workerData) });
} catch (e) {
  parentPort.postMessage({ type: 'error', stage: e.stage || 'core', frame: e.frame ?? 0, message: e.message, code: e.code || 'render_failed' });
}
