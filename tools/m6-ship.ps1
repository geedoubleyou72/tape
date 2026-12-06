# M6 ship check: opens TAPE the way Grant does (MY AI APPS\TAPE.lnk), twice, and proves the
# shortcuts point at the launcher with a real icon, the splash shows fast, startup finishes with
# no errors, quit is clean, and nothing is left running. Writes proof\m6-ship.txt.
# Exit code = number of failed checks. Used by tools\m6-run.cmd.
$ErrorActionPreference = 'Continue'
$root = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$apps = Split-Path $root -Parent
$logDir = Join-Path $env:LOCALAPPDATA 'TAPE\logs'
$out = Join-Path $root 'proof\m6-ship.txt'
$report = New-Object System.Collections.Generic.List[string]
$script:fail = 0
$script:total = 0

function Check([string]$name, [bool]$ok, [string]$detail) {
  $script:total++
  if ($ok) { $r = 'PASS' } else { $r = 'FAIL'; $script:fail++ }
  $line = '{0}  {1}: {2}' -f $r, $name, $detail
  $report.Add($line); Write-Host $line
}
function Get-Tape {
  Get-CimInstance Win32_Process -Filter "Name='electron.exe' OR Name='tape-capture.exe'" |
    Where-Object { $_.Name -eq 'tape-capture.exe' -or ($_.ExecutablePath -like '*\TAPE\app\*') -or ($_.CommandLine -like '*\TAPE\app*') }
}
# app.log may roll over to app.log.1 mid-run, so read both (older first). Opened with ReadWrite sharing
# because TAPE appends to it while we read. Returns rows of 5 fields: time, level, where, session, message.
function Read-LogParts {
  $rows = New-Object System.Collections.Generic.List[object]
  foreach ($f in @((Join-Path $logDir 'app.log.1'), (Join-Path $logDir 'app.log'))) {
    if (-not (Test-Path -LiteralPath $f)) { continue }
    try {
      $fs = [IO.File]::Open($f, [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]'ReadWrite, Delete')
      $sr = New-Object IO.StreamReader($fs, [Text.Encoding]::UTF8)
      while ($null -ne ($l = $sr.ReadLine())) {
        $p = $l -split ' \| ', 5
        if ($p.Count -ge 5) { $rows.Add($p) }
      }
      $sr.Close()
    } catch { Write-Host "  (could not read $f yet: $($_.Exception.Message))" }
  }
  return ,$rows.ToArray()
}
function Get-SessionRows([string]$id) {
  $out = New-Object System.Collections.Generic.List[object]
  foreach ($p in (Read-LogParts)) { if ($p[3] -eq $id) { $out.Add($p) } }
  return ,$out.ToArray()
}

$report.Add("TAPE M6 ship check - $((Get-Date).ToString('s')) - $env:COMPUTERNAME")

# 1. Shortcuts
$sh = New-Object -ComObject WScript.Shell
foreach ($lnk in @((Join-Path $apps 'TAPE.lnk'), (Join-Path $root 'TAPE.lnk'))) {
  $where = Split-Path (Split-Path $lnk -Parent) -Leaf
  if (-not (Test-Path -LiteralPath $lnk)) { Check "shortcut in $where" $false 'missing'; continue }
  $s = $sh.CreateShortcut($lnk)
  $iconFile = ($s.IconLocation -split ',')[0]
  $vbsOk = $s.Arguments -like '*tools\TAPE.vbs*'
  $ok = ($s.TargetPath -like '*\wscript.exe') -and $vbsOk -and (Test-Path -LiteralPath $iconFile)
  Check "shortcut in $where" $ok "target=$($s.TargetPath) args=$($s.Arguments) icon=$iconFile"
}

$mainLnk = Join-Path $apps 'TAPE.lnk'
if (Get-Tape) { Check 'TAPE closed before test' $false 'TAPE was already running; m6-run.cmd closes it first' }

