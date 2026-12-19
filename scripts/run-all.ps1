# Supervisor: run the MCP server and a Cloudflare tunnel in one window.
# Closing the window / Ctrl+C stops both processes (Windows Job Object).
# Called by "PC MCP.bat".

param(
  [int]$HealthTimeoutSeconds = 25,
  [string]$TunnelName = '',
  [ValidateSet('quick', 'named')]
  [string]$TunnelMode = ''
)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)
. (Join-Path $PSScriptRoot 'baton-common.ps1')
Set-Location $root

$logDir = Join-Path $root 'logs'
New-Item -ItemType Directory -Force -Path $logDir | Out-Null

function Write-Step([string]$Message) {
  Write-Host "[pc-mcp] $Message"
}

function Get-EnvValue([string]$Name, [string]$Fallback) {
  $line = Get-Content (Join-Path $root '.env') -ErrorAction SilentlyContinue |
    Where-Object { $_ -match "^$Name=" } |
    Select-Object -First 1
  if (-not $line) { return $Fallback }
  return (($line -replace "^$Name=", '')).Trim().Trim('"').Trim("'")
}

$port = Get-EnvValue 'PORT' '8787'
$token = Get-EnvValue 'MCP_TOKEN' ''
$publicHost = Get-EnvValue 'PUBLIC_HOST' ''
if (-not $TunnelName) { $TunnelName = Get-EnvValue 'TUNNEL_NAME' 'pc-mcp' }
if (-not $TunnelMode) { $TunnelMode = Get-EnvValue 'MCP_TUNNEL_MODE' 'quick' }
$TunnelMode = $TunnelMode.ToLowerInvariant()

# --- Job Object: make sure child processes die when this window closes --------
if (-not ('PcMcpJob' -as [type])) {
  Add-Type -TypeDefinition @'
using System;
using System.Diagnostics;
using System.Runtime.InteropServices;

public static class PcMcpJob
{
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)]
    private static extern IntPtr CreateJobObject(IntPtr lpJobAttributes, string lpName);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool SetInformationJobObject(IntPtr hJob, int infoClass, IntPtr lpInfo, uint cbInfoLength);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool AssignProcessToJobObject(IntPtr hJob, IntPtr hProcess);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool CloseHandle(IntPtr hObject);

    [StructLayout(LayoutKind.Sequential)]
    private struct JOBOBJECT_BASIC_LIMIT_INFORMATION
    {
        public long PerProcessUserTimeLimit;
        public long PerJobUserTimeLimit;
        public uint LimitFlags;
        public IntPtr MinimumWorkingSetSize;
        public IntPtr MaximumWorkingSetSize;
        public uint ActiveProcessLimit;
        public IntPtr Affinity;
        public uint PriorityClass;
        public uint SchedulingClass;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct IO_COUNTERS
    {
        public ulong ReadOperationCount;
        public ulong WriteOperationCount;
        public ulong OtherOperationCount;
        public ulong ReadTransferCount;
        public ulong WriteTransferCount;
        public ulong OtherTransferCount;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct JOBOBJECT_EXTENDED_LIMIT_INFORMATION
    {
        public JOBOBJECT_BASIC_LIMIT_INFORMATION BasicLimitInformation;
        public IO_COUNTERS IoInfo;
        public IntPtr ProcessMemoryLimit;
        public IntPtr JobMemoryLimit;
        public IntPtr PeakProcessMemoryUsed;
        public IntPtr PeakJobMemoryUsed;
    }

    public static IntPtr Create()
    {
        IntPtr job = CreateJobObject(IntPtr.Zero, null);
        if (job == IntPtr.Zero) throw new System.ComponentModel.Win32Exception();
        var info = new JOBOBJECT_EXTENDED_LIMIT_INFORMATION();
        info.BasicLimitInformation.LimitFlags = 0x2000; // JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
        int len = Marshal.SizeOf(typeof(JOBOBJECT_EXTENDED_LIMIT_INFORMATION));
        IntPtr p = Marshal.AllocHGlobal(len);
        try
        {
            Marshal.StructureToPtr(info, p, false);
            if (!SetInformationJobObject(job, 9, p, (uint)len)) throw new System.ComponentModel.Win32Exception();
        }
        finally { Marshal.FreeHGlobal(p); }
        return job;
    }

    public static void Add(IntPtr job, Process p)
    {
        if (!AssignProcessToJobObject(job, p.Handle)) throw new System.ComponentModel.Win32Exception();
    }

    public static void Close(IntPtr job)
    {
        if (job != IntPtr.Zero) CloseHandle(job);
    }
}
'@
}

