import {
  PointerEvent as ReactPointerEvent,
  WheelEvent as ReactWheelEvent,
  useEffect,
  useRef,
  useState,
} from 'react';
import { createPortal } from 'react-dom';
import {
  Eye,
  Loader2,
  Maximize,
  Minimize,
  Minus,
  Pause,
  Play,
  Plus,
  RotateCcw,
  Save,
  StepBack,
  StepForward,
  ZoomIn,
} from 'lucide-react';
import { formatBytes } from '../lib/format';
import type { UpscalePreviewStatus } from '../lib/types';

interface Props {
  preview: UpscalePreviewStatus;
  onSaveAsVideo?: () => void;
  savingVideo?: boolean;
}

const ZOOM_PRESETS = [1, 2, 4];
const SPEEDS = [1, 0.5, 0.25];

function fmtEta(sec: number | null | undefined): string {
  if (sec === null || sec === undefined || sec <= 0) return '—';
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = Math.floor(sec % 60);
  if (h > 0) return `${h}h ${String(m).padStart(2, '0')}m`;
  if (m > 0) return `${m}m ${String(s).padStart(2, '0')}s`;
  return `${s}s`;
}

function fmtTimestamp(sec: number | null | undefined): string {
  if (sec === null || sec === undefined || sec < 0) return '0:00';
  const total = Math.floor(sec);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  return `${m}:${String(s).padStart(2, '0')}`;
}

