# Follows Tabulary's log. With -Mail it shows only the letters Tabulary wrote to the log (what it does with no mail
# provider set), so a link can be copied from one. Press Ctrl+C to stop.
[CmdletBinding()] param(
    [switch]$Mail,
    [int]$Last = 2000
)
. (Join-Path $PSScriptRoot '_common.ps1')

Assert-Docker
if (-not (Test-Path -LiteralPath (Get-EnvFile))) { Stop-Kit "There is no settings file at $(Get-EnvFile)." }
if (-not $Mail) {
    Invoke-Compose @('logs', '-f', '--no-log-prefix', '--tail', "$Last", 'server') | Out-Null
    exit 0
}

# A letter starts with a line "[mail] to=<address> ..." and goes on over the lines of its text. The server's own log lines
# are JSON objects, one to a line, and a few start-up lines are plain; either one ends the letter.
Write-Host 'Letters written to the log (newest last). Waiting for more; Ctrl+C stops.'
$inLetter = $false
$env:TABULARY_ENV = (Get-EnvFile).Replace('\', '/')
$ErrorActionPreference = 'Continue'
& docker compose --env-file (Get-EnvFile) -f $script:ComposeFile logs -f --no-log-prefix --tail $Last server 2>&1 | ForEach-Object {
    $line = "$_"
    if ($line -match '^\[mail\] to=') {
        $inLetter = $true
        Write-Host ''
        Write-Host $line -ForegroundColor Yellow
    } elseif ($inLetter -and ($line -match '^\{' -or $line -match '^(Sign-up is closed|Closed testing|Database connection error|Tabulary will not start)')) {
        $inLetter = $false
    } elseif ($inLetter) {
        Write-Host $line
    }
}
