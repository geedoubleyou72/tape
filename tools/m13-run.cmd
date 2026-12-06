@echo off
rem M13 steps 1+2 (docs\M12-ARCH.md): chain v2, LFOs, robot stages; step 1 = kill gate. Hands off, about 5 minutes, muted, no window. TAPE can stay open.
rem [1] M9 stage measurements on the new core  [2] m13-proof: 20 M9 jobs vs proof\m9-golden + chain v2 + LFO maths
rem [3] m13-gate: every M9 job + 7 LFO/robot jobs previewed in a hidden muted AudioWorklet and compared with the export.
rem Results: proof\m9-proof.txt, proof\m13-proof.txt, proof\m13-gate.txt. Desktop\sounds is read, never written.
cd /d "%~dp0.."
set ELECTRON=%~dp0..\app\node_modules\electron\dist\electron.exe
if not exist "%ELECTRON%" (echo TAPE isn't set up yet - run tools\setup-app.cmd first. & pause & exit /b 1)
echo [1/3] Re-measuring every M9 effect on the new core (about 1 minute)...
set ELECTRON_RUN_AS_NODE=1
"%ELECTRON%" tools\m9-proof.mjs > proof\m9-proof.log 2>&1
echo [2/3] Regression gate: the 20 M9 jobs vs the saved M9 files, plus chain, LFO and robot-stage measurements (about 2 minutes)...
"%ELECTRON%" tools\m13-proof.mjs > proof\m13-proof.log 2>&1
set ELECTRON_RUN_AS_NODE=
echo [3/3] Preview vs export through the real AudioWorklet, 34 jobs incl. LFOs and robot stages (about 3 minutes)...
"%ELECTRON%" tools\m13-gate\main.js > proof\m13-gate.log 2>&1
echo.
findstr /B "RESULT" proof\m9-proof.txt
findstr /B "RESULT FAIL" proof\m13-proof.txt
findstr /B "RESULT FAIL" proof\m13-gate.txt
echo.
echo Done. Tell Claude "m13 ran".
pause
