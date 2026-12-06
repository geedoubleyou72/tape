'use strict';
/**
 * M5 headless proof (docs/M5-ARCH.md "Proof plan" 1). Runs the editor's real modules — audio/wav.js,
 * audio/slicer.js, shared/suggest.js, shared/slicenames.js — against a real TAPE recording, without the UI.
 *   ELECTRON_RUN_AS_NODE=1 electron.exe tools\m5-proof.js [--src file.wav] [--helper build\tape-capture.exe] [--no-helper]
 * Works on a COPY of the recording in proof\m5\ (so nothing lands in Desktop\sounds), checks the real original's
 * md5 before and after. Report: proof\m5-proof.txt.
 */
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { spawn } = require('child_process');
const readline = require('readline');

const ROOT = path.join(__dirname, '..');
const APP = path.join(ROOT, 'app', 'src');
const wav = require(path.join(APP, 'main', 'audio', 'wav'));
const slicer = require(path.join(APP, 'main', 'audio', 'slicer'));
const { suggest } = require(path.join(APP, 'shared', 'suggest'));
const names = require(path.join(APP, 'shared', 'slicenames'));

const arg = (k, d) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : d; };
const SOUNDS = path.join(os.homedir(), 'Desktop', 'sounds');
/** The M3 proof recording if it's still there, else the longest TAPE WAV in Desktop\sounds. */
function pickSource() {
  const m3 = path.join(SOUNDS, 'TAPE_2026-11-18_1138.wav');
  if (fs.existsSync(m3)) return m3;
  try {
    const c = fs.readdirSync(SOUNDS).filter(n => /^TAPE_.*\.wav$/i.test(n) && !/_SLICE_/i.test(n)).map(n => path.join(SOUNDS, n));
    c.sort((a, b) => fs.statSync(b).size - fs.statSync(a).size);
    return c.find(audible) || c[0] || m3; // longest one that isn't silence (a silent take can't prove Suggest)
  } catch { return m3; }
}
function audible(f) {
  try { const i = wav.readInfo(f); const p = wav.computePeaks(f, i); return p.blocks.some(v => v > 0.03); } catch { return false; }
}
const SRC = arg('--src', null) || pickSource();
const HELPER = arg('--helper', path.join(ROOT, 'build', 'tape-capture.exe'));
const NO_HELPER = process.argv.includes('--no-helper');
const OUT = arg('--out', path.join(ROOT, 'proof', 'm5'));
const REPORT = arg('--report', path.join(ROOT, 'proof', 'm5-proof.txt'));

const lines = [], results = [];
const say = s => { lines.push(s); console.log(s); };
const check = (id, ok, note) => { results.push({ id, status: ok === null ? 'SKIP' : ok ? 'PASS' : 'FAIL' }); say(`${ok === null ? 'SKIP' : ok ? 'PASS' : 'FAIL'}  ${id}: ${note}`); };
const md5 = f => crypto.createHash('md5').update(fs.readFileSync(f)).digest('hex');
const sec = (f, info) => f / info.rate;

