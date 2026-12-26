# Termux Deck

![Platform](https://img.shields.io/badge/Android-8%2B-3DDC84?logo=android&logoColor=white)
![Termux](https://img.shields.io/badge/Termux-F--Droid-000000)
![Backend](https://img.shields.io/badge/FastAPI-Python%203.10%2B-009688?logo=fastapi&logoColor=white)
![Frontend](https://img.shields.io/badge/React%20%2B%20TypeScript-Vite-61DAFB?logo=react&logoColor=black)
![Security](https://img.shields.io/badge/Vault-AES--256--GCM-F59E0B)
![AI Module](https://img.shields.io/badge/IA%20Upscaler-NCNN%20Vulkan%20(Opcional)-8B5CF6)

Transforme qualquer smartphone ou tablet **Android com Termux** em um **servidor doméstico completo, rápido e privado**, com painel estilo **Portainer** acessível na rede local (**LAN**) ou de qualquer lugar via **Tailscale**.

Leve (~50 MB de RAM em repouso), resiliente (auto-recuperação via `runsv`), com tema **Claro / Escuro / Sistema**, **6 cores de destaque**, **controle multi-usuário** e instalador automático de 1 comando.

---

## Destaques

- **Leve e eficiente:** o painel consome ~50 MB de RAM em idle; serviços pesados (como Jellyfin) e ferramentas de mídia rodam **sob demanda**.
- **Detecção real de serviços:** monitora processos do sistema (`/proc` + portas TCP), exibe PID/RAM reais, auto-start controlado e protege o `sshd` contra parada acidental.
- **Player próprio + Legendas + Upscaling:** reprodução fluida com prévia na barra de tempo, legendas sincronizadas (locais, embutidas e OpenSubtitles) e **upscaling em segundo plano (`HD → 1080p / 2K / 4K`)** com prévia comparativa **Antes vs Depois** (zoom, pinça, tela cheia e cortina deslizável).
- **Cofre Seguro em dois níveis:** **Espaço Isolado (Opção A)** instantâneo e **AES-256-GCM (Opção B)** em blocos de 256 KB cifrando nome e conteúdo — com sessão **isolada por dispositivo/navegador**.
- **Módulo de IA opcional:** super-resolução neural `2×` via **NCNN + Vulkan GPU** (Adreno, Mali, Xclipse ou fallback CPU NEON) instalada à parte via `scripts/install-ai-upscaler.sh`, mantendo a instalação base enxuta.
- **Pronto para vários dispositivos:** instalador idempotente (`install.sh`) que detecta automaticamente hardware, RAM, IP de LAN/Tailscale e supervisiona o painel com `runsv`.

---

## Funcionalidades

| Aba | O que faz |
|---|---|
| **Dashboard** | Telemetria em tempo real (CPU/load, RAM, armazenamento, bateria, temperatura, uptime), **alerta rápido quando o Cofre está destrancado** (com botão **Trancar agora**) e cartões dos serviços com botão direto **Abrir**. |
| **Serviços** | Gerenciamento real de processos, `Start`/`Stop`/`Restart`, `Auto-start`, proteção do SSH, descoberta automática por porta e cadastro/edição de novos serviços pela interface. |
| **Cinema** | Controle sob demanda do **Jellyfin** (via `proot-distro` Debian) para economizar RAM quando não estiver assistindo, com ajuste automático de heap `.NET` conforme a memória do aparelho. |
| **Downloader** | Download via `yt-dlp` + `ffmpeg` + scraper para páginas com `iframe`/JWPlayer (HLS/DASH, JS empacotado `p,a,c,k,e,d`, validação `Range`), seletor de pasta, **destino direto no Cofre com desbloqueio inline** e **automação Opção A → B (AES-256)** ao concluir. |
| **Torrents** | Interface integrada ao **Transmission** via JSON-RPC (magnets, URLs, upload `.torrent`), controle de velocidade/fila, **download direto no Cofre Opção A** com **automação para AES-256**, privacidade total (torrents do Cofre ficam 100% ocultos quando trancado) e endurecimento opcional da porta `9091`. |
| **Arquivos** | Explorador web com **Lista/Grade**, upload/download, editor de texto, **extração segura de `.zip`, `.rar`, `.7z` e `.tar.*`** (protegida contra Zip Slip, symlinks e bombas), miniaturas rápidas (`Pillow` + EXIF), prévias animadas WebP, breadcrumbs copiáveis, **player próprio (`DeckVideoPlayer`)** com tela cheia, zoom/pinça + pan, `Fit/Fill`, **Realce HD+** (GPU cliente), **legendas (`CC`)** com ajuste de offset/tamanho e busca **OpenSubtitles**, **Modo Compatível** ao vivo (`ffmpeg`) e **Upscaling HD+ / 4K** com prévia comparativa. |
| **Cofre Seguro** | Dois níveis com senha própria e auto-trava: **Opção A** (Espaço Isolado com Lista/Grade, extração segura, legendas, miniaturas privadas e upscaling em 2º plano) e **Opção B** (`AES-256-GCM` cifrando nome e conteúdo em disco, sem cache). Permite mover/copiar entre **A ↔ B** e **Servidor ↔ Cofre**. |
| **Ferramentas (WASM)** | Suporte self-hosted via `serve-webapp.py` (com headers COOP/COEP e baixo uso de RAM) para apps estáticos como **VERT**, **BentoPDF** e **Squoosh**. |
| **Terminal** | Terminal interativo PTY via WebSocket (`xterm.js`) com barra de teclas rápidas para uso no celular. |
| **Logs** | Streaming em tempo real via SSE dos logs individuais de cada serviço. |
| **Sistema** | Versão do painel, hardware/rede, **Aparência (Sistema / Claro / Escuro)** + **6 temas de cor**, **Tour Guiado & Manual de Uso**, **Teste de Velocidade da Rede**, **Minha Conta** e **Configurações Avançadas** (permissionada via `advanced_settings`): Cache LRU, pré-geração em lote, legendas automáticas, **Upscaling Automático (Watch Folders + proteção térmica)** e gestão multi-usuário. |

---

## Arquitetura & Como Funciona

```text
  Navegador (PC ou Celular — LAN / Tailscale)
                       │
                       ▼  HTTP / Range 206 / SSE / WebSocket
     ┌───────────────────────────────────────────────────┐
     │     Termux Deck  —  FastAPI + Uvicorn (:8000)     │
     │         Supervisionado por runsv (auto-restart)   │
     └────┬──────────┬──────────┬──────────┬─────────────┘
          │          │          │          │
          ▼          ▼          ▼          ▼
     Serviços    Arquivos &   Cofre      Downloads &
   (/proc + TCP)   Mídia     (A & B)      Cinema
    • sshd       • Pillow    • Opção A   • Transmission
    • ftp        • WebP LRU    Isolada   • yt-dlp + Scraper
    • custom     • ffmpeg    • Opção B   • Jellyfin (proot)
                 • Upscaler   AES-256    • WASM Apps
                 • IA (opc.)
```

### Por baixo dos panos
- **Streaming fluido (`SmartGZip` + `HTTP 206`):** JSON/HTML/JS são comprimidos com GZip, enquanto vídeos/áudios/prévias pulam compressão e usam buffer de `512 KB` para *seek* instantâneo.
- **Cache inteligente LRU:** miniaturas e prévias animadas respeitam limite configurável (`20–500 MB`), sobrescrevendo automaticamente os itens menos usados. Semáforos isolam o processamento (máx. 1 prévia pesada por vez) para evitar picos de RAM/OOM.
- **Upscaling seguro (DSP + IA modular):**
  - Os perfis DSP (**Restauração SD**, **Rápido**, **Cinema HD+**, **Nitidez Máx**) usam `ffmpeg` (`deblock`, `hqdn3d`, `Lanczos`/`Spline`, `FidelityFX CAS`) com `HEVC`/`H.264`, **limite inteligente de bitrate (`maxrate`)** proporcional ao original (evitando arquivos gigantes), prioridade baixa (`nice 15`) e **proteção térmica da bateria**.
  - A **prévia comparativa Antes vs Depois** roda **assincronamente** com barra de progresso, cria espelho H.264 sem perda visual para prévias HEVC (compatibilidade total em navegadores), **fica salva por 2 horas** (acessível de qualquer dispositivo autenticado) e inclui **zoom/pinça `1×–6×`**, **tela cheia**, **cortina deslizável**, **botão "Segurar: Original"** e sincronia quadro a quadro.
  - Tarefas do **Cofre Opção A** continuam processando mesmo após trancar o Cofre, permanecendo ocultas até o próximo desbloqueio.
- **Legendas sincronizadas:** detecta sidecars (`.srt`/`.vtt`/`.ass`/`.ssa`) e faixas embutidas (`.mkv` via `ffprobe`), converte para `WebVTT` com detecção automática de codificação (`UTF-8`/`cp1252`/`latin-1`), aplica offset ao vivo e busca no OpenSubtitles salvando `.srt` ao lado do vídeo (compatível com o player e o Jellyfin).

---

## Segurança & Privacidade

- **Autenticação robusta:** senhas com hash `PBKDF2`, sessões em cookie `HttpOnly` + `SameSite=Lax`, *rate limiting* contra força bruta e invalidação imediata de sessões antigas (`token_version`) ao trocar a senha.
- **Controle de acesso (RBAC):** permissões por usuário para cada aba, escopo de arquivos (`full` / `media` / `custom`) e permissão dedicada `advanced_settings`.
- **Cofre Seguro por dispositivo:** a chave **AES-256-GCM** fica **somente em RAM**, vinculada à sessão individual de cada navegador/dispositivo (destrancar no celular não destranca no PC), e é limpa na auto-trava, logout ou troca de senha.
- **Cofre discreto:** enquanto trancado (ou para contas sem permissão), itens, downloads, torrents, tarefas e prévias do Cofre ficam **100% ocultos** e protegidos com `403`/`423`. Ao trancar, o cache de prévias do Cofre é apagado automaticamente.
- **Endurecimento de plataforma:**
  - Extração de compactados com bloqueio de **Zip Slip**, symlinks/arquivos especiais e limite contra *zip bombs*;
  - Allowlist estrita de hosts no download de legendas (anti-SSRF);
  - Validação de `Origin` no WebSocket do Terminal (anti-CSWSH);
  - Bloqueio de diretórios internos sensíveis (`~/.s9-deck`, `auth.json`, `secrets.json`) no explorador e no upscaler;
  - Headers HTTP `X-Content-Type-Options: nosniff`, `X-Frame-Options: SAMEORIGIN`, `Referrer-Policy: same-origin` e `Cache-Control: private, no-store` no Cofre.

---

## Pré-requisitos

- Qualquer smartphone ou tablet **Android 8+** com **Termux** instalado pelo **[F-Droid](https://f-droid.org/packages/com.termux/)** *(não use a versão desatualizada da Play Store)*.
- Recomendado (opcional):
  - **Termux:API** (F-Droid) — leitura extra de bateria/sensores e `termux-wake-lock`.
  - **Termux:Boot** (F-Droid) — inicialização automática ao ligar o aparelho.
  - **Tailscale** — acesso remoto criptografado fora de casa sem abrir portas no roteador.

---

## Instalação rápida no Termux

Dentro do **Termux**:

```bash
pkg update -y && pkg install -y git
git clone <URL_DO_REPOSITORIO> termux-deck
cd termux-deck
bash install.sh
```

O instalador é interativo, idempotente (nunca sobrescreve suas configurações ou Cofre já existentes) e instala automaticamente `python-cryptography`, `python-pillow`, `7zip` e `unrar`.

### Instalação automática por flags

```bash
# Instalação padrão sem perguntas (Downloader + Transmission + auto-start)
bash install.sh -y

# Com Jellyfin (Debian via proot-distro), FTP e módulo opcional de IA Neural 2×
bash install.sh -y --with-jellyfin --with-ftp --with-ai-upscaler

# Em outra porta e forçando rebuild do frontend
bash install.sh -y --port 8080 --rebuild
```

| Flag | Descrição |
|---|---|
| `-y`, `--non-interactive` | Executa sem prompts usando padrões seguros |
| `--port <PORTA>` | Porta web do painel (padrão: `8000`) |
| `--with-jellyfin` | Instala `proot-distro` + Debian + Jellyfin com limite de RAM automático |
| `--with-transmission` | Instala e cadastra o `transmission-daemon` |
| `--with-ftp` | Instala `pyftpdlib` na porta `2121` com usuário atual e senha aleatória em `secrets.json` |
| `--with-ai-upscaler` | Instala o módulo opcional de **IA Neural 2×** (`vulkan-loader-android` + `libncnn` + modelo Real-ESRGAN leve) |
| `--no-downloader` | Não instala `yt-dlp` nem `ffmpeg` |
| `--no-boot` | Não modifica `~/.bashrc` nem `~/.termux/boot/start-services.sh` |
| `--rebuild` | Recompila `frontend/dist/` mesmo se já existir |

### Módulo Opcional: IA Neural 2× (Vulkan GPU)

Para manter a instalação base leve e compatível com qualquer aparelho, o upscaling neural (`Real-ESRGAN` via `ncnn`) é um **módulo independente**. Você pode instalá-lo a qualquer momento sem reinstalar o painel:

```bash
bash scripts/install-ai-upscaler.sh
deck-restart
```

O script verifica que o `ffmpeg` não será removido, baixa o modelo leve `realesr-animevideov3-x2` (~1.2 MB) e detecta automaticamente a GPU Vulkan do aparelho (Adreno, Mali, Xclipse) — com fallback para CPU NEON.

### Ampliação de Imagens (IA Neural + DSP)

Com **Pillow** (e opcionalmente o módulo de IA acima), você pode ampliar fotos **2× ou 4×** diretamente em **Arquivos** ou no **Cofre (Opção A)** — pelo botão de varinha na lista/grade ou dentro do visualizador:
- **Modos:** **IA Neural** (`Real-ESRGAN` em subprocesso dedicado para não reter VRAM/RAM no painel), **Foto HD+** (denoise bilateral + Lanczos + Unsharp) e **Rápido** (Lanczos + nitidez).
- **Comparador Antes/Depois** com cortina deslizável, lado a lado, zoom/pinça `1×–6×` e botão **Segurar: Original** — reaproveitando a prévia instantaneamente ao salvar a cópia.

### Worker Externo (PC / GPU Auxiliar — Zero-Rastro)

Para vídeos pesados, você pode conectar qualquer computador (Windows, Linux, macOS ou WSL) como **motor auxiliar de upscaling** sem tirar seus arquivos finais do servidor:
1. Em **Sistema → Configurações Avançadas → Workers Externos**, gere um token Bearer dedicado (`tdw_...`) com permissão mínima e controle de acesso ao **Cofre**.
2. No PC, configure e gerencie com o comando **`deck-worker`** (ver [worker/README.md](worker/README.md)):
   ```bash
   # Linux / WSL / macOS
   ./worker/deck-worker setup
   deck-worker configure --server http://<IP-DO-SERVIDOR>:8000 --token tdw_SEU_TOKEN
   deck-worker start      # liga em 2º plano (use 'toggle' ou 'stop' para desligar)
   ```
   *(Você também pode pausar/reativar qualquer PC remotamente em 1 toque pelo botão **Ativo / Pausado** no painel.)*
3. Ao enfileirar um vídeo, o modal exibe **estimativas lado a lado (`Servidor` vs `Worker PC`)** calibradas automaticamente pelo micro-benchmark do PC e permite escolher **Automático**, **Este servidor** ou **Worker PC**.
4. **Zero-rastro local:** no Linux prioriza `/dev/shm` (RAM); ao concluir, cancelar ou pressionar `Ctrl+C`, realiza sobrescrita com zeros (sempre obrigatória no Cofre) e apaga a pasta temporária, sem jamais gravar logs ou nomes do Cofre no PC.

---

## Primeiro acesso & comandos CLI

1. Abra o endereço exibido ao final da instalação (ex.: `http://<IP-DO-CELULAR>:8000`).
2. Crie a conta de **administrador**.
3. **Comandos rápidos no terminal do Termux (ou via SSH):**
   ```bash
   deck-status                         # status do runsv, /api/health, RAM e portas
   deck-restart                        # reinicia o painel com segurança
   deck-passwd                         # altera a senha do admin
   deck-passwd --user maria --create   # cria usuário padrão
   deck-passwd --user joao --create --admin
   ```

---

## Supervisão e auto-recuperação (`runsv`)

Quando `termux-services` (`runsvdir`) está ativo, o painel é registrado em `$PREFIX/var/service/s9-deck` e reiniciado **automaticamente em ~1 segundo** caso o processo seja encerrado por pressão de memória do Android.

---

## Desenvolvimento local e deploy via SSH

```bash
# Requisito no PC: Node.js 18+, rsync e alias SSH configurado
./deploy.sh meu-android

# Ou usando variável de ambiente
S9_SSH_HOST=meu-android ./deploy.sh
```

O `deploy.sh` compila `frontend/dist`, sincroniza `backend/` e `frontend/dist/` via `rsync`, instala `python-pillow`, `7zip` e `unrar` se ausentes, configura `runsv`, reinicia o painel e valida `/api/health`.

---

## Estrutura do projeto

```text
.
├── backend/
│   ├── s9_deck/                 # API FastAPI (auth, vault, files, archives, subtitles, upscaler, ai_upscale_worker, downloader, torrents, terminal, logs, telemetry)
│   ├── requirements.txt         # Dependências Python
│   ├── deck-restart             # CLI de reinício seguro
│   ├── deck-status              # CLI de diagnóstico
│   ├── s9-deck-passwd           # CLI de contas (alias: deck-passwd)
│   ├── serve-webapp.py          # Servidor estático leve com COOP/COEP para WASM
│   ├── start-deck.sh            # Daemon com rotação de log
│   └── start-jellyfin.sh        # Wrapper proot-distro para Jellyfin sob demanda
├── frontend/
│   ├── src/
│   │   ├── components/          # DeckVideoPlayer, UpscaleModal, UpscalePreviewCompare, VideoHoverThumb, LoginScreen, WelcomeGuideModal, Modals
│   │   ├── lib/                 # api.ts, types.ts, format.ts, theme.ts
│   │   └── views/               # Dashboard, Services, Cinema, Downloader, Torrents, Files, Vault, Terminal, Logs, System
│   └── index.html               # Bootstrap anti-FOUC do tema
├── scripts/
│   └── install-ai-upscaler.sh   # Módulo opcional de IA Neural 2× (NCNN/Vulkan)
├── deploy.sh                    # Build local + deploy via rsync/SSH + setup runsv
├── install.sh                   # Instalador universal para rodar direto no Termux
└── README.md
```

---

## Solução de problemas

- **Android encerrando o Termux em segundo plano:** desative a otimização de bateria para Termux, Termux:API e Termux:Boot. Em Android 12+, desabilite o *Phantom Process Killer* via ADB (`adb shell device_config put activity_manager max_phantom_processes 2147483647`).
- **Painel não responde:** execute `deck-status` e, se necessário, `deck-restart`.
- **Vídeos `.mkv`/HEVC/AC3 sem som no navegador:** use o botão **Compatível** no player (remux/transcode ao vivo via `ffmpeg`) ou assista pelo **Jellyfin** na aba **Cinema**.
- **Python 3.14 no Termux:** `backend/requirements.txt` já mantém compatibilidade completa (`fastapi==0.115.12` + `pydantic<2`), e pacotes nativos (`python-cryptography`, `python-pillow`, `libncnn`) são instalados via `pkg`.
- **Backup de dados:** todas as configurações, logs e arquivos do Cofre ficam isolados em `~/.s9-deck/` (customizável via `S9_DECK_DIR`), fora do repositório Git.

---

> **Nota de compatibilidade:** por compatibilidade com instalações existentes, o diretório padrão `~/.s9-deck`, o pacote interno `s9_deck`, o formato criptografado `S9VT1` e o comando legado `s9-deck-passwd` permanecem suportados (além dos aliases `deck-passwd`, `deck-status` e `deck-restart`).
