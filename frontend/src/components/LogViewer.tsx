import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDownToLine,
  Check,
  Copy,
  Search,
  Trash2,
} from 'lucide-react';
import { api, ApiError } from '../lib/api';

interface Props {
  sourceId: string;
  heightClass?: string;
  onAuthRequired?: () => void;
}

export function LogViewer({ sourceId, heightClass = 'h-[420px]', onAuthRequired }: Props) {
  const [lines, setLines] = useState<string[]>([]);
  const [connected, setConnected] = useState(false);
  const [search, setSearch] = useState('');
  const [autoScroll, setAutoScroll] = useState(true);
  const [copied, setCopied] = useState(false);
  const [clearing, setClearing] = useState(false);
  const endRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setLines([]);
    setConnected(false);

    const es = new EventSource(
      `/api/logs/${encodeURIComponent(sourceId)}/stream?lines=250`
    );

    es.onopen = () => setConnected(true);
    es.onerror = () => setConnected(false);

    es.onmessage = (event) => {
      try {
        const msg = JSON.parse(event.data);
        if (msg.type === 'init') {
          setLines(Array.isArray(msg.lines) ? msg.lines : []);
        } else if (msg.type === 'reset') {
          setLines([]);
        } else if (msg.type === 'lines' && Array.isArray(msg.lines)) {
          setLines((prev) => {
            const next = [...prev, ...msg.lines];
            return next.length > 2000 ? next.slice(next.length - 2000) : next;
          });
        }
      } catch {
        // ignore malformed chunk
      }
    };

    return () => {
      es.close();
    };
  }, [sourceId]);

  const filteredLines = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return lines;
    return lines.filter((l) => l.toLowerCase().includes(q));
  }, [lines, search]);

  useEffect(() => {
    if (autoScroll) {
      endRef.current?.scrollIntoView({ behavior: 'auto' });
    }
  }, [filteredLines, autoScroll]);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(filteredLines.join('\n'));
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // clipboard unavailable
    }
  };

  const handleClear = async () => {
    setClearing(true);
    try {
      await api.clearLogs(sourceId);
      setLines([]);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401 && onAuthRequired) {
        onAuthRequired();
      }
    } finally {
      setClearing(false);
    }
  };

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative flex-1 min-w-[180px]">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-zinc-500" />
          <input
            className="input-dark pl-9 py-2 text-xs"
            placeholder="Filtrar logs..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>

        <button
          type="button"
          onClick={() => setAutoScroll((v) => !v)}
          className={`btn-secondary py-2 text-xs ${
            autoScroll ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300' : ''
          }`}
          title="Auto-scroll"
        >
          <ArrowDownToLine className="h-3.5 w-3.5" />
          <span className="hidden sm:inline">Auto-scroll</span>
        </button>

        <button
          type="button"
          onClick={handleCopy}
          className="btn-secondary py-2 text-xs"
          title="Copiar logs"
        >
          {copied ? (
            <Check className="h-3.5 w-3.5 text-emerald-400" />
          ) : (
            <Copy className="h-3.5 w-3.5" />
          )}
          <span className="hidden sm:inline">{copied ? 'Copiado' : 'Copiar'}</span>
        </button>

        <button
          type="button"
          onClick={handleClear}
          disabled={clearing}
          className="btn-danger py-2 text-xs"
          title="Limpar log"
        >
          <Trash2 className="h-3.5 w-3.5" />
          <span className="hidden sm:inline">Limpar</span>
        </button>
      </div>

      <div
        className={`preserve-dark relative overflow-hidden rounded-2xl border border-white/[0.08] bg-[#06070B] ${heightClass} flex flex-col`}
      >
        <div className="flex items-center justify-between border-b border-white/[0.06] bg-white/[0.02] px-4 py-2 text-[11px] text-zinc-400">
          <div className="flex items-center gap-2 font-mono">
            <span
              className={`h-2 w-2 rounded-full ${
                connected ? 'bg-emerald-400 animate-pulse' : 'bg-zinc-500'
              }`}
            />
            <span>{sourceId}.log</span>
          </div>
          <span>
            {connected ? 'Ao vivo (SSE)' : 'Conectando...'} · {filteredLines.length} linhas
          </span>
        </div>

        <div className="flex-1 overflow-y-auto p-4 font-mono text-[12px] leading-relaxed text-zinc-300 select-text">
          {filteredLines.length === 0 ? (
            <div className="flex h-full items-center justify-center text-zinc-500 text-xs">
              {search.trim()
                ? 'Nenhuma linha encontrada para este filtro.'
                : 'Aguardando saídas de log...'}
            </div>
          ) : (
            filteredLines.map((line, i) => {
              const isErr = /error|exception|traceback|failed|erro/i.test(line);
              const isDeck = line.includes('[s9-deck');
              return (
                <div
                  key={`${i}-${line.slice(0, 12)}`}
                  className={`whitespace-pre-wrap break-all ${
                    isErr
                      ? 'text-red-300'
                      : isDeck
                      ? 'text-emerald-300/90'
                      : 'text-zinc-300'
                  }`}
                >
                  {line}
                </div>
              );
            })
          )}
          <div ref={endRef} />
        </div>
      </div>
    </div>
  );
}
