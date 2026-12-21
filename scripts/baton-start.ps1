# baton - start Baton (server + tunnel + watchdog) hidden, then return.
# No console window is created for the background processes, so the terminal can be closed.
# Autostart is opt-in: unless `baton_autostart` was enabled, this only starts the current
# session. A reboot leaves Baton off until the user runs `baton` again.
param(
  [switch]$Quiet
)

$ErrorActionPreference = 'Continue'
. (Join-Path $PSScriptRoot 'baton-common.ps1')
$root = $script:BatonRoot
Set-Location $root

function Say([string]$Message, [string]$Color = '') {
  if ($Quiet) { return }
  if ($Color) { Write-Host $Message -ForegroundColor $Color } else { Write-Host $Message }
}

Assert-BatonConfigured | Out-Null

if (Test-Path (Join-Path $root 'PAUSE')) {
  Remove-Item (Join-Path $root 'PAUSE') -Force -ErrorAction SilentlyContinue
  Say 'PAUSE dihapus (server menerima request lagi).'
}

# Migration from the old default (autostart tasks always registered): turning autostart off
# by default also disables already-registered logon tasks, so a reboot no longer starts Baton.
$autostart = Test-BatonAutostartEnabled
if (-not $autostart) {
  $enabledTasks = @($script:BatonTaskNames | Where-Object {
      $task = Get-BatonTask $_
      $task -and [string]$task.State -ne 'Disabled'
    })
  if ($enabledTasks.Count -gt 0) {
    Say 'Autostart lama dimatikan (sekarang opt-in lewat baton_autostart).' 'DarkGray'
    Stop-BatonScheduledTasks
    Start-Sleep -Seconds 1
    Disable-BatonAutostart
  }
}

$health = Test-BatonLocalHealth 3
if (-not ($health -and $health.ok)) {
  if ($autostart) {
    Start-BatonAutostartTasks | Out-Null
    # Give the scheduled tasks a moment to spawn their processes.
    for ($i = 0; $i -lt 10; $i++) {
      if (@(Get-BatonServerProcess).Count -gt 0) { break }
      Start-Sleep -Milliseconds 500
    }
  }
  # A server process may exist but be hung or still booting. Give it a short grace period to
  # answer, then replace it instead of waiting 45 s and failing with "tidak menjawab".
  if (@(Get-BatonServerProcess).Count -gt 0) {
    for ($i = 0; $i -lt 20; $i++) {
      $health = Test-BatonLocalHealth 2
      if ($health -and $health.ok) { break }
      Start-Sleep -Milliseconds 500
    }
  }
  if (-not ($health -and $health.ok)) {
    $stale = @(Get-BatonServerProcess)
    if ($stale.Count -gt 0) {
      Say 'Server yang ada tidak menjawab; memulai ulang server...' 'DarkGray'
      foreach ($proc in $stale) {
        Stop-Process -Id $proc.ProcessId -Force -ErrorAction SilentlyContinue
      }
      Stop-BatonBrowserProcesses | Out-Null
      Start-Sleep -Milliseconds 800
    }
    try {
      if (Start-BatonServerHidden) { Say 'Server dimulai (hidden).' }
    } catch {
      Write-Host $_.Exception.Message -ForegroundColor Red
      exit 1
    }
  }
}

# The tunnel and watchdog are safe to request every time: both are single-instance.
$tunnelState = Start-BatonTunnelHidden
Start-BatonWatchdogHidden | Out-Null
if ($tunnelState -eq 'missing-config') {
  Say 'Tunnel bernama belum dikonfigurasi: Baton jalan lokal saja (tanpa URL publik).' 'Yellow'
  Say 'Pasang URL tetap: powershell -ExecutionPolicy Bypass -File scripts\setup-tunnel.ps1 -Hostname <domainmu>' 'DarkGray'
} elseif ($tunnelState -eq 'no-cloudflared') {
  Say 'cloudflared tidak ditemukan: Baton jalan lokal saja (tanpa URL publik).' 'Yellow'
  Say 'Pasang: winget install Cloudflare.cloudflared' 'DarkGray'
}

