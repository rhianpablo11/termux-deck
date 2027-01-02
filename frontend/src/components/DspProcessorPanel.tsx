import { useEffect, useRef, useState } from 'react';
import { Activity, Minus, Plus, Radio, Shield, Sparkles, Volume2, Zap } from 'lucide-react';
import {
  CONCERT_HALL_OPTIONS,
  CROSSOVER_WAY_PRESETS,
  DSP_PRESETS,
  estimateResponseCurveDb,
  SUBAO_OPTIONS,
  type AudioEngineGraph,
  type DspState,
  type EqState,
  type LimiterDiagnostics,
  type ParametricBand,
} from '../lib/audioDsp';

interface DspProcessorPanelProps {
  engine: AudioEngineGraph | null;
  eqState: EqState;
  dspState: DspState;
  volume: number;
  playing: boolean;
  isLight?: boolean;
  onChange: (next: DspState) => void;
}

const CURVE_POINTS = 128;
const CURVE_FREQS = new Float32Array(new ArrayBuffer(CURVE_POINTS * 4));
for (let i = 0; i < CURVE_POINTS; i++) {
  CURVE_FREQS[i] = 20 * Math.pow(20000 / 20, i / (CURVE_POINTS - 1));
}
const GRID_FREQS = [20, 50, 100, 200, 315, 500, 1000, 2000, 5000, 10000, 20000];
const TUC_QUICK = [160, 200, 250, 315, 400];

function fmtFreq(hz: number): string {
  return hz >= 1000 ? `${(hz / 1000).toFixed(hz >= 10000 ? 0 : 1)}k` : `${Math.round(hz)}`;
}

function freqToLogPos(hz: number, min: number, max: number): number {
  const clamped = Math.max(min, Math.min(max, hz));
  return Math.round((Math.log(clamped / min) / Math.log(max / min)) * 1000);
}

function logPosToFreq(pos: number, min: number, max: number): number {
  const ratio = Math.max(0, Math.min(1000, pos)) / 1000;
  const val = min * Math.pow(max / min, ratio);
  if (val < 100) return Math.round(val);
  if (val < 500) return Math.round(val / 5) * 5;
  if (val < 2000) return Math.round(val / 10) * 10;
  if (val < 8000) return Math.round(val / 50) * 50;
  return Math.round(val / 100) * 100;
}

function adaptiveStep(hz: number): number {
  if (hz < 100) return 1;
  if (hz < 500) return 5;
  if (hz < 2000) return 10;
  if (hz < 8000) return 50;
  return 100;
}

function LogFreqControl({
  label,
  value,
  min,
  max,
  accentClass,
  isLight,
  onChange,
}: {
  label?: string;
  value: number;
  min: number;
  max: number;
  accentClass: string;
  isLight: boolean;
  onChange: (hz: number) => void;
}) {
  const step = adaptiveStep(value);
  const clamp = (v: number) => Math.max(min, Math.min(max, Math.round(v)));

  return (
    <div className="space-y-1">
      <div className="flex items-center justify-between gap-1.5">
        {label ? (
          <span className={`text-[10px] font-medium ${isLight ? 'text-slate-600' : 'text-zinc-400'}`}>
            {label}
          </span>
        ) : (
          <span />
        )}
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => onChange(clamp(value - step))}
            className={`flex h-5 w-5 items-center justify-center rounded border text-[10px] transition ${
              isLight
                ? 'border-slate-300 bg-white text-slate-700 hover:bg-slate-100'
                : 'border-white/[0.12] bg-white/[0.06] text-zinc-200 hover:bg-white/[0.12]'
            }`}
            title={`-${step} Hz`}
          >
            <Minus className="h-2.5 w-2.5" />
          </button>
          <input
            type="number"
            min={min}
            max={max}
            step={1}
            value={Math.round(value)}
            onChange={(e) => {
              const n = Number(e.target.value);
              if (Number.isFinite(n)) onChange(clamp(n));
            }}
            className={`w-16 rounded border px-1.5 py-0.5 text-center font-mono text-[10.5px] tabular-nums outline-none ${
              isLight
                ? 'border-slate-300 bg-white text-slate-900 focus:border-emerald-500'
                : 'border-white/[0.14] bg-black/40 text-zinc-100 focus:border-emerald-500'
            }`}
            aria-label={label ? `${label} (Hz)` : 'Frequência (Hz)'}
          />
          <span className={`font-mono text-[9.5px] ${isLight ? 'text-slate-500' : 'text-zinc-400'}`}>Hz</span>
          <button
            type="button"
            onClick={() => onChange(clamp(value + step))}
            className={`flex h-5 w-5 items-center justify-center rounded border text-[10px] transition ${
              isLight
                ? 'border-slate-300 bg-white text-slate-700 hover:bg-slate-100'
                : 'border-white/[0.12] bg-white/[0.06] text-zinc-200 hover:bg-white/[0.12]'
            }`}
            title={`+${step} Hz`}
          >
            <Plus className="h-2.5 w-2.5" />
          </button>
        </div>
      </div>
      <input
        type="range"
        min={0}
        max={1000}
        step={1}
        value={freqToLogPos(value, min, max)}
        onChange={(e) => onChange(logPosToFreq(Number(e.target.value), min, max))}
        className={`w-full cursor-pointer ${accentClass}`}
        style={{ touchAction: 'none' }}
      />
    </div>
  );
}

