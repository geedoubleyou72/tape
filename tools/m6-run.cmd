@echo off
rem M6 ship check (about 4 minutes, hands off - just watch):
rem   1. closes TAPE   2. opens TAPE twice from MY AI APPS\TAPE.lnk and proves start + quit are clean
rem   3. recorder acceptance (tools\m4-accept.cmd)   4. editor acceptance (tools\m5-run.cmd)
rem Results: proof\m6-ship.txt, proof\m4-accept.txt, proof\m5-proof.txt, proof\m5-accept.txt -> proof\m6-summary.txt
cd /d "%~dp0.."
set TAPE_NOPAUSE=1
echo [1/4] Closing TAPE if it's open...
start "" wscript.exe "%~dp0TAPE.vbs" --quit
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0close-tape.ps1" > proof\m6-close.log 2>&1
findstr /C:"HELPER FILE FREE" proof\m6-close.log >nul || (type proof\m6-close.log & echo. & echo TAPE is still running. Close it from the taskbar, then run this again. & pause & exit /b 1)
echo.
echo [2/4] Opening TAPE from your MY AI APPS shortcut, twice. Watch the splash each time.
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0m6-ship.ps1"
echo.
echo [3/4] Recorder acceptance...
call tools\m4-accept.cmd
echo.
echo [4/4] Editor acceptance...
call tools\m5-run.cmd
set TAPE_NOPAUSE=
echo.
echo ===== M6 SUMMARY =====
> proof\m6-summary.txt echo TAPE M6 summary - %DATE% %TIME%
for %%F in (m6-ship m4-accept m5-proof m5-accept) do (
  if exist proof\%%F.txt (for /f "delims=" %%L in ('findstr /B /C:"RESULT" proof\%%F.txt') do >> proof\m6-summary.txt echo %%F  %%L) else (>> proof\m6-summary.txt echo %%F  RESULT: MISSING)
)
type proof\m6-summary.txt
echo.
echo Done. Tell Claude "m6 ran".
pause
exit /b 0
