#!/usr/bin/env bash
# Termux Deck — Instalador universal para qualquer dispositivo Android com Termux
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DECK_DIR="${S9_DECK_DIR:-$HOME/.s9-deck}"
PORT="${DECK_PORT:-8000}"

NON_INTERACTIVE=0
WITH_DOWNLOADER=1
WITH_TRANSMISSION=1
WITH_FTP=0
WITH_JELLYFIN=0
WITH_AI_UPSCALER=0
SETUP_BOOT=1
FORCE_REBUILD=0

# Cores (se stdout for TTY)
if [ -t 1 ]; then
  C_GREEN="\033[1;32m"
  C_CYAN="\033[1;36m"
  C_YELLOW="\033[1;33m"
  C_RED="\033[1;31m"
  C_RESET="\033[0m"
else
  C_GREEN=""; C_CYAN=""; C_YELLOW=""; C_RED=""; C_RESET=""
fi

info()  { printf "${C_CYAN}==>${C_RESET} %s\n" "$*"; }
ok()    { printf "${C_GREEN}✔${C_RESET} %s\n" "$*"; }
warn()  { printf "${C_YELLOW}!${C_RESET} %s\n" "$*"; }
err()   { printf "${C_RED}✖${C_RESET} %s\n" "$*" >&2; }

usage() {
  cat <<'EOF'
Termux Deck — Instalador para Android (Termux)

Uso:
  bash install.sh [opções]

Opções:
  -y, --non-interactive   Usa padrões sem fazer perguntas interativas
  --port <PORTA>          Porta web do painel (padrão: 8000)
  --with-jellyfin         Instala Jellyfin sob demanda via proot-distro (Debian)
  --with-transmission     Instala e registra transmission-daemon (padrão no -y)
  --with-ftp              Instala e registra servidor FTP (pyftpdlib, porta 2121)
  --with-ai-upscaler      Instala módulo opcional de IA Neural 2× (NCNN/Vulkan GPU)
  --no-downloader         Pula instalação do yt-dlp e ffmpeg
  --no-boot               Não altera ~/.bashrc nem ~/.termux/boot/start-services.sh
  --rebuild               Força recompilação do frontend mesmo se dist/ existir
  -h, --help              Mostra esta ajuda
EOF
}

while [ $# -gt 0 ]; do
  case "$1" in
    -y|--non-interactive) NON_INTERACTIVE=1 ;;
    --with-jellyfin)      WITH_JELLYFIN=1 ;;
    --with-transmission)  WITH_TRANSMISSION=1 ;;
    --with-ftp)           WITH_FTP=1 ;;
    --with-ai-upscaler)   WITH_AI_UPSCALER=1 ;;
    --no-downloader)      WITH_DOWNLOADER=0 ;;
    --no-boot)            SETUP_BOOT=0 ;;
    --rebuild)            FORCE_REBUILD=1 ;;
    --port)
      PORT="${2:-}"
      if ! [[ "$PORT" =~ ^[0-9]+$ ]] || [ "$PORT" -lt 1 ] || [ "$PORT" -gt 65535 ]; then
        err "Porta inválida: $PORT"
        exit 1
      fi
      shift
      ;;
    -h|--help) usage; exit 0 ;;
    *) err "Opção desconhecida: $1"; usage; exit 1 ;;
  esac
  shift
done

ask_yn() {
  local prompt="$1"
  local default="$2"
  local hint="[s/N]"
  [ "$default" = "y" ] && hint="[S/n]"
  local ans=""
  read -r -p "$prompt $hint: " ans || true
  ans="$(printf '%s' "$ans" | tr '[:upper:]' '[:lower:]')"
  if [ -z "$ans" ]; then
    [ "$default" = "y" ]
    return
  fi
  [[ "$ans" =~ ^(s|sim|y|yes)$ ]]
}

# 1. Detecta ambiente Termux e hardware
if [ -z "${PREFIX:-}" ] || [ ! -d "/data/data/com.termux/files/usr" ]; then
  warn "Este script foi projetado para rodar dentro do Termux (Android)."
  if [ "$NON_INTERACTIVE" -eq 0 ]; then
    ask_yn "Continuar mesmo assim?" "n" || exit 1
  fi
fi

DEVICE_MODEL="$(getprop ro.product.model 2>/dev/null || uname -n || echo "Android")"
DEVICE_ARCH="$(uname -m 2>/dev/null || echo "unknown")"
TERMUX_USER="$(whoami 2>/dev/null || echo "termux")"
TOTAL_RAM_KB="$(awk '/MemTotal/ {print $2}' /proc/meminfo 2>/dev/null || echo 0)"
TOTAL_RAM_MB="$((TOTAL_RAM_KB / 1024))"

