import { KeyboardEvent, MouseEvent, ReactNode, TouchEvent, useCallback, useEffect, useId, useRef, useState } from 'react';
import { Loader2, Play, Square } from 'lucide-react';

interface Props {
  posterUrl: string;
  previewUrl: string;
  alt: string;
  frames?: number;
  fallback: ReactNode;
  sizeLabel?: string;
}

const _TILE_WIDTH = 240;
const _loadedFrames = new Map<string, number>();
const _failedUrls = new Set<string>();
const _pendingCallbacks = new Map<string, Array<(frameCount: number | null) => void>>();

// Coordenador global: apenas 1 prévia de vídeo ativa por vez em toda a interface
let _activeId: string | null = null;
const _listeners = new Set<(activeId: string | null) => void>();

function _setActivePreview(id: string | null) {
  if (_activeId === id) return;
  _activeId = id;
  for (const listener of _listeners) listener(_activeId);
}

function _loadStripOnDemand(url: string, cb: (frameCount: number | null) => void) {
  const cached = _loadedFrames.get(url);
  if (cached !== undefined) {
    cb(cached);
    return;
  }
  if (_failedUrls.has(url)) {
    cb(null);
    return;
  }
  const existing = _pendingCallbacks.get(url);
  if (existing) {
    existing.push(cb);
    return;
  }
  _pendingCallbacks.set(url, [cb]);

  const img = new Image();
  img.decoding = 'async';
  img.onload = () => {
    const count = Math.max(1, Math.round(img.naturalWidth / _TILE_WIDTH));
    _loadedFrames.set(url, count);
    const cbs = _pendingCallbacks.get(url);
    _pendingCallbacks.delete(url);
    if (cbs) {
      for (const fn of cbs) fn(count);
    }
  };
  img.onerror = () => {
    _failedUrls.add(url);
    const cbs = _pendingCallbacks.get(url);
    _pendingCallbacks.delete(url);
    if (cbs) {
      for (const fn of cbs) fn(null);
    }
  };
  img.src = url;
}

function _isTouchDevice(): boolean {
  if (typeof window === 'undefined' || !window.matchMedia) return false;
  return window.matchMedia('(hover: none), (pointer: coarse)').matches;
}

