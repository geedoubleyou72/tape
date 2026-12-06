# PLAN.md — TAPE

Status: APPROVED 2026-11-18
Created: 2026-11-18

## Goal
A one-click Windows desktop app that records the audio coming out of the
browser only (not the rest of the system) and saves it as WAV or MP3.

## Scope boundary
IN
- Capture of the browser's own audio only (per-process loopback; requires
  Windows 10 2004+ / Windows 11)
- Browser target: Chrome by default; dropdown lists other running browsers
  (Edge, Firefox, etc.)  [ASSUMED: flag if wrong]
- Format toggle: WAV | MP3
  - WAV: 48 kHz / 16-bit stereo
  - MP3: 320 kbps CBR  [ASSUMED: bitrate not specified]
- Controls: Record and Stop. Nothing else.
- Live level meter + elapsed timer while recording
- Silence-gap handling so file length matches real time
- Default output folder: Desktop\sounds (created if missing)
- File naming: TAPE_YYYY-MM-DD_HHMM.wav / .mp3 (seconds added on collision)
- Logging + app-standards UI shell (Apple style)
- Slice editor per Amendment A1 (Edit button; WAV/MP3 import; per-export WAV|MP3; slices subfolder; Suggest-on-silence)

OUT
- System-wide or mic recording
- Hotkeys, tray icon, auto-split during recording
- Effects, normalize, merge/crossfade, multi-track, cloud upload (slicing is IN via A1)
- macOS / Linux

## Milestones
1. Plan approved
2. Architecture + file map + stack decision → checkpoint
3. Capture engine records Chrome's audio to WAV, ignoring other apps
   (proof: real run + file + other-app audio absent) → checkpoint  [PASSED 2026-11-18]
4. MP3 encode + format toggle + UI shell per app-standards → checkpoint  [PASSED 2026-11-18 15:12: m4-proof A-D, m4-accept 18/18, Grant's window checks]
5. Slice editor (A1): design pass + mockup approval → build → proof → checkpoint
6. Ship: launch test, desktop shortcut in MY AI APPS, acceptance checklist  [PASSED 2026-11-18 16:32: m6-ship 21/21, m4-accept 18/18, m5 16/16 + 26/26]

## Done-criteria
- Play a YouTube clip in Chrome while another app (e.g. Spotify) also plays;
  Record → Stop produces a playable file in Desktop\sounds containing only
  the Chrome audio
- Works in both WAV and MP3 mode
- Duration matches wall-clock time across silent gaps (no drift/dropouts)
- Launches from a shortcut in MY AI APPS
- Every "works" claim backed by pasted output from an actual run

## Amendments
### A1 — Slice editor (APPROVED by Grant 2026-11-18 11:56)
Request: editor to slice parts of a WAV and save each part to its own file, with
sliders + highlights and proper export.
Scope change: moves "Editing, trimming" from OUT to IN (slicing only).
IN (derived)
- Waveform view of a WAV, zoom + scroll, playhead, play/stop
- Regions: drag on waveform to create; start/end slider handles; highlighted;
  multiple regions; nudge/delete; play a single region to audition
- Export each region to its own file, sample-accurate cuts, original never modified
- Slice naming default: {source}_01.wav, _02 ... (reversible)
- Click-free edges: 5 ms fade in/out on export, toggle in Settings (reversible)
- Slicing done in Node (main process) from PCM, no re-encode for WAV
OUT
- Effects, normalize, crossfade/merge, multi-track, undo history beyond current session
GRANT'S ANSWERS (2026-11-18)
- Entry: Edit button in TAPE (not auto-open after Stop)
- Opens: pick from TAPE recordings OR import any file (WAV + MP3; MP3 decoded on import,
  cuts land on decoded samples)
- Export format: chosen per export (WAV | MP3, MP3 = 320 kbps via helper encoder)
- Destination: subfolder per source, e.g. Desktop\sounds\TAPE_2026-11-18_1138_slices\
- Suggest regions: "Suggest" action splits on silence -> editable regions.
  Defaults (reversible): gap below -50 dBFS for >= 1.0 s, drop regions < 0.5 s;
  threshold + min-gap adjustable in the editor
MILESTONES (proposed)
- M4 unchanged (MP3 + toggle + recorder UI)
- M5 NEW Editor: design pass (DESIGN.md amendment + mockup, approval) -> build -> proof
  (slice a 30 s TAPE file into 3 parts; each part's frame count == region length,
  plays clean, original md5 unchanged)
- M6 Ship (was M5)
DONE-CRITERIA ADD
- Slice N regions from a recording -> N playable files with exact lengths; original untouched

## Decisions
- 2026-11-18 Stack: C — Electron (UI) + native capture helper exe (Grant)
- 2026-11-18 Helper language: C# .NET 8 single-file exe (NAudio process loopback +
  Media Foundation MP3) instead of C++ — .NET SDK already on machine; sidecar
  contract (JSON lines over stdio) makes it swappable  [Claude, reversible]
