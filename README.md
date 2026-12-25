# Termux Deck

Painel pessoal de gerenciamento estilo **Portainer** para transformar qualquer smartphone ou tablet **Android com Termux** em um servidor doméstico leve, rápido, resiliente e moderno.

Originalmente desenvolvido para um Galaxy S9, hoje o **Termux Deck** é genérico, detecta automaticamente o hardware, a RAM disponível, os IPs de LAN/Tailscale e conta com instalador automático (`install.sh`), supervisão com auto-restart (`runsv`) e tema **Claro / Escuro / Sistema**.

---

## Funcionalidades

| Aba | O que faz |
|---|---|
| **Dashboard** | Telemetria em tempo real (CPU/load, RAM, armazenamento, bateria, temperatura, uptime), **banner de alerta quando o Cofre está destrancado** (com botão **Trancar agora**) e controle rápido dos serviços. |
| **Serviços** | Gerenciamento real de processos (`/proc` + verificação TCP), `Start`/`Stop`/`Restart`, `Auto-start`, proteção contra parada acidental (`sshd`), descoberta automática por porta e cadastro de novos serviços pela UI. |
| **Cinema** | Controle sob demanda do **Jellyfin** (via `proot-distro` Debian) para economizar RAM quando não estiver assistindo, com limite de heap `.NET` ajustado à memória do aparelho. |
| **Downloader** | Download via `yt-dlp` + `ffmpeg` + `node`, scraper avançado para `iframe`/JWPlayer (incluindo JS empacotado `p,a,c,k,e,d` e verificação `Range`), autocompletar de pasta, **download direto para o Cofre com desbloqueio inline ao escolher destino**, **privacidade estrita e discreta** (sem avisos no histórico quando trancado) e **automação Opção A → B (AES-256)** ao concluir. |
| **Torrents** | Interface integrada ao **Transmission** via JSON-RPC (magnets, URLs, upload `.torrent`), **opção de baixar direto no Cofre (Opção A)** com **desbloqueio inline discreto ao escolher destino** e **automação para mover automaticamente para Opção B (AES-256) ao concluir** (**torrents do Cofre ficam 100% ocultos do histórico quando trancado ou sem permissão**), controle de velocidade/fila e segurança da porta `9091` recolhida em **Configurações avançadas**. |
| **Arquivos** | Explorador web completo iniciando na Home do Termux (`~`), visualização em **Lista/Grade** (com ações completas de Download, Cofre, **Extrair compactados `.zip`/`.rar`/`.7z`/`.tar.*`** com proteção contra Zip Slip/symlinks/bombas, Renomear/Mover e Excluir em ambos os modos), **miniaturas ultrarrápidas via Pillow + EXIF**, **prévias animadas 2D WebP sob demanda**, breadcrumbs clicáveis com **copiar caminho**, editor de texto, **player próprio (`DeckVideoPlayer`) com tela cheia completa**, HUD touch estável sem piscar, **menu de Zoom/Tela** (`Fit`/`Fill`/`1.25×–2.5×` + pinça livre com pan), **menu Realce HD+** (nitidez/contraste GPU com 0% CPU no servidor), **legendas sincronizadas (`CC`)** (sidecar `.srt`/`.vtt`/`.ass`, embutidas do MKV via `ffprobe`, ajuste de offset/tamanho e busca/download no **OpenSubtitles**), prévia flutuante estilo YouTube ao deslizar na barra, duplo toque `±10s`, velocidade (`0.5×–2×`), volume/mute síncrono com aviso de autoplay, PiP, `SmartGZip` + `HTTP 206` (`512 KB`) e **Modo Compatível** ao vivo via `ffmpeg` com ativação automática quando o codec não é suportado. |
| **Cofre Seguro** | Dois níveis independentes protegidos por senha própria, **sessão isolada por dispositivo/navegador** (destrancar no celular não destranca no PC) e auto-trava: **Opção A** (Espaço Isolado com **Lista/Grade**, **extração segura de compactados**, **legendas locais/embutidas**, miniaturas privadas, prévia animada e barra de seek com preview) e **Opção B** (criptografia **AES-256-GCM** em blocos de 256 KB cifrando nome e conteúdo, sem cache em disco). Limpeza automática de blobs de prévia da memória ao trancar. Permite mover/copiar entre **A ↔ B** e **Servidor ↔ Cofre**. |
| **Ferramentas (WASM)** | Integração self-hosted estática via `serve-webapp.py` (baixo uso de RAM) para **VERT** (conversor), **BentoPDF** (editor PDF) e **Squoosh** (compressor de imagens). |
| **Terminal** | Terminal interativo PTY via WebSocket (`xterm.js`) com teclas rápidas para uso no celular. |
| **Logs** | Streaming em tempo real via SSE dos logs individuais de cada serviço (`~/.s9-deck/logs/`). |
| **Sistema** | Exibição da **versão do painel (`v1.5.0`)**, hardware/rede, seletor de **Aparência (Sistema / Claro / Escuro)** e **Cor de destaque / Tema** (`Esmeralda`, `Oceano`, `Violeta`, `Âmbar`, `Rosa`, `Grafite`), **Ajuda / Tour Guiado de boas-vindas & Manual de Uso** (filtrados por permissão), **Teste de Velocidade da Rede & Qualidade de Vídeo**, **Minha Conta**, e área separada **Configurações Avançadas** (**permissionada via RBAC `advanced_settings`** e recolhida por padrão) reunindo **Cache de Miniaturas & Prévias**, **Cache automático inteligente LRU** (ao abrir pasta e para arquivos novos), **Legendas automáticas (OpenSubtitles)**, **Upscaling em segundo plano (HD → Full HD / 2K / 4K)** em **Arquivos e Cofre Opção A** (oculto quando trancado; continua rodando em 2º plano) com **HEVC/H.264**, controle inteligente de bitrate, **tempo estimado por opção**, **Restauração SD (`deblock`)**, **IA Neural 2× (NCNN/Vulkan Adreno)**, **prévia comparativa assíncrona Antes/Depois**, **Watch Folders** e proteção térmica da bateria, **Pré-geração por pasta**, **Configuração de Prévias & Mídia** e **Gestão multi-usuário (Admin)**. |

