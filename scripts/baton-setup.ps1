# baton_setup - guided, hands-on setup for a new install.
# Interactive: run `baton_setup` in a terminal and answer the prompts. Every step is explained
# and applied immediately: prerequisites -> sandbox folder -> mode -> port -> public access ->
# token -> npm -> PATH -> named tunnel -> try starting and health check.
# Non-interactive (flags or redirected input): the same steps using the parameters below.
#
#   baton_setup
#   baton_setup -Root "C:\Users\You\Documents\Projects" -Mode standard
#   baton_setup -PublicHost "mcp.example.com" -Tunnel
#   baton_setup -Force        (rewrite .env with the parameters; existing token is kept)
param(
  [string]$Root = '',
  [ValidateSet('restricted', 'standard', 'unrestricted')]
  [string]$Mode = '',
  [int]$Port = 0,
  [string]$PublicHost = '',
  [string]$TunnelName = '',
  [switch]$Force,
  [switch]$NewToken,
  [switch]$Tunnel,
  [switch]$Start,
  [switch]$NoStart,
  [switch]$SkipNpm,
  [switch]$SkipPath,
  [switch]$NonInteractive,
  [switch]$Prompt
)

$ErrorActionPreference = 'Continue'
$repo = Split-Path -Parent $PSScriptRoot
Set-Location $repo

$stdinRedirected = $true
try { $stdinRedirected = [Console]::IsInputRedirected } catch { $stdinRedirected = $true }
$script:GuideMode = (-not $NonInteractive) -and ((-not $stdinRedirected) -or $Prompt)

function Write-Head([string]$Text) {
  Write-Host ''
  Write-Host ("== {0} ==" -f $Text) -ForegroundColor Cyan
}

function Fail([string]$Message) {
  Write-Host ''
  Write-Host ("[GAGAL] {0}" -f $Message) -ForegroundColor Red
  Write-Host 'Perbaiki pesan di atas, lalu jalankan ulang: baton_setup' -ForegroundColor Yellow
  exit 1
}

function Pause-Guide([string]$Message = 'Tekan Enter untuk lanjut...') {
  if (-not $script:GuideMode) { return }
  [void](Read-Host $Message)
}

function Read-Answer([string]$Question, [string]$Default = '') {
  if (-not $script:GuideMode) { return $Default }
  if ($Default) { $answer = Read-Host ("  {0} [{1}]" -f $Question, $Default) }
  else { $answer = Read-Host ("  {0}" -f $Question) }
  if ($null -eq $answer) { return $Default }
  $answer = ([string]$answer).Trim()
  if ($answer -eq '') { return $Default }
  return $answer
}

function Ask-YesNo([string]$Question, [bool]$DefaultYes = $true) {
  if (-not $script:GuideMode) { return $DefaultYes }
  $suffix = if ($DefaultYes) { '(Y/n)' } else { '(y/N)' }
  while ($true) {
    $answer = Read-Host ("  {0} {1}" -f $Question, $suffix)
    if ($null -eq $answer -or ([string]$answer).Trim() -eq '') { return $DefaultYes }
    $value = ([string]$answer).Trim().ToLowerInvariant()
    if ($value -eq 'y' -or $value -eq 'ya' -or $value -eq 'yes') { return $true }
    if ($value -eq 'n' -or $value -eq 'no' -or $value -eq 'tidak' -or $value -eq 'g' -or $value -eq 't') { return $false }
    Write-Host '  Jawab y atau n.' -ForegroundColor Yellow
  }
}

function New-BatonToken {
  $rng = [System.Security.Cryptography.RandomNumberGenerator]::Create()
  $bytes = New-Object byte[] 32
  $rng.GetBytes($bytes)
  $rng.Dispose()
  return [Convert]::ToBase64String($bytes).Replace('+', '-').Replace('/', '_').TrimEnd('=')
}

function Read-EnvMap([string]$Path) {
  $map = [ordered]@{}
  if (-not (Test-Path $Path)) { return $map }
  foreach ($line in @(Get-Content $Path -ErrorAction SilentlyContinue)) {
    if ($line -match '^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=(.*)$') {
      $map[$Matches[1]] = ($Matches[2]).Trim().Trim('"').Trim("'")
    }
  }
  return $map
}

function Write-EnvMap([string]$Path, $Settings, $Extra) {
  $lines = New-Object System.Collections.Generic.List[string]
  foreach ($key in $Settings.Keys) {
    $lines.Add(("{0}={1}" -f $key, $Settings[$key]))
  }
  foreach ($key in $Extra.Keys) {
    if (-not $Settings.Contains($key)) {
      $lines.Add(("{0}={1}" -f $key, $Extra[$key]))
    }
  }
  $text = (($lines -join "`r`n") + "`r`n")
  [System.IO.File]::WriteAllText($Path, $text, (New-Object System.Text.UTF8Encoding($false)))
}

