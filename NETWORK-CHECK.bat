@echo off
setlocal
cd /d "%~dp0"
chcp 65001 >nul

set "CHECK_SCRIPT=%~dp0tools\network-check.ps1"
set "REPORT_FILE=%~dp0network-check-report.txt"

if not exist "%CHECK_SCRIPT%" (
  echo ERROR: Network check helper is missing.
  pause
  exit /b 1
)

echo Checking QuLISTA network settings...
echo This utility is read-only and does not change firewall settings.
echo.

powershell -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "%CHECK_SCRIPT%" -Port 3000 -OutputPath "%REPORT_FILE%" -OpenReport
if errorlevel 1 (
  echo.
  echo ERROR: Network check failed.
  pause
  exit /b 2
)

echo.
echo Report saved: %REPORT_FILE%
echo Send this report to support if another computer still cannot connect.
pause
exit /b 0
