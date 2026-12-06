# Closes TAPE and its audio helper so build\tape-capture.exe can be rebuilt. Used by m4-accept.cmd.
# -WaitOnly: just wait (up to 20 s) for a TAPE that is already exiting on its own.
param([switch]$WaitOnly)
$exe = (Resolve-Path (Join-Path $PSScriptRoot '..\build\tape-capture.exe') -ErrorAction SilentlyContinue).Path
function Get-Tape {
  Get-CimInstance Win32_Process -Filter "Name='electron.exe' OR Name='tape-capture.exe'" |
    Where-Object { $_.Name -eq 'tape-capture.exe' -or ($_.ExecutablePath -like '*\TAPE\app\*') -or ($_.CommandLine -like '*\TAPE\app*') }
}
function Test-Free {
  if (-not $exe -or -not (Test-Path $exe)) { return $true }
  try { [IO.File]::Open($exe, 'Open', 'ReadWrite', 'None').Close(); return $true } catch { return $false }
}
$t = 0
while ((Get-Tape) -and $t -lt 40) { Start-Sleep -Milliseconds 500; $t++ }   # clean quit gets up to 20 s
if ($WaitOnly) { exit 0 }
$left = @(Get-Tape)
if ($left.Count) {
  "TAPE did not exit by itself after $([int]($t/2)) s; force-closing: " + (($left | ForEach-Object { "$($_.Name)#$($_.ProcessId)" }) -join ', ')
  $left | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
} else { "TAPE closed (or was not running) after $([int]($t/2)) s" }
for ($i = 0; $i -lt 30; $i++) { if (Test-Free) { 'HELPER FILE FREE'; exit 0 }; Start-Sleep -Milliseconds 500 }
'HELPER FILE STILL LOCKED: ' + $exe
$still = @(Get-Tape); if ($still.Count) { 'still running: ' + (($still | ForEach-Object { "$($_.Name)#$($_.ProcessId) $($_.CommandLine)" }) -join ' | ') }
exit 1
