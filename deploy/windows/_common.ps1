# Shared by the other scripts in this folder: found here, never run by itself. Works in Windows PowerShell 5.1.
$ErrorActionPreference = 'Stop'

$script:Kit = $PSScriptRoot
$script:Root = (Resolve-Path (Join-Path $PSScriptRoot '../..')).Path
$script:ComposeFile = Join-Path $script:Root 'compose.prod.yml'
$script:Local = 'http://localhost:3000'

function Stop-Kit([string]$Message) {
    Write-Host ''
    Write-Host $Message -ForegroundColor Red
    exit 1
}

# Where the settings file is: TABULARY_ENV when that is set, else Tabulary\tabulary.env in the user's own folder.
function Get-EnvFile {
    if ($env:TABULARY_ENV) { return $env:TABULARY_ENV }
    return (Join-Path (Join-Path $HOME 'Tabulary') 'tabulary.env')
}

# Runs docker with no output shown and answers its exit code. Windows PowerShell 5.1 turns a native program's error
# output into an error that stops the script, so the stop-on-error setting is lifted for the call.
function Test-Docker([string[]]$DockerArgs) {
    $previous = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    try {
        & docker @DockerArgs *> $null
        return $LASTEXITCODE
    } finally {
        $ErrorActionPreference = $previous
    }
}

function Assert-Docker {
    if (-not (Get-Command docker -ErrorAction SilentlyContinue)) {
        Stop-Kit 'Docker is not installed. Install Docker Desktop (docs/host-on-windows.md, step 1), then run this again.'
    }
    if ((Test-Docker @('info')) -ne 0) {
        Stop-Kit "Docker is installed but not running. Start Docker Desktop, wait until it says 'Engine running', then run this again."
    }
    if ((Test-Docker @('compose', 'version')) -ne 0) { Stop-Kit "This Docker has no 'docker compose'. Update Docker Desktop, then run this again." }
}

# The settings file must exist and must be fit for Docker: no byte-order mark and no carriage returns (Notepad on
# older Windows adds them), and no line still saying REPLACE. Rewritten in place when only the line endings were wrong.
function Assert-EnvFile {
    $file = Get-EnvFile
    if (-not (Test-Path -LiteralPath $file)) {
        Stop-Kit ("There is no settings file at $file`n" +
            "Copy deploy\windows\tabulary.env.example there and fill it in (docs/host-on-windows.md, step 3).")
    }
    $bytes = [System.IO.File]::ReadAllBytes($file)
    $text = [System.Text.Encoding]::UTF8.GetString($bytes).TrimStart([char]0xFEFF)
    if ($text.Contains("`r") -or ($bytes.Length -ge 3 -and $bytes[0] -eq 0xEF -and $bytes[1] -eq 0xBB -and $bytes[2] -eq 0xBF)) {
        $clean = $text.Replace("`r`n", "`n").Replace("`r", "`n")
        [System.IO.File]::WriteAllText($file, $clean, (New-Object System.Text.UTF8Encoding($false)))
        Write-Host 'Rewrote the settings file with plain line endings (Docker reads those).'
        $text = $clean
    }
    $values = @{}
    foreach ($line in $text.Split("`n")) {
        if ($line -match '^\s*#' -or $line -notmatch '^([A-Z][A-Z0-9_]*)=(.*)$') { continue }
        $values[$Matches[1]] = $Matches[2].Trim()
    }
    foreach ($name in 'POSTGRES_PASSWORD', 'DATABASE_URL', 'PUBLIC_URL') {
        if (-not $values[$name]) { Stop-Kit "The settings file has no $name line: $file" }
        if ($values[$name] -match 'REPLACE') { Stop-Kit "$name in $file still says REPLACE. Put in your own value." }
    }
    if ($values['PUBLIC_URL'] -notmatch '^https://') { Stop-Kit "PUBLIC_URL in $file must start with https:// (it is the address your tunnel gives you)." }
    if ($values['DATABASE_URL'] -notmatch '@db:5432/') { Stop-Kit "DATABASE_URL in $file must name the host db, as in the example: ...@db:5432/tabulary" }
    if (-not $values['DATABASE_URL'].Contains(':' + $values['POSTGRES_PASSWORD'] + '@')) { Stop-Kit "The password in DATABASE_URL is not the same as POSTGRES_PASSWORD in $file" }
    return $values
}

# Runs docker compose on Tabulary's compose file with the settings file, showing its output, and answers its exit code;
# unless -AllowFailure is given, a failure stops the script with a message (or, with -Throw, throws it).
function Invoke-Compose([string[]]$ComposeArgs, [switch]$AllowFailure, [switch]$Throw) {
    $file = Get-EnvFile
    # The compose file reads the path from TABULARY_ENV; forward slashes are read the same on Windows.
    $env:TABULARY_ENV = $file.Replace('\', '/')
    $previous = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    try {
        & docker compose --env-file $file -f $script:ComposeFile @ComposeArgs | Out-Host
        $code = $LASTEXITCODE
    } finally {
        $ErrorActionPreference = $previous
    }
    if ($code -ne 0 -and -not $AllowFailure) {
        $why = "Docker could not do that (docker compose $($ComposeArgs -join ' ') ended with code $code). Its message is above."
        # -Throw lets a script that has something to clean up say so itself.
        if ($Throw) { throw $why }
        Stop-Kit $why
    }
    return $code
}

# Waits until the server answers its health address; says what is wrong when it does not.
function Wait-Healthy([int]$Seconds = 180) {
    $until = (Get-Date).AddSeconds($Seconds)
    while ((Get-Date) -lt $until) {
        try {
            $answer = Invoke-WebRequest -UseBasicParsing -TimeoutSec 5 -Uri "$script:Local/api/health"
            if ($answer.StatusCode -eq 200) { return }
        } catch { }
        Start-Sleep -Seconds 3
    }
    Write-Host 'The last lines of the server log:'
    Invoke-Compose @('logs', '--no-log-prefix', '--tail', '25', 'server') -AllowFailure | Out-Null
    Stop-Kit "Tabulary did not answer at $script:Local within $Seconds seconds. The log lines above say why; a line starting 'Tabulary will not start:' names what to put right in the settings file."
}

function Assert-Running {
    $previous = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    try {
        $env:TABULARY_ENV = (Get-EnvFile).Replace('\', '/')
        $running = @(& docker compose --env-file (Get-EnvFile) -f $script:ComposeFile ps --status running --services 2>$null)
    } finally {
        $ErrorActionPreference = $previous
    }
    if (($running -notcontains 'db') -or ($running -notcontains 'server')) {
        Stop-Kit 'Tabulary is not running. Start it with .\start.ps1, then run this again.'
    }
}
