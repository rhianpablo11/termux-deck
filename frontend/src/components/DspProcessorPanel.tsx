import { useEffect, useRef, useState } from 'react';
import {
  Activity,
  ChevronDown,
  HelpCircle,
  Minus,
  Plus,
  Radio,
  RotateCcw,
  Shield,
  Sparkles,
  Zap,
} from 'lucide-react';
import {
  CONCERT_HALL_OPTIONS,
  CROSSOVER_WAY_PRESETS,
  DEFAULT_DSP_STATE,
  DEFAULT_PARAMETRIC_BANDS,
  DEFAULT_WAYS,
  DSP_PRESETS,
  estimateResponseCurveDb,
  estimateWayCurveDb,
  LIMITER_WAY_PRESETS,
  PARAMETRIC_ROLE_LABELS,
  SUBAO_OPTIONS,
  type AudioEngineGraph,
  type DspState,
  type EqState,
  type LimiterDiagnostics,
  type ParametricBand,
  type WayChannel,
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

type DspSection = 'ways' | 'tuc' | 'param' | 'reverb' | 'limiter';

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

function nearestCurveIdx(hz: number): number {
  const ratio = Math.log(Math.max(20, Math.min(20000, hz)) / 20) / Math.log(20000 / 20);
  return Math.max(0, Math.min(CURVE_POINTS - 1, Math.round(ratio * (CURVE_POINTS - 1))));
}

/**
 * Controle logarítmico + input numérico com rascunho local para evitar
 * que o valor salte para 20 Hz enquanto o usuário ainda está digitando.
 */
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
  const [draft, setDraft] = useState(String(Math.round(value)));
  const [editing, setEditing] = useState(false);

  useEffect(() => {
    if (!editing) setDraft(String(Math.round(value)));
  }, [value, editing]);

  const step = adaptiveStep(value);
  const clamp = (v: number) => Math.max(min, Math.min(max, Math.round(v)));

  const commitDraft = () => {
    setEditing(false);
    const parsed = Number(draft.replace(',', '.'));
    if (Number.isFinite(parsed) && parsed > 0) {
      const next = clamp(parsed);
      setDraft(String(next));
      if (next !== Math.round(value)) onChange(next);
    } else {
      setDraft(String(Math.round(value)));
    }
  };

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
            className={`flex h-9 w-9 sm:h-6 sm:w-6 items-center justify-center rounded-lg sm:rounded border text-xs sm:text-[10px] transition select-none active:scale-95 ${
              isLight
                ? 'border-slate-300 bg-white text-slate-700 hover:bg-slate-100'
                : 'border-white/[0.12] bg-white/[0.06] text-zinc-200 hover:bg-white/[0.12]'
            }`}
            title={`-${step} Hz`}
          >
            <Minus className="h-3.5 w-3.5 sm:h-2.5 sm:w-2.5" />
          </button>
          <input
            type="text"
            inputMode="numeric"
            value={draft}
            onFocus={() => setEditing(true)}
            onBlur={commitDraft}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                (e.target as HTMLInputElement).blur();
              } else if (e.key === 'Escape') {
                setEditing(false);
                setDraft(String(Math.round(value)));
                (e.target as HTMLInputElement).blur();
              }
            }}
            onChange={(e) => {
              const raw = e.target.value.replace(/[^\d]/g, '');
              setDraft(raw);
              if (raw) {
                const n = Number(raw);
                if (Number.isFinite(n) && n >= min && n <= max) {
                  onChange(Math.round(n));
                }
              }
            }}
            className={`w-[72px] sm:w-16 rounded-lg sm:rounded border px-2 sm:px-1.5 py-1.5 sm:py-0.5 text-center font-mono text-base sm:text-[10.5px] tabular-nums outline-none ${
              isLight
                ? 'border-slate-300 bg-white text-slate-900 focus:border-emerald-500'
                : 'border-white/[0.14] bg-black/40 text-zinc-100 focus:border-emerald-500'
            }`}
            aria-label={label ? `${label} (Hz)` : 'Frequência (Hz)'}
          />
          <span className={`font-mono text-[10px] sm:text-[9.5px] ${isLight ? 'text-slate-500' : 'text-zinc-400'}`}>Hz</span>
          <button
            type="button"
            onClick={() => onChange(clamp(value + step))}
            className={`flex h-9 w-9 sm:h-6 sm:w-6 items-center justify-center rounded-lg sm:rounded border text-xs sm:text-[10px] transition select-none active:scale-95 ${
              isLight
                ? 'border-slate-300 bg-white text-slate-700 hover:bg-slate-100'
                : 'border-white/[0.12] bg-white/[0.06] text-zinc-200 hover:bg-white/[0.12]'
            }`}
            title={`+${step} Hz`}
          >
            <Plus className="h-3.5 w-3.5 sm:h-2.5 sm:w-2.5" />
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
        style={{ touchAction: 'pan-y' }}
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
  const cachedCurveRef = useRef<Float32Array>(new Float32Array(CURVE_POINTS));
  const cachedWayCurvesRef = useRef<Float32Array[]>([]);
  const limHistoryRef = useRef<{ peakDb: number; grDb: number; clipping: boolean }[]>([]);

  const [activeSection, setActiveSection] = useState<DspSection>('ways');
  const [showGuide, setShowGuide] = useState(false);
  const [expandedWay, setExpandedWay] = useState<string | null>(null);
  const [selectedParamIdx, setSelectedParamIdx] = useState<number>(0);
  const [wayGrs, setWayGrs] = useState<number[]>([0, 0, 0, 0, 0]);
  const [diag, setDiag] = useState<{
    grDb: number;
    peakDb: number;
    status: LimiterDiagnostics['status'];
  }>({ grDb: 0, peakDb: -90, status: 'clean' });

  const stateRef = useRef({ engine, eqState, dspState, volume, activeSection });
  stateRef.current = { engine, eqState, dspState, volume, activeSection };

  // Precompute frequency response curves ONLY when parameters change (saves CPU on phones!)
  useEffect(() => {
    cachedCurveRef.current = engine
      ? engine.computeResponseCurve(CURVE_FREQS)
      : estimateResponseCurveDb(CURVE_FREQS, eqState, dspState, volume);
    if (dspState.enabled && dspState.multiWayEnabled) {
      cachedWayCurvesRef.current = engine
        ? engine.computeWayCurves(CURVE_FREQS)
        : dspState.ways.map((wy) => estimateWayCurveDb(CURVE_FREQS, wy));
    } else {
      cachedWayCurvesRef.current = [];
    }
  }, [engine, eqState, dspState, volume]);

  useEffect(() => {
    let rafId: number | null = null;
    let lastDiagTs = 0;

    const drawLimiterMonitor = (
      hist: { peakDb: number; grDb: number; clipping: boolean }[],
      threshDb: number,
      limOn: boolean
    ) => {
      const sc = scopeCanvasRef.current;
      if (!sc) return;
      const ctx = sc.getContext('2d');
      if (!ctx) return;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const w = sc.clientWidth || 300;
      const h = sc.clientHeight || 108;
      if (sc.width !== Math.round(w * dpr) || sc.height !== Math.round(h * dpr)) {
        sc.width = Math.round(w * dpr);
        sc.height = Math.round(h * dpr);
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.fillStyle = '#060A10';
      ctx.fillRect(0, 0, w, h);

      const padL = 28;
      const padR = 8;
      const padT = 16;
      const padB = 8;
      const iw = w - padL - padR;
      const ih = h - padT - padB;
      const minDb = -48;
      const yForDb = (db: number) =>
        padT + ((0 - Math.max(minDb, Math.min(0, db))) / (0 - minDb)) * ih;

      // Danger zone tint above Threshold
      if (limOn) {
        const yT = yForDb(threshDb);
        ctx.fillStyle = 'rgba(248,113,113,0.10)';
        ctx.fillRect(padL, padT, iw, Math.max(0, yT - padT));
      }

      // Calibrated dBFS grid
      ctx.font = '8.5px ui-monospace, SFMono-Regular, Menlo, monospace';
      for (const db of [0, -6, -12, -24, -36]) {
        const y = Math.round(yForDb(db)) + 0.5;
        ctx.strokeStyle = db === 0 ? 'rgba(248,113,113,0.28)' : 'rgba(148,163,184,0.13)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(padL, y);
        ctx.lineTo(padL + iw, y);
        ctx.stroke();
        ctx.fillStyle = 'rgba(148,163,184,0.72)';
        ctx.fillText(db === 0 ? ' 0' : `${db}`, 2, y + 3);
      }

      // Rolling signal envelope (bottom-up from -48 dBFS)
      const maxPts = 140;
      const colW = iw / (maxPts - 1);
      if (hist.length > 1) {
        const startOffset = maxPts - hist.length;
        const sigGrad = ctx.createLinearGradient(0, padT, 0, padT + ih);
        sigGrad.addColorStop(0, 'rgba(52,211,153,0.48)');
        sigGrad.addColorStop(1, 'rgba(52,211,153,0.06)');

        ctx.beginPath();
        ctx.moveTo(padL + startOffset * colW, padT + ih);
        for (let i = 0; i < hist.length; i++) {
          const x = padL + (startOffset + i) * colW;
          const y = yForDb(hist[i].peakDb);
          ctx.lineTo(x, y);
        }
        ctx.lineTo(padL + (maxPts - 1) * colW, padT + ih);
        ctx.closePath();
        ctx.fillStyle = sigGrad;
        ctx.fill();

        // Envelope outline (turns red where clipping happened)
        ctx.lineWidth = 1.6;
        for (let i = 1; i < hist.length; i++) {
          const x0 = padL + (startOffset + i - 1) * colW;
          const y0 = yForDb(hist[i - 1].peakDb);
          const x1 = padL + (startOffset + i) * colW;
          const y1 = yForDb(hist[i].peakDb);
          ctx.strokeStyle = hist[i].clipping
            ? '#f87171'
            : hist[i].grDb > 0.3
            ? '#fbbf24'
            : '#34d399';
          ctx.beginPath();
          ctx.moveTo(x0, y0);
          ctx.lineTo(x1, y1);
          ctx.stroke();
        }

        // Amber/Red Gain-Reduction (GR) curtain dropping DOWN from 0 dB!
        const grGrad = ctx.createLinearGradient(0, padT, 0, padT + ih * 0.7);
        grGrad.addColorStop(0, 'rgba(251,191,36,0.62)');
        grGrad.addColorStop(1, 'rgba(248,113,113,0.18)');
        ctx.beginPath();
        ctx.moveTo(padL + startOffset * colW, padT);
        let anyGr = false;
        for (let i = 0; i < hist.length; i++) {
          const g = hist[i].grDb;
          if (g > 0.15) anyGr = true;
          const x = padL + (startOffset + i) * colW;
          const y = padT + Math.min(ih, (g / 24) * ih);
          ctx.lineTo(x, y);
        }
        ctx.lineTo(padL + (maxPts - 1) * colW, padT);
        ctx.closePath();
        if (anyGr) {
          ctx.fillStyle = grGrad;
          ctx.fill();
          ctx.strokeStyle = '#fbbf24';
          ctx.lineWidth = 1.4;
          ctx.beginPath();
          for (let i = 0; i < hist.length; i++) {
            const x = padL + (startOffset + i) * colW;
            const y = padT + Math.min(ih, (hist[i].grDb / 24) * ih);
            if (i === 0) ctx.moveTo(x, y);
            else ctx.lineTo(x, y);
          }
          ctx.stroke();
        }
      } else {
        ctx.fillStyle = 'rgba(148,163,184,0.55)';
        ctx.font = '10px ui-sans-serif, system-ui, sans-serif';
        ctx.fillText('Reproduza uma música para ver o sinal e a atuação do Limiter...', padL + 10, padT + ih / 2 + 3);
      }

      // Threshold dashed line + clear tag
      if (limOn) {
        const yT = Math.round(yForDb(threshDb)) + 0.5;
        ctx.strokeStyle = 'rgba(248,113,113,0.88)';
        ctx.lineWidth = 1.2;
        ctx.setLineDash([5, 3]);
        ctx.beginPath();
        ctx.moveTo(padL, yT);
        ctx.lineTo(padL + iw, yT);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.font = '8.5px ui-monospace, SFMono-Regular, Menlo, monospace';
        ctx.fillStyle = '#fca5a5';
        ctx.fillText(`Teto ${threshDb.toFixed(1)} dB`, padL + 4, Math.max(padT + 9, yT - 3));
      }

      // Top-right legend
      ctx.font = '8px ui-monospace, SFMono-Regular, Menlo, monospace';
      ctx.fillStyle = '#34d399';
      ctx.fillText('SINAL', w - 122, 11);
      ctx.fillStyle = '#fbbf24';
      ctx.fillText('GR (ATUAÇÃO)', w - 88, 11);
      ctx.fillStyle = '#f87171';
      ctx.fillText('TETO', w - 28, 11);
    };

    const drawSmaart = (freqData: Uint8Array | null) => {
      const canvas = smaartCanvasRef.current;
      if (!canvas) return;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      const { engine: eng, eqState: eq, dspState: dsp, volume: vol } = stateRef.current;

      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const w = canvas.clientWidth || 320;
      const h = canvas.clientHeight || 148;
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
        fill.addColorStop(0, 'rgba(56,189,248,0.22)');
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
        ctx.strokeStyle = 'rgba(251,191,36,0.42)';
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

      // Draw individual colored curves for 5-way parallel rack (cached!)
      if (dsp.enabled && dsp.multiWayEnabled) {
        const anySolo = dsp.ways.some((wy) => wy.solo);
        const wayCurves = cachedWayCurvesRef.current;
        dsp.ways.forEach((wy, idx) => {
          const audible = anySolo ? wy.solo : wy.enabled;
          const c = wayCurves[idx];
          if (!c) return;
          ctx.beginPath();
          for (let i = 0; i < CURVE_POINTS; i++) {
            const x = xForFreq(CURVE_FREQS[i]);
            const y = yForDb(c[i]);
            if (i === 0) ctx.moveTo(x, y);
            else ctx.lineTo(x, y);
          }
          ctx.strokeStyle = wy.color;
          ctx.globalAlpha = audible ? 0.92 : 0.16;
          ctx.lineWidth = audible ? 1.8 : 1.0;
          ctx.stroke();
        });
        ctx.globalAlpha = 1;
      }

      // Transfer Function curve (cached — recomputed only when params change!)
      const curve = cachedCurveRef.current;
      ctx.beginPath();
      for (let i = 0; i < CURVE_POINTS; i++) {
        const x = xForFreq(CURVE_FREQS[i]);
        const y = yForDb(curve[i]);
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.strokeStyle = dsp.enabled ? (dsp.multiWayEnabled ? 'rgba(52,211,153,0.65)' : '#34d399') : '#64748b';
      ctx.lineWidth = dsp.multiWayEnabled ? 1.4 : 2.1;
      ctx.stroke();

      // Plot markers ON the actual resulting curve (no floating dots!)
      const drawDot = (hz: number, color: string, tag: string) => {
        const idx = nearestCurveIdx(hz);
        const x = xForFreq(hz);
        const y = yForDb(curve[idx]);
        ctx.fillStyle = color;
        ctx.beginPath();
        ctx.arc(x, y, 3.2, 0, Math.PI * 2);
        ctx.fill();
        ctx.font = '8px ui-monospace, SFMono-Regular, Menlo, monospace';
        ctx.fillText(tag, Math.min(w - 22, x + 4), Math.max(padT + 8, Math.min(padT + ih - 4, y - 4)));
      };
      if (dsp.enabled) {
        if (!dsp.multiWayEnabled && dsp.hpfEnabled) drawDot(dsp.hpfFreq, '#38bdf8', 'HPF');
        if (!dsp.multiWayEnabled && dsp.lpfEnabled) drawDot(dsp.lpfFreq, '#38bdf8', 'LPF');
        if (dsp.tucEnabled) drawDot(dsp.tucFreq, '#fbbf24', 'TUC');
        dsp.parametric.forEach((b, i) => {
          if (b.enabled && Math.abs(b.gain) > 0.2) drawDot(b.freq, '#a78bfa', `P${i + 1}`);
        });
      }

      ctx.font = '8.5px ui-monospace, SFMono-Regular, Menlo, monospace';
      ctx.fillStyle = '#38bdf8';
      ctx.fillText('RTA', w - 72, 18);
      ctx.fillStyle = '#34d399';
      ctx.fillText(dsp.multiWayEnabled ? 'EQ' : 'CURVA', w - 42, 18);
    };

    if (!playing || !engine) {
      drawSmaart(null);
      drawLimiterMonitor(limHistoryRef.current, dspState.limiterThreshold, dspState.enabled && dspState.limiterEnabled);
      setDiag({ grDb: 0, peakDb: -90, status: 'clean' });
      setWayGrs([0, 0, 0, 0, 0]);
      return;
    }

    const isCoarse =
      typeof window !== 'undefined' &&
      window.matchMedia &&
      window.matchMedia('(pointer: coarse)').matches;
    const minFrameMs = isCoarse ? 33 : 0; // ~30 FPS on phones to prevent audio stutter
    let lastFrameTs = 0;
    let lastHistTs = 0;

    const freqData = new Uint8Array(engine.analyser.frequencyBinCount);
    const loop = (ts: number) => {
      if (document.hidden) {
        rafId = requestAnimationFrame(loop);
        return;
      }
      if (minFrameMs > 0 && ts - lastFrameTs < minFrameMs) {
        rafId = requestAnimationFrame(loop);
        return;
      }
      lastFrameTs = ts;
      const { engine: eng, dspState: dsp, activeSection: sec } = stateRef.current;
      if (eng) {
        eng.analyser.getByteFrequencyData(freqData);
        drawSmaart(freqData);
        const needDiag = ts - lastDiagTs > 120;
        const needHist = ts - lastHistTs > 45;
        if (sec === 'limiter' || needDiag) {
          const d = eng.getLimiterDiagnostics();
          if (needHist) {
            lastHistTs = ts;
            const hist = limHistoryRef.current;
            hist.push({
              peakDb: Math.max(-48, Math.min(0, d.peakDb)),
              grDb: Math.max(0, Math.min(24, d.grDb)),
              clipping: d.clipping,
            });
            if (hist.length > 140) hist.shift();
          }
          if (sec === 'limiter') {
            drawLimiterMonitor(
              limHistoryRef.current,
              dsp.limiterThreshold,
              dsp.enabled && dsp.limiterEnabled
            );
          }
          if (needDiag) {
            lastDiagTs = ts;
            setDiag({ grDb: d.grDb, peakDb: d.peakDb, status: d.status });
            if (dsp.enabled && dsp.multiWayEnabled && sec === 'ways') {
              setWayGrs(eng.getWayReductionsDb());
            }
          }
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
  const patchParam = (idx: number, p: Partial<ParametricBand>) => {
    const next = dspState.parametric.map((b, i) => (i === idx ? { ...b, ...p } : b));
    onChange({ ...dspState, enabled: true, parametric: next });
  };
  const patchWay = (idx: number, p: Partial<WayChannel>) => {
    const next = dspState.ways.map((w, i) => (i === idx ? { ...w, ...p } : w));
    onChange({ ...dspState, enabled: true, ways: next });
  };
  const handleResetDsp = () => {
    onChange({
      ...DEFAULT_DSP_STATE,
      parametric: DEFAULT_PARAMETRIC_BANDS.map((b) => ({ ...b })),
      ways: DEFAULT_WAYS.map((w) => ({ ...w })),
    });
  };

  // Theme tokens
  const card = isLight
    ? 'rounded-xl border border-slate-900/10 bg-slate-900/[0.03] p-2.5'
    : 'rounded-xl border border-white/[0.08] bg-white/[0.03] p-2.5';
  const subCard = isLight
    ? 'rounded-lg border border-slate-900/10 bg-white/80 p-2'
    : 'rounded-lg border border-white/[0.06] bg-black/25 p-2';
  const heading = isLight ? 'text-slate-900' : 'text-zinc-100';
  const subText = isLight ? 'text-slate-600' : 'text-zinc-400';
  const chipOff = isLight
    ? 'border-slate-900/10 bg-white/80 text-slate-600 hover:bg-white hover:text-slate-900'
    : 'border-white/[0.08] bg-white/[0.04] text-zinc-400 hover:text-zinc-100';
  const activeParamCount = dspState.parametric.filter((b) => b.enabled && Math.abs(b.gain) > 0.05).length;
  const activeWaysCount = dspState.ways.filter((w) => w.enabled).length;
  const activeBand = dspState.parametric[selectedParamIdx] || dspState.parametric[0];

  const menuTabs: { id: DspSection; label: string; badge?: string; icon: typeof Radio }[] = [
    {
      id: 'ways',
      label: '5 Vias',
      badge: dspState.multiWayEnabled ? `${activeWaysCount}/5` : dspState.hpfEnabled || dspState.lpfEnabled ? '1V' : undefined,
      icon: Radio,
    },
    {
      id: 'tuc',
      label: 'Tuc-Tuc',
      badge: dspState.tucEnabled || dspState.subaoMode !== 'off' ? 'ON' : undefined,
      icon: Zap,
    },
    {
      id: 'param',
      label: 'Param 6B',
      badge: activeParamCount > 0 ? String(activeParamCount) : undefined,
      icon: Activity,
    },
    {
      id: 'reverb',
      label: 'Ambiente',
      badge: dspState.concertHall !== 'off' ? 'ON' : undefined,
      icon: Sparkles,
    },
    {
      id: 'limiter',
      label: 'Limiter',
      badge: diag.status === 'clipping' ? 'CLIP' : dspState.limiterEnabled ? 'ON' : undefined,
      icon: Shield,
    },
  ];

  return (
    <div className="space-y-3 text-xs">
      {/* Header + Status + Reset */}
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

        <div className="flex items-center gap-1.5 font-mono text-[10px]">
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
              ? 'CLIP · ONDA Q.'
              : diag.status === 'limiting'
              ? `LIM -${diag.grDb.toFixed(1)}dB`
              : 'LIMPO'}
          </span>
          <button
            type="button"
            onClick={() => setShowGuide((v) => !v)}
            className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 font-sans font-medium transition select-none active:scale-95 ${
              showGuide
                ? isLight
                  ? 'border-sky-600/45 bg-sky-500/15 text-sky-800'
                  : 'border-sky-500/45 bg-sky-500/20 text-sky-200'
                : chipOff
            }`}
            title="Como regular cada ajuste do DSP"
          >
            <HelpCircle className="h-3 w-3" />
            Guia
          </button>
          <button
            type="button"
            onClick={handleResetDsp}
            className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 font-sans font-medium transition select-none active:scale-95 ${chipOff}`}
            title="Resetar todas as configurações do DSP"
          >
            <RotateCcw className="h-3 w-3" />
            Reset
          </button>
        </div>
      </div>

      {/* Collapsible DSP & Limiter Tuning Guide */}
      {showGuide && (
        <div
          className={`rounded-xl border p-3 space-y-2 text-[10.5px] leading-relaxed ${
            isLight
              ? 'border-sky-600/25 bg-sky-500/[0.07] text-slate-700'
              : 'border-sky-500/25 bg-sky-500/[0.08] text-zinc-200'
          }`}
        >
          <div className="flex items-center justify-between gap-2">
            <span className={`font-semibold ${isLight ? 'text-sky-900' : 'text-sky-200'}`}>
              Guia rápido: como regular o DSP &amp; Limiter
            </span>
            <button
              type="button"
              onClick={() => setShowGuide(false)}
              className={`text-[10px] underline ${subText}`}
            >
              Fechar
            </button>
          </div>
          <ul className="space-y-1.5 list-disc pl-4">
            <li>
              <b>5 Vias &amp; Crossover:</b> <b>HPF</b> corta graves abaixo da frequência (protege drivers/tweeters). <b>LPF</b> corta agudos acima (limpa o grave). Use <b>24 dB</b> (Linkwitz-Riley) para corte mais firme sem pico extra. Na Mesa 5 Vias, toque em <b>S</b> para ouvir uma via isolada.
            </li>
            <li>
              <b>Tuc-Tuc &amp; Subão:</b> <b>160–200 Hz</b> reforça o médio encorpado (12&quot;/15&quot;); <b>250–315 Hz</b> entrega o estalo seco clássico dos paredões. O <b>Q</b> controla a largura (Q alto = mais focado/seco).
            </li>
            <li>
              <b>Paramétrico (6 Bandas):</b> ajuste fino livre de 20 Hz a 20 kHz. Use <b>Ganho negativo</b> (ex.: -3 dB) para limpar voz embolada ou excesso de chiado antes de aumentar o grave.
            </li>
            <li>
              <b>Ambiente / Reverb:</b> <b>Pre-delay</b> segura o eco por alguns ms para não perder a nitidez da voz; o slider <b>Mix %</b> controla a quantidade de salão.
            </li>
            <li>
              <b>Limiter (Teto / Trava / Soltura):</b> <b>Threshold (Teto)</b> define em qual dB o limiter começa a segurar os picos; <b>Ratio (Trava)</b> define a força (16:1–20:1 protege como parede); <b>Release (Soltura)</b> define o tempo p/ voltar ao normal (lento no grave ~200 ms, rápido no agudo ~65 ms). No gráfico, a <b>faixa âmbar descendo do topo (GR)</b> mostra exatamente quando o limiter atuou.
            </li>
          </ul>
        </div>
      )}

      {/* Quick DSP presets (scrollable 1-row on mobile) */}
      <div className="flex flex-nowrap overflow-x-auto no-scrollbar sm:flex-wrap gap-1.5 pb-0.5">
        {DSP_PRESETS.map((p) => (
          <button
            key={p.id}
            type="button"
            onClick={() => onChange(p.state())}
            title={p.desc}
            className={`shrink-0 min-h-[34px] sm:min-h-0 rounded-full border px-3 sm:px-2.5 py-1 sm:py-0.5 text-[11px] sm:text-[10px] font-medium transition select-none active:scale-95 ${chipOff}`}
          >
            {p.label}
          </button>
        ))}
      </div>

      {/* Live Smaart RTA + Transfer Function / 5-Way Colored Curves */}
      <div className="preserve-dark rounded-xl border border-white/[0.1] bg-[#060A10] p-1.5 space-y-1">
        <canvas ref={smaartCanvasRef} className="w-full h-[146px] block rounded-lg" />
        {dspState.enabled && dspState.multiWayEnabled && (
          <div className="flex flex-wrap items-center justify-center gap-2 px-1 text-[9px] font-mono text-zinc-300">
            {dspState.ways.map((w) => {
              const anySolo = dspState.ways.some((x) => x.solo);
              const on = anySolo ? w.solo : w.enabled;
              return (
                <span key={w.id} className={`inline-flex items-center gap-1 ${on ? 'opacity-100' : 'opacity-35'}`}>
                  <span className="h-1.5 w-3 rounded-full" style={{ backgroundColor: w.color }} />
                  {w.shortLabel}
                </span>
              );
            })}
          </div>
        )}
      </div>

      {/* Compact Section Menu (1-row horizontal scroll on mobile) */}
      <div
        className={`flex flex-nowrap overflow-x-auto no-scrollbar sm:flex-wrap gap-1 rounded-xl border p-1 ${
          isLight ? 'border-slate-900/10 bg-slate-900/[0.04]' : 'border-white/[0.08] bg-black/30'
        }`}
      >
        {menuTabs.map(({ id, label, badge, icon: Icon }) => {
          const isAct = activeSection === id;
          return (
            <button
              key={id}
              type="button"
              onClick={() => setActiveSection(id)}
              className={`shrink-0 sm:flex-1 min-w-[78px] min-h-[36px] sm:min-h-0 inline-flex items-center justify-center gap-1 rounded-lg border px-2.5 sm:px-2 py-1.5 text-[11px] sm:text-[10.5px] font-medium transition select-none active:scale-95 ${
                isAct
                  ? isLight
                    ? 'border-emerald-600/35 bg-white text-emerald-700 shadow-sm'
                    : 'border-emerald-500/40 bg-emerald-500/20 text-emerald-300'
                  : 'border-transparent text-zinc-500 hover:text-zinc-200'
              }`}
            >
              <Icon className="h-3 w-3 shrink-0" />
              <span className="truncate">{label}</span>
              {badge && (
                <span
                  className={`rounded px-1 text-[8.5px] font-mono ${
                    badge === 'CLIP'
                      ? 'bg-red-500/25 text-red-400'
                      : isLight
                      ? 'bg-emerald-500/15 text-emerald-700'
                      : 'bg-white/10 text-zinc-200'
                  }`}
                >
                  {badge}
                </span>
              )}
            </button>
          );
        })}
      </div>

      {/* SECTION 1: 5-Way Parallel Rack + Master Crossover */}
      {activeSection === 'ways' && (
        <div className={`${card} space-y-2.5`}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <div className={`font-semibold ${heading}`}>Mesa 5 Vias &amp; Crossover LR24</div>
              <div className={`text-[10px] ${subText}`}>
                Filtros Butterworth/Linkwitz-Riley planos (Q=0 dB, zero ganho extra no corte).
              </div>
            </div>
            <button
              type="button"
              onClick={() => patch({ enabled: true, multiWayEnabled: !dspState.multiWayEnabled })}
              className={`rounded-full border px-2.5 py-1 text-[10px] font-semibold transition ${
                dspState.enabled && dspState.multiWayEnabled
                  ? isLight
                    ? 'border-emerald-600/45 bg-emerald-500/15 text-emerald-700'
                    : 'border-emerald-500/45 bg-emerald-500/20 text-emerald-300'
                  : chipOff
              }`}
            >
              {dspState.enabled && dspState.multiWayEnabled ? 'Mesa 5 Vias: ON' : 'Simular 5 Vias'}
            </button>
          </div>

          {dspState.multiWayEnabled ? (
            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2 text-[10px]">
                <span className={subText}>
                  Use <b>S (Solo)</b> para ouvir apenas uma via (ex.: só Driver ou só Sub).
                </span>
                <div className="flex gap-1">
                  <button
                    type="button"
                    onClick={() =>
                      patch({
                        enabled: true,
                        ways: dspState.ways.map((w) => ({ ...w, enabled: true, solo: false })),
                      })
                    }
                    className={`rounded border px-2 py-0.5 ${chipOff}`}
                  >
                    Ligar todas
                  </button>
                  <button
                    type="button"
                    onClick={() => patch({ ways: DEFAULT_WAYS.map((w) => ({ ...w })) })}
                    className={`rounded border px-2 py-0.5 ${chipOff}`}
                  >
                    Padrão
                  </button>
                </div>
              </div>

              {dspState.ways.map((w, idx) => {
                const anySolo = dspState.ways.some((x) => x.solo);
                const audible = anySolo ? w.solo : w.enabled;
                const isOpen = expandedWay === w.id;
                const gr = wayGrs[idx] || 0;
                return (
                  <div
                    key={w.id}
                    className={`rounded-xl border transition ${
                      isLight
                        ? 'border-slate-900/10 bg-white/85'
                        : 'border-white/[0.08] bg-black/25'
                    } ${audible ? '' : 'opacity-65'}`}
                  >
                    <div className="flex items-center gap-1.5 p-2">
                      <span
                        className="h-6 w-1.5 shrink-0 rounded-full"
                        style={{ backgroundColor: w.color }}
                      />
                      <button
                        type="button"
                        onClick={() => setExpandedWay(isOpen ? null : w.id)}
                        className="min-w-0 flex-1 text-left"
                      >
                        <div className={`truncate text-[11px] font-semibold ${heading}`}>
                          {w.shortLabel}
                          <span className={`ml-1.5 font-mono text-[9.5px] font-normal ${subText}`}>
                            {w.hpfEnabled ? `${fmtFreq(w.hpfFreq)}` : '20'}–{w.lpfEnabled ? `${fmtFreq(w.lpfFreq)}` : '20k'} Hz
                            {w.gainDb !== 0 ? ` · ${w.gainDb > 0 ? `+${w.gainDb}` : w.gainDb}dB` : ''}
                          </span>
                        </div>
                        <div className="mt-0.5 flex items-center gap-1.5">
                          <div className={`h-1 flex-1 rounded-full overflow-hidden ${isLight ? 'bg-slate-900/10' : 'bg-white/[0.08]'}`}>
                            <div
                              className="h-full transition-[width] duration-100"
                              style={{ width: `${Math.min(100, (gr / 14) * 100)}%`, backgroundColor: gr > 6 ? '#f87171' : w.color }}
                            />
                          </div>
                          <span className={`font-mono text-[8.5px] tabular-nums w-8 text-right ${subText}`}>
                            -{gr.toFixed(1)}
                          </span>
                        </div>
                      </button>

                      <button
                        type="button"
                        onClick={() => patchWay(idx, { solo: !w.solo })}
                        className={`min-h-[34px] min-w-[34px] sm:min-h-0 sm:min-w-0 rounded-lg sm:rounded-md border px-2.5 sm:px-1.5 py-1 font-mono text-[10.5px] sm:text-[9.5px] font-bold transition select-none active:scale-95 ${
                          w.solo
                            ? 'border-amber-400 bg-amber-500/25 text-amber-400'
                            : chipOff
                        }`}
                        title="Solo (ouvir só esta via)"
                      >
                        S
                      </button>
                      <button
                        type="button"
                        onClick={() => patchWay(idx, { enabled: !w.enabled, solo: false })}
                        className={`min-h-[34px] sm:min-h-0 rounded-lg sm:rounded-md border px-2.5 sm:px-2 py-1 font-mono text-[10.5px] sm:text-[9.5px] font-semibold transition select-none active:scale-95 ${
                          w.enabled
                            ? isLight
                              ? 'border-emerald-600/40 bg-emerald-500/15 text-emerald-700'
                              : 'border-emerald-500/45 bg-emerald-500/20 text-emerald-300'
                            : 'border-red-500/35 bg-red-500/15 text-red-400'
                        }`}
                      >
                        {w.enabled ? 'ON' : 'MUTE'}
                      </button>
                      <button
                        type="button"
                        onClick={() => setExpandedWay(isOpen ? null : w.id)}
                        className={`p-1.5 sm:p-1 rounded-lg ${subText} hover:text-zinc-100 select-none`}
                        aria-label={`Configurar ${w.label}`}
                      >
                        <ChevronDown className={`h-4 w-4 sm:h-3.5 sm:w-3.5 transition-transform ${isOpen ? 'rotate-180' : ''}`} />
                      </button>
                    </div>

                    {isOpen && (
                      <div className={`border-t px-2.5 py-2.5 space-y-2.5 ${isLight ? 'border-slate-900/10' : 'border-white/[0.06]'}`}>
                        <div className="flex items-center justify-between gap-2">
                          <span className={`text-[11px] font-semibold ${heading}`}>{w.label}</span>
                          <button
                            type="button"
                            onClick={() =>
                              onChange({
                                ...dspState,
                                ways: dspState.ways.map((item, i) =>
                                  i === idx ? { ...DEFAULT_WAYS[idx] } : item
                                ),
                              })
                            }
                            className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-1 sm:py-0.5 text-[10px] font-medium transition select-none active:scale-95 ${chipOff}`}
                            title={`Resetar ${w.label} para o padrão Paredão Nordeste`}
                          >
                            <RotateCcw className="h-3 w-3" />
                            Resetar via
                          </button>
                        </div>
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                          <div className="space-y-1">
                            <div className="flex items-center justify-between text-[10px]">
                              <span className={`font-medium ${heading}`}>HPF</span>
                              <div className="flex gap-1">
                                {([12, 24] as const).map((sl) => (
                                  <button
                                    key={sl}
                                    type="button"
                                    onClick={() => patchWay(idx, { hpfEnabled: true, hpfSlope: sl })}
                                    className={`rounded border px-1.5 py-0.2 font-mono text-[9px] ${w.hpfSlope === sl ? 'border-sky-500/45 bg-sky-500/20 text-sky-400' : chipOff}`}
                                  >
                                    {sl}dB
                                  </button>
                                ))}
                                <button
                                  type="button"
                                  onClick={() => patchWay(idx, { hpfEnabled: !w.hpfEnabled })}
                                  className={`rounded border px-1.5 py-0.2 text-[9px] font-semibold ${w.hpfEnabled ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-400' : chipOff}`}
                                >
                                  {w.hpfEnabled ? 'ON' : 'OFF'}
                                </button>
                              </div>
                            </div>
                            <LogFreqControl value={w.hpfFreq} min={20} max={16000} accentClass="accent-sky-500" isLight={isLight} onChange={(hz) => patchWay(idx, { hpfEnabled: true, hpfFreq: hz })} />
                          </div>

                          <div className="space-y-1">
                            <div className="flex items-center justify-between text-[10px]">
                              <span className={`font-medium ${heading}`}>LPF</span>
                              <div className="flex gap-1">
                                {([12, 24] as const).map((sl) => (
                                  <button
                                    key={sl}
                                    type="button"
                                    onClick={() => patchWay(idx, { lpfEnabled: true, lpfSlope: sl })}
                                    className={`rounded border px-1.5 py-0.2 font-mono text-[9px] ${w.lpfSlope === sl ? 'border-sky-500/45 bg-sky-500/20 text-sky-400' : chipOff}`}
                                  >
                                    {sl}dB
                                  </button>
                                ))}
                                <button
                                  type="button"
                                  onClick={() => patchWay(idx, { lpfEnabled: !w.lpfEnabled })}
                                  className={`rounded border px-1.5 py-0.2 text-[9px] font-semibold ${w.lpfEnabled ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-400' : chipOff}`}
                                >
                                  {w.lpfEnabled ? 'ON' : 'OFF'}
                                </button>
                              </div>
                            </div>
                            <LogFreqControl value={w.lpfFreq} min={40} max={20000} accentClass="accent-sky-500" isLight={isLight} onChange={(hz) => patchWay(idx, { lpfEnabled: true, lpfFreq: hz })} />
                          </div>
                        </div>

                        <div className={`grid grid-cols-2 sm:grid-cols-4 gap-3 sm:gap-2 font-mono text-[10px] sm:text-[9.5px] ${subText}`}>
                          <label className="space-y-0.5">
                            <span className="flex justify-between"><span>Ganho</span><span className={heading}>{w.gainDb > 0 ? `+${w.gainDb}` : w.gainDb}dB</span></span>
                            <input type="range" min={-12} max={6} step={0.5} value={w.gainDb} onChange={(e) => patchWay(idx, { gainDb: Number(e.target.value) })} className="w-full accent-emerald-500" style={{ touchAction: 'pan-y' }} />
                          </label>
                          <label className="space-y-0.5">
                            <span className="flex justify-between"><span>Thresh</span><span className={heading}>{w.limiterThreshold.toFixed(1)}dB</span></span>
                            <input type="range" min={-24} max={0} step={0.5} value={w.limiterThreshold} onChange={(e) => patchWay(idx, { limiterEnabled: true, limiterThreshold: Number(e.target.value) })} className="w-full accent-amber-500" style={{ touchAction: 'pan-y' }} />
                          </label>
                          <label className="space-y-0.5">
                            <span className="flex justify-between"><span>Ratio</span><span className={heading}>{w.limiterRatio}:1</span></span>
                            <input type="range" min={2} max={20} step={1} value={w.limiterRatio} onChange={(e) => patchWay(idx, { limiterEnabled: true, limiterRatio: Number(e.target.value) })} className="w-full accent-amber-500" style={{ touchAction: 'pan-y' }} />
                          </label>
                          <label className="space-y-0.5">
                            <span className="flex justify-between"><span>Rel</span><span className={heading}>{Math.round(w.limiterRelease * 1000)}ms</span></span>
                            <input type="range" min={0.03} max={0.5} step={0.01} value={w.limiterRelease} onChange={(e) => patchWay(idx, { limiterEnabled: true, limiterRelease: Number(e.target.value) })} className="w-full accent-amber-500" style={{ touchAction: 'pan-y' }} />
                          </label>
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          ) : (
            <div className="space-y-2.5">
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
                        limiterEnabled: true,
                        limiterThreshold: wp.limiterThreshold,
                        limiterRatio: wp.limiterRatio,
                        limiterRelease: wp.limiterRelease,
                      })
                    }
                    className={`rounded-md border px-2 py-1 text-[10px] font-medium transition ${chipOff}`}
                    title="Aplica também o Limiter recomendado desta via"
                  >
                    {wp.label}
                  </button>
                ))}
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className={`${subCard} space-y-1.5`}>
                  <div className="flex items-center justify-between">
                    <span className={`font-medium ${heading}`}>HPF (Corte Baixo)</span>
                    <div className="flex items-center gap-1">
                      {([12, 24] as const).map((sl) => (
                        <button
                          key={sl}
                          type="button"
                          onClick={() => patch({ enabled: true, hpfEnabled: true, hpfSlope: sl })}
                          className={`rounded border px-1.5 py-0.5 font-mono text-[9.5px] ${dspState.hpfSlope === sl ? 'border-sky-500/45 bg-sky-500/20 text-sky-400' : chipOff}`}
                        >
                          {sl}dB
                        </button>
                      ))}
                      <button
                        type="button"
                        onClick={() => patch({ enabled: true, hpfEnabled: !dspState.hpfEnabled })}
                        className={`rounded-full border px-2 py-0.5 text-[9.5px] font-semibold ${
                          dspState.enabled && dspState.hpfEnabled ? 'border-emerald-500/40 bg-emerald-500/20 text-emerald-400' : chipOff
                        }`}
                      >
                        {dspState.enabled && dspState.hpfEnabled ? 'ON' : 'OFF'}
                      </button>
                    </div>
                  </div>
                  <LogFreqControl value={dspState.hpfFreq} min={20} max={16000} accentClass="accent-sky-500" isLight={isLight} onChange={(hz) => patch({ enabled: true, hpfEnabled: true, hpfFreq: hz })} />
                </div>

                <div className={`${subCard} space-y-1.5`}>
                  <div className="flex items-center justify-between">
                    <span className={`font-medium ${heading}`}>LPF (Corte Alto)</span>
                    <div className="flex items-center gap-1">
                      {([12, 24] as const).map((sl) => (
                        <button
                          key={sl}
                          type="button"
                          onClick={() => patch({ enabled: true, lpfEnabled: true, lpfSlope: sl })}
                          className={`rounded border px-1.5 py-0.5 font-mono text-[9.5px] ${dspState.lpfSlope === sl ? 'border-sky-500/45 bg-sky-500/20 text-sky-400' : chipOff}`}
                        >
                          {sl}dB
                        </button>
                      ))}
                      <button
                        type="button"
                        onClick={() => patch({ enabled: true, lpfEnabled: !dspState.lpfEnabled })}
                        className={`rounded-full border px-2 py-0.5 text-[9.5px] font-semibold ${
                          dspState.enabled && dspState.lpfEnabled ? 'border-emerald-500/40 bg-emerald-500/20 text-emerald-400' : chipOff
                        }`}
                      >
                        {dspState.enabled && dspState.lpfEnabled ? 'ON' : 'OFF'}
                      </button>
                    </div>
                  </div>
                  <LogFreqControl value={dspState.lpfFreq} min={40} max={20000} accentClass="accent-sky-500" isLight={isLight} onChange={(hz) => patch({ enabled: true, lpfEnabled: true, lpfFreq: hz })} />
                </div>
              </div>
            </div>
          )}
        </div>
      )}

      {/* SECTION 2: Tuc-Tuc + Subão Trio Goiano */}
      {activeSection === 'tuc' && (
        <div className="space-y-2.5">
          <div
            className={`rounded-xl border p-3 space-y-2 ${
              isLight ? 'border-amber-500/35 bg-amber-500/[0.08]' : 'border-amber-500/30 bg-amber-500/[0.06]'
            }`}
          >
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
              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  onClick={() =>
                    patch({
                      tucEnabled: false,
                      tucFreq: DEFAULT_DSP_STATE.tucFreq,
                      tucGain: DEFAULT_DSP_STATE.tucGain,
                      tucQ: DEFAULT_DSP_STATE.tucQ,
                    })
                  }
                  className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-1 sm:py-0.5 text-[10px] font-medium transition select-none active:scale-95 ${chipOff}`}
                  title="Resetar Tuc-Tuc para o padrão"
                >
                  <RotateCcw className="h-3 w-3" />
                  Reset
                </button>
              </div>
            </div>
            <div className="flex flex-nowrap overflow-x-auto no-scrollbar sm:flex-wrap gap-1.5">
              {TUC_QUICK.map((hz) => (
                <button
                  key={hz}
                  type="button"
                  onClick={() => patch({ enabled: true, tucEnabled: true, tucFreq: hz })}
                  className={`shrink-0 rounded-lg sm:rounded-md border px-2.5 sm:px-1.5 py-1.5 sm:py-0.5 font-mono text-[10.5px] sm:text-[9.5px] select-none active:scale-95 ${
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
            <p className={`text-[10px] ${isLight ? 'text-amber-900/80' : 'text-amber-100/75'}`}>
              160–200 Hz: médio encorpado (12&quot;/15&quot;) · 250–315 Hz: tuc-tuc seco clássico dos paredões.
            </p>
            <LogFreqControl
              label="Frequência do Tuc-Tuc"
              value={dspState.tucFreq}
              min={100}
              max={450}
              accentClass="accent-amber-500"
              isLight={isLight}
              onChange={(hz) => patch({ enabled: true, tucEnabled: true, tucFreq: hz })}
            />
            <div className={`grid grid-cols-1 sm:grid-cols-2 gap-3 font-mono text-[10.5px] sm:text-[10px] ${isLight ? 'text-amber-950' : 'text-zinc-300'}`}>
              <label className="space-y-1">
                <span className="flex justify-between">
                  <span>Ganho</span>
                  <span>{dspState.tucGain > 0 ? `+${dspState.tucGain.toFixed(1)}` : dspState.tucGain.toFixed(1)} dB</span>
                </span>
                <input type="range" min={-6} max={10} step={0.5} value={dspState.tucGain} onChange={(e) => patch({ enabled: true, tucEnabled: true, tucGain: Number(e.target.value) })} className="w-full accent-amber-500" style={{ touchAction: 'pan-y' }} />
              </label>
              <label className="space-y-1">
                <span className="flex justify-between">
                  <span>Q (foco)</span>
                  <span>{dspState.tucQ.toFixed(1)}</span>
                </span>
                <input type="range" min={0.8} max={5.0} step={0.1} value={dspState.tucQ} onChange={(e) => patch({ enabled: true, tucEnabled: true, tucQ: Number(e.target.value) })} className="w-full accent-amber-500" style={{ touchAction: 'pan-y' }} />
              </label>
            </div>
          </div>

          <div className={`${card} space-y-2`}>
            <div className={`font-semibold ${heading}`}>Subão Trio Goiano</div>
            <div className="grid grid-cols-3 gap-1.5">
              {SUBAO_OPTIONS.map((opt) => {
                const active = dspState.enabled && dspState.subaoMode === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    title={opt.desc}
                    onClick={() => patch({ enabled: true, subaoMode: opt.id })}
                    className={`rounded-lg border px-2 py-1.5 text-[10.5px] font-medium transition ${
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
            <p className={`text-[10px] ${subText}`}>
              Reforço sub 42–55 Hz + harmônico quente paralelo (&lt;95 Hz) com guarda sub-sônica 28 Hz.
            </p>
          </div>
        </div>
      )}

      {/* SECTION 3: 6-Band Parametric EQ */}
      {activeSection === 'param' && (
        <div className={`${card} space-y-2.5`}>
          <div className="flex items-center justify-between gap-2">
            <span className={`font-semibold ${heading}`}>EQ Paramétrico (6 Bandas Livres)</span>
            <button
              type="button"
              onClick={() =>
                patch({ parametric: DEFAULT_PARAMETRIC_BANDS.map((b) => ({ ...b })) })
              }
              className={`rounded border px-2 py-0.5 text-[10px] ${chipOff}`}
            >
              Zerar 6B
            </button>
          </div>

          <div className="grid grid-cols-3 sm:grid-cols-6 gap-1">
            {dspState.parametric.map((b, idx) => {
              const isSel = selectedParamIdx === idx;
              const isOn = dspState.enabled && b.enabled;
              return (
                <button
                  key={idx}
                  type="button"
                  onClick={() => setSelectedParamIdx(idx)}
                  className={`rounded-lg border px-1.5 py-1.5 text-center transition ${
                    isSel
                      ? isLight
                        ? 'border-emerald-600/50 bg-emerald-500/15 text-emerald-800'
                        : 'border-emerald-500/55 bg-emerald-500/20 text-emerald-200'
                      : isOn
                      ? isLight
                        ? 'border-violet-500/35 bg-violet-500/10 text-violet-800'
                        : 'border-violet-400/40 bg-violet-500/15 text-violet-200'
                      : chipOff
                  }`}
                >
                  <div className="font-mono text-[10px] font-bold">
                    P{idx + 1} · {PARAMETRIC_ROLE_LABELS[idx]}
                  </div>
                  <div className={`font-mono text-[9px] ${isOn ? '' : subText}`}>
                    {fmtFreq(b.freq)} · {b.gain > 0 ? `+${b.gain.toFixed(0)}` : b.gain.toFixed(0)}dB
                  </div>
                </button>
              );
            })}
          </div>

          {activeBand && (
            <div className={`${subCard} space-y-2.5`}>
              <div className="flex items-center justify-between">
                <span className={`font-semibold ${heading}`}>
                  Banda P{selectedParamIdx + 1} ({PARAMETRIC_ROLE_LABELS[selectedParamIdx]})
                </span>
                <div className="flex gap-1.5">
                  <button
                    type="button"
                    onClick={() =>
                      patchParam(selectedParamIdx, {
                        ...DEFAULT_PARAMETRIC_BANDS[selectedParamIdx],
                      })
                    }
                    className={`rounded border px-2 py-0.5 text-[9.5px] ${chipOff}`}
                  >
                    Reset P{selectedParamIdx + 1}
                  </button>
                  <button
                    type="button"
                    onClick={() => patchParam(selectedParamIdx, { enabled: !activeBand.enabled })}
                    className={`rounded-full border px-2.5 py-0.5 text-[9.5px] font-semibold ${
                      dspState.enabled && activeBand.enabled
                        ? 'border-emerald-500/45 bg-emerald-500/20 text-emerald-400'
                        : chipOff
                    }`}
                  >
                    {dspState.enabled && activeBand.enabled ? 'ON' : 'OFF'}
                  </button>
                </div>
              </div>
              <LogFreqControl
                label="Frequência"
                value={activeBand.freq}
                min={20}
                max={20000}
                accentClass="accent-emerald-500"
                isLight={isLight}
                onChange={(hz) => patchParam(selectedParamIdx, { enabled: true, freq: hz })}
              />
              <div className={`grid grid-cols-2 gap-3 font-mono text-[10px] ${subText}`}>
                <label className="space-y-1">
                  <span className="flex justify-between">
                    <span>Ganho</span>
                    <span className={heading}>{activeBand.gain > 0 ? `+${activeBand.gain.toFixed(1)}` : activeBand.gain.toFixed(1)} dB</span>
                  </span>
                  <input type="range" min={-12} max={12} step={0.5} value={activeBand.gain} onChange={(e) => patchParam(selectedParamIdx, { enabled: true, gain: Number(e.target.value) })} className="w-full accent-emerald-500" style={{ touchAction: 'none' }} />
                </label>
                <label className="space-y-1">
                  <span className="flex justify-between">
                    <span>Q (largura)</span>
                    <span className={heading}>{activeBand.q.toFixed(1)}</span>
                  </span>
                  <input type="range" min={0.4} max={8} step={0.1} value={activeBand.q} onChange={(e) => patchParam(selectedParamIdx, { enabled: true, q: Number(e.target.value) })} className="w-full accent-emerald-500" style={{ touchAction: 'none' }} />
                </label>
              </div>
            </div>
          )}
        </div>
      )}

      {/* SECTION 4: Ambiente / Sala de Concertos */}
      {activeSection === 'reverb' && (
        <div className={`${card} space-y-2.5`}>
          <div className="flex items-center gap-1.5">
            <Sparkles className={`h-3.5 w-3.5 ${isLight ? 'text-sky-600' : 'text-sky-400'}`} />
            <span className={`font-semibold ${heading}`}>Ambiente &amp; Sala de Concertos (Reverb Estéreo)</span>
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-1.5">
            {CONCERT_HALL_OPTIONS.map((opt) => {
              const active = dspState.enabled && dspState.concertHall === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  title={opt.desc}
                  onClick={() => patch({ enabled: true, concertHall: opt.id })}
                  className={`rounded-lg border px-2 py-2 text-left transition ${
                    active || (!dspState.enabled && opt.id === 'off')
                      ? isLight
                        ? 'border-sky-600/45 bg-sky-500/15 text-sky-900'
                        : 'border-sky-500/45 bg-sky-500/20 text-sky-200'
                      : chipOff
                  }`}
                >
                  <div className="text-[10.5px] font-semibold truncate">{opt.label}</div>
                  <div className={`text-[9px] leading-tight mt-0.5 line-clamp-2 ${subText}`}>{opt.desc}</div>
                </button>
              );
            })}
          </div>
          <label className={`block font-mono text-[10px] space-y-1 ${subText}`}>
            <span className="flex justify-between">
              <span>Intensidade do ambiente (Mix)</span>
              <span className={heading}>{Math.round((dspState.concertHallMix ?? 0.42) * 100)}%</span>
            </span>
            <input
              type="range"
              min={0.1}
              max={0.85}
              step={0.05}
              value={dspState.concertHallMix ?? 0.42}
              onChange={(e) =>
                patch({
                  enabled: true,
                  concertHall: dspState.concertHall === 'off' ? 'hall' : dspState.concertHall,
                  concertHallMix: Number(e.target.value),
                })
              }
              className="w-full accent-sky-500"
              style={{ touchAction: 'none' }}
            />
          </label>
          <p className={`text-[10px] ${subText}`}>
            Usa <b>pre-delay real (14–34 ms)</b> para preservar a clareza da voz + corte HPF 160 Hz no reverb para não embolar o grave.
          </p>
        </div>
      )}

      {/* SECTION 5: Limiter Anti-Clip + 5-Way Presets + Oscilloscope */}
      {activeSection === 'limiter' && (
        <div className={`${card} space-y-2.5`}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <div className="flex items-center gap-1.5">
                <Shield className={`h-3.5 w-3.5 ${isLight ? 'text-emerald-600' : 'text-emerald-400'}`} />
                <span className={`font-semibold ${heading}`}>Limiter Anti-Clip (Saída Master)</span>
              </div>
              <p className={`text-[10px] mt-0.5 ${subText}`}>
                Os presets ajustam Threshold/Ratio/Release do Limiter geral (não cortam frequências). Para limitar cada via separada, ative a <b>Mesa 5 Vias</b>.
              </p>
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

          <div className="flex flex-wrap gap-1">
            {LIMITER_WAY_PRESETS.map((lp) => (
              <button
                key={lp.id}
                type="button"
                title={lp.desc}
                onClick={() =>
                  patch({
                    enabled: true,
                    limiterEnabled: true,
                    limiterThreshold: lp.threshold,
                    limiterRatio: lp.ratio,
                    limiterRelease: lp.release,
                  })
                }
                className={`rounded-md border px-2 py-1 text-[9.5px] font-medium transition ${
                  dspState.limiterThreshold === lp.threshold && dspState.limiterRatio === lp.ratio
                    ? isLight
                      ? 'border-emerald-600/45 bg-emerald-500/15 text-emerald-700'
                      : 'border-emerald-500/45 bg-emerald-500/20 text-emerald-300'
                    : chipOff
                }`}
              >
                {lp.label}
              </button>
            ))}
          </div>

          <div className={`flex items-center gap-2 font-mono text-[9.5px] ${subText}`}>
            <span>GR</span>
            <div className={`h-1.5 flex-1 overflow-hidden rounded-full ${isLight ? 'bg-slate-900/10' : 'bg-white/[0.08]'}`}>
              <div
                className={`h-full transition-[width] duration-100 ${diag.status === 'clipping' ? 'bg-red-500' : 'bg-amber-400'}`}
                style={{ width: `${Math.min(100, (diag.grDb / 18) * 100)}%` }}
              />
            </div>
            <span className="w-12 text-right tabular-nums text-amber-400">-{diag.grDb.toFixed(1)}dB</span>
          </div>

          <div className="preserve-dark rounded-xl border border-white/[0.1] bg-[#060A10] p-1.5 space-y-1.5">
            <canvas ref={scopeCanvasRef} className="w-full h-[108px] block rounded-lg" />
            <div className="flex items-center justify-between gap-2 px-1 text-[10px]">
              <span
                className={`inline-flex items-center gap-1.5 font-medium ${
                  diag.status === 'clipping'
                    ? 'text-red-400'
                    : diag.status === 'limiting'
                    ? 'text-amber-300'
                    : 'text-emerald-300'
                }`}
              >
                <span
                  className={`h-2 w-2 rounded-full ${
                    diag.status === 'clipping'
                      ? 'bg-red-500 animate-pulse'
                      : diag.status === 'limiting'
                      ? 'bg-amber-400'
                      : 'bg-emerald-400'
                  }`}
                />
                {diag.status === 'clipping'
                  ? 'Atenção: sinal no limite / onda quadrada — reduza Pré-amp ou EQ'
                  : diag.status === 'limiting'
                  ? `Limiter atuando (-${diag.grDb.toFixed(1)} dB) — segurando picos com segurança`
                  : 'Sinal limpo — abaixo do teto (sem compressão)'}
              </span>
            </div>
          </div>

          <div className={`grid grid-cols-1 sm:grid-cols-3 gap-3 sm:gap-2 font-mono text-[10px] ${subText}`}>
            <label className="space-y-1">
              <span className="flex justify-between">
                <span>Teto (Thresh)</span>
                <span className={heading}>{dspState.limiterThreshold.toFixed(1)}dB</span>
              </span>
              <input type="range" min={-24} max={0} step={0.5} value={dspState.limiterThreshold} onChange={(e) => patch({ enabled: true, limiterEnabled: true, limiterThreshold: Number(e.target.value) })} className="w-full accent-emerald-500" style={{ touchAction: 'pan-y' }} />
              <span className="block font-sans text-[9px] opacity-80">Onde começa a segurar os picos</span>
            </label>
            <label className="space-y-1">
              <span className="flex justify-between">
                <span>Trava (Ratio)</span>
                <span className={heading}>{dspState.limiterRatio}:1</span>
              </span>
              <input type="range" min={2} max={20} step={1} value={dspState.limiterRatio} onChange={(e) => patch({ enabled: true, limiterEnabled: true, limiterRatio: Number(e.target.value) })} className="w-full accent-emerald-500" style={{ touchAction: 'pan-y' }} />
              <span className="block font-sans text-[9px] opacity-80">Força do bloqueio (20:1 = máximo)</span>
            </label>
            <label className="space-y-1">
              <span className="flex justify-between">
                <span>Soltura (Release)</span>
                <span className={heading}>{Math.round(dspState.limiterRelease * 1000)}ms</span>
              </span>
              <input type="range" min={0.03} max={0.5} step={0.01} value={dspState.limiterRelease} onChange={(e) => patch({ enabled: true, limiterEnabled: true, limiterRelease: Number(e.target.value) })} className="w-full accent-emerald-500" style={{ touchAction: 'pan-y' }} />
              <span className="block font-sans text-[9px] opacity-80">Tempo p/ voltar ao volume normal</span>
            </label>
          </div>
        </div>
      )}
    </div>
  );
}
