@echo off
setlocal enabledelayedexpansion

echo.
echo ================================================
echo   QuLISTA - Build Portable Package
echo   (Node.js + Express + all files)
echo ================================================
echo.

set "NODE_VERSION=v20.18.0"
set "NODE_ZIP=node-%NODE_VERSION%-win-x64.zip"
set "NODE_URL=https://nodejs.org/dist/%NODE_VERSION%/%NODE_ZIP%"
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
:: Step 3: Extract only node.exe
:: ============================================
echo [3/5] Extracting node.exe...
mkdir "%OUTPUT_DIR%\node"

powershell -Command "Add-Type -AssemblyName System.IO.Compression.FileSystem; $zip = [System.IO.Compression.ZipFile]::OpenRead('%TEMP_DIR%\%NODE_ZIP%'); foreach ($entry in $zip.Entries) { if ($entry.Name -eq 'node.exe') { [System.IO.Compression.ZipFileExtensions]::ExtractToFile($entry, '%OUTPUT_DIR%\node\node.exe', $true); break } }; $zip.Dispose()"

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
copy "%~dp0blocked-status.js"  "%OUTPUT_DIR%\" >nul
copy "%~dp0app.js"             "%OUTPUT_DIR%\" >nul
copy "%~dp0index.html"         "%OUTPUT_DIR%\" >nul
copy "%~dp0style.css"          "%OUTPUT_DIR%\" >nul
copy "%~dp0package.json"       "%OUTPUT_DIR%\" >nul
if exist "%~dp0package-lock.json" copy "%~dp0package-lock.json" "%OUTPUT_DIR%\" >nul

if not exist "%OUTPUT_DIR%\_docs" mkdir "%OUTPUT_DIR%\_docs"
if exist "%~dp0_docs\INSTRUCTIONS.md"    copy "%~dp0_docs\INSTRUCTIONS.md"    "%OUTPUT_DIR%\_docs\" >nul
if exist "%~dp0_docs\WORK_TEST_INSTRUCTIONS.md" copy "%~dp0_docs\WORK_TEST_INSTRUCTIONS.md" "%OUTPUT_DIR%\_docs\" >nul

echo       Installing production dependencies...
where npm >nul 2>nul
if errorlevel 1 (
  echo [ERROR] npm is required to build the portable package.
  pause
  exit /b 1
)
call npm ci --omit=dev --ignore-scripts --prefix "%OUTPUT_DIR%"
if errorlevel 1 (
  echo [ERROR] Failed to install production dependencies.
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

if not exist "%OUTPUT_DIR%\data" mkdir "%OUTPUT_DIR%\data"
if not exist "%OUTPUT_DIR%\data\logs" mkdir "%OUTPUT_DIR%\data\logs"
echo       Data folder is created empty; live data is not copied into releases.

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
  echo powershell -NoProfile -ExecutionPolicy Bypass -Command "$procs = Get-CimInstance Win32_Process ^| Where-Object { $_.CommandLine -match 'server\.js' -and $_.CommandLine -match 'node' }; foreach ($p in $procs) { Write-Host ('Stopping QuLISTA process ' + $p.ProcessId); Stop-Process -Id $p.ProcessId -Force }"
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
echo   1. Copy QuLISTA-portable folder to target PC
echo      (USB drive or network share)
echo   2. On target PC, double-click START-LOCAL.bat for this PC only
echo      or START.bat to share over the local network
echo   3. Open browser at the URL shown in console
echo.
echo   Files:
echo     START-LOCAL.bat - start local-only server
echo     START.bat       - start network server
echo     STOP.bat   - stop server
echo     data\      - persistent data storage
echo.
echo ================================================
echo.
pause
