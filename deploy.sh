#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REMOTE_HOST="${1:-${DECK_SSH_HOST:-${S9_SSH_HOST:-s9}}}"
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
cp -f ~/.s9-deck/app/backend/deck-restart ~/.s9-deck/bin/deck-restart
cp -f ~/.s9-deck/app/backend/deck-status ~/.s9-deck/bin/deck-status
chmod 700 ~/.s9-deck/bin/start-deck.sh ~/.s9-deck/bin/start-jellyfin.sh ~/.s9-deck/bin/s9-deck-passwd ~/.s9-deck/bin/serve-webapp.py ~/.s9-deck/bin/deck-restart ~/.s9-deck/bin/deck-status
ln -sf "$HOME/.s9-deck/bin/s9-deck-passwd" "$PREFIX/bin/s9-deck-passwd"
ln -sf "$HOME/.s9-deck/bin/s9-deck-passwd" "$PREFIX/bin/deck-passwd"
ln -sf "$HOME/.s9-deck/bin/deck-restart" "$PREFIX/bin/deck-restart"
ln -sf "$HOME/.s9-deck/bin/deck-restart" "$PREFIX/bin/s9-deck-restart"
ln -sf "$HOME/.s9-deck/bin/deck-status" "$PREFIX/bin/deck-status"
ln -sf "$HOME/.s9-deck/bin/deck-status" "$PREFIX/bin/s9-deck-status"
'

echo "==> [4/5] Verificando dependências Python em $REMOTE_HOST..."
ssh -o BatchMode=yes "$REMOTE_HOST" '
if ! python -c "import fastapi, uvicorn, psutil, websockets, yt_dlp, pyftpdlib, cryptography" >/dev/null 2>&1; then
  echo "Instalando dependências Python no dispositivo remoto..."
  command -v pkg >/dev/null 2>&1 && pkg install -y python-cryptography || true
  python -m pip install --only-binary=:all: "fastapi==0.115.12" "pydantic<2" uvicorn websockets yt-dlp
  python -m pip install pyftpdlib
else
  echo "Dependências Python já instaladas."
fi
if ! python -c "import PIL" >/dev/null 2>&1; then
  echo "Instalando python-pillow para miniaturas rápidas..."
  command -v pkg >/dev/null 2>&1 && pkg install -y python-pillow || true
fi
if ! command -v unrar >/dev/null 2>&1 || (! command -v 7zz >/dev/null 2>&1 && ! command -v 7z >/dev/null 2>&1); then
  echo "Instalando 7zip e unrar para extração de arquivos compactados..."
  command -v pkg >/dev/null 2>&1 && pkg install -y 7zip unrar || true
fi
'

echo "==> [5/5] Configurando supervisão (runsv), reiniciando Termux Deck e validando health check..."
REMOTE_PORT="${DECK_PORT:-8000}"
ssh -o BatchMode=yes "$REMOTE_HOST" "DECK_PORT='$REMOTE_PORT'" '
PORT="${DECK_PORT:-8000}"
if command -v sv >/dev/null 2>&1 && [ -d "$PREFIX/var/service" ] && pgrep -f "[/]runsvdir" >/dev/null 2>&1; then
  SV_DIR="$PREFIX/var/service/s9-deck"
  mkdir -p "$SV_DIR"
  cat > "$SV_DIR/run" << EOF
#!/data/data/com.termux/files/usr/bin/sh
export DECK_PORT="$PORT"
exec "\$HOME/.s9-deck/bin/start-deck.sh"
EOF
  chmod 700 "$SV_DIR/run"
  rm -f "$SV_DIR/down"
  # Aguarda runsvdir descobrir o novo serviço s9-deck (varredura a cada ~5s)
  for i in $(seq 1 16); do
    sv status "$SV_DIR" >/dev/null 2>&1 && break
    sleep 0.5
  done
  DECK_PORT="$PORT" "$HOME/.s9-deck/bin/deck-restart"
  exit $?
fi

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

DECK_PORT="$PORT" nohup "$HOME/.s9-deck/bin/start-deck.sh" >/dev/null 2>&1 </dev/null &

for i in $(seq 1 30); do
  if curl -sf "http://127.0.0.1:$PORT/api/health" >/dev/null 2>&1; then
    echo "S9 Deck online na porta $PORT!"
    curl -s "http://127.0.0.1:$PORT/api/health"
    echo ""
    exit 0
  fi
  sleep 0.5
done

echo "ERRO: S9 Deck não respondeu em /api/health na porta $PORT após 15s."
tail -n 40 "$HOME/.s9-deck/logs/s9-deck.log" 2>/dev/null || true
exit 1
'

echo "==> Deploy concluído com sucesso!"