- 2026-11-18 Shell: compact single-window utility, overruling the docked-panel shell
  rule — one task, two controls; docked panels would be empty chrome  [design]
- 2026-11-18 Typography: Inter + JetBrains Mono, bundled locally  [Claude, delegated by Grant]
- 2026-11-18 Accent: Amber #F2A93B; teal/ice/lime selectable in Settings  [Claude, delegated by Grant]
- 2026-11-18 Mockup + DESIGN.md APPROVED by Grant (design/)
- 2026-11-18 Helper runtime .NET 10 (only SDK/runtime installed) instead of .NET 8  [Claude, reversible]
- 2026-11-18 Direct WASAPI P/Invoke instead of NAudio for process loopback (API unconfirmed; zero deps)  [Claude, reversible]
- 2026-11-18 Collision naming = '-02' suffix (supersedes 'seconds added' in Scope)  [STATE lock]
- 2026-11-18 Default browser target = root process with an active audio session  [Claude, from M3 finding]

### A2 — Slice naming + location (Grant 2026-11-18 13:52, answers to the M5 design forks)
- Every slice can be renamed. File name = `{source}_SLICE_{NN}[_{name}].{ext}` — NN by time order; the typed
  name is appended, so SLICE, the source and the order always stay in the name [Claude, reversible fork:
  "name replaces the whole file name" was the alternative].
- Slices are saved NEXT TO THE ORIGINAL (same folder as the source file), no subfolder. Supersedes A1
  "Destination: subfolder per source". Existing name -> -02 suffix (recorder rule).
- Name rules: optional, up to 60 characters, none of \ / : * ? " < > |, can't end in a dot or space.
- Done-criteria unchanged (N playable files, exact lengths, original md5 unchanged); proof now also checks names + folder.
- 2026-11-18 15:12 M5 editor mockup rev 2 + DESIGN.md §A1 APPROVED (Grant)
- 2026-11-18 M5 architecture + file map: docs/M5-ARCH.md (no new dependencies, no helper changes)  [Claude, reversible]
- 2026-11-18 M5 build (session 4): deviations from M5-ARCH listed in docs/M5-ARCH.md "As built" [Claude, reversible]
- 2026-11-18 15:57 Grant: clicking a slice previews it (waveform + list); click again stops. Toggle in Settings > Editor (default on). Not a scope change: playback was in A1.
- 2026-11-18 16:17 M5 slice editor CLOSED: proofs PASS on Windows (16/16, 26/26) + Grant manual pass [Grant]
- 2026-11-18 M6: version 1.0.0; ship docs; m6-run.cmd = shortcut launch test x2 + recorder + editor acceptance  [Claude, reversible]
- 2026-11-18 M6: _to_delete folders deleted (Grant granted delete permission)  [Grant]
- 2026-11-18 16:32 M6 CLOSED, TAPE 1.0.0 shipped: all four proofs PASS on Windows  [Grant ran, Claude verified]

### A3 — Effects bar in the slice editor (APPROVED by Grant 2026-11-27 20:50)
Request (Grant 2026-11-27): a bar under the editor with volume, clarity, bass, treble (adjustable EQ), echo, delay,
chorus, flange, pitch and "crazy 808 type controls"; review while tuning, then save.
Scope change: moves "Effects" from OUT to IN — editor only. Recorder unchanged.

