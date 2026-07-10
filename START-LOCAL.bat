@echo off
cd /d "%~dp0"
if not exist "data\logs" mkdir "data\logs"
set "STARTUP_LOG=%~dp0data\logs\startup-local.log"
set "PORT=3000"
echo.
echo ================================================
echo   QuLISTA - Local Mode (no firewall needed)
echo   Do NOT close this window!
echo ================================================
echo.
echo ================================================ >> "%STARTUP_LOG%"
echo QuLISTA local startup >> "%STARTUP_LOG%"
echo Date: %DATE% %TIME% >> "%STARTUP_LOG%"
echo Folder: %CD% >> "%STARTUP_LOG%"
echo Intended URL: http://127.0.0.1:%PORT% >> "%STARTUP_LOG%"
echo Forced PORT: %PORT% >> "%STARTUP_LOG%"
echo ================================================ >> "%STARTUP_LOG%"

set "NODE_EXE=%~dp0node\node.exe"
if not exist "%NODE_EXE%" (
  echo Bundled node.exe not found, trying system node... >> "%STARTUP_LOG%"
  where node >nul 2>nul
  if errorlevel 1 (
    echo Node.js not found.
    echo Run QuLISTA-portable\START-LOCAL.bat or install Node.js.
    echo ERROR: Node.js not found. >> "%STARTUP_LOG%"
    echo.
    pause
    exit /b 1
  )
  set "NODE_EXE=node"
)

echo If port %PORT% is already busy, run STOP.bat from QuLISTA-portable first.
echo Starting server...
echo Browser URL: http://127.0.0.1:%PORT%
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

"%NODE_EXE%" server.js --local >> "%STARTUP_LOG%" 2>&1
set "EXIT_CODE=%ERRORLEVEL%"
echo.
echo Server stopped.
echo Server stopped with exit code %EXIT_CODE%. >> "%STARTUP_LOG%"
echo Startup log: %STARTUP_LOG%
pause
exit /b %EXIT_CODE%
