$ErrorActionPreference = "Stop"

Write-Host ""
Write-Host "GDSS Extractor Setup" -ForegroundColor Cyan
Write-Host "Choose a lightweight API-only setup or the full Local Pipeline setup." -ForegroundColor Gray
Write-Host ""

$AppDir = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location $AppDir

function Find-Python {
    $candidates = @(
        "$env:LOCALAPPDATA\Programs\Python\Python313\python.exe",
        "$env:LOCALAPPDATA\Programs\Python\Python312\python.exe",
        "$env:LOCALAPPDATA\Programs\Python\Python311\python.exe",
        "$env:LOCALAPPDATA\Programs\Python\Python310\python.exe"
    )
    foreach ($candidate in $candidates) {
        if (Test-Path $candidate) { return $candidate }
    }
    $cmd = Get-Command python -ErrorAction SilentlyContinue
    if ($cmd) { return $cmd.Source }
    $py = Get-Command py -ErrorAction SilentlyContinue
    if ($py) { return "py" }
    return $null
}

function Format-Size($bytes) {
    if ($bytes -ge 1GB) { return "{0:N2} GB" -f ($bytes / 1GB) }
    if ($bytes -ge 1MB) { return "{0:N0} MB" -f ($bytes / 1MB) }
    return "$bytes bytes"
}

function Get-Model-Size {
    $modelFiles = Get-ChildItem -Path (Join-Path $AppDir "models") -Filter "*.gguf" -ErrorAction SilentlyContinue
    if (-not $modelFiles) { return "not included yet" }
    $total = ($modelFiles | Measure-Object -Property Length -Sum).Sum
    return Format-Size $total
}

$ModelSize = Get-Model-Size

Write-Host "Setup options:" -ForegroundColor Cyan
Write-Host ""
Write-Host "1. API Vision only (recommended for most users)" -ForegroundColor Green
Write-Host "   Installs: Python app dependencies for the web UI, Gemini API mode, QR/phone capture."
Write-Host "   Approx download: 80-180 MB depending on existing Python/pip cache."
Write-Host "   Does not install: PaddleOCR, PaddlePaddle, Ollama, local model."
Write-Host ""
Write-Host "2. Full setup: API Vision + Local Pipeline" -ForegroundColor Yellow
Write-Host "   Installs: API mode + PaddleOCR/PaddlePaddle + pyzbar + Ollama check/install + local model setup."
Write-Host "   Approx Python download: 700 MB - 1.5 GB."
Write-Host "   Packaged GGUF model size: $ModelSize."
Write-Host "   Additional Ollama/Paddle caches may use several GB after first local run."
Write-Host ""
$Choice = Read-Host "Choose setup option [1/2]"
if ($Choice -ne "2") {
    $InstallLocal = $false
    Write-Host "Selected: API Vision only." -ForegroundColor Green
} else {
    $InstallLocal = $true
    Write-Host "Selected: Full setup." -ForegroundColor Yellow
}

$Python = Find-Python
if (-not $Python) {
    Write-Host "Python was not found." -ForegroundColor Red
    Write-Host "Install Python 3.10+ from https://www.python.org/downloads/ and run setup_all.ps1 again."
    exit 1
}

Write-Host "Using Python: $Python" -ForegroundColor Green

if (-not (Test-Path ".venv")) {
    Write-Host "Creating local virtual environment..." -ForegroundColor Cyan
    if ($Python -eq "py") {
        py -3 -m venv .venv
    } else {
        & $Python -m venv .venv
    }
}

$VenvPython = Join-Path $AppDir ".venv\Scripts\python.exe"
if (-not (Test-Path $VenvPython)) {
    Write-Host "Virtual environment creation failed." -ForegroundColor Red
    exit 1
}

Write-Host "Upgrading pip..." -ForegroundColor Cyan
& $VenvPython -m pip install --upgrade pip setuptools wheel

Write-Host "Installing API/web dependencies..." -ForegroundColor Cyan
& $VenvPython -m pip install -r requirements.txt

if (-not $InstallLocal) {
    Write-Host ""
    Write-Host "Skipping Local Pipeline dependencies." -ForegroundColor Green
    Write-Host "You can run setup_all.bat again later and choose option 2."
    Write-Host ""
    Write-Host "Setup complete." -ForegroundColor Green
    Write-Host "Run the app with: run_windows.bat" -ForegroundColor Cyan
    exit 0
}

Write-Host "Installing Local Pipeline dependencies..." -ForegroundColor Cyan
& $VenvPython -m pip install -r requirements-local.txt

Write-Host ""
Write-Host "Checking Ollama..." -ForegroundColor Cyan
$Ollama = Get-Command ollama -ErrorAction SilentlyContinue
if (-not $Ollama) {
    $Winget = Get-Command winget -ErrorAction SilentlyContinue
    if ($Winget) {
        Write-Host "Ollama not found. Attempting install via winget..." -ForegroundColor Yellow
        winget install --id Ollama.Ollama -e
    } else {
        Write-Host "Ollama was not found, and winget is unavailable." -ForegroundColor Yellow
        Write-Host "Install Ollama manually from https://ollama.com/download for Local Pipeline mode."
    }
} else {
    Write-Host "Ollama found: $($Ollama.Source)" -ForegroundColor Green
}

Write-Host ""
Write-Host "Checking zbar/pyzbar barcode runtime..." -ForegroundColor Cyan
try {
    & $VenvPython -c "from pyzbar.pyzbar import decode; print('pyzbar ok')"
    Write-Host "pyzbar import OK." -ForegroundColor Green
} catch {
    Write-Host "pyzbar is installed but the zbar runtime may be missing." -ForegroundColor Yellow
    Write-Host "Barcode decoding may not work until zbar is installed or available on PATH."
}

Write-Host ""
Write-Host "Checking PaddleOCR import..." -ForegroundColor Cyan
try {
    & $VenvPython -c "from paddleocr import PaddleOCR; import paddle; print('paddleocr ok')"
    Write-Host "PaddleOCR import OK." -ForegroundColor Green
} catch {
    Write-Host "PaddleOCR import failed. API Vision will still work; Local Pipeline needs PaddleOCR." -ForegroundColor Yellow
    Write-Host $_.Exception.Message
}

Write-Host ""
Write-Host "Setting up packaged Ollama model if present..." -ForegroundColor Cyan
$Modelfile = Join-Path $AppDir "models\Modelfile"
if (Test-Path $Modelfile) {
    $Ollama = Get-Command ollama -ErrorAction SilentlyContinue
    if ($Ollama) {
        Push-Location (Join-Path $AppDir "models")
        ollama create mymodel -f Modelfile
        Pop-Location
    } else {
        Write-Host "Skipping model creation because Ollama is not available yet." -ForegroundColor Yellow
    }
} else {
    Write-Host "No models\Modelfile found. Put your GGUF + Modelfile there, then run setup_model.bat." -ForegroundColor Yellow
}

Write-Host ""
Write-Host "Setup complete." -ForegroundColor Green
Write-Host "Run the app with: run_windows.bat" -ForegroundColor Cyan
Write-Host ""
