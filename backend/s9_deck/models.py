from typing import Any, Dict, List, Optional
from pydantic import BaseModel, Field, validator

from .config import is_safe_slug


class ServiceBase(BaseModel):
    name: str = Field(..., min_length=1, max_length=80)
    description: Optional[str] = Field(default=None, max_length=240)
    command: List[str] = Field(..., min_items=1)
    match_pattern: str = Field(..., min_length=1, max_length=120)
    match_mode: str = Field(default="cmdline")
    port: Optional[int] = Field(default=None, ge=1, le=65535)
    url_path: Optional[str] = Field(default="/", max_length=200)
    protocol: str = Field(default="http")
    autostart: bool = Field(default=False)
    category: str = Field(default="custom", max_length=40)
    has_secrets: bool = Field(default=False)
    working_dir: Optional[str] = Field(default=None, max_length=300)

    @validator("match_mode")
    def validate_match_mode(cls, v: str) -> str:
        if v not in ("exact", "cmdline"):
            raise ValueError("match_mode deve ser 'exact' ou 'cmdline'")
        return v

    @validator("protocol")
    def validate_protocol(cls, v: str) -> str:
        if v not in ("http", "https", "ftp", "ssh", "tcp"):
            raise ValueError("protocol inválido")
        return v


class ServiceCreate(ServiceBase):
    id: str = Field(..., min_length=1, max_length=64)

    @validator("id")
    def validate_id(cls, v: str) -> str:
        slug = v.strip().lower()
        if not is_safe_slug(slug):
            raise ValueError("id deve conter apenas letras, números, '-' ou '_'")
        return slug


class ServiceUpdate(BaseModel):
    name: Optional[str] = Field(default=None, min_length=1, max_length=80)
    description: Optional[str] = Field(default=None, max_length=240)
    command: Optional[List[str]] = Field(default=None, min_items=1)
    match_pattern: Optional[str] = Field(default=None, min_length=1, max_length=120)
    match_mode: Optional[str] = Field(default=None)
    port: Optional[int] = Field(default=None, ge=1, le=65535)
    url_path: Optional[str] = Field(default=None, max_length=200)
    protocol: Optional[str] = Field(default=None)
    autostart: Optional[bool] = Field(default=None)
    category: Optional[str] = Field(default=None, max_length=40)
    has_secrets: Optional[bool] = Field(default=None)
    working_dir: Optional[str] = Field(default=None, max_length=300)

    @validator("match_mode")
    def validate_match_mode(cls, v: Optional[str]) -> Optional[str]:
        if v is not None and v not in ("exact", "cmdline"):
            raise ValueError("match_mode deve ser 'exact' ou 'cmdline'")
        return v

    @validator("protocol")
    def validate_protocol(cls, v: Optional[str]) -> Optional[str]:
        if v is not None and v not in ("http", "https", "ftp", "ssh", "tcp"):
            raise ValueError("protocol inválido")
        return v


class AutostartPatch(BaseModel):
    autostart: bool


class ServiceRuntime(BaseModel):
    id: str
    name: str
    description: Optional[str] = None
    command: List[str]
    match_pattern: str
    match_mode: str
    port: Optional[int] = None
    url_path: Optional[str] = None
    protocol: str
    autostart: bool
    protected: bool = False
    category: str = "custom"
    has_secrets: bool = False
    working_dir: Optional[str] = None
    status: str  # running | starting | stopped | error
    port_open: bool = False
    pid: Optional[int] = None
    pids: List[int] = []
    memory_mb: float = 0.0
    uptime_seconds: Optional[int] = None
    url: Optional[str] = None
    internal_tab: Optional[str] = None
    executable_exists: bool = True
    last_error: Optional[str] = None


class LoginRequest(BaseModel):
    username: str = Field(..., min_length=1, max_length=64)
    password: str = Field(..., min_length=1, max_length=128)


class SetupRequest(BaseModel):
    username: str = Field(..., min_length=2, max_length=32)
    password: str = Field(..., min_length=4, max_length=128)
    setup_code: Optional[str] = Field(default=None, max_length=64)


