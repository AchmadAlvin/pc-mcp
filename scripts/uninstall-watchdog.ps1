# Remove the "PC MCP Watchdog" Scheduled Task and stop the running watchdog.
# The MCP server and tunnel keep running until they are stopped separately.

$ErrorActionPreference = 'SilentlyContinue'
$root = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)
Set-Location $root

$watchdogFull = [IO.Path]::GetFullPath((Join-Path $root 'scripts\watchdog.ps1'))
$watchdogPattern = '(?i)-File\s+["'']?' + [regex]::Escape($watchdogFull) + '["'']?(\s|$)'
Get-CimInstance Win32_Process -Filter "Name = 'powershell.exe'" |
  Where-Object { $_.CommandLine -and $_.CommandLine -match $watchdogPattern } |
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
