import type {
  ArchiveExtractResult,
  AuthStatus,
  BatchOpResult,
  CachePrewarmStatus,
  ClearMediaCacheResult,
  DownloaderStatus,
  DownloadJob,
  DownloadProbeResult,
  DupBgScanStatus,
  DuplicatesReport,
  FileBookmark,
  FileContentResponse,
  FileListResponse,
  LogSource,
  MediaCacheStats,
  MediaMetadata,
  MediaSettings,
  MoveConflictAction,
  MoveJob,
  MoveJobsResponse,
  MovePolicy,
  MusicLibraryResponse,
  OnlineSubtitleCandidate,
  ServiceDiscoveryResult,
  ServiceFormPayload,
  ServiceItem,
  StorageAnalysis,
  SuaMusicaBatchStatus,
  SuaMusicaCandidate,
  SubtitleTrack,
  TelemetryData,
  TorrentLimits,
  TorrentOverview,
  TorrentSecurityStatus,
  TrashListResponse,
  ImageUpscaleApplyResult,
  ImageUpscaleEstimate,
  ImageUpscaleFormat,
  ImageUpscalePreview,
  ImageUpscaleProfile,
  UpscaleAiModel,
  UpscaleCodec,
  UpscaleConfig,
  UpscaleEstimateResult,
  UpscaleExecutionTarget,
  UpscaleJob,
  UpscaleOutputMode,
  UpscalePreviewStatus,
  UpscaleProfile,
  UpscaleSegmentMode,
  UpscaleStatus,
  UpscaleTarget,
  UpscaleWorkerCreateResult,
  UpscaleWorkerItem,
  UserAccount,
  UserPermissions,
  VaultEncryptedEntry,
  VaultStatus,
  VideoInfo,
  WatchHistoryItem,
} from './types';

import { getClientCacheEpoch } from './clientCache';

function _ceSuffix(): string {
  const ep = getClientCacheEpoch();
  return ep > 0 ? `&ce=${ep}` : '';
}

export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, {
    credentials: 'same-origin',
    headers: {
      'Content-Type': 'application/json',
      ...(init?.headers || {}),
    },
    ...init,
  });

  if (!res.ok) {
    let detail = `Erro HTTP ${res.status}`;
    try {
      const data = await res.json();
      if (data && typeof data.detail === 'string') {
        detail = data.detail;
      }
    } catch {
      // ignore json parse error
    }
    throw new ApiError(res.status, detail);
  }

  return res.json() as Promise<T>;
}

function xhrUpload<T>(
  url: string,
  file: File,
  onProgress: (pct: number) => void
): Promise<T> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', url, true);
    xhr.withCredentials = true;
    xhr.upload.onprogress = (ev) => {
      if (ev.lengthComputable) {
        onProgress(Math.round((ev.loaded / ev.total) * 100));
      }
    };
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        try {
          resolve(JSON.parse(xhr.responseText));
        } catch {
          resolve({} as T);
        }
      } else {
        let detail = `Erro HTTP ${xhr.status}`;
        try {
          const parsed = JSON.parse(xhr.responseText);
          if (parsed?.detail) detail = parsed.detail;
        } catch {
          // ignore
        }
        reject(new ApiError(xhr.status, detail));
      }
    };
    xhr.onerror = () => reject(new Error('Falha de rede durante o upload.'));
    xhr.send(file);
  });
}

