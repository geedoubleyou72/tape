/**
 * TAPE DSP core (docs/M8-ARCH.md): ONE host-agnostic renderer for a slice's chain.
 * Hosted by renderer/fx/fx-worklet.mjs (preview, AudioWorklet) and main/audio/render.worker.mjs (export,
 * Node worker). Same code, same block size, same chain JSON -> the export is the preview, sample for sample.
 *
 *   const r = new SliceRenderer(chain, { rate, channels, frames }, { fadeFrames, start });
 *   while (!r.done) w = r.render(out, n, pull);   // out: Float32Array per channel, n <= BLOCK
 *   pull(bufs, k): host fills bufs[c][0..k) with the next k SOURCE frames of the slice, returns frames filled.
 *
 * Rules carried here (not in the hosts): D19 fixed stage order · E4 identity stages skipped · E6 latency
 * compensation (zeros fed past the slice end, first L output frames dropped) · E7 no tails (output stops at
 * slice end ÷ speed) · E8 edge fades as the last stage · E14 start > 0 = cold start mid-slice (preview seek).
 * Stage contract: constructor(chain, rate, channels) · latency · update(chain) -> false = rebuild me ·
 * process(x, n, t) on planar Float64 x, t = stage-time index of x[.][0]. Pitch instead: produce(x, n, srcPull).
 * M13 (docs/M12-ARCH.md): chain v2, D38 order with the Robot rack (R1/R3), LFOs via lib/mod.mjs. After every
 * build/update the core sets st.obj.mod (the chain's ModBus) and st.obj.lup (latency of the stages before it), so a
 * stage evaluates an LFO at output frame τ = t + i − lup (R13). Unmodulated stages never look at mod (R17).
 * opts.track (M14): the slice's pitch track for Robot pitch / Follow voice, handed to the stages that need it.
 * setTrack(track) (M14 step 2, R19): a track that arrives after the preview started — those stages engage from the
 * next block (the preview flags that play "not export-exact"; an export always has its track from frame 0).
 */
import { validate, isNeutral, robotOn, modulated } from './chain.mjs';
import { ModBus } from './lib/mod.mjs';
import { PitchStage } from './stages/pitch.mjs';
import { EqStage } from './stages/eq.mjs';
import { Tone808Stage } from './stages/tone808.mjs';
import { ChorusStage } from './stages/chorus.mjs';
import { FlangerStage } from './stages/flanger.mjs';
import { EchoStage } from './stages/echo.mjs';
import { DelayStage } from './stages/delay.mjs';
import { OutputStage } from './stages/output.mjs';
import { VoiceStage } from './stages/voice.mjs';
import { VocoderStage } from './stages/vocoder.mjs';
import { RingStage } from './stages/ring.mjs';
import { ResonStage } from './stages/reson.mjs';
import { CrushStage } from './stages/crush.mjs';

export const BLOCK = 128;

/** Stage constructors (R1 order). 'voice' = Robot pitch (ρ from the M14 tune curve) + Formant on one STFT. */
const BUILT = {
  pitch: PitchStage, voice: VoiceStage, vocoder: VocoderStage, ring: RingStage, reson: ResonStage, crush: CrushStage,
  eq: EqStage, tone808: Tone808Stage, chorus: ChorusStage, flanger: FlangerStage, echo: EchoStage, delay: DelayStage, out: OutputStage,
};
/** Stage key -> the name a CoreError carries (R22: robot stages open Robot on that tab, D35). */
export const ERROR_STAGE = { voice: 'robot.formant', vocoder: 'robot.vocoder', ring: 'robot.ring', reson: 'robot.reson', crush: 'robot.crush' };
const errStage = (key, c) => (key === 'voice' && c && robotOn(c, 'tune') ? 'robot.tune' : ERROR_STAGE[key] || key);

export class CoreError extends Error {
  constructor(stage, message, frame) { super(message); this.stage = stage; this.frame = frame; }
}

/**
 * Keys of the stages this chain needs, in R1 order. E4: an "on" effect at its identity value is skipped,
 * unless an active LFO targets it (R18). Robot stages need Robot on too (R3). Robot pitch + Formant = one 'voice' stage.
 */
