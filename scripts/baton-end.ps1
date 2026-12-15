# baton_end - stop everything and stay off.
# By default it also turns autostart off, so a reboot does not bring Baton back.
# Use -KeepAutostart to stop now but keep the "start at logon" setting.
param(
  [switch]$KeepAutostart
)

$ErrorActionPreference = 'Continue'
. (Join-Path $PSScriptRoot 'baton-common.ps1')
$root = $script:BatonRoot
Set-Location $root

Write-Host 'Menghentikan Baton...' -ForegroundColor Cyan

if (-not $KeepAutostart) {
  Disable-BatonAutostart
}
# With -KeepAutostart nothing changes: the marker and the logon tasks stay as they are.

# Stop task instances first so the watchdog cannot restart what we are about to kill.
Stop-BatonScheduledTasks
Start-Sleep -Seconds 1
$stopped = Stop-BatonProcesses

# Wait until the local endpoint stops answering, so the command is truthful.
$deadline = (Get-Date).AddSeconds(10)
while ((Get-Date) -lt $deadline) {
  if (-not (Test-BatonLocalHealth 2)) { break }
  Start-Sleep -Milliseconds 500
}
$stillUp = [bool](Test-BatonLocalHealth 2)

Write-Host ''
if ($stillUp) {
  Write-Host 'Sebagian proses masih menjawab. Jalankan baton_end sekali lagi atau cek Task Manager.' -ForegroundColor Yellow
  exit 1
}

Write-Host ("Baton berhenti total ({0} proses dihentikan)." -f $stopped) -ForegroundColor Green
if ($KeepAutostart) {
  Write-Host 'Autostart tetap aktif: Baton akan menyala lagi saat login Windows berikutnya.' -ForegroundColor Yellow
} else {
  Write-Host 'Autostart dimatikan: laptop dimatikan / login lagi -> Baton TIDAK menyala sendiri.' -ForegroundColor Green
}
Write-Host 'Nyalakan lagi: baton' -ForegroundColor Cyan
Write-Host 'Nyalakan otomatis tiap login: baton_autostart' -ForegroundColor DarkGray
exit 0
