'use strict';
/**
 * Pitch-track cache (docs/M12-ARCH.md R5): one track per (file, size, mtime, slice frames, TRACK_V), LRU 32, computed
 * once in audio/track.worker.mjs and shared by preview (ed:track) and export (slicer). Same bytes + same code = the
 * same track in both, so preview == export holds for Robot pitch / Follow voice.
 * get() resolves { v, rate, hop, start: 0, f0, conf, silent, stats } (typed arrays) or rejects (caller: WARNING +
 * pass-through, R22 — a tracker failure never fails an export). WARNING when > 25 % of non-silent hops are unvoiced.
 */
const fs = require('fs');
const path = require('path');
const { Worker } = require('worker_threads');
const { pathToFileURL } = require('url');

const WORKER = path.join(__dirname, 'track.worker.mjs');
const MAX = 32, UNVOICED_WARN = 25;
const cache = new Map();      // key -> Promise<track>
let libP = null;
const lib = () => (libP ||= import(pathToFileURL(path.join(__dirname, '..', '..', 'shared', 'dsp', 'lib', 'pitchtrack.mjs')).href));

/** src: WAV path (the decoded temp WAV for an MP3) · info: wav.readInfo(src) · a, b: source frames · log (optional). */
async function get({ src, info, a, b }, log) {
  const { TRACK_V } = await lib();
  const st = fs.statSync(src);
  const key = `${src}|${st.size}|${st.mtimeMs}|${a}|${b}|${TRACK_V}`;
  if (cache.has(key)) { const p = cache.get(key); cache.delete(key); cache.set(key, p); return p; }
  const p = new Promise((resolve, reject) => {
    const fmt = { rate: info.rate, channels: info.channels, bits: info.bits, float: info.float, blockAlign: info.blockAlign, dataOffset: info.dataOffset };
    const w = new Worker(WORKER, { workerData: { src, fmt, a, b } });
    let done = false;
    const end = (fn, v) => { if (done) return; done = true; fn(v); w.terminate().catch(() => {}); };
    w.on('message', m => {
      if (m.type === 'error') return end(reject, new Error(m.message));
      const t = { v: m.v, rate: m.rate, hop: m.hop, start: 0, f0: new Float32Array(m.f0), conf: new Float32Array(m.conf), silent: new Uint8Array(m.silent), stats: m.stats };
      if (log) {
        log.info(`track: ${path.basename(src)} [${a}, ${b}) ${m.stats.hops} hops, ${m.stats.voiced} voiced, ${m.stats.silent} silent in ${m.ms} ms`);
        if (m.stats.unvoicedPct > UNVOICED_WARN) log.warn(`track: no steady pitch in ${m.stats.unvoicedPct} % of ${path.basename(src)} [${a}, ${b}) — those parts pass through`);
      }
      end(resolve, t);
    });
    w.on('error', e => end(reject, e));
    w.on('exit', c => end(reject, new Error(`track worker exited (${c})`)));
  });
  cache.set(key, p);
  p.catch(() => cache.delete(key));
  while (cache.size > MAX) cache.delete(cache.keys().next().value);
  return p;
}

module.exports = { get };
