# Stops Tabulary. Nothing is deleted: the accounts and files stay, and .\start.ps1 brings it back.
[CmdletBinding()] param()
. (Join-Path $PSScriptRoot '_common.ps1')

Assert-Docker
if (-not (Test-Path -LiteralPath (Get-EnvFile))) { Stop-Kit "There is no settings file at $(Get-EnvFile), so Docker cannot be asked which Tabulary to stop." }
Invoke-Compose @('stop') | Out-Null
Write-Host 'Tabulary is stopped. Its data is kept. .\start.ps1 starts it again.'
