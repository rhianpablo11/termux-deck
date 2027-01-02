import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import {
  Activity,
  ChevronLeft,
  ChevronRight,
  Disc3,
  FolderOpen,
  ListMusic,
  Loader2,
  Music,
  Pause,
  Play,
  Plus,
  RefreshCw,
  Repeat,
  Repeat1,
  RotateCcw,
  RotateCw,
  Search,
  Shuffle,
  Sliders,
  Sparkles,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import { api } from '../lib/api';
import { CONCERT_HALL_OPTIONS, SUBAO_OPTIONS } from '../lib/audioDsp';
import { useAudioPlayer } from '../lib/audioPlayerContext';
import {
  BUILTIN_EQ_PRESETS,
  computeDynamicLoudness,
  EQ_FREQS,
  EQ_LABELS,
  LOUDNESS_LABELS,
  LOUDNESS_ORDER,
  VISUALIZER_MODES,
  type EqPreset,
} from '../lib/audioPresets';
import { formatBytes } from '../lib/format';
import type { AudioQueueItem, MusicAlbum, MusicTrack } from '../lib/types';
import { AudioVisualizer, type VizThemeColors } from '../components/AudioVisualizer';
import { DspProcessorPanel } from '../components/DspProcessorPanel';
import { SuaMusicaPanel } from '../components/SuaMusicaPanel';

type PanelTab = 'queue' | 'eq' | 'dsp' | 'suamusica';

function parseRgbTriplet(raw: string, fallback: string): string {
  const parts = raw.trim().split(/\s+/).filter(Boolean);
  return parts.length >= 3 ? `${parts[0]}, ${parts[1]}, ${parts[2]}` : fallback;
}

function readThemeColors(): VizThemeColors {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return {
      isLight: false,
      accent300: '110, 231, 183',
      accent400: '52, 211, 153',
      accent500: '16, 185, 129',
      accent600: '5, 150, 105',
    };
  }
  const root = document.documentElement;
  const cs = getComputedStyle(root);
  return {
    isLight: root.classList.contains('light'),
    accent300: parseRgbTriplet(cs.getPropertyValue('--accent-300'), '110, 231, 183'),
    accent400: parseRgbTriplet(cs.getPropertyValue('--accent-400'), '52, 211, 153'),
    accent500: parseRgbTriplet(cs.getPropertyValue('--accent-500'), '16, 185, 129'),
    accent600: parseRgbTriplet(cs.getPropertyValue('--accent-600'), '5, 150, 105'),
  };
}

