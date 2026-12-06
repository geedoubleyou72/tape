/**
 * AudioWorklet host for the DSP core (preview). Loaded from tape-app://dsp/renderer/fx/fx-worklet.mjs (E12).
 * Source frames arrive from fx-engine's feeder as planar Float32 chunks (E10) into a ring; the core pulls them.
 *
 * A "program" is what one press of Play hears (DESIGN §A3.3 "What you hear"): contiguous source segments in
 * time order, each with its own chain (a slice) or none (a gap, played dry). Segment k's SliceRenderer pulls exactly
 * its own source frames from the one continuous feed, so segments join sample-accurately. Loop = the whole
 * program again from its first segment's start (Play slice while tuning, D24).
 *
 * Original / Effects (E13): in a speed-1 wet segment every source frame the core pulls is also queued (dry FIFO);
 * each output frame pops one, so dry and wet are aligned (the core's latency is already compensated, E6) and B
 * crossfades between them in 10 ms. A segment with Tape speed ≠ 1 can't be aligned: the worklet asks the engine
 * to re-seek in the other mode ('reseek'). Neutral chains never reach the core (true bypass, E5).
 *
 * Port in:  program {segs:[{id,a,b,chain|null,track?}], first, loop, fadeFrames, capture, hear} · chunk {at, data[]} · eof
 *           go · chains {byId} · hear {h} · track {id, track} (M14 R19) · stop
 * Port out: ready · warm (all stage sets of the program JIT-compiled) · pos (~30 Hz) {src, srcFrame, seg, ctxT, peak[],
 *           rms[], gr (limiter reduction, dB ≤ 0), underruns, slow, late, ring, wet, xf} · cap {at, data[]} (proof, 1 s) · reseek {why} ·
 *           trackOn {id, at, late} · done {frames, underruns, slow, late, maxMs} · error {stage, frame, message}
 * slow = render quanta that took ≥ 2 ms of wall clock (Date.now, 1 ms grain): a CPU-headroom indicator only.
 * late (R20) = quanta whose wall clock exceeded the quantum's own duration (128 / rate) = a missed audio deadline;
 *   with ring underruns these feed the "Preview dropouts · export OK" chip. Nothing in the chain ever changes for it.
 * Pitch track (R19): a segment's track rides in the program, or arrives later ('track'); a late one engages from the
 *   next block of the running renderer (trackOn.late = true: that play isn't export-exact) and from the start of every
 *   later pass over the segment (loop / next play).
 */
import { SliceRenderer, BLOCK, stageKeys } from '../../shared/dsp/core.mjs';
import { validate, isNeutral } from '../../shared/dsp/chain.mjs';

const WARM_S = 0.5, WARM_PER_QUANTUM = 256, WARM_PER_QUANTUM_PLAYING = 128;
const RING_S = 8, XF_S = 0.01;

/** Validated chain, or null when it's missing / neutral (= dry). */
function wetChain(c) {
  if (!c) return null;
  const v = validate(c);
  if (!v.ok) throw Object.assign(new Error(v.error), { stage: 'chain' });
  return isNeutral(v.chain) ? null : v.chain;
}
const speedOf = c => (c && stageKeys(c).includes('pitch') ? c.pitch.speed : 1);

class TapeFx extends AudioWorkletProcessor {
  constructor(opts) {
    super();
    this.ch = opts.processorOptions.channels;
    this.rateHz = opts.processorOptions.rate;
    this.budgetMs = 128000 / sampleRate;  // one render quantum's real-time duration (R20)
    this.playing = false;
    this.prog = null;
    this.warmed = new Set();   // stage sets already compiled by the JIT in this worklet
    this.warmQ = [];           // [{key, chain}] still to warm
    this.warmR = null;
    this.tmp = Array.from({ length: this.ch }, () => new Float32Array(BLOCK));
    this.port.onmessage = e => this.onMsg(e.data);
    this.port.postMessage({ type: 'ready', sampleRate, block: BLOCK });
  }

