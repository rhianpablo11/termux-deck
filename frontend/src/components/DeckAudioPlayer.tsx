import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import {
  Activity,
  ChevronLeft,
  ChevronRight,
  Disc3,
  Download,
  ListMusic,
  Minimize2,
  Music,
  Pause,
  Play,
  Plus,
  Repeat,
  Repeat1,
  RotateCcw,
  RotateCw,
  Shuffle,
  Sliders,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import {
  AudioEngineGraph,
  DSP_STORAGE_KEY,
  EQ_STORAGE_KEY,
  loadDspState,
  loadEqState,
  type DspState,
  type EqState,
} from '../lib/audioDsp';
import {
  BUILTIN_EQ_PRESETS,
  computeDynamicLoudness,
  deleteCustomPreset,
  EQ_FREQS,
  EQ_LABELS,
  loadCustomPresets,
  LOUDNESS_LABELS,
  LOUDNESS_ORDER,
  saveCustomPreset,
  VISUALIZER_MODES,
  type EqPreset,
  type VisualizerMode,
} from '../lib/audioPresets';
import type { AudioMetadata, AudioQueueItem } from '../lib/types';
import { AudioVisualizer, type VizThemeColors } from './AudioVisualizer';
import { DspProcessorPanel } from './DspProcessorPanel';
import { SuaMusicaPanel } from './SuaMusicaPanel';

const VIZ_STORAGE_KEY = 'termux-deck-audio-viz-v1';
const SPEEDS = [0.75, 1, 1.25, 1.5, 2] as const;

type RepeatMode = 'off' | 'all' | 'one';
type ActivePanel = null | 'queue' | 'eq' | 'dsp' | 'suamusica';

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

function loadVizMode(): VisualizerMode {
  try {
    const v = localStorage.getItem(VIZ_STORAGE_KEY);
    if (v === 'wave') return 'smaart';
    if (v === 'smaart' || v === 'bars' || v === 'peaks' || v === 'radial' || v === 'off') {
      return v;
    }
  } catch {
    // ignore
  }
  return 'smaart';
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

function clampSnapDb(val: number): number {
  const clamped = Math.max(-12, Math.min(12, val));
  return Math.round(clamped * 2) / 2;
}

function VerticalEqFader({
  freqLabel,
  gain,
  enabled,
  onChange,
}: {
  freqLabel: string;
  gain: number;
  enabled: boolean;
  onChange: (val: number) => void;
}) {
  const trackRef = useRef<HTMLDivElement | null>(null);
  const draggingRef = useRef(false);

  const updateFromClientY = (clientY: number) => {
    const el = trackRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    if (rect.height <= 0) return;
    onChange(clampSnapDb(12 - ((clientY - rect.top) / rect.height) * 24));
  };

  const handlePointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    e.stopPropagation();
    draggingRef.current = true;
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // ignore
    }
    updateFromClientY(e.clientY);
  };

  const handlePointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!draggingRef.current) return;
    e.stopPropagation();
    updateFromClientY(e.clientY);
  };

  const handlePointerUp = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!draggingRef.current) return;
    e.stopPropagation();
    draggingRef.current = false;
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      // ignore
    }
  };

  const handleKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'ArrowUp' || e.key === 'ArrowRight') {
      e.preventDefault();
      e.stopPropagation();
      onChange(clampSnapDb(gain + 1));
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowLeft') {
      e.preventDefault();
      e.stopPropagation();
      onChange(clampSnapDb(gain - 1));
    } else if (e.key === 'Home') {
      e.preventDefault();
      e.stopPropagation();
      onChange(0);
    }
  };

  const thumbPct = ((12 - gain) / 24) * 100;
  const fillTopPct = gain >= 0 ? thumbPct : 50;
  const fillHeightPct = Math.abs(gain / 24) * 100;

  return (
    <div className="flex flex-col items-center gap-1.5 select-none">
      <span
        className={`font-mono text-[9px] tabular-nums leading-none ${
          !enabled
            ? 'text-zinc-500'
            : gain > 0
            ? 'text-emerald-300 font-semibold'
            : gain < 0
            ? 'text-sky-300 font-semibold'
            : 'text-zinc-400'
        }`}
      >
        {gain > 0
          ? `+${gain % 1 === 0 ? gain.toFixed(0) : gain.toFixed(1)}`
          : gain % 1 === 0
          ? gain.toFixed(0)
          : gain.toFixed(1)}
      </span>

      <div
        ref={trackRef}
        role="slider"
        tabIndex={0}
        aria-valuemin={-12}
        aria-valuemax={12}
        aria-valuenow={gain}
        aria-label={`Equalizador ${freqLabel} Hz`}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
        onDoubleClick={(e) => {
          e.stopPropagation();
          onChange(0);
        }}
        onKeyDown={handleKeyDown}
        className="relative flex h-24 w-full max-w-[30px] items-center justify-center cursor-ns-resize outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/50 rounded-md"
        style={{ touchAction: 'none' }}
      >
        <div className="relative h-full w-1.5 rounded-full bg-white/[0.12] border border-white/[0.06] overflow-hidden">
          <div
            className={`absolute left-0 right-0 rounded-full transition-colors ${
              !enabled ? 'bg-zinc-500/40' : gain >= 0 ? 'bg-emerald-500' : 'bg-sky-400'
            }`}
            style={{ top: `${fillTopPct}%`, height: `${fillHeightPct}%` }}
          />
        </div>
        <div className="pointer-events-none absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 h-[1.5px] w-3.5 bg-white/30" />
        <div
          className={`pointer-events-none absolute left-1/2 -translate-x-1/2 -translate-y-1/2 h-3.5 w-3.5 rounded-full border border-white/60 shadow-md ${
            !enabled ? 'bg-zinc-400' : gain < 0 ? 'bg-sky-400' : 'bg-emerald-500'
          }`}
          style={{ top: `${thumbPct}%` }}
        />
      </div>

      <span className="font-mono text-[9px] text-zinc-400 leading-none">{freqLabel}</span>
    </div>
  );
}

