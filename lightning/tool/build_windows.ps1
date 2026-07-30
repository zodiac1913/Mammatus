# ============================================================
# Lightning - Windows Build Script
# ============================================================
# Run this from the lightning/ directory on a Windows machine
# with Flutter installed.
#
# Usage:  powershell -ExecutionPolicy Bypass -File tool/build_windows.ps1
# ============================================================

$ErrorActionPreference = "Stop"

Write-Host "⚡ Building Lightning for Windows..." -ForegroundColor Yellow

# Ensure we're in the lightning project root
if (-not (Test-Path "pubspec.yaml")) {
    Write-Host "Error: Run this from the lightning/ directory" -ForegroundColor Red
    exit 1
}

# Clean previous builds
Write-Host "Cleaning previous build..." -ForegroundColor Cyan
flutter clean

# Get dependencies
Write-Host "Getting dependencies..." -ForegroundColor Cyan
flutter pub get

# Build release
Write-Host "Building Windows release..." -ForegroundColor Cyan
flutter build windows --release

# Check build succeeded
$buildDir = "build\windows\x64\runner\Release"
if (-not (Test-Path $buildDir)) {
    # Older Flutter versions use a different path
    $buildDir = "build\windows\runner\Release"
}

if (-not (Test-Path $buildDir)) {
    Write-Host "Error: Build output not found" -ForegroundColor Red
    exit 1
}

Write-Host "Build complete at: $buildDir" -ForegroundColor Green

# Create output directory
$outDir = "build\dist"
New-Item -ItemType Directory -Force -Path $outDir | Out-Null

# Create zip
$zipName = "lightning-windows.zip"
$zipPath = Join-Path $outDir $zipName

if (Test-Path $zipPath) { Remove-Item $zipPath }

Write-Host "Packaging into $zipName..." -ForegroundColor Cyan
Compress-Archive -Path "$buildDir\*" -DestinationPath $zipPath

$size = [math]::Round((Get-Item $zipPath).Length / 1MB, 1)
Write-Host ""
Write-Host "✓ Done! Package: $zipPath ($size MB)" -ForegroundColor Green
Write-Host ""
Write-Host "To deploy: copy $zipPath to the Mammatus web/public/ directory as 'lightning-windows.zip'" -ForegroundColor Yellow
