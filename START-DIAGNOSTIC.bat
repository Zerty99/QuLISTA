@echo off
setlocal
cd /d "%~dp0"

if not exist "data\logs" mkdir "data\logs"
set "LOG=%~dp0data\logs\startup-diagnostic.log"
set "NODE_EXE=%~dp0node\node.exe"
set "PORT=3000"
set "APP_URL=http://127.0.0.1:%PORT%"

echo ================================================ > "%LOG%"
echo QuLISTA startup diagnostic >> "%LOG%"
echo Date: %DATE% %TIME% >> "%LOG%"
echo Folder: %CD% >> "%LOG%"
echo Forced PORT: %PORT% >> "%LOG%"
echo ================================================ >> "%LOG%"
echo.
echo QuLISTA startup diagnostic
echo Log file:
echo %LOG%
echo.

echo [1/7] Checking files...
echo [1/7] Checking files... >> "%LOG%"
if not exist "server.js" echo MISSING server.js >> "%LOG%"
if not exist "app.js" echo MISSING app.js >> "%LOG%"
if not exist "index.html" echo MISSING index.html >> "%LOG%"
if not exist "package.json" echo MISSING package.json >> "%LOG%"
if not exist "history-store.js" echo MISSING history-store.js >> "%LOG%"
if not exist "quadrant-lifecycle.js" echo MISSING quadrant-lifecycle.js >> "%LOG%"
if not exist "parking-data.js" echo MISSING parking-data.js >> "%LOG%"
if not exist "blocked-status.js" echo MISSING blocked-status.js >> "%LOG%"
if not exist "node_modules\express" echo MISSING node_modules\express >> "%LOG%"
if not exist "node_modules\better-sqlite3" echo MISSING node_modules\better-sqlite3 >> "%LOG%"

echo [2/7] Checking Node...
echo [2/7] Checking Node... >> "%LOG%"
if not exist "%NODE_EXE%" (
  echo Bundled node.exe not found, trying system node... >> "%LOG%"
  where node >> "%LOG%" 2>&1
  if errorlevel 1 (
    echo ERROR: Node.js not found. >> "%LOG%"
    echo Node.js not found.
    pause
    exit /b 1
  )
  set "NODE_EXE=node"
)
"%NODE_EXE%" --version >> "%LOG%" 2>&1

echo [3/7] Syntax check...
echo [3/7] Syntax check... >> "%LOG%"
for %%f in (server.js app.js assignment-fsk.js parking-data.js blocked-status.js history-store.js quadrant-lifecycle.js tools\sisu-capture-extension\service-worker.js tools\sisu-capture-extension\popup.js tools\sisu-capture-extension\auth-bridge-utils.js tools\sisu-capture-extension\auth-bridge-content.js) do (
  if exist "%%f" (
    "%NODE_EXE%" --check "%%f" >> "%LOG%" 2>&1
    if errorlevel 1 (
      echo ERROR: %%f syntax check failed. See log.
      pause
      exit /b 1
    )
  )
)
"%NODE_EXE%" -e "const fs=require('fs');const Database=require('better-sqlite3');const p='data/diagnostic-sqlite.tmp';const db=new Database(p);db.exec('CREATE TABLE smoke(id INTEGER)');db.close();fs.rmSync(p,{force:true});fs.rmSync(p+'-wal',{force:true});fs.rmSync(p+'-shm',{force:true});" >> "%LOG%" 2>&1
if errorlevel 1 (
  echo ERROR: SQLite startup or data directory write check failed. See log.
  pause
  exit /b 1
)

echo [4/7] Checking port %PORT%...
echo [4/7] Checking port %PORT%... >> "%LOG%"
netstat -aon | findstr ":%PORT% " >> "%LOG%" 2>&1
for /f "tokens=5" %%p in ('netstat -aon ^| findstr ":%PORT% " ^| findstr "LISTENING"') do (
  echo Process using port %PORT% PID %%p: >> "%LOG%"
  tasklist /FI "PID eq %%p" >> "%LOG%" 2>&1
)
netstat -aon | findstr ":%PORT% " | findstr "LISTENING" >nul 2>nul
if not errorlevel 1 (
  echo [5/7] Port %PORT% is already busy, checking existing server health...
  echo [5/7] Port %PORT% is already busy, checking existing server health... >> "%LOG%"
  powershell -NoProfile -ExecutionPolicy Bypass -Command "try { $r = Invoke-WebRequest -UseBasicParsing -Uri '%APP_URL%/api/auth/status' -TimeoutSec 2; if ($r.StatusCode -eq 200) { exit 0 } else { exit 1 } } catch { exit 1 }" >> "%LOG%" 2>&1
  if not errorlevel 1 (
    echo [6/7] Existing QuLISTA server answered health check.
    echo [6/7] Existing QuLISTA server answered health check. >> "%LOG%"
    echo [7/7] Opening browser...
    echo [7/7] Opening browser... >> "%LOG%"
    start "" "%APP_URL%"
    echo.
    echo Existing server is working. If this was unexpected, close it with STOP.bat.
    echo Diagnostic log: %LOG%
    pause
    exit /b 0
  )
  echo [6/7] ERROR: port %PORT% is busy, but QuLISTA health check did not answer.
  echo [6/7] ERROR: port %PORT% is busy, but QuLISTA health check did not answer. >> "%LOG%"
  echo.
  echo Port %PORT% is busy, but QuLISTA did not answer health check.
  echo Send this log:
  echo %LOG%
  pause
  exit /b 2
)

echo [5/7] Starting server in background...
echo [5/7] Starting server in background... >> "%LOG%"
set "SERVER_LOG=%~dp0data\logs\startup-diagnostic-server.log"
start "QuLISTA diagnostic server" /min cmd /c ""%NODE_EXE%" server.js --local >> "%SERVER_LOG%" 2>&1"
echo Server stdout/stderr: %SERVER_LOG% >> "%LOG%"

echo [6/7] Waiting for server health...
echo [6/7] Waiting for server health... >> "%LOG%"
set "OK="
for /l %%i in (1,1,20) do (
  powershell -NoProfile -ExecutionPolicy Bypass -Command "try { $r = Invoke-WebRequest -UseBasicParsing -Uri '%APP_URL%/api/auth/status' -TimeoutSec 2; if ($r.StatusCode -eq 200) { exit 0 } else { exit 1 } } catch { exit 1 }" >> "%LOG%" 2>&1
  if not errorlevel 1 (
    set "OK=1"
    goto :server_ok
  )
  timeout /t 1 /nobreak >nul
)

:server_ok
if "%OK%"=="1" (
  echo [7/7] OK. Opening browser...
  echo [7/7] OK. Opening browser... >> "%LOG%"
  start "" "%APP_URL%"
  echo.
  echo Server started. Browser should open.
  echo If something still fails, send this log:
  echo %LOG%
) else (
  echo [7/7] ERROR: server did not answer health check.
  echo [7/7] ERROR: server did not answer health check. >> "%LOG%"
  echo.
  echo Server did not answer. Send this log:
  echo %LOG%
)

echo.
pause
