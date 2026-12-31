import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { AlertTriangle, Info, Loader2, Trash2, X } from 'lucide-react';

export interface ConfirmDetail {
  label: string;
  value: string;
}

interface Props {
  open: boolean;
  title: string;
  description?: string;
  variant?: 'danger' | 'warning' | 'info';
  details?: ConfirmDetail[];
  confirmLabel?: string;
  cancelLabel?: string;
  showPermanentOption?: boolean;
  defaultPermanent?: boolean;
  trashDays?: number;
  loading?: boolean;
  onConfirm: (opts: { permanent: boolean }) => void | Promise<void>;
  onCancel: () => void;
}

export function ConfirmModal({
  open,
  title,
  description,
  variant = 'danger',
  details = [],
  confirmLabel,
  cancelLabel = 'Cancelar',
  showPermanentOption = false,
  defaultPermanent = false,
  trashDays,
  loading = false,
  onConfirm,
  onCancel,
}: Props) {
  const [permanent, setPermanent] = useState(defaultPermanent);

  useEffect(() => {
    if (open) setPermanent(defaultPermanent);
  }, [open, defaultPermanent]);

  useEffect(() => {
    if (!open) return;
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape' && !loading) onCancel();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, loading, onCancel]);

  if (!open) return null;

  const isDanger = variant === 'danger' || (showPermanentOption && permanent);
  const Icon = isDanger ? Trash2 : variant === 'warning' ? AlertTriangle : Info;
  const iconWrap = isDanger
    ? 'bg-red-500/15 border-red-500/30 text-red-400'
    : variant === 'warning'
    ? 'bg-amber-500/15 border-amber-500/30 text-amber-300'
    : 'bg-sky-500/15 border-sky-500/30 text-sky-300';

  const resolvedConfirmLabel = showPermanentOption
    ? permanent
      ? 'Apagar permanentemente'
      : confirmLabel || 'Mover para a Lixeira'
    : confirmLabel || 'Confirmar';

  const modal = (
    <div
      className="fixed inset-0 z-[98] flex items-end sm:items-center justify-center bg-black/75 backdrop-blur-sm p-0 sm:p-4"
      onClick={() => !loading && onCancel()}
    >
      <div
        role="dialog"
        aria-modal="true"
        onClick={(e) => e.stopPropagation()}
        className="glass-card w-full max-w-md rounded-b-none sm:rounded-2xl p-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] space-y-4 shadow-2xl border border-white/[0.12]"
      >
        <div className="flex items-start gap-3">
          <div
            className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border ${iconWrap}`}
          >
            <Icon className="h-5 w-5" />
          </div>
          <div className="min-w-0 flex-1">
            <h3 className="text-sm font-semibold text-zinc-100 leading-snug">{title}</h3>
            {description && (
              <p className="mt-1 text-xs text-zinc-400 leading-relaxed">{description}</p>
            )}
          </div>
          <button
            type="button"
            disabled={loading}
            onClick={onCancel}
            className="rounded-lg p-1 text-zinc-400 hover:bg-white/[0.08] hover:text-zinc-100 shrink-0 disabled:opacity-40"
            aria-label="Fechar"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {details.length > 0 && (
          <div className="rounded-xl border border-white/[0.08] bg-white/[0.03] divide-y divide-white/[0.06] text-xs">
            {details.map((d, i) => (
              <div key={i} className="flex items-start justify-between gap-3 px-3 py-2">
                <span className="text-zinc-400 shrink-0">{d.label}</span>
                <span
                  className="font-mono text-[11px] text-zinc-100 text-right break-all min-w-0"
                  title={d.value}
                >
                  {d.value}
                </span>
              </div>
            ))}
          </div>
        )}

        {showPermanentOption && (
          <div className="space-y-2">
            <label className="flex items-start gap-2.5 rounded-xl border border-white/[0.08] bg-white/[0.03] px-3 py-2.5 text-xs cursor-pointer hover:bg-white/[0.05] transition">
              <input
                type="checkbox"
                checked={permanent}
                disabled={loading}
                onChange={(e) => setPermanent(e.target.checked)}
                className="mt-0.5 h-4 w-4 accent-red-500 shrink-0"
              />
              <span className="space-y-0.5">
                <strong className="block text-zinc-200">
                  Apagar permanentemente (pular Lixeira)
                </strong>
                <span className="block text-[11px] text-zinc-400">
                  {permanent
                    ? 'Atenção: não poderá ser recuperado depois.'
                    : trashDays
                    ? `Desmarcado: o item ficará na Lixeira por ${trashDays} dia(s) antes de ser apagado.`
                    : 'Desmarcado: o item será movido para a Lixeira.'}
                </span>
              </span>
            </label>
          </div>
        )}

        <div className="flex items-center justify-end gap-2 pt-1">
          <button
            type="button"
            disabled={loading}
            onClick={onCancel}
            className="btn-secondary text-xs px-3.5 py-2"
          >
            {cancelLabel}
          </button>
          <button
            type="button"
            disabled={loading}
            onClick={() => onConfirm({ permanent: showPermanentOption ? permanent : defaultPermanent })}
            className={`${
              isDanger ? 'btn-danger' : 'btn-primary'
            } text-xs px-3.5 py-2 inline-flex items-center gap-1.5 disabled:opacity-50`}
          >
            {loading && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            <span>{resolvedConfirmLabel}</span>
          </button>
        </div>
      </div>
    </div>
  );

  if (typeof document !== 'undefined') {
    return createPortal(modal, document.body);
  }
  return modal;
}
