export type ServiceStatus = 'running' | 'starting' | 'stopped' | 'error';

export type NavTab =
  | 'dashboard'
  | 'services'
  | 'cinema'
  | 'music'
  | 'downloader'
  | 'torrents'
  | 'files'
  | 'vault'
  | 'terminal'
  | 'logs'
  | 'system';

export interface UserPermissions {
  dashboard: boolean;
  services: boolean;
  cinema: boolean;
  music?: boolean;
  downloader: boolean;
  torrents: boolean;
  files: boolean;
  files_scope: 'media' | 'custom' | 'full';
  files_root?: string | null;
  terminal: boolean;
  logs: boolean;
  vault: boolean;
  system: boolean;
  advanced_settings?: boolean;
}

export interface UserAccount {
  username: string;
  role: 'admin' | 'user';
  permissions: UserPermissions;
}

export interface TelemetryData {
  timestamp: number;
  app_version?: string;
  device: {
    model: string;
    android_version: string;
    android_sdk: string;
    arch: string;
    kernel: string;
    python_version: string;
    hostname: string;
    cpu_cores: number;
  };
  cpu: {
    percent: number;
    source: string;
    cores: number;
    load_1m: number;
    load_5m: number;
    load_15m: number;
  };
  memory: {
    total_mb: number;
    used_mb: number;
    available_mb: number;
    percent: number;
  };
  swap: {
    total_mb: number;
    used_mb: number;
    free_mb: number;
    percent: number;
  };
  disk: {
    total_gb: number;
    used_gb: number;
    free_gb: number;
    percent: number;
    downloads_gb: number | null;
  };
  uptime: {
    human: string;
  };
  battery: {
    available: boolean;
    source: string | null;
    percent: number | null;
    status: string;
    temperature_c: number | null;
  };
  network: {
    interfaces: { name: string; ip: string }[];
    lan_ip: string | null;
    tailscale_ip: string | null;
  };
}

export interface ServiceItem {
  id: string;
  name: string;
  description?: string | null;
  command: string[];
  match_pattern: string;
  match_mode: 'exact' | 'cmdline';
  port?: number | null;
  url_path?: string | null;
  protocol: 'http' | 'https' | 'ftp' | 'ssh' | 'tcp';
  autostart: boolean;
  protected: boolean;
  category: string;
  has_secrets: boolean;
  working_dir?: string | null;
  status: ServiceStatus;
  port_open: boolean;
  pid?: number | null;
  pids: number[];
  memory_mb: number;
  uptime_seconds?: number | null;
  url?: string | null;
  internal_tab?: NavTab | null;
  executable_exists: boolean;
  last_error?: string | null;
}

export interface ServiceFormPayload {
  id: string;
  name: string;
  description?: string | null;
  command: string[];
  match_pattern: string;
  match_mode: 'exact' | 'cmdline';
  port?: number | null;
  url_path?: string | null;
  protocol: 'http' | 'https' | 'ftp' | 'ssh' | 'tcp';
  autostart: boolean;
  category: string;
  working_dir?: string | null;
}

export interface DiscoveredProcess {
  pid: number;
  name: string;
  command: string[];
  memory_mb: number;
}

export interface ServiceDiscoveryResult {
  port: number;
  port_open: boolean;
  confidence: 'process' | 'http' | 'banner' | 'known_port' | 'none';
  id: string;
  name: string;
  description: string;
  command: string[];
  match_pattern: string;
  match_mode: 'exact' | 'cmdline';
  protocol: 'http' | 'https' | 'ftp' | 'ssh' | 'tcp';
  url_path: string;
  category: string;
  working_dir?: string | null;
  pid?: number | null;
  memory_mb: number;
  detected_title?: string | null;
  server_header?: string | null;
  banner?: string | null;
  running_processes: DiscoveredProcess[];
}

export interface LogSource {
  id: string;
  name: string;
}

export interface AuthStatus {
  configured: boolean;
  authenticated: boolean;
  username?: string | null;
  role?: 'admin' | 'user' | null;
  permissions?: UserPermissions | null;
  setup_code_required?: boolean;
}

export interface FileBookmark {
  label: string;
  path: string;
}