function Set-EnvLine([string]$Path, [string]$Name, [string]$Value) {
  $lines = @(Get-Content $Path -ErrorAction SilentlyContinue)
  $found = $false
  $lines = @($lines | ForEach-Object {
      if ($_ -match "^$Name=") { $found = $true; "$Name=$Value" } else { $_ }
    })
  if (-not $found) { $lines = @($lines) + @("$Name=$Value") }
  [System.IO.File]::WriteAllText($Path, (($lines -join "`r`n") + "`r`n"), (New-Object System.Text.UTF8Encoding($false)))
}

Write-Host '==============================================' -ForegroundColor Cyan
Write-Host '  Baton - setup awal (panduan interaktif)' -ForegroundColor Cyan
Write-Host '==============================================' -ForegroundColor Cyan
if ($script:GuideMode) {
  Write-Host 'Kamu akan dipandu langkah demi langkah; setiap pilihan langsung diterapkan.' -ForegroundColor DarkGray
}
else {
  Write-Host 'Mode non-interaktif: memakai parameter/default. Untuk panduan tanya-jawab, jalankan di terminal biasa.' -ForegroundColor DarkGray
}

# ---------------------------------------------------------------------------
# Prasyarat
# ---------------------------------------------------------------------------
Write-Head 'Langkah 0/5 - Cek prasyarat'

$node = (Get-Command node -ErrorAction SilentlyContinue).Source
$nodeVersion = ''
$nodeMajor = 0
if ($node) {
  $nodeVersion = ((& node --version 2>$null) -replace '^v', '').Trim()
  [void][int]::TryParse(($nodeVersion -split '\.')[0], [ref]$nodeMajor)
}
$npm = (Get-Command npm -ErrorAction SilentlyContinue).Source
$git = (Get-Command git -ErrorAction SilentlyContinue).Source
$cloudflared = (Get-Command cloudflared -ErrorAction SilentlyContinue).Source
if (-not $cloudflared) {
  foreach ($candidate in @(
      'C:\Program Files (x86)\cloudflared\cloudflared.exe',
      'C:\Program Files\cloudflared\cloudflared.exe'
    )) {
    if (Test-Path $candidate) { $cloudflared = $candidate; break }
  }
}
$rg = (Get-Command rg -ErrorAction SilentlyContinue).Source
$pdftotext = (Get-Command pdftotext -ErrorAction SilentlyContinue).Source
$chrome = @(
  'C:\Program Files\Google\Chrome\Application\chrome.exe',
  'C:\Program Files (x86)\Google\Chrome\Application\chrome.exe'
) | Where-Object { Test-Path $_ } | Select-Object -First 1
$certPath = Join-Path $HOME '.cloudflared\cert.pem'
$osBuild = 0
try { $osBuild = [Environment]::OSVersion.Version.Build } catch { }

function Write-Row([string]$Tag, [string]$Label, [string]$Note, [string]$Color = '') {
  $line = "[{0}] {1} {2}" -f $Tag, $Label, $Note
  if ($Color) { Write-Host $line -ForegroundColor $Color } else { Write-Host $line }
}

if ($osBuild -ge 10240) { Write-Row 'OK' 'Windows 10/11' ("(build {0})" -f $osBuild) 'Green' }
else { Write-Row '!!' 'Windows 10/11' '(versi Windows ini belum pernah diuji)' 'Yellow' }

$nodeOk = $false
if (-not $node) {
  Write-Row '!!' 'Node.js 20+' 'BELUM ADA (wajib)' 'Red'
} elseif ($nodeMajor -lt 20) {
  Write-Row '!!' 'Node.js 20+' ("v{0} terlalu lama (wajib 20+)" -f $nodeVersion) 'Red'
} else {
  $nodeOk = $true
  Write-Row 'OK' 'Node.js 20+' ("v{0}" -f $nodeVersion) 'Green'
}
if ($npm) { Write-Row 'OK' 'npm' '' 'Green' } else { Write-Row '!!' 'npm' 'BELUM ADA (wajib, biasanya ikut Node.js)' 'Red' }

if ($git) { Write-Row 'OK' 'Git' '(untuk baton_update / baton_rollback)' 'Green' }
else { Write-Row '--' 'Git' '(opsional: winget install Git.Git)' 'DarkGray' }
if ($cloudflared) { Write-Row 'OK' 'cloudflared' '(untuk URL publik)' 'Green' }
else { Write-Row '--' 'cloudflared' '(opsional untuk URL publik: winget install Cloudflare.cloudflared)' 'DarkGray' }
if (Test-Path $certPath) { Write-Row 'OK' 'Login Cloudflare' '(siap untuk tunnel bernama)' 'Green' }
else { Write-Row '--' 'Login Cloudflare' '(opsional, hanya untuk URL tetap: cloudflared tunnel login)' 'DarkGray' }
if ($rg) { Write-Row 'OK' 'ripgrep' '(code_search cepat)' 'Green' }
else { Write-Row '--' 'ripgrep' '(opsional: winget install BurntSushi.ripgrep.MSVC)' 'DarkGray' }
if ($chrome) { Write-Row 'OK' 'Chrome' '(browser_*)' 'Green' }
else { Write-Row '--' 'Chrome' '(opsional, hanya untuk browser_*)' 'DarkGray' }
if ($pdftotext) { Write-Row 'OK' 'Poppler/pdftotext' '(pdf_text)' 'Green' }
else { Write-Row '--' 'Poppler/pdftotext' '(opsional, hanya untuk PDF)' 'DarkGray' }

