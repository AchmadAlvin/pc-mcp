[CmdletBinding()]
param(
  [Parameter(Mandatory = $true)][string]$Hostname,
  [string]$TunnelName = 'pc-mcp',
  [int]$Port = 0
)

$ErrorActionPreference = 'Stop'
$repo = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)
Set-Location $repo

function Get-EnvValue($name, $fallback) {
  $line = Get-Content ".env" -ErrorAction SilentlyContinue | Where-Object { $_ -match "^$name=" } | Select-Object -First 1
  if ($line) { return (($line -replace "^$name=", "")).Trim().Trim('"').Trim("'") }
  return $fallback
}

function Set-EnvValue($name, $value) {
  $path = Join-Path $repo '.env'
  $lines = Get-Content $path
  $found = $false
  $lines = $lines | ForEach-Object {
    if ($_ -match "^$name=") {
      $found = $true
      "$name=$value"
    } else {
      $_
    }
  }
  if (-not $found) { $lines += "$name=$value" }
  [System.IO.File]::WriteAllText($path, (($lines -join "`r`n") + "`r`n"), (New-Object System.Text.UTF8Encoding($false)))
}

if (-not (Test-Path '.env')) {
  throw '.env not found. Run scripts/setup.ps1 first.'
}
if ($Hostname -notmatch '^[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$') {
  throw "Invalid hostname: $Hostname"
}
if ($Port -le 0) { $Port = [int](Get-EnvValue 'PORT' '8787') }

$cloudflared = (Get-Command cloudflared -ErrorAction SilentlyContinue).Source
if (-not $cloudflared) {
  $fallback = 'C:\Program Files (x86)\cloudflared\cloudflared.exe'
  if (Test-Path $fallback) { $cloudflared = $fallback }
}
if (-not $cloudflared) {
  throw 'cloudflared was not found. Install it first: winget install Cloudflare.cloudflared'
}

$listJson = & $cloudflared tunnel list --output json 2>$null
if ($LASTEXITCODE -ne 0) {
  throw "Could not list tunnels. Run 'cloudflared tunnel login' first, then retry."
}
$list = $listJson | ConvertFrom-Json
$tunnel = $list | Where-Object { $_.name -eq $TunnelName } | Select-Object -First 1

if (-not $tunnel) {
  Write-Host "Tunnel '$TunnelName' does not exist yet. Creating it..." -ForegroundColor Cyan
  & $cloudflared tunnel create $TunnelName
  if ($LASTEXITCODE -ne 0) {
    throw "Could not create tunnel. Run 'cloudflared tunnel login' first, then retry."
  }
  $listJson = & $cloudflared tunnel list --output json 2>$null
  if ($LASTEXITCODE -ne 0) {
    throw "Could not list tunnels after creating '$TunnelName'."
  }
  $list = $listJson | ConvertFrom-Json
  $tunnel = $list | Where-Object { $_.name -eq $TunnelName } | Select-Object -First 1
}

if (-not $tunnel) { throw "Tunnel '$TunnelName' still not found." }

$tunnelId = $tunnel.id
$credentials = Join-Path $HOME ".cloudflared\$tunnelId.json"
if (-not (Test-Path $credentials)) {
  throw "Credentials file not found: $credentials. Run 'cloudflared tunnel login' and recreate the tunnel."
}

Write-Host "Routing $Hostname to tunnel '$TunnelName'..." -ForegroundColor Cyan
& $cloudflared tunnel route dns $TunnelName $Hostname
if ($LASTEXITCODE -ne 0) {
  Write-Warning "DNS route command failed. It may already exist; check the Cloudflare dashboard for $Hostname."
}

$configDir = Join-Path $repo '.cloudflared'
New-Item -ItemType Directory -Force -Path $configDir | Out-Null
$configPath = Join-Path $configDir 'config.yml'
$config = @"
tunnel: $tunnelId
credentials-file: $($credentials.Replace('\', '/'))

# HTTP/2 over IPv4 is more stable on networks that drop QUIC or IPv6.
# Remove these two lines if your network handles QUIC/IPv6 well.
protocol: http2
edge-ip-version: "4"

ingress:
  - hostname: $Hostname
    service: http://127.0.0.1:$Port
  - service: http_status:404
"@
[System.IO.File]::WriteAllText($configPath, $config, (New-Object System.Text.UTF8Encoding($false)))

Set-EnvValue 'MCP_TUNNEL_MODE' 'named'
Set-EnvValue 'TUNNEL_NAME' $TunnelName
Set-EnvValue 'PUBLIC_HOST' $Hostname

Write-Host ''
Write-Host 'Named tunnel configured.' -ForegroundColor Green
Write-Host "  config : $configPath"
Write-Host "  tunnel : $TunnelName ($tunnelId)"
Write-Host "  host   : https://$Hostname"
Write-Host "  start  : .\PC MCP.bat"
Write-Host ''
Write-Host 'Make sure the DNS record is proxied (orange cloud) in Cloudflare.' -ForegroundColor Yellow