class ChangePasswordRequest(BaseModel):
    current_password: str = Field(..., min_length=1, max_length=128)
    new_username: Optional[str] = Field(default=None, max_length=32)
    new_password: Optional[str] = Field(default=None, max_length=128)


class AuthStatusResponse(BaseModel):
    configured: bool
    authenticated: bool
    username: Optional[str] = None
    role: Optional[str] = None
    permissions: Optional[Dict[str, Any]] = None
    setup_code_required: bool = False


class UserPermissionsModel(BaseModel):
    dashboard: bool = True
    services: bool = False
    cinema: bool = True
    downloader: bool = False
    torrents: bool = False
    files: bool = True
    files_scope: str = "media"
    files_root: Optional[str] = Field(default=None, max_length=500)
    terminal: bool = False
    logs: bool = False
    vault: bool = False
    system: bool = False
    advanced_settings: bool = False

    @validator("files_scope")
    def validate_scope(cls, v: str) -> str:
        if v in ("full", "media", "custom"):
            return v
        return "media"


class UserCreateRequest(BaseModel):
    username: str = Field(..., min_length=2, max_length=32)
    password: str = Field(..., min_length=4, max_length=128)
    role: str = Field(default="user")
    permissions: Optional[UserPermissionsModel] = None
    create_files_root: bool = Field(default=False)
    scaffold_user_dirs: bool = Field(default=False)


class UserUpdateRequest(BaseModel):
    role: Optional[str] = None
    password: Optional[str] = Field(default=None, max_length=128)
    permissions: Optional[UserPermissionsModel] = None
    create_files_root: bool = Field(default=False)
    scaffold_user_dirs: bool = Field(default=False)


class FileContentUpdate(BaseModel):
    path: str = Field(..., min_length=1)
    content: str


class MkdirRequest(BaseModel):
    path: str = Field(..., min_length=1)
    name: str = Field(..., min_length=1, max_length=255)


class MoveRequest(BaseModel):
    source: str = Field(..., min_length=1)
    destination: str = Field(..., min_length=1)


class BatchPathsRequest(BaseModel):
    paths: List[str] = Field(..., min_items=1, max_items=200)
    permanent: bool = False


class BatchMoveRequest(BaseModel):
    sources: List[str] = Field(..., min_items=1, max_items=200)
    destination: str = Field(..., min_length=1)


class VaultBatchMoveRequest(BaseModel):
    sources: List[str] = Field(..., min_items=1, max_items=200)
    destination: str = Field(default="")


class VaultBatchTransferRequest(BaseModel):
    sources: List[str] = Field(..., min_items=1, max_items=200)
    dest_dir: str = Field(default="")
    delete_original: bool = Field(default=True)


class DownloadProbeRequest(BaseModel):
    url: str = Field(..., min_length=4, max_length=2048)
    allow_playlist: bool = Field(default=False)


class DownloadImageProbeRequest(BaseModel):
    url: str = Field(..., min_length=4, max_length=2048)


class DownloadImagesBatchRequest(BaseModel):
    source_url: str = Field(..., min_length=4, max_length=2048)
    images: List[str] = Field(..., min_items=1, max_items=150)
    referer: Optional[str] = Field(default=None, max_length=2048)
    subfolder: str = Field(default="", max_length=120)
    title: Optional[str] = Field(default=None, max_length=240)
    destination: Optional[str] = Field(default=None, max_length=500)
    vault_mode: str = Field(default="none")
    vault_subpath: str = Field(default="", max_length=500)
    vault_auto_encrypt: bool = Field(default=False)

    @validator("vault_mode")
    def validate_vault_mode(cls, v: str) -> str:
        val = (v or "none").strip().lower()
        if val not in ("none", "open", "encrypted"):
            raise ValueError("vault_mode deve ser 'none', 'open' ou 'encrypted'")
        return val


