import { computeDynamicLoudness, EQ_FREQS, type LoudnessMode } from './audioPresets';

export type ConcertHallMode = 'off' | 'studio' | 'hall' | 'arena';
export type SubaoMode = 'off' | 'trio_goiano' | 'subao_extremo';

export interface ParametricBand {
  enabled: boolean;
  freq: number;
  gain: number;
  q: number;
}

export interface LimiterDiagnostics {
  grDb: number;
  peakDb: number;
  peakLinear: number;
  status: 'clean' | 'limiting' | 'clipping';
  clipping: boolean;
  flatTopCount: number;
  samples: Float32Array;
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
  concertHall: ConcertHallMode;
  subaoMode: SubaoMode;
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

export const CONCERT_HALL_OPTIONS: { id: ConcertHallMode; label: string; desc: string }[] = [
  { id: 'off', label: 'Off', desc: 'Sem ambiência (som direto)' },
  { id: 'studio', label: 'Estúdio', desc: 'Reflexões curtas e controladas (0.75s)' },
  { id: 'hall', label: 'Sala de Concertos', desc: 'Salão amplo e envolvente (1.85s)' },
  { id: 'arena', label: 'Show / Arena', desc: 'Palco aberto com cauda longa (2.9s)' },
];

export const SUBAO_OPTIONS: { id: SubaoMode; label: string; desc: string }[] = [
  { id: 'off', label: 'Off', desc: 'Sem reforço de subão' },
  { id: 'trio_goiano', label: 'Trio Goiano', desc: 'Subgrave redondo 44Hz + harmônico quente' },
  { id: 'subao_extremo', label: 'Subão Extremo', desc: 'Máxima pressão sub 38–60Hz com guarda 28Hz' },
];

export const CROSSOVER_WAY_PRESETS: {
  id: string;
  label: string;
  hpfEnabled: boolean;
  hpfFreq: number;
  hpfSlope: 12 | 24;
  lpfEnabled: boolean;
  lpfFreq: number;
  lpfSlope: 12 | 24;
}[] = [
  { id: 'full', label: 'Full Range', hpfEnabled: false, hpfFreq: 40, hpfSlope: 24, lpfEnabled: false, lpfFreq: 18000, lpfSlope: 12 },
  { id: 'sub', label: 'Sub (35–100)', hpfEnabled: true, hpfFreq: 35, hpfSlope: 24, lpfEnabled: true, lpfFreq: 100, lpfSlope: 24 },
  { id: 'mid', label: 'Médio (120–1.2k)', hpfEnabled: true, hpfFreq: 120, hpfSlope: 24, lpfEnabled: true, lpfFreq: 1200, lpfSlope: 24 },
  { id: 'driver', label: 'Driver (900–6k)', hpfEnabled: true, hpfFreq: 900, hpfSlope: 24, lpfEnabled: true, lpfFreq: 6000, lpfSlope: 12 },
  { id: 'tweeter', label: 'Tweeter (5k–20k)', hpfEnabled: true, hpfFreq: 5000, hpfSlope: 24, lpfEnabled: false, lpfFreq: 20000, lpfSlope: 12 },
];

export const DEFAULT_DSP_STATE: DspState = {
  enabled: false,
  hpfEnabled: false,
  hpfFreq: 40,
  hpfSlope: 24,
  lpfEnabled: false,
  lpfFreq: 18000,
  lpfSlope: 12,
  tucEnabled: false,
  tucFreq: 250,
  tucGain: 4.5,
  tucQ: 2.0,
  parametric: [
    { enabled: false, freq: 55, gain: 0, q: 1.4 },
    { enabled: false, freq: 850, gain: 0, q: 1.6 },
    { enabled: false, freq: 6500, gain: 0, q: 1.2 },
  ],
  concertHall: 'off',
  subaoMode: 'off',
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
    desc: 'HPF 42Hz 24dB + Tuc-Tuc 250Hz',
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
      tucFreq: 250,
      tucGain: 5.0,
      tucQ: 2.1,
      parametric: [
        { enabled: true, freq: 62, gain: 3.5, q: 1.5 },
        { enabled: true, freq: 780, gain: -2.0, q: 1.8 },
        { enabled: true, freq: 9500, gain: 2.5, q: 1.1 },
      ],
      concertHall: 'off',
      subaoMode: 'off',
      limiterEnabled: true,
      limiterThreshold: -2.0,
      limiterRatio: 14,
      limiterRelease: 0.12,
    },
  },
  {
    id: 'rachao_seco',
    label: 'Rachão Seco',
    desc: 'HPF 55Hz 24dB + Tuc-Tuc 315Hz',
    state: {
      ...DEFAULT_DSP_STATE,
      enabled: true,
      hpfEnabled: true,
      hpfFreq: 55,
      hpfSlope: 24,
      lpfEnabled: false,
      tucEnabled: true,
      tucFreq: 315,
      tucGain: 6.0,
      tucQ: 2.4,
      parametric: [
        { enabled: true, freq: 80, gain: 4.0, q: 1.6 },
        { enabled: true, freq: 600, gain: -2.5, q: 1.5 },
        { enabled: true, freq: 5200, gain: 2.5, q: 1.3 },
      ],
      concertHall: 'off',
      subaoMode: 'off',
      limiterEnabled: true,
      limiterThreshold: -1.5,
      limiterRatio: 16,
      limiterRelease: 0.1,
    },
  },
  {
    id: 'trio_goiano',
    label: 'Subão Trio Goiano',
    desc: 'Subão redondo 44Hz + harmônico quente + HPF 28Hz',
    state: {
      ...DEFAULT_DSP_STATE,
      enabled: true,
      hpfEnabled: true,
      hpfFreq: 28,
      hpfSlope: 24,
      lpfEnabled: true,
      lpfFreq: 17000,
      lpfSlope: 12,
      tucEnabled: true,
      tucFreq: 200,
      tucGain: 2.5,
      tucQ: 1.8,
      parametric: [
        { enabled: true, freq: 50, gain: 2.5, q: 1.3 },
        { enabled: true, freq: 900, gain: -1.5, q: 1.4 },
        { enabled: true, freq: 11000, gain: 2.0, q: 1.0 },
      ],
      concertHall: 'off',
      subaoMode: 'trio_goiano',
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
        freq: Math.max(20, Math.min(20000, Number(o.freq) || fb.freq)),
        gain: Math.max(-12, Math.min(12, Number(o.gain) || 0)),
        q: Math.max(0.4, Math.min(8, Number(o.q) || fb.q)),
      };
    };
    const arr = Array.isArray(p.parametric) ? p.parametric : [];
    const rawHall = String(p.concertHall || 'off');
    const concertHall: ConcertHallMode =
      rawHall === 'studio' || rawHall === 'hall' || rawHall === 'arena' ? rawHall : 'off';
    const rawSub = String(p.subaoMode || 'off');
    const subaoMode: SubaoMode =
      rawSub === 'trio_goiano' || rawSub === 'subao_extremo' ? rawSub : 'off';
    return {
      enabled: Boolean(p.enabled),
      hpfEnabled: Boolean(p.hpfEnabled),
      hpfFreq: Math.max(20, Math.min(16000, Number(p.hpfFreq) || 40)),
      hpfSlope: p.hpfSlope === 12 ? 12 : 24,
      lpfEnabled: Boolean(p.lpfEnabled),
      lpfFreq: Math.max(40, Math.min(20000, Number(p.lpfFreq) || 18000)),
      lpfSlope: p.lpfSlope === 24 ? 24 : 12,
      tucEnabled: Boolean(p.tucEnabled),
      tucFreq: Math.max(100, Math.min(450, Number(p.tucFreq) || 250)),
      tucGain: Math.max(-6, Math.min(10, Number(p.tucGain) ?? 4.5)),
      tucQ: Math.max(0.8, Math.min(5.0, Number(p.tucQ) || 2.0)),
      parametric: [
        normParam(arr[0], DEFAULT_DSP_STATE.parametric[0]),
        normParam(arr[1], DEFAULT_DSP_STATE.parametric[1]),
        normParam(arr[2], DEFAULT_DSP_STATE.parametric[2]),
      ],
      concertHall,
      subaoMode,
      limiterEnabled: p.limiterEnabled !== false,
      limiterThreshold: Math.max(-24, Math.min(0, Number(p.limiterThreshold) ?? -1.5)),
      limiterRatio: Math.max(2, Math.min(20, Number(p.limiterRatio) || 12)),
      limiterRelease: Math.max(0.03, Math.min(0.5, Number(p.limiterRelease) || 0.15)),
    };
  } catch {
    return { ...DEFAULT_DSP_STATE };
  }
}

