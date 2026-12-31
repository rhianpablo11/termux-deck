import json
import os
import re
import tempfile
import threading
from pathlib import Path
from typing import Any, Dict, List, Optional

DECK_DIR = Path(os.environ.get("S9_DECK_DIR", "~/.s9-deck")).expanduser()
SERVICES_FILE = DECK_DIR / "services.json"
SECRETS_FILE = DECK_DIR / "secrets.json"
AUTH_FILE = DECK_DIR / "auth.json"
MEDIA_SETTINGS_FILE = DECK_DIR / "media_settings.json"
LOGS_DIR = DECK_DIR / "logs"
BIN_DIR = DECK_DIR / "bin"

DEFAULT_MEDIA_SETTINGS: Dict[str, Any] = {
    "frames_mode": "auto",        # "auto" | "fixed"
    "min_frames": 8,              # 4..48
    "max_frames": 36,             # 4..48
    "fixed_frames": 20,           # 4..48
    "frame_duration_ms": 0,       # 0 = automático (280–420ms), ou 120..1000
    "quality_preset": "balanced", # "fast" | "balanced" | "high"
    "crossfade": True,
    "cache_max_mb": 100,          # 20..500
    "auto_cache_on_open": False,
    "auto_cache_new_files": False,
    "auto_subtitles": False,
    "auto_subtitles_lang": "pob",
    "vault_locked_storage_mode": "cache", # "cache" | "hidden"
    "grid_cols_mobile": "auto",           # "auto" | "1" | "2" | "3" | "4"
    "grid_cols_desktop": "auto",          # "auto" | "3" | "4" | "5" | "6"
    "move_case_insensitive_conflict": False,
    "dup_detect_clips": True,
    "dup_visual_sensitivity": "balanced", # "strict" | "balanced" | "broad"
    "dup_bg_scan_enabled": True,
    "trash_enabled": True,
    "trash_retention_days": 30,           # 1..365
}

_MEDIA_SETTINGS_LOCK = threading.Lock()
_MEDIA_SETTINGS_CACHE: Optional[Dict[str, Any]] = None

_ENV_VAR_RE = re.compile(r"\$\{([A-Za-z_][A-Za-z0-9_]*)\}")
_SAFE_SLUG_RE = re.compile(r"^[a-zA-Z0-9_-]{1,64}$")


def ensure_dirs() -> None:
    for d in (DECK_DIR, LOGS_DIR, BIN_DIR):
        d.mkdir(parents=True, exist_ok=True)
        try:
            os.chmod(d, 0o700)
        except OSError:
            pass


def is_safe_slug(value: str) -> bool:
    return bool(_SAFE_SLUG_RE.match(value))


def load_json(path: Path, default: Any) -> Any:
    if not path.exists():
        return default
    try:
        with path.open("r", encoding="utf-8") as fh:
            return json.load(fh)
    except (OSError, json.JSONDecodeError):
        return default


def save_json_atomic(path: Path, data: Any, mode: int = 0o600) -> None:
    ensure_dirs()
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp_name = tempfile.mkstemp(prefix=f".{path.name}.", dir=str(path.parent))
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as fh:
            json.dump(data, fh, indent=2, ensure_ascii=False)
            fh.write("\n")
            fh.flush()
            os.fsync(fh.fileno())
        os.chmod(tmp_name, mode)
        os.replace(tmp_name, path)
        os.chmod(path, mode)
    except Exception:
        if os.path.exists(tmp_name):
            try:
                os.unlink(tmp_name)
            except OSError:
                pass
        raise


def load_services() -> List[Dict[str, Any]]:
    data = load_json(SERVICES_FILE, [])
    return data if isinstance(data, list) else []


def save_services(services: List[Dict[str, Any]]) -> None:
    save_json_atomic(SERVICES_FILE, services, mode=0o600)


def load_secrets() -> Dict[str, str]:
    data = load_json(SECRETS_FILE, {})
    if not isinstance(data, dict):
        return {}
    return {str(k): str(v) for k, v in data.items()}


