/**
 * Pitch track of source frames [a, b) (docs/M12-ARCH.md R4/R5), off the main thread.
 * workerData: { src, fmt: {rate, channels, bits, float, blockAlign, dataOffset}, a, b }
 * Posts: done { f0, conf, silent (ArrayBuffers), hop, v, rate, stats, ms } · error { message }
 */
import { parentPort, workerData } from 'node:worker_threads';
import fs from 'node:fs';
import { decode } from '../../shared/dsp/pcm.mjs';
import { trackPitch } from '../../shared/dsp/lib/pitchtrack.mjs';

const READ = 65536;
try {
  const { src, fmt, a, b } = workerData, t0 = Date.now(), n = Math.max(0, b - a), ba = fmt.blockAlign;
  const ch = Array.from({ length: fmt.channels }, () => new Float32Array(n));
  const fd = fs.openSync(src, 'r'), buf = Buffer.alloc(READ * ba);
  try {
    for (let at = 0; at < n; at += READ) {
      const want = Math.min(READ, n - at), got = fs.readSync(fd, buf, 0, want * ba, fmt.dataOffset + (a + at) * ba);
      if (got < want * ba) throw new Error(`short read at source frame ${a + at}: ${got} of ${want * ba} bytes`);
      decode(buf, fmt, want, ch, at);
    }
  } finally { fs.closeSync(fd); }
  const t = trackPitch(ch, fmt.rate);
  parentPort.postMessage({ type: 'done', v: t.v, rate: t.rate, hop: t.hop, f0: t.f0.buffer, conf: t.conf.buffer, silent: t.silent.buffer, stats: t.stats, ms: Date.now() - t0 },
    [t.f0.buffer, t.conf.buffer, t.silent.buffer]);
} catch (e) {
  parentPort.postMessage({ type: 'error', message: e.message });
}
