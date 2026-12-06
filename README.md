# TAPE

Records what your browser plays — nothing else — and saves it as WAV or MP3.
Other apps (Spotify, games, Teams, system sounds) never end up in the file.
Includes a slice editor: cut a recording (or any WAV/MP3) into named parts, each saved as its own file.

Windows 10 (2004) or newer / Windows 11. Version 1.0.0.

## Run
Double-click **TAPE** in `Desktop\MY AI APPS` (or `Start TAPE.vbs` in this folder).
No console window. TAPE rewrites both `TAPE.lnk` shortcuts on every launch, so they always point at
this folder and show the current icon.

- **Record / Stop** — Space or R. The browser list shows every running browser with a *Playing* / *Silent* pill;
  TAPE follows the one that's playing until you pick one yourself.
- **WAV / MP3** — M. MP3 is encoded when you press Stop (progress shown; Cancel keeps the WAV).
- **Edit** — Ctrl+E or the scissors button opens the slice editor.
- **?** shows every shortcut, in both windows.

Files go to `Desktop\sounds` as `TAPE_2026-11-18_1455.wav` (`-02`, `-03`… if the name is taken).
Silent stretches are kept, so a 10-minute recording is 10 minutes long.

### Slice editor
1. Open a TAPE recording from the list, use **Import WAV or MP3…**, or drop a file onto the window.
2. Drag on the waveform to make a slice, or press **Suggest** to split on silence (threshold and gap are adjustable).
3. Click a slice to hear it (click again to stop). F2 renames, Del deletes, Ctrl+Z undoes.
4. **Export** — choose WAV or MP3. Slices save next to the original:
   `TAPE_2026-11-18_1455_SLICE_01_intro.wav`. The original is never changed.

## Install (new PC)
Needs **Node.js LTS** (for `npm`) and the **.NET 10 SDK** (for the audio helper).
1. `tools\setup-app.cmd` — installs the interface (Electron + fonts). Works around Electron's broken unzip on this PC.
2. `tools\build.cmd` — builds `build\tape-capture.exe`. Result line `EXIT capture=0 probe=0` in `proof\build.log`.
3. Double-click `Start TAPE.vbs` once — that writes the shortcuts.

## Configure
Everything is in **Settings** (Ctrl+,). Changes apply immediately and are saved to
`%LOCALAPPDATA%\TAPE\settings.json`. Import / export profiles and reset per row, per section, or all.

| Section | Settings |
|---|---|
| General | Save folder · file name pattern (`{date}` `{time}`) · show file in Explorer after saving |
| Recording | Default browser · start format (last used / WAV / MP3) · MP3 bitrate 128–320 kbps · sample rate 44.1/48 kHz · WAV bit depth 16/24 |
| Appearance | Theme Graphite / Paper / Kammer · accent · text size · custom app icon (.ico/.png/.svg, stored by copy) |
| Behavior | Keep on top · ask before closing while recording |
| Editor | Edge fades (removes clicks at cut points) · click a slice to preview · Suggest default threshold (−70…−30 dB) and gap (0.2–5 s) |
| Logging | Log level · Open Logs Folder · Copy Diagnostics |

## Troubleshoot
| Symptom | Cause | Fix |
|---|---|---|
| File is silent | Chrome runs 2+ root processes and the silent one was picked | Pick the browser with the **Playing** pill, then Record |
| Recording is quiet | TAPE records exactly what the browser outputs | Raise the video's volume, or Chrome in the Windows Volume Mixer |
| "TAPE isn't set up on this PC yet" | Electron not installed | Run `tools\setup-app.cmd` |
| "TAPE's audio helper hasn't been built yet" | `build\tape-capture.exe` missing | Run `tools\build.cmd` |
| "…won't let TAPE write there" / "can't find that folder" | Save folder is protected, gone, or on a missing drive | Settings ▸ General ▸ Save folder. The failed recording waits — **Choose folder** saves it |
| "Windows' MP3 encoder isn't available" | Windows N edition without Media Foundation | Record as WAV, or install the Media Feature Pack |
| "Recording one app's audio needs Windows 10 (2004)…" | Older Windows | Update Windows |
| Build fails: file in use | An old TAPE is still running and holds the helper | `tools\close-tape.ps1` (the test scripts do this for you) |
| Shortcut shows a blank icon | Custom icon file was deleted | Open TAPE once — it falls back to the bundled icon and rewrites the shortcut |

## Logs
`%LOCALAPPDATA%\TAPE\logs\` — `app.log` (interface) and `capture.log` (audio helper), 5 MB × 5 rotation.
Line format: `time | LEVEL | module.function:LINE | session | message`. Each launch has its own session id.
**Copy Diagnostics** (Settings ▸ Logging, or on any error) copies the last 200 lines + version + settings.

## Tests (proof scripts)
| Script | Proves |
|---|---|
| `tools\m6-run.cmd` | Everything below + launch from the MY AI APPS shortcut twice, clean quit, no leftover processes |
| `tools\m4-accept.cmd` | Recorder: splash, keyboard, every setting, persistence, custom icon + fallback, real error, layout/resize |
| `tools\m5-run.cmd` | Slice editor: exact slice lengths, WAV + MP3, names, original untouched, UI acceptance |
| `tools\m4-proof.cmd` / `m3-run.cmd` | Capture engine: Chrome only (test tone from another app never leaks), length = wall clock |

Results land in `proof\`. More: `ARCHITECTURE.md`, `KNOWN_ISSUES.md`, `CHANGELOG.md`, `docs\PROTOCOL.md`.
