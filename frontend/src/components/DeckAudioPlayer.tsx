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
  ChevronLeft,
  ChevronRight,
  Download,
  ListMusic,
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
  BUILTIN_EQ_PRESETS,
  computeDynamicLoudness,
  deleteCustomPreset,
  loadCustomPresets,
  LOUDNESS_LABELS,
  saveCustomPreset,
  VISUALIZER_MODES,
  type EqPreset,
  type LoudnessMode,
  type VisualizerMode,
} from '../lib/audioPresets';
import type { AudioMetadata, AudioQueueItem } from '../lib/types';

const EQ_FREQS = [32, 64, 125, 250, 500, 1000, 2000, 4000, 8000, 16000] as const;
const EQ_LABELS = ['32', '64', '125', '250', '500', '1k', '2k', '4k', '8k', '16k'] as const;
const SPECTRUM_MARKERS = ['32', '125', '500', '2k', '8k', '16k'] as const;

const EQ_STORAGE_KEY = 'termux-deck-audio-eq-v1';
const VIZ_STORAGE_KEY = 'termux-deck-audio-viz-v1';
const SPEEDS = [0.75, 1, 1.25, 1.5, 2] as const;

type RepeatMode = 'off' | 'all' | 'one';

interface EqState {
  enabled: boolean;
  preset: string;
  preamp: number;
  gains: number[];
  loudness: LoudnessMode;
}

interface ThemeColors {
  isLight: boolean;
  accent300: string;
  accent400: string;
  accent500: string;
  accent600: string;
}

function parseRgbTriplet(raw: string, fallback: string): string {
  const parts = raw.trim().split(/\s+/).filter(Boolean);
  if (parts.length >= 3) {
    return `${parts[0]}, ${parts[1]}, ${parts[2]}`;
  }
  return fallback;
}

