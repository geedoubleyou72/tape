# M12 — Robot voice modulator (A4): architecture addendum + file map

Status: APPROVED 2026-11-28 18:46 (Grant, as written). Nothing built yet.
Inputs: PLAN.md §A4 (approved 16:27), design/DESIGN.md §A4 (M11, approved by "Continue TAPE, M12"), docs/M8-ARCH.md (as built
through M9), app/src/shared/dsp/* as built. Electron 38.8.6 (one V8). No new npm packages, no helper changes.

## What carries over unchanged
**One DSP core, two hosts** (M8 rule). Every new stage, the LFOs and the pitch tracker are host-agnostic ES modules in
`app/src/shared/dsp/`. Preview = AudioWorklet, Save = Node worker, same chain JSON, same V8 → bit-identical is still the
target and the kill criterion. E4 identity skip, E5 neutral bypass, E6 latency compensation, E7 no tails, E8 fades,
E14 cold start after a mid-slice seek, E15 whole-chain updates all apply to the new stages as written.

## Decisions (Claude, reversible unless noted)
| # | Decision | Rejected | Why |
|---|---|---|---|
| R1 | **Stage order (D38 kept):** Pitch → Robot pitch → Formant → Vocoder → Ring → Resonator → Bitcrusher → EQ → 808 Tone → Chorus → Flanger → Echo → Delay → Out. Robot pitch + Formant run as ONE stage file (`voice`) on one STFT | Separate STFTs per stage | They're adjacent and both need the spectral envelope; sharing the STFT halves their cost and latency |
| R2 | **Chain JSON v2** (below). v1 chains migrate in `validate()`: `drums.bpm` → `tempo`, drums block dropped, fix `drums removed` logged **only when v1 `drums.on` was true** (otherwise nothing audible is lost, so no toast) | Toast on every v1 load | D47 says "Grant should know why a preset sounds different" — a dropped *off* block doesn't change the sound |
| R3 | **Robot group switch** = `robot.on` (default true = not bypassed). A robot stage is heard only if `robot.on && stage.on`. Bypass keeps every setting (D37) | Separate bypass flag per stage | One flag, one rule in `stageKeys` and `isNeutral` |
| R4 | **Pitch tracker = offline analysis pass, pYIN-lite:** mono mix → DC/HP 60 Hz/LP 1.2 kHz (analysis only) → YIN CMNDF via FFT, window ≈ 43 ms (2048 @ 48 k), hop 256 → up to 8 candidates per hop (local minima, parabolic) with pYIN threshold weights → Viterbi over 10-cent bins 55–1000 Hz + unvoiced state, max ±1 semitone per hop. Output per hop: f0 (0 = unvoiced) + confidence | Causal realtime YIN in the worklet · plain autocorrelation · CREPE-style model | Offline = whole-slice look-ahead, so Viterbi can kill octave jumps and warble (the A4 kill-criterion risk). No model file (network off). Pure function of the source bytes → identical in both hosts |
| R5 | **Track lives in main, keyed by (file path, size, mtime, slice start/end frames, TRACK_V)**, LRU 32. Preview: fx-engine asks `ed:track` when a chain first needs it (Robot pitch on, or Vocoder Follow voice), shows the A4.9 loading state, posts the Float32 track to the worklet. Export: slicer gets the same cached track (or computes it) before rendering | Track computed in the renderer · inside the worklet | Main already reads the source (incl. the decoded temp WAV for MP3); export needs it anyway; one cache serves both |
| R6 | **Track mapping, no second pass:** the stage at output frame τ reads source frame τ·speed; input pitch = f0 × 2^(st/12) × speed (st = Pitch stage, modulated value if an LFO drives it) | Re-track the Pitch stage's output | Tracker stays on the clean source (D38's reason); one analysis serves every Pitch/speed setting |
| R7 | **Robot pitch target = a precomputed tune curve** (`lib/tunecurve.mjs`): per 256-frame output hop over the whole slice: inSemis, outSemis, voiced. Monotone: note, Strength scales the correction, Glide = one-pole on the target. Hard tune: nearest note of key+scale with 15-cent hysteresis, Speed = one-pole (0 = instant). Unvoiced → correction eases to 0 in 20 ms (passes through as it is, A4.9). Built from τ = 0 every time, so it's seek-proof; rebuilt on chain change (≈ 1 ms per minute of audio) | Per-hop recursion inside the stage | Seeks and preview == export stay exact; Vocoder Follow voice reads the same curve |
| R8 | **Voice engine (Robot pitch + Formant)** = STFT N 2048, hop 256 (overlap 8), Hann/Hann. Per frame: cepstral envelope E (mono mix, lifter 1.0 ms), flat = X / E, peak-locked pitch shift of flat by ρ = 2^((out−in)/12) (Laroche–Dolson: peak regions moved whole, per-peak phase advance), × E(k/α) with α = 2^(formant/12). Latency 2048 | TD-PSOLA · reuse the A3 PV + resampler | PSOLA needs pitch marks that the A3 PV output no longer matches (Pitch st ≠ 0); the A3 path can't change ratio per frame with formants held. Fallback if the listening pass hears phasiness: PSOLA when Pitch st = 0 (M14) |
| R9 | **Vocoder = IIR channel vocoder:** 8–32 bands log-spaced 100 Hz – min(8 kHz, 0.4 fs), each band two cascaded RBJ band-pass (4th order, bandwidth = band spacing) on modulator (mono mix) and carrier; envelope = squared → attack/release one-pole → √; out_k = carrierBand_k × modEnv_k ÷ max(carEnv_k, 1e-4); Sibilance = 2nd-order HP 5 kHz of the modulator × amount; output mono to both channels, Mix per channel; fixed make-up gain calibrated in M13 (pink noise −18 dBFS in → −18 ± 1 out) | FFT vocoder | No latency, the classic sound, per-sample deterministic. Cost ≈ 128 biquads/sample at 32 bands — measured in M13 |
| R10 | **Carrier synth in code:** Saw = PolyBLEP saw · Buzz = PolyBLEP pulse, 10 % duty · Chord = 3 saws at root, +7, +12 st, −4.8 dB each. Pitch = set note, or Follow voice = tune curve outSemis (unvoiced: hold last voiced note; none yet → set note) | Samples · naive (aliasing) waves | PLAN: no samples. Band-limited so the vocoder doesn't fizz |
| R11 | **Ring mod** = dry·(1−mix) + x·carrier·mix; Sine, or PolyBLEP square (3fc, 5fc sidebands, A4.2). **Bitcrusher** = sample-and-hold at Rate (phase accumulator, fractional; Rate ≥ fs = no hold) + mid-tread quantizer, step 2^−(bits−1), zero stays zero (no DC on silence), no anti-alias (the aliasing is the effect). **Resonator** = feedback comb, delay fs/f (Hermite, existing DelayLine.frac), one-pole damping LP in the loop with its phase delay subtracted from the delay (so the peak lands on the note), wet × (1−fb) to keep level sane, Mix | Allpass-interpolated comb | Hermite already proven in Chorus/Flanger; LFO-swept delay with allpass interpolation glitches |
| R12 | **Oscillator phase rule** (ring carrier, vocoder carrier, crusher hold): accumulates from the slice start; a cold start at τ0 initialises phase = frac(f_set·τ0/fs) (Chorus pattern, E9) | Closed-form phase only | Closed form can't follow a swept frequency; accumulation is deterministic from the slice start, which is all preview == export needs (E14) |
| R13 | **LFO clock τ = output frame** of the audio at that stage: τ = t − Lup(stage), t = the stage-time index the core already passes, Lup = latency of the stages before it. Phase φ = τ·f/fs, closed form (seek-proof, no accumulation). f = Hz, or Sync: tempo/60 ÷ beats (4 bars = 16 … 1/16 = 0.25) | Phase per stage-time t · accumulated phase | The swing lines up with what's heard at that moment at the output; closed form survives seeks exactly (A4.3 "phase starts at the slice start") |
| R14 | **Shapes** (w ∈ [−1, 1], φ = 0 → sine at centre rising): sine, triangle, square, saw (rising), random = counter-based hash of (seed, floor(φ)) — no PRNG state. Square/saw/random edges get a 1 ms linear slew, defined inside the shape (analytic), so Volume/Mix targets don't click. Seed = `lfo[i].seed`, default fixed per slot (0x5EED0001 / 0x5EED0002), stored in the chain and presets | Seed from chain hash (E9) · from slice id | The chain hash changes with every knob, so the random pattern would reshuffle while tuning another control; slice id breaks presets. Stored seed = same pattern in preview, export and on any slice the preset lands on |
| R15 | **Depth (D40) + sum (D41):** A = depth/100 × half the target's range in its own scale (lin units · log octaves · note semitones); value = clamp(centre ⊕ A·(w1 + w2)) where centre is the stage's existing 20 ms-smoothed set value. Targets in the table below | Absolute min/max per LFO | Design law; dragging the control re-centres the swing |
| R16 | **Update rate per target class:** per-sample (gains, mixes, oscillator/carrier freqs, delay lengths, crusher rate) · every 32 frames on the absolute output grid (EQ coefficients, the existing EQ grid) · per STFT frame at the frame centre (Formant shift; Pitch st at each PV synthesis hop of 512). Evaluating 2 LFOs per sample is ≈ 2 sin/sample — cheap, and exact for the proof | Block-rate (128) params · per-sample EQ coefficients | Block rate would make the result depend on block splits and zipper on fast LFOs; per-sample biquad recompute is the only expensive case, so it stays on the 32-frame grid EQ already uses |
| R17 | **Unmodulated = untouched code path.** A stage asks `mod.has(id)`; false → exactly the M9 code. Gate check: the 20 M9 gate jobs re-rendered by the M13 core are byte-identical to `proof/m9-gate/job*.wav` | Route every param through the mod bus | Done-criterion "new stages off → output identical to the A3 chain" becomes a byte compare against files already on disk |
| R18 | **stageKeys / isNeutral:** a stage at its identity value is still skipped (E4) unless an on LFO with depth > 0 targets it. LFOs never make a chain non-neutral except an LFO on Out › Volume (A4.3). Pitch stage with st 0 + speed 1 + LFO on st → built | — | Keeps D26 true bypass; an LFO you'd hear always gets its stage |
| R19 | **Missing track on Play** (first play right after turning Robot pitch on): Robot pitch passes through (ρ = 1) and Follow voice uses the set note until the track arrives, then they engage at the next block; that play is flagged like E14 ("not export-exact") and the status line shows the loading state. Export always waits for the track | Block Play until analysed | ≈ 1 s analysis per slice usually finishes before Play (it starts when the stage is switched on); blocking Space feels broken |
| R20 | **Preview dropouts (A4.9)** = worklet counts blocks over budget (existing slow-quanta, + playbackStats where present); never thins the chain. Export unaffected | Auto-lowering vocoder bands in preview | Design law: preview never silently stops matching the export |
| R21 | **Drums removal:** drums stage, chip, grid, `drums` key in ORDER, DRP params go; `tempo` (top-level, 60–200) feeds Delay sync + LFO sync; Settings "Default tempo for new chains" seeds it; prng.mjs never built | Keep the block dormant | M10 cancelled (A4 Q4) |
| R22 | **Errors:** CoreError stage names `robot.tune`, `robot.formant`, `robot.vocoder`, `robot.ring`, `robot.reson`, `robot.crush` → D35 opens Robot on that tab. Track failure = WARNING + stage passes through (never fails the export) | Fail export when the tracker fails | Tracker trouble is a quality problem, not a broken file |

## Chain JSON v2 (one per slice = a preset's `chain`; presets.json stays v1, its chains are v2)
```json
{ "v": 2, "tempo": 120,
  "pitch": { "on": false, "st": 0, "speed": 1.0 },
  "robot": { "on": true,
    "tune":    { "on": false, "mode": "mono", "note": 45, "strength": 100, "glide": 20, "key": 9, "scale": "minor", "speed": 0 },
    "formant": { "on": false, "shift": 0 },
    "vocoder": { "on": false, "carrier": "saw", "follow": false, "note": 38, "bands": 16, "att": 5, "rel": 60, "sib": 40, "mix": 100 },
    "ring":    { "on": false, "shape": "sine", "freq": 30, "mix": 100 },
    "reson":   { "on": false, "by": "note", "note": 57, "hz": 220, "fb": 85, "damp": 30, "mix": 50 },
    "crush":   { "on": false, "bits": 8, "rate": 8000, "mix": 100 } },
  "eq": {}, "tone808": {}, "chorus": {}, "flanger": {}, "echo": {}, "delay": {}, "out": {},
  "lfo": [ { "on": false, "target": null, "shape": "sine", "sync": false, "hz": 1.0, "note": "1/4", "depth": 50, "seed": 1592590337 },
           { "on": false, "target": null, "shape": "sine", "sync": false, "hz": 1.0, "note": "1/4", "depth": 50, "seed": 1592590338 } ] }
```
- `eq` … `out` exactly as v1. Notes = MIDI numbers (A2 45, D2 38, A3 57); ranges per DESIGN §A4.2 (tune.note C2–C5,
  vocoder.note C1–C5, reson.note C2–C6); scale ∈ major/minor/pentatonic/chromatic; bands 8–32 step 4.
- LFO `note` ∈ 4bar, 2bar, 1bar, 1/2, 1/4, 1/8, 1/16; `sync` default from Settings "LFOs start synced to tempo".
- `summary()` adds robot stages + `lfo1 ring.freq sine 2.0 Hz 40%` (A4.14). `v` > 2 refused with the human message (as v1).

## LFO targets (A4.3 list)
| id | scale · half-range | update |
|---|---|---|
| pitch.st · formant.shift | lin · 12 st | PV hop / voice frame |
| vocoder.note · reson.note | note · 24 st | sample |
| ring.freq (20–2000) · reson.hz (40–4000) · crush.rate (500–48 k) · chorus.rate · flanger.rate | log · half the range in octaves | sample |
| ring.mix · chorus.depth · flanger.depth · echo.mix · delay.mix | lin · 50 | sample |
| eq.g[0..9] | lin · 12 dB | 32-frame grid |
| out.vol | lin · 18 dB | sample |
`reson.tune` in the UI = reson.note in Note mode, reson.hz in Hz mode (one target, A4.3). The UI's moving marker uses the
same `lib/mod.mjs` function with the worklet's existing ~30 Hz output position — no new worklet messages.

## Data flow (additions to M8)
```
fx-bar: chain v2 ──► fx-engine ──(chain)──► worklet ─ SliceRenderer(chain, info, {track, start})
             │ chain needs a track? ─ ed:track {token, s, e} ─► main/audio/track.js (cache) ─► track.worker.mjs
             │                       ◄─ Float32 { f0, conf, hop, voiced% } ── posted to the worklet (transfer)
core: stages[] in R1 order · mod = ModBus(chain) (LFO values at τ) · tune = buildTuneCurve(track, chain, mod)
SAVE: slicer ─ needs track? track.get() ─► render.worker {…, track} ─► same SliceRenderer
```

## File map (new = ★, changed = ✎)
| File | What | M |
|---|---|---|
| ✎ shared/dsp/chain.mjs | v2 schema, v1 migration (R2), robot/lfo/tempo validate, LFO target table, isNeutral (R18), summary | 13 |
| ✎ shared/dsp/core.mjs | BUILT + stageKeys in R1 order, robot gating (R3), Lup per stage, `mod` + `tune` handed to stages, opts.track, drums gone | 13 |
| ★ shared/dsp/lib/mod.mjs | ModBus: shapes (R14), phase (R13), depth/sum/clamp (R15), `has(id)`, `value(id, τ, centre)` | 13 |
| ★ shared/dsp/lib/osc.mjs · lib/notes.mjs | PolyBLEP saw/square/pulse · MIDI↔Hz, scales, nearest-note with hysteresis | 13 |
| ★ shared/dsp/stages/{ring,crush,reson,vocoder}.mjs | R11, R9, R10 (vocoder fixed note in M13; Follow voice M14) | 13 |
| ★ shared/dsp/stages/voice.mjs | R8: Formant (M13), + Robot pitch ρ from the tune curve (M14) | 13/14 |
| ✎ stages/{pitch,eq,chorus,flanger,echo,delay,output}.mjs | `mod.has()` branch for their LFO targets (R16, R17); pitch: st per PV hop | 13 |
| ★ shared/dsp/lib/pitchtrack.mjs · lib/tunecurve.mjs | R4 tracker · R7 tune curve | 14 |
| ✎ shared/dsp/builtins.mjs | v2 chains; 5 robots (Dalek, Daft, 8-bit, Monotone, Cylon, §A4.11) in a `robots` group | 14 |
| ★ main/audio/track.js + track.worker.mjs | R5 cache + worker, ed:track IPC, WARNING on > 25 % unvoiced of non-silent hops | 14 |
| ✎ main/editor.js · audio/slicer.js · audio/render.worker.mjs | ed:track; track before render; opts.track; robot stage names in render errors (R22) | 14 |
| ✎ main/appscheme.js | no change expected (allowlist is by folder: shared/dsp/, renderer/fx/) — verified in the gate | — |
| ✎ main/presets.js | v2 migration via validate; "drums removed" fix → row note + toast payload (D47) | 13 |
| ✎ main/settings.js + recorder Settings sheet | tempo row relabel, "LFOs start synced to tempo", hidden editor.fxStage / fxLfo | 13 |
| ✎ renderer/fx/fx-bar.mjs + fx.css | Port DESIGN §A4 from editor-robot-mockup.html: Robot chip + 6 pips + stage tabs, Mod side well (key 0), renumbered keys, drums removed, Tempo + Tap in Delay, ∿ indicators, A4.9 states, shortcuts sheet | 13 (tracker states 14) |
| ✎ renderer/fx/fx-engine.mjs · fx-worklet.mjs | track request/loading (R19), track to worklet, dropouts chip (R20) | 13/14 |
| ✎ renderer/editor.js | close prompt counts an unsaved whole-file chain (M9 gap) | 13 |
| ✎ main/accept-editor.js | A4 phase: robot/LFO states, keys, legacy preset, robot preset loads, export with robot stages | 13/14 |
| ★ tools/m13-proof.mjs · tools/m13-gate (extends m9-gate) · m13-run.cmd; M14: m14-proof.mjs, m14-run.cmd | Proofs below | 13/14 |
| ✎ README / ARCHITECTURE / CHANGELOG / KNOWN_ISSUES | Robot + LFO section, 1.2.0 | 14 |

## Build order (kill gate first)
**M13** 1) chain v2 + migration + core gating + ModBus, no new stage yet → **regression gate: 20 M9 jobs byte-identical
to proof/m9-gate/*.wav, then LFO on out.vol preview == export.** Not identical → stop (kill criterion).
2) ring, crush, reson, formant (voice.mjs without ρ), vocoder fixed note; LFO branches in the A3 stages; each with its proof.
3) UI port + drums removal + settings + presets migration + logging; force a render failure (D35, M9 gap).
4) m13-run on Windows → proof + screenshots → checkpoint.
**M14** 1) tracker + track cache/IPC → **kill gate: tracker on Grant's own voice recording** (needs one; a voice clip
from YouTube recorded with TAPE works) holds a note (Monotone ±10 cents on voiced hops) after one tuning pass, else
drop Monotone/Hard tune/Follow voice (PLAN kill criterion). 2) tune curve + Robot pitch + Follow voice. 3) 5 presets.
4) proof → editor acceptance → Grant's listening pass → A4 done.

## Proof plan (A4 done-criteria)
| Check | Signal | Pass line |
|---|---|---|
| A3 unchanged | 20 M9 gate jobs | data md5 == proof/m9-gate/job*.wav |
| Preview == export | worklet tap vs worker, each new stage on + 2 LFOs, from slice start | bit-identical; fail > −120 dB |
| Determinism | same chain twice (incl. random LFO) | md5 equal |
| Ring mod | 440 Hz sine, fc 100 | sidebands 340/540 Hz, 440 down > 40 dB; square: 440±300 present |
| Bitcrusher | 440 Hz sine, 5 bit / 6 kHz | levels on the 2^−4 grid, holds of fs/6000 ±1 frame, alias image at 6000−440 Hz |
| Vocoder | noise bursts gated per band | each band envelope corr > 0.9 with the input band; output peaks at D2 harmonics ±1 % |
| Formant | synthetic vowel (pulse 120 Hz → F1 700 / F2 1200) | +4 st: F1 ×1.26 ±5 %; f0 unchanged ±10 cents (independent autocorrelation measurer) |
| Resonator | white noise, A3 | peak 220 Hz ±1 %, overtones at k·220 |
| Monotone / Hard tune (M14) | synth glide + vibrato voice, then Grant's recording | voiced hops ±10 cents of A2 / of a scale note |
| LFO rate + depth | DC 0.5 into ring mod (output = carrier), LFO on ring.freq; LFO on out.vol | measured period 1/rate ±1 %, swing = R15 formula ±2 % |
| Legacy presets | v1 chain with drums on / off | loads, `drums removed` only for on, tempo kept |
| CPU | everything on, real WAV | export ≤ 300 ms per audio s on wut-da-shop; gate 0 underruns |
| Original md5 | before/after export | equal |

## Risks
- Tracker octave errors / warble on breathy browser audio (kill-criterion risk) → Viterbi + confidence; M14 gate on Grant's real voice.
- Voice engine phasiness at large corrections (R8) → PSOLA fallback when Pitch st = 0.
- CPU (open unknown): estimate everything on ≈ 220 ms per audio s (M9 every-stage 75–96 + voice ≈ 40 + vocoder 32 bands ≈ 50–60);
  measured at the M13 gate, before the UI is built.
- LFO on Pitch st changes the PV ratio mid-render — never happened in an export before; covered by the preview == export job.
- Latency rises by 2048 frames (43 ms) when Robot pitch/Formant is on — absorbed by E6; playhead already subtracts L.
