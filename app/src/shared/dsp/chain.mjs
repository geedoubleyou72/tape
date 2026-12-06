/**
 * Chain JSON v2 (docs/M12-ARCH.md "Chain JSON v2"; v1 = docs/M8-ARCH.md): one per slice, identical to a preset's
 * `chain`. Host-agnostic (renderer, AudioWorklet, Node worker). Every chain that reaches the DSP core, a preset file
 * or IPC goes through validate() first. v1 chains migrate here (R2): drums.bpm -> tempo, the drums block is dropped,
 * and the fix "drums removed" is reported only when the v1 drums were on (otherwise nothing audible is lost).
 */

export const VERSION = 2;
/** Effect groups in signal order (D38 / R1). `robot` holds the six robot stages; `out` is always last. */
export const ORDER = ['pitch', 'robot', 'eq', 'tone808', 'chorus', 'flanger', 'echo', 'delay', 'out'];
/** Robot stages in signal order inside the rack (D38 / R1). */
export const ROBOT = ['tune', 'formant', 'vocoder', 'ring', 'reson', 'crush'];
export const EQ_HZ = [31, 62, 125, 250, 500, 1000, 2000, 4000, 8000, 16000];
export const NOTES = ['1/4', '1/8', '1/8d', '1/16', '1/4t'];
export const SCALES = ['major', 'minor', 'pentatonic', 'chromatic'];
export const SHAPES = ['sine', 'triangle', 'square', 'saw', 'random'];
/** LFO sync lengths -> beats (R13). */
export const LFO_NOTES = { '4bar': 16, '2bar': 8, '1bar': 4, '1/2': 2, '1/4': 1, '1/8': 0.5, '1/16': 0.25 };
export const LFO_SEEDS = [0x5EED0001, 0x5EED0002];
export const DRUMS_REMOVED = 'drums removed';

// [min, max, default] per numeric field (DESIGN §A3.2, §A4.2, §A4.3).
const R = {
  pitch: { st: [-12, 12, 0], speed: [0.5, 2, 1] },
  tone808: { sub: [0, 100, 50], tune: [30, 80, 45], boom: [50, 2000, 400], drive: [0, 100, 20], punch: [0, 100, 30] },
  chorus: { rate: [0.1, 5, 0.8], depth: [0, 100, 40], mix: [0, 100, 35], voices: [2, 4, 3] },
  flanger: { rate: [0.05, 5, 0.25], depth: [0, 100, 60], fb: [-95, 95, 50], mix: [0, 100, 50] },
  echo: { time: [50, 1500, 380], repeats: [1, 12, 4], tone: [1000, 12000, 4500], mix: [0, 100, 30] },
  delay: { ms: [1, 2000, 250], fb: [0, 95, 35], mix: [0, 100, 25] },
  out: { vol: [-24, 12, 0], ceil: [-6, 0, -1] },
  tempo: [60, 200, 120],
  tune: { note: [36, 72, 45], strength: [0, 100, 100], glide: [0, 500, 20], key: [0, 11, 9], speed: [0, 200, 0] },
  formant: { shift: [-12, 12, 0] },
  vocoder: { note: [24, 72, 38], bands: [8, 32, 16], att: [1, 100, 5], rel: [10, 500, 60], sib: [0, 100, 40], mix: [0, 100, 100] },
  ring: { freq: [20, 2000, 30], mix: [0, 100, 100] },
  reson: { note: [36, 84, 57], hz: [40, 4000, 220], fb: [0, 98, 85], damp: [0, 100, 30], mix: [0, 100, 50] },
  crush: { bits: [1, 16, 8], rate: [500, 48000, 8000], mix: [0, 100, 100] },
  lfo: { hz: [0.05, 20, 1], depth: [0, 100, 50] },
};
const INTS = new Set(['chorus.voices', 'echo.repeats', 'tune.note', 'tune.key', 'vocoder.note', 'reson.note', 'crush.bits']);
const ENUMS = { tune: { mode: ['mono', 'hard'], scale: SCALES }, vocoder: { carrier: ['saw', 'buzz', 'chord'] }, ring: { shape: ['sine', 'square'] }, reson: { by: ['note', 'hz'] } };
const BOOLS = { vocoder: { follow: false } };

