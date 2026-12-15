# baton_autostart - make Baton start automatically at every Windows logon (hidden, no window).
# Registers the Server + Tunnel tasks and the Watchdog task if they are missing,
# otherwise just enables them. Requires a named tunnel (.cloudflared\config.yml).
$ErrorActionPreference = 'Continue'
$root = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)
Set-Location $root

$missing = @()
if (-not (Test-Path (Join-Path $root '.env'))) {
  $missing += '.env belum ada. Jalankan dulu: baton_help (bagian Konfigurasi).'
}
if (-not (Test-Path (Join-Path $root '.cloudflared\config.yml'))) {
  $missing += 'Config tunnel belum ada (.cloudflared\config.yml). URL tetap: scripts\setup-tunnel.ps1 -Hostname <domainmu>'
}
if ($missing.Count) {
  Write-Host 'Autostart belum bisa dipasang:' -ForegroundColor Yellow
  $missing | ForEach-Object { Write-Host " - $_" }
  exit 1
}

$serverTask = Get-ScheduledTask -TaskName 'PC MCP Server' -ErrorAction SilentlyContinue
$tunnelTask = Get-ScheduledTask -TaskName 'PC MCP Tunnel' -ErrorAction SilentlyContinue
if (-not $serverTask -or -not $tunnelTask) {
  & (Join-Path $root 'scripts\install-autostart.ps1')
} else {
  Enable-ScheduledTask -TaskName 'PC MCP Server' | Out-Null
  Enable-ScheduledTask -TaskName 'PC MCP Tunnel' | Out-Null
  Write-Host 'Task Server + Tunnel sudah ada, diaktifkan.'
}

$watchdogTask = Get-ScheduledTask -TaskName 'PC MCP Watchdog' -ErrorAction SilentlyContinue
if (-not $watchdogTask) {
  & (Join-Path $root 'scripts\install-watchdog.ps1')
} else {
  Enable-ScheduledTask -TaskName 'PC MCP Watchdog' | Out-Null
  if ([string]$watchdogTask.State -ne 'Running') { Start-ScheduledTask -TaskName 'PC MCP Watchdog' }
  Write-Host 'Watchdog sudah ada, diaktifkan.'
}

Write-Host ''
Write-Host 'Autostart aktif: Baton menyala sendiri tiap login, tanpa jendela terminal.' -ForegroundColor Green
foreach ($name in @('PC MCP Server', 'PC MCP Tunnel', 'PC MCP Watchdog')) {
  $t = Get-ScheduledTask -TaskName $name -ErrorAction SilentlyContinue
  if ($t) { Write-Host (" - {0}: {1}" -f $name, $t.State) }
}
Write-Host 'Cek: baton_health'
