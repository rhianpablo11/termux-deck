import { PointerEvent, useCallback, useEffect, useRef, useState } from 'react';
import { Loader2 } from 'lucide-react';
import {
  fetchVideoPreviewAsset,
  getCachedPreviewAsset,
  PreviewAsset,
  spriteFrameStyle,
} from './VideoHoverThumb';

interface Props {
  duration: number;
  currentTime: number;
  previewUrl?: string | null;
  onSeek: (seconds: number) => void;
  formatTime?: (sec: number) => string;
}

function defaultFormatTime(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const rem = s % 60;
  if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
  return `${m}:${String(rem).padStart(2, '0')}`;
}

export function VideoSeekBar({
  duration,
  currentTime,
  previewUrl,
  onSeek,
  formatTime = defaultFormatTime,
}: Props) {
  const trackRef = useRef<HTMLDivElement>(null);
  const abortRef = useRef<AbortController | null>(null);
  const loadingRef = useRef(false);
  const mountedRef = useRef(true);

  const [asset, setAsset] = useState<PreviewAsset | null>(() =>
    previewUrl ? getCachedPreviewAsset(previewUrl) ?? null : null
  );
  const [loadingAsset, setLoadingAsset] = useState(false);
  const [failedAsset, setFailedAsset] = useState(false);
  const [hoverPct, setHoverPct] = useState<number | null>(null);
  const [dragging, setDragging] = useState(false);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (abortRef.current) {
        abortRef.current.abort();
        abortRef.current = null;
      }
    };
  }, []);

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

  const pctFromClientX = (clientX: number): number => {
    const el = trackRef.current;
    if (!el) return 0;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0) return 0;
    return Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
  };

  const handlePointerMove = (e: PointerEvent<HTMLDivElement>) => {
    ensurePreviewLoaded();
    const pct = pctFromClientX(e.clientX);
    setHoverPct(pct);
  };

  const handlePointerDown = (e: PointerEvent<HTMLDivElement>) => {
    ensurePreviewLoaded();
    e.currentTarget.setPointerCapture(e.pointerId);
    setDragging(true);
    setHoverPct(pctFromClientX(e.clientX));
  };

  const handlePointerUp = (e: PointerEvent<HTMLDivElement>) => {
    if (!dragging) return;
    const pct = pctFromClientX(e.clientX);
    setDragging(false);
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      // ignore
    }
    const targetSec = Math.max(0, Math.min(Math.floor(duration), Math.round(pct * duration)));
    onSeek(targetSec);
    if (e.pointerType !== 'mouse') {
      setHoverPct(null);
    }
  };

  const handlePointerLeave = () => {
    if (!dragging) setHoverPct(null);
  };

  if (!(duration > 0)) return null;

  const safeDur = Math.max(0.1, duration);
  const displayPct = hoverPct !== null && dragging ? hoverPct : Math.max(0, Math.min(1, currentTime / safeDur));
  const hoverSec = hoverPct !== null ? hoverPct * safeDur : 0;

  let frameIdx = 0;
  if (asset && asset.frames > 1 && hoverPct !== null) {
    const norm = Math.max(0, Math.min(1, (hoverPct - 0.04) / 0.92));
    frameIdx = Math.round(norm * (asset.frames - 1));
  }

  // Clampa o tooltip dentro dos limites da barra (160px de largura -> 80px de cada lado)
  const tooltipLeft =
    hoverPct !== null ? `clamp(84px, ${(hoverPct * 100).toFixed(2)}%, calc(100% - 84px))` : '50%';

  return (
    <div className="flex flex-col gap-2 rounded-xl border border-white/[0.08] bg-[#0A0C12]/90 px-3 py-2.5 text-xs select-none">
      <div className="flex items-center justify-between gap-2">
        <span className="font-mono text-[11px] text-emerald-300">
          {formatTime(dragging && hoverPct !== null ? hoverSec : currentTime)} / {formatTime(safeDur)}
        </span>
        <div className="flex items-center gap-1">
          {[
            { label: '-1m', delta: -60 },
            { label: '-30s', delta: -30 },
            { label: '+30s', delta: 30 },
            { label: '+1m', delta: 60 },
          ].map(({ label, delta }) => (
            <button
              key={label}
              type="button"
              onClick={() => {
                const next = Math.max(0, Math.min(Math.floor(safeDur), Math.floor(currentTime + delta)));
                onSeek(next);
              }}
              className="rounded-md border border-white/[0.1] bg-white/[0.05] px-2 py-0.5 font-mono text-[10px] text-zinc-200 hover:bg-white/[0.12] active:scale-95"
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {/* Trilha interativa com tooltip de prévia estilo YouTube */}
      <div
        ref={trackRef}
        role="slider"
        aria-label="Linha do tempo do vídeo"
        aria-valuemin={0}
        aria-valuemax={Math.floor(safeDur)}
        aria-valuenow={Math.floor(currentTime)}
        tabIndex={0}
        onPointerMove={handlePointerMove}
        onPointerDown={handlePointerDown}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
        onPointerLeave={handlePointerLeave}
        className="relative flex h-7 items-center cursor-pointer touch-none group"
      >
        {hoverPct !== null && (
          <div
            className="pointer-events-none absolute bottom-8 z-20 flex -translate-x-1/2 flex-col items-center gap-1"
            style={{ left: tooltipLeft }}
          >
            {previewUrl && !failedAsset && (
              <div className="relative h-[120px] w-[160px] overflow-hidden rounded-lg border border-white/25 bg-black shadow-2xl flex items-center justify-center">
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
            <span className="rounded-md border border-white/15 bg-black/90 px-2 py-0.5 font-mono text-[10px] font-medium text-zinc-100 shadow-lg">
              {formatTime(hoverSec)}
            </span>
          </div>
        )}

        <div className="relative h-1.5 w-full rounded-full bg-white/[0.12] transition-all group-hover:h-2">
          {hoverPct !== null && (
            <div
              className="absolute inset-y-0 left-0 rounded-full bg-white/25"
              style={{ width: `${hoverPct * 100}%` }}
            />
          )}
          <div
            className="absolute inset-y-0 left-0 rounded-full bg-emerald-400"
            style={{ width: `${displayPct * 100}%` }}
          />
          <div
            className={`absolute top-1/2 h-3.5 w-3.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-emerald-300 shadow-md ring-2 ring-black/60 transition-transform ${
              dragging ? 'scale-125' : 'scale-90 group-hover:scale-110'
            }`}
            style={{ left: `${displayPct * 100}%` }}
          />
        </div>
      </div>
    </div>
  );
}
