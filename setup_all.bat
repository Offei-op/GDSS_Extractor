@echo off
setlocal
cd /d "%~dp0"

powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0setup_all.ps1"

echo.
echo Setup finished. If there were warnings, read them above.
pause