class DownloadJobCreate(BaseModel):
    url: str = Field(..., min_length=4, max_length=2048)
    source_url: Optional[str] = Field(default=None, max_length=2048)
    auto_scrape_fallback: bool = Field(default=True)
    quality: str = Field(default="best")
    resolution: Optional[str] = Field(default=None, max_length=64)
    destination: Optional[str] = Field(default=None, max_length=500)
    allow_playlist: bool = Field(default=False)
    subtitles: bool = Field(default=False)
    engine: str = Field(default="yt-dlp")
    title: Optional[str] = Field(default=None, max_length=240)
    thumbnail: Optional[str] = Field(default=None, max_length=1024)
    extractor: Optional[str] = Field(default=None, max_length=80)
    referer: Optional[str] = Field(default=None, max_length=1024)
    vault_mode: str = Field(default="none")
    vault_subpath: str = Field(default="", max_length=500)
    vault_auto_encrypt: bool = Field(default=False)

    @validator("vault_mode")
    def validate_vault_mode(cls, v: str) -> str:
        val = (v or "none").strip().lower()
        if val not in ("none", "open", "encrypted"):
            raise ValueError("vault_mode deve ser 'none', 'open' ou 'encrypted'")
        return val


class VaultSetupRequest(BaseModel):
    password: str = Field(..., min_length=4, max_length=128)
    auto_lock_minutes: int = Field(default=10, ge=1, le=240)


class VaultUnlockRequest(BaseModel):
    password: str = Field(..., min_length=1, max_length=128)


class VaultSettingsRequest(BaseModel):
    auto_lock_minutes: int = Field(..., ge=1, le=240)


class VaultChangePasswordRequest(BaseModel):
    current_password: str = Field(..., min_length=1, max_length=128)
    new_password: str = Field(..., min_length=4, max_length=128)


class VaultEncryptFromOpenRequest(BaseModel):
    path: str = Field(..., min_length=1)
    delete_original: bool = Field(default=True)


class VaultDecryptToOpenRequest(BaseModel):
    file_id: str = Field(..., min_length=1, max_length=80)
    delete_encrypted: bool = Field(default=False)
    dest_rel_dir: str = Field(default="", max_length=500)


class VaultRenameEncryptedRequest(BaseModel):
    name: str = Field(..., min_length=1, max_length=200)


class VaultImportFromServerRequest(BaseModel):
    source_path: str = Field(..., min_length=1, max_length=1000)
    target_mode: str = Field(default="open")
    dest_rel_dir: str = Field(default="", max_length=500)
    delete_original: bool = Field(default=True)

    @validator("target_mode")
    def validate_target_mode(cls, v: str) -> str:
        val = (v or "open").strip().lower()
        if val not in ("open", "encrypted"):
            raise ValueError("target_mode deve ser 'open' ou 'encrypted'")
        return val


class VaultBatchImportRequest(BaseModel):
    source_paths: List[str] = Field(..., min_items=1, max_items=200)
    target_mode: str = Field(default="open")
    dest_rel_dir: str = Field(default="", max_length=500)
    delete_original: bool = Field(default=True)

    @validator("target_mode")
    def validate_batch_target_mode(cls, v: str) -> str:
        val = (v or "open").strip().lower()
        if val not in ("open", "encrypted"):
            raise ValueError("target_mode deve ser 'open' ou 'encrypted'")
        return val


class VaultExportToServerRequest(BaseModel):
    source_mode: str = Field(...)
    source_id: str = Field(..., min_length=1, max_length=500)
    dest_dir: str = Field(..., min_length=1, max_length=1000)
    delete_vault_item: bool = Field(default=False)

    @validator("source_mode")
    def validate_source_mode(cls, v: str) -> str:
        val = (v or "").strip().lower()
        if val not in ("open", "encrypted"):
            raise ValueError("source_mode deve ser 'open' ou 'encrypted'")
        return val