  fail(e) {
    this.port.postMessage({ type: 'error', stage: e.stage || 'worklet', frame: e.frame ?? (this.r ? this.r.emitted : 0), message: e.message });
    this.playing = false; this.prog = null; this.r = null;
  }

  onMsg(m) {
    try {
      if (m.type === 'program') this.load(m);
      else if (m.type === 'chunk') {
        if (!this.prog) return;
        if (m.at !== this.fedTo) throw Object.assign(new Error(`chunk at ${m.at}, expected ${this.fedTo}`), { stage: 'feeder' });
        const n = m.data[0].length;
        if (n > this.cap - this.fill) throw Object.assign(new Error(`ring overflow (${n} into ${this.cap - this.fill} free)`), { stage: 'feeder' });
        for (let c = 0; c < this.ch; c++) {
          const d = m.data[c], ring = this.ring[c];
          for (let i = 0, p = this.wr; i < n; i++, p = p + 1 === this.cap ? 0 : p + 1) ring[p] = d[i];
        }
        this.wr = (this.wr + n) % this.cap; this.fill += n; this.fedTo += n;
      } else if (m.type === 'eof') this.eof = true;
      else if (m.type === 'go') { if (this.prog) this.playing = true; }
      else if (m.type === 'chains') this.setChains(m.byId);
      else if (m.type === 'hear') this.setHear(m.h);
      else if (m.type === 'track') this.setTrack(m.id, m.track);
      else if (m.type === 'stop') { this.playing = false; this.prog = null; this.r = null; }
    } catch (e) { this.fail(e); }
  }

  load(m) {
    const segs = m.segs.map(s => ({ id: s.id, a: s.a, b: s.b, chain: wetChain(s.chain), track: s.track || null }));
    this.prog = { segs, loop: !!m.loop, fade: Math.max(0, m.fadeFrames | 0) };
    this.hear = m.hear === 'orig' ? 'orig' : 'fx';
    const cap = Math.ceil(this.rateHz * RING_S);
    if (!this.ring || this.cap !== cap) this.ring = Array.from({ length: this.ch }, () => new Float32Array(cap));
    this.cap = cap; this.wr = 0; this.rd = 0; this.fill = 0; this.fedTo = 0; this.eof = false;
    this.underruns = 0; this.src = 0; this.sincePos = 0; this.slow = 0; this.late = 0; this.maxMs = 0; this.outN = 0;
    this.pk = new Float64Array(this.ch); this.ss = new Float64Array(this.ch); this.mN = 0; this.grMin = 0;
    this.capture = !!m.capture;
    this.capBuf = this.capture ? Array.from({ length: this.ch }, () => new Float32Array(this.rateHz)) : null;
    this.capN = 0; this.capAt = 0;
    this.playing = false;
    this.warmQueue(segs.map(s => s.chain));
    this.startSeg(0, Math.max(0, m.first | 0));
  }

  // ---- JIT warm-up (once per stage set): a throwaway renderer runs 0.5 s of quiet noise so the first real
  // quanta of e.g. Pitch don't pay for compilation (measured 14 ms quanta before this). The real render is untouched.
  warmQueue(chains) {
    let added = false;
    for (const c of chains) {
      if (!c) continue;
      const key = stageKeys(c).join(',');
      if (this.warmed.has(key) || this.warmQ.some(q => q.key === key) || (this.warmR && this.warmKey === key)) continue;
      this.warmQ.push({ key, chain: c }); added = true;
    }
    if (!added && !this.warmR && !this.warmQ.length) this.port.postMessage({ type: 'warm', cached: true });
    else if (!this.warmR) this.warmNext();
  }

  warmNext() {
    const q = this.warmQ.shift();
    if (!q) { this.warmR = null; this.port.postMessage({ type: 'warm', cached: false }); return; }
    this.warmKey = q.key;
    this.warmR = new SliceRenderer(q.chain, { rate: this.rateHz, channels: this.ch, frames: Math.round(this.rateHz * WARM_S) }, {});
    this.warmOut = Array.from({ length: this.ch }, () => new Float32Array(BLOCK));
    this.warmSeed = 0x2545f491;
  }

