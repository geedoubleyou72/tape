/**
 * PCM <-> planar Float32 for the DSP core. The ONE conversion both hosts use (preview feeder in the
 * renderer, render.worker in main), so the core sees identical input samples in both (M8 rule).
 * fmt = { bits, float, channels } as read from the WAV header (main/audio/wav.js readInfo).
 */

const SCALE = { 16: 32768, 24: 8388608, 32: 2147483648 };

/** Bytes per frame. */
export const frameBytes = fmt => fmt.channels * fmt.bits / 8;

/**
 * Decode `frames` whole frames from bytes (Uint8Array) into planar Float32Arrays (new, or `into` at `at`).
 * Ints are divided by 2^(bits-1); float32 is copied.
 */
export function decode(bytes, fmt, frames, into = null, at = 0) {
  const ch = fmt.channels, bps = fmt.bits / 8, ba = ch * bps;
  const n = frames === undefined ? Math.floor(bytes.byteLength / ba) : frames;
  const out = into || Array.from({ length: ch }, () => new Float32Array(n));
  const dv = new DataView(bytes.buffer, bytes.byteOffset, n * ba);
  if (fmt.float) {
    for (let i = 0, o = 0; i < n; i++) for (let c = 0; c < ch; c++, o += 4) out[c][at + i] = dv.getFloat32(o, true);
  } else if (fmt.bits === 16) {
    for (let i = 0, o = 0; i < n; i++) for (let c = 0; c < ch; c++, o += 2) out[c][at + i] = dv.getInt16(o, true) / 32768;
  } else if (fmt.bits === 24) {
    for (let i = 0, o = 0; i < n; i++) {
      for (let c = 0; c < ch; c++, o += 3) {
        let v = dv.getUint8(o) | (dv.getUint8(o + 1) << 8) | (dv.getUint8(o + 2) << 16);
        if (v & 0x800000) v -= 0x1000000;
        out[c][at + i] = v / 8388608;
      }
    }
  } else {
    for (let i = 0, o = 0; i < n; i++) for (let c = 0; c < ch; c++, o += 4) out[c][at + i] = dv.getInt32(o, true) / 2147483648;
  }
  return out;
}

/**
 * Encode planar float frames [from, from + n) to interleaved bytes in fmt (E18: round to nearest, clamp, no dither).
 * Returns a Uint8Array (new, or `into`).
 */
export function encode(planar, fmt, n, from = 0, into = null) {
  const ch = fmt.channels, bps = fmt.bits / 8, ba = ch * bps;
  const out = into || new Uint8Array(n * ba);
  const dv = new DataView(out.buffer, out.byteOffset, n * ba);
  if (fmt.float) {
    for (let i = 0, o = 0; i < n; i++) for (let c = 0; c < ch; c++, o += 4) dv.setFloat32(o, planar[c][from + i], true);
    return out;
  }
  const s = SCALE[fmt.bits], lo = -s, hi = s - 1;
  for (let i = 0, o = 0; i < n; i++) {
    for (let c = 0; c < ch; c++, o += bps) {
      let v = Math.round(planar[c][from + i] * s);
      if (v < lo) v = lo; else if (v > hi) v = hi;
      if (bps === 2) dv.setInt16(o, v, true);
      else if (bps === 4) dv.setInt32(o, v, true);
      else { const u = v < 0 ? v + 0x1000000 : v; dv.setUint8(o, u & 255); dv.setUint8(o + 1, (u >> 8) & 255); dv.setUint8(o + 2, (u >> 16) & 255); }
    }
  }
  return out;
}
