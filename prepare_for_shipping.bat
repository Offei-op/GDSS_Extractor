@echo off
setlocal
cd /d "%~dp0"

echo This will remove local runtime/private files from the package copy:
echo - config.json
echo - imdb.sqlite3
echo - __pycache__
echo - exported CSVs in downloads
echo - secure tunnel log
echo.
set /p CONFIRM=Type YES to continue: 
if /I not "%CONFIRM%"=="YES" (
  echo Cancelled.
  pause
  exit /b 0
)

if exist config.json del /f /q config.json
if exist imdb.sqlite3 del /f /q imdb.sqlite3
if exist __pycache__ rmdir /s /q __pycache__
if exist downloads del /f /q downloads\*.csv
if exist secure_tunnel.log del /f /q secure_tunnel.log

echo Package cleanup complete.
pause
