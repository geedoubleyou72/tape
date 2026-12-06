# STATE — TAPE
Last session: 2026-12-03 (session 15)
Phase: M14 step 2 BUILT (2026-12-03, session 15) — VM-verified, NOT yet run on Windows. Grant runs tools\m14-run.cmd
  (~8 min): m13-proof + m14-proof (now with [F] Follow voice + late track) + m13-gate (now with Robot pitch / Follow voice
  preview == export jobs + the R19 late-track job). Then "m14 ran" -> step 3 (5 robot presets) in a fresh session.
  Step 1: VERIFIED ON WINDOWS 2026-12-01 (m13-proof 66/66, m14-proof 16/16 KILL GATE PASS, m13-gate 298/298).
  Forks APPROVED 2026-12-03 17:58 (Robot pitch = TD-PSOLA, 85 ms latency; minor pentatonic).
M13 APPROVED 2026-11-30 18:11. 1.0.0 shipped state: m6-ship 21/21, m4-accept 18/18, m5-proof 16/16, m5-accept 26/26.
  Known gap: Chromium 140 (Electron 38) has no AudioContext.playbackStats -> device glitches "not reported";
  headroom proof there = slow quanta only (max 2 ms).


## Session 15 (2026-12-03 18:49) — M14 step 2: Follow voice, track in the preview (R19), dropouts chip (R20), gate jobs
- shared/dsp/stages/vocoder.mjs: Follow voice = carrier note from the tune curve (buildTuneCurve, same as Robot pitch):
  outS when Robot pitch is heard (robot.on && tune.on && strength > 0), else the voice's own inS; linear between 256-frame
  hops; unvoiced holds the last voiced note; before the first voiced hop / no track = the set note. LFO on vocoder.note
  swings around the followed note. Curve rebuilt lazily from τ = 0 after update()/setTrack() (seek-proof). Seek phase =
  carrier integrated per hop. Fixed-note path BIT-IDENTICAL to the M13 vocoder (old vs new module, 3 carriers, start 0 and
  12345, LFO on note; VM).
- core.mjs: SliceRenderer.setTrack(track) -> every stage with setTrack (voice, vocoder) engages from the next block.
- fx-worklet.mjs: program segs carry `track`; port msg 'track' {id, track} -> stored on the segment, running renderer
  setTrack, posts trackOn {id, at, late = processed > 0}; later passes (loop / next play) start with it. 'late' = quanta
  whose wall clock > 128/rate ms (missed deadline, R20), in pos + done.
- fx-engine.mjs: setTrack(id, track); segs[i].track passed through; trackOn -> onEvent + done.trackOn; done.late;
  playSlice({ track, onEvent }).
- fx-bar.mjs: track cache per slice range (F.trk, key = slicer's frames, reset per file); requested 250 ms after the
  target's chain first needs it (debounced so edge drags don't spawn trackers) and at Play; ready tracks ride in the
  program, late ones are delivered on arrival (+ after live edits) — logged "not export-exact (R19)". A4.9 states:
  rdesc "Finding the voice's pitch…" / failure text / "No steady pitch in N% … pass through" (> 25 %); head status
  "finding the voice's pitch…"; Robot pitch scope = REAL voice trace (dashed) + tuned output (solid) from the same tune
  curve, unvoiced non-silent spans hatched; vocoder caption "follows voice" / "listening…". M14_NOTE "next build"
  texts removed. R20 chip "Preview dropouts · export OK" (warn) when ≥ 3 misses in 10 s (late quanta + ring underruns +
  playbackStats glitches where present); tooltip names the stages; cleared at the next Play; nothing auto-changes.
- Proofs (VM, node 22): m14-proof [F] 7/7 — Follow voice on the synth voice 100 % ±10 c (median 1.86 c); after Monotone
  A2 100 % (0.03 c); no track == Fixed note bit-identical; block-split independent; deterministic; late setTrack at 1 s:
  before == pass-through bit-identical, after held A2 100 % (0.41 c) / Follow 100 % (1.88 c). [A][B][D] unchanged PASS;
  [C]/[E] need Desktop\sounds (not mounted in this VM session -> FAIL/SKIP here only).
  m13-proof: 45/46, the 1 = section A crashed on VM unlink (deletes off), not code. Worklet simulation (fake
  AudioWorkletGlobalScope, /tmp only): track in program -> preview == export bit-identical (Monotone; Hard tune + Follow
  chord + LFO); late track -> trackOn at 38400, before == pass-through, after engaged.
- Gate (tools/m13-gate/main.js + m9-gate gate.js/lib.js): M14_JOBS x5 on synth 48k/16 + real 11-27 + Grant's voice clip
  (8–12 s of TAPE_2026-12-01_1512.wav), track from main/audio/track.js to BOTH worklet and render.worker; R19 job on the
  voice: track 600 ms after Play -> engages mid-play (late), full length, 0 underruns. "voice recording untouched" check.
- Originals: _to_delete/m14s2-originals/. NOT verified until Windows: real worklet + renderer UI (states, scope, chip).
- Next: step 3 = 5 robot presets (Dalek · Daft · 8-bit · Monotone · Cylon) + "Robots" first-open row; step 4 = editor
  acceptance (accept-editor A4/M14 phase) + docs 1.2.0 + Grant's listening pass.

## Session 14 (2026-12-01 15:13) — M14 step 1: tracker + Robot pitch + track cache, kill gate
- Recording: Desktop\sounds\TAPE_2026-12-01_1512.wav, 30.56 s 48k/16 stereo (near-mono), −32 dBFS. Very expressive speech,
  f0 median 204 Hz (p5 88 / p95 309), pitch swoops ~200->400 Hz in ~150 ms; 24–26 s is a sustained chord (175/262/350 Hz, tracked as
  its 88 Hz common period). 50 % of non-silent hops unvoiced (> 25 % -> the A4.9 warning would show). proof/m14/spectrogram-1512.png.
- Built: shared/dsp/lib/pitchtrack.mjs ★ (R4 pYIN-lite: zero-phase HP60/LP1.2k, YIN CMNDF by FFT W 1024, 8 candidates, Beta(2,18)
  thresholds, Viterbi 503×{voiced,unvoiced} 10-cent bins ±1 st/hop, + RETIME: each estimate moved to its true window centre
  (YIN at lag τ is centred (L−τ)/2 early — ~7 ms for a 200 Hz voice); TRACK_V 1; ~0.7 s per 30 s).
  lib/tunecurve.mjs ★ (R7: inS/outS/corr/voiced/tgt per 256-frame output hop, Monotone glide + Hard tune 15-cent hysteresis,
  Strength both modes, unvoiced eases to 0 in 20 ms; scales incl. Pentatonic = MINOR pentatonic [Claude pick, flag];
  buildMarks(): PSOLA in marks by integrating the voice phase sample by sample, out marks one TARGET period apart, unvoiced 1:1).
  stages/voice.mjs: Robot pitch on -> TD-PSOLA path (_psola/_grain/_align), latency LAT_TUNE 4096; Robot pitch off -> M13 STFT
  Formant path untouched (bit-identical, proven). update() returns false when Robot pitch flips (engine + latency change).
  core.mjs: stages get { track, pitch: Pitch stage built, outFrames }; setChain passes the same to update().
  chain.mjs: needsTrack(c). main/audio/track.js ★ + track.worker.mjs ★ (R5 cache LRU 32, key file|size|mtime|a|b|TRACK_V, WARNING
  > 25 % unvoiced), slicer: export awaits the track (failure = WARNING + pass-through, R22) -> render.worker opts.track;
  editor.js ed:track IPC; preload tapeEditor.track(a, b). Renderer side (fx-engine/worklet/fx-bar loading states, R19) NOT yet = step 2.
