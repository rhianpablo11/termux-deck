import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Columns2,
  Copy,
  Film,
  Folder,
  FolderOpen,
  HardDrive,
  Image as ImageIcon,
  Loader2,
  Lock,
  Play,
  RefreshCw,
  Scissors,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import { ConfirmModal } from './ConfirmModal';
import { DuplicateCompareModal } from './DuplicateCompareModal';
import { ApiError, api } from '../lib/api';
import { formatBytes, formatVideoDuration } from '../lib/format';
import type {
  DupBgScanStatus,
  DuplicateGroup,
  DuplicateItem,
  DuplicatesReport,
  StorageAnalysis,
} from '../lib/types';

function fmtOffset(sec: number): string {
  const s = Math.max(0, Math.round(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`;
  return `${m}:${String(r).padStart(2, '0')}`;
}

function formatDate(unixSec: number): string {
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

interface Props {
  open: boolean;
  currentPath?: string;
  initialTab?: 'storage' | 'duplicates';
  vaultOnly?: boolean;
  inVaultContext?: boolean;
  vaultCurrentPath?: string;
  onClose: () => void;
  onNavigateFolder?: (path: string) => void;
  onNavigateVaultFolder?: (relDir: string) => void;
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
  vaultOnly = false,
  inVaultContext = false,
  vaultCurrentPath = '',
  onClose,
  onNavigateFolder,
  onNavigateVaultFolder,
  onChanged,
  onNotify,
  onError,
}: Props) {
  const isVaultUi = vaultOnly || inVaultContext;
  const [tab, setTab] = useState<'storage' | 'duplicates'>(initialTab);
  const [scope, setScope] = useState<'all' | 'folder' | 'vault' | 'vault_folder'>('all');
  const [includeVisual, setIncludeVisual] = useState(false);
  const [recursive, setRecursive] = useState(true);
  const [excludedDirs, setExcludedDirs] = useState<Set<string>>(new Set());

  const [storage, setStorage] = useState<StorageAnalysis | null>(null);
  const [storageLoading, setStorageLoading] = useState(false);

  const [dups, setDups] = useState<DuplicatesReport | null>(null);
  const [dupsLoading, setDupsLoading] = useState(false);
  const [selectedDupPaths, setSelectedDupPaths] = useState<Set<string>>(new Set());
  const [selectedVaultDupPaths, setSelectedVaultDupPaths] = useState<Set<string>>(new Set());
  const [compareState, setCompareState] = useState<{
    group: DuplicateGroup;
    isVault: boolean;
    leftIdx: number;
    rightIdx: number;
  } | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false);
  const [trashEnabled, setTrashEnabled] = useState(true);
  const [trashDays, setTrashDays] = useState(30);
  const [err, setErr] = useState('');
  const [bgScan, setBgScan] = useState<DupBgScanStatus | null>(null);
  const [bgStarting, setBgStarting] = useState(false);
  const [bgEnabled, setBgEnabled] = useState(true);
  const prevBgRunningRef = useRef(false);
  const skipNextDupFetchRef = useRef(false);
  const wasOpenRef = useRef(false);
  const storageReqIdRef = useRef(0);
  const dupReqIdRef = useRef(0);
  const onErrorRef = useRef(onError);
  onErrorRef.current = onError;
  const onNotifyRef = useRef(onNotify);
  onNotifyRef.current = onNotify;
  const [visibleCount, setVisibleCount] = useState(25);

  useEffect(() => {
    if (!open) {
      wasOpenRef.current = false;
      return;
    }
    if (wasOpenRef.current) return;
    wasOpenRef.current = true;
    setTab(vaultOnly || inVaultContext ? 'duplicates' : initialTab);
    setCompareState(null);
    setErr('');
    setExcludedDirs(new Set());
    if (vaultOnly || inVaultContext) {
      setScope(vaultCurrentPath ? 'vault_folder' : 'vault');
    } else {
      setScope(initialTab === 'duplicates' && currentPath ? 'folder' : 'all');
    }
  }, [open, initialTab, currentPath, vaultOnly, inVaultContext, vaultCurrentPath]);

  useEffect(() => {
    setExcludedDirs(new Set());
  }, [scope, currentPath, vaultCurrentPath]);

  const loadStorage = useCallback(async (useFolder: boolean) => {
    const reqId = ++storageReqIdRef.current;
    setStorageLoading(true);
    setErr('');
    try {
      const res = await api.analyzeStorage(useFolder && currentPath ? currentPath : undefined);
      if (reqId !== storageReqIdRef.current) return;
      setStorage(res);
    } catch (e) {
      if (reqId !== storageReqIdRef.current) return;
      if (e instanceof ApiError && e.status === 423) {
        onErrorRef.current?.(e);
        return;
      }
      setErr(e instanceof Error ? e.message : 'Erro ao analisar armazenamento.');
    } finally {
      if (reqId === storageReqIdRef.current) setStorageLoading(false);
    }
  }, [currentPath]);

  const applyDuplicatesReport = useCallback((res: DuplicatesReport) => {
    setDups(res);
    setVisibleCount(25);
    // Pre-select extra exact copies safely: NEVER pre-select a healthy file when another copy is corrupted,
    // and never pre-select anything when ALL copies in a group are corrupted.
    const pubSel = new Set<string>();
    for (const g of res.groups) {
      const anyHealthy = g.files.some((f) => !f.corrupted);
      if (!anyHealthy) continue;
      for (const f of g.files) {
        if (!f.suggested_keep) pubSel.add(f.path);
      }
    }
    const vSel = new Set<string>();
    for (const g of res.vault_groups) {
      const anyHealthy = g.files.some((f) => !f.corrupted);
      if (!anyHealthy) continue;
      for (const f of g.files) {
        if (!f.suggested_keep) vSel.add(f.path);
      }
    }
    setSelectedDupPaths(pubSel);
    setSelectedVaultDupPaths(vSel);
  }, []);

  const pruneDeletedPathsFromState = useCallback(
    (pathsToRemove: Set<string>, isVaultTarget: boolean) => {
      if (pathsToRemove.size === 0) return;
      const pruneGroups = (list: DuplicateGroup[] | undefined) => {
        if (!list) return list;
        const out: DuplicateGroup[] = [];
        for (const g of list) {
          const files = g.files.filter((f) => !pathsToRemove.has(f.path));
          if (files.length >= 2) {
            const wasted =
              g.match_type === 'exact'
                ? g.size * (files.length - 1)
                : files.slice(1).reduce((acc, f) => acc + f.size, 0);
            out.push({ ...g, files, count: files.length, wasted_bytes: wasted });
          }
        }
        return out;
      };
      const applyToReport = (rep: DuplicatesReport): DuplicatesReport => {
        if (isVaultTarget) {
          const vg = pruneGroups(rep.vault_groups) || [];
          const vvg = pruneGroups(rep.vault_visual_groups) || [];
          return {
            ...rep,
            vault_groups: vg,
            vault_wasted_bytes: vg.reduce((a, g) => a + g.wasted_bytes, 0),
            vault_visual_groups: vvg,
            vault_visual_wasted_bytes: vvg.reduce((a, g) => a + g.wasted_bytes, 0),
          };
        }
        const pg = pruneGroups(rep.groups) || [];
        const pvg = pruneGroups(rep.visual_groups) || [];
        return {
          ...rep,
          groups: pg,
          group_count: pg.length,
          wasted_bytes: pg.reduce((a, g) => a + g.wasted_bytes, 0),
          visual_groups: pvg,
          visual_wasted_bytes: pvg.reduce((a, g) => a + g.wasted_bytes, 0),
        };
      };
      setDups((prev) => (prev ? applyToReport(prev) : prev));
      setBgScan((prev) =>
        prev && prev.result ? { ...prev, result: applyToReport(prev.result) } : prev
      );
      if (isVaultTarget) {
        setSelectedVaultDupPaths((prev) => {
          const next = new Set(prev);
          pathsToRemove.forEach((p) => next.delete(p));
          return next;
        });
      } else {
        setSelectedDupPaths((prev) => {
          const next = new Set(prev);
          pathsToRemove.forEach((p) => next.delete(p));
          return next;
        });
      }
    },
    []
  );

  const loadBgScan = useCallback(
    async (withResult = false) => {
      const useVault = vaultOnly || scope === 'vault' || scope === 'vault_folder';
      try {
        const st = useVault
          ? await api.vaultGetDupBgScan(withResult)
          : await api.getDupBgScan(withResult);
        if (prevBgRunningRef.current && st.status === 'completed' && !withResult) {
          // Fetch full result ONCE when transitioning running -> completed
          const full = useVault
            ? await api.vaultGetDupBgScan(true)
            : await api.getDupBgScan(true);
          setBgScan(full);
          prevBgRunningRef.current = false;
          if (full.result) {
            skipNextDupFetchRef.current = true;
            setIncludeVisual(true);
            applyDuplicatesReport(full.result);
            onNotifyRef.current(
              'ok',
              `Varredura visual concluída: ${full.groups_found} grupo(s)${
                full.clip_groups_found > 0 ? ` (${full.clip_groups_found} corte(s))` : ''
              }.`
            );
          }
          return;
        }
        setBgScan(st);
        prevBgRunningRef.current = st.status === 'running';
      } catch {
        // ignore
      }
    },
    [vaultOnly, scope, applyDuplicatesReport]
  );

  useEffect(() => {
    if (!open || tab !== 'duplicates') return;
    api
      .getMediaSettings()
      .then((c) => {
        setBgEnabled(c.dup_bg_scan_enabled !== false);
        setTrashEnabled(c.trash_enabled !== false);
        setTrashDays(c.trash_retention_days || 30);
      })
      .catch(() => {});
    loadBgScan(false);
  }, [open, tab, scope, loadBgScan]);

  useEffect(() => {
    if (!open || tab !== 'duplicates' || bgScan?.status !== 'running') return;
    const id = window.setInterval(() => loadBgScan(false), 1500);
    return () => window.clearInterval(id);
  }, [open, tab, bgScan?.status, loadBgScan]);

  const handleStartBgScan = async (forceRefresh = false) => {
    const isVaultScope = vaultOnly || scope === 'vault' || scope === 'vault_folder';
    setBgStarting(true);
    setErr('');
    try {
      const st = isVaultScope
        ? await api.vaultStartDupBgScan({
            vault_subpath:
              scope === 'vault_folder' && vaultCurrentPath ? vaultCurrentPath : undefined,
            recursive,
            exclude_dirs: recursive ? Array.from(excludedDirs) : [],
            force_refresh: forceRefresh,
          })
        : await api.startDupBgScan({
            path: scope === 'folder' && currentPath ? currentPath : undefined,
            recursive,
            exclude_dirs: recursive ? Array.from(excludedDirs) : [],
            force_refresh: forceRefresh,
          });
      setBgScan(st);
      prevBgRunningRef.current = true;
      onNotify(
        'ok',
        forceRefresh
          ? 'Nova varredura visual (ignorando cache) iniciada em segundo plano.'
          : 'Varredura visual profunda iniciada em segundo plano.'
      );
    } catch (e) {
      if (e instanceof ApiError && e.status === 423) {
        onError?.(e);
        return;
      }
      setErr(e instanceof Error ? e.message : 'Erro ao iniciar varredura em segundo plano.');
    } finally {
      setBgStarting(false);
    }
  };

  const handleCancelBgScan = async () => {
    const isVaultScope = vaultOnly || scope === 'vault' || scope === 'vault_folder';
    try {
      const st = isVaultScope ? await api.vaultCancelDupBgScan() : await api.cancelDupBgScan();
      setBgScan(st);
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Erro ao cancelar varredura.');
    }
  };

  const loadDuplicates = useCallback(
    async (
      activeScope: 'all' | 'folder' | 'vault' | 'vault_folder',
      visual = includeVisual,
      rec = recursive,
      excl: Set<string> = excludedDirs,
      forceRefresh = false
    ) => {
      const reqId = ++dupReqIdRef.current;
      setDupsLoading(true);
      setErr('');
      try {
        const isVaultScope = vaultOnly || activeScope === 'vault' || activeScope === 'vault_folder';
        const res = await api.findDuplicates(
          !isVaultScope && activeScope === 'folder' && currentPath ? currentPath : undefined,
          {
            includeVisual: visual,
            vaultOnly: isVaultScope,
            vaultSubpath:
              isVaultScope && activeScope === 'vault_folder' && vaultCurrentPath
                ? vaultCurrentPath
                : undefined,
            recursive: rec,
            excludeDirs: rec ? Array.from(excl) : [],
            forceRefresh,
          }
        );
        if (reqId !== dupReqIdRef.current) return;
        applyDuplicatesReport(res);
      } catch (e) {
        if (reqId !== dupReqIdRef.current) return;
        if (e instanceof ApiError && e.status === 423) {
          onErrorRef.current?.(e);
          return;
        }
        setErr(e instanceof Error ? e.message : 'Erro ao buscar duplicados.');
      } finally {
        if (reqId === dupReqIdRef.current) setDupsLoading(false);
      }
    },
    [currentPath, vaultCurrentPath, includeVisual, vaultOnly, recursive, excludedDirs, applyDuplicatesReport]
  );

  useEffect(() => {
    if (!open) return;
    if (tab === 'storage' && !vaultOnly) {
      loadStorage(scope === 'folder' && Boolean(currentPath));
    } else {
      if (skipNextDupFetchRef.current) {
        skipNextDupFetchRef.current = false;
        return;
      }
      loadDuplicates(scope, includeVisual, recursive, excludedDirs);
    }
  }, [open, tab, scope, currentPath, vaultOnly, includeVisual, recursive, excludedDirs, loadStorage, loadDuplicates]);

  const totalSelectedCount = selectedDupPaths.size + selectedVaultDupPaths.size;
  const totalSelectedBytes = useMemo(() => {
    let sum = 0;
    const seen = new Set<string>();
    const addGroups = (list: DuplicateGroup[] | undefined, sel: Set<string>, prefix: string) => {
      for (const g of list || []) {
        for (const f of g.files) {
          const k = `${prefix}:${f.path}`;
          if (sel.has(f.path) && !seen.has(k)) {
            seen.add(k);
            sum += f.size;
          }
        }
      }
    };
    addGroups(dups?.groups, selectedDupPaths, 'p');
    addGroups(dups?.visual_groups, selectedDupPaths, 'p');
    addGroups(dups?.vault_groups, selectedVaultDupPaths, 'v');
    addGroups(dups?.vault_visual_groups, selectedVaultDupPaths, 'v');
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

  const handleDeleteSelected = () => {
    if (totalSelectedCount === 0) return;
    setConfirmDeleteOpen(true);
  };

  const executeDeleteSelected = async (permanent: boolean) => {
    setDeleting(true);
    try {
      let deleted = 0;
      let failed = 0;
      if (selectedDupPaths.size > 0) {
        const res = await api.batchDeleteFiles(Array.from(selectedDupPaths), permanent);
        deleted += res.deleted || 0;
        failed += res.failed || 0;
      }
      if (selectedVaultDupPaths.size > 0) {
        const res = await api.vaultOpenBatchDelete(Array.from(selectedVaultDupPaths), permanent);
        deleted += res.deleted || 0;
        failed += res.failed || 0;
      }
      onNotify(
        failed > 0 ? 'err' : 'ok',
        `${deleted} duplicado(s) ${
          permanent || !trashEnabled ? 'apagado(s) definitivamente' : 'movido(s) para a Lixeira'
        } (${formatBytes(totalSelectedBytes)})${failed > 0 ? ` · ${failed} erro(s)` : ''}.`
      );
      setConfirmDeleteOpen(false);
      // Update state locally for instant (<50ms) feedback without re-scanning everything!
      pruneDeletedPathsFromState(new Set(selectedDupPaths), false);
      pruneDeletedPathsFromState(new Set(selectedVaultDupPaths), true);
      onChanged?.();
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

  const handleDeleteFromCompare = async (item: DuplicateItem, permanent: boolean) => {
    if (!compareState) return;
    const { isVault } = compareState;
    try {
      if (isVault) await api.vaultOpenDelete(item.path, permanent);
      else await api.deleteFile(item.path, permanent);
      onNotify(
        'ok',
        `'${item.name}' ${
          permanent || !trashEnabled ? 'apagado permanentemente' : 'movido para a Lixeira'
        }.`
      );
      pruneDeletedPathsFromState(new Set([item.path]), isVault);
      const remaining = compareState.group.files.filter((f) => f.path !== item.path);
      if (remaining.length < 2) {
        setCompareState(null);
      } else {
        setCompareState({
          ...compareState,
          group: { ...compareState.group, files: remaining, count: remaining.length },
          leftIdx: 0,
          rightIdx: Math.min(1, remaining.length - 1),
        });
      }
      onChanged?.();
    } catch (e) {
      if (e instanceof ApiError && e.status === 423) {
        onError?.(e);
        return;
      }
      onNotify('err', e instanceof Error ? e.message : 'Erro ao excluir arquivo.');
      throw e;
    }
  };

  if (!open) return null;

  const previewUrlFor = (f: DuplicateItem, isVault: boolean, large = false) => {
    if (!f.is_image && !f.is_video) return null;
    if (isVault) {
      return large && f.is_image
        ? api.vaultOpenDownloadUrl(f.path, true)
        : api.vaultOpenThumbUrl(f.path, large ? 720 : 240);
    }
    return large && f.is_image
      ? api.downloadUrl(f.path, true)
      : api.thumbUrl(f.path, large ? 720 : 240);
  };

  const renderGroup = (g: DuplicateGroup, isVault: boolean) => {
    const isVisual = g.match_type === 'visual';
    const isClip = g.match_subtype === 'clip_match';
    const hasVisualMedia = g.files.some((f) => f.is_image || f.is_video);
    return (
      <div
        key={`${isVault ? 'v' : 'p'}:${g.hash}`}
        className={`rounded-xl border p-3 space-y-2.5 ${
          isClip
            ? 'border-amber-500/40 bg-amber-500/[0.06]'
            : isVault
            ? 'border-amber-500/30 bg-amber-500/[0.05]'
            : isVisual
            ? 'border-violet-500/30 bg-violet-500/[0.05]'
            : 'border-white/[0.08] bg-white/[0.02]'
        }`}
      >
        <div className="space-y-1">
          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
            <div className="flex flex-wrap items-center gap-1.5 font-medium text-zinc-200">
              {isVault && <Lock className="h-3 w-3 text-amber-300" />}
              {isClip ? (
                <span className="inline-flex items-center gap-1 rounded-full border border-amber-500/45 bg-amber-500/18 px-1.5 py-0.5 text-[9px] font-semibold text-amber-200">
                  <Scissors className="h-2.5 w-2.5" />
                  Corte / Trecho · {g.similarity_pct ?? 90}%
                  {g.clip_offset_sec != null && ` · em ${fmtOffset(g.clip_offset_sec)}`}
                </span>
              ) : isVisual ? (
                <span className="inline-flex items-center gap-1 rounded-full border border-violet-500/35 bg-violet-500/15 px-1.5 py-0.5 text-[9px] font-semibold text-violet-200">
                  <Sparkles className="h-2.5 w-2.5" />
                  {g.similarity_pct ?? 90}% similar
                </span>
              ) : null}
              <span>
                {g.count} {isClip ? 'arquivos relacionados' : isVisual ? 'parecidos' : 'cópias idênticas'}
              </span>
              {!isVisual && (
                <span className="font-mono text-zinc-400">· {formatBytes(g.size)} cada</span>
              )}
            </div>
            <div className="flex items-center gap-1.5">
              {hasVisualMedia && g.files.length >= 2 && (
                <button
                  type="button"
                  onClick={() =>
                    setCompareState({ group: g, isVault, leftIdx: 0, rightIdx: 1 })
                  }
                  className="inline-flex items-center gap-1 rounded-lg border border-sky-500/35 bg-sky-500/15 px-2 py-0.5 text-[10px] font-medium text-sky-200 hover:bg-sky-500/25 transition"
                >
                  <Columns2 className="h-3 w-3" />
                  Comparar
                </button>
              )}
              <span className="rounded-full bg-red-500/15 border border-red-500/25 px-2 py-0.5 font-mono text-[10px] text-red-200">
                -{formatBytes(g.wasted_bytes)}
              </span>
            </div>
          </div>
          {isVisual && g.visual_detail && (
            <div className="font-mono text-[10px] text-zinc-400">{g.visual_detail}</div>
          )}
        </div>
        <div className="space-y-1.5">
          {g.files.map((f) => {
            const checked = isVault
              ? selectedVaultDupPaths.has(f.path)
              : selectedDupPaths.has(f.path);
            const thumb = previewUrlFor(f, isVault, false);
            return (
              <div
                key={f.path}
                className={`flex items-center gap-2.5 rounded-lg p-1.5 text-xs transition ${
                  checked
                    ? 'bg-red-500/12 border border-red-500/25'
                    : 'hover:bg-white/[0.05] border border-transparent'
                }`}
              >
                <label className="flex items-center gap-2.5 min-w-0 flex-1 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={() => toggleDup(isVault, f.path)}
                    className="accent-red-400 shrink-0"
                  />
                  {thumb ? (
                    <img
                      src={thumb}
                      alt={f.name}
                      loading="lazy"
                      className="h-11 w-11 shrink-0 rounded-lg object-cover bg-black/40 border border-white/[0.08]"
                    />
                  ) : (
                    <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg bg-white/[0.05] text-zinc-400 border border-white/[0.07]">
                      {f.is_video ? (
                        <Film className="h-4 w-4 text-violet-300" />
                      ) : f.is_image ? (
                        <ImageIcon className="h-4 w-4 text-sky-300" />
                      ) : (
                        <Copy className="h-4 w-4" />
                      )}
                    </div>
                  )}
                  <div className="min-w-0 flex-1 space-y-0.5">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="truncate font-medium text-zinc-100 max-w-[260px]">
                        {f.name}
                      </span>
                      {f.suggested_keep && (
                        <span className="rounded bg-emerald-500/20 px-1.5 py-0.5 text-[9px] font-semibold text-emerald-300">
                          {f.quality_reason || (isVisual ? 'Melhor qualidade' : 'Sugerido manter')}
                        </span>
                      )}
                      {f.corrupted && (
                        <span
                          className="rounded bg-red-500/25 border border-red-500/40 px-1.5 py-0.5 text-[9px] font-semibold text-red-200"
                          title={f.integrity_error || 'Arquivo corrompido'}
                        >
                          ⚠ Corrompido
                        </span>
                      )}
                      {isClip && !f.suggested_keep && f.clip_offset_sec != null && (
                        <span className="rounded bg-amber-500/20 px-1.5 py-0.5 font-mono text-[9px] font-semibold text-amber-200">
                          Trecho em {fmtOffset(f.clip_offset_sec)}
                          {f.clip_coverage_pct != null ? ` (${f.clip_coverage_pct}%)` : ''}
                        </span>
                      )}
                    </div>
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 font-mono text-[10px] text-zinc-400">
                      <span>{formatBytes(f.size)}</span>
                      {f.width && f.height && (
                        <span className="text-sky-300">{f.width}×{f.height}</span>
                      )}
                      {f.fps != null && f.fps > 0 && (
                        <span className={f.fps >= 50 ? 'text-emerald-300 font-semibold' : 'text-zinc-300'}>
                          {Math.round(f.fps)} fps
                        </span>
                      )}
                      {f.bitrate_kbps != null && f.bitrate_kbps > 0 && (
                        <span>
                          {f.bitrate_kbps >= 1000
                            ? `${(f.bitrate_kbps / 1000).toFixed(1)} Mbps`
                            : `${f.bitrate_kbps} kbps`}
                        </span>
                      )}
                      {f.codec && <span className="uppercase text-zinc-500">{f.codec}</span>}
                      {f.duration != null && f.duration > 0 && (
                        <span>{formatVideoDuration(f.duration)}</span>
                      )}
                      {f.modified > 0 && <span>{formatDate(f.modified)}</span>}
                    </div>
                    <div className="truncate font-mono text-[10px] text-zinc-500">{f.path}</div>
                  </div>
                </label>
                {((isVault && onNavigateVaultFolder) || (!isVault && onNavigateFolder)) && (
                  <button
                    type="button"
                    onClick={() => {
                      if (isVault && onNavigateVaultFolder) {
                        onNavigateVaultFolder(f.dir === '.' ? '' : f.dir);
                      } else if (!isVault && onNavigateFolder) {
                        onNavigateFolder(f.dir);
                        onClose();
                      }
                    }}
                    className="shrink-0 rounded-lg p-1.5 text-zinc-400 hover:bg-white/[0.08] hover:text-emerald-300"
                    title="Abrir pasta do arquivo"
                  >
                    <FolderOpen className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
            );
          })}
        </div>
      </div>
    );
  };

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
    <>
    <div
      className="fixed inset-0 z-[55] flex items-end sm:items-center justify-center bg-black/75 backdrop-blur-sm p-0 sm:p-4"
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="glass-card w-full max-w-3xl max-h-[92dvh] rounded-b-none sm:rounded-2xl flex flex-col overflow-hidden"
      >
        {/* Header */}
        <div className="shrink-0 flex flex-col sm:flex-row sm:items-center justify-between gap-2 px-4 py-3 sm:px-5 border-b border-white/[0.08]">
          <div className="flex items-center justify-between gap-2 w-full sm:w-auto sm:flex-1 min-w-0">
            <div className="flex items-center gap-2 min-w-0">
              <HardDrive className="h-4 w-4 text-emerald-400 shrink-0" />
              <h3 className="text-sm font-semibold text-zinc-100 truncate">
                {vaultOnly ? 'Duplicados do Cofre' : 'Espaço & Arquivos Duplicados'}
              </h3>
            </div>
            <button
              type="button"
              onClick={onClose}
              className="sm:hidden rounded-lg p-1.5 text-zinc-400 hover:bg-white/[0.08] hover:text-zinc-100 shrink-0"
              aria-label="Fechar"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
          <div className="flex items-center justify-end gap-1.5 w-full sm:w-auto">
            {!vaultOnly && (
            <div className="grid grid-cols-2 sm:inline-flex w-full sm:w-auto rounded-xl border border-white/[0.08] bg-white/[0.04] p-0.5 text-xs">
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
            )}
            <button
              type="button"
              onClick={onClose}
              className="hidden sm:inline-flex rounded-lg p-1.5 text-zinc-400 hover:bg-white/[0.08] hover:text-zinc-100 shrink-0"
              aria-label="Fechar"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Scope bar */}
        <div className="shrink-0 flex flex-wrap items-center justify-between gap-2 px-4 py-2 sm:px-5 border-b border-white/[0.06] text-xs">
          <div className="flex flex-wrap items-center gap-1.5">
            {tab === 'duplicates' && isVaultUi ? (
              <>
                <button
                  type="button"
                  onClick={() => setScope('vault')}
                  className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-[11px] font-medium transition ${
                    scope === 'vault'
                      ? 'border-amber-500/45 bg-amber-500/18 text-amber-200'
                      : 'border-white/[0.08] bg-white/[0.03] text-zinc-400 hover:text-zinc-100'
                  }`}
                >
                  <Lock className="h-3 w-3" />
                  Apenas Cofre
                </button>
                {vaultCurrentPath && (
                  <button
                    type="button"
                    onClick={() => setScope('vault_folder')}
                    title={vaultCurrentPath}
                    className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-[11px] font-medium transition ${
                      scope === 'vault_folder'
                        ? 'border-amber-500/45 bg-amber-500/18 text-amber-200'
                        : 'border-white/[0.08] bg-white/[0.03] text-zinc-400 hover:text-zinc-100'
                    }`}
                  >
                    <FolderOpen className="h-3 w-3" />
                    Pasta atual (Cofre)
                  </button>
                )}
                {!vaultOnly && (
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
                )}
              </>
            ) : (
              <>
                <button
                  type="button"
                  onClick={() => setScope('all')}
                  className={`rounded-lg border px-2.5 py-1 text-[11px] font-medium transition ${
                    scope === 'all' || (tab === 'storage' && scope !== 'folder')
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
              </>
            )}
          </div>
          <button
            type="button"
            disabled={storageLoading || dupsLoading}
            onClick={() => {
              if (tab === 'storage') loadStorage(scope === 'folder' && Boolean(currentPath));
              else loadDuplicates(scope, includeVisual, recursive, excludedDirs, true);
            }}
            className="btn-secondary py-1 px-2.5 text-[11px]"
            title={
              tab === 'duplicates'
                ? 'Atualizar e recalcular ignorando o cache do servidor'
                : 'Recalcular uso de armazenamento'
            }
          >
            <RefreshCw className={`h-3 w-3 ${storageLoading || dupsLoading ? 'animate-spin' : ''}`} />
            Atualizar
          </button>
        </div>
        {tab === 'duplicates' && scope === 'vault_folder' && vaultCurrentPath && (
          <div className="shrink-0 flex items-center gap-1.5 px-4 py-1.5 sm:px-5 border-b border-amber-500/20 bg-amber-500/[0.05] text-[11px] font-mono text-amber-200">
            <Lock className="h-3 w-3 shrink-0" />
            <span className="truncate">Cofre / {vaultCurrentPath}</span>
          </div>
        )}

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
              <div className="space-y-2">
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={dupsLoading}
                    onClick={() => setIncludeVisual((v) => !v)}
                    className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-medium transition ${
                      includeVisual
                        ? 'border-violet-500/45 bg-violet-500/20 text-violet-200'
                        : 'border-white/[0.08] bg-white/[0.04] text-zinc-300 hover:bg-white/[0.08]'
                    }`}
                  >
                    <Sparkles className="h-3.5 w-3.5" />
                    <span>Comparação visual (dHash)</span>
                    <span
                      className={`rounded-full px-1.5 py-0.5 text-[9px] font-mono font-semibold ${
                        includeVisual
                          ? 'bg-violet-500/20 text-violet-300 border border-violet-500/35'
                          : 'bg-white/[0.08] text-zinc-400'
                      }`}
                    >
                      {includeVisual ? 'ON' : 'OFF'}
                    </span>
                  </button>
                  <button
                    type="button"
                    disabled={dupsLoading}
                    onClick={() => setRecursive((r) => !r)}
                    className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-medium transition ${
                      recursive
                        ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300'
                        : 'border-white/[0.08] bg-white/[0.04] text-zinc-300 hover:bg-white/[0.08]'
                    }`}
                  >
                    <Folder className="h-3.5 w-3.5" />
                    <span>Incluir subpastas</span>
                    <span
                      className={`rounded-full px-1.5 py-0.5 text-[9px] font-mono font-semibold ${
                        recursive
                          ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/35'
                          : 'bg-white/[0.08] text-zinc-400'
                      }`}
                    >
                      {recursive ? 'ON' : 'OFF'}
                    </span>
                  </button>
                  {bgEnabled && (
                    <button
                      type="button"
                      disabled={bgStarting || bgScan?.status === 'running'}
                      onClick={() => handleStartBgScan(false)}
                      className="inline-flex items-center gap-1.5 rounded-xl border border-sky-500/40 bg-sky-500/15 px-3 py-1.5 text-xs font-medium text-sky-200 hover:bg-sky-500/25 disabled:opacity-50 transition"
                      title="Análise visual profunda (incluindo cortes/trechos) em segundo plano sem travar a tela"
                    >
                      {bgStarting || bgScan?.status === 'running' ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Play className="h-3.5 w-3.5" />
                      )}
                      <span>Analisar em 2º plano</span>
                    </button>
                  )}
                </div>

                {/* Live background scan progress bar */}
                {bgScan && bgScan.status === 'running' && (
                  <div className="rounded-xl border border-sky-500/35 bg-sky-500/[0.08] p-3 space-y-1.5 text-xs">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="inline-flex items-center gap-1.5 font-medium text-sky-200 min-w-0">
                        <Loader2 className="h-3.5 w-3.5 animate-spin shrink-0" />
                        <span className="truncate">
                          {bgScan.phase || 'Analisando...'}
                          {bgScan.current_file ? ` · ${bgScan.current_file}` : ''}
                        </span>
                      </span>
                      <div className="flex items-center gap-2 shrink-0">
                        <span className="font-mono text-[11px] text-sky-100">
                          {bgScan.processed}/{bgScan.total} ({bgScan.percent}%)
                          {bgScan.eta_seconds ? ` · ETA ${bgScan.eta_seconds}s` : ''}
                        </span>
                        <button
                          type="button"
                          onClick={handleCancelBgScan}
                          className="rounded-lg border border-red-500/35 bg-red-500/15 px-2 py-0.5 text-[10px] font-medium text-red-200 hover:bg-red-500/25"
                        >
                          Cancelar
                        </button>
                      </div>
                    </div>
                    <div className="h-2 w-full overflow-hidden rounded-full bg-white/[0.08]">
                      <div
                        className="h-full rounded-full bg-sky-400 transition-all duration-300"
                        style={{ width: `${bgScan.percent}%` }}
                      />
                    </div>
                  </div>
                )}

                {bgScan && bgScan.status === 'completed' && bgScan.groups_found >= 0 && (
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-emerald-500/30 bg-emerald-500/[0.07] px-3 py-2 text-xs">
                    <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                      <span className="text-emerald-200">
                        Varredura em 2º plano pronta ({bgScan.scope_label}):{' '}
                        <strong>{bgScan.groups_found} grupo(s)</strong>
                        {bgScan.clip_groups_found > 0 ? ` · ${bgScan.clip_groups_found} corte(s)` : ''}
                      </span>
                      {bgScan.result && !bgScan.result.schema_version && (
                        <span className="rounded-full border border-amber-500/40 bg-amber-500/15 px-2 py-0.5 text-[10px] font-medium text-amber-200">
                          Sem checagem de integridade — clique em Refazer
                        </span>
                      )}
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      {bgEnabled && (
                        <button
                          type="button"
                          disabled={bgStarting}
                          onClick={() => handleStartBgScan(true)}
                          className="inline-flex items-center gap-1 rounded-lg border border-sky-500/35 bg-sky-500/15 px-2.5 py-1 text-[11px] font-medium text-sky-200 hover:bg-sky-500/25 disabled:opacity-50 transition"
                          title="Refazer varredura ignorando todo o cache (hashes, dHash e integridade)"
                        >
                          <RefreshCw className="h-3 w-3" />
                          Refazer (novo scan)
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={async () => {
                          const useVault = vaultOnly || scope === 'vault' || scope === 'vault_folder';
                          let res = bgScan.result;
                          if (!res) {
                            const full = useVault
                              ? await api.vaultGetDupBgScan(true)
                              : await api.getDupBgScan(true);
                            setBgScan(full);
                            res = full.result;
                          }
                          if (res) {
                            skipNextDupFetchRef.current = true;
                            setIncludeVisual(true);
                            applyDuplicatesReport(res);
                          }
                        }}
                        className="btn-secondary py-1 px-2.5 text-[11px]"
                      >
                        Carregar resultado
                      </button>
                    </div>
                  </div>
                )}

                {dups && (dups.visual_pending_videos || 0) > 0 && bgEnabled && bgScan?.status !== 'running' && (
                  <div className="rounded-xl border border-amber-500/30 bg-amber-500/[0.06] px-3 py-2 text-[11px] text-amber-200">
                    {dups.visual_pending_videos} vídeo(s) ficaram com assinatura leve para manter a resposta rápida. Clique em <strong>Analisar em 2º plano</strong> para fazer a varredura profunda completa (incluindo detecção de cortes).
                  </div>
                )}

                {recursive && dups?.subfolders && dups.subfolders.length > 0 && (
                  <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                    <span className="text-zinc-500 mr-0.5">Subpastas:</span>
                    {dups.subfolders.map((sf) => {
                      const included = !excludedDirs.has(sf);
                      return (
                        <button
                          key={sf}
                          type="button"
                          disabled={dupsLoading}
                          onClick={() =>
                            setExcludedDirs((prev) => {
                              const next = new Set(prev);
                              if (next.has(sf)) next.delete(sf);
                              else next.add(sf);
                              return next;
                            })
                          }
                          className={`inline-flex items-center gap-1 rounded-lg border px-2 py-0.5 font-mono transition ${
                            included
                              ? 'border-emerald-500/35 bg-emerald-500/12 text-emerald-300'
                              : 'border-white/[0.08] bg-white/[0.03] text-zinc-500 line-through'
                          }`}
                          title={
                            included
                              ? `Clique para ignorar "${sf}" na busca`
                              : `Clique para incluir "${sf}" na busca`
                          }
                        >
                          <span>{included ? '✓' : '×'}</span>
                          <span>{sf}</span>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>

              {dupsLoading && (
                <div className="flex items-center justify-center gap-2 py-8 text-xs text-zinc-400">
                  <Loader2 className="h-4 w-4 animate-spin text-sky-400" />
                  {includeVisual
                    ? 'Comparando hashes SHA-256 e similaridade visual (dHash)...'
                    : 'Comparando arquivos por hash SHA-256...'}
                </div>
              )}

              {dups && !dupsLoading && (
                <>
                  <div className="rounded-xl border border-white/[0.08] bg-white/[0.02] px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
                    <div className="flex flex-wrap items-center gap-2 text-zinc-200">
                      <Copy className="h-3.5 w-3.5 text-sky-300" />
                      <span>
                        <strong>
                          {dups.group_count +
                            dups.vault_groups.length +
                            (dups.visual_groups?.length || 0) +
                            (dups.vault_visual_groups?.length || 0)}
                        </strong>{' '}
                        grupo(s) · {dups.scanned_files} arquivo(s)
                        {includeVisual && dups.visual_scanned != null
                          ? ` · ${dups.visual_scanned} mídia(s) visuais`
                          : ''}
                      </span>
                      {(dups.cache_hits || 0) > 0 && (
                        <span className="rounded-full border border-sky-500/25 bg-sky-500/10 px-2 py-0.5 font-mono text-[10px] text-sky-300">
                          ⚡ {dups.cache_hits} em cache
                        </span>
                      )}
                    </div>
                    <span className="font-mono text-[11px] text-amber-300">
                      Recuperável:{' '}
                      {formatBytes(
                        dups.wasted_bytes +
                          dups.vault_wasted_bytes +
                          (dups.visual_wasted_bytes || 0) +
                          (dups.vault_visual_wasted_bytes || 0)
                      )}
                    </span>
                  </div>

                  {dups.groups.length === 0 &&
                  dups.vault_groups.length === 0 &&
                  (dups.visual_groups?.length || 0) === 0 &&
                  (dups.vault_visual_groups?.length || 0) === 0 ? (
                    <div className="py-10 text-center text-xs text-zinc-400">
                      {dups.scanned_files === 0 && !recursive
                        ? "Nenhum arquivo solto diretamente na raiz deste escopo (subpastas desativadas). Ative 'Incluir subpastas' ou clique em 'Pasta atual'."
                        : includeVisual
                        ? 'Nenhum duplicado exato ou visualmente parecido encontrado neste escopo.'
                        : 'Nenhum arquivo duplicado exato encontrado neste escopo.'}
                    </div>
                  ) : (
                    <div className="space-y-3">
                      {dups.groups.slice(0, visibleCount).map((g) => renderGroup(g, false))}
                      {(dups.visual_groups?.length || 0) > 0 && (
                        <div className="space-y-2 pt-2 border-t border-violet-500/20">
                          <div className="flex items-center gap-1.5 text-[11px] font-semibold text-violet-200">
                            <Sparkles className="h-3.5 w-3.5" />
                            Visualmente parecidos ({formatBytes(dups.visual_wasted_bytes || 0)})
                          </div>
                          {dups.visual_groups!.slice(0, visibleCount).map((g) => renderGroup(g, false))}
                        </div>
                      )}
                      {(dups.vault_groups.length > 0 ||
                        (dups.vault_visual_groups?.length || 0) > 0) && (
                        <div className="space-y-2 pt-2 border-t border-amber-500/20">
                          <div className="flex items-center gap-1.5 text-[11px] font-semibold text-amber-200">
                            <Lock className="h-3.5 w-3.5" />
                            Duplicados dentro do Cofre (
                            {formatBytes(
                              dups.vault_wasted_bytes + (dups.vault_visual_wasted_bytes || 0)
                            )}
                            )
                          </div>
                          {dups.vault_groups.slice(0, visibleCount).map((g) => renderGroup(g, true))}
                          {(dups.vault_visual_groups || []).slice(0, visibleCount).map((g) => renderGroup(g, true))}
                        </div>
                      )}
                      {(dups.groups.length > visibleCount ||
                        (dups.visual_groups?.length || 0) > visibleCount ||
                        dups.vault_groups.length > visibleCount ||
                        (dups.vault_visual_groups?.length || 0) > visibleCount) && (
                        <div className="flex items-center justify-center gap-2 pt-2">
                          <button
                            type="button"
                            onClick={() => setVisibleCount((c) => c + 25)}
                            className="btn-secondary text-xs py-1.5 px-3"
                          >
                            Mostrar mais 25
                          </button>
                          <button
                            type="button"
                            onClick={() => setVisibleCount(10000)}
                            className="btn-secondary text-xs py-1.5 px-3"
                          >
                            Mostrar todos
                          </button>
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
                : includeVisual
                ? 'Exatos (SHA-256) + parecidos (dHash 64-bit). Revise antes de apagar.'
                : 'Ative "Comparação visual" para encontrar mídias parecidas.'}
            </span>
          )}
          <button type="button" onClick={onClose} className="btn-secondary text-xs ml-auto">
            Fechar
          </button>
        </div>
      </div>
    </div>

    {/* Comparador Visual & Vídeos Sincronizados (fora do glass-card para nunca ser cortado por backdrop-filter) */}
    {compareState && (
      <DuplicateCompareModal
        group={compareState.group}
        isVault={compareState.isVault}
        leftIdx={compareState.leftIdx}
        rightIdx={compareState.rightIdx}
        selectedPaths={
          compareState.isVault ? selectedVaultDupPaths : selectedDupPaths
        }
        onChangeSideIdx={(side, idx) =>
          setCompareState((s) =>
            s ? { ...s, [side === 'left' ? 'leftIdx' : 'rightIdx']: idx } : s
          )
        }
        onTogglePath={(p) => toggleDup(compareState.isVault, p)}
        onDeleteNow={handleDeleteFromCompare}
        trashEnabled={trashEnabled}
        trashDays={trashDays}
        onClose={() => setCompareState(null)}
      />
    )}

    <ConfirmModal
      open={confirmDeleteOpen}
      variant="danger"
      title={
        trashEnabled
          ? `Remover ${totalSelectedCount} cópia(s) duplicada(s)?`
          : `Apagar ${totalSelectedCount} cópia(s) duplicada(s)?`
      }
      description={
        trashEnabled
          ? 'As cópias selecionadas serão enviadas para a Lixeira (você pode restaurá-las depois).'
          : 'A Lixeira está desativada. Os arquivos serão apagados permanentemente.'
      }
      details={[
        { label: 'Quantidade', value: `${totalSelectedCount} arquivo(s)` },
        { label: 'Espaço a liberar', value: formatBytes(totalSelectedBytes) },
      ]}
      showPermanentOption={trashEnabled}
      defaultPermanent={!trashEnabled}
      trashDays={trashDays}
      confirmLabel={trashEnabled ? 'Mover para a Lixeira' : 'Apagar permanentemente'}
      loading={deleting}
      onConfirm={({ permanent }) => executeDeleteSelected(permanent)}
      onCancel={() => !deleting && setConfirmDeleteOpen(false)}
    />
    </>
  );
}
