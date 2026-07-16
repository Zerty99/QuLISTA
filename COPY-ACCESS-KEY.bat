@echo off
setlocal
cd /d "%~dp0"

set "KEY_SCRIPT=%~dp0tools\network-access-key.ps1"
set "KEY_FILE=%~dp0data\.network-access-key.dpapi"

if not exist "%KEY_SCRIPT%" (
  echo ERROR: The QuLISTA key helper is missing.
  pause
  exit /b 1
)

if not exist "%KEY_FILE%" (
  echo The protected access key does not exist yet.
  echo Start QuLISTA with START.bat first, then run this file again.
  pause
  exit /b 2
)

powershell -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "%KEY_SCRIPT%" -Path "%KEY_FILE%" -CopyToClipboard >nul
if errorlevel 1 (
  echo ERROR: Windows could not unlock the protected access key for this user.
  pause
  exit /b 3
)

echo QuLISTA access key copied to the Windows clipboard.
echo Paste it only for an authorized computer on the local network.
pause
exit /b 0