- TUNING PASS (the one the kill criterion allows), in order, each measured on the recording (A2 / median note, % within ±10 c):
  1. R8 STFT peak-lock as designed: 25 % / 42 %, octave errors — tracker had a backtrack sign bug (fixed) + 7 ms centring bias.
  2. + tracker retime + per-peak harmonic lock: 55 % / 73 %. Engine exact on steady tones (≤ 1 c) but a 43 ms STFT frame keeps the
     voice's within-frame swoops -> the held note warbles. Kill-criterion risk (M12-ARCH Risks) -> switched to the listed fallback.
  3. TD-PSOLA, Euler marks: 74 % / 76 %. 4. + marks by phase integration: 81 %. 5. + WSOLA grain alignment (±⅓ period, parabolic):
     94.9 % / 98.4 %, median 1.35 / 0.95 c. Synthetic swoop voice 94.5 % / 100 %. Pass line (fixed before run 1): ≥ 90 % AND median ≤ 5 c.
- Measurement changes (flag): output pitch searched ±6 st around the target + an odd/even-harmonic octave test (an output an octave
  off counts as 1200 c); tracker synth truth = mean over its 21 ms window; gap test counts hops whose whole window is in the gap;
  Hard tune scores hops ≥ 20 ms from a target note change (a 40 ms window can't measure a note change). Pass lines unchanged.
- m14-proof 16/16 (VM): [A] tracker synth 100 % ±10 c (median 0.85 c), gap, weak fundamental, deterministic; [B] Monotone synth
  100 % (0.42 c), Hard tune A minor 100 % (0.45 c), Strength 0 untouched, no track = pass-through exact; [C] KILL GATE PASS;
  [D] Formant-only == M13 engine bit-identical, deterministic, block-split independent; [E] track.js worker == direct, cached
  (364 -> 1.4 ms); export (render.worker + track) byte-identical to the core, latency 4200. CPU Robot pitch 38–44 ms per audio s.
- m13-proof in the VM on the M14 core: 55/58 = same as before (jobs 3/8 V8 floats; WAV data == golden), D · voice identity check
  now expects latency 4096 (stage built by Robot pitch without a track = PSOLA 1:1). tools/m13-proof.mjs line 293 edited.
- Listen: proof/m14/gate-monotone-A2.wav, gate-hardtune-Aminor.wav (whole recording through Robot pitch); spectrogram-gate-outputs.png
  shows the A2 harmonics dead flat.
- tools/m14-run.cmd ★: m13-proof + m14-proof + m13-gate under Electron (~6 min). Originals: _to_delete/m14s1-originals/.
- NOT verified until Windows: Electron V8 for all of the above, m13-gate on the M14 core. Preview of Robot pitch needs step 2.
- 2026-12-01 19:54 Windows run: m13-proof 66/66, m14-proof 16/16 (same numbers as the VM; Robot pitch render 43–49 ms per audio s),
  m13-gate 298/298. Step 1 closed.
- M14 step 2 (next): renderer track request + loading/warning states (R19, A4.9), track to the worklet (setTrack), Vocoder Follow voice
  (carrier = curve outS), dropouts chip (R20), preview == export jobs with Robot pitch + Follow voice in the gate. Step 3: 5 presets.

## Session 13d (2026-11-30 17:43) — M13 step 4: editor acceptance on Windows
- Grant ran tools\m13-accept.cmd (2026-11-30 ~09:39): m5-accept 55/56. All 11 a4 checks pass except one harness expectation:
  forced Ring failure selected slice 2, harness wanted slice 6. App was right: slice 2 also had Ring mod on (turned on earlier in
  the same phase), so it is the FIRST failed render and D35 selects it; Robot opened on Ring, reason "Ring mod stopped".
  Fixed accept-editor.js: want = first sorted slice with Ring heard. node --check OK. Needs a rerun for a clean 56/56.
- Windows evidence: preview through Ring + LFO 0 underruns, marker moving; preview == export byte-identical (213600 frames);
  D47 legacy preset; whole-file close prompt {dirty 1, whole}; undo 6/6; log needs incl. a4Stage/a4Lfo/a4Drums/a4Fail all true.
  ed-30 screenshot checked: strip, pips, ∿ on chip/tab, ∿1 band on Frequency, sidebands scope all render as designed.
- Rerun 17:46: m5-accept RESULT PASS 56/56 (forced failure sel 2 == want 2).
- NEXT: M13 checkpoint approval -> M13 checkpoint approved -> fresh session "Continue TAPE, M14" (tracker kill gate
  needs a voice recording made with TAPE).

## Session 13c (2026-11-29 12:04) — M13 step 3: A4 UI port + settings + presets migration + logging + D35
- Found proof\m13-*.txt from Grant's 12:01 run: kill gate passed (numbers above; CPU everything-on 158 ms/audio s on wut-da-shop,
  realtime headroom ≤ 13 ms slowest quantum vs 36 allowed).
