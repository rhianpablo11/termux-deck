import { useEffect, useState } from 'react';
import { api } from './api';

export type GridColsMobile = 'auto' | '1' | '2' | '3' | '4';
export type GridColsDesktop = 'auto' | '3' | '4' | '5' | '6';

export interface GridPrefs {
  mobile: GridColsMobile;
  desktop: GridColsDesktop;
}

const KEY_MOB = 'deck_grid_cols_mobile';
const KEY_DESK = 'deck_grid_cols_desktop';
const EVENT_NAME = 'deck-grid-prefs';

function normMobile(v: unknown): GridColsMobile {
  const s = String(v ?? 'auto');
  return s === '1' || s === '2' || s === '3' || s === '4' ? s : 'auto';
}

function normDesktop(v: unknown): GridColsDesktop {
  const s = String(v ?? 'auto');
  return s === '3' || s === '4' || s === '5' || s === '6' ? s : 'auto';
}

export function loadGridPrefs(): GridPrefs {
  try {
    return {
      mobile: normMobile(localStorage.getItem(KEY_MOB)),
      desktop: normDesktop(localStorage.getItem(KEY_DESK)),
    };
  } catch {
    return { mobile: 'auto', desktop: 'auto' };
  }
}

export function saveGridPrefs(prefs: Partial<GridPrefs>): GridPrefs {
  const cur = loadGridPrefs();
  const next: GridPrefs = {
    mobile: prefs.mobile !== undefined ? normMobile(prefs.mobile) : cur.mobile,
    desktop: prefs.desktop !== undefined ? normDesktop(prefs.desktop) : cur.desktop,
  };
  try {
    localStorage.setItem(KEY_MOB, next.mobile);
    localStorage.setItem(KEY_DESK, next.desktop);
  } catch {
    // ignore
  }
  try {
    window.dispatchEvent(new CustomEvent(EVENT_NAME, { detail: next }));
  } catch {
    // ignore
  }
  return next;
}

export function subscribeGridPrefs(cb: (prefs: GridPrefs) => void): () => void {
  const handler = (ev: Event) => {
    const detail = (ev as CustomEvent<GridPrefs>).detail;
    cb(detail || loadGridPrefs());
  };
  window.addEventListener(EVENT_NAME, handler);
  return () => window.removeEventListener(EVENT_NAME, handler);
}

// Classes estáticas para garantir inclusão pelo Tailwind JIT
const MOB_CLASS: Record<GridColsMobile, string> = {
  auto: 'grid-cols-2',
  '1': 'grid-cols-1',
  '2': 'grid-cols-2',
  '3': 'grid-cols-3',
  '4': 'grid-cols-4',
};

const DESK_CLASS: Record<GridColsDesktop, string> = {
  auto: 'sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5',
  '3': 'sm:grid-cols-3 md:grid-cols-3 lg:grid-cols-3',
  '4': 'sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-4',
  '5': 'sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5',
  '6': 'sm:grid-cols-4 md:grid-cols-5 lg:grid-cols-6',
};

export function getGridClasses(prefs: GridPrefs): string {
  return `grid ${MOB_CLASS[prefs.mobile]} ${DESK_CLASS[prefs.desktop]} gap-3`;
}

export function useGridPrefs(): GridPrefs {
  const [gridPrefs, setGridPrefs] = useState<GridPrefs>(() => loadGridPrefs());

  useEffect(() => {
    const unsub = subscribeGridPrefs(setGridPrefs);
    api
      .getMediaSettings()
      .then((cfg) => {
        if (cfg.grid_cols_mobile || cfg.grid_cols_desktop) {
          setGridPrefs(
            saveGridPrefs({
              mobile: cfg.grid_cols_mobile,
              desktop: cfg.grid_cols_desktop,
            })
          );
        }
      })
      .catch(() => {});
    return unsub;
  }, []);

  return gridPrefs;
}
