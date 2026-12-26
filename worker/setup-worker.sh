#!/usr/bin/env bash
# Termux Deck — Setup do Worker Externo (Linux / macOS / WSL)
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
VENV_DIR="$SCRIPT_DIR/.venv"

echo "==> [1/3] Verificando FFmpeg..."
if ! command -v ffmpeg >/dev/null 2>&1; then
  echo "Aviso: ffmpeg não encontrado. Instale com apt/brew/pacman antes de iniciar o worker."
fi

echo "==> [2/3] Criando ambiente virtual Python em $VENV_DIR..."
python3 -m venv "$VENV_DIR"
"$VENV_DIR/bin/pip" install --upgrade pip >/dev/null

echo "==> [3/3] Instalando dependências de IA (ncnn, opencv-python-headless, numpy)..."
"$VENV_DIR/bin/pip" install -r "$SCRIPT_DIR/requirements.txt"

echo ""
echo "✔ Worker configurado!"
echo "  1. Gere um token em Termux Deck → Sistema → Workers Externos."
echo "  2. Inicie com:"
echo "     $VENV_DIR/bin/python $SCRIPT_DIR/termux_deck_worker.py --server http://<IP-DO-SERVIDOR>:8000 --token tdw_SEU_TOKEN"
echo "  Teste de hardware sem conectar:"
echo "     $VENV_DIR/bin/python $SCRIPT_DIR/termux_deck_worker.py --self-test"