function getSubaoParams(mode: SubaoMode): {
  guardHz: number;
  shelfDb: number;
  peakHz: number;
  peakDb: number;
  harmMix: number;
} {
  if (mode === 'trio_goiano') {
    return { guardHz: 28, shelfDb: 3.8, peakHz: 44, peakDb: 4.0, harmMix: 0.15 };
  }
  if (mode === 'subao_extremo') {
    return { guardHz: 30, shelfDb: 6.2, peakHz: 42, peakDb: 6.0, harmMix: 0.26 };
  }
  return { guardHz: 10, shelfDb: 0, peakHz: 44, peakDb: 0, harmMix: 0 };
}

function getHallParams(mode: ConcertHallMode): {
  duration: number;
  decay: number;
  dry: number;
  wet: number;
  lpfHz: number;
} {
  if (mode === 'studio') return { duration: 0.75, decay: 3.4, dry: 0.92, wet: 0.22, lpfHz: 7500 };
  if (mode === 'hall') return { duration: 1.85, decay: 2.35, dry: 0.85, wet: 0.36, lpfHz: 6200 };
  if (mode === 'arena') return { duration: 2.9, decay: 1.95, dry: 0.78, wet: 0.48, lpfHz: 5200 };
  return { duration: 0, decay: 2, dry: 1.0, wet: 0.0, lpfHz: 6500 };
}

