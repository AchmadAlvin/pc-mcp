# baton_tools - list the MCP tools the running server exposes (names only, no secrets).
$ErrorActionPreference = 'Continue'
. (Join-Path $PSScriptRoot 'baton-common.ps1')
Assert-BatonConfigured | Out-Null

$port = Get-BatonPort
$token = Get-BatonEnvValue 'MCP_TOKEN' ''

try {
  $body = '{"jsonrpc":"2.0","id":1,"method":"tools/list","params":{}}'
  $resp = Invoke-RestMethod -Method Post -Uri "http://127.0.0.1:$port/t/$token/mcp" `
    -ContentType 'application/json' -Headers @{ Accept = 'application/json, text/event-stream' } -Body $body -TimeoutSec 10
  $names = @($resp.result.tools | ForEach-Object { $_.name })
} catch {
  Write-Host "Tidak bisa membaca tools. Baton belum jalan? Coba: baton" -ForegroundColor Yellow
  Write-Host "Detail: $($_.Exception.Message)" -ForegroundColor DarkGray
  exit 1
}

Write-Host "== Tools Baton ($($names.Count)) ==" -ForegroundColor Cyan
$names | ForEach-Object { Write-Host " - $_" }