export function stageKeys(c) {
  const k = [], r = c.robot;
  const want = (on, ident, g) => on && (!ident || modulated(c, g));
  if (want(c.pitch.on, c.pitch.st === 0 && c.pitch.speed === 1, 'pitch')) k.push('pitch');
  if (want(robotOn(c, 'tune'), r.tune.strength === 0, 'tune') || want(robotOn(c, 'formant'), r.formant.shift === 0, 'formant')) k.push('voice');
  if (want(robotOn(c, 'vocoder'), r.vocoder.mix === 0, 'vocoder')) k.push('vocoder');
  if (want(robotOn(c, 'ring'), r.ring.mix === 0, 'ring')) k.push('ring');
  if (want(robotOn(c, 'reson'), r.reson.mix === 0, 'reson')) k.push('reson');
  if (want(robotOn(c, 'crush'), r.crush.mix === 0, 'crush')) k.push('crush');
  if (want(c.eq.on, c.eq.g.every(g => g === 0), 'eq')) k.push('eq');
  if (want(c.tone808.on, c.tone808.sub === 0, 'tone808')) k.push('tone808');
  if (want(c.chorus.on, c.chorus.mix === 0, 'chorus')) k.push('chorus');
  if (want(c.flanger.on, c.flanger.mix === 0, 'flanger')) k.push('flanger');
  if (want(c.echo.on, c.echo.mix === 0, 'echo')) k.push('echo');
  if (want(c.delay.on, c.delay.mix === 0, 'delay')) k.push('delay');
  k.push('out'); // always last (A3.2: Output has no power light)
  return k;
}

/** Output frames for a slice of `frames` source frames (Tape speed changes length; nothing else does). */
export function outFramesFor(c, frames) {
  return stageKeys(c).includes('pitch') ? Math.round(frames / c.pitch.speed) : frames;
}

export class SliceRenderer {
  /**
   * chain: chain JSON (validated here) · info: { rate, channels, frames } (frames = slice length in source frames)
   * opts: { fadeFrames (A1 edge fades; 0 = none), start (source frame inside the slice to start from; preview seek) }
   */
  constructor(chain, info, opts = {}) {
    const v = validate(chain);
    if (!v.ok) throw new CoreError('chain', v.error, 0);
    this.chain = v.chain;
    this.fixes = v.fixes;
    this.neutral = isNeutral(this.chain);
    this.rate = info.rate;
    this.ch = info.channels;
    this.srcFrames = info.frames;
    this.fadeFrames = Math.max(0, opts.fadeFrames | 0);
    this.track = opts.track || null;
    this.mod = new ModBus(this.chain, this.rate);
    this.stages = this._build(this.chain);
    this._wire();
    this.latency = this._latency();
    this.outFrames = outFramesFor(this.chain, this.srcFrames);
    const start = Math.max(0, Math.min(this.srcFrames, opts.start | 0));
    const speed = this.stages[0].key === 'pitch' ? this.chain.pitch.speed : 1;
    this.inPos = start;                                // source frames pulled (slice-relative)
    this.emitted = start ? Math.min(this.outFrames, Math.round(start / speed)) : 0; // output index (slice-relative)
    this.processed = this.emitted;                     // stage-time index (incl. the L dropped frames)
    this.dropLeft = this.latency;                      // latency frames still to drop
    if (this.stages[0].key === 'pitch') this.stages[0].obj.out0 = this.emitted; // LFO clock for pitch.st (R16)
    this.inBuf = Array.from({ length: this.ch }, () => new Float32Array(BLOCK));
    this.x = Array.from({ length: this.ch }, () => new Float64Array(BLOCK));
  }

  get done() { return this.emitted >= this.outFrames; }

  _latency() { return this.stages.reduce((s, st) => s + st.obj.latency, 0); }

  _make(key, c) {
    const Ctor = BUILT[key];
    if (!Ctor) throw new CoreError(errStage(key, c), `The ${errStage(key, c)} effect isn't built yet.`, 0);
    const keys = stageKeys(c);
    return { key, obj: new Ctor(c, this.rate, this.ch, { track: this.track, pitch: keys.includes('pitch'), outFrames: outFramesFor(c, this.srcFrames) }) };
  }

  /** Hand every stage the chain's ModBus and the latency in front of it (R13). */
  _wire() {
    let lup = 0;
    for (const st of this.stages) { st.obj.mod = this.mod; st.obj.lup = lup; lup += st.obj.latency; }
  }

  _build(c) { return stageKeys(c).map(key => this._make(key, c)); }