/** Minimal helper client: same JSON-lines protocol main.js uses (docs/PROTOCOL.md v0.4). */
function startHelper() {
  return new Promise((resolve, reject) => {
    const p = spawn(HELPER, ['--session', 'm5proof', '--log-level', 'info'], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    const waiters = [];
    p.on('error', reject);
    readline.createInterface({ input: p.stdout }).on('line', l => {
      let e; try { e = JSON.parse(l); } catch { return; }
      if (e.event === 'ready') resolve(h);
      for (const w of waiters.splice(0)) if (!w(e)) waiters.push(w);
    });
    const h = {
      run(cmd) {
        return new Promise((res, rej) => {
          waiters.push(e => {
            if (e.event === (cmd.cmd === 'encode' ? 'encoded' : 'decoded')) { res(e); return true; }
            if (e.event === 'error' || e.event === 'cancelled') { rej(Object.assign(new Error(e.human || e.event), { code: e.code || 'encode_failed', detail: e.detail })); return true; }
            return false;
          });
          p.stdin.write(JSON.stringify(cmd) + '\n');
        });
      },
      quit() { return new Promise(r => { p.once('exit', r); p.stdin.end(JSON.stringify({ cmd: 'quit' }) + '\n'); setTimeout(r, 10000); }); },
    };
    setTimeout(() => reject(new Error('helper sent no ready in 8 s')), 8000);
  });
}

(async () => {
  const t0 = Date.now();
  say(`TAPE M5 proof - ${new Date().toISOString()} - node ${process.versions.node} - ${os.type()} ${os.release()}`);
  say(`source ${SRC}`);
  if (!fs.existsSync(SRC)) { check('source', false, `not found: ${SRC}`); return finish(); }
  const md5Orig = md5(SRC);
  fs.rmSync(OUT, { recursive: true, force: true });
  fs.mkdirSync(OUT, { recursive: true });
  const src = path.join(OUT, path.basename(SRC));
  fs.copyFileSync(SRC, src);
  const md5Copy = md5(src);
  const tmpDir = path.join(OUT, 'tmp');

  // 1. header
  const info = wav.readInfo(src);
  check('read', info.rate > 0 && info.frames > 0, `${info.rate} Hz ${info.bits}-bit${info.float ? ' float' : ''} ${info.channels} ch, ${info.frames} frames = ${info.seconds.toFixed(3)} s, data @${info.dataOffset} (${info.dataBytes} bytes)`);

  // 2. peaks
  let t = Date.now();
  const pk = wav.computePeaks(src, info);
  const pkMs = Date.now() - t;
  const maxP = pk.peaks.reduce((m, v) => Math.max(m, v), 0), maxB = pk.blocks.reduce((m, v) => Math.max(m, v), 0);
  check('peaks', pk.peaks.length === Math.ceil(info.frames / pk.bucket) && pk.blocks.length === Math.ceil(info.frames / pk.blockFrames) && Math.abs(maxP - maxB) < 1e-9,
    `${pk.peaks.length} peaks of ${pk.bucket} frames, ${pk.blocks.length} blocks of ${pk.blockFrames} frames, max ${maxP.toFixed(4)} (= ${(20 * Math.log10(maxP)).toFixed(1)} dBFS) both ways, ${pkMs} ms`);

  // 3. Suggest at the defaults (DESIGN §A1.6 says: 4.850-16.110 and 22.350-30.032 on this file)
  const sug = suggest(pk.blocks, pk.blockFrames / info.rate, info.seconds, -50, 1.0);
  const expect = [[4.85, 16.11], [22.35, 30.032]];
  const near = sug.length === 2 && sug.every((r, i) => Math.abs(r.s - expect[i][0]) <= 0.03 && Math.abs(r.e - expect[i][1]) <= 0.03);
  check('suggest', /1138/.test(SRC) ? near : sug.length > 0, `-50 dBFS / 1.0 s -> ${JSON.stringify(sug.map(r => [r.s, r.e]))}${/1138/.test(SRC) ? ` (design says ${JSON.stringify(expect)}, ±30 ms)` : ''}`);

  // 4. three slices, WAV, fades on
  const base = names.baseOf(src);
  const r0 = sug[0] || { s: 0, e: info.seconds / 2 }, r1 = sug[1] || { s: info.seconds / 2, e: info.seconds };
  const mid = Math.round((r0.s + r0.e) / 2 * 1000) / 1000;
  const slices = [
    { id: 1, index: 1, s: r0.s, e: mid, label: 'intro' },
    { id: 2, index: 2, s: mid, e: r0.e, label: '' },
    { id: 3, index: 3, s: r1.s, e: r1.e, label: 'outro' },
  ];
  const statuses = [];
  const opts = (extra) => ({ src, info, base, slices, total: 3, folder: OUT, fmt: 'wav', fades: true, tmpDir, onStatus: (id, s) => statuses.push(`${id}:${s}`), shouldStop: () => false, ...extra });
  t = Date.now();
  const resW = await slicer.exportSlices(opts());
  const wavMs = Date.now() - t;
  const wantNames = slices.map(s => names.sliceName(base, s.index, 3, s.label, 'wav'));
  check('wav names', resW.written.length === 3 && resW.written.every((w, i) => path.basename(w.path) === wantNames[i] && path.dirname(w.path) === OUT),
    `${resW.written.map(w => path.basename(w.path)).join(', ')} next to the copy (${wavMs} ms; events ${statuses.join(' ')})`);
  const srcBuf = fs.readFileSync(src);
  let framesOk = true, fmtOk = true, bodyOk = true, fadeOk = true;
  const F = Math.round(0.005 * info.rate), ba = info.blockAlign;
  for (const w of resW.written) {
    const sl = slices[w.index - 1], oi = wav.readInfo(w.path);
    const a = Math.round(sl.s * info.rate), b = Math.round(sl.e * info.rate), want = b - a;
    framesOk = framesOk && oi.frames === want;
    fmtOk = fmtOk && oi.fmtBody.equals(info.fmtBody);
    const buf = fs.readFileSync(w.path);
    // Between the fades the bytes are the source's bytes, untouched.
    const body = buf.subarray(oi.dataOffset + F * ba, oi.dataOffset + (want - F) * ba);
    const orig = srcBuf.subarray(info.dataOffset + (a + F) * ba, info.dataOffset + (b - F) * ba);
    bodyOk = bodyOk && body.equals(orig);
    if (!info.float && info.bits === 16) {
      const first = buf.readInt16LE(oi.dataOffset), last = buf.readInt16LE(oi.dataOffset + (want - 1) * ba);
      const halfIn = buf.readInt16LE(oi.dataOffset + Math.floor(F / 2) * ba), srcHalf = srcBuf.readInt16LE(info.dataOffset + (a + Math.floor(F / 2)) * ba);
      fadeOk = fadeOk && first === 0 && last === 0 && Math.abs(halfIn - Math.round(srcHalf * Math.floor(F / 2) / F)) <= 1;
    }
    say(`      ${path.basename(w.path)}: ${oi.frames} frames (want round(${sl.e}*${info.rate}) - round(${sl.s}*${info.rate}) = ${want}) = ${sec(oi.frames, info).toFixed(3)} s`);
  }
  check('wav frames', framesOk, 'every slice: frame count == round(e*rate) - round(s*rate)');
  check('wav format', fmtOk, 'every slice: fmt chunk byte-identical to the source (same rate/depth/channels)');
  check('wav body', bodyOk, `every slice: bytes between the ${F}-frame fades identical to the source`);
  check('fades', info.bits === 16 && !info.float ? fadeOk : null, `first and last sample 0, mid-fade sample = source x ${Math.floor(F / 2)}/${F} (±1)`);

  // 5. collision -> -02, fades off -> whole slice identical
  const resC = await slicer.exportSlices(opts({ fades: false }));
  const collOk = resC.written.length === 3 && resC.written.every((w, i) => path.basename(w.path) === names.withSuffix(wantNames[i], 2));
  let rawOk = true;
  for (const w of resC.written) {
    const sl = slices[w.index - 1], oi = wav.readInfo(w.path), a = Math.round(sl.s * info.rate), b = Math.round(sl.e * info.rate);
    rawOk = rawOk && fs.readFileSync(w.path).subarray(oi.dataOffset).equals(srcBuf.subarray(info.dataOffset + a * ba, info.dataOffset + b * ba));
  }
  check('collision', collOk, `second export -> ${resC.written.map(w => path.basename(w.path)).join(', ')} (nothing overwritten)`);
  check('fades off', rawOk, 'edge fades off: every slice byte-identical to its range of the source');

  // 6. unwritable folder -> folder error, nothing written
  const ro = process.platform === 'win32' ? 'C:\\Windows\\System32\\TAPE-m5-proof' : '/proc/tape-m5-proof';
  const resF = await slicer.exportSlices(opts({ folder: ro }));
  check('folder error', !!resF.folderError && !resF.written.length, `export to ${ro} -> folderError ${resF.folderError ? resF.folderError.code : 'none'}, ${resF.written.length} written`);

  // 7. MP3 through the real helper
  if (NO_HELPER || !fs.existsSync(HELPER)) {
    check('mp3', null, NO_HELPER ? 'skipped (--no-helper)' : `helper not found: ${HELPER}`);
  } else {
    let helper;
    try {
      helper = await startHelper();
      t = Date.now();
      const resM = await slicer.exportSlices(opts({ fmt: 'mp3', encode: (s, d) => helper.run({ cmd: 'encode', src: s, dst: d, kbps: 320 }) }));
      const mp3Ms = Date.now() - t;
      const wantM = slices.map(s => names.sliceName(base, s.index, 3, s.label, 'mp3'));
      check('mp3 names', resM.written.length === 3 && resM.written.every((w, i) => path.basename(w.path) === wantM[i]), `${resM.written.map(w => path.basename(w.path)).join(', ')} (${mp3Ms} ms)${resM.failed.length ? ' FAILED: ' + JSON.stringify(resM.failed) : ''}`);
      let durOk = resM.written.length === 3;
      for (const w of resM.written) {
        const sl = slices[w.index - 1], want = (Math.round(sl.e * info.rate) - Math.round(sl.s * info.rate)) / info.rate;
        const dec = path.join(tmpDir, `check_${w.index}.wav`);
        const d = await helper.run({ cmd: 'decode', src: w.path, dst: dec });
        const di = wav.readInfo(dec);
        const diff = di.seconds - want;
        durOk = durOk && Math.abs(diff) <= 0.05;
        say(`      ${path.basename(w.path)}: ${fs.statSync(w.path).size} bytes, decodes to ${di.seconds.toFixed(3)} s @ ${d.rate} Hz (slice ${want.toFixed(3)} s, diff ${(diff * 1000).toFixed(1)} ms)`);
      }
      check('mp3 decode', durOk, 'every MP3 slice decodes with the helper; duration within 50 ms of the slice (MP3 frame/priming)');
    } catch (e) {
      check('mp3', false, `${e.code || ''} ${e.message} ${e.detail || ''}`);
    } finally { if (helper) await helper.quit(); }
  }

  // 8. names
  const nm = [['a/b', false], ['x'.repeat(61), false], ['end.', false], ['trail ', true], ['chorus', true], ['', true], ['take 2 (final)', true]];
  check('name rules', nm.every(([v, ok]) => !N(v) === ok), nm.map(([v]) => `${JSON.stringify(v.length > 12 ? v.slice(0, 8) + '…' : v)} -> ${N(v) || 'ok'}`).join(' | '));
  function N(v) { return names.checkLabel(v); }
  check('numbering', names.tail(7, 120, 'x', 'wav') === 'SLICE_007_x.wav' && names.tail(7, 99, '', 'mp3') === 'SLICE_07.mp3', `${names.tail(7, 120, 'x', 'wav')} (120 slices), ${names.tail(7, 99, '', 'mp3')} (99 slices)`);

  // 9. originals untouched
  check('original untouched', md5(SRC) === md5Orig && md5(src) === md5Copy, `md5 ${md5Orig} before == after (Desktop\\sounds original), copy ${md5Copy} before == after`);
  fs.rmSync(tmpDir, { recursive: true, force: true });
  say(`done in ${Date.now() - t0} ms`);
  finish();
})().catch(e => { check('harness', false, e.stack); finish(); });

function finish() {
  const fail = results.some(r => r.status === 'FAIL'), skip = results.some(r => r.status === 'SKIP');
  say(`RESULT: ${fail ? 'FAIL' : skip ? 'PARTIAL' : 'PASS'} (${results.filter(r => r.status === 'PASS').length}/${results.length} pass)`);
  try { fs.mkdirSync(path.dirname(REPORT), { recursive: true }); fs.writeFileSync(REPORT, lines.join('\r\n') + '\r\n'); } catch (e) { console.error(e.message); }
  process.exitCode = fail ? 1 : 0;
}
