# baton_resume - remove the PAUSE switch (server accepts requests again).
# If the server process itself is down, run `baton` to start it.
$ErrorActionPreference = 'Continue'
. (Join-Path $PSScriptRoot 'baton-common.ps1')
Assert-BatonConfigured | Out-Null
$root = $script:BatonRoot
$pause = Join-Path $root 'PAUSE'

if (Test-Path $pause) {
  Remove-Item $pause -Force
  Write-Host 'PAUSE dihapus. Server menerima request lagi.'
} else {
  Write-Host 'Tidak ada PAUSE (server memang tidak di-pause).'
}

$h = Test-BatonLocalHealth 3
if ($h -and $h.ok) { Write-Host "Baton jalan (uptime $($h.uptimeSeconds)s)." }
else { Write-Host 'Server belum menjawab. Jalankan: baton' -ForegroundColor Yellow }
