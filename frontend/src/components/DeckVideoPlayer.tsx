import {
  MouseEvent as ReactMouseEvent,
  PointerEvent as ReactPointerEvent,
  TouchEvent as ReactTouchEvent,
  useCallback,
  useEffect,
  useRef,
  useState,
} from 'react';
import {
  Loader2,
  Maximize,
  Minimize,
  Pause,
  PictureInPicture2,
  Play,
  RotateCcw,
  RotateCw,
  Volume2,
  VolumeX,
  ZoomIn,
} from 'lucide-react';
import {
  fetchVideoPreviewAsset,
  getCachedPreviewAsset,
  PreviewAsset,
  spriteFrameStyle,
} from './VideoHoverThumb';

interface Props {
  src: string;
  title?: string;
  previewUrl?: string | null;
  compatMode?: boolean;
  compatStart?: number;
  externalDuration?: number;
  onCompatSeek?: (seconds: number) => void;
  onError?: () => void;
  onTimeChange?: (seconds: number) => void;
}

const SPEEDS = [0.5, 0.75, 1, 1.25, 1.5, 2];
const VOL_KEY = 'termux_deck_player_vol';
const MUTE_KEY = 'termux_deck_player_muted';

function formatTime(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) return '0:00';
  const s = Math.floor(sec);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const rem = s % 60;
  if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
  return `${m}:${String(rem).padStart(2, '0')}`;
}

function loadSavedVolume(): number {
  try {
    const raw = Number(localStorage.getItem(VOL_KEY));
    if (Number.isFinite(raw) && raw >= 0 && raw <= 1) return raw;
  } catch {
    // ignore
  }
  return 1;
}

function loadSavedMuted(): boolean {
  try {
    return localStorage.getItem(MUTE_KEY) === '1';
  } catch {
    return false;
  }
}

