@echo off
rem M5 (slice editor) proof: close TAPE -> headless slicer proof -> editor acceptance through TAPE.vbs (Grant's launcher).
rem Results: proof\m5-proof.txt, proof\m5-accept.txt, proof\accept-ed\*.png. Nothing is written to Desktop\sounds.
cd /d "%~dp0.."
set ELECTRON=%~dp0..\app\node_modules\electron\dist\electron.exe
if not exist "%ELECTRON%" (echo TAPE isn't set up yet - run tools\setup-app.cmd first. & (if not defined TAPE_NOPAUSE pause) & exit /b 1)
echo [1/3] Closing TAPE if it's open...
start "" wscript.exe "%~dp0TAPE.vbs" --quit
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0close-tape.ps1" > proof\m5-close.log 2>&1
findstr /C:"HELPER FILE FREE" proof\m5-close.log >nul || (type proof\m5-close.log & echo. & echo TAPE is still running. Close it from the taskbar, then run this again. & (if not defined TAPE_NOPAUSE pause) & exit /b 1)
echo [2/3] Slicer proof (about 10 s): slices a copy of a recording as WAV and MP3, checks every file...
set ELECTRON_RUN_AS_NODE=1
"%ELECTRON%" tools\m5-proof.js
set ELECTRON_RUN_AS_NODE=
echo.
echo [3/3] Editor acceptance (2-4 minutes): TAPE opens, the editor drives itself (slices, then the effects bar), plays a few seconds of audio, closes. Hands off.
if exist proof\accept-ed rmdir /s /q proof\accept-ed
start "" wscript.exe "%~dp0TAPE.vbs" --accept=ed
set /a n=0
:wl
if exist "proof\accept-ed\done" goto done
set /a n+=1
if %n% geq 480 (echo Editor acceptance timed out - see %%LOCALAPPDATA%%\TAPE\logs\app.log & (if not defined TAPE_NOPAUSE pause) & exit /b 1)
timeout /t 1 /nobreak >nul
goto wl
:done
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0close-tape.ps1" -WaitOnly >nul 2>&1
echo.
type proof\m5-accept.txt
echo.
echo Done. Tell Claude "m5 ran".
if not defined TAPE_NOPAUSE pause
exit /b 0