export interface FileEntry {
  name: string;
  path: string;
  is_dir: boolean;
  is_symlink: boolean;
  size: number;
  modified: number;
  permissions: string;
  mime: string;
  editable: boolean;
  is_image: boolean;
  is_video: boolean;
  is_audio: boolean;
  is_archive?: boolean;
  duration?: number | null;
  watch_position?: number | null;
  watch_percent?: number | null;
  watched?: boolean;
  protected: boolean;
}

export interface WatchHistoryItem {
  path: string;
  name: string;
  parent: string;
  position: number;
  duration: number;
  percent: number;
  watched: boolean;
  updated_at: number;
  size?: number;
  modified?: number;
}

export interface AudioMetadata {
  title: string;
  artist: string;
  album: string;
  genre: string;
  duration: number;
  has_embedded_cover: boolean;
  has_folder_cover: boolean;
  has_cover: boolean;
}

export interface AudioQueueItem {
  key: string;
  title: string;
  subtitle?: string;
  src: string;
  downloadUrl?: string;
  coverUrl?: string | null;
  metaUrl?: string | null;
  filePath?: string | null;
}

export interface MusicAlbum {
  name: string;
  path: string;
  track_count: number;
  cover_url: string;
}

export interface MusicTrack {
  path: string;
  name: string;
  parent: string;
  album_folder: string;
  size: number;
  modified: number;
  inline_url: string;
  download_url: string;
  cover_url: string;
  meta_url: string;
}

export interface MusicLibraryResponse {
  root: string;
  track_count: number;
  truncated: boolean;
  albums: MusicAlbum[];
  tracks: MusicTrack[];
}

export interface SuaMusicaCandidate {
  title: string;
  artist: string;
  album: string;
  cover_url: string;
  album_url: string;
  genre: string;
  track_count?: number;
  score: number;
}

export interface SuaMusicaBatchStatus {
  status: 'idle' | 'running' | 'completed' | 'cancelled' | 'failed';
  root_path: string;
  recursive: boolean;
  total_folders: number;
  processed_folders: number;
  updated_folders: number;
  skipped_folders: number;
  updated_tracks: number;
  current_folder: string;
  percent: number;
  errors: string[];
  started_at: number | null;
  finished_at: number | null;
}

export interface SuaMusicaAlbumProbe {
  title: string;
  artist: string;
  genre: string;
  cover_url: string;
  album_url: string;
  zip_name?: string;
  track_count: number;
  tracks: string[];
}

export interface FileListResponse {
  path: string;
  parent: string | null;
  entries: FileEntry[];
}

export interface FileContentResponse {
  path: string;
  name: string;
  size: number;
  content: string;
}

export interface DownloadDestination {
  id: string;
  label: string;
  path: string;
}

export interface DownloaderStatus {
  yt_dlp_available: boolean;
  yt_dlp_version: string | null;
  ffmpeg_available: boolean;
  node_available: boolean;
  destinations: DownloadDestination[];
  can_vault?: boolean;
  vault_unlocked?: boolean;
  vault_configured?: boolean;
}

export interface ScrapedMediaItem {
  url: string;
  label: string;
  kind: 'embed' | 'video' | 'audio' | 'image' | 'stream' | 'file';
  engine?: 'yt-dlp' | 'direct' | 'scraper';
  referer?: string | null;
}

export interface DownloadProbeResult {
  engine: 'yt-dlp' | 'direct' | 'scraper' | 'suamusica';
  url: string;
  title: string;
  uploader?: string | null;
  extractor: string;
  thumbnail?: string | null;
  duration?: number | null;
  resolution?: string | null;
  available_resolutions?: string[];
  is_playlist: boolean;
  playlist_count?: number | null;
  content_type?: string | null;
  content_length?: number | null;
  qualities: string[];
  media_items: ScrapedMediaItem[];
  suamusica_album?: SuaMusicaAlbumProbe | null;
}

export interface ScrapedImageItem {
  url: string;
  filename: string;
  ext: string;
  alt?: string;
  width?: number | null;
  height?: number | null;
  referer?: string | null;
}

export interface ImageProbeResult {
  url: string;
  title: string;
  suggested_subfolder: string;
  total: number;
  images: ScrapedImageItem[];
}

