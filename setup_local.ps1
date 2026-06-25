param(
    [ValidateSet("cpu", "gpu", "external")]
    [string]$Profile = "cpu",
    [string]$ExternalPython = ""
)

$ErrorActionPreference = "Stop"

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
    return $null
}

function Find-Local-Python {
    param([string]$Profile)
    $versions = if ($Profile -eq "gpu") { @("Python312", "Python311", "Python310") } else { @("Python313", "Python312", "Python311", "Python310") }
    foreach ($version in $versions) {
        $candidate = Join-Path $env:LOCALAPPDATA "Programs\Python\$version\python.exe"
        if (Test-Path $candidate) { return $candidate }
    }
    if ($Profile -eq "gpu") { return $null }
    return Find-Python
}

function Get-Python-Version {
    param([string]$PythonExe)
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

function Reset-Venv {
    $venv = Join-Path $AppDir ".venv"
    if (Test-Path $venv) {
        $resolved = (Resolve-Path $venv).Path
        if ($resolved -ne (Join-Path $AppDir ".venv")) {
            throw "Refusing to remove unexpected virtual environment path: $resolved"
        }
        Write-Host "Removing existing .venv so the selected runtime can be installed cleanly..."
        Remove-Item -LiteralPath $resolved -Recurse -Force
    }
}

Write-Host "GDSS Local Pipeline Setup"
Write-Host "Selected Paddle profile: $Profile"

if ($Profile -eq "external") {
    if (-not $ExternalPython -or -not (Test-Path $ExternalPython)) {
        throw "External Python path was not found: $ExternalPython"
    }
    Write-Host "Using existing Python for OCR: $ExternalPython"
    & $ExternalPython -c "import importlib.util; real=importlib.util.find_spec; importlib.util.find_spec=lambda name,*a,**k: None if name == 'torch' or name.startswith('torch.') else real(name,*a,**k); import paddle; from paddleocr import PaddleOCR; paddle.set_device('gpu:0'); print('external PaddleOCR OK', paddle.__version__)"
    if ($LASTEXITCODE -ne 0) {
        throw "External Python could not initialize PaddleOCR on gpu:0."
    }
    Write-JsonNoBom -Path (Join-Path $AppDir "local_runtime.json") -Data @{ profile = "external"; python = $ExternalPython }
    Write-Host "External Python runtime saved. Main app dependencies are unchanged."
    exit 0
}

$Python = Find-Local-Python -Profile $Profile
if (-not $Python) {
    if ($Profile -eq "gpu") {
        throw "GPU Paddle needs Python 3.10, 3.11, or 3.12. Install Python 3.12, then click Install Local Pipeline again."
    }
    throw "Python was not found. Install Python 3.10+ first."
}

$BaseVersion = Get-Python-Version $Python
Write-Host "Using base Python: $Python ($BaseVersion)"

if ($Profile -eq "gpu" -and $BaseVersion -notin @("3.10", "3.11", "3.12")) {
    throw "GPU Paddle does not support Python $BaseVersion. Install Python 3.12, then click Install Local Pipeline again."
}

if (Test-Path (Join-Path $AppDir ".venv\Scripts\python.exe")) {
    $CurrentVenvPython = Join-Path $AppDir ".venv\Scripts\python.exe"
    $CurrentVersion = Get-Python-Version $CurrentVenvPython
    if ($Profile -eq "gpu" -and $CurrentVersion -notin @("3.10", "3.11", "3.12")) {
        Reset-Venv
    }
}

if (-not (Test-Path ".venv")) {
    Write-Host "Creating .venv..."
    & $Python -m venv .venv
}

$VenvPython = Join-Path $AppDir ".venv\Scripts\python.exe"
Write-Host "Installing local Python dependencies..."
& $VenvPython -m pip install --upgrade pip setuptools wheel
& $VenvPython -m pip install -r requirements.txt
Write-Host "Removing conflicting Paddle runtimes..."
& $VenvPython -m pip uninstall -y paddlepaddle paddlepaddle-gpu
$LocalRequirements = if ($Profile -eq "gpu") { "requirements-local-gpu.txt" } else { "requirements-local.txt" }
Write-Host "Installing $LocalRequirements..."
& $VenvPython -m pip install -r $LocalRequirements
Write-JsonNoBom -Path (Join-Path $AppDir "local_runtime.json") -Data @{ profile = $Profile }

Write-Host "Checking Ollama..."
$Ollama = Get-Command ollama -ErrorAction SilentlyContinue
if (-not $Ollama) {
    $Winget = Get-Command winget -ErrorAction SilentlyContinue
    if ($Winget) {
        Write-Host "Installing Ollama via winget..."
        winget install --id Ollama.Ollama -e
    } else {
        throw "Ollama is missing and winget is unavailable. Install Ollama manually."
    }
}

$Modelfile = Join-Path $AppDir "models\Modelfile"
if (Test-Path $Modelfile) {
    Write-Host "Creating Ollama model mymodel..."
    Push-Location (Join-Path $AppDir "models")
    ollama create mymodel -f Modelfile
    Pop-Location
} else {
    Write-Host "models\Modelfile not found. Skipping model creation."
}

Write-Host "Local Pipeline setup finished."
