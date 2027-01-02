import { lazy, Suspense, useCallback, useEffect, useMemo, useState } from 'react';
import {
  ArrowDownUp,
  Check,
  Copy,
  Download,
  Film,
  FolderOpen,
  HelpCircle,
  LayoutDashboard,
  Loader2,
  Lock,
  LogOut,
  Monitor,
  Moon,
  Music,
  ScrollText,
  Server,
  Settings,
  Sun,
  Terminal,
} from 'lucide-react';
import { DeckLogo } from './components/DeckLogo';
import { LogDrawer } from './components/LogDrawer';
import { LoginScreen } from './components/LoginScreen';
import { MiniAudioPlayer } from './components/MiniAudioPlayer';
import { clearAllPreviewCache } from './components/VideoHoverThumb';
import { WelcomeGuideModal } from './components/WelcomeGuideModal';
import { api, ApiError } from './lib/api';
import { AudioPlayerProvider } from './lib/audioPlayerContext';
import { clearClientCache } from './lib/clientCache';
import { useTheme } from './lib/theme';
import type {
  AuthStatus,
  FilesNavTarget,
  NavTab,
  ServiceFormPayload,
  ServiceItem,
  TelemetryData,
  VaultNavTarget,
  VaultStatus,
} from './lib/types';
import { DashboardView } from './views/DashboardView';

const ServicesView = lazy(() =>
  import('./views/ServicesView').then((m) => ({ default: m.ServicesView }))
);
const CinemaView = lazy(() =>
  import('./views/CinemaView').then((m) => ({ default: m.CinemaView }))
);
const MusicView = lazy(() =>
  import('./views/MusicView').then((m) => ({ default: m.MusicView }))
);
const DownloaderView = lazy(() =>
  import('./views/DownloaderView').then((m) => ({ default: m.DownloaderView }))
);
const TorrentsView = lazy(() =>
  import('./views/TorrentsView').then((m) => ({ default: m.TorrentsView }))
);
const FilesView = lazy(() =>
  import('./views/FilesView').then((m) => ({ default: m.FilesView }))
);
const VaultView = lazy(() =>
  import('./views/VaultView').then((m) => ({ default: m.VaultView }))
);
const TerminalView = lazy(() =>
  import('./views/TerminalView').then((m) => ({ default: m.TerminalView }))
);
const LogsView = lazy(() =>
  import('./views/LogsView').then((m) => ({ default: m.LogsView }))
);
const SystemView = lazy(() =>
  import('./views/SystemView').then((m) => ({ default: m.SystemView }))
);

function ViewFallback() {
  return (
    <div className="flex min-h-[260px] items-center justify-center">
      <Loader2 className="h-6 w-6 text-emerald-400 animate-spin" />
    </div>
  );
}

const NAV_SECTIONS: { title: string; ids: NavTab[] }[] = [
  { title: 'Geral', ids: ['dashboard', 'services'] },
  { title: 'Mídia & Arquivos', ids: ['cinema', 'music', 'downloader', 'torrents', 'files', 'vault'] },
  { title: 'Sistema', ids: ['terminal', 'logs', 'system'] },
];

const NAV_ITEMS: { id: NavTab; label: string; icon: typeof LayoutDashboard }[] = [
  { id: 'dashboard', label: 'Dashboard', icon: LayoutDashboard },
  { id: 'services', label: 'Serviços', icon: Server },
  { id: 'cinema', label: 'Cinema', icon: Film },
  { id: 'music', label: 'Música', icon: Music },
  { id: 'downloader', label: 'Downloader', icon: Download },
  { id: 'torrents', label: 'Torrents', icon: ArrowDownUp },
  { id: 'files', label: 'Arquivos', icon: FolderOpen },
  { id: 'vault', label: 'Cofre', icon: Lock },
  { id: 'terminal', label: 'Terminal', icon: Terminal },
  { id: 'logs', label: 'Logs', icon: ScrollText },
  { id: 'system', label: 'Sistema', icon: Settings },
];

