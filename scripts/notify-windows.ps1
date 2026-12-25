# Sends a Windows toast notification from JSON read on stdin.
# Payload: {"title":"...","lines":["..."],"duration":"short|long","iconPath":"..."}
# ASCII-only on purpose: Windows PowerShell 5.1 reads this file as ANSI.
$ErrorActionPreference = 'Stop'
try {
  $utf8 = New-Object System.Text.UTF8Encoding($false)
  $reader = [System.IO.StreamReader]::new([Console]::OpenStandardInput(), $utf8)
  $raw = $reader.ReadToEnd()
  if ([string]::IsNullOrWhiteSpace($raw)) { throw 'empty payload' }
  $payload = $raw | ConvertFrom-Json

  $title = [string]$payload.title
  if ([string]::IsNullOrWhiteSpace($title)) { throw 'title is required' }

  $lines = @()
  if ($null -ne $payload.lines) {
    foreach ($line in @($payload.lines)) {
      $text = [string]$line
      if (-not [string]::IsNullOrWhiteSpace($text)) { $lines += $text }
    }
  }

  $duration = 'short'
  if ([string]$payload.duration -eq 'long') { $duration = 'long' }

  $iconPath = [string]$payload.iconPath
  $iconUri = ''
  if (-not [string]::IsNullOrWhiteSpace($iconPath) -and (Test-Path -LiteralPath $iconPath -PathType Leaf)) {
    $iconUri = ([System.Uri]::new($iconPath)).AbsoluteUri
  }

  [void][Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime]
  [void][Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom.XmlDocument, ContentType = WindowsRuntime]

  $xml = New-Object System.Text.StringBuilder
  [void]$xml.Append('<toast duration="' + $duration + '"><visual><binding template="ToastGeneric">')
  [void]$xml.Append('<text>' + [System.Security.SecurityElement]::Escape($title) + '</text>')
  foreach ($line in $lines) {
    [void]$xml.Append('<text>' + [System.Security.SecurityElement]::Escape($line) + '</text>')
  }
  if ($iconUri) {
    [void]$xml.Append('<image placement="appLogoOverride" hint-crop="circle" src="' + [System.Security.SecurityElement]::Escape($iconUri) + '"/>')
  }
  [void]$xml.Append('<text placement="attribution">Baton</text>')
  [void]$xml.Append('</binding></visual></toast>')

  $document = New-Object Windows.Data.Xml.Dom.XmlDocument
  $document.LoadXml($xml.ToString())
  $toast = New-Object Windows.UI.Notifications.ToastNotification $document
  $appId = '{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\WindowsPowerShell\v1.0\powershell.exe'
  $notifier = [Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier($appId)
  $notifier.Show($toast)
  exit 0
} catch {
  [Console]::Error.WriteLine($_.Exception.Message)
  exit 1
}
