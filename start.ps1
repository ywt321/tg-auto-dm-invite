$ErrorActionPreference = 'Stop'
$env:HOST = if ($env:HOST) { $env:HOST } else { '127.0.0.1' }
$env:PORT = if ($env:PORT) { $env:PORT } else { '4173' }
Write-Host "Starting TG Auto DM & Group Invite Workspace at http://$($env:HOST):$($env:PORT)"
node (Join-Path $PSScriptRoot 'src\server.mjs')
