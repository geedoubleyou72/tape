# TAPE — Design System

Version 1 · 2026-11-18 · Owner: design-engineer · Proof: `design/tape-mockup.html`
The mockup is a design proof, not app code. The build implements from this file.

---

## 1. Layout grammar

**Overrule on record.** The DESIGN LAW shell rule (dominant canvas with docked, collapsible
panels) is wrong for TAPE: it is one task with two controls, so docked panels would be empty
chrome. It is replaced by a **single compact utility window**.

| Row | Height | Content | Notes |
|---|---|---|---|
| Titlebar | 32 | Reel mark, `TAPE`, shortcuts button, settings button, native caption overlay | Electron `titleBarStyle:'hidden'` + `titleBarOverlay` (138 px reserved on the right) |
| Source | 48 | Browser picker (left), WAV/MP3 segmented control (right) | Both are locked while recording |
| Canvas | flex | Waveform plus an L/R meter strip (34 px) | All in-canvas states render here as overlays |
| Transport | 72 | Record/Stop (48 px), timer and spec line, destination and open-folder button | |
| Footer | 32 | Last file, or a first-run hint | Mono filename; truncates in the middle-out direction |

- Window: default 520×368, minimum 440×320, freely resizable. Size and position persist in settings.
- Horizontal padding is 16; everything sits on an 8 pt grid.
- Sheets (Settings, Shortcuts) slide up over the window below the titlebar on a scrim. Focus is trapped inside, and Esc closes them.
- Splash is its own 360×240 frameless window, shown within 500 ms. It fades out, then the main window shows.

## 2. Typography — DECIDED: Inter + JetBrains Mono

| Role | Font | Size / weight | Use |
|---|---|---|---|
| UI body | Inter | 13 / 400–500 | Labels, buttons, settings rows |
| Label | Inter | 12 / 500 | Controls, overlay body |
| Caption | Inter | 11 / 500 | Spec line, pills, section headers (uppercase, +0.08em) |
| Title | Inter | 15 / 600, −0.01em | Overlay and sheet titles |
| Timer | JetBrains Mono | 28 / 500, tabular, −0.02em | Elapsed time |
| Data | JetBrains Mono | 11 / 400 | Filenames, paths, log details |

- Both fonts are SIL OFL and **bundled locally as woff2**. There is no network fetch in the app.
- A text scale of 100 / 110 / 125 % applies through `--text-scale`.
- Fallbacks: Segoe UI, then Cascadia Mono / Consolas.

## 3. Color

### Themes

Three themes ship: **Graphite** (default), **Paper** and **Kammer**. Tokens are named by role:

- `--window`, `--surface-base | raised | sunken | hover`
- `--hairline | hairline-strong`
- `--text-1 | 2 | 3`
- `--sheet`, `--sheet-scrim`
- `--wave-idle`

### Accent — DECIDED: Amber `#F2A93B`

Alternates offered in Settings: teal `#2BB3A3`, ice `#5AA9F0`, lime `#A6E22E`.

| Token | Role |
|---|---|
| `--accent` | Fills: selected segment, primary button |
| `--accent-ink` | Text on accent fills |
| `--accent-text` | Links and accent-colored text (darkened on Paper) |
| `--accent-mark` | Non-text marks: recording waveform, progress, toggle-on, focus ring, titlebar mark (darkened on Paper) |
| `--accent-soft` | Reserved (not used in v1) |

**Accent may be used for:**
- The selected segment
- The primary button (one per view)
- Links
- The recording waveform
- Progress bars
- Toggle-on
- The focus ring

**Accent must never be used for:**
- Body text
- Large backgrounds
- Errors or warnings
- The record button
- Meters

### Semantic colors (never decorative)

| Token | Value | Meaning |
|---|---|---|
| `--rec` | `#FF453A` | Recording only: the record button core and the rec dot |
| `--ok` | `#32D74B` | Source is playing; saved check |
| `--warn` | `#FFB340` (Paper `#A35F00`) | Recoverable problem |
| `--err` | `#FF6961` (Paper `#C4261C`) | Destructive action, field error |
| Meters | `#32D74B`, then `#FFD60A`, then `#FF453A` | Fixed level scale |

### Contrast (computed with the WCAG 2.x formula)

| Pair | Graphite | Paper | Kammer |
|---|---|---|---|
| text-1 / window | 15.60 | 15.33 | 14.99 |
| text-2 / window | 7.82 | 6.66 | 8.11 |
| text-3 / window | 5.62 | 5.36 | 5.52 |
| text-3 / sunken | 5.85 | 4.95 | 5.75 |
| err text / raised | 5.47 | 5.77 | 5.64 |
| warn icon / sunken (≥3) | 10.65 | 4.17 | 10.83 |
| accent-ink / amber fill | 9.09 | 9.09 | 9.09 |
| accent-text / window (amber) | 9.12 | 5.55 | 9.29 |
| accent-mark / sunken (amber, ≥3) | 9.51 | 5.12 | 9.67 |

- All four accents pass for every text pair, on every theme, at 4.5 or higher.
- On Paper, the bright accent *fill* against sunken surfaces measures 1.3–2.2, so it is never used alone as a mark. The selected segment carries a 1 px `--accent-mark` border instead (5.1 or higher).

## 4. Spacing, radii, elevation, layers

| Group | Values |
|---|---|
| Spacing | 4 · 8 · 12 · 16 · 24 · 32 |
| Radii | Window 8 (the Windows 11 OS corner) · panel 12 · sheet 12 (top) · popover 10 · control 7 · segment thumb 5 · pill 999 |
| Elevation | `--shadow-window` (3 layers) · `--shadow-pop` (2 layers). No hard drop shadows. |
| Z-layers | canvas 1 · overlay 10 · popover 20 · sheet 30 · toast 40 · splash 50 |

## 5. Motion

| Transition | Trigger | Duration | Curve | Reduced motion |
|---|---|---|---|---|
| Record core: circle to square | Record / Stop | 240 | spring `cubic-bezier(.2,.9,.25,1.12)` | Instant swap |
| Segment thumb slide | Format change | 240 | spring | Instant |
| Canvas overlay in/out | State change | 240 | ease-out `cubic-bezier(.2,.8,.2,1)` plus 4 px rise | Fade only, 1 ms |
| Popover | Open browser picker | 160 opacity / 240 scale from .98 | ease-out / spring | Instant |
| Sheet up/down | Settings, Shortcuts | 420 | spring | Instant |
| Toast | Saved, copied | 240 in, 2.4 s hold | spring | Instant, same hold |
| Theme / accent change | Settings | 420 bg, live | ease-out | Instant |
| Rec dot pulse | While recording | 1.2 s loop | ease-in-out | Solid dot |
| Waveform scroll | Live audio | 30 fps | linear | 4 fps update, no scroll smoothing |
| Splash | Launch | See timeline below | | Static logo, real progress |

**Splash timeline:**
- 0 ms: reels scale and rotate in (520 ms spring; the second reel starts 90 ms later), then spin at 2.4 s per turn.
- 260–380 ms: the TAPE letters rise in, one every 40 ms.
- 460 ms: the progress bar appears.
- 500 ms: the status line appears.
- Each real step updates the bar and the status line: helper 34 %, browsers 70 %, settings 100 %.
- Fade out over 420 ms.
- If startup fails, the splash switches to the error panel.

## 6. States

| Screen | Empty / first-run | Loading | Error | Keyboard |
|---|---|---|---|---|
| Main | "No browser is open" with **Open Chrome**; Record disabled; footer "Open a browser to start" | Splash with real steps; MP3 encoding shows a determinate bar, time-of-total and Cancel (which keeps the WAV) | Browser closed mid-recording (partial file saved, **Show in folder**); can't save (temp file kept, **Choose folder… / Try again**); both offer **Show details**, which opens the log excerpt | Space/R, M, B, Ctrl+O, Ctrl+, , ?, Esc |
| Splash | n/a | Status names the current step | "The audio helper didn't start" plus cause, **Try again**, **Copy diagnostics** | Enter retries |
| Settings | Defaults; per-row reset arrow appears once a value changes | n/a | Inline field error that states the rule in words (file-name pattern) | Tab order top to bottom, focus trapped, Esc closes |
| Silent source | Flat line plus "open but silent · recording still works" | n/a | n/a | Same as main |

## 7. Components

| Component | Specification |
|---|---|
| **Record button** | 48 px circle, raised surface, hairline border. Core is 20 px `--rec` circle; while recording it becomes a 16 px square with 4 px radius. States: rest, hover (surface-hover), active (scale .94), focus (ring), disabled (core turns text-3 at 60 %), recording. |
| **Browser picker** | 30 px height, max width 300, globe icon, label, status pill (Playing / Silent / Not running), chevron. Popover lists only running browsers, with arrow-key navigation and a check mark on the current one. Disabled while recording. |
| **Segmented WAV/MP3** | 28 px; sunken track, accent thumb with ink text. Disabled while recording at 50 % opacity. |
| **Overlay** | Icon, title (15/600), body (12, max 360 px), up to 3 actions. Error overlays are left-aligned with the icon beside the title. |
| **Button** | Variants: default, primary (one per view), ghost, danger. 28 px tall, radius 7. States: rest, hover, active (.97), focus, disabled. |
| **Settings row** | Label and one-line description, reset arrow (only after a change), control. Grouped inset, radius 10. Section header has an optional "Reset section". |
| **Toggle** | 36×22; uses `--accent-mark` when on; spring knob. |
| **Toast** | Pill above the transport, check icon in ok color, 2.4 s. |
| **Meters** | 6 px L/R bars with a fixed 3-color scale and a peak hold line that decays 1 % per frame. |

## 8. Accessibility

**Focus order (main):**
1. Shortcuts
2. Settings
3. Browser picker
4. WAV
5. MP3
6. Canvas actions (when present)
7. Record
8. Open folder
9. Footer link

**Rules:**
- Focus ring: 2 px `--accent-mark` with 2 px offset, visible on keyboard focus only.
- Target sizes: Record 48; all other controls 28 or larger. Swatches are 20, with the row as a keyboard radiogroup.
- Every icon-only button has an `aria-label` and a tooltip that includes its shortcut.
- Live regions: toast is `role=status`; error overlays are `role=alert`.

## 9. Do / don't

| Do | Don't |
|---|---|
| Red only on the record core and the rec dot | Red accent, or red for "selected" |
| Amber waveform only *while recording* (gray while listening) | An amber waveform while idle, which suggests it's recording |
| "Can't save to Desktop\sounds — Windows says the folder is read-only…" | "Error: UnauthorizedAccessException" in the UI |
| Show partial-save outcomes ("saved the 2:14 it captured") | A silent stop, or "Recording failed" |
| `TAPE_2026-11-18_1012.mp3` in mono | Proportional filenames where 1/l/I get confused |

