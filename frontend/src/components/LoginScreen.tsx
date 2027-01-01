import { FormEvent, useState } from 'react';
import {
  Cpu,
  Eye,
  EyeOff,
  Glasses,
  Lock,
  Monitor,
  Moon,
  Server,
  ShieldCheck,
  Sparkles,
  Sun,
  Terminal,
  User,
} from 'lucide-react';
import { DeckLogo } from './DeckLogo';
import { api } from '../lib/api';
import type { ThemePreference } from '../lib/theme';
import type { AuthStatus } from '../lib/types';

interface Props {
  configured: boolean;
  setupCodeRequired?: boolean;
  appVersion?: string;
  themePref?: ThemePreference;
  onCycleTheme?: () => void;
  onSuccess: (status: AuthStatus) => void;
}

const FEATURES = [
  {
    icon: Server,
    color: 'text-sky-400 bg-sky-500/12 border-sky-500/20',
    title: 'Serviços & Telemetria',
    desc: '/proc real, SSH protegido, FTP, Transmission e Jellyfin sob demanda.',
  },
  {
    icon: Glasses,
    color: 'text-emerald-400 bg-emerald-500/12 border-emerald-500/20',
    title: 'Player Próprio + VR',
    desc: 'Streaming HTTP 206, legendas sincronizadas e modo VR 180°/360°.',
  },
  {
    icon: ShieldCheck,
    color: 'text-amber-400 bg-amber-500/12 border-amber-500/20',
    title: 'Cofre AES-256-GCM',
    desc: 'Sessão isolada por dispositivo, auto-trava e modo furtivo.',
  },
  {
    icon: Sparkles,
    color: 'text-violet-400 bg-violet-500/12 border-violet-500/20',
    title: 'IA & Worker PC',
    desc: 'Upscaling neural multimodelo no celular ou GPU auxiliar zero-rastro.',
  },
];

