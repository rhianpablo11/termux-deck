import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  Download,
  Music,
  Pause,
  Play,
  Repeat,
  RotateCcw,
  RotateCw,
  Sliders,
  Volume2,
  VolumeX,
} from 'lucide-react';

const EQ_FREQS = [32, 64, 125, 250, 500, 1000, 2000, 4000, 8000, 16000] as const;
const EQ_LABELS = ['32', '64', '125', '250', '500', '1k', '2k', '4k', '8k', '16k'] as const;

interface EqPreset {
  id: string;
  label: string;
  preamp: number;
  gains: number[];
}

const EQ_PRESETS: EqPreset[] = [
  { id: 'flat', label: 'Flat', preamp: 0, gains: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { id: 'bass', label: 'Grave Forte', preamp: -2, gains: [6, 5.5, 4, 2, 0, 0, 0.5, 1, 1.5, 1] },
  { id: 'vocal', label: 'Voz / Podcast', preamp: -1, gains: [-3, -2.5, -1, 1.5, 3.5, 4, 3, 1.5, -0.5, -2] },
  { id: 'electronic', label: 'Eletrônica', preamp: -2, gains: [5, 4, 1.5, 0, -1.5, 1, 2.5, 3.5, 4.5, 5] },
  { id: 'rock', label: 'Rock', preamp: -2, gains: [4.5, 3.5, 1.5, -1, -1.5, 0.5, 2.5, 3.5, 4, 3.5] },
  { id: 'acoustic', label: 'Acústico', preamp: -1, gains: [2.5, 2, 1, 0.5, 1, 1.5, 2, 2.5, 3, 2] },
  { id: 'night', label: 'Noturno', preamp: -1.5, gains: [-3.5, -2, 0, 1.5, 2, 1.5, 0.5, -1, -2.5, -4] },
];

const EQ_STORAGE_KEY = 'termux-deck-audio-eq-v1';

interface EqState {
  enabled: boolean;
  preset: string;
  preamp: number;
  gains: number[];
}

function loadEqState(): EqState {
  try {
    const raw = localStorage.getItem(EQ_STORAGE_KEY);
    if (!raw) return { enabled: true, preset: 'flat', preamp: 0, gains: Array(10).fill(0) };
    const parsed = JSON.parse(raw) as Partial<EqState>;
    const gains =
      Array.isArray(parsed.gains) && parsed.gains.length === 10
        ? parsed.gains.map((g) => Math.max(-12, Math.min(12, Number(g) || 0)))
        : Array(10).fill(0);
    return {
      enabled: parsed.enabled !== false,
      preset: typeof parsed.preset === 'string' ? parsed.preset : 'flat',
      preamp: Math.max(-12, Math.min(6, Number(parsed.preamp) || 0)),
      gains,
    };
  } catch {
    return { enabled: true, preset: 'flat', preamp: 0, gains: Array(10).fill(0) };
  }
}

function fmtTime(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) return '0:00';
  const s = Math.floor(sec);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`;
  return `${m}:${String(r).padStart(2, '0')}`;
}

interface Props {
  src: string;
  title: string;
  subtitle?: string;
  downloadUrl?: string;
  hasPrev?: boolean;
  hasNext?: boolean;
  onPrev?: () => void;
  onNext?: () => void;
  compact?: boolean;
}

const SPEEDS = [0.75, 1, 1.25, 1.5, 2] as const;

export function DeckAudioPlayer({
  src,
  title,
  subtitle,
  downloadUrl,
  hasPrev = false,
  hasNext = false,
  onPrev,
  onNext,
  compact = false,
}: Props) {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  const audioCtxRef = useRef<AudioContext | null>(null);
  const sourceNodeRef = useRef<MediaElementAudioSourceNode | null>(null);
  const preampRef = useRef<GainNode | null>(null);
  const filtersRef = useRef<BiquadFilterNode[]>([]);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const eqInitFailedRef = useRef(false);
  const rafRef = useRef<number | null>(null);

  const [playing, setPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [volume, setVolume] = useState(1);
  const [muted, setMuted] = useState(false);
  const [loop, setLoop] = useState(false);
  const [speedIdx, setSpeedIdx] = useState(1);
  const [showEq, setShowEq] = useState(!compact);
  const [eqState, setEqState] = useState<EqState>(() => loadEqState());
  const [audioErr, setAudioErr] = useState('');

  const eqStateRef = useRef(eqState);
  eqStateRef.current = eqState;

  const applyEqNodes = useCallback((state: EqState) => {
    const ctx = audioCtxRef.current;
    const preamp = preampRef.current;
    const filters = filtersRef.current;
    if (!ctx || !preamp || filters.length !== 10) return;
    const now = ctx.currentTime;
    const targetPreamp = state.enabled ? Math.pow(10, state.preamp / 20) : 1;
    preamp.gain.setTargetAtTime(targetPreamp, now, 0.015);
    for (let i = 0; i < 10; i++) {
      const targetDb = state.enabled ? state.gains[i] : 0;
      filters[i].gain.setTargetAtTime(targetDb, now, 0.015);
    }
  }, []);

  const ensureAudioGraph = useCallback(() => {
    if (eqInitFailedRef.current) return;
    const el = audioRef.current;
    if (!el) return;
    if (!audioCtxRef.current) {
      try {
        const AudioCtx =
          window.AudioContext ||
          (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
        if (!AudioCtx) {
          eqInitFailedRef.current = true;
          return;
        }
        const ctx = new AudioCtx();
        const srcNode = ctx.createMediaElementSource(el);
        const preamp = ctx.createGain();
        const filters = EQ_FREQS.map((freq, idx) => {
          const f = ctx.createBiquadFilter();
          f.type = idx === 0 ? 'lowshelf' : idx === 9 ? 'highshelf' : 'peaking';
          f.frequency.value = freq;
          if (f.type === 'peaking') f.Q.value = 1.4;
          f.gain.value = 0;
          return f;
        });
        const limiter = ctx.createDynamicsCompressor();
        limiter.threshold.value = -1.5;
        limiter.knee.value = 6;
        limiter.ratio.value = 12;
        limiter.attack.value = 0.003;
        limiter.release.value = 0.15;

        const analyser = ctx.createAnalyser();
        analyser.fftSize = 128;
        analyser.smoothingTimeConstant = 0.82;

        srcNode.connect(preamp);
        let chain: AudioNode = preamp;
        for (const f of filters) {
          chain.connect(f);
          chain = f;
        }
        chain.connect(limiter);
        limiter.connect(analyser);
        analyser.connect(ctx.destination);

        audioCtxRef.current = ctx;
        sourceNodeRef.current = srcNode;
        preampRef.current = preamp;
        filtersRef.current = filters;
        analyserRef.current = analyser;
        applyEqNodes(eqStateRef.current);
      } catch {
        eqInitFailedRef.current = true;
        return;
      }
    }
    if (audioCtxRef.current && audioCtxRef.current.state === 'suspended') {
      audioCtxRef.current.resume().catch(() => {});
    }
  }, [applyEqNodes]);

  useEffect(() => {
    try {
      localStorage.setItem(EQ_STORAGE_KEY, JSON.stringify(eqState));
    } catch {
      // ignore storage errors
    }
    applyEqNodes(eqState);
  }, [eqState, applyEqNodes]);

  // Switch track safely without recreating the <audio> element (keeps Web Audio graph intact)
  useEffect(() => {
    const el = audioRef.current;
    if (!el) return;
    setAudioErr('');
    setCurrentTime(0);
    setDuration(0);
    el.playbackRate = SPEEDS[speedIdx];
    el.load();
    const p = el.play();
    if (p && typeof p.catch === 'function') {
      p.catch(() => {
        // autoplay may require gesture
      });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [src]);

  // Keep playback rate and loop synced
  useEffect(() => {
    const el = audioRef.current;
    if (el) el.playbackRate = SPEEDS[speedIdx];
  }, [speedIdx]);

  useEffect(() => {
    const el = audioRef.current;
    if (el) el.loop = loop;
  }, [loop]);

  // Spectrum visualizer loop (pauses when paused or tab hidden)
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx2d = canvas.getContext('2d');
    if (!ctx2d) return;

    const reducedMotion =
      typeof window !== 'undefined' &&
      window.matchMedia &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    const drawStatic = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const w = canvas.clientWidth || 300;
      const h = canvas.clientHeight || 64;
      if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
        canvas.width = Math.round(w * dpr);
        canvas.height = Math.round(h * dpr);
      }
      ctx2d.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx2d.clearRect(0, 0, w, h);
      const bars = 32;
      const gap = 3;
      const barW = Math.max(2, (w - gap * (bars - 1)) / bars);
      ctx2d.fillStyle = 'rgba(244, 114, 182, 0.22)';
      for (let i = 0; i < bars; i++) {
        const bh = 4;
        ctx2d.fillRect(i * (barW + gap), h - bh, barW, bh);
      }
    };

    if (!playing || reducedMotion || !analyserRef.current) {
      drawStatic();
      return;
    }

    const analyser = analyserRef.current;
    const data = new Uint8Array(analyser.frequencyBinCount);

    const draw = () => {
      if (document.hidden) {
        rafRef.current = requestAnimationFrame(draw);
        return;
      }
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const w = canvas.clientWidth || 300;
      const h = canvas.clientHeight || 64;
      if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
        canvas.width = Math.round(w * dpr);
        canvas.height = Math.round(h * dpr);
      }
      ctx2d.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx2d.clearRect(0, 0, w, h);

      analyser.getByteFrequencyData(data);
      const bars = 32;
      const gap = 3;
      const barW = Math.max(2, (w - gap * (bars - 1)) / bars);
      const grad = ctx2d.createLinearGradient(0, h, 0, 0);
      grad.addColorStop(0, 'rgba(236, 72, 153, 0.45)');
      grad.addColorStop(0.6, 'rgba(168, 85, 247, 0.85)');
      grad.addColorStop(1, 'rgba(56, 189, 248, 0.95)');
      ctx2d.fillStyle = grad;

      for (let i = 0; i < bars; i++) {
        const binIdx = Math.min(data.length - 1, Math.floor((i / bars) * (data.length * 0.85)));
        const val = data[binIdx] / 255;
        const bh = Math.max(3, Math.round(val * (h - 4)));
        const x = i * (barW + gap);
        const y = h - bh;
        ctx2d.beginPath();
        if (ctx2d.roundRect) {
          ctx2d.roundRect(x, y, barW, bh, 2);
        } else {
          ctx2d.rect(x, y, barW, bh);
        }
        ctx2d.fill();
      }
      rafRef.current = requestAnimationFrame(draw);
    };

    rafRef.current = requestAnimationFrame(draw);
    return () => {
      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
    };
  }, [playing]);

  // Cleanup AudioContext on unmount
  useEffect(() => {
    const el = audioRef.current;
    return () => {
      if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
      if (el) el.pause();
      if (audioCtxRef.current) {
        audioCtxRef.current.close().catch(() => {});
        audioCtxRef.current = null;
      }
    };
  }, []);

  const togglePlay = () => {
    const el = audioRef.current;
    if (!el) return;
    ensureAudioGraph();
    if (el.paused) {
      el.play().catch((e) => setAudioErr(e?.message || 'Não foi possível reproduzir este áudio.'));
    } else {
      el.pause();
    }
  };

  const seekBy = (delta: number) => {
    const el = audioRef.current;
    if (!el) return;
    el.currentTime = Math.max(0, Math.min(el.duration || Infinity, el.currentTime + delta));
  };

  const handleBandChange = (idx: number, val: number) => {
    ensureAudioGraph();
    setEqState((prev) => {
      const gains = [...prev.gains];
      gains[idx] = val;
      return { ...prev, enabled: true, preset: 'custom', gains };
    });
  };

  const applyPreset = (p: EqPreset) => {
    ensureAudioGraph();
    setEqState({ enabled: true, preset: p.id, preamp: p.preamp, gains: [...p.gains] });
  };

  return (
    <div
      className={`w-full ${
        compact ? 'max-w-lg p-4' : 'max-w-2xl p-5 sm:p-6'
      } rounded-2xl border border-white/[0.1] bg-[#0B0E14]/95 shadow-2xl space-y-4 text-zinc-100`}
      onClick={(e) => e.stopPropagation()}
    >
      <audio
        ref={audioRef}
        src={src}
        crossOrigin="anonymous"
        playsInline
        preload="metadata"
        onPlay={() => {
          ensureAudioGraph();
          setPlaying(true);
        }}
        onPause={() => setPlaying(false)}
        onEnded={() => {
          setPlaying(false);
          if (!loop && hasNext && onNext) onNext();
        }}
        onTimeUpdate={(e) => setCurrentTime(e.currentTarget.currentTime)}
        onLoadedMetadata={(e) => {
          setDuration(e.currentTarget.duration || 0);
          e.currentTarget.volume = muted ? 0 : volume;
        }}
        onError={() => setAudioErr('Erro ao carregar áudio. Formato pode não ser suportado pelo navegador.')}
      />

      {/* Header */}
      <div className="flex items-center gap-3 min-w-0">
        <div
          className={`flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl border border-pink-500/30 bg-gradient-to-br from-pink-500/20 via-purple-500/15 to-sky-500/20 ${
            playing ? 'shadow-[0_0_24px_rgba(236,72,153,0.28)]' : ''
          }`}
        >
          <Music className={`h-6 w-6 text-pink-300 ${playing ? 'animate-pulse' : ''}`} />
        </div>
        <div className="min-w-0 flex-1">
          <div className="truncate text-sm font-semibold text-zinc-100">{title}</div>
          {subtitle && (
            <div className="truncate font-mono text-[11px] text-zinc-400">{subtitle}</div>
          )}
        </div>
        {downloadUrl && (
          <a
            href={downloadUrl}
            className="btn-secondary py-1.5 px-2.5 text-xs shrink-0"
            title="Baixar áudio"
          >
            <Download className="h-3.5 w-3.5" />
          </a>
        )}
      </div>

      {/* Spectrum visualizer */}
      <div className="rounded-xl border border-white/[0.07] bg-black/45 px-3 py-2 overflow-hidden">
        <canvas
          ref={canvasRef}
          className={`w-full block ${compact ? 'h-12' : 'h-16'}`}
          aria-hidden="true"
        />
      </div>

      {audioErr && (
        <div className="rounded-xl border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-300">
          {audioErr}
        </div>
      )}

      {/* Seek bar */}
      <div className="space-y-1">
        <input
          type="range"
          min={0}
          max={duration || 1}
          step={0.1}
          value={Math.min(currentTime, duration || 1)}
          onChange={(e) => {
            const v = Number(e.target.value);
            if (audioRef.current) audioRef.current.currentTime = v;
            setCurrentTime(v);
          }}
          className="w-full accent-pink-400 cursor-pointer h-1.5"
          aria-label="Posição do áudio"
        />
        <div className="flex items-center justify-between font-mono text-[11px] tabular-nums text-zinc-400">
          <span>{fmtTime(currentTime)}</span>
          <span>{fmtTime(duration)}</span>
        </div>
      </div>

      {/* Transport controls */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1">
          {onPrev && (
            <button
              type="button"
              disabled={!hasPrev}
              onClick={onPrev}
              className="rounded-xl p-2 text-zinc-300 hover:bg-white/[0.08] disabled:opacity-35"
              title="Anterior"
            >
              <ChevronLeft className="h-4 w-4" />
            </button>
          )}
          <button
            type="button"
            onClick={() => seekBy(-10)}
            className="rounded-xl p-2 text-zinc-300 hover:bg-white/[0.08]"
            title="Voltar 10s"
          >
            <RotateCcw className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={togglePlay}
            className="flex h-11 w-11 items-center justify-center rounded-full bg-gradient-to-br from-pink-500 to-violet-500 text-white shadow-lg hover:brightness-110 active:scale-95 transition"
            title={playing ? 'Pausar' : 'Reproduzir'}
          >
            {playing ? <Pause className="h-5 w-5" /> : <Play className="h-5 w-5 ml-0.5" />}
          </button>
          <button
            type="button"
            onClick={() => seekBy(10)}
            className="rounded-xl p-2 text-zinc-300 hover:bg-white/[0.08]"
            title="Avançar 10s"
          >
            <RotateCw className="h-4 w-4" />
          </button>
          {onNext && (
            <button
              type="button"
              disabled={!hasNext}
              onClick={onNext}
              className="rounded-xl p-2 text-zinc-300 hover:bg-white/[0.08] disabled:opacity-35"
              title="Próxima"
            >
              <ChevronRight className="h-4 w-4" />
            </button>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => setLoop((v) => !v)}
            className={`rounded-lg border p-1.5 transition ${
              loop
                ? 'border-pink-500/45 bg-pink-500/20 text-pink-200'
                : 'border-white/[0.08] bg-white/[0.04] text-zinc-400 hover:text-zinc-200'
            }`}
            title="Repetir faixa"
          >
            <Repeat className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={() => setSpeedIdx((i) => (i + 1) % SPEEDS.length)}
            className="rounded-lg border border-white/[0.08] bg-white/[0.04] px-2 py-1 font-mono text-[11px] tabular-nums text-zinc-200 hover:bg-white/[0.08]"
            title="Velocidade de reprodução"
          >
            {SPEEDS[speedIdx]}×
          </button>
          <div className="flex items-center gap-1 rounded-lg border border-white/[0.08] bg-white/[0.04] px-2 py-1">
            <button
              type="button"
              onClick={() => {
                const next = !muted;
                setMuted(next);
                if (audioRef.current) audioRef.current.volume = next ? 0 : volume;
              }}
              className="text-zinc-300 hover:text-zinc-100"
              title={muted ? 'Ativar som' : 'Silenciar'}
            >
              {muted || volume === 0 ? (
                <VolumeX className="h-3.5 w-3.5 text-red-300" />
              ) : (
                <Volume2 className="h-3.5 w-3.5" />
              )}
            </button>
            <input
              type="range"
              min={0}
              max={1}
              step={0.05}
              value={muted ? 0 : volume}
              onChange={(e) => {
                const v = Number(e.target.value);
                setVolume(v);
                setMuted(v === 0);
                if (audioRef.current) audioRef.current.volume = v;
              }}
              className="w-16 accent-sky-400 cursor-pointer"
              aria-label="Volume"
            />
          </div>
          <button
            type="button"
            onClick={() => setShowEq((v) => !v)}
            className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-[11px] font-medium transition ${
              showEq
                ? 'border-violet-500/45 bg-violet-500/20 text-violet-200'
                : 'border-white/[0.08] bg-white/[0.04] text-zinc-300 hover:bg-white/[0.08]'
            }`}
          >
            <Sliders className="h-3.5 w-3.5" />
            EQ
          </button>
        </div>
      </div>

      {/* 10-Band Graphic Equalizer */}
      {showEq && (
        <div className="rounded-xl border border-white/[0.08] bg-black/35 p-3.5 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="flex items-center gap-2">
              <span className="font-semibold text-zinc-200">Equalizador 10 Bandas</span>
              <button
                type="button"
                onClick={() => {
                  ensureAudioGraph();
                  setEqState((p) => ({ ...p, enabled: !p.enabled }));
                }}
                className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold transition ${
                  eqState.enabled
                    ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300'
                    : 'border-white/[0.1] bg-white/[0.05] text-zinc-400'
                }`}
              >
                {eqState.enabled ? 'ATIVO' : 'BYPASS'}
              </button>
            </div>
            <div className="flex items-center gap-2">
              <label className="flex items-center gap-1.5 font-mono text-[10px] text-zinc-400">
                <span>Pré-amp</span>
                <input
                  type="range"
                  min={-12}
                  max={6}
                  step={0.5}
                  value={eqState.preamp}
                  onChange={(e) => {
                    ensureAudioGraph();
                    setEqState((p) => ({ ...p, preamp: Number(e.target.value) }));
                  }}
                  className="w-16 accent-amber-400"
                />
                <span className="w-10 text-right tabular-nums text-zinc-300">
                  {eqState.preamp > 0 ? `+${eqState.preamp}` : eqState.preamp}dB
                </span>
              </label>
              <button
                type="button"
                onClick={() => applyPreset(EQ_PRESETS[0])}
                className="rounded-lg border border-white/[0.08] bg-white/[0.04] px-2 py-0.5 text-[10px] text-zinc-300 hover:bg-white/[0.08]"
              >
                Reset
              </button>
            </div>
          </div>

          {/* Preset pills */}
          <div className="flex flex-wrap gap-1.5">
            {EQ_PRESETS.map((p) => (
              <button
                key={p.id}
                type="button"
                onClick={() => applyPreset(p)}
                className={`rounded-full border px-2.5 py-0.5 text-[10px] font-medium transition ${
                  eqState.preset === p.id && eqState.enabled
                    ? 'border-pink-500/45 bg-pink-500/20 text-pink-200'
                    : 'border-white/[0.08] bg-white/[0.03] text-zinc-400 hover:text-zinc-200 hover:bg-white/[0.07]'
                }`}
              >
                {p.label}
              </button>
            ))}
            {eqState.preset === 'custom' && eqState.enabled && (
              <span className="rounded-full border border-sky-500/40 bg-sky-500/15 px-2.5 py-0.5 text-[10px] font-medium text-sky-200">
                Personalizado
              </span>
            )}
          </div>

          {/* Sliders */}
          <div className="overflow-x-auto pb-1">
            <div className="grid grid-cols-10 gap-1 min-w-[300px] items-center">
              {EQ_FREQS.map((freq, idx) => {
                const gain = eqState.gains[idx];
                return (
                  <div key={freq} className="flex flex-col items-center gap-1 select-none">
                    <span
                      className={`font-mono text-[9px] tabular-nums leading-none ${
                        !eqState.enabled
                          ? 'text-zinc-500'
                          : gain > 0
                          ? 'text-pink-300'
                          : gain < 0
                          ? 'text-sky-300'
                          : 'text-zinc-400'
                      }`}
                    >
                      {gain > 0 ? `+${gain.toFixed(0)}` : gain.toFixed(0)}
                    </span>
                    <div className="relative flex h-24 w-6 items-center justify-center">
                      <input
                        type="range"
                        min={-12}
                        max={12}
                        step={0.5}
                        value={gain}
                        onChange={(e) => handleBandChange(idx, Number(e.target.value))}
                        aria-label={`Equalizador ${EQ_LABELS[idx]} Hz`}
                        className="w-24 -rotate-90 origin-center accent-pink-400 cursor-pointer"
                        style={{ touchAction: 'none' }}
                      />
                    </div>
                    <span className="font-mono text-[9px] text-zinc-400 leading-none">
                      {EQ_LABELS[idx]}
                    </span>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