function createWarmSatCurve(amount = 2.4): Float32Array<ArrayBuffer> {
  const n = 512;
  const buf = new ArrayBuffer(n * 4);
  const curve = new Float32Array(buf);
  const norm = Math.tanh(amount);
  for (let i = 0; i < n; i++) {
    const x = (i * 2) / n - 1;
    curve[i] = Math.tanh(x * amount) / norm;
  }
  return curve;
}

/**
 * Gera Impulse Response estéreo procedural para o modo "Sala de Concertos"
 * (sem arquivos externos: early reflections + cauda difusa estéreo descorrelacionada).
 */
function createConcertImpulse(ctx: AudioContext, mode: Exclude<ConcertHallMode, 'off'>): AudioBuffer {
  const cfg = getHallParams(mode);
  const sr = ctx.sampleRate || 48000;
  const len = Math.max(1024, Math.floor(sr * cfg.duration));
  const buffer = ctx.createBuffer(2, len, sr);
  const earlyTapsMs = mode === 'studio' ? [11, 19, 27] : mode === 'hall' ? [14, 23, 33, 45, 62] : [18, 31, 47, 68, 92, 121];

  for (let ch = 0; ch < 2; ch++) {
    const data = buffer.getChannelData(ch);
    // Seeded pseudo-random noise per channel for stereo width
    let seed = ch === 0 ? 13371 : 98765;
    const rand = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return (seed / 0xffffffff) * 2 - 1;
    };
    let lpState = 0;
    const damp = mode === 'arena' ? 0.62 : mode === 'hall' ? 0.54 : 0.42;

    for (let i = 0; i < len; i++) {
      const t = i / len;
      const env = Math.pow(1 - t, cfg.decay);
      // Smooth attack envelope (avoid abrupt click)
      const atk = Math.min(1, i / (sr * 0.012));
      const white = rand();
      // Simple 1-pole lowpass damping to emulate hall air absorption
      lpState = lpState * damp + white * (1 - damp);
      data[i] = lpState * env * atk * 0.58;
    }

    // Add distinct early reflections
    earlyTapsMs.forEach((ms, idx) => {
      const offset = Math.floor(((ms + (ch === 1 ? 3.5 : 0)) / 1000) * sr);
      if (offset > 0 && offset < len - 1) {
        data[offset] += (ch === 0 ? 1 : -1) * (0.42 / (idx + 1.2));
      }
    });
  }
  return buffer;
}

