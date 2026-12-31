import { useEffect, useState, type FormEvent } from 'react';
import { Archive, Loader2, Lock, X } from 'lucide-react';
import { ApiError, api } from '../lib/api';
import type { ArchiveCompressResult, ArchiveFormatInfo } from '../lib/types';

interface Props {
  open: boolean;
  source: 'files' | 'vault';
  paths: string[];
  defaultName: string;
  destinationDir?: string;
  onClose: () => void;
  onSuccess: (res: ArchiveCompressResult) => void;
  onError?: (err: unknown) => void;
}

const FALLBACK_FORMATS: ArchiveFormatInfo[] = [
  {
    id: 'zip',
    label: 'ZIP (.zip)',
    ext: '.zip',
    available: true,
    supports_password: false,
    note: 'Universal — rápido para fotos e vídeos',
  },
  {
    id: 'tar.gz',
    label: 'TAR.GZ (.tar.gz)',
    ext: '.tar.gz',
    available: true,
    supports_password: false,
    note: 'Padrão Linux/Unix',
  },
];

export function CompressModal({
  open,
  source,
  paths,
  defaultName,
  destinationDir,
  onClose,
  onSuccess,
  onError,
}: Props) {
  const [formats, setFormats] = useState<ArchiveFormatInfo[]>(FALLBACK_FORMATS);
  const [fmt, setFmt] = useState<'zip' | '7z' | 'tar.gz' | 'rar'>('zip');
  const [name, setName] = useState(defaultName);
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');

  useEffect(() => {
    if (!open) return;
    setName(defaultName || 'arquivo');
    setPassword('');
    setErr('');
    setFmt('zip');
    api
      .getArchiveFormats()
      .then((res) => {
        if (res.formats && res.formats.length > 0) {
          setFormats(res.formats);
        }
      })
      .catch(() => {
        setFormats(FALLBACK_FORMATS);
      });
  }, [open, defaultName]);

  if (!open) return null;

  const activeFmt = formats.find((f) => f.id === fmt) || formats[0];
  const isVault = source === 'vault';

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim() || paths.length === 0) return;
    setBusy(true);
    setErr('');
    try {
      const payload = {
        paths,
        destination_dir: destinationDir,
        name: name.trim(),
        format: fmt,
        password: activeFmt?.supports_password && password ? password : undefined,
      };
      const res = isVault
        ? await api.vaultOpenCompress(payload)
        : await api.compressFiles(payload);
      onSuccess(res);
      onClose();
    } catch (error) {
      if (error instanceof ApiError && error.status === 423) {
        onError?.(error);
        return;
      }
      setErr(error instanceof Error ? error.message : 'Erro ao compactar arquivos.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-[65] flex items-center justify-center bg-black/75 backdrop-blur-sm p-4"
      onClick={() => !busy && onClose()}
    >
      <form
        onSubmit={handleSubmit}
        onClick={(e) => e.stopPropagation()}
        className="glass-card w-full max-w-md p-5 space-y-4"
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            {isVault ? (
              <Lock className="h-4 w-4 text-amber-300 shrink-0" />
            ) : (
              <Archive className="h-4 w-4 text-orange-300 shrink-0" />
            )}
            <h3 className="text-sm font-semibold text-zinc-100 truncate">
              Compactar {paths.length} item(ns)
            </h3>
          </div>
          <button
            type="button"
            disabled={busy}
            onClick={onClose}
            className="rounded-lg p-1 text-zinc-400 hover:bg-white/[0.08] hover:text-zinc-100"
            aria-label="Fechar"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="space-y-1.5">
          <label className="text-[11px] font-medium text-zinc-400">Nome do arquivo</label>
          <div className="flex items-center gap-2">
            <input
              autoFocus
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              disabled={busy}
              placeholder="meu-arquivo"
              className="input-dark flex-1 text-xs"
            />
            <span className="rounded-lg border border-white/[0.1] bg-white/[0.04] px-2.5 py-2 font-mono text-[11px] text-zinc-300 shrink-0">
              {activeFmt?.ext || `.${fmt}`}
            </span>
          </div>
        </div>

        <div className="space-y-2">
          <label className="text-[11px] font-medium text-zinc-400">Formato</label>
          <div className="grid grid-cols-2 gap-2">
            {formats.map((f) => {
              const selected = f.id === fmt;
              return (
                <button
                  key={f.id}
                  type="button"
                  disabled={!f.available || busy}
                  onClick={() => {
                    setFmt(f.id);
                    if (!f.supports_password) setPassword('');
                  }}
                  className={`rounded-xl border px-3 py-2 text-left text-xs transition ${
                    selected
                      ? 'border-orange-500/50 bg-orange-500/15 text-orange-200'
                      : f.available
                      ? 'border-white/[0.08] bg-white/[0.03] text-zinc-300 hover:bg-white/[0.07]'
                      : 'border-white/[0.05] bg-white/[0.015] text-zinc-500 opacity-60 cursor-not-allowed'
                  }`}
                >
                  <div className="font-semibold flex items-center justify-between gap-1">
                    <span>{f.label}</span>
                    {!f.available && (
                      <span className="rounded bg-white/[0.08] px-1 py-0.5 text-[9px] text-zinc-400">
                        N/D
                      </span>
                    )}
                  </div>
                </button>
              );
            })}
          </div>
          {activeFmt?.note && (
            <p className="text-[11px] text-zinc-400 leading-relaxed">{activeFmt.note}</p>
          )}
          {formats.some((f) => f.id === 'rar' && !f.available) && (
            <p className="text-[10px] text-zinc-500 leading-relaxed">
              Nota: criação <code className="font-mono text-zinc-400">.rar</code> requer o binário proprietário{' '}
              <code className="font-mono text-zinc-400">rar</code> (não disponível). Use{' '}
              <strong className="text-zinc-300">.zip</strong> ou{' '}
              <strong className="text-zinc-300">.7z</strong>.
            </p>
          )}
        </div>

        {activeFmt?.supports_password && (
          <div className="space-y-1.5">
            <label className="text-[11px] font-medium text-zinc-400">
              Senha (opcional — criptografia AES-256)
            </label>
            <input
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              disabled={busy}
              placeholder="Deixe em branco para sem senha"
              className="input-dark w-full text-xs"
              autoComplete="new-password"
            />
          </div>
        )}

        {err && (
          <div className="rounded-xl border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-300">
            {err}
          </div>
        )}

        <div className="flex items-center justify-end gap-2 pt-1">
          <button
            type="button"
            disabled={busy}
            onClick={onClose}
            className="btn-secondary text-xs"
          >
            Cancelar
          </button>
          <button
            type="submit"
            disabled={busy || !name.trim()}
            className="btn-primary text-xs inline-flex items-center gap-1.5"
          >
            {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Archive className="h-3.5 w-3.5" />}
            {busy ? 'Compactando...' : 'Criar arquivo'}
          </button>
        </div>
      </form>
    </div>
  );
}
