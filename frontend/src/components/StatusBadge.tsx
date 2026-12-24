import type { ServiceStatus } from '../lib/types';

interface Props {
  status: ServiceStatus;
}

const CONFIG: Record<
  ServiceStatus,
  { label: string; dot: string; ping: string; badge: string }
> = {
  running: {
    label: 'Rodando',
    dot: 'bg-emerald-400',
    ping: 'bg-emerald-400/75 animate-ping',
    badge: 'bg-emerald-500/10 text-emerald-300 border-emerald-500/25',
  },
  starting: {
    label: 'Iniciando',
    dot: 'bg-amber-400',
    ping: 'bg-amber-400/75 animate-ping',
    badge: 'bg-amber-500/10 text-amber-300 border-amber-500/25',
  },
  error: {
    label: 'Erro',
    dot: 'bg-red-400',
    ping: 'bg-red-400/75 animate-ping',
    badge: 'bg-red-500/10 text-red-300 border-red-500/25',
  },
  stopped: {
    label: 'Parado',
    dot: 'bg-zinc-500',
    ping: '',
    badge: 'bg-zinc-500/10 text-zinc-400 border-white/[0.08]',
  },
};

export function StatusBadge({ status }: Props) {
  const c = CONFIG[status] || CONFIG.stopped;
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11px] font-medium tracking-wide ${c.badge}`}
    >
      <span className="relative flex h-2 w-2">
        {c.ping && (
          <span
            className={`absolute inline-flex h-full w-full rounded-full ${c.ping}`}
          />
        )}
        <span className={`relative inline-flex h-2 w-2 rounded-full ${c.dot}`} />
      </span>
      {c.label}
    </span>
  );
}
