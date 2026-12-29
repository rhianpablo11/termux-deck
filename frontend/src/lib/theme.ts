import { useCallback, useEffect, useState } from 'react';

export type ThemePreference = 'system' | 'light' | 'dark';
export type ResolvedTheme = 'light' | 'dark';
export type AccentTheme =
  | 'apple'
  | 'emerald'
  | 'sky'
  | 'indigo'
  | 'violet'
  | 'amber'
  | 'rose'
  | 'mono';
export type SurfaceStyle = 'liquid' | 'frosted' | 'oled' | 'minimal';
export type RadiusStyle = 'apple' | 'compact' | 'soft';
export type MotionStyle = 'fluid' | 'reduced';

export const STORAGE_KEY = 'termux_deck_theme';
export const ACCENT_STORAGE_KEY = 'termux_deck_accent';
export const SURFACE_STORAGE_KEY = 'termux_deck_surface';
export const RADIUS_STORAGE_KEY = 'termux_deck_radius';
export const MOTION_STORAGE_KEY = 'termux_deck_motion';

export const ACCENT_THEMES: { id: AccentTheme; label: string; swatch: string }[] = [
  { id: 'emerald', label: 'Esmeralda', swatch: '#10b981' },
  { id: 'apple', label: 'Azul Apple', swatch: '#0a84ff' },
  { id: 'sky', label: 'Oceano', swatch: '#0ea5e9' },
  { id: 'indigo', label: 'Índigo', swatch: '#5e5ce6' },
  { id: 'violet', label: 'Violeta', swatch: '#8b5cf6' },
  { id: 'amber', label: 'Âmbar', swatch: '#f59e0b' },
  { id: 'rose', label: 'Rosa', swatch: '#f43f5e' },
  { id: 'mono', label: 'Grafite', swatch: '#a1a1aa' },
];

export const SURFACE_STYLES: { id: SurfaceStyle; label: string; desc: string }[] = [
  { id: 'liquid', label: 'Liquid Glass', desc: 'Vidro translúcido + brilho especular' },
  { id: 'frosted', label: 'Clássico', desc: 'Glassmorphism fosco equilibrado' },
  { id: 'oled', label: 'OLED Puro', desc: 'Preto #000 p/ economia AMOLED' },
  { id: 'minimal', label: 'Minimalista', desc: 'Sólido sem blur (máx. FPS)' },
];

export const RADIUS_STYLES: { id: RadiusStyle; label: string }[] = [
  { id: 'apple', label: 'Apple (18px)' },
  { id: 'compact', label: 'Compacto (12px)' },
  { id: 'soft', label: 'Suave (24px)' },
];

export const MOTION_STYLES: { id: MotionStyle; label: string }[] = [
  { id: 'fluid', label: 'Fluido (Spring)' },
  { id: 'reduced', label: 'Reduzido' },
];

const ALLOWED_ACCENTS: AccentTheme[] = [
  'apple',
  'emerald',
  'sky',
  'indigo',
  'violet',
  'amber',
  'rose',
  'mono',
];
const ALLOWED_SURFACES: SurfaceStyle[] = ['liquid', 'frosted', 'oled', 'minimal'];
const ALLOWED_RADII: RadiusStyle[] = ['apple', 'compact', 'soft'];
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
    meta.setAttribute('content', '#F2F4F8');
  } else if (surface === 'oled') {
    meta.setAttribute('content', '#000000');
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

  const setMotion = useCallback((next: MotionStyle) => {
    try {
      localStorage.setItem(MOTION_STORAGE_KEY, next);
    } catch {
      // ignore
    }
    setMotionState(applyMotion(next));
  }, []);

  const resetAppearance = useCallback(() => {
    setTheme('system');
    setAccent('emerald');
    setSurface('liquid');
    setRadius('apple');
    setMotion('fluid');
  }, [setTheme, setAccent, setSurface, setRadius, setMotion]);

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
    motion,
    setMotion,
    resetAppearance,
  };
}
