# Registers a Windows scheduled task that runs backup.ps1 every day at the time given, and writes what it did to a log
# file. It runs as you, while you are signed in (Docker Desktop is too), and runs a missed backup when the PC wakes.
#   .\install-nightly-backup.ps1 -To D:\TabularyBackups -At 02:00
[CmdletBinding()] param(
    [Parameter(Mandatory = $true)] [string]$To,
    [string]$At = '02:00',
    [string]$Log
)
. (Join-Path $PSScriptRoot '_common.ps1')

$To = $PSCmdlet.GetUnresolvedProviderPathFromPSPath($To)
$time = [datetime]::MinValue
if (-not [datetime]::TryParseExact($At, 'HH:mm', [Globalization.CultureInfo]::InvariantCulture, [Globalization.DateTimeStyles]::None, [ref]$time)) {
    Stop-Kit "-At must be a time like 02:00 (24-hour clock), not '$At'."
}
if (-not (Test-Path -LiteralPath (Get-EnvFile))) { Stop-Kit "There is no settings file at $(Get-EnvFile) yet (docs/host-on-windows.md, step 3)." }
if (-not $Log) { $Log = Join-Path (Split-Path (Get-EnvFile)) 'backup.log' }
$Log = $PSCmdlet.GetUnresolvedProviderPathFromPSPath($Log)
if (-not (Test-Path -LiteralPath $To)) {
    try { New-Item -ItemType Directory -Path $To -ErrorAction Stop | Out-Null } catch { Stop-Kit "Cannot make the backup folder $To : $($_.Exception.Message)" }
}

$script = Join-Path $PSScriptRoot 'backup.ps1'
$arguments = "-NoProfile -ExecutionPolicy Bypass -File `"$script`" -To `"$To`" -Log `"$Log`""
$action = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument $arguments -WorkingDirectory $PSScriptRoot
$trigger = New-ScheduledTaskTrigger -Daily -At $time
$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -ExecutionTimeLimit (New-TimeSpan -Hours 3) -MultipleInstances IgnoreNew
$who = [Security.Principal.WindowsIdentity]::GetCurrent().Name
$principal = New-ScheduledTaskPrincipal -UserId $who -LogonType Interactive -RunLevel Limited
Register-ScheduledTask -TaskName 'Tabulary nightly backup' -Action $action -Trigger $trigger -Settings $settings -Principal $principal -Force | Out-Null

Write-Host "The nightly backup is set: every day at $At it backs up into $To and writes its log to $Log" -ForegroundColor Green
Write-Host 'Try it now:    Start-ScheduledTask -TaskName "Tabulary nightly backup"'
Write-Host 'Take it away:  Unregister-ScheduledTask -TaskName "Tabulary nightly backup" -Confirm:$false'
