@echo off
rem M9 effects proof, all in one: [1] stage measurements (tools\m9-proof.mjs, ~1 min, no window)
rem then [2] the gate: every effect previewed in a hidden, muted window and compared with the export (~2 min),
rem then [3] the editor acceptance with the effects bar (tools\m5-run.cmd: closes TAPE, drives the real editor, ~3 min).
rem Results: proof\m9-proof.txt, proof\m9-gate.txt, proof\m5-accept.txt + proof\accept-ed\*.png. Nothing is written to Desktop\sounds.
cd /d "%~dp0.."
set ELECTRON=%~dp0..\app\node_modules\electron\dist\electron.exe
if not exist "%ELECTRON%" (echo TAPE isn't set up yet - run tools\setup-app.cmd first. & pause & exit /b 1)
echo [1/3] Measuring every effect on test signals (about 1 minute)...
set ELECTRON_RUN_AS_NODE=1
"%ELECTRON%" tools\m9-proof.mjs > proof\m9-proof.log 2>&1
set ELECTRON_RUN_AS_NODE=
findstr /B "RESULT FAIL" proof\m9-proof.txt
echo [2/3] Playing 20 short slices silently through every effect and comparing each with the export (about 2 minutes)...
"%ELECTRON%" tools\m9-gate\main.js > proof\m9-gate.log 2>&1
echo [3/3] Editor acceptance with the effects bar (2-4 minutes): TAPE closes, reopens and drives itself. You'll hear a few seconds of audio. Hands off.
set TAPE_NOPAUSE=1
call "%~dp0m5-run.cmd" > proof\m9-accept.log 2>&1
set TAPE_NOPAUSE=
echo.
findstr /B "RESULT" proof\m9-proof.txt
findstr /B "RESULT" proof\m5-accept.txt
findstr /B "RESULT" proof\m9-gate.txt
echo.
echo Done. Tell Claude "m9 ran".
pause