- fx-bar.mjs (A4 port from editor-robot-mockup.html onto chain v2): strip 1 Pitch 2 Robot 3 EQ … 9 Out │ meter │ 0 Mod (side well);
  Robot chip with 6 pips (on / bypassed grey) + ∿; Robot body = group switch + 6 stage tabs (roving, ←/→, Enter power, ↓ in) +
  per-stage controls/quick picks/scopes; list bars (notes, key, scale, bands, sync) step only; Modulators = 2 LFO cards (switch,
  target picker #lfoPop grouped in signal order with "· off" / "LFO 2 too", ↗ go-to, 5 shapes, Hz/Sync, Rate/Every + Depth,
  timing line / Tempo+Tap / "X is off … Turn on X"), 124 px scope of the REAL shape (lib/mod.mjs shape + seed), cursor;
  moving control on bars (hatched band + marker + ∿n) and EQ bands, marker = real ModBus.value at the playhead (4 fps reduced
  motion); Delay sync = Tempo + Tap in Time's slot, "= N ms at bpm" moved to the scope readout; drums chip/⊕/Tap-in-drums gone;
  shortcuts sheet rows (A4.10 #7); A4.14 INFO logs (stage on/off, Robot bypass, LFO on/off/target, drums dropped on load).
- fx.css: drums CSS removed, A4 block appended. Two build fixes vs the mockup CSS: .mod[data-mod=robot] min-width:max(74px,min-content)
  is invalid CSS (fell back to auto -> pips clipped) -> min-width:74px + .mv contain:none; the 560 px "pad 3" rule was overridden
  by the later 900 px rule -> re-asserted after it.
- M13 vs M14 (reversible, flag at checkpoint): Robot pitch tab + "Follow voice" are fully editable and saved, but the desc line says
  they're heard from the next build (tracker = M14). The 5 robot presets, the "Robots" first-open row/presets group, the vocoder
  live band bars from the vocoder itself and the "Preview dropouts" chip are M14. Vocoder scope bars = output spectrum per band
  while playing (real data), dim template when stopped. Tune scope = target notes only (voice trace needs the tracker).
- settings.js: editor.fxLfoSync (row "LFOs start synced to tempo"), hidden editor.fxStage / editor.fxLfo, fxModule list = A4 keys;
  tempo row relabelled. presets.js: a v1 preset whose drums were on carries note "drums removed" (kept when the file is rewritten) ->
  row "… · drums removed" + toast + INFO (D47). Close prompt (M9 gap): no slices + unsaved whole-file chain -> dirty 1 "whole",
  dialog "Export the whole file with its effects before closing?" (main/editor.js + preload dirty(n, whole)). D35: slicer.setForceFail
  (acceptance only) -> render.worker makes that stage throw; robot stage names in human text; showFailure maps robot.x -> Robot tab x.
- accept-editor.js: chips 10, Echo key 7, settings rows 11, new robotPhase (a4 ·): keys 2/0, Ring on by Enter on tab, Robot bypass,
  LFO picker -> ring.freq, ↗ + band/marker/∿1, preview through ring+LFO with marker moving, preview == export (robot slice),
  v1 drums preset (D47), forced Ring failure (D35/R22), whole-file close-prompt count, undo; log needs a4Stage/a4Lfo/a4Drums/a4Fail.
- Verified off-device (container, Chrome 153, stub preload -> real presets.js/slicer.js/render.worker/wav.js): A4 flow 41/41 at
  1100x660 and 1400x800, 40/41 at 820x480 (Delay "= ms" readout lives on the scope, which hides under 700 px by design);
  every stage renders inside the body at all three sizes, 0 strip overflow, 0 script errors; legacy/close-prompt/forced-failure/
  whole-file export through crush+LFO 14/14 (failure: slice 2 selected, Robot opens on Ring, ERROR "effect robot.ring, frame 0").
  Device VM: node --check on every changed file.
- NOT verified until Windows: Electron + real AudioWorklet with the new UI, CSP with tape-app://, Paper/Kammer themes, DPI.
- Originals of every changed file: _to_delete/m13s3-originals/.


## Session 13b (2026-11-28 22:46) — M13 step 2: robot stages + LFOs on stage targets
- Grant said "go" without the Windows run. Tried to run m13-run.cmd via computer use: Explorer is click-tier and the
  screenshot came back blank again (same as M4) -> can't launch .cmd myself. Read "go" as: keep building, gate pending.
- Built: lib/osc.mjs (PolyBLEP saw/square/pulse), lib/notes.mjs (mtof/ftom; scales in M14), stages/ring.mjs,
  crush.mjs, reson.mjs, vocoder.mjs (MAKEUP_DB per band count, calibrated 3 seeds × 6 s pink), voice.mjs (STFT 2048/256,
  latency 2048, cepstral envelope, formant via E(k/α)/E(k), ρ = 1 until M14), core BUILT + robot stages, pitch out0.
  LFO branches (mod.has() -> else M9 code): eq.0-9 (gain per sample, coeffs on the 32 grid, modulated band never
  skipped), chorus.rate/depth, flanger.rate/depth, echo.mix, delay.mix (process now takes t), pitch.st (forces PV;
  r per synthesis frame from the LFO at τ_k = out0 + aPos_k/s; output reads S through the piecewise frame map).
- DEVIATION from R8 (reversible, flag at checkpoint): cepstral lifter 3 ms, not 1 ms. 1 ms smoothed the envelope over
  ~1 kHz, so F1 700 / F2 1200 didn't move (+4 st measured ×1.68 = F2). 3 ms: +4 st ×1.306, −4 st ×0.789 (want ×1.26/
  ×0.794 ±5 %). Cost: voices with f0 > ~330 Hz may leak harmonics into the envelope — M14 can set the lifter from the track.
- Verified in the device VM (node 22): old vs new core 103/103 still identical after the LFO branches; m13-proof
  [B] 13/13 (incl. forced failures -> robot.ring/crush/reson/vocoder/formant/tune), [C] 15/15, [D] 10/10 (ring sidebands
  −12.0 dB, 440 −265 dB; square 3fc −9.6; crusher grid exact, holds 8 ±1, alias −21.8 dB, silence 0; reson 219.5/441.7/
  662.5 Hz, Hz mode 997.9; formant above; voice identity 0 error; vocoder −18 ±1 for 8/16/32 × 3 carriers, 54 peaks on
  D2 harmonics ≤ 0.84 %, band envelopes corr 0.925/0.909/0.959/0.918), [E] 7/7 (ring.freq LFO period 2000.0 ms,
  swing 79.6…502.4 Hz exact; pitch.st LFO 6.3 cents max; EQ band ±6.00 dB; everything on + 2 LFOs deterministic +
  block-split independent; Robot bypass == plain; CPU everything on 147 ms/audio s VM). [A] 10/12 as before (V8).
  Simulated worklet host vs render.worker: 19/19 bit-identical incl. 4 robot jobs.
- m13-gate now 34 jobs (20 M9 + 7 LFO/robot × synth/real); m13-run.cmd text updated (~5 min).
- Still NOT verified on Windows: everything above under Electron V8 + the real sandboxed AudioWorklet; CPU on wut-da-shop.

## Session 13 (2026-11-28 20:42) — M13 step 1: chain v2 + core gating + ModBus
- Built: shared/dsp/chain.mjs v2 (VERSION 2, ORDER with robot, ROBOT, TARGETS/TARGET_IDS (24, eq.0..eq.9, reson.tune ->
  reson.note|hz), LFO_NOTES, LFO_SEEDS, v1 migration R2 (drums.bpm -> tempo, DRUMS_REMOVED fix only if v1 drums.on),
  robot/lfo validate, key order = defaults() order, robotOn/lfoActive/targetLive/modulated, isNeutral R18, summary A4.14,
  noteName); shared/dsp/lib/mod.mjs ★ (ModBus: shapes + 1 ms analytic slew, counter hash random, closed-form phase
  τ·f/fs, sync = tempo/60 ÷ beats, depth/sum/clamp R15, has/offset/value); core.mjs (stageKeys R1 order + R3 gating +
  R18, 'voice' = Robot pitch + Formant, ERROR_STAGE robot.* (R22), mod + lup wired to every stage after build/setChain,
  opts.track, drums gone); stages/output.mjs (out.vol LFO branch, dB smoother as centre; unmodulated = M9 path);
  stages/delay.mjs (sync uses c.tempo).
- Kept the app working until step 3: fx-bar.mjs drums chip/Tap/Delay hint now read/write c.tempo (5 spots);
  accept-editor 'settings apply live' reads c.tempo. Drums chip still shows "soon" until the step 3 UI port.
- Tools: tools/m13-proof.mjs ★ ([A] 20 M9 jobs vs proof/m9-golden via the real render.worker, real file pinned to
  TAPE_2026-11-27_2038.wav; [B] chain v2; [C] LFO on out.vol), tools/m13-gate/main.js ★ (m9-gate harness, new core,
  M9 jobs also vs golden, + 3 LFO jobs × synth/real = 26 jobs), tools/m13-run.cmd ★ (m9-proof + m13-proof + m13-gate).
  m9-gate/lib.js: makeJobs({realFile, extra}) + exports SOUNDS. m9-proof: "newer TAPE" check uses VERSION + 1.
- proof/m9-golden/ = copy of proof/m9-gate/ (20 golden jobs + MD5SUMS) — the m9 gate wipes its own folder; never rerun
  m9-gate against these. M9 originals of every changed file: _to_delete/m9-originals/.
- Verified in the device VM (node 22, NOT Electron): old M9 core vs new core, same V8, 103/103 renders bit-identical
  (7 M9 chains + 4 built-ins × 3 synth sources × full / odd block splits / cold start); render.worker old vs new on
  jobs 3 + 8 identical. m13-proof 38/41: all of [B] 12/12 + [C] 15/15 pass; [A] 10/12 — jobs 3 + 8 (phase vocoder)
  WAV data == golden but floats differ = node 22 V8 vs Electron V8 transcendental ULPs (same as M9 session 8b).
  Simulated preview host (real fx-worklet.mjs, stubbed AudioWorklet globals, 128-frame quanta) vs real render.worker:
  15/15 jobs bit-identical incl. the 3 LFO jobs. m9-proof 29/29 on the new core.
