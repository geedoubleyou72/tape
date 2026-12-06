@echo off
cd /d "%~dp0.."
build\tape-probe.exe --seconds 30 --report proof\m3-proof.txt %*
