import { Terminal, X } from 'lucide-react';
import { LogViewer } from './LogViewer';

interface Props {
  sourceId: string | null;
  sourceName?: string;
  onClose: () => void;
  onAuthRequired?: () => void;
}

export function LogDrawer({ sourceId, sourceName, onClose, onAuthRequired }: Props) {
  if (!sourceId) return null;

  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-black/65 backdrop-blur-sm">
      <div className="absolute inset-0" onClick={onClose} />
      <div className="relative flex h-full w-full max-w-3xl flex-col bg-[#0D1017]/95 backdrop-blur-xl border-l border-white/[0.08] p-5 shadow-2xl">
        <div className="mb-4 flex items-center justify-between border-b border-white/[0.08] pb-3">
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-emerald-500/10 border border-emerald-500/20">
              <Terminal className="h-4 w-4 text-emerald-400" />
            </div>
            <div>
              <h3 className="text-sm font-semibold text-zinc-100">
                Logs — {sourceName || sourceId}
              </h3>
              <p className="text-[11px] text-zinc-400 font-mono">
                ~/.s9-deck/logs/{sourceId}.log
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-zinc-400 hover:bg-white/[0.08] hover:text-zinc-100"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="flex-1 min-h-0">
          <LogViewer
            sourceId={sourceId}
            heightClass="h-[calc(100vh-175px)]"
            onAuthRequired={onAuthRequired}
          />
        </div>
      </div>
    </div>
  );
}