/**
 * LFO targets (M12-ARCH "LFO targets"): id -> { g: chain group (robot stages by name), k: field, scale, half, lo, hi }.
 * scale lin: value = centre + A·w (A = depth/100 × half, in the field's units) · note: same in semitones ·
 * log: value = centre × 2^(A·w), half in octaves = half the range's octaves. `reson.tune` is reson.note or reson.hz by `reson.by`.
 */
const oct = (lo, hi) => Math.log2(hi / lo) / 2;
export const TARGETS = {
  'pitch.st': { g: 'pitch', k: 'st', scale: 'lin', half: 12, lo: -12, hi: 12 },
  'formant.shift': { g: 'formant', k: 'shift', scale: 'lin', half: 12, lo: -12, hi: 12 },
  'vocoder.note': { g: 'vocoder', k: 'note', scale: 'note', half: 24, lo: 24, hi: 72 },
  'ring.freq': { g: 'ring', k: 'freq', scale: 'log', half: oct(20, 2000), lo: 20, hi: 2000 },
  'ring.mix': { g: 'ring', k: 'mix', scale: 'lin', half: 50, lo: 0, hi: 100 },
  'reson.tune': { g: 'reson', k: 'tune', scale: 'by' },
  'reson.note': { g: 'reson', k: 'note', scale: 'note', half: 24, lo: 36, hi: 84 },
  'reson.hz': { g: 'reson', k: 'hz', scale: 'log', half: oct(40, 4000), lo: 40, hi: 4000 },
  'crush.rate': { g: 'crush', k: 'rate', scale: 'log', half: oct(500, 48000), lo: 500, hi: 48000 },
  ...Object.fromEntries(EQ_HZ.map((_, i) => [`eq.${i}`, { g: 'eq', k: i, scale: 'lin', half: 12, lo: -12, hi: 12 }])),
  'chorus.rate': { g: 'chorus', k: 'rate', scale: 'log', half: oct(0.1, 5), lo: 0.1, hi: 5 },
  'chorus.depth': { g: 'chorus', k: 'depth', scale: 'lin', half: 50, lo: 0, hi: 100 },
  'flanger.rate': { g: 'flanger', k: 'rate', scale: 'log', half: oct(0.05, 5), lo: 0.05, hi: 5 },
  'flanger.depth': { g: 'flanger', k: 'depth', scale: 'lin', half: 50, lo: 0, hi: 100 },
  'echo.mix': { g: 'echo', k: 'mix', scale: 'lin', half: 50, lo: 0, hi: 100 },
  'delay.mix': { g: 'delay', k: 'mix', scale: 'lin', half: 50, lo: 0, hi: 100 },
  'out.vol': { g: 'out', k: 'vol', scale: 'lin', half: 18, lo: -24, hi: 12 },
};
/** Ids the UI offers (reson.note / reson.hz are internal: reson.tune resolves to one of them). */
export const TARGET_IDS = Object.keys(TARGETS).filter(id => id !== 'reson.note' && id !== 'reson.hz');

/** The concrete target spec an id resolves to for this chain (reson.tune follows reson.by). */
export function resolveTarget(c, id) {
  if (id === 'reson.tune') return { id: c.robot.reson.by === 'hz' ? 'reson.hz' : 'reson.note', ...TARGETS[c.robot.reson.by === 'hz' ? 'reson.hz' : 'reson.note'] };
  return TARGETS[id] ? { id, ...TARGETS[id] } : null;
}

const nums = group => Object.fromEntries(Object.entries(R[group]).map(([k, r]) => [k, r[2]]));
const enums = group => Object.fromEntries(Object.entries(ENUMS[group] || {}).map(([k, list]) => [k, list[0]]));
const ROBOT_DEFAULTS = {
  tune: { mode: 'mono', scale: 'minor' },
  vocoder: { carrier: 'saw', follow: false },
  ring: { shape: 'sine' },
  reson: { by: 'note' },
};
const lfoDefault = (i, settings) => ({ on: false, target: null, shape: 'sine', sync: settings.lfoSync === true, hz: 1, note: '1/4', depth: 50, seed: LFO_SEEDS[i] });

/**
 * A fresh neutral chain. settings: Settings › Editor › Effects ({ limiter, ceiling, bpm, delaySync, lfoSync }), all optional.
 */
