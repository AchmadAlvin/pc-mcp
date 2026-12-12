# Register the server and named tunnel as Scheduled Tasks at login.
# No admin rights are required because it runs as the current user.

$ErrorActionPreference = "Stop"
$root = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)
Set-Location $root

function Get-EnvValue($name, $fallback) {
  $line = Get-Content ".env" -ErrorAction SilentlyContinue | Where-Object { $_ -match "^$name=" } | Select-Object -First 1
  if ($line) { return (($line -replace "^$name=", "")).Trim().Trim('"').Trim("'") }
  return $fallback
}

$tunnelName = Get-EnvValue "TUNNEL_NAME" "pc-mcp"
$startScript = Join-Path $root "start.ps1"
$tunnelScript = Join-Path $root "scripts\run-tunnel.ps1"
$cfConfig = Join-Path $root ".cloudflared\config.yml"
if (-not (Test-Path $cfConfig)) {
  throw "Missing $cfConfig. Run scripts/setup-tunnel.ps1 first, or skip autostart and use PC MCP.bat."
}
if (-not (Test-Path $tunnelScript)) {
  throw "Missing $tunnelScript"
}

$cloudflared = (Get-Command cloudflared -ErrorAction SilentlyContinue).Source
if (-not $cloudflared) {
  $fallback = "C:\Program Files (x86)\cloudflared\cloudflared.exe"
  if (Test-Path $fallback) { $cloudflared = $fallback }
}
if (-not $cloudflared) { throw "cloudflared was not found in PATH." }

$user = "$env:USERDOMAIN\$env:USERNAME"

$serverAction = New-ScheduledTaskAction -Execute "powershell.exe" `
  -Argument "-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$startScript`"" `
  -WorkingDirectory $root

$tunnelAction = New-ScheduledTaskAction -Execute "powershell.exe" `
  -Argument "-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$tunnelScript`"" `
  -WorkingDirectory $root

$trigger = New-ScheduledTaskTrigger -AtLogOn -User $user
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries `
  -StartWhenAvailable -ExecutionTimeLimit ([TimeSpan]::Zero) -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1) `
  -Hidden -MultipleInstances IgnoreNew
$principal = New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Limited

foreach ($pair in @(
    @{ Name = "PC MCP Server"; Action = $serverAction },
    @{ Name = "PC MCP Tunnel"; Action = $tunnelAction }
  )) {
  $existing = Get-ScheduledTask -TaskName $pair.Name -ErrorAction SilentlyContinue
  if ($existing) { Unregister-ScheduledTask -TaskName $pair.Name -Confirm:$false }
  Register-ScheduledTask -TaskName $pair.Name -Action $pair.Action -Trigger $trigger `
    -Settings $settings -Principal $principal -Description "PC MCP server and tunnel (auto-start)" | Out-Null
  Write-Host "registered: $($pair.Name)"
}

Write-Host "Done. Check with: Get-ScheduledTask -TaskName 'PC MCP *'"
