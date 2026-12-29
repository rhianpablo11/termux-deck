import {
  ExternalLink,
  Film,
  FolderOpen,
  HardDrive,
  Lock,
  Play,
  RotateCw,
  ScrollText,
  Server,
  ShieldCheck,
  Square,
  Terminal,
  Wrench,
} from 'lucide-react';
import { categoryLabel, formatDuration, formatMb } from '../lib/format';
import type { NavTab, ServiceItem } from '../lib/types';
import { StatusBadge } from './StatusBadge';

interface Props {
  service: ServiceItem;
  busy: boolean;
  onStart: (id: string) => void;
  onStop: (id: string) => void;
  onRestart: (id: string) => void;
  onLogs: (id: string) => void;
  onOpenTab?: (tab: NavTab) => void;
}

function ServiceIcon({ category }: { category: string }) {
  switch (category) {
    case 'system':
      return <Terminal className="h-5 w-5 text-sky-400" />;
    case 'media':
      return <FolderOpen className="h-5 w-5 text-amber-400" />;
    case 'storage':
      return <HardDrive className="h-5 w-5 text-violet-400" />;
    case 'cinema':
      return <Film className="h-5 w-5 text-emerald-400" />;
    case 'tools':
      return <Wrench className="h-5 w-5 text-cyan-400" />;
    default:
      return <Server className="h-5 w-5 text-zinc-300" />;
  }
}

export function ServiceCard({
  service,
  busy,
  onStart,
  onStop,
  onRestart,
  onLogs,
  onOpenTab,
}: Props) {
  const isRunning = service.status === 'running' || service.status === 'starting';

  return (
    <div className="glass-card-hover flex flex-col justify-between p-5">
      <div>
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-white/[0.05] border border-white/[0.07]">
              <ServiceIcon category={service.category} />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <h3 className="truncate text-[15px] font-semibold text-zinc-100">
                  {service.name}
                </h3>
                {service.protected && (
                  <span
                    title="Serviço protegido contra parada acidental"
                    className="inline-flex shrink-0 items-center gap-1 rounded-md bg-sky-500/10 border border-sky-500/20 px-1.5 py-0.5 text-[10px] font-medium text-sky-300"
                  >
                    <ShieldCheck className="h-3 w-3" />
                    Protegido
                  </span>
                )}
              </div>
              <p className="mt-0.5 text-[11px] text-zinc-400 truncate">
                {categoryLabel(service.category)}
                {service.port ? ` · Porta ${service.port}` : ''}
              </p>
            </div>
          </div>
          <StatusBadge status={service.status} />
        </div>

        {(service.autostart || service.internal_tab) && (
          <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
            {service.autostart && (
              <span className="rounded-md bg-emerald-500/10 border border-emerald-500/20 px-2 py-0.5 text-[10px] font-medium text-emerald-300">
                Auto-start
              </span>
            )}
            {service.internal_tab && (
              <span className="rounded-md bg-sky-500/10 border border-sky-500/20 px-2 py-0.5 text-[10px] font-medium text-sky-300">
                Via Deck
              </span>
            )}
          </div>
        )}

        <div className="mt-3 grid grid-cols-3 gap-2 rounded-xl bg-white/[0.035] border border-white/[0.06] p-3 text-xs">
          <div>
            <div className="label-micro text-zinc-500">PID</div>
            <div className="mt-1 font-mono text-zinc-200">
              {service.pid ?? '—'}
            </div>
          </div>
          <div>
            <div className="label-micro text-zinc-500">RAM</div>
            <div className="mt-1 font-mono text-zinc-200">
              {isRunning ? formatMb(service.memory_mb) : '—'}
            </div>
          </div>
          <div>
            <div className="label-micro text-zinc-500">Ativo</div>
            <div className="mt-1 font-mono text-zinc-200">
              {isRunning ? formatDuration(service.uptime_seconds) : '—'}
            </div>
          </div>
        </div>

        {service.last_error && (
          <div className="mt-3 rounded-xl bg-red-500/10 border border-red-500/20 px-3 py-2 text-[11px] text-red-300 line-clamp-2">
            {service.last_error}
          </div>
        )}
        {!service.executable_exists && !isRunning && (
          <div className="mt-3 rounded-xl bg-amber-500/10 border border-amber-500/20 px-3 py-2 text-[11px] text-amber-200/90">
            Executável ainda não instalado no servidor
          </div>
        )}
      </div>

      <div className="mt-4 flex flex-wrap items-center gap-2 pt-3 border-t border-white/[0.06]">
        {isRunning && service.internal_tab && onOpenTab ? (
          <button
            type="button"
            onClick={() => onOpenTab(service.internal_tab!)}
            title="Abrir interface integrada no S9 Deck"
            className="btn-primary flex-1 min-w-[96px] py-2 text-xs"
          >
            <FolderOpen className="h-3.5 w-3.5" />
            Abrir
          </button>
        ) : (
          service.url &&
          isRunning && (
            <a
              href={service.url}
              target="_blank"
              rel="noopener noreferrer"
              className="btn-primary flex-1 min-w-[96px] py-2 text-xs"
            >
              <ExternalLink className="h-3.5 w-3.5" />
              Abrir
            </a>
          )
        )}

        {service.protected ? (
          <span className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-xl bg-white/[0.04] border border-white/[0.06] px-3 py-2 text-xs text-zinc-400">
            <Lock className="h-3.5 w-3.5" />
            Somente monitoramento
          </span>
        ) : !isRunning ? (
          <button
            type="button"
            disabled={busy || !service.executable_exists}
            onClick={() => onStart(service.id)}
            className="btn-primary flex-1 py-2 text-xs"
          >
            <Play className="h-3.5 w-3.5 fill-current" />
            {busy ? 'Iniciando...' : 'Iniciar'}
          </button>
        ) : (
          <>
            <button
              type="button"
              disabled={busy}
              onClick={() => onStop(service.id)}
              title="Parar serviço"
              className="btn-danger px-3 py-2 text-xs"
            >
              <Square className="h-3.5 w-3.5 fill-current" />
              <span className="hidden sm:inline">Parar</span>
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => onRestart(service.id)}
              title="Reiniciar serviço"
              className="btn-secondary px-3 py-2 text-xs"
            >
              <RotateCw className={`h-3.5 w-3.5 ${busy ? 'animate-spin' : ''}`} />
            </button>
          </>
        )}

        <button
          type="button"
          onClick={() => onLogs(service.id)}
          title="Ver logs"
          className="btn-secondary px-3 py-2 text-xs"
        >
          <ScrollText className="h-3.5 w-3.5" />
        </button>
      </div>
    </div>
  );
}