## 10. Decision log

| # | Decision | Rejected | Why |
|---|---|---|---|
| D1 | Compact single window | Docked-panel shell | One task; panels would be empty chrome |
| D2 | Inter + JetBrains Mono | Geist pair, Plex pair | Closest to SF Pro; best hinting at 11–12 px on Windows; mono stops timer jitter |
| D3 | Amber accent | Teal, ice, lime (kept as options) | Tape-deck/VU association; clear of the red recording signal |
| D4 | Live "listening" waveform before recording | Blank canvas until Record | Proves TAPE hears the browser before you commit |
| D5 | MP3 encodes on Stop from a temp WAV, with Cancel keeping the WAV | Streaming MP3 encode | Simpler and crash-safe; Cancel is a real fallback |
| D6 | Format and browser locked while recording | Switching mid-recording | One file, one format; avoids split-file ambiguity |
| D7 | `--accent-mark` split from `--accent` | One accent token | Light theme failed 3:1 for marks (1.3–2.2) |
| D8 | Browser picker lists running browsers only | A full static list | Choosing a closed browser is a dead end |

## Self-audit (findings fixed before handoff)

- Browser name truncated to "Google …" because a spacer was competing for width. Fixed: the picker sizes to its content (max 300).
- Underscores in mono filenames were clipped by line-height 1 inside an overflow box. Fixed: line-height 1.5.
- The empty-state footer said "Press Space to record" while Record was disabled. Fixed: "Open a browser to start".
- Paper contrast failures: err 2.35, warn icon 1.48, text-3 4.40, accent marks 1.3–2.2. Graphite text-3 was 4.22. All fixed (values above).
- Waveform rendered half-empty on entering a state. Fixed: buffer prefilled.

## Unverified

- Fonts: the render used Inter and a fallback mono, because JetBrains Mono was not available offline in the render environment. The app bundles it.
- The real Windows caption overlay, snap and drag behavior, and multi-monitor DPI scaling are app-stage checks. The mockup draws the caption buttons only.

---

# A1 — Slice Editor (design pass, awaiting approval)

Version A1-draft rev 2 (A2 naming/location) · 2026-11-18 · Owner: design-engineer · Proof: `design/editor-mockup.html`
Scope: PLAN.md amendment A1 only. The recorder (v1, approved) changes in two places (§A1.9). Everything else in v1 stands.
Typography (D2) and accent (D3) are settled for this project and are reused, not reopened.

## A1.1 Layout grammar

**No overrule here.** The DESIGN LAW shell (dominant canvas + docked, collapsible panel) is right for the editor: there is a real work surface (the waveform) and a real inspector (the slices). D1's compact window stays the recorder's shell only.

The editor is a **second window**, opened from the recorder. Default 1100×660, minimum 820×480, size/position/panel width persisted.

| Zone | Size | Content |
|---|---|---|
| Titlebar | 32 | Reel mark · `TAPE` · `Editor` · file name (mono, ellipsis, full path in tooltip) · unsaved dot · Shortcuts · caption overlay |
| Toolbar | 44 | Open ▾ · Play/Pause · Play slice · time readout (mono 15) · Zoom −/level/+ · Fit · ⟶ · Undo · Suggest slices · panel toggle |
| Canvas | flex | Overview strip (40, whole file, drag frame to pan) · ruler (22) · waveform (flex) |
| Splitter | 1 (6 px hit) | Drag or ←/→ when focused. Panel 240–420, default 300 |
| Slices panel | 300 | Header (count, Clear all) · Suggest card (only while suggesting) · list (scrolls, min 96) · selected-slice detail · export footer |
| Status bar | 28 | Source spec (rate · depth · channels · format) · duration · size · selected length · contextual hint |

