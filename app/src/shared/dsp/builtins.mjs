/**
 * The 4 read-only built-in presets (DESIGN D29, docs/M8-ARCH.md "presets.json"). They live in code, never in
 * presets.json, so they can't break or be deleted. Each is a full chain built on top of defaults(settings), so a
 * built-in follows Settings › Effects for everything it doesn't set (limiter, ceiling, tempo, delay sync).
 * Host-agnostic: imported by the effects bar (renderer) and by main/presets.js (name collisions).
 */
import { defaults, validate } from './chain.mjs';

const DEFS = [
  { name: 'Telephone', set: c => { c.eq.on = true; c.eq.g = [-12, -12, -9, -3, 4, 6, 4, -3, -12, -12]; } },
  { name: 'Slowed + boom', set: c => { c.pitch.on = true; c.pitch.speed = 0.85; c.tone808.on = true; c.tone808.sub = 70; c.tone808.boom = 800; } },
  { name: 'Wide chorus', set: c => { c.chorus.on = true; c.chorus.rate = 0.6; c.chorus.depth = 70; c.chorus.mix = 50; c.chorus.voices = 4; } },
  {
    name: 'Dub echo', set: c => {
      c.delay.on = true; c.delay.sync = true; c.delay.note = '1/8d'; c.delay.pp = true; c.delay.fb = 60; c.delay.mix = 35;
      c.eq.on = true; c.eq.g = [-6, -3, 0, 0, 0, 0, -1, -3, -5, -8];
    },
  },
];

export const BUILTIN_NAMES = DEFS.map(d => d.name);

/** [{ name, chain, builtin: true }] for the given Settings › Effects values. */
export function builtins(settings) {
  return DEFS.map(d => { const c = defaults(settings); d.set(c); return { name: d.name, chain: validate(c, settings).chain, builtin: true }; });
}
