# Builds Tabulary and starts it, or restarts it after a change to the settings file. Safe to run again.
[CmdletBinding()] param()
. (Join-Path $PSScriptRoot '_common.ps1')

Assert-Docker
$settings = Assert-EnvFile
Write-Host "Building and starting Tabulary (the first time takes several minutes)..."
# --force-recreate so a changed settings file always takes effect; the data is in volumes and is kept.
Invoke-Compose @('up', '-d', '--build', '--force-recreate') | Out-Null
Wait-Healthy
Write-Host ''
Write-Host 'Tabulary is running.' -ForegroundColor Green
Write-Host "  On this PC:  $script:Local"
Write-Host "  Public address (once your tunnel is on): $($settings['PUBLIC_URL'])"
Write-Host ''
Write-Host 'Next: .\admin.ps1 add-account "<name>" <your email> --comp   makes your account.'
