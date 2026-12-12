# Run the named Cloudflare tunnel in the foreground.
# Used by the "PC MCP Tunnel" Scheduled Task together with -WindowStyle Hidden,
# so no console window appears when the task starts at logon.
# The "PC MCP Watchdog" task is the safety net and restarts the tunnel if needed.

param(
  [string]$TunnelName = ''
)

$ErrorActionPreference = 'Continue'
$root = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)
Set-Location $root

$logDir = Join-Path $root 'logs'
New-Item -ItemType Directory -Force -Path $logDir | Out-Null

function Get-EnvValue([string]$Name, [string]$Fallback) {
  $line = Get-Content (Join-Path $root '.env') -ErrorAction SilentlyContinue |
    Where-Object { $_ -match "^$Name=" } |
    Select-Object -First 1
  if (-not $line) { return $Fallback }
  return (($line -replace "^$Name=", '')).Trim().Trim('"').Trim("'")
}

if (-not $TunnelName) { $TunnelName = Get-EnvValue 'TUNNEL_NAME' 'pc-mcp' }
$configPath = Join-Path $root '.cloudflared\config.yml'

$cloudflared = (Get-Command cloudflared -ErrorAction SilentlyContinue).Source
if (-not $cloudflared) {
  foreach ($candidate in @(
      'C:\Program Files (x86)\cloudflared\cloudflared.exe',
      'C:\Program Files\cloudflared\cloudflared.exe'
    )) {
    if (Test-Path $candidate) { $cloudflared = $candidate; break }
  }
}

if (-not $cloudflared) { Write-Error 'cloudflared was not found in PATH.'; exit 1 }
if (-not (Test-Path $configPath)) { Write-Error "Missing tunnel config: $configPath"; exit 1 }

$errLog = Join-Path $logDir 'named-tunnel.err.log'
if ((Test-Path $errLog) -and (Get-Item $errLog).Length -gt 5MB) {
  Move-Item $errLog "$errLog.1" -Force -ErrorAction SilentlyContinue
}

# Foreground process keeps the Scheduled Task in the Running state; stderr goes to a log.
& $cloudflared --config $configPath tunnel --no-autoupdate run $TunnelName 2>> $errLog
exit $LASTEXITCODE
