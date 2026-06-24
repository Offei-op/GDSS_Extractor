$ErrorActionPreference = "Stop"

$AppDir = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location $AppDir

$env:GDSS_HOST = "0.0.0.0"
$env:GDSS_PORT = "8765"
$AppUrl = "http://127.0.0.1:$env:GDSS_PORT"
$ExpectedVersion = "2026.06.24"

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

$existing = Get-NetTCPConnection -LocalPort ([int]$env:GDSS_PORT) -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1
if ($existing) {
    $health = $null
    try { $health = Invoke-RestMethod -Uri "$AppUrl/api/health" -TimeoutSec 2 } catch {}
    if (-not $health -or $health.app -ne "gdss-product-extractor" -or $health.version -ne $ExpectedVersion) {
        $processInfo = Get-CimInstance Win32_Process -Filter "ProcessId = $($existing.OwningProcess)" -ErrorAction SilentlyContinue
        if ($processInfo -and $processInfo.CommandLine -match "server\.py") {
            Write-Host "Restarting an outdated GDSS server..." -ForegroundColor Yellow
            Stop-Process -Id $existing.OwningProcess -Force
            Get-CimInstance Win32_Process -Filter "Name = 'cloudflared.exe'" -ErrorAction SilentlyContinue |
                Where-Object { $_.CommandLine -match "127\.0\.0\.1:8766" } |
                ForEach-Object { Stop-Process -Id $_.ProcessId -Force }
            Start-Sleep -Milliseconds 700
            $existing = $null
        } else {
            Write-Host "Port $env:GDSS_PORT is occupied by another application." -ForegroundColor Red
            Read-Host "Press Enter to exit"
            exit 1
        }
    }
}
if (-not $existing) {
    Start-Process -FilePath $Python -ArgumentList "server.py" -WorkingDirectory $AppDir -WindowStyle Hidden
}

for ($i = 0; $i -lt 30; $i++) {
    try {
        $health = Invoke-RestMethod -Uri "$AppUrl/api/health" -TimeoutSec 1
        if ($health.version -ne $ExpectedVersion) { throw "Outdated server still running" }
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
