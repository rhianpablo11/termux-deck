#!/data/data/com.termux/files/usr/bin/sh
set -e

PREFIX="${PREFIX:-/data/data/com.termux/files/usr}"
export PATH="$PREFIX/bin:$PATH"
export S9_DECK_DIR="${S9_DECK_DIR:-$HOME/.s9-deck}"
export S9_DECK_FRONTEND_DIST="${S9_DECK_FRONTEND_DIST:-$S9_DECK_DIR/app/frontend/dist}"
export PYTHONPATH="$S9_DECK_DIR/app/backend"
DECK_PORT="${DECK_PORT:-8000}"

LOG_DIR="$S9_DECK_DIR/logs"
LOG_FILE="$LOG_DIR/s9-deck.log"
mkdir -p "$LOG_DIR"
chmod 700 "$S9_DECK_DIR" "$LOG_DIR" 2>/dev/null || true

# Rotação simples se > 2 MB
if [ -f "$LOG_FILE" ]; then
    FILE_SIZE=$(wc -c < "$LOG_FILE" 2>/dev/null || echo 0)
    if [ "$FILE_SIZE" -gt 2097152 ]; then
        mv -f "$LOG_FILE" "$LOG_FILE.1" 2>/dev/null || true
    fi
fi

# Evita subir segunda instância se já estiver rodando
if pgrep -f "uvicorn.*s9_deck\.app:app" >/dev/null 2>&1; then
    exit 0
fi

cd "$S9_DECK_DIR/app/backend"
exec python -m uvicorn s9_deck.app:app --host 0.0.0.0 --port "$DECK_PORT" --log-level info >> "$LOG_FILE" 2>&1
