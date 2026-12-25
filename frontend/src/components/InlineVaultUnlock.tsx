import { FormEvent, useState } from 'react';
import { Loader2, Lock, LockOpen } from 'lucide-react';
import { api } from '../lib/api';
import type { VaultStatus } from '../lib/types';

interface Props {
  configured: boolean;
  onUnlocked: (status: VaultStatus) => void;
  onOpenVaultTab?: () => void;
  message?: string;
  compact?: boolean;
}

export function InlineVaultUnlock({
  configured,
  onUnlocked,
  onOpenVaultTab,
  message = 'Cofre trancado. Digite a senha para destrancar sem sair desta tela:',
  compact = false,
}: Props) {
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');

  if (!configured) {
    return (
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 py-2.5 text-xs text-amber-200">
        <span className="inline-flex items-center gap-2">
          <Lock className="h-4 w-4 shrink-0 text-amber-400" />
          <span>O Cofre Seguro ainda não foi configurado. Defina uma senha primeiro.</span>
        </span>
        {onOpenVaultTab && (
          <button
            type="button"
            onClick={onOpenVaultTab}
            className="rounded-lg border border-amber-400/40 bg-amber-500/20 px-2.5 py-1 text-[11px] font-medium text-amber-100 hover:bg-amber-500/30"
          >
            Configurar Cofre
          </button>
        )}
      </div>
    );
  }

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!password) return;
    setBusy(true);
    setErr('');
    try {
      const st = await api.vaultUnlock(password);
      setPassword('');
      onUnlocked(st);
    } catch (error) {
      setErr(error instanceof Error ? error.message : 'Senha do Cofre incorreta.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <form
      onSubmit={handleSubmit}
      className={`rounded-xl border border-amber-500/30 bg-amber-500/10 ${
        compact ? 'px-3 py-2 space-y-2' : 'p-3 space-y-2.5'
      }`}
    >
      <div className="flex items-center justify-between gap-2 text-xs text-amber-200">
        <span className="inline-flex items-center gap-1.5 min-w-0">
          <Lock className="h-3.5 w-3.5 shrink-0 text-amber-400" />
          <span className={compact ? 'truncate' : ''}>{message}</span>
        </span>
        {onOpenVaultTab && (
          <button
            type="button"
            onClick={onOpenVaultTab}
            className="shrink-0 text-[11px] text-amber-200/80 underline-offset-2 hover:text-amber-100 hover:underline"
          >
            Abrir aba Cofre
          </button>
        )}
      </div>
      <div className="flex flex-col sm:flex-row gap-2">
        <input
          type="password"
          autoComplete="off"
          placeholder="Senha do Cofre"
          value={password}
          onChange={(e) => {
            setPassword(e.target.value);
            if (err) setErr('');
          }}
          className="input-dark flex-1 py-1.5 text-xs"
        />
        <button
          type="submit"
          disabled={busy || !password}
          className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-amber-400/40 bg-amber-500/25 px-3.5 py-1.5 text-xs font-medium text-amber-100 transition hover:bg-amber-500/35 disabled:opacity-50 shrink-0"
        >
          {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <LockOpen className="h-3.5 w-3.5" />}
          <span>Destrancar</span>
        </button>
      </div>
      {err && <div className="text-[11px] text-red-300">{err}</div>}
    </form>
  );
}