export function defaults(settings = {}) {
  const robot = { on: true };
  for (const s of ROBOT) robot[s] = { on: false, ...enums(s), ...(ROBOT_DEFAULTS[s] || {}), ...nums(s) };
  return {
    v: VERSION,
    tempo: num(settings.bpm, R.tempo, null).v,
    pitch: { on: false, ...nums('pitch') },
    robot,
    eq: { on: false, g: EQ_HZ.map(() => 0) },
    tone808: { on: false, ...nums('tone808') },
    chorus: { on: false, ...nums('chorus') },
    flanger: { on: false, ...nums('flanger') },
    echo: { on: false, ...nums('echo') },
    delay: { on: false, sync: settings.delaySync !== false, note: '1/8d', ...nums('delay'), pp: true },
    out: { vol: 0, lim: settings.limiter !== false, ceil: num(settings.ceiling, R.out.ceil, null).v },
    lfo: [lfoDefault(0, settings), lfoDefault(1, settings)],
  };
}

function num(x, [lo, hi, d], fixes, where, int) {
  if (typeof x !== 'number' || !Number.isFinite(x)) { if (fixes && x !== undefined) fixes.push(`${where}: not a number -> ${d}`); return { v: d }; }
  let v = int ? Math.round(x) : x;
  if (v < lo) v = lo; else if (v > hi) v = hi;
  if (fixes && v !== x) fixes.push(`${where}: ${x} -> ${v}`);
  return { v };
}
const bool = (x, d, fixes, where) => {
  if (typeof x === 'boolean') return x;
  if (fixes && x !== undefined) fixes.push(`${where}: not true/false -> ${d}`);
  return d;
};
const pick = (x, list, d, fixes, where) => {
  if (list.includes(x)) return x;
  if (fixes && x !== undefined) fixes.push(`${where}: ${JSON.stringify(x)} -> ${d}`);
  return d;
};
const obj = x => (x && typeof x === 'object' && !Array.isArray(x) ? x : {});

/**
 * Clamped, complete v2 copy of x (v1 migrates, R2). Unknown keys dropped, missing keys filled from defaults.
 * Returns { ok, chain, fixes[] } — ok=false only for a newer version (human message in `error`).
 * fixes includes DRUMS_REMOVED when a v1 chain's drums were on.
 */
