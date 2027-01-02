import { useState } from 'react';
import { ChevronRight, Music, Pause, Play, X } from 'lucide-react';
import { useAudioPlayer } from '../lib/audioPlayerContext';

export function MiniAudioPlayer({ onOpenMusic }: { onOpenMusic: () => void }) {
  const {
    currentTrack,
    meta,
    coverUrl,
    playing,
    currentTime,
    duration,
    togglePlay,
    next,
    stopAndClose,
  } = useAudioPlayer();
  const [failedCover, setFailedCover] = useState<string | null>(null);

  if (!currentTrack) return null;

  const pct = duration > 0 ? Math.min(100, (currentTime / duration) * 100) : 0;
  const title = meta?.title?.trim() || currentTrack.title;
  const artist = meta?.artist?.trim() || 'Termux Deck';
  const showCover = coverUrl && failedCover !== coverUrl;

  return (
    <div className="fixed bottom-[calc(4.5rem+env(safe-area-inset-bottom,0px))] inset-x-3 md:left-auto md:right-5 md:bottom-5 md:w-[390px] z-[39]">
      <div className="glass-card relative overflow-hidden rounded-2xl border border-white/[0.14] shadow-2xl">
        {/* Live progress bar on top edge */}
        <div className="h-[2.5px] w-full bg-white/[0.08]">
          <div
            className="h-full bg-emerald-400 transition-[width] duration-200"
            style={{ width: `${pct}%` }}
          />
        </div>

        <div className="flex items-center gap-2.5 p-2.5">
          <button
            type="button"
            onClick={onOpenMusic}
            className="flex flex-1 min-w-0 items-center gap-2.5 text-left select-none active:opacity-80"
          >
            {showCover ? (
              <img
                src={coverUrl}
                alt={title}
                onError={() => setFailedCover(coverUrl)}
                className="h-11 w-11 shrink-0 rounded-xl object-cover border border-white/15 bg-[#0A0C12]"
              />
            ) : (
              <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-emerald-500/30 bg-emerald-500/15 text-emerald-300">
                <Music className="h-4 w-4" />
              </div>
            )}
            <div className="min-w-0 flex-1">
              <div className="truncate text-xs font-semibold text-zinc-100">{title}</div>
              <div className="truncate text-[10.5px] text-zinc-400">{artist}</div>
            </div>
          </button>

          <div className="flex items-center gap-1 shrink-0">
            <button
              type="button"
              onClick={togglePlay}
              className="flex h-10 w-10 items-center justify-center rounded-full bg-emerald-500 hover:bg-emerald-400 active:scale-95 transition select-none"
              style={{ color: 'rgb(var(--accent-on-primary))' }}
              aria-label={playing ? 'Pausar' : 'Reproduzir'}
            >
              {playing ? <Pause className="h-4 w-4" /> : <Play className="h-4 w-4 ml-0.5" />}
            </button>
            <button
              type="button"
              onClick={next}
              className="flex h-9 w-9 items-center justify-center rounded-xl text-zinc-300 hover:bg-white/[0.08] active:scale-95 transition select-none"
              aria-label="Próxima faixa"
            >
              <ChevronRight className="h-4.5 w-4.5" />
            </button>
            <button
              type="button"
              onClick={stopAndClose}
              className="flex h-9 w-9 items-center justify-center rounded-xl text-zinc-400 hover:bg-white/[0.08] hover:text-zinc-100 active:scale-95 transition select-none"
              aria-label="Fechar player"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
