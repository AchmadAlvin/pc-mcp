# baton_rollback - roll back to the last good commit saved by an update (scripts/rollback.ps1).
#   baton_rollback                roll back to the saved last-good commit
#   baton_rollback -Commit <sha>  roll back to a specific commit or tag
param([string]$Commit = '')

$ErrorActionPreference = 'Continue'
$root = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)
if ($Commit) { & (Join-Path $root 'scripts\rollback.ps1') -Commit $Commit }
else { & (Join-Path $root 'scripts\rollback.ps1') }
