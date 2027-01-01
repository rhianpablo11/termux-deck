import { KeyboardEvent, MouseEvent, ReactNode, TouchEvent, useCallback, useEffect, useId, useRef, useState } from 'react';
import { Check, Loader2, Play, Square } from 'lucide-react';
import type { MediaSettings } from '../lib/types';

interface Props {
  posterUrl: string;
  previewUrl: string;
  alt: string;
  frames?: number;
  fallback: ReactNode;
  sizeLabel?: string;
  durationLabel?: string;
  vrBadge?: string | null;
  watchPercent?: number | null;
  watched?: boolean;
}

export interface PreviewAsset {
  objectUrl: string;
  frames: number;
  cols: number;
  rows: number;
  vrCropped?: boolean;
  byteSize?: number;
}

const _TILE_WIDTH = 200;
const _TILE_HEIGHT = 150;
const _MAX_LRU_ENTRIES = 48;
const _HOVER_INTENT_MS = 100;

const _previewCache = new Map<string, PreviewAsset>();
const _failedUrls = new Set<string>();

// Preferências globais de reprodução (carregadas uma vez de /api/system/media-settings)
let _playbackSettings: { frame_duration_ms: number; crossfade: boolean } = {
  frame_duration_ms: 0,
  crossfade: true,
};
let _playbackSettingsLoaded = false;
let _playbackSettingsPromise: Promise<void> | null = null;

export function applyMediaPlaybackSettings(settings: Partial<MediaSettings>) {
  _playbackSettings = {
    frame_duration_ms:
      typeof settings.frame_duration_ms === 'number'
        ? settings.frame_duration_ms
        : _playbackSettings.frame_duration_ms,
    crossfade:
      typeof settings.crossfade === 'boolean'
        ? settings.crossfade
        : _playbackSettings.crossfade,
  };
  _playbackSettingsLoaded = true;
}

function _ensurePlaybackSettings() {
  if (_playbackSettingsLoaded || _playbackSettingsPromise) return;
  _playbackSettingsPromise = fetch('/api/system/media-settings', { credentials: 'same-origin' })
    .then((r) => (r.ok ? r.json() : null))
    .then((data) => {
      if (data && typeof data === 'object') {
        applyMediaPlaybackSettings(data as Partial<MediaSettings>);
      }
    })
    .catch(() => {})
    .finally(() => {
      _playbackSettingsLoaded = true;
      _playbackSettingsPromise = null;
    });
}

// Coordenador global: apenas 1 prévia ativa e 1 requisição em andamento por vez
let _activeId: string | null = null;
let _activeAbort: AbortController | null = null;
const _listeners = new Set<(activeId: string | null) => void>();

function _setActivePreview(id: string | null) {
  if (_activeId === id) return;
  _activeId = id;
  for (const listener of _listeners) listener(_activeId);
}

function _abortInFlight() {
  if (_activeAbort) {
    _activeAbort.abort();
    _activeAbort = null;
  }
}

function _getCachedPreview(url: string): PreviewAsset | undefined {
  const hit = _previewCache.get(url);
  if (!hit) return undefined;
  // Move para o fim (MRU)
  _previewCache.delete(url);
  _previewCache.set(url, hit);
  return hit;
}

function _setCachedPreview(url: string, asset: PreviewAsset) {
  const prev = _previewCache.get(url);
  if (prev && prev.objectUrl !== asset.objectUrl) {
    URL.revokeObjectURL(prev.objectUrl);
  }
  _previewCache.delete(url);
  _previewCache.set(url, asset);
  while (_previewCache.size > _MAX_LRU_ENTRIES) {
    const oldestKey = _previewCache.keys().next().value;
    if (!oldestKey) break;
    const oldest = _previewCache.get(oldestKey);
    if (oldest) URL.revokeObjectURL(oldest.objectUrl);
    _previewCache.delete(oldestKey);
  }
}

