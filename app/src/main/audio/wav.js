'use strict';
/**
 * WAV (RIFF/WAVE) reading and writing for the slice editor. No Electron dependency (used by tools/m5-proof.js too).
 * Reads PCM 16/24/32-bit int and 32-bit float, plain or WAVE_FORMAT_EXTENSIBLE, any channel count.
 * Slices are written in exactly the source's format: the source's fmt chunk is copied byte for byte.
 */
const fs = require('fs');

class WavError extends Error {
  constructor(code, human, detail) { super(human); this.code = code; this.detail = detail; }
}

/** Parse the header. Returns {rate, channels, bits, float, blockAlign, dataOffset, dataBytes, frames, seconds, fmtBody, fileBytes}. */
function readInfo(file) {
  let fd;
  try { fd = fs.openSync(file, 'r'); }
  catch (e) { throw new WavError('open_failed', 'TAPE couldn\'t open this file.', `${e.code}: ${e.message}`); }
  try {
    const fileBytes = fs.fstatSync(fd).size;
    const head = Buffer.alloc(12);
    if (fs.readSync(fd, head, 0, 12, 0) < 12 || head.toString('ascii', 0, 4) !== 'RIFF' || head.toString('ascii', 8, 12) !== 'WAVE') {
      throw new WavError('not_wav', 'This isn\'t a WAV file TAPE can read.', `no RIFF/WAVE header (${fileBytes} bytes)`);
    }
    let pos = 12, fmtBody = null, dataOffset = -1, dataBytes = 0;
    const ch = Buffer.alloc(8);
    while (pos + 8 <= fileBytes) {
      fs.readSync(fd, ch, 0, 8, pos);
      const id = ch.toString('ascii', 0, 4), size = ch.readUInt32LE(4);
      if (id === 'fmt ') {
        fmtBody = Buffer.alloc(size);
        fs.readSync(fd, fmtBody, 0, size, pos + 8);
      } else if (id === 'data') {
        dataOffset = pos + 8;
        // A writer that crashed leaves 0 or 0xFFFFFFFF here: trust the file length instead.
        dataBytes = size === 0 || size === 0xFFFFFFFF || dataOffset + size > fileBytes ? fileBytes - dataOffset : size;
        break;
      }
      pos += 8 + size + (size & 1);
    }
    if (!fmtBody || fmtBody.length < 16) throw new WavError('not_wav', 'This WAV file is missing its format description.', 'no fmt chunk');
    if (dataOffset < 0) throw new WavError('not_wav', 'This WAV file has no audio in it.', 'no data chunk');
    let tag = fmtBody.readUInt16LE(0);
    const channels = fmtBody.readUInt16LE(2), rate = fmtBody.readUInt32LE(4), blockAlign = fmtBody.readUInt16LE(12), bits = fmtBody.readUInt16LE(14);
    if (tag === 0xFFFE && fmtBody.length >= 26) tag = fmtBody.readUInt16LE(24); // SubFormat GUID starts with the real tag
    const float = tag === 3;
    const ok = (tag === 1 && [16, 24, 32].includes(bits)) || (float && bits === 32);
    if (!ok || !channels || !rate || blockAlign !== channels * bits / 8) {
      throw new WavError('format_unsupported', 'TAPE can open 16, 24 or 32-bit WAV files. This one uses a format it doesn\'t read.',
        `tag=${tag} bits=${bits} ch=${channels} rate=${rate} align=${blockAlign}`);
    }
    dataBytes -= dataBytes % blockAlign;
    const frames = dataBytes / blockAlign;
    return { rate, channels, bits, float, blockAlign, dataOffset, dataBytes, frames, seconds: frames / rate, fmtBody, fileBytes };
  } finally { fs.closeSync(fd); }
}

