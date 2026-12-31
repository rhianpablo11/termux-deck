import { FormEvent, useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  ChevronDown,
  FolderOpen,
  Gauge,
  Link2,
  Loader2,
  Lock,
  Pause,
  Play,
  Plus,
  Shield,
  ShieldCheck,
  Trash2,
  Upload,
} from 'lucide-react';
import { ConfirmModal } from '../components/ConfirmModal';
import { InlineVaultUnlock } from '../components/InlineVaultUnlock';
import { api, ApiError } from '../lib/api';
import { formatBytes, formatDuration } from '../lib/format';
import type {
  NavTab,
  TorrentItem,
  TorrentLimits,
  TorrentOverview,
  TorrentSecurityStatus,
  VaultStatus,
} from '../lib/types';

interface Props {
  isAdmin: boolean;
  canVault?: boolean;
  onAuthRequired: () => void;
  onNotify: (type: 'ok' | 'err', text: string) => void;
  onOpenFolder: (path: string) => void;
  onOpenTab?: (tab: NavTab) => void;
  onVaultUnlocked?: (st: VaultStatus) => void;
}

const STATUS_BADGE: Record<TorrentItem['status'], { label: string; cls: string }> = {
  downloading: { label: 'Baixando', cls: 'bg-sky-500/15 border-sky-500/30 text-sky-300' },
  seeding: { label: 'Semeando', cls: 'bg-emerald-500/15 border-emerald-500/30 text-emerald-300' },
  stopped: { label: 'Pausado', cls: 'bg-zinc-500/15 border-white/[0.1] text-zinc-400' },
  check: { label: 'Verificando', cls: 'bg-amber-500/15 border-amber-500/30 text-amber-300' },
  check_wait: { label: 'Fila verif.', cls: 'bg-amber-500/10 border-amber-500/20 text-amber-200' },
  download_wait: { label: 'Na fila', cls: 'bg-zinc-500/15 border-white/[0.1] text-zinc-300' },
  seed_wait: { label: 'Fila seed', cls: 'bg-emerald-500/10 border-emerald-500/20 text-emerald-200' },
};

