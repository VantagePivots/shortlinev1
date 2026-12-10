# Backs Tabulary up into a dated folder under -To: the whole database (a PostgreSQL custom-format dump, made inside the
# database container) and a copy of the attached files. Then removes this tool's dated folders older than -KeepDays days
# from -To. Put -To on another drive, not the one Docker keeps its data on.
#   .\backup.ps1 -To D:\TabularyBackups
[CmdletBinding()] param(
    [Parameter(Mandatory = $true)] [string]$To,
    [int]$KeepDays = 30,
    [string]$Log
)
. (Join-Path $PSScriptRoot '_common.ps1')

if ($Log) { Start-Transcript -Path $Log -Append | Out-Null }
try {
    Assert-Docker
    Assert-EnvFile | Out-Null
    Assert-Running

    $To = $PSCmdlet.GetUnresolvedProviderPathFromPSPath($To)
    if (-not (Test-Path -LiteralPath $To)) {
        try { New-Item -ItemType Directory -Path $To -ErrorAction Stop | Out-Null } catch { Stop-Kit "Cannot make the backup folder $To : $($_.Exception.Message)" }
    }
    $dir = Join-Path $To ('tabulary-' + (Get-Date -Format 'yyyy-MM-dd_HHmmss'))
    New-Item -ItemType Directory -Path $dir | Out-Null

    try {
        # The database: dumped inside its container, then copied out. Never through a PowerShell pipe, which would change the bytes.
        Invoke-Compose @('exec', '-T', 'db', 'pg_dump', '-U', 'tabulary', '-d', 'tabulary', '-Fc', '-f', '/tmp/tabulary.dump') -Throw | Out-Null
        Invoke-Compose @('cp', 'db:/tmp/tabulary.dump', (Join-Path $dir 'tabulary.dump')) -Throw | Out-Null
        Invoke-Compose @('exec', '-T', 'db', 'rm', '-f', '/tmp/tabulary.dump') -AllowFailure | Out-Null
        # The files: packed by a one-off container that shares the files volume and the backup folder. tar ends 1 when a
        # file changed while it was read; that is a warning, not a failure.
        $pack = 'tar -czf /backup/files.tar.gz -C /data/files . ; code=$? ; [ $code -le 1 ]'
        Invoke-Compose @('run', '--rm', '--no-deps', '-T', '-v', "${dir}:/backup", 'server', 'sh', '-c', $pack) -Throw | Out-Null
        if (-not ((Test-Path -LiteralPath (Join-Path $dir 'tabulary.dump')) -and (Test-Path -LiteralPath (Join-Path $dir 'files.tar.gz')))) {
            throw 'A backup file is missing after the copy.'
        }
        if ((Get-Item -LiteralPath (Join-Path $dir 'tabulary.dump')).Length -eq 0) { throw 'The database dump is empty.' }
    } catch {
        Remove-Item -LiteralPath $dir -Recurse -Force -ErrorAction SilentlyContinue
        Stop-Kit "The backup did not finish, and the unfinished folder was removed: $($_.Exception.Message)"
    }

    $bytes = (Get-ChildItem -LiteralPath $dir -File | Measure-Object -Property Length -Sum).Sum
    Write-Host ''
    Write-Host ("Backup written to $dir ({0:N1} MB)." -f ($bytes / 1MB)) -ForegroundColor Green

    # Old dated folders of this tool, by the date in their name.
    $limit = (Get-Date).AddDays(-$KeepDays)
    foreach ($old in Get-ChildItem -LiteralPath $To -Directory) {
        $named = [regex]::Match($old.Name, '^tabulary-(\d{4}-\d{2}-\d{2})_\d{6}$')
        if (-not $named.Success) { continue }
        $when = [datetime]::ParseExact($named.Groups[1].Value, 'yyyy-MM-dd', [Globalization.CultureInfo]::InvariantCulture)
        if ($when -lt $limit.Date) {
            Remove-Item -LiteralPath $old.FullName -Recurse -Force
            Write-Host "Removed the backup from $($named.Groups[1].Value) (older than $KeepDays days)."
        }
    }
} finally {
    if ($Log) { Stop-Transcript | Out-Null }
}
exit 0
