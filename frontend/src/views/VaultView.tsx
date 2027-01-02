import { FormEvent, TouchEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Archive,
  ArrowDown,
  ArrowLeftRight,
  ArrowUp,
  ArrowUpDown,
  Check,
  CheckCircle2,
  CheckSquare,
  ChevronLeft,
  ChevronRight,
  Clock,
  Download,
  Eye,
  File as FileIcon,
  FileCode,
  Film,
  Folder,
  FolderInput,
  FolderOutput,
  FolderPlus,
  HardDrive,
  Image as ImageIcon,
  Info,
  KeyRound,
  LayoutGrid,
  List,
  Loader2,
  Lock,
  Music,
  Pencil,
  Save,
  Search,
  Shield,
  ShieldCheck,
  Trash2,
  Unlock,
  Upload,
  Wand2,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { api, ApiError } from '../lib/api';
import { formatBytes, formatVideoDuration } from '../lib/format';
import { detectVrFromTitle, vrBadgeLabel } from '../lib/vr';
import {
  getGridClasses,
  useGridPrefs,
} from '../lib/gridPrefs';
import { ConfirmModal } from '../components/ConfirmModal';
import { CompressModal } from '../components/CompressModal';
import { ContinueWatchingStrip } from '../components/ContinueWatchingStrip';
import { DeckAudioPlayer } from '../components/DeckAudioPlayer';
import { DeckVideoPlayer } from '../components/DeckVideoPlayer';
import { ExtractArchiveModal } from '../components/ExtractArchiveModal';
import { ImageUpscaleModal } from '../components/ImageUpscaleModal';
import { MediaMetadataModal } from '../components/MediaMetadataModal';
import { MoveJobsModal } from '../components/MoveJobsModal';
import { StorageManagerModal } from '../components/StorageManagerModal';
import { TextEditorModal } from '../components/TextEditorModal';
import { TrashModal } from '../components/TrashModal';
import { UpscaleModal, formatUpscaleEta } from '../components/UpscaleModal';
import { clearVaultPreviewCache, VideoHoverThumb } from '../components/VideoHoverThumb';
import type { AudioQueueItem, DupBgScanStatus, FileBookmark, FileEntry, MoveJobsResponse, MovePolicy, SubtitleTrack, UpscalePreviewStatus, UpscaleStatus, VaultEncryptedEntry, VaultNavTarget, VaultStatus, WatchHistoryItem } from '../lib/types';

interface Props {
  canFiles?: boolean;
  initialTarget?: VaultNavTarget | null;
  onTargetConsumed?: () => void;
  onOpenFolder?: (path: string) => void;
  onAuthRequired: () => void;
  onNotify: (type: 'ok' | 'err', text: string) => void;
}

type VaultMode = 'open' | 'encrypted';

interface LightboxItem {
  key: string;
  name: string;
  size: number;
  duration?: number | null;
  is_image: boolean;
  is_video: boolean;
  is_audio: boolean;
  inlineUrl: string;
  downloadUrl: string;
}

export function VaultView({
  canFiles = false,
  initialTarget = null,
  onTargetConsumed,
  onOpenFolder,
  onAuthRequired,
  onNotify,
}: Props) {
  const gridPrefs = useGridPrefs();
  const [status, setStatus] = useState<VaultStatus | null>(null);
  const [mode, setMode] = useState<VaultMode>('open');
  const [pw, setPw] = useState('');
  const [pwConfirm, setPwConfirm] = useState('');
  const [autoLockMin, setAutoLockMin] = useState(10);
  const [gateError, setGateError] = useState('');
  const [gateBusy, setGateBusy] = useState(false);

  // Option A (open)
  const [openPath, setOpenPath] = useState('');
  const [openParent, setOpenParent] = useState<string | null>(null);
  const [openEntries, setOpenEntries] = useState<FileEntry[]>([]);
  const [vaultContinueItems, setVaultContinueItems] = useState<WatchHistoryItem[]>([]);
  const pendingAutoOpenRef = useRef<string | null>(null);
  // Option B (encrypted)
  const [encEntries, setEncEntries] = useState<VaultEncryptedEntry[]>([]);

  const [uploadState, setUploadState] = useState<{ name: string; pct: number } | null>(null);
  const [remainingSec, setRemainingSec] = useState(0);
  const [mkdirOpen, setMkdirOpen] = useState(false);
  const [mkdirName, setMkdirName] = useState('');
  const [renameTarget, setRenameTarget] = useState<{ mode: VaultMode; id: string; name: string } | null>(null);
  const [renameVal, setRenameVal] = useState('');
  const [editing, setEditing] = useState<{ mode: VaultMode; id: string; name: string; content: string } | null>(null);
  const [savingEdit, setSavingEdit] = useState(false);
  const [changePwOpen, setChangePwOpen] = useState(false);
  const [curVaultPw, setCurVaultPw] = useState('');
  const [newVaultPw, setNewVaultPw] = useState('');
  const [newVaultPw2, setNewVaultPw2] = useState('');
  const [transferTarget, setTransferTarget] = useState<{
    direction: 'to_encrypted' | 'to_open';
    id: string;
    name: string;
  } | null>(null);
  const [transferDeleteOrig, setTransferDeleteOrig] = useState(true);
  const [transferDestDir, setTransferDestDir] = useState('');
  const [openDirs, setOpenDirs] = useState<string[]>(['']);
  const [transferBusy, setTransferBusy] = useState(false);
  const [activeMediaKey, setActiveMediaKey] = useState<string | null>(null);
  const [videoError, setVideoError] = useState(false);
  const [videoSubs, setVideoSubs] = useState<SubtitleTrack[]>([]);
  const [imgLoaded, setImgLoaded] = useState(false);
  const [imgZoom, setImgZoom] = useState(false);
  const [extractTarget, setExtractTarget] = useState<FileEntry | null>(null);
  const [extractMode, setExtractMode] = useState<'subfolder' | 'here'>('subfolder');
  const [extractPass, setExtractPass] = useState('');
  const [extracting, setExtracting] = useState(false);
  const [upscaleTarget, setUpscaleTarget] = useState<{
    path: string;
    name: string;
    size: number;
  } | null>(null);
  const [imgUpscaleTarget, setImgUpscaleTarget] = useState<{
    path: string;
    name: string;
    size: number;
  } | null>(null);
  const [upscaleInitPreviewId, setUpscaleInitPreviewId] = useState<string | null>(null);
  const [upscaleSegment, setUpscaleSegment] = useState<{ start: number; end: number } | null>(null);
  const [selectMode, setSelectMode] = useState(false);
  const [selectedKeys, setSelectedKeys] = useState<Set<string>>(new Set());
  const [compressTarget, setCompressTarget] = useState<{
    paths: string[];
    defaultName: string;
    destDir?: string;
  } | null>(null);
  const [batchDownloading, setBatchDownloading] = useState(false);
  const [batchMoveOpen, setBatchMoveOpen] = useState(false);
  const [batchMoveDest, setBatchMoveDest] = useState('');
  const [batchMovePolicy, setBatchMovePolicy] = useState<MovePolicy>('review');
  const [batchBusy, setBatchBusy] = useState(false);
  const [moveJobsData, setMoveJobsData] = useState<MoveJobsResponse | null>(null);
  const [moveJobsOpen, setMoveJobsOpen] = useState(false);
  const prevMoveActiveRef = useRef(0);
  const [dupBgScan, setDupBgScan] = useState<DupBgScanStatus | null>(null);
  const [metadataTarget, setMetadataTarget] = useState<{ path: string; name: string } | null>(null);
  const [storageOpen, setStorageOpen] = useState(false);
  const [trashOpen, setTrashOpen] = useState(false);
  const [trashCount, setTrashCount] = useState(0);
  const [trashEnabled, setTrashEnabled] = useState(true);
  const [trashDays, setTrashDays] = useState(30);
  const [confirmDelete, setConfirmDelete] = useState<
    | { kind: 'open_one'; entry: FileEntry }
    | { kind: 'enc_one'; entry: VaultEncryptedEntry }
    | { kind: 'batch'; keys: string[]; mode: VaultMode }
    | null
  >(null);
  const [confirmDeleting, setConfirmDeleting] = useState(false);
  const [search, setSearch] = useState('');
  const [typeFilter, setTypeFilter] = useState<'all' | 'dirs' | 'video' | 'image' | 'audio' | 'archive' | 'other'>('all');
  const [sortBy, setSortBy] = useState<'name' | 'modified' | 'size' | 'duration' | 'type'>(() => {
    try {
      const v = localStorage.getItem('deck_vault_sort_by');
      if (v === 'modified' || v === 'size' || v === 'duration' || v === 'type') return v;
    } catch {
      // ignore
    }
    return 'name';
  });
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>(() => {
    try {
      return localStorage.getItem('deck_vault_sort_dir') === 'desc' ? 'desc' : 'asc';
    } catch {
      return 'asc';
    }
  });
  useEffect(() => {
    try {
      localStorage.setItem('deck_vault_sort_by', sortBy);
      localStorage.setItem('deck_vault_sort_dir', sortDir);
    } catch {
      // ignore
    }
  }, [sortBy, sortDir]);
  const [highlightName, setHighlightName] = useState<string | null>(null);
  const lastTargetTsRef = useRef<number>(0);
  const [upscaleStatus, setUpscaleStatus] = useState<UpscaleStatus | null>(null);
  const [upscalePreviews, setUpscalePreviews] = useState<UpscalePreviewStatus[]>([]);
  const prevVaultUpscaleRef = useRef<Set<string>>(new Set());
  const [viewMode, setViewMode] = useState<'list' | 'grid'>(() => {
    try {
      return localStorage.getItem('termux_deck_vault_view') === 'grid' ? 'grid' : 'list';
    } catch {
      return 'list';
    }
  });
  const [failedThumbs, setFailedThumbs] = useState<Record<string, boolean>>({});

  const toggleViewMode = (m: 'list' | 'grid') => {
    setViewMode(m);
    try {
      localStorage.setItem('termux_deck_vault_view', m);
    } catch {
      // ignore
    }
  };

  // Exportar (Cofre -> S9)
  const [exportTarget, setExportTarget] = useState<{
    mode: VaultMode;
    id: string;
    name: string;
    is_dir: boolean;
  } | null>(null);
  const [exportBookmarks, setExportBookmarks] = useState<FileBookmark[]>([]);
  const [exportDest, setExportDest] = useState('');
  const [exportSuggestions, setExportSuggestions] = useState<string[]>([]);
  const [exportDeleteVault, setExportDeleteVault] = useState(false);
  const [exportBusy, setExportBusy] = useState(false);

  // Importar do S9 (S9 -> Cofre)
  const [importModalMode, setImportModalMode] = useState<VaultMode | null>(null);
  const [importBookmarks, setImportBookmarks] = useState<FileBookmark[]>([]);
  const [importPath, setImportPath] = useState('');
  const [importParent, setImportParent] = useState<string | null>(null);
  const [importEntries, setImportEntries] = useState<FileEntry[]>([]);
  const [importLoading, setImportLoading] = useState(false);
  const [importDeleteOrig, setImportDeleteOrig] = useState(true);
  const [importBusyPath, setImportBusyPath] = useState<string | null>(null);

  const openFileInput = useRef<HTMLInputElement>(null);
  const encFileInput = useRef<HTMLInputElement>(null);
  const touchStartX = useRef<number | null>(null);
  const lockDeadlineRef = useRef<number>(0);

  const clearVaultUiState = useCallback(() => {
    clearVaultPreviewCache();
    setOpenEntries([]);
    setVaultContinueItems([]);
    pendingAutoOpenRef.current = null;
    setEncEntries([]);
    setOpenPath('');
    setOpenParent(null);
    setActiveMediaKey(null);
    setEditing(null);
    setUpscaleTarget(null);
    setImgUpscaleTarget(null);
    setUpscaleInitPreviewId(null);
    setUpscaleSegment(null);
    setSelectMode(false);
    setSelectedKeys(new Set());
    setBatchMoveOpen(false);
    setMoveJobsOpen(false);
    setMoveJobsData(null);
    setDupBgScan(null);
    prevMoveActiveRef.current = 0;
    setMetadataTarget(null);
    setStorageOpen(false);
    setTrashOpen(false);
    setTrashCount(0);
    setConfirmDelete(null);
    setUpscaleStatus(null);
    setUpscalePreviews([]);
    setMkdirOpen(false);
    setRenameTarget(null);
    setChangePwOpen(false);
    setTransferTarget(null);
    setExtractTarget(null);
    setExportTarget(null);
    setImportModalMode(null);
  }, []);

  const handleVaultErr = useCallback(
    (err: unknown) => {
      if (err instanceof ApiError && err.status === 401) {
        onAuthRequired();
        return;
      }
      if (err instanceof ApiError && err.status === 423) {
        lockDeadlineRef.current = 0;
        setRemainingSec(0);
        clearVaultUiState();
        setStatus((prev) =>
          prev ? { ...prev, unlocked: false, expires_in_seconds: 0 } : prev
        );
        onNotify('err', err.message || 'Cofre trancado por inatividade.');
        return;
      }
      onNotify('err', err instanceof Error ? err.message : 'Erro no Cofre.');
    },
    [onAuthRequired, onNotify, clearVaultUiState]
  );

  const refreshStatus = useCallback(async () => {
    try {
      const st = await api.vaultStatus();
      if (st.unlocked) {
        lockDeadlineRef.current = Date.now() + Math.max(0, st.expires_in_seconds) * 1000;
      } else {
        lockDeadlineRef.current = 0;
        clearVaultUiState();
      }
      setStatus(st);
      setAutoLockMin(st.auto_lock_minutes);
      setRemainingSec(st.expires_in_seconds);
      return st;
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) onAuthRequired();
      else onNotify('err', err instanceof Error ? err.message : 'Sem acesso ao Cofre.');
      return null;
    }
  }, [onAuthRequired, onNotify, clearVaultUiState]);

  const loadOpen = useCallback(
    async (path = openPath) => {
      try {
        const res = await api.vaultOpenList(path);
        setOpenPath(res.path);
        setOpenParent(res.parent);
        setOpenEntries(res.entries);
        setSelectedKeys(new Set());
      } catch (err) {
        handleVaultErr(err);
      }
    },
    [openPath, handleVaultErr]
  );

  const loadVaultContinue = useCallback(async () => {
    try {
      const res = await api.vaultGetContinueWatching(12);
      setVaultContinueItems(res.items || []);
    } catch {
      // ignore (locked or unavailable)
    }
  }, []);

  useEffect(() => {
    if (status?.unlocked) {
      loadVaultContinue();
    } else {
      setVaultContinueItems([]);
    }
  }, [status?.unlocked, loadVaultContinue]);

  useEffect(() => {
    const pending = pendingAutoOpenRef.current;
    if (!pending || mode !== 'open' || openEntries.length === 0) return;
    const match = openEntries.find(
      (x) => !x.is_dir && (x.name === pending || x.path === pending)
    );
    if (match) {
      pendingAutoOpenRef.current = null;
      setActiveMediaKey(`open:${match.path}`);
    }
  }, [openEntries, mode]);

  const handleVaultSaveVideoProgress = useCallback(
    (
      relPath: string,
      position: number,
      duration: number,
      opts?: { ended?: boolean; keepalive?: boolean }
    ) => {
      const found = openEntries.find((x) => x.path === relPath);
      const dur = duration > 0 ? duration : found?.duration || 0;
      const pct = dur > 0 ? Math.min(100, Math.round((position / dur) * 1000) / 10) : 0;
      const isWatched =
        Boolean(opts?.ended) ||
        (dur > 0 && (position / dur >= 0.9 || (dur >= 120 && dur - position <= 20)));
      const savedPos = isWatched ? 0 : position;
      const savedPct = isWatched ? 100 : pct;

      setOpenEntries((prev) =>
        prev.map((x) =>
          x.path === relPath
            ? {
                ...x,
                watch_position: savedPos,
                watch_percent: savedPct,
                watched: isWatched,
              }
            : x
        )
      );

      setVaultContinueItems((prev) => {
        const rest = prev.filter((x) => x.path !== relPath);
        if (isWatched || savedPos < 5) return rest;
        const slash = relPath.lastIndexOf('/');
        const parent = slash >= 0 ? relPath.slice(0, slash) : '';
        return [
          {
            path: relPath,
            name: found?.name || relPath.slice(slash + 1),
            parent,
            position: savedPos,
            duration: dur,
            percent: savedPct,
            watched: false,
            updated_at: Math.floor(Date.now() / 1000),
            size: found?.size,
            modified: found?.modified,
          },
          ...rest,
        ].slice(0, 12);
      });

      api
        .vaultSaveWatchProgress(
          {
            path: relPath,
            position: isWatched ? dur : position,
            duration: dur,
            watched: opts?.ended ? true : undefined,
          },
          Boolean(opts?.keepalive)
        )
        .catch(() => {});
    },
    [openEntries]
  );

  const loadEncrypted = useCallback(async () => {
    try {
      const list = await api.vaultEncList();
      setEncEntries(list);
    } catch (err) {
      handleVaultErr(err);
    }
  }, [handleVaultErr]);

  useEffect(() => {
    refreshStatus().then((st) => {
      if (st?.unlocked) {
        loadOpen('');
        loadEncrypted();
      }
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Limpa previews em memória e fecha modais quando o Cofre tranca
  useEffect(() => {
    if (status && !status.unlocked) {
      lockDeadlineRef.current = 0;
      clearVaultUiState();
    }
  }, [status, clearVaultUiState]);

  const refreshVaultUpscaler = useCallback(async () => {
    if (!status?.unlocked) return;
    try {
      const st = await api.getUpscalerStatus();
      const vaultJobs = st.jobs.filter((j) => j.vault);
      const prev = prevVaultUpscaleRef.current;
      const nowActive = new Set(
        vaultJobs.filter((j) => j.status === 'running' || j.status === 'queued').map((j) => j.id)
      );
      const justFinished = vaultJobs.some((j) => prev.has(j.id) && j.status === 'done');
      prevVaultUpscaleRef.current = nowActive;
      setUpscaleStatus({ ...st, jobs: vaultJobs });
      if (justFinished) {
        loadOpen(openPath);
      }
    } catch (err) {
      if (err instanceof ApiError && err.status === 423) handleVaultErr(err);
    }
  }, [status?.unlocked, loadOpen, openPath, handleVaultErr]);

  const refreshVaultPreviews = useCallback(async () => {
    if (!status?.unlocked) return;
    try {
      const list = await api.listUpscalePreviews(undefined, true);
      setUpscalePreviews(list.filter((p) => p.vault));
    } catch (err) {
      if (err instanceof ApiError && err.status === 423) handleVaultErr(err);
    }
  }, [status?.unlocked, handleVaultErr]);

  useEffect(() => {
    if (!status?.unlocked) return;
    refreshVaultUpscaler();
    refreshVaultPreviews();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [status?.unlocked]);

  useEffect(() => {
    if (!status?.unlocked) return;
    const hasActive = Boolean(
      upscaleStatus?.jobs.some((j) => j.status === 'running' || j.status === 'queued')
    );
    if (!hasActive) return;
    const t = setInterval(refreshVaultUpscaler, 3000);
    return () => clearInterval(t);
  }, [status?.unlocked, upscaleStatus, refreshVaultUpscaler]);

  useEffect(() => {
    if (!status?.unlocked) return;
    const hasActive = upscalePreviews.some(
      (p) => p.status === 'running' || p.status === 'queued'
    );
    if (!hasActive) return;
    const t = setInterval(refreshVaultPreviews, 3000);
    return () => clearInterval(t);
  }, [status?.unlocked, upscalePreviews, refreshVaultPreviews]);

  const toggleVaultSelect = (k: string) => {
    setSelectedKeys((prev) => {
      const next = new Set(prev);
      if (next.has(k)) next.delete(k);
      else next.add(k);
      return next;
    });
  };

  const loadVaultMoveJobs = useCallback(async () => {
    if (!status?.unlocked) return;
    try {
      const data = await api.vaultListMoveJobs();
      const prevAct = prevMoveActiveRef.current;
      prevMoveActiveRef.current = data.active_count;
      setMoveJobsData(data);
      if (prevAct > 0 && data.active_count === 0) {
        const latest = data.jobs[0];
        if (latest) {
          onNotify(
            latest.pending_conflicts > 0 || latest.error_count > 0 ? 'err' : 'ok',
            `Movimentação no Cofre concluída: ${latest.moved} movido(s)${
              latest.pending_conflicts > 0 ? ` · ${latest.pending_conflicts} conflito(s) p/ revisar` : ''
            }${latest.error_count > 0 ? ` · ${latest.error_count} erro(s)` : ''}.`
          );
        }
        loadOpen(openPath);
      }
    } catch (err) {
      if (err instanceof ApiError && err.status === 423) {
        setMoveJobsData(null);
        setMoveJobsOpen(false);
      }
    }
  }, [status?.unlocked, openPath, onNotify]);

  useEffect(() => {
    if (!status?.unlocked) return;
    loadVaultMoveJobs();
  }, [status?.unlocked, loadVaultMoveJobs]);

  useEffect(() => {
    if (!status?.unlocked || (moveJobsData?.active_count || 0) <= 0) return;
    const id = window.setInterval(loadVaultMoveJobs, 1500);
    return () => window.clearInterval(id);
  }, [status?.unlocked, moveJobsData?.active_count, loadVaultMoveJobs]);

  const loadVaultDupBgScan = useCallback(async () => {
    if (!status?.unlocked) return;
    try {
      const st = await api.vaultGetDupBgScan(false);
      setDupBgScan(st);
    } catch (err) {
      if (err instanceof ApiError && err.status === 423) setDupBgScan(null);
    }
  }, [status?.unlocked]);

  useEffect(() => {
    if (!status?.unlocked) return;
    loadVaultDupBgScan();
  }, [status?.unlocked, loadVaultDupBgScan]);

  useEffect(() => {
    if (!status?.unlocked || dupBgScan?.status !== 'running') return;
    const id = window.setInterval(loadVaultDupBgScan, 2000);
    return () => window.clearInterval(id);
  }, [status?.unlocked, dupBgScan?.status, loadVaultDupBgScan]);

  const handleVaultBatchMove = async (e: FormEvent) => {
    e.preventDefault();
    if (selectedKeys.size === 0) return;
    setBatchBusy(true);
    try {
      const count = selectedKeys.size;
      await api.vaultStartMoveJob(Array.from(selectedKeys), batchMoveDest, batchMovePolicy);
      bumpTimer();
      onNotify(
        'ok',
        `Movendo ${count} item(ns) no Cofre em segundo plano.`
      );
      setBatchMoveOpen(false);
      setSelectMode(false);
      setSelectedKeys(new Set());
      prevMoveActiveRef.current = Math.max(prevMoveActiveRef.current, 1);
      await loadVaultMoveJobs();
    } catch (err) {
      handleVaultErr(err);
    } finally {
      setBatchBusy(false);
    }
  };

  const loadVaultTrashSummary = useCallback(async () => {
    if (!status?.unlocked) return;
    try {
      const [tr, cfg] = await Promise.all([
        api.vaultListTrash(),
        api.getMediaSettings().catch(() => null),
      ]);
      setTrashCount(tr.count);
      setTrashEnabled(tr.enabled);
      setTrashDays(cfg?.trash_retention_days || tr.retention_days || 30);
    } catch (err) {
      if (err instanceof ApiError && err.status === 423) {
        setTrashCount(0);
        setTrashOpen(false);
      }
    }
  }, [status?.unlocked]);

  useEffect(() => {
    if (!status?.unlocked) return;
    loadVaultTrashSummary();
  }, [status?.unlocked, loadVaultTrashSummary]);

  const handleVaultBatchDelete = () => {
    if (selectedKeys.size === 0) return;
    setConfirmDelete({ kind: 'batch', keys: Array.from(selectedKeys), mode });
  };

  const executeVaultConfirmDelete = async (permanent: boolean) => {
    if (!confirmDelete) return;
    setConfirmDeleting(true);
    try {
      if (confirmDelete.kind === 'batch') {
        const res =
          confirmDelete.mode === 'open'
            ? await api.vaultOpenBatchDelete(confirmDelete.keys, permanent)
            : await api.vaultEncBatchDelete(confirmDelete.keys);
        bumpTimer();
        onNotify(
          res.failed > 0 ? 'err' : 'ok',
          `${res.deleted || 0} item(ns) ${
            confirmDelete.mode === 'open' && !permanent && trashEnabled
              ? 'movido(s) para a Lixeira do Cofre'
              : 'apagado(s) definitivamente'
          }${res.failed > 0 ? ` · ${res.failed} falha(s)` : ''}.`
        );
        setSelectMode(false);
        setSelectedKeys(new Set());
        if (confirmDelete.mode === 'open') await loadOpen(openPath);
        else await loadEncrypted();
      } else if (confirmDelete.kind === 'open_one') {
        const res = await api.vaultOpenDelete(confirmDelete.entry.path, permanent);
        bumpTimer();
        onNotify(
          'ok',
          res.trashed
            ? `Movido para a Lixeira do Cofre: ${confirmDelete.entry.name}`
            : `Excluído do Cofre: ${confirmDelete.entry.name}`
        );
        loadOpen(openPath);
      } else {
        await api.vaultEncDelete(confirmDelete.entry.id);
        bumpTimer();
        onNotify('ok', `Excluído permanentemente: ${confirmDelete.entry.name}`);
        loadEncrypted();
      }
      setConfirmDelete(null);
      if (confirmDelete.kind !== 'enc_one') loadVaultTrashSummary();
    } catch (err) {
      handleVaultErr(err);
    } finally {
      setConfirmDeleting(false);
    }
  };

  const handleVaultBatchTransfer = async () => {
    if (selectedKeys.size === 0) return;
    setBatchBusy(true);
    try {
      const keys = Array.from(selectedKeys);
      const res =
        mode === 'open'
          ? await api.vaultOpenBatchEncrypt(keys, true)
          : await api.vaultEncBatchDecrypt(keys, openPath, true);
      bumpTimer();
      onNotify(
        res.failed > 0 ? 'err' : 'ok',
        mode === 'open'
          ? `${res.moved || 0} arquivo(s) criptografado(s)${res.failed > 0 ? ` · ${res.failed} falha(s)` : ''}.`
          : `${res.moved || 0} arquivo(s) movido(s) p/ Opção A${res.failed > 0 ? ` · ${res.failed} falha(s)` : ''}.`
      );
      setSelectMode(false);
      setSelectedKeys(new Set());
      await Promise.all([loadOpen(openPath), loadEncrypted()]);
      refreshStatus();
    } catch (err) {
      handleVaultErr(err);
    } finally {
      setBatchBusy(false);
    }
  };

  const openVaultPreviewItem = (pv: UpscalePreviewStatus) => {
    if (!pv.vault_rel_path) return;
    setUpscaleInitPreviewId(pv.preview_id);
    setUpscaleTarget({
      path: pv.vault_rel_path,
      name: pv.source_name || pv.vault_rel_path.split('/').pop() || 'vídeo',
      size: pv.src_size_bytes || 0,
    });
  };

  useEffect(() => {
    return () => {
      clearVaultPreviewCache();
    };
  }, []);

  // Countdown baseado em relógio real + sincronização passiva com o servidor
  useEffect(() => {
    if (!status?.unlocked) return;
    const syncLock = () => {
      if (lockDeadlineRef.current <= 0) return;
      const rem = Math.max(0, Math.ceil((lockDeadlineRef.current - Date.now()) / 1000));
      setRemainingSec(rem);
      if (rem <= 0) {
        lockDeadlineRef.current = 0;
        clearVaultUiState();
        setStatus((prev) =>
          prev ? { ...prev, unlocked: false, expires_in_seconds: 0 } : prev
        );
        refreshStatus();
      }
    };
    const t = setInterval(syncLock, 1000);
    const passivePoll = setInterval(() => {
      refreshStatus();
    }, 15000);
    const onFocusOrVis = () => {
      if (!document.hidden) {
        syncLock();
        refreshStatus();
      }
    };
    document.addEventListener('visibilitychange', onFocusOrVis);
    window.addEventListener('focus', onFocusOrVis);
    return () => {
      clearInterval(t);
      clearInterval(passivePoll);
      document.removeEventListener('visibilitychange', onFocusOrVis);
      window.removeEventListener('focus', onFocusOrVis);
    };
  }, [status?.unlocked, refreshStatus, clearVaultUiState]);

  const bumpTimer = useCallback(() => {
    if (status) {
      lockDeadlineRef.current = Date.now() + status.auto_lock_minutes * 60 * 1000;
      setRemainingSec(status.auto_lock_minutes * 60);
    }
  }, [status]);

  const handleVaultToggleWatched = useCallback(
    async (entry: FileEntry) => {
      bumpTimer();
      const nextWatched = !entry.watched;
      setOpenEntries((prev) =>
        prev.map((x) =>
          x.path === entry.path
            ? {
                ...x,
                watched: nextWatched,
                watch_position: 0,
                watch_percent: nextWatched ? 100 : 0,
              }
            : x
        )
      );
      if (nextWatched) {
        setVaultContinueItems((prev) => prev.filter((x) => x.path !== entry.path));
      }
      try {
        await api.vaultSaveWatchProgress({ path: entry.path, watched: nextWatched });
        onNotify('ok', nextWatched ? 'Marcado como visto.' : 'Marca de visto removida.');
      } catch (err) {
        handleVaultErr(err);
      }
    },
    [bumpTimer, handleVaultErr, onNotify]
  );

  const handleSetup = async (e: FormEvent) => {
    e.preventDefault();
    setGateError('');
    if (pw.length < 4) {
      setGateError('A senha do Cofre deve ter pelo menos 4 caracteres.');
      return;
    }
    if (pw !== pwConfirm) {
      setGateError('As senhas não coincidem.');
      return;
    }
    setGateBusy(true);
    try {
      const st = await api.vaultSetup(pw, autoLockMin);
      setStatus(st);
      setRemainingSec(st.expires_in_seconds);
      setPw('');
      setPwConfirm('');
      onNotify('ok', 'Cofre criado e destrancado!');
      loadOpen('');
      loadEncrypted();
    } catch (err) {
      setGateError(err instanceof Error ? err.message : 'Erro ao criar Cofre.');
    } finally {
      setGateBusy(false);
    }
  };

  const handleUnlock = async (e: FormEvent) => {
    e.preventDefault();
    setGateError('');
    setGateBusy(true);
    try {
      const st = await api.vaultUnlock(pw);
      setStatus(st);
      setRemainingSec(st.expires_in_seconds);
      setPw('');
      loadOpen('');
      loadEncrypted();
    } catch (err) {
      setGateError(err instanceof Error ? err.message : 'Senha incorreta.');
    } finally {
      setGateBusy(false);
    }
  };

  const handleLock = async () => {
    await api.vaultLock().catch(() => {});
    clearVaultPreviewCache();
    setOpenEntries([]);
    setVaultContinueItems([]);
    pendingAutoOpenRef.current = null;
    setEncEntries([]);
    setActiveMediaKey(null);
    setEditing(null);
    await refreshStatus();
    onNotify('ok', 'Cofre trancado e chave limpa da memória.');
  };

  const handleUploadOpen = async (files: FileList) => {
    for (const f of Array.from(files)) {
      setUploadState({ name: f.name, pct: 0 });
      try {
        await api.vaultOpenUpload(openPath, f, (pct) => setUploadState({ name: f.name, pct }));
        bumpTimer();
        onNotify('ok', `Salvo no Cofre (Isolado): ${f.name}`);
      } catch (err) {
        handleVaultErr(err);
        break;
      }
    }
    setUploadState(null);
    if (openFileInput.current) openFileInput.current.value = '';
    loadOpen(openPath);
  };

  const handleUploadEnc = async (files: FileList) => {
    for (const f of Array.from(files)) {
      setUploadState({ name: f.name, pct: 0 });
      try {
        await api.vaultEncUpload(f, (pct) => setUploadState({ name: f.name, pct }));
        bumpTimer();
        onNotify('ok', `Criptografado (AES-256): ${f.name}`);
      } catch (err) {
        handleVaultErr(err);
        break;
      }
    }
    setUploadState(null);
    if (encFileInput.current) encFileInput.current.value = '';
    loadEncrypted();
  };

  const handleMkdir = async (e: FormEvent) => {
    e.preventDefault();
    if (!mkdirName.trim()) return;
    try {
      await api.vaultOpenMkdir(openPath, mkdirName.trim());
      setMkdirName('');
      setMkdirOpen(false);
      bumpTimer();
      loadOpen(openPath);
    } catch (err) {
      handleVaultErr(err);
    }
  };

  const handleRenameSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!renameTarget || !renameVal.trim()) return;
    try {
      if (renameTarget.mode === 'open') {
        const parent = renameTarget.id.includes('/')
          ? renameTarget.id.slice(0, renameTarget.id.lastIndexOf('/'))
          : '';
        const dst = parent ? `${parent}/${renameVal.trim()}` : renameVal.trim();
        await api.vaultOpenMove(renameTarget.id, dst);
        loadOpen(openPath);
      } else {
        await api.vaultEncRename(renameTarget.id, renameVal.trim());
        loadEncrypted();
      }
      setRenameTarget(null);
      bumpTimer();
      onNotify('ok', 'Renomeado com sucesso.');
    } catch (err) {
      handleVaultErr(err);
    }
  };

  const openTransferModal = async (
    direction: 'to_encrypted' | 'to_open',
    id: string,
    name: string
  ) => {
    setTransferDeleteOrig(true);
    setTransferDestDir(openPath || '');
    setTransferTarget({ direction, id, name });
    if (direction === 'to_open') {
      try {
        const dirs = await api.vaultOpenDirs();
        setOpenDirs(dirs);
      } catch {
        setOpenDirs(['']);
      }
    }
  };

  const handleConfirmTransfer = async (e: FormEvent) => {
    e.preventDefault();
    if (!transferTarget) return;
    setTransferBusy(true);
    try {
      if (transferTarget.direction === 'to_encrypted') {
        await api.vaultEncryptFromOpen(transferTarget.id, transferDeleteOrig);
        onNotify(
          'ok',
          transferDeleteOrig
            ? `Movido para AES-256: ${transferTarget.name}`
            : `Copiado para AES-256: ${transferTarget.name}`
        );
      } else {
        await api.vaultDecryptToOpen(
          transferTarget.id,
          transferDeleteOrig,
          transferDestDir
        );
        onNotify(
          'ok',
          transferDeleteOrig
            ? `Movido para Espaço Isolado: ${transferTarget.name}`
            : `Copiado para Espaço Isolado: ${transferTarget.name}`
        );
      }
      setTransferTarget(null);
      bumpTimer();
      loadOpen(openPath);
      loadEncrypted();
    } catch (err) {
      handleVaultErr(err);
    } finally {
      setTransferBusy(false);
    }
  };

  useEffect(() => {
    if (!exportTarget) {
      setExportSuggestions([]);
      return;
    }
    const t = setTimeout(() => {
      api
        .suggestDirs(exportDest, 10)
        .then(setExportSuggestions)
        .catch(() => setExportSuggestions([]));
    }, 200);
    return () => clearTimeout(t);
  }, [exportTarget, exportDest]);

  const openExportModal = async (
    srcMode: VaultMode,
    id: string,
    name: string,
    isDir: boolean
  ) => {
    setExportDeleteVault(false);
    setExportDest('~/Downloads');
    setExportTarget({ mode: srcMode, id, name, is_dir: isDir });
    try {
      const bms = await api.getBookmarks();
      setExportBookmarks(bms);
      if (bms.length > 0) {
        const dl = bms.find((b) => b.label === 'Downloads') || bms[0];
        setExportDest(dl.path);
      }
    } catch {
      setExportBookmarks([]);
    }
  };

  const handleConfirmExport = async (e: FormEvent) => {
    e.preventDefault();
    if (!exportTarget || !exportDest.trim()) return;
    setExportBusy(true);
    try {
      const res = await api.vaultExportToServer({
        source_mode: exportTarget.mode,
        source_id: exportTarget.id,
        dest_dir: exportDest.trim(),
        delete_vault_item: exportDeleteVault,
      });
      onNotify(
        'ok',
        exportDeleteVault
          ? `Movido para ${res.path}`
          : `Copiado para ${res.path}`
      );
      const destUsed = exportDest.trim();
      setExportTarget(null);
      bumpTimer();
      loadOpen(openPath);
      loadEncrypted();
      if (onOpenFolder && !exportDeleteVault) {
        // mantém no cofre; usuário pode abrir a aba Arquivos se quiser
        void destUsed;
      }
    } catch (err) {
      handleVaultErr(err);
    } finally {
      setExportBusy(false);
    }
  };

  const loadImportDir = useCallback(
    async (targetPath?: string) => {
      setImportLoading(true);
      try {
        const res = await api.listFiles(targetPath, false);
        setImportPath(res.path);
        setImportParent(res.parent);
        setImportEntries(res.entries);
      } catch (err) {
        handleVaultErr(err);
      } finally {
        setImportLoading(false);
      }
    },
    [handleVaultErr]
  );

  const openImportModal = async (targetMode: VaultMode) => {
    setImportModalMode(targetMode);
    setImportDeleteOrig(true);
    try {
      const bms = await api.getBookmarks();
      setImportBookmarks(bms);
      const dl = bms.find((b) => b.label === 'Downloads') || bms[0];
      await loadImportDir(dl?.path);
    } catch {
      setImportBookmarks([]);
      await loadImportDir(undefined);
    }
  };

  const handleImportEntry = async (entry: FileEntry) => {
    if (!importModalMode) return;
    setImportBusyPath(entry.path);
    try {
      await api.vaultImportFromServer({
        source_path: entry.path,
        target_mode: importModalMode,
        dest_rel_dir: importModalMode === 'open' ? openPath : '',
        delete_original: importDeleteOrig,
      });
      onNotify(
        'ok',
        importDeleteOrig
          ? `Movido para o Cofre: ${entry.name}`
          : `Copiado para o Cofre: ${entry.name}`
      );
      bumpTimer();
      await Promise.all([loadImportDir(importPath), loadOpen(openPath), loadEncrypted()]);
    } catch (err) {
      handleVaultErr(err);
    } finally {
      setImportBusyPath(null);
    }
  };

  const handleExtractOpen = async (e: FormEvent) => {
    e.preventDefault();
    if (!extractTarget) return;
    setExtracting(true);
    try {
      const res = await api.vaultOpenExtractArchive(
        extractTarget.path,
        extractMode,
        extractPass.trim() || undefined
      );
      onNotify(
        'ok',
        `Extraído (${res.extracted_files} arq.${res.skipped > 0 ? `, ${res.skipped} ignorados` : ''}) em ${res.destination}`
      );
      setExtractTarget(null);
      setExtractPass('');
      bumpTimer();
      loadOpen(openPath);
    } catch (err) {
      handleVaultErr(err);
    } finally {
      setExtracting(false);
    }
  };

  const handleSaveEdit = async () => {
    if (!editing) return;
    setSavingEdit(true);
    try {
      if (editing.mode === 'open') {
        await api.vaultOpenSaveContent(editing.id, editing.content);
        loadOpen(openPath);
      } else {
        await api.vaultEncSaveContent(editing.id, editing.content);
        loadEncrypted();
      }
      setEditing(null);
      bumpTimer();
      onNotify('ok', 'Arquivo salvo.');
    } catch (err) {
      handleVaultErr(err);
    } finally {
      setSavingEdit(false);
    }
  };

  const handleChangeVaultPw = async (e: FormEvent) => {
    e.preventDefault();
    if (newVaultPw.length < 4 || newVaultPw !== newVaultPw2) {
      onNotify('err', 'Verifique a nova senha (mín. 4 caracteres e confirmação igual).');
      return;
    }
    try {
      const st = await api.vaultChangePassword(curVaultPw, newVaultPw);
      setStatus(st);
      setRemainingSec(st.expires_in_seconds);
      setCurVaultPw('');
      setNewVaultPw('');
      setNewVaultPw2('');
      setChangePwOpen(false);
      onNotify('ok', 'Senha do Cofre alterada e arquivos AES-256 re-criptografados!');
    } catch (err) {
      handleVaultErr(err);
    }
  };

  useEffect(() => {
    if (!status?.unlocked || !initialTarget || initialTarget.ts === lastTargetTsRef.current) return;
    lastTargetTsRef.current = initialTarget.ts;
    setMode(initialTarget.mode);
    onTargetConsumed?.();
    if (initialTarget.mode === 'open') {
      if (initialTarget.highlight) {
        setSearch('');
        setTypeFilter('all');
        setHighlightName(initialTarget.highlight);
      }
      loadOpen(initialTarget.path || '');
      if (initialTarget.highlight) {
        const timer = setTimeout(() => setHighlightName(null), 5000);
        return () => clearTimeout(timer);
      }
    }
  }, [status?.unlocked, initialTarget, loadOpen, onTargetConsumed]);

  useEffect(() => {
    if (!highlightName || mode !== 'open') return;
    const t = setTimeout(() => {
      const nodes = document.querySelectorAll<HTMLElement>('[data-vault-entry-name]');
      for (const el of nodes) {
        if (el.getAttribute('data-vault-entry-name') === highlightName) {
          el.scrollIntoView({ behavior: 'smooth', block: 'center' });
          break;
        }
      }
    }, 150);
    return () => clearTimeout(t);
  }, [highlightName, mode, openEntries, viewMode]);

  const filteredOpenEntries = useMemo(() => {
    const q = search.trim().toLowerCase();
    const list = openEntries.filter((e) => {
      if (q && !e.name.toLowerCase().includes(q)) return false;
      if (typeFilter === 'dirs') return e.is_dir;
      if (typeFilter === 'video') return !e.is_dir && e.is_video;
      if (typeFilter === 'image') return !e.is_dir && e.is_image;
      if (typeFilter === 'audio') return !e.is_dir && e.is_audio;
      if (typeFilter === 'archive') return !e.is_dir && Boolean(e.is_archive);
      if (typeFilter === 'other') {
        return !e.is_dir && !e.is_video && !e.is_image && !e.is_audio && !e.is_archive;
      }
      return true;
    });
    const mult = sortDir === 'asc' ? 1 : -1;
    const cmpName = (a: FileEntry, b: FileEntry) =>
      a.name.localeCompare(b.name, 'pt-BR', { numeric: true, sensitivity: 'base' });
    const extOf = (name: string) => {
      const i = name.lastIndexOf('.');
      return i > 0 ? name.slice(i + 1).toLowerCase() : '';
    };
    return [...list].sort((a, b) => {
      if (a.is_dir !== b.is_dir) return a.is_dir ? -1 : 1;
      let diff = 0;
      if (sortBy === 'modified') diff = (a.modified || 0) - (b.modified || 0);
      else if (sortBy === 'size') diff = (a.size || 0) - (b.size || 0);
      else if (sortBy === 'duration') diff = (a.duration || 0) - (b.duration || 0);
      else if (sortBy === 'type') diff = extOf(a.name).localeCompare(extOf(b.name), 'pt-BR');
      else diff = cmpName(a, b);
      return diff !== 0 ? diff * mult : cmpName(a, b);
    });
  }, [openEntries, search, typeFilter, sortBy, sortDir]);

  const filteredEncEntries = useMemo(() => {
    const q = search.trim().toLowerCase();
    const list = encEntries.filter((e) => {
      if (q && !e.name.toLowerCase().includes(q)) return false;
      if (typeFilter === 'dirs') return false;
      if (typeFilter === 'video') return e.is_video;
      if (typeFilter === 'image') return e.is_image;
      if (typeFilter === 'audio') return e.is_audio;
      if (typeFilter === 'archive') return /\.(zip|rar|7z|tar|gz|bz2|xz)$/i.test(e.name);
      if (typeFilter === 'other') {
        return !e.is_video && !e.is_image && !e.is_audio && !/\.(zip|rar|7z|tar|gz|bz2|xz)$/i.test(e.name);
      }
      return true;
    });
    const mult = sortDir === 'asc' ? 1 : -1;
    const cmpName = (a: VaultEncryptedEntry, b: VaultEncryptedEntry) =>
      a.name.localeCompare(b.name, 'pt-BR', { numeric: true, sensitivity: 'base' });
    const extOf = (name: string) => {
      const i = name.lastIndexOf('.');
      return i > 0 ? name.slice(i + 1).toLowerCase() : '';
    };
    return [...list].sort((a, b) => {
      let diff = 0;
      if (sortBy === 'modified') diff = (a.modified || 0) - (b.modified || 0);
      else if (sortBy === 'size') diff = (a.size || 0) - (b.size || 0);
      else if (sortBy === 'type') diff = extOf(a.name).localeCompare(extOf(b.name), 'pt-BR');
      else diff = cmpName(a, b);
      return diff !== 0 ? diff * mult : cmpName(a, b);
    });
  }, [encEntries, search, typeFilter, sortBy, sortDir]);

  const mediaItems: LightboxItem[] = useMemo(() => {
    if (mode === 'open') {
      return filteredOpenEntries
        .filter((e) => !e.is_dir && (e.is_image || e.is_video || e.is_audio))
        .map((e) => ({
          key: `open:${e.path}`,
          name: e.name,
          size: e.size,
          duration: e.duration,
          is_image: e.is_image,
          is_video: e.is_video,
          is_audio: e.is_audio,
          inlineUrl: api.vaultOpenDownloadUrl(e.path, true),
          downloadUrl: api.vaultOpenDownloadUrl(e.path, false),
        }));
    }
    return filteredEncEntries
      .filter((e) => e.is_image || e.is_video || e.is_audio)
      .map((e) => ({
        key: `enc:${e.id}`,
        name: e.name,
        size: e.size,
        is_image: e.is_image,
        is_video: e.is_video,
        is_audio: e.is_audio,
        inlineUrl: api.vaultEncFileUrl(e.id, true),
        downloadUrl: api.vaultEncFileUrl(e.id, false),
      }));
  }, [mode, filteredOpenEntries, filteredEncEntries]);

  const vaultAudioQueue: AudioQueueItem[] = useMemo(() => {
    if (mode === 'open') {
      return filteredOpenEntries
        .filter((e) => !e.is_dir && e.is_audio)
        .map((e) => ({
          key: `open:${e.path}`,
          title: e.name,
          subtitle: `${formatBytes(e.size)} · Cofre`,
          src: api.vaultOpenDownloadUrl(e.path, true),
          downloadUrl: api.vaultOpenDownloadUrl(e.path, false),
          coverUrl: api.vaultOpenAudioCoverUrl(e.path),
          metaUrl: api.vaultOpenAudioMetaUrl(e.path),
        }));
    }
    return filteredEncEntries
      .filter((e) => e.is_audio)
      .map((e) => ({
        key: `enc:${e.id}`,
        title: e.name,
        subtitle: `${formatBytes(e.size)} · Cofre AES`,
        src: api.vaultEncFileUrl(e.id, true),
        downloadUrl: api.vaultEncFileUrl(e.id, false),
        coverUrl: null,
        metaUrl: null,
      }));
  }, [mode, filteredOpenEntries, filteredEncEntries]);

  const activeIdx = activeMediaKey
    ? mediaItems.findIndex((i) => i.key === activeMediaKey)
    : -1;
  const activeMedia = activeIdx >= 0 ? mediaItems[activeIdx] : null;

  useEffect(() => {
    setVideoError(false);
    setVideoSubs([]);
    setImgLoaded(false);
    setImgZoom(false);
  }, [activeMediaKey]);

  useEffect(() => {
    if (mode !== 'open' || !activeMedia || !activeMedia.is_video || !activeMedia.key.startsWith('open:')) {
      return;
    }
    let alive = true;
    const relPath = activeMedia.key.slice(5);
    api
      .listVaultOpenSubtitles(relPath)
      .then((tracks) => {
        if (alive) setVideoSubs(tracks);
      })
      .catch(() => {
        if (alive) setVideoSubs([]);
      });
    return () => {
      alive = false;
    };
  }, [mode, activeMedia]);

  const goPrev = useCallback(() => {
    if (mediaItems.length < 2 || activeIdx < 0) return;
    setActiveMediaKey(mediaItems[(activeIdx - 1 + mediaItems.length) % mediaItems.length].key);
  }, [mediaItems, activeIdx]);

  const goNext = useCallback(() => {
    if (mediaItems.length < 2 || activeIdx < 0) return;
    setActiveMediaKey(mediaItems[(activeIdx + 1) % mediaItems.length].key);
  }, [mediaItems, activeIdx]);

  useEffect(() => {
    if (!activeMedia) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (document.fullscreenElement) {
          return;
        }
        if (imgZoom) {
          setImgZoom(false);
          return;
        }
        setActiveMediaKey(null);
      } else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
        const tgt = e.target as HTMLElement | null;
        if (
          tgt &&
          (tgt.tagName === 'INPUT' ||
            tgt.tagName === 'TEXTAREA' ||
            tgt.tagName === 'SELECT' ||
            tgt.getAttribute('role') === 'slider')
        ) {
          return;
        }
        if ((activeMedia.is_video || activeMedia.is_audio) && !e.shiftKey) return;
        e.preventDefault();
        if (e.key === 'ArrowLeft') goPrev();
        else goNext();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [activeMedia, goPrev, goNext, imgZoom]);

  useEffect(() => {
    if (!activeMedia || mediaItems.length < 2 || activeIdx < 0) return;
    for (const off of [-1, 1]) {
      const it = mediaItems[(activeIdx + off + mediaItems.length) % mediaItems.length];
      if (it && it.is_image && it.key !== activeMedia.key) {
        const img = new Image();
        img.src = it.inlineUrl;
      }
    }
  }, [activeMedia, mediaItems, activeIdx]);

  const onTouchStart = (e: TouchEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement | null)?.closest('[data-deck-player]')) {
      touchStartX.current = null;
      return;
    }
    touchStartX.current = e.touches[0]?.clientX ?? null;
  };
  const onTouchEnd = (e: TouchEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement | null)?.closest('[data-deck-player]')) {
      touchStartX.current = null;
      return;
    }
    if (touchStartX.current === null || mediaItems.length < 2) return;
    const delta = (e.changedTouches[0]?.clientX ?? touchStartX.current) - touchStartX.current;
    touchStartX.current = null;
    if (Math.abs(delta) >= 50) {
      if (delta > 0) goPrev();
      else goNext();
    }
  };

  const fmtCountdown = (sec: number) => {
    const m = Math.floor(sec / 60);
    const s = sec % 60;
    return `${m}m ${String(s).padStart(2, '0')}s`;
  };

  if (!status) {
    return (
      <div className="glass-card p-10 text-center text-sm text-zinc-400">
        Verificando Cofre...
      </div>
    );
  }

  // Tela de Setup / Desbloqueio
  if (!status.configured || !status.unlocked) {
    return (
      <div className="flex items-center justify-center py-8">
        <div className="relative w-full max-w-md glass-card p-7 sm:p-8">
          <div className="pointer-events-none absolute -top-16 -right-12 h-44 w-44 rounded-full bg-amber-500/12 blur-3xl" />
          <div className="relative flex flex-col items-center text-center">
            <div className="flex h-16 w-16 items-center justify-center rounded-2xl bg-amber-500/15 border border-amber-500/30">
              {status.configured ? (
                <Lock className="h-8 w-8 text-amber-300" />
              ) : (
                <Shield className="h-8 w-8 text-emerald-300" />
              )}
            </div>
            <h2 className="mt-4 text-xl font-semibold text-zinc-100">
              {status.configured ? 'Cofre Seguro Trancado' : 'Configurar Cofre Seguro'}
            </h2>
            <p className="mt-1.5 text-xs text-zinc-400 leading-relaxed">
              {status.configured
                ? 'Digite a senha exclusiva do Cofre para acessar o Espaço Isolado e os arquivos criptografados com AES-256-GCM.'
                : 'Crie uma senha exclusiva (separada do login). Ela protege a pasta isolada e deriva a chave AES-256-GCM mantida apenas em RAM.'}
            </p>
          </div>

          <form
            onSubmit={status.configured ? handleUnlock : handleSetup}
            className="mt-6 space-y-4"
          >
            <div>
              <label className="mb-1.5 block text-xs text-zinc-400">
                Senha do Cofre
              </label>
              <input
                type="password"
                autoFocus
                className="input-dark"
                placeholder="••••••••"
                value={pw}
                onChange={(e) => setPw(e.target.value)}
              />
              {!status.configured && pw.length > 0 && (
                <div className="mt-1.5 flex items-center gap-2">
                  <div className="flex flex-1 gap-1">
                    {[1, 2, 3].map((lvl) => {
                      const st = pw.length < 6 ? 1 : pw.length < 10 ? 2 : 3;
                      return (
                        <span
                          key={lvl}
                          className={`h-1 flex-1 rounded-full ${
                            st >= lvl
                              ? st === 1
                                ? 'bg-red-400'
                                : st === 2
                                ? 'bg-amber-400'
                                : 'bg-emerald-400'
                              : 'bg-white/[0.08]'
                          }`}
                        />
                      );
                    })}
                  </div>
                  <span className="text-[10px] font-mono text-zinc-400">
                    {pw.length < 6 ? 'Fraca (use 10+ p/ máx. segurança)' : pw.length < 10 ? 'Média' : 'Forte'}
                  </span>
                </div>
              )}
            </div>

            {!status.configured && (
              <>
                <div>
                  <label className="mb-1.5 block text-xs text-zinc-400">
                    Confirmar senha
                  </label>
                  <input
                    type="password"
                    className="input-dark"
                    placeholder="••••••••"
                    value={pwConfirm}
                    onChange={(e) => setPwConfirm(e.target.value)}
                  />
                </div>
                <div>
                  <label className="mb-1.5 block text-xs text-zinc-400">
                    Auto-trava por inatividade
                  </label>
                  <select
                    className="input-dark"
                    value={autoLockMin}
                    onChange={(e) => setAutoLockMin(Number(e.target.value))}
                  >
                    <option value={1}>1 minuto</option>
                    <option value={5}>5 minutos</option>
                    <option value={10}>10 minutos</option>
                    <option value={30}>30 minutos</option>
                    <option value={60}>1 hora</option>
                  </select>
                </div>
              </>
            )}

            {gateError && (
              <div className="rounded-xl bg-red-500/10 border border-red-500/25 px-3.5 py-2 text-xs text-red-300">
                {gateError}
              </div>
            )}

            <button
              type="submit"
              disabled={gateBusy || !pw}
              className="btn-primary w-full py-2.5 text-sm font-semibold"
            >
              <Unlock className="h-4 w-4" />
              {gateBusy
                ? 'Processando...'
                : status.configured
                ? 'Destrancar Cofre'
                : 'Criar e Destrancar Cofre'}
            </button>
          </form>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {/* Header do Cofre destrancado */}
      <div className="glass-card p-4 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-emerald-500/15 border border-emerald-500/30">
            <ShieldCheck className="h-5 w-5 text-emerald-300" />
          </div>
          <div>
            <h2 className="text-sm font-semibold text-zinc-100">Cofre Destrancado</h2>
            <p className="flex items-center gap-1.5 text-[11px] text-zinc-400 font-mono">
              <Clock className="h-3 w-3 text-amber-400" />
              Auto-trava em {fmtCountdown(remainingSec)}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <select
            className="input-dark py-1.5 px-2.5 text-xs w-auto"
            value={status.auto_lock_minutes}
            onChange={async (e) => {
              const m = Number(e.target.value);
              try {
                const st = await api.vaultUpdateSettings(m);
                lockDeadlineRef.current = Date.now() + Math.max(0, st.expires_in_seconds) * 1000;
                setStatus(st);
                setRemainingSec(st.expires_in_seconds);
                onNotify('ok', `Auto-trava ajustada para ${m} min.`);
              } catch (err) {
                handleVaultErr(err);
              }
            }}
          >
            <option value={1}>Travar: 1 min</option>
            <option value={5}>Travar: 5 min</option>
            <option value={10}>Travar: 10 min</option>
            <option value={30}>Travar: 30 min</option>
            <option value={60}>Travar: 1h</option>
          </select>

          <button
            type="button"
            onClick={() => setStorageOpen(true)}
            className="btn-secondary py-1.5 px-3 text-xs"
            title="Uso de espaço (incluindo Cofre) e verificação de arquivos duplicados"
          >
            <HardDrive className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">Espaço & Duplicados</span>
          </button>

          <button
            type="button"
            onClick={() => setTrashOpen(true)}
            className={`btn-secondary py-1.5 px-2.5 text-xs ${
              trashCount > 0 ? 'border-amber-500/35 text-amber-200' : ''
            }`}
            title={`Lixeira do Cofre (${trashCount} item(ns) · retenção ${trashDays}d)`}
          >
            <Trash2 className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">Lixeira</span>
            {trashCount > 0 && (
              <span className="rounded-full bg-amber-500/25 px-1.5 py-0.5 font-mono text-[10px] leading-none text-amber-200">
                {trashCount}
              </span>
            )}
          </button>

          {dupBgScan && dupBgScan.status === 'running' && (
            <button
              type="button"
              onClick={() => setStorageOpen(true)}
              className="btn-secondary py-1.5 px-2.5 text-xs border-violet-500/45 bg-violet-500/15 text-violet-200"
              title="Varredura visual do Cofre em andamento"
            >
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
              <span className="font-mono text-[11px]">Visual {dupBgScan.percent}%</span>
            </button>
          )}

          {moveJobsData &&
            (moveJobsData.active_count > 0 ||
              moveJobsData.pending_conflicts_count > 0 ||
              moveJobsData.jobs.length > 0) && (
              <button
                type="button"
                onClick={() => {
                  loadVaultMoveJobs();
                  setMoveJobsOpen(true);
                }}
                className={`btn-secondary py-1.5 px-2.5 text-xs ${
                  moveJobsData.active_count > 0
                    ? 'border-sky-500/45 bg-sky-500/15 text-sky-200'
                    : moveJobsData.pending_conflicts_count > 0
                    ? 'border-amber-500/45 bg-amber-500/15 text-amber-200'
                    : ''
                }`}
                title="Movimentações em segundo plano e conflitos dentro do Cofre"
              >
                {moveJobsData.active_count > 0 ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : moveJobsData.pending_conflicts_count > 0 ? (
                  <AlertTriangle className="h-3.5 w-3.5" />
                ) : (
                  <FolderInput className="h-3.5 w-3.5" />
                )}
                <span className="font-mono text-[11px]">
                  {moveJobsData.active_count > 0
                    ? `${moveJobsData.jobs[0]?.processed ?? 0}/${moveJobsData.jobs[0]?.total ?? 0}`
                    : moveJobsData.pending_conflicts_count > 0
                    ? `${moveJobsData.pending_conflicts_count} conflito(s)`
                    : 'Movimentos'}
                </span>
              </button>
            )}

          <button
            type="button"
            onClick={() => setChangePwOpen(true)}
            className="btn-secondary py-1.5 px-3 text-xs"
          >
            <KeyRound className="h-3.5 w-3.5" />
            Alterar senha
          </button>

          <button
            type="button"
            onClick={handleLock}
            className="btn-danger py-1.5 px-3 text-xs"
          >
            <Lock className="h-3.5 w-3.5" />
            Trancar Cofre
          </button>
        </div>
      </div>

      {/* Seletor de Modo (Opção A vs Opção B) */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <button
          type="button"
          onClick={() => setMode('open')}
          className={`rounded-2xl border p-4 text-left transition ${
            mode === 'open'
              ? 'bg-emerald-500/12 border-emerald-500/35'
              : 'glass-card hover:border-white/[0.15]'
          }`}
        >
          <div className="flex items-center justify-between">
            <span className="text-sm font-semibold text-zinc-100">
              Espaço Isolado (Opção A)
            </span>
            <span className="rounded-md bg-white/[0.06] px-2 py-0.5 text-[10px] font-mono text-zinc-300">
              {openEntries.length} itens
            </span>
          </div>
          <p className="mt-1 text-[11px] text-zinc-400">
            Invisível no explorador normal. Streaming instantâneo ideal para vídeos grandes.
          </p>
        </button>

        <button
          type="button"
          onClick={() => setMode('encrypted')}
          className={`rounded-2xl border p-4 text-left transition ${
            mode === 'encrypted'
              ? 'bg-amber-500/12 border-amber-500/35'
              : 'glass-card hover:border-white/[0.15]'
          }`}
        >
          <div className="flex items-center justify-between">
            <span className="flex items-center gap-1.5 text-sm font-semibold text-zinc-100">
              <ShieldCheck className="h-4 w-4 text-amber-300" />
              Criptografado AES-256 (Opção B)
            </span>
            <span className="rounded-md bg-amber-500/15 px-2 py-0.5 text-[10px] font-mono text-amber-200">
              {encEntries.length} itens
            </span>
          </div>
          <p className="mt-1 text-[11px] text-zinc-400">
            Cifrado em disco (nome + conteúdo em blocos 256 KB). Ilegível por SSH/FTP sem a senha.
          </p>
        </button>
      </div>

      {uploadState && (
        <div className="rounded-xl bg-emerald-500/10 border border-emerald-500/25 p-3">
          <div className="flex items-center justify-between text-xs text-emerald-200 mb-1.5">
            <span className="truncate font-medium">
              {mode === 'encrypted' ? 'Criptografando' : 'Enviando'} {uploadState.name}...
            </span>
            <span className="font-mono ml-2">{uploadState.pct}%</span>
          </div>
          <div className="h-1.5 w-full overflow-hidden rounded-full bg-white/[0.08]">
            <div
              className="h-full rounded-full bg-emerald-400 transition-all"
              style={{ width: `${uploadState.pct}%` }}
            />
          </div>
        </div>
      )}

      {/* Modo A: Espaço Isolado */}
      {mode === 'open' && (
        <div className="glass-card overflow-hidden">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/[0.07] p-3.5">
            <div className="flex items-center gap-2 min-w-0">
              <button
                type="button"
                disabled={openParent === null}
                onClick={() => openParent !== null && loadOpen(openParent)}
                className="btn-secondary py-1.5 px-2 text-xs"
              >
                <ArrowUp className="h-3.5 w-3.5" />
              </button>
              <span className="truncate font-mono text-xs text-zinc-300">
                cofre://isolado/{openPath}
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <div className="flex rounded-xl border border-white/[0.08] bg-white/[0.04] p-0.5">
                <button
                  type="button"
                  onClick={() => toggleViewMode('list')}
                  className={`rounded-lg p-1.5 transition ${
                    viewMode === 'list' ? 'bg-emerald-500/20 text-emerald-300' : 'text-zinc-400 hover:text-zinc-100'
                  }`}
                  title="Visualização em lista"
                >
                  <List className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => toggleViewMode('grid')}
                  className={`rounded-lg p-1.5 transition ${
                    viewMode === 'grid' ? 'bg-emerald-500/20 text-emerald-300' : 'text-zinc-400 hover:text-zinc-100'
                  }`}
                  title="Visualização em grade (galeria)"
                >
                  <LayoutGrid className="h-3.5 w-3.5" />
                </button>
              </div>
              <button
                type="button"
                onClick={() => {
                  setSelectMode((v) => {
                    if (v) setSelectedKeys(new Set());
                    return !v;
                  });
                }}
                className={`btn-secondary py-1.5 px-2.5 text-xs ${
                  selectMode ? 'border-emerald-500/45 bg-emerald-500/15 text-emerald-300' : ''
                }`}
              >
                <CheckSquare className="h-3.5 w-3.5" />
                <span className="hidden sm:inline">Selecionar</span>
              </button>
              <button
                type="button"
                onClick={() => setMkdirOpen(true)}
                className="btn-secondary py-1.5 px-3 text-xs"
              >
                <FolderPlus className="h-3.5 w-3.5" />
                Pasta
              </button>
              {canFiles && (
                <button
                  type="button"
                  onClick={() => openImportModal('open')}
                  className="btn-secondary py-1.5 px-3 text-xs"
                  title="Importar arquivo ou pasta do servidor"
                >
                  <FolderInput className="h-3.5 w-3.5" />
                  Do Servidor
                </button>
              )}
              <input
                ref={openFileInput}
                type="file"
                multiple
                className="hidden"
                onChange={(e) => e.target.files && handleUploadOpen(e.target.files)}
              />
              <button
                type="button"
                onClick={() => openFileInput.current?.click()}
                className="btn-primary py-1.5 px-3 text-xs"
              >
                <Upload className="h-3.5 w-3.5" />
                Upload
              </button>
            </div>
          </div>

          {/* Live Vault Upscaler Banner (somente quando Cofre está destrancado) */}
          {(() => {
            const activeJobs = (upscaleStatus?.jobs || []).filter(
              (j) => j.status === 'running' || j.status === 'queued'
            );
            if (activeJobs.length === 0) return null;
            const main = activeJobs.find((j) => j.status === 'running') || activeJobs[0];
            return (
              <div className="border-b border-violet-500/25 bg-violet-500/[0.08] px-4 py-2.5 space-y-1.5">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <div className="flex items-center gap-2 min-w-0">
                    <Wand2 className="h-3.5 w-3.5 text-violet-300 shrink-0" />
                    <span className="truncate font-medium text-zinc-100">
                      {upscaleStatus?.thermal_paused && !main.assigned_worker_name
                        ? 'Pausado (bateria aquecida)'
                        : main.status === 'running'
                        ? `Upscaling: ${main.source_name}`
                        : main.waiting_worker
                        ? `Aguardando Worker PC: ${main.source_name}`
                        : `Na fila: ${main.source_name}`}
                    </span>
                    <span className="rounded bg-violet-500/20 px-1.5 py-0.5 font-mono text-[10px] text-violet-200 shrink-0">
                      {main.src_res} → {main.dst_res}
                    </span>
                    {main.assigned_worker_name && (
                      <span className="rounded border border-sky-500/35 bg-sky-500/15 px-1.5 py-0.5 text-[10px] font-medium text-sky-200 shrink-0">
                        PC: {main.assigned_worker_name}
                      </span>
                    )}
                  </div>
                  <div className="flex items-center gap-2 font-mono text-[11px] text-zinc-300">
                    {main.status === 'running' && (
                      <>
                        <span>{main.progress_pct.toFixed(1)}%</span>
                        {main.eta_seconds !== null && main.eta_seconds > 0 && (
                          <span className="text-violet-200">ETA {formatUpscaleEta(main.eta_seconds)}</span>
                        )}
                      </>
                    )}
                    <button
                      type="button"
                      onClick={async () => {
                        try {
                          await api.cancelUpscaleJob(main.id);
                          refreshVaultUpscaler();
                        } catch (err) {
                          handleVaultErr(err);
                        }
                      }}
                      className="text-red-300 hover:underline font-sans"
                    >
                      Cancelar
                    </button>
                  </div>
                </div>
                <div className="h-1.5 w-full overflow-hidden rounded-full bg-white/[0.08]">
                  <div
                    className={`h-full rounded-full transition-all duration-500 ${
                      upscaleStatus?.thermal_paused ? 'bg-amber-400' : 'bg-violet-400'
                    }`}
                    style={{ width: `${Math.max(main.status === 'running' ? 3 : 0, main.progress_pct)}%` }}
                  />
                </div>
              </div>
            );
          })()}

          {/* Live Vault Previews Banner (somente quando Cofre está destrancado) */}
          {(() => {
            const activePv = upscalePreviews.filter(
              (p) => p.status === 'running' || p.status === 'queued'
            );
            const recentPv = upscalePreviews
              .filter((p) => p.status === 'done' || p.status === 'error')
              .slice(0, 3);
            if (activePv.length === 0 && recentPv.length === 0) return null;
            const mainPv = activePv.find((p) => p.status === 'running') || activePv[0] || null;
            const queuedPvCount = activePv.filter((p) => p.status === 'queued').length;
            return (
              <div className="border-b border-sky-500/25 bg-sky-500/[0.06] px-4 py-2.5 space-y-2">
                {mainPv && (
                  <div className="space-y-1.5">
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                      <div className="flex items-center gap-2 min-w-0">
                        {mainPv.status === 'running' ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin text-violet-300 shrink-0" />
                        ) : (
                          <Eye className="h-3.5 w-3.5 text-sky-300 shrink-0" />
                        )}
                        <span className="truncate font-medium text-zinc-100">
                          {mainPv.status === 'running'
                            ? `Prévia: ${mainPv.source_name || 'vídeo'}`
                            : mainPv.waiting_worker
                            ? `Prévia aguardando Worker PC: ${mainPv.source_name || 'vídeo'}`
                            : `Prévia na fila: ${mainPv.source_name || 'vídeo'}`}
                        </span>
                        <span className="rounded bg-white/[0.08] px-1.5 py-0.5 font-mono text-[10px] text-zinc-300 shrink-0">
                          {mainPv.dst_res} · {mainPv.profile}
                        </span>
                        {mainPv.assigned_worker_name && (
                          <span className="rounded border border-sky-500/35 bg-sky-500/15 px-1.5 py-0.5 text-[10px] font-medium text-sky-200 shrink-0">
                            PC: {mainPv.assigned_worker_name}
                          </span>
                        )}
                        {queuedPvCount > (mainPv.status === 'queued' ? 1 : 0) && (
                          <span className="text-[11px] text-zinc-400 shrink-0">
                            +{queuedPvCount - (mainPv.status === 'queued' ? 1 : 0)} na fila
                          </span>
                        )}
                      </div>
                      <div className="flex items-center gap-2 font-mono text-[11px] text-zinc-300">
                        {mainPv.status === 'running' && (
                          <>
                            <span>{mainPv.progress_pct.toFixed(0)}%</span>
                            {mainPv.eta_seconds !== null && mainPv.eta_seconds > 0 && (
                              <span className="text-violet-200">
                                ETA {formatUpscaleEta(mainPv.eta_seconds)}
                              </span>
                            )}
                          </>
                        )}
                        {mainPv.vault_rel_path && (
                          <button
                            type="button"
                            onClick={() => openVaultPreviewItem(mainPv)}
                            className="text-sky-200 hover:underline font-sans"
                          >
                            Abrir
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={async () => {
                            try {
                              await api.cancelUpscalePreview(mainPv.preview_id);
                              refreshVaultPreviews();
                            } catch (err) {
                              handleVaultErr(err);
                            }
                          }}
                          className="text-red-300 hover:underline font-sans"
                        >
                          Cancelar
                        </button>
                      </div>
                    </div>
                    {mainPv.status === 'running' && (
                      <div className="h-1 w-full overflow-hidden rounded-full bg-white/[0.08]">
                        <div
                          className="h-full rounded-full bg-violet-400 transition-all duration-500"
                          style={{ width: `${Math.max(3, mainPv.progress_pct)}%` }}
                        />
                      </div>
                    )}
                  </div>
                )}

                {recentPv.length > 0 && (
                  <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                    <span className="text-zinc-400 mr-1">Prévias:</span>
                    {recentPv.map((pv) => (
                      <div
                        key={pv.preview_id}
                        className={`inline-flex items-center gap-1.5 rounded-lg border px-2 py-1 ${
                          pv.status === 'error'
                            ? 'border-red-500/30 bg-red-500/10 text-red-200'
                            : 'border-emerald-500/30 bg-emerald-500/10 text-emerald-200'
                        }`}
                      >
                        <span className="max-w-[160px] truncate">{pv.source_name || 'vídeo'}</span>
                        <span className="font-mono text-[10px] opacity-80">
                          {pv.dst_res} {pv.profile}
                        </span>
                        {pv.vault_rel_path && (
                          <button
                            type="button"
                            onClick={() => openVaultPreviewItem(pv)}
                            className="font-semibold underline hover:opacity-80"
                          >
                            {pv.status === 'error' ? 'Ver erro' : 'Ver prévia'}
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={async () => {
                            try {
                              await api.deleteUpscalePreview(pv.preview_id);
                              refreshVaultPreviews();
                            } catch (err) {
                              handleVaultErr(err);
                            }
                          }}
                          className="opacity-70 hover:opacity-100"
                          title="Dispensar prévia"
                        >
                          <X className="h-3 w-3" />
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            );
          })()}

          {/* Faixa Continuar Assistindo (isolada no Cofre Opção A) */}
          {status?.unlocked && vaultContinueItems.length > 0 && (
            <div className="border-b border-white/[0.06] p-3 sm:p-3.5">
              <ContinueWatchingStrip
                items={vaultContinueItems}
                title="Continuar assistindo (Cofre)"
                isVault
                getThumbUrl={(item) => api.vaultOpenThumbUrl(item.path, 360)}
                onOpen={(item) => {
                  bumpTimer();
                  if (item.parent === openPath) {
                    const found = openEntries.find((x) => x.path === item.path);
                    if (found) {
                      setActiveMediaKey(`open:${found.path}`);
                      return;
                    }
                  }
                  pendingAutoOpenRef.current = item.name;
                  loadOpen(item.parent);
                }}
                onMarkWatched={async (item) => {
                  bumpTimer();
                  setVaultContinueItems((prev) => prev.filter((x) => x.path !== item.path));
                  setOpenEntries((prev) =>
                    prev.map((x) =>
                      x.path === item.path
                        ? { ...x, watched: true, watch_position: 0, watch_percent: 100 }
                        : x
                    )
                  );
                  try {
                    await api.vaultSaveWatchProgress({ path: item.path, watched: true });
                  } catch (err) {
                    handleVaultErr(err);
                  }
                }}
                onRemove={async (item) => {
                  bumpTimer();
                  setVaultContinueItems((prev) => prev.filter((x) => x.path !== item.path));
                  try {
                    await api.vaultDeleteWatchProgress(item.path);
                  } catch (err) {
                    handleVaultErr(err);
                  }
                }}
              />
            </div>
          )}

          {/* Filtro e ordenação (Opção A) */}
          <div className="flex flex-wrap items-center gap-2 border-b border-white/[0.06] px-3.5 py-2.5">
            <div className="relative flex-1 min-w-[150px]">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-zinc-500" />
              <input
                className="input-dark pl-8 py-1.5 text-xs"
                placeholder="Filtrar no Cofre..."
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
            </div>
            <select
              className="input-dark py-1.5 px-2.5 text-xs w-auto"
              value={typeFilter}
              onChange={(e) => setTypeFilter(e.target.value as typeof typeFilter)}
            >
              <option value="all">Todos os tipos</option>
              <option value="dirs">Pastas</option>
              <option value="video">Vídeos</option>
              <option value="image">Imagens</option>
              <option value="audio">Áudios</option>
              <option value="archive">Compactados</option>
              <option value="other">Outros</option>
            </select>
            <div className="inline-flex items-center gap-1">
              <select
                className="input-dark py-1.5 px-2.5 text-xs w-auto"
                value={sortBy}
                onChange={(e) => setSortBy(e.target.value as typeof sortBy)}
              >
                <option value="name">Nome</option>
                <option value="modified">Data</option>
                <option value="size">Tamanho</option>
                <option value="duration">Duração</option>
                <option value="type">Tipo</option>
              </select>
              <button
                type="button"
                onClick={() => setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'))}
                className="btn-secondary py-1.5 px-2 text-xs"
                title={sortDir === 'asc' ? 'Crescente' : 'Decrescente'}
              >
                {sortDir === 'asc' ? <ArrowUp className="h-3.5 w-3.5" /> : <ArrowDown className="h-3.5 w-3.5" />}
              </button>
            </div>
            {(search.trim() !== '' || typeFilter !== 'all') && (
              <button
                type="button"
                onClick={() => {
                  setSearch('');
                  setTypeFilter('all');
                }}
                className="btn-secondary py-1.5 px-2.5 text-[11px] text-amber-200 border-amber-500/30"
              >
                <ArrowUpDown className="h-3 w-3" />
                Limpar ({filteredOpenEntries.length}/{openEntries.length})
              </button>
            )}
          </div>

          {viewMode === 'grid' ? (
            <div className="p-3 sm:p-4">
              {filteredOpenEntries.length === 0 ? (
                <div className="py-12 text-center text-xs text-zinc-500">
                  {openEntries.length === 0
                    ? 'Espaço Isolado vazio. Envie arquivos ou crie pastas acima.'
                    : 'Nenhum item corresponde ao filtro atual.'}
                </div>
              ) : (
                <div className={getGridClasses(gridPrefs)}>
                  {filteredOpenEntries.map((e) => {
                    const thumbKey = `open:${e.path}`;
                    const openItem = async () => {
                      bumpTimer();
                      if (e.is_dir) loadOpen(e.path);
                      else if (e.is_image || e.is_video || e.is_audio) setActiveMediaKey(`open:${e.path}`);
                      else if (e.editable) {
                        try {
                          const res = await api.vaultOpenReadContent(e.path);
                          setEditing({ mode: 'open', id: res.path, name: res.name, content: res.content });
                        } catch (err) {
                          handleVaultErr(err);
                        }
                      } else {
                        window.open(api.vaultOpenDownloadUrl(e.path, false), '_blank');
                      }
                    };
                    const iconEl = e.is_dir ? (
                      <Folder className="h-7 w-7 text-amber-400" />
                    ) : e.is_image ? (
                      <ImageIcon className="h-7 w-7 text-sky-400" />
                    ) : e.is_video ? (
                      <Film className="h-7 w-7 text-emerald-400" />
                    ) : e.is_audio ? (
                      <Music className="h-7 w-7 text-pink-400" />
                    ) : e.is_archive ? (
                      <Archive className="h-7 w-7 text-orange-400" />
                    ) : e.editable ? (
                      <FileCode className="h-7 w-7 text-zinc-300" />
                    ) : (
                      <FileIcon className="h-7 w-7 text-zinc-500" />
                    );
                    const isSel = selectedKeys.has(e.path);
                    const isHl = Boolean(highlightName && e.name === highlightName);
                    return (
                      <div
                        key={e.path}
                        data-vault-entry-name={e.name}
                        className={`cv-card group relative flex flex-col overflow-hidden rounded-xl border transition ${
                          isHl
                            ? 'border-amber-400 bg-amber-500/15 ring-2 ring-amber-400/80 shadow-lg shadow-amber-500/20'
                            : isSel
                            ? 'border-emerald-400/70 bg-emerald-500/12 ring-1 ring-emerald-400/40'
                            : 'border-white/[0.07] bg-white/[0.03] hover:border-emerald-500/35 hover:bg-white/[0.06]'
                        }`}
                      >
                        {selectMode && (
                          <button
                            type="button"
                            onClick={(ev) => {
                              ev.stopPropagation();
                              toggleVaultSelect(e.path);
                            }}
                            className={`absolute top-2 left-2 z-20 flex h-6 w-6 items-center justify-center rounded-md border transition ${
                              isSel
                                ? 'border-emerald-400 bg-emerald-500 text-zinc-950'
                                : 'border-white/40 bg-black/65 text-transparent'
                            }`}
                          >
                            <Check className="h-3.5 w-3.5" />
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => (selectMode ? toggleVaultSelect(e.path) : openItem())}
                          className="media-frame-outline relative aspect-[4/3] w-full overflow-hidden bg-[#0A0C12] flex items-center justify-center"
                        >
                          {!e.is_dir && e.is_video ? (
                            <VideoHoverThumb
                              posterUrl={api.vaultOpenThumbUrl(e.path, 480)}
                              previewUrl={api.vaultOpenVideoPreviewUrl(e.path)}
                              alt={e.name}
                              fallback={iconEl}
                              sizeLabel={formatBytes(e.size)}
                              durationLabel={formatVideoDuration(e.duration)}
                              vrBadge={vrBadgeLabel(detectVrFromTitle(e.name))}
                              watchPercent={e.watch_percent}
                              watched={e.watched}
                            />
                          ) : !e.is_dir && e.is_image && !failedThumbs[thumbKey] ? (
                            <>
                              <img
                                src={api.vaultOpenThumbUrl(e.path, 480)}
                                alt={e.name}
                                loading="lazy"
                                decoding="async"
                                onError={() => setFailedThumbs((p) => ({ ...p, [thumbKey]: true }))}
                                className="h-full w-full object-cover transition duration-300 group-hover:scale-105"
                              />
                              <span className="absolute bottom-1.5 right-1.5 rounded-md bg-black/65 px-1.5 py-0.5 font-mono text-[10px] text-white backdrop-blur-sm">
                                {formatBytes(e.size)}
                              </span>
                            </>
                          ) : (
                            <>
                              {iconEl}
                              {!e.is_dir && (
                                <span className="absolute bottom-1.5 right-1.5 rounded-md bg-black/65 px-1.5 py-0.5 font-mono text-[10px] text-white backdrop-blur-sm">
                                  {formatBytes(e.size)}
                                </span>
                              )}
                            </>
                          )}
                        </button>
                        <div className="flex flex-col">
                          <button
                            type="button"
                            onClick={openItem}
                            className="w-full truncate px-2.5 pt-2 pb-1 text-left text-[11px] font-medium text-zinc-200 group-hover:text-emerald-300"
                            title={e.name}
                          >
                            {e.name}
                          </button>
                          <div className="flex items-center justify-end gap-0.5 border-t border-white/[0.05] px-1.5 py-1">
                            {!e.is_dir && e.is_video && (
                              <button
                                type="button"
                                onClick={(ev) => {
                                  ev.stopPropagation();
                                  handleVaultToggleWatched(e);
                                }}
                                className={`rounded-md p-1 transition ${
                                  e.watched
                                    ? 'text-emerald-400 bg-emerald-500/15 hover:bg-emerald-500/25'
                                    : 'text-zinc-400 hover:bg-emerald-500/15 hover:text-emerald-300'
                                }`}
                                title={e.watched ? 'Desmarcar como visto' : 'Marcar como visto'}
                              >
                                <CheckCircle2 className="h-3.5 w-3.5" />
                              </button>
                            )}
                            {!e.is_dir && (e.is_video || e.is_image || e.is_audio) && (
                              <button
                                type="button"
                                onClick={(ev) => {
                                  ev.stopPropagation();
                                  setMetadataTarget({ path: e.path, name: e.name });
                                }}
                                className="rounded-md p-1 text-sky-300 hover:bg-sky-500/15"
                                title="Ver metadados"
                              >
                                <Info className="h-3.5 w-3.5" />
                              </button>
                            )}
                            {!e.is_dir && (
                              <>
                                {e.is_video && (
                                  <button
                                    type="button"
                                    onClick={(ev) => {
                                      ev.stopPropagation();
                                      setUpscaleTarget(e);
                                    }}
                                    className="rounded-md p-1 text-violet-300 hover:bg-violet-500/15"
                                    title="Upscale HD+ / 4K dentro do Cofre"
                                  >
                                    <Wand2 className="h-3.5 w-3.5" />
                                  </button>
                                )}
                                {e.is_image && (
                                  <button
                                    type="button"
                                    onClick={(ev) => {
                                      ev.stopPropagation();
                                      setImgUpscaleTarget({
                                        path: e.path,
                                        name: e.name,
                                        size: e.size,
                                      });
                                    }}
                                    className="rounded-md p-1 text-sky-300 hover:bg-sky-500/15"
                                    title="Ampliar imagem dentro do Cofre (IA / 2× / 4×)"
                                  >
                                    <Wand2 className="h-3.5 w-3.5" />
                                  </button>
                                )}
                                {e.is_archive && (
                                  <button
                                    type="button"
                                    onClick={(ev) => {
                                      ev.stopPropagation();
                                      setExtractTarget(e);
                                      setExtractMode('subfolder');
                                      setExtractPass('');
                                    }}
                                    className="rounded-md p-1 text-orange-300 hover:bg-orange-500/15"
                                    title="Extrair dentro do Cofre (Opção A)"
                                  >
                                    <Archive className="h-3.5 w-3.5" />
                                  </button>
                                )}
                                <button
                                  type="button"
                                  onClick={(ev) => {
                                    ev.stopPropagation();
                                    openTransferModal('to_encrypted', e.path, e.name);
                                  }}
                                  className="rounded-md p-1 text-amber-300 hover:bg-amber-500/15"
                                  title="Mover ou copiar para AES-256 (Opção B)"
                                >
                                  <ArrowLeftRight className="h-3.5 w-3.5" />
                                </button>
                                <a
                                  href={api.vaultOpenDownloadUrl(e.path, false)}
                                  onClick={(ev) => ev.stopPropagation()}
                                  className="rounded-md p-1 text-zinc-400 hover:bg-white/[0.08] hover:text-zinc-100"
                                  title="Baixar"
                                >
                                  <Download className="h-3.5 w-3.5" />
                                </a>
                              </>
                            )}
                            {e.is_dir && (
                              <>
                                <a
                                  href={api.vaultOpenDownloadArchiveUrl(e.path)}
                                  onClick={(ev) => ev.stopPropagation()}
                                  className="rounded-md p-1 text-zinc-400 hover:bg-white/[0.08] hover:text-zinc-100"
                                  title="Baixar pasta do Cofre (.zip)"
                                >
                                  <Download className="h-3.5 w-3.5" />
                                </a>
                                <button
                                  type="button"
                                  onClick={(ev) => {
                                    ev.stopPropagation();
                                    setCompressTarget({
                                      paths: [e.path],
                                      defaultName: e.name,
                                      destDir: openPath,
                                    });
                                  }}
                                  className="rounded-md p-1 text-orange-300 hover:bg-orange-500/15"
                                  title="Compactar pasta dentro do Cofre"
                                >
                                  <Archive className="h-3.5 w-3.5" />
                                </button>
                              </>
                            )}
                            {canFiles && (
                              <button
                                type="button"
                                onClick={(ev) => {
                                  ev.stopPropagation();
                                  openExportModal('open', e.path, e.name, e.is_dir);
                                }}
                                className="rounded-md p-1 text-sky-300 hover:bg-sky-500/15"
                                title="Retirar para pasta do servidor"
                              >
                                <FolderOutput className="h-3.5 w-3.5" />
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={(ev) => {
                                ev.stopPropagation();
                                setRenameTarget({ mode: 'open', id: e.path, name: e.name });
                                setRenameVal(e.name);
                              }}
                              className="rounded-md p-1 text-zinc-400 hover:bg-white/[0.08] hover:text-zinc-100"
                              title="Renomear"
                            >
                              <Pencil className="h-3.5 w-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={(ev) => {
                                ev.stopPropagation();
                                setConfirmDelete({ kind: 'open_one', entry: e });
                              }}
                              className="rounded-md p-1 text-zinc-400 hover:bg-red-500/15 hover:text-red-300"
                              title="Excluir"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          ) : (
          <div className="divide-y divide-white/[0.05]">
            {filteredOpenEntries.map((e) => (
              <div
                key={e.path}
                data-vault-entry-name={e.name}
                className={`flex items-center justify-between gap-3 px-4 py-2.5 hover:bg-white/[0.03] transition ${
                  highlightName && e.name === highlightName
                    ? 'bg-amber-500/15 ring-1 ring-inset ring-amber-400/60'
                    : ''
                }`}
              >
                <button
                  type="button"
                  onClick={async () => {
                    bumpTimer();
                    if (e.is_dir) loadOpen(e.path);
                    else if (e.is_image || e.is_video || e.is_audio) setActiveMediaKey(`open:${e.path}`);
                    else if (e.editable) {
                      try {
                        const res = await api.vaultOpenReadContent(e.path);
                        setEditing({ mode: 'open', id: res.path, name: res.name, content: res.content });
                      } catch (err) {
                        handleVaultErr(err);
                      }
                    } else {
                      window.open(api.vaultOpenDownloadUrl(e.path, false), '_blank');
                    }
                  }}
                  className="flex items-center gap-2.5 min-w-0 flex-1 text-left group"
                >
                  {!e.is_dir && (e.is_image || e.is_video) && !failedThumbs[`open:${e.path}`] ? (
                    <img
                      src={api.vaultOpenThumbUrl(e.path, 240)}
                      alt=""
                      loading="lazy"
                      decoding="async"
                      onError={() => setFailedThumbs((p) => ({ ...p, [`open:${e.path}`]: true }))}
                      className={`${e.is_video ? 'h-7 w-10' : 'h-7 w-7'} rounded-md object-cover shrink-0 border border-white/[0.08] bg-[#0A0C12]`}
                    />
                  ) : e.is_dir ? (
                    <Folder className="h-5 w-5 text-amber-400 shrink-0" />
                  ) : e.is_image ? (
                    <ImageIcon className="h-5 w-5 text-sky-400 shrink-0" />
                  ) : e.is_video ? (
                    <Film className="h-5 w-5 text-emerald-400 shrink-0" />
                  ) : e.is_audio ? (
                    <Music className="h-5 w-5 text-pink-400 shrink-0" />
                  ) : e.is_archive ? (
                    <Archive className="h-5 w-5 text-orange-400 shrink-0" />
                  ) : e.editable ? (
                    <FileCode className="h-5 w-5 text-zinc-300 shrink-0" />
                  ) : (
                    <FileIcon className="h-5 w-5 text-zinc-500 shrink-0" />
                  )}
                  <span className="truncate text-[13px] text-zinc-200 group-hover:text-emerald-300">
                    {e.name}
                  </span>
                  {!e.is_dir && e.is_video && e.watched && (
                    <span className="shrink-0 inline-flex items-center gap-0.5 rounded-md border border-emerald-500/30 bg-emerald-500/15 px-1.5 py-0.5 text-[9.5px] font-semibold text-emerald-300">
                      <Check className="h-2.5 w-2.5" />
                      Visto
                    </span>
                  )}
                  {!e.is_dir &&
                    e.is_video &&
                    !e.watched &&
                    typeof e.watch_percent === 'number' &&
                    e.watch_percent >= 2 && (
                      <span className="shrink-0 rounded-md border border-amber-500/30 bg-amber-500/15 px-1.5 py-0.5 font-mono text-[9.5px] text-amber-300">
                        {Math.round(e.watch_percent)}%
                      </span>
                    )}
                </button>
                <span className="hidden sm:inline font-mono text-[11px] text-zinc-500 shrink-0">
                  {e.is_dir
                    ? '—'
                    : `${formatBytes(e.size)}${
                        e.is_video && e.duration ? ` · ${formatVideoDuration(e.duration)}` : ''
                      }`}
                </span>
                <div className="flex items-center gap-1 shrink-0">
                  {!e.is_dir && e.is_video && (
                    <button
                      type="button"
                      onClick={() => handleVaultToggleWatched(e)}
                      className={`rounded-lg p-1.5 transition ${
                        e.watched
                          ? 'text-emerald-400 bg-emerald-500/15 hover:bg-emerald-500/25'
                          : 'text-zinc-400 hover:bg-emerald-500/15 hover:text-emerald-300'
                      }`}
                      title={e.watched ? 'Desmarcar como visto' : 'Marcar como visto'}
                    >
                      <CheckCircle2 className="h-3.5 w-3.5" />
                    </button>
                  )}
                  {!e.is_dir && (e.is_video || e.is_image || e.is_audio) && (
                    <button
                      type="button"
                      onClick={() => setMetadataTarget({ path: e.path, name: e.name })}
                      className="rounded-lg p-1.5 text-sky-300 hover:bg-sky-500/15"
                      title="Ver metadados"
                    >
                      <Info className="h-3.5 w-3.5" />
                    </button>
                  )}
                  {!e.is_dir && (
                    <>
                      {e.is_video && (
                        <button
                          type="button"
                          onClick={() => setUpscaleTarget(e)}
                          className="rounded-lg p-1.5 text-violet-300 hover:bg-violet-500/15"
                          title="Upscale HD+ / 4K dentro do Cofre"
                        >
                          <Wand2 className="h-3.5 w-3.5" />
                        </button>
                      )}
                      {e.is_image && (
                        <button
                          type="button"
                          onClick={() =>
                            setImgUpscaleTarget({
                              path: e.path,
                              name: e.name,
                              size: e.size,
                            })
                          }
                          className="rounded-lg p-1.5 text-sky-300 hover:bg-sky-500/15"
                          title="Ampliar imagem dentro do Cofre (IA / 2× / 4×)"
                        >
                          <Wand2 className="h-3.5 w-3.5" />
                        </button>
                      )}
                      {e.is_archive && (
                        <button
                          type="button"
                          onClick={() => {
                            setExtractTarget(e);
                            setExtractMode('subfolder');
                            setExtractPass('');
                          }}
                          className="rounded-lg p-1.5 text-orange-300 hover:bg-orange-500/15"
                          title="Extrair dentro do Cofre (Opção A)"
                        >
                          <Archive className="h-3.5 w-3.5" />
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => openTransferModal('to_encrypted', e.path, e.name)}
                        className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] text-amber-300 hover:bg-amber-500/15"
                        title="Mover ou copiar para AES-256 (Opção B)"
                      >
                        <ArrowLeftRight className="h-3.5 w-3.5" />
                        <span className="hidden md:inline">→ AES-256</span>
                      </button>
                      <a
                        href={api.vaultOpenDownloadUrl(e.path, false)}
                        className="rounded-lg p-1.5 text-zinc-400 hover:bg-white/[0.08] hover:text-zinc-100"
                        title="Baixar"
                      >
                        <Download className="h-3.5 w-3.5" />
                      </a>
                    </>
                  )}
                  {e.is_dir && (
                    <>
                      <a
                        href={api.vaultOpenDownloadArchiveUrl(e.path)}
                        className="rounded-lg p-1.5 text-zinc-400 hover:bg-white/[0.08] hover:text-zinc-100"
                        title="Baixar pasta do Cofre (.zip)"
                      >
                        <Download className="h-3.5 w-3.5" />
                      </a>
                      <button
                        type="button"
                        onClick={() =>
                          setCompressTarget({
                            paths: [e.path],
                            defaultName: e.name,
                            destDir: openPath,
                          })
                        }
                        className="rounded-lg p-1.5 text-orange-300 hover:bg-orange-500/15"
                        title="Compactar pasta dentro do Cofre"
                      >
                        <Archive className="h-3.5 w-3.5" />
                      </button>
                    </>
                  )}
                  {canFiles && (
                    <button
                      type="button"
                      onClick={() => openExportModal('open', e.path, e.name, e.is_dir)}
                      className="rounded-lg p-1.5 text-sky-300 hover:bg-sky-500/15"
                      title="Retirar para pasta do servidor"
                    >
                      <FolderOutput className="h-3.5 w-3.5" />
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      setRenameTarget({ mode: 'open', id: e.path, name: e.name });
                      setRenameVal(e.name);
                    }}
                    className="rounded-lg p-1.5 text-zinc-400 hover:bg-white/[0.08] hover:text-zinc-100"
                    title="Renomear"
                  >
                    <Pencil className="h-3.5 w-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmDelete({ kind: 'open_one', entry: e })}
                    className="rounded-lg p-1.5 text-zinc-400 hover:bg-red-500/15 hover:text-red-300"
                    title="Excluir"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            ))}
            {openEntries.length === 0 && (
              <div className="px-4 py-12 text-center text-xs text-zinc-500">
                Espaço Isolado vazio. Envie arquivos ou crie pastas acima.
              </div>
            )}
          </div>
          )}
        </div>
      )}

      {/* Modo B: Criptografado AES-256-GCM */}
      {mode === 'encrypted' && (
        <div className="glass-card overflow-hidden">
          {status.unlocked && (status.legacy_v1_count || 0) > 0 && (
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-amber-500/30 bg-amber-500/10 px-4 py-2.5 text-xs text-amber-200">
              <span>
                <strong>{status.legacy_v1_count}</strong> arquivo(s) no formato legado{' '}
                <code className="font-mono">S9VT1</code>. Atualize para <code className="font-mono">S9VT2</code>{' '}
                (nonce exclusivo ao renomear).
              </span>
              <button
                type="button"
                onClick={async () => {
                  try {
                    const res = await api.vaultMigrateV2();
                    onNotify(
                      res.errors.length > 0 ? 'err' : 'ok',
                      `${res.migrated} arquivo(s) atualizado(s) para S9VT2.${
                        res.errors.length > 0 ? ` (${res.errors.length} erro(s))` : ''
                      }`
                    );
                    await refreshStatus();
                    await loadEncrypted();
                  } catch (e) {
                    handleVaultErr(e);
                  }
                }}
                className="rounded-lg border border-amber-400/45 bg-amber-500/20 px-2.5 py-1 text-[11px] font-semibold text-amber-100 hover:bg-amber-500/30"
              >
                Atualizar p/ S9VT2 ({status.legacy_v1_count})
              </button>
            </div>
          )}
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/[0.07] p-3.5">
            <span className="flex items-center gap-2 font-mono text-xs text-amber-300">
              <Lock className="h-3.5 w-3.5" />
              cofre://aes-256-gcm/
            </span>
            <div className="flex items-center gap-2">
              <div className="flex rounded-xl border border-white/[0.08] bg-white/[0.04] p-0.5">
                <button
                  type="button"
                  onClick={() => toggleViewMode('list')}
                  className={`rounded-lg p-1.5 transition ${
                    viewMode === 'list' ? 'bg-amber-500/20 text-amber-200' : 'text-zinc-400 hover:text-zinc-100'
                  }`}
                  title="Visualização em lista"
                >
                  <List className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => toggleViewMode('grid')}
                  className={`rounded-lg p-1.5 transition ${
                    viewMode === 'grid' ? 'bg-amber-500/20 text-amber-200' : 'text-zinc-400 hover:text-zinc-100'
                  }`}
                  title="Visualização em grade (galeria)"
                >
                  <LayoutGrid className="h-3.5 w-3.5" />
                </button>
              </div>
              <button
                type="button"
                onClick={() => {
                  setSelectMode((v) => {
                    if (v) setSelectedKeys(new Set());
                    return !v;
                  });
                }}
                className={`btn-secondary py-1.5 px-2.5 text-xs ${
                  selectMode ? 'border-amber-500/45 bg-amber-500/15 text-amber-200' : ''
                }`}
              >
                <CheckSquare className="h-3.5 w-3.5" />
                <span className="hidden sm:inline">Selecionar</span>
              </button>
              {canFiles && (
                <button
                  type="button"
                  onClick={() => openImportModal('encrypted')}
                  className="btn-secondary py-1.5 px-3 text-xs"
                  title="Importar e criptografar arquivo do servidor"
                >
                  <FolderInput className="h-3.5 w-3.5" />
                  Do Servidor
                </button>
              )}
              <input
                ref={encFileInput}
                type="file"
                multiple
                className="hidden"
                onChange={(e) => e.target.files && handleUploadEnc(e.target.files)}
              />
              <button
                type="button"
                onClick={() => encFileInput.current?.click()}
                className="btn-primary py-1.5 px-3 text-xs"
              >
                <Upload className="h-3.5 w-3.5" />
                Upload Criptografado
              </button>
            </div>
          </div>

          {/* Filtro e ordenação (Opção B) */}
          <div className="flex flex-wrap items-center gap-2 border-b border-white/[0.06] px-3.5 py-2.5">
            <div className="relative flex-1 min-w-[150px]">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-zinc-500" />
              <input
                className="input-dark pl-8 py-1.5 text-xs"
                placeholder="Filtrar arquivos criptografados..."
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
            </div>
            <select
              className="input-dark py-1.5 px-2.5 text-xs w-auto"
              value={typeFilter}
              onChange={(e) => setTypeFilter(e.target.value as typeof typeFilter)}
            >
              <option value="all">Todos os tipos</option>
              <option value="video">Vídeos</option>
              <option value="image">Imagens</option>
              <option value="audio">Áudios</option>
              <option value="archive">Compactados</option>
              <option value="other">Outros</option>
            </select>
            <div className="inline-flex items-center gap-1">
              <select
                className="input-dark py-1.5 px-2.5 text-xs w-auto"
                value={sortBy}
                onChange={(e) => setSortBy(e.target.value as typeof sortBy)}
              >
                <option value="name">Nome</option>
                <option value="modified">Data</option>
                <option value="size">Tamanho</option>
                <option value="type">Tipo</option>
              </select>
              <button
                type="button"
                onClick={() => setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'))}
                className="btn-secondary py-1.5 px-2 text-xs"
                title={sortDir === 'asc' ? 'Crescente' : 'Decrescente'}
              >
                {sortDir === 'asc' ? <ArrowUp className="h-3.5 w-3.5" /> : <ArrowDown className="h-3.5 w-3.5" />}
              </button>
            </div>
            {(search.trim() !== '' || typeFilter !== 'all') && (
              <button
                type="button"
                onClick={() => {
                  setSearch('');
                  setTypeFilter('all');
                }}
                className="btn-secondary py-1.5 px-2.5 text-[11px] text-amber-200 border-amber-500/30"
              >
                <ArrowUpDown className="h-3 w-3" />
                Limpar ({filteredEncEntries.length}/{encEntries.length})
              </button>
            )}
          </div>

          {viewMode === 'grid' ? (
            <div className="p-3 sm:p-4">
              {filteredEncEntries.length === 0 ? (
                <div className="py-12 text-center text-xs text-zinc-500">
                  {encEntries.length === 0
                    ? 'Nenhum arquivo criptografado ainda. Use o botão acima ou mova itens do Espaço Isolado.'
                    : 'Nenhum item corresponde ao filtro atual.'}
                </div>
              ) : (
                <div className={getGridClasses(gridPrefs)}>
                  {filteredEncEntries.map((e) => {
                    const thumbKey = `enc:${e.id}`;
                    const openEncItem = async () => {
                      bumpTimer();
                      if (e.is_image || e.is_video || e.is_audio) setActiveMediaKey(`enc:${e.id}`);
                      else if (e.editable) {
                        try {
                          const res = await api.vaultEncReadContent(e.id);
                          setEditing({ mode: 'encrypted', id: res.id, name: res.name, content: res.content });
                        } catch (err) {
                          handleVaultErr(err);
                        }
                      } else {
                        window.open(api.vaultEncFileUrl(e.id, false), '_blank');
                      }
                    };
                    const isSel = selectedKeys.has(e.id);
                    return (
                      <div
                        key={e.id}
                        className={`group relative flex flex-col overflow-hidden rounded-xl border transition ${
                          isSel
                            ? 'border-amber-400/70 bg-amber-500/12 ring-1 ring-amber-400/40'
                            : 'border-white/[0.07] bg-white/[0.03] hover:border-amber-500/35 hover:bg-white/[0.06]'
                        }`}
                      >
                        {selectMode && (
                          <button
                            type="button"
                            onClick={(ev) => {
                              ev.stopPropagation();
                              toggleVaultSelect(e.id);
                            }}
                            className={`absolute top-2 right-2 z-20 flex h-6 w-6 items-center justify-center rounded-md border transition ${
                              isSel
                                ? 'border-amber-400 bg-amber-500 text-zinc-950'
                                : 'border-white/40 bg-black/65 text-transparent'
                            }`}
                          >
                            <Check className="h-3.5 w-3.5" />
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => (selectMode ? toggleVaultSelect(e.id) : openEncItem())}
                          className="media-frame-outline relative aspect-[4/3] w-full overflow-hidden bg-[#0A0C12] flex items-center justify-center"
                        >
                          {e.is_image && !failedThumbs[thumbKey] ? (
                            <img
                              src={api.vaultEncFileUrl(e.id, true)}
                              alt={e.name}
                              loading="lazy"
                              decoding="async"
                              onError={() => setFailedThumbs((p) => ({ ...p, [thumbKey]: true }))}
                              className="h-full w-full object-cover transition duration-300 group-hover:scale-105"
                            />
                          ) : e.is_video ? (
                            <Film className="h-8 w-8 text-emerald-400" />
                          ) : e.is_audio ? (
                            <Music className="h-8 w-8 text-pink-400" />
                          ) : e.editable ? (
                            <FileCode className="h-8 w-8 text-zinc-300" />
                          ) : (
                            <FileIcon className="h-8 w-8 text-zinc-500" />
                          )}
                          <span className="absolute top-1.5 left-1.5 inline-flex items-center gap-0.5 rounded-md bg-amber-500/20 border border-amber-500/35 px-1.5 py-0.5 text-[9px] font-mono text-amber-200 backdrop-blur-sm">
                            <ShieldCheck className="h-2.5 w-2.5" />
                            AES
                          </span>
                          <span className="absolute bottom-1.5 right-1.5 rounded-md bg-black/65 px-1.5 py-0.5 font-mono text-[10px] text-white backdrop-blur-sm">
                            {formatBytes(e.size)}
                          </span>
                        </button>
                        <div className="flex flex-col">
                          <button
                            type="button"
                            onClick={openEncItem}
                            className="w-full truncate px-2.5 pt-2 pb-1 text-left text-[11px] font-medium text-zinc-200 group-hover:text-amber-300"
                            title={e.name}
                          >
                            {e.name}
                          </button>
                          <div className="flex items-center justify-end gap-0.5 border-t border-white/[0.05] px-1.5 py-1">
                            <button
                              type="button"
                              onClick={(ev) => {
                                ev.stopPropagation();
                                openTransferModal('to_open', e.id, e.name);
                              }}
                              className="rounded-md p-1 text-emerald-300 hover:bg-emerald-500/15"
                              title="Mover ou copiar para Espaço Isolado (Opção A)"
                            >
                              <ArrowLeftRight className="h-3.5 w-3.5" />
                            </button>
                            {canFiles && (
                              <button
                                type="button"
                                onClick={(ev) => {
                                  ev.stopPropagation();
                                  openExportModal('encrypted', e.id, e.name, false);
                                }}
                                className="rounded-md p-1 text-sky-300 hover:bg-sky-500/15"
                                title="Retirar para pasta do servidor"
                              >
                                <FolderOutput className="h-3.5 w-3.5" />
                              </button>
                            )}
                            <a
                              href={api.vaultEncFileUrl(e.id, false)}
                              onClick={(ev) => ev.stopPropagation()}
                              className="rounded-md p-1 text-zinc-400 hover:bg-white/[0.08] hover:text-zinc-100"
                              title="Baixar descriptografado"
                            >
                              <Download className="h-3.5 w-3.5" />
                            </a>
                            <button
                              type="button"
                              onClick={(ev) => {
                                ev.stopPropagation();
                                setRenameTarget({ mode: 'encrypted', id: e.id, name: e.name });
                                setRenameVal(e.name);
                              }}
                              className="rounded-md p-1 text-zinc-400 hover:bg-white/[0.08] hover:text-zinc-100"
                              title="Renomear"
                            >
                              <Pencil className="h-3.5 w-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={(ev) => {
                                ev.stopPropagation();
                                setConfirmDelete({ kind: 'enc_one', entry: e });
                              }}
                              className="rounded-md p-1 text-zinc-400 hover:bg-red-500/15 hover:text-red-300"
                              title="Excluir"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          ) : (
          <div className="divide-y divide-white/[0.05]">
            {filteredEncEntries.map((e) => (
              <div key={e.id} className="flex items-center justify-between gap-3 px-4 py-2.5 hover:bg-white/[0.03]">
                <button
                  type="button"
                  onClick={() => {
                    if (selectMode) {
                      toggleVaultSelect(e.id);
                      return;
                    }
                    bumpTimer();
                    if (e.is_image || e.is_video || e.is_audio) setActiveMediaKey(`enc:${e.id}`);
                    else if (e.editable) {
                      api.vaultEncReadContent(e.id)
                        .then((res) =>
                          setEditing({ mode: 'encrypted', id: res.id, name: res.name, content: res.content })
                        )
                        .catch(handleVaultErr);
                    } else {
                      window.open(api.vaultEncFileUrl(e.id, false), '_blank');
                    }
                  }}
                  className="flex items-center gap-2.5 min-w-0 flex-1 text-left group"
                >
                  {selectMode && (
                    <input
                      type="checkbox"
                      checked={selectedKeys.has(e.id)}
                      onChange={() => {}}
                      className="accent-amber-400 pointer-events-none shrink-0"
                    />
                  )}
                  {e.is_image ? (
                    <ImageIcon className="h-5 w-5 text-sky-400 shrink-0" />
                  ) : e.is_video ? (
                    <Film className="h-5 w-5 text-emerald-400 shrink-0" />
                  ) : e.is_audio ? (
                    <Music className="h-5 w-5 text-pink-400 shrink-0" />
                  ) : e.editable ? (
                    <FileCode className="h-5 w-5 text-zinc-300 shrink-0" />
                  ) : (
                    <FileIcon className="h-5 w-5 text-zinc-500 shrink-0" />
                  )}
                  <span className="truncate text-[13px] text-zinc-200 group-hover:text-amber-300">
                    {e.name}
                  </span>
                </button>
                <span className="hidden sm:inline font-mono text-[11px] text-zinc-500 shrink-0">
                  {formatBytes(e.size)}
                </span>
                <div className="flex items-center gap-1 shrink-0">
                  <button
                    type="button"
                    onClick={() => openTransferModal('to_open', e.id, e.name)}
                    className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] text-emerald-300 hover:bg-emerald-500/15"
                    title="Mover ou copiar para Espaço Isolado (Opção A)"
                  >
                    <ArrowLeftRight className="h-3.5 w-3.5" />
                    <span className="hidden md:inline">→ Isolado</span>
                  </button>
                  {canFiles && (
                    <button
                      type="button"
                      onClick={() => openExportModal('encrypted', e.id, e.name, false)}
                      className="rounded-lg p-1.5 text-sky-300 hover:bg-sky-500/15"
                      title="Retirar para pasta do servidor"
                    >
                      <FolderOutput className="h-3.5 w-3.5" />
                    </button>
                  )}
                  <a
                    href={api.vaultEncFileUrl(e.id, false)}
                    className="rounded-lg p-1.5 text-zinc-400 hover:bg-white/[0.08] hover:text-zinc-100"
                    title="Baixar descriptografado"
                  >
                    <Download className="h-3.5 w-3.5" />
                  </a>
                  <button
                    type="button"
                    onClick={() => {
                      setRenameTarget({ mode: 'encrypted', id: e.id, name: e.name });
                      setRenameVal(e.name);
                    }}
                    className="rounded-lg p-1.5 text-zinc-400 hover:bg-white/[0.08] hover:text-zinc-100"
                    title="Renomear"
                  >
                    <Pencil className="h-3.5 w-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmDelete({ kind: 'enc_one', entry: e })}
                    className="rounded-lg p-1.5 text-zinc-400 hover:bg-red-500/15 hover:text-red-300"
                    title="Excluir"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            ))}
            {encEntries.length === 0 && (
              <div className="px-4 py-12 text-center text-xs text-zinc-500">
                Nenhum arquivo criptografado ainda. Use o botão acima ou mova itens do Espaço Isolado.
              </div>
            )}
          </div>
          )}
        </div>
      )}

      {/* Lightbox do Cofre (suporta stream AES-256 com seek!) */}
      {activeMedia && (
        <div
          className={`${
            activeMedia.is_audio ? 'bg-black/55' : 'preserve-dark bg-black/90'
          } fixed inset-0 z-[60] flex items-center justify-center backdrop-blur-md p-2.5 sm:p-6`}
          onClick={() => setActiveMediaKey(null)}
        >
          {mediaItems.length > 1 && (
            <>
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  goPrev();
                }}
                aria-label="Anterior"
                className="fixed left-2 sm:left-5 top-1/2 -translate-y-1/2 z-[65] flex h-10 w-10 sm:h-11 sm:w-11 items-center justify-center rounded-full border border-white/[0.15] bg-black/65 text-zinc-100 backdrop-blur-md transition hover:bg-white/15 active:scale-95"
              >
                <ChevronLeft className="h-5 w-5 sm:h-6 sm:w-6" />
              </button>
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  goNext();
                }}
                aria-label="Próximo"
                className="fixed right-2 sm:right-5 top-1/2 -translate-y-1/2 z-[65] flex h-10 w-10 sm:h-11 sm:w-11 items-center justify-center rounded-full border border-white/[0.15] bg-black/65 text-zinc-100 backdrop-blur-md transition hover:bg-white/15 active:scale-95"
              >
                <ChevronRight className="h-5 w-5 sm:h-6 sm:w-6" />
              </button>
            </>
          )}
          <div
            className="glass-card w-full max-w-5xl max-h-[92dvh] overflow-hidden p-3.5 sm:p-4 flex flex-col gap-3"
            onClick={(e) => e.stopPropagation()}
            onTouchStart={activeMedia.is_audio ? undefined : onTouchStart}
            onTouchEnd={activeMedia.is_audio ? undefined : onTouchEnd}
          >
            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2.5">
              <div className="flex items-center justify-between gap-2.5 min-w-0 sm:flex-1">
                <div className="min-w-0 flex-1">
                  <div className="truncate text-sm font-semibold text-zinc-100">{activeMedia.name}</div>
                  <div className="flex items-center gap-1.5 text-[11px] font-mono text-zinc-400 whitespace-nowrap overflow-hidden text-ellipsis">
                    <span>{activeIdx + 1} / {mediaItems.length}</span>
                    <span aria-hidden="true">·</span>
                    <span>{formatBytes(activeMedia.size)}</span>
                    {activeMedia.is_video && activeMedia.duration ? (
                      <>
                        <span aria-hidden="true">·</span>
                        <span>{formatVideoDuration(activeMedia.duration)}</span>
                      </>
                    ) : null}
                    {mode === 'encrypted' ? (
                      <>
                        <span aria-hidden="true">·</span>
                        <span>AES-256-GCM</span>
                      </>
                    ) : null}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setActiveMediaKey(null)}
                  className="sm:hidden flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-white/[0.06] border border-white/[0.08] text-zinc-300 active:scale-95"
                  aria-label="Fechar"
                >
                  <X className="h-4.5 w-4.5" />
                </button>
              </div>
              <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5 sm:pb-0 sm:shrink-0">
                {mode === 'open' &&
                  activeMedia.key.startsWith('open:') &&
                  (activeMedia.is_video || activeMedia.is_image || activeMedia.is_audio) && (
                    <button
                      type="button"
                      onClick={() =>
                        setMetadataTarget({
                          path: activeMedia.key.slice(5),
                          name: activeMedia.name,
                        })
                      }
                      className="btn-secondary shrink-0 py-1.5 px-2.5 text-xs text-sky-300 hover:bg-sky-500/15"
                      title="Ver metadados da mídia"
                    >
                      <Info className="h-3.5 w-3.5" />
                    </button>
                  )}
                {activeMedia.is_image && (
                  <>
                    {mode === 'open' && activeMedia.key.startsWith('open:') && (
                      <button
                        type="button"
                        onClick={() => {
                          const rel = activeMedia.key.slice(5);
                          const found = openEntries.find((x) => x.path === rel);
                          if (found) {
                            setImgUpscaleTarget({
                              path: found.path,
                              name: found.name,
                              size: found.size,
                            });
                          }
                        }}
                        className="btn-secondary shrink-0 py-1.5 px-2.5 text-xs text-sky-300 hover:bg-sky-500/15"
                        title="Ampliar imagem com IA / HD+ dentro do Cofre"
                      >
                        <Wand2 className="h-3.5 w-3.5" />
                        <span className="hidden sm:inline">Ampliar</span>
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => setImgZoom((z) => !z)}
                      className="btn-secondary shrink-0 py-1.5 px-2.5 text-xs"
                      title={imgZoom ? 'Reduzir zoom' : 'Ampliar (2x)'}
                    >
                      {imgZoom ? <ZoomOut className="h-3.5 w-3.5" /> : <ZoomIn className="h-3.5 w-3.5" />}
                    </button>
                  </>
                )}
                {mode === 'open' && activeMedia.is_video && activeMedia.key.startsWith('open:') && (
                  <button
                    type="button"
                    onClick={() => {
                      const rel = activeMedia.key.slice(5);
                      const found = openEntries.find((x) => x.path === rel);
                      if (found) setUpscaleTarget(found);
                    }}
                    className="btn-secondary shrink-0 py-1.5 px-2.5 text-xs text-violet-300 hover:bg-violet-500/15"
                    title="Upscale HD+ / 4K dentro do Cofre"
                  >
                    <Wand2 className="h-3.5 w-3.5" />
                    <span className="hidden sm:inline">Upscale</span>
                  </button>
                )}
                <a
                  href={activeMedia.downloadUrl}
                  className="btn-secondary shrink-0 py-1.5 px-2.5 sm:px-3 text-xs"
                  title="Baixar arquivo"
                >
                  <Download className="h-3.5 w-3.5" />
                  <span className="hidden sm:inline">Baixar</span>
                </a>
                <button
                  type="button"
                  onClick={() => setActiveMediaKey(null)}
                  className="hidden sm:inline-flex items-center justify-center rounded-xl p-1.5 text-zinc-400 hover:bg-white/[0.08] hover:text-zinc-100"
                  aria-label="Fechar"
                >
                  <X className="h-5 w-5" />
                </button>
              </div>
            </div>
            <div className="relative flex items-center justify-center min-h-[200px] overflow-auto">
              {activeMedia.is_image && (
                <>
                  {!imgLoaded && (
                    <Loader2 className="absolute h-7 w-7 text-emerald-400 animate-spin" />
                  )}
                  <img
                    key={activeMedia.key}
                    src={activeMedia.inlineUrl}
                    alt={activeMedia.name}
                    onLoad={() => setImgLoaded(true)}
                    onClick={() => setImgZoom((z) => !z)}
                    className={`max-h-[72vh] max-w-full rounded-xl object-contain transition duration-200 ${
                      imgLoaded ? 'opacity-100' : 'opacity-0'
                    } ${imgZoom ? 'scale-150 cursor-zoom-out' : 'cursor-zoom-in'}`}
                  />
                </>
              )}
              {activeMedia.is_video && !videoError && (
                <DeckVideoPlayer
                  key={activeMedia.key}
                  src={activeMedia.inlineUrl}
                  title={activeMedia.name}
                  previewUrl={
                    mode === 'open' && activeMedia.key.startsWith('open:')
                      ? api.vaultOpenVideoPreviewUrl(activeMedia.key.slice(5))
                      : null
                  }
                  subtitles={mode === 'open' ? videoSubs : undefined}
                  getSubtitleVttUrl={
                    mode === 'open' && activeMedia.key.startsWith('open:')
                      ? (tr, off) =>
                          api.vaultOpenSubtitleVttUrl(
                            activeMedia.key.slice(5),
                            tr.source,
                            tr.ref,
                            off
                          )
                      : undefined
                  }
                  onUpscaleSegment={
                    mode === 'open' && activeMedia.key.startsWith('open:')
                      ? (start, end) => {
                          const rel = activeMedia.key.slice(5);
                          const found = openEntries.find((x) => x.path === rel);
                          if (found) {
                            setUpscaleInitPreviewId(null);
                            setUpscaleSegment({ start, end });
                            setUpscaleTarget(found);
                          }
                        }
                      : undefined
                  }
                  initialTime={
                    mode === 'open' && activeMedia.key.startsWith('open:')
                      ? (() => {
                          const found = openEntries.find(
                            (x) => x.path === activeMedia.key.slice(5)
                          );
                          return found && !found.watched && (found.watch_position || 0) >= 5
                            ? found.watch_position || 0
                            : 0;
                        })()
                      : 0
                  }
                  onSaveProgress={
                    mode === 'open' && activeMedia.key.startsWith('open:')
                      ? (pos, dur, opts) =>
                          handleVaultSaveVideoProgress(
                            activeMedia.key.slice(5),
                            pos,
                            dur,
                            opts
                          )
                      : undefined
                  }
                  onError={() => setVideoError(true)}
                />
              )}
              {activeMedia.is_video && videoError && (
                <div className="rounded-2xl border border-amber-500/25 bg-amber-500/10 p-6 text-center text-xs text-amber-200 max-w-md space-y-3">
                  <div>Codec não suportado pelo navegador. Baixe o vídeo para reproduzir localmente.</div>
                  <a href={activeMedia.downloadUrl} className="btn-primary inline-flex py-2 px-4 text-xs">
                    <Download className="h-3.5 w-3.5" /> Baixar
                  </a>
                </div>
              )}
              {activeMedia.is_audio && (
                <DeckAudioPlayer
                  src={activeMedia.inlineUrl}
                  title={activeMedia.name}
                  subtitle={`${formatBytes(activeMedia.size)} · Cofre`}
                  downloadUrl={activeMedia.downloadUrl}
                  coverUrl={
                    mode === 'open' && activeMedia.key.startsWith('open:')
                      ? api.vaultOpenAudioCoverUrl(activeMedia.key.slice(5))
                      : null
                  }
                  metaUrl={
                    mode === 'open' && activeMedia.key.startsWith('open:')
                      ? api.vaultOpenAudioMetaUrl(activeMedia.key.slice(5))
                      : null
                  }
                  queue={vaultAudioQueue}
                  activeIndex={vaultAudioQueue.findIndex((q) => q.key === activeMedia.key)}
                  onSelectIndex={(idx) => {
                    const item = vaultAudioQueue[idx];
                    if (item) setActiveMediaKey(item.key);
                  }}
                  hasPrev={mediaItems.length > 1}
                  hasNext={mediaItems.length > 1}
                  onPrev={goPrev}
                  onNext={goNext}
                />
              )}
            </div>
          </div>
        </div>
      )}

      {/* Modal Nova Pasta */}
      {mkdirOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4">
          <form onSubmit={handleMkdir} className="glass-card w-full max-w-sm p-5 space-y-3">
            <h3 className="text-sm font-semibold text-zinc-100">Nova pasta no Cofre</h3>
            <input autoFocus className="input-dark" value={mkdirName} onChange={(e) => setMkdirName(e.target.value)} placeholder="Nome da pasta" />
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setMkdirOpen(false)} className="btn-secondary text-xs">Cancelar</button>
              <button type="submit" className="btn-primary text-xs">Criar</button>
            </div>
          </form>
        </div>
      )}

      {/* Modal Renomear */}
      {renameTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4">
          <form onSubmit={handleRenameSubmit} className="glass-card w-full max-w-sm p-5 space-y-3">
            <h3 className="text-sm font-semibold text-zinc-100">Renomear</h3>
            <input autoFocus className="input-dark" value={renameVal} onChange={(e) => setRenameVal(e.target.value)} />
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setRenameTarget(null)} className="btn-secondary text-xs">Cancelar</button>
              <button type="submit" className="btn-primary text-xs">Salvar</button>
            </div>
          </form>
        </div>
      )}

      {/* Modal Editor de Texto */}
      <TextEditorModal
        open={Boolean(editing)}
        title={editing?.name || ''}
        content={editing?.content || ''}
        saving={savingEdit}
        onChange={(content) => setEditing((prev) => (prev ? { ...prev, content } : prev))}
        onSave={handleSaveEdit}
        onClose={() => setEditing(null)}
      />

      {/* Modal Upscaling dentro do Cofre (Opção A) */}
      <UpscaleModal
        open={Boolean(upscaleTarget && status?.unlocked)}
        source="vault"
        filePath={upscaleTarget?.path || ''}
        fileName={upscaleTarget?.name || ''}
        fileSize={upscaleTarget?.size || 0}
        aiAvailable={upscaleStatus?.ai_available}
        aiDevice={upscaleStatus?.ai_device}
        initialPreviewId={upscaleInitPreviewId}
        initialSegment={upscaleSegment}
        onClose={() => {
          setUpscaleTarget(null);
          setUpscaleInitPreviewId(null);
          setUpscaleSegment(null);
          refreshVaultPreviews();
        }}
        onEnqueued={() => {
          bumpTimer();
          refreshVaultUpscaler();
        }}
        onPreviewChanged={() => refreshVaultPreviews()}
        onPreviewSaved={() => {
          bumpTimer();
          loadOpen(openPath);
        }}
        onNotify={onNotify}
        onError={handleVaultErr}
      />

      {/* Modal Ampliação de Imagens dentro do Cofre (Opção A) */}
      <ImageUpscaleModal
        open={Boolean(imgUpscaleTarget && status?.unlocked)}
        source="vault"
        filePath={imgUpscaleTarget?.path || ''}
        fileName={imgUpscaleTarget?.name || ''}
        fileSize={imgUpscaleTarget?.size || 0}
        onClose={() => setImgUpscaleTarget(null)}
        onApplied={() => {
          bumpTimer();
          loadOpen(openPath);
        }}
        onNotify={onNotify}
        onError={handleVaultErr}
      />

      {/* Modal Compactar dentro do Cofre (Opção A) */}
      <CompressModal
        open={Boolean(compressTarget && status?.unlocked)}
        source="vault"
        paths={compressTarget?.paths || []}
        defaultName={compressTarget?.defaultName || 'cofre'}
        destinationDir={compressTarget?.destDir}
        onClose={() => setCompressTarget(null)}
        onSuccess={(res) => {
          bumpTimer();
          onNotify('ok', `Criado '${res.name}' (${formatBytes(res.size)} · ${res.files_count} arq.) no Cofre.`);
          setSelectMode(false);
          setSelectedKeys(new Set());
          loadOpen(openPath);
        }}
        onError={handleVaultErr}
      />

      {/* Barra Flutuante de Ações em Lote no Cofre */}
      {selectMode && status?.unlocked && (
        <div className="fixed bottom-20 md:bottom-5 left-1/2 md:left-[calc(50%+7.5rem)] z-[45] w-[calc(100%-1.5rem)] max-w-2xl -translate-x-1/2 glass-card border-amber-500/40 backdrop-blur-2xl px-3.5 py-2.5 shadow-2xl flex flex-wrap items-center justify-between gap-2 text-xs">
          <span className="font-semibold text-amber-200 shrink-0">
            {selectedKeys.size} selecionado(s)
          </span>
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={() => {
                const all =
                  mode === 'open'
                    ? filteredOpenEntries.map((x) => x.path)
                    : filteredEncEntries.map((x) => x.id);
                setSelectedKeys(selectedKeys.size === all.length ? new Set() : new Set(all));
              }}
              className="btn-secondary py-1 px-2 text-[11px]"
            >
              Todos
            </button>
            {mode === 'open' && (
              <>
                <button
                  type="button"
                  disabled={selectedKeys.size === 0 || batchBusy || batchDownloading}
                  onClick={async () => {
                    setBatchDownloading(true);
                    try {
                      const res = await api.vaultPrepareBatchDownload(Array.from(selectedKeys));
                      const a = document.createElement('a');
                      a.href = api.vaultBatchDownloadUrl(res.token);
                      a.download = res.filename;
                      document.body.appendChild(a);
                      a.click();
                      a.remove();
                      onNotify('ok', `Preparando download do Cofre: ${res.filename}`);
                    } catch (e) {
                      handleVaultErr(e);
                    } finally {
                      setBatchDownloading(false);
                    }
                  }}
                  className="btn-secondary py-1 px-2.5 text-[11px] text-emerald-200 border-emerald-500/35"
                  title="Baixar selecionados do Cofre em um .zip"
                >
                  {batchDownloading ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Download className="h-3.5 w-3.5" />
                  )}{' '}
                  .zip
                </button>
                <button
                  type="button"
                  disabled={selectedKeys.size === 0 || batchBusy}
                  onClick={() => {
                    const chosen = Array.from(selectedKeys);
                    const first = openEntries.find((x) => x.path === chosen[0]);
                    const defName =
                      chosen.length === 1 && first
                        ? first.is_dir
                          ? first.name
                          : first.name.replace(/\.[^.]+$/, '')
                        : `cofre_${chosen.length}`;
                    setCompressTarget({
                      paths: chosen,
                      defaultName: defName,
                      destDir: openPath,
                    });
                  }}
                  className="btn-secondary py-1 px-2.5 text-[11px] text-orange-200 border-orange-500/35"
                  title="Compactar selecionados dentro do Cofre"
                >
                  <Archive className="h-3.5 w-3.5" /> Compactar
                </button>
                <button
                  type="button"
                  disabled={selectedKeys.size === 0 || batchBusy}
                  onClick={async () => {
                    try {
                      const dirs = await api.vaultOpenDirs();
                      setOpenDirs(dirs);
                    } catch {
                      // ignore
                    }
                    setBatchMoveDest(openPath);
                    setBatchMoveOpen(true);
                  }}
                  className="btn-secondary py-1 px-2.5 text-[11px] text-sky-200 border-sky-500/35"
                >
                  <FolderInput className="h-3.5 w-3.5" /> Mover
                </button>
              </>
            )}
            <button
              type="button"
              disabled={selectedKeys.size === 0 || batchBusy}
              onClick={handleVaultBatchTransfer}
              className="btn-secondary py-1 px-2.5 text-[11px] text-amber-200 border-amber-500/35"
            >
              <ArrowLeftRight className="h-3.5 w-3.5" />
              {mode === 'open' ? 'Criptografar (B)' : '→ Opção A'}
            </button>
            <button
              type="button"
              disabled={selectedKeys.size === 0 || batchBusy}
              onClick={handleVaultBatchDelete}
              className="btn-danger py-1 px-2.5 text-[11px]"
            >
              <Trash2 className="h-3.5 w-3.5" /> Apagar
            </button>
            <button
              type="button"
              onClick={() => {
                setSelectMode(false);
                setSelectedKeys(new Set());
              }}
              className="rounded-lg p-1 text-zinc-400 hover:bg-white/[0.08] hover:text-zinc-100"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>
      )}

      {/* Modal Mover em Lote no Cofre (Opção A) */}
      {batchMoveOpen && status?.unlocked && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4"
          onClick={() => !batchBusy && setBatchMoveOpen(false)}
        >
          <form
            onSubmit={handleVaultBatchMove}
            onClick={(e) => e.stopPropagation()}
            className="glass-card w-full max-w-sm p-5 space-y-3"
          >
            <h3 className="text-sm font-semibold text-zinc-100">
              Mover {selectedKeys.size} item(ns) no Cofre
            </h3>
            <select
              className="input-dark text-xs"
              value={batchMoveDest}
              onChange={(e) => setBatchMoveDest(e.target.value)}
            >
              {openDirs.map((d) => (
                <option key={d || '__root__'} value={d}>
                  {d ? `cofre://isolado/${d}` : 'cofre://isolado/ (Raiz)'}
                </option>
              ))}
            </select>
            <div className="space-y-1.5">
              <div className="text-[11px] font-medium text-zinc-400">Se houver conflito de nome:</div>
              <div className="grid grid-cols-2 gap-1.5 text-[11px]">
                <button
                  type="button"
                  onClick={() => setBatchMovePolicy('review')}
                  className={`rounded-lg border px-2.5 py-1.5 text-left transition ${
                    batchMovePolicy === 'review'
                      ? 'border-emerald-500/45 bg-emerald-500/15 text-emerald-200'
                      : 'border-white/[0.08] bg-white/[0.03] text-zinc-400 hover:text-zinc-100'
                  }`}
                >
                  <strong className="block">Revisar (padrão)</strong>
                  <span className="text-[10px] opacity-80">Analisa e guarda p/ decidir</span>
                </button>
                <button
                  type="button"
                  onClick={() => setBatchMovePolicy('rename')}
                  className={`rounded-lg border px-2.5 py-1.5 text-left transition ${
                    batchMovePolicy === 'rename'
                      ? 'border-sky-500/45 bg-sky-500/15 text-sky-200'
                      : 'border-white/[0.08] bg-white/[0.03] text-zinc-400 hover:text-zinc-100'
                  }`}
                >
                  <strong className="block">Renomear auto</strong>
                  <span className="text-[10px] opacity-80">Adiciona (1), (2)...</span>
                </button>
              </div>
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                disabled={batchBusy}
                onClick={() => setBatchMoveOpen(false)}
                className="btn-secondary text-xs"
              >
                Cancelar
              </button>
              <button type="submit" disabled={batchBusy} className="btn-primary text-xs">
                {batchBusy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : 'Mover em 2º plano'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Modal Movimentações & Conflitos (Cofre destrancado) */}
      <MoveJobsModal
        open={Boolean(moveJobsOpen && status?.unlocked)}
        source="vault"
        jobsData={moveJobsData}
        onRefresh={loadVaultMoveJobs}
        onChanged={() => loadOpen(openPath)}
        onClose={() => setMoveJobsOpen(false)}
        onNotify={onNotify}
        onError={handleVaultErr}
      />

      {/* Modal Lixeira do Cofre (somente destrancado) */}
      <TrashModal
        open={Boolean(trashOpen && status?.unlocked)}
        source="vault"
        onClose={() => setTrashOpen(false)}
        onCountChange={setTrashCount}
        onChanged={() => loadOpen(openPath)}
        onNotify={onNotify}
        onError={handleVaultErr}
      />

      {/* Modal Confirmação de Exclusão (Cofre) */}
      <ConfirmModal
        open={Boolean(confirmDelete && status?.unlocked)}
        variant="danger"
        title={
          confirmDelete?.kind === 'batch'
            ? `Remover ${confirmDelete.keys.length} item(ns) do Cofre?`
            : confirmDelete?.kind === 'enc_one'
            ? 'Excluir arquivo criptografado?'
            : confirmDelete?.entry.is_dir
            ? 'Excluir pasta do Cofre?'
            : 'Excluir arquivo do Cofre?'
        }
        description={
          confirmDelete?.kind === 'enc_one' ||
          (confirmDelete?.kind === 'batch' && confirmDelete.mode === 'encrypted')
            ? 'Arquivos da Opção B (AES-256) são apagados permanentemente e não passam pela Lixeira.'
            : trashEnabled
            ? 'O item irá para a Lixeira isolada do Cofre (invisível enquanto trancado).'
            : 'A Lixeira está desativada. A exclusão será permanente.'
        }
        details={
          confirmDelete?.kind === 'open_one'
            ? [
                { label: 'Nome', value: confirmDelete.entry.name },
                {
                  label: 'Tipo',
                  value: confirmDelete.entry.is_dir
                    ? 'Pasta (com conteúdo)'
                    : formatBytes(confirmDelete.entry.size),
                },
                { label: 'Caminho', value: `cofre://isolado/${confirmDelete.entry.path}` },
              ]
            : confirmDelete?.kind === 'enc_one'
            ? [
                { label: 'Nome', value: confirmDelete.entry.name },
                { label: 'Tamanho', value: formatBytes(confirmDelete.entry.size) },
                { label: 'Modo', value: 'AES-256-GCM (Permanente)' },
              ]
            : confirmDelete?.kind === 'batch'
            ? [{ label: 'Quantidade', value: `${confirmDelete.keys.length} item(ns)` }]
            : []
        }
        showPermanentOption={
          trashEnabled &&
          confirmDelete?.kind !== 'enc_one' &&
          !(confirmDelete?.kind === 'batch' && confirmDelete.mode === 'encrypted')
        }
        defaultPermanent={
          !trashEnabled ||
          confirmDelete?.kind === 'enc_one' ||
          (confirmDelete?.kind === 'batch' && confirmDelete.mode === 'encrypted')
        }
        trashDays={trashDays}
        confirmLabel={
          confirmDelete?.kind === 'enc_one' ||
          (confirmDelete?.kind === 'batch' && confirmDelete.mode === 'encrypted') ||
          !trashEnabled
            ? 'Apagar permanentemente'
            : 'Mover para a Lixeira'
        }
        loading={confirmDeleting}
        onConfirm={({ permanent }) => executeVaultConfirmDelete(permanent)}
        onCancel={() => !confirmDeleting && setConfirmDelete(null)}
      />

      {/* Modal Metadados (Cofre Opção A) */}
      <MediaMetadataModal
        open={Boolean(metadataTarget && status?.unlocked)}
        source="vault"
        filePath={metadataTarget?.path || ''}
        fileName={metadataTarget?.name || ''}
        onClose={() => setMetadataTarget(null)}
        onError={handleVaultErr}
      />

      {/* Modal Gerenciador de Espaço & Duplicados (Cofre destrancado) */}
      <StorageManagerModal
        open={Boolean(storageOpen && status?.unlocked)}
        vaultOnly={!canFiles}
        inVaultContext={true}
        vaultCurrentPath={openPath}
        onClose={() => setStorageOpen(false)}
        onNavigateVaultFolder={(rel) => {
          setStorageOpen(false);
          loadOpen(rel);
        }}
        onChanged={() => loadOpen(openPath)}
        onNotify={onNotify}
        onError={handleVaultErr}
      />

      {/* Modal Mover / Copiar entre Espaço Isolado (A) e AES-256 (B) */}
      <ExtractArchiveModal
        open={Boolean(extractTarget)}
        title={`Extrair no Cofre: ${extractTarget?.name || ''}`}
        mode={extractMode}
        password={extractPass}
        extracting={extracting}
        onModeChange={setExtractMode}
        onPasswordChange={setExtractPass}
        onSubmit={handleExtractOpen}
        onClose={() => setExtractTarget(null)}
      />

      {transferTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4">
          <form onSubmit={handleConfirmTransfer} className="glass-card w-full max-w-md p-5 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold text-zinc-100">
                {transferTarget.direction === 'to_encrypted'
                  ? 'Espaço Isolado → AES-256'
                  : 'AES-256 → Espaço Isolado'}
              </h3>
              <button type="button" onClick={() => setTransferTarget(null)} className="text-zinc-400 hover:text-zinc-100">
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="rounded-xl bg-[#0A0C12] border border-white/[0.06] px-3 py-2 text-xs text-zinc-300 truncate">
              {transferTarget.name}
            </div>
            <div className="grid grid-cols-2 gap-2 text-xs">
              <button
                type="button"
                onClick={() => setTransferDeleteOrig(true)}
                className={`rounded-xl border px-3 py-2 font-medium transition ${
                  transferDeleteOrig
                    ? 'bg-emerald-500/15 border-emerald-500/35 text-emerald-300'
                    : 'bg-white/[0.03] border-white/[0.08] text-zinc-400'
                }`}
              >
                Mover (apagar origem)
              </button>
              <button
                type="button"
                onClick={() => setTransferDeleteOrig(false)}
                className={`rounded-xl border px-3 py-2 font-medium transition ${
                  !transferDeleteOrig
                    ? 'bg-sky-500/15 border-sky-500/35 text-sky-300'
                    : 'bg-white/[0.03] border-white/[0.08] text-zinc-400'
                }`}
              >
                Copiar (manter ambos)
              </button>
            </div>
            {transferTarget.direction === 'to_open' && (
              <div>
                <label className="mb-1 block text-xs text-zinc-400">
                  Pasta destino no Espaço Isolado
                </label>
                <select
                  className="input-dark font-mono text-xs"
                  value={transferDestDir}
                  onChange={(e) => setTransferDestDir(e.target.value)}
                >
                  {openDirs.map((d) => (
                    <option key={d || '/'} value={d}>
                      {d ? `/${d}` : '/ (Raiz do Espaço Isolado)'}
                    </option>
                  ))}
                </select>
              </div>
            )}
            <div className="flex justify-end gap-2 pt-1">
              <button type="button" onClick={() => setTransferTarget(null)} className="btn-secondary text-xs">
                Cancelar
              </button>
              <button type="submit" disabled={transferBusy} className="btn-primary text-xs">
                {transferBusy
                  ? 'Processando...'
                  : transferDeleteOrig
                  ? 'Mover dentro do Cofre'
                  : 'Copiar dentro do Cofre'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Modal Retirar do Cofre para o Servidor */}
      {exportTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-sm p-4">
          <form onSubmit={handleConfirmExport} className="glass-card w-full max-w-md p-5 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="flex items-center gap-2 text-sm font-semibold text-zinc-100">
                <FolderOutput className="h-4 w-4 text-sky-400" />
                Retirar do Cofre para o Servidor
              </h3>
              <button
                type="button"
                onClick={() => setExportTarget(null)}
                className="text-zinc-400 hover:text-zinc-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="rounded-xl bg-[#0A0C12] border border-white/[0.06] px-3 py-2 text-xs text-zinc-300 truncate">
              {exportTarget.name}
            </div>

            <div className="space-y-2">
              <label className="block text-[11px] text-zinc-400">
                Pasta de destino no servidor
              </label>
              {exportBookmarks.length > 0 && (
                <div className="flex flex-wrap gap-1.5">
                  {exportBookmarks.map((b) => (
                    <button
                      key={b.path}
                      type="button"
                      onClick={() => setExportDest(b.path)}
                      className={`rounded-lg border px-2.5 py-1 text-[11px] transition ${
                        exportDest === b.path
                          ? 'bg-sky-500/15 border-sky-500/35 text-sky-200'
                          : 'bg-white/[0.04] border-white/[0.08] text-zinc-300 hover:bg-white/[0.09]'
                      }`}
                    >
                      {b.label}
                    </button>
                  ))}
                </div>
              )}
              <input
                className="input-dark font-mono text-xs"
                placeholder="~/Downloads"
                value={exportDest}
                onChange={(e) => setExportDest(e.target.value)}
              />
              {exportSuggestions.length > 0 && (
                <div className="flex flex-wrap gap-1 max-h-24 overflow-y-auto">
                  {exportSuggestions.map((dir) => (
                    <button
                      key={dir}
                      type="button"
                      onClick={() => setExportDest(dir.endsWith('/') ? dir : `${dir}/`)}
                      className="rounded-lg border border-sky-500/25 bg-[#0A0C12]/80 px-2 py-0.5 font-mono text-[10px] text-sky-200 hover:bg-sky-500/20"
                    >
                      {dir}
                    </button>
                  ))}
                </div>
              )}
            </div>

            <div className="grid grid-cols-2 gap-2 text-xs">
              <button
                type="button"
                onClick={() => setExportDeleteVault(false)}
                className={`rounded-xl border px-3 py-2 font-medium transition ${
                  !exportDeleteVault
                    ? 'bg-sky-500/15 border-sky-500/35 text-sky-300'
                    : 'bg-white/[0.03] border-white/[0.08] text-zinc-400'
                }`}
              >
                Copiar (manter no Cofre)
              </button>
              <button
                type="button"
                onClick={() => setExportDeleteVault(true)}
                className={`rounded-xl border px-3 py-2 font-medium transition ${
                  exportDeleteVault
                    ? 'bg-amber-500/15 border-amber-500/35 text-amber-200'
                    : 'bg-white/[0.03] border-white/[0.08] text-zinc-400'
                }`}
              >
                Mover (tirar do Cofre)
              </button>
            </div>

            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setExportTarget(null)}
                className="btn-secondary text-xs"
              >
                Cancelar
              </button>
              <button
                type="submit"
                disabled={exportBusy || !exportDest.trim()}
                className="btn-primary text-xs"
              >
                {exportBusy
                  ? 'Processando...'
                  : exportDeleteVault
                  ? 'Mover para o Servidor'
                  : 'Copiar para o Servidor'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Modal Importar do Servidor para o Cofre */}
      {importModalMode && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-sm p-4">
          <div className="glass-card flex max-h-[85vh] w-full max-w-2xl flex-col overflow-hidden">
            <div className="flex items-center justify-between border-b border-white/[0.08] p-4">
              <div>
                <h3 className="flex items-center gap-2 text-sm font-semibold text-zinc-100">
                  <FolderInput className="h-4 w-4 text-emerald-400" />
                  Importar do Servidor →{' '}
                  {importModalMode === 'open'
                    ? `Espaço Isolado${openPath ? `/${openPath}` : ''}`
                    : 'AES-256'}
                </h3>
                <p className="text-[11px] text-zinc-400">
                  {importModalMode === 'open'
                    ? 'Selecione arquivos ou pastas para trazer do servidor.'
                    : 'Clique nas pastas para navegar e importe arquivos individuais.'}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setImportModalMode(null)}
                className="text-zinc-400 hover:text-zinc-100"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="space-y-2.5 border-b border-white/[0.07] p-3.5">
              {importBookmarks.length > 0 && (
                <div className="flex flex-wrap gap-1.5">
                  {importBookmarks.map((b) => (
                    <button
                      key={b.path}
                      type="button"
                      onClick={() => loadImportDir(b.path)}
                      className={`rounded-lg border px-2.5 py-1 text-[11px] transition ${
                        importPath === b.path
                          ? 'bg-emerald-500/15 border-emerald-500/35 text-emerald-300'
                          : 'bg-white/[0.04] border-white/[0.08] text-zinc-300 hover:bg-white/[0.09]'
                      }`}
                    >
                      {b.label}
                    </button>
                  ))}
                </div>
              )}

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={!importParent}
                  onClick={() => importParent && loadImportDir(importParent)}
                  className="btn-secondary py-1.5 px-2 text-xs"
                >
                  <ArrowUp className="h-3.5 w-3.5" />
                </button>
                <div className="flex-1 min-w-[140px] truncate rounded-xl bg-[#0A0C12] border border-white/[0.07] px-2.5 py-1.5 font-mono text-[11px] text-zinc-300">
                  {importPath || '/'}
                </div>
                <div className="flex gap-1 text-[11px]">
                  <button
                    type="button"
                    onClick={() => setImportDeleteOrig(true)}
                    className={`rounded-lg border px-2.5 py-1 font-medium transition ${
                      importDeleteOrig
                        ? 'bg-emerald-500/15 border-emerald-500/35 text-emerald-300'
                        : 'bg-white/[0.03] border-white/[0.08] text-zinc-400'
                    }`}
                  >
                    Mover
                  </button>
                  <button
                    type="button"
                    onClick={() => setImportDeleteOrig(false)}
                    className={`rounded-lg border px-2.5 py-1 font-medium transition ${
                      !importDeleteOrig
                        ? 'bg-sky-500/15 border-sky-500/35 text-sky-300'
                        : 'bg-white/[0.03] border-white/[0.08] text-zinc-400'
                    }`}
                  >
                    Copiar
                  </button>
                </div>
              </div>
            </div>

            <div className="flex-1 overflow-y-auto divide-y divide-white/[0.05]">
              {importLoading ? (
                <div className="py-12 text-center text-xs text-zinc-400">
                  Carregando pasta...
                </div>
              ) : (
                importEntries.map((entry) => {
                  const canImportItem =
                    !entry.protected &&
                    (importModalMode === 'open' || !entry.is_dir);
                  const busy = importBusyPath === entry.path;

                  return (
                    <div
                      key={entry.path}
                      className="flex items-center justify-between gap-3 px-4 py-2.5 hover:bg-white/[0.03]"
                    >
                      <button
                        type="button"
                        disabled={!entry.is_dir}
                        onClick={() => entry.is_dir && loadImportDir(entry.path)}
                        className={`flex min-w-0 flex-1 items-center gap-2.5 text-left ${
                          entry.is_dir ? 'cursor-pointer hover:text-emerald-300' : 'cursor-default'
                        }`}
                      >
                        {entry.is_dir ? (
                          <Folder className="h-4 w-4 text-amber-400 shrink-0" />
                        ) : entry.is_image ? (
                          <ImageIcon className="h-4 w-4 text-sky-400 shrink-0" />
                        ) : entry.is_video ? (
                          <Film className="h-4 w-4 text-emerald-400 shrink-0" />
                        ) : entry.is_audio ? (
                          <Music className="h-4 w-4 text-pink-400 shrink-0" />
                        ) : (
                          <FileIcon className="h-4 w-4 text-zinc-400 shrink-0" />
                        )}
                        <span className="truncate text-xs text-zinc-200">{entry.name}</span>
                      </button>

                      <span className="hidden sm:inline font-mono text-[10px] text-zinc-500 shrink-0">
                        {entry.is_dir ? 'Pasta' : formatBytes(entry.size)}
                      </span>

                      {canImportItem && (
                        <button
                          type="button"
                          disabled={busy || importBusyPath !== null}
                          onClick={() => handleImportEntry(entry)}
                          className="btn-primary py-1 px-2.5 text-[11px] shrink-0"
                        >
                          {busy ? 'Enviando...' : 'Importar'}
                        </button>
                      )}
                    </div>
                  );
                })
              )}
              {!importLoading && importEntries.length === 0 && (
                <div className="py-12 text-center text-xs text-zinc-500">
                  Pasta vazia.
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Modal Alterar Senha do Cofre */}
      {changePwOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4">
          <form onSubmit={handleChangeVaultPw} className="glass-card w-full max-w-md p-5 space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold text-zinc-100">Alterar senha do Cofre</h3>
              <button type="button" onClick={() => setChangePwOpen(false)} className="text-zinc-400 hover:text-zinc-100">
                <X className="h-4 w-4" />
              </button>
            </div>
            <p className="text-[11px] text-zinc-400">
              Todos os arquivos AES-256-GCM serão re-criptografados com a nova senha.
            </p>
            <input type="password" className="input-dark" placeholder="Senha atual do Cofre" value={curVaultPw} onChange={(e) => setCurVaultPw(e.target.value)} />
            <input type="password" className="input-dark" placeholder="Nova senha (mín. 4 caracteres)" value={newVaultPw} onChange={(e) => setNewVaultPw(e.target.value)} />
            <input type="password" className="input-dark" placeholder="Confirmar nova senha" value={newVaultPw2} onChange={(e) => setNewVaultPw2(e.target.value)} />
            <div className="flex justify-end gap-2 pt-1">
              <button type="button" onClick={() => setChangePwOpen(false)} className="btn-secondary text-xs">Cancelar</button>
              <button type="submit" className="btn-primary text-xs">Re-criptografar e salvar</button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
