# TAPE

A Windows desktop app that records only what your browser plays and saves it as WAV or MP3, with a slice editor for cutting a recording into named parts. Other apps (music players, games, calls, system sounds) never end up in the file.

## What it does

- Records the audio of the selected browser using per-process loopback capture. The browser list shows each running browser with a Playing or Silent pill, and TAPE follows the one that is playing.
- Saves WAV (16 or 24 bit) or MP3 (128 to 320 kbps, encoded when you press Stop). Silent stretches are kept, so a 10 minute recording is 10 minutes long.
- Slice editor: open a recording or import any WAV or MP3, drag on the waveform or press Suggest to split on silence, preview, rename and export each slice as its own file. The original is never changed.
- Effects bar and a robot voice modulator in the slice editor (plan amendments A3 and A4, development in progress, see `STATE.md`).
- Settings for save folder, file name pattern, themes, icon, bitrate, sample rate and more, with profile import and export.

## Tech stack

- Electron 38 for the interface (plain JavaScript, Inter and JetBrains Mono fonts).
- A C# helper on .NET 10, `tape-capture.exe`, using WASAPI process loopback and Media Foundation for MP3.
- DSP modules in `app/src/shared` for the voice effects. Proof and acceptance scripts in `tools/`.

## Requirements

- Windows 10 version 2004 or newer, or Windows 11.
- Node.js LTS (for npm) and the .NET 10 SDK to build the audio helper.
- Chrome was the only browser proven. Edge, Firefox, Brave, Opera and Vivaldi are listed but untested.
- MP3 needs Windows' Media Foundation encoder, which is missing on Windows N editions unless the Media Feature Pack is installed.

## Setup and install

1. `tools\setup-app.cmd` installs the interface (Electron and fonts).
2. `tools\build.cmd` builds `build\tape-capture.exe`. Success shows `EXIT capture=0 probe=0` in `proof\build.log`.
3. Double-click `Start TAPE.vbs` once. It writes the `TAPE.lnk` shortcuts.

TAPE is not packaged as an installer. It runs from `app\node_modules\electron`.

## Usage

- Start: double-click `Start TAPE.vbs` (no console window), or `npm start` inside `app/` with `npm run debug` for debug mode.
- Record or stop: Space or R. WAV or MP3: M. Slice editor: Ctrl+E. Settings: Ctrl+,. `?` shows all shortcuts.
- Recordings go to a `sounds` folder on the Desktop by default, named like `TAPE_2026-11-18_1455.wav` (`-02`, `-03` if the name is taken).
- Slices are saved next to the original, for example `TAPE_2026-11-18_1455_SLICE_01_intro.wav`.
- Proof scripts (results go to `proof\`): `tools\m6-run.cmd` (full run with launch and clean quit), `tools\m4-accept.cmd` (recorder), `tools\m5-run.cmd` (slice editor), `tools\m3-run.cmd` (capture engine, nothing but the browser leaks in), `tools\m13-run.cmd` and `tools\m14-run.cmd` (voice effects).

## Configuration

Settings are saved to `%LOCALAPPDATA%\TAPE\settings.json`, with reset per row, per section or all.

- General: save folder, file name pattern (`{date}`, `{time}`), show file after saving.
- Recording: default browser, start format, MP3 bitrate, sample rate (44.1 or 48 kHz), WAV bit depth.
- Appearance: theme (Graphite, Paper, Kammer), accent, text size, custom icon.
- Behavior: keep on top, confirm before closing while recording.
- Editor: edge fades, click to preview, Suggest threshold (-70 to -30 dB) and gap (0.2 to 5 s).
- Logging: level, open logs folder, copy diagnostics.

No environment variables or API keys. Logs are in `%LOCALAPPDATA%\TAPE\logs\` (`app.log` and `capture.log`, 5 MB x 5).

## Project structure

```
tape/
  app/          Electron app (src/main, preload, renderer, shared DSP)
  src/          C# projects: Tape.Capture (helper), Tape.Probe (test harness)
  tools/        setup, build and proof scripts
  docs/         architecture notes and helper protocol
  design/, proof/
  Start TAPE.vbs
  PLAN.md, ARCHITECTURE.md, STATE.md, CHANGELOG.md, KNOWN_ISSUES.md
```

## Troubleshooting

- File is silent: Chrome runs several processes. Pick the browser entry with the Playing pill, then record.
- "TAPE isn't set up on this PC yet": run `tools\setup-app.cmd`. "Audio helper hasn't been built yet": run `tools\build.cmd`.
- Build fails with a file in use: an old TAPE is still running. Run `tools\close-tape.ps1`.
- Recording is quiet: TAPE records exactly what the browser outputs, so raise the page or browser volume.

## Status and notes

Personal project. This repository is private.

- Version 1.0.0 shipped on 2026-11-18. Later voice effects work (M13 and M14) is newer than the version in `package.json`, and `STATE.md` says M14 step 2 was verified in a VM but not yet run on Windows.
- Browser audio only. There is no system-wide or microphone recording.
- `tools/` contains a few stray `.fuse_hidden*` files that can be deleted.