import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  CornerLeftUp,
  FolderOpen,
  Loader2,
} from 'lucide-react';
import { api } from '../lib/api';
import type { FileBookmark } from '../lib/types';

interface MoveDestPickerProps {
  value: string;
  onChange: (next: string) => void;
  bookmarks: FileBookmark[];
  appendFilename?: string;
  placeholder?: string;
  autoFocus?: boolean;
}

function parentOf(raw: string): string {
  const clean = raw.replace(/\/+$/, '');
  const idx = clean.lastIndexOf('/');
  if (idx <= 0) return '/';
  return clean.slice(0, idx);
}

/**
 * Seletor inteligente de pasta de destino para modais de Mover/Renomear:
 * - Autocomplete ao vivo (api.suggestDirs)
 * - Atalhos rápidos (inclui Músicas automaticamente)
 * - Mini-navegador interativo de subpastas com botão ↑ Subir
 * - Selo visual confirmando se a pasta existe (evita erro de digitação como 'musica' vs 'musicas')
 */
export function MoveDestPicker({
  value,
  onChange,
  bookmarks,
  appendFilename,
  placeholder = '/caminho/da/pasta-destino',
  autoFocus = false,
}: MoveDestPickerProps) {
  const [focused, setFocused] = useState(false);
  const [suggestions, setSuggestions] = useState<string[]>([]);
  const [subDirs, setSubDirs] = useState<{ name: string; path: string }[]>([]);
  const [browseParent, setBrowseParent] = useState<string | null>(null);
  const [browseLabel, setBrowseLabel] = useState('');
  const [existsState, setExistsState] = useState<'checking' | 'ok' | 'missing' | 'idle'>('idle');
  const dirCacheRef = useRef(
    new Map<string, { parent: string | null; dirs: { name: string; path: string }[] }>()
  );

  // Target directory (when renaming/moving a single file, inspect parent folder of typed path)
  const targetDir = useMemo(() => {
    const trimmed = value.trim();
    if (!trimmed) return '';
    if (appendFilename) {
      const clean = trimmed.replace(/\/+$/, '');
      if (clean.endsWith(`/${appendFilename}`)) {
        return clean.slice(0, clean.length - appendFilename.length - 1) || '/';
      }
      return parentOf(clean);
    }
    return trimmed.replace(/\/+$/, '') || '/';
  }, [value, appendFilename]);

  const applyDir = (dirPath: string) => {
    const clean = dirPath.replace(/\/+$/, '') || '/';
    if (appendFilename) {
      onChange(`${clean}/${appendFilename}`);
    } else {
      onChange(clean);
    }
  };

  // Build quick shortcuts including Músicas even if bookmark list omits it
  const shortcuts = useMemo(() => {
    const list = [...bookmarks];
    const hasMusic = list.some((b) => b.label.toLowerCase().includes('músic') || b.label.toLowerCase().includes('music'));
    if (!hasMusic) {
      const mediaBm = list.find((b) => b.label.toLowerCase().includes('mídia') || b.label.toLowerCase().includes('media'));
      const dlBm = list.find((b) => b.label.toLowerCase() === 'downloads');
      if (mediaBm) {
        list.push({ label: 'Músicas', path: `${mediaBm.path.replace(/\/+$/, '')}/musicas` });
      } else if (dlBm) {
        list.push({ label: 'Músicas', path: `${dlBm.path.replace(/\/+$/, '')}/media/musicas` });
      }
    }
    return list;
  }, [bookmarks]);

  // Autocomplete suggestions via api.suggestDirs
  useEffect(() => {
    const q = appendFilename ? targetDir : value.trim();
    if (!q) {
      setSuggestions([]);
      return;
    }
    const t = window.setTimeout(() => {
      api
        .suggestDirs(q, 8)
        .then((res) => setSuggestions(res || []))
        .catch(() => setSuggestions([]));
    }, 170);
    return () => window.clearTimeout(t);
  }, [value, targetDir, appendFilename]);

  // Live check whether target directory exists + list its subfolders
  useEffect(() => {
    if (!targetDir) {
      setExistsState('idle');
      setSubDirs([]);
      setBrowseParent(null);
      setBrowseLabel('');
      return;
    }
    let cancelled = false;
    setExistsState('checking');
    const t = window.setTimeout(async () => {
      const cached = dirCacheRef.current.get(targetDir);
      if (cached) {
        if (!cancelled) {
          setSubDirs(cached.dirs);
          setBrowseParent(cached.parent);
          setBrowseLabel(targetDir.split('/').filter(Boolean).pop() || '/');
          setExistsState('ok');
        }
        return;
      }
      try {
        const res = await api.listFiles(targetDir);
        const dirs = res.entries
          .filter((e) => e.is_dir)
          .map((e) => ({ name: e.name, path: e.path }));
        dirCacheRef.current.set(targetDir, { parent: res.parent, dirs });
        if (!cancelled) {
          setSubDirs(dirs);
          setBrowseParent(res.parent);
          setBrowseLabel(res.path.split('/').filter(Boolean).pop() || '/');
          setExistsState('ok');
        }
      } catch {
        if (!cancelled) {
          setExistsState('missing');
          // Try listing parent so user can still browse neighboring folders easily
          const pDir = parentOf(targetDir);
          if (pDir && pDir !== targetDir) {
            try {
              const pRes = await api.listFiles(pDir);
              const dirs = pRes.entries
                .filter((e) => e.is_dir)
                .map((e) => ({ name: e.name, path: e.path }));
              if (!cancelled) {
                setSubDirs(dirs);
                setBrowseParent(pRes.parent);
                setBrowseLabel(pRes.path.split('/').filter(Boolean).pop() || '/');
              }
            } catch {
              if (!cancelled) {
                setSubDirs([]);
                setBrowseParent(null);
              }
            }
          }
        }
      }
    }, 220);
    return () => {
      cancelled = true;
      window.clearTimeout(t);
    };
  }, [targetDir]);

  const showDropdown = focused && suggestions.length > 0;

  return (
    <div className="space-y-2.5">
      {/* Path input with live autocomplete dropdown */}
      <div className="relative">
        <FolderOpen className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-amber-400" />
        <input
          autoFocus={autoFocus}
          className="input-dark pl-9 font-mono text-base sm:text-xs"
          value={value}
          onFocus={() => setFocused(true)}
          onBlur={() => window.setTimeout(() => setFocused(false), 180)}
          onChange={(e) => onChange(e.target.value)}
          placeholder={placeholder}
        />
        {showDropdown && (
          <div className="absolute left-0 right-0 top-full z-40 mt-1 max-h-48 overflow-y-auto overscroll-contain rounded-xl border border-white/[0.14] bg-[#0D1119] shadow-2xl">
            {suggestions.map((sug) => (
              <button
                key={sug}
                type="button"
                onMouseDown={(ev) => {
                  ev.preventDefault();
                  applyDir(sug);
                  setFocused(false);
                }}
                className="flex w-full items-center gap-2 px-3 py-2 text-left font-mono text-[11px] text-zinc-200 hover:bg-white/[0.08] active:bg-white/[0.12] transition"
              >
                <FolderOpen className="h-3.5 w-3.5 shrink-0 text-amber-400" />
                <span className="truncate">{sug}</span>
              </button>
            ))}
          </div>
        )}
      </div>

      {/* Existence status badge */}
      {existsState !== 'idle' && (
        <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
          {existsState === 'checking' && (
            <span className="inline-flex items-center gap-1 text-zinc-400">
              <Loader2 className="h-3 w-3 animate-spin" /> Verificando pasta...
            </span>
          )}
          {existsState === 'ok' && (
            <span className="inline-flex items-center gap-1 text-emerald-400 font-medium">
              <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
              Pasta existente: <code className="font-mono">{targetDir.split('/').filter(Boolean).pop() || '/'}</code>
            </span>
          )}
          {existsState === 'missing' && (
            <span className="inline-flex items-center gap-1 text-amber-400 font-medium">
              <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
              Pasta não encontrada — confira o nome ou escolha abaixo
            </span>
          )}
        </div>
      )}

      {/* Quick shortcut pills */}
      {shortcuts.length > 0 && (
        <div className="flex flex-nowrap overflow-x-auto no-scrollbar sm:flex-wrap gap-1.5 pb-0.5">
          {shortcuts.map((bm) => {
            const active = targetDir === bm.path.replace(/\/+$/, '');
            return (
              <button
                key={bm.path}
                type="button"
                onClick={() => applyDir(bm.path)}
                className={`shrink-0 min-h-[34px] sm:min-h-0 rounded-lg border px-2.5 py-1 text-[11px] font-medium transition select-none active:scale-95 ${
                  active
                    ? 'border-emerald-500/45 bg-emerald-500/15 text-emerald-300'
                    : 'border-white/[0.08] bg-white/[0.04] text-zinc-300 hover:bg-white/[0.09]'
                }`}
              >
                {bm.label}
              </button>
            );
          })}
        </div>
      )}

      {/* Interactive subfolder browser */}
      {(browseParent || subDirs.length > 0) && (
        <div className="rounded-xl border border-white/[0.08] bg-white/[0.03] p-2 space-y-1.5">
          <div className="flex items-center justify-between gap-2 text-[10.5px] text-zinc-400">
            <span className="truncate font-mono">
              Subpastas de <strong className="text-zinc-200">{browseLabel || '/'}</strong>
            </span>
            {browseParent && (
              <button
                type="button"
                onClick={() => applyDir(browseParent)}
                className="shrink-0 inline-flex items-center gap-1 rounded-md border border-white/[0.08] bg-white/[0.04] px-2 py-0.5 text-[10px] text-zinc-300 hover:bg-white/[0.09] select-none"
              >
                <CornerLeftUp className="h-3 w-3" /> Subir
              </button>
            )}
          </div>
          {subDirs.length > 0 ? (
            <div className="flex flex-wrap gap-1.5 max-h-28 overflow-y-auto overscroll-contain">
              {subDirs.map((sd) => (
                <button
                  key={sd.path}
                  type="button"
                  onClick={() => applyDir(sd.path)}
                  className="inline-flex items-center gap-1 rounded-lg border border-white/[0.08] bg-white/[0.04] px-2.5 py-1 text-[11px] text-zinc-200 hover:border-amber-400/40 hover:bg-amber-500/10 transition select-none active:scale-95"
                >
                  <FolderOpen className="h-3 w-3 shrink-0 text-amber-400" />
                  <span className="truncate max-w-[180px]">{sd.name}</span>
                </button>
              ))}
            </div>
          ) : (
            <div className="text-[10.5px] text-zinc-500 px-1">Sem subpastas aqui.</div>
          )}
        </div>
      )}
    </div>
  );
}
