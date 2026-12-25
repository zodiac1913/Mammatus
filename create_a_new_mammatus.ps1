$ErrorActionPreference = 'Stop'
Set-Location $PSScriptRoot

Write-Host 'WARNING: Resetting a volume permanently deletes its contents.'
Write-Host 'Deleting only the database leaves uploaded files orphaned.'
Write-Host 'Deleting only files leaves database records pointing to missing files.'
Write-Host 'Back up anything you need before continuing.'

function Ask-YesNo([string]$Question) {
    while ($true) {
        $answer = Read-Host "$Question [y/n]"
        if ($answer -ieq 'y') { return $true }
        if ($answer -ieq 'n') { return $false }
        Write-Host 'Enter y or n.'
    }
}

$resetDb = Ask-YesNo 'Delete the database and all accounts and metadata?'
$resetFiles = Ask-YesNo 'Delete all uploaded files?'
if (-not $resetDb -and -not $resetFiles) {
    Write-Host 'No data selected for deletion. Starting the existing installation.'
    & "$PSScriptRoot/spin_up-mammatus.ps1"
    exit $LASTEXITCODE
}

$configJson = & docker compose --project-directory $PSScriptRoot -f "$PSScriptRoot/docker-compose.yml" config --format json
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
$config = $configJson | ConvertFrom-Json
$project = $config.name
if (-not $project) { throw 'Could not determine the Compose project name; nothing was deleted.' }

$dbVolume = $null
$fileVolume = $null
if ($resetDb) {
    $dbVolume = $config.volumes.mammatus_db.name
    if (-not $dbVolume) { throw 'Could not resolve the database volume; nothing was deleted.' }
}
if ($resetFiles) {
    $fileVolume = $config.volumes.mammatus_data.name
    if (-not $fileVolume) { throw 'Could not resolve the file volume; nothing was deleted.' }
}

Write-Host "`nCompose project: $project"
if ($resetDb) { Write-Host "Database volume: $dbVolume" }
if ($resetFiles) { Write-Host "File volume: $fileVolume" }
$confirmation = Read-Host 'Type DELETE to permanently delete the selected volumes, or anything else to cancel'
if ($confirmation -cne 'DELETE') {
    Write-Host 'Cancelled; nothing was deleted.'
    exit 1
}

& docker compose --project-directory $PSScriptRoot -f "$PSScriptRoot/docker-compose.yml" stop mammatus
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
& docker compose --project-directory $PSScriptRoot -f "$PSScriptRoot/docker-compose.yml" rm -f mammatus
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
$existingVolumes = @(& docker volume ls -q)
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
foreach ($volume in @($dbVolume, $fileVolume)) {
    if ($volume -and $existingVolumes -ccontains $volume) {
        & docker volume rm $volume
        if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
    }
}

& "$PSScriptRoot/spin_up-mammatus.ps1"
exit $LASTEXITCODE