if (-not $node -or $nodeMajor -lt 20 -or -not $npm) {
  Write-Head 'Node.js 20+ dan npm wajib dipasang dulu'
  Write-Host 'Baton berjalan di Node.js 20 atau lebih baru. Langkah praktis:'
  Write-Host '  1. Pasang Node.js LTS:  winget install OpenJS.NodeJS.LTS'
  Write-Host '     (atau unduh dari https://nodejs.org)'
  Write-Host '  2. Tutup terminal ini, buka terminal BARU.'
  Write-Host '  3. Jalankan lagi: baton_setup'
  exit 1
}

if ($script:GuideMode) {
  Write-Host ''
  Write-Host 'Prasyarat wajib sudah lengkap. Berikutnya kita isi konfigurasi satu per satu.' -ForegroundColor Green
  Pause-Guide 'Tekan Enter untuk mulai konfigurasi...'
}

# ---------------------------------------------------------------------------
# Langkah 1 - .env
# ---------------------------------------------------------------------------
Write-Head 'Langkah 1/5 - Konfigurasi .env'
if ($script:GuideMode) {
  Write-Host 'File .env menyimpan pengaturan Baton di PC ini.' -ForegroundColor DarkGray
  Write-Host 'Token di dalamnya TIDAK akan ditampilkan di layar.' -ForegroundColor DarkGray
}

$envPath = Join-Path $repo '.env'
$hadEnv = Test-Path $envPath
$existingMap = Read-EnvMap $envPath

$fullWrite = (-not $hadEnv) -or $Force -or $script:GuideMode
if ($hadEnv -and -not $Force -and $script:GuideMode) {
  # Existing .env: show the current values (never the token) and offer to keep them.
  $curRoot = if ($existingMap.Contains('MCP_ROOT')) { $existingMap['MCP_ROOT'] } else { '(belum diisi)' }
  $curMode = if ($existingMap.Contains('MCP_MODE')) { $existingMap['MCP_MODE'] } else { '(default)' }
  $curPort = if ($existingMap.Contains('PORT')) { $existingMap['PORT'] } else { '8787' }
  $curTunnel = if ($existingMap.Contains('MCP_TUNNEL_MODE')) { $existingMap['MCP_TUNNEL_MODE'] } else { '(otomatis)' }
  $curHost = if ($existingMap.Contains('PUBLIC_HOST')) { $existingMap['PUBLIC_HOST'] } else { '' }
  $curTokenNote = if ($existingMap.Contains('MCP_TOKEN') -and $existingMap['MCP_TOKEN'].Length -ge 16) { 'sudah ada (tidak ditampilkan)' } else { 'belum ada (akan dibuat)' }
  Write-Host ''
  Write-Host ("  File .env sudah ada: {0}" -f $envPath)
  Write-Host ("  Folder sandbox : {0}" -f $curRoot)
  Write-Host ("  Mode           : {0}" -f $curMode)
  Write-Host ("  Port lokal     : {0}" -f $curPort)
  if ($curHost) { Write-Host ("  Akses publik   : https://{0} (tunnel {1})" -f $curHost, $curTunnel) }
  else { Write-Host ("  Akses publik   : tunnel {0}" -f $curTunnel) }
  Write-Host ("  Token          : {0}" -f $curTokenNote)
  if (Ask-YesNo 'Pakai konfigurasi ini (tanpa ubah apa pun)?' $true) {
    $fullWrite = $false
  } else {
    Write-Host '  Baik, kita isi ulang langkah demi langkah. Token lama tetap dipakai.' -ForegroundColor DarkGray
  }
}

