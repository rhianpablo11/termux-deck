import { FormEvent, useCallback, useEffect, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  BookOpen,
  Check,
  ChevronDown,
  ChevronRight,
  Compass,
  Copy,
  CornerLeftUp,
  Disc3,
  ExternalLink,
  Eye,
  EyeOff,
  Flame,
  FolderOpen,
  Gauge,
  HardDrive,
  Loader2,
  Lock,
  Monitor,
  Moon,
  Network,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  Save,
  Scissors,
  Search,
  Server,
  Shield,
  SlidersHorizontal,
  Smartphone,
  Sparkles,
  Square,
  Sun,
  Terminal,
  Trash2,
  Users,
  Wand2,
  X,
} from 'lucide-react';
import { ConfirmModal } from '../components/ConfirmModal';
import { api, ApiError } from '../lib/api';
import { clearDeviceCache, getClientCacheStats } from '../lib/clientCache';
import { formatBytes } from '../lib/format';
import { saveGridPrefs } from '../lib/gridPrefs';
import type { GridColsDesktop, GridColsMobile } from '../lib/gridPrefs';
import {
  applyMediaPlaybackSettings,
  clearAllPreviewCache,
  getPreviewCacheStats,
} from '../components/VideoHoverThumb';
import {
  ACCENT_THEMES,
  DENSITY_STYLES,
  MOTION_STYLES,
  RADIUS_STYLES,
  SURFACE_STYLES,
  THEME_PRESETS,
} from '../lib/theme';
import type {
  AccentTheme,
  DensityStyle,
  MotionStyle,
  RadiusStyle,
  ResolvedTheme,
  SurfaceStyle,
  ThemePreference,
  ThemePreset,
} from '../lib/theme';
import type {
  AuthStatus,
  CachePrewarmStatus,
  DupBgScanStatus,
  FileBookmark,
  FtpConfig,
  MediaCacheStats,
  MediaSettings,
  NavTab,
  ServiceItem,
  SpeedTestResult,
  SuaMusicaBatchStatus,
  TelemetryData,
  UpscaleCodec,
  UpscaleConfig,
  UpscaleOutputMode,
  UpscaleProfile,
  UpscaleStatus,
  UpscaleTarget,
  UpscaleWorkerItem,
  UserAccount,
  UserPermissions,
} from '../lib/types';

interface Props {
  telemetry: TelemetryData | null;
  services: ServiceItem[];
  auth: AuthStatus;
  onAuthChanged: (status?: AuthStatus) => void;
  onOpenTab?: (tab: NavTab) => void;
  themePref?: ThemePreference;
  themeResolved?: ResolvedTheme;
  onThemeChange?: (pref: ThemePreference) => void;
  accent?: AccentTheme;
  onAccentChange?: (accent: AccentTheme) => void;
  surface?: SurfaceStyle;
  onSurfaceChange?: (surface: SurfaceStyle) => void;
  radius?: RadiusStyle;
  onRadiusChange?: (radius: RadiusStyle) => void;
  density?: DensityStyle;
  onDensityChange?: (density: DensityStyle) => void;
  motion?: MotionStyle;
  onMotionChange?: (motion: MotionStyle) => void;
  onApplyPreset?: (preset: ThemePreset) => void;
  onResetAppearance?: () => void;
  appVersion?: string;
  onOpenGuide?: (mode: 'tour' | 'manual') => void;
}

const ADMIN_PERMS: UserPermissions = {
  dashboard: true,
  services: true,
  cinema: true,
  music: true,
  downloader: true,
  torrents: true,
  files: true,
  files_scope: 'full',
  files_root: null,
  terminal: true,
  logs: true,
  vault: true,
  system: true,
  advanced_settings: true,
};

const CINEMA_PRESET: UserPermissions = {
  dashboard: false,
  services: false,
  cinema: true,
  music: true,
  downloader: false,
  torrents: false,
  files: true,
  files_scope: 'media',
  files_root: null,
  terminal: false,
  logs: false,
  vault: false,
  system: false,
  advanced_settings: false,
};

const FAMILY_PRESET: UserPermissions = {
  dashboard: true,
  services: false,
  cinema: true,
  music: true,
  downloader: true,
  torrents: false,
  files: true,
  files_scope: 'media',
  files_root: null,
  terminal: false,
  logs: false,
  vault: false,
  system: false,
  advanced_settings: false,
};

const PERM_LABELS: { key: keyof Omit<UserPermissions, 'files_scope' | 'files_root'>; label: string }[] = [
  { key: 'dashboard', label: 'Dashboard' },
  { key: 'services', label: 'Serviços' },
  { key: 'cinema', label: 'Cinema (Jellyfin)' },
  { key: 'music', label: 'Música' },
  { key: 'downloader', label: 'Downloader' },
  { key: 'torrents', label: 'Torrents' },
  { key: 'files', label: 'Arquivos' },
  { key: 'vault', label: 'Cofre Seguro' },
  { key: 'terminal', label: 'Terminal' },
  { key: 'logs', label: 'Logs' },
  { key: 'system', label: 'Sistema' },
  { key: 'advanced_settings', label: 'Config. Avançadas' },
];