/** Absolute value of every sample in buf (whole frames), normalised 0..1, passed per frame as the max over channels. */
function frameAbsReader(info) {
  const { bits, float, channels } = info, bps = bits / 8;
  if (float) return (buf, i) => { let m = 0; for (let c = 0, o = i; c < channels; c++, o += 4) { const v = Math.abs(buf.readFloatLE(o)); if (v > m) m = v; } return m > 1 ? 1 : m; };
  if (bits === 16) return (buf, i) => { let m = 0; for (let c = 0, o = i; c < channels; c++, o += 2) { const v = Math.abs(buf.readInt16LE(o)); if (v > m) m = v; } return m / 32768; };
  if (bits === 24) return (buf, i) => { let m = 0; for (let c = 0, o = i; c < channels; c++, o += 3) { const v = Math.abs(buf.readIntLE(o, 3)); if (v > m) m = v; } return m / 8388608; };
  return (buf, i) => { let m = 0; for (let c = 0, o = i; c < channels; c++, o += bps) { const v = Math.abs(buf.readInt32LE(o)); if (v > m) m = v; } return m / 2147483648; };
}

/** Bucket size for the drawing peaks: a power of two >= 32 frames, at most ~600k buckets. */
function bucketFor(frames) { let b = 32; while (frames / b > 600000) b *= 2; return b; }

/**
 * Stream the data chunk once. Returns {peaks, bucket, blocks, blockFrames}:
 *   peaks  = abs peak per `bucket` frames (waveform drawing)
 *   blocks = abs peak per 10 ms (Suggest)
 * onProgress(doneFrames, totalFrames) is called about every 4 MB.
 */
function computePeaks(file, info, onProgress, shouldCancel) {
  const bucket = bucketFor(info.frames), blockFrames = Math.round(info.rate / 100);
  const peaks = new Float32Array(Math.max(1, Math.ceil(info.frames / bucket)));
  const blocks = new Float32Array(Math.max(1, Math.ceil(info.frames / blockFrames)));
  const read = frameAbsReader(info), ba = info.blockAlign;
  const chunkFrames = Math.max(1, Math.floor((4 << 20) / ba)), buf = Buffer.alloc(chunkFrames * ba);
  const fast16 = !info.float && info.bits === 16 && buf.byteOffset % 2 === 0;
  const fastF32 = info.float && buf.byteOffset % 4 === 0;
  const fd = fs.openSync(file, 'r');
  try {
    let frame = 0;
    while (frame < info.frames) {
      if (shouldCancel && shouldCancel()) return null;
      const want = Math.min(chunkFrames, info.frames - frame);
      const got = fs.readSync(fd, buf, 0, want * ba, info.dataOffset + frame * ba);
      const n = Math.floor(got / ba);
      if (!n) break;
      const C = info.channels;
      if (fast16) {
        // Typed-array fast path for the common case (every TAPE recording is 16-bit): ~10x faster than readInt16LE.
        const s = new Int16Array(buf.buffer, buf.byteOffset, n * C);
        for (let k = 0, o = 0; k < n; k++) {
          let m = 0;
          for (let c = 0; c < C; c++, o++) { const v = s[o] < 0 ? -s[o] : s[o]; if (v > m) m = v; }
          const v = m / 32768, f = frame + k, pi = (f / bucket) | 0, bi = (f / blockFrames) | 0;
          if (v > peaks[pi]) peaks[pi] = v;
          if (v > blocks[bi]) blocks[bi] = v;
        }
      } else if (fastF32) {
        const s = new Float32Array(buf.buffer, buf.byteOffset, n * C);
        for (let k = 0, o = 0; k < n; k++) {
          let m = 0;
          for (let c = 0; c < C; c++, o++) { const v = Math.abs(s[o]); if (v > m) m = v; }
          const v = m > 1 ? 1 : m, f = frame + k, pi = (f / bucket) | 0, bi = (f / blockFrames) | 0;
          if (v > peaks[pi]) peaks[pi] = v;
          if (v > blocks[bi]) blocks[bi] = v;
        }
      } else {
        for (let k = 0, o = 0; k < n; k++, o += ba) {
          const v = read(buf, o), f = frame + k;
          const pi = (f / bucket) | 0, bi = (f / blockFrames) | 0;
          if (v > peaks[pi]) peaks[pi] = v;
          if (v > blocks[bi]) blocks[bi] = v;
        }
      }
      frame += n;
      if (onProgress) onProgress(frame, info.frames);
    }
  } finally { fs.closeSync(fd); }
  return { peaks, bucket, blocks, blockFrames };
}

