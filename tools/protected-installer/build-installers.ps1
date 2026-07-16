[CmdletBinding()]
param(
  [string]$Qlist2Source = 'D:\Qlist2',
  [string]$Qlist3Source = 'D:\Qlist3',
  [string]$BuildRoot = ''
)

$ErrorActionPreference = 'Stop'
$PkgVersion = '6.21.0'
$EsbuildVersion = '0.28.1'
$Target = 'node24-win-x64'
$NodeTargetVersion = '24.18.0'
$ProgramFiles = @(
  'server.js',
  'assignment-fsk.js',
  'parking-data.js',
  'blocked-status.js',
  'history-store.js',
  'missing-skus.js',
  'quadrant-lifecycle.js',
  'app.js',
  'index.html',
  'style.css',
  'package.json',
  'package-lock.json'
)
$ScriptFiles = @(
  'server.js',
  'assignment-fsk.js',
  'parking-data.js',
  'blocked-status.js',
  'history-store.js',
  'missing-skus.js',
  'quadrant-lifecycle.js'
)
$ExtensionFiles = @(
  'auth-bridge-content.js',
  'auth-bridge-utils.js',
  'auth-network-token.mjs',
  'capture-utils.mjs',
  'manifest.json',
  'popup.css',
  'popup.html',
  'popup.js',
  'README.md',
  'service-worker.js'
)