/**
 * Grafo completo Web Audio API:
 * source -> preamp -> hpf1 -> hpf2 -> lpf1 -> lpf2 -> subSonicGuard -> subShelf -> subPeak
 * -> loudLow -> loudHigh -> 10-band EQ -> tucTuc -> param[0..2]
 * -> [paralelo Subão Harmônico (<95Hz)] + [paralelo Sala de Concertos (Convolver)]
 * -> preLimiterSum -> limiter -> postLimiterAnalyser -> masterGain -> analyser -> destination
 */
export class AudioEngineGraph {
  readonly ctx: AudioContext;
  readonly analyser: AnalyserNode;
  readonly postLimiterAnalyser: AnalyserNode;
  private readonly srcNode: MediaElementAudioSourceNode;
  private readonly preamp: GainNode;
  private readonly hpf1: BiquadFilterNode;
  private readonly hpf2: BiquadFilterNode;
  private readonly lpf1: BiquadFilterNode;
  private readonly lpf2: BiquadFilterNode;
  private readonly subSonicGuard: BiquadFilterNode;
  private readonly subShelf: BiquadFilterNode;
  private readonly subPeak: BiquadFilterNode;
  private readonly subHarmLpf: BiquadFilterNode;
  private readonly subHarmShaper: WaveShaperNode;
  private readonly subHarmGain: GainNode;
  private readonly loudLow: BiquadFilterNode;
  private readonly loudHigh: BiquadFilterNode;
  private readonly eqFilters: BiquadFilterNode[];
  private readonly tucFilter: BiquadFilterNode;
  private readonly paramFilters: BiquadFilterNode[];
  private readonly postEqBus: GainNode;
  private readonly dryGain: GainNode;
  private readonly reverbHpf: BiquadFilterNode;
  private readonly convolver: ConvolverNode;
  private readonly reverbLpf: BiquadFilterNode;
  private readonly wetGain: GainNode;
  private readonly preLimiterSum: GainNode;
  private readonly limiter: DynamicsCompressorNode;
  private readonly masterGain: GainNode;
  private readonly element: HTMLAudioElement;
  private activeFilterNodes: BiquadFilterNode[] = [];
  private impulseCache = new Map<string, AudioBuffer>();
  private currentHallMode: ConcertHallMode = 'off';
  private readonly limSamplesBuf: Float32Array<ArrayBuffer>;
  private readonly limByteBuf: Uint8Array<ArrayBuffer>;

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
    this.hpf1.frequency.value = 5;
    this.hpf1.Q.value = 0.707;

    this.hpf2 = this.ctx.createBiquadFilter();
    this.hpf2.type = 'highpass';
    this.hpf2.frequency.value = 5;
    this.hpf2.Q.value = 0.707;

    this.lpf1 = this.ctx.createBiquadFilter();
    this.lpf1.type = 'lowpass';
    this.lpf1.frequency.value = 22050;
    this.lpf1.Q.value = 0.707;

