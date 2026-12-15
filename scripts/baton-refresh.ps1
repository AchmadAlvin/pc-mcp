# baton_refresh - restart the Baton server (tunnel + watchdog keep running or restart too).
# It follows the current mode: autostart on -> scheduled tasks, off -> hidden processes.
$ErrorActionPreference = 'Continue'
. (Join-Path $PSScriptRoot 'baton-common.ps1')
$root = $script:BatonRoot
Set-Location $root
Assert-BatonConfigured | Out-Null

if (Test-Path (Join-Path $root 'PAUSE')) {
  Remove-Item (Join-Path $root 'PAUSE') -Force -ErrorAction SilentlyContinue
  Write-Host 'PAUSE dihapus.'
}

$watchdogRunning = (@(Get-BatonWatchdogProcess).Count -gt 0)
$procs = @(Get-BatonServerProcess)
if ($procs.Count) {
  foreach ($proc in $procs) {
    Stop-Process -Id $proc.ProcessId -Force -ErrorAction SilentlyContinue
    Write-Host "Server lama dihentikan (PID $($proc.ProcessId))."
  }
} else {
  Write-Host 'Server lama tidak berjalan; memulai yang baru.'
}
Start-Sleep -Seconds 2

# If the watchdog is alive it restarts the server by itself; wait for that before starting a
# second node process, so refresh never races the watchdog into two servers.
if ($watchdogRunning) {
  Write-Host 'Menunggu watchdog menyalakan ulang server...'
  $deadline = (Get-Date).AddSeconds(25)
  while ((Get-Date) -lt $deadline) {
    $h = Test-BatonLocalHealth 2
    if ($h -and $h.ok) {
      Write-Host ("Server jalan lagi (v{0}, mode {1})." -f $h.version, $h.mode) -ForegroundColor Green
      exit 0
    }
    Start-Sleep -Milliseconds 800
  }
  Write-Host 'Watchdog belum menyalakan server; memulai manual...' -ForegroundColor Yellow
}

& (Join-Path $PSScriptRoot 'baton-start.ps1')
exit $LASTEXITCODE