  warmStep() {
    const noise = (b, k) => {
      let s = this.warmSeed;
      for (const x of b) for (let i = 0; i < k; i++) { s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0; x[i] = (s / 4294967296 - 0.5) * 0.01; }
      this.warmSeed = s; return k;
    };
    const per = this.playing ? WARM_PER_QUANTUM_PLAYING : WARM_PER_QUANTUM;
    let fin = false;
    try {
      for (let f = 0; f < per && !fin; f += BLOCK) if (!this.warmR.render(this.warmOut, BLOCK, noise)) fin = true;
      if (this.warmR.done) fin = true;
    } catch { fin = true; }
    if (fin) { this.warmed.add(this.warmKey); this.warmNext(); }
  }

  // ---- segments
  startSeg(i, offset) {
    const p = this.prog, s = p.segs[i];
    this.si = i; this.seg = s; this.r = null; this.fifo = null; this.dryLeft = 0; this.segPos = offset;
    this.origDry = false;
    const c = s.chain, len = s.b - s.a;
    if (c && this.hear === 'orig' && speedOf(c) !== 1) this.origDry = true;
    if (c && !this.origDry) {
      this.r = new SliceRenderer(c, { rate: this.rateHz, channels: this.ch, frames: len }, { fadeFrames: p.fade, start: offset, track: s.track });
      this.sp = speedOf(c);
      this.lat = this.r.latency;
      this.fifo = this.sp === 1 ? this.newFifo(this.lat + 4 * BLOCK) : null;
      this.xf = this.xfT = this.fifo && this.hear === 'orig' ? 0 : 1;
    } else {
      this.dryLeft = len - offset;
      this.xf = this.xfT = 1;
    }
  }

  newFifo(n) { return { b: Array.from({ length: this.ch }, () => new Float32Array(n)), n: 0, r: 0, cap: n }; }
  fifoPush(bufs, k) {
    const f = this.fifo;
    if (f.n + k > f.cap) { // grow (latency rose mid-segment)
      const nf = this.newFifo(Math.max(f.cap * 2, f.n + k + BLOCK));
      for (let c = 0; c < this.ch; c++) for (let i = 0; i < f.n; i++) nf.b[c][i] = f.b[c][(f.r + i) % f.cap];
      nf.n = f.n; this.fifo = nf;
    }
    const g = this.fifo;
    for (let c = 0; c < this.ch; c++) for (let i = 0, p = (g.r + g.n) % g.cap; i < k; i++, p = p + 1 === g.cap ? 0 : p + 1) g.b[c][p] = bufs[c][i];
    g.n += k;
  }

  nextSeg() {
    const p = this.prog;
    if (this.si + 1 < p.segs.length) { this.startSeg(this.si + 1, 0); return true; }
    if (p.loop) { this.startSeg(0, 0); return true; }
    return false;
  }

  /** E15 live edits: whole chains by segment id, applied from the next block. */
  setChains(byId) {
    const p = this.prog; if (!p) return;
    for (const s of p.segs) if (Object.prototype.hasOwnProperty.call(byId, s.id)) s.chain = wetChain(byId[s.id]);
    this.warmQueue(p.segs.map(s => s.chain));
    const s = this.seg, c = s.chain;
    if (this.r) {
      if (!c) {                                   // wet -> neutral
        if (this.fifo && this.lat === this.r.latency) { this.segPos = this.r.emitted; this.dryLeft = (s.b - s.a) - this.segPos; this.r = null; this.xf = this.xfT = 1; }
        else this.r.setChain(validate(null).chain); // can't align: neutral out stage to the end of this segment
        return;
      }
      this.r.setChain(c);
      const sp = speedOf(c);
      if (sp !== 1 || this.r.latency !== this.lat) { if (this.fifo) { this.fifo = null; this.xf = this.xfT = 1; } }
      this.sp = sp;
      if (this.hear === 'orig' && !this.fifo) this.port.postMessage({ type: 'reseek', why: 'tape speed changed while hearing the original' });
    } else if (c && !this.origDry && this.hear === 'orig' && speedOf(c) !== 1) {
      this.origDry = true;                        // hearing the original: a speed ≠ 1 chain stays dry here
    } else if (c && !this.origDry) {              // dry -> wet: cold start at the current position (E14)
      if (this.fifo && this.fifo.n) { this.port.postMessage({ type: 'reseek', why: 'effects switched on mid-slice' }); return; }
      const off = (s.b - s.a) - this.dryLeft;
      this.r = new SliceRenderer(c, { rate: this.rateHz, channels: this.ch, frames: s.b - s.a }, { fadeFrames: this.prog.fade, start: off, track: s.track });
      this.sp = speedOf(c); this.lat = this.r.latency;
      this.fifo = this.sp === 1 ? this.newFifo(this.lat + 4 * BLOCK) : null;
      this.xf = this.xfT = this.fifo && this.hear === 'orig' ? 0 : 1;
    } else if (this.origDry && (!c || speedOf(c) === 1)) {
      this.port.postMessage({ type: 'reseek', why: 'tape speed back to 1' });
    }
  }

