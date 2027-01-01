import { useMemo, useState } from 'react';
import {
  ExternalLink,
  Pencil,
  Play,
  Plus,
  RotateCw,
  ScrollText,
  Search,
  ShieldCheck,
  Square,
  Trash2,
} from 'lucide-react';
import { ConfirmModal } from '../components/ConfirmModal';
import { StatusBadge } from '../components/StatusBadge';
import { ServiceModal } from '../components/ServiceModal';
import { categoryLabel, formatMb } from '../lib/format';
import type { NavTab, ServiceFormPayload, ServiceItem } from '../lib/types';

interface Props {
  services: ServiceItem[];
  busyIds: Record<string, boolean>;
  isAdmin?: boolean;
  onStart: (id: string) => void;
  onStop: (id: string) => void;
  onRestart: (id: string) => void;
  onToggleAutostart: (id: string, next: boolean) => void;
  onLogs: (id: string) => void;
  onSaveService: (payload: ServiceFormPayload, isEdit: boolean) => Promise<void>;
  onDeleteService: (id: string) => void;
  onOpenTab?: (tab: NavTab) => void;
}

const CATEGORIES = ['all', 'tools', 'system', 'media', 'storage', 'cinema', 'custom'];

export function ServicesView({
  services,
  busyIds,
  isAdmin = false,
  onStart,
  onStop,
  onRestart,
  onToggleAutostart,
  onLogs,
  onSaveService,
  onDeleteService,
  onOpenTab,
}: Props) {
  const [search, setSearch] = useState('');
  const [category, setCategory] = useState('all');
  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<ServiceItem | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<ServiceItem | null>(null);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return services.filter((s) => {
      if (category !== 'all' && s.category !== category) return false;
      if (!q) return true;
      return (
        s.name.toLowerCase().includes(q) ||
        s.id.toLowerCase().includes(q) ||
        String(s.port || '').includes(q)
      );
    });
  }, [services, search, category]);

  return (
    <div className="space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold text-zinc-100">Gerenciador de Serviços</h2>
          <p className="text-xs text-zinc-400">
            Controle processos reais, auto-start e cadastre novos daemons no servidor.
          </p>
        </div>
        {isAdmin && (
          <button
            type="button"
            onClick={() => {
              setEditing(null);
              setModalOpen(true);
            }}
            className="btn-primary self-start sm:self-auto"
          >
            <Plus className="h-4 w-4" />
            Novo Serviço
          </button>
        )}
      </div>

      <div className="flex flex-col md:flex-row md:items-center gap-3">
        <div className="relative flex-1">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-zinc-500" />
          <input
            className="input-dark pl-9"
            placeholder="Buscar por nome, ID ou porta..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>
        <div className="flex flex-wrap gap-1.5">
          {CATEGORIES.map((c) => (
            <button
              key={c}
              type="button"
              onClick={() => setCategory(c)}
              className={`rounded-xl px-3 py-1.5 text-xs font-medium transition border ${
                category === c
                  ? 'bg-emerald-500/15 border-emerald-500/35 text-emerald-300'
                  : 'bg-white/[0.04] border-white/[0.07] text-zinc-400 hover:text-zinc-200'
              }`}
            >
              {c === 'all' ? 'Todos' : categoryLabel(c)}
            </button>
          ))}
        </div>
      </div>

      <div className="space-y-3">
        {filtered.map((svc) => {
          const isRunning = svc.status === 'running' || svc.status === 'starting';
          const busy = Boolean(busyIds[svc.id]);

          return (
            <div key={svc.id} className="glass-card p-4 sm:p-5">
              <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2.5">
                    <h3 className="text-[15px] font-semibold text-zinc-100">
                      {svc.name}
                    </h3>
                    <StatusBadge status={svc.status} />
                    {svc.protected && (
                      <span className="inline-flex items-center gap-1 rounded-md bg-sky-500/10 border border-sky-500/20 px-1.5 py-0.5 text-[10px] font-medium text-sky-300">
                        <ShieldCheck className="h-3 w-3" />
                        Protegido
                      </span>
                    )}
                    <span className="rounded-md bg-white/[0.05] px-2 py-0.5 text-[10px] text-zinc-400">
                      {categoryLabel(svc.category)}
                    </span>
                    {svc.internal_tab && (
                      <span className="rounded-md bg-emerald-500/10 border border-emerald-500/20 px-2 py-0.5 text-[10px] text-emerald-300">
                        Via Deck
                      </span>
                    )}
                  </div>
                  <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-zinc-400 font-mono">
                    <span>id: {svc.id}</span>
                    <span>porta: {svc.port ?? '—'}</span>
                    <span>pid: {svc.pid ?? '—'}</span>
                    <span>ram: {isRunning ? formatMb(svc.memory_mb) : '—'}</span>
                  </div>
                  <div className="mt-1.5 truncate font-mono text-[11px] text-zinc-500">
                    $ {svc.command.join(' ')}
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  {!svc.protected && (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => onToggleAutostart(svc.id, !svc.autostart)}
                      className={`inline-flex items-center gap-2 rounded-xl border px-3 py-2 text-xs font-medium transition ${
                        svc.autostart
                          ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-300'
                          : 'bg-white/[0.04] border-white/[0.08] text-zinc-400'
                      }`}
                    >
                      <span
                        className={`h-2 w-2 rounded-full ${
                          svc.autostart ? 'bg-emerald-400' : 'bg-zinc-600'
                        }`}
                      />
                      Auto-start
                    </button>
                  )}

                  {isRunning && svc.internal_tab && onOpenTab ? (
                    <button
                      type="button"
                      onClick={() => onOpenTab(svc.internal_tab!)}
                      className="btn-primary py-2 text-xs"
                      title="Abrir interface integrada no S9 Deck"
                    >
                      Abrir
                    </button>
                  ) : (
                    svc.url &&
                    isRunning && (
                      <a
                        href={svc.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="btn-primary py-2 text-xs"
                      >
                        <ExternalLink className="h-3.5 w-3.5" />
                        Abrir
                      </a>
                    )
                  )}

                  {!svc.protected &&
                    (!isRunning ? (
                      <button
                        type="button"
                        disabled={busy || !svc.executable_exists}
                        onClick={() => onStart(svc.id)}
                        className="btn-primary py-2 text-xs"
                      >
                        <Play className="h-3.5 w-3.5 fill-current" />
                        Iniciar
                      </button>
                    ) : (
                      <>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => onStop(svc.id)}
                          className="btn-danger py-2 text-xs"
                        >
                          <Square className="h-3.5 w-3.5 fill-current" />
                          Parar
                        </button>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => onRestart(svc.id)}
                          className="btn-secondary py-2 text-xs"
                        >
                          <RotateCw className={`h-3.5 w-3.5 ${busy ? 'animate-spin' : ''}`} />
                        </button>
                      </>
                    ))}

                  <button
                    type="button"
                    onClick={() => onLogs(svc.id)}
                    title="Logs"
                    className="btn-secondary py-2 px-2.5 text-xs"
                  >
                    <ScrollText className="h-3.5 w-3.5" />
                  </button>
                  {isAdmin && (
                    <button
                      type="button"
                      onClick={() => {
                        setEditing(svc);
                        setModalOpen(true);
                      }}
                      title="Editar"
                      className="btn-secondary py-2 px-2.5 text-xs"
                    >
                      <Pencil className="h-3.5 w-3.5" />
                    </button>
                  )}
                  {isAdmin && !svc.protected && (
                    <button
                      type="button"
                      onClick={() => setDeleteTarget(svc)}
                      title="Remover"
                      className="btn-danger py-2 px-2.5 text-xs"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
              </div>
            </div>
          );
        })}

        {filtered.length === 0 && (
          <div className="glass-card p-10 text-center text-sm text-zinc-500">
            Nenhum serviço encontrado.
          </div>
        )}
      </div>

      <ServiceModal
        open={modalOpen}
        editing={editing}
        onClose={() => setModalOpen(false)}
        onSave={onSaveService}
      />

      <ConfirmModal
        open={Boolean(deleteTarget)}
        variant="danger"
        title="Remover serviço do painel?"
        description="O processo em si não será desinstalado; apenas o cadastro neste painel será removido."
        details={
          deleteTarget
            ? [
                { label: 'Serviço', value: deleteTarget.name },
                ...(deleteTarget.port ? [{ label: 'Porta', value: `:${deleteTarget.port}` }] : []),
              ]
            : []
        }
        confirmLabel="Remover serviço"
        onConfirm={() => {
          if (deleteTarget) onDeleteService(deleteTarget.id);
          setDeleteTarget(null);
        }}
        onCancel={() => setDeleteTarget(null)}
      />
    </div>
  );
}
