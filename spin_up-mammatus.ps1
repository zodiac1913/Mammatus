$ErrorActionPreference = 'Stop'
Set-Location $PSScriptRoot

& docker compose --project-directory $PSScriptRoot -f "$PSScriptRoot/docker-compose.yml" up -d --build
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

Write-Host "`nMammatus is starting. Open http://localhost:9930 when it is ready."
Write-Host 'For a new database, use Create an account to register the first administrator.'
Write-Host 'Check startup with: docker compose logs -f mammatus'
