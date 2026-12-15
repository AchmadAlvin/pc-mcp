# baton_update - safe update path (scripts/update.ps1).
#   baton_update            check only (changes nothing)
#   baton_update -Apply     pull latest main, test, restart; auto-rollback on failure
param([switch]$Apply)

$ErrorActionPreference = 'Continue'
$root = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)
if ($Apply) { & (Join-Path $root 'scripts\update.ps1') -Apply }
else { & (Join-Path $root 'scripts\update.ps1') }