- LFO proofs ([C]): per-sample value == formula (5e-7 dB), rate 500.000 ms, swing ±7.200 dB, sync 0.375 Hz, clamp
  −12…+12, 2 LFOs add, 4 shapes + slew ≤ 1 ms limit, random seeded (same seed identical, other seed differs,
  = 10.8·hash), block-split independent with limiter, seek bit-exact, phase through limiter latency, cost +2 ms/audio s.
- NOT verified until Windows: Electron V8 golden match for jobs 3/8/13–20, real AudioWorklet in the sandboxed
  renderer with chain v2 (m13-gate), TAPE launch with the patched fx-bar.
- NEXT: Grant double-clicks tools\m13-run.cmd -> "m13 ran" -> read proof\m13-proof.txt + m13-gate.txt.
  m13-proof RESULT PASS (A: 20/20 identical) = kill gate passed -> step 2. Any A FAIL -> stop and diagnose.

## Session 12 (2026-11-28 18:08) — M12 architecture addendum
- Read Grant's "Continue TAPE, M12" as approval of M11 (DESIGN.md §A4 + editor-robot-mockup.html) — logged in PLAN.md, flag at checkpoint.
- Delivered docs/M12-ARCH.md: R1–R22, chain v2 (robot block, lfo[2], top-level tempo; v1 migrates, "drums removed" only if
  v1 drums.on), LFO target table, data flow, file map (M13/M14 tagged), build order, proof plan, risks. Nothing built.
- Core calls: D38 order kept; Robot pitch + Formant = one STFT stage (voice.mjs, N 2048 hop 256, cepstral envelope,
  peak-locked shift); tracker = offline pYIN-lite (YIN candidates + Viterbi) in main, cached, ed:track IPC; tune curve
  precomputed from τ=0 (seek-proof); vocoder = IIR 4th-order bank; LFO clock τ = output frame (t − Lup), closed-form
  phase, stored per-LFO seed, per-sample eval (EQ on the 32 grid, spectral per frame); unmodulated = untouched M9 path.
- Golden files for the A3 regression already exist: proof/m9-gate/job1..20.wav (+ .f32).
- Unverified: CPU estimate (~220 ms/audio s everything on) — measured at the M13 gate; tracker on Grant's voice (M14 kill gate,
  needs a voice recording).

