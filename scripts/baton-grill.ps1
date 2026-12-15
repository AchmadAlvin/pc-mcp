# baton_grill - list grill sessions from the session store (no secrets printed).
#   baton_grill             list sessions, newest first
#   baton_grill -ClearExpired   delete sessions whose form link has expired
param([switch]$ClearExpired)

$ErrorActionPreference = 'Continue'
$root = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)
$dir = Join-Path $root 'logs\grill-sessions'

if (-not (Test-Path $dir)) { Write-Host 'Belum ada sesi grill.'; exit 0 }
$files = Get-ChildItem $dir -Filter '*.json' -ErrorAction SilentlyContinue
if (-not $files) { Write-Host 'Belum ada sesi grill.'; exit 0 }

$sessions = foreach ($f in $files) {
  try { Get-Content $f.FullName -Raw | ConvertFrom-Json } catch { }
}
$sessions = @($sessions | Sort-Object created_at -Descending)

foreach ($s in $sessions) {
  $expired = $false
  try { $expired = (Get-Date) -gt [datetime]$s.expires_at } catch { }
  $state = if ($s.status -eq 'answered') { 'answered' } elseif ($expired) { 'expired' } else { 'pending' }
  Write-Host ("{0}  [{1}]  {2}  (dibuat {3})" -f $s.id, $state, $s.title, $s.created_at)
}
Write-Host "Total: $($sessions.Count) sesi di logs\grill-sessions"

if ($ClearExpired) {
  $removed = 0
  foreach ($s in $sessions) {
    try {
      if ((Get-Date) -gt [datetime]$s.expires_at) {
        Remove-Item (Join-Path $dir "$($s.id).json") -Force
        $removed++
      }
    } catch { }
  }
  Write-Host "Sesi expired dihapus: $removed"
}
