# baton - start Baton (server + tunnel) without opening any new window.
# Uses the Scheduled Tasks / watchdog when they exist (all hidden), otherwise
# starts the server (and named tunnel, if configured) as hidden processes.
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
$publicHost = Get-EnvValue 'PUBLIC_HOST' ''

function Get-Health {
  try {
    $raw = & curl.exe -s -m 4 "http://127.0.0.1:$port/healthz" 2>$null
    if ($LASTEXITCODE -eq 0 -and $raw) { return ($raw | ConvertFrom-Json) }
  } catch { }
  try { return (Invoke-RestMethod "http://127.0.0.1:$port/healthz" -TimeoutSec 4) } catch { return $null }
}

if (Test-Path (Join-Path $root 'PAUSE')) {
  Remove-Item (Join-Path $root 'PAUSE') -Force
  Write-Host 'PAUSE dihapus (server diizinkan menerima request lagi).'
}

$health = Get-Health
if ($health -and $health.ok) {
  Write-Host "Baton sudah jalan (versi $($health.version), uptime $($health.uptimeSeconds)s)."
  if ($publicHost) { Write-Host "Publik: https://$publicHost/healthz" }
  exit 0
}

function Start-TaskIfPresent([string]$Name) {
  $task = Get-ScheduledTask -TaskName $Name -ErrorAction SilentlyContinue
  if (-not $task) { return $false }
  Enable-ScheduledTask -TaskName $Name -ErrorAction SilentlyContinue | Out-Null
  if ([string]$task.State -ne 'Running') {
    Start-ScheduledTask -TaskName $Name -ErrorAction SilentlyContinue
  }
  return $true
}

$hasWatchdog = Start-TaskIfPresent 'PC MCP Watchdog'
$hasServerTask = Start-TaskIfPresent 'PC MCP Server'
$hasTunnelTask = Start-TaskIfPresent 'PC MCP Tunnel'

if (-not $hasWatchdog -and -not $hasServerTask) {
  # No scheduled tasks yet: start server + named tunnel hidden, directly.
  & (Join-Path $root 'start.ps1')
  if ((Test-Path (Join-Path $root '.cloudflared\config.yml')) -and -not $hasTunnelTask) {
    Start-Process -FilePath 'powershell.exe' -WindowStyle Hidden -WorkingDirectory $root `
      -ArgumentList "-NoProfile -ExecutionPolicy Bypass -File `"$root\scripts\run-tunnel.ps1`""
    Write-Host 'Tunnel dimulai (hidden).'
  }
}

$health = $null
for ($i = 0; $i -lt 20; $i++) {
  Start-Sleep -Seconds 3
  $health = Get-Health
  if ($health -and $health.ok) { break }
}

if ($health -and $health.ok) {
  Write-Host "Baton jalan (versi $($health.version), mode $($health.mode))."
  Write-Host "Lokal : http://127.0.0.1:$port/healthz"
  if ($publicHost) {
    Write-Host "Publik: https://$publicHost/healthz"
    Write-Host "Connector AI: https://$publicHost/t/<MCP_TOKEN-di-.env>/mcp (token bersifat rahasia, jangan dibagikan)"
  }
  Write-Host 'Cek kapan saja: baton_health'
  exit 0
}

Write-Host 'Baton belum menjawab. Cek log: logs\server.err.log dan logs\watchdog.log, lalu jalankan baton_health.' -ForegroundColor Yellow
exit 1
