# baton_refresh - restart the Baton server (tunnel + watchdog keep running or restart too).
# It follows the current mode: autostart on -> scheduled tasks, off -> hidden processes.
$ErrorActionPreference = 'Continue'
. (Join-Path $PSScriptRoot 'baton-common.ps1')
$root = $script:BatonRoot
Set-Location $root

if (Test-Path (Join-Path $root 'PAUSE')) {
  Remove-Item (Join-Path $root 'PAUSE') -Force -ErrorAction SilentlyContinue
  Write-Host 'PAUSE dihapus.'
}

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

& (Join-Path $PSScriptRoot 'baton-start.ps1')
exit $LASTEXITCODE