def save_secrets(secrets: Dict[str, str]) -> None:
    clean = {str(k): str(v) for k, v in secrets.items()}
    save_json_atomic(SECRETS_FILE, clean, mode=0o600)


def _clamp_int(val: Any, default: int, lo: int, hi: int) -> int:
    try:
        n = int(val)
    except (TypeError, ValueError):
        return default
    return max(lo, min(hi, n))


def normalize_media_settings(raw: Any) -> Dict[str, Any]:
    src = raw if isinstance(raw, dict) else {}
    mode = str(src.get("frames_mode", DEFAULT_MEDIA_SETTINGS["frames_mode"])).lower()
    if mode not in ("auto", "fixed"):
        mode = "auto"
    min_f = _clamp_int(src.get("min_frames"), DEFAULT_MEDIA_SETTINGS["min_frames"], 4, 48)
    max_f = _clamp_int(src.get("max_frames"), DEFAULT_MEDIA_SETTINGS["max_frames"], 4, 48)
    if max_f < min_f:
        max_f = min_f
    fixed_f = _clamp_int(src.get("fixed_frames"), DEFAULT_MEDIA_SETTINGS["fixed_frames"], 4, 48)
    dur_raw = _clamp_int(src.get("frame_duration_ms"), DEFAULT_MEDIA_SETTINGS["frame_duration_ms"], 0, 1000)
    dur_ms = 0 if dur_raw == 0 else max(120, min(1000, dur_raw))
    preset = str(src.get("quality_preset", DEFAULT_MEDIA_SETTINGS["quality_preset"])).lower()
    if preset not in ("fast", "balanced", "high"):
        preset = "balanced"
    crossfade = bool(src.get("crossfade", DEFAULT_MEDIA_SETTINGS["crossfade"]))
    cache_mb = _clamp_int(src.get("cache_max_mb"), DEFAULT_MEDIA_SETTINGS["cache_max_mb"], 20, 500)
    auto_open = bool(src.get("auto_cache_on_open", DEFAULT_MEDIA_SETTINGS["auto_cache_on_open"]))
    auto_new = bool(src.get("auto_cache_new_files", DEFAULT_MEDIA_SETTINGS["auto_cache_new_files"]))
    auto_subs = bool(src.get("auto_subtitles", DEFAULT_MEDIA_SETTINGS["auto_subtitles"]))
    sub_lang = str(src.get("auto_subtitles_lang", DEFAULT_MEDIA_SETTINGS["auto_subtitles_lang"])).lower()
    if sub_lang not in ("pob", "por", "eng", "spa"):
        sub_lang = "pob"
    v_mode = str(src.get("vault_locked_storage_mode", DEFAULT_MEDIA_SETTINGS["vault_locked_storage_mode"])).lower()
    if v_mode not in ("cache", "hidden"):
        v_mode = "cache"
    g_mob = str(src.get("grid_cols_mobile", DEFAULT_MEDIA_SETTINGS["grid_cols_mobile"])).lower()
    if g_mob not in ("auto", "1", "2", "3", "4"):
        g_mob = "auto"
    g_desk = str(src.get("grid_cols_desktop", DEFAULT_MEDIA_SETTINGS["grid_cols_desktop"])).lower()
    if g_desk not in ("auto", "3", "4", "5", "6"):
        g_desk = "auto"
    move_ci = bool(
        src.get(
            "move_case_insensitive_conflict",
            DEFAULT_MEDIA_SETTINGS["move_case_insensitive_conflict"],
        )
    )
    dup_clips = bool(src.get("dup_detect_clips", DEFAULT_MEDIA_SETTINGS["dup_detect_clips"]))
    dup_sens = str(
        src.get("dup_visual_sensitivity", DEFAULT_MEDIA_SETTINGS["dup_visual_sensitivity"])
    ).lower()
    if dup_sens not in ("strict", "balanced", "broad"):
        dup_sens = "balanced"
    dup_bg = bool(src.get("dup_bg_scan_enabled", DEFAULT_MEDIA_SETTINGS["dup_bg_scan_enabled"]))
    trash_en = bool(src.get("trash_enabled", DEFAULT_MEDIA_SETTINGS["trash_enabled"]))
    trash_days = _clamp_int(
        src.get("trash_retention_days"),
        DEFAULT_MEDIA_SETTINGS["trash_retention_days"],
        1,
        365,
    )
    return {
        "frames_mode": mode,
        "min_frames": min_f,
        "max_frames": max_f,
        "fixed_frames": fixed_f,
        "frame_duration_ms": dur_ms,
        "quality_preset": preset,
        "crossfade": crossfade,
        "cache_max_mb": cache_mb,
        "auto_cache_on_open": auto_open,
        "auto_cache_new_files": auto_new,
        "auto_subtitles": auto_subs,
        "auto_subtitles_lang": sub_lang,
        "vault_locked_storage_mode": v_mode,
        "grid_cols_mobile": g_mob,
        "grid_cols_desktop": g_desk,
        "move_case_insensitive_conflict": move_ci,
        "dup_detect_clips": dup_clips,
        "dup_visual_sensitivity": dup_sens,
        "dup_bg_scan_enabled": dup_bg,
        "trash_enabled": trash_en,
        "trash_retention_days": trash_days,
    }


