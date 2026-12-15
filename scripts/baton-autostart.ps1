# baton_autostart - start Baton automatically at every Windows logon (hidden, no window).
#   baton_autostart        enable autostart and start Baton now
#   baton_autostart -Off   disable autostart (the current session keeps running)
param(
  [switch]$Off
)

$ErrorActionPreference = 'Continue'
. (Join-Path $PSScriptRoot 'baton-common.ps1')
$root = $script:BatonRoot
Set-Location $root

if ($Off) {
  Disable-BatonAutostart
  Write-Host 'Autostart dimatikan. Baton tidak akan menyala sendiri saat login Windows.' -ForegroundColor Green
  $health = Test-BatonLocalHealth 3
  if ($health -and $health.ok) {
    Write-Host 'Baton yang sedang jalan tetap jalan. Matikan total: baton_end' -ForegroundColor DarkGray
  } else {
    Write-Host 'Baton sedang tidak jalan. Nyalakan: baton' -ForegroundColor DarkGray
  }
  exit 0
}

if (-not (Test-Path (Join-Path $root '.env'))) {
  Write-Host 'File .env belum ada. Jalankan dulu: baton_setup' -ForegroundColor Yellow
  exit 1
}

$tunnelMode = Get-BatonTunnelMode
$configPath = Join-Path $root '.cloudflared\config.yml'
if ($tunnelMode -eq 'named' -and -not (Test-Path $configPath)) {
  Write-Host 'Config tunnel bernama belum ada (.cloudflared\config.yml).' -ForegroundColor Yellow
  Write-Host 'Autostart tetap dipasang, tetapi hanya server lokal yang menyala.' -ForegroundColor Yellow
  Write-Host 'URL publik: jalankan scripts\setup-tunnel.ps1 -Hostname <domainmu> lalu baton_autostart lagi.' -ForegroundColor DarkGray
}
if (-not (Resolve-BatonCloudflared)) {
  Write-Host 'cloudflared tidak ditemukan: autostart hanya menjalankan server lokal.' -ForegroundColor Yellow
  Write-Host 'Pasang cloudflared untuk URL publik: winget install Cloudflare.cloudflared' -ForegroundColor DarkGray
}

# Register (or refresh) the hidden logon tasks. The watchdog task is the safety net.
$needsTunnel = ($tunnelMode -eq 'named' -and (Test-Path $configPath) -and (Resolve-BatonCloudflared))
$serverTask = Get-BatonTask 'PC MCP Server'
$tunnelTask = Get-BatonTask 'PC MCP Tunnel'
$watchdogTask = Get-BatonTask 'PC MCP Watchdog'
if (-not $serverTask -or ($needsTunnel -and -not $tunnelTask)) {
  & (Join-Path $root 'scripts\install-autostart.ps1')
} else {
  Enable-ScheduledTask -TaskName 'PC MCP Server' -ErrorAction SilentlyContinue | Out-Null
  if ($tunnelTask) { Enable-ScheduledTask -TaskName 'PC MCP Tunnel' -ErrorAction SilentlyContinue | Out-Null }
  Write-Host 'Task server + tunnel sudah ada, diaktifkan.' -ForegroundColor Green
}
if (-not $watchdogTask) {
  & (Join-Path $root 'scripts\install-watchdog.ps1')
} else {
  Enable-ScheduledTask -TaskName 'PC MCP Watchdog' -ErrorAction SilentlyContinue | Out-Null
  if (@(Get-BatonWatchdogProcess).Count -eq 0 -and [string]$watchdogTask.State -ne 'Running') {
    Start-ScheduledTask -TaskName 'PC MCP Watchdog' -ErrorAction SilentlyContinue
  }
  Write-Host 'Task Watchdog sudah ada, diaktifkan.' -ForegroundColor Green
}

Set-BatonAutostartMarker $true

# Start the hidden stack now (or confirm it is already healthy).
& (Join-Path $root 'scripts\baton-start.ps1') -Quiet

Write-Host ''
Write-Host 'Autostart aktif: Baton menyala sendiri tiap login Windows, tanpa jendela terminal.' -ForegroundColor Green
foreach ($name in $script:BatonTaskNames) {
  $task = Get-BatonTask $name
  if ($task) { Write-Host (" - {0}: {1}" -f $name, $task.State) }
}
Write-Host 'Matikan autostart (tetap jalan sekarang): baton_autostart -Off' -ForegroundColor DarkGray
Write-Host 'Matikan total: baton_end' -ForegroundColor DarkGray
exit 0