function fmtTime(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) return '0:00';
  const s = Math.floor(sec);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`;
  return `${m}:${String(r).padStart(2, '0')}`;
}

function tracksToQueue(tracks: MusicTrack[]): AudioQueueItem[] {
  return tracks.map((t) => ({
    key: t.path,
    title: t.name.replace(/\.[^.]+$/, ''),
    subtitle: t.album_folder,
    src: t.inline_url,
    downloadUrl: t.download_url,
    coverUrl: t.cover_url,
    metaUrl: t.meta_url,
    filePath: t.path,
  }));
}

export function MusicView({
  onNotify,
}: {
  onNotify: (type: 'ok' | 'err', text: string) => void;
}) {
  const player = useAudioPlayer();
  const [rootPath, setRootPath] = useState('');
  const [customPath, setCustomPath] = useState('');
  const [dirSuggestions, setDirSuggestions] = useState<string[]>([]);
  const [showDirSuggest, setShowDirSuggest] = useState(false);
  const [albums, setAlbums] = useState<MusicAlbum[]>([]);
  const [tracks, setTracks] = useState<MusicTrack[]>([]);
  const [loading, setLoading] = useState(true);
  const [errMsg, setErrMsg] = useState('');
  const [selectedAlbum, setSelectedAlbum] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [libTab, setLibTab] = useState<'albums' | 'tracks'>('albums');
  const [panelTab, setPanelTab] = useState<PanelTab>('queue');
  const [savingPreset, setSavingPreset] = useState(false);
  const [newPresetName, setNewPresetName] = useState('');
  const [coverFailed, setCoverFailed] = useState<string | null>(null);
  const [albumCoverFailed, setAlbumCoverFailed] = useState<Record<string, boolean>>({});
  const [themeColors, setThemeColors] = useState<VizThemeColors>(() => readThemeColors());

  useEffect(() => {
    const sync = () => setThemeColors(readThemeColors());
    sync();
    const obs = new MutationObserver(sync);
    obs.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['class', 'data-accent', 'data-surface'],
    });
    return () => obs.disconnect();
  }, []);

  const loadLibrary = useCallback(async (dir?: string) => {
    setLoading(true);
    setErrMsg('');
    try {
      const res = await api.getMusicLibrary(dir);
      setRootPath(res.root);
      setCustomPath(res.root);
      setAlbums(res.albums || []);
      setTracks(res.tracks || []);
      setSelectedAlbum(null);
      setAlbumCoverFailed({});
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : 'Erro ao carregar biblioteca de músicas.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadLibrary();
  }, [loadLibrary]);

  useEffect(() => {
    if (!showDirSuggest) return;
    const t = window.setTimeout(() => {
      api
        .suggestDirs(customPath, 10)
        .then(setDirSuggestions)
        .catch(() => setDirSuggestions([]));
    }, 180);
    return () => window.clearTimeout(t);
  }, [customPath, showDirSuggest]);

  const filteredTracks = useMemo(() => {
    const q = search.trim().toLowerCase();
    return tracks.filter((t) => {
      if (selectedAlbum && t.parent !== selectedAlbum) return false;
      if (q && !t.name.toLowerCase().includes(q) && !t.album_folder.toLowerCase().includes(q)) {
        return false;
      }
      return true;
    });
  }, [tracks, selectedAlbum, search]);

  const filteredAlbums = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return albums;
    return albums.filter((a) => a.name.toLowerCase().includes(q));
  }, [albums, search]);

  const handlePlayTracks = (list: MusicTrack[], startIdx = 0) => {
    if (!list.length) return;
    player.loadQueue(tracksToQueue(list), startIdx, true);
  };

  const handlePlayShuffle = (list: MusicTrack[]) => {
    if (!list.length) return;
    if (!player.shuffle) player.toggleShuffle();
    const rand = Math.floor(Math.random() * list.length);
    player.loadQueue(tracksToQueue(list), rand, true);
  };

  const handleSavePreset = (e: FormEvent) => {
    e.preventDefault();
    if (!newPresetName.trim()) return;
    player.savePreset(newPresetName.trim());
    setNewPresetName('');
    setSavingPreset(false);
  };

  const applyEqPreset = (p: EqPreset) => {
    player.setEqState((prev) => ({
      ...prev,
      enabled: true,
      preset: p.id,
      preamp: p.preamp,
      gains: [...p.gains],
    }));
  };

  const loudBoost = computeDynamicLoudness(
    player.eqState.loudness,
    player.muted ? 0 : player.volume
  );
  const allPresets = [...BUILTIN_EQ_PRESETS, ...player.customPresets];
  const displayTitle = player.meta?.title?.trim() || player.currentTrack?.title || 'Nenhuma faixa tocando';
  const displayArtist = player.meta?.artist?.trim() || '';
  const displayAlbum = player.meta?.album?.trim() || '';
  const showCover = Boolean(player.coverUrl && coverFailed !== player.coverUrl);

  return (
    <div className="space-y-4 sm:space-y-5 pb-24 sm:pb-6">
      {/* Flagship Now Playing Stage */}
      <section className="glass-card relative overflow-hidden rounded-3xl border border-white/[0.1] p-3.5 sm:p-6">
        {showCover && player.coverUrl && (
          <img
            src={player.coverUrl}
            alt=""
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 h-full w-full scale-125 object-cover opacity-[0.16] blur-3xl saturate-150"
          />
        )}
        <div className="relative z-10 grid grid-cols-1 lg:grid-cols-12 gap-5 lg:gap-6 items-start">
          {/* Left: Artwork + Title + Visualizer + Controls */}
          <div className="lg:col-span-6 space-y-4">
            <div className="flex flex-col sm:flex-row items-center sm:items-end gap-4">
              <div
                className={`relative aspect-square w-32 sm:w-44 shrink-0 overflow-hidden rounded-2xl border shadow-xl transition-transform duration-300 ${
                  themeColors.isLight
                    ? 'border-slate-900/10 bg-slate-100'
                    : 'border-white/15 bg-[#0A0C12]'
                } ${player.playing ? 'scale-100' : 'scale-[0.95]'}`}
              >
                {showCover && player.coverUrl ? (
                  <img
                    src={player.coverUrl}
                    alt={displayTitle}
                    onError={() => setCoverFailed(player.coverUrl)}
                    className="h-full w-full object-cover"
                  />
                ) : (
                  <div
                    className={`flex h-full w-full items-center justify-center ${
                      themeColors.isLight
                        ? 'bg-gradient-to-br from-emerald-500/15 via-slate-50 to-slate-200/90 text-emerald-600'
                        : 'bg-gradient-to-br from-emerald-500/20 via-sky-500/10 to-black/60 text-emerald-300'
                    }`}
                  >
                    <Music className="h-14 w-14 opacity-80" />
                  </div>
                )}
              </div>

              <div className="min-w-0 flex-1 text-center sm:text-left space-y-1">
                <div className="text-[10px] font-mono uppercase tracking-[0.14em] text-emerald-300/90">
                  {player.playing ? 'Tocando agora' : player.currentTrack ? 'Pausado' : 'Biblioteca de Áudio'}
                </div>
                <h2 className="text-lg sm:text-2xl font-bold tracking-tight text-zinc-50 line-clamp-2">
                  {displayTitle}
                </h2>
                <p className="text-xs sm:text-sm text-zinc-300 truncate">
                  {[displayArtist, displayAlbum].filter(Boolean).join(' · ') ||
                    (player.currentTrack ? player.currentTrack.subtitle || 'Sem metadados' : `${tracks.length} faixa(s) disponível(is)`)}
                </p>
                <div className="flex flex-wrap items-center justify-center sm:justify-start gap-1.5 pt-1">
                  {player.meta?.genre && (
                    <span className="rounded-full border border-white/10 bg-white/[0.06] px-2 py-0.5 text-[10px] font-mono text-zinc-300">
                      {player.meta.genre}
                    </span>
                  )}
                  {player.eqState.loudness !== 'off' && (
                    <span className="rounded-full border border-amber-500/35 bg-amber-500/15 px-2 py-0.5 text-[10px] font-mono text-amber-200">
                      Loud +{loudBoost.lowDb.toFixed(1)}dB
                    </span>
                  )}
                  {player.dspState.enabled && (
                    <span className="rounded-full border border-emerald-500/35 bg-emerald-500/15 px-2 py-0.5 text-[10px] font-mono text-emerald-200">
                      DSP ON
                    </span>
                  )}
                </div>
              </div>
            </div>

            {/* Visualizer bar */}
            <div className="space-y-1.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-nowrap overflow-x-auto no-scrollbar sm:flex-wrap gap-1 max-w-full">
                  {VISUALIZER_MODES.map((m) => (
                    <button
                      key={m.id}
                      type="button"
                      onClick={() => player.setVizMode(m.id)}
                      className={`shrink-0 rounded-md px-2.5 sm:px-2 py-1 sm:py-0.5 text-[10.5px] sm:text-[10px] font-medium transition select-none active:scale-95 ${
                        player.vizMode === m.id
                          ? themeColors.isLight
                            ? 'bg-emerald-500/15 text-emerald-700 border border-emerald-600/35'
                            : 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40'
                          : 'text-zinc-500 hover:text-zinc-200 border border-transparent'
                      }`}
                    >
                      {m.label}
                    </button>
                  ))}
                </div>
                {player.currentTrack && (
                  <button
                    type="button"
                    onClick={player.cycleSpeed}
                    className="rounded-md border border-white/[0.08] bg-white/[0.04] px-2 py-0.5 font-mono text-[10px] text-zinc-300 hover:bg-white/[0.08]"
                  >
                    {player.speed}×
                  </button>
                )}
              </div>
              <AudioVisualizer
                analyser={player.engine?.analyser ?? null}
                sampleRate={player.engine?.ctx.sampleRate ?? 48000}
                playing={player.playing}
                mode={player.vizMode}
                themeColors={themeColors}
                engine={player.engine}
                eqState={player.eqState}
                dspState={player.dspState}
                volume={player.muted ? 0 : player.volume}
              />
            </div>

            {player.error && (
              <div className="rounded-xl border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-300">
                {player.error}
              </div>
            )}

            {/* Seek bar */}
            <div className="space-y-1">
              <input
                type="range"
                min={0}
                max={player.duration || 1}
                step={0.1}
                value={Math.min(player.currentTime, player.duration || 1)}
                onChange={(e) => player.seek(Number(e.target.value))}
                disabled={!player.currentTrack}
                className="w-full accent-emerald-500 cursor-pointer h-1.5 disabled:opacity-40"
                style={{ touchAction: 'none' }}
              />
              <div className="flex justify-between font-mono text-[11px] tabular-nums text-zinc-400">
                <span>{fmtTime(player.currentTime)}</span>
                <span>{fmtTime(player.duration)}</span>
              </div>
            </div>

            {/* Transport Controls */}
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 sm:gap-2">
              <div className="flex items-center justify-center sm:justify-start gap-1.5 sm:gap-1.5">
                <button
                  type="button"
                  onClick={player.toggleShuffle}
                  className={`flex h-10 w-10 sm:h-auto sm:w-auto items-center justify-center rounded-xl border p-2 transition select-none active:scale-95 ${
                    player.shuffle
                      ? 'border-emerald-500/45 bg-emerald-500/20 text-emerald-300'
                      : 'border-white/[0.08] bg-white/[0.04] text-zinc-400 hover:text-zinc-100'
                  }`}
                  title="Ordem aleatória"
                >
                  <Shuffle className="h-4 w-4" />
                </button>
                <button
                  type="button"
                  onClick={player.prev}
                  disabled={!player.currentTrack}
                  className="flex h-11 w-11 sm:h-auto sm:w-auto items-center justify-center rounded-xl p-2 text-zinc-200 hover:bg-white/[0.08] disabled:opacity-35 select-none active:scale-95"
                  title="Anterior"
                >
                  <ChevronLeft className="h-5 w-5" />
                </button>
                <button
                  type="button"
                  onClick={() => player.seekBy(-10)}
                  disabled={!player.currentTrack}
                  className="hidden sm:inline-flex rounded-xl p-2 text-zinc-300 hover:bg-white/[0.08] disabled:opacity-35"
                  title="Voltar 10s"
                >
                  <RotateCcw className="h-4 w-4" />
                </button>
                <button
                  type="button"
                  onClick={() =>
                    player.currentTrack ? player.togglePlay() : handlePlayTracks(filteredTracks, 0)
                  }
                  disabled={!player.currentTrack && filteredTracks.length === 0}
                  className="flex h-[52px] w-[52px] sm:h-12 sm:w-12 items-center justify-center rounded-full bg-emerald-500 shadow-lg hover:bg-emerald-400 active:scale-95 transition disabled:opacity-40 select-none"
                  style={{ color: 'rgb(var(--accent-on-primary))' }}
                  title={player.playing ? 'Pausar' : 'Reproduzir'}
                >
                  {player.playing ? <Pause className="h-5 w-5" /> : <Play className="h-5 w-5 ml-0.5" />}
                </button>
                <button
                  type="button"
                  onClick={() => player.seekBy(10)}
                  disabled={!player.currentTrack}
                  className="hidden sm:inline-flex rounded-xl p-2 text-zinc-300 hover:bg-white/[0.08] disabled:opacity-35"
                  title="Avançar 10s"
                >
                  <RotateCw className="h-4 w-4" />
                </button>
                <button
                  type="button"
                  onClick={player.next}
                  disabled={!player.currentTrack}
                  className="flex h-11 w-11 sm:h-auto sm:w-auto items-center justify-center rounded-xl p-2 text-zinc-200 hover:bg-white/[0.08] disabled:opacity-35 select-none active:scale-95"
                  title="Próxima"
                >
                  <ChevronRight className="h-5 w-5" />
                </button>
                <button
                  type="button"
                  onClick={player.cycleRepeat}
                  className={`flex h-10 w-10 sm:h-auto sm:w-auto items-center justify-center rounded-xl border p-2 transition select-none active:scale-95 ${
                    player.repeatMode !== 'off'
                      ? 'border-emerald-500/45 bg-emerald-500/20 text-emerald-300'
                      : 'border-white/[0.08] bg-white/[0.04] text-zinc-400 hover:text-zinc-100'
                  }`}
                  title="Alternar repetição"
                >
                  {player.repeatMode === 'one' ? (
                    <Repeat1 className="h-4 w-4" />
                  ) : (
                    <Repeat className="h-4 w-4" />
                  )}
                </button>
              </div>

              <div className="flex items-center gap-2 rounded-xl border border-white/[0.08] bg-white/[0.04] px-3 py-1.5 w-full sm:w-auto">
                <button
                  type="button"
                  onClick={player.toggleMute}
                  className="text-zinc-300 hover:text-zinc-100 p-1 select-none"
                >
                  {player.muted || player.volume === 0 ? (
                    <VolumeX className="h-4 w-4 text-red-300" />
                  ) : (
                    <Volume2 className="h-4 w-4" />
                  )}
                </button>
                <input
                  type="range"
                  min={0}
                  max={1}
                  step={0.02}
                  value={player.muted ? 0 : player.volume}
                  onChange={(e) => player.setVolume(Number(e.target.value))}
                  className="flex-1 sm:w-20 accent-emerald-500 cursor-pointer"
                  style={{ touchAction: 'pan-y' }}
                  aria-label="Volume"
                />
              </div>
            </div>

            {/* Loudness + Sala de Concertos + Subão Trio Goiano quick bar */}
            <div className="space-y-2">
              <div className="flex flex-nowrap overflow-x-auto no-scrollbar sm:flex-wrap items-center gap-1.5 text-[10.5px] pb-0.5">
                <span className="shrink-0 text-zinc-400 font-medium mr-1">Loudness:</span>
                {LOUDNESS_ORDER.map((lm) => (
                  <button
                    key={lm}
                    type="button"
                    onClick={() => player.setLoudness(lm)}
                    className={`shrink-0 rounded-full border px-2.5 py-1 sm:py-0.5 font-medium transition select-none active:scale-95 ${
                      player.eqState.loudness === lm
                        ? themeColors.isLight
                          ? 'border-amber-600/45 bg-amber-500/20 text-amber-900'
                          : 'border-amber-500/50 bg-amber-500/20 text-amber-200'
                        : 'border-white/[0.08] bg-white/[0.04] text-zinc-400 hover:text-zinc-100'
                    }`}
                  >
                    {LOUDNESS_LABELS[lm]}
                  </button>
                ))}
                {player.eqState.loudness === 'auto' && player.volume >= 0.96 && (
                  <span className={`shrink-0 text-[10px] ml-1 ${themeColors.isLight ? 'text-amber-700' : 'text-amber-200/80'}`}>
                    Abaixe o volume do player (ou use Fixo no celular)
                  </span>
                )}
              </div>

              <div className="flex flex-nowrap overflow-x-auto no-scrollbar sm:flex-wrap items-center gap-1.5 text-[10.5px] pb-0.5">
                <span className="shrink-0 inline-flex items-center gap-1 text-zinc-400 font-medium mr-0.5">
                  <Sparkles className="h-3 w-3 text-sky-400" />
                  Ambiente:
                </span>
                {CONCERT_HALL_OPTIONS.map((opt) => {
                  const active =
                    player.dspState.enabled && player.dspState.concertHall === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      title={opt.desc}
                      onClick={() =>
                        player.setDspState({
                          ...player.dspState,
                          enabled: true,
                          concertHall: opt.id,
                        })
                      }
                      className={`shrink-0 rounded-full border px-2.5 sm:px-2 py-1 sm:py-0.5 font-medium transition select-none active:scale-95 ${
                        active || (!player.dspState.enabled && opt.id === 'off')
                          ? themeColors.isLight
                            ? 'border-sky-600/45 bg-sky-500/15 text-sky-800'
                            : 'border-sky-500/45 bg-sky-500/20 text-sky-200'
                          : 'border-white/[0.08] bg-white/[0.04] text-zinc-400 hover:text-zinc-100'
                      }`}
                    >
                      {opt.label === 'Sala de Concertos' ? 'Concertos' : opt.label === 'Salão / Auditório' ? 'Auditório' : opt.label}
                    </button>
                  );
                })}
                <span className="shrink-0 text-zinc-400 font-medium ml-1.5">Subão:</span>
                {SUBAO_OPTIONS.filter((o) => o.id !== 'off').map((opt) => {
                  const active =
                    player.dspState.enabled && player.dspState.subaoMode === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      title={opt.desc}
                      onClick={() =>
                        player.setDspState({
                          ...player.dspState,
                          enabled: true,
                          subaoMode: active ? 'off' : opt.id,
                        })
                      }
                      className={`shrink-0 rounded-full border px-2.5 sm:px-2 py-1 sm:py-0.5 font-medium transition select-none active:scale-95 ${
                        active
                          ? themeColors.isLight
                            ? 'border-amber-600/45 bg-amber-500/20 text-amber-900'
                            : 'border-amber-400/50 bg-amber-500/20 text-amber-200'
                          : 'border-white/[0.08] bg-white/[0.04] text-zinc-400 hover:text-zinc-100'
                      }`}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>
            </div>
          </div>

          {/* Right: Tabbed Studio Drawer (Queue | EQ 10B | DSP STX/DBX | Sua Música) */}
          <div
            className={`lg:col-span-6 rounded-2xl border p-3.5 space-y-3 min-h-[290px] ${
              themeColors.isLight
                ? 'border-slate-900/10 bg-slate-900/[0.03]'
                : 'border-white/[0.08] bg-black/30'
            }`}
          >
            <div className="flex flex-nowrap overflow-x-auto no-scrollbar sm:flex-wrap gap-1 border-b border-white/[0.07] pb-2">
              {(
                [
                  { id: 'queue', label: `Fila (${player.queue.length})`, icon: ListMusic },
                  { id: 'eq', label: 'EQ 10B', icon: Sliders },
                  { id: 'dsp', label: 'DSP STX/DBX', icon: Activity },
                  { id: 'suamusica', label: 'Sua Música', icon: Disc3 },
                ] as const
              ).map(({ id, label, icon: Icon }) => (
                <button
                  key={id}
                  type="button"
                  onClick={() => setPanelTab(id)}
                  className={`shrink-0 min-h-[36px] sm:min-h-0 inline-flex items-center gap-1.5 rounded-lg border px-3 sm:px-2.5 py-1.5 sm:py-1 text-[11.5px] sm:text-[11px] font-medium transition select-none active:scale-95 ${
                    panelTab === id
                      ? 'border-emerald-500/45 bg-emerald-500/20 text-emerald-300'
                      : 'border-transparent text-zinc-400 hover:bg-white/[0.06] hover:text-zinc-100'
                  }`}
                >
                  <Icon className="h-3.5 w-3.5" />
                  {label}
                </button>
              ))}
            </div>

            {panelTab === 'queue' && (
              <div className="max-h-72 overflow-y-auto divide-y divide-white/[0.05]">
                {player.queue.length === 0 ? (
                  <div className="py-10 text-center text-xs text-zinc-500">
                    Escolha um álbum ou faixa abaixo para começar a tocar.
                  </div>
                ) : (
                  player.queue.map((item, idx) => {
                    const isAct = idx === player.activeIndex;
                    return (
                      <button
                        key={item.key}
                        type="button"
                        onClick={() => player.selectIndex(idx)}
                        className={`flex w-full items-center gap-2.5 px-2.5 py-2 text-left text-xs rounded-lg transition ${
                          isAct
                            ? 'bg-emerald-500/15 text-emerald-300 font-semibold'
                            : 'text-zinc-300 hover:bg-white/[0.05]'
                        }`}
                      >
                        <span className="w-5 shrink-0 font-mono text-[10px] text-zinc-500 text-right">
                          {isAct ? '▶' : idx + 1}
                        </span>
                        <span className="truncate flex-1">{item.title}</span>
                        <span className="hidden sm:inline shrink-0 text-[10px] text-zinc-500 truncate max-w-[120px]">
                          {item.subtitle}
                        </span>
                      </button>
                    );
                  })
                )}
              </div>
            )}

            {panelTab === 'eq' && (
              <div className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <button
                    type="button"
                    onClick={() => player.setEqState((p) => ({ ...p, enabled: !p.enabled }))}
                    className={`rounded-full border px-2.5 py-0.5 text-[10px] font-semibold ${
                      player.eqState.enabled
                        ? 'border-emerald-500/45 bg-emerald-500/20 text-emerald-300'
                        : 'border-white/[0.1] bg-white/[0.05] text-zinc-400'
                    }`}
                  >
                    EQ {player.eqState.enabled ? 'ATIVO' : 'BYPASS'}
                  </button>
                  <div className="flex items-center gap-2 font-mono text-[10px] text-zinc-400">
                    <span>Pré-amp</span>
                    <input
                      type="range"
                      min={-12}
                      max={6}
                      step={0.5}
                      value={player.eqState.preamp}
                      onChange={(e) =>
                        player.setEqState((p) => ({ ...p, preamp: Number(e.target.value) }))
                      }
                      className="w-20 accent-emerald-500"
                      style={{ touchAction: 'none' }}
                    />
                    <span className="w-10 text-right text-zinc-200">
                      {player.eqState.preamp > 0 ? `+${player.eqState.preamp}` : player.eqState.preamp}dB
                    </span>
                    <button
                      type="button"
                      onClick={() => applyEqPreset(BUILTIN_EQ_PRESETS[0])}
                      className="rounded-md border border-white/[0.08] bg-white/[0.04] px-2 py-0.5 text-zinc-300"
                    >
                      Reset
                    </button>
                  </div>
                </div>

                <div className="flex flex-wrap gap-1.5">
                  {allPresets.map((p) => {
                    const isSel = player.eqState.preset === p.id && player.eqState.enabled;
                    const isPar = p.group === 'paredao';
                    return (
                      <span
                        key={p.id}
                        className={`inline-flex items-center rounded-full border text-[10px] font-medium ${
                          isSel
                            ? isPar
                              ? 'border-amber-500/50 bg-amber-500/20 text-amber-200'
                              : 'border-emerald-500/45 bg-emerald-500/20 text-emerald-300'
                            : isPar
                            ? 'border-amber-500/25 bg-amber-500/10 text-amber-300/90'
                            : 'border-white/[0.08] bg-white/[0.03] text-zinc-400 hover:text-zinc-200'
                        }`}
                      >
                        <button type="button" onClick={() => applyEqPreset(p)} className="px-2 py-0.5">
                          {p.label}
                        </button>
                        {p.custom && (
                          <button
                            type="button"
                            onClick={() => player.deletePreset(p.id)}
                            className="pr-1.5 opacity-70 hover:text-red-300"
                          >
                            <X className="h-2.5 w-2.5" />
                          </button>
                        )}
                      </span>
                    );
                  })}
                  {!savingPreset ? (
                    <button
                      type="button"
                      onClick={() => setSavingPreset(true)}
                      className="inline-flex items-center gap-1 rounded-full border border-sky-500/35 bg-sky-500/10 px-2 py-0.5 text-[10px] text-sky-300"
                    >
                      <Plus className="h-2.5 w-2.5" /> Salvar
                    </button>
                  ) : (
                    <form onSubmit={handleSavePreset} className="inline-flex items-center gap-1">
                      <input
                        autoFocus
                        maxLength={28}
                        value={newPresetName}
                        onChange={(e) => setNewPresetName(e.target.value)}
                        placeholder="Nome..."
                        className="input-dark py-0.5 px-2 text-[10.5px] w-28"
                      />
                      <button
                        type="submit"
                        className="rounded-full bg-emerald-500/25 border border-emerald-500/45 px-2 py-0.5 text-[10px] text-emerald-200"
                      >
                        OK
                      </button>
                    </form>
                  )}
                </div>

                {/* Mobile: horizontal touch-friendly EQ sliders */}
                <div className="sm:hidden space-y-1.5 pt-1">
                  {EQ_FREQS.map((freq, idx) => {
                    const g = player.eqState.gains[idx];
                    return (
                      <label key={freq} className="flex items-center gap-2.5 font-mono text-[11px]">
                        <span className="w-8 shrink-0 text-zinc-400">{EQ_LABELS[idx]}</span>
                        <input
                          type="range"
                          min={-12}
                          max={12}
                          step={0.5}
                          value={g}
                          onChange={(e) => {
                            const val = Number(e.target.value);
                            player.setEqState((prev) => {
                              const gains = [...prev.gains];
                              gains[idx] = val;
                              return { ...prev, enabled: true, preset: 'custom', gains };
                            });
                          }}
                          className="flex-1 accent-emerald-500"
                          style={{ touchAction: 'pan-y' }}
                        />
                        <span
                          className={`w-11 shrink-0 text-right tabular-nums ${
                            g > 0 ? 'text-emerald-400 font-semibold' : g < 0 ? 'text-sky-400 font-semibold' : 'text-zinc-500'
                          }`}
                        >
                          {g > 0 ? `+${g.toFixed(1)}` : g.toFixed(1)}
                        </span>
                      </label>
                    );
                  })}
                </div>

                {/* Desktop: classic vertical mixer faders */}
                <div className="hidden sm:grid sm:grid-cols-10 gap-2 pt-1">
                  {EQ_FREQS.map((freq, idx) => {
                    const g = player.eqState.gains[idx];
                    return (
                      <label key={freq} className="flex flex-col items-center gap-1 font-mono text-[9.5px]">
                        <span className={g > 0 ? 'text-emerald-300' : g < 0 ? 'text-sky-300' : 'text-zinc-500'}>
                          {g > 0 ? `+${g.toFixed(0)}` : g.toFixed(0)}
                        </span>
                        <input
                          type="range"
                          min={-12}
                          max={12}
                          step={0.5}
                          value={g}
                          onChange={(e) => {
                            const val = Number(e.target.value);
                            player.setEqState((prev) => {
                              const gains = [...prev.gains];
                              gains[idx] = val;
                              return { ...prev, enabled: true, preset: 'custom', gains };
                            });
                          }}
                          className="w-20 accent-emerald-500"
                          style={{
                            transform: 'rotate(-90deg)',
                            margin: '26px -22px',
                            touchAction: 'none',
                          }}
                        />
                        <span className="text-zinc-400">{EQ_LABELS[idx]}</span>
                      </label>
                    );
                  })}
                </div>
              </div>
            )}

            {panelTab === 'dsp' && (
              <DspProcessorPanel
                engine={player.engine}
                eqState={player.eqState}
                dspState={player.dspState}
                volume={player.muted ? 0 : player.volume}
                playing={player.playing}
                isLight={themeColors.isLight}
                onChange={player.setDspState}
              />
            )}

            {panelTab === 'suamusica' && (
              player.currentTrack?.filePath ? (
                <SuaMusicaPanel
                  key={player.currentTrack.filePath}
                  filePath={player.currentTrack.filePath}
                  isLight={themeColors.isLight}
                  initialQuery={
                    [player.meta?.artist, player.meta?.album || player.currentTrack.subtitle]
                      .filter(Boolean)
                      .join(' ') || player.currentTrack.title
                  }
                  onApplied={() => {
                    player.refreshCurrentMeta();
                    loadLibrary(rootPath);
                  }}
                  onNotify={onNotify}
                />
              ) : (
                <div className="py-10 text-center text-xs text-zinc-500">
                  Selecione e toque uma faixa da biblioteca para buscar capa e tags no Sua Música.
                </div>
              )
            )}
          </div>
        </div>
      </section>

      {/* Library Section */}
      <section className="glass-card p-4 space-y-3.5">
        <div className="flex flex-wrap items-center justify-between gap-2.5">
          <div className="flex flex-wrap items-center gap-2 min-w-0">
            <h3 className="text-sm font-semibold text-zinc-100">Biblioteca</h3>
            <span className="rounded-full border border-white/[0.08] bg-white/[0.04] px-2 py-0.5 font-mono text-[10px] text-zinc-400">
              {tracks.length} faixas · {albums.length} pastas
            </span>
            {selectedAlbum && (
              <button
                type="button"
                onClick={() => {
                  setSelectedAlbum(null);
                  setLibTab('albums');
                }}
                className="rounded-full border border-sky-500/35 bg-sky-500/15 px-2.5 py-0.5 text-[10.5px] text-sky-200 hover:bg-sky-500/25"
              >
                ← Todos os álbuns
              </button>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={filteredTracks.length === 0}
              onClick={() => handlePlayTracks(filteredTracks, 0)}
              className="btn-primary py-1.5 px-3 text-xs"
            >
              <Play className="h-3.5 w-3.5 fill-current" /> Tocar tudo
            </button>
            <button
              type="button"
              disabled={filteredTracks.length === 0}
              onClick={() => handlePlayShuffle(filteredTracks)}
              className="btn-secondary py-1.5 px-3 text-xs"
            >
              <Shuffle className="h-3.5 w-3.5" /> Aleatório
            </button>
            <button
              type="button"
              onClick={() => loadLibrary(rootPath)}
              className="btn-secondary py-1.5 px-2.5 text-xs"
              title="Atualizar biblioteca"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            </button>
          </div>
        </div>

        {/* Folder picker + autocomplete + quick pills */}
        <div className="space-y-2">
          <div className="flex flex-wrap items-center gap-2">
            <form
              onSubmit={(e) => {
                e.preventDefault();
                setShowDirSuggest(false);
                loadLibrary(customPath);
              }}
              className="relative flex flex-1 min-w-[210px] items-center gap-1.5"
            >
              <div className="relative flex-1 min-w-0">
                <FolderOpen className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-amber-400" />
                <input
                  type="text"
                  value={customPath}
                  onFocus={() => setShowDirSuggest(true)}
                  onBlur={() => window.setTimeout(() => setShowDirSuggest(false), 180)}
                  onChange={(e) => {
                    setCustomPath(e.target.value);
                    setShowDirSuggest(true);
                  }}
                  placeholder="Pasta de músicas (ex.: ~/Downloads)..."
                  className="input-dark pl-8 py-1.5 text-xs font-mono"
                />
                {showDirSuggest && dirSuggestions.length > 0 && (
                  <div
                    className={`absolute left-0 right-0 top-full z-30 mt-1 max-h-52 overflow-y-auto rounded-xl border shadow-xl ${
                      themeColors.isLight
                        ? 'border-slate-300 bg-white text-slate-800'
                        : 'border-white/[0.12] bg-[#0D1119] text-zinc-200'
                    }`}
                  >
                    {dirSuggestions.map((d) => (
                      <button
                        key={d}
                        type="button"
                        onMouseDown={(ev) => {
                          ev.preventDefault();
                          setCustomPath(d);
                          setShowDirSuggest(false);
                          loadLibrary(d);
                        }}
                        className={`flex w-full items-center gap-2 px-3 py-1.5 text-left font-mono text-[11px] transition ${
                          themeColors.isLight ? 'hover:bg-slate-100' : 'hover:bg-white/[0.08]'
                        }`}
                      >
                        <FolderOpen className="h-3.5 w-3.5 shrink-0 text-amber-400" />
                        <span className="truncate">{d}</span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
              <button type="submit" className="btn-secondary py-1.5 px-2.5 text-xs shrink-0">
                Abrir
              </button>
            </form>

            <div className="relative flex-1 min-w-[160px]">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-zinc-500" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Filtrar álbuns ou faixas..."
                className="input-dark pl-8 py-1.5 text-xs"
              />
            </div>

            <div
              className={`inline-flex rounded-xl border p-0.5 text-xs ${
                themeColors.isLight
                  ? 'border-slate-900/10 bg-slate-900/[0.04]'
                  : 'border-white/[0.08] bg-white/[0.03]'
              }`}
            >
              <button
                type="button"
                onClick={() => {
                  setSelectedAlbum(null);
                  setLibTab('albums');
                }}
                className={`rounded-lg px-2.5 py-1 transition ${
                  libTab === 'albums'
                    ? themeColors.isLight
                      ? 'bg-white text-emerald-700 font-semibold shadow-sm'
                      : 'bg-emerald-500/20 text-emerald-300 font-medium'
                    : 'text-zinc-500 hover:text-zinc-200'
                }`}
              >
                Álbuns
              </button>
              <button
                type="button"
                onClick={() => setLibTab('tracks')}
                className={`rounded-lg px-2.5 py-1 transition ${
                  libTab === 'tracks'
                    ? themeColors.isLight
                      ? 'bg-white text-emerald-700 font-semibold shadow-sm'
                      : 'bg-emerald-500/20 text-emerald-300 font-medium'
                    : 'text-zinc-500 hover:text-zinc-200'
                }`}
              >
                Faixas
              </button>
            </div>
          </div>

          {/* Quick folder shortcuts (1-row horizontal scroll on mobile) */}
          <div className="flex flex-nowrap overflow-x-auto no-scrollbar sm:flex-wrap items-center gap-1.5 text-[10.5px] pb-0.5">
            <span className="shrink-0 text-zinc-400 mr-0.5">Atalhos:</span>
            {[
              { label: 'Downloads', path: '~/Downloads' },
              { label: 'Mídia', path: '~/Downloads/media' },
              { label: 'Músicas', path: '~/Downloads/media/musicas' },
              { label: 'Home', path: '~' },
            ].map((sc) => (
              <button
                key={sc.path}
                type="button"
                onClick={() => {
                  setCustomPath(sc.path);
                  loadLibrary(sc.path);
                }}
                className="shrink-0 inline-flex items-center gap-1 rounded-full border border-white/[0.08] bg-white/[0.04] px-2.5 py-1 sm:py-0.5 font-medium text-zinc-300 hover:border-emerald-500/40 hover:text-emerald-300 transition select-none active:scale-95"
              >
                <FolderOpen className="h-3 w-3 text-amber-400" />
                {sc.label}
              </button>
            ))}
          </div>
        </div>

        {errMsg && (
          <div className="rounded-xl border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-300">
            {errMsg}
          </div>
        )}

        {loading ? (
          <div className="flex items-center justify-center py-12 text-xs text-zinc-400 gap-2">
            <Loader2 className="h-4 w-4 animate-spin text-emerald-400" />
            Escaneando músicas...
          </div>
        ) : libTab === 'albums' && !selectedAlbum ? (
          filteredAlbums.length === 0 ? (
            <div className="py-12 text-center text-xs text-zinc-500">
              Nenhuma música encontrada em <code className="font-mono">{rootPath}</code>.
            </div>
          ) : (
            <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-3">
              {filteredAlbums.map((alb) => {
                const failed = albumCoverFailed[alb.path];
                return (
                  <button
                    key={alb.path}
                    type="button"
                    onClick={() => {
                      setSelectedAlbum(alb.path);
                      setLibTab('tracks');
                    }}
                    className={`group rounded-2xl border p-2.5 text-left transition ${
                      themeColors.isLight
                        ? 'border-slate-900/10 bg-white/85 hover:bg-white hover:border-emerald-600/35 hover:shadow-md'
                        : 'border-white/[0.08] bg-white/[0.03] hover:border-white/[0.18] hover:bg-white/[0.06]'
                    }`}
                  >
                    <div
                      className={`relative aspect-square w-full overflow-hidden rounded-xl border mb-2 ${
                        themeColors.isLight
                          ? 'bg-slate-100 border-slate-900/10'
                          : 'bg-[#0A0C12] border-white/[0.06]'
                      }`}
                    >
                      {!failed ? (
                        <img
                          src={alb.cover_url}
                          alt={alb.name}
                          loading="lazy"
                          onError={() =>
                            setAlbumCoverFailed((prev) => ({ ...prev, [alb.path]: true }))
                          }
                          className="h-full w-full object-cover transition duration-300 group-hover:scale-105"
                        />
                      ) : (
                        <div
                          className={`flex h-full w-full items-center justify-center ${
                            themeColors.isLight
                              ? 'bg-gradient-to-br from-emerald-500/12 via-slate-50 to-slate-200/90 text-emerald-600/80'
                              : 'bg-gradient-to-br from-emerald-500/15 via-[#101623] to-[#090C13] text-emerald-300/70'
                          }`}
                        >
                          <Disc3 className="h-10 w-10" />
                        </div>
                      )}
                    </div>
                    <div className="truncate text-xs font-semibold text-zinc-100 group-hover:text-emerald-300">
                      {alb.name}
                    </div>
                    <div className="text-[10.5px] font-mono text-zinc-400">
                      {alb.track_count} faixa(s)
                    </div>
                  </button>
                );
              })}
            </div>
          )
        ) : filteredTracks.length === 0 ? (
          <div className="py-12 text-center text-xs text-zinc-500">
            Nenhuma faixa encontrada neste filtro.
          </div>
        ) : (
          <div className="divide-y divide-white/[0.05] max-h-[420px] overflow-y-auto">
            {filteredTracks.map((t, idx) => {
              const isAct = player.currentTrack?.key === t.path;
              return (
                <button
                  key={t.path}
                  type="button"
                  onClick={() => handlePlayTracks(filteredTracks, idx)}
                  className={`flex w-full items-center gap-3 px-2.5 py-2.5 text-left rounded-lg transition ${
                    isAct
                      ? 'bg-emerald-500/15 text-emerald-300'
                      : 'text-zinc-200 hover:bg-white/[0.05]'
                  }`}
                >
                  <span className="w-6 shrink-0 font-mono text-[10.5px] text-zinc-500 text-right tabular-nums">
                    {isAct && player.playing ? '▶' : idx + 1}
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-xs sm:text-[13px] font-medium">
                      {t.name.replace(/\.[^.]+$/, '')}
                    </div>
                    <div className="truncate text-[10.5px] text-zinc-400">
                      {t.album_folder}
                    </div>
                  </div>
                  <span className="shrink-0 font-mono text-[10.5px] text-zinc-500">
                    {formatBytes(t.size)}
                  </span>
                </button>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
