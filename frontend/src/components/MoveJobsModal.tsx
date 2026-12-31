import { useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Columns2,
  Copy,
  FileEdit,
  Film,
  Folder,
  Image as ImageIcon,
  Loader2,
  Lock,
  RefreshCw,
  Replace,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import { DuplicateCompareModal } from './DuplicateCompareModal';
import { ApiError, api } from '../lib/api';
import { formatBytes, formatVideoDuration } from '../lib/format';
import type {
  DuplicateGroup,
  DuplicateItem,
  MoveConflict,
  MoveConflictAction,
  MoveJob,
  MoveJobsResponse,
} from '../lib/types';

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

function fmtBitrate(kbps: number | null | undefined): string {
  if (!kbps || kbps <= 0) return '';
  return kbps >= 1000 ? `${(kbps / 1000).toFixed(1)} Mbps` : `${Math.round(kbps)} kbps`;
}

function resolutionLabel(res: string | null | undefined): string {
  switch (res) {
    case 'replace':
      return 'Substituído';
    case 'rename':
      return 'Renomeado';
    case 'keep_dest_delete_src':
      return 'Origem apagada';
    case 'ignore':
      return 'Ignorado';
    case 'source_missing':
      return 'Origem removida';
    default:
      return res || 'Resolvido';
  }
}

interface Props {
  open: boolean;
  source: 'files' | 'vault';
  jobsData: MoveJobsResponse | null;
  onRefresh: () => Promise<void>;
  onChanged?: () => void;
  onClose: () => void;
  onNotify: (type: 'ok' | 'err', text: string) => void;
  onError?: (err: unknown) => void;
}

export function MoveJobsModal({
  open,
  source,
  jobsData,
  onRefresh,
  onChanged,
  onClose,
  onNotify,
  onError,
}: Props) {
  const isVault = source === 'vault';
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [showResolved, setShowResolved] = useState<Record<string, boolean>>({});
  const [compareConflict, setCompareConflict] = useState<MoveConflict | null>(null);

  if (!open) return null;

  const jobs = jobsData?.jobs || [];
  const activeCount = jobsData?.active_count || 0;
  const totalPending = jobsData?.pending_conflicts_count || 0;

  const thumbUrlFor = (item: DuplicateItem) => {
    if (!item.is_image && !item.is_video) return null;
    return isVault ? api.vaultOpenThumbUrl(item.path, 240) : api.thumbUrl(item.path, 240);
  };

  const handleResolve = async (
    jobId: string,
    action: MoveConflictAction,
    conflictIds?: string[]
  ) => {
    const key = `${jobId}:${conflictIds?.join(',') || 'all'}:${action}`;
    setBusyKey(key);
    try {
      const res = isVault
        ? await api.vaultResolveMoveConflicts(jobId, action, conflictIds)
        : await api.resolveMoveConflicts(jobId, action, conflictIds);
      if (res.failed > 0) {
        onNotify(
          'err',
          `${res.resolved} resolvido(s) · ${res.failed} erro(s): ${res.errors[0]?.error || ''}`
        );
      } else {
        onNotify('ok', `${res.resolved} conflito(s) resolvido(s).`);
      }
      onChanged?.();
      await onRefresh();
    } catch (e) {
      if (e instanceof ApiError && e.status === 423) {
        onError?.(e);
        return;
      }
      onNotify('err', e instanceof Error ? e.message : 'Erro ao resolver conflito.');
    } finally {
      setBusyKey(null);
    }
  };

  const handleDeleteJob = async (jobId: string) => {
    setBusyKey(`del:${jobId}`);
    try {
      if (isVault) await api.vaultDeleteMoveJob(jobId);
      else await api.deleteMoveJob(jobId);
      await onRefresh();
    } catch (e) {
      if (e instanceof ApiError && e.status === 423) {
        onError?.(e);
        return;
      }
      onNotify('err', e instanceof Error ? e.message : 'Erro ao remover tarefa.');
    } finally {
      setBusyKey(null);
    }
  };

  const handleClearFinished = async () => {
    setBusyKey('clear:all');
    try {
      const res = isVault ? await api.vaultClearMoveJobs() : await api.clearMoveJobs();
      if ((res.removed || 0) > 0) {
        onNotify('ok', `${res.removed} tarefa(s) concluída(s) removida(s) do histórico.`);
      }
      await onRefresh();
    } catch (e) {
      if (e instanceof ApiError && e.status === 423) {
        onError?.(e);
        return;
      }
      onNotify('err', e instanceof Error ? e.message : 'Erro ao limpar histórico.');
    } finally {
      setBusyKey(null);
    }
  };

  const renderMiniItem = (item: DuplicateItem, label: 'ORIGEM' | 'DESTINO', isDir: boolean) => {
    const thumb = !isDir ? thumbUrlFor(item) : null;
    const br = fmtBitrate(item.bitrate_kbps);
    return (
      <div
        className={`flex items-start gap-2 rounded-lg border p-2 min-w-0 ${
          item.suggested_keep
            ? 'border-emerald-500/35 bg-emerald-500/[0.06]'
            : 'border-white/[0.07] bg-white/[0.02]'
        }`}
      >
        {thumb ? (
          <img
            src={thumb}
            alt={item.name}
            loading="lazy"
            className="h-11 w-11 shrink-0 rounded-md object-cover bg-black/40 border border-white/[0.08]"
          />
        ) : (
          <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-md bg-white/[0.05] text-zinc-400 border border-white/[0.07]">
            {isDir ? (
              <Folder className="h-4 w-4 text-amber-300" />
            ) : item.is_video ? (
              <Film className="h-4 w-4 text-violet-300" />
            ) : item.is_image ? (
              <ImageIcon className="h-4 w-4 text-sky-300" />
            ) : (
              <Copy className="h-4 w-4" />
            )}
          </div>
        )}
        <div className="min-w-0 flex-1 space-y-0.5 text-[11px]">
          <div className="flex flex-wrap items-center gap-1">
            <span
              className={`font-mono text-[9px] font-semibold ${
                label === 'ORIGEM' ? 'text-sky-300' : 'text-violet-300'
              }`}
            >
              {label}
            </span>
            {item.suggested_keep && (
              <span className="rounded bg-emerald-500/20 px-1 py-0.5 text-[9px] font-semibold text-emerald-300">
                Recomendado
              </span>
            )}
          </div>
          <div className="truncate font-medium text-zinc-100" title={item.name}>
            {item.name}
          </div>
          <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 font-mono text-[10px] text-zinc-400">
            {!isDir && <span>{formatBytes(item.size)}</span>}
            {item.width && item.height && (
              <span className="text-sky-300">
                {item.width}×{item.height}
              </span>
            )}
            {item.fps && item.fps > 0 && (
              <span className={item.fps >= 50 ? 'text-emerald-300 font-semibold' : 'text-zinc-300'}>
                {Math.round(item.fps)} fps
              </span>
            )}
            {br && <span>{br}</span>}
            {item.duration != null && item.duration > 0 && (
              <span>{formatVideoDuration(item.duration)}</span>
            )}
            {item.modified > 0 && <span>{formatShortDate(item.modified)}</span>}
          </div>
          <div className="truncate font-mono text-[9px] text-zinc-500" title={item.path}>
            {item.path}
          </div>
        </div>
      </div>
    );
  };

  const renderAnalysisBadge = (c: MoveConflict) => {
    if (c.analysis_kind === 'identical') {
      return (
        <span className="inline-flex items-center gap-1 rounded-full border border-emerald-500/35 bg-emerald-500/15 px-2 py-0.5 text-[10px] font-medium text-emerald-300">
          <CheckCircle2 className="h-3 w-3" />
          100% idêntico (SHA-256)
        </span>
      );
    }
    if (c.analysis_kind === 'visual_similar') {
      return (
        <span className="inline-flex items-center gap-1 rounded-full border border-violet-500/35 bg-violet-500/15 px-2 py-0.5 text-[10px] font-medium text-violet-200">
          <Sparkles className="h-3 w-3" />
          {c.summary}
        </span>
      );
    }
    if (c.analysis_kind === 'directory') {
      return (
        <span className="inline-flex items-center gap-1 rounded-full border border-amber-500/35 bg-amber-500/15 px-2 py-0.5 text-[10px] font-medium text-amber-200">
          <Folder className="h-3 w-3" />
          {c.summary}
        </span>
      );
    }
    return (
      <span className="inline-flex items-center gap-1 rounded-full border border-sky-500/35 bg-sky-500/15 px-2 py-0.5 text-[10px] font-medium text-sky-200">
        {c.summary}
      </span>
    );
  };

  const renderConflictCard = (job: MoveJob, c: MoveConflict) => {
    const isDir = c.analysis_kind === 'directory';
    const canCompare =
      !isDir &&
      ((c.src.is_image && c.dst.is_image) || (c.src.is_video && c.dst.is_video));
    const isBusy = busyKey !== null && busyKey.startsWith(`${job.id}:${c.id}:`);

    if (c.status === 'resolved') {
      return (
        <div
          key={c.id}
          className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-white/[0.06] bg-white/[0.02] px-3 py-1.5 text-[11px] text-zinc-400"
        >
          <span className="truncate max-w-[65%]">{c.src.name}</span>
          <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/12 px-2 py-0.5 text-[10px] text-emerald-300">
            <CheckCircle2 className="h-3 w-3" />
            {resolutionLabel(c.resolution)}
          </span>
        </div>
      );
    }

    const actions: {
      id: MoveConflictAction;
      label: string;
      icon: typeof Replace;
      disabled?: boolean;
      danger?: boolean;
    }[] = [
      { id: 'replace', label: 'Substituir destino', icon: Replace, disabled: c.type_mismatch },
      { id: 'rename', label: 'Mover renomeando', icon: FileEdit },
      {
        id: 'keep_dest_delete_src',
        label: 'Apagar origem',
        icon: Trash2,
        danger: true,
      },
      { id: 'ignore', label: 'Ignorar', icon: X },
    ];

    return (
      <div
        key={c.id}
        className="rounded-xl border border-amber-500/25 bg-amber-500/[0.04] p-3 space-y-2.5"
      >
        <div className="flex flex-wrap items-center justify-between gap-1.5">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="rounded-full border border-amber-500/35 bg-amber-500/15 px-2 py-0.5 text-[10px] font-medium text-amber-200">
              {c.collision_reason === 'case_collision' ? 'Maiúsc./Minúsc.' : 'Mesmo nome'}
            </span>
            {renderAnalysisBadge(c)}
          </div>
          {canCompare && (
            <button
              type="button"
              onClick={() => setCompareConflict(c)}
              className="inline-flex items-center gap-1 rounded-lg border border-sky-500/35 bg-sky-500/15 px-2 py-0.5 text-[10px] font-medium text-sky-200 hover:bg-sky-500/25 transition"
            >
              <Columns2 className="h-3 w-3" />
              Comparar
            </button>
          )}
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
          {renderMiniItem(c.src, 'ORIGEM', isDir)}
          {renderMiniItem(c.dst, 'DESTINO', isDir)}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {actions.map(({ id, label, icon: Icon, disabled, danger }) => {
            const isRec = c.recommended_action === id;
            return (
              <button
                key={id}
                type="button"
                disabled={isBusy || disabled}
                onClick={() => handleResolve(job.id, id, [c.id])}
                className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-[11px] font-medium transition disabled:opacity-40 ${
                  isRec
                    ? 'border-emerald-500/45 bg-emerald-500/20 text-emerald-200 hover:bg-emerald-500/30'
                    : danger
                    ? 'border-red-500/30 bg-red-500/10 text-red-200 hover:bg-red-500/20'
                    : 'border-white/[0.1] bg-white/[0.04] text-zinc-200 hover:bg-white/[0.09]'
                }`}
              >
                {isBusy ? (
                  <Loader2 className="h-3 w-3 animate-spin" />
                ) : (
                  <Icon className="h-3 w-3" />
                )}
                <span>{label}</span>
              </button>
            );
          })}
        </div>
      </div>
    );
  };

  const hasFinishedClean = jobs.some(
    (j) => j.status !== 'queued' && j.status !== 'running' && j.pending_conflicts === 0
  );

  const compareGroup: DuplicateGroup | null = compareConflict
    ? {
        hash: `conf-${compareConflict.id}`,
        size: compareConflict.src.size,
        count: 2,
        wasted_bytes: Math.min(compareConflict.src.size, compareConflict.dst.size),
        category: compareConflict.src.is_video ? 'videos' : 'images',
        match_type: compareConflict.analysis_kind === 'identical' ? 'exact' : 'visual',
        similarity_pct: compareConflict.similarity_pct ?? undefined,
        files: [compareConflict.src, compareConflict.dst],
      }
    : null;

  return (
    <>
      <div
        className="fixed inset-0 z-[58] flex items-end sm:items-center justify-center bg-black/75 backdrop-blur-sm p-0 sm:p-4"
        onClick={onClose}
      >
        <div
          onClick={(e) => e.stopPropagation()}
          className="glass-card w-full max-w-3xl max-h-[92dvh] rounded-b-none sm:rounded-2xl flex flex-col overflow-hidden"
        >
          {/* Header */}
          <div className="shrink-0 flex items-center justify-between gap-2 px-4 py-3 sm:px-5 border-b border-white/[0.08]">
            <div className="flex items-center gap-2 min-w-0">
              {isVault ? (
                <Lock className="h-4 w-4 text-amber-300 shrink-0" />
              ) : (
                <ArrowRight className="h-4 w-4 text-sky-400 shrink-0" />
              )}
              <h3 className="text-sm font-semibold text-zinc-100 truncate">
                {isVault ? 'Movimentações & Conflitos do Cofre' : 'Movimentações & Conflitos'}
              </h3>
              {totalPending > 0 && (
                <span className="rounded-full border border-amber-500/40 bg-amber-500/15 px-2 py-0.5 font-mono text-[10px] font-semibold text-amber-200 shrink-0">
                  {totalPending} pendente(s)
                </span>
              )}
            </div>
            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={onRefresh}
                className="btn-secondary py-1 px-2 text-[11px]"
                title="Atualizar status"
              >
                <RefreshCw className={`h-3 w-3 ${activeCount > 0 ? 'animate-spin' : ''}`} />
                <span className="hidden sm:inline">Atualizar</span>
              </button>
              <button
                type="button"
                onClick={onClose}
                className="rounded-lg p-1.5 text-zinc-400 hover:bg-white/[0.08] hover:text-zinc-100"
                aria-label="Fechar"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
          </div>

          {/* Body */}
          <div className="flex-1 min-h-0 overflow-y-auto px-4 py-3.5 sm:px-5 space-y-3.5">
            {jobs.length === 0 ? (
              <div className="py-12 text-center text-xs text-zinc-400">
                Nenhuma movimentação registrada recentemente.
              </div>
            ) : (
              jobs.map((job) => {
                const isActive = job.status === 'queued' || job.status === 'running';
                const pct =
                  job.total > 0 ? Math.min(100, Math.round((job.processed / job.total) * 100)) : 0;
                const pendingConfs = (job.conflicts || []).filter((c) => c.status === 'pending');
                const resolvedConfs = (job.conflicts || []).filter((c) => c.status === 'resolved');
                const jobBusyAll = busyKey !== null && busyKey.startsWith(`${job.id}:all:`);

                return (
                  <div
                    key={job.id}
                    className={`rounded-xl border p-3.5 space-y-3 ${
                      pendingConfs.length > 0
                        ? 'border-amber-500/35 bg-amber-500/[0.04]'
                        : isActive
                        ? 'border-sky-500/35 bg-sky-500/[0.04]'
                        : 'border-white/[0.08] bg-white/[0.02]'
                    }`}
                  >
                    {/* Job header */}
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="min-w-0 flex-1 space-y-0.5">
                        <div className="flex flex-wrap items-center gap-1.5 text-xs">
                          {isActive ? (
                            <span className="inline-flex items-center gap-1 rounded-full bg-sky-500/20 px-2 py-0.5 text-[10px] font-semibold text-sky-200">
                              <Loader2 className="h-3 w-3 animate-spin" />
                              Movendo {job.processed}/{job.total}
                            </span>
                          ) : pendingConfs.length > 0 ? (
                            <span className="inline-flex items-center gap-1 rounded-full bg-amber-500/20 px-2 py-0.5 text-[10px] font-semibold text-amber-200">
                              <AlertTriangle className="h-3 w-3" />
                              {pendingConfs.length} conflito(s) p/ revisar
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/20 px-2 py-0.5 text-[10px] font-semibold text-emerald-300">
                              <CheckCircle2 className="h-3 w-3" />
                              {job.status === 'failed'
                                ? 'Falhou'
                                : job.status === 'interrupted'
                                ? 'Interrompida'
                                : 'Concluída'}
                            </span>
                          )}
                          <span className="font-mono text-[10px] text-zinc-400">
                            {job.moved} mov.
                            {job.renamed > 0 ? ` · ${job.renamed} ren.` : ''}
                            {job.error_count > 0 ? ` · ${job.error_count} erro(s)` : ''}
                          </span>
                        </div>
                        <div
                          className="truncate font-mono text-[10px] text-zinc-400"
                          title={job.destination_display}
                        >
                          Destino: {job.destination_display}
                        </div>
                      </div>
                      {!isActive && (
                        <button
                          type="button"
                          disabled={busyKey === `del:${job.id}`}
                          onClick={() => handleDeleteJob(job.id)}
                          className="rounded-lg p-1.5 text-zinc-500 hover:bg-white/[0.08] hover:text-zinc-200"
                          title="Remover do histórico"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      )}
                    </div>

                    {/* Progress bar while active */}
                    {isActive && (
                      <div className="h-2 w-full overflow-hidden rounded-full bg-white/[0.08]">
                        <div
                          className="h-full rounded-full bg-sky-400 transition-all duration-300"
                          style={{ width: `${pct}%` }}
                        />
                      </div>
                    )}

                    {/* Bulk resolution actions for pending conflicts */}
                    {pendingConfs.length > 1 && (
                      <div className="flex flex-wrap items-center gap-1.5 pt-1 border-t border-white/[0.06]">
                        <button
                          type="button"
                          disabled={jobBusyAll}
                          onClick={() => handleResolve(job.id, 'apply_recommended')}
                          className="btn-primary py-1 px-2.5 text-[11px]"
                        >
                          {jobBusyAll ? (
                            <Loader2 className="h-3 w-3 animate-spin" />
                          ) : (
                            <Sparkles className="h-3 w-3" />
                          )}
                          Aplicar recomendação a todos ({pendingConfs.length})
                        </button>
                        <button
                          type="button"
                          disabled={jobBusyAll}
                          onClick={() => handleResolve(job.id, 'rename')}
                          className="btn-secondary py-1 px-2.5 text-[11px]"
                        >
                          Renomear todos
                        </button>
                        <button
                          type="button"
                          disabled={jobBusyAll}
                          onClick={() => handleResolve(job.id, 'ignore')}
                          className="btn-secondary py-1 px-2.5 text-[11px]"
                        >
                          Ignorar todos
                        </button>
                      </div>
                    )}

                    {/* Pending conflicts */}
                    {pendingConfs.length > 0 && (
                      <div className="space-y-2">
                        {pendingConfs.map((c) => renderConflictCard(job, c))}
                      </div>
                    )}

                    {/* Toggle resolved conflicts */}
                    {resolvedConfs.length > 0 && (
                      <div className="space-y-1.5">
                        <button
                          type="button"
                          onClick={() =>
                            setShowResolved((prev) => ({ ...prev, [job.id]: !prev[job.id] }))
                          }
                          className="text-[10px] font-medium text-zinc-400 hover:text-zinc-200 underline underline-offset-2"
                        >
                          {showResolved[job.id]
                            ? 'Ocultar conflitos resolvidos'
                            : `Mostrar ${resolvedConfs.length} conflito(s) resolvido(s)`}
                        </button>
                        {showResolved[job.id] && (
                          <div className="space-y-1">
                            {resolvedConfs.map((c) => renderConflictCard(job, c))}
                          </div>
                        )}
                      </div>
                    )}

                    {/* System/permission errors */}
                    {job.errors && job.errors.length > 0 && (
                      <div className="rounded-lg border border-red-500/25 bg-red-500/[0.06] p-2.5 space-y-1">
                        <div className="text-[10px] font-semibold text-red-300">
                          Erros ({job.errors.length}):
                        </div>
                        {job.errors.slice(0, 10).map((er, i) => (
                          <div key={i} className="text-[10px] font-mono text-red-200/90 break-all">
                            {er.path} — {er.error}
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                );
              })
            )}
          </div>

          {/* Footer */}
          <div className="shrink-0 border-t border-white/[0.08] px-4 py-3 sm:px-5 pb-[max(0.75rem,env(safe-area-inset-bottom))] flex flex-wrap items-center justify-between gap-2">
            {hasFinishedClean ? (
              <button
                type="button"
                disabled={busyKey === 'clear:all'}
                onClick={handleClearFinished}
                className="btn-secondary text-xs"
              >
                <Trash2 className="h-3.5 w-3.5" />
                Limpar concluídas
              </button>
            ) : (
              <span className="text-[11px] text-zinc-500">
                Movimentações continuam mesmo se você trocar de aba ou fechar a página.
              </span>
            )}
            <button type="button" onClick={onClose} className="btn-secondary text-xs ml-auto">
              Fechar
            </button>
          </div>
        </div>
      </div>

      {compareConflict && compareGroup && (
        <DuplicateCompareModal
          group={compareGroup}
          isVault={isVault}
          leftIdx={0}
          rightIdx={1}
          selectedPaths={new Set()}
          readOnlyDecisions={true}
          leftLabel="ORIGEM"
          rightLabel="DESTINO"
          onChangeSideIdx={() => {}}
          onTogglePath={() => {}}
          onClose={() => setCompareConflict(null)}
        />
      )}
    </>
  );
}