export const api = {
  getHealth: () =>
    request<{ ok: boolean; version: string; service: string }>('/api/health'),
  getTelemetry: () => request<TelemetryData>('/api/telemetry'),
  getServices: () => request<ServiceItem[]>('/api/services'),
  discoverService: (port: number) =>
    request<ServiceDiscoveryResult>(`/api/services/discover?port=${port}`),

  startService: (id: string) =>
    request<ServiceItem>(`/api/services/${encodeURIComponent(id)}/start`, {
      method: 'POST',
    }),
  stopService: (id: string) =>
    request<ServiceItem>(`/api/services/${encodeURIComponent(id)}/stop`, {
      method: 'POST',
    }),
  restartService: (id: string) =>
    request<ServiceItem>(`/api/services/${encodeURIComponent(id)}/restart`, {
      method: 'POST',
    }),
  setAutostart: (id: string, autostart: boolean) =>
    request<ServiceItem>(`/api/services/${encodeURIComponent(id)}/autostart`, {
      method: 'PATCH',
      body: JSON.stringify({ autostart }),
    }),
  createService: (payload: ServiceFormPayload) =>
    request<ServiceItem>('/api/services', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  updateService: (id: string, payload: Partial<ServiceFormPayload>) =>
    request<ServiceItem>(`/api/services/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),
  deleteService: (id: string) =>
    request<{ deleted: boolean; id: string }>(
      `/api/services/${encodeURIComponent(id)}`,
      { method: 'DELETE' }
    ),

  getLogSources: () => request<LogSource[]>('/api/logs/sources'),
  clearLogs: (id: string) =>
    request<{ service_id: string; cleared: boolean }>(
      `/api/logs/${encodeURIComponent(id)}`,
      { method: 'DELETE' }
    ),

  // Auth
  getAuthStatus: () => request<AuthStatus>('/api/auth/status'),
  setup: (username: string, password: string, setup_code?: string) =>
    request<AuthStatus>('/api/auth/setup', {
      method: 'POST',
      body: JSON.stringify({ username, password, setup_code: setup_code || undefined }),
    }),
  login: (username: string, password: string) =>
    request<AuthStatus>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ username, password }),
    }),
  logout: () =>
    request<{ ok: boolean }>('/api/auth/logout', { method: 'POST' }),
  changePassword: (body: {
    current_password: string;
    new_username?: string;
    new_password?: string;
  }) =>
    request<AuthStatus>('/api/auth/change-password', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  // Users (Admin)
  listUsers: () => request<UserAccount[]>('/api/users'),
  createUser: (body: {
    username: string;
    password: string;
    role: 'admin' | 'user';
    permissions: UserPermissions;
    create_files_root?: boolean;
    scaffold_user_dirs?: boolean;
  }) =>
    request<UserAccount>('/api/users', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  updateUser: (
    username: string,
    body: {
      role?: 'admin' | 'user';
      password?: string;
      permissions?: UserPermissions;
      create_files_root?: boolean;
      scaffold_user_dirs?: boolean;
    }
  ) =>
    request<UserAccount>(`/api/users/${encodeURIComponent(username)}`, {
      method: 'PUT',
      body: JSON.stringify(body),
    }),
  deleteUser: (username: string) =>
    request<{ deleted: boolean; username: string }>(
      `/api/users/${encodeURIComponent(username)}`,
      { method: 'DELETE' }
    ),

  // File Manager
  getBookmarks: () => request<FileBookmark[]>('/api/files/bookmarks'),
  suggestDirs: (prefix: string, limit = 15) =>
    request<string[]>(
      `/api/files/suggest-dirs?prefix=${encodeURIComponent(prefix)}&limit=${limit}`
    ),
  listFiles: (path?: string, hidden = false) => {
    const qs = new URLSearchParams();
    if (path) qs.set('path', path);
    if (hidden) qs.set('hidden', 'true');
    const q = qs.toString();
    return request<FileListResponse>(`/api/files/list${q ? `?${q}` : ''}`);
  },
  getContinueWatching: (limit = 12) =>
    request<{ items: WatchHistoryItem[] }>(
      `/api/files/continue-watching?limit=${limit}`
    ),
  saveWatchProgress: async (
    payload: { path: string; position?: number; duration?: number; watched?: boolean },
    keepalive = false
  ): Promise<WatchHistoryItem> => {
    if (keepalive) {
      const res = await fetch('/api/files/watch-progress', {
        method: 'PUT',
        credentials: 'same-origin',
        keepalive: true,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      if (!res.ok) throw new ApiError(res.status, 'Erro ao salvar progresso.');
      return res.json();
    }
    return request<WatchHistoryItem>('/api/files/watch-progress', {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
  },
  deleteWatchProgress: (path?: string) => {
    const q = path ? `?path=${encodeURIComponent(path)}` : '';
    return request<{ ok: boolean; removed: number }>(`/api/files/watch-progress${q}`, {
      method: 'DELETE',
    });
  },
  listFilesConditional: async (
    path?: string,
    hidden = false,
    etag?: string | null
  ): Promise<
    | { notModified: true }
    | { notModified: false; data: FileListResponse; etag: string | null }
  > => {
    const qs = new URLSearchParams();
    if (path) qs.set('path', path);
    if (hidden) qs.set('hidden', 'true');
    const q = qs.toString();
    const headers: Record<string, string> = {};
    if (etag) headers['If-None-Match'] = etag;
    const res = await fetch(`/api/files/list${q ? `?${q}` : ''}`, {
      credentials: 'same-origin',
      headers,
    });
    if (res.status === 304) {
      return { notModified: true };
    }
    if (!res.ok) {
      let msg = `Erro ${res.status}`;
      try {
        const body = await res.json();
        if (body?.detail) msg = body.detail;
      } catch {
        // ignore
      }
      throw new ApiError(res.status, msg);
    }
    const data = (await res.json()) as FileListResponse;
    return { notModified: false, data, etag: res.headers.get('ETag') };
  },
  readFileContent: (path: string) =>
    request<FileContentResponse>(
      `/api/files/content?path=${encodeURIComponent(path)}`
    ),
  saveFileContent: (path: string, content: string) =>
    request<{ ok: boolean; path: string; size: number }>('/api/files/content', {
      method: 'PUT',
      body: JSON.stringify({ path, content }),
    }),
  mkdir: (path: string, name: string) =>
    request<{ ok: boolean; path: string }>('/api/files/mkdir', {
      method: 'POST',
      body: JSON.stringify({ path, name }),
    }),
  moveFile: (source: string, destination: string) =>
    request<{ ok: boolean; path: string }>('/api/files/move', {
      method: 'POST',
      body: JSON.stringify({ source, destination }),
    }),
  deleteFile: (path: string, permanent = false) =>
    request<{ ok: boolean; deleted: string; trashed?: boolean; trash_id?: string; expires_at?: number }>(
      `/api/files/delete?path=${encodeURIComponent(path)}${permanent ? '&permanent=true' : ''}`,
      { method: 'DELETE' }
    ),
  batchMoveFiles: (sources: string[], destination: string) =>
    request<BatchOpResult>('/api/files/batch-move', {
      method: 'POST',
      body: JSON.stringify({ sources, destination }),
    }),
  startMoveJob: (sources: string[], destinationDir: string, policy: MovePolicy = 'review') =>
    request<MoveJob>('/api/files/move-jobs', {
      method: 'POST',
      body: JSON.stringify({ sources, destination_dir: destinationDir, policy }),
    }),
  listMoveJobs: () => request<MoveJobsResponse>('/api/files/move-jobs'),
  resolveMoveConflicts: (jobId: string, action: MoveConflictAction, conflictIds?: string[]) =>
    request<{ ok: boolean; resolved: number; failed: number; errors: { id: string; error: string }[]; job: MoveJob }>(
      `/api/files/move-jobs/${encodeURIComponent(jobId)}/resolve`,
      {
        method: 'POST',
        body: JSON.stringify({ action, conflict_ids: conflictIds }),
      }
    ),
  deleteMoveJob: (jobId: string) =>
    request<{ ok: boolean }>(`/api/files/move-jobs/${encodeURIComponent(jobId)}`, {
      method: 'DELETE',
    }),
  clearMoveJobs: () =>
    request<{ ok: boolean; removed: number }>('/api/files/move-jobs', {
      method: 'DELETE',
    }),
  batchDeleteFiles: (paths: string[], permanent = false) =>
    request<BatchOpResult & { trashed?: boolean; trashed_count?: number }>('/api/files/batch-delete', {
      method: 'POST',
      body: JSON.stringify({ paths, permanent }),
    }),
  listTrash: () => request<TrashListResponse>('/api/files/trash'),
  restoreTrashItem: (itemId: string) =>
    request<{ ok: boolean; path: string; name: string; renamed: boolean }>(
      `/api/files/trash/${encodeURIComponent(itemId)}/restore`,
      { method: 'POST' }
    ),
  deleteTrashItem: (itemId: string) =>
    request<{ ok: boolean }>(`/api/files/trash/${encodeURIComponent(itemId)}`, {
      method: 'DELETE',
    }),
  emptyTrash: () =>
    request<{ ok: boolean; removed: number; freed_bytes: number }>('/api/files/trash', {
      method: 'DELETE',
    }),
  trashMediaUrl: (itemId: string) =>
    `/api/files/trash/${encodeURIComponent(itemId)}/media`,
  getFileMetadata: (path: string) =>
    request<MediaMetadata>(`/api/files/metadata?path=${encodeURIComponent(path)}`),
  analyzeStorage: (path?: string) =>
    request<StorageAnalysis>(
      `/api/files/storage${path ? `?path=${encodeURIComponent(path)}` : ''}`
    ),
  findDuplicates: (
    path?: string,
    opts?: {
      includeVisual?: boolean;
      vaultOnly?: boolean;
      vaultSubpath?: string;
      recursive?: boolean;
      excludeDirs?: string[];
      forceRefresh?: boolean;
      detectClips?: boolean;
      sensitivity?: string;
    }
  ) => {
    const params = new URLSearchParams();
    if (path) params.set('path', path);
    if (opts?.includeVisual) params.set('include_visual', 'true');
    if (opts?.vaultOnly) params.set('vault_only', 'true');
    if (opts?.vaultSubpath) params.set('vault_subpath', opts.vaultSubpath);
    if (opts?.recursive === false) params.set('recursive', 'false');
    if (opts?.forceRefresh) params.set('force_refresh', 'true');
    if (opts?.detectClips !== undefined) params.set('detect_clips', opts.detectClips ? 'true' : 'false');
    if (opts?.sensitivity) params.set('sensitivity', opts.sensitivity);
    if (opts?.excludeDirs && opts.excludeDirs.length > 0) {
      for (const d of opts.excludeDirs) params.append('exclude_dir', d);
    }
    const qs = params.toString();
    return request<DuplicatesReport>(`/api/files/duplicates${qs ? `?${qs}` : ''}`);
  },
  startDupBgScan: (body: {
    path?: string;
    recursive?: boolean;
    exclude_dirs?: string[];
    detect_clips?: boolean;
    sensitivity?: string;
    force_refresh?: boolean;
  }) =>
    request<DupBgScanStatus>('/api/files/duplicates/scan', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  getDupBgScan: (includeResult = true) =>
    request<DupBgScanStatus>(
      `/api/files/duplicates/scan${includeResult ? '' : '?include_result=false'}`
    ),
  cancelDupBgScan: () =>
    request<DupBgScanStatus>('/api/files/duplicates/scan/cancel', { method: 'POST' }),
  clearDupBgScan: () =>
    request<DupBgScanStatus>('/api/files/duplicates/scan', { method: 'DELETE' }),
  vaultStartDupBgScan: (body: {
    vault_subpath?: string;
    recursive?: boolean;
    exclude_dirs?: string[];
    detect_clips?: boolean;
    sensitivity?: string;
    force_refresh?: boolean;
  }) =>
    request<DupBgScanStatus>('/api/vault/open/duplicates/scan', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  vaultGetDupBgScan: (includeResult = true) =>
    request<DupBgScanStatus>(
      `/api/vault/open/duplicates/scan${includeResult ? '' : '?include_result=false'}`
    ),
  vaultCancelDupBgScan: () =>
    request<DupBgScanStatus>('/api/vault/open/duplicates/scan/cancel', { method: 'POST' }),
  vaultClearDupBgScan: () =>
    request<DupBgScanStatus>('/api/vault/open/duplicates/scan', { method: 'DELETE' }),
  downloadUrl: (path: string, inline = false, sig?: string) =>
    `/api/files/download?path=${encodeURIComponent(path)}${inline ? '&inline=1' : ''}${
      inline && sig ? `&m=${encodeURIComponent(sig)}${_ceSuffix()}` : ''
    }`,
  thumbUrl: (path: string, w = 480, sig?: string) =>
    `/api/files/thumb?path=${encodeURIComponent(path)}&w=${w}&v=5${
      sig ? `&m=${encodeURIComponent(sig)}` : ''
    }${_ceSuffix()}`,
  audioMetaUrl: (path: string) =>
    `/api/files/audio-meta?path=${encodeURIComponent(path)}`,
  audioCoverUrl: (path: string, sig?: string) =>
    `/api/files/audio-cover?path=${encodeURIComponent(path)}${
      sig ? `&m=${encodeURIComponent(sig)}` : ''
    }`,
  getMusicLibrary: (path?: string) => {
    const q = path ? `?path=${encodeURIComponent(path)}` : '';
    return request<MusicLibraryResponse>(`/api/music/library${q}`);
  },
  searchSuaMusica: (query: string, limit = 8) =>
    request<{ items: SuaMusicaCandidate[] }>('/api/music/suamusica/search', {
      method: 'POST',
      body: JSON.stringify({ query, limit }),
    }),
  applySuaMusica: (payload: {
    path: string;
    title?: string;
    artist?: string;
    album?: string;
    genre?: string;
    cover_url?: string;
    album_url?: string;
    save_folder_cover?: boolean;
    write_id3?: boolean;
    apply_folder?: boolean;
  }) =>
    request<{
      ok: boolean;
      folder_cover_saved: boolean;
      folder_cover_path: string;
      id3_written: boolean;
      updated_tracks?: number;
      total_tracks?: number;
    }>('/api/music/suamusica/apply', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  getSuaMusicaBatchStatus: () =>
    request<SuaMusicaBatchStatus>('/api/music/suamusica/batch'),
  startSuaMusicaBatch: (payload: {
    path: string;
    recursive: boolean;
    save_folder_cover: boolean;
    write_id3: boolean;
    overwrite_existing: boolean;
  }) =>
    request<SuaMusicaBatchStatus>('/api/music/suamusica/batch', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  cancelSuaMusicaBatch: () =>
    request<SuaMusicaBatchStatus>('/api/music/suamusica/batch/cancel', {
      method: 'POST',
    }),
  importSuaMusicaZip: (
    file: File,
    meta: {
      title?: string;
      artist?: string;
      album?: string;
      genre?: string;
      cover_url?: string;
      destination?: string;
      vault_mode?: 'none' | 'open' | 'encrypted';
      vault_subpath?: string;
      vault_auto_encrypt?: boolean;
    },
    onProgress?: (pct: number) => void
  ) =>
    new Promise<DownloadJob>((resolve, reject) => {
      const qs = new URLSearchParams();
      qs.set('filename', file.name || 'album.zip');
      if (meta.title) qs.set('title', meta.title);
      if (meta.artist) qs.set('artist', meta.artist);
      if (meta.album) qs.set('album', meta.album);
      if (meta.genre) qs.set('genre', meta.genre);
      if (meta.cover_url) qs.set('cover_url', meta.cover_url);
      if (meta.destination) qs.set('destination', meta.destination);
      qs.set('vault_mode', meta.vault_mode || 'none');
      if (meta.vault_subpath) qs.set('vault_subpath', meta.vault_subpath);
      if (meta.vault_auto_encrypt) qs.set('vault_auto_encrypt', 'true');
      const xhr = new XMLHttpRequest();
      xhr.open('POST', `/api/downloader/suamusica-import-zip?${qs.toString()}`, true);
      xhr.withCredentials = true;
      xhr.setRequestHeader('Content-Type', 'application/octet-stream');
      xhr.upload.onprogress = (ev) => {
        if (onProgress && ev.lengthComputable && ev.total > 0) {
          onProgress(Math.round((ev.loaded / ev.total) * 100));
        }
      };
      xhr.onload = () => {
        let parsed: unknown = null;
        try {
          parsed = JSON.parse(xhr.responseText);
        } catch {
          parsed = null;
        }
        if (xhr.status >= 200 && xhr.status < 300) {
          resolve(parsed as DownloadJob);
        } else {
          const detail =
            parsed && typeof parsed === 'object' && 'detail' in parsed
              ? String((parsed as { detail: unknown }).detail)
              : `Erro ${xhr.status} ao importar .ZIP.`;
          reject(new ApiError(xhr.status, detail));
        }
      };
      xhr.onerror = () => reject(new ApiError(0, 'Falha de rede ao enviar .ZIP.'));
      xhr.send(file);
    }),
  videoPreviewUrl: (path: string, sig?: string) =>
    `/api/files/video-preview?path=${encodeURIComponent(path)}&v=5${
      sig ? `&m=${encodeURIComponent(sig)}` : ''
    }${_ceSuffix()}`,
  compatVideoUrl: (path: string, start = 0) =>
    `/api/files/stream-compat?path=${encodeURIComponent(path)}${start > 0 ? `&start=${start}` : ''}`,
  getVideoInfo: (path: string) =>
    request<VideoInfo>(`/api/files/video-info?path=${encodeURIComponent(path)}`),
  uploadFileWithProgress: (
    dir: string,
    file: File,
    onProgress: (pct: number) => void
  ) =>
    xhrUpload<{ ok: boolean; path: string; name: string; size: number }>(
      `/api/files/upload?path=${encodeURIComponent(dir)}&filename=${encodeURIComponent(
        file.name
      )}`,
      file,
      onProgress
    ),
  extractFileArchive: (path: string, mode: 'subfolder' | 'here', password?: string) =>
    request<ArchiveExtractResult>('/api/files/extract', {
      method: 'POST',
      body: JSON.stringify({ path, mode, password: password || undefined }),
    }),
  getArchiveFormats: () =>
    request<{ formats: import('./types').ArchiveFormatInfo[] }>('/api/archives/formats'),
  compressFiles: (body: {
    paths: string[];
    destination_dir?: string;
    name: string;
    format: 'zip' | '7z' | 'tar.gz' | 'rar';
    password?: string;
  }) =>
    request<import('./types').ArchiveCompressResult>('/api/files/compress', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  downloadArchiveUrl: (path: string) =>
    `/api/files/download-archive?path=${encodeURIComponent(path)}`,
  prepareBatchDownload: (paths: string[], name?: string) =>
    request<{ token: string; filename: string }>('/api/files/download-batch', {
      method: 'POST',
      body: JSON.stringify({ paths, name: name || undefined }),
    }),
  batchDownloadUrl: (token: string) =>
    `/api/files/download-batch/${encodeURIComponent(token)}`,
  vaultOpenCompress: (body: {
    paths: string[];
    destination_dir?: string;
    name: string;
    format: 'zip' | '7z' | 'tar.gz' | 'rar';
    password?: string;
  }) =>
    request<import('./types').ArchiveCompressResult>('/api/vault/open/compress', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  vaultOpenDownloadArchiveUrl: (relPath: string) =>
    `/api/vault/open/download-archive?path=${encodeURIComponent(relPath)}`,
  vaultPrepareBatchDownload: (paths: string[], name?: string) =>
    request<{ token: string; filename: string }>('/api/vault/open/download-batch', {
      method: 'POST',
      body: JSON.stringify({ paths, name: name || undefined }),
    }),
  vaultBatchDownloadUrl: (token: string) =>
    `/api/vault/open/download-batch/${encodeURIComponent(token)}`,
  listFileSubtitles: (path: string) =>
    request<SubtitleTrack[]>(`/api/files/subtitles?path=${encodeURIComponent(path)}`),
  fileSubtitleVttUrl: (path: string, source: string, ref: string, offsetMs = 0) =>
    `/api/files/subtitle-vtt?path=${encodeURIComponent(path)}&source=${encodeURIComponent(
      source
    )}&ref=${encodeURIComponent(ref)}&offset_ms=${Math.round(offsetMs)}`,
  searchOnlineSubtitles: (path: string, lang = 'pob') =>
    request<{ parsed: Record<string, unknown>; hash: string | null; candidates: OnlineSubtitleCandidate[] }>(
      '/api/files/subtitles/search',
      {
        method: 'POST',
        body: JSON.stringify({ path, lang }),
      }
    ),
  downloadOnlineSubtitle: (path: string, download_url: string, lang_tag = 'pt-BR') =>
    request<{ ok: boolean; filename: string; path: string; lang: string }>(
      '/api/files/subtitles/download',
      {
        method: 'POST',
        body: JSON.stringify({ path, download_url, lang_tag }),
      }
    ),

  // Downloader / MeTube / Scraper
  getDownloaderStatus: () => request<DownloaderStatus>('/api/downloader/status'),
  probeDownloadUrl: (url: string, allow_playlist = false) =>
    request<DownloadProbeResult>('/api/downloader/probe', {
      method: 'POST',
      body: JSON.stringify({ url, allow_playlist }),
    }),
  listDownloadJobs: () => request<DownloadJob[]>('/api/downloader/jobs'),
  createDownloadJob: (body: {
    url: string;
    source_url?: string | null;
    auto_scrape_fallback?: boolean;
    quality: string;
    resolution?: string | null;
    destination?: string;
    allow_playlist?: boolean;
    subtitles?: boolean;
    engine?: string;
    title?: string | null;
    thumbnail?: string | null;
    extractor?: string | null;
    referer?: string | null;
    vault_mode?: 'none' | 'open' | 'encrypted';
    vault_subpath?: string;
    vault_auto_encrypt?: boolean;
  }) =>
    request<DownloadJob>('/api/downloader/jobs', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  cancelDownloadJob: (id: string) =>
    request<DownloadJob>(`/api/downloader/jobs/${encodeURIComponent(id)}/cancel`, {
      method: 'POST',
    }),
  deleteDownloadJob: (id: string) =>
    request<{ deleted: boolean; id: string }>(
      `/api/downloader/jobs/${encodeURIComponent(id)}`,
      { method: 'DELETE' }
    ),
  clearDownloadHistory: () =>
    request<{ removed: number }>('/api/downloader/jobs', { method: 'DELETE' }),
  probeSiteImages: (url: string) =>
    request<import('./types').ImageProbeResult>('/api/downloader/probe-images', {
      method: 'POST',
      body: JSON.stringify({ url }),
    }),
  imagePreviewProxyUrl: (url: string, referer?: string | null) =>
    `/api/downloader/image-preview?url=${encodeURIComponent(url)}${
      referer ? `&referer=${encodeURIComponent(referer)}` : ''
    }`,
  createImageBatchJob: (body: import('./types').DownloadImagesBatchPayload) =>
    request<DownloadJob>('/api/downloader/images-batch', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  updateYtDlp: () =>
    request<DownloaderStatus>('/api/downloader/update-engine', { method: 'POST' }),
  verifyDownloaderIntegrity: (jobId?: string) =>
    request<{
      ok: boolean;
      checked: number;
      ok_count: number;
      corrupted_count: number;
      missing_count: number;
      encrypted_count: number;
      corrupted_ids: string[];
    }>(
      `/api/downloader/verify-integrity${jobId ? `?job_id=${encodeURIComponent(jobId)}` : ''}`,
      { method: 'POST' }
    ),
  redownloadCorruptedJob: (jobId: string) =>
    request<DownloadJob>(`/api/downloader/jobs/${encodeURIComponent(jobId)}/redownload`, {
      method: 'POST',
    }),

  // Vault (Option A: open + Option B: encrypted AES-256-GCM)
  vaultStatus: () => request<VaultStatus>('/api/vault/status'),
  vaultSetup: (password: string, auto_lock_minutes: number) =>
    request<VaultStatus>('/api/vault/setup', {
      method: 'POST',
      body: JSON.stringify({ password, auto_lock_minutes }),
    }),
  vaultUnlock: (password: string) =>
    request<VaultStatus>('/api/vault/unlock', {
      method: 'POST',
      body: JSON.stringify({ password }),
    }),
  vaultLock: () =>
    request<VaultStatus>('/api/vault/lock', { method: 'POST' }),
  vaultUpdateSettings: (auto_lock_minutes: number) =>
    request<VaultStatus>('/api/vault/settings', {
      method: 'POST',
      body: JSON.stringify({ auto_lock_minutes }),
    }),
  vaultChangePassword: (current_password: string, new_password: string) =>
    request<VaultStatus>('/api/vault/change-password', {
      method: 'POST',
      body: JSON.stringify({ current_password, new_password }),
    }),

  vaultOpenList: (path = '') =>
    request<FileListResponse>(
      `/api/vault/open/list?path=${encodeURIComponent(path)}`
    ),
  vaultGetContinueWatching: (limit = 12) =>
    request<{ items: WatchHistoryItem[] }>(
      `/api/vault/open/continue-watching?limit=${limit}`
    ),
  vaultSaveWatchProgress: async (
    payload: { path: string; position?: number; duration?: number; watched?: boolean },
    keepalive = false
  ): Promise<WatchHistoryItem> => {
    if (keepalive) {
      const res = await fetch('/api/vault/open/watch-progress', {
        method: 'PUT',
        credentials: 'same-origin',
        keepalive: true,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      if (!res.ok) throw new ApiError(res.status, 'Erro ao salvar progresso no Cofre.');
      return res.json();
    }
    return request<WatchHistoryItem>('/api/vault/open/watch-progress', {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
  },
  vaultDeleteWatchProgress: (path?: string) => {
    const q = path ? `?path=${encodeURIComponent(path)}` : '';
    return request<{ ok: boolean; removed: number }>(`/api/vault/open/watch-progress${q}`, {
      method: 'DELETE',
    });
  },
  vaultOpenDirs: () => request<string[]>('/api/vault/open/dirs'),
  vaultOpenMkdir: (path: string, name: string) =>
    request<{ ok: boolean; path: string }>('/api/vault/open/mkdir', {
      method: 'POST',
      body: JSON.stringify({ path: path || '.', name }),
    }),
  vaultOpenUpload: (
    path: string,
    file: File,
    onProgress: (pct: number) => void
  ) =>
    xhrUpload<{ ok: boolean; path: string; name: string; size: number }>(
      `/api/vault/open/upload?path=${encodeURIComponent(path)}&filename=${encodeURIComponent(
        file.name
      )}`,
      file,
      onProgress
    ),
  vaultOpenDownloadUrl: (path: string, inline = false) =>
    `/api/vault/open/download?path=${encodeURIComponent(path)}${inline ? '&inline=1' : ''}`,
  vaultOpenThumbUrl: (path: string, w = 480) =>
    `/api/vault/open/thumb?path=${encodeURIComponent(path)}&w=${w}&v=5`,
  vaultOpenAudioMetaUrl: (path: string) =>
    `/api/vault/open/audio-meta?path=${encodeURIComponent(path)}`,
  vaultOpenAudioCoverUrl: (path: string) =>
    `/api/vault/open/audio-cover?path=${encodeURIComponent(path)}`,
  vaultOpenVideoPreviewUrl: (path: string) =>
    `/api/vault/open/video-preview?path=${encodeURIComponent(path)}&v=5`,
  vaultOpenReadContent: (path: string) =>
    request<FileContentResponse>(
      `/api/vault/open/content?path=${encodeURIComponent(path)}`
    ),
  vaultOpenSaveContent: (path: string, content: string) =>
    request<{ ok: boolean; path: string; size: number }>('/api/vault/open/content', {
      method: 'PUT',
      body: JSON.stringify({ path, content }),
    }),
  vaultOpenMove: (source: string, destination: string) =>
    request<{ ok: boolean; path: string }>('/api/vault/open/move', {
      method: 'POST',
      body: JSON.stringify({ source, destination }),
    }),
  vaultOpenDelete: (path: string, permanent = false) =>
    request<{ ok: boolean; trashed?: boolean; trash_id?: string; expires_at?: number }>(
      `/api/vault/open/delete?path=${encodeURIComponent(path)}${permanent ? '&permanent=true' : ''}`,
      { method: 'DELETE' }
    ),
  vaultOpenMetadata: (path: string) =>
    request<MediaMetadata>(`/api/vault/open/metadata?path=${encodeURIComponent(path)}`),
  vaultOpenBatchMove: (sources: string[], destination = '') =>
    request<BatchOpResult>('/api/vault/open/batch-move', {
      method: 'POST',
      body: JSON.stringify({ sources, destination }),
    }),
  vaultStartMoveJob: (sources: string[], destinationDir = '', policy: MovePolicy = 'review') =>
    request<MoveJob>('/api/vault/open/move-jobs', {
      method: 'POST',
      body: JSON.stringify({ sources, destination_dir: destinationDir, policy }),
    }),
  vaultListMoveJobs: () => request<MoveJobsResponse>('/api/vault/open/move-jobs'),
  vaultResolveMoveConflicts: (jobId: string, action: MoveConflictAction, conflictIds?: string[]) =>
    request<{ ok: boolean; resolved: number; failed: number; errors: { id: string; error: string }[]; job: MoveJob }>(
      `/api/vault/open/move-jobs/${encodeURIComponent(jobId)}/resolve`,
      {
        method: 'POST',
        body: JSON.stringify({ action, conflict_ids: conflictIds }),
      }
    ),
  vaultDeleteMoveJob: (jobId: string) =>
    request<{ ok: boolean }>(`/api/vault/open/move-jobs/${encodeURIComponent(jobId)}`, {
      method: 'DELETE',
    }),
  vaultClearMoveJobs: () =>
    request<{ ok: boolean; removed: number }>('/api/vault/open/move-jobs', {
      method: 'DELETE',
    }),
  vaultOpenBatchDelete: (paths: string[], permanent = false) =>
    request<BatchOpResult & { trashed?: boolean; trashed_count?: number }>(
      '/api/vault/open/batch-delete',
      {
        method: 'POST',
        body: JSON.stringify({ paths, permanent }),
      }
    ),
  vaultListTrash: () => request<TrashListResponse>('/api/vault/open/trash'),
  vaultRestoreTrashItem: (itemId: string) =>
    request<{ ok: boolean; path: string; name: string; renamed: boolean }>(
      `/api/vault/open/trash/${encodeURIComponent(itemId)}/restore`,
      { method: 'POST' }
    ),
  vaultDeleteTrashItem: (itemId: string) =>
    request<{ ok: boolean }>(`/api/vault/open/trash/${encodeURIComponent(itemId)}`, {
      method: 'DELETE',
    }),
  vaultEmptyTrash: () =>
    request<{ ok: boolean; removed: number; freed_bytes: number }>('/api/vault/open/trash', {
      method: 'DELETE',
    }),
  vaultTrashMediaUrl: (itemId: string) =>
    `/api/vault/open/trash/${encodeURIComponent(itemId)}/media`,
  vaultOpenBatchEncrypt: (sources: string[], deleteOriginal = true) =>
    request<BatchOpResult>('/api/vault/open/batch-encrypt', {
      method: 'POST',
      body: JSON.stringify({ sources, delete_original: deleteOriginal }),
    }),
  vaultEncBatchDelete: (paths: string[]) =>
    request<BatchOpResult>('/api/vault/encrypted/batch-delete', {
      method: 'POST',
      body: JSON.stringify({ paths }),
    }),
  vaultEncBatchDecrypt: (sources: string[], destDir = '', deleteOriginal = true) =>
    request<BatchOpResult>('/api/vault/encrypted/batch-decrypt', {
      method: 'POST',
      body: JSON.stringify({ sources, dest_dir: destDir, delete_original: deleteOriginal }),
    }),
  vaultOpenExtractArchive: (path: string, mode: 'subfolder' | 'here', password?: string) =>
    request<ArchiveExtractResult>('/api/vault/open/extract', {
      method: 'POST',
      body: JSON.stringify({ path, mode, password: password || undefined }),
    }),
  listVaultOpenSubtitles: (path: string) =>
    request<SubtitleTrack[]>(`/api/vault/open/subtitles?path=${encodeURIComponent(path)}`),
  vaultOpenSubtitleVttUrl: (path: string, source: string, ref: string, offsetMs = 0) =>
    `/api/vault/open/subtitle-vtt?path=${encodeURIComponent(path)}&source=${encodeURIComponent(
      source
    )}&ref=${encodeURIComponent(ref)}&offset_ms=${Math.round(offsetMs)}`,

  vaultEncList: () => request<VaultEncryptedEntry[]>('/api/vault/encrypted/list'),
  vaultEncUpload: (file: File, onProgress: (pct: number) => void) =>
    xhrUpload<VaultEncryptedEntry>(
      `/api/vault/encrypted/upload?filename=${encodeURIComponent(file.name)}`,
      file,
      onProgress
    ),
  vaultEncFileUrl: (fileId: string, inline = false) =>
    `/api/vault/encrypted/file/${encodeURIComponent(fileId)}${inline ? '?inline=1' : ''}`,
  vaultEncReadContent: (fileId: string) =>
    request<{ id: string; name: string; size: number; content: string }>(
      `/api/vault/encrypted/content/${encodeURIComponent(fileId)}`
    ),
  vaultEncSaveContent: (fileId: string, content: string) =>
    request<VaultEncryptedEntry>(
      `/api/vault/encrypted/content/${encodeURIComponent(fileId)}`,
      {
        method: 'PUT',
        body: JSON.stringify({ path: fileId, content }),
      }
    ),
  vaultEncRename: (fileId: string, name: string) =>
    request<VaultEncryptedEntry>(
      `/api/vault/encrypted/rename/${encodeURIComponent(fileId)}`,
      {
        method: 'POST',
        body: JSON.stringify({ name }),
      }
    ),
  vaultMigrateV2: () =>
    request<{ migrated: number; skipped: number; errors: string[] }>(
      '/api/vault/encrypted/migrate-v2',
      { method: 'POST' }
    ),
  vaultEncDelete: (fileId: string) =>
    request<{ ok: boolean; id: string }>(
      `/api/vault/encrypted/file/${encodeURIComponent(fileId)}`,
      { method: 'DELETE' }
    ),

  vaultEncryptFromOpen: (path: string, delete_original = true) =>
    request<VaultEncryptedEntry>('/api/vault/encrypt-from-open', {
      method: 'POST',
      body: JSON.stringify({ path, delete_original }),
    }),
  vaultDecryptToOpen: (
    file_id: string,
    delete_encrypted = false,
    dest_rel_dir = ''
  ) =>
    request<{ ok: boolean; path: string; name: string; size: number }>(
      '/api/vault/decrypt-to-open',
      {
        method: 'POST',
        body: JSON.stringify({ file_id, delete_encrypted, dest_rel_dir }),
      }
    ),
  vaultImportFromServer: (body: {
    source_path: string;
    target_mode: 'open' | 'encrypted';
    dest_rel_dir?: string;
    delete_original?: boolean;
  }) =>
    request<{
      ok: boolean;
      mode: 'open' | 'encrypted';
      path?: string;
      id?: string;
      name: string;
      size?: number;
      is_dir?: boolean;
      moved: boolean;
    }>('/api/vault/import-from-server', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  vaultImportBatch: (body: {
    source_paths: string[];
    target_mode: 'open' | 'encrypted';
    dest_rel_dir?: string;
    delete_original?: boolean;
  }) =>
    request<{
      ok: boolean;
      imported: number;
      failed: number;
      moved: boolean;
      mode: 'open' | 'encrypted';
      errors: string[];
    }>('/api/vault/import-batch', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  vaultExportToServer: (body: {
    source_mode: 'open' | 'encrypted';
    source_id: string;
    dest_dir: string;
    delete_vault_item?: boolean;
  }) =>
    request<{
      ok: boolean;
      path: string;
      name: string;
      size?: number;
      is_dir?: boolean;
      moved: boolean;
    }>('/api/vault/export-to-server', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  // Torrents (Transmission RPC)
  getTorrents: () => request<TorrentOverview>('/api/torrents'),
  addTorrentUrl: (
    url: string,
    download_dir?: string,
    to_vault = false,
    vault_subpath = '',
    auto_encrypt = false
  ) =>
    request<unknown>('/api/torrents/add', {
      method: 'POST',
      body: JSON.stringify({ url, download_dir, to_vault, vault_subpath, auto_encrypt }),
    }),
  uploadTorrentFile: (
    file: File,
    download_dir?: string,
    to_vault = false,
    vault_subpath = '',
    auto_encrypt = false
  ) => {
    const params = new URLSearchParams();
    if (to_vault) {
      params.set('to_vault', '1');
      if (vault_subpath) params.set('vault_subpath', vault_subpath);
      if (auto_encrypt) params.set('auto_encrypt', '1');
    } else if (download_dir) {
      params.set('download_dir', download_dir);
    }
    const qs = params.toString();
    return xhrUpload<unknown>(`/api/torrents/upload${qs ? `?${qs}` : ''}`, file, () => {});
  },
  torrentAction: (
    id: number,
    action: 'start' | 'stop' | 'remove' | 'remove_data'
  ) =>
    request<{ ok: boolean; id: number; action: string }>(
      `/api/torrents/${id}/action`,
      {
        method: 'POST',
        body: JSON.stringify({ action }),
      }
    ),
  updateTorrentLimits: (limits: Partial<TorrentLimits>) =>
    request<TorrentLimits>('/api/torrents/limits', {
      method: 'POST',
      body: JSON.stringify(limits),
    }),
  getTorrentSecurity: () =>
    request<TorrentSecurityStatus>('/api/torrents/security'),
  configureTorrentSecurity: (body: {
    auth_required: boolean;
    username?: string;
    password?: string;
    local_only: boolean;
  }) =>
    request<TorrentSecurityStatus>('/api/torrents/security', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  // Cache de miniaturas e prévias
  getMediaCacheStats: () => request<MediaCacheStats>('/api/system/cache'),
  clearMediaCache: () =>
    request<ClearMediaCacheResult>('/api/system/cache/clear', {
      method: 'POST',
    }),
  getCachePrewarmStatus: () =>
    request<CachePrewarmStatus>('/api/system/cache/prewarm'),
  startCachePrewarm: (body: {
    source: 'server' | 'vault';
    path: string;
    recursive: boolean;
    generate_thumbs: boolean;
    generate_previews: boolean;
  }) =>
    request<CachePrewarmStatus>('/api/system/cache/prewarm', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  cancelCachePrewarm: () =>
    request<CachePrewarmStatus>('/api/system/cache/prewarm/cancel', {
      method: 'POST',
    }),
  getMediaSettings: () => request<MediaSettings>('/api/system/media-settings'),
  updateMediaSettings: (body: Partial<MediaSettings>) =>
    request<MediaSettings>('/api/system/media-settings', {
      method: 'PUT',
      body: JSON.stringify(body),
    }),

  // Teste de velocidade da rede
  speedtestDownloadUrl: (mb = 16) => `/api/system/speedtest/download?mb=${mb}&t=${Date.now()}`,
  speedtestUpload: (payload: Uint8Array) =>
    request<{ bytes: number; seconds: number; mbps: number; mb_per_sec: number }>(
      '/api/system/speedtest/upload',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/octet-stream' },
        body: payload as unknown as BodyInit,
      }
    ),

  // Upscaling de vídeo em segundo plano
  getUpscalerStatus: () => request<UpscaleStatus>('/api/upscaler/status'),
  estimateUpscale: (path: string) =>
    request<UpscaleEstimateResult>('/api/upscaler/estimate', {
      method: 'POST',
      body: JSON.stringify({ path }),
    }),
  enqueueUpscale: (body: {
    path: string;
    target: UpscaleTarget;
    profile: UpscaleProfile;
    codec: UpscaleCodec;
    output_mode: UpscaleOutputMode;
    execution_target?: UpscaleExecutionTarget;
    ai_model?: UpscaleAiModel;
    segment_start?: number | null;
    segment_end?: number | null;
    segment_mode?: UpscaleSegmentMode;
  }) =>
    request<UpscaleJob>('/api/upscaler/enqueue', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  startUpscalePreview: (body: {
    path: string;
    target: UpscaleTarget;
    profile: UpscaleProfile;
    codec: UpscaleCodec;
    start_sec?: number;
    clip_seconds?: number;
    execution_target?: UpscaleExecutionTarget;
    ai_model?: UpscaleAiModel;
  }) =>
    request<UpscalePreviewStatus>('/api/upscaler/preview', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  getUpscalePreviewStatus: (previewId: string) =>
    request<UpscalePreviewStatus>(
      `/api/upscaler/preview/${encodeURIComponent(previewId)}/status`
    ),
  cancelUpscalePreview: (previewId: string) =>
    request<UpscalePreviewStatus>(
      `/api/upscaler/preview/${encodeURIComponent(previewId)}/cancel`,
      { method: 'POST' }
    ),
  listUpscalePreviews: (path?: string, vault = false) => {
    const params = new URLSearchParams();
    if (path) params.set('path', path);
    if (vault) params.set('vault', '1');
    const qs = params.toString();
    return request<UpscalePreviewStatus[]>(`/api/upscaler/previews${qs ? `?${qs}` : ''}`);
  },
  deleteUpscalePreview: (previewId: string) =>
    request<{ deleted: boolean; preview_id: string }>(
      `/api/upscaler/preview/${encodeURIComponent(previewId)}`,
      { method: 'DELETE' }
    ),
  saveUpscalePreview: (previewId: string, outputMode: UpscaleOutputMode = 'alongside') =>
    request<{
      ok: boolean;
      output_name: string;
      output_path: string;
      size_bytes: number;
      orig_res: string;
      dst_res: string;
    }>(`/api/upscaler/preview/${encodeURIComponent(previewId)}/save`, {
      method: 'POST',
      body: JSON.stringify({ output_mode: outputMode }),
    }),
  vaultOpenEstimateUpscale: (path: string) =>
    request<UpscaleEstimateResult>('/api/vault/open/upscaler/estimate', {
      method: 'POST',
      body: JSON.stringify({ path }),
    }),
  vaultOpenEnqueueUpscale: (body: {
    path: string;
    target: UpscaleTarget;
    profile: UpscaleProfile;
    codec: UpscaleCodec;
    output_mode: UpscaleOutputMode;
    execution_target?: UpscaleExecutionTarget;
    ai_model?: UpscaleAiModel;
    segment_start?: number | null;
    segment_end?: number | null;
    segment_mode?: UpscaleSegmentMode;
  }) =>
    request<UpscaleJob>('/api/vault/open/upscaler/enqueue', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  vaultOpenStartUpscalePreview: (body: {
    path: string;
    target: UpscaleTarget;
    profile: UpscaleProfile;
    codec: UpscaleCodec;
    start_sec?: number;
    clip_seconds?: number;
    execution_target?: UpscaleExecutionTarget;
    ai_model?: UpscaleAiModel;
  }) =>
    request<UpscalePreviewStatus>('/api/vault/open/upscaler/preview', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  cancelUpscaleJob: (jobId: string) =>
    request<UpscaleJob>(`/api/upscaler/jobs/${encodeURIComponent(jobId)}/cancel`, {
      method: 'POST',
    }),
  deleteUpscaleJob: (jobId: string) =>
    request<{ deleted: boolean; id: string }>(
      `/api/upscaler/jobs/${encodeURIComponent(jobId)}`,
      { method: 'DELETE' }
    ),
  clearUpscaleHistory: () =>
    request<{ removed: number }>('/api/upscaler/jobs', { method: 'DELETE' }),
  updateUpscalerConfig: (body: Partial<UpscaleConfig>) =>
    request<UpscaleConfig>('/api/upscaler/config', {
      method: 'PUT',
      body: JSON.stringify(body),
    }),
  scanUpscaleFolders: () =>
    request<{ queued: number; scanned: number }>('/api/upscaler/scan', {
      method: 'POST',
    }),

  // Ampliação de Imagens (IA Neural + DSP)
  estimateImageUpscale: (path: string) =>
    request<ImageUpscaleEstimate>('/api/upscaler/image/estimate', {
      method: 'POST',
      body: JSON.stringify({ path }),
    }),
  previewImageUpscale: (body: {
    path: string;
    scale: 2 | 4;
    profile: ImageUpscaleProfile;
    fmt: ImageUpscaleFormat;
    ai_model?: UpscaleAiModel;
    execution_target?: UpscaleExecutionTarget;
  }) =>
    request<ImageUpscalePreview>('/api/upscaler/image/preview', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  applyImageUpscale: (body: {
    path: string;
    scale: 2 | 4;
    profile: ImageUpscaleProfile;
    fmt: ImageUpscaleFormat;
    output_mode: UpscaleOutputMode;
    preview_id?: string | null;
    ai_model?: UpscaleAiModel;
    execution_target?: UpscaleExecutionTarget;
  }) =>
    request<ImageUpscaleApplyResult>('/api/upscaler/image/apply', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  deleteImageUpscalePreview: (previewId: string) =>
    request<{ deleted: boolean; preview_id: string }>(
      `/api/upscaler/image/preview/${encodeURIComponent(previewId)}`,
      { method: 'DELETE' }
    ),
  vaultOpenEstimateImageUpscale: (path: string) =>
    request<ImageUpscaleEstimate>('/api/vault/open/upscaler/image/estimate', {
      method: 'POST',
      body: JSON.stringify({ path }),
    }),
  vaultOpenPreviewImageUpscale: (body: {
    path: string;
    scale: 2 | 4;
    profile: ImageUpscaleProfile;
    fmt: ImageUpscaleFormat;
    ai_model?: UpscaleAiModel;
    execution_target?: UpscaleExecutionTarget;
  }) =>
    request<ImageUpscalePreview>('/api/vault/open/upscaler/image/preview', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  vaultOpenApplyImageUpscale: (body: {
    path: string;
    scale: 2 | 4;
    profile: ImageUpscaleProfile;
    fmt: ImageUpscaleFormat;
    output_mode: UpscaleOutputMode;
    preview_id?: string | null;
    ai_model?: UpscaleAiModel;
    execution_target?: UpscaleExecutionTarget;
  }) =>
    request<ImageUpscaleApplyResult>('/api/vault/open/upscaler/image/apply', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  // Workers Externos (PC / GPU Auxiliar)
  listUpscaleWorkers: () => request<UpscaleWorkerItem[]>('/api/upscaler/workers'),
  createUpscaleWorker: (body: { name: string; allow_vault: boolean }) =>
    request<UpscaleWorkerCreateResult>('/api/upscaler/workers', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  updateUpscaleWorker: (
    workerId: string,
    body: { name?: string; allow_vault?: boolean; enabled?: boolean }
  ) =>
    request<UpscaleWorkerItem>(
      `/api/upscaler/workers/${encodeURIComponent(workerId)}`,
      { method: 'PATCH', body: JSON.stringify(body) }
    ),
  deleteUpscaleWorker: (workerId: string) =>
    request<{ deleted: boolean; id: string }>(
      `/api/upscaler/workers/${encodeURIComponent(workerId)}`,
      { method: 'DELETE' }
    ),

  // Servidor FTP (pyftpdlib)
  getFtpConfig: () => request<import('./types').FtpConfig>('/api/system/ftp-config'),
  updateFtpConfig: (body: import('./types').FtpConfigUpdate) =>
    request<import('./types').FtpConfig>('/api/system/ftp-config', {
      method: 'PUT',
      body: JSON.stringify(body),
    }),
};
