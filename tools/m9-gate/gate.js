/* M9 gate spike, renderer side. Classic script (like editor.js); loads the fx engine as an ES module from
 * window.gate.base (tape-app://dsp/ in Electron). Plays each job's slice through the worklet with the capture
 * tap on, hands the captured output back to main for comparison with the export render. */
(async () => {
  const gate = window.gate;
  const csp = [];
  document.addEventListener('securitypolicyviolation', e => csp.push(`${e.violatedDirective} blocked ${e.blockedURI}`));
  const status = t => { document.getElementById('s').textContent = t; };
  let FxEngine;
  try {
    ({ FxEngine } = await import(`${gate.base}renderer/fx/fx-engine.mjs`));
  } catch (e) {
    await gate.hello({ ok: false, message: `import fx-engine.mjs: ${e.message}`, csp });
    return;
  }
  let forbidden;
  try { forbidden = (await fetch(`${gate.base}../main/main.js`)).status; } catch (e) { forbidden = `blocked (${e.message})`; }
  let forbidden2;
  try { forbidden2 = (await fetch(`${gate.base}main/editor.js`)).status; } catch (e) { forbidden2 = `blocked (${e.message})`; }
  await gate.hello({ ok: true, forbidden: [forbidden, forbidden2], csp: csp.splice(0) });
  let eng = null, key = '';
  for (;;) {
    const job = await gate.next();
    if (!job) break;
    status(`job ${job.id}: ${job.label}`);
    try {
      const k = `${job.fmt.rate}/${job.fmt.channels}`;
      if (k !== key) {
        if (eng) await eng.close();
        eng = await FxEngine.create({ rate: job.fmt.rate, channels: job.fmt.channels, muted: true });
        key = k;
      }
      // M14: track = the slice's pitch track (Robot pitch / Follow voice); lateMs = R19 job: Play first, track after lateMs
      const p = eng.playSlice({ url: job.url, fmt: job.fmt, a: job.a, b: job.b, chain: job.chain, track: job.lateMs ? null : (job.track || null), fadeFrames: job.fadeFrames, capture: true });
      if (job.lateMs) setTimeout(() => eng.setTrack(0, job.track), job.lateMs);
      const r = await p;
      await gate.result(job.id, {
        ok: true, frames: r.frames, underruns: r.underruns, slow: r.slow, late: r.late, trackOn: r.trackOn, maxMs: r.maxMs, glitches: r.glitches, wallMs: r.wallMs, ctxRate: eng.ctx.sampleRate,
        workletRate: eng.workletRate, outputLatency: eng.outputLatency, data: gate.pack(r.captured), csp: csp.splice(0),
      });
    } catch (e) {
      await gate.result(job.id, { ok: false, stage: e.stage || 'renderer', message: e.message, csp: csp.splice(0) });
    }
  }
  if (eng) await eng.close();
  status('done');
  await gate.finished({ csp: csp.splice(0) });
})();
