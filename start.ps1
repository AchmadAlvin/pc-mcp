param(
  [switch]$Foreground
)

$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location $root

if (-not (Test-Path ".env")) {
  Write-Error "Missing .env. Run scripts/setup.ps1 first."
  exit 1
}

if ($Foreground) {
  node src/server.js
  exit $LASTEXITCODE
}

$logDir = Join-Path $root "logs"
New-Item -ItemType Directory -Force -Path $logDir | Out-Null
$outLog = Join-Path $logDir "server.out.log"
$errLog = Join-Path $logDir "server.err.log"

$existing = Get-CimInstance Win32_Process -Filter "Name = 'node.exe'" |
  Where-Object { $_.CommandLine -like "*src/server.js*" }

if ($existing) {
  Write-Host "pc-mcp already running (PID $($existing.ProcessId))."
  exit 0
}

$process = Start-Process -FilePath "node" `
  -ArgumentList "src/server.js" `
  -WorkingDirectory $root `
  -RedirectStandardOutput $outLog `
  -RedirectStandardError $errLog `
  -WindowStyle Hidden `
  -PassThru

Start-Sleep -Seconds 2
if ($process.HasExited) {
  Write-Error "pc-mcp failed to start. Check $errLog"
  exit 1
}

Write-Host "pc-mcp started (PID $($process.Id)). Logs: $logDir"
