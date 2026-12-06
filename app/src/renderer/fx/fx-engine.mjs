/**
 * Preview engine (renderer side): AudioContext at the source's sample rate (E11), the 'tape-fx' AudioWorklet,
 * an AnalyserNode for the EQ panel's live spectrum, and the feeder (E10) that streams PCM by HTTP Range from
 * tape-media:// in 1 s chunks, ~4 s ahead. Loaded as an ES module from tape-app://dsp/renderer/fx/fx-engine.mjs (E12).
 *
 *   const fx = await FxEngine.create({ rate, channels });
 *   const run = fx.play({ url, fmt, segs:[{id,a,b,chain|null}], first, loop, fadeFrames, hear, onPos, onEvent });
 *   run.done -> resolves at the end of a non-loop program, rejects { code: 'stopped' | 'render_failed' | 'engine_lost' }
 *   fx.setChains({ [id]: chain }) · fx.setHear('fx'|'orig') · fx.setTrack(id, track) · fx.stop() · fx.close()
 *   fx.playSlice({ url, fmt, a, b, chain, track, fadeFrames, capture, onPos })   // one slice, resolves with stats (gate proof)
 * segs[i].track (M14): the segment's pitch track (main/audio/track.js via ed:track) when it was ready before Play;
 * otherwise setTrack() hands it over when it arrives (R19) and onEvent gets { type: 'trackOn', id, at, late }.
 * fmt = { bits, float, channels, blockAlign, dataOffset } from the editor's open result.
 * Segments are contiguous source ranges (segs[i].b === segs[i+1].a); the feed is one continuous stream:
 * [segs[0].a + first, last.b), then — with loop — [segs[0].a, last.b) again and again.
 */
import { decode } from '../../shared/dsp/pcm.mjs';

const AHEAD_S = 4;

export class FxEngine {
  /** muted: the graph runs at gain 0 (proof runs; the capture tap is inside the worklet, before this gain). */
  static async create({ rate, channels, muted = false }) {
    const ctx = new AudioContext({ sampleRate: rate, latencyHint: 'playback' });
    try {
      await ctx.audioWorklet.addModule(new URL('./fx-worklet.mjs', import.meta.url).href);
      const node = new AudioWorkletNode(ctx, 'tape-fx', {
        numberOfInputs: 0, numberOfOutputs: 1, outputChannelCount: [channels],
        processorOptions: { rate, channels },
      });
      const eng = new FxEngine(ctx, node, rate, channels);
      await eng._ready;
      eng.analyser = new AnalyserNode(ctx, { fftSize: 4096, smoothingTimeConstant: 0.6, minDecibels: -96, maxDecibels: 0 });
      eng.gain = new GainNode(ctx, { gain: muted ? 0 : 1 });
      node.connect(eng.analyser);
      node.connect(eng.gain).connect(ctx.destination);
      return eng;
    } catch (e) { try { await ctx.close(); } catch { /* */ } throw e; }
  }

  constructor(ctx, node, rate, channels) {
    this.ctx = ctx; this.node = node; this.rate = rate; this.ch = channels;
    this.job = null;
    this.closing = false;
    this._ready = new Promise(res => { this._onReady = res; });
    node.port.onmessage = e => this._msg(e.data);
    node.onprocessorerror = () => this._fail({ stage: 'worklet', frame: 0, message: 'the audio worklet stopped (processorerror)' });
    // Output device lost / changed under a running preview (A3.9 "Can't play through the effects").
    ctx.onstatechange = () => {
      if (this.closing || !this.job || this.job.pausing) return;
      if (ctx.state === 'interrupted' || ctx.state === 'closed') this._fail({ stage: 'device', frame: 0, message: `AudioContext state "${ctx.state}"`, code: 'engine_lost' });
    };
    if ('onerror' in ctx) ctx.onerror = e => this._fail({ stage: 'device', frame: 0, message: `AudioContext error: ${e && e.message || 'render error'}`, code: 'engine_lost' });
  }

  get outputLatency() { return (this.ctx.outputLatency || 0) + (this.ctx.baseLatency || 0); }
  get playing() { return !!this.job; }

  _msg(m) {
    if (m.type === 'ready') { this.workletRate = m.sampleRate; this._onReady(); return; }
    const j = this.job;
    if (m.type === 'warm') { if (j) { j.warm = m; if (j.onWarm) j.onWarm(); } return; }
    if (!j) return;
    if (m.type === 'pos') { j.src = m.src; j.underruns = m.underruns; if (j.onPos) j.onPos(m); this._feed(); }
    else if (m.type === 'cap') j.caps.push(m);
    else if (m.type === 'reseek') { if (j.onEvent) j.onEvent(m); }
    else if (m.type === 'trackOn') { (j.trackOn ||= []).push(m); if (j.onEvent) j.onEvent(m); }
    else if (m.type === 'done') this._finish(m);
    else if (m.type === 'error') this._fail(m);
  }

