import { BatteryCharging, Cpu, HardDrive, MemoryStick, Thermometer } from 'lucide-react';
import { batteryStatusLabel, formatMb } from '../lib/format';
import type { NavTab, ServiceItem, TelemetryData } from '../lib/types';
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
}: Props) {
  const runningCount = services.filter((s) => s.status === 'running').length;
  const cpuPct = telemetry?.cpu.percent ?? 0;
  const memPct = telemetry?.memory.percent ?? 0;
  const diskPct = telemetry?.disk.percent ?? 0;
  const batPct = telemetry?.battery.percent ?? null;

  return (
    <div className="space-y-6">
      {/* Telemetria */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
        <div className="glass-card p-5">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-zinc-400">CPU / Carga</span>
            <div className="flex h-8 w-8 items-center justify-center rounded-xl bg-sky-500/10 border border-sky-500/20">
              <Cpu className="h-4 w-4 text-sky-400" />
            </div>
          </div>
          <div className="mt-3 flex items-baseline gap-2">
            <span className="text-2xl font-semibold tracking-tight text-zinc-50 font-mono">
              {telemetry ? `${cpuPct.toFixed(0)}%` : '—'}
            </span>
            <span className="text-xs text-zinc-500">
              {telemetry ? `${telemetry.cpu.cores} núcleos` : ''}
            </span>
          </div>
          <div className="mt-3 h-1.5 w-full overflow-hidden rounded-full bg-white/[0.06]">
            <div
              className={`h-full rounded-full transition-all duration-500 ${barColor(cpuPct)}`}
              style={{ width: `${Math.min(100, cpuPct)}%` }}
            />
          </div>
          <p className="mt-2 text-[11px] text-zinc-400 font-mono">
            {telemetry
              ? `Load: ${telemetry.cpu.load_1m.toFixed(2)} · ${telemetry.cpu.load_5m.toFixed(2)} · ${telemetry.cpu.load_15m.toFixed(2)}`
              : 'Carregando...'}
          </p>
        </div>

        <div className="glass-card p-5">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-zinc-400">Memória RAM</span>
            <div className="flex h-8 w-8 items-center justify-center rounded-xl bg-emerald-500/10 border border-emerald-500/20">
              <MemoryStick className="h-4 w-4 text-emerald-400" />
            </div>
          </div>
          <div className="mt-3 flex items-baseline gap-2">
            <span className="text-2xl font-semibold tracking-tight text-zinc-50 font-mono">
              {telemetry ? formatMb(telemetry.memory.used_mb) : '—'}
            </span>
            <span className="text-xs text-zinc-500">
              {telemetry ? `/ ${formatMb(telemetry.memory.total_mb)}` : ''}
            </span>
          </div>
          <div className="mt-3 h-1.5 w-full overflow-hidden rounded-full bg-white/[0.06]">
            <div
              className={`h-full rounded-full transition-all duration-500 ${barColor(memPct)}`}
              style={{ width: `${Math.min(100, memPct)}%` }}
            />
          </div>
          <p className="mt-2 text-[11px] text-zinc-400">
            {telemetry
              ? `${formatMb(telemetry.memory.available_mb)} livres · Swap ${telemetry.swap.percent.toFixed(0)}%`
              : 'Carregando...'}
          </p>
        </div>

        <div className="glass-card p-5">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-zinc-400">Armazenamento</span>
            <div className="flex h-8 w-8 items-center justify-center rounded-xl bg-violet-500/10 border border-violet-500/20">
              <HardDrive className="h-4 w-4 text-violet-400" />
            </div>
          </div>
          <div className="mt-3 flex items-baseline gap-2">
            <span className="text-2xl font-semibold tracking-tight text-zinc-50 font-mono">
              {telemetry ? `${telemetry.disk.free_gb.toFixed(1)} GB` : '—'}
            </span>
            <span className="text-xs text-zinc-500">livres</span>
          </div>
          <div className="mt-3 h-1.5 w-full overflow-hidden rounded-full bg-white/[0.06]">
            <div
              className={`h-full rounded-full transition-all duration-500 ${barColor(diskPct)}`}
              style={{ width: `${Math.min(100, diskPct)}%` }}
            />
          </div>
          <p className="mt-2 text-[11px] text-zinc-400">
            {telemetry
              ? `${telemetry.disk.used_gb.toFixed(1)} / ${telemetry.disk.total_gb.toFixed(1)} GB (${diskPct.toFixed(0)}%)`
              : 'Carregando...'}
            {telemetry?.disk.downloads_gb != null
              ? ` · Downloads ${telemetry.disk.downloads_gb.toFixed(1)} GB`
              : ''}
          </p>
        </div>

        <div className="glass-card p-5">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-zinc-400">Bateria & Temp</span>
            <div className="flex h-8 w-8 items-center justify-center rounded-xl bg-amber-500/10 border border-amber-500/20">
              <BatteryCharging className="h-4 w-4 text-amber-400" />
            </div>
          </div>
          <div className="mt-3 flex items-baseline gap-2">
            <span className="text-2xl font-semibold tracking-tight text-zinc-50 font-mono">
              {batPct !== null ? `${batPct}%` : 'N/A'}
            </span>
            <span className="text-xs text-zinc-400">
              {telemetry?.battery.available
                ? batteryStatusLabel(telemetry.battery.status)
                : 'Indisponível'}
            </span>
          </div>
          <div className="mt-3 h-1.5 w-full overflow-hidden rounded-full bg-white/[0.06]">
            <div
              className={`h-full rounded-full transition-all duration-500 ${
                batPct !== null && batPct < 20 ? 'bg-red-500' : 'bg-amber-400'
              }`}
              style={{ width: `${batPct !== null ? Math.min(100, batPct) : 0}%` }}
            />
          </div>
          <p className="mt-2 flex items-center gap-1.5 text-[11px] text-zinc-400">
            <Thermometer className="h-3.5 w-3.5 text-zinc-400" />
            {telemetry?.battery.temperature_c != null
              ? `${telemetry.battery.temperature_c.toFixed(1)} °C`
              : '—'}
            <span className="text-zinc-600">·</span>
            <span>Uptime {telemetry?.uptime.human ?? '—'}</span>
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
