# tape-capture.exe protocol (v0.4)

JSON lines over stdio. stdin = commands, stdout = events. Logs: %LOCALAPPDATA%\TAPE\logs\capture.log (5 MB x 5).
Args: `--session ID` (tags every log line, same id as the UI's app.log) · `--log-level debug|info|warning|error`.

## Commands
| cmd | fields | notes |
|---|---|---|
| list_browsers | — | → `browsers` |
| list_sessions | — | diagnostic → `sessions` (pid + ancestor chain of each active audio session) |
| monitor | pid | levels only, nothing written (UI "listening" waveform) → `monitor{pid,on}`; `level` events carry `mon:true` |
| monitor_stop | — | |
| start | pid, format `wav`/`mp3`, path? (folder), name? (pattern, `{date}` `{time}`), rate 44100/48000, bits 16/24 (WAV only), kbps 128/192/256/320 | stops the monitor → `state:starting` → `state:recording` or `error` |
| stop | — | WAV: `state:stopping` → `saved` → `state:idle`. MP3: `state:stopping` → `state:encoding{seconds}` → `progress`… → `saved` → `state:idle` |
| cancel_encode | — | cancels the running encode/decode job. During a recording's MP3 encode: keeps the WAV → `saved{format:"wav",cancelled:true}` |
| retry_save | path? | after `save_failed`: move the kept temp file again (optionally to another folder) |
| discard_pending | — | delete the temp file kept by a failed save |
| encode | src (WAV), dst (MP3), kbps | M5 slice export → `progress{job:"encode"}` → `encoded{dst,seconds,…}` / `cancelled` / `error` |
| decode | src (any MF-readable audio), dst (WAV) | M5 import → `progress{job:"decode"}` → `decoded{dst,rate,channels,bits,seconds}` |
| set_log | level | live log-level change |
| log_tail | lines | → `log_tail{text}` |
| quit | — | exits; if recording, stops and saves first; waits for a running encode. stdin EOF does the same. |

## Events
| event | fields |
|---|---|
| ready | version, os, mf (Media Foundation available) |
| browsers | items[{name, exe, pid, audio}] — root process per browser; `audio` = has an active Windows audio session (playing root sorted first) |
| state | state: starting / recording / stopping / encoding / idle (+ pid, format, rate, bits, kbps on recording; seconds on encoding) |
| level | l, r (peak 0..1 over ~50 ms), t (s since start), mon? |
| progress | job (record/encode/decode), pct, done, total (seconds) |
| saved | path, format, bytes, seconds (file), wall, captured, padded, discontinuities, faulted, source_exited, cancelled |
| save_failed | folder, human, seconds, detail — temp file kept; answer with retry_save / discard_pending |
| source_gone | pid — monitored browser exited |
| monitor | pid, on |
| encoded / decoded / cancelled | see commands |
| error | code, human (UI text), detail |

Error codes: bad_json, unknown_cmd, not_recording, not_encoding, nothing_pending, already_recording, busy, bad_args,
no_process, os_too_old, format_unsupported, mp3_unavailable, folder_unwritable, activate_failed, capture_fault,
encode_failed, decode_failed, internal.

Browser exits mid-recording: the helper stops and saves on its own → `saved{source_exited:true}`.
Naming: pattern (default `TAPE_{date}_{time}`) + `.ext`, `-02`, `-03`… on collision. Records to %LOCALAPPDATA%\TAPE\tmp, moved on save; temp files older than 7 days are cleaned at start.
MP3: Windows' built-in MP3 encoder (Media Foundation Sink Writer), CBR; input 16-bit at 32/44.1/48 kHz (24-bit/float WAVs are converted for encode).

## Used by the slice editor (M5, no protocol change)
- `decode {src, dst}` opens MP3 imports -> temp WAV in %LOCALAPPDATA%\TAPE\tmp (deleted when the editor closes / opens another file).
- `encode {src, dst, kbps:320}` per slice on MP3 export; `cancel_encode` cancels an MP3 open.
- One helper: main refuses Record while an editor job runs; the editor refuses MP3 work while recording.
