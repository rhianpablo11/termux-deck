<div align="center">

# Termux Deck

**Transforme qualquer smartphone ou tablet Android com Termux em um servidor pessoal completo — com interface translúcida limpa e sofisticada.**

[![Version](https://img.shields.io/badge/Release-v1.6.0-0A84FF?style=for-the-badge)](https://github.com/rhianpablo11/termux-deck)
[![Platform](https://img.shields.io/badge/Android-8%2B-3DDC84?style=for-the-badge&logo=android&logoColor=white)](https://f-droid.org/packages/com.termux/)
[![Backend](https://img.shields.io/badge/FastAPI-Python%203.10%2B-009688?style=for-the-badge&logo=fastapi&logoColor=white)](backend/)
[![Frontend](https://img.shields.io/badge/React%20%2B%20TS-UI%20Transl%C3%BAcida-61DAFB?style=for-the-badge&logo=react&logoColor=black)](frontend/)
[![Security](https://img.shields.io/badge/Vault-AES--256--GCM-F59E0B?style=for-the-badge)](#segurança--privacidade)
[![AI Upscaler](https://img.shields.io/badge/IA-NCNN%20Vulkan-8B5CF6?style=for-the-badge)](#upscaling-por-ia-multimodelo--worker-pc)

**[✨ Landing Page Interativa](https://rhianpablo11.github.io/termux-deck/)** · **[🚀 Instalação Rápida](#instalação-rápida-no-termux)** · **[🥽 Player VR & IA](#upscaling-por-ia-multimodelo--worker-pc)** · **[🔒 Segurança](#segurança--privacidade)** · **[🖥️ Worker PC](worker/README.md)**



<br/>

<img src="docs/screenshots/landing-hero.png" alt="Termux Deck — Landing Page Interativa" width="100%" />

</div>

<br/>

Painel pessoal estilo **Portainer** com design **limpo, translúcido e sofisticado**, player de vídeo próprio com **VR 180°/360°**, **Cofre criptografado AES-256-GCM**, **upscaling por IA multimodelo**, gerenciador de armazenamento e acesso seguro via **LAN** ou **Tailscale**.

Leve (~50–60 MB de RAM em repouso), resiliente (auto-recuperação via `runsv`), com **identidade visual própria** (ícone e favicon geométricos adaptáveis às cores do tema), **tela de entrada e login integrada** (showcase no primeiro acesso), tema **Sistema / Claro / Escuro**, **6 estilos prontos de 1 clique**, **10 cores de destaque**, **6 superfícies** (*Vidro Translúcido* otimizado em camadas para 60 FPS no mobile, *Fosco Clássico*, *Meia-Noite*, *Areia & Papel*, *OLED Puro* e *Grafite Sólido*), **cantos, densidade e animações personalizáveis**, **controle multi-usuário** e instalador automático de 1 comando.

---

## Preview Visual

<table>
  <tr>
    <td align="center" width="50%">
      <img src="docs/screenshots/login-dark.png" alt="Tela de Entrada e Login" /><br/>
      <sub><b>Entrada & Primeiro Acesso</b> (showcase integrado direto no sistema)</sub>
    </td>
    <td align="center" width="50%">
      <img src="docs/screenshots/dashboard-dark.png" alt="Dashboard — Modo Escuro" /><br/>
      <sub><b>Dashboard · Modo Escuro</b> (sidebar agrupada · Azul Cobalto)</sub>
    </td>
  </tr>
  <tr>
    <td align="center" width="50%">
      <img src="docs/screenshots/dashboard-light.png" alt="Dashboard — Modo Claro" /><br/>
      <sub><b>Dashboard · Modo Claro</b> (Azul Cobalto · alto contraste)</sub>
    </td>
    <td align="center" width="50%">
      <img src="docs/screenshots/files-grid.png" alt="Explorador de Arquivos em Grade" /><br/>
      <sub><b>Arquivos em Grade</b> (Esmeralda · duração, filtros e ações em lote)</sub>
    </td>
  </tr>
  <tr>
    <td align="center" width="50%">
      <img src="docs/screenshots/system-themes.png" alt="Sistema e Personalização de Temas" /><br/>
      <sub><b>Aparência & Temas</b> (6 estilos prontos · 10 cores · 6 superfícies · densidade)</sub>
    </td>
    <td align="center" width="50%">
      <img src="docs/screenshots/mobile-dashboard.png" alt="Termux Deck — Layout Mobile Bento 2x2 (390px)" width="250" /><br/>
      <sub><b>Mobile 390px · Bento 2×2</b> (60 FPS sem blur pesado e ergonomia touch nativa)</sub>
    </td>
  </tr>
</table>


---

## Por que Termux Deck?

- **Ultra-leve e sob demanda:** o painel consome ~55 MB de RAM em repouso; serviços pesados (como Jellyfin) e processamento de IA rodam apenas quando solicitados.
- **Gerenciamento real de serviços:** inspeciona `/proc` e portas TCP em tempo real (PID e RAM reais), protege o `sshd` contra parada acidental, descobre serviços pela porta e inclui **configurador completo de servidor FTP (`pyftpdlib`)** com credenciais isoladas (`chmod 600`).
- **Player próprio de Vídeo (VR 180°/360° + A→B + Legendas + Continuar assistindo) e Áudio (EQ 10 bandas):** streaming `HTTP 206` fluido com **duração de vídeo em cache**, **retomada automática entre dispositivos e marca de "Visto"** (por usuário, com faixa **Continuar assistindo** no Dashboard, Arquivos e Cofre Opção A isolado), prévia na linha do tempo, legendas sincronizadas (locais, embutidas e OpenSubtitles), zoom/pinça livre, **marcador discreto A→B** para vídeo mesclado, **modo VR integrado (`Three.js` lazy-loaded)** com projeções `180° SBS`, `360°`, `360° TB`, `360° SBS`, giroscópio, arraste/pinça e **modo óculos lado a lado (Cardboard)**; além de **player de áudio dedicado (`DeckAudioPlayer`)** com **equalizador gráfico funcional de 10 bandas** (Web Audio API, pré-amp, presets e bypass) e **visualizador de espectro em tempo real**.
- **IA fotorrealista multimodelo + PC Worker zero-rastro:** escolhe automaticamente o melhor modelo neural conforme o hardware e tipo de mídia (vídeos no celular, vídeos no PC ou fotos de alta fidelidade), com suporte a **descarregar vídeos e imagens para um PC/GPU auxiliar** sem deixar rastros locais.
- **Cofre Seguro em dois níveis + modo furtivo:** **Opção A** (Espaço Isolado instantâneo) e **Opção B** (**AES-256-GCM** cifrando nome e conteúdo), com sessão **exclusiva por dispositivo/navegador**, **auto-trava a partir de 1 minuto** e invisibilidade total quando trancado (inclusive no Gerenciador de Armazenamento, Duplicados, Downloads e Torrents).
- **100% agnóstico de dispositivo:** o `install.sh` detecta arquitetura, RAM e IPs de LAN/Tailscale automaticamente em qualquer Android com Termux.

---

## Funcionalidades

| Aba | O que faz |
|---|---|
| **Dashboard** | Telemetria em tempo real (CPU/load, RAM, disco, bateria, temperatura, uptime), alerta discreto quando o Cofre está destrancado (com botão **Trancar agora**) e cartões dos serviços com botão direto **Abrir**. |
| **Serviços** | Controle real de processos (`Start`/`Stop`/`Restart`/`Auto-start`), proteção do `sshd`, descoberta automática por porta e cadastro/edição pela UI. |
| **Cinema** | Controle sob demanda do **Jellyfin** via `proot-distro` (Debian) para economizar RAM quando não estiver assistindo, com ajuste automático do heap `.NET`. |
| **Downloader** | `yt-dlp` + `ffmpeg` + scraper para `iframe`/JWPlayer (HLS/DASH, JS `p,a,c,k,e,d`, validação `Range`), **playlists em subpasta automática**, **baixador de imagens em lote por URL**, **integração Sua Música** (análise de CD + importação de `.ZIP` baixado com extração segura, `capa.jpg` 500×500 Baseline e ID3v2.3 automáticos), **resolução detectada e ao vivo**, **histórico com link salvo + "Baixar de novo"**, escolha de pasta, destino direto no **Cofre** (desbloqueio inline) e automação **Opção A → B (AES-256)**. |
| **Música** | Biblioteca dedicada com **Mini-Player persistente**, atalhos/autocomplete de pastas, **EQ 10B responsivo** (sliders horizontais no celular) + **presets Paredão Nordeste**, **Loudness (`Off / Auto / Fixo Suave / Fixo Forte`)**, **Processador DSP (STX/DBX)** com **Mesa 5 Vias Paralela padrão Paredão Nordeste** (*Grave 18"*, *Médio 10"*, *Driver 2"*, *Driver Ti*, *Super Tweeter* com `ON/MUTE`, `SOLO`, `GR` ao vivo e reset por via), **Crossover LR24 plano (`Q=0 dB`)**, **EQ Paramétrico 6 Bandas**, **Tuc-Tuc (`100–450 Hz` + reset)**, **Sala de Concertos (5 espaços + pre-delay + Mix %)**, **Subão Trio Goiano**, **Limiter com osciloscópio anti-onda-quadrada**, **true bypass dinâmico** (zero CPU em módulos desligados), **Smaart RTA 1/6-oct + curva TF** e busca/aplicação **Sua Música** com capa HMAC preservada. |
| **Torrents** | Integração nativa com **Transmission** (JSON-RPC), magnets/URLs/upload `.torrent`, download direto no Cofre com automação **A → B**, privacidade total enquanto trancado e endurecimento opcional da porta `9091`. |
| **Arquivos** | Lista/Grade (**colunas personalizáveis Celular/PC**), **filtros e ordenação natural**, **duração de vídeos em cache**, **ações em lote** (**mover em 2º plano com caixa persistente de conflitos**, **baixar pasta inteira ou seleção em `.zip`**, **compactar em `.zip`, `.7z`, `.tar.gz` (com senha opcional AES-256 via `7z` e `.rar` quando instalado)**, apagar, **enviar ao Cofre**), upload/download, editor de texto, extração segura (`.zip`, `.rar`, `.7z`, `.tar.*`), **Metadados de Mídia** (`ffprobe` + EXIF/GPS), **Gerenciador de Armazenamento** e **Localizador de Duplicados em 4 etapas (`SHA-256` + assinatura visual 128-bit H+V `dHash` + cor RGB + detecção de cortes/trechos de vídeo + varredura em 2º plano + opção de refazer ignorando cache)**, **comparador sincronizado** (Cortina, Zoom `1×–6×`, quadro a quadro), miniaturas (`Pillow`), prévias WebP, **Player de Vídeo (`DeckVideoPlayer`)** com **modo VR 180°/360°**, marcador **A→B mesclado**, legendas (`CC` + OpenSubtitles), **Modo Compatível**, **Upscaling HD+ / 4K** e **Player de Áudio (`DeckAudioPlayer`)** com **equalizador de 10 bandas e espectro**. |
| **Cofre Seguro** | Dois níveis com senha própria e auto-trava (**1 min** até **2 h**): **Opção A** (instantânea, Lista/Grade, seleção em lote, **movimentação em 2º plano com conflitos isolados**, **duplicados isolados por pasta/subpasta + cortes em 2º plano**, metadados, legendas, extração segura, upscaling de vídeos/imagens) e **Opção B** (**AES-256-GCM**, sem cache em disco). Mover/criptografar/descriptografar em lote entre **A ↔ B** e **Servidor ↔ Cofre**. |
| **Ferramentas (WASM)** | Servidor estático leve (`serve-webapp.py` com COOP/COEP) para apps client-side como **VERT**, **BentoPDF** e **Squoosh**. |
| **Terminal** | Shell interativo PTY via WebSocket (`xterm.js`) com barra de teclas rápidas para uso no celular. |
| **Logs** | Streaming em tempo real via SSE dos logs individuais e rotacionados de cada serviço. |
| **Sistema** | Versão do painel, hardware/rede, **Aparência personalizável (Sistema / Claro / Escuro, 6 estilos prontos de 1 clique, 10 cores de destaque, 6 superfícies: Vidro Translúcido / Fosco Clássico / Meia-Noite / Areia & Papel / OLED Puro / Grafite Sólido, 3 raios de canto, densidade Confortável/Compacta e animações Fluidas/Reduzidas)**, **Tour Guiado & Manual**, **Teste de Velocidade da Rede**, **Minha Conta** e **Configurações Avançadas em acordeão** (`advanced_settings`): **Cache & Pré-geração**, **Prévias, Grade & Privacidade** (colunas Celular/PC, modo oculto do Cofre trancado e conflito *case-insensitive* ao mover), **Análise Visual & Cortes (Duplicados)** (precisão 128-bit/cor, detecção de clipes e disparo em 2º plano), **Organizador de Metadados MP3 (Sua Música)** em 2º plano, **Upscaling Automático & Workers PC**, **Servidor FTP (`pyftpdlib`)** e gestão multi-usuário. |

---

## Arquitetura

```mermaid
flowchart TB
    Clients["Navegador Web (PC / Mobile — LAN ou Tailscale)"]
    subgraph Android["Servidor Android (Termux + runsv)"]
        Deck["Termux Deck (FastAPI + Uvicorn :8000)"]
        Svc["Gerenciador de Serviços (/proc + TCP: sshd, ftp, transmission)"]
        Files["Arquivos & Mídia (HTTP 206, Pillow, WebP LRU, ffprobe, SHA-256)"]
        Vault["Cofre Seguro (Opção A Isolada + Opção B AES-256-GCM)"]
        Up["Upscaler Engine (FFmpeg DSP + NCNN/Vulkan IA + A→B Merge)"]
        Cinema["Cinema & Tools (Jellyfin proot-distro + WASM Apps)"]
    end
    Worker["Worker Externo Opcional (Windows / Linux / WSL / macOS — Zero-Rastro)"]

    Clients <-->|"HTTP / Range / SSE / WS"| Deck
    Deck --> Svc
    Deck --> Files
    Deck --> Vault
    Deck --> Up
    Deck --> Cinema
    Worker <-->|"Bearer Token (tdw_...) / RAM Temp"| Up
```

### Destaques de engenharia
- **Backend modular (`APIRouter`s) & canal SSE unificado (`/api/events/stream`):** rotas organizadas por domínio em `backend/s9_deck/routers/` (`auth`, `services`, `files`, `downloader`, `vault`, `system`, `upscaler`) com `lifespan` moderno e logging estruturado (`S9_DECK_LOG_LEVEL`). Um único stream **SSE adaptativo** substitui o polling múltiplo de telemetria, serviços e status do Cofre (com pausa automática quando a aba fica oculta e fallback transparente para polling), economizando bateria e CPU no Android.
- **Streaming fluido (`SmartGZip` + `HTTP 206`):** respostas de texto/JSON/JS são comprimidas; vídeos, áudios, SSE e prévias pulam compressão e usam buffer de `512 KB` para *seek* instantâneo.
- **Modo VR 180°/360° no player:** carregado sob demanda via `React.lazy` (`VrVideoCanvas.tsx` + `Three.js` em chunk separado), preserva barra de seek e prévia de miniaturas (recorte automático do olho esquerdo em `SBS`), oferece giroscópio (`DeviceOrientationEvent` com aviso discreto em HTTP), arraste/pinça, modo **Óculos Cardboard** lado a lado e **Recentralizar visão**.
- **Gerenciador de Armazenamento furtivo (configurável):** calcula espaço por categoria, maiores pastas e maiores arquivos. Quando o **Cofre** está **trancado**, o admin escolhe em **Configurações Avançadas** se o espaço é disfarçado em `Cache / Sistema` ou **oculto completamente** (não soma nem no cache); quando **destrancado na sessão atual**, o detalhamento (**Opção A**, **Opção B** e categorias) é exibido apenas nessa sessão.
- **Localizador de Duplicados em 4 estágios + cortes de vídeo + varredura em 2º plano:** agrupa por tamanho exato → hash parcial (64 KB iniciais + finais) → **`SHA-256` completo** → **4ª etapa visual 128-bit (`dHash` horizontal + vertical) + assinatura de cor RGB 2×2** com filtro de quadros pretos. Detecta **fotos/vídeos re-encodados ou upscaled** e **cortes/trechos de vídeo** (ex.: um clipe de 2 min retirado de um vídeo de 10 min, confirmado em 2 etapas com verificação cirúrgica em 3 pontos e `offset` exato!). Mostra **percentuais detalhados** (*Estrutura % · Cor %*), recomenda a melhor cópia por **Resolução → FPS → Bitrate → Tamanho**, possui **escopo isolado no Cofre (`Apenas Cofre` / `Pasta atual`)**, **cache persistente separado** (`dup_index.json` e `vault/.cache/dup_index.json`, `chmod 600`) e **varredura profunda em segundo plano com barra de progresso**.
- **Comparador sincronizado avançado (`DuplicateCompareModal`):** alterna entre **Cortina deslizável** e **Lado a lado** para vídeos e imagens, **Zoom sincronizado `1×–6×`** (roda do mouse, pinça no celular e arrastar), **quadro a quadro (`-0.1s/+0.1s`)**, **velocidade (`1×/0.5×/0.25×`)**, **Segurar Esq. (A/B)**, **Tela cheia**, seletor de áudio (`Mudo` / `Esq.` / `Dir.`), ajuste de vinheta e **auto-alinhamento no segundo exato do corte detectado**.
- **Movimentação em lote em 2º plano & caixa persistente de conflitos:** mover centenas de arquivos continua rodando mesmo se você fechar a aba; arquivos em conflito ficam intactos na origem com **análise automática `SHA-256` + visual/qualidade** para decidir (*Substituir*, *Renomear*, *Apagar origem* ou *Ignorar*, individual ou em lote). Estado do Cofre fica isolado em `vault/.cache/move_jobs.json` (`chmod 600`) e protegido por `HTTP 423`. Por padrão no Linux/Cofre, `abc.mp4` e `ABC.mp4` coexistem (com opção *case-insensitive* em **Configurações Avançadas**).
- **Lixeira com retenção configurável (Arquivos & Cofre isolado):** exclusões (individuais, em lote ou direto pelo botão **`Apagar agora`** dentro do comparador de duplicados) passam por modais translúcidos com detalhes do item e opção de pular a Lixeira. Inclui **pré-visualização e player de vídeo/imagem/áudio direto na Lixeira** (`HTTP 206` com `no-store`). Arquivos ficam em `~/.s9-deck/trash` e itens do Cofre (Opção A) ficam isolados em `~/.s9-deck/vault/.trash` (`chmod 600`, HTTP `423` e invisíveis quando trancado), com restauração segura (sem sobrescrever) e auto-limpeza configurável de **1 a 365 dias** (padrão: 30 dias).
- **Verificação automática de integridade de mídia:** o **Downloader** e o **Localizador de Duplicados** validam fotos (`Pillow`) e vídeos/áudios (`ffprobe` + decodificação real via `ffmpeg`) para impedir que arquivos corrompidos/truncados sejam criptografados no Cofre ou recomendados como cópia a manter — com botão **`Verificar integridade`** e re-download em 1 clique (**`Corrigir`** / **`Rebaixar todos`**) no histórico (inclusive para itens do Cofre quando destrancado).
- **Compactação & download de pastas / lotes (Arquivos & Cofre Opção A):** crie arquivos `.zip`, `.7z` (com senha opcional AES-256) e `.tar.gz` (além de `.rar` caso o binário proprietário esteja instalado no servidor; a extração `.rar` funciona via `unrar`) diretamente pela interface ou pela seleção em lote. Também permite **baixar pastas inteiras ou vários itens selecionados em um único `.zip`** com streaming seguro e limpeza automática do arquivo temporário (no Cofre, o temporário fica isolado em `.cache/.tmp_dl` com `chmod 600` e `Cache-Control: private, no-store`).
- **Aba dedicada `Música` + Mini-Player contínuo + Processador DSP 5 Vias (STX/DBX), Smaart RTA & Sua Música:** player com **álbuns em grade**, capa ambiente desfocada, **autocomplete e atalhos de pasta**, **Mini-Player persistente** com *safe-area*, **EQ 10 bandas responsivo** (sliders horizontais no celular + faders verticais no PC) e **3 presets Paredão Nordeste**, **Loudness `Off` / `Auto` / `Fixo Suave` / `Fixo Forte`**, **Processador DSP com menu em abas e botão Reset** contendo **Mesa 5 Vias Paralela padrão Paredão Nordeste** (*Grave 18" `45–160 Hz`*, *Médio 10" `160–650 Hz`*, *Driver 2" `650–2.2 kHz`*, *Driver Titanium `2.2k–7.5 kHz`*, *Super Tweeter `7.5k+ Hz`*, cada uma com `ON/MUTE`, `SOLO`, medidor `GR`, Limiter próprio e **`Resetar via`**), **Crossover Butterworth/Linkwitz-Riley 24 dB/oct plano (`Q=0 dB`, sem pico artificial)**, **EQ Paramétrico 6 Bandas (`P1..P6`)**, **controles logarítmicos + campo `Hz` exato (sem zoom no mobile)**, **Tuc-Tuc do Médio (`100–450 Hz`, atalhos `160/200/250/315/400 Hz` + reset)**, **Sala de Concertos** (`Estúdio / Sala de Concertos / Salão / Arena` com *pre-delay* real e slider **Mix %**), **Subão Trio Goiano**, **Limiter Anti-Clip Master com LED `LIMPO / LIM / CLIP · ONDA Q.` + osciloscópio ao vivo**, **true bypass dinâmico** (desconecta ramos inativos e limita canvas a ~30 FPS em telas touch para zero cortesinhos no celular), visualizador **Smaart RTA 1/6-oct + curvas coloridas por via**, **Media Session API** e **integração Sua Música** (busca filtrada sem notícias preservando assinatura HMAC das capas, `bigCover` 500×500 na aplicação, importação `.ZIP` no Downloader e organizador em 2º plano).
- **Metadados de mídia completos:** exibe codecs, perfil, FPS, bitrate, pixel format, rotação, trilhas de áudio/legendas e dados EXIF/câmera/GPS (para imagens).
- **Landing page interativa via GitHub Pages:** basta ativar em `Settings → Pages → Branch: main → Folder: /docs` no GitHub para publicar [docs/index.html](docs/index.html) com demos interativas (toggle ao vivo do Jellyfin no Dashboard, panorama VR 360°/180° SBS/Modo Óculos em Canvas, modo furtivo do Cofre e cortina Antes/Depois de IA com estimativas de tempo).

---

## Upscaling por IA Multimodelo & Worker PC

O Termux Deck combina perfis DSP otimizados via `ffmpeg` (**Restauração SD**, **Rápido**, **Cinema HD+**, **Nitidez Máx**) com **super-resolução neural `NCNN` + `Vulkan GPU`** (com fallback CPU) e seleção automática de modelo:

| Modelo | Nome na UI | Melhor uso |
|---|---|---|
| `4xLSDIRCompactC3` | **Realista Leve** | Vídeos e séries direto no celular Android (rápido e natural) |
| `RealESRGAN_General_x4_v3` | **Realista Padrão** | Vídeos/séries no PC Worker e fotos no celular (equilíbrio ideal de nitidez e textura real) |
| `high-fidelity-4x` | **Máximo Detalhe** | Fotos e imagens (especialmente no PC Worker) |
| `realesr-animevideov3-x2` | **Anime / Rápido** | Animes, desenhos e conteúdo 2D com traços limpos |

### Prévia Antes vs Depois & Trecho A→B mesclado
- **Prévia comparativa configurável:** escolha **posição inicial** e **duração do trecho**; a prévia roda em segundo plano, fica salva por **2 horas** (acessível de qualquer dispositivo), oferece **cortina deslizável**, **lado a lado**, **zoom/pinça `1×–6×`**, tela cheia real e botão **Salvar como vídeo** (com áudio original).
- **Marcador discreto A→B no player:** desativado por padrão (ative em `⋯` → *Mostrar marcador A→B* dentro do player) para marcar um trecho específico enquanto assiste e gerar um **novo vídeo completo mesclado** (`[antes] + [trecho A→B com IA/DSP] + [depois]`) com áudio contínuo.

### Worker Externo (PC / GPU Auxiliar — Zero-Rastro)
Descarregue upscaling pesado de **vídeos e imagens** para qualquer PC (Windows, Linux, macOS ou WSL) mantendo os arquivos finais exclusivamente no servidor:
1. Em **Sistema → Configurações Avançadas → Workers Externos**, gere um token Bearer (`tdw_...`) e defina se o PC tem permissão para processar itens do Cofre.
2. No PC (ver [worker/README.md](worker/README.md)):
   ```bash
   # Linux / WSL / macOS
   ./worker/deck-worker setup
   deck-worker configure --server http://<IP-DO-SERVIDOR>:8000 --token tdw_SEU_TOKEN
   deck-worker start      # 2º plano ('toggle' / 'stop' / 'logs -f' / 'test')
   ```
   ```powershell
   # Windows (PowerShell — ideal para notebooks com GPU dedicada + QuickSync)
   .\worker\deck-worker.ps1 setup
   .\worker\deck-worker.ps1 configure -Server http://<IP-DO-SERVIDOR>:8000 -Token tdw_SEU_TOKEN
   .\worker\deck-worker.ps1 start
   ```
3. Você pode pausar/reativar cada worker em 1 toque direto pelo celular (**Ativo / Pausado**).
4. **Zero-rastro local:** no Linux/WSL prioriza `/dev/shm` (RAM); ao concluir, cancelar ou encerrar, sobrescreve arquivos temporários com zeros (obrigatório no Cofre) e apaga pastas e logs efêmeros — sem nunca expor nomes reais do Cofre.

---

## Segurança & Privacidade

- **Autenticação forte:** senhas com `PBKDF2-HMAC-SHA256` (**600.000 iterações**, com migração transparente no login), sessão em cookie `HttpOnly` + `SameSite=Lax`, *rate limiting* contra força bruta e revogação imediata de sessões (`token_version`) ao trocar a senha.
- **Código único de 1º acesso (`.setup_code`):** em instalações novas, o `install.sh` gera um código único (`chmod 600`) exibido no terminal para impedir que terceiros na mesma rede criem a conta Admin antes de você; ele é apagado automaticamente após o cadastro.
- **RBAC granular e pastas exclusivas:** permissões por aba, escopo de arquivos (`full` / `media` / `custom`) com atalho de 1 clique para criar **pasta exclusiva (`~/users/<usuario>`)** já estruturada (`Downloads`, `media/filmes`, `series`, `musicas`), criar/editar/excluir serviços restrito a **Admin**, e bloqueio automático de `~/.ssh`, `~/.termux/boot` e arquivos de shell (`~/.bashrc`, `~/.profile`, `~/.zshrc`) para usuários não-admin.
- **Cofre por dispositivo (`S9VT2`):** a chave **AES-256-GCM** fica apenas em RAM, isolada por sessão/navegador (destrancar no celular não destranca no PC). Na **Opção B**, o formato **`S9VT2`** usa `meta_nonce` exclusivo e independente a cada renomeação (**zero reuso de nonce AES-GCM**), mantendo leitura retrocompatível e migração de 1 clique para arquivos legados `S9VT1`. Auto-trava configurável (**1 min** a **2 h**) com limpeza imediata da interface e bloqueio com `403`/`423` no backend.
- **FTP seguro por padrão:** em instalações novas, o `pyftpdlib` aponta para `~/users/<usuario>` com `autostart` desligado; apontar para raízes sensíveis (`/` ou `~`) exige confirmação pela senha da conta **Admin**.
- **Segredos isolados (`chmod 600`):** credenciais do FTP e do Transmission ficam exclusivamente em `~/.s9-deck/secrets.json` (referenciadas como `${FTP_PASSWORD}`), nunca expostas na API ou no frontend.
- **Proteções ativas:**
  - Middleware anti-CSRF por `Origin` / `Referer` / `Sec-Fetch-Site` entre portas do mesmo IP;
  - Proteção anti-SSRF **pré-redirect** no **Downloader** (além da allowlist no download de legendas);
  - Bloqueio de **Zip Slip**, symlinks/arquivos especiais e *zip bombs* na extração de arquivos;
  - Verificação de `Origin` no WebSocket do Terminal (anti-CSWSH);
  - Bloqueio de diretórios internos sensíveis (`~/.s9-deck`, `auth.json`, `secrets.json`) no explorador, downloader, torrents e upscaler;
  - Headers `X-Content-Type-Options: nosniff`, `X-Frame-Options: SAMEORIGIN`, `Referrer-Policy: same-origin` e `Cache-Control: private, no-store` no Cofre.

---

## Pré-requisitos

- Qualquer smartphone ou tablet **Android 8+** com **Termux** instalado pelo **[F-Droid](https://f-droid.org/packages/com.termux/)** *(não use a versão da Play Store)*.
- Recomendado (opcional):
  - **Termux:API** (F-Droid) — leitura de bateria/temperatura e `termux-wake-lock`.
  - **Termux:Boot** (F-Droid) — inicialização automática ao ligar o aparelho.
  - **Tailscale** — acesso remoto criptografado fora da rede local sem abrir portas no roteador.

---

## Instalação rápida no Termux

```bash
pkg update -y && pkg install -y git
git clone https://github.com/rhianpablo11/termux-deck termux-deck
cd termux-deck
bash install.sh
```

O instalador é interativo, idempotente (preserva dados e Cofre já existentes) e instala automaticamente `python-cryptography`, `python-pillow`, `7zip` e `unrar`.

### Instalação não-interativa por flags

```bash
# Padrão (Downloader + Transmission + auto-start)
bash install.sh -y

# Completo (Jellyfin via proot-distro + FTP + módulo opcional de IA Neural)
bash install.sh -y --with-jellyfin --with-ftp --with-ai-upscaler

# Porta customizada + rebuild do frontend
bash install.sh -y --port 8080 --rebuild
```

| Flag | Descrição |
|---|---|
| `-y`, `--non-interactive` | Executa sem perguntas usando padrões seguros |
| `--port <PORTA>` | Porta web do painel (padrão: `8000`) |
| `--with-jellyfin` | Instala `proot-distro` + Debian + Jellyfin com limite automático de RAM |
| `--with-transmission` | Instala e cadastra o `transmission-daemon` |
| `--with-ftp` | Instala `pyftpdlib` na porta `2121` (configurável pela UI em Sistema) |
| `--with-ai-upscaler` | Instala módulo opcional de IA Neural (`vulkan-loader-android` + `libncnn` + modelo leve) |
| `--no-downloader` | Não instala `yt-dlp` nem `ffmpeg` |
| `--no-boot` | Não altera `~/.bashrc` nem `~/.termux/boot/start-services.sh` |
| `--rebuild` | Recompila `frontend/dist/` mesmo se já existir |

### Módulo opcional de IA Neural (a qualquer momento)

```bash
bash scripts/install-ai-upscaler.sh
deck-restart
```

---

## Primeiro acesso & comandos CLI

1. Abra o endereço exibido ao concluir (ex.: `http://<IP-DO-CELULAR>:8000`).
2. Crie a conta de **administrador** na tela inicial.
3. Comandos disponíveis no Termux / SSH:

```bash
deck-status                         # status runsv, /api/health, RAM e portas
deck-restart                        # reinicia o painel com segurança
deck-passwd                         # altera a senha do admin
deck-passwd --user maria --create   # cria usuário padrão
deck-passwd --user joao --create --admin
```

---

## Configuração do Servidor FTP pela Interface

Com `pyftpdlib` instalado (via `--with-ftp` ou `pip install pyftpdlib`), acesse **Sistema → Configurações Avançadas → Servidor FTP (pyftpdlib)** para:
- Alterar **porta**, **usuário**, **senha** (gravada em `secrets.json` com `chmod 600` e nunca retornada na API) e **diretório raiz (`-d`)** com autocomplete;
- Ativar/desativar permissão de **escrita (`-w`)** e **auto-start** com o painel;
- **Ligar / Parar** ou **Salvar e Aplicar** com reinício automático e URL `ftp://` copiável (compatível com clientes como PocketMount, WinSCP, FileZilla e gerenciadores Android).

---

## Desenvolvimento local e deploy via SSH

```bash
# Requisito no PC: Node.js 18+, rsync e alias SSH configurado
./deploy.sh meu-android

# Ou via variável de ambiente
DECK_SSH_HOST=meu-android ./deploy.sh
```

O `deploy.sh` compila `frontend/dist`, sincroniza via `rsync`, garante pacotes nativos (`python-cryptography`, `python-pillow`, `7zip`, `unrar`), configura `runsv`, reinicia o painel e valida `/api/health`.

---

## Estrutura do projeto

```text
.
├── backend/
│   ├── s9_deck/                 # API FastAPI (auth, vault, files, move_jobs, trash_manager,
│   │                            # storage_tools, dup_jobs, archives, subtitles, upscaler, ai_models,
│   │                            # downloader, torrents, terminal, log_manager, process_manager, telemetry)
│   ├── requirements.txt         # Dependências Python (compatível com Python 3.10–3.14)
│   ├── deck-restart             # CLI de reinício seguro
│   ├── deck-status              # CLI de diagnóstico
│   ├── s9-deck-passwd           # CLI de contas (alias: deck-passwd)
│   ├── serve-webapp.py          # Servidor estático leve com COOP/COEP para WASM
│   ├── start-deck.sh            # Daemon com rotação de log
│   └── start-jellyfin.sh        # Wrapper proot-distro para Jellyfin sob demanda
├── frontend/
│   ├── src/
│   │   ├── components/          # DeckVideoPlayer, UpscaleModal, UpscalePreviewCompare,
│   │   │                        # ImageUpscaleModal, StorageManagerModal, DuplicateCompareModal,
│   │   │                        # MoveJobsModal, TrashModal, ConfirmModal, MediaMetadataModal,
│   │   │                        # VideoHoverThumb, LoginScreen, WelcomeGuideModal, LogDrawer
│   │   ├── lib/                 # api.ts, types.ts, format.ts, theme.ts
│   │   └── views/               # Dashboard, Services, Cinema, Downloader, Torrents,
│   │                            # Files, Vault, Terminal, Logs, System
│   └── index.html               # Bootstrap anti-FOUC do tema
├── worker/                      # Worker Externo PC (Linux/WSL/macOS/Windows — Zero-Rastro)
│   ├── termux_deck_worker.py    # Engine de IA + FFmpeg com limpeza segura
│   ├── deck-worker              # CLI POSIX (setup/configure/start/stop/toggle/status/logs/test)
│   ├── deck-worker.ps1          # CLI PowerShell para Windows
│   └── README.md                # Guia detalhado do Worker
├── docs/
│   ├── index.html               # Landing page interativa (pronta para GitHub Pages)
│   └── screenshots/             # Capturas sanitizadas usadas no README
├── scripts/
│   └── install-ai-upscaler.sh   # Módulo opcional de IA Neural (NCNN/Vulkan)
├── deploy.sh                    # Build local + rsync/SSH + runsv
├── install.sh                   # Instalador universal para rodar direto no Termux
└── README.md
```

---

## Solução de problemas

- **Android encerrando o Termux em segundo plano:** desative a otimização de bateria para Termux, Termux:API e Termux:Boot. Em Android 12+, desabilite o *Phantom Process Killer* via ADB (`adb shell device_config put activity_manager max_phantom_processes 2147483647`).
- **Painel não responde:** execute `deck-status` e, se necessário, `deck-restart`.
- **Vídeos `.mkv`/HEVC/AC3 sem som no navegador:** use o botão **Compatível** no player (remux/transcode ao vivo via `ffmpeg`) ou assista pelo **Jellyfin** na aba **Cinema**.
- **Python 3.14 no Termux:** `backend/requirements.txt` já mantém compatibilidade completa (`fastapi==0.115.12` + `pydantic<2`), e pacotes nativos (`python-cryptography`, `python-pillow`, `libncnn`) são instalados via `pkg`.
- **Backup de dados:** todas as configurações, logs, caches e arquivos do Cofre ficam isolados em `~/.s9-deck/` (customizável via `S9_DECK_DIR`), fora do repositório Git.

---

> **Nota de compatibilidade:** para manter retrocompatibilidade com instalações existentes, o diretório padrão `~/.s9-deck`, o pacote interno `s9_deck`, a leitura do formato legado `S9VT1` (com migração automática para `S9VT2`) e o comando legado `s9-deck-passwd` continuam suportados (além dos aliases `deck-passwd`, `deck-status` e `deck-restart`).

## Licença

Distribuído sob a licença **MIT** — veja [LICENSE](LICENSE). Código-fonte, CI automatizado (GitHub Actions) e issues em [github.com/rhianpablo11/termux-deck](https://github.com/rhianpablo11/termux-deck).
