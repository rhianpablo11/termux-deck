import { FormEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Clock, Cpu, Eye, History, Loader2, Lock, Monitor, Trash2, Wand2, X } from 'lucide-react';
import { api } from '../lib/api';
import { formatBytes } from '../lib/format';
import { UpscalePreviewCompare } from './UpscalePreviewCompare';
import type {
  UpscaleCodec,
  UpscaleEstimateResult,
  UpscaleExecutionTarget,
  UpscaleJob,
  UpscaleOutputMode,
  UpscalePreviewStatus,
  UpscaleProfile,
  UpscaleTarget,
} from '../lib/types';

interface Props {
  open: boolean;
  source: 'files' | 'vault';
  filePath: string;
  fileName: string;
  fileSize: number;
  aiAvailable?: boolean;
  aiDevice?: string;
  initialPreviewId?: string | null;
  onClose: () => void;
  onEnqueued: (job: UpscaleJob) => void;
  onPreviewChanged?: () => void;
  onNotify: (type: 'ok' | 'err', text: string) => void;
  onError: (err: unknown) => void;
}

export function formatUpscaleEta(sec: number | null | undefined): string {
  if (sec === null || sec === undefined || sec <= 0) return '—';
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = Math.floor(sec % 60);
  if (h > 0) return `${h}h ${String(m).padStart(2, '0')}m`;
  if (m > 0) return `${m}m ${String(s).padStart(2, '0')}s`;
  return `${s}s`;
}

function formatDurationShort(sec: number): string {
  if (!sec || sec <= 0) return '—';
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = Math.floor(sec % 60);
  if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  return `${m}:${String(s).padStart(2, '0')}`;
}

