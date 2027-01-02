import { computeDynamicLoudness, EQ_FREQS, type LoudnessMode } from './audioPresets';

export type ConcertHallMode = 'off' | 'studio' | 'hall' | 'cathedral' | 'arena';
export type SubaoMode = 'off' | 'trio_goiano' | 'subao_extremo';
export type WayId = 'sub' | 'woofer' | 'mid' | 'driver' | 'tweeter';

export interface ParametricBand {
  enabled: boolean;
  freq: number;
  gain: number;
  q: number;
}

export interface WayChannel {
  id: WayId;
  label: string;
  shortLabel: string;
  color: string;
  enabled: boolean;
  solo: boolean;
  hpfEnabled: boolean;
  hpfFreq: number;
  hpfSlope: 12 | 24;
  lpfEnabled: boolean;
  lpfFreq: number;
  lpfSlope: 12 | 24;
  gainDb: number;
  limiterEnabled: boolean;
  limiterThreshold: number;
  limiterRatio: number;
  limiterAttack: number;
  limiterRelease: number;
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
  parametric: ParametricBand[];
  concertHall: ConcertHallMode;
  concertHallMix: number;
  subaoMode: SubaoMode;
  limiterEnabled: boolean;
  limiterThreshold: number;
  limiterRatio: number;
  limiterRelease: number;
  multiWayEnabled: boolean;
  waysSchemaVersion?: number;
  ways: WayChannel[];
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

export const DEFAULT_PARAMETRIC_BANDS: ParametricBand[] = [
  { enabled: false, freq: 48, gain: 0, q: 1.4 },
  { enabled: false, freq: 140, gain: 0, q: 1.4 },
  { enabled: false, freq: 315, gain: 0, q: 1.6 },
  { enabled: false, freq: 1000, gain: 0, q: 1.5 },
  { enabled: false, freq: 3500, gain: 0, q: 1.4 },
  { enabled: false, freq: 10000, gain: 0, q: 1.2 },
];

export const PARAMETRIC_ROLE_LABELS = ['Sub', 'Grave', 'Médio-G', 'Médio', 'Presença', 'Brilho'];

export const DEFAULT_WAYS: WayChannel[] = [
  {
    id: 'sub',
    label: 'Via 1: Grave 18"',
    shortLabel: 'Grave 18"',
    color: '#f43f5e',
    enabled: true,
    solo: false,
    hpfEnabled: true,
    hpfFreq: 45,
    hpfSlope: 24,
    lpfEnabled: true,
    lpfFreq: 160,
    lpfSlope: 24,
    gainDb: 0,
    limiterEnabled: true,
    limiterThreshold: -3.0,
    limiterRatio: 16,
    limiterAttack: 0.014,
    limiterRelease: 0.2,
  },
  {
    id: 'woofer',
    label: 'Via 2: Médio 10"',
    shortLabel: 'Médio 10"',
    color: '#fb923c',
    enabled: true,
    solo: false,
    hpfEnabled: true,
    hpfFreq: 160,
    hpfSlope: 24,
    lpfEnabled: true,
    lpfFreq: 650,
    lpfSlope: 24,
    gainDb: 0,
    limiterEnabled: true,
    limiterThreshold: -2.0,
    limiterRatio: 12,
    limiterAttack: 0.006,
    limiterRelease: 0.12,
  },
  {
    id: 'mid',
    label: 'Via 3: Driver 2" (Fenólico)',
    shortLabel: 'Driver 2"',
    color: '#facc15',
    enabled: true,
    solo: false,
    hpfEnabled: true,
    hpfFreq: 650,
    hpfSlope: 24,
    lpfEnabled: true,
    lpfFreq: 2200,
    lpfSlope: 24,
    gainDb: 0,
    limiterEnabled: true,
    limiterThreshold: -3.5,
    limiterRatio: 16,
    limiterAttack: 0.003,
    limiterRelease: 0.1,
  },
  {
    id: 'driver',
    label: 'Via 4: Driver Titanium',
    shortLabel: 'Driver Ti',
    color: '#38bdf8',
    enabled: true,
    solo: false,
    hpfEnabled: true,
    hpfFreq: 2200,
    hpfSlope: 24,
    lpfEnabled: true,
    lpfFreq: 7500,
    lpfSlope: 24,
    gainDb: 0,
    limiterEnabled: true,
    limiterThreshold: -4.5,
    limiterRatio: 18,
    limiterAttack: 0.002,
    limiterRelease: 0.08,
  },
  {
    id: 'tweeter',
    label: 'Via 5: Super Tweeter',
    shortLabel: 'Tweeter',
    color: '#c084fc',
    enabled: true,
    solo: false,
    hpfEnabled: true,
    hpfFreq: 7500,
    hpfSlope: 24,
    lpfEnabled: false,
    lpfFreq: 20000,
    lpfSlope: 12,
    gainDb: 0,
    limiterEnabled: true,
    limiterThreshold: -5.0,
    limiterRatio: 20,
    limiterAttack: 0.001,
    limiterRelease: 0.065,
  },
];

export const CONCERT_HALL_OPTIONS: { id: ConcertHallMode; label: string; desc: string }[] = [
  { id: 'off', label: 'Off', desc: 'Sem ambiência (som direto)' },
  { id: 'studio', label: 'Estúdio', desc: 'Sala tratada, reflexões curtas (14 ms pre-delay · 0.8s)' },
  { id: 'hall', label: 'Sala de Concertos', desc: 'Acústica ampla e envolvente (24 ms pre-delay · 2.1s)' },
  { id: 'cathedral', label: 'Salão / Auditório', desc: 'Salão grande com cauda quente (30 ms pre-delay · 3.1s)' },
  { id: 'arena', label: 'Show / Arena', desc: 'Palco aberto com profundidade longa (34 ms pre-delay · 3.6s)' },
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
  limiterThreshold: number;
  limiterRatio: number;
  limiterRelease: number;
}[] = [
  { id: 'full', label: 'Full Range', hpfEnabled: false, hpfFreq: 45, hpfSlope: 24, lpfEnabled: false, lpfFreq: 20000, lpfSlope: 12, limiterThreshold: -1.5, limiterRatio: 12, limiterRelease: 0.15 },
  { id: 'sub', label: 'V1 Grave 18" (45–160)', hpfEnabled: true, hpfFreq: 45, hpfSlope: 24, lpfEnabled: true, lpfFreq: 160, lpfSlope: 24, limiterThreshold: -3.0, limiterRatio: 16, limiterRelease: 0.2 },
  { id: 'woofer', label: 'V2 Médio 10" (160–650)', hpfEnabled: true, hpfFreq: 160, hpfSlope: 24, lpfEnabled: true, lpfFreq: 650, lpfSlope: 24, limiterThreshold: -2.0, limiterRatio: 12, limiterRelease: 0.12 },
  { id: 'mid', label: 'V3 Driver 2" (650–2.2k)', hpfEnabled: true, hpfFreq: 650, hpfSlope: 24, lpfEnabled: true, lpfFreq: 2200, lpfSlope: 24, limiterThreshold: -3.5, limiterRatio: 16, limiterRelease: 0.1 },
  { id: 'driver', label: 'V4 Driver Ti (2.2k–7.5k)', hpfEnabled: true, hpfFreq: 2200, hpfSlope: 24, lpfEnabled: true, lpfFreq: 7500, lpfSlope: 24, limiterThreshold: -4.5, limiterRatio: 18, limiterRelease: 0.08 },
  { id: 'tweeter', label: 'V5 Tweeter (7.5k+)', hpfEnabled: true, hpfFreq: 7500, hpfSlope: 24, lpfEnabled: false, lpfFreq: 20000, lpfSlope: 12, limiterThreshold: -5.0, limiterRatio: 20, limiterRelease: 0.065 },
];

export const LIMITER_WAY_PRESETS: {
  id: string;
  label: string;
  desc: string;
  threshold: number;
  ratio: number;
  release: number;
}[] = [
  { id: 'safe_full', label: 'Full / Fone Seguro', desc: 'Proteção geral limpa contra picos', threshold: -1.5, ratio: 12, release: 0.15 },
  { id: 'v1_grave18', label: 'V1 · Grave 18"', desc: 'Release lento evita distorcer excursão do falante de 18"', threshold: -3.0, ratio: 16, release: 0.2 },
  { id: 'v2_medio10', label: 'V2 · Médio 10"', desc: 'Segura pancada mantendo ataque do Tuc-Tuc', threshold: -2.0, ratio: 12, release: 0.12 },
  { id: 'v3_driver2', label: 'V3 · Driver 2"', desc: 'Proteção rápida para driver fenólico de voz', threshold: -3.5, ratio: 16, release: 0.1 },
  { id: 'v4_driverti', label: 'V4 · Driver Ti', desc: 'Trava ágil p/ proteger diafragma titanium', threshold: -4.5, ratio: 18, release: 0.08 },
  { id: 'v5_tweeter', label: 'V5 · Tweeter', desc: 'Proteção máxima contra agudo excessivo', threshold: -5.0, ratio: 20, release: 0.065 },
];

function cloneWays(src: WayChannel[] = DEFAULT_WAYS): WayChannel[] {
  return src.map((w) => ({ ...w }));
}

function cloneParametric(src: ParametricBand[] = DEFAULT_PARAMETRIC_BANDS): ParametricBand[] {
  return src.map((b) => ({ ...b }));
}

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
  parametric: cloneParametric(DEFAULT_PARAMETRIC_BANDS),
  concertHall: 'off',
  concertHallMix: 0.42,
  subaoMode: 'off',
  limiterEnabled: true,
  limiterThreshold: -1.5,
  limiterRatio: 12,
  limiterRelease: 0.15,
  multiWayEnabled: false,
  waysSchemaVersion: 2,
  ways: cloneWays(DEFAULT_WAYS),
};