export function TorrentsView({
  isAdmin,
  canVault = false,
  onAuthRequired,
  onNotify,
  onOpenFolder,
  onOpenTab,
  onVaultUnlocked,
}: Props) {
  const [overview, setOverview] = useState<TorrentOverview | null>(null);
  const [offlineMsg, setOfflineMsg] = useState<string | null>(null);
  const [magnet, setMagnet] = useState('');
  const [dest, setDest] = useState('');
  const [destToVault, setDestToVault] = useState(false);
  const [vaultSubpath, setVaultSubpath] = useState('');
  const [autoEncrypt, setAutoEncrypt] = useState(false);
  const [showSecAdvanced, setShowSecAdvanced] = useState(false);
  const [vaultDirs, setVaultDirs] = useState<string[]>(['']);
  const [adding, setAdding] = useState(false);
  const [confirmTorrent, setConfirmTorrent] = useState<{
    t: TorrentItem;
    action: 'remove' | 'remove_data';
  } | null>(null);
  const [removingTorrent, setRemovingTorrent] = useState(false);

  // Limites
  const [limits, setLimits] = useState<TorrentLimits | null>(null);
  const [savingLimits, setSavingLimits] = useState(false);

  // Segurança porta 9091 (admin)
  const [sec, setSec] = useState<TorrentSecurityStatus | null>(null);
  const [secAuthReq, setSecAuthReq] = useState(false);
  const [secUser, setSecUser] = useState('admin');
  const [secPass, setSecPass] = useState('');
  const [secLocalOnly, setSecLocalOnly] = useState(false);
  const [savingSec, setSavingSec] = useState(false);

  const torrentFileRef = useRef<HTMLInputElement>(null);

  const handleErr = useCallback(
    (err: unknown) => {
      if (err instanceof ApiError && err.status === 401) {
        onAuthRequired();
        return;
      }
      onNotify('err', err instanceof Error ? err.message : 'Erro no gerenciador de torrents.');
    },
    [onAuthRequired, onNotify]
  );

  const refresh = useCallback(async () => {
    try {
      const data = await api.getTorrents();
      setOverview(data);
      setOfflineMsg(null);
      setLimits((prev) => prev || data.limits);
      setDest((prev) => prev || data.destinations[0]?.path || data.download_dir || '');
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        onAuthRequired();
        return;
      }
      setOfflineMsg(
        err instanceof Error ? err.message : 'Transmission indisponível no momento.'
      );
    }
  }, [onAuthRequired]);

  useEffect(() => {
    refresh();
    if (isAdmin) {
      api
        .getTorrentSecurity()
        .then((s) => {
          setSec(s);
          setSecAuthReq(s.auth_required);
          setSecUser(s.username || 'admin');
          setSecLocalOnly(s.local_only);
        })
        .catch(() => {});
    }
    const timer = setInterval(refresh, 3000);
    return () => clearInterval(timer);
  }, [refresh, isAdmin]);

  useEffect(() => {
    if (!destToVault || !overview?.vault_unlocked) return;
    let active = true;
    api
      .vaultOpenDirs()
      .then((dirs) => {
        if (active) setVaultDirs(dirs.length > 0 ? dirs : ['']);
      })
      .catch(() => {
        if (active) setVaultDirs(['']);
      });
    return () => {
      active = false;
    };
  }, [destToVault, overview?.vault_unlocked]);

  const handleVaultUnlocked = useCallback(
    async (st: VaultStatus) => {
      onVaultUnlocked?.(st);
      onNotify('ok', 'Cofre destrancado!');
      api
        .vaultOpenDirs()
        .then((dirs) => setVaultDirs(dirs.length > 0 ? dirs : ['']))
        .catch(() => setVaultDirs(['']));
      await refresh();
    },
    [onVaultUnlocked, onNotify, refresh]
  );

  const handleAdd = async (e: FormEvent) => {
    e.preventDefault();
    if (!magnet.trim()) return;
    if (destToVault && !overview?.vault_unlocked) {
      onNotify('err', 'Destranque o Cofre antes de baixar torrents direto nele.');
      return;
    }
    setAdding(true);
    try {
      await api.addTorrentUrl(
        magnet.trim(),
        destToVault ? undefined : dest || undefined,
        destToVault,
        vaultSubpath,
        destToVault ? autoEncrypt : false
      );
      setMagnet('');
      onNotify(
        'ok',
        destToVault
          ? autoEncrypt
            ? 'Torrent adicionado no Cofre (auto → AES-256 ao concluir)!'
            : 'Torrent adicionado direto no Cofre (Opção A)!'
          : 'Torrent adicionado!'
      );
      await refresh();
    } catch (err) {
      handleErr(err);
    } finally {
      setAdding(false);
    }
  };

  const handleUploadTorrent = async (file: File) => {
    if (destToVault && !overview?.vault_unlocked) {
      onNotify('err', 'Destranque o Cofre antes de baixar torrents direto nele.');
      if (torrentFileRef.current) torrentFileRef.current.value = '';
      return;
    }
    setAdding(true);
    try {
      await api.uploadTorrentFile(
        file,
        destToVault ? undefined : dest || undefined,
        destToVault,
        vaultSubpath,
        destToVault ? autoEncrypt : false
      );
      onNotify(
        'ok',
        destToVault
          ? autoEncrypt
            ? `Arquivo .torrent adicionado no Cofre (auto → AES-256): ${file.name}`
            : `Arquivo .torrent adicionado direto no Cofre: ${file.name}`
          : `Arquivo .torrent adicionado: ${file.name}`
      );
      await refresh();
    } catch (err) {
      handleErr(err);
    } finally {
      setAdding(false);
      if (torrentFileRef.current) torrentFileRef.current.value = '';
    }
  };

  const handleAction = async (
    t: TorrentItem,
    action: 'start' | 'stop' | 'remove' | 'remove_data'
  ) => {
    if (action === 'remove_data' || action === 'remove') {
      setConfirmTorrent({ t, action });
      return;
    }
    try {
      await api.torrentAction(t.id, action);
      await refresh();
    } catch (err) {
      handleErr(err);
    }
  };

  const executeRemoveTorrent = async () => {
    if (!confirmTorrent) return;
    setRemovingTorrent(true);
    try {
      await api.torrentAction(confirmTorrent.t.id, confirmTorrent.action);
      setConfirmTorrent(null);
      await refresh();
    } catch (err) {
      handleErr(err);
    } finally {
      setRemovingTorrent(false);
    }
  };

  const handleSaveLimits = async () => {
    if (!limits) return;
    setSavingLimits(true);
    try {
      const updated = await api.updateTorrentLimits(limits);
      setLimits(updated);
      onNotify('ok', 'Limites do Transmission aplicados!');
    } catch (err) {
      handleErr(err);
    } finally {
      setSavingLimits(false);
    }
  };

  const handleSaveSecurity = async (e: FormEvent) => {
    e.preventDefault();
    if (secAuthReq && !sec?.auth_required && secPass.length < 4) {
      onNotify('err', 'Defina uma senha com pelo menos 4 caracteres.');
      return;
    }
    setSavingSec(true);
    try {
      const updated = await api.configureTorrentSecurity({
        auth_required: secAuthReq,
        username: secUser.trim() || 'admin',
        password: secPass || undefined,
        local_only: secLocalOnly,
      });
      setSec(updated);
      setSecPass('');
      onNotify('ok', 'Segurança do Transmission atualizada e serviço reiniciado!');
      await refresh();
    } catch (err) {
      handleErr(err);
    } finally {
      setSavingSec(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
        <div>
          <h2 className="text-lg font-semibold text-zinc-100">
            Torrents (Transmission)
          </h2>
          <p className="text-xs text-zinc-400">
            Gerencie downloads, velocidade e segurança da porta 9091 direto pelo S9 Deck.
            {overview?.version ? ` · v${overview.version}` : ''}
          </p>
        </div>
      </div>

      {offlineMsg && (
        <div className="rounded-2xl border border-amber-500/25 bg-amber-500/10 p-4 text-xs text-amber-200">
          {offlineMsg}
        </div>
      )}

      {/* Adicionar Torrent */}
      <div className="glass-card p-5 space-y-3">
        <form onSubmit={handleAdd} className="flex flex-col sm:flex-row gap-2.5">
          <div className="relative flex-1">
            <Link2 className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-zinc-500" />
            <input
              type="text"
              className="input-dark pl-10 text-sm"
              placeholder="Cole um magnet:? link ou URL de arquivo .torrent..."
              value={magnet}
              onChange={(e) => setMagnet(e.target.value)}
            />
          </div>
          <div className="flex gap-2">
            <button type="submit" disabled={adding || !magnet.trim() || (destToVault && !overview?.vault_unlocked)} className="btn-primary px-4">
              {adding ? <Loader2 className="h-4 w-4 animate-spin" /> : <Plus className="h-4 w-4" />}
              Adicionar
            </button>
            <input
              ref={torrentFileRef}
              type="file"
              accept=".torrent"
              className="hidden"
              onChange={(e) => e.target.files?.[0] && handleUploadTorrent(e.target.files[0])}
            />
            <button
              type="button"
              disabled={adding}
              onClick={() => torrentFileRef.current?.click()}
              className="btn-secondary px-3"
              title="Enviar arquivo .torrent"
            >
              <Upload className="h-4 w-4" />
              <span className="hidden sm:inline">.torrent</span>
            </button>
          </div>
        </form>

        <div className="space-y-2">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-[11px] text-zinc-500 mr-1">Destino:</span>
            {(overview?.destinations || []).map((d) => (
              <button
                key={d.id}
                type="button"
                onClick={() => {
                  setDestToVault(false);
                  setDest(d.path);
                }}
                className={`inline-flex items-center gap-1 rounded-xl border px-2.5 py-1 text-xs transition ${
                  !destToVault && dest === d.path
                    ? 'bg-sky-500/15 border-sky-500/35 text-sky-300'
                    : 'bg-white/[0.04] border-white/[0.07] text-zinc-400 hover:text-zinc-200'
                }`}
              >
                <FolderOpen className="h-3 w-3" />
                {d.label}
              </button>
            ))}
            {canVault && overview?.can_vault !== false && (
              <button
                type="button"
                onClick={() => setDestToVault(true)}
                className={`inline-flex items-center gap-1 rounded-xl border px-2.5 py-1 text-xs transition ${
                  destToVault
                    ? 'bg-amber-500/20 border-amber-500/40 text-amber-200'
                    : 'bg-white/[0.04] border-white/[0.07] text-amber-300/80 hover:bg-amber-500/10'
                }`}
              >
                <Lock className="h-3 w-3" />
                Cofre (Opção A)
              </button>
            )}
          </div>

          {canVault && overview?.can_vault !== false && destToVault && (
            overview?.vault_unlocked ? (
              <div className="space-y-2 rounded-xl border border-amber-500/20 bg-amber-500/5 px-3 py-2.5 text-xs">
                <div className="flex flex-wrap items-center gap-2">
                  <Lock className="h-3.5 w-3.5 text-amber-400 shrink-0" />
                  <span className="text-amber-200/90 shrink-0">Subpasta no Cofre:</span>
                  <select
                    value={vaultSubpath}
                    onChange={(e) => setVaultSubpath(e.target.value)}
                    className="input-dark py-1 text-xs font-mono flex-1 min-w-[160px]"
                  >
                    {vaultDirs.map((d) => (
                      <option key={d || '__root__'} value={d}>
                        {d ? `/${d}` : '/ (Raiz do Espaço Isolado)'}
                      </option>
                    ))}
                  </select>
                </div>
                <label className="flex items-start gap-2 text-[11px] text-amber-100/90 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={autoEncrypt}
                    onChange={(e) => setAutoEncrypt(e.target.checked)}
                    className="mt-0.5 h-3.5 w-3.5 accent-emerald-500 shrink-0"
                  />
                  <span>
                    Ao concluir, mover automaticamente para <strong>Opção B (AES-256)</strong>. Fica na Opção A enquanto baixa; ao chegar em 100%, criptografa e limpa a cópia temporária.
                  </span>
                </label>
              </div>
            ) : (
              <InlineVaultUnlock
                configured={Boolean(overview?.vault_configured)}
                onUnlocked={handleVaultUnlocked}
                onOpenVaultTab={onOpenTab ? () => onOpenTab('vault') : undefined}
                message="Cofre trancado. Destranque aqui mesmo para baixar torrents direto nele:"
              />
            )
          )}
        </div>
      </div>

      {/* Lista de Torrents */}
      <div className="space-y-2.5">
        {(overview?.torrents || []).map((t) => {
          const badge = STATUS_BADGE[t.status] || STATUS_BADGE.stopped;
          const isActive = t.status !== 'stopped';

          return (
            <div key={t.id} className="glass-card p-4 space-y-2.5">
              <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-sm font-medium text-zinc-100 break-words">
                      {t.name}
                    </span>
                    <span
                      className={`rounded-full border px-2 py-0.5 text-[10px] font-medium ${badge.cls}`}
                    >
                      {badge.label}
                    </span>
                    {t.in_vault && (
                      <span className="inline-flex items-center gap-1 rounded-full border border-amber-500/35 bg-amber-500/15 px-2 py-0.5 text-[10px] font-medium text-amber-200">
                        <Lock className="h-2.5 w-2.5" />
                        Cofre
                      </span>
                    )}
                    {t.auto_encrypt && (
                      <span className="inline-flex items-center gap-1 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 text-[10px] font-medium text-emerald-300">
                        <ShieldCheck className="h-2.5 w-2.5" />
                        Auto → AES-256
                      </span>
                    )}
                  </div>
                  <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-0.5 font-mono text-[11px] text-zinc-400">
                    <span>{t.percent.toFixed(1)}%</span>
                    <span>{formatBytes(t.total_size)}</span>
                    <span className="inline-flex items-center gap-0.5 text-sky-300">
                      <ArrowDown className="h-3 w-3" /> {formatBytes(t.rate_download)}/s
                    </span>
                    <span className="inline-flex items-center gap-0.5 text-emerald-300">
                      <ArrowUp className="h-3 w-3" /> {formatBytes(t.rate_upload)}/s
                    </span>
                    {t.eta > 0 && <span>ETA {formatDuration(t.eta)}</span>}
                    <span>{t.peers_connected} peers</span>
                  </div>
                </div>

                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    onClick={() => handleAction(t, isActive ? 'stop' : 'start')}
                    className={isActive ? 'btn-secondary py-1.5 px-2.5 text-xs' : 'btn-primary py-1.5 px-2.5 text-xs'}
                    title={isActive ? 'Pausar' : 'Retomar'}
                  >
                    {isActive ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5 fill-current" />}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      if (t.in_vault && onOpenTab) onOpenTab('vault');
                      else onOpenFolder(t.download_dir);
                    }}
                    className="btn-secondary py-1.5 px-2.5 text-xs"
                    title={t.in_vault ? 'Abrir no Cofre' : 'Abrir pasta'}
                  >
                    {t.in_vault ? <Lock className="h-3.5 w-3.5 text-amber-300" /> : <FolderOpen className="h-3.5 w-3.5" />}
                  </button>
                  <button
                    type="button"
                    onClick={() => handleAction(t, 'remove')}
                    className="btn-secondary py-1.5 px-2.5 text-xs"
                    title="Remover da lista (mantém arquivos)"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => handleAction(t, 'remove_data')}
                    className="btn-danger py-1.5 px-2.5 text-xs"
                    title="Remover E apagar arquivos"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    <span className="hidden sm:inline">+ dados</span>
                  </button>
                </div>
              </div>

              <div className="h-1.5 w-full overflow-hidden rounded-full bg-white/[0.07]">
                <div
                  className={`h-full rounded-full transition-all ${
                    t.status === 'seeding' ? 'bg-emerald-400' : 'bg-sky-400'
                  }`}
                  style={{ width: `${Math.min(100, t.percent)}%` }}
                />
              </div>

              {t.error && (
                <div className="text-[11px] text-red-300">{t.error}</div>
              )}
            </div>
          );
        })}

        {overview && overview.torrents.length === 0 && (
          <div className="glass-card p-10 text-center text-sm text-zinc-500">
            Nenhum torrent no Transmission no momento.
          </div>
        )}
      </div>

      {/* Limites + Segurança */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        {limits && (
          <div className="glass-card p-5 space-y-4">
            <div className="flex items-center gap-2.5">
              <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-sky-500/10 border border-sky-500/20">
                <Gauge className="h-4 w-4 text-sky-400" />
              </div>
              <div>
                <h3 className="text-sm font-semibold text-zinc-100">
                  Limites de Velocidade e Fila
                </h3>
                <p className="text-xs text-zinc-400">Aplicados em tempo real no Transmission</p>
              </div>
            </div>

            <div className="space-y-3 text-xs">
              <div className="flex items-center justify-between gap-3">
                <label className="flex items-center gap-2 text-zinc-200 cursor-pointer">
                  <input
                    type="checkbox"
                    className="accent-emerald-500"
                    checked={limits.speed_limit_down_enabled}
                    onChange={(e) =>
                      setLimits({ ...limits, speed_limit_down_enabled: e.target.checked })
                    }
                  />
                  Limitar Download (KB/s)
                </label>
                <input
                  type="number"
                  className="input-dark w-28 py-1.5 text-xs font-mono"
                  value={limits.speed_limit_down}
                  onChange={(e) =>
                    setLimits({ ...limits, speed_limit_down: Number(e.target.value) })
                  }
                />
              </div>

              <div className="flex items-center justify-between gap-3">
                <label className="flex items-center gap-2 text-zinc-200 cursor-pointer">
                  <input
                    type="checkbox"
                    className="accent-emerald-500"
                    checked={limits.speed_limit_up_enabled}
                    onChange={(e) =>
                      setLimits({ ...limits, speed_limit_up_enabled: e.target.checked })
                    }
                  />
                  Limitar Upload (KB/s)
                </label>
                <input
                  type="number"
                  className="input-dark w-28 py-1.5 text-xs font-mono"
                  value={limits.speed_limit_up}
                  onChange={(e) =>
                    setLimits({ ...limits, speed_limit_up: Number(e.target.value) })
                  }
                />
              </div>

              <div className="flex items-center justify-between gap-3">
                <label className="flex items-center gap-2 text-zinc-200 cursor-pointer">
                  <input
                    type="checkbox"
                    className="accent-emerald-500"
                    checked={limits.download_queue_enabled}
                    onChange={(e) =>
                      setLimits({ ...limits, download_queue_enabled: e.target.checked })
                    }
                  />
                  Downloads simultâneos máx.
                </label>
                <input
                  type="number"
                  min={1}
                  max={50}
                  className="input-dark w-28 py-1.5 text-xs font-mono"
                  value={limits.download_queue_size}
                  onChange={(e) =>
                    setLimits({ ...limits, download_queue_size: Number(e.target.value) })
                  }
                />
              </div>

              <label className="flex items-center gap-2 text-zinc-200 cursor-pointer pt-1">
                <input
                  type="checkbox"
                  className="accent-amber-500"
                  checked={limits.alt_speed_enabled}
                  onChange={(e) =>
                    setLimits({ ...limits, alt_speed_enabled: e.target.checked })
                  }
                />
                Ativar Modo Tartaruga (velocidade alternativa reduzida)
              </label>
            </div>

            <button
              type="button"
              disabled={savingLimits}
              onClick={handleSaveLimits}
              className="btn-primary py-2 text-xs"
            >
              {savingLimits ? 'Aplicando...' : 'Aplicar Limites'}
            </button>
          </div>
        )}

        {isAdmin && (
          <div className="glass-card overflow-hidden">
            <button
              type="button"
              onClick={() => setShowSecAdvanced((o) => !o)}
              className="flex w-full items-center justify-between gap-3 p-5 text-left transition hover:bg-white/[0.03]"
            >
              <div className="flex items-center gap-2.5">
                <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-amber-500/10 border border-amber-500/20">
                  <Shield className="h-4 w-4 text-amber-300" />
                </div>
                <div>
                  <h3 className="text-sm font-semibold text-zinc-100">
                    Configurações avançadas do Transmission (Porta 9091)
                  </h3>
                  <p className="text-xs text-zinc-400">
                    {sec?.local_only
                      ? 'Somente via Termux Deck (127.0.0.1)'
                      : sec?.auth_required
                      ? 'Protegida por senha'
                      : 'Aberta na rede sem senha'}
                  </p>
                </div>
              </div>
              <ChevronDown
                className={`h-4 w-4 text-zinc-400 transition-transform shrink-0 ${
                  showSecAdvanced ? 'rotate-180' : ''
                }`}
              />
            </button>

            {showSecAdvanced && (
              <form
                onSubmit={handleSaveSecurity}
                className="border-t border-white/[0.06] px-5 pb-5 pt-4 space-y-4"
              >
                <div className="rounded-xl border border-amber-500/25 bg-amber-500/10 px-3 py-2 text-[11px] text-amber-200">
                  Atenção: alterar autenticação ou bloqueio da porta 9091 reinicia o Transmission automaticamente.
                </div>

                <div className="space-y-3 text-xs">
                  <label className="flex items-center gap-2 text-zinc-200 cursor-pointer">
                    <input
                      type="checkbox"
                      className="accent-emerald-500"
                      checked={secAuthReq}
                      onChange={(e) => setSecAuthReq(e.target.checked)}
                    />
                    Exigir usuário e senha para acessar a Web UI (9091)
                  </label>

                  {secAuthReq && (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                      <input
                        className="input-dark py-2 text-xs"
                        placeholder="Usuário RPC"
                        value={secUser}
                        onChange={(e) => setSecUser(e.target.value)}
                      />
                      <input
                        type="password"
                        className="input-dark py-2 text-xs"
                        placeholder={sec?.auth_required ? 'Nova senha (opcional)' : 'Senha (mín. 4)'}
                        value={secPass}
                        onChange={(e) => setSecPass(e.target.value)}
                      />
                    </div>
                  )}

                  <label className="flex items-center gap-2 text-zinc-200 cursor-pointer">
                    <input
                      type="checkbox"
                      className="accent-amber-500"
                      checked={secLocalOnly}
                      onChange={(e) => setSecLocalOnly(e.target.checked)}
                    />
                    Bloquear acesso direto à porta 9091 (somente via Termux Deck)
                  </label>
                </div>

                <button type="submit" disabled={savingSec} className="btn-primary py-2 text-xs">
                  {savingSec ? 'Aplicando...' : 'Salvar Segurança'}
                </button>
              </form>
            )}
          </div>
        )}
      </div>

      <ConfirmModal
        open={Boolean(confirmTorrent)}
        variant={confirmTorrent?.action === 'remove_data' ? 'danger' : 'warning'}
        title={
          confirmTorrent?.action === 'remove_data'
            ? 'Remover torrent e apagar arquivos?'
            : 'Remover torrent da lista?'
        }
        description={
          confirmTorrent?.action === 'remove_data'
            ? 'O torrent e todos os arquivos baixados no disco serão apagados permanentemente.'
            : 'O torrent sairá da lista do Transmission, mas os arquivos baixados continuarão intactos.'
        }
        details={
          confirmTorrent
            ? [
                { label: 'Nome', value: confirmTorrent.t.name },
                { label: 'Tamanho', value: formatBytes(confirmTorrent.t.total_size) },
              ]
            : []
        }
        confirmLabel={
          confirmTorrent?.action === 'remove_data' ? 'Remover e apagar dados' : 'Remover da lista'
        }
        loading={removingTorrent}
        onConfirm={executeRemoveTorrent}
        onCancel={() => !removingTorrent && setConfirmTorrent(null)}
      />
    </div>
  );
}
