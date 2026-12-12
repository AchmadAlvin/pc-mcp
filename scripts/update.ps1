# Safe update for PC MCP.
#
# Default is check-only. Use -Apply to install the update.
#
#   powershell -ExecutionPolicy Bypass -File scripts\update.ps1
#   powershell -ExecutionPolicy Bypass -File scripts\update.ps1 -Apply
#   powershell -ExecutionPolicy Bypass -File scripts\update.ps1 -Apply -SkipTests
#
# The script never touches .env. It stops the watchdog first, pulls with --ff-only,
# runs `npm ci`, runs the v0.5 smoke test, restarts the stack and verifies the local
# and public health endpoints. If anything fails it rolls back to the commit that
# was running before the update.

param(
  [switch]$Apply,
  [switch]$SkipTests
)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)
Set-Location $root

$logDir = Join-Path $root 'logs'
New-Item -ItemType Directory -Force -Path $logDir | Out-Null
$logPath = Join-Path $logDir 'update.log'
$markerPath = Join-Path $logDir 'update-last-good.txt'

[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

function Write-Log([string]$Message) {
  $line = '[{0}] {1}' -f (Get-Date).ToString('yyyy-MM-dd HH:mm:ss'), $Message
  Write-Host $line
  Add-Content -Path $logPath -Value $line -ErrorAction SilentlyContinue
}

function Get-EnvValue([string]$Name, [string]$Fallback) {
  $line = Get-Content (Join-Path $root '.env') -ErrorAction SilentlyContinue |
    Where-Object { $_ -match "^$Name=" } |
    Select-Object -First 1
  if (-not $line) { return $Fallback }
  return (($line -replace "^$Name=", '')).Trim().Trim('"').Trim("'")
}

function Invoke-Git([string[]]$Arguments) {
  $out = & git @Arguments 2>&1
  if ($LASTEXITCODE -ne 0) {
    throw ("git {0} failed: {1}" -f ($Arguments -join ' '), (($out | Out-String).Trim()))
  }
  return (($out | Out-String).Trim())
}

function Test-LocalHealth([int]$Seconds = 60) {
  $deadline = (Get-Date).AddSeconds($Seconds)
  while ((Get-Date) -lt $deadline) {
    try {
      $h = Invoke-RestMethod "http://127.0.0.1:$port/healthz" -TimeoutSec 4
      if ($h.ok) { return $h }
    } catch {
      # not up yet
    }
    Start-Sleep -Seconds 1
  }
  return $null
}

function Test-PublicHealth([int]$Seconds = 90) {
  if (-not $publicHost) { return $true }
  $deadline = (Get-Date).AddSeconds($Seconds)
  while ((Get-Date) -lt $deadline) {
    try {
      $r = Invoke-WebRequest "https://$publicHost/healthz" -UseBasicParsing -TimeoutSec 10
      if ($r.StatusCode -eq 200) { return $true }
    } catch {
      # edge not ready
    }
    Start-Sleep -Seconds 2
  }
  return $false
}

function Stop-Stack {
  foreach ($name in @('PC MCP Watchdog', 'PC MCP Server', 'PC MCP Tunnel')) {
    $task = Get-ScheduledTask -TaskName $name -ErrorAction SilentlyContinue
    if ($task) {
      Disable-ScheduledTask -TaskName $name -ErrorAction SilentlyContinue | Out-Null
      Stop-ScheduledTask -TaskName $name -ErrorAction SilentlyContinue
    }
  }
  Start-Sleep -Seconds 2
  Get-CimInstance Win32_Process -Filter "Name = 'node.exe'" -ErrorAction SilentlyContinue |
    Where-Object { $_.CommandLine -like '*src/server.js*' -or $_.CommandLine -like '*src\server.js*' } |
    ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
  Get-CimInstance Win32_Process -Filter "Name = 'cloudflared.exe'" -ErrorAction SilentlyContinue |
    Where-Object { $_.CommandLine -like "*$root*" -or $_.CommandLine -like "*--url http://127.0.0.1:$port*" } |
    ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
  Start-Sleep -Seconds 2
}

function Start-Stack {
  $serverTask = Get-ScheduledTask -TaskName 'PC MCP Server' -ErrorAction SilentlyContinue
  if ($serverTask) {
    Enable-ScheduledTask -TaskName 'PC MCP Server' -ErrorAction SilentlyContinue | Out-Null
    Start-ScheduledTask -TaskName 'PC MCP Server'
  } else {
    Start-Process -FilePath 'powershell.exe' `
      -ArgumentList "-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$(Join-Path $root 'start.ps1')`"" `
      -WorkingDirectory $root -WindowStyle Hidden | Out-Null
  }

  $health = Test-LocalHealth 60
  if (-not $health) { throw 'the MCP server did not answer /healthz after the update' }
  Write-Log ("server up: mode={0}" -f $health.mode)

  $tunnelTask = Get-ScheduledTask -TaskName 'PC MCP Tunnel' -ErrorAction SilentlyContinue
  if ($tunnelTask) {
    Enable-ScheduledTask -TaskName 'PC MCP Tunnel' -ErrorAction SilentlyContinue | Out-Null
    Start-ScheduledTask -TaskName 'PC MCP Tunnel'
  } else {
    Start-Process -FilePath 'powershell.exe' `
      -ArgumentList "-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$(Join-Path $root 'scripts\run-tunnel.ps1')`"" `
      -WorkingDirectory $root -WindowStyle Hidden | Out-Null
  }

  if (-not (Test-PublicHealth 90)) {
    throw "https://$publicHost/healthz did not come back after the update"
  }
  if ($publicHost) { Write-Log "public health ok: https://$publicHost/healthz" }

  $watchdogTask = Get-ScheduledTask -TaskName 'PC MCP Watchdog' -ErrorAction SilentlyContinue
  if ($watchdogTask) {
    Enable-ScheduledTask -TaskName 'PC MCP Watchdog' -ErrorAction SilentlyContinue | Out-Null
    Start-ScheduledTask -TaskName 'PC MCP Watchdog'
    Write-Log 'watchdog restarted'
  }
}

function Invoke-Rollback([string]$Commit, [string]$Reason) {
  Write-Log "ROLLBACK to $Commit ($Reason)"
  try {
    Stop-Stack
    Invoke-Git @('checkout', '--detach', $Commit) | Out-Null
    & npm ci --no-audit --no-fund 2>&1 | ForEach-Object { Write-Log "npm: $_" }
    if ($LASTEXITCODE -ne 0) { throw 'npm ci failed during rollback' }
    Start-Stack
    Write-Log 'rollback finished; run "git switch main" when you want to retry the update'
  } catch {
    Write-Log "ROLLBACK FAILED: $($_.Exception.Message)"
    Write-Log 'start the stack manually: powershell -File start.ps1'
  }
}

# --- Preflight ---------------------------------------------------------------
$port = Get-EnvValue 'PORT' '8787'
$publicHost = Get-EnvValue 'PUBLIC_HOST' ''
$currentCommit = Invoke-Git @('rev-parse', 'HEAD')
$currentShort = Invoke-Git @('rev-parse', '--short', 'HEAD')

Write-Log "update check (current $currentShort, mode $(if ($Apply) { 'apply' } else { 'check-only' }))"

if (-not $Apply) {
  Write-Log 'check-only: nothing is changed. Run with -Apply to install.'
}

$dirty = Invoke-Git @('status', '--porcelain')
if ($dirty -and -not $Apply) {
  Write-Log 'note: the working tree has local changes; -Apply would refuse until they are committed or stashed'
}

try {
  Invoke-Git @('fetch', 'origin', '--prune') | Out-Null
} catch {
  Write-Log "git fetch failed: $($_.Exception.Message)"
  exit 1
}

$remoteCommit = Invoke-Git @('rev-parse', 'origin/main')
$behind = [int](Invoke-Git @('rev-list', '--count', 'HEAD..origin/main'))
$ahead = [int](Invoke-Git @('rev-list', '--count', 'origin/main..HEAD'))

if ($behind -eq 0) {
  if ($ahead -gt 0) {
    Write-Log "up to date with origin/main (local is ahead by $ahead commit(s))"
  } else {
    Write-Log 'already up to date'
  }
  exit 0
}

Write-Log ("{0} new commit(s) on origin/main:" -f $behind)
(Invoke-Git @('log', '--oneline', 'HEAD..origin/main')) -split "`n" | ForEach-Object { Write-Log "  $_" }

if (-not $Apply) {
  Write-Log 'check-only: run again with -Apply to install this update'
  exit 0
}

if ($dirty) {
  Write-Log 'working tree is not clean; commit or stash your changes first'
  Write-Log $dirty
  exit 1
}

# --- Apply -------------------------------------------------------------------
$versionLine = Get-Content (Join-Path $root 'package.json') -ErrorAction SilentlyContinue |
  Where-Object { $_ -match '"version"' } | Select-Object -First 1
Set-Content -Path $markerPath -Value @($currentCommit, (Get-Date).ToString('s'), $versionLine) -Encoding UTF8
Write-Log "rollback point saved: $currentShort -> $markerPath"

$failed = $false
$reason = ''

try {
  Stop-Stack
  Write-Log 'stack stopped'

  Invoke-Git @('pull', '--ff-only', 'origin', 'main') | ForEach-Object { Write-Log "git: $_" }
  $newShort = Invoke-Git @('rev-parse', '--short', 'HEAD')
  Write-Log "code updated to $newShort"

  & npm ci --no-audit --no-fund 2>&1 | ForEach-Object { Write-Log "npm: $_" }
  if ($LASTEXITCODE -ne 0) { throw 'npm ci failed' }

  if (-not $SkipTests) {
    & npm run test:v05 2>&1 | ForEach-Object { Write-Log "test: $_" }
    if ($LASTEXITCODE -ne 0) { throw 'npm run test:v05 failed' }
  }

  Start-Stack
  Write-Log "update ok: $currentShort -> $newShort"
} catch {
  $failed = $true
  $reason = $_.Exception.Message
}

if ($failed) {
  Write-Log "update failed: $reason"
  Invoke-Rollback $currentCommit $reason
  exit 1
}

exit 0
