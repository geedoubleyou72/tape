'use strict';
/**
 * Suggest slices (DESIGN §A1.6): split wherever the audio stays quiet.
 * Input: peak per block (0..1, abs max over both channels), block length bd seconds (10 ms), file duration.
 * A run is quiet when it stays below the threshold for >= minimum gap. Sound runs shorter than 0.5 s are dropped.
 * Edges are padded 50 ms before / 200 ms after, clamped to the midpoint of the neighbouring gap.
 * Same code in the renderer (live preview) and in tools/m5-proof.js.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.TapeSuggest = api;
})(typeof self !== 'undefined' ? self : this, function () {
  const PRE = 0.05, POST = 0.2, MIN_SOUND = 0.5;
  const r3 = v => Math.round(v * 1000) / 1000;

  function suggest(blocks, bd, dur, thrDb, gapS) {
    const n = blocks.length, thr = Math.pow(10, thrDb / 20), minGapB = Math.max(1, Math.round(gapS / bd)), runs = [];
    let runStart = -1, quiet = 0, lastLoud = -1;
    for (let i = 0; i < n; i++) {
      if (blocks[i] >= thr) { if (runStart < 0) runStart = i; lastLoud = i; quiet = 0; }
      else if (runStart >= 0 && ++quiet >= minGapB) { runs.push([runStart, lastLoud]); runStart = -1; quiet = 0; }
    }
    if (runStart >= 0) runs.push([runStart, lastLoud]);
    const regs = runs.map(([a, b]) => ({ s: a * bd, e: Math.min(dur, (b + 1) * bd) })).filter(r => r.e - r.s >= MIN_SOUND);
    const raw = regs.map(r => ({ ...r }));
    regs.forEach((r, k) => {
      const prevE = k ? raw[k - 1].e : 0, nextS = k < raw.length - 1 ? raw[k + 1].s : dur;
      r.s = r3(Math.max(r.s - PRE, k ? (prevE + r.s) / 2 : 0, 0));
      r.e = r3(Math.min(r.e + POST, k < raw.length - 1 ? (r.e + nextS) / 2 : dur, dur));
    });
    return regs;
  }

  return { suggest, PRE, POST, MIN_SOUND };
});