printf "\n${C_GREEN}╔══════════════════════════════════════════════╗${C_RESET}\n"
printf "${C_GREEN}║   Termux Deck — Instalador Universal         ║${C_RESET}\n"
printf "${C_GREEN}╚══════════════════════════════════════════════╝${C_RESET}\n"
echo "  Dispositivo : $DEVICE_MODEL ($DEVICE_ARCH)"
echo "  RAM total   : ${TOTAL_RAM_MB} MB"
echo "  Usuário     : $TERMUX_USER"
echo "  Diretório   : $DECK_DIR"
echo ""

# Prompts interativos
if [ "$NON_INTERACTIVE" -eq 0 ]; then
  read -r -p "Porta web do painel [$PORT]: " input_port || true
  if [ -n "$input_port" ]; then
    if [[ "$input_port" =~ ^[0-9]+$ ]] && [ "$input_port" -ge 1 ] && [ "$input_port" -le 65535 ]; then
      PORT="$input_port"
    else
      err "Porta inválida: $input_port"
      exit 1
    fi
  fi
  ask_yn "Instalar Downloader (yt-dlp + ffmpeg + nodejs)?" "y" && WITH_DOWNLOADER=1 || WITH_DOWNLOADER=0
  ask_yn "Instalar Transmission (cliente Torrent na porta 9091)?" "y" && WITH_TRANSMISSION=1 || WITH_TRANSMISSION=0
  ask_yn "Ativar servidor FTP compatível com PocketMount (pyftpdlib, porta 2121)?" "n" && WITH_FTP=1 || WITH_FTP=0
  ask_yn "Instalar Jellyfin via proot-distro Debian (sob demanda, porta 8096)?" "n" && WITH_JELLYFIN=1 || WITH_JELLYFIN=0
  ask_yn "Configurar auto-start no ~/.bashrc e ~/.termux/boot/?" "y" && SETUP_BOOT=1 || SETUP_BOOT=0
  echo ""
fi

# 2. Pacotes Termux
info "Atualizando índices e instalando pacotes base do Termux..."
if command -v pkg >/dev/null 2>&1; then
  pkg update -y || true
  PKGS=(python openssh openssl curl python-cryptography python-pillow nodejs termux-api procps unzip tar 7zip unrar)
  if [ "$WITH_DOWNLOADER" -eq 1 ]; then
    PKGS+=(ffmpeg libc++)
  fi
  if [ "$WITH_TRANSMISSION" -eq 1 ]; then
    PKGS+=(transmission)
  fi
  if [ "$WITH_JELLYFIN" -eq 1 ]; then
    PKGS+=(proot-distro)
  fi
  pkg install -y "${PKGS[@]}"
  # psutil pré-compilado quando disponível no repositório Termux
  pkg install -y python-psutil 2>/dev/null || true
else
  warn "Comando 'pkg' não encontrado — pulando instalação de pacotes do sistema."
fi

# 3. Dependências Python (compatíveis com Python 3.13 e 3.14+)
info "Instalando dependências Python..."
python3 -m pip install --upgrade pip >/dev/null 2>&1 || true
python3 -m pip install "fastapi==0.115.12" "pydantic<2" uvicorn websockets
if ! python3 -c "import psutil" >/dev/null 2>&1; then
  python3 -m pip install psutil
fi
if [ "$WITH_DOWNLOADER" -eq 1 ]; then
  python3 -m pip install -U yt-dlp
fi
if [ "$WITH_FTP" -eq 1 ]; then
  python3 -m pip install pyftpdlib
fi
ok "Dependências Python verificadas."

# 4. Build do frontend (se necessário)
DIST_INDEX="$ROOT_DIR/frontend/dist/index.html"
if [ "$FORCE_REBUILD" -eq 1 ] || [ ! -f "$DIST_INDEX" ]; then
  info "Compilando frontend (React + TypeScript + Vite)..."
  if ! command -v npm >/dev/null 2>&1; then
    err "npm não encontrado. Instale o pacote 'nodejs' e tente novamente."
    exit 1
  fi
  (
    cd "$ROOT_DIR/frontend"
    if [ -f package-lock.json ]; then
      npm ci --no-audit --no-fund
    else
      npm install --no-audit --no-fund
    fi
    npm run build
  )
  ok "Frontend compilado."
