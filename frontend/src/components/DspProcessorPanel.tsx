import { useEffect, useRef, useState } from 'react';
import { Activity, Shield, Zap } from 'lucide-react';
import {
  DSP_PRESETS,
  estimateResponseCurveDb,
  type AudioEngineGraph,
  type DspState,
  type EqState,
  type ParametricBand,
} from '../lib/audioDsp';

interface DspProcessorPanelProps {
  engine: AudioEngineGraph | null;
  eqState: EqState;
  dspState: DspState;
  volume: number;
  playing: boolean;
  onChange: (next: DspState) => void;
}

const CURVE_POINTS = 140;
const CURVE_FREQS = new Float32Array(CURVE_POINTS);
for (let i = 0; i < CURVE_POINTS; i++) {
  CURVE_FREQS[i] = 20 * Math.pow(20000 / 20, i / (CURVE_POINTS - 1));
}
const GRID_FREQS = [20, 50, 100, 200, 500, 1000, 2000, 5000, 10000, 20000];
const TUC_QUICK = [120, 160, 200, 250];

function fmtFreq(hz: number): string {
  return hz >= 1000 ? `${(hz / 1000).toFixed(hz >= 10000 ? 0 : 1)}k` : `${Math.round(hz)}`;
}

export function DspProcessorPanel({
  engine,
  eqState,
  dspState,
  volume,
  playing,
  onChange,
}: DspProcessorPanelProps) {
  const curveCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const [grDb, setGrDb] = useState(0);

  // Real-time Limiter GR meter while playing
  useEffect(() => {
    if (!playing || !engine || !dspState.enabled) {
      setGrDb(0);
      return;
    }
    const id = window.setInterval(() => {
      setGrDb(Math.abs(engine.getLimiterReductionDb()));
    }, 120);
    return () => window.clearInterval(id);
  }, [playing, engine, dspState.enabled]);

  // Real Frequency Response Curve (getFrequencyResponse when engine active)
  useEffect(() => {
    const canvas = curveCanvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = canvas.clientWidth || 320;
    const h = canvas.clientHeight || 110;
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    const dbMin = -18;
    const dbMax = 18;
    const padX = 8;
    const padY = 10;
    const iw = w - padX * 2;
    const ih = h - padY * 2;
    const xForFreq = (f: number) =>
      padX + (Math.log(f / 20) / Math.log(20000 / 20)) * iw;
    const yForDb = (db: number) =>
      padY + ((dbMax - Math.max(dbMin, Math.min(dbMax, db))) / (dbMax - dbMin)) * ih;

    // Grid lines
    ctx.strokeStyle = 'rgba(255,255,255,0.08)';
    ctx.lineWidth = 1;
    ctx.font = '9px monospace';
    ctx.fillStyle = 'rgba(161,161,170,0.85)';
    for (const f of GRID_FREQS) {
      const x = xForFreq(f);
      ctx.beginPath();
      ctx.moveTo(x, padY);
      ctx.lineTo(x, h - padY);
      ctx.stroke();
      if (f !== 20 && f !== 20000) {
        ctx.fillText(fmtFreq(f), x - 8, h - 1);
      }
    }
    for (const db of [-12, 0, 12]) {
      const y = yForDb(db);
      ctx.strokeStyle = db === 0 ? 'rgba(255,255,255,0.22)' : 'rgba(255,255,255,0.07)';
      ctx.beginPath();
      ctx.moveTo(padX, y);
      ctx.lineTo(w - padX, y);
      ctx.stroke();
    }

    const curve = engine
      ? engine.computeResponseCurve(CURVE_FREQS)
      : estimateResponseCurveDb(CURVE_FREQS, eqState, dspState, volume);

    // Fill area relative to 0 dB
    const yZero = yForDb(0);
    const fillGrad = ctx.createLinearGradient(0, padY, 0, h - padY);
    fillGrad.addColorStop(0, 'rgba(52,211,153,0.28)');
    fillGrad.addColorStop(0.5, 'rgba(52,211,153,0.06)');
    fillGrad.addColorStop(1, 'rgba(56,189,248,0.24)');

    ctx.beginPath();
    ctx.moveTo(xForFreq(CURVE_FREQS[0]), yZero);
    for (let i = 0; i < CURVE_POINTS; i++) {
      ctx.lineTo(xForFreq(CURVE_FREQS[i]), yForDb(curve[i]));
    }
    ctx.lineTo(xForFreq(CURVE_FREQS[CURVE_POINTS - 1]), yZero);
    ctx.closePath();
    ctx.fillStyle = fillGrad;
    ctx.fill();

    // Main curve stroke
    ctx.beginPath();
    for (let i = 0; i < CURVE_POINTS; i++) {
      const x = xForFreq(CURVE_FREQS[i]);
      const y = yForDb(curve[i]);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.strokeStyle = dspState.enabled ? '#34d399' : '#71717a';
    ctx.lineWidth = 2;
    ctx.stroke();

    // Highlight Tuc-Tuc band marker
    if (dspState.enabled && dspState.tucEnabled) {
      const tx = xForFreq(dspState.tucFreq);
      const ty = yForDb(dspState.tucGain);
      ctx.fillStyle = '#fbbf24';
      ctx.beginPath();
      ctx.arc(tx, ty, 3.5, 0, Math.PI * 2);
      ctx.fill();
    }
  }, [engine, eqState, dspState, volume]);

  const patch = (p: Partial<DspState>) => onChange({ ...dspState, ...p });
  const patchParam = (idx: 0 | 1 | 2, p: Partial<ParametricBand>) => {
    const next = [...dspState.parametric] as [ParametricBand, ParametricBand, ParametricBand];
    next[idx] = { ...next[idx], ...p };
    onChange({ ...dspState, enabled: true, parametric: next });
  };

  return (
    <div className="space-y-3 text-xs">
      {/* Header + Presets */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Activity className="h-4 w-4 text-emerald-400" />
          <span className="font-semibold text-zinc-100">Processador DSP (STX / DBX)</span>
          <button
            type="button"
            onClick={() => patch({ enabled: !dspState.enabled })}
            className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold transition ${
              dspState.enabled
                ? 'border-emerald-500/45 bg-emerald-500/20 text-emerald-300'
                : 'border-white/[0.1] bg-white/[0.05] text-zinc-400'
            }`}
          >
            {dspState.enabled ? 'ATIVO' : 'BYPASS'}
          </button>
        </div>

        {/* Limiter GR meter */}
        <div className="flex items-center gap-2 font-mono text-[10px] text-zinc-400">
          <span>GR</span>
          <div className="h-2 w-20 overflow-hidden rounded-full bg-white/[0.08]">
            <div
              className="h-full bg-amber-400 transition-[width] duration-100"
              style={{ width: `${Math.min(100, (grDb / 18) * 100)}%` }}
            />
          </div>
          <span className="w-10 text-right tabular-nums text-amber-300">
            -{grDb.toFixed(1)}dB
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
            className="rounded-full border border-white/[0.08] bg-white/[0.04] px-2.5 py-0.5 text-[10px] font-medium text-zinc-300 hover:border-emerald-500/35 hover:bg-emerald-500/15 hover:text-emerald-200 transition"
          >
            {p.label}
          </button>
        ))}
      </div>

      {/* Live Frequency Response Curve */}
      <div className="rounded-xl border border-white/[0.08] bg-black/50 p-2">
        <canvas ref={curveCanvasRef} className="w-full h-[112px] block" />
      </div>

      {/* Tuc-Tuc do Médio (Paredão) */}
      <div className="rounded-xl border border-amber-500/30 bg-amber-500/[0.06] p-3 space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            <Zap className="h-3.5 w-3.5 text-amber-400" />
            <span className="font-semibold text-amber-200">Tuc-Tuc do Médio (Paredão)</span>
            <button
              type="button"
              onClick={() => patch({ enabled: true, tucEnabled: !dspState.tucEnabled })}
              className={`rounded-full border px-2 py-0.5 text-[9.5px] font-semibold ${
                dspState.enabled && dspState.tucEnabled
                  ? 'border-amber-400/50 bg-amber-500/25 text-amber-200'
                  : 'border-white/[0.1] bg-white/[0.05] text-zinc-400'
              }`}
            >
              {dspState.enabled && dspState.tucEnabled ? 'ON' : 'OFF'}
            </button>
          </div>
          <div className="flex items-center gap-1">
            {TUC_QUICK.map((hz) => (
              <button
                key={hz}
                type="button"
                onClick={() => patch({ enabled: true, tucEnabled: true, tucFreq: hz })}
                className={`rounded-md border px-1.5 py-0.5 font-mono text-[9.5px] ${
                  dspState.tucFreq === hz && dspState.tucEnabled
                    ? 'border-amber-400/55 bg-amber-500/25 text-amber-200'
                    : 'border-white/[0.08] bg-white/[0.04] text-zinc-400 hover:text-zinc-200'
                }`}
              >
                {hz}Hz
              </button>
            ))}
          </div>
        </div>
        <p className="text-[10px] text-amber-100/75">
          Realça o ataque seco dos médios de 10&quot;/12&quot; clássico dos paredões (faixa ideal: 180–220 Hz).
        </p>
        <div className="grid grid-cols-3 gap-2 font-mono text-[10px] text-zinc-300">
          <label className="space-y-1">
            <span className="flex justify-between">
              <span>Freq</span>
              <span className="text-amber-300">{Math.round(dspState.tucFreq)} Hz</span>
            </span>
            <input
              type="range"
              min={100}
              max={320}
              step={5}
              value={dspState.tucFreq}
              onChange={(e) => patch({ enabled: true, tucEnabled: true, tucFreq: Number(e.target.value) })}
              className="w-full accent-amber-400"
              style={{ touchAction: 'none' }}
            />
          </label>
          <label className="space-y-1">
            <span className="flex justify-between">
              <span>Ganho</span>
              <span className="text-amber-300">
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
              className="w-full accent-amber-400"
              style={{ touchAction: 'none' }}
            />
          </label>
          <label className="space-y-1">
            <span className="flex justify-between">
              <span>Q (foco)</span>
              <span className="text-amber-300">{dspState.tucQ.toFixed(1)}</span>
            </span>
            <input
              type="range"
              min={0.8}
              max={4.0}
              step={0.1}
              value={dspState.tucQ}
              onChange={(e) => patch({ enabled: true, tucEnabled: true, tucQ: Number(e.target.value) })}
              className="w-full accent-amber-400"
              style={{ touchAction: 'none' }}
            />
          </label>
        </div>
      </div>

      {/* Crossover HPF / LPF */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
        <div className="rounded-xl border border-white/[0.08] bg-white/[0.03] p-2.5 space-y-2">
          <div className="flex items-center justify-between">
            <span className="font-medium text-zinc-200">HPF (Sub-sônico)</span>
            <div className="flex items-center gap-1">
              {([12, 24] as const).map((sl) => (
                <button
                  key={sl}
                  type="button"
                  onClick={() => patch({ enabled: true, hpfEnabled: true, hpfSlope: sl })}
                  className={`rounded px-1.5 py-0.5 font-mono text-[9.5px] ${
                    dspState.hpfSlope === sl
                      ? 'bg-sky-500/25 text-sky-200'
                      : 'bg-white/[0.05] text-zinc-500'
                  }`}
                >
                  {sl}dB
                </button>
              ))}
              <button
                type="button"
                onClick={() => patch({ enabled: true, hpfEnabled: !dspState.hpfEnabled })}
                className={`rounded-full px-2 py-0.5 text-[9.5px] font-semibold ${
                  dspState.enabled && dspState.hpfEnabled
                    ? 'bg-emerald-500/20 text-emerald-300'
                    : 'bg-white/[0.05] text-zinc-500'
                }`}
              >
                {dspState.enabled && dspState.hpfEnabled ? 'ON' : 'OFF'}
              </button>
            </div>
          </div>
          <label className="block font-mono text-[10px] text-zinc-400 space-y-1">
            <span className="flex justify-between">
              <span>Corte baixo</span>
              <span className="text-zinc-200">{Math.round(dspState.hpfFreq)} Hz</span>
            </span>
            <input
              type="range"
              min={20}
              max={120}
              step={1}
              value={dspState.hpfFreq}
              onChange={(e) => patch({ enabled: true, hpfEnabled: true, hpfFreq: Number(e.target.value) })}
              className="w-full accent-sky-400"
              style={{ touchAction: 'none' }}
            />
          </label>
        </div>

        <div className="rounded-xl border border-white/[0.08] bg-white/[0.03] p-2.5 space-y-2">
          <div className="flex items-center justify-between">
            <span className="font-medium text-zinc-200">LPF (Corte Alto)</span>
            <div className="flex items-center gap-1">
              {([12, 24] as const).map((sl) => (
                <button
                  key={sl}
                  type="button"
                  onClick={() => patch({ enabled: true, lpfEnabled: true, lpfSlope: sl })}
                  className={`rounded px-1.5 py-0.5 font-mono text-[9.5px] ${
                    dspState.lpfSlope === sl
                      ? 'bg-sky-500/25 text-sky-200'
                      : 'bg-white/[0.05] text-zinc-500'
                  }`}
                >
                  {sl}dB
                </button>
              ))}
              <button
                type="button"
                onClick={() => patch({ enabled: true, lpfEnabled: !dspState.lpfEnabled })}
                className={`rounded-full px-2 py-0.5 text-[9.5px] font-semibold ${
                  dspState.enabled && dspState.lpfEnabled
                    ? 'bg-emerald-500/20 text-emerald-300'
                    : 'bg-white/[0.05] text-zinc-500'
                }`}
              >
                {dspState.enabled && dspState.lpfEnabled ? 'ON' : 'OFF'}
              </button>
            </div>
          </div>
          <label className="block font-mono text-[10px] text-zinc-400 space-y-1">
            <span className="flex justify-between">
              <span>Corte alto</span>
              <span className="text-zinc-200">{fmtFreq(dspState.lpfFreq)} Hz</span>
            </span>
            <input
              type="range"
              min={6000}
              max={20000}
              step={250}
              value={dspState.lpfFreq}
              onChange={(e) => patch({ enabled: true, lpfEnabled: true, lpfFreq: Number(e.target.value) })}
              className="w-full accent-sky-400"
              style={{ touchAction: 'none' }}
            />
          </label>
        </div>
      </div>

      {/* 3-Band Parametric EQ */}
      <div className="rounded-xl border border-white/[0.08] bg-white/[0.03] p-2.5 space-y-2">
        <div className="font-medium text-zinc-200">EQ Paramétrico (3 Bandas Livres)</div>
        <div className="space-y-2">
          {([0, 1, 2] as const).map((idx) => {
            const b = dspState.parametric[idx];
            return (
              <div key={idx} className="grid grid-cols-12 gap-1.5 items-center font-mono text-[10px]">
                <button
                  type="button"
                  onClick={() => patchParam(idx, { enabled: !b.enabled })}
                  className={`col-span-2 rounded-md border py-1 text-[9.5px] font-semibold ${
                    dspState.enabled && b.enabled
                      ? 'border-emerald-500/45 bg-emerald-500/20 text-emerald-300'
                      : 'border-white/[0.08] bg-white/[0.04] text-zinc-500'
                  }`}
                >
                  P{idx + 1}
                </button>
                <label className="col-span-4 space-y-0.5">
                  <span className="block text-[9px] text-zinc-400">{fmtFreq(b.freq)} Hz</span>
                  <input
                    type="range"
                    min={25}
                    max={16000}
                    step={idx === 0 ? 5 : idx === 1 ? 25 : 100}
                    value={b.freq}
                    onChange={(e) => patchParam(idx, { enabled: true, freq: Number(e.target.value) })}
                    className="w-full accent-emerald-400"
                    style={{ touchAction: 'none' }}
                  />
                </label>
                <label className="col-span-3 space-y-0.5">
                  <span className="block text-[9px] text-zinc-400">
                    {b.gain > 0 ? `+${b.gain.toFixed(1)}` : b.gain.toFixed(1)}dB
                  </span>
                  <input
                    type="range"
                    min={-12}
                    max={12}
                    step={0.5}
                    value={b.gain}
                    onChange={(e) => patchParam(idx, { enabled: true, gain: Number(e.target.value) })}
                    className="w-full accent-emerald-400"
                    style={{ touchAction: 'none' }}
                  />
                </label>
                <label className="col-span-3 space-y-0.5">
                  <span className="block text-[9px] text-zinc-400">Q {b.q.toFixed(1)}</span>
                  <input
                    type="range"
                    min={0.5}
                    max={6}
                    step={0.1}
                    value={b.q}
                    onChange={(e) => patchParam(idx, { enabled: true, q: Number(e.target.value) })}
                    className="w-full accent-emerald-400"
                    style={{ touchAction: 'none' }}
                  />
                </label>
              </div>
            );
          })}
        </div>
      </div>

      {/* Limiter */}
      <div className="rounded-xl border border-white/[0.08] bg-white/[0.03] p-2.5 space-y-2">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-1.5">
            <Shield className="h-3.5 w-3.5 text-emerald-400" />
            <span className="font-medium text-zinc-200">Limiter Anti-Clip</span>
          </div>
          <button
            type="button"
            onClick={() => patch({ enabled: true, limiterEnabled: !dspState.limiterEnabled })}
            className={`rounded-full px-2 py-0.5 text-[9.5px] font-semibold ${
              dspState.enabled && dspState.limiterEnabled
                ? 'bg-emerald-500/20 text-emerald-300'
                : 'bg-white/[0.05] text-zinc-500'
            }`}
          >
            {dspState.enabled && dspState.limiterEnabled ? 'ON' : 'OFF'}
          </button>
        </div>
        <div className="grid grid-cols-3 gap-2 font-mono text-[10px] text-zinc-400">
          <label className="space-y-1">
            <span className="flex justify-between">
              <span>Thresh</span>
              <span className="text-zinc-200">{dspState.limiterThreshold.toFixed(1)}dB</span>
            </span>
            <input
              type="range"
              min={-24}
              max={0}
              step={0.5}
              value={dspState.limiterThreshold}
              onChange={(e) => patch({ enabled: true, limiterEnabled: true, limiterThreshold: Number(e.target.value) })}
              className="w-full accent-emerald-400"
              style={{ touchAction: 'none' }}
            />
          </label>
          <label className="space-y-1">
            <span className="flex justify-between">
              <span>Ratio</span>
              <span className="text-zinc-200">{dspState.limiterRatio}:1</span>
            </span>
            <input
              type="range"
              min={2}
              max={20}
              step={1}
              value={dspState.limiterRatio}
              onChange={(e) => patch({ enabled: true, limiterEnabled: true, limiterRatio: Number(e.target.value) })}
              className="w-full accent-emerald-400"
              style={{ touchAction: 'none' }}
            />
          </label>
          <label className="space-y-1">
            <span className="flex justify-between">
              <span>Release</span>
              <span className="text-zinc-200">{Math.round(dspState.limiterRelease * 1000)}ms</span>
            </span>
            <input
              type="range"
              min={0.03}
              max={0.5}
              step={0.01}
              value={dspState.limiterRelease}
              onChange={(e) => patch({ enabled: true, limiterEnabled: true, limiterRelease: Number(e.target.value) })}
              className="w-full accent-emerald-400"
              style={{ touchAction: 'none' }}
            />
          </label>
        </div>
      </div>
    </div>
  );
}