Goal: tune a recording live with every control audible while it plays, then save exactly what was heard.

IN (derived)
- Effects bar docked under the waveform in the editor window; collapsible; open/closed + height remembered.
- Groups: Volume (dB) · EQ (10-band graphic) · Echo · Delay · Chorus · Flanger · Pitch · 808.
- Each effect has an on/off switch, its own controls, reset; whole-bar Bypass (A/B compare) + Reset all.
- Live preview: playback runs through the same chain; moving a control changes the sound while it plays.
- Save renders offline through the identical chain to a NEW file (original never changed — A1/A2 rule), WAV or MP3,
  progress + Cancel. Output limiter on by default so stacked boosts don't clip (switchable).
- Echo = repeats that fade (time, repeats, tone). Delay = timed repeats in ms or BPM, with feedback + ping-pong.
- app-standards: four states, full keyboard, Settings rows for defaults, logging. Design pass + mockup before code.
- ANSWERS (Grant 2026-11-27 20:49):
  Q1 each slice has its own effect settings. No slices -> the whole file acts as one slice. Export renders every
     slice through its own chain. [derived from Q1]
  Q2 10-band graphic EQ (sliders, ±12 dB, 31 Hz–16 kHz). Bass/clarity/treble knobs dropped.
  Q3 both: 808 tone on the audio (sub-bass, boom/decay, drive, punch) AND an 808 drum machine layered on top
     (kick, snare, clap, hats, cowbell; step grid; tempo; synthesized, no samples). Drums are part of the slice's
     effect settings and are rendered into its export.
  Q4 pitch: both — two controls: Pitch (semitones, speed unchanged) + Tape speed (pitch and speed together).
  Q5 presets: YES — named presets, save / load / delete.

NON-GOALS
- Effects while recording; multi-track mixing; changes over time (automation); VST/third-party plugins; reverb
  (not requested — say if wanted).

MILESTONES
- M7 Design: DESIGN.md §A3 + clickable mockup of the bar (all effect panels, bypass, save, error) -> Grant approves
- M8 Architecture + file map (DSP engine, pitch method, render path) -> checkpoint
- M9 Build effects bar (per-slice chains, EQ, echo/delay/chorus/flanger, pitch, 808 tone, presets) -> proof -> checkpoint
- M10 Build 808 drum machine (grid, tempo, synth voices, render into export) -> proof -> Grant's listening pass

DONE-CRITERIA
- Each control measurably changes the output in the proof (gain in dB, EQ band energy, echo/delay time,
  chorus/flanger modulation, pitch of a test tone, 808 effect per Q3).
- All effects off/bypassed -> saved file matches the source (within -90 dB).
- Saved file matches the preview chain (same settings render the same audio twice; preview path proven equal).
- Original file md5 unchanged. Works on WAV and MP3 sources.

DECISIONS
- [Grant] Q1–Q5 below.
- [Claude, at M8] DSP engine (Web Audio inside the editor vs native helper) and pitch-shift method.

RISKS
- Pitch shift without speed change adds artifacts ("warble") on some material.
- Long files: rendering takes time (progress + cancel required).
- 808 drum machine is the largest part (own milestone M10); tempo/grid must line up with the slice from its start.