else
  ok "Build do frontend já existe em frontend/dist/ (use --rebuild para recompilar)."
fi

# 5. Copiando arquivos para ~/.s9-deck
info "Instalando aplicação em $DECK_DIR..."
USER_WORKSPACE="$HOME/users/$TERMUX_USER"
mkdir -p "$DECK_DIR/app/backend" "$DECK_DIR/app/frontend/dist" "$DECK_DIR/bin" "$DECK_DIR/logs" \
  "$HOME/Downloads/media/filmes" "$HOME/Downloads/media/series" \
  "$USER_WORKSPACE/Downloads" "$USER_WORKSPACE/media/filmes" "$USER_WORKSPACE/media/series" "$USER_WORKSPACE/media/musicas"
chmod 700 "$DECK_DIR" "$DECK_DIR/bin" "$DECK_DIR/logs" "$HOME/users" "$USER_WORKSPACE" 2>/dev/null || chmod 700 "$DECK_DIR" "$DECK_DIR/bin" "$DECK_DIR/logs"

if command -v rsync >/dev/null 2>&1; then
  rsync -a --delete --exclude '__pycache__' --exclude '*.pyc' "$ROOT_DIR/backend/" "$DECK_DIR/app/backend/"
  rsync -a --delete "$ROOT_DIR/frontend/dist/" "$DECK_DIR/app/frontend/dist/"
else
  rm -rf "$DECK_DIR/app/backend" "$DECK_DIR/app/frontend/dist"
  mkdir -p "$DECK_DIR/app/backend" "$DECK_DIR/app/frontend/dist"
  cp -a "$ROOT_DIR/backend/." "$DECK_DIR/app/backend/"
  cp -a "$ROOT_DIR/frontend/dist/." "$DECK_DIR/app/frontend/dist/"
fi

cp -f "$DECK_DIR/app/backend/start-deck.sh" "$DECK_DIR/bin/start-deck.sh"
cp -f "$DECK_DIR/app/backend/start-jellyfin.sh" "$DECK_DIR/bin/start-jellyfin.sh"
cp -f "$DECK_DIR/app/backend/s9-deck-passwd" "$DECK_DIR/bin/s9-deck-passwd"
cp -f "$DECK_DIR/app/backend/deck-restart" "$DECK_DIR/bin/deck-restart"
cp -f "$DECK_DIR/app/backend/deck-status" "$DECK_DIR/bin/deck-status"
chmod 700 "$DECK_DIR/bin/start-deck.sh" "$DECK_DIR/bin/start-jellyfin.sh" "$DECK_DIR/bin/s9-deck-passwd" "$DECK_DIR/bin/deck-restart" "$DECK_DIR/bin/deck-status"

if [ -n "${PREFIX:-}" ] && [ -d "$PREFIX/bin" ]; then
  ln -sf "$DECK_DIR/bin/s9-deck-passwd" "$PREFIX/bin/s9-deck-passwd"
  ln -sf "$DECK_DIR/bin/s9-deck-passwd" "$PREFIX/bin/deck-passwd"
  ln -sf "$DECK_DIR/bin/deck-restart" "$PREFIX/bin/deck-restart"
  ln -sf "$DECK_DIR/bin/deck-restart" "$PREFIX/bin/s9-deck-restart"
  ln -sf "$DECK_DIR/bin/deck-status" "$PREFIX/bin/deck-status"
  ln -sf "$DECK_DIR/bin/deck-status" "$PREFIX/bin/s9-deck-status"
fi
ok "Arquivos e CLIs (deck-passwd / deck-restart / deck-status) instalados."

