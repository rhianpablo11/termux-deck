import { FormEvent, useEffect, useState } from 'react';
import { X } from 'lucide-react';
import { splitCommand } from '../lib/format';
import type { ServiceFormPayload, ServiceItem } from '../lib/types';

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

  useEffect(() => {
    if (!open) return;
    setError('');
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
              Iniciar automaticamente com o S9 Deck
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
