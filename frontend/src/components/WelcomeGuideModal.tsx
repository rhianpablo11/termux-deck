import { useEffect, useMemo, useState } from 'react';
import {
  ArrowDownUp,
  BookOpen,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Compass,
  Download,
  Film,
  FolderOpen,
  LayoutDashboard,
  Lock,
  Music,
  Palette,
  ScrollText,
  Server,
  Settings,
  Sparkles,
  Terminal,
  X,
} from 'lucide-react';
import type { NavTab } from '../lib/types';

interface Props {
  open: boolean;
  initialMode: 'tour' | 'manual';
  version: string;
  username: string;
  isAdmin: boolean;
  visibleTabs: NavTab[];
  onNavigateTab: (tab: NavTab) => void;
  onClose: (markSeen?: boolean) => void;
}

interface TourStep {
  id: string;
  tab?: NavTab;
  title: string;
  badge: string;
  icon: typeof Sparkles;
  summary: string;
  tips: string[];
}

interface ManualSection {
  id: string;
  title: string;
  icon: typeof BookOpen;
  items: { heading: string; text: string }[];
}

const TAB_TOUR_MAP: Record<NavTab, Omit<TourStep, 'id' | 'tab'>> = {
  dashboard: {
    badge: 'Visão Geral',
    title: 'Dashboard & Monitoramento',
    icon: LayoutDashboard,
    summary:
      'Acompanhe CPU, RAM, armazenamento, bateria, temperatura e status real de cada serviço em tempo real.',
    tips: [
      'Os cards exibem PID real, memória consumida e botão direto "Abrir" (sem decorar portas).',
      'Se você tiver acesso ao Cofre, um banner aparece no topo sempre que ele estiver destrancado, com botão rápido para trancar.',
    ],
  },
  services: {
    badge: 'Administração',
    title: 'Serviços, Ferramentas & Auto-start',
    icon: Server,
    summary:
      'Inicie, pare, reinicie e defina quais serviços sobem automaticamente — incluindo FTP (pyftpdlib) e apps WebAssembly locais (VERT, BentoPDF e Squoosh).',
    tips: [
      'O SSH é protegido contra parada acidental para nunca perder acesso ao servidor.',
      'Ao cadastrar um novo serviço, informe a porta e o painel descobre o processo automaticamente.',
      'VERT (conversor universal), BentoPDF (editor de PDF) e Squoosh (imagens) rodam 100% no navegador via WebAssembly, sem enviar arquivos para a nuvem.',
    ],
  },
  cinema: {
    badge: 'Streaming',
    title: 'Cinema (Jellyfin)',
    icon: Film,
    summary:
      'Ligue o Jellyfin sob demanda apenas quando for assistir filmes ou séries, economizando RAM no restante do tempo.',
    tips: [
      'Organize seus arquivos em ~/Downloads/media/filmes e ~/Downloads/media/series.',
      'Quando terminar de assistir, clique em parar para liberar memória imediatamente.',
    ],
  },
  music: {
    badge: 'Áudio',
    title: 'Música & Processador DSP',
    icon: Music,
    summary:
      'Biblioteca de músicas com álbuns em grade, Mini-Player contínuo, Loudness Auto/Fixo, presets Paredão Nordeste, Processador DSP (HPF/LPF, Paramétrico, Tuc-Tuc e Limiter) e capas via Sua Música.',
    tips: [
      'Use Loudness Fixo Suave/Forte quando controlar o volume pelos botões físicos do celular.',
      'No painel DSP você ajusta o ataque seco dos médios ("Tuc-Tuc" em 180–220 Hz) e vê a curva real de resposta em tempo real.',
    ],
  },
  downloader: {
    badge: 'Mídia',
    title: 'Downloader (yt-dlp + Imagens + Integridade)',
    icon: Download,
    summary:
      'Baixe vídeos, áudios, playlists organizadas em subpasta e imagens em lote de qualquer site — com verificação automática de integridade.',
    tips: [
      'Use "Analisar" para ver resoluções/formatos ou detectar vídeos incorporados (iframes / JWPlayer).',
      'O histórico salva o link original e permite clicar em "Verificar integridade" para detectar vídeos antigos corrompidos e rebaixá-los com 1 clique ("Corrigir" / "Rebaixar todos").',
      'Consome 0 MB de RAM enquanto não há downloads em andamento.',
    ],
  },
  torrents: {
    badge: 'Downloads P2P',
    title: 'Torrents (Transmission)',
    icon: ArrowDownUp,
    summary:
      'Adicione magnets ou arquivos .torrent, controle limites de velocidade e acompanhe o progresso pela interface integrada.',
    tips: [
      'Use o Modo Tartaruga para reduzir velocidade quando estiver assistindo vídeos ou usando a rede.',
      'Configurações sensíveis da porta 9091 ficam protegidas na área avançada.',
    ],
  },
  files: {
    badge: 'Explorador',
    title: 'Arquivos, Players VR/EQ & Compactação',
    icon: FolderOpen,
    summary:
      'Gerencie arquivos em Lista ou Grade com Lixeira embutida, compactação (.zip/.7z/.tar.gz), duplicados em 4 etapas, player VR 180°/360° e player de áudio com Equalizador de 10 bandas.',
    tips: [
      'No player de vídeo: prévia na linha do tempo, legendas sincronizadas (CC + OpenSubtitles), modo VR 180°/360° (giroscópio / modo óculos) e marcador discreto A→B para vídeo mesclado.',
      'No player de áudio: Equalizador Gráfico de 10 bandas (32 Hz–16 kHz) com pré-amp, 7 presets, toque duplo para zerar uma banda e espectro logarítmico (4096-pt FFT) que acompanha o tema.',
      'Selecione vários itens para mover em 2º plano (com revisão de conflitos), baixar tudo em .zip, compactar (.zip, .7z com senha AES-256, .tar.gz), enviar ao Cofre ou apagar para a Lixeira.',
      'Na Lixeira você pode assistir vídeos, ver fotos e ouvir áudios antes de restaurar ou apagar definitivamente.',
    ],
  },
  vault: {
    badge: 'Privacidade',
    title: 'Cofre Seguro (Opções A & B)',
    icon: Lock,
    summary:
      'Guarde arquivos sensíveis em dois níveis: Espaço Isolado (Opção A, instantâneo) ou Criptografia AES-256-GCM (Opção B).',
    tips: [
      'Sessão exclusiva por dispositivo/navegador com auto-trava a partir de 1 min; invisível quando trancado.',
      'A Opção A tem Lixeira, Duplicados/Cortes, Compactação/Download .zip, Metadados, Legendas e Upscaling IA totalmente isolados.',
      'Ao baixar na Opção A (Downloader ou Torrents), marque a automação para mover e criptografar para a Opção B ao concluir (bloqueada se o arquivo vier corrompido).',
    ],
  },
  terminal: {
    badge: 'Avançado',
    title: 'Terminal Integrado',
    icon: Terminal,
    summary:
      'Acesse o shell do Termux direto pelo navegador com teclas rápidas otimizadas para celular.',
    tips: [
      'Útil para tarefas rápidas sem precisar abrir outro cliente SSH.',
    ],
  },
  logs: {
    badge: 'Diagnóstico',
    title: 'Logs em Tempo Real',
    icon: ScrollText,
    summary:
      'Acompanhe a saída em tempo real de cada serviço ou do próprio painel para diagnosticar erros rapidamente.',
    tips: [
      'Você pode pausar o scroll, pesquisar termos e copiar linhas diretamente do visualizador.',
    ],
  },
  system: {
    badge: 'Personalização',
    title: 'Sistema, Temas & Avançado',
    icon: Settings,
    summary:
      'Personalize modo Claro/Escuro e cor de destaque, teste a velocidade da sua rede e acesse opções avançadas quando precisar.',
    tips: [
      'As configurações técnicas (cache, prévias em lote, usuários e segurança) ficam separadas em "Configurações Avançadas".',
      'Você pode reabrir este Tour ou o Manual a qualquer momento pelo botão "?" no topo.',
    ],
  },
};

