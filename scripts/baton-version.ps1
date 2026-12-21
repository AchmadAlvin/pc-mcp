# baton_version / `baton version` - show the installed Baton version and quick status.
$ErrorActionPreference = 'Continue'
. (Join-Path $PSScriptRoot 'baton-common.ps1')
$root = $script:BatonRoot
$version = Get-BatonVersion

Write-Host ("Baton v{0}" -f $version) -ForegroundColor Cyan
Write-Host ("  Folder : {0}" -f $root)
$node = Get-Command node -ErrorAction SilentlyContinue
if ($node) {
  $nodeVersion = (& node --version 2>$null)
  Write-Host ("  Node   : {0}" -f $nodeVersion)
}
if (Test-BatonConfigured) {
  $health = Test-BatonLocalHealth 3
  if ($health -and $health.ok) {
    Write-Host ("  Status : jalan (mode {0}, v{1})" -f $health.mode, $health.version) -ForegroundColor Green
  } else {
    Write-Host '  Status : terpasang, sedang tidak jalan (nyalakan: baton)' -ForegroundColor Yellow
  }
} else {
  Write-Host '  Status : belum dikonfigurasi (jalankan: baton_setup)' -ForegroundColor Yellow
}
$askState = Get-BatonAskStateText
if (Test-BatonAskEnabled) {
  Write-Host ("  Takon  : {0} (ubah: baton rasah takon)" -f $askState)
} else {
  Write-Host ("  Takon  : {0} (ubah: baton takon)" -f $askState) -ForegroundColor Green
}
Write-Host 'Cek update: baton_update   |   Riwayat perubahan: CHANGELOG.md' -ForegroundColor DarkGray
