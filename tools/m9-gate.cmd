@echo off
rem M9 gate spike (docs\M8-ARCH.md build order 1): preview (AudioWorklet) vs export (render worker) must be identical.
rem Hands off, about 2 minutes, muted. TAPE can stay open. Result: proof\m9-gate.txt. Nothing is written to Desktop\sounds.
cd /d "%~dp0.."
set ELECTRON=%~dp0..\app\node_modules\electron\dist\electron.exe
if not exist "%ELECTRON%" (echo TAPE isn't set up yet - run tools\setup-app.cmd first. & pause & exit /b 1)
echo M9 gate: playing 20 short slices silently through every effect and comparing each with the export (about 2 minutes)...
"%ELECTRON%" tools\m9-gate\main.js
echo.
type proof\m9-gate.txt
echo.
echo Done. Tell Claude "gate ran".
pause
