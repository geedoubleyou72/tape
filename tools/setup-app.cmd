@echo off
setlocal
rem One-time (idempotent) install of TAPE's UI dependencies: Electron + bundled fonts.
cd /d "%~dp0..\app"
where npm >nul 2>&1 || (echo Node.js is not installed. Get the LTS from https://nodejs.org then run this again. & exit /b 2)
echo Installing TAPE's interface (Electron + fonts). This takes a minute the first time...
call npm install --no-audit --no-fund --loglevel=error
if errorlevel 1 (echo npm install FAILED & exit /b 1)
if exist node_modules\electron\dist\electron.exe goto :fonts
rem Electron's own unzip (extract-zip) quits after one file on newer Node (seen 11-18: dist = locales\sr.pak only).
rem Fix: let install.js fetch + checksum the zip into the cache, then unzip with Windows' tar.
echo Electron unzip incomplete - unpacking it with Windows tar...
node --version
node node_modules\electron\install.js
for /f %%v in ('node -p "require('./node_modules/electron/package.json').version"') do set EV=%%v
set EZIP=
for /r "%LOCALAPPDATA%\electron\Cache" %%f in (electron-v%EV%-win32-x64.zip) do if exist "%%f" set "EZIP=%%f"
if not defined EZIP (echo Electron zip v%EV% not found in %LOCALAPPDATA%\electron\Cache & exit /b 1)
echo zip: %EZIP%
if exist node_modules\electron\dist rmdir /s /q node_modules\electron\dist
mkdir node_modules\electron\dist
tar -xf "%EZIP%" -C node_modules\electron\dist
if errorlevel 1 (echo tar unzip FAILED & exit /b 1)
if exist node_modules\electron\dist\electron.d.ts move /y node_modules\electron\dist\electron.d.ts node_modules\electron\ >nul
<nul set /p =electron.exe> node_modules\electron\path.txt
if not exist node_modules\electron\dist\electron.exe (echo Electron did not unpack & exit /b 1)
echo Electron unpacked OK
:fonts
if not exist node_modules\@fontsource-variable\inter\files\inter-latin-wght-normal.woff2 echo WARNING: Inter font file not found
if not exist node_modules\@fontsource-variable\jetbrains-mono\files\jetbrains-mono-latin-wght-normal.woff2 echo WARNING: JetBrains Mono font file not found
echo SETUP OK
exit /b 0