class TorrentAddRequest(BaseModel):
    url: str = Field(..., min_length=4, max_length=4096)
    download_dir: Optional[str] = Field(default=None, max_length=500)
    to_vault: bool = Field(default=False)
    vault_subpath: str = Field(default="", max_length=500)
    auto_encrypt: bool = Field(default=False)


class TorrentActionRequest(BaseModel):
    action: str = Field(...)

    @validator("action")
    def validate_action(cls, v: str) -> str:
        if v not in ("start", "stop", "remove", "remove_data"):
            raise ValueError("action inválida")
        return v


class TorrentLimitsRequest(BaseModel):
    speed_limit_down: Optional[int] = Field(default=None, ge=0, le=1000000)
    speed_limit_down_enabled: Optional[bool] = None
    speed_limit_up: Optional[int] = Field(default=None, ge=0, le=1000000)
    speed_limit_up_enabled: Optional[bool] = None
    alt_speed_enabled: Optional[bool] = None
    download_queue_size: Optional[int] = Field(default=None, ge=1, le=50)
    download_queue_enabled: Optional[bool] = None


class TorrentSecurityRequest(BaseModel):
    auth_required: bool = False
    username: Optional[str] = Field(default=None, max_length=64)
    password: Optional[str] = Field(default=None, max_length=128)
    local_only: bool = False


class CachePrewarmRequest(BaseModel):
    source: str = Field(default="server")
    path: str = Field(default="", max_length=1000)
    recursive: bool = Field(default=True)
    generate_thumbs: bool = Field(default=True)
    generate_previews: bool = Field(default=True)


class MediaSettingsUpdate(BaseModel):
    frames_mode: Optional[str] = None
    min_frames: Optional[int] = Field(default=None, ge=4, le=48)
    max_frames: Optional[int] = Field(default=None, ge=4, le=48)
    fixed_frames: Optional[int] = Field(default=None, ge=4, le=48)
    frame_duration_ms: Optional[int] = Field(default=None, ge=0, le=1000)
    quality_preset: Optional[str] = None
    crossfade: Optional[bool] = None
    cache_max_mb: Optional[int] = Field(default=None, ge=20, le=500)
    auto_cache_on_open: Optional[bool] = None
    auto_cache_new_files: Optional[bool] = None
    auto_subtitles: Optional[bool] = None
    auto_subtitles_lang: Optional[str] = None
    vault_locked_storage_mode: Optional[str] = None
    grid_cols_mobile: Optional[str] = None
    grid_cols_desktop: Optional[str] = None
    move_case_insensitive_conflict: Optional[bool] = None
    dup_detect_clips: Optional[bool] = None
    dup_visual_sensitivity: Optional[str] = None
    dup_bg_scan_enabled: Optional[bool] = None
    trash_enabled: Optional[bool] = None
    trash_retention_days: Optional[int] = Field(default=None, ge=1, le=365)


class DupBgScanStartRequest(BaseModel):
    path: Optional[str] = Field(default=None, max_length=1000)
    vault_subpath: Optional[str] = Field(default=None, max_length=1000)
    recursive: bool = True
    exclude_dirs: Optional[List[str]] = None
    detect_clips: Optional[bool] = None
    sensitivity: Optional[str] = None
    force_refresh: bool = False


class MoveJobStartRequest(BaseModel):
    sources: List[str] = Field(..., min_items=1, max_items=2000)
    destination_dir: str = Field(default="", max_length=1000)
    policy: str = Field(default="review")

    @validator("policy")
    def validate_policy(cls, v: str) -> str:
        val = (v or "review").strip().lower()
        return val if val in ("review", "rename", "overwrite") else "review"


class WatchProgressUpdate(BaseModel):
    path: str = Field(..., min_length=1, max_length=1500)
    position: float = Field(default=0.0, ge=0.0)
    duration: float = Field(default=0.0, ge=0.0)
    watched: Optional[bool] = None


