import { useCallback, useEffect, useState } from 'react';

export type ThemePreference = 'system' | 'light' | 'dark';
export type ResolvedTheme = 'light' | 'dark';
export type AccentTheme = 'emerald' | 'sky' | 'violet' | 'amber' | 'rose' | 'mono';

export const STORAGE_KEY = 'termux_deck_theme';
export const ACCENT_STORAGE_KEY = 'termux_deck_accent';

export const ACCENT_THEMES: { id: AccentTheme; label: string; swatch: string }[] = [
  { id: 'emerald', label: 'Esmeralda', swatch: '#10b981' },
  { id: 'sky', label: 'Oceano', swatch: '#0ea5e9' },
  { id: 'violet', label: 'Violeta', swatch: '#8b5cf6' },
  { id: 'amber', label: 'Âmbar', swatch: '#f59e0b' },
  { id: 'rose', label: 'Rosa', swatch: '#f43f5e' },
  { id: 'mono', label: 'Grafite', swatch: '#a1a1aa' },
];

export function getStoredAccent(): AccentTheme {
  try {
    const raw = localStorage.getItem(ACCENT_STORAGE_KEY);
    if (
      raw === 'emerald' ||
      raw === 'sky' ||
      raw === 'violet' ||
      raw === 'amber' ||
      raw === 'rose' ||
      raw === 'mono'
    ) {
      return raw;
    }
  } catch {
    // ignore storage errors
  }
  return 'emerald';
}

export function applyAccent(accent: AccentTheme): AccentTheme {
  document.documentElement.setAttribute('data-accent', accent);
  return accent;
}

export function getStoredTheme(): ThemePreference {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw === 'light' || raw === 'dark' || raw === 'system') {
      return raw;
    }
  } catch {
    // ignore storage errors
  }
  return 'system';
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

export function applyTheme(pref: ThemePreference): ResolvedTheme {
  const resolved = resolveTheme(pref);
  const root = document.documentElement;
  root.classList.remove('light', 'dark');
  root.classList.add(resolved);
  root.setAttribute('data-theme', resolved);
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) {
    meta.setAttribute('content', resolved === 'dark' ? '#090B10' : '#F3F5F9');
  }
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

  useEffect(() => {
    applyAccent(accent);
  }, [accent]);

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
      // ignore storage errors
    }
    setPreference(next);
    setResolved(applyTheme(next));
  }, []);

  const setAccent = useCallback((next: AccentTheme) => {
    try {
      localStorage.setItem(ACCENT_STORAGE_KEY, next);
    } catch {
      // ignore storage errors
    }
    setAccentState(applyAccent(next));
  }, []);

  const cycleTheme = useCallback(() => {
    setPreference((prev) => {
      const next: ThemePreference =
        prev === 'system' ? 'light' : prev === 'light' ? 'dark' : 'system';
      try {
        localStorage.setItem(STORAGE_KEY, next);
      } catch {
        // ignore storage errors
      }
      setResolved(applyTheme(next));
      return next;
    });
  }, []);

  return { preference, resolved, setTheme, cycleTheme, accent, setAccent };
}
