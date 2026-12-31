import { useCallback, useEffect, useState } from 'react';

export type ThemePreference = 'system' | 'light' | 'dark';
export type ResolvedTheme = 'light' | 'dark';
export type AccentTheme =
  | 'apple'
  | 'emerald'
  | 'sky'
  | 'teal'
  | 'indigo'
  | 'violet'
  | 'amber'
  | 'coral'
  | 'rose'
  | 'mono';
export type SurfaceStyle = 'liquid' | 'frosted' | 'midnight' | 'paper' | 'oled' | 'minimal';
export type RadiusStyle = 'apple' | 'compact' | 'soft';
export type DensityStyle = 'comfortable' | 'compact';
export type MotionStyle = 'fluid' | 'reduced';

export interface ThemePreset {
  id: string;
  label: string;
  desc: string;
  swatches: [string, string];
  theme: ThemePreference;
  accent: AccentTheme;
  surface: SurfaceStyle;
  radius: RadiusStyle;
  density: DensityStyle;
  motion: MotionStyle;
}

export const STORAGE_KEY = 'termux_deck_theme';
export const ACCENT_STORAGE_KEY = 'termux_deck_accent';
export const SURFACE_STORAGE_KEY = 'termux_deck_surface';
export const RADIUS_STORAGE_KEY = 'termux_deck_radius';
export const DENSITY_STORAGE_KEY = 'termux_deck_density';
export const MOTION_STORAGE_KEY = 'termux_deck_motion';

export const ACCENT_THEMES: { id: AccentTheme; label: string; swatch: string; darkCheck?: boolean }[] = [
  { id: 'emerald', label: 'Esmeralda', swatch: '#10b981', darkCheck: true },
  { id: 'apple', label: 'Azul Cobalto', swatch: '#0a84ff' },
  { id: 'sky', label: 'Oceano', swatch: '#0ea5e9', darkCheck: true },
  { id: 'teal', label: 'Turquesa', swatch: '#14b8a6', darkCheck: true },
  { id: 'indigo', label: 'Índigo', swatch: '#5e5ce6' },
  { id: 'violet', label: 'Violeta', swatch: '#8b5cf6' },
  { id: 'amber', label: 'Âmbar', swatch: '#f59e0b', darkCheck: true },
  { id: 'coral', label: 'Coral', swatch: '#f97316' },
  { id: 'rose', label: 'Rosa', swatch: '#f43f5e' },
  { id: 'mono', label: 'Grafite', swatch: '#a1a1aa', darkCheck: true },
];

export const SURFACE_STYLES: { id: SurfaceStyle; label: string; desc: string }[] = [
  { id: 'liquid', label: 'Vidro Translúcido', desc: 'Profundidade e brilho especular sutil' },
  { id: 'frosted', label: 'Fosco Clássico', desc: 'Translucidez suave e equilibrada' },
  { id: 'midnight', label: 'Meia-Noite', desc: 'Ardósia azulada · leve no mobile' },
  { id: 'paper', label: 'Areia & Papel', desc: 'Tons quentes de estúdio · sem blur' },
  { id: 'oled', label: 'OLED Puro', desc: 'Preto #000 p/ economia AMOLED' },
  { id: 'minimal', label: 'Grafite Sólido', desc: 'Sólido sem blur — máximo FPS' },
];

export const RADIUS_STYLES: { id: RadiusStyle; label: string }[] = [
  { id: 'apple', label: 'Equilibrado (18px)' },
  { id: 'compact', label: 'Compacto (12px)' },
  { id: 'soft', label: 'Suave (24px)' },
];

export const DENSITY_STYLES: { id: DensityStyle; label: string }[] = [
  { id: 'comfortable', label: 'Confortável' },
  { id: 'compact', label: 'Compacta' },
];

export const MOTION_STYLES: { id: MotionStyle; label: string }[] = [
  { id: 'fluid', label: 'Fluido' },
  { id: 'reduced', label: 'Reduzido' },
];

