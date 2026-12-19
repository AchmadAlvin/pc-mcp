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

$entry = Join-Path $root 'src\server.js'

if ($Foreground) {
  node $entry
  exit $LASTEXITCODE
}

$logDir = Join-Path $root "logs"
New-Item -ItemType Directory -Force -Path $logDir | Out-Null
$outLog = Join-Path $logDir "server.out.log"
$errLog = Join-Path $logDir "server.err.log"

$expectedEntry = ($entry -replace '/', '\').ToLowerInvariant()
$existing = Get-CimInstance Win32_Process -Filter "Name = 'node.exe'" -ErrorAction SilentlyContinue |
  Where-Object { $_.CommandLine -and ($_.CommandLine -replace '/', '\').ToLowerInvariant().Contains($expectedEntry) }

if ($existing) {
  Write-Host "pc-mcp already running (PID $($existing.ProcessId))."
  exit 0
}

$process = Start-Process -FilePath "node" `
  -ArgumentList "`"$entry`"" `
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