- Panel collapses with Ctrl+\ (spring, 420 ms). Opening Suggest re-opens it.
- **Compact rule:** when the panel is shorter than 470 px (container query), the detail header, detail actions and the fades note hide; the list keeps ≥96 px (≈2.5 rows). Verified at 820×480.
- Overlays (library, loading, can't-open) cover the canvas + panel, never the toolbar, so Open stays reachable.

## A1.2 Waveform ink — three tiers (new rule)

| What | Ink | Why |
|---|---|---|
| Audio outside any slice | `--wave-ink` | Context, dim |
| Audio inside a slice | `--text-2` | Clearly "kept", neutral |
| Audio inside the **selected** slice | `--accent-mark` | The one thing you're acting on |
| While Suggest previews | outside `--wave-ink`, inside a preview slice `--text-2`, no accent | Preview is not a commitment |

Region **fill is atmosphere only** (1.1–1.8:1 against the canvas). Boundaries are carried by edges: 1 px `--accent-mark` on every slice, 2 px + a top edge on the selected one, numbered tag top-left (outlined; filled when selected). Handles are 12 px hit zones with a 6×28 grip that shows on hover/selection.

Playhead is `--text-1`, never red (red = recording only, v1 rule). Hover line is dashed `--text-3` with a mono time chip.

## A1.3 Tokens added

```css
/* per theme */
--wave-ink: #6A6A75 (graphite) | #86827A (paper) | #75624F (kammer);
/* per accent */
--accent-rgb: 242,169,59 (amber) | 43,179,163 (teal) | 90,169,240 (ice) | 166,226,46 (lime);
/* declared on body — they must resolve against the theme/accent vars there */
--region-fill: rgba(var(--accent-rgb), .12);
--region-fill-sel: rgba(var(--accent-rgb), .24);
--ghost-edge: var(--text-2);            /* dashed 1 px, Suggest preview */
--panel-w: 300px;                       /* 240–420, persisted */
--fs-micro: calc(10px * var(--text-scale));   /* ruler labels, threshold chip */
--fs-readout: calc(15px * var(--text-scale)); /* toolbar time */
--z-region: 2; --z-playhead: 3;
```
```json
{"wave-ink":{"graphite":"#6A6A75","paper":"#86827A","kammer":"#75624F"},
 "region-fill":"accent @ 12%","region-fill-sel":"accent @ 24%","ghost-edge":"text-2, dashed 1px",
 "panel-w":{"default":300,"min":240,"max":420},"fs-micro":10,"fs-readout":15,"z":{"region":2,"playhead":3}}
```
Why `--wave-ink` exists: v1's `--wave-idle` measures 2.87 / 1.76 / 2.45 on the canvas. Fine for the recorder's ambient "listening" trace; fails 3:1 where the waveform *is* the work. The recorder keeps `--wave-idle`.

## A1.4 Contrast (WCAG 2.x, computed; amber accent)

| Pair | Graphite | Paper | Kammer | Need |
|---|---|---|---|---|
| wave-ink / canvas (sunken) | 3.56 | 3.18 | 3.32 | 3 |
| slice wave (text-2) / region fill | 6.68 | 5.78 | 6.94 | 3 |
| selected wave (accent-mark) / selected fill | 5.89 | 4.52 | 6.01 | 3 |
| slice edge + tag text (accent-mark) / canvas | 9.51 | 5.12 | 9.67 | 3 / 4.5 |
| ghost edge (text-2) / canvas | 8.15 | 6.15 | 8.44 | 3 |
| playhead (text-1) / selected fill | 10.08 | 12.49 | 9.70 | 3 |
| tag ink / accent fill | 9.09 | 9.09 | 9.09 | 4.5 |
| times + captions (text-3) / panel (base) | 5.29 | 5.71 | 5.22 | 4.5 |
| field labels (text-2) / raised | 6.62 | 7.39 | 6.96 | 4.5 |
| region fill / canvas (not relied on) | 1.33 | 1.09 | 1.33 | n/a |

## A1.5 Components

| Component | Spec |
|---|---|
| **Slice (on waveform)** | DOM over canvas. Fill + 1 px edges; selected 2 px + top edge; tag chip 18 px mono (hidden when narrower than 30 px). Body drag = move (clamped between neighbours); edge drag = trim; click = select; click on empty audio = move playhead. Slices never overlap; min length 50 ms. States: rest, hover (fill 17%), selected, focus (2 px ring), ghost (dashed, non-interactive), exporting (locked). |
| **Slice row** | 24 px number chip · file name (mono, ellipsis on the LEFT so `SLICE_01_name.wav` always shows; bold from SLICE) · length (mono) · `start → end` (mono, text-3). Hover/selected/focus reveal Play + Delete (mouse only; keyboard uses Shift+Space / Del). Exporting replaces actions with a status: queued (dotted), writing (spinner), saved (ok check), failed (err ×). |
| **Slice list** | `listbox`, one tab stop (roving), ↑/↓ moves selection, selection scrolls the waveform to the slice if off-screen. |
| **Detail** | **Slice N name** (text field, optional, F2 or double-click the row; live preview of the full file name under it, left-ellipsis; Enter commits, Esc reverts; invalid input shows the rule in words and isn't saved) · Start / End time fields (mono `mm:ss.mmm`, ↑/↓ ±10 ms, Shift ±100 ms, steppers) · Play slice · Zoom to slice · Delete (icon, err). Inline error under the field states the rule in words ("Runs into the next slice. Latest is 00:22.350."). |
| **Export footer** | Format segmented WAV / MP3 (radiogroup, one tab stop, arrows switch) + "as source" or "320 kbps" · Save to = the original's folder (mono; folder button changes it for this export only) · "5 ms edge fades · Settings" · primary **Export N slices** (only primary in the panel). Disabled label: "Mark a slice to export". |
| **Suggest card** | Lives in the panel (not a popover, see D12). Quiet threshold −70…−30 dBFS (default −50) · minimum gap 0.2–5 s (default 1.0) · live result "Finds N slices, a to b" · warning line when it would replace existing slices ("Ctrl+Z brings them back") · Cancel / **Use these**. Waveform shows dashed ghosts + dashed threshold lines with a mono dBFS chip; existing slices dim to 35%. |
| **Library** | Empty-state view and the Open ▾ popover share one row: icon · mono name · duration · date (library only) · format pill. Import WAV or MP3… button. Drop target anywhere in the window (2 px dashed accent, "Drop to open"). |
| **Toolbar readout** | mono 15/500 tabular, `00:12.480 / 00:30.033`. |
| **Toast** | v1 toast plus an optional action button (Undo) and 4 s hold when it has one. Centered over the canvas, not the window. |

## A1.6 Behaviour rules the builder must not guess

- Names (A2): `{source}_SLICE_{NN}[_{name}].{ext}`, NN by **time order**, renumbered live after edits (2 digits, 3 when > 99). A typed name is appended and travels with the slice when the order changes. Name rules: ≤ 60 chars, none of `\ / : * ? " < > |`, no trailing dot/space.
- Destination (A2): the **same folder as the original**, no subfolder. Existing name → `-02` suffix (v1 collision rule). Unwritable (e.g. a read-only import location) → the folder error with **Choose folder…**.
- Suggest algorithm: per 10 ms block peak; a run is "quiet" when it stays below the threshold for ≥ min gap; sound runs < 0.5 s dropped; edges padded 50 ms before / 200 ms after, clamped to the midpoint of the neighbouring gap. On the real M3 file (`TAPE_2026-11-18_1138.wav`) this yields exactly the two music sections: 4.850–16.110 and 22.350–30.032.
- Undo/redo: every slice change (create, trim, move, delete, clear, suggest) in this window session; 200 steps. Closing the editor drops history (A1 OUT).
- Export runs off the UI thread, one slice at a time, original never opened for write. "Stop after this slice" keeps what's written. Partial failure lists the failed slice numbers and offers **Try the rest**.
- Unsaved dot in the titlebar = slices changed since the last successful export. Closing with the dot asks "Export N slices before closing?" (Export / Close without exporting / Cancel).
- Playback goes to the default output device; Play slice stops at the slice end and parks the playhead at the slice start.

## A1.7 Motion

| Transition | Trigger | Duration | Curve | Reduced motion |
|---|---|---|---|---|
| Panel collapse/expand | Ctrl+\, toggle | 420 | spring | Instant |
| Suggest card in/out, waveform recolor | S / Suggest | 240 | ease-out | Instant |
| Ghost update | Slider input | live (≤16 ms) | none | Same |
| Overlay in/out (library, loading, error) | State | 240 | ease-out + 4 px rise | Fade 1 ms |
| Open ▾ popover | Click / Ctrl+O | 160 opacity / 240 scale .98 | ease-out / spring | Instant |
| Handle grip reveal | Hover / select | 160 | linear | Instant |
| Export row status | Per slice | spinner 0.8 s/turn | linear | Static ring |
| Playhead | Playback | per frame | linear | 4 fps |
| Toast | Undo-able action | 240 in, 4 s hold | spring | Instant, same hold |

## A1.8 States

| Screen | Empty / first-run | Loading | Error | Keyboard |
|---|---|---|---|---|
| Editor (no file) | Library: "Open a recording" + 11 real recordings + Import + drop hint; toolbar except Open disabled | — | — | Ctrl+O, Tab through rows, Enter opens |
| Opening | — | Determinate bar, "Decoding MP3… 42%", "19:51 of 47:18", steps (decode → draw), **Cancel** | **This file can't be opened** — names the file, says nothing changed; **Open another file** / **Show details** (code + path in the log excerpt only) | Esc cancels |
| Opened, no slices | Panel: "No slices yet", how to make one, **Suggest slices**, I / O hint | — | — | Space, I, O, S |
| Slices | — | — | Field errors inline, in words | Full map (A1.10) |
| Export | Button disabled until ≥1 slice | Per-slice status + overall bar + "Stop after this slice" | **Can't save to sounds** (folder) — slices still marked; **Choose folder…** / Try again / Show details · **Saved 3 of 5** (partial) — **Try the rest** | Ctrl+E |
| Done | "Saved N slices next to the original in sounds. The original is untouched." **Show in folder** / Keep editing | | | |

## A1.9 Recorder changes (only these two)

1. Titlebar gains **Edit** (scissors, before Shortcuts) → editor on the library. Shortcut **Ctrl+E**.
2. Footer last-file line gains **Edit** → editor opened on that file.
3. Settings gains an **Editor** group: *Edge fades* (toggle, "5 ms fade in/out on every slice so cuts don't click", default on). Fade length is not exposed (A1 says toggle).

## A1.10 Keyboard map + focus order

Space play/pause · Shift+Space play slice · F2 rename selected slice (also double-click a row) · ←/→ playhead 0.1 s (Shift 1 s) · Home/End · I / O mark start/end at playhead (edits the selected slice, or creates one from I→O) · [ / ] previous/next slice · Del delete · S suggest · Z zoom to slice · Ctrl+= / Ctrl+− / Ctrl+0 zoom · Ctrl+wheel zoom at pointer · wheel pans · Ctrl+Z / Ctrl+Y · Ctrl+O open · Ctrl+E export · Ctrl+\ panel · ? shortcuts · Esc closes card/popover, else deselects.

Focus order (verified in the mockup with Tab): Open → Play → Play slice → Zoom − → Zoom + → Fit → (Undo when enabled) → Suggest → Panel toggle → Splitter → Clear all → slice list (one stop) → Name → Start → End → Play slice → Zoom to slice → Delete → Format (one stop) → Change folder → Export. Hidden overlays, popovers and sheets are `visibility:hidden` so they never take focus.

Targets: all controls ≥ 28 px tall except row actions (22×20, mouse-only duplicates of keys) and handles (12 px wide hit zone, full height).

## A1.11 Do / don't

| Do | Don't |
|---|---|
| Accent on the **selected** slice's audio only | Every slice amber (tested: a wall of amber; selection disappears) |
| Show `…1138_SLICE_02_chorus.wav` (left ellipsis, bold from SLICE) | `TAPE_2026-11-18_1138_SL…` (right ellipsis hides the only part that differs) |
| Suggest preview in the panel, waveform fully visible | A popover over the waveform it's previewing |
| "Runs into the next slice. Latest is 00:22.350." | "Invalid value" |
| White playhead | Red playhead (red means recording) |

## A1.12 Decision log (continues v1)

| # | Decision | Rejected | Why |
|---|---|---|---|
| D9 | Editor = second window with docked slices panel | Editing inside the recorder window | Different task, needs width; recorder stays a one-glance utility |
| D10 | Three-tier waveform ink | Accent for all sliced audio | Selection must read at a glance; amber everywhere was noise in the render |
| D11 | Slices never overlap; drag clamps at neighbours | Overlapping slices | Slicing = partitioning; overlap made edges ambiguous to grab |
| D12 | Suggest lives in the panel | Popover under the button | Popover covered the preview it exists to show (seen in render 1) |
| D13 | Slices saved next to the original, `SLICE` in the name | Subfolder under TAPE's save folder | **Grant, 2026-11-18 (A2)** |
| D17 | Per-slice name, appended after `SLICE_NN` | Name replaces the whole file name | Keeps source, SLICE and order in every file; Grant asked for SLICE in the name [reversible] |
| D14 | Session undo, 200 steps | No undo | A1 puts history *beyond the session* out, so in-session undo is in |
| D15 | Suggest padding 50 ms / 200 ms | Cut at threshold crossings | Attacks and decays sit below −50 dBFS; hard cuts clipped them [reversible] |
| D16 | `--wave-ink` new token | Reuse `--wave-idle` | wave-idle fails 3:1 (2.87 / 1.76 / 2.45) |

## A1.13 Self-audit (caught in renders, fixed)

- Region fill + ghost tokens declared on `:root` resolved to nothing (theme vars live on `body`). All slice fills were invisible. Moved to `body`.
- Panel content overflowed its 300 px column (grid min-content); Export button and End field clipped. Fixed with `minmax(0,1fr)` tracks.
- Slice names truncated the wrong end. Now left-ellipsis with the suffix bold.
- Suggest popover hid the ghost preview and the threshold chip. Moved into the panel (D12).
- Hidden grid children shifted rows, stretching the export footer during export. Explicit grid rows.
- Partial-export warning icon rendered at ~80 px (unsized SVG). Sized.
- Rev 2: right-to-left ellipsis moved the trailing backslash to the front (`\Desktop\sounds`). Wrapped in `<bdi>`.
- Rev 2: the Name field squeezed the list at default height. Dropped the detail's duplicate "Slice N + length" header; the label carries the number.
- Drag-to-create clamped against the slice being created (50 ms slices). Fixed; verified 5→10 s.
- Every row's hidden Play/Delete took a tab stop (246 stops at 82 slices). Now one stop per list.
- At 820×480 the list showed one row. Compact rule added (A1.1).
- Hidden library overlay and shortcuts sheet were still focusable. `visibility:hidden`.

## A1.14 Unverified

- Real audio playback, MP3 decode timing and Windows drag-drop are app-stage. Loading progress in the mockup is simulated.
- Rendered in Chrome 1100×660, 820×480 and 125% zoom with Inter + JetBrains Mono (bundled file). Real Windows DPI scaling and caption overlay are app-stage checks.
- 47-minute file is synthetic speech with realistic pauses (82 suggested slices), used to stress the list and overview.
- The close-with-unexported-slices prompt (A1.6) is specified, not mocked.

## A1.15 Change after approval
- D18 (Grant, 2026-11-18 15:57): click on a slice (waveform body or list row) = select AND play it (preview); click the playing slice again = stop, playhead parks at its start. Drag still moves/trims. Keyboard selection (↑/↓, [ ]) does not play. Settings > Editor > "Click a slice to hear it" (default on) turns it off. Supersedes "click = select" in §A1.5.


---

# A3 — Effects Bar (APPROVED by Grant 2026-11-27 21:27)

Version A3-draft rev 1 · 2026-11-27 · Owner: design-engineer · Proof: `design/editor-fx-mockup.html` (the A1 editor with the bar docked; the A1 states still work from the first switcher row, the A3 states are on the second).
Scope: PLAN.md amendment A3 only (answers Q1–Q5). The recorder doesn't change. A1 and A2 still apply except for the deltas in §A3.10. Typography (D2), accent (D3) and tokens are reused as they are.

**The decision this pass makes:** the bar is a **signal path, not a control panel**. The strip *is* the routing diagram. Effects sit in the order the audio goes through them, a wire runs between them, the drums visibly join after the effects, and "Original" draws the path skipping the rack. Each effect's panel shows a small scope of what its settings do (the repeats, the sweep, the sub's decay) instead of a wall of knobs. You can read what a slice will sound like from the strip alone without opening anything.

## A3.1 Layout grammar

**No overrule.** The bar docks under the waveform, inside the canvas column. The slices panel keeps its full height and the export footer stays where it is.

| Zone | Size | Content |
|---|---|---|
| Grip | 8 (in the gap above the bar) | Drag, or ↑/↓ when focused, to resize the body. 112–320, default 176, persisted |
| Head | 36 | `EFFECTS` · target (slice chip + name, or **Whole file**) · `plays 5.365 s` (only when Tape speed ≠ 1) · clipping chip (only when clipping) · Preset ▾ · Loop · **Original / Effects** · Reset all · Collapse |
| Strip | 54 | Effect chips in signal order, then the join (+), Drums, Output, and an L/R output meter (68) |
| Body | 112–320 | Selected effect: header row (name · on/off switch · one-line description or the "Off" note · Reset), then its controls. Effects with a scope get a 200–280 scope column on the right |

- **Collapsed = head + strip (88 px), never hidden** (D20). The strip says what's on, and Original/Effects stays reachable.
- **Signal order is fixed** (D19): Pitch → EQ → 808 Tone → Chorus → Flanger → Echo → Delay → ⊕ 808 Drums → Output. Chips are numbered 1–9 in that order.
- **Width rules** (container query on the bar):
  - Over 900 px: full names and a one-line value on every chip.
  - 700–900 px: short names (`Flange`, `Drums`, `Out`) plus values. This is the default at 1100×660, where the bar is about 773 px.
  - Under 700 px: chips show the name with the light under it, and values hide. Scopes hide. The drums' voice settings and Swing move into a **Kick ▾** popover. Panel grids drop to one column.
  - Under 560 px: the target's name, the join glyph and the meter readout shrink.
- **Height rule:** when the window is under 600 px tall with the bar open, the overview strip hides, the waveform's minimum drops from 120 to 96, and the module header row hides (except on Drums, where it holds Tempo). Verified at 820×480.
- Overlays (library, loading, can't-open) cover the bar too. Popovers (presets) open upward when there's no room below.

## A3.2 What each effect contains

All ranges are inclusive. "Fine" is the Ctrl step or the Shift-drag step.

| # | Effect | Controls (default) | Scope / readout |
|---|---|---|---|
| 1 | **Pitch** | Pitch −12…+12 st, step 1, fine 0.1 (0) · Tape speed 0.50–2.00×, log (1.00×) · quick picks −12 −7 −5 −2 0 +2 +5 +7 +12 and 0.5 0.75 0.85 1 1.15 1.25 1.5 2× | Live sentences: "Length stays 6.680 s…" / "Sounds −2.8 st, plays 7.859 s instead of 6.680 s." |
| 2 | **EQ** | 10 vertical faders: 31 62 125 250 500 1k 2k 4k 8k 16k, ±12 dB, 0.5 dB steps (Shift 3 dB) | Response curve behind the faders, plus the live output spectrum while playing |
| 3 | **808 Tone** | Sub 0–100% (50) · Tune 30–80 Hz (45) · Boom 50–2000 ms, log (400) · Drive 0–100% (20) · Punch 0–100% (30) | Sub wave under one hit: tune, decay, drive, punch |
| 4 | **Chorus** | Rate 0.10–5.00 Hz, log (0.80) · Depth 0–100% (40) · Mix (35) · Voices 2 / 3 / 4 (3) | One drift line per voice, over 4 s |
| 5 | **Flanger** | Rate 0.05–5.00 Hz, log (0.25) · Depth (60) · Feedback −95…+95% (+50) · Mix (50) | Sweep over 4 s |
| 6 | **Echo** | Time 50–1500 ms, log (380) · Repeats 1–12 (4) · Tone 1–12 kHz, log (4.5 kHz) · Mix (30) | Repeats as bars that fade and darken |
| 7 | **Delay** | Milliseconds / **Sync to tempo** (sync) · Note 1/4, 1/8, 1/8 dot, 1/16, 1/4 trip (1/8 dot) shown as "= 375 ms at 120 bpm" · Time 1–2000 ms, log (250, only in ms mode) · Feedback 0–95% (35) · Mix (25) · Ping-pong (on) | Repeats; with ping-pong, L above the line and R below |
| 8 | **808 Drums** | Header: Tempo 60–200 bpm (120) · Tap · Swing 0–60% (0) · Level −24…+6 dB (−6). Grid: Kick, Snare, Clap, Closed hat, Open hat, Cowbell × 16 steps (one bar). Voice inspector: Tune ±12 st · Decay 30–2000 ms · Level | The current step is outlined while playing |
| 9 | **Output** | Volume −24…+12 dB, 0.5 steps (0) · Limiter on/off (on) · Ceiling −6…0 dBTP (−1.0, shown only when on) | Large L/R meter, peak, limiter reduction |

Output has no power light. It is always last and is neutral at 0 dB.

## A3.3 Behaviour rules the builder must not guess

- **Target (Q1).** The bar edits the selected slice's chain. With no slices, it edits **Whole file**. With slices but none selected, the body says **Pick a slice** and offers **Select slice 1**. Every slice has its own chain. Switching slices swaps the bar, and the selected module stays the same.
- **What you hear:**
  - **Play** runs each slice through its own chain. Gaps between slices play dry.
  - **Play slice** loops the slice while **Loop** is on (default on, `L`). Loop only applies when the bar is open.
  - **Original / Effects** (`B`) switches the whole playback path instantly, at the same position.
- **True bypass.** A chain is *neutral* when every effect is off and Volume is 0 dB. A neutral chain is skipped entirely, limiter included, so it exports exactly like A1 (a straight copy). This is the A3 done-criterion "all off = source within −90 dB". The limiter acts only on a non-neutral chain (D26).
- **Editing an off effect** changes its settings without switching it on (D27). The header says "Off — you won't hear X until it's on. Settings still change."
- **Tape speed** changes output length. The slice on the waveform stays in source time, and its row length doesn't change. The head and the status bar show the new length (`slice 1: 4.560 s → 5.365 s at 0.85×`).
- **Drums:**
  - The pattern starts at the slice start (or 0:00 for the whole file), is one bar of 16 sixteenth-notes, and repeats to the slice end. The last bar is cut at the slice end, with no tail past it.
  - Drums join after Delay and before Output, so Pitch and Tape speed never retime them.
  - Drums are part of the slice's chain and its preset, and they are rendered into the export.
  - The sound is synthesized, with no samples (Q3).
- **Delay sync** uses that slice's 808 tempo, which is one tempo per slice (D31).
- **Export (A1 footer, relabelled):**
  - The button reads `Export 3 slices · 2 with effects`.
  - With no slices and a non-neutral whole-file chain, it reads **Export with effects** and adds a **Name** row: `{source}_FX.{ext}` (D28, reversible). The collision rule (`-02`) and the folder rule are A2's.
  - Rendering is offline, through the same chain description the preview uses (kill criterion in PLAN A3), one slice at a time.
  - While exporting, the bar locks and shows the chain being rendered: "Rendering slice 1 of 3 through Pitch → 808 Tone → Output" with a bar. A slice with a neutral chain says "saving it as a straight copy".
- **Render failure** is reported per slice in the A1 partial-failure card, with a human cause and **Try the rest**. TAPE selects the failed slice and opens the effect that failed, so the fix is on screen ("turn off Pitch on that slice"). A partly written file is removed.
- **Undo.** Effect changes share A1's session undo (200 steps). A drag or a run of key steps coalesces into one step (700 ms). Loading a preset, Copy to all, and Reset are single steps with an **Undo** toast.
- **Unsaved dot.** Any effect change since the last export counts.
- **Presets (Q5):**
  - A preset is a whole chain: every effect, on/off, EQ, delay mode, drum pattern and voices.
  - **Save** names it (A1 name rules, max 60). A taken name shows "You already have “Lo-fi radio”. **Replace it** or pick another name." Replacing is the only overwrite, and it needs that click.
  - **Load** replaces the target chain (undoable).
  - **Delete** is the trash icon on hover or focus, or Del on a row, followed by an Undo toast.
  - Four **built-ins** are read-only: Telephone, Slowed + boom, Wide chorus, Dub echo (D29).
  - **Copy to all N slices** puts this chain on every slice.
  - The head shows the loaded preset's name, then `· edited` after any change. It shows **Custom** for a hand-built chain and **Presets** when nothing is on.
  - Storage is `%LOCALAPPDATA%\TAPE\presets\presets.json`. If that file is unreadable, it is kept as `presets.broken.json`, a WARNING is logged, and only the built-ins are listed (shown as a banner in the popover).
- **Clipping.** When the limiter is off and the output peak goes over 0 dBFS, the meter shows `CLIP` (warn). The head shows **Clipping +x.x dB** with **Turn on limiter**. Nothing is changed without that click.
- **The waveform shows the source, never the processed audio** (D25). The result is carried by the meter, the scopes and `plays …`.

## A3.4 Tokens added

```css
.fx            { --fx-body: 176px; }        /* body height 112–320, persisted (editor.fxBody) */
/* rows: head 36 · strip 54 · body var(--fx-body); collapsed body 0 */
/* chip min width 64 (Out 74); short labels < 900 px; stacked < 700 px (container fx) */
/* drum step off border = var(--wave-ink) (A1 token, ≥3:1 on base) */
/* no new colors: LED-on, selected-chip tab and step-on use --accent / --accent-mark (D30) */
```
```json
{"fx":{"head":36,"strip":54,"body":{"default":176,"min":112,"max":320},"collapsed":88,
 "chip":{"minW":64,"outMinW":74},"meter":{"w":68,"narrowW":44},"scope":{"min":200,"max":280},
 "breakpoints":{"shortLabels":900,"stacked":700,"tiny":560,"shortWindowH":600}}}
```

## A3.5 Accent rules (additions to v1)

**Accent may be used for these new roles** (D30):
- Effect light **on**: toggle-on.
- The selected chip's 2 px **tab**: the selected-segment analogue.
- Drum **step on**: toggle-on. Paper adds a 1 px `--accent-mark` border, per the v1 rule.
- The on/off **switch**.

**Accent must never be used for:**
- Value-bar fills
- EQ curve
- Scopes
- Spectrum
- Meters
- Clip warnings

Value-bar fills, the EQ curve, scopes and the spectrum stay neutral (`--surface-hover` fill and `--text-2` lines).

## A3.6 Contrast (WCAG 2.x, computed; amber)

| Pair | Graphite | Paper | Kammer | Need |
|---|---|---|---|---|
| chip name text-2 / raised | 6.62 | 7.39 | 6.96 | 4.5 |
| chip name on text-1 / raised | 13.21 | 17.01 | 12.86 | 4.5 |
| chip value text-3 / raised | 4.76 | 5.95 | 4.74 | 4.5 |
| light on accent-mark / raised | 7.73 | 6.16 | 7.97 | 3 |
| light off ring text-3 / raised | 4.76 | 5.95 | 4.74 | 3 |
| selected tab accent-mark / base | 8.60 | 5.90 | 8.77 | 3 |
| value-bar label text-2 / sunken | 8.15 | 6.15 | 8.44 | 4.5 |
| value-bar label text-2 / fill | 5.95 | 5.82 | 6.33 | 4.5 |
| value text-1 / fill | 11.86 | 13.39 | 11.70 | 4.5 |
| value position line text-2 / sunken | 8.15 | 6.15 | 8.44 | 3 |
| EQ thumb border text-3 / base | 5.29 | 5.71 | 5.22 | 3 |
| EQ curve text-2 / base | 7.37 | 7.09 | 7.66 | 3 |
| drum step off border wave-ink / base | 3.21 | 3.67 | 3.02 | 3 |
| drum step on: fill / base (border on Paper) | 8.60 | 5.90 | 8.77 | 3 |
| current step text-1 / raised | 13.21 | 17.01 | 12.86 | 3 |
| scope trace text-2 / sunken | 8.15 | 6.15 | 8.44 | 3 |
| scope caption text-3 / sunken | 5.85 | 4.95 | 5.75 | 4.5 |
| clip warn / base | 9.63 | 4.80 | 9.83 | 4.5 |
| description text-3 / base | 5.29 | 5.71 | 5.22 | 4.5 |
| switch knob accent-ink / accent | 9.09 | 9.09 | 9.09 | 3 |

The value-bar outline (`--hairline-strong`) measures 1.45–1.59. It isn't relied on: the control is identified by its label and value text (≥5.8) and its position line (≥6.1). This matches A1's `.num` fields.

## A3.7 Components

| Component | Spec |
|---|---|
| **Effect chip** | `role=tab`, roving tabindex (one stop). Light 8 px · name 12/600 · value mono 11 (EQ: a 58×12 response sparkline). States: rest · hover · selected (hover fill + hairline-strong + 2 px accent tab under) · focus (2 px ring) · on (light filled + halo, name text-1) · disabled (no target, or exporting). Click selects. Click on the light toggles power. Enter toggles power. ←/→ select. ↓ enters the body. |
| **Value bar** (slider) | 28 px (24 in the drum header and inspector). Label left, mono value right, neutral fill from the zero point (bipolar for Pitch, Volume, Feedback, Level), 2 px position line on the bottom edge. Drag horizontally (Shift = 10× finer). ←/→ or ↑/↓ steps (Shift ×10, Ctrl fine). PgUp/PgDn 10%. Home/End = min/max. Backspace or Alt+click resets. Digits or Enter or double-click opens typing. Out of range shows the rule in words ("Rate goes from 0.10 Hz to 5.00 Hz.") and nothing changes. States: rest · hover (border text-3) · focus/editing (ring) · invalid (err border + line). |
| **EQ fader** | `role=slider` vertical, one tab stop for the group (←/→ moves band). Track 4 px, thumb 22×10. Value above (text-1 when ≠ 0), frequency below. Drag vertically. Double-click or Alt+click = 0. |
| **Drum grid** | `role=grid`, one tab stop. Arrows move, Enter toggles, Backspace clears the row (Undo toast). Steps grouped by beat (4 px gap + alternating sunken). The voice label selects the voice for the inspector. Current step is outlined text-1 while playing. |
| **Switch** | 30×18. On = accent fill + accent-ink knob. Used for effect power, Ping-pong, Limiter. |
| **Scope** | Sunken well, canvas plus a caption row (what it shows · live numbers). Read-only. Hidden under 700 px. |
| **Output meter** | Two 4 px bars on the v1 fixed meter scale (−60…+3 dB), a 1.2 s peak hold, readout `−4.3`, `LIM` when the limiter is working, `CLIP` (warn) when over. |
| **Presets popover** | 320 wide, opens up or down. Save row · Yours (name, what's on, delete) · Built-in · footer **Copy to all N slices** / **Open presets folder**. Rows are options: ↑/↓, Enter loads, Del deletes. Esc closes and returns focus to the button. |
| **Slice markers** | The waveform tag gains `fx` (`2 fx`). The row's time line gains an `fx` pill with the effect list as its tooltip. |

## A3.8 Motion

| Transition | Trigger | Duration | Curve | Reduced motion |
|---|---|---|---|---|
| Bar collapse/expand | F, chevron | 420 | spring | Instant |
| Body swap (effect or slice) | Select chip, 1–9 | 240 opacity + 4 px rise | ease-out | Instant |
| Light on/off | Enter, click | 160 | linear | Instant |
| Switch knob | Toggle | 240 | spring | Instant |
| Original ↔ Effects | B | 160 chips to 40% + path line | linear | Instant |
| Presets popover | Click, P | 160 opacity + scale .98 | ease-out | Instant |
| Meter | Playback | per frame, peak hold 1.2 s | — | 4 fps |
| Drum current step | Playback | per step | none | Same |
| Preparing | First open | Indeterminate bar 1.1 s loop | ease-out | Static bar at 40% |
| Value changes | Drag/keys | Immediate | — | Same |

## A3.9 States

| Surface | Empty / first-run | Loading | Error | Keyboard |
|---|---|---|---|---|
| Bar, first open | "Nothing on yet" + 4 built-in presets + **Start with EQ**. No chip selected | **Preparing effects… starting the preview engine** + skeleton chips | — | 1–9, P |
| No slice selected | "Pick a slice" + **Select slice 1** | — | — | ↑/↓ in list |
| No slices | Target **Whole file**. Export becomes **Export with effects** + Name row | — | — | as below |
| Effect panel | Off note in the header | — | Typed value out of range → rule in words | Full map (A3.11) |
| Presets | "None yet." under Yours | — | Name taken → **Replace it** · bad name → A1 rule text · file unreadable → banner, built-ins only | ↑/↓ Enter Del Esc |
| Playing | — | — | **Can't play through the effects**: output device changed, settings safe → **Try again** / **Play the original** / Show details | Space, B, L |
| Clipping | — | — | **Clipping +x.x dB** + **Turn on limiter** (warn, never auto-fixed) | — |
| Export | Disabled until there's a slice or a non-neutral whole-file chain | Bar locked, shows the chain being rendered + progress. A1 footer per-slice status | Render failed: partial card names the slice and cause, selects it, opens the effect → **Try the rest** / Show details | Ctrl+E |

## A3.10 Changes to A1 surfaces (only these)

1. Canvas column gains the bar (A3.1). The waveform minimum is 120 (96 in short windows).
2. Waveform tag and slice row gain the `fx` marker.
3. Status bar's selected-slice length gains `→ out length at speed`.
4. Export button label (`· N with effects`), whole-file export, and the locked bar while exporting.
5. Shortcuts sheet gains an **Effects** group.
6. Undo covers effect changes.

## A3.11 Keyboard map + focus order

New keys (ignored while typing in a field):
- `F`: collapse or expand.
- `B`: Original / Effects.
- `L`: loop.
- `P`: presets.
- `1`–`9`: jump to an effect (opens the bar).

Keys inside the bar:
- Chain: Enter turns an effect on or off.
- Controls: arrows step them (Shift coarse, Ctrl fine), digits type a value, Backspace resets.
- Drum grid: Enter toggles a step.

**Space always plays/pauses, even with focus on a control** (tuning needs it). Every other A1 single-key shortcut (Del, I/O, [ ], S, Z, arrows) is ignored while focus is inside the bar, so a slider key can never delete or trim a slice. Esc closes the popover, or else returns focus to the chain.

Focus order (verified in the mockup): A1 toolbar → **bar grip → Preset → Loop → Original/Effects (one stop) → Reset all → Collapse → chain (one stop) → effect switch → Reset → effect controls in reading order** (EQ and the drum grid are one stop each) → A1 splitter → slices panel (A1 order).

Targets: chips 40 tall, value bars 28 (24 in dense rows), EQ thumbs 22×10 inside a full-height column hit area, drum steps ≥ 22×15 at 1100×660 (≥ 17×13 at 820×480, where the grid stays usable but tight).

## A3.12 Settings (Settings › Editor › Effects)

All settings apply live and log INFO old → new.

| Row | Default | Range |
|---|---|---|
| Show the effects bar when the editor opens | on | on/off |
| Loop the slice while tuning | on | on/off |
| Limiter on for new chains | on | on/off |
| Limiter ceiling for new chains | −1.0 dBTP | −6…0 |
| Default tempo for new chains | 120 bpm | 60–200 |
| Delay starts synced to tempo | on | on/off |
| Presets | **Open presets folder** | — |
| Advanced › Restore built-in presets | (button, confirms) | — |

Persisted (hidden, A1 pattern):
- `editor.fxOpen`
- `editor.fxBody`
- `editor.fxModule`

## A3.13 Logging the build must emit

Effects logging covers:
- **INFO:** preset saved / loaded / deleted / replaced (name), Copy to all (slice count), and the export chain summary per slice (`slice 2: pitch −2 st · eq [4,3.5,…] · chorus 0.8 Hz ×3 · echo 380 ms ×4 · out +3.0 dB lim −1.0`), render duration in ms.
- **WARNING:** presets file unreadable → kept as broken, clipping detected while the limiter is off (once per play).
- **ERROR:** render failed (slice, effect, frame, exception), preview engine lost (device).
- **DEBUG:** coalesced parameter changes.

## A3.14 Do / don't

| Do | Don't |
|---|---|
| Strip in signal order with the drums joining after the effects | Effects in the order they were requested (Volume first): wrong mental model of what affects what |
| A scope that draws the repeats, sweep or sub | Empty space, or a decorative visualizer |
| "Original / Effects", where the lit segment is what you hear | A "Bypass" toggle, where "on" means effects *off* |
| Neutral value fills, accent only for "on" and "selected" | Amber slider fills (eight amber bars would bury the one selected chip — same reason as D10) |
| Collapsed bar still shows the chain | Hiding the bar while its effects keep playing |
| "Rate goes from 0.10 Hz to 5.00 Hz." | "Invalid value" |
| Keep the slice in source time and show `plays 5.365 s` | Stretch the slice on the waveform (edges would stop matching the audio) |

## A3.15 Decision log (continues A1)

| # | Decision | Rejected | Why |
|---|---|---|---|
| D19 | Fixed signal order: Pitch → EQ → 808 Tone → Chorus → Flanger → Echo → Delay → ⊕ Drums → Output | Request order, or user-reorderable | Pitch first so everything after works on the shifted audio. Modulation before time effects so the echoes carry the chorus. Drums after the effects so speed/pitch never retime them. Reordering isn't in A3 |
| D20 | Collapsed = head + strip | Fully hidden | Effects you can hear but not see is a bug report waiting to happen |
| D21 | Horizontal value bars | Rotary knobs | Precise with a mouse, label + value always legible, no skeuomorphism (taste: "confidence, not skeuomorphism") |
| D22 | Per-effect scope | Empty panels / generic visualizer | The panel shows *what the numbers do*. It fills the space with information |
| D23 | Original / Effects segmented control | "Bypass" toggle | Says what you're hearing, not what's switched off |
| D24 | Loop on while tuning | Play once | Tuning is listen → nudge → listen [reversible] |
| D25 | Waveform shows the source | Redraw processed audio | Long-file cost, and tape speed would misalign slice edges with the time ruler |
| D26 | Limiter on by default but skipped on a neutral chain | Always-on limiter | Keeps "all off = exact copy" true |
| D27 | Editing an off effect doesn't turn it on | Auto-on when touched | Pro convention (Logic/Ableton). The header says it's off |
| D28 | Whole-file export name `{source}_FX.ext` | Overwrite / `_SLICE_01` | Never touch the original. "SLICE" would be false [reversible] |
| D29 | 4 read-only built-ins | No built-ins | First run needs one obvious next action [reversible: list and contents] |
| D30 | Accent roles: light on, selected tab, step on, switch | Accent fills on sliders | Same rule as v1: accent = state + selection only |
| D31 | Delay sync follows the slice's 808 tempo | Separate delay tempo | One tempo per slice. Drums and delay can't drift apart |
| D32 | Pitch quick picks (octave, fifth, fourth, ±2) and speed picks (0.5–2×, incl. 0.85 "slowed") | Slider only | The common values are one click away |
| D33 | Drum controls in the module header. Swing → voice popover under 700 px | A separate drum toolbar row | Saved 36 px. The grid gets 15 px rows at the default height |
| D34 | During export the bar shows the chain being rendered (locked) | "Pick a slice" (A1 deselects on export) | Shows what is being rendered and prevents edits mid-render |
| D35 | Render failure selects the failed slice and opens the failing effect | Message only | The fix is then on screen |

## A3.16 Self-audit (caught in renders, fixed)

- **Chip names** truncated (`PIT…`, `808…`) at the default width. Chips now size to their content, use short labels under 900 px, and stack name-over-light under 700 px.
- **Value bars:**
  - The vertical position tick crossed the value text ("6|00 ms"). Replaced by a 2 px line on the bottom edge.
  - The bar sign bug rendered `+3` instead of `+3.0 dB`. Fixed.
- **Drums:**
  - The drum grid overflowed its body (Cowbell row cut). Tempo, Swing and Level moved into the module header (D33), and the grid now fills its rows.
  - A drum voice's Level read and wrote the pattern Level (the parameter key collided). The voice flag is now explicit.
  - At 820 px the voice labels vanished (a CSS order bug), and Swing squeezed to `S. 0%`. Short labels were added, and Swing moved to the popover.
  - Off steps measured 1.2:1. They now have a `--wave-ink` border (3.02–3.67).
- **Short window:** the module header hid and the EQ collapsed into its 0-height row, the same class of bug as A1's hidden-grid-child. Fixed with explicit `grid-row` on header and content.
- **Strip at 820×480:** it overflowed into the slices panel. Fixed by the stacked chip layout, an 11 px name and a 44 px meter.
- **Export:**
  - During export the bar said "Pick a slice", because A1 clears the selection. It now shows the locked chain being rendered (D34). The head named no slice and computed `plays` from the whole file. Fixed: the target follows the rendering slice.
  - Render failure left the bar on "Pick a slice". The failed slice is now selected and Pitch opened (D35).
- **Head:**
  - First open showed EQ as selected while the body showed the empty state. In that state no chip is selected now.
  - The preset button said "Custom" with nothing on. It now says "Presets".
  - The clipping chip said "+2.1 dB" while the meter said +11. It's now live from the meter.
- **Chain strip:**
  - The "Original" pill covered the chip names. It's now a 1 px path line above the chips, plus the dimmed rack and the lit segment.
  - The Out chip showed a stray light square. Lights now hide on Output.

## A3.17 Unverified

- **No audio plays in the mockup.** The meter, spectrum, clipping and drum step are simulated from the waveform peaks and the chain's gain. DSP engine, pitch method and render path are decided at M8.
- Scope shapes are illustrative of each setting's effect, not measurements. The build draws them from the real parameters.
- Rendered in Chrome at 1100×660, 820×480, 125 % (zoom) and Graphite / Paper / Kammer, with the bundled Inter + JetBrains Mono. Keyboard paths were checked by script (tab order, 1–9, Enter power, steps, typing + range error, Del ignored inside the bar, B/F/L/P, EQ keys + undo, drum grid, presets Esc, per-slice independence, Space plays from a control). Real Windows DPI is an app-stage check.
- Pre-existing A1 issue seen at 820×480 (not changed here): the slice list shows about 1.5 rows, and the Slice detail overlaps the second row, so the A1 "list ≥ 96 px" rule isn't holding. Worth fixing in M9 when the editor is touched anyway.

---

# A4 — Robot voice modulator (design pass, awaiting approval)

Version A4-draft rev 1 · 2026-11-28 · Owner: design-engineer · Proof: `design/editor-robot-mockup.html` (the A3 mockup with A4 applied; A1 states on row 1, A3 on row 2, A4 on row 3).
Scope: PLAN.md amendment A4 only. Typography (D2), accent (D3), tokens and every A3 rule carry over except the deltas listed in §A4.10. The recorder doesn't change.

**The decision this pass makes:** the six robot stages are **one rack in the strip, not six chips**. Fourteen chips don't fit a 773 px bar (14 × 64 min = 896 before the meter), and a second strip row would take 54 px from the waveform. A **Robot** chip sits where the stages run (after Pitch, before EQ) and shows six pips, one per stage, so the strip still reads as the signal path. Its panel has the six stages as tabs. **Modulators** get their own chip at the far end, after the meter and outside the wire, because they move controls and carry no audio.

## A4.1 Layout grammar

**No overrule of A3.1** (bar placement, heights and collapse are unchanged). Strip, left to right:

`1 Pitch → 2 Robot → 3 EQ → 4 808 Tone → 5 Chorus → 6 Flanger → 7 Echo → 8 Delay → 9 Out │ meter │ 0 Mod`

- The **Drums chip and the ⊕ join are gone** (M10 cancelled).
- **Mod** sits in a side well (`.fx-side`): a hairline on its left, base background, and the wire stops before it. It's the 10th tab stop in the chain's roving tabindex.
- **Width rules** (container `fx`, adds to A3.1):
  - Over 900: chips as A3. Robot shows its 6 pips. Mod shows 2 pips + the target ("Ring Hz", "2 on", "off").
  - 700–900: gap 4, chip padding 7. Mod hides its text (pips only). Chorus drops "×3".
  - Under 700: A3 stacked chips. Robot and Mod show their light only.
  - Under 560 (820 × 480): **the strip meter hides** (Output's panel keeps the big meter; clipping still shows in the head). Chips pad 3, "808 Tone" reads "808". Measured: 10 chips fit the 493 px bar at 820 × 480 and the 773 px bar at 1100 × 660 with 0 overflow.
- **Robot body:** row 1 = `Robot` · group switch · six stage tabs · Reset. Row 2 = one-line description / state note. Row 3 = the selected stage: controls on the left, scope on the right (180–250 px; hidden under 700).
- **Mod body:** no module header. Two LFO cards side by side (each: heading row, shape + rate mode, Rate + Depth, timing line, 124 px scope spanning rows 2–4). Under 700: one card at a time, picked by an `LFO 1 | LFO 2` segment in the card's heading row.
- **Short window (< 600 tall, A3.1):** Robot's header row stays (it holds the tabs). The description row and quick picks hide, and value bars drop to 24 px. If a stage still doesn't fit (at a larger text scale), its controls scroll under the pinned tabs (thin scrollbar), as do the LFO cards. Measured at 820 × 480: every stage, every mode and both LFO rate modes fit without scrolling (9–73 px to spare).

## A4.2 Robot stages (signal order inside the rack)

Order: **Robot pitch → Formant → Vocoder → Ring mod → Resonator → Bitcrusher**. Pitch correction runs on the clean voice (the tracker needs it), formant before the vocoder, and the crusher is last so its grit stays on top. [design-engineer, reversible; M12 may reorder for DSP reasons and this list follows]

| Stage (tab / short) | Controls (default) | Scope / readout |
|---|---|---|
| **Robot pitch** (Tune) | Mode Monotone / Hard tune (Monotone). Monotone: Note C2–C5, list (A2 · 110 Hz) · Strength 0–100 (100) · Glide 0–500 ms (20). Hard tune: Key C–B, list (A) · Scale Major / Minor / Pentatonic / Chromatic, list (Minor) · Speed 0–200 ms (0 = "0 ms · hard") · Strength (100) | Voice pitch (dashed) and the output (solid) over the slice, C-note gridlines. Readout `held A2` / `A minor` |
| **Formant** | Shift −12…+12 st, 0.5 (fine 0.1) (0) · quick picks −12 −7 −4 −2 0 +2 +4 +7 +12 | Vowel envelope before (dashed) and after. Caption: "Vowel peaks move down ×0.79 — a bigger head. The note stays where it is." |
| **Vocoder** | Carrier Saw / Buzz / Chord (Saw) · Carrier pitch Fixed note / Follow voice (Fixed) · Note C1–C5, list (D2, only when fixed) · Bands 8–32 step 4 (16) · Attack 1–100 ms log (5) · Release 10–500 ms log (60) · Sibilance 0–100 (40) · Mix (100) | One bar per band, live while playing. Readout `16 · saw · D2` |
| **Ring mod** (Ring) | Shape Sine / Square (Sine) · Frequency 20–2000 Hz log (30) · Mix (100) · quick picks 30 55 110 220 440 880 Hz | A voice partial (dim) and its sidebands at f ± fc (square adds 3fc, 5fc). Readout `150 · 210 Hz` |
| **Resonator** (Reson) | Tune by Note / Hz (Note) · Note C2–C6, list (A3) or Frequency 40–4000 Hz log (220) · Feedback 0–98 (85) · Damping 0–100 (30) · Mix (50) | Comb response: peaks at the note and its overtones, with damping rolling them off. Readout `A3 · 220 Hz` |
| **Bitcrusher** (Crush) | Bits 1–16 (8) · Rate 500 Hz–48 kHz log (8 kHz) · Mix (100) · quick picks 1 2 4 6 8 12 16 bit | 500 Hz sine (dashed) and the crushed staircase. Readout `256 steps · alias > 4.0 kHz` |

**List-valued bars** (notes, key, scale, bands, LFO sync length) step only. Digits and Enter don't open typing on them, because a typed "45" means nothing for a note.

## A4.3 Modulators

Each slice has two LFOs (per chain: in presets, undo and Copy to all).

| Control | Range (default) | Notes |
|---|---|---|
| On | switch (off) | Picking a target turns the LFO on. Turning it on with no target opens the picker |
| Target | picker (nothing) | Grouped in signal order: Pitch › Pitch · Formant › Shift · Vocoder › Carrier note · Ring mod › Frequency, Mix · Resonator › Tuning · Bitcrusher › Rate · EQ › 31 Hz…16 kHz · Chorus › Rate, Depth · Flanger › Rate, Depth · Echo › Mix · Delay › Mix · Output › Volume. Effects that are off are marked "· off" in the list. A row the other LFO already uses says "LFO 2 too" |
| Shape | Sine, Triangle, Square, Saw, Random (steps) (Sine) | Icon segment, named in aria-label + tooltip |
| Rate | Hz 0.05–20 log (1.0) / Sync: 4 bars, 2 bars, 1 bar, 1/2, 1/4, 1/8, 1/16 (1/4) | Sync uses the slice tempo, shown under it as Tempo + Tap ("= 500 ms") |
| Depth | 0–100 % (50) | ± half the target's range × depth, around the target's set value, in the target's own scale (log targets move in log). Clamped at the ends. Scope caption shows the real range: `20 Hz – 75 Hz` |
| Go to target | ↗ button | Opens the target's effect and focuses the moving control |

**Behaviour rules:**
- **Phase starts at the slice start (0:00 for the whole file).** Random uses a seed from the slice, so every play and the export move identically (preview == export).
- **Both LFOs on one target add**, and the sum is clamped.
- **The control keeps its set value.** The LFO swings around it, and dragging the control moves the centre of the swing.
- **A target whose effect is off:** the card says "Flanger is off, so you won't hear this." with **Turn on Flanger**. Nothing switches on by itself (same rule as D27).
- **Stage targets** need Robot on too. "Turn on Ring mod" also clears a Robot bypass.
- **Neutral chain:** LFOs never make a chain non-neutral, except an LFO on Volume (which changes the output). The A3 true-bypass rule is unchanged.
- **Resonator › Tuning** moves the note in Note mode and the frequency in Hz mode (one target).

## A4.4 The moving control (LFO-on-target indicator)

- **On the value bar:**
  - A hatched band (text-3) on the bottom edge marks the swing range.
  - A 6 × 6 marker (text-1) rides that band at the live value.
  - A `∿1` badge sits after the label (`∿1+2` when both LFOs drive it).
  - The set-value line and the value text stay as they are, so the number you typed is still the number shown.
- **On an EQ band:** a vertical hatched band on the track, a 3 px marker crossing the track, and the frequency label reads `∿2k`.
- **On the chain:** a `∿` after the chip's value (Robot: after its pips), and after the stage tab's name in the Robot panel.
- **Motion:**
  - The marker moves only with the playhead. It's per frame while playing and sits at the playhead's phase when stopped.
  - **Reduced motion:** the marker updates at 4 fps.
  - The marker is always neutral. **Accent is never used for modulation** (§A4.5).

## A4.5 Accent rules (additions to A3.5)

- **Accent may be used for these new roles:**
  - Stage-tab light **on**, and Robot pips **on**: the light-on role.
  - The selected stage tab's 2 px underline: the selected-tab role.
  - The LFO switch: the switch role.
  - The shape / mode segment thumbs: A1 segment.
- **Accent must never be used for:**
  - The LFO band, marker or badge
  - LFO scopes
  - Robot stage scopes
  - Bypassed lights. These are a filled text-3 dot: on, but not heard.

## A4.6 Contrast (WCAG 2.x, computed from the theme tokens; amber)

| Pair | Graphite | Paper | Kammer | Need |
|---|---|---|---|---|
| stage tab name, off | 7.37 | 7.09 | 7.66 | 4.5 |
| stage tab name, on/selected | 11.86 | 13.39 | 11.70 | 4.5 |
| stage light off ring | 5.29 | 5.71 | 5.22 | 3 |
| stage light on | 8.60 | 5.90 | 8.77 | 3 |
| stage light bypassed (fill) | 5.29 | 5.71 | 5.22 | 3 |
| selected stage tab underline | 8.60 | 5.90 | 8.77 | 3 |
| Robot pips off ring | 4.76 | 5.95 | 4.74 | 3 |
| Robot pips on | 7.73 | 6.16 | 7.97 | 3 |
| Robot pips / chip light bypassed | 4.76 | 5.95 | 4.74 | 3 |
| ∿ mark on chip value | 6.62 | 7.39 | 6.96 | 4.5 |
| LFO badge ∿1 on bar (sunken) | 8.15 | 6.15 | 8.44 | 4.5 |
| LFO badge ∿1 over value fill | 5.95 | 5.35 | 6.33 | 4.5 |
| LFO live marker | 16.26 | 14.16 | 15.59 | 3 |
| LFO range band (hatch, text-3) | 5.85 | 4.95 | 5.75 | 3 |
| EQ band LFO marker | 14.69 | 16.31 | 14.15 | 3 |
| LFO card heading off | 7.37 | 7.09 | 7.66 | 4.5 |
| LFO card heading on | 14.69 | 16.31 | 14.15 | 4.5 |
| LFO caption / timing | 5.29 | 5.71 | 5.22 | 4.5 |
| LFO caption: target off | 7.37 | 7.09 | 7.66 | 4.5 |
| target button group (Ring mod ›) | 4.76 | 5.95 | 4.74 | 4.5 |
| target button label | 13.21 | 17.01 | 12.86 | 4.5 |
| LFO scope trace | 8.15 | 6.15 | 8.44 | 3 |
| LFO scope range edges (dashed) | 5.85 | 4.95 | 5.75 | 3 |
| LFO scope cursor | 16.26 | 14.16 | 15.59 | 3 |
| stage scope: before/voice (dashed) | 5.85 | 4.95 | 5.75 | 3 |
| stage scope: output trace | 8.15 | 6.15 | 8.44 | 3 |
| stage scope note labels | 5.85 | 4.95 | 5.75 | 4.5 |
| picker "· off" / "LFO 2 too" | 4.76 | 5.95 | 4.74 | 4.5 |
| robot desc line | 5.29 | 5.71 | 5.22 | 4.5 |
| bypass/off/tracker note | 7.37 | 7.09 | 7.66 | 4.5 |
| preview dropouts chip | 9.63 | 4.80 | 9.83 | 4.5 |
| "Robots" label on first-open | 5.29 | 5.71 | 5.22 | 4.5 |

The hatch band was first drawn at 70 % opacity. That measured 2.80 on Paper, so it is now full text-3 (4.95–5.85).

## A4.7 Components (new)

| Component | Spec |
|---|---|
| **Robot chip** | An A3 effect chip. Min width 74 (min-content under 560). Value = 6 pips 6 × 6 (r 2): off = 1 px text-3 ring · on = accent-mark · on-but-bypassed = text-3 fill. Light: on when Robot is on and any stage is on · bypassed (text-3 fill) when stages are on but Robot is off. Light click / Enter = Robot bypass |
| **Mod chip** | An A3 effect chip in `.fx-side`, `nopow` (Enter and the light don't toggle anything; it only selects). Value = 2 pips + target short name. Number key 0 |
| **Stage tab** | `role=tab` in a `tablist` (one tab stop, roving). 24 px, light 8 px + name 11/600. States: rest · hover · selected (hover fill + hairline-strong + 2 px accent underline) · focus ring · on (light + text-1) · on-bypassed · with `∿`. Light click / Enter = stage power. ←/→ move, ↓ enters the stage controls. Full names ≥ 840 px bar, short names below, the `Robot` heading hides under 600 |
| **LFO card** | `section` (aria-label "LFO 1"). Heading (LFO n, or the 1/2 segment under 700) · switch · target button (group › label, short label under 560; caret; `aria-haspopup`) · ↗ go-to · shape segment (5 icon buttons, 16 × 12 glyphs, 1.5 stroke) · Hz/Sync segment · Rate (or Every) + Depth bars · timing line, or Tempo + Tap, or the target-off note · scope (124 wide, zoomed to this LFO's range, dashed range edges, cursor while playing) |
| **Target picker** | `fx-pop` 268 wide, opens below the button or above it when the space below is under 220 px. Rows are options (↑/↓, Home/End, Enter picks, Esc closes and refocuses the button). Group headings carry "· off". The current target has a check |
| **Tempo + Tap** | A 24 px value bar 60–200 bpm + **Tap** (4 taps, averaged, resets after 2 s). Appears in **Delay** (sync mode, in Time's slot) and in an LFO card in sync mode. It's one value per slice (D31 kept, now named "slice tempo") |

## A4.8 Motion

| Transition | Trigger | Duration | Curve | Reduced motion |
|---|---|---|---|---|
| Stage swap | Tab click, ←/→ | 240 opacity + 4 px rise (A3 body swap) | ease-out | Instant |
| Stage / Robot light | Enter, click | 160 | linear | Instant |
| LFO switch knob | Toggle | 240 | spring (A3 switch) | Instant |
| Target picker | Click, Enter | 160 opacity + scale .98 (A3 popover) | ease-out | Instant |
| LFO marker on target | Playback | per frame | none | 4 fps |
| LFO scope cursor | Playback | per frame | none | 4 fps |
| Vocoder band bars | Playback | per frame | none | 4 fps |
| Tracker "finding pitch" | First play of a slice with Robot pitch / Follow voice | output trace draws as the pass completes (~1 s) | linear | Drawn at the end |

## A4.9 States

| Surface | Empty / first-run | Loading | Error | Keyboard |
|---|---|---|---|---|
| Bar, first open | A3 empty state, plus a second row **Robots: Dalek · Daft · 8-bit · Monotone · Cylon** | A3 | — | 1–9, 0, P |
| Robot, nothing on | Robot pitch tab selected. "Off — you won't hear Robot pitch until it's on." | — | — | ←/→, Enter |
| Robot bypassed | "Robot is bypassed — all six stages are skipped. Their settings stay." Lit stages show text-3 lights, and the chip pips go grey | — | — | Enter on the chip or the switch |
| Pitch tracker (Robot pitch; Vocoder Follow voice) | — | "Finding the voice's pitch — first pass over this slice, about a second." The output trace draws partway | **No steady pitch in 38 % of this slice (breaths, whispers, noise). Those parts pass through as they are.** Unvoiced spans hatched on the scope | — |
| Preview can't keep up | — | — | Head chip (warn): **Preview dropouts · export OK**. The tooltip says why (missed audio deadlines, which stages) and that the file renders offline. Nothing auto-changes | — |
| LFO, no target | "Pick a control for LFO n to move up and down on a loop." Scope shows a dashed rest line. **Pick what it moves** is the one action | — | — | Enter opens the picker |
| LFO target off | — | — | "Flanger is off, so you won't hear this." + **Turn on Flanger** | Tab reaches the button |
| Old preset / undo with a drums block | Loads. The row in Yours reads "808 Tone · Delay · drums removed". Toast: "Loaded “Night drive 808”. Its drum pattern was left out — the drum machine was removed" + Undo | — | — | — |
| Export | A3 (the rendering line lists the robot stages in order: "through Robot pitch → Vocoder → Ring mod → Output") | A3 | A3 / D35 (a failed robot stage opens Robot on that stage's tab) | A3 |

## A4.10 Changes to A3 surfaces (only these)

1. **Drums gone:** the Drums chip, the ⊕ join, the drum grid, the voice inspector, "808 pattern" in the save hint (now "Saves every effect, the EQ and both LFOs."), the drum step motion, and the "Toggle a drum step" key.
2. **Number keys renumbered** to signal order: Robot is 2, so EQ is now 3 … Output 9. **0 = Modulators.**
3. **Delay:** sync mode puts **Tempo + Tap** in Time's slot. The "= 375 ms" moves to the scope readout. The description now reads "…to the slice tempo (shared with the LFOs)."
4. **Strip:** the meter hides under 560 px. The Mod side well is added.
5. **Presets popover:** a **Robots** group (5 read-only built-ins) under Built-in.
6. The `∿` indicator is added on chips, bars and EQ bands.
7. **Shortcuts sheet:** "Jump to effect 1–9 · LFOs 0", "Effect on/off · Robot bypass", "Robot stage: pick / on-off ←/→ Enter".

## A4.11 Built-in robot presets (exact chains — M11 sets them, Grant can rename)

| Preset | Chain |
|---|---|
| **Dalek** | Ring mod sine 30 Hz, mix 100 · EQ −12 −9 −4 0 +2 +3 +3 +1 −3 −8 · Output +2.0 dB |
| **Daft** | Robot pitch Hard tune, A minor, speed 0 · Vocoder saw, Follow voice, 16 bands, attack 4 ms, release 40 ms, sibilance 50 · Chorus mix 20, depth 30 |
| **8-bit** | Robot pitch Hard tune, chromatic, speed 0 · Bitcrusher 5 bit, 6 kHz |
| **Monotone** | Robot pitch Monotone A2, glide 0 · Formant −2 st · Resonator A2, feedback 60, damping 50, mix 25 |
| **Cylon** | Vocoder buzz, fixed D2, 24 bands · Ring mod 55 Hz, mix 40 · Echo 90 ms × 3, mix 20 · **LFO 1** sine 0.5 Hz, depth 30 → Ring mod › Frequency |

Load selects the first heard effect (a stage opens Robot on that tab).

## A4.12 Keyboard map + focus order

- **Numbers** (ignored while typing): 1–9 jump to an effect · 0 opens Modulators.
- **Chain:** Enter toggles power. On Robot it's the bypass. On Mod it's nothing (select only).
- **Stage tabs:** ←/→ select · Enter power · ↓ into the stage.
- **Picker:** ↑/↓ Home End Enter Esc.
- **Unchanged:** list bars step with arrows · Space always plays · Del and the A1 single keys are ignored inside the bar (A3.11).

**Focus order, Robot** (verified by script): chain (one stop) → Robot switch → stage tabs (one stop) → Reset → stage segments → stage controls in reading order → quick picks (pointer only, as A3).

**Focus order, Mod:** chain → (LFO 1) switch → target → ↗ → shape → Hz/Sync → Rate → Depth → Tempo → Tap / Turn on… → (LFO 2) the same.

**Targets:** stage tabs 24 tall; LFO controls 24–28; shape buttons 28 × 22.

## A4.13 Settings (Settings › Editor › Effects; additions)

| Row | Default | Range |
|---|---|---|
| Default tempo for new chains | 120 bpm | 60–200 *(relabelled: "used by Delay sync and LFO sync")* |
| LFOs start synced to tempo | off | on/off |
| Advanced › Restore built-in presets | — | now restores the 5 robots too |

Persisted (hidden, A1 pattern):
- `editor.fxStage`: the last Robot tab
- `editor.fxLfo`: the LFO shown under 700 px

## A4.14 Logging the build must emit (adds to A3.13)

- **INFO:**
  - Robot bypass on/off and stage on/off (slice, stage).
  - LFO on/off and target changes (`slice 2: LFO 1 → ring.freq sine 2.0 Hz depth 40`).
  - Robot preset loaded.
  - Export chain summary now lists stages and LFOs (`… · ring 30 Hz sine · lfo1 ring.freq sine 2.0 Hz 40% · …`).
  - Drums block dropped on load (preset name / undo step).
- **WARNING:**
  - Preview dropouts (count, window, active stages), once per play.
  - Tracker found no steady pitch over N % (slice, %).
- **ERROR:** render failed in a robot stage (slice, stage, frame).
- **DEBUG:** tracker confidence summary per slice.

## A4.15 Do / don't

| Do | Don't |
|---|---|
| One Robot rack chip with six pips | Fourteen chips, a second strip row, or a scrolling strip (it hides what's on) |
| Mod chip outside the wire | Mod chip wired into the path, as if modulation were audio |
| The moving marker on the target bar, with the set value left alone | Animating the value text, or moving the set-value line (you'd lose the number you set) |
| Neutral marker/band, accent only for lights, tab and switch | An amber moving marker (it would outshine the selection) |
| "Flanger is off, so you won't hear this." + Turn on | Auto-switching an effect on when an LFO targets it |
| A named, list-stepped Note bar ("A2 · 110 Hz") | A Hz-only pitch field for the robot note |
| "Preview dropouts · export OK" | Silently thinning the preview (it would stop matching the export) |

## A4.16 Decision log (continues A3)

| # | Decision | Rejected | Why |
|---|---|---|---|
| D36 | Robot = one rack chip + six stage tabs in its panel | 14 flat chips · second strip row · horizontally scrolling strip | 14 × 64 = 896 > 773 px. A second row costs the waveform 54 px. Scrolling hides what's on (D20's reason) |
| D37 | Robot group switch = bypass all six, settings kept | No group power | One key compares "with/without robot" while keeping EQ etc. Rack convention [reversible] |
| D38 | Stage order Robot pitch → Formant → Vocoder → Ring → Resonator → Bitcrusher | Plan's listing order | Tracker on the clean voice; grit last [reversible; M12 owns DSP order] |
| D39 | Mod chip in a side well after the meter, key 0 | Modulators inside each effect panel · a second bar | Two LFOs serve any effect, so one place. Outside the wire because no audio flows through them |
| D40 | Depth = ± half-range × depth around the set value, in the control's own scale | Absolute min/max per LFO | One knob, works on every target, and dragging the control re-centres the swing |
| D41 | Two LFOs on one target add, clamped | Forbid sharing | Sine + random on one control is a classic robot warble [reversible] |
| D42 | Marker + hatched band + `∿n` badge on the target, neutral colours | Moving the value line / accent marker | The set value stays readable. Accent stays for state and selection |
| D43 | Scale and Key as list-stepped bars | A 4-option segment | The segment wrapped to a second row at 820 px and pushed Strength off screen |
| D44 | Strip meter hides under 560 px | Shrinking chips further | It was the only way 10 chips fit the 493 px bar. Output's panel and the head clip chip still report level and clipping |
| D45 | Short windows let stage/LFO controls scroll under pinned tabs | Raising the body minimum | Would push the waveform under its 96 px minimum (A3.1) |
| D46 | Number keys follow signal order (EQ 2 → 3, etc.) | Keep A3 numbers, put Robot on 0 | The numbers match the chips' positions; muscle memory is one day old |
| D47 | Old drums block dropped on load with a toast + "drums removed" note | Silent drop | Grant should know why a preset sounds different |
| D48 | 5 robot built-ins as listed in §A4.11 | — | Each shows off a different stage; Cylon demonstrates an LFO [reversible: names and contents] |

## A4.17 Self-audit (caught in renders, fixed)

- **Strip:**
  - At 820 × 480 the Mod chip overflowed into the slices panel by about 90 px. Fixed with D44, 3 px chip padding, and "808" as the tiny label. It now fits with 0 overflow.
  - The Robot chip clipped its 6th pip at 1100 px (it read as "○○○○○C"). Fixed with a min width of 74.
  - Chorus "0.8 Hz ×3" was cut to "×" at 700–900 px. The voice count now drops at that width.
  - The Mod chip read "2…" at 1100. Its text now hides under 900 (pips only).
- **Robot panel:**
  - The Vocoder's sixth control fell below the body (2 columns at 150 px). Fixed by changing the grid to 136 px columns and a 180–250 scope.
  - At under 700 px the scope column stayed reserved while hidden, squeezing the controls to 200 px. Fixed.
  - Hard tune at 820 needed two segment rows. Scale became a list bar (D43).
  - Scope captions overran ("Voice pitch (dashed) → output held at A…"). They're now short captions plus short readouts.
  - "Carrier note" was truncated to "Carrier …". The bar is now "Note".
- **LFO cards:**
  - The cards sat flush against the body edge (an absolute box ignored the body padding). Fixed.
  - The scope trace was squashed at the bottom when the target sat low in its range. The scope now zooms to the LFO's own range.
  - The scope caption truncated "4 s 20 Hz – 7…". It now shows the range only.
  - In sync mode, the Tempo label read "T…". The hint is now "= 250 ms" (flex none).
  - At 820 the target read "Fre…". The card now stacks rows, and under 560 the target shows its short name ("Ring Hz").
- **Delay:**
  - Tempo + Tap + "= 375 ms" wrapped and pushed Ping-pong out of the body. Fixed by moving Tempo into Time's slot and the ms value into the scope readout.
- **Indicators:**
  - The LFO band at 70 % opacity measured 2.80:1 on Paper. It's now full text-3.
- **Presets:**
  - The "Robots" demo scrolled the whole page instead of the list. Fixed in the mockup only.

## A4.18 Unverified

- **No audio plays.** The tracker, vocoder bands, sidebands, comb and staircase are drawn from formulas and the waveform peaks. They show what the settings do, not measurements. The tracker's real behaviour on Grant's recordings is the kill-criterion risk, and M12/M14 own it.
- **Rendered and checked:**
  - Fit measured by script at 1100 × 660 and 820 × 480: 0 strip overflow, every stage/mode and LFO mode inside the body.
  - Chrome at 1100 × 660, 820 × 480, 125 % zoom, and Graphite / Paper / Kammer, all 44 A3+A4 states plus the 13 A1 states, with 0 script errors.
  - Keyboard by script, 26/26: 2 / 0 / 9 jumps · Enter bypass · → reaches Mod · Mod Enter inert · Robot tab order · stage ←/→ and Enter · Del ignored · bar step and reset · digits ignored on list bars · picker open/pick/Esc with focus return · LFO rate step + Ctrl+Z · go-to target · Space plays from a control · Cylon load · legacy preset · neutral-chain rules.
- **Not checked:** real Windows DPI (an app-stage check), CPU (the dropout state is a designed message, not a measured threshold). The short-window scroll fallback (D45) is untested: nothing overflows at 100 % text, so it never triggered.
