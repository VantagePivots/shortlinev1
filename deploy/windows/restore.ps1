# Puts a backup made by backup.ps1 back: the database and the attached files are REPLACED by the backup's. Everything
# made since the backup is lost. You are asked to type the word RESTORE first.
#   .\restore.ps1 -From D:\TabularyBackups\tabulary-2026-12-09_020000
[CmdletBinding()] param(
    [Parameter(Mandatory = $true)] [string]$From
)
. (Join-Path $PSScriptRoot '_common.ps1')

Assert-Docker
Assert-EnvFile | Out-Null
$From = $PSCmdlet.GetUnresolvedProviderPathFromPSPath($From)
foreach ($name in 'tabulary.dump', 'files.tar.gz') {
    if (-not (Test-Path -LiteralPath (Join-Path $From $name))) { Stop-Kit "$From has no $name. Give the folder .\backup.ps1 made, the one named tabulary-<date>_<time>." }
}
Write-Host "This REPLACES everything in Tabulary (every account, record and file) with the backup in $From"
Write-Host 'Whatever was made after that backup is lost.'
if ((Read-Host 'Type the word RESTORE to go on, or anything else to stop') -cne 'RESTORE') { Stop-Kit 'Nothing was changed.' }

try {
    # The database container must be up to take the dump; the server must be down so nothing writes while it is replaced.
    Invoke-Compose @('up', '-d', '--no-deps', 'db') -Throw | Out-Null
    Invoke-Compose @('stop', 'server') -Throw | Out-Null
    Invoke-Compose @('cp', (Join-Path $From 'tabulary.dump'), 'db:/tmp/tabulary.dump') -Throw | Out-Null
    Invoke-Compose @('exec', '-T', 'db', 'psql', '-U', 'tabulary', '-d', 'postgres', '-c', 'drop database if exists tabulary with (force)') -Throw | Out-Null
    Invoke-Compose @('exec', '-T', 'db', 'createdb', '-U', 'tabulary', '-E', 'UTF8', 'tabulary') -Throw | Out-Null
    Invoke-Compose @('exec', '-T', 'db', 'pg_restore', '-U', 'tabulary', '-d', 'tabulary', '--no-owner', '--exit-on-error', '/tmp/tabulary.dump') -Throw | Out-Null
    Invoke-Compose @('exec', '-T', 'db', 'rm', '-f', '/tmp/tabulary.dump') -AllowFailure | Out-Null
    # The files: the folder is emptied and the backup's copy unpacked into it, by a one-off container with the files volume.
    $unpack = 'find /data/files -mindepth 1 -delete && tar -xzf /backup/files.tar.gz -C /data/files'
    Invoke-Compose @('run', '--rm', '--no-deps', '-T', '-v', "${From}:/backup:ro", 'server', 'sh', '-c', $unpack) -Throw | Out-Null
    Invoke-Compose @('up', '-d', '--build') -Throw | Out-Null
} catch {
    Stop-Kit ("The restore stopped part way: $($_.Exception.Message)`nThe backup folder was not touched. Fix what is above and run .\restore.ps1 again with the same folder: it starts over.")
}
Wait-Healthy
Write-Host ''
Write-Host 'Restored. Sign in and look; people sign in with the passwords they had at the time of the backup.' -ForegroundColor Green