export function clearVaultPreviewCache() {
  for (const [key, asset] of Array.from(_previewCache.entries())) {
    if (key.includes('/api/vault/')) {
      URL.revokeObjectURL(asset.objectUrl);
      _previewCache.delete(key);
    }
  }
  for (const key of Array.from(_failedUrls)) {
    if (key.includes('/api/vault/')) {
      _failedUrls.delete(key);
    }
  }
}

export function getPreviewCacheStats(): { count: number; bytes: number } {
  let bytes = 0;
  for (const asset of _previewCache.values()) {
    bytes += asset.byteSize || 0;
  }
  return { count: _previewCache.size, bytes };
}

export function clearAllPreviewCache() {
  _abortInFlight();
  _setActivePreview(null);
  for (const asset of _previewCache.values()) {
    URL.revokeObjectURL(asset.objectUrl);
  }
  _previewCache.clear();
  _failedUrls.clear();
}

function _parseHeaderInt(headers: Headers, name: string): number {
  const raw = headers.get(name);
  if (!raw) return 0;
  const n = Number.parseInt(raw, 10);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

async function _decodeImage(objectUrl: string): Promise<{ width: number; height: number }> {
  const img = new Image();
  img.decoding = 'async';
  img.src = objectUrl;
  try {
    if (typeof img.decode === 'function') {
      await img.decode();
    } else {
      await new Promise<void>((resolve, reject) => {
        img.onload = () => resolve();
        img.onerror = () => reject(new Error('decode failed'));
      });
    }
  } catch {
    await new Promise<void>((resolve, reject) => {
      if (img.complete && img.naturalWidth > 0) {
        resolve();
        return;
      }
      img.onload = () => resolve();
      img.onerror = () => reject(new Error('decode failed'));
    });
  }
  return { width: img.naturalWidth, height: img.naturalHeight };
}

function _isTouchDevice(): boolean {
  if (typeof window === 'undefined' || !window.matchMedia) return false;
  return window.matchMedia('(hover: none), (pointer: coarse)').matches;
}

export function getCachedPreviewAsset(url: string): PreviewAsset | undefined {
  return _getCachedPreview(url);
}

export function spriteFrameStyle(objectUrl: string, frameIndex: number, cols: number, rows: number) {
  return _spriteStyle(objectUrl, frameIndex, cols, rows);
}

export async function fetchVideoPreviewAsset(
  url: string,
  signal?: AbortSignal
): Promise<PreviewAsset> {
  const cached = _getCachedPreview(url);
  if (cached) return cached;
  if (_failedUrls.has(url)) {
    throw new Error('preview failed');
  }
  let objectUrl: string | null = null;
  try {
    const resp = await fetch(url, {
      credentials: 'same-origin',
      signal,
    });
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);

    const hdrFrames = _parseHeaderInt(resp.headers, 'X-Preview-Frames');
    const hdrCols = _parseHeaderInt(resp.headers, 'X-Preview-Cols');
    const hdrRows = _parseHeaderInt(resp.headers, 'X-Preview-Rows');
    const vrCropped = resp.headers.get('X-Preview-Vr-Cropped') === '1';

    const blob = await resp.blob();
    if (signal?.aborted) {
      throw new DOMException('Aborted', 'AbortError');
    }

    objectUrl = URL.createObjectURL(blob);
    const dims = await _decodeImage(objectUrl);
    if (signal?.aborted) {
      URL.revokeObjectURL(objectUrl);
      objectUrl = null;
      throw new DOMException('Aborted', 'AbortError');
    }

    const cols = hdrCols > 0 ? hdrCols : Math.max(1, Math.round(dims.width / _TILE_WIDTH));
    const rows = hdrRows > 0 ? hdrRows : Math.max(1, Math.round(dims.height / _TILE_HEIGHT));
    const count = hdrFrames > 0 ? Math.min(hdrFrames, cols * rows) : Math.max(1, cols * rows);

    const nextAsset: PreviewAsset = {
      objectUrl,
      frames: count,
      cols,
      rows,
      vrCropped,
      byteSize: blob.size,
    };
    _setCachedPreview(url, nextAsset);
    objectUrl = null;
    return nextAsset;
  } catch (err) {
    if (objectUrl) {
      URL.revokeObjectURL(objectUrl);
      objectUrl = null;
    }
    if (!signal?.aborted) {
      _failedUrls.add(url);
    }
    throw err;
  }
}

