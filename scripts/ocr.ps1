[CmdletBinding()]
param(
  [Parameter(Mandatory = $true)][string]$Path,
  [string]$Language = ''
)

$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

function Fail([string]$message, [int]$code) {
  [Console]::Error.WriteLine($message)
  exit $code
}

if (-not (Test-Path -LiteralPath $Path -PathType Leaf)) { Fail "File not found: $Path" 2 }

Add-Type -AssemblyName System.Runtime.WindowsRuntime

$asTaskGeneric = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
  $_.Name -eq 'AsTask' -and
  $_.GetParameters().Count -eq 1 -and
  $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'
})[0]

function Await($operation, $resultType) {
  $task = $asTaskGeneric.MakeGenericMethod($resultType).Invoke($null, @($operation))
  $task.Wait()
  return $task.Result
}

[Windows.Storage.StorageFile, Windows.Storage, ContentType = WindowsRuntime] | Out-Null
[Windows.Storage.Streams.IRandomAccessStream, Windows.Storage.Streams, ContentType = WindowsRuntime] | Out-Null
[Windows.Graphics.Imaging.BitmapDecoder, Windows.Graphics.Imaging, ContentType = WindowsRuntime] | Out-Null
[Windows.Graphics.Imaging.SoftwareBitmap, Windows.Graphics.Imaging, ContentType = WindowsRuntime] | Out-Null
[Windows.Media.Ocr.OcrEngine, Windows.Foundation, ContentType = WindowsRuntime] | Out-Null
[Windows.Globalization.Language, Windows.Globalization, ContentType = WindowsRuntime] | Out-Null

try {
  $fullPath = (Resolve-Path -LiteralPath $Path).Path
  $file = Await ([Windows.Storage.StorageFile]::GetFileFromPathAsync($fullPath)) ([Windows.Storage.StorageFile])
  $stream = Await ($file.OpenAsync([Windows.Storage.FileAccessMode]::Read)) ([Windows.Storage.Streams.IRandomAccessStream])
  $decoder = Await ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
  $bitmap = Await ($decoder.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])

  $engine = $null
  if ($Language) {
    $languageTag = New-Object Windows.Globalization.Language($Language)
    $engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage($languageTag)
  } else {
    $engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages()
  }
  if (-not $engine) { Fail "No OCR engine available for language '$Language'." 3 }

  $result = Await ($engine.RecognizeAsync($bitmap)) ([Windows.Media.Ocr.OcrResult])
} catch {
  Fail "OCR failed: $($_.Exception.Message)" 4
}

$lines = @()
foreach ($line in $result.Lines) { $lines += $line.Text }

[Console]::Out.WriteLine("# ocr: $Path")
[Console]::Out.WriteLine("# engine: Windows.Media.Ocr | language: $($engine.RecognizerLanguage.LanguageTag)")
[Console]::Out.WriteLine("# lines: $($lines.Count)")
[Console]::Out.WriteLine('')

if ($lines.Count -eq 0) {
  [Console]::Out.WriteLine('# WARNING: no text detected. The image may be blank, too small, or not text.')
} else {
  foreach ($line in $lines) { [Console]::Out.WriteLine($line) }
}
