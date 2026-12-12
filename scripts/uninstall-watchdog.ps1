# Remove the "PC MCP Watchdog" Scheduled Task and stop the running watchdog.
# The MCP server and tunnel keep running until they are stopped separately.

$ErrorActionPreference = 'SilentlyContinue'
$root = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)
Set-Location $root

Get-CimInstance Win32_Process -Filter "Name = 'powershell.exe'" |
  Where-Object {
    $_.CommandLine -like '*watchdog.ps1*' -and
    $_.CommandLine -notlike '*install-watchdog.ps1*' -and
    $_.CommandLine -notlike '*uninstall-watchdog.ps1*'
  } |
  ForEach-Object {
    Stop-Process -Id $_.ProcessId -Force
    Write-Host "stopped watchdog PID $($_.ProcessId)"
  }

$task = Get-ScheduledTask -TaskName 'PC MCP Watchdog'
if ($task) {
  Unregister-ScheduledTask -TaskName 'PC MCP Watchdog' -Confirm:$false
  Write-Host 'removed scheduled task: PC MCP Watchdog'
} else {
  Write-Host 'scheduled task PC MCP Watchdog was not installed'
}
