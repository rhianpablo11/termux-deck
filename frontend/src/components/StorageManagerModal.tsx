import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Copy,
  Folder,
  HardDrive,
  Loader2,
  Lock,
  RefreshCw,
  Trash2,
  X,
} from 'lucide-react';
import { ApiError, api } from '../lib/api';
import { formatBytes } from '../lib/format';
import type { DuplicateGroup, DuplicatesReport, StorageAnalysis } from '../lib/types';

interface Props {
  open: boolean;
  currentPath?: string;
  initialTab?: 'storage' | 'duplicates';
  onClose: () => void;
  onNavigateFolder?: (path: string) => void;
  onChanged?: () => void;
  onNotify: (type: 'ok' | 'err', text: string) => void;
  onError?: (err: unknown) => void;
}

const CAT_COLORS: Record<string, string> = {
  videos: 'bg-violet-500',
  images: 'bg-sky-500',
  audio: 'bg-pink-500',
  archives: 'bg-amber-500',
  documents: 'bg-emerald-500',
  other: 'bg-zinc-500',
  cache_system: 'bg-slate-400',
};

export function StorageManagerModal({
  open,
  currentPath = '',
  initialTab = 'storage',
  onClose,
  onNavigateFolder,
  onChanged,
  onNotify,
  onError,
}: Props) {
  const [tab, setTab] = useState<'storage' | 'duplicates'>(initialTab);
  const [scope, setScope] = useState<'all' | 'folder'>('all');

  const [storage, setStorage] = useState<StorageAnalysis | null>(null);
  const [storageLoading, setStorageLoading] = useState(false);

  const [dups, setDups] = useState<DuplicatesReport | null>(null);
  const [dupsLoading, setDupsLoading] = useState(false);
  const [selectedDupPaths, setSelectedDupPaths] = useState<Set<string>>(new Set());
  const [selectedVaultDupPaths, setSelectedVaultDupPaths] = useState<Set<string>>(new Set());
  const [deleting, setDeleting] = useState(false);
  const [err, setErr] = useState('');

  useEffect(() => {
    if (!open) return;
    setTab(initialTab);
    setErr('');
    setScope(initialTab === 'duplicates' && currentPath ? 'folder' : 'all');
  }, [open, initialTab, currentPath]);

  const loadStorage = useCallback(async (useFolder: boolean) => {
    setStorageLoading(true);
    setErr('');
    try {
      const res = await api.analyzeStorage(useFolder && currentPath ? currentPath : undefined);
      setStorage(res);
    } catch (e) {
      if (e instanceof ApiError && e.status === 423) {
        onError?.(e);
        return;
      }
      setErr(e instanceof Error ? e.message : 'Erro ao analisar armazenamento.');
    } finally {
      setStorageLoading(false);
    }
  }, [currentPath, onError]);

  const loadDuplicates = useCallback(async (useFolder: boolean) => {
    setDupsLoading(true);
    setErr('');
    try {
      const res = await api.findDuplicates(useFolder && currentPath ? currentPath : undefined);
      setDups(res);
      // Pre-select extra copies (keep suggested_keep unchecked)
      const pubSel = new Set<string>();
      for (const g of res.groups) {
        for (const f of g.files) {
          if (!f.suggested_keep) pubSel.add(f.path);
        }
      }
      const vSel = new Set<string>();
      for (const g of res.vault_groups) {
        for (const f of g.files) {
          if (!f.suggested_keep) vSel.add(f.path);
        }
      }
      setSelectedDupPaths(pubSel);
      setSelectedVaultDupPaths(vSel);
    } catch (e) {
      if (e instanceof ApiError && e.status === 423) {
        onError?.(e);
        return;
      }
      setErr(e instanceof Error ? e.message : 'Erro ao buscar duplicados.');
    } finally {
      setDupsLoading(false);
    }
  }, [currentPath, onError]);

  useEffect(() => {
    if (!open) return;
    const useFolder = scope === 'folder' && Boolean(currentPath);
    if (tab === 'storage') {
      loadStorage(useFolder);
    } else {
      loadDuplicates(useFolder);
    }
  }, [open, tab, scope, currentPath, loadStorage, loadDuplicates]);

  const totalSelectedCount = selectedDupPaths.size + selectedVaultDupPaths.size;
  const totalSelectedBytes = useMemo(() => {
    let sum = 0;
    for (const g of dups?.groups || []) {
      for (const f of g.files) {
        if (selectedDupPaths.has(f.path)) sum += f.size;
      }
    }
    for (const g of dups?.vault_groups || []) {
      for (const f of g.files) {
        if (selectedVaultDupPaths.has(f.path)) sum += f.size;
      }
    }
    return sum;
  }, [dups, selectedDupPaths, selectedVaultDupPaths]);

  const toggleDup = (isVault: boolean, p: string) => {
    if (isVault) {
      setSelectedVaultDupPaths((prev) => {
        const next = new Set(prev);
        if (next.has(p)) next.delete(p);
        else next.add(p);
        return next;
      });
    } else {
      setSelectedDupPaths((prev) => {
        const next = new Set(prev);
        if (next.has(p)) next.delete(p);
        else next.add(p);
        return next;
      });
    }
  };

  const handleDeleteSelected = async () => {
    if (totalSelectedCount === 0) return;
    if (
      !window.confirm(
        `Apagar permanentemente ${totalSelectedCount} cópia(s) duplicada(s) (${formatBytes(totalSelectedBytes)})?`
      )
    ) {
      return;
    }
    setDeleting(true);
    try {
      let deleted = 0;
      let failed = 0;
      if (selectedDupPaths.size > 0) {
        const res = await api.batchDeleteFiles(Array.from(selectedDupPaths));
        deleted += res.deleted || 0;
        failed += res.failed || 0;
      }
      if (selectedVaultDupPaths.size > 0) {
        const res = await api.vaultOpenBatchDelete(Array.from(selectedVaultDupPaths));
        deleted += res.deleted || 0;
        failed += res.failed || 0;
      }
      onNotify(
        failed > 0 ? 'err' : 'ok',
        `${deleted} duplicado(s) removido(s) (${formatBytes(totalSelectedBytes)})${
          failed > 0 ? ` · ${failed} erro(s)` : ''
        }.`
      );
      onChanged?.();
      await loadDuplicates(scope === 'folder' && Boolean(currentPath));
    } catch (e) {
      if (e instanceof ApiError && e.status === 423) {
        onError?.(e);
        return;
      }
      onNotify('err', e instanceof Error ? e.message : 'Erro ao remover duplicados.');
    } finally {
      setDeleting(false);
    }
  };

  if (!open) return null;

  const renderGroup = (g: DuplicateGroup, isVault: boolean) => (
    <div
      key={`${isVault ? 'v' : 'p'}:${g.hash}`}
      className={`rounded-xl border p-3 space-y-2 ${
        isVault
          ? 'border-amber-500/30 bg-amber-500/[0.05]'
          : 'border-white/[0.08] bg-white/[0.02]'
      }`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
        <div className="flex items-center gap-1.5 font-medium text-zinc-200">
          {isVault && <Lock className="h-3 w-3 text-amber-300" />}
          <span>{g.count} cópias idênticas</span>
          <span className="font-mono text-zinc-400">· {formatBytes(g.size)} cada</span>
        </div>
        <span className="rounded-full bg-red-500/15 border border-red-500/25 px-2 py-0.5 font-mono text-[10px] text-red-200">
          Desperdício: {formatBytes(g.wasted_bytes)}
        </span>
      </div>
      <div className="space-y-1">
        {g.files.map((f) => {
          const checked = isVault
            ? selectedVaultDupPaths.has(f.path)
            : selectedDupPaths.has(f.path);
          return (
            <label
              key={f.path}
              className={`flex items-start gap-2 rounded-lg px-2 py-1.5 text-xs cursor-pointer transition ${
                checked ? 'bg-red-500/12 border border-red-500/25' : 'hover:bg-white/[0.05] border border-transparent'
              }`}
            >
              <input
                type="checkbox"
                checked={checked}
                onChange={() => toggleDup(isVault, f.path)}
                className="mt-0.5 accent-red-400 shrink-0"
              />
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="truncate font-medium text-zinc-100">{f.name}</span>
                  {f.suggested_keep && (
                    <span className="rounded bg-emerald-500/20 px-1.5 py-0.5 text-[9px] font-semibold text-emerald-300">
                      Sugerido manter
                    </span>
                  )}
                </div>
                <div className="truncate font-mono text-[10px] text-zinc-500">{f.path}</div>
              </div>
            </label>
          );
        })}
      </div>
    </div>
  );

  const usedPct =
    storage && storage.disk_total > 0
      ? Math.min(100, Math.round((storage.disk_used / storage.disk_total) * 100))
      : 0;

  const catTotalForBar = storage
    ? Math.max(
        1,
        storage.categories.reduce((acc, c) => acc + c.bytes, 0) +
          (storage.vault?.total_bytes || 0)
      )
    : 1;

  return (
    <div
      className="fixed inset-0 z-[55] flex items-end sm:items-center justify-center bg-black/75 backdrop-blur-sm p-0 sm:p-4"
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="glass-card w-full max-w-3xl max-h-[92dvh] rounded-b-none sm:rounded-2xl flex flex-col overflow-hidden"
      >
        {/* Header */}
        <div className="shrink-0 flex flex-wrap items-center justify-between gap-2 px-4 py-3 sm:px-5 border-b border-white/[0.08]">
          <div className="flex items-center gap-2">
            <HardDrive className="h-4 w-4 text-emerald-400 shrink-0" />
            <h3 className="text-sm font-semibold text-zinc-100">
              Espaço & Arquivos Duplicados
            </h3>
          </div>
          <div className="flex items-center gap-1.5">
            <div className="inline-flex rounded-xl border border-white/[0.08] bg-white/[0.04] p-0.5 text-xs">
              <button
                type="button"
                onClick={() => setTab('storage')}
                className={`rounded-lg px-2.5 py-1 font-medium transition ${
                  tab === 'storage'
                    ? 'bg-emerald-500/20 text-emerald-300'
                    : 'text-zinc-400 hover:text-zinc-100'
                }`}
              >
                Armazenamento
              </button>
              <button
                type="button"
                onClick={() => setTab('duplicates')}
                className={`rounded-lg px-2.5 py-1 font-medium transition ${
                  tab === 'duplicates'
                    ? 'bg-sky-500/20 text-sky-300'
                    : 'text-zinc-400 hover:text-zinc-100'
                }`}
              >
                Duplicados
              </button>
            </div>
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg p-1.5 text-zinc-400 hover:bg-white/[0.08] hover:text-zinc-100"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Scope bar */}
        <div className="shrink-0 flex flex-wrap items-center justify-between gap-2 px-4 py-2 sm:px-5 border-b border-white/[0.06] text-xs">
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => setScope('all')}
              className={`rounded-lg border px-2.5 py-1 text-[11px] font-medium transition ${
                scope === 'all'
                  ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300'
                  : 'border-white/[0.08] bg-white/[0.03] text-zinc-400 hover:text-zinc-100'
              }`}
            >
              Todo o servidor
            </button>
            {currentPath && (
              <button
                type="button"
                onClick={() => setScope('folder')}
                className={`rounded-lg border px-2.5 py-1 text-[11px] font-medium transition ${
                  scope === 'folder'
                    ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300'
                    : 'border-white/[0.08] bg-white/[0.03] text-zinc-400 hover:text-zinc-100'
                }`}
              >
                Pasta atual
              </button>
            )}
          </div>
          <button
            type="button"
            disabled={storageLoading || dupsLoading}
            onClick={() => {
              const useFolder = scope === 'folder' && Boolean(currentPath);
              if (tab === 'storage') loadStorage(useFolder);
              else loadDuplicates(useFolder);
            }}
            className="btn-secondary py-1 px-2.5 text-[11px]"
          >
            <RefreshCw className={`h-3 w-3 ${storageLoading || dupsLoading ? 'animate-spin' : ''}`} />
            Atualizar
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 min-h-0 overflow-y-auto px-4 py-3.5 sm:px-5 space-y-4">
          {err && (
            <div className="rounded-xl border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-300">
              {err}
            </div>
          )}

          {tab === 'storage' && (
            <>
              {storageLoading && !storage && (
                <div className="flex items-center justify-center gap-2 py-12 text-xs text-zinc-400">
                  <Loader2 className="h-4 w-4 animate-spin text-emerald-400" />
                  Calculando uso de disco...
                </div>
              )}

              {storage && (
                <>
                  {/* Disk summary */}
                  <div className="rounded-xl border border-white/[0.08] bg-white/[0.02] p-3.5 space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                      <span className="font-semibold text-zinc-100">Disco principal</span>
                      <span className="font-mono text-[11px] text-zinc-300">
                        {formatBytes(storage.disk_used)} usados ·{' '}
                        <span className="text-emerald-300">{formatBytes(storage.disk_free)} livres</span>{' '}
                        / {formatBytes(storage.disk_total)} ({usedPct}%)
                      </span>
                    </div>
                    <div className="h-2.5 w-full overflow-hidden rounded-full bg-white/[0.08]">
                      <div
                        className={`h-full rounded-full transition-all ${
                          usedPct >= 90 ? 'bg-red-400' : usedPct >= 75 ? 'bg-amber-400' : 'bg-emerald-400'
                        }`}
                        style={{ width: `${usedPct}%` }}
                      />
                    </div>
                  </div>

                  {/* Category stacked bar & cards */}
                  <div className="space-y-2.5">
                    <div className="flex h-3 w-full overflow-hidden rounded-full bg-white/[0.06]">
                      {storage.categories
                        .filter((c) => c.bytes > 0)
                        .map((c) => (
                          <div
                            key={c.key}
                            title={`${c.label}: ${formatBytes(c.bytes)}`}
                            className={`${CAT_COLORS[c.key] || 'bg-zinc-500'} h-full`}
                            style={{ width: `${(c.bytes / catTotalForBar) * 100}%` }}
                          />
                        ))}
                      {storage.vault && storage.vault.total_bytes > 0 && (
                        <div
                          title={`Cofre: ${formatBytes(storage.vault.total_bytes)}`}
                          className="bg-amber-400 h-full"
                          style={{ width: `${(storage.vault.total_bytes / catTotalForBar) * 100}%` }}
                        />
                      )}
                    </div>

                    <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-2">
                      {storage.categories.map((c) => (
                        <div
                          key={c.key}
                          className="rounded-xl border border-white/[0.06] bg-white/[0.02] px-3 py-2"
                        >
                          <div className="flex items-center gap-1.5 text-[11px] text-zinc-400">
                            <span className={`h-2 w-2 rounded-full ${CAT_COLORS[c.key] || 'bg-zinc-500'}`} />
                            <span className="truncate">{c.label}</span>
                          </div>
                          <div className="mt-1 font-mono text-xs font-semibold text-zinc-100">
                            {formatBytes(c.bytes)}
                          </div>
                          <div className="text-[10px] text-zinc-500">{c.count} arq.</div>
                        </div>
                      ))}
                    </div>
                  </div>

                  {/* Vault breakdown — ONLY rendered when backend confirmed Vault is unlocked in this session */}
                  {storage.vault && (
                    <div className="rounded-xl border border-amber-500/35 bg-amber-500/[0.06] p-3.5 space-y-2.5">
                      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                        <span className="inline-flex items-center gap-1.5 font-semibold text-amber-200">
                          <Lock className="h-3.5 w-3.5" />
                          Cofre (Destrancado)
                        </span>
                        <span className="font-mono text-[11px] text-amber-100">
                          {formatBytes(storage.vault.total_bytes)} · {storage.vault.total_count} arq.
                          {' '}(A: {formatBytes(storage.vault.open_bytes)} · B: {formatBytes(storage.vault.encrypted_bytes)})
                        </span>
                      </div>
                      <div className="grid grid-cols-2 sm:grid-cols-3 gap-1.5">
                        {storage.vault.categories
                          .filter((c) => c.bytes > 0)
                          .map((c) => (
                            <div
                              key={c.key}
                              className="rounded-lg border border-amber-400/20 bg-black/25 px-2.5 py-1.5 flex items-center justify-between gap-2 text-[11px]"
                            >
                              <span className="text-zinc-300 truncate">{c.label}</span>
                              <span className="font-mono text-amber-200 shrink-0">
                                {formatBytes(c.bytes)} ({c.count})
                              </span>
                            </div>
                          ))}
                      </div>
                    </div>
                  )}

                  {/* Top folders */}
                  {storage.top_folders.length > 0 && (
                    <div className="space-y-1.5">
                      <h4 className="text-[11px] font-semibold uppercase tracking-wider text-zinc-400">
                        Maiores pastas
                      </h4>
                      <div className="divide-y divide-white/[0.05] rounded-xl border border-white/[0.06] bg-white/[0.02]">
                        {storage.top_folders.slice(0, 8).map((f) => (
                          <button
                            key={f.path}
                            type="button"
                            onClick={() => {
                              if (onNavigateFolder) {
                                onNavigateFolder(f.path);
                                onClose();
                              }
                            }}
                            className="flex w-full items-center justify-between gap-3 px-3 py-2 text-left text-xs hover:bg-white/[0.04] transition"
                          >
                            <span className="flex items-center gap-2 min-w-0">
                              <Folder className="h-3.5 w-3.5 text-amber-400 shrink-0" />
                              <span className="truncate text-zinc-200">{f.name}</span>
                            </span>
                            <span className="font-mono text-[11px] text-zinc-400 shrink-0">
                              {formatBytes(f.bytes)} · {f.count} arq.
                            </span>
                          </button>
                        ))}
                      </div>
                    </div>
                  )}

                  {/* Top files */}
                  {storage.top_files.length > 0 && (
                    <div className="space-y-1.5">
                      <h4 className="text-[11px] font-semibold uppercase tracking-wider text-zinc-400">
                        Maiores arquivos
                      </h4>
                      <div className="divide-y divide-white/[0.05] rounded-xl border border-white/[0.06] bg-white/[0.02]">
                        {storage.top_files.slice(0, 10).map((f) => (
                          <div
                            key={f.path}
                            className="flex items-center justify-between gap-3 px-3 py-2 text-xs"
                          >
                            <div className="min-w-0">
                              <div className="truncate text-zinc-200">{f.name}</div>
                              <div className="truncate font-mono text-[10px] text-zinc-500">
                                {f.path}
                              </div>
                            </div>
                            <span className="font-mono text-[11px] text-emerald-300 shrink-0">
                              {formatBytes(f.size)}
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </>
              )}
            </>
          )}

          {tab === 'duplicates' && (
            <>
              {dupsLoading && !dups && (
                <div className="flex items-center justify-center gap-2 py-12 text-xs text-zinc-400">
                  <Loader2 className="h-4 w-4 animate-spin text-sky-400" />
                  Comparando arquivos por hash SHA-256...
                </div>
              )}

              {dups && (
                <>
                  <div className="rounded-xl border border-white/[0.08] bg-white/[0.02] px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
                    <div className="flex items-center gap-2 text-zinc-200">
                      <Copy className="h-3.5 w-3.5 text-sky-300" />
                      <span>
                        <strong>{dups.group_count + dups.vault_groups.length}</strong> grupo(s) ·{' '}
                        {dups.scanned_files} arquivo(s) verificados
                      </span>
                    </div>
                    <span className="font-mono text-[11px] text-amber-300">
                      Recuperável: {formatBytes(dups.wasted_bytes + dups.vault_wasted_bytes)}
                    </span>
                  </div>

                  {dups.groups.length === 0 && dups.vault_groups.length === 0 ? (
                    <div className="py-10 text-center text-xs text-zinc-400">
                      Nenhum arquivo duplicado exato encontrado neste escopo.
                    </div>
                  ) : (
                    <div className="space-y-3">
                      {dups.groups.map((g) => renderGroup(g, false))}
                      {dups.vault_groups.length > 0 && (
                        <div className="space-y-2 pt-2 border-t border-amber-500/20">
                          <div className="flex items-center gap-1.5 text-[11px] font-semibold text-amber-200">
                            <Lock className="h-3.5 w-3.5" />
                            Duplicados dentro do Cofre ({formatBytes(dups.vault_wasted_bytes)})
                          </div>
                          {dups.vault_groups.map((g) => renderGroup(g, true))}
                        </div>
                      )}
                    </div>
                  )}
                </>
              )}
            </>
          )}
        </div>

        {/* Footer */}
        <div className="shrink-0 border-t border-white/[0.08] px-4 py-3 sm:px-5 pb-[max(0.75rem,env(safe-area-inset-bottom))] flex flex-wrap items-center justify-between gap-2">
          {tab === 'duplicates' && totalSelectedCount > 0 ? (
            <button
              type="button"
              disabled={deleting}
              onClick={handleDeleteSelected}
              className="btn-danger text-xs"
            >
              {deleting ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Trash2 className="h-3.5 w-3.5" />
              )}
              Apagar {totalSelectedCount} cópia(s) ({formatBytes(totalSelectedBytes)})
            </button>
          ) : (
            <span className="text-[11px] text-zinc-500">
              {tab === 'storage'
                ? 'Arquivos exatos são verificados por tamanho + SHA-256.'
                : 'Apenas arquivos 100% idênticos aparecem como duplicados.'}
            </span>
          )}
          <button type="button" onClick={onClose} className="btn-secondary text-xs ml-auto">
            Fechar
          </button>
        </div>
      </div>
    </div>
  );
}
