#!/usr/bin/env bash
# Termux Deck — Módulo opcional de Upscaling com IA Neural (NCNN + Vulkan GPU)
# Compatível com qualquer dispositivo Android (aarch64) com Termux.
set -euo pipefail

DECK_DIR="${S9_DECK_DIR:-$HOME/.s9-deck}"
MODEL_DIR="$DECK_DIR/models/upscaler"
MODEL_URL="https://github.com/xinntao/Real-ESRGAN/releases/download/v0.2.5.0/realesrgan-ncnn-vulkan-20220424-ubuntu.zip"

if [ -z "${PREFIX:-}" ] || [ ! -d "/data/data/com.termux/files/usr" ]; then
  echo "Erro: execute este script dentro do Termux (Android)." >&2
  exit 1
fi

ARCH="$(uname -m 2>/dev/null || echo unknown)"
if [ "$ARCH" != "aarch64" ]; then
  echo "Aviso: arquitetura detectada '$ARCH' (recomendado: aarch64). Continuando..."
fi

echo "==> [1/3] Verificando pacotes Vulkan/NCNN sem remover ffmpeg..."
SIM_OUT="$(apt-get install -s vulkan-loader-android libncnn 2>&1 || true)"
if printf '%s\n' "$SIM_OUT" | grep -qE "^Remv ffmpeg\b"; then
  echo "Erro: a instalação de vulkan-loader-android/libncnn tentaria remover ffmpeg. Abortado com segurança." >&2
  exit 1
fi

pkg update -y
DEBIAN_FRONTEND=noninteractive apt-get install -y -o Dpkg::Options::="--force-confnew" \
  vulkan-loader-android libncnn curl unzip

echo "==> [2/3] Baixando modelo leve Real-ESRGAN (realesr-animevideov3-x2)..."
mkdir -p "$MODEL_DIR"
TMPZ="$(mktemp "${TMPDIR:-/data/data/com.termux/files/usr/tmp}/esrgan_XXXXXX.zip")"
trap 'rm -f "$TMPZ"' EXIT
curl -fL --retry 2 -o "$TMPZ" "$MODEL_URL"
unzip -o -j "$TMPZ" "models/realesr-animevideov3-x2.param" "models/realesr-animevideov3-x2.bin" -d "$MODEL_DIR/"
chmod 600 "$MODEL_DIR/realesr-animevideov3-x2.param" "$MODEL_DIR/realesr-animevideov3-x2.bin"

echo "==> [3/3] Detectando GPU Vulkan / CPU NEON..."
python3 - <<'PY'
import ncnn
count = ncnn.get_gpu_count()
if count > 0:
    for i in range(count):
        name = ncnn.get_gpu_info(i).device_name()
        print(f"  GPU [{i}]: {name}")
else:
    print("  Nenhuma GPU Vulkan exposta — será usado fallback CPU NEON.")
PY

echo "✔ Módulo IA Upscaler instalado em $MODEL_DIR"
echo "  Reinicie o painel (deck-restart) se ele já estiver em execução."
