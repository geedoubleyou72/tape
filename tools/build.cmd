@echo off
setlocal
cd /d "%~dp0.."
if not exist build mkdir build
if not exist proof mkdir proof
echo === %DATE% %TIME% === > proof\build.log
dotnet --version >> proof\build.log 2>&1
dotnet publish src\Tape.Capture\Tape.Capture.csproj -c Release -o build -nologo >> proof\build.log 2>&1
set E1=%ERRORLEVEL%
dotnet publish src\Tape.Probe\Tape.Probe.csproj -c Release -o build -nologo >> proof\build.log 2>&1
set E2=%ERRORLEVEL%
echo EXIT capture=%E1% probe=%E2% >> proof\build.log
type proof\build.log
