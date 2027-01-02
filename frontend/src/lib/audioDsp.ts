import { computeDynamicLoudness, EQ_FREQS, type LoudnessMode } from './audioPresets';

export interface ParametricBand {
  enabled: boolean;
  freq: number;
  gain: number;
  q: number;
}

export interface DspState {
  enabled: boolean;
  hpfEnabled: boolean;
  hpfFreq: number;
  hpfSlope: 12 | 24;
  lpfEnabled: boolean;
  lpfFreq: number;
  lpfSlope: 12 | 24;
  tucEnabled: boolean;
  tucFreq: number;
  tucGain: number;
  tucQ: number;
  parametric: [ParametricBand, ParametricBand, ParametricBand];
  limiterEnabled: boolean;
  limiterThreshold: number;
  limiterRatio: number;
  limiterRelease: number;
}

export interface EqState {
  enabled: boolean;
  preset: string;
  preamp: number;
  gains: number[];
  loudness: LoudnessMode;
}

export const EQ_STORAGE_KEY = 'termux-deck-audio-eq-v1';
export const DSP_STORAGE_KEY = 'termux-deck-audio-dsp-v1';

export const DEFAULT_DSP_STATE: DspState = {
  enabled: false,
  hpfEnabled: false,
  hpfFreq: 40,
  hpfSlope: 24,
  lpfEnabled: false,
  lpfFreq: 18000,
  lpfSlope: 12,
  tucEnabled: false,
  tucFreq: 200,
  tucGain: 4.5,
  tucQ: 2.0,
  parametric: [
    { enabled: false, freq: 55, gain: 0, q: 1.4 },
    { enabled: false, freq: 850, gain: 0, q: 1.6 },
    { enabled: false, freq: 6500, gain: 0, q: 1.2 },
  ],
  limiterEnabled: true,
  limiterThreshold: -1.5,
  limiterRatio: 12,
  limiterRelease: 0.15,
};

export interface DspPreset {
  id: string;
  label: string;
  desc: string;
  state: DspState;
}

export const DSP_PRESETS: DspPreset[] = [
  {
    id: 'bypass',
    label: 'Bypass',
    desc: 'Processador desligado',
    state: { ...DEFAULT_DSP_STATE },
  },
  {
    id: 'paredao_completo',
    label: 'Paredão Completo',
    desc: 'HPF 42Hz 24dB + Tuc-Tuc 200Hz',
    state: {
      ...DEFAULT_DSP_STATE,
      enabled: true,
      hpfEnabled: true,
      hpfFreq: 42,
      hpfSlope: 24,
      lpfEnabled: true,
      lpfFreq: 17500,
      lpfSlope: 12,
      tucEnabled: true,
      tucFreq: 200,
      tucGain: 5.0,
      tucQ: 2.1,
      parametric: [
        { enabled: true, freq: 62, gain: 3.5, q: 1.5 },
        { enabled: true, freq: 780, gain: -2.0, q: 1.8 },
        { enabled: true, freq: 9500, gain: 2.5, q: 1.1 },
      ],
      limiterEnabled: true,
      limiterThreshold: -2.0,
      limiterRatio: 14,
      limiterRelease: 0.12,
    },
  },
  {
    id: 'rachao_seco',
    label: 'Rachão Seco',
    desc: 'HPF 55Hz 24dB + Tuc-Tuc 180Hz',
    state: {
      ...DEFAULT_DSP_STATE,
      enabled: true,
      hpfEnabled: true,
      hpfFreq: 55,
      hpfSlope: 24,
      lpfEnabled: false,
      tucEnabled: true,
      tucFreq: 180,
      tucGain: 6.5,
      tucQ: 2.4,
      parametric: [
        { enabled: true, freq: 80, gain: 4.0, q: 1.6 },
        { enabled: true, freq: 600, gain: -2.5, q: 1.5 },
        { enabled: true, freq: 5200, gain: 2.5, q: 1.3 },
      ],
      limiterEnabled: true,
      limiterThreshold: -1.5,
      limiterRatio: 16,
      limiterRelease: 0.1,
    },
  },
  {
    id: 'subao_profundo',
    label: 'Subão Profundo',
    desc: 'HPF 28Hz 12dB + 50Hz +4.5dB',
    state: {
      ...DEFAULT_DSP_STATE,
      enabled: true,
      hpfEnabled: true,
      hpfFreq: 28,
      hpfSlope: 12,
      lpfEnabled: true,
      lpfFreq: 16500,
      lpfSlope: 12,
      tucEnabled: true,
      tucFreq: 160,
      tucGain: 2.5,
      tucQ: 1.8,
      parametric: [
        { enabled: true, freq: 50, gain: 4.5, q: 1.4 },
        { enabled: true, freq: 900, gain: -1.5, q: 1.4 },
        { enabled: true, freq: 11000, gain: 2.0, q: 1.0 },
      ],
      limiterEnabled: true,
      limiterThreshold: -2.5,
      limiterRatio: 12,
      limiterRelease: 0.18,
    },
  },
];