export interface DownloadImagesBatchPayload {
  source_url: string;
  images: string[];
  referer?: string | null;
  subfolder?: string;
  title?: string | null;
  destination?: string;
  vault_mode?: 'none' | 'open' | 'encrypted';
  vault_subpath?: string;
  vault_auto_encrypt?: boolean;
}

export interface DownloadJob {
  id: string;
  url: string;
  source_url?: string | null;
  title: string;
  thumbnail?: string | null;
  extractor: string;
  engine: 'yt-dlp' | 'direct' | 'scraper' | 'scraper_all' | 'images_batch';
  quality: string;
  resolution?: string | null;
  filename?: string | null;
  destination: string;
  in_vault?: 'open' | 'encrypted' | null;
  vault_subpath?: string | null;
  vault_filename?: string | null;
  vault_auto_encrypt?: boolean;
  auto_encrypted?: boolean;
  downloaded_count?: number;
  total_items?: number;
  allow_playlist: boolean;
  subtitles: boolean;
  status: 'queued' | 'downloading' | 'processing' | 'done' | 'error' | 'canceled';
  progress: number;
  speed?: string | null;
  eta?: string | null;
  size?: string | null;
  filepath?: string | null;
  error?: string | null;
  integrity?: 'ok' | 'corrupted' | 'missing' | 'encrypted' | 'unchecked';
  integrity_error?: string | null;
  integrity_checked_at?: number | null;
  created_at: number;
  finished_at?: number | null;
}

export interface VaultStatus {
  configured: boolean;
  unlocked: boolean;
  auto_lock_minutes: number;
  expires_in_seconds: number;
  open_count: number;
  encrypted_count: number;
  legacy_v1_count?: number;
}

export interface VaultEncryptedEntry {
  id: string;
  name: string;
  size: number;
  modified: number;
  mime: string;
  is_image: boolean;
  is_video: boolean;
  is_audio: boolean;
  editable: boolean;
}

export interface TorrentItem {
  id: number;
  name: string;
  status: 'stopped' | 'check_wait' | 'check' | 'download_wait' | 'downloading' | 'seed_wait' | 'seeding';
  percent: number;
  rate_download: number;
  rate_upload: number;
  eta: number;
  total_size: number;
  size_when_done: number;
  downloaded: number;
  uploaded: number;
  download_dir: string;
  in_vault?: boolean;
  auto_encrypt?: boolean;
  error?: string | null;
  peers_connected: number;
  peers_sending: number;
  peers_getting: number;
  added_date: number;
}

export interface TorrentLimits {
  speed_limit_down: number;
  speed_limit_down_enabled: boolean;
  speed_limit_up: number;
  speed_limit_up_enabled: boolean;
  alt_speed_enabled: boolean;
  download_queue_size: number;
  download_queue_enabled: boolean;
}

export interface TorrentOverview {
  version?: string | null;
  download_dir?: string | null;
  limits: TorrentLimits;
  destinations: DownloadDestination[];
  can_vault?: boolean;
  vault_unlocked?: boolean;
  vault_configured?: boolean;
  torrents: TorrentItem[];
}

export interface TorrentSecurityStatus {
  auth_required: boolean;
  username: string;
  local_only: boolean;
  rpc_port: number;
}

export interface MediaCacheStats {
  files_count: number;
  thumbs_count: number;
  previews_count: number;
  total_bytes: number;
  max_bytes: number;
  vault_files_count: number;
  vault_bytes: number;
}

export interface ClearMediaCacheResult extends MediaCacheStats {
  ok: boolean;
  removed_files: number;
  freed_bytes: number;
}

export interface CachePrewarmStatus {
  running: boolean;
  cancel_requested: boolean;
  source: 'server' | 'vault' | null;
  path: string;
  recursive: boolean;
  generate_thumbs: boolean;
  generate_previews: boolean;
  total: number;
  processed: number;
  generated_thumbs: number;
  generated_previews: number;
  skipped: number;
  errors: number;
  current_file: string | null;
  started_at: number | null;
  finished_at: number | null;
  last_error: string | null;
}

