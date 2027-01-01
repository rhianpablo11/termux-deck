import { useEffect, useState } from 'react';
import {
  BatteryCharging,
  Clock,
  Cpu,
  HardDrive,
  Lock,
  MemoryStick,
  Thermometer,
  Unlock,
} from 'lucide-react';
import { api } from '../lib/api';
import { batteryStatusLabel, formatMb } from '../lib/format';
import type { NavTab, ServiceItem, TelemetryData, VaultStatus, WatchHistoryItem } from '../lib/types';
import { ContinueWatchingStrip } from '../components/ContinueWatchingStrip';
import { ServiceCard } from '../components/ServiceCard';

interface Props {
  telemetry: TelemetryData | null;
  services: ServiceItem[];
  busyIds: Record<string, boolean>;
  onStart: (id: string) => void;
  onStop: (id: string) => void;
  onRestart: (id: string) => void;
  onLogs: (id: string) => void;
  onOpenTab?: (tab: NavTab) => void;
  vaultStatus?: VaultStatus | null;
  onLockVault?: () => Promise<void> | void;
  canFiles?: boolean;
  onOpenFileMedia?: (parentPath: string, fileName: string) => void;
}

function barColor(percent: number): string {
  if (percent >= 88) return 'bg-red-500';
  if (percent >= 72) return 'bg-amber-400';
  return 'bg-emerald-400';
}