export function loadEqState(): EqState {
  try {
    const raw = localStorage.getItem(EQ_STORAGE_KEY);
    if (!raw) {
      return { enabled: true, preset: 'flat', preamp: 0, gains: Array(10).fill(0), loudness: 'off' };
    }
    const parsed = JSON.parse(raw) as Partial<EqState>;
    const gains =
      Array.isArray(parsed.gains) && parsed.gains.length === 10
        ? parsed.gains.map((g) => Math.max(-12, Math.min(12, Number(g) || 0)))
        : Array(10).fill(0);
    // Migrate legacy 'soft'/'strong' to 'fixed_soft'/'fixed_strong'
    let loud: LoudnessMode = 'off';
    const rawLoud = String(parsed.loudness || 'off');
    if (rawLoud === 'auto') loud = 'auto';
    else if (rawLoud === 'fixed_soft' || rawLoud === 'soft') loud = 'fixed_soft';
    else if (rawLoud === 'fixed_strong' || rawLoud === 'strong') loud = 'fixed_strong';
    return {
      enabled: parsed.enabled !== false,
      preset: typeof parsed.preset === 'string' ? parsed.preset : 'flat',
      preamp: Math.max(-12, Math.min(6, Number(parsed.preamp) || 0)),
      gains,
      loudness: loud,
    };
  } catch {
    return { enabled: true, preset: 'flat', preamp: 0, gains: Array(10).fill(0), loudness: 'off' };
  }
}

export function loadDspState(): DspState {
  try {
    const raw = localStorage.getItem(DSP_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_DSP_STATE };
    const p = JSON.parse(raw) as Partial<DspState>;
    const normParam = (b: unknown, fb: ParametricBand): ParametricBand => {
      if (!b || typeof b !== 'object') return { ...fb };
      const o = b as Partial<ParametricBand>;
      return {
        enabled: Boolean(o.enabled),
        freq: Math.max(25, Math.min(18000, Number(o.freq) || fb.freq)),
        gain: Math.max(-12, Math.min(12, Number(o.gain) || 0)),
        q: Math.max(0.4, Math.min(6, Number(o.q) || fb.q)),
      };
    };
    const arr = Array.isArray(p.parametric) ? p.parametric : [];
    return {
      enabled: Boolean(p.enabled),
      hpfEnabled: Boolean(p.hpfEnabled),
      hpfFreq: Math.max(20, Math.min(120, Number(p.hpfFreq) || 40)),
      hpfSlope: p.hpfSlope === 12 ? 12 : 24,
      lpfEnabled: Boolean(p.lpfEnabled),
      lpfFreq: Math.max(6000, Math.min(20000, Number(p.lpfFreq) || 18000)),
      lpfSlope: p.lpfSlope === 24 ? 24 : 12,
      tucEnabled: Boolean(p.tucEnabled),
      tucFreq: Math.max(100, Math.min(320, Number(p.tucFreq) || 200)),
      tucGain: Math.max(-6, Math.min(10, Number(p.tucGain) ?? 4.5)),
      tucQ: Math.max(0.8, Math.min(4.0, Number(p.tucQ) || 2.0)),
      parametric: [
        normParam(arr[0], DEFAULT_DSP_STATE.parametric[0]),
        normParam(arr[1], DEFAULT_DSP_STATE.parametric[1]),
        normParam(arr[2], DEFAULT_DSP_STATE.parametric[2]),
      ],
      limiterEnabled: p.limiterEnabled !== false,
      limiterThreshold: Math.max(-24, Math.min(0, Number(p.limiterThreshold) ?? -1.5)),
      limiterRatio: Math.max(2, Math.min(20, Number(p.limiterRatio) || 12)),
      limiterRelease: Math.max(0.03, Math.min(0.5, Number(p.limiterRelease) || 0.15)),
    };
  } catch {
    return { ...DEFAULT_DSP_STATE };
  }
}