$health = Wait-BatonLocalHealth 45
if (-not ($health -and $health.ok)) {
  Write-Host 'Server belum menjawab di /healthz.' -ForegroundColor Red
  Write-Host 'Cek: baton_logs   (log: logs\server.err.log)' -ForegroundColor Yellow
  exit 1
}

$publicHost = Get-BatonEnvValue 'PUBLIC_HOST' ''
$tunnelUsable = ($tunnelState -ne 'missing-config' -and $tunnelState -ne 'no-cloudflared')
$publicOk = $false
if ($publicHost -and $tunnelUsable) {
  $publicOk = [bool](Wait-BatonPublicHealth 60)
}

$quickUrl = $null
if (-not $publicHost -and $tunnelUsable) {
  for ($i = 0; $i -lt 30; $i++) {
    $quickUrl = Get-BatonQuickTunnelUrl
    if ($quickUrl) { break }
    Start-Sleep -Seconds 1
  }
}

if ($Quiet) {
  Write-Host ("Baton jalan (v{0}, mode {1})." -f $health.version, $health.mode)
  exit 0
}

Write-Host ''
Write-Host '== Baton ==' -ForegroundColor Cyan
Write-Host ("  Status  : jalan (v{0}, mode {1})" -f $health.version, $health.mode)
Write-Host ("  Lokal   : http://127.0.0.1:{0}/healthz" -f (Get-BatonPort))
if ($publicHost) {
  if ($publicOk) {
    Write-Host ("  Publik  : https://{0}/healthz - sehat" -f $publicHost) -ForegroundColor Green
  } elseif (-not $tunnelUsable) {
    Write-Host ("  Publik  : https://{0}/healthz - tidak aktif (tunnel belum siap)" -f $publicHost) -ForegroundColor Yellow
  } else {
    Write-Host ("  Publik  : https://{0}/healthz - belum menjawab" -f $publicHost) -ForegroundColor Yellow
    Write-Host '            Tunnel mungkin masih menyala. Cek: baton_logs / baton_status' -ForegroundColor Yellow
  }
} elseif ($quickUrl) {
  Write-Host ("  Publik  : {0}" -f $quickUrl) -ForegroundColor Green
  Write-Host '            URL quick tunnel berubah setiap restart.' -ForegroundColor DarkGray
} else {
  Write-Host '  Publik  : tidak aktif (PUBLIC_HOST kosong / tanpa tunnel)' -ForegroundColor DarkGray
}
if ($autostart) {
  Write-Host '  Autostart: aktif (menyala sendiri tiap login Windows)' -ForegroundColor Green
} else {
  Write-Host '  Autostart: mati (default; aktifkan dengan baton_autostart)' -ForegroundColor DarkGray
}
if (Test-BatonAskEnabled) {
  Write-Host '  Takon   : takon (AI bertanya dulu sebelum memakai Baton)' -ForegroundColor DarkGray
} else {
  Write-Host '  Takon   : rasah takon (AI tidak bertanya lagi; langsung memakai Baton)' -ForegroundColor Green
}
$serverCount = @(Get-BatonServerProcess).Count
$tunnelCount = @(Get-BatonTunnelProcess).Count
$watchdogCount = @(Get-BatonWatchdogProcess).Count
Write-Host ("  Proses  : server {0} | tunnel {1} | watchdog {2}" -f $serverCount, $tunnelCount, $watchdogCount)

Write-Host ''
Write-Host 'URL connector: jalankan baton_connect' -ForegroundColor Cyan
Write-Host 'Baton berjalan di latar belakang tanpa jendela terminal. Terminal ini boleh ditutup.' -ForegroundColor Green
Write-Host 'Matikan total: baton_end   |   Cek sehat: baton_health' -ForegroundColor DarkGray
exit 0
