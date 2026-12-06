/**
 * Effects bar (DESIGN §A3, approved 2026-11-27; §A4 robot stages + modulators, approved 2026-11-28) + the editor's
 * playback through the effects engine (M8 E10–E15). UI ported from design/editor-fx-mockup.html (A3) and
 * design/editor-robot-mockup.html (A4): same markup, classes and keyboard map; the mockups' simulated chain is
 * replaced by the real chain JSON v2 (shared/dsp/chain.mjs), their simulated LFO by the real ModBus (lib/mod.mjs).
 * Loaded by editor.js from tape-app://dsp/renderer/fx/fx-bar.mjs; install(E) gets the editor's state and helpers.
 *
 * Where chains live (E19): slice r -> r.fx = { c: chain JSON, pn: preset name | null, ed: edited since loaded }.
 * No slices -> S.fileFx (Whole file). They ride in the editor's undo snapshots and the per-file session cache.
 * M14 (docs/M12-ARCH.md R5/R19/R20): Robot pitch and Vocoder "Follow voice" use the slice's pitch track from main
 * (ed:track, cached there and shared with the export). It's requested when such a chain is first seen; a Play that
 * starts before it's ready passes through until it arrives (logged as not export-exact). The Robot pitch scope draws the
 * real voice trace and the tuned output from the same tune curve the engine uses. "Preview dropouts · export OK" =
 * ≥ 3 missed audio deadlines in 10 s (worklet late quanta + ring underruns + device glitches where reported).
 */
import * as CH from '../../shared/dsp/chain.mjs';
import { builtins } from '../../shared/dsp/builtins.mjs';
import { delayMs } from '../../shared/dsp/stages/delay.mjs';
import { TAIL_DB } from '../../shared/dsp/stages/echo.mjs';
import { EQ_Q } from '../../shared/dsp/stages/eq.mjs';
import { coeffs, magDb } from '../../shared/dsp/lib/biquad.mjs';
import { ModBus, lfoHz, shape as lfoShape } from '../../shared/dsp/lib/mod.mjs';
import { mtof } from '../../shared/dsp/lib/notes.mjs';
import { buildTuneCurve } from '../../shared/dsp/lib/tunecurve.mjs';
import { FxEngine } from './fx-engine.mjs';

const sgn = v => (v > 0 ? '+' : v < 0 ? '−' : '') + Math.abs(v);
const fx1 = (v, d = 1) => { const n = Number(v.toFixed(d)); return (n > 0 ? '+' : n < 0 ? '−' : '') + Math.abs(n).toFixed(d); };
const hz = v => v >= 1000 ? `${(v / 1000).toFixed(v >= 10000 ? 0 : 1)} kHz` : `${Math.round(v)} Hz`;
const ms = v => v >= 1000 ? `${(v / 1000).toFixed(2)} s` : `${Math.round(v)} ms`;
const pct = v => `${Math.round(v)}%`;
const EQL = ['31', '62', '125', '250', '500', '1k', '2k', '4k', '8k', '16k'];
const NOTES = [['1/4', '1/4'], ['1/8', '1/8'], ['1/8d', '1/8 dot'], ['1/16', '1/16'], ['1/4t', '1/4 trip']];
const NOTE_N = ['C', 'C♯', 'D', 'D♯', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'A♯', 'B'];
const noteFmt = v => `${CH.noteName(Math.round(v))} · ${hz(mtof(Math.round(v)))}`;
const SCN = ['Major', 'Minor', 'Pentatonic', 'Chromatic']; // CH.SCALES order
const SC_PC = { major: [0, 2, 4, 5, 7, 9, 11], minor: [0, 2, 3, 5, 7, 8, 10], pentatonic: [0, 3, 5, 7, 10], chromatic: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11] };
const LNK = Object.keys(CH.LFO_NOTES), LNL = ['4 bars', '2 bars', '1 bar', '1/2', '1/4', '1/8', '1/16'];
const P = (k, l, min, max, def, step, fmt, o = {}) => ({ k, l, min, max, def, step, fmt, scale: 'lin', ...o });
/** Chain groups in the strip (A4.1): 1 Pitch → 2 Robot → 3 EQ … 9 Out │ meter │ 0 Mod. */
const MODS = [
  { k: 'pitch', n: 'Pitch', s: 'Pitch', desc: 'Pitch keeps the length. Tape speed changes pitch and length together, like a turntable.', p: [
    P('st', 'Pitch', -12, 12, 0, 1, v => `${fx1(v, v % 1 ? 1 : 0)} st`, { bip: 0, fine: 0.1 }),
    P('speed', 'Tape speed', 0.5, 2, 1, 0.01, v => `${v.toFixed(2)}×`, { bip: 1, scale: 'log' })] },
  { k: 'robot', n: 'Robot', s: 'Robot', group: true, desc: '' },
  { k: 'eq', n: 'EQ', s: 'EQ', desc: '10 bands, ±12 dB. Drag a band, or arrow keys: ↑/↓ 0.5 dB, Shift 3 dB, Backspace resets.' },
  { k: 'tone808', n: '808 Tone', s: '808 Tone', xs: '808', desc: 'Adds a tuned sub under the audio, plus drive and punch on the hits.', p: [
    P('sub', 'Sub', 0, 100, 50, 1, pct), P('tune', 'Tune', 30, 80, 45, 1, v => `${Math.round(v)} Hz`),
    P('boom', 'Boom', 50, 2000, 400, 10, ms, { scale: 'log' }), P('drive', 'Drive', 0, 100, 20, 1, pct), P('punch', 'Punch', 0, 100, 30, 1, pct)] },
  { k: 'chorus', n: 'Chorus', s: 'Chorus', desc: 'Detuned copies that drift against the original. Wider with more voices.', p: [
    P('rate', 'Rate', 0.1, 5, 0.8, 0.01, v => `${v.toFixed(2)} Hz`, { scale: 'log' }), P('depth', 'Depth', 0, 100, 40, 1, pct), P('mix', 'Mix', 0, 100, 35, 1, pct)] },
  { k: 'flanger', n: 'Flanger', s: 'Flange', desc: 'A short sweeping delay. Feedback below zero sounds hollow, above zero metallic.', p: [
    P('rate', 'Rate', 0.05, 5, 0.25, 0.01, v => `${v.toFixed(2)} Hz`, { scale: 'log' }), P('depth', 'Depth', 0, 100, 60, 1, pct),
    P('fb', 'Feedback', -95, 95, 50, 1, v => `${sgn(Math.round(v))}%`, { bip: 0 }), P('mix', 'Mix', 0, 100, 50, 1, pct)] },
  { k: 'echo', n: 'Echo', s: 'Echo', desc: 'Repeats that fade and darken, like a canyon. Tone sets how fast they lose their top.', p: [
    P('time', 'Time', 50, 1500, 380, 5, ms, { scale: 'log' }), P('repeats', 'Repeats', 1, 12, 4, 1, v => `${Math.round(v)}`),
    P('tone', 'Tone', 1000, 12000, 4500, 100, hz, { scale: 'log' }), P('mix', 'Mix', 0, 100, 30, 1, pct)] },
  { k: 'delay', n: 'Delay', s: 'Delay', desc: 'Exact, timed repeats. Sync locks the time to the slice tempo (shared with the LFOs).', p: [
    P('ms', 'Time', 1, 2000, 250, 1, ms, { scale: 'log' }), P('fb', 'Feedback', 0, 95, 35, 1, pct), P('mix', 'Mix', 0, 100, 25, 1, pct)] },
  { k: 'out', n: 'Output', s: 'Out', always: true, desc: 'Volume, then the limiter that keeps stacked boosts from clipping.', p: [
    P('vol', 'Volume', -24, 12, 0, 0.5, v => `${fx1(v)} dB`, { bip: 0 }), P('ceil', 'Ceiling', -6, 0, -1, 0.1, v => `${fx1(v)} dBTP`)] },
  { k: 'mod', n: 'Modulators', s: 'Mod', side: true, nopow: true, desc: '' },
];
const MOD = Object.fromEntries(MODS.map(m => [m.k, m]));
const CHAIN = MODS.filter(m => !m.side); // the 9 chips on the wire; keys 1–9 (A4.12)
const FXK = MODS.filter(m => !m.always && !m.group && !m.side).map(m => m.k); // plain groups with a power switch
/** The six robot stages (A4.2), in signal order (CH.ROBOT). Field names = the chain's (robot.<k>.<field>). */
const STG = [
  { k: 'tune', n: 'Robot pitch', s: 'Tune', desc: 'Monotone holds the voice on one note. Hard tune snaps it to the nearest note in a key.', p: [
    P('note', 'Note', 36, 72, 45, 1, noteFmt, { list: true }), P('strength', 'Strength', 0, 100, 100, 1, pct), P('glide', 'Glide', 0, 500, 20, 5, ms),
    P('key', 'Key', 0, 11, 9, 1, v => NOTE_N[Math.round(v)], { list: true }), P('scale', 'Scale', 0, 3, 1, 1, v => SCN[Math.round(v)], { list: true, en: CH.SCALES }),
    P('speed', 'Speed', 0, 200, 0, 1, v => Math.round(v) ? `${Math.round(v)} ms` : '0 ms · hard')],
    segs: [{ k: 'mode', l: 'Mode', opts: [['mono', 'Monotone'], ['hard', 'Hard tune']] }] },
  { k: 'formant', n: 'Formant', s: 'Formant', desc: 'Moves the vowel resonances, not the note: down is a bigger head, up a smaller one.', p: [
    P('shift', 'Shift', -12, 12, 0, 0.5, v => `${fx1(v, v % 1 ? 1 : 0)} st`, { bip: 0, fine: 0.1 })] },
  { k: 'vocoder', n: 'Vocoder', s: 'Vocoder', desc: 'A built-in synth speaks your words: the voice shapes the synth, band by band.', p: [
    P('note', 'Note', 24, 72, 38, 1, noteFmt, { list: true }), P('bands', 'Bands', 8, 32, 16, 4, v => `${Math.round(v)}`, { list: true }),
    P('att', 'Attack', 1, 100, 5, 1, ms, { scale: 'log' }), P('rel', 'Release', 10, 500, 60, 1, ms, { scale: 'log' }),
    P('sib', 'Sibilance', 0, 100, 40, 1, pct), P('mix', 'Mix', 0, 100, 100, 1, pct)],
    segs: [{ k: 'carrier', l: 'Carrier', opts: [['saw', 'Saw'], ['buzz', 'Buzz'], ['chord', 'Chord']] }, { k: 'follow', l: 'Carrier pitch', opts: [['fixed', 'Fixed note'], ['follow', 'Follow voice']], bool: true }] },
  { k: 'ring', n: 'Ring mod', s: 'Ring', desc: 'Multiplies the voice by a tone. Low settings warble; 30 Hz is the classic robot.', p: [
    P('freq', 'Frequency', 20, 2000, 30, 1, hz, { scale: 'log' }), P('mix', 'Mix', 0, 100, 100, 1, pct)],
    segs: [{ k: 'shape', l: 'Shape', opts: [['sine', 'Sine'], ['square', 'Square']] }] },
  { k: 'reson', n: 'Resonator', s: 'Reson', desc: 'A tuned metal tube: rings at one note and its overtones. More feedback, longer ring.', p: [
    P('note', 'Note', 36, 84, 57, 1, noteFmt, { list: true }), P('hz', 'Frequency', 40, 4000, 220, 1, hz, { scale: 'log' }),
    P('fb', 'Feedback', 0, 98, 85, 1, pct), P('damp', 'Damping', 0, 100, 30, 1, pct), P('mix', 'Mix', 0, 100, 50, 1, pct)],
    segs: [{ k: 'by', l: 'Tune by', opts: [['note', 'Note'], ['hz', 'Hz']] }] },
  { k: 'crush', n: 'Bitcrusher', s: 'Crush', desc: 'Fewer bits add grit; a lower rate adds the bright, aliased 8-bit edge.', p: [
    P('bits', 'Bits', 1, 16, 8, 1, v => `${Math.round(v)} bit`), P('rate', 'Rate', 500, 48000, 8000, 10, hz, { scale: 'log' }), P('mix', 'Mix', 0, 100, 100, 1, pct)] },
];
const STM = Object.fromEntries(STG.map(m => [m.k, m]));
const RST = CH.ROBOT;
const isStage = k => RST.includes(k);
/** A4.9 pitch-tracker states. UNVOICED_WARN = the share of non-silent hops with no steady pitch that shows the warning. */
const TRK_LOADING = 'Finding the voice\'s pitch — first pass over this slice, about a second.', UNVOICED_WARN = 25;
/** R20: missed audio deadlines in DROP_WIN_MS that show "Preview dropouts · export OK". */
const DROP_N = 3, DROP_WIN_MS = 10000;
/** LFO controls (A4.3) and the slice tempo (A4.7 Tempo + Tap). */
const LFP = {
  hz: P('hz', 'Rate', 0.05, 20, 1, 0.01, v => v < 1 ? `${v.toFixed(2)} Hz` : `${v.toFixed(1)} Hz`, { scale: 'log' }),
  notei: P('notei', 'Every', 0, 6, 4, 1, i => LNL[Math.round(i)], { list: true }), depth: P('depth', 'Depth', 0, 100, 50, 1, pct),
};
const TEMPO = P('tempo', 'Tempo', 60, 200, 120, 1, v => `${Math.round(v)} bpm`);
const EQP = P('g', 'Gain', -12, 12, 0, 0.5, v => `${fx1(v)} dB`, { bip: 0 });
const SHAPES = [['sine', 'Sine', 'M1 6C3 .8 5 .8 8 6S13 11.2 15 6'], ['triangle', 'Triangle', 'M1 9 4.5 3 8 9 11.5 3 15 9'], ['square', 'Square', 'M1 9V3H8V9H15V3'], ['saw', 'Saw', 'M1 9 8 3V9L15 3V9'], ['random', 'Random (steps)', 'M1 8H4V3H7V10H10V5H13V7H15']];
/** LFO targets as the picker lists them (A4.3, signal order). id = CH.TARGET_IDS · g group label · l label · s short (chip/560 px) · fx owner. */
const TT = (id, g, l, s, fx) => ({ id, g, l, s, fx });
const TGT = [TT('pitch.st', 'Pitch', 'Pitch', 'Pitch', 'pitch'), TT('formant.shift', 'Formant', 'Shift', 'Formant', 'formant'), TT('vocoder.note', 'Vocoder', 'Carrier note', 'Carrier', 'vocoder'),
  TT('ring.freq', 'Ring mod', 'Frequency', 'Ring Hz', 'ring'), TT('ring.mix', 'Ring mod', 'Mix', 'Ring mix', 'ring'), TT('reson.tune', 'Resonator', 'Tuning', 'Reson', 'reson'), TT('crush.rate', 'Bitcrusher', 'Rate', 'Crush', 'crush'),
  ...CH.EQ_HZ.map((f, i) => TT(`eq.${i}`, 'EQ', `${EQL[i]}${f >= 1000 ? 'Hz' : ' Hz'}`, `EQ ${EQL[i]}`, 'eq')),
  TT('chorus.rate', 'Chorus', 'Rate', 'Chorus', 'chorus'), TT('chorus.depth', 'Chorus', 'Depth', 'Chorus', 'chorus'), TT('flanger.rate', 'Flanger', 'Rate', 'Flange', 'flanger'), TT('flanger.depth', 'Flanger', 'Depth', 'Flange', 'flanger'),
  TT('echo.mix', 'Echo', 'Mix', 'Echo', 'echo'), TT('delay.mix', 'Delay', 'Mix', 'Delay', 'delay'), TT('out.vol', 'Output', 'Volume', 'Volume', 'out')];
const TGTM = Object.fromEntries(TGT.map(t => [t.id, t]));
if (TGT.length !== CH.TARGET_IDS.length || CH.TARGET_IDS.some(id => !TGTM[id])) throw new Error('fx-bar: LFO target list out of step with chain.mjs TARGET_IDS');
const fxName = k => (MOD[k] || STM[k]).n;
const SCOPE_CAP = { tone808: 'Sub under one hit', chorus: 'Voice drift, 4 s', flanger: 'Sweep, 4 s', echo: 'Repeats (dB)', delay: 'Repeats (dB) · L above, R below',
  tune: 'Voice ┄ → out', formant: 'Vowel peaks ┄ → out', vocoder: 'Bands (live while playing)', ring: 'Sidebands', reson: 'Ringing peaks', crush: '500 Hz wave ┄ → out' };

