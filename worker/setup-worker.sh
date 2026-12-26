#!/usr/bin/env bash
# Wrapper compatível: delega para ./deck-worker setup
set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
exec "$SCRIPT_DIR/deck-worker" setup
