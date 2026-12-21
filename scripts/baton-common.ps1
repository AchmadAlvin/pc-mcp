# Shared helpers for the baton_* terminal commands.
# ASCII only: Windows PowerShell 5.1 treats some UTF-8 punctuation as smart quotes.
# Dot-source it from a script in the scripts\ folder:
#   . (Join-Path $PSScriptRoot 'baton-common.ps1')

$script:BatonRoot = Split-Path -Parent $PSScriptRoot
$script:BatonAutostartMarker = Join-Path $script:BatonRoot '.baton-autostart'
$script:BatonRasahTakonMarker = Join-Path $script:BatonRoot '.baton-rasah-takon'
$script:BatonTaskNames = @('PC MCP Server', 'PC MCP Tunnel', 'PC MCP Watchdog')

try {
  [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
} catch { }

function Get-BatonEnvValue {
  param([string]$Name, [string]$Fallback = '')
  $line = Get-Content (Join-Path $script:BatonRoot '.env') -ErrorAction SilentlyContinue |
    Where-Object { $_ -match "^$Name=" } |
    Select-Object -First 1
  if (-not $line) { return $Fallback }
  return (($line -replace "^$Name=", '')).Trim().Trim('"').Trim("'")
}

function Get-BatonPort {
  return [int](Get-BatonEnvValue 'PORT' '8787')
}

function Get-BatonVersion {
  $pkg = Join-Path $script:BatonRoot 'package.json'
  if (Test-Path $pkg) {
    try {
      $parsed = Get-Content $pkg -Raw | ConvertFrom-Json
      if ($parsed.version) { return [string]$parsed.version }
    } catch { }
  }
  return 'unknown'
}

function Test-BatonConfigured {
  $envPath = Join-Path $script:BatonRoot '.env'
  if (-not (Test-Path $envPath)) { return $false }
  $token = Get-BatonEnvValue 'MCP_TOKEN' ''
  if (-not $token -or $token.Length -lt 16) { return $false }
  return $true
}

# Every command that needs .env calls this. Instead of a bare error, an unconfigured install
# points to the guided, hands-on setup. Exits with code 1 so scripts/CI see the failure.
function Assert-BatonConfigured {
  if (Test-BatonConfigured) { return $true }
  $envPath = Join-Path $script:BatonRoot '.env'
  Write-Host ''
  Write-Host 'Baton belum dikonfigurasi di PC ini.' -ForegroundColor Yellow
  if (-not (Test-Path $envPath)) {
    Write-Host '  Penyebab : file .env belum ada.' -ForegroundColor Yellow
  } else {
    Write-Host '  Penyebab : MCP_TOKEN di .env kosong atau terlalu pendek.' -ForegroundColor Yellow
  }
  Write-Host ''
  Write-Host 'Jalankan panduan setup langkah demi langkah (sekaligus praktik konfigurasi):' -ForegroundColor Cyan
  Write-Host '  baton_setup' -ForegroundColor Green
  Write-Host '  (atau dari folder repo: powershell -ExecutionPolicy Bypass -File scripts\baton-setup.ps1)' -ForegroundColor DarkGray
  Write-Host ''
  Write-Host 'Isi panduannya: cek prasyarat -> pilih folder sandbox -> pilih mode -> port ->' -ForegroundColor DarkGray
  Write-Host 'akses publik -> token -> pasang npm & perintah -> coba nyalakan & cek sehat.' -ForegroundColor DarkGray
  Write-Host 'Prasyarat dan daftar semua perintah: baton_help' -ForegroundColor DarkGray
  Write-Host ''
  exit 1
}

function Test-BatonLocalHealth {
  param([int]$TimeoutSec = 3)
  $port = Get-BatonPort
  try {
    return (Invoke-RestMethod "http://127.0.0.1:$port/healthz" -TimeoutSec $TimeoutSec -ErrorAction Stop)
  } catch {
    return $null
  }
}

function Test-BatonPublicHealth {
  param([int]$TimeoutSec = 30)
  $publicHost = Get-BatonEnvValue 'PUBLIC_HOST' ''
  if (-not $publicHost) { return $null }
  # The Cloudflare edge can take 10-15 s on the first request after idle, so one short
  # attempt is not evidence of a broken tunnel. Try twice before reporting a failure.
  foreach ($attempt in 1, 2) {
    try {
      return (Invoke-RestMethod "https://$publicHost/healthz" -TimeoutSec $TimeoutSec -ErrorAction Stop)
    } catch {
      # Cloudflare sometimes answers 5xx while a new edge connection settles.
      if ($attempt -eq 2) { return $null }
      Start-Sleep -Seconds 2
    }
  }
  return $null
}

function Test-BatonCommandLineHasPath {
  param([string]$CommandLine, [string]$Relative)
  if (-not $CommandLine) { return $false }
  $expected = ([IO.Path]::GetFullPath((Join-Path $script:BatonRoot $Relative))) -replace '/', '\'
  $normalized = $CommandLine -replace '/', '\'
  return ($normalized.IndexOf($expected, [StringComparison]::OrdinalIgnoreCase) -ge 0)
}

function Get-BatonServerProcess {
  $nodes = @(Get-CimInstance Win32_Process -Filter "Name = 'node.exe'" -ErrorAction SilentlyContinue)
  if ($nodes.Count -eq 0) { return @() }
  # Own server: the command line carries this repo's absolute src\server.js path. Never match
  # another project's plain "node src/server.js" by name alone.
  $owned = @($nodes | Where-Object { Test-BatonCommandLineHasPath $_.CommandLine 'src\server.js' })
  $ownedIds = @($owned | ForEach-Object { [int]$_.ProcessId })
  # Older launchers used the bare relative argument. Trust that shape only when the process is
  # the one listening on Baton's own port (so it is demonstrably ours).
  $legacy = @($nodes | Where-Object {
      ($ownedIds -notcontains [int]$_.ProcessId) -and
      ($_.CommandLine -match '(?i)(^|\s|")src[\\/]server\.js("|\s|$)')
    })
  if ($legacy.Count -gt 0) {
    $pids = @(Get-BatonPortListenerPids)
    $owned += @($legacy | Where-Object { $pids -contains [int]$_.ProcessId })
  }
  return $owned
}

function Get-BatonPortListenerPids {
  $port = Get-BatonPort
  try {
    return @(Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction Stop |
        Select-Object -ExpandProperty OwningProcess -Unique | ForEach-Object { [int]$_ })
  } catch {
    return @()
  }
}

function Get-BatonWatchdogProcess {
  $full = ([IO.Path]::GetFullPath((Join-Path $script:BatonRoot 'scripts\watchdog.ps1')))
  # Require `-File "<this repo>\scripts\watchdog.ps1"`, so a shell command or editor that only
  # mentions watchdog.ps1 is never counted or killed.
  $pattern = '(?i)-File\s+["'']?' + [regex]::Escape($full) + '["'']?(\s|$)'
  return @(Get-CimInstance Win32_Process -Filter "Name = 'powershell.exe'" -ErrorAction SilentlyContinue |
      Where-Object { $_.CommandLine -and $_.CommandLine -match $pattern })
}

function Get-BatonTunnelProcess {
  $port = Get-BatonPort
  $tunnelName = Get-BatonEnvValue 'TUNNEL_NAME' 'pc-mcp'
  return @(Get-CimInstance Win32_Process -Filter "Name = 'cloudflared.exe'" -ErrorAction SilentlyContinue |
    Where-Object {
      $_.CommandLine -like "*$script:BatonRoot*" -or
      $_.CommandLine -like "*$tunnelName*" -or
      $_.CommandLine -like "*--url http://127.0.0.1:$port*"
    })
}

# Two supervisors (the watchdog and `baton`) can notice "no tunnel" at the same instant and each
# spawn a cloudflared. Two tunnels for one hostname make the edge flaky, so keep the oldest
# matching process and stop the extras.
function Stop-BatonDuplicateTunnels {
  $tunnels = @(Get-BatonTunnelProcess | Sort-Object CreationDate, ProcessId)
  if ($tunnels.Count -le 1) { return 0 }
  $stopped = 0
  foreach ($proc in @($tunnels | Select-Object -Skip 1)) {
    Stop-Process -Id $proc.ProcessId -Force -ErrorAction SilentlyContinue
    $stopped++
  }
  return $stopped
}

function Get-BatonTunnelMode {
  $mode = (Get-BatonEnvValue 'MCP_TUNNEL_MODE' '').ToLowerInvariant()
  if ($mode) { return $mode }
  if (Test-Path (Join-Path $script:BatonRoot '.cloudflared\config.yml')) { return 'named' }
  return 'quick'
}

function Resolve-BatonCloudflared {
  $found = (Get-Command cloudflared -ErrorAction SilentlyContinue).Source
  if ($found) { return $found }
  foreach ($candidate in @(
      'C:\Program Files (x86)\cloudflared\cloudflared.exe',
      'C:\Program Files\cloudflared\cloudflared.exe'
    )) {
    if (Test-Path $candidate) { return $candidate }
  }
  return $null
}

function Get-BatonQuickTunnelUrl {
  $log = Join-Path $script:BatonRoot 'logs\quick-tunnel.err.log'
  if (-not (Test-Path $log)) { return $null }
  $match = Select-String -Path $log -Pattern 'https://[a-z0-9-]+\.trycloudflare\.com' -ErrorAction SilentlyContinue |
    Select-Object -Last 1
  if (-not $match) { return $null }
  return ([regex]::Match($match.Line, 'https://[a-z0-9-]+\.trycloudflare\.com').Value)
}

function Get-BatonTask {
  param([string]$Name)
  return (Get-ScheduledTask -TaskName $Name -ErrorAction SilentlyContinue)
}

function Test-BatonAutostartEnabled {
  if (-not (Test-Path $script:BatonAutostartMarker)) { return $false }
  # The marker is the user's intent. A task may be temporarily disabled by an update or a
  # hard stop; it still counts, so `baton` re-enables it instead of silently losing autostart.
  $existing = 0
  foreach ($name in $script:BatonTaskNames) {
    if (Get-BatonTask $name) { $existing++ }
  }
  if ($existing -eq 0) { Set-BatonAutostartMarker $false; return $false }
  return $true
}

function Set-BatonAutostartMarker {
  param([bool]$Enabled)
  if ($Enabled) {
    Set-Content -Path $script:BatonAutostartMarker -Value (Get-Date).ToString('s') -Encoding ASCII
  } else {
    Remove-Item $script:BatonAutostartMarker -Force -ErrorAction SilentlyContinue
  }
}

# `baton rasah takon` creates this marker: the MCP instructions stop asking the owner whether
# to use Baton. `baton takon` removes it and restores the default (ask once).
function Test-BatonAskEnabled {
  return -not (Test-Path $script:BatonRasahTakonMarker)
}

function Set-BatonAskEnabled {
  param([bool]$Enabled)
  if ($Enabled) {
    Remove-Item $script:BatonRasahTakonMarker -Force -ErrorAction SilentlyContinue
  } else {
    Set-Content -Path $script:BatonRasahTakonMarker -Value (Get-Date).ToString('s') -Encoding ASCII
  }
}

function Get-BatonAskStateText {
  if (Test-BatonAskEnabled) { return 'takon (AI bertanya dulu)' }
  return 'rasah takon (AI tidak bertanya lagi)'
}

function Disable-BatonAutostart {
  foreach ($name in $script:BatonTaskNames) {
    $task = Get-BatonTask $name
    if ($task) { Disable-ScheduledTask -TaskName $name -ErrorAction SilentlyContinue | Out-Null }
  }
  Set-BatonAutostartMarker $false
}

function Start-BatonAutostartTasks {
  # The hidden processes started by `baton` are equivalent to the task instances. Starting a
  # task while its process already runs would spawn a second cloudflared, so skip those.
  $already = @{
    'PC MCP Server' = { @(Get-BatonServerProcess).Count -gt 0 }
    'PC MCP Tunnel' = { @(Get-BatonTunnelProcess).Count -gt 0 }
    'PC MCP Watchdog' = { @(Get-BatonWatchdogProcess).Count -gt 0 }
  }
  $any = $false
  foreach ($name in $script:BatonTaskNames) {
    $task = Get-BatonTask $name
    if (-not $task) { continue }
    Enable-ScheduledTask -TaskName $name -ErrorAction SilentlyContinue | Out-Null
    $check = $already[$name]
    if ($check -and (& $check)) { $any = $true; continue }
    if ([string]$task.State -ne 'Running') {
      Start-ScheduledTask -TaskName $name -ErrorAction SilentlyContinue
    }
    $any = $true
  }
  return $any
}

function Stop-BatonScheduledTasks {
  foreach ($name in $script:BatonTaskNames) {
    $task = Get-BatonTask $name
    if ($task -and [string]$task.State -eq 'Running') {
      Stop-ScheduledTask -TaskName $name -ErrorAction SilentlyContinue
    }
  }
}

function Start-BatonServerHidden {
  # `baton`, the scheduled server task and the watchdog can all decide to start the server
  # at the same moment. Serialize the check + spawn so only one node process is created.
  $mutex = $null
  $locked = $false
  try {
    $mutex = New-Object System.Threading.Mutex($false, 'Local\BatonServerStart')
    try {
      $locked = $mutex.WaitOne([TimeSpan]::FromSeconds(20))
    } catch [System.Threading.AbandonedMutexException] {
      $locked = $true
    }
    if (-not $locked) { throw 'Timed out waiting for another Baton server start.' }
    if (@(Get-BatonServerProcess).Count -gt 0) { return $false }
    $node = (Get-Command node -ErrorAction SilentlyContinue).Source
    if (-not $node) { throw 'node.exe tidak ditemukan di PATH. Pasang Node.js 20+ dulu.' }
    $logDir = Join-Path $script:BatonRoot 'logs'
    New-Item -ItemType Directory -Force -Path $logDir | Out-Null
    $entry = Join-Path $script:BatonRoot 'src\server.js'
    Start-Process -FilePath $node `
      -ArgumentList "`"$entry`"" `
      -WorkingDirectory $script:BatonRoot `
      -RedirectStandardOutput (Join-Path $logDir 'server.out.log') `
      -RedirectStandardError (Join-Path $logDir 'server.err.log') `
      -WindowStyle Hidden | Out-Null
    return $true
  } finally {
    if ($locked) { try { $mutex.ReleaseMutex() } catch { } }
    if ($mutex) { $mutex.Dispose() }
  }
}

function Start-BatonTunnelHidden {
  if (@(Get-BatonTunnelProcess).Count -gt 0) {
    Stop-BatonDuplicateTunnels | Out-Null
    return 'already'
  }
  $mode = Get-BatonTunnelMode
  $cloudflared = Resolve-BatonCloudflared
  if (-not $cloudflared) { return 'no-cloudflared' }
  $port = Get-BatonPort
  $logDir = Join-Path $script:BatonRoot 'logs'
  New-Item -ItemType Directory -Force -Path $logDir | Out-Null

  if ($mode -eq 'named') {
    $configPath = Join-Path $script:BatonRoot '.cloudflared\config.yml'
    if (-not (Test-Path $configPath)) { return 'missing-config' }
    Start-Process -FilePath 'powershell.exe' `
      -ArgumentList "-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$script:BatonRoot\scripts\run-tunnel.ps1`"" `
      -WorkingDirectory $script:BatonRoot -WindowStyle Hidden | Out-Null
    # Give the wrapper time to spawn cloudflared, then collapse a simultaneous watchdog start.
    for ($i = 0; $i -lt 12; $i++) {
      Start-Sleep -Milliseconds 400
      if (@(Get-BatonTunnelProcess).Count -gt 0) { break }
    }
    Stop-BatonDuplicateTunnels | Out-Null
    return 'started'
  }

  Start-Process -FilePath $cloudflared `
    -ArgumentList @('tunnel', '--url', "http://127.0.0.1:$port", '--no-autoupdate') `
    -WorkingDirectory $script:BatonRoot `
    -RedirectStandardOutput (Join-Path $logDir 'quick-tunnel.out.log') `
    -RedirectStandardError (Join-Path $logDir 'quick-tunnel.err.log') `
    -WindowStyle Hidden | Out-Null
  for ($i = 0; $i -lt 12; $i++) {
    Start-Sleep -Milliseconds 400
    if (@(Get-BatonTunnelProcess).Count -gt 0) { break }
  }
  Stop-BatonDuplicateTunnels | Out-Null
  return 'started-quick'
}

function Start-BatonWatchdogHidden {
  if (@(Get-BatonWatchdogProcess).Count -gt 0) { return $false }
  Start-Process -FilePath 'powershell.exe' `
    -ArgumentList "-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$script:BatonRoot\scripts\watchdog.ps1`"" `
    -WorkingDirectory $script:BatonRoot -WindowStyle Hidden | Out-Null
  return $true
}

function Get-BatonBrowserProfile {
  $custom = Get-BatonEnvValue 'MCP_BROWSER_PROFILE' ''
  if ($custom) { return [IO.Path]::GetFullPath($custom) }
  if ($env:LOCALAPPDATA) {
    return [IO.Path]::GetFullPath((Join-Path $env:LOCALAPPDATA 'pc-mcp\browser-profile'))
  }
  return [IO.Path]::GetFullPath((Join-Path $HOME '.pc-mcp\browser-profile'))
}

# A forced kill of the node process does not run the server's shutdown hook, so Playwright's
# Chrome can survive with the automation profile still open. Kill only browsers that use this
# profile; the user's normal Chrome windows are left alone.
function Stop-BatonBrowserProcesses {
  $profile = ((Get-BatonBrowserProfile) -replace '/', '\').TrimEnd('\')
  if (-not $profile) { return 0 }
  $stopped = 0
  $names = @('chrome.exe', 'msedge.exe', 'brave.exe', 'chromium.exe')
  Get-CimInstance Win32_Process -ErrorAction SilentlyContinue |
    Where-Object {
      $names -contains ([string]$_.Name).ToLowerInvariant() -and
      $_.CommandLine -and
      (($_.CommandLine -replace '/', '\').IndexOf($profile, [StringComparison]::OrdinalIgnoreCase) -ge 0)
    } |
    ForEach-Object {
      Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue
      $stopped++
    }
  return $stopped
}

function Stop-BatonProcesses {
  $stopped = 0
  foreach ($proc in @(Get-BatonWatchdogProcess)) {
    Stop-Process -Id $proc.ProcessId -Force -ErrorAction SilentlyContinue
    $stopped++
  }
  foreach ($proc in @(Get-BatonServerProcess)) {
    Stop-Process -Id $proc.ProcessId -Force -ErrorAction SilentlyContinue
    $stopped++
  }
  foreach ($proc in @(Get-BatonTunnelProcess)) {
    Stop-Process -Id $proc.ProcessId -Force -ErrorAction SilentlyContinue
    $stopped++
  }
  $stopped += (Stop-BatonBrowserProcesses)
  return $stopped
}

function Wait-BatonLocalHealth {
  param([int]$Seconds = 45)
  $deadline = (Get-Date).AddSeconds($Seconds)
  while ((Get-Date) -lt $deadline) {
    $health = Test-BatonLocalHealth 3
    if ($health -and $health.ok) { return $health }
    Start-Sleep -Milliseconds 800
  }
  return $null
}

function Wait-BatonPublicHealth {
  param([int]$Seconds = 60)
  $deadline = (Get-Date).AddSeconds($Seconds)
  while ((Get-Date) -lt $deadline) {
    $health = Test-BatonPublicHealth 12
    if ($health -and $health.ok) { return $health }
    Start-Sleep -Seconds 2
  }
  return $null
}
