$ErrorActionPreference = "Stop"

$AppDir = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location $AppDir

function Find-Python {
    if (Test-Path (Join-Path $AppDir ".venv\Scripts\python.exe")) {
        return Join-Path $AppDir ".venv\Scripts\python.exe"
    }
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

Write-Host "GDSS Local Pipeline Setup"

$Python = Find-Python
if (-not $Python) {
    throw "Python was not found. Install Python 3.10+ first."
}

if (-not (Test-Path ".venv")) {
    Write-Host "Creating .venv..."
    & $Python -m venv .venv
}

$VenvPython = Join-Path $AppDir ".venv\Scripts\python.exe"
Write-Host "Installing local Python dependencies..."
& $VenvPython -m pip install --upgrade pip setuptools wheel
& $VenvPython -m pip install -r requirements.txt
& $VenvPython -m pip install -r requirements-local.txt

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
