import { useEffect, useRef } from 'react';
import { estimateResponseCurveDb, type AudioEngineGraph, type DspState, type EqState } from '../lib/audioDsp';
import type { VisualizerMode } from '../lib/audioPresets';

export interface VizThemeColors {
  isLight: boolean;
  accent300: string;
  accent400: string;
  accent500: string;
  accent600: string;
}

interface AudioVisualizerProps {
  analyser: AnalyserNode | null;
  sampleRate: number;
  playing: boolean;
  mode: VisualizerMode;
  compact?: boolean;
  themeColors: VizThemeColors;
  engine?: AudioEngineGraph | null;
  eqState?: EqState;
  dspState?: DspState;
  volume?: number;
}

const SPECTRUM_MARKERS = ['32', '125', '500', '2k', '8k', '16k'] as const;
const SMAART_GRID_FREQS = [20, 50, 100, 200, 315, 500, 1000, 2000, 5000, 10000, 20000];
const SMAART_BANDS = 72;
const SMAART_FREQS = new Float32Array(new ArrayBuffer(SMAART_BANDS * 4));
for (let i = 0; i < SMAART_BANDS; i++) {
  SMAART_FREQS[i] = 20 * Math.pow(20000 / 20, i / (SMAART_BANDS - 1));
}

function fmtHzShort(hz: number): string {
  return hz >= 1000 ? `${hz / 1000}k` : `${hz}`;
}

