'use strict';
/**
 * Effect presets (DESIGN §A3.3 Presets, docs/M8-ARCH.md "presets.json").
 * File: %LOCALAPPDATA%\TAPE\presets\presets.json = { v: 1, presets: [{ name, created, chain }] }, user presets only.
 * Built-ins live in code (shared/dsp/builtins.mjs) and are never written here.
 * Writes are temp file + rename. An unreadable file is renamed presets.broken.json (-02 rule), logged at WARNING,
 * and only the built-ins are listed (the popover shows a banner for the rest of the session).
 * No Electron import: dir + log are passed in, so a proof can drive this file directly.
 */
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');
const names = require('../shared/slicenames');

const FILE = 'presets.json', BROKEN = 'presets.broken.json';
const DSP = path.join(__dirname, '..', 'shared', 'dsp');
let libs = null;
async function dsp() {
  if (!libs) {
    const [chain, bi] = await Promise.all([
      import(pathToFileURL(path.join(DSP, 'chain.mjs')).href),
      import(pathToFileURL(path.join(DSP, 'builtins.mjs')).href),
    ]);
    libs = { chain, bi };
  }
  return libs;
}

/** Store bound to a folder. */
function create(dir, log) {
  const file = path.join(dir, FILE);
  let broken = null; // name the bad file was kept as (this session)

  function keepBroken(why) {
    let n = 1, dst = path.join(dir, BROKEN);
    while (fs.existsSync(dst)) dst = path.join(dir, names.withSuffix(BROKEN, ++n));
    try { fs.renameSync(file, dst); broken = path.basename(dst); } catch (e) { broken = FILE; log.error(`presets: couldn't keep ${file} aside: ${e.code} ${e.message}`); }
    log.warn(`presets: ${file} unreadable (${why}) -> kept as ${broken}; listing built-ins only`);
  }

  /** User presets, validated. Never throws. */
  async function readAll() {
    const { chain } = await dsp();
    let raw;
    try { raw = fs.readFileSync(file, 'utf8'); } catch (e) {
      if (e.code !== 'ENOENT') log.warn(`presets: read ${file}: ${e.code} ${e.message}`);
      return [];
    }
    let j;
    try { j = JSON.parse(raw.replace(/^﻿/, '')); } catch (e) { keepBroken(`not JSON: ${e.message}`); return []; }
    if (!j || typeof j !== 'object' || !Array.isArray(j.presets)) { keepBroken('no "presets" list'); return []; }
    if (typeof j.v === 'number' && j.v > 1) { keepBroken(`made by a newer TAPE (format ${j.v})`); return []; }
    const out = [], seen = new Set();
    for (const p of j.presets) {
      const nm = p && typeof p.name === 'string' ? p.name.trim() : '';
      if (!nm || names.checkLabel(nm) || seen.has(nm.toLowerCase())) { log.warn(`presets: skipped an entry with a bad or repeated name ${JSON.stringify(p && p.name)}`); continue; }
      const v = chain.validate(p.chain);
      if (!v.ok) { log.warn(`presets: skipped "${nm}": ${v.error}`); continue; }
      if (v.fixes.length) log.info(`presets: "${nm}" fixed on load: ${v.fixes.join('; ')}`);
      seen.add(nm.toLowerCase());
      // D47: a v1 preset whose drums were on keeps a "drums removed" note (row + load toast), also after it's rewritten as v2
      const note = p.note === chain.DRUMS_REMOVED || v.fixes.includes(chain.DRUMS_REMOVED) ? chain.DRUMS_REMOVED : undefined;
      out.push({ name: nm, created: typeof p.created === 'string' ? p.created : '', chain: v.chain, ...(note ? { note } : {}) });
    }
    return out;
  }

  function writeAll(list) {
    fs.mkdirSync(dir, { recursive: true });
    const tmp = file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify({ v: 1, presets: list }, null, 2));
    fs.renameSync(tmp, file);
  }

  /** { user: [{name, created, chain}], broken: file name or null } */
  async function list() { const user = await readAll(); return { user, broken }; }

  /**
   * Save `chain` as `name`. replace=true overwrites a same-named user preset (the "Replace it" click).
   * Returns { ok, name } or { ok:false, code: 'name'|'builtin'|'taken'|'chain'|'write', human, existing? }.
   */
  async function save(name, chainIn, replace) {
    const { chain, bi } = await dsp();
    const nm = String(name == null ? '' : name).trim();
    if (!nm) return { ok: false, code: 'name', human: 'Give the preset a name.' };
    const bad = names.checkLabel(nm);
    if (bad) return { ok: false, code: 'name', human: bad };
    if (bi.BUILTIN_NAMES.some(b => b.toLowerCase() === nm.toLowerCase())) return { ok: false, code: 'builtin', human: `“${nm}” is a built-in preset. Pick another name.` };
    const v = chain.validate(chainIn);
    if (!v.ok) return { ok: false, code: 'chain', human: v.error };
    const all = await readAll();
    const i = all.findIndex(p => p.name.toLowerCase() === nm.toLowerCase());
    if (i >= 0 && !replace) return { ok: false, code: 'taken', existing: all[i].name, human: `You already have “${all[i].name}”.` };
    const entry = { name: nm, created: new Date().toISOString(), chain: v.chain };
    if (i >= 0) all[i] = entry; else all.unshift(entry);
    try { writeAll(all); } catch (e) { log.error(`presets: write ${file}: ${e.code} ${e.message}`); return { ok: false, code: 'write', human: 'TAPE couldn\'t write the presets file.' }; }
    log.info(`presets: ${i >= 0 ? 'replaced' : 'saved'} "${nm}" (${chain.summary(v.chain)})`);
    return { ok: true, name: nm, replaced: i >= 0 };
  }

  /** Delete by name. Returns { ok, preset, index } so Undo can put it back where it was. */
  async function remove(name) {
    const all = await readAll();
    const i = all.findIndex(p => p.name.toLowerCase() === String(name).toLowerCase());
    if (i < 0) return { ok: false, code: 'missing' };
    const [gone] = all.splice(i, 1);
    try { writeAll(all); } catch (e) { log.error(`presets: write ${file}: ${e.code} ${e.message}`); return { ok: false, code: 'write' }; }
    log.info(`presets: deleted "${gone.name}"`);
    return { ok: true, preset: gone, index: i };
  }

  /** Undo of a delete: put the preset back at its old position (unless that name has been reused since). */
  async function restore(preset, index) {
    const { chain } = await dsp();
    const v = chain.validate(preset && preset.chain);
    const nm = preset && typeof preset.name === 'string' ? preset.name.trim() : '';
    if (!v.ok || !nm || names.checkLabel(nm)) return { ok: false, code: 'chain' };
    const all = await readAll();
    if (all.some(p => p.name.toLowerCase() === nm.toLowerCase())) return { ok: false, code: 'taken' };
    all.splice(Math.max(0, Math.min(all.length, index | 0)), 0, { name: nm, created: preset.created || new Date().toISOString(), chain: v.chain });
    try { writeAll(all); } catch (e) { log.error(`presets: write ${file}: ${e.code} ${e.message}`); return { ok: false, code: 'write' }; }
    log.info(`presets: restored "${nm}" (undo)`);
    return { ok: true };
  }

  return { dir, file, list, save, remove, restore };
}

module.exports = { create, FILE, BROKEN };