export interface MediaSettings {
  frames_mode: 'auto' | 'fixed';
  min_frames: number;
  max_frames: number;
  fixed_frames: number;
  frame_duration_ms: number;
  quality_preset: 'fast' | 'balanced' | 'high';
  crossfade: boolean;
  cache_max_mb: number;
  auto_cache_on_open?: boolean;
  auto_cache_new_files?: boolean;
  auto_subtitles?: boolean;
  auto_subtitles_lang?: string;
  vault_locked_storage_mode?: 'cache' | 'hidden';
  grid_cols_mobile?: 'auto' | '1' | '2' | '3' | '4';
  grid_cols_desktop?: 'auto' | '3' | '4' | '5' | '6';
  move_case_insensitive_conflict?: boolean;
  dup_detect_clips?: boolean;
  dup_visual_sensitivity?: 'strict' | 'balanced' | 'broad';
  dup_bg_scan_enabled?: boolean;
  trash_enabled?: boolean;
  trash_retention_days?: number;
}

export interface TrashItem {
  id: string;
  name: string;
  original_path: string;
  original_dir: string;
  is_dir: boolean;
  size: number;
  owner: string;
  deleted_at: number;
  expires_at: number;
  mime: string;
  is_image: boolean;
  is_video: boolean;
  is_audio: boolean;
}

export interface TrashListResponse {
  items: TrashItem[];
  count: number;
  total_bytes: number;
  retention_days: number;
  enabled: boolean;
}

export type MovePolicy = 'review' | 'rename' | 'overwrite';
export type MoveConflictAction =
  | 'replace'
  | 'rename'
  | 'keep_dest_delete_src'
  | 'ignore'
  | 'apply_recommended';

export interface MoveConflict {
  id: string;
  status: 'pending' | 'resolved';
  resolution?: string | null;
  resolved_at?: number | null;
  collision_reason: 'exact_name' | 'case_collision';
  analysis_kind: 'identical' | 'visual_similar' | 'different' | 'directory';
  similarity_pct?: number | null;
  recommended_action: 'replace' | 'rename' | 'keep_dest_delete_src' | 'ignore';
  summary: string;
  type_mismatch?: boolean;
  src: DuplicateItem;
  dst: DuplicateItem;
}

export interface MoveJob {
  id: string;
  status: 'queued' | 'running' | 'completed' | 'completed_with_conflicts' | 'failed' | 'interrupted';
  owner: string;
  policy: MovePolicy;
  case_insensitive: boolean;
  destination_dir: string;
  destination_display: string;
  total: number;
  processed: number;
  moved: number;
  renamed: number;
  replaced: number;
  conflict_count: number;
  pending_conflicts: number;
  error_count: number;
  conflicts: MoveConflict[];
  errors: { path: string; error: string }[];
  created_at: number;
  updated_at: number;
  finished_at?: number | null;
}

export interface MoveJobsResponse {
  jobs: MoveJob[];
  active_count: number;
  pending_conflicts_count: number;
}

export interface ArchiveExtractResult {
  ok: boolean;
  destination: string;
  extracted_files: number;
  extracted_bytes: number;
  skipped: number;
}

export interface ArchiveFormatInfo {
  id: 'zip' | '7z' | 'tar.gz' | 'rar';
  label: string;
  ext: string;
  available: boolean;
  supports_password: boolean;
  note: string;
}

export interface ArchiveCompressResult {
  ok: boolean;
  path: string;
  name: string;
  size: number;
  format: string;
  files_count: number;
}

export interface SubtitleTrack {
  id: string;
  source: 'sidecar' | 'embedded';
  ref: string;
  label: string;
  lang: string;
  forced: boolean;
  default: boolean;
}

export interface OnlineSubtitleCandidate {
  id: string;
  filename: string;
  release: string;
  language: string;
  lang_code: string;
  matched_by: string;
  sync_quality: 'exact' | 'high' | 'normal';
  downloads: number;
  download_url: string;
}

export interface VideoInfo {
  duration: number;
  width: number;
  height: number;
  video_codec: string;
  audio_codec: string;
  size: number;
  needs_compat: boolean;
  vr_projection?: '180-sbs' | '360-mono' | '360-tb' | '360-sbs' | null;
}

export interface SpeedTestResult {
  ping_ms: number;
  download_mbps: number;
  download_mbs: number;
  upload_mbps: number;
  upload_mbs: number;
  tested_at: number;
}

