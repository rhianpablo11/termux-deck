import { useCallback, useEffect, useRef, useState } from 'react';
import { FitAddon } from '@xterm/addon-fit';
import { Terminal as XTerm } from '@xterm/xterm';
import '@xterm/xterm/css/xterm.css';
import { Eraser, RefreshCw, Terminal as TerminalIcon } from 'lucide-react';

interface Props {
  onAuthRequired: () => void;
}

const QUICK_KEYS: { label: string; data: string }[] = [
  { label: 'Esc', data: '\x1b' },
  { label: 'Tab', data: '\t' },
  { label: 'Ctrl+C', data: '\x03' },
  { label: 'Ctrl+D', data: '\x04' },
  { label: 'Ctrl+L', data: '\x0c' },
  { label: '↑', data: '\x1b[A' },
  { label: '↓', data: '\x1b[B' },
  { label: '|', data: '|' },
  { label: '/', data: '/' },
];

export function TerminalView({ onAuthRequired }: Props) {
  const containerRef = useRef<HTMLDivElement>(null);
  const termRef = useRef<XTerm | null>(null);
  const fitRef = useRef<FitAddon | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const [status, setStatus] = useState<'connecting' | 'connected' | 'disconnected'>(
    'connecting'
  );
  const [sessionKey, setSessionKey] = useState(0);

  const sendInput = useCallback((data: string) => {
    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ type: 'input', data }));
      termRef.current?.focus();
    }
  }, []);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    setStatus('connecting');

    const term = new XTerm({
      cursorBlink: true,
      fontSize: 13,
      fontFamily:
        "'JetBrains Mono', ui-monospace, SFMono-Regular, Menlo, Consolas, monospace",
      theme: {
        background: '#06070B',
        foreground: '#e4e4e7',
        cursor: '#34d399',
        selectionBackground: 'rgba(16, 185, 129, 0.3)',
        black: '#18181b',
        red: '#f87171',
        green: '#34d399',
        yellow: '#fbbf24',
        blue: '#60a5fa',
        magenta: '#c084fc',
        cyan: '#22d3ee',
        white: '#e4e4e7',
      },
      scrollback: 3000,
    });

    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(container);
    fit.fit();

    termRef.current = term;
    fitRef.current = fit;

    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const wsUrl = `${proto}//${window.location.host}/api/terminal/ws?cols=${term.cols}&rows=${term.rows}`;
    const ws = new WebSocket(wsUrl);
    wsRef.current = ws;

    ws.onopen = () => {
      setStatus('connected');
      term.focus();
      ws.send(
        JSON.stringify({ type: 'resize', cols: term.cols, rows: term.rows })
      );
    };

    ws.onmessage = (ev) => {
      if (typeof ev.data === 'string') {
        term.write(ev.data);
      }
    };

    ws.onclose = (ev) => {
      setStatus('disconnected');
      if (ev.code === 4401) {
        term.writeln('\r\n\x1b[31m[Sessão expirada — faça login novamente]\x1b[0m');
        onAuthRequired();
      } else if (ev.code === 4429) {
        term.writeln('\r\n\x1b[33m[Limite de sessões simultâneas atingido]\x1b[0m');
      } else {
        term.writeln('\r\n\x1b[90m[Conexão encerrada]\x1b[0m');
      }
    };

    ws.onerror = () => {
      setStatus('disconnected');
    };

    const dataDisposable = term.onData((data) => {
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: 'input', data }));
      }
    });

    const resizeObserver = new ResizeObserver(() => {
      try {
        fit.fit();
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(
            JSON.stringify({ type: 'resize', cols: term.cols, rows: term.rows })
          );
        }
      } catch {
        // ignore layout glitch
      }
    });
    resizeObserver.observe(container);

    return () => {
      resizeObserver.disconnect();
      dataDisposable.dispose();
      if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
        ws.close();
      }
      wsRef.current = null;
      term.dispose();
      termRef.current = null;
      fitRef.current = null;
    };
  }, [sessionKey, onAuthRequired]);

  const statusColor =
    status === 'connected'
      ? 'bg-emerald-400 animate-pulse'
      : status === 'connecting'
      ? 'bg-amber-400 animate-ping'
      : 'bg-zinc-500';
  const statusText =
    status === 'connected'
      ? 'Conectado (Termux PTY)'
      : status === 'connecting'
      ? 'Conectando...'
      : 'Desconectado';

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-emerald-500/10 border border-emerald-500/20">
            <TerminalIcon className="h-4 w-4 text-emerald-400" />
          </div>
          <div>
            <h2 className="text-base font-semibold text-zinc-100">
              Terminal Interativo
            </h2>
            <p className="flex items-center gap-1.5 text-[11px] text-zinc-400">
              <span className={`h-2 w-2 rounded-full ${statusColor}`} />
              {statusText}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => termRef.current?.clear()}
            className="btn-secondary py-1.5 px-3 text-xs"
          >
            <Eraser className="h-3.5 w-3.5" />
            Limpar
          </button>
          <button
            type="button"
            onClick={() => setSessionKey((k) => k + 1)}
            className="btn-primary py-1.5 px-3 text-xs"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            {status === 'connected' ? 'Reiniciar' : 'Reconectar'}
          </button>
        </div>
      </div>

      {/* Teclas rápidas para mobile/touch */}
      <div className="flex flex-wrap gap-1.5">
        {QUICK_KEYS.map((k) => (
          <button
            key={k.label}
            type="button"
            onClick={() => sendInput(k.data)}
            className="rounded-lg border border-white/[0.08] bg-white/[0.04] px-2.5 py-1 font-mono text-[11px] text-zinc-300 transition hover:bg-white/[0.1] active:scale-95"
          >
            {k.label}
          </button>
        ))}
      </div>

      <div className="preserve-dark overflow-hidden rounded-2xl border border-white/[0.08] bg-[#06070B] p-2 shadow-2xl shadow-black/40">
        <div
          ref={containerRef}
          className="h-[calc(100vh-290px)] min-h-[380px] w-full"
        />
      </div>
    </div>
  );
}