export const THEME_PRESETS: ThemePreset[] = [
  {
    id: 'translucent-dark',
    label: 'Translúcido Escuro',
    desc: 'Vidro + Azul Cobalto',
    swatches: ['#090b10', '#0a84ff'],
    theme: 'dark',
    accent: 'apple',
    surface: 'liquid',
    radius: 'apple',
    density: 'comfortable',
    motion: 'fluid',
  },
  {
    id: 'studio-light',
    label: 'Estúdio Claro',
    desc: 'Claro limpo + Cobalto',
    swatches: ['#f2f4f8', '#0a84ff'],
    theme: 'light',
    accent: 'apple',
    surface: 'liquid',
    radius: 'apple',
    density: 'comfortable',
    motion: 'fluid',
  },
  {
    id: 'amoled-eco',
    label: 'AMOLED Econômico',
    desc: 'Preto puro + Esmeralda',
    swatches: ['#000000', '#10b981'],
    theme: 'dark',
    accent: 'emerald',
    surface: 'oled',
    radius: 'apple',
    density: 'comfortable',
    motion: 'fluid',
  },
  {
    id: 'midnight-slate',
    label: 'Meia-Noite',
    desc: 'Ardósia fria + Índigo',
    swatches: ['#060a14', '#5e5ce6'],
    theme: 'dark',
    accent: 'indigo',
    surface: 'midnight',
    radius: 'apple',
    density: 'comfortable',
    motion: 'fluid',
  },
  {
    id: 'warm-editorial',
    label: 'Areia Editorial',
    desc: 'Papel quente + Coral',
    swatches: ['#f6f3ec', '#f97316'],
    theme: 'light',
    accent: 'coral',
    surface: 'paper',
    radius: 'soft',
    density: 'comfortable',
    motion: 'fluid',
  },
  {
    id: 'turbo-lightweight',
    label: 'Turbo Leve',
    desc: '0 blur · compacto · FPS máx',
    swatches: ['#0c0d11', '#14b8a6'],
    theme: 'dark',
    accent: 'teal',
    surface: 'minimal',
    radius: 'compact',
    density: 'compact',
    motion: 'reduced',
  },
];

const ALLOWED_ACCENTS: AccentTheme[] = [
  'apple',
  'emerald',
  'sky',
  'teal',
  'indigo',
  'violet',
  'amber',
  'coral',
  'rose',
  'mono',
];
const ALLOWED_SURFACES: SurfaceStyle[] = [
  'liquid',
  'frosted',
  'midnight',
  'paper',
  'oled',
  'minimal',
];
const ALLOWED_RADII: RadiusStyle[] = ['apple', 'compact', 'soft'];
const ALLOWED_DENSITIES: DensityStyle[] = ['comfortable', 'compact'];
const ALLOWED_MOTIONS: MotionStyle[] = ['fluid', 'reduced'];

function readChoice<T extends string>(key: string, allowed: T[], fallback: T): T {
  try {
    const raw = localStorage.getItem(key) as T | null;
    if (raw && allowed.includes(raw)) return raw;
  } catch {
    // ignore storage errors
  }
  return fallback;
}

export function getStoredAccent(): AccentTheme {
  return readChoice(ACCENT_STORAGE_KEY, ALLOWED_ACCENTS, 'emerald');
}

export function getStoredSurface(): SurfaceStyle {
  return readChoice(SURFACE_STORAGE_KEY, ALLOWED_SURFACES, 'liquid');
}

export function getStoredRadius(): RadiusStyle {
  return readChoice(RADIUS_STORAGE_KEY, ALLOWED_RADII, 'apple');
}

export function getStoredDensity(): DensityStyle {
  return readChoice(DENSITY_STORAGE_KEY, ALLOWED_DENSITIES, 'comfortable');
}

export function getStoredMotion(): MotionStyle {
  return readChoice(MOTION_STORAGE_KEY, ALLOWED_MOTIONS, 'fluid');
}

export function getStoredTheme(): ThemePreference {
  return readChoice(STORAGE_KEY, ['system', 'light', 'dark'], 'system');
}

export function applyAccent(accent: AccentTheme): AccentTheme {
  document.documentElement.setAttribute('data-accent', accent);
  return accent;
}

export function applySurface(surface: SurfaceStyle): SurfaceStyle {
  document.documentElement.setAttribute('data-surface', surface);
  updateThemeColorMeta();
  return surface;
}

export function applyRadius(radius: RadiusStyle): RadiusStyle {
  document.documentElement.setAttribute('data-radius', radius);
  return radius;
}

export function applyDensity(density: DensityStyle): DensityStyle {
  document.documentElement.setAttribute('data-density', density);
  return density;
}

export function applyMotion(motion: MotionStyle): MotionStyle {
  document.documentElement.setAttribute('data-motion', motion);
  return motion;
}

export function resolveTheme(pref: ThemePreference): ResolvedTheme {
  if (pref === 'light' || pref === 'dark') {
    return pref;
  }
  if (typeof window !== 'undefined' && window.matchMedia) {
    return window.matchMedia('(prefers-color-scheme: dark)').matches
      ? 'dark'
      : 'light';
  }
  return 'dark';
}

function updateThemeColorMeta(): void {
  const meta = document.querySelector('meta[name="theme-color"]');
  if (!meta) return;
  const root = document.documentElement;
  const isLight = root.classList.contains('light');
  const surface = root.getAttribute('data-surface');
  if (isLight) {
    if (surface === 'paper') {
      meta.setAttribute('content', '#F6F3EC');
    } else if (surface === 'midnight') {
      meta.setAttribute('content', '#EDF2FA');
    } else {
      meta.setAttribute('content', '#F2F4F8');
    }
  } else if (surface === 'oled') {
    meta.setAttribute('content', '#000000');
  } else if (surface === 'midnight') {
    meta.setAttribute('content', '#060A14');
  } else if (surface === 'paper') {
    meta.setAttribute('content', '#11100E');
  } else if (surface === 'minimal') {
    meta.setAttribute('content', '#0C0D11');
  } else {
    meta.setAttribute('content', '#090B10');
  }
}