class MoveConflictResolveRequest(BaseModel):
    action: str = Field(..., min_length=1, max_length=32)
    conflict_ids: Optional[List[str]] = None

    @validator("action")
    def validate_action(cls, v: str) -> str:
        val = (v or "").strip().lower()
        allowed = {"replace", "rename", "keep_dest_delete_src", "ignore", "apply_recommended"}
        if val not in allowed:
            raise ValueError(f"Ação inválida: {val}")
        return val


class ArchiveExtractRequest(BaseModel):
    path: str = Field(..., min_length=1, max_length=1000)
    mode: str = Field(default="subfolder")
    password: Optional[str] = Field(default=None, max_length=256)

    @validator("mode")
    def validate_mode(cls, v: str) -> str:
        val = (v or "subfolder").strip().lower()
        return val if val in ("subfolder", "here") else "subfolder"


class ArchiveCompressRequest(BaseModel):
    paths: List[str] = Field(..., min_items=1, max_items=500)
    destination_dir: Optional[str] = Field(default=None, max_length=1000)
    name: str = Field(..., min_length=1, max_length=180)
    format: str = Field(default="zip")
    password: Optional[str] = Field(default=None, max_length=256)

    @validator("format")
    def validate_format(cls, v: str) -> str:
        val = (v or "zip").strip().lower()
        if val not in ("zip", "7z", "tar.gz", "rar"):
            raise ValueError("Formato inválido. Use zip, 7z, tar.gz ou rar.")
        return val


class BatchDownloadPrepareRequest(BaseModel):
    paths: List[str] = Field(..., min_items=1, max_items=500)
    name: Optional[str] = Field(default=None, max_length=180)


class SubtitleSearchRequest(BaseModel):
    path: str = Field(..., min_length=1, max_length=1000)
    lang: str = Field(default="pob")


class SubtitleDownloadRequest(BaseModel):
    path: str = Field(..., min_length=1, max_length=1000)
    download_url: str = Field(..., min_length=10, max_length=1024)
    lang_tag: str = Field(default="pt-BR", max_length=16)


class UpscaleEnqueueRequest(BaseModel):
    path: str = Field(..., min_length=1, max_length=1000)
    target: str = Field(default="1080p")
    profile: str = Field(default="cinema")
    codec: str = Field(default="h264")
    output_mode: str = Field(default="alongside")
    execution_target: str = Field(default="auto")
    ai_model: str = Field(default="auto", max_length=32)
    segment_start: Optional[float] = Field(default=None, ge=0.0)
    segment_end: Optional[float] = Field(default=None, gt=0.0)
    segment_mode: str = Field(default="merged")

    @validator("segment_mode")
    def validate_segment_mode(cls, v: str) -> str:
        val = (v or "merged").strip().lower()
        if val not in ("merged", "clip"):
            raise ValueError("segment_mode deve ser 'merged' ou 'clip'")
        return val

    @validator("target")
    def validate_target(cls, v: str) -> str:
        val = (v or "1080p").strip().lower()
        if val not in ("1080p", "1440p", "4k"):
            raise ValueError("target deve ser '1080p', '1440p' ou '4k'")
        return val

    @validator("profile")
    def validate_profile(cls, v: str) -> str:
        val = (v or "cinema").strip().lower()
        if val not in ("restore", "fast", "cinema", "detail", "ai"):
            raise ValueError("profile deve ser 'restore', 'fast', 'cinema', 'detail' ou 'ai'")
        return val

    @validator("codec")
    def validate_codec(cls, v: str) -> str:
        val = (v or "h264").strip().lower()
        if val not in ("h264", "hevc"):
            raise ValueError("codec deve ser 'h264' ou 'hevc'")
        return val

    @validator("output_mode")
    def validate_output_mode(cls, v: str) -> str:
        val = (v or "alongside").strip().lower()
        if val not in ("alongside", "subfolder"):
            raise ValueError("output_mode deve ser 'alongside' ou 'subfolder'")
        return val

    @validator("execution_target")
    def validate_execution_target(cls, v: str) -> str:
        val = (v or "auto").strip().lower()
        if val not in ("auto", "local", "remote"):
            raise ValueError("execution_target deve ser 'auto', 'local' ou 'remote'")
        return val


