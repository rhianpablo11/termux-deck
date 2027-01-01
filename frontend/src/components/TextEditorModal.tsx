import { Save, X } from 'lucide-react';

interface TextEditorModalProps {
  open: boolean;
  title: string;
  subtitle?: string;
  content: string;
  saving: boolean;
  onChange: (value: string) => void;
  onSave: () => void;
  onClose: () => void;
}

export function TextEditorModal({
  open,
  title,
  subtitle,
  content,
  saving,
  onChange,
  onSave,
  onClose,
}: TextEditorModalProps) {
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-sm p-4">
      <div className="glass-card flex h-[80vh] w-full max-w-4xl flex-col p-5">
        <div className="flex items-center justify-between border-b border-white/[0.08] pb-3">
          <div className="min-w-0">
            <h3 className="truncate text-sm font-semibold text-zinc-100">{title}</h3>
            {subtitle && (
              <p className="truncate font-mono text-[11px] text-zinc-500">{subtitle}</p>
            )}
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              disabled={saving}
              onClick={onSave}
              className="btn-primary py-1.5 px-3 text-xs"
            >
              <Save className="h-3.5 w-3.5" />
              {saving ? 'Salvando...' : 'Salvar'}
            </button>
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg p-1.5 text-zinc-400 hover:bg-white/[0.08] hover:text-zinc-100"
              aria-label="Fechar editor"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>
        <textarea
          className="mt-3 flex-1 w-full resize-none rounded-xl bg-[#06070B] border border-white/[0.08] p-4 font-mono text-xs leading-relaxed text-zinc-200 outline-none focus:border-emerald-500/50"
          value={content}
          onChange={(e) => onChange(e.target.value)}
        />
      </div>
    </div>
  );
}