  /** R19: segment `id`'s pitch track arrived. The running renderer engages from its next block. */
  setTrack(id, track) {
    const p = this.prog; if (!p) return;
    for (const s of p.segs) if (s.id === id) s.track = track || null;
    if (this.seg && this.seg.id === id && this.r) {
      this.r.setTrack(track);
      this.port.postMessage({ type: 'trackOn', id, at: this.r.emitted, late: this.r.processed > 0 });
    }
  }

  setHear(h) {
    this.hear = h === 'orig' ? 'orig' : 'fx';
    if (!this.prog) return;
    if (this.r) {
      if (this.fifo) this.xfT = this.hear === 'orig' ? 0 : 1;
      else if (this.hear === 'orig') this.port.postMessage({ type: 'reseek', why: 'tape speed ≠ 1' });
    } else if (this.origDry && this.hear === 'fx') this.port.postMessage({ type: 'reseek', why: 'tape speed ≠ 1' });
  }

  /** Next k source frames from the ring; a short ring = underrun (zeros, counted). */
  pull(bufs, k) {
    const have = Math.min(k, this.fill);
    for (let c = 0; c < this.ch; c++) {
      const ring = this.ring[c], b = bufs[c];
      for (let i = 0, p = this.rd; i < have; i++, p = p + 1 === this.cap ? 0 : p + 1) b[i] = ring[p];
      if (have < k) b.fill(0, have, k);
    }
    this.rd = (this.rd + have) % this.cap; this.fill -= have; this.src += have;
    if (have < k) { this.underruns++; this.src += k - have; }
    return have;
  }