export function LoginScreen({
  configured,
  setupCodeRequired = false,
  appVersion = '1.6.0',
  themePref = 'system',
  onCycleTheme,
  onSuccess,
}: Props) {
  const [username, setUsername] = useState(configured ? '' : 'admin');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [setupCode, setSetupCode] = useState('');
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
        : await api.setup(username.trim(), password, setupCode.trim() || undefined);
      onSuccess(status);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Falha ao autenticar no Termux Deck.'
      );
    } finally {
      setLoading(false);
    }
  };

  const passStrength = !configured
    ? password.length === 0
      ? 0
      : password.length < 4
      ? 1
      : password.length < 8
      ? 2
      : 3
    : 0;

  return (
    <div className="relative min-h-[100dvh] flex flex-col">
      {/* Top minimal chrome */}
      <header className="glass-chrome sticky top-0 z-20 flex items-center justify-between border-b px-4 sm:px-8 h-14">
        <div className="flex items-center gap-2.5">
          <div className="flex h-8 w-8 items-center justify-center rounded-xl bg-gradient-to-br from-emerald-500/25 to-sky-500/15 border border-emerald-500/30">
            <DeckLogo className="h-4 w-4 text-emerald-400" />
          </div>
          <span className="text-sm font-semibold tracking-tight text-zinc-50">
            Termux Deck
          </span>
          <span className="rounded-md border border-emerald-500/25 bg-emerald-500/10 px-1.5 py-0.5 font-mono text-[10px] font-medium text-emerald-300">
            v{appVersion}
          </span>
        </div>

        {onCycleTheme && (
          <button
            type="button"
            onClick={onCycleTheme}
            className="btn-secondary py-1.5 px-3 text-xs"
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
      </header>

      {/* Main split showcase + single-focus auth */}
      <main className="flex-1 flex items-center justify-center px-4 sm:px-8 py-6 sm:py-10">
        <div className="w-full max-w-6xl grid grid-cols-1 lg:grid-cols-12 gap-7 lg:gap-12 items-center">
          {/* Mobile compact headline (keeps auth card right above the fold on 390px!) */}
          <div className="lg:hidden text-center space-y-2">
            <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-500/25 bg-emerald-500/10 px-3 py-1 text-[11px] font-medium text-emerald-300">
              <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
              {configured ? 'Acesso Seguro · Android + Termux' : 'Primeira Configuração'}
            </span>
            <h1 className="heading-display text-2xl font-semibold text-zinc-50">
              {configured
                ? 'Seu servidor pessoal, sob controle.'
                : 'Seu Android virou um servidor de verdade.'}
            </h1>
          </div>

          {/* Left (Desktop): Product showcase & bento */}
          <section className="order-2 lg:order-1 lg:col-span-7 space-y-6">
            <div className="hidden lg:block space-y-4">
              <span className="inline-flex items-center gap-2 rounded-full border border-emerald-500/25 bg-emerald-500/10 px-3 py-1 text-xs font-medium text-emerald-300">
                <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
                {configured
                  ? 'Servidor Pessoal · Acesso Seguro'
                  : 'Primeira Configuração · Android + Termux'}
              </span>

              <h1 className="heading-display text-4xl xl:text-[50px] font-semibold text-zinc-50">
                {configured ? (
                  <>
                    Seu servidor pessoal,{' '}
                    <span className="bg-gradient-to-r from-emerald-400 to-sky-400 bg-clip-text text-transparent">
                      sob controle.
                    </span>
                  </>
                ) : (
                  <>
                    Seu Android virou um{' '}
                    <span className="bg-gradient-to-r from-emerald-400 to-sky-400 bg-clip-text text-transparent">
                      servidor pessoal
                    </span>{' '}
                    de verdade.
                  </>
                )}
              </h1>

              <p className="max-w-xl text-sm sm:text-[15px] leading-relaxed text-zinc-400">
                Gerencie serviços, arquivos, torrents, mídia VR e upscaling por IA com estética
                fluida, baixo consumo (~55 MB de RAM) e privacidade total em LAN ou Tailscale.
              </p>
            </div>

            {/* 2×2 Bento Feature Grid */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {FEATURES.map(({ icon: Icon, color, title, desc }) => (
                <div
                  key={title}
                  className="glass-card p-4 flex items-start gap-3"
                >
                  <div
                    className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border ${color}`}
                  >
                    <Icon className="h-4 w-4" />
                  </div>
                  <div className="min-w-0">
                    <div className="text-[13px] font-semibold text-zinc-100 leading-snug">
                      {title}
                    </div>
                    <p className="mt-1 text-xs leading-relaxed text-zinc-400">
                      {desc}
                    </p>
                  </div>
                </div>
              ))}
            </div>

            {/* Subtle trust strip */}
            <div className="flex flex-wrap items-center justify-center lg:justify-start gap-x-4 gap-y-1.5 text-[11px] font-mono text-zinc-500">
              <span className="inline-flex items-center gap-1.5">
                <Cpu className="h-3.5 w-3.5 text-emerald-400/80" />
                ~55 MB RAM em repouso
              </span>
              <span aria-hidden="true" className="hidden sm:inline">·</span>
              <span>100% Local & Privado</span>
              <span aria-hidden="true" className="hidden sm:inline">·</span>
              <span>Multi-usuário RBAC</span>
            </div>
          </section>

          {/* Right (Desktop) / First interactive block (Mobile): Single-Focus Auth Card */}
          <section className="order-1 lg:order-2 lg:col-span-5">
            <div className="glass-card p-6 sm:p-7">
              <div className="flex items-center gap-3">
                <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-gradient-to-br from-emerald-500/20 to-sky-500/15 border border-emerald-500/30">
                  <Lock className="h-5 w-5 text-emerald-400" />
                </div>
                <div className="min-w-0">
                  <h2 className="heading-section text-lg font-semibold text-zinc-50">
                    {configured ? 'Entrar no painel' : 'Criar conta de administrador'}
                  </h2>
                  <p className="text-xs text-zinc-400">
                    {configured
                      ? 'Autentique-se para gerenciar seu servidor.'
                      : 'Proteja arquivos, serviços e terminal.'}
                  </p>
                </div>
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
                      aria-label={showPass ? 'Ocultar senha' : 'Mostrar senha'}
                    >
                      {showPass ? (
                        <EyeOff className="h-4 w-4" />
                      ) : (
                        <Eye className="h-4 w-4" />
                      )}
                    </button>
                  </div>

                  {!configured && password.length > 0 && (
                    <div className="mt-2 flex items-center gap-2">
                      <div className="flex flex-1 gap-1">
                        {[1, 2, 3].map((lvl) => (
                          <span
                            key={lvl}
                            className={`h-1 flex-1 rounded-full transition-colors duration-200 ${
                              passStrength >= lvl
                                ? passStrength === 1
                                  ? 'bg-red-400'
                                  : passStrength === 2
                                  ? 'bg-amber-400'
                                  : 'bg-emerald-400'
                                : 'bg-white/[0.08]'
                            }`}
                          />
                        ))}
                      </div>
                      <span className="text-[10px] font-mono text-zinc-400">
                        {passStrength === 1
                          ? 'Mín. 4 caracteres'
                          : passStrength === 2
                          ? 'Boa'
                          : 'Forte'}
                      </span>
                    </div>
                  )}
                </div>

                {!configured && (
                  <>
                    {setupCodeRequired && (
                      <div>
                        <label className="mb-1.5 block text-xs font-medium text-amber-300">
                          Código de instalação (exibido no Termux)
                        </label>
                        <input
                          type="text"
                          required
                          autoComplete="off"
                          className="input-dark font-mono uppercase tracking-wider"
                          placeholder="DECK-XXXX-XXXX"
                          value={setupCode}
                          onChange={(e) => setSetupCode(e.target.value)}
                        />
                        <p className="mt-1 text-[10px] text-zinc-500">
                          Proteção contra configuração por terceiros na mesma rede.
                        </p>
                      </div>
                    )}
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
                  </>
                )}

                {error && (
                  <div className="rounded-xl bg-red-500/10 border border-red-500/25 px-3.5 py-2.5 text-xs text-red-300">
                    {error}
                  </div>
                )}

                <button
                  type="submit"
                  disabled={loading || !username.trim() || !password}
                  className="btn-primary w-full py-2.5 text-sm font-semibold"
                >
                  {loading
                    ? 'Validando...'
                    : configured
                    ? 'Entrar no Termux Deck'
                    : 'Criar conta e entrar'}
                </button>
              </form>

              {configured && (
                <div className="mt-5 flex items-center gap-2 rounded-xl bg-white/[0.04] border border-white/[0.06] px-3.5 py-2.5 text-[11px] text-zinc-400">
                  <Terminal className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
                  <span>
                    Esqueceu a senha? Rode{' '}
                    <code className="font-mono text-emerald-300">deck-passwd</code>{' '}
                    no terminal do Termux.
                  </span>
                </div>
              )}
            </div>
          </section>
        </div>
      </main>
    </div>
  );
}
