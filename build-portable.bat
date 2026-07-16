@echo off
setlocal enabledelayedexpansion

echo.
echo ================================================
echo   QuLISTA - Build Portable Package
echo   (Node.js + Express + all files)
echo ================================================
echo.

set "NODE_VERSION=v20.18.0"
set "NODE_TARGET=20.18.0"
set "NODE_ZIP=node-%NODE_VERSION%-win-x64.zip"
set "NODE_URL=https://nodejs.org/dist/%NODE_VERSION%/%NODE_ZIP%"
set "NODE_FOLDER=node-%NODE_VERSION%-win-x64"
set "OUTPUT_DIR=%~dp0QuLISTA-portable"
set "TEMP_DIR=%~dp0_portable_temp"

:: ============================================
:: Step 1: Clean up previous build
:: ============================================
if exist "%OUTPUT_DIR%" (
  echo [1/5] Removing previous build...
  rmdir /s /q "%OUTPUT_DIR%"
)
if exist "%TEMP_DIR%" (
  rmdir /s /q "%TEMP_DIR%"
)
mkdir "%OUTPUT_DIR%"
mkdir "%TEMP_DIR%"

:: ============================================
:: Step 2: Download portable Node.js
:: ============================================
echo [2/5] Downloading Node.js %NODE_VERSION% portable...
echo       URL: %NODE_URL%
echo.

if exist "%TEMP_DIR%\%NODE_ZIP%" (
  echo       File already exists, skipping download.
) else (
  powershell -Command "[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12; Invoke-WebRequest -Uri '%NODE_URL%' -OutFile '%TEMP_DIR%\%NODE_ZIP%' -UseBasicParsing"
  if errorlevel 1 (
    echo [ERROR] Failed to download Node.js!
    echo Download manually: %NODE_URL%
    echo and place in %TEMP_DIR%\%NODE_ZIP%
    pause
    exit /b 1
  )
)

:: ============================================
:: Step 3: Extract the matching Node runtime for native dependencies
:: ============================================
echo [3/5] Extracting Node.js build runtime...
mkdir "%OUTPUT_DIR%\node"

powershell -Command "Add-Type -AssemblyName System.IO.Compression.FileSystem; [System.IO.Compression.ZipFile]::ExtractToDirectory('%TEMP_DIR%\%NODE_ZIP%', '%TEMP_DIR%\node-runtime')"

if not exist "%TEMP_DIR%\node-runtime\%NODE_FOLDER%\node.exe" (
  echo [ERROR] Node.js runtime not found in archive!
  pause
  exit /b 1
)

copy "%TEMP_DIR%\node-runtime\%NODE_FOLDER%\node.exe" "%OUTPUT_DIR%\node\node.exe" >nul

if not exist "%OUTPUT_DIR%\node\node.exe" (
  echo [ERROR] node.exe not found in archive!
  pause
  exit /b 1
)

echo       node.exe extracted OK.

:: ============================================
:: Step 4: Copy project files
:: ============================================
echo [4/5] Copying project files...

copy "%~dp0server.js"          "%OUTPUT_DIR%\" >nul
copy "%~dp0assignment-fsk.js"  "%OUTPUT_DIR%\" >nul
copy "%~dp0parking-data.js"    "%OUTPUT_DIR%\" >nul
copy "%~dp0blocked-status.js"  "%OUTPUT_DIR%\" >nul
copy "%~dp0history-store.js"   "%OUTPUT_DIR%\" >nul
copy "%~dp0missing-skus.js"    "%OUTPUT_DIR%\" >nul
copy "%~dp0quadrant-lifecycle.js" "%OUTPUT_DIR%\" >nul
copy "%~dp0app.js"             "%OUTPUT_DIR%\" >nul
copy "%~dp0index.html"         "%OUTPUT_DIR%\" >nul
copy "%~dp0style.css"          "%OUTPUT_DIR%\" >nul
copy "%~dp0COPY-ACCESS-KEY.bat" "%OUTPUT_DIR%\" >nul
copy "%~dp0NETWORK-CHECK.bat"   "%OUTPUT_DIR%\" >nul
copy "%~dp0package.json"       "%OUTPUT_DIR%\" >nul
if exist "%~dp0package-lock.json" copy "%~dp0package-lock.json" "%OUTPUT_DIR%\" >nul

