# Changelog — TAPE

## 1.0.0 — 2026-11-18 (M6 ship)
- Version 1.0.0 (app + helper). Helper protocol unchanged (v0.4).
- README, ARCHITECTURE, KNOWN_ISSUES, CHANGELOG.
- Doc comments on every public/exported function (JS + C#).
- `tools\m6-run.cmd` + `m6-ship.ps1`: launches TAPE from the MY AI APPS shortcut twice and proves splash, clean
  startup, clean quit, no leftover processes; then reruns recorder + editor acceptance. Sub-scripts skip their
  pauses when run from it (`TAPE_NOPAUSE`).
- Fix (test harness): settings audit reads hidden keys from the settings schema (`settings.userKeys()`)
  instead of a pre-editor hardcoded list.
- Proof: m6-ship 21/21, m4-accept 18/18, m5-proof 16/16, m5-accept 26/26.

## 0.5.0 — 2026-11-18 (M5 slice editor, Amendments A1 + A2)
- Slice editor window: open TAPE recordings or any WAV/MP3; drag to slice; Suggest splits on silence;
  per-slice rename; export WAV or MP3 next to the original as `_SLICE_NN[_name]`; original untouched.
- Click a slice to preview it (toggle in Settings ▸ Editor). Undo 200 steps. Edge fades.
- Settings ▸ Editor: edge fades, click to preview, Suggest threshold and gap.
- Fixes: unexported slices kept per file for the session; tab order stable while editing times;
  folder errors no longer repeat the error code; missing folder has its own message.
- Proof: m5-proof 16/16, m5-accept 26/26, Grant's manual pass.

## 0.4.0 — 2026-11-18 (M4 recorder app)
- Electron interface per approved mockup: splash, recorder, browser picker with Playing/Silent, WAV/MP3,
  meter + timer, three themes, Settings with every value, custom icon, Copy Diagnostics, keyboard shortcuts.
- Helper: MP3 via Media Foundation, live monitor, 44.1/48 kHz, 16/24-bit, 128–320 kbps, name pattern,
  save-failure recovery (Choose folder / retry / discard).
- `Start TAPE.vbs` and auto-written `TAPE.lnk` shortcuts.
- Fixes: layout clipping with long paths, themed scrollbars, waveform not shrinking after maximize → restore.
- Proof: m4-proof A–D, m4-accept 18/18, Grant's window checks.

## 0.3.0 — 2026-11-18 (M3 capture engine)
- tape-capture.exe records Chrome only via WASAPI process loopback; silence padded to wall clock.
- Proof: 30.033 s file for 30.033 s wall time; other app's tone absent.