export type UpscaleTarget = '1080p' | '1440p' | '4k';
export type UpscaleProfile = 'restore' | 'fast' | 'cinema' | 'detail' | 'ai';
export type UpscaleCodec = 'h264' | 'hevc';
export type UpscaleOutputMode = 'alongside' | 'subfolder';
export type UpscaleExecutionTarget = 'auto' | 'local' | 'remote';

export interface UpscaleWorkerItem {
  id: string;
  name: string;
  allow_vault: boolean;
  enabled?: boolean;
  online: boolean;
  busy: boolean;
  created_at: number;
  last_seen: number;
  hostname: string;
  os_name: string;
  cpu_name: string;
  gpu_name: string;
  ai_available: boolean;
  ai_backend: string;
  hw_encoders: string[];
  ai_in_pxs: number;
  dsp_out_pxs_h264: number;
  dsp_out_pxs_hevc: number;
}

export interface UpscaleWorkerCreateResult {
  worker: UpscaleWorkerItem;
  token: string;
}

export type UpscaleAiModel = 'auto' | 'lsdir_compact' | 'general_v3' | 'high_fidelity' | 'anime_fast';
export type UpscaleSegmentMode = 'merged' | 'clip';
export type ImageUpscaleProfile = 'ai' | 'photo' | 'fast';
export type ImageUpscaleFormat = 'same' | 'jpg' | 'png' | 'webp';

export interface UpscaleAiModelInfo {
  key: UpscaleAiModel;
  label: string;
  desc: string;
  scale: number;
  size_mb: number;
  images_only: boolean;
  downloaded: boolean;
}

export interface ImageUpscaleEstimate {
  width: number;
  height: number;
  orig_res: string;
  file_size: number;
  has_alpha: boolean;
  format: string;
  ai_available: boolean;
  ai_device: string;
  online_workers?: UpscaleWorkerItem[];
  models?: UpscaleAiModelInfo[];
  scales: Record<
    '2' | '4',
    {
      dst_w: number;
      dst_h: number;
      dst_res: string;
      blocked: string | null;
      profiles: Record<
        ImageUpscaleProfile,
        {
          seconds: number;
          blocked: string | null;
          remote_seconds?: number | null;
          remote_blocked?: string | null;
          remote_worker_name?: string;
          model_seconds?: Record<string, number>;
          remote_model_seconds?: Record<string, number | null>;
        }
      >;
    }
  >;
}

export interface ImageUpscalePreview {
  preview_id: string;
  source_name: string;
  source_path: string;
  vault: boolean;
  vault_rel_path: string;
  scale: 2 | 4;
  profile: ImageUpscaleProfile;
  ai_model?: UpscaleAiModel;
  worker_name?: string;
  fmt: ImageUpscaleFormat;
  orig_res: string;
  dst_res: string;
  orig_bytes: number;
  up_bytes: number;
  elapsed_seconds: number;
  orig_url: string;
  up_url: string;
  created_at: number;
}

export interface ImageUpscaleApplyResult {
  output_path: string;
  output_name: string;
  output_bytes: number;
  orig_res: string;
  dst_res: string;
  elapsed_seconds: number;
  reused_preview: boolean;
}

export interface UpscaleWatchFolder {
  id?: string;
  path: string;
  target: UpscaleTarget;
  profile: UpscaleProfile;
  ai_model?: UpscaleAiModel;
  segment_start?: number | null;
  segment_end?: number | null;
  segment_mode?: UpscaleSegmentMode | '';
  codec?: UpscaleCodec;
  recursive: boolean;
  enabled: boolean;
  output_mode: UpscaleOutputMode;
}

export interface UpscaleConfig {
  enabled: boolean;
  threads: number;
  max_temp_c: number;
  copy_subtitles: boolean;
  min_free_gb: number;
  watch_folders: UpscaleWatchFolder[];
}