  /** E15: a whole new chain, applied from the next block. Stages that stay keep their state; update() = false rebuilds. */
  setChain(chain) {
    const v = validate(chain);
    if (!v.ok) throw new CoreError('chain', v.error, this.emitted);
    const keys = stageKeys(v.chain), old = new Map(this.stages.map(s => [s.key, s.obj]));
    const hasPitch = keys.includes('pitch');
    this.stages = keys.map(key => {
      const o = old.get(key);
      if (o && o.update(v.chain, { pitch: hasPitch, outFrames: outFramesFor(v.chain, this.srcFrames) }) !== false) return { key, obj: o };
      const st = this._make(key, v.chain);
      if (key === 'pitch') st.obj.out0 = this.emitted;
      return st;
    });
    this.chain = v.chain;
    this.neutral = isNeutral(v.chain);
    this.mod = new ModBus(v.chain, this.rate);
    this._wire();
    // Length follows the new speed from here on (preview only; an export never changes chain mid-render).
    const sp = hasPitch ? v.chain.pitch.speed : 1;
    const srcLeft = this.srcFrames - this.inPos;
    this.outFrames = Math.max(this.emitted, this.emitted + Math.round(srcLeft / sp));
    this.latency = this._latency(); // a latency change mid-preview shifts the audio once; never happens in an export
  }

  /** R19: the slice's pitch track arrived mid-preview; stages that use it engage from the next block. */
  setTrack(track) {
    this.track = track || null;
    for (const st of this.stages) if (typeof st.obj.setTrack === 'function') st.obj.setTrack(this.track);
  }

  /** Output meters since the last call ({ peak[], rms[], gr }). */
  readMeters() { return this.stages[this.stages.length - 1].obj.readMeters(); }

  /** Source pull for the pitch stage and the plain path: always k frames, zeros past the slice end (E6 flush). */
  _srcPull(bufs, k, pull) {
    const s = Math.max(0, Math.min(k, this.srcFrames - this.inPos));
    const got = s > 0 ? (pull(bufs, s) | 0) : 0;
    for (let c = 0; c < this.ch; c++) bufs[c].fill(0, got, k);
    this.inPos += s;
    return k;
  }

  /**
   * Render up to n (<= BLOCK) output frames into out[c][at..). Returns frames written (< n only at the end).
   * pull(bufs, k) must fill bufs[c][0..k) with the next k source frames and return k (fewer = underrun:
   * the host's problem to report; the rest is zero).
   */
  render(out, n, pull, at = 0) {
    if (n > BLOCK) throw new CoreError('host', `render() takes at most ${BLOCK} frames, got ${n}`, this.emitted);
    const ch = this.ch;
    const F = Math.min(this.fadeFrames, Math.floor(this.outFrames / 2));
    const srcPull = (b, k) => this._srcPull(b, k, pull);
    let w = 0;
    while (w < n && this.emitted < this.outFrames) {
      const m = Math.min(n - w, this.outFrames - this.emitted + this.dropLeft);
      const first = this.stages[0];
      if (first.key === 'pitch') {
        try { first.obj.produce(this.x, m, srcPull); }
        catch (e) { throw e instanceof CoreError ? e : new CoreError('pitch', e.message, this.emitted); }
      } else {
        srcPull(this.inBuf, m);
        for (let c = 0; c < ch; c++) { const s = this.inBuf[c], x = this.x[c]; for (let i = 0; i < m; i++) x[i] = s[i]; }
      }
      for (const st of this.stages) {
        if (st.key === 'pitch') continue;
        try { st.obj.process(this.x, m, this.processed); }
        catch (e) { throw e instanceof CoreError ? e : new CoreError(errStage(st.key, this.chain), e.message, this.emitted); }
      }
      for (let i = 0; i < m; i++) {
        if (this.dropLeft > 0) { this.dropLeft--; continue; }
        if (this.emitted >= this.outFrames) break;
        const idx = this.emitted;
        let g = 1;
        if (F > 0) {
          if (idx < F) g = idx / F;
          const fromEnd = this.outFrames - 1 - idx;
          if (fromEnd < F) g = Math.min(g, fromEnd / F);
        }
        for (let c = 0; c < ch; c++) out[c][at + w] = g === 1 ? this.x[c][i] : this.x[c][i] * g;
        w++;
        this.emitted++;
      }
      this.processed += m;
    }
    return w;
  }
}