export function WelcomeGuideModal({
  open,
  initialMode,
  version,
  username,
  isAdmin,
  visibleTabs,
  onNavigateTab,
  onClose,
}: Props) {
  const [mode, setMode] = useState<'tour' | 'manual'>(initialMode);
  const [stepIdx, setStepIdx] = useState(0);
  const [openAcc, setOpenAcc] = useState<string>('player');

  useEffect(() => {
    if (open) {
      setMode(initialMode);
      setStepIdx(0);
    }
  }, [open, initialMode]);

  const steps = useMemo<TourStep[]>(() => {
    const list: TourStep[] = [
      {
        id: 'welcome',
        badge: `v${version}`,
        title: `Bem-vindo ao Termux Deck, ${username}!`,
        icon: Sparkles,
        summary:
          'Seu painel pessoal para gerenciar arquivos, mídia e serviços no servidor Android de forma leve, rápida e segura — tanto na rede local (LAN) quanto via Tailscale.',
        tips: [
          'Este tour mostra apenas as áreas liberadas para a sua conta.',
          'Em Sistema → Aparência você escolhe modo Claro/Escuro/Sistema, 10 cores de destaque, 6 superfícies, densidade e estilos prontos.',
          'Sempre que tiver dúvidas, clique no ícone "?" no canto superior direito para reabrir este guia.',
        ],
      },
    ];
    for (const t of visibleTabs) {
      const meta = TAB_TOUR_MAP[t];
      if (meta) {
        list.push({ id: t, tab: t, ...meta });
      }
    }
    return list;
  }, [visibleTabs, version, username]);

  const manualSections = useMemo<ManualSection[]>(() => {
    const canVault = visibleTabs.includes('vault');
    const canDownload = visibleTabs.includes('downloader') || visibleTabs.includes('torrents');
    const canCinema = visibleTabs.includes('cinema');

    const sections: ManualSection[] = [
      {
        id: 'player',
        title: 'Player de Vídeo, Áudio & Galeria',
        icon: Film,
        items: [
          {
            heading: 'Controles no celular e PC',
            text: 'No celular: toque simples mostra/oculta os controles por 4,5s, duplo toque nas laterais volta/avança 10s, duplo toque no centro alterna tela cheia e gesto de pinça (2 dedos) aplica zoom livre com arraste. Use o botão Fit/Fill (ou tecla Z) para preencher telas 18:9/20:9. No PC: Espaço/K pausa, M silencia, F tela cheia e J/L ou setas avançam/voltam 10s.',
          },
          {
            heading: 'Prévia na barra de tempo',
            text: 'Se a prévia em miniaturas já foi gerada para o vídeo, deslizar a barra exibe os quadros instantaneamente usando o cache local do navegador e do servidor — inclusive em tela cheia.',
          },
          {
            heading: 'Formatos e Modo Compatível automático',
            text: 'MP4, M4V, WebM, MOV e OGV reproduzem direto por hardware. Para MKV, AVI, HEVC ou áudio AC3/DTS, o player ativa automaticamente o Modo Compatível (ffmpeg ao vivo). Áudios MP3, WAV, OGG, FLAC, M4A, AAC e OPUS também funcionam direto no navegador.',
          },
          {
            heading: 'Zoom, Realce HD+ e Legendas sincronizadas',
            text: 'Use o menu Zoom para alternar entre Fit, Fill e zooms (1.25× a 2.5×) ou faça pinça livre com 2 dedos. O menu Realce aplica filtros de nitidez/contraste na GPU do seu dispositivo (0% CPU no servidor). No menu CC, escolha legendas locais (.srt/.vtt/.ass) ou embutidas do MKV, ajuste atraso/adianto (±500 ms) e tamanho, ou busque online no OpenSubtitles.',
          },
          {
            heading: 'Upscaling em segundo plano (DSP + IA Neural Vulkan + Worker PC)',
            text: 'Em Arquivos ou no Cofre Opção A, amplie vídeos e imagens (incluindo canal de transparência PNG/WebP via IA!). Veja o tempo estimado por modelo (4xLSDIRCompact, RealESRGAN v3, High-Fidelity 4×), use o Worker PC zero-rastro para máxima velocidade e gere Prévia Antes/Depois sincronizada.',
          },
          {
            heading: 'Player VR 180°/360° & Equalizador de Áudio 10 Bandas',
            text: 'Vídeos VR suportam projeções 180° SBS, 360°, 360° TB e 360° SBS com giroscópio, arraste/pinça e modo óculos lado a lado. Áudios abrem com o DeckAudioPlayer: 10 bandas verticais (32 Hz–16 kHz), pré-amp, limitador anti-clipping, 7 presets, toque duplo para zerar e visualizador de espectro logarítmico (4096-pt FFT) que acompanha o tema.',
          },
          {
            heading: 'Compactação, Lote, Lixeira & Duplicados (4 etapas)',
            text: 'Compacte pastas/seleções em .zip, .7z (senha AES-256) ou .tar.gz e baixe pastas inteiras ou lotes em .zip. A Lixeira permite assistir/ver/ouvir arquivos antes de restaurar ou apagar. O localizador de Duplicados detecta cópias exatas (SHA-256), visuais (128-bit H+V + cor) e cortes/trechos de vídeo, com checagem de integridade e opção "Refazer" ignorando o cache.',
          },
        ],
      },
    ];

    if (canCinema) {
      sections.push({
        id: 'cinema',
        title: 'Cinema (Jellyfin)',
        icon: Server,
        items: [
          {
            heading: 'Organização de pastas',
            text: 'Coloque filmes em ~/Downloads/media/filmes e séries em ~/Downloads/media/series (dentro do Debian do Jellyfin, essa pasta é montada em /media).',
          },
          {
            heading: 'Economia de RAM',
            text: 'O Jellyfin é iniciado sob demanda na aba Cinema. Ao terminar de assistir, clique em parar para liberar memória no aparelho.',
          },
        ],
      });
    }

    if (canVault) {
      sections.push({
        id: 'vault',
        title: 'Cofre Seguro (Opção A vs Opção B)',
        icon: Lock,
        items: [
          {
            heading: 'Opção A (Espaço Isolado)',
            text: 'Pasta isolada protegida pela senha do Cofre, com suporte a pastas, miniaturas, prévias e reprodução instantânea de vídeos.',
          },
          {
            heading: 'Opção B (AES-256-GCM)',
            text: 'Criptografa nome e conteúdo em blocos de 256 KB no disco, sem gerar cache em disco. A chave fica apenas em RAM enquanto destrancado.',
          },
          {
            heading: 'Privacidade e automação A → B',
            text: 'Enquanto o Cofre está trancado (ou para contas sem permissão), downloads e torrents salvos no Cofre ficam 100% ocultos do histórico. Ao baixar na Opção A, você pode marcar a opção de mover e criptografar automaticamente para a Opção B ao concluir.',
          },
        ],
      });
    }

    if (canDownload) {
      sections.push({
        id: 'downloads',
        title: 'Downloader & Torrents',
        icon: Download,
        items: [
          {
            heading: 'Desbloqueio inline',
            text: canVault
              ? 'Se você escolher salvar no Cofre enquanto ele estiver trancado, pode digitar a senha ali mesmo sem precisar ir até a aba Cofre e voltar.'
              : 'Escolha a pasta de destino desejada para salvar vídeos, áudios ou torrents diretamente no servidor.',
          },
          {
            heading: 'Links de sites com iframe/player',
            text: 'No Downloader, clique em "Analisar" antes de baixar: o scraper detecta fluxos HLS/DASH (.m3u8/.mpd) e fontes incorporadas automaticamente.',
          },
        ],
      });
    }

    sections.push({
      id: 'themes',
      title: 'Aparência, Temas & Atalhos',
      icon: Palette,
      items: [
        {
          heading: 'Modo Claro / Escuro / Sistema',
          text: 'Por padrão o painel acompanha o tema do seu sistema operacional sem piscar ao carregar. Alterne pelo botão no topo ou em Sistema → Aparência.',
        },
        {
          heading: 'Cores, superfícies e estilos prontos',
          text: 'Escolha entre 10 cores de destaque, 6 superfícies (incluindo Vidro Translúcido, Meia-Noite, Areia & Papel, OLED Puro e Grafite Sólido), densidade Confortável/Compacta e 6 estilos prontos de 1 clique. O status "Rodando" permanece verde para leitura rápida.',
        },
      ],
    });

    if (isAdmin) {
      sections.push({
        id: 'admin',
        title: 'Administração & Recuperação (Termux)',
        icon: Terminal,
        items: [
          {
            heading: 'Comandos rápidos no SSH/Termux',
            text: 'deck-status mostra o estado do runsv, health check, RAM e portas abertas. deck-restart reinicia o painel com segurança. deck-passwd altera senhas ou cria usuários pelo terminal.',
          },
          {
            heading: 'Auto-recuperação',
            text: 'Quando supervisionado pelo runsv (termux-services), o painel reinicia automaticamente em ~1 segundo caso o processo seja encerrado por falta de memória.',
          },
          {
            heading: 'Configurações Avançadas',
            text: 'A área de Configurações Avançadas é controlada por permissão própria (Admin ou Config. Avançadas) e reúne cache em disco, geração automática LRU, pré-geração em lote, ajustes de decodificação, gestão de usuários e segurança da porta 9091.',
          },
        ],
      });
    }

    return sections;
  }, [visibleTabs, isAdmin]);

  if (!open) return null;

  const currentStep = steps[Math.min(stepIdx, steps.length - 1)];
  const StepIcon = currentStep.icon;
  const isLast = stepIdx >= steps.length - 1;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-md p-3 sm:p-6"
      onClick={() => onClose(true)}
    >
      <div
        className="glass-card w-full max-w-2xl max-h-[90vh] overflow-hidden flex flex-col"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between gap-3 border-b border-white/[0.08] px-5 py-4">
          <div className="flex items-center gap-2 rounded-xl border border-white/[0.08] bg-white/[0.04] p-1">
            <button
              type="button"
              onClick={() => setMode('tour')}
              className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition ${
                mode === 'tour'
                  ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/35'
                  : 'text-zinc-400 border border-transparent hover:text-zinc-100'
              }`}
            >
              <Compass className="h-3.5 w-3.5" />
              <span>Tour Guiado</span>
            </button>
            <button
              type="button"
              onClick={() => setMode('manual')}
              className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition ${
                mode === 'manual'
                  ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/35'
                  : 'text-zinc-400 border border-transparent hover:text-zinc-100'
              }`}
            >
              <BookOpen className="h-3.5 w-3.5" />
              <span>Manual de Uso</span>
            </button>
          </div>
          <button
            type="button"
            onClick={() => onClose(true)}
            className="rounded-lg p-1.5 text-zinc-400 hover:bg-white/[0.08] hover:text-zinc-100"
            aria-label="Fechar guia"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Body */}
        {mode === 'tour' ? (
          <div className="flex-1 overflow-y-auto p-5 sm:p-6 space-y-5">
            <div className="flex items-start gap-4">
              <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-emerald-500/15 border border-emerald-500/30">
                <StepIcon className="h-6 w-6 text-emerald-400" />
              </div>
              <div className="min-w-0 flex-1 space-y-1">
                <span className="inline-flex rounded-full border border-emerald-500/25 bg-emerald-500/10 px-2.5 py-0.5 text-[10px] font-mono font-medium text-emerald-300">
                  {currentStep.badge}
                </span>
                <h2 className="text-lg font-semibold text-zinc-100">{currentStep.title}</h2>
                <p className="text-sm text-zinc-300 leading-relaxed">{currentStep.summary}</p>
              </div>
            </div>

            <div className="rounded-2xl border border-white/[0.07] bg-white/[0.04] p-4 space-y-2.5">
              <div className="text-[11px] font-medium uppercase tracking-wider text-zinc-500">
                Dicas rápidas
              </div>
              <ul className="space-y-2">
                {currentStep.tips.map((tip, i) => (
                  <li key={i} className="flex items-start gap-2.5 text-xs text-zinc-300 leading-relaxed">
                    <span className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-emerald-400" />
                    <span>{tip}</span>
                  </li>
                ))}
              </ul>
            </div>

            {currentStep.tab && (
              <div className="flex justify-end">
                <button
                  type="button"
                  onClick={() => {
                    onNavigateTab(currentStep.tab!);
                    onClose(true);
                  }}
                  className="btn-secondary py-1.5 px-3 text-xs"
                >
                  Abrir aba {TAB_TOUR_MAP[currentStep.tab].title.split(' ')[0]}
                </button>
              </div>
            )}

            {/* Progress dots */}
            <div className="flex items-center justify-center gap-1.5 pt-1">
              {steps.map((s, idx) => (
                <button
                  key={s.id}
                  type="button"
                  onClick={() => setStepIdx(idx)}
                  aria-label={`Ir para passo ${idx + 1}`}
                  className={`h-1.5 rounded-full transition-all ${
                    idx === stepIdx ? 'w-6 bg-emerald-400' : 'w-1.5 bg-white/20 hover:bg-white/40'
                  }`}
                />
              ))}
            </div>
          </div>
        ) : (
          <div className="flex-1 overflow-y-auto p-5 space-y-2.5">
            {manualSections.map((sec) => {
              const Icon = sec.icon;
              const isOpen = openAcc === sec.id;
              return (
                <div
                  key={sec.id}
                  className="overflow-hidden rounded-2xl border border-white/[0.08] bg-white/[0.02]"
                >
                  <button
                    type="button"
                    onClick={() => setOpenAcc(isOpen ? '' : sec.id)}
                    className="flex w-full items-center justify-between gap-3 px-4 py-3 text-left transition hover:bg-white/[0.04]"
                  >
                    <span className="flex items-center gap-2.5 text-sm font-medium text-zinc-100">
                      <Icon className="h-4 w-4 text-emerald-400 shrink-0" />
                      <span>{sec.title}</span>
                    </span>
                    <ChevronDown
                      className={`h-4 w-4 text-zinc-400 transition-transform ${
                        isOpen ? 'rotate-180' : ''
                      }`}
                    />
                  </button>
                  {isOpen && (
                    <div className="space-y-3 border-t border-white/[0.06] bg-[#0A0C12]/50 px-4 py-3.5">
                      {sec.items.map((it) => (
                        <div key={it.heading} className="space-y-0.5">
                          <div className="text-xs font-semibold text-zinc-200">{it.heading}</div>
                          <p className="text-xs text-zinc-400 leading-relaxed">{it.text}</p>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              );
            })}
            <div className="pt-2 text-center font-mono text-[11px] text-zinc-500">
              Termux Deck v{version}
            </div>
          </div>
        )}

        {/* Footer */}
        <div className="flex items-center justify-between gap-2 border-t border-white/[0.08] px-5 py-3.5">
          {mode === 'tour' ? (
            <>
              <button
                type="button"
                onClick={() => onClose(true)}
                className="text-xs text-zinc-400 hover:text-zinc-100"
              >
                Pular tour
              </button>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={stepIdx === 0}
                  onClick={() => setStepIdx((i) => Math.max(0, i - 1))}
                  className="btn-secondary py-1.5 px-3 text-xs"
                >
                  <ChevronLeft className="h-3.5 w-3.5" />
                  <span>Anterior</span>
                </button>
                {isLast ? (
                  <button
                    type="button"
                    onClick={() => onClose(true)}
                    className="btn-primary py-1.5 px-4 text-xs"
                  >
                    Concluir
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => setStepIdx((i) => Math.min(steps.length - 1, i + 1))}
                    className="btn-primary py-1.5 px-4 text-xs"
                  >
                    <span>Próximo</span>
                    <ChevronRight className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
            </>
          ) : (
            <>
              <button
                type="button"
                onClick={() => {
                  setStepIdx(0);
                  setMode('tour');
                }}
                className="text-xs text-emerald-300 hover:underline"
              >
                Iniciar tour passo a passo
              </button>
              <button
                type="button"
                onClick={() => onClose(true)}
                className="btn-primary py-1.5 px-4 text-xs"
              >
                Fechar
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