export function validate(x, settings = {}) {
  const d = defaults(settings), fixes = [];
  if (!x || typeof x !== 'object') return { ok: true, chain: d, fixes: ['not a chain -> defaults'] };
  if (typeof x.v === 'number' && x.v > VERSION) {
    return { ok: false, chain: d, fixes, error: `This preset was made by a newer TAPE (format ${x.v}). Update TAPE to use it.` };
  }
  const c = { v: VERSION };
  // tempo: v2 top-level, else the v1 drums tempo (migration), else Settings
  const dr = obj(x.drums);
  c.tempo = num(x.tempo !== undefined ? x.tempo : dr.bpm, [R.tempo[0], R.tempo[1], d.tempo], fixes, x.tempo !== undefined ? 'tempo' : 'drums.bpm').v;
  if (x.drums !== undefined && dr.on === true) fixes.push(DRUMS_REMOVED);
  for (const g of ['pitch', 'tone808', 'chorus', 'flanger', 'echo']) {
    const s = obj(x[g]);
    c[g] = { on: bool(s.on, false, fixes, `${g}.on`) };
    for (const k of Object.keys(R[g])) c[g][k] = num(s[k], R[g][k], fixes, `${g}.${k}`, INTS.has(`${g}.${k}`)).v;
  }
  {
    const s = obj(x.robot);
    c.robot = { on: bool(s.on, true, fixes, 'robot.on') };
    for (const st of ROBOT) {
      const p = obj(s[st]), o = { on: bool(p.on, false, fixes, `robot.${st}.on`) };
      for (const [k, list] of Object.entries(ENUMS[st] || {})) o[k] = pick(p[k], list, d.robot[st][k], fixes, `robot.${st}.${k}`);
      for (const [k, def] of Object.entries(BOOLS[st] || {})) o[k] = bool(p[k], def, fixes, `robot.${st}.${k}`);
      for (const k of Object.keys(R[st])) o[k] = num(p[k], R[st][k], fixes, `robot.${st}.${k}`, INTS.has(`${st}.${k}`)).v;
      c.robot[st] = o;
    }
    const fm = c.robot.formant; fm.shift = Math.round(fm.shift * 10) / 10;
    const vb = c.robot.vocoder; { const b = Math.round((vb.bands - 8) / 4) * 4 + 8; if (b !== vb.bands) fixes.push(`robot.vocoder.bands: ${vb.bands} -> ${b}`); vb.bands = b; }
  }
  {
    const s = obj(x.eq);
    const g = Array.isArray(s.g) ? s.g : [];
    if (s.g !== undefined && g.length !== EQ_HZ.length) fixes.push(`eq.g: ${g.length} bands -> ${EQ_HZ.length}`);
    c.eq = { on: bool(s.on, false, fixes, 'eq.on'), g: EQ_HZ.map((_, i) => Math.round(num(g[i], [-12, 12, 0], fixes, `eq.g[${i}]`).v * 2) / 2) };
  }
  {
    const s = obj(x.delay);
    c.delay = { on: bool(s.on, false, fixes, 'delay.on'), sync: bool(s.sync, d.delay.sync, fixes, 'delay.sync') };
    c.delay.note = NOTES.includes(s.note) ? s.note : (s.note !== undefined && fixes.push(`delay.note: ${s.note} -> 1/8d`), '1/8d');
    for (const k of Object.keys(R.delay)) c.delay[k] = num(s[k], R.delay[k], fixes, `delay.${k}`).v;
    c.delay.pp = bool(s.pp, true, fixes, 'delay.pp');
  }
  {
    const s = obj(x.out);
    c.out = {
      vol: Math.round(num(s.vol, R.out.vol, fixes, 'out.vol').v * 2) / 2,
      lim: bool(s.lim, d.out.lim, fixes, 'out.lim'),
      ceil: Math.round(num(s.ceil, R.out.ceil, fixes, 'out.ceil').v * 10) / 10,
    };
  }
  {
    const L = Array.isArray(x.lfo) ? x.lfo : [];
    if (x.lfo !== undefined && L.length !== 2) fixes.push(`lfo: ${L.length} entries -> 2`);
    c.lfo = [0, 1].map(i => {
      const s = obj(L[i]), w = `lfo[${i}]`, df = d.lfo[i];
      let target = s.target === null || s.target === undefined ? null : s.target;
      if (target !== null && !TARGET_IDS.includes(target)) { fixes.push(`${w}.target: ${JSON.stringify(target)} -> none`); target = null; }
      const seed = Number.isInteger(s.seed) && s.seed >= 0 && s.seed <= 0xFFFFFFFF ? s.seed : (s.seed !== undefined && fixes.push(`${w}.seed: bad -> default`), df.seed);
      return {
        on: bool(s.on, false, fixes, `${w}.on`), target,
        shape: pick(s.shape, SHAPES, 'sine', fixes, `${w}.shape`),
        sync: bool(s.sync, df.sync, fixes, `${w}.sync`),
        hz: num(s.hz, R.lfo.hz, fixes, `${w}.hz`).v,
        note: pick(s.note, Object.keys(LFO_NOTES), '1/4', fixes, `${w}.note`),
        depth: num(s.depth, R.lfo.depth, fixes, `${w}.depth`).v,
        seed,
      };
    });
  }
  const ordered = {}; for (const k of Object.keys(d)) ordered[k] = c[k]; // same key order as defaults(): stable JSON + hash
  return { ok: true, chain: ordered, fixes };
}

/** True when a robot stage is heard: Robot not bypassed and the stage on (R3). */
export const robotOn = (c, st) => c.robot.on && c.robot[st].on;
/** True when the chain needs the slice's pitch track (Robot pitch heard, or Vocoder on Follow voice) — R5. */
export const needsTrack = c => (robotOn(c, 'tune') && c.robot.tune.strength > 0) || (robotOn(c, 'vocoder') && c.robot.vocoder.follow);

/** An LFO that moves something: on, has a target, depth > 0. */
export const lfoActive = l => l.on && l.target !== null && l.depth > 0;

/** True when the group/robot stage that owns target id is on (an LFO on an off effect does nothing, A4.3). */
export function targetLive(c, id) {
  const t = TARGETS[id]; if (!t) return false;
  if (t.g === 'out') return true;
  if (ROBOT.includes(t.g)) return robotOn(c, t.g);
  return c[t.g].on;
}

/** Active LFOs on target ids of group/stage g (R18). */
export const modulated = (c, g) => c.lfo.some(l => lfoActive(l) && TARGETS[l.target].g === g);

