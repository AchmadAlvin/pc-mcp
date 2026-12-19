param(
  [switch]$Foreground
)

$ErrorActionPreference = "Stop"
. (Join-Path $PSScriptRoot 'scripts\baton-common.ps1')
$root = $script:BatonRoot
Set-Location $root

if (-not (Test-Path ".env")) {
  Write-Error "Missing .env. Run scripts/setup.ps1 first."
  exit 1
}

$entry = Join-Path $root 'src\server.js'

if ($Foreground) {
  node $entry
  exit $LASTEXITCODE
}

$logDir = Join-Path $root "logs"
New-Item -ItemType Directory -Force -Path $logDir | Out-Null

# Start-BatonServerHidden serializes check + spawn, so the scheduled task cannot create a
# second server when `baton` or the watchdog starts one at the same time.
$started = Start-BatonServerHidden
$health = Wait-BatonLocalHealth 20
if (-not ($health -and $health.ok)) {
  Write-Error "pc-mcp did not answer /healthz. Check $logDir\server.err.log"
  exit 1
}

if ($started) {
  Write-Host "pc-mcp started. Logs: $logDir"
} else {
  Write-Host "pc-mcp already running."
}