interface Props {
  src: string;
  title: string;
  subtitle?: string;
  downloadUrl?: string;
  coverUrl?: string | null;
  metaUrl?: string | null;
  filePath?: string | null;
  artist?: string;
  album?: string;
  queue?: AudioQueueItem[];
  activeIndex?: number;
  onSelectIndex?: (index: number) => void;
  onSendToMiniPlayer?: () => void;
  hasPrev?: boolean;
  hasNext?: boolean;
  onPrev?: () => void;
  onNext?: () => void;
  compact?: boolean;
}

export function DeckAudioPlayer({
  src,
  title,
  subtitle,
  downloadUrl,
  coverUrl,
  metaUrl,
  filePath,
  artist: propArtist,
  album: propAlbum,
  queue,
  activeIndex = -1,
  onSelectIndex,
  onSendToMiniPlayer,
  hasPrev = false,
  hasNext = false,
  onPrev,
  onNext,
  compact = false,
}: Props) {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const engineRef = useRef<AudioEngineGraph | null>(null);
  const prevSrcRef = useRef<string | null>(null);
  const initFailedRef = useRef(false);
  const posStateAtRef = useRef(0);

  const [playing, setPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [volume, setVolume] = useState(1);
  const [muted, setMuted] = useState(false);
  const [repeatMode, setRepeatMode] = useState<RepeatMode>('off');
  const [shuffle, setShuffle] = useState(false);
  const [speedIdx, setSpeedIdx] = useState(1);
  const [panel, setPanel] = useState<ActivePanel>(compact ? null : 'eq');
  const [vizMode, setVizMode] = useState<VisualizerMode>(() => loadVizMode());
  const [eqState, setEqState] = useState<EqState>(() => loadEqState());
  const [dspState, setDspState] = useState<DspState>(() => loadDspState());
  const [customPresets, setCustomPresets] = useState<EqPreset[]>(() => loadCustomPresets());
  const [savingPreset, setSavingPreset] = useState(false);
  const [newPresetName, setNewPresetName] = useState('');
  const [audioErr, setAudioErr] = useState('');
  const [meta, setMeta] = useState<AudioMetadata | null>(null);
  const [coverFailed, setCoverFailed] = useState(false);
  const [coverNonce, setCoverNonce] = useState(0);
  const [engineTick, setEngineTick] = useState(0);
  const [themeColors, setThemeColors] = useState<VizThemeColors>(() => readThemeColors());

  const eqRef = useRef(eqState);
  eqRef.current = eqState;
  const dspRef = useRef(dspState);
  dspRef.current = dspState;
  const volRef = useRef(volume);
  volRef.current = volume;
  const mutedRef = useRef(muted);
  mutedRef.current = muted;

  const hasQueue = Boolean(queue && queue.length > 1 && onSelectIndex);
  const displayTitle = meta?.title?.trim() || title;
  const displayArtist = meta?.artist?.trim() || propArtist || '';
  const displayAlbum = meta?.album?.trim() || propAlbum || '';
  const displaySub =
    displayArtist && displayAlbum
      ? `${displayArtist} · ${displayAlbum}`
      : displayArtist || displayAlbum || subtitle || '';
  const bustedCover = coverUrl
    ? `${coverUrl}${coverNonce > 0 ? `${coverUrl.includes('?') ? '&' : '?'}cn=${coverNonce}` : ''}`
    : null;
  const effectiveCover = !coverFailed && bustedCover ? bustedCover : null;
  const loudBoost = computeDynamicLoudness(eqState.loudness, muted ? 0 : volume);

  useEffect(() => {
    setCoverFailed(false);
  }, [coverUrl, src, coverNonce]);

  const fetchMeta = useCallback(() => {
    if (!metaUrl) {
      setMeta(null);
      return;
    }
    let alive = true;
    fetch(metaUrl, { credentials: 'same-origin' })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (alive && d && typeof d === 'object') setMeta(d as AudioMetadata);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [metaUrl]);

  useEffect(() => {
    setMeta(null);
    return fetchMeta();
  }, [fetchMeta]);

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

  const ensureEngine = useCallback(() => {
    if (initFailedRef.current) return null;
    const el = audioRef.current;
    if (!el) return null;
    if (!engineRef.current) {
      try {
        const eng = new AudioEngineGraph(el);
        eng.apply(eqRef.current, dspRef.current, volRef.current, mutedRef.current);
        engineRef.current = eng;
        setEngineTick((t) => t + 1);
      } catch {
        initFailedRef.current = true;
        return null;
      }
    }
    engineRef.current.resume();
    return engineRef.current;
  }, []);

  useEffect(() => {
    try {
      localStorage.setItem(EQ_STORAGE_KEY, JSON.stringify(eqState));
    } catch {
      // ignore
    }
    if (engineRef.current) {
      engineRef.current.apply(eqState, dspState, volume, muted);
    } else if (audioRef.current) {
      audioRef.current.volume = muted ? 0 : volume;
    }
  }, [eqState, dspState, volume, muted]);

  useEffect(() => {
    try {
      localStorage.setItem(DSP_STORAGE_KEY, JSON.stringify(dspState));
    } catch {
      // ignore
    }
  }, [dspState]);

  useEffect(() => {
    try {
      localStorage.setItem(VIZ_STORAGE_KEY, vizMode);
    } catch {
      // ignore
    }
  }, [vizMode]);

  useEffect(() => {
    const el = audioRef.current;
    if (!el) return;
    if (prevSrcRef.current === null) {
      prevSrcRef.current = src;
      el.playbackRate = SPEEDS[speedIdx];
      const p = el.play();
      if (p && typeof p.catch === 'function') p.catch(() => {});
      return;
    }
    if (prevSrcRef.current === src) return;
    prevSrcRef.current = src;
    setAudioErr('');
    setCurrentTime(0);
    setDuration(0);
    el.playbackRate = SPEEDS[speedIdx];
    el.load();
    const p = el.play();
    if (p && typeof p.catch === 'function') p.catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [src]);

  useEffect(() => {
    if (audioRef.current) audioRef.current.playbackRate = SPEEDS[speedIdx];
  }, [speedIdx]);

  useEffect(() => {
    if (audioRef.current) audioRef.current.loop = repeatMode === 'one';
  }, [repeatMode]);

  const goToNext = useCallback(() => {
    if (hasQueue && queue && onSelectIndex) {
      if (shuffle && queue.length > 1) {
        let next = activeIndex;
        for (let i = 0; i < 6 && next === activeIndex; i++) {
          next = Math.floor(Math.random() * queue.length);
        }
        onSelectIndex(next);
        return;
      }
      if (activeIndex >= 0 && activeIndex < queue.length - 1) {
        onSelectIndex(activeIndex + 1);
        return;
      }
      if (repeatMode === 'all') {
        onSelectIndex(0);
        return;
      }
    }
    onNext?.();
  }, [hasQueue, queue, onSelectIndex, shuffle, activeIndex, repeatMode, onNext]);

  const goToPrev = useCallback(() => {
    const el = audioRef.current;
    if (el && el.currentTime > 3) {
      el.currentTime = 0;
      setCurrentTime(0);
      return;
    }
    if (hasQueue && queue && onSelectIndex) {
      if (activeIndex > 0) {
        onSelectIndex(activeIndex - 1);
        return;
      }
      if (repeatMode === 'all') {
        onSelectIndex(queue.length - 1);
        return;
      }
    }
    onPrev?.();
  }, [hasQueue, queue, onSelectIndex, activeIndex, repeatMode, onPrev]);

  const togglePlay = useCallback(() => {
    const el = audioRef.current;
    if (!el) return;
    ensureEngine();
    if (el.paused) {
      el.play().catch((e) => setAudioErr(e?.message || 'Não foi possível reproduzir este áudio.'));
    } else {
      el.pause();
    }
  }, [ensureEngine]);

  const seekBy = useCallback((delta: number) => {
    const el = audioRef.current;
    if (!el) return;
    el.currentTime = Math.max(0, Math.min(el.duration || Infinity, el.currentTime + delta));
  }, []);

  // Media Session API
  useEffect(() => {
    if (typeof navigator === 'undefined' || !('mediaSession' in navigator)) return;
    const ms = navigator.mediaSession;
    try {
      const absArt =
        effectiveCover && typeof window !== 'undefined'
          ? new URL(effectiveCover, window.location.origin).href
          : '';
      ms.metadata = new MediaMetadata({
        title: displayTitle,
        artist: displayArtist || 'Termux Deck',
        album: displayAlbum || '',
        artwork: absArt ? [{ src: absArt, sizes: '500x500', type: 'image/jpeg' }] : [],
      });
    } catch {
      // ignore
    }
  }, [displayTitle, displayArtist, displayAlbum, effectiveCover]);

  useEffect(() => {
    if (typeof navigator === 'undefined' || !('mediaSession' in navigator)) return;
    navigator.mediaSession.playbackState = playing ? 'playing' : 'paused';
  }, [playing]);

  useEffect(() => {
    if (typeof navigator === 'undefined' || !('mediaSession' in navigator)) return;
    const ms = navigator.mediaSession;
    const safe = (a: MediaSessionAction, h: MediaSessionActionHandler | null) => {
      try {
        ms.setActionHandler(a, h);
      } catch {
        // ignore
      }
    };
    safe('play', () => {
      ensureEngine();
      audioRef.current?.play().catch(() => {});
    });
    safe('pause', () => audioRef.current?.pause());
    safe('previoustrack', hasQueue || hasPrev ? goToPrev : null);
    safe('nexttrack', hasQueue || hasNext ? goToNext : null);
    safe('seekbackward', () => seekBy(-10));
    safe('seekforward', () => seekBy(10));
    safe('seekto', (d) => {
      const el = audioRef.current;
      if (!el || typeof d.seekTime !== 'number') return;
      el.currentTime = Math.max(0, Math.min(el.duration || Infinity, d.seekTime));
      setCurrentTime(el.currentTime);
    });
    return () => {
      safe('play', null);
      safe('pause', null);
      safe('previoustrack', null);
      safe('nexttrack', null);
      safe('seekbackward', null);
      safe('seekforward', null);
      safe('seekto', null);
    };
  }, [ensureEngine, hasQueue, hasPrev, hasNext, goToPrev, goToNext, seekBy]);

  useEffect(() => {
    const el = audioRef.current;
    return () => {
      if (el) el.pause();
      if (engineRef.current) {
        engineRef.current.dispose();
        engineRef.current = null;
      }
    };
  }, []);

  const handleBandChange = useCallback(
    (idx: number, val: number) => {
      ensureEngine();
      setEqState((prev) => {
        if (prev.gains[idx] === val && prev.enabled && prev.preset === 'custom') return prev;
        const gains = [...prev.gains];
        gains[idx] = val;
        return { ...prev, enabled: true, preset: 'custom', gains };
      });
    },
    [ensureEngine]
  );

  const applyPreset = (p: EqPreset) => {
    ensureEngine();
    setEqState((prev) => ({
      ...prev,
      enabled: true,
      preset: p.id,
      preamp: p.preamp,
      gains: [...p.gains],
    }));
  };

  const handleSaveCustomPreset = (e: FormEvent) => {
    e.preventDefault();
    if (!newPresetName.trim()) return;
    const next = saveCustomPreset(newPresetName.trim(), eqState.preamp, eqState.gains);
    setCustomPresets(next);
    const created = next[next.length - 1];
    if (created) setEqState((prev) => ({ ...prev, preset: created.id, enabled: true }));
    setNewPresetName('');
    setSavingPreset(false);
  };

  const handleDeleteCustomPreset = (id: string) => {
    setCustomPresets(deleteCustomPreset(id));
    setEqState((prev) => (prev.preset === id ? { ...prev, preset: 'custom' } : prev));
  };

  const togglePanel = (target: Exclude<ActivePanel, null>) => {
    setPanel((cur) => (cur === target ? null : target));
  };

  const allPresets = [...BUILTIN_EQ_PRESETS, ...customPresets];
  const stopTouch = (e: React.TouchEvent<HTMLDivElement>) => e.stopPropagation();
  void engineTick;

  return (
    <div
      data-deck-player="audio"
      className={`glass-card relative overflow-hidden w-full ${
        compact ? 'max-w-lg p-4' : 'max-w-2xl p-4 sm:p-6'
      } rounded-3xl border border-white/[0.12] shadow-2xl text-zinc-100`}
      onClick={(e) => e.stopPropagation()}
      onTouchStart={stopTouch}
      onTouchMove={stopTouch}
      onTouchEnd={stopTouch}
    >
      {/* Ambient blurred artwork glow */}
      {effectiveCover && (
        <img
          src={effectiveCover}
          alt=""
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 h-full w-full scale-125 object-cover opacity-[0.16] blur-3xl saturate-150"
        />
      )}

      <div className="relative z-10 space-y-4">
        <audio
          ref={audioRef}
          src={src}
          crossOrigin="anonymous"
          playsInline
          preload="auto"
          onPlay={() => {
            ensureEngine();
            setPlaying(true);
          }}
          onPause={() => setPlaying(false)}
          onEnded={() => {
            setPlaying(false);
            if (repeatMode === 'one') return;
            if (hasQueue || hasNext) goToNext();
          }}
          onTimeUpdate={(e) => {
            const el = e.currentTarget;
            setCurrentTime(el.currentTime);
            const now = Date.now();
            if (
              now - posStateAtRef.current >= 1000 &&
              typeof navigator !== 'undefined' &&
              'mediaSession' in navigator &&
              typeof navigator.mediaSession.setPositionState === 'function' &&
              Number.isFinite(el.duration) &&
              el.duration > 0
            ) {
              posStateAtRef.current = now;
              try {
                navigator.mediaSession.setPositionState({
                  duration: el.duration,
                  playbackRate: el.playbackRate,
                  position: Math.min(el.currentTime, el.duration),
                });
              } catch {
                // ignore
              }
            }
          }}
          onLoadedMetadata={(e) => {
            const el = e.currentTarget;
            setDuration(el.duration || 0);
            el.volume = engineRef.current && !initFailedRef.current ? 1 : muted ? 0 : volume;
          }}
          onError={() =>
            setAudioErr('Erro ao carregar áudio. Formato pode não ser suportado pelo navegador.')
          }
        />

        {/* Flagship header with square artwork */}
        <div className="flex items-center gap-3.5 min-w-0">
          {effectiveCover ? (
            <img
              src={effectiveCover}
              alt={displayTitle}
              onError={() => setCoverFailed(true)}
              className={`h-16 w-16 sm:h-[72px] sm:w-[72px] shrink-0 rounded-2xl object-cover border border-white/15 bg-[#0A0C12] shadow-xl transition-transform duration-300 ${
                playing ? 'scale-100' : 'scale-[0.95]'
              }`}
            />
          ) : (
            <div
              className={`flex h-16 w-16 sm:h-[72px] sm:w-[72px] shrink-0 items-center justify-center rounded-2xl border border-emerald-500/35 bg-gradient-to-br from-emerald-500/20 to-black/50 ${
                playing ? 'scale-100' : 'scale-[0.95]'
              } transition-transform duration-300`}
            >
              <Music className={`h-7 w-7 text-emerald-300 ${playing ? 'animate-pulse' : ''}`} />
            </div>
          )}

          <div className="min-w-0 flex-1 space-y-0.5">
            <div className="truncate text-sm sm:text-base font-bold tracking-tight text-zinc-50">
              {displayTitle}
            </div>
            {displaySub && <div className="truncate text-xs text-zinc-300">{displaySub}</div>}
            <div className="flex flex-wrap items-center gap-1 pt-0.5">
              {meta?.genre && (
                <span className="rounded-full border border-white/10 bg-white/[0.06] px-2 py-0.5 text-[9.5px] font-mono text-zinc-300">
                  {meta.genre}
                </span>
              )}
              {eqState.loudness !== 'off' && (
                <span className="rounded-full border border-amber-500/35 bg-amber-500/15 px-2 py-0.5 text-[9.5px] font-mono text-amber-200 tabular-nums">
                  Loud +{loudBoost.lowDb.toFixed(1)}dB
                </span>
              )}
              {dspState.enabled && (
                <span className="rounded-full border border-emerald-500/35 bg-emerald-500/15 px-2 py-0.5 text-[9.5px] font-mono text-emerald-200">
                  DSP ON
                </span>
              )}
            </div>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            {onSendToMiniPlayer && (
              <button
                type="button"
                onClick={onSendToMiniPlayer}
                className="btn-secondary py-1.5 px-2.5 text-xs"
                title="Continuar tocando no Mini-Player"
              >
                <Minimize2 className="h-3.5 w-3.5" />
              </button>
            )}
            {downloadUrl && (
              <a
                href={downloadUrl}
                className="btn-secondary py-1.5 px-2.5 text-xs"
                title="Baixar áudio"
              >
                <Download className="h-3.5 w-3.5" />
              </a>
            )}
          </div>
        </div>

        {/* Pro Multi-mode Visualizer */}
        <div
          className={`rounded-2xl border border-white/[0.08] px-3 pt-2 pb-1.5 overflow-hidden space-y-1.5 ${
            themeColors.isLight ? 'bg-white/[0.06]' : 'bg-black/40'
          }`}
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap gap-1">
              {VISUALIZER_MODES.map((m) => (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => setVizMode(m.id)}
                  className={`rounded-md px-1.5 py-0.5 text-[9.5px] font-medium transition ${
                    vizMode === m.id
                      ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40'
                      : 'text-zinc-500 hover:text-zinc-200 border border-transparent'
                  }`}
                >
                  {m.label}
                </button>
              ))}
            </div>
            <button
              type="button"
              onClick={() => setSpeedIdx((i) => (i + 1) % SPEEDS.length)}
              className="rounded-md border border-white/[0.08] bg-white/[0.04] px-2 py-0.5 font-mono text-[10px] text-zinc-300"
              title="Velocidade de reprodução"
            >
              {SPEEDS[speedIdx]}×
            </button>
          </div>
          <AudioVisualizer
            analyser={engineRef.current?.analyser ?? null}
            sampleRate={engineRef.current?.ctx.sampleRate ?? 48000}
            playing={playing}
            mode={vizMode}
            compact={compact}
            themeColors={themeColors}
            engine={engineRef.current}
            eqState={eqState}
            dspState={dspState}
            volume={muted ? 0 : volume}
          />
        </div>

        {audioErr && (
          <div className="rounded-xl border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-300">
            {audioErr}
          </div>
        )}

        {/* Seek bar */}
        <div className="space-y-1">
          <input
            type="range"
            min={0}
            max={duration || 1}
            step={0.1}
            value={Math.min(currentTime, duration || 1)}
            onChange={(e) => {
              const v = Number(e.target.value);
              if (audioRef.current) audioRef.current.currentTime = v;
              setCurrentTime(v);
            }}
            className="w-full accent-emerald-500 cursor-pointer h-1.5"
            style={{ touchAction: 'none' }}
            aria-label="Posição do áudio"
          />
          <div className="flex justify-between font-mono text-[11px] tabular-nums text-zinc-400">
            <span>{fmtTime(currentTime)}</span>
            <span>{fmtTime(duration)}</span>
          </div>
        </div>

        {/* Transport Controls + Volume */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1">
            {hasQueue && (
              <button
                type="button"
                onClick={() => setShuffle((v) => !v)}
                className={`rounded-lg border p-1.5 transition ${
                  shuffle
                    ? 'border-emerald-500/45 bg-emerald-500/20 text-emerald-300'
                    : 'border-white/[0.08] bg-white/[0.04] text-zinc-400 hover:text-zinc-100'
                }`}
                title="Ordem aleatória"
              >
                <Shuffle className="h-3.5 w-3.5" />
              </button>
            )}
            {(hasQueue || onPrev) && (
              <button
                type="button"
                disabled={!hasQueue && !hasPrev}
                onClick={goToPrev}
                className="rounded-xl p-1.5 text-zinc-300 hover:bg-white/[0.08] disabled:opacity-35"
                title="Anterior"
              >
                <ChevronLeft className="h-4 w-4" />
              </button>
            )}
            <button
              type="button"
              onClick={() => seekBy(-10)}
              className="rounded-xl p-1.5 text-zinc-300 hover:bg-white/[0.08]"
              title="Voltar 10s"
            >
              <RotateCcw className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={togglePlay}
              className="flex h-11 w-11 items-center justify-center rounded-full bg-emerald-500 shadow-lg hover:bg-emerald-400 active:scale-95 transition"
              style={{ color: 'rgb(var(--accent-on-primary))' }}
              title={playing ? 'Pausar' : 'Reproduzir'}
            >
              {playing ? <Pause className="h-5 w-5" /> : <Play className="h-5 w-5 ml-0.5" />}
            </button>
            <button
              type="button"
              onClick={() => seekBy(10)}
              className="rounded-xl p-1.5 text-zinc-300 hover:bg-white/[0.08]"
              title="Avançar 10s"
            >
              <RotateCw className="h-4 w-4" />
            </button>
            {(hasQueue || onNext) && (
              <button
                type="button"
                disabled={!hasQueue && !hasNext}
                onClick={goToNext}
                className="rounded-xl p-1.5 text-zinc-300 hover:bg-white/[0.08] disabled:opacity-35"
                title="Próxima"
              >
                <ChevronRight className="h-4 w-4" />
              </button>
            )}
            <button
              type="button"
              onClick={() => setRepeatMode((r) => (r === 'off' ? 'all' : r === 'all' ? 'one' : 'off'))}
              className={`rounded-lg border p-1.5 transition ${
                repeatMode !== 'off'
                  ? 'border-emerald-500/45 bg-emerald-500/20 text-emerald-300'
                  : 'border-white/[0.08] bg-white/[0.04] text-zinc-400 hover:text-zinc-100'
              }`}
              title="Alternar repetição"
            >
              {repeatMode === 'one' ? (
                <Repeat1 className="h-3.5 w-3.5" />
              ) : (
                <Repeat className="h-3.5 w-3.5" />
              )}
            </button>
          </div>

          <div className="flex items-center gap-1.5 rounded-xl border border-white/[0.08] bg-white/[0.04] px-2 py-1">
            <button
              type="button"
              onClick={() => setMuted((m) => !m)}
              className="text-zinc-300 hover:text-zinc-100"
            >
              {muted || volume === 0 ? (
                <VolumeX className="h-3.5 w-3.5 text-red-300" />
              ) : (
                <Volume2 className="h-3.5 w-3.5" />
              )}
            </button>
            <input
              type="range"
              min={0}
              max={1}
              step={0.02}
              value={muted ? 0 : volume}
              onChange={(e) => {
                ensureEngine();
                const v = Number(e.target.value);
                setVolume(v);
                setMuted(v === 0);
              }}
              className="w-16 accent-emerald-500 cursor-pointer"
              style={{ touchAction: 'none' }}
              aria-label="Volume"
            />
          </div>
        </div>

        {/* Loudness pills (Off / Auto / Fixo Suave / Fixo Forte) */}
        <div className="flex flex-wrap items-center justify-between gap-2 text-[10px]">
          <div className="flex flex-wrap items-center gap-1">
            <span className="text-zinc-400 font-medium mr-0.5">Loud:</span>
            {LOUDNESS_ORDER.map((lm) => (
              <button
                key={lm}
                type="button"
                onClick={() => {
                  ensureEngine();
                  setEqState((p) => ({ ...p, loudness: lm }));
                }}
                className={`rounded-full border px-2 py-0.5 font-medium transition ${
                  eqState.loudness === lm
                    ? 'border-amber-500/50 bg-amber-500/20 text-amber-200'
                    : 'border-white/[0.08] bg-white/[0.04] text-zinc-400 hover:text-zinc-200'
                }`}
              >
                {LOUDNESS_LABELS[lm]}
              </button>
            ))}
          </div>

          {/* Studio Panel Switcher */}
          <div className="flex flex-wrap items-center gap-1">
            {hasQueue && queue && (
              <button
                type="button"
                onClick={() => togglePanel('queue')}
                className={`inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-[10.5px] font-medium transition ${
                  panel === 'queue'
                    ? 'border-sky-500/45 bg-sky-500/20 text-sky-300'
                    : 'border-white/[0.08] bg-white/[0.04] text-zinc-300'
                }`}
              >
                <ListMusic className="h-3 w-3" /> Fila ({queue.length})
              </button>
            )}
            <button
              type="button"
              onClick={() => togglePanel('eq')}
              className={`inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-[10.5px] font-medium transition ${
                panel === 'eq'
                  ? 'border-emerald-500/45 bg-emerald-500/20 text-emerald-300'
                  : 'border-white/[0.08] bg-white/[0.04] text-zinc-300'
              }`}
            >
              <Sliders className="h-3 w-3" /> EQ
            </button>
            <button
              type="button"
              onClick={() => togglePanel('dsp')}
              className={`inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-[10.5px] font-medium transition ${
                panel === 'dsp'
                  ? 'border-emerald-500/45 bg-emerald-500/20 text-emerald-300'
                  : dspState.enabled
                  ? 'border-amber-500/35 bg-amber-500/10 text-amber-200'
                  : 'border-white/[0.08] bg-white/[0.04] text-zinc-300'
              }`}
            >
              <Activity className="h-3 w-3" /> DSP
            </button>
            {filePath && (
              <button
                type="button"
                onClick={() => togglePanel('suamusica')}
                className={`inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-[10.5px] font-medium transition ${
                  panel === 'suamusica'
                    ? 'border-sky-500/45 bg-sky-500/20 text-sky-300'
                    : 'border-white/[0.08] bg-white/[0.04] text-zinc-300'
                }`}
              >
                <Disc3 className="h-3 w-3" /> Capa
              </button>
            )}
          </div>
        </div>

        {/* Active studio panel */}
        {panel === 'queue' && hasQueue && queue && onSelectIndex && (
          <div className="rounded-xl border border-white/[0.08] bg-black/35 overflow-hidden">
            <div className="max-h-48 overflow-y-auto divide-y divide-white/[0.05]">
              {queue.map((item, idx) => {
                const isAct = idx === activeIndex;
                return (
                  <button
                    key={item.key}
                    type="button"
                    onClick={() => onSelectIndex(idx)}
                    className={`flex w-full items-center gap-2.5 px-3 py-2 text-left text-xs transition ${
                      isAct
                        ? 'bg-emerald-500/15 text-emerald-300 font-semibold'
                        : 'text-zinc-300 hover:bg-white/[0.05]'
                    }`}
                  >
                    <span className="w-5 shrink-0 font-mono text-[10px] text-zinc-500 text-right">
                      {isAct ? '▶' : idx + 1}
                    </span>
                    <span className="truncate flex-1">{item.title}</span>
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {panel === 'eq' && (
          <div className="rounded-xl border border-white/[0.08] bg-black/35 p-3 space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <div className="flex items-center gap-2">
                <span className="font-semibold text-zinc-200">EQ 10 Bandas</span>
                <button
                  type="button"
                  onClick={() => {
                    ensureEngine();
                    setEqState((p) => ({ ...p, enabled: !p.enabled }));
                  }}
                  className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold ${
                    eqState.enabled
                      ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300'
                      : 'border-white/[0.1] bg-white/[0.05] text-zinc-400'
                  }`}
                >
                  {eqState.enabled ? 'ATIVO' : 'BYPASS'}
                </button>
              </div>
              <div className="flex items-center gap-2 font-mono text-[10px] text-zinc-400">
                <span>Pré-amp</span>
                <input
                  type="range"
                  min={-12}
                  max={6}
                  step={0.5}
                  value={eqState.preamp}
                  onChange={(e) => {
                    ensureEngine();
                    setEqState((p) => ({ ...p, preamp: Number(e.target.value) }));
                  }}
                  className="w-16 accent-emerald-500"
                  style={{ touchAction: 'none' }}
                />
                <span className="w-10 text-right text-zinc-200">
                  {eqState.preamp > 0 ? `+${eqState.preamp}` : eqState.preamp}dB
                </span>
                <button
                  type="button"
                  onClick={() => applyPreset(BUILTIN_EQ_PRESETS[0])}
                  className="rounded-lg border border-white/[0.08] bg-white/[0.04] px-2 py-0.5 text-[10px] text-zinc-300"
                >
                  Reset
                </button>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              {allPresets.map((p) => {
                const isSel = eqState.preset === p.id && eqState.enabled;
                const isPar = p.group === 'paredao';
                return (
                  <span
                    key={p.id}
                    className={`inline-flex items-center rounded-full border text-[10px] font-medium transition ${
                      isSel
                        ? isPar
                          ? 'border-amber-500/50 bg-amber-500/20 text-amber-200'
                          : 'border-emerald-500/45 bg-emerald-500/20 text-emerald-300'
                        : isPar
                        ? 'border-amber-500/25 bg-amber-500/10 text-amber-300/90'
                        : 'border-white/[0.08] bg-white/[0.03] text-zinc-400 hover:text-zinc-200'
                    }`}
                  >
                    <button type="button" onClick={() => applyPreset(p)} className="px-2 py-0.5">
                      {p.label}
                    </button>
                    {p.custom && (
                      <button
                        type="button"
                        onClick={() => handleDeleteCustomPreset(p.id)}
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
                <form onSubmit={handleSaveCustomPreset} className="inline-flex items-center gap-1">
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

            <div className="grid grid-cols-10 gap-0.5 sm:gap-1.5 items-center pt-1">
              {EQ_FREQS.map((freq, idx) => (
                <VerticalEqFader
                  key={freq}
                  freqLabel={EQ_LABELS[idx]}
                  gain={eqState.gains[idx]}
                  enabled={eqState.enabled}
                  onChange={(val) => handleBandChange(idx, val)}
                />
              ))}
            </div>
          </div>
        )}

        {panel === 'dsp' && (
          <div className="rounded-xl border border-white/[0.08] bg-white/[0.03] p-3">
            <DspProcessorPanel
              engine={engineRef.current}
              eqState={eqState}
              dspState={dspState}
              volume={muted ? 0 : volume}
              playing={playing}
              isLight={themeColors.isLight}
              onChange={(next) => {
                ensureEngine();
                setDspState(next);
              }}
            />
          </div>
        )}

        {panel === 'suamusica' && filePath && (
          <div className="rounded-xl border border-white/[0.08] bg-white/[0.03] p-3">
            <SuaMusicaPanel
              key={filePath}
              filePath={filePath}
              isLight={themeColors.isLight}
              initialQuery={[meta?.artist, meta?.album].filter(Boolean).join(' ') || title}
              onApplied={() => {
                setCoverNonce((n) => n + 1);
                fetchMeta();
              }}
            />
          </div>
        )}
      </div>
    </div>
  );
}