/**
 * Grafo completo Web Audio API:
 * source -> preamp -> hpf1 -> hpf2 -> lpf1 -> lpf2 -> loudLow -> loudHigh
 * -> 10-band EQ -> tucTuc -> param[0..2] -> limiter -> masterGain -> analyser -> destination
 */
export class AudioEngineGraph {
  readonly ctx: AudioContext;
  readonly analyser: AnalyserNode;
  private readonly srcNode: MediaElementAudioSourceNode;
  private readonly preamp: GainNode;
  private readonly hpf1: BiquadFilterNode;
  private readonly hpf2: BiquadFilterNode;
  private readonly lpf1: BiquadFilterNode;
  private readonly lpf2: BiquadFilterNode;
  private readonly loudLow: BiquadFilterNode;
  private readonly loudHigh: BiquadFilterNode;
  private readonly eqFilters: BiquadFilterNode[];
  private readonly tucFilter: BiquadFilterNode;
  private readonly paramFilters: BiquadFilterNode[];
  private readonly limiter: DynamicsCompressorNode;
  private readonly masterGain: GainNode;
  private readonly element: HTMLAudioElement;
  private activeFilterNodes: BiquadFilterNode[] = [];

  constructor(el: HTMLAudioElement) {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) {
      throw new Error('Web Audio API indisponível.');
    }
    try {
      this.ctx = new AudioCtx({ latencyHint: 'playback' });
    } catch {
      this.ctx = new AudioCtx();
    }
    this.element = el;
    this.srcNode = this.ctx.createMediaElementSource(el);
    this.preamp = this.ctx.createGain();

    this.hpf1 = this.ctx.createBiquadFilter();
    this.hpf1.type = 'highpass';
    this.hpf1.frequency.value = 10;
    this.hpf1.Q.value = 0.707;

    this.hpf2 = this.ctx.createBiquadFilter();
    this.hpf2.type = 'highpass';
    this.hpf2.frequency.value = 10;
    this.hpf2.Q.value = 0.707;

    this.lpf1 = this.ctx.createBiquadFilter();
    this.lpf1.type = 'lowpass';
    this.lpf1.frequency.value = 22050;
    this.lpf1.Q.value = 0.707;

    this.lpf2 = this.ctx.createBiquadFilter();
    this.lpf2.type = 'lowpass';
    this.lpf2.frequency.value = 22050;
    this.lpf2.Q.value = 0.707;

    this.loudLow = this.ctx.createBiquadFilter();
    this.loudLow.type = 'lowshelf';
    this.loudLow.frequency.value = 75;
    this.loudLow.gain.value = 0;

    this.loudHigh = this.ctx.createBiquadFilter();
    this.loudHigh.type = 'highshelf';
    this.loudHigh.frequency.value = 10000;
    this.loudHigh.gain.value = 0;

    this.eqFilters = EQ_FREQS.map((freq, idx) => {
      const f = this.ctx.createBiquadFilter();
      f.type = idx === 0 ? 'lowshelf' : idx === 9 ? 'highshelf' : 'peaking';
      f.frequency.value = freq;
      if (f.type === 'peaking') f.Q.value = 1.414;
      f.gain.value = 0;
      return f;
    });

    this.tucFilter = this.ctx.createBiquadFilter();
    this.tucFilter.type = 'peaking';
    this.tucFilter.frequency.value = 200;
    this.tucFilter.Q.value = 2.0;
    this.tucFilter.gain.value = 0;

    this.paramFilters = DEFAULT_DSP_STATE.parametric.map((b) => {
      const f = this.ctx.createBiquadFilter();
      f.type = 'peaking';
      f.frequency.value = b.freq;
      f.Q.value = b.q;
      f.gain.value = 0;
      return f;
    });

