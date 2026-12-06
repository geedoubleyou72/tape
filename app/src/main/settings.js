'use strict';
/**
 * Settings: %LOCALAPPDATA%\TAPE\settings.json (human-readable JSON).
 * Every key has a default, a validator and a section. Missing/corrupt file -> defaults + WARNING.
 * Every change is logged at INFO as old -> new.
 */
const fs = require('fs');
const path = require('path');
const { app } = require('electron');
const log = require('./logger');

const NAME_RE = /^(?:[A-Za-z0-9 _\-.]|\{date\}|\{time\})+$/;

/** Schema: key -> { section, def, valid(v) } */
const SCHEMA = {
  'general.folder':            { def: () => path.join(app.getPath('desktop'), 'sounds'), valid: v => typeof v === 'string' && v.trim().length > 2 },
  'general.namePattern':       { def: () => 'TAPE_{date}_{time}', valid: v => typeof v === 'string' && v.length <= 80 && NAME_RE.test(v) && !/[.\s]$/.test(v) },
  'general.revealAfterSave':   { def: () => false, valid: v => typeof v === 'boolean' },
  'recording.defaultBrowser':  { def: () => 'Chrome', valid: v => ['Chrome', 'Edge', 'Firefox', 'Brave', 'Opera', 'Vivaldi'].includes(v) },
  'recording.startFormat':     { def: () => 'last', valid: v => ['last', 'wav', 'mp3'].includes(v) },
  'recording.lastFormat':      { def: () => 'wav', valid: v => ['wav', 'mp3'].includes(v), hidden: true },
  'recording.mp3Kbps':         { def: () => 320, valid: v => [128, 192, 256, 320].includes(v) },
  'recording.wavRate':         { def: () => 48000, valid: v => [44100, 48000].includes(v) },
  'recording.wavBits':         { def: () => 16, valid: v => [16, 24].includes(v) },
  'appearance.theme':          { def: () => 'graphite', valid: v => ['graphite', 'paper', 'kammer'].includes(v) },
  'appearance.accent':         { def: () => 'amber', valid: v => ['amber', 'teal', 'ice', 'lime'].includes(v) },
  'appearance.textScale':      { def: () => 1, valid: v => [1, 1.1, 1.25].includes(v) },
  'appearance.customIcon':     { def: () => false, valid: v => typeof v === 'boolean' },
  'behavior.alwaysOnTop':      { def: () => false, valid: v => typeof v === 'boolean' },
  'behavior.confirmClose':     { def: () => true, valid: v => typeof v === 'boolean' },
  'logging.level':             { def: () => 'info', valid: v => ['error', 'info', 'debug'].includes(v) },
  'editor.edgeFades':          { def: () => true, valid: v => typeof v === 'boolean' },
  'editor.clickToPlay':        { def: () => true, valid: v => typeof v === 'boolean' },
  'editor.suggestThreshold':   { def: () => -50, valid: v => Number.isInteger(v) && v >= -70 && v <= -30 },
  'editor.suggestGap':         { def: () => 1, valid: v => typeof v === 'number' && v >= 0.2 && v <= 5 && Math.abs(v * 10 - Math.round(v * 10)) < 1e-9 },
  // Settings › Editor › Effects (DESIGN §A3.12)
  'editor.fxShowOnOpen':       { def: () => true, valid: v => typeof v === 'boolean' },
  'editor.fxLoop':             { def: () => true, valid: v => typeof v === 'boolean' },
  'editor.fxLimiter':          { def: () => true, valid: v => typeof v === 'boolean' },
  'editor.fxCeiling':          { def: () => -1, valid: v => typeof v === 'number' && v >= -6 && v <= 0 && Math.abs(v * 10 - Math.round(v * 10)) < 1e-9 },
  'editor.fxTempo':            { def: () => 120, valid: v => Number.isInteger(v) && v >= 60 && v <= 200 },
  'editor.fxDelaySync':        { def: () => true, valid: v => typeof v === 'boolean' },
  'editor.fxLfoSync':          { def: () => false, valid: v => typeof v === 'boolean' },
  'editor.fxOpen':             { def: () => true, valid: v => typeof v === 'boolean', hidden: true },
  'editor.fxBody':             { def: () => 176, valid: v => Number.isInteger(v) && v >= 112 && v <= 320, hidden: true },
  'editor.fxModule':           { def: () => 'eq', valid: v => ['pitch', 'robot', 'eq', 'tone808', 'chorus', 'flanger', 'echo', 'delay', 'out', 'mod'].includes(v), hidden: true },
  'editor.fxStage':            { def: () => 'tune', valid: v => ['tune', 'formant', 'vocoder', 'ring', 'reson', 'crush'].includes(v), hidden: true },
  'editor.fxLfo':              { def: () => 0, valid: v => v === 0 || v === 1, hidden: true },
  'editor.lastFormat':         { def: () => 'wav', valid: v => ['wav', 'mp3'].includes(v), hidden: true },
  'editor.panelWidth':         { def: () => 300, valid: v => Number.isInteger(v) && v >= 240 && v <= 420, hidden: true },
  'editor.panelOpen':          { def: () => true, valid: v => typeof v === 'boolean', hidden: true },
  'editor.bounds':             { def: () => null, valid: v => v === null || (v && [v.x, v.y, v.width, v.height].every(Number.isFinite)), hidden: true },
  'recording.lastFile':        { def: () => null, valid: v => v === null || (v && typeof v.path === 'string'), hidden: true },
  'window.bounds':             { def: () => null, valid: v => v === null || (v && [v.x, v.y, v.width, v.height].every(Number.isFinite)), hidden: true },
};

