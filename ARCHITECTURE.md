# TAPE — Architecture

## Components
```
Start TAPE.vbs / TAPE.lnk ──> tools\TAPE.vbs ──> electron.exe app\   (no console; forwards --quit / --accept)
                                                    │
        ┌───────────────────────────────────────────┴──────────────────────────────┐
        │ Electron main  app\src\main\                                              │
        │  main.js      boot, splash, single instance, windows, IPC, shortcuts      │
        │  helper.js    spawns tape-capture.exe, JSON lines over stdio, restart x3/min│
        │  editor.js    slice-editor window, tape-media:// file server, open/export │
        │  audio\       wav.js (header/frames), slicer.js (export), peaks.worker.js │
        │  settings.js  schema + validation, %LOCALAPPDATA%\TAPE\settings.json      │
        │  logger.js    app.log, app-standards format, rotation                     │
        │  icon.js      custom icon by copy, PNG-frame ICO                          │
        │  accept*.js   self-driving acceptance harness (inert unless --accept=)    │
        └──────┬──────────────────────────────┬──────────────────────────┬────────┘
               │ preload.js (IPC bridge)      │ preload-editor.js        │ stdio JSON lines
        renderer\index.html + app.js    renderer\editor.html + editor.js   build\tape-capture.exe (C#, .NET 10)
        (recorder window)               (slice editor window)              src\Tape.Capture\
                                         shared\suggest.js, slicenames.js    LoopbackRecorder  WASAPI process loopback
                                                                             Browsers/AudioSessions  root PIDs + Playing
                                                                             WavWriter  PCM + silence padding
                                                                             MediaFoundation  MP3 encode/decode
                                                                             OutputNaming  names, -02 collisions
```
`src\Tape.Probe` (tape-probe.exe) is a test harness only: plays a 997 Hz tone from a second app, drives the helper,
and analyzes the WAV to prove nothing but the browser was captured.

## Data flow
**Record:** renderer → `record` IPC → main → helper `start{pid,format,path,rate,bits,kbps,name}` →
WASAPI process loopback on the browser's root PID *including its child processes* (Chrome plays audio from a child) →
PCM to WAV (MP3 mode: temp WAV in `%LOCALAPPDATA%\TAPE\tmp`) → `level` events drive the meter →
Stop → pad to wall-clock length → (MP3: Media Foundation encode, `progress` events) → `saved{path}` → UI.

**Slice:** editor opens a file → MP3 decoded to a temp WAV by the helper → header parse + peaks in a worker →
waveform served via `tape-media://` (Range requests, so playback streams) → slices edited in the renderer
(undo 200, Suggest runs on 10 ms blocks) → Export: main copies exact frame ranges with async fs,
optional 5 ms edge fades (`FADE_S`), WAV written directly / MP3 via helper `encode` → files next to the original.

The helper is shared: main routes `encode/decode` events to the editor first, so the recorder never shows an editor
job, and Record is refused (plain message) while an editor MP3 job runs.

## Key decisions (why)
| Decision | Why |
|---|---|
| Electron UI + C# sidecar (stack C) | Process-loopback capture needs Win32 COM; Electron gives the app-standards shell (hidden titlebar + overlay, themes). |
| Process loopback on the browser **root** PID, tree included | Only API that isolates one app's audio. Chrome renders audio in a child process. |
| Pick root by *Playing* (Windows audio sessions), not "first Chrome" | Chrome often has 2+ roots; the wrong one records silence (found in M3). |
| Pad silence from the wall clock | File length must equal real time across pauses; loopback can stop delivering packets. |
| MP3 = record WAV, encode on Stop | Never lose audio to an encoder failure; Cancel keeps the WAV. Windows' own encoder → no extra dependencies. |
| .NET 10 single-file helper | Only SDK on the PC; no downloads. |
| Slices next to the original, `_SLICE_NN[_name]` | Grant's call (A2): find them beside the source; library hides them by that pattern. |
| Export in main (async fs), peaks in a worker | Export is I/O; peaks are CPU and would freeze the UI on long files. |
| Settings: flat schema with validator per key | Corrupt or hand-edited values fall back per key, never crash. |
| Self-driving acceptance (`--accept=`) | Computer use can't drive an unpackaged Electron app here, so the app proves itself with real DOM + screenshots. |
| Shortcuts written by the app every launch | Always correct after the folder moves or the icon changes; no installer. |

Full UI law: `design\DESIGN.md` (+ §A1 editor). Helper protocol: `docs\PROTOCOL.md`. Editor build notes: `docs\M5-ARCH.md`.
