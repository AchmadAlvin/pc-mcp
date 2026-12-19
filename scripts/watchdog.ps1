# Watchdog: keep the local MCP server and the named Cloudflare tunnel alive.
# Installed as the "PC MCP Watchdog" Scheduled Task by scripts/install-watchdog.ps1.
#
# Loop:
#   - start the MCP server if 127.0.0.1:<port>/healthz stops answering
#   - start cloudflared if no tunnel process is running
#   - check https://<PUBLIC_HOST>/healthz; restart cloudflared after 2 failures
#
# Safe to run by hand. Only one instance is allowed.

param(
  [int]$IntervalSeconds = 15,
  [int]$PublicCheckSeconds = 60,
  [int]$LogRotateBytes = 2097152
)

$ErrorActionPreference = 'Continue'
$root = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)
Set-Location $root

$logDir = Join-Path $root 'logs'
New-Item -ItemType Directory -Force -Path $logDir | Out-Null
$watchLog = Join-Path $logDir 'watchdog.log'
$tunnelErrLog = Join-Path $logDir 'watchdog-tunnel.err.log'
$tunnelOutLog = Join-Path $logDir 'watchdog-tunnel.out.log'
$quickErrLog = Join-Path $logDir 'quick-tunnel.err.log'
$quickOutLog = Join-Path $logDir 'quick-tunnel.out.log'

