# Register the "PC MCP Watchdog" Scheduled Task.
# The watchdog keeps the MCP server and the named Cloudflare tunnel alive and
# restarts them when they exit or when the public health check fails.
#
# No admin rights are required because it runs as the current user.
#
# Usage:
#   powershell -ExecutionPolicy Bypass -File scripts\install-watchdog.ps1

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)
Set-Location $root

$watchdog = Join-Path $root 'scripts\watchdog.ps1'
if (-not (Test-Path $watchdog)) {
  throw "Missing $watchdog"
}

$user = "$env:USERDOMAIN\$env:USERNAME"

$action = New-ScheduledTaskAction -Execute 'powershell.exe' `
  -Argument "-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$watchdog`"" `
  -WorkingDirectory $root

$trigger = New-ScheduledTaskTrigger -AtLogOn -User $user
# Belt and braces: also retry every 2 minutes. With MultipleInstances=IgnoreNew this
# only starts a new watchdog when the previous one is gone (crash, kill, resume).
$repeatTrigger = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1) `
  -RepetitionInterval (New-TimeSpan -Minutes 2) `
  -RepetitionDuration (New-TimeSpan -Days 3650)

$settings = New-ScheduledTaskSettingsSet `
  -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries `
  -StartWhenAvailable `
  -ExecutionTimeLimit ([TimeSpan]::Zero) `
  -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) `
  -MultipleInstances IgnoreNew

$principal = New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Limited

$existing = Get-ScheduledTask -TaskName 'PC MCP Watchdog' -ErrorAction SilentlyContinue
if ($existing) {
  Unregister-ScheduledTask -TaskName 'PC MCP Watchdog' -Confirm:$false
}

Register-ScheduledTask -TaskName 'PC MCP Watchdog' `
  -Action $action -Trigger @($trigger, $repeatTrigger) -Settings $settings -Principal $principal `
  -Description 'Keeps the PC MCP server and Cloudflare tunnel alive (auto-restart).' | Out-Null

Start-ScheduledTask -TaskName 'PC MCP Watchdog'
Start-Sleep -Seconds 3

$task = Get-ScheduledTask -TaskName 'PC MCP Watchdog'
$info = Get-ScheduledTaskInfo -TaskName 'PC MCP Watchdog'
Write-Host "registered + started: PC MCP Watchdog (state: $($task.State), last result: $($info.LastTaskResult))"
Write-Host "log: $root\logs\watchdog.log"
Write-Host "disable it with: Disable-ScheduledTask -TaskName 'PC MCP Watchdog'"