  process(_inputs, outputs) {
    const out = outputs[0];
    if (this.warmR) this.warmStep();
    if (!this.playing || !this.prog) { for (const o of out) o.fill(0); return true; }
    const n = out[0].length, ch = this.ch, t0 = Date.now();
    let w = 0, finished = false;
    try {
      while (w < n) {
        if (this.r) {
          const fifo = this.fifo;
          const pullW = fifo ? (b, k) => { const g = this.pull(b, k); this.fifoPush(b, k); return g; } : (b, k) => this.pull(b, k);
          const got = this.r.render(out, n - w, pullW, w);
          if (fifo) {
            const g = this.fifo, step = 1 / (XF_S * this.rateHz);
            for (let i = 0; i < got; i++) {
              const p = g.r;
              if (this.xf !== 1 || this.xfT !== 1) {
                if (this.xf < this.xfT) this.xf = Math.min(this.xfT, this.xf + step); else if (this.xf > this.xfT) this.xf = Math.max(this.xfT, this.xf - step);
                const x = this.xf;
                for (let c = 0; c < ch; c++) out[c][w + i] = out[c][w + i] * x + g.b[c][p] * (1 - x);
              }
              g.r = p + 1 === g.cap ? 0 : p + 1; g.n--;
            }
          }
          w += got;
          if (this.r.done) { const mt = this.r.readMeters(); if (mt.gr < this.grMin) this.grMin = mt.gr; if (!this.nextSeg()) { finished = true; break; } }
          else if (got === 0) break;
        } else {
          const k = Math.min(n - w, this.dryLeft);
          if (k > 0) {
            let from = 0;
            const f = this.fifo;
            if (f && f.n) { // drain what the core had pulled ahead before the chain went neutral
              const d = Math.min(k, f.n);
              for (let c = 0; c < ch; c++) for (let i = 0, p = f.r; i < d; i++, p = p + 1 === f.cap ? 0 : p + 1) out[c][w + i] = f.b[c][p];
              f.r = (f.r + d) % f.cap; f.n -= d; from = d;
            }
            if (k > from) {
              this.pull(this.tmp, k - from);
              for (let c = 0; c < ch; c++) out[c].set(this.tmp[c].subarray(0, k - from), w + from);
            }
            w += k; this.dryLeft -= k; this.segPos += k;
          }
          if (this.dryLeft <= 0 && !this.nextSeg()) { finished = true; break; }
        }
      }
    } catch (e) {
      for (const o of out) o.fill(0);
      this.fail({ stage: e.stage || 'core', frame: e.frame, message: e.message });
      return true;
    }
    const dt = Date.now() - t0;
    if (dt >= 2) this.slow++;
    if (dt > this.budgetMs) this.late++;
    if (dt > this.maxMs) this.maxMs = dt;
    for (const o of out) o.fill(0, w);
    // meters on what's heard
    for (let c = 0; c < ch; c++) { const o = out[c]; let pk = this.pk[c], ss = this.ss[c]; for (let i = 0; i < w; i++) { const a = o[i] < 0 ? -o[i] : o[i]; if (a > pk) pk = a; ss += o[i] * o[i]; } this.pk[c] = pk; this.ss[c] = ss; }
    this.mN += w; this.outN += w;
    if (this.capture && w) this.tap(out, w);
    this.sincePos += n;
    if (this.sincePos >= this.rateHz / 30 || finished) this.postPos();
    if (finished) {
      if (this.capture) this.flushCap();
      this.port.postMessage({ type: 'done', frames: this.outN, underruns: this.underruns, slow: this.slow, late: this.late, maxMs: this.maxMs });
      this.playing = false; this.prog = null; this.r = null;
    }
    return true;
  }

  postPos() {
    this.sincePos = 0;
    if (this.r) { const mt = this.r.readMeters(); if (mt.gr < this.grMin) this.grMin = mt.gr; }
    const s = this.seg;
    const srcFrame = this.r ? s.a + Math.round(this.r.emitted * this.sp) : s.a + (s.b - s.a) - this.dryLeft;
    const n = Math.max(1, this.mN);
    this.port.postMessage({
      type: 'pos', src: this.src, srcFrame, seg: s.id, ctxT: currentTime + 128 / sampleRate,
      peak: Array.from(this.pk), rms: Array.from(this.ss, v => Math.sqrt(v / n)), gr: this.grMin,
      underruns: this.underruns, slow: this.slow, late: this.late, ring: this.fill, wet: !!this.r, xf: this.xf,
    });
    this.pk.fill(0); this.ss.fill(0); this.mN = 0; this.grMin = 0;
  }

  tap(out, w) {
    for (let i = 0; i < w;) {
      const k = Math.min(w - i, this.capBuf[0].length - this.capN);
      for (let c = 0; c < this.ch; c++) this.capBuf[c].set(out[c].subarray(i, i + k), this.capN);
      this.capN += k; i += k;
      if (this.capN === this.capBuf[0].length) this.flushCap();
    }
  }

  flushCap() {
    if (!this.capN) return;
    const data = this.capBuf.map(b => b.slice(0, this.capN));
    this.port.postMessage({ type: 'cap', at: this.capAt, data }, data.map(d => d.buffer));
    this.capAt += this.capN; this.capN = 0;
  }
}

registerProcessor('tape-fx', TapeFx);