export interface UpscaleJob {
  id: string;
  source_path: string;
  source_name: string;
  output_path: string;
  output_name: string;
  target: UpscaleTarget;
  profile: UpscaleProfile;
  ai_model?: UpscaleAiModel;
  segment_start?: number | null;
  segment_end?: number | null;
  segment_mode?: UpscaleSegmentMode | '';
  codec?: UpscaleCodec;
  output_mode: UpscaleOutputMode;
  execution_target?: UpscaleExecutionTarget;
  assigned_worker_name?: string;
  waiting_worker?: boolean;
  origin: 'manual' | 'watch';
  vault?: boolean;
  vault_rel_path?: string;
  status: 'queued' | 'running' | 'done' | 'error' | 'cancelled';
  progress_pct: number;
  fps: number;
  speed: string;
  eta_seconds: number | null;
  src_res: string;
  dst_res: string;
  duration: number;
  subtitles_copied: number;
  error: string | null;
  created_at: number;
  started_at: number | null;
  finished_at: number | null;
}

export interface UpscaleStatus {
  active_job_id: string | null;
  thermal_paused: boolean;
  battery_temp_c: number | null;
  ffmpeg_available: boolean;
  ai_available?: boolean;
  ai_device?: string;
  online_workers?: UpscaleWorkerItem[];
  jobs: UpscaleJob[];
  config?: UpscaleConfig;
}

export interface UpscaleProfileEstimate {
  seconds: number;
  preview_seconds: number;
  preview_clip_seconds: number;
  blocked: string | null;
  remote_seconds?: number | null;
  remote_blocked?: string | null;
  remote_worker_name?: string;
}

export interface UpscaleTargetEstimate {
  dst_res: string;
  already_target: boolean;
  profiles: Record<UpscaleProfile, UpscaleProfileEstimate>;
}

export interface UpscaleEstimateResult {
  width: number;
  height: number;
  orig_res: string;
  duration: number;
  fps: number;
  file_size: number;
  bitrate_kbps: number;
  local_ai_available?: boolean;
  online_workers?: UpscaleWorkerItem[];
  estimates_by_codec: Record<UpscaleCodec, Record<UpscaleTarget, UpscaleTargetEstimate>>;
}

export interface UpscalePreviewStatus {
  preview_id: string;
  source_name?: string;
  source_path?: string;
  vault?: boolean;
  vault_rel_path?: string;
  created_at?: number;
  status: 'queued' | 'running' | 'done' | 'error' | 'cancelled';
  execution_target?: UpscaleExecutionTarget;
  assigned_worker_name?: string;
  waiting_worker?: boolean;
  progress_pct: number;
  fps: number;
  eta_seconds: number | null;
  clip_seconds: number;
  start_seconds: number;
  orig_res: string;
  dst_res: string;
  src_size_bytes: number;
  maxrate_kbps: number;
  codec: UpscaleCodec;
  profile: UpscaleProfile;
  ai_model?: UpscaleAiModel;
  target: UpscaleTarget;
  error: string | null;
  orig_url?: string;
  up_url?: string;
  elapsed_seconds?: number;
  clip_orig_bytes?: number;
  clip_up_bytes?: number;
  est_output_bytes?: number;
  est_total_seconds?: number;
}

export interface BatchOpResult {
  ok: boolean;
  moved?: number;
  deleted?: number;
  failed: number;
  errors: { path: string; error: string }[];
}

export interface MediaMetadata {
  name: string;
  path: string;
  size: number;
  modified: number;
  mime: string;
  kind: 'video' | 'image' | 'audio' | 'other';
  container: {
    format_name: string;
    duration: number;
    bitrate_kbps: number;
    tags: Record<string, string>;
  } | null;
  video_streams: {
    codec: string;
    profile: string;
    width: number;
    height: number;
    fps: number;
    pix_fmt: string;
    bitrate_kbps: number;
    color_space: string;
    rotation: number;
  }[];
  audio_streams: {
    codec: string;
    channels: number;
    channel_layout: string;
    sample_rate: number;
    bitrate_kbps: number;
    language: string;
    title: string;
  }[];
  subtitle_streams: {
    codec: string;
    language: string;
    title: string;
  }[];
  image: {
    width: number;
    height: number;
    megapixels: number;
    format: string;
    mode: string;
    has_alpha: boolean;
    dpi: number[] | null;
  } | null;
  exif: {
    make?: string;
    model?: string;
    lens?: string;
    date_taken?: string;
    exposure?: string;
    aperture?: string;
    iso?: number | string;
    focal_length?: string;
    software?: string;
    orientation?: number;
    gps?: { lat: number; lon: number };
  } | null;
}