export default function App() {
  const {
    preference: themePref,
    resolved: themeResolved,
    setTheme,
    cycleTheme,
    accent,
    setAccent,
    surface,
    setSurface,
    radius,
    setRadius,
    density,
    setDensity,
    motion,
    setMotion,
    applyPreset,
    resetAppearance,
  } = useTheme();
  const [tab, setTab] = useState<NavTab>('dashboard');
  const [telemetry, setTelemetry] = useState<TelemetryData | null>(null);
  const [services, setServices] = useState<ServiceItem[]>([]);
  const [vaultStatus, setVaultStatus] = useState<VaultStatus | null>(null);
  const [busyIds, setBusyIds] = useState<Record<string, boolean>>({});
  const [logDrawerId, setLogDrawerId] = useState<string | null>(null);
  const [filesInitialTarget, setFilesInitialTarget] = useState<FilesNavTarget | null>(null);
  const [vaultInitialTarget, setVaultInitialTarget] = useState<VaultNavTarget | null>(null);
  const [auth, setAuth] = useState<AuthStatus | null>(null);
  const [appVersion, setAppVersion] = useState<string>('1.6.0');
  const [guideOpen, setGuideOpen] = useState(false);
  const [guideMode, setGuideMode] = useState<'tour' | 'manual'>('tour');
  const [toast, setToast] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [online, setOnline] = useState(true);
  const [copiedIp, setCopiedIp] = useState<string | null>(null);
  const [pageVisible, setPageVisible] = useState(() =>
    typeof document !== 'undefined' ? !document.hidden : true
  );

  useEffect(() => {
    const onVis = () => setPageVisible(!document.hidden);
    document.addEventListener('visibilitychange', onVis);
    return () => document.removeEventListener('visibilitychange', onVis);
  }, []);

  const notify = useCallback((type: 'ok' | 'err', text: string) => {
    setToast({ type, text });
    setTimeout(() => {
      setToast((prev) => (prev?.text === text ? null : prev));
    }, 3500);
  }, []);

  const forceRelogin = useCallback(() => {
    clearClientCache();
    clearAllPreviewCache();
    setAuth((prev) => ({
      configured: prev?.configured ?? true,
      authenticated: false,
      username: null,
      role: null,
      permissions: null,
    }));
  }, []);

  const can = useCallback(
    (perm: NavTab) => {
      if (!auth?.authenticated) return false;
      if (auth.role === 'admin') return true;
      if (perm === 'music') {
        return auth.permissions?.music !== undefined
          ? Boolean(auth.permissions.music)
          : Boolean(auth.permissions?.files);
      }
      return Boolean(auth.permissions?.[perm]);
    },
    [auth]
  );

  const visibleNavItems = useMemo(
    () => NAV_ITEMS.filter((item) => can(item.id)),
    [can]
  );

  // Garante que a aba ativa seja sempre uma aba permitida para o usuário
  useEffect(() => {
    if (!auth?.authenticated || visibleNavItems.length === 0) return;
    if (!visibleNavItems.some((i) => i.id === tab)) {
      setTab(visibleNavItems[0].id);
    }
  }, [auth?.authenticated, visibleNavItems, tab]);

  const refreshAuth = useCallback(async (next?: AuthStatus) => {
    if (next) {
      setAuth(next);
      return;
    }
    try {
      const status = await api.getAuthStatus();
      setAuth(status);
    } catch {
      setOnline(false);
    }
  }, []);

  const needsTelemetry =
    auth?.authenticated && (can('dashboard') || can('cinema') || can('services') || can('system'));
  const needsServices =
    auth?.authenticated && (can('dashboard') || can('cinema') || can('services') || can('system'));
  const canVault = auth?.authenticated && can('vault');

  const refreshAll = useCallback(async () => {
    if (!needsTelemetry && !needsServices && !canVault) {
      setOnline(true);
      return;
    }
    try {
      const tasks: Promise<unknown>[] = [];
      if (needsTelemetry) tasks.push(api.getTelemetry().then(setTelemetry));
      if (needsServices) tasks.push(api.getServices().then(setServices));
      if (canVault) tasks.push(api.vaultStatus().then(setVaultStatus).catch(() => {}));
      await Promise.all(tasks);
      setOnline(true);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        forceRelogin();
        return;
      }
      if (!(err instanceof ApiError && err.status === 403)) {
        setOnline(false);
      }
    }
  }, [needsTelemetry, needsServices, canVault, forceRelogin]);

  const handleLockVault = useCallback(async () => {
    try {
      const st = await api.vaultLock();
      setVaultStatus(st);
      notify('ok', 'Cofre trancado e chave limpa da memória.');
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        forceRelogin();
        return;
      }
      notify('err', err instanceof Error ? err.message : 'Erro ao trancar o Cofre.');
    }
  }, [notify, forceRelogin]);

  useEffect(() => {
    refreshAuth();
    api
      .getHealth()
      .then((h) => {
        if (h?.version) setAppVersion(h.version);
      })
      .catch(() => {});
  }, [refreshAuth]);

  // Exibe automaticamente o Tour de boas-vindas no primeiro acesso de cada usuário
  useEffect(() => {
    if (!auth?.authenticated || !auth.username) return;
    try {
      const seenKey = `termux_deck_guide_seen_${auth.username.toLowerCase()}`;
      if (localStorage.getItem(seenKey) !== '1') {
        setGuideMode('tour');
        setGuideOpen(true);
      }
    } catch {
      // ignore storage errors
    }
  }, [auth?.authenticated, auth?.username]);

  const handleCloseGuide = useCallback(
    (markSeen = true) => {
      setGuideOpen(false);
      if (markSeen && auth?.username) {
        try {
          localStorage.setItem(
            `termux_deck_guide_seen_${auth.username.toLowerCase()}`,
            '1'
          );
        } catch {
          // ignore
        }
      }
    },
    [auth?.username]
  );

  const openGuide = useCallback((mode: 'tour' | 'manual') => {
    setGuideMode(mode);
    setGuideOpen(true);
  }, []);

  const isTelemetryTab =
    tab === 'dashboard' || tab === 'services' || tab === 'cinema' || tab === 'system';

  useEffect(() => {
    if (!auth?.authenticated || !pageVisible) return;
    if (!needsTelemetry && !needsServices && !canVault) {
      setOnline(true);
      return;
    }

    let closed = false;
    let es: EventSource | null = null;
    let fallbackTimer: number | null = null;
    const intervalMs = isTelemetryTab ? 5000 : 20000;

    const startFallback = () => {
      if (closed || fallbackTimer !== null) return;
      refreshAll();
      fallbackTimer = window.setInterval(refreshAll, intervalMs);
    };

    if (typeof EventSource !== 'undefined') {
      const mode = isTelemetryTab ? 'active' : 'idle';
      try {
        es = new EventSource(`/api/events/stream?mode=${mode}`, {
          withCredentials: true,
        });
        es.addEventListener('snapshot', (ev) => {
          if (closed) return;
          try {
            const data = JSON.parse((ev as MessageEvent).data || '{}') as {
              telemetry?: TelemetryData;
              services?: ServiceItem[];
              vault_status?: VaultStatus;
            };
            if (data.telemetry) setTelemetry(data.telemetry);
            if (data.services) setServices(data.services);
            if (data.vault_status) setVaultStatus(data.vault_status);
            setOnline(true);
          } catch {
            // ignore malformed event payload
          }
        });
        es.onerror = () => {
          if (closed) return;
          es?.close();
          es = null;
          startFallback();
        };
      } catch {
        startFallback();
      }
    } else {
      startFallback();
    }

    return () => {
      closed = true;
      es?.close();
      if (fallbackTimer !== null) window.clearInterval(fallbackTimer);
    };
  }, [
    auth?.authenticated,
    pageVisible,
    isTelemetryTab,
    needsTelemetry,
    needsServices,
    canVault,
    refreshAll,
  ]);

  const handleActionError = (err: unknown) => {
    if (err instanceof ApiError && err.status === 401) {
      forceRelogin();
      return;
    }
    notify('err', err instanceof Error ? err.message : 'Erro inesperado.');
  };

  const runServiceAction = async (
    id: string,
    fn: () => Promise<ServiceItem>,
    okMsg: string
  ) => {
    setBusyIds((p) => ({ ...p, [id]: true }));
    try {
      const updated = await fn();
      setServices((prev) => prev.map((s) => (s.id === id ? updated : s)));
      notify('ok', okMsg);
    } catch (err) {
      handleActionError(err);
    } finally {
      setBusyIds((p) => ({ ...p, [id]: false }));
      refreshAll();
    }
  };

  const handleStart = (id: string) =>
    runServiceAction(id, () => api.startService(id), `Serviço '${id}' iniciado.`);
  const handleStop = (id: string) =>
    runServiceAction(id, () => api.stopService(id), `Serviço '${id}' parado.`);
  const handleRestart = (id: string) =>
    runServiceAction(id, () => api.restartService(id), `Serviço '${id}' reiniciado.`);
  const handleToggleAutostart = (id: string, next: boolean) =>
    runServiceAction(
      id,
      () => api.setAutostart(id, next),
      next ? 'Auto-start ativado.' : 'Auto-start desativado.'
    );

  const handleSaveService = async (payload: ServiceFormPayload, isEdit: boolean) => {
    try {
      if (isEdit) {
        await api.updateService(payload.id, payload);
        notify('ok', `Serviço '${payload.name}' atualizado.`);
      } else {
        await api.createService(payload);
        notify('ok', `Serviço '${payload.name}' criado.`);
      }
      await refreshAll();
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        forceRelogin();
      }
      throw err;
    }
  };

  const handleDeleteService = async (id: string) => {
    try {
      await api.deleteService(id);
      notify('ok', `Serviço '${id}' removido.`);
      await refreshAll();
    } catch (err) {
      handleActionError(err);
    }
  };

  const handleLogout = async () => {
    await api.logout().catch(() => {});
    setTelemetry(null);
    setServices([]);
    setVaultStatus(null);
    setLogDrawerId(null);
    forceRelogin();
    notify('ok', 'Sessão encerrada.');
  };

  if (auth === null) {
    return (
      <div className="min-h-screen flex items-center justify-center">
        <Loader2 className="h-7 w-7 text-emerald-400 animate-spin" />
      </div>
    );
  }

  if (!auth.configured || !auth.authenticated) {
    return (
      <LoginScreen
        configured={auth.configured}
        setupCodeRequired={Boolean(auth.setup_code_required)}
        appVersion={appVersion}
        themePref={themePref}
        onCycleTheme={cycleTheme}
        onSuccess={(status) => {
          setAuth(status);
          notify('ok', `Bem-vindo, ${status.username || 'admin'}!`);
        }}
      />
    );
  }

  const jellyfin = services.find((s) => s.id === 'jellyfin');
  const runningCount = services.filter((s) => s.status === 'running').length;
  const activeDrawerName = logDrawerId
    ? services.find((s) => s.id === logDrawerId)?.name || logDrawerId
    : undefined;

  const copyAddr = (ip: string) => {
    navigator.clipboard?.writeText(ip).catch(() => {});
    setCopiedIp(ip);
    notify('ok', `IP copiado: ${ip}`);
    setTimeout(() => setCopiedIp((cur) => (cur === ip ? null : cur)), 1600);
  };

  return (
    <AudioPlayerProvider>
    <div className="min-h-screen flex flex-col md:flex-row">
      {/* Sidebar Desktop */}
      <aside className="glass-chrome hidden md:flex md:w-[244px] md:shrink-0 flex-col justify-between border-r p-4 sticky top-0 h-screen">
        <div className="min-h-0 overflow-y-auto no-scrollbar">
          <div className="flex items-center gap-3 px-2 py-1.5 mb-5">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl bg-gradient-to-br from-emerald-500/25 to-sky-500/15 border border-emerald-500/30 shadow-inner">
              <DeckLogo className="h-5 w-5 text-emerald-400" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-1.5">
                <span className="text-sm font-semibold tracking-tight text-zinc-50">
                  Termux Deck
                </span>
                <span className="rounded-md border border-emerald-500/25 bg-emerald-500/10 px-1.5 py-0.5 font-mono text-[9px] font-medium text-emerald-300">
                  v{telemetry?.app_version || appVersion}
                </span>
              </div>
              <div className="text-[11px] text-zinc-400 truncate max-w-[144px]">
                {telemetry?.device.model
                  ? `${telemetry.device.model} · Termux`
                  : 'Android · Termux'}
              </div>
            </div>
          </div>

          <nav className="space-y-4">
            {NAV_SECTIONS.map((section) => {
              const items = visibleNavItems.filter((item) =>
                section.ids.includes(item.id)
              );
              if (items.length === 0) return null;
              return (
                <div key={section.title} className="space-y-1">
                  <div className="label-micro px-3 pb-0.5 text-zinc-500">
                    {section.title}
                  </div>
                  {items.map(({ id, label, icon: Icon }) => {
                    const active = tab === id;
                    return (
                      <button
                        key={id}
                        type="button"
                        onClick={() => setTab(id)}
                        className={`relative flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-[13px] font-medium transition-[background-color,color,border-color,transform] duration-150 active:scale-[0.98] ${
                          active
                            ? 'bg-emerald-500/14 text-emerald-300 border border-emerald-500/25 shadow-[inset_0_1px_0_rgba(255,255,255,0.08)]'
                            : 'text-zinc-400 border border-transparent hover:bg-white/[0.05] hover:text-zinc-100'
                        }`}
                      >
                        <Icon className="h-4 w-4 shrink-0" />
                        <span className="truncate">{label}</span>
                        {id === 'cinema' && jellyfin?.status === 'running' && (
                          <span className="ml-auto h-2 w-2 shrink-0 rounded-full bg-emerald-400" />
                        )}
                        {id === 'vault' && vaultStatus?.unlocked && (
                          <span
                            className="ml-auto h-2 w-2 shrink-0 rounded-full bg-amber-400 animate-pulse"
                            title="Cofre destrancado"
                          />
                        )}
                      </button>
                    );
                  })}
                </div>
              );
            })}
          </nav>
        </div>

        <div className="space-y-2 pt-3 border-t border-white/[0.06]">
          <div className="rounded-2xl bg-white/[0.03] border border-white/[0.07] p-3 text-xs space-y-1.5">
            <div className="flex items-center gap-2">
              <span
                className={`h-2 w-2 rounded-full ${
                  online ? 'bg-emerald-400' : 'bg-red-400'
                }`}
              />
              <span className="text-zinc-200 font-medium">
                {online ? 'Servidor online' : 'Reconectando...'}
              </span>
            </div>
            <button
              type="button"
              onClick={() => copyAddr(telemetry?.network.lan_ip || window.location.hostname)}
              className="flex w-full items-center justify-between gap-2 rounded-lg px-1.5 py-1 -mx-1.5 text-left hover:bg-white/[0.05] transition-colors"
              title="Copiar IP local"
            >
              <span className="font-mono text-[11px] text-zinc-400 truncate">
                {telemetry?.network.lan_ip || window.location.hostname}
              </span>
              {copiedIp === (telemetry?.network.lan_ip || window.location.hostname) ? (
                <Check className="h-3 w-3 shrink-0 text-emerald-400" />
              ) : (
                <Copy className="h-3 w-3 shrink-0 text-zinc-500" />
              )}
            </button>
            {telemetry?.network.tailscale_ip && (
              <button
                type="button"
                onClick={() => copyAddr(telemetry.network.tailscale_ip!)}
                className="flex w-full items-center justify-between gap-2 rounded-lg px-1.5 py-0.5 -mx-1.5 text-left hover:bg-white/[0.05] transition-colors"
                title="Copiar IP Tailscale"
              >
                <span className="font-mono text-[10px] text-sky-400/90 truncate">
                  TS: {telemetry.network.tailscale_ip}
                </span>
                {copiedIp === telemetry.network.tailscale_ip ? (
                  <Check className="h-3 w-3 shrink-0 text-emerald-400" />
                ) : (
                  <Copy className="h-3 w-3 shrink-0 text-zinc-500" />
                )}
              </button>
            )}
          </div>

          <button
            type="button"
            onClick={handleLogout}
            className="flex w-full items-center justify-center gap-2 rounded-xl border border-white/[0.07] bg-white/[0.03] px-3 py-2 text-xs text-zinc-400 transition-[background-color,border-color,color] duration-150 hover:bg-red-500/10 hover:border-red-500/25 hover:text-red-300"
          >
            <LogOut className="h-3.5 w-3.5" />
            <span>Sair ({auth.username || 'admin'})</span>
          </button>
        </div>
      </aside>

      {/* Main Content */}
      <div className="flex-1 min-w-0 flex flex-col pb-36 md:pb-8">
        <header className="glass-chrome sticky top-0 z-30 flex items-center justify-between border-b px-4 sm:px-6 h-14 sm:h-16">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="md:hidden flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-emerald-500/20 border border-emerald-500/30">
              <DeckLogo className="h-4 w-4 text-emerald-400" />
            </div>
            <h1 className="heading-section text-sm sm:text-base font-semibold text-zinc-100 truncate">
              {visibleNavItems.find((i) => i.id === tab)?.label}
            </h1>
            {services.length > 0 && (
              <span className="hidden lg:inline-flex items-center gap-1.5 rounded-full border border-white/[0.08] bg-white/[0.04] px-2.5 py-0.5 font-mono text-[11px] text-zinc-400">
                <span className={`h-1.5 w-1.5 rounded-full ${online ? 'bg-emerald-400' : 'bg-red-400'}`} />
                {runningCount}/{services.length} ativos
                {telemetry?.uptime.human ? ` · ${telemetry.uptime.human}` : ''}
              </span>
            )}
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => openGuide('manual')}
              className="btn-secondary py-1.5 px-2.5 text-xs"
              title="Manual de uso e Tour guiado"
              aria-label="Ajuda e Manual"
            >
              <HelpCircle className="h-3.5 w-3.5" />
              <span className="hidden md:inline">Ajuda</span>
            </button>
            <button
              type="button"
              onClick={cycleTheme}
              className="btn-secondary py-1.5 px-2.5 text-xs"
              title={`Tema: ${
                themePref === 'system'
                  ? `Sistema (${themeResolved === 'dark' ? 'Escuro' : 'Claro'})`
                  : themePref === 'light'
                  ? 'Claro'
                  : 'Escuro'
              } — clique para alternar`}
            >
              {themePref === 'system' ? (
                <Monitor className="h-3.5 w-3.5" />
              ) : themePref === 'light' ? (
                <Sun className="h-3.5 w-3.5 text-amber-500" />
              ) : (
                <Moon className="h-3.5 w-3.5 text-sky-400" />
              )}
              <span className="hidden sm:inline">
                {themePref === 'system'
                  ? 'Sistema'
                  : themePref === 'light'
                  ? 'Claro'
                  : 'Escuro'}
              </span>
            </button>
            <span className="hidden sm:inline text-xs text-zinc-400 font-mono">
              {auth.username || 'admin'}
            </span>
            <button
              type="button"
              onClick={handleLogout}
              className="btn-secondary py-1.5 px-3 text-xs"
              title="Encerrar sessão"
            >
              <LogOut className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">Sair</span>
            </button>
          </div>
        </header>

        <main className="mx-auto w-full max-w-6xl px-4 sm:px-6 py-6">
          <div key={tab} className="animate-view-in">
          <Suspense fallback={<ViewFallback />}>
          {tab === 'dashboard' && can('dashboard') && (
            <DashboardView
              telemetry={telemetry}
              services={services}
              busyIds={busyIds}
              onStart={handleStart}
              onStop={handleStop}
              onRestart={handleRestart}
              onLogs={(id) => setLogDrawerId(id)}
              onOpenTab={(t) => setTab(t)}
              vaultStatus={canVault ? vaultStatus : null}
              onLockVault={handleLockVault}
              canFiles={can('files')}
              onOpenFileMedia={(parentPath, fileName) => {
                setFilesInitialTarget({
                  path: parentPath,
                  highlight: fileName,
                  autoOpenMedia: fileName,
                  ts: Date.now(),
                });
                setTab('files');
              }}
            />
          )}
          {tab === 'services' && can('services') && (
            <ServicesView
              services={services}
              busyIds={busyIds}
              isAdmin={auth.role === 'admin'}
              onStart={handleStart}
              onStop={handleStop}
              onRestart={handleRestart}
              onToggleAutostart={handleToggleAutostart}
              onLogs={(id) => setLogDrawerId(id)}
              onSaveService={handleSaveService}
              onDeleteService={handleDeleteService}
              onOpenTab={(t) => setTab(t)}
            />
          )}
          {tab === 'cinema' && can('cinema') && (
            <CinemaView
              jellyfin={jellyfin}
              telemetry={telemetry}
              busy={Boolean(busyIds['jellyfin'])}
              onStart={handleStart}
              onStop={handleStop}
              onLogs={(id) => setLogDrawerId(id)}
            />
          )}
          {tab === 'music' && can('music') && (
            <MusicView onNotify={notify} />
          )}
          {tab === 'downloader' && can('downloader') && (
            <DownloaderView
              onAuthRequired={forceRelogin}
              onNotify={notify}
              onOpenFolder={(dir, highlight) => {
                setFilesInitialTarget({ path: dir, highlight, ts: Date.now() });
                setTab('files');
              }}
              onOpenVault={(target) => {
                setVaultInitialTarget({ ...target, ts: Date.now() });
                setTab('vault');
              }}
              onOpenTab={(t) => setTab(t)}
              onVaultUnlocked={(st) => setVaultStatus(st)}
            />
          )}
          {tab === 'torrents' && can('torrents') && (
            <TorrentsView
              isAdmin={auth.role === 'admin'}
              canVault={can('vault')}
              onAuthRequired={forceRelogin}
              onNotify={notify}
              onOpenFolder={(dir) => {
                setFilesInitialTarget({ path: dir, ts: Date.now() });
                setTab('files');
              }}
              onOpenTab={(t) => setTab(t)}
              onVaultUnlocked={(st) => setVaultStatus(st)}
            />
          )}
          {tab === 'files' && can('files') && (
            <FilesView
              initialTarget={filesInitialTarget}
              onTargetConsumed={() => setFilesInitialTarget(null)}
              canVault={can('vault')}
              onOpenTab={(t) => setTab(t)}
              onAuthRequired={forceRelogin}
              onNotify={notify}
            />
          )}
          {tab === 'vault' && can('vault') && (
            <VaultView
              canFiles={can('files')}
              initialTarget={vaultInitialTarget}
              onTargetConsumed={() => setVaultInitialTarget(null)}
              onOpenFolder={(dir) => {
                setFilesInitialTarget({ path: dir, ts: Date.now() });
                setTab('files');
              }}
              onAuthRequired={forceRelogin}
              onNotify={notify}
            />
          )}
          {tab === 'terminal' && can('terminal') && (
            <TerminalView onAuthRequired={forceRelogin} />
          )}
          {tab === 'logs' && can('logs') && (
            <LogsView onAuthRequired={forceRelogin} />
          )}
          {tab === 'system' && can('system') && (
            <SystemView
              telemetry={telemetry}
              services={services}
              auth={auth}
              onAuthChanged={refreshAuth}
              onOpenTab={(t) => setTab(t)}
              themePref={themePref}
              themeResolved={themeResolved}
              onThemeChange={setTheme}
              accent={accent}
              onAccentChange={setAccent}
              surface={surface}
              onSurfaceChange={setSurface}
              radius={radius}
              onRadiusChange={setRadius}
              density={density}
              onDensityChange={setDensity}
              motion={motion}
              onMotionChange={setMotion}
              onApplyPreset={applyPreset}
              onResetAppearance={resetAppearance}
              appVersion={telemetry?.app_version || appVersion}
              onOpenGuide={openGuide}
            />
          )}
          </Suspense>
          </div>
        </main>
      </div>

      {/* Bottom Navigation Mobile */}
      <nav className="glass-chrome no-scrollbar md:hidden fixed bottom-0 inset-x-0 z-40 flex items-center gap-0.5 overflow-x-auto border-t px-1.5 pt-1.5 pb-[max(0.4rem,env(safe-area-inset-bottom))]">
        {visibleNavItems.map(({ id, label, icon: Icon }) => {
          const active = tab === id;
          return (
            <button
              key={id}
              type="button"
              onClick={() => setTab(id)}
              className={`relative flex shrink-0 min-w-[60px] flex-col items-center justify-center gap-0.5 rounded-xl py-1.5 px-2.5 text-[10px] font-medium transition-[background-color,color,transform] duration-150 active:scale-95 ${
                active ? 'text-emerald-300 bg-emerald-500/12' : 'text-zinc-500'
              }`}
            >
              {id === 'vault' && vaultStatus?.unlocked && (
                <span className="absolute top-1 right-2 h-2 w-2 rounded-full bg-amber-400 animate-pulse" />
              )}
              <Icon className="h-4 w-4" />
              <span className="whitespace-nowrap">{label}</span>
            </button>
          );
        })}
      </nav>

      {/* Drawer de Logs */}
      <LogDrawer
        sourceId={logDrawerId}
        sourceName={activeDrawerName}
        onClose={() => setLogDrawerId(null)}
        onAuthRequired={forceRelogin}
      />

      {/* Tour Guiado & Manual de Uso */}
      <WelcomeGuideModal
        open={guideOpen}
        initialMode={guideMode}
        version={telemetry?.app_version || appVersion}
        username={auth.username || 'admin'}
        isAdmin={auth.role === 'admin'}
        visibleTabs={visibleNavItems.map((i) => i.id)}
        onNavigateTab={(t) => setTab(t)}
        onClose={handleCloseGuide}
      />

      {/* Mini-player contínuo fora da aba Música */}
      {tab !== 'music' && (
        <MiniAudioPlayer onOpenMusic={() => setTab('music')} />
      )}

      {/* Toast */}
      {toast && (
        <div
          className={`fixed bottom-24 md:bottom-6 right-4 z-50 rounded-xl border px-4 py-2.5 text-xs font-medium shadow-xl backdrop-blur-xl ${
            toast.type === 'ok'
              ? 'bg-emerald-950/90 border-emerald-500/35 text-emerald-200'
              : 'bg-red-950/90 border-red-500/35 text-red-200'
          }`}
        >
          {toast.text}
        </div>
      )}
    </div>
    </AudioPlayerProvider>
  );
}
