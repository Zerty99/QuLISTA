[CmdletBinding()]
param(
  [Parameter(Mandatory = $true)]
  [ValidateNotNullOrEmpty()]
  [string]$Path,

  [switch]$CopyToClipboard
)

$ErrorActionPreference = 'Stop'

try {
  Add-Type -AssemblyName System.Security

  $fullPath = [System.IO.Path]::GetFullPath($Path)
  $directory = [System.IO.Path]::GetDirectoryName($fullPath)
  if (-not [string]::IsNullOrWhiteSpace($directory)) {
    [System.IO.Directory]::CreateDirectory($directory) | Out-Null
  }

  $entropy = [System.Text.Encoding]::UTF8.GetBytes(
    'QuLISTA:af16f48e-8f41-4526-8e22-5c5a318c0a6d:network-access-key:v1'
  )

  if ([System.IO.File]::Exists($fullPath)) {
    $encoded = [System.IO.File]::ReadAllText($fullPath).Trim()
    if ([string]::IsNullOrWhiteSpace($encoded)) {
      throw 'The protected network access key file is empty.'
    }
    $protectedBytes = [System.Convert]::FromBase64String($encoded)
    $plainBytes = [System.Security.Cryptography.ProtectedData]::Unprotect(
      $protectedBytes,
      $entropy,
      [System.Security.Cryptography.DataProtectionScope]::CurrentUser
    )
    $accessKey = [System.Text.Encoding]::UTF8.GetString($plainBytes)
  } else {
    $randomBytes = New-Object byte[] 32
    $rng = [System.Security.Cryptography.RandomNumberGenerator]::Create()
    try {
      $rng.GetBytes($randomBytes)
    } finally {
      $rng.Dispose()
    }

    $accessKey = [System.Convert]::ToBase64String($randomBytes).TrimEnd('=').Replace('+', '-').Replace('/', '_')
    $plainBytes = [System.Text.Encoding]::UTF8.GetBytes($accessKey)
    $protectedBytes = [System.Security.Cryptography.ProtectedData]::Protect(
      $plainBytes,
      $entropy,
      [System.Security.Cryptography.DataProtectionScope]::CurrentUser
    )
    $encoded = [System.Convert]::ToBase64String($protectedBytes)
    $tempPath = "$fullPath.tmp-$PID-$([System.Guid]::NewGuid().ToString('N'))"
    $utf8NoBom = New-Object System.Text.UTF8Encoding($false)
    try {
      [System.IO.File]::WriteAllText($tempPath, $encoded, $utf8NoBom)
      [System.IO.File]::Move($tempPath, $fullPath)
    } finally {
      if ([System.IO.File]::Exists($tempPath)) {
        [System.IO.File]::Delete($tempPath)
      }
    }
  }

  if ($accessKey -notmatch '^[A-Za-z0-9_-]{32,}$') {
    throw 'The protected network access key is invalid.'
  }

  if ($CopyToClipboard) {
    Set-Clipboard -Value $accessKey
    [System.Console]::Out.WriteLine('QuLISTA access key copied to the Windows clipboard.')
  } else {
    [System.Console]::Out.WriteLine($accessKey)
  }
} catch {
  [System.Console]::Error.WriteLine("QuLISTA could not load the protected network access key: $($_.Exception.Message)")
  exit 1
}
