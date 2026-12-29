import type { FileBookmark, FileListResponse } from './types';

interface CachedDirEntry {
  data: FileListResponse;
  etag: string | null;
  ts: number;
}

const _MAX_DIR_ENTRIES = 30;
const _dirCache = new Map<string, CachedDirEntry>();
let _bookmarksCache: { data: FileBookmark[]; ts: number } | null = null;

function _dirKey(path?: string | null, hidden = false): string {
  return `${(path || '__root__').trim()}|${hidden ? '1' : '0'}`;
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
