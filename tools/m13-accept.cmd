@echo off
rem M13 step 4: the editor acceptance with the A4 robot stages + modulators (main\accept-editor.js: A1 checks, the "fx ·"
rem effects phase, then the "a4 ·" phase). TAPE closes, reopens and drives itself, 3-5 minutes. You'll hear a few seconds of audio. Hands off.
rem Results: proof\m5-accept.txt + proof\accept-ed\*.png (ed-26 ... ed-32 are the A4 screens). Nothing is written to Desktop\sounds;
rem your settings.json and presets.json are backed up first and restored at the end.
cd /d "%~dp0.."
set ELECTRON=%~dp0..\app\node_modules\electron\dist\electron.exe
if not exist "%ELECTRON%" (echo TAPE isn't set up yet - run tools\setup-app.cmd first. & pause & exit /b 1)
echo Editor acceptance with Robot + Modulators (3-5 minutes): TAPE closes, reopens and drives itself. Hands off.
set TAPE_NOPAUSE=1
call "%~dp0m5-run.cmd" > proof\m13-accept.log 2>&1
set TAPE_NOPAUSE=
echo.
findstr /B "RESULT" proof\m5-accept.txt
findstr /C:"FAIL" proof\m5-accept.txt
echo.
echo Done. Tell Claude "m13 accept ran".
pause