    this.limiter = this.ctx.createDynamicsCompressor();
    this.limiter.threshold.value = -1.5;
    this.limiter.knee.value = 6;
    this.limiter.ratio.value = 12;
    this.limiter.attack.value = 0.003;
    this.limiter.release.value = 0.15;

    this.masterGain = this.ctx.createGain();

    this.analyser = this.ctx.createAnalyser();
    this.analyser.fftSize = 2048;
    this.analyser.minDecibels = -88;
    this.analyser.maxDecibels = -12;
    this.analyser.smoothingTimeConstant = 0.78;

    const chain: AudioNode[] = [
      this.srcNode,
      this.preamp,
      this.hpf1,
      this.hpf2,
      this.lpf1,
      this.lpf2,
      this.loudLow,
      this.loudHigh,
      ...this.eqFilters,
      this.tucFilter,
      ...this.paramFilters,
      this.limiter,
      this.masterGain,
      this.analyser,
      this.ctx.destination,
    ];
    for (let i = 0; i < chain.length - 1; i++) {
      chain[i].connect(chain[i + 1]);
    }
    this.element.volume = 1;
  }

  resume(): void {
    if (this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
  }

  apply(eq: EqState, dsp: DspState, volume: number, muted: boolean): void {
    const now = this.ctx.currentTime;
    const effVol = muted ? 0 : Math.max(0, Math.min(1, volume));
    const targetPreamp = eq.enabled ? Math.pow(10, eq.preamp / 20) : 1;
    this.preamp.gain.setTargetAtTime(targetPreamp, now, 0.02);

    const active: BiquadFilterNode[] = [];
    const maxFreq = Math.min(22050, (this.ctx.sampleRate || 48000) * 0.49);

    // Crossover HPF
    const hpfOn = dsp.enabled && dsp.hpfEnabled;
    this.hpf1.frequency.setTargetAtTime(hpfOn ? dsp.hpfFreq : 5, now, 0.02);
    this.hpf2.frequency.setTargetAtTime(hpfOn && dsp.hpfSlope === 24 ? dsp.hpfFreq : 5, now, 0.02);
    if (hpfOn) {
      active.push(this.hpf1);
      if (dsp.hpfSlope === 24) active.push(this.hpf2);
    }

    // Crossover LPF
    const lpfOn = dsp.enabled && dsp.lpfEnabled;
    this.lpf1.frequency.setTargetAtTime(lpfOn ? Math.min(maxFreq, dsp.lpfFreq) : maxFreq, now, 0.02);
    this.lpf2.frequency.setTargetAtTime(
      lpfOn && dsp.lpfSlope === 24 ? Math.min(maxFreq, dsp.lpfFreq) : maxFreq,
      now,
      0.02
    );
    if (lpfOn) {
      active.push(this.lpf1);
      if (dsp.lpfSlope === 24) active.push(this.lpf2);
    }

    // Loudness (auto or fixed)
    const loud = computeDynamicLoudness(eq.loudness, effVol);
    this.loudLow.gain.setTargetAtTime(loud.lowDb, now, 0.03);
    this.loudHigh.gain.setTargetAtTime(loud.highDb, now, 0.03);
    if (eq.loudness !== 'off' && (loud.lowDb > 0.05 || loud.highDb > 0.05)) {
      active.push(this.loudLow, this.loudHigh);
    }

    // 10-band graphic EQ
    for (let i = 0; i < 10; i++) {
      const db = eq.enabled ? eq.gains[i] : 0;
      this.eqFilters[i].gain.setTargetAtTime(db, now, 0.02);
      if (eq.enabled && Math.abs(db) > 0.05) active.push(this.eqFilters[i]);
    }

    // Tuc-Tuc do Médio
    const tucOn = dsp.enabled && dsp.tucEnabled;
    this.tucFilter.frequency.setTargetAtTime(dsp.tucFreq, now, 0.02);
    this.tucFilter.Q.setTargetAtTime(dsp.tucQ, now, 0.02);
    this.tucFilter.gain.setTargetAtTime(tucOn ? dsp.tucGain : 0, now, 0.02);
    if (tucOn && Math.abs(dsp.tucGain) > 0.05) active.push(this.tucFilter);

    // 3-band parametric EQ
    for (let i = 0; i < 3; i++) {
      const b = dsp.parametric[i];
      const f = this.paramFilters[i];
      const on = dsp.enabled && b.enabled;
      f.frequency.setTargetAtTime(Math.min(maxFreq, b.freq), now, 0.02);
      f.Q.setTargetAtTime(b.q, now, 0.02);
      f.gain.setTargetAtTime(on ? b.gain : 0, now, 0.02);
      if (on && Math.abs(b.gain) > 0.05) active.push(f);
    }

    this.activeFilterNodes = active;

    // Limiter
    const limOn = dsp.enabled && dsp.limiterEnabled;
    this.limiter.threshold.setTargetAtTime(limOn ? dsp.limiterThreshold : -1.0, now, 0.02);
    this.limiter.ratio.setTargetAtTime(limOn ? dsp.limiterRatio : 12, now, 0.02);
    this.limiter.release.setTargetAtTime(limOn ? dsp.limiterRelease : 0.15, now, 0.02);

    // Master volume
    this.masterGain.gain.setTargetAtTime(effVol, now, 0.02);
    if (this.element.volume !== 1) this.element.volume = 1;
  }

  getLimiterReductionDb(): number {
    return Number.isFinite(this.limiter.reduction) ? Math.min(0, this.limiter.reduction) : 0;
  }

  computeResponseCurve(freqs: Float32Array<ArrayBuffer>): Float32Array<ArrayBuffer> {
    const outDb = new Float32Array(freqs.length);
    const mag = new Float32Array(freqs.length);
    const phase = new Float32Array(freqs.length);
    for (const node of this.activeFilterNodes) {
      try {
        node.getFrequencyResponse(freqs, mag, phase);
        for (let i = 0; i < freqs.length; i++) {
          const m = Math.max(1e-4, mag[i]);
          outDb[i] += 20 * Math.log10(m);
        }
      } catch {
        // ignore unsupported node response
      }
    }
    return outDb;
  }

  dispose(): void {
    this.ctx.close().catch(() => {});
  }
}

