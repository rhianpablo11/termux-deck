import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import {
  AudioEngineGraph,
  DSP_STORAGE_KEY,
  EQ_STORAGE_KEY,
  loadDspState,
  loadEqState,
  type DspState,
  type EqState,
} from './audioDsp';
import {
  deleteCustomPreset,
  loadCustomPresets,
  saveCustomPreset,
  type EqPreset,
  type LoudnessMode,
  type VisualizerMode,
} from './audioPresets';
import type { AudioMetadata, AudioQueueItem } from './types';

export type RepeatMode = 'off' | 'all' | 'one';

const VIZ_STORAGE_KEY = 'termux-deck-audio-viz-v1';
const SPEEDS = [0.75, 1, 1.25, 1.5, 2] as const;

function loadVizMode(): VisualizerMode {
  try {
    const v = localStorage.getItem(VIZ_STORAGE_KEY);
    if (v === 'wave') return 'smaart';
    if (v === 'smaart' || v === 'bars' || v === 'peaks' || v === 'radial' || v === 'off') return v;
  } catch {
    // ignore
  }
  return 'smaart';
}

interface AudioPlayerContextValue {
  queue: AudioQueueItem[];
  activeIndex: number;
  currentTrack: AudioQueueItem | null;
  meta: AudioMetadata | null;
  coverUrl: string | null;
  playing: boolean;
  currentTime: number;
  duration: number;
  volume: number;
  muted: boolean;
  shuffle: boolean;
  repeatMode: RepeatMode;
  speed: number;
  eqState: EqState;
  customPresets: EqPreset[];
  dspState: DspState;
  vizMode: VisualizerMode;
  error: string;
  engine: AudioEngineGraph | null;
  loadQueue: (items: AudioQueueItem[], startIndex: number, autoPlay?: boolean) => void;
  selectIndex: (index: number) => void;
  togglePlay: () => void;
  pause: () => void;
  stopAndClose: () => void;
  next: () => void;
  prev: () => void;
  seek: (seconds: number) => void;
  seekBy: (delta: number) => void;
  setVolume: (vol: number) => void;
  toggleMute: () => void;
  toggleShuffle: () => void;
  cycleRepeat: () => void;
  cycleSpeed: () => void;
  cycleLoudness: () => void;
  setLoudness: (mode: LoudnessMode) => void;
  setEqState: (updater: EqState | ((prev: EqState) => EqState)) => void;
  savePreset: (name: string) => void;
  deletePreset: (id: string) => void;
  setDspState: (next: DspState) => void;
  setVizMode: (mode: VisualizerMode) => void;
  refreshCurrentMeta: () => void;
}

const AudioPlayerContext = createContext<AudioPlayerContextValue | null>(null);

