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

# Stop the watchdog first. Otherwise it sees the dead server on its next 15 s tick and
# starts a replacement while this command is also starting one.
$watchdogTask = Get-BatonTask 'PC MCP Watchdog'
foreach ($proc in @(Get-BatonWatchdogProcess)) {
  Stop-Process -Id $proc.ProcessId -Force -ErrorAction SilentlyContinue
  Write-Host "Watchdog lama dihentikan (PID $($proc.ProcessId))."
}
if ($watchdogTask -and [string]$watchdogTask.State -eq 'Running') {
  Stop-ScheduledTask -TaskName 'PC MCP Watchdog' -ErrorAction SilentlyContinue | Out-Null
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

# A forced server kill does not run its browser cleanup, so release the automation profile.
Stop-BatonBrowserProcesses | Out-Null

# Wait for the old process to disappear before starting a replacement. This is normally
# instant, but a process that is still shutting down must not hold the port.
$deadline = (Get-Date).AddSeconds(10)
while ((Get-Date) -lt $deadline) {
  if (@(Get-BatonServerProcess).Count -eq 0) { break }
  Start-Sleep -Milliseconds 250
}
if (@(Get-BatonServerProcess).Count -gt 0) {
  foreach ($proc in @(Get-BatonServerProcess)) {
    Stop-Process -Id $proc.ProcessId -Force -ErrorAction SilentlyContinue
  }
  Start-Sleep -Milliseconds 500
}

# baton-start starts the server, reuses the running tunnel, and starts the watchdog again.
& (Join-Path $PSScriptRoot 'baton-start.ps1')
exit $LASTEXITCODE
