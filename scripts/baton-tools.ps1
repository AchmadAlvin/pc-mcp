# baton_tools - list the MCP tools the running server exposes (names only, no secrets).
$ErrorActionPreference = 'Continue'
$root = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)

function Get-EnvValue([string]$Name, [string]$Fallback) {
  $line = Get-Content (Join-Path $root '.env') -ErrorAction SilentlyContinue |
    Where-Object { $_ -match "^$Name=" } | Select-Object -First 1
  if (-not $line) { return $Fallback }
  return (($line -replace "^$Name=", '')).Trim().Trim('"').Trim("'")
}

$port = Get-EnvValue 'PORT' '8787'
$token = Get-EnvValue 'MCP_TOKEN' ''
if (-not $token) { Write-Host '.env / MCP_TOKEN tidak ditemukan. Lihat baton_help.' -ForegroundColor Yellow; exit 1 }

try {
  $body = '{"jsonrpc":"2.0","id":1,"method":"tools/list","params":{}}'
  $resp = Invoke-RestMethod -Method Post -Uri "http://127.0.0.1:$port/t/$token/mcp" `
    -ContentType 'application/json' -Headers @{ Accept = 'application/json, text/event-stream' } -Body $body -TimeoutSec 10
  $names = @($resp.result.tools | ForEach-Object { $_.name })
} catch {
  Write-Host "Tidak bisa membaca tools (server jalan?): $($_.Exception.Message)" -ForegroundColor Yellow
  exit 1
}

Write-Host "== Tools Baton ($($names.Count)) ==" -ForegroundColor Cyan
$names | ForEach-Object { Write-Host " - $_" }
