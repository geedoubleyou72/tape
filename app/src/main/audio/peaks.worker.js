'use strict';
/** worker_threads entry: computes waveform + 10 ms block peaks off the main thread. PCM never leaves main. */
const { parentPort, workerData } = require('worker_threads');
const { computePeaks } = require('./wav');

let cancelled = false;
parentPort.on('message', m => { if (m === 'cancel') cancelled = true; });

try {
  let lastPost = 0;
  const r = computePeaks(workerData.file, workerData.info, (done, total) => {
    const now = Date.now();
    if (now - lastPost > 80 || done === total) { lastPost = now; parentPort.postMessage({ type: 'progress', done, total }); }
  }, () => cancelled);
  if (!r) parentPort.postMessage({ type: 'cancelled' });
  else parentPort.postMessage({ type: 'done', ...r }, [r.peaks.buffer, r.blocks.buffer]);
} catch (e) {
  parentPort.postMessage({ type: 'error', message: e.message, code: e.code, stack: e.stack });
}
