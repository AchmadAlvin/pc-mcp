# PC MCP - quick status: server, tunnel, DNS, last audit entries.

$ErrorActionPreference = "SilentlyContinue"
$root = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)
Set-Location $root

function Get-EnvValue($name, $fallback) {
  $line = Get-Content ".env" -ErrorAction SilentlyContinue | Where-Object { $_ -match "^$name=" } | Select-Object -First 1
  if ($line) { return (($line -replace "^$name=", "")).Trim().Trim('"').Trim("'") }
  return $fallback
}

$port = Get-EnvValue "PORT" "8787"
$publicHost = Get-EnvValue "PUBLIC_HOST" ""
$tunnelMode = Get-EnvValue "MCP_TUNNEL_MODE" "quick"

function Section($title) { Write-Host "`n=== $title ===" -ForegroundColor Cyan }

Section "Server (healthz)"
try {
  $h = Invoke-RestMethod "http://127.0.0.1:$port/healthz" -TimeoutSec 4
  Write-Host ("ok={0} paused={1} uptime={2}s mode={3}" -f $h.ok, $h.paused, $h.uptimeSeconds, $h.mode)
} catch {
  Write-Host "NOT RESPONDING: $($_.Exception.Message)" -ForegroundColor Red
}

Section "Processes"
$serverEntry = ([IO.Path]::GetFullPath((Join-Path $root 'src\server.js'))) -replace '/', '\'
Get-CimInstance Win32_Process -Filter "Name = 'node.exe' OR Name = 'cloudflared.exe'" |
  Where-Object {
    ($_.Name -eq 'node.exe' -and $_.CommandLine -and ($_.CommandLine -replace '/', '\').IndexOf($serverEntry, [StringComparison]::OrdinalIgnoreCase) -ge 0) -or
    ($_.Name -eq 'cloudflared.exe' -and (
      $_.CommandLine -like "*$root\.cloudflared*" -or
      $_.CommandLine -like "*--url http://127.0.0.1:$port*"
    ))
  } |
  ForEach-Object {
    $cmd = $_.CommandLine
    if ($cmd.Length -gt 110) { $cmd = $cmd.Substring(0, 110) + "..." }
    "{0,-6} {1,-14} {2}" -f $_.ProcessId, $_.Name, $cmd
  }

Section "Autostart"
$marker = Join-Path $root '.baton-autostart'
if (Test-Path $marker) {
  $enabledTasks = @(Get-ScheduledTask -TaskName 'PC MCP*' -ErrorAction SilentlyContinue | Where-Object { [string]$_.State -ne 'Disabled' })
  if ($enabledTasks.Count) { Write-Host "aktif ($($enabledTasks.Count) task)" } else { Write-Host "marker ada tetapi task mati (jalankan baton_autostart)" -ForegroundColor Yellow }
} else {
  Write-Host "mati (default; aktifkan: baton_autostart)" -ForegroundColor DarkGray
}

Section "Tunnel"
Write-Host "mode: $tunnelMode"
if ($tunnelMode -eq "quick") {
  $url = Select-String -Path "logs\quick-tunnel.err.log" -Pattern 'https://[a-z0-9-]+\.trycloudflare\.com' -ErrorAction SilentlyContinue |
    Select-Object -Last 1
  if ($url) { Write-Host "public: $($url.Matches[0].Value)" } else { Write-Host "no quick URL yet" -ForegroundColor Yellow }
} else {
  if ($publicHost) {
    Write-Host "host: $publicHost"
    $dns = Resolve-DnsName $publicHost -ErrorAction SilentlyContinue
    if ($dns) { $dns | Select-Object Name, Type, NameHost, IPAddress | Format-Table -AutoSize | Out-String | Write-Host }
    else { Write-Host "does not resolve yet (check DNS)" -ForegroundColor Yellow }
  } else {
    Write-Host "PUBLIC_HOST is not set in .env" -ForegroundColor Yellow
  }
  Write-Host "--- named tunnel log (tail) ---"
  Get-Content "logs\named-tunnel.err.log" -Tail 6
}

Section "Last audit entries"
Get-Content "logs\audit.jsonl" -Tail 8

Section "Last HTTP requests"
Get-Content "logs\http.log" -Tail 5
