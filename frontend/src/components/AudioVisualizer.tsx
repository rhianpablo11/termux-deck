import { useEffect, useRef } from 'react';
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
}

const SPECTRUM_MARKERS = ['32', '125', '500', '2k', '8k', '16k'] as const;

export function AudioVisualizer({
  analyser,
  sampleRate,
  playing,
  mode,
  compact = false,
  themeColors,
}: AudioVisualizerProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const rafRef = useRef<number | null>(null);
  const peaksRef = useRef<number[]>(Array(32).fill(0));
  const peakHoldRef = useRef<number[]>(Array(32).fill(0));
  const peakVelRef = useRef<number[]>(Array(32).fill(0));
  const themeRef = useRef(themeColors);
  themeRef.current = themeColors;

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
      const h = canvas.clientHeight || (mode === 'radial' ? 120 : 68);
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
      const key = `${w}x${h}:${tc.isLight ? 'L' : 'D'}:${tc.accent400}:${tc.accent500}`;
      if (cachedGrad && gradKey === key) return cachedGrad;
      const g = ctx2d.createLinearGradient(0, h, 0, 0);
      if (tc.isLight) {
        g.addColorStop(0, `rgba(${tc.accent600}, 0.55)`);
        g.addColorStop(0.55, `rgba(${tc.accent500}, 0.88)`);
        g.addColorStop(1, `rgba(${tc.accent400}, 0.98)`);
      } else {
        g.addColorStop(0, `rgba(${tc.accent500}, 0.45)`);
        g.addColorStop(0.55, `rgba(${tc.accent400}, 0.88)`);
        g.addColorStop(1, `rgba(${tc.accent300}, 0.98)`);
      }
      cachedGrad = g;
      gradKey = key;
      return g;
    };

    const drawStatic = () => {
      const tc = themeRef.current;
      const { w, h } = ensureSize();
      ctx2d.clearRect(0, 0, w, h);
      if (mode === 'wave') {
        ctx2d.strokeStyle = tc.isLight
          ? `rgba(${tc.accent600}, 0.35)`
          : `rgba(${tc.accent400}, 0.32)`;
        ctx2d.lineWidth = 2;
        ctx2d.beginPath();
        ctx2d.moveTo(0, h / 2);
        ctx2d.lineTo(w, h / 2);
        ctx2d.stroke();
        return;
      }
      if (mode === 'radial') {
        const cx = w / 2;
        const cy = h / 2;
        const r = Math.min(w, h) * 0.28;
        ctx2d.strokeStyle = tc.isLight
          ? `rgba(${tc.accent600}, 0.30)`
          : `rgba(${tc.accent400}, 0.30)`;
        ctx2d.lineWidth = 2;
        ctx2d.beginPath();
        ctx2d.arc(cx, cy, r, 0, Math.PI * 2);
        ctx2d.stroke();
        return;
      }
      const gap = 3;
      const barW = Math.max(2, (w - gap * (bars - 1)) / bars);
      ctx2d.fillStyle = tc.isLight
        ? `rgba(${tc.accent600}, 0.25)`
        : `rgba(${tc.accent400}, 0.22)`;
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
    const waveData = new Uint8Array(analyser.fftSize);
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

    const draw = () => {
      if (document.hidden) {
        rafRef.current = null;
        return;
      }
      const tc = themeRef.current;
      const { w, h } = ensureSize();
      ctx2d.clearRect(0, 0, w, h);

      if (mode === 'wave') {
        // Real oscilloscope with rising zero-crossing trigger for stable wave display
        analyser.getByteTimeDomainData(waveData);
        let start = 0;
        const half = Math.floor(waveData.length / 2);
        for (let i = 1; i < half; i++) {
          if (waveData[i - 1] < 128 && waveData[i] >= 128) {
            start = i;
            break;
          }
        }
        const span = Math.min(360, waveData.length - start);
        const step = span / Math.max(60, Math.floor(w / 3));
        const pts: { x: number; y: number }[] = [];
        for (let i = 0; i < span; i += step) {
          const idx = Math.min(waveData.length - 1, Math.floor(start + i));
          const x = (i / span) * w;
          const v = (waveData[idx] - 128) / 128; // -1..+1
          const y = h / 2 + Math.max(-0.92, Math.min(0.92, v * 1.35)) * (h * 0.44);
          pts.push({ x, y });
        }
        if (pts.length > 2) {
          // Subtle fill under wave
          const fillGrad = ctx2d.createLinearGradient(0, 0, 0, h);
          fillGrad.addColorStop(0, `rgba(${tc.accent400}, 0.22)`);
          fillGrad.addColorStop(0.5, `rgba(${tc.accent400}, 0.04)`);
          fillGrad.addColorStop(1, `rgba(${tc.accent400}, 0.22)`);
          ctx2d.beginPath();
          ctx2d.moveTo(pts[0].x, h / 2);
          ctx2d.lineTo(pts[0].x, pts[0].y);
          for (let i = 1; i < pts.length - 1; i++) {
            const mx = (pts[i].x + pts[i + 1].x) / 2;
            const my = (pts[i].y + pts[i + 1].y) / 2;
            ctx2d.quadraticCurveTo(pts[i].x, pts[i].y, mx, my);
          }
          const last = pts[pts.length - 1];
          ctx2d.lineTo(last.x, last.y);
          ctx2d.lineTo(last.x, h / 2);
          ctx2d.closePath();
          ctx2d.fillStyle = fillGrad;
          ctx2d.fill();

          // Smooth line
          ctx2d.beginPath();
          ctx2d.moveTo(pts[0].x, pts[0].y);
          for (let i = 1; i < pts.length - 1; i++) {
            const mx = (pts[i].x + pts[i + 1].x) / 2;
            const my = (pts[i].y + pts[i + 1].y) / 2;
            ctx2d.quadraticCurveTo(pts[i].x, pts[i].y, mx, my);
          }
          ctx2d.lineTo(last.x, last.y);
          ctx2d.strokeStyle = tc.isLight
            ? `rgba(${tc.accent600}, 0.95)`
            : `rgba(${tc.accent300}, 0.95)`;
          ctx2d.lineWidth = 2.2;
          ctx2d.stroke();
        }
      } else if (mode === 'radial') {
        // Pulsing circular bass halo + radial frequency rays
        analyser.getByteFrequencyData(freqData);
        const cx = w / 2;
        const cy = h / 2;
        const bassAvg =
          (freqData[1] + freqData[2] + freqData[3] + freqData[4] + freqData[5]) / (5 * 255);
        const baseR = Math.min(w, h) * 0.22;
        const ringR = baseR + bassAvg * Math.min(w, h) * 0.08;
        const rayMax = Math.min(w, h) * 0.22;

        // Soft ambient glow ring
        const rg = ctx2d.createRadialGradient(cx, cy, baseR * 0.4, cx, cy, ringR + rayMax * 0.8);
        rg.addColorStop(0, `rgba(${tc.accent500}, ${0.12 + bassAvg * 0.22})`);
        rg.addColorStop(1, `rgba(${tc.accent500}, 0)`);
        ctx2d.fillStyle = rg;
        ctx2d.beginPath();
        ctx2d.arc(cx, cy, ringR + rayMax * 0.8, 0, Math.PI * 2);
        ctx2d.fill();

        const rays = 44;
        ctx2d.lineCap = 'round';
        for (let i = 0; i < rays; i++) {
          // Mirror symmetrically across left/right
          const symIdx = i < rays / 2 ? i : rays - 1 - i;
          const bIdx = Math.min(
            bars - 1,
            Math.floor((symIdx / (rays / 2)) * bars)
          );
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
              : `rgba(${tc.accent400}, ${0.42 + norm * 0.5})`;
          ctx2d.lineWidth = Math.max(2, Math.min(3.6, (Math.PI * 2 * ringR) / rays * 0.45));
          ctx2d.beginPath();
          ctx2d.moveTo(x0, y0);
          ctx2d.lineTo(x1, y1);
          ctx2d.stroke();
        }

        // Core circle
        ctx2d.strokeStyle = tc.isLight
          ? `rgba(${tc.accent600}, 0.85)`
          : `rgba(${tc.accent300}, 0.85)`;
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
          // Segmented LED VU console style with real gravity Peak-Hold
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
              if (frac > 0.82) ctx2d.fillStyle = '#f87171'; // red clip zone
              else if (frac > 0.62) ctx2d.fillStyle = '#fbbf24'; // amber
              else ctx2d.fillStyle = tc.isLight ? `rgb(${tc.accent600})` : `rgb(${tc.accent400})`;
              const y = h - (s + 1) * (segH + segGap);
              ctx2d.fillRect(x, y, barW, segH);
            }

            // Real peak-hold physics (holds ~22 frames then accelerates downward)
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
          // Smooth logarithmic bars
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
  }, [analyser, sampleRate, playing, mode, themeColors]);

  if (mode === 'off') return null;

  return (
    <div className="space-y-1">
      <canvas
        ref={canvasRef}
        className={`w-full block ${
          mode === 'radial'
            ? compact
              ? 'h-24'
              : 'h-32'
            : compact
            ? 'h-14'
            : 'h-[72px]'
        }`}
        aria-hidden="true"
      />
      {(mode === 'bars' || mode === 'peaks') && (
        <div className="flex items-center justify-between font-mono text-[9px] text-zinc-500 leading-none select-none">
          {SPECTRUM_MARKERS.map((m) => (
            <span key={m}>{m}</span>
          ))}
        </div>
      )}
    </div>
  );
}
