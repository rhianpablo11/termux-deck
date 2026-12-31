import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  File as FileIcon,
  Film,
  Folder,
  Image as ImageIcon,
  Loader2,
  Lock,
  Music,
  Play,
  RefreshCw,
  RotateCcw,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import { ConfirmModal } from './ConfirmModal';
import { ApiError, api } from '../lib/api';
import { formatBytes } from '../lib/format';
import type { TrashItem, TrashListResponse } from '../lib/types';

function formatShortDate(unixSec: number): string {
  try {
    return new Date(unixSec * 1000).toLocaleDateString('pt-BR', {
      day: '2-digit',
      month: '2-digit',
      year: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return '';
  }
}

function expiryLabel(expiresAt: number): { text: string; urgent: boolean } {
  const diffSec = expiresAt - Math.floor(Date.now() / 1000);
  if (diffSec <= 0) return { text: 'Expirando', urgent: true };
  const days = Math.ceil(diffSec / 86400);
  if (days <= 1) return { text: 'Expira hoje', urgent: true };
  if (days <= 3) return { text: `Expira em ${days}d`, urgent: true };
  return { text: `Expira em ${days}d`, urgent: false };
}

interface Props {
  open: boolean;
  source: 'files' | 'vault';
  onClose: () => void;
  onChanged?: () => void;
  onCountChange?: (count: number) => void;
  onNotify: (type: 'ok' | 'err', text: string) => void;
  onError?: (err: unknown) => void;
}

export function TrashModal({
  open,
  source,
  onClose,
  onChanged,
  onCountChange,
  onNotify,
  onError,
}: Props) {
  const isVault = source === 'vault';
  const [data, setData] = useState<TrashListResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [err, setErr] = useState('');
  const [previewItem, setPreviewItem] = useState<TrashItem | null>(null);
  const [confirmState, setConfirmState] = useState<
    | { kind: 'one'; item: TrashItem }
    | { kind: 'empty' }
    | null
  >(null);

  const loadTrash = useCallback(async () => {
    setLoading(true);
    setErr('');
    try {
      const res = isVault ? await api.vaultListTrash() : await api.listTrash();
      setData(res);
      onCountChange?.(res.count);
    } catch (e) {
      if (e instanceof ApiError && e.status === 423) {
        onError?.(e);
        return;
      }
      setErr(e instanceof Error ? e.message : 'Erro ao carregar Lixeira.');
    } finally {
      setLoading(false);
    }
  }, [isVault, onCountChange, onError]);

  useEffect(() => {
    if (!open) return;
    setSearch('');
    setConfirmState(null);
    setPreviewItem(null);
    loadTrash();
  }, [open, loadTrash]);

  const filtered = useMemo(() => {
    const items = data?.items || [];
    const q = search.trim().toLowerCase();
    if (!q) return items;
    return items.filter(
      (it) =>
        it.name.toLowerCase().includes(q) ||
        it.original_path.toLowerCase().includes(q)
    );
  }, [data?.items, search]);

  const handleRestore = async (item: TrashItem) => {
    setBusyId(`res:${item.id}`);
    try {
      const res = isVault
        ? await api.vaultRestoreTrashItem(item.id)
        : await api.restoreTrashItem(item.id);
      onNotify(
        'ok',
        res.renamed
          ? `Restaurado como '${res.name}' (evitou sobrescrever).`
          : `Restaurado: '${res.name}'.`
      );
      onChanged?.();
      await loadTrash();
    } catch (e) {
      if (e instanceof ApiError && e.status === 423) {
        onError?.(e);
        return;
      }
      onNotify('err', e instanceof Error ? e.message : 'Erro ao restaurar item.');
    } finally {
      setBusyId(null);
    }
  };

  const handleConfirmDelete = async () => {
    if (!confirmState) return;
    setBusyId(confirmState.kind === 'empty' ? 'empty' : `del:${confirmState.item.id}`);
    try {
      if (confirmState.kind === 'empty') {
        const res = isVault ? await api.vaultEmptyTrash() : await api.emptyTrash();
        onNotify(
          'ok',
          `Lixeira esvaziada: ${res.removed} item(ns) (${formatBytes(res.freed_bytes)}).`
        );
        setPreviewItem(null);
      } else {
        if (isVault) await api.vaultDeleteTrashItem(confirmState.item.id);
        else await api.deleteTrashItem(confirmState.item.id);
        if (previewItem?.id === confirmState.item.id) setPreviewItem(null);
        onNotify('ok', `'${confirmState.item.name}' apagado permanentemente.`);
      }
      setConfirmState(null);
      onChanged?.();
      await loadTrash();
    } catch (e) {
      if (e instanceof ApiError && e.status === 423) {
        onError?.(e);
        return;
      }
      onNotify('err', e instanceof Error ? e.message : 'Erro ao excluir definitivamente.');
    } finally {
      setBusyId(null);
    }
  };

  if (!open) return null;

  return (
    <>
      <div
        className="fixed inset-0 z-[60] flex items-end sm:items-center justify-center bg-black/75 backdrop-blur-sm p-0 sm:p-4"
        onClick={onClose}
      >
        <div
          onClick={(e) => e.stopPropagation()}
          className="glass-card w-full max-w-2xl max-h-[90dvh] rounded-b-none sm:rounded-2xl flex flex-col overflow-hidden"
        >
          {/* Header */}
          <div className="shrink-0 flex items-center justify-between gap-2 px-4 py-3 sm:px-5 border-b border-white/[0.08]">
            <div className="flex items-center gap-2 min-w-0">
              {isVault ? (
                <Lock className="h-4 w-4 text-amber-300 shrink-0" />
              ) : (
                <Trash2 className="h-4 w-4 text-red-400 shrink-0" />
              )}
              <div className="min-w-0">
                <h3 className="text-sm font-semibold text-zinc-100 truncate">
                  {isVault ? 'Lixeira do Cofre' : 'Lixeira'}
                </h3>
                {data && (
                  <p className="text-[11px] text-zinc-400 truncate">
                    {data.count} item(ns) · {formatBytes(data.total_bytes)} · auto-limpeza após{' '}
                    {data.retention_days} dia(s)
                  </p>
                )}
              </div>
            </div>
            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={loadTrash}
                disabled={loading}
                className="btn-secondary py-1 px-2 text-[11px]"
                title="Atualizar Lixeira"
              >
                <RefreshCw className={`h-3 w-3 ${loading ? 'animate-spin' : ''}`} />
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

          {/* Search */}
          <div className="shrink-0 px-4 py-2.5 sm:px-5 border-b border-white/[0.06]">
            <div className="relative">
              <Search className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-zinc-500" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Pesquisar na Lixeira por nome ou caminho..."
                className="input-glass w-full pl-9 py-1.5 text-xs"
              />
            </div>
          </div>

          {/* Body */}
          <div className="flex-1 min-h-0 overflow-y-auto px-4 py-3 sm:px-5 space-y-2">
            {err && (
              <div className="rounded-xl border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-300">
                {err}
              </div>
            )}

            {data && !data.enabled && (
              <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-[11px] text-amber-200">
                A Lixeira está desativada nas Configurações Avançadas. Novos itens excluídos serão apagados permanentemente.
              </div>
            )}

            {loading && !data ? (
              <div className="flex items-center justify-center gap-2 py-12 text-xs text-zinc-400">
                <Loader2 className="h-4 w-4 animate-spin text-emerald-400" />
                Carregando Lixeira...
              </div>
            ) : filtered.length === 0 ? (
              <div className="py-12 text-center space-y-1">
                <Trash2 className="h-7 w-7 mx-auto text-zinc-600" />
                <p className="text-xs text-zinc-400">
                  {search.trim()
                    ? 'Nenhum item corresponde à busca.'
                    : isVault
                    ? 'A Lixeira do Cofre está vazia.'
                    : 'A Lixeira está vazia.'}
                </p>
              </div>
            ) : (
              filtered.map((item) => {
                const exp = expiryLabel(item.expires_at);
                const isBusy = busyId === `res:${item.id}` || busyId === `del:${item.id}`;
                return (
                  <div
                    key={item.id}
                    className="flex flex-col sm:flex-row sm:items-center gap-2.5 rounded-xl border border-white/[0.08] bg-white/[0.025] p-3"
                  >
                    <div className="flex items-start gap-2.5 min-w-0 flex-1">
                      <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-white/[0.08] bg-white/[0.04]">
                        {item.is_dir ? (
                          <Folder className="h-4 w-4 text-amber-300" />
                        ) : item.is_video ? (
                          <Film className="h-4 w-4 text-violet-300" />
                        ) : item.is_image ? (
                          <ImageIcon className="h-4 w-4 text-sky-300" />
                        ) : item.is_audio ? (
                          <Music className="h-4 w-4 text-pink-300" />
                        ) : (
                          <FileIcon className="h-4 w-4 text-zinc-400" />
                        )}
                      </div>
                      <div className="min-w-0 flex-1 space-y-0.5 text-xs">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="font-medium text-zinc-100 truncate max-w-[240px]">
                            {item.name}
                          </span>
                          <span
                            className={`rounded-full px-1.5 py-0.5 text-[9px] font-semibold ${
                              exp.urgent
                                ? 'bg-red-500/20 text-red-300 border border-red-500/30'
                                : 'bg-white/[0.06] text-zinc-400 border border-white/[0.08]'
                            }`}
                          >
                            {exp.text}
                          </span>
                        </div>
                        <div className="font-mono text-[10px] text-zinc-400 flex flex-wrap gap-x-2">
                          <span>{formatBytes(item.size)}</span>
                          <span>Excluído em {formatShortDate(item.deleted_at)}</span>
                        </div>
                        <div
                          className="truncate font-mono text-[10px] text-zinc-500"
                          title={item.original_path}
                        >
                          De: {item.original_path}
                        </div>
                      </div>
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0 justify-end">
                      {!item.is_dir && (item.is_video || item.is_image || item.is_audio) && (
                        <button
                          type="button"
                          onClick={() => setPreviewItem(item)}
                          className="inline-flex items-center gap-1 rounded-lg border border-sky-500/35 bg-sky-500/15 px-2.5 py-1.5 text-[11px] font-medium text-sky-200 hover:bg-sky-500/25"
                          title={item.is_video ? 'Assistir vídeo da Lixeira' : 'Visualizar arquivo'}
                        >
                          <Play className="h-3 w-3" />
                          {item.is_video ? 'Assistir' : item.is_audio ? 'Ouvir' : 'Ver'}
                        </button>
                      )}
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => handleRestore(item)}
                        className="inline-flex items-center gap-1 rounded-lg border border-emerald-500/35 bg-emerald-500/15 px-2.5 py-1.5 text-[11px] font-medium text-emerald-200 hover:bg-emerald-500/25 disabled:opacity-50"
                      >
                        {busyId === `res:${item.id}` ? (
                          <Loader2 className="h-3 w-3 animate-spin" />
                        ) : (
                          <RotateCcw className="h-3 w-3" />
                        )}
                        Restaurar
                      </button>
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => setConfirmState({ kind: 'one', item })}
                        className="inline-flex items-center gap-1 rounded-lg border border-red-500/30 bg-red-500/10 px-2.5 py-1.5 text-[11px] font-medium text-red-200 hover:bg-red-500/20 disabled:opacity-50"
                      >
                        <Trash2 className="h-3 w-3" />
                        Apagar
                      </button>
                    </div>
                  </div>
                );
              })
            )}
          </div>

          {/* Footer */}
          <div className="shrink-0 border-t border-white/[0.08] px-4 py-3 sm:px-5 pb-[max(0.75rem,env(safe-area-inset-bottom))] flex items-center justify-between gap-2">
            {data && data.count > 0 ? (
              <button
                type="button"
                disabled={busyId !== null}
                onClick={() => setConfirmState({ kind: 'empty' })}
                className="btn-danger text-xs inline-flex items-center gap-1.5"
              >
                <Trash2 className="h-3.5 w-3.5" />
                Esvaziar Lixeira ({data.count})
              </button>
            ) : (
              <span className="text-[11px] text-zinc-500">
                {isVault
                  ? 'Isolada e invisível enquanto o Cofre estiver trancado.'
                  : 'Itens expirados são removidos automaticamente.'}
              </span>
            )}
            <button type="button" onClick={onClose} className="btn-secondary text-xs ml-auto">
              Fechar
            </button>
          </div>
        </div>
      </div>

      {previewItem && (
        <div
          className="fixed inset-0 z-[75] flex flex-col items-center justify-center bg-black/90 backdrop-blur-md p-3 sm:p-6 gap-3"
          onClick={() => setPreviewItem(null)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-4xl flex flex-wrap items-center justify-between gap-2 rounded-xl border border-white/[0.12] bg-[#0B0E14]/90 px-3.5 py-2.5"
          >
            <div className="min-w-0 flex-1">
              <div className="truncate text-sm font-semibold text-zinc-100">{previewItem.name}</div>
              <div className="truncate font-mono text-[10px] text-zinc-400">
                {formatBytes(previewItem.size)} · De: {previewItem.original_path}
              </div>
            </div>
            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                disabled={busyId !== null}
                onClick={async () => {
                  const target = previewItem;
                  setPreviewItem(null);
                  await handleRestore(target);
                }}
                className="inline-flex items-center gap-1 rounded-lg border border-emerald-500/35 bg-emerald-500/15 px-2.5 py-1.5 text-[11px] font-medium text-emerald-200 hover:bg-emerald-500/25"
              >
                <RotateCcw className="h-3 w-3" />
                Restaurar
              </button>
              <button
                type="button"
                disabled={busyId !== null}
                onClick={() => setConfirmState({ kind: 'one', item: previewItem })}
                className="inline-flex items-center gap-1 rounded-lg border border-red-500/35 bg-red-500/15 px-2.5 py-1.5 text-[11px] font-medium text-red-200 hover:bg-red-500/25"
              >
                <Trash2 className="h-3 w-3" />
                Apagar
              </button>
              <button
                type="button"
                onClick={() => setPreviewItem(null)}
                className="rounded-lg p-1.5 text-zinc-400 hover:bg-white/[0.1] hover:text-zinc-100"
                aria-label="Fechar pré-visualização"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
          </div>

          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-4xl flex items-center justify-center"
          >
            {previewItem.is_video ? (
              <video
                src={
                  isVault
                    ? api.vaultTrashMediaUrl(previewItem.id)
                    : api.trashMediaUrl(previewItem.id)
                }
                controls
                autoPlay
                playsInline
                className="max-h-[72dvh] w-full rounded-xl bg-black border border-white/[0.1]"
              />
            ) : previewItem.is_image ? (
              <img
                src={
                  isVault
                    ? api.vaultTrashMediaUrl(previewItem.id)
                    : api.trashMediaUrl(previewItem.id)
                }
                alt={previewItem.name}
                className="max-h-[74dvh] max-w-full rounded-xl object-contain border border-white/[0.1] bg-black/50"
              />
            ) : (
              <div className="w-full max-w-md rounded-xl border border-white/[0.12] bg-[#0B0E14] p-5 space-y-3">
                <div className="flex items-center gap-2 text-xs text-zinc-300">
                  <Music className="h-4 w-4 text-pink-300 shrink-0" />
                  <span className="truncate">{previewItem.name}</span>
                </div>
                <audio
                  src={
                    isVault
                      ? api.vaultTrashMediaUrl(previewItem.id)
                      : api.trashMediaUrl(previewItem.id)
                  }
                  controls
                  autoPlay
                  className="w-full"
                />
              </div>
            )}
          </div>
        </div>
      )}

      <ConfirmModal
        open={Boolean(confirmState)}
        variant="danger"
        title={
          confirmState?.kind === 'empty'
            ? isVault
              ? 'Esvaziar Lixeira do Cofre?'
              : 'Esvaziar Lixeira?'
            : 'Apagar definitivamente?'
        }
        description={
          confirmState?.kind === 'empty'
            ? 'Todos os itens desta Lixeira serão removidos permanentemente e não poderão ser recuperados.'
            : 'Este item será removido permanentemente do disco e não poderá ser recuperado.'
        }
        details={
          confirmState?.kind === 'empty' && data
            ? [
                { label: 'Itens', value: `${data.count}` },
                { label: 'Espaço a liberar', value: formatBytes(data.total_bytes) },
              ]
            : confirmState?.kind === 'one'
            ? [
                { label: 'Nome', value: confirmState.item.name },
                { label: 'Tamanho', value: formatBytes(confirmState.item.size) },
                { label: 'Origem', value: confirmState.item.original_path },
              ]
            : []
        }
        confirmLabel={confirmState?.kind === 'empty' ? 'Esvaziar agora' : 'Apagar de vez'}
        loading={busyId !== null}
        onConfirm={handleConfirmDelete}
        onCancel={() => setConfirmState(null)}
      />
    </>
  );
}