export function AudioPlayerProvider({ children }: { children: ReactNode }) {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const engineRef = useRef<AudioEngineGraph | null>(null);
  const initFailedRef = useRef(false);
  const posStateAtRef = useRef(0);
  const autoPlayOnLoadRef = useRef(false);

  const [queue, setQueue] = useState<AudioQueueItem[]>([]);
  const [activeIndex, setActiveIndex] = useState(-1);
  const [meta, setMeta] = useState<AudioMetadata | null>(null);
  const [coverNonce, setCoverNonce] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [volume, setVolumeState] = useState(1);
  const [muted, setMuted] = useState(false);
  const [shuffle, setShuffle] = useState(false);
  const [repeatMode, setRepeatMode] = useState<RepeatMode>('off');
  const [speedIdx, setSpeedIdx] = useState(1);
  const [eqState, setEqStateRaw] = useState<EqState>(() => loadEqState());
  const [customPresets, setCustomPresets] = useState<EqPreset[]>(() => loadCustomPresets());
  const [dspState, setDspStateRaw] = useState<DspState>(() => loadDspState());
  const [vizMode, setVizModeRaw] = useState<VisualizerMode>(() => loadVizMode());
  const [error, setError] = useState('');
  const [engineTick, setEngineTick] = useState(0);

  const eqRef = useRef(eqState);
  eqRef.current = eqState;
  const dspRef = useRef(dspState);
  dspRef.current = dspState;
  const volRef = useRef(volume);
  volRef.current = volume;
  const mutedRef = useRef(muted);
  mutedRef.current = muted;

  const currentTrack =
    activeIndex >= 0 && activeIndex < queue.length ? queue[activeIndex] : null;
  const coverUrl = currentTrack?.coverUrl
    ? `${currentTrack.coverUrl}${
        coverNonce > 0
          ? `${currentTrack.coverUrl.includes('?') ? '&' : '?'}cn=${coverNonce}`
          : ''
      }`
    : null;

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
    if (audioRef.current) audioRef.current.playbackRate = SPEEDS[speedIdx];
  }, [speedIdx]);

  useEffect(() => {
    if (audioRef.current) audioRef.current.loop = repeatMode === 'one';
  }, [repeatMode]);

  const fetchMeta = useCallback((track: AudioQueueItem | null) => {
    if (!track?.metaUrl) {
      setMeta(null);
      return;
    }
    const url = track.metaUrl;
    fetch(url, { credentials: 'same-origin' })
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (data && typeof data === 'object') setMeta(data as AudioMetadata);
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    setMeta(null);
    setError('');
    setCurrentTime(0);
    setDuration(0);
    const el = audioRef.current;
    if (!el || !currentTrack) return;
    fetchMeta(currentTrack);
    el.src = currentTrack.src;
    el.playbackRate = SPEEDS[speedIdx];
    el.load();
    if (autoPlayOnLoadRef.current) {
      autoPlayOnLoadRef.current = false;
      ensureEngine();
      el.play().catch((e) => setError(e?.message || 'Não foi possível reproduzir.'));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentTrack?.src, currentTrack?.key]);

  const refreshCurrentMeta = useCallback(() => {
    setCoverNonce((n) => n + 1);
    fetchMeta(currentTrack);
  }, [currentTrack, fetchMeta]);

  const next = useCallback(() => {
    if (!queue.length) return;
    if (shuffle && queue.length > 1) {
      let idx = activeIndex;
      for (let i = 0; i < 6 && idx === activeIndex; i++) {
        idx = Math.floor(Math.random() * queue.length);
      }
      autoPlayOnLoadRef.current = true;
      setActiveIndex(idx);
      return;
    }
    if (activeIndex < queue.length - 1) {
      autoPlayOnLoadRef.current = true;
      setActiveIndex(activeIndex + 1);
    } else if (repeatMode === 'all') {
      autoPlayOnLoadRef.current = true;
      setActiveIndex(0);
    }
  }, [queue.length, shuffle, activeIndex, repeatMode]);

  const prev = useCallback(() => {
    const el = audioRef.current;
    if (el && el.currentTime > 3) {
      el.currentTime = 0;
      setCurrentTime(0);
      return;
    }
    if (!queue.length) return;
    if (activeIndex > 0) {
      autoPlayOnLoadRef.current = true;
      setActiveIndex(activeIndex - 1);
    } else if (repeatMode === 'all') {
      autoPlayOnLoadRef.current = true;
      setActiveIndex(queue.length - 1);
    }
  }, [queue.length, activeIndex, repeatMode]);

  const loadQueue = useCallback(
    (items: AudioQueueItem[], startIndex: number, autoPlay = true) => {
      if (!items.length) return;
      const safeIdx = Math.max(0, Math.min(items.length - 1, startIndex));
      autoPlayOnLoadRef.current = autoPlay;
      setQueue(items);
      if (safeIdx === activeIndex && items[safeIdx]?.src === currentTrack?.src) {
        const el = audioRef.current;
        if (el && autoPlay) {
          ensureEngine();
          el.play().catch(() => {});
        }
      } else {
        setActiveIndex(safeIdx);
      }
    },
    [activeIndex, currentTrack?.src, ensureEngine]
  );

  const selectIndex = useCallback(
    (idx: number) => {
      if (idx < 0 || idx >= queue.length) return;
      autoPlayOnLoadRef.current = true;
      setActiveIndex(idx);
    },
    [queue.length]
  );

  const togglePlay = useCallback(() => {
    const el = audioRef.current;
    if (!el || !currentTrack) return;
    ensureEngine();
    if (el.paused) {
      el.play().catch((e) => setError(e?.message || 'Erro ao reproduzir áudio.'));
    } else {
      el.pause();
    }
  }, [currentTrack, ensureEngine]);

  const pause = useCallback(() => {
    audioRef.current?.pause();
  }, []);

  const stopAndClose = useCallback(() => {
    const el = audioRef.current;
    if (el) {
      el.pause();
      el.removeAttribute('src');
      el.load();
    }
    setPlaying(false);
    setQueue([]);
    setActiveIndex(-1);
    setMeta(null);
    setCurrentTime(0);
    setDuration(0);
  }, []);

  const seek = useCallback((seconds: number) => {
    const el = audioRef.current;
    if (!el) return;
    const clamped = Math.max(0, Math.min(el.duration || Infinity, seconds));
    el.currentTime = clamped;
    setCurrentTime(clamped);
  }, []);

  const seekBy = useCallback((delta: number) => {
    const el = audioRef.current;
    if (!el) return;
    const clamped = Math.max(0, Math.min(el.duration || Infinity, el.currentTime + delta));
    el.currentTime = clamped;
    setCurrentTime(clamped);
  }, []);

  // Media Session API for global background playback
  useEffect(() => {
    if (!currentTrack || typeof navigator === 'undefined' || !('mediaSession' in navigator)) return;
    const ms = navigator.mediaSession;
    try {
      const absArt = coverUrl ? new URL(coverUrl, window.location.origin).href : '';
      ms.metadata = new MediaMetadata({
        title: meta?.title?.trim() || currentTrack.title,
        artist: meta?.artist?.trim() || 'Termux Deck',
        album: meta?.album?.trim() || '',
        artwork: absArt ? [{ src: absArt, sizes: '500x500', type: 'image/jpeg' }] : [],
      });
    } catch {
      // ignore
    }
  }, [currentTrack, meta, coverUrl]);

  useEffect(() => {
    if (typeof navigator === 'undefined' || !('mediaSession' in navigator)) return;
    navigator.mediaSession.playbackState = playing ? 'playing' : 'paused';
  }, [playing]);

  useEffect(() => {
    if (!currentTrack || typeof navigator === 'undefined' || !('mediaSession' in navigator)) return;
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
    safe('previoustrack', prev);
    safe('nexttrack', next);
    safe('seekbackward', () => seekBy(-10));
    safe('seekforward', () => seekBy(10));
    safe('seekto', (d) => {
      if (typeof d.seekTime === 'number') seek(d.seekTime);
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
  }, [currentTrack, ensureEngine, prev, next, seekBy, seek]);

  useEffect(() => {
    return () => {
      if (engineRef.current) {
        engineRef.current.dispose();
        engineRef.current = null;
      }
    };
  }, []);

  void engineTick;

  return (
    <AudioPlayerContext.Provider
      value={{
        queue,
        activeIndex,
        currentTrack,
        meta,
        coverUrl,
        playing,
        currentTime,
        duration,
        volume,
        muted,
        shuffle,
        repeatMode,
        speed: SPEEDS[speedIdx],
        eqState,
        customPresets,
        dspState,
        vizMode,
        error,
        engine: engineRef.current,
        loadQueue,
        selectIndex,
        togglePlay,
        pause,
        stopAndClose,
        next,
        prev,
        seek,
        seekBy,
        setVolume: (vol: number) => {
          ensureEngine();
          setVolumeState(vol);
          setMuted(vol === 0);
        },
        toggleMute: () => {
          ensureEngine();
          setMuted((m) => !m);
        },
        toggleShuffle: () => setShuffle((s) => !s),
        cycleRepeat: () =>
          setRepeatMode((r) => (r === 'off' ? 'all' : r === 'all' ? 'one' : 'off')),
        cycleSpeed: () => setSpeedIdx((i) => (i + 1) % SPEEDS.length),
        cycleLoudness: () => {
          ensureEngine();
          setEqStateRaw((p) => ({
            ...p,
            loudness:
              p.loudness === 'off'
                ? 'auto'
                : p.loudness === 'auto'
                ? 'fixed_soft'
                : p.loudness === 'fixed_soft'
                ? 'fixed_strong'
                : 'off',
          }));
        },
        setLoudness: (mode: LoudnessMode) => {
          ensureEngine();
          setEqStateRaw((p) => ({ ...p, loudness: mode }));
        },
        setEqState: (updater) => {
          ensureEngine();
          setEqStateRaw(updater);
        },
        savePreset: (name: string) => {
          const nextList = saveCustomPreset(name, eqState.preamp, eqState.gains);
          setCustomPresets(nextList);
          const created = nextList[nextList.length - 1];
          if (created) setEqStateRaw((p) => ({ ...p, preset: created.id, enabled: true }));
        },
        deletePreset: (id: string) => {
          setCustomPresets(deleteCustomPreset(id));
          setEqStateRaw((p) => (p.preset === id ? { ...p, preset: 'custom' } : p));
        },
        setDspState: (nextState: DspState) => {
          ensureEngine();
          setDspStateRaw(nextState);
        },
        setVizMode: setVizModeRaw,
        refreshCurrentMeta,
      }}
    >
      <audio
        ref={audioRef}
        crossOrigin="anonymous"
        playsInline
        preload="auto"
        className="hidden"
        onPlay={() => {
          ensureEngine();
          setPlaying(true);
        }}
        onPause={() => setPlaying(false)}
        onEnded={() => {
          setPlaying(false);
          if (repeatMode === 'one') return;
          next();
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
          setDuration(e.currentTarget.duration || 0);
        }}
        onError={() => {
          if (currentTrack) {
            setError('Erro ao carregar áudio. Formato pode não ser suportado.');
          }
        }}
      />
      {children}
    </AudioPlayerContext.Provider>
  );
}

export function useAudioPlayer(): AudioPlayerContextValue {
  const ctx = useContext(AudioPlayerContext);
  if (!ctx) {
    throw new Error('useAudioPlayer must be used within AudioPlayerProvider');
  }
  return ctx;
}
