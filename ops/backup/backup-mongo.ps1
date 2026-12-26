<#
.SYNOPSIS
  AlumniConnect MongoDB Backup Script (Windows PowerShell).
.EXAMPLE
  $env:MONGO_URI = "mongodb://localhost:27017/alumni-network"
  .\ops\backup\backup-mongo.ps1 -BackupDir .\backups\mongo -RetentionDays 14
#>
param(
    [string]$MongoUri = $env:MONGO_URI,
    [string]$BackupDir = ".\backups\mongo",
    [int]$RetentionDays = 14
)

$ErrorActionPreference = "Stop"

if (-not $MongoUri) {
    throw "MONGO_URI is required. Pass -MongoUri or set `$env:MONGO_URI."
}

New-Item -ItemType Directory -Force -Path $BackupDir | Out-Null
$timestamp = (Get-Date).ToUniversalTime().ToString("yyyyMMddTHHmmssZ")
$archivePath = Join-Path $BackupDir "alumniconnect-$timestamp.archive.gz"

Write-Host "[backup] Starting mongodump -> $archivePath"
mongodump "--uri=$MongoUri" "--archive=$archivePath" --gzip
if ($LASTEXITCODE -ne 0) {
    throw "mongodump failed with exit code $LASTEXITCODE"
}

$hash = Get-FileHash -Algorithm SHA256 -Path $archivePath
"$($hash.Hash)  $(Split-Path -Leaf $archivePath)" | Set-Content -Path "$archivePath.sha256" -Encoding ASCII

$cutoff = (Get-Date).AddDays(-$RetentionDays)
Get-ChildItem -Path $BackupDir -File | Where-Object {
    ($_.Name -like "alumniconnect-*.archive.gz" -or $_.Name -like "alumniconnect-*.sha256") -and $_.LastWriteTime -lt $cutoff
} | Remove-Item -Force

Write-Host "[backup] Completed: $archivePath"