KILL CRITERIA
- If the saved file can't be made to match what the preview played, stop and reassess before building more.
- 2026-11-27 20:50 A3 effects bar APPROVED (Q1 per slice, Q2 10-band, Q3 808 tone + drum machine, Q4 pitch + tape speed, Q5 presets)  [Grant]
- 2026-11-27 21:40 M7 delivered: DESIGN.md §A3 + design/editor-fx-mockup.html — awaiting Grant approval  [Claude]
- 2026-11-27 21:27 M7 APPROVED: effects bar design + mockup, incl. reversible picks D24/D28/D29/D32  [Grant]
- 2026-11-27 21:55 M8 delivered: docs/M8-ARCH.md (E1-E21: one JS DSP core hosted in AudioWorklet + Node worker; PV pitch; sinc tape speed; no tails fork E7) — awaiting Grant checkpoint OK  [Claude, reversible]
- 2026-11-27 21:45 M8 APPROVED ("Ok") with the proposed fork defaults: E7 no tails (echo/delay cut at slice end + 5 ms fade); Settings row 'Restore built-in presets' dropped (built-ins live in code)  [Grant]
- 2026-11-27 22:10 M9 started: gate spike built (new files only); off-device pre-check 43/43 bit-identical; awaiting tools\m9-gate.cmd on Windows  [Claude]
- 2026-11-27 22:17 M9 GATE PASSED on Windows: proof\m9-gate.txt 62/62, preview == export bit-identical (kill criterion cleared for the spike)  [Grant ran, Claude verified]
- 2026-11-27 23:00 M9 step 2: all effect stages built (pitch/speed, EQ, 808 tone, chorus, flanger, echo, delay, limiter); m9-proof 29/29 on device VM; awaiting tools\m9-run.cmd on Windows  [Claude]
- 2026-11-28 10:34 M9 steps 1+2 PASSED on Windows: m9-proof 29/29, m9-gate 166/166, every effect bit-identical preview == export  [Grant ran, Claude verified]
- 2026-11-28 12:30 M9 step 3 built: effects bar UI, presets, export with effects (incl. whole file), Settings › Effects, A3.13 logging, 820x480 list fix; off-device 39/39 UI + preview == export byte-identical; awaiting tools\m9-run.cmd (now incl. editor acceptance) on Windows  [Claude]
- 2026-11-28 15:40 M9 step 4: Windows run #3 ALL PASS — m9-proof 29/29, m9-gate 166/166, m5-proof 16/16, editor acceptance 45/45 (run #1/#2 fixes: harness crash, 4 harness checks, status-bar hint clipping at 820 px); awaiting Grant's listening pass -> M9 checkpoint  [Grant ran, Claude verified]
- 2026-11-28 16:16 SCOPE CHANGE requested: modulator panel for robot voices -> A4 drafted below; work on A4 blocked until Grant answers + approves  [Grant asked, Claude drafted]

### A4 — Robot voice modulator (APPROVED by Grant 2026-11-28 16:27)
Request (Grant 2026-11-28): "a modulator panel to tweak some effects for robot voices".
Scope change: adds robot-voice stages + LFO modulators to the A3 effects bar; DROPS the A3 808 drum machine (M10).
Editor only. Recorder unchanged.

ANSWERS (Grant 2026-11-28 16:19)
  Q1 c — both: new robot-voice effects AND LFO modulators that move existing controls.
  Q2 all seven: ring mod, vocoder (built-in synth carrier), bitcrusher, monotone, hard autotune, formant shift,
     metallic resonator.
  Q3 yes — built-in robot presets.
  Q4 drop the 808 drum machine entirely (A3 Q3 part 2 / M10 cancelled). 808 Tone stays. [confirmed by approval]

GOAL
- Turn a voice recording into robot voices from the effects bar, tuned live while it loops, saved exactly as heard.

IN
- Robot stages (new chips, signal path: Pitch > ROBOT STAGES > EQ > 808 Tone > Chorus > Flanger > Echo > Delay > Output):
  - Ring mod — carrier 20–2000 Hz, shape sine/square, mix. (Dalek / Cylon)
  - Vocoder — 8–32 bands, built-in synth carrier (saw / buzz / chord), carrier note or "follow voice", attack/release,
    sibilance pass-through, mix. (Daft Punk / talkbox)
  - Bitcrusher — bit depth 1–16, sample rate 500 Hz–48 kHz, mix. (8-bit)
  - Robot pitch — ONE stage, two modes sharing one pitch tracker: Monotone (voice locked to one note; strength,
    glide) and Hard tune (snap to key + scale; speed 0 = hard; strength).  [Claude, reversible: 2 asks -> 1 chip]
  - Formant shift — ±12 steps, pitch unchanged ("bigger / smaller head").
  - Resonator — metallic comb: note or Hz, feedback, damping, mix. (tin can / tube)
