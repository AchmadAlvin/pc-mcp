# Register the server (and named tunnel, when configured) as hidden Scheduled Tasks at login.
# No admin rights are required because it runs as the current user.
# A quick tunnel needs no separate task: the watchdog starts and supervises it.

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)
Set-Location $root

function Get-EnvValue($name, $fallback) {
  $line = Get-Content ".env" -ErrorAction SilentlyContinue | Where-Object { $_ -match "^$name=" } | Select-Object -First 1
  if ($line) { return (($line -replace "^$name=", "")).Trim().Trim('"').Trim("'") }
  return $fallback
}

if (-not (Test-Path (Join-Path $root '.env'))) {
  throw 'Missing .env. Run baton_setup first.'
}

$tunnelName = Get-EnvValue 'TUNNEL_NAME' 'pc-mcp'
$tunnelMode = (Get-EnvValue 'MCP_TUNNEL_MODE' '').ToLowerInvariant()
$configPath = Join-Path $root '.cloudflared\config.yml'
if (-not $tunnelMode) {
  if (Test-Path $configPath) { $tunnelMode = 'named' } else { $tunnelMode = 'quick' }
}

$cloudflared = (Get-Command cloudflared -ErrorAction SilentlyContinue).Source
if (-not $cloudflared) {
  foreach ($candidate in @('C:\Program Files (x86)\cloudflared\cloudflared.exe', 'C:\Program Files\cloudflared\cloudflared.exe')) {
    if (Test-Path $candidate) { $cloudflared = $candidate; break }
  }
}

$startScript = Join-Path $root 'start.ps1'
$tunnelScript = Join-Path $root 'scripts\run-tunnel.ps1'
$needTunnel = ($tunnelMode -eq 'named' -and (Test-Path $configPath) -and (Test-Path $tunnelScript) -and $cloudflared)

$user = "$env:USERDOMAIN\$env:USERNAME"
$trigger = New-ScheduledTaskTrigger -AtLogOn -User $user
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries `
  -StartWhenAvailable -ExecutionTimeLimit ([TimeSpan]::Zero) -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1) `
  -Hidden -MultipleInstances IgnoreNew
$principal = New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Limited

function Register-BatonTask([string]$Name, [string]$ScriptPath) {
  $action = New-ScheduledTaskAction -Execute 'powershell.exe' `
    -Argument "-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$ScriptPath`"" `
    -WorkingDirectory $root
  $existing = Get-ScheduledTask -TaskName $Name -ErrorAction SilentlyContinue
  if ($existing) { Unregister-ScheduledTask -TaskName $Name -Confirm:$false }
  Register-ScheduledTask -TaskName $Name -Action $action -Trigger $trigger `
    -Settings $settings -Principal $principal -Description 'Baton server and tunnel (auto-start at login)' | Out-Null
  Write-Host "registered: $Name"
}

Register-BatonTask 'PC MCP Server' $startScript

if ($needTunnel) {
  Register-BatonTask 'PC MCP Tunnel' $tunnelScript
} else {
  $existing = Get-ScheduledTask -TaskName 'PC MCP Tunnel' -ErrorAction SilentlyContinue
  if ($existing) {
    Disable-ScheduledTask -TaskName 'PC MCP Tunnel' -ErrorAction SilentlyContinue | Out-Null
    Write-Host 'PC MCP Tunnel task disabled (no named tunnel configured; quick/local mode).'
  }
}

Write-Host ''
Write-Host 'Done. Check with: Get-ScheduledTask -TaskName ''PC MCP *''' -ForegroundColor Green
