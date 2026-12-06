# M8 — Effects bar (A3): architecture + file map

Status: APPROVED 2026-11-27 21:45 (Grant). Forks: E7 no tails kept; A3.12 'Restore built-in presets' row dropped.
Inputs: PLAN.md A3, design/DESIGN.md §A3 (approved 21:27), docs/M5-ARCH.md (as built).
Electron 38.8.6 (Chromium 140 / Node 22, one V8). No new npm packages, no helper changes.

## The one rule that answers the kill criterion
**One DSP core, two hosts.** Every sample the bar can produce comes from the same host-agnostic
ES-module code (`app/src/shared/dsp/`). The preview hosts it in an **AudioWorklet**; Save hosts it in a
**Node worker thread** in main. Same code, same 128-frame block, same chain JSON, same V8 binary ->
the export is the preview, sample for sample. The hosts only differ in where frames come from (live
feed vs file) and where they go (speakers vs temp WAV). The proof taps the worklet's real output and
compares it to the worker's render (target: bit-identical; fail line −120 dB).

## Decisions (Claude, reversible unless noted)
| # | Decision | Rejected | Why |
|---|---|---|---|
| E1 | DSP engine = own JS core in AudioWorklet (preview) + worker_thread (render) | (a) Web Audio built-in nodes + OfflineAudioContext · (b) DSP in the C# helper | (a) realtime vs offline nodes aren't guaranteed equal (compressor, oscillator timing), no pitch-without-speed node, OfflineAudioContext holds the whole slice in RAM. (b) audio would round-trip through IPC for preview, two DSP codebases, parameter latency |
| E2 | Pitch (speed unchanged) = phase vocoder, FFT 2048 / hop 512, Hann, identity phase-locking, transient phase reset (spectral flux), then resample | WSOLA / granular · Rubber Band / SoundTouch libs | WSOLA warbles on chords; libs need a download (network off) and Rubber Band is GPL. PV is the quality/complexity sweet spot. Upgrade path if Grant's listening pass fails: Rubber Band as a helper command |
| E3 | Tape speed = polyphase windowed-sinc resampler (32 taps, Kaiser β 8.6, 256 phases), shared with Pitch (one resample stage, ratio = pitchRatio × speed) | `<audio>.playbackRate` | Chromium's resampler isn't in the export path -> mismatch. Pitch 0 + speed ≠ 1 = resampler only (no PV, artifact-free) |
| E4 | Stage list per chain built from the fixed D19 order; an "on" effect at its identity value (Pitch 0 st/1.00×, EQ all 0 dB, Mix 0) is skipped | Process every on-stage | Identity = exact pass-through, cheaper |
| E5 | Neutral chain (chain.isNeutral) never enters the core: export = A1 `writeSlice` straight copy; preview = dry | Run the core at unity | Keeps "all off = source within −90 dB" exact (it's bit-exact) — D26 |
| E6 | Latency compensation inside the core: core reports L (PV 2048 + limiter look-ahead + sinc half-width); feeds L frames of zeros past the slice end and drops the first L output frames — identically in both hosts | Host-side trimming | One place, one rule; preview playhead subtracts L + outputLatency |
| E7 | **No tails** (approved default): output stops at slice end ÷ speed; echoes/delay/flanger are cut there, then the 5 ms edge fade | Ring out until −60 dB (max 8 s) | Matches the approved design text (drums: no tail; `plays x s` length readout). One flag flips it |
| E8 | Edge fades (A1 5 ms, editor.edgeFades) run as the core's last stage | Apply after render in slicer | Preview == export covers the fades too |
| E9 | All time-varying state is a function of the frame index from slice start (LFO phase, drum step, swing) + deterministic PRNG (xorshift32, seed = chain hash + voice + hit index; never the slice id or the clock) | Accumulated phase / Math.random | Same settings render the same audio twice (done-criterion) |
| E10 | Preview feed: renderer streams PCM windows (~4 s ahead, 1 s chunks) by HTTP Range from the existing tape-media:// and transfers Float32 chunks to the worklet port | Media element -> MediaElementSource | Tape speed needs the core to pull source faster/slower than realtime. RAM stays bounded (rolling window; M5's "no whole-file PCM in renderer" still holds) |
| E11 | AudioContext created at the source's sample rate (44.1/48 k); Chromium resamples to the device after our chain | Context at device rate | Our samples are the ones exported; device resampling is post-chain |
| E12 | DSP modules served read-only from a new privileged scheme `tape-app://dsp/...` (allowlist of shared/dsp + renderer/fx files) | file:// module URLs | Sandboxed renderer + file:// ES-module/worklet loading is unreliable (null origin). CSP gets `script-src 'self' tape-app:` and `connect-src 'self' tape-media:` |
| E13 | Original/Effects (B): speed = 1 -> dry and wet run in parallel in the worklet, dry delayed by L, 10 ms crossfade (gapless). Speed ≠ 1 -> re-seek at the current source position in the other mode (one block) | Always re-seek | Instant A/B where it matters most |
| E14 | Preview == export guaranteed when playback starts at a slice start (Play slice, Loop, Play from slice start) with no control moved. A mid-slice seek starts the chain cold (repeats from before the seek point are missing until they'd have faded) | Silent pre-roll on seek | Pre-roll of up to ~18 s inside a realtime worklet would glitch. Drums/LFOs are still in phase after a seek (E9) |
| E15 | Parameter changes reach the worklet as whole chain JSON (validated), applied at the next block with 20 ms smoothing on gains/mixes/EQ; structural changes (voices, repeats, ping-pong) rebuild that stage | Per-param messages | One code path, same validation as presets |
| E16 | Echo = exact N taps: cascade of N (delay Time -> one-pole LP Tone) stages, tap k gain = mix·g^k, g so tap N ≈ −36 dB | Feedback loop | "Repeats 4" means exactly 4 repeats, matching the scope |
| E17 | Limiter = true-peak (4× polyphase oversampled detection), 1.5 ms look-ahead, 100 ms release, ceiling dBTP | Sample-peak clipper | Design says dBTP; MP3 encode overshoot stays under 0 dBFS |
| E18 | Export bit depth = source format (16/24 int, 32 float; decoded MP3 = helper's WAV format), round to nearest, no dither | TPDF dither | Deterministic; dither is a later flag if Grant hears fizz on fades |
| E19 | Chains live on each slice object in the renderer's existing per-file session cache (same lifetime as A1 slices; not on disk) | Sidecar .tape.json per file | A1 slices aren't persisted either; persisting both is its own feature |
| E20 | 808 Tone = transient detector (envelope follower, fixed coefficients) triggers a sine sub at Tune with exp decay Boom, 3 ms pitch-drop for Punch, tanh Drive on sub + <120 Hz band | Octave-down/sub-harmonic tracking | Sounds like an 808 under the hits; deterministic; no pitch tracking failures |
| E21 | Drums (M10) = synthesized voices in output time, after Delay: Kick (sine + pitch env), Snare (2 tones + HP noise), Clap (4 noise bursts, BP 1.2 k), Hats (6 squares at the 808 ratios + HP, open/closed choke), Cowbell (540/800 Hz squares, BP) | Samples | Q3 says synthesized |

## Data flow
```
renderer editor.js ── slice.chain (JSON, shared/dsp/chain.mjs) ── fx-bar.js (UI from mockup)
   │                                                     │ chain changes (debounced 16 ms)
   │ PLAY / Loop / B                                     ▼
   └─ fx-engine.js: AudioContext(rate = source) ── AudioWorkletNode 'tape-fx' (fx-worklet.mjs)
        feeder: fetch tape-media://<token> Range ─► Float32 chunks ─► worklet port (ring)
        worklet: per slice: neutral ? dry : core.SliceRenderer(chain) ; gaps dry
        ─► AnalyserNode (spectrum only) ─► destination
        worklet posts ~30 Hz: srcPos, outPos, peak/RMS L/R, limiter GR, clip, drum step
        [proof mode] capture tap: copies of output blocks ─► proof

SAVE  ed:export {slices:[{s,e,name,chain}], fmt}
   main/editor.js ─► slicer.js per slice:
        isNeutral(chain) ? wav.writeSlice (A1 straight copy)
                         : main/audio/render.worker.mjs: stream source frames ─► core.SliceRenderer(chain)
                           ─► temp WAV (source format) ─► WAV: place · MP3: helper encode 320 ─► place
        progress {slice, i/n, chain summary, pct}; Cancel/Stop -> partial temp removed
        render error {slice, stage, frame, exception} ─► A1 partial card + D35 (select slice, open stage)
```

## Chain JSON (v1) — one per slice, = a preset's `chain`
```json
{ "v": 1,
  "pitch":   { "on": false, "st": 0, "speed": 1.0 },
  "eq":      { "on": false, "g": [0,0,0,0,0,0,0,0,0,0] },
  "tone808": { "on": false, "sub": 50, "tune": 45, "boom": 400, "drive": 20, "punch": 30 },
  "chorus":  { "on": false, "rate": 0.8, "depth": 40, "mix": 35, "voices": 3 },
  "flanger": { "on": false, "rate": 0.25, "depth": 60, "fb": 50, "mix": 50 },
  "echo":    { "on": false, "time": 380, "repeats": 4, "tone": 4500, "mix": 30 },
  "delay":   { "on": false, "sync": true, "note": "1/8d", "ms": 250, "fb": 35, "mix": 25, "pp": true },
  "drums":   { "on": false, "bpm": 120, "swing": 0, "level": -6,
               "steps": { "kick": "1000000010000000", "snare": "0000100000001000", "clap": "0000000000000000",
                          "chh": "1010101010101010", "ohh": "0000000000000000", "bell": "0000000000000000" },
               "voices": { "kick": { "tune": 0, "decay": 600, "level": 0 }, "...": "same shape per voice" } },
  "out":     { "vol": 0, "lim": true, "ceil": -1.0 } }
```
- `chain.mjs`: `defaults(settings)` (limiter/ceiling/tempo/delay-sync from Settings › Effects), `validate(x)` ->
  clamped copy + list of fixes (presets, IPC and worklet all go through it), `isNeutral`, `summary` (A3.13 log
  line), `latency(rate)`, `outSeconds(len)` (= len ÷ speed, drives `plays x s`), `hash` (PRNG seed, E9).
- Unknown keys dropped, missing keys filled from defaults, `v` > 1 -> refused with a human message.

## presets.json — `%LOCALAPPDATA%\TAPE\presets\presets.json`
```json
{ "v": 1, "presets": [ { "name": "Lo-fi radio", "created": "2026-11-27T21:50:00-06:00", "chain": { "v": 1, "...": "" } } ] }
```
- Built-ins (Telephone, Slowed + boom, Wide chorus, Dub echo) live in code (`shared/dsp/builtins.mjs`), never in
  the file -> always read-only, never "broken". Names are unique across built-ins + user (case-insensitive).
- Write = temp file + rename (atomic). Unparseable/invalid -> renamed `presets.broken.json` (-02 rule), WARNING,
  built-ins only + popover banner (A3.3). Each preset chain is validated on load; fixes are logged at INFO.

## File map (new = ★, changed = ✎)
| File | What | Milestone |
|---|---|---|
| ★ app/src/shared/dsp/core.mjs | `SliceRenderer(chain, info, opts)`: stage list (D19), `process(inL, inR, n) -> out`, pull-based source with speed, latency comp (E6), no-tail end (E7), edge fades (E8), block 128 | M9 |
| ★ app/src/shared/dsp/chain.mjs | Schema, defaults, validate, isNeutral, summary, latency, outSeconds, hash | M9 |
| ★ app/src/shared/dsp/lib/{fft,biquad,resample,prng,smooth}.mjs | Radix-2 FFT · RBJ peaking/shelf/LP/HP/BP · polyphase sinc · xorshift32 · one-pole smoothers | M9 |
| ★ app/src/shared/dsp/stages/pitch.mjs | PV + resampler (E2, E3) | M9 |
| ★ app/src/shared/dsp/stages/{eq,tone808,chorus,flanger,echo,delay,output}.mjs | 10-band peaking (Q 1.41, ISO centres) · E20 · 2–4-voice modulated delay · 0.1–5 ms modulated delay + fb · E16 · fb delay + ping-pong + sync (bpm from drums) · gain + E17 limiter + meters | M9 |
| ★ app/src/shared/dsp/stages/drums.mjs | E21 voices, 16-step grid, swing, level; output-time scheduling | M10 |
| ★ app/src/shared/dsp/builtins.mjs | 4 read-only presets (D29) | M9 |
| ★ app/src/renderer/fx/fx-worklet.mjs | AudioWorkletProcessor host: ring buffer, slice map, dry/wet (E13), meters, proof capture tap | M9 |
| ★ app/src/renderer/fx/fx-engine.js | AudioContext lifecycle (E11), feeder (E10), transport (Play / Play slice / Loop / seek), A/B, AnalyserNode, device-lost -> ERROR + A3.9 state | M9 |
| ★ app/src/renderer/fx/fx-bar.js + fx.css | Bar UI ported from design/editor-fx-mockup.html (head, strip, bodies, scopes drawn from real params, keyboard A3.11, undo coalescing 700 ms) | M9 (drums grid M10) |
| ★ app/src/main/audio/render.worker.mjs | Offline host: stream source WAV in 64 k-frame reads -> core -> temp WAV; progress 4×/s; cancel; error {stage, frame} | M9 |
| ★ app/src/main/presets.js | presets.json load/save/replace/delete/broken, `ed:presets*` IPC, Open presets folder | M9 |
| ✎ app/src/main/editor.js | `tape-app://` scheme (E12), export request carries chains, render progress events, presets IPC | M9 |
| ✎ app/src/main/audio/slicer.js | Per slice: neutral -> writeSlice, else render.worker; whole-file `{source}_FX.ext` (D28); partly written file removed | M9 |
| ✎ app/src/main/settings.js + recorder Settings sheet (index.html / app.js) | Settings › Editor › Effects rows (A3.12) + hidden editor.fxOpen / fxBody / fxModule | M9 |
| ✎ app/src/renderer/editor.html / editor.css / editor.js | Bar markup + CSP (E12); playback moves from `<audio>` to fx-engine (dry path = old behaviour); chains on slices + session cache; export label (A3.3); fix A1 820×480 slice-list overlap (STATE session 6) | M9 |
| ✎ app/src/main/accept-editor.js | Effects phase: bar states, keyboard, presets, export with effects, screenshots | M9 |
| ★ tools/m9-proof.js + tools/m9-run.cmd | Proof below; runs under Electron (worklet tap) + ELECTRON_RUN_AS_NODE (worker) | M9 |
| ✎ README / ARCHITECTURE / CHANGELOG / KNOWN_ISSUES | Effects section, 1.1.0 | M10 close |
| — src/Tape.Capture (helper) | No change (encode/decode exist since v0.4) | — |

## Build order inside M9 (kill gate first)
1. **Gate spike:** tape-app:// + worklet loads core; core with Output volume only; feeder plays a real TAPE WAV;
   worklet capture tap vs render.worker on the same slice -> compare. **If not bit-identical (or ≤ −120 dB), stop
   and reassess (PLAN A3 kill criterion) before writing any effect.**
2. Stages: Pitch/Tape speed, EQ, Chorus, Flanger, Echo, Delay, 808 Tone, limiter — each with its proof check.
3. Bar UI + presets + export integration + Settings + logging (A3.13).
4. m9-run on Windows -> proof + screenshots -> Grant's listening pass -> checkpoint.

## Proof plan (A3 done-criteria)
Test signals generated by m9-proof (sine 440 Hz −18 dBFS, 100 Hz/1 k/8 k multitone, click train, pink noise)
plus Grant's real TAPE WAV and an MP3 source.
| Check | Pass line |
|---|---|
| Preview == export: worklet tap vs worker, 5 chains (each stage on), started at slice start | bit-identical; fail > −120 dB |
| Determinism: same chain rendered twice | md5 equal |
| All off / bypass: export vs source | byte-identical data chunk (E5) |
| Volume +6 dB | +6.0 ± 0.1 dB RMS |
| EQ each band +12 dB | that band's Goertzel energy +12 ± 1 dB, neighbours < +6 dB |
| Echo 380 ms × 4 | 4 peaks at 380·k ms ± 1 ms on a click, none at 5·380 |
| Delay 1/8 dot @ 120 | first repeat 375 ms ± 1 ms; ping-pong alternates L/R |
| Chorus / Flanger | measured delay modulation period = 1/rate ± 2 % |
| Pitch +12 st | 880 Hz ± 0.5 %, length unchanged ± 1 block |
| Tape speed 0.85× | length = len/0.85 ± 1 frame, 440 -> 374 Hz ± 0.5 % |
| 808 Tone | energy at Tune Hz rises after each click, decays with Boom (±10 %) |
| Limiter on, +12 dB boost | true-peak ≤ ceiling + 0.1 dB |
| Original md5 before == after; WAV + MP3 sources | equal; both formats export |
| M10 drums: onsets at step times (swing applied), cut at slice end, rendered into export | ± 1 frame |

## Risks
- PV warble/phasiness on dense material at large shifts (E2) -> listening pass decides; Rubber Band helper is the fallback.
- JS CPU in the worklet with every stage on (PV + 4-voice chorus + 12-tap echo + limiter oversampling): estimate
  < 15 % of one core at 48 k; measured in the gate spike, underruns logged.
- tape-app:// worklet loading in a sandboxed renderer is unverified until the spike (step 1).
- E14: after a mid-slice seek the first seconds differ from export (repeats missing) — documented, not a bug.
