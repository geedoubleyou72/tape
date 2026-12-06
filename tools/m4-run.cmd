@echo off
rem M4: build helper -> install UI deps -> helper proof (4 runs) -> launch TAPE. Log: proof\m4-run.log
cd /d "%~dp0.."
if not exist proof mkdir proof
echo === M4 run %DATE% %TIME% === > proof\m4-run.log
echo [1/4] Building the audio helper...
call tools\build.cmd >nul
type proof\build.log >> proof\m4-run.log
findstr /C:"EXIT capture=0 probe=0" proof\build.log >nul || (echo BUILD FAILED - see proof\build.log & echo BUILD FAILED >> proof\m4-run.log & pause & exit /b 1)
echo [2/4] Installing the interface (first time only takes a minute)...
call tools\setup-app.cmd >> proof\m4-run.log 2>&1
cd /d "%~dp0.."
findstr /C:"SETUP OK" proof\m4-run.log >nul || (echo UI SETUP FAILED - see proof\m4-run.log & pause & exit /b 1)
echo [3/4] Recording proof runs (about 90 s) - keep the YouTube tab playing...
call tools\m4-proof.cmd >> proof\m4-run.log 2>&1
findstr /C:"RESULT:" /C:"====" proof\m4-proof.txt
echo [4/4] Opening TAPE...
start "" wscript.exe "%~dp0TAPE.vbs"
echo M4 RUN COMPLETE >> proof\m4-run.log
echo.
echo Done. Results: proof\m4-proof.txt
timeout /t 8 >nul
