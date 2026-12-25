#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REMOTE_HOST="${1:-${S9_SSH_HOST:-s9}}"
REMOTE_DECK_DIR="~/.s9-deck"

echo "==> [1/5] Compilando frontend (React + TypeScript)..."
(cd "$ROOT_DIR/frontend" && npm run build)

echo "==> [2/5] Garantindo diretórios em $REMOTE_HOST..."
ssh -o BatchMode=yes "$REMOTE_HOST" \
  'mkdir -p ~/.s9-deck/app/backend ~/.s9-deck/app/frontend/dist ~/.s9-deck/bin ~/.s9-deck/logs && chmod 700 ~/.s9-deck ~/.s9-deck/bin ~/.s9-deck/logs'

echo "==> [3/5] Enviando backend e frontend/dist via rsync..."
rsync -az --delete \
  --exclude '__pycache__' \
  --exclude '*.pyc' \
  "$ROOT_DIR/backend/" "$REMOTE_HOST:$REMOTE_DECK_DIR/app/backend/"

rsync -az --delete \
  "$ROOT_DIR/frontend/dist/" "$REMOTE_HOST:$REMOTE_DECK_DIR/app/frontend/dist/"

ssh -o BatchMode=yes "$REMOTE_HOST" '
cp -f ~/.s9-deck/app/backend/start-deck.sh ~/.s9-deck/bin/start-deck.sh
cp -f ~/.s9-deck/app/backend/start-jellyfin.sh ~/.s9-deck/bin/start-jellyfin.sh
cp -f ~/.s9-deck/app/backend/s9-deck-passwd ~/.s9-deck/bin/s9-deck-passwd
cp -f ~/.s9-deck/app/backend/serve-webapp.py ~/.s9-deck/bin/serve-webapp.py
chmod 700 ~/.s9-deck/bin/start-deck.sh ~/.s9-deck/bin/start-jellyfin.sh ~/.s9-deck/bin/s9-deck-passwd ~/.s9-deck/bin/serve-webapp.py
ln -sf "$HOME/.s9-deck/bin/s9-deck-passwd" "$PREFIX/bin/s9-deck-passwd"
ln -sf "$HOME/.s9-deck/bin/s9-deck-passwd" "$PREFIX/bin/deck-passwd"
'

echo "==> [4/5] Verificando dependências Python no S9..."
ssh -o BatchMode=yes "$REMOTE_HOST" '
if ! python -c "import fastapi, uvicorn, psutil, websockets, yt_dlp, pyftpdlib, cryptography" >/dev/null 2>&1; then
  echo "Instalando dependências Python no S9..."
  command -v pkg >/dev/null 2>&1 && pkg install -y python-cryptography || true
  python -m pip install --only-binary=:all: "fastapi==0.115.12" "pydantic<2" uvicorn websockets yt-dlp
  python -m pip install pyftpdlib
else
  echo "Dependências Python já instaladas."
fi
'

echo "==> [5/5] Reiniciando S9 Deck e validando health check..."
ssh -o BatchMode=yes "$REMOTE_HOST" '
if pgrep -f "uvicorn.*s9_deck\.app:app" >/dev/null 2>&1; then
  pkill -TERM -f "uvicorn.*s9_deck\.app:app" || true
  for i in $(seq 1 15); do
    pgrep -f "uvicorn.*s9_deck\.app:app" >/dev/null 2>&1 || break
    sleep 0.2
  done
  if pgrep -f "uvicorn.*s9_deck\.app:app" >/dev/null 2>&1; then
    pkill -KILL -f "uvicorn.*s9_deck\.app:app" || true
    sleep 0.5
  fi
fi

nohup "$HOME/.s9-deck/bin/start-deck.sh" >/dev/null 2>&1 </dev/null &

for i in $(seq 1 30); do
  if curl -sf http://127.0.0.1:8000/api/health >/dev/null 2>&1; then
    echo "S9 Deck online!"
    curl -s http://127.0.0.1:8000/api/health
    echo ""
    exit 0
  fi
  sleep 0.5
done

echo "ERRO: S9 Deck não respondeu em /api/health após 15s."
tail -n 40 "$HOME/.s9-deck/logs/s9-deck.log" 2>/dev/null || true
exit 1
'

echo "==> Deploy concluído com sucesso!"
