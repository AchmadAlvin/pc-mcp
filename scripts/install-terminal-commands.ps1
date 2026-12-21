# install-terminal-commands - put the `baton*` commands on this user's PATH.
# Run once from the repo root, then reopen the terminal:
#   powershell -ExecutionPolicy Bypass -File scripts\install-terminal-commands.ps1
$ErrorActionPreference = 'Continue'
$root = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)
$terminalDir = Join-Path $root 'terminal'

Write-Host '== Syarat ==' -ForegroundColor Cyan
function Check([string]$Label, [bool]$Ok, [string]$Note) {
  if ($Ok) { Write-Host "[OK]      $Label $Note" -ForegroundColor Green }
  else { Write-Host "[MISSING] $Label $Note" -ForegroundColor Yellow }
}

$nodeCmd = Get-Command node -ErrorAction SilentlyContinue
$nodeOk = $false; $nodeNote = '(tidak ditemukan - pasang dari https://nodejs.org)'
if ($nodeCmd) {
  $v = (& node --version 2>$null) -replace '^v', ''
  $major = 0; [void][int]::TryParse(($v -split '\.')[0], [ref]$major)
  $nodeOk = $major -ge 20
  $nodeNote = "(terpasang v$v; butuh 20+)"
}
Check 'Node.js 20+' $nodeOk $nodeNote
Check 'Git' ([bool](Get-Command git -ErrorAction SilentlyContinue)) '(untuk update/rollback repo)'
$cf = (Get-Command cloudflared -ErrorAction SilentlyContinue).Source
if (-not $cf) { foreach ($c in @('C:\Program Files (x86)\cloudflared\cloudflared.exe', 'C:\Program Files\cloudflared\cloudflared.exe')) { if (Test-Path $c) { $cf = $c; break } } }
Check 'cloudflared (tunnel)' ([bool]$cf) '(untuk URL publik)'
Check 'ripgrep / rg (opsional)' ([bool](Get-Command rg -ErrorAction SilentlyContinue)) '(pencarian kode lebih cepat)'
$chrome = @('C:\Program Files\Google\Chrome\Application\chrome.exe', 'C:\Program Files (x86)\Google\Chrome\Application\chrome.exe') | Where-Object { Test-Path $_ } | Select-Object -First 1
Check 'Chrome (opsional)' ([bool]$chrome) '(hanya untuk browser_*)'

Write-Host ''
Write-Host '== Pasang perintah ke PATH pengguna ==' -ForegroundColor Cyan
$userPath = [Environment]::GetEnvironmentVariable('Path', 'User')
$entries = @($userPath -split ';' | Where-Object { $_ })
if ($entries -contains $terminalDir) {
  Write-Host "Sudah ada di PATH: $terminalDir"
} else {
  $newPath = (@($entries) + $terminalDir) -join ';'
  [Environment]::SetEnvironmentVariable('Path', $newPath, 'User')
  $env:Path = $env:Path + ';' + $terminalDir
  Write-Host "Ditambahkan ke PATH: $terminalDir"
}

Write-Host ''
Write-Host 'Perintah yang tersedia:' -ForegroundColor Cyan
Write-Host '  baton (start), baton version, baton help, baton setup, baton end'
Write-Host '  baton health, baton connect, baton refresh, baton autostart [off]'
Write-Host '  baton stop [hard], baton resume, baton status, baton logs, baton tools'
Write-Host '  baton grill, baton update, baton rollback'
Write-Host '  baton rasah takon (AI tidak bertanya lagi), baton takon (kembalikan)'
Write-Host '  Bentuk lengkap: baton_setup, baton_version, baton_health, baton_help, dst.'
Write-Host ''
Write-Host 'Selesai. Tutup terminal ini, buka lagi, lalu coba: baton_help' -ForegroundColor Green
Write-Host 'Belum punya .env? Jalankan: baton_setup' -ForegroundColor Green