$ScriptDirectory = Split-Path -Parent $MyInvocation.MyCommand.Path
$RepositoryRoot = [IO.Path]::GetFullPath((Join-Path $ScriptDirectory '..\..'))
if ([string]::IsNullOrWhiteSpace($BuildRoot)) {
  $BuildRoot = Join-Path $RepositoryRoot '_build\protected-installers'
}
$BuildRoot = [IO.Path]::GetFullPath($BuildRoot)
$AllowedBuildRoot = [IO.Path]::GetFullPath((Join-Path $RepositoryRoot '_build'))
$AllowedPrefix = $AllowedBuildRoot.TrimEnd('\') + '\'
if (-not $BuildRoot.StartsWith($AllowedPrefix, [StringComparison]::OrdinalIgnoreCase)) {
  throw "BuildRoot must stay under $AllowedBuildRoot"
}

$LauncherTemplate = Join-Path $ScriptDirectory 'launcher.js'
$InstallerTemplate = Join-Path $ScriptDirectory 'Installer.cs'
$Compiler = 'C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe'
foreach ($required in @($LauncherTemplate, $InstallerTemplate, $Compiler)) {
  if (-not (Test-Path -LiteralPath $required -PathType Leaf)) {
    throw "Required build file is missing: $required"
  }
}

if (Test-Path -LiteralPath $BuildRoot) {
  Remove-Item -LiteralPath $BuildRoot -Recurse -Force
}
New-Item -ItemType Directory -Path $BuildRoot | Out-Null
$OutputDirectory = Join-Path $BuildRoot 'out'
New-Item -ItemType Directory -Path $OutputDirectory | Out-Null

function Invoke-Checked {
  param(
    [Parameter(Mandatory = $true)]
    [string]$FilePath,
    [Parameter(Mandatory = $true)]
    [string[]]$ArgumentList,
    [Parameter(Mandatory = $true)]
    [string]$WorkingDirectory
  )

  Push-Location -LiteralPath $WorkingDirectory
  try {
    & $FilePath @ArgumentList | ForEach-Object { Write-Host $_ }
    if ($LASTEXITCODE -ne 0) {
      throw "$FilePath failed with exit code $LASTEXITCODE"
    }
  } finally {
    Pop-Location
  }
}

function Copy-ProgramSource {
  param(
    [Parameter(Mandatory = $true)]
    [string]$Source,
    [Parameter(Mandatory = $true)]
    [string]$Destination
  )

  $Source = [IO.Path]::GetFullPath($Source)
  if (-not (Test-Path -LiteralPath $Source -PathType Container)) {
    throw "Source folder does not exist: $Source"
  }
  foreach ($relativePath in $ProgramFiles) {
    $sourcePath = Join-Path $Source $relativePath
    if (-not (Test-Path -LiteralPath $sourcePath -PathType Leaf)) {
      throw "Program file is missing: $sourcePath"
    }
    $destinationPath = Join-Path $Destination $relativePath
    $destinationParent = Split-Path -Parent $destinationPath
    New-Item -ItemType Directory -Path $destinationParent -Force | Out-Null
    Copy-Item -LiteralPath $sourcePath -Destination $destinationPath -Force
  }

  foreach ($relativeDirectory in @('js', 'node_modules')) {
    $sourcePath = Join-Path $Source $relativeDirectory
    if (-not (Test-Path -LiteralPath $sourcePath -PathType Container)) {
      throw "Program directory is missing: $sourcePath"
    }
    Copy-Item -LiteralPath $sourcePath -Destination (Join-Path $Destination $relativeDirectory) -Recurse -Force
  }

  $keyHelper = Join-Path $Source 'tools\network-access-key.ps1'
  if (-not (Test-Path -LiteralPath $keyHelper -PathType Leaf)) {
    throw "Network key helper is missing: $keyHelper"
  }
  New-Item -ItemType Directory -Path (Join-Path $Destination 'tools') -Force | Out-Null
  Copy-Item -LiteralPath $keyHelper -Destination (Join-Path $Destination 'tools\network-access-key.ps1') -Force
}

function Write-Utf8NoBom {
  param(
    [Parameter(Mandatory = $true)]
    [string]$Path,
    [Parameter(Mandatory = $true)]
    [string]$Content
  )
  [IO.File]::WriteAllText($Path, $Content, [Text.UTF8Encoding]::new($false))
}

function Copy-MinifiedExtension {
  param(
    [Parameter(Mandatory = $true)]
    [string]$Source,
    [Parameter(Mandatory = $true)]
    [string]$Destination
  )

  New-Item -ItemType Directory -Path $Destination -Force | Out-Null
  foreach ($relativePath in $ExtensionFiles) {
    $sourcePath = Join-Path $Source $relativePath
    if (-not (Test-Path -LiteralPath $sourcePath -PathType Leaf)) {
      throw "Extension file is missing: $sourcePath"
    }
    Copy-Item -LiteralPath $sourcePath -Destination (Join-Path $Destination $relativePath) -Force
  }

  foreach ($file in Get-ChildItem -LiteralPath $Destination -File | Where-Object {
    $_.Extension -in @('.js', '.mjs')
  }) {
    $temporaryPath = Join-Path $Destination ($file.BaseName + '.min' + $file.Extension)
    Invoke-Checked -FilePath 'npx.cmd' -WorkingDirectory $Destination -ArgumentList @(
      '--yes', "esbuild@$EsbuildVersion",
      $file.FullName,
      '--minify',
      '--legal-comments=none',
      '--target=chrome118',
      "--outfile=$temporaryPath"
    )
    Move-Item -LiteralPath $temporaryPath -Destination $file.FullName -Force
  }

  $cssPath = Join-Path $Destination 'popup.css'
  $temporaryCssPath = Join-Path $Destination 'popup.min.css'
  Invoke-Checked -FilePath 'npx.cmd' -WorkingDirectory $Destination -ArgumentList @(
    '--yes', "esbuild@$EsbuildVersion",
    $cssPath,
    '--minify',
    "--outfile=$temporaryCssPath"
  )
  Move-Item -LiteralPath $temporaryCssPath -Destination $cssPath -Force
}

function Build-Edition {
  param(
    [Parameter(Mandatory = $true)]
    [string]$Source,
    [Parameter(Mandatory = $true)]
    [string]$ProductId,
    [Parameter(Mandatory = $true)]
    [string]$DisplayName,
    [Parameter(Mandatory = $true)]
    [string]$AssemblyVersion
  )

  $EditionRoot = Join-Path $BuildRoot $ProductId
  $Stage = Join-Path $EditionRoot 'stage'
  $ApplicationDirectory = Join-Path $EditionRoot 'application'
  $PayloadDirectory = Join-Path $EditionRoot 'payload'
  New-Item -ItemType Directory -Path $Stage, $ApplicationDirectory, $PayloadDirectory -Force | Out-Null

  Copy-ProgramSource -Source $Source -Destination $Stage

  $stagedServerPath = Join-Path $Stage 'server.js'
  $stagedServer = Get-Content -LiteralPath $stagedServerPath -Raw
  $statusNeedle = 'const status = { required: !LOCAL_MODE, authenticated };'
  $statusReplacement = 'const status = { required: !LOCAL_MODE, authenticated, edition: process.env.QULISTA_EDITION || null };'
  if ([regex]::Matches($stagedServer, [regex]::Escape($statusNeedle)).Count -ne 1) {
    throw 'Could not add the packaged-edition marker to /api/auth/status.'
  }
  Write-Utf8NoBom -Path $stagedServerPath -Content $stagedServer.Replace(
    $statusNeedle,
    $statusReplacement
  )

  $launcher = (Get-Content -LiteralPath $LauncherTemplate -Raw).Replace('__QULISTA_EDITION__', $ProductId)
  Write-Utf8NoBom -Path (Join-Path $Stage 'launcher.js') -Content $launcher

  $sourcePackage = Get-Content -LiteralPath (Join-Path $Stage 'package.json') -Raw | ConvertFrom-Json
  $package = [ordered]@{
    name = ('qulista-' + $ProductId.ToLowerInvariant())
    version = $sourcePackage.version
    private = $true
    license = 'UNLICENSED'
    bin = 'launcher.js'
    dependencies = $sourcePackage.dependencies
    pkg = [ordered]@{
      scripts = $ScriptFiles
      assets = @(
        'index.html',
        'app.js',
        'style.css',
        'blocked-status.js',
        'js/**/*',
        'tools/network-access-key.ps1',
        'node_modules/better-sqlite3/build/Release/*.node'
      )
    }
  }
  Write-Utf8NoBom -Path (Join-Path $Stage 'package.json') -Content ($package | ConvertTo-Json -Depth 8)

  $prebuildInstall = Join-Path $Stage 'node_modules\.bin\prebuild-install.cmd'
  $betterSqliteDirectory = Join-Path $Stage 'node_modules\better-sqlite3'
  if (-not (Test-Path -LiteralPath $prebuildInstall -PathType Leaf) -or
      -not (Test-Path -LiteralPath $betterSqliteDirectory -PathType Container)) {
    throw 'The better-sqlite3 prebuild installer is missing from staged production dependencies.'
  }
  Invoke-Checked -FilePath $prebuildInstall -WorkingDirectory $betterSqliteDirectory -ArgumentList @(
    '--runtime=node',
    "--target=$NodeTargetVersion",
    '--arch=x64',
    '--platform=win32'
  )
  $betterSqliteAddon = Join-Path $betterSqliteDirectory 'build\Release\better_sqlite3.node'
  if (-not (Test-Path -LiteralPath $betterSqliteAddon -PathType Leaf)) {
    throw 'The Node 24 better-sqlite3 native addon was not created.'
  }
  $betterSqliteAddonSha256 = (Get-FileHash -Algorithm SHA256 -LiteralPath $betterSqliteAddon).Hash

  $minifiedApp = Join-Path $Stage 'app.min.js'
  Invoke-Checked -FilePath 'npx.cmd' -WorkingDirectory $Stage -ArgumentList @(
    '--yes', "esbuild@$EsbuildVersion",
    (Join-Path $Stage 'app.js'),
    '--minify',
    '--legal-comments=none',
    '--target=es2020',
    "--outfile=$minifiedApp"
  )
  Move-Item -LiteralPath $minifiedApp -Destination (Join-Path $Stage 'app.js') -Force

  $minifiedBlocked = Join-Path $Stage 'blocked-status.min.js'
  Invoke-Checked -FilePath 'npx.cmd' -WorkingDirectory $Stage -ArgumentList @(
    '--yes', "esbuild@$EsbuildVersion",
    (Join-Path $Stage 'blocked-status.js'),
    '--minify',
    '--legal-comments=none',
    '--target=es2020',
    "--outfile=$minifiedBlocked"
  )
  Move-Item -LiteralPath $minifiedBlocked -Destination (Join-Path $Stage 'blocked-status.js') -Force

  $minifiedCss = Join-Path $Stage 'style.min.css'
  Invoke-Checked -FilePath 'npx.cmd' -WorkingDirectory $Stage -ArgumentList @(
    '--yes', "esbuild@$EsbuildVersion",
    (Join-Path $Stage 'style.css'),
    '--minify',
    "--outfile=$minifiedCss"
  )
  Move-Item -LiteralPath $minifiedCss -Destination (Join-Path $Stage 'style.css') -Force

  $ApplicationExe = "$ProductId.exe"
  $ApplicationPath = Join-Path $ApplicationDirectory $ApplicationExe
  Invoke-Checked -FilePath 'npx.cmd' -WorkingDirectory $Stage -ArgumentList @(
    '--yes', "@yao-pkg/pkg@$PkgVersion",
    '--targets', $Target,
    '--compress', 'Brotli',
    '--no-native-build',
    '--config', (Join-Path $Stage 'package.json'),
    '--output', $ApplicationPath,
    (Join-Path $Stage 'launcher.js')
  )

  if (-not (Test-Path -LiteralPath $ApplicationPath -PathType Leaf)) {
    throw "Packaged application was not created: $ApplicationPath"
  }
  $runtimeOutput = @(& $ApplicationPath '--runtime-version')
  if ($LASTEXITCODE -ne 0) {
    throw "Could not verify the packaged Node.js runtime (exit code $LASTEXITCODE)."
  }
  $actualRuntimeVersion = ([string]$runtimeOutput[-1]).Trim()
  if ($actualRuntimeVersion -ne "v$NodeTargetVersion") {
    throw "Unexpected packaged Node.js runtime: $actualRuntimeVersion (expected v$NodeTargetVersion)."
  }
  if ((Get-FileHash -Algorithm SHA256 -LiteralPath $betterSqliteAddon).Hash -ne
      $betterSqliteAddonSha256) {
    throw 'The packager unexpectedly changed the prepared better-sqlite3 native addon.'
  }
  Copy-Item -LiteralPath $ApplicationPath -Destination (Join-Path $PayloadDirectory $ApplicationExe) -Force

  $ExtensionSource = Join-Path ([IO.Path]::GetFullPath($Source)) 'tools\sisu-capture-extension'
  if (Test-Path -LiteralPath $ExtensionSource -PathType Container) {
    Copy-MinifiedExtension -Source $ExtensionSource -Destination (Join-Path $PayloadDirectory 'extension')
  }
  $InstructionsSource = Join-Path ([IO.Path]::GetFullPath($Source)) '_docs\INSTRUCTIONS.md'
  if (Test-Path -LiteralPath $InstructionsSource -PathType Leaf) {
    New-Item -ItemType Directory -Path (Join-Path $PayloadDirectory '_docs') -Force | Out-Null
    Copy-Item -LiteralPath $InstructionsSource -Destination (Join-Path $PayloadDirectory '_docs\INSTRUCTIONS.md') -Force
  }

  $PayloadZip = Join-Path $EditionRoot 'payload.zip'
  Compress-Archive -Path (Join-Path $PayloadDirectory '*') -DestinationPath $PayloadZip -CompressionLevel Optimal

  $payloadEntries = [IO.Compression.ZipFile]::OpenRead($PayloadZip)
  try {
    $allowedPayloadRoots = @($ApplicationExe, 'extension', '_docs')
    $unsafeEntries = @($payloadEntries.Entries | Where-Object {
      $rootEntry = ($_.FullName.Replace('\', '/') -split '/')[0]
      $allowedPayloadRoots -notcontains $rootEntry
    })
    if ($unsafeEntries.Count) {
      throw "Installer payload contains unexpected entries: $($unsafeEntries.FullName -join ', ')"
    }
    if (-not ($payloadEntries.Entries | Where-Object {
      $_.FullName.Replace('\', '/').TrimEnd('/') -ieq $ApplicationExe
    })) {
      throw "Installer payload does not contain $ApplicationExe"
    }
  } finally {
    $payloadEntries.Dispose()
  }

  $buildVersion = '{0}-{1}' -f $sourcePackage.version, (Get-Date -Format 'yyyyMMddHHmmss')
  $installerSource = Get-Content -LiteralPath $InstallerTemplate -Raw
  $installerSource = $installerSource.Replace('__PRODUCT_ID__', $ProductId)
  $installerSource = $installerSource.Replace('__DISPLAY_NAME__', $DisplayName)
  $installerSource = $installerSource.Replace('__APP_EXE__', $ApplicationExe)
  $installerSource = $installerSource.Replace('__BUILD_VERSION__', $buildVersion)
  $installerSource = $installerSource.Replace('__ASSEMBLY_VERSION__', $AssemblyVersion)
  $GeneratedInstallerSource = Join-Path $EditionRoot 'Installer.Generated.cs'
  Write-Utf8NoBom -Path $GeneratedInstallerSource -Content $installerSource

  $SetupPath = Join-Path $OutputDirectory "$ProductId-Setup.exe"
  Invoke-Checked -FilePath $Compiler -WorkingDirectory $EditionRoot -ArgumentList @(
    '/nologo',
    '/target:winexe',
    '/optimize+',
    '/platform:x64',
    "/out:$SetupPath",
    "/resource:$PayloadZip,QuLista.Payload.zip",
    '/reference:System.dll',
    '/reference:System.Core.dll',
    '/reference:System.Windows.Forms.dll',
    '/reference:System.IO.Compression.dll',
    '/reference:System.IO.Compression.FileSystem.dll',
    $GeneratedInstallerSource
  )

  [pscustomobject]@{
    ProductId = $ProductId
    Source = [IO.Path]::GetFullPath($Source)
    Application = $ApplicationPath
    Setup = $SetupPath
    ApplicationBytes = (Get-Item -LiteralPath $ApplicationPath).Length
    SetupBytes = (Get-Item -LiteralPath $SetupPath).Length
    ApplicationSha256 = (Get-FileHash -Algorithm SHA256 -LiteralPath $ApplicationPath).Hash
    SetupSha256 = (Get-FileHash -Algorithm SHA256 -LiteralPath $SetupPath).Hash
    Packager = "@yao-pkg/pkg@$PkgVersion"
    RuntimeTarget = "$Target ($actualRuntimeVersion)"
    BetterSqliteAddonSha256 = $betterSqliteAddonSha256
    SourceServerSha256 = (Get-FileHash -Algorithm SHA256 -LiteralPath (Join-Path $Source 'server.js')).Hash
    SourceAppSha256 = (Get-FileHash -Algorithm SHA256 -LiteralPath (Join-Path $Source 'app.js')).Hash
  }
}

Add-Type -AssemblyName System.IO.Compression.FileSystem
$results = @(
  Build-Edition -Source $Qlist2Source -ProductId 'QLS-2' -DisplayName 'QuLISTA QLS-2' -AssemblyVersion '2.0.0.0'
  Build-Edition -Source $Qlist3Source -ProductId 'QLS-3' -DisplayName 'QuLISTA QLS-3' -AssemblyVersion '3.0.0.0'
)

$manifestPath = Join-Path $OutputDirectory 'build-manifest.json'
Write-Utf8NoBom -Path $manifestPath -Content ($results | ConvertTo-Json -Depth 5)
$results | Format-Table ProductId, Source, ApplicationBytes, SetupBytes, Setup -AutoSize
Write-Host "Manifest: $manifestPath"