# 6. Jellyfin opcional via proot-distro (Debian)
if [ "$WITH_JELLYFIN" -eq 1 ] && command -v proot-distro >/dev/null 2>&1; then
  info "Configurando Jellyfin em container Debian (proot-distro)..."
  # Heap .NET dinâmico: ~25% da RAM total (mín 512 MB, máx 1536 MB)
  HEAP_MB=$((TOTAL_RAM_MB / 4))
  [ "$HEAP_MB" -lt 512 ] && HEAP_MB=512
  [ "$HEAP_MB" -gt 1536 ] && HEAP_MB=1536
  HEAP_HEX="$(printf '%x' $((HEAP_MB * 1024 * 1024)))"

  if ! proot-distro list 2>/dev/null | grep -qE "debian.*installed"; then
    proot-distro install debian
  else
    ok "Container Debian já está instalado."
  fi

  proot-distro login debian -- /bin/sh -c "
    set -e
    export DEBIAN_FRONTEND=noninteractive
    apt-get update
    apt-get install -y --no-install-recommends curl gnupg ca-certificates ffmpeg
    if ! dpkg -s jellyfin-server >/dev/null 2>&1; then
      mkdir -p /etc/apt/keyrings
      curl -fsSL https://repo.jellyfin.org/jellyfin_team.gpg.key | gpg --dearmor --yes -o /etc/apt/keyrings/jellyfin.gpg
      CODENAME=\$(. /etc/os-release && echo \"\$VERSION_CODENAME\")
      ARCH=\$(dpkg --print-architecture)
      echo \"Types: deb
URIs: https://repo.jellyfin.org/debian
Suites: \$CODENAME
Components: main
Architectures: \$ARCH
Signed-By: /etc/apt/keyrings/jellyfin.gpg\" > /etc/apt/sources.list.d/jellyfin.sources
      apt-get update
      apt-get install -y --no-install-recommends jellyfin-server jellyfin-web
    fi
    cat > /usr/local/bin/run-jellyfin.sh <<'JEOF'
#!/bin/sh
export DOTNET_GC_SERVER=0
export DOTNET_GCHeapHardLimit=0x${HEAP_HEX}
export DOTNET_EnableDiagnostics=0
export DOTNET_EnableWriteXorExecute=0
mkdir -p /var/lib/jellyfin /var/cache/jellyfin /var/log/jellyfin /etc/jellyfin
exec /usr/bin/jellyfin \
  --datadir /var/lib/jellyfin \
  --cachedir /var/cache/jellyfin \
  --logdir /var/log/jellyfin \
  --configdir /etc/jellyfin \
  --webdir /usr/share/jellyfin/web \
  --ffmpeg /usr/bin/ffmpeg
JEOF
    chmod 755 /usr/local/bin/run-jellyfin.sh
  "
  ok "Jellyfin instalado (limite .NET heap: ${HEAP_MB} MB)."
fi

# 7. Configuração inicial (NUNCA sobrescreve configs existentes)
GENERATED_FTP_PASS=""
SECRETS_FILE="$DECK_DIR/secrets.json"
SERVICES_FILE="$DECK_DIR/services.json"

if [ ! -f "$SECRETS_FILE" ]; then
  if [ "$WITH_FTP" -eq 1 ]; then
    GENERATED_FTP_PASS="$(python3 -c 'import secrets; print(secrets.token_urlsafe(12))')"
  fi
  python3 - "$SECRETS_FILE" "$GENERATED_FTP_PASS" <<'PY'
import json, os, sys
path, ftp_pass = sys.argv[1], sys.argv[2]
data = {}
if ftp_pass:
    data["FTP_PASSWORD"] = ftp_pass
with open(path, "w", encoding="utf-8") as fh:
    json.dump(data, fh, indent=2)
    fh.write("\n")
os.chmod(path, 0o600)
PY
  ok "Criado $SECRETS_FILE (chmod 600)."
else
  ok "$SECRETS_FILE já existe — preservado."
fi

if [ ! -f "$SERVICES_FILE" ]; then
  python3 - "$SERVICES_FILE" "$HOME" "$DECK_DIR" "$TERMUX_USER" "$WITH_TRANSMISSION" "$WITH_FTP" "$WITH_JELLYFIN" <<'PY'
import json, os, sys
path, home, deck_dir, user, with_tx, with_ftp, with_jf = sys.argv[1:]
with_tx, with_ftp, with_jf = (with_tx == "1"), (with_ftp == "1"), (with_jf == "1")

services = [
    {
        "id": "sshd",
        "name": "SSH Server",
        "description": "Acesso remoto via SSH (protegido contra parada)",
        "command": ["sshd"],
        "match_pattern": "sshd",
        "match_mode": "exact",
        "port": 8022,
        "protocol": "ssh",
        "autostart": True,
        "protected": True,
        "category": "system",
        "has_secrets": False,
        "working_dir": home,
    }
]

if with_tx:
    services.append({
        "id": "transmission",
        "name": "Transmission",
        "description": "Cliente BitTorrent integrado na aba Torrents",
        "command": ["transmission-daemon"],
        "match_pattern": "transmission-daemon",
        "match_mode": "exact",
        "port": 9091,
        "url_path": "/transmission/web/",
        "protocol": "http",
        "autostart": True,
        "protected": False,
        "category": "media",
        "has_secrets": False,
        "working_dir": os.path.join(home, "Downloads"),
    })

if with_ftp:
    ftp_root = os.path.join(home, "users", user)
    services.append({
        "id": "ftp",
        "name": "FTP (PocketMount)",
        "description": "Servidor FTP com escrita na pasta dedicada do usuário",
        "command": [
            "python", "-m", "pyftpdlib", "-w",
            "-p", "2121", "-u", user, "-P", "${FTP_PASSWORD}", "-d", ftp_root
        ],
        "match_pattern": "pyftpdlib",
        "match_mode": "cmdline",
        "port": 2121,
        "protocol": "ftp",
        "autostart": False,
        "protected": False,
        "category": "storage",
        "has_secrets": True,
        "working_dir": ftp_root,
    })

services.append({
    "id": "jellyfin",
    "name": "Jellyfin",
    "description": "Servidor de mídia sob demanda via proot-distro (Debian)",
    "command": [os.path.join(deck_dir, "bin", "start-jellyfin.sh")],
    "match_pattern": "jellyfin",
    "match_mode": "exact",
    "port": 8096,
    "url_path": "/",
    "protocol": "http",
    "autostart": False,
    "protected": False,
    "category": "cinema",
    "has_secrets": False,
    "working_dir": home,
})

with open(path, "w", encoding="utf-8") as fh:
    json.dump(services, fh, indent=2, ensure_ascii=False)
    fh.write("\n")
os.chmod(path, 0o600)
PY
  ok "Criado $SERVICES_FILE (chmod 600)."
else
  ok "$SERVICES_FILE já existe — preservado."
fi

# 8. Auto-start seguro no ~/.bashrc e ~/.termux/boot/start-services.sh
if [ "$SETUP_BOOT" -eq 1 ]; then
  info "Configurando auto-start idempotente..."
  BASHRC="$HOME/.bashrc"
  touch "$BASHRC"
  if [ ! -f "$HOME/.bashrc.bak" ]; then
    cp "$BASHRC" "$HOME/.bashrc.bak"
  fi
  # Remove bloco anterior (se existir) antes de gravar o atualizado
  python3 - "$BASHRC" "$PORT" "$DECK_DIR" <<'PY'
import re, sys
path, port, deck_dir = sys.argv[1], sys.argv[2], sys.argv[3]
content = open(path, "r", encoding="utf-8").read()
content = re.sub(r"\n?# >>> termux-deck >>>.*?# <<< termux-deck <<<\n?", "\n", content, flags=re.S)
block = f"""
# >>> termux-deck >>>
pgrep -x sshd >/dev/null 2>&1 || sshd
command -v termux-wake-lock >/dev/null 2>&1 && termux-wake-lock >/dev/null 2>&1 || true
if [ -x "{deck_dir}/bin/start-deck.sh" ] && ! pgrep -f "uvicorn.*s9_deck\\.app:app" >/dev/null 2>&1; then
  DECK_PORT="{port}" nohup "{deck_dir}/bin/start-deck.sh" >/dev/null 2>&1 </dev/null &
fi
# <<< termux-deck <<<
"""
with open(path, "w", encoding="utf-8") as fh:
    fh.write(content.rstrip() + "\n" + block)
PY

  mkdir -p "$HOME/.termux/boot"
  BOOT_FILE="$HOME/.termux/boot/start-services.sh"
  cat > "$BOOT_FILE" <<EOF
#!/data/data/com.termux/files/usr/bin/sh
command -v termux-wake-lock >/dev/null 2>&1 && termux-wake-lock >/dev/null 2>&1 || true
pgrep -x sshd >/dev/null 2>&1 || sshd
if [ -x "$DECK_DIR/bin/start-deck.sh" ] && ! pgrep -f "uvicorn.*s9_deck\\.app:app" >/dev/null 2>&1; then
  DECK_PORT="$PORT" nohup "$DECK_DIR/bin/start-deck.sh" >/dev/null 2>&1 </dev/null &
fi
EOF
  chmod 700 "$BOOT_FILE"
  ok "Auto-start configurado em ~/.bashrc e ~/.termux/boot/start-services.sh."
fi

# 8b. Módulo opcional de IA Neural 2× (NCNN + Vulkan GPU)
if [ "$WITH_AI_UPSCALER" -eq 1 ] && [ -f "$ROOT_DIR/scripts/install-ai-upscaler.sh" ]; then
  info "Instalando módulo opcional de IA Neural 2×..."
  S9_DECK_DIR="$DECK_DIR" bash "$ROOT_DIR/scripts/install-ai-upscaler.sh" || warn "Falha ao instalar módulo IA (opcional)."
fi

# 8c. Gera código único de instalação se ainda não existir conta admin
SETUP_CODE=""
if [ ! -f "$DECK_DIR/auth.json" ]; then
  SETUP_CODE="$(python3 -c 'import secrets; a=secrets.token_hex(2).upper(); b=secrets.token_hex(2).upper(); print(f"DECK-{a}-{b}")')"
  printf '%s\n' "$SETUP_CODE" > "$DECK_DIR/.setup_code"
  chmod 600 "$DECK_DIR/.setup_code"
  ok "Código único de setup gerado em $DECK_DIR/.setup_code (chmod 600)."
fi

# 9. Inicia o painel (usa runsv se disponível) e valida saúde
info "Iniciando Termux Deck na porta $PORT..."
if command -v sv >/dev/null 2>&1 && [ -d "${PREFIX:-/nonexistent}/var/service" ] && pgrep -f "[/]runsvdir" >/dev/null 2>&1; then
  SV_DIR="$PREFIX/var/service/s9-deck"
  mkdir -p "$SV_DIR"
  cat > "$SV_DIR/run" <<SVEOF
#!/data/data/com.termux/files/usr/bin/sh
export DECK_PORT="$PORT"
exec "$DECK_DIR/bin/start-deck.sh"
SVEOF
  chmod 700 "$SV_DIR/run"
  rm -f "$SV_DIR/down"
  for _i in $(seq 1 16); do
    sv status "$SV_DIR" >/dev/null 2>&1 && break
    sleep 0.5
  done
  DECK_PORT="$PORT" "$DECK_DIR/bin/deck-restart" || true
else
  if pgrep -f "uvicorn.*s9_deck\.app:app" >/dev/null 2>&1; then
    pkill -TERM -f "uvicorn.*s9_deck\.app:app" || true
    sleep 1
  fi
  DECK_PORT="$PORT" nohup "$DECK_DIR/bin/start-deck.sh" >/dev/null 2>&1 </dev/null &
fi

HEALTH_OK=0
for _i in $(seq 1 30); do
  if curl -sf "http://127.0.0.1:$PORT/api/health" >/dev/null 2>&1; then
    HEALTH_OK=1
    break
  fi
  sleep 0.5
done

if [ "$HEALTH_OK" -eq 1 ]; then
  ok "Termux Deck está online!"
else
  warn "O painel ainda não respondeu em /api/health. Confira o log: $DECK_DIR/logs/s9-deck.log"
fi

# Detecta IPs para exibir resumo
LAN_IP="$(ip -4 addr show 2>/dev/null | awk '/inet / && $2 !~ /^127\./ && $2 !~ /^100\./ {split($2,a,"/"); print a[1]; exit}' || true)"
TS_IP="$(ip -4 addr show 2>/dev/null | awk '/inet / && $2 ~ /^100\./ {split($2,a,"/"); print a[1]; exit}' || true)"

printf "\n${C_GREEN}══════════════════════════════════════════════${C_RESET}\n"
printf "${C_GREEN}  Instalação concluída!${C_RESET}\n"
printf "${C_GREEN}══════════════════════════════════════════════${C_RESET}\n"
echo "  Local     : http://127.0.0.1:$PORT"
[ -n "$LAN_IP" ] && echo "  Rede LAN  : http://$LAN_IP:$PORT"
[ -n "$TS_IP" ]  && echo "  Tailscale : http://$TS_IP:$PORT"
echo "  Config    : $DECK_DIR"
echo "  Logs      : $DECK_DIR/logs/s9-deck.log"
echo "  Senhas CLI: deck-passwd (ou s9-deck-passwd)"
if [ -n "$GENERATED_FTP_PASS" ]; then
  echo ""
  echo "  FTP (PocketMount) configurado (autostart desligado por segurança):"
  echo "    Porta   : 2121"
  echo "    Usuário : $TERMUX_USER"
  echo "    Pasta   : $USER_WORKSPACE"
  echo "    Senha   : $GENERATED_FTP_PASS (salva em $SECRETS_FILE)"
  echo "    (Admin pode alterar pasta/autostart em Sistema -> Configurações Avançadas)"
fi
if [ -n "$SETUP_CODE" ]; then
  echo ""
  echo "  Código de 1º acesso (criação do Admin): $SETUP_CODE"
  echo "  (Uso único — apagado automaticamente após criar a conta.)"
fi
echo ""
echo "  Abra o endereço no navegador para criar sua conta de administrador!"