> **Tema & Cor de Destaque:** por padrão o painel segue automaticamente a preferência do sistema operacional (`prefers-color-scheme`), sem *flash* ao carregar, podendo alternar o modo (`Sistema`/`Claro`/`Escuro`) e a paleta de cor (`Esmeralda`, `Oceano`, `Violeta`, `Âmbar`, `Rosa` ou `Grafite`) em **Sistema → Aparência**.

---

## Pré-requisitos

- Qualquer aparelho **Android 8+** com **Termux** instalado pelo **[F-Droid](https://f-droid.org/packages/com.termux/)** *(não use a versão desatualizada da Google Play)*.
- Recomendado (opcional):
  - **Termux:API** (F-Droid) — leitura extra de bateria/sensores e `termux-wake-lock`.
  - **Termux:Boot** (F-Droid) — inicia o painel automaticamente ao ligar o celular.
  - **Tailscale** — acesso remoto seguro fora de casa sem abrir portas no roteador.

---

## Instalação rápida no Termux

Dentro do **Termux** no seu Android:

```bash
pkg update -y && pkg install -y git
git clone <URL_DO_REPOSITORIO> termux-deck
cd termux-deck
bash install.sh
```

O instalador é interativo, idempotente (nunca sobrescreve suas configurações ou Cofre já existentes) e instala automaticamente `python-cryptography` e `python-pillow` (para miniaturas de fotos rápidas).

### Instalação automática por flags

```bash
# Instalação padrão sem perguntas (Downloader + Transmission + auto-start)
bash install.sh -y

# Com Jellyfin (Debian via proot-distro) e FTP compatível com PocketMount
bash install.sh -y --with-jellyfin --with-ftp

# Em outra porta e forçando rebuild do frontend
bash install.sh -y --port 8080 --rebuild

# Módulo opcional de IA Neural 2× (NCNN + Vulkan GPU) em qualquer Android
bash scripts/install-ai-upscaler.sh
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

---

## Primeiro acesso & comandos CLI

1. Abra o endereço exibido ao final da instalação (ex.: `http://<IP-DO-CELULAR>:8000`).
2. Na primeira visita, crie o usuário e senha de **administrador**.
3. **Comandos disponíveis diretamente no terminal do Termux (ou via `ssh`):**
   ```bash
   deck-status                # status do runsv, /api/health, RAM do uvicorn e portas abertas
   deck-restart               # reinicia o painel de forma segura (via runsv ou manual)
   deck-passwd                # altera senha do admin (alias de s9-deck-passwd)
   deck-passwd --user maria --create
   deck-passwd --user joao --create --admin
   ```
4. **Jellyfin (aba Cinema):** organize sua biblioteca em `~/Downloads/media/filmes` e `~/Downloads/media/series`. Dentro do Debian do Jellyfin, essa pasta é montada em `/media`.
5. **Transmission (aba Torrents):** use o card de segurança (visível apenas para admin) para ativar senha RPC e/ou restringir a porta `9091` ao loopback (`127.0.0.1`). Quando restrito, o botão **Abrir** do card no Dashboard leva direto para a aba interna **Torrents**.
6. **Cofre Seguro:** configure uma senha exclusiva na aba **Cofre**. A chave AES-256-GCM fica apenas em RAM por **sessão de dispositivo/navegador** (destrancar no celular não destranca no PC) e é apagada automaticamente no tempo de auto-trava, logout, troca de senha ou remoção de permissão.
7. **Prévias & Cache (Admin):** em **Sistema**, você pode configurar a quantidade de quadros (dinâmica por duração ou fixa de `4–48`), a qualidade/velocidade (`160×120`, `200×150`, `240×180`), o tempo por quadro, o crossfade, o limite do cache (`20–500 MB`), limpar o cache ou **pré-gerar uma pasta inteira** (Servidor ou Cofre A) em segundo plano.

---

## Supervisão e auto-recuperação (`runsv`)

Quando `termux-services` (`runsvdir`) está ativo no aparelho, o `deploy.sh` registra automaticamente o serviço `$PREFIX/var/service/s9-deck`.

- Se o processo do painel morrer (por exemplo, por pressão de memória do Android), o `runsv` o reinicia **automaticamente em ~1 segundo**.
- Além disso, o backend usa semáforos isolados (máx. 1 prévia multi-quadro por vez, com redução automática para vídeos 4K) para evitar picos de RAM e OOM.
- Para checar ou reiniciar manualmente: `deck-status` e `deck-restart` (ou `sv status "$PREFIX/var/service/s9-deck"`).

---

## Desenvolvimento local e deploy via SSH

Se você desenvolve no PC/WSL e envia para o Android via SSH:

```bash
# Requisito no PC: Node.js 18+, rsync e alias SSH configurado (ex.: ssh meu-android)
./deploy.sh meu-android

# Ou usando a variável de ambiente padrão
S9_SSH_HOST=meu-android ./deploy.sh
```

O `deploy.sh` compila o frontend (`frontend/dist`), sincroniza `backend/` e `frontend/dist/` via `rsync`, instala `python-pillow` e dependências Python se necessário, configura o serviço `runsv` (`s9-deck`), instala os CLIs (`deck-passwd`, `deck-restart`, `deck-status`), reinicia o painel e valida `/api/health`.

---

## Estrutura do projeto

```text
.
├── backend/
│   ├── s9_deck/              # API FastAPI (auth, vault, files, downloader, torrents, terminal, logs, telemetry)
│   ├── requirements.txt      # Dependências Python (pin fastapi==0.115.12 p/ Python 3.14)
│   ├── deck-restart          # CLI para reiniciar o painel (via runsv ou manual)
│   ├── deck-status           # CLI de diagnóstico (runsv, health, RSS, portas)
│   ├── s9-deck-passwd        # CLI de contas e senhas (symlink: deck-passwd)
│   ├── serve-webapp.py       # Servidor estático leve com COOP/COEP para apps WASM
│   ├── start-deck.sh         # Daemon de inicialização com rotação de log
│   └── start-jellyfin.sh     # Wrapper proot-distro para Jellyfin sob demanda
├── frontend/
│   ├── src/
│   │   ├── components/       # DeckVideoPlayer, VideoHoverThumb, LoginScreen, ServiceCard, LogViewer, LogDrawer, Modals
│   │   ├── lib/              # api.ts, types.ts, format.ts, theme.ts
│   │   └── views/            # Dashboard, Services, Cinema, Downloader, Torrents, Files, Vault, Terminal, Logs, System
│   └── index.html            # Bootstrap anti-FOUC do tema (Sistema / Claro / Escuro)
├── deploy.sh                 # Build local + deploy remoto via rsync/SSH + setup runsv
├── install.sh                # Instalador universal para rodar direto no Termux
└── README.md
```

---

## Dicas e solução de problemas

- **Android matando o Termux em segundo plano:** desative a otimização de bateria para o Termux (e Termux:Boot/API) nas configurações do Android. Em Android 12+, considere desabilitar o *Phantom Process Killer* via ADB (`adb shell device_config put activity_manager max_phantom_processes 2147483647`).
- **Se o painel não abrir:** rode `deck-status` no Termux (ou `ssh s9 deck-status`) e, se necessário, `deck-restart`.
- **Vídeos travando ou sem som no navegador:** arquivos `.mkv`/`.avi` com áudio AC3/DTS ou codec HEVC podem usar o botão **Compatível** no Lightbox (remux/transcode ao vivo com barra de seek rápida) ou serem abertos no **Jellyfin** pela aba **Cinema**.
- **Python 3.14 no Termux:** `backend/requirements.txt` já mantém `fastapi==0.115.12` + `pydantic<2` para compatibilidade total, e `python-cryptography` / `python-pillow` são instalados via `pkg`.
- **Backup e dados locais:** todas as configurações (`media_settings.json`, `services.json`, `auth.json`, `secrets.json` com `chmod 600`), logs e arquivos do Cofre ficam isolados em `~/.s9-deck/` (fora do repositório Git). O diretório pode ser customizado com a variável `S9_DECK_DIR`.
- **Atenção ao FTP:** se ativar o servidor FTP (`pyftpdlib`), ele dá acesso de escrita com `-d /`; use somente em redes confiáveis/Tailscale.

---

## Compatibilidade

Para preservar instalações existentes (como em dispositivos Galaxy S9 já configurados), o diretório padrão `~/.s9-deck`, o nome interno do pacote Python `s9_deck`, o formato criptografado `S9VT1` e o comando `s9-deck-passwd` continuam funcionando sem nenhuma perda de dados.
