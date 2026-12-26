# Termux Deck - CLI para gerenciar o Worker PC no Windows (PowerShell)
param(
    [Parameter(Position = 0)]
    [ValidateSet('setup', 'configure', 'start', 'run', 'stop', 'restart', 'toggle', 'status', 'logs', 'test', 'rebench', 'help')]
    [string]$Command = 'status',
    [string]$Server = '',
    [string]$Token = '',
    [int]$Tile = 200,
    [switch]$SecureWipe,
    [switch]$Follow
)

$ErrorActionPreference = 'Stop'
$WorkerDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$VenvDir = Join-Path $WorkerDir '.venv'
$VenvPy = Join-Path $VenvDir 'Scripts\python.exe'
$WorkerPy = Join-Path $WorkerDir 'termux_deck_worker.py'
$StateDir = Join-Path $env:USERPROFILE '.termux-deck-worker'
$CfgFile = Join-Path $StateDir 'config.json'
$PidFile = Join-Path $StateDir 'worker.pid'
$LogFile = Join-Path $env:TEMP 'tdw-status.log'

function Test-WorkerRunning {
    if (Test-Path $PidFile) {
        $p = (Get-Content $PidFile -ErrorAction SilentlyContinue | Select-Object -First 1)
        if ($p) {
            $p = $p.Trim()
            if ($p -and (Get-Process -Id ([int]$p) -ErrorAction SilentlyContinue)) {
                return [int]$p
            }
        }
    }
    return 0
}

function Invoke-Setup {
    Write-Host '==> [1/3] Verificando FFmpeg...'
    if (-not (Get-Command ffmpeg -ErrorAction SilentlyContinue)) {
        Write-Warning 'ffmpeg nao encontrado no PATH. Instale com: winget install Gyan.FFmpeg'
    } else {
        Write-Host ("    FFmpeg OK: " + (Get-Command ffmpeg).Source)
    }
    Write-Host '==> [2/3] Criando ambiente virtual Python...'
    New-Item -ItemType Directory -Force -Path $StateDir | Out-Null
    python -m venv $VenvDir
    & (Join-Path $VenvDir 'Scripts\pip.exe') install --upgrade pip | Out-Null
    Write-Host '==> [3/3] Instalando dependencias de IA (ncnn, opencv-python-headless, numpy)...'
    & (Join-Path $VenvDir 'Scripts\pip.exe') install -r (Join-Path $WorkerDir 'requirements.txt')
    Write-Host ''
    Write-Host 'Worker configurado com sucesso!' -ForegroundColor Green
    Write-Host '  Configure: .\deck-worker.ps1 configure -Server http://IP:8000 -Token tdw_...'
    Write-Host '  Ligue:     .\deck-worker.ps1 start'
    Write-Host '  Desligue:  .\deck-worker.ps1 stop  (ou toggle)'
}

function Invoke-Configure {
    New-Item -ItemType Directory -Force -Path $StateDir | Out-Null
    if (-not $Server) { $Server = Read-Host 'URL do Termux Deck (ex.: http://192.168.1.100:8000)' }
    if (-not $Token) {
        $sec = Read-Host 'Token do Worker (tdw_...)' -AsSecureString
        $bstr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($sec)
        try {
            $Token = [Runtime.InteropServices.Marshal]::PtrToStringAuto($bstr)
        } finally {
            [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr)
        }
    }
    if (-not $Server -or -not $Token) { throw 'URL e token sao obrigatorios.' }
    $obj = @{
        server = $Server.Trim().TrimEnd('/')
        token = $Token.Trim()
        tile = [Math]::Max(64, [Math]::Min(1024, $Tile))
        secure_wipe = [bool]$SecureWipe
    }
    $json = $obj | ConvertTo-Json
    [System.IO.File]::WriteAllText($CfgFile, $json, (New-Object System.Text.UTF8Encoding($false)))
    Write-Host ("Configuracao salva em " + $CfgFile) -ForegroundColor Green
    Write-Host 'Agora execute: .\deck-worker.ps1 start'
}