export function DspProcessorPanel({
  engine,
  eqState,
  dspState,
  volume,
  playing,
  isLight = false,
  onChange,
}: DspProcessorPanelProps) {
  const smaartCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const scopeCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const rtaSmoothRef = useRef<Float32Array>(new Float32Array(CURVE_POINTS));
  const rtaPeakRef = useRef<Float32Array>(new Float32Array(CURVE_POINTS));
  const [diag, setDiag] = useState<{
    grDb: number;
    peakDb: number;
    status: LimiterDiagnostics['status'];
  }>({ grDb: 0, peakDb: -90, status: 'clean' });

  const stateRef = useRef({ engine, eqState, dspState, volume });
  stateRef.current = { engine, eqState, dspState, volume };

  // Live Smaart RTA + Transfer Function canvas + Limiter Oscilloscope
  useEffect(() => {
    let rafId: number | null = null;
    let lastDiagTs = 0;

    const drawScope = (samples: Float32Array | null, peakClipping: boolean, threshDb: number, limOn: boolean) => {
      const sc = scopeCanvasRef.current;
      if (!sc) return;
      const ctx = sc.getContext('2d');
      if (!ctx) return;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const w = sc.clientWidth || 300;
      const h = sc.clientHeight || 56;
      if (sc.width !== Math.round(w * dpr) || sc.height !== Math.round(h * dpr)) {
        sc.width = Math.round(w * dpr);
        sc.height = Math.round(h * dpr);
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.fillStyle = '#060A10';
      ctx.fillRect(0, 0, w, h);

      // Center line
      ctx.strokeStyle = 'rgba(148,163,184,0.18)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(0, h / 2);
      ctx.lineTo(w, h / 2);
      ctx.stroke();

      // Threshold ceiling dashed red lines
      if (limOn) {
        const threshLin = Math.pow(10, threshDb / 20);
        const yOff = Math.min(h * 0.46, threshLin * (h * 0.46));
        ctx.strokeStyle = 'rgba(248,113,113,0.68)';
        ctx.setLineDash([4, 3]);
        ctx.beginPath();
        ctx.moveTo(0, h / 2 - yOff);
        ctx.lineTo(w, h / 2 - yOff);
        ctx.moveTo(0, h / 2 + yOff);
        ctx.lineTo(w, h / 2 + yOff);
        ctx.stroke();
        ctx.setLineDash([]);
      }

      if (!samples || samples.length < 2) return;
      ctx.beginPath();
      const step = samples.length / w;
      for (let x = 0; x < w; x++) {
        const idx = Math.min(samples.length - 1, Math.floor(x * step));
        const s = Math.max(-1, Math.min(1, samples[idx]));
        const y = h / 2 - s * (h * 0.46);
        if (x === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.strokeStyle = peakClipping ? '#f87171' : '#34d399';
      ctx.lineWidth = 1.6;
      ctx.stroke();
    };

    const drawSmaart = (freqData: Uint8Array | null) => {
      const canvas = smaartCanvasRef.current;
      if (!canvas) return;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      const { engine: eng, eqState: eq, dspState: dsp, volume: vol } = stateRef.current;

      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const w = canvas.clientWidth || 320;
      const h = canvas.clientHeight || 140;
      if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
        canvas.width = Math.round(w * dpr);
        canvas.height = Math.round(h * dpr);
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.fillStyle = '#060A10';
      ctx.fillRect(0, 0, w, h);

      const padL = 26;
      const padR = 8;
      const padT = 10;
      const padB = 18;
      const iw = w - padL - padR;
      const ih = h - padT - padB;
      const xForFreq = (f: number) =>
        padL + (Math.log(Math.max(20, Math.min(20000, f)) / 20) / Math.log(20000 / 20)) * iw;
      const yForDb = (db: number) =>
        padT + ((18 - Math.max(-18, Math.min(18, db))) / 36) * ih;

      ctx.font = '9px ui-monospace, SFMono-Regular, Menlo, monospace';
      for (const f of GRID_FREQS) {
        const x = Math.round(xForFreq(f)) + 0.5;
        ctx.strokeStyle = f === 1000 ? 'rgba(56,189,248,0.18)' : 'rgba(148,163,184,0.12)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(x, padT);
        ctx.lineTo(x, padT + ih);
        ctx.stroke();
        if (f !== 20 && f !== 20000) {
          ctx.fillStyle = 'rgba(148,163,184,0.75)';
          ctx.fillText(fmtFreq(f), x - 8, h - 4);
        }
      }
      for (const db of [-12, -6, 0, 6, 12]) {
        const y = Math.round(yForDb(db)) + 0.5;
        ctx.strokeStyle = db === 0 ? 'rgba(148,163,184,0.34)' : 'rgba(148,163,184,0.1)';
        ctx.beginPath();
        ctx.moveTo(padL, y);
        ctx.lineTo(padL + iw, y);
        ctx.stroke();
        if (db === -12 || db === 0 || db === 12) {
          ctx.fillStyle = 'rgba(148,163,184,0.72)';
          ctx.fillText(db > 0 ? `+${db}` : `${db}`, 2, y + 3);
        }
      }

      // Live RTA 1/6-oct
      if (freqData && eng) {
        const sr = eng.ctx.sampleRate || 48000;
        const binHz = sr / eng.analyser.fftSize;
        const sm = rtaSmoothRef.current;
        const pk = rtaPeakRef.current;
        for (let i = 0; i < CURVE_POINTS; i++) {
          const fc = CURVE_FREQS[i];
          const b0 = Math.max(1, Math.floor((fc * Math.pow(2, -1 / 12)) / binHz));
          const b1 = Math.min(freqData.length - 1, Math.max(b0, Math.ceil((fc * Math.pow(2, 1 / 12)) / binHz)));
          let sum = 0;
          let peak = 0;
          for (let b = b0; b <= b1; b++) {
            const v = freqData[b];
            sum += v;
            if (v > peak) peak = v;
          }
          const norm = ((sum / (b1 - b0 + 1)) * 0.6 + peak * 0.4) / 255;
          sm[i] = norm > sm[i] ? norm * 0.55 + sm[i] * 0.45 : sm[i] * 0.88 + norm * 0.12;
          pk[i] = norm >= pk[i] ? norm : Math.max(norm, pk[i] - 0.004);
        }

        const fill = ctx.createLinearGradient(0, padT, 0, padT + ih);
        fill.addColorStop(0, 'rgba(56,189,248,0.24)');
        fill.addColorStop(1, 'rgba(56,189,248,0.02)');
        ctx.beginPath();
        ctx.moveTo(xForFreq(CURVE_FREQS[0]), padT + ih);
        for (let i = 0; i < CURVE_POINTS; i++) {
          ctx.lineTo(xForFreq(CURVE_FREQS[i]), padT + ih - sm[i] * ih * 0.94);
        }
        ctx.lineTo(xForFreq(CURVE_FREQS[CURVE_POINTS - 1]), padT + ih);
        ctx.closePath();
        ctx.fillStyle = fill;
        ctx.fill();

        ctx.beginPath();
        for (let i = 0; i < CURVE_POINTS; i++) {
          const x = xForFreq(CURVE_FREQS[i]);
          const y = padT + ih - pk[i] * ih * 0.94;
          if (i === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        ctx.strokeStyle = 'rgba(251,191,36,0.45)';
        ctx.lineWidth = 1;
        ctx.stroke();

        ctx.beginPath();
        for (let i = 0; i < CURVE_POINTS; i++) {
          const x = xForFreq(CURVE_FREQS[i]);
          const y = padT + ih - sm[i] * ih * 0.94;
          if (i === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        ctx.strokeStyle = '#38bdf8';
        ctx.lineWidth = 1.4;
        ctx.stroke();
      }

      // Transfer Function curve
      const curve = eng
        ? eng.computeResponseCurve(CURVE_FREQS)
        : estimateResponseCurveDb(CURVE_FREQS, eq, dsp, vol);
      ctx.beginPath();
      for (let i = 0; i < CURVE_POINTS; i++) {
        const x = xForFreq(CURVE_FREQS[i]);
        const y = yForDb(curve[i]);
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.strokeStyle = dsp.enabled ? '#34d399' : '#64748b';
      ctx.lineWidth = 2.1;
      ctx.stroke();

      // Markers: HPF, LPF, Tuc-Tuc, Parametric P1..P3
      const drawDot = (hz: number, db: number, color: string, tag: string) => {
        const x = xForFreq(hz);
        const y = yForDb(db);
        ctx.fillStyle = color;
        ctx.beginPath();
        ctx.arc(x, y, 3.5, 0, Math.PI * 2);
        ctx.fill();
        ctx.font = '8px ui-monospace, SFMono-Regular, Menlo, monospace';
        ctx.fillText(tag, x + 5, Math.max(padT + 8, y - 3));
      };
      if (dsp.enabled) {
        if (dsp.hpfEnabled) drawDot(dsp.hpfFreq, -3, '#38bdf8', 'HPF');
        if (dsp.lpfEnabled) drawDot(dsp.lpfFreq, -3, '#38bdf8', 'LPF');
        if (dsp.tucEnabled) drawDot(dsp.tucFreq, dsp.tucGain, '#fbbf24', 'TUC');
        dsp.parametric.forEach((b, i) => {
          if (b.enabled && Math.abs(b.gain) > 0.2) drawDot(b.freq, b.gain, '#a78bfa', `P${i + 1}`);
        });
      }

      ctx.font = '8.5px ui-monospace, SFMono-Regular, Menlo, monospace';
      ctx.fillStyle = '#38bdf8';
      ctx.fillText('RTA', w - 70, 18);
      ctx.fillStyle = '#34d399';
      ctx.fillText('CURVA', w - 42, 18);
    };

    if (!playing || !engine) {
      drawSmaart(null);
      drawScope(null, false, dspState.limiterThreshold, dspState.enabled && dspState.limiterEnabled);
      setDiag({ grDb: 0, peakDb: -90, status: 'clean' });
      return;
    }

    const freqData = new Uint8Array(engine.analyser.frequencyBinCount);
    const loop = (ts: number) => {
      if (document.hidden) {
        rafId = requestAnimationFrame(loop);
        return;
      }
      const { engine: eng, dspState: dsp } = stateRef.current;
      if (eng) {
        eng.analyser.getByteFrequencyData(freqData);
        drawSmaart(freqData);
        const d = eng.getLimiterDiagnostics();
        drawScope(d.samples, d.clipping, dsp.limiterThreshold, dsp.enabled && dsp.limiterEnabled);
        if (ts - lastDiagTs > 110) {
          lastDiagTs = ts;
          setDiag({ grDb: d.grDb, peakDb: d.peakDb, status: d.status });
        }
      }
      rafId = requestAnimationFrame(loop);
    };
    rafId = requestAnimationFrame(loop);
    return () => {
      if (rafId !== null) cancelAnimationFrame(rafId);
    };
  }, [playing, engine, eqState, dspState, volume]);

  const patch = (p: Partial<DspState>) => onChange({ ...dspState, ...p });
  const patchParam = (idx: 0 | 1 | 2, p: Partial<ParametricBand>) => {
    const next = [...dspState.parametric] as [ParametricBand, ParametricBand, ParametricBand];
    next[idx] = { ...next[idx], ...p };
    onChange({ ...dspState, enabled: true, parametric: next });
  };

  // Surface tokens adapted to Light / Dark theme
  const card = isLight
    ? 'rounded-xl border border-slate-900/10 bg-slate-900/[0.035] p-2.5'
    : 'rounded-xl border border-white/[0.08] bg-white/[0.03] p-2.5';
  const heading = isLight ? 'text-slate-900' : 'text-zinc-100';
  const subText = isLight ? 'text-slate-600' : 'text-zinc-400';
  const chipOff = isLight
    ? 'border-slate-900/10 bg-white/80 text-slate-600 hover:bg-white hover:text-slate-900'
    : 'border-white/[0.08] bg-white/[0.04] text-zinc-400 hover:text-zinc-100';
  const amberCard = isLight
    ? 'rounded-xl border border-amber-500/35 bg-amber-500/[0.10] p-3'
    : 'rounded-xl border border-amber-500/30 bg-amber-500/[0.06] p-3';

  return (
    <div className="space-y-3 text-xs">
      {/* Header + Presets */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Activity className={`h-4 w-4 ${isLight ? 'text-emerald-600' : 'text-emerald-400'}`} />
          <span className={`font-semibold ${heading}`}>Processador DSP (STX / DBX)</span>
          <button
            type="button"
            onClick={() => patch({ enabled: !dspState.enabled })}
            className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold transition ${
              dspState.enabled
                ? isLight
                  ? 'border-emerald-600/40 bg-emerald-500/15 text-emerald-700'
                  : 'border-emerald-500/45 bg-emerald-500/20 text-emerald-300'
                : chipOff
            }`}
          >
            {dspState.enabled ? 'ATIVO' : 'BYPASS'}
          </button>
        </div>

        <div className="flex items-center gap-2 font-mono text-[10px]">
          <span
            className={`rounded-full border px-2 py-0.5 font-semibold ${
              diag.status === 'clipping'
                ? 'border-red-500/50 bg-red-500/20 text-red-400'
                : diag.status === 'limiting'
                ? 'border-amber-500/50 bg-amber-500/20 text-amber-400'
                : isLight
                ? 'border-emerald-600/35 bg-emerald-500/15 text-emerald-700'
                : 'border-emerald-500/35 bg-emerald-500/15 text-emerald-300'
            }`}
          >
            {diag.status === 'clipping'
              ? 'CLIP · ONDA QUADRADA'
              : diag.status === 'limiting'
              ? `LIMITANDO -${diag.grDb.toFixed(1)}dB`
              : 'LIMPO'}
          </span>
        </div>
      </div>

      {/* Quick DSP presets */}
      <div className="flex flex-wrap gap-1.5">
        {DSP_PRESETS.map((p) => (
          <button
            key={p.id}
            type="button"
            onClick={() => onChange({ ...p.state })}
            title={p.desc}
            className={`rounded-full border px-2.5 py-0.5 text-[10px] font-medium transition ${chipOff}`}
          >
            {p.label}
          </button>
        ))}
      </div>

      {/* Live Smaart RTA + Transfer Function Curve */}
      <div className="preserve-dark rounded-xl border border-white/[0.1] bg-[#060A10] p-1.5">
        <canvas ref={smaartCanvasRef} className="w-full h-[142px] block rounded-lg" />
      </div>

      {/* Sala de Concertos + Subão Trio Goiano */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
        <div className={`${card} space-y-2`}>
          <div className="flex items-center gap-1.5">
            <Sparkles className={`h-3.5 w-3.5 ${isLight ? 'text-sky-600' : 'text-sky-400'}`} />
            <span className={`font-medium ${heading}`}>Sala de Concertos (Reverb)</span>
          </div>
          <div className="grid grid-cols-2 gap-1">
            {CONCERT_HALL_OPTIONS.map((opt) => {
              const active = dspState.enabled && dspState.concertHall === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  title={opt.desc}
                  onClick={() => patch({ enabled: true, concertHall: opt.id })}
                  className={`rounded-lg border px-2 py-1 text-[10px] font-medium transition ${
                    active || (!dspState.enabled && opt.id === 'off')
                      ? isLight
                        ? 'border-sky-600/40 bg-sky-500/15 text-sky-800'
                        : 'border-sky-500/45 bg-sky-500/20 text-sky-200'
                      : chipOff
                  }`}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>
        </div>

        <div className={`${card} space-y-2`}>
          <div className="flex items-center gap-1.5">
            <Volume2 className={`h-3.5 w-3.5 ${isLight ? 'text-amber-600' : 'text-amber-400'}`} />
            <span className={`font-medium ${heading}`}>Subão Trio Goiano</span>
          </div>
          <div className="grid grid-cols-3 gap-1">
            {SUBAO_OPTIONS.map((opt) => {
              const active = dspState.enabled && dspState.subaoMode === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  title={opt.desc}
                  onClick={() => patch({ enabled: true, subaoMode: opt.id })}
                  className={`rounded-lg border px-1.5 py-1 text-[10px] font-medium transition ${
                    active || (!dspState.enabled && opt.id === 'off')
                      ? isLight
                        ? 'border-amber-600/45 bg-amber-500/20 text-amber-900'
                        : 'border-amber-400/50 bg-amber-500/20 text-amber-200'
                      : chipOff
                  }`}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>
          <p className={`text-[9.5px] leading-snug ${subText}`}>
            Reforço sub 42–55 Hz + harmônico quente (&lt;95 Hz) com proteção sub-sônica 28 Hz.
          </p>
        </div>
      </div>

      {/* Tuc-Tuc do Médio (Paredão) */}
      <div className={`${amberCard} space-y-2`}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            <Zap className={`h-3.5 w-3.5 ${isLight ? 'text-amber-700' : 'text-amber-400'}`} />
            <span className={`font-semibold ${isLight ? 'text-amber-950' : 'text-amber-200'}`}>
              Tuc-Tuc do Médio (Paredão)
            </span>
            <button
              type="button"
              onClick={() => patch({ enabled: true, tucEnabled: !dspState.tucEnabled })}
              className={`rounded-full border px-2 py-0.5 text-[9.5px] font-semibold ${
                dspState.enabled && dspState.tucEnabled
                  ? isLight
                    ? 'border-amber-600/50 bg-amber-500/25 text-amber-950'
                    : 'border-amber-400/50 bg-amber-500/25 text-amber-200'
                  : chipOff
              }`}
            >
              {dspState.enabled && dspState.tucEnabled ? 'ON' : 'OFF'}
            </button>
          </div>
          <div className="flex flex-wrap items-center gap-1">
            {TUC_QUICK.map((hz) => (
              <button
                key={hz}
                type="button"
                onClick={() => patch({ enabled: true, tucEnabled: true, tucFreq: hz })}
                className={`rounded-md border px-1.5 py-0.5 font-mono text-[9.5px] ${
                  dspState.tucFreq === hz && dspState.tucEnabled
                    ? isLight
                      ? 'border-amber-600/60 bg-amber-500/25 text-amber-950 font-semibold'
                      : 'border-amber-400/55 bg-amber-500/25 text-amber-200'
                    : chipOff
                }`}
              >
                {hz}Hz
              </button>
            ))}
          </div>
        </div>
        <p className={`text-[10px] leading-snug ${isLight ? 'text-amber-900/80' : 'text-amber-100/75'}`}>
          160–200 Hz: médio encorpado (12&quot;/15&quot;) · 250–315 Hz: tuc-tuc seco clássico dos paredões.
        </p>
        <div className="space-y-2">
          <LogFreqControl
            label="Frequência do Tuc-Tuc"
            value={dspState.tucFreq}
            min={100}
            max={450}
            accentClass="accent-amber-500"
            isLight={isLight}
            onChange={(hz) => patch({ enabled: true, tucEnabled: true, tucFreq: hz })}
          />
          <div className={`grid grid-cols-2 gap-3 font-mono text-[10px] ${isLight ? 'text-amber-950' : 'text-zinc-300'}`}>
            <label className="space-y-1">
              <span className="flex justify-between">
                <span>Ganho</span>
                <span className={isLight ? 'text-amber-800 font-semibold' : 'text-amber-300'}>
                  {dspState.tucGain > 0 ? `+${dspState.tucGain.toFixed(1)}` : dspState.tucGain.toFixed(1)} dB
                </span>
              </span>
              <input
                type="range"
                min={-6}
                max={10}
                step={0.5}
                value={dspState.tucGain}
                onChange={(e) => patch({ enabled: true, tucEnabled: true, tucGain: Number(e.target.value) })}
                className="w-full accent-amber-500"
                style={{ touchAction: 'none' }}
              />
            </label>
            <label className="space-y-1">
              <span className="flex justify-between">
                <span>Q (foco)</span>
                <span className={isLight ? 'text-amber-800 font-semibold' : 'text-amber-300'}>
                  {dspState.tucQ.toFixed(1)}
                </span>
              </span>
              <input
                type="range"
                min={0.8}
                max={5.0}
                step={0.1}
                value={dspState.tucQ}
                onChange={(e) => patch({ enabled: true, tucEnabled: true, tucQ: Number(e.target.value) })}
                className="w-full accent-amber-500"
                style={{ touchAction: 'none' }}
              />
            </label>
          </div>
        </div>
      </div>

      {/* Crossover HPF / LPF (Full Range + Way Presets) */}
      <div className={`${card} space-y-2.5`}>
        <div className="flex flex-wrap items-center justify-between gap-1.5">
          <div className="flex items-center gap-1.5">
            <Radio className={`h-3.5 w-3.5 ${isLight ? 'text-sky-600' : 'text-sky-400'}`} />
            <span className={`font-medium ${heading}`}>Crossover Full-Range (Vias)</span>
          </div>
          <div className="flex flex-wrap gap-1">
            {CROSSOVER_WAY_PRESETS.map((wp) => (
              <button
                key={wp.id}
                type="button"
                onClick={() =>
                  patch({
                    enabled: true,
                    hpfEnabled: wp.hpfEnabled,
                    hpfFreq: wp.hpfFreq,
                    hpfSlope: wp.hpfSlope,
                    lpfEnabled: wp.lpfEnabled,
                    lpfFreq: wp.lpfFreq,
                    lpfSlope: wp.lpfSlope,
                  })
                }
                className={`rounded-md border px-1.5 py-0.5 text-[9.5px] font-medium transition ${chipOff}`}
              >
                {wp.label}
              </button>
            ))}
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <span className={`font-medium ${heading}`}>HPF (Corte Baixo)</span>
              <div className="flex items-center gap-1">
                {([12, 24] as const).map((sl) => (
                  <button
                    key={sl}
                    type="button"
                    onClick={() => patch({ enabled: true, hpfEnabled: true, hpfSlope: sl })}
                    className={`rounded border px-1.5 py-0.5 font-mono text-[9.5px] ${
                      dspState.hpfSlope === sl
                        ? isLight
                          ? 'border-sky-600/40 bg-sky-500/15 text-sky-800'
                          : 'border-sky-500/40 bg-sky-500/25 text-sky-200'
                        : chipOff
                    }`}
                  >
                    {sl}dB
                  </button>
                ))}
                <button
                  type="button"
                  onClick={() => patch({ enabled: true, hpfEnabled: !dspState.hpfEnabled })}
                  className={`rounded-full border px-2 py-0.5 text-[9.5px] font-semibold ${
                    dspState.enabled && dspState.hpfEnabled
                      ? isLight
                        ? 'border-emerald-600/40 bg-emerald-500/15 text-emerald-700'
                        : 'border-emerald-500/40 bg-emerald-500/20 text-emerald-300'
                      : chipOff
                  }`}
                >
                  {dspState.enabled && dspState.hpfEnabled ? 'ON' : 'OFF'}
                </button>
              </div>
            </div>
            <LogFreqControl
              value={dspState.hpfFreq}
              min={20}
              max={16000}
              accentClass="accent-sky-500"
              isLight={isLight}
              onChange={(hz) => patch({ enabled: true, hpfEnabled: true, hpfFreq: hz })}
            />
          </div>

          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <span className={`font-medium ${heading}`}>LPF (Corte Alto)</span>
              <div className="flex items-center gap-1">
                {([12, 24] as const).map((sl) => (
                  <button
                    key={sl}
                    type="button"
                    onClick={() => patch({ enabled: true, lpfEnabled: true, lpfSlope: sl })}
                    className={`rounded border px-1.5 py-0.5 font-mono text-[9.5px] ${
                      dspState.lpfSlope === sl
                        ? isLight
                          ? 'border-sky-600/40 bg-sky-500/15 text-sky-800'
                          : 'border-sky-500/40 bg-sky-500/25 text-sky-200'
                        : chipOff
                    }`}
                  >
                    {sl}dB
                  </button>
                ))}
                <button
                  type="button"
                  onClick={() => patch({ enabled: true, lpfEnabled: !dspState.lpfEnabled })}
                  className={`rounded-full border px-2 py-0.5 text-[9.5px] font-semibold ${
                    dspState.enabled && dspState.lpfEnabled
                      ? isLight
                        ? 'border-emerald-600/40 bg-emerald-500/15 text-emerald-700'
                        : 'border-emerald-500/40 bg-emerald-500/20 text-emerald-300'
                      : chipOff
                  }`}
                >
                  {dspState.enabled && dspState.lpfEnabled ? 'ON' : 'OFF'}
                </button>
              </div>
            </div>
            <LogFreqControl
              value={dspState.lpfFreq}
              min={40}
              max={20000}
              accentClass="accent-sky-500"
              isLight={isLight}
              onChange={(hz) => patch({ enabled: true, lpfEnabled: true, lpfFreq: hz })}
            />
          </div>
        </div>
      </div>

      {/* 3-Band Parametric EQ (Logarithmic + Exact Hz) */}
      <div className={`${card} space-y-2.5`}>
        <div className={`font-medium ${heading}`}>EQ Paramétrico (3 Bandas Livres — Ajuste Fino Log)</div>
        <div className="space-y-2.5">
          {([0, 1, 2] as const).map((idx) => {
            const b = dspState.parametric[idx];
            const on = dspState.enabled && b.enabled;
            return (
              <div
                key={idx}
                className={`rounded-lg border p-2 space-y-2 ${
                  isLight ? 'border-slate-900/10 bg-white/70' : 'border-white/[0.06] bg-black/25'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <button
                    type="button"
                    onClick={() => patchParam(idx, { enabled: !b.enabled })}
                    className={`rounded-md border px-2 py-0.5 font-mono text-[10px] font-semibold ${
                      on
                        ? isLight
                          ? 'border-emerald-600/40 bg-emerald-500/15 text-emerald-700'
                          : 'border-emerald-500/45 bg-emerald-500/20 text-emerald-300'
                        : chipOff
                    }`}
                  >
                    P{idx + 1} · {on ? 'ON' : 'OFF'}
                  </button>
                  <span className={`font-mono text-[10px] ${subText}`}>
                    {fmtFreq(b.freq)} Hz · {b.gain > 0 ? `+${b.gain.toFixed(1)}` : b.gain.toFixed(1)} dB · Q {b.q.toFixed(1)}
                  </span>
                </div>
                <LogFreqControl
                  value={b.freq}
                  min={20}
                  max={20000}
                  accentClass="accent-emerald-500"
                  isLight={isLight}
                  onChange={(hz) => patchParam(idx, { enabled: true, freq: hz })}
                />
                <div className={`grid grid-cols-2 gap-3 font-mono text-[10px] ${subText}`}>
                  <label className="space-y-0.5">
                    <span className="flex justify-between">
                      <span>Ganho</span>
                      <span className={heading}>{b.gain > 0 ? `+${b.gain.toFixed(1)}` : b.gain.toFixed(1)} dB</span>
                    </span>
                    <input
                      type="range"
                      min={-12}
                      max={12}
                      step={0.5}
                      value={b.gain}
                      onChange={(e) => patchParam(idx, { enabled: true, gain: Number(e.target.value) })}
                      className="w-full accent-emerald-500"
                      style={{ touchAction: 'none' }}
                    />
                  </label>
                  <label className="space-y-0.5">
                    <span className="flex justify-between">
                      <span>Q (largura)</span>
                      <span className={heading}>{b.q.toFixed(1)}</span>
                    </span>
                    <input
                      type="range"
                      min={0.4}
                      max={8}
                      step={0.1}
                      value={b.q}
                      onChange={(e) => patchParam(idx, { enabled: true, q: Number(e.target.value) })}
                      className="w-full accent-emerald-500"
                      style={{ touchAction: 'none' }}
                    />
                  </label>
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* Limiter Anti-Clip + Real Waveform Scope */}
      <div className={`${card} space-y-2`}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            <Shield className={`h-3.5 w-3.5 ${isLight ? 'text-emerald-600' : 'text-emerald-400'}`} />
            <span className={`font-medium ${heading}`}>Limiter Anti-Clip &amp; Monitor de Onda</span>
          </div>
          <div className="flex items-center gap-2 font-mono text-[10px]">
            <span className={subText}>
              Peak{' '}
              <span className={diag.status === 'clipping' ? 'text-red-400 font-semibold' : heading}>
                {diag.peakDb <= -60 ? '-∞' : `${diag.peakDb.toFixed(1)}`}dBFS
              </span>
            </span>
            <button
              type="button"
              onClick={() => patch({ enabled: true, limiterEnabled: !dspState.limiterEnabled })}
              className={`rounded-full border px-2 py-0.5 text-[9.5px] font-semibold ${
                dspState.enabled && dspState.limiterEnabled
                  ? isLight
                    ? 'border-emerald-600/40 bg-emerald-500/15 text-emerald-700'
                    : 'border-emerald-500/40 bg-emerald-500/20 text-emerald-300'
                  : chipOff
              }`}
            >
              {dspState.enabled && dspState.limiterEnabled ? 'ON' : 'OFF'}
            </button>
          </div>
        </div>

        {/* Mini GR bar */}
        <div className={`flex items-center gap-2 font-mono text-[9.5px] ${subText}`}>
          <span>GR</span>
          <div className={`h-1.5 flex-1 overflow-hidden rounded-full ${isLight ? 'bg-slate-900/10' : 'bg-white/[0.08]'}`}>
            <div
              className={`h-full transition-[width] duration-100 ${
                diag.status === 'clipping' ? 'bg-red-500' : 'bg-amber-400'
              }`}
              style={{ width: `${Math.min(100, (diag.grDb / 18) * 100)}%` }}
            />
          </div>
          <span className="w-12 text-right tabular-nums text-amber-400">-{diag.grDb.toFixed(1)}dB</span>
        </div>

        {/* Live Limiter Oscilloscope (with red Threshold ceiling lines) */}
        <div className="preserve-dark rounded-lg border border-white/[0.08] bg-[#060A10] p-1">
          <canvas ref={scopeCanvasRef} className="w-full h-[54px] block rounded" />
        </div>

        <div className={`grid grid-cols-3 gap-2 font-mono text-[10px] ${subText}`}>
          <label className="space-y-1">
            <span className="flex justify-between">
              <span>Thresh</span>
              <span className={heading}>{dspState.limiterThreshold.toFixed(1)}dB</span>
            </span>
            <input
              type="range"
              min={-24}
              max={0}
              step={0.5}
              value={dspState.limiterThreshold}
              onChange={(e) => patch({ enabled: true, limiterEnabled: true, limiterThreshold: Number(e.target.value) })}
              className="w-full accent-emerald-500"
              style={{ touchAction: 'none' }}
            />
          </label>
          <label className="space-y-1">
            <span className="flex justify-between">
              <span>Ratio</span>
              <span className={heading}>{dspState.limiterRatio}:1</span>
            </span>
            <input
              type="range"
              min={2}
              max={20}
              step={1}
              value={dspState.limiterRatio}
              onChange={(e) => patch({ enabled: true, limiterEnabled: true, limiterRatio: Number(e.target.value) })}
              className="w-full accent-emerald-500"
              style={{ touchAction: 'none' }}
            />
          </label>
          <label className="space-y-1">
            <span className="flex justify-between">
              <span>Release</span>
              <span className={heading}>{Math.round(dspState.limiterRelease * 1000)}ms</span>
            </span>
            <input
              type="range"
              min={0.03}
              max={0.5}
              step={0.01}
              value={dspState.limiterRelease}
              onChange={(e) => patch({ enabled: true, limiterEnabled: true, limiterRelease: Number(e.target.value) })}
              className="w-full accent-emerald-500"
              style={{ touchAction: 'none' }}
            />
          </label>
        </div>
      </div>
    </div>
  );
}