function readThemeColors(): ThemeColors {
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

function loadEqState(): EqState {
  try {
    const raw = localStorage.getItem(EQ_STORAGE_KEY);
    if (!raw) {
      return { enabled: true, preset: 'flat', preamp: 0, gains: Array(10).fill(0), loudness: 'off' };
    }
    const parsed = JSON.parse(raw) as Partial<EqState>;
    const gains =
      Array.isArray(parsed.gains) && parsed.gains.length === 10
        ? parsed.gains.map((g) => Math.max(-12, Math.min(12, Number(g) || 0)))
        : Array(10).fill(0);
    const loud: LoudnessMode =
      parsed.loudness === 'soft' || parsed.loudness === 'strong' ? parsed.loudness : 'off';
    return {
      enabled: parsed.enabled !== false,
      preset: typeof parsed.preset === 'string' ? parsed.preset : 'flat',
      preamp: Math.max(-12, Math.min(6, Number(parsed.preamp) || 0)),
      gains,
      loudness: loud,
    };
  } catch {
    return { enabled: true, preset: 'flat', preamp: 0, gains: Array(10).fill(0), loudness: 'off' };
  }
}

function loadVizMode(): VisualizerMode {
  try {
    const v = localStorage.getItem(VIZ_STORAGE_KEY);
    if (v === 'bars' || v === 'peaks' || v === 'wave' || v === 'mirror' || v === 'off') {
      return v;
    }
  } catch {
    // ignore
  }
  return 'bars';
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

interface VerticalFaderProps {
  freqLabel: string;
  gain: number;
  enabled: boolean;
  onChange: (val: number) => void;
}

function VerticalEqFader({ freqLabel, gain, enabled, onChange }: VerticalFaderProps) {
  const trackRef = useRef<HTMLDivElement | null>(null);
  const draggingRef = useRef(false);

  const updateFromClientY = (clientY: number) => {
    const el = trackRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    if (rect.height <= 0) return;
    const ratio = (clientY - rect.top) / rect.height;
    onChange(clampSnapDb(12 - ratio * 24));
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
        className="relative flex h-28 w-full max-w-[30px] items-center justify-center cursor-ns-resize outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/50 rounded-md"
        style={{ touchAction: 'none' }}
      >
        <div className="relative h-full w-1.5 rounded-full bg-white/[0.12] border border-white/[0.06] overflow-hidden">
          <div
            className={`absolute left-0 right-0 rounded-full transition-colors ${
              !enabled
                ? 'bg-zinc-500/40'
                : gain >= 0
                ? 'bg-emerald-500'
                : 'bg-sky-400'
            }`}
            style={{ top: `${fillTopPct}%`, height: `${fillHeightPct}%` }}
          />
        </div>
        <div className="pointer-events-none absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 h-[1.5px] w-3.5 bg-white/30" />
        <div
          className={`pointer-events-none absolute left-1/2 -translate-x-1/2 -translate-y-1/2 h-3.5 w-3.5 rounded-full border border-white/60 shadow-md transition-transform ${
            !enabled
              ? 'bg-zinc-400'
              : gain < 0
              ? 'bg-sky-400'
              : 'bg-emerald-500'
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
  artist?: string;
  album?: string;
  queue?: AudioQueueItem[];
  activeIndex?: number;
  onSelectIndex?: (index: number) => void;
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
  artist: propArtist,
  album: propAlbum,
  queue,
  activeIndex = -1,
  onSelectIndex,
  hasPrev = false,
  hasNext = false,
  onPrev,
  onNext,
  compact = false,
}: Props) {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const prevSrcRef = useRef<string | null>(null);

  const audioCtxRef = useRef<AudioContext | null>(null);
  const sourceNodeRef = useRef<MediaElementAudioSourceNode | null>(null);
  const preampRef = useRef<GainNode | null>(null);
  const loudLowRef = useRef<BiquadFilterNode | null>(null);
  const loudHighRef = useRef<BiquadFilterNode | null>(null);
  const filtersRef = useRef<BiquadFilterNode[]>([]);
  const masterGainRef = useRef<GainNode | null>(null);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const eqInitFailedRef = useRef(false);
  const rafRef = useRef<number | null>(null);
  const peaksRef = useRef<number[]>(Array(32).fill(0));
  const posStateAtRef = useRef(0);

  const [playing, setPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [volume, setVolume] = useState(1);
  const [muted, setMuted] = useState(false);
  const [repeatMode, setRepeatMode] = useState<RepeatMode>('off');
  const [shuffle, setShuffle] = useState(false);
  const [speedIdx, setSpeedIdx] = useState(1);
  const [showEq, setShowEq] = useState(!compact);
  const [showQueue, setShowQueue] = useState(false);
  const [vizMode, setVizMode] = useState<VisualizerMode>(() => loadVizMode());
  const [eqState, setEqState] = useState<EqState>(() => loadEqState());
  const [customPresets, setCustomPresets] = useState<EqPreset[]>(() => loadCustomPresets());
  const [savingPreset, setSavingPreset] = useState(false);
  const [newPresetName, setNewPresetName] = useState('');
  const [audioErr, setAudioErr] = useState('');
  const [meta, setMeta] = useState<AudioMetadata | null>(null);
  const [coverFailed, setCoverFailed] = useState(false);
  const [themeColors, setThemeColors] = useState<ThemeColors>(() => readThemeColors());

  const eqStateRef = useRef(eqState);
  eqStateRef.current = eqState;
  const volRef = useRef(volume);
  volRef.current = volume;
  const mutedRef = useRef(muted);
  mutedRef.current = muted;
  const themeColorsRef = useRef(themeColors);
  themeColorsRef.current = themeColors;

  const hasQueue = Boolean(queue && queue.length > 1 && onSelectIndex);
  const displayTitle = meta?.title?.trim() || title;
  const displayArtist = meta?.artist?.trim() || propArtist || '';
  const displayAlbum = meta?.album?.trim() || propAlbum || '';
  const displaySub =
    displayArtist && displayAlbum
      ? `${displayArtist} · ${displayAlbum}`
      : displayArtist || displayAlbum || subtitle || '';
  const effectiveCover = !coverFailed && coverUrl ? coverUrl : null;
  const loudBoost = computeDynamicLoudness(eqState.loudness, muted ? 0 : volume);

  useEffect(() => {
    setCoverFailed(false);
  }, [coverUrl, src]);

  // Fetch ID3/folder audio metadata on track change
  useEffect(() => {
    if (!metaUrl) {
      setMeta(null);
      return;
    }
    let alive = true;
    setMeta(null);
    fetch(metaUrl, { credentials: 'same-origin' })
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (alive && data && typeof data === 'object') {
          setMeta(data as AudioMetadata);
        }
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [metaUrl]);

  // Sync theme / accent colors live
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

  const applyGainAndEq = useCallback((state: EqState, vol: number, isMuted: boolean) => {
    const ctx = audioCtxRef.current;
    const preamp = preampRef.current;
    const loudLow = loudLowRef.current;
    const loudHigh = loudHighRef.current;
    const filters = filtersRef.current;
    const master = masterGainRef.current;
    const effVol = isMuted ? 0 : Math.max(0, Math.min(1, vol));
    if (!ctx || !preamp || !master || filters.length !== 10) {
      if (audioRef.current) audioRef.current.volume = effVol;
      return;
    }
    const now = ctx.currentTime;
    const targetPreamp = state.enabled ? Math.pow(10, state.preamp / 20) : 1;
    preamp.gain.setTargetAtTime(targetPreamp, now, 0.02);

    const loud = computeDynamicLoudness(state.loudness, effVol);
    if (loudLow) loudLow.gain.setTargetAtTime(loud.lowDb, now, 0.03);
    if (loudHigh) loudHigh.gain.setTargetAtTime(loud.highDb, now, 0.03);

    for (let i = 0; i < 10; i++) {
      const targetDb = state.enabled ? state.gains[i] : 0;
      filters[i].gain.setTargetAtTime(targetDb, now, 0.02);
    }
    master.gain.setTargetAtTime(effVol, now, 0.02);
    // Keep <audio> element at full gain when routed through Web Audio masterGain
    if (audioRef.current && audioRef.current.volume !== 1) {
      audioRef.current.volume = 1;
    }
  }, []);

  const ensureAudioGraph = useCallback(() => {
    if (eqInitFailedRef.current) return;
    const el = audioRef.current;
    if (!el) return;
    if (!audioCtxRef.current) {
      try {
        const AudioCtx =
          window.AudioContext ||
          (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
        if (!AudioCtx) {
          eqInitFailedRef.current = true;
          return;
        }
        let ctx: AudioContext;
        try {
          ctx = new AudioCtx({ latencyHint: 'playback' });
        } catch {
          ctx = new AudioCtx();
        }
        const srcNode = ctx.createMediaElementSource(el);
        const preamp = ctx.createGain();

        const loudLow = ctx.createBiquadFilter();
        loudLow.type = 'lowshelf';
        loudLow.frequency.value = 75;
        loudLow.gain.value = 0;

        const loudHigh = ctx.createBiquadFilter();
        loudHigh.type = 'highshelf';
        loudHigh.frequency.value = 10000;
        loudHigh.gain.value = 0;

        const filters = EQ_FREQS.map((freq, idx) => {
          const f = ctx.createBiquadFilter();
          f.type = idx === 0 ? 'lowshelf' : idx === 9 ? 'highshelf' : 'peaking';
          f.frequency.value = freq;
          if (f.type === 'peaking') f.Q.value = 1.414;
          f.gain.value = 0;
          return f;
        });

        const limiter = ctx.createDynamicsCompressor();
        limiter.threshold.value = -1.5;
        limiter.knee.value = 6;
        limiter.ratio.value = 12;
        limiter.attack.value = 0.003;
        limiter.release.value = 0.15;

        const masterGain = ctx.createGain();

        const analyser = ctx.createAnalyser();
        analyser.fftSize = 2048;
        analyser.minDecibels = -88;
        analyser.maxDecibels = -12;
        analyser.smoothingTimeConstant = 0.78;

        srcNode.connect(preamp);
        preamp.connect(loudLow);
        loudLow.connect(loudHigh);
        let chain: AudioNode = loudHigh;
        for (const f of filters) {
          chain.connect(f);
          chain = f;
        }
        chain.connect(limiter);
        limiter.connect(masterGain);
        masterGain.connect(analyser);
        analyser.connect(ctx.destination);

        audioCtxRef.current = ctx;
        sourceNodeRef.current = srcNode;
        preampRef.current = preamp;
        loudLowRef.current = loudLow;
        loudHighRef.current = loudHigh;
        filtersRef.current = filters;
        masterGainRef.current = masterGain;
        analyserRef.current = analyser;
        el.volume = 1;
        applyGainAndEq(eqStateRef.current, volRef.current, mutedRef.current);
      } catch {
        eqInitFailedRef.current = true;
        return;
      }
    }
    if (audioCtxRef.current && audioCtxRef.current.state === 'suspended') {
      audioCtxRef.current.resume().catch(() => {});
    }
  }, [applyGainAndEq]);

  useEffect(() => {
    try {
      localStorage.setItem(EQ_STORAGE_KEY, JSON.stringify(eqState));
    } catch {
      // ignore
    }
    applyGainAndEq(eqState, volume, muted);
  }, [eqState, volume, muted, applyGainAndEq]);

  useEffect(() => {
    try {
      localStorage.setItem(VIZ_STORAGE_KEY, vizMode);
    } catch {
      // ignore
    }
  }, [vizMode]);

  // Switch track safely without recreating <audio>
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
    const el = audioRef.current;
    if (el) el.playbackRate = SPEEDS[speedIdx];
  }, [speedIdx]);

  useEffect(() => {
    const el = audioRef.current;
    if (el) el.loop = repeatMode === 'one';
  }, [repeatMode]);

  const goToNext = useCallback(() => {
    if (hasQueue && queue && onSelectIndex) {
      if (shuffle && queue.length > 1) {
        let next = activeIndex;
        for (let tries = 0; tries < 6 && next === activeIndex; tries++) {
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
    if (onNext) onNext();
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
    if (onPrev) onPrev();
  }, [hasQueue, queue, onSelectIndex, activeIndex, repeatMode, onPrev]);

  const togglePlay = useCallback(() => {
    const el = audioRef.current;
    if (!el) return;
    ensureAudioGraph();
    if (el.paused) {
      el.play().catch((e) => setAudioErr(e?.message || 'Não foi possível reproduzir este áudio.'));
    } else {
      el.pause();
    }
  }, [ensureAudioGraph]);

  const seekBy = useCallback((delta: number) => {
    const el = audioRef.current;
    if (!el) return;
    el.currentTime = Math.max(0, Math.min(el.duration || Infinity, el.currentTime + delta));
  }, []);

  // Media Session API (system notification & lockscreen controls)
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
        artwork: absArt
          ? [{ src: absArt, sizes: '500x500', type: 'image/jpeg' }]
          : [],
      });
    } catch {
      // ignore if unsupported
    }
  }, [displayTitle, displayArtist, displayAlbum, effectiveCover]);

  useEffect(() => {
    if (typeof navigator === 'undefined' || !('mediaSession' in navigator)) return;
    const ms = navigator.mediaSession;
    ms.playbackState = playing ? 'playing' : 'paused';
  }, [playing]);

  useEffect(() => {
    if (typeof navigator === 'undefined' || !('mediaSession' in navigator)) return;
    const ms = navigator.mediaSession;
    const safeSet = (
      action: MediaSessionAction,
      handler: MediaSessionActionHandler | null
    ) => {
      try {
        ms.setActionHandler(action, handler);
      } catch {
        // unsupported action
      }
    };
    safeSet('play', () => {
      ensureAudioGraph();
      audioRef.current?.play().catch(() => {});
    });
    safeSet('pause', () => audioRef.current?.pause());
    safeSet('previoustrack', hasQueue || hasPrev ? () => goToPrev() : null);
    safeSet('nexttrack', hasQueue || hasNext ? () => goToNext() : null);
    safeSet('seekbackward', () => seekBy(-10));
    safeSet('seekforward', () => seekBy(10));
    safeSet('seekto', (details) => {
      const el = audioRef.current;
      if (!el || typeof details.seekTime !== 'number') return;
      el.currentTime = Math.max(0, Math.min(el.duration || Infinity, details.seekTime));
      setCurrentTime(el.currentTime);
    });
    return () => {
      safeSet('play', null);
      safeSet('pause', null);
      safeSet('previoustrack', null);
      safeSet('nexttrack', null);
      safeSet('seekbackward', null);
      safeSet('seekforward', null);
      safeSet('seekto', null);
    };
  }, [ensureAudioGraph, hasQueue, hasPrev, hasNext, goToPrev, goToNext, seekBy]);

  // Multi-mode visualizer (bars, peaks, wave, mirror, off) with gradient cache & visibility pause
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || vizMode === 'off') return;
    const ctx2d = canvas.getContext('2d');
    if (!ctx2d) return;

    const reducedMotion =
      typeof window !== 'undefined' &&
      window.matchMedia &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    const bars = 30;
    const fMin = 26;
    const fMax = 18000;
    let cachedGrad: CanvasGradient | null = null;
    let gradKey = '';

    const ensureSize = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const w = canvas.clientWidth || 300;
      const h = canvas.clientHeight || 64;
      const tw = Math.round(w * dpr);
      const th = Math.round(h * dpr);
      if (canvas.width !== tw || canvas.height !== th) {
        canvas.width = tw;
        canvas.height = th;
      }
      ctx2d.setTransform(dpr, 0, 0, dpr, 0, 0);
      return { w, h };
    };

    const getGrad = (w: number, h: number, tc: ThemeColors) => {
      const key = `${w}x${h}:${tc.isLight ? 'L' : 'D'}:${tc.accent400}:${tc.accent500}`;
      if (cachedGrad && gradKey === key) return cachedGrad;
      const g = ctx2d.createLinearGradient(0, h, 0, 0);
      if (tc.isLight) {
        g.addColorStop(0, `rgba(${tc.accent600}, 0.50)`);
        g.addColorStop(0.55, `rgba(${tc.accent500}, 0.85)`);
        g.addColorStop(1, `rgba(${tc.accent400}, 0.95)`);
      } else {
        g.addColorStop(0, `rgba(${tc.accent500}, 0.42)`);
        g.addColorStop(0.55, `rgba(${tc.accent400}, 0.85)`);
        g.addColorStop(1, `rgba(${tc.accent300}, 0.98)`);
      }
      cachedGrad = g;
      gradKey = key;
      return g;
    };

    const drawStatic = () => {
      const tc = themeColorsRef.current;
      const { w, h } = ensureSize();
      ctx2d.clearRect(0, 0, w, h);
      if (vizMode === 'wave') {
        ctx2d.strokeStyle = tc.isLight
          ? `rgba(${tc.accent600}, 0.35)`
          : `rgba(${tc.accent400}, 0.35)`;
        ctx2d.lineWidth = 2;
        ctx2d.beginPath();
        ctx2d.moveTo(0, h / 2);
        ctx2d.lineTo(w, h / 2);
        ctx2d.stroke();
        return;
      }
      const gap = 3;
      const barW = Math.max(2, (w - gap * (bars - 1)) / bars);
      ctx2d.fillStyle = tc.isLight
        ? `rgba(${tc.accent600}, 0.25)`
        : `rgba(${tc.accent400}, 0.22)`;
      for (let i = 0; i < bars; i++) {
        const y = vizMode === 'mirror' ? h / 2 - 2 : h - 4;
        ctx2d.fillRect(i * (barW + gap), y, barW, 4);
      }
    };

    if (!playing || reducedMotion || !analyserRef.current || !audioCtxRef.current) {
      drawStatic();
      return;
    }

    const analyser = analyserRef.current;
    const sampleRate = audioCtxRef.current.sampleRate || 48000;
    const binHz = sampleRate / analyser.fftSize;
    const freqData = new Uint8Array(analyser.frequencyBinCount);
    const waveData = new Uint8Array(analyser.fftSize);
    const ranges: [number, number][] = [];
    for (let i = 0; i < bars; i++) {
      const fLow = fMin * Math.pow(fMax / fMin, i / bars);
      const fHigh = fMin * Math.pow(fMax / fMin, (i + 1) / bars);
      const b0 = Math.max(1, Math.floor(fLow / binHz));
      const b1 = Math.min(freqData.length - 1, Math.max(b0, Math.ceil(fHigh / binHz)));
      ranges.push([b0, b1]);
    }

    const stopLoop = () => {
      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
    };

    const draw = () => {
      if (document.hidden) {
        rafRef.current = null;
        return;
      }
      const tc = themeColorsRef.current;
      const { w, h } = ensureSize();
      ctx2d.clearRect(0, 0, w, h);

      if (vizMode === 'wave') {
        analyser.getByteTimeDomainData(waveData);
        ctx2d.strokeStyle = tc.isLight
          ? `rgba(${tc.accent600}, 0.92)`
          : `rgba(${tc.accent300}, 0.92)`;
        ctx2d.lineWidth = 2;
        ctx2d.beginPath();
        const step = Math.max(1, Math.floor(waveData.length / Math.max(80, Math.floor(w / 2))));
        let x = 0;
        const sliceW = w / (waveData.length / step);
        for (let i = 0; i < waveData.length; i += step) {
          const v = waveData[i] / 128.0;
          const y = (v * h) / 2;
          if (i === 0) ctx2d.moveTo(x, y);
          else ctx2d.lineTo(x, y);
          x += sliceW;
        }
        ctx2d.stroke();
      } else {
        analyser.getByteFrequencyData(freqData);
        const gap = 3;
        const barW = Math.max(2, (w - gap * (bars - 1)) / bars);
        ctx2d.fillStyle = getGrad(w, h, tc);
        const peaks = peaksRef.current;

        for (let i = 0; i < bars; i++) {
          const [b0, b1] = ranges[i];
          let peak = 0;
          let sum = 0;
          for (let b = b0; b <= b1; b++) {
            const v = freqData[b];
            if (v > peak) peak = v;
            sum += v;
          }
          const avg = sum / (b1 - b0 + 1);
          const norm = (0.65 * peak + 0.35 * avg) / 255;
          const x = i * (barW + gap);

          if (vizMode === 'mirror') {
            const halfH = Math.max(2, Math.round(norm * (h / 2 - 2)));
            ctx2d.beginPath();
            if (ctx2d.roundRect) {
              ctx2d.roundRect(x, h / 2 - halfH, barW, halfH * 2, 2);
            } else {
              ctx2d.rect(x, h / 2 - halfH, barW, halfH * 2);
            }
            ctx2d.fill();
          } else {
            const bh = Math.max(3, Math.round(norm * (h - 4)));
            const y = h - bh;
            ctx2d.beginPath();
            if (ctx2d.roundRect) {
              ctx2d.roundRect(x, y, barW, bh, 2);
            } else {
              ctx2d.rect(x, y, barW, bh);
            }
            ctx2d.fill();

            if (vizMode === 'peaks') {
              const prevPeak = peaks[i] || 0;
              const nextPeak = bh >= prevPeak ? bh : Math.max(bh, prevPeak - 1.4);
              peaks[i] = nextPeak;
              const capY = Math.max(1, h - nextPeak - 2);
              ctx2d.fillStyle = tc.isLight
                ? `rgba(${tc.accent600}, 0.95)`
                : `rgba(255, 255, 255, 0.85)`;
              ctx2d.fillRect(x, capY, barW, 2);
              ctx2d.fillStyle = getGrad(w, h, tc);
            }
          }
        }
      }
      rafRef.current = requestAnimationFrame(draw);
    };

    const onVis = () => {
      if (document.hidden) {
        stopLoop();
      } else if (rafRef.current === null) {
        rafRef.current = requestAnimationFrame(draw);
      }
    };
    document.addEventListener('visibilitychange', onVis);
    if (!document.hidden) {
      rafRef.current = requestAnimationFrame(draw);
    }
    return () => {
      document.removeEventListener('visibilitychange', onVis);
      stopLoop();
    };
  }, [playing, themeColors, vizMode]);

  // Cleanup AudioContext on unmount
  useEffect(() => {
    const el = audioRef.current;
    return () => {
      if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
      if (el) el.pause();
      if (audioCtxRef.current) {
        audioCtxRef.current.close().catch(() => {});
        audioCtxRef.current = null;
      }
    };
  }, []);

  const handleBandChange = useCallback(
    (idx: number, val: number) => {
      ensureAudioGraph();
      setEqState((prev) => {
        if (prev.gains[idx] === val && prev.enabled && prev.preset === 'custom') return prev;
        const gains = [...prev.gains];
        gains[idx] = val;
        return { ...prev, enabled: true, preset: 'custom', gains };
      });
    },
    [ensureAudioGraph]
  );

  const applyPreset = (p: EqPreset) => {
    ensureAudioGraph();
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
    const label = newPresetName.trim();
    if (!label) return;
    const next = saveCustomPreset(label, eqState.preamp, eqState.gains);
    setCustomPresets(next);
    const created = next[next.length - 1];
    if (created) setEqState((prev) => ({ ...prev, preset: created.id, enabled: true }));
    setNewPresetName('');
    setSavingPreset(false);
  };

  const handleDeleteCustomPreset = (id: string) => {
    const next = deleteCustomPreset(id);
    setCustomPresets(next);
    setEqState((prev) => (prev.preset === id ? { ...prev, preset: 'custom' } : prev));
  };

  const cycleLoudness = () => {
    ensureAudioGraph();
    setEqState((prev) => ({
      ...prev,
      loudness:
        prev.loudness === 'off' ? 'soft' : prev.loudness === 'soft' ? 'strong' : 'off',
    }));
  };

  const cycleRepeat = () => {
    setRepeatMode((prev) => (prev === 'off' ? 'all' : prev === 'all' ? 'one' : 'off'));
  };

  const stopTouch = (e: React.TouchEvent<HTMLDivElement>) => {
    e.stopPropagation();
  };

  const allPresets = [...BUILTIN_EQ_PRESETS, ...customPresets];

  return (
    <div
      data-deck-player="audio"
      className={`glass-card w-full ${
        compact ? 'max-w-lg p-4' : 'max-w-2xl p-4 sm:p-6'
      } rounded-2xl border border-white/[0.1] shadow-2xl space-y-4 text-zinc-100`}
      onClick={(e) => e.stopPropagation()}
      onTouchStart={stopTouch}
      onTouchMove={stopTouch}
      onTouchEnd={stopTouch}
    >
      <audio
        ref={audioRef}
        src={src}
        crossOrigin="anonymous"
        playsInline
        preload="auto"
        onPlay={() => {
          ensureAudioGraph();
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
          el.volume = audioCtxRef.current && !eqInitFailedRef.current ? 1 : muted ? 0 : volume;
        }}
        onError={() =>
          setAudioErr('Erro ao carregar áudio. Formato pode não ser suportado pelo navegador.')
        }
      />

      {/* Header with album cover + metadata */}
      <div className="flex items-center gap-3 min-w-0">
        {effectiveCover ? (
          <img
            src={effectiveCover}
            alt={displayTitle}
            onError={() => setCoverFailed(true)}
            className={`h-14 w-14 sm:h-16 sm:w-16 shrink-0 rounded-2xl object-cover border border-white/15 bg-[#0A0C12] shadow-lg ${
              playing ? 'shadow-[0_0_24px_rgb(var(--accent-500)/0.28)]' : ''
            }`}
          />
        ) : (
          <div
            className={`flex h-14 w-14 sm:h-16 sm:w-16 shrink-0 items-center justify-center rounded-2xl border border-emerald-500/35 bg-emerald-500/15 ${
              playing ? 'shadow-[0_0_24px_rgb(var(--accent-500)/0.28)]' : ''
            }`}
          >
            <Music className={`h-6 w-6 text-emerald-300 ${playing ? 'animate-pulse' : ''}`} />
          </div>
        )}
        <div className="min-w-0 flex-1">
          <div className="truncate text-sm sm:text-base font-semibold text-zinc-100">
            {displayTitle}
          </div>
          {displaySub && (
            <div className="truncate text-xs text-zinc-400">{displaySub}</div>
          )}
          {meta?.genre && (
            <span className="mt-1 inline-block rounded-full border border-white/[0.08] bg-white/[0.04] px-2 py-0.5 text-[9.5px] font-mono text-zinc-400">
              {meta.genre}
            </span>
          )}
        </div>
        {downloadUrl && (
          <a
            href={downloadUrl}
            className="btn-secondary py-1.5 px-2.5 text-xs shrink-0"
            title="Baixar áudio"
          >
            <Download className="h-3.5 w-3.5" />
          </a>
        )}
      </div>

      {/* Multi-mode Visualizer */}
      <div
        className={`rounded-xl border border-white/[0.08] px-3 pt-2 pb-1.5 overflow-hidden space-y-1.5 ${
          themeColors.isLight ? 'bg-white/[0.05]' : 'bg-black/45'
        }`}
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1">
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
          {eqState.loudness !== 'off' && (
            <span className="font-mono text-[9.5px] text-amber-300 tabular-nums shrink-0">
              Loud +{loudBoost.lowDb.toFixed(1)}dB
            </span>
          )}
        </div>

        {vizMode !== 'off' && (
          <>
            <canvas
              ref={canvasRef}
              className={`w-full block ${compact ? 'h-12' : 'h-16'}`}
              aria-hidden="true"
            />
            {vizMode !== 'wave' && (
              <div className="flex items-center justify-between font-mono text-[9px] text-zinc-500 leading-none select-none">
                {SPECTRUM_MARKERS.map((m) => (
                  <span key={m}>{m}</span>
                ))}
              </div>
            )}
          </>
        )}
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
        <div className="flex items-center justify-between font-mono text-[11px] tabular-nums text-zinc-400">
          <span>{fmtTime(currentTime)}</span>
          <span>{fmtTime(duration)}</span>
        </div>
      </div>

      {/* Transport controls */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1">
          {(hasQueue || onPrev) && (
            <button
              type="button"
              disabled={!hasQueue && !hasPrev}
              onClick={goToPrev}
              className="rounded-xl p-2 text-zinc-300 hover:bg-white/[0.08] disabled:opacity-35"
              title="Anterior"
            >
              <ChevronLeft className="h-4 w-4" />
            </button>
          )}
          <button
            type="button"
            onClick={() => seekBy(-10)}
            className="rounded-xl p-2 text-zinc-300 hover:bg-white/[0.08]"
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
            className="rounded-xl p-2 text-zinc-300 hover:bg-white/[0.08]"
            title="Avançar 10s"
          >
            <RotateCw className="h-4 w-4" />
          </button>
          {(hasQueue || onNext) && (
            <button
              type="button"
              disabled={!hasQueue && !hasNext}
              onClick={goToNext}
              className="rounded-xl p-2 text-zinc-300 hover:bg-white/[0.08] disabled:opacity-35"
              title="Próxima"
            >
              <ChevronRight className="h-4 w-4" />
            </button>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {hasQueue && (
            <button
              type="button"
              onClick={() => setShuffle((v) => !v)}
              className={`rounded-lg border p-1.5 transition ${
                shuffle
                  ? 'border-emerald-500/45 bg-emerald-500/20 text-emerald-300'
                  : 'border-white/[0.08] bg-white/[0.04] text-zinc-400 hover:text-zinc-200'
              }`}
              title="Ordem aleatória"
            >
              <Shuffle className="h-3.5 w-3.5" />
            </button>
          )}
          <button
            type="button"
            onClick={cycleRepeat}
            className={`rounded-lg border p-1.5 transition ${
              repeatMode !== 'off'
                ? 'border-emerald-500/45 bg-emerald-500/20 text-emerald-300'
                : 'border-white/[0.08] bg-white/[0.04] text-zinc-400 hover:text-zinc-200'
            }`}
            title={
              repeatMode === 'off'
                ? 'Repetição desligada'
                : repeatMode === 'all'
                ? 'Repetir fila'
                : 'Repetir faixa atual'
            }
          >
            {repeatMode === 'one' ? (
              <Repeat1 className="h-3.5 w-3.5" />
            ) : (
              <Repeat className="h-3.5 w-3.5" />
            )}
          </button>
          <button
            type="button"
            onClick={cycleLoudness}
            className={`rounded-lg border px-2 py-1 text-[10.5px] font-medium transition ${
              eqState.loudness !== 'off'
                ? 'border-amber-500/45 bg-amber-500/20 text-amber-300'
                : 'border-white/[0.08] bg-white/[0.04] text-zinc-400 hover:text-zinc-200'
            }`}
            title={`Loudness dinâmico (diminui conforme aumenta o volume): ${LOUDNESS_LABELS[eqState.loudness]}`}
          >
            Loud{eqState.loudness !== 'off' ? ` · ${LOUDNESS_LABELS[eqState.loudness]}` : ''}
          </button>
          <button
            type="button"
            onClick={() => setSpeedIdx((i) => (i + 1) % SPEEDS.length)}
            className="rounded-lg border border-white/[0.08] bg-white/[0.04] px-2 py-1 font-mono text-[11px] tabular-nums text-zinc-200 hover:bg-white/[0.08]"
            title="Velocidade de reprodução"
          >
            {SPEEDS[speedIdx]}×
          </button>
          <div className="flex items-center gap-1 rounded-lg border border-white/[0.08] bg-white/[0.04] px-2 py-1">
            <button
              type="button"
              onClick={() => setMuted((next) => !next)}
              className="text-zinc-300 hover:text-zinc-100"
              title={muted ? 'Ativar som' : 'Silenciar'}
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
                ensureAudioGraph();
                const v = Number(e.target.value);
                setVolume(v);
                setMuted(v === 0);
              }}
              className="w-16 accent-emerald-500 cursor-pointer"
              style={{ touchAction: 'none' }}
              aria-label="Volume"
            />
          </div>
          {hasQueue && queue && (
            <button
              type="button"
              onClick={() => setShowQueue((v) => !v)}
              className={`inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-[11px] font-medium transition ${
                showQueue
                  ? 'border-sky-500/45 bg-sky-500/20 text-sky-300'
                  : 'border-white/[0.08] bg-white/[0.04] text-zinc-300 hover:bg-white/[0.08]'
              }`}
            >
              <ListMusic className="h-3.5 w-3.5" />
              <span>Fila ({queue.length})</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => setShowEq((v) => !v)}
            className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-[11px] font-medium transition ${
              showEq
                ? 'border-emerald-500/45 bg-emerald-500/20 text-emerald-300'
                : 'border-white/[0.08] bg-white/[0.04] text-zinc-300 hover:bg-white/[0.08]'
            }`}
          >
            <Sliders className="h-3.5 w-3.5" />
            EQ
          </button>
        </div>
      </div>

      {/* Expandable Playback Queue */}
      {showQueue && hasQueue && queue && onSelectIndex && (
        <div
          className={`rounded-xl border border-white/[0.08] overflow-hidden ${
            themeColors.isLight ? 'bg-white/[0.04]' : 'bg-black/35'
          }`}
        >
          <div className="flex items-center justify-between border-b border-white/[0.06] px-3 py-2 text-xs">
            <span className="font-semibold text-zinc-200">
              Fila de reprodução ({queue.length})
            </span>
            <button
              type="button"
              onClick={() => setShowQueue(false)}
              className="text-zinc-400 hover:text-zinc-100"
              aria-label="Fechar fila"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
          <div className="max-h-52 overflow-y-auto divide-y divide-white/[0.05]">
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
                  <span className="w-5 shrink-0 font-mono text-[10px] text-zinc-500 text-right tabular-nums">
                    {isAct ? '▶' : idx + 1}
                  </span>
                  <span className="truncate flex-1">{item.title}</span>
                  {item.subtitle && (
                    <span className="hidden sm:inline shrink-0 font-mono text-[10px] text-zinc-500">
                      {item.subtitle}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* 10-Band Graphic Equalizer + Paredão Nordeste + Custom Presets */}
      {showEq && (
        <div
          className={`rounded-xl border border-white/[0.08] p-3 sm:p-3.5 space-y-3 ${
            themeColors.isLight ? 'bg-white/[0.04]' : 'bg-black/35'
          }`}
        >
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="flex items-center gap-2">
              <span className="font-semibold text-zinc-200">Equalizador 10 Bandas</span>
              <button
                type="button"
                onClick={() => {
                  ensureAudioGraph();
                  setEqState((p) => ({ ...p, enabled: !p.enabled }));
                }}
                className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold transition ${
                  eqState.enabled
                    ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300'
                    : 'border-white/[0.1] bg-white/[0.05] text-zinc-400'
                }`}
              >
                {eqState.enabled ? 'ATIVO' : 'BYPASS'}
              </button>
            </div>
            <div className="flex items-center gap-2">
              <label className="flex items-center gap-1.5 font-mono text-[10px] text-zinc-400">
                <span>Pré-amp</span>
                <input
                  type="range"
                  min={-12}
                  max={6}
                  step={0.5}
                  value={eqState.preamp}
                  onChange={(e) => {
                    ensureAudioGraph();
                    setEqState((p) => ({ ...p, preamp: Number(e.target.value) }));
                  }}
                  className="w-16 accent-emerald-500"
                  style={{ touchAction: 'none' }}
                />
                <span className="w-10 text-right tabular-nums text-zinc-300">
                  {eqState.preamp > 0 ? `+${eqState.preamp}` : eqState.preamp}dB
                </span>
              </label>
              <button
                type="button"
                onClick={() => applyPreset(BUILTIN_EQ_PRESETS[0])}
                className="rounded-lg border border-white/[0.08] bg-white/[0.04] px-2 py-0.5 text-[10px] text-zinc-300 hover:bg-white/[0.08]"
              >
                Reset
              </button>
            </div>
          </div>

          {/* Preset pills (Paredão Nordeste + Padrão + Salvos) */}
          <div className="flex flex-wrap items-center gap-1.5">
            {allPresets.map((p) => {
              const isSel = eqState.preset === p.id && eqState.enabled;
              const isParedao = p.group === 'paredao';
              return (
                <span
                  key={p.id}
                  className={`inline-flex items-center rounded-full border text-[10px] font-medium transition ${
                    isSel
                      ? isParedao
                        ? 'border-amber-500/50 bg-amber-500/20 text-amber-200'
                        : 'border-emerald-500/45 bg-emerald-500/20 text-emerald-300'
                      : isParedao
                      ? 'border-amber-500/25 bg-amber-500/10 text-amber-300/90 hover:bg-amber-500/20'
                      : 'border-white/[0.08] bg-white/[0.03] text-zinc-400 hover:text-zinc-200 hover:bg-white/[0.07]'
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => applyPreset(p)}
                    className="px-2.5 py-0.5"
                  >
                    {p.label}
                  </button>
                  {p.custom && (
                    <button
                      type="button"
                      onClick={() => handleDeleteCustomPreset(p.id)}
                      className="pr-1.5 opacity-70 hover:opacity-100 hover:text-red-300"
                      title={`Excluir preset "${p.label}"`}
                      aria-label={`Excluir preset ${p.label}`}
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
                className="inline-flex items-center gap-1 rounded-full border border-sky-500/35 bg-sky-500/10 px-2.5 py-0.5 text-[10px] font-medium text-sky-300 hover:bg-sky-500/20"
              >
                <Plus className="h-2.5 w-2.5" />
                Salvar
              </button>
            ) : (
              <form
                onSubmit={handleSaveCustomPreset}
                className="inline-flex items-center gap-1"
              >
                <input
                  type="text"
                  maxLength={28}
                  autoFocus
                  value={newPresetName}
                  onChange={(e) => setNewPresetName(e.target.value)}
                  placeholder="Nome do preset..."
                  className="input-dark py-0.5 px-2 text-[10.5px] w-32"
                />
                <button
                  type="submit"
                  className="rounded-full bg-emerald-500/25 border border-emerald-500/45 px-2 py-0.5 text-[10px] font-semibold text-emerald-200"
                >
                  OK
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setSavingPreset(false);
                    setNewPresetName('');
                  }}
                  className="text-zinc-400 hover:text-zinc-100"
                >
                  <X className="h-3 w-3" />
                </button>
              </form>
            )}
          </div>

          {/* 10 vertical faders */}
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
          <div className="text-center text-[10px] text-zinc-500">
            Arraste verticalmente · toque duplo zera (0 dB) · Loudness compensa graves/agudos em volume baixo
          </div>
        </div>
      )}
    </div>
  );
}
