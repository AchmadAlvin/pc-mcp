# baton_status - detailed status (existing scripts/status.ps1): health, processes,
# tunnel/DNS, last audit and HTTP entries. Use baton_health for the short version.
$ErrorActionPreference = 'Continue'
. (Join-Path $PSScriptRoot 'baton-common.ps1')
Assert-BatonConfigured | Out-Null
& (Join-Path $script:BatonRoot 'scripts\status.ps1') @args
