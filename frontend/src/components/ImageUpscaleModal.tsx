import { FormEvent, PointerEvent, TouchEvent, WheelEvent, useEffect, useMemo, useRef, useState } from 'react';
import {
  Clock,
  Columns,
  Cpu,
  Eye,
  Loader2,
  Lock,
  Monitor,
  MoveHorizontal,
  RotateCcw,
  Sparkles,
  Wand2,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { ApiError, api } from '../lib/api';
import { formatBytes } from '../lib/format';
import type {
  ImageUpscaleApplyResult,
  ImageUpscaleEstimate,
  ImageUpscaleFormat,
  ImageUpscalePreview,
  ImageUpscaleProfile,
  UpscaleAiModel,
  UpscaleExecutionTarget,
  UpscaleOutputMode,
} from '../lib/types';

interface Props {
  open: boolean;
  source: 'files' | 'vault';
  filePath: string;
  fileName: string;
  fileSize: number;
  onClose: () => void;
  onApplied: (res: ImageUpscaleApplyResult) => void;
  onNotify: (type: 'ok' | 'err', text: string) => void;
  onError: (err: unknown) => void;
}

export function ImageUpscaleModal({
  open,
  source,
  filePath,
  fileName,
  fileSize,
  onClose,
  onApplied,
  onNotify,
  onError,
}: Props) {
  const [scale, setScale] = useState<2 | 4>(2);
  const [profile, setProfile] = useState<ImageUpscaleProfile>('ai');
  const [aiModel, setAiModel] = useState<UpscaleAiModel>('auto');
  const [execTarget, setExecTarget] = useState<UpscaleExecutionTarget>('auto');
  const [fmt, setFmt] = useState<ImageUpscaleFormat>('same');
  const [outputMode, setOutputMode] = useState<UpscaleOutputMode>('alongside');

  const [estimate, setEstimate] = useState<ImageUpscaleEstimate | null>(null);
  const [estLoading, setEstLoading] = useState(false);
  const [estErr, setEstErr] = useState('');

  const [preview, setPreview] = useState<ImageUpscalePreview | null>(null);
  const [previewing, setPreviewing] = useState(false);
  const [previewErr, setPreviewErr] = useState('');
  const [applying, setApplying] = useState(false);
  const [busyElapsedSec, setBusyElapsedSec] = useState(0);

  useEffect(() => {
    if (!previewing && !applying) {
      setBusyElapsedSec(0);
      return;
    }
    const t0 = Date.now();
    const id = window.setInterval(() => {
      setBusyElapsedSec(Math.floor((Date.now() - t0) / 1000));
    }, 1000);
    return () => window.clearInterval(id);
  }, [previewing, applying]);

  // Comparator view state
  const [cmpMode, setCmpMode] = useState<'curtain' | 'side'>('curtain');
  const [splitPct, setSplitPct] = useState(50);
  const [holdingOrig, setHoldingOrig] = useState(false);
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const panDragRef = useRef<{ x: number; y: number; px: number; py: number } | null>(null);
  const pinchDistRef = useRef<{ dist: number; zoom: number } | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const activePreviewIdRef = useRef<string | null>(null);

  useEffect(() => {
    activePreviewIdRef.current = preview?.preview_id || null;
  }, [preview?.preview_id]);

  useEffect(() => {
    if (!open || !filePath) return;
    setScale(2);
    setAiModel('auto');
    setExecTarget('auto');
    setFmt('same');
    setOutputMode('alongside');
    setPreview(null);
    setPreviewErr('');
    setEstimate(null);
    setEstErr('');
    setEstLoading(true);
    setZoom(1);
    setPan({ x: 0, y: 0 });
    setSplitPct(50);
    setCmpMode('curtain');
    let alive = true;
    const req =
      source === 'vault'
        ? api.vaultOpenEstimateImageUpscale(filePath)
        : api.estimateImageUpscale(filePath);
    req
      .then((res) => {
        if (!alive) return;
        setEstimate(res);
        setProfile(res.ai_available ? 'ai' : 'photo');
      })
      .catch((err) => {
        if (!alive) return;
        if (err instanceof ApiError && err.status === 423) {
          onError(err);
          return;
        }
        setEstErr(err instanceof Error ? err.message : 'Erro ao analisar imagem.');
      })
      .finally(() => {
        if (alive) setEstLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [open, source, filePath]);

  const discardPreview = () => {
    const pid = activePreviewIdRef.current;
    if (pid) {
      api.deleteImageUpscalePreview(pid).catch(() => {});
    }
    setPreview(null);
    setPreviewErr('');
    setZoom(1);
    setPan({ x: 0, y: 0 });
  };

  const handleClose = () => {
    if (applying || previewing) return;
    const pid = activePreviewIdRef.current;
    if (pid) {
      api.deleteImageUpscalePreview(pid).catch(() => {});
    }
    onClose();
  };

  const scaleEst = useMemo(() => {
    return estimate?.scales?.[String(scale) as '2' | '4'] || null;
  }, [estimate, scale]);

  const profileEst = useMemo(() => {
    const raw = scaleEst?.profiles?.[profile];
    if (!raw) return null;
    if (profile === 'ai') {
      const mSec = raw.model_seconds?.[aiModel];
      const rmSec = raw.remote_model_seconds?.[aiModel];
      return {
        ...raw,
        seconds: typeof mSec === 'number' ? mSec : raw.seconds,
        remote_seconds: rmSec !== undefined ? rmSec : raw.remote_seconds,
      };
    }
    return raw;
  }, [scaleEst, profile, aiModel]);

  const compatOnlineWorkers = useMemo(() => {
    const list = estimate?.online_workers || [];
    const scoped = source === 'vault' ? list.filter((w) => w.allow_vault) : list;
    return scoped.filter((w) => w.enabled !== false);
  }, [estimate?.online_workers, source]);

  const hasRemoteAi = useMemo(
    () => compatOnlineWorkers.some((w) => w.ai_available),
    [compatOnlineWorkers]
  );

  const effectiveBlocked = useMemo(() => {
    if (!profileEst) return null;
    if (execTarget === 'local') return profileEst.blocked;
    if (execTarget === 'remote') return profileEst.remote_blocked || null;
    if (!profileEst.blocked) return null;
    if (profileEst.remote_seconds && profileEst.remote_seconds > 0) return null;
    return profileEst.blocked;
  }, [profileEst, execTarget]);

  const isBlocked = Boolean(effectiveBlocked);

  const handleGeneratePreview = async () => {
    setPreviewErr('');
    setPreviewing(true);
    try {
      if (preview?.preview_id) {
        api.deleteImageUpscalePreview(preview.preview_id).catch(() => {});
      }
      const res =
        source === 'vault'
          ? await api.vaultOpenPreviewImageUpscale({
              path: filePath,
              scale,
              profile,
              fmt,
              ai_model: aiModel,
              execution_target: execTarget,
            })
          : await api.previewImageUpscale({
              path: filePath,
              scale,
              profile,
              fmt,
              ai_model: aiModel,
              execution_target: execTarget,
            });
      setPreview(res);
      setZoom(1);
      setPan({ x: 0, y: 0 });
      setSplitPct(50);
    } catch (err) {
      if (err instanceof ApiError && err.status === 423) {
        onError(err);
        return;
      }
      setPreviewErr(err instanceof Error ? err.message : 'Erro ao gerar prévia.');
    } finally {
      setPreviewing(false);
    }
  };

  const handleApply = async (e: FormEvent) => {
    e.preventDefault();
    setApplying(true);
    try {
      const matchPreview =
        preview &&
        preview.scale === scale &&
        preview.profile === profile &&
        preview.fmt === fmt
          ? preview.preview_id
          : null;
      const res =
        source === 'vault'
          ? await api.vaultOpenApplyImageUpscale({
              path: filePath,
              scale,
              profile,
              fmt,
              output_mode: outputMode,
              preview_id: matchPreview,
              ai_model: aiModel,
              execution_target: execTarget,
            })
          : await api.applyImageUpscale({
              path: filePath,
              scale,
              profile,
              fmt,
              output_mode: outputMode,
              preview_id: matchPreview,
              ai_model: aiModel,
              execution_target: execTarget,
            });
      if (preview?.preview_id) {
        api.deleteImageUpscalePreview(preview.preview_id).catch(() => {});
      }
      onNotify(
        'ok',
        `Imagem salva: ${res.output_name} (${res.orig_res} → ${res.dst_res}${res.reused_preview ? ' · instantâneo' : ''})`
      );
      onApplied(res);
      onClose();
    } catch (err) {
      onError(err);
    } finally {
      setApplying(false);
    }
  };

  const clampPan = (nx: number, ny: number, z: number) => {
    if (z <= 1) return { x: 0, y: 0 };
    const rect = stageRef.current?.getBoundingClientRect();
    const maxX = rect ? (rect.width * (z - 1)) / 2 : 300;
    const maxY = rect ? (rect.height * (z - 1)) / 2 : 200;
    return {
      x: Math.max(-maxX, Math.min(maxX, nx)),
      y: Math.max(-maxY, Math.min(maxY, ny)),
    };
  };

  const onWheel = (e: WheelEvent<HTMLDivElement>) => {
    if (!preview) return;
    e.preventDefault();
    const nextZ = Math.max(1, Math.min(6, +(zoom + (e.deltaY < 0 ? 0.4 : -0.4)).toFixed(2)));
    setZoom(nextZ);
    setPan((p) => clampPan(p.x, p.y, nextZ));
  };

  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (zoom <= 1) return;
    panDragRef.current = { x: e.clientX, y: e.clientY, px: pan.x, py: pan.y };
  };

  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    if (!panDragRef.current) return;
    const dx = e.clientX - panDragRef.current.x;
    const dy = e.clientY - panDragRef.current.y;
    setPan(clampPan(panDragRef.current.px + dx, panDragRef.current.py + dy, zoom));
  };

  const onPointerUp = () => {
    panDragRef.current = null;
  };

  const onTouchStart = (e: TouchEvent<HTMLDivElement>) => {
    if (e.touches.length === 2) {
      const dx = e.touches[0].clientX - e.touches[1].clientX;
      const dy = e.touches[0].clientY - e.touches[1].clientY;
      pinchDistRef.current = { dist: Math.hypot(dx, dy), zoom };
    }
  };

  const onTouchMove = (e: TouchEvent<HTMLDivElement>) => {
    if (e.touches.length === 2 && pinchDistRef.current) {
      const dx = e.touches[0].clientX - e.touches[1].clientX;
      const dy = e.touches[0].clientY - e.touches[1].clientY;
      const ratio = Math.hypot(dx, dy) / Math.max(1, pinchDistRef.current.dist);
      const nextZ = Math.max(1, Math.min(6, +(pinchDistRef.current.zoom * ratio).toFixed(2)));
      setZoom(nextZ);
      setPan((p) => clampPan(p.x, p.y, nextZ));
    }
  };

  const onTouchEnd = () => {
    pinchDistRef.current = null;
  };

  if (!open) return null;

  const transformStyle = {
    transform: `translate3d(${pan.x}px, ${pan.y}px, 0) scale(${zoom})`,
    transformOrigin: 'center center',
  };

  const profiles: { id: ImageUpscaleProfile; label: string; sub: string }[] = [
    { id: 'ai', label: 'IA Neural', sub: 'Real-ESRGAN' },
    { id: 'photo', label: 'Foto HD+', sub: 'Denoise + Nitidez' },
    { id: 'fast', label: 'Rápido', sub: 'Lanczos + CAS' },
  ];

  return (
    <div
      className="fixed inset-0 z-[70] flex items-center justify-center bg-black/80 backdrop-blur-sm p-3 sm:p-4 overflow-y-auto"
      onClick={handleClose}
    >
      <form
        onSubmit={handleApply}
        onClick={(e) => e.stopPropagation()}
        className={`glass-card w-full ${preview ? 'max-w-4xl' : 'max-w-lg'} max-h-[92vh] overflow-y-auto p-4 sm:p-5 space-y-4 my-auto transition-all`}
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <Sparkles className="h-4 w-4 text-sky-400 shrink-0" />
            <h3 className="text-sm font-semibold text-zinc-100 truncate">
              Ampliar Imagem (IA / HD+)
            </h3>
            {source === 'vault' && (
              <span className="inline-flex items-center gap-1 rounded-full border border-amber-500/30 bg-amber-500/10 px-2 py-0.5 text-[10px] font-medium text-amber-200 shrink-0">
                <Lock className="h-2.5 w-2.5" /> Cofre
              </span>
            )}
            {estimate?.ai_available && (
              <span className="hidden sm:inline rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 text-[10px] font-medium text-emerald-300 shrink-0">
                IA: {estimate.ai_device || 'OK'}
              </span>
            )}
          </div>
          <button
            type="button"
            disabled={applying || previewing}
            onClick={handleClose}
            className="text-zinc-400 hover:text-zinc-100"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="rounded-xl border border-white/[0.08] bg-white/[0.04] px-3 py-2 text-xs text-zinc-300 space-y-0.5">
          <div className="truncate font-medium">{fileName}</div>
          <div className="flex flex-wrap items-center gap-2 font-mono text-[11px] text-zinc-400">
            <span>{formatBytes(fileSize)}</span>
            {estLoading && (
              <span className="inline-flex items-center gap-1 text-zinc-500">
                <Loader2 className="h-3 w-3 animate-spin" /> analisando...
              </span>
            )}
            {estimate && (
              <>
                <span>· {estimate.orig_res}</span>
                <span>· {estimate.format}</span>
                {scaleEst && <span className="text-sky-300">→ {scaleEst.dst_res}</span>}
              </>
            )}
          </div>
        </div>

        {estErr && (
          <div className="rounded-xl border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-300">
            {estErr}
          </div>
        )}

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div className="space-y-1.5">
            <label className="text-xs text-zinc-400">Escala</label>
            <div className="grid grid-cols-2 gap-1.5 text-xs">
              {([2, 4] as const).map((s) => {
                const sEst = estimate?.scales?.[String(s) as '2' | '4'];
                const blocked = Boolean(sEst?.blocked);
                return (
                  <button
                    key={s}
                    type="button"
                    disabled={blocked}
                    onClick={() => {
                      setScale(s);
                      discardPreview();
                    }}
                    className={`rounded-xl border px-2 py-2 text-center transition disabled:opacity-40 disabled:cursor-not-allowed ${
                      scale === s
                        ? 'border-sky-500/45 bg-sky-500/15 text-sky-200'
                        : 'border-white/[0.08] bg-white/[0.03] text-zinc-400 hover:text-zinc-100'
                    }`}
                  >
                    <div className="font-semibold">{s}×</div>
                    <div className="font-mono text-[10px] opacity-80 truncate">
                      {blocked ? 'Acima do limite' : sEst?.dst_res || '—'}
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="space-y-1.5">
            <label className="text-xs text-zinc-400">Formato de saída</label>
            <div className="grid grid-cols-4 gap-1 text-xs">
              {(
                [
                  { id: 'same', label: 'Igual' },
                  { id: 'jpg', label: 'JPG' },
                  { id: 'png', label: 'PNG' },
                  { id: 'webp', label: 'WebP' },
                ] as const
              ).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => {
                    setFmt(opt.id);
                    discardPreview();
                  }}
                  className={`rounded-xl border px-1.5 py-2 text-center font-medium transition ${
                    fmt === opt.id
                      ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300'
                      : 'border-white/[0.08] bg-white/[0.03] text-zinc-400 hover:text-zinc-100'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>
        </div>

        <div className="space-y-1.5">
          <label className="text-xs text-zinc-400">Modo de ampliação</label>
          <div className="grid grid-cols-3 gap-1.5 text-xs">
            {profiles.map((opt) => {
              const pEst = scaleEst?.profiles?.[opt.id];
              const blocked = Boolean(pEst?.blocked);
              return (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => {
                    setProfile(opt.id);
                    discardPreview();
                  }}
                  title={pEst?.blocked || opt.sub}
                  className={`rounded-xl border px-2.5 py-2 text-left transition ${
                    profile === opt.id
                      ? blocked
                        ? 'border-red-500/45 bg-red-500/10 text-red-200'
                        : opt.id === 'ai'
                        ? 'border-amber-400/50 bg-amber-500/15 text-amber-200'
                        : 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300'
                      : blocked
                      ? 'border-white/[0.05] bg-white/[0.01] text-zinc-500 opacity-60'
                      : 'border-white/[0.08] bg-white/[0.03] text-zinc-400 hover:text-zinc-100'
                  }`}
                >
                  <div className="font-semibold truncate">{opt.label}</div>
                  <div className="flex items-center justify-between gap-1 text-[10px] opacity-80">
                    <span className="truncate">{opt.sub}</span>
                    {pEst && !blocked && (
                      <span className="font-mono shrink-0">
                        ~{opt.id === 'ai' ? (pEst.model_seconds?.[aiModel] ?? pEst.seconds) : pEst.seconds}s
                      </span>
                    )}
                    {blocked && <span className="shrink-0">Indisp.</span>}
                  </div>
                </button>
              );
            })}
          </div>
          {isBlocked && (
            <div className="rounded-xl border border-amber-500/35 bg-amber-500/10 px-3 py-1.5 text-[11px] text-amber-200">
              {effectiveBlocked}
            </div>
          )}
        </div>

        {/* Modelo de IA (Multi-modelo fotorrealista) */}
        {profile === 'ai' && (
          <div className="space-y-1.5">
            <label className="text-xs text-zinc-400">Modelo de IA</label>
            <div className="grid grid-cols-2 sm:grid-cols-5 gap-1.5 text-[11px]">
              {(
                [
                  { id: 'auto', label: 'Auto', sub: hasRemoteAi ? 'PC: Máx Det.' : 'Cel: Realista' },
                  { id: 'high_fidelity', label: 'Máx Detalhe', sub: 'High-Fidelity' },
                  { id: 'general_v3', label: 'Realista', sub: 'General v3' },
                  { id: 'lsdir_compact', label: 'Leve', sub: 'LSDIR Compact' },
                  { id: 'anime_fast', label: 'Anime', sub: 'Rápido 2×' },
                ] as const
              ).map((m) => (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => {
                    setAiModel(m.id);
                    discardPreview();
                  }}
                  className={`rounded-xl border px-2 py-1.5 text-left transition ${
                    aiModel === m.id
                      ? 'border-amber-400/50 bg-amber-500/15 text-amber-200'
                      : 'border-white/[0.08] bg-white/[0.03] text-zinc-400 hover:text-zinc-100'
                  }`}
                >
                  <div className="font-semibold truncate">{m.label}</div>
                  <div className="text-[9px] opacity-75 truncate">{m.sub}</div>
                </button>
              ))}
            </div>
            {aiModel === 'high_fidelity' && (execTarget === 'local' || !hasRemoteAi) && (
              <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-2.5 py-1.5 text-[10px] text-amber-200">
                O modelo <strong>Máx Detalhe (32 MB)</strong> é pesado no celular. Para rapidez sem travar, use <strong>Realista</strong> ou um <strong>Worker PC</strong>.
              </div>
            )}
          </div>
        )}

        {/* Onde processar (Servidor vs Worker PC) */}
        <div className="space-y-1.5">
          <div className="flex items-center justify-between gap-2">
            <label className="text-xs text-zinc-400">Onde processar</label>
            <span className={`inline-flex items-center gap-1 text-[10px] font-medium ${compatOnlineWorkers.length > 0 ? 'text-sky-300' : 'text-zinc-500'}`}>
              <span className={`h-1.5 w-1.5 rounded-full ${compatOnlineWorkers.length > 0 ? 'bg-sky-400 animate-pulse' : 'bg-zinc-600'}`} />
              {compatOnlineWorkers.length > 0 ? `${compatOnlineWorkers.length} Worker PC online` : 'Apenas este servidor'}
            </span>
          </div>
          <div className="grid grid-cols-3 gap-1.5 text-xs">
            {(
              [
                { id: 'auto', label: 'Automático', sub: 'Prefere PC' },
                { id: 'local', label: 'Este servidor', sub: 'Direto aqui' },
                { id: 'remote', label: 'Worker PC', sub: 'Zero-rastro' },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => {
                  setExecTarget(opt.id);
                  discardPreview();
                }}
                className={`rounded-xl border px-2 py-1.5 text-center transition ${
                  execTarget === opt.id
                    ? opt.id === 'remote'
                      ? 'border-sky-500/45 bg-sky-500/15 text-sky-200'
                      : 'border-violet-500/45 bg-violet-500/15 text-violet-200'
                    : 'border-white/[0.08] bg-white/[0.03] text-zinc-400 hover:text-zinc-100'
                }`}
              >
                <div className="font-semibold text-[11px]">{opt.label}</div>
                <div className="text-[9px] opacity-75">{opt.sub}</div>
              </button>
            ))}
          </div>
          {profileEst && (
            <div className="grid grid-cols-2 gap-1.5 font-mono text-[11px]">
              <div className="flex items-center justify-between rounded-lg border border-white/[0.06] bg-black/20 px-2 py-1">
                <span className="inline-flex items-center gap-1 text-zinc-300 font-sans text-[11px]">
                  <Cpu className="h-3 w-3 text-violet-300" /> Servidor
                </span>
                <span>{profileEst.seconds > 0 ? `~${profileEst.seconds}s` : '—'}</span>
              </div>
              <div className="flex items-center justify-between rounded-lg border border-white/[0.06] bg-black/20 px-2 py-1">
                <span className="inline-flex items-center gap-1 text-zinc-300 font-sans text-[11px] truncate">
                  <Monitor className="h-3 w-3 text-sky-300 shrink-0" />
                  <span className="truncate">{profileEst.remote_worker_name || 'Worker PC'}</span>
                </span>
                <span>{profileEst.remote_seconds ? `~${profileEst.remote_seconds}s` : 'offline'}</span>
              </div>
            </div>
          )}
        </div>

        <div className="space-y-1.5">
          <label className="text-xs text-zinc-400">Onde salvar a cópia</label>
          <div className="grid grid-cols-2 gap-2 text-xs">
            <button
              type="button"
              onClick={() => setOutputMode('alongside')}
              className={`rounded-xl border px-3 py-1.5 font-medium transition ${
                outputMode === 'alongside'
                  ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300'
                  : 'border-white/[0.08] bg-white/[0.03] text-zinc-400 hover:text-zinc-100'
              }`}
            >
              Mesma pasta
            </button>
            <button
              type="button"
              onClick={() => setOutputMode('subfolder')}
              className={`rounded-xl border px-3 py-1.5 font-medium transition ${
                outputMode === 'subfolder'
                  ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300'
                  : 'border-white/[0.08] bg-white/[0.03] text-zinc-400 hover:text-zinc-100'
              }`}
            >
              Subpasta Upscaled/
            </button>
          </div>
        </div>

        {previewErr && (
          <div className="rounded-xl border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-300">
            {previewErr}
          </div>
        )}

        {preview && (
          <div className="preserve-dark space-y-2 rounded-xl border border-white/[0.08] bg-[#07090E] p-2.5 sm:p-3">
            <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setCmpMode('curtain')}
                  className={`inline-flex items-center gap-1 rounded-lg border px-2 py-1 ${
                    cmpMode === 'curtain'
                      ? 'border-sky-500/45 bg-sky-500/15 text-sky-200'
                      : 'border-white/[0.08] text-zinc-400'
                  }`}
                >
                  <MoveHorizontal className="h-3 w-3" /> Cortina
                </button>
                <button
                  type="button"
                  onClick={() => setCmpMode('side')}
                  className={`inline-flex items-center gap-1 rounded-lg border px-2 py-1 ${
                    cmpMode === 'side'
                      ? 'border-sky-500/45 bg-sky-500/15 text-sky-200'
                      : 'border-white/[0.08] text-zinc-400'
                  }`}
                >
                  <Columns className="h-3 w-3" /> Lado a lado
                </button>
                <button
                  type="button"
                  onPointerDown={() => setHoldingOrig(true)}
                  onPointerUp={() => setHoldingOrig(false)}
                  onPointerLeave={() => setHoldingOrig(false)}
                  onPointerCancel={() => setHoldingOrig(false)}
                  className="inline-flex items-center gap-1 rounded-lg border border-white/[0.08] px-2 py-1 text-zinc-300 active:bg-amber-500/20 select-none"
                >
                  <Eye className="h-3 w-3" /> Segurar: Original
                </button>
              </div>
              <div className="flex items-center gap-1 font-mono text-zinc-300">
                <button
                  type="button"
                  onClick={() => {
                    const nz = Math.max(1, +(zoom - 0.5).toFixed(1));
                    setZoom(nz);
                    setPan((p) => clampPan(p.x, p.y, nz));
                  }}
                  className="rounded border border-white/[0.08] p-1 hover:bg-white/10"
                >
                  <ZoomOut className="h-3 w-3" />
                </button>
                <span className="w-9 text-center">{zoom.toFixed(1)}×</span>
                <button
                  type="button"
                  onClick={() => setZoom((z) => Math.min(6, +(z + 0.5).toFixed(1)))}
                  className="rounded border border-white/[0.08] p-1 hover:bg-white/10"
                >
                  <ZoomIn className="h-3 w-3" />
                </button>
                {zoom > 1 && (
                  <button
                    type="button"
                    onClick={() => {
                      setZoom(1);
                      setPan({ x: 0, y: 0 });
                    }}
                    className="rounded border border-white/[0.08] p-1 hover:bg-white/10"
                    title="Resetar zoom"
                  >
                    <RotateCcw className="h-3 w-3" />
                  </button>
                )}
              </div>
            </div>

            {cmpMode === 'curtain' ? (
              <div
                ref={stageRef}
                onWheel={onWheel}
                onPointerDown={onPointerDown}
                onPointerMove={onPointerMove}
                onPointerUp={onPointerUp}
                onPointerLeave={onPointerUp}
                onTouchStart={onTouchStart}
                onTouchMove={onTouchMove}
                onTouchEnd={onTouchEnd}
                className={`relative h-[44vh] sm:h-[52vh] w-full overflow-hidden rounded-lg bg-black select-none ${
                  zoom > 1 ? 'cursor-grab active:cursor-grabbing touch-none' : ''
                }`}
              >
                <img
                  src={holdingOrig ? preview.orig_url : preview.up_url}
                  alt="Ampliada"
                  draggable={false}
                  style={transformStyle}
                  className="pointer-events-none h-full w-full object-contain"
                />
                {!holdingOrig && (
                  <div
                    className="pointer-events-none absolute inset-0"
                    style={{ clipPath: `inset(0 ${100 - splitPct}% 0 0)` }}
                  >
                    <img
                      src={preview.orig_url}
                      alt="Original"
                      draggable={false}
                      style={transformStyle}
                      className="h-full w-full object-contain"
                    />
                  </div>
                )}
                {!holdingOrig && (
                  <>
                    <div
                      className="pointer-events-none absolute top-0 bottom-0 w-0.5 bg-white/90 shadow"
                      style={{ left: `${splitPct}%` }}
                    />
                    <input
                      type="range"
                      min={0}
                      max={100}
                      value={splitPct}
                      onChange={(e) => setSplitPct(Number(e.target.value))}
                      aria-label="Comparar original e ampliada"
                      className="absolute bottom-2 left-2 right-2 h-8 cursor-ew-resize accent-sky-400 opacity-90"
                    />
                  </>
                )}
                <span className="pointer-events-none absolute top-2 left-2 rounded bg-black/70 px-1.5 py-0.5 text-[10px] font-mono text-zinc-200">
                  Original ({formatBytes(preview.orig_bytes)})
                </span>
                <span className="pointer-events-none absolute top-2 right-2 rounded bg-black/70 px-1.5 py-0.5 text-[10px] font-mono text-sky-300">
                  {preview.dst_res} ({formatBytes(preview.up_bytes)})
                </span>
              </div>
            ) : (
              <div
                ref={stageRef}
                onWheel={onWheel}
                onPointerDown={onPointerDown}
                onPointerMove={onPointerMove}
                onPointerUp={onPointerUp}
                onTouchStart={onTouchStart}
                onTouchMove={onTouchMove}
                onTouchEnd={onTouchEnd}
                className="grid grid-cols-2 gap-1.5"
              >
                <div className="relative h-[38vh] sm:h-[46vh] overflow-hidden rounded-lg bg-black">
                  <img
                    src={preview.orig_url}
                    alt="Original"
                    draggable={false}
                    style={transformStyle}
                    className="pointer-events-none h-full w-full object-contain"
                  />
                  <span className="absolute top-1.5 left-1.5 rounded bg-black/70 px-1.5 py-0.5 text-[10px] font-mono text-zinc-200">
                    Original · {formatBytes(preview.orig_bytes)}
                  </span>
                </div>
                <div className="relative h-[38vh] sm:h-[46vh] overflow-hidden rounded-lg bg-black">
                  <img
                    src={preview.up_url}
                    alt="Ampliada"
                    draggable={false}
                    style={transformStyle}
                    className="pointer-events-none h-full w-full object-contain"
                  />
                  <span className="absolute top-1.5 left-1.5 rounded bg-black/70 px-1.5 py-0.5 text-[10px] font-mono text-sky-300">
                    {preview.dst_res} · {formatBytes(preview.up_bytes)}
                  </span>
                </div>
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono text-zinc-400">
              <span className="inline-flex items-center gap-1">
                <Clock className="h-3 w-3" /> Gerado em {preview.elapsed_seconds.toFixed(1)}s
              </span>
              <span>
                Ao clicar em &quot;Salvar cópia&quot;, esta prévia é reaproveitada instantaneamente!
              </span>
            </div>
          </div>
        )}

        <div className="flex flex-wrap justify-between gap-2">
          <button
            type="button"
            disabled={previewing || applying || isBlocked}
            onClick={handleGeneratePreview}
            className="btn-secondary text-xs border-sky-500/35 text-sky-200 hover:bg-sky-500/15"
          >
            {previewing ? (
              <>
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                Processando...{busyElapsedSec > 0 ? ` ${busyElapsedSec}s` : ''}
              </>
            ) : (
              <>
                <Wand2 className="h-3.5 w-3.5" />
                {preview ? 'Atualizar prévia' : 'Prévia Antes/Depois'}
              </>
            )}
          </button>
          <div className="flex gap-2">
            <button
              type="button"
              disabled={applying || previewing}
              onClick={handleClose}
              className="btn-secondary text-xs"
            >
              Fechar
            </button>
            <button
              type="submit"
              disabled={applying || previewing || isBlocked}
              className="btn-primary text-xs"
            >
              {applying ? (
                <>
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  Salvando...{busyElapsedSec > 0 ? ` ${busyElapsedSec}s` : ''}
                </>
              ) : (
                'Salvar cópia ampliada'
              )}
            </button>
          </div>
        </div>
      </form>
    </div>
  );
}
