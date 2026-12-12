# PC MCP - Cloudflare readiness check.
# Reports whether cloudflared, Cloudflare login, tunnels, config and DNS are ready.
# Usage: powershell -ExecutionPolicy Bypass -File scripts\check-cloudflare.ps1

$ErrorActionPreference = 'SilentlyContinue'
$repo = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)
Set-Location $repo

function Get-EnvValue($name, $fallback) {
  $line = Get-Content '.env' -ErrorAction SilentlyContinue |
    Where-Object { $_ -match "^$name=" } |
    Select-Object -First 1
  if ($line) { return (($line -replace "^$name=", '')).Trim().Trim('"').Trim("'") }
  return $fallback
}

function Section($title) { Write-Host "`n=== $title ===" -ForegroundColor Cyan }

function Ok($message) { Write-Host "[ok]   $message" -ForegroundColor Green }
function Warn($message) { Write-Host "[warn] $message" -ForegroundColor Yellow }
function Fail($message) { Write-Host "[fail] $message" -ForegroundColor Red }

$tunnelName = Get-EnvValue 'TUNNEL_NAME' 'pc-mcp'
$publicHost = Get-EnvValue 'PUBLIC_HOST' ''
$tunnelMode = Get-EnvValue 'MCP_TUNNEL_MODE' 'quick'
$port = Get-EnvValue 'PORT' '8787'

Section 'cloudflared'
$cloudflared = (Get-Command cloudflared -ErrorAction SilentlyContinue).Source
if (-not $cloudflared) {
  foreach ($candidate in @(
      'C:\Program Files (x86)\cloudflared\cloudflared.exe',
      'C:\Program Files\cloudflared\cloudflared.exe',
      (Join-Path $env:LOCALAPPDATA 'Microsoft\WinGet\Links\cloudflared.exe'))) {
    if (Test-Path $candidate) { $cloudflared = $candidate; break }
  }
}
if ($cloudflared) {
  Ok "found: $cloudflared"
  (& $cloudflared --version 2>$null) | ForEach-Object { Write-Host "       $_" }
} else {
  Fail 'cloudflared not installed. Run: winget install Cloudflare.cloudflared'
}

Section 'Cloudflare login (cert.pem)'
$homeDir = Join-Path $env:USERPROFILE '.cloudflared'
$cert = Join-Path $homeDir 'cert.pem'
if (Test-Path $cert) {
  Ok "login certificate: $cert"
} else {
  Fail "cert.pem missing. Run: cloudflared tunnel login  (choose your domain)"
}

Section "Tunnels (looking for '$tunnelName')"
if ($cloudflared -and (Test-Path $cert)) {
  $raw = & $cloudflared tunnel list --output json 2>$null
  if ($LASTEXITCODE -eq 0 -and $raw) {
    $tunnels = $raw | ConvertFrom-Json
    if ($tunnels.Count -eq 0) {
      Warn 'no tunnels yet. Run scripts\setup-tunnel.ps1 -Hostname <sub.domain>'
    } else {
      $tunnels | ForEach-Object { Write-Host ("       {0}  {1}" -f $_.id, $_.name) }
      $match = $tunnels | Where-Object { $_.name -eq $tunnelName } | Select-Object -First 1
      if ($match) { Ok "tunnel '$tunnelName' exists: $($match.id)" }
      else { Warn "tunnel '$tunnelName' not created yet" }
    }
  } else {
    Warn 'could not list tunnels (not logged in?)'
  }
} else {
  Warn 'skipped: cloudflared or login missing'
}

Section 'Local tunnel config'
$configPath = Join-Path $repo '.cloudflared\config.yml'
if (Test-Path $configPath) {
  Ok "config: $configPath"
  Get-Content $configPath | ForEach-Object { Write-Host "       $_" }
} else {
  Warn 'config.yml missing. Run scripts\setup-tunnel.ps1 once cloudflared is ready.'
}

Section '.env tunnel settings'
Write-Host "       MCP_TUNNEL_MODE = $tunnelMode"
Write-Host "       TUNNEL_NAME     = $tunnelName"
Write-Host "       PUBLIC_HOST     = $(if ($publicHost) { $publicHost } else { '(empty)' })"
Write-Host "       PORT            = $port"

Section 'DNS + public health'
if (-not $publicHost) {
  Warn 'PUBLIC_HOST is empty. Set it via setup-tunnel.ps1 -Hostname <sub.domain>.'
} else {
  $dns = Resolve-DnsName $publicHost -ErrorAction SilentlyContinue | Where-Object { $_.IPAddress -or $_.NameHost }
  if ($dns) {
    Ok "DNS resolves: $publicHost"
    $dns | Select-Object -First 3 | ForEach-Object {
      if ($_.IPAddress) { Write-Host "       $($_.IPAddress)" } else { Write-Host "       $($_.NameHost)" }
    }
  } else {
    Fail "DNS does not resolve: $publicHost"
  }
  try {
    $health = Invoke-RestMethod "https://$publicHost/healthz" -TimeoutSec 8
    Ok ("public health ok={0} swarm={1} mode={2}" -f $health.ok, $health.swarm, $health.mode)
  } catch {
    Warn "public /healthz not reachable yet: $($_.Exception.Message)"
  }
}

Section 'Next actions'
if (-not $cloudflared) {
  Write-Host '  1. winget install Cloudflare.cloudflared'
  exit 0
}
if (-not (Test-Path $cert)) {
  Write-Host '  1. cloudflared tunnel login   (pick your Cloudflare domain in the browser)'
  Write-Host '  2. re-run this check'
  exit 0
}
if (-not (Test-Path $configPath) -or -not $publicHost) {
  Write-Host '  1. powershell -ExecutionPolicy Bypass -File scripts\setup-tunnel.ps1 -Hostname mcp.domainkamu.com -TunnelName pc-mcp-swarm -Port 8787'
  Write-Host '  2. confirm the DNS record is CNAME -> <tunnel-uuid>.cfargotunnel.com, Proxied'
  Write-Host '  3. run .\PC MCP.bat'
  exit 0
}
Write-Host '  Everything looks configured. Run .\PC MCP.bat and test:'
Write-Host "  https://$publicHost/healthz"
