$ErrorActionPreference = "Stop"

$AppDir = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location $AppDir

$env:GDSS_HOST = "0.0.0.0"
$env:GDSS_PORT = "8765"
$AppUrl = "http://127.0.0.1:$env:GDSS_PORT"

$Python = $null
if (Test-Path (Join-Path $AppDir ".venv\Scripts\python.exe")) {
    $Python = Join-Path $AppDir ".venv\Scripts\python.exe"
} elseif (Get-Command python -ErrorAction SilentlyContinue) {
    $Python = "python"
} elseif (Test-Path "$env:LOCALAPPDATA\Programs\Python\Python313\python.exe") {
    $Python = "$env:LOCALAPPDATA\Programs\Python\Python313\python.exe"
}

if (-not $Python) {
    Write-Host "Python was not found. Install Python 3.10+ or run setup_all.bat first." -ForegroundColor Red
    Read-Host "Press Enter to exit"
    exit 1
}

Write-Host "Starting GDSS Product Extractor..." -ForegroundColor Cyan

$existing = Get-NetTCPConnection -LocalPort ([int]$env:GDSS_PORT) -State Listen -ErrorAction SilentlyContinue
if (-not $existing) {
    Start-Process -FilePath $Python -ArgumentList "server.py" -WorkingDirectory $AppDir -WindowStyle Hidden
}

for ($i = 0; $i -lt 30; $i++) {
    try {
        Invoke-RestMethod -Uri "$AppUrl/api/health" -TimeoutSec 1 | Out-Null
        Start-Process $AppUrl
        Write-Host "App opened: $AppUrl" -ForegroundColor Green
        Start-Sleep -Seconds 2
        exit 0
    } catch {
        Start-Sleep -Milliseconds 500
    }
}

Write-Host "Server did not respond at $AppUrl" -ForegroundColor Red
Write-Host "Try opening it manually after a few seconds."
Read-Host "Press Enter to exit"
exit 1
