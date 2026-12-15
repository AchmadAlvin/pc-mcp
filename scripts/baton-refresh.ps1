# baton_refresh - restart the Baton server process (watchdog or task brings it back).
$ErrorActionPreference = 'Continue'
$root = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)
Set-Location $root

function Get-EnvValue([string]$Name, [string]$Fallback) {
  $line = Get-Content (Join-Path $root '.env') -ErrorAction SilentlyContinue |
    Where-Object { $_ -match "^$Name=" } | Select-Object -First 1
  if (-not $line) { return $Fallback }
  return (($line -replace "^$Name=", '')).Trim().Trim('"').Trim("'")
}

$port = Get-EnvValue 'PORT' '8787'

function Get-Health {
  try {
    $raw = & curl.exe -s -m 4 "http://127.0.0.1:$port/healthz" 2>$null
    if ($LASTEXITCODE -eq 0 -and $raw) { return ($raw | ConvertFrom-Json) }
  } catch { }
  return $null
}

if (Test-Path (Join-Path $root 'PAUSE')) {
  Remove-Item (Join-Path $root 'PAUSE') -Force
  Write-Host 'PAUSE dihapus.'
}

# Make sure something will restart the server for us: watchdog first, then the server task.
$watchdog = Get-ScheduledTask -TaskName 'PC MCP Watchdog' -ErrorAction SilentlyContinue
if ($watchdog) {
  Enable-ScheduledTask -TaskName 'PC MCP Watchdog' -ErrorAction SilentlyContinue | Out-Null
  if ([string]$watchdog.State -ne 'Running') { Start-ScheduledTask -TaskName 'PC MCP Watchdog' -ErrorAction SilentlyContinue }
} else {
  $serverTask = Get-ScheduledTask -TaskName 'PC MCP Server' -ErrorAction SilentlyContinue
  if ($serverTask -and [string]$serverTask.State -ne 'Running') {
    Start-ScheduledTask -TaskName 'PC MCP Server' -ErrorAction SilentlyContinue
  }
}

$procs = Get-CimInstance Win32_Process -Filter "Name = 'node.exe'" -ErrorAction SilentlyContinue |
  Where-Object { $_.CommandLine -like '*src/server.js*' }
if ($procs) {
  foreach ($p in $procs) { Stop-Process -Id $p.ProcessId -Force -ErrorAction SilentlyContinue; Write-Host "server lama dihentikan (PID $($p.ProcessId))" }
} else {
  Write-Host 'Server lama tidak berjalan; memulai yang baru.'
}

$health = $null
for ($i = 0; $i -lt 30; $i++) {
  Start-Sleep -Seconds 3
  $health = Get-Health
  if ($health -and $health.ok) { break }
  if ($i -eq 9 -and -not $watchdog) { & (Join-Path $root 'start.ps1') }
}

if ($health -and $health.ok) {
  Write-Host "Baton refreshed (versi $($health.version), uptime $($health.uptimeSeconds)s)."
  exit 0
}
Write-Host 'Server belum menjawab setelah refresh. Cek: baton_health - log: logs\server.err.log' -ForegroundColor Yellow
exit 1
