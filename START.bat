@echo off
cd /d "%~dp0"
if not exist "data\logs" mkdir "data\logs"
set "STARTUP_LOG=%~dp0data\logs\startup-network.log"
set "PORT=3000"
echo.
echo ================================================
echo   QuLISTA - Network Mode
echo   Do NOT close this window!
echo ================================================
echo.
echo ================================================ >> "%STARTUP_LOG%"
echo QuLISTA network startup >> "%STARTUP_LOG%"
echo Date: %DATE% %TIME% >> "%STARTUP_LOG%"
echo Folder: %CD% >> "%STARTUP_LOG%"
echo Intended bind: 0.0.0.0:%PORT% >> "%STARTUP_LOG%"
echo Forced PORT: %PORT% >> "%STARTUP_LOG%"
echo ================================================ >> "%STARTUP_LOG%"

set "NODE_EXE=%~dp0node\node.exe"
if not exist "%NODE_EXE%" (
  echo Bundled node.exe not found, trying system node... >> "%STARTUP_LOG%"
  where node >nul 2>nul
  if errorlevel 1 (
    echo Node.js not found.
    echo Use the bundled QuLISTA-portable folder or install Node.js.
    echo ERROR: Node.js not found. >> "%STARTUP_LOG%"
    echo.
    pause
    exit /b 1
  )
  set "NODE_EXE=node"
)

echo If port %PORT% is already busy, run STOP.bat first.
echo Starting server...
echo Local URL: http://localhost:%PORT%
echo Network URL will be shown in the green banner after opening the app.
echo Share the access key separately with authorized users.
echo Node executable: %NODE_EXE% >> "%STARTUP_LOG%"
echo Node version: >> "%STARTUP_LOG%"
"%NODE_EXE%" --version >> "%STARTUP_LOG%" 2>&1
echo Existing listeners on port %PORT%: >> "%STARTUP_LOG%"
netstat -aon | findstr ":%PORT% " >> "%STARTUP_LOG%" 2>&1
for /f "tokens=5" %%p in ('netstat -aon ^| findstr ":%PORT% " ^| findstr "LISTENING"') do tasklist /FI "PID eq %%p" >> "%STARTUP_LOG%" 2>&1
netstat -aon | findstr ":%PORT% " | findstr "LISTENING" >nul 2>nul
if not errorlevel 1 (
  powershell -NoProfile -ExecutionPolicy Bypass -Command "try { $r = Invoke-WebRequest -UseBasicParsing -Uri 'http://127.0.0.1:%PORT%/api/auth/status' -TimeoutSec 2; if ($r.StatusCode -eq 200) { exit 0 } else { exit 1 } } catch { exit 1 }" >> "%STARTUP_LOG%" 2>&1
  if not errorlevel 1 (
    echo Existing QuLISTA server detected. Opening it...
    echo Existing QuLISTA server reused. >> "%STARTUP_LOG%"
    start "" "http://127.0.0.1:%PORT%"
    exit /b 0
  )
  echo ERROR: Port %PORT% is used by another application. >> "%STARTUP_LOG%"
  echo Port %PORT% is busy, but the listener is not QuLISTA.
  echo Startup log: %STARTUP_LOG%
  echo.
  pause
  exit /b 2
)

if not defined QULISTA_ACCESS_KEY (
  echo Loading the protected network access key...
  for /f "usebackq delims=" %%k in (`powershell -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "%~dp0tools\network-access-key.ps1" -Path "%~dp0data\.network-access-key.dpapi"`) do set "QULISTA_ACCESS_KEY=%%k"
)
if not defined QULISTA_ACCESS_KEY (
  echo ERROR: The protected network access key could not be loaded.
  pause
  exit /b 3
)
echo Network access key configured: yes >> "%STARTUP_LOG%"
echo.
echo The browser on this computer will sign in automatically.
echo To copy the key for another computer, run COPY-ACCESS-KEY.bat.
echo.

"%NODE_EXE%" server.js >> "%STARTUP_LOG%" 2>&1
set "EXIT_CODE=%ERRORLEVEL%"
echo.
echo Server stopped.
echo Server stopped with exit code %EXIT_CODE%. >> "%STARTUP_LOG%"
echo Startup log: %STARTUP_LOG%
pause
exit /b %EXIT_CODE%
