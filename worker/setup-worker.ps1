# Wrapper compatível: delega para .\deck-worker.ps1 setup
$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
& (Join-Path $ScriptDir 'deck-worker.ps1') setup
