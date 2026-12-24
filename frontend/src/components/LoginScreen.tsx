import { FormEvent, useState } from 'react';
import { Activity, Eye, EyeOff, Lock, Monitor, Moon, Sun, Terminal, User } from 'lucide-react';
import { api } from '../lib/api';
import type { ThemePreference } from '../lib/theme';
import type { AuthStatus } from '../lib/types';

interface Props {
  configured: boolean;
  themePref?: ThemePreference;
  onCycleTheme?: () => void;
  onSuccess: (status: AuthStatus) => void;
}

export function LoginScreen({ configured, themePref = 'system', onCycleTheme, onSuccess }: Props) {
  const [username, setUsername] = useState(configured ? '' : 'admin');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [showPass, setShowPass] = useState(false);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError('');

    if (!configured) {
      if (username.trim().length < 2) {
        setError('O usuário deve ter pelo menos 2 caracteres.');
        return;
      }
      if (password.length < 4) {
        setError('A senha deve ter pelo menos 4 caracteres.');
        return;
      }
      if (password !== confirm) {
        setError('As senhas não coincidem.');
        return;
      }
    }

    setLoading(true);
    try {
      const status = configured
        ? await api.login(username.trim(), password)
        : await api.setup(username.trim(), password);
      onSuccess(status);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Falha ao autenticar no Termux Deck.'
      );
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="relative min-h-screen flex items-center justify-center p-4">
      {onCycleTheme && (
        <button
          type="button"
          onClick={onCycleTheme}
          className="btn-secondary fixed top-4 right-4 z-20 py-1.5 px-3 text-xs"
          title="Alternar tema (Sistema / Claro / Escuro)"
        >
          {themePref === 'system' ? (
            <Monitor className="h-3.5 w-3.5" />
          ) : themePref === 'light' ? (
            <Sun className="h-3.5 w-3.5 text-amber-500" />
          ) : (
            <Moon className="h-3.5 w-3.5 text-sky-400" />
          )}
          <span className="hidden sm:inline">
            {themePref === 'system'
              ? 'Sistema'
              : themePref === 'light'
              ? 'Claro'
              : 'Escuro'}
          </span>
        </button>
      )}
      <div className="relative w-full max-w-md">
        <div className="pointer-events-none absolute -top-20 -left-16 h-56 w-56 rounded-full bg-emerald-500/15 blur-3xl" />
        <div className="pointer-events-none absolute -bottom-20 -right-16 h-56 w-56 rounded-full bg-sky-500/12 blur-3xl" />

        <div className="relative glass-card p-7 sm:p-8">
          <div className="flex flex-col items-center text-center">
            <div className="flex h-14 w-14 items-center justify-center rounded-2xl bg-gradient-to-br from-emerald-500/25 to-sky-500/15 border border-emerald-500/30 shadow-lg shadow-emerald-500/10">
              <Activity className="h-7 w-7 text-emerald-400" />
            </div>
            <h1 className="mt-4 text-xl font-semibold tracking-tight text-zinc-50">
              {configured ? 'Termux Deck' : 'Configurar Termux Deck'}
            </h1>
            <p className="mt-1 text-xs text-zinc-400">
              {configured
                ? 'Faça login para acessar o painel, arquivos e terminal do seu servidor Android.'
                : 'Crie o usuário e senha de administrador para proteger todo o servidor.'}
            </p>
          </div>

          <form onSubmit={handleSubmit} className="mt-6 space-y-4">
            <div>
              <label className="mb-1.5 block text-xs font-medium text-zinc-400">
                Usuário
              </label>
              <div className="relative">
                <User className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-zinc-500" />
                <input
                  type="text"
                  autoComplete="username"
                  autoFocus
                  className="input-dark pl-10"
                  placeholder="admin"
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                />
              </div>
            </div>

            <div>
              <label className="mb-1.5 block text-xs font-medium text-zinc-400">
                Senha
              </label>
              <div className="relative">
                <Lock className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-zinc-500" />
                <input
                  type={showPass ? 'text' : 'password'}
                  autoComplete={configured ? 'current-password' : 'new-password'}
                  className="input-dark pl-10 pr-10"
                  placeholder="••••••••"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                />
                <button
                  type="button"
                  onClick={() => setShowPass((v) => !v)}
                  className="absolute right-3 top-1/2 -translate-y-1/2 text-zinc-500 hover:text-zinc-300"
                  tabIndex={-1}
                >
                  {showPass ? (
                    <EyeOff className="h-4 w-4" />
                  ) : (
                    <Eye className="h-4 w-4" />
                  )}
                </button>
              </div>
            </div>

            {!configured && (
              <div>
                <label className="mb-1.5 block text-xs font-medium text-zinc-400">
                  Confirmar senha
                </label>
                <div className="relative">
                  <Lock className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-zinc-500" />
                  <input
                    type={showPass ? 'text' : 'password'}
                    autoComplete="new-password"
                    className="input-dark pl-10"
                    placeholder="••••••••"
                    value={confirm}
                    onChange={(e) => setConfirm(e.target.value)}
                  />
                </div>
              </div>
            )}

            {error && (
              <div className="rounded-xl bg-red-500/10 border border-red-500/25 px-3.5 py-2.5 text-xs text-red-300">
                {error}
              </div>
            )}

            <button
              type="submit"
              disabled={loading || !username.trim() || !password}
              className="btn-primary w-full py-2.5 text-sm font-semibold shadow-lg shadow-emerald-500/15"
            >
              {loading
                ? 'Validando...'
                : configured
                ? 'Entrar no Termux Deck'
                : 'Criar conta e entrar'}
            </button>
          </form>

          {configured && (
            <div className="mt-5 flex items-center gap-2 rounded-xl bg-white/[0.03] border border-white/[0.06] px-3.5 py-2.5 text-[11px] text-zinc-400">
              <Terminal className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
              <span>
                Esqueceu a senha? Rode{' '}
                <code className="font-mono text-emerald-300">deck-passwd</code>{' '}
                (ou <code className="font-mono text-zinc-300">s9-deck-passwd</code>) no terminal do Termux.
              </span>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
