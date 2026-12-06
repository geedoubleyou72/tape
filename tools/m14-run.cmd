@echo off
rem M14 steps 1+2 (docs\M12-ARCH.md): pitch tracker, Robot pitch (PSOLA), track cache, Vocoder Follow voice, late track (R19), under Electron's V8. Hands off, about 8 minutes, muted, no window. TAPE can stay open.
rem [1] m13-proof: 20 M9 jobs vs proof\m9-golden (A3 unchanged) + every M13 measurement on the M14 core
rem [2] m14-proof: tracker, Monotone/Hard tune, KILL GATE on Desktop\sounds\TAPE_2026-12-01_1512.wav, export path, [F] Follow voice + late track
rem [3] m13-gate: preview vs export through the real AudioWorklet on the M14 core, incl. Robot pitch + Follow voice jobs with the pitch track and the R19 late-track job
rem Results: proof\m13-proof.txt, proof\m14-proof.txt, proof\m13-gate.txt. Desktop\sounds is read, never written.
cd /d "%~dp0.."
set ELECTRON=%~dp0..\app\node_modules\electron\dist\electron.exe
if not exist "%ELECTRON%" (echo TAPE isn't set up yet - run tools\setup-app.cmd first. & pause & exit /b 1)
set ELECTRON_RUN_AS_NODE=1
echo [1/3] Regression: the 20 M9 jobs vs the saved files, plus every M13 measurement (about 2 minutes)...
"%ELECTRON%" tools\m13-proof.mjs > proof\m13-proof.log 2>&1
echo [2/3] Pitch tracker + Robot pitch + Follow voice + the kill gate on your recording (about 1 minute)...
"%ELECTRON%" tools\m14-proof.mjs > proof\m14-proof.log 2>&1
set ELECTRON_RUN_AS_NODE=
echo [3/3] Preview vs export through the real AudioWorklet, now with Robot pitch + Follow voice (about 5 minutes)...
"%ELECTRON%" tools\m13-gate\main.js > proof\m13-gate.log 2>&1
echo.
findstr /B "RESULT FAIL" proof\m13-proof.txt
findstr /B "RESULT FAIL" proof\m14-proof.txt
findstr /B "RESULT FAIL" proof\m13-gate.txt
echo.
echo Done. Tell Claude "m14 ran".
pause
