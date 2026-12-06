@echo off
cd /d "%~dp0.."
call tools\build.cmd
findstr /C:"EXIT capture=0 probe=0" proof\build.log >nul || (echo BUILD FAILED - see proof\build.log & pause & exit /b 1)
call tools\proof.cmd
echo.
echo Done. Report: proof\m3-proof.txt
pause