export function SystemView({
  telemetry,
  services,
  auth,
  onAuthChanged,
  onOpenTab,
  themePref = 'system',
  themeResolved = 'dark',
  onThemeChange,
  accent = 'emerald',
  onAccentChange,
  surface = 'liquid',
  onSurfaceChange,
  radius = 'apple',
  onRadiusChange,
  density = 'comfortable',
  onDensityChange,
  motion = 'fluid',
  onMotionChange,
  onApplyPreset,
  onResetAppearance,
  appVersion,
  onOpenGuide,
}: Props) {
  const isAdmin = auth.role === 'admin';
  const canAdvanced = isAdmin || Boolean(auth.permissions?.advanced_settings);
  const canVaultPerm = isAdmin || Boolean(auth.permissions?.vault);
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [openAdvSection, setOpenAdvSection] = useState<
    null | 'cache' | 'media' | 'duplicates' | 'upscaler' | 'suamusica' | 'ftp' | 'users'
  >(null);
  const toggleAdvSection = (
    sec: 'cache' | 'media' | 'duplicates' | 'upscaler' | 'suamusica' | 'ftp' | 'users'
  ) => {
    setOpenAdvSection((prev) => (prev === sec ? null : sec));
  };
  const [copiedIp, setCopiedIp] = useState<string | null>(null);
  const [currentPassword, setCurrentPassword] = useState('');
  const [newUsername, setNewUsername] = useState(auth.username || 'admin');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [authMsg, setAuthMsg] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [saving, setSaving] = useState(false);

  // Gestão de cache de miniaturas e prévias
  const [cacheStats, setCacheStats] = useState<MediaCacheStats | null>(null);
  const [cacheClearing, setCacheClearing] = useState(false);
  const [cacheMsg, setCacheMsg] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [deviceCacheInfo, setDeviceCacheInfo] = useState<{
    dirCount: number;
    previewCount: number;
    previewBytes: number;
    browserUsage: number | null;
    browserQuota: number | null;
  }>({ dirCount: 0, previewCount: 0, previewBytes: 0, browserUsage: null, browserQuota: null });
  const [deviceCacheClearing, setDeviceCacheClearing] = useState(false);
  const [deviceCacheMsg, setDeviceCacheMsg] = useState<string | null>(null);

  const refreshDeviceCacheInfo = useCallback(async () => {
    const cc = getClientCacheStats();
    const pc = getPreviewCacheStats();
    let browserUsage: number | null = null;
    let browserQuota: number | null = null;
    try {
      if (typeof navigator !== 'undefined' && navigator.storage?.estimate) {
        const est = await navigator.storage.estimate();
        if (typeof est.usage === 'number') browserUsage = est.usage;
        if (typeof est.quota === 'number') browserQuota = est.quota;
      }
    } catch {
      // ignore
    }
    setDeviceCacheInfo({
      dirCount: cc.dirCount,
      previewCount: pc.count,
      previewBytes: pc.bytes,
      browserUsage,
      browserQuota,
    });
  }, []);

  useEffect(() => {
    refreshDeviceCacheInfo();
  }, [refreshDeviceCacheInfo, openAdvSection]);

  const handleClearDeviceCache = async () => {
    setDeviceCacheClearing(true);
    setDeviceCacheMsg(null);
    try {
      await clearDeviceCache(clearAllPreviewCache);
      await refreshDeviceCacheInfo();
      setDeviceCacheMsg('Cache deste dispositivo limpo! Próximos carregamentos buscarão tudo fresco.');
    } finally {
      setDeviceCacheClearing(false);
    }
  };

  // Pré-geração de miniaturas e prévias por pasta (Admin)
  const [prewarmSource, setPrewarmSource] = useState<'server' | 'vault'>('server');
  const [prewarmPath, setPrewarmPath] = useState('~/Downloads/media');
  const [prewarmVaultPath, setPrewarmVaultPath] = useState('');
  const [prewarmRecursive, setPrewarmRecursive] = useState(true);
  const [prewarmThumbs, setPrewarmThumbs] = useState(true);
  const [prewarmPreviews, setPrewarmPreviews] = useState(true);
  const [prewarmSuggestions, setPrewarmSuggestions] = useState<string[]>([]);
  const [prewarmFocus, setPrewarmFocus] = useState(false);
  const [prewarmBookmarks, setPrewarmBookmarks] = useState<FileBookmark[]>([]);
  const [browseOpen, setBrowseOpen] = useState(false);
  const [browsePath, setBrowsePath] = useState('');
  const [browseParent, setBrowseParent] = useState<string | null>(null);
  const [browseDirs, setBrowseDirs] = useState<{ name: string; path: string }[]>([]);
  const [browseLoading, setBrowseLoading] = useState(false);
  const [vaultUnlockedForPrewarm, setVaultUnlockedForPrewarm] = useState<boolean | null>(null);
  const [vaultDirs, setVaultDirs] = useState<string[]>(['']);
  const [prewarmStatus, setPrewarmStatus] = useState<CachePrewarmStatus | null>(null);
  const [prewarmStarting, setPrewarmStarting] = useState(false);

  // Análise visual & cortes (duplicados) em segundo plano
  const [dupBgSource, setDupBgSource] = useState<'server' | 'vault'>('server');
  const [dupBgPath, setDupBgPath] = useState('~/Downloads');
  const [dupBgSuggestions, setDupBgSuggestions] = useState<string[]>([]);
  const [dupBgFocus, setDupBgFocus] = useState(false);
  const [dupBgBrowseOpen, setDupBgBrowseOpen] = useState(false);
  const [dupBgBrowsePath, setDupBgBrowsePath] = useState('');
  const [dupBgBrowseParent, setDupBgBrowseParent] = useState<string | null>(null);
  const [dupBgBrowseDirs, setDupBgBrowseDirs] = useState<{ name: string; path: string }[]>([]);
  const [dupBgBrowseLoading, setDupBgBrowseLoading] = useState(false);
  const [dupBgVaultUnlocked, setDupBgVaultUnlocked] = useState<boolean | null>(null);
  const [dupBgVaultDirs, setDupBgVaultDirs] = useState<string[]>([]);
  const [dupBgVaultFilter, setDupBgVaultFilter] = useState('');
  const [dupBgVaultPath, setDupBgVaultPath] = useState('');
  const [dupBgRecursive, setDupBgRecursive] = useState(true);
  const [dupBgForceRefresh, setDupBgForceRefresh] = useState(false);
  const [dupBgStatus, setDupBgStatus] = useState<DupBgScanStatus | null>(null);
  const [dupBgStarting, setDupBgStarting] = useState(false);
  const [dupBgMsg, setDupBgMsg] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  // Organizador de Metadados MP3 em 2º plano (Sua Música)
  const [smBatchPath, setSmBatchPath] = useState('~/Downloads');
  const [smBatchSuggest, setSmBatchSuggest] = useState<string[]>([]);
  const [smBatchFocus, setSmBatchFocus] = useState(false);
  const [smBatchRecursive, setSmBatchRecursive] = useState(true);
  const [smBatchCover, setSmBatchCover] = useState(true);
  const [smBatchId3, setSmBatchId3] = useState(true);
  const [smBatchOverwrite, setSmBatchOverwrite] = useState(false);
  const [smBatchStatus, setSmBatchStatus] = useState<SuaMusicaBatchStatus | null>(null);
  const [smBatchStarting, setSmBatchStarting] = useState(false);
  const [smBatchMsg, setSmBatchMsg] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  const loadSmBatchStatus = useCallback(async () => {
    if (!canAdvanced) return;
    try {
      setSmBatchStatus(await api.getSuaMusicaBatchStatus());
    } catch {
      // ignore
    }
  }, [canAdvanced]);

  useEffect(() => {
    if (!canAdvanced || openAdvSection !== 'suamusica') return;
    loadSmBatchStatus();
  }, [canAdvanced, openAdvSection, loadSmBatchStatus]);

  useEffect(() => {
    if (!canAdvanced || openAdvSection !== 'suamusica' || !smBatchFocus) return;
    const t = window.setTimeout(() => {
      api
        .suggestDirs(smBatchPath, 8)
        .then(setSmBatchSuggest)
        .catch(() => setSmBatchSuggest([]));
    }, 200);
    return () => window.clearTimeout(t);
  }, [canAdvanced, openAdvSection, smBatchFocus, smBatchPath]);

  useEffect(() => {
    if (!canAdvanced || smBatchStatus?.status !== 'running') return;
    const id = window.setInterval(loadSmBatchStatus, 1500);
    return () => window.clearInterval(id);
  }, [canAdvanced, smBatchStatus?.status, loadSmBatchStatus]);

  const handleStartSmBatch = async () => {
    setSmBatchStarting(true);
    setSmBatchMsg(null);
    try {
      const st = await api.startSuaMusicaBatch({
        path: smBatchPath.trim() || '~/Downloads',
        recursive: smBatchRecursive,
        save_folder_cover: smBatchCover,
        write_id3: smBatchId3,
        overwrite_existing: smBatchOverwrite,
      });
      setSmBatchStatus(st);
      setSmBatchMsg({ type: 'ok', text: 'Organização iniciada em segundo plano.' });
    } catch (err) {
      setSmBatchMsg({
        type: 'err',
        text: err instanceof Error ? err.message : 'Erro ao iniciar organizador.',
      });
    } finally {
      setSmBatchStarting(false);
    }
  };

  const handleCancelSmBatch = async () => {
    try {
      const st = await api.cancelSuaMusicaBatch();
      setSmBatchStatus(st);
    } catch {
      // ignore
    }
  };

  const resetDupBgVaultLocked = useCallback(() => {
    setDupBgVaultUnlocked(false);
    setDupBgVaultDirs([]);
    setDupBgVaultPath('');
    setDupBgVaultFilter('');
    setDupBgStatus(null);
  }, []);

  const loadDupBgBrowseDir = useCallback(async (dirPath?: string) => {
    setDupBgBrowseLoading(true);
    try {
      const res = await api.listFiles(dirPath || undefined);
      setDupBgBrowsePath(res.path);
      setDupBgBrowseParent(res.parent);
      setDupBgBrowseDirs(
        res.entries.filter((e) => e.is_dir).map((e) => ({ name: e.name, path: e.path }))
      );
      setDupBgPath(res.path);
    } catch {
      // ignore
    } finally {
      setDupBgBrowseLoading(false);
    }
  }, []);

  const loadDupBgStatus = useCallback(async (src: 'server' | 'vault' = dupBgSource) => {
    if (!canAdvanced) return;
    try {
      const st = src === 'vault' ? await api.vaultGetDupBgScan(false) : await api.getDupBgScan(false);
      setDupBgStatus(st);
    } catch (e) {
      if (src === 'vault') {
        if (e instanceof ApiError && e.status === 423) {
          resetDupBgVaultLocked();
        } else {
          setDupBgStatus(null);
        }
      }
    }
  }, [canAdvanced, dupBgSource, resetDupBgVaultLocked]);

  const checkDupBgVault = useCallback(async () => {
    if (!canAdvanced || !canVaultPerm) return;
    setDupBgVaultUnlocked(null);
    setDupBgMsg(null);
    try {
      const vs = await api.vaultStatus();
      if (!vs.unlocked) {
        resetDupBgVaultLocked();
        return;
      }
      setDupBgVaultUnlocked(true);
      const [dirs, st] = await Promise.all([
        api.vaultOpenDirs().catch(() => ['']),
        api.vaultGetDupBgScan(false).catch(() => null),
      ]);
      setDupBgVaultDirs(dirs.length > 0 ? dirs : ['']);
      setDupBgStatus(st);
    } catch {
      resetDupBgVaultLocked();
    }
  }, [canAdvanced, canVaultPerm, resetDupBgVaultLocked]);

  useEffect(() => {
    if (!canAdvanced || openAdvSection !== 'duplicates') return;
    if (dupBgSource === 'vault') {
      checkDupBgVault();
    } else {
      loadDupBgStatus('server');
    }
  }, [canAdvanced, openAdvSection, dupBgSource, checkDupBgVault, loadDupBgStatus]);

  useEffect(() => {
    if (!canAdvanced || openAdvSection !== 'duplicates' || dupBgSource !== 'server') {
      setDupBgSuggestions([]);
      return;
    }
    const t = setTimeout(() => {
      api
        .suggestDirs(dupBgPath, 8)
        .then(setDupBgSuggestions)
        .catch(() => setDupBgSuggestions([]));
    }, 220);
    return () => clearTimeout(t);
  }, [canAdvanced, openAdvSection, dupBgSource, dupBgPath]);

  useEffect(() => {
    if (!canAdvanced || dupBgStatus?.status !== 'running') return;
    if (dupBgSource === 'vault' && dupBgVaultUnlocked !== true) return;
    const id = window.setInterval(() => loadDupBgStatus(dupBgSource), 1500);
    return () => window.clearInterval(id);
  }, [canAdvanced, dupBgStatus?.status, dupBgSource, dupBgVaultUnlocked, loadDupBgStatus]);

  const handleStartDupBg = async () => {
    if (dupBgSource === 'vault' && dupBgVaultUnlocked !== true) {
      setDupBgMsg({ type: 'err', text: 'Destranque o Cofre antes de iniciar a varredura.' });
      return;
    }
    setDupBgStarting(true);
    setDupBgMsg(null);
    try {
      const st =
        dupBgSource === 'vault'
          ? await api.vaultStartDupBgScan({
              vault_subpath: dupBgVaultPath || undefined,
              recursive: dupBgRecursive,
              force_refresh: dupBgForceRefresh,
            })
          : await api.startDupBgScan({
              path: dupBgPath.trim() || undefined,
              recursive: dupBgRecursive,
              force_refresh: dupBgForceRefresh,
            });
      setDupBgStatus(st);
      setDupBgMsg({ type: 'ok', text: 'Varredura visual iniciada em segundo plano!' });
    } catch (e) {
      if (dupBgSource === 'vault' && e instanceof ApiError && e.status === 423) {
        resetDupBgVaultLocked();
        setDupBgMsg({ type: 'err', text: 'O Cofre foi trancado. Destranque-o para continuar.' });
      } else {
        setDupBgMsg({
          type: 'err',
          text: e instanceof Error ? e.message : 'Erro ao iniciar varredura visual.',
        });
      }
    } finally {
      setDupBgStarting(false);
    }
  };

  const handleCancelDupBg = async () => {
    try {
      const st =
        dupBgSource === 'vault' ? await api.vaultCancelDupBgScan() : await api.cancelDupBgScan();
      setDupBgStatus(st);
    } catch (e) {
      if (dupBgSource === 'vault' && e instanceof ApiError && e.status === 423) {
        resetDupBgVaultLocked();
      }
      setDupBgMsg({
        type: 'err',
        text: e instanceof Error ? e.message : 'Erro ao cancelar varredura.',
      });
    }
  };

  // Upscaling automático em segundo plano (HD → Full HD / 4K)
  const [upscaleStatus, setUpscaleStatus] = useState<UpscaleStatus | null>(null);
  const [upscaleCfg, setUpscaleCfg] = useState<UpscaleConfig | null>(null);
  const [upscaleSaving, setUpscaleSaving] = useState(false);
  const [upscaleScanning, setUpscaleScanning] = useState(false);
  const [upscaleMsg, setUpscaleMsg] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [workers, setWorkers] = useState<UpscaleWorkerItem[]>([]);
  const [newWorkerName, setNewWorkerName] = useState('');
  const [newWorkerVault, setNewWorkerVault] = useState(true);
  const [newWorkerBusy, setNewWorkerBusy] = useState(false);
  const [createdToken, setCreatedToken] = useState<{ name: string; token: string } | null>(null);
  const [copiedKey, setCopiedKey] = useState('');
  const [wfPath, setWfPath] = useState('~/Downloads/media');
  const [wfTarget, setWfTarget] = useState<UpscaleTarget>('1080p');
  const [wfProfile, setWfProfile] = useState<UpscaleProfile>('cinema');
  const [wfCodec, setWfCodec] = useState<UpscaleCodec>('hevc');
  const [wfOutput, setWfOutput] = useState<UpscaleOutputMode>('alongside');
  const [wfRecursive, setWfRecursive] = useState(true);
  const [wfSuggestions, setWfSuggestions] = useState<string[]>([]);
  const [wfFocus, setWfFocus] = useState(false);

  // Teste de velocidade da rede & capacidade de vídeo
  const [speedRunning, setSpeedRunning] = useState(false);
  const [speedStep, setSpeedStep] = useState('');
  const [speedResult, setSpeedResult] = useState<SpeedTestResult | null>(null);
  const [speedErr, setSpeedErr] = useState('');

  // Configuração do Servidor FTP (pyftpdlib)
  const [ftpCfg, setFtpCfg] = useState<FtpConfig | null>(null);
  const [ftpPort, setFtpPort] = useState<string>('2121');
  const [ftpUser, setFtpUser] = useState<string>('');
  const [ftpPass, setFtpPass] = useState<string>('');
  const [ftpShowPass, setFtpShowPass] = useState(false);
  const [ftpDir, setFtpDir] = useState<string>('/');
  const [ftpWrite, setFtpWrite] = useState(true);
  const [ftpAutostart, setFtpAutostart] = useState(false);
  const [ftpConfirmPass, setFtpConfirmPass] = useState('');
  const [ftpDirSuggestions, setFtpDirSuggestions] = useState<string[]>([]);
  const [ftpDirFocus, setFtpDirFocus] = useState(false);
  const [ftpSaving, setFtpSaving] = useState(false);
  const [ftpToggling, setFtpToggling] = useState(false);
  const [ftpMsg, setFtpMsg] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  const loadFtpConfig = useCallback(async (syncForm = true) => {
    if (!canAdvanced) return;
    try {
      const cfg = await api.getFtpConfig();
      setFtpCfg(cfg);
      if (syncForm) {
        setFtpPort(String(cfg.port));
        setFtpUser(cfg.username);
        setFtpDir(cfg.directory || '/');
        setFtpWrite(cfg.write_enabled);
        setFtpAutostart(cfg.autostart);
        setFtpPass('');
      }
    } catch {
      // ignore
    }
  }, [canAdvanced]);

  useEffect(() => {
    if (!canAdvanced || !showAdvanced) return;
    loadFtpConfig(true);
  }, [canAdvanced, showAdvanced, loadFtpConfig]);

  useEffect(() => {
    if (!canAdvanced || !ftpDirFocus || ftpDir.trim() === '/') {
      setFtpDirSuggestions([]);
      return;
    }
    const t = setTimeout(() => {
      api
        .suggestDirs(ftpDir, 8)
        .then(setFtpDirSuggestions)
        .catch(() => setFtpDirSuggestions([]));
    }, 200);
    return () => clearTimeout(t);
  }, [canAdvanced, ftpDirFocus, ftpDir]);

  const handleSaveFtp = async (e: FormEvent) => {
    e.preventDefault();
    setFtpMsg(null);
    const portNum = Number(ftpPort);
    if (!Number.isInteger(portNum) || portNum < 1024 || portNum > 65535) {
      setFtpMsg({ type: 'err', text: 'A porta FTP deve estar entre 1024 e 65535.' });
      return;
    }
    if (!ftpUser.trim()) {
      setFtpMsg({ type: 'err', text: 'Informe o usuário do servidor FTP.' });
      return;
    }
    if (ftpPass && ftpPass.length < 4) {
      setFtpMsg({ type: 'err', text: 'A nova senha FTP deve ter pelo menos 4 caracteres.' });
      return;
    }
    if (!ftpCfg?.has_password && !ftpPass) {
      setFtpMsg({ type: 'err', text: 'Defina uma senha inicial para o servidor FTP.' });
      return;
    }
    const targetDirNorm = (ftpDir.trim() || '').replace(/\/+$/, '') || '/';
    const prevDirNorm = (ftpCfg?.directory || '').replace(/\/+$/, '') || '/';
    const needsAdminConfirm =
      (targetDirNorm === '/' ||
        targetDirNorm === '~' ||
        targetDirNorm.includes('.s9-deck')) &&
      targetDirNorm !== prevDirNorm;
    if (needsAdminConfirm && !ftpConfirmPass) {
      setFtpMsg({
        type: 'err',
        text: 'Confirme sua senha de administrador para apontar o FTP para uma raiz sensível.',
      });
      return;
    }
    setFtpSaving(true);
    try {
      const updated = await api.updateFtpConfig({
        port: portNum,
        username: ftpUser.trim(),
        password: ftpPass || undefined,
        directory: ftpDir.trim() || ftpCfg?.default_safe_dir || '~/Downloads/media',
        write_enabled: ftpWrite,
        autostart: ftpAutostart,
        confirm_password: needsAdminConfirm ? ftpConfirmPass : undefined,
      });
      setFtpCfg(updated);
      setFtpPort(String(updated.port));
      setFtpUser(updated.username);
      setFtpDir(updated.directory);
      setFtpWrite(updated.write_enabled);
      setFtpAutostart(updated.autostart);
      setFtpPass('');
      setFtpConfirmPass('');
      setFtpMsg({
        type: 'ok',
        text: updated.running
          ? `Servidor FTP salvo e ativo em ${updated.url} (PID ${updated.pid ?? '—'}).`
          : 'Configuração FTP salva com sucesso.',
      });
    } catch (err) {
      setFtpMsg({
        type: 'err',
        text: err instanceof Error ? err.message : 'Erro ao salvar configuração FTP.',
      });
    } finally {
      setFtpSaving(false);
    }
  };

  const handleToggleFtp = async () => {
    if (!ftpCfg?.service_id) return;
    setFtpToggling(true);
    setFtpMsg(null);
    try {
      if (ftpCfg.running) {
        await api.stopService(ftpCfg.service_id);
        setFtpMsg({ type: 'ok', text: 'Servidor FTP parado.' });
      } else {
        await api.startService(ftpCfg.service_id);
        setFtpMsg({ type: 'ok', text: `Servidor FTP iniciado em ${ftpCfg.url}.` });
      }
      await loadFtpConfig(false);
    } catch (err) {
      setFtpMsg({
        type: 'err',
        text: err instanceof Error ? err.message : 'Erro ao alternar estado do FTP.',
      });
    } finally {
      setFtpToggling(false);
    }
  };

  const loadBrowseDir = useCallback(async (target?: string) => {
    setBrowseLoading(true);
    try {
      const res = await api.listFiles(target, false);
      setBrowsePath(res.path);
      setBrowseParent(res.parent);
      setBrowseDirs(res.entries.filter((e) => e.is_dir).map((e) => ({ name: e.name, path: e.path })));
      setPrewarmPath(res.path);
    } catch {
      // ignore
    } finally {
      setBrowseLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!canAdvanced) return;
    api
      .getBookmarks()
      .then((bms) => setPrewarmBookmarks(bms))
      .catch(() => {});
  }, [canAdvanced]);

  const loadUpscaler = useCallback(async (syncCfg = false) => {
    if (!canAdvanced) return;
    try {
      const [st, wk] = await Promise.all([
        api.getUpscalerStatus(),
        api.listUpscaleWorkers().catch(() => [] as UpscaleWorkerItem[]),
      ]);
      setUpscaleStatus(st);
      setWorkers(wk);
      if (syncCfg && st.config) {
        setUpscaleCfg(st.config);
      }
    } catch {
      // ignore
    }
  }, [canAdvanced]);

  useEffect(() => {
    if (!canAdvanced || !showAdvanced) return;
    loadUpscaler(true);
  }, [canAdvanced, showAdvanced, loadUpscaler]);

  useEffect(() => {
    if (!canAdvanced || !showAdvanced) return;
    const hasActive = Boolean(
      upscaleStatus?.jobs.some((j) => j.status === 'running' || j.status === 'queued')
    );
    if (!hasActive) return;
    const t = setInterval(() => loadUpscaler(false), 3000);
    return () => clearInterval(t);
  }, [canAdvanced, showAdvanced, upscaleStatus, loadUpscaler]);

  useEffect(() => {
    if (!canAdvanced || !wfFocus) {
      setWfSuggestions([]);
      return;
    }
    const t = setTimeout(() => {
      api
        .suggestDirs(wfPath, 8)
        .then(setWfSuggestions)
        .catch(() => setWfSuggestions([]));
    }, 180);
    return () => clearTimeout(t);
  }, [canAdvanced, wfFocus, wfPath]);

  const handleSaveUpscaleCfg = async (nextCfg?: UpscaleConfig) => {
    const cfg = nextCfg || upscaleCfg;
    if (!cfg) return;
    setUpscaleSaving(true);
    setUpscaleMsg(null);
    try {
      const saved = await api.updateUpscalerConfig(cfg);
      setUpscaleCfg(saved);
      setUpscaleMsg({ type: 'ok', text: 'Configuração de upscaling salva.' });
    } catch (err) {
      setUpscaleMsg({
        type: 'err',
        text: err instanceof Error ? err.message : 'Erro ao salvar configuração.',
      });
    } finally {
      setUpscaleSaving(false);
    }
  };

  const handleAddWatchFolder = async () => {
    if (!upscaleCfg || !wfPath.trim()) return;
    const next: UpscaleConfig = {
      ...upscaleCfg,
      watch_folders: [
        ...upscaleCfg.watch_folders,
        {
          path: wfPath.trim(),
          target: wfTarget,
          profile: wfProfile,
          codec: wfCodec,
          output_mode: wfOutput,
          recursive: wfRecursive,
          enabled: true,
        },
      ],
    };
    await handleSaveUpscaleCfg(next);
    setWfFocus(false);
  };

  const handleScanUpscale = async () => {
    setUpscaleScanning(true);
    setUpscaleMsg(null);
    try {
      const res = await api.scanUpscaleFolders();
      setUpscaleMsg({
        type: 'ok',
        text: `Escaneados ${res.scanned} vídeo(s) · ${res.queued} adicionado(s) à fila.`,
      });
      await loadUpscaler(false);
    } catch (err) {
      setUpscaleMsg({
        type: 'err',
        text: err instanceof Error ? err.message : 'Erro ao escanear pastas.',
      });
    } finally {
      setUpscaleScanning(false);
    }
  };

  const handleRunSpeedTest = async () => {
    setSpeedRunning(true);
    setSpeedErr('');
    try {
      // 1. Latência (mediana de 3 pings)
      setSpeedStep('Testando latência...');
      const pings: number[] = [];
      for (let i = 0; i < 3; i++) {
        const t0 = performance.now();
        await fetch('/api/health', { cache: 'no-store' });
        pings.push(performance.now() - t0);
      }
      pings.sort((a, b) => a - b);
      const pingMs = Math.round(pings[1] * 10) / 10;

      // 2. Download (16 MB)
      setSpeedStep('Testando download (16 MB)...');
      const dlStart = performance.now();
      const dlResp = await fetch(api.speedtestDownloadUrl(16), {
        credentials: 'same-origin',
        cache: 'no-store',
      });
      if (!dlResp.ok) throw new Error(`Falha no teste de download (HTTP ${dlResp.status})`);
      const dlBuf = await dlResp.arrayBuffer();
      const dlSec = Math.max(0.001, (performance.now() - dlStart) / 1000);
      const dlMbps = Math.round(((dlBuf.byteLength * 8) / dlSec / 1_000_000) * 10) / 10;
      const dlMBs = Math.round((dlBuf.byteLength / dlSec / (1024 * 1024)) * 10) / 10;

      // 3. Upload (8 MB)
      setSpeedStep('Testando upload (8 MB)...');
      const upBuf = new Uint8Array(8 * 1024 * 1024);
      for (let i = 0; i < upBuf.length; i += 4096) {
        upBuf[i] = i & 0xff;
      }
      const upStart = performance.now();
      await api.speedtestUpload(upBuf);
      const upSec = Math.max(0.001, (performance.now() - upStart) / 1000);
      const upMbps = Math.round(((upBuf.byteLength * 8) / upSec / 1_000_000) * 10) / 10;
      const upMBs = Math.round((upBuf.byteLength / upSec / (1024 * 1024)) * 10) / 10;

      setSpeedResult({
        ping_ms: pingMs,
        download_mbps: dlMbps,
        download_mbs: dlMBs,
        upload_mbps: upMbps,
        upload_mbs: upMBs,
        tested_at: Date.now(),
      });
    } catch (err) {
      setSpeedErr(err instanceof Error ? err.message : 'Falha ao medir velocidade da rede.');
    } finally {
      setSpeedRunning(false);
      setSpeedStep('');
    }
  };

  // Configuração global de prévias & mídia (Admin)
  const [mediaCfg, setMediaCfg] = useState<MediaSettings | null>(null);
  const [mediaCfgSaving, setMediaCfgSaving] = useState(false);
  const [mediaCfgMsg, setMediaCfgMsg] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  const loadMediaCfg = useCallback(async () => {
    if (!canAdvanced) return;
    try {
      const cfg = await api.getMediaSettings();
      setMediaCfg(cfg);
      applyMediaPlaybackSettings(cfg);
      if (cfg.grid_cols_mobile || cfg.grid_cols_desktop) {
        saveGridPrefs({
          mobile: cfg.grid_cols_mobile,
          desktop: cfg.grid_cols_desktop,
        });
      }
    } catch {
      // ignore
    }
  }, [canAdvanced]);

  const quickSaveMediaPatch = async (patch: Partial<MediaSettings>, okLabel: string) => {
    setMediaCfg((prev) => (prev ? { ...prev, ...patch } : prev));
    setMediaCfgSaving(true);
    setMediaCfgMsg(null);
    try {
      const saved = await api.updateMediaSettings(patch);
      setMediaCfg(saved);
      applyMediaPlaybackSettings(saved);
      saveGridPrefs({
        mobile: saved.grid_cols_mobile,
        desktop: saved.grid_cols_desktop,
      });
      setMediaCfgMsg({ type: 'ok', text: okLabel });
    } catch (err) {
      setMediaCfgMsg({
        type: 'err',
        text: err instanceof Error ? err.message : 'Erro ao salvar configuração.',
      });
    } finally {
      setMediaCfgSaving(false);
    }
  };

  const handleSaveMediaCfg = async (e: FormEvent) => {
    e.preventDefault();
    if (!mediaCfg) return;
    setMediaCfgSaving(true);
    setMediaCfgMsg(null);
    try {
      const saved = await api.updateMediaSettings(mediaCfg);
      setMediaCfg(saved);
      applyMediaPlaybackSettings(saved);
      saveGridPrefs({
        mobile: saved.grid_cols_mobile,
        desktop: saved.grid_cols_desktop,
      });
      loadCacheStats();
      setMediaCfgMsg({
        type: 'ok',
        text: 'Configurações salvas! Novas prévias já usarão estes parâmetros.',
      });
    } catch (err) {
      setMediaCfgMsg({
        type: 'err',
        text: err instanceof Error ? err.message : 'Erro ao salvar configurações.',
      });
    } finally {
      setMediaCfgSaving(false);
    }
  };

  const loadCacheStats = useCallback(async () => {
    if (!canAdvanced) return;
    try {
      const stats = await api.getMediaCacheStats();
      setCacheStats(stats);
    } catch {
      // ignore
    }
  }, [canAdvanced]);

  const loadPrewarmStatus = useCallback(async () => {
    if (!canAdvanced) return;
    try {
      const st = await api.getCachePrewarmStatus();
      setPrewarmStatus(st);
    } catch {
      // ignore
    }
  }, [canAdvanced]);

  useEffect(() => {
    loadCacheStats();
    loadPrewarmStatus();
    loadMediaCfg();
  }, [loadCacheStats, loadPrewarmStatus, loadMediaCfg]);

  useEffect(() => {
    if (!canAdvanced || !prewarmStatus?.running) return;
    const t = setInterval(async () => {
      try {
        const st = await api.getCachePrewarmStatus();
        setPrewarmStatus(st);
        if (!st.running) {
          loadCacheStats();
        }
      } catch {
        // ignore
      }
    }, 1500);
    return () => clearInterval(t);
  }, [canAdvanced, prewarmStatus?.running, loadCacheStats]);

  useEffect(() => {
    if (!canAdvanced || prewarmSource !== 'server') {
      setPrewarmSuggestions([]);
      return;
    }
    const t = setTimeout(() => {
      api
        .suggestDirs(prewarmPath, 8)
        .then(setPrewarmSuggestions)
        .catch(() => setPrewarmSuggestions([]));
    }, 220);
    return () => clearTimeout(t);
  }, [canAdvanced, prewarmSource, prewarmPath]);

  useEffect(() => {
    if (!canAdvanced || !canVaultPerm || prewarmSource !== 'vault') return;
    let active = true;
    api
      .vaultStatus()
      .then((vs) => {
        if (!active) return;
        setVaultUnlockedForPrewarm(vs.unlocked);
        if (vs.unlocked) {
          api
            .vaultOpenDirs()
            .then((dirs) => {
              if (active) setVaultDirs(dirs.length > 0 ? dirs : ['']);
            })
            .catch(() => {
              if (active) setVaultDirs(['']);
            });
        }
      })
      .catch(() => {
        if (active) setVaultUnlockedForPrewarm(false);
      });
    return () => {
      active = false;
    };
  }, [canAdvanced, canVaultPerm, prewarmSource]);

  const handleStartPrewarm = async () => {
    setPrewarmStarting(true);
    setCacheMsg(null);
    try {
      const targetPath = prewarmSource === 'vault' ? prewarmVaultPath : prewarmPath.trim();
      const st = await api.startCachePrewarm({
        source: prewarmSource,
        path: targetPath,
        recursive: prewarmRecursive,
        generate_thumbs: prewarmThumbs,
        generate_previews: prewarmPreviews,
      });
      setPrewarmStatus(st);
    } catch (err) {
      setCacheMsg({
        type: 'err',
        text: err instanceof Error ? err.message : 'Erro ao iniciar pré-geração.',
      });
    } finally {
      setPrewarmStarting(false);
    }
  };

  const handleCancelPrewarm = async () => {
    try {
      const st = await api.cancelCachePrewarm();
      setPrewarmStatus(st);
    } catch {
      // ignore
    }
  };

  const handleClearCache = async () => {
    setCacheClearing(true);
    setCacheMsg(null);
    try {
      const res = await api.clearMediaCache();
      clearAllPreviewCache();
      setCacheStats(res);
      setCacheMsg({
        type: 'ok',
        text:
          res.removed_files > 0
            ? `${res.removed_files} arquivo(s) removido(s) — ${formatBytes(res.freed_bytes)} liberados.`
            : 'Cache já estava vazio.',
      });
    } catch (err) {
      setCacheMsg({
        type: 'err',
        text: err instanceof Error ? err.message : 'Erro ao limpar cache.',
      });
    } finally {
      setCacheClearing(false);
    }
  };

  // Gestão de usuários (Admin)
  const [users, setUsers] = useState<UserAccount[]>([]);
  const [userModalOpen, setUserModalOpen] = useState(false);
  const [editingUser, setEditingUser] = useState<UserAccount | null>(null);
  const [uName, setUName] = useState('');
  const [uPass, setUPass] = useState('');
  const [uRole, setURole] = useState<'admin' | 'user'>('user');
  const [uPerms, setUPerms] = useState<UserPermissions>(CINEMA_PRESET);
  const [uCreateRoot, setUCreateRoot] = useState(true);
  const [uScaffoldDirs, setUScaffoldDirs] = useState(true);
  const [dirSuggestions, setDirSuggestions] = useState<string[]>([]);
  const [uErr, setUErr] = useState('');
  const [uSaving, setUSaving] = useState(false);
  const [deleteUserTarget, setDeleteUserTarget] = useState<UserAccount | null>(null);
  const [deleteUserBusy, setDeleteUserBusy] = useState(false);
  const [userActionMsg, setUserActionMsg] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  useEffect(() => {
    if (!userModalOpen || uRole === 'admin' || !uPerms.files || uPerms.files_scope !== 'custom') {
      setDirSuggestions([]);
      return;
    }
    const query = uPerms.files_root || '';
    const t = setTimeout(() => {
      api
        .suggestDirs(query, 12)
        .then(setDirSuggestions)
        .catch(() => setDirSuggestions([]));
    }, 200);
    return () => clearTimeout(t);
  }, [userModalOpen, uRole, uPerms.files, uPerms.files_scope, uPerms.files_root]);

  const loadUsers = useCallback(async () => {
    if (!isAdmin) return;
    try {
      const list = await api.listUsers();
      setUsers(list);
    } catch {
      // ignore
    }
  }, [isAdmin]);

  useEffect(() => {
    loadUsers();
  }, [loadUsers]);

  const copyText = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedIp(text);
      setTimeout(() => setCopiedIp(null), 1600);
    } catch {
      // ignore
    }
  };

  const handleUpdateCredentials = async (e: FormEvent) => {
    e.preventDefault();
    setAuthMsg(null);
    if (!currentPassword) {
      setAuthMsg({ type: 'err', text: 'Informe a senha atual.' });
      return;
    }
    if (newPassword && newPassword.length < 4) {
      setAuthMsg({ type: 'err', text: 'A nova senha deve ter pelo menos 4 caracteres.' });
      return;
    }
    if (newPassword && newPassword !== confirmPassword) {
      setAuthMsg({ type: 'err', text: 'A confirmação da nova senha não coincide.' });
      return;
    }
    setSaving(true);
    try {
      const updated = await api.changePassword({
        current_password: currentPassword,
        new_username: newUsername.trim() || undefined,
        new_password: newPassword || undefined,
      });
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
      setAuthMsg({
        type: 'ok',
        text: 'Credenciais atualizadas! Outras sessões foram desconectadas.',
      });
      onAuthChanged(updated);
      loadUsers();
    } catch (err) {
      setAuthMsg({
        type: 'err',
        text: err instanceof Error ? err.message : 'Erro ao atualizar credenciais.',
      });
    } finally {
      setSaving(false);
    }
  };

  const openNewUser = () => {
    setEditingUser(null);
    setUName('');
    setUPass('');
    setURole('user');
    setUPerms({ ...CINEMA_PRESET });
    setUErr('');
    setUserModalOpen(true);
  };

  const openEditUser = (u: UserAccount) => {
    setEditingUser(u);
    setUName(u.username);
    setUPass('');
    setURole(u.role);
    setUPerms({ ...u.permissions });
    setUErr('');
    setUserModalOpen(true);
  };

  const handleSaveUser = async (e: FormEvent) => {
    e.preventDefault();
    setUErr('');
    if (!editingUser && uName.trim().length < 2) {
      setUErr('Usuário deve ter pelo menos 2 caracteres.');
      return;
    }
    if (!editingUser && uPass.length < 4) {
      setUErr('Senha inicial deve ter pelo menos 4 caracteres.');
      return;
    }
    if (editingUser && uPass && uPass.length < 4) {
      setUErr('Nova senha deve ter pelo menos 4 caracteres.');
      return;
    }
    setUSaving(true);
    try {
      const finalPerms: UserPermissions =
        uRole === 'admin' ? ADMIN_PERMS : uPerms;
      if (editingUser) {
        await api.updateUser(editingUser.username, {
          role: uRole,
          password: uPass || undefined,
          permissions: finalPerms,
          create_files_root: finalPerms.files_scope === 'custom' && uCreateRoot,
          scaffold_user_dirs: finalPerms.files_scope === 'custom' && uCreateRoot && uScaffoldDirs,
        });
      } else {
        await api.createUser({
          username: uName.trim(),
          password: uPass,
          role: uRole,
          permissions: finalPerms,
          create_files_root: finalPerms.files_scope === 'custom' && uCreateRoot,
          scaffold_user_dirs: finalPerms.files_scope === 'custom' && uCreateRoot && uScaffoldDirs,
        });
      }
      setUserModalOpen(false);
      await loadUsers();
    } catch (err) {
      setUErr(err instanceof Error ? err.message : 'Erro ao salvar usuário.');
    } finally {
      setUSaving(false);
    }
  };

  const handleDeleteUser = (u: UserAccount) => {
    setDeleteUserTarget(u);
  };

  const confirmDeleteUser = async () => {
    if (!deleteUserTarget) return;
    setDeleteUserBusy(true);
    try {
      await api.deleteUser(deleteUserTarget.username);
      setUserActionMsg({ type: 'ok', text: `Usuário '${deleteUserTarget.username}' excluído.` });
      setDeleteUserTarget(null);
      await loadUsers();
    } catch (err) {
      setUserActionMsg({
        type: 'err',
        text: err instanceof Error ? err.message : 'Erro ao excluir usuário.',
      });
    } finally {
      setDeleteUserBusy(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        {/* Hardware */}
        <div className="glass-card p-6">
          <div className="flex items-center gap-2.5 mb-4">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-sky-500/10 border border-sky-500/20">
              <Smartphone className="h-4 w-4 text-sky-400" />
            </div>
            <div>
              <h3 className="text-sm font-semibold text-zinc-100">Hardware & Sistema</h3>
              <p className="text-xs text-zinc-400">Informações do servidor Android</p>
            </div>
          </div>

          <dl className="grid grid-cols-2 gap-3 text-xs">
            {[
              ['Versão do Painel', `v${appVersion || telemetry?.app_version || '1.6.0'}`],
              ['Modelo', telemetry?.device.model ?? '—'],
              [
                'Android',
                telemetry
                  ? `${telemetry.device.android_version} (SDK ${telemetry.device.android_sdk})`
                  : '—',
              ],
              ['Arquitetura', telemetry?.device.arch ?? '—'],
              ['Núcleos CPU', telemetry ? String(telemetry.device.cpu_cores) : '—'],
              ['Python', telemetry?.device.python_version ?? '—'],
              ['Uptime', telemetry?.uptime.human ?? '—'],
              ['Kernel', telemetry?.device.kernel ?? '—'],
              ['Hostname', telemetry?.device.hostname ?? '—'],
            ].map(([label, value]) => (
              <div
                key={label}
                className="rounded-xl bg-[#0A0C12]/70 border border-white/[0.05] px-3 py-2.5"
              >
                <dt className="text-zinc-500">{label}</dt>
                <dd className="mt-0.5 font-mono text-zinc-200 truncate" title={value}>
                  {value}
                </dd>
              </div>
            ))}
          </dl>
        </div>

        {/* Rede */}
        <div className="glass-card p-6">
          <div className="flex items-center gap-2.5 mb-4">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-emerald-500/10 border border-emerald-500/20">
              <Network className="h-4 w-4 text-emerald-400" />
            </div>
            <div>
              <h3 className="text-sm font-semibold text-zinc-100">Rede & Portas</h3>
              <p className="text-xs text-zinc-400">IPs detectados e atalhos rápidos</p>
            </div>
          </div>

          <div className="space-y-2.5">
            {(telemetry?.network.interfaces ?? []).map((iface) => (
              <div
                key={`${iface.name}-${iface.ip}`}
                className="flex items-center justify-between rounded-xl bg-[#0A0C12]/70 border border-white/[0.05] px-3.5 py-2.5"
              >
                <div>
                  <div className="text-[11px] text-zinc-500 font-mono">{iface.name}</div>
                  <div className="text-sm font-mono text-zinc-100">{iface.ip}</div>
                </div>
                <button
                  type="button"
                  onClick={() => copyText(iface.ip)}
                  className="btn-secondary px-2.5 py-1.5 text-xs"
                >
                  {copiedIp === iface.ip ? (
                    <Check className="h-3.5 w-3.5 text-emerald-400" />
                  ) : (
                    <Copy className="h-3.5 w-3.5" />
                  )}
                </button>
              </div>
            ))}
          </div>

          <div className="mt-4 pt-4 border-t border-white/[0.06]">
            <div className="mb-2 text-[11px] font-medium text-zinc-400">
              Portas configuradas
            </div>
            <div className="flex flex-wrap gap-2">
              {services
                .filter((s) => s.port)
                .map((s) =>
                  s.internal_tab && onOpenTab ? (
                    <button
                      key={s.id}
                      type="button"
                      onClick={() => onOpenTab(s.internal_tab!)}
                      className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-500/10 border border-emerald-500/25 px-3 py-1.5 text-xs text-emerald-200 hover:bg-emerald-500/20"
                      title="Abrir interface integrada no S9 Deck"
                    >
                      <span className="font-mono text-emerald-400">:{s.port}</span>
                      <span>{s.name}</span>
                      <span className="text-[10px] text-emerald-300/80">(Deck)</span>
                    </button>
                  ) : s.url ? (
                    <a
                      key={s.id}
                      href={s.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1.5 rounded-xl bg-white/[0.04] border border-white/[0.08] px-3 py-1.5 text-xs text-zinc-200 hover:bg-white/[0.09]"
                    >
                      <span className="font-mono text-emerald-400">:{s.port}</span>
                      <span>{s.name}</span>
                      <ExternalLink className="h-3 w-3 text-zinc-500" />
                    </a>
                  ) : (
                    <span
                      key={s.id}
                      className="inline-flex items-center gap-1.5 rounded-xl bg-white/[0.03] border border-white/[0.06] px-3 py-1.5 text-xs text-zinc-400"
                    >
                      <span className="font-mono text-zinc-300">:{s.port}</span>
                      <span>{s.name}</span>
                    </span>
                  )
                )}
            </div>
          </div>
        </div>
      </div>

      {/* Aparência / Tema */}
      {(onThemeChange || onAccentChange) && (
        <div className="glass-card p-6 space-y-5">
          {onThemeChange && (
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div className="flex items-center gap-2.5">
                <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-amber-500/10 border border-amber-500/20">
                  {themeResolved === 'light' ? (
                    <Sun className="h-4 w-4 text-amber-500" />
                  ) : (
                    <Moon className="h-4 w-4 text-sky-400" />
                  )}
                </div>
                <div>
                  <h3 className="text-sm font-semibold text-zinc-100">Aparência</h3>
                  <p className="text-xs text-zinc-400">
                    Modo ativo:{' '}
                    <span className="font-medium text-zinc-200">
                      {themeResolved === 'dark' ? 'Escuro' : 'Claro'}
                    </span>
                    {themePref === 'system' ? ' (seguindo o sistema)' : ''}
                  </p>
                </div>
              </div>

              <div className="grid grid-cols-3 gap-1.5 rounded-xl border border-white/[0.08] bg-white/[0.04] p-1">
                {(
                  [
                    { id: 'system', label: 'Sistema', icon: Monitor },
                    { id: 'light', label: 'Claro', icon: Sun },
                    { id: 'dark', label: 'Escuro', icon: Moon },
                  ] as const
                ).map(({ id, label, icon: Icon }) => {
                  const active = themePref === id;
                  return (
                    <button
                      key={id}
                      type="button"
                      onClick={() => onThemeChange(id)}
                      className={`inline-flex items-center justify-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition ${
                        active
                          ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/35'
                          : 'text-zinc-400 border border-transparent hover:text-zinc-100'
                      }`}
                    >
                      <Icon className="h-3.5 w-3.5" />
                      <span>{label}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* Estilos prontos (1 clique) */}
          {onApplyPreset && (
            <div className={onThemeChange ? 'pt-4 border-t border-white/[0.06] space-y-2.5' : 'space-y-2.5'}>
              <div>
                <h4 className="text-xs font-medium text-zinc-200">Estilos prontos</h4>
                <p className="text-[11px] text-zinc-500">
                  Combinações equilibradas de cor, superfície e desempenho em um toque.
                </p>
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                {THEME_PRESETS.map((preset) => {
                  const active =
                    themePref === preset.theme &&
                    accent === preset.accent &&
                    surface === preset.surface &&
                    radius === preset.radius &&
                    density === preset.density &&
                    motion === preset.motion;
                  return (
                    <button
                      key={preset.id}
                      type="button"
                      onClick={() => onApplyPreset(preset)}
                      className={`rounded-xl border p-2.5 text-left transition active:scale-[0.98] ${
                        active
                          ? 'border-emerald-500/45 bg-emerald-500/12 text-zinc-100'
                          : 'border-white/[0.08] bg-white/[0.03] text-zinc-300 hover:bg-white/[0.07]'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="inline-flex items-center gap-1.5 min-w-0">
                          <span className="inline-flex -space-x-1 shrink-0">
                            <span
                              className="h-3.5 w-3.5 rounded-full ring-1 ring-white/25"
                              style={{ backgroundColor: preset.swatches[0] }}
                            />
                            <span
                              className="h-3.5 w-3.5 rounded-full ring-1 ring-white/25"
                              style={{ backgroundColor: preset.swatches[1] }}
                            />
                          </span>
                          <span className="text-xs font-semibold truncate">{preset.label}</span>
                        </span>
                        {active && <Check className="h-3.5 w-3.5 text-emerald-400 shrink-0" />}
                      </div>
                      <div className="mt-0.5 text-[10px] text-zinc-400 leading-snug truncate">
                        {preset.desc}
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {onAccentChange && (
            <div className="pt-4 border-t border-white/[0.06] space-y-2.5">
              <div>
                <h4 className="text-xs font-medium text-zinc-200">Cor de destaque (Tema)</h4>
                <p className="text-[11px] text-zinc-500">
                  Personaliza botões, abas ativas, barras de progresso e linha do tempo do player.
                </p>
              </div>
              <div className="flex flex-wrap gap-2">
                {ACCENT_THEMES.map((item) => {
                  const active = accent === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => onAccentChange(item.id)}
                      className={`inline-flex items-center gap-2 rounded-xl border px-3 py-1.5 text-xs font-medium transition active:scale-[0.97] ${
                        active
                          ? 'border-emerald-500/45 bg-emerald-500/15 text-emerald-300'
                          : 'border-white/[0.08] bg-white/[0.04] text-zinc-300 hover:bg-white/[0.08] hover:text-zinc-100'
                      }`}
                    >
                      <span
                        className="flex h-4 w-4 items-center justify-center rounded-full ring-1 ring-white/20"
                        style={{ backgroundColor: item.swatch }}
                      >
                        {active && (
                          <Check
                            className={`h-2.5 w-2.5 ${
                              item.darkCheck ? 'text-zinc-950' : 'text-white'
                            }`}
                            strokeWidth={3}
                          />
                        )}
                      </span>
                      <span>{item.label}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* Estilo de Superfície */}
          {onSurfaceChange && (
            <div className="pt-4 border-t border-white/[0.06] space-y-2.5">
              <div>
                <h4 className="text-xs font-medium text-zinc-200">Estilo de Superfície</h4>
                <p className="text-[11px] text-zinc-500">
                  Alterne entre vidro translúcido, fosco clássico, tons de estúdio, preto OLED ou sólido ultraleve.
                </p>
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                {SURFACE_STYLES.map((st) => {
                  const active = surface === st.id;
                  return (
                    <button
                      key={st.id}
                      type="button"
                      onClick={() => onSurfaceChange(st.id)}
                      className={`rounded-xl border p-2.5 text-left transition active:scale-[0.98] ${
                        active
                          ? 'border-emerald-500/45 bg-emerald-500/12 text-zinc-100'
                          : 'border-white/[0.08] bg-white/[0.03] text-zinc-300 hover:bg-white/[0.07]'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-1">
                        <span className="text-xs font-semibold">{st.label}</span>
                        {active && <Check className="h-3.5 w-3.5 text-emerald-400 shrink-0" />}
                      </div>
                      <div className="mt-0.5 text-[10px] text-zinc-400 leading-snug">{st.desc}</div>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* Cantos, Densidade & Animações */}
          {(onRadiusChange || onDensityChange || onMotionChange || onResetAppearance) && (
            <div className="pt-4 border-t border-white/[0.06] flex flex-col sm:flex-row sm:items-end justify-between gap-4">
              <div className="flex flex-wrap gap-4">
                {onRadiusChange && (
                  <div className="space-y-1.5">
                    <div className="text-xs font-medium text-zinc-200">Cantos dos cards</div>
                    <div className="inline-flex rounded-xl border border-white/[0.08] bg-white/[0.04] p-0.5">
                      {RADIUS_STYLES.map((r) => (
                        <button
                          key={r.id}
                          type="button"
                          onClick={() => onRadiusChange(r.id)}
                          className={`rounded-lg px-2.5 py-1 text-[11px] font-medium transition ${
                            radius === r.id
                              ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/35'
                              : 'text-zinc-400 border border-transparent hover:text-zinc-100'
                          }`}
                        >
                          {r.label}
                        </button>
                      ))}
                    </div>
                  </div>
                )}
                {onDensityChange && (
                  <div className="space-y-1.5">
                    <div className="text-xs font-medium text-zinc-200">Densidade</div>
                    <div className="inline-flex rounded-xl border border-white/[0.08] bg-white/[0.04] p-0.5">
                      {DENSITY_STYLES.map((d) => (
                        <button
                          key={d.id}
                          type="button"
                          onClick={() => onDensityChange(d.id)}
                          className={`rounded-lg px-2.5 py-1 text-[11px] font-medium transition ${
                            density === d.id
                              ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/35'
                              : 'text-zinc-400 border border-transparent hover:text-zinc-100'
                          }`}
                        >
                          {d.label}
                        </button>
                      ))}
                    </div>
                  </div>
                )}
                {onMotionChange && (
                  <div className="space-y-1.5">
                    <div className="text-xs font-medium text-zinc-200">Animações</div>
                    <div className="inline-flex rounded-xl border border-white/[0.08] bg-white/[0.04] p-0.5">
                      {MOTION_STYLES.map((m) => (
                        <button
                          key={m.id}
                          type="button"
                          onClick={() => onMotionChange(m.id)}
                          className={`rounded-lg px-2.5 py-1 text-[11px] font-medium transition ${
                            motion === m.id
                              ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/35'
                              : 'text-zinc-400 border border-transparent hover:text-zinc-100'
                          }`}
                        >
                          {m.label}
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </div>
              {onResetAppearance && (
                <button
                  type="button"
                  onClick={onResetAppearance}
                  className="btn-secondary py-1.5 px-3 text-xs self-start sm:self-auto"
                >
                  Restaurar padrão
                </button>
              )}
            </div>
          )}
        </div>
      )}

      {/* Ajuda, Tour & Manual */}
      {onOpenGuide && (
        <div className="glass-card p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-emerald-500/10 border border-emerald-500/20">
              <BookOpen className="h-4 w-4 text-emerald-400" />
            </div>
            <div>
              <h3 className="text-sm font-semibold text-zinc-100">Ajuda, Tour & Manual</h3>
              <p className="text-xs text-zinc-400">
                Reveja o tour de boas-vindas ou consulte o manual rápido de uso ({`v${appVersion || telemetry?.app_version || '1.6.0'}`}).
              </p>
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => onOpenGuide('tour')}
              className="btn-secondary py-1.5 px-3 text-xs"
            >
              <Compass className="h-3.5 w-3.5" />
              <span>Iniciar Tour</span>
            </button>
            <button
              type="button"
              onClick={() => onOpenGuide('manual')}
              className="btn-primary py-1.5 px-3 text-xs"
            >
              <BookOpen className="h-3.5 w-3.5" />
              <span>Manual de Uso</span>
            </button>
          </div>
        </div>
      )}

      {/* Velocidade da Rede & Qualidade de Vídeo */}
      <div className="glass-card p-6 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-start gap-2.5">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-sky-500/10 border border-sky-500/20">
              <Gauge className="h-4 w-4 text-sky-400" />
            </div>
            <div>
              <h3 className="text-sm font-semibold text-zinc-100">Velocidade da Rede & Qualidade de Vídeo</h3>
              <p className="text-xs text-zinc-400 mt-0.5">
                Mede a taxa real entre este dispositivo e o servidor (LAN ou Tailscale) para estimar o bitrate de vídeo ideal.
              </p>
            </div>
          </div>

          <button
            type="button"
            disabled={speedRunning}
            onClick={handleRunSpeedTest}
            className="btn-primary inline-flex items-center justify-center gap-1.5 px-4 py-2 text-xs shrink-0 disabled:opacity-50"
          >
            {speedRunning ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Gauge className="h-3.5 w-3.5" />
            )}
            <span>{speedRunning ? speedStep || 'Testando...' : 'Testar rede agora'}</span>
          </button>
        </div>

        {speedErr && (
          <div className="rounded-xl border border-red-500/25 bg-red-500/10 px-3 py-2 text-xs text-red-300">
            {speedErr}
          </div>
        )}

        {speedResult && (() => {
          const tiers = [
            { label: '720p HD', req: 5 },
            { label: '1080p Full HD', req: 12 },
            { label: '1080p Blu-Ray', req: 25 },
            { label: '4K Streaming', req: 35 },
            { label: '4K HDR Remux', req: 70 },
          ];
          const maxOk = [...tiers].reverse().find((t) => speedResult.download_mbps >= t.req * 1.25);
          return (
            <div className="space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div className="rounded-xl border border-white/[0.06] bg-[#0A0C12]/70 p-3.5">
                  <div className="flex items-center gap-1.5 text-[11px] text-zinc-400">
                    <ArrowDown className="h-3.5 w-3.5 text-emerald-400" /> Download (do servidor)
                  </div>
                  <div className="mt-1 font-mono text-xl font-semibold text-emerald-300">
                    {speedResult.download_mbps.toFixed(1)} <span className="text-xs font-normal text-zinc-400">Mbps</span>
                  </div>
                  <div className="font-mono text-[11px] text-zinc-500">
                    {speedResult.download_mbs.toFixed(1)} MB/s
                  </div>
                </div>
                <div className="rounded-xl border border-white/[0.06] bg-[#0A0C12]/70 p-3.5">
                  <div className="flex items-center gap-1.5 text-[11px] text-zinc-400">
                    <ArrowUp className="h-3.5 w-3.5 text-sky-400" /> Upload (para o servidor)
                  </div>
                  <div className="mt-1 font-mono text-xl font-semibold text-sky-300">
                    {speedResult.upload_mbps.toFixed(1)} <span className="text-xs font-normal text-zinc-400">Mbps</span>
                  </div>
                  <div className="font-mono text-[11px] text-zinc-500">
                    {speedResult.upload_mbs.toFixed(1)} MB/s
                  </div>
                </div>
                <div className="rounded-xl border border-white/[0.06] bg-[#0A0C12]/70 p-3.5">
                  <div className="text-[11px] text-zinc-400">Latência / Máx. ideal</div>
                  <div className="mt-1 font-mono text-xl font-semibold text-zinc-100">
                    {speedResult.ping_ms.toFixed(1)} <span className="text-xs font-normal text-zinc-400">ms</span>
                  </div>
                  <div className="text-[11px] text-emerald-300 font-medium">
                    {maxOk ? `Até ${maxOk.label}` : 'Abaixo de 720p estável'}
                  </div>
                </div>
              </div>

              <div className="flex flex-wrap gap-2">
                {tiers.map((t) => {
                  const ok = speedResult.download_mbps >= t.req * 1.25;
                  const tight = !ok && speedResult.download_mbps >= t.req;
                  return (
                    <span
                      key={t.label}
                      className={`inline-flex items-center gap-1.5 rounded-xl border px-2.5 py-1 text-[11px] font-medium ${
                        ok
                          ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300'
                          : tight
                          ? 'border-amber-500/30 bg-amber-500/10 text-amber-200'
                          : 'border-red-500/25 bg-red-500/10 text-red-300'
                      }`}
                    >
                      <span>{t.label}</span>
                      <span className="font-mono text-[10px] opacity-75">~{t.req} Mbps</span>
                    </span>
                  );
                })}
              </div>
            </div>
          );
        })()}
      </div>

      {/* Configurações Avançadas (permissionado: admin ou advanced_settings) */}
      {canAdvanced && (
      <div className="glass-card overflow-hidden">
        <button
          type="button"
          onClick={() => setShowAdvanced((o) => !o)}
          className="flex w-full items-center justify-between gap-3 p-5 sm:p-6 text-left transition hover:bg-white/[0.03]"
        >
          <div className="flex items-center gap-3 min-w-0">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-amber-500/10 border border-amber-500/20">
              <SlidersHorizontal className="h-4 w-4 text-amber-300" />
            </div>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="text-sm font-semibold text-zinc-100">Configurações Avançadas</h3>
                <span className="rounded-full border border-amber-500/25 bg-amber-500/10 px-2 py-0.5 text-[10px] font-medium text-amber-200">
                  Área técnica
                </span>
              </div>
              <p className="text-xs text-zinc-400 mt-0.5">
                Cache em disco, pré-geração em lote, ajustes de decodificação de mídia e gestão de usuários/permissões.
              </p>
            </div>
          </div>
          <ChevronDown
            className={`h-4 w-4 text-zinc-400 shrink-0 transition-transform ${showAdvanced ? 'rotate-180' : ''}`}
          />
        </button>

        {showAdvanced && (
          <div className="border-t border-white/[0.07] bg-[#090B10]/35 p-4 sm:p-5 space-y-3">
            <div className="rounded-xl border border-amber-500/25 bg-amber-500/10 px-3.5 py-2.5 text-xs text-amber-200">
              Toque em uma seção abaixo para expandir apenas o que deseja ajustar.
            </div>

      {/* Accordion 1: Cache de Miniaturas & Prévias */}
      <div className="glass-card overflow-hidden">
        <button
          type="button"
          onClick={() => toggleAdvSection('cache')}
          className="flex w-full items-center justify-between gap-3 p-4 sm:p-5 text-left transition hover:bg-white/[0.03]"
        >
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-violet-500/10 border border-violet-500/20">
              <HardDrive className="h-4 w-4 text-violet-400" />
            </div>
            <div className="min-w-0">
              <h3 className="text-sm font-semibold text-zinc-100">Cache de Miniaturas &amp; Prévias</h3>
              <p className="text-xs text-zinc-400 truncate">
                {cacheStats
                  ? `${formatBytes(cacheStats.total_bytes)} / ${formatBytes(cacheStats.max_bytes)} · limpeza e pré-geração`
                  : 'Limpeza e pré-geração em segundo plano'}
              </p>
            </div>
          </div>
          <ChevronDown
            className={`h-4 w-4 text-zinc-400 shrink-0 transition-transform ${
              openAdvSection === 'cache' ? 'rotate-180' : ''
            }`}
          />
        </button>
        {openAdvSection === 'cache' && (
        <div className="border-t border-white/[0.07] p-4 sm:p-6 space-y-5">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="flex items-start gap-2.5">
            <div>
              <p className="text-xs text-zinc-400">
                {cacheStats ? (
                  <>
                    <span className="font-mono text-zinc-200">{formatBytes(cacheStats.total_bytes)}</span>
                    {' / '}
                    <span className="font-mono">{formatBytes(cacheStats.max_bytes)}</span>
                    {' · '}
                    {cacheStats.thumbs_count} miniatura(s), {cacheStats.previews_count} prévia(s)
                    {cacheStats.vault_bytes > 0 && (
                      <> · Cofre: {formatBytes(cacheStats.vault_bytes)}</>
                    )}
                  </>
                ) : (
                  'Calculando uso de cache...'
                )}
              </p>
              {cacheMsg && (
                <p
                  className={`mt-1.5 text-xs ${
                    cacheMsg.type === 'ok' ? 'text-emerald-400' : 'text-red-400'
                  }`}
                >
                  {cacheMsg.text}
                </p>
              )}
            </div>
          </div>

          <button
            type="button"
            onClick={handleClearCache}
            disabled={
              cacheClearing ||
              Boolean(prewarmStatus?.running) ||
              (cacheStats !== null && cacheStats.total_bytes === 0 && cacheStats.files_count === 0)
            }
            className="btn-secondary inline-flex items-center justify-center gap-1.5 px-3.5 py-2 text-xs shrink-0 disabled:opacity-50"
          >
            {cacheClearing ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Trash2 className="h-3.5 w-3.5" />
            )}
            <span>{cacheClearing ? 'Limpando...' : 'Limpar cache'}</span>
          </button>
        </div>

        {/* Cache deste dispositivo (Navegador — S23 / PC) */}
        <div className="pt-4 border-t border-white/[0.06] flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="min-w-0 space-y-1">
            <div className="flex items-center gap-2">
              <Smartphone className="h-4 w-4 text-sky-400 shrink-0" />
              <span className="text-xs font-semibold text-zinc-200">
                Cache deste dispositivo (Navegador)
              </span>
            </div>
            <p className="text-[11px] text-zinc-400 font-mono">
              RAM da aba: {deviceCacheInfo.dirCount} pasta(s) · {deviceCacheInfo.previewCount} prévia(s) ({formatBytes(deviceCacheInfo.previewBytes)})
              {deviceCacheInfo.browserUsage !== null && (
                <>
                  {' '}· Origem: {formatBytes(deviceCacheInfo.browserUsage)}
                  {deviceCacheInfo.browserQuota !== null && deviceCacheInfo.browserQuota > 0
                    ? ` / ${formatBytes(deviceCacheInfo.browserQuota)}`
                    : ''}
                </>
              )}
            </p>
            <p className="text-[11px] text-zinc-500">
              O navegador gerencia e limita o cache HTTP automaticamente (só miniaturas, prévias e fotos até 25 MB; vídeos e Cofre ficam fora).
            </p>
            {deviceCacheMsg && (
              <p className="text-xs text-emerald-400">{deviceCacheMsg}</p>
            )}
          </div>

          <button
            type="button"
            onClick={handleClearDeviceCache}
            disabled={deviceCacheClearing}
            className="btn-secondary inline-flex items-center justify-center gap-1.5 px-3.5 py-2 text-xs shrink-0 disabled:opacity-50"
          >
            {deviceCacheClearing ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Trash2 className="h-3.5 w-3.5" />
            )}
            <span>{deviceCacheClearing ? 'Limpando...' : 'Limpar deste aparelho'}</span>
          </button>
        </div>

        {/* Pré-gerar pasta (somente Admin) */}
        {canAdvanced && (
          <div className="pt-4 border-t border-white/[0.06] space-y-3">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <FolderOpen className="h-4 w-4 text-emerald-400" />
                <div>
                  <div className="text-xs font-semibold text-zinc-200">
                    Pré-gerar miniaturas e prévias de uma pasta
                  </div>
                  <div className="text-[11px] text-zinc-400">
                    Gera em segundo plano (1 vídeo por vez) para deixar a navegação instantânea.
                  </div>
                </div>
              </div>

              <div className="inline-flex rounded-xl border border-white/[0.08] bg-white/[0.04] p-0.5 self-start sm:self-auto">
                {(
                  [
                    { id: 'server', label: 'Servidor' },
                    { id: 'vault', label: 'Cofre (Opção A)' },
                  ] as const
                ).map(({ id, label }) => (
                  <button
                    key={id}
                    type="button"
                    disabled={Boolean(prewarmStatus?.running)}
                    onClick={() => setPrewarmSource(id)}
                    className={`rounded-lg px-2.5 py-1 text-[11px] font-medium transition disabled:opacity-50 ${
                      prewarmSource === id
                        ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/35'
                        : 'text-zinc-400 border border-transparent hover:text-zinc-100'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>

            {prewarmSource === 'server' ? (
              <div className="space-y-2.5">
                <div className="flex flex-col sm:flex-row gap-2">
                  <div className="relative flex-1">
                    <input
                      type="text"
                      value={prewarmPath}
                      onFocus={() => setPrewarmFocus(true)}
                      onBlur={() => setTimeout(() => setPrewarmFocus(false), 180)}
                      onChange={(e) => setPrewarmPath(e.target.value)}
                      disabled={Boolean(prewarmStatus?.running)}
                      placeholder="~/Downloads/media"
                      className="input-glass w-full font-mono text-xs"
                    />
                    {prewarmFocus && prewarmSuggestions.length > 0 && !prewarmStatus?.running && (
                      <div className="absolute left-0 right-0 top-full z-20 mt-1 max-h-48 overflow-y-auto rounded-xl border border-white/[0.12] bg-[#0F1219] p-1 shadow-2xl">
                        {prewarmSuggestions.map((s) => (
                          <button
                            key={s}
                            type="button"
                            onMouseDown={(e) => {
                              e.preventDefault();
                              setPrewarmPath(s);
                              setPrewarmFocus(false);
                            }}
                            className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left font-mono text-[11px] text-zinc-200 hover:bg-emerald-500/15 hover:text-emerald-200"
                          >
                            <FolderOpen className="h-3 w-3 shrink-0 text-emerald-400" />
                            <span className="truncate">{s}</span>
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                  <button
                    type="button"
                    disabled={Boolean(prewarmStatus?.running)}
                    onClick={() => {
                      const next = !browseOpen;
                      setBrowseOpen(next);
                      if (next) loadBrowseDir(prewarmPath.trim() || undefined);
                    }}
                    className="btn-secondary inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs shrink-0 disabled:opacity-50"
                  >
                    <FolderOpen className="h-3.5 w-3.5 text-emerald-400" />
                    <span>{browseOpen ? 'Fechar explorador' : 'Explorar pastas'}</span>
                  </button>
                </div>

                {/* Atalhos rápidos */}
                <div className="flex flex-wrap gap-1.5">
                  {(prewarmBookmarks.length > 0
                    ? prewarmBookmarks.map((b) => ({ label: b.label, path: b.path }))
                    : [
                        { label: 'Mídia', path: '~/Downloads/media' },
                        { label: 'Downloads', path: '~/Downloads' },
                      ]
                  ).map((bm) => (
                    <button
                      key={bm.path}
                      type="button"
                      disabled={Boolean(prewarmStatus?.running)}
                      onClick={() => {
                        setPrewarmPath(bm.path);
                        if (browseOpen) loadBrowseDir(bm.path);
                      }}
                      className={`rounded-lg border px-2.5 py-1 text-[11px] transition disabled:opacity-50 ${
                        prewarmPath === bm.path
                          ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300'
                          : 'border-white/[0.08] bg-white/[0.03] text-zinc-300 hover:bg-white/[0.08]'
                      }`}
                    >
                      {bm.label}
                    </button>
                  ))}
                  <button
                    type="button"
                    disabled={Boolean(prewarmStatus?.running)}
                    onClick={() => {
                      setPrewarmPath('/storage/emulated/0/DCIM/Camera');
                      if (browseOpen) loadBrowseDir('/storage/emulated/0/DCIM/Camera');
                    }}
                    className={`rounded-lg border px-2.5 py-1 text-[11px] transition disabled:opacity-50 ${
                      prewarmPath === '/storage/emulated/0/DCIM/Camera'
                        ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300'
                        : 'border-white/[0.08] bg-white/[0.03] text-zinc-300 hover:bg-white/[0.08]'
                    }`}
                  >
                    Câmera
                  </button>
                </div>

                {/* Navegador visual inline */}
                {browseOpen && (
                  <div className="rounded-xl border border-white/[0.08] bg-[#0A0C12]/80 p-3 space-y-2">
                    <div className="flex items-center justify-between gap-2 text-[11px]">
                      <span className="truncate font-mono text-zinc-300" title={browsePath}>
                        {browsePath || 'Carregando...'}
                      </span>
                      <div className="flex items-center gap-1 shrink-0">
                        {browseParent && (
                          <button
                            type="button"
                            onClick={() => loadBrowseDir(browseParent)}
                            className="inline-flex items-center gap-1 rounded-md border border-white/[0.08] bg-white/[0.04] px-2 py-0.5 text-[10px] text-zinc-200 hover:bg-white/[0.1]"
                          >
                            <CornerLeftUp className="h-3 w-3" /> Subir
                          </button>
                        )}
                      </div>
                    </div>

                    {browseLoading ? (
                      <div className="flex items-center gap-2 py-3 text-xs text-zinc-400">
                        <Loader2 className="h-3.5 w-3.5 animate-spin text-emerald-400" />
                        Listando pastas...
                      </div>
                    ) : browseDirs.length === 0 ? (
                      <div className="py-2 text-[11px] text-zinc-500">
                        Nenhuma subpasta aqui — clique em <strong>Pré-gerar pasta</strong> para usar este caminho.
                      </div>
                    ) : (
                      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-1.5 max-h-48 overflow-y-auto">
                        {browseDirs.map((d) => (
                          <button
                            key={d.path}
                            type="button"
                            onClick={() => loadBrowseDir(d.path)}
                            className="flex items-center justify-between gap-1.5 rounded-lg border border-white/[0.06] bg-white/[0.03] px-2.5 py-1.5 text-left text-xs text-zinc-200 hover:border-emerald-500/35 hover:bg-emerald-500/10"
                          >
                            <span className="flex items-center gap-1.5 min-w-0">
                              <FolderOpen className="h-3.5 w-3.5 shrink-0 text-amber-300" />
                              <span className="truncate">{d.name}</span>
                            </span>
                            <ChevronRight className="h-3 w-3 shrink-0 text-zinc-500" />
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </div>
            ) : vaultUnlockedForPrewarm === false ? (
              <div className="flex items-center gap-2 rounded-xl border border-amber-500/25 bg-amber-500/10 px-3 py-2.5 text-xs text-amber-200">
                <Lock className="h-3.5 w-3.5 shrink-0 text-amber-400" />
                <span>
                  Destranque o Cofre na aba <strong>Cofre</strong> para pré-gerar pastas dele.
                </span>
              </div>
            ) : (
              <div className="space-y-2">
                <select
                  value={prewarmVaultPath}
                  onChange={(e) => setPrewarmVaultPath(e.target.value)}
                  disabled={Boolean(prewarmStatus?.running)}
                  className="input-glass w-full font-mono text-xs"
                >
                  {vaultDirs.map((d) => (
                    <option key={d || '__root__'} value={d}>
                      {d ? `/${d}` : '/ (Raiz do Espaço Isolado)'}
                    </option>
                  ))}
                </select>
                {vaultDirs.length > 1 && (
                  <div className="flex flex-wrap gap-1.5">
                    {vaultDirs.map((d) => (
                      <button
                        key={d || '__root_pill__'}
                        type="button"
                        disabled={Boolean(prewarmStatus?.running)}
                        onClick={() => setPrewarmVaultPath(d)}
                        className={`rounded-lg border px-2.5 py-1 font-mono text-[10px] transition disabled:opacity-50 ${
                          prewarmVaultPath === d
                            ? 'border-amber-500/40 bg-amber-500/15 text-amber-200'
                            : 'border-white/[0.08] bg-white/[0.03] text-zinc-300 hover:bg-white/[0.08]'
                        }`}
                      >
                        {d ? `/${d}` : '/ (Raiz)'}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}

            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-xs text-zinc-300">
                <label className="inline-flex items-center gap-1.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={prewarmRecursive}
                    disabled={Boolean(prewarmStatus?.running)}
                    onChange={(e) => setPrewarmRecursive(e.target.checked)}
                    className="rounded border-white/20 bg-white/5 text-emerald-500"
                  />
                  <span>Incluir subpastas</span>
                </label>
                <label className="inline-flex items-center gap-1.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={prewarmThumbs}
                    disabled={Boolean(prewarmStatus?.running)}
                    onChange={(e) => setPrewarmThumbs(e.target.checked)}
                    className="rounded border-white/20 bg-white/5 text-emerald-500"
                  />
                  <span>Miniaturas (fotos e vídeos)</span>
                </label>
                <label className="inline-flex items-center gap-1.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={prewarmPreviews}
                    disabled={Boolean(prewarmStatus?.running)}
                    onChange={(e) => setPrewarmPreviews(e.target.checked)}
                    className="rounded border-white/20 bg-white/5 text-emerald-500"
                  />
                  <span>Prévias animadas & barra de seek (vídeos)</span>
                </label>
              </div>

              {prewarmStatus?.running ? (
                <button
                  type="button"
                  onClick={handleCancelPrewarm}
                  className="btn-secondary inline-flex items-center justify-center gap-1.5 px-3.5 py-2 text-xs text-amber-300 border-amber-500/30 hover:bg-amber-500/10 shrink-0"
                >
                  <Square className="h-3 w-3 fill-current" />
                  <span>Cancelar</span>
                </button>
              ) : (
                <button
                  type="button"
                  onClick={handleStartPrewarm}
                  disabled={
                    prewarmStarting ||
                    (!prewarmThumbs && !prewarmPreviews) ||
                    (prewarmSource === 'vault' && vaultUnlockedForPrewarm !== true) ||
                    (prewarmSource === 'server' && !prewarmPath.trim())
                  }
                  className="btn-primary inline-flex items-center justify-center gap-1.5 px-3.5 py-2 text-xs shrink-0 disabled:opacity-50"
                >
                  {prewarmStarting ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Play className="h-3.5 w-3.5 fill-current" />
                  )}
                  <span>Pré-gerar pasta</span>
                </button>
              )}
            </div>

            {prewarmStatus && (prewarmStatus.running || prewarmStatus.finished_at !== null) && (
              <div className="rounded-xl border border-white/[0.06] bg-[#0A0C12]/60 p-3 space-y-2">
                <div className="flex items-center justify-between gap-2 text-xs">
                  <span className="truncate font-mono text-zinc-300">
                    {prewarmStatus.running
                      ? prewarmStatus.current_file || 'Processando...'
                      : `Concluído: ${prewarmStatus.path}`}
                  </span>
                  <span className="shrink-0 font-mono text-zinc-400">
                    {prewarmStatus.processed} / {prewarmStatus.total}
                    {prewarmStatus.total > 0
                      ? ` (${Math.round((prewarmStatus.processed / prewarmStatus.total) * 100)}%)`
                      : ''}
                  </span>
                </div>

                <div className="h-1.5 w-full overflow-hidden rounded-full bg-white/[0.08]">
                  <div
                    className={`h-full transition-all duration-300 ${
                      prewarmStatus.running ? 'bg-emerald-400' : 'bg-sky-400'
                    }`}
                    style={{
                      width: `${
                        prewarmStatus.total > 0
                          ? Math.min(100, (prewarmStatus.processed / prewarmStatus.total) * 100)
                          : prewarmStatus.running
                            ? 5
                            : 100
                      }%`,
                    }}
                  />
                </div>

                <div className="flex flex-wrap gap-2 text-[11px]">
                  <span className="rounded-md bg-emerald-500/10 border border-emerald-500/20 px-2 py-0.5 text-emerald-300">
                    {prewarmStatus.generated_thumbs} miniatura(s)
                  </span>
                  <span className="rounded-md bg-sky-500/10 border border-sky-500/20 px-2 py-0.5 text-sky-300">
                    {prewarmStatus.generated_previews} prévia(s)
                  </span>
                  <span className="rounded-md bg-white/[0.05] border border-white/[0.08] px-2 py-0.5 text-zinc-300">
                    {prewarmStatus.skipped} já em cache
                  </span>
                  {prewarmStatus.errors > 0 && (
                    <span className="rounded-md bg-red-500/10 border border-red-500/25 px-2 py-0.5 text-red-300">
                      {prewarmStatus.errors} erro(s)
                    </span>
                  )}
                </div>

                {prewarmStatus.last_error && (
                  <p className="text-[11px] text-amber-300">{prewarmStatus.last_error}</p>
                )}
              </div>
            )}
          </div>
        )}
        </div>
        )}
      </div>

      {/* Accordion 2: Configuração de Prévias, Grade & Privacidade */}
      {canAdvanced && mediaCfg && (
        <div className="glass-card overflow-hidden">
          <button
            type="button"
            onClick={() => toggleAdvSection('media')}
            className="flex w-full items-center justify-between gap-3 p-4 sm:p-5 text-left transition hover:bg-white/[0.03]"
          >
            <div className="flex items-center gap-2.5 min-w-0">
              <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-emerald-500/10 border border-emerald-500/20">
                <SlidersHorizontal className="h-4 w-4 text-emerald-400" />
              </div>
              <div className="min-w-0">
                <h3 className="text-sm font-semibold text-zinc-100">
                  Prévias, Grade &amp; Privacidade
                </h3>
                <p className="text-xs text-zinc-400 truncate">
                  Quadros, cache LRU, colunas da grade (Celular/PC), legendas e Cofre trancado
                </p>
              </div>
            </div>
            <ChevronDown
              className={`h-4 w-4 text-zinc-400 shrink-0 transition-transform ${
                openAdvSection === 'media' ? 'rotate-180' : ''
              }`}
            />
          </button>
          {openAdvSection === 'media' && (
        <form onSubmit={handleSaveMediaCfg} className="border-t border-white/[0.07] p-4 sm:p-6 space-y-5">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <p className="text-xs text-zinc-400">
              Ajustes globais de reprodução, densidade da grade e privacidade do Cofre (salva automaticamente nos toggles rápidos).
            </p>

            <button
              type="submit"
              disabled={mediaCfgSaving}
              className="btn-primary inline-flex items-center justify-center gap-1.5 px-4 py-2 text-xs shrink-0 disabled:opacity-50"
            >
              {mediaCfgSaving ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Save className="h-3.5 w-3.5" />
              )}
              <span>{mediaCfgSaving ? 'Salvando...' : 'Salvar'}</span>
            </button>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {/* Modo de quadros */}
            <div className="rounded-xl border border-white/[0.06] bg-[#0A0C12]/60 p-4 space-y-3">
              <div className="text-xs font-medium text-zinc-200">Quantidade de quadros</div>
              <div className="grid grid-cols-2 gap-1.5 rounded-lg border border-white/[0.08] bg-white/[0.04] p-0.5">
                {(
                  [
                    { id: 'auto', label: 'Dinâmico por duração' },
                    { id: 'fixed', label: 'Fixo' },
                  ] as const
                ).map(({ id, label }) => (
                  <button
                    key={id}
                    type="button"
                    onClick={() => setMediaCfg({ ...mediaCfg, frames_mode: id })}
                    className={`rounded-md px-2 py-1.5 text-[11px] font-medium transition ${
                      mediaCfg.frames_mode === id
                        ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/35'
                        : 'text-zinc-400 border border-transparent hover:text-zinc-100'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>

              {mediaCfg.frames_mode === 'auto' ? (
                <div className="grid grid-cols-2 gap-3 text-xs">
                  <label className="space-y-1">
                    <span className="text-zinc-400">Mínimo (4–48)</span>
                    <input
                      type="number"
                      min={4}
                      max={48}
                      value={mediaCfg.min_frames}
                      onChange={(e) => {
                        const v = Number(e.target.value);
                        setMediaCfg({
                          ...mediaCfg,
                          min_frames: v,
                          max_frames: Math.max(v, mediaCfg.max_frames),
                        });
                      }}
                      className="input-glass w-full font-mono text-xs"
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="text-zinc-400">Máximo (4–48)</span>
                    <input
                      type="number"
                      min={mediaCfg.min_frames}
                      max={48}
                      value={mediaCfg.max_frames}
                      onChange={(e) => setMediaCfg({ ...mediaCfg, max_frames: Number(e.target.value) })}
                      className="input-glass w-full font-mono text-xs"
                    />
                  </label>
                </div>
              ) : (
                <label className="block space-y-1 text-xs">
                  <span className="text-zinc-400">Quadros fixos por vídeo (4–48)</span>
                  <input
                    type="number"
                    min={4}
                    max={48}
                    value={mediaCfg.fixed_frames}
                    onChange={(e) => setMediaCfg({ ...mediaCfg, fixed_frames: Number(e.target.value) })}
                    className="input-glass w-full font-mono text-xs"
                  />
                </label>
              )}
            </div>

            {/* Qualidade e velocidade */}
            <div className="rounded-xl border border-white/[0.06] bg-[#0A0C12]/60 p-4 space-y-3">
              <div className="text-xs font-medium text-zinc-200">Qualidade & velocidade da geração</div>
              <div className="grid grid-cols-3 gap-1.5 rounded-lg border border-white/[0.08] bg-white/[0.04] p-0.5">
                {(
                  [
                    { id: 'fast', label: 'Rápida', sub: '160×120' },
                    { id: 'balanced', label: 'Equilibrada', sub: '200×150' },
                    { id: 'high', label: 'Alta', sub: '240×180' },
                  ] as const
                ).map(({ id, label, sub }) => (
                  <button
                    key={id}
                    type="button"
                    onClick={() => setMediaCfg({ ...mediaCfg, quality_preset: id })}
                    className={`rounded-md px-2 py-1.5 text-center transition ${
                      mediaCfg.quality_preset === id
                        ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/35'
                        : 'text-zinc-400 border border-transparent hover:text-zinc-100'
                    }`}
                  >
                    <div className="text-[11px] font-medium">{label}</div>
                    <div className="font-mono text-[9px] opacity-75">{sub}</div>
                  </button>
                ))}
              </div>

              <label className="block space-y-1 text-xs">
                <span className="text-zinc-400">Limite do cache em disco (20–500 MB)</span>
                <input
                  type="number"
                  min={20}
                  max={500}
                  value={mediaCfg.cache_max_mb}
                  onChange={(e) => setMediaCfg({ ...mediaCfg, cache_max_mb: Number(e.target.value) })}
                  className="input-glass w-full font-mono text-xs"
                />
              </label>
            </div>
          </div>

          <div className="rounded-xl border border-white/[0.06] bg-[#0A0C12]/60 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div className="flex-1 space-y-2">
              <div className="flex items-center justify-between gap-2 text-xs">
                <span className="font-medium text-zinc-200">Tempo por quadro</span>
                <span className="font-mono text-emerald-300">
                  {mediaCfg.frame_duration_ms === 0 ? 'Automático (280–420 ms)' : `${mediaCfg.frame_duration_ms} ms`}
                </span>
              </div>
              <div className="flex items-center gap-3">
                <label className="inline-flex items-center gap-1.5 text-xs text-zinc-300 shrink-0 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={mediaCfg.frame_duration_ms === 0}
                    onChange={(e) =>
                      setMediaCfg({ ...mediaCfg, frame_duration_ms: e.target.checked ? 0 : 350 })
                    }
                    className="rounded border-white/20 bg-white/5 text-emerald-500"
                  />
                  <span>Automático</span>
                </label>
                <input
                  type="range"
                  min={150}
                  max={700}
                  step={10}
                  disabled={mediaCfg.frame_duration_ms === 0}
                  value={mediaCfg.frame_duration_ms === 0 ? 350 : mediaCfg.frame_duration_ms}
                  onChange={(e) => setMediaCfg({ ...mediaCfg, frame_duration_ms: Number(e.target.value) })}
                  className="flex-1 accent-emerald-400 disabled:opacity-40 cursor-pointer"
                />
              </div>
            </div>

            <label className="inline-flex items-center gap-2 text-xs text-zinc-200 cursor-pointer shrink-0">
              <input
                type="checkbox"
                checked={mediaCfg.crossfade}
                onChange={(e) => setMediaCfg({ ...mediaCfg, crossfade: e.target.checked })}
                className="rounded border-white/20 bg-white/5 text-emerald-500"
              />
              <span>Crossfade suave entre quadros</span>
            </label>
          </div>

          {/* Cache automático inteligente (LRU) */}
          <div className="rounded-xl border border-white/[0.06] bg-[#0A0C12]/60 p-4 space-y-2.5">
            <div>
              <div className="text-xs font-medium text-zinc-200">Cache automático inteligente (LRU)</div>
              <p className="text-[11px] text-zinc-500 mt-0.5">
                Quando o cache atinge o limite máximo ({mediaCfg.cache_max_mb} MB), os itens mais antigos sem uso são sobrescritos automaticamente.
              </p>
            </div>
            <label className="flex items-start gap-2.5 text-xs text-zinc-200 cursor-pointer">
              <input
                type="checkbox"
                checked={Boolean(mediaCfg.auto_cache_on_open)}
                onChange={(e) =>
                  setMediaCfg({ ...mediaCfg, auto_cache_on_open: e.target.checked })
                }
                className="mt-0.5 h-3.5 w-3.5 rounded border-white/20 bg-white/5 accent-emerald-500 shrink-0"
              />
              <span>
                <strong>Gerar ao abrir pasta:</strong> enfileira miniaturas e prévias em segundo plano para os arquivos da pasta aberta (1 vídeo por vez; inclui Cofre Opção A, nunca Opção B AES-256).
              </span>
            </label>
            <label className="flex items-start gap-2.5 text-xs text-zinc-200 cursor-pointer">
              <input
                type="checkbox"
                checked={Boolean(mediaCfg.auto_cache_new_files)}
                onChange={(e) =>
                  setMediaCfg({ ...mediaCfg, auto_cache_new_files: e.target.checked })
                }
                className="mt-0.5 h-3.5 w-3.5 rounded border-white/20 bg-white/5 accent-emerald-500 shrink-0"
              />
              <span>
                <strong>Gerar para arquivos novos:</strong> cria cache automaticamente após uploads, downloads, torrents, importações para o Cofre Opção A e arquivos enviados via FTP em <code className="font-mono text-zinc-300">~/Downloads</code>.
              </span>
            </label>
          </div>

          {/* Legendas automáticas (Filmes & Séries) */}
          <div className="rounded-xl border border-white/[0.06] bg-[#0A0C12]/60 p-4 space-y-2.5">
            <div>
              <div className="text-xs font-medium text-zinc-200">Legendas automáticas (Filmes &amp; Séries)</div>
              <p className="text-[11px] text-zinc-500 mt-0.5">
                Quando ativado, verifica periódicamente vídeos sem legenda em <code className="font-mono text-zinc-300">~/Downloads/media</code> e baixa via OpenSubtitles salvando <code className="font-mono text-zinc-300">.srt</code> UTF-8 ao lado do arquivo (funciona no player do Deck e no Jellyfin).
              </p>
            </div>
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <label className="flex items-start gap-2.5 text-xs text-zinc-200 cursor-pointer">
                <input
                  type="checkbox"
                  checked={Boolean(mediaCfg.auto_subtitles)}
                  onChange={(e) =>
                    setMediaCfg({ ...mediaCfg, auto_subtitles: e.target.checked })
                  }
                  className="mt-0.5 h-3.5 w-3.5 rounded border-white/20 bg-white/5 accent-emerald-500 shrink-0"
                />
                <span>
                  <strong>Buscar legendas faltantes automaticamente</strong> em segundo plano
                </span>
              </label>
              <select
                value={mediaCfg.auto_subtitles_lang || 'pob'}
                disabled={!mediaCfg.auto_subtitles}
                onChange={(e) =>
                  setMediaCfg({ ...mediaCfg, auto_subtitles_lang: e.target.value })
                }
                className="input-dark text-xs py-1.5 sm:w-44 disabled:opacity-40"
              >
                <option value="pob">Português (BR)</option>
                <option value="por">Português (PT)</option>
                <option value="eng">Inglês (EN)</option>
                <option value="spa">Espanhol (ES)</option>
              </select>
            </div>
          </div>

          {/* Densidade da Grade (Arquivos & Cofre) */}
          <div className="rounded-xl border border-white/[0.06] bg-[#0A0C12]/60 p-4 space-y-3">
            <div>
              <div className="text-xs font-medium text-zinc-200">
                Colunas na visualização em Grade (Arquivos &amp; Cofre)
              </div>
              <p className="text-[11px] text-zinc-500 mt-0.5">
                Escolha quantos itens aparecem lado a lado no celular (vertical) e no computador. Aplicado imediatamente.
              </p>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
              <label className="space-y-1">
                <span className="text-zinc-400">Celular (vertical)</span>
                <select
                  value={mediaCfg.grid_cols_mobile || 'auto'}
                  onChange={(e) => {
                    const val = e.target.value as GridColsMobile;
                    quickSaveMediaPatch(
                      { grid_cols_mobile: val },
                      val === 'auto'
                        ? 'Grade mobile definida para Automático.'
                        : `Grade mobile definida para ${val} coluna(s).`
                    );
                  }}
                  className="input-dark py-1.5 text-xs"
                >
                  <option value="auto">Automático (padrão: 2)</option>
                  <option value="1">1 por linha (maior)</option>
                  <option value="2">2 por linha</option>
                  <option value="3">3 por linha (compacto)</option>
                  <option value="4">4 por linha (bem compacto)</option>
                </select>
              </label>
              <label className="space-y-1">
                <span className="text-zinc-400">Desktop / Tablet</span>
                <select
                  value={mediaCfg.grid_cols_desktop || 'auto'}
                  onChange={(e) => {
                    const val = e.target.value as GridColsDesktop;
                    quickSaveMediaPatch(
                      { grid_cols_desktop: val },
                      val === 'auto'
                        ? 'Grade desktop definida para Automático.'
                        : `Grade desktop definida para ${val} colunas.`
                    );
                  }}
                  className="input-dark py-1.5 text-xs"
                >
                  <option value="auto">Automático (padrão: 3–5)</option>
                  <option value="3">3 colunas (miniaturas grandes)</option>
                  <option value="4">4 colunas</option>
                  <option value="5">5 colunas</option>
                  <option value="6">6 colunas (compacto)</option>
                </select>
              </label>
            </div>
          </div>

          {/* Cofre trancado na Análise de Armazenamento */}
          <div className="rounded-xl border border-white/[0.06] bg-[#0A0C12]/60 p-4 space-y-2.5">
            <div>
              <div className="text-xs font-medium text-zinc-200">
                Cofre trancado na Análise de Armazenamento
              </div>
              <p className="text-[11px] text-zinc-500 mt-0.5">
                Define como o espaço ocupado pelo Cofre é tratado quando ele está <strong>trancado</strong>. Salva automaticamente ao selecionar.
              </p>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
              <label
                className={`flex items-start gap-2.5 rounded-xl border p-3 cursor-pointer transition ${
                  (mediaCfg.vault_locked_storage_mode || 'cache') === 'cache'
                    ? 'border-emerald-500/40 bg-emerald-500/10 text-zinc-100'
                    : 'border-white/[0.07] bg-white/[0.02] text-zinc-400 hover:bg-white/[0.04]'
                }`}
              >
                <input
                  type="radio"
                  name="vaultLockedStorageMode"
                  checked={(mediaCfg.vault_locked_storage_mode || 'cache') === 'cache'}
                  onChange={() =>
                    quickSaveMediaPatch(
                      { vault_locked_storage_mode: 'cache' },
                      'Salvo: Cofre trancado será somado em "Cache & Sistema".'
                    )
                  }
                  className="mt-0.5 accent-emerald-500 shrink-0"
                />
                <span>
                  <strong className="block text-zinc-100">Somar em &quot;Cache &amp; Sistema&quot;</strong>
                  <span className="text-[11px] text-zinc-400">
                    Disfarça o tamanho do Cofre dentro da categoria de cache.
                  </span>
                </span>
              </label>
              <label
                className={`flex items-start gap-2.5 rounded-xl border p-3 cursor-pointer transition ${
                  mediaCfg.vault_locked_storage_mode === 'hidden'
                    ? 'border-emerald-500/40 bg-emerald-500/10 text-zinc-100'
                    : 'border-white/[0.07] bg-white/[0.02] text-zinc-400 hover:bg-white/[0.04]'
                }`}
              >
                <input
                  type="radio"
                  name="vaultLockedStorageMode"
                  checked={mediaCfg.vault_locked_storage_mode === 'hidden'}
                  onChange={() =>
                    quickSaveMediaPatch(
                      { vault_locked_storage_mode: 'hidden' },
                      'Salvo: Cofre trancado oculto completamente da análise.'
                    )
                  }
                  className="mt-0.5 accent-emerald-500 shrink-0"
                />
                <span>
                  <strong className="block text-zinc-100">Ocultar completamente</strong>
                  <span className="text-[11px] text-zinc-400">
                    Não soma nem menciona o Cofre nem no cache (ideal p/ arquivos grandes).
                  </span>
                </span>
              </label>
            </div>
          </div>

          {/* Conflito de maiúsculas/minúsculas ao mover */}
          <div className="rounded-xl border border-white/[0.06] bg-[#0A0C12]/60 p-4">
            <label className="flex items-start justify-between gap-3 cursor-pointer">
              <div className="space-y-0.5">
                <div className="text-xs font-medium text-zinc-200">
                  Conflito de maiúsculas/minúsculas ao mover (<code>abc.mp4</code> vs <code>ABC.mp4</code>)
                </div>
                <p className="text-[11px] text-zinc-500">
                  Por padrão, no Linux e no Cofre arquivos que diferem apenas em maiúsculas/minúsculas coexistem. Ative para tratá-los como conflito e enviar para revisão.
                </p>
              </div>
              <input
                type="checkbox"
                checked={Boolean(mediaCfg.move_case_insensitive_conflict)}
                onChange={(e) => {
                  const checked = e.target.checked;
                  quickSaveMediaPatch(
                    { move_case_insensitive_conflict: checked },
                    checked
                      ? 'Salvo: nomes que mudam só maiúsc./minúsc. serão enviados para revisão.'
                      : 'Salvo: nomes com maiúsc./minúsc. diferentes voltarão a coexistir.'
                  );
                }}
                className="mt-1 h-4 w-4 accent-emerald-500 shrink-0"
              />
            </label>
          </div>

          {/* Lixeira (Arquivos & Cofre) */}
          <div className="rounded-xl border border-white/[0.06] bg-[#0A0C12]/60 p-4 space-y-3">
            <label className="flex items-start justify-between gap-3 cursor-pointer">
              <div className="space-y-0.5">
                <div className="text-xs font-medium text-zinc-200">
                  Lixeira (Arquivos &amp; Cofre Opção A)
                </div>
                <p className="text-[11px] text-zinc-500">
                  Envia itens excluídos para uma Lixeira com exclusão automática após o prazo abaixo. A Lixeira do Cofre fica isolada e totalmente invisível enquanto ele estiver trancado.
                </p>
              </div>
              <input
                type="checkbox"
                checked={mediaCfg.trash_enabled !== false}
                onChange={(e) =>
                  quickSaveMediaPatch(
                    { trash_enabled: e.target.checked },
                    e.target.checked
                      ? 'Lixeira ativada para Arquivos e Cofre (Opção A).'
                      : 'Lixeira desativada: exclusões serão permanentes.'
                  )
                }
                className="mt-1 h-4 w-4 accent-emerald-500 shrink-0"
              />
            </label>
            {mediaCfg.trash_enabled !== false && (
              <div className="flex flex-wrap items-center gap-2 pt-1 border-t border-white/[0.06]">
                <span className="text-[11px] text-zinc-400">Apagar automaticamente após:</span>
                {[7, 15, 30, 60, 90].map((d) => (
                  <button
                    key={d}
                    type="button"
                    onClick={() =>
                      quickSaveMediaPatch(
                        { trash_retention_days: d },
                        `Lixeira configurada para apagar após ${d} dias.`
                      )
                    }
                    className={`rounded-lg border px-2.5 py-1 font-mono text-[11px] transition ${
                      (mediaCfg.trash_retention_days || 30) === d
                        ? 'border-emerald-500/45 bg-emerald-500/15 text-emerald-300'
                        : 'border-white/[0.08] bg-white/[0.03] text-zinc-300 hover:bg-white/[0.08]'
                    }`}
                  >
                    {d}d
                  </button>
                ))}
                <input
                  type="number"
                  min={1}
                  max={365}
                  value={mediaCfg.trash_retention_days || 30}
                  onChange={(e) => {
                    const n = Math.max(1, Math.min(365, Number(e.target.value) || 30));
                    setMediaCfg({ ...mediaCfg, trash_retention_days: n });
                  }}
                  className="input-glass w-20 py-1 px-2 text-center font-mono text-xs"
                  aria-label="Dias de retenção na Lixeira"
                />
                <span className="text-[11px] text-zinc-500">dias</span>
              </div>
            )}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
            {mediaCfgMsg ? (
              <p className={`text-xs ${mediaCfgMsg.type === 'ok' ? 'text-emerald-400' : 'text-red-400'}`}>
                {mediaCfgMsg.text}
              </p>
            ) : (
              <span />
            )}
            <button
              type="submit"
              disabled={mediaCfgSaving}
              className="btn-primary inline-flex items-center justify-center gap-1.5 px-4 py-2 text-xs shrink-0 disabled:opacity-50"
            >
              {mediaCfgSaving ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Save className="h-3.5 w-3.5" />
              )}
              <span>{mediaCfgSaving ? 'Salvando...' : 'Salvar ajustes'}</span>
            </button>
          </div>
        </form>
          )}
        </div>
      )}

      {/* Accordion 2B: Análise Visual & Cortes (Duplicados) */}
      {canAdvanced && mediaCfg && (
        <div className="glass-card overflow-hidden">
          <button
            type="button"
            onClick={() => toggleAdvSection('duplicates')}
            className="flex w-full items-center justify-between gap-3 p-4 sm:p-5 text-left transition hover:bg-white/[0.03]"
          >
            <div className="flex items-center gap-2.5 min-w-0">
              <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-amber-500/15 border border-amber-500/25">
                <Scissors className="h-4 w-4 text-amber-300" />
              </div>
              <div className="min-w-0">
                <h3 className="text-sm font-semibold text-zinc-100">
                  Análise Visual &amp; Cortes (Duplicados)
                </h3>
                <p className="text-xs text-zinc-400 truncate">
                  Assinatura 128-bit + cor, detecção de cortes de vídeo e varredura em 2º plano
                </p>
              </div>
            </div>
            <ChevronDown
              className={`h-4 w-4 text-zinc-400 shrink-0 transition-transform ${
                openAdvSection === 'duplicates' ? 'rotate-180' : ''
              }`}
            />
          </button>
          {openAdvSection === 'duplicates' && (
            <div className="border-t border-white/[0.07] p-4 sm:p-6 space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <label className="flex items-start justify-between gap-3 rounded-xl border border-white/[0.06] bg-[#0A0C12]/60 p-3.5 cursor-pointer">
                  <div className="space-y-0.5">
                    <div className="text-xs font-medium text-zinc-200">
                      Detectar cortes e trechos de vídeo
                    </div>
                    <p className="text-[11px] text-zinc-500">
                      Identifica clipes curtos (ex.: 2 min) extraídos de vídeos maiores (ex.: 10 min) e alinha automaticamente no comparador.
                    </p>
                  </div>
                  <input
                    type="checkbox"
                    checked={mediaCfg.dup_detect_clips !== false}
                    onChange={(e) =>
                      quickSaveMediaPatch(
                        { dup_detect_clips: e.target.checked },
                        e.target.checked
                          ? 'Detecção de cortes ativada.'
                          : 'Detecção de cortes desativada.'
                      )
                    }
                    className="mt-1 h-4 w-4 accent-emerald-500 shrink-0"
                  />
                </label>

                <label className="flex items-start justify-between gap-3 rounded-xl border border-white/[0.06] bg-[#0A0C12]/60 p-3.5 cursor-pointer">
                  <div className="space-y-0.5">
                    <div className="text-xs font-medium text-zinc-200">
                      Varredura visual em 2º plano
                    </div>
                    <p className="text-[11px] text-zinc-500">
                      Permite analisar pastas grandes (inclusive do Cofre) sem travar a interface, mostrando progresso em tempo real.
                    </p>
                  </div>
                  <input
                    type="checkbox"
                    checked={mediaCfg.dup_bg_scan_enabled !== false}
                    onChange={(e) =>
                      quickSaveMediaPatch(
                        { dup_bg_scan_enabled: e.target.checked },
                        e.target.checked
                          ? 'Varredura em 2º plano habilitada.'
                          : 'Varredura em 2º plano desabilitada.'
                      )
                    }
                    className="mt-1 h-4 w-4 accent-emerald-500 shrink-0"
                  />
                </label>
              </div>

              <div className="rounded-xl border border-white/[0.06] bg-[#0A0C12]/60 p-4 space-y-2.5">
                <div>
                  <div className="text-xs font-medium text-zinc-200">
                    Precisão da comparação visual (128-bit H+V + cor)
                  </div>
                  <p className="text-[11px] text-zinc-500 mt-0.5">
                    Define quão parecidos estrutura e cor precisam ser para agrupar fotos, vídeos ou cortes.
                  </p>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 text-xs">
                  {(
                    [
                      { id: 'strict', label: 'Restrito (~92%)', desc: 'Quase zero falso positivo' },
                      { id: 'balanced', label: 'Equilibrado (~86%)', desc: 'Recomendado p/ upscales e cortes' },
                      { id: 'broad', label: 'Amplo (~80%)', desc: 'Captura recompressões fortes' },
                    ] as const
                  ).map((opt) => {
                    const active = (mediaCfg.dup_visual_sensitivity || 'balanced') === opt.id;
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() =>
                          quickSaveMediaPatch(
                            { dup_visual_sensitivity: opt.id },
                            `Precisão visual definida para: ${opt.label}`
                          )
                        }
                        className={`rounded-xl border p-2.5 text-left transition ${
                          active
                            ? 'border-emerald-500/45 bg-emerald-500/12 text-zinc-100'
                            : 'border-white/[0.07] bg-white/[0.02] text-zinc-400 hover:bg-white/[0.04]'
                        }`}
                      >
                        <strong className="block text-xs">{opt.label}</strong>
                        <span className="text-[10px] opacity-80">{opt.desc}</span>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Start deep background visual scan from Advanced Settings */}
              <div className="rounded-xl border border-white/[0.06] bg-[#0A0C12]/60 p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2 text-xs font-medium text-zinc-200">
                    <Sparkles className="h-3.5 w-3.5 text-sky-400" />
                    Iniciar varredura visual profunda em 2º plano
                  </div>
                  {canVaultPerm && (
                    <div className="inline-flex rounded-lg border border-white/[0.08] bg-white/[0.04] p-0.5 text-[11px]">
                      <button
                        type="button"
                        onClick={() => setDupBgSource('server')}
                        className={`rounded-md px-2.5 py-0.5 font-medium transition ${
                          dupBgSource === 'server' ? 'bg-sky-500/20 text-sky-200' : 'text-zinc-400'
                        }`}
                      >
                        Servidor
                      </button>
                      <button
                        type="button"
                        onClick={() => setDupBgSource('vault')}
                        className={`inline-flex items-center gap-1 rounded-md px-2.5 py-0.5 font-medium transition ${
                          dupBgSource === 'vault' ? 'bg-amber-500/20 text-amber-200' : 'text-zinc-400'
                        }`}
                      >
                        <Lock className="h-3 w-3" />
                        Cofre
                      </button>
                    </div>
                  )}
                </div>

                {dupBgSource === 'server' ? (
                  <div className="space-y-2.5">
                    <div className="flex flex-col sm:flex-row gap-2">
                      <div className="relative flex-1">
                        <input
                          type="text"
                          value={dupBgPath}
                          onFocus={() => setDupBgFocus(true)}
                          onBlur={() => setTimeout(() => setDupBgFocus(false), 180)}
                          onChange={(e) => setDupBgPath(e.target.value)}
                          disabled={dupBgStatus?.status === 'running'}
                          placeholder="~/Downloads"
                          className="input-glass w-full font-mono text-xs"
                        />
                        {dupBgFocus &&
                          dupBgSuggestions.length > 0 &&
                          dupBgStatus?.status !== 'running' && (
                            <div className="absolute left-0 right-0 top-full z-20 mt-1 max-h-48 overflow-y-auto rounded-xl border border-white/[0.12] bg-[#0F1219] p-1 shadow-2xl">
                              {dupBgSuggestions.map((s) => (
                                <button
                                  key={s}
                                  type="button"
                                  onMouseDown={(e) => {
                                    e.preventDefault();
                                    setDupBgPath(s);
                                    setDupBgFocus(false);
                                  }}
                                  className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left font-mono text-[11px] text-zinc-200 hover:bg-emerald-500/15 hover:text-emerald-200"
                                >
                                  <FolderOpen className="h-3 w-3 shrink-0 text-emerald-400" />
                                  <span className="truncate">{s}</span>
                                </button>
                              ))}
                            </div>
                          )}
                      </div>
                      <button
                        type="button"
                        disabled={dupBgStatus?.status === 'running'}
                        onClick={() => {
                          const next = !dupBgBrowseOpen;
                          setDupBgBrowseOpen(next);
                          if (next) loadDupBgBrowseDir(dupBgPath.trim() || undefined);
                        }}
                        className="btn-secondary inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs shrink-0 disabled:opacity-50"
                      >
                        <FolderOpen className="h-3.5 w-3.5 text-emerald-400" />
                        <span>{dupBgBrowseOpen ? 'Fechar explorador' : 'Explorar pastas'}</span>
                      </button>
                    </div>

                    <div className="flex flex-wrap gap-1.5">
                      {(prewarmBookmarks.length > 0
                        ? prewarmBookmarks.map((b) => ({ label: b.label, path: b.path }))
                        : [
                            { label: 'Mídia', path: '~/Downloads/media' },
                            { label: 'Downloads', path: '~/Downloads' },
                          ]
                      ).map((bm) => (
                        <button
                          key={bm.path}
                          type="button"
                          disabled={dupBgStatus?.status === 'running'}
                          onClick={() => {
                            setDupBgPath(bm.path);
                            if (dupBgBrowseOpen) loadDupBgBrowseDir(bm.path);
                          }}
                          className={`rounded-lg border px-2.5 py-1 text-[11px] transition disabled:opacity-50 ${
                            dupBgPath === bm.path
                              ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300'
                              : 'border-white/[0.08] bg-white/[0.03] text-zinc-300 hover:bg-white/[0.08]'
                          }`}
                        >
                          {bm.label}
                        </button>
                      ))}
                      <button
                        type="button"
                        disabled={dupBgStatus?.status === 'running'}
                        onClick={() => {
                          setDupBgPath('/storage/emulated/0/DCIM/Camera');
                          if (dupBgBrowseOpen) loadDupBgBrowseDir('/storage/emulated/0/DCIM/Camera');
                        }}
                        className={`rounded-lg border px-2.5 py-1 text-[11px] transition disabled:opacity-50 ${
                          dupBgPath === '/storage/emulated/0/DCIM/Camera'
                            ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300'
                            : 'border-white/[0.08] bg-white/[0.03] text-zinc-300 hover:bg-white/[0.08]'
                        }`}
                      >
                        Câmera
                      </button>
                    </div>

                    {dupBgBrowseOpen && (
                      <div className="rounded-xl border border-white/[0.08] bg-[#0A0C12]/80 p-3 space-y-2">
                        <div className="flex items-center justify-between gap-2 text-[11px]">
                          <span className="truncate font-mono text-zinc-300" title={dupBgBrowsePath}>
                            {dupBgBrowsePath || 'Carregando...'}
                          </span>
                          {dupBgBrowseParent && (
                            <button
                              type="button"
                              onClick={() => loadDupBgBrowseDir(dupBgBrowseParent)}
                              className="inline-flex items-center gap-1 rounded-md border border-white/[0.08] bg-white/[0.04] px-2 py-0.5 text-[10px] text-zinc-200 hover:bg-white/[0.1] shrink-0"
                            >
                              <CornerLeftUp className="h-3 w-3" /> Subir
                            </button>
                          )}
                        </div>
                        {dupBgBrowseLoading ? (
                          <div className="flex items-center gap-2 py-3 text-xs text-zinc-400">
                            <Loader2 className="h-3.5 w-3.5 animate-spin text-emerald-400" />
                            Listando pastas...
                          </div>
                        ) : dupBgBrowseDirs.length === 0 ? (
                          <div className="py-2 text-[11px] text-zinc-500">
                            Nenhuma subpasta aqui — clique em <strong>Iniciar análise</strong> para usar este caminho.
                          </div>
                        ) : (
                          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-1.5 max-h-48 overflow-y-auto">
                            {dupBgBrowseDirs.map((d) => (
                              <button
                                key={d.path}
                                type="button"
                                onClick={() => loadDupBgBrowseDir(d.path)}
                                className="flex items-center justify-between gap-1.5 rounded-lg border border-white/[0.06] bg-white/[0.03] px-2.5 py-1.5 text-left text-xs text-zinc-200 hover:border-emerald-500/35 hover:bg-emerald-500/10"
                              >
                                <span className="flex items-center gap-1.5 min-w-0">
                                  <FolderOpen className="h-3.5 w-3.5 shrink-0 text-amber-300" />
                                  <span className="truncate">{d.name}</span>
                                </span>
                                <ChevronRight className="h-3 w-3 shrink-0 text-zinc-500" />
                              </button>
                            ))}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                ) : dupBgVaultUnlocked === null ? (
                  <div className="flex items-center gap-2 rounded-xl border border-white/[0.08] bg-white/[0.03] px-3 py-2.5 text-xs text-zinc-400">
                    <Loader2 className="h-3.5 w-3.5 animate-spin text-amber-400" />
                    <span>Verificando status do Cofre...</span>
                  </div>
                ) : dupBgVaultUnlocked === false ? (
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-500/25 bg-amber-500/10 px-3 py-2.5 text-xs text-amber-200">
                    <div className="flex items-center gap-2 min-w-0">
                      <Lock className="h-3.5 w-3.5 shrink-0 text-amber-400" />
                      <span>
                        Destranque o Cofre na aba <strong>Cofre</strong> para escolher pastas dele e iniciar a varredura visual.
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={checkDupBgVault}
                      className="inline-flex items-center gap-1 rounded-lg border border-amber-500/35 bg-amber-500/15 px-2.5 py-1 text-[11px] font-medium text-amber-100 hover:bg-amber-500/25 shrink-0"
                    >
                      <RefreshCw className="h-3 w-3" />
                      Atualizar status
                    </button>
                  </div>
                ) : (
                  (() => {
                    const q = dupBgVaultFilter.trim().toLowerCase();
                    const filteredVaultDirs = dupBgVaultDirs.filter((d) => {
                      if (!q) return true;
                      const label = d ? `/${d}` : '/ (raiz do espaço isolado)';
                      return label.toLowerCase().includes(q);
                    });
                    return (
                      <div className="space-y-2">
                        <div className="relative">
                          <Search className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-zinc-500" />
                          <input
                            type="text"
                            value={dupBgVaultFilter}
                            onChange={(e) => setDupBgVaultFilter(e.target.value)}
                            disabled={dupBgStatus?.status === 'running'}
                            placeholder="Pesquisar pasta do Cofre..."
                            className="input-glass w-full pl-9 text-xs"
                          />
                        </div>
                        <select
                          value={dupBgVaultPath}
                          onChange={(e) => setDupBgVaultPath(e.target.value)}
                          disabled={dupBgStatus?.status === 'running'}
                          className="input-glass w-full font-mono text-xs"
                        >
                          {filteredVaultDirs.length === 0 ? (
                            <option value={dupBgVaultPath}>Nenhuma pasta encontrada para &quot;{dupBgVaultFilter}&quot;</option>
                          ) : (
                            filteredVaultDirs.map((d) => (
                              <option key={d || '__dup_vault_root__'} value={d}>
                                {d ? `/${d}` : '/ (Raiz do Espaço Isolado)'}
                              </option>
                            ))
                          )}
                        </select>
                        {filteredVaultDirs.length > 0 && (
                          <div className="flex flex-wrap gap-1.5 max-h-36 overflow-y-auto">
                            {filteredVaultDirs.map((d) => (
                              <button
                                key={d || '__dup_vault_pill__'}
                                type="button"
                                disabled={dupBgStatus?.status === 'running'}
                                onClick={() => setDupBgVaultPath(d)}
                                className={`rounded-lg border px-2.5 py-1 font-mono text-[10px] transition disabled:opacity-50 ${
                                  dupBgVaultPath === d
                                    ? 'border-amber-500/40 bg-amber-500/15 text-amber-200'
                                    : 'border-white/[0.08] bg-white/[0.03] text-zinc-300 hover:bg-white/[0.08]'
                                }`}
                              >
                                {d ? `/${d}` : '/ (Raiz)'}
                              </button>
                            ))}
                          </div>
                        )}
                      </div>
                    );
                  })()
                )}

                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-3">
                    <label className="inline-flex items-center gap-2 text-xs text-zinc-300 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={dupBgRecursive}
                        disabled={
                          dupBgStatus?.status === 'running' ||
                          (dupBgSource === 'vault' && dupBgVaultUnlocked !== true)
                        }
                        onChange={(e) => setDupBgRecursive(e.target.checked)}
                        className="accent-emerald-500"
                      />
                      Incluir subpastas
                    </label>
                    <label
                      className="inline-flex items-center gap-2 text-xs text-zinc-300 cursor-pointer"
                      title="Recalcula hashes SHA-256, dHash 128-bit, timeline de vídeo e integridade do zero"
                    >
                      <input
                        type="checkbox"
                        checked={dupBgForceRefresh}
                        disabled={
                          dupBgStatus?.status === 'running' ||
                          (dupBgSource === 'vault' && dupBgVaultUnlocked !== true)
                        }
                        onChange={(e) => setDupBgForceRefresh(e.target.checked)}
                        className="accent-sky-500"
                      />
                      Ignorar cache (novo scan)
                    </label>
                  </div>
                  {dupBgStatus?.status === 'running' &&
                  (dupBgSource === 'server' || dupBgVaultUnlocked === true) ? (
                    <button
                      type="button"
                      onClick={handleCancelDupBg}
                      className="btn-danger py-1.5 px-3 text-xs"
                    >
                      <Square className="h-3 w-3 fill-current" />
                      Cancelar
                    </button>
                  ) : (
                    <button
                      type="button"
                      disabled={
                        dupBgStarting ||
                        mediaCfg.dup_bg_scan_enabled === false ||
                        (dupBgSource === 'vault' && dupBgVaultUnlocked !== true) ||
                        (dupBgSource === 'server' && !dupBgPath.trim())
                      }
                      onClick={handleStartDupBg}
                      className="btn-primary py-1.5 px-3 text-xs disabled:opacity-50"
                    >
                      {dupBgStarting ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Play className="h-3.5 w-3.5" />
                      )}
                      {dupBgStatus?.status === 'completed' ? 'Refazer análise' : 'Iniciar análise'}
                    </button>
                  )}
                </div>

                {dupBgStatus &&
                  dupBgStatus.status !== 'idle' &&
                  (dupBgSource === 'server' || dupBgVaultUnlocked === true) && (
                  <div className="rounded-lg border border-white/[0.08] bg-black/25 p-3 space-y-1.5 text-xs">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-zinc-200 truncate max-w-[70%]">
                        {dupBgStatus.status === 'running'
                          ? `${dupBgStatus.phase}${dupBgStatus.current_file ? ` · ${dupBgStatus.current_file}` : ''}`
                          : dupBgStatus.status === 'completed'
                          ? `Concluído: ${dupBgStatus.groups_found} grupo(s)${
                              dupBgStatus.clip_groups_found > 0
                                ? ` · ${dupBgStatus.clip_groups_found} corte(s)`
                                : ''
                            }`
                          : `Status: ${dupBgStatus.status}`}
                      </span>
                      <span className="font-mono text-[11px] text-sky-300">
                        {dupBgStatus.processed}/{dupBgStatus.total} ({dupBgStatus.percent}%)
                        {dupBgStatus.status === 'running' && dupBgStatus.eta_seconds
                          ? ` · ETA ${dupBgStatus.eta_seconds}s`
                          : ''}
                      </span>
                    </div>
                    <div className="h-2 w-full overflow-hidden rounded-full bg-white/[0.08]">
                      <div
                        className={`h-full rounded-full transition-all duration-300 ${
                          dupBgStatus.status === 'completed'
                            ? 'bg-emerald-400'
                            : dupBgStatus.status === 'failed'
                            ? 'bg-red-400'
                            : 'bg-sky-400'
                        }`}
                        style={{ width: `${dupBgStatus.percent}%` }}
                      />
                    </div>
                    {dupBgStatus.error && (
                      <p className="text-[11px] text-red-300">{dupBgStatus.error}</p>
                    )}
                  </div>
                )}

                {dupBgMsg && (
                  <p
                    className={`text-xs ${
                      dupBgMsg.type === 'ok' ? 'text-emerald-400' : 'text-red-400'
                    }`}
                  >
                    {dupBgMsg.text}
                  </p>
                )}
              </div>
            </div>
          )}
        </div>
      )}

      {/* Accordion 4: Organizador de Metadados MP3 (Sua Música) */}
      {canAdvanced && (
        <div className="glass-card overflow-hidden">
          <button
            type="button"
            onClick={() => toggleAdvSection('suamusica')}
            className="flex w-full items-center justify-between gap-3 p-4 sm:p-5 text-left transition hover:bg-white/[0.03]"
          >
            <div className="flex items-center gap-2.5 min-w-0">
              <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-amber-500/15 border border-amber-500/25">
                <Disc3 className="h-4 w-4 text-amber-300" />
              </div>
              <div className="min-w-0">
                <h3 className="text-sm font-semibold text-zinc-100">
                  Organizador de Metadados MP3 (Sua Música)
                </h3>
                <p className="text-[11px] text-zinc-400 truncate">
                  Busca capa 500×500 Baseline JPEG e grava ID3v2.3 em lote em 2º plano (fora do Cofre)
                </p>
              </div>
            </div>
            <ChevronDown
              className={`h-4 w-4 shrink-0 text-zinc-400 transition-transform ${
                openAdvSection === 'suamusica' ? 'rotate-180' : ''
              }`}
            />
          </button>
          {openAdvSection === 'suamusica' && (
            <div className="border-t border-white/[0.06] p-4 sm:p-5 space-y-3 text-xs">
              <div className="space-y-1.5">
                <label className="block text-[11px] font-medium text-zinc-300">
                  Pasta de músicas para organizar
                </label>
                <div className="relative flex flex-wrap gap-2">
                  <div className="relative flex-1 min-w-[210px]">
                    <FolderOpen className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-amber-400" />
                    <input
                      type="text"
                      value={smBatchPath}
                      onFocus={() => setSmBatchFocus(true)}
                      onBlur={() => window.setTimeout(() => setSmBatchFocus(false), 180)}
                      onChange={(e) => setSmBatchPath(e.target.value)}
                      placeholder="~/Downloads"
                      className="input-dark pl-8 py-1.5 text-xs font-mono"
                    />
                    {smBatchFocus && smBatchSuggest.length > 0 && (
                      <div className="absolute left-0 right-0 top-full z-30 mt-1 max-h-44 overflow-y-auto rounded-xl border border-white/[0.12] bg-[#0D1119] shadow-xl">
                        {smBatchSuggest.map((d) => (
                          <button
                            key={d}
                            type="button"
                            onMouseDown={(ev) => {
                              ev.preventDefault();
                              setSmBatchPath(d);
                              setSmBatchFocus(false);
                            }}
                            className="flex w-full items-center gap-2 px-3 py-1.5 text-left font-mono text-[11px] text-zinc-200 hover:bg-white/[0.08]"
                          >
                            <FolderOpen className="h-3 w-3 shrink-0 text-amber-400" />
                            <span className="truncate">{d}</span>
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                  {smBatchStatus?.status === 'running' ? (
                    <button
                      type="button"
                      onClick={handleCancelSmBatch}
                      className="btn-secondary py-1.5 px-3 text-xs text-red-300 border-red-500/35"
                    >
                      <Square className="h-3.5 w-3.5" /> Cancelar
                    </button>
                  ) : (
                    <button
                      type="button"
                      disabled={smBatchStarting || (!smBatchCover && !smBatchId3)}
                      onClick={handleStartSmBatch}
                      className="btn-primary py-1.5 px-3 text-xs"
                    >
                      {smBatchStarting ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Play className="h-3.5 w-3.5" />
                      )}
                      Iniciar em 2º plano
                    </button>
                  )}
                </div>
                <div className="flex flex-wrap gap-1.5 pt-1 text-[10.5px]">
                  {[
                    { label: 'Downloads', path: '~/Downloads' },
                    { label: 'Mídia', path: '~/Downloads/media' },
                    { label: 'Músicas', path: '~/Downloads/media/musicas' },
                  ].map((s) => (
                    <button
                      key={s.path}
                      type="button"
                      onClick={() => setSmBatchPath(s.path)}
                      className="rounded-full border border-white/[0.08] bg-white/[0.04] px-2 py-0.5 text-zinc-300 hover:border-amber-400/40"
                    >
                      {s.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="flex flex-wrap gap-3 text-[11px] text-zinc-300">
                <label className="inline-flex items-center gap-1.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={smBatchRecursive}
                    onChange={(e) => setSmBatchRecursive(e.target.checked)}
                    className="accent-emerald-500"
                  />
                  <span>Incluir subpastas</span>
                </label>
                <label className="inline-flex items-center gap-1.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={smBatchCover}
                    onChange={(e) => setSmBatchCover(e.target.checked)}
                    className="accent-emerald-500"
                  />
                  <span>Salvar <code className="font-mono">capa.jpg</code> (500×500)</span>
                </label>
                <label className="inline-flex items-center gap-1.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={smBatchId3}
                    onChange={(e) => setSmBatchId3(e.target.checked)}
                    className="accent-emerald-500"
                  />
                  <span>Gravar ID3v2.3 + capa nos MP3</span>
                </label>
                <label className="inline-flex items-center gap-1.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={smBatchOverwrite}
                    onChange={(e) => setSmBatchOverwrite(e.target.checked)}
                    className="accent-amber-500"
                  />
                  <span>Sobrescrever capas existentes</span>
                </label>
              </div>

              {smBatchStatus && smBatchStatus.status !== 'idle' && (
                <div className="rounded-xl border border-white/[0.08] bg-white/[0.03] p-3 space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                    <span className="font-medium text-zinc-100">
                      {smBatchStatus.status === 'running'
                        ? `Processando: ${smBatchStatus.current_folder || 'escaneando...'}`
                        : smBatchStatus.status === 'completed'
                        ? 'Organização concluída'
                        : smBatchStatus.status === 'cancelled'
                        ? 'Cancelado'
                        : 'Falhou'}
                    </span>
                    <span className="font-mono text-zinc-400 tabular-nums">
                      {smBatchStatus.processed_folders}/{smBatchStatus.total_folders} pastas ·{' '}
                      {smBatchStatus.updated_folders} atualizadas ·{' '}
                      {smBatchStatus.updated_tracks} faixas · {smBatchStatus.percent.toFixed(0)}%
                    </span>
                  </div>
                  <div className="h-1.5 w-full overflow-hidden rounded-full bg-white/[0.08]">
                    <div
                      className={`h-full rounded-full transition-all duration-300 ${
                        smBatchStatus.status === 'completed'
                          ? 'bg-emerald-400'
                          : smBatchStatus.status === 'failed'
                          ? 'bg-red-400'
                          : 'bg-amber-400'
                      }`}
                      style={{ width: `${smBatchStatus.percent}%` }}
                    />
                  </div>
                  {smBatchStatus.errors.length > 0 && (
                    <div className="max-h-24 overflow-y-auto space-y-0.5 text-[10.5px] font-mono text-amber-300/90">
                      {smBatchStatus.errors.slice(0, 10).map((e, i) => (
                        <div key={i} className="truncate">• {e}</div>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {smBatchMsg && (
                <p className={`text-xs ${smBatchMsg.type === 'ok' ? 'text-emerald-400' : 'text-red-400'}`}>
                  {smBatchMsg.text}
                </p>
              )}
            </div>
          )}
        </div>
      )}

      {/* Accordion 3: Upscaling Automático & Workers Externos */}
      {canAdvanced && upscaleCfg && (
        <div className="glass-card overflow-hidden">
          <button
            type="button"
            onClick={() => toggleAdvSection('upscaler')}
            className="flex w-full items-center justify-between gap-3 p-4 sm:p-5 text-left transition hover:bg-white/[0.03]"
          >
            <div className="flex items-center gap-2.5 min-w-0">
              <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-violet-500/15 border border-violet-500/25">
                <Wand2 className="h-4 w-4 text-violet-300" />
              </div>
              <div className="min-w-0">
                <h3 className="text-sm font-semibold text-zinc-100">
                  Upscaling Automático &amp; Workers PC
                </h3>
                <p className="text-xs text-zinc-400 truncate">
                  Watch folders, proteção térmica, fila e tokens de PC/GPU auxiliar
                </p>
              </div>
            </div>
            <ChevronDown
              className={`h-4 w-4 text-zinc-400 shrink-0 transition-transform ${
                openAdvSection === 'upscaler' ? 'rotate-180' : ''
              }`}
            />
          </button>
          {openAdvSection === 'upscaler' && (
          <div className="border-t border-white/[0.07] p-4 sm:p-6 space-y-5">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <p className="text-xs text-zinc-400">
              Gera cópias <code className="font-mono text-zinc-300">.mp4</code> em qualidade superior usando Lanczos/Spline + denoise + FidelityFX CAS ou IA Neural, sem sobrescrever originais.
            </p>
            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <button
                type="button"
                disabled={upscaleScanning}
                onClick={handleScanUpscale}
                className="btn-secondary py-1.5 px-3 text-xs"
              >
                {upscaleScanning ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <RefreshCw className="h-3.5 w-3.5" />
                )}
                Escanear agora
              </button>
              <button
                type="button"
                disabled={upscaleSaving}
                onClick={() => handleSaveUpscaleCfg()}
                className="btn-primary py-1.5 px-3 text-xs"
              >
                {upscaleSaving ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Save className="h-3.5 w-3.5" />
                )}
                Salvar
              </button>
            </div>
          </div>

          {/* Toggle master + status térmico */}
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 rounded-xl border border-white/[0.06] bg-[#0A0C12]/60 p-4">
            <label className="flex items-start gap-2.5 text-xs text-zinc-200 cursor-pointer">
              <input
                type="checkbox"
                checked={upscaleCfg.enabled}
                onChange={(e) => setUpscaleCfg({ ...upscaleCfg, enabled: e.target.checked })}
                className="mt-0.5 h-3.5 w-3.5 rounded border-white/20 bg-white/5 accent-violet-500 shrink-0"
              />
              <span>
                <strong>Ativar monitoramento automático de pastas</strong> (verifica a cada ~1 min e ignora vídeos já na resolução alvo).
              </span>
            </label>
            <div className="flex flex-wrap items-center gap-3 text-xs font-mono text-zinc-400 shrink-0">
              {upscaleStatus?.ai_available ? (
                <span className="rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 text-[10px] font-sans text-emerald-300">
                  Módulo IA ativo: {upscaleStatus.ai_device || 'OK'}
                </span>
              ) : (
                <span className="rounded-full border border-white/[0.1] bg-white/[0.04] px-2 py-0.5 text-[10px] font-sans text-zinc-400" title="Instale opcionalmente com: bash scripts/install-ai-upscaler.sh">
                  IA opcional não instalada
                </span>
              )}
              <span className="inline-flex items-center gap-1.5">
                <Flame className={`h-3.5 w-3.5 ${upscaleStatus?.thermal_paused ? 'text-amber-400' : 'text-zinc-500'}`} />
                Bateria:{' '}
                {upscaleStatus?.battery_temp_c !== null && upscaleStatus?.battery_temp_c !== undefined
                  ? `${upscaleStatus.battery_temp_c.toFixed(1)} °C`
                  : 'N/D'}
              </span>
              {upscaleStatus?.thermal_paused && (
                <span className="rounded bg-amber-500/20 px-1.5 py-0.5 text-[10px] font-sans text-amber-200">
                  Pausa térmica
                </span>
              )}
            </div>
          </div>

          {/* Limites de hardware */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <label className="rounded-xl border border-white/[0.06] bg-[#0A0C12]/60 p-3 space-y-1 text-xs">
              <span className="text-zinc-400">Threads CPU (1–6)</span>
              <input
                type="number"
                min={1}
                max={6}
                value={upscaleCfg.threads}
                onChange={(e) =>
                  setUpscaleCfg({ ...upscaleCfg, threads: Math.max(1, Math.min(6, Number(e.target.value) || 4)) })
                }
                className="input-dark py-1.5 text-xs font-mono"
              />
            </label>
            <label className="rounded-xl border border-white/[0.06] bg-[#0A0C12]/60 p-3 space-y-1 text-xs">
              <span className="text-zinc-400">Temp. máx. bateria (°C)</span>
              <input
                type="number"
                min={38}
                max={55}
                step={0.5}
                value={upscaleCfg.max_temp_c}
                onChange={(e) =>
                  setUpscaleCfg({ ...upscaleCfg, max_temp_c: Math.max(38, Math.min(55, Number(e.target.value) || 44)) })
                }
                className="input-dark py-1.5 text-xs font-mono"
              />
            </label>
            <label className="rounded-xl border border-white/[0.06] bg-[#0A0C12]/60 p-3 space-y-1 text-xs">
              <span className="text-zinc-400">Disco mínimo livre (GB)</span>
              <input
                type="number"
                min={0.5}
                max={20}
                step={0.5}
                value={upscaleCfg.min_free_gb}
                onChange={(e) =>
                  setUpscaleCfg({ ...upscaleCfg, min_free_gb: Math.max(0.5, Math.min(20, Number(e.target.value) || 1.5)) })
                }
                className="input-dark py-1.5 text-xs font-mono"
              />
            </label>
          </div>

          <label className="inline-flex items-center gap-2 text-xs text-zinc-200 cursor-pointer">
            <input
              type="checkbox"
              checked={upscaleCfg.copy_subtitles}
              onChange={(e) => setUpscaleCfg({ ...upscaleCfg, copy_subtitles: e.target.checked })}
              className="rounded border-white/20 bg-white/5 accent-emerald-500"
            />
            <span>Copiar legendas <code className="font-mono text-zinc-300">.srt / .vtt / .ass</code> junto para a cópia upscaled</span>
          </label>

          {/* Pastas Monitoradas */}
          <div className="space-y-3">
            <div className="text-xs font-medium text-zinc-200">Pastas monitoradas (Watch Folders)</div>
            {upscaleCfg.watch_folders.length === 0 ? (
              <div className="rounded-xl border border-dashed border-white/[0.1] p-4 text-center text-xs text-zinc-500">
                Nenhuma pasta monitorada cadastrada.
              </div>
            ) : (
              <div className="space-y-2">
                {upscaleCfg.watch_folders.map((wf, idx) => (
                  <div
                    key={`${wf.path}:${wf.target}:${idx}`}
                    className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 rounded-xl border border-white/[0.06] bg-[#0A0C12]/70 px-3.5 py-2.5 text-xs"
                  >
                    <div className="min-w-0 space-y-0.5">
                      <div className="truncate font-mono text-zinc-200" title={wf.path}>
                        {wf.path}
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5 text-[10px] text-zinc-400">
                        <span className="rounded bg-violet-500/20 px-1.5 py-0.5 text-violet-200">
                          {wf.target.toUpperCase()}
                        </span>
                        <span className="rounded bg-white/[0.06] px-1.5 py-0.5">{wf.profile}</span>
                        <span className="rounded bg-emerald-500/15 px-1.5 py-0.5 text-emerald-300">
                          {(wf.codec || 'h264').toUpperCase()}
                        </span>
                        <span className="rounded bg-white/[0.06] px-1.5 py-0.5">
                          {wf.output_mode === 'subfolder' ? 'Upscaled/' : 'Mesma pasta'}
                        </span>
                        {wf.recursive && (
                          <span className="rounded bg-white/[0.06] px-1.5 py-0.5">recursivo</span>
                        )}
                      </div>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <label className="inline-flex items-center gap-1 text-[11px] text-zinc-300 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={wf.enabled}
                          onChange={(e) => {
                            const updated = upscaleCfg.watch_folders.map((item, i) =>
                              i === idx ? { ...item, enabled: e.target.checked } : item
                            );
                            handleSaveUpscaleCfg({ ...upscaleCfg, watch_folders: updated });
                          }}
                          className="rounded border-white/20 bg-white/5 accent-emerald-500"
                        />
                        Ativa
                      </label>
                      <button
                        type="button"
                        onClick={() => {
                          const updated = upscaleCfg.watch_folders.filter((_, i) => i !== idx);
                          handleSaveUpscaleCfg({ ...upscaleCfg, watch_folders: updated });
                        }}
                        className="rounded-lg p-1.5 text-zinc-400 hover:bg-red-500/15 hover:text-red-300"
                        title="Remover pasta"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}

            {/* Form adicionar pasta monitorada */}
            <div className="rounded-xl border border-white/[0.07] bg-[#0A0C12]/50 p-3.5 space-y-2.5">
              <div className="relative">
                <input
                  className="input-dark py-1.5 font-mono text-xs"
                  placeholder="~/Downloads/media/series"
                  value={wfPath}
                  onFocus={() => setWfFocus(true)}
                  onBlur={() => setTimeout(() => setWfFocus(false), 180)}
                  onChange={(e) => setWfPath(e.target.value)}
                />
                {wfSuggestions.length > 0 && (
                  <div className="absolute left-0 right-0 z-20 mt-1 max-h-40 overflow-y-auto rounded-xl border border-white/[0.1] bg-[#0B0E15]/95 p-1 shadow-xl">
                    {wfSuggestions.map((d) => (
                      <button
                        key={d}
                        type="button"
                        onMouseDown={(ev) => {
                          ev.preventDefault();
                          setWfPath(d);
                          setWfFocus(false);
                        }}
                        className="flex w-full items-center gap-2 rounded-lg px-2 py-1 text-left font-mono text-[11px] text-zinc-200 hover:bg-emerald-500/15"
                      >
                        <FolderOpen className="h-3 w-3 shrink-0 text-amber-400" />
                        <span className="truncate">{d}</span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2 text-xs">
                <select
                  value={wfTarget}
                  onChange={(e) => setWfTarget(e.target.value as UpscaleTarget)}
                  className="input-dark py-1.5 text-xs w-full"
                >
                  <option value="1080p">Full HD 1080p</option>
                  <option value="1440p">2K 1440p</option>
                  <option value="4k">4K 2160p</option>
                </select>
                <select
                  value={wfProfile}
                  onChange={(e) => setWfProfile(e.target.value as UpscaleProfile)}
                  className="input-dark py-1.5 text-xs w-full"
                >
                  <option value="restore">Restauração SD</option>
                  <option value="fast">Rápido</option>
                  <option value="cinema">Cinema HD+</option>
                  <option value="detail">Máxima Nitidez</option>
                  {upscaleStatus?.ai_available && (
                    <option value="ai">IA Neural 2× (GPU)</option>
                  )}
                </select>
                <select
                  value={wfCodec}
                  onChange={(e) => setWfCodec(e.target.value as UpscaleCodec)}
                  className="input-dark py-1.5 text-xs w-full"
                >
                  <option value="hevc">HEVC (~50% menor)</option>
                  <option value="h264">H.264 Universal</option>
                </select>
                <select
                  value={wfOutput}
                  onChange={(e) => setWfOutput(e.target.value as UpscaleOutputMode)}
                  className="input-dark py-1.5 text-xs w-full"
                >
                  <option value="alongside">Mesma pasta</option>
                  <option value="subfolder">Subpasta Upscaled/</option>
                </select>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <label className="inline-flex items-center gap-1.5 text-zinc-300 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={wfRecursive}
                    onChange={(e) => setWfRecursive(e.target.checked)}
                    className="rounded border-white/20 bg-white/5 accent-emerald-500"
                  />
                  Incluir subpastas
                </label>
                <button
                  type="button"
                  disabled={upscaleSaving || !wfPath.trim()}
                  onClick={handleAddWatchFolder}
                  className="btn-secondary py-1.5 px-3 text-xs"
                >
                  <Plus className="h-3.5 w-3.5" />
                  Adicionar
                </button>
              </div>
            </div>
          </div>

          {upscaleMsg && (
            <p className={`text-xs ${upscaleMsg.type === 'ok' ? 'text-emerald-400' : 'text-red-400'}`}>
              {upscaleMsg.text}
            </p>
          )}

          {/* Fila & Histórico */}
          <div className="space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <div className="text-xs font-medium text-zinc-200">
                Fila &amp; histórico ({upscaleStatus?.jobs.length || 0})
              </div>
              {(upscaleStatus?.jobs.some((j) => j.status !== 'running' && j.status !== 'queued') ?? false) && (
                <button
                  type="button"
                  onClick={async () => {
                    await api.clearUpscaleHistory().catch(() => {});
                    loadUpscaler(false);
                  }}
                  className="text-[11px] text-zinc-400 hover:text-zinc-200"
                >
                  Limpar histórico
                </button>
              )}
            </div>
            {(upscaleStatus?.jobs.length || 0) === 0 ? (
              <div className="rounded-xl border border-dashed border-white/[0.1] p-4 text-center text-xs text-zinc-500">
                Nenhuma tarefa de upscaling ainda.
              </div>
            ) : (
              <div className="space-y-2 max-h-72 overflow-y-auto pr-1">
                {upscaleStatus!.jobs.slice(0, 20).map((job) => (
                  <div
                    key={job.id}
                    className="rounded-xl border border-white/[0.06] bg-[#0A0C12]/70 p-3 space-y-1.5 text-xs"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="min-w-0 flex items-center gap-2">
                        <span className="truncate font-medium text-zinc-200">{job.source_name}</span>
                        {job.vault && (
                          <span className="rounded bg-amber-500/20 px-1.5 py-0.5 text-[10px] font-medium text-amber-200 shrink-0">
                            Cofre
                          </span>
                        )}
                        <span className="rounded bg-white/[0.06] px-1.5 py-0.5 font-mono text-[10px] text-zinc-300 shrink-0">
                          {job.src_res} → {job.dst_res}
                        </span>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        <span
                          className={`rounded-full px-2 py-0.5 text-[10px] font-medium ${
                            job.status === 'done'
                              ? 'bg-emerald-500/15 text-emerald-300'
                              : job.status === 'running'
                              ? 'bg-violet-500/20 text-violet-200'
                              : job.status === 'queued'
                              ? 'bg-sky-500/15 text-sky-300'
                              : job.status === 'error'
                              ? 'bg-red-500/15 text-red-300'
                              : 'bg-zinc-500/20 text-zinc-400'
                          }`}
                        >
                          {job.status === 'done'
                            ? 'Concluído'
                            : job.status === 'running'
                            ? `${job.progress_pct.toFixed(1)}%`
                            : job.status === 'queued'
                            ? 'Na fila'
                            : job.status === 'error'
                            ? 'Erro'
                            : 'Cancelado'}
                        </span>
                        {job.status === 'running' || job.status === 'queued' ? (
                          <button
                            type="button"
                            onClick={async () => {
                              await api.cancelUpscaleJob(job.id).catch(() => {});
                              loadUpscaler(false);
                            }}
                            className="text-[11px] text-red-300 hover:underline"
                          >
                            Cancelar
                          </button>
                        ) : (
                          <button
                            type="button"
                            onClick={async () => {
                              await api.deleteUpscaleJob(job.id).catch(() => {});
                              loadUpscaler(false);
                            }}
                            className="text-zinc-500 hover:text-red-300"
                            title="Remover"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        )}
                      </div>
                    </div>
                    {job.status === 'running' && (
                      <div className="space-y-1">
                        <div className="h-1.5 w-full overflow-hidden rounded-full bg-white/[0.08]">
                          <div
                            className="h-full rounded-full bg-violet-400 transition-all duration-500"
                            style={{ width: `${Math.max(3, job.progress_pct)}%` }}
                          />
                        </div>
                        <div className="flex items-center gap-3 font-mono text-[10px] text-zinc-400">
                          <span>{job.fps.toFixed(1)} fps</span>
                          {job.speed && <span>{job.speed}</span>}
                          {job.eta_seconds !== null && (
                            <span className="text-violet-200">
                              ETA {Math.floor(job.eta_seconds / 60)}m {job.eta_seconds % 60}s
                            </span>
                          )}
                        </div>
                      </div>
                    )}
                    {job.error && <div className="text-[11px] text-red-300">{job.error}</div>}
                    {job.status === 'done' && (
                      <div className="text-[11px] text-zinc-500 truncate">
                        Salvo: <code className="font-mono text-zinc-300">{job.output_name}</code>
                        {job.subtitles_copied > 0 ? ` · ${job.subtitles_copied} legenda(s) copiada(s)` : ''}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Workers Externos (PC / GPU Auxiliar) */}
          <div className="space-y-3 border-t border-white/[0.06] pt-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Monitor className="h-4 w-4 text-sky-400" />
                <span className="text-xs font-semibold text-zinc-200">
                  Workers Externos (PC / GPU Auxiliar)
                </span>
              </div>
              <span className="text-[11px] font-mono text-zinc-400">
                {workers.filter((w) => w.online).length}/{workers.length} online
              </span>
            </div>
            <p className="text-[11px] text-zinc-400 leading-relaxed">
              Use a GPU/CPU de um PC apenas como motor auxiliar de upscaling (zero-rastro local). Os arquivos finais ficam sempre neste servidor.
            </p>

            {createdToken && (
              <div className="rounded-xl border border-emerald-500/35 bg-emerald-500/10 p-3 space-y-2 text-xs">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold text-emerald-200">
                    Token criado para &quot;{createdToken.name}&quot; (mostrado apenas uma vez!)
                  </span>
                  <button
                    type="button"
                    onClick={() => setCreatedToken(null)}
                    className="text-zinc-400 hover:text-zinc-100"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>
                <div className="flex items-center gap-2">
                  <code className="flex-1 truncate rounded-lg bg-black/40 px-2.5 py-1.5 font-mono text-[11px] text-emerald-300">
                    {createdToken.token}
                  </code>
                  <button
                    type="button"
                    onClick={() => {
                      navigator.clipboard?.writeText(createdToken.token);
                      setCopiedKey('tok');
                      setTimeout(() => setCopiedKey(''), 1800);
                    }}
                    className="btn-secondary py-1.5 px-2.5 text-[11px]"
                  >
                    {copiedKey === 'tok' ? <Check className="h-3 w-3 text-emerald-400" /> : <Copy className="h-3 w-3" />}
                    Token
                  </button>
                </div>
                <div className="space-y-1.5">
                  <div className="text-[10px] text-zinc-400">Linux / WSL / macOS (1 comando):</div>
                  <div className="flex items-center gap-2">
                    <code className="flex-1 truncate rounded-lg bg-black/40 px-2.5 py-1.5 font-mono text-[10px] text-zinc-300">
                      {`deck-worker configure --server ${window.location.origin} --token ${createdToken.token} && deck-worker start`}
                    </code>
                    <button
                      type="button"
                      onClick={() => {
                        const cmd = `deck-worker configure --server ${window.location.origin} --token ${createdToken.token} && deck-worker start`;
                        navigator.clipboard?.writeText(cmd);
                        setCopiedKey('cmd-sh');
                        setTimeout(() => setCopiedKey(''), 1800);
                      }}
                      className="btn-secondary py-1.5 px-2.5 text-[11px] shrink-0"
                    >
                      {copiedKey === 'cmd-sh' ? <Check className="h-3 w-3 text-emerald-400" /> : <Copy className="h-3 w-3" />}
                      WSL/Linux
                    </button>
                  </div>
                  <div className="text-[10px] text-zinc-400 pt-0.5">Windows (PowerShell):</div>
                  <div className="flex items-center gap-2">
                    <code className="flex-1 truncate rounded-lg bg-black/40 px-2.5 py-1.5 font-mono text-[10px] text-zinc-300">
                      {`.\\worker\\deck-worker.ps1 configure -Server ${window.location.origin} -Token ${createdToken.token}; .\\worker\\deck-worker.ps1 start`}
                    </code>
                    <button
                      type="button"
                      onClick={() => {
                        const cmd = `.\\worker\\deck-worker.ps1 configure -Server ${window.location.origin} -Token ${createdToken.token}; .\\worker\\deck-worker.ps1 start`;
                        navigator.clipboard?.writeText(cmd);
                        setCopiedKey('cmd-ps');
                        setTimeout(() => setCopiedKey(''), 1800);
                      }}
                      className="btn-secondary py-1.5 px-2.5 text-[11px] shrink-0"
                    >
                      {copiedKey === 'cmd-ps' ? <Check className="h-3 w-3 text-emerald-400" /> : <Copy className="h-3 w-3" />}
                      Windows
                    </button>
                  </div>
                </div>
              </div>
            )}

            <div className="flex flex-wrap items-center gap-2">
              <input
                type="text"
                className="input-dark py-1.5 text-xs flex-1 min-w-[160px]"
                placeholder="Nome do PC (ex.: Notebook GPU)"
                value={newWorkerName}
                onChange={(e) => setNewWorkerName(e.target.value)}
              />
              <label className="inline-flex items-center gap-1.5 text-xs text-zinc-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={newWorkerVault}
                  onChange={(e) => setNewWorkerVault(e.target.checked)}
                  className="rounded border-white/20 bg-white/5 accent-amber-500"
                />
                Permitir Cofre
              </label>
              <button
                type="button"
                disabled={newWorkerBusy || !newWorkerName.trim()}
                onClick={async () => {
                  setNewWorkerBusy(true);
                  try {
                    const res = await api.createUpscaleWorker({
                      name: newWorkerName.trim(),
                      allow_vault: newWorkerVault,
                    });
                    setCreatedToken({ name: res.worker.name, token: res.token });
                    setNewWorkerName('');
                    loadUpscaler(false);
                  } catch (err) {
                    setUpscaleMsg({
                      type: 'err',
                      text: err instanceof Error ? err.message : 'Erro ao criar worker.',
                    });
                  } finally {
                    setNewWorkerBusy(false);
                  }
                }}
                className="btn-secondary py-1.5 px-3 text-xs border-sky-500/35 text-sky-200 hover:bg-sky-500/15"
              >
                {newWorkerBusy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Plus className="h-3.5 w-3.5" />}
                Gerar Token
              </button>
            </div>

            {workers.length > 0 && (
              <div className="space-y-2">
                {workers.map((w) => (
                  <div
                    key={w.id}
                    className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 rounded-xl border border-white/[0.06] bg-[#0A0C12]/70 px-3.5 py-2.5 text-xs"
                  >
                    <div className="min-w-0 space-y-0.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <span
                          className={`h-2 w-2 rounded-full shrink-0 ${
                            !w.online
                              ? 'bg-zinc-600'
                              : w.enabled === false
                              ? 'bg-amber-400'
                              : 'bg-emerald-400 animate-pulse'
                          }`}
                        />
                        <span className="font-semibold text-zinc-100 truncate">{w.name}</span>
                        {w.online && w.enabled === false && (
                          <span className="rounded bg-amber-500/20 px-1.5 py-0.5 text-[10px] text-amber-200">
                            pausado
                          </span>
                        )}
                        {w.busy && (
                          <span className="rounded bg-violet-500/20 px-1.5 py-0.5 text-[10px] text-violet-200">
                            processando
                          </span>
                        )}
                        {w.ai_available && (
                          <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] text-amber-200">
                            IA: {w.ai_backend || 'OK'}
                          </span>
                        )}
                        {w.hw_encoders.length > 0 && (
                          <span className="rounded bg-sky-500/15 px-1.5 py-0.5 font-mono text-[10px] text-sky-200">
                            {w.hw_encoders.slice(0, 2).join(', ')}
                          </span>
                        )}
                      </div>
                      <div className="flex flex-wrap items-center gap-2 font-mono text-[10px] text-zinc-400">
                        <span>{w.gpu_name || w.cpu_name || w.os_name || 'Aguardando 1ª conexão...'}</span>
                        {w.ai_in_pxs > 0 && <span>· IA {(w.ai_in_pxs / 1000).toFixed(0)}k px/s</span>}
                        {w.dsp_out_pxs_h264 > 0 && (
                          <span>· H.264 {(w.dsp_out_pxs_h264 / 1e6).toFixed(0)}M px/s</span>
                        )}
                      </div>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        type="button"
                        onClick={async () => {
                          await api
                            .updateUpscaleWorker(w.id, { enabled: w.enabled === false })
                            .catch(() => {});
                          loadUpscaler(false);
                        }}
                        title={
                          w.enabled === false
                            ? 'Ativar recebimento de tarefas neste PC'
                            : 'Pausar este PC (fica em standby com 0% CPU/GPU)'
                        }
                        className={`rounded-lg border px-2 py-1 text-[11px] font-medium transition ${
                          w.enabled === false
                            ? 'border-amber-500/35 bg-amber-500/15 text-amber-200 hover:bg-amber-500/25'
                            : 'border-emerald-500/35 bg-emerald-500/15 text-emerald-200 hover:bg-emerald-500/25'
                        }`}
                      >
                        {w.enabled === false ? 'Pausado' : 'Ativo'}
                      </button>
                      <label className="inline-flex items-center gap-1 text-[11px] text-zinc-300 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={w.allow_vault}
                          onChange={async (e) => {
                            await api
                              .updateUpscaleWorker(w.id, { allow_vault: e.target.checked })
                              .catch(() => {});
                            loadUpscaler(false);
                          }}
                          className="rounded border-white/20 bg-white/5 accent-amber-500"
                        />
                        Cofre
                      </label>
                      <button
                        type="button"
                        onClick={async () => {
                          await api.deleteUpscaleWorker(w.id).catch(() => {});
                          loadUpscaler(false);
                        }}
                        className="rounded-lg p-1.5 text-zinc-400 hover:bg-red-500/15 hover:text-red-300"
                        title="Revogar worker"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
          </div>
          )}
        </div>
      )}

      {/* Accordion 4: Servidor FTP (pyftpdlib) */}
      {canAdvanced && (
        <div className="glass-card overflow-hidden">
          <button
            type="button"
            onClick={() => toggleAdvSection('ftp')}
            className="flex w-full items-center justify-between gap-3 p-4 sm:p-5 text-left transition hover:bg-white/[0.03]"
          >
            <div className="flex items-center gap-2.5 min-w-0">
              <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-sky-500/15 border border-sky-500/25">
                <Server className="h-4 w-4 text-sky-400" />
              </div>
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <h3 className="text-sm font-semibold text-zinc-100">Servidor FTP (pyftpdlib)</h3>
                  {ftpCfg?.running && (
                    <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/15 border border-emerald-500/30 px-2 py-0.5 text-[10px] font-medium text-emerald-300">
                      <span className="h-1.5 w-1.5 rounded-full bg-emerald-400 animate-pulse" />
                      :{ftpCfg.port}
                    </span>
                  )}
                </div>
                <p className="text-xs text-zinc-400 truncate">
                  Porta, usuário, senha (chmod 600) e diretório raiz do servidor FTP
                </p>
              </div>
            </div>
            <ChevronDown
              className={`h-4 w-4 text-zinc-400 shrink-0 transition-transform ${
                openAdvSection === 'ftp' ? 'rotate-180' : ''
              }`}
            />
          </button>
          {openAdvSection === 'ftp' && (
        <form onSubmit={handleSaveFtp} className="border-t border-white/[0.07] p-4 sm:p-6 space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex items-center gap-2.5 min-w-0">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  {!ftpCfg ? (
                    <span className="rounded-full bg-zinc-500/20 px-2 py-0.5 text-[10px] text-zinc-400">
                      Carregando...
                    </span>
                  ) : !ftpCfg.installed ? (
                    <span className="rounded-full bg-amber-500/20 border border-amber-500/30 px-2 py-0.5 text-[10px] text-amber-200">
                      pyftpdlib não instalado
                    </span>
                  ) : ftpCfg.running ? (
                    <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/15 border border-emerald-500/30 px-2 py-0.5 text-[10px] font-medium text-emerald-300">
                      <span className="h-1.5 w-1.5 rounded-full bg-emerald-400 animate-pulse" />
                      Rodando · PID {ftpCfg.pid ?? '—'} · :{ftpCfg.port}
                    </span>
                  ) : (
                    <span className="rounded-full bg-zinc-500/20 px-2 py-0.5 text-[10px] text-zinc-400">
                      Parado
                    </span>
                  )}
                </div>
                <p className="text-xs text-zinc-400 mt-0.5">
                  Configure porta, usuário, senha (armazenada em <code className="font-mono text-zinc-300">secrets.json</code> · <code className="font-mono text-zinc-300">chmod 600</code>) e pasta raiz do servidor FTP.
                </p>
              </div>
            </div>
            {ftpCfg?.configured && ftpCfg.service_id && (
              <button
                type="button"
                disabled={ftpToggling || !ftpCfg.installed}
                onClick={handleToggleFtp}
                className={`py-1.5 px-3 text-xs shrink-0 self-start sm:self-auto ${
                  ftpCfg.running ? 'btn-danger' : 'btn-secondary border-emerald-500/35 text-emerald-300'
                }`}
              >
                {ftpToggling ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : ftpCfg.running ? (
                  <Square className="h-3.5 w-3.5" />
                ) : (
                  <Play className="h-3.5 w-3.5" />
                )}
                {ftpCfg.running ? 'Parar' : 'Ligar'}
              </button>
            )}
          </div>

          {ftpCfg && !ftpCfg.installed && (
            <div className="rounded-xl border border-amber-500/25 bg-amber-500/10 px-3.5 py-2.5 text-xs text-amber-200">
              Para ativar o servidor FTP, execute no Termux:{' '}
              <code className="font-mono text-amber-100">pip install pyftpdlib</code>
            </div>
          )}

          {ftpCfg?.configured && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-white/[0.06] bg-[#0A0C12]/60 px-3.5 py-2 text-xs">
              <div className="min-w-0 flex flex-wrap items-center gap-2 font-mono text-[11px] text-zinc-300">
                <span className="text-sky-300 truncate">{ftpCfg.url}</span>
                <span className="text-zinc-500">·</span>
                <span className="text-zinc-400">usuário: <span className="text-zinc-200">{ftpCfg.username}</span></span>
              </div>
              <button
                type="button"
                onClick={() => copyText(ftpCfg.url)}
                className="btn-secondary py-1 px-2 text-[11px] shrink-0"
              >
                {copiedIp === ftpCfg.url ? (
                  <Check className="h-3 w-3 text-emerald-400" />
                ) : (
                  <Copy className="h-3 w-3" />
                )}
                Copiar URL
              </button>
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
            <label className="space-y-1">
              <span className="text-zinc-400">Porta (1024–65535)</span>
              <input
                type="number"
                min={1024}
                max={65535}
                required
                className="input-dark font-mono"
                value={ftpPort}
                onChange={(e) => setFtpPort(e.target.value)}
              />
            </label>

            <label className="space-y-1">
              <span className="text-zinc-400">Usuário</span>
              <input
                type="text"
                required
                autoComplete="off"
                className="input-dark font-mono"
                placeholder="ex.: termux"
                value={ftpUser}
                onChange={(e) => setFtpUser(e.target.value)}
              />
            </label>

            <label className="space-y-1">
              <span className="flex flex-wrap items-center justify-between gap-1 text-zinc-400">
                <span>Senha FTP</span>
                <span className="rounded bg-emerald-500/10 border border-emerald-500/20 px-1.5 py-0.5 font-mono text-[9px] text-emerald-300">
                  {ftpCfg?.has_password ? 'salva em secrets.json (600)' : 'não definida'}
                </span>
              </span>
              <div className="relative">
                <input
                  type={ftpShowPass ? 'text' : 'password'}
                  autoComplete="new-password"
                  className="input-dark pr-9 font-mono"
                  placeholder={
                    ftpCfg?.has_password
                      ? '•••••••• (vazio mantém a atual)'
                      : 'Mínimo 4 caracteres'
                  }
                  value={ftpPass}
                  onChange={(e) => setFtpPass(e.target.value)}
                />
                <button
                  type="button"
                  onClick={() => setFtpShowPass((v) => !v)}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-zinc-400 hover:text-zinc-200"
                  title={ftpShowPass ? 'Ocultar senha' : 'Mostrar senha'}
                >
                  {ftpShowPass ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                </button>
              </div>
            </label>

            <div className="space-y-1">
              <span className="text-zinc-400">Diretório raiz (-d)</span>
              <div className="relative">
                <input
                  type="text"
                  required
                  className="input-dark font-mono"
                  placeholder="/"
                  value={ftpDir}
                  onFocus={() => setFtpDirFocus(true)}
                  onBlur={() => setTimeout(() => setFtpDirFocus(false), 180)}
                  onChange={(e) => setFtpDir(e.target.value)}
                />
                {ftpDirFocus && ftpDirSuggestions.length > 0 && (
                  <div className="absolute left-0 right-0 z-20 mt-1 max-h-40 overflow-y-auto rounded-xl border border-white/[0.1] bg-[#0B0E15]/95 p-1 shadow-xl">
                    {ftpDirSuggestions.map((d) => (
                      <button
                        key={d}
                        type="button"
                        onMouseDown={(ev) => {
                          ev.preventDefault();
                          setFtpDir(d);
                          setFtpDirFocus(false);
                        }}
                        className="flex w-full items-center gap-2 rounded-lg px-2 py-1 text-left font-mono text-[11px] text-zinc-200 hover:bg-sky-500/15"
                      >
                        <FolderOpen className="h-3 w-3 shrink-0 text-amber-400" />
                        <span className="truncate">{d}</span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
              <div className="flex flex-wrap gap-1 pt-0.5">
                {[
                  ...(ftpCfg?.default_safe_dir
                    ? [['Pasta segura', ftpCfg.default_safe_dir]]
                    : []),
                  ['Mídia', '~/Downloads/media'],
                  ['Downloads', '~/Downloads'],
                  ['Home ~', '~'],
                  ['Raiz / (admin)', '/'],
                ].map(([lbl, p]) => (
                  <button
                    key={lbl}
                    type="button"
                    onClick={() => setFtpDir(p)}
                    className="rounded-lg border border-white/[0.08] bg-white/[0.04] px-2 py-0.5 text-[10px] text-zinc-300 hover:bg-white/[0.09]"
                  >
                    {lbl}
                  </button>
                ))}
              </div>
              {(() => {
                const tNorm = (ftpDir.trim() || '').replace(/\/+$/, '') || '/';
                const pNorm = (ftpCfg?.directory || '').replace(/\/+$/, '') || '/';
                const isSens =
                  tNorm === '/' || tNorm === '~' || tNorm.includes('.s9-deck');
                const changingToSens = isSens && tNorm !== pNorm;
                if (!isSens && !ftpCfg?.is_sensitive_root) return null;
                return (
                  <div className="mt-2 space-y-2 rounded-xl border border-amber-500/30 bg-amber-500/10 p-2.5 text-[11px] text-amber-200">
                    <div>
                      <strong>Atenção:</strong> essa raiz inclui diretórios sensíveis
                      (como <code className="font-mono">~/.s9-deck</code> e segredos).
                      Use apenas com senha forte e rede confiável (FTP trafega em texto puro).
                    </div>
                    {changingToSens && (
                      <label className="block space-y-1">
                        <span className="text-[10px] text-amber-100">
                          Confirme sua senha de Administrador para salvar essa raiz:
                        </span>
                        <input
                          type="password"
                          required
                          autoComplete="current-password"
                          className="input-dark text-xs"
                          placeholder="Senha do Admin no painel"
                          value={ftpConfirmPass}
                          onChange={(e) => setFtpConfirmPass(e.target.value)}
                        />
                      </label>
                    )}
                  </div>
                );
              })()}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-4 text-xs text-zinc-200">
            <label className="inline-flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={ftpWrite}
                onChange={(e) => setFtpWrite(e.target.checked)}
                className="rounded border-white/20 bg-white/5 accent-sky-500"
              />
              <span>Permitir escrita / upload (<code className="font-mono text-zinc-300">-w</code>)</span>
            </label>
            <label className="inline-flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={ftpAutostart}
                onChange={(e) => setFtpAutostart(e.target.checked)}
                className="rounded border-white/20 bg-white/5 accent-emerald-500"
              />
              <span>Iniciar automaticamente com o Deck</span>
            </label>
          </div>

          {ftpMsg && (
            <div
              className={`rounded-xl border px-3 py-2 text-xs ${
                ftpMsg.type === 'ok'
                  ? 'bg-emerald-500/10 border-emerald-500/25 text-emerald-300'
                  : 'bg-red-500/10 border-red-500/25 text-red-300'
              }`}
            >
              {ftpMsg.text}
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
            <span className="text-[11px] text-zinc-500">
              Se estiver ativo, o servidor FTP é reiniciado automaticamente ao salvar.
            </span>
            <button
              type="submit"
              disabled={ftpSaving || (ftpCfg !== null && !ftpCfg.installed)}
              className="btn-primary py-1.5 px-3.5 text-xs"
            >
              {ftpSaving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />}
              {ftpSaving ? 'Aplicando...' : 'Salvar e Aplicar'}
            </button>
          </div>
        </form>
          )}
        </div>
      )}

      {/* Accordion 5: Usuários & Permissões (somente Admin) */}
      {isAdmin && (
        <div className="glass-card overflow-hidden">
          <button
            type="button"
            onClick={() => toggleAdvSection('users')}
            className="flex w-full items-center justify-between gap-3 p-4 sm:p-5 text-left transition hover:bg-white/[0.03]"
          >
            <div className="flex items-center gap-2.5 min-w-0">
              <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-amber-500/10 border border-amber-500/20">
                <Users className="h-4 w-4 text-amber-300" />
              </div>
              <div className="min-w-0">
                <h3 className="text-sm font-semibold text-zinc-100">
                  Usuários &amp; Permissões ({users.length})
                </h3>
                <p className="text-xs text-zinc-400 truncate">
                  Gerencie contas, escopos de pasta e acesso ao Cofre Seguro
                </p>
              </div>
            </div>
            <ChevronDown
              className={`h-4 w-4 text-zinc-400 shrink-0 transition-transform ${
                openAdvSection === 'users' ? 'rotate-180' : ''
              }`}
            />
          </button>
          {openAdvSection === 'users' && (
          <div className="border-t border-white/[0.07] p-4 sm:p-6 space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <p className="text-xs text-zinc-400">
              Controle exatamente quais abas e se o Cofre aparecem para cada usuário.
            </p>
            <button type="button" onClick={openNewUser} className="btn-primary py-2 text-xs self-start sm:self-auto">
              <Plus className="h-4 w-4" />
              Novo Usuário
            </button>
          </div>

          <div className="space-y-2.5">
            {users.map((u) => (
              <div
                key={u.username}
                className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 rounded-xl border border-white/[0.06] bg-[#0A0C12]/70 p-3.5"
              >
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono text-sm font-semibold text-zinc-100">
                      {u.username}
                    </span>
                    <span
                      className={`rounded-md border px-1.5 py-0.5 text-[10px] font-medium ${
                        u.role === 'admin'
                          ? 'bg-emerald-500/15 border-emerald-500/30 text-emerald-300'
                          : 'bg-sky-500/15 border-sky-500/30 text-sky-300'
                      }`}
                    >
                      {u.role === 'admin' ? 'Admin' : 'Personalizado'}
                    </span>
                  </div>
                  <div className="mt-1.5 flex flex-wrap gap-1">
                    {u.role === 'admin' ? (
                      <span className="rounded bg-white/[0.05] px-1.5 py-0.5 text-[10px] text-zinc-300">
                        Acesso total (inclui Cofre, Terminal e Sistema)
                      </span>
                    ) : (
                      <>
                        {PERM_LABELS.filter((p) => u.permissions[p.key]).map((p) => (
                          <span
                            key={p.key}
                            className={`rounded px-1.5 py-0.5 text-[10px] ${
                              p.key === 'vault'
                                ? 'bg-amber-500/15 text-amber-200'
                                : 'bg-white/[0.06] text-zinc-300'
                            }`}
                          >
                            {p.label}
                          </span>
                        ))}
                        {u.permissions.files && (
                          <span className="rounded bg-sky-500/10 px-1.5 py-0.5 text-[10px] text-sky-300 font-mono">
                            Arquivos:{' '}
                            {u.permissions.files_scope === 'full'
                              ? 'Completo'
                              : u.permissions.files_scope === 'custom'
                              ? u.permissions.files_root || 'Personalizada'
                              : 'Só Mídia'}
                          </span>
                        )}
                      </>
                    )}
                  </div>
                </div>

                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    onClick={() => openEditUser(u)}
                    className="btn-secondary py-1.5 px-2.5 text-xs"
                    title="Editar usuário e permissões"
                  >
                    <Pencil className="h-3.5 w-3.5" />
                  </button>
                  {u.username !== auth.username && (
                    <button
                      type="button"
                      onClick={() => handleDeleteUser(u)}
                      className="btn-danger py-1.5 px-2.5 text-xs"
                      title="Excluir usuário"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
          </div>
          )}
        </div>
      )}

          </div>
        )}
      </div>
      )}

      {/* Minha Conta */}
      <div className="glass-card p-6 max-w-2xl">
        <div className="flex items-center gap-2.5 mb-4">
          <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-violet-500/10 border border-violet-500/20">
            <Shield className="h-4 w-4 text-violet-400" />
          </div>
          <div>
            <h3 className="text-sm font-semibold text-zinc-100">Minha Conta</h3>
            <p className="text-xs text-zinc-400">
              Usuário atual:{' '}
              <code className="font-mono text-emerald-300">{auth.username || 'admin'}</code>
            </p>
          </div>
        </div>

        <form onSubmit={handleUpdateCredentials} className="space-y-3">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="mb-1 block text-xs text-zinc-400">Usuário</label>
              <input
                type="text"
                className="input-dark"
                value={newUsername}
                onChange={(e) => setNewUsername(e.target.value)}
              />
            </div>
            <div>
              <label className="mb-1 block text-xs text-zinc-400">Senha atual</label>
              <input
                type="password"
                className="input-dark"
                placeholder="Obrigatória para salvar"
                value={currentPassword}
                onChange={(e) => setCurrentPassword(e.target.value)}
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="mb-1 block text-xs text-zinc-400">
                Nova senha (opcional)
              </label>
              <input
                type="password"
                className="input-dark"
                placeholder="Deixe vazio para manter"
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
              />
            </div>
            <div>
              <label className="mb-1 block text-xs text-zinc-400">
                Confirmar nova senha
              </label>
              <input
                type="password"
                className="input-dark"
                placeholder="Repita a nova senha"
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
              />
            </div>
          </div>

          {authMsg && (
            <div
              className={`rounded-xl border px-3 py-2 text-xs ${
                authMsg.type === 'ok'
                  ? 'bg-emerald-500/10 border-emerald-500/25 text-emerald-300'
                  : 'bg-red-500/10 border-red-500/25 text-red-300'
              }`}
            >
              {authMsg.text}
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
            <button type="submit" disabled={saving} className="btn-primary">
              {saving ? 'Salvando...' : 'Salvar Credenciais'}
            </button>
            <div className="flex items-center gap-2 text-[11px] text-zinc-400">
              <Terminal className="h-3.5 w-3.5 text-emerald-400" />
              <span>
                Ou no terminal do Termux:{' '}
                <code className="font-mono text-emerald-300">deck-passwd</code>
              </span>
            </div>
          </div>
        </form>
      </div>

      {/* Modal Criar/Editar Usuário */}
      {userModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-sm p-4">
          <form
            onSubmit={handleSaveUser}
            className="glass-card w-full max-w-lg max-h-[90vh] overflow-y-auto p-6 space-y-4"
          >
            <div className="flex items-center justify-between pb-3 border-b border-white/[0.08]">
              <h3 className="text-base font-semibold text-zinc-100">
                {editingUser ? `Editar ${editingUser.username}` : 'Novo Usuário'}
              </h3>
              <button
                type="button"
                onClick={() => setUserModalOpen(false)}
                className="text-zinc-400 hover:text-zinc-100"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="mb-1 block text-xs text-zinc-400">Usuário</label>
                <input
                  className="input-dark font-mono"
                  disabled={Boolean(editingUser)}
                  placeholder="ex: maria"
                  value={uName}
                  onChange={(e) => setUName(e.target.value)}
                />
              </div>
              <div>
                <label className="mb-1 block text-xs text-zinc-400">
                  {editingUser ? 'Nova senha (opcional)' : 'Senha inicial'}
                </label>
                <input
                  type="password"
                  className="input-dark"
                  placeholder="mín. 4 caracteres"
                  value={uPass}
                  onChange={(e) => setUPass(e.target.value)}
                />
              </div>
            </div>

            <div>
              <div className="mb-1.5 text-xs text-zinc-400">Presets rápidos</div>
              <div className="flex flex-wrap gap-1.5">
                <button
                  type="button"
                  onClick={() => {
                    setURole('admin');
                    setUPerms({ ...ADMIN_PERMS });
                  }}
                  className="btn-secondary py-1 px-2.5 text-[11px]"
                >
                  Administrador
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setURole('user');
                    setUPerms({ ...CINEMA_PRESET });
                  }}
                  className="btn-secondary py-1 px-2.5 text-[11px]"
                >
                  Convidado Cinema
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setURole('user');
                    setUPerms({ ...FAMILY_PRESET });
                  }}
                  className="btn-secondary py-1 px-2.5 text-[11px]"
                >
                  Família
                </button>
              </div>
            </div>

            {uRole === 'admin' ? (
              <div className="rounded-xl bg-emerald-500/10 border border-emerald-500/25 px-3.5 py-2.5 text-xs text-emerald-300">
                Administradores têm acesso total a todas as abas, usuários e ao Cofre Seguro.
              </div>
            ) : (
              <div className="space-y-3">
                <div className="grid grid-cols-2 gap-2">
                  {PERM_LABELS.map((p) => (
                    <label
                      key={p.key}
                      className="flex items-center gap-2 rounded-xl border border-white/[0.07] bg-white/[0.03] px-3 py-2 text-xs text-zinc-200 cursor-pointer"
                    >
                      <input
                        type="checkbox"
                        checked={Boolean(uPerms[p.key])}
                        onChange={(e) =>
                          setUPerms((prev) => ({ ...prev, [p.key]: e.target.checked }))
                        }
                        className="accent-emerald-500"
                      />
                      <span>{p.label}</span>
                    </label>
                  ))}
                </div>

                {uPerms.files && (
                  <div className="space-y-2.5">
                    <div>
                      <label className="mb-1 block text-xs text-zinc-400">
                        Escopo da aba Arquivos
                      </label>
                      <select
                        className="input-dark"
                        value={uPerms.files_scope}
                        onChange={(e) => {
                          const sc = e.target.value as 'media' | 'custom' | 'full';
                          setUPerms((prev) => ({
                            ...prev,
                            files_scope: sc,
                            files_root:
                              sc === 'custom'
                                ? prev.files_root || `~/Downloads/usuarios/${uName.trim() || 'usuario'}`
                                : null,
                          }));
                        }}
                      >
                        <option value="media">Somente pasta de Mídia (~/Downloads/media)</option>
                        <option value="custom">Pasta dedicada personalizada</option>
                        <option value="full">Acesso completo ao servidor</option>
                      </select>
                    </div>

                    {uPerms.files_scope === 'custom' && (
                      <div className="space-y-2 rounded-xl border border-sky-500/20 bg-sky-500/5 p-3">
                        <label className="block text-[11px] text-sky-200">
                          Caminho da pasta dedicada
                        </label>
                        <input
                          className="input-dark font-mono text-xs"
                          placeholder="~/Downloads/usuarios/maria"
                          value={uPerms.files_root || ''}
                          onChange={(e) =>
                            setUPerms((prev) => ({ ...prev, files_root: e.target.value }))
                          }
                        />
                        {dirSuggestions.length > 0 && (
                          <div className="space-y-1">
                            <div className="text-[10px] text-sky-300/80">
                              Pastas sugeridas no servidor (clique para navegar):
                            </div>
                            <div className="flex flex-wrap gap-1 max-h-24 overflow-y-auto">
                              {dirSuggestions.map((dir) => (
                                <button
                                  key={dir}
                                  type="button"
                                  onClick={() =>
                                    setUPerms((prev) => ({
                                      ...prev,
                                      files_root: dir.endsWith('/') ? dir : `${dir}/`,
                                    }))
                                  }
                                  className="rounded-lg border border-sky-500/25 bg-[#0A0C12]/80 px-2 py-0.5 font-mono text-[10px] text-sky-200 hover:bg-sky-500/20"
                                >
                                  {dir}
                                </button>
                              ))}
                            </div>
                          </div>
                        )}
                        <div className="flex flex-wrap gap-1.5">
                          {[
                            ['Pasta exclusiva', `~/users/${uName.trim() || 'usuario'}`],
                            ['Filmes', '~/Downloads/media/filmes'],
                            ['Séries', '~/Downloads/media/series'],
                            ['Downloads', '~/Downloads'],
                          ].map(([lbl, p]) => (
                            <button
                              key={lbl}
                              type="button"
                              onClick={() => {
                                setUPerms((prev) => ({ ...prev, files_root: p }));
                                if (lbl === 'Pasta exclusiva') {
                                  setUCreateRoot(true);
                                  setUScaffoldDirs(true);
                                }
                              }}
                              className={`rounded-lg border px-2 py-0.5 text-[10px] ${
                                lbl === 'Pasta exclusiva'
                                  ? 'border-emerald-500/35 bg-emerald-500/15 text-emerald-200 hover:bg-emerald-500/25'
                                  : 'border-white/[0.08] bg-white/[0.04] text-zinc-300 hover:bg-white/[0.09]'
                              }`}
                            >
                              {lbl}
                            </button>
                          ))}
                        </div>
                        <label className="flex items-center gap-2 text-[11px] text-zinc-300 cursor-pointer pt-0.5">
                          <input
                            type="checkbox"
                            checked={uCreateRoot}
                            onChange={(e) => setUCreateRoot(e.target.checked)}
                            className="accent-emerald-500"
                          />
                          Criar a pasta automaticamente se não existir
                        </label>
                        {uCreateRoot && (
                          <label className="flex items-center gap-2 text-[11px] text-zinc-300 cursor-pointer">
                            <input
                              type="checkbox"
                              checked={uScaffoldDirs}
                              onChange={(e) => setUScaffoldDirs(e.target.checked)}
                              className="accent-emerald-500"
                            />
                            Criar estrutura inicial (Downloads, media/filmes, series, musicas)
                          </label>
                        )}
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}

            {uErr && (
              <div className="rounded-xl bg-red-500/10 border border-red-500/25 px-3 py-2 text-xs text-red-300">
                {uErr}
              </div>
            )}

            <div className="flex justify-end gap-2 pt-3 border-t border-white/[0.08]">
              <button
                type="button"
                onClick={() => setUserModalOpen(false)}
                className="btn-secondary"
              >
                Cancelar
              </button>
              <button type="submit" disabled={uSaving} className="btn-primary">
                {uSaving ? 'Salvando...' : 'Salvar Usuário'}
              </button>
            </div>
          </form>
        </div>
      )}
      {/* Modal Confirmação Exclusão de Usuário */}
      <ConfirmModal
        open={Boolean(deleteUserTarget)}
        variant="danger"
        title="Excluir usuário?"
        description="Esta conta perderá o acesso ao painel imediatamente."
        details={
          deleteUserTarget
            ? [
                { label: 'Usuário', value: deleteUserTarget.username },
                { label: 'Perfil', value: deleteUserTarget.role === 'admin' ? 'Administrador' : 'Padrão' },
              ]
            : []
        }
        confirmLabel="Excluir usuário"
        loading={deleteUserBusy}
        onConfirm={confirmDeleteUser}
        onCancel={() => !deleteUserBusy && setDeleteUserTarget(null)}
      />
      {userActionMsg && (
        <div
          className={`fixed bottom-4 right-4 z-[90] rounded-xl border px-3.5 py-2.5 text-xs shadow-xl backdrop-blur-md flex items-center gap-2 ${
            userActionMsg.type === 'ok'
              ? 'border-emerald-500/35 bg-emerald-500/15 text-emerald-200'
              : 'border-red-500/35 bg-red-500/15 text-red-200'
          }`}
        >
          <span>{userActionMsg.text}</span>
          <button
            type="button"
            onClick={() => setUserActionMsg(null)}
            className="opacity-70 hover:opacity-100"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}
    </div>
  );
}
