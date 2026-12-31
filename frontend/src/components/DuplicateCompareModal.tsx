import { useEffect, useRef, useState } from 'react';
import {
  Check,
  Columns2,
  Copy,
  Link2,
  Pause,
  Play,
  RotateCcw,
  RotateCw,
  SlidersHorizontal,
  Trash2,
  Unlink2,
  Volume2,
  VolumeX,
  X,
  ZoomIn,
} from 'lucide-react';
import { api } from '../lib/api';
import { formatBytes, formatVideoDuration } from '../lib/format';
import type { DuplicateGroup, DuplicateItem } from '../lib/types';

function formatShortDate(unixSec: number): string {
  try {
    return new Date(unixSec * 1000).toLocaleDateString('pt-BR', {
      day: '2-digit',
      month: '2-digit',
      year: '2-digit',
    });
  } catch {
    return '';
  }
}

function fmtSec(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) return '0:00';
  const total = Math.floor(sec);
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

interface Props {
  group: DuplicateGroup;
  isVault: boolean;
  leftIdx: number;
  rightIdx: number;
  selectedPaths: Set<string>;
  onChangeSideIdx: (side: 'left' | 'right', idx: number) => void;
  onTogglePath: (path: string) => void;
  onClose: () => void;
}

export function DuplicateCompareModal({
  group,
  isVault,
  leftIdx,
  rightIdx,
  selectedPaths,
  onChangeSideIdx,
  onTogglePath,
  onClose,
}: Props) {
  const left = group.files[leftIdx] || group.files[0];
  const right = group.files[rightIdx] || group.files[1] || group.files[0];
  const bothVideos = Boolean(left.is_video && right.is_video);
  const bothImages = Boolean(left.is_image && right.is_image);

  const leftVideoRef = useRef<HTMLVideoElement>(null);
  const rightVideoRef = useRef<HTMLVideoElement>(null);
  const curtainRef = useRef<HTMLDivElement>(null);

  const [playing, setPlaying] = useState(false);
  const [synced, setSynced] = useState(true);
  const [audioSide, setAudioSide] = useState<'mute' | 'left' | 'right'>('mute');
  const [offsetSec, setOffsetSec] = useState(0); // rightTime = leftTime + offsetSec
  const [currentTime, setCurrentTime] = useState(0);
  const [leftMeta, setLeftMeta] = useState<{ w?: number; h?: number; dur?: number }>({});
  const [rightMeta, setRightMeta] = useState<{ w?: number; h?: number; dur?: number }>({});

  const [imgView, setImgView] = useState<'side' | 'curtain'>('side');
  const [imgZoom, setImgZoom] = useState(false);
  const [curtainPct, setCurtainPct] = useState(50);
  const curtainDraggingRef = useRef(false);

  const streamUrlFor = (item: DuplicateItem) =>
    isVault ? api.vaultOpenDownloadUrl(item.path, true) : api.downloadUrl(item.path, true);

  const thumbUrlFor = (item: DuplicateItem, large = false) =>
    isVault
      ? api.vaultOpenThumbUrl(item.path, large ? 720 : 480)
      : api.thumbUrl(item.path, large ? 720 : 480);

  // Reset video state when switching compared files
  useEffect(() => {
    setPlaying(false);
    setCurrentTime(0);
    setOffsetSec(0);
    setLeftMeta({});
    setRightMeta({});
    leftVideoRef.current?.pause();
    rightVideoRef.current?.pause();
  }, [left.path, right.path]);

  // Pause both on unmount
  useEffect(() => {
    return () => {
      leftVideoRef.current?.pause();
      rightVideoRef.current?.pause();
    };
  }, []);

  // Audio routing (default muted to avoid echo)
  useEffect(() => {
    const lv = leftVideoRef.current;
    const rv = rightVideoRef.current;
    if (lv) lv.muted = audioSide !== 'left';
    if (rv) rv.muted = audioSide !== 'right';
  }, [audioSide, left.path, right.path]);

  const leftDur = leftMeta.dur || left.duration || 0;
  const rightDur = rightMeta.dur || right.duration || 0;
  const maxDur = Math.max(leftDur, rightDur, 0);
  const leftW = leftMeta.w || left.width || null;
  const leftH = leftMeta.h || left.height || null;
  const rightW = rightMeta.w || right.width || null;
  const rightH = rightMeta.h || right.height || null;
  const durDiff = leftDur > 0 && rightDur > 0 ? rightDur - leftDur : 0;

  // Drift correction while playing in Sync mode
  useEffect(() => {
    if (!bothVideos || !playing || !synced) return;
    const id = setInterval(() => {
      const lv = leftVideoRef.current;
      const rv = rightVideoRef.current;
      if (!lv || !rv) return;
      setCurrentTime(lv.currentTime || 0);
      const targetR = Math.max(
        0,
        Math.min(rv.duration || Number.MAX_SAFE_INTEGER, lv.currentTime + offsetSec)
      );
      if (Math.abs(rv.currentTime - targetR) > 0.35 && Number.isFinite(targetR)) {
        try {
          rv.currentTime = targetR;
        } catch {
          // ignore seek errors before buffered
        }
      }
    }, 300);
    return () => clearInterval(id);
  }, [bothVideos, playing, synced, offsetSec]);

  const handlePlayPause = async () => {
    const lv = leftVideoRef.current;
    const rv = rightVideoRef.current;
    if (!lv || !rv) return;
    if (playing) {
      lv.pause();
      rv.pause();
      setPlaying(false);
    } else {
      if (synced) {
        const targetR = Math.max(
          0,
          Math.min(rv.duration || Number.MAX_SAFE_INTEGER, lv.currentTime + offsetSec)
        );
        if (Math.abs(rv.currentTime - targetR) > 0.35 && Number.isFinite(targetR)) {
          try {
            rv.currentTime = targetR;
          } catch {
            // ignore
          }
        }
      }
      await Promise.allSettled([lv.play(), rv.play()]);
      setPlaying(true);
    }
  };

  const handleSeek = (nextSec: number) => {
    const lv = leftVideoRef.current;
    const rv = rightVideoRef.current;
    if (!lv || !rv) return;
    const clampedL = Math.max(0, Math.min(lv.duration || maxDur || nextSec, nextSec));
    setCurrentTime(clampedL);
    try {
      lv.currentTime = clampedL;
    } catch {
      // ignore
    }
    if (synced) {
      const targetR = Math.max(0, Math.min(rv.duration || maxDur || nextSec, clampedL + offsetSec));
      try {
        rv.currentTime = targetR;
      } catch {
        // ignore
      }
    }
  };

  const applyOffset = (nextOffset: number) => {
    const rounded = Math.round(nextOffset * 10) / 10;
    setOffsetSec(rounded);
    const lv = leftVideoRef.current;
    const rv = rightVideoRef.current;
    if (lv && rv) {
      const targetR = Math.max(
        0,
        Math.min(rv.duration || Number.MAX_SAFE_INTEGER, lv.currentTime + rounded)
      );
      try {
        rv.currentTime = targetR;
      } catch {
        // ignore
      }
    }
  };

  const lockCurrentDiff = () => {
    const lv = leftVideoRef.current;
    const rv = rightVideoRef.current;
    if (!lv || !rv) return;
    const diff = Math.round((rv.currentTime - lv.currentTime) * 10) / 10;
    setOffsetSec(diff);
    setSynced(true);
  };

  const updateCurtain = (clientX: number) => {
    const el = curtainRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const pct = ((clientX - rect.left) / rect.width) * 100;
    setCurtainPct(Math.max(4, Math.min(96, pct)));
  };

  const renderCopyMeta = (item: DuplicateItem, idx: number, side: 'left' | 'right') => {
    const other = side === 'left' ? right : left;
    const checked = selectedPaths.has(item.path);
    const w = side === 'left' ? leftW : rightW;
    const h = side === 'left' ? leftH : rightH;
    const dur = side === 'left' ? leftDur : rightDur;
    const sizeDiffPct =
      other && other.size > 0 && other.size !== item.size
        ? Math.round(((item.size - other.size) / other.size) * 100)
        : 0;

    return (
      <div
        className={`rounded-xl border p-3 space-y-2 ${
          checked
            ? 'border-red-500/45 bg-red-500/[0.06]'
            : 'border-emerald-500/35 bg-emerald-500/[0.04]'
        }`}
      >
        {group.files.length > 2 && (
          <select
            className="input-dark py-1 text-[11px]"
            value={idx}
            onChange={(e) => onChangeSideIdx(side, Number(e.target.value))}
          >
            {group.files.map((gf, gi) => (
              <option key={gf.path} value={gi}>
                #{gi + 1} · {gf.name} ({formatBytes(gf.size)})
              </option>
            ))}
          </select>
        )}

        {bothVideos ? (
          <div className="relative aspect-video w-full overflow-hidden rounded-lg bg-black">
            <video
              ref={side === 'left' ? leftVideoRef : rightVideoRef}
              src={streamUrlFor(item)}
              poster={thumbUrlFor(item, false)}
              playsInline
              preload="metadata"
              muted={audioSide !== side}
              controls={!synced}
              onLoadedMetadata={(e) => {
                const v = e.currentTarget;
                const meta = {
                  w: v.videoWidth || undefined,
                  h: v.videoHeight || undefined,
                  dur: Number.isFinite(v.duration) ? v.duration : undefined,
                };
                if (side === 'left') setLeftMeta(meta);
                else setRightMeta(meta);
              }}
              onEnded={() => {
                if (side === 'left' && synced) setPlaying(false);
              }}
              className="h-full w-full object-contain"
            />
            {w && h && (
              <span className="preserve-dark pointer-events-none absolute top-2 left-2 rounded-md bg-black/75 px-1.5 py-0.5 font-mono text-[10px] text-white">
                {w}×{h}
              </span>
            )}
            <span className="preserve-dark pointer-events-none absolute top-2 right-2 rounded-md bg-black/75 px-1.5 py-0.5 font-mono text-[10px] text-white">
              {side === 'left' ? 'ESQ.' : 'DIR.'}
            </span>
            <span className="preserve-dark pointer-events-none absolute bottom-2 right-2 rounded-md bg-black/75 px-1.5 py-0.5 font-mono text-[10px] text-white">
              {formatBytes(item.size)}
              {sizeDiffPct !== 0 ? ` (${sizeDiffPct > 0 ? '+' : ''}${sizeDiffPct}%)` : ''}
            </span>
          </div>
        ) : imgView === 'side' || !bothImages ? (
          <div className="relative aspect-[4/3] w-full overflow-hidden rounded-lg bg-black/70 flex items-center justify-center">
            {item.is_image || item.is_video ? (
              <img
                src={item.is_image ? streamUrlFor(item) : thumbUrlFor(item, true)}
                alt={item.name}
                className={`h-full w-full object-contain transition-transform duration-200 ${
                  imgZoom ? 'scale-150 cursor-zoom-out' : 'cursor-zoom-in'
                }`}
                onClick={() => bothImages && setImgZoom((z) => !z)}
              />
            ) : (
              <Copy className="h-8 w-8 text-zinc-500" />
            )}
            {w && h && (
              <span className="preserve-dark pointer-events-none absolute top-2 left-2 rounded-md bg-black/75 px-1.5 py-0.5 font-mono text-[10px] text-white">
                {w}×{h}
              </span>
            )}
            <span className="preserve-dark pointer-events-none absolute bottom-2 right-2 rounded-md bg-black/75 px-1.5 py-0.5 font-mono text-[10px] text-white">
              {formatBytes(item.size)}
              {sizeDiffPct !== 0 ? ` (${sizeDiffPct > 0 ? '+' : ''}${sizeDiffPct}%)` : ''}
            </span>
          </div>
        ) : null}

        <div className="space-y-1 text-[11px]">
          <div className="truncate font-semibold text-zinc-100" title={item.name}>
            {item.name}
          </div>
          <div className="truncate font-mono text-[10px] text-zinc-500" title={item.path}>
            {item.path}
          </div>
          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 font-mono text-[10px] text-zinc-400">
            {w && h && (
              <span className="text-sky-300">
                {w}×{h}
              </span>
            )}
            {dur > 0 && <span>{formatVideoDuration(dur)}</span>}
            {item.modified > 0 && <span>{formatShortDate(item.modified)}</span>}
            {item.ext && <span className="uppercase">{item.ext}</span>}
          </div>
        </div>

        <div className="grid grid-cols-2 gap-1.5">
          <button
            type="button"
            onClick={() => {
              if (checked) onTogglePath(item.path);
            }}
            className={`inline-flex items-center justify-center gap-1 rounded-lg border py-1.5 text-[11px] font-medium transition ${
              !checked
                ? 'border-emerald-500/45 bg-emerald-500/20 text-emerald-300'
                : 'border-white/[0.08] bg-white/[0.04] text-zinc-400 hover:text-zinc-100'
            }`}
          >
            <Check className="h-3.5 w-3.5" />
            Manter
          </button>
          <button
            type="button"
            onClick={() => {
              if (!checked) onTogglePath(item.path);
            }}
            className={`inline-flex items-center justify-center gap-1 rounded-lg border py-1.5 text-[11px] font-medium transition ${
              checked
                ? 'border-red-500/45 bg-red-500/20 text-red-300'
                : 'border-white/[0.08] bg-white/[0.04] text-zinc-400 hover:text-zinc-100'
            }`}
          >
            <Trash2 className="h-3.5 w-3.5" />
            Apagar
          </button>
        </div>
      </div>
    );
  };

  return (
    <div
      className="fixed inset-0 z-[70] flex items-center justify-center bg-black/85 backdrop-blur-md p-2.5 sm:p-5"
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="glass-card w-full max-w-5xl max-h-[94dvh] overflow-y-auto overscroll-contain p-4 sm:p-5 space-y-3.5"
      >
        {/* Header */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2 min-w-0">
            <Columns2 className="h-4 w-4 text-sky-400 shrink-0" />
            <h4 className="text-sm font-semibold text-zinc-100">
              {bothVideos ? 'Comparação sincronizada de vídeos' : 'Comparação visual lado a lado'}
            </h4>
            <span className="rounded-full border border-violet-500/30 bg-violet-500/15 px-2 py-0.5 font-mono text-[10px] text-violet-200">
              {group.match_type === 'visual'
                ? `~${group.similarity_pct ?? 90}% similar`
                : 'SHA-256 exato'}
            </span>
          </div>

          <div className="flex items-center gap-1.5">
            {bothImages && (
              <>
                <div className="inline-flex rounded-lg border border-white/[0.08] bg-white/[0.04] p-0.5 text-[11px]">
                  <button
                    type="button"
                    onClick={() => setImgView('side')}
                    className={`rounded-md px-2 py-0.5 font-medium transition ${
                      imgView === 'side' ? 'bg-sky-500/20 text-sky-200' : 'text-zinc-400'
                    }`}
                  >
                    Lado a lado
                  </button>
                  <button
                    type="button"
                    onClick={() => setImgView('curtain')}
                    className={`rounded-md px-2 py-0.5 font-medium transition ${
                      imgView === 'curtain' ? 'bg-sky-500/20 text-sky-200' : 'text-zinc-400'
                    }`}
                  >
                    Cortina
                  </button>
                </div>
                <button
                  type="button"
                  onClick={() => setImgZoom((z) => !z)}
                  className={`btn-secondary py-1 px-2 text-[11px] ${
                    imgZoom ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300' : ''
                  }`}
                  title="Alternar zoom 1× / 1.5×"
                >
                  <ZoomIn className="h-3.5 w-3.5" />
                  <span>{imgZoom ? '1.5×' : '1×'}</span>
                </button>
              </>
            )}
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg p-1.5 text-zinc-400 hover:bg-white/[0.08] hover:text-zinc-100"
              aria-label="Fechar comparador"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Summary diff strip */}
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 rounded-xl border border-white/[0.08] bg-white/[0.03] px-3 py-2 text-[11px] font-mono text-zinc-300">
          <span>
            Res.:{' '}
            <strong className="text-zinc-100">
              {leftW && leftH ? `${leftW}×${leftH}` : '—'}
            </strong>{' '}
            vs{' '}
            <strong className="text-zinc-100">
              {rightW && rightH ? `${rightW}×${rightH}` : '—'}
            </strong>
          </span>
          <span>
            Tamanho: <strong className="text-zinc-100">{formatBytes(left.size)}</strong> vs{' '}
            <strong className="text-zinc-100">{formatBytes(right.size)}</strong>
          </span>
          {bothVideos && (
            <span className="inline-flex flex-wrap items-center gap-1.5">
              <span>
                Duração:{' '}
                <strong className="text-zinc-100">
                  {leftDur > 0 ? formatVideoDuration(leftDur) : '—'}
                </strong>{' '}
                vs{' '}
                <strong className="text-zinc-100">
                  {rightDur > 0 ? formatVideoDuration(rightDur) : '—'}
                </strong>
              </span>
              {Math.abs(durDiff) >= 0.4 && (
                <span className="rounded-full border border-amber-500/35 bg-amber-500/15 px-2 py-0.5 text-[10px] font-sans font-medium text-amber-200">
                  Δ {durDiff > 0 ? '+' : ''}
                  {durDiff.toFixed(1)}s (possível vinheta/corte)
                </span>
              )}
            </span>
          )}
        </div>

        {/* Image Curtain Mode */}
        {bothImages && imgView === 'curtain' && (
          <div
            ref={curtainRef}
            onPointerDown={(e) => {
              curtainDraggingRef.current = true;
              e.currentTarget.setPointerCapture?.(e.pointerId);
              updateCurtain(e.clientX);
            }}
            onPointerMove={(e) => {
              if (curtainDraggingRef.current) updateCurtain(e.clientX);
            }}
            onPointerUp={() => {
              curtainDraggingRef.current = false;
            }}
            onPointerCancel={() => {
              curtainDraggingRef.current = false;
            }}
            className="relative aspect-[4/3] max-h-[55vh] w-full overflow-hidden rounded-xl border border-white/[0.12] bg-black select-none touch-none cursor-ew-resize"
          >
            <img
              src={streamUrlFor(left)}
              alt={left.name}
              draggable={false}
              className={`absolute inset-0 h-full w-full object-contain transition-transform duration-200 ${
                imgZoom ? 'scale-150' : ''
              }`}
            />
            <div
              className="absolute inset-0 overflow-hidden"
              style={{ clipPath: `inset(0 0 0 ${curtainPct}%)` }}
            >
              <img
                src={streamUrlFor(right)}
                alt={right.name}
                draggable={false}
                className={`h-full w-full object-contain transition-transform duration-200 ${
                  imgZoom ? 'scale-150' : ''
                }`}
              />
            </div>
            <div
              className="pointer-events-none absolute top-0 bottom-0 w-0.5 bg-white shadow-[0_0_10px_rgba(0,0,0,0.85)]"
              style={{ left: `${curtainPct}%` }}
            />
            <div
              className="pointer-events-none absolute top-1/2 -translate-x-1/2 -translate-y-1/2 flex h-8 w-8 items-center justify-center rounded-full bg-white text-zinc-900 shadow-lg text-xs font-bold"
              style={{ left: `${curtainPct}%` }}
            >
              ↔
            </div>
            <span className="preserve-dark pointer-events-none absolute top-2 left-2 rounded-md bg-black/70 px-2 py-0.5 font-mono text-[10px] text-white">
              ESQ. {leftW && leftH ? `${leftW}×${leftH}` : ''}
            </span>
            <span className="preserve-dark pointer-events-none absolute top-2 right-2 rounded-md bg-black/70 px-2 py-0.5 font-mono text-[10px] text-white">
              DIR. {rightW && rightH ? `${rightW}×${rightH}` : ''}
            </span>
          </div>
        )}

        {/* Side-by-side grid */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          {renderCopyMeta(left, leftIdx, 'left')}
          {renderCopyMeta(right, rightIdx, 'right')}
        </div>

        {/* Synchronized video controls */}
        {bothVideos && (
          <div className="rounded-xl border border-white/[0.1] bg-white/[0.03] p-3 space-y-2.5">
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={handlePlayPause}
                className="btn-primary py-1.5 px-3 text-xs"
              >
                {playing ? (
                  <Pause className="h-3.5 w-3.5 fill-current" />
                ) : (
                  <Play className="h-3.5 w-3.5 fill-current" />
                )}
                <span>{playing ? 'Pausar ambos' : 'Reproduzir ambos'}</span>
              </button>
              <button
                type="button"
                onClick={() => handleSeek(Math.max(0, currentTime - 5))}
                className="btn-secondary py-1.5 px-2.5 text-xs"
                title="Voltar 5 segundos"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                <span>-5s</span>
              </button>
              <button
                type="button"
                onClick={() => handleSeek(currentTime + 5)}
                className="btn-secondary py-1.5 px-2.5 text-xs"
                title="Avançar 5 segundos"
              >
                <RotateCw className="h-3.5 w-3.5" />
                <span>+5s</span>
              </button>

              <div className="inline-flex rounded-lg border border-white/[0.08] bg-white/[0.04] p-0.5 text-[11px] ml-auto">
                {(
                  [
                    { id: 'mute', label: 'Mudo', icon: VolumeX },
                    { id: 'left', label: 'Áudio Esq.', icon: Volume2 },
                    { id: 'right', label: 'Áudio Dir.', icon: Volume2 },
                  ] as const
                ).map(({ id, label, icon: Icon }) => (
                  <button
                    key={id}
                    type="button"
                    onClick={() => setAudioSide(id)}
                    className={`inline-flex items-center gap-1 rounded-md px-2 py-1 font-medium transition ${
                      audioSide === id
                        ? 'bg-emerald-500/20 text-emerald-300'
                        : 'text-zinc-400 hover:text-zinc-100'
                    }`}
                  >
                    <Icon className="h-3 w-3" />
                    <span className="hidden sm:inline">{label}</span>
                    <span className="sm:hidden">
                      {id === 'mute' ? 'Off' : id === 'left' ? 'E' : 'D'}
                    </span>
                  </button>
                ))}
              </div>
            </div>

            {maxDur > 0 && (
              <div className="flex items-center gap-2.5">
                <span className="w-10 text-right font-mono text-[10px] text-zinc-400">
                  {fmtSec(currentTime)}
                </span>
                <input
                  type="range"
                  min={0}
                  max={Math.max(1, leftDur || maxDur)}
                  step={0.1}
                  value={Math.min(currentTime, Math.max(1, leftDur || maxDur))}
                  onChange={(e) => handleSeek(Number(e.target.value))}
                  className="flex-1 accent-emerald-400 cursor-pointer"
                />
                <span className="w-10 font-mono text-[10px] text-zinc-400">
                  {fmtSec(leftDur || maxDur)}
                </span>
              </div>
            )}

            {/* Intro / Vinheta sync & offset controls */}
            <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-white/[0.07] text-[11px]">
              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setSynced((s) => !s)}
                  className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 font-medium transition ${
                    synced
                      ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300'
                      : 'border-amber-500/40 bg-amber-500/15 text-amber-200'
                  }`}
                >
                  {synced ? <Link2 className="h-3 w-3" /> : <Unlink2 className="h-3 w-3" />}
                  <span>{synced ? 'Sincronizado' : 'Livre (ajuste manual)'}</span>
                </button>
                {!synced && (
                  <button
                    type="button"
                    onClick={lockCurrentDiff}
                    className="btn-secondary py-1 px-2.5 text-[11px] border-sky-500/35 text-sky-300"
                  >
                    Travar diferença atual
                  </button>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-1">
                <SlidersHorizontal className="h-3 w-3 text-zinc-500 mr-0.5" />
                <span className="text-zinc-400 mr-1">
                  Desloc. Dir.:{' '}
                  <strong className="font-mono text-zinc-100">
                    {offsetSec > 0 ? `+${offsetSec.toFixed(1)}s` : `${offsetSec.toFixed(1)}s`}
                  </strong>
                </span>
                {[-5, -1, 0, 1, 5].map((delta) => (
                  <button
                    key={delta}
                    type="button"
                    onClick={() => applyOffset(delta === 0 ? 0 : offsetSec + delta)}
                    className="rounded-md border border-white/[0.1] bg-white/[0.04] px-1.5 py-0.5 font-mono text-[10px] text-zinc-200 hover:bg-white/[0.1]"
                  >
                    {delta === 0 ? '0s' : `${delta > 0 ? '+' : ''}${delta}s`}
                  </button>
                ))}
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
