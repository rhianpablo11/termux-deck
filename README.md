# Termux Deck

Painel pessoal de gerenciamento estilo **Portainer** para transformar qualquer smartphone ou tablet **Android com Termux** em um servidor doméstico leve, moderno e seguro.

Originalmente desenvolvido para um Galaxy S9, hoje o **Termux Deck** é genérico, detecta automaticamente o hardware, a RAM disponível, os IPs de LAN/Tailscale e conta com instalador automático (`install.sh`) e tema **Claro / Escuro / Sistema**.

---

## Funcionalidades

| Aba | O que faz |
|---|---|
| **Dashboard** | Telemetria em tempo real (CPU/load, RAM, armazenamento, bateria, temperatura, uptime) e controle rápido dos serviços. |
| **Serviços** | Gerenciamento real de processos (`/proc` + verificação TCP), `Start`/`Stop`/`Restart`, `Auto-start`, proteção contra parada acidental (`sshd`) e cadastro de novos serviços pela UI. |
| **Cinema** | Controle sob demanda do **Jellyfin** (via `proot-distro` Debian) para economizar RAM quando não estiver assistindo, com limite de heap `.NET` ajustado à memória do aparelho. |
| **Downloader** | Download via `yt-dlp` + `ffmpeg` + `node`, scraper avançado para `iframe`/JWPlayer (incluindo JS empacotado `p,a,c,k,e,d` e verificação `Range`), autocompletar de pasta e download direto para o Cofre. |
| **Torrents** | Interface integrada ao **Transmission** via JSON-RPC (magnets, URLs, upload `.torrent`), controle de velocidade/fila e opção de restringir a porta `9091` ao loopback (`127.0.0.1`). |
| **Arquivos** | Explorador web completo iniciando na Home do Termux (`~`), visualização em **Lista/Grade** com miniaturas cacheadas e **prévia multi-frame de vídeos ao passar o mouse**, breadcrumbs clicáveis com botão de **copiar caminho** (funciona em HTTP na LAN), edição rápida de caminho, editor de texto, **Lightbox de mídia** (zoom 2x, `HTTP 206`) e **Modo Compatível** ao vivo via `ffmpeg`. |
| **Cofre Seguro** | Dois níveis independentes protegidos por senha própria e auto-trava: **Opção A** (Espaço Isolado com **Lista/Grade** e prévia de vídeos ao passar o mouse) e **Opção B** (criptografia **AES-256-GCM** em blocos de 256 KB cifrando nome e conteúdo, com grade segura sem cache em disco). Permite mover/copiar entre **A ↔ B** e **Servidor ↔ Cofre**. |
| **Ferramentas (WASM)** | Integração self-hosted estática via `serve-webapp.py` (baixo uso de RAM) para **VERT** (conversor), **BentoPDF** (editor PDF) e **Squoosh** (compressor de imagens). |
| **Terminal** | Terminal interativo PTY via WebSocket (`xterm.js`) com teclas rápidas para uso no celular. |
| **Logs** | Streaming em tempo real via SSE dos logs individuais de cada serviço (`~/.s9-deck/logs/`). |
| **Sistema** | Hardware/rede, seletor de **Aparência (Sistema / Claro / Escuro)**, troca de credenciais e **gestão multi-usuário com permissões granulares (RBAC)** e pasta dedicada por usuário. |

> **Tema Claro / Escuro / Sistema:** por padrão o painel segue automaticamente a preferência do sistema operacional (`prefers-color-scheme`), sem *flash* ao carregar, podendo ser alternado no cabeçalho, na tela de login ou em **Sistema → Aparência**.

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

O instalador é interativo e idempotente (nunca sobrescreve suas configurações ou Cofre já existentes).

### Instalação automática por flags

```bash
# Instalação padrão sem perguntas (Downloader + Transmission + auto-start)
bash install.sh -y

# Com Jellyfin (Debian via proot-distro) e FTP compatível com PocketMount
bash install.sh -y --with-jellyfin --with-ftp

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
| `--no-downloader` | Não instala `yt-dlp` nem `ffmpeg` |
| `--no-boot` | Não modifica `~/.bashrc` nem `~/.termux/boot/start-services.sh` |
| `--rebuild` | Recompila `frontend/dist/` mesmo se já existir |

---

## Primeiro acesso & configuração

1. Abra o endereço exibido ao final da instalação (ex.: `http://<IP-DO-CELULAR>:8000`).
2. Na primeira visita, crie o usuário e senha de **administrador**.
3. **Recuperar ou criar usuários pelo terminal do Termux:**
   ```bash
   deck-passwd                # altera senha do admin (alias de s9-deck-passwd)
   deck-passwd --user maria --create
   deck-passwd --user joao --create --admin
   ```