/** RIFF header for a new file with the given fmt body and data length. */
function header(fmtBody, dataBytes) {
  const fmtSize = fmtBody.length, pad = fmtSize & 1;
  const h = Buffer.alloc(12 + 8 + fmtSize + pad + 8);
  let o = 0;
  h.write('RIFF', o); o += 4;
  h.writeUInt32LE(4 + 8 + fmtSize + pad + 8 + dataBytes + (dataBytes & 1), o); o += 4;
  h.write('WAVE', o); o += 4;
  h.write('fmt ', o); o += 4;
  h.writeUInt32LE(fmtSize, o); o += 4;
  fmtBody.copy(h, o); o += fmtSize + pad;
  h.write('data', o); o += 4;
  h.writeUInt32LE(dataBytes, o);
  return h;
}

/** Sample get/set for gain changes (fades). */
function sampleIO(info) {
  const { bits, float } = info;
  if (float) return { bps: 4, get: (b, o) => b.readFloatLE(o), set: (b, o, v) => b.writeFloatLE(v, o) };
  if (bits === 16) return { bps: 2, get: (b, o) => b.readInt16LE(o), set: (b, o, v) => b.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(v))), o) };
  if (bits === 24) return { bps: 3, get: (b, o) => b.readIntLE(o, 3), set: (b, o, v) => b.writeIntLE(Math.max(-8388608, Math.min(8388607, Math.round(v))), o, 3) };
  return { bps: 4, get: (b, o) => b.readInt32LE(o), set: (b, o, v) => b.writeInt32LE(Math.max(-2147483648, Math.min(2147483647, Math.round(v))), o) };
}

/**
 * Linear fade-in over the first fadeFrames and fade-out over the last fadeFrames of a slice.
 * buf holds frames [at, at + n) of a slice that is `total` frames long. Gain at frame i: in = i / F, out = (total - 1 - i) / F.
 */
function applyFades(buf, n, at, total, fadeFrames, info, io) {
  const F = Math.min(fadeFrames, Math.floor(total / 2));
  if (F <= 0) return;
  for (let k = 0; k < n; k++) {
    const i = at + k;
    let g = 1;
    if (i < F) g = i / F;
    const fromEnd = total - 1 - i;
    if (fromEnd < F) g = Math.min(g, fromEnd / F);
    if (g >= 1) continue;
    for (let c = 0, o = k * info.blockAlign; c < info.channels; c++, o += io.bps) io.set(buf, o, io.get(buf, o) * g);
  }
}

/**
 * Write frames [a, b) of src (described by info) to dst as a WAV in the same format.
 * fadeFrames > 0 applies linear edge fades. The source is only ever opened read-only.
 */
async function writeSlice(src, info, a, b, dst, fadeFrames) {
  const total = b - a, bytes = total * info.blockAlign, ba = info.blockAlign;
  const io = sampleIO(info);
  const inFd = await fs.promises.open(src, 'r');
  let out;
  try {
    out = await fs.promises.open(dst, 'wx');
    await out.write(header(info.fmtBody, bytes), 0);
    let pos = header(info.fmtBody, 0).length;
    const chunkFrames = Math.max(1, Math.floor((1 << 20) / ba)), buf = Buffer.alloc(chunkFrames * ba);
    for (let f = 0; f < total;) {
      const want = Math.min(chunkFrames, total - f);
      const { bytesRead } = await inFd.read(buf, 0, want * ba, info.dataOffset + (a + f) * ba);
      if (bytesRead < want * ba) throw Object.assign(new Error(`short read at frame ${a + f}: ${bytesRead} of ${want * ba}`), { code: 'ESHORT' });
      if (fadeFrames > 0 && (f < fadeFrames || f + want > total - fadeFrames)) applyFades(buf, want, f, total, fadeFrames, info, io);
      await out.write(buf, 0, want * ba, pos);
      pos += want * ba;
      f += want;
    }
    if (bytes & 1) await out.write(Buffer.alloc(1), 0, 1, pos);
  } finally {
    await inFd.close();
    if (out) await out.close();
  }
}

module.exports = { readInfo, computePeaks, writeSlice, header, bucketFor, WavError };
