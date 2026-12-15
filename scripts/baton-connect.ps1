# baton_connect - print the MCP connector URL(s) to paste into your AI client.
# The token is read from your local .env and shown only here, in your terminal.
#   baton_connect          print the URL(s)
#   baton_connect -Copy    also copy the public URL to the clipboard
param([switch]$Copy)

$ErrorActionPreference = 'Continue'
$root = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)

function Get-EnvValue([string]$Name, [string]$Fallback) {
  $line = Get-Content (Join-Path $root '.env') -ErrorAction SilentlyContinue |
    Where-Object { $_ -match "^$Name=" } | Select-Object -First 1
  if (-not $line) { return $Fallback }
  return (($line -replace "^$Name=", '')).Trim().Trim('"').Trim("'")
}

$token = Get-EnvValue 'MCP_TOKEN' ''
$port = Get-EnvValue 'PORT' '8787'
$publicHost = Get-EnvValue 'PUBLIC_HOST' ''
$name = Get-EnvValue 'MCP_NAME' 'Baton'

if (-not $token) {
  Write-Host '.env tidak ditemukan / MCP_TOKEN kosong. Jalankan baton_help (bagian Konfigurasi).' -ForegroundColor Yellow
  exit 1
}

Write-Host '== Connector Baton ==' -ForegroundColor Cyan
Write-Host "Nama connector di AI: $name"

$publicUrl = $null
if ($publicHost) {
  $publicUrl = "https://$publicHost/t/$token/mcp"
  Write-Host ''
  Write-Host 'Tempel ini sebagai custom connector / MCP server URL di Gemini, Claude, atau ChatGPT:'
  Write-Host $publicUrl -ForegroundColor Green
} else {
  Write-Host ''
  Write-Host 'PUBLIC_HOST kosong di .env — ini URL lokal saja (hanya bisa dari PC ini):' -ForegroundColor Yellow
}
Write-Host "Lokal: http://127.0.0.1:$port/t/$token/mcp"

if ($Copy -and $publicUrl) {
  Set-Clipboard -Value $publicUrl
  Write-Host 'URL publik disalin ke clipboard.'
}
Write-Host ''
Write-Host 'Token bersifat rahasia: jangan dibagikan ke siapa pun.'
