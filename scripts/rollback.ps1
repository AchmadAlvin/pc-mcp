# Roll the working tree back to a known-good commit, reinstall dependencies and
# restart the stack.
#
#   powershell -ExecutionPolicy Bypass -File scripts\rollback.ps1
#   powershell -ExecutionPolicy Bypass -File scripts\rollback.ps1 -Commit <sha|tag>
#
# Without -Commit the script uses the rollback point saved by scripts\update.ps1
# in logs\update-last-good.txt (the commit that ran before the last update).
# This leaves the repository in detached-HEAD mode; run "git switch main" when
# you want to return to the latest code.

param(
  [string]$Commit = ''
)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)
. (Join-Path $PSScriptRoot 'baton-common.ps1')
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

$port = Get-EnvValue 'PORT' '8787'
$publicHost = Get-EnvValue 'PUBLIC_HOST' ''

if (-not $Commit) {
  if (-not (Test-Path $markerPath)) {
    Write-Log 'no -Commit given and no rollback point found in logs\update-last-good.txt'
    exit 1
  }
  $Commit = (Get-Content $markerPath | Select-Object -First 1).Trim()
}
if (-not $Commit) {
  Write-Log 'empty rollback commit'
  exit 1
}

& git cat-file -e "$Commit^{commit}" 2>$null
if ($LASTEXITCODE -ne 0) {
  Write-Log "unknown commit: $Commit"
  exit 1
}

Write-Log "rolling back to $Commit"

foreach ($name in @('PC MCP Watchdog', 'PC MCP Server', 'PC MCP Tunnel')) {
  $task = Get-ScheduledTask -TaskName $name -ErrorAction SilentlyContinue
  if ($task) {
    Disable-ScheduledTask -TaskName $name -ErrorAction SilentlyContinue | Out-Null
    Stop-ScheduledTask -TaskName $name -ErrorAction SilentlyContinue
  }
}
Start-Sleep -Seconds 2
$watchdogFull = [IO.Path]::GetFullPath((Join-Path $root 'scripts\watchdog.ps1'))
$watchdogPattern = '(?i)-File\s+["'']?' + [regex]::Escape($watchdogFull) + '["'']?(\s|$)'
$serverEntry = ([IO.Path]::GetFullPath((Join-Path $root 'src\server.js'))) -replace '/', '\'
Get-CimInstance Win32_Process -Filter "Name = 'powershell.exe'" -ErrorAction SilentlyContinue |
  Where-Object { $_.CommandLine -and $_.CommandLine -match $watchdogPattern } |
  ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
Get-CimInstance Win32_Process -Filter "Name = 'node.exe'" -ErrorAction SilentlyContinue |
  Where-Object { $_.CommandLine -and ($_.CommandLine -replace '/', '\').IndexOf($serverEntry, [StringComparison]::OrdinalIgnoreCase) -ge 0 } |
  ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
Get-CimInstance Win32_Process -Filter "Name = 'cloudflared.exe'" -ErrorAction SilentlyContinue |
  Where-Object { $_.CommandLine -like "*$root*" -or $_.CommandLine -like "*--url http://127.0.0.1:$port*" } |
  ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
Stop-BatonBrowserProcesses | Out-Null
Start-Sleep -Seconds 2

& git checkout --detach $Commit 2>&1 | ForEach-Object { Write-Log "git: $_" }
if ($LASTEXITCODE -ne 0) {
  Write-Log 'git checkout failed; restarting the previous stack'
} else {
  & npm ci --no-audit --no-fund 2>&1 | ForEach-Object { Write-Log "npm: $_" }
  if ($LASTEXITCODE -ne 0) { Write-Log 'npm ci failed; dependencies may be inconsistent' }
}

# baton-start re-enables the tasks Stop-Stack disabled when autostart is on, and uses
# hidden processes when it is off.
& (Join-Path $root 'scripts\baton-start.ps1') -Quiet
if ($LASTEXITCODE -ne 0) {
  Write-Log 'baton-start.ps1 failed after rollback; check logs\server.err.log'
  exit 1
}

$health = $null
for ($i = 0; $i -lt 60; $i++) {
  try {
    $health = Invoke-RestMethod "http://127.0.0.1:$port/healthz" -TimeoutSec 4
    if ($health.ok) { break }
  } catch {
    # not up yet
  }
  Start-Sleep -Seconds 1
}
if (-not $health -or -not $health.ok) {
  Write-Log 'server did not come back after rollback; check logs\server.err.log'
  exit 1
}
Write-Log ("server up: mode={0}" -f $health.mode)

if ($publicHost) {
  $publicOk = $false
  for ($i = 0; $i -lt 45; $i++) {
    try {
      $r = Invoke-WebRequest "https://$publicHost/healthz" -UseBasicParsing -TimeoutSec 10
      if ($r.StatusCode -eq 200) { $publicOk = $true; break }
    } catch {
      # edge not ready
    }
    Start-Sleep -Seconds 2
  }
  if ($publicOk) { Write-Log "public health ok: https://$publicHost/healthz" }
  else { Write-Log "https://$publicHost/healthz did not answer in time; check the tunnel log" }
}
Write-Log 'watchdog restarted'

Write-Log 'rollback finished; run "git switch main" to return to the latest code'
exit 0
