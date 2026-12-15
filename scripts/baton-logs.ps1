# baton_logs - show the last lines of the watchdog, server error, and tunnel logs.
# Usage: baton_logs [-Lines 25]
param([int]$Lines = 25)

$ErrorActionPreference = 'Continue'
$root = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)
$logDir = Join-Path $root 'logs'

function Show-Tail([string]$Title, [string]$File) {
  Write-Host "`n== $Title ==" -ForegroundColor Cyan
  if (-not (Test-Path $File)) { Write-Host '(belum ada)'; return }
  $tail = Get-Content $File -Tail $Lines -ErrorAction SilentlyContinue
  if ($tail) { $tail } else { Write-Host '(kosong)' }
}

Show-Tail 'watchdog.log' (Join-Path $logDir 'watchdog.log')
Show-Tail 'server.err.log' (Join-Path $logDir 'server.err.log')
Show-Tail 'named-tunnel.err.log' (Join-Path $logDir 'named-tunnel.err.log')
Show-Tail 'quick-tunnel.err.log' (Join-Path $logDir 'quick-tunnel.err.log')
Show-Tail 'watchdog-tunnel.err.log' (Join-Path $logDir 'watchdog-tunnel.err.log')
