$ErrorActionPreference = "Stop"

Write-Host "GDSS Secure Phone Setup" -ForegroundColor Cyan

$Cloudflared = Get-Command cloudflared -ErrorAction SilentlyContinue
$InstalledPath = Join-Path ${env:ProgramFiles(x86)} "cloudflared\cloudflared.exe"
if ($Cloudflared -or (Test-Path $InstalledPath)) {
    $Location = if ($Cloudflared) { $Cloudflared.Source } else { $InstalledPath }
    Write-Host "Cloudflared is already installed: $Location" -ForegroundColor Green
    exit 0
}

$WingetCommand = Get-Command winget -ErrorAction SilentlyContinue
$WingetExe = if ($WingetCommand) { $WingetCommand.Source } else { "" }
if (-not $WingetExe) {
    $WingetPath = Join-Path $env:LOCALAPPDATA "Microsoft\WindowsApps\winget.exe"
    if (Test-Path $WingetPath) { $WingetExe = $WingetPath }
}

if (-not $WingetExe) {
    Write-Host "Windows Package Manager (winget) was not found." -ForegroundColor Red
    Write-Host "Install cloudflared manually, then restart GDSS Extractor."
    Read-Host "Press Enter to exit"
    exit 1
}

Write-Host "Installing Cloudflare Tunnel..." -ForegroundColor Cyan
& $WingetExe install --id Cloudflare.cloudflared --exact --accept-source-agreements --accept-package-agreements
if ($LASTEXITCODE -ne 0) {
    Write-Host "Cloudflared installation failed." -ForegroundColor Red
    Read-Host "Press Enter to exit"
    exit $LASTEXITCODE
}

Write-Host "Cloudflared installed successfully." -ForegroundColor Green
Write-Host "Restart GDSS Extractor, then press 'Start HTTPS Camera Link'." -ForegroundColor Cyan
Read-Host "Press Enter to close"
