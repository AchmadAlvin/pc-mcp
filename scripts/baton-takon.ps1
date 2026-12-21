# baton_takon / `baton takon` - restore the default: the AI asks once before using Baton.
# baton_rasah_takon / `baton rasah takon` - the AI never asks; it uses Baton directly.
# The choice is a marker file read by the MCP server on every initialize (new chat).
param(
  [switch]$Ask,
  [switch]$NoAsk
)

$ErrorActionPreference = 'Continue'
. (Join-Path $PSScriptRoot 'baton-common.ps1')

if ($Ask -and $NoAsk) {
  Write-Host 'Pilih salah satu: baton takon ATAU baton rasah takon.' -ForegroundColor Yellow
  exit 1
}

function Show-TakonUsage {
  Write-Host ''
  Write-Host 'Cara pakai:' -ForegroundColor Cyan
  Write-Host '  baton rasah takon   AI tidak bertanya lagi; langsung memakai Baton' -ForegroundColor Green
  Write-Host '  baton takon         kembali ke default: AI bertanya dulu sebelum memakai Baton'
  Write-Host ''
  Write-Host 'Bentuk lengkap: baton_rasah_takon / baton_takon' -ForegroundColor DarkGray
}

if (-not $Ask -and -not $NoAsk) {
  Write-Host '== Baton: takon ==' -ForegroundColor Cyan
  Write-Host ("  Sekarang : {0}" -f (Get-BatonAskStateText))
  Show-TakonUsage
  Write-Host ''
  Write-Host 'Berlaku untuk chat BARU: instruksi MCP dibaca saat chat mulai.' -ForegroundColor DarkGray
  exit 0
}

$enabled = [bool]$Ask
Set-BatonAskEnabled $enabled

Write-Host '== Baton: takon ==' -ForegroundColor Cyan
if ($enabled) {
  Write-Host '  Sekarang : takon (AI bertanya dulu sebelum memakai Baton)' -ForegroundColor Green
} else {
  Write-Host '  Sekarang : rasah takon (AI tidak bertanya lagi; langsung memakai Baton)' -ForegroundColor Green
}
Write-Host '  Disimpan : .baton-rasah-takon di folder repo (hanya penanda, bukan token)' -ForegroundColor DarkGray
Write-Host '  Berlaku  : chat BARU di Claude/ChatGPT/Gemini (instruksi MCP dibaca saat chat mulai)' -ForegroundColor DarkGray
if (-not (Test-BatonConfigured)) {
  Write-Host '  Catatan  : Baton belum dikonfigurasi. Jalankan baton_setup, lalu baton.' -ForegroundColor Yellow
} elseif (-not (Test-BatonLocalHealth 3)) {
  Write-Host '  Catatan  : Baton sedang tidak jalan. Nyalakan: baton' -ForegroundColor DarkGray
}
Write-Host ''
Write-Host 'Kalau connector sudah terbuka, mulai chat baru (tidak perlu hapus connector).' -ForegroundColor DarkGray
exit 0