if not exist "%OUTPUT_DIR%\_docs" mkdir "%OUTPUT_DIR%\_docs"
if exist "%~dp0_docs\INSTRUCTIONS.md"    copy "%~dp0_docs\INSTRUCTIONS.md"    "%OUTPUT_DIR%\_docs\" >nul
if exist "%~dp0_docs\WORK_TEST_INSTRUCTIONS.md" copy "%~dp0_docs\WORK_TEST_INSTRUCTIONS.md" "%OUTPUT_DIR%\_docs\" >nul

echo       Installing production dependencies...
set "PATH=%TEMP_DIR%\node-runtime\%NODE_FOLDER%;%PATH%"
set "npm_config_runtime=node"
set "npm_config_target=%NODE_TARGET%"
set "npm_config_arch=x64"
call "%TEMP_DIR%\node-runtime\%NODE_FOLDER%\npm.cmd" ci --omit=dev --prefix "%OUTPUT_DIR%"
if errorlevel 1 (
  echo [ERROR] Failed to install production dependencies.
  pause
  exit /b 1
)

echo       Verifying SQLite with bundled node.exe...
pushd "%OUTPUT_DIR%"
"node\node.exe" -e "const Database=require('better-sqlite3'); const db=new Database(':memory:'); db.exec('CREATE TABLE smoke (id INTEGER)'); db.close();"
set "SQLITE_CHECK=!ERRORLEVEL!"
popd
if not "!SQLITE_CHECK!"=="0" (
  echo [ERROR] SQLite native module is incompatible with bundled Node.js.
  pause
  exit /b 1
)

echo       Copying js...
if not exist "%OUTPUT_DIR%\js" mkdir "%OUTPUT_DIR%\js"
xcopy "%~dp0js" "%OUTPUT_DIR%\js\" /s /e /q /y >nul

echo       Copying SISU capture extension...
if exist "%~dp0tools\sisu-capture-extension" (
  if not exist "%OUTPUT_DIR%\tools\sisu-capture-extension" mkdir "%OUTPUT_DIR%\tools\sisu-capture-extension"
  xcopy "%~dp0tools\sisu-capture-extension" "%OUTPUT_DIR%\tools\sisu-capture-extension\" /s /e /q /y >nul
)
if exist "%~dp0tools\network-access-key.ps1" copy "%~dp0tools\network-access-key.ps1" "%OUTPUT_DIR%\tools\" >nul
if exist "%~dp0tools\network-check.ps1" copy "%~dp0tools\network-check.ps1" "%OUTPUT_DIR%\tools\" >nul

if not exist "%OUTPUT_DIR%\data" mkdir "%OUTPUT_DIR%\data"
if not exist "%OUTPUT_DIR%\data\logs" mkdir "%OUTPUT_DIR%\data\logs"
echo       Data folder is created empty; live data is not copied into releases.

echo       Auditing required portable files...
for %%f in (server.js app.js index.html style.css assignment-fsk.js parking-data.js blocked-status.js history-store.js missing-skus.js quadrant-lifecycle.js COPY-ACCESS-KEY.bat NETWORK-CHECK.bat package.json tools\network-access-key.ps1 tools\network-check.ps1 node\node.exe node_modules\express\package.json node_modules\better-sqlite3\package.json) do (
  if not exist "%OUTPUT_DIR%\%%f" (
    echo [ERROR] Required portable file is missing: %%f
    pause
    exit /b 1
  )
)