    this.lpf2 = this.ctx.createBiquadFilter();
    this.lpf2.type = 'lowpass';
    this.lpf2.frequency.value = 22050;
    this.lpf2.Q.value = 0.707;

    // Subão Trio Goiano chain
    this.subSonicGuard = this.ctx.createBiquadFilter();
    this.subSonicGuard.type = 'highpass';
    this.subSonicGuard.frequency.value = 5;
    this.subSonicGuard.Q.value = 0.707;

    this.subShelf = this.ctx.createBiquadFilter();
    this.subShelf.type = 'lowshelf';
    this.subShelf.frequency.value = 55;
    this.subShelf.gain.value = 0;

    this.subPeak = this.ctx.createBiquadFilter();
    this.subPeak.type = 'peaking';
    this.subPeak.frequency.value = 44;
    this.subPeak.Q.value = 1.7;
    this.subPeak.gain.value = 0;

    this.subHarmLpf = this.ctx.createBiquadFilter();
    this.subHarmLpf.type = 'lowpass';
    this.subHarmLpf.frequency.value = 95;
    this.subHarmLpf.Q.value = 0.707;

    this.subHarmShaper = this.ctx.createWaveShaper();
    this.subHarmShaper.curve = createWarmSatCurve(2.2);
    this.subHarmShaper.oversample = 'none';

    this.subHarmGain = this.ctx.createGain();
    this.subHarmGain.gain.value = 0;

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
    this.tucFilter.frequency.value = 250;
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

    this.postEqBus = this.ctx.createGain();
    this.dryGain = this.ctx.createGain();
    this.dryGain.gain.value = 1;

    // Sala de Concertos parallel bus
    this.reverbHpf = this.ctx.createBiquadFilter();
    this.reverbHpf.type = 'highpass';
    this.reverbHpf.frequency.value = 140;
    this.reverbHpf.Q.value = 0.707;

    this.convolver = this.ctx.createConvolver();
    this.convolver.normalize = true;

    this.reverbLpf = this.ctx.createBiquadFilter();
    this.reverbLpf.type = 'lowpass';
    this.reverbLpf.frequency.value = 6200;
    this.reverbLpf.Q.value = 0.707;

    this.wetGain = this.ctx.createGain();
    this.wetGain.gain.value = 0;

    this.preLimiterSum = this.ctx.createGain();

    this.limiter = this.ctx.createDynamicsCompressor();
    this.limiter.threshold.value = -1.5;
    this.limiter.knee.value = 4;
    this.limiter.ratio.value = 12;
    this.limiter.attack.value = 0.002;
    this.limiter.release.value = 0.15;

    this.postLimiterAnalyser = this.ctx.createAnalyser();
    this.postLimiterAnalyser.fftSize = 512;
    this.postLimiterAnalyser.smoothingTimeConstant = 0;
    this.limSamplesBuf = new Float32Array(new ArrayBuffer(this.postLimiterAnalyser.fftSize * 4));
    this.limByteBuf = new Uint8Array(new ArrayBuffer(this.postLimiterAnalyser.fftSize));

    this.masterGain = this.ctx.createGain();

    this.analyser = this.ctx.createAnalyser();
    this.analyser.fftSize = 2048;
    this.analyser.minDecibels = -90;
    this.analyser.maxDecibels = -10;
    this.analyser.smoothingTimeConstant = 0.72;

    // Serial main chain up to postEqBus
    const serial: AudioNode[] = [
      this.srcNode,
      this.preamp,
      this.hpf1,
      this.hpf2,
      this.lpf1,
      this.lpf2,
      this.subSonicGuard,
      this.subShelf,
      this.subPeak,
      this.loudLow,
      this.loudHigh,
      ...this.eqFilters,
      this.tucFilter,
      ...this.paramFilters,
      this.postEqBus,
    ];
    for (let i = 0; i < serial.length - 1; i++) {
      serial[i].connect(serial[i + 1]);
    }