  /** Start a program (see header). Returns { done: Promise }. Replaces whatever was playing. */
  play({ url, fmt, segs, first = 0, loop = false, fadeFrames = 0, hear = 'fx', capture = false, onPos = null, onEvent = null }) {
    if (this.job) this.stop();
    const a0 = segs[0].a + first, end = segs[segs.length - 1].b;
    const j = this.job = {
      url, fmt, a0, loopA: segs[0].a, firstLen: end - a0, loopLen: end - segs[0].a, loop: !!loop,
      capture, onPos, onEvent, caps: [], src: 0, fedTo: 0, fetching: false, underruns: 0, t0: 0, chunk: this.rate, done: null, warm: null,
    };
    j.promise = new Promise((res, rej) => { j.done = { res, rej }; });
    j.promise.catch(() => {}); // callers that don't await still get a handled rejection
    (async () => {
      const warm = new Promise(res => { j.onWarm = res; });
      this.node.port.postMessage({ type: 'program', segs: segs.map(s => ({ id: s.id, a: s.a, b: s.b, chain: s.chain || null, track: s.track || null })), first, loop: j.loop, fadeFrames, capture, hear });
      if (this.ctx.state !== 'running') await this.ctx.resume();
      // prefill 2 chunks so the first blocks never underrun; wait for the JIT warm-up (once per stage set)
      await this._fetchChunk(j); await this._fetchChunk(j);
      if (!j.warm) await Promise.race([warm, j.promise.catch(() => {})]);
      if (this.job !== j) return;
      j.t0 = performance.now();
      j.stats0 = this.playbackStats();
      this.node.port.postMessage({ type: 'go' });
      this._feed();
    })().catch(e => { if (this.job === j) this._fail({ stage: 'feeder', frame: j.fedTo, message: e.message }); });
    return { done: j.promise };
  }

  /** One slice through `chain` from its start; resolves with { frames, underruns, slow, maxMs, glitches, wallMs, captured }. */
  async playSlice({ url, fmt, a, b, chain, track = null, fadeFrames = 0, capture = false, onPos = null, onEvent = null }) {
    return this.play({ url, fmt, segs: [{ id: 0, a, b, chain, track }], first: 0, loop: false, fadeFrames, hear: 'fx', capture, onPos, onEvent }).done;
  }

  /** E15: whole chains by segment id (null = no effects); applied by the worklet from its next block. */
  setChains(byId) { if (this.job) this.node.port.postMessage({ type: 'chains', byId }); }
  /** R19: segment `id`'s pitch track, arrived after Play. */
  setTrack(id, track) { if (this.job) this.node.port.postMessage({ type: 'track', id, track }); }
  /** E13: 'fx' | 'orig'. */
  setHear(h) { if (this.job) this.node.port.postMessage({ type: 'hear', h }); }

  /** Live output spectrum (dB per bin) for the EQ panel, or null when nothing plays. */
  spectrum(buf) { if (!this.job || !this.analyser) return null; this.analyser.getFloatFrequencyData(buf); return buf; }

  /** Chromium's output-glitch counters where available (AudioContext.playbackStats), else null. */
  playbackStats() {
    const s = this.ctx.playbackStats;
    return s && typeof s.underrunEvents === 'number' ? { underrunEvents: s.underrunEvents, underrunDuration: s.underrunDuration } : null;
  }

  stop() {
    if (!this.job) return;
    this.node.port.postMessage({ type: 'stop' });
    const j = this.job; this.job = null;
    j.done.rej(Object.assign(new Error('stopped'), { code: 'stopped' }));
  }

  async close() { this.closing = true; this.stop(); try { await this.ctx.close(); } catch { /* already closed */ } }

  _feed() {
    const j = this.job;
    if (!j || j.fetching || (!j.loop && j.fedTo >= j.firstLen)) return;
    if (j.fedTo - j.src >= AHEAD_S * this.rate) return;
    this._fetchChunk(j).then(() => this._feed(), e => this._fail({ stage: 'feeder', frame: j.fedTo, message: e.message }));
  }

  /** Next chunk of the virtual feed (never crosses the loop seam). */
  async _fetchChunk(j) {
    if ((!j.loop && j.fedTo >= j.firstLen) || j.fetching) return;
    j.fetching = true;
    try {
      let srcAt, room;
      if (j.fedTo < j.firstLen) { srcAt = j.a0 + j.fedTo; room = j.firstLen - j.fedTo; }
      else { const u = (j.fedTo - j.firstLen) % j.loopLen; srcAt = j.loopA + u; room = j.loopLen - u; }
      const n = Math.min(j.chunk, room), ba = j.fmt.blockAlign;
      if (n <= 0) return;
      const start = j.fmt.dataOffset + srcAt * ba, end = start + n * ba - 1;
      const r = await fetch(j.url, { headers: { Range: `bytes=${start}-${end}` } });
      if (r.status !== 206) throw new Error(`media server answered ${r.status} to a range request`);
      const buf = new Uint8Array(await r.arrayBuffer());
      if (buf.byteLength !== n * ba) throw new Error(`short read: ${buf.byteLength} of ${n * ba} bytes at frame ${srcAt}`);
      if (this.job !== j) return;
      const data = decode(buf, j.fmt, n);
      this.node.port.postMessage({ type: 'chunk', at: j.fedTo, data }, data.map(d => d.buffer));
      j.fedTo += n;
      if (!j.loop && j.fedTo >= j.firstLen) this.node.port.postMessage({ type: 'eof' });
    } finally { j.fetching = false; }
  }

  _finish(m) {
    const j = this.job; this.job = null;
    let captured = null;
    if (j.capture) {
      captured = Array.from({ length: this.ch }, () => new Float32Array(m.frames));
      for (const c of j.caps) for (let k = 0; k < this.ch; k++) captured[k].set(c.data[k], c.at);
    }
    const st = this.playbackStats(), glitches = st && j.stats0 ? st.underrunEvents - j.stats0.underrunEvents : null;
    j.done.res({ frames: m.frames, underruns: m.underruns, slow: m.slow, late: m.late, maxMs: m.maxMs, glitches, trackOn: j.trackOn || null, warm: j.warm, wallMs: performance.now() - j.t0, captured });
  }

  _fail(m) {
    const j = this.job; if (!j) return;
    this.job = null;
    this.node.port.postMessage({ type: 'stop' });
    j.done.rej(Object.assign(new Error(m.message), { code: m.code || 'render_failed', stage: m.stage, frame: m.frame }));
  }
}
