param(
  [switch]$Hard,
  [switch]$Resume
)

$ErrorActionPreference = "SilentlyContinue"
$root = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)
. (Join-Path $PSScriptRoot 'baton-common.ps1')
Set-Location $root

function Get-EnvValue($name, $fallback) {
  $line = Get-Content ".env" -ErrorAction SilentlyContinue | Where-Object { $_ -match "^$name=" } | Select-Object -First 1
  if ($line) { return (($line -replace "^$name=", "")).Trim().Trim('"').Trim("'") }
  return $fallback
}

if ($Resume) {
  Remove-Item "PAUSE" -Force
  Write-Host "PAUSE removed. The server accepts requests again."
  exit 0
}

if (-not $Hard) {
  New-Item "PAUSE" -ItemType File -Force | Out-Null
  Write-Host "PAUSE created. All MCP requests will return 503."
  Write-Host "Run .\scripts\stop.ps1 -Resume to re-enable."
  exit 0
}

Remove-Item "PAUSE" -Force

$port = Get-EnvValue "PORT" "8787"
$tunnelName = Get-EnvValue "TUNNEL_NAME" "pc-mcp"

$serverEntry = ([IO.Path]::GetFullPath((Join-Path $root 'src\server.js'))) -replace '/', '\'
$listenerPids = @()
try {
  $listenerPids = @(Get-NetTCPConnection -LocalPort ([int]$port) -State Listen -ErrorAction Stop | ForEach-Object { [int]$_.OwningProcess })
} catch { }
$killed = 0
foreach ($name in @("node.exe", "cloudflared.exe")) {
  Get-CimInstance Win32_Process -Filter "Name = '$name'" -ErrorAction SilentlyContinue | Where-Object {
    ($_.Name -eq "node.exe" -and (
        ($_.CommandLine -and ($_.CommandLine -replace '/', '\').IndexOf($serverEntry, [StringComparison]::OrdinalIgnoreCase) -ge 0) -or
        ($_.CommandLine -match '(?i)(^|\s|")src[\\/]server\.js("|\s|$)' -and ($listenerPids -contains [int]$_.ProcessId))
      )) -or
    ($_.Name -eq "cloudflared.exe" -and (
      $_.CommandLine -like "*$tunnelName*" -or
      $_.CommandLine -like "*$root\.cloudflared*" -or
      $_.CommandLine -like "*--url http://127.0.0.1:$port*"
    ))
  } | ForEach-Object {
    Stop-Process -Id $_.ProcessId -Force
    Write-Host "stopped $($_.Name) PID $($_.ProcessId)"
    $killed++
  }
}

$killed += (Stop-BatonBrowserProcesses)
if ($killed -eq 0) { Write-Host "No PC MCP process is running." }
