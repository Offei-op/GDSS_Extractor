$ErrorActionPreference = "Stop"

Write-Host ""
Write-Host "GDSS Extractor Setup" -ForegroundColor Cyan
Write-Host "Choose a lightweight API-only setup or the full Local Pipeline setup." -ForegroundColor Gray
Write-Host ""

$AppDir = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location $AppDir

function Find-Python {
    param([string[]]$Versions = @("Python313", "Python312", "Python311", "Python310"))
    $candidates = foreach ($version in $Versions) {
        "$env:LOCALAPPDATA\Programs\Python\$version\python.exe"
    }
    foreach ($candidate in $candidates) {
        if (Test-Path $candidate) { return $candidate }
    }
    $cmd = Get-Command python -ErrorAction SilentlyContinue
    if ($cmd) { return $cmd.Source }
    $py = Get-Command py -ErrorAction SilentlyContinue
    if ($py) { return "py" }
    return $null
}

function Get-Python-Version {
    param([string]$PythonExe)
    if ($PythonExe -eq "py") { return "" }
    try {
        $version = & $PythonExe -c "import sys; print(f'{sys.version_info.major}.{sys.version_info.minor}')"
        if ($LASTEXITCODE -eq 0) { return $version.Trim() }
    } catch {}
    return ""
}

function Write-JsonNoBom {
    param(
        [string]$Path,
        [object]$Data
    )
    $json = $Data | ConvertTo-Json
    $encoding = New-Object System.Text.UTF8Encoding($false)
    [System.IO.File]::WriteAllText($Path, $json, $encoding)
}

function New-DesktopShortcut {
    try {
        $desktop = [Environment]::GetFolderPath("Desktop")
        if (-not $desktop) {
            Write-Host "Desktop folder was not found; skipping desktop shortcut." -ForegroundColor Yellow
            return
        }
        $shortcutPath = Join-Path $desktop "GDSS Product Extractor.lnk"
        $runScript = Join-Path $AppDir "run_windows.ps1"
        $iconPath = Join-Path $AppDir "public\assets\gdss-logo.ico"
        $shell = New-Object -ComObject WScript.Shell
        $shortcut = $shell.CreateShortcut($shortcutPath)
        $shortcut.TargetPath = Join-Path $env:SystemRoot "System32\WindowsPowerShell\v1.0\powershell.exe"
        $shortcut.Arguments = "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$runScript`""
        $shortcut.WorkingDirectory = $AppDir
        if (Test-Path $iconPath) {
            $shortcut.IconLocation = "$iconPath,0"
        } else {
            $shortcut.IconLocation = "$(Join-Path $env:SystemRoot 'System32\imageres.dll'),15"
        }
        $shortcut.Description = "Launch GDSS Product Extractor"
        $shortcut.Save()
        Write-Host "Desktop shortcut created: $shortcutPath" -ForegroundColor Green
    } catch {
        Write-Host "Could not create desktop shortcut: $($_.Exception.Message)" -ForegroundColor Yellow
    }
}

function Reset-Venv {
    $venv = Join-Path $AppDir ".venv"
    if (Test-Path $venv) {
        $resolved = (Resolve-Path $venv).Path
        if ($resolved -ne (Join-Path $AppDir ".venv")) {
            throw "Refusing to remove unexpected virtual environment path: $resolved"
        }
        Write-Host "Removing existing .venv so the selected runtime can be installed cleanly..." -ForegroundColor Yellow
        Remove-Item -LiteralPath $resolved -Recurse -Force
    }
}

function Find-Winget {
    $cmd = Get-Command winget -ErrorAction SilentlyContinue
    if ($cmd) { return $cmd.Source }
    $fallback = Join-Path $env:LOCALAPPDATA "Microsoft\WindowsApps\winget.exe"
    if (Test-Path $fallback) { return $fallback }
    return $null
}

function Find-Cloudflared {
    $cmd = Get-Command cloudflared -ErrorAction SilentlyContinue
    if ($cmd) { return $cmd.Source }
    $candidates = @(
        (Join-Path ${env:ProgramFiles(x86)} "cloudflared\cloudflared.exe"),
        (Join-Path $env:ProgramFiles "cloudflared\cloudflared.exe"),
        (Join-Path $env:LOCALAPPDATA "Microsoft\WinGet\Links\cloudflared.exe")
    )
    foreach ($candidate in $candidates) {
        if (Test-Path $candidate) { return $candidate }
    }
    return $null
}

function Find-Ollama {
    $cmd = Get-Command ollama -ErrorAction SilentlyContinue
    if ($cmd) { return $cmd.Source }
    $fallback = Join-Path $env:LOCALAPPDATA "Programs\Ollama\ollama.exe"
    if (Test-Path $fallback) { return $fallback }
    return $null
}

