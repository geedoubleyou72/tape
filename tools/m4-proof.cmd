@echo off
rem M4 helper proof: 4 runs against the browser that is playing. Report -> proof\m4-proof.txt
cd /d "%~dp0.."
del proof\m4-proof.txt 2>nul
build\tape-probe.exe --label "A  WAV 48k/16 regression" --seconds 20 --format wav --report proof\m4-proof.txt --append %*
build\tape-probe.exe --label "B  MP3 320 kbps (decode-verified)" --seconds 20 --format mp3 --kbps 320 --report proof\m4-proof.txt --append %*
build\tape-probe.exe --label "C  MP3 + Cancel keeps WAV" --seconds 10 --format mp3 --cancel --report proof\m4-proof.txt --append %*
build\tape-probe.exe --label "D  WAV 44.1k/24 (settings)" --seconds 10 --format wav --rate 44100 --bits 24 --report proof\m4-proof.txt --append %*
findstr /C:"RESULT:" /C:"====" proof\m4-proof.txt
