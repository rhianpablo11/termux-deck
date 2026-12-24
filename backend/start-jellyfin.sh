#!/data/data/com.termux/files/usr/bin/sh
set -e

PREFIX="${PREFIX:-/data/data/com.termux/files/usr}"
export PATH="$PREFIX/bin:$PATH"
PY_SITE="$(python3 -c 'import sysconfig; print(sysconfig.get_path("purelib"))' 2>/dev/null || true)"
if [ -n "$PY_SITE" ]; then
    export PYTHONPATH="$PY_SITE${PYTHONPATH:+:$PYTHONPATH}"
fi

MEDIA_DIR="${MEDIA_DIR:-$HOME/Downloads/media}"
mkdir -p "$MEDIA_DIR"

exec python3 "$PREFIX/bin/proot-distro" login \
    --shared-tmp \
    --bind "$MEDIA_DIR:/media" \
    debian -- /usr/local/bin/run-jellyfin.sh
