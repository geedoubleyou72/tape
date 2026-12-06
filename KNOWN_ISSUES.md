# Known issues — TAPE 1.0.0

## Unverified
- **Edge, Firefox, Brave, Opera, Vivaldi capture.** Listed and selectable; only Chrome was proven (M3/M4).
  The same process-tree capture should work, but Firefox's audio process layout differs. Test once before relying on it.

## Limits (by design)
- Browser audio only — no system-wide or microphone recording.
- No volume normalize: the level is whatever the browser outputs.
- Slices that aren't exported live only until TAPE closes (the close prompt warns).
- The editor's library hides any file whose name contains `_SLICE_NN`, including your own files named that way.
- Not packaged as an installer: TAPE runs from `app\node_modules\electron`. Moving the folder is fine (shortcuts rewrite
  on next launch); deleting `node_modules` needs `tools\setup-app.cmd` again.

## Environment quirks
- Windows N editions lack the MP3 encoder → TAPE says so and records WAV.
- Electron's npm unzip stops after one file on this PC; `setup-app.cmd` unpacks the cached zip with Windows `tar`.
- Claude's computer use can't select TAPE (not an installed app), so UI acceptance runs through the app's own
  `--accept` harness instead of outside screenshots.
