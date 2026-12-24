import { useEffect, useState } from 'react';
import { LogViewer } from '../components/LogViewer';
import { api } from '../lib/api';
import type { LogSource } from '../lib/types';

interface Props {
  initialSource?: string;
  onAuthRequired?: () => void;
}

export function LogsView({ initialSource = 's9-deck', onAuthRequired }: Props) {
  const [sources, setSources] = useState<LogSource[]>([
    { id: 's9-deck', name: 'Termux Deck (Painel)' },
  ]);
  const [selected, setSelected] = useState(initialSource);

  useEffect(() => {
    api
      .getLogSources()
      .then((list) => {
        if (list.length > 0) {
          setSources(list);
          if (!list.some((s) => s.id === selected)) {
            setSelected(list[0].id);
          }
        }
      })
      .catch(() => {});
  }, []);

  return (
    <div className="space-y-4">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold text-zinc-100">Logs em Tempo Real</h2>
          <p className="text-xs text-zinc-400">
            Streaming ao vivo via SSE direto de <span className="font-mono">~/.s9-deck/logs/</span>
          </p>
        </div>

        <div className="flex flex-wrap gap-1.5">
          {sources.map((src) => (
            <button
              key={src.id}
              type="button"
              onClick={() => setSelected(src.id)}
              className={`rounded-xl border px-3 py-1.5 text-xs font-medium transition ${
                selected === src.id
                  ? 'bg-emerald-500/15 border-emerald-500/35 text-emerald-300'
                  : 'bg-white/[0.04] border-white/[0.08] text-zinc-400 hover:text-zinc-200'
              }`}
            >
              {src.name}
            </button>
          ))}
        </div>
      </div>

      <LogViewer
        sourceId={selected}
        heightClass="h-[calc(100vh-270px)] min-h-[360px]"
        onAuthRequired={onAuthRequired}
      />
    </div>
  );
}
