# Termux Deck — Setup do Worker Externo (Windows PowerShell)
$ErrorActionPreference = "Stop"

$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$VenvDir = Join-Path $ScriptDir ".venv"

Write-Host "==> [1/3] Verificando FFmpeg..."
if (-not (Get-Command ffmpeg -ErrorAction SilentlyContinue)) {
    Write-Warning "ffmpeg não encontrado no PATH. Instale com: winget install Gyan.FFmpeg"
}

Write-Host "==> [2/3] Criando ambiente virtual Python..."
python -m venv $VenvDir
$Pip = Join-Path $VenvDir "Scripts\pip.exe"
$Py = Join-Path $VenvDir "Scripts\python.exe"
& $Pip install --upgrade pip | Out-Null

Write-Host "==> [3/3] Instalando dependências de IA (ncnn, opencv-python-headless, numpy)..."
& $Pip install -r (Join-Path $ScriptDir "requirements.txt")

Write-Host ""
Write-Host "Worker configurado!" -ForegroundColor Green
Write-Host "1. Gere um token em Termux Deck -> Sistema -> Workers Externos."
Write-Host "2. Inicie com:"
Write-Host "   `"$Py`" `"$ScriptDir\termux_deck_worker.py`" --server http://<IP-DO-SERVIDOR>:8000 --token tdw_SEU_TOKEN"
Write-Host "Teste de hardware sem conectar:"
Write-Host "   `"$Py`" `"$ScriptDir\termux_deck_worker.py`" --self-test"