export interface StorageCategory {
  key: string;
  label: string;
  bytes: number;
  count: number;
}

export interface StorageTopFile {
  name: string;
  path: string;
  size: number;
  category: string;
}

export interface StorageTopFolder {
  name: string;
  path: string;
  bytes: number;
  count: number;
}

export interface StorageAnalysis {
  scan_root: string;
  scope: string;
  disk_total: number;
  disk_used: number;
  disk_free: number;
  scanned_bytes: number;
  scanned_files: number;
  categories: StorageCategory[];
  top_folders: StorageTopFolder[];
  top_files: StorageTopFile[];
  vault: {
    total_bytes: number;
    total_count: number;
    open_bytes: number;
    open_count: number;
    encrypted_bytes: number;
    encrypted_count: number;
    categories: StorageCategory[];
    top_files: StorageTopFile[];
  } | null;
}

export interface DuplicateItem {
  name: string;
  path: string;
  dir: string;
  size: number;
  modified: number;
  suggested_keep: boolean;
  quality_reason?: string | null;
  ext?: string;
  is_image?: boolean;
  is_video?: boolean;
  width?: number | null;
  height?: number | null;
  duration?: number | null;
  fps?: number | null;
  bitrate_kbps?: number | null;
  codec?: string | null;
  clip_offset_sec?: number | null;
  clip_coverage_pct?: number | null;
  corrupted?: boolean;
  integrity_error?: string | null;
}

export interface DuplicateGroup {
  hash: string;
  size: number;
  count: number;
  wasted_bytes: number;
  category: string;
  match_type?: 'exact' | 'visual';
  match_subtype?: 'exact' | 'visual_duplicate' | 'clip_match';
  similarity_pct?: number;
  struct_pct?: number | null;
  color_pct?: number | null;
  visual_detail?: string | null;
  clip_offset_sec?: number | null;
  coverage_pct?: number | null;
  files: DuplicateItem[];
}

export interface DuplicatesReport {
  schema_version?: number;
  scan_root: string;
  scanned_files: number;
  group_count: number;
  wasted_bytes: number;
  groups: DuplicateGroup[];
  vault_wasted_bytes: number;
  vault_groups: DuplicateGroup[];
  visual_scanned?: number;
  visual_wasted_bytes?: number;
  visual_groups?: DuplicateGroup[];
  vault_visual_wasted_bytes?: number;
  vault_visual_groups?: DuplicateGroup[];
  visual_pending_videos?: number;
  subfolders?: string[];
  recursive?: boolean;
  cache_hits?: number;
  cache_computed?: number;
}

export interface DupBgScanStatus {
  id: string | null;
  status: 'idle' | 'running' | 'completed' | 'cancelled' | 'failed' | 'interrupted';
  scope_label: string;
  target_path: string | null;
  vault_subpath: string | null;
  recursive: boolean;
  detect_clips: boolean;
  sensitivity: 'strict' | 'balanced' | 'broad';
  phase: string;
  current_file: string;
  processed: number;
  total: number;
  percent: number;
  cache_hits: number;
  computed: number;
  groups_found: number;
  clip_groups_found: number;
  started_at: number | null;
  updated_at: number | null;
  finished_at: number | null;
  eta_seconds: number | null;
  error: string | null;
  result: DuplicatesReport | null;
}

export interface FilesNavTarget {
  path: string;
  highlight?: string;
  autoOpenMedia?: string | null;
  ts: number;
}

export interface VaultNavTarget {
  mode: 'open' | 'encrypted';
  path?: string;
  highlight?: string;
  autoOpenMedia?: string | null;
  ts: number;
}

export interface FtpConfig {
  installed: boolean;
  configured: boolean;
  service_id: string | null;
  service_name: string;
  running: boolean;
  status: ServiceStatus;
  pid: number | null;
  memory_mb: number;
  port: number;
  username: string;
  directory: string;
  write_enabled: boolean;
  autostart: boolean;
  has_password: boolean;
  host: string;
  url: string;
  is_sensitive_root?: boolean;
  default_safe_dir?: string;
}

export interface FtpConfigUpdate {
  port: number;
  username: string;
  password?: string;
  directory: string;
  write_enabled: boolean;
  autostart: boolean;
  enabled?: boolean | null;
  confirm_password?: string;
}