export function DashboardView({
  telemetry,
  services,
  busyIds,
  onStart,
  onStop,
  onRestart,
  onLogs,
  onOpenTab,
  vaultStatus,
  onLockVault,
  canFiles = false,
  onOpenFileMedia,
}: Props) {
  const [vaultRemaining, setVaultRemaining] = useState(0);
  const [lockingVault, setLockingVault] = useState(false);
  const [continueItems, setContinueItems] = useState<WatchHistoryItem[]>([]);

  useEffect(() => {
    if (!canFiles) {
      setContinueItems([]);
      return;
    }
    let alive = true;
    api
      .getContinueWatching(10)
      .then((res) => {
        if (alive) setContinueItems(res.items || []);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [canFiles]);

  useEffect(() => {
    if (!vaultStatus?.unlocked) {
      setVaultRemaining(0);
      return;
    }
    setVaultRemaining(Math.max(0, vaultStatus.expires_in_seconds || 0));
    const t = setInterval(() => {
      setVaultRemaining((s) => (s > 0 ? s - 1 : 0));
    }, 1000);
    return () => clearInterval(t);
  }, [vaultStatus?.unlocked, vaultStatus?.expires_in_seconds]);

  const fmtCountdown = (sec: number) => {
    const m = Math.floor(sec / 60);
    const s = sec % 60;
    return `${m}m ${String(s).padStart(2, '0')}s`;
  };

  const handleLockClick = async () => {
    if (!onLockVault) return;
    setLockingVault(true);
    try {
      await onLockVault();
    } finally {
      setLockingVault(false);
    }
  };

  const runningCount = services.filter((s) => s.status === 'running').length;
  const cpuPct = telemetry?.cpu.percent ?? 0;
  const memPct = telemetry?.memory.percent ?? 0;
  const diskPct = telemetry?.disk.percent ?? 0;
  const batPct = telemetry?.battery.percent ?? null;

  return (
    <div className="space-y-5 sm:space-y-6">
      {/* Compact Server Overview Strip */}
      <div className="glass-card px-4 py-3 flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex items-center gap-2.5 min-w-0">
          <span className="h-2.5 w-2.5 shrink-0 rounded-full bg-emerald-400 shadow-[0_0_8px_rgb(var(--accent-400)/0.65)]" />
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
              <span className="text-sm font-semibold text-zinc-100 truncate">
                {telemetry?.device.model || 'Servidor Android'}
              </span>
              <span className="font-mono text-[11px] text-zinc-400">
                {runningCount}/{services.length} ativos
              </span>
            </div>
            <div className="text-[11px] font-mono text-zinc-500 truncate">
              {telemetry?.network.lan_ip || window.location.hostname}
              {telemetry?.uptime.human ? ` · Uptime ${telemetry.uptime.human}` : ''}
            </div>
          </div>
        </div>
        {telemetry?.network.tailscale_ip && (
          <span className="hidden sm:inline-flex items-center gap-1.5 rounded-full border border-sky-500/25 bg-sky-500/10 px-2.5 py-1 font-mono text-[11px] text-sky-300">
            TS · {telemetry.network.tailscale_ip}
          </span>
        )}
      </div>

      {/* Alerta de Cofre Destrancado */}
      {vaultStatus?.unlocked && (
        <div className="glass-card border-amber-500/35 bg-amber-500/[0.08] p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-amber-500/20 border border-amber-400/35">
              <Unlock className="h-5 w-5 text-amber-300 animate-pulse" />
            </div>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-sm font-semibold text-amber-200">
                  Cofre Seguro está destrancado
                </span>
                <span className="inline-flex items-center gap-1 rounded-md bg-amber-500/15 border border-amber-400/25 px-2 py-0.5 font-mono text-[10px] text-amber-200">
                  <Clock className="h-3 w-3" />
                  Auto-trava em {fmtCountdown(vaultRemaining)}
                </span>
              </div>
              <p className="mt-0.5 text-xs text-zinc-300">
                {vaultStatus.open_count} item(s) no Espaço Isolado · {vaultStatus.encrypted_count} em AES-256-GCM. Tranque ao terminar de usar.
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {onOpenTab && (
              <button
                type="button"
                onClick={() => onOpenTab('vault')}
                className="btn-secondary py-1.5 px-3 text-xs"
              >
                Abrir Cofre
              </button>
            )}
            {onLockVault && (
              <button
                type="button"
                disabled={lockingVault}
                onClick={handleLockClick}
                className="btn-danger py-1.5 px-3 text-xs"
              >
                <Lock className="h-3.5 w-3.5" />
                {lockingVault ? 'Trancando...' : 'Trancar agora'}
              </button>
            )}
          </div>
        </div>
      )}

      {/* Continuar assistindo (apenas arquivos fora do Cofre) */}
      {canFiles && continueItems.length > 0 && (
        <ContinueWatchingStrip
          items={continueItems}
          getThumbUrl={(item) =>
            api.thumbUrl(
              item.path,
              360,
              item.modified ? `${item.modified}_${item.size || 0}` : undefined
            )
          }
          onOpen={(item) => onOpenFileMedia?.(item.parent, item.name)}
          onMarkWatched={async (item) => {
            setContinueItems((prev) => prev.filter((x) => x.path !== item.path));
            try {
              await api.saveWatchProgress({ path: item.path, watched: true });
            } catch {
              // ignore
            }
          }}
          onRemove={async (item) => {
            setContinueItems((prev) => prev.filter((x) => x.path !== item.path));
            try {
              await api.deleteWatchProgress(item.path);
            } catch {
              // ignore
            }
          }}
        />
      )}

      {/* Telemetria — 2×2 Bento no mobile, 4 colunas no desktop */}
      <div className="grid grid-cols-2 xl:grid-cols-4 gap-3 sm:gap-4">
        <div className="glass-card p-3.5 sm:p-5">
          <div className="flex items-center justify-between gap-2">
            <span className="label-micro text-zinc-400 truncate">CPU</span>
            <div className="flex h-7 w-7 sm:h-8 sm:w-8 shrink-0 items-center justify-center rounded-xl bg-sky-500/10 border border-sky-500/20">
              <Cpu className="h-3.5 w-3.5 sm:h-4 sm:w-4 text-sky-400" />
            </div>
          </div>
          <div className="mt-2.5 flex items-baseline gap-1.5 min-w-0">
            <span className="text-xl sm:text-[26px] font-semibold tracking-[-0.03em] text-zinc-50 font-mono">
              {telemetry ? `${cpuPct.toFixed(0)}%` : '—'}
            </span>
            <span className="hidden sm:inline text-xs text-zinc-500 truncate">
              {telemetry ? `${telemetry.cpu.cores} núcleos` : ''}
            </span>
          </div>
          <div className="mt-2.5 h-1.5 w-full overflow-hidden rounded-full bg-white/[0.06]">
            <div
              className={`h-full rounded-full transition-[width] duration-300 ${barColor(cpuPct)}`}
              style={{ width: `${Math.min(100, cpuPct)}%` }}
            />
          </div>
          <p className="mt-2 text-[10px] sm:text-[11px] text-zinc-400 font-mono truncate">
            {telemetry
              ? `Load ${telemetry.cpu.load_1m.toFixed(2)} · ${telemetry.cpu.load_5m.toFixed(2)}`
              : 'Carregando...'}
          </p>
        </div>

        <div className="glass-card p-3.5 sm:p-5">
          <div className="flex items-center justify-between gap-2">
            <span className="label-micro text-zinc-400 truncate">RAM</span>
            <div className="flex h-7 w-7 sm:h-8 sm:w-8 shrink-0 items-center justify-center rounded-xl bg-emerald-500/10 border border-emerald-500/20">
              <MemoryStick className="h-3.5 w-3.5 sm:h-4 sm:w-4 text-emerald-400" />
            </div>
          </div>
          <div className="mt-2.5 flex items-baseline gap-1.5 min-w-0">
            <span className="text-xl sm:text-[26px] font-semibold tracking-[-0.03em] text-zinc-50 font-mono truncate">
              {telemetry ? formatMb(telemetry.memory.used_mb) : '—'}
            </span>
            <span className="hidden sm:inline text-xs text-zinc-500 truncate">
              {telemetry ? `/ ${formatMb(telemetry.memory.total_mb)}` : ''}
            </span>
          </div>
          <div className="mt-2.5 h-1.5 w-full overflow-hidden rounded-full bg-white/[0.06]">
            <div
              className={`h-full rounded-full transition-[width] duration-300 ${barColor(memPct)}`}
              style={{ width: `${Math.min(100, memPct)}%` }}
            />
          </div>
          <p className="mt-2 text-[10px] sm:text-[11px] text-zinc-400 font-mono truncate">
            {telemetry
              ? `${formatMb(telemetry.memory.available_mb)} livre · ${memPct.toFixed(0)}%`
              : 'Carregando...'}
          </p>
        </div>

        <div className="glass-card p-3.5 sm:p-5">
          <div className="flex items-center justify-between gap-2">
            <span className="label-micro text-zinc-400 truncate">Disco</span>
            <div className="flex h-7 w-7 sm:h-8 sm:w-8 shrink-0 items-center justify-center rounded-xl bg-violet-500/10 border border-violet-500/20">
              <HardDrive className="h-3.5 w-3.5 sm:h-4 sm:w-4 text-violet-400" />
            </div>
          </div>
          <div className="mt-2.5 flex items-baseline gap-1.5 min-w-0">
            <span className="text-xl sm:text-[26px] font-semibold tracking-[-0.03em] text-zinc-50 font-mono truncate">
              {telemetry ? `${telemetry.disk.free_gb.toFixed(1)} GB` : '—'}
            </span>
            <span className="hidden sm:inline text-xs text-zinc-500">livres</span>
          </div>
          <div className="mt-2.5 h-1.5 w-full overflow-hidden rounded-full bg-white/[0.06]">
            <div
              className={`h-full rounded-full transition-[width] duration-300 ${barColor(diskPct)}`}
              style={{ width: `${Math.min(100, diskPct)}%` }}
            />
          </div>
          <p className="mt-2 text-[10px] sm:text-[11px] text-zinc-400 font-mono truncate">
            {telemetry
              ? `${telemetry.disk.used_gb.toFixed(0)}/${telemetry.disk.total_gb.toFixed(0)} GB (${diskPct.toFixed(0)}%)`
              : 'Carregando...'}
          </p>
        </div>

        <div className="glass-card p-3.5 sm:p-5">
          <div className="flex items-center justify-between gap-2">
            <span className="label-micro text-zinc-400 truncate">Bateria</span>
            <div className="flex h-7 w-7 sm:h-8 sm:w-8 shrink-0 items-center justify-center rounded-xl bg-amber-500/10 border border-amber-500/20">
              <BatteryCharging className="h-3.5 w-3.5 sm:h-4 sm:w-4 text-amber-400" />
            </div>
          </div>
          <div className="mt-2.5 flex items-baseline gap-1.5 min-w-0">
            <span className="text-xl sm:text-[26px] font-semibold tracking-[-0.03em] text-zinc-50 font-mono">
              {batPct !== null ? `${batPct}%` : 'N/A'}
            </span>
            <span className="hidden sm:inline text-xs text-zinc-400 truncate">
              {telemetry?.battery.available
                ? batteryStatusLabel(telemetry.battery.status)
                : 'Indisponível'}
            </span>
          </div>
          <div className="mt-2.5 h-1.5 w-full overflow-hidden rounded-full bg-white/[0.06]">
            <div
              className={`h-full rounded-full transition-[width] duration-300 ${
                batPct !== null && batPct < 20 ? 'bg-red-500' : 'bg-amber-400'
              }`}
              style={{ width: `${batPct !== null ? Math.min(100, batPct) : 0}%` }}
            />
          </div>
          <p className="mt-2 flex items-center gap-1 text-[10px] sm:text-[11px] text-zinc-400 font-mono truncate">
            <Thermometer className="h-3 w-3 shrink-0 text-zinc-400" />
            <span className="truncate">
              {telemetry?.battery.temperature_c != null
                ? `${telemetry.battery.temperature_c.toFixed(1)} °C`
                : '—'}
              <span className="sm:hidden">
                {telemetry?.battery.available
                  ? ` · ${batteryStatusLabel(telemetry.battery.status)}`
                  : ''}
              </span>
              <span className="hidden sm:inline">
                {telemetry?.uptime.human ? ` · ${telemetry.uptime.human}` : ''}
              </span>
            </span>
          </p>
        </div>
      </div>

      {/* Serviços */}
      <section>
        <div className="mb-4 flex items-center justify-between">
          <div>
            <h2 className="text-base font-semibold text-zinc-100">Serviços</h2>
            <p className="text-xs text-zinc-400">
              {runningCount} de {services.length} ativos neste momento
            </p>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
          {services.map((svc) => (
            <ServiceCard
              key={svc.id}
              service={svc}
              busy={Boolean(busyIds[svc.id])}
              onStart={onStart}
              onStop={onStop}
              onRestart={onRestart}
              onLogs={onLogs}
              onOpenTab={onOpenTab}
            />
          ))}
        </div>
      </section>
    </div>
  );
}