- Modulators: 2 LFOs per slice [Claude, reversible]; shape sine / triangle / square / saw / random (S&H); rate in Hz
  or synced to the slice tempo; depth; each LFO picks ONE target from a list of continuous controls (volume, pitch,
  EQ bands, ring freq, vocoder carrier, bit rate, formant, resonator freq, chorus/flanger rate+depth, echo/delay mix).
  LFO phase starts at the slice start -> deterministic -> preview == export holds. Target shows a moving indicator.
- Built-in robot presets (5): Dalek, Daft, 8-bit, Monotone, Cylon — exact chains set in M11, Grant can rename.
- Drum machine removal: Drums chip ("soon") removed; Tempo + Tap move into the Delay panel and the LFO sync control;
  Settings "Default tempo for new chains" stays (delay sync + LFO sync); chain schema drops the drums block
  (old presets/undo load clean: validate() drops it with a logged fix); prng.mjs no longer needed.
- Every new control: keys, undo, Settings default where it makes sense, logging, four states (app-standards).

NON-GOALS
- Robot effects while recording; mic real-time; external carrier files or MIDI in; VST plugins; timeline automation
  (keyframes) — LFOs are periodic loops, not keyframes; the 808 drum machine (dropped).

CONSTRAINTS (carried from A3 / M8)
- New stages live in the one shared DSP core (app/src/shared/dsp/stages): same code in the AudioWorklet preview and
  the export worker. Per slice (A3 Q1), in presets (A3 Q5), original never changed, neutral chain = true bypass.
- Synth carrier generated in code, no samples.

DECISION POINTS
- [Grant] approve this plan, incl. the Q4 reading (drum machine dropped).
- [Claude, reversible] signal position (after Pitch, before EQ); Monotone + Hard tune as one chip; 2 LFOs; 5 presets.
- [design-engineer, M11] how 14 chips + a modulator area fit the bar (rows / groups) at 1100x660 and 820x480.
- [Claude, M12] pitch tracker method; vocoder filter bank; per-sample vs per-block LFO parameter updates.

OPEN UNKNOWNS
- Pitch tracking accuracy on noisy browser recordings (drives Monotone / Hard tune / vocoder "follow voice").
- CPU with vocoder + PV pitch + tracker + LFOs all on one slice.

RISKS
- Tracker glitches (octave jumps, warble) on breathy speech.
- Bar crowding: 14 chips + modulators may need a second row — 820x480 must still show 2 slice rows (M9 rule).
- LFOs on zipper-prone controls (EQ, pitch) — must be smoothed in the core, same smoother on both hosts.

MILESTONES
- M9  close (unchanged): Grant's listening pass -> M9 checkpoint.
- M10 CANCELLED (808 drum machine).
- M11 Design: DESIGN.md §A4 + mockup (robot chips, modulator panel, LFO-on-target indicator, Drums chip gone,
      Tempo in Delay, 5 presets) -> Grant approves.
- M12 Architecture addendum (docs/M12-ARCH.md): stages, tracker, vocoder, modulation routing, file map -> checkpoint.
- M13 Build part 1: ring mod, bitcrusher, formant, resonator, vocoder (fixed-note carrier), 2 LFOs, drums removal
      -> m13-proof + gate (preview == export) -> checkpoint.
- M14 Build part 2: pitch tracker -> Robot pitch (Monotone + Hard tune), vocoder "follow voice", 5 presets
      -> proof -> editor acceptance -> Grant's listening pass -> A4 done.

DONE-CRITERIA
- Each new control measurably changes the output in the proof: ring-mod sidebands at f±fc; bitcrush quantization step
  + aliasing at the set rate; vocoder band envelopes follow the voice; formant peak moves with pitch held; resonator
  peak at the set note; Monotone holds a target within ±10 cents; Hard tune lands on scale notes within ±10 cents;
  LFO rate and depth measured on its target.
- New stages off -> output identical to the A3 chain. Preview == export bit-identical for every new stage + LFOs.
- Everything on: 0 underruns in the gate; export worker ≤ 300 ms per audio second on wut-da-shop.
- Old presets (with a drums block) load without error. Original md5 unchanged. Editor acceptance all PASS.

KILL CRITERIA
- Preview can't be made to match export -> stop and reassess (same as A3).
- Tracker can't hold a note on Grant's own recordings after one tuning pass -> drop Monotone / Hard tune /
  "follow voice", ship the rest.

