export type LoudnessMode = 'off' | 'soft' | 'strong';
export type VisualizerMode = 'bars' | 'peaks' | 'wave' | 'mirror' | 'off';

export interface EqPreset {
  id: string;
  label: string;
  preamp: number;
  gains: number[];
  custom?: boolean;
  group?: 'paredao' | 'padrao' | 'custom';
}

export const BUILTIN_EQ_PRESETS: EqPreset[] = [
  { id: 'flat', label: 'Flat', preamp: 0, gains: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0], group: 'padrao' },
  {
    id: 'paredao_forro',
    label: 'Paredão Nordeste',
    preamp: -3.5,
    gains: [5.5, 6.5, 4.5, 3.5, -1.5, 0.5, 3, 3.5, 4, 4.5],
    group: 'paredao',
  },
  {
    id: 'paredao_rachao',
    label: 'Paredão Rachão',
    preamp: -3,
    gains: [-2, 6, 5.5, 4.5, -1, 1, 3.5, 4, 3.5, 3],
    group: 'paredao',
  },
  {
    id: 'paredao_subao',
    label: 'Paredão Subão',
    preamp: -4,
    gains: [7.5, 7, 3.5, 1, -1.5, 0, 1.5, 2.5, 3.5, 4],
    group: 'paredao',
  },
  { id: 'bass', label: 'Grave Forte', preamp: -2, gains: [6, 5.5, 4, 2, 0, 0, 0.5, 1, 1.5, 1], group: 'padrao' },
  { id: 'vocal', label: 'Voz / Podcast', preamp: -1, gains: [-3, -2.5, -1, 1.5, 3.5, 4, 3, 1.5, -0.5, -2], group: 'padrao' },
  { id: 'electronic', label: 'Eletrônica', preamp: -2, gains: [5, 4, 1.5, 0, -1.5, 1, 2.5, 3.5, 4.5, 5], group: 'padrao' },
  { id: 'rock', label: 'Rock', preamp: -2, gains: [4.5, 3.5, 1.5, -1, -1.5, 0.5, 2.5, 3.5, 4, 3.5], group: 'padrao' },
  { id: 'acoustic', label: 'Acústico', preamp: -1, gains: [2.5, 2, 1, 0.5, 1, 1.5, 2, 2.5, 3, 2], group: 'padrao' },
  { id: 'night', label: 'Noturno', preamp: -1.5, gains: [-3.5, -2, 0, 1.5, 2, 1.5, 0.5, -1, -2.5, -4], group: 'padrao' },
];

const CUSTOM_PRESETS_KEY = 'termux-deck-audio-custom-presets-v1';

export function loadCustomPresets(): EqPreset[] {
  try {
    const raw = localStorage.getItem(CUSTOM_PRESETS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (p) =>
          p &&
          typeof p.id === 'string' &&
          typeof p.label === 'string' &&
          Array.isArray(p.gains) &&
          p.gains.length === 10
      )
      .map((p) => ({
        id: String(p.id),
        label: String(p.label).slice(0, 28),
        preamp: Math.max(-12, Math.min(6, Number(p.preamp) || 0)),
        gains: p.gains.map((g: unknown) => Math.max(-12, Math.min(12, Number(g) || 0))),
        custom: true,
        group: 'custom' as const,
      }));
  } catch {
    return [];
  }
}

function persistCustomPresets(list: EqPreset[]): void {
  try {
    localStorage.setItem(CUSTOM_PRESETS_KEY, JSON.stringify(list));
  } catch {
    // ignore
  }
}

export function saveCustomPreset(label: string, preamp: number, gains: number[]): EqPreset[] {
  const cleanLabel = label.trim().slice(0, 28);
  if (!cleanLabel) return loadCustomPresets();
  const list = loadCustomPresets();
  const id = `custom_${Date.now().toString(36)}`;
  const next: EqPreset[] = [
    ...list,
    {
      id,
      label: cleanLabel,
      preamp: Math.max(-12, Math.min(6, Number(preamp) || 0)),
      gains: gains.slice(0, 10).map((g) => Math.max(-12, Math.min(12, Number(g) || 0))),
      custom: true,
      group: 'custom',
    },
  ];
  persistCustomPresets(next);
  return next;
}

export function deleteCustomPreset(id: string): EqPreset[] {
  const next = loadCustomPresets().filter((p) => p.id !== id);
  persistCustomPresets(next);
  return next;
}

/**
 * Calcula reforço dinâmico de graves (75 Hz) e agudos (10 kHz) estilo Loudness
 * (curva de Fletcher-Munson): máximo em volume baixo, caindo a 0 dB em 100%.
 */
export function computeDynamicLoudness(
  mode: LoudnessMode,
  volume: number
): { lowDb: number; highDb: number } {
  const v = Math.max(0, Math.min(1, Number.isFinite(volume) ? volume : 1));
  if (mode === 'off' || v >= 0.98) return { lowDb: 0, highDb: 0 };
  const factor = Math.pow(1 - v, 1.35);
  if (mode === 'soft') {
    return {
      lowDb: Math.round(5.5 * factor * 10) / 10,
      highDb: Math.round(2.8 * factor * 10) / 10,
    };
  }
  return {
    lowDb: Math.round(9.0 * factor * 10) / 10,
    highDb: Math.round(4.5 * factor * 10) / 10,
  };
}

export const LOUDNESS_LABELS: Record<LoudnessMode, string> = {
  off: 'Off',
  soft: 'Suave',
  strong: 'Forte',
};

export const VISUALIZER_MODES: { id: VisualizerMode; label: string }[] = [
  { id: 'bars', label: 'Barras' },
  { id: 'peaks', label: 'Picos' },
  { id: 'wave', label: 'Onda' },
  { id: 'mirror', label: 'Espelho' },
  { id: 'off', label: 'Off' },
];
