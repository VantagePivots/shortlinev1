# Runs one of Tabulary's operator commands inside the running server, for example:
#   .\admin.ps1 add-account "Calaway Farms" ben@example.com --comp
#   .\admin.ps1 list
#   .\admin.ps1 help
# Everything typed after the script's name is handed to `npm run admin --` as it is. A name with spaces goes in quotes;
# do not put a quote mark inside a name.
. (Join-Path $PSScriptRoot '_common.ps1')

Assert-Docker
Assert-Running
if ($args.Count -eq 0) { $args = @('help') }
$run = @('exec', '-T', 'server', 'npm', 'run', 'admin', '--') + $args
$code = Invoke-Compose $run -AllowFailure
exit $code