def load_media_settings() -> Dict[str, Any]:
    global _MEDIA_SETTINGS_CACHE
    with _MEDIA_SETTINGS_LOCK:
        if _MEDIA_SETTINGS_CACHE is not None:
            return dict(_MEDIA_SETTINGS_CACHE)
        raw = load_json(MEDIA_SETTINGS_FILE, {})
        norm = normalize_media_settings(raw)
        _MEDIA_SETTINGS_CACHE = norm
        return dict(norm)


def save_media_settings(data: Dict[str, Any]) -> Dict[str, Any]:
    global _MEDIA_SETTINGS_CACHE
    with _MEDIA_SETTINGS_LOCK:
        current = _MEDIA_SETTINGS_CACHE or normalize_media_settings(load_json(MEDIA_SETTINGS_FILE, {}))
        merged = dict(current)
        for k, v in (data or {}).items():
            if v is not None and k in DEFAULT_MEDIA_SETTINGS:
                merged[k] = v
        norm = normalize_media_settings(merged)
        save_json_atomic(MEDIA_SETTINGS_FILE, norm, mode=0o600)
        _MEDIA_SETTINGS_CACHE = norm
        return dict(norm)


def resolve_command(command: List[str], secrets: Dict[str, str]) -> List[str]:
    """Substitui placeholders ${KEY} pelos valores reais apenas no momento do spawn."""
    resolved: List[str] = []
    for part in command:
        def _repl(match: re.Match) -> str:
            key = match.group(1)
            return secrets.get(key, match.group(0))

        resolved.append(_ENV_VAR_RE.sub(_repl, part))
    return resolved


def sanitize_command(command: List[str]) -> List[str]:
    """Oculta senhas literais em flags como -P / --password nas respostas da API."""
    sanitized: List[str] = []
    redact_next = False
    secret_flags = {"-P", "--password", "--pass", "--token", "--secret", "--rpc-password"}
    for part in command:
        if redact_next:
            if _ENV_VAR_RE.fullmatch(part):
                sanitized.append(part)
            else:
                sanitized.append("***")
            redact_next = False
            continue
        sanitized.append(part)
        if part in secret_flags:
            redact_next = True
        elif "=" in part:
            flag, val = part.split("=", 1)
            if flag in secret_flags and not _ENV_VAR_RE.fullmatch(val):
                sanitized[-1] = f"{flag}=***"
    return sanitized


def find_frontend_dist() -> Path:
    env_dist = os.environ.get("S9_DECK_FRONTEND_DIST")
    if env_dist:
        return Path(env_dist).expanduser()
    candidates = [
        DECK_DIR / "app" / "frontend" / "dist",
        Path(__file__).resolve().parents[2] / "frontend" / "dist",
    ]
    for c in candidates:
        if c.is_dir():
            return c
    return candidates[0]
