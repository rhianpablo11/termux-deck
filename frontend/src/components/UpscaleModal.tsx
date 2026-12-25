import { FormEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Clock, Eye, Loader2, Lock, Wand2, X } from 'lucide-react';
import { api } from '../lib/api';
import { formatBytes } from '../lib/format';
import type {
  UpscaleCodec,
  UpscaleEstimateResult,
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
  onClose: () => void;
  onEnqueued: (job: UpscaleJob) => void;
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
  onClose,
  onEnqueued,
  onNotify,
  onError,
}: Props) {
  const [target, setTarget] = useState<UpscaleTarget>('1080p');
  const [profile, setProfile] = useState<UpscaleProfile>('cinema');
  const [codec, setCodec] = useState<UpscaleCodec>('hevc');
  const [outputMode, setOutputMode] = useState<UpscaleOutputMode>('alongside');
  const [busy, setBusy] = useState(false);

  const [estimate, setEstimate] = useState<UpscaleEstimateResult | null>(null);
  const [estLoading, setEstLoading] = useState(false);
  const [estErr, setEstErr] = useState('');

  const [preview, setPreview] = useState<UpscalePreviewStatus | null>(null);
  const [previewErr, setPreviewErr] = useState('');
  const [previewMode, setPreviewMode] = useState<'split' | 'side'>('split');
  const [splitPct, setSplitPct] = useState(50);
  const [previewPlaying, setPreviewPlaying] = useState(false);
  const origVidRef = useRef<HTMLVideoElement>(null);
  const upVidRef = useRef<HTMLVideoElement>(null);

  useEffect(() => {
    if (!open || !filePath) return;
    setTarget('1080p');
    setProfile('cinema');
    setCodec('hevc');
    setOutputMode('alongside');
    setPreview(null);
    setPreviewErr('');
    setPreviewPlaying(false);
    setSplitPct(50);
    setEstimate(null);
    setEstErr('');
    setEstLoading(true);
    let alive = true;
    const req =
      source === 'vault'
        ? api.vaultOpenEstimateUpscale(filePath)
        : api.estimateUpscale(filePath);
    req
      .then((res) => {
        if (!alive) return;
        setEstimate(res);
        // Auto-select first non-already-target resolution
        const targets: UpscaleTarget[] = ['1080p', '1440p', '4k'];
        const firstValid = targets.find(
          (t) => !res.estimates_by_codec.hevc[t].already_target
        );
        if (firstValid) setTarget(firstValid);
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
  }, [open, source, filePath]);

  // Poll async preview in background while running
  const pollPreview = useCallback(
    async (id: string) => {
      try {
        const st = await api.getUpscalePreviewStatus(id);
        setPreview(st);
        if (st.status === 'error' && st.error) {
          setPreviewErr(st.error);
        }
      } catch (err) {
        setPreviewErr(err instanceof Error ? err.message : 'Erro ao consultar prévia.');
        setPreview(null);
      }
    },
    []
  );

  useEffect(() => {
    if (!open || !preview || preview.status !== 'running') return;
    const t = setInterval(() => pollPreview(preview.preview_id), 1500);
    return () => clearInterval(t);
  }, [open, preview, pollPreview]);

  const currentTargetEst = useMemo(() => {
    return estimate?.estimates_by_codec?.[codec]?.[target] || null;
  }, [estimate, codec, target]);

  const currentProfileEst = useMemo(() => {
    return currentTargetEst?.profiles?.[profile] || null;
  }, [currentTargetEst, profile]);

  const resetPreview = () => {
    if (preview && preview.status === 'running') {
      api.cancelUpscalePreview(preview.preview_id).catch(() => {});
    }
    setPreview(null);
    setPreviewErr('');
    setPreviewPlaying(false);
  };

  const handleStartPreview = async () => {
    setPreviewErr('');
    setPreviewPlaying(false);
    try {
      const started =
        source === 'vault'
          ? await api.vaultOpenStartUpscalePreview({
              path: filePath,
              target,
              profile,
              codec,
            })
          : await api.startUpscalePreview({
              path: filePath,
              target,
              profile,
              codec,
            });
      setPreview(started);
      setSplitPct(50);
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
    setPreviewPlaying(false);
  };

  const togglePlay = () => {
    const a = origVidRef.current;
    const b = upVidRef.current;
    if (!a || !b) return;
    if (previewPlaying) {
      a.pause();
      b.pause();
      setPreviewPlaying(false);
    } else {
      b.currentTime = a.currentTime;
      a.play().catch(() => {});
      b.play().catch(() => {});
      setPreviewPlaying(true);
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
            })
          : await api.enqueueUpscale({
              path: filePath,
              target,
              profile,
              codec,
              output_mode: outputMode,
            });
      onNotify(
        'ok',
        `Na fila: ${job.source_name} (${job.src_res} → ${job.dst_res} · ${(job.codec || 'hevc').toUpperCase()})`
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

  const isPreviewRunning = preview?.status === 'running';
  const isPreviewDone = preview?.status === 'done';
  const profileItems: { id: UpscaleProfile; label: string; sub: string }[] = [
    { id: 'restore', label: 'Restauração SD', sub: 'Deblock + Denoise' },
    { id: 'fast', label: 'Rápido', sub: 'Lanczos + CAS' },
    { id: 'cinema', label: 'Cinema HD+', sub: 'Equilíbrio ideal' },
    { id: 'detail', label: 'Nitidez Máx', sub: 'Spline + Unsharp' },
    ...(aiAvailable
      ? [{ id: 'ai' as UpscaleProfile, label: 'IA Neural 2×', sub: 'GPU Vulkan' }]
      : []),
  ];

  const isBlocked = Boolean(currentProfileEst?.blocked);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-sm p-3 sm:p-4 overflow-y-auto"
      onClick={() => !busy && onClose()}
    >
      <form
        onSubmit={handleSubmit}
        onClick={(e) => e.stopPropagation()}
        className={`glass-card w-full ${isPreviewDone ? 'max-w-3xl' : 'max-w-lg'} p-5 space-y-4 my-auto transition-all`}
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
          <label className="text-xs text-zinc-400">Perfil de qualidade (tempo estimado no S9)</label>
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-1.5 text-xs">
            {profileItems.map((opt) => {
              const pEst = currentTargetEst?.profiles?.[opt.id];
              const blocked = Boolean(pEst?.blocked);
              return (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => {
                    setProfile(opt.id);
                    resetPreview();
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
                    {pEst && !blocked && pEst.seconds > 0 && (
                      <span className="font-mono shrink-0">~{formatUpscaleEta(pEst.seconds)}</span>
                    )}
                    {blocked && <span className="shrink-0">Bloq.</span>}
                  </div>
                </button>
              );
            })}
          </div>
        </div>

        {/* Resumo do tempo estimado para a escolha atual */}
        {estimate && currentTargetEst && currentProfileEst && (
          <div
            className={`rounded-xl border px-3 py-2 text-xs flex flex-wrap items-center justify-between gap-2 ${
              isBlocked
                ? 'border-amber-500/35 bg-amber-500/10 text-amber-200'
                : 'border-violet-500/25 bg-violet-500/[0.08] text-violet-100'
            }`}
          >
            {isBlocked ? (
              <span>{currentProfileEst.blocked}</span>
            ) : (
              <>
                <span className="font-mono text-[11px]">
                  {estimate.orig_res} → {currentTargetEst.dst_res} ({codec.toUpperCase()})
                </span>
                <span className="inline-flex items-center gap-1.5 font-mono text-[11px] font-semibold">
                  <Clock className="h-3.5 w-3.5" />
                  Total estimado: ~{formatUpscaleEta(currentProfileEst.seconds)}
                </span>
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

        {/* Erro / Progresso / Resultado da Prévia */}
        {previewErr && (
          <div className="rounded-xl border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-300">
            {previewErr}
          </div>
        )}

        {isPreviewRunning && preview && (
          <div className="rounded-xl border border-violet-500/30 bg-violet-500/[0.07] p-3 space-y-2 text-xs">
            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 text-violet-200 font-medium">
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                Gerando prévia ({preview.clip_seconds}s) em 2º plano...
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

        {isPreviewDone && preview && preview.orig_url && preview.up_url && (
          <div className="rounded-2xl border border-white/[0.1] bg-[#07090E] p-3.5 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 text-xs">
                <button
                  type="button"
                  onClick={togglePlay}
                  className="btn-secondary py-1 px-2.5 text-xs"
                >
                  {previewPlaying ? 'Pausar' : 'Reproduzir'}
                </button>
                <button
                  type="button"
                  onClick={() => setPreviewMode('split')}
                  className={`rounded-lg px-2 py-1 text-[11px] border ${
                    previewMode === 'split'
                      ? 'border-violet-500/40 bg-violet-500/15 text-violet-200'
                      : 'border-white/[0.08] text-zinc-400'
                  }`}
                >
                  Cortina
                </button>
                <button
                  type="button"
                  onClick={() => setPreviewMode('side')}
                  className={`rounded-lg px-2 py-1 text-[11px] border ${
                    previewMode === 'side'
                      ? 'border-violet-500/40 bg-violet-500/15 text-violet-200'
                      : 'border-white/[0.08] text-zinc-400'
                  }`}
                >
                  Lado a lado
                </button>
              </div>
              <span className="text-[10px] font-mono text-zinc-400">
                Trecho {preview.clip_seconds}s · gerado em {preview.elapsed_seconds}s
              </span>
            </div>

            {previewMode === 'split' ? (
              <div className="space-y-2">
                <div className="relative overflow-hidden rounded-xl bg-black aspect-video max-h-[300px] w-full flex items-center justify-center">
                  <video
                    ref={origVidRef}
                    src={preview.orig_url}
                    muted
                    loop
                    playsInline
                    className="absolute inset-0 h-full w-full object-contain"
                  />
                  <video
                    ref={upVidRef}
                    src={preview.up_url}
                    muted
                    loop
                    playsInline
                    className="absolute inset-0 h-full w-full object-contain"
                    style={{ clipPath: `inset(0 0 0 ${splitPct}%)` }}
                  />
                  <div
                    className="pointer-events-none absolute top-0 bottom-0 w-0.5 bg-white/90 shadow"
                    style={{ left: `${splitPct}%` }}
                  />
                  <span className="pointer-events-none absolute top-2 left-2 rounded bg-black/70 px-1.5 py-0.5 text-[10px] font-medium text-zinc-200">
                    Original ({preview.orig_res})
                  </span>
                  <span className="pointer-events-none absolute top-2 right-2 rounded bg-violet-600/80 px-1.5 py-0.5 text-[10px] font-medium text-white">
                    Novo ({preview.dst_res})
                  </span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={100}
                  value={splitPct}
                  onChange={(e) => setSplitPct(Number(e.target.value))}
                  className="w-full accent-violet-400"
                />
              </div>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <div className="relative rounded-xl bg-black overflow-hidden">
                  <video
                    ref={origVidRef}
                    src={preview.orig_url}
                    muted
                    loop
                    playsInline
                    className="w-full max-h-[240px] object-contain"
                  />
                  <span className="absolute top-2 left-2 rounded bg-black/70 px-1.5 py-0.5 text-[10px] text-zinc-200">
                    Original ({preview.orig_res})
                  </span>
                </div>
                <div className="relative rounded-xl bg-black overflow-hidden">
                  <video
                    ref={upVidRef}
                    src={preview.up_url}
                    muted
                    loop
                    playsInline
                    className="w-full max-h-[240px] object-contain"
                  />
                  <span className="absolute top-2 left-2 rounded bg-violet-600/80 px-1.5 py-0.5 text-[10px] text-white">
                    Novo ({preview.dst_res})
                  </span>
                </div>
              </div>
            )}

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
                    ({preview.src_size_bytes > 0
                      ? `${((preview.est_output_bytes || 0) / preview.src_size_bytes).toFixed(1)}×`
                      : '—'})
                  </span>
                </div>
              </div>
              <div className="rounded-lg bg-white/[0.04] px-2.5 py-1.5">
                <div className="text-zinc-500 text-[10px]">Tempo real medido</div>
                <div className="font-mono text-violet-200 truncate">
                  {formatUpscaleEta(preview.est_total_seconds)}
                </div>
              </div>
            </div>
          </div>
        )}

        <p className="text-[11px] text-zinc-500 leading-relaxed">
          {source === 'vault'
            ? 'Mesmo se o Cofre trancar depois, a tarefa continua rodando em 2º plano e fica oculta até você destrancar novamente.'
            : 'Controle inteligente de bitrate evita arquivos gigantes. Cria uma cópia sem alterar o original e copia legendas.'}
        </p>

        <div className="flex flex-wrap justify-between gap-2">
          <button
            type="button"
            disabled={isPreviewRunning || busy || isBlocked}
            onClick={handleStartPreview}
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
