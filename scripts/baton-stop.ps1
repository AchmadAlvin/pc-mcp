# baton_stop - stop Baton.
# Default: soft pause (server stays up but answers 503; `baton` resumes it).
# -Hard: also stops the server/tunnel processes and disables the watchdog until `baton`/`baton_autostart` enables it again.
param([switch]$Hard)

$ErrorActionPreference = 'Continue'
$root = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)
Set-Location $root

if ($Hard) {
  $wd = Get-ScheduledTask -TaskName 'PC MCP Watchdog' -ErrorAction SilentlyContinue
  if ($wd) { Disable-ScheduledTask -TaskName 'PC MCP Watchdog' -ErrorAction SilentlyContinue | Out-Null }
  & (Join-Path $root 'scripts\stop.ps1') -Hard
  Write-Host 'Hard stop selesai. Nyalakan lagi: baton'
} else {
  & (Join-Path $root 'scripts\stop.ps1')
  Write-Host 'Server di-pause. Lanjutkan: baton'
}
