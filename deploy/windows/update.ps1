# After you have put the new code in this folder (git pull, or unzip over it), rebuilds Tabulary and restarts it. A
# backup is taken first, and the update stops if the backup fails. The new version migrates the database when it starts.
#   .\update.ps1 -BackupTo D:\TabularyBackups
[CmdletBinding()] param(
    [string]$BackupTo,
    [switch]$SkipBackup
)
. (Join-Path $PSScriptRoot '_common.ps1')

Assert-Docker
Assert-EnvFile | Out-Null
if (-not $BackupTo -and -not $SkipBackup) {
    Stop-Kit "Say where the backup goes first: .\update.ps1 -BackupTo D:\TabularyBackups`n(-SkipBackup updates without one; use it only when you have a backup made today.)"
}
if (-not $SkipBackup) {
    & (Join-Path $PSScriptRoot 'backup.ps1') -To $BackupTo
    if ($LASTEXITCODE -ne 0) { Stop-Kit 'The backup failed, so Tabulary was not updated.' }
}
Write-Host 'Rebuilding and restarting Tabulary...'
Invoke-Compose @('up', '-d', '--build') | Out-Null
Wait-Healthy
Write-Host ''
Write-Host 'Tabulary is updated and running.' -ForegroundColor Green
Write-Host "  On this PC:  $script:Local"