class UpscaleEstimateRequest(BaseModel):
    path: str = Field(..., min_length=1, max_length=1000)


class UpscalePreviewRequest(BaseModel):
    path: str = Field(..., min_length=1, max_length=1000)
    target: str = Field(default="1080p")
    profile: str = Field(default="cinema")
    codec: str = Field(default="h264")
    start_sec: Optional[float] = Field(default=None, ge=0.0)
    clip_seconds: Optional[float] = Field(default=None, ge=0.5, le=15.0)
    execution_target: str = Field(default="auto")
    ai_model: str = Field(default="auto", max_length=32)

    @validator("execution_target")
    def validate_preview_exec_target(cls, v: str) -> str:
        val = (v or "auto").strip().lower()
        if val not in ("auto", "local", "remote"):
            raise ValueError("execution_target deve ser 'auto', 'local' ou 'remote'")
        return val


class UpscalePreviewSaveRequest(BaseModel):
    output_mode: str = Field(default="alongside")


class UpscaleWatchFolderModel(BaseModel):
    id: Optional[str] = Field(default=None, max_length=32)
    path: str = Field(..., min_length=1, max_length=1000)
    target: str = Field(default="1080p")
    profile: str = Field(default="cinema")
    codec: str = Field(default="h264")
    recursive: bool = Field(default=True)
    enabled: bool = Field(default=True)
    output_mode: str = Field(default="alongside")


class UpscaleConfigUpdate(BaseModel):
    enabled: Optional[bool] = None
    threads: Optional[int] = Field(default=None, ge=1, le=6)
    max_temp_c: Optional[float] = Field(default=None, ge=38.0, le=55.0)
    copy_subtitles: Optional[bool] = None
    min_free_gb: Optional[float] = Field(default=None, ge=0.5, le=20.0)
    watch_folders: Optional[List[UpscaleWatchFolderModel]] = None


class ImageUpscaleEstimateRequest(BaseModel):
    path: str = Field(..., min_length=1, max_length=1000)


class ImageUpscalePreviewRequest(BaseModel):
    path: str = Field(..., min_length=1, max_length=1000)
    scale: int = Field(default=2)
    profile: str = Field(default="ai")
    fmt: str = Field(default="same")
    ai_model: str = Field(default="auto", max_length=32)
    execution_target: str = Field(default="auto")

    @validator("execution_target")
    def validate_img_exec_target(cls, v: str) -> str:
        val = (v or "auto").strip().lower()
        if val not in ("auto", "local", "remote"):
            raise ValueError("execution_target deve ser 'auto', 'local' ou 'remote'")
        return val

    @validator("scale")
    def validate_scale(cls, v: int) -> int:
        if v not in (2, 4):
            raise ValueError("scale deve ser 2 ou 4")
        return v

    @validator("profile")
    def validate_img_profile(cls, v: str) -> str:
        val = (v or "ai").strip().lower()
        if val not in ("ai", "photo", "fast"):
            raise ValueError("profile deve ser 'ai', 'photo' ou 'fast'")
        return val

    @validator("fmt")
    def validate_img_fmt(cls, v: str) -> str:
        val = (v or "same").strip().lower()
        if val not in ("same", "jpg", "png", "webp"):
            raise ValueError("fmt deve ser 'same', 'jpg', 'png' ou 'webp'")
        return val


class ImageUpscaleApplyRequest(ImageUpscalePreviewRequest):
    output_mode: str = Field(default="alongside")
    preview_id: Optional[str] = Field(default=None, max_length=32)

    @validator("output_mode")
    def validate_img_output_mode(cls, v: str) -> str:
        val = (v or "alongside").strip().lower()
        if val not in ("alongside", "subfolder"):
            raise ValueError("output_mode deve ser 'alongside' ou 'subfolder'")
        return val


class UpscaleWorkerCreate(BaseModel):
    name: str = Field(..., min_length=1, max_length=60)
    allow_vault: bool = Field(default=True)


