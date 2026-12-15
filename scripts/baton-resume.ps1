# baton_resume - remove the PAUSE switch (server accepts requests again).
# If the server process itself is down, run `baton` to start it.
$ErrorActionPreference = 'Continue'
$root = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)
$pause = Join-Path $root 'PAUSE'

if (Test-Path $pause) {
  Remove-Item $pause -Force
  Write-Host 'PAUSE dihapus. Server menerima request lagi.'
} else {
  Write-Host 'Tidak ada PAUSE (server memang tidak di-pause).'
}

$portLine = Get-Content (Join-Path $root '.env') -ErrorAction SilentlyContinue |
  Where-Object { $_ -match '^PORT=' } | Select-Object -First 1
$port = if ($portLine) { (($portLine -replace '^PORT=', '')).Trim().Trim('"') } else { '8787' }
try {
  $raw = & curl.exe -s -m 5 "http://127.0.0.1:$port/healthz" 2>$null
  $h = if ($LASTEXITCODE -eq 0 -and $raw) { $raw | ConvertFrom-Json } else { $null }
} catch { $h = $null }
if ($h -and $h.ok) { Write-Host "Baton jalan (uptime $($h.uptimeSeconds)s)." }
else { Write-Host 'Server belum menjawab. Jalankan: baton' -ForegroundColor Yellow }