4. **Jellyfin (aba Cinema):** organize sua biblioteca em `~/Downloads/media/filmes` e `~/Downloads/media/series`. Dentro do Debian do Jellyfin, essa pasta é montada em `/media`.
5. **Transmission (aba Torrents):** use o card de segurança (visível apenas para admin) para ativar senha RPC e/ou restringir a porta `9091` ao loopback (`127.0.0.1`). Quando restrito, o botão **Abrir** do card no Dashboard leva direto para a aba interna **Torrents**.
6. **Cofre Seguro:** configure uma senha exclusiva na aba **Cofre**. A chave AES-256-GCM fica apenas em RAM durante o desbloqueio e é apagada automaticamente no tempo de auto-trava ou logout.

---

## Desenvolvimento local e deploy via SSH

Se você desenvolve no PC/WSL e envia para o Android via SSH:

```bash
# Requisito no PC: Node.js 18+, rsync e alias SSH configurado (ex.: ssh meu-android)
./deploy.sh meu-android

# Ou usando a variável de ambiente padrão
S9_SSH_HOST=meu-android ./deploy.sh
```

O `deploy.sh` compila o frontend (`frontend/dist`), sincroniza `backend/` e `frontend/dist/` via `rsync`, instala as dependências Python se necessário, reinicia o `uvicorn` e valida `/api/health`.

---

## Estrutura do projeto

```text
.
├── backend/
│   ├── s9_deck/              # API FastAPI (auth, vault, files, downloader, torrents, terminal, logs, telemetry)
│   ├── requirements.txt      # Dependências Python (pin fastapi==0.115.12 p/ Python 3.14)
│   ├── s9-deck-passwd        # CLI de contas e senhas (symlink: deck-passwd)
│   ├── start-deck.sh         # Daemon de inicialização com rotação de log
│   └── start-jellyfin.sh     # Wrapper proot-distro para Jellyfin sob demanda
├── frontend/
│   ├── src/
│   │   ├── components/       # LoginScreen, ServiceCard, LogViewer, LogDrawer, Modals
│   │   ├── lib/              # api.ts, types.ts, format.ts, theme.ts
│   │   └── views/            # Dashboard, Services, Cinema, Downloader, Torrents, Files, Vault, Terminal, Logs, System
│   └── index.html            # Bootstrap anti-FOUC do tema (Sistema / Claro / Escuro)
├── deploy.sh                 # Build local + deploy remoto via rsync/SSH
├── install.sh                # Instalador universal para rodar direto no Termux
└── README.md
```

---

## Dicas e solução de problemas

- **Android matando o Termux em segundo plano:** desative a otimização de bateria para o Termux (e Termux:Boot/API) nas configurações do Android. Em Android 12+, considere desabilitar o *Phantom Process Killer* via ADB (`adb shell device_config put activity_manager max_phantom_processes 2147483647`).
- **Python 3.14 no Termux:** `backend/requirements.txt` já mantém `fastapi==0.115.12` + `pydantic<2` para compatibilidade total, e `python-cryptography` é instalado via `pkg`.
- **Backup e dados locais:** todas as configurações, credenciais (`chmod 600`), logs e arquivos do Cofre ficam isolados em `~/.s9-deck/` (fora do repositório Git). O diretório pode ser customizado com a variável `S9_DECK_DIR`.
- **Atenção ao FTP:** se ativar o servidor FTP (`pyftpdlib`), ele dá acesso de escrita com `-d /`; use somente em redes confiáveis/Tailscale.

---

## Compatibilidade

Para preservar instalações existentes (como em dispositivos Galaxy S9 já configurados), o diretório padrão `~/.s9-deck`, o nome interno do pacote Python `s9_deck`, o formato criptografado `S9VT1` e o comando `s9-deck-passwd` continuam funcionando sem nenhuma perda de dados.