export function VideoHoverThumb({
  posterUrl,
  previewUrl,
  alt,
  frames = 6,
  fallback,
  sizeLabel,
}: Props) {
  const instanceId = useId();
  const [isTouch, setIsTouch] = useState<boolean>(() => _isTouchDevice());
  const [posterFailed, setPosterFailed] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [stripReady, setStripReady] = useState(() => _loadedFrames.has(previewUrl));
  const [stripFailed, setStripFailed] = useState(() => _failedUrls.has(previewUrl));
  const [loadingStrip, setLoadingStrip] = useState(false);
  const [loadedCount, setLoadedCount] = useState<number | null>(() => _loadedFrames.get(previewUrl) ?? null);
  const [frame, setFrame] = useState(0);

  const mountedRef = useRef(true);
  const playingRef = useRef(false);
  const touchTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const touchStartRef = useRef<{ x: number; y: number } | null>(null);
  const suppressClickRef = useRef(false);

  playingRef.current = playing;

  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return;
    const mq = window.matchMedia('(hover: none), (pointer: coarse)');
    const onChange = () => setIsTouch(mq.matches);
    onChange();
    if (mq.addEventListener) {
      mq.addEventListener('change', onChange);
      return () => mq.removeEventListener('change', onChange);
    }
    mq.addListener(onChange);
    return () => mq.removeListener(onChange);
  }, []);

  useEffect(() => {
    setPosterFailed(false);
    setPlaying(false);
    setFrame(0);
    setLoadingStrip(false);
    setStripReady(_loadedFrames.has(previewUrl));
    setStripFailed(_failedUrls.has(previewUrl));
    setLoadedCount(_loadedFrames.get(previewUrl) ?? null);
  }, [posterUrl, previewUrl]);

  const stopPreview = useCallback(() => {
    setPlaying(false);
    setLoadingStrip(false);
    setFrame(0);
    if (_activeId === instanceId) {
      _setActivePreview(null);
    }
  }, [instanceId]);

  const clearTouchTimer = useCallback(() => {
    if (touchTimerRef.current) {
      clearTimeout(touchTimerRef.current);
      touchTimerRef.current = null;
    }
    touchStartRef.current = null;
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    const onActiveChange = (nextActiveId: string | null) => {
      if (nextActiveId !== instanceId && playingRef.current) {
        setPlaying(false);
        setLoadingStrip(false);
        setFrame(0);
      }
    };
    _listeners.add(onActiveChange);
    return () => {
      mountedRef.current = false;
      clearTouchTimer();
      _listeners.delete(onActiveChange);
      if (_activeId === instanceId) {
        _setActivePreview(null);
      }
    };
  }, [instanceId, clearTouchTimer]);

  const startPreview = useCallback(() => {
    if (_failedUrls.has(previewUrl)) {
      setStripFailed(true);
      setLoadingStrip(false);
      return;
    }
    _setActivePreview(instanceId);
    setFrame(0);
    setPlaying(true);

    const cachedCount = _loadedFrames.get(previewUrl);
    if (cachedCount !== undefined) {
      setLoadedCount(cachedCount);
      setStripReady(true);
      setLoadingStrip(false);
      return;
    }

    setLoadingStrip(true);
    _loadStripOnDemand(previewUrl, (count) => {
      if (!mountedRef.current) return;
      setLoadingStrip(false);
      if (count !== null) {
        setLoadedCount(count);
        setStripReady(true);
      } else {
        setStripFailed(true);
        if (_activeId === instanceId) {
          _setActivePreview(null);
        }
        setPlaying(false);
        setFrame(0);
      }
    });
  }, [instanceId, previewUrl]);

  const effectiveFrames = loadedCount ?? Math.max(1, frames);

  // Ciclo único sem loop infinito: exibe cada quadro 1 vez, segura o último por 450ms e para
  useEffect(() => {
    if (!playing || !stripReady || stripFailed) return;

    if (effectiveFrames <= 1) {
      const stopTimer = setTimeout(stopPreview, 900);
      return () => clearTimeout(stopTimer);
    }

    const intervalMs = effectiveFrames <= 6 ? 450 : effectiveFrames <= 10 ? 380 : 320;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    setFrame(0);

    const scheduleNext = (current: number) => {
      if (cancelled) return;
      const isLast = current >= effectiveFrames - 1;
      timer = setTimeout(
        () => {
          if (cancelled) return;
          if (isLast) {
            stopPreview();
          } else {
            const next = current + 1;
            setFrame(next);
            scheduleNext(next);
          }
        },
        isLast ? 450 : intervalMs
      );
    };

    scheduleNext(0);
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [playing, stripReady, stripFailed, effectiveFrames, stopPreview]);

  const handleEnter = () => {
    if (isTouch) return;
    startPreview();
  };

  const handleLeave = () => {
    if (isTouch) return;
    stopPreview();
  };

  const handlePillClick = (e: MouseEvent<HTMLSpanElement>) => {
    e.stopPropagation();
    e.preventDefault();
    suppressClickRef.current = false;
    if (playing) {
      stopPreview();
    } else {
      startPreview();
    }
  };

  const handlePillKeyDown = (e: KeyboardEvent<HTMLSpanElement>) => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    e.stopPropagation();
    e.preventDefault();
    if (playing) {
      stopPreview();
    } else {
      startPreview();
    }
  };

  const handleTouchStart = (e: TouchEvent<HTMLDivElement>) => {
    suppressClickRef.current = false;
    clearTouchTimer();
    if (e.touches.length !== 1) return;
    const t = e.touches[0];
    touchStartRef.current = { x: t.clientX, y: t.clientY };
    touchTimerRef.current = setTimeout(() => {
      touchTimerRef.current = null;
      suppressClickRef.current = true;
      startPreview();
    }, 260);
  };

  const handleTouchMove = (e: TouchEvent<HTMLDivElement>) => {
    const start = touchStartRef.current;
    if (!start || e.touches.length !== 1) {
      clearTouchTimer();
      return;
    }
    const t = e.touches[0];
    const dx = Math.abs(t.clientX - start.x);
    const dy = Math.abs(t.clientY - start.y);
    if (dx > 10 || dy > 10) {
      clearTouchTimer();
    }
  };

  const handleTouchEnd = () => {
    clearTouchTimer();
  };

  const handleContainerClick = (e: MouseEvent<HTMLDivElement>) => {
    if (suppressClickRef.current) {
      suppressClickRef.current = false;
      e.stopPropagation();
      e.preventDefault();
    }
  };

  const showStrip = playing && stripReady && !stripFailed;
  const bgPosX = effectiveFrames > 1 ? (frame / (effectiveFrames - 1)) * 100 : 0;

  return (
    <div
      className="relative h-full w-full overflow-hidden bg-[#0A0C12] flex items-center justify-center"
      onMouseEnter={handleEnter}
      onMouseLeave={handleLeave}
      onTouchStart={handleTouchStart}
      onTouchMove={handleTouchMove}
      onTouchEnd={handleTouchEnd}
      onTouchCancel={handleTouchEnd}
      onClick={handleContainerClick}
    >
      {showStrip ? (
        <div
          aria-label={alt}
          className="h-full w-full bg-no-repeat"
          style={{
            backgroundImage: `url("${previewUrl}")`,
            backgroundSize: `${effectiveFrames * 100}% 100%`,
            backgroundPosition: `${bgPosX}% 50%`,
          }}
        />
      ) : !posterFailed ? (
        <img
          src={posterUrl}
          alt={alt}
          loading="lazy"
          decoding="async"
          onError={() => setPosterFailed(true)}
          className="h-full w-full object-cover transition duration-300 group-hover:scale-105"
        />
      ) : (
        <div className="scale-150">{fallback}</div>
      )}

      {!showStrip && (
        <span className="pointer-events-none absolute inset-0 flex items-center justify-center bg-black/20">
          <span className="flex h-9 w-9 items-center justify-center rounded-full bg-black/65 text-white border border-white/25 backdrop-blur-sm">
            {playing && loadingStrip ? (
              <Loader2 className="h-4 w-4 animate-spin text-emerald-300" />
            ) : (
              <Play className="h-4 w-4 fill-current ml-0.5" />
            )}
          </span>
        </span>
      )}

      {isTouch && !stripFailed && (
        <span
          role="button"
          tabIndex={0}
          aria-label={playing ? 'Parar prévia' : 'Ver prévia'}
          onClick={handlePillClick}
          onKeyDown={handlePillKeyDown}
          onTouchStart={(e) => e.stopPropagation()}
          onTouchEnd={(e) => e.stopPropagation()}
          className="absolute top-1.5 left-1.5 z-10 inline-flex items-center gap-1 rounded-full border border-white/20 bg-black/70 px-2 py-0.5 text-[10px] font-medium text-white backdrop-blur-sm active:scale-95 transition"
        >
          {playing && loadingStrip ? (
            <Loader2 className="h-2.5 w-2.5 animate-spin text-emerald-300" />
          ) : playing ? (
            <Square className="h-2.5 w-2.5 fill-emerald-400 text-emerald-400" />
          ) : (
            <Play className="h-2.5 w-2.5 fill-current" />
          )}
          <span>{playing && !loadingStrip ? 'Parar' : 'Prévia'}</span>
        </span>
      )}

      {showStrip && effectiveFrames > 1 && (
        <div className="pointer-events-none absolute inset-x-0 bottom-0 h-1 bg-black/50">
          <div
            className="h-full bg-emerald-400 transition-all duration-300 ease-linear"
            style={{ width: `${((frame + 1) / effectiveFrames) * 100}%` }}
          />
        </div>
      )}

      {sizeLabel && (
        <span className="pointer-events-none absolute bottom-1.5 right-1.5 rounded-md bg-black/65 px-1.5 py-0.5 font-mono text-[10px] text-zinc-100 backdrop-blur-sm">
          {sizeLabel}
        </span>
      )}
    </div>
  );
}