let file = null;
let values = {};

/** Fresh object of every key at its default value. */
function defaults() {
  const d = {};
  for (const [k, s] of Object.entries(SCHEMA)) d[k] = s.def();
  return d;
}

/** Load settings.json from dir; missing or corrupt -> defaults (corrupt copy kept), invalid keys -> default + WARNING. */
function load(dir) {
  file = path.join(dir, 'settings.json');
  values = defaults();
  if (!fs.existsSync(file)) { log.info(`settings: no file at ${file}, using defaults`); save(); return values; }
  let raw;
  try { raw = JSON.parse(fs.readFileSync(file, 'utf8')); }
  catch (e) {
    log.warn(`settings: ${file} is corrupt (${e.message}); using defaults and keeping a copy as settings.corrupt.json`);
    try { fs.copyFileSync(file, path.join(dir, 'settings.corrupt.json')); } catch { /* ignore */ }
    save();
    return values;
  }
  applyRaw(raw, 'file');
  log.info(`settings: loaded ${file} -> ${JSON.stringify(values)}`);
  return values;
}

/** Merge a flat {key:value} object, keeping defaults for anything invalid. */
function applyRaw(raw, source) {
  const flat = flatten(raw);
  for (const [k, v] of Object.entries(flat)) {
    if (!SCHEMA[k]) { log.warn(`settings(${source}): unknown key ${k} ignored`); continue; }
    if (!SCHEMA[k].valid(v)) { log.warn(`settings(${source}): invalid ${k}=${JSON.stringify(v)} -> default ${JSON.stringify(values[k])}`); continue; }
    values[k] = v;
  }
}

/** Normalize nested {section:{key}} or flat {"section.key"} input to the flat form. */
function flatten(obj) {
  // Accept either flat {"general.folder":..} or nested {general:{folder:..}}
  const out = {};
  if (!obj || typeof obj !== 'object') return out;
  for (const [k, v] of Object.entries(obj)) {
    if (k.includes('.')) out[k] = v;
    else if (v && typeof v === 'object' && !Array.isArray(v) && !SCHEMA[k]) {
      for (const [k2, v2] of Object.entries(v)) out[`${k}.${k2}`] = v2;
    }
  }
  return out;
}

/** Current values as {section:{key:value}} for export. */
function nested() {
  const out = {};
  for (const [k, v] of Object.entries(values)) {
    const [sec, key] = k.split('.');
    (out[sec] ||= {})[key] = v;
  }
  return out;
}

let frozen = false;
/** Stop writing settings.json (acceptance harness restores the user's file, then exits). */
function freeze() { frozen = true; log.info('settings: saves frozen'); }

function save() {
  if (frozen) return;
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(nested(), null, 2));
    fs.renameSync(tmp, file);
  } catch (e) { log.error(`settings: save failed ${file}: ${e.stack}`); }
}

/** Returns {ok, error?}. error is plain language for the UI. */
function set(key, value) {
  const s = SCHEMA[key];
  if (!s) return { ok: false, error: 'Unknown setting.' };
  if (!s.valid(value)) return { ok: false, error: 'That value is not allowed.' };
  const old = values[key];
  if (JSON.stringify(old) === JSON.stringify(value)) return { ok: true };
  values[key] = value;
  save();
  if (!s.hidden) log.info(`setting ${key}: ${JSON.stringify(old)} -> ${JSON.stringify(value)}`);
  else log.debug(`setting ${key}: ${JSON.stringify(old)} -> ${JSON.stringify(value)}`);
  return { ok: true };
}

/** Reset one section (or everything when section is falsy) to defaults; returns the keys that changed. */
function reset(section) {
  const d = defaults();
  const changed = [];
  for (const k of Object.keys(SCHEMA)) {
    if (SCHEMA[k].hidden) continue;
    if (section && section !== 'all' && !k.startsWith(section + '.')) continue;
    if (JSON.stringify(values[k]) !== JSON.stringify(d[k])) { changed.push(`${k}: ${JSON.stringify(values[k])} -> ${JSON.stringify(d[k])}`); values[k] = d[k]; }
  }
  save();
  log.info(`settings reset (${section || 'all'}): ${changed.join('; ') || 'nothing changed'}`);
  return changed.length;
}

/** Write the current settings profile (minus window positions) to target as JSON. */
function exportTo(target) {
  const out = nested();
  delete out.window;
  if (out.editor) delete out.editor.bounds;
  fs.writeFileSync(target, JSON.stringify(out, null, 2));
  log.info(`settings exported -> ${target}`);
}

/** Import a profile JSON; invalid values are skipped with a WARNING, then saved. */
function importFrom(src) {
  const raw = JSON.parse(fs.readFileSync(src, 'utf8'));
  const before = JSON.stringify(values);
  applyRaw(raw, 'import');
  save();
  log.info(`settings imported from ${src}: ${before} -> ${JSON.stringify(values)}`);
}

module.exports = {
  load, set, reset, exportTo, importFrom, defaults, freeze,
  get: k => values[k],
  /** Keys a person can change in Settings (schema keys not marked hidden). */
  userKeys: () => Object.keys(SCHEMA).filter(k => !SCHEMA[k].hidden),
  all: () => ({ ...values }),
  NAME_RE_SOURCE: NAME_RE.source,
};