function Invoke-Start {
    if (-not (Test-Path $VenvPy)) { throw 'Ambiente virtual ausente. Execute: .\deck-worker.ps1 setup' }
    if (-not (Test-Path $CfgFile)) { throw 'Nao configurado. Execute: .\deck-worker.ps1 configure' }
    $running = Test-WorkerRunning
    if ($running -gt 0) {
        Write-Host ("Worker ja esta rodando (PID " + $running + ").")
        return
    }
    '' | Set-Content -Path $LogFile -Encoding UTF8
    $env:Path = ([System.Environment]::GetEnvironmentVariable('Path', 'Machine') + ';' + [System.Environment]::GetEnvironmentVariable('Path', 'User'))
    $env:PYTHONUTF8 = '1'
    $env:PYTHONIOENCODING = 'utf-8'
    $proc = Start-Process -FilePath $VenvPy -ArgumentList ('"' + $WorkerPy + '"') -RedirectStandardOutput $LogFile -RedirectStandardError ($LogFile + '.err') -WindowStyle Hidden -PassThru
    $proc.Id | Set-Content -Path $PidFile
    Start-Sleep -Milliseconds 1500
    if ((Test-WorkerRunning) -gt 0) {
        Write-Host ("Worker iniciado em segundo plano (PID " + $proc.Id + ").") -ForegroundColor Green
        Write-Host '  Status: .\deck-worker.ps1 status'
        Write-Host '  Logs:   .\deck-worker.ps1 logs -Follow'
        Write-Host '  Parar:  .\deck-worker.ps1 stop'
    } else {
        Write-Warning 'Worker encerrou ao iniciar. Veja os erros:'
        if (Test-Path ($LogFile + '.err')) { Get-Content ($LogFile + '.err') -Tail 20 }
        if (Test-Path $LogFile) { Get-Content $LogFile -Tail 20 }
    }
}

function Invoke-Run {
    if (-not (Test-Path $VenvPy)) { throw 'Ambiente virtual ausente. Execute: .\deck-worker.ps1 setup' }
    if (-not (Test-Path $CfgFile)) { throw 'Nao configurado. Execute: .\deck-worker.ps1 configure' }
    $env:Path = ([System.Environment]::GetEnvironmentVariable('Path', 'Machine') + ';' + [System.Environment]::GetEnvironmentVariable('Path', 'User'))
    $env:PYTHONUTF8 = '1'
    $env:PYTHONIOENCODING = 'utf-8'
    & $VenvPy -u $WorkerPy
}

function Invoke-Stop {
    $running = Test-WorkerRunning
    if ($running -gt 0) {
        & taskkill /PID $running /T /F 2>$null | Out-Null
        if ($LASTEXITCODE -ne 0) {
            Stop-Process -Id $running -Force -ErrorAction SilentlyContinue
        }
        Start-Sleep -Seconds 1
        Write-Host ("Worker desligado (PID " + $running + ").") -ForegroundColor Yellow
    } else {
        Write-Host 'Worker ja estava parado.'
    }
    Remove-Item -Force -ErrorAction SilentlyContinue $PidFile, $LogFile, ($LogFile + '.err')
}

function Invoke-Status {
    $running = Test-WorkerRunning
    if ($running -gt 0) {
        Write-Host ("Worker ATIVO - PID " + $running) -ForegroundColor Green
        if (Test-Path $LogFile) { Get-Content $LogFile -Tail 6 }
    } else {
        Write-Host 'Worker PARADO' -ForegroundColor DarkGray
        if (Test-Path $CfgFile) {
            $cfg = Get-Content $CfgFile | ConvertFrom-Json
            Write-Host ("  Configurado para: " + $cfg.server + " (use: .\deck-worker.ps1 start)")
        } else {
            Write-Host '  Ainda nao configurado (use: .\deck-worker.ps1 configure)'
        }
    }
}

switch ($Command) {
    'setup'     { Invoke-Setup }
    'configure' { Invoke-Configure }
    'start'     { Invoke-Start }
    'run'       { Invoke-Run }
    'stop'      { Invoke-Stop }
    'restart'   { Invoke-Stop; Invoke-Start }
    'toggle'    { if ((Test-WorkerRunning) -gt 0) { Invoke-Stop } else { Invoke-Start } }
    'status'    { Invoke-Status }
    'logs'      {
        $errFile = $LogFile + '.err'
        if ((Test-Path $errFile) -and (Get-Item $errFile).Length -gt 0) {
            Write-Host '--- stderr ---' -ForegroundColor Yellow
            Get-Content $errFile -Tail 20
            Write-Host '--- stdout ---' -ForegroundColor Cyan
        }
        if (Test-Path $LogFile) {
            Get-Content $LogFile -Encoding UTF8 -Tail 40 -Wait:$Follow
        } else {
            Write-Host 'Sem log ativo.'
        }
    }
    'test'      {
        $env:Path = ([System.Environment]::GetEnvironmentVariable('Path', 'Machine') + ';' + [System.Environment]::GetEnvironmentVariable('Path', 'User'))
        $env:PYTHONUTF8 = '1'
        $env:PYTHONIOENCODING = 'utf-8'
        & $VenvPy -u $WorkerPy --self-test
    }
    'rebench'   {
        $env:Path = ([System.Environment]::GetEnvironmentVariable('Path', 'Machine') + ';' + [System.Environment]::GetEnvironmentVariable('Path', 'User'))
        $env:PYTHONUTF8 = '1'
        $env:PYTHONIOENCODING = 'utf-8'
        & $VenvPy -u $WorkerPy --self-test --rebenchmark
    }
    'help'      { Write-Host 'Comandos: setup | configure | start | run | stop | restart | toggle | status | logs [-Follow] | test | rebench' }
}