## Session 11 (2026-11-28 ~17:00) — M11 A4 design pass (design-engineer)
- Delivered: DESIGN.md §A4 (A4.1–A4.18, decisions D36–D48), design/editor-robot-mockup.html (A3 mockup + A4; 3rd switcher row
  = 23 A4 states), design/a4-renders/*.png (19 renders: 1100x660, 820x480, 125%, Paper).
- Core call (D36): the 6 robot stages = ONE "Robot" rack chip (6 pips) + stage tabs in its panel; Mod chip after the meter,
  outside the wire, key 0. Strip = 1 Pitch 2 Robot 3 EQ 4 808 Tone 5 Chorus 6 Flanger 7 Echo 8 Delay 9 Out | meter | 0 Mod.
- Other calls: Robot group switch = bypass all six (D37); stage order Robot pitch>Formant>Vocoder>Ring>Resonator>Bitcrusher
  (D38, M12 may reorder); LFO depth = ±half-range around set value (D40); 2 LFOs on one target add (D41); target shows
  hatched band + live marker + "∿1" badge, neutral colours (D42); Scale/Key = list bars (D43); strip meter hides <560 px
  (D44); short windows may scroll stage controls (D45); number keys renumbered to signal order (D46); drums-block presets
  load with toast + "drums removed" (D47); 5 robot preset chains in §A4.11 (D48). Tempo+Tap now in Delay (sync) + LFO sync.
- Verified: 44 A3+A4 states + 13 A1 states 0 script errors; keyboard script 26/26; fit measured 0 strip overflow at
  1100x660 (773 px bar) and 820x480 (493 px bar), every stage/mode + both LFO modes inside the body; contrast table all
  pass after fixing the LFO band (2.80 on Paper at 70% -> full text-3 4.95).
- Unverified: no audio (tracker/vocoder/scope drawings are formula sims); Windows DPI; CPU dropout threshold; D45 scroll
  fallback never triggered at 100% text.
- NEXT: Grant reviews/approves §A4 + mockup -> fresh session "Continue TAPE, M12" (docs/M12-ARCH.md: stages, tracker,
  vocoder, modulation routing incl. D40/D41 depth math + seeded random, file map).

## Session 10 (2026-11-28 15:25) — M9 step 4, Windows m9-run #1
- m9-proof 29/29, m9-gate 166/166, m5-proof 16/16. Editor acceptance TIMED OUT: every screenshot ed-01..25 + ed-13 themes taken
  (21:11:25), then no m5-accept.txt / done. Cause (code-read + node repro): accept-editor.js:88 called mark() with a boolean
  -> r.status.padEnd TypeError while building the report (after settings/presets were restored, so Grant's files are fine);
  main.js accept.run() had no .catch -> silent unhandled rejection, TAPE left open.
- Fixed: :88 mark -> pass; report uses String(status); main.js accept.run(...).catch -> log ERROR + shutdown. node --check OK.
- app.log (%LOCALAPPDATA%\TAPE\logs) not readable from here (folder access denied) — fx checks' PASS/FAIL still unknown.
- Run #2 (15:30): m9-proof 29/29, gate 166/166, m5-proof 16/16, accept 40/45. 5 FAILs, 4 harness + 1 UI:
  rename/export WAV = Grant's editor.lastFormat is mp3 -> harness sets 'wav' before opening (restored after);
  fxTempo '96' isn't a select option -> 95; fxLoaded regex didn't match the log format (where = editor.presets) -> fixed;
  layout 820x480 with effects: status-bar hint cut a keycap mid-word (kbd right=901) -> renderStatus now keeps whole
  hint segments only, dropping trailing ones until it fits (container Chrome check: 820 -> 1 segment, 0 overflow; 1100+ -> all 4).
- Run #3 (15:37-15:40): m9-proof 29/29, gate 166/166, m5-proof 16/16, accept 45/45 (44 s); ed-23 status bar verified clean.
- 16:27 A4 robot voice modulator APPROVED (PLAN.md §A4): 6 robot stages + 2 LFOs + 5 presets; drum machine dropped.
- 16:56 Grant listening pass: no issues reported -> M9 DONE.
- M9 CHECKPOINT: built = effects bar (pitch/speed, 10-band EQ, 808 Tone, chorus, flanger, echo, delay, limiter, Original/
  Effects A/B, presets incl. 4 built-ins, export with effects + whole file, Settings › Effects, logging). Proven on Windows:
  29/29 + 166/166 + 16/16 + 45/45, preview == export byte-identical.
  Assumed (reversible, unchallenged): Telephone = EQ only; echo/delay scopes on 60 dB scale; bar "first open" state per
  editor session; status-bar hint drops trailing segments at narrow widths.
  Gaps carried into M13 (not fixed in M9): close prompt ignores an unsaved whole-file chain; render-failure path (D35) never
  forced in a proof; Electron 38 has no playbackStats -> device glitches "not reported" (slow-quanta check only);
  Drums chip ("soon") still in the bar until M13 removes it.
- NEXT: fresh session "Continue TAPE, M11" -> design-engineer: DESIGN.md §A4 + mockup (PLAN.md §A4).

## Session 9 (2026-11-28 ~11:00-12:30) — M9 build order step 3
- New: shared/dsp/builtins.mjs (D29 Telephone / Slowed + boom / Wide chorus / Dub echo, built on defaults(settings));
  main/presets.js (presets.json v1, atomic write, broken -> presets.broken.json (-02 rule) + WARNING, save/replace/delete/
  restore, names unique incl. built-ins); renderer/fx/fx-bar.mjs (bar UI ported from editor-fx-mockup A3 block onto the real
  chain JSON + engine transport) and renderer/fx/fx.css (mockup A3 CSS, .row -> .fxrow).
- fx-worklet/fx-engine reworked to "programs": contiguous source segments (slices with their chain, gaps dry), one feed,
  loop = Play slice while tuning (D24); E13 Original/Effects = dry FIFO aligned to the wet output, 10 ms crossfade; speed ≠ 1 ->
  worklet asks for a re-seek; live chain edits (E15) incl. neutral<->wet mid-slice; JIT warm-up queue per stage set;
  AnalyserNode for the EQ spectrum; device lost -> engine_lost. playSlice() kept (gate API unchanged).
- main/editor.js: tape-app:// + tape-media:// registered in ONE registerSchemesAsPrivileged call (tape-media corsEnabled + ACAO),
  file info carries blockAlign/dataOffset, presets IPC, ed:cancelExport (Atomics). slicer.js: neutral -> writeSlice (E5),
  else render.worker; whole file {base}_FX.{ext} (D28); render progress pct; render_failed {stage, frame} -> human + details;
  A3.13 INFO chain summary + render ms per slice.
- renderer editor.js: playback through the engine (<audio> only as fallback when the engine can't run); playhead =
  worklet srcFrame + (ctx.currentTime − ctxT − outputLatency) × speed; seeks restart the engine (E14); undo carries chains
  (r.fx per slice, S.fileFx); export label "· N with effects", whole-file Name row + Cancel, D34 lock, D35 select failed
  slice + open the failing effect; status "→ x s at 0.85×"; fx markers; Effects group in the shortcuts sheet;
  T.fxBase (harness only) for the module base.
- Settings › Editor › Effects (A3.12): fxShowOnOpen, fxLoop, fxLimiter, fxCeiling, fxTempo, fxDelaySync + Open presets
  folder; hidden fxOpen/fxBody/fxModule. Recorder preload openPresets -> main shell:openPresets.
- A1 820x480 fix: .list min-height 96 was overridden by a later min-height:0 -> panel rows minmax(96px,1fr), short panel
  puts name/start/end on one row and hides the nudge buttons (keys still nudge). Measured: 2 whole rows, no overlap.
- Choices (Claude, reversible): Drums chip present but "soon" (M10) — its panel holds Tempo + Tap only (Delay sync uses it);
  Telephone built-in = EQ only (808 Tone with Sub 0 is skipped by E4, so its drive did nothing); echo/delay scopes on a
  60 dB scale so every repeat is visible; "first open" state = per editor session until a chip/preset is picked.
- Fixed vs mockup: presets popover with the "unreadable" banner collapsed the Save row (3-row grid, 4 children).
- Off-device harness (~/harness in the container: http server using the real wav/slicer/render.worker/presets modules +
  stub preload; Chrome 153): UI flow 39/39 (keys 1-9/Enter/Shift/Ctrl, typed range rule, Del inside bar, undo, presets
  save/dupe/replace/load/delete+undo/broken, Suggest -> per-slice chains, export label + markers, loop, B crossfade,
  whole-file export); preview == export byte-identical through the editor's real export path for echo+eq+chorus+vol and
  pitch −2 st/speed 0.85+808+flanger+delay; Original on a wet slice == source bytes; neutral slice md5 == A1 copy;
  every stage worklet-program == in-page SliceRenderer; clipping chip + WARNING + Turn on limiter; engine-lost state +
  Try again; 0 CSP violations. 19 files committed, md5 19/19 verified on device.
- accept-editor.js: playback check now via the engine; Tab-order list includes the bar; settings rows 10; new
  effectsPhase (13 "fx ·" checks, screenshots ed-20..25, preview==export by SHA-256 on the written files, whole-file
  export, presets.json backed up + restored). m5-run timeout 480 s; m9-run.cmd [3/3] calls m5-run (TAPE_NOPAUSE).
- Not done / gaps: close prompt doesn't count a whole-file chain (only the unsaved dot); render-failure path (D35) not
  forced in any proof yet; real Windows DPI/fonts and device output latency only checked at step 4.

## Session 8c (2026-11-28 10:43) — Windows m9-run
- m9-proof 29/29 (CPU every stage on 75 ms per audio s), m9-gate 166/166: all 20 jobs bit-identical, 0 underruns,
  real WAV every-stage-on export 96 ms per audio s. Steps 1+2 CLOSED.

## Session 8b (2026-11-27 ~22:20-23:00) — M9 build order step 2: every stage built
- Gate 22:17 on Windows: PASS 62/62 (spike). Then built: lib/{fft,biquad,resample,delayline}.mjs; stages/{pitch,eq,tone808,
  chorus,flanger,echo,delay}.mjs; output.mjs gained the E17 limiter; core.mjs: pitch path (stage pulls its own source),
  outFramesFor (÷ speed), update()==false rebuilds a stage, start (seek, E14), stage time index t.
- Choices (Claude, reversible): chorus base 20 ms ±6 ms swing, voices phase-spread, R +90°; flanger 0.1–5 ms, R +90°;
  echo g so last repeat −36 dB under the first (tap1 = mix), cascaded LP; delay ping-pong = mono sum into L, each repeat ×fb;
  808: fast/slow env detector (−40 dBFS, 60 ms refractory), vel = env×2, amp Sub×0.6, −60 dB at Boom, punch 3 ms drop,
  drive tanh(kv)/k^0.7 on <120 Hz + sub; PV: N 2048, Hs 512, Hann², identity locking, flux>0.4 phase reset;
  limiter: 8× detection (±16 taps), need-min spans ±16 samples, box = look-ahead, target 0.1 dB under ceiling, latency 104 @48k.
- Limiter iterations: 4×/12-tap detector overshot +0.47 dB on pink noise near Nyquist -> 8×/32-tap + 0.1 dB margin -> −0.965 dBTP.
- Worklet: JIT warm-up once per stage set (0.5 s of noise, 256 frames/quantum while silent; engine waits for 'warm'),
  because the first PV play had 14 ms quanta; warm-up done synchronously on 'load' caused device glitches (measured) -> spread.
  Headroom check uses AudioContext.playbackStats underrunEvents (present in Chromium) + slow-quanta (Date.now).
- Proofs: tools/m9-proof.mjs 29/29 in container AND on device VM node 22 (CPU every stage on: 74 ms per audio s on the VM).
  Container precheck (Chrome 153 vs node 22, different V8s) 97/97: non-PV chains bit-identical; PV chains differ ≤ −162 dB
  (transcendental ULPs between V8 versions) — Electron = one V8, expected bit-identical; Windows gate decides.
- tools/m9-run.cmd = m9-proof (ELECTRON_RUN_AS_NODE) + gate (20 jobs incl. 6 stage chains on synth48 + real WAV).
  Committed as .new + md5 + mv (21 files, 0 mismatches). prng.mjs held back until M10 (drums).

## Session 8 (2026-11-27 ~22:00) — M9 gate spike (build order 1)
- Built (new files only, nothing existing changed): app/src/shared/dsp/{chain,pcm,core}.mjs, lib/smooth.mjs, stages/output.mjs;
  app/src/renderer/fx/{fx-worklet,fx-engine}.mjs; app/src/main/audio/render.worker.mjs; app/src/main/appscheme.js (tape-app://);
  tools/m9-gate/{main.js,lib.js,gate.js,gate.html,gate-preload.js} + tools/m9-gate.cmd. md5 15/15 verified on device after commit.
- chain.mjs is the full v1 schema (validate/defaults/isNeutral/summary/hash/outSeconds), not just volume.
- core: D19 stage keys, E4 identity skip, E6 latency comp, E7 no tails, E8 fades. Only 'out' (volume, 20 ms smoother) is built;
  any other on-stage or limiter-on throws CoreError(stage) "isn't built yet" (no silent no-op). pcm.mjs = the ONE int<->float
  conversion both hosts use.
- Gate = standalone electron.exe tools\m9-gate\main.js (TAPE can stay open): sandboxed+contextIsolated window with the editor's
  planned CSP (script-src 'self' tape-app:, connect-src tape-media: tape-app:), muted, 8 jobs = 3 synth sources (48k/16 st,
  44.1k/24 mono, 48k/32f st) + Grant's longest audible TAPE WAV (read-only, md5 checked) x vol +3.5 / -12 dB, 4 s slices.
  Checks: allowlist, engine loads over tape-app, forbidden fetch, worklet runs core, per job: export render, preview frames +
  underruns, float bit-identical, encoded file == preview, format = source, determinism, gain +-0.1 dB, CSP clean.
- Off-device pre-check (container Chrome 153 headless over http, node 22 worker): RESULT PASS 43/43, all floats bit-identical,
  0 underruns, worker ~10 ms per audio s. Negative control: a 1e-7 nudge is caught (1 sample differs, -139.9 dB).
  NOT verified until the Windows run: tape-app:// + worklet in a sandboxed Electron renderer, CORS on custom schemes, Electron V8.
- Learned for M9 step 3: editor's tape-media:// needs corsEnabled + Access-Control-Allow-Origin for fetch() (gate has its own copy).

## Session 7 (2026-11-27 ~21:35) — M8 architecture
- docs/M8-ARCH.md: decisions E1-E21, data flow, chain JSON v1, presets.json, file map (M9/M10 tagged), build order, proof table, risks.
- Core call: one host-agnostic ES-module DSP core (app/src/shared/dsp) run in an AudioWorklet (preview) and a Node
  worker_thread (export); proof taps the worklet output vs the worker render (bit-identical target).
- Forks for Grant: E7 no tails (echo/delay cut at slice end) vs ring-out; Settings "Restore built-in presets" row is
  redundant if built-ins live in code (proposed: drop it).
- Verified on device VM: node v22 present (worker-side proofs can run here); Electron 38.8.6; editor renderer sandboxed,
  CSP script-src 'self' -> needs tape-app: (E12). Nothing built.

## Session 6 (2026-11-27 ~20:55) — M7 design pass
- Delivered design/DESIGN.md §A3 (A3.1-A3.17, D19-D35) + design/editor-fx-mockup.html (A1 editor + bar; 2nd switcher
  row = 22 A3 states). Both md5-checked on device after commit. Mockup = editor-mockup.html + appended CSS/JS (A1 untouched).
- Core decision: bar = signal path (fixed order Pitch>EQ>808 Tone>Chorus>Flanger>Echo>Delay>+Drums>Output), chips 1-9,
  per-effect scopes, Original/Effects A/B, collapsed = head+strip (never hidden), neutral chain = true bypass (limiter skipped).
- Reversible picks to confirm with Grant: Loop on by default (D24), whole-file name {source}_FX.ext (D28),
  4 built-in presets Telephone/Slowed + boom/Wide chorus/Dub echo (D29), pitch/speed quick-pick values (D32).
- Rendered (container Chrome + bundled fonts): 1100x660, 820x480, 125%, Graphite/Paper/Kammer; keyboard verified by
  playwright script (tab order, 1-9, Enter power, value steps/typing/range error, Del ignored in bar, B/F/L/P, EQ + undo,
  drum grid, presets, per-slice independence, Space plays from a control). No audio in mockup (meter simulated).
- Pre-existing A1 bug spotted (not fixed): at 820x480 slice list shows ~1.5 rows and the detail overlaps row 2.
  Fix during M9 when editor.css is touched.

## Session 5 (2026-11-18 ~16:20) — M6 ship
- Docs written: README.md, ARCHITECTURE.md, CHANGELOG.md, KNOWN_ISSUES.md (md5 checked after commit).
- Docstrings: 67 one-line doc comments added to every public/exported fn lacking one (39 JS, 28 C#). Comment-only;
  node --check clean on all main/*.js. C# compiles on next build (m6-run -> m4-accept rebuilds).
- Version 1.0.0: app/package.json, Tape.Capture.csproj, Program.cs Version const. Protocol stays v0.4. [Claude, reversible]
- tools/m6-ship.ps1 (NOT parse-tested, no PowerShell here): checks both TAPE.lnk (wscript target, TAPE.vbs arg, icon file
  exists); launches MY AI APPS\TAPE.lnk via Start-Process twice; per launch from app.log session lines: splash <=500 ms,
  >=3 startup steps, startup done, renderer ready, 2 shortcuts written, no ERROR/CRITICAL; quits via TAPE.vbs --quit;
  no electron/tape-capture left within 25 s; 'shutdown complete'; two distinct sessions. -> proof\m6-ship.txt.
- tools/m6-run.cmd: close TAPE -> m6-ship.ps1 -> m4-accept.cmd -> m5-run.cmd -> proof\m6-summary.txt (RESULT lines).
  m4-accept.cmd + m5-run.cmd pauses now skip when TAPE_NOPAUSE is set (standalone behavior unchanged).
- 16:29 m6-run #1: build EXIT 0/0 (1.0.0 + doc comments compile). m6-ship PASS 21/21 (both shortcuts OK; launches from
  MY AI APPS\TAPE.lnk: splash 39/34 ms, startup 1.6 s, window 2.2 s after click, log clean, gone 1.2 s after quit, 2 sessions).
  m5-proof 16/16, m5-accept 26/26. m4-accept FAIL 17/18: settings-panel "19 rows for 23 user settings; missing
  editor.lastFormat/panelWidth/panelOpen/bounds" = M4 harness hardcoded its internal-key list before M5 added hidden editor
  keys. App is right (19 user settings = 19 rows). Fix: settings.userKeys() (schema !hidden), accept.js uses it. Verified
  in VM: userKeys() returns 19. Needs m4-accept rerun.
- 16:32 m4-accept rerun: PASS 18/18 (settings-panel 19 rows for 19 user settings). Screens reviewed this session:
  p2-main-after-restart (recorder, Chrome Playing, meters, Last + Edit) and ed-04-slices (editor, 2 suggested slices,
  rename, WAV/MP3, edge-fade note) match DESIGN.md. M6 CLOSED.
- Cleanup: _to_delete/ and design/_to_delete/ deleted with Grant's delete permission (8 superseded files).

## Session 4 (2026-11-18 ~15:20-16:00) — M5 build
- 16:17 Grant manual pass: PASS (open, Suggest, click-preview, rename, export, play files, close prompt). M5 CLOSED.
- 16:15 m5-run #3: m5-proof PASS 16/16, m5-accept PASS 26/26 (tab order fixed, session 6add3e). Automated M5 proof complete.
- 16:06 m5-run #2: m5-proof PASS 16/16; m5-accept 25/26 (click to preview, slices kept, folder wording, themes, settings rows,
  log all PASS). FAIL tab order: blur of End field rebuilt the detail -> the button focus moved to was destroyed -> <body>.
  Fixed (renderDetail never rebuilds while focus is inside it for the same slice; refreshDetailValues updates label/preview).
  Verified in Chrome: Tab order now exactly DESIGN §A1.10. Windows confirmation = next m5-run (expect 26/26).
- 15:57 Grant asked: click a slice to preview it. Built (editor.js clickPreview, setting editor.clickToPlay, DESIGN D18);
  accept gained 'click to preview'. Needs m5-run #2.
- 15:53 m5-run #1: m5-proof PASS 16/16 on Windows (MP3 via helper: slices decode within 31-41 ms). m5-accept 17/18:
  harness crashed at tab-order — slices were dropped when switching files after an export (stash kept only unexported).
  Fixed: per-file session cache keeps slices always (toast only if unexported); harness asserts 'slices kept on re-open'.
  Screenshot review: folder-error details doubled the code ("ENOENT: ENOENT") -> fixed; missing folder now says
  "TAPE can't find that folder…" instead of "Windows won't let TAPE write there". Re-run m5-run.cmd.
- Built per docs/M5-ARCH.md; deviations in its "As built" section. M4 originals of changed files: _to_delete/m4-originals/.
- Verified here (Linux VM / container, not Windows):
  - m5-proof on Grant's real TAPE_2026-11-18_1455.wav (20.008 s; 1138.wav is no longer in Desktop\sounds): 14/15 PASS,
    MP3 SKIP (needs tape-capture.exe). Suggest -> [0-8.92],[15.13-20.008]; frames exact; bytes between fades identical;
    fades 0 at edges; -02 on collision; folder error; original md5 unchanged.
  - Editor UI rendered in Chrome (Playwright) with a stub preload: opened, Suggest, rename, drag-create, undo, export done /
    partial / folder error, library, open error, paper+kammer, 820x480 compact rule; no console errors. Screens match mockup.
  - Fixed in that pass: editor.css lost the mockup's `*{box-sizing}` + body color (text near-black, panel overflow).
- NOT verified (Windows/Electron only): tape-media:// playback + Range, worker in Electron main, helper encode/decode
  routing, close prompt dialogs, drag-drop path (webUtils), Ctrl+E from the recorder, real DPI/snap.
- m5-proof + accept pick: 1138.wav if present, else the longest AUDIBLE TAPE WAV in the save folder (1409.wav is silent).

## Session 3 (2026-11-18 afternoon)
- 14:58 m4-accept RESULT: PASS 16/16 (proof/m4-accept.txt), settings restored exactly, captures at 150% DPI.
  Visual review of proof/accept/*.png found 4 defects the checks missed -> fixed in renderer/styles.css (app-shell block):
  (1) long save path widened the grid column -> MP3/folder/"Show in folder" clipped: .win grid minmax(0,1fr) + children min-width 0
  (2) native light scrollbars on dark themes -> themed ::-webkit-scrollbar + color-scheme per theme
  (3) shell scrollable by scrollIntoView/focus (titlebar shifted, closed Shortcuts sheet peeked) -> overflow:clip, closed sheets visibility:hidden
  (4) Show-details log box 1 line + sideways scroll -> pre-wrap, max-height 128
  Harness gained a 'layout' check (nothing past right edge, titlebar top=0) at 5 points.
- 15:03 m4-accept re-run: RESULT PASS 17/17 incl. layout; screenshots re-checked: no overflow, themed scrollbars,
  no shell scroll, sheet hidden. Last fix (NOT yet run): logTail drops meter "level" lines so Show details shows the cause.
- 15:04 Grant asked for an easy launcher -> 'Start TAPE.vbs' at project root (runs tools\TAPE.vbs, no console) +
  main.js ensureShortcuts(): shell.writeShortcutLink -> MY AI APPS\TAPE.lnk and TAPE\TAPE.lnk (wscript + TAPE.vbs,
  custom .ico if set else app\assets\icon.ico, AUMID com.dawunderkammer.tape), every launch + on icon change.
  M6 shortcut pulled forward. UNVERIFIED until first launch: check app.log for 'shortcut written'.
- 15:07 Grant: after maximize -> restore the waveform area doesn't shrink. Cause: canvas intrinsic size (pixel buffer,
  window x 1.5 DPI) vs 1fr=minmax(auto,1fr) in .canvas-wrap columns and .win rows. Fix in styles.css block 6:
  minmax(0,1fr) + canvas contain:size. accept.js gained 'resize' check (maximize/unmaximize, canvas back to same size).
  M5 editor must keep canvases position:absolute (mockup already does).
- 15:09 m4-accept PASS 18/18 incl. resize (canvas 559x156 -> max 3347x1207 -> restored 559x156; screen is 5121x2088 @150%).
  Shortcuts written to MY AI APPS\TAPE.lnk + TAPE\TAPE.lnk. Bug: phase 2 wrote icon=custom then harness deleted the ico
  -> blank shortcut icon until next launch. Fixed: ensureShortcuts uses icon.current() rule (custom.png must exist). NOT yet run.
- M4 status: PARTIAL until Grant's manual window checks (snap, drag-to-edge, dbl-click maximize, other monitor);
  re-verify Show-details excerpt on next launch.
- Computer use still can't resolve TAPE (unpackaged electron, not "installed") -> app now proves itself:
  app/src/main/accept.js, inert unless --accept=1|2. Drives real DOM, capturePage screenshots -> proof\accept\,
  report proof\m4-accept.txt. Phase 1: splash shots per step, keyboard Tab focus + shortcuts, settings audit
  (every key has row/label/desc/control/reset), one setting per category via real controls (name pattern, 44.1 kHz,
  kammer theme, keep-on-top, log debug) + 3 s record proving name+rate in the WAV header, Copy Diagnostics
  (clipboard restored), custom icon apply then delete custom.png, real error = folder C:\Windows\System32\TAPE-accept-test.
  Phase 2: fresh launch -> persistence, icon fallback at boot, log traceability across both sessions, then restores
  Grant's settings.json from proof\accept\settings.backup.json (settings.freeze() blocks later writes).
- tools\m4-accept.cmd: closes TAPE gracefully, rebuilds helper, runs both phases via TAPE.vbs (now forwards args).
- 14:07 first m4-accept run: BUILD FAILED, cause = build\tape-capture.exe locked (TAPE session 9777d5 from 13:07 still
  running; CloseMainWindow did nothing). Code compiled fine. Fix: TAPE.vbs --quit -> second-instance shuts the running
  TAPE down cleanly (main.js QUIT_ARG); tools\close-tape.ps1 waits 20 s, force-closes TAPE electron/tape-capture by
  ExecutablePath/CommandLine, then proves the exe is unlocked ("HELPER FILE FREE") before building. Log:
  proof\m4-accept-close.log. close-tape.ps1 NOT parse-tested (no PowerShell in VM/container).
- FIX logger.js caller(): anonymous frames in paths with spaces logged as "helper.C:\Users\grant\Desktop\MY:37".
- FIX helper human text leaked paths/exception text (folder_unwritable, save_failed). Friendly() now returns
  sentences only; path + exception go to detail/log. New NotWritableException. Needs rebuild (m4-accept.cmd does it).
- Manual-only acceptance items left: snap / drag-to-edge / dbl-click maximize / multi-monitor DPI.
- M5 design (session 3): editor = 2nd window, docked slices panel (no shell overrule), three-tier waveform ink
  (selected slice = accent, other slices = text-2, unsliced = new --wave-ink), Suggest card lives IN the panel
  (popover hid its own preview), slices never overlap, session undo 200, slices folder always under TAPE save folder,
  Suggest pads 50/200 ms. Decisions D9-D16. Recorder delta: titlebar Edit (Ctrl+E), footer Edit, Settings > Editor > Edge fades.
  Forks ANSWERED 13:52 -> PLAN A2: per-slice rename; save next to the original with SLICE in the name
  ({source}_SLICE_{NN}[_{name}].ext, name appended = Claude's reversible pick). Mockup + DESIGN.md rev 2. Still awaiting mockup approval.
- design/_to_delete/DESIGN-A1.md = duplicate of the appended section (rm not permitted); Grant can delete.

## M4 — what was built (2026-11-18, unverified until m4-run.cmd runs)
- Helper v0.4 (protocol docs/PROTOCOL.md v0.4): MediaFoundation.cs (MP3 encode via Sink Writer, decode via
  Source Reader, raw vtable calls), monitor mode (live waveform before Record), rate 44.1/48 + 16/24-bit
  (24-bit captured as float32), kbps 128-320, name pattern, source-exit auto-save, retry_save/discard_pending,
  encode/decode cmds for M5, app-standards log format + 5MBx5 rotation + --session/--log-level
- Probe: --format/--rate/--bits/--kbps/--cancel/--append; MP3 verified by helper decode. tools\m4-proof.cmd = 4 runs
  (A WAV 48/16, B MP3 320, C MP3+cancel keeps WAV, D WAV 44.1/24)
- app/ (Electron ^38): main.js (splash->helper->browsers->window, single instance, close/shutdown, IPC),
  helper.js (bridge, crash restart x3/min), settings.js (%LOCALAPPDATA%\TAPE\settings.json, validated),
  logger.js (app.log, same line format), icon.js (custom icon by copy + PNG-frame ICO), preload.js,
  renderer index.html/styles.css (CSS ported verbatim from mockup)/app.js/splash.html/splash.js
- tools: setup-app.cmd (npm install), TAPE.vbs (no-console launcher), m4-run.cmd (all-in-one)
- 12:58 Grant OK'd all 4 M4 deviations/fork below (picker, Sample rate label, error overlay, Choose-folder one-off)
- Fork taken: browser picker shows ALL running roots with Playing/Silent pill; auto-follows the
  playing Chrome root until Grant picks one manually
- Deviations to flag: "WAV sample rate" row relabeled "Sample rate" (applies to MP3 too); added generic error overlay
  (helper crash, activate failed...); Choose folder on save-failure saves that one file there, setting unchanged
- device_commit_files adds C2PA metadata to images/SVG -> md5 differs from container copy; content is fine (not stale)
- Computer use: Explorer is click-only and screenshots came back blank (both monitors) -> can't self-launch .cmd

## Read first
- PLAN.md — scope, milestones, done-criteria, Decisions log
- design/DESIGN.md — tokens, components, states, decision log (UI law for M4)
- design/tape-mockup.html — approved clickable mockup

## Locked
- Stack C: Electron UI + C# single-file capture helper (tape-capture.exe)
  .NET 10 (only SDK/runtime on machine; .NET 8 would need downloads) [Claude, reversible]
- Capture: WASAPI process loopback, include process tree, root browser PID
  (chrome.exe whose parent is not chrome.exe). Fixed 48 kHz / 16-bit stereo.
- Silence: pad gaps from wall clock so file duration == real time
- MP3: record to temp WAV in %LOCALAPPDATA%\TAPE\tmp, encode on Stop via
  Media Foundation at 320 kbps; Cancel keeps WAV
- Output default: C:\Users\grant\Desktop\sounds, TAPE_{date}_{time}.ext,
  -02 suffix on collision
- Helper <-> Electron contract: JSON lines over stdio
  (cmds: list_browsers, start{pid,format,path}, stop, cancel_encode;
   events: browsers, level{l,r}, state, progress, saved, error{code,human,detail})
- Fonts Inter + JetBrains Mono bundled; amber accent; themes Graphite/Paper/Kammer

## M3 result — PASS (proof/m3-proof.txt, proof/build.log)
- Run 11:38: Chrome root 48340 (auto-picked, audio=true), YouTube on 10 s play / 8 s pause
  loop, probe tone 997 Hz @ -24 dBFS from tape-probe.exe (the "other app")
- File Desktop\sounds\TAPE_2026-11-18_1138.wav: 48k/16/2, 30.033 s == helper wall 30.033 s
  (probe wall 30.030); audio s 5-15 and 23-30 (~-15 dBFS RMS), silence s 0-4 and 16-22
  (pause windows); tone never dominates (-53..-101 dBFS in audible s vs -24 if leaked)
- Found: process loopback keeps delivering silence packets while target is quiet
  (captured 30.02 s, padded 0.013 s) -> wall-clock padding is a safety net, keep it
- Found: Chrome can have 2+ root processes (Grant has 43556 + 48340). Picking the wrong
  root = silent file. Fix: browsers list carries audio=true/false from Windows audio
  sessions (AudioSessions.cs), ancestor walk any exe; playing root sorted first = default.
  UI must show/select by this, not by "first Chrome".
- Added cmd list_sessions (diagnostic: pid + ancestor chain of every active audio session)
- Probe: --pid N override, retries list_browsers until an audible root appears

## Working notes
- 13:22 m4-run PASS A-D (proof/m4-proof.txt); TAPE opened. Low level = source volume (YouTube/Chrome mixer); Grant: fine, no normalize.
  Remaining M4: app-standards acceptance pass + checkpoint. Then M5 editor (design pass + mockup first).
- 13:05 M4 run: helper build OK + m3 WAV regression PASS; UI setup failed: Electron extract-zip stops after 1 file
  (dist=locales\sr.pak). setup-app.cmd now unzips the cached zip with Windows tar. Awaiting re-run.
- device_commit_files to an EXISTING path writes the old copy (seen 3x). Workaround that works: commit to a NEW
  file name, md5 it, then mv over (device_bash). design/_to_delete/ holds superseded copies (rm not permitted).
- Edit files on the device directly (device_bash). device_commit_files delivered stale
  copies twice this session.
- Run path: Grant double-clicks tools\m3-run.cmd (build + probe). No Windows shell reachable
  for Claude; Chrome extension works for driving YouTube (cycle via setInterval).
- AppData log: %LOCALAPPDATA%\TAPE\logs\capture.log

## M3 — original checklist (DONE)
1. Scaffold src/Tape.Capture (C# .NET 8, NAudio) + src/Tape.Probe console harness
2. Build on wut-da-shop (Windows) — needs computer use / Windows terminal;
   device_bash is a Linux VM and cannot run the Windows exe
3. Proof run: YouTube in Chrome + another app playing (e.g. Spotify);
   record 30 s -> Desktop\sounds WAV; confirm duration ~30 s, Chrome audio only,
   pause video mid-run to test silence padding. Paste command + real output.
4. Checkpoint to Grant: what's built, assumed, any fork

## Open assumptions
- Chrome default target; MP3 320 kbps CBR
- NAudio process-loopback API to be confirmed in M3; fallback = direct
  ActivateAudioInterfaceAsync P/Invoke
