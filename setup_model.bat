@echo off
setlocal
cd /d "%~dp0"

if not exist "models\Modelfile" (
  echo Missing models\Modelfile.
  echo Put your GGUF and Modelfile inside the models folder first.
  pause
  exit /b 1
)

where ollama >nul 2>nul
if %ERRORLEVEL% NEQ 0 (
  echo Ollama was not found. Install Ollama, then run this file again.
  pause
  exit /b 1
)

cd models
ollama create mymodel -f Modelfile
pause