if (-not $fullWrite) {
  # Non-interactive on an existing .env (or the user chose to keep it): patch only what was asked.
  Write-Host ("  Memakai .env yang sudah ada: {0}" -f $envPath) -ForegroundColor Green
  if ($Root) {
    $resolvedRoot = [System.IO.Path]::GetFullPath($Root)
    New-Item -ItemType Directory -Force -Path $resolvedRoot | Out-Null
    Set-EnvLine $envPath 'MCP_ROOT' ($resolvedRoot.Replace('\', '/'))
    Write-Host ("  MCP_ROOT diperbarui: {0}" -f $resolvedRoot)
  }
  if ($Mode) {
    Set-EnvLine $envPath 'MCP_MODE' $Mode
    Write-Host ("  MCP_MODE diperbarui: {0}" -f $Mode)
  }
  if ($Port -gt 0) {
    if ($Port -lt 1024 -or $Port -gt 65535) { Fail 'Port harus 1024-65535.' }
    Set-EnvLine $envPath 'PORT' ([string]$Port)
    Write-Host ("  PORT diperbarui: {0}" -f $Port)
  }
  if ($PublicHost) {
    if ($PublicHost -notmatch '^[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$') { Fail "PublicHost tidak valid: $PublicHost" }
    Set-EnvLine $envPath 'MCP_TUNNEL_MODE' 'named'
    Set-EnvLine $envPath 'PUBLIC_HOST' $PublicHost.ToLowerInvariant()
    if ($TunnelName) { Set-EnvLine $envPath 'TUNNEL_NAME' $TunnelName }
    Write-Host ("  PUBLIC_HOST diperbarui: {0}" -f $PublicHost)
  }
  elseif ($TunnelName) {
    Set-EnvLine $envPath 'TUNNEL_NAME' $TunnelName
    Write-Host ("  TUNNEL_NAME diperbarui: {0}" -f $TunnelName)
  }

  $envText = Get-Content $envPath -Raw -ErrorAction SilentlyContinue
  if ($envText -notmatch '(?m)^MCP_TOKEN=.{16,}') {
    Set-EnvLine $envPath 'MCP_TOKEN' (New-BatonToken)
    Write-Host '  MCP_TOKEN kosong/terlalu pendek: token baru dibuat.' -ForegroundColor Green
  }
  if ($envText -notmatch '(?m)^MCP_ROOT=.+') {
    $defaultRoot = Join-Path $HOME 'Documents\Projects'
    New-Item -ItemType Directory -Force -Path $defaultRoot | Out-Null
    Set-EnvLine $envPath 'MCP_ROOT' ($defaultRoot.Replace('\', '/'))
    Write-Host ("  MCP_ROOT kosong: diisi {0}" -f $defaultRoot) -ForegroundColor Green
  }
}
else {
  # Full build: guided prompts when in a terminal, flag/default values otherwise.
  $settings = [ordered]@{}
  $settings['MCP_TOKEN'] = ''
  $settings['MCP_NAME'] = 'Baton'
  $settings['HOST'] = '127.0.0.1'
  $settings['PORT'] = '8787'
  $settings['MCP_ROOT'] = ''
  $settings['MCP_MODE'] = 'standard'
  $settings['MCP_SHELL_TIMEOUT_MS'] = '60000'
  $settings['MCP_BROWSER_TIMEOUT_MS'] = '30000'
  $settings['MCP_BROWSER_HEADLESS'] = '0'
  $settings['RATE_LIMIT_PER_MINUTE'] = '120'
  $settings['MCP_IMAGE_MAX_WIDTH'] = '1568'
  $settings['MCP_IMAGE_QUALITY'] = '75'
  $settings['MCP_TUNNEL_MODE'] = ''
  $settings['TUNNEL_NAME'] = 'pc-mcp'
  $settings['PUBLIC_HOST'] = ''
  $settings['CLOUDFLARE_EDGE_TOKEN'] = ''
  $settings['CLOUDFLARE_ZONE_ID'] = ''
  foreach ($key in @($settings.Keys)) {
    if ($existingMap.Contains($key) -and $existingMap[$key] -ne '') { $settings[$key] = $existingMap[$key] }
  }
  if (-not $settings['MCP_TUNNEL_MODE']) {
    if (Test-Path (Join-Path $repo '.cloudflared\config.yml')) { $settings['MCP_TUNNEL_MODE'] = 'named' }
    elseif ($cloudflared) { $settings['MCP_TUNNEL_MODE'] = 'quick' }
    else { $settings['MCP_TUNNEL_MODE'] = 'none' }
  }

  if ($script:GuideMode) {
    Write-Host ''
    Write-Host '  Langkah 1.1 - Folder sandbox (MCP_ROOT)' -ForegroundColor White
    Write-Host '  Folder yang boleh dibaca/ditulis AI lewat fs_*. Di luar folder ini ditolak,' -ForegroundColor DarkGray
    Write-Host '  kecuali di mode unrestricted. Folder dibuat otomatis kalau belum ada.' -ForegroundColor DarkGray
    $defaultRoot = if ($settings['MCP_ROOT']) { $settings['MCP_ROOT'] } else { Join-Path $HOME 'Documents\Projects' }
    while ($true) {
      $answer = Read-Answer 'Path folder sandbox' $defaultRoot
      try {
        if (-not $answer) { throw 'path kosong' }
        $resolved = [System.IO.Path]::GetFullPath($answer)
        New-Item -ItemType Directory -Force -Path $resolved | Out-Null
        $finalRoot = $resolved
        Write-Host ("  -> Folder siap: {0}" -f $finalRoot) -ForegroundColor Green
        break
      } catch {
        Write-Host ("  Folder tidak bisa dipakai: {0}" -f $_.Exception.Message) -ForegroundColor Yellow
      }
    }

    Write-Host ''
    Write-Host '  Langkah 1.2 - Mode akses (MCP_MODE)' -ForegroundColor White
    Write-Host '    1) restricted   - hanya baca (paling aman)' -ForegroundColor DarkGray
    Write-Host '    2) standard     - baca + tulis di sandbox + browser (disarankan)' -ForegroundColor DarkGray
    Write-Host '    3) unrestricted - semua termasuk shell + di luar sandbox (hati-hati)' -ForegroundColor DarkGray
    $defaultMode = $settings['MCP_MODE']
    if ($defaultMode -notin @('restricted', 'standard', 'unrestricted')) { $defaultMode = 'standard' }
    $defaultModeNum = switch ($defaultMode) {
      'restricted' { '1' }
      'standard' { '2' }
      default { '3' }
    }
    while ($true) {
      $answer = (Read-Answer 'Pilih mode [1/2/3]' $defaultModeNum).ToLowerInvariant()
      if ($answer -in @('1', 'restricted')) { $finalMode = 'restricted'; break }
      if ($answer -in @('2', 'standard')) { $finalMode = 'standard'; break }
      if ($answer -in @('3', 'unrestricted')) { $finalMode = 'unrestricted'; break }
      Write-Host '  Pilih 1, 2, atau 3.' -ForegroundColor Yellow
    }
    Write-Host ("  -> Mode: {0}" -f $finalMode) -ForegroundColor Green

    Write-Host ''
    Write-Host '  Langkah 1.3 - Port lokal (PORT)' -ForegroundColor White
    Write-Host '  Hanya dipakai di PC ini (127.0.0.1). Biarkan 8787 kalau tidak ada yang bentrok.' -ForegroundColor DarkGray
    $existingPort = 8787
    [void][int]::TryParse($settings['PORT'], [ref]$existingPort)
    if ($existingPort -lt 1024 -or $existingPort -gt 65535) { $existingPort = 8787 }
    while ($true) {
      $answer = Read-Answer 'Port lokal' ([string]$existingPort)
      $parsedPort = 0
      if ([int]::TryParse($answer, [ref]$parsedPort) -and $parsedPort -ge 1024 -and $parsedPort -le 65535) {
        $finalPort = $parsedPort
        break
      }
      Write-Host '  Port harus angka 1024-65535.' -ForegroundColor Yellow
    }
    Write-Host ("  -> Port: {0}" -f $finalPort) -ForegroundColor Green

    Write-Host ''
    Write-Host '  Langkah 1.4 - Akses publik (tunnel Cloudflare)' -ForegroundColor White
    Write-Host '    1) URL tetap dengan domain Cloudflare (disarankan untuk pemakaian harian)' -ForegroundColor DarkGray
    Write-Host '    2) Quick tunnel (URL acak trycloudflare.com, berubah tiap restart; cocok untuk coba-coba)' -ForegroundColor DarkGray
    Write-Host '    3) Hanya lokal (tanpa URL publik; AI di web tidak bisa terhubung)' -ForegroundColor DarkGray
    $curTunnel = ([string]$settings['MCP_TUNNEL_MODE']).ToLowerInvariant()
    $defaultTunnel = switch ($curTunnel) {
      'named' { '1' }
      'quick' { '2' }
      'none' { '3' }
      default {
        if ($settings['PUBLIC_HOST']) { '1' }
        elseif ($cloudflared) { '2' }
        else { '3' }
      }
    }
    while ($true) {
      $answer = Read-Answer 'Pilih akses publik [1/2/3]' $defaultTunnel
      if ($answer -in @('1', 'named', '2', 'quick', '3', 'none', 'local')) { break }
      Write-Host '  Pilih 1, 2, atau 3.' -ForegroundColor Yellow
    }
    if ($answer -in @('1', 'named')) {
      $finalTunnelMode = 'named'
      $defaultHost = $settings['PUBLIC_HOST']
      while ($true) {
        $hostAnswer = (Read-Answer 'Hostname publik (contoh: mcp.domainmu.com)' $defaultHost).Trim().ToLowerInvariant()
        if ($hostAnswer -match '^[a-z0-9]([a-z0-9.-]*[a-z0-9])?\.[a-z]{2,}$') { $finalHost = $hostAnswer; break }
        Write-Host '  Hostname tidak valid. Contoh: mcp.domainmu.com' -ForegroundColor Yellow
      }
      $defaultTunnelName = if ($settings['TUNNEL_NAME']) { $settings['TUNNEL_NAME'] } else { 'pc-mcp' }
      $finalTunnelName = Read-Answer 'Nama tunnel Cloudflare (TUNNEL_NAME)' $defaultTunnelName
      Write-Host ("  -> URL tetap: https://{0}" -f $finalHost) -ForegroundColor Green
      if (-not (Test-Path $certPath)) {
        Write-Host '  Catatan: login Cloudflare belum ada; langkah 4 akan memandu cloudflared tunnel login.' -ForegroundColor Yellow
      }
    }
    elseif ($answer -in @('2', 'quick')) {
      $finalTunnelMode = 'quick'
      $finalHost = ''
      $finalTunnelName = if ($settings['TUNNEL_NAME']) { $settings['TUNNEL_NAME'] } else { 'pc-mcp' }
      if (-not $cloudflared) {
        Write-Host '  cloudflared belum terpasang: quick tunnel belum bisa jalan sampai kamu memasangnya.' -ForegroundColor Yellow
        Write-Host '  Pasang: winget install Cloudflare.cloudflared' -ForegroundColor DarkGray
      }
      Write-Host '  -> Quick tunnel dipilih; URL publik muncul saat baton_connect.' -ForegroundColor Green
    }
    else {
      $finalTunnelMode = 'none'
      $finalHost = ''
      $finalTunnelName = if ($settings['TUNNEL_NAME']) { $settings['TUNNEL_NAME'] } else { 'pc-mcp' }
      Write-Host '  -> Mode lokal saja.' -ForegroundColor Green
    }
  }
  else {
    if ($Root) {
      $finalRoot = [System.IO.Path]::GetFullPath($Root)
    }
    elseif ($settings['MCP_ROOT']) {
      $finalRoot = $settings['MCP_ROOT']
    }
    else {
      $finalRoot = Join-Path $HOME 'Documents\Projects'
    }
    New-Item -ItemType Directory -Force -Path $finalRoot | Out-Null

    if ($Mode) { $finalMode = $Mode }
    elseif ($settings['MCP_MODE'] -in @('restricted', 'standard', 'unrestricted')) { $finalMode = $settings['MCP_MODE'] }
    else { $finalMode = 'standard' }

    if ($Port -gt 0) {
      if ($Port -lt 1024 -or $Port -gt 65535) { Fail 'Port harus 1024-65535.' }
      $finalPort = $Port
    }
    else {
      $parsedExistingPort = 0
      if ([int]::TryParse($settings['PORT'], [ref]$parsedExistingPort) -and $parsedExistingPort -ge 1024 -and $parsedExistingPort -le 65535) {
        $finalPort = $parsedExistingPort
      }
      else { $finalPort = 8787 }
    }

    $finalTunnelMode = ([string]$settings['MCP_TUNNEL_MODE']).ToLowerInvariant()
    if ($finalTunnelMode -notin @('named', 'quick', 'none')) { $finalTunnelMode = 'none' }
    $finalHost = if ($settings['PUBLIC_HOST']) { ([string]$settings['PUBLIC_HOST']).ToLowerInvariant() } else { '' }
    $finalTunnelName = if ($TunnelName) { $TunnelName } elseif ($settings['TUNNEL_NAME']) { $settings['TUNNEL_NAME'] } else { 'pc-mcp' }
    if ($PublicHost) {
      if ($PublicHost -notmatch '^[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$') { Fail "PublicHost tidak valid: $PublicHost" }
      $finalTunnelMode = 'named'
      $finalHost = $PublicHost.ToLowerInvariant()
    }
    if ($finalTunnelMode -ne 'named') { $finalHost = '' }
  }

  $token = $settings['MCP_TOKEN']
  if (-not $token -or $token.Length -lt 16 -or $NewToken) {
    $token = New-BatonToken
    Write-Host '  Token baru dibuat dan disimpan di .env (tidak ditampilkan di layar).' -ForegroundColor Green
  }
  else {
    Write-Host '  Token yang sudah ada di .env dipertahankan (tidak ditampilkan di layar).' -ForegroundColor DarkGray
  }

  $settings['MCP_TOKEN'] = $token
  $settings['PORT'] = [string]$finalPort
  $settings['MCP_ROOT'] = ([string]$finalRoot).Replace('\', '/')
  $settings['MCP_MODE'] = $finalMode
  $settings['MCP_TUNNEL_MODE'] = $finalTunnelMode
  $settings['PUBLIC_HOST'] = $finalHost
  $settings['TUNNEL_NAME'] = $finalTunnelName

  New-Item -ItemType Directory -Force -Path (Join-Path $repo 'logs') | Out-Null
  Write-EnvMap $envPath $settings $existingMap
  Write-Host ("  .env disimpan: {0}" -f $envPath) -ForegroundColor Green
}

# ---------------------------------------------------------------------------
# Langkah 2 - npm
# ---------------------------------------------------------------------------
Write-Head 'Langkah 2/5 - Dependensi Node.js'
$sdkPath = Join-Path $repo 'node_modules\@modelcontextprotocol\sdk'
if ($SkipNpm) {
  Write-Host '  Dilewati (-SkipNpm).'
}
elseif (Test-Path $sdkPath) {
  Write-Host '  node_modules sudah ada - tidak perlu install ulang.' -ForegroundColor Green
}
else {
  Write-Host '  Menjalankan npm ci/install (sekali saja, bisa beberapa menit)...'
  Push-Location $repo
  if (Test-Path (Join-Path $repo 'package-lock.json')) { & npm ci --no-audit --no-fund } else { & npm install --no-audit --no-fund }
  $npmCode = $LASTEXITCODE
  Pop-Location
  if ($npmCode -ne 0) { Fail 'npm install gagal. Cek pesan di atas, lalu jalankan ulang baton_setup.' }
  Write-Host '  Dependensi terpasang.' -ForegroundColor Green
}

# ---------------------------------------------------------------------------
# Langkah 3 - PATH
# ---------------------------------------------------------------------------
Write-Head 'Langkah 3/5 - Perintah terminal (baton_*)'
if ($SkipPath) {
  Write-Host '  Dilewati (-SkipPath).'
}
else {
  & powershell.exe -NoProfile -ExecutionPolicy Bypass -File (Join-Path $repo 'scripts\install-terminal-commands.ps1')
  # Also add it to this terminal session so the practice step below works right away.
  $terminalDir = Join-Path $repo 'terminal'
  if (($env:Path -split ';') -notcontains $terminalDir) { $env:Path = $env:Path + ';' + $terminalDir }
}

# ---------------------------------------------------------------------------
# Langkah 4 - named tunnel
# ---------------------------------------------------------------------------
Write-Head 'Langkah 4/5 - Tunnel bernama (URL tetap)'
$effectiveMap = Read-EnvMap $envPath
$effTunnel = ([string]$effectiveMap['MCP_TUNNEL_MODE']).ToLowerInvariant()
$effHost = [string]$effectiveMap['PUBLIC_HOST']
$effTunnelName = if ($effectiveMap['TUNNEL_NAME']) { $effectiveMap['TUNNEL_NAME'] } else { 'pc-mcp' }
$configPath = Join-Path $repo '.cloudflared\config.yml'
$tunnelSetupScript = Join-Path $repo 'scripts\setup-tunnel.ps1'

if ($effTunnel -ne 'named' -or -not $effHost) {
  if ($effTunnel -eq 'quick') {
    Write-Host '  Tidak diperlukan: quick tunnel dipakai saat baton dinyalakan.' -ForegroundColor DarkGray
  }
  else {
    Write-Host '  Tidak diperlukan: mode lokal saja (hanya http://127.0.0.1).' -ForegroundColor DarkGray
  }
}
elseif (-not $cloudflared) {
  Write-Host '  cloudflared belum terpasang. Pasang dulu: winget install Cloudflare.cloudflared' -ForegroundColor Yellow
  Write-Host ("  Lalu jalankan: powershell -ExecutionPolicy Bypass -File scripts\setup-tunnel.ps1 -Hostname {0} -TunnelName {1}" -f $effHost, $effTunnelName) -ForegroundColor Yellow
}
elseif (-not (Test-Path $tunnelSetupScript)) {
  Write-Host ("  Script setup-tunnel.ps1 tidak ditemukan di {0}; lewati langkah tunnel." -f $tunnelSetupScript) -ForegroundColor Yellow
}
else {
  $needRoute = $true
  if (Test-Path $configPath) {
    $cfgText = Get-Content $configPath -Raw -ErrorAction SilentlyContinue
    if ($cfgText -and $cfgText -match [regex]::Escape($effHost)) {
      Write-Host ("  Config tunnel sudah ada dan mengarah ke {0}: {1}" -f $effHost, $configPath) -ForegroundColor Green
      if ($script:GuideMode) {
        if (Ask-YesNo 'Arahkan ulang DNS / buat ulang tunnel sekarang?' $false) { $needRoute = $true }
        else { $needRoute = $false }
      }
      elseif (-not $Tunnel) {
        $needRoute = $false
      }
    }
    elseif (-not $Tunnel -and -not $script:GuideMode) {
      Write-Host ("  Config tunnel ada tetapi belum menyebut {0}. Jalankan setup-tunnel.ps1 -Hostname {1} bila perlu." -f $effHost, $effHost) -ForegroundColor Yellow
      $needRoute = $false
    }
  }

  if ($needRoute) {
    $loggedIn = Test-Path $certPath
    if (-not $loggedIn -and $script:GuideMode) {
      Write-Host '  Login Cloudflare diperlukan sekali (membuka browser, pilih zona domainmu).' -ForegroundColor DarkGray
      if (Ask-YesNo 'Buka browser login Cloudflare sekarang?' $true) {
        Write-Host '  Menjalankan: cloudflared tunnel login'
        & $cloudflared tunnel login
        $loggedIn = Test-Path $certPath
      }
    }

    if (-not $loggedIn) {
      Write-Host '  Login Cloudflare belum ada (file ~\.cloudflared\cert.pem tidak ditemukan).' -ForegroundColor Yellow
      Write-Host '  1. cloudflared tunnel login' -ForegroundColor Yellow
      Write-Host ("  2. powershell -ExecutionPolicy Bypass -File scripts\setup-tunnel.ps1 -Hostname {0} -TunnelName {1}" -f $effHost, $effTunnelName) -ForegroundColor Yellow
    }
    else {
      $doSetup = $false
      if ($script:GuideMode) {
        $doSetup = Ask-YesNo ("Buat tunnel '{0}' dan arahkan {1} sekarang?" -f $effTunnelName, $effHost) $true
      }
      elseif ($Tunnel) {
        $doSetup = $true
      }
      if ($doSetup) {
        Write-Host ("  Membuat tunnel + DNS untuk {0}..." -f $effHost)
        & powershell.exe -NoProfile -ExecutionPolicy Bypass -File $tunnelSetupScript -Hostname $effHost -TunnelName $effTunnelName
        if (Test-Path $configPath) {
          Write-Host '  Tunnel bernama siap.' -ForegroundColor Green
        }
        else {
          Write-Host '  Setup tunnel belum selesai. Ikuti pesan di atas, lalu jalankan setup-tunnel.ps1 lagi.' -ForegroundColor Yellow
        }
      }
      else {
        Write-Host '  Tunnel bernama belum dibuat. Jalankan:' -ForegroundColor Yellow
        Write-Host ("  powershell -ExecutionPolicy Bypass -File scripts\setup-tunnel.ps1 -Hostname {0} -TunnelName {1}" -f $effHost, $effTunnelName) -ForegroundColor Yellow
      }
    }
  }
}

# ---------------------------------------------------------------------------
# Langkah 5 - practice: start + health
# ---------------------------------------------------------------------------
Write-Head 'Langkah 5/5 - Coba jalankan & cek sehat'
$doStart = $false
if ($NoStart) {
  Write-Host '  Dilewati (-NoStart).'
}
elseif ($Start) {
  $doStart = $true
}
elseif ($script:GuideMode) {
  $doStart = Ask-YesNo 'Nyalakan Baton sekarang di latar belakang (tanpa jendela) dan cek kesehatannya?' $true
}
else {
  Write-Host '  Belum dinyalakan otomatis. Nyalakan nanti dengan: baton' -ForegroundColor DarkGray
}

if ($doStart) {
  & powershell.exe -NoProfile -ExecutionPolicy Bypass -File (Join-Path $repo 'scripts\baton-start.ps1')
  if ($LASTEXITCODE -eq 0) {
    & powershell.exe -NoProfile -ExecutionPolicy Bypass -File (Join-Path $repo 'scripts\baton-health.ps1')
    if ($script:GuideMode) {
      Write-Host ''
      Write-Host '  Praktik: baton_connect menampilkan URL connector (berisi token) untuk ditempel ke AI.' -ForegroundColor DarkGray
      if (Ask-YesNo 'Tampilkan URL connector sekarang di terminal ini?' $false) {
        & powershell.exe -NoProfile -ExecutionPolicy Bypass -File (Join-Path $repo 'scripts\baton-connect.ps1')
      }
    }
  }
}

# ---------------------------------------------------------------------------
# Ringkasan
# ---------------------------------------------------------------------------
$effectiveMap = Read-EnvMap $envPath
$version = 'unknown'
try {
  $pkg = Get-Content (Join-Path $repo 'package.json') -Raw | ConvertFrom-Json
  if ($pkg.version) { $version = [string]$pkg.version }
} catch { }

Write-Host ''
Write-Host '==============================================' -ForegroundColor Green
Write-Host '  Setup selesai' -ForegroundColor Green
Write-Host '==============================================' -ForegroundColor Green
Write-Host ("  Config  : {0}" -f $envPath)
Write-Host ("  Versi   : v{0}" -f $version)
Write-Host ("  Sandbox : {0}" -f $effectiveMap['MCP_ROOT'])
Write-Host ("  Mode    : {0}" -f $effectiveMap['MCP_MODE'])
Write-Host ("  Port    : {0}" -f $effectiveMap['PORT'])
if ($effectiveMap['MCP_TUNNEL_MODE'] -eq 'named' -and $effectiveMap['PUBLIC_HOST']) {
  Write-Host ("  Publik  : https://{0}" -f $effectiveMap['PUBLIC_HOST'])
}
elseif ($effectiveMap['MCP_TUNNEL_MODE'] -eq 'quick') {
  Write-Host '  Publik  : quick tunnel (URL acak, tampil di baton_connect)'
}
else {
  Write-Host '  Publik  : lokal saja (tanpa tunnel)'
}
Write-Host ''
Write-Host 'Langkah berikutnya:' -ForegroundColor Cyan
Write-Host '  1. Tutup terminal ini, buka terminal BARU (agar perintah baton_* dikenali).'
Write-Host '  2. baton            -> nyalakan Baton (tanpa jendela terminal)'
Write-Host '  3. baton_connect    -> tampilkan URL untuk ditempel ke Gemini / Claude / ChatGPT'
Write-Host '  4. baton_health     -> cek semuanya sehat'
Write-Host '  5. baton version    -> lihat versi terpasang'
Write-Host ''
Write-Host 'Perintah lain:' -ForegroundColor DarkGray
Write-Host '  baton_help          -> panduan singkat & daftar semua perintah'
Write-Host '  baton_autostart     -> nyala otomatis tiap login Windows'
Write-Host '  baton_end           -> matikan total dan jangan nyala sendiri'
Write-Host ''
Write-Host 'Token di .env adalah kunci akses ke PC ini. Jangan dibagikan ke siapa pun.' -ForegroundColor Yellow
exit 0