LOG
- 2026-11-28 16:27 A4 APPROVED as written (incl. drum machine dropped, M10 cancelled; Claude's reversible picks: robot stages after Pitch, Monotone+Hard tune one chip, 2 LFOs, 5 presets)  [Grant]
- 2026-11-28 16:56 M9 DONE: Grant's listening pass — no issues reported. M9 checkpoint written (STATE.md session 10). Open gaps folded into M13. Next: M11 design  [Grant listened, Claude closed]
- 2026-11-28 M11 design pass delivered: DESIGN.md §A4 + design/editor-robot-mockup.html (Robot rack chip + stage tabs, Mod chip key 0, D36–D48). Awaiting approval; M12 blocked until then  [design-engineer]
- 2026-11-28 18:08 M11 design read as APPROVED from Grant's "Continue TAPE, M12" (the agreed next-session cue)  [Grant; Claude's reading, flagged at checkpoint]
- 2026-11-28 M12 delivered: docs/M12-ARCH.md (R1–R22, chain v2, LFO target table, file map, build order, proof plan). Awaiting approval; M13 blocked until then  [Claude]
- 2026-11-28 18:46 M12 APPROVED as written (docs/M12-ARCH.md R1–R22; reversible picks incl. fixed LFO seeds, R19 play-before-track pass-through). Next: M13 build step 1  [Grant]
- 2026-11-28 20:55 M13 step 1 built (chain v2 + ModBus + core gating, LFO on Volume); VM prechecks pass; kill gate waits on Grant's Windows run of tools\m13-run.cmd  [Claude]
- 2026-11-28 23:30 M13 step 2 built (ring, crush, reson, formant, vocoder fixed note, LFO branches in A3 stages); lifter 3 ms (R8 said 1 ms) — reversible, flagged; Windows m13-run still pending  [Claude]
- 2026-11-29 12:01 M13 kill gate PASSED on Windows (m9-proof 29/29, m13-proof 66/66 incl. 20/20 M9 jobs byte-identical, m13-gate 298/298)  [Grant ran, Claude read]
- 2026-11-29 M13 step 3 built (A4 UI port, settings, D47 presets migration, A4.14 logging, whole-file close prompt, D35 forced failure)  [Claude]
- 2026-11-30 17:46 M13 step 4: editor acceptance 56/56 on Windows  [Grant ran, Claude read]
- 2026-11-30 18:11 M13 APPROVED ("approve M13"), incl. the flagged picks: lifter 3 ms; Robot pitch + Follow voice saved but silent until M14; robot presets + dropouts chip in M14. Next: M14 step 1 (tracker kill gate, needs a voice recording)  [Grant]
- 2026-12-01 21:35 M14 step 1 built; KILL GATE PASSED in the device VM on Grant's recording TAPE_2026-12-01_1512.wav (Monotone A2 94.9 % of steady voiced hops ±10 c, median 1.35 c; G#3 98.4 %, 0.95 c; pass line ≥ 90 % + median ≤ 5 c). Windows run (tools\m14-run.cmd) pending  [Claude]
- 2026-12-01 DEVIATION (reversible, flag at checkpoint): Robot pitch engine = TD-PSOLA (phase-integrated marks + WSOLA alignment) instead of R8's STFT peak-lock — the STFT kept the voice's within-frame swoops (held note 55 % ±10 c). R8's own listed fallback. Formant-only stays on the R8 STFT (bit-identical to M13). Robot pitch latency 4096 frames (85 ms) vs 2048  [Claude]
- 2026-12-01 Pick (reversible, flag): Hard tune "Pentatonic" = minor pentatonic  [Claude]
- 2026-12-01 19:54 M14 step 1 VERIFIED on Windows: m13-proof 66/66, m14-proof 16/16 (kill gate PASS under Electron V8), m13-gate 298/298  [Grant ran, Claude read]
- 2026-12-03 17:58 Grant APPROVED the M14 step 1 forks ("approved"): Robot pitch = TD-PSOLA (85 ms preview latency), Hard tune Pentatonic = minor pentatonic. Next: M14 step 2  [Grant]
