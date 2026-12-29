import type { FileBookmark, FileListResponse } from './types';

interface CachedDirEntry {
  data: FileListResponse;
  etag: string | null;
  ts: number;
}

const _MAX_DIR_ENTRIES = 30;
const _EPOCH_KEY = 'termux_deck_client_cache_epoch';
const _EPOCH_TS_KEY = 'termux_deck_client_cache_ts';
const _AUTO_ROTATE_MS = 7 * 24 * 60 * 60 * 1000;

const _dirCache = new Map<string, CachedDirEntry>();
let _bookmarksCache: { data: FileBookmark[]; ts: number } | null = null;
let _epochMemo: number | null = null;

function _dirKey(path?: string | null, hidden = false): string {
  return `${(path || '__root__').trim()}|${hidden ? '1' : '0'}`;
}

export function getClientCacheEpoch(): number {
  if (_epochMemo !== null) return _epochMemo;
  try {
    const rawEpoch = Number.parseInt(localStorage.getItem(_EPOCH_KEY) || '0', 10);
    let epoch = Number.isFinite(rawEpoch) && rawEpoch > 0 ? rawEpoch : 0;
    const rawTs = Number.parseInt(localStorage.getItem(_EPOCH_TS_KEY) || '0', 10);
    const now = Date.now();
    if (rawTs > 0 && now - rawTs > _AUTO_ROTATE_MS) {
      epoch += 1;
      localStorage.setItem(_EPOCH_KEY, String(epoch));
      localStorage.setItem(_EPOCH_TS_KEY, String(now));
    } else if (!rawTs) {
      localStorage.setItem(_EPOCH_TS_KEY, String(now));
    }
    _epochMemo = epoch;
    return epoch;
  } catch {
    _epochMemo = 0;
    return 0;
  }
}

export function bumpClientCacheEpoch(): number {
  const next = getClientCacheEpoch() + 1;
  _epochMemo = next;
  try {
    localStorage.setItem(_EPOCH_KEY, String(next));
    localStorage.setItem(_EPOCH_TS_KEY, String(Date.now()));
  } catch {
    // ignore storage errors
  }
  return next;
}

export function getClientCacheStats(): {
  dirCount: number;
  hasBookmarks: boolean;
  epoch: number;
} {
  return {
    dirCount: _dirCache.size,
    hasBookmarks: _bookmarksCache !== null,
    epoch: getClientCacheEpoch(),
  };
}

export async function clearDeviceCache(clearPreviewsFn?: () => void): Promise<number> {
  clearClientCache();
  clearPreviewsFn?.();
  try {
    if (typeof window !== 'undefined' && 'caches' in window) {
      const keys = await window.caches.keys();
      await Promise.all(keys.map((k) => window.caches.delete(k)));
    }
  } catch {
    // ignore cache API errors
  }
  return bumpClientCacheEpoch();
}

export function getCachedDir(path?: string | null, hidden = false): CachedDirEntry | null {
  const key = _dirKey(path, hidden);
  const hit = _dirCache.get(key);
  if (!hit) return null;
  // Move to most-recently-used position
  _dirCache.delete(key);
  _dirCache.set(key, hit);
  return hit;
}

export function setCachedDir(
  path: string | null | undefined,
  hidden: boolean,
  data: FileListResponse,
  etag: string | null
): void {
  const entry: CachedDirEntry = { data, etag, ts: Date.now() };
  const key = _dirKey(path, hidden);
  _dirCache.delete(key);
  _dirCache.set(key, entry);

  // Also index under resolved canonical path so subsequent bookmark/parent jumps hit 0ms
  const resolvedKey = _dirKey(data.path, hidden);
  if (resolvedKey !== key) {
    _dirCache.delete(resolvedKey);
    _dirCache.set(resolvedKey, entry);
  }

  while (_dirCache.size > _MAX_DIR_ENTRIES) {
    const oldest = _dirCache.keys().next().value;
    if (!oldest) break;
    _dirCache.delete(oldest);
  }
}

export function invalidateDir(path?: string | null): void {
  if (!path) {
    _dirCache.clear();
    return;
  }
  for (const hidden of [false, true]) {
    _dirCache.delete(_dirKey(path, hidden));
  }
}

export function invalidateAllDirs(): void {
  _dirCache.clear();
}

export function getCachedBookmarks(): FileBookmark[] | null {
  return _bookmarksCache ? _bookmarksCache.data : null;
}

export function setCachedBookmarks(data: FileBookmark[]): void {
  _bookmarksCache = { data, ts: Date.now() };
}

export function clearClientCache(): void {
  _dirCache.clear();
  _bookmarksCache = null;
}