# 2. Launch twice from the shortcut (second run proves launches are idempotent)
$sids = @()
foreach ($n in 1, 2) {
  $before = @{}
  foreach ($p in (Read-LogParts)) { $before[$p[3]] = 1 }
  $t0 = Get-Date
  Start-Process -FilePath $mainLnk          # same as a double-click
  $sid = $null; $rows = @(); $done = $false
  while (((Get-Date) - $t0).TotalSeconds -lt 90) {
    Start-Sleep -Milliseconds 500
    if (-not $sid) {
      foreach ($p in (Read-LogParts)) {
        if (-not $before.ContainsKey($p[3]) -and $p[4] -like 'TAPE * start *') { $sid = $p[3]; break }
      }
    }
    if (-not $sid) { continue }
    $rows = Get-SessionRows $sid
    if ($rows | Where-Object { $_[4] -like 'startup done*' }) { $done = $true; break }
    if ($rows | Where-Object { $_[1] -match 'ERROR|CRITICAL' }) { break }
  }
  $secs = [math]::Round(((Get-Date) - $t0).TotalSeconds, 1)
  # Shortcuts are rewritten right after 'startup done'; give them a moment, then take the final view.
  Start-Sleep -Seconds 2
  if ($sid) { $rows = Get-SessionRows $sid }
  Check "launch $n from MY AI APPS\TAPE.lnk" ([bool]$sid) "session $sid"
  if (-not $sid) { continue }
  $sids += $sid
  $splash = $rows | Where-Object { $_[4] -match '^splash shown (\d+) ms' } | Select-Object -First 1
  $splashMs = if ($splash) { [int]([regex]::Match($splash[4], '\d+').Value) } else { -1 }
  Check "launch $n splash" ($splashMs -ge 0 -and $splashMs -le 500) "splash shown $splashMs ms after boot (limit 500)"
  $steps = @($rows | Where-Object { $_[4] -like 'startup *%:*' } | ForEach-Object { ($_[4] -replace '^startup ', '') })
  Check "launch $n splash steps" ($steps.Count -ge 3) ($steps -join ' / ')
  $doneRow = $rows | Where-Object { $_[4] -like 'startup done*' } | Select-Object -First 1
  Check "launch $n startup" $done ("{0}; window up {1} s after the click" -f $(if ($doneRow) { $doneRow[4] } else { 'never finished' }), $secs)
  $ready = [bool]($rows | Where-Object { $_[4] -eq 'renderer ready' })
  Check "launch $n window" $ready 'renderer reported ready'
  $lnkRows = @($rows | Where-Object { $_[4] -like 'shortcut written*' })
  Check "launch $n shortcuts refreshed" ($lnkRows.Count -ge 2) ("{0} written ({1})" -f $lnkRows.Count, (($lnkRows | ForEach-Object { ($_[4] -split ' icon=')[1] }) -join ', '))
  $bad = @($rows | Where-Object { $_[1] -match 'ERROR|CRITICAL' })
  Check "launch $n log clean" ($bad.Count -eq 0) $(if ($bad.Count) { ($bad | ForEach-Object { $_[2] + ' ' + $_[4] }) -join ' || ' } else { 'no ERROR/CRITICAL lines' })

  Write-Host "  TAPE is open - have a look. Closing it in 8 s..."
  Start-Sleep -Seconds 8

  Start-Process -FilePath 'wscript.exe' -ArgumentList ('"{0}" --quit' -f (Join-Path $PSScriptRoot 'TAPE.vbs'))
  $q0 = Get-Date
  while ((Get-Tape) -and ((Get-Date) - $q0).TotalSeconds -lt 25) { Start-Sleep -Milliseconds 500 }
  $left = @(Get-Tape)
  $qs = [math]::Round(((Get-Date) - $q0).TotalSeconds, 1)
  Check "launch $n no leftovers" ($left.Count -eq 0) $(if ($left.Count) { 'still running: ' + (($left | ForEach-Object { "$($_.Name)#$($_.ProcessId)" }) -join ', ') } else { "TAPE and its audio helper gone $qs s after quit" })
  $rows = Get-SessionRows $sid
  Check "launch $n clean shutdown" ([bool]($rows | Where-Object { $_[4] -eq 'shutdown complete' })) (($rows | Where-Object { $_[4] -like 'shutdown:*' } | Select-Object -First 1 | ForEach-Object { $_[4] }) -join '')
  if ($left.Count) { $left | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue } }
}
if ($sids.Count -eq 2) { Check 'two launches, two sessions' ($sids[0] -ne $sids[1]) ($sids -join ' then ') }

$pass = $script:total - $script:fail
$report.Insert(1, $(if ($script:fail -eq 0) { "RESULT: PASS ($pass/$($script:total) pass)" } else { "RESULT: FAIL ($pass/$($script:total) pass)" }))
[IO.File]::WriteAllLines($out, $report)
exit $script:fail
