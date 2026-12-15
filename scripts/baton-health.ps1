# baton_health - one-glance health check: local, public, tasks, processes, tool count.
# The token from .env is used only inside this script and is never printed.
$ErrorActionPreference = 'Continue'
$root = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)
Set-Location $root

function Get-EnvValue([string]$Name, [string]$Fallback) {
  $line = Get-Content (Join-Path $root '.env') -ErrorAction SilentlyContinue |
    Where-Object { $_ -match "^$Name=" } | Select-Object -First 1
  if (-not $line) { return $Fallback }
  return (($line -replace "^$Name=", '')).Trim().Trim('"').Trim("'")
}

$port = Get-EnvValue 'PORT' '8787'
$publicHost = Get-EnvValue 'PUBLIC_HOST' ''
$failed = $false

function Tag([bool]$Ok, [string]$Label) {
  if ($Ok) { Write-Host "[OK]   $Label" -ForegroundColor Green }
  else { Write-Host "[FAIL] $Label" -ForegroundColor Red }
}

Write-Host '== Baton health ==' -ForegroundColor Cyan

try {
  $raw = & curl.exe -s -m 8 "http://127.0.0.1:$port/healthz" 2>$null
  $h = if ($LASTEXITCODE -eq 0 -and $raw) { $raw | ConvertFrom-Json } else { $null }
} catch { $h = $null }
if ($h -and $h.ok) {
  $localLine = "Lokal 127.0.0.1:$port - {0} v{1}, mode {2}, uptime {3}s, paused={4}" -f $h.service, $h.version, $h.mode, $h.uptimeSeconds, $h.paused
  Tag $true $localLine
} else {
  Tag $false "Lokal 127.0.0.1:$port tidak menjawab - jalankan: baton"
  $failed = $true
}

if ($publicHost) {
  try {
    $raw = & curl.exe -s -m 20 "https://$publicHost/healthz" 2>$null
    $p = if ($LASTEXITCODE -eq 0 -and $raw) { $raw | ConvertFrom-Json } else { $null }
  } catch { $p = $null }
  if ($p -and $p.ok) { Tag $true "Publik https://$publicHost - sehat" }
  else { Tag $false "Publik https://$publicHost tidak menjawab (tunnel?)"; $failed = $true }
} else {
  Write-Host '[SKIP] Publik - PUBLIC_HOST kosong di .env (mode lokal saja)'
}

foreach ($name in @('PC MCP Watchdog', 'PC MCP Server', 'PC MCP Tunnel')) {
  $task = Get-ScheduledTask -TaskName $name -ErrorAction SilentlyContinue
  if ($task) { Write-Host ("[INFO] Task {0}: {1}" -f $name, $task.State) }
  else { Write-Host "[INFO] Task ${name}: belum terdaftar (jalankan baton_autostart)" -ForegroundColor Yellow }
}

$nodeCount = @(Get-CimInstance Win32_Process -Filter "Name = 'node.exe'" -ErrorAction SilentlyContinue |
  Where-Object { $_.CommandLine -like '*src/server.js*' }).Count
$cfCount = @(Get-CimInstance Win32_Process -Filter "Name = 'cloudflared.exe'" -ErrorAction SilentlyContinue).Count
Write-Host "[INFO] Proses server node: $nodeCount | cloudflared: $cfCount"

$token = Get-EnvValue 'MCP_TOKEN' ''
if ($token -and $h -and $h.ok) {
  try {
    $body = '{"jsonrpc":"2.0","id":1,"method":"tools/list","params":{}}'
    $resp = Invoke-RestMethod -Method Post -Uri "http://127.0.0.1:$port/t/$token/mcp" `
      -ContentType 'application/json' -Headers @{ Accept = 'application/json, text/event-stream' } -Body $body -TimeoutSec 10
    $count = @($resp.result.tools).Count
    if ($count -gt 0) { Tag $true "Tools terdaftar: $count" } else { throw 'kosong' }
  } catch {
    Tag $false 'Tools tidak bisa dibaca dari server lokal'
    $failed = $true
  }
}

if ($failed) { Write-Host '== Ada yang FAIL di atas. Perintah: baton (nyalakan) / baton_refresh (restart) ==' -ForegroundColor Yellow; exit 1 }
Write-Host '== Semua sehat ==' -ForegroundColor Green
exit 0
