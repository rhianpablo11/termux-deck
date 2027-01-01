import { useState } from 'react';
import { Check, Film, Lock, Play, X } from 'lucide-react';
import type { WatchHistoryItem } from '../lib/types';

interface ContinueWatchingStripProps {
  items: WatchHistoryItem[];
  title?: string;
  isVault?: boolean;
  getThumbUrl: (item: WatchHistoryItem) => string;
  onOpen: (item: WatchHistoryItem) => void;
  onMarkWatched: (item: WatchHistoryItem) => void;
  onRemove: (item: WatchHistoryItem) => void;
}

function fmtShortTime(sec: number): string {
  const s = Math.max(0, Math.floor(sec || 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`;
  return `${m}:${String(r).padStart(2, '0')}`;
}

export function ContinueWatchingStrip({
  items,
  title = 'Continuar assistindo',
  isVault = false,
  getThumbUrl,
  onOpen,
  onMarkWatched,
  onRemove,
}: ContinueWatchingStripProps) {
  const [failed, setFailed] = useState<Record<string, boolean>>({});

  if (!items.length) return null;

  return (
    <section
      className={`glass-card p-3.5 sm:p-4 space-y-2.5 ${
        isVault ? 'border-amber-500/25 bg-amber-500/[0.04]' : ''
      }`}
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          {isVault ? (
            <Lock className="h-4 w-4 shrink-0 text-amber-400" />
          ) : (
            <Play className="h-4 w-4 shrink-0 text-emerald-400 fill-current" />
          )}
          <h3 className="text-xs sm:text-sm font-semibold text-zinc-100 truncate">
            {title}
          </h3>
          <span className="rounded-full bg-white/[0.06] border border-white/[0.08] px-2 py-0.5 font-mono text-[10px] text-zinc-400">
            {items.length}
          </span>
        </div>
      </div>

      <div className="flex gap-2.5 overflow-x-auto pb-1 scrollbar-thin">
        {items.map((item) => {
          const pct = Math.min(100, Math.max(2, Number(item.percent || 0)));
          const barCls = isVault ? 'bg-amber-400' : 'bg-emerald-400';
          const thumbKey = `${item.path}:${item.modified || 0}`;
          const posLabel = fmtShortTime(item.position);
          const durLabel = item.duration > 0 ? fmtShortTime(item.duration) : '';

          return (
            <div
              key={item.path}
              className="group relative w-44 sm:w-52 shrink-0 rounded-xl border border-white/[0.08] bg-white/[0.03] overflow-hidden transition hover:border-white/[0.18]"
            >
              <button
                type="button"
                onClick={() => onOpen(item)}
                className="relative block aspect-video w-full overflow-hidden bg-[#0A0C12] text-left"
              >
                {!failed[thumbKey] ? (
                  <img
                    src={getThumbUrl(item)}
                    alt={item.name}
                    loading="lazy"
                    decoding="async"
                    onError={() =>
                      setFailed((prev) => ({ ...prev, [thumbKey]: true }))
                    }
                    className="h-full w-full object-cover transition duration-300 group-hover:scale-105"
                  />
                ) : (
                  <div className="flex h-full w-full items-center justify-center text-zinc-500">
                    <Film className="h-7 w-7" />
                  </div>
                )}

                <span className="pointer-events-none absolute inset-0 flex items-center justify-center bg-black/15 opacity-90 group-hover:bg-black/30 transition">
                  <span className="flex h-8 w-8 items-center justify-center rounded-full border border-white/25 bg-black/65 text-white backdrop-blur-sm">
                    <Play className="h-3.5 w-3.5 fill-current ml-0.5" />
                  </span>
                </span>

                <span className="preserve-dark pointer-events-none absolute bottom-2 right-1.5 rounded-md bg-black/75 px-1.5 py-0.5 font-mono text-[9.5px] text-white backdrop-blur-sm">
                  {durLabel ? `${posLabel} / ${durLabel}` : posLabel}
                </span>

                <div className="pointer-events-none absolute inset-x-0 bottom-0 h-1 bg-black/60">
                  <div className={`h-full ${barCls}`} style={{ width: `${pct}%` }} />
                </div>
              </button>

              <div className="absolute top-1.5 right-1.5 flex items-center gap-1 opacity-100 sm:opacity-0 sm:group-hover:opacity-100 sm:focus-within:opacity-100 transition">
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onMarkWatched(item);
                  }}
                  title="Marcar como visto"
                  aria-label="Marcar como visto"
                  className="preserve-dark flex h-6 w-6 items-center justify-center rounded-full border border-emerald-400/35 bg-black/70 text-emerald-300 hover:bg-emerald-500/30 backdrop-blur-sm"
                >
                  <Check className="h-3 w-3" />
                </button>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onRemove(item);
                  }}
                  title="Remover da lista"
                  aria-label="Remover da lista"
                  className="preserve-dark flex h-6 w-6 items-center justify-center rounded-full border border-white/20 bg-black/70 text-zinc-200 hover:bg-red-500/40 backdrop-blur-sm"
                >
                  <X className="h-3 w-3" />
                </button>
              </div>

              <button
                type="button"
                onClick={() => onOpen(item)}
                className="block w-full truncate px-2.5 py-2 text-left text-[11px] font-medium text-zinc-200 hover:text-emerald-300"
                title={item.name}
              >
                {item.name}
              </button>
            </div>
          );
        })}
      </div>
    </section>
  );
}
