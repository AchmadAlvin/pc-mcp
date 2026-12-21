# baton_health - one-glance health check: local, public, autostart, processes, tool count.
# The token from .env is used only inside this script and is never printed.
$ErrorActionPreference = 'Continue'
. (Join-Path $PSScriptRoot 'baton-common.ps1')
$root = $script:BatonRoot
Set-Location $root
Assert-BatonConfigured | Out-Null

$failed = $false
function Tag([bool]$Ok, [string]$Label) {
  if ($Ok) { Write-Host "[OK]   $Label" -ForegroundColor Green }
  else { Write-Host "[FAIL] $Label" -ForegroundColor Red }
}

Write-Host '== Baton health ==' -ForegroundColor Cyan

$paused = Test-Path (Join-Path $root 'PAUSE')
$local = Test-BatonLocalHealth 8
if ($local -and $local.ok) {
  Tag $true ("Lokal 127.0.0.1:{0} - {1} v{2}, mode {3}, uptime {4}s, paused={5}" -f `
      (Get-BatonPort), $local.service, $local.version, $local.mode, $local.uptimeSeconds, $local.paused)
} elseif ($paused) {
  Write-Host ("[PAUSE] Lokal 127.0.0.1:{0} - server di-pause (PAUSE ada); lanjutkan: baton_resume atau baton" -f (Get-BatonPort)) -ForegroundColor Yellow
  $failed = $true
} else {
  Tag $false ("Lokal 127.0.0.1:{0} tidak menjawab - jalankan: baton" -f (Get-BatonPort))
  $failed = $true
}

$publicHost = Get-BatonEnvValue 'PUBLIC_HOST' ''
$public = $null
if ($paused) {
  Write-Host '[PAUSE] Cek publik dan tools dilewati karena server di-pause.' -ForegroundColor Yellow
} elseif ($publicHost) {
  $public = Test-BatonPublicHealth 30
  if ($public -and $public.ok) { Tag $true "Publik https://$publicHost - sehat" }
  else { Tag $false "Publik https://$publicHost tidak menjawab (tunnel?)"; $failed = $true }
} else {
  $quickUrl = Get-BatonQuickTunnelUrl
  if ($quickUrl) {
    try {
      $quickHealth = Invoke-RestMethod "$quickUrl/healthz" -TimeoutSec 15 -ErrorAction Stop
      if ($quickHealth.ok) { Tag $true "Publik $quickUrl - sehat (quick tunnel)" }
      else { Tag $false "Publik $quickUrl tidak sehat"; $failed = $true }
    } catch {
      Tag $false "Publik $quickUrl tidak menjawab"; $failed = $true
    }
  } else {
    Write-Host '[SKIP] Publik - PUBLIC_HOST kosong dan belum ada URL quick tunnel (mode lokal)'
  }
}

$autostart = Test-BatonAutostartEnabled
if ($autostart) {
  Write-Host '[INFO] Autostart: aktif (menyala sendiri tiap login Windows)' -ForegroundColor Green
} else {
  Write-Host '[INFO] Autostart: mati (default; aktifkan dengan baton_autostart)' -ForegroundColor DarkGray
}
if (Test-BatonAskEnabled) {
  Write-Host '[INFO] Takon: takon (AI bertanya dulu sebelum memakai Baton)' -ForegroundColor DarkGray
} else {
  Write-Host '[INFO] Takon: rasah takon (AI tidak bertanya lagi; langsung memakai Baton)' -ForegroundColor Green
}
foreach ($name in $script:BatonTaskNames) {
  $task = Get-BatonTask $name
  if ($task) { Write-Host ("[INFO] Task {0}: {1}" -f $name, $task.State) }
  else { Write-Host "[INFO] Task ${name}: belum terdaftar" -ForegroundColor DarkGray }
}

$serverCount = @(Get-BatonServerProcess).Count
$tunnelCount = @(Get-BatonTunnelProcess).Count
$watchdogCount = @(Get-BatonWatchdogProcess).Count
Write-Host "[INFO] Proses: server $serverCount | tunnel $tunnelCount | watchdog $watchdogCount"
if ($serverCount -gt 1) { Write-Host '[WARN] Ada lebih dari satu server node; jalankan baton_refresh.' -ForegroundColor Yellow }
if ($tunnelCount -gt 1) { Write-Host '[WARN] Ada lebih dari satu cloudflared; jalankan baton_end lalu baton.' -ForegroundColor Yellow }

$token = Get-BatonEnvValue 'MCP_TOKEN' ''
if ($token -and $local -and $local.ok -and -not $paused) {
  try {
    $body = '{"jsonrpc":"2.0","id":1,"method":"tools/list","params":{}}'
    $resp = Invoke-RestMethod -Method Post -Uri "http://127.0.0.1:$(Get-BatonPort)/t/$token/mcp" `
      -ContentType 'application/json' -Headers @{ Accept = 'application/json, text/event-stream' } -Body $body -TimeoutSec 10
    $count = @($resp.result.tools).Count
    if ($count -gt 0) { Tag $true "Tools terdaftar: $count" } else { throw 'kosong' }
  } catch {
    Tag $false 'Tools tidak bisa dibaca dari server lokal'
    $failed = $true
  }
}

if ($failed) {
  Write-Host ''
  if ($paused) {
    Write-Host 'Baton sedang di-pause. Lanjutkan: baton_resume (atau baton).' -ForegroundColor Yellow
  } else {
    Write-Host 'Ada yang FAIL. Coba: baton (nyalakan) / baton_refresh (restart) / baton_logs' -ForegroundColor Yellow
  }
  exit 1
}
Write-Host '== Semua sehat ==' -ForegroundColor Green
exit 0
