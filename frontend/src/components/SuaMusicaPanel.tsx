import { useState, type FormEvent } from 'react';
import { Check, Disc3, Loader2, Search } from 'lucide-react';
import { api } from '../lib/api';
import type { SuaMusicaCandidate } from '../lib/types';

interface SuaMusicaPanelProps {
  filePath: string;
  initialQuery: string;
  onApplied?: () => void;
  onNotify?: (type: 'ok' | 'err', text: string) => void;
}

export function SuaMusicaPanel({
  filePath,
  initialQuery,
  onApplied,
  onNotify,
}: SuaMusicaPanelProps) {
  const [query, setQuery] = useState(initialQuery);
  const [results, setResults] = useState<SuaMusicaCandidate[]>([]);
  const [searching, setSearching] = useState(false);
  const [applyingIdx, setApplyingIdx] = useState<number | null>(null);
  const [saveFolderCover, setSaveFolderCover] = useState(true);
  const [writeId3, setWriteId3] = useState(true);
  const [msg, setMsg] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  const handleSearch = async (e: FormEvent) => {
    e.preventDefault();
    const q = query.trim();
    if (q.length < 2) return;
    setSearching(true);
    setMsg(null);
    try {
      const res = await api.searchSuaMusica(q, 8);
      setResults(res.items || []);
      if (!res.items?.length) {
        setMsg({ type: 'err', text: 'Nenhum álbum encontrado no Sua Música para este termo.' });
      }
    } catch (err) {
      setMsg({
        type: 'err',
        text: err instanceof Error ? err.message : 'Falha ao consultar o Sua Música.',
      });
    } finally {
      setSearching(false);
    }
  };

  const handleApply = async (cand: SuaMusicaCandidate, idx: number) => {
    setApplyingIdx(idx);
    setMsg(null);
    try {
      const res = await api.applySuaMusica({
        path: filePath,
        artist: cand.artist,
        album: cand.album || cand.title,
        genre: cand.genre,
        cover_url: cand.cover_url,
        save_folder_cover: saveFolderCover,
        write_id3: writeId3,
      });
      const parts: string[] = [];
      if (res.folder_cover_saved) parts.push('capa.jpg salva na pasta');
      if (res.id3_written) parts.push('tags ID3v2.3 gravadas');
      const text = parts.length
        ? `Pronto: ${parts.join(' e ')}.`
        : 'Aplicado (sem alteração no arquivo).';
      setMsg({ type: 'ok', text });
      onNotify?.('ok', text);
      onApplied?.();
    } catch (err) {
      const text = err instanceof Error ? err.message : 'Erro ao aplicar metadados.';
      setMsg({ type: 'err', text });
      onNotify?.('err', text);
    } finally {
      setApplyingIdx(null);
    }
  };

  return (
    <div className="space-y-3 text-xs">
      <div className="flex items-center gap-2">
        <Disc3 className="h-4 w-4 text-sky-400" />
        <span className="font-semibold text-zinc-100">Buscar capa e tags (Sua Música)</span>
      </div>

      <form onSubmit={handleSearch} className="flex gap-2">
        <div className="relative flex-1 min-w-0">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-zinc-500" />
          <input
            type="text"
            className="input-dark pl-8 py-1.5 text-xs"
            placeholder="Artista ou nome do CD..."
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </div>
        <button
          type="submit"
          disabled={searching || query.trim().length < 2}
          className="btn-primary py-1.5 px-3 text-xs shrink-0"
        >
          {searching ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : 'Buscar'}
        </button>
      </form>

      <div className="flex flex-wrap gap-3 text-[11px] text-zinc-300">
        <label className="inline-flex items-center gap-1.5 cursor-pointer">
          <input
            type="checkbox"
            checked={saveFolderCover}
            onChange={(e) => setSaveFolderCover(e.target.checked)}
            className="accent-emerald-500"
          />
          <span>Salvar <code className="font-mono">capa.jpg</code> na pasta</span>
        </label>
        <label className="inline-flex items-center gap-1.5 cursor-pointer">
          <input
            type="checkbox"
            checked={writeId3}
            onChange={(e) => setWriteId3(e.target.checked)}
            className="accent-emerald-500"
          />
          <span>Gravar tags ID3v2.3 + capa no MP3</span>
        </label>
      </div>

      {msg && (
        <div
          className={`rounded-xl border px-3 py-2 text-[11px] ${
            msg.type === 'ok'
              ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300'
              : 'border-red-500/30 bg-red-500/10 text-red-300'
          }`}
        >
          {msg.text}
        </div>
      )}

      {results.length > 0 && (
        <div className="max-h-56 overflow-y-auto space-y-1.5 pr-1">
          {results.map((c, idx) => (
            <div
              key={`${c.album_url || c.title}-${idx}`}
              className="flex items-center gap-2.5 rounded-xl border border-white/[0.08] bg-white/[0.03] p-2 hover:bg-white/[0.06] transition"
            >
              <img
                src={c.cover_url}
                alt={c.title}
                className="h-11 w-11 shrink-0 rounded-lg object-cover border border-white/10 bg-[#0A0C12]"
              />
              <div className="min-w-0 flex-1">
                <div className="truncate font-medium text-zinc-100">{c.title}</div>
                <div className="truncate text-[10.5px] text-zinc-400">
                  {c.artist || 'Artista desconhecido'}
                  {c.genre ? ` · ${c.genre}` : ''}
                </div>
              </div>
              <button
                type="button"
                disabled={applyingIdx !== null || (!saveFolderCover && !writeId3)}
                onClick={() => handleApply(c, idx)}
                className="btn-secondary py-1 px-2.5 text-[11px] shrink-0 text-emerald-300 border-emerald-500/35"
              >
                {applyingIdx === idx ? (
                  <Loader2 className="h-3 w-3 animate-spin" />
                ) : (
                  <Check className="h-3 w-3" />
                )}
                Aplicar
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