[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

function Get-EnvValue([string]$Name, [string]$Fallback) {
  $line = Get-Content (Join-Path $root '.env') -ErrorAction SilentlyContinue |
    Where-Object { $_ -match "^$Name=" } |
    Select-Object -First 1
  if (-not $line) { return $Fallback }
  return (($line -replace "^$Name=", '')).Trim().Trim('"').Trim("'")
}

function Write-Log([string]$Message) {
  $line = '[{0}] {1}' -f (Get-Date).ToString('yyyy-MM-dd HH:mm:ss'), $Message
  Write-Host $line
  if (Test-Path $watchLog) {
    if ((Get-Item $watchLog).Length -gt $LogRotateBytes) {
      Move-Item $watchLog "$watchLog.1" -Force -ErrorAction SilentlyContinue
    }
  }
  Add-Content -Path $watchLog -Value $line -ErrorAction SilentlyContinue
}

# --- Single instance ---------------------------------------------------------
$mutex = New-Object System.Threading.Mutex($false, 'Local\PcMcpWatchdog')
$hasLock = $false
try {
  $hasLock = $mutex.WaitOne(0)
} catch [System.Threading.AbandonedMutexException] {
  $hasLock = $true
}
if (-not $hasLock) {
  Write-Log 'another watchdog instance is already running; exiting'
  exit 0
}

# --- Config ------------------------------------------------------------------
$port = Get-EnvValue 'PORT' '8787'
$publicHost = Get-EnvValue 'PUBLIC_HOST' ''
$tunnelName = Get-EnvValue 'TUNNEL_NAME' 'pc-mcp'
$tunnelMode = (Get-EnvValue 'MCP_TUNNEL_MODE' '').ToLowerInvariant()
$configPath = Join-Path $root '.cloudflared\config.yml'
if (-not $tunnelMode) {
  if (Test-Path $configPath) { $tunnelMode = 'named' } else { $tunnelMode = 'quick' }
}

$node = (Get-Command node -ErrorAction SilentlyContinue).Source
$cloudflared = (Get-Command cloudflared -ErrorAction SilentlyContinue).Source
if (-not $cloudflared) {
  foreach ($candidate in @(
      'C:\Program Files (x86)\cloudflared\cloudflared.exe',
      'C:\Program Files\cloudflared\cloudflared.exe'
    )) {
    if (Test-Path $candidate) { $cloudflared = $candidate; break }
  }
}

if (-not $node) { Write-Log 'ERROR: node.exe not found in PATH; watchdog cannot manage the server'; exit 1 }

$hasNamedTunnel = ($tunnelMode -eq 'named' -and (Test-Path $configPath) -and [bool]$cloudflared)
$hasQuickTunnel = ($tunnelMode -eq 'quick' -and [bool]$cloudflared)
$tunnelEnabled = ($hasNamedTunnel -or $hasQuickTunnel)
if (-not $cloudflared) {
  Write-Log 'cloudflared not found; watchdog will manage the server only'
} elseif ($tunnelMode -eq 'named' -and -not (Test-Path $configPath)) {
  Write-Log "named tunnel config missing ($configPath); watchdog will manage the server only"
}

function Test-LocalHealth {
  try {
    $h = Invoke-RestMethod "http://127.0.0.1:$port/healthz" -TimeoutSec 4
    return [bool]$h.ok
  } catch { return $false }
}

function Test-CommandLineHasPath([string]$CommandLine, [string]$Relative) {
  if (-not $CommandLine) { return $false }
  $expected = ([IO.Path]::GetFullPath((Join-Path $root $Relative))) -replace '/', '\'
  $normalized = $CommandLine -replace '/', '\'
  return ($normalized.IndexOf($expected, [StringComparison]::OrdinalIgnoreCase) -ge 0)
}

# Only manage node processes that belong to this repo. Older launchers used a bare
# "src/server.js" argument; accept that only when the process listens on Baton's own port.
function Get-OwnedServerProcesses {
  $nodes = @(Get-CimInstance Win32_Process -Filter "Name = 'node.exe'" -ErrorAction SilentlyContinue)
  if ($nodes.Count -eq 0) { return @() }
  $owned = @($nodes | Where-Object { Test-CommandLineHasPath $_.CommandLine 'src\server.js' })
  $ownedIds = @($owned | ForEach-Object { [int]$_.ProcessId })
  $legacy = @($nodes | Where-Object {
      ($ownedIds -notcontains [int]$_.ProcessId) -and
      ($_.CommandLine -match '(?i)(^|\s|")src[\\/]server\.js("|\s|$)')
    })
  if ($legacy.Count -gt 0) {
    $pids = @()
    try {
      $pids = @(Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction Stop |
          ForEach-Object { [int]$_.OwningProcess })
    } catch { }
    $owned += @($legacy | Where-Object { $pids -contains [int]$_.ProcessId })
  }
  return $owned
}

function Get-TunnelProcesses {
  return @(Get-CimInstance Win32_Process -Filter "Name = 'cloudflared.exe'" -ErrorAction SilentlyContinue |
    Where-Object {
      $_.CommandLine -like "*$tunnelName*" -or
      $_.CommandLine -like "*$root*" -or
      $_.CommandLine -like "*--url http://127.0.0.1:$port*"
    })
}

# `baton` and the watchdog can both notice "no tunnel" in the same second and each start a
# cloudflared. Two tunnels for one hostname make the edge flaky, so keep the oldest and stop
# the extras.
function Remove-DuplicateTunnels {
  $tunnels = @(Get-TunnelProcesses | Sort-Object CreationDate, ProcessId)
  if ($tunnels.Count -le 1) { return 0 }
  foreach ($proc in @($tunnels | Select-Object -Skip 1)) {
    Stop-Process -Id $proc.ProcessId -Force -ErrorAction SilentlyContinue
    Write-Log ("stopped duplicate cloudflared (PID {0})" -f $proc.ProcessId)
  }
  return ($tunnels.Count - 1)
}

function Get-QuickTunnelUrl {
  foreach ($path in @($quickErrLog, $tunnelErrLog)) {
    if (-not (Test-Path $path)) { continue }
    $match = Select-String -Path $path -Pattern 'https://[a-z0-9-]+\.trycloudflare\.com' -ErrorAction SilentlyContinue |
      Select-Object -Last 1
    if ($match) { return ([regex]::Match($match.Line, 'https://[a-z0-9-]+\.trycloudflare\.com').Value) }
  }
  return $null
}

function Start-Server {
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
    if (-not $locked) {
      Write-Log 'timed out waiting for another server start'
      return $false
    }
    if (@(Get-OwnedServerProcesses).Count -gt 0) {
      for ($i = 0; $i -lt 10; $i++) {
        if (Test-LocalHealth) { Write-Log 'MCP server was started by another process'; return $true }
        Start-Sleep -Seconds 1
      }
      Write-Log 'another server process exists but is not healthy; leaving it to the next tick'
      return $false
    }
    Write-Log 'starting MCP server'
    $entry = Join-Path $root 'src\server.js'
    Start-Process -FilePath $node `
      -ArgumentList "`"$entry`"" `
      -WorkingDirectory $root `
      -RedirectStandardOutput (Join-Path $logDir 'server.out.log') `
      -RedirectStandardError (Join-Path $logDir 'server.err.log') `
      -WindowStyle Hidden | Out-Null
    for ($i = 0; $i -lt 25; $i++) {
      Start-Sleep -Seconds 1
      if (Test-LocalHealth) { Write-Log 'MCP server is up'; return $true }
    }
    Write-Log 'MCP server did not answer healthz within 25s'
    return $false
  } finally {
    if ($locked) { try { $mutex.ReleaseMutex() } catch { } }
    if ($mutex) { $mutex.Dispose() }
  }
}

function Restart-Server {
  Write-Log 'restarting unresponsive MCP server'
  Get-OwnedServerProcesses |
    ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
  Start-Sleep -Seconds 2
  return (Start-Server)
}

function Start-Tunnel {
  if (-not $tunnelEnabled) { return $false }
  Remove-Item $tunnelErrLog -Force -ErrorAction SilentlyContinue
  Remove-Item $tunnelOutLog -Force -ErrorAction SilentlyContinue

  if ($hasQuickTunnel) {
    Remove-Item $quickErrLog -Force -ErrorAction SilentlyContinue
    Remove-Item $quickOutLog -Force -ErrorAction SilentlyContinue
    Write-Log 'starting cloudflared quick tunnel'
    Start-Process -FilePath $cloudflared `
      -ArgumentList @('tunnel', '--url', "http://127.0.0.1:$port", '--no-autoupdate') `
      -WorkingDirectory $root `
      -RedirectStandardOutput $quickOutLog `
      -RedirectStandardError $quickErrLog `
      -WindowStyle Hidden | Out-Null
    for ($i = 0; $i -lt 30; $i++) {
      Start-Sleep -Seconds 1
      if (@(Get-TunnelProcesses).Count -eq 0) {
        Write-Log 'quick tunnel exited during startup (check logs\watchdog-tunnel.err.log)'
        return $false
      }
      $url = Get-QuickTunnelUrl
      if ($url) {
        Write-Log ("quick tunnel ready: {0}" -f $url)
        return $true
      }
    }
    Write-Log 'quick tunnel process is running but no URL appeared within 30s'
    return $false
  }

  Write-Log ("starting cloudflared tunnel '{0}'" -f $tunnelName)
  Start-Process -FilePath $cloudflared `
    -ArgumentList @('--config', "`"$configPath`"", 'tunnel', '--no-autoupdate', 'run', $tunnelName) `
    -WorkingDirectory $root `
    -RedirectStandardOutput $tunnelOutLog `
    -RedirectStandardError $tunnelErrLog `
    -WindowStyle Hidden | Out-Null

  for ($i = 0; $i -lt 30; $i++) {
    Start-Sleep -Seconds 1
    if (@(Get-TunnelProcesses).Count -eq 0) {
      Write-Log 'cloudflared exited during startup (check logs\watchdog-tunnel.err.log)'
      return $false
    }
    if ((Test-Path $tunnelErrLog) -and
      (Select-String -Path $tunnelErrLog -Pattern 'Registered tunnel connection' -Quiet -ErrorAction SilentlyContinue)) {
      Write-Log 'tunnel registered to the Cloudflare edge'
      return $true
    }
  }
  Write-Log 'tunnel process is running but did not register within 30s'
  return $false
}

function Restart-Tunnel {
  Write-Log 'restarting cloudflared tunnel'
  Get-TunnelProcesses | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
  Start-Sleep -Seconds 3
  return (Start-Tunnel)
}

function Get-PublicBase {
  if ($publicHost) { return "https://$publicHost" }
  if ($hasQuickTunnel) { return (Get-QuickTunnelUrl) }
  return $null
}

function Test-PublicHealth {
  $base = Get-PublicBase
  if (-not $base) { return $true }
  try {
    $r = Invoke-WebRequest -Uri "$base/healthz" -UseBasicParsing -TimeoutSec 15
    return ($r.StatusCode -eq 200)
  } catch { return $false }
}

# --- Main loop ---------------------------------------------------------------
$lastTunnelStart = [datetime]::MinValue
$lastServerRestart = [datetime]::MinValue
$lastPublicCheck = [datetime]::MinValue
$lastHeartbeat = [datetime]::MinValue
$localFails = 0
$publicFails = 0

Write-Log ("watchdog started (interval {0}s, public check {1}s, tunnel '{2}', host '{3}')" -f `
    $IntervalSeconds, $PublicCheckSeconds, $tunnelName, $publicHost)