export function UpscaleModal({
  open,
  source,
  filePath,
  fileName,
  fileSize,
  aiAvailable = false,
  aiDevice = '',
  initialPreviewId = null,
  onClose,
  onEnqueued,
  onPreviewChanged,
  onNotify,
  onError,
}: Props) {
  const [target, setTarget] = useState<UpscaleTarget>('1080p');
  const [profile, setProfile] = useState<UpscaleProfile>('cinema');
  const [codec, setCodec] = useState<UpscaleCodec>('hevc');
  const [outputMode, setOutputMode] = useState<UpscaleOutputMode>('alongside');
  const [execTarget, setExecTarget] = useState<UpscaleExecutionTarget>('auto');
  const [busy, setBusy] = useState(false);

  const [estimate, setEstimate] = useState<UpscaleEstimateResult | null>(null);
  const [estLoading, setEstLoading] = useState(false);
  const [estErr, setEstErr] = useState('');

  const [preview, setPreview] = useState<UpscalePreviewStatus | null>(null);
  const [savedPreviews, setSavedPreviews] = useState<UpscalePreviewStatus[]>([]);
  const [previewErr, setPreviewErr] = useState('');
  const autoSelectedRef = useRef(false);

  const refreshSavedPreviews = useCallback(async () => {
    if (!filePath) return [];
    try {
      const list = await api.listUpscalePreviews(filePath, source === 'vault');
      setSavedPreviews(list);
      return list;
    } catch {
      return [];
    }
  }, [filePath, source]);

  useEffect(() => {
    if (!open || !filePath) return;
    autoSelectedRef.current = false;
    setTarget('1080p');
    setProfile('cinema');
    setCodec('hevc');
    setOutputMode('alongside');
    setExecTarget('auto');
    setPreview(null);
    setPreviewErr('');
    setEstimate(null);
    setEstErr('');
    setEstLoading(true);
    let alive = true;
    refreshSavedPreviews().then((list) => {
      if (!alive || autoSelectedRef.current || list.length === 0) return;
      const pick =
        (initialPreviewId && list.find((p) => p.preview_id === initialPreviewId)) ||
        list.find((p) => p.status === 'running' || p.status === 'queued') ||
        null;
      if (pick) {
        autoSelectedRef.current = true;
        setTarget(pick.target);
        setProfile(pick.profile);
        setCodec(pick.codec);
        setPreview(pick);
        if (pick.status === 'error' && pick.error) setPreviewErr(pick.error);
      }
    });
    const req =
      source === 'vault'
        ? api.vaultOpenEstimateUpscale(filePath)
        : api.estimateUpscale(filePath);
    req
      .then((res) => {
        if (!alive) return;
        setEstimate(res);
        // Only auto-select first non-already-target resolution if user hasn't opened a specific preview
        if (!autoSelectedRef.current) {
          const targets: UpscaleTarget[] = ['1080p', '1440p', '4k'];
          const firstValid = targets.find(
            (t) => !res.estimates_by_codec.hevc[t].already_target
          );
          if (firstValid) setTarget(firstValid);
        }
      })
      .catch((err) => {
        if (!alive) return;
        setEstErr(err instanceof Error ? err.message : 'Erro ao analisar vídeo.');
      })
      .finally(() => {
        if (alive) setEstLoading(false);
      });
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, source, filePath, initialPreviewId]);

  // Poll async preview in background while queued or running
  const pollPreview = useCallback(
    async (id: string) => {
      try {
        const st = await api.getUpscalePreviewStatus(id);
        setPreview(st);
        if (st.status === 'done' || st.status === 'error' || st.status === 'cancelled') {
          refreshSavedPreviews();
          onPreviewChanged?.();
          if (st.status === 'error' && st.error) {
            setPreviewErr(st.error);
          }
        }
      } catch (err) {
        setPreviewErr(err instanceof Error ? err.message : 'Erro ao consultar prévia.');
        setPreview(null);
      }
    },
    [refreshSavedPreviews, onPreviewChanged]
  );

  useEffect(() => {
    if (!open || !preview || (preview.status !== 'running' && preview.status !== 'queued')) return;
    const t = setInterval(() => pollPreview(preview.preview_id), 1500);
    return () => clearInterval(t);
  }, [open, preview, pollPreview]);

  const currentTargetEst = useMemo(() => {
    return estimate?.estimates_by_codec?.[codec]?.[target] || null;
  }, [estimate, codec, target]);

  const currentProfileEst = useMemo(() => {
    return currentTargetEst?.profiles?.[profile] || null;
  }, [currentTargetEst, profile]);

  const pausedOnlineWorkers = useMemo(() => {
    const list = estimate?.online_workers || [];
    const scoped = source === 'vault' ? list.filter((w) => w.allow_vault) : list;
    return scoped.filter((w) => w.enabled === false);
  }, [estimate?.online_workers, source]);

  const compatOnlineWorkers = useMemo(() => {
    const list = estimate?.online_workers || [];
    const scoped = source === 'vault' ? list.filter((w) => w.allow_vault) : list;
    return scoped.filter((w) => w.enabled !== false);
  }, [estimate?.online_workers, source]);

  const hasRemoteAi = useMemo(
    () => compatOnlineWorkers.some((w) => w.ai_available),
    [compatOnlineWorkers]
  );

  const localAiOk = estimate ? Boolean(estimate.local_ai_available ?? aiAvailable) : aiAvailable;
  const showAiOption = localAiOk || hasRemoteAi || execTarget === 'remote';

  const effectiveBlocked = useMemo(() => {
    if (!currentProfileEst) return null;
    if (execTarget === 'local') return currentProfileEst.blocked;
    if (execTarget === 'remote') return currentProfileEst.remote_blocked ?? null;
    // auto: only blocked if both local and remote are unavailable/blocked
    if (!currentProfileEst.blocked) return null;
    if (currentProfileEst.remote_seconds && currentProfileEst.remote_seconds > 0) return null;
    return currentProfileEst.blocked;
  }, [currentProfileEst, execTarget]);

  const resetPreview = () => {
    // Keep saved previews on disk so the user can reopen them anytime within 2h!
    setPreview(null);
    setPreviewErr('');
  };

  const handleStartPreview = async () => {
    setPreviewErr('');
    try {
      const started =
        source === 'vault'
          ? await api.vaultOpenStartUpscalePreview({
              path: filePath,
              target,
              profile,
              codec,
              execution_target: execTarget,
            })
          : await api.startUpscalePreview({
              path: filePath,
              target,
              profile,
              codec,
              execution_target: execTarget,
            });
      setPreview(started);
      refreshSavedPreviews();
      onPreviewChanged?.();
      onNotify(
        'ok',
        started.waiting_worker
          ? 'Prévia na fila aguardando Worker PC conectar!'
          : started.status === 'queued'
          ? 'Prévia adicionada à fila! Você pode fechar e voltar depois.'
          : 'Prévia já está em andamento em 2º plano.'
      );
    } catch (err) {
      setPreviewErr(err instanceof Error ? err.message : 'Erro ao iniciar prévia.');
    }
  };

  const handleCancelPreview = async () => {
    if (!preview) return;
    try {
      await api.cancelUpscalePreview(preview.preview_id);
    } catch {
      // ignore
    }
    setPreview(null);
    setPreviewErr('');
    refreshSavedPreviews();
    onPreviewChanged?.();
  };

  const handleDeleteSavedPreview = async (id: string) => {
    try {
      await api.deleteUpscalePreview(id);
      if (preview?.preview_id === id) {
        setPreview(null);
        setPreviewErr('');
      }
      refreshSavedPreviews();
      onPreviewChanged?.();
    } catch (err) {
      onError(err);
    }
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      const job =
        source === 'vault'
          ? await api.vaultOpenEnqueueUpscale({
              path: filePath,
              target,
              profile,
              codec,
              output_mode: outputMode,
              execution_target: execTarget,
            })
          : await api.enqueueUpscale({
              path: filePath,
              target,
              profile,
              codec,
              output_mode: outputMode,
              execution_target: execTarget,
            });
      onNotify(
        'ok',
        `Na fila: ${job.source_name} (${job.src_res} → ${job.dst_res} · ${(job.codec || 'hevc').toUpperCase()}${
          execTarget === 'remote' ? ' · Worker PC' : execTarget === 'local' ? ' · Servidor' : ''
        })`
      );
      resetPreview();
      onEnqueued(job);
      onClose();
    } catch (err) {
      onError(err);
    } finally {
      setBusy(false);
    }
  };

  if (!open) return null;

  const isPreviewQueued = preview?.status === 'queued';
  const isPreviewRunning = preview?.status === 'running';
  const isPreviewActive = isPreviewQueued || isPreviewRunning;
  const isPreviewDone = preview?.status === 'done';
  const profileItems: { id: UpscaleProfile; label: string; sub: string }[] = [
    { id: 'restore', label: 'Restauração SD', sub: 'Deblock + Denoise' },
    { id: 'fast', label: 'Rápido', sub: 'Lanczos + CAS' },
    { id: 'cinema', label: 'Cinema HD+', sub: 'Equilíbrio ideal' },
    { id: 'detail', label: 'Nitidez Máx', sub: 'Spline + Unsharp' },
    ...(showAiOption
      ? [{ id: 'ai' as UpscaleProfile, label: 'IA Neural 2×', sub: hasRemoteAi && !localAiOk ? 'Via Worker PC' : 'GPU Vulkan' }]
      : []),
  ];

  const isBlocked = Boolean(effectiveBlocked);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-sm p-3 sm:p-4 overflow-y-auto"
      onClick={() => !busy && onClose()}
    >
      <form
        onSubmit={handleSubmit}
        onClick={(e) => e.stopPropagation()}
        className={`glass-card w-full ${isPreviewDone ? 'max-w-4xl' : 'max-w-lg'} max-h-[92vh] overflow-y-auto p-4 sm:p-5 space-y-4 my-auto transition-all`}
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <Wand2 className="h-4 w-4 text-violet-400 shrink-0" />
            <h3 className="text-sm font-semibold text-zinc-100 truncate">
              Upscaling HD+ / 4K
            </h3>
            {source === 'vault' && (
              <span className="inline-flex items-center gap-1 rounded-full border border-amber-500/30 bg-amber-500/10 px-2 py-0.5 text-[10px] font-medium text-amber-200 shrink-0">
                <Lock className="h-2.5 w-2.5" /> Cofre
              </span>
            )}
            {compatOnlineWorkers.length > 0 && (
              <span className="hidden sm:inline-flex items-center gap-1 rounded-full border border-sky-500/35 bg-sky-500/10 px-2 py-0.5 text-[10px] font-medium text-sky-200 shrink-0">
                <Monitor className="h-2.5 w-2.5" /> PC: {compatOnlineWorkers[0].name}
              </span>
            )}
            {aiAvailable && (
              <span className="hidden sm:inline rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 text-[10px] font-medium text-emerald-300 shrink-0">
                IA: {aiDevice || 'OK'}
              </span>
            )}
          </div>
          <button
            type="button"
            disabled={busy}
            onClick={onClose}
            className="text-zinc-400 hover:text-zinc-100"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="rounded-xl border border-white/[0.06] bg-[#0A0C12] px-3 py-2 text-xs text-zinc-300 space-y-0.5">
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
                <span>· {formatDurationShort(estimate.duration)}</span>
                <span>· {Math.round(estimate.fps)} fps</span>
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
            <label className="text-xs text-zinc-400">Resolução alvo</label>
            <div className="grid grid-cols-3 gap-1.5 text-xs">
              {(
                [
                  { id: '1080p', label: '1080p' },
                  { id: '1440p', label: '2K' },
                  { id: '4k', label: '4K' },
                ] as const
              ).map((opt) => {
                const tEst = estimate?.estimates_by_codec?.[codec]?.[opt.id];
                const pEst = tEst?.profiles?.[profile];
                const disabled = Boolean(tEst?.already_target);
                return (
                  <button
                    key={opt.id}
                    type="button"
                    disabled={disabled}
                    onClick={() => {
                      setTarget(opt.id);
                      resetPreview();
                    }}
                    title={tEst?.already_target ? 'Vídeo já está nesta resolução ou acima' : tEst?.dst_res}
                    className={`rounded-xl border px-2 py-2 text-center transition disabled:opacity-40 disabled:cursor-not-allowed ${
                      target === opt.id
                        ? 'border-violet-500/45 bg-violet-500/15 text-violet-200'
                        : 'border-white/[0.08] bg-white/[0.03] text-zinc-400 hover:text-zinc-100'
                    }`}
                  >
                    <div className="font-semibold">{opt.label}</div>
                    <div className="font-mono text-[10px] opacity-80 truncate">
                      {disabled
                        ? 'Já ≥ alvo'
                        : execTarget === 'remote' && pEst?.remote_seconds
                        ? `~${formatUpscaleEta(pEst.remote_seconds)}`
                        : pEst && !pEst.blocked && pEst.seconds > 0
                        ? `~${formatUpscaleEta(pEst.seconds)}`
                        : tEst?.dst_res || '—'}
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="space-y-1.5">
            <label className="text-xs text-zinc-400">Codec / Tamanho</label>
            <div className="grid grid-cols-2 gap-1.5 text-xs">
              <button
                type="button"
                onClick={() => {
                  setCodec('hevc');
                  resetPreview();
                }}
                className={`rounded-xl border px-2 py-2 text-center transition ${
                  codec === 'hevc'
                    ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300'
                    : 'border-white/[0.08] bg-white/[0.03] text-zinc-400 hover:text-zinc-100'
                }`}
              >
                <div className="font-semibold">HEVC H.265</div>
                <div className="text-[10px] opacity-75">~50% menor</div>
              </button>
              <button
                type="button"
                onClick={() => {
                  setCodec('h264');
                  resetPreview();
                }}
                className={`rounded-xl border px-2 py-2 text-center transition ${
                  codec === 'h264'
                    ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300'
                    : 'border-white/[0.08] bg-white/[0.03] text-zinc-400 hover:text-zinc-100'
                }`}
              >
                <div className="font-semibold">H.264</div>
                <div className="text-[10px] opacity-75">Mais rápido</div>
              </button>
            </div>
          </div>
        </div>

        <div className="space-y-1.5">
          <label className="text-xs text-zinc-400">
            Perfil de qualidade {execTarget === 'remote' ? '(estimativa no Worker PC)' : '(estimativa neste servidor)'}
          </label>
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-1.5 text-xs">
            {profileItems.map((opt) => {
              const pEst = currentTargetEst?.profiles?.[opt.id];
              const pSec =
                execTarget === 'remote'
                  ? pEst?.remote_seconds || 0
                  : execTarget === 'local'
                  ? pEst?.seconds || 0
                  : pEst?.remote_seconds || pEst?.seconds || 0;
              const blocked =
                execTarget === 'local'
                  ? Boolean(pEst?.blocked)
                  : execTarget === 'remote'
                  ? Boolean(pEst?.remote_blocked)
                  : Boolean(pEst?.blocked && !pEst?.remote_seconds);
              return (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => {
                    setProfile(opt.id);
                    resetPreview();
                  }}
                  title={(execTarget === 'remote' ? pEst?.remote_blocked : pEst?.blocked) || opt.sub}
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
                    {pEst && !blocked && pSec > 0 && (
                      <span className="font-mono shrink-0">~{formatUpscaleEta(pSec)}</span>
                    )}
                    {blocked && <span className="shrink-0">Bloq.</span>}
                  </div>
                </button>
              );
            })}
          </div>
        </div>

        {/* Onde processar + Comparação de tempo Servidor vs Worker PC */}
        <div className="space-y-1.5">
          <div className="flex items-center justify-between gap-2">
            <label className="text-xs text-zinc-400">Onde processar</label>
            <span className={`inline-flex items-center gap-1 text-[10px] font-medium ${compatOnlineWorkers.length > 0 ? 'text-sky-300' : pausedOnlineWorkers.length > 0 ? 'text-amber-300' : 'text-zinc-500'}`}>
              <span className={`h-1.5 w-1.5 rounded-full ${compatOnlineWorkers.length > 0 ? 'bg-sky-400 animate-pulse' : pausedOnlineWorkers.length > 0 ? 'bg-amber-400' : 'bg-zinc-600'}`} />
              {compatOnlineWorkers.length > 0
                ? `${compatOnlineWorkers.length} Worker PC online`
                : pausedOnlineWorkers.length > 0
                ? 'Worker PC pausado (ative em Sistema)'
                : 'Apenas este servidor'}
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
                onClick={() => setExecTarget(opt.id)}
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
        </div>

        {/* Resumo do tempo estimado (Servidor vs Worker PC lado a lado) */}
        {estimate && currentTargetEst && currentProfileEst && (
          <div
            className={`rounded-xl border px-3 py-2 text-xs space-y-1.5 ${
              isBlocked
                ? 'border-amber-500/35 bg-amber-500/10 text-amber-200'
                : 'border-violet-500/25 bg-violet-500/[0.08] text-violet-100'
            }`}
          >
            {isBlocked ? (
              <span>{effectiveBlocked}</span>
            ) : (
              <>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-mono text-[11px]">
                    {estimate.orig_res} → {currentTargetEst.dst_res} ({codec.toUpperCase()})
                  </span>
                  {currentProfileEst.seconds > 0 && currentProfileEst.remote_seconds && currentProfileEst.remote_seconds > 0 && (
                    <span className="rounded-full bg-sky-500/20 border border-sky-400/30 px-2 py-0.5 font-mono text-[10px] font-semibold text-sky-200">
                      {(currentProfileEst.seconds / currentProfileEst.remote_seconds).toFixed(1)}× mais rápido no PC
                    </span>
                  )}
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 font-mono text-[11px]">
                  <div className={`flex items-center justify-between rounded-lg border px-2 py-1 ${execTarget === 'local' ? 'border-violet-400/40 bg-violet-500/15' : 'border-white/[0.06] bg-black/20'}`}>
                    <span className="inline-flex items-center gap-1 text-zinc-300 font-sans text-[11px]">
                      <Cpu className="h-3 w-3 text-violet-300" /> Servidor
                    </span>
                    <span className="font-semibold">
                      {currentProfileEst.seconds > 0 ? `~${formatUpscaleEta(currentProfileEst.seconds)}` : '—'}
                    </span>
                  </div>
                  <div className={`flex items-center justify-between rounded-lg border px-2 py-1 ${execTarget === 'remote' || (execTarget === 'auto' && currentProfileEst.remote_seconds) ? 'border-sky-400/40 bg-sky-500/15' : 'border-white/[0.06] bg-black/20'}`}>
                    <span className="inline-flex items-center gap-1 text-zinc-300 font-sans text-[11px] truncate">
                      <Monitor className="h-3 w-3 text-sky-300 shrink-0" />
                      <span className="truncate">
                        {currentProfileEst.remote_worker_name || 'Worker PC'}
                      </span>
                    </span>
                    <span className="font-semibold shrink-0">
                      {currentProfileEst.remote_seconds && currentProfileEst.remote_seconds > 0
                        ? `~${formatUpscaleEta(currentProfileEst.remote_seconds)}`
                        : 'offline'}
                    </span>
                  </div>
                </div>
                {execTarget === 'remote' && !currentProfileEst.remote_seconds && (
                  <p className="text-[10px] font-sans text-amber-200/90 flex items-center gap-1">
                    <Clock className="h-3 w-3 shrink-0" />
                    Será salvo na fila aguardando um Worker PC {profile === 'ai' ? 'com IA ' : ''}conectar.
                  </p>
                )}
              </>
            )}
          </div>
        )}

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

        {/* Prévias salvas (expiram em 2h) */}
        {savedPreviews.length > 0 && (
          <div className="space-y-1.5">
            <div className="flex items-center gap-1.5 text-[11px] text-zinc-400">
              <History className="h-3.5 w-3.5" />
              <span>Prévias salvas deste vídeo (expiram em 2h)</span>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {savedPreviews.map((pv) => {
                const active = preview?.preview_id === pv.preview_id;
                return (
                  <div
                    key={pv.preview_id}
                    className={`inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-[11px] transition ${
                      active
                        ? 'border-violet-400/50 bg-violet-500/20 text-violet-100'
                        : 'border-white/[0.08] bg-white/[0.03] text-zinc-300 hover:bg-white/[0.07]'
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => {
                        autoSelectedRef.current = true;
                        setTarget(pv.target);
                        setProfile(pv.profile);
                        setCodec(pv.codec);
                        setPreview(pv);
                        setPreviewErr(pv.status === 'error' && pv.error ? pv.error : '');
                      }}
                      className="inline-flex items-center gap-1.5 font-mono"
                    >
                      {pv.status === 'queued' && (
                        <span className="h-2 w-2 rounded-full bg-sky-400 shrink-0" title="Na fila" />
                      )}
                      {pv.status === 'running' && (
                        <Loader2 className="h-3 w-3 animate-spin text-violet-300 shrink-0" />
                      )}
                      {pv.status === 'done' && (
                        <span className="h-2 w-2 rounded-full bg-emerald-400 shrink-0" title="Pronta" />
                      )}
                      {pv.status === 'error' && (
                        <span className="h-2 w-2 rounded-full bg-red-400 shrink-0" title="Erro" />
                      )}
                      <span>{pv.dst_res}</span>
                      <span className="text-zinc-400">{pv.profile}</span>
                      <span className="text-emerald-300">{pv.codec.toUpperCase()}</span>
                      {pv.status === 'running' && (
                        <span className="text-violet-200">{Math.round(pv.progress_pct)}%</span>
                      )}
                      {pv.status === 'queued' && (
                        <span className="text-sky-300">fila</span>
                      )}
                    </button>
                    <button
                      type="button"
                      onClick={() => handleDeleteSavedPreview(pv.preview_id)}
                      className="ml-0.5 text-zinc-500 hover:text-red-300"
                      title="Remover prévia salva"
                    >
                      <Trash2 className="h-3 w-3" />
                    </button>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* Erro / Progresso / Resultado da Prévia */}
        {previewErr && (
          <div className="rounded-xl border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-300">
            {previewErr}
          </div>
        )}

        {isPreviewQueued && preview && (
          <div className="rounded-xl border border-sky-500/30 bg-sky-500/[0.07] p-3 space-y-1.5 text-xs">
            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 text-sky-200 font-medium">
                <Clock className="h-3.5 w-3.5 shrink-0" />
                {preview.waiting_worker
                  ? `Prévia (${preview.clip_seconds}s) aguardando Worker PC conectar...`
                  : `Na fila de prévias (${preview.clip_seconds}s) — pode fechar e voltar depois`}
              </span>
              <button
                type="button"
                onClick={handleCancelPreview}
                className="text-red-300 hover:underline font-sans shrink-0"
              >
                Cancelar
              </button>
            </div>
            <p className="text-[11px] text-zinc-400">
              {preview.waiting_worker
                ? 'Assim que o Worker PC ficar online, ele pega a prévia automaticamente (zero-rastro local).'
                : 'As prévias são geradas 1 por vez em 2º plano e ficam salvas por 2h quando terminarem.'}
            </p>
          </div>
        )}

        {isPreviewRunning && preview && (
          <div className="rounded-xl border border-violet-500/30 bg-violet-500/[0.07] p-3 space-y-2 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="inline-flex flex-wrap items-center gap-1.5 text-violet-200 font-medium">
                <Loader2 className="h-3.5 w-3.5 animate-spin shrink-0" />
                <span>Gerando prévia ({preview.clip_seconds}s) — pode fechar e voltar depois</span>
                {preview.assigned_worker_name && (
                  <span className="rounded border border-sky-500/35 bg-sky-500/15 px-1.5 py-0.5 text-[10px] text-sky-200">
                    PC: {preview.assigned_worker_name}
                  </span>
                )}
              </span>
              <div className="flex items-center gap-2 font-mono text-[11px] text-zinc-300">
                <span>{preview.progress_pct.toFixed(0)}%</span>
                {preview.fps > 0 && <span className="text-zinc-400">{preview.fps.toFixed(1)} fps</span>}
                {preview.eta_seconds !== null && preview.eta_seconds > 0 && (
                  <span className="text-violet-200">ETA {formatUpscaleEta(preview.eta_seconds)}</span>
                )}
                <button
                  type="button"
                  onClick={handleCancelPreview}
                  className="text-red-300 hover:underline font-sans"
                >
                  Cancelar
                </button>
              </div>
            </div>
            <div className="h-1.5 w-full overflow-hidden rounded-full bg-white/[0.08]">
              <div
                className="h-full rounded-full bg-violet-400 transition-all duration-300"
                style={{ width: `${Math.max(3, preview.progress_pct)}%` }}
              />
            </div>
          </div>
        )}

        {preview?.status === 'error' && (
          <div className="flex items-center justify-between gap-2 text-[11px]">
            <span className="text-zinc-400">Esta prévia falhou e ficará registrada por 30 min para consulta.</span>
            <button
              type="button"
              onClick={() => handleDeleteSavedPreview(preview.preview_id)}
              className="text-red-300 hover:underline shrink-0"
            >
              Remover
            </button>
          </div>
        )}

        {isPreviewDone && preview && preview.orig_url && preview.up_url && (
          <UpscalePreviewCompare preview={preview} />
        )}

        <p className="text-[11px] text-zinc-500 leading-relaxed">
          {source === 'vault'
            ? 'Mesmo se o Cofre trancar depois, a tarefa continua rodando em 2º plano e fica oculta até você destrancar novamente.'
            : 'Controle inteligente de bitrate evita arquivos gigantes. Cria uma cópia sem alterar o original e copia legendas.'}
        </p>

        <div className="flex flex-wrap justify-between gap-2">
          <button
            type="button"
            disabled={isPreviewActive || busy || isBlocked}
            onClick={handleStartPreview}
            title={
              execTarget === 'remote'
                ? 'Envia a prévia para o Worker PC escolhido'
                : 'Gerar prévia curta antes de enfileirar'
            }
            className="btn-secondary text-xs border-violet-500/35 text-violet-200 hover:bg-violet-500/15"
          >
            <Eye className="h-3.5 w-3.5" />
            {currentProfileEst && currentProfileEst.preview_clip_seconds > 0
              ? `Prévia ${currentProfileEst.preview_clip_seconds}s`
              : 'Prévia Antes/Depois'}
          </button>
          <div className="flex gap-2">
            <button type="button" disabled={busy} onClick={onClose} className="btn-secondary text-xs">
              Fechar
            </button>
            <button
              type="submit"
              disabled={busy || isBlocked}
              className="btn-primary text-xs"
            >
              {busy ? (
                <>
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  Enviando...
                </>
              ) : (
                'Adicionar à fila'
              )}
            </button>
          </div>
        </div>
      </form>
    </div>
  );
}