/**
 * Calcula curva de resposta aproximada puramente em JS quando o AudioContext
 * ainda não foi iniciado (ex.: antes do primeiro play).
 */
export function estimateResponseCurveDb(
  freqs: Float32Array,
  eq: EqState,
  dsp: DspState,
  volume: number
): Float32Array {
  const out = new Float32Array(freqs.length);
  const loud = computeDynamicLoudness(eq.loudness, volume);
  for (let i = 0; i < freqs.length; i++) {
    const f = freqs[i];
    let db = 0;
    if (dsp.enabled && dsp.hpfEnabled && f < dsp.hpfFreq) {
      const oct = Math.log2(dsp.hpfFreq / Math.max(10, f));
      db -= oct * dsp.hpfSlope;
    }
    if (dsp.enabled && dsp.lpfEnabled && f > dsp.lpfFreq) {
      const oct = Math.log2(f / dsp.lpfFreq);
      db -= oct * dsp.lpfSlope;
    }
    if (eq.loudness !== 'off') {
      if (f < 220) db += loud.lowDb * Math.max(0, 1 - Math.log2(Math.max(20, f) / 40) / 2.6);
      if (f > 4000) db += loud.highDb * Math.min(1, Math.log2(f / 4000) / 1.5);
    }
    if (eq.enabled) {
      for (let b = 0; b < 10; b++) {
        const g = eq.gains[b];
        if (Math.abs(g) < 0.05) continue;
        const d = Math.log2(f / EQ_FREQS[b]);
        db += g * Math.exp(-(d * d) / 0.42);
      }
    }
    if (dsp.enabled && dsp.tucEnabled && Math.abs(dsp.tucGain) > 0.05) {
      const d = Math.log2(f / dsp.tucFreq);
      const w = 0.4 / Math.max(0.6, dsp.tucQ);
      db += dsp.tucGain * Math.exp(-(d * d) / Math.max(0.04, w));
    }
    if (dsp.enabled) {
      for (const p of dsp.parametric) {
        if (!p.enabled || Math.abs(p.gain) < 0.05) continue;
        const d = Math.log2(f / p.freq);
        const w = 0.45 / Math.max(0.5, p.q);
        db += p.gain * Math.exp(-(d * d) / Math.max(0.04, w));
      }
    }
    out[i] = Math.max(-24, Math.min(24, db));
  }
  return out;
}