function Stop-PcMcpProcesses {
  $killed = 0
  $serverEntry = ([IO.Path]::GetFullPath((Join-Path $root 'src\server.js'))) -replace '/', '\'
  foreach ($name in @('node.exe', 'cloudflared.exe')) {
    Get-CimInstance Win32_Process -Filter "Name = '$name'" -ErrorAction SilentlyContinue |
      Where-Object {
        ($_.Name -eq 'node.exe' -and $_.CommandLine -and ($_.CommandLine -replace '/', '\').IndexOf($serverEntry, [StringComparison]::OrdinalIgnoreCase) -ge 0) -or
        ($_.Name -eq 'cloudflared.exe' -and (
          $_.CommandLine -like "*$TunnelName*" -or
          $_.CommandLine -like "*$root\.cloudflared*" -or
          $_.CommandLine -like "*--url http://127.0.0.1:$port*"
        ))
      } |
      ForEach-Object {
        Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue
        $killed++
      }
  }
  $killed += (Stop-BatonBrowserProcesses)
  if ($killed -gt 0) { Write-Step "cleaned up $killed old process(es)" }
}

function Get-AncestorProcessIds {
  $ids = New-Object System.Collections.Generic.HashSet[int]
  $current = $PID
  for ($i = 0; $i -lt 8; $i++) {
    $proc = Get-CimInstance Win32_Process -Filter "ProcessId = $current" -ErrorAction SilentlyContinue
    if (-not $proc) { break }
    $parent = [int]$proc.ParentProcessId
    if ($parent -le 0) { break }
    [void]$ids.Add($parent)
    $current = $parent
  }
  return $ids
}

function Stop-OtherSupervisors {
  $ancestors = Get-AncestorProcessIds
  $others = Get-CimInstance Win32_Process -Filter "Name = 'powershell.exe'" -ErrorAction SilentlyContinue |
    Where-Object {
      $_.ProcessId -ne $PID -and
      -not $ancestors.Contains([int]$_.ProcessId) -and
      $_.CommandLine -like '*-File*run-all.ps1*'
    }
  if (-not $others) { return }
  foreach ($p in $others) {
    Stop-Process -Id $p.ProcessId -Force -ErrorAction SilentlyContinue
    Write-Step "closed old launcher (PID $($p.ProcessId))"
  }
  Start-Sleep -Seconds 3
}

# --- Validate -----------------------------------------------------------------
$node = (Get-Command node -ErrorAction SilentlyContinue).Source
if (-not $node) {
  throw 'Node.js was not found in PATH. Install Node.js 20 or newer first.'
}

$cloudflared = (Get-Command cloudflared -ErrorAction SilentlyContinue).Source
if (-not $cloudflared) {
  $fallback = 'C:\Program Files (x86)\cloudflared\cloudflared.exe'
  if (Test-Path $fallback) { $cloudflared = $fallback }
}
if (-not $cloudflared -or -not (Test-Path $cloudflared)) {
  throw 'cloudflared was not found. Install it first: winget install Cloudflare.cloudflared'
}

if (-not (Test-Path (Join-Path $root '.env'))) {
  throw 'File .env not found. Run scripts/setup.ps1 first.'
}

$configPath = Join-Path $root '.cloudflared\config.yml'
if ($TunnelMode -eq 'named' -and -not (Test-Path $configPath)) {
  throw "Tunnel config not found: $configPath. Run scripts/setup-tunnel.ps1 first, or use MCP_TUNNEL_MODE=quick."
}

# --- Start clean --------------------------------------------------------------
Write-Host ''
Write-Host '==============================================' -ForegroundColor Cyan
Write-Host '  PC MCP  -  server + Cloudflare tunnel' -ForegroundColor Cyan
Write-Host '==============================================' -ForegroundColor Cyan
Write-Host ''

Stop-OtherSupervisors
Stop-PcMcpProcesses

$job = [PcMcpJob]::Create()
$server = $null
$tunnel = $null
$quickUrl = $null

try {
  # 1. MCP server
  $server = Start-Process -FilePath $node `
    -ArgumentList "`"$(Join-Path $root 'src\server.js')`"" `
    -WorkingDirectory $root `
    -RedirectStandardOutput (Join-Path $logDir 'server.out.log') `
    -RedirectStandardError (Join-Path $logDir 'server.err.log') `
    -WindowStyle Hidden -PassThru
  try { [PcMcpJob]::Add($job, $server) } catch { Write-Warning "Could not add server to job: $($_.Exception.Message)" }

  $deadline = (Get-Date).AddSeconds($HealthTimeoutSeconds)
  $health = $null
  while ((Get-Date) -lt $deadline) {
    if ($server.HasExited) { throw 'MCP server exited during startup. Check logs\server.err.log' }
    try {
      $health = Invoke-RestMethod "http://127.0.0.1:$port/healthz" -TimeoutSec 2
      break
    } catch {
      Start-Sleep -Milliseconds 500
    }
  }
  if (-not $health) { throw "MCP server did not respond on 127.0.0.1:$port within $HealthTimeoutSeconds seconds." }

  Write-Step "server ready (PID $($server.Id), mode: $($health.mode))"

  if (Test-Path (Join-Path $root 'PAUSE')) {
    Write-Host ''
    Write-Host '  WARNING: PAUSE file exists. All MCP requests will return 503.' -ForegroundColor Yellow
    Write-Host '  Delete the PAUSE file to re-enable the server.' -ForegroundColor Yellow
    Write-Host ''
  }

  # 2. Cloudflare tunnel
  if ($TunnelMode -eq 'quick') {
    $quickLog = Join-Path $logDir 'quick-tunnel.err.log'
    Remove-Item $quickLog -Force -ErrorAction SilentlyContinue
    $tunnel = Start-Process -FilePath $cloudflared `
      -ArgumentList @('tunnel', '--url', "http://127.0.0.1:$port", '--no-autoupdate') `
      -WorkingDirectory $root `
      -RedirectStandardOutput (Join-Path $logDir 'quick-tunnel.out.log') `
      -RedirectStandardError $quickLog `
      -WindowStyle Hidden -PassThru
    try { [PcMcpJob]::Add($job, $tunnel) } catch { Write-Warning "Could not add tunnel to job: $($_.Exception.Message)" }

    $tunnelDeadline = (Get-Date).AddSeconds(30)
    while ((Get-Date) -lt $tunnelDeadline) {
      if ($tunnel.HasExited) { throw 'Quick tunnel exited during startup. Check logs\quick-tunnel.err.log' }
      $match = Select-String -Path $quickLog -Pattern 'https://[a-z0-9-]+\.trycloudflare\.com' -ErrorAction SilentlyContinue |
        Select-Object -First 1
      if ($match) {
        $quickUrl = [regex]::Match($match.Line, 'https://[a-z0-9-]+\.trycloudflare\.com').Value
        break
      }
      Start-Sleep -Milliseconds 500
    }

    if ($quickUrl) {
      Write-Step "tunnel ready (PID $($tunnel.Id))"
      Write-Host ''
      Write-Host "  Public URL: $quickUrl" -ForegroundColor Green
      Write-Host "  Connector : $quickUrl/t/$token/mcp" -ForegroundColor Green
      Write-Host '  This URL changes every time the tunnel restarts.' -ForegroundColor Yellow
      Write-Host '  Use MCP_TUNNEL_MODE=named for a stable hostname.' -ForegroundColor Yellow
    } else {
      Write-Step "tunnel is running (PID $($tunnel.Id)) but no public URL was found yet; check logs\quick-tunnel.err.log"
    }
  } else {
    $namedLog = Join-Path $logDir 'named-tunnel.err.log'
    Remove-Item $namedLog -Force -ErrorAction SilentlyContinue
    $tunnel = Start-Process -FilePath $cloudflared `
      -ArgumentList @('--config', "`"$configPath`"", 'tunnel', '--no-autoupdate', 'run', $TunnelName) `
      -WorkingDirectory $root `
      -RedirectStandardOutput (Join-Path $logDir 'named-tunnel.out.log') `
      -RedirectStandardError $namedLog `
      -WindowStyle Hidden -PassThru
    try { [PcMcpJob]::Add($job, $tunnel) } catch { Write-Warning "Could not add tunnel to job: $($_.Exception.Message)" }

    $tunnelDeadline = (Get-Date).AddSeconds(20)
    $tunnelOk = $false
    while ((Get-Date) -lt $tunnelDeadline) {
      if ($tunnel.HasExited) { throw 'Named tunnel exited during startup. Check logs\named-tunnel.err.log' }
      if (Select-String -Path $namedLog -Pattern 'Registered tunnel connection' -Quiet -ErrorAction SilentlyContinue) {
        $tunnelOk = $true
        break
      }
      Start-Sleep -Milliseconds 500
    }

    if ($tunnelOk) {
      Write-Step "tunnel connected (PID $($tunnel.Id))"
    } else {
      Write-Step "tunnel is running (PID $($tunnel.Id)) but not registered yet; check the log if this lasts."
    }

    if ($publicHost) {
      try {
        $edge = Invoke-RestMethod "https://$publicHost/healthz" -TimeoutSec 10
        Write-Step "domain live: https://$publicHost/healthz (mode: $($edge.mode))"
        Write-Host "  Connector : https://$publicHost/t/$token/mcp" -ForegroundColor Green
      } catch {
        Write-Step 'domain did not respond yet; wait a moment or check the tunnel/DNS.'
      }
    } else {
      Write-Step 'PUBLIC_HOST is empty; set it in .env to print the public health check.'
    }
  }

  Write-Host ''
  Write-Host '  KEEP THIS WINDOW OPEN.' -ForegroundColor Green
  Write-Host '  Press Ctrl+C or close the window to stop the server and tunnel.' -ForegroundColor Green
  Write-Host ''

  $started = Get-Date
  $lastBeat = Get-Date

  while ($true) {
    if ($server.HasExited) {
      Write-Host ''
      Write-Host "[pc-mcp] server stopped unexpectedly (exit code $($server.ExitCode)). Check logs\server.err.log" -ForegroundColor Red
      break
    }
    if ($tunnel.HasExited) {
      Write-Host ''
      Write-Host "[pc-mcp] tunnel stopped unexpectedly (exit code $($tunnel.ExitCode)). Check the tunnel log." -ForegroundColor Red
      break
    }

    if (((Get-Date) - $lastBeat).TotalSeconds -ge 60) {
      $uptime = [int]((Get-Date) - $started).TotalSeconds
      Write-Host ("[pc-mcp] uptime {0:hh\:mm\:ss} - server and tunnel are alive" -f ([TimeSpan]::FromSeconds($uptime))) -ForegroundColor DarkGray
      $lastBeat = Get-Date
    }

    Start-Sleep -Seconds 2
  }
}
finally {
  Write-Host ''
  Write-Step 'stopping server and tunnel...'
  foreach ($p in @($tunnel, $server)) {
    if ($p -and -not $p.HasExited) {
      Stop-Process -Id $p.Id -Force -ErrorAction SilentlyContinue
    }
  }
  [PcMcpJob]::Close($job)
  # Safety net if the job object did not work.
  Stop-PcMcpProcesses
  Write-Step 'all processes stopped.'
}
