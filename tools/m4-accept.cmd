@echo off
rem M4 acceptance: close TAPE -> rebuild helper -> phase 1 + phase 2 via TAPE.vbs (Grant's launcher).
rem TAPE drives its own UI and screenshots itself. Results: proof\m4-accept.txt + proof\accept\*.png
cd /d "%~dp0.."
echo [1/4] Closing TAPE if it's open...
rem Clean quit first (TAPE stops its audio helper), then force anything left, then prove the helper file is free.
start "" wscript.exe "%~dp0TAPE.vbs" --quit
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0close-tape.ps1" > proof\m4-accept-close.log 2>&1
type proof\m4-accept-close.log
findstr /C:"HELPER FILE FREE" proof\m4-accept-close.log >nul || (echo. & echo TAPE's audio helper is still running and Windows won't let it be replaced. & echo Close TAPE from the taskbar, then run this again. & (if not defined TAPE_NOPAUSE pause) & exit /b 1)
echo [2/4] Rebuilding the audio helper...
call tools\build.cmd >nul
findstr /C:"EXIT capture=0 probe=0" proof\build.log >nul || (echo BUILD FAILED - see proof\build.log & (if not defined TAPE_NOPAUSE pause) & exit /b 1)
if exist proof\accept rmdir /s /q proof\accept
mkdir proof\accept
echo [3/4] Phase 1 (about 45 s): TAPE opens, clicks through itself, records 3 s, closes. Hands off.
start "" wscript.exe "%~dp0TAPE.vbs" --accept=1
call :waitfor phase1.done 150 || (echo Phase 1 timed out - see %%LOCALAPPDATA%%\TAPE\logs\app.log & (if not defined TAPE_NOPAUSE pause) & exit /b 1)
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0close-tape.ps1" -WaitOnly >nul 2>&1
echo [4/4] Phase 2 (about 20 s): relaunch, check your changes stuck, restore your real settings...
start "" wscript.exe "%~dp0TAPE.vbs" --accept=2
call :waitfor phase2.done 120 || (echo Phase 2 timed out - see %%LOCALAPPDATA%%\TAPE\logs\app.log & (if not defined TAPE_NOPAUSE pause) & exit /b 1)
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0close-tape.ps1" -WaitOnly >nul 2>&1
echo.
type proof\m4-accept.txt
echo.
echo Done. Tell Claude "accept ran".
if not defined TAPE_NOPAUSE pause
exit /b 0

:waitfor
set /a n=0
:wl
if exist "proof\accept\%~1" exit /b 0
set /a n+=1
if %n% geq %~2 exit /b 1
timeout /t 1 /nobreak >nul
goto wl