export function applyTheme(pref: ThemePreference): ResolvedTheme {
  const resolved = resolveTheme(pref);
  const root = document.documentElement;
  root.classList.remove('light', 'dark');
  root.classList.add(resolved);
  root.setAttribute('data-theme', resolved);
  updateThemeColorMeta();
  return resolved;
}

export function useTheme() {
  const [preference, setPreference] = useState<ThemePreference>(() =>
    getStoredTheme()
  );
  const [resolved, setResolved] = useState<ResolvedTheme>(() =>
    resolveTheme(getStoredTheme())
  );
  const [accent, setAccentState] = useState<AccentTheme>(() =>
    getStoredAccent()
  );
  const [surface, setSurfaceState] = useState<SurfaceStyle>(() =>
    getStoredSurface()
  );
  const [radius, setRadiusState] = useState<RadiusStyle>(() =>
    getStoredRadius()
  );
  const [density, setDensityState] = useState<DensityStyle>(() =>
    getStoredDensity()
  );
  const [motion, setMotionState] = useState<MotionStyle>(() =>
    getStoredMotion()
  );

  useEffect(() => {
    applyAccent(accent);
  }, [accent]);

  useEffect(() => {
    applySurface(surface);
  }, [surface]);

  useEffect(() => {
    applyRadius(radius);
  }, [radius]);

  useEffect(() => {
    applyDensity(density);
  }, [density]);

  useEffect(() => {
    applyMotion(motion);
  }, [motion]);

  useEffect(() => {
    setResolved(applyTheme(preference));
    if (preference !== 'system' || !window.matchMedia) {
      return;
    }
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const onChange = () => {
      setResolved(applyTheme('system'));
    };
    if (mq.addEventListener) {
      mq.addEventListener('change', onChange);
      return () => mq.removeEventListener('change', onChange);
    }
    mq.addListener(onChange);
    return () => mq.removeListener(onChange);
  }, [preference]);

  const setTheme = useCallback((next: ThemePreference) => {
    try {
      localStorage.setItem(STORAGE_KEY, next);
    } catch {
      // ignore
    }
    setPreference(next);
    setResolved(applyTheme(next));
  }, []);

  const setAccent = useCallback((next: AccentTheme) => {
    try {
      localStorage.setItem(ACCENT_STORAGE_KEY, next);
    } catch {
      // ignore
    }
    setAccentState(applyAccent(next));
  }, []);

  const setSurface = useCallback((next: SurfaceStyle) => {
    try {
      localStorage.setItem(SURFACE_STORAGE_KEY, next);
    } catch {
      // ignore
    }
    setSurfaceState(applySurface(next));
  }, []);

  const setRadius = useCallback((next: RadiusStyle) => {
    try {
      localStorage.setItem(RADIUS_STORAGE_KEY, next);
    } catch {
      // ignore
    }
    setRadiusState(applyRadius(next));
  }, []);

  const setDensity = useCallback((next: DensityStyle) => {
    try {
      localStorage.setItem(DENSITY_STORAGE_KEY, next);
    } catch {
      // ignore
    }
    setDensityState(applyDensity(next));
  }, []);

  const setMotion = useCallback((next: MotionStyle) => {
    try {
      localStorage.setItem(MOTION_STORAGE_KEY, next);
    } catch {
      // ignore
    }
    setMotionState(applyMotion(next));
  }, []);

  const applyPreset = useCallback(
    (preset: ThemePreset) => {
      setTheme(preset.theme);
      setAccent(preset.accent);
      setSurface(preset.surface);
      setRadius(preset.radius);
      setDensity(preset.density);
      setMotion(preset.motion);
    },
    [setTheme, setAccent, setSurface, setRadius, setDensity, setMotion]
  );

  const resetAppearance = useCallback(() => {
    setTheme('system');
    setAccent('emerald');
    setSurface('liquid');
    setRadius('apple');
    setDensity('comfortable');
    setMotion('fluid');
  }, [setTheme, setAccent, setSurface, setRadius, setDensity, setMotion]);

  const cycleTheme = useCallback(() => {
    setPreference((prev) => {
      const next: ThemePreference =
        prev === 'system' ? 'light' : prev === 'light' ? 'dark' : 'system';
      try {
        localStorage.setItem(STORAGE_KEY, next);
      } catch {
        // ignore
      }
      setResolved(applyTheme(next));
      return next;
    });
  }, []);

  return {
    preference,
    resolved,
    setTheme,
    cycleTheme,
    accent,
    setAccent,
    surface,
    setSurface,
    radius,
    setRadius,
    density,
    setDensity,
    motion,
    setMotion,
    applyPreset,
    resetAppearance,
  };
}
