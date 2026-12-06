# M5 — Slice Editor: architecture + file map

2026-11-18 · Scope: PLAN.md A1 + A2 · UI law: design/DESIGN.md §A1 rev 2 + design/editor-mockup.html (APPROVED 15:12)
Stack unchanged: Electron (Node main + sandboxed renderer) + tape-capture.exe. No new dependencies.

## Data flow

```
Recorder titlebar Edit / footer Edit (Ctrl+E)
  └─ main: editor.open(file?) ─ one editor window (single instance; a 2nd open just loads the file)
       │
       ├─ OPEN  WAV ──────────────► audio/wav.js parse header (16/24-bit int, 32-bit float; mono/stereo)
       │        MP3 ─ helper `decode` (exists, v0.4) ─► %LOCALAPPDATA%\TAPE\tmp\dec_<hash>.wav ─► wav.js
       │        progress → ed:loading {pct, done, total, step}; Cancel → helper cancel_encode
       │
       ├─ PEAKS  worker_threads audio/peaks.worker.js: stream the data chunk, min/max per 256 frames
       │         + peak per 10 ms block (for Suggest) → transferable Float32Arrays → renderer
       │         (47 min @44.1k ≈ 490k blocks ≈ 4 MB; never ships PCM to the renderer)
       │
       ├─ PLAY   renderer <audio> on custom protocol tape-media://<token> (main serves the WAV / decoded WAV
       │         with HTTP Range, read-only fd). Play slice = seek to s, stop at e via rAF check (audition, ~10 ms)
       │
       └─ EXPORT audio/slicer.js in a worker: for each slice, frames [round(s·rate), round(e·rate)) copied
                 from the source data chunk → 5 ms linear fades if editor.edgeFades → temp WAV in tmp\ →
                 WAV: rename into place · MP3: helper `encode` 320 kbps → place. Source opened read-only only.
                 Final name: shared/slicenames.js → collision -02 → folder = source's folder (A2).
                 Events ed:export {id, status: wait|run|ok|bad, human, detail}; "Stop after this slice".
```

## File map (new = ★, changed = ✎)

| File | What |
|---|---|
| ★ app/src/main/editor.js | Editor BrowserWindow (1100×660, min 820×480, bounds + panel width persisted), `ed:*` IPC, close prompt when slices aren't exported, tape-media:// protocol |
| ★ app/src/main/audio/wav.js | RIFF/WAVE reader (fmt, data offset/length, frame math), WAV writer (same format as source), fades |
| ★ app/src/main/audio/peaks.worker.js | Streaming peaks + 10 ms block peaks; Suggest (threshold, min gap, drop < 0.5 s, pad 50/200 ms clamped to gap midpoint) |
| ★ app/src/main/audio/slicer.js | Export queue (worker), temp-then-rename, MP3 via helper, partial-failure bookkeeping |
| ★ app/src/shared/slicenames.js | `{source}_SLICE_{NN}[_{name}].{ext}`, name validation (≤60, no `\ / : * ? " < > \|`, no trailing dot/space), collision suffix. Used by main + renderer |
| ★ app/src/renderer/editor.html / editor.css / editor.js | UI ported from the approved mockup: library, overview, ruler, waveform (canvas position:absolute), slices panel, Suggest card, export footer, undo (200), keyboard map, all states |
| ★ app/src/renderer/tokens.css | Theme/accent/type tokens split out of styles.css so recorder + editor share one source (incl. --wave-ink, --accent-rgb, region tokens on body) |
| ✎ app/src/renderer/styles.css, index.html, app.js | Import tokens.css; titlebar Edit button; footer Edit; Ctrl+E |
| ✎ app/src/main/main.js | Open editor from IPC; editor listed in shutdown; shortcut unchanged |
| ✎ app/src/main/settings.js | New: editor.edgeFades (true), editor.suggestThreshold (−50 dBFS, −70…−30), editor.suggestGap (1.0 s, 0.2–5), editor.lastFormat (wav), editor.panelWidth (300, 240–420), editor.window.bounds |
| ✎ renderer Settings sheet | New "Editor" group: Edge fades · Default quiet threshold · Default quiet gap (labels + descriptions + reset) |
| ✎ app/src/main/accept.js | Editor phase: open from Edit, library, open the 30 s file, Suggest, rename, export WAV + MP3, layout + resize checks, screenshots |
| ★ tools/m5-proof.cmd + tools/m5-proof.js | Headless proof under ELECTRON_RUN_AS_NODE: slice a 30 s TAPE file into 3 → frame counts == region lengths, names/folder correct, original md5 unchanged, MP3 decodes |
| ✎ docs/PROTOCOL.md | No helper changes expected (encode/decode exist since v0.4); note usage |

## Decisions made here (reversible)

- PCM never crosses into the renderer: peaks only; playback streams from disk. Keeps a 47-min file under ~10 MB of renderer memory.
- MP3 sources are decoded once to a temp WAV; cuts, playback and export all use that WAV, so "cuts land on decoded samples" (A1) is exactly true. Temp files follow the existing 7-day cleanup.
- Fades are linear 5 ms (A1 says toggle only).
- Export is sequential (one helper, predictable progress); a 47-min file with 82 slices is I/O-bound anyway.

## Proof plan (done-criteria)

1. m5-proof: 3 slices from TAPE_2026-11-18_1138.wav → each file's frame count == round(e·rate) − round(s·rate); names `…_SLICE_01.wav` etc. next to the original; original md5 before == after; MP3 export decodes and its duration matches within one MP3 frame.
2. m4-accept extended with an editor phase (UI, keyboard, layout, resize), screenshots reviewed against DESIGN §A1.
3. Grant: open a recording, Suggest, rename one, export, play the files.

## As built (2026-11-18 session 4) — deviations from the plan above, all reversible
- tokens.css holds the §A1 tokens and is used by the editor only. The recorder keeps its own (identical-value) token block
  in styles.css — not split, so the approved, accepted recorder CSS isn't touched beyond the Edit button.
- Export runs in main with async fs (no worker): it's I/O, never blocks the renderer. Peaks DO run in a worker.
- Suggest runs in the renderer (shared/suggest.js, same file the proof uses): slider preview stays live (<1 ms on 3k blocks).
- Library lists recordings only: files with `_SLICE_NN` in the name are hidden (they sit next to their originals).
- Switching files keeps the previous file's unexported slices for the session (re-open restores them; toast says so).
- Settings > Editor has 3 rows: Edge fades (DESIGN §A1.9) + Suggest default threshold + default gap
  (app-standards: tweakable numbers belong in Settings). The Suggest card starts from those each time.
- Helper routing: main forwards encode/decode events to the editor first (editor.onHelperEvent) so the recorder never
  shows an editor job's progress/errors; Record is refused with a plain message while an editor MP3 job runs.
- Waveform peaks: abs max per bucket (power of two >= 32 frames, <= 600k buckets) + 10 ms blocks.
- New files: main/editor.js, main/accept-editor.js, main/audio/{wav,slicer,peaks.worker}.js, shared/{slicenames,suggest}.js,
  preload/preload-editor.js, renderer/{editor.html,editor.css,editor.js,tokens.css}, tools/{m5-proof.js,m5-run.cmd}.
  Changed: main.js, settings.js, preload.js, renderer/{app.js,index.html,styles.css}. M4 copies: _to_delete/m4-originals/.
