import { DragEvent, FormEvent, TouchEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Archive,
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  Check,
  CheckCircle2,
  CheckSquare,
  ChevronLeft,
  ChevronRight,
  Copy,
  Download,
  Eye,
  EyeOff,
  File as FileIcon,
  FileCode,
  FilePlus,
  FileText,
  Film,
  Folder,
  FolderInput,
  FolderPlus,
  HardDrive,
  Image as ImageIcon,
  Info,
  LayoutGrid,
  List,
  Loader2,
  Lock,
  Music,
  Pencil,
  Play,
  RefreshCw,
  Save,
  Search,
  ShieldCheck,
  Sparkles,
  Trash2,
  Unlock,
  Upload,
  Wand2,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { api, ApiError } from '../lib/api';
import { useAudioPlayer } from '../lib/audioPlayerContext';
import {
  getCachedBookmarks,
  getCachedDir,
  invalidateAllDirs,
  invalidateDir,
  setCachedBookmarks,
  setCachedDir,
} from '../lib/clientCache';
import { copyToClipboard, formatBytes, formatVideoDuration } from '../lib/format';
import { detectVrFromTitle, vrBadgeLabel } from '../lib/vr';
import {
  getGridClasses,
  useGridPrefs,
} from '../lib/gridPrefs';
import { ConfirmModal } from '../components/ConfirmModal';
import { CompressModal } from '../components/CompressModal';
import { DeckAudioPlayer } from '../components/DeckAudioPlayer';
import { DeckVideoPlayer } from '../components/DeckVideoPlayer';
import { ExtractArchiveModal } from '../components/ExtractArchiveModal';
import { FileEntryIcon, formatShortDate, VIDEO_EXTS } from '../components/FileEntryIcon';
import { ImageUpscaleModal } from '../components/ImageUpscaleModal';
import { MediaMetadataModal } from '../components/MediaMetadataModal';
import { MoveJobsModal } from '../components/MoveJobsModal';
import { StorageManagerModal } from '../components/StorageManagerModal';
import { ContinueWatchingStrip } from '../components/ContinueWatchingStrip';
import { TextEditorModal } from '../components/TextEditorModal';
import { TrashModal } from '../components/TrashModal';
import { UpscaleModal, formatUpscaleEta } from '../components/UpscaleModal';
import { VideoHoverThumb } from '../components/VideoHoverThumb';
import type {
  DupBgScanStatus,
  FileBookmark,
  FileEntry,
  FilesNavTarget,
  MoveJobsResponse,
  MovePolicy,
  NavTab,
  SubtitleTrack,
  UpscalePreviewStatus,
  UpscaleStatus,
  VaultStatus,
  VideoInfo,
  WatchHistoryItem,
  AudioQueueItem,
} from '../lib/types';

interface Props {
  initialPath?: string | null;
  initialTarget?: FilesNavTarget | null;
  onTargetConsumed?: () => void;
  canVault?: boolean;
  onOpenTab?: (tab: NavTab) => void;
  onAuthRequired: () => void;
  onNotify: (type: 'ok' | 'err', text: string) => void;
}

const EntryIcon = FileEntryIcon;
const formatDate = formatShortDate;

export function FilesView({
  initialPath,
  initialTarget = null,
  onTargetConsumed,
  canVault = false,
  onOpenTab,
  onAuthRequired,
  onNotify,
}: Props) {
  const [highlightName, setHighlightName] = useState<string | null>(null);
  const lastTargetTsRef = useRef<number>(0);
  const audioPlayer = useAudioPlayer();
  const pendingAutoOpenRef = useRef<string | null>(null);
  const [continueItems, setContinueItems] = useState<WatchHistoryItem[]>([]);
  const gridPrefs = useGridPrefs();
  const [bookmarks, setBookmarks] = useState<FileBookmark[]>([]);
  const [currentPath, setCurrentPath] = useState<string>('');
  const [parentPath, setParentPath] = useState<string | null>(null);
  const [entries, setEntries] = useState<FileEntry[]>([]);
  const [loading, setLoading] = useState(false);
  const [showHidden, setShowHidden] = useState(false);
  const [search, setSearch] = useState('');
  const [typeFilter, setTypeFilter] = useState<'all' | 'dirs' | 'video' | 'image' | 'audio' | 'archive' | 'other'>('all');
  const [sortBy, setSortBy] = useState<'name' | 'modified' | 'size' | 'duration' | 'type'>(() => {
    try {
      const v = localStorage.getItem('deck_files_sort_by');
      if (v === 'modified' || v === 'size' || v === 'duration' || v === 'type') return v;
    } catch {
      // ignore
    }
    return 'name';
  });
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>(() => {
    try {
      return localStorage.getItem('deck_files_sort_dir') === 'desc' ? 'desc' : 'asc';
    } catch {
      return 'asc';
    }
  });
  useEffect(() => {
    try {
      localStorage.setItem('deck_files_sort_by', sortBy);
      localStorage.setItem('deck_files_sort_dir', sortDir);
    } catch {
      // ignore
    }
  }, [sortBy, sortDir]);
  const [dragOver, setDragOver] = useState(false);
  const [uploadState, setUploadState] = useState<{ name: string; pct: number } | null>(null);
  const [copiedPath, setCopiedPath] = useState(false);
  const [editingPath, setEditingPath] = useState(false);
  const [pathInput, setPathInput] = useState('');
  const [pathSuggestions, setPathSuggestions] = useState<string[]>([]);
  const breadcrumbRef = useRef<HTMLDivElement>(null);
  const pathInputRef = useRef<HTMLInputElement>(null);

  // Modals
  const [mkdirOpen, setMkdirOpen] = useState(false);
  const [mkdirName, setMkdirName] = useState('');
  const [newFileOpen, setNewFileOpen] = useState(false);
  const [newFileName, setNewFileName] = useState('');
  const [moving, setMoving] = useState<FileEntry | null>(null);
  const [moveDest, setMoveDest] = useState('');
  const [editing, setEditing] = useState<{ path: string; name: string; content: string } | null>(null);
  const [savingEdit, setSavingEdit] = useState(false);
  const [revalidating, setRevalidating] = useState(false);
  const [activeMediaPath, setActiveMediaPath] = useState<string | null>(null);
  const [videoError, setVideoError] = useState(false);
  const [autoCompatTried, setAutoCompatTried] = useState(false);
  const [compatMode, setCompatMode] = useState(false);
  const [compatStart, setCompatStart] = useState(0);
  const [playerTime, setPlayerTime] = useState(0);
  const [videoInfo, setVideoInfo] = useState<VideoInfo | null>(null);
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
  const [selectedPaths, setSelectedPaths] = useState<Set<string>>(new Set());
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
  const [storageTab, setStorageTab] = useState<'storage' | 'duplicates'>('storage');
  const [trashOpen, setTrashOpen] = useState(false);
  const [trashCount, setTrashCount] = useState(0);
  const [trashEnabled, setTrashEnabled] = useState(true);
  const [trashDays, setTrashDays] = useState(30);
  const [confirmDelete, setConfirmDelete] = useState<
    | { kind: 'one'; entry: FileEntry }
    | { kind: 'batch'; paths: string[]; bytes: number }
    | null
  >(null);
  const [confirmDeleting, setConfirmDeleting] = useState(false);
  const [upscaleStatus, setUpscaleStatus] = useState<UpscaleStatus | null>(null);
  const [upscalePreviews, setUpscalePreviews] = useState<UpscalePreviewStatus[]>([]);
  const prevActiveUpscaleRef = useRef<Set<string>>(new Set());
  const preloadedImagesRef = useRef<Map<string, HTMLImageElement>>(new Map());
  const decodedUrlsRef = useRef<Set<string>>(new Set());
  const [viewMode, setViewMode] = useState<'list' | 'grid'>(() => {
    try {
      return localStorage.getItem('termux_deck_files_view') === 'grid' ? 'grid' : 'list';
    } catch {
      return 'list';
    }
  });
  const [failedThumbs, setFailedThumbs] = useState<Record<string, boolean>>({});
  const touchStartX = useRef<number | null>(null);

  // Enviar para o Cofre (suporta 1 item ou vários em lote)
  const [vaultTargets, setVaultTargets] = useState<FileEntry[]>([]);
  const [vaultStatus, setVaultStatus] = useState<VaultStatus | null>(null);
  const [vaultLoading, setVaultLoading] = useState(false);
  const [vaultUnlockPw, setVaultUnlockPw] = useState('');
  const [vaultUnlockErr, setVaultUnlockErr] = useState('');
  const [vaultUnlockBusy, setVaultUnlockBusy] = useState(false);
  const [vaultMode, setVaultMode] = useState<'open' | 'encrypted'>('open');
  const [vaultOpenDirs, setVaultOpenDirs] = useState<string[]>(['']);
  const [vaultSubpath, setVaultSubpath] = useState('');
  const [vaultDeleteOrig, setVaultDeleteOrig] = useState(true);
  const [vaultSendBusy, setVaultSendBusy] = useState(false);

  const fileInputRef = useRef<HTMLInputElement>(null);

  const handleError = useCallback(
    (err: unknown) => {
      if (err instanceof ApiError && err.status === 401) {
        onAuthRequired();
        return;
      }
      onNotify('err', err instanceof Error ? err.message : 'Erro no gerenciador de arquivos.');
    },
    [onAuthRequired, onNotify]
  );

  const loadDir = useCallback(
    async (
      targetPath?: string,
      hiddenOverride?: boolean,
      opts?: { force?: boolean }
    ) => {
      const useHidden = hiddenOverride !== undefined ? hiddenOverride : showHidden;
      const force = Boolean(opts?.force);
      const cached = !force ? getCachedDir(targetPath, useHidden) : null;
      if (cached) {
        setCurrentPath(cached.data.path);
        setParentPath(cached.data.parent);
        setEntries(cached.data.entries);
        setSelectedPaths(new Set());
        setLoading(false);
        setRevalidating(true);
      } else {
        setLoading(true);
        setRevalidating(false);
      }
      try {
        const res = await api.listFilesConditional(
          targetPath,
          useHidden,
          cached?.etag ?? null
        );
        if (!res.notModified) {
          setCachedDir(targetPath, useHidden, res.data, res.etag);
          setCurrentPath(res.data.path);
          setParentPath(res.data.parent);
          setEntries(res.data.entries);
          setSelectedPaths(new Set());
        }
      } catch (err) {
        if (!cached) {
          handleError(err);
        } else if (err instanceof ApiError && err.status === 401) {
          handleError(err);
        }
      } finally {
        setLoading(false);
        setRevalidating(false);
      }
    },
    [showHidden, handleError]
  );

  const loadContinueWatching = useCallback(async () => {
    try {
      const res = await api.getContinueWatching(12);
      setContinueItems(res.items || []);
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    loadContinueWatching();
  }, [loadContinueWatching]);

  const handleToggleWatched = useCallback(
    async (entry: FileEntry) => {
      const nextWatched = !entry.watched;
      setEntries((prev) =>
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
        setContinueItems((prev) => prev.filter((x) => x.path !== entry.path));
      }
      try {
        await api.saveWatchProgress({ path: entry.path, watched: nextWatched });
        onNotify('ok', nextWatched ? 'Marcado como visto.' : 'Marca de visto removida.');
      } catch (err) {
        handleError(err);
      }
    },
    [handleError, onNotify]
  );

  const handleSaveVideoProgress = useCallback(
    (
      entry: FileEntry,
      position: number,
      duration: number,
      opts?: { ended?: boolean; keepalive?: boolean }
    ) => {
      const dur = duration > 0 ? duration : entry.duration || 0;
      const pct = dur > 0 ? Math.min(100, Math.round((position / dur) * 1000) / 10) : 0;
      const isWatched =
        Boolean(opts?.ended) ||
        (dur > 0 && (position / dur >= 0.9 || (dur >= 120 && dur - position <= 20)));
      const savedPos = isWatched ? 0 : position;
      const savedPct = isWatched ? 100 : pct;

      setEntries((prev) =>
        prev.map((x) =>
          x.path === entry.path
            ? {
                ...x,
                watch_position: savedPos,
                watch_percent: savedPct,
                watched: isWatched,
              }
            : x
        )
      );

      setContinueItems((prev) => {
        const rest = prev.filter((x) => x.path !== entry.path);
        if (isWatched || savedPos < 5) return rest;
        const parent =
          entry.path.lastIndexOf('/') >= 0
            ? entry.path.slice(0, entry.path.lastIndexOf('/')) || '/'
            : currentPath;
        return [
          {
            path: entry.path,
            name: entry.name,
            parent,
            position: savedPos,
            duration: dur,
            percent: savedPct,
            watched: false,
            updated_at: Math.floor(Date.now() / 1000),
            size: entry.size,
            modified: entry.modified,
          },
          ...rest,
        ].slice(0, 12);
      });

      api
        .saveWatchProgress(
          {
            path: entry.path,
            position: isWatched ? dur : position,
            duration: dur,
            watched: opts?.ended ? true : undefined,
          },
          Boolean(opts?.keepalive)
        )
        .catch(() => {});
    },
    [currentPath]
  );

  useEffect(() => {
    const pending = pendingAutoOpenRef.current;
    if (!pending || loading || entries.length === 0) return;
    const match = entries.find(
      (e) => !e.is_dir && (e.name === pending || e.path === pending)
    );
    if (match) {
      pendingAutoOpenRef.current = null;
      setActiveMediaPath(match.path);
    }
  }, [entries, loading]);

  useEffect(() => {
    const cachedBms = getCachedBookmarks();
    const initialTargetDir = initialTarget?.path || initialPath;
    if (cachedBms && cachedBms.length > 0) {
      setBookmarks(cachedBms);
      if (initialTargetDir) {
        if (initialTarget?.ts) lastTargetTsRef.current = initialTarget.ts;
        if (initialTarget?.autoOpenMedia) {
          pendingAutoOpenRef.current = initialTarget.autoOpenMedia;
        }
        if (initialTarget?.highlight) {
          setSearch('');
          setTypeFilter('all');
          setHighlightName(initialTarget.highlight);
        }
        if (initialTarget) onTargetConsumed?.();
        loadDir(initialTargetDir);
      } else {
        const homeBm = cachedBms.find((b) => b.label === 'Home');
        loadDir(homeBm ? homeBm.path : cachedBms[0]?.path);
      }
    }
    api
      .getBookmarks()
      .then((bms) => {
        setCachedBookmarks(bms);
        setBookmarks(bms);
        if (cachedBms && cachedBms.length > 0) return;
        const targetDir = initialTarget?.path || initialPath;
        if (targetDir) {
          if (initialTarget?.ts) lastTargetTsRef.current = initialTarget.ts;
          if (initialTarget?.autoOpenMedia) {
            pendingAutoOpenRef.current = initialTarget.autoOpenMedia;
          }
          if (initialTarget?.highlight) {
            setSearch('');
            setTypeFilter('all');
            setHighlightName(initialTarget.highlight);
          }
          if (initialTarget) onTargetConsumed?.();
          loadDir(targetDir);
          return;
        }
        const homeBm = bms.find((b) => b.label === 'Home');
        loadDir(homeBm ? homeBm.path : bms[0]?.path);
      })
      .catch(() => {
        if (!cachedBms || cachedBms.length === 0) {
          loadDir(initialTarget?.path || initialPath || undefined);
        }
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialPath]);

  useEffect(() => {
    if (!initialTarget || initialTarget.ts === lastTargetTsRef.current) return;
    lastTargetTsRef.current = initialTarget.ts;
    if (initialTarget.autoOpenMedia) {
      pendingAutoOpenRef.current = initialTarget.autoOpenMedia;
    }
    if (initialTarget.highlight) {
      setSearch('');
      setTypeFilter('all');
      setHighlightName(initialTarget.highlight);
    }
    onTargetConsumed?.();
    loadDir(initialTarget.path);
  }, [initialTarget, loadDir, onTargetConsumed]);

  useEffect(() => {
    if (!highlightName) return;
    const clearTimer = setTimeout(() => setHighlightName(null), 5000);
    return () => clearTimeout(clearTimer);
  }, [highlightName]);

  const filteredEntries = useMemo(() => {
    const q = search.trim().toLowerCase();
    const list = entries.filter((e) => {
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
      if (sortBy === 'modified') {
        diff = (a.modified || 0) - (b.modified || 0);
      } else if (sortBy === 'size') {
        diff = (a.size || 0) - (b.size || 0);
      } else if (sortBy === 'duration') {
        diff = (a.duration || 0) - (b.duration || 0);
      } else if (sortBy === 'type') {
        diff = extOf(a.name).localeCompare(extOf(b.name), 'pt-BR');
      } else {
        diff = cmpName(a, b);
      }
      return diff !== 0 ? diff * mult : cmpName(a, b);
    });
  }, [entries, search, typeFilter, sortBy, sortDir]);

  useEffect(() => {
    if (!highlightName || loading) return;
    const t = setTimeout(() => {
      const nodes = document.querySelectorAll<HTMLElement>('[data-entry-name]');
      for (const el of nodes) {
        if (el.getAttribute('data-entry-name') === highlightName) {
          el.scrollIntoView({ behavior: 'smooth', block: 'center' });
          break;
        }
      }
    }, 120);
    return () => clearTimeout(t);
  }, [highlightName, loading, filteredEntries, viewMode]);

  const mediaEntries = useMemo(
    () =>
      filteredEntries.filter(
        (e) => !e.is_dir && (e.is_image || e.is_video || e.is_audio)
      ),
    [filteredEntries]
  );

  const audioQueue: AudioQueueItem[] = useMemo(
    () =>
      filteredEntries
        .filter((e) => !e.is_dir && e.is_audio)
        .map((e) => ({
          key: e.path,
          title: e.name,
          subtitle: formatBytes(e.size),
          src: api.downloadUrl(e.path, true),
          downloadUrl: api.downloadUrl(e.path),
          coverUrl: api.audioCoverUrl(e.path, `${e.modified}_${e.size}`),
          metaUrl: api.audioMetaUrl(e.path),
          filePath: e.path,
        })),
    [filteredEntries]
  );

  const activeMediaIndex = useMemo(() => {
    if (!activeMediaPath) return -1;
    return mediaEntries.findIndex((e) => e.path === activeMediaPath);
  }, [activeMediaPath, mediaEntries]);

  const activeMedia = activeMediaIndex >= 0 ? mediaEntries[activeMediaIndex] : null;

  // Pré-carrega e decodifica 2 fotos à frente + 1 atrás para troca instantânea já na 1ª passada
  useEffect(() => {
    if (!activeMedia || !activeMedia.is_image || mediaEntries.length < 2) return;
    const offsets = [1, 2, -1];
    const cache = preloadedImagesRef.current;
    for (const off of offsets) {
      const idx = (activeMediaIndex + off + mediaEntries.length) % mediaEntries.length;
      const n = mediaEntries[idx];
      if (!n || n.path === activeMedia.path || !n.is_image) continue;
      const url = api.downloadUrl(n.path, true, `${n.modified}_${n.size}`);
      if (cache.has(url)) continue;
      const img = new Image();
      img.decoding = 'async';
      img.src = url;
      cache.set(url, img);
      if (typeof img.decode === 'function') {
        img
          .decode()
          .then(() => {
            decodedUrlsRef.current.add(url);
          })
          .catch(() => {});
      } else {
        img.onload = () => {
          decodedUrlsRef.current.add(url);
        };
      }
      while (cache.size > 8) {
        const oldest = cache.keys().next().value;
        if (!oldest) break;
        cache.delete(oldest);
      }
    }
  }, [activeMedia, activeMediaIndex, mediaEntries]);

  useEffect(() => {
    setVideoError(false);
    setAutoCompatTried(false);
    setCompatMode(false);
    setCompatStart(0);
    setPlayerTime(0);
    setVideoInfo(null);
    setVideoSubs([]);
    setImgZoom(false);
    if (activeMedia?.is_image) {
      const url = api.downloadUrl(
        activeMedia.path,
        true,
        `${activeMedia.modified}_${activeMedia.size}`
      );
      setImgLoaded(decodedUrlsRef.current.has(url));
    } else {
      setImgLoaded(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeMediaPath]);

  useEffect(() => {
    if (!activeMedia || !activeMedia.is_video) return;
    let alive = true;
    api
      .getVideoInfo(activeMedia.path)
      .then((info) => {
        if (alive) setVideoInfo(info);
      })
      .catch(() => {});
    api
      .listFileSubtitles(activeMedia.path)
      .then((tracks) => {
        if (alive) setVideoSubs(tracks);
      })
      .catch(() => {
        if (alive) setVideoSubs([]);
      });
    return () => {
      alive = false;
    };
  }, [activeMedia]);

  const toggleViewMode = (mode: 'list' | 'grid') => {
    setViewMode(mode);
    try {
      localStorage.setItem('termux_deck_files_view', mode);
    } catch {
      // ignore
    }
  };

  const markThumbFailed = (path: string) => {
    setFailedThumbs((prev) => (prev[path] ? prev : { ...prev, [path]: true }));
  };

  const goPrev = useCallback(() => {
    if (mediaEntries.length < 2 || activeMediaIndex < 0) return;
    const prevIdx = (activeMediaIndex - 1 + mediaEntries.length) % mediaEntries.length;
    setActiveMediaPath(mediaEntries[prevIdx].path);
  }, [mediaEntries, activeMediaIndex]);

  const goNext = useCallback(() => {
    if (mediaEntries.length < 2 || activeMediaIndex < 0) return;
    const nextIdx = (activeMediaIndex + 1) % mediaEntries.length;
    setActiveMediaPath(mediaEntries[nextIdx].path);
  }, [mediaEntries, activeMediaIndex]);

  // Navegação por teclado (Esc, ←, →, Space, F)
  useEffect(() => {
    if (!activeMedia) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (document.fullscreenElement) {
          return;
        }
        if (imgZoom) {
          setImgZoom(false);
          return;
        }
        setActiveMediaPath(null);
        return;
      }
      if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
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
        if ((activeMedia.is_video || activeMedia.is_audio) && !e.shiftKey) {
          return;
        }
        e.preventDefault();
        if (e.key === 'ArrowLeft') goPrev();
        else goNext();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [activeMedia, goPrev, goNext, imgZoom]);

  // Pré-carrega até 2 imagens adjacentes em cada direção para navegação instantânea
  useEffect(() => {
    if (!activeMedia || mediaEntries.length < 2 || activeMediaIndex < 0) return;
    const offsets = [-2, -1, 1, 2];
    const seen = new Set<string>();
    for (const off of offsets) {
      const idx = (activeMediaIndex + off + mediaEntries.length) % mediaEntries.length;
      const item = mediaEntries[idx];
      if (item && item.is_image && item.path !== activeMedia.path && !seen.has(item.path)) {
        seen.add(item.path);
        const img = new Image();
        img.src = api.downloadUrl(item.path, true);
      }
    }
  }, [activeMedia, mediaEntries, activeMediaIndex]);

  const handleTouchStart = (e: TouchEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement | null)?.closest('[data-deck-player]')) {
      touchStartX.current = null;
      return;
    }
    touchStartX.current = e.touches[0]?.clientX ?? null;
  };

  const handleTouchEnd = (e: TouchEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement | null)?.closest('[data-deck-player]')) {
      touchStartX.current = null;
      return;
    }
    if (touchStartX.current === null || mediaEntries.length < 2) return;
    const endX = e.changedTouches[0]?.clientX ?? touchStartX.current;
    const delta = endX - touchStartX.current;
    touchStartX.current = null;
    if (Math.abs(delta) >= 50) {
      if (delta > 0) goPrev();
      else goNext();
    }
  };

  const homePath = useMemo(
    () => bookmarks.find((b) => b.label === 'Home')?.path || null,
    [bookmarks]
  );

  const breadcrumbs = useMemo(() => {
    if (!currentPath) return [];
    if (homePath && (currentPath === homePath || currentPath.startsWith(`${homePath}/`))) {
      const items: { label: string; path: string }[] = [{ label: '~', path: homePath }];
      const rel = currentPath.slice(homePath.length).replace(/^\/+/, '');
      if (rel) {
        let acc = homePath;
        for (const part of rel.split('/').filter(Boolean)) {
          acc += '/' + part;
          items.push({ label: part, path: acc });
        }
      }
      return items;
    }
    const parts = currentPath.split('/').filter(Boolean);
    const items: { label: string; path: string }[] = [{ label: '/', path: '/' }];
    let acc = '';
    for (const part of parts) {
      acc += '/' + part;
      items.push({ label: part, path: acc });
    }
    return items;
  }, [currentPath, homePath]);

  useEffect(() => {
    if (breadcrumbRef.current && !editingPath) {
      breadcrumbRef.current.scrollLeft = breadcrumbRef.current.scrollWidth;
    }
  }, [currentPath, editingPath]);

  useEffect(() => {
    if (!editingPath) {
      setPathSuggestions([]);
      return;
    }
    const t = setTimeout(() => {
      api
        .suggestDirs(pathInput, 10)
        .then(setPathSuggestions)
        .catch(() => setPathSuggestions([]));
    }, 180);
    return () => clearTimeout(t);
  }, [editingPath, pathInput]);

  const handleCopyPath = async () => {
    if (!currentPath) return;
    const ok = await copyToClipboard(currentPath);
    if (ok) {
      setCopiedPath(true);
      onNotify('ok', 'Caminho copiado!');
      setTimeout(() => setCopiedPath(false), 1800);
    } else {
      onNotify('err', 'Não foi possível copiar o caminho.');
    }
  };

  const startEditPath = () => {
    setPathInput(currentPath || '/');
    setEditingPath(true);
    setTimeout(() => {
      pathInputRef.current?.focus();
      pathInputRef.current?.select();
    }, 0);
  };

  const submitPathJump = (target?: string) => {
    const dest = (target ?? pathInput).trim();
    if (!dest) {
      setEditingPath(false);
      return;
    }
    setEditingPath(false);
    setSearch('');
    loadDir(dest);
  };

  const handleUploadFiles = async (files: FileList | File[]) => {
    const list = Array.from(files);
    if (!list.length || !currentPath) return;
    for (const file of list) {
      setUploadState({ name: file.name, pct: 0 });
      try {
        await api.uploadFileWithProgress(currentPath, file, (pct) => {
          setUploadState({ name: file.name, pct });
        });
        onNotify('ok', `Upload concluído: ${file.name}`);
      } catch (err) {
        handleError(err);
        break;
      }
    }
    setUploadState(null);
    if (fileInputRef.current) fileInputRef.current.value = '';
    loadDir(currentPath);
  };

  const handleDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDragOver(false);
    if (e.dataTransfer.files?.length) {
      handleUploadFiles(e.dataTransfer.files);
    }
  };

  const handleOpenEntry = async (entry: FileEntry) => {
    if (entry.is_dir) {
      loadDir(entry.path);
      setSearch('');
      return;
    }
    if (entry.is_image || entry.is_video || entry.is_audio) {
      setActiveMediaPath(entry.path);
      return;
    }
    if (entry.is_archive && !entry.protected) {
      setExtractTarget(entry);
      setExtractMode('subfolder');
      setExtractPass('');
      return;
    }
    if (entry.editable) {
      try {
        const res = await api.readFileContent(entry.path);
        setEditing({ path: res.path, name: res.name, content: res.content });
      } catch (err) {
        handleError(err);
      }
      return;
    }
    window.open(api.downloadUrl(entry.path), '_blank');
  };

  const handleCreateDir = async (e: FormEvent) => {
    e.preventDefault();
    if (!mkdirName.trim()) return;
    try {
      await api.mkdir(currentPath, mkdirName.trim());
      setMkdirName('');
      setMkdirOpen(false);
      onNotify('ok', 'Pasta criada.');
      invalidateDir(currentPath);
      loadDir(currentPath, undefined, { force: true });
    } catch (err) {
      handleError(err);
    }
  };

  const handleCreateFile = async (e: FormEvent) => {
    e.preventDefault();
    const name = newFileName.trim();
    if (!name || name.includes('/')) return;
    const full = currentPath.endsWith('/') ? `${currentPath}${name}` : `${currentPath}/${name}`;
    try {
      await api.saveFileContent(full, '');
      setNewFileName('');
      setNewFileOpen(false);
      onNotify('ok', 'Arquivo criado.');
      invalidateDir(currentPath);
      loadDir(currentPath, undefined, { force: true });
      setEditing({ path: full, name, content: '' });
    } catch (err) {
      handleError(err);
    }
  };

  const handleMove = async (e: FormEvent) => {
    e.preventDefault();
    if (!moving || !moveDest.trim()) return;
    try {
      await api.moveFile(moving.path, moveDest.trim());
      setMoving(null);
      onNotify('ok', 'Item movido/renomeado.');
      invalidateAllDirs();
      loadDir(currentPath, undefined, { force: true });
    } catch (err) {
      handleError(err);
    }
  };

  const refreshUpscaler = useCallback(async () => {
    try {
      const st = await api.getUpscalerStatus();
      const prev = prevActiveUpscaleRef.current;
      const nowActive = new Set(
        st.jobs.filter((j) => j.status === 'running' || j.status === 'queued').map((j) => j.id)
      );
      const justFinished = st.jobs.some(
        (j) => prev.has(j.id) && j.status === 'done'
      );
      prevActiveUpscaleRef.current = nowActive;
      setUpscaleStatus(st);
      if (justFinished && currentPath) {
        loadDir(currentPath);
      }
    } catch {
      // silent
    }
  }, [currentPath, loadDir]);

  const refreshUpscalePreviews = useCallback(async () => {
    try {
      const list = await api.listUpscalePreviews(undefined, false);
      setUpscalePreviews(list.filter((p) => !p.vault));
    } catch {
      // silent
    }
  }, []);

  useEffect(() => {
    refreshUpscaler();
    refreshUpscalePreviews();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const hasActive = Boolean(
      upscaleStatus?.jobs.some((j) => j.status === 'running' || j.status === 'queued')
    );
    if (!hasActive) return;
    const t = setInterval(refreshUpscaler, 3000);
    return () => clearInterval(t);
  }, [upscaleStatus, refreshUpscaler]);

  useEffect(() => {
    const hasActive = upscalePreviews.some(
      (p) => p.status === 'running' || p.status === 'queued'
    );
    if (!hasActive) return;
    const t = setInterval(refreshUpscalePreviews, 3000);
    return () => clearInterval(t);
  }, [upscalePreviews, refreshUpscalePreviews]);

  const openUpscaleModal = (entry: FileEntry) => {
    setUpscaleInitPreviewId(null);
    setUpscaleSegment(null);
    setUpscaleTarget({ path: entry.path, name: entry.name, size: entry.size });
  };

  const toggleSelectPath = (p: string) => {
    setSelectedPaths((prev) => {
      const next = new Set(prev);
      if (next.has(p)) next.delete(p);
      else next.add(p);
      return next;
    });
  };

  const selectableEntries = useMemo(
    () => filteredEntries.filter((e) => !e.protected),
    [filteredEntries]
  );

  const selectedBytes = useMemo(
    () => entries.filter((e) => selectedPaths.has(e.path)).reduce((a, b) => a + b.size, 0),
    [entries, selectedPaths]
  );

  const loadMoveJobs = useCallback(async () => {
    try {
      const data = await api.listMoveJobs();
      const prevAct = prevMoveActiveRef.current;
      prevMoveActiveRef.current = data.active_count;
      setMoveJobsData(data);
      if (prevAct > 0 && data.active_count === 0) {
        const latest = data.jobs[0];
        if (latest) {
          onNotify(
            latest.pending_conflicts > 0 || latest.error_count > 0 ? 'err' : 'ok',
            `Movimentação concluída: ${latest.moved} movido(s)${
              latest.pending_conflicts > 0 ? ` · ${latest.pending_conflicts} conflito(s) p/ revisar` : ''
            }${latest.error_count > 0 ? ` · ${latest.error_count} erro(s)` : ''}.`
          );
        }
        invalidateAllDirs();
        loadDir(currentPath, undefined, { force: true });
      }
    } catch {
      // ignore transient errors while polling
    }
  }, [currentPath, loadDir, onNotify]);

  useEffect(() => {
    loadMoveJobs();
  }, [loadMoveJobs]);

  useEffect(() => {
    if ((moveJobsData?.active_count || 0) <= 0) return;
    const id = window.setInterval(loadMoveJobs, 1500);
    return () => window.clearInterval(id);
  }, [moveJobsData?.active_count, loadMoveJobs]);

  const loadDupBgScan = useCallback(async () => {
    try {
      const st = await api.getDupBgScan(false);
      setDupBgScan(st);
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    loadDupBgScan();
  }, [loadDupBgScan]);

  useEffect(() => {
    if (dupBgScan?.status !== 'running') return;
    const id = window.setInterval(loadDupBgScan, 2000);
    return () => window.clearInterval(id);
  }, [dupBgScan?.status, loadDupBgScan]);

  const handleBatchMove = async (e: FormEvent) => {
    e.preventDefault();
    if (selectedPaths.size === 0 || !batchMoveDest.trim()) return;
    setBatchBusy(true);
    try {
      const count = selectedPaths.size;
      await api.startMoveJob(Array.from(selectedPaths), batchMoveDest.trim(), batchMovePolicy);
      onNotify(
        'ok',
        `Movendo ${count} item(ns) em segundo plano. Você pode sair desta aba normalmente.`
      );
      setBatchMoveOpen(false);
      setSelectMode(false);
      setSelectedPaths(new Set());
      prevMoveActiveRef.current = Math.max(prevMoveActiveRef.current, 1);
      await loadMoveJobs();
    } catch (err) {
      handleError(err);
    } finally {
      setBatchBusy(false);
    }
  };

  const loadTrashSummary = useCallback(async () => {
    try {
      const [tr, cfg] = await Promise.all([
        api.listTrash(),
        api.getMediaSettings().catch(() => null),
      ]);
      setTrashCount(tr.count);
      setTrashEnabled(tr.enabled);
      setTrashDays(cfg?.trash_retention_days || tr.retention_days || 30);
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    loadTrashSummary();
  }, [loadTrashSummary]);

  const handleBatchDelete = () => {
    if (selectedPaths.size === 0) return;
    setConfirmDelete({
      kind: 'batch',
      paths: Array.from(selectedPaths),
      bytes: selectedBytes,
    });
  };

  const openUpscalePreviewItem = (pv: UpscalePreviewStatus) => {
    if (!pv.source_path) return;
    setUpscaleInitPreviewId(pv.preview_id);
    setUpscaleTarget({
      path: pv.source_path,
      name: pv.source_name || pv.source_path.split('/').pop() || 'vídeo',
      size: pv.src_size_bytes || 0,
    });
  };

  const handleExtract = async (e: FormEvent) => {
    e.preventDefault();
    if (!extractTarget) return;
    setExtracting(true);
    try {
      const res = await api.extractFileArchive(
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
      invalidateAllDirs();
      loadDir(currentPath, undefined, { force: true });
    } catch (err) {
      handleError(err);
    } finally {
      setExtracting(false);
    }
  };

  const handleDelete = (entry: FileEntry) => {
    setConfirmDelete({ kind: 'one', entry });
  };

  const executeConfirmDelete = async (permanent: boolean) => {
    if (!confirmDelete) return;
    setConfirmDeleting(true);
    try {
      if (confirmDelete.kind === 'batch') {
        const res = await api.batchDeleteFiles(confirmDelete.paths, permanent);
        onNotify(
          res.failed > 0 ? 'err' : 'ok',
          `${res.deleted || 0} item(ns) ${
            permanent || !trashEnabled ? 'apagado(s) definitivamente' : 'movido(s) para a Lixeira'
          }${res.failed > 0 ? ` · ${res.failed} falha(s)` : ''}.`
        );
        setSelectMode(false);
        setSelectedPaths(new Set());
        invalidateAllDirs();
      } else {
        const res = await api.deleteFile(confirmDelete.entry.path, permanent);
        onNotify(
          'ok',
          res.trashed
            ? `Movido para a Lixeira: ${confirmDelete.entry.name}`
            : `Excluído permanentemente: ${confirmDelete.entry.name}`
        );
        invalidateDir(currentPath);
      }
      setConfirmDelete(null);
      loadTrashSummary();
      await loadDir(currentPath, undefined, { force: true });
    } catch (err) {
      handleError(err);
    } finally {
      setConfirmDeleting(false);
    }
  };

  const handleSaveEdit = async () => {
    if (!editing) return;
    setSavingEdit(true);
    try {
      await api.saveFileContent(editing.path, editing.content);
      onNotify('ok', `Salvo: ${editing.name}`);
      setEditing(null);
      invalidateDir(currentPath);
      loadDir(currentPath, undefined, { force: true });
    } catch (err) {
      handleError(err);
    } finally {
      setSavingEdit(false);
    }
  };

  const hasAnyVaultDir = useMemo(() => vaultTargets.some((t) => t.is_dir), [vaultTargets]);
  const vaultTargetsBytes = useMemo(
    () => vaultTargets.reduce((acc, t) => acc + (t.size || 0), 0),
    [vaultTargets]
  );

  const openSendToVaultModal = async (items: FileEntry | FileEntry[]) => {
    const list = Array.isArray(items) ? items : [items];
    if (list.length === 0) return;
    setVaultTargets(list);
    setVaultMode('open');
    setVaultSubpath('');
    setVaultDeleteOrig(true);
    setVaultUnlockPw('');
    setVaultUnlockErr('');
    setVaultLoading(true);
    try {
      const st = await api.vaultStatus();
      setVaultStatus(st);
      if (st.unlocked) {
        const dirs = await api.vaultOpenDirs().catch(() => ['']);
        setVaultOpenDirs(dirs);
      }
    } catch (err) {
      handleError(err);
      setVaultTargets([]);
    } finally {
      setVaultLoading(false);
    }
  };

  const handleVaultInlineUnlock = async (e: FormEvent) => {
    e.preventDefault();
    if (!vaultUnlockPw) return;
    setVaultUnlockErr('');
    setVaultUnlockBusy(true);
    try {
      const st = await api.vaultUnlock(vaultUnlockPw);
      setVaultStatus(st);
      setVaultUnlockPw('');
      const dirs = await api.vaultOpenDirs().catch(() => ['']);
      setVaultOpenDirs(dirs);
    } catch (err) {
      setVaultUnlockErr(err instanceof Error ? err.message : 'Senha incorreta.');
    } finally {
      setVaultUnlockBusy(false);
    }
  };

  const handleConfirmSendToVault = async (e: FormEvent) => {
    e.preventDefault();
    if (vaultTargets.length === 0) return;
    const effectiveMode: 'open' | 'encrypted' = hasAnyVaultDir ? 'open' : vaultMode;
    setVaultSendBusy(true);
    try {
      if (vaultTargets.length === 1) {
        const target = vaultTargets[0];
        await api.vaultImportFromServer({
          source_path: target.path,
          target_mode: effectiveMode,
          dest_rel_dir: effectiveMode === 'open' ? vaultSubpath : '',
          delete_original: vaultDeleteOrig,
        });
        onNotify(
          'ok',
          vaultDeleteOrig
            ? `Movido para o Cofre: ${target.name}`
            : `Copiado para o Cofre: ${target.name}`
        );
      } else {
        const res = await api.vaultImportBatch({
          source_paths: vaultTargets.map((t) => t.path),
          target_mode: effectiveMode,
          dest_rel_dir: effectiveMode === 'open' ? vaultSubpath : '',
          delete_original: vaultDeleteOrig,
        });
        const verb = vaultDeleteOrig ? 'movido(s)' : 'copiado(s)';
        if (res.failed > 0) {
          onNotify(
            'err',
            `${res.imported} item(ns) ${verb} para o Cofre, ${res.failed} falhou(aram)${
              res.errors?.[0] ? `: ${res.errors[0]}` : ''
            }.`
          );
        } else {
          onNotify('ok', `${res.imported} item(ns) ${verb} para o Cofre!`);
        }
        setSelectMode(false);
        setSelectedPaths(new Set());
      }
      setVaultTargets([]);
      invalidateAllDirs();
      loadDir(currentPath, undefined, { force: true });
    } catch (err) {
      if (err instanceof ApiError && err.status === 423) {
        setVaultStatus((prev) => (prev ? { ...prev, unlocked: false } : prev));
        setVaultUnlockErr(err.message || 'Cofre trancado.');
      } else {
        handleError(err);
      }
    } finally {
      setVaultSendBusy(false);
    }
  };

  return (
    <div
      className="space-y-4"
      onDragOver={(e) => {
        e.preventDefault();
        setDragOver(true);
      }}
      onDragLeave={() => setDragOver(false)}
      onDrop={handleDrop}
    >
      {/* Bookmarks */}
      <div className="flex flex-wrap items-center gap-1.5">
        {bookmarks.map((bm) => {
          const active = currentPath === bm.path;
          return (
            <button
              key={bm.path}
              type="button"
              onClick={() => {
                setSearch('');
                loadDir(bm.path);
              }}
              className={`rounded-xl border px-3 py-1.5 text-xs font-medium transition ${
                active
                  ? 'bg-emerald-500/15 border-emerald-500/35 text-emerald-300'
                  : 'bg-white/[0.04] border-white/[0.08] text-zinc-300 hover:bg-white/[0.08]'
              }`}
            >
              {bm.label}
            </button>
          );
        })}
      </div>

      {/* Live Upscaler Banner */}
      {(() => {
        const activeJobs = (upscaleStatus?.jobs || []).filter(
          (j) => !j.vault && (j.status === 'running' || j.status === 'queued')
        );
        if (activeJobs.length === 0) return null;
        const main = activeJobs.find((j) => j.status === 'running') || activeJobs[0];
        const queuedCount = activeJobs.filter((j) => j.status === 'queued').length;
        return (
          <div className="glass-card border-violet-500/30 bg-violet-500/[0.07] p-3.5 space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0">
                <Wand2 className="h-4 w-4 text-violet-300 shrink-0" />
                <span className="truncate text-xs font-semibold text-zinc-100">
                  {upscaleStatus?.thermal_paused && !main.assigned_worker_name
                    ? 'Pausado (bateria aquecida)'
                    : main.status === 'running'
                    ? `Upscaling: ${main.source_name}`
                    : main.waiting_worker
                    ? `Aguardando Worker PC: ${main.source_name}`
                    : `Na fila: ${main.source_name}`}
                </span>
                <span className="rounded-md bg-violet-500/20 px-1.5 py-0.5 font-mono text-[10px] text-violet-200 shrink-0">
                  {main.src_res} → {main.dst_res}
                </span>
                {main.assigned_worker_name && (
                  <span className="rounded-md border border-sky-500/35 bg-sky-500/15 px-1.5 py-0.5 text-[10px] font-medium text-sky-200 shrink-0">
                    PC: {main.assigned_worker_name}
                  </span>
                )}
                {queuedCount > (main.status === 'queued' ? 1 : 0) && (
                  <span className="text-[11px] text-zinc-400 shrink-0">
                    +{queuedCount - (main.status === 'queued' ? 1 : 0)} na fila
                  </span>
                )}
              </div>
              <div className="flex items-center gap-2 text-[11px] font-mono text-zinc-300">
                {main.status === 'running' && (
                  <>
                    <span>{main.progress_pct.toFixed(1)}%</span>
                    {main.fps > 0 && <span className="text-zinc-400">{main.fps.toFixed(1)} fps</span>}
                    {main.eta_seconds !== null && (
                      <span className="text-violet-200">ETA {formatUpscaleEta(main.eta_seconds)}</span>
                    )}
                  </>
                )}
                <button
                  type="button"
                  onClick={async () => {
                    try {
                      await api.cancelUpscaleJob(main.id);
                      await refreshUpscaler();
                    } catch (err) {
                      handleError(err);
                    }
                  }}
                  className="rounded-lg border border-red-500/30 bg-red-500/10 px-2 py-0.5 text-[11px] font-sans text-red-300 hover:bg-red-500/20"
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

      {/* Live Upscaler Previews Banner */}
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
          <div className="glass-card border-sky-500/25 bg-sky-500/[0.05] p-3 space-y-2">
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
                  <div className="flex items-center gap-2 text-[11px] font-mono text-zinc-300">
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
                    {mainPv.source_path && (
                      <button
                        type="button"
                        onClick={() => openUpscalePreviewItem(mainPv)}
                        className="rounded-lg border border-sky-500/30 bg-sky-500/10 px-2 py-0.5 text-[11px] font-sans text-sky-200 hover:bg-sky-500/20"
                      >
                        Abrir
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={async () => {
                        try {
                          await api.cancelUpscalePreview(mainPv.preview_id);
                          await refreshUpscalePreviews();
                        } catch (err) {
                          handleError(err);
                        }
                      }}
                      className="rounded-lg border border-red-500/30 bg-red-500/10 px-2 py-0.5 text-[11px] font-sans text-red-300 hover:bg-red-500/20"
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
                    {pv.source_path && (
                      <button
                        type="button"
                        onClick={() => openUpscalePreviewItem(pv)}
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
                          await refreshUpscalePreviews();
                        } catch (err) {
                          handleError(err);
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

      {/* Toolbar */}
      <div className="glass-card p-3 sm:p-4 space-y-3">
        <div className="flex flex-nowrap items-center gap-1.5 sm:gap-2">
          <button
            type="button"
            disabled={!parentPath}
            onClick={() => parentPath && loadDir(parentPath)}
            className="btn-secondary shrink-0 py-1.5 sm:py-2 px-2 sm:px-2.5 text-xs"
            title="Pasta acima"
          >
            <ArrowUp className="h-3.5 w-3.5" />
          </button>

          {editingPath ? (
            <div className="relative flex-1 min-w-0">
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  submitPathJump();
                }}
              >
                <input
                  ref={pathInputRef}
                  className="input-dark py-1.5 px-3 font-mono text-xs"
                  value={pathInput}
                  onChange={(e) => setPathInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Escape') {
                      setEditingPath(false);
                    }
                  }}
                  onBlur={() => setTimeout(() => setEditingPath(false), 180)}
                  placeholder="/caminho/para/pasta"
                />
              </form>
              {pathSuggestions.length > 0 && (
                <div className="absolute left-0 right-0 z-30 mt-1 max-h-48 overflow-y-auto rounded-xl border border-white/[0.1] bg-[#0B0E15]/95 p-1 shadow-xl backdrop-blur-xl">
                  {pathSuggestions.map((dir) => (
                    <button
                      key={dir}
                      type="button"
                      onMouseDown={(ev) => {
                        ev.preventDefault();
                        submitPathJump(dir);
                      }}
                      className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left font-mono text-[11px] text-zinc-200 hover:bg-emerald-500/15 hover:text-emerald-200"
                    >
                      <Folder className="h-3 w-3 shrink-0 text-amber-400" />
                      <span className="truncate">{dir}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          ) : (
            <div
              ref={breadcrumbRef}
              onDoubleClick={startEditPath}
              title="Duplo clique para digitar um caminho"
              className="no-scrollbar flex flex-1 min-w-0 items-center gap-0.5 overflow-x-auto rounded-xl bg-[#0A0C12] border border-white/[0.07] px-2 sm:px-2.5 py-1.5 font-mono text-xs"
            >
              {breadcrumbs.map((b, i) => (
                <div key={b.path} className="flex items-center shrink-0">
                  {i > 0 && (i > 1 || b.label !== '~') && breadcrumbs[0]?.label === '~' && (
                    <ChevronRight className="h-3 w-3 text-zinc-600 mx-0.5" />
                  )}
                  {i > 1 && breadcrumbs[0]?.label !== '~' && (
                    <ChevronRight className="h-3 w-3 text-zinc-600 mx-0.5" />
                  )}
                  <button
                    type="button"
                    onClick={() => loadDir(b.path)}
                    className={`rounded px-1.5 py-0.5 transition ${
                      i === breadcrumbs.length - 1
                        ? 'text-emerald-300 font-medium'
                        : 'text-zinc-400 hover:bg-white/[0.06] hover:text-zinc-100'
                    }`}
                  >
                    {b.label}
                  </button>
                </div>
              ))}
            </div>
          )}

          <button
            type="button"
            onClick={editingPath ? () => submitPathJump() : startEditPath}
            className={`btn-secondary shrink-0 py-1.5 sm:py-2 px-2 sm:px-2.5 text-xs ${
              editingPath ? 'border-emerald-500/35 bg-emerald-500/10 text-emerald-300' : ''
            }`}
            title={editingPath ? 'Ir para o caminho' : 'Digitar / ir para caminho'}
          >
            {editingPath ? <Check className="h-3.5 w-3.5" /> : <Pencil className="h-3.5 w-3.5" />}
          </button>

          <button
            type="button"
            disabled={!currentPath}
            onClick={handleCopyPath}
            className={`btn-secondary shrink-0 py-1.5 sm:py-2 px-2 sm:px-2.5 text-xs ${
              copiedPath ? 'border-emerald-500/35 bg-emerald-500/10 text-emerald-300' : ''
            }`}
            title="Copiar caminho completo"
          >
            {copiedPath ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
          </button>

          <button
            type="button"
            onClick={() => loadDir(currentPath, undefined, { force: true })}
            className="btn-secondary shrink-0 py-1.5 sm:py-2 px-2 sm:px-2.5 text-xs"
            title="Atualizar"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading || revalidating ? 'animate-spin' : ''}`} />
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="relative flex-1 min-w-[160px]">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-zinc-500" />
            <input
              className="input-dark pl-8 py-1.5 text-xs"
              placeholder="Filtrar nesta pasta..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>

          <select
            className="input-dark py-1.5 px-2.5 text-xs w-auto"
            value={typeFilter}
            onChange={(e) => setTypeFilter(e.target.value as typeof typeFilter)}
            title="Filtrar por tipo"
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
              title="Ordenar por"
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
              title={sortDir === 'asc' ? 'Crescente (clique p/ decrescente)' : 'Decrescente (clique p/ crescente)'}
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
              title="Limpar filtros"
            >
              <ArrowUpDown className="h-3 w-3" />
              Limpar ({filteredEntries.length}/{entries.length})
            </button>
          )}

          <div className="flex rounded-xl border border-white/[0.08] bg-white/[0.04] p-0.5">
            <button
              type="button"
              onClick={() => toggleViewMode('list')}
              className={`rounded-lg p-1.5 transition ${
                viewMode === 'list'
                  ? 'bg-emerald-500/20 text-emerald-300'
                  : 'text-zinc-400 hover:text-zinc-100'
              }`}
              title="Visualização em lista"
            >
              <List className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={() => toggleViewMode('grid')}
              className={`rounded-lg p-1.5 transition ${
                viewMode === 'grid'
                  ? 'bg-emerald-500/20 text-emerald-300'
                  : 'text-zinc-400 hover:text-zinc-100'
              }`}
              title="Visualização em grade (galeria)"
            >
              <LayoutGrid className="h-3.5 w-3.5" />
            </button>
          </div>

          <button
            type="button"
            onClick={() => {
              const next = !showHidden;
              setShowHidden(next);
              loadDir(currentPath, next);
            }}
            className={`btn-secondary py-1.5 px-2.5 text-xs ${
              showHidden ? 'border-emerald-500/35 bg-emerald-500/10 text-emerald-300' : ''
            }`}
            title="Mostrar arquivos ocultos"
          >
            {showHidden ? <Eye className="h-3.5 w-3.5" /> : <EyeOff className="h-3.5 w-3.5" />}
          </button>

          <button
            type="button"
            onClick={() => {
              setSelectMode((v) => {
                if (v) setSelectedPaths(new Set());
                return !v;
              });
            }}
            className={`btn-secondary py-1.5 px-2.5 text-xs ${
              selectMode ? 'border-emerald-500/45 bg-emerald-500/15 text-emerald-300' : ''
            }`}
            title="Selecionar vários itens para mover ou apagar em lote"
          >
            <CheckSquare className="h-3.5 w-3.5" />
            <span className="hidden md:inline">Selecionar</span>
          </button>

          <button
            type="button"
            onClick={() => {
              setStorageTab('storage');
              setStorageOpen(true);
            }}
            className="btn-secondary py-1.5 px-2.5 text-xs"
            title="Gerenciador de espaço e arquivos duplicados"
          >
            <HardDrive className="h-3.5 w-3.5" />
            <span className="hidden lg:inline">Espaço</span>
          </button>

          <button
            type="button"
            onClick={() => setTrashOpen(true)}
            className={`btn-secondary py-1.5 px-2.5 text-xs ${
              trashCount > 0 ? 'border-red-500/30 text-red-200' : ''
            }`}
            title={`Lixeira (${trashCount} item(ns) · retenção ${trashDays}d)`}
          >
            <Trash2 className="h-3.5 w-3.5" />
            <span className="hidden lg:inline">Lixeira</span>
            {trashCount > 0 && (
              <span className="rounded-full bg-red-500/25 px-1.5 py-0.5 font-mono text-[10px] leading-none text-red-200">
                {trashCount}
              </span>
            )}
          </button>

          {dupBgScan && dupBgScan.status === 'running' && (
            <button
              type="button"
              onClick={() => {
                setStorageTab('duplicates');
                setStorageOpen(true);
              }}
              className="btn-secondary py-1.5 px-2.5 text-xs border-violet-500/45 bg-violet-500/15 text-violet-200"
              title="Varredura visual de duplicados/cortes em andamento"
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
                  loadMoveJobs();
                  setMoveJobsOpen(true);
                }}
                className={`btn-secondary py-1.5 px-2.5 text-xs ${
                  moveJobsData.active_count > 0
                    ? 'border-sky-500/45 bg-sky-500/15 text-sky-200'
                    : moveJobsData.pending_conflicts_count > 0
                    ? 'border-amber-500/45 bg-amber-500/15 text-amber-200'
                    : ''
                }`}
                title="Movimentações em segundo plano e conflitos para revisar"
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
            onClick={() => setMkdirOpen(true)}
            className="btn-secondary py-1.5 px-3 text-xs"
          >
            <FolderPlus className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">Nova Pasta</span>
          </button>

          <button
            type="button"
            onClick={() => setNewFileOpen(true)}
            className="btn-secondary py-1.5 px-3 text-xs"
          >
            <FilePlus className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">Novo Arquivo</span>
          </button>

          <input
            ref={fileInputRef}
            type="file"
            multiple
            className="hidden"
            onChange={(e) => e.target.files && handleUploadFiles(e.target.files)}
          />
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            className="btn-primary py-1.5 px-3 text-xs"
          >
            <Upload className="h-3.5 w-3.5" />
            Upload
          </button>
        </div>

        {uploadState && (
          <div className="rounded-xl bg-emerald-500/10 border border-emerald-500/25 p-3">
            <div className="flex items-center justify-between text-xs text-emerald-200 mb-1.5">
              <span className="truncate font-medium">Enviando {uploadState.name}...</span>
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
      </div>

      {/* Faixa Continuar Assistindo */}
      {continueItems.length > 0 && (
        <ContinueWatchingStrip
          items={continueItems}
          getThumbUrl={(item) =>
            api.thumbUrl(
              item.path,
              360,
              item.modified ? `${item.modified}_${item.size || 0}` : undefined
            )
          }
          onOpen={(item) => {
            if (item.parent === currentPath) {
              const found = entries.find((e) => e.path === item.path);
              if (found) {
                setActiveMediaPath(found.path);
                return;
              }
            }
            pendingAutoOpenRef.current = item.name;
            loadDir(item.parent);
          }}
          onMarkWatched={async (item) => {
            setContinueItems((prev) => prev.filter((x) => x.path !== item.path));
            setEntries((prev) =>
              prev.map((x) =>
                x.path === item.path
                  ? { ...x, watched: true, watch_position: 0, watch_percent: 100 }
                  : x
              )
            );
            try {
              await api.saveWatchProgress({ path: item.path, watched: true });
            } catch (err) {
              handleError(err);
            }
          }}
          onRemove={async (item) => {
            setContinueItems((prev) => prev.filter((x) => x.path !== item.path));
            try {
              await api.deleteWatchProgress(item.path);
            } catch (err) {
              handleError(err);
            }
          }}
        />
      )}

      {/* Lista ou Grade de arquivos */}
      <div
        className={`glass-card overflow-hidden transition ${
          dragOver ? 'ring-2 ring-emerald-400 bg-emerald-500/5' : ''
        }`}
      >
        {viewMode === 'grid' ? (
          <div className="p-3 sm:p-4">
            {filteredEntries.length === 0 ? (
              <div className="py-12 text-center text-xs text-zinc-500">
                {loading
                  ? 'Carregando pasta...'
                  : dragOver
                  ? 'Solte os arquivos aqui para fazer upload!'
                  : 'Pasta vazia.'}
              </div>
            ) : (
              <div className={getGridClasses(gridPrefs)}>
                {filteredEntries.map((entry) => {
                  const hasThumb =
                    !entry.is_dir &&
                    (entry.is_image || entry.is_video) &&
                    !failedThumbs[entry.path];
                  const isSel = selectedPaths.has(entry.path);
                  const isHl = Boolean(highlightName && entry.name === highlightName);
                  const entrySig = `${entry.modified}_${entry.size}`;
                  const entryVrBadge = entry.is_video
                    ? vrBadgeLabel(detectVrFromTitle(entry.name))
                    : null;
                  return (
                    <div
                      key={entry.path}
                      data-entry-name={entry.name}
                      className={`cv-card group relative flex flex-col overflow-hidden rounded-xl border transition ${
                        isHl
                          ? 'border-emerald-400 bg-emerald-500/15 ring-2 ring-emerald-400/80 shadow-lg shadow-emerald-500/20'
                          : isSel
                          ? 'border-emerald-400/70 bg-emerald-500/12 ring-1 ring-emerald-400/40'
                          : 'border-white/[0.07] bg-white/[0.03] hover:border-emerald-500/35 hover:bg-white/[0.06]'
                      }`}
                    >
                      {selectMode && !entry.protected && (
                        <button
                          type="button"
                          onClick={(ev) => {
                            ev.stopPropagation();
                            toggleSelectPath(entry.path);
                          }}
                          className={`absolute top-2 left-2 z-20 flex h-6 w-6 items-center justify-center rounded-md border transition ${
                            isSel
                              ? 'border-emerald-400 bg-emerald-500 text-zinc-950'
                              : 'border-white/40 bg-black/65 text-transparent'
                          }`}
                          aria-label="Selecionar item"
                        >
                          <Check className="h-3.5 w-3.5" />
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() =>
                          selectMode && !entry.protected
                            ? toggleSelectPath(entry.path)
                            : handleOpenEntry(entry)
                        }
                        className="media-frame-outline relative aspect-[4/3] w-full overflow-hidden bg-[#0A0C12] flex items-center justify-center"
                      >
                        {!entry.is_dir && entry.is_video ? (
                          <VideoHoverThumb
                            posterUrl={api.thumbUrl(entry.path, 480, entrySig)}
                            previewUrl={api.videoPreviewUrl(entry.path, entrySig)}
                            alt={entry.name}
                            fallback={<EntryIcon entry={entry} />}
                            sizeLabel={formatBytes(entry.size)}
                            durationLabel={formatVideoDuration(entry.duration)}
                            vrBadge={entryVrBadge}
                            watchPercent={entry.watch_percent}
                            watched={entry.watched}
                          />
                        ) : hasThumb ? (
                          <>
                            <img
                              src={api.thumbUrl(entry.path, 480, entrySig)}
                              alt={entry.name}
                              loading="lazy"
                              decoding="async"
                              onError={() => markThumbFailed(entry.path)}
                              className="h-full w-full object-cover transition duration-300 group-hover:scale-105"
                            />
                            <span className="absolute bottom-1.5 right-1.5 rounded-md bg-black/65 px-1.5 py-0.5 font-mono text-[10px] text-white backdrop-blur-sm">
                              {formatBytes(entry.size)}
                            </span>
                          </>
                        ) : (
                          <>
                            <div className="scale-150">
                              <EntryIcon entry={entry} />
                            </div>
                            {!entry.is_dir && (
                              <span className="absolute bottom-1.5 right-1.5 rounded-md bg-black/65 px-1.5 py-0.5 font-mono text-[10px] text-white backdrop-blur-sm">
                                {formatBytes(entry.size)}
                              </span>
                            )}
                          </>
                        )}
                      </button>

                      <div className="flex flex-col">
                        <button
                          type="button"
                          onClick={() => handleOpenEntry(entry)}
                          className="w-full truncate px-2.5 pt-2 pb-1 text-left text-[11px] font-medium text-zinc-200 group-hover:text-emerald-300"
                          title={entry.name}
                        >
                          {entry.name}
                        </button>
                        <div className="flex items-center justify-end gap-0.5 border-t border-white/[0.05] px-1.5 py-1">
                          {!entry.is_dir && entry.is_video && (
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                handleToggleWatched(entry);
                              }}
                              className={`rounded-md p-1 transition ${
                                entry.watched
                                  ? 'text-emerald-400 bg-emerald-500/15 hover:bg-emerald-500/25'
                                  : 'text-zinc-400 hover:bg-emerald-500/15 hover:text-emerald-300'
                              }`}
                              title={entry.watched ? 'Desmarcar como visto' : 'Marcar como visto'}
                            >
                              <CheckCircle2 className="h-3.5 w-3.5" />
                            </button>
                          )}
                          {!entry.is_dir && (entry.is_video || entry.is_image || entry.is_audio) && (
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                setMetadataTarget({ path: entry.path, name: entry.name });
                              }}
                              className="rounded-md p-1 text-sky-300 hover:bg-sky-500/15"
                              title="Ver metadados"
                            >
                              <Info className="h-3.5 w-3.5" />
                            </button>
                          )}
                          {!entry.is_dir && (
                            <a
                              href={api.downloadUrl(entry.path)}
                              onClick={(e) => e.stopPropagation()}
                              className="rounded-md p-1 text-zinc-400 hover:bg-white/[0.08] hover:text-zinc-100"
                              title="Download"
                            >
                              <Download className="h-3.5 w-3.5" />
                            </a>
                          )}
                          {entry.is_dir && !entry.protected && (
                            <a
                              href={api.downloadArchiveUrl(entry.path)}
                              onClick={(e) => e.stopPropagation()}
                              className="rounded-md p-1 text-zinc-400 hover:bg-white/[0.08] hover:text-zinc-100"
                              title="Baixar pasta (.zip)"
                            >
                              <Download className="h-3.5 w-3.5" />
                            </a>
                          )}
                          {!entry.protected && entry.is_dir && (
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                setCompressTarget({
                                  paths: [entry.path],
                                  defaultName: entry.name,
                                  destDir: currentPath,
                                });
                              }}
                              className="rounded-md p-1 text-orange-300 hover:bg-orange-500/15"
                              title="Compactar pasta (.zip / .7z / .tar.gz)"
                            >
                              <Archive className="h-3.5 w-3.5" />
                            </button>
                          )}
                          {!entry.protected ? (
                            <>
                              {!entry.is_dir && entry.is_video && (
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    openUpscaleModal(entry);
                                  }}
                                  className="rounded-md p-1 text-violet-300 hover:bg-violet-500/15"
                                  title="Upscale HD+ / 4K em segundo plano"
                                >
                                  <Wand2 className="h-3.5 w-3.5" />
                                </button>
                              )}
                              {!entry.is_dir && entry.is_image && (
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    setImgUpscaleTarget({
                                      path: entry.path,
                                      name: entry.name,
                                      size: entry.size,
                                    });
                                  }}
                                  className="rounded-md p-1 text-sky-300 hover:bg-sky-500/15"
                                  title="Ampliar imagem (IA Neural / 2× / 4×)"
                                >
                                  <Wand2 className="h-3.5 w-3.5" />
                                </button>
                              )}
                              {!entry.is_dir && entry.is_archive && (
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    setExtractTarget(entry);
                                    setExtractMode('subfolder');
                                    setExtractPass('');
                                  }}
                                  className="rounded-md p-1 text-orange-300 hover:bg-orange-500/15"
                                  title="Extrair arquivo compactado"
                                >
                                  <Archive className="h-3.5 w-3.5" />
                                </button>
                              )}
                              {canVault && (
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    openSendToVaultModal(entry);
                                  }}
                                  className="rounded-md p-1 text-amber-300 hover:bg-amber-500/15"
                                  title="Enviar para o Cofre Seguro"
                                >
                                  <Lock className="h-3.5 w-3.5" />
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setMoving(entry);
                                  setMoveDest(entry.path);
                                }}
                                className="rounded-md p-1 text-zinc-400 hover:bg-white/[0.08] hover:text-zinc-100"
                                title="Renomear / Mover"
                              >
                                <FolderInput className="h-3.5 w-3.5" />
                              </button>
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  handleDelete(entry);
                                }}
                                className="rounded-md p-1 text-zinc-400 hover:bg-red-500/15 hover:text-red-300"
                                title="Excluir"
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </button>
                            </>
                          ) : (
                            <span className="px-1 text-[10px] text-zinc-500">Protegido</span>
                          )}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-white/[0.07] bg-white/[0.02] text-[11px] uppercase tracking-wider text-zinc-500">
              <tr>
                {selectMode && <th className="pl-4 pr-1 py-3 w-8" />}
                <th className="px-4 py-3 font-medium">Nome</th>
                <th className="hidden sm:table-cell px-4 py-3 font-medium w-36">Tamanho</th>
                <th className="hidden md:table-cell px-4 py-3 font-medium w-36">Modificado</th>
                <th className="px-4 py-3 font-medium text-right w-44">Ações</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-white/[0.05]">
              {filteredEntries.map((entry) => {
                const isSel = selectedPaths.has(entry.path);
                const isHl = Boolean(highlightName && entry.name === highlightName);
                return (
                <tr
                  key={entry.path}
                  data-entry-name={entry.name}
                  className={`cv-row transition ${
                    isHl
                      ? 'bg-emerald-500/15 ring-1 ring-inset ring-emerald-400/80'
                      : isSel
                      ? 'bg-emerald-500/10'
                      : 'hover:bg-white/[0.03]'
                  }`}
                >
                  {selectMode && (
                    <td className="pl-4 pr-1 py-2.5">
                      {!entry.protected && (
                        <input
                          type="checkbox"
                          checked={isSel}
                          onChange={() => toggleSelectPath(entry.path)}
                          className="accent-emerald-400 cursor-pointer"
                        />
                      )}
                    </td>
                  )}
                  <td className="px-4 py-2.5">
                    <button
                      type="button"
                      onClick={() =>
                        selectMode && !entry.protected
                          ? toggleSelectPath(entry.path)
                          : handleOpenEntry(entry)
                      }
                      className="flex items-center gap-2.5 text-left min-w-0 max-w-[440px] group"
                    >
                      {!entry.is_dir && (entry.is_image || entry.is_video) && !failedThumbs[entry.path] ? (
                        <img
                          src={api.thumbUrl(entry.path, 240, `${entry.modified}_${entry.size}`)}
                          alt=""
                          loading="lazy"
                          decoding="async"
                          onError={() => markThumbFailed(entry.path)}
                          className={`${entry.is_video ? 'h-7 w-10' : 'h-7 w-7'} rounded-md object-cover shrink-0 border border-white/[0.08] bg-[#0A0C12]`}
                        />
                      ) : (
                        <EntryIcon entry={entry} />
                      )}
                      <span className="truncate text-[13px] text-zinc-200 group-hover:text-emerald-300">
                        {entry.name}
                      </span>
                      {!entry.is_dir && entry.is_video && entry.watched && (
                        <span className="shrink-0 inline-flex items-center gap-0.5 rounded-md border border-emerald-500/30 bg-emerald-500/15 px-1.5 py-0.5 text-[9.5px] font-semibold text-emerald-300">
                          <Check className="h-2.5 w-2.5" />
                          Visto
                        </span>
                      )}
                      {!entry.is_dir &&
                        entry.is_video &&
                        !entry.watched &&
                        typeof entry.watch_percent === 'number' &&
                        entry.watch_percent >= 2 && (
                          <span className="shrink-0 rounded-md border border-sky-500/30 bg-sky-500/15 px-1.5 py-0.5 font-mono text-[9.5px] text-sky-300">
                            {Math.round(entry.watch_percent)}%
                          </span>
                        )}
                    </button>
                  </td>
                  <td className="hidden sm:table-cell px-4 py-2.5 font-mono text-zinc-400">
                    {entry.is_dir
                      ? '—'
                      : `${formatBytes(entry.size)}${
                          entry.is_video && entry.duration
                            ? ` · ${formatVideoDuration(entry.duration)}`
                            : ''
                        }`}
                  </td>
                  <td className="hidden md:table-cell px-4 py-2.5 text-zinc-500">
                    {formatDate(entry.modified)}
                  </td>
                  <td className="px-4 py-2.5">
                    <div className="flex items-center justify-end gap-1">
                      {!entry.is_dir && entry.is_video && (
                        <button
                          type="button"
                          onClick={() => handleToggleWatched(entry)}
                          className={`rounded-lg p-1.5 transition ${
                            entry.watched
                              ? 'text-emerald-400 bg-emerald-500/15 hover:bg-emerald-500/25'
                              : 'text-zinc-400 hover:bg-emerald-500/15 hover:text-emerald-300'
                          }`}
                          title={entry.watched ? 'Desmarcar como visto' : 'Marcar como visto'}
                        >
                          <CheckCircle2 className="h-3.5 w-3.5" />
                        </button>
                      )}
                      {!entry.is_dir && (entry.is_video || entry.is_image || entry.is_audio) && (
                        <button
                          type="button"
                          onClick={() => setMetadataTarget({ path: entry.path, name: entry.name })}
                          className="rounded-lg p-1.5 text-sky-300 hover:bg-sky-500/15"
                          title="Ver metadados"
                        >
                          <Info className="h-3.5 w-3.5" />
                        </button>
                      )}
                      {!entry.is_dir && (
                        <a
                          href={api.downloadUrl(entry.path)}
                          className="rounded-lg p-1.5 text-zinc-400 hover:bg-white/[0.08] hover:text-zinc-100"
                          title="Download"
                        >
                          <Download className="h-3.5 w-3.5" />
                        </a>
                      )}
                      {entry.is_dir && !entry.protected && (
                        <>
                          <a
                            href={api.downloadArchiveUrl(entry.path)}
                            className="rounded-lg p-1.5 text-zinc-400 hover:bg-white/[0.08] hover:text-zinc-100"
                            title="Baixar pasta (.zip)"
                          >
                            <Download className="h-3.5 w-3.5" />
                          </a>
                          <button
                            type="button"
                            onClick={() =>
                              setCompressTarget({
                                paths: [entry.path],
                                defaultName: entry.name,
                                destDir: currentPath,
                              })
                            }
                            className="rounded-lg p-1.5 text-orange-300 hover:bg-orange-500/15"
                            title="Compactar pasta (.zip / .7z / .tar.gz)"
                          >
                            <Archive className="h-3.5 w-3.5" />
                          </button>
                        </>
                      )}
                      {!entry.protected && (
                        <>
                          {!entry.is_dir && entry.is_video && (
                            <button
                              type="button"
                              onClick={() => openUpscaleModal(entry)}
                              className="rounded-lg p-1.5 text-violet-300 hover:bg-violet-500/15"
                              title="Upscale HD+ / 4K em segundo plano"
                            >
                              <Wand2 className="h-3.5 w-3.5" />
                            </button>
                          )}
                          {!entry.is_dir && entry.is_image && (
                            <button
                              type="button"
                              onClick={() =>
                                setImgUpscaleTarget({
                                  path: entry.path,
                                  name: entry.name,
                                  size: entry.size,
                                })
                              }
                              className="rounded-lg p-1.5 text-sky-300 hover:bg-sky-500/15"
                              title="Ampliar imagem (IA Neural / 2× / 4×)"
                            >
                              <Wand2 className="h-3.5 w-3.5" />
                            </button>
                          )}
                          {!entry.is_dir && entry.is_archive && (
                            <button
                              type="button"
                              onClick={() => {
                                setExtractTarget(entry);
                                setExtractMode('subfolder');
                                setExtractPass('');
                              }}
                              className="rounded-lg p-1.5 text-orange-300 hover:bg-orange-500/15"
                              title="Extrair arquivo compactado"
                            >
                              <Archive className="h-3.5 w-3.5" />
                            </button>
                          )}
                          {canVault && (
                            <button
                              type="button"
                              onClick={() => openSendToVaultModal(entry)}
                              className="rounded-lg p-1.5 text-amber-300 hover:bg-amber-500/15"
                              title="Enviar para o Cofre Seguro"
                            >
                              <Lock className="h-3.5 w-3.5" />
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => {
                              setMoving(entry);
                              setMoveDest(entry.path);
                            }}
                            className="rounded-lg p-1.5 text-zinc-400 hover:bg-white/[0.08] hover:text-zinc-100"
                            title="Renomear / Mover"
                          >
                            <FolderInput className="h-3.5 w-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => handleDelete(entry)}
                            className="rounded-lg p-1.5 text-zinc-400 hover:bg-red-500/15 hover:text-red-300"
                            title="Excluir"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </>
                      )}
                    </div>
                  </td>
                </tr>
                );
              })}
              {filteredEntries.length === 0 && (
                <tr>
                  <td colSpan={selectMode ? 5 : 4} className="px-4 py-12 text-center text-zinc-500">
                    {loading
                      ? 'Carregando pasta...'
                      : dragOver
                      ? 'Solte os arquivos aqui para fazer upload!'
                      : 'Pasta vazia.'}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
        )}
      </div>

      {/* Modal Nova Pasta */}
      {mkdirOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm p-4">
          <form onSubmit={handleCreateDir} className="glass-card w-full max-w-sm p-5 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold text-zinc-100">Nova Pasta</h3>
              <button type="button" onClick={() => setMkdirOpen(false)} className="text-zinc-400 hover:text-zinc-100">
                <X className="h-4 w-4" />
              </button>
            </div>
            <input
              autoFocus
              className="input-dark"
              placeholder="Nome da pasta"
              value={mkdirName}
              onChange={(e) => setMkdirName(e.target.value)}
            />
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setMkdirOpen(false)} className="btn-secondary text-xs">
                Cancelar
              </button>
              <button type="submit" className="btn-primary text-xs">
                Criar
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Modal Novo Arquivo */}
      {newFileOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm p-4">
          <form onSubmit={handleCreateFile} className="glass-card w-full max-w-sm p-5 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold text-zinc-100">Novo Arquivo</h3>
              <button type="button" onClick={() => setNewFileOpen(false)} className="text-zinc-400 hover:text-zinc-100">
                <X className="h-4 w-4" />
              </button>
            </div>
            <input
              autoFocus
              className="input-dark font-mono text-xs"
              placeholder="exemplo.txt"
              value={newFileName}
              onChange={(e) => setNewFileName(e.target.value)}
            />
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setNewFileOpen(false)} className="btn-secondary text-xs">
                Cancelar
              </button>
              <button type="submit" className="btn-primary text-xs">
                Criar e Editar
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Modal Mover / Renomear */}
      {moving && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm p-4">
          <form onSubmit={handleMove} className="glass-card w-full max-w-lg p-5 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold text-zinc-100">
                Renomear / Mover: {moving.name}
              </h3>
              <button type="button" onClick={() => setMoving(null)} className="text-zinc-400 hover:text-zinc-100">
                <X className="h-4 w-4" />
              </button>
            </div>
            <div>
              <label className="mb-1 block text-xs text-zinc-400">
                Caminho completo de destino (ou pasta existente)
              </label>
              <input
                autoFocus
                className="input-dark font-mono text-xs"
                value={moveDest}
                onChange={(e) => setMoveDest(e.target.value)}
              />
            </div>
            <div className="flex flex-wrap gap-1.5">
              {bookmarks
                .filter((b) => ['Filmes', 'Séries', 'Mídia', 'Downloads'].includes(b.label))
                .map((b) => (
                  <button
                    key={b.path}
                    type="button"
                    onClick={() => setMoveDest(`${b.path}/${moving.name}`)}
                    className="rounded-lg border border-white/[0.08] bg-white/[0.04] px-2.5 py-1 text-[11px] text-zinc-300 hover:bg-white/[0.09]"
                  >
                    → {b.label}
                  </button>
                ))}
            </div>
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setMoving(null)} className="btn-secondary text-xs">
                Cancelar
              </button>
              <button type="submit" className="btn-primary text-xs">
                Confirmar
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Modal Upscaling HD+ / 4K */}
      <UpscaleModal
        open={Boolean(upscaleTarget)}
        source="files"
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
          refreshUpscalePreviews();
        }}
        onEnqueued={() => refreshUpscaler()}
        onPreviewChanged={() => refreshUpscalePreviews()}
        onPreviewSaved={() => loadDir(currentPath)}
        onNotify={onNotify}
        onError={handleError}
      />

      {/* Modal Ampliação de Imagens (IA Neural / 2× / 4×) */}
      <ImageUpscaleModal
        open={Boolean(imgUpscaleTarget)}
        source="files"
        filePath={imgUpscaleTarget?.path || ''}
        fileName={imgUpscaleTarget?.name || ''}
        fileSize={imgUpscaleTarget?.size || 0}
        onClose={() => setImgUpscaleTarget(null)}
        onApplied={() => currentPath && loadDir(currentPath)}
        onNotify={onNotify}
        onError={handleError}
      />

      {/* Modal Compactar (.zip / .7z / .tar.gz) */}
      <CompressModal
        open={Boolean(compressTarget)}
        source="files"
        paths={compressTarget?.paths || []}
        defaultName={compressTarget?.defaultName || 'arquivo'}
        destinationDir={compressTarget?.destDir}
        onClose={() => setCompressTarget(null)}
        onSuccess={(res) => {
          onNotify('ok', `Criado '${res.name}' (${formatBytes(res.size)} · ${res.files_count} arq.).`);
          setSelectMode(false);
          setSelectedPaths(new Set());
          if (currentPath) loadDir(currentPath);
        }}
        onError={handleError}
      />

      {/* Barra Flutuante de Ações em Lote */}
      {selectMode && (
        <div className="fixed bottom-20 md:bottom-5 left-1/2 md:left-[calc(50%+7.5rem)] z-[45] w-[calc(100%-1.5rem)] max-w-xl -translate-x-1/2 glass-card border-emerald-500/40 backdrop-blur-2xl px-3.5 py-2.5 shadow-2xl flex flex-wrap items-center justify-between gap-2 text-xs">
          <div className="flex items-center gap-2 min-w-0">
            <span className="font-semibold text-emerald-300 shrink-0">
              {selectedPaths.size} selecionado(s)
            </span>
            {selectedPaths.size > 0 && (
              <span className="font-mono text-[11px] text-zinc-400 truncate">
                {formatBytes(selectedBytes)}
              </span>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={() => {
                if (selectedPaths.size === selectableEntries.length) {
                  setSelectedPaths(new Set());
                } else {
                  setSelectedPaths(new Set(selectableEntries.map((e) => e.path)));
                }
              }}
              className="btn-secondary py-1 px-2 text-[11px]"
            >
              {selectedPaths.size === selectableEntries.length && selectableEntries.length > 0
                ? 'Nenhum'
                : 'Todos'}
            </button>
            <button
              type="button"
              disabled={selectedPaths.size === 0 || batchBusy || batchDownloading}
              onClick={async () => {
                setBatchDownloading(true);
                try {
                  const res = await api.prepareBatchDownload(Array.from(selectedPaths));
                  const a = document.createElement('a');
                  a.href = api.batchDownloadUrl(res.token);
                  a.download = res.filename;
                  document.body.appendChild(a);
                  a.click();
                  a.remove();
                  onNotify('ok', `Preparando download: ${res.filename}`);
                } catch (e) {
                  handleError(e);
                } finally {
                  setBatchDownloading(false);
                }
              }}
              className="btn-secondary py-1 px-2.5 text-[11px] text-emerald-200 border-emerald-500/35"
              title="Baixar itens selecionados em um .zip"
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
              disabled={selectedPaths.size === 0 || batchBusy}
              onClick={() => {
                const chosen = Array.from(selectedPaths);
                const firstEntry = entries.find((e) => e.path === chosen[0]);
                const defName =
                  chosen.length === 1 && firstEntry
                    ? firstEntry.is_dir
                      ? firstEntry.name
                      : firstEntry.name.replace(/\.[^.]+$/, '')
                    : `arquivos_${chosen.length}`;
                setCompressTarget({
                  paths: chosen,
                  defaultName: defName,
                  destDir: currentPath,
                });
              }}
              className="btn-secondary py-1 px-2.5 text-[11px] text-orange-200 border-orange-500/35"
              title="Compactar selecionados em .zip / .7z / .tar.gz"
            >
              <Archive className="h-3.5 w-3.5" /> Compactar
            </button>
            <button
              type="button"
              disabled={selectedPaths.size === 0 || batchBusy}
              onClick={() => {
                setBatchMoveDest(currentPath);
                setBatchMoveOpen(true);
              }}
              className="btn-secondary py-1 px-2.5 text-[11px] text-sky-200 border-sky-500/35"
            >
              <FolderInput className="h-3.5 w-3.5" /> Mover
            </button>
            {canVault && (
              <button
                type="button"
                disabled={selectedPaths.size === 0 || batchBusy}
                onClick={() => {
                  const chosen = entries.filter((e) => selectedPaths.has(e.path));
                  openSendToVaultModal(chosen);
                }}
                className="btn-secondary py-1 px-2.5 text-[11px] text-amber-200 border-amber-500/35 hover:bg-amber-500/15"
                title="Enviar itens selecionados para o Cofre Seguro"
              >
                <Lock className="h-3.5 w-3.5" /> Cofre
              </button>
            )}
            <button
              type="button"
              disabled={selectedPaths.size === 0 || batchBusy}
              onClick={handleBatchDelete}
              className="btn-danger py-1 px-2.5 text-[11px]"
            >
              <Trash2 className="h-3.5 w-3.5" /> Apagar
            </button>
            <button
              type="button"
              onClick={() => {
                setSelectMode(false);
                setSelectedPaths(new Set());
              }}
              className="rounded-lg p-1 text-zinc-400 hover:bg-white/[0.08] hover:text-zinc-100"
              title="Cancelar seleção"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>
      )}

      {/* Modal Mover em Lote */}
      {batchMoveOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm p-4"
          onClick={() => !batchBusy && setBatchMoveOpen(false)}
        >
          <form
            onSubmit={handleBatchMove}
            onClick={(e) => e.stopPropagation()}
            className="glass-card w-full max-w-md p-5 space-y-4"
          >
            <h3 className="text-sm font-semibold text-zinc-100">
              Mover {selectedPaths.size} item(ns) para...
            </h3>
            <input
              autoFocus
              className="input-dark font-mono text-xs"
              value={batchMoveDest}
              onChange={(e) => setBatchMoveDest(e.target.value)}
              placeholder="/caminho/da/pasta-destino"
            />
            {bookmarks.length > 0 && (
              <div className="flex flex-wrap gap-1.5">
                {bookmarks.map((bm) => (
                  <button
                    key={bm.path}
                    type="button"
                    onClick={() => setBatchMoveDest(bm.path)}
                    className="rounded-lg border border-white/[0.08] bg-white/[0.04] px-2 py-1 text-[11px] text-zinc-300 hover:bg-white/[0.08]"
                  >
                    {bm.label}
                  </button>
                ))}
              </div>
            )}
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
              <button type="submit" disabled={batchBusy || !batchMoveDest.trim()} className="btn-primary text-xs">
                {batchBusy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : 'Mover em 2º plano'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Modal Movimentações & Conflitos */}
      <MoveJobsModal
        open={moveJobsOpen}
        source="files"
        jobsData={moveJobsData}
        onRefresh={loadMoveJobs}
        onChanged={() => {
          invalidateAllDirs();
          loadDir(currentPath, undefined, { force: true });
        }}
        onClose={() => setMoveJobsOpen(false)}
        onNotify={onNotify}
        onError={handleError}
      />

      {/* Modal Lixeira */}
      <TrashModal
        open={trashOpen}
        source="files"
        onClose={() => setTrashOpen(false)}
        onCountChange={setTrashCount}
        onChanged={() => {
          invalidateAllDirs();
          loadDir(currentPath, undefined, { force: true });
        }}
        onNotify={onNotify}
        onError={handleError}
      />

      {/* Modal Confirmação de Exclusão */}
      <ConfirmModal
        open={Boolean(confirmDelete)}
        variant="danger"
        title={
          confirmDelete?.kind === 'batch'
            ? trashEnabled
              ? `Remover ${confirmDelete.paths.length} item(ns)?`
              : `Apagar ${confirmDelete.paths.length} item(ns)?`
            : confirmDelete?.entry.is_dir
            ? 'Excluir pasta?'
            : 'Excluir arquivo?'
        }
        description={
          trashEnabled
            ? 'Os itens irão para a Lixeira e poderão ser restaurados antes da expiração.'
            : 'A Lixeira está desativada. A exclusão será permanente.'
        }
        details={
          confirmDelete?.kind === 'batch'
            ? [
                { label: 'Quantidade', value: `${confirmDelete.paths.length} item(ns)` },
                { label: 'Tamanho total', value: formatBytes(confirmDelete.bytes) },
              ]
            : confirmDelete?.kind === 'one'
            ? [
                { label: 'Nome', value: confirmDelete.entry.name },
                {
                  label: 'Tipo',
                  value: confirmDelete.entry.is_dir ? 'Pasta (com conteúdo)' : formatBytes(confirmDelete.entry.size),
                },
                { label: 'Caminho', value: confirmDelete.entry.path },
              ]
            : []
        }
        showPermanentOption={trashEnabled}
        defaultPermanent={!trashEnabled}
        trashDays={trashDays}
        confirmLabel={trashEnabled ? 'Mover para a Lixeira' : 'Excluir agora'}
        loading={confirmDeleting}
        onConfirm={({ permanent }) => executeConfirmDelete(permanent)}
        onCancel={() => !confirmDeleting && setConfirmDelete(null)}
      />

      {/* Modal Metadados */}
      <MediaMetadataModal
        open={Boolean(metadataTarget)}
        source="files"
        filePath={metadataTarget?.path || ''}
        fileName={metadataTarget?.name || ''}
        onClose={() => setMetadataTarget(null)}
        onError={handleError}
      />

      {/* Modal Gerenciador de Espaço & Duplicados */}
      <StorageManagerModal
        open={storageOpen}
        currentPath={currentPath}
        initialTab={storageTab}
        onClose={() => setStorageOpen(false)}
        onNavigateFolder={(p) => loadDir(p)}
        onChanged={() => currentPath && loadDir(currentPath)}
        onNotify={onNotify}
        onError={handleError}
      />

      {/* Modal Extrair Arquivo Compactado */}
      <ExtractArchiveModal
        open={Boolean(extractTarget)}
        title={`Extrair: ${extractTarget?.name || ''}`}
        mode={extractMode}
        password={extractPass}
        extracting={extracting}
        hint="Protegido contra Zip Slip, symlinks maliciosos e arquivos-bomba. Suporta .zip, .rar, .7z e .tar.*."
        onModeChange={setExtractMode}
        onPasswordChange={setExtractPass}
        onSubmit={handleExtract}
        onClose={() => setExtractTarget(null)}
      />

      {/* Modal Enviar para o Cofre Seguro */}
      {vaultTargets.length > 0 && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-sm p-4">
          <div className="glass-card w-full max-w-md p-5 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="flex items-center gap-2 text-sm font-semibold text-zinc-100">
                <Lock className="h-4 w-4 text-amber-300" />
                {vaultTargets.length > 1
                  ? `Enviar ${vaultTargets.length} itens para o Cofre`
                  : 'Enviar para o Cofre Seguro'}
              </h3>
              <button
                type="button"
                onClick={() => setVaultTargets([])}
                className="text-zinc-400 hover:text-zinc-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {vaultTargets.length === 1 ? (
              <div className="rounded-xl bg-[#0A0C12] border border-white/[0.06] px-3 py-2 text-xs text-zinc-300 truncate flex items-center gap-2">
                <EntryIcon entry={vaultTargets[0]} />
                <span className="truncate">{vaultTargets[0].name}</span>
              </div>
            ) : (
              <div className="rounded-xl bg-[#0A0C12] border border-white/[0.06] px-3 py-2 text-xs text-zinc-300 space-y-1">
                <div className="font-medium text-amber-200">
                  {vaultTargets.length} selecionado(s) · {formatBytes(vaultTargetsBytes)}
                </div>
                <div className="text-[11px] text-zinc-400 truncate">
                  {vaultTargets
                    .slice(0, 3)
                    .map((t) => t.name)
                    .join(', ')}
                  {vaultTargets.length > 3 ? ` (+${vaultTargets.length - 3} mais)` : ''}
                </div>
              </div>
            )}

            {vaultLoading ? (
              <div className="py-4 text-center text-xs text-zinc-400">
                Verificando status do Cofre...
              </div>
            ) : !vaultStatus?.configured ? (
              <div className="space-y-3">
                <div className="rounded-xl border border-amber-500/25 bg-amber-500/10 p-3 text-xs text-amber-200">
                  O Cofre Seguro ainda não foi configurado. Defina uma senha primeiro na aba Cofre.
                </div>
                <div className="flex justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setVaultTargets([])}
                    className="btn-secondary text-xs"
                  >
                    Fechar
                  </button>
                  {onOpenTab && (
                    <button
                      type="button"
                      onClick={() => {
                        setVaultTargets([]);
                        onOpenTab('vault');
                      }}
                      className="btn-primary text-xs"
                    >
                      Configurar Cofre
                    </button>
                  )}
                </div>
              </div>
            ) : !vaultStatus.unlocked ? (
              <form onSubmit={handleVaultInlineUnlock} className="space-y-3">
                <p className="text-xs text-zinc-400">
                  Cofre trancado. Digite a senha do Cofre para destrancar sem sair desta pasta:
                </p>
                <input
                  type="password"
                  autoFocus
                  className="input-dark"
                  placeholder="Senha do Cofre"
                  value={vaultUnlockPw}
                  onChange={(e) => setVaultUnlockPw(e.target.value)}
                />
                {vaultUnlockErr && (
                  <div className="rounded-xl bg-red-500/10 border border-red-500/25 px-3 py-2 text-xs text-red-300">
                    {vaultUnlockErr}
                  </div>
                )}
                <div className="flex items-center justify-between gap-2 pt-1">
                  {onOpenTab ? (
                    <button
                      type="button"
                      onClick={() => {
                        setVaultTargets([]);
                        onOpenTab('vault');
                      }}
                      className="text-[11px] text-amber-300 hover:underline"
                    >
                      Abrir aba Cofre
                    </button>
                  ) : (
                    <span />
                  )}
                  <div className="flex gap-2">
                    <button
                      type="button"
                      onClick={() => setVaultTargets([])}
                      className="btn-secondary text-xs"
                    >
                      Cancelar
                    </button>
                    <button
                      type="submit"
                      disabled={vaultUnlockBusy || !vaultUnlockPw}
                      className="btn-primary text-xs"
                    >
                      <Unlock className="h-3.5 w-3.5" />
                      {vaultUnlockBusy ? 'Abrindo...' : 'Destrancar'}
                    </button>
                  </div>
                </div>
              </form>
            ) : (
              <form onSubmit={handleConfirmSendToVault} className="space-y-3.5">
                <div className="space-y-1.5">
                  <div className="text-[11px] text-zinc-400">Espaço de destino</div>
                  <div className="grid grid-cols-2 gap-2 text-xs">
                    <button
                      type="button"
                      onClick={() => setVaultMode('open')}
                      className={`flex items-center justify-center gap-1.5 rounded-xl border px-3 py-2 font-medium transition ${
                        vaultMode === 'open' || hasAnyVaultDir
                          ? 'bg-emerald-500/15 border-emerald-500/35 text-emerald-300'
                          : 'bg-white/[0.03] border-white/[0.08] text-zinc-400'
                      }`}
                    >
                      <Lock className="h-3.5 w-3.5" />
                      Isolado (A)
                    </button>
                    <button
                      type="button"
                      disabled={hasAnyVaultDir}
                      onClick={() => setVaultMode('encrypted')}
                      className={`flex items-center justify-center gap-1.5 rounded-xl border px-3 py-2 font-medium transition disabled:opacity-40 disabled:cursor-not-allowed ${
                        !hasAnyVaultDir && vaultMode === 'encrypted'
                          ? 'bg-amber-500/15 border-amber-500/35 text-amber-200'
                          : 'bg-white/[0.03] border-white/[0.08] text-zinc-400'
                      }`}
                    >
                      <ShieldCheck className="h-3.5 w-3.5" />
                      AES-256 (B)
                    </button>
                  </div>
                  {hasAnyVaultDir && (
                    <p className="text-[10px] text-zinc-500">
                      Pastas só podem ser enviadas para o Espaço Isolado (Opção A).
                    </p>
                  )}
                </div>

                {(vaultMode === 'open' || hasAnyVaultDir) && (
                  <div>
                    <label className="mb-1 block text-[11px] text-zinc-400">
                      Subpasta no Espaço Isolado
                    </label>
                    <select
                      className="input-dark font-mono text-xs"
                      value={vaultSubpath}
                      onChange={(e) => setVaultSubpath(e.target.value)}
                    >
                      {vaultOpenDirs.map((d) => (
                        <option key={d || '/'} value={d}>
                          {d ? `/${d}` : '/ (Raiz do Espaço Isolado)'}
                        </option>
                      ))}
                    </select>
                  </div>
                )}

                <div className="space-y-1.5">
                  <div className="text-[11px] text-zinc-400">Ação</div>
                  <div className="grid grid-cols-2 gap-2 text-xs">
                    <button
                      type="button"
                      onClick={() => setVaultDeleteOrig(true)}
                      className={`rounded-xl border px-3 py-2 font-medium transition ${
                        vaultDeleteOrig
                          ? 'bg-emerald-500/15 border-emerald-500/35 text-emerald-300'
                          : 'bg-white/[0.03] border-white/[0.08] text-zinc-400'
                      }`}
                    >
                      Mover (apagar original)
                    </button>
                    <button
                      type="button"
                      onClick={() => setVaultDeleteOrig(false)}
                      className={`rounded-xl border px-3 py-2 font-medium transition ${
                        !vaultDeleteOrig
                          ? 'bg-sky-500/15 border-sky-500/35 text-sky-300'
                          : 'bg-white/[0.03] border-white/[0.08] text-zinc-400'
                      }`}
                    >
                      Copiar (manter ambos)
                    </button>
                  </div>
                </div>

                <div className="flex justify-end gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() => setVaultTargets([])}
                    className="btn-secondary text-xs"
                  >
                    Cancelar
                  </button>
                  <button
                    type="submit"
                    disabled={vaultSendBusy}
                    className="btn-primary text-xs"
                  >
                    {vaultSendBusy
                      ? 'Processando...'
                      : vaultDeleteOrig
                      ? vaultTargets.length > 1
                        ? `Mover ${vaultTargets.length} para o Cofre`
                        : 'Mover para o Cofre'
                      : vaultTargets.length > 1
                      ? `Copiar ${vaultTargets.length} para o Cofre`
                      : 'Copiar para o Cofre'}
                  </button>
                </div>
              </form>
            )}
          </div>
        </div>
      )}

      {/* Modal Editor de Texto */}
      <TextEditorModal
        open={Boolean(editing)}
        title={editing?.name || ''}
        subtitle={editing?.path}
        content={editing?.content || ''}
        saving={savingEdit}
        onChange={(content) => setEditing((prev) => (prev ? { ...prev, content } : prev))}
        onSave={handleSaveEdit}
        onClose={() => setEditing(null)}
      />

      {/* Modal Lightbox de Mídia (Imagem, Vídeo, Áudio) */}
      {activeMedia && (
        <div
          className={`${
            activeMedia.is_audio ? 'bg-black/55' : 'preserve-dark bg-black/90'
          } fixed inset-0 z-[60] flex items-center justify-center backdrop-blur-md p-2.5 sm:p-6`}
          onClick={() => setActiveMediaPath(null)}
        >
          {mediaEntries.length > 1 && (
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
            className="glass-card relative w-full max-w-5xl max-h-[92dvh] overflow-hidden p-3.5 sm:p-4 flex flex-col gap-3"
            onClick={(e) => e.stopPropagation()}
            onTouchStart={activeMedia.is_audio ? undefined : handleTouchStart}
            onTouchEnd={activeMedia.is_audio ? undefined : handleTouchEnd}
          >
            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2.5">
              <div className="flex items-center justify-between gap-2.5 min-w-0 sm:flex-1">
                <div className="min-w-0 flex items-center gap-2.5 flex-1">
                  <EntryIcon entry={activeMedia} />
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-sm font-semibold text-zinc-100">
                      {activeMedia.name}
                    </div>
                    <div className="flex items-center gap-1.5 text-[11px] text-zinc-400 font-mono whitespace-nowrap overflow-hidden text-ellipsis">
                      <span>{activeMediaIndex + 1} / {mediaEntries.length}</span>
                      <span aria-hidden="true">·</span>
                      <span>{formatBytes(activeMedia.size)}</span>
                      {activeMedia.is_video && activeMedia.duration ? (
                        <>
                          <span aria-hidden="true">·</span>
                          <span>{formatVideoDuration(activeMedia.duration)}</span>
                        </>
                      ) : null}
                    </div>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setActiveMediaPath(null)}
                  className="sm:hidden flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-white/[0.06] border border-white/[0.08] text-zinc-300 active:scale-95"
                  title="Fechar"
                  aria-label="Fechar"
                >
                  <X className="h-4.5 w-4.5" />
                </button>
              </div>
              <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5 sm:pb-0 sm:shrink-0">
                {(activeMedia.is_video || activeMedia.is_image || activeMedia.is_audio) && (
                  <button
                    type="button"
                    onClick={() =>
                      setMetadataTarget({ path: activeMedia.path, name: activeMedia.name })
                    }
                    className="btn-secondary shrink-0 py-1.5 px-2.5 text-xs text-sky-300 hover:bg-sky-500/15"
                    title="Ver metadados da mídia"
                  >
                    <Info className="h-3.5 w-3.5" />
                  </button>
                )}
                {activeMedia.is_image && (
                  <>
                    {!activeMedia.protected && (
                      <button
                        type="button"
                        onClick={() =>
                          setImgUpscaleTarget({
                            path: activeMedia.path,
                            name: activeMedia.name,
                            size: activeMedia.size,
                          })
                        }
                        className="btn-secondary shrink-0 py-1.5 px-2.5 text-xs text-sky-300 hover:bg-sky-500/15"
                        title="Ampliar imagem com IA / HD+ (2× ou 4×)"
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
                {activeMedia.is_video && (
                  <>
                    {!activeMedia.protected && (
                      <button
                        type="button"
                        onClick={() => openUpscaleModal(activeMedia)}
                        className="btn-secondary shrink-0 py-1.5 px-2.5 text-xs text-violet-300 hover:bg-violet-500/15"
                        title="Gerar cópia Upscaled HD+ / 4K em segundo plano"
                      >
                        <Wand2 className="h-3.5 w-3.5" />
                        <span className="hidden sm:inline">Upscale</span>
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => {
                        const cur = !compatMode ? Math.floor(playerTime) : 0;
                        setVideoError(false);
                        setCompatStart(compatMode ? 0 : cur);
                        setCompatMode((m) => !m);
                      }}
                      className={`btn-secondary shrink-0 py-1.5 px-2.5 text-xs ${
                        compatMode ? 'border-emerald-500/40 bg-emerald-500/20 text-emerald-300' : ''
                      }`}
                      title="Ativar modo compatível (transcode/remux ao vivo via ffmpeg para codecs como MKV/HEVC/AC3)"
                    >
                      <Sparkles className="h-3.5 w-3.5" />
                      <span className="hidden sm:inline">
                        {compatMode ? 'Compatível ON' : 'Compatível'}
                      </span>
                    </button>
                  </>
                )}
                <a
                  href={api.downloadUrl(activeMedia.path)}
                  className="btn-secondary shrink-0 py-1.5 px-2.5 sm:px-3 text-xs"
                  title="Baixar arquivo"
                >
                  <Download className="h-3.5 w-3.5" />
                  <span className="hidden sm:inline">Baixar</span>
                </a>
                <button
                  type="button"
                  onClick={() => setActiveMediaPath(null)}
                  className="hidden sm:inline-flex items-center justify-center rounded-xl p-1.5 text-zinc-400 hover:bg-white/[0.08] hover:text-zinc-100"
                  title="Fechar (Esc)"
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
                    key={activeMedia.path}
                    src={api.downloadUrl(activeMedia.path, true, `${activeMedia.modified}_${activeMedia.size}`)}
                    alt={activeMedia.name}
                    onLoad={() => setImgLoaded(true)}
                    onClick={() => setImgZoom((z) => !z)}
                    className={`max-h-[72vh] max-w-full rounded-xl object-contain select-none transition duration-200 ${
                      imgLoaded ? 'opacity-100' : 'opacity-0'
                    } ${imgZoom ? 'scale-150 cursor-zoom-out' : 'cursor-zoom-in'}`}
                  />
                </>
              )}

              {activeMedia.is_video && !videoError && (
                <DeckVideoPlayer
                  key={`${activeMedia.path}:${compatMode ? `compat:${compatStart}` : 'direct'}`}
                  src={
                    compatMode
                      ? api.compatVideoUrl(activeMedia.path, compatStart)
                      : api.downloadUrl(activeMedia.path, true, `${activeMedia.modified}_${activeMedia.size}`)
                  }
                  title={activeMedia.name}
                  previewUrl={api.videoPreviewUrl(activeMedia.path, `${activeMedia.modified}_${activeMedia.size}`)}
                  compatMode={compatMode}
                  compatStart={compatStart}
                  externalDuration={videoInfo?.duration || 0}
                  detectedVrProjection={videoInfo?.vr_projection ?? null}
                  subtitles={videoSubs}
                  getSubtitleVttUrl={(tr, off) =>
                    api.fileSubtitleVttUrl(activeMedia.path, tr.source, tr.ref, off)
                  }
                  onSearchOnlineSubtitles={(lang) =>
                    api.searchOnlineSubtitles(activeMedia.path, lang).then((r) => r.candidates)
                  }
                  onDownloadOnlineSubtitle={async (cand) => {
                    const saved = await api.downloadOnlineSubtitle(
                      activeMedia.path,
                      cand.download_url,
                      cand.lang_code
                    );
                    const refreshed = await api.listFileSubtitles(activeMedia.path);
                    setVideoSubs(refreshed);
                    onNotify('ok', `Legenda salva: ${saved.filename}`);
                  }}
                  onUpscaleSegment={
                    !activeMedia.protected
                      ? (start, end) => {
                          setUpscaleInitPreviewId(null);
                          setUpscaleSegment({ start, end });
                          setUpscaleTarget({
                            path: activeMedia.path,
                            name: activeMedia.name,
                            size: activeMedia.size,
                          });
                        }
                      : undefined
                  }
                  onCompatSeek={(sec) => {
                    setVideoError(false);
                    setCompatStart(sec);
                  }}
                  onTimeChange={(sec) => setPlayerTime(sec)}
                  initialTime={
                    !activeMedia.watched && (activeMedia.watch_position || 0) >= 5
                      ? activeMedia.watch_position || 0
                      : 0
                  }
                  onSaveProgress={(pos, dur, opts) =>
                    handleSaveVideoProgress(activeMedia, pos, dur, opts)
                  }
                  onError={() => {
                    if (!compatMode && !autoCompatTried) {
                      setAutoCompatTried(true);
                      setVideoError(false);
                      setCompatStart(Math.floor(playerTime) || 0);
                      setCompatMode(true);
                      onNotify('ok', 'Codec incompatível — ativando Modo Compatível (ffmpeg)...');
                      return;
                    }
                    setVideoError(true);
                  }}
                />
              )}

              {activeMedia.is_video && videoError && (
                <div className="flex flex-col items-center gap-3 rounded-2xl border border-amber-500/25 bg-amber-500/10 p-6 text-center max-w-md">
                  <Film className="h-10 w-10 text-amber-300" />
                  <div className="text-sm font-medium text-amber-200">
                    {compatMode
                      ? 'Falha ao converter vídeo ao vivo'
                      : 'Codec não suportado diretamente pelo navegador'}
                  </div>
                  <p className="text-xs text-amber-100/80">
                    {compatMode
                      ? 'Não foi possível transcodificar este arquivo agora. Você pode baixá-lo ou abrir pelo Jellyfin na aba Cinema.'
                      : 'Arquivos como .mkv com áudio AC3/DTS ou vídeo HEVC podem usar o Modo Compatível (conversão/remux ao vivo via ffmpeg) ou o Jellyfin.'}
                  </p>
                  <div className="flex flex-wrap justify-center gap-2 mt-1">
                    {!compatMode && (
                      <button
                        type="button"
                        onClick={() => {
                          setVideoError(false);
                          setCompatMode(true);
                        }}
                        className="btn-primary py-2 px-4 text-xs"
                      >
                        <Sparkles className="h-3.5 w-3.5" />
                        Tentar Modo Compatível
                      </button>
                    )}
                    <a
                      href={api.downloadUrl(activeMedia.path)}
                      className="btn-secondary py-2 px-4 text-xs"
                    >
                      <Download className="h-3.5 w-3.5" />
                      Baixar vídeo
                    </a>
                  </div>
                </div>
              )}

              {activeMedia.is_audio && (
                <DeckAudioPlayer
                  src={api.downloadUrl(activeMedia.path, true)}
                  title={activeMedia.name}
                  subtitle={formatBytes(activeMedia.size)}
                  downloadUrl={api.downloadUrl(activeMedia.path)}
                  coverUrl={api.audioCoverUrl(
                    activeMedia.path,
                    `${activeMedia.modified}_${activeMedia.size}`
                  )}
                  metaUrl={api.audioMetaUrl(activeMedia.path)}
                  filePath={activeMedia.path}
                  queue={audioQueue}
                  activeIndex={audioQueue.findIndex((q) => q.key === activeMedia.path)}
                  onSelectIndex={(idx) => {
                    const item = audioQueue[idx];
                    if (item) setActiveMediaPath(item.key);
                  }}
                  onSendToMiniPlayer={() => {
                    const idx = audioQueue.findIndex((q) => q.key === activeMedia.path);
                    if (audioQueue.length > 0 && idx >= 0) {
                      audioPlayer.loadQueue(audioQueue, idx, true);
                      setActiveMediaPath(null);
                      onNotify('ok', 'Tocando no Mini-Player!');
                    }
                  }}
                  hasPrev={mediaEntries.length > 1}
                  hasNext={mediaEntries.length > 1}
                  onPrev={goPrev}
                  onNext={goNext}
                />
              )}
            </div>

            {mediaEntries.length > 1 && (
              <div className="hidden sm:block text-center text-[11px] text-zinc-500">
                Use <kbd className="rounded bg-white/[0.06] px-1.5 py-0.5 font-mono text-zinc-300">←</kbd>{' '}
                <kbd className="rounded bg-white/[0.06] px-1.5 py-0.5 font-mono text-zinc-300">→</kbd>{' '}
                {activeMedia.is_video ? '(ou Shift+←/→ com foco no vídeo) ' : ''}
                para navegar · <kbd className="rounded bg-white/[0.06] px-1.5 py-0.5 font-mono text-zinc-300">Esc</kbd> para fechar
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
