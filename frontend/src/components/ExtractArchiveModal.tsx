import { FormEvent } from 'react';
import { Archive, Loader2, X } from 'lucide-react';

interface ExtractArchiveModalProps {
  open: boolean;
  title: string;
  mode: 'subfolder' | 'here';
  password: string;
  extracting: boolean;
  hint?: string;
  onModeChange: (mode: 'subfolder' | 'here') => void;
  onPasswordChange: (pw: string) => void;
  onSubmit: (e: FormEvent) => void;
  onClose: () => void;
}

export function ExtractArchiveModal({
  open,
  title,
  mode,
  password,
  extracting,
  hint,
  onModeChange,
  onPasswordChange,
  onSubmit,
  onClose,
}: ExtractArchiveModalProps) {
  if (!open) return null;
  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm p-4"
      onClick={() => !extracting && onClose()}
    >
      <form
        onSubmit={onSubmit}
        onClick={(e) => e.stopPropagation()}
        className="glass-card w-full max-w-md p-5 space-y-4"
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <Archive className="h-4 w-4 text-orange-400 shrink-0" />
            <h3 className="text-sm font-semibold text-zinc-100 truncate">{title}</h3>
          </div>
          <button
            type="button"
            disabled={extracting}
            onClick={onClose}
            className="text-zinc-400 hover:text-zinc-100"
            aria-label="Fechar"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
        <div className="grid grid-cols-2 gap-2 text-xs">
          <button
            type="button"
            onClick={() => onModeChange('subfolder')}
            className={`rounded-xl border px-3 py-2 font-medium transition ${
              mode === 'subfolder'
                ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300'
                : 'border-white/[0.08] bg-white/[0.03] text-zinc-400 hover:text-zinc-100'
            }`}
          >
            Nova subpasta
          </button>
          <button
            type="button"
            onClick={() => onModeChange('here')}
            className={`rounded-xl border px-3 py-2 font-medium transition ${
              mode === 'here'
                ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300'
                : 'border-white/[0.08] bg-white/[0.03] text-zinc-400 hover:text-zinc-100'
            }`}
          >
            Pasta atual
          </button>
        </div>
        <div>
          <label className="mb-1 block text-xs text-zinc-400">
            Senha (opcional, caso o arquivo esteja protegido)
          </label>
          <input
            type="password"
            className="input-dark text-xs"
            placeholder="Deixe vazio se não tiver senha"
            value={password}
            onChange={(e) => onPasswordChange(e.target.value)}
          />
        </div>
        {hint && <p className="text-[11px] text-zinc-500">{hint}</p>}
        <div className="flex justify-end gap-2">
          <button
            type="button"
            disabled={extracting}
            onClick={onClose}
            className="btn-secondary text-xs"
          >
            Cancelar
          </button>
          <button type="submit" disabled={extracting} className="btn-primary text-xs">
            {extracting ? (
              <>
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                Extraindo...
              </>
            ) : (
              'Extrair agora'
            )}
          </button>
        </div>
      </form>
    </div>
  );
}
