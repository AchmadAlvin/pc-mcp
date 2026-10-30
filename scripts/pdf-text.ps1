[CmdletBinding()]
param(
  [Parameter(Mandatory = $true)][string]$Path,
  [int]$From = 1,
  [int]$To = 0,
  [int]$MaxChars = 20000
)

$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

function Fail([string]$message, [int]$code) {
  [Console]::Error.WriteLine($message)
  exit $code
}

if (-not (Test-Path -LiteralPath $Path -PathType Leaf)) { Fail "File not found: $Path" 2 }
if ($From -lt 1) { Fail 'From must be 1 or greater.' 2 }
if ($To -gt 0 -and $To -lt $From) { Fail 'To must be 0 (all pages) or greater than or equal to From.' 2 }
if ($MaxChars -lt 100) { Fail 'MaxChars must be at least 100.' 2 }

$pdftotext = $null
$command = Get-Command pdftotext -ErrorAction SilentlyContinue
if ($command) { $pdftotext = $command.Source }
if (-not $pdftotext) {
  $candidates = @(
    'C:\Program Files\poppler\Library\bin\pdftotext.exe',
    'C:\Program Files\poppler\bin\pdftotext.exe',
    'C:\Program Files\Git\mingw64\bin\pdftotext.exe'
  )
  foreach ($candidate in $candidates) {
    if (Test-Path -LiteralPath $candidate) { $pdftotext = $candidate; break }
  }
}
if (-not $pdftotext) { Fail 'pdftotext not found. Install poppler or add it to PATH.' 3 }

$pdfArgs = @('-layout', '-enc', 'UTF-8', '-f', [string]$From)
if ($To -ge $From) { $pdfArgs += @('-l', [string]$To) }
$pdfArgs += @($Path, '-')

$raw = & $pdftotext @pdfArgs 2>&1 | Out-String
$exitCode = $LASTEXITCODE
if ($exitCode -ne 0) { Fail "pdftotext failed with exit code $exitCode. $raw" 4 }

$pages = @($raw -split "`f")
while ($pages.Count -gt 1 -and $pages[$pages.Count - 1].Trim().Length -eq 0) {
  if ($pages.Count -eq 2) { $pages = @($pages[0]) } else { $pages = $pages[0..($pages.Count - 2)] }
}
$requested = if ($To -ge $From) { "$From..$To" } else { "$From..end" }
$builder = New-Object System.Text.StringBuilder
[void]$builder.AppendLine("# pdf: $Path")
[void]$builder.AppendLine("# pages returned: $($pages.Count) | requested: $requested")

if ($raw.Trim().Length -lt 50) {
  [void]$builder.AppendLine('# WARNING: almost no text found. This is probably a scanned PDF.')
  [void]$builder.AppendLine('# Next step: render pages to images and run scripts/ocr.ps1 on them.')
}

$pageNumber = $From
$remaining = $MaxChars
$truncated = $false

foreach ($page in $pages) {
  if ($null -eq $page) { continue }
  $header = "--- page $pageNumber ---`n"

  if ($header.Length -ge $remaining) { $truncated = $true; break }

  if (($header.Length + $page.Length) -gt $remaining) {
    $sliceLength = [Math]::Max(0, $remaining - $header.Length)
    [void]$builder.Append($header)
    [void]$builder.Append($page.Substring(0, [Math]::Min($sliceLength, $page.Length)))
    $truncated = $true
    break
  }

  [void]$builder.Append($header)
  [void]$builder.Append($page)
  if (-not $page.EndsWith("`n")) { [void]$builder.AppendLine() }
  $remaining -= ($header.Length + $page.Length)
  $pageNumber += 1
}

if ($truncated) {
  [void]$builder.AppendLine("[truncated at $MaxChars characters; use -From/-To for the next range]")
}

[Console]::Out.Write($builder.ToString())