export function install(E) {
  const { S, $, $$, T, log, toast, esc, fmtLen, ICON } = E;
  const F = {
    mod: MOD[E.set('editor.fxModule')] ? E.set('editor.fxModule') : 'eq', open: E.set('editor.fxShowOnOpen') ? E.set('editor.fxOpen') !== false : false,
    body: E.set('editor.fxBody') || 176, hear: 'fx', loop: E.set('editor.fxLoop') !== false,
    rStage: isStage(E.set('editor.fxStage')) ? E.set('editor.fxStage') : 'tune', lfoCur: E.set('editor.fxLfo') === 1 ? 1 : 0, lfoPop: null,
    state: null, first: true, eqFocus: 4, meter: { l: 0, r: 0, pk: 0, hold: 0, gr: 0, at: 0 }, clipDb: null, clipLogged: false,
    eng: null, engKey: '', engErr: null, run: null, pos: null, pop: null, presets: { user: [], broken: null }, renderPct: 0,
    trk: new Map(), crv: null, drop: null,
  };
  const fxEl = () => $('#fx');
  const settings = () => ({ limiter: E.set('editor.fxLimiter') !== false, ceiling: E.set('editor.fxCeiling') ?? -1, bpm: E.set('editor.fxTempo') || 120, delaySync: E.set('editor.fxDelaySync') !== false, lfoSync: E.set('editor.fxLfoSync') === true });
  const newFx = () => ({ c: CH.defaults(settings()), pn: null, ed: false });
  const active = fo => !!fo && !CH.isNeutral(fo.c);
  /** What's heard, in signal order: groups, robot stages (Robot on), then the LFOs that move something. */
  const heardKeys = c => [...(c.pitch.on ? ['pitch'] : []), ...RST.filter(st => CH.robotOn(c, st)), ...FXK.filter(k => k !== 'pitch' && c[k].on)];
  const onList = c => heardKeys(c).map(fxName);
  const lfoList = c => c.lfo.map((l, i) => (CH.lfoActive(l) ? `LFO ${i + 1}` : '')).filter(Boolean);
  const sorted = E.sorted;
  const exporting = () => !!(S.exportState && S.exportState.phase === 'run');

  /** What the bar edits: a slice id, 'file' (no slices), or null (slices but none selected). */
  function target() {
    if (!S.file) return null;
    const ex = S.exportState;
    if (ex && ex.phase === 'run') { const r = sorted().find(x => ex.status[x.id] === 'run'); return r ? r.id : ex.whole ? 'file' : null; }
    if (S.regions.length) return S.sel;
    return 'file';
  }
  const tgtRegion = () => { const t = target(); return S.regions.find(r => r.id === t) || null; };
  const where = (t = target()) => (t === 'file' ? 'whole file' : `slice ${sorted().findIndex(r => r.id === t) + 1}`);
  /** The fx record for a target (created on first touch). */
  function fxOf(t = target(), create = true) {
    if (t == null) return null;
    if (t === 'file') return S.fileFx || (create ? (S.fileFx = newFx()) : null);
    const r = S.regions.find(x => x.id === t); if (!r) return null;
    return r.fx || (create ? (r.fx = newFx()) : null);
  }
  const chainFor = r => (r ? (active(r.fx) ? r.fx.c : null) : (active(S.fileFx) ? S.fileFx.c : null));

  /* ---------- pitch track (M14 R5/R19): one per slice range, computed in main, shared with the export ---------- */
  const tframes = id => {
    const f = S.file; if (!f || id == null) return null;
    if (id === 'file') return [0, f.frames];
    const r = S.regions.find(x => x.id === id); if (!r) return null;
    const fr = t => Math.max(0, Math.min(f.frames, Math.round(t * f.rate))); // = slicer's slice frames (same key in main's cache)
    return [fr(r.s), fr(r.e)];
  };
  /** The track entry for a target ({ st: 'loading' | 'ready' | 'failed', track, pct, human }); start = request it if new. */
  function trackFor(id, start = true) {
    const ab = tframes(id); if (!ab || ab[1] <= ab[0]) return null;
    const key = `${ab[0]}|${ab[1]}`, had = F.trk.get(key);
    if (had || !start) return had || null;
    const e = { key, a: ab[0], b: ab[1], st: 'loading', t0: performance.now() }, map = F.trk;
    map.set(key, e);
    log('info', 'fx', `pitch track: finding the voice's pitch in [${ab[0]}, ${ab[1]})`);
    const fail = why => { e.st = 'failed'; e.human = 'TAPE couldn\'t find the voice\'s pitch in this slice. It plays as it is.'; log('warn', 'fx', `pitch track [${ab[0]}, ${ab[1]}) failed (${why}) — Robot pitch / Follow voice pass through`); };
    Promise.resolve(T.track(ab[0], ab[1])).then(res => {
      if (F.trk !== map) return;                    // another file opened meanwhile
      if (res && res.ok && res.track) {
        e.st = 'ready'; e.track = res.track; e.pct = Math.round((res.track.stats && res.track.stats.unvoicedPct) || 0);
        log('info', 'fx', `pitch track [${ab[0]}, ${ab[1]}) ready in ${Math.round(performance.now() - e.t0)} ms, ${e.pct} % unvoiced`);
      } else { fail(res && (res.code || res.human) || 'no result'); if (res && res.human) e.human = res.human; }
      deliverTracks(); render(true);
    }, err => { if (F.trk !== map) return; fail(err && err.message || err); render(true); });
    return e;
  }
  /** Request the target's track once its range has been still for 250 ms (dragging a slice edge doesn't spawn trackers). */
  let wantT = 0, wantK = '';
  function wantTrack(t) {
    const ab = tframes(t); if (!ab || ab[1] <= ab[0]) return;
    const k = `${ab[0]}|${ab[1]}`; if (F.trk.has(k) || k === wantK) return;
    wantK = k; clearTimeout(wantT);
    wantT = setTimeout(() => { wantK = ''; if (target() !== t) return; const fo = fxOf(t, false); if (fo && active(fo) && CH.needsTrack(fo.c)) { trackFor(t); render(true); } }, 250);
  }
  const chainOfSeg = id => (id === 'file' ? chainFor(null) : chainFor(S.regions.find(r => r.id === id)));
  /** R19: hand ready tracks to segments of the running play that need them and don't have them yet. */
  function deliverTracks() {
    const run = F.run; if (!run || !F.eng || !F.eng.playing) return;
    for (const s of run.segs) {
      if (run.sent.has(s.id) || String(s.id).startsWith('gap')) continue;
      const c = chainOfSeg(s.id); if (!c || !CH.needsTrack(c)) continue;
      const e = trackFor(s.id); if (!e || e.st !== 'ready') continue;
      run.sent.add(s.id); F.eng.setTrack(s.id, e.track);
    }
  }
  /** True while the target's chain needs a track that is still being found (head status, R19). */
  function trkLoading() { const t = target(), fo = fxOf(t, false); if (!fo || !active(fo) || !CH.needsTrack(fo.c)) return false; const e = trackFor(t, false); return !!e && e.st === 'loading'; }
  /** Tune curve for the scope (same function the engine uses), cached per track + settings. */
  function tuneCurve(e, c) {
    const pb = c.pitch.on && !(c.pitch.st === 0 && c.pitch.speed === 1), sp = pb ? c.pitch.speed : 1;
    const key = `${e.key}|${JSON.stringify(c.robot.tune)}|${pb}|${c.pitch.st}|${sp}`;
    if (F.crv && F.crv.key === key && F.crv.e === e) return F.crv.cv;
    const cv = buildTuneCurve(e.track, c, { rate: S.file.rate, outFrames: Math.max(1, Math.round((e.b - e.a) / sp)), pitch: pb, mod: null });
    F.crv = { key, e, cv, sp };
    return cv;
  }
  /** Names of what's running on a part, for the dropouts tooltip. */
  function dropWhy(c) {
    if (!c) return 'no effects on this part';
    const n = [];
    if (c.pitch.on) n.push('Pitch');
    for (const m of STG) if (CH.robotOn(c, m.k)) n.push(m.n);
    for (const k of ['eq', 'tone808', 'chorus', 'flanger', 'echo', 'delay']) if (c[k].on) n.push(MOD[k].n);
    const l = lfoList(c).length; if (l) n.push(`${l} LFO${l > 1 ? 's' : ''}`);
    return n.join(' + ') || 'Output only';
  }

  /* ---------- persisted UI ---------- */
  let saveT = 0;
  function persist() { clearTimeout(saveT); saveT = setTimeout(() => { T.set('editor.fxOpen', F.open); T.set('editor.fxBody', F.body); T.set('editor.fxModule', F.mod); T.set('editor.fxStage', F.rStage); T.set('editor.fxLfo', F.lfoCur); }, 400); }

  /* ---------- edits (undo, unsaved dot, live chains) ---------- */
  let snapAt = 0, dbgT = 0, dbgN = 0;
  function fxSnap(coalesce) { const now = performance.now(); if (coalesce && now - snapAt < 700) { snapAt = now; return; } snapAt = now; E.snap(); }
  function changed(fo, what) {
    if (fo) { if (fo.pn) fo.ed = true; }
    S.exported = false; F.first = false;
    pushChains(); E.pushDirty();
    dbgN++; clearTimeout(dbgT); dbgT = setTimeout(() => { log('debug', 'fx', `${dbgN} parameter change${dbgN > 1 ? 's' : ''} (${what || 'effects'}) -> ${where()}: ${fo ? CH.summary(fo.c) : ''}`); dbgN = 0; }, 700);
  }

  /* ---------- value helpers ---------- */
  const frac = (p, v) => p.scale === 'log' ? Math.log(v / p.min) / Math.log(p.max / p.min) : (v - p.min) / (p.max - p.min);
  const unfrac = (p, f) => { f = Math.max(0, Math.min(1, f)); return p.scale === 'log' ? p.min * Math.pow(p.max / p.min, f) : p.min + f * (p.max - p.min); };
  function quant(p, v, fine) { const st = fine && p.fine ? p.fine : p.step; v = Math.round(v / st) * st; return Math.max(p.min, Math.min(p.max, Number(v.toFixed(4)))); }
  /** data-m of a value bar: a group ('echo'), a robot stage ('ring'), 'lfo0'/'lfo1', or 'tempo'. */
  const lfoIdx = m => (/^lfo[01]$/.test(m) ? +m[3] : -1);
  function paramOf(m, k) {
    if (m === 'tempo') return TEMPO;
    if (lfoIdx(m) >= 0) return LFP[k];
    if (isStage(m)) return STM[m].p.find(p => p.k === k);
    return MOD[m].p.find(p => p.k === k);
  }
  function getV(c, m, k) {
    if (m === 'tempo') return c.tempo;
    const li = lfoIdx(m); if (li >= 0) { const l = c.lfo[li]; return k === 'notei' ? LNK.indexOf(l.note) : l[k]; }
    if (isStage(m)) { const p = paramOf(m, k), v = c.robot[m][k]; return p.en ? p.en.indexOf(v) : v; }
    return c[m][k];
  }
  function setV(c, m, k, v) {
    if (m === 'tempo') { c.tempo = v; return; }
    const li = lfoIdx(m); if (li >= 0) { const l = c.lfo[li]; if (k === 'notei') l.note = LNK[Math.round(v)]; else l[k] = v; return; }
    if (isStage(m)) { const p = paramOf(m, k); c.robot[m][k] = p.en ? p.en[Math.round(v)] : v; return; }
    c[m][k] = v;
  }

  /* ---------- LFOs on their targets (A4.4) ---------- */
  /** LFO target id a value bar is (null if it isn't one). reson.note / reson.hz are both "Resonator › Tuning". */
  function tidOf(m, k) { if (m === 'reson' && (k === 'note' || k === 'hz')) return 'reson.tune'; const id = `${m}.${k}`; return TGTM[id] ? id : null; }
  /** { p, v, m, k } — the control an id points at, in this chain (EQ band i -> EQP; Resonator › Tuning follows "Tune by"). */
  function tgtOf(c, id) {
    const t = TGTM[id], [m, k] = id.split('.');
    if (m === 'eq') return { p: EQP, v: c.eq.g[+k], m, k: +k };
    const kk = id === 'reson.tune' ? (c.robot.reson.by === 'hz' ? 'hz' : 'note') : k;
    return { p: paramOf(t.fx, kk), v: getV(c, t.fx, kk), m: t.fx, k: kk };
  }
  const lfosOn = (c, id) => c.lfo.map((l, i) => ({ l, i })).filter(x => CH.lfoActive(x.l) && x.l.target === id);
  /** True when an active LFO moves a control of group/stage g (the ∿ on chips and stage tabs). */
  const groupMod = (c, g) => c.lfo.some(l => CH.lfoActive(l) && TGTM[l.target].fx === g);
  /** [lo, hi] the LFOs swing a target between, in its own units (D40 depth, D41 sum, clamped at the ends). */
  function swing(c, id, centre, depths) {
    const sp = CH.resolveTarget(c, id), A = depths.reduce((s, d) => s + d / 100 * sp.half, 0);
    const lo = sp.scale === 'log' ? centre * Math.pow(2, -A) : centre - A, hi = sp.scale === 'log' ? centre * Math.pow(2, A) : centre + A;
    return [Math.max(sp.lo, lo), Math.min(sp.hi, hi)];
  }
  /** The value bar's moving-control indicator: hatched swing band + live marker + ∿n badge (neutral, never accent). */
  function lfoInd(m, k, p, v) {
    const none = { cls: '', html: '', tag: '' }, fo = fxOf(target(), false); if (!fo) return none;
    const c = fo.c, id = tidOf(m, k); if (!id) return none;
    const ls = lfosOn(c, id); if (!ls.length) return none;
    const [lo, hi] = swing(c, id, v, ls.map(x => x.l.depth)), f = frac(p, v);
    return { cls: ' modded', html: `<span class="lfb" style="left:${frac(p, lo) * 100}%;width:${(frac(p, hi) - frac(p, lo)) * 100}%"></span><span class="lfm" data-lfm="${id}" style="left:calc(${f * 100}% - 3px)"></span>`,
      tag: `<span class="lfn" title="Moved by ${ls.map(x => 'LFO ' + (x.i + 1)).join(' and ')}">∿${ls.map(x => x.i + 1).join('+')}</span>` };
  }
  function placeBand(el) {
    const fo = fxOf(target(), false), b = el.querySelector('.lfb'); if (!b || !fo) return;
    const c = fo.c, id = tidOf(el.dataset.m, el.dataset.p); if (!id) return;
    const o = tgtOf(c, id), [lo, hi] = swing(c, id, o.v, lfosOn(c, id).map(x => x.l.depth));
    b.style.left = frac(o.p, lo) * 100 + '%'; b.style.width = (frac(o.p, hi) - frac(o.p, lo)) * 100 + '%';
  }
  function eqLfo(c, i) {
    const ls = lfosOn(c, `eq.${i}`); if (!ls.length) return '';
    const [lo, hi] = swing(c, `eq.${i}`, c.eq.g[i], ls.map(x => x.l.depth)), f = frac(EQP, c.eq.g[i]);
    return `<span class="lfb" style="top:${(1 - frac(EQP, hi)) * 100}%;height:${(frac(EQP, hi) - frac(EQP, lo)) * 100}%"></span><span class="lfm v" data-lfm="eq.${i}" style="top:${(1 - f) * 100}%"></span>`;
  }
  /** Output frame τ (since the slice start, at the chain's output) the LFOs are at: the playhead, playing or not (R13). */
  function lfoTau(c) {
    const r = tgtRegion(), s0 = r ? r.s : 0, sp = c.pitch.on ? c.pitch.speed : 1;
    const t = (S.play && position() != null ? position() : S.ph) - s0;
    return Math.max(0, t / sp * (S.file ? S.file.rate : 48000));
  }
  /** Where the LFOs have moved target id at τ, as a 0..1 fraction of its bar (real ModBus: what the DSP does). */
  function liveFrac(c, bus, id, tau) {
    const o = tgtOf(c, id), sp = CH.resolveTarget(c, id);
    return frac(o.p, Math.max(o.p.min, Math.min(o.p.max, bus.value(sp.id, tau, o.v))));
  }
  let lfoLast = 0;
  function lfoTick(force) {
    const now = performance.now(); if (E.reduce && !force && now - lfoLast < 250) return; lfoLast = now; // reduced motion: 4 fps
    const fo = fxOf(target(), false); if (!fo || !S.file) return;
    const c = fo.c, bus = new ModBus(c, S.file.rate), tau = lfoTau(c);
    $$('#fx .lfm').forEach(mk => { const f = liveFrac(c, bus, mk.dataset.lfm, tau); if (mk.classList.contains('v')) mk.style.top = (1 - f) * 100 + '%'; else mk.style.left = `calc(${f * 100}% - 3px)`; });
    drawLfoScopes(c, tau);
  }

  function robotSum(c) {
    return `<span class="pips" aria-hidden="true">${RST.map(k => `<i class="${c.robot[k].on ? (c.robot.on ? 'on' : 'byp') : ''}"></i>`).join('')}</span>${RST.some(k => groupMod(c, k)) ? '<span class="lft" title="An LFO is moving a robot control">∿</span>' : ''}`;
  }
  function modSum(c) {
    const on = c.lfo.filter(CH.lfoActive);
    return `<span class="pips" aria-hidden="true">${c.lfo.map(l => `<i class="${CH.lfoActive(l) ? 'on' : ''}"></i>`).join('')}</span><span class="mt">${on.length === 0 ? 'off' : on.length === 1 ? TGTM[on[0].target].s : '2 on'}</span>`;
  }
  function summary(c, m) {
    if (m === 'robot') return robotSum(c);
    if (m === 'mod') return modSum(c);
    const v = c[m];
    if (m === 'out') return `${fx1(v.vol)} dB`;
    if (!v.on) return 'off';
    switch (m) {
      case 'pitch': return [v.st ? `${fx1(v.st, v.st % 1 ? 1 : 0)} st` : '', v.speed !== 1 ? `${v.speed.toFixed(2)}×` : ''].filter(Boolean).join(' · ') || 'no change';
      case 'eq': return eqSpark(c.eq.g);
      case 'tone808': return `sub ${Math.round(v.sub)}%`;
      case 'chorus': return fxEl().clientWidth < 900 ? `${v.rate.toFixed(1)} Hz` : `${v.rate.toFixed(1)} Hz ×${v.voices}`;
      case 'flanger': return `${v.rate.toFixed(2)} Hz · ${sgn(Math.round(v.fb))}%`;
      case 'echo': return `${ms(v.time)} ×${Math.round(v.repeats)}`;
      case 'delay': return `${v.sync ? NOTES.find(n => n[0] === v.note)[1] : ms(v.ms)}${v.pp ? ' · ping' : ''}`;
    }
    return '';
  }
  /** Real EQ response (sum of the 10 RBJ peaking bands, Q 1.41) at f, in dB. */
  function eqResp(g, f) { const fs = S.file ? S.file.rate : 48000; let s = 0; for (let i = 0; i < 10; i++) if (g[i]) s += magDb(coeffs('peak', fs, CH.EQ_HZ[i], EQ_Q, g[i]), fs, f); return s; }
  function eqSpark(g) { const w = 58, h = 12; let d = ''; for (let i = 0; i <= 29; i++) { const f = 31 * Math.pow(2, i / 29 * Math.log2(16000 / 31)); const y = h / 2 - Math.max(-6, Math.min(6, eqResp(g, f) / 2)) / 6 * (h / 2 - 1); d += `${i ? 'L' : 'M'}${(i / 29 * w).toFixed(1)} ${y.toFixed(1)}`; } return `<svg viewBox="0 0 ${w} ${h}" aria-hidden="true"><path d="M0 6H58" stroke="currentColor" stroke-opacity=".35" stroke-width="1" stroke-dasharray="2 2"/><path d="${d}" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/></svg>`; }
  function outLen(r, c) { const sp = c && c.pitch.on ? c.pitch.speed : 1; return sp === 1 ? null : (r ? r.e - r.s : S.file.dur) / sp; }

  /* ---------- render ---------- */
  let lastBodyKey = '';
  function render(forceBody) {
    const el = fxEl(); if (!el) return;
    el.hidden = !S.file; if (!S.file) { closePresets(); return; }
    const keep = document.activeElement && el.contains(document.activeElement) ? (document.activeElement.dataset.fid || null) : null;
    el.classList.toggle('collapsed', !F.open); el.classList.toggle('orig', F.hear === 'orig'); el.classList.toggle('skel', F.state === 'prep');
    $('#win').classList.toggle('short', F.open && $('#win').clientHeight < 600);
    el.style.setProperty('--fx-body', fitBody() + 'px');
    const t = target();
    { const fo0 = fxOf(t, false); if (fo0 && active(fo0) && CH.needsTrack(fo0.c)) wantTrack(t); } // R19: starts when the stage is switched on
    el.setAttribute('aria-label', t === 'file' ? 'Effects for the whole file' : 'Effects for the selected slice');
    renderHead(); renderStrip();
    const fo = fxOf(t, false), key = `${t}|${F.mod}|${F.state}|${F.hear}|${showFirst(fo) ? 'first' : ''}|${exporting() ? 'ex' : ''}`;
    if (forceBody || key !== lastBodyKey) { renderBody(key !== lastBodyKey); lastBodyKey = key; }
    else if (exporting()) renderBody(false);
    if (keep) el.querySelector(`[data-fid="${keep}"]`)?.focus();
  }
  const showFirst = fo => F.first && !active(fo) && !exporting() && F.state == null;
  function fitBody() {
    const cv = $('#cv'); if (!cv) return F.body;
    const sh = $('#win').classList.contains('short'); const avail = cv.clientHeight - 24 - 16 - (sh ? 0 : 40) - (sh ? 96 : 120) - 92;
    return Math.max(112, Math.min(F.body, avail));
  }
  function renderHead() {
    const r = tgtRegion(), t = target(), fo = fxOf(t, false), c = fo ? fo.c : null; const i = r ? sorted().indexOf(r) + 1 : 0;
    const tg = t === 'file' ? `<span class="whole">Whole file</span>` : r ? `<span class="chip">${i}</span><span class="nm">${r.label ? esc(r.label) : `slice ${i}`}</span>` : `<span style="color:var(--text-3);font-family:var(--font-ui)">No slice selected</span>`;
    const ol = c ? outLen(r, c) : null;
    const pName = fo ? (fo.pn || (active(fo) ? 'Custom' : 'Presets')) : 'Presets';
    const can = t != null && !exporting();
    fxEl().querySelector('.fx-head').innerHTML = `<h2>Effects</h2><span class="fx-tgt" title="Each slice keeps its own effects">${tg}</span>
    ${ol ? `<span class="fx-plays" title="Tape speed changes the length">plays ${fmtLen(ol)}</span>` : ''}
    ${trkLoading() ? `<span class="fx-plays" role="status" title="${TRK_LOADING}">finding the voice's pitch…</span>` : ''}
    ${F.drop && F.drop.on ? `<span class="fx-clip slow" role="status" title="The live preview missed ${F.drop.n} audio deadlines in the last 10 s (${esc(F.drop.why)}). The saved file is rendered offline, so it won't have these dropouts. Nothing was changed.">${ICON('i-alert')}<span class="t">Preview dropouts · export OK</span></span>` : ''}
    ${F.clipDb != null ? `<span class="fx-clip" role="status">${ICON('i-alert')}<span class="t">Clipping <span id="clipAmt">${fx1(F.clipDb)} dB</span></span><button class="btn" data-fid="clipfix" id="clipFix">Turn on limiter</button></span>` : ''}
    <span class="grow"></span>
    <button class="btn" id="fxPreset" data-fid="preset" ${can ? '' : 'disabled'} aria-haspopup="dialog" aria-expanded="${!!F.pop}" title="Presets (P)">${ICON('i-preset')}<span class="pn">${esc(pName)}</span>${fo && fo.pn && fo.ed ? '<span class="ed">· edited</span>' : ''}<svg class="chev"><use href="#i-chev"/></svg></button>
    <button class="ico-btn" id="fxLoop" data-fid="loop" aria-pressed="${F.loop}" aria-label="Loop the slice while tuning (L)" title="Loop the slice while tuning (L)">${ICON('i-loop', 'i')}</button>
    <div class="seg sm" id="fxHear" role="radiogroup" aria-label="Hear (B switches)" title="Compare: B switches"><span class="thumb"></span>
      <button role="radio" data-fid="hear-o" data-h="orig" aria-checked="${F.hear === 'orig'}" tabindex="${F.hear === 'orig' ? 0 : -1}">Original</button><button role="radio" data-fid="hear-f" data-h="fx" aria-checked="${F.hear === 'fx'}" tabindex="${F.hear === 'fx' ? 0 : -1}">Effects</button></div>
    <button class="ico-btn" id="fxReset" data-fid="reset" ${active(fo) && can ? '' : 'disabled'} aria-label="Reset all effects on this ${t === 'file' ? 'file' : 'slice'}" title="Reset all effects on this ${t === 'file' ? 'file' : 'slice'} (undo brings them back)">${ICON('i-reset', 'i')}</button>
    <button class="ico-btn flip" id="fxColl" data-fid="coll" aria-expanded="${F.open}" aria-label="${F.open ? 'Collapse' : 'Expand'} effects (F)" title="${F.open ? 'Collapse' : 'Expand'} effects (F)">${ICON('i-chev', 'i')}</button>`;
    requestAnimationFrame(() => placeSegs(fxEl().querySelector('.fx-head')));
  }
  function renderStrip() {
    const t = target(), fo = fxOf(t, false), c = fo ? fo.c : CH.defaults(settings()), st = fxEl().querySelector('.fx-strip');
    const first = showFirst(fo), ex = exporting();
    const chip = (m, i) => {
      const k = m.k, anyStage = RST.some(x => c.robot[x].on);
      let on = false, byp = false;
      if (t != null) {
        if (k === 'out') on = c.out.vol !== 0;
        else if (k === 'robot') { on = anyStage && c.robot.on; byp = anyStage && !c.robot.on; }
        else if (k === 'mod') on = c.lfo.some(CH.lfoActive);
        else on = c[k].on;
      }
      const num = m.side ? 0 : i + 1;
      const lbl = k === 'robot' ? `Robot, ${RST.filter(x => c.robot[x].on).length} of 6 stages on${byp ? ', bypassed' : ''}` : k === 'mod' ? `Modulators, ${c.lfo.filter(CH.lfoActive).length} of 2 LFOs on` : `${m.n}, ${m.always ? '' : on ? 'on' : 'off'}`;
      const lf = t != null && !m.group && !m.side && groupMod(c, k) ? '<span class="lft" title="An LFO is moving one of its controls">∿</span>' : '';
      const tip = m.always || m.nopow ? '' : k === 'robot' ? ' · Enter bypasses all six stages' : ' · Enter turns it on or off';
      return `<button class="mod${on ? ' on' : ''}${byp ? ' byp' : ''}${m.always ? ' nol' : ''}" role="tab" data-fid="mod-${k}" data-mod="${k}" aria-selected="${t != null && !first && F.mod === k}" tabindex="${(first ? i === 0 : F.mod === k) ? 0 : -1}" ${t == null || ex ? 'disabled' : ''}
      aria-label="${lbl} (${num})" title="${m.n} · ${num}${tip}"><span class="led${m.always ? ' none' : ''}"></span><span class="mn"><span class="f">${m.n}</span><span class="s">${m.s}</span>${m.xs ? `<span class="xs">${m.xs}</span>` : ''}</span><span class="mv">${t != null ? summary(c, k) + lf : '—'}</span></button>`;
    };
    st.innerHTML = CHAIN.map(chip).join('') + `<div class="fx-meter" aria-label="Output level"><div class="mb"><i id="mL"></i><b id="mLp"></b></div><div class="mb"><i id="mR"></i><b id="mRp"></b></div><div class="mr"><span id="mGr"></span><span id="mPk">−∞</span></div></div>
    <div class="fx-side" title="Modulators move controls; they are not in the audio path">${chip(MOD.mod, CHAIN.length)}</div><div class="fx-by" title="Hearing the original: the signal skips every effect"></div>`;
    st.setAttribute('role', 'tablist'); st.setAttribute('aria-label', 'Effects chain, in signal order, then the modulators');
    const side = st.querySelector('.fx-side'); st.style.setProperty('--side-w', (side.offsetWidth + 2) + 'px');
    drawMeter();
  }
  function renderBody(anim) {
    const b = fxEl().querySelector('.fx-body'), t = target(), fo = fxOf(t, false), m = MOD[F.mod];
    b.classList.toggle('anim', !!anim && !E.reduce); b.setAttribute('role', 'tabpanel');
    const ex = S.exportState;
    if (ex && ex.phase === 'run') {
      const r = tgtRegion(), n = ex.whole ? 1 : Object.keys(ex.status).length, i = ex.whole ? 1 : (r ? sorted().indexOf(r) + 1 : 0), c = fo && active(fo) ? fo.c : null;
      const path = c ? [...onList(c), 'Output'] : null, done = Object.values(ex.status).filter(v => v === 'ok').length;
      const p = ex.whole ? F.renderPct : (done + (c ? F.renderPct : 0)) / Math.max(1, n);
      b.innerHTML = `<div class="fx-prep fx-ren" style="grid-row:1/3"><div class="t">${ex.whole ? `Rendering the whole file through ${path ? path.join(' → ') : 'Output'}` : !r ? 'Saving…' : c ? `Rendering slice <b>${i}</b> of <b>${n}</b> through ${path.join(' → ')}` : `Slice <b>${i}</b> of <b>${n}</b> has no effects — saving it as a straight copy`}</div><div class="bar det"><i style="width:${Math.round(p * 100)}%"></i></div>
      <div class="vhint">Effects are locked while TAPE exports. ${ex.whole ? 'Cancel is in the panel on the right.' : 'Stop from the panel on the right; finished slices are kept.'}</div></div>`;
      return;
    }
    if (F.state === 'prep') { b.innerHTML = `<div class="fx-prep" style="grid-row:1/3"><div class="t">Preparing effects… starting the preview engine</div><div class="bar"><i></i></div><div class="sk">${'<i></i>'.repeat(8)}</div></div>`; return; }
    if (F.state === 'engine') {
      const e = F.engErr || {};
      b.innerHTML = `<div class="fx-alert" role="alert" style="grid-row:1/3">${ICON('i-alert')}<div><h3>Can't play through the effects</h3>
      <p>${e.code === 'engine_lost' ? 'The sound output changed while TAPE was playing (headphones unplugged, or a new default device).' : e.create ? 'TAPE couldn\'t start its effects preview on this PC.' : 'The effects preview stopped.'} Your effect settings are safe and nothing was saved.</p>
      <div class="acts"><button class="btn primary" id="engRetry" data-fid="eng1">Try again</button><button class="btn" id="engOrig" data-fid="eng2">Play the original</button><button class="btn ghost" id="engDet" data-fid="eng3">Show details</button></div>
      <div class="details" id="dEng"></div></div></div>`;
      $('#dEng').textContent = `${e.code || 'preview_failed'}: ${e.stage ? `stage ${e.stage}, frame ${e.frame ?? 0}: ` : ''}${e.message || ''}\nsee app.log session ${E.session()}`;
      $('#engRetry').onclick = async () => { F.state = null; F.engErr = null; if (F.eng && F.eng.ctx.state === 'closed') F.eng = null; render(true); toast('Effects playing again'); const r = tgtRegion(); E.play(r ? r.s : S.ph, r ? r.e : null); };
      $('#engOrig').onclick = () => { F.state = null; F.hear = 'orig'; render(true); const r = tgtRegion(); E.play(r ? r.s : S.ph, r ? r.e : null); };
      $('#engDet').onclick = function () { const on = $('#dEng').classList.toggle('on'); this.textContent = on ? 'Hide details' : 'Show details'; };
      return;
    }
    if (t == null) {
      b.innerHTML = `<div class="fx-empty" style="grid-row:1/3">${ICON('i-scissors')}<div><h3>Pick a slice</h3><p>Each slice keeps its own effects. Select one on the waveform or in the list, and its chain shows here.</p>
      <div class="acts"><button class="btn" id="fxPick" data-fid="pick">Select slice 1</button></div></div></div>`;
      $('#fxPick').onclick = () => E.select(sorted()[0].id); return;
    }
    if (showFirst(fo)) {
      const bi = builtins(settings());
      b.innerHTML = `<div class="fx-empty" style="grid-row:1/3">${ICON('i-sliders')}<div><h3>Nothing on yet</h3><p>Pick an effect above, or start from a preset. Everything plays live — press <kbd>Space</kbd> and tune while it loops.</p>
      <div class="acts">${bi.map((p, i) => `<button class="btn" data-bi="${i}" data-fid="bi${i}">${esc(p.name)}</button>`).join('')}<button class="btn ghost" id="fxFirstEq" data-fid="first-eq">Start with EQ</button></div></div></div>`;
      b.querySelectorAll('[data-bi]').forEach(x => x.onclick = () => { F.first = false; loadPreset(bi[+x.dataset.bi]); });
      $('#fxFirstEq').onclick = () => { F.first = false; F.mod = 'eq'; persist(); render(true); fxEl().querySelector('[data-fid="mod-eq"]')?.focus(); };
      return;
    }
    const c = fxOf(t).c;
    if (m.k === 'robot') return robotRender(c, b);
    if (m.k === 'mod') return modRender(c, b);
    const on = m.always ? true : c[m.k].on;
    const head = `<div class="mh"><h3>${m.n}</h3>${m.always ? '' : `<button class="sw" role="switch" id="modSw" data-fid="sw" aria-checked="${on}" aria-label="${m.n} on"></button>`}
    <span class="desc${on ? '' : ' offnote'}">${on ? m.desc : `Off — you won't hear ${m.n} until it's on. Settings still change.`}</span><span class="grow"></span>
    <button class="btn ghost" id="modReset" data-fid="modreset" title="Reset ${m.n} to its defaults">Reset</button></div>`;
    b.innerHTML = head + `<div class="mc" id="mc">${bodyFor(m.k, c)}</div>`;
    wireBody(m.k, c);
  }
  function lenOf() { const r = tgtRegion(); return r ? r.e - r.s : S.file.dur; }
  function semiCap(v, len) { return v.st ? `Shifts ${fx1(v.st, v.st % 1 ? 1 : 0)} semitones. Length stays <b>${fmtLen(len)}</b>; big shifts can warble on voices.` : `Length stays <b>${fmtLen(len)}</b>. Big shifts can warble on voices.`; }
  function speedCap(v, len) { return v.speed === 1 ? 'Normal speed.' : `Sounds <b>${fx1(12 * Math.log2(v.speed))} st</b>, plays <b>${fmtLen(len / v.speed)}</b> instead of ${fmtLen(len)}.`; }
  function pitchCaps(c) { const len = lenOf(), a = $('#capSemi'), b = $('#capSpeed'); if (a) a.innerHTML = semiCap(c.pitch, len); if (b) b.innerHTML = speedCap(c.pitch, len); }
  function formCap(v) {
    if (!v.shift) return 'No change yet. Down sounds like a bigger head, up a smaller one; the note stays where it is.';
    return `Vowel peaks move ${v.shift > 0 ? 'up' : 'down'} <b>×${Math.pow(2, v.shift / 12).toFixed(2)}</b> — ${v.shift < 0 ? 'a bigger head' : 'a smaller head'}. The note stays where it is.`;
  }
  /** fidx: suffix that keeps two bars of the same control apart (the Tempo bar in both LFO cards). */
  function vbHTML(m, p, v, fidx = '') {
    const f = frac(p, v) * 100, z = p.bip != null ? frac(p, p.bip) * 100 : 0, a = Math.min(f, z), w = Math.abs(f - z), li = lfoInd(m, p.k, p, v);
    return `<div class="vb${li.cls}" role="slider" tabindex="0" data-fid="vb-${m}-${p.k}${fidx}" data-m="${m}" data-p="${p.k}" aria-label="${p.l}" aria-valuemin="${p.min}" aria-valuemax="${p.max}" aria-valuenow="${v}" aria-valuetext="${p.fmt(v)}"
    title="${p.list ? 'Drag · ←/→ steps · Alt+click resets' : 'Drag · Shift drags fine · ←/→ steps · double-click types a value · Alt+click resets'}"><span class="fill" style="left:${a}%;width:${w}%"></span>${p.bip != null ? `<span class="zero" style="left:${z}%"></span>` : ''}<span class="ln" style="left:${a}%;width:${w}%"></span>${li.html}<span class="l">${p.l}${li.tag}</span><span class="v">${p.fmt(v)}</span></div>`;
  }
  /** Segment. attr: extra attributes (data-sk="stage:field" for robot segments, data-lf="i:field" for LFOs, data-ui for view-only). */
  function segHTML(id, opts, cur, label, attr = '', cls = '') { return `<div class="seg sm${cls}" id="${id}" ${attr} role="radiogroup" aria-label="${label}"><span class="thumb"></span>${opts.map(([v, l, a]) => `<button role="radio" data-fid="${id}-${v}" data-v="${v}" aria-checked="${cur === v}" tabindex="${cur === v ? 0 : -1}"${a ? ` aria-label="${a}" title="${a}"` : ''}>${l}</button>`).join('')}</div>`; }
  const tempoHTML = (cls, fidx, tapFid, tail = '') => `<div class="${cls}">${vbHTML('tempo', TEMPO, fxOf().c.tempo, fidx)}<button class="btn" data-tap="1" data-fid="${tapFid}" title="Tap 4 times on the beat. One tempo per slice, shared by Delay sync and the LFOs">Tap</button>${tail}</div>`;
  function bodyFor(k, c) {
    const m = MOD[k], vbs = () => m.p.map(p => vbHTML(k, p, c[k][p.k])).join('');
    switch (k) {
      case 'pitch': { const v = c.pitch, len = lenOf();
        const qp = (qk, vals, f, cur) => `<div class="qp" role="group" aria-label="Quick values">${vals.map(x => `<button data-qk="${qk}" data-qv="${x}" aria-pressed="${cur === x}" tabindex="-1">${f(x)}</button>`).join('')}</div>`;
        return `<div class="pitch"><div>${vbHTML('pitch', m.p[0], v.st)}${qp('st', [-12, -7, -5, -2, 0, 2, 5, 7, 12], x => x ? fx1(x, 0) : '0', v.st)}<div class="cap" id="capSemi">${semiCap(v, len)}</div></div>
        <div>${vbHTML('pitch', m.p[1], v.speed)}${qp('speed', [0.5, 0.75, 0.85, 1, 1.15, 1.25, 1.5, 2], x => x + '×', v.speed)}<div class="cap" id="capSpeed">${speedCap(v, len)}</div></div></div>`; }
      case 'eq': return `<div class="eq" id="eq" role="group" aria-label="Graphic EQ, 10 bands"><canvas id="eqCv"></canvas><div class="sc"><span>+12</span><span>0</span><span>−12</span></div>${c.eq.g.map((g, i) => {
        const lf = lfosOn(c, `eq.${i}`).length;
        return `<div class="band${g ? ' nz' : ''}" role="slider" aria-orientation="vertical" data-fid="band${i}" data-band="${i}" tabindex="${F.eqFocus === i ? 0 : -1}" aria-label="${EQL[i]}${CH.EQ_HZ[i] >= 1000 ? 'Hz' : ' Hz'}${lf ? ', moved by an LFO' : ''}" aria-valuemin="-12" aria-valuemax="12" aria-valuenow="${g}" aria-valuetext="${fx1(g)} dB at ${hz(CH.EQ_HZ[i])}" style="grid-column:${i + 2}">
        <span class="bv">${fx1(g)}</span><span class="tr"><span class="mid"></span>${eqLfo(c, i)}<span class="th" style="top:${(12 - g) / 24 * 100}%"></span></span><span class="bf${lf ? ' lf' : ''}">${lf ? '∿' : ''}${EQL[i]}</span></div>`; }).join('')}</div>`;
      case 'chorus': return `<div class="split"><div class="knobs">${vbs()}<div class="fxrow"><span class="swl" style="cursor:default">Voices</span>${segHTML('segVoices', [['2', '2'], ['3', '3'], ['4', '4']], String(c.chorus.voices), 'Chorus voices')}</div></div>${scopeHTML(k)}</div>`;
      case 'delay': { const d = c.delay;
        return `<div class="split"><div class="knobs"><div class="fxrow" style="grid-column:1/-1;flex-wrap:wrap;gap:8px 14px">${segHTML('segDMode', [['ms', 'Milliseconds'], ['sync', 'Sync to tempo']], d.sync ? 'sync' : 'ms', 'Delay time mode')}
        ${d.sync ? segHTML('segNote', NOTES, d.note, 'Note length') : ''}</div>
        ${d.sync ? tempoHTML('dtempo', 'd', 'dtap') : vbHTML('delay', m.p[0], d.ms)}${vbHTML('delay', m.p[1], d.fb)}${vbHTML('delay', m.p[2], d.mix)}
        <label class="swl"><button class="sw" role="switch" id="swPing" data-fid="ping" aria-checked="${d.pp}" aria-label="Ping-pong"></button>Ping-pong${S.file.ch === 1 ? ' <span style="color:var(--text-3);font-weight:400">· needs a stereo file</span>' : ''}</label></div>${scopeHTML('delay')}</div>`; }
      case 'out': return `<div class="outp">${vbHTML('out', m.p[0], c.out.vol)}<label class="swl"><button class="sw" role="switch" id="swLim" data-fid="lim" aria-checked="${c.out.lim}" aria-label="Limiter"></button>Limiter <span style="color:var(--text-3);font-weight:400">· keeps peaks under the ceiling</span></label>
        ${c.out.lim ? vbHTML('out', m.p[1], c.out.ceil) : '<div class="vhint" style="align-self:center">Limiter off: peaks over 0 dB will clip in the saved file.</div>'}<div class="vhint" style="grid-column:1/3">When every effect is off and Volume is 0 dB, the limiter does nothing and the export is an exact copy.</div>
        <div class="bigm"><div class="mr"><span>Output</span><b id="bPk">−∞ dB</b></div><div class="mb"><i id="bL"></i><b id="bLp"></b></div><div class="mb"><i id="bR"></i><b id="bRp"></b></div><div class="mr"><span>Limiter</span><span id="bGr">0.0 dB</span></div></div></div>`;
      default: return `<div class="split"><div class="knobs">${vbs()}</div>${scopeHTML(k)}</div>`;
    }
  }
  function scopeHTML(k) { return `<figure class="scope" aria-label="${SCOPE_CAP[k]}"><canvas id="scope"></canvas><figcaption><span>${SCOPE_CAP[k]}</span><span id="scopeR"></span></figcaption></figure>`; }
  function drawScope() {
    const cv = $('#scope'); if (!cv || !cv.clientWidth) return; const fo = fxOf(target(), false); if (!fo) return; const c = fo.c;
    const k = F.mod === 'robot' ? F.rStage : F.mod;
    const { w, h, d } = E.sizeCanvas(cv), x = cv.getContext('2d'); x.clearRect(0, 0, w, h);
    const R = $('#scopeR');
    if (isStage(k)) { const r = drawStage(k, c, x, w, h, d, CH.robotOn(c, k)); if (R) R.textContent = r; return; }
    const v = c[k], t2 = E.css('--text-2'), t3 = E.css('--text-3'), mid = h / 2, on = v.on; x.lineWidth = 1.5 * d; x.lineJoin = 'round';
    const axis = () => { x.strokeStyle = t3; x.globalAlpha = .45; x.lineWidth = 1 * d; x.beginPath(); x.moveTo(0, mid); x.lineTo(w, mid); x.stroke(); x.globalAlpha = 1; x.lineWidth = 1.5 * d; };
    let r = '';
    if (k === 'tone808') {
      const T = 1.2, dec = v.boom / 1000, sub = v.sub / 100, drv = v.drive / 100, pun = v.punch / 100; axis(); x.strokeStyle = t2; x.globalAlpha = on ? 1 : .45; x.beginPath();
      for (let px = 0; px <= w; px += 1) {
        const t = px / w * T, env = Math.exp(-t * 6.9 / Math.max(.05, dec)), f = v.tune / 8 * (1 + pun * 1.5 * Math.exp(-t / .003));
        let y = Math.sin(2 * Math.PI * f * t) * env * Math.max(.04, sub); const k2 = 1 + drv * 4; y = Math.tanh(k2 * y) / Math.tanh(k2);
        const yy = mid - Math.max(-1, Math.min(1, y)) * (h / 2 - 4 * d); px ? x.lineTo(px, yy) : x.moveTo(px, yy);
      }
      x.stroke(); x.globalAlpha = 1; r = `${Math.round(v.tune)} Hz · ${ms(v.boom)}`;
    }
    if (k === 'echo' || k === 'delay') {
      const T = 2.4; const taps = [];
      if (k === 'echo') { const N = Math.round(v.repeats), g = N > 1 ? Math.pow(10, TAIL_DB / (20 * (N - 1))) : 1; for (let i = 1; i <= N; i++) taps.push({ t: i * v.time / 1000, a: (v.mix / 100) * Math.pow(g, i - 1), dark: i }); r = `${ms(v.time)} · ${N} repeat${N > 1 ? 's' : ''}`; }
      else { const tm = delayMs(c) / 1000; for (let i = 1; i < 60; i++) { const g = (v.mix / 100) * Math.pow(v.fb / 100, i - 1); if (g < .004 || i * tm > T) break; taps.push({ t: i * tm, a: g, side: v.pp && S.file.ch === 2 ? (i % 2 ? 1 : -1) : 0 }); } r = `${v.sync ? `= ${Math.round(tm * 1000)} ms at ${Math.round(c.tempo)} bpm` : `${Math.round(tm * 1000)} ms`} · ${taps.length} heard`; }
      axis(); const bw = 3 * d; x.fillStyle = t3; x.fillRect(2 * d, 4 * d, bw, mid - 4 * d); x.fillRect(2 * d, mid, bw, mid - 4 * d);
      x.fillStyle = t2; x.globalAlpha = on ? 1 : .45;
      taps.forEach(tp => { if (tp.t > T) return; const px = 2 * d + tp.t / T * (w - 8 * d), hh = Math.max(0, Math.min(1, (20 * Math.log10(Math.max(1e-6, tp.a)) + 60) / 60)) * (mid - 4 * d); // 60 dB scale: every repeat stays visible
        if (k === 'echo') { x.globalAlpha = (on ? 1 : .45) * Math.max(.35, 1 - tp.dark * (1 - (v.tone - 1000) / 11000) * .12); x.fillRect(px, mid - hh, bw, hh * 2); }
        else if (tp.side > 0) x.fillRect(px, mid - hh, bw, hh); else if (tp.side < 0) x.fillRect(px, mid, bw, hh); else x.fillRect(px, mid - hh, bw, hh * 2); });
      x.globalAlpha = 1;
    }
    if (k === 'chorus' || k === 'flanger') {
      const T = 4, n = k === 'chorus' ? v.voices : 1, dep = v.depth / 100; axis(); x.strokeStyle = t2;
      for (let j = 0; j < n; j++) { x.globalAlpha = (on ? 1 : .45) * (j ? .55 : 1); x.beginPath(); for (let px = 0; px <= w; px += 2) { const t = px / w * T, y = Math.sin(2 * Math.PI * v.rate * t + j * 2 * Math.PI / n) * dep; const yy = mid - y * (h / 2 - 5 * d); px ? x.lineTo(px, yy) : x.moveTo(px, yy); } x.stroke(); }
      x.globalAlpha = 1; r = k === 'chorus' ? `${n} voices · ${v.rate.toFixed(2)} Hz` : `${v.rate.toFixed(2)} Hz · fb ${sgn(Math.round(v.fb))}%`;
    }
    if (R) R.textContent = r;
  }
  /** Robot stage scopes (A4.2): what the settings do, drawn from the settings (never accent). */
  function drawStage(k, c, x, w, h, d, on) {
    const v = c.robot[k], t2 = E.css('--text-2'), t3 = E.css('--text-3'), al = on ? 1 : .45, pad = 4 * d, dash = a => x.setLineDash(a ? [2 * d, 3 * d] : []);
    x.lineJoin = 'round';
    if (k === 'tune') { // real voice trace (dashed) and tuned output (solid) from the slice's track; target notes until it's ready
      const lo = 34, hi = 70, y = m => h - pad - (Math.max(lo, Math.min(hi, m)) - lo) / (hi - lo) * (h - 2 * pad);
      x.font = `${10 * d}px ${E.css('--font-mono')}`; x.lineWidth = 1 * d; x.strokeStyle = t3; x.globalAlpha = .35;
      for (const m of [36, 48, 60]) { x.beginPath(); x.moveTo(0, y(m)); x.lineTo(w, y(m)); x.stroke(); }
      x.globalAlpha = 1; x.fillStyle = t3; for (const m of [36, 48, 60]) x.fillText(CH.noteName(m), 2 * d, y(m) - 3 * d);
      const e = trackFor(target(), false), cv = e && e.st === 'ready' ? tuneCurve(e, c) : null;
      const label = v.mode === 'mono' ? `held ${CH.noteName(v.note)}` : `${NOTE_N[v.key]} ${v.scale}`;
      if (cv) {
        const n = cv.n, X = j => j / Math.max(1, n - 1) * w, step = Math.max(1, Math.floor(n / Math.max(1, w / d))), tr = e.track, sp = F.crv.sp;
        const silent = j => { const q = Math.floor(j * cv.hop * sp / tr.hop); return q >= 0 && q < tr.silent.length && tr.silent[q] === 1; };
        x.fillStyle = t3; x.globalAlpha = .16;                       // unvoiced (not silent) spans: pass through as they are
        for (let j = 0; j < n; j += step) if (!cv.voiced[j] && !silent(j)) x.fillRect(X(j), 0, X(Math.min(n - 1, j + step)) - X(j) + 1, h);
        const line = (arr, lw, alpha, dashed) => {
          x.lineWidth = lw; x.globalAlpha = alpha; dash(dashed); x.beginPath(); let pen = false;
          for (let j = 0; j < n; j += step) { if (!cv.voiced[j]) { pen = false; continue; } const px = X(j), py = y(arr[j]); pen ? x.lineTo(px, py) : x.moveTo(px, py); pen = true; }
          x.stroke(); dash(0);
        };
        x.strokeStyle = t3; line(cv.inS, 1.25 * d, 1, true);
        x.strokeStyle = t2; line(cv.outS, 1.75 * d, al, false);
        x.globalAlpha = 1;
        return label;
      }
      x.strokeStyle = t2; x.globalAlpha = al;
      if (v.mode === 'mono') { x.lineWidth = 1.75 * d; x.beginPath(); x.moveTo(24 * d, y(v.note)); x.lineTo(w, y(v.note)); x.stroke(); }
      else { x.lineWidth = 1 * d; dash(1); const pcs = SC_PC[v.scale]; for (let m = lo; m <= hi; m++) if (pcs.includes(((m - v.key) % 12 + 12) % 12)) { x.beginPath(); x.moveTo(24 * d, y(m)); x.lineTo(w, y(m)); x.stroke(); } dash(0); }
      x.globalAlpha = 1;
      return e && e.st === 'loading' && on ? 'listening…' : label;
    }
    if (k === 'formant') {
      const env = (f, sc) => { let e = 0; for (const [p, a] of [[700, 1], [1220, .8], [2600, .55]]) { const o = Math.log2(f / (p * sc)); e += a * Math.exp(-(o * o) / (2 * .16 * .16)); } return e; };
      const sc = Math.pow(2, v.shift / 12), X = px => 200 * Math.pow(2, px / w * Math.log2(5000 / 200)), y = e => h - pad - Math.min(1, e) * (h - 2 * pad);
      x.strokeStyle = t3; x.lineWidth = 1.25 * d; dash(1); x.beginPath(); for (let px = 0; px <= w; px += d) { const yy = y(env(X(px), 1)); px ? x.lineTo(px, yy) : x.moveTo(px, yy); } x.stroke(); dash(0);
      x.strokeStyle = t2; x.lineWidth = 1.75 * d; x.globalAlpha = al; x.beginPath(); for (let px = 0; px <= w; px += d) { const yy = y(env(X(px), sc)); px ? x.lineTo(px, yy) : x.moveTo(px, yy); } x.stroke(); x.globalAlpha = 1;
      return `×${sc.toFixed(2)} · note held`;
    }
    if (k === 'vocoder') { // band layout; live heights = the output spectrum in each band while playing (real data, not a simulation)
      const n = v.bands, gap = Math.max(1, 2 * d * (16 / n)), bw = (w - gap * (n - 1)) / n, live = S.play && F.hear === 'fx' && F.eng && F.eng.playing && specLevels(n);
      x.globalAlpha = al;
      for (let i = 0; i < n; i++) {
        const e = live ? live[i] : 0.12, hh = Math.max(1 * d, Math.min(1, e) * (h - 2 * pad));
        x.fillStyle = live ? t2 : t3; x.fillRect(i * (bw + gap), h - pad - hh, bw, hh);
      }
      const fe = v.follow ? trackFor(target(), false) : null;
      x.globalAlpha = 1; return `${n} · ${v.carrier} · ${v.follow ? (fe && fe.st === 'loading' && on ? 'listening…' : 'follows voice') : CH.noteName(v.note)}`;
    }
    if (k === 'ring') {
      const f0 = 180, X = f => Math.log(f / 20) / Math.log(4000 / 20) * w, H = h - 2 * pad, mix = v.mix / 100, fc = v.freq, sq = v.shape === 'square';
      const bar = (f, a) => { if (f < 20 || f > 4000 || a <= 0) return; x.fillRect(X(f) - d, h - pad - Math.min(1, a) * H, 2 * d, Math.min(1, a) * H); };
      x.fillStyle = t3; x.globalAlpha = .9; [[f0, 1], [2 * f0, .6], [3 * f0, .35]].forEach(([f, a]) => bar(f, a * (1 - mix * .75)));
      x.fillStyle = t2; x.globalAlpha = al; [[f0, 1], [2 * f0, .6], [3 * f0, .35]].forEach(([f, a]) => (sq ? [[1, 1], [3, .33], [5, .2]] : [[1, 1]]).forEach(([hn, ha]) => { bar(f + hn * fc, a * ha * mix * .8); bar(Math.abs(f - hn * fc), a * ha * mix * .8); }));
      x.globalAlpha = 1; x.font = `${10 * d}px ${E.css('--font-mono')}`; x.fillStyle = t3; [[100, '100'], [1000, '1k']].forEach(([f, l]) => x.fillText(l, X(f) + 2 * d, 10 * d));
      return `${Math.round(Math.abs(f0 - fc))} · ${Math.round(f0 + fc)} Hz`;
    }
    if (k === 'reson') {
      const f = v.by === 'note' ? mtof(v.note) : v.hz, fb = v.fb / 100, dm = v.damp / 100, X = px => 40 * Math.pow(2, px / w * Math.log2(8000 / 40));
      const resp = fr => { const g = fb * (1 - dm * Math.min(1, fr / 6000) * .9), wT = 2 * Math.PI * fr / f, re = 1 - g * Math.cos(wT), im = g * Math.sin(wT); return 20 * Math.log10(1 / Math.sqrt(re * re + im * im)); };
      const top = Math.max(12, 20 * Math.log10(1 / (1 - fb + .02))), y = db => h - pad - Math.max(0, Math.min(1, (db + 6) / (top + 6))) * (h - 2 * pad);
      x.strokeStyle = t2; x.lineWidth = 1.5 * d; x.globalAlpha = al; x.beginPath(); for (let px = 0; px <= w; px += d / 2) { const yy = y(resp(X(px))); px ? x.lineTo(px, yy) : x.moveTo(px, yy); } x.stroke(); x.globalAlpha = 1;
      return `${v.by === 'note' ? CH.noteName(v.note) + ' · ' : ''}${hz(f)}`;
    }
    if (k === 'crush') {
      const TT2 = .004, lv = Math.pow(2, v.bits), q = sm => Math.round(sm * (lv / 2)) / (lv / 2), y = sm => h / 2 - sm * (h / 2 - pad);
      x.strokeStyle = t3; x.globalAlpha = .45; x.lineWidth = 1 * d; x.beginPath(); x.moveTo(0, h / 2); x.lineTo(w, h / 2); x.stroke(); x.globalAlpha = 1;
      x.lineWidth = 1.25 * d; dash(1); x.beginPath(); for (let px = 0; px <= w; px += d) { const yy = y(Math.sin(2 * Math.PI * 500 * px / w * TT2) * .9); px ? x.lineTo(px, yy) : x.moveTo(px, yy); } x.stroke(); dash(0);
      x.strokeStyle = t2; x.lineWidth = 1.5 * d; x.globalAlpha = al; x.beginPath(); let last = null;
      for (let px = 0; px <= w; px += d / 2) { const t = px / w * TT2, th = Math.floor(t * v.rate) / v.rate, yy = y(q(Math.sin(2 * Math.PI * 500 * th) * .9)); if (last == null) x.moveTo(px, yy); else { x.lineTo(px, last); x.lineTo(px, yy); } last = yy; }
      x.stroke(); x.globalAlpha = 1; return `${lv} steps · alias > ${hz(v.rate / 2)}`;
    }
    return '';
  }
  let vocBuf = null;
  /** Output spectrum averaged into n log-spaced bands 80 Hz–8 kHz (the vocoder's band layout), 0..1, or null. */
  function specLevels(n) {
    const an = F.eng.analyser; if (!vocBuf || vocBuf.length !== an.frequencyBinCount) vocBuf = new Float32Array(an.frequencyBinCount);
    if (!F.eng.spectrum(vocBuf)) return null;
    const binHz = F.eng.rate / an.fftSize, out = [];
    for (let i = 0; i < n; i++) {
      const f0 = 80 * Math.pow(100, i / n), f1 = 80 * Math.pow(100, (i + 1) / n); let m = -120;
      for (let b = Math.max(1, Math.floor(f0 / binHz)); b <= Math.min(vocBuf.length - 1, Math.ceil(f1 / binHz)); b++) if (vocBuf[b] > m) m = vocBuf[b];
      out.push(Math.max(0, Math.min(1, (m + 90) / 84)));
    }
    return out;
  }
  function placeSegs(host) { if (!host) return; host.querySelectorAll('.seg').forEach(seg => { const b = seg.querySelector('[aria-checked="true"]'), t = seg.querySelector('.thumb'); if (!b || !t) return; t.style.width = b.offsetWidth + 'px'; t.style.transform = `translateX(${b.offsetLeft - 2}px)`; }); }
  /** k: a group key or a robot stage. */
  function wireBody(k, c) {
    const b = fxEl().querySelector('.fx-body'), fo = fxOf();
    requestAnimationFrame(() => { placeSegs(b); if (k === 'eq') drawEq(); drawScope(); lfoTick(true); });
    if (!isStage(k)) $('#modSw') && ($('#modSw').onclick = () => togglePower(k));
    $('#modReset').onclick = () => {
      fxSnap(); const d = CH.defaults(settings());
      if (isStage(k)) { const on = c.robot[k].on; c.robot[k] = d.robot[k]; c.robot[k].on = on; }
      else if (k === 'out') c.out = d.out; else { const on = c[k].on; c[k] = d[k]; c[k].on = on; }
      changed(fo, `${k} reset`); render(true); E.renderAll(); toast(`${fxName(k)} reset`, 'Undo', E.undo);
    };
    b.querySelectorAll('.seg').forEach(seg => {
      seg.querySelectorAll('button').forEach(btn => btn.onclick = () => {
        fxSnap(); const v = btn.dataset.v;
        if (seg.id === 'segVoices') c.chorus.voices = Number(v); if (seg.id === 'segDMode') c.delay.sync = v === 'sync'; if (seg.id === 'segNote') c.delay.note = v;
        if (seg.dataset.sk) { const [st, f] = seg.dataset.sk.split(':'); c.robot[st][f] = f === 'follow' ? v === 'follow' : v; }
        changed(fo, seg.dataset.sk || seg.id); const fid = btn.dataset.fid; render(true); E.renderAll(); fxEl().querySelector(`[data-fid="${fid}"]`)?.focus();
      });
      seg.onkeydown = e => { if (!['ArrowLeft', 'ArrowRight'].includes(e.key)) return; e.preventDefault(); e.stopPropagation(); const bs = [...seg.querySelectorAll('button')], i = bs.findIndex(x => x.getAttribute('aria-checked') === 'true'); bs[Math.max(0, Math.min(bs.length - 1, i + (e.key === 'ArrowRight' ? 1 : -1)))].click(); };
    });
    $('#swPing') && ($('#swPing').onclick = () => { fxSnap(); c.delay.pp = !c.delay.pp; changed(fo, 'ping-pong'); render(true); $('#swPing').focus(); });
    $('#swLim') && ($('#swLim').onclick = () => { fxSnap(); c.out.lim = !c.out.lim; if (c.out.lim) F.clipDb = null; changed(fo, 'limiter'); render(true); $('#swLim').focus(); });
    b.querySelectorAll('[data-qk]').forEach(q => q.onclick = () => {
      fxSnap(); const qm = q.dataset.qm || 'pitch';
      if (isStage(qm)) c.robot[qm][q.dataset.qk] = +q.dataset.qv; else c.pitch[q.dataset.qk] = +q.dataset.qv;
      changed(fo, `${qm} ${q.dataset.qk}`); renderBody(false); renderHead(); renderStrip(); E.renderAll(); fxEl().querySelector(`[data-fid="vb-${qm}-${q.dataset.qk}"]`)?.focus();
    });
    wireTap(c, fo);
    if (k === 'eq') wireEq(c, fo);
  }
  /** Power: a group, a robot stage, or 'robot' (= the group bypass, D37). Output and Modulators have none. */
  function togglePower(k) {
    const fo = fxOf(); if (!fo || exporting()) return;
    const c = fo.c, sl = where();
    if (isStage(k)) {
      fxSnap(); c.robot[k].on = !c.robot[k].on;
      log('info', 'fx', `${sl}: robot stage ${k} ${c.robot[k].on ? 'on' : 'off'}${c.robot[k].on && !c.robot.on ? ' (Robot is bypassed)' : ''}`);
      changed(fo, `robot.${k} ${c.robot[k].on ? 'on' : 'off'}`);
    } else if (k === 'robot') {
      fxSnap(); c.robot.on = !c.robot.on;
      log('info', 'fx', `${sl}: Robot ${c.robot.on ? 'on' : 'bypassed'} (${RST.filter(x => c.robot[x].on).join(', ') || 'no stages on'})`);
      changed(fo, `robot ${c.robot.on ? 'on' : 'bypass'}`);
    } else {
      if (!MOD[k] || MOD[k].always || MOD[k].nopow) return;
      fxSnap(); c[k].on = !c[k].on; changed(fo, `${k} ${c[k].on ? 'on' : 'off'}`);
    }
    render(true); E.renderAll();
  }

  /* ---------- Robot rack (A4.1 body, A4.7 stage tabs) ---------- */
  /** A4.9 pitch-tracker states for the stage that uses the track (Robot pitch heard; Vocoder on Follow voice). */
  function trkNote(c, k) {
    const uses = (k === 'tune' && CH.robotOn(c, 'tune') && c.robot.tune.strength > 0) || (k === 'vocoder' && CH.robotOn(c, 'vocoder') && c.robot.vocoder.follow);
    if (!uses) return '';
    const e = trackFor(target(), false); if (!e) return '';
    if (e.st === 'loading') return `<span class="trk">${TRK_LOADING}</span>`;
    if (e.st === 'failed') return `<span class="offnote">${esc(e.human)}</span>`;
    if (e.pct > UNVOICED_WARN) return `<span class="offnote">No steady pitch in ${e.pct}% of this slice (breaths, whispers, noise). Those parts pass through as they are.</span>`;
    return '';
  }
  function stageBody(k, c) {
    const m = STM[k], v = c.robot[k], vb = pk => vbHTML(k, m.p.find(p => p.k === pk), getV(c, k, pk));
    const seg = sk => { const sg = m.segs.find(x => x.k === sk), cur = sg.bool ? (v[sk] ? 'follow' : 'fixed') : v[sk]; return segHTML(`seg-${k}-${sk}`, sg.opts, cur, `${m.n}: ${sg.l}`, `data-sk="${k}:${sk}"`); };
    const qp = (pk, vals, f) => `<div class="qp" role="group" aria-label="Quick values">${vals.map(x => `<button data-qm="${k}" data-qk="${pk}" data-qv="${x}" aria-pressed="${v[pk] === x}" tabindex="-1">${f(x)}</button>`).join('')}</div>`;
    let left = '';
    switch (k) {
      case 'tune': left = `<div class="rrow">${seg('mode')}</div><div class="knobs">${v.mode === 'mono' ? vb('note') + vb('strength') + vb('glide') : vb('key') + vb('scale') + vb('speed') + vb('strength')}</div>`; break;
      case 'formant': left = `<div class="knobs one">${vb('shift')}</div>${qp('shift', [-12, -7, -4, -2, 0, 2, 4, 7, 12], x => x ? fx1(x, 0) : '0')}<div class="cap" id="capForm">${formCap(v)}</div>`; break;
      case 'vocoder': left = `<div class="rrow">${seg('carrier')}${seg('follow')}</div><div class="knobs">${!v.follow ? vb('note') : ''}${vb('bands')}${vb('att')}${vb('rel')}${vb('sib')}${vb('mix')}</div>`; break;
      case 'ring': left = `<div class="rrow">${seg('shape')}</div><div class="knobs">${vb('freq')}${vb('mix')}</div>${qp('freq', [30, 55, 110, 220, 440, 880], x => x + ' Hz')}`; break;
      case 'reson': left = `<div class="rrow">${seg('by')}</div><div class="knobs">${v.by === 'note' ? vb('note') : vb('hz')}${vb('fb')}${vb('damp')}${vb('mix')}</div>`; break;
      case 'crush': left = `<div class="knobs">${vb('bits')}${vb('rate')}${vb('mix')}</div>${qp('bits', [1, 2, 4, 6, 8, 12, 16], x => x + ' bit')}`; break;
    }
    return `<div class="split"><div class="rleft">${left}</div>${scopeHTML(k)}</div>`;
  }
  function robotRender(c, b) {
    const k = F.rStage, m = STM[k], g = c.robot.on;
    const tabs = STG.map(sm => { const on = c.robot[sm.k].on; return `<button class="rtab${on ? ' on' : ''}${on && !g ? ' byp' : ''}" role="tab" data-rst="${sm.k}" data-fid="rst-${sm.k}" aria-selected="${sm.k === k}" tabindex="${sm.k === k ? 0 : -1}"
      aria-label="${sm.n}, ${on ? (g ? 'on' : 'on, bypassed') : 'off'}" title="${sm.n} · Enter turns it on or off"><span class="led"></span><span class="f">${sm.n}</span><span class="s">${sm.s}</span>${groupMod(c, sm.k) ? '<span class="lft">∿</span>' : ''}</button>`; }).join('');
    const any = RST.some(s => c.robot[s].on);
    const note = !g && any ? `<span class="offnote">Robot is bypassed — all six stages are skipped. Their settings stay.</span>`
      : !c.robot[k].on ? `<span class="offnote">Off — you won't hear ${m.n} until it's on. Settings still change.</span>` : m.desc;
    b.innerHTML = `<div class="mh rbh"><h3>Robot</h3><button class="sw" role="switch" id="modSw" data-fid="sw" aria-checked="${g}" aria-label="Robot stages on" title="Off bypasses all six stages and keeps their settings"></button>
    <div class="rtabs" role="tablist" aria-label="Robot stages, in signal order">${tabs}</div><span class="grow"></span><button class="btn ghost" id="modReset" data-fid="modreset" title="Reset ${m.n} to its defaults">Reset</button></div>
    <div class="mc rmc" id="mc"><div class="rdesc" id="rdesc">${(!g && any ? '' : trkNote(c, k)) || note}</div>${stageBody(k, c)}</div>`;
    wireBody(k, c);
    $('#modSw').onclick = () => togglePower('robot');
    const tl = b.querySelector('.rtabs');
    tl.addEventListener('click', e => { const t = e.target.closest('.rtab'); if (!t) return; if (e.target.closest('.led')) togglePower(t.dataset.rst); else { F.rStage = t.dataset.rst; persist(); render(true); } fxEl().querySelector(`[data-fid="rst-${t.dataset.rst}"]`)?.focus(); });
    tl.addEventListener('keydown', e => {
      const t = e.target.closest('.rtab'); if (!t) return; const i = RST.indexOf(t.dataset.rst);
      if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') { e.preventDefault(); e.stopPropagation(); F.rStage = RST[Math.max(0, Math.min(5, i + (e.key === 'ArrowRight' ? 1 : -1)))]; persist(); render(true); fxEl().querySelector(`[data-fid="rst-${F.rStage}"]`)?.focus(); }
      if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); togglePower(t.dataset.rst); fxEl().querySelector(`[data-fid="rst-${t.dataset.rst}"]`)?.focus(); }
      if (e.key === 'ArrowDown') { e.preventDefault(); e.stopPropagation(); fxEl().querySelector('.rmc .seg [tabindex="0"], .rmc .vb')?.focus(); }
    });
  }

  /* ---------- Modulators (A4.3, A4.7 LFO card + target picker) ---------- */
  const fmtPer = sec => sec < 1 ? `${Math.round(sec * 1000)} ms` : `${sec.toFixed(2)} s`;
  /** Turning an effect on from an LFO card ("Turn on Flanger"); a robot stage also clears a Robot bypass (A4.3). */
  const fxLive = (c, fx) => fx === 'out' || (isStage(fx) ? CH.robotOn(c, fx) : c[fx].on);
  function rangeTxt(c, l) {
    const o = tgtOf(c, l.target), [lo, hi] = swing(c, l.target, o.v, [l.depth]);
    return `${o.p.fmt(quant(o.p, lo, true))} – ${o.p.fmt(quant(o.p, hi, true))}`;
  }
  function lfoCard(c, i) {
    const l = c.lfo[i], t = l.target && TGTM[l.target], off = t && !fxLive(c, t.fx), per = 1 / lfoHz(l, c.tempo), mi = `lfo${i}`;
    const sel = segHTML(`seg-lsel${i}`, [[0, 'LFO 1'], [1, 'LFO 2']].map(([v, n]) => [String(v), n]), String(F.lfoCur), 'Which LFO', 'data-ui="1"', ' lfsel');
    const shapes = segHTML(`seg-lshape${i}`, SHAPES.map(([v, n, d]) => [v, `<svg viewBox="0 0 16 12" aria-hidden="true"><path d="${d}"/></svg>`, n]), l.shape, `LFO ${i + 1} shape`, `data-lf="${i}:shape"`, ' shp');
    const mode = segHTML(`seg-lmode${i}`, [['hz', 'Hz'], ['sync', 'Sync']], l.sync ? 'sync' : 'hz', `LFO ${i + 1} rate in`, `data-lf="${i}:sync"`);
    const rate = l.sync ? vbHTML(mi, LFP.notei, LNK.indexOf(l.note)) : vbHTML(mi, LFP.hz, l.hz);
    const lower = !t ? `<div class="lcap">Pick a control for LFO ${i + 1} to move up and down on a loop.</div>`
      : off ? `<div class="lcap off">${fxName(t.fx)} is off, so you won't hear this.<button class="btn" data-lfxon="${t.fx}" data-fid="lfxon${i}">Turn on ${fxName(t.fx)}</button></div>`
      : !l.sync ? `<div class="lcap" title="Starts at the slice start, so every play and the export move the same way">One cycle every <b>${fmtPer(per)}</b>, from the slice start.</div>`
      : tempoHTML('ltempo', `l${i}`, `ltap${i}`, `<span class="vhint" title="One tempo per slice: Delay sync uses it too">= ${fmtPer(per)}</span>`);
    return `<section class="lfo${l.on ? ' on' : ''}${F.lfoCur === i ? ' cur' : ''}" aria-label="LFO ${i + 1}">
    <div class="lh"><h4>LFO ${i + 1}</h4>${sel}<button class="sw" role="switch" data-lsw="${i}" data-fid="lsw${i}" aria-checked="${l.on}" aria-label="LFO ${i + 1} on"></button>
      <button class="btn ltgt" data-ltgt="${i}" data-fid="ltgt${i}" aria-haspopup="dialog" aria-expanded="false" title="What LFO ${i + 1} moves">${t ? `<span class="tg">${t.g}</span><span class="tl">${t.l}</span><span class="ts">${t.s}</span>` : '<span class="tl none">Pick what it moves</span>'}<svg class="chev"><use href="#i-chev"/></svg></button>
      ${t ? `<button class="ico-btn lgo" data-lgo="${i}" data-fid="lgo${i}" aria-label="Show ${t.g} ${t.l}" title="Show ${t.g} › ${t.l}">${ICON('i-arrow')}</button>` : ''}</div>
    <div class="lrow">${shapes}${mode}</div>
    <div class="lknobs">${rate}${vbHTML(mi, LFP.depth, l.depth)}</div>
    ${lower}
    <figure class="lscope" aria-label="LFO ${i + 1}: where it moves the control over 4 seconds"><canvas data-lsc="${i}"></canvas><figcaption><span data-lsr="${i}">${t ? rangeTxt(c, l) : ''}</span></figcaption></figure></section>`;
  }
  function lfoLog(c, i, why) {
    const l = c.lfo[i];
    log('info', 'fx', `${where()}: LFO ${i + 1} ${!l.on ? 'off' : !l.target ? 'on, no target' : `→ ${l.target} ${l.shape} ${l.sync ? LNL[LNK.indexOf(l.note)] : `${l.hz.toFixed(1)} Hz`} depth ${l.depth}`}${why ? ` (${why})` : ''}`);
  }
  function modRender(c, b) {
    const fo = fxOf();
    b.innerHTML = `<div class="mc lmc" id="mc" style="grid-row:1/3"><div class="lfos">${[0, 1].map(i => lfoCard(c, i)).join('')}</div></div>`;
    requestAnimationFrame(() => { placeSegs(b); lfoTick(true); });
    b.querySelectorAll('.seg').forEach(seg => {
      seg.querySelectorAll('button').forEach(btn => btn.onclick = () => {
        const v = btn.dataset.v, fid = btn.dataset.fid;
        if (seg.dataset.ui) { F.lfoCur = +v; persist(); render(true); fxEl().querySelector(`[data-fid="seg-lsel${v}-${v}"]`)?.focus(); return; }
        fxSnap(); const [i, key] = seg.dataset.lf.split(':'), l = c.lfo[+i];
        if (key === 'sync') l.sync = v === 'sync'; else l[key] = v;
        changed(fo, `lfo${+i + 1}.${key}`); if (CH.lfoActive(l)) lfoLog(c, +i, key);
        render(true); E.renderAll(); fxEl().querySelector(`[data-fid="${fid}"]`)?.focus();
      });
      seg.onkeydown = e => { if (!['ArrowLeft', 'ArrowRight'].includes(e.key)) return; e.preventDefault(); e.stopPropagation(); const bs = [...seg.querySelectorAll('button')], j = bs.findIndex(x => x.getAttribute('aria-checked') === 'true'); bs[Math.max(0, Math.min(bs.length - 1, j + (e.key === 'ArrowRight' ? 1 : -1)))].click(); };
    });
    b.querySelectorAll('[data-lsw]').forEach(sw => sw.onclick = () => {
      const i = +sw.dataset.lsw, l = c.lfo[i]; fxSnap(); l.on = !l.on; changed(fo, `lfo${i + 1} ${l.on ? 'on' : 'off'}`); lfoLog(c, i);
      render(true); E.renderAll(); fxEl().querySelector(`[data-fid="lsw${i}"]`)?.focus(); if (l.on && !l.target) openLfoPop(i);
    });
    b.querySelectorAll('[data-ltgt]').forEach(x => x.onclick = () => ($('#lfoPop').classList.contains('on') && F.lfoPop === +x.dataset.ltgt ? closeLfoPop(true) : openLfoPop(+x.dataset.ltgt)));
    b.querySelectorAll('[data-lgo]').forEach(x => x.onclick = () => goTarget(c.lfo[+x.dataset.lgo].target));
    b.querySelectorAll('[data-lfxon]').forEach(x => x.onclick = () => {
      const k = x.dataset.lfxon; fxSnap();
      if (isStage(k)) { c.robot[k].on = true; c.robot.on = true; } else c[k].on = true;
      log('info', 'fx', `${where()}: ${k} turned on from an LFO card`);
      changed(fo, `${k} on (LFO)`); render(true); E.renderAll(); toast(`${fxName(k)} on`, 'Undo', E.undo);
    });
    wireTap(c, fo);
  }
  /** ↗: open the target's effect and focus the moving control. */
  function goTarget(id) {
    if (!id) return; const c = fxOf().c, o = tgtOf(c, id);
    if (o.m === 'eq') { F.mod = 'eq'; F.eqFocus = o.k; } else if (isStage(o.m)) { F.mod = 'robot'; F.rStage = o.m; } else F.mod = o.m;
    persist(); render(true);
    (o.m === 'eq' ? fxEl().querySelector(`[data-band="${o.k}"]`) : fxEl().querySelector(`[data-fid="vb-${o.m}-${o.k}"]`))?.focus();
  }
  /** LFO scopes: 4 s of the real shape (seeded random included), zoomed to this LFO's range; cursor at the playhead. */
  function drawLfoScopes(c, tau) {
    $$('#fx [data-lsc]').forEach(cv => {
      if (!cv.clientWidth) return;
      const i = +cv.dataset.lsc, l = c.lfo[i], t = l.target && TGTM[l.target]; const { w, h, d } = E.sizeCanvas(cv), x = cv.getContext('2d'); x.clearRect(0, 0, w, h);
      const t2 = E.css('--text-2'), t3 = E.css('--text-3'), pad = 4 * d;
      if (!t) { x.strokeStyle = t3; x.globalAlpha = .45; x.setLineDash([2 * d, 3 * d]); x.beginPath(); x.moveTo(0, h / 2); x.lineTo(w, h / 2); x.stroke(); x.setLineDash([]); x.globalAlpha = 1; return; }
      const o = tgtOf(c, t.id), sp = CH.resolveTarget(c, t.id), A = l.depth / 100 * sp.half, f0 = frac(o.p, o.v), TT4 = 4, fhz = lfoHz(l, c.tempo), hh = Math.min(0.25, 0.001 * fhz / 2);
      const val = wv => { const v = sp.scale === 'log' ? o.v * Math.pow(2, A * wv) : o.v + A * wv; return frac(o.p, Math.max(sp.lo, Math.min(sp.hi, v))); };
      const lo = Math.min(f0, val(-1)), hi = Math.max(f0, val(1)), span = Math.max(.02, hi - lo), y = f => h - pad - (f - lo) / span * (h - 2 * pad);
      x.setLineDash([2 * d, 3 * d]); x.strokeStyle = t3; x.lineWidth = 1 * d; [hi, lo].forEach(f => { x.beginPath(); x.moveTo(0, y(f)); x.lineTo(w, y(f)); x.stroke(); }); x.setLineDash([]);
      const per = TT4 * fhz, t0 = Math.floor((tau / S.file.rate) / TT4) * TT4 * fhz; // the 4 s window the playhead is in
      x.strokeStyle = t2; x.lineWidth = 1.5 * d; x.lineJoin = 'round'; x.globalAlpha = CH.lfoActive(l) ? 1 : .45; x.beginPath();
      for (let px = 0; px <= w; px += d) { const f = val(lfoShape(l.shape, t0 + px / w * per, hh, l.seed >>> 0)); px ? x.lineTo(px, y(f)) : x.moveTo(px, y(f)); }
      x.stroke(); x.globalAlpha = 1;
      if (CH.lfoActive(l)) { const cx = ((tau / S.file.rate) % TT4) / TT4 * w; x.fillStyle = E.css('--text-1'); x.fillRect(cx - d / 2, 0, d, h); }
      const r = fxEl().querySelector(`[data-lsr="${i}"]`); if (r) r.textContent = rangeTxt(c, l);
    });
  }
  function openLfoPop(i) {
    const fo = fxOf(); if (!fo || exporting()) return; const c = fo.c, pop = $('#lfoPop'), l = c.lfo[i], other = c.lfo[1 - i]; F.lfoPop = i;
    const opt = (id, lab, aux, cur) => `<div class="pr" role="option" tabindex="0" data-tid="${id}" aria-selected="${cur}"><span class="pn">${lab}</span>${aux ? `<span class="ps">${aux}</span>` : ''}${cur ? ICON('i-check', 'ck') : ''}</div>`;
    let html = `<div class="lst" role="listbox" aria-label="What LFO ${i + 1} moves">${opt('', 'Nothing', '', !l.target)}`, g = '';
    TGT.forEach(t => { if (t.g !== g) { g = t.g; html += `<h5>${g}${fxLive(c, t.fx) ? '' : '<i>· off</i>'}</h5>`; } html += opt(t.id, t.l, other.on && other.target === t.id ? `LFO ${2 - i} too` : '', l.target === t.id); });
    pop.innerHTML = html + '</div>';
    const btnEl = fxEl().querySelector(`[data-ltgt="${i}"]`), btn = btnEl.getBoundingClientRect(), main = $('#main').getBoundingClientRect();
    pop.style.left = Math.max(8, Math.min(main.width - 276, btn.left - main.left)) + 'px';
    const below = main.bottom - btn.bottom - 14, above = btn.top - main.top - 14; pop.classList.add('on');
    if (below >= 220 || below >= above) { pop.style.top = (btn.bottom - main.top + 6) + 'px'; pop.style.maxHeight = Math.min(340, below) + 'px'; }
    else { const hh = Math.min(340, above); pop.style.maxHeight = hh + 'px'; pop.style.top = (btn.top - main.top - Math.min(hh, pop.scrollHeight) - 6) + 'px'; }
    btnEl.setAttribute('aria-expanded', 'true');
    const curEl = pop.querySelector('.pr[aria-selected="true"]'); setTimeout(() => { curEl?.focus(); curEl?.scrollIntoView({ block: 'center' }); }, 20);
    pop.querySelectorAll('.pr').forEach(r => {
      const pick = () => {
        fxSnap(); l.target = r.dataset.tid || null; if (l.target) l.on = true;
        changed(fo, `lfo${i + 1} target`); lfoLog(c, i, 'target'); closeLfoPop(); render(true); E.renderAll(); fxEl().querySelector(`[data-fid="ltgt${i}"]`)?.focus();
      };
      r.onclick = pick;
      r.onkeydown = e => {
        e.stopPropagation(); const rs = [...pop.querySelectorAll('.pr')], j = rs.indexOf(r);
        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pick(); }
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); rs[Math.max(0, Math.min(rs.length - 1, j + (e.key === 'ArrowDown' ? 1 : -1)))].focus(); }
        if (e.key === 'Home' || e.key === 'End') { e.preventDefault(); rs[e.key === 'Home' ? 0 : rs.length - 1].focus(); }
        if (e.key === 'Escape') closeLfoPop(true);
      };
    });
  }
  function closeLfoPop(refocus) {
    const p = $('#lfoPop'); if (!p) return; const was = p.classList.contains('on'); p.classList.remove('on');
    const i = F.lfoPop; F.lfoPop = null; const b = i != null ? fxEl().querySelector(`[data-ltgt="${i}"]`) : null;
    b?.setAttribute('aria-expanded', 'false'); if (was && refocus) b?.focus();
  }

  /* ---------- value bar interaction ---------- */
  const vbParam = el => paramOf(el.dataset.m, el.dataset.p);
  function vbSet(el, v, live) {
    const fo = fxOf(), c = fo.c, p = vbParam(el); v = quant(p, v, true); setV(c, el.dataset.m, el.dataset.p, v);
    const f = frac(p, v) * 100, z = p.bip != null ? frac(p, p.bip) * 100 : 0;
    for (const q of ['.fill', '.ln']) { const n = el.querySelector(q); n.style.left = Math.min(f, z) + '%'; n.style.width = Math.max(Math.abs(f - z), .6) + '%'; }
    const vEl = el.querySelector('.v'); if (vEl) vEl.textContent = p.fmt(v); el.setAttribute('aria-valuenow', v); el.setAttribute('aria-valuetext', p.fmt(v));
    changed(fo, `${el.dataset.m}.${el.dataset.p}`);
    renderHead(); renderStrip(); drawScope(); placeBand(el); lfoTick(true); if (el.dataset.m === 'pitch') pitchCaps(c);
    if (el.dataset.m === 'formant') { const cf = $('#capForm'); if (cf) cf.innerHTML = formCap(c.robot.formant); }
    if (!live) { E.renderAll(); if (reBody(el, p)) renderBody(false); }
  }
  /** Bars whose value changes other text in the body (LFO timing/range, the tempo line, list bars like Note) re-render it once settled. */
  const reBody = (el, p) => lfoIdx(el.dataset.m) >= 0 || el.dataset.m === 'tempo' || !!p.list;
  const refocus = el => { const fid = el.dataset.fid; return () => fxEl().querySelector(`[data-fid="${fid}"]`)?.focus(); };
  let vbDrag = null;
  document.addEventListener('pointerdown', e => {
    const el = e.target.closest('#fx .vb'); if (!el || el.classList.contains('editing') || exporting()) return;
    const p = vbParam(el), fo = fxOf(); if (!fo) return;
    if (e.altKey) { fxSnap(); vbSet(el, p.def); toast(`${p.l} reset`); e.preventDefault(); return; }
    fxSnap(); el.focus(); el.setPointerCapture(e.pointerId);
    vbDrag = { el, p, x: e.clientX, f: frac(p, getV(fo.c, el.dataset.m, el.dataset.p)), w: el.clientWidth, moved: false };
    e.preventDefault();
  });
  document.addEventListener('pointermove', e => { if (!vbDrag) return; const d = vbDrag, dx = e.clientX - d.x; if (Math.abs(dx) > 2) d.moved = true; if (!d.moved) return; vbSet(d.el, unfrac(d.p, d.f + dx / d.w * (e.shiftKey ? 0.1 : 1)), true); });
  document.addEventListener('pointerup', () => { if (vbDrag) { if (vbDrag.moved) { E.renderAll(); if (reBody(vbDrag.el, vbDrag.p)) { const f = refocus(vbDrag.el); renderBody(false); f(); } } vbDrag = null; } });
  document.addEventListener('dblclick', e => { const el = e.target.closest('#fx .vb'); if (el && !exporting() && !vbParam(el).list) vbEdit(el, ''); });
  document.addEventListener('keydown', e => {
    const el = e.target.closest && e.target.closest('#fx .vb'); if (!el || el.classList.contains('editing') || exporting()) return;
    if (e.key === ' ' || e.ctrlKey && /^[zye]$/i.test(e.key)) return; // Space plays; Ctrl+Z/Y/E stay global
    const p = vbParam(el), fo = fxOf(), v = getV(fo.c, el.dataset.m, el.dataset.p), k = e.key;
    const f0 = refocus(el), set = x => { vbSet(el, x); if (!el.isConnected) f0(); };
    const move = dir => { e.preventDefault(); fxSnap(true); if (p.scale === 'log') set(unfrac(p, frac(p, v) + dir * 0.01 * (e.shiftKey ? 10 : e.ctrlKey ? 0.1 : 1))); else set(v + dir * (e.ctrlKey && p.fine ? p.fine : p.step) * (e.shiftKey && !p.list ? 10 : 1)); };
    if (k === 'ArrowRight' || k === 'ArrowUp') return move(1);
    if (k === 'ArrowLeft' || k === 'ArrowDown') return move(-1);
    if (k === 'PageUp' || k === 'PageDown') { e.preventDefault(); fxSnap(true); return set(unfrac(p, frac(p, v) + (k === 'PageUp' ? .1 : -.1))); }
    if (k === 'Home' || k === 'End') { e.preventDefault(); fxSnap(); return set(k === 'Home' ? p.min : p.max); }
    if (k === 'Backspace' || k === 'Delete') { e.preventDefault(); fxSnap(); set(p.def); return toast(`${p.l} reset`); }
    if (k === 'Enter' || /^[0-9.\-]$/.test(k)) { e.preventDefault(); if (p.list) return; return vbEdit(el, k === 'Enter' ? '' : k); } // list bars (notes, keys, bands, sync lengths) step only (A4.2)
  });
  function vbEdit(el, first) {
    const p = vbParam(el), fo = fxOf(), cur = getV(fo.c, el.dataset.m, el.dataset.p);
    el.classList.add('editing'); const vEl = el.querySelector('.v'); const inp = document.createElement('input'); inp.value = first || String(Number(cur.toFixed(2))); inp.setAttribute('aria-label', `${p.l}, type a value`);
    vEl.replaceWith(inp); inp.focus(); if (!first) inp.select();
    let hint = null;
    const done = ok => {
      if (ok) {
        const n = Number(String(inp.value).replace('−', '-').replace(/[^\d.\-]/g, ''));
        if (!isFinite(n) || n < p.min || n > p.max || inp.value.trim() === '') {
          el.classList.add('bad'); if (!hint) { hint = document.createElement('div'); hint.className = 'vhint err'; el.after(hint); }
          hint.textContent = `${p.l} goes from ${p.fmt(p.min)} to ${p.fmt(p.max)}.`; inp.focus(); return;
        }
        fxSnap(); setV(fo.c, el.dataset.m, el.dataset.p, quant(p, n, true)); changed(fo, `${el.dataset.m}.${el.dataset.p} typed`);
      }
      hint?.remove(); const fid = el.dataset.fid; renderBody(false); renderHead(); renderStrip(); E.renderAll(); fxEl().querySelector(`[data-fid="${fid}"]`)?.focus();
    };
    inp.onkeydown = e => { e.stopPropagation(); if (e.key === 'Enter') done(true); if (e.key === 'Escape') done(false); };
    inp.onblur = () => setTimeout(() => { if (el.isConnected && el.classList.contains('editing') && !el.classList.contains('bad')) done(true); }, 0);
    inp.oninput = () => { el.classList.remove('bad'); hint?.remove(); hint = null; };
  }

  /* ---------- EQ ---------- */
  let specBuf = null;
  function drawEq() {
    const cv = $('#eqCv'); if (!cv) return; const fo = fxOf(target(), false); if (!fo) return;
    const { w, h, d } = E.sizeCanvas(cv), x = cv.getContext('2d'), c = fo.c; x.clearRect(0, 0, w, h);
    const bands = [...$$('#eq .band')]; if (!bands.length) return; const r0 = cv.getBoundingClientRect();
    const cx = bands.map(b => { const r = b.getBoundingClientRect(); return (r.left + r.width / 2 - r0.left) * d; });
    const fx2x = f => cx[0] + Math.log2(f / 31) / Math.log2(16000 / 31) * (cx[9] - cx[0]);
    const y = db => h / 2 - Math.max(-12, Math.min(12, db)) / 12 * (h / 2);
    if (S.play && F.hear === 'fx' && F.eng && F.eng.playing) { // live output spectrum (after the chain)
      const an = F.eng.analyser; if (!specBuf || specBuf.length !== an.frequencyBinCount) specBuf = new Float32Array(an.frequencyBinCount);
      if (F.eng.spectrum(specBuf)) {
        x.fillStyle = E.css('--text-3'); x.globalAlpha = 0.18; const binHz = F.eng.rate / an.fftSize;
        for (let i = 0; i < 48; i++) {
          const f0 = 25 * Math.pow(2, i / 4.9), f1 = 25 * Math.pow(2, (i + 1) / 4.9); if (f0 > F.eng.rate / 2) break;
          let m = -120; for (let k = Math.max(1, Math.floor(f0 / binHz)); k <= Math.min(specBuf.length - 1, Math.ceil(f1 / binHz)); k++) if (specBuf[k] > m) m = specBuf[k];
          const e = Math.max(0, Math.min(1, (m + 90) / 84)), xx = fx2x(Math.sqrt(f0 * f1)); x.fillRect(xx - 2 * d, h - e * h, 4 * d, e * h);
        }
        x.globalAlpha = 1;
      }
    }
    x.beginPath(); for (let px = cx[0]; px <= cx[9]; px += 2) { const f = 31 * Math.pow(2, (px - cx[0]) / (cx[9] - cx[0]) * Math.log2(16000 / 31)); const yy = y(eqResp(c.eq.g, f)); px === cx[0] ? x.moveTo(px, yy) : x.lineTo(px, yy); }
    x.strokeStyle = E.css('--text-2'); x.lineWidth = 1.5 * d; x.globalAlpha = c.eq.on ? 0.9 : 0.45; x.stroke();
    x.lineTo(cx[9], h / 2); x.lineTo(cx[0], h / 2); x.closePath(); x.fillStyle = E.css('--text-2'); x.globalAlpha = 0.07; x.fill(); x.globalAlpha = 1;
  }
  function wireEq(c, fo) {
    const host = $('#eq'); let dr = null;
    const setBand = (i, g) => {
      g = Math.max(-12, Math.min(12, Math.round(g * 2) / 2)); if (c.eq.g[i] === g) return; c.eq.g[i] = g; changed(fo, `eq band ${EQL[i]}`);
      const b = host.querySelector(`[data-band="${i}"]`); b.querySelector('.th').style.top = (12 - g) / 24 * 100 + '%'; b.querySelector('.bv').textContent = fx1(g); b.classList.toggle('nz', !!g); b.setAttribute('aria-valuenow', g); b.setAttribute('aria-valuetext', `${fx1(g)} dB at ${hz(CH.EQ_HZ[i])}`);
      renderHead(); renderStrip(); drawEq();
    };
    host.addEventListener('pointerdown', e => {
      const b = e.target.closest('.band'); if (!b || exporting()) return; const i = +b.dataset.band; F.eqFocus = i; host.querySelectorAll('.band').forEach(x => x.tabIndex = x === b ? 0 : -1); b.focus();
      if (e.altKey) { fxSnap(); setBand(i, 0); return; } fxSnap(); const tr = b.querySelector('.tr').getBoundingClientRect(); dr = { i, tr }; b.setPointerCapture(e.pointerId); setBand(i, 12 - (e.clientY - tr.top) / tr.height * 24); e.preventDefault();
    });
    host.addEventListener('pointermove', e => { if (!dr) return; setBand(dr.i, 12 - (e.clientY - dr.tr.top) / dr.tr.height * 24); });
    host.addEventListener('pointerup', () => { if (dr) { dr = null; E.renderAll(); } });
    host.addEventListener('dblclick', e => { const b = e.target.closest('.band'); if (b) { fxSnap(); setBand(+b.dataset.band, 0); } });
    host.addEventListener('keydown', e => {
      const b = e.target.closest('.band'); if (!b) return; const i = +b.dataset.band, k = e.key;
      if (k === 'ArrowLeft' || k === 'ArrowRight') { e.preventDefault(); const j = Math.max(0, Math.min(9, i + (k === 'ArrowRight' ? 1 : -1))); F.eqFocus = j; host.querySelectorAll('.band').forEach(x => x.tabIndex = +x.dataset.band === j ? 0 : -1); host.querySelector(`[data-band="${j}"]`).focus(); return; }
      if (k === 'ArrowUp' || k === 'ArrowDown') { e.preventDefault(); fxSnap(true); setBand(i, c.eq.g[i] + (k === 'ArrowUp' ? 1 : -1) * (e.shiftKey ? 3 : 0.5)); return; }
      if (k === 'Backspace' || k === 'Delete') { e.preventDefault(); fxSnap(); setBand(i, 0); return; }
      if (k === 'Home' || k === 'End') { e.preventDefault(); fxSnap(); setBand(i, k === 'Home' ? -12 : 12); }
    });
  }
  /* ---------- Tap tempo (A4.7: in Delay sync and in an LFO card in sync; one tempo per slice) ---------- */
  let taps = [];
  function wireTap(c, fo) {
    fxEl().querySelectorAll('.fx-body [data-tap]').forEach(btn => btn.onclick = () => {
      const now = performance.now(); if (taps.length && now - taps[taps.length - 1] > 2000) taps = []; taps.push(now); taps = taps.slice(-4); // 4 taps averaged, reset after 2 s
      if (taps.length < 2) { toast('Keep tapping on the beat…'); return; }
      const iv = (taps[taps.length - 1] - taps[0]) / (taps.length - 1), bpm = Math.max(60, Math.min(200, Math.round(60000 / iv)));
      fxSnap(true); c.tempo = bpm; changed(fo, 'tempo tap'); const fid = btn.dataset.fid; renderBody(false); renderStrip(); toast(`Tempo from taps: ${bpm} bpm`); fxEl().querySelector(`[data-fid="${fid}"]`)?.focus();
    });
  }

  /* ---------- presets popover ---------- */
  const SAVE_HINT = 'Saves every effect, the EQ and both LFOs.';
  async function refreshPresets() { try { F.presets = await T.presets(); } catch (e) { log('warn', 'presets', `list failed: ${e.message}`); F.presets = { user: [], broken: null }; } }
  function presetLine(p) { const ch = p.chain, l = [...onList(ch), ...lfoList(ch)].join(' · ') || (ch.out.vol !== 0 ? `Volume ${fx1(ch.out.vol)} dB` : 'Nothing on'); return p.note ? `${l} · ${p.note}` : l; }
  async function openPresets(mode, dupeName) {
    const fo = fxOf(); if (!fo || exporting()) return;
    await refreshPresets();
    const pop = $('#fxPop'); F.pop = mode || 'list';
    const bi = builtins(settings()), user = F.presets.user, broken = F.presets.broken, cur = fo.pn, dupe = F.pop === 'dupe', n = S.regions.length;
    pop.innerHTML = `${broken ? `<div class="warnb">${ICON('i-alert')}<div>Your presets file couldn't be read, so only the built-ins are listed. TAPE kept it as <span class="mono">${esc(broken)}</span>; nothing was deleted.</div></div>` : ''}
    <div class="save"><label for="pName">Save ${target() === 'file' ? 'these' : 'this slice\'s'} effects as</label><div class="fxrow"><div class="num txt"><input id="pName" spellcheck="false" maxlength="60" placeholder="Preset name" value="${dupe ? esc(dupeName) : ''}" aria-describedby="pMsg"></div><button class="btn" id="pSave">Save</button></div>
      <div class="msg" id="pMsg">${dupe ? `You already have “${esc(dupeName)}”.<button class="btn" id="pReplace">Replace it</button> or pick another name.` : SAVE_HINT}</div></div>
    <div class="lst" role="listbox" aria-label="Presets"><h5>Yours</h5>${user.map((p, i) => `<div class="pr" role="option" tabindex="0" data-up="${i}" aria-current="${cur === p.name}"><span class="pn">${esc(p.name)}</span><span class="ps">${esc(presetLine(p))}</span><button aria-label="Delete ${esc(p.name)}" title="Delete" data-del="${i}" tabindex="-1">${ICON('i-trash')}</button></div>`).join('') || '<div class="ps" style="padding:4px 8px;color:var(--text-3)">None yet.</div>'}
      <h5>Built-in</h5>${bi.map((p, i) => `<div class="pr" role="option" tabindex="0" data-bp="${i}" aria-current="${cur === p.name}"><span class="pn">${esc(p.name)}</span><span class="ps">${esc(presetLine(p))}</span></div>`).join('')}</div>
    <div class="pf"><button class="btn" id="pCopy" ${n > 1 ? '' : 'disabled'}>Copy to all ${n > 1 ? n + ' ' : ''}slices</button><span style="flex:1"></span><button class="btn ghost" id="pFolder">Open presets folder</button></div>`;
    const btn = $('#fxPreset').getBoundingClientRect(), main = $('#main').getBoundingClientRect();
    pop.style.left = Math.max(8, btn.right - main.left - 320) + 'px'; pop.style.top = (btn.bottom - main.top + 6) + 'px';
    const below = main.bottom - btn.bottom - 14, above = btn.top - main.top - 14;
    pop.classList.add('on'); const ph = Math.min(360, pop.scrollHeight);
    if (below >= Math.min(ph, 260) || below >= above) pop.style.maxHeight = Math.min(360, below) + 'px';
    else { const h = Math.min(ph, above); pop.style.maxHeight = h + 'px'; pop.style.top = (btn.top - main.top - h - 6) + 'px'; }
    $('#fxPreset').setAttribute('aria-expanded', 'true');
    const nm = $('#pName'); setTimeout(() => (dupe ? nm : pop.querySelector('.pr[aria-current="true"]') || pop.querySelector('.pr') || nm).focus(), 30);
    const save = async replace => {
      const v = nm.value.trim(), msg = $('#pMsg');
      const r = await T.presetSave(v, fo.c, replace);
      if (!r.ok) {
        if (r.code === 'taken') return openPresets("dupe", r.existing || v);
        msg.className = 'msg err'; msg.textContent = r.human || 'That preset wasn\'t saved.'; return nm.focus();
      }
      fo.pn = r.name; fo.ed = false; closePresets(true); render(); toast(`${r.replaced ? 'Replaced' : 'Saved'} preset “${r.name}”`);
    };
    $('#pSave').onclick = () => save(false);
    nm.onkeydown = e => { e.stopPropagation(); if (e.key === 'Enter') save(false); if (e.key === 'Escape') closePresets(true); };
    nm.oninput = () => { const m = $('#pMsg'); m.className = 'msg'; m.textContent = SAVE_HINT; };
    $('#pReplace') && ($('#pReplace').onclick = () => save(true));
    pop.querySelectorAll('.pr').forEach(r => {
      const pick = () => { const p = r.dataset.up != null ? user[+r.dataset.up] : bi[+r.dataset.bp]; closePresets(true); loadPreset(p); };
      r.onclick = e => { if (e.target.closest('[data-del]')) return; pick(); };
      r.onkeydown = e => {
        if (e.key === 'Enter') { e.preventDefault(); pick(); }
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); const rs = [...pop.querySelectorAll('.pr')], i = rs.indexOf(r); rs[Math.max(0, Math.min(rs.length - 1, i + (e.key === 'ArrowDown' ? 1 : -1)))].focus(); }
        if ((e.key === 'Delete' || e.key === 'Backspace') && r.dataset.up != null) { e.preventDefault(); r.querySelector('[data-del]').click(); }
        if (e.key === 'Escape') closePresets(true);
        e.stopPropagation();
      };
    });
    pop.querySelectorAll('[data-del]').forEach(d => d.onclick = async e => {
      e.stopPropagation(); const p = user[+d.dataset.del]; const r = await T.presetDelete(p.name);
      if (!r.ok) { toast('That preset couldn\'t be deleted.', null, null, true); return; }
      await openPresets(); toast(`Deleted “${r.preset.name}”`, 'Undo', async () => { const u = await T.presetRestore(r.preset, r.index); if (!u.ok) toast('Couldn\'t bring it back — that name is taken now.', null, null, true); else if (F.pop) openPresets(); });
    });
    $('#pCopy').onclick = () => {
      fxSnap(); const j = JSON.stringify({ c: fo.c, pn: fo.pn, ed: fo.ed }); S.regions.forEach(r => { r.fx = JSON.parse(j); });
      log('info', 'presets', `Copy to all: this chain on all ${S.regions.length} slices (${CH.summary(fo.c)})`);
      changed(null, 'copy to all'); closePresets(true); E.renderAll(); render(true); toast(`Copied these effects to all ${S.regions.length} slices`, 'Undo', E.undo);
    };
    $('#pFolder').onclick = () => T.openPresets();
  }
  function closePresets(refocus) { const pop = $('#fxPop'); if (!pop) return; const was = pop.classList.contains('on'); pop.classList.remove('on'); F.pop = null; $('#fxPreset')?.setAttribute('aria-expanded', 'false'); if (was && refocus) $('#fxPreset')?.focus(); }
  function loadPreset(p) {
    const t = target(); if (t == null) return;
    const v = CH.validate(p.chain, settings()); if (!v.ok) { toast(v.error, null, null, true); return; }
    fxSnap(); const fo = { c: v.chain, pn: p.name, ed: false };
    if (t === 'file') S.fileFx = fo; else S.regions.find(r => r.id === t).fx = fo;
    const dropped = p.note === CH.DRUMS_REMOVED || v.fixes.includes(CH.DRUMS_REMOVED);
    log('info', 'presets', `loaded "${p.name}"${p.builtin ? ' (built-in)' : ''} on ${t === 'file' ? 'the whole file' : `slice ${sorted().findIndex(r => r.id === t) + 1}`}: ${CH.summary(fo.c)}`);
    if (dropped) log('info', 'presets', `"${p.name}": its drums block was dropped on load (the drum machine was removed)`);
    const first = heardKeys(fo.c)[0]; // Load selects the first heard effect; a robot stage opens Robot on that tab (A4.11)
    if (first) { if (isStage(first)) { F.mod = 'robot'; F.rStage = first; } else F.mod = first; persist(); }
    changed(null, 'preset'); E.renderAll(); render(true);
    toast(dropped ? `Loaded “${p.name}”. Its drum pattern was left out — the drum machine was removed` : `Loaded “${p.name}”`, 'Undo', E.undo);
  }

  /* ---------- head + strip events (delegated) ---------- */
  fxEl().addEventListener('click', e => {
    const t = e.target.closest('button'); if (!t || t.disabled) return;
    if (t.matches('.mod')) {
      const k = t.dataset.mod;
      if (e.target.closest('.led') && !MOD[k].always && !MOD[k].nopow) { togglePower(k); fxEl().querySelector(`[data-fid="mod-${k}"]`)?.focus(); return; }
      F.mod = k; F.first = false; if (!F.open) F.open = true; persist(); render(true); fxEl().querySelector(`[data-fid="mod-${k}"]`)?.focus(); return;
    }
    if (t.id === 'fxPreset') return $('#fxPop').classList.contains('on') ? closePresets(true) : openPresets();
    if (t.id === 'fxLoop') return setLoop(!F.loop, true);
    if (t.dataset.h) { setHear(t.dataset.h); return; }
    if (t.id === 'fxReset') { const tg = target(); fxSnap(); if (tg === 'file') S.fileFx = newFx(); else S.regions.find(r => r.id === tg).fx = newFx(); changed(null, 'reset all'); E.renderAll(); render(true); toast(`All effects on this ${tg === 'file' ? 'file' : 'slice'} reset`, 'Undo', E.undo); return; }
    if (t.id === 'fxColl') return toggleOpen();
    if (t.id === 'clipFix') { const fo = fxOf(); fxSnap(); fo.c.out.lim = true; F.clipDb = null; changed(fo, 'limiter on (clipping)'); render(true); toast(`Limiter on · peaks stay under ${fx1(fo.c.out.ceil)} dBTP`); }
  });
  fxEl().querySelector('.fx-strip').addEventListener('keydown', e => {
    const t = e.target.closest('.mod'); if (!t) return; const ks = MODS.map(m => m.k), i = ks.indexOf(t.dataset.mod);
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') { e.preventDefault(); const k = ks[Math.max(0, Math.min(ks.length - 1, i + (e.key === 'ArrowRight' ? 1 : -1)))]; F.mod = k; F.first = false; persist(); render(); fxEl().querySelector(`[data-fid="mod-${k}"]`).focus(); }
    if (e.key === 'Enter') { e.preventDefault(); togglePower(t.dataset.mod); fxEl().querySelector(`[data-fid="mod-${t.dataset.mod}"]`)?.focus(); }
    if (e.key === 'ArrowDown') { e.preventDefault(); fxEl().querySelector('.fx-body [tabindex="0"], .fx-body button, .fx-body .vb')?.focus(); }
  });
  document.addEventListener('pointerdown', e => { if ($('#lfoPop').classList.contains('on') && !e.target.closest('#lfoPop,[data-ltgt]')) closeLfoPop(); }, true);
  fxEl().querySelector('.fx-head').addEventListener('keydown', e => { const seg = e.target.closest('#fxHear'); if (seg && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) { e.preventDefault(); setHear(F.hear === 'fx' ? 'orig' : 'fx'); } });
  function setHear(h) {
    if (F.hear === h) return; F.hear = h; log('debug', 'fx', `hear ${h === 'fx' ? 'effects' : 'original'}`);
    if (F.eng && F.eng.playing) F.eng.setHear(h);
    render(true); fxEl().querySelector(`[data-fid="hear-${h === 'fx' ? 'f' : 'o'}"]`)?.focus();
  }
  function setLoop(on, say) {
    F.loop = on; T.set('editor.fxLoop', on); render();
    if (say) toast(on ? 'Loops the slice while you tune' : 'Plays the slice once');
    if (S.play && F.run && F.run.end != null) E.play(E.position(), F.run.end, true); // re-arm from here with the new loop setting
  }
  function toggleOpen(force) { F.open = force ?? !F.open; persist(); render(); setTimeout(E.renderAll, E.reduce ? 0 : 440); }
  (() => {
    const g = fxEl().querySelector('.fx-grip'); let d = null;
    g.addEventListener('pointerdown', e => { d = { y: e.clientY, h: fitBody() }; g.setPointerCapture(e.pointerId); g.classList.add('drag'); fxEl().classList.add('noanim'); });
    g.addEventListener('pointermove', e => { if (!d) return; F.body = Math.max(112, Math.min(320, Math.round(d.h + (d.y - e.clientY)))); render(); E.renderAll(); });
    g.addEventListener('pointerup', () => { if (d) persist(); d = null; g.classList.remove('drag'); fxEl().classList.remove('noanim'); });
    g.addEventListener('keydown', e => { if (e.key === 'ArrowUp' || e.key === 'ArrowDown') { e.preventDefault(); e.stopPropagation(); F.body = Math.max(112, Math.min(320, fitBody() + (e.key === 'ArrowUp' ? 16 : -16))); persist(); render(); E.renderAll(); } });
  })();
  document.addEventListener('pointerdown', e => { if ($('#fxPop').classList.contains('on') && !e.target.closest('#fxPop,#fxPreset')) closePresets(); }, true);

  /* ---------- meter ---------- */
  function drawMeter() {
    const m = F.meter, put = (id, v) => { const e = document.getElementById(id); if (e) e.style.width = Math.min(100, v * 100) + '%'; }, at = (id, v) => { const e = document.getElementById(id); if (e) e.style.left = `calc(${Math.min(100, v * 100)}% - 1px)`; };
    const pos = db => db <= -60 ? 0 : (db + 60) / 63; // v1 fixed meter scale −60…+3 dB
    const lDb = 20 * Math.log10(Math.max(1e-6, m.l)), rDb = 20 * Math.log10(Math.max(1e-6, m.r)), pk = 20 * Math.log10(Math.max(1e-6, m.pk));
    put('mL', pos(lDb)); put('mR', pos(rDb)); at('mLp', pos(pk)); at('mRp', pos(pk)); put('bL', pos(lDb)); put('bR', pos(rDb)); at('bLp', pos(pk)); at('bRp', pos(pk));
    const pkT = m.pk < 1e-5 ? '−∞' : fx1(pk), grDb = -m.gr, clip = pk > 0 && grDb <= 0.05;
    const e1 = $('#mPk'); if (e1) { e1.textContent = pkT; e1.className = pk > 0 ? 'w' : ''; }
    const e2 = $('#mGr'); if (e2) { e2.textContent = clip ? 'CLIP' : grDb > 0.05 ? 'LIM' : ''; e2.className = clip ? 'w' : ''; e2.title = grDb > 0.05 ? `Limiter pulling peaks down ${grDb.toFixed(1)} dB` : ''; }
    const b1 = $('#bPk'); if (b1) b1.textContent = `${pkT} dB`; const b2 = $('#bGr'); if (b2) b2.textContent = `${grDb > 0.05 ? '−' + grDb.toFixed(1) : '0.0'} dB`;
    const ca = $('#clipAmt'); if (ca && F.clipDb != null) ca.textContent = `${fx1(F.clipDb)} dB`;
  }
  function onPos(m) {
    F.pos = m;
    // R20: missed audio deadlines (late quanta + ring underruns + device glitches where reported) -> head chip, nothing changes
    const dr = F.drop;
    if (dr && F.run) {
      const now = performance.now();
      let miss = Math.max(0, (m.late || 0) - dr.late) + Math.max(0, (m.underruns || 0) - dr.und);
      dr.late = m.late || 0; dr.und = m.underruns || 0;
      const st = F.eng && F.eng.playbackStats();
      if (st && dr.gl != null) { miss += Math.max(0, st.underrunEvents - dr.gl); dr.gl = st.underrunEvents; }
      for (let i = 0; i < Math.min(miss, 64); i++) dr.ts.push(now);
      while (dr.ts.length && now - dr.ts[0] > DROP_WIN_MS) dr.ts.shift();
      if (!dr.on && dr.ts.length >= DROP_N) {
        dr.on = true; dr.n = dr.ts.length; dr.why = dropWhy(segChain(m.seg));
        log('warn', 'fx', `preview dropouts: ${dr.n} missed audio deadlines in 10 s (${dr.why}; late quanta ${dr.late}, underruns ${dr.und}) — the export renders offline, unaffected (R20)`);
        renderHead();
      }
    }
    const mt = F.meter, now = performance.now(), l = m.peak[0] || 0, r = m.peak.length > 1 ? m.peak[1] : l, p = Math.max(l, r);
    mt.l = Math.max(l, mt.l * 0.6); mt.r = Math.max(r, mt.r * 0.6); mt.gr = m.gr;
    if (p >= mt.pk || now - mt.hold > 1200) { mt.pk = Math.max(p, now - mt.hold > 1200 ? p : mt.pk); mt.hold = now; }
    // Clipping (A3.3): over 0 dBFS while the limiter is off on what's playing. Never auto-fixed.
    if (p > 1 && F.hear === 'fx') {
      const seg = segChain(m.seg);
      if (seg && !seg.out.lim) {
        const db = 20 * Math.log10(p); const had = F.clipDb; F.clipDb = Math.max(F.clipDb ?? 0, db);
        if (!F.clipLogged) { F.clipLogged = true; log('warn', 'fx', `clipping detected while the limiter is off: +${db.toFixed(1)} dBFS on ${m.seg === 'file' ? 'the whole file' : `slice ${sorted().findIndex(x => x.id === m.seg) + 1}`}`); }
        if (had == null) renderHead();
      }
    }
  }
  function segChain(id) { if (id === 'file') return active(S.fileFx) ? S.fileFx.c : null; const r = S.regions.find(x => x.id === id); return r && active(r.fx) ? r.fx.c : null; }

  /* ---------- engine + transport ---------- */
  async function engine() {
    const f = S.file; if (!f) return null;
    const key = `${f.rate}/${f.ch}`;
    if (F.eng && F.engKey === key && F.eng.ctx.state !== 'closed') return F.eng;
    if (F.engP && F.engKey === key) return F.engP;
    if (F.eng) { const old = F.eng; F.eng = null; old.close(); }
    F.engKey = key;
    const showPrep = !F.state; if (showPrep) { F.state = 'prep'; render(true); }
    const t0 = performance.now();
    F.engP = FxEngine.create({ rate: f.rate, channels: f.ch }).then(eng => {
      F.eng = eng; F.engP = null; if (F.state === 'prep') F.state = null; render(true);
      log('info', 'fx', `preview engine ready in ${Math.round(performance.now() - t0)} ms: ${eng.ctx.sampleRate} Hz ${f.ch} ch, output latency ${(eng.outputLatency * 1000).toFixed(1)} ms`);
      return eng;
    }, e => {
      F.engP = null; F.engKey = ''; F.state = 'engine'; F.engErr = { create: true, code: 'engine_failed', message: e.message, stage: 'create' };
      log('error', 'fx', `preview engine lost: couldn't start (${e.message})`); render(true); return null;
    });
    return F.engP;
  }
  /** Segments for a play from `from` to `end` (null = file end): slices with their chains, gaps dry (A3.3). */
  function program(from, end) {
    const f = S.file, fr = t => Math.max(0, Math.min(f.frames, Math.round(t * f.rate)));
    const a = fr(from), z = fr(end ?? f.dur), segs = [];
    if (!S.regions.length) segs.push({ id: 'file', a: 0, b: f.frames, chain: chainFor(null) });
    else {
      let at = 0, g = 0;
      for (const r of sorted()) {
        const ra = fr(r.s), rb = fr(r.e);
        if (ra > at) segs.push({ id: `gap${g++}`, a: at, b: ra, chain: null });
        if (rb > ra) segs.push({ id: r.id, a: ra, b: rb, chain: chainFor(r) });
        at = Math.max(at, rb);
      }
      if (at < f.frames) segs.push({ id: `gap${g++}`, a: at, b: f.frames, chain: null });
    }
    const out = segs.filter(s => s.b > a && s.a < z).map(s => ({ ...s, b: Math.min(s.b, z) }));
    return { segs: out, first: out.length ? a - out[0].a : 0 };
  }
  /** Start playback through the engine. Returns false when the engine isn't available (editor falls back to <audio>). */
  async function play(from, end, slice) {
    const eng = await engine(); if (!eng || F.state === 'engine') return false;
    const { segs, first } = program(from, end); if (!segs.length) return false;
    const loop = !!slice && F.loop && F.open;
    F.clipDb = null; F.clipLogged = false; F.pos = null;
    const fade = E.set('editor.edgeFades') ? Math.round(0.005 * S.file.rate) : 0;
    // R19: segments whose chain needs the pitch track get it now if it's ready; otherwise it's handed over on arrival
    const sent = new Set(); let waiting = 0;
    for (const s of segs) if (s.chain && CH.needsTrack(s.chain)) { const e = trackFor(s.id); if (e && e.st === 'ready') { s.track = e.track; sent.add(s.id); } else if (e && e.st === 'loading') waiting++; }
    const st0 = eng.playbackStats();
    F.drop = { ts: [], late: 0, und: 0, gl: st0 ? st0.underrunEvents : null, on: false, n: 0, why: '' };
    const run = F.run = { from, end, slice, loop, segs, sent, t0: eng.ctx.currentTime };
    if (waiting) log('info', 'fx', `play starts before the pitch track is ready (${waiting} part${waiting > 1 ? 's' : ''}): Robot pitch / Follow voice pass through until it arrives — this play isn't export-exact (R19)`);
    const r = eng.play({
      url: S.fileUrl, fmt: { bits: S.file.bits, float: S.file.float, channels: S.file.ch, blockAlign: S.file.blockAlign, dataOffset: S.file.dataOffset },
      segs, first, loop, fadeFrames: fade, hear: F.hear, onPos,
      onEvent: m => {
        if (m.type === 'reseek' && F.run === run && S.play) { log('debug', 'fx', `re-seek (${m.why})`); E.play(position() ?? from, end, slice); }
        else if (m.type === 'trackOn' && F.run === run) log('info', 'fx', `pitch track engaged on the ${m.id === 'file' ? 'whole file' : `slice ${sorted().findIndex(x => x.id === m.id) + 1}`} at output frame ${m.at}${m.late ? ' — mid-play, so this play isn\'t export-exact (R19)' : ''}`);
      },
    });
    r.done.then(() => { if (F.run === run) { F.run = null; E.onPlayDone(); } }, e => {
      if (e.code === 'stopped' || F.run !== run) return;
      F.run = null; F.engErr = e; F.state = 'engine';
      log('error', 'fx', e.code === 'engine_lost' ? `preview engine lost (device): ${e.message}` : `preview stopped: effect ${e.stage} at frame ${e.frame}: ${e.message}`);
      render(true); E.onPlayFailed(e);
    });
    log('debug', 'play', `fx play ${from.toFixed(3)}–${(end ?? S.file.dur).toFixed(3)} s, ${segs.length} segment(s), ${segs.filter(s => s.chain).length} with effects, loop ${loop}, hear ${F.hear}`);
    return true;
  }
  function stop() { F.run = null; if (F.eng) F.eng.stop(); const fade = () => { const m = F.meter; m.l *= .7; m.r *= .7; m.pk *= .85; m.gr = 0; drawMeter(); if (m.l > 1e-4 && !S.play) requestAnimationFrame(fade); }; requestAnimationFrame(fade); }
  /** Playhead in source seconds: last worklet position + time since, minus the output latency, × Tape speed. */
  function position() {
    const m = F.pos, eng = F.eng; if (!m || !eng || !F.run) return null;
    const c = segChain(m.seg), sp = m.wet && c && c.pitch.on ? c.pitch.speed : 1;
    const seg = F.run.segs.find(s => s.id === m.seg), rate = S.file.rate;
    let t = m.srcFrame / rate + (eng.ctx.currentTime - m.ctxT - eng.outputLatency) * sp;
    if (seg) t = Math.max(seg.a / rate, Math.min(seg.b / rate, t));
    return t;
  }
  let pushT = 0;
  function pushChains() {
    clearTimeout(pushT);
    pushT = setTimeout(() => { if (!F.eng || !F.eng.playing || !F.run) return; const by = {}; for (const s of F.run.segs) if (!String(s.id).startsWith('gap')) by[s.id] = chainOfSeg(s.id); F.eng.setChains(by); deliverTracks(); }, 16);
  }
  /** Per animation frame while playing (editor's tick). */
  function frame() {
    drawMeter(); if (!F.open) return;
    if (F.mod === 'eq') drawEq();
    if (F.mod === 'robot' && F.rStage === 'vocoder') drawScope();
    lfoTick();
  }

  /* ---------- keys: effects-bar keys first, then the A1 map (A3.11) ---------- */
  function keys(e) {
    const k = e.key, ctrl = e.ctrlKey || e.metaKey, inFx = !!e.target.closest?.('#fx,#fxPop,#lfoPop');
    if ($('#fxPop').classList.contains('on')) { if (k === 'Escape') { closePresets(true); return true; } if (e.target.closest('#fxPop')) return true; }
    if ($('#lfoPop').classList.contains('on')) { if (k === 'Escape') { closeLfoPop(true); return true; } if (e.target.closest('#lfoPop')) return true; }
    if (e.target.matches('input')) return false;
    if (!S.file || ctrl || e.altKey) return false;
    if (k === ' ' && inFx) { e.preventDefault(); if (S.play) E.stop(); else { const r = tgtRegion(); if (r) E.playSlice(r); else E.play(S.ph >= S.file.dur - 0.01 ? 0 : null); } return true; }
    if (k === ' ' || k === '?') return false;
    const ctl = !!e.target.closest?.('#fx .vb, #fx .band');
    if (!ctl && (k === 'f' || k === 'F')) { toggleOpen(); return true; }
    if (!ctl && (k === 'b' || k === 'B')) { setHear(F.hear === 'fx' ? 'orig' : 'fx'); toast(F.hear === 'fx' ? 'Hearing the effects' : 'Hearing the original'); return true; }
    if (!ctl && (k === 'l' || k === 'L')) { setLoop(!F.loop, true); return true; }
    if (!ctl && (k === 'p' || k === 'P')) { if (target() != null && !exporting()) { if (!F.open) toggleOpen(true); openPresets(); } return true; }
    if (!ctl && /^[0-9]$/.test(k)) { const m = k === '0' ? MOD.mod : CHAIN[+k - 1]; if (m && target() != null && !exporting()) { F.mod = m.k; F.first = false; if (!F.open) F.open = true; persist(); render(true); fxEl().querySelector(`[data-fid="mod-${m.k}"]`)?.focus(); } return true; } // 1–9 effects in signal order, 0 Modulators (A4.12)
    if (inFx) { if (k === 'Escape') fxEl().querySelector('.mod[tabindex="0"]')?.focus(); return true; }
    return false;
  }

  /* ---------- A1 surfaces that change (A3.10) ---------- */
  const fxMark = r => (active(r.fx) ? `<span class="fxp" title="Effects: ${esc([...onList(r.fx.c), ...lfoList(r.fx.c)].join(', ') || 'Volume')}">fx</span>` : '');
  /** Idempotent: the editor calls it after it redraws regions or the list. */
  function decorate() {
    $$('#regions .rg[data-id]').forEach(el => { const r = S.regions.find(x => x.id === Number(el.dataset.id)), tag = el.querySelector('.tag'); if (!tag || tag.querySelector('small')) return; if (r && active(r.fx)) { tag.insertAdjacentHTML('beforeend', '<small>fx</small>'); el.setAttribute('aria-label', el.getAttribute('aria-label') + ', has effects'); } });
    $$('#list .sl[data-id]').forEach(el => { const r = S.regions.find(x => x.id === Number(el.dataset.id)), tm = el.querySelector('.tm'); if (r && tm && !tm.querySelector('.fxp')) tm.insertAdjacentHTML('beforeend', fxMark(r)); });
  }
  /** "→ 5.365 s at 0.85×" for the status bar's selected-slice length, or ''. */
  function statusTail(r) { const fo = r ? r.fx : S.fileFx; if (!active(fo)) return ''; const ol = outLen(r, fo.c); return ol ? ` → ${fmtLen(ol)} at ${fo.c.pitch.speed.toFixed(2)}×` : ''; }
  function onFileOpened() { F.trk = new Map(); F.crv = null; F.drop = null; F.first = true; F.clipDb = null; F.hear = 'fx'; if (F.state !== 'engine') F.state = null; engine(); render(true); }
  function onRenderProgress(pct) { F.renderPct = pct; if (exporting()) renderBody(false); }
  /** D35: after a render failure, select the failed slice and open the effect that stopped. */
  function showFailure(id, stage) {
    if (id !== 'file' && id != null) E.select(id);
    const st = String(stage || '').replace(/^robot\./, ''); // R22: a robot stage opens Robot on that stage's tab
    if (isStage(st)) { F.mod = 'robot'; F.rStage = st; persist(); } else if (MOD[stage]) { F.mod = stage; persist(); }
    if (!F.open) F.open = true; render(true);
  }

  E.addKeyGroup('Effects', [['Show / collapse effects', ['F']], ['Hear original / effects', ['B']], ['Loop slice while tuning', ['L']], ['Presets', ['P']], ['Jump to effect 1–9 · LFOs 0', ['1…9', '0']], ['Effect on / off · Robot bypass (in the chain)', ['Enter']], ['Robot stage: pick / on-off', ['←/→', 'Enter']], ['Step a control (fine / coarse)', ['←/→', 'Ctrl/Shift']], ['Type a value', ['0–9', 'Enter']], ['Reset a control', ['Backspace']]]);
  F.presetsReady = refreshPresets();

  return {
    render, keys, play, stop, position, frame, decorate, statusTail, onFileOpened, onRenderProgress, showFailure, closePresets,
    active, chainFor, pushChains, newFx, summaryOf: fo => CH.summary(fo.c), isPlaying: () => !!(F.eng && F.eng.playing),
    get state() { return F; },
  };
}
