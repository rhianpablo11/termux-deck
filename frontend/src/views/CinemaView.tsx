import {
  AlertCircle,
  ExternalLink,
  Film,
  HardDrive,
  Loader2,
  MemoryStick,
  Play,
  ScrollText,
  Square,
} from 'lucide-react';
import { StatusBadge } from '../components/StatusBadge';
import { formatDuration, formatMb } from '../lib/format';
import type { ServiceItem, TelemetryData } from '../lib/types';

interface Props {
  jellyfin: ServiceItem | undefined;
  telemetry: TelemetryData | null;
  busy: boolean;
  onStart: (id: string) => void;
  onStop: (id: string) => void;
  onLogs: (id: string) => void;
}

export function CinemaView({
  jellyfin,
  telemetry,
  busy,
  onStart,
  onStop,
  onLogs,
}: Props) {
  const status = jellyfin?.status ?? 'stopped';
  const isRunning = status === 'running' && Boolean(jellyfin?.port_open);
  const isStarting = status === 'starting' || (status === 'running' && !jellyfin?.port_open);
  const notInstalled = jellyfin ? !jellyfin.executable_exists : true;

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <div className="glass-card p-4">
          <div className="flex items-center gap-2 text-xs text-zinc-400">
            <Film className="h-4 w-4 text-emerald-400" />
            Status do Cinema
          </div>
          <div className="mt-2.5">
            <StatusBadge status={isStarting ? 'starting' : status} />
          </div>
        </div>

        <div className="glass-card p-4">
          <div className="flex items-center gap-2 text-xs text-zinc-400">
            <MemoryStick className="h-4 w-4 text-sky-400" />
            RAM Jellyfin / Livre
          </div>
          <div className="mt-2 font-mono text-lg font-semibold text-zinc-100">
            {jellyfin && (isRunning || isStarting) ? formatMb(jellyfin.memory_mb) : '0 MB'}
            <span className="ml-2 text-xs font-normal text-zinc-400">
              {telemetry ? `· ${formatMb(telemetry.memory.available_mb)} livres` : ''}
            </span>
          </div>
        </div>

        <div className="glass-card p-4">
          <div className="flex items-center gap-2 text-xs text-zinc-400">
            <HardDrive className="h-4 w-4 text-violet-400" />
            Biblioteca (/media)
          </div>
          <div className="mt-2 font-mono text-lg font-semibold text-zinc-100">
            {telemetry?.disk.downloads_gb != null
              ? `${telemetry.disk.downloads_gb.toFixed(1)} GB`
              : '—'}
            <span className="ml-2 text-xs font-normal text-zinc-400">
              ~/Downloads/media
            </span>
          </div>
        </div>
      </div>

      {/* Hero Card */}
      <div className="relative overflow-hidden glass-card p-8 sm:p-10">
        <div
          className="pointer-events-none absolute -top-24 -right-24 h-72 w-72 rounded-full"
          style={{
            background:
              'radial-gradient(circle, rgb(var(--accent-glow) / 0.16) 0%, transparent 70%)',
          }}
        />
        <div
          className="pointer-events-none absolute -bottom-24 -left-24 h-72 w-72 rounded-full"
          style={{
            background:
              'radial-gradient(circle, rgba(56, 189, 248, 0.11) 0%, transparent 70%)',
          }}
        />

        <div className="relative flex flex-col items-center text-center max-w-xl mx-auto">
          <div className="flex h-20 w-20 items-center justify-center rounded-3xl bg-gradient-to-br from-emerald-500/20 to-sky-500/20 border border-white/[0.12] shadow-lg shadow-emerald-500/10">
            {isStarting ? (
              <Loader2 className="h-9 w-9 text-amber-300 animate-spin" />
            ) : (
              <Film className="h-9 w-9 text-emerald-300" />
            )}
          </div>

          <h2 className="mt-5 text-2xl sm:text-3xl font-semibold tracking-tight text-zinc-50">
            {isRunning
              ? 'Jellyfin pronto para assistir'
              : isStarting
              ? 'Iniciando Jellyfin...'
              : 'Seu Cinema Pessoal (Jellyfin)'}
          </h2>

          <p className="mt-2.5 text-sm text-zinc-400 leading-relaxed">
            {isRunning
              ? `Ativo na porta 8096 (${formatDuration(jellyfin?.uptime_seconds)}). Quando terminar de assistir, pare o serviço para liberar RAM no aparelho.`
              : isStarting
              ? 'O servidor Debian (proot-distro) está inicializando o Jellyfin e abrindo a porta 8096. Isso pode levar de 15 a 45 segundos.'
              : 'Sob demanda para economizar memória RAM do servidor. Ligue com um clique quando quiser ver filmes e séries de ~/Downloads/media.'}
          </p>

          {notInstalled && (
            <div className="mt-5 flex w-full items-start gap-2.5 rounded-2xl bg-amber-500/10 border border-amber-500/25 p-4 text-left text-xs text-amber-200">
              <AlertCircle className="h-4 w-4 shrink-0 mt-0.5 text-amber-400" />
              <div>
                <div className="font-medium">Jellyfin ainda não instalado</div>
                <p className="mt-1 text-amber-200/80">
                  O script <span className="font-mono">start-jellyfin.sh</span> ainda não foi configurado. Rode <span className="font-mono">bash install.sh --with-jellyfin</span> no Termux para instalar o Debian via <span className="font-mono">proot-distro</span> com <span className="font-mono">~/Downloads/media</span> montado em <span className="font-mono">/media</span>.
                </p>
              </div>
            </div>
          )}

          {jellyfin?.last_error && (
            <div className="mt-4 w-full rounded-2xl bg-red-500/10 border border-red-500/25 px-4 py-3 text-left text-xs text-red-300">
              {jellyfin.last_error}
            </div>
          )}

          <div className="mt-7 flex flex-wrap items-center justify-center gap-3">
            {isRunning && jellyfin?.url ? (
              <>
                <a
                  href={jellyfin.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="btn-primary px-6 py-3 text-sm font-semibold shadow-lg shadow-emerald-500/20"
                >
                  <ExternalLink className="h-4 w-4" />
                  Abrir Cinema (Jellyfin)
                </a>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => onStop('jellyfin')}
                  className="btn-danger px-5 py-3 text-sm"
                >
                  <Square className="h-4 w-4 fill-current" />
                  Parar e Liberar RAM
                </button>
              </>
            ) : isStarting ? (
              <>
                <button
                  type="button"
                  onClick={() => onLogs('jellyfin')}
                  className="btn-secondary px-5 py-3 text-sm"
                >
                  <ScrollText className="h-4 w-4" />
                  Acompanhar Logs
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => onStop('jellyfin')}
                  className="btn-danger px-5 py-3 text-sm"
                >
                  <Square className="h-4 w-4 fill-current" />
                  Cancelar
                </button>
              </>
            ) : (
              <button
                type="button"
                disabled={busy || notInstalled || !jellyfin}
                onClick={() => jellyfin && onStart(jellyfin.id)}
                className="btn-primary px-7 py-3.5 text-sm font-semibold shadow-lg shadow-emerald-500/20"
              >
                <Play className="h-4 w-4 fill-current" />
                {busy ? 'Iniciando...' : 'Iniciar Jellyfin'}
              </button>
            )}

            {!isStarting && jellyfin && (
              <button
                type="button"
                onClick={() => onLogs(jellyfin.id)}
                className="btn-secondary px-4 py-3 text-sm"
              >
                <ScrollText className="h-4 w-4" />
                Logs
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
