# baton_stop - pause Baton quickly.
#   baton_stop          pause (server answers 503; `baton` resumes it)
#   baton_stop -Hard    stop the processes now but keep the autostart setting
# For a full stop that also disables autostart, use: baton_end
param([switch]$Hard)

$ErrorActionPreference = 'Continue'
. (Join-Path $PSScriptRoot 'baton-common.ps1')
$root = $script:BatonRoot
Set-Location $root
Assert-BatonConfigured | Out-Null

if ($Hard) {
  & (Join-Path $PSScriptRoot 'baton-end.ps1') -KeepAutostart
  exit $LASTEXITCODE
}

& (Join-Path $root 'scripts\stop.ps1')
Write-Host 'Server di-pause. Lanjutkan: baton   |   Matikan total: baton_end' -ForegroundColor DarkGray