class UpscaleWorkerUpdate(BaseModel):
    name: Optional[str] = Field(default=None, min_length=1, max_length=60)
    allow_vault: Optional[bool] = None
    enabled: Optional[bool] = None


class UpscaleWorkerHeartbeat(BaseModel):
    hostname: str = Field(default="", max_length=120)
    os_name: str = Field(default="", max_length=120)
    cpu_name: str = Field(default="", max_length=160)
    gpu_name: str = Field(default="", max_length=160)
    ai_available: bool = Field(default=False)
    ai_backend: str = Field(default="", max_length=80)
    hw_encoders: List[str] = Field(default_factory=list)
    ai_in_pxs: float = Field(default=0.0, ge=0.0, le=50_000_000.0)
    dsp_out_pxs_h264: float = Field(default=0.0, ge=0.0, le=2_000_000_000.0)
    dsp_out_pxs_hevc: float = Field(default=0.0, ge=0.0, le=2_000_000_000.0)
    busy_job_id: Optional[str] = Field(default=None, max_length=32)


class UpscaleWorkerProgress(BaseModel):
    progress_pct: float = Field(default=0.0, ge=0.0, le=100.0)
    fps: float = Field(default=0.0, ge=0.0, le=10000.0)
    speed: str = Field(default="", max_length=32)
    eta_seconds: Optional[int] = Field(default=None, ge=0)


class UpscaleWorkerFail(BaseModel):
    error: str = Field(default="", max_length=500)
    cancelled: bool = Field(default=False)


class FtpConfigUpdate(BaseModel):
    port: int = Field(..., ge=1024, le=65535)
    username: str = Field(..., min_length=1, max_length=64)
    password: Optional[str] = Field(default=None, max_length=128)
    directory: str = Field(default="/", min_length=1, max_length=512)
    write_enabled: bool = Field(default=True)
    autostart: bool = Field(default=False)
    enabled: Optional[bool] = Field(default=None)
    confirm_password: Optional[str] = Field(default=None, max_length=128)

    @validator("username")
    def validate_ftp_username(cls, v: str) -> str:
        val = (v or "").strip()
        if not val:
            raise ValueError("Informe um usuário FTP válido.")
        if any(c.isspace() or c in (":", "/", "\\", "\x00") or ord(c) < 32 for c in val):
            raise ValueError("Usuário FTP não pode conter espaços, '/', ':', '\\' ou caracteres de controle.")
        return val

    @validator("password")
    def validate_ftp_password(cls, v: Optional[str]) -> Optional[str]:
        if v is None or v == "":
            return None
        if any(c in ("\x00", "\n", "\r") for c in v):
            raise ValueError("Senha FTP contém caracteres inválidos.")
        if len(v) < 4:
            raise ValueError("Senha FTP deve ter pelo menos 4 caracteres.")
        return v

    @validator("directory")
    def validate_ftp_directory(cls, v: str) -> str:
        val = (v or "").strip()
        if not val or "\x00" in val or "\n" in val or "\r" in val:
            raise ValueError("Diretório FTP inválido.")
        return val


class SuaMusicaSearchRequest(BaseModel):
    query: str = Field(..., min_length=2, max_length=160)
    limit: int = Field(default=8, ge=1, le=20)


class SuaMusicaApplyRequest(BaseModel):
    path: str = Field(..., min_length=1, max_length=1500)
    title: str = Field(default="", max_length=200)
    artist: str = Field(default="", max_length=200)
    album: str = Field(default="", max_length=200)
    genre: str = Field(default="", max_length=100)
    cover_url: str = Field(default="", max_length=1000)
    album_url: str = Field(default="", max_length=1000)
    save_folder_cover: bool = True
    write_id3: bool = True
    apply_folder: bool = False


class SuaMusicaBatchStartRequest(BaseModel):
    path: str = Field(..., min_length=1, max_length=1500)
    recursive: bool = True
    save_folder_cover: bool = True
    write_id3: bool = True
    overwrite_existing: bool = False
