# baton_connect - print the MCP connector URL(s) to paste into your AI client.
# The token is read from your local .env and shown only here, in your terminal.
#   baton_connect          print the URL(s)
#   baton_connect -Copy    also copy the public URL to the clipboard
param([switch]$Copy)

$ErrorActionPreference = 'Continue'
. (Join-Path $PSScriptRoot 'baton-common.ps1')
$root = $script:BatonRoot

$token = Get-BatonEnvValue 'MCP_TOKEN' ''
$port = Get-BatonPort
$publicHost = Get-BatonEnvValue 'PUBLIC_HOST' ''
$name = Get-BatonEnvValue 'MCP_NAME' 'Baton'

if (-not $token) {
  Write-Host '.env tidak ditemukan / MCP_TOKEN kosong. Jalankan: baton_setup' -ForegroundColor Yellow
  exit 1
}

Write-Host '== Connector Baton ==' -ForegroundColor Cyan
Write-Host "Nama connector di AI: $name"

$publicUrl = $null
if ($publicHost) {
  $publicUrl = "https://$publicHost/t/$token/mcp"
} else {
  $quickUrl = Get-BatonQuickTunnelUrl
  if ($quickUrl) { $publicUrl = "$quickUrl/t/$token/mcp" }
}

if ($publicUrl) {
  Write-Host ''
  Write-Host 'Tempel ini sebagai custom connector / MCP server URL di Gemini, Claude, atau ChatGPT:'
  Write-Host $publicUrl -ForegroundColor Green
} else {
  Write-Host ''
  Write-Host 'Belum ada URL publik (PUBLIC_HOST kosong dan tunnel belum jalan).' -ForegroundColor Yellow
  Write-Host 'Untuk URL tetap: powershell -ExecutionPolicy Bypass -File scripts\setup-tunnel.ps1 -Hostname <domainmu>' -ForegroundColor DarkGray
}
Write-Host ''
Write-Host "Lokal (hanya dari PC ini): http://127.0.0.1:$port/t/$token/mcp"

$health = Test-BatonLocalHealth 3
if ($health -and $health.ok) {
  Write-Host ''
  Write-Host ("Baton jalan (v{0}, mode {1})." -f $health.version, $health.mode) -ForegroundColor Green
} else {
  Write-Host ''
  Write-Host 'Baton belum jalan. Nyalakan dulu: baton' -ForegroundColor Yellow
}

if ($Copy -and $publicUrl) {
  Set-Clipboard -Value $publicUrl
  Write-Host 'URL publik disalin ke clipboard.'
}
Write-Host ''
Write-Host 'Token bersifat rahasia: jangan dibagikan ke siapa pun.' -ForegroundColor DarkGray