export function UpscalePreviewCompare({ preview, onSaveAsVideo, savingVideo = false }: Props) {
  const containerRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const origRef = useRef<HTMLVideoElement>(null);
  const upRef = useRef<HTMLVideoElement>(null);

  const [mode, setMode] = useState<'split' | 'side'>('split');
  const [splitPct, setSplitPct] = useState(50);
  const [holdOriginal, setHoldOriginal] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [curTime, setCurTime] = useState(0);
  const [duration, setDuration] = useState(preview.clip_seconds || 5);
  const [speed, setSpeed] = useState(1);
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [nativeFs, setNativeFs] = useState(false);
  const [pseudoFs, setPseudoFs] = useState(false);
  const [interacting, setInteracting] = useState(false);
  const [upError, setUpError] = useState(false);
  const [origError, setOrigError] = useState(false);

  const activePointersRef = useRef<Map<number, { x: number; y: number }>>(new Map());
  const draggingCurtainRef = useRef(false);
  const pinchStartDistRef = useRef<number | null>(null);
  const pinchStartZoomRef = useRef(1);
  const panStartRef = useRef({ x: 0, y: 0, panX: 0, panY: 0 });
  const savedTimeRef = useRef(0);
  const wasPlayingRef = useRef(false);

  const isFullscreen = nativeFs || pseudoFs;
  const effectiveSplit = holdOriginal ? 100 : splitPct;

  useEffect(() => {
    setPlaying(false);
    setCurTime(0);
    setDuration(preview.clip_seconds || 5);
    setZoom(1);
    setPan({ x: 0, y: 0 });
    setUpError(false);
    setOrigError(false);
    setSplitPct(50);
    setHoldOriginal(false);
    setPseudoFs(false);
    setInteracting(false);
    savedTimeRef.current = 0;
  }, [preview.preview_id, preview.clip_seconds]);

  useEffect(() => {
    if (origRef.current) origRef.current.playbackRate = speed;
    if (upRef.current) upRef.current.playbackRate = speed;
  }, [speed, mode, preview.preview_id]);

  useEffect(() => {
    const onFs = () => setNativeFs(document.fullscreenElement === containerRef.current);
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape' && pseudoFs) {
        setPseudoFs(false);
      }
    };
    document.addEventListener('fullscreenchange', onFs);
    window.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('fullscreenchange', onFs);
      window.removeEventListener('keydown', onKey);
    };
  }, [pseudoFs]);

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

  // Restore time & play state cleanly when switching Cortina <-> Lado a lado or portal fullscreen
  useEffect(() => {
    const a = origRef.current;
    const b = upRef.current;
    if (!a || !b) return;
    const t = savedTimeRef.current;
    const timer = setTimeout(() => {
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
    }, 60);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, pseudoFs]);

  const switchMode = (next: 'split' | 'side') => {
    if (next === mode) return;
    savedTimeRef.current = origRef.current?.currentTime || curTime;
    wasPlayingRef.current = playing;
    setHoldOriginal(false);
    setMode(next);
  };

  const togglePlay = async () => {
    const a = origRef.current;
    const b = upRef.current;
    if (!a || !b) return;
    if (playing) {
      a.pause();
      b.pause();
      setPlaying(false);
    } else {
      try {
        b.currentTime = a.currentTime;
      } catch {
        // ignore
      }
      a.playbackRate = speed;
      b.playbackRate = speed;
      await Promise.allSettled([a.play(), b.play()]);
      setPlaying(!a.paused);
    }
  };

  const cycleSpeed = () => {
    const idx = SPEEDS.indexOf(speed);
    setSpeed(SPEEDS[(idx + 1) % SPEEDS.length]);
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
    seekBoth((a?.currentTime ?? curTime) + delta);
  };

  const clampPan = (x: number, y: number, z: number) => {
    if (z <= 1.01) return { x: 0, y: 0 };
    const rect = stageRef.current?.getBoundingClientRect();
    const maxX = rect ? rect.width * (z - 1) * 0.55 : 400;
    const maxY = rect ? rect.height * (z - 1) * 0.55 : 400;
    return {
      x: Math.max(-maxX, Math.min(maxX, x)),
      y: Math.max(-maxY, Math.min(maxY, y)),
    };
  };

  const setZoomLevel = (next: number) => {
    const clamped = Math.max(1, Math.min(6, Math.round(next * 20) / 20));
    if (clamped <= 1.01) {
      setZoom(1);
      setPan({ x: 0, y: 0 });
    } else {
      setZoom(clamped);
      setPan((prev) => clampPan(prev.x, prev.y, clamped));
    }
  };

  const toggleFullscreen = async () => {
    const el = containerRef.current;
    if (!el) return;
    savedTimeRef.current = origRef.current?.currentTime || curTime;
    wasPlayingRef.current = playing;
    if (pseudoFs) {
      setPseudoFs(false);
      return;
    }
    if (document.fullscreenElement === el) {
      await document.exitFullscreen().catch(() => {});
      return;
    }
    if (el.requestFullscreen) {
      try {
        await el.requestFullscreen();
        return;
      } catch {
        // fallback to CSS pseudo-fullscreen portal on mobile browsers/WebViews
      }
    }
    setPseudoFs(true);
  };

  const getPinchDist = (): number | null => {
    const pts = Array.from(activePointersRef.current.values());
    if (pts.length < 2) return null;
    return Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
  };

  const updateCurtainFromClientX = (clientX: number) => {
    if (!stageRef.current) return;
    const rect = stageRef.current.getBoundingClientRect();
    if (rect.width <= 0) return;
    const pct = Math.max(0, Math.min(100, ((clientX - rect.left) / rect.width) * 100));
    setSplitPct(pct);
  };

  const onStageWheel = (ev: ReactWheelEvent<HTMLDivElement>) => {
    ev.preventDefault();
    setZoomLevel(ev.deltaY < 0 ? zoom * 1.2 : zoom / 1.2);
  };

  const onStagePointerDown = (ev: ReactPointerEvent<HTMLDivElement>) => {
    activePointersRef.current.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });
    setInteracting(true);
    try {
      ev.currentTarget.setPointerCapture(ev.pointerId);
    } catch {
      // ignore
    }
    if (activePointersRef.current.size === 2) {
      draggingCurtainRef.current = false;
      pinchStartDistRef.current = getPinchDist();
      pinchStartZoomRef.current = zoom;
    } else if (activePointersRef.current.size === 1) {
      if (zoom > 1) {
        panStartRef.current = { x: ev.clientX, y: ev.clientY, panX: pan.x, panY: pan.y };
      } else if (mode === 'split' && !holdOriginal) {
        draggingCurtainRef.current = true;
        updateCurtainFromClientX(ev.clientX);
      }
    }
  };

  const onStagePointerMove = (ev: ReactPointerEvent<HTMLDivElement>) => {
    if (draggingCurtainRef.current && stageRef.current) {
      updateCurtainFromClientX(ev.clientX);
      return;
    }
    if (!activePointersRef.current.has(ev.pointerId)) return;
    activePointersRef.current.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });

    if (activePointersRef.current.size >= 2) {
      const dist = getPinchDist();
      if (dist && pinchStartDistRef.current && pinchStartDistRef.current > 10) {
        setZoomLevel(pinchStartZoomRef.current * (dist / pinchStartDistRef.current));
      }
      return;
    }
    if (zoom > 1) {
      const dx = ev.clientX - panStartRef.current.x;
      const dy = ev.clientY - panStartRef.current.y;
      setPan(clampPan(panStartRef.current.panX + dx, panStartRef.current.panY + dy, zoom));
    }
  };

  const onStagePointerUp = (ev: ReactPointerEvent<HTMLDivElement>) => {
    activePointersRef.current.delete(ev.pointerId);
    draggingCurtainRef.current = false;
    if (activePointersRef.current.size < 2) {
      pinchStartDistRef.current = null;
    }
    if (activePointersRef.current.size === 1) {
      const [rem] = Array.from(activePointersRef.current.values());
      panStartRef.current = { x: rem.x, y: rem.y, panX: pan.x, panY: pan.y };
    }
    if (activePointersRef.current.size === 0) {
      setInteracting(false);
    }
    if (ev.currentTarget.hasPointerCapture?.(ev.pointerId)) {
      try {
        ev.currentTarget.releasePointerCapture(ev.pointerId);
      } catch {
        // ignore
      }
    }
  };

  const onCurtainDown = (ev: ReactPointerEvent<HTMLDivElement>) => {
    ev.stopPropagation();
    draggingCurtainRef.current = true;
    setInteracting(true);
    try {
      stageRef.current?.setPointerCapture(ev.pointerId);
    } catch {
      // ignore
    }
  };

  const transformStyle = {
    transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`,
    transformOrigin: 'center center',
    transition: interacting ? 'none' : 'transform 120ms ease-out',
  };

  const onOrigLoadedMetadata = (e: React.SyntheticEvent<HTMLVideoElement>) => {
    const el = e.currentTarget;
    if (Number.isFinite(el.duration) && el.duration > 0) setDuration(el.duration);
    if (el.paused && el.currentTime === 0) {
      try {
        el.currentTime = 0.01;
      } catch {
        // ignore
      }
    }
  };

  const onUpLoadedMetadata = (e: React.SyntheticEvent<HTMLVideoElement>) => {
    const el = e.currentTarget;
    if (el.paused && el.currentTime === 0) {
      try {
        el.currentTime = 0.01;
      } catch {
        // ignore
      }
    }
  };

  const splitHeightClass = isFullscreen ? 'flex-1 min-h-0' : 'h-[260px] sm:h-[360px]';
  const sideHeightClass = isFullscreen ? 'h-full min-h-0' : 'h-[185px] sm:h-[300px]';

  const segStart = preview.start_seconds || 0;
  const segEnd = segStart + (preview.clip_seconds || duration);

  const content = (
    <div
      ref={containerRef}
      className={`preserve-dark rounded-2xl border border-white/[0.1] bg-[#06080D] p-2.5 sm:p-3.5 space-y-2 ${
        pseudoFs
          ? 'fixed inset-0 z-[90] flex flex-col justify-between h-[100dvh] w-screen rounded-none border-0 bg-[#06080D] p-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] space-y-2'
          : nativeFs
          ? 'flex flex-col justify-between w-screen h-[100dvh] rounded-none border-0 p-4 space-y-2'
          : ''
      }`}
    >
      {/* Row 1: Playback, mode, speed cycle & fullscreen */}
      <div className="flex flex-wrap items-center justify-between gap-1.5 text-xs">
        <div className="flex items-center gap-1">
          <button type="button" onClick={togglePlay} className="btn-primary py-1.5 px-2.5 text-xs">
            {playing ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
            <span className="hidden sm:inline">{playing ? 'Pausar' : 'Play'}</span>
          </button>
          <button
            type="button"
            onClick={() => stepFrame(-0.1)}
            className="btn-secondary py-1.5 px-2 text-xs"
            title="Voltar 0.1s"
          >
            <StepBack className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={() => stepFrame(0.1)}
            className="btn-secondary py-1.5 px-2 text-xs"
            title="Avançar 0.1s"
          >
            <StepForward className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={cycleSpeed}
            className="btn-secondary py-1.5 px-2 font-mono text-[11px] text-emerald-300"
            title="Alternar velocidade (1× / 0.5× / 0.25×)"
          >
            {speed}×
          </button>
        </div>

        <div className="flex items-center gap-1">
          <div className="inline-flex rounded-lg border border-white/[0.08] bg-white/[0.03] p-0.5">
            <button
              type="button"
              onClick={() => switchMode('split')}
              className={`rounded-md px-2 py-1 text-[11px] transition ${
                mode === 'split' ? 'bg-violet-500/25 text-violet-200' : 'text-zinc-400 hover:text-zinc-100'
              }`}
            >
              Cortina
            </button>
            <button
              type="button"
              onClick={() => switchMode('side')}
              className={`rounded-md px-2 py-1 text-[11px] transition ${
                mode === 'side' ? 'bg-violet-500/25 text-violet-200' : 'text-zinc-400 hover:text-zinc-100'
              }`}
            >
              Lado a lado
            </button>
          </div>
          <button
            type="button"
            onClick={toggleFullscreen}
            className="btn-secondary py-1.5 px-2 text-xs"
            title={isFullscreen ? 'Sair da tela cheia' : 'Tela cheia'}
          >
            {isFullscreen ? <Minimize className="h-3.5 w-3.5" /> : <Maximize className="h-3.5 w-3.5" />}
          </button>
        </div>
      </div>

      {/* Row 2: Mobile-friendly zoom strip & Hold-for-Original A/B blink */}
      <div className="flex flex-wrap items-center justify-between gap-1.5 text-xs">
        <div className="inline-flex items-center gap-0.5 rounded-lg border border-white/[0.08] bg-white/[0.03] p-0.5">
          <ZoomIn className="h-3 w-3 text-zinc-400 mx-1 hidden sm:inline" />
          <button
            type="button"
            onClick={() => setZoomLevel(zoom - 0.5)}
            className="rounded px-1.5 py-0.5 text-zinc-300 hover:bg-white/[0.08]"
            title="Reduzir zoom"
          >
            <Minus className="h-3 w-3" />
          </button>
          {ZOOM_PRESETS.map((zl) => (
            <button
              key={zl}
              type="button"
              onClick={() => setZoomLevel(zl)}
              className={`rounded px-1.5 py-0.5 font-mono text-[10px] transition ${
                Math.abs(zoom - zl) < 0.08
                  ? 'bg-sky-500/25 text-sky-200'
                  : 'text-zinc-400 hover:text-zinc-100'
              }`}
            >
              {zl}×
            </button>
          ))}
          <button
            type="button"
            onClick={() => setZoomLevel(zoom + 0.5)}
            className="rounded px-1.5 py-0.5 text-zinc-300 hover:bg-white/[0.08]"
            title="Aumentar zoom"
          >
            <Plus className="h-3 w-3" />
          </button>
          <span className="px-1.5 font-mono text-[10px] text-sky-200">
            {zoom.toFixed(1)}×
          </span>
          {zoom > 1 && (
            <button
              type="button"
              onClick={() => setZoomLevel(1)}
              className="rounded px-1 py-0.5 text-zinc-400 hover:text-zinc-100"
              title="Resetar zoom"
            >
              <RotateCcw className="h-3 w-3" />
            </button>
          )}
        </div>

        <div className="flex items-center gap-1.5">
          {mode === 'split' && (
            <button
              type="button"
              onPointerDown={() => setHoldOriginal(true)}
              onPointerUp={() => setHoldOriginal(false)}
              onPointerLeave={() => setHoldOriginal(false)}
              onPointerCancel={() => setHoldOriginal(false)}
              className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-[11px] font-medium select-none touch-none transition ${
                holdOriginal
                  ? 'border-amber-400/50 bg-amber-500/20 text-amber-200'
                  : 'border-white/[0.08] bg-white/[0.03] text-zinc-300 hover:bg-white/[0.08]'
              }`}
              title="Segure para ver 100% Original e solte para comparar"
            >
              <Eye className="h-3 w-3" />
              <span>{holdOriginal ? 'Original' : 'Segurar: Original'}</span>
            </button>
          )}
          {onSaveAsVideo && (
            <button
              type="button"
              disabled={savingVideo}
              onClick={onSaveAsVideo}
              className="inline-flex items-center gap-1 rounded-lg border border-emerald-500/40 bg-emerald-500/15 px-2.5 py-1 text-[11px] font-medium text-emerald-200 hover:bg-emerald-500/25 disabled:opacity-50 transition"
              title="Salva esta prévia upscaled (com áudio original) como um novo arquivo de vídeo"
            >
              {savingVideo ? (
                <Loader2 className="h-3 w-3 animate-spin" />
              ) : (
                <Save className="h-3 w-3" />
              )}
              <span className="hidden sm:inline">{savingVideo ? 'Salvando...' : 'Salvar como vídeo'}</span>
              <span className="sm:hidden">{savingVideo ? '...' : 'Salvar'}</span>
            </button>
          )}
        </div>
      </div>

      {/* Stage */}
      {mode === 'split' ? (
        <div className={isFullscreen ? 'flex-1 min-h-0 flex flex-col gap-1.5' : 'space-y-1.5'}>
          <div
            ref={stageRef}
            onWheel={onStageWheel}
            onPointerDown={onStagePointerDown}
            onPointerMove={onStagePointerMove}
            onPointerUp={onStagePointerUp}
            onPointerCancel={onStagePointerUp}
            className={`relative w-full overflow-hidden rounded-xl bg-black select-none touch-none ${splitHeightClass} ${
              zoom > 1 ? 'cursor-grab active:cursor-grabbing' : 'cursor-ew-resize'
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
                onLoadedMetadata={onOrigLoadedMetadata}
                onError={() => setOrigError(true)}
                className="h-full w-full object-contain pointer-events-none"
                style={transformStyle}
              />
            </div>

            {/* Right: Upscaled (solid bg-black so orig NEVER bleeds through!) */}
            <div
              className="absolute inset-0 bg-black overflow-hidden"
              style={{ clipPath: `inset(0 0 0 ${effectiveSplit}%)` }}
            >
              <video
                ref={upRef}
                src={preview.up_url}
                muted
                loop
                playsInline
                preload="auto"
                onLoadedMetadata={onUpLoadedMetadata}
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

            {/* Wide 44px thumb-friendly draggable curtain handle */}
            {!holdOriginal && (
              <div
                onPointerDown={onCurtainDown}
                className="absolute top-0 bottom-0 z-20 -ml-[22px] w-11 cursor-ew-resize flex items-center justify-center touch-none"
                style={{ left: `${effectiveSplit}%` }}
                title="Arraste para comparar"
              >
                <div className="h-full w-0.5 bg-white/90 shadow" />
                <div className="absolute flex h-8 w-8 items-center justify-center rounded-full border border-white/85 bg-black/80 text-xs font-bold text-white shadow-lg">
                  ⇆
                </div>
              </div>
            )}

            <span className="pointer-events-none absolute top-2 left-2 z-10 rounded bg-black/75 px-1.5 py-0.5 text-[10px] font-medium text-zinc-200">
              Original ({preview.orig_res})
            </span>
            {!holdOriginal && (
              <span className="pointer-events-none absolute top-2 right-2 z-10 rounded bg-violet-600/85 px-1.5 py-0.5 text-[10px] font-medium text-white">
                Novo ({preview.dst_res} · {preview.codec.toUpperCase()})
              </span>
            )}
            <span className="pointer-events-none absolute bottom-2 left-2 z-10 rounded bg-black/65 px-1.5 py-0.5 text-[10px] text-zinc-300">
              {zoom > 1 ? `${zoom.toFixed(1)}× · arraste p/ mover` : 'Arraste p/ comparar · pinça p/ zoom'}
            </span>
          </div>
          <div className="shrink-0 py-1">
            <input
              type="range"
              min={0}
              max={100}
              step={0.5}
              value={effectiveSplit}
              onChange={(e) => {
                setHoldOriginal(false);
                setSplitPct(Number(e.target.value));
              }}
              className="w-full h-7 accent-violet-400 cursor-pointer"
            />
          </div>
        </div>
      ) : (
        <div
          ref={stageRef}
          onWheel={onStageWheel}
          onPointerDown={onStagePointerDown}
          onPointerMove={onStagePointerMove}
          onPointerUp={onStagePointerUp}
          onPointerCancel={onStagePointerUp}
          className={`${
            isFullscreen
              ? 'flex-1 min-h-0 grid grid-cols-1 sm:grid-cols-2 grid-rows-2 sm:grid-rows-1 gap-1.5 sm:gap-2'
              : 'grid grid-cols-1 sm:grid-cols-2 gap-1.5 sm:gap-2'
          } select-none ${zoom > 1 || isFullscreen ? 'touch-none' : 'touch-pan-y'} ${
            zoom > 1 ? 'cursor-grab active:cursor-grabbing' : ''
          }`}
        >
          <div className={`relative rounded-xl bg-black overflow-hidden ${sideHeightClass}`}>
            <video
              ref={origRef}
              src={preview.orig_url}
              muted
              loop
              playsInline
              preload="auto"
              onLoadedMetadata={onOrigLoadedMetadata}
              onError={() => setOrigError(true)}
              className="h-full w-full object-contain pointer-events-none"
              style={transformStyle}
            />
            <span className="pointer-events-none absolute top-1.5 left-1.5 rounded bg-black/75 px-1.5 py-0.5 text-[10px] text-zinc-200">
              Original ({preview.orig_res})
            </span>
          </div>
          <div className={`relative rounded-xl bg-black overflow-hidden ${sideHeightClass}`}>
            <video
              ref={upRef}
              src={preview.up_url}
              muted
              loop
              playsInline
              preload="auto"
              onLoadedMetadata={onUpLoadedMetadata}
              onError={() => setUpError(true)}
              className="h-full w-full object-contain pointer-events-none"
              style={transformStyle}
            />
            {upError && (
              <div className="absolute inset-0 flex items-center justify-center bg-black/90 p-3 text-center text-xs text-amber-300">
                Erro ao decodificar vídeo upscaled.
              </div>
            )}
            <span className="pointer-events-none absolute top-1.5 left-1.5 rounded bg-violet-600/85 px-1.5 py-0.5 text-[10px] text-white">
              Novo ({preview.dst_res} · {preview.codec.toUpperCase()})
            </span>
          </div>
        </div>
      )}

      {/* Timeline scrubber */}
      <div className="shrink-0 flex items-center gap-2 font-mono text-[10px] text-zinc-400">
        <span className="w-9 text-right">{curTime.toFixed(1)}s</span>
        <input
          type="range"
          min={0}
          max={Math.max(0.1, duration)}
          step={0.05}
          value={Math.min(curTime, duration)}
          onChange={(e) => seekBoth(Number(e.target.value))}
          className="flex-1 h-7 accent-emerald-400 cursor-pointer"
        />
        <span className="w-9">{duration.toFixed(1)}s</span>
      </div>

      {/* Metrics strip */}
      <div className="shrink-0 grid grid-cols-2 sm:grid-cols-4 gap-1.5 sm:gap-2 text-[10px] sm:text-[11px]">
        <div className="rounded-lg bg-white/[0.04] px-2 py-1.5">
          <div className="text-zinc-500 text-[9px] sm:text-[10px]">Trecho</div>
          <div className="font-mono text-sky-200 truncate">
            {fmtTimestamp(segStart)} → {fmtTimestamp(segEnd)} · {preview.clip_seconds}s
          </div>
        </div>
        <div className="rounded-lg bg-white/[0.04] px-2 py-1.5">
          <div className="text-zinc-500 text-[9px] sm:text-[10px]">Resolução</div>
          <div className="font-mono text-zinc-200 truncate">
            {preview.orig_res} → {preview.dst_res}
          </div>
        </div>
        <div className="rounded-lg bg-white/[0.04] px-2 py-1.5">
          <div className="text-zinc-500 text-[9px] sm:text-[10px]">Tam. estimado</div>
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
        <div className="rounded-lg bg-white/[0.04] px-2 py-1.5">
          <div className="text-zinc-500 text-[9px] sm:text-[10px]">Tempo real</div>
          <div className="font-mono text-violet-200 truncate">
            {fmtEta(preview.est_total_seconds)}
          </div>
        </div>
      </div>
    </div>
  );

  if (pseudoFs && typeof document !== 'undefined') {
    return createPortal(content, document.body);
  }
  return content;
}