function _spriteStyle(objectUrl: string, frameIndex: number, cols: number, rows: number) {
  const col = frameIndex % cols;
  const row = Math.floor(frameIndex / cols);
  const bgPosX = cols > 1 ? (col / (cols - 1)) * 100 : 0;
  const bgPosY = rows > 1 ? (row / (rows - 1)) * 100 : 0;
  return {
    backgroundImage: `url("${objectUrl}")`,
    backgroundSize: `${cols * 100}% ${rows * 100}%`,
    backgroundPosition: `${bgPosX}% ${bgPosY}%`,
  };
}

export function VideoHoverThumb({
  posterUrl,
  previewUrl,
  alt,
  frames = 12,
  fallback,
  sizeLabel,
  durationLabel,
  vrBadge,
  watchPercent,
  watched,
}: Props) {
  const instanceId = useId();
  const [isTouch, setIsTouch] = useState<boolean>(() => _isTouchDevice());
  const [posterFailed, setPosterFailed] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [asset, setAsset] = useState<PreviewAsset | null>(() => _getCachedPreview(previewUrl) ?? null);
  const [stripFailed, setStripFailed] = useState(() => _failedUrls.has(previewUrl));
  const [loadingStrip, setLoadingStrip] = useState(false);
  const [frame, setFrame] = useState(0);
  const [activeLayer, setActiveLayer] = useState<0 | 1>(0);
  const [layerFrames, setLayerFrames] = useState<[number, number]>([0, 0]);

  const mountedRef = useRef(true);
  const playingRef = useRef(false);
  const activeLayerRef = useRef<0 | 1>(0);
  const hoverTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const touchTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const touchStartRef = useRef<{ x: number; y: number } | null>(null);
  const suppressClickRef = useRef(false);

  playingRef.current = playing;
  activeLayerRef.current = activeLayer;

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
    setActiveLayer(0);
    setLayerFrames([0, 0]);
    setLoadingStrip(false);
    setAsset(_getCachedPreview(previewUrl) ?? null);
    setStripFailed(_failedUrls.has(previewUrl));
  }, [posterUrl, previewUrl]);

  const clearHoverTimer = useCallback(() => {
    if (hoverTimerRef.current) {
      clearTimeout(hoverTimerRef.current);
      hoverTimerRef.current = null;
    }
  }, []);

  const clearTouchTimer = useCallback(() => {
    if (touchTimerRef.current) {
      clearTimeout(touchTimerRef.current);
      touchTimerRef.current = null;
    }
    touchStartRef.current = null;
  }, []);

  const stopPreview = useCallback(() => {
    clearHoverTimer();
    setPlaying(false);
    setLoadingStrip(false);
    setFrame(0);
    setActiveLayer(0);
    setLayerFrames([0, 0]);
    if (_activeId === instanceId) {
      _abortInFlight();
      _setActivePreview(null);
    }
  }, [instanceId, clearHoverTimer]);

  useEffect(() => {
    mountedRef.current = true;
    const onActiveChange = (nextActiveId: string | null) => {
      if (nextActiveId !== instanceId && playingRef.current) {
        setPlaying(false);
        setLoadingStrip(false);
        setFrame(0);
        setActiveLayer(0);
        setLayerFrames([0, 0]);
      }
    };
    _listeners.add(onActiveChange);
    return () => {
      mountedRef.current = false;
      clearHoverTimer();
      clearTouchTimer();
      _listeners.delete(onActiveChange);
      if (_activeId === instanceId) {
        _abortInFlight();
        _setActivePreview(null);
      }
    };
  }, [instanceId, clearHoverTimer, clearTouchTimer]);

  const startPreview = useCallback(() => {
    _ensurePlaybackSettings();
    if (_failedUrls.has(previewUrl)) {
      setStripFailed(true);
      setLoadingStrip(false);
      return;
    }

    _abortInFlight();
    _setActivePreview(instanceId);
    setFrame(0);
    setActiveLayer(0);
    setLayerFrames([0, 0]);
    setPlaying(true);

    const cached = _getCachedPreview(previewUrl);
    if (cached) {
      setAsset(cached);
      setLoadingStrip(false);
      return;
    }

    const controller = new AbortController();
    _activeAbort = controller;
    setLoadingStrip(true);

    (async () => {
      let objectUrl: string | null = null;
      try {
        const resp = await fetch(previewUrl, {
          credentials: 'same-origin',
          signal: controller.signal,
        });
        if (!resp.ok) throw new Error(`HTTP ${resp.status}`);

        const hdrFrames = _parseHeaderInt(resp.headers, 'X-Preview-Frames');
        const hdrCols = _parseHeaderInt(resp.headers, 'X-Preview-Cols');
        const hdrRows = _parseHeaderInt(resp.headers, 'X-Preview-Rows');
        const vrCropped = resp.headers.get('X-Preview-Vr-Cropped') === '1';

        const blob = await resp.blob();
        if (controller.signal.aborted) return;

        objectUrl = URL.createObjectURL(blob);
        const dims = await _decodeImage(objectUrl);
        if (controller.signal.aborted) {
          URL.revokeObjectURL(objectUrl);
          objectUrl = null;
          return;
        }

        const cols = hdrCols > 0 ? hdrCols : Math.max(1, Math.round(dims.width / _TILE_WIDTH));
        const rows = hdrRows > 0 ? hdrRows : Math.max(1, Math.round(dims.height / _TILE_HEIGHT));
        const count = hdrFrames > 0 ? Math.min(hdrFrames, cols * rows) : Math.max(1, cols * rows);

        const nextAsset: PreviewAsset = {
          objectUrl,
          frames: count,
          cols,
          rows,
          vrCropped,
          byteSize: blob.size,
        };
        _setCachedPreview(previewUrl, nextAsset);
        objectUrl = null; // Propriedade transferida para _previewCache

        if (_activeAbort === controller) _activeAbort = null;
        if (!mountedRef.current || _activeId !== instanceId) return;

        setAsset(nextAsset);
        setLoadingStrip(false);
      } catch (err) {
        if (objectUrl) {
          URL.revokeObjectURL(objectUrl);
          objectUrl = null;
        }
        if (controller.signal.aborted) return;
        if (_activeAbort === controller) _activeAbort = null;
        _failedUrls.add(previewUrl);
        if (!mountedRef.current) return;
        setLoadingStrip(false);
        setStripFailed(true);
        setPlaying(false);
        setFrame(0);
        if (_activeId === instanceId) {
          _setActivePreview(null);
        }
        void err;
      }
    })();
  }, [instanceId, previewUrl]);

  const effectiveFrames = asset?.frames ?? Math.max(1, frames);
  const cols = asset?.cols ?? 1;
  const rows = asset?.rows ?? 1;

  // Ciclo único suave com crossfade GPU duplo-buffer (280–420ms por quadro, sem loop)
  useEffect(() => {
    if (!playing || !asset || stripFailed) return;

    if (effectiveFrames <= 1) {
      const stopTimer = setTimeout(stopPreview, 900);
      return () => clearTimeout(stopTimer);
    }

    const customDur = _playbackSettings.frame_duration_ms;
    const intervalMs =
      customDur > 0
        ? Math.max(120, Math.min(1000, customDur))
        : Math.max(280, Math.min(420, Math.round(9800 / effectiveFrames)));
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    setFrame(0);
    setActiveLayer(0);
    setLayerFrames([0, 0]);
    activeLayerRef.current = 0;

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
            const nextLayer: 0 | 1 = activeLayerRef.current === 0 ? 1 : 0;
            setLayerFrames((prev) => (nextLayer === 0 ? [next, prev[1]] : [prev[0], next]));
            setActiveLayer(nextLayer);
            activeLayerRef.current = nextLayer;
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
  }, [playing, asset, stripFailed, effectiveFrames, stopPreview]);

  const handleEnter = () => {
    if (isTouch) return;
    clearHoverTimer();
    hoverTimerRef.current = setTimeout(() => {
      hoverTimerRef.current = null;
      startPreview();
    }, _HOVER_INTENT_MS);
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

  const showStrip = playing && asset !== null && !stripFailed;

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
      {showStrip && asset ? (
        _playbackSettings.crossfade ? (
          <div aria-label={alt} className="relative h-full w-full overflow-hidden bg-black">
            <div
              className={`absolute inset-0 bg-no-repeat transition-opacity duration-150 ease-out will-change-[opacity] ${
                activeLayer === 0 ? 'opacity-100' : 'opacity-0'
              }`}
              style={_spriteStyle(asset.objectUrl, layerFrames[0], cols, rows)}
            />
            <div
              className={`absolute inset-0 bg-no-repeat transition-opacity duration-150 ease-out will-change-[opacity] ${
                activeLayer === 1 ? 'opacity-100' : 'opacity-0'
              }`}
              style={_spriteStyle(asset.objectUrl, layerFrames[1], cols, rows)}
            />
          </div>
        ) : (
          <div
            aria-label={alt}
            className="h-full w-full bg-no-repeat bg-black"
            style={_spriteStyle(asset.objectUrl, frame, cols, rows)}
          />
        )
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
            className="h-full bg-emerald-400 transition-all duration-200 ease-linear"
            style={{ width: `${((frame + 1) / effectiveFrames) * 100}%` }}
          />
        </div>
      )}

      {!showStrip && !watched && typeof watchPercent === 'number' && watchPercent >= 2 && (
        <div className="pointer-events-none absolute inset-x-0 bottom-0 h-1 bg-black/55 z-[4]">
          <div
            className="h-full bg-emerald-400"
            style={{ width: `${Math.min(100, Math.max(2, watchPercent))}%` }}
          />
        </div>
      )}

      {(vrBadge || watched) && (
        <div className="pointer-events-none absolute top-1.5 right-1.5 flex items-center gap-1">
          {watched && (
            <span className="preserve-dark inline-flex items-center gap-0.5 rounded-md border border-emerald-400/35 bg-emerald-950/80 px-1.5 py-0.5 text-[9px] font-semibold text-emerald-200 backdrop-blur-sm">
              <Check className="h-2.5 w-2.5" />
              Visto
            </span>
          )}
          {vrBadge && (
            <span className="preserve-dark rounded-md border border-violet-400/35 bg-violet-950/75 px-1.5 py-0.5 font-mono text-[9px] font-semibold tracking-wide text-violet-200 backdrop-blur-sm">
              {vrBadge}
            </span>
          )}
        </div>
      )}

      {durationLabel && (
        <span className="pointer-events-none absolute bottom-1.5 left-1.5 rounded-md bg-black/70 px-1.5 py-0.5 font-mono text-[10px] text-white backdrop-blur-sm">
          {durationLabel}
        </span>
      )}

      {sizeLabel && (
        <span className="pointer-events-none absolute bottom-1.5 right-1.5 rounded-md bg-black/65 px-1.5 py-0.5 font-mono text-[10px] text-white backdrop-blur-sm">
          {sizeLabel}
        </span>
      )}
    </div>
  );
}