function Ensure-Cloudflared {
    $Cloudflared = Find-Cloudflared
    if ($Cloudflared) {
        Write-Host "Cloudflare Tunnel found: $Cloudflared" -ForegroundColor Green
        return $true
    }

    $Winget = Find-Winget
    if (-not $Winget) {
        Write-Host "Cloudflared is missing and winget is unavailable." -ForegroundColor Yellow
        Write-Host "Run setup_secure_phone.bat after installing Windows Package Manager."
        return $false
    }

    Write-Host "Installing Cloudflare Tunnel for the HTTPS live-camera QR link..." -ForegroundColor Cyan
    & $Winget install --id Cloudflare.cloudflared --exact --silent --disable-interactivity --accept-source-agreements --accept-package-agreements | Out-Host
    $Cloudflared = Find-Cloudflared
    if ($Cloudflared) {
        Write-Host "Cloudflare Tunnel installed: $Cloudflared" -ForegroundColor Green
        return $true
    }

    Write-Host "Cloudflared installation could not be verified. Run setup_secure_phone.bat to repair it." -ForegroundColor Yellow
    return $false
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
Write-Host "   Installs: web UI, Gemini API mode, barcode scanning, QR capture, and HTTPS live-camera support."
Write-Host "   Approx download: 80-180 MB depending on existing Python/pip cache."
Write-Host "   Does not install: PaddleOCR, PaddlePaddle, Ollama, local model."
Write-Host ""
Write-Host "2. Full setup: API Vision + Local Pipeline" -ForegroundColor Yellow
Write-Host "   Installs: everything in option 1 + PaddleOCR/PaddlePaddle + Ollama + local model setup."
Write-Host "   Approx Python download: 700 MB - 1.5 GB."
Write-Host "   Packaged GGUF model size: $ModelSize."
Write-Host "   Additional Ollama/Paddle caches may use several GB after first local run."
Write-Host ""
$Choice = Read-Host "Choose setup option [1/2]"
if ($Choice -ne "2") {
    $InstallLocal = $false
    $LocalProfile = "cpu"
    Write-Host "Selected: API Vision only." -ForegroundColor Green
} else {
    $InstallLocal = $true
    Write-Host "Selected: Full setup." -ForegroundColor Yellow
    Write-Host ""
    Write-Host "Local Pipeline Paddle runtime:" -ForegroundColor Cyan
    Write-Host "1. CPU Paddle (portable default for most computers)"
    Write-Host "2. GPU Paddle (use only on NVIDIA/CUDA machines where Paddle GPU works)"
    $LocalChoice = Read-Host "Choose Paddle runtime [1/2]"
    if ($LocalChoice -eq "2") {
        $LocalProfile = "gpu"
        Write-Host "Selected: GPU Paddle runtime." -ForegroundColor Yellow
    } else {
        $LocalProfile = "cpu"
        Write-Host "Selected: CPU Paddle runtime." -ForegroundColor Green
    }
}

$PythonVersions = if ($InstallLocal -and $LocalProfile -eq "gpu") { @("Python312", "Python311", "Python310") } else { @("Python313", "Python312", "Python311", "Python310") }
$Python = Find-Python -Versions $PythonVersions
if (-not $Python) {
    Write-Host "Python was not found." -ForegroundColor Red
    if ($InstallLocal -and $LocalProfile -eq "gpu") {
        Write-Host "GPU Paddle needs Python 3.10, 3.11, or 3.12. Install Python 3.12 from https://www.python.org/downloads/ and run setup_all.bat again."
    } else {
        Write-Host "Install Python 3.10+ from https://www.python.org/downloads/ and run setup_all.ps1 again."
    }
    exit 1
}

Write-Host "Using Python: $Python" -ForegroundColor Green
$BaseVersion = Get-Python-Version $Python
if ($InstallLocal -and $LocalProfile -eq "gpu" -and $BaseVersion -notin @("3.10", "3.11", "3.12")) {
    Write-Host "GPU Paddle does not support Python $BaseVersion. Install Python 3.12 and run setup_all.bat again." -ForegroundColor Red
    exit 1
}

if (Test-Path (Join-Path $AppDir ".venv\Scripts\python.exe")) {
    $CurrentVenvPython = Join-Path $AppDir ".venv\Scripts\python.exe"
    $CurrentVersion = Get-Python-Version $CurrentVenvPython
    if ($InstallLocal -and $LocalProfile -eq "gpu" -and $CurrentVersion -notin @("3.10", "3.11", "3.12")) {
        Reset-Venv
    }
}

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
if ($LASTEXITCODE -ne 0) { throw "pip upgrade failed with exit code $LASTEXITCODE" }

Write-Host "Installing API/web dependencies..." -ForegroundColor Cyan
& $VenvPython -m pip install -r requirements.txt
if ($LASTEXITCODE -ne 0) { throw "API dependency installation failed with exit code $LASTEXITCODE" }

Write-Host ""
$SecurePhoneReady = Ensure-Cloudflared

Write-Host ""
Write-Host "Checking zbar/pyzbar barcode runtime..." -ForegroundColor Cyan
& $VenvPython -c "from PIL import Image; import cv2, numpy; from pyzbar.pyzbar import decode; print('API, image, QR, and barcode dependencies OK')"
if ($LASTEXITCODE -eq 0) {
    Write-Host "pyzbar import OK." -ForegroundColor Green
} else {
    Write-Host "pyzbar is installed but the zbar runtime may be missing." -ForegroundColor Yellow
    Write-Host "Image extraction will still work, but local barcode scanning needs zbar on PATH." -ForegroundColor Yellow
}

& $VenvPython -m py_compile server.py
if ($LASTEXITCODE -ne 0) { throw "Server validation failed with exit code $LASTEXITCODE" }

if (-not $InstallLocal) {
    New-DesktopShortcut
    Write-Host ""
    Write-Host "Skipping Local Pipeline dependencies." -ForegroundColor Green
    Write-Host "You can run setup_all.bat again later and choose option 2."
    Write-Host ""
    Write-Host "Setup complete." -ForegroundColor Green
    Write-Host "HTTPS live camera: $(if ($SecurePhoneReady) { 'ready' } else { 'needs setup_secure_phone.bat' })"
    Write-Host "Run the app with: run_windows.bat" -ForegroundColor Cyan
    exit 0
}

Write-Host "Installing Local Pipeline dependencies ($LocalProfile)..." -ForegroundColor Cyan
Write-Host "Removing conflicting Paddle runtimes..." -ForegroundColor Cyan
& $VenvPython -m pip uninstall -y paddlepaddle paddlepaddle-gpu
if ($LASTEXITCODE -ne 0) { Write-Host "Paddle uninstall reported a warning; continuing." -ForegroundColor Yellow }
$LocalRequirements = if ($LocalProfile -eq "gpu") { "requirements-local-gpu.txt" } else { "requirements-local.txt" }
& $VenvPython -m pip install -r $LocalRequirements
if ($LASTEXITCODE -ne 0) { throw "Local Pipeline dependency installation failed with exit code $LASTEXITCODE" }
Write-JsonNoBom -Path (Join-Path $AppDir "local_runtime.json") -Data @{ profile = $LocalProfile }

Write-Host ""
Write-Host "Checking Ollama..." -ForegroundColor Cyan
$Ollama = Find-Ollama
if (-not $Ollama) {
    $Winget = Find-Winget
    if ($Winget) {
        Write-Host "Ollama not found. Attempting install via winget..." -ForegroundColor Yellow
        & $Winget install --id Ollama.Ollama --exact --accept-source-agreements --accept-package-agreements
    } else {
        Write-Host "Ollama was not found, and winget is unavailable." -ForegroundColor Yellow
        Write-Host "Install Ollama manually from https://ollama.com/download for Local Pipeline mode."
    }
} else {
    Write-Host "Ollama found: $Ollama" -ForegroundColor Green
}

Write-Host ""
Write-Host "Checking PaddleOCR import..." -ForegroundColor Cyan
& $VenvPython -c "from paddleocr import PaddleOCR; import paddle; print('paddleocr ok')"
if ($LASTEXITCODE -eq 0) {
    Write-Host "PaddleOCR import OK." -ForegroundColor Green
} else {
    Write-Host "PaddleOCR import failed. API Vision will still work; Local Pipeline needs PaddleOCR." -ForegroundColor Yellow
}

Write-Host ""
Write-Host "Setting up packaged Ollama model if present..." -ForegroundColor Cyan
$Modelfile = Join-Path $AppDir "models\Modelfile"
if (Test-Path $Modelfile) {
    $Ollama = Find-Ollama
    if ($Ollama) {
        Push-Location (Join-Path $AppDir "models")
        & $Ollama create mymodel -f Modelfile
        Pop-Location
    } else {
        Write-Host "Skipping model creation because Ollama is not available yet." -ForegroundColor Yellow
    }
} else {
    Write-Host "No models\Modelfile found. Put your GGUF + Modelfile there, then run setup_model.bat." -ForegroundColor Yellow
}

Write-Host ""
Write-Host "Setup complete." -ForegroundColor Green
New-DesktopShortcut
Write-Host "HTTPS live camera: $(if ($SecurePhoneReady) { 'ready' } else { 'needs setup_secure_phone.bat' })"
Write-Host "Run the app with: run_windows.bat" -ForegroundColor Cyan
Write-Host ""