:: ============================================
:: Step 5: Create launchers
:: ============================================
echo [5/5] Creating launchers...

> "%OUTPUT_DIR%\START.bat" (
  echo @echo off
  echo cd /d "%%~dp0"
  echo echo.
  echo echo ================================================
  echo echo   QuLISTA - Network Mode
  echo echo   Do NOT close this window!
  echo echo ================================================
  echo echo.
  echo set "NODE_EXE=%%~dp0node\node.exe"
  echo if not exist "%%NODE_EXE%%" ^(
  echo   where node ^>nul 2^>nul
  echo   if errorlevel 1 ^(
  echo     echo Node.js not found.
  echo     echo Use the bundled QuLISTA-portable folder or install Node.js.
  echo     echo.
  echo     pause
  echo     exit /b 1
  echo   ^)
  echo   set "NODE_EXE=node"
  echo ^)
  echo echo If port 3000 is already busy, run STOP.bat first.
  echo echo Starting server...
  echo.
  echo "%%NODE_EXE%%" server.js
  echo echo.
  echo echo Server stopped.
  echo pause
)

if exist "%~dp0START.bat" (
  copy "%~dp0START.bat" "%OUTPUT_DIR%\START.bat" >nul
)

if exist "%~dp0START-LOCAL.bat" (
  copy "%~dp0START-LOCAL.bat" "%OUTPUT_DIR%\START-LOCAL.bat" >nul
) else (
  copy "%OUTPUT_DIR%\START.bat" "%OUTPUT_DIR%\START-LOCAL.bat" >nul
)

if exist "%~dp0START-DIAGNOSTIC.bat" (
  copy "%~dp0START-DIAGNOSTIC.bat" "%OUTPUT_DIR%\START-DIAGNOSTIC.bat" >nul
)

> "%OUTPUT_DIR%\STOP.bat" (
  echo @echo off
  echo echo Stopping QuLISTA server...
  echo set "QULISTA_ROOT=%%~dp0"
  echo powershell -NoProfile -ExecutionPolicy Bypass -Command "$root = [IO.Path]::GetFullPath($env:QULISTA_ROOT); $procs = Get-CimInstance Win32_Process ^| Where-Object { $_.ExecutablePath -and $_.CommandLine -match 'server\.js' -and [IO.Path]::GetFullPath($_.ExecutablePath).StartsWith($root, [StringComparison]::OrdinalIgnoreCase) }; foreach ($p in $procs) { Write-Host ('Stopping QuLISTA process ' + $p.ProcessId); Stop-Process -Id $p.ProcessId -Force }"
  echo echo Done.
  echo timeout /t 2 /nobreak ^>nul
)

:: ============================================
:: Clean up temp
:: ============================================
echo.
echo Cleaning temp files...
rmdir /s /q "%TEMP_DIR%" 2>nul

:: ============================================
:: Summary
:: ============================================
echo.
echo ================================================
echo   BUILD COMPLETE!
echo ================================================
echo.
echo   Output: QuLISTA-portable\
echo.
echo   Next steps:
echo   1. For a new install, copy QuLISTA-portable to the target PC.
echo      For an upgrade, STOP QuLISTA and back up the complete existing data folder
echo      including qulista.db-wal and qulista.db-shm before replacing program files.
echo      Do not overwrite the target data folder with this empty release folder.
echo   2. On target PC, double-click START-LOCAL.bat for this PC only
echo      or START.bat to share over the local network
echo   3. Open browser at the URL shown in console
echo.
echo   Files:
echo     START-LOCAL.bat - start local-only server
echo     START.bat       - start network server
echo     COPY-ACCESS-KEY.bat - copy the network key to the clipboard
echo     NETWORK-CHECK.bat - create a read-only network diagnostics report
echo     STOP.bat   - stop server
echo     data\      - persistent data storage
echo.
echo ================================================
echo.
if not defined QULISTA_BUILD_NONINTERACTIVE pause