export interface DspPreset {
  id: string;
  label: string;
  desc: string;
  state: () => DspState;
}

export const DSP_PRESETS: DspPreset[] = [
  {
    id: 'bypass',
    label: 'Bypass',
    desc: 'Processador desligado',
    state: () => ({ ...DEFAULT_DSP_STATE, parametric: cloneParametric(), ways: cloneWays() }),
  },
  {
    id: 'paredao_completo',
    label: 'Paredão Completo',
    desc: 'HPF 42Hz LR24 + Tuc-Tuc 250Hz + 6B',
    state: () => {
      const p = cloneParametric();
      p[0] = { enabled: true, freq: 62, gain: 3.5, q: 1.5 };
      p[3] = { enabled: true, freq: 780, gain: -2.0, q: 1.8 };
      p[5] = { enabled: true, freq: 9500, gain: 2.5, q: 1.1 };
      return {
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
        parametric: p,
        limiterEnabled: true,
        limiterThreshold: -2.0,
        limiterRatio: 14,
        limiterRelease: 0.12,
        ways: cloneWays(),
      };
    },
  },
  {
    id: 'rachao_seco',
    label: 'Rachão Seco',
    desc: 'HPF 55Hz LR24 + Tuc-Tuc 315Hz',
    state: () => {
      const p = cloneParametric();
      p[1] = { enabled: true, freq: 85, gain: 3.5, q: 1.6 };
      p[3] = { enabled: true, freq: 650, gain: -2.5, q: 1.5 };
      p[4] = { enabled: true, freq: 5200, gain: 2.5, q: 1.3 };
      return {
        ...DEFAULT_DSP_STATE,
        enabled: true,
        hpfEnabled: true,
        hpfFreq: 55,
        hpfSlope: 24,
        tucEnabled: true,
        tucFreq: 315,
        tucGain: 6.0,
        tucQ: 2.4,
        parametric: p,
        limiterEnabled: true,
        limiterThreshold: -1.5,
        limiterRatio: 16,
        limiterRelease: 0.1,
        ways: cloneWays(),
      };
    },
  },
  {
    id: 'trio_goiano',
    label: 'Subão Trio Goiano',
    desc: 'Subão redondo 44Hz + harmônico quente + HPF 28Hz',
    state: () => {
      const p = cloneParametric();
      p[0] = { enabled: true, freq: 50, gain: 2.5, q: 1.3 };
      p[3] = { enabled: true, freq: 900, gain: -1.5, q: 1.4 };
      p[5] = { enabled: true, freq: 11000, gain: 2.0, q: 1.0 };
      return {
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
        parametric: p,
        subaoMode: 'trio_goiano',
        limiterEnabled: true,
        limiterThreshold: -2.5,
        limiterRatio: 12,
        limiterRelease: 0.18,
        ways: cloneWays(),
      };
    },
  },
  {
    id: 'mesa_5_vias',
    label: 'Mesa 5 Vias',
    desc: 'Ativa os 5 canais paralelos (Sub, Grave, Médio, Driver, Tweeter)',
    state: () => ({
      ...DEFAULT_DSP_STATE,
      enabled: true,
      multiWayEnabled: true,
      parametric: cloneParametric(),
      ways: cloneWays(),
    }),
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
    if (!raw) return { ...DEFAULT_DSP_STATE, parametric: cloneParametric(), ways: cloneWays() };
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

    // Migrate legacy 3-band parametric array into 6 bands cleanly
    const rawArr = Array.isArray(p.parametric) ? p.parametric : [];
    const parametric: ParametricBand[] = DEFAULT_PARAMETRIC_BANDS.map((fb, idx) =>
      normParam(rawArr[idx], fb)
    );

    // Load or migrate 5-way channel rack to Paredão Nordeste v2 (Grave 18", Médio 10", Driver 2", Driver Ti, Tweeter)
    const rawWays = p.waysSchemaVersion === 2 && Array.isArray(p.ways) ? p.ways : [];
    const ways: WayChannel[] = DEFAULT_WAYS.map((fw, idx) => {
      const rw = rawWays.find((x) => x && x.id === fw.id) || rawWays[idx];
      if (!rw || typeof rw !== 'object') return { ...fw };
      const o = rw as Partial<WayChannel>;
      return {
        ...fw,
        enabled: o.enabled !== false,
        solo: Boolean(o.solo),
        hpfEnabled: Boolean(o.hpfEnabled ?? fw.hpfEnabled),
        hpfFreq: Math.max(20, Math.min(16000, Number(o.hpfFreq) || fw.hpfFreq)),
        hpfSlope: o.hpfSlope === 12 ? 12 : 24,
        lpfEnabled: Boolean(o.lpfEnabled ?? fw.lpfEnabled),
        lpfFreq: Math.max(40, Math.min(20000, Number(o.lpfFreq) || fw.lpfFreq)),
        lpfSlope: o.lpfSlope === 12 ? 12 : 24,
        gainDb: Math.max(-12, Math.min(6, Number(o.gainDb) || 0)),
        limiterEnabled: o.limiterEnabled !== false,
        limiterThreshold: Math.max(-24, Math.min(0, Number(o.limiterThreshold) ?? fw.limiterThreshold)),
        limiterRatio: Math.max(2, Math.min(20, Number(o.limiterRatio) || fw.limiterRatio)),
        limiterAttack: Math.max(0.001, Math.min(0.05, Number(o.limiterAttack) || fw.limiterAttack)),
        limiterRelease: Math.max(0.03, Math.min(0.5, Number(o.limiterRelease) || fw.limiterRelease)),
      };
    });

    const rawHall = String(p.concertHall || 'off');
    const concertHall: ConcertHallMode =
      rawHall === 'studio' || rawHall === 'hall' || rawHall === 'cathedral' || rawHall === 'arena'
        ? rawHall
        : 'off';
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
      parametric,
      concertHall,
      concertHallMix: Math.max(0.1, Math.min(0.85, Number(p.concertHallMix) || 0.42)),
      subaoMode,
      limiterEnabled: p.limiterEnabled !== false,
      limiterThreshold: Math.max(-24, Math.min(0, Number(p.limiterThreshold) ?? -1.5)),
      limiterRatio: Math.max(2, Math.min(20, Number(p.limiterRatio) || 12)),
      limiterRelease: Math.max(0.03, Math.min(0.5, Number(p.limiterRelease) || 0.15)),
      multiWayEnabled: Boolean(p.multiWayEnabled),
      waysSchemaVersion: 2,
      ways,
    };
  } catch {
    return { ...DEFAULT_DSP_STATE, parametric: cloneParametric(), ways: cloneWays() };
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

function getHallParams(mode: ConcertHallMode, mix: number): {
  preDelayMs: number;
  duration: number;
  decay: number;
  dry: number;
  wet: number;
  lpfHz: number;
  damping: number;
} {
  const m = Math.max(0.1, Math.min(0.85, mix));
  if (mode === 'studio') return { preDelayMs: 14, duration: 0.65, decay: 3.3, dry: 1 - m * 0.25, wet: m * 0.65, lpfHz: 8200, damping: 0.42 };
  if (mode === 'hall') return { preDelayMs: 22, duration: 1.55, decay: 2.35, dry: 1 - m * 0.35, wet: m * 0.92, lpfHz: 6600, damping: 0.56 };
  if (mode === 'cathedral') return { preDelayMs: 28, duration: 2.15, decay: 2.05, dry: 1 - m * 0.42, wet: m * 1.05, lpfHz: 5600, damping: 0.65 };
  if (mode === 'arena') return { preDelayMs: 32, duration: 2.6, decay: 1.85, dry: 1 - m * 0.46, wet: m * 1.12, lpfHz: 5200, damping: 0.68 };
  return { preDelayMs: 0, duration: 0, decay: 2, dry: 1.0, wet: 0.0, lpfHz: 6500, damping: 0.5 };
}

function createWarmSatCurve(amount = 2.2): Float32Array<ArrayBuffer> {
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
 * Gera Impulse Response estéreo procedural com pre-delay real, múltiplas
 * reflexões iniciais descorrelacionadas e absorção progressiva de agudos.
 */
function createConcertImpulse(ctx: AudioContext, mode: Exclude<ConcertHallMode, 'off'>): AudioBuffer {
  const cfg = getHallParams(mode, 0.5);
  const sr = ctx.sampleRate || 48000;
  const preDelaySamples = Math.floor((cfg.preDelayMs / 1000) * sr);
  const tailLen = Math.max(1024, Math.floor(sr * cfg.duration));
  const len = preDelaySamples + tailLen;
  const buffer = ctx.createBuffer(2, len, sr);
  const earlyTapsMs =
    mode === 'studio'
      ? [9, 15, 22, 31]
      : mode === 'hall'
      ? [12, 19, 28, 39, 52, 68]
      : mode === 'cathedral'
      ? [16, 26, 39, 55, 74, 96, 122]
      : [18, 31, 47, 68, 92, 121, 154];

  for (let ch = 0; ch < 2; ch++) {
    const data = buffer.getChannelData(ch);
    let seed = ch === 0 ? 13371 : 98765;
    const rand = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return (seed / 0xffffffff) * 2 - 1;
    };
    let lpState = 0;

    // Early reflections right after initial gap
    earlyTapsMs.forEach((ms, idx) => {
      const spread = ch === 1 ? 3.2 : 0;
      const offset = Math.floor(((ms + spread) / 1000) * sr);
      if (offset > 0 && offset < len - 1) {
        data[offset] += (idx % 2 === ch ? 1 : -0.85) * (0.48 / (idx + 1.15));
      }
    });

    // Diffuse tail after pre-delay with progressive high-frequency absorption
    for (let i = 0; i < tailLen; i++) {
      const t = i / tailLen;
      const env = Math.pow(1 - t, cfg.decay);
      const atk = Math.min(1, i / (sr * 0.018));
      const dynDamp = Math.min(0.88, cfg.damping + t * 0.24);
      const white = rand();
      lpState = lpState * dynDamp + white * (1 - dynDamp);
      data[preDelaySamples + i] += lpState * env * atk * 0.56;
    }
  }
  return buffer;
}

interface WayNodeBank {
  hpf1: BiquadFilterNode;
  hpf2: BiquadFilterNode;
  lpf1: BiquadFilterNode;
  lpf2: BiquadFilterNode;
  gain: GainNode;
  limiter: DynamicsCompressorNode;
  mute: GainNode;
}

/**
 * Grafo completo Web Audio API:
 * source -> preamp -> hpf1/2(Q=0) -> lpf1/2(Q=0) -> subSonicGuard(Q=0) -> subShelf -> subPeak
 * -> loudLow -> loudHigh -> 10-band EQ -> tucTuc -> param[0..5] -> postEqBus
 * -> [Subão Harmônico <95Hz] + [Dry/Sala de Concertos Convolver] -> routerBus
 * -> (singleRouteGain OU 5 Bancos Paralelos CH1..CH5 com LR24 + Limiter individual)
 * -> preLimiterSum -> masterLimiter -> postLimiterAnalyser -> masterGain -> analyser -> destination
 *
 * IMPORTANTE: Em Web Audio API, BiquadFilterNode.Q para 'highpass' e 'lowpass' é em dB!
 * Q=0 produz resposta Butterworth plana (-3.01 dB no corte, 0 dB na banda passante).
 * Dois estágios em série com Q=0 produzem Linkwitz-Riley 24 dB/oct (-6.02 dB no corte, ZERO pico!).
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
  private readonly routerBus: GainNode;
  private readonly singleRouteGain: GainNode;
  private readonly wayBanks: WayNodeBank[];
  private readonly preLimiterSum: GainNode;
  private readonly limiter: DynamicsCompressorNode;
  private readonly masterGain: GainNode;
  private readonly element: HTMLAudioElement;
  private activeFilterNodes: BiquadFilterNode[] = [];
  private impulseCache = new Map<string, AudioBuffer>();
  private currentHallMode: ConcertHallMode = 'off';
  private readonly limSamplesBuf: Float32Array<ArrayBuffer>;
  private readonly limByteBuf: Uint8Array<ArrayBuffer>;
  private lastWayStates: WayChannel[] = cloneWays();
  private lastMultiWay = false;
  // True bypass connection tracking (disconnects idle heavy DSP branches on mobile!)
  private subHarmConnected = false;
  private reverbConnected = false;
  private singleConnected = true;
  private wayConnected: boolean[] = [false, false, false, false, false];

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

    // Master crossover filters: Q = 0 dB (Butterworth flat, zero resonant bump!)
    this.hpf1 = this.ctx.createBiquadFilter();
    this.hpf1.type = 'highpass';
    this.hpf1.frequency.value = 5;
    this.hpf1.Q.value = 0;

    this.hpf2 = this.ctx.createBiquadFilter();
    this.hpf2.type = 'highpass';
    this.hpf2.frequency.value = 5;
    this.hpf2.Q.value = 0;

    this.lpf1 = this.ctx.createBiquadFilter();
    this.lpf1.type = 'lowpass';
    this.lpf1.frequency.value = 22050;
    this.lpf1.Q.value = 0;

    this.lpf2 = this.ctx.createBiquadFilter();
    this.lpf2.type = 'lowpass';
    this.lpf2.frequency.value = 22050;
    this.lpf2.Q.value = 0;

    // Subão Trio Goiano chain
    this.subSonicGuard = this.ctx.createBiquadFilter();
    this.subSonicGuard.type = 'highpass';
    this.subSonicGuard.frequency.value = 5;
    this.subSonicGuard.Q.value = 0;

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
    this.subHarmLpf.Q.value = 0;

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

    // 6-band Parametric EQ
    this.paramFilters = DEFAULT_PARAMETRIC_BANDS.map((b) => {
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
    this.reverbHpf.frequency.value = 160;
    this.reverbHpf.Q.value = 0;

    this.convolver = this.ctx.createConvolver();
    this.convolver.normalize = true;

    this.reverbLpf = this.ctx.createBiquadFilter();
    this.reverbLpf.type = 'lowpass';
    this.reverbLpf.frequency.value = 6600;
    this.reverbLpf.Q.value = 0;

    this.wetGain = this.ctx.createGain();
    this.wetGain.gain.value = 0;

    this.routerBus = this.ctx.createGain();
    this.singleRouteGain = this.ctx.createGain();
    this.singleRouteGain.gain.value = 1;

    // 5 parallel way banks (CH1..CH5)
    this.wayBanks = DEFAULT_WAYS.map((w) => {
      const hpf1 = this.ctx.createBiquadFilter();
      hpf1.type = 'highpass';
      hpf1.frequency.value = w.hpfFreq;
      hpf1.Q.value = 0;
      const hpf2 = this.ctx.createBiquadFilter();
      hpf2.type = 'highpass';
      hpf2.frequency.value = w.hpfFreq;
      hpf2.Q.value = 0;
      const lpf1 = this.ctx.createBiquadFilter();
      lpf1.type = 'lowpass';
      lpf1.frequency.value = w.lpfFreq;
      lpf1.Q.value = 0;
      const lpf2 = this.ctx.createBiquadFilter();
      lpf2.type = 'lowpass';
      lpf2.frequency.value = w.lpfFreq;
      lpf2.Q.value = 0;
      const gain = this.ctx.createGain();
      const limiter = this.ctx.createDynamicsCompressor();
      limiter.knee.value = 3;
      limiter.threshold.value = w.limiterThreshold;
      limiter.ratio.value = w.limiterRatio;
      limiter.attack.value = w.limiterAttack;
      limiter.release.value = w.limiterRelease;
      const mute = this.ctx.createGain();
      mute.gain.value = 0;
      return { hpf1, hpf2, lpf1, lpf2, gain, limiter, mute };
    });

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

    // Parallel internal wiring (branch entry/exit disconnected until enabled = true bypass!)
    this.subHarmLpf.connect(this.subHarmShaper);
    this.subHarmShaper.connect(this.subHarmGain);

    // Parallel Dry always connected
    this.postEqBus.connect(this.dryGain);
    this.dryGain.connect(this.routerBus);

    // Reverb internal wiring (connected on-demand when concertHall !== 'off')
    this.reverbHpf.connect(this.convolver);
    this.convolver.connect(this.reverbLpf);
    this.reverbLpf.connect(this.wetGain);

    // Single-way direct route starts connected; 5-way banks start disconnected (0% CPU!)
    this.routerBus.connect(this.singleRouteGain);
    this.singleRouteGain.connect(this.preLimiterSum);

    for (const bank of this.wayBanks) {
      bank.hpf1.connect(bank.hpf2);
      bank.hpf2.connect(bank.lpf1);
      bank.lpf1.connect(bank.lpf2);
      bank.lpf2.connect(bank.gain);
      bank.gain.connect(bank.limiter);
      bank.limiter.connect(bank.mute);
    }

    // Master Limiter -> postLimiterAnalyser -> masterGain -> analyser -> destination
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
    const multiOn = dsp.enabled && dsp.multiWayEnabled;
    this.lastMultiWay = multiOn;
    this.lastWayStates = dsp.ways;

    // Master Crossover HPF/LPF (disabled automatically when 5-way parallel rack is ON)
    const hpfOn = dsp.enabled && !multiOn && dsp.hpfEnabled;
    const safeHpf = Math.min(maxFreq, Math.max(15, dsp.hpfFreq));
    this.hpf1.frequency.setTargetAtTime(hpfOn ? safeHpf : 5, now, 0.02);
    this.hpf2.frequency.setTargetAtTime(hpfOn && dsp.hpfSlope === 24 ? safeHpf : 5, now, 0.02);
    if (hpfOn) {
      active.push(this.hpf1);
      if (dsp.hpfSlope === 24) active.push(this.hpf2);
    }

    const lpfOn = dsp.enabled && !multiOn && dsp.lpfEnabled;
    const safeLpf = Math.min(maxFreq, Math.max(30, dsp.lpfFreq));
    this.lpf1.frequency.setTargetAtTime(lpfOn ? safeLpf : maxFreq, now, 0.02);
    this.lpf2.frequency.setTargetAtTime(lpfOn && dsp.lpfSlope === 24 ? safeLpf : maxFreq, now, 0.02);
    if (lpfOn) {
      active.push(this.lpf1);
      if (dsp.lpfSlope === 24) active.push(this.lpf2);
    }

    // Subão Trio Goiano (+ true bypass connect/disconnect)
    const subOn = dsp.enabled && dsp.subaoMode !== 'off';
    const subP = getSubaoParams(subOn ? dsp.subaoMode : 'off');
    this.subSonicGuard.frequency.setTargetAtTime(subOn ? subP.guardHz : 5, now, 0.03);
    this.subShelf.gain.setTargetAtTime(subOn ? subP.shelfDb : 0, now, 0.03);
    this.subPeak.frequency.setTargetAtTime(subP.peakHz, now, 0.03);
    this.subPeak.gain.setTargetAtTime(subOn ? subP.peakDb : 0, now, 0.03);
    this.subHarmGain.gain.setTargetAtTime(subOn ? subP.harmMix : 0, now, 0.04);
    if (subOn && !this.subHarmConnected) {
      try {
        this.postEqBus.connect(this.subHarmLpf);
        this.subHarmGain.connect(this.routerBus);
        this.subHarmConnected = true;
      } catch {
        // ignore
      }
    } else if (!subOn && this.subHarmConnected) {
      try {
        this.postEqBus.disconnect(this.subHarmLpf);
        this.subHarmGain.disconnect(this.routerBus);
        this.subHarmConnected = false;
      } catch {
        // ignore
      }
    }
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

    // 6-band parametric EQ
    for (let i = 0; i < this.paramFilters.length; i++) {
      const b = dsp.parametric[i];
      const f = this.paramFilters[i];
      const on = Boolean(dsp.enabled && b && b.enabled);
      f.frequency.setTargetAtTime(Math.min(maxFreq, Math.max(20, b?.freq || 1000)), now, 0.02);
      f.Q.setTargetAtTime(Math.max(0.4, Math.min(8, b?.q || 1.4)), now, 0.02);
      f.gain.setTargetAtTime(on ? b.gain : 0, now, 0.02);
      if (on && b && Math.abs(b.gain) > 0.05) active.push(f);
    }

    this.activeFilterNodes = active;

    // Sala de Concertos (true bypass connect/disconnect — 0% CPU when Off!)
    const hallMode: ConcertHallMode = dsp.enabled ? dsp.concertHall : 'off';
    const hallCfg = getHallParams(hallMode, dsp.concertHallMix ?? 0.42);
    if (hallMode !== 'off') {
      try {
        this.ensureImpulse(hallMode);
      } catch {
        // ignore if convolver fails on constrained device
      }
      this.reverbLpf.frequency.setTargetAtTime(hallCfg.lpfHz, now, 0.05);
      if (!this.reverbConnected) {
        try {
          this.postEqBus.connect(this.reverbHpf);
          this.wetGain.connect(this.routerBus);
          this.reverbConnected = true;
        } catch {
          // ignore
        }
      }
    } else if (this.reverbConnected) {
      try {
        this.postEqBus.disconnect(this.reverbHpf);
        this.wetGain.disconnect(this.routerBus);
        this.reverbConnected = false;
      } catch {
        // ignore
      }
    }
    this.dryGain.gain.setTargetAtTime(hallCfg.dry, now, 0.04);
    this.wetGain.gain.setTargetAtTime(hallCfg.wet, now, 0.04);

    // 5-Way Parallel Rack routing (true bypass: disconnect idle channels!)
    const wantSingle = !multiOn;
    if (wantSingle && !this.singleConnected) {
      try {
        this.routerBus.connect(this.singleRouteGain);
        this.singleConnected = true;
      } catch {
        // ignore
      }
    } else if (!wantSingle && this.singleConnected) {
      try {
        this.routerBus.disconnect(this.singleRouteGain);
        this.singleConnected = false;
      } catch {
        // ignore
      }
    }
    this.singleRouteGain.gain.setTargetAtTime(wantSingle ? 1 : 0, now, 0.02);

    const anySolo = multiOn && dsp.ways.some((w) => w.solo);
    for (let i = 0; i < this.wayBanks.length; i++) {
      const bank = this.wayBanks[i];
      const w = dsp.ways[i];
      const audible = Boolean(multiOn && w && (anySolo ? w.solo : w.enabled));
      if (!audible) {
        bank.mute.gain.setTargetAtTime(0, now, 0.015);
        if (this.wayConnected[i]) {
          try {
            this.routerBus.disconnect(bank.hpf1);
            bank.mute.disconnect(this.preLimiterSum);
            this.wayConnected[i] = false;
          } catch {
            // ignore
          }
        }
        continue;
      }
      if (!this.wayConnected[i]) {
        try {
          this.routerBus.connect(bank.hpf1);
          bank.mute.connect(this.preLimiterSum);
          this.wayConnected[i] = true;
        } catch {
          // ignore
        }
      }
      const whpf = Math.min(maxFreq, Math.max(15, w.hpfFreq));
      const wlpf = Math.min(maxFreq, Math.max(30, w.lpfFreq));
      bank.hpf1.frequency.setTargetAtTime(w.hpfEnabled ? whpf : 5, now, 0.02);
      bank.hpf2.frequency.setTargetAtTime(w.hpfEnabled && w.hpfSlope === 24 ? whpf : 5, now, 0.02);
      bank.lpf1.frequency.setTargetAtTime(w.lpfEnabled ? wlpf : maxFreq, now, 0.02);
      bank.lpf2.frequency.setTargetAtTime(w.lpfEnabled && w.lpfSlope === 24 ? wlpf : maxFreq, now, 0.02);
      bank.gain.gain.setTargetAtTime(Math.pow(10, w.gainDb / 20), now, 0.02);
      bank.limiter.threshold.setTargetAtTime(w.limiterEnabled ? w.limiterThreshold : 0, now, 0.02);
      bank.limiter.ratio.setTargetAtTime(w.limiterEnabled ? w.limiterRatio : 1, now, 0.02);
      bank.limiter.attack.setTargetAtTime(w.limiterAttack, now, 0.02);
      bank.limiter.release.setTargetAtTime(w.limiterRelease, now, 0.02);
      bank.mute.gain.setTargetAtTime(1, now, 0.02);
    }

    // Master Limiter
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

  getWayReductionsDb(): number[] {
    if (!this.lastMultiWay) return [0, 0, 0, 0, 0];
    return this.wayBanks.map((b) =>
      Number.isFinite(b.limiter.reduction) ? Math.abs(Math.min(0, b.limiter.reduction)) : 0
    );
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
    const outDb = new Float32Array(new ArrayBuffer(freqs.length * 4));
    const mag = new Float32Array(new ArrayBuffer(freqs.length * 4));
    const phase = new Float32Array(new ArrayBuffer(freqs.length * 4));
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

  computeWayCurves(freqs: Float32Array<ArrayBuffer>): Float32Array<ArrayBuffer>[] {
    const mag = new Float32Array(new ArrayBuffer(freqs.length * 4));
    const phase = new Float32Array(new ArrayBuffer(freqs.length * 4));
    return this.wayBanks.map((bank, idx) => {
      const w = this.lastWayStates[idx];
      const outDb = new Float32Array(new ArrayBuffer(freqs.length * 4));
      if (!w) return outDb;
      for (let i = 0; i < freqs.length; i++) outDb[i] = w.gainDb;
      const nodes: BiquadFilterNode[] = [];
      if (w.hpfEnabled) {
        nodes.push(bank.hpf1);
        if (w.hpfSlope === 24) nodes.push(bank.hpf2);
      }
      if (w.lpfEnabled) {
        nodes.push(bank.lpf1);
        if (w.lpfSlope === 24) nodes.push(bank.lpf2);
      }
      for (const n of nodes) {
        try {
          n.getFrequencyResponse(freqs, mag, phase);
          for (let i = 0; i < freqs.length; i++) {
            outDb[i] += 20 * Math.log10(Math.max(1e-4, mag[i]));
          }
        } catch {
          // ignore
        }
      }
      return outDb;
    });
  }

  dispose(): void {
    this.impulseCache.clear();
    this.ctx.close().catch(() => {});
  }
}

/**
 * Calcula curva de resposta Butterworth / Linkwitz-Riley exata (sem AudioContext).
 */
export function estimateWayCurveDb(freqs: Float32Array, w: WayChannel): Float32Array {
  const out = new Float32Array(freqs.length);
  for (let i = 0; i < freqs.length; i++) {
    const f = freqs[i];
    let db = w.gainDb;
    if (w.hpfEnabled) {
      const order = w.hpfSlope === 24 ? 2 : 1;
      const ratio = Math.max(1, w.hpfFreq / Math.max(1, f));
      const bw = 1 / Math.sqrt(1 + Math.pow(w.hpfFreq / Math.max(1, f), 4));
      db += order * 20 * Math.log10(Math.max(1e-4, bw));
      void ratio;
    }
    if (w.lpfEnabled) {
      const order = w.lpfSlope === 24 ? 2 : 1;
      const bw = 1 / Math.sqrt(1 + Math.pow(f / Math.max(1, w.lpfFreq), 4));
      db += order * 20 * Math.log10(Math.max(1e-4, bw));
    }
    out[i] = Math.max(-24, Math.min(24, db));
  }
  return out;
}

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
  const multiOn = dsp.enabled && dsp.multiWayEnabled;
  for (let i = 0; i < freqs.length; i++) {
    const f = freqs[i];
    let db = 0;
    if (dsp.enabled && !multiOn && dsp.hpfEnabled) {
      const order = dsp.hpfSlope === 24 ? 2 : 1;
      const bw = 1 / Math.sqrt(1 + Math.pow(dsp.hpfFreq / Math.max(1, f), 4));
      db += order * 20 * Math.log10(Math.max(1e-4, bw));
    }
    if (dsp.enabled && !multiOn && dsp.lpfEnabled) {
      const order = dsp.lpfSlope === 24 ? 2 : 1;
      const bw = 1 / Math.sqrt(1 + Math.pow(f / Math.max(1, dsp.lpfFreq), 4));
      db += order * 20 * Math.log10(Math.max(1e-4, bw));
    }
    if (subOn) {
      const bwSub = 1 / Math.sqrt(1 + Math.pow(subP.guardHz / Math.max(1, f), 4));
      db += 20 * Math.log10(Math.max(1e-4, bwSub));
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
