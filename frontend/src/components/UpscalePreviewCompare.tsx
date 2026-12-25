import { PointerEvent as ReactPointerEvent, WheelEvent as ReactWheelEvent, useEffect, useRef, useState } from 'react';
import {
  Maximize,
  Minimize,
  Pause,
  Play,
  RotateCcw,
  StepBack,
  StepForward,
  ZoomIn,
} from 'lucide-react';
import { formatBytes } from '../lib/format';
import type { UpscalePreviewStatus } from '../lib/types';

interface Props {
  preview: UpscalePreviewStatus;
}

const ZOOM_LEVELS = [1, 1.5, 2, 3, 4, 6];
const SPEEDS = [0.25, 0.5, 1];

function fmtEta(sec: number | null | undefined): string {
  if (sec === null || sec === undefined || sec <= 0) return '—';
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = Math.floor(sec % 60);
  if (h > 0) return `${h}h ${String(m).padStart(2, '0')}m`;
  if (m > 0) return `${m}m ${String(s).padStart(2, '0')}s`;
  return `${s}s`;
}

export function UpscalePreviewCompare({ preview }: Props) {
  const containerRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const origRef = useRef<HTMLVideoElement>(null);
  const upRef = useRef<HTMLVideoElement>(null);

  const [mode, setMode] = useState<'split' | 'side'>('split');
  const [splitPct, setSplitPct] = useState(50);
  const [playing, setPlaying] = useState(false);
  const [curTime, setCurTime] = useState(0);
  const [duration, setDuration] = useState(preview.clip_seconds || 5);
  const [speed, setSpeed] = useState(1);
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [upError, setUpError] = useState(false);
  const [origError, setOrigError] = useState(false);

  const draggingModeRef = useRef<'none' | 'pan' | 'curtain'>('none');
  const dragStartRef = useRef({ x: 0, y: 0, panX: 0, panY: 0 });
  const savedTimeRef = useRef(0);
  const wasPlayingRef = useRef(false);

  // Reset state when switching preview item
  useEffect(() => {
    setPlaying(false);
    setCurTime(0);
    setDuration(preview.clip_seconds || 5);
    setZoom(1);
    setPan({ x: 0, y: 0 });
    setUpError(false);
    setOrigError(false);
    setSplitPct(50);
    savedTimeRef.current = 0;
  }, [preview.preview_id, preview.clip_seconds]);

  // Apply playbackRate to both videos
  useEffect(() => {
    if (origRef.current) origRef.current.playbackRate = speed;
    if (upRef.current) upRef.current.playbackRate = speed;
  }, [speed, mode, preview.preview_id]);

  // Track fullscreen changes
  useEffect(() => {
    const onFs = () => setIsFullscreen(document.fullscreenElement === containerRef.current);
    document.addEventListener('fullscreenchange', onFs);
    return () => document.removeEventListener('fullscreenchange', onFs);
  }, []);

  // Frame-tight sync loop while playing
  useEffect(() => {
    if (!playing) return;
    let rafId = 0;
    const syncTick = () => {
      const a = origRef.current;
      const b = upRef.current;
      if (a && b) {
        const ta = a.currentTime;
        setCurTime(ta);
        savedTimeRef.current = ta;
        if (b.readyState >= 2 && Math.abs(b.currentTime - ta) > 0.04) {
          try {
            b.currentTime = ta;
          } catch {
            // ignore seek contention
          }
        }
        if (a.paused !== b.paused) {
          if (a.paused) b.pause();
          else b.play().catch(() => {});
        }
      }
      rafId = requestAnimationFrame(syncTick);
    };
    rafId = requestAnimationFrame(syncTick);
    return () => cancelAnimationFrame(rafId);
  }, [playing]);

  // Restore position & play state cleanly when switching split <-> side
  useEffect(() => {
    const a = origRef.current;
    const b = upRef.current;
    if (!a || !b) return;
    const t = savedTimeRef.current;
    const restore = () => {
      try {
        a.currentTime = t;
        b.currentTime = t;
      } catch {
        // ignore
      }
      a.playbackRate = speed;
      b.playbackRate = speed;
      if (wasPlayingRef.current) {
        a.play().catch(() => {});
        b.play().catch(() => {});
      }
    };
    const timer = setTimeout(restore, 60);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode]);

  const switchMode = (next: 'split' | 'side') => {
    if (next === mode) return;
    savedTimeRef.current = origRef.current?.currentTime || curTime;
    wasPlayingRef.current = playing;
    setMode(next);
  };

  const togglePlay = () => {
    const a = origRef.current;
    const b = upRef.current;
    if (!a || !b) return;
    if (playing) {
      a.pause();
      b.pause();
      setPlaying(false);
    } else {
      const t = a.currentTime;
      try {
        b.currentTime = t;
      } catch {
        // ignore
      }
      a.playbackRate = speed;
      b.playbackRate = speed;
      a.play().catch(() => {});
      b.play().catch(() => {});
      setPlaying(true);
    }
  };

  const seekBoth = (t: number) => {
    const clamped = Math.max(0, Math.min(duration || 10, t));
    setCurTime(clamped);
    savedTimeRef.current = clamped;
    if (origRef.current) origRef.current.currentTime = clamped;
    if (upRef.current) upRef.current.currentTime = clamped;
  };

  const stepFrame = (delta: number) => {
    const a = origRef.current;
    const b = upRef.current;
    if (playing && a && b) {
      a.pause();
      b.pause();
      setPlaying(false);
    }
    const base = a?.currentTime ?? curTime;
    seekBoth(base + delta);
  };

  const setZoomLevel = (next: number) => {
    const clamped = Math.max(1, Math.min(6, next));
    setZoom(clamped);
    if (clamped === 1) setPan({ x: 0, y: 0 });
  };

  const toggleFullscreen = async () => {
    const el = containerRef.current;
    if (!el) return;
    try {
      if (document.fullscreenElement === el) await document.exitFullscreen();
      else await el.requestFullscreen();
    } catch {
      // ignore
    }
  };

  const onStageWheel = (ev: ReactWheelEvent<HTMLDivElement>) => {
    ev.preventDefault();
    const next = ev.deltaY < 0 ? zoom * 1.2 : zoom / 1.2;
    setZoomLevel(Math.round(next * 20) / 20);
  };

  const onStagePointerDown = (ev: ReactPointerEvent<HTMLDivElement>) => {
    if (zoom <= 1) return;
    draggingModeRef.current = 'pan';
    dragStartRef.current = { x: ev.clientX, y: ev.clientY, panX: pan.x, panY: pan.y };
    ev.currentTarget.setPointerCapture(ev.pointerId);
  };

  const onStagePointerMove = (ev: ReactPointerEvent<HTMLDivElement>) => {
    if (draggingModeRef.current === 'curtain' && stageRef.current) {
      const rect = stageRef.current.getBoundingClientRect();
      const pct = Math.max(0, Math.min(100, ((ev.clientX - rect.left) / rect.width) * 100));
      setSplitPct(pct);
      return;
    }
    if (draggingModeRef.current === 'pan') {
      const dx = ev.clientX - dragStartRef.current.x;
      const dy = ev.clientY - dragStartRef.current.y;
      setPan({ x: dragStartRef.current.panX + dx, y: dragStartRef.current.panY + dy });
    }
  };

  const onStagePointerUp = (ev: ReactPointerEvent<HTMLDivElement>) => {
    draggingModeRef.current = 'none';
    if (ev.currentTarget.hasPointerCapture?.(ev.pointerId)) {
      ev.currentTarget.releasePointerCapture(ev.pointerId);
    }
  };

  const onCurtainDown = (ev: ReactPointerEvent<HTMLDivElement>) => {
    ev.stopPropagation();
    draggingModeRef.current = 'curtain';
    stageRef.current?.setPointerCapture(ev.pointerId);
  };

  const transformStyle = {
    transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`,
    transformOrigin: 'center center',
    transition: draggingModeRef.current === 'pan' ? 'none' : 'transform 120ms ease-out',
  };

  const maxHClass = isFullscreen ? 'h-[calc(100vh-170px)]' : 'h-[280px] sm:h-[360px]';

  return (
    <div
      ref={containerRef}
      className={`rounded-2xl border border-white/[0.1] bg-[#06080D] p-3 sm:p-3.5 space-y-2.5 ${
        isFullscreen ? 'flex flex-col justify-between w-screen h-screen rounded-none border-0 p-4' : ''
      }`}
    >
      {/* Top toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={togglePlay}
            className="btn-primary py-1 px-2.5 text-xs"
          >
            {playing ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
            <span>{playing ? 'Pausar' : 'Play'}</span>
          </button>
          <button
            type="button"
            onClick={() => stepFrame(-0.1)}
            className="btn-secondary py-1 px-2 text-xs"
            title="Voltar 0.1s"
          >
            <StepBack className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={() => stepFrame(0.1)}
            className="btn-secondary py-1 px-2 text-xs"
            title="Avançar 0.1s"
          >
            <StepForward className="h-3.5 w-3.5" />
          </button>
          <div className="inline-flex rounded-lg border border-white/[0.08] bg-white/[0.03] p-0.5">
            {SPEEDS.map((sp) => (
              <button
                key={sp}
                type="button"
                onClick={() => setSpeed(sp)}
                className={`rounded-md px-1.5 py-0.5 font-mono text-[10px] transition ${
                  speed === sp ? 'bg-emerald-500/20 text-emerald-300' : 'text-zinc-400 hover:text-zinc-100'
                }`}
              >
                {sp}×
              </button>
            ))}
          </div>
          <div className="inline-flex rounded-lg border border-white/[0.08] bg-white/[0.03] p-0.5">
            <button
              type="button"
              onClick={() => switchMode('split')}
              className={`rounded-md px-2 py-0.5 text-[11px] transition ${
                mode === 'split' ? 'bg-violet-500/25 text-violet-200' : 'text-zinc-400 hover:text-zinc-100'
              }`}
            >
              Cortina
            </button>
            <button
              type="button"
              onClick={() => switchMode('side')}
              className={`rounded-md px-2 py-0.5 text-[11px] transition ${
                mode === 'side' ? 'bg-violet-500/25 text-violet-200' : 'text-zinc-400 hover:text-zinc-100'
              }`}
            >
              Lado a lado
            </button>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <div className="inline-flex items-center gap-1 rounded-lg border border-white/[0.08] bg-white/[0.03] px-1.5 py-0.5">
            <ZoomIn className="h-3 w-3 text-zinc-400" />
            {ZOOM_LEVELS.map((zl) => (
              <button
                key={zl}
                type="button"
                onClick={() => setZoomLevel(zl)}
                className={`rounded px-1 py-0.5 font-mono text-[10px] transition ${
                  Math.abs(zoom - zl) < 0.05
                    ? 'bg-sky-500/25 text-sky-200'
                    : 'text-zinc-400 hover:text-zinc-100'
                }`}
              >
                {zl}×
              </button>
            ))}
            {zoom > 1 && (
              <button
                type="button"
                onClick={() => setZoomLevel(1)}
                className="ml-0.5 text-zinc-400 hover:text-zinc-100"
                title="Resetar zoom"
              >
                <RotateCcw className="h-3 w-3" />
              </button>
            )}
          </div>
          <button
            type="button"
            onClick={toggleFullscreen}
            className="btn-secondary py-1 px-2 text-xs"
            title={isFullscreen ? 'Sair da tela cheia' : 'Inspecionar em tela cheia'}
          >
            {isFullscreen ? <Minimize className="h-3.5 w-3.5" /> : <Maximize className="h-3.5 w-3.5" />}
          </button>
        </div>
      </div>

      {/* Stage */}
      {mode === 'split' ? (
        <div className="space-y-1.5">
          <div
            ref={stageRef}
            onWheel={onStageWheel}
            onPointerDown={onStagePointerDown}
            onPointerMove={onStagePointerMove}
            onPointerUp={onStagePointerUp}
            onPointerCancel={onStagePointerUp}
            className={`relative w-full overflow-hidden rounded-xl bg-black select-none touch-none ${maxHClass} ${
              zoom > 1 ? 'cursor-grab active:cursor-grabbing' : ''
            }`}
          >
            {/* Left: Original */}
            <div className="absolute inset-0 bg-black overflow-hidden">
              <video
                ref={origRef}
                src={preview.orig_url}
                muted
                loop
                playsInline
                preload="auto"
                onLoadedMetadata={(e) => {
                  const d = e.currentTarget.duration;
                  if (Number.isFinite(d) && d > 0) setDuration(d);
                }}
                onError={() => setOrigError(true)}
                className="h-full w-full object-contain pointer-events-none"
                style={transformStyle}
              />
            </div>

            {/* Right: Upscaled (solid bg-black so orig NEVER bleeds through!) */}
            <div
              className="absolute inset-0 bg-black overflow-hidden"
              style={{ clipPath: `inset(0 0 0 ${splitPct}%)` }}
            >
              <video
                ref={upRef}
                src={preview.up_url}
                muted
                loop
                playsInline
                preload="auto"
                onError={() => setUpError(true)}
                className="h-full w-full object-contain pointer-events-none"
                style={transformStyle}
              />
              {upError && (
                <div className="absolute inset-0 flex items-center justify-center bg-black/90 p-4 text-center text-xs text-amber-300">
                  Não foi possível decodificar o vídeo upscaled neste navegador.
                </div>
              )}
            </div>

            {origError && (
              <div className="absolute inset-0 flex items-center justify-center bg-black/90 p-4 text-center text-xs text-red-300">
                Erro ao carregar vídeo original.
              </div>
            )}

            {/* Draggable curtain handle */}
            <div
              onPointerDown={onCurtainDown}
              className="absolute top-0 bottom-0 z-20 -ml-2.5 w-5 cursor-ew-resize flex items-center justify-center"
              style={{ left: `${splitPct}%` }}
              title="Arraste para comparar"
            >
              <div className="h-full w-0.5 bg-white/90 shadow" />
              <div className="absolute flex h-7 w-7 items-center justify-center rounded-full border border-white/80 bg-black/75 text-[10px] font-bold text-white shadow-lg">
                ⇆
              </div>
            </div>

            <span className="pointer-events-none absolute top-2 left-2 z-10 rounded bg-black/75 px-1.5 py-0.5 text-[10px] font-medium text-zinc-200">
              Original ({preview.orig_res})
            </span>
            <span className="pointer-events-none absolute top-2 right-2 z-10 rounded bg-violet-600/85 px-1.5 py-0.5 text-[10px] font-medium text-white">
              Novo ({preview.dst_res} · {preview.codec.toUpperCase()})
            </span>
            {zoom > 1 && (
              <span className="pointer-events-none absolute bottom-2 left-2 z-10 rounded bg-black/75 px-1.5 py-0.5 font-mono text-[10px] text-sky-200">
                {zoom.toFixed(1)}× · arraste para mover
              </span>
            )}
          </div>
          <input
            type="range"
            min={0}
            max={100}
            step={0.5}
            value={splitPct}
            onChange={(e) => setSplitPct(Number(e.target.value))}
            className="w-full accent-violet-400"
          />
        </div>
      ) : (
        <div
          ref={stageRef}
          onWheel={onStageWheel}
          onPointerDown={onStagePointerDown}
          onPointerMove={onStagePointerMove}
          onPointerUp={onStagePointerUp}
          onPointerCancel={onStagePointerUp}
          className={`grid grid-cols-1 sm:grid-cols-2 gap-2 select-none touch-none ${
            zoom > 1 ? 'cursor-grab active:cursor-grabbing' : ''
          }`}
        >
          <div className={`relative rounded-xl bg-black overflow-hidden ${maxHClass}`}>
            <video
              ref={origRef}
              src={preview.orig_url}
              muted
              loop
              playsInline
              preload="auto"
              onLoadedMetadata={(e) => {
                const d = e.currentTarget.duration;
                if (Number.isFinite(d) && d > 0) setDuration(d);
              }}
              onError={() => setOrigError(true)}
              className="h-full w-full object-contain pointer-events-none"
              style={transformStyle}
            />
            <span className="pointer-events-none absolute top-2 left-2 rounded bg-black/75 px-1.5 py-0.5 text-[10px] text-zinc-200">
              Original ({preview.orig_res})
            </span>
          </div>
          <div className={`relative rounded-xl bg-black overflow-hidden ${maxHClass}`}>
            <video
              ref={upRef}
              src={preview.up_url}
              muted
              loop
              playsInline
              preload="auto"
              onError={() => setUpError(true)}
              className="h-full w-full object-contain pointer-events-none"
              style={transformStyle}
            />
            {upError && (
              <div className="absolute inset-0 flex items-center justify-center bg-black/90 p-3 text-center text-xs text-amber-300">
                Erro ao decodificar vídeo upscaled.
              </div>
            )}
            <span className="pointer-events-none absolute top-2 left-2 rounded bg-violet-600/85 px-1.5 py-0.5 text-[10px] text-white">
              Novo ({preview.dst_res} · {preview.codec.toUpperCase()})
            </span>
          </div>
        </div>
      )}

      {/* Timeline scrubber */}
      <div className="flex items-center gap-2 font-mono text-[10px] text-zinc-400">
        <span className="w-10 text-right">{curTime.toFixed(1)}s</span>
        <input
          type="range"
          min={0}
          max={Math.max(0.1, duration)}
          step={0.05}
          value={Math.min(curTime, duration)}
          onChange={(e) => seekBoth(Number(e.target.value))}
          className="flex-1 accent-emerald-400"
        />
        <span className="w-10">{duration.toFixed(1)}s</span>
      </div>

      {/* Metrics strip */}
      <div className="grid grid-cols-3 gap-2 text-[11px]">
        <div className="rounded-lg bg-white/[0.04] px-2.5 py-1.5">
          <div className="text-zinc-500 text-[10px]">Resolução</div>
          <div className="font-mono text-zinc-200 truncate">
            {preview.orig_res} → {preview.dst_res}
          </div>
        </div>
        <div className="rounded-lg bg-white/[0.04] px-2.5 py-1.5">
          <div className="text-zinc-500 text-[10px]">Tamanho estimado</div>
          <div className="font-mono text-emerald-300 truncate">
            {formatBytes(preview.est_output_bytes || 0)}{' '}
            <span className="text-zinc-400">
              (
              {preview.src_size_bytes > 0
                ? `${((preview.est_output_bytes || 0) / preview.src_size_bytes).toFixed(1)}×`
                : '—'}
              )
            </span>
          </div>
        </div>
        <div className="rounded-lg bg-white/[0.04] px-2.5 py-1.5">
          <div className="text-zinc-500 text-[10px]">Tempo real medido</div>
          <div className="font-mono text-violet-200 truncate">
            {fmtEta(preview.est_total_seconds)}
          </div>
        </div>
      </div>
    </div>
  );
}