/** True when nothing is heard: no effect or robot stage on, Volume 0 dB, no LFO on Volume (D26 / E5 / R18). */
export function isNeutral(c) {
  if (['pitch', 'eq', 'tone808', 'chorus', 'flanger', 'echo', 'delay'].some(g => c[g].on)) return false;
  if (ROBOT.some(st => robotOn(c, st))) return false;
  if (c.lfo.some(l => lfoActive(l) && l.target === 'out.vol')) return false;
  return c.out.vol === 0;
}

/** Output length in seconds for a slice `len` seconds long (Tape speed changes it; nothing else does). */
export function outSeconds(c, len) {
  return c.pitch.on ? len / c.pitch.speed : len;
}

const NOTE_NAMES = ['C', 'C♯', 'D', 'D♯', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'A♯', 'B'];
/** MIDI note number -> name ("A2"). */
export const noteName = n => `${NOTE_NAMES[((n % 12) + 12) % 12]}${Math.floor(n / 12) - 1}`;
const LFO_NOTE_LABEL = { '4bar': '4 bars', '2bar': '2 bars', '1bar': '1 bar', '1/2': '1/2', '1/4': '1/4', '1/8': '1/8', '1/16': '1/16' };

/** The A3.13 / A4.14 log line for one chain. */
export function summary(c) {
  if (isNeutral(c)) return 'neutral (straight copy)';
  const p = [], r = c.robot;
  if (c.pitch.on) p.push(`pitch ${fmtSigned(c.pitch.st)} st${c.pitch.speed !== 1 ? ` speed ${c.pitch.speed.toFixed(2)}x` : ''}`);
  if (!r.on && ROBOT.some(s => r[s].on)) p.push('robot bypassed');
  if (robotOn(c, 'tune')) p.push(r.tune.mode === 'mono' ? `tune mono ${noteName(r.tune.note)} ${r.tune.strength}%` : `tune hard ${NOTE_NAMES[r.tune.key]} ${r.tune.scale} ${r.tune.speed} ms`);
  if (robotOn(c, 'formant')) p.push(`formant ${fmtSigned(r.formant.shift, 1)} st`);
  if (robotOn(c, 'vocoder')) p.push(`vocoder ${r.vocoder.bands} ${r.vocoder.carrier} ${r.vocoder.follow ? 'follow' : noteName(r.vocoder.note)} mix ${r.vocoder.mix}%`);
  if (robotOn(c, 'ring')) p.push(`ring ${r.ring.freq} Hz ${r.ring.shape}`);
  if (robotOn(c, 'reson')) p.push(`reson ${r.reson.by === 'note' ? noteName(r.reson.note) : `${r.reson.hz} Hz`} fb ${r.reson.fb}%`);
  if (robotOn(c, 'crush')) p.push(`crush ${r.crush.bits} bit ${r.crush.rate} Hz`);
  if (c.eq.on) p.push(`eq [${c.eq.g.join(',')}]`);
  if (c.tone808.on) p.push(`808 tone ${c.tone808.tune} Hz boom ${c.tone808.boom} ms`);
  if (c.chorus.on) p.push(`chorus ${c.chorus.rate} Hz x${c.chorus.voices}`);
  if (c.flanger.on) p.push(`flanger ${c.flanger.rate} Hz fb ${c.flanger.fb}%`);
  if (c.echo.on) p.push(`echo ${c.echo.time} ms x${c.echo.repeats}`);
  if (c.delay.on) p.push(`delay ${c.delay.sync ? c.delay.note : `${c.delay.ms} ms`} fb ${c.delay.fb}%${c.delay.pp ? ' pp' : ''}`);
  c.lfo.forEach((l, i) => { if (lfoActive(l)) p.push(`lfo${i + 1} ${l.target} ${l.shape} ${l.sync ? LFO_NOTE_LABEL[l.note] : `${l.hz.toFixed(1)} Hz`} ${l.depth}%`); });
  p.push(`out ${fmtSigned(c.out.vol, 1)} dB${c.out.lim ? ` lim ${c.out.ceil.toFixed(1)}` : ' no lim'}`);
  return p.join(' · ');
}
const fmtSigned = (v, dp = 0) => `${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(v).toFixed(dp)}`;

/** Stable 32-bit hash of the chain's JSON (PRNG seed, E9). Same chain -> same seed in every host. */
export function hash(c) {
  const s = JSON.stringify(c);
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  return h >>> 0;
}
