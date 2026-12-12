# PC MCP - print the local and public MCP endpoints for the owner.
# Run locally; the token is shown only in your own terminal.
# Usage: powershell -ExecutionPolicy Bypass -File scripts\show-endpoints.ps1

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

$port = Get-EnvValue 'PORT' '8787'
$hostname = Get-EnvValue 'PUBLIC_HOST' ''
$token = Get-EnvValue 'MCP_TOKEN' ''
$mode = Get-EnvValue 'MCP_TUNNEL_MODE' 'quick'

if (-not $token) {
  Write-Host '.env has no MCP_TOKEN. Run scripts/setup.ps1 first.' -ForegroundColor Red
  exit 1
}

Write-Host ''
Write-Host 'PC MCP endpoints' -ForegroundColor Cyan
Write-Host "  tunnel mode : $mode"
Write-Host "  local health: http://127.0.0.1:$port/healthz"
Write-Host "  local MCP   : http://127.0.0.1:$port/t/$token/mcp"
if ($hostname) {
  Write-Host "  public health: https://$hostname/healthz"
  Write-Host "  public MCP   : https://$hostname/t/$token/mcp"
} else {
  Write-Host '  public MCP   : (PUBLIC_HOST is empty)' -ForegroundColor Yellow
}
Write-Host ''
Write-Host 'Owner token = full access. Never give it to a worker AI.' -ForegroundColor Yellow
Write-Host 'Worker tokens: node scripts/new-agent-token.js <agent-id>' -ForegroundColor DarkGray
Write-Host ''

Write-Host 'Health check' -ForegroundColor Cyan
try {
  $local = Invoke-RestMethod "http://127.0.0.1:$port/healthz" -TimeoutSec 5
  Write-Host ("  local : ok={0} swarm={1} mode={2}" -f $local.ok, $local.swarm, $local.mode) -ForegroundColor Green
} catch {
  Write-Host "  local : not responding ($($_.Exception.Message))" -ForegroundColor Red
}
if ($hostname) {
  try {
    $public = Invoke-RestMethod "https://$hostname/healthz" -TimeoutSec 15
    Write-Host ("  public: ok={0} swarm={1} mode={2}" -f $public.ok, $public.swarm, $public.mode) -ForegroundColor Green
  } catch {
    Write-Host "  public: not reachable ($($_.Exception.Message))" -ForegroundColor Yellow
  }
}
Write-Host ''