export function DeckVideoPlayer({
  src,
  title,
  previewUrl,
  compatMode = false,
  compatStart = 0,
  externalDuration = 0,
  onCompatSeek,
  onError,
  onTimeChange,
}: Props) {
  const containerRef = useRef<HTMLDivElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const trackRef = useRef<HTMLDivElement>(null);
  const hideTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const skipFlashTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const zoomFlashTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastTapRef = useRef<{ time: number; side: 'left' | 'center' | 'right' } | null>(null);
  const tapTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastTouchTimeRef = useRef<number>(0);
  const touchStartPosRef = useRef<{ x: number; y: number } | null>(null);
  const pinchRef = useRef<{ startDist: number; startZoom: number } | null>(null);
  const panDragRef = useRef<{ startX: number; startY: number; origX: number; origY: number; moved: boolean } | null>(null);
  const wasPinchingRef = useRef(false);
  const zoomRef = useRef(1);
  const isTouchDeviceRef = useRef(false);
  const playAttemptedSrcRef = useRef<string | null>(null);
  const playingRef = useRef(false);
  const draggingRef = useRef(false);
  const speedOpenRef = useRef(false);
  const bufferingRef = useRef(false);
  const abortRef = useRef<AbortController | null>(null);
  const loadingRef = useRef(false);
  const mountedRef = useRef(true);

  const [playing, setPlaying] = useState(false);
  const [buffering, setBuffering] = useState(false);
  const [localTime, setLocalTime] = useState(0);
  const [localDuration, setLocalDuration] = useState(0);
  const [bufferedPct, setBufferedPct] = useState(0);
  const [volume, setVolume] = useState<number>(() => loadSavedVolume());
  const [muted, setMuted] = useState<boolean>(() => loadSavedMuted());
  const [autoplayMutedNotice, setAutoplayMutedNotice] = useState(false);
  const [speed, setSpeed] = useState(1);
  const [speedOpen, setSpeedOpen] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [hudVisible, setHudVisible] = useState(true);
  const [skipFlash, setSkipFlash] = useState<{ label: string; side: 'left' | 'right' } | null>(null);
  const [fitMode, setFitMode] = useState<'contain' | 'cover'>('contain');
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const [zoomFlash, setZoomFlash] = useState<string | null>(null);

  // Sprite preview state
  const [asset, setAsset] = useState<PreviewAsset | null>(() =>
    previewUrl ? getCachedPreviewAsset(previewUrl) ?? null : null
  );
  const [loadingAsset, setLoadingAsset] = useState(false);
  const [failedAsset, setFailedAsset] = useState(false);
  const [hoverPct, setHoverPct] = useState<number | null>(null);
  const [dragging, setDragging] = useState(false);

  const duration = compatMode ? externalDuration || 0 : localDuration || externalDuration || 0;
  const currentTime = compatMode ? compatStart + localTime : localTime;
  const pipSupported =
    typeof document !== 'undefined' && Boolean((document as Document & { pictureInPictureEnabled?: boolean }).pictureInPictureEnabled);

  const isRecentTouch = useCallback(() => Date.now() - lastTouchTimeRef.current < 800, []);

  // Mantém refs sincronizadas para callbacks de timer/toque sem closures obsoletas
  useEffect(() => {
    playingRef.current = playing;
  }, [playing]);
  useEffect(() => {
    draggingRef.current = dragging;
  }, [dragging]);
  useEffect(() => {
    speedOpenRef.current = speedOpen;
  }, [speedOpen]);
  useEffect(() => {
    bufferingRef.current = buffering;
  }, [buffering]);
  useEffect(() => {
    zoomRef.current = zoom;
  }, [zoom]);

  const flashZoom = useCallback((label: string) => {
    setZoomFlash(label);
    if (zoomFlashTimerRef.current) clearTimeout(zoomFlashTimerRef.current);
    zoomFlashTimerRef.current = setTimeout(() => setZoomFlash(null), 1200);
  }, []);

  const clampPan = useCallback((px: number, py: number, z: number) => {
    if (z <= 1.02) return { x: 0, y: 0 };
    const rect = containerRef.current?.getBoundingClientRect();
    const maxX = rect ? ((z - 1) / 2) * rect.width : 200;
    const maxY = rect ? ((z - 1) / 2) * rect.height : 150;
    return {
      x: Math.max(-maxX, Math.min(maxX, px)),
      y: Math.max(-maxY, Math.min(maxY, py)),
    };
  }, []);

  const cycleFitZoom = useCallback(() => {
    if (fitMode === 'contain' && zoom <= 1.05) {
      setFitMode('cover');
      setZoom(1);
      setPan({ x: 0, y: 0 });
      flashZoom('Preencher');
    } else if (fitMode === 'cover' && zoom < 1.2) {
      setFitMode('cover');
      setZoom(1.35);
      setPan({ x: 0, y: 0 });
      flashZoom('Zoom 1.35×');
    } else if (fitMode === 'cover' && zoom < 1.6) {
      setFitMode('cover');
      setZoom(1.75);
      setPan({ x: 0, y: 0 });
      flashZoom('Zoom 1.75×');
    } else {
      setFitMode('contain');
      setZoom(1);
      setPan({ x: 0, y: 0 });
      flashZoom('Ajustar');
    }
    revealHud(true);
  }, [fitMode, zoom, flashZoom]);

  const resetZoom = useCallback(() => {
    setFitMode('contain');
    setZoom(1);
    setPan({ x: 0, y: 0 });
    flashZoom('Ajustar');
  }, [flashZoom]);

  const clearHideTimer = useCallback(() => {
    if (hideTimerRef.current) {
      clearTimeout(hideTimerRef.current);
      hideTimerRef.current = null;
    }
  }, []);

  const revealHud = useCallback(
    (autoHide = true) => {
      setHudVisible(true);
      clearHideTimer();
      if (autoHide && playingRef.current && !draggingRef.current && !speedOpenRef.current && !bufferingRef.current) {
        const delay = isTouchDeviceRef.current ? 4500 : 2800;
        hideTimerRef.current = setTimeout(() => {
          if (playingRef.current && !draggingRef.current && !speedOpenRef.current && !bufferingRef.current) {
            setHudVisible(false);
          }
        }, delay);
      }
    },
    [clearHideTimer]
  );

  useEffect(() => {
    if (!playing || dragging || buffering || speedOpen) {
      clearHideTimer();
      setHudVisible(true);
      return;
    }
    const delay = isTouchDeviceRef.current ? 4500 : 2800;
    hideTimerRef.current = setTimeout(() => {
      if (playingRef.current && !draggingRef.current && !speedOpenRef.current && !bufferingRef.current) {
        setHudVisible(false);
      }
    }, delay);
    return clearHideTimer;
  }, [playing, dragging, buffering, speedOpen, clearHideTimer]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      clearHideTimer();
      if (skipFlashTimerRef.current) clearTimeout(skipFlashTimerRef.current);
      if (zoomFlashTimerRef.current) clearTimeout(zoomFlashTimerRef.current);
      if (tapTimerRef.current) clearTimeout(tapTimerRef.current);
      if (abortRef.current) {
        abortRef.current.abort();
        abortRef.current = null;
      }
      const v = videoRef.current;
      if (v) {
        try {
          v.pause();
          v.removeAttribute('src');
          v.load();
        } catch {
          // ignore
        }
      }
    };
  }, [clearHideTimer]);

  // Reset timeline/error states when switching source
  useEffect(() => {
    playAttemptedSrcRef.current = null;
    setLocalTime(0);
    if (!compatMode) setLocalDuration(0);
    setBufferedPct(0);
    setBuffering(true);
    setSpeedOpen(false);
    setAutoplayMutedNotice(false);
    setZoom(1);
    setPan({ x: 0, y: 0 });
    setHudVisible(true);
  }, [src, compatMode]);

  const tryAutoPlay = useCallback(
    (v: HTMLVideoElement) => {
      if (playAttemptedSrcRef.current === src) return;
      playAttemptedSrcRef.current = src;
      v.volume = volume;
      v.muted = muted;
      v.playbackRate = speed;
      const p = v.play();
      if (p && typeof p.catch === 'function') {
        p.catch((err: unknown) => {
          const name = (err as { name?: string } | null)?.name;
          if (name === 'NotAllowedError' && !v.muted) {
            // Navegadores mobile/desktop bloqueiam autoplay com som sem gesto direto
            v.muted = true;
            setMuted(true);
            setAutoplayMutedNotice(true);
            v.play().catch(() => {});
          }
        });
      }
    },
    [src, volume, muted, speed]
  );

  // Reset sprite cache reference when previewUrl changes
  useEffect(() => {
    if (abortRef.current) {
      abortRef.current.abort();
      abortRef.current = null;
    }
    loadingRef.current = false;
    setLoadingAsset(false);
    setFailedAsset(false);
    setHoverPct(null);
    setDragging(false);
    setAsset(previewUrl ? getCachedPreviewAsset(previewUrl) ?? null : null);
  }, [previewUrl]);

  // Sync volume/muted/speed with <video>
  useEffect(() => {
    const v = videoRef.current;
    if (!v) return;
    v.volume = volume;
    v.muted = muted;
    try {
      localStorage.setItem(VOL_KEY, String(volume));
      localStorage.setItem(MUTE_KEY, muted ? '1' : '0');
    } catch {
      // ignore
    }
  }, [volume, muted]);

  useEffect(() => {
    if (videoRef.current) {
      videoRef.current.playbackRate = speed;
    }
  }, [speed, src]);

  // Fullscreen state listener
  useEffect(() => {
    const onFs = () => {
      const doc = document as Document & { webkitFullscreenElement?: Element | null };
      const active = doc.fullscreenElement || doc.webkitFullscreenElement;
      setIsFullscreen(Boolean(active && active === containerRef.current));
    };
    document.addEventListener('fullscreenchange', onFs);
    document.addEventListener('webkitfullscreenchange', onFs);
    return () => {
      document.removeEventListener('fullscreenchange', onFs);
      document.removeEventListener('webkitfullscreenchange', onFs);
    };
  }, []);

  const ensurePreviewLoaded = useCallback(() => {
    if (!previewUrl || asset || loadingRef.current || failedAsset) return;
    const cached = getCachedPreviewAsset(previewUrl);
    if (cached) {
      setAsset(cached);
      return;
    }
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    loadingRef.current = true;
    setLoadingAsset(true);
    fetchVideoPreviewAsset(previewUrl, ctrl.signal)
      .then((loaded) => {
        if (ctrl.signal.aborted || !mountedRef.current) return;
        setAsset(loaded);
      })
      .catch(() => {
        if (ctrl.signal.aborted || !mountedRef.current) return;
        setFailedAsset(true);
      })
      .finally(() => {
        if (abortRef.current === ctrl) abortRef.current = null;
        loadingRef.current = false;
        if (mountedRef.current) setLoadingAsset(false);
      });
  }, [previewUrl, asset, failedAsset]);

  const togglePlay = useCallback(() => {
    const v = videoRef.current;
    if (!v) return;
    if (v.paused) {
      playAttemptedSrcRef.current = src;
      v.play().catch(() => {});
    } else {
      v.pause();
    }
    revealHud(true);
  }, [revealHud, src]);

  const toggleMute = useCallback(() => {
    const v = videoRef.current;
    const currentlyMuted = muted || volume === 0;
    const nextMuted = !currentlyMuted;
    const nextVol = !nextMuted && volume === 0 ? 0.8 : volume;
    if (v) {
      // Aplica de forma síncrona dentro do gesto do usuário (exigido por navegadores mobile)
      v.volume = nextVol;
      v.muted = nextMuted;
    }
    setVolume(nextVol);
    setMuted(nextMuted);
    if (!nextMuted) setAutoplayMutedNotice(false);
    revealHud(true);
  }, [muted, volume, revealHud]);

  const handleVolumeChange = useCallback(
    (val: number) => {
      const clamped = Math.max(0, Math.min(1, val));
      const nextMuted = clamped === 0;
      const v = videoRef.current;
      if (v) {
        v.volume = clamped;
        v.muted = nextMuted;
      }
      setVolume(clamped);
      setMuted(nextMuted);
      if (clamped > 0) setAutoplayMutedNotice(false);
      revealHud(true);
    },
    [revealHud]
  );

  const handleUnmutePill = useCallback(() => {
    const nextVol = volume > 0 ? volume : 0.8;
    const v = videoRef.current;
    if (v) {
      v.volume = nextVol;
      v.muted = false;
    }
    setVolume(nextVol);
    setMuted(false);
    setAutoplayMutedNotice(false);
    revealHud(true);
  }, [volume, revealHud]);

  const seekTo = useCallback(
    (targetSec: number) => {
      const maxD = duration > 0 ? duration : Number.MAX_SAFE_INTEGER;
      const clamped = Math.max(0, Math.min(maxD, targetSec));
      if (compatMode && onCompatSeek) {
        onCompatSeek(Math.floor(clamped));
        setLocalTime(0);
      } else if (videoRef.current) {
        videoRef.current.currentTime = clamped;
        setLocalTime(clamped);
      }
      onTimeChange?.(clamped);
      revealHud(true);
    },
    [compatMode, duration, onCompatSeek, onTimeChange, revealHud]
  );

  const flashSkip = useCallback((delta: number) => {
    setSkipFlash({
      label: `${delta > 0 ? '+' : ''}${delta}s`,
      side: delta < 0 ? 'left' : 'right',
    });
    if (skipFlashTimerRef.current) clearTimeout(skipFlashTimerRef.current);
    skipFlashTimerRef.current = setTimeout(() => setSkipFlash(null), 650);
  }, []);

  const skipBy = useCallback(
    (delta: number) => {
      seekTo(currentTime + delta);
      flashSkip(delta);
    },
    [currentTime, seekTo, flashSkip]
  );

  const toggleFullscreen = useCallback(() => {
    const el = containerRef.current as (HTMLDivElement & { webkitRequestFullscreen?: () => Promise<void> }) | null;
    const vid = videoRef.current as (HTMLVideoElement & { webkitEnterFullscreen?: () => void }) | null;
    const doc = document as Document & {
      webkitFullscreenElement?: Element | null;
      webkitExitFullscreen?: () => Promise<void>;
    };
    const active = doc.fullscreenElement || doc.webkitFullscreenElement;
    if (active) {
      if (doc.exitFullscreen) doc.exitFullscreen().catch(() => {});
      else if (doc.webkitExitFullscreen) doc.webkitExitFullscreen().catch?.(() => {});
      return;
    }
    if (el?.requestFullscreen) {
      el.requestFullscreen().catch(() => {
        vid?.webkitEnterFullscreen?.();
      });
    } else if (el?.webkitRequestFullscreen) {
      el.webkitRequestFullscreen().catch?.(() => {
        vid?.webkitEnterFullscreen?.();
      });
    } else {
      vid?.webkitEnterFullscreen?.();
    }
  }, []);

  const togglePiP = useCallback(async () => {
    const v = videoRef.current as (HTMLVideoElement & { requestPictureInPicture?: () => Promise<void> }) | null;
    const doc = document as Document & {
      pictureInPictureElement?: Element | null;
      exitPictureInPicture?: () => Promise<void>;
    };
    if (!v) return;
    try {
      if (doc.pictureInPictureElement) {
        await doc.exitPictureInPicture?.();
      } else {
        await v.requestPictureInPicture?.();
      }
    } catch {
      // ignore
    }
  }, []);

  // Atalhos de teclado dedicados ao player
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = (document.activeElement?.tagName || '').toLowerCase();
      if (tag === 'input' || tag === 'textarea' || tag === 'select') return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;

      const k = e.key.toLowerCase();
      if (e.key === ' ' || k === 'k') {
        e.preventDefault();
        togglePlay();
      } else if (k === 'm') {
        e.preventDefault();
        toggleMute();
      } else if (k === 'f') {
        e.preventDefault();
        toggleFullscreen();
      } else if (k === 'z') {
        e.preventDefault();
        cycleFitZoom();
      } else if (k === 'j' || (e.key === 'ArrowLeft' && !e.shiftKey)) {
        e.preventDefault();
        skipBy(-10);
      } else if (k === 'l' || (e.key === 'ArrowRight' && !e.shiftKey)) {
        e.preventDefault();
        skipBy(10);
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        handleVolumeChange(Math.round((volume + 0.1) * 10) / 10);
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        handleVolumeChange(Math.round((volume - 0.1) * 10) / 10);
      } else if (duration > 0 && k >= '0' && k <= '9') {
        e.preventDefault();
        seekTo((Number(k) / 10) * duration);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [togglePlay, toggleMute, handleVolumeChange, volume, toggleFullscreen, cycleFitZoom, skipBy, seekTo, duration]);

  const handleVideoClick = (e: ReactMouseEvent<HTMLVideoElement>) => {
    // Ignora cliques sintéticos gerados após toque em navegadores mobile
    if (isRecentTouch() || (e.nativeEvent as PointerEvent).pointerType === 'touch') return;
    togglePlay();
  };

  const handleVideoDoubleClick = () => {
    if (isRecentTouch()) return;
    toggleFullscreen();
  };

  const handleVideoTouchStart = (e: ReactTouchEvent<HTMLVideoElement>) => {
    isTouchDeviceRef.current = true;
    lastTouchTimeRef.current = Date.now();
    if (e.touches.length === 2) {
      if (tapTimerRef.current) {
        clearTimeout(tapTimerRef.current);
        tapTimerRef.current = null;
      }
      lastTapRef.current = null;
      wasPinchingRef.current = true;
      panDragRef.current = null;
      const t1 = e.touches[0];
      const t2 = e.touches[1];
      const dist = Math.hypot(t1.clientX - t2.clientX, t1.clientY - t2.clientY);
      pinchRef.current = { startDist: Math.max(10, dist), startZoom: zoomRef.current };
      return;
    }
    const touch = e.touches[0];
    touchStartPosRef.current = touch ? { x: touch.clientX, y: touch.clientY } : null;
    if (touch && zoomRef.current > 1.02) {
      panDragRef.current = {
        startX: touch.clientX,
        startY: touch.clientY,
        origX: pan.x,
        origY: pan.y,
        moved: false,
      };
    } else {
      panDragRef.current = null;
    }
  };

  const handleVideoTouchMove = (e: ReactTouchEvent<HTMLVideoElement>) => {
    lastTouchTimeRef.current = Date.now();
    if (e.touches.length === 2 && pinchRef.current) {
      const t1 = e.touches[0];
      const t2 = e.touches[1];
      const dist = Math.hypot(t1.clientX - t2.clientX, t1.clientY - t2.clientY);
      const raw = pinchRef.current.startZoom * (dist / pinchRef.current.startDist);
      const nextZoom = Number.isFinite(raw) ? Math.max(1, raw) : 1;
      if (nextZoom < 1.04) {
        setZoom(1);
        setPan({ x: 0, y: 0 });
        flashZoom('1.0×');
      } else {
        setZoom(nextZoom);
        setPan((prev) => clampPan(prev.x, prev.y, nextZoom));
        flashZoom(`${nextZoom.toFixed(2)}×`);
      }
      return;
    }
    if (e.touches.length === 1 && panDragRef.current && zoomRef.current > 1.02) {
      const touch = e.touches[0];
      const dx = touch.clientX - panDragRef.current.startX;
      const dy = touch.clientY - panDragRef.current.startY;
      if (Math.hypot(dx, dy) > 4) {
        panDragRef.current.moved = true;
        setPan(clampPan(panDragRef.current.origX + dx, panDragRef.current.origY + dy, zoomRef.current));
      }
    }
  };

  const handleVideoTouchEnd = (e: ReactTouchEvent<HTMLVideoElement>) => {
    e.stopPropagation();
    lastTouchTimeRef.current = Date.now();
    if (wasPinchingRef.current) {
      if (e.touches.length === 0) {
        pinchRef.current = null;
        wasPinchingRef.current = false;
      }
      touchStartPosRef.current = null;
      return;
    }
    if (panDragRef.current?.moved) {
      panDragRef.current = null;
      touchStartPosRef.current = null;
      return;
    }
    panDragRef.current = null;
    const targetEl = e.target as HTMLElement | null;
    if (targetEl?.closest('[data-hud="true"], button, input')) {
      touchStartPosRef.current = null;
      return;
    }
    const touch = e.changedTouches[0];
    if (!touch) return;

    const start = touchStartPosRef.current;
    touchStartPosRef.current = null;
    if (start) {
      const dx = Math.abs(touch.clientX - start.x);
      const dy = Math.abs(touch.clientY - start.y);
      if (dx > 16 || dy > 16) return; // Ignora arraste/scroll
    }

    const rect = e.currentTarget.getBoundingClientRect();
    const relX = rect.width > 0 ? (touch.clientX - rect.left) / rect.width : 0.5;
    const side: 'left' | 'center' | 'right' = relX < 0.35 ? 'left' : relX > 0.65 ? 'right' : 'center';
    const now = Date.now();
    const prev = lastTapRef.current;

    if (prev && now - prev.time < 280 && prev.side === side) {
      if (tapTimerRef.current) {
        clearTimeout(tapTimerRef.current);
        tapTimerRef.current = null;
      }
      lastTapRef.current = null;
      if (side === 'left') skipBy(-10);
      else if (side === 'right') skipBy(10);
      else toggleFullscreen();
      return;
    }

    lastTapRef.current = { time: now, side };
    if (tapTimerRef.current) clearTimeout(tapTimerRef.current);
    tapTimerRef.current = setTimeout(() => {
      tapTimerRef.current = null;
      lastTapRef.current = null;
      setHudVisible((vis) => {
        const next = !vis;
        clearHideTimer();
        if (next) {
          if (playingRef.current && !draggingRef.current && !speedOpenRef.current && !bufferingRef.current) {
            hideTimerRef.current = setTimeout(() => {
              if (playingRef.current && !draggingRef.current && !speedOpenRef.current && !bufferingRef.current) {
                setHudVisible(false);
              }
            }, 4500);
          }
        } else {
          setSpeedOpen(false);
        }
        return next;
      });
    }, 260);
  };

  // Timeline handlers
  const pctFromClientX = (clientX: number): number => {
    const el = trackRef.current;
    if (!el) return 0;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0) return 0;
    return Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
  };

  const handleTrackPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    e.stopPropagation();
    ensurePreviewLoaded();
    setHoverPct(pctFromClientX(e.clientX));
    revealHud(true);
  };

  const handleTrackPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    e.stopPropagation();
    ensurePreviewLoaded();
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // ignore
    }
    setDragging(true);
    setHoverPct(pctFromClientX(e.clientX));
    revealHud(false);
  };

  const handleTrackPointerUp = (e: ReactPointerEvent<HTMLDivElement>) => {
    e.stopPropagation();
    if (!dragging) return;
    const pct = pctFromClientX(e.clientX);
    setDragging(false);
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      // ignore
    }
    if (duration > 0) {
      seekTo(pct * duration);
    }
    if (e.pointerType !== 'mouse') {
      setHoverPct(null);
    }
  };

  const handleTrackPointerLeave = () => {
    if (!dragging) setHoverPct(null);
  };

  const safeDur = duration > 0 ? duration : 0.1;
  const displayPct =
    hoverPct !== null && dragging
      ? hoverPct
      : duration > 0
      ? Math.max(0, Math.min(1, currentTime / safeDur))
      : 0;
  const hoverSec = hoverPct !== null && duration > 0 ? hoverPct * duration : 0;

  let frameIdx = 0;
  if (asset && asset.frames > 1 && hoverPct !== null) {
    const norm = Math.max(0, Math.min(1, (hoverPct - 0.04) / 0.92));
    frameIdx = Math.round(norm * (asset.frames - 1));
  }

  const tipW = isFullscreen ? 208 : 160;
  const tipH = isFullscreen ? 156 : 120;
  const halfClamp = Math.round(tipW / 2) + 8;
  const tooltipLeft =
    hoverPct !== null
      ? `clamp(${halfClamp}px, ${(hoverPct * 100).toFixed(2)}%, calc(100% - ${halfClamp}px))`
      : '50%';

  return (
    <div
      ref={containerRef}
      data-deck-player="true"
      onMouseMove={() => {
        if (isRecentTouch()) return;
        revealHud(true);
      }}
      onMouseLeave={() => {
        if (isRecentTouch()) return;
        if (playingRef.current && !draggingRef.current && !speedOpenRef.current) {
          setHudVisible(false);
        }
      }}
      onTouchStart={(e) => {
        isTouchDeviceRef.current = true;
        lastTouchTimeRef.current = Date.now();
        e.stopPropagation();
      }}
      onTouchEnd={(e) => {
        lastTouchTimeRef.current = Date.now();
        e.stopPropagation();
      }}
      className={`relative w-full overflow-hidden bg-black select-none ${
        isFullscreen ? 'h-full w-full flex items-center justify-center rounded-none' : 'max-w-4xl rounded-xl border border-white/[0.08]'
      } ${!hudVisible && playing ? 'cursor-none' : ''}`}
    >
      <video
        ref={videoRef}
        src={src}
        playsInline
        preload="metadata"
        onClick={handleVideoClick}
        onDoubleClick={handleVideoDoubleClick}
        onTouchStart={handleVideoTouchStart}
        onTouchMove={handleVideoTouchMove}
        onTouchEnd={handleVideoTouchEnd}
        style={{
          transform:
            zoom > 1.005
              ? `translate3d(${pan.x.toFixed(1)}px, ${pan.y.toFixed(1)}px, 0) scale(${zoom.toFixed(3)})`
              : undefined,
          transformOrigin: 'center center',
          willChange: zoom > 1.005 ? 'transform' : undefined,
        }}
        className={`w-full bg-black outline-none ${
          fitMode === 'cover' ? 'object-cover' : 'object-contain'
        } ${isFullscreen ? 'h-full' : 'max-h-[72vh]'}`}
        onPlay={() => setPlaying(true)}
        onPause={() => {
          setPlaying(false);
          setHudVisible(true);
        }}
        onWaiting={() => setBuffering(true)}
        onSeeking={() => setBuffering(true)}
        onCanPlay={(e) => {
          setBuffering(false);
          tryAutoPlay(e.currentTarget);
        }}
        onPlaying={() => setBuffering(false)}
        onLoadedMetadata={(e) => {
          setBuffering(false);
          if (!compatMode && Number.isFinite(e.currentTarget.duration)) {
            setLocalDuration(e.currentTarget.duration);
          }
          e.currentTarget.volume = volume;
          e.currentTarget.muted = muted;
          e.currentTarget.playbackRate = speed;
          tryAutoPlay(e.currentTarget);
        }}
        onDurationChange={(e) => {
          if (!compatMode && Number.isFinite(e.currentTarget.duration)) {
            setLocalDuration(e.currentTarget.duration);
          }
        }}
        onProgress={(e) => {
          const v = e.currentTarget;
          if (!compatMode && v.duration > 0 && v.buffered.length > 0) {
            const end = v.buffered.end(v.buffered.length - 1);
            setBufferedPct(Math.max(0, Math.min(100, (end / v.duration) * 100)));
          }
        }}
        onTimeUpdate={(e) => {
          const t = e.currentTarget.currentTime || 0;
          setLocalTime(t);
          onTimeChange?.(compatMode ? compatStart + t : t);
        }}
        onError={() => {
          setBuffering(false);
          onError?.();
        }}
      />

      {/* Barra superior (título em tela cheia / modo compatível) */}
      {(title || compatMode) && (
        <div
          data-hud="true"
          className={`pointer-events-none absolute inset-x-0 top-0 bg-gradient-to-b from-black/80 via-black/35 to-transparent px-4 pt-3 pb-8 transition-opacity duration-200 ${
            hudVisible ? 'opacity-100' : 'opacity-0'
          }`}
        >
          <div className="flex items-center gap-2 min-w-0">
            {isFullscreen && title && (
              <span className="truncate text-sm font-medium text-white drop-shadow">{title}</span>
            )}
            {compatMode && (
              <span className="shrink-0 rounded-full border border-emerald-400/40 bg-emerald-500/20 px-2 py-0.5 text-[10px] font-medium text-emerald-200">
                Compatível
              </span>
            )}
          </div>
        </div>
      )}

      {/* Aviso rápido de ajuste / zoom */}
      {zoomFlash && (
        <div className="pointer-events-none absolute left-1/2 top-12 z-20 -translate-x-1/2 rounded-full border border-white/20 bg-black/75 px-3 py-1 font-mono text-xs font-medium text-white backdrop-blur-sm shadow-lg">
          {zoomFlash}
        </div>
      )}

      {/* Aviso quando autoplay começou mudo por política do navegador */}
      {autoplayMutedNotice && (muted || volume === 0) && (
        <button
          type="button"
          data-hud="true"
          onTouchStart={(e) => {
            lastTouchTimeRef.current = Date.now();
            e.stopPropagation();
          }}
          onTouchEnd={(e) => {
            lastTouchTimeRef.current = Date.now();
            e.stopPropagation();
          }}
          onClick={(e) => {
            e.stopPropagation();
            handleUnmutePill();
          }}
          className="absolute left-1/2 top-3 z-20 inline-flex -translate-x-1/2 items-center gap-1.5 rounded-full border border-white/25 bg-black/80 px-3.5 py-1.5 text-xs font-medium text-white shadow-lg backdrop-blur-md transition hover:bg-emerald-500 hover:text-zinc-950 active:scale-95"
        >
          <VolumeX className="h-3.5 w-3.5" />
          <span>Toque para ativar o som</span>
        </button>
      )}

      {/* Spinner central / Play / Flash ±10s */}
      {buffering && (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
          <div className="flex h-12 w-12 items-center justify-center rounded-full bg-black/55 backdrop-blur-sm">
            <Loader2 className="h-6 w-6 animate-spin text-emerald-400" />
          </div>
        </div>
      )}

      {!buffering && (!playing || (isTouchDeviceRef.current && hudVisible)) && (
        <button
          type="button"
          data-hud="true"
          onTouchStart={(e) => {
            lastTouchTimeRef.current = Date.now();
            e.stopPropagation();
          }}
          onTouchEnd={(e) => {
            lastTouchTimeRef.current = Date.now();
            e.stopPropagation();
          }}
          onClick={(e) => {
            e.stopPropagation();
            togglePlay();
            revealHud(true);
          }}
          aria-label={playing ? 'Pausar' : 'Reproduzir'}
          className={`absolute inset-0 m-auto flex h-16 w-16 items-center justify-center rounded-full border border-white/25 text-white backdrop-blur-sm transition hover:scale-105 hover:bg-emerald-500/80 active:scale-95 ${
            playing ? 'bg-black/45' : 'bg-black/60'
          }`}
        >
          {playing ? (
            <Pause className="h-7 w-7 fill-current" />
          ) : (
            <Play className="h-7 w-7 fill-current ml-1" />
          )}
        </button>
      )}

      {skipFlash && (
        <div
          className={`pointer-events-none absolute top-1/2 -translate-y-1/2 rounded-full border border-white/20 bg-black/70 px-4 py-2 font-mono text-sm font-semibold text-white backdrop-blur-sm ${
            skipFlash.side === 'left' ? 'left-8' : 'right-8'
          }`}
        >
          {skipFlash.label}
        </div>
      )}

      {/* HUD inferior: timeline com prévia flutuante + controles */}
      <div
        data-hud="true"
        onClick={(e) => {
          e.stopPropagation();
          revealHud(true);
        }}
        onTouchStart={(e) => {
          lastTouchTimeRef.current = Date.now();
          e.stopPropagation();
          revealHud(true);
        }}
        onTouchEnd={(e) => {
          lastTouchTimeRef.current = Date.now();
          e.stopPropagation();
        }}
        className={`absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/95 via-black/65 to-transparent px-3 pt-10 pb-2.5 sm:px-4 sm:pb-3 transition-opacity duration-200 ${
          hudVisible ? 'opacity-100 pointer-events-auto' : 'opacity-0 pointer-events-none'
        }`}
      >
        {/* Linha do tempo com preview estilo YouTube (funciona igual em tela cheia!) */}
        {duration > 0 && (
          <div
            ref={trackRef}
            role="slider"
            aria-label="Linha do tempo"
            aria-valuemin={0}
            aria-valuemax={Math.floor(duration)}
            aria-valuenow={Math.floor(currentTime)}
            tabIndex={0}
            onPointerMove={handleTrackPointerMove}
            onPointerDown={handleTrackPointerDown}
            onPointerUp={handleTrackPointerUp}
            onPointerCancel={handleTrackPointerUp}
            onPointerLeave={handleTrackPointerLeave}
            className="relative mb-1.5 flex h-6 items-center cursor-pointer touch-none group/bar"
          >
            {hoverPct !== null && (
              <div
                className="pointer-events-none absolute bottom-7 z-30 flex -translate-x-1/2 flex-col items-center gap-1"
                style={{ left: tooltipLeft }}
              >
                {previewUrl && !failedAsset && (
                  <div
                    className="relative overflow-hidden rounded-lg border border-white/30 bg-black shadow-2xl flex items-center justify-center"
                    style={{ width: `${tipW}px`, height: `${tipH}px` }}
                  >
                    {asset ? (
                      <div
                        className="h-full w-full bg-no-repeat"
                        style={spriteFrameStyle(asset.objectUrl, frameIdx, asset.cols, asset.rows)}
                      />
                    ) : loadingAsset ? (
                      <Loader2 className="h-5 w-5 animate-spin text-emerald-300" />
                    ) : null}
                  </div>
                )}
                <span className="rounded-md border border-white/20 bg-black/90 px-2 py-0.5 font-mono text-[11px] font-medium text-white shadow-lg">
                  {formatTime(hoverSec)}
                </span>
              </div>
            )}

            <div className="relative h-1.5 w-full rounded-full bg-white/25 transition-all group-hover/bar:h-2">
              {!compatMode && bufferedPct > 0 && (
                <div
                  className="absolute inset-y-0 left-0 rounded-full bg-white/35"
                  style={{ width: `${bufferedPct}%` }}
                />
              )}
              {hoverPct !== null && (
                <div
                  className="absolute inset-y-0 left-0 rounded-full bg-white/30"
                  style={{ width: `${hoverPct * 100}%` }}
                />
              )}
              <div
                className="absolute inset-y-0 left-0 rounded-full bg-emerald-400"
                style={{ width: `${displayPct * 100}%` }}
              />
              <div
                className={`absolute top-1/2 h-3.5 w-3.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-emerald-300 shadow-md ring-2 ring-black/60 transition-transform ${
                  dragging ? 'scale-125' : 'scale-90 group-hover/bar:scale-110'
                }`}
                style={{ left: `${displayPct * 100}%` }}
              />
            </div>
          </div>
        )}

        {/* Botões de controle */}
        <div className="flex items-center justify-between gap-2 text-white">
          <div className="flex items-center gap-1 sm:gap-2 min-w-0">
            <button
              type="button"
              onClick={togglePlay}
              aria-label={playing ? 'Pausar' : 'Reproduzir'}
              className="rounded-lg p-1.5 hover:bg-white/15 active:scale-95"
            >
              {playing ? <Pause className="h-4 w-4 sm:h-5 sm:w-5 fill-current" /> : <Play className="h-4 w-4 sm:h-5 sm:w-5 fill-current" />}
            </button>
            <button
              type="button"
              onClick={() => skipBy(-10)}
              aria-label="Voltar 10 segundos"
              title="Voltar 10s (J / ←)"
              className="hidden sm:inline-flex rounded-lg p-1.5 hover:bg-white/15 active:scale-95"
            >
              <RotateCcw className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={() => skipBy(10)}
              aria-label="Avançar 10 segundos"
              title="Avançar 10s (L / →)"
              className="hidden sm:inline-flex rounded-lg p-1.5 hover:bg-white/15 active:scale-95"
            >
              <RotateCw className="h-4 w-4" />
            </button>

            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={toggleMute}
                aria-label={muted || volume === 0 ? 'Ativar som' : 'Silenciar'}
                title="Silenciar (M)"
                className="rounded-lg p-1.5 hover:bg-white/15 active:scale-95"
              >
                {muted || volume === 0 ? <VolumeX className="h-4 w-4" /> : <Volume2 className="h-4 w-4" />}
              </button>
              <input
                type="range"
                min={0}
                max={1}
                step={0.05}
                value={muted ? 0 : volume}
                onChange={(e) => handleVolumeChange(Number(e.target.value))}
                aria-label="Volume"
                className="w-14 sm:w-20 accent-emerald-400 cursor-pointer touch-none"
              />
            </div>

            <span className="ml-1 truncate font-mono text-[11px] sm:text-xs text-zinc-200">
              {formatTime(dragging && hoverPct !== null ? hoverSec : currentTime)}
              {duration > 0 ? ` / ${formatTime(duration)}` : ''}
            </span>
          </div>

          <div className="flex items-center gap-1 shrink-0">
            {/* Ajuste / Zoom (Fill / 18:9 / 20:9) */}
            {(zoom > 1.05 || fitMode === 'cover') && (
              <button
                type="button"
                onClick={resetZoom}
                title="Voltar ao ajuste original (1×)"
                className="rounded-lg px-1.5 py-1 font-mono text-[10px] font-medium text-emerald-300 hover:bg-white/15 active:scale-95"
              >
                1×
              </button>
            )}
            <button
              type="button"
              onClick={cycleFitZoom}
              aria-label="Ajuste de tela e zoom"
              title="Ajustar / Preencher tela / Zoom (Z)"
              className={`inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] font-medium hover:bg-white/15 active:scale-95 ${
                fitMode === 'cover' || zoom > 1.05 ? 'text-emerald-300' : 'text-white'
              }`}
            >
              <ZoomIn className="h-3.5 w-3.5" />
              <span className="hidden sm:inline font-mono text-[10px]">
                {zoom > 1.05 ? `${zoom.toFixed(1)}×` : fitMode === 'cover' ? 'Fill' : 'Fit'}
              </span>
            </button>

            {/* Velocidade */}
            <div className="relative">
              <button
                type="button"
                onClick={() => setSpeedOpen((o) => !o)}
                title="Velocidade de reprodução"
                className="rounded-lg px-2 py-1 font-mono text-[11px] font-medium hover:bg-white/15 active:scale-95"
              >
                {speed}×
              </button>
              {speedOpen && (
                <div className="absolute bottom-9 right-0 z-30 flex flex-col rounded-xl border border-white/15 bg-[#0C0F16]/95 p-1 shadow-2xl backdrop-blur-md">
                  {SPEEDS.map((sp) => (
                    <button
                      key={sp}
                      type="button"
                      onClick={() => {
                        setSpeed(sp);
                        setSpeedOpen(false);
                      }}
                      className={`rounded-lg px-3 py-1 text-left font-mono text-xs transition ${
                        speed === sp
                          ? 'bg-emerald-500/20 text-emerald-300'
                          : 'text-zinc-200 hover:bg-white/10'
                      }`}
                    >
                      {sp}×
                    </button>
                  ))}
                </div>
              )}
            </div>

            {pipSupported && (
              <button
                type="button"
                onClick={togglePiP}
                aria-label="Picture-in-Picture"
                title="Picture-in-Picture"
                className="hidden sm:inline-flex rounded-lg p-1.5 hover:bg-white/15 active:scale-95"
              >
                <PictureInPicture2 className="h-4 w-4" />
              </button>
            )}

            <button
              type="button"
              onClick={toggleFullscreen}
              aria-label={isFullscreen ? 'Sair da tela cheia' : 'Tela cheia'}
              title={isFullscreen ? 'Sair da tela cheia (F)' : 'Tela cheia (F)'}
              className="rounded-lg p-1.5 hover:bg-white/15 active:scale-95"
            >
              {isFullscreen ? <Minimize className="h-4 w-4 sm:h-5 sm:w-5" /> : <Maximize className="h-4 w-4 sm:h-5 sm:w-5" />}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