export function AudioVisualizer({
  analyser,
  sampleRate,
  playing,
  mode,
  compact = false,
  themeColors,
  engine,
  eqState,
  dspState,
  volume = 1,
}: AudioVisualizerProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const rafRef = useRef<number | null>(null);
  const peaksRef = useRef<number[]>(Array(32).fill(0));
  const peakHoldRef = useRef<number[]>(Array(32).fill(0));
  const peakVelRef = useRef<number[]>(Array(32).fill(0));
  const rtaSmoothRef = useRef<Float32Array>(new Float32Array(SMAART_BANDS));
  const rtaPeakRef = useRef<Float32Array>(new Float32Array(SMAART_BANDS));
  const cachedCurveRef = useRef<Float32Array | null>(null);
  const themeRef = useRef(themeColors);
  themeRef.current = themeColors;
  const dspRef = useRef({ engine, eqState, dspState, volume });
  dspRef.current = { engine, eqState, dspState, volume };

  // Cache Smaart Transfer Function curve (only recompute when EQ/DSP changes, not every frame!)
  useEffect(() => {
    if (engine) {
      cachedCurveRef.current = engine.computeResponseCurve(SMAART_FREQS);
    } else if (eqState && dspState) {
      cachedCurveRef.current = estimateResponseCurveDb(SMAART_FREQS, eqState, dspState, volume);
    } else {
      cachedCurveRef.current = null;
    }
  }, [engine, eqState, dspState, volume]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || mode === 'off') return;
    const ctx2d = canvas.getContext('2d');
    if (!ctx2d) return;

    const reducedMotion =
      typeof window !== 'undefined' &&
      window.matchMedia &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    const bars = 28;
    const fMin = 28;
    const fMax = 17500;
    let cachedGrad: CanvasGradient | null = null;
    let gradKey = '';

    const ensureSize = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const w = canvas.clientWidth || 300;
      const h = canvas.clientHeight || (mode === 'radial' ? 120 : mode === 'smaart' ? 104 : 68);
      const tw = Math.round(w * dpr);
      const th = Math.round(h * dpr);
      if (canvas.width !== tw || canvas.height !== th) {
        canvas.width = tw;
        canvas.height = th;
      }
      ctx2d.setTransform(dpr, 0, 0, dpr, 0, 0);
      return { w, h };
    };

    const getBarGrad = (w: number, h: number, tc: VizThemeColors) => {
      const key = `${w}x${h}:${tc.accent400}:${tc.accent500}`;
      if (cachedGrad && gradKey === key) return cachedGrad;
      const g = ctx2d.createLinearGradient(0, h, 0, 0);
      g.addColorStop(0, `rgba(${tc.accent500}, 0.5)`);
      g.addColorStop(0.55, `rgba(${tc.accent400}, 0.9)`);
      g.addColorStop(1, `rgba(${tc.accent300}, 0.98)`);
      cachedGrad = g;
      gradKey = key;
      return g;
    };

    const drawSmaartFrame = (freqData: Uint8Array | null, sr: number) => {
      const { w, h } = ensureSize();
      ctx2d.fillStyle = '#060A10';
      ctx2d.fillRect(0, 0, w, h);

      const padL = 26;
      const padR = 8;
      const padT = 8;
      const padB = 16;
      const iw = w - padL - padR;
      const ih = h - padT - padB;
      const xForFreq = (f: number) =>
        padL + (Math.log(Math.max(20, Math.min(20000, f)) / 20) / Math.log(20000 / 20)) * iw;
      const yForDb = (db: number) =>
        padT + ((18 - Math.max(-18, Math.min(18, db))) / 36) * ih;

      // Grid lines (Smaart calibrated look)
      ctx2d.lineWidth = 1;
      ctx2d.font = '9px ui-monospace, SFMono-Regular, Menlo, monospace';
      for (const f of SMAART_GRID_FREQS) {
        const x = Math.round(xForFreq(f)) + 0.5;
        ctx2d.strokeStyle = f === 1000 ? 'rgba(56,189,248,0.18)' : 'rgba(148,163,184,0.11)';
        ctx2d.beginPath();
        ctx2d.moveTo(x, padT);
        ctx2d.lineTo(x, padT + ih);
        ctx2d.stroke();
        if (f !== 20 && f !== 20000) {
          ctx2d.fillStyle = 'rgba(148,163,184,0.72)';
          ctx2d.fillText(fmtHzShort(f), x - 8, h - 4);
        }
      }
      for (const db of [-12, 0, 12]) {
        const y = Math.round(yForDb(db)) + 0.5;
        ctx2d.strokeStyle = db === 0 ? 'rgba(148,163,184,0.34)' : 'rgba(148,163,184,0.11)';
        ctx2d.beginPath();
        ctx2d.moveTo(padL, y);
        ctx2d.lineTo(padL + iw, y);
        ctx2d.stroke();
        ctx2d.fillStyle = 'rgba(148,163,184,0.7)';
        ctx2d.fillText(db > 0 ? `+${db}` : `${db}`, 2, y + 3);
      }

      // Live 1/6-oct smoothed RTA trace + Peak Hold
      const rtaSmooth = rtaSmoothRef.current;
      const rtaPeak = rtaPeakRef.current;
      if (freqData && analyser) {
        const binHz = sr / analyser.fftSize;
        for (let i = 0; i < SMAART_BANDS; i++) {
          const fc = SMAART_FREQS[i];
          const fLow = fc * Math.pow(2, -1 / 12);
          const fHigh = fc * Math.pow(2, 1 / 12);
          const b0 = Math.max(1, Math.floor(fLow / binHz));
          const b1 = Math.min(freqData.length - 1, Math.max(b0, Math.ceil(fHigh / binHz)));
          let sum = 0;
          let peak = 0;
          for (let b = b0; b <= b1; b++) {
            const v = freqData[b];
            sum += v;
            if (v > peak) peak = v;
          }
          const avg = (sum / (b1 - b0 + 1)) * 0.6 + peak * 0.4;
          const norm = avg / 255;
          rtaSmooth[i] = norm > rtaSmooth[i] ? norm * 0.58 + rtaSmooth[i] * 0.42 : rtaSmooth[i] * 0.88 + norm * 0.12;
          rtaPeak[i] = norm >= rtaPeak[i] ? norm : Math.max(norm, rtaPeak[i] - 0.0045);
        }

        // Fill RTA area
        const rtaFill = ctx2d.createLinearGradient(0, padT, 0, padT + ih);
        rtaFill.addColorStop(0, 'rgba(56,189,248,0.28)');
        rtaFill.addColorStop(1, 'rgba(56,189,248,0.02)');
        ctx2d.beginPath();
        ctx2d.moveTo(xForFreq(SMAART_FREQS[0]), padT + ih);
        for (let i = 0; i < SMAART_BANDS; i++) {
          const x = xForFreq(SMAART_FREQS[i]);
          const y = padT + ih - rtaSmooth[i] * ih * 0.94;
          ctx2d.lineTo(x, y);
        }
        ctx2d.lineTo(xForFreq(SMAART_FREQS[SMAART_BANDS - 1]), padT + ih);
        ctx2d.closePath();
        ctx2d.fillStyle = rtaFill;
        ctx2d.fill();

        // Peak hold trace
        ctx2d.beginPath();
        for (let i = 0; i < SMAART_BANDS; i++) {
          const x = xForFreq(SMAART_FREQS[i]);
          const y = padT + ih - rtaPeak[i] * ih * 0.94;
          if (i === 0) ctx2d.moveTo(x, y);
          else ctx2d.lineTo(x, y);
        }
        ctx2d.strokeStyle = 'rgba(251,191,36,0.52)';
        ctx2d.lineWidth = 1;
        ctx2d.stroke();

        // Live RTA stroke
        ctx2d.beginPath();
        for (let i = 0; i < SMAART_BANDS; i++) {
          const x = xForFreq(SMAART_FREQS[i]);
          const y = padT + ih - rtaSmooth[i] * ih * 0.94;
          if (i === 0) ctx2d.moveTo(x, y);
          else ctx2d.lineTo(x, y);
        }
        ctx2d.strokeStyle = '#38bdf8';
        ctx2d.lineWidth = 1.6;
        ctx2d.stroke();
      }

      // Overlay cached Transfer Function EQ/DSP curve
      const { eqState: eq, dspState: dsp } = dspRef.current;
      const curve = cachedCurveRef.current;
      if (curve) {
        ctx2d.beginPath();
        for (let i = 0; i < SMAART_BANDS; i++) {
          const x = xForFreq(SMAART_FREQS[i]);
          const y = yForDb(curve[i]);
          if (i === 0) ctx2d.moveTo(x, y);
          else ctx2d.lineTo(x, y);
        }
        ctx2d.strokeStyle = dsp?.enabled || eq?.enabled ? '#34d399' : '#64748b';
        ctx2d.lineWidth = 2;
        ctx2d.stroke();

        if (dsp?.enabled && dsp.tucEnabled) {
          const tx = xForFreq(dsp.tucFreq);
          const ty = yForDb(dsp.tucGain);
          ctx2d.fillStyle = '#fbbf24';
          ctx2d.beginPath();
          ctx2d.arc(tx, ty, 3, 0, Math.PI * 2);
          ctx2d.fill();
        }
      }

      // Legend tags (top-right)
      ctx2d.font = '8.5px ui-monospace, SFMono-Regular, Menlo, monospace';
      ctx2d.fillStyle = '#38bdf8';
      ctx2d.fillText('RTA 1/6', w - 92, 16);
      ctx2d.fillStyle = '#34d399';
      ctx2d.fillText('TF EQ', w - 42, 16);
    };

    const drawStatic = () => {
      if (mode === 'smaart') {
        drawSmaartFrame(null, sampleRate || 48000);
        return;
      }
      const tc = themeRef.current;
      const { w, h } = ensureSize();
      ctx2d.clearRect(0, 0, w, h);
      if (mode === 'radial') {
        const cx = w / 2;
        const cy = h / 2;
        const r = Math.min(w, h) * 0.28;
        ctx2d.strokeStyle = `rgba(${tc.accent400}, 0.35)`;
        ctx2d.lineWidth = 2;
        ctx2d.beginPath();
        ctx2d.arc(cx, cy, r, 0, Math.PI * 2);
        ctx2d.stroke();
        return;
      }
      const gap = 3;
      const barW = Math.max(2, (w - gap * (bars - 1)) / bars);
      ctx2d.fillStyle = `rgba(${tc.accent400}, 0.28)`;
      for (let i = 0; i < bars; i++) {
        ctx2d.fillRect(i * (barW + gap), h - 4, barW, 4);
      }
    };

    if (!playing || reducedMotion || !analyser) {
      drawStatic();
      return;
    }

    const sr = sampleRate || 48000;
    const binHz = sr / analyser.fftSize;
    const freqData = new Uint8Array(analyser.frequencyBinCount);
    const ranges: [number, number][] = [];
    for (let i = 0; i < bars; i++) {
      const fLow = fMin * Math.pow(fMax / fMin, i / bars);
      const fHigh = fMin * Math.pow(fMax / fMin, (i + 1) / bars);
      const b0 = Math.max(1, Math.floor(fLow / binHz));
      const b1 = Math.min(freqData.length - 1, Math.max(b0, Math.ceil(fHigh / binHz)));
      ranges.push([b0, b1]);
    }

    const stopLoop = () => {
      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
    };

    const isCoarse =
      typeof window !== 'undefined' &&
      window.matchMedia &&
      window.matchMedia('(pointer: coarse)').matches;
    const minFrameMs = isCoarse ? 33 : 0; // ~30 FPS on phones to avoid audio underruns
    let lastFrameTs = 0;

    const draw = (ts = 0) => {
      if (document.hidden) {
        rafRef.current = null;
        return;
      }
      if (minFrameMs > 0 && ts - lastFrameTs < minFrameMs) {
        rafRef.current = requestAnimationFrame(draw);
        return;
      }
      lastFrameTs = ts;
      const tc = themeRef.current;

      if (mode === 'smaart') {
        analyser.getByteFrequencyData(freqData);
        drawSmaartFrame(freqData, sr);
      } else {
        const { w, h } = ensureSize();
        ctx2d.clearRect(0, 0, w, h);

        if (mode === 'radial') {
          analyser.getByteFrequencyData(freqData);
          const cx = w / 2;
          const cy = h / 2;
          const bassAvg =
            (freqData[1] + freqData[2] + freqData[3] + freqData[4] + freqData[5]) / (5 * 255);
          const baseR = Math.min(w, h) * 0.22;
          const ringR = baseR + bassAvg * Math.min(w, h) * 0.08;
          const rayMax = Math.min(w, h) * 0.22;

          const rg = ctx2d.createRadialGradient(cx, cy, baseR * 0.4, cx, cy, ringR + rayMax * 0.8);
          rg.addColorStop(0, `rgba(${tc.accent500}, ${0.14 + bassAvg * 0.22})`);
          rg.addColorStop(1, `rgba(${tc.accent500}, 0)`);
          ctx2d.fillStyle = rg;
          ctx2d.beginPath();
          ctx2d.arc(cx, cy, ringR + rayMax * 0.8, 0, Math.PI * 2);
          ctx2d.fill();

          const rays = 44;
          ctx2d.lineCap = 'round';
          for (let i = 0; i < rays; i++) {
            const symIdx = i < rays / 2 ? i : rays - 1 - i;
            const bIdx = Math.min(bars - 1, Math.floor((symIdx / (rays / 2)) * bars));
            const [b0, b1] = ranges[bIdx];
            let peak = 0;
            for (let b = b0; b <= b1; b++) {
              if (freqData[b] > peak) peak = freqData[b];
            }
            const norm = peak / 255;
            const len = 3 + norm * rayMax;
            const angle = (i / rays) * Math.PI * 2 - Math.PI / 2;
            const x0 = cx + Math.cos(angle) * ringR;
            const y0 = cy + Math.sin(angle) * ringR;
            const x1 = cx + Math.cos(angle) * (ringR + len);
            const y1 = cy + Math.sin(angle) * (ringR + len);
            ctx2d.strokeStyle =
              norm > 0.72
                ? `rgba(${tc.accent300}, 0.95)`
                : `rgba(${tc.accent400}, ${0.46 + norm * 0.5})`;
            ctx2d.lineWidth = Math.max(2, Math.min(3.6, ((Math.PI * 2 * ringR) / rays) * 0.45));
            ctx2d.beginPath();
            ctx2d.moveTo(x0, y0);
            ctx2d.lineTo(x1, y1);
            ctx2d.stroke();
          }

          ctx2d.strokeStyle = `rgba(${tc.accent300}, 0.9)`;
          ctx2d.lineWidth = 2;
          ctx2d.beginPath();
          ctx2d.arc(cx, cy, ringR - 2, 0, Math.PI * 2);
          ctx2d.stroke();
        } else {
          analyser.getByteFrequencyData(freqData);
          const gap = 3;
          const barW = Math.max(2, (w - gap * (bars - 1)) / bars);
          const peaks = peaksRef.current;
          const holds = peakHoldRef.current;
          const vels = peakVelRef.current;

          if (mode === 'peaks') {
            const segH = 4;
            const segGap = 2;
            const maxSegs = Math.max(4, Math.floor((h - 4) / (segH + segGap)));
            for (let i = 0; i < bars; i++) {
              const [b0, b1] = ranges[i];
              let peak = 0;
              let sum = 0;
              for (let b = b0; b <= b1; b++) {
                const v = freqData[b];
                if (v > peak) peak = v;
                sum += v;
              }
              const avg = sum / (b1 - b0 + 1);
              const norm = (0.68 * peak + 0.32 * avg) / 255;
              const litSegs = Math.max(0, Math.round(norm * maxSegs));
              const x = i * (barW + gap);

              for (let s = 0; s < litSegs; s++) {
                const frac = s / Math.max(1, maxSegs - 1);
                if (frac > 0.82) ctx2d.fillStyle = '#f87171';
                else if (frac > 0.62) ctx2d.fillStyle = '#fbbf24';
                else ctx2d.fillStyle = `rgb(${tc.accent400})`;
                const y = h - (s + 1) * (segH + segGap);
                ctx2d.fillRect(x, y, barW, segH);
              }

              if (litSegs >= (peaks[i] || 0)) {
                peaks[i] = litSegs;
                holds[i] = 22;
                vels[i] = 0;
              } else if ((holds[i] || 0) > 0) {
                holds[i] -= 1;
              } else {
                vels[i] = (vels[i] || 0) + 0.08;
                peaks[i] = Math.max(litSegs, (peaks[i] || 0) - vels[i]);
              }
              const pSeg = Math.round(peaks[i]);
              if (pSeg > 0) {
                const py = Math.max(1, h - pSeg * (segH + segGap));
                const frac = pSeg / maxSegs;
                ctx2d.fillStyle =
                  frac > 0.82 ? '#fca5a5' : frac > 0.62 ? '#fde68a' : '#f4f4f5';
                ctx2d.fillRect(x, py, barW, 2.5);
              }
            }
          } else {
            ctx2d.fillStyle = getBarGrad(w, h, tc);
            for (let i = 0; i < bars; i++) {
              const [b0, b1] = ranges[i];
              let peak = 0;
              let sum = 0;
              for (let b = b0; b <= b1; b++) {
                const v = freqData[b];
                if (v > peak) peak = v;
                sum += v;
              }
              const avg = sum / (b1 - b0 + 1);
              const norm = (0.65 * peak + 0.35 * avg) / 255;
              const bh = Math.max(3, Math.round(norm * (h - 4)));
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
          }
        }
      }
      rafRef.current = requestAnimationFrame(draw);
    };

    const onVis = () => {
      if (document.hidden) {
        stopLoop();
      } else if (rafRef.current === null) {
        rafRef.current = requestAnimationFrame(draw);
      }
    };
    document.addEventListener('visibilitychange', onVis);
    if (!document.hidden) rafRef.current = requestAnimationFrame(draw);

    return () => {
      document.removeEventListener('visibilitychange', onVis);
      stopLoop();
    };
  }, [analyser, sampleRate, playing, mode, themeColors, eqState, dspState, volume, engine]);

  if (mode === 'off') return null;

  return (
    <div className="preserve-dark rounded-xl bg-[#060A10] border border-white/[0.08] px-2 pt-1.5 pb-1 space-y-1">
      <canvas
        ref={canvasRef}
        className={`w-full block rounded-lg ${
          mode === 'radial'
            ? compact
              ? 'h-24'
              : 'h-32'
            : mode === 'smaart'
            ? compact
              ? 'h-[92px]'
              : 'h-[112px]'
            : compact
            ? 'h-14'
            : 'h-[72px]'
        }`}
        aria-hidden="true"
      />
      {(mode === 'bars' || mode === 'peaks') && (
        <div className="flex items-center justify-between font-mono text-[9px] text-zinc-400 leading-none select-none pb-0.5">
          {SPECTRUM_MARKERS.map((m) => (
            <span key={m}>{m}</span>
          ))}
        </div>
      )}
    </div>
  );
}