while ($true) {
  # A paused server answers 503 on purpose (baton_stop). Restarting it or the tunnel while the
  # owner asked for a pause only churns processes, so stand by until PAUSE is removed.
  if (Test-Path (Join-Path $root 'PAUSE')) {
    $localFails = 0
    $publicFails = 0
    if (((Get-Date) - $lastHeartbeat).TotalSeconds -ge 600) {
      Write-Log 'heartbeat: paused (PAUSE present)'
      $lastHeartbeat = Get-Date
    }
    Start-Sleep -Seconds $IntervalSeconds
    continue
  }

  # 1. MCP server
  if (Test-LocalHealth) {
    $localFails = 0
  } else {
    $localFails++
    if ($localFails -ge 3 -and ((Get-Date) - $lastServerRestart).TotalSeconds -ge 120) {
      Restart-Server | Out-Null
      $lastServerRestart = Get-Date
      $localFails = 0
    }
  }

  # 2. Tunnel process (skip entirely in local-only mode)
  if ($tunnelEnabled) {
    if (@(Get-TunnelProcesses).Count -eq 0) {
      if (((Get-Date) - $lastTunnelStart).TotalSeconds -ge 20) {
        Start-Tunnel | Out-Null
        $lastTunnelStart = Get-Date
        $publicFails = 0
      }
    } elseif (((Get-Date) - $lastPublicCheck).TotalSeconds -ge $PublicCheckSeconds) {
      # 3. Public reachability (only when tunnel is running)
      $lastPublicCheck = Get-Date
      if (Test-PublicHealth) {
        $publicFails = 0
      } else {
        $publicFails++
        Write-Log ("public health check failed ({0}/2)" -f $publicFails)
        if ($publicFails -ge 2 -and ((Get-Date) - $lastTunnelStart).TotalSeconds -ge 90) {
          Restart-Tunnel | Out-Null
          $lastTunnelStart = Get-Date
          $publicFails = 0
        }
      }
    }
  }

  if ($tunnelEnabled -and @(Get-TunnelProcesses).Count -gt 1) {
    Remove-DuplicateTunnels | Out-Null
    $lastTunnelStart = Get-Date
  }

  if (((Get-Date) - $lastHeartbeat).TotalSeconds -ge 600) {
    $tunnelCount = @(Get-TunnelProcesses).Count
    Write-Log ("heartbeat: local_ok={0} tunnel_processes={1}" -f (Test-LocalHealth), $tunnelCount)
    $lastHeartbeat = Get-Date
  }

  Start-Sleep -Seconds $IntervalSeconds
}