    // Parallel Subão harmonic warm generator (< 95 Hz)
    this.postEqBus.connect(this.subHarmLpf);
    this.subHarmLpf.connect(this.subHarmShaper);
    this.subHarmShaper.connect(this.subHarmGain);
    this.subHarmGain.connect(this.preLimiterSum);

    // Parallel Dry + Sala de Concertos Reverb
    this.postEqBus.connect(this.dryGain);
    this.dryGain.connect(this.preLimiterSum);

    this.postEqBus.connect(this.reverbHpf);
    this.reverbHpf.connect(this.convolver);
    this.convolver.connect(this.reverbLpf);
    this.reverbLpf.connect(this.wetGain);
    this.wetGain.connect(this.preLimiterSum);

    // Limiter -> postLimiterAnalyser -> masterGain -> analyser -> destination
    this.preLimiterSum.connect(this.limiter);
    this.limiter.connect(this.postLimiterAnalyser);
    this.postLimiterAnalyser.connect(this.masterGain);
    this.masterGain.connect(this.analyser);
    this.analyser.connect(this.ctx.destination);

    this.element.volume = 1;
  }

  resume(): void {
    if (this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
  }

  private ensureImpulse(mode: Exclude<ConcertHallMode, 'off'>): void {
    if (this.currentHallMode === mode && this.convolver.buffer) return;
    let buf = this.impulseCache.get(mode);
    if (!buf) {
      buf = createConcertImpulse(this.ctx, mode);
      this.impulseCache.set(mode, buf);
    }
    this.convolver.buffer = buf;
    this.currentHallMode = mode;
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
    const safeHpf = Math.min(maxFreq, Math.max(15, dsp.hpfFreq));
    this.hpf1.frequency.setTargetAtTime(hpfOn ? safeHpf : 5, now, 0.02);
    this.hpf2.frequency.setTargetAtTime(hpfOn && dsp.hpfSlope === 24 ? safeHpf : 5, now, 0.02);
    if (hpfOn) {
      active.push(this.hpf1);
      if (dsp.hpfSlope === 24) active.push(this.hpf2);
    }

    // Crossover LPF
    const lpfOn = dsp.enabled && dsp.lpfEnabled;
    const safeLpf = Math.min(maxFreq, Math.max(30, dsp.lpfFreq));
    this.lpf1.frequency.setTargetAtTime(lpfOn ? safeLpf : maxFreq, now, 0.02);
    this.lpf2.frequency.setTargetAtTime(lpfOn && dsp.lpfSlope === 24 ? safeLpf : maxFreq, now, 0.02);
    if (lpfOn) {
      active.push(this.lpf1);
      if (dsp.lpfSlope === 24) active.push(this.lpf2);
    }

    // Subão Trio Goiano
    const subOn = dsp.enabled && dsp.subaoMode !== 'off';
    const subP = getSubaoParams(subOn ? dsp.subaoMode : 'off');
    this.subSonicGuard.frequency.setTargetAtTime(subOn ? subP.guardHz : 5, now, 0.03);
    this.subShelf.gain.setTargetAtTime(subOn ? subP.shelfDb : 0, now, 0.03);
    this.subPeak.frequency.setTargetAtTime(subP.peakHz, now, 0.03);
    this.subPeak.gain.setTargetAtTime(subOn ? subP.peakDb : 0, now, 0.03);
    this.subHarmGain.gain.setTargetAtTime(subOn ? subP.harmMix : 0, now, 0.04);
    if (subOn) {
      active.push(this.subSonicGuard, this.subShelf, this.subPeak);
    }

    // Loudness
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
      f.frequency.setTargetAtTime(Math.min(maxFreq, Math.max(20, b.freq)), now, 0.02);
      f.Q.setTargetAtTime(Math.max(0.4, Math.min(8, b.q)), now, 0.02);
      f.gain.setTargetAtTime(on ? b.gain : 0, now, 0.02);
      if (on && Math.abs(b.gain) > 0.05) active.push(f);
    }

    this.activeFilterNodes = active;

    // Sala de Concertos (reverb bus)
    const hallMode: ConcertHallMode = dsp.enabled ? dsp.concertHall : 'off';
    const hallCfg = getHallParams(hallMode);
    if (hallMode !== 'off') {
      try {
        this.ensureImpulse(hallMode);
      } catch {
        // ignore if convolver fails on constrained device
      }
      this.reverbLpf.frequency.setTargetAtTime(hallCfg.lpfHz, now, 0.05);
    }
    this.dryGain.gain.setTargetAtTime(hallCfg.dry, now, 0.05);
    this.wetGain.gain.setTargetAtTime(hallCfg.wet, now, 0.05);

    // Limiter
    const limOn = dsp.enabled && dsp.limiterEnabled;
    this.limiter.threshold.setTargetAtTime(limOn ? dsp.limiterThreshold : 0, now, 0.02);
    this.limiter.ratio.setTargetAtTime(limOn ? dsp.limiterRatio : 1, now, 0.02);
    this.limiter.release.setTargetAtTime(limOn ? dsp.limiterRelease : 0.15, now, 0.02);

    // Master volume
    this.masterGain.gain.setTargetAtTime(effVol, now, 0.02);
    if (this.element.volume !== 1) this.element.volume = 1;
  }

  getLimiterReductionDb(): number {
    return Number.isFinite(this.limiter.reduction) ? Math.min(0, this.limiter.reduction) : 0;
  }

  getLimiterDiagnostics(): LimiterDiagnostics {
    const grDb = Math.abs(this.getLimiterReductionDb());
    const buf = this.limSamplesBuf;
    if (typeof this.postLimiterAnalyser.getFloatTimeDomainData === 'function') {
      this.postLimiterAnalyser.getFloatTimeDomainData(buf);
    } else {
      this.postLimiterAnalyser.getByteTimeDomainData(this.limByteBuf);
      for (let i = 0; i < buf.length; i++) {
        buf[i] = (this.limByteBuf[i] - 128) / 128;
      }
    }

    let peakLinear = 0;
    let flatTopCount = 0;
    let run = 0;
    for (let i = 0; i < buf.length; i++) {
      const a = Math.abs(buf[i]);
      if (a > peakLinear) peakLinear = a;
      const flat =
        a >= 0.96 ||
        (i > 0 && a >= 0.85 && Math.abs(buf[i] - buf[i - 1]) < 0.0025);
      if (flat) {
        run += 1;
        if (run > flatTopCount) flatTopCount = run;
      } else {
        run = 0;
      }
    }
    const peakDb = 20 * Math.log10(Math.max(1e-5, peakLinear));
    const clipping = peakLinear >= 0.985 || flatTopCount >= 4 || grDb >= 10.5;
    const status: LimiterDiagnostics['status'] = clipping
      ? 'clipping'
      : grDb >= 0.45
      ? 'limiting'
      : 'clean';

    return { grDb, peakDb, peakLinear, status, clipping, flatTopCount, samples: buf };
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
    this.impulseCache.clear();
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
  const subOn = dsp.enabled && dsp.subaoMode !== 'off';
  const subP = getSubaoParams(subOn ? dsp.subaoMode : 'off');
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
    if (subOn) {
      if (f < subP.guardHz) {
        db -= Math.log2(subP.guardHz / Math.max(10, f)) * 12;
      }
      if (f < 120) {
        db += subP.shelfDb * Math.max(0, 1 - Math.log2(Math.max(20, f) / 40) / 1.7);
      }
      const dSub = Math.log2(f / subP.peakHz);
      db += subP.peakDb * Math.exp(-(dSub * dSub) / 0.24);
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
