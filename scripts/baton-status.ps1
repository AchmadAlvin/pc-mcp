# baton_status - detailed status (existing scripts/status.ps1): health, processes,
# tunnel/DNS, last audit and HTTP entries. Use baton_health for the short version.
$ErrorActionPreference = 'Continue'
$root = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)
& (Join-Path $root 'scripts\status.ps1') @args
