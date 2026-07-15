[CmdletBinding()]
param(
  [ValidatePattern('^[A-Za-z0-9._-]{1,80}$')]
  [string]$OutputName = 'QuLISTA-v2-portable',
  [switch]$SkipDependencies
)

$ErrorActionPreference = 'Stop'
$root = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$buildRoot = [IO.Path]::GetFullPath((Join-Path $root '_build'))
$output = [IO.Path]::GetFullPath((Join-Path $buildRoot $OutputName))
$buildPrefix = $buildRoot.TrimEnd([IO.Path]::DirectorySeparatorChar) + [IO.Path]::DirectorySeparatorChar
if (-not $output.StartsWith($buildPrefix, [StringComparison]::OrdinalIgnoreCase)) {
  throw 'Portable output must remain inside the project _build directory.'
}

function Get-Sha256([string]$Path) {
  $stream = [IO.File]::OpenRead($Path)
  $sha = [Security.Cryptography.SHA256]::Create()
  try {
    return ([BitConverter]::ToString($sha.ComputeHash($stream))).Replace('-', '').ToLowerInvariant()
  } finally {
    $sha.Dispose()
    $stream.Dispose()
  }
}

if (Test-Path -LiteralPath $output) {
  Remove-Item -LiteralPath $output -Recurse -Force
}
New-Item -ItemType Directory -Path $output | Out-Null

$sourceFiles = @(
  'v2/server.js',
  'v2/domain/workflows.js',
  'v2/domain/missing-skus.js',
  'v2/infrastructure/store.js',
  'v2/infrastructure/sisu-client.js',
  'v2/application/workspace.js',
  'v2/application/v1-import.js',
  'v2/http/create-app.js',
  'v2/public/index.html',
  'v2/public/app.js',
  'v2/public/style.css'
)
foreach ($relative in $sourceFiles) {
  $source = Join-Path $root $relative
  if (-not (Test-Path -LiteralPath $source -PathType Leaf)) { throw "Required v2 source is missing: $relative" }
  $destination = Join-Path $output $relative
  New-Item -ItemType Directory -Path (Split-Path $destination -Parent) -Force | Out-Null
  Copy-Item -LiteralPath $source -Destination $destination
}

Copy-Item -LiteralPath (Join-Path $root 'v2/portable-package.json') -Destination (Join-Path $output 'package.json')
Copy-Item -LiteralPath (Join-Path $root 'v2/PORTABLE.md') -Destination (Join-Path $output 'README.md')
New-Item -ItemType Directory -Path (Join-Path $output 'data-v2') | Out-Null

$nodeCommand = Get-Command node.exe -ErrorAction Stop
$nodeDir = Join-Path $output 'node'
New-Item -ItemType Directory -Path $nodeDir | Out-Null
Copy-Item -LiteralPath $nodeCommand.Source -Destination (Join-Path $nodeDir 'node.exe')

$localLauncher = @'
@echo off
setlocal
cd /d "%~dp0"
set "QULISTA_V2_DATA_DIR=%~dp0data-v2"
"%~dp0node\node.exe" "%~dp0v2\server.js" --local
if errorlevel 1 pause
'@
Set-Content -LiteralPath (Join-Path $output 'START-LOCAL.bat') -Value $localLauncher -Encoding ASCII

$networkLauncher = @'
@echo off
setlocal
cd /d "%~dp0"
for /f "usebackq delims=" %%K in (`powershell -NoProfile -Command "$r=New-Object Security.Cryptography.RNGCryptoServiceProvider;$b=New-Object byte[] 24;$r.GetBytes($b);$r.Dispose();[Convert]::ToBase64String($b).TrimEnd('=').Replace('+','-').Replace('/','_')"`) do set "QULISTA_ACCESS_KEY=%%K"
set "QULISTA_V2_DATA_DIR=%~dp0data-v2"
echo.
echo QuLISTA v2 network access key for this session:
echo %QULISTA_ACCESS_KEY%
echo.
"%~dp0node\node.exe" "%~dp0v2\server.js"
if errorlevel 1 pause
'@
Set-Content -LiteralPath (Join-Path $output 'START-NETWORK.bat') -Value $networkLauncher -Encoding ASCII

if (-not $SkipDependencies) {
  $npmCommand = Get-Command npm.cmd -ErrorAction Stop
  Push-Location $output
  try {
    & $npmCommand.Source install --omit=dev --no-audit --no-fund --package-lock=false
    if ($LASTEXITCODE -ne 0) { throw "npm install failed with exit code $LASTEXITCODE" }
    & (Join-Path $nodeDir 'node.exe') -e "const Database=require('better-sqlite3');const db=new Database(':memory:');db.exec('CREATE TABLE smoke(id INTEGER)');db.close();"
    if ($LASTEXITCODE -ne 0) { throw 'Bundled SQLite smoke check failed.' }
  } finally {
    Pop-Location
  }
}

$manifestFiles = Get-ChildItem -LiteralPath $output -Recurse -File | Sort-Object FullName | ForEach-Object {
  $relative = $_.FullName.Substring($output.Length + 1).Replace('\', '/')
  [ordered]@{
    path = $relative
    bytes = $_.Length
    sha256 = Get-Sha256 $_.FullName
  }
}
$manifest = [ordered]@{
  schemaVersion = 1
  product = 'QuLISTA v2 Portable'
  node = (& (Join-Path $nodeDir 'node.exe') --version).Trim()
  dependenciesIncluded = -not [bool]$SkipDependencies
  files = @($manifestFiles)
}
$manifestJson = $manifest | ConvertTo-Json -Depth 5
$utf8NoBom = New-Object Text.UTF8Encoding($false)
[IO.File]::WriteAllText((Join-Path $output 'BUILD-MANIFEST.json'), $manifestJson, $utf8NoBom)

Write-Output "QuLISTA v2 portable package: $output"
