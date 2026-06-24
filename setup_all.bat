@echo off
setlocal
cd /d "%~dp0"

powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0setup_all.ps1"
set "SETUP_EXIT=%ERRORLEVEL%"

echo.
if not "%SETUP_EXIT%"=="0" (
  echo Setup failed with exit code %SETUP_EXIT%. Read the messages above.
) else (
  echo Setup finished. If there were warnings, read them above.
)
pause
exit /b %SETUP_EXIT%
