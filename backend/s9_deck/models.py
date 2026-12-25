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


class UserUpdateRequest(BaseModel):
    role: Optional[str] = None
    password: Optional[str] = Field(default=None, max_length=128)
    permissions: Optional[UserPermissionsModel] = None
    create_files_root: bool = Field(default=False)


class FileContentUpdate(BaseModel):
    path: str = Field(..., min_length=1)
    content: str


class MkdirRequest(BaseModel):
    path: str = Field(..., min_length=1)
    name: str = Field(..., min_length=1, max_length=255)


class MoveRequest(BaseModel):
    source: str = Field(..., min_length=1)
    destination: str = Field(..., min_length=1)


class DownloadProbeRequest(BaseModel):
    url: str = Field(..., min_length=4, max_length=2048)
    allow_playlist: bool = Field(default=False)


class DownloadJobCreate(BaseModel):
    url: str = Field(..., min_length=4, max_length=2048)
    quality: str = Field(default="best")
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


class ArchiveExtractRequest(BaseModel):
    path: str = Field(..., min_length=1, max_length=1000)
    mode: str = Field(default="subfolder")
    password: Optional[str] = Field(default=None, max_length=256)

    @validator("mode")
    def validate_mode(cls, v: str) -> str:
        val = (v or "subfolder").strip().lower()
        return val if val in ("subfolder", "here") else "subfolder"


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


class UpscaleEstimateRequest(BaseModel):
    path: str = Field(..., min_length=1, max_length=1000)


class UpscalePreviewRequest(BaseModel):
    path: str = Field(..., min_length=1, max_length=1000)
    target: str = Field(default="1080p")
    profile: str = Field(default="cinema")
    codec: str = Field(default="h264")
    start_sec: Optional[float] = Field(default=None, ge=0.0)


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
