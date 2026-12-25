import { FormEvent, useEffect, useState } from 'react';
import { CheckCircle2, Loader2, Search, Sparkles, X } from 'lucide-react';
import { api } from '../lib/api';
import { splitCommand } from '../lib/format';
import type {
  DiscoveredProcess,
  ServiceDiscoveryResult,
  ServiceFormPayload,
  ServiceItem,
} from '../lib/types';

interface Props {
  open: boolean;
  editing?: ServiceItem | null;
  onClose: () => void;
  onSave: (payload: ServiceFormPayload, isEdit: boolean) => Promise<void>;
}

export function ServiceModal({ open, editing, onClose, onSave }: Props) {
  const [id, setId] = useState('');
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [command, setCommand] = useState('');
  const [matchPattern, setMatchPattern] = useState('');
  const [matchMode, setMatchMode] = useState<'exact' | 'cmdline'>('cmdline');
  const [port, setPort] = useState('');
  const [protocol, setProtocol] = useState<'http' | 'https' | 'ftp' | 'ssh' | 'tcp'>('http');
  const [urlPath, setUrlPath] = useState('/');
  const [category, setCategory] = useState('custom');
  const [autostart, setAutostart] = useState(false);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [probePort, setProbePort] = useState('');
  const [probing, setProbing] = useState(false);
  const [discovery, setDiscovery] = useState<ServiceDiscoveryResult | null>(null);

  useEffect(() => {
    if (!open) return;
    setError('');
    setDiscovery(null);
    setProbePort('');
    if (editing) {
      setId(editing.id);
      setName(editing.name);
      setDescription(editing.description || '');
      setCommand(editing.command.join(' '));
      setMatchPattern(editing.match_pattern);
      setMatchMode(editing.match_mode);
      setPort(editing.port ? String(editing.port) : '');
      setProtocol(editing.protocol);
      setUrlPath(editing.url_path || '/');
      setCategory(editing.category || 'custom');
      setAutostart(editing.autostart);
    } else {
      setId('');
      setName('');
      setDescription('');
      setCommand('');
      setMatchPattern('');
      setMatchMode('cmdline');
      setPort('');
      setProtocol('http');
      setUrlPath('/');
      setCategory('custom');
      setAutostart(false);
    }
  }, [open, editing]);

  if (!open) return null;

  const handleDiscoverPort = async () => {
    const p = Number((probePort || port).trim());
    if (!p || isNaN(p) || p < 1 || p > 65535) {
      setError('Informe uma porta válida (1 a 65535) para detectar o serviço.');
      return;
    }
    setError('');
    setProbing(true);
    try {
      const res = await api.discoverService(p);
      setDiscovery(res);
      setPort(String(res.port));
      setProtocol(res.protocol);
      setUrlPath(res.url_path || '/');
      setCategory(res.category || 'custom');
      if (res.id) setId(res.id);
      if (res.name) setName(res.name);
      if (res.description) setDescription(res.description);
      if (res.command && res.command.length > 0) setCommand(res.command.join(' '));
      if (res.match_pattern) setMatchPattern(res.match_pattern);
      setMatchMode(res.match_mode);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha ao detectar serviço pela porta.');
    } finally {
      setProbing(false);
    }
  };

  const handlePickProcess = (proc: DiscoveredProcess) => {
    const cleanId = proc.name.toLowerCase().replace(/[^a-z0-9_-]+/g, '-').slice(0, 48);
    if (!id.trim() || id.startsWith('svc-')) setId(cleanId || 'servico');
    if (!name.trim() || name.startsWith('Serviço ')) setName(proc.name);
    setCommand(proc.command.join(' '));
    setMatchPattern(proc.name);
    setMatchMode('exact');
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    const cmdParts = splitCommand(command.trim());
    if (!name.trim()) {
      setError('Informe o nome do serviço.');
      return;
    }
    if (!editing && !/^[a-zA-Z0-9_-]+$/.test(id.trim())) {
      setError('ID deve conter apenas letras, números, "-" ou "_".');
      return;
    }
    if (cmdParts.length === 0) {
      setError('Informe o comando para iniciar o serviço.');
      return;
    }
    if (!matchPattern.trim()) {
      setError('Informe o padrão de detecção do processo.');
      return;
    }

    const parsedPort = port.trim() ? Number(port.trim()) : null;
    if (parsedPort !== null && (isNaN(parsedPort) || parsedPort < 1 || parsedPort > 65535)) {
      setError('Porta deve estar entre 1 e 65535.');
      return;
    }

    setSaving(true);
    try {
      await onSave(
        {
          id: id.trim().toLowerCase(),
          name: name.trim(),
          description: description.trim() || null,
          command: cmdParts,
          match_pattern: matchPattern.trim(),
          match_mode: matchMode,
          port: parsedPort,
          protocol,
          url_path: urlPath.trim() || '/',
          category,
          autostart,
        },
        Boolean(editing)
      );
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao salvar serviço.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm p-4">
      <div className="glass-card w-full max-w-lg max-h-[90vh] overflow-y-auto p-6">
        <div className="flex items-center justify-between pb-4 border-b border-white/[0.08]">
          <h2 className="text-lg font-semibold text-zinc-100">
            {editing ? `Editar ${editing.name}` : 'Novo Serviço'}
          </h2>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-zinc-400 hover:bg-white/[0.08] hover:text-zinc-100"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="mt-4 space-y-4">
          {!editing && (
            <div className="rounded-xl border border-emerald-500/25 bg-emerald-500/[0.06] p-3.5 space-y-2.5">
              <div className="flex items-center gap-2 text-xs font-medium text-emerald-300">
                <Sparkles className="h-3.5 w-3.5" />
                <span>Detectar serviço automaticamente pela porta</span>
              </div>
              <div className="flex gap-2">
                <input
                  type="number"
                  min={1}
                  max={65535}
                  className="input-dark py-1.5 font-mono text-xs flex-1"
                  placeholder="Ex: 8080, 8384, 4533, 9091..."
                  value={probePort}
                  onChange={(e) => setProbePort(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      handleDiscoverPort();
                    }
                  }}
                />
                <button
                  type="button"
                  disabled={probing}
                  onClick={handleDiscoverPort}
                  className="btn-primary py-1.5 px-3 text-xs shrink-0"
                >
                  {probing ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Search className="h-3.5 w-3.5" />
                  )}
                  Detectar
                </button>
              </div>

              {discovery && (
                <div className="space-y-2 pt-1 text-[11px]">
                  <div className="flex items-start gap-2 rounded-lg border border-white/[0.08] bg-[#0A0C12]/70 px-2.5 py-2 text-zinc-300">
                    <CheckCircle2
                      className={`h-3.5 w-3.5 shrink-0 mt-0.5 ${
                        discovery.port_open ? 'text-emerald-400' : 'text-amber-400'
                      }`}
                    />
                    <div className="min-w-0">
                      <div>
                        Porta <span className="font-mono font-medium">{discovery.port}</span>{' '}
                        {discovery.port_open ? 'aberta' : 'fechada'} · Protocolo{' '}
                        <span className="font-mono uppercase">{discovery.protocol}</span>
                        {discovery.pid ? ` · PID ${discovery.pid} (${discovery.memory_mb} MB)` : ''}
                      </div>
                      {(discovery.detected_title || discovery.server_header) && (
                        <div className="text-zinc-400 truncate">
                          {discovery.detected_title ? `Título: ${discovery.detected_title}` : ''}
                          {discovery.detected_title && discovery.server_header ? ' · ' : ''}
                          {discovery.server_header ? `Server: ${discovery.server_header}` : ''}
                        </div>
                      )}
                      {discovery.confidence === 'none' && (
                        <div className="text-amber-300/90">
                          Não foi possível identificar o comando automaticamente. Selecione um processo abaixo ou preencha manualmente.
                        </div>
                      )}
                    </div>
                  </div>

                  {discovery.running_processes.length > 0 && (
                    <div>
                      <label className="mb-1 block text-[10px] text-zinc-400">
                        Ou vincular a um processo em execução:
                      </label>
                      <select
                        className="input-dark py-1.5 text-[11px] font-mono"
                        defaultValue=""
                        onChange={(e) => {
                          const pid = Number(e.target.value);
                          const found = discovery.running_processes.find((p) => p.pid === pid);
                          if (found) handlePickProcess(found);
                        }}
                      >
                        <option value="" disabled>
                          Selecionar processo ativo...
                        </option>
                        {discovery.running_processes.map((p) => (
                          <option key={p.pid} value={p.pid}>
                            {p.name} (PID {p.pid} · {p.memory_mb} MB)
                          </option>
                        ))}
                      </select>
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="mb-1 block text-xs font-medium text-zinc-400">
                ID (slug)
              </label>
              <input
                className="input-dark font-mono"
                placeholder="ex: syncthing"
                value={id}
                disabled={Boolean(editing)}
                onChange={(e) => setId(e.target.value)}
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-zinc-400">
                Nome
              </label>
              <input
                className="input-dark"
                placeholder="ex: Syncthing"
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
            </div>
          </div>

          <div>
            <label className="mb-1 block text-xs font-medium text-zinc-400">
              Comando de inicialização
            </label>
            <input
              className="input-dark font-mono text-xs"
              placeholder="ex: syncthing --no-browser"
              value={command}
              onChange={(e) => setCommand(e.target.value)}
            />
            {editing?.has_secrets && (
              <p className="mt-1 text-[11px] text-amber-300/80">
                Este serviço usa placeholders de segredo (ex: {'${FTP_PASSWORD}'}). Mantenha o placeholder para preservar a senha.
              </p>
            )}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="mb-1 block text-xs font-medium text-zinc-400">
                Padrão de processo
              </label>
              <input
                className="input-dark font-mono text-xs"
                placeholder="ex: syncthing"
                value={matchPattern}
                onChange={(e) => setMatchPattern(e.target.value)}
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-zinc-400">
                Modo de detecção
              </label>
              <select
                className="input-dark"
                value={matchMode}
                onChange={(e) => setMatchMode(e.target.value as 'exact' | 'cmdline')}
              >
                <option value="cmdline">Trecho da linha de comando</option>
                <option value="exact">Nome exato do processo</option>
              </select>
            </div>
          </div>

          <div className="grid grid-cols-3 gap-3">
            <div>
              <label className="mb-1 block text-xs font-medium text-zinc-400">
                Porta
              </label>
              <input
                className="input-dark font-mono"
                type="number"
                placeholder="8384"
                value={port}
                onChange={(e) => setPort(e.target.value)}
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-zinc-400">
                Protocolo
              </label>
              <select
                className="input-dark"
                value={protocol}
                onChange={(e) =>
                  setProtocol(e.target.value as ServiceFormPayload['protocol'])
                }
              >
                <option value="http">HTTP</option>
                <option value="https">HTTPS</option>
                <option value="ftp">FTP</option>
                <option value="ssh">SSH</option>
                <option value="tcp">TCP</option>
              </select>
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-zinc-400">
                Categoria
              </label>
              <select
                className="input-dark"
                value={category}
                onChange={(e) => setCategory(e.target.value)}
              >
                <option value="custom">Custom</option>
                <option value="tools">Ferramentas</option>
                <option value="media">Mídia</option>
                <option value="storage">Arquivos</option>
                <option value="cinema">Cinema</option>
                <option value="system">Sistema</option>
              </select>
            </div>
          </div>

          <div>
            <label className="mb-1 block text-xs font-medium text-zinc-400">
              Caminho URL (para botão Abrir)
            </label>
            <input
              className="input-dark font-mono text-xs"
              placeholder="/"
              value={urlPath}
              onChange={(e) => setUrlPath(e.target.value)}
            />
          </div>

          <div>
            <label className="mb-1 block text-xs font-medium text-zinc-400">
              Descrição (opcional)
            </label>
            <input
              className="input-dark"
              placeholder="Breve descrição do serviço"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
            />
          </div>

          <label className="flex items-center justify-between rounded-xl bg-white/[0.03] border border-white/[0.07] px-3.5 py-2.5 cursor-pointer">
            <span className="text-sm text-zinc-200">
              Iniciar automaticamente com o Termux Deck
            </span>
            <input
              type="checkbox"
              checked={autostart}
              onChange={(e) => setAutostart(e.target.checked)}
              className="h-4 w-4 rounded border-white/20 bg-zinc-900 accent-emerald-500"
            />
          </label>

          {error && (
            <div className="rounded-xl bg-red-500/10 border border-red-500/25 px-3 py-2 text-xs text-red-300">
              {error}
            </div>
          )}

          <div className="flex items-center justify-end gap-2 pt-3 border-t border-white/[0.08]">
            <button type="button" onClick={onClose} className="btn-secondary">
              Cancelar
            </button>
            <button type="submit" disabled={saving} className="btn-primary">
              {saving ? 'Salvando...' : editing ? 'Salvar Alterações' : 'Criar Serviço'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
