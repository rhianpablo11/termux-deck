import logging
logger = logging.getLogger(__name__)
import hashlib
import io
import json
import math
import mimetypes
import os
import re
import shutil
import stat
import subprocess
import tempfile
import threading
import time
from collections import deque
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Dict, Iterator, List, Optional, Tuple

from fastapi import HTTPException, Request
from fastapi.responses import StreamingResponse

from .config import AUTH_FILE, DECK_DIR, SECRETS_FILE, load_json, load_media_settings, save_json_atomic
from .archives import is_archive_name

HOME_DIR = Path.home().resolve()
MEDIA_ROOT = (HOME_DIR / "Downloads" / "media").resolve()
VAULT_DIR = (DECK_DIR / "vault").resolve()
THUMB_CACHE_DIR = (DECK_DIR / "cache" / "thumbs").resolve()
_DURATION_CACHE_FILE = (DECK_DIR / "cache" / "video_durations.json").resolve()
_DURATION_CACHE_LOCK = threading.Lock()
_DURATION_CACHE: Optional[Dict[str, float]] = None
_DURATION_CACHE_MAX = 4000


def _duration_cache_key(full_path: Path, st: os.stat_result) -> str:
    raw = f"{full_path}:{st.st_mtime_ns}:{st.st_size}".encode("utf-8", errors="ignore")
    return hashlib.sha1(raw).hexdigest()[:20]


def _load_duration_cache_unlocked() -> Dict[str, float]:
    global _DURATION_CACHE
    if _DURATION_CACHE is None:
        raw = load_json(_DURATION_CACHE_FILE, {})
        if isinstance(raw, dict):
            _DURATION_CACHE = {
                str(k): float(v) for k, v in raw.items() if isinstance(v, (int, float))
            }
        else:
            _DURATION_CACHE = {}
    return _DURATION_CACHE


def _fast_probe_video_duration(target: Path) -> float:
    if not shutil.which("ffprobe"):
        return 0.0
    try:
        res = subprocess.run(
            [
                "ffprobe",
                "-v",
                "error",
                "-analyzeduration",
                "0",
                "-probesize",
                "65536",
                "-show_entries",
                "format=duration",
                "-of",
                "default=noprint_wrappers=1:nokey=1",
                str(target),
            ],
            capture_output=True,
            text=True,
            timeout=2.5,
            check=False,
        )
        if res.returncode == 0 and res.stdout.strip():
            val = float(res.stdout.strip())
            return val if val > 0 else 0.0
    except Exception as _exc:
        logger.debug("Ignored exception in %s: %s", __name__, _exc)
    return 0.0


def populate_video_durations(
    pairs: List[Tuple[Path, os.stat_result, Dict[str, Any]]],
    max_probe: int = 24,
) -> None:
    if not pairs:
        return
    to_probe: List[Tuple[str, Path, Dict[str, Any]]] = []
    with _DURATION_CACHE_LOCK:
        cache = _load_duration_cache_unlocked()
        for full_path, st, entry in pairs:
            if not entry.get("is_video"):
                continue
            key = _duration_cache_key(full_path, st)
            if key in cache:
                val = cache[key]
                entry["duration"] = round(val, 1) if val > 0 else None
            elif len(to_probe) < max_probe:
                to_probe.append((key, full_path, entry))

    if not to_probe:
        return

    deadline = time.monotonic() + 2.5
    results: List[Tuple[str, float, Dict[str, Any]]] = []
    with ThreadPoolExecutor(max_workers=min(4, len(to_probe))) as pool:
        futs = [(key, entry, pool.submit(_fast_probe_video_duration, fp)) for key, fp, entry in to_probe]
        for key, entry, fut in futs:
            rem = deadline - time.monotonic()
            if rem <= 0:
                break
            try:
                dur = float(fut.result(timeout=rem))
                results.append((key, dur if dur > 0 else 0.0, entry))
            except Exception:
                continue

    if not results:
        return
    with _DURATION_CACHE_LOCK:
        cache = _load_duration_cache_unlocked()
        for key, dur, entry in results:
            cache[key] = dur
            entry["duration"] = round(dur, 1) if dur > 0 else None
        if len(cache) > _DURATION_CACHE_MAX:
            overflow = len(cache) - _DURATION_CACHE_MAX
            for old_k in list(cache.keys())[:overflow]:
                cache.pop(old_k, None)
        try:
            _DURATION_CACHE_FILE.parent.mkdir(parents=True, exist_ok=True)
            save_json_atomic(_DURATION_CACHE_FILE, cache, mode=0o600)
        except Exception as _exc:
            logger.debug("Ignored exception in %s: %s", __name__, _exc)
_THUMB_MAX_CACHE_BYTES = 100 * 1024 * 1024  # 100 MB default
_PREVIEW_PRESETS: Dict[str, Tuple[int, int, int, int]] = {
    # preset: (tile_w, tile_h, webp_quality, webp_compression_level)
    "fast": (160, 120, 58, 0),
    "balanced": (200, 150, 65, 1),
    "high": (240, 180, 74, 1),
}


def _get_cache_max_bytes() -> int:
    try:
        mb = int(load_media_settings().get("cache_max_mb", 100))
        return max(20, min(500, mb)) * 1024 * 1024
    except Exception:
        return _THUMB_MAX_CACHE_BYTES


_IMG_THUMB_SEM = threading.Semaphore(3)
_VID_THUMB_SEM = threading.Semaphore(2)
_PREVIEW_SEM = threading.Semaphore(1)
_TRANSCODE_SEM = threading.Semaphore(1)
_TRANSCODE_LOCK = threading.Lock()
_ACTIVE_TRANSCODE_PROC: Optional[subprocess.Popen] = None
MAX_EDIT_BYTES = 1 * 1024 * 1024  # 1 MB


@dataclass(frozen=True)
class PreviewSprite:
    path: Path
    frames: int
    cols: int
    rows: int
    media_type: str
    vr_cropped: bool = False


_PREVIEW_INDEX_LOCK = threading.Lock()
_PREVIEW_CACHE_INDEX: Dict[str, PreviewSprite] = {}
_VR_PROJ_CACHE_LOCK = threading.Lock()
_VR_PROJ_CACHE: Dict[str, Optional[str]] = {}
_VR_PROJ_CACHE_MAX = 1024
_HAS_LIBWEBP: Optional[bool] = None


def _has_libwebp() -> bool:
    global _HAS_LIBWEBP
    if _HAS_LIBWEBP is not None:
        return _HAS_LIBWEBP
    if not shutil.which("ffmpeg"):
        _HAS_LIBWEBP = False
        return False
    try:
        res = subprocess.run(
            ["ffmpeg", "-hide_banner", "-encoders"],
            capture_output=True,
            text=True,
            timeout=4.0,
            check=False,
        )
        _HAS_LIBWEBP = res.returncode == 0 and "libwebp" in (res.stdout or "")
    except Exception:
        _HAS_LIBWEBP = False
    return _HAS_LIBWEBP

PROTECTED_ROOTS = {
    "/",
    "/data",
    "/data/data",
    "/data/data/com.termux",
    "/data/data/com.termux/files",
    str(HOME_DIR),
    "/storage",
    "/storage/emulated",
    "/storage/emulated/0",
}

FORBIDDEN_FILES = {
    str(SECRETS_FILE.resolve()),
    str(AUTH_FILE.resolve()),
}

FORBIDDEN_DIRS = {
    str(VAULT_DIR),
    str(DECK_DIR.resolve()),
}

_SUGGEST_BLOCKED_DIRS = (
    str(VAULT_DIR),
    str(DECK_DIR.resolve()),
    "/proc",
    "/sys",
    "/dev",
)

_TEXT_EXTS = {
    ".txt", ".md", ".json", ".yaml", ".yml", ".toml", ".ini", ".cfg", ".conf",
    ".sh", ".py", ".js", ".ts", ".tsx", ".jsx", ".css", ".html", ".xml", ".svg",
    ".log", ".srt", ".vtt", ".ass", ".sub", ".env", ".gitignore", ".bashrc",
    ".profile", ".csv", ".sql", ".properties", ".nfo",
}
_IMAGE_EXTS = {".png", ".jpg", ".jpeg", ".gif", ".webp", ".bmp", ".svg", ".ico"}
_VIDEO_EXTS = {".mp4", ".webm", ".m4v", ".mov", ".mkv", ".ogv", ".avi"}
_AUDIO_EXTS = {".mp3", ".wav", ".ogg", ".flac", ".m4a", ".aac", ".opus"}

_MIME_OVERRIDES = {
    ".mp4": "video/mp4",
    ".m4v": "video/mp4",
    ".webm": "video/webm",
    ".mov": "video/quicktime",
    ".mkv": "video/x-matroska",
    ".ogv": "video/ogg",
    ".avi": "video/x-msvideo",
    ".mp3": "audio/mpeg",
    ".m4a": "audio/mp4",
    ".flac": "audio/flac",
    ".ogg": "audio/ogg",
    ".opus": "audio/opus",
    ".wav": "audio/wav",
    ".aac": "audio/aac",
    ".webp": "image/webp",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".png": "image/png",
    ".gif": "image/gif",
    ".svg": "image/svg+xml",
}


def guess_media_type(path: Path) -> str:
    ext = path.suffix.lower()
    if ext in _MIME_OVERRIDES:
        return _MIME_OVERRIDES[ext]
    mime, _ = mimetypes.guess_type(path.name)
    return mime or "application/octet-stream"


def _is_inside(child: Path, parent: Path) -> bool:
    try:
        child.resolve().relative_to(parent.resolve())
        return True
    except ValueError:
        return False


def _is_forbidden(path: Path) -> bool:
    try:
        rp = path.resolve()
        s = str(rp)
    except OSError:
        s = str(path)
        rp = path
    if s in FORBIDDEN_FILES:
        return True
    for fd in FORBIDDEN_DIRS:
        if s == fd or _is_inside(rp, Path(fd)):
            return True
    return False


def _is_protected_root(path: Path) -> bool:
    try:
        return str(path.resolve()) in PROTECTED_ROOTS
    except OSError:
        return str(path) in PROTECTED_ROOTS


def _effective_root(scope: str = "full", custom_root: Optional[str] = None) -> Optional[Path]:
    if scope == "full":
        return None
    if scope == "media":
        MEDIA_ROOT.mkdir(parents=True, exist_ok=True)
        return MEDIA_ROOT
    if scope == "custom":
        if not custom_root or not str(custom_root).strip():
            raise HTTPException(status_code=403, detail="Pasta dedicada não configurada para este usuário.")
        root = Path(str(custom_root).strip()).expanduser().resolve()
        if _is_forbidden(root):
            raise HTTPException(status_code=403, detail="Pasta dedicada aponta para área protegida.")
        if not root.exists():
            raise HTTPException(status_code=404, detail=f"Pasta dedicada não encontrada: {root}")
        return root
    MEDIA_ROOT.mkdir(parents=True, exist_ok=True)
    return MEDIA_ROOT


_NON_ADMIN_FORBIDDEN_DIRS = {
    (HOME_DIR / ".ssh").resolve(),
    (HOME_DIR / ".termux" / "boot").resolve(),
}

_NON_ADMIN_FORBIDDEN_FILES = {
    (HOME_DIR / ".bashrc").resolve(),
    (HOME_DIR / ".bash_profile").resolve(),
    (HOME_DIR / ".profile").resolve(),
    (HOME_DIR / ".zshrc").resolve(),
    (HOME_DIR / ".zprofile").resolve(),
}


def _is_forbidden_for_user(path: Path, is_admin: bool = True) -> bool:
    if _is_forbidden(path):
        return True
    if is_admin:
        return False
    try:
        rp = path.resolve()
    except OSError:
        rp = path
    if rp in _NON_ADMIN_FORBIDDEN_FILES:
        return True
    for fd in _NON_ADMIN_FORBIDDEN_DIRS:
        if rp == fd or _is_inside(rp, fd):
            return True
    return False


def _resolve_path(
    path_str: Optional[str],
    scope: str = "full",
    custom_root: Optional[str] = None,
    is_admin: bool = True,
) -> Path:
    root = _effective_root(scope, custom_root)
    default_root = root if root is not None else HOME_DIR
    if not path_str or not path_str.strip():
        target = default_root
    else:
        raw = path_str.strip()
        if raw == "~":
            target = HOME_DIR
        elif raw.startswith("~/"):
            target = (HOME_DIR / raw[2:]).resolve()
        else:
            target = Path(raw).resolve()

    if _is_forbidden_for_user(target, is_admin=is_admin):
        raise HTTPException(status_code=403, detail="Acesso a este caminho é bloqueado.")
    if root is not None and not _is_inside(target, root):
        raise HTTPException(status_code=403, detail="Acesso restrito à sua pasta autorizada.")
    return target


def _validate_single_name(name: str) -> str:
    clean = (name or "").strip()
    if not clean or clean in (".", "..") or "/" in clean or "\\" in clean or "\x00" in clean:
        raise HTTPException(status_code=400, detail="Nome de arquivo ou pasta inválido.")
    return clean


def _mode_to_rwx(mode: int) -> str:
    return stat.filemode(mode)[1:]


def _first_existing(*paths: Path) -> Optional[str]:
    for p in paths:
        if p.is_dir():
            return str(p)
    return None


def get_bookmarks(
    scope: str = "full", custom_root: Optional[str] = None
) -> List[Dict[str, str]]:
    if scope == "custom":
        root = _effective_root(scope, custom_root)
        assert root is not None
        out = [{"label": root.name or "Minha Pasta", "path": str(root)}]
        try:
            subdirs = sorted(
                (p for p in root.iterdir() if p.is_dir() and not p.name.startswith(".") and not _is_forbidden(p)),
                key=lambda x: x.name.lower(),
            )
            for sd in subdirs[:4]:
                out.append({"label": sd.name, "path": str(sd)})
        except OSError:
            pass
        return out
    if scope == "media":
        candidates = [
            ("Mídia", _first_existing(MEDIA_ROOT)),
            ("Filmes", _first_existing(MEDIA_ROOT / "Filmes", MEDIA_ROOT / "filmes")),
            ("Séries", _first_existing(MEDIA_ROOT / "Series", MEDIA_ROOT / "series")),
            ("Músicas", _first_existing(MEDIA_ROOT / "musicas", MEDIA_ROOT / "Musicas")),
        ]
    else:
        candidates = [
            ("Home", _first_existing(HOME_DIR)),
            ("Mídia", _first_existing(MEDIA_ROOT)),
            ("Filmes", _first_existing(MEDIA_ROOT / "Filmes", MEDIA_ROOT / "filmes")),
            ("Séries", _first_existing(MEDIA_ROOT / "Series", MEDIA_ROOT / "series")),
            ("Músicas", _first_existing(MEDIA_ROOT / "musicas", MEDIA_ROOT / "Musicas")),
            ("Downloads", _first_existing(HOME_DIR / "Downloads")),
            ("Android", _first_existing(Path("/storage/emulated/0"))),
        ]
    return [{"label": label, "path": p} for label, p in candidates if p]


def build_entry_dict(full_path: Path, name: str, st: os.stat_result, is_symlink: bool, is_dir: bool) -> Dict[str, Any]:
    size = 0 if is_dir else st.st_size
    modified = int(st.st_mtime)
    perms = _mode_to_rwx(st.st_mode)
    ext = Path(name).suffix.lower()
    mime = _MIME_OVERRIDES.get(ext) or mimetypes.guess_type(name)[0]
    is_image = (not is_dir) and (ext in _IMAGE_EXTS or (mime or "").startswith("image/"))
    is_video = (not is_dir) and (ext in _VIDEO_EXTS or (mime or "").startswith("video/"))
    is_audio = (not is_dir) and (ext in _AUDIO_EXTS or (mime or "").startswith("audio/"))
    editable = (
        (not is_dir)
        and size <= MAX_EDIT_BYTES
        and (
            ext in _TEXT_EXTS
            or (mime or "").startswith("text/")
            or name.startswith(".")
            or name in ("Dockerfile", "Makefile", "README", "LICENSE")
        )
    )
    return {
        "name": name,
        "path": str(full_path),
        "is_dir": is_dir,
        "is_symlink": is_symlink,
        "size": size,
        "modified": modified,
        "permissions": perms,
        "mime": mime or ("inode/directory" if is_dir else "application/octet-stream"),
        "editable": editable,
        "is_image": is_image,
        "is_video": is_video,
        "is_audio": is_audio,
        "is_archive": (not is_dir) and is_archive_name(name),
        "duration": None,
        "protected": _is_protected_root(full_path),
    }


def list_directory(
    path_str: Optional[str],
    show_hidden: bool = False,
    scope: str = "full",
    custom_root: Optional[str] = None,
    is_admin: bool = True,
) -> Dict[str, Any]:
    root = _effective_root(scope, custom_root)
    target = _resolve_path(path_str, scope=scope, custom_root=custom_root, is_admin=is_admin)
    if not target.exists():
        raise HTTPException(status_code=404, detail="Pasta não encontrada.")
    if not target.is_dir():
        raise HTTPException(status_code=400, detail="O caminho informado não é uma pasta.")

    entries: List[Dict[str, Any]] = []
    video_pairs: List[Tuple[Path, os.stat_result, Dict[str, Any]]] = []
    try:
        with os.scandir(target) as it:
            for item in it:
                name = item.name
                if not show_hidden and name.startswith("."):
                    continue
                full_path = target / name
                if _is_forbidden_for_user(full_path, is_admin=is_admin):
                    continue
                try:
                    lstat = item.stat(follow_symlinks=False)
                    is_symlink = stat.S_ISLNK(lstat.st_mode)
                    try:
                        st = item.stat(follow_symlinks=True)
                        is_dir = stat.S_ISDIR(st.st_mode)
                    except OSError:
                        st = lstat
                        is_dir = False
                except OSError:
                    continue
                d = build_entry_dict(full_path, name, st, is_symlink, is_dir)
                entries.append(d)
                if d.get("is_video"):
                    video_pairs.append((full_path, st, d))
    except PermissionError:
        raise HTTPException(status_code=403, detail="Sem permissão para listar esta pasta.")

    populate_video_durations(video_pairs)
    entries.sort(key=lambda e: (0 if e["is_dir"] else 1, e["name"].lower()))
    enqueue_auto_cache_folder(target, cache_dir=THUMB_CACHE_DIR, file_mode=0o600)
    parent: Optional[str] = None
    if target != target.parent:
        if root is not None:
            parent = str(target.parent) if _is_inside(target.parent, root) else None
        else:
            parent = str(target.parent)

    return {
        "path": str(target),
        "parent": parent,
        "entries": entries,
    }


def resolve_download_path(
    path_str: str,
    scope: str = "full",
    custom_root: Optional[str] = None,
    is_admin: bool = True,
) -> Path:
    target = _resolve_path(path_str, scope=scope, custom_root=custom_root, is_admin=is_admin)
    if not target.exists() or not target.is_file():
        raise HTTPException(status_code=404, detail="Arquivo não encontrado.")
    return target


def resolve_existing_entry(
    path_str: str,
    scope: str = "full",
    custom_root: Optional[str] = None,
    is_admin: bool = True,
) -> Path:
    target = _resolve_path(path_str, scope=scope, custom_root=custom_root, is_admin=is_admin)
    if not target.exists() or target.is_symlink():
        raise HTTPException(status_code=404, detail="Arquivo ou pasta não encontrado.")
    if _is_forbidden_for_user(target, is_admin=is_admin):
        raise HTTPException(status_code=403, detail="Acesso negado a este caminho.")
    return target


def resolve_existing_dir(
    path_str: str,
    scope: str = "full",
    custom_root: Optional[str] = None,
    is_admin: bool = True,
) -> Path:
    target = _resolve_path(path_str, scope=scope, custom_root=custom_root, is_admin=is_admin)
    if not target.exists() or not target.is_dir():
        raise HTTPException(status_code=404, detail="Pasta de destino não encontrada.")
    if _is_forbidden_for_user(target, is_admin=is_admin):
        raise HTTPException(status_code=403, detail="Acesso negado a esta pasta.")
    return target


def build_etag(path: Path) -> str:
    st = path.stat()
    return f'"{st.st_mtime_ns}-{st.st_size}"'


def _touch_cache_file(fp: Path) -> None:
    """Atualiza atime/mtime para LRU confiável mesmo em mounts Android com noatime (throttle 60s)."""
    try:
        st = fp.stat()
        if (time.time() - max(st.st_atime, st.st_mtime)) > 60.0:
            os.utime(fp, None)
    except OSError:
        pass


def _prune_thumb_cache(cache_dir: Path = THUMB_CACHE_DIR, max_bytes: Optional[int] = None) -> None:
    if max_bytes is None:
        max_bytes = _get_cache_max_bytes()
    try:
        files = []
        total = 0
        with os.scandir(cache_dir) as it:
            for item in it:
                if not item.name.endswith((".jpg", ".webp")):
                    continue
                try:
                    st = item.stat()
                    total += st.st_size
                    lru_ts = max(st.st_atime, st.st_mtime)
                    files.append((lru_ts, st.st_size, Path(item.path)))
                except OSError:
                    continue
        if total <= max_bytes:
            return
        files.sort(key=lambda x: x[0])
        removed_paths = set()
        for _lru_ts, sz, fp in files:
            try:
                fp.unlink()
                removed_paths.add(fp)
                total -= sz
            except OSError:
                continue
            if total <= int(max_bytes * 0.85):
                break
        if removed_paths:
            with _PREVIEW_INDEX_LOCK:
                stale_keys = [k for k, sp in _PREVIEW_CACHE_INDEX.items() if sp.path in removed_paths]
                for k in stale_keys:
                    _PREVIEW_CACHE_INDEX.pop(k, None)
    except OSError:
        pass


def _probe_video_duration(target: Path) -> float:
    if not shutil.which("ffprobe"):
        return 0.0
    try:
        res = subprocess.run(
            [
                "ffprobe",
                "-v",
                "error",
                "-analyzeduration",
                "200000",
                "-probesize",
                "500000",
                "-show_entries",
                "format=duration",
                "-of",
                "default=noprint_wrappers=1:nokey=1",
                str(target),
            ],
            capture_output=True,
            text=True,
            timeout=3.0,
            check=False,
        )
        if res.returncode == 0 and res.stdout.strip():
            val = float(res.stdout.strip())
            if val > 0:
                return val
    except Exception as _exc:
        logger.debug("Ignored exception in %s: %s", __name__, _exc)
    return 0.0


def _vr_cache_put(key: str, val: Optional[str]) -> None:
    with _VR_PROJ_CACHE_LOCK:
        if key in _VR_PROJ_CACHE:
            _VR_PROJ_CACHE.pop(key, None)
        _VR_PROJ_CACHE[key] = val
        while len(_VR_PROJ_CACHE) > _VR_PROJ_CACHE_MAX:
            oldest = next(iter(_VR_PROJ_CACHE), None)
            if oldest is None:
                break
            _VR_PROJ_CACHE.pop(oldest, None)


def _vr_crop_filter(vr_proj: Optional[str]) -> Optional[str]:
    if vr_proj == "180-sbs":
        return "crop=trunc(iw*0.44/2)*2:trunc(ih*0.84/2)*2:trunc(iw*0.03/2)*2:trunc(ih*0.08/2)*2"
    if vr_proj == "360-sbs":
        return "crop=trunc(iw*0.32/2)*2:trunc(ih*0.68/2)*2:trunc(iw*0.09/2)*2:trunc(ih*0.16/2)*2"
    if vr_proj == "360-tb":
        return "crop=trunc(iw*0.56/2)*2:trunc(ih*0.34/2)*2:trunc(iw*0.22/2)*2:trunc(ih*0.08/2)*2"
    if vr_proj == "360-mono":
        return "crop=trunc(iw*0.56/2)*2:trunc(ih*0.68/2)*2:trunc(iw*0.22/2)*2:trunc(ih*0.16/2)*2"
    return None


def _probe_video_meta(target: Path) -> Tuple[float, int, Optional[str]]:
    """Retorna (duration_seconds, max_dimension_px, vr_projection) em uma única chamada ffprobe."""
    fn_vr = _detect_vr_projection(target.name, [])
    st: Optional[os.stat_result] = None
    try:
        st = target.stat()
    except OSError:
        pass
    cache_key = f"{target}|{st.st_mtime_ns}|{st.st_size}" if st is not None else ""
    if not shutil.which("ffprobe"):
        if cache_key:
            _vr_cache_put(cache_key, fn_vr)
        return (0.0, 0, fn_vr)
    try:
        res = subprocess.run(
            [
                "ffprobe",
                "-v",
                "error",
                "-analyzeduration",
                "200000",
                "-probesize",
                "500000",
                "-select_streams",
                "v:0",
                "-show_entries",
                "stream=width,height:stream_side_data:format=duration",
                "-of",
                "json",
                str(target),
            ],
            capture_output=True,
            text=True,
            timeout=3.5,
            check=False,
        )
        if res.returncode == 0 and res.stdout.strip():
            data = json.loads(res.stdout)
            dur = 0.0
            raw_dur = (data.get("format") or {}).get("duration")
            if raw_dur is not None:
                try:
                    val = float(raw_dur)
                    if val > 0:
                        dur = val
                except (TypeError, ValueError):
                    pass
            max_dim = 0
            side_data_list: List[Dict[str, Any]] = []
            streams = data.get("streams") or []
            if streams:
                st0 = streams[0]
                w = int(st0.get("width") or 0)
                h = int(st0.get("height") or 0)
                max_dim = max(w, h)
                sd_raw = st0.get("side_data_list")
                if isinstance(sd_raw, list):
                    side_data_list = sd_raw
            vr_proj = _detect_vr_projection(target.name, side_data_list)
            if cache_key:
                _vr_cache_put(cache_key, vr_proj)
            return (dur, max_dim, vr_proj)
    except Exception as _exc:
        logger.debug("Ignored exception in %s: %s", __name__, _exc)
    if cache_key:
        _vr_cache_put(cache_key, fn_vr)
    return (0.0, 0, fn_vr)


def _detect_vr_for_video(target: Path, st: os.stat_result, allow_probe: bool = True) -> Optional[str]:
    fn_vr = _detect_vr_projection(target.name, [])
    cache_key = f"{target}|{st.st_mtime_ns}|{st.st_size}"
    if fn_vr:
        _vr_cache_put(cache_key, fn_vr)
        return fn_vr
    with _VR_PROJ_CACHE_LOCK:
        if cache_key in _VR_PROJ_CACHE:
            return _VR_PROJ_CACHE[cache_key]
    if not allow_probe:
        return None
    _dur, _max_dim, vr_proj = _probe_video_meta(target)
    return vr_proj


_FAST_VIDEO_IN_FLAGS = [
    "-an", "-sn", "-dn",
    "-probesize", "32768",
    "-analyzeduration", "0",
    "-fflags", "+fastseek+discardcorrupt",
    "-flags2", "+fast",
    "-skip_loop_filter", "all",
]


def _apply_exif_orient(img: Any, orient: int) -> Any:
    from PIL import Image
    ops = {
        2: Image.Transpose.FLIP_LEFT_RIGHT,
        3: Image.Transpose.ROTATE_180,
        4: Image.Transpose.FLIP_TOP_BOTTOM,
        5: Image.Transpose.TRANSPOSE,
        6: Image.Transpose.ROTATE_270,
        7: Image.Transpose.TRANSVERSE,
        8: Image.Transpose.ROTATE_90,
    }
    op = ops.get(orient)
    return img.transpose(op) if op is not None else img


def _run_pillow_thumb(src: Path, out_tmp: Path, width: int) -> bool:
    ext = src.suffix.lower()
    if ext in (".svg", ".ico", ".gif"):
        return False
    try:
        from PIL import Image, ImageOps
    except Exception:
        return False

    # Caminho ultrarrápido para fotos JPEG de câmera: usa thumbnail EXIF embutida (primeiros 64 KB)
    if ext in (".jpg", ".jpeg"):
        try:
            with src.open("rb") as fh:
                head = fh.read(65536)
            soi = head.find(b"\xff\xd8\xff", 2)
            eoi = head.find(b"\xff\xd9", soi + 3) if soi != -1 else -1
            if soi != -1 and eoi != -1:
                raw_thumb = head[soi : eoi + 2]
                if len(raw_thumb) >= 1500:
                    with Image.open(io.BytesIO(raw_thumb)) as tim:
                        if max(tim.width, tim.height) >= min(width, 320):
                            orient = 1
                            try:
                                with Image.open(src) as parent:
                                    orient = int(parent.getexif().get(274, 1))
                            except Exception as _exc:
                                logger.debug("Ignored exception in %s: %s", __name__, _exc)
                            tim.load()
                            if orient in (2, 3, 4, 5, 6, 7, 8):
                                tim = _apply_exif_orient(tim, orient)
                            if tim.mode != "RGB":
                                tim = tim.convert("RGB")
                            if tim.width > width:
                                new_h = max(2, int(round(tim.height * (width / tim.width))))
                                tim = tim.resize((width, new_h), Image.Resampling.BILINEAR)
                            tim.save(out_tmp, format="JPEG", quality=82, optimize=False)
                            if out_tmp.is_file() and out_tmp.stat().st_size > 0:
                                return True
        except Exception as _exc:
            logger.debug("Ignored exception in %s: %s", __name__, _exc)

    # Fallback otimizado: draft() + load() + redimensiona ANTES do exif_transpose() (~2x mais rápido)
    try:
        with Image.open(src) as img:
            if img.format == "JPEG":
                try:
                    img.draft("RGB", (width, width))
                except Exception as _exc:
                    logger.debug("Ignored exception in %s: %s", __name__, _exc)
            orient = 1
            try:
                orient = int(img.getexif().get(274, 1))
            except Exception as _exc:
                logger.debug("Ignored exception in %s: %s", __name__, _exc)
            img.load()
            if img.mode in ("RGBA", "LA", "P"):
                rgba = img.convert("RGBA")
                bg = Image.new("RGB", rgba.size, (18, 21, 30))
                bg.paste(rgba, mask=rgba.split()[-1])
                img = bg
            elif img.mode != "RGB":
                img = img.convert("RGB")
            img.thumbnail((width, width), Image.Resampling.BILINEAR)
            if orient in (2, 3, 4, 5, 6, 7, 8):
                img = _apply_exif_orient(img, orient)
            else:
                try:
                    img = ImageOps.exif_transpose(img)
                except Exception as _exc:
                    logger.debug("Ignored exception in %s: %s", __name__, _exc)
            img.save(out_tmp, format="JPEG", quality=82, optimize=False)
        return out_tmp.is_file() and out_tmp.stat().st_size > 0
    except Exception:
        return False


def _run_ffmpeg_thumb(
    src: Path,
    out_tmp: Path,
    width: int,
    is_video: bool,
    duration: float = 0.0,
    file_size: int = 0,
    vr_projection: Optional[str] = None,
) -> bool:
    crop_f = _vr_crop_filter(vr_projection) if is_video else None
    scale_f = f"scale='min({width},iw)':-2:flags=fast_bilinear"
    vf = f"{crop_f},{scale_f}" if crop_f else scale_f
    if is_video:
        if duration >= 120.0:
            seeks = [min(45.0, duration * 0.08), duration * 0.15, 1.0, 0.0]
        elif duration >= 10.0:
            seeks = [duration * 0.15, 1.0, 0.0]
        elif duration > 0.0:
            seeks = [min(1.0, duration * 0.25), 0.0]
        elif file_size >= 50 * 1024 * 1024:
            seeks = [25.0, 5.0, 1.0, 0.0]
        elif file_size >= 5 * 1024 * 1024:
            seeks = [5.0, 1.0, 0.0]
        else:
            seeks = [2.0, 0.5, 0.0]
        attempts = [
            [*_FAST_VIDEO_IN_FLAGS, "-noaccurate_seek", "-ss", f"{ts:.2f}", "-i", str(src), "-an", "-sn", "-dn", "-threads", "2", "-vf", vf, "-strict", "unofficial", "-q:v", "5", "-frames:v", "1"]
            for ts in seeks
        ]
    else:
        attempts = [["-i", str(src), "-vf", vf, "-strict", "unofficial", "-q:v", "4", "-frames:v", "1"]]
    for args in attempts:
        try:
            res = subprocess.run(
                ["ffmpeg", "-nostdin", "-hide_banner", "-loglevel", "error", "-y", *args, str(out_tmp)],
                capture_output=True,
                timeout=10,
                check=False,
            )
            if res.returncode == 0 and out_tmp.is_file() and out_tmp.stat().st_size > 0:
                return True
        except Exception:
            continue
    return False


def generate_thumbnail_for_path(
    target: Path,
    width: int = 480,
    cache_dir: Path = THUMB_CACHE_DIR,
    file_mode: int = 0o600,
) -> Path:
    if not target.exists() or not target.is_file():
        raise HTTPException(status_code=404, detail="Arquivo não encontrado.")
    ext = target.suffix.lower()
    is_img = ext in _IMAGE_EXTS
    is_vid = ext in _VIDEO_EXTS
    if not is_img and not is_vid:
        raise HTTPException(status_code=400, detail="Miniatura disponível apenas para imagens e vídeos.")

    w = max(120, min(960, int(width)))
    if w <= 300:
        bucket = 240
    elif w <= 560:
        bucket = 480
    else:
        bucket = 720

    st = target.stat()
    vr_proj = _detect_vr_for_video(target, st, allow_probe=True) if is_vid else None
    vr_sig = f"|vr:{vr_proj}" if vr_proj else ""
    key = hashlib.sha256(f"thumb2|{target}|{st.st_mtime_ns}|{st.st_size}|{bucket}{vr_sig}".encode("utf-8")).hexdigest()[:24]
    cache_dir.mkdir(parents=True, exist_ok=True)
    cache_path = cache_dir / f"{key}.jpg"
    if cache_path.is_file() and cache_path.stat().st_size > 0:
        _touch_cache_file(cache_path)
        return cache_path

    if is_img:
        sem = _IMG_THUMB_SEM
    else:
        if not shutil.which("ffmpeg"):
            raise HTTPException(status_code=404, detail="ffmpeg indisponível para gerar miniaturas.")
        sem = _VID_THUMB_SEM

    if not sem.acquire(timeout=12.0):
        raise HTTPException(status_code=503, detail="Gerador de miniaturas ocupado.")

    tmp_name = None
    try:
        if cache_path.is_file() and cache_path.stat().st_size > 0:
            return cache_path
        fd, tmp_name = tempfile.mkstemp(prefix=".thumb.", suffix=".jpg", dir=str(cache_dir))
        os.close(fd)
        tmp_path = Path(tmp_name)
        ok = False
        if is_img:
            ok = _run_pillow_thumb(target, tmp_path, bucket)
        if not ok:
            if not shutil.which("ffmpeg"):
                raise HTTPException(status_code=404, detail="ffmpeg indisponível para gerar miniaturas.")
            ok = _run_ffmpeg_thumb(target, tmp_path, bucket, is_video=is_vid, file_size=st.st_size, vr_projection=vr_proj)
        if not ok:
            raise HTTPException(status_code=404, detail="Não foi possível gerar miniatura.")
        os.chmod(tmp_path, file_mode)
        os.replace(tmp_path, cache_path)
        tmp_name = None
        _prune_thumb_cache(cache_dir=cache_dir)
        return cache_path
    finally:
        if tmp_name and os.path.exists(tmp_name):
            try:
                os.unlink(tmp_name)
            except OSError:
                pass
        sem.release()


def generate_thumbnail(
    path_str: str,
    width: int = 480,
    scope: str = "full",
    custom_root: Optional[str] = None,
) -> Path:
    target = resolve_download_path(path_str, scope=scope, custom_root=custom_root)
    return generate_thumbnail_for_path(target, width=width, cache_dir=THUMB_CACHE_DIR, file_mode=0o600)


def _choose_preview_frames(duration: float, settings: Optional[Dict[str, Any]] = None) -> int:
    cfg = settings if settings is not None else load_media_settings()
    if cfg.get("frames_mode") == "fixed":
        return max(4, min(48, int(cfg.get("fixed_frames", 20))))
    min_f = max(4, min(48, int(cfg.get("min_frames", 8))))
    max_f = max(min_f, min(48, int(cfg.get("max_frames", 36))))
    if duration <= 0.0:
        return max(min_f, min(max_f, 12))
    if duration < 3.0:
        return max(min(min_f, 6), min(max_f, round(duration * 3.0)))
    t = min(1.0, math.log1p(duration / 5.0) / math.log1p(7200.0 / 5.0))
    return max(min_f, min(max_f, round(min_f + (max_f - min_f) * t)))


def _resolve_preview_preset(settings: Optional[Dict[str, Any]] = None) -> Tuple[int, int, int, int, str]:
    cfg = settings if settings is not None else load_media_settings()
    preset = str(cfg.get("quality_preset", "balanced"))
    if preset not in _PREVIEW_PRESETS:
        preset = "balanced"
    tw, th, wq, wl = _PREVIEW_PRESETS[preset]
    return (tw, th, wq, wl, preset)


def _preview_cfg_sig(cfg: Dict[str, Any]) -> str:
    return (
        f"{cfg.get('frames_mode', 'auto')}:"
        f"{cfg.get('min_frames', 8)}:"
        f"{cfg.get('max_frames', 36)}:"
        f"{cfg.get('fixed_frames', 20)}:"
        f"{cfg.get('quality_preset', 'balanced')}"
    )


def _choose_preview_grid(frames: int, max_cols: int = 6) -> Tuple[int, int]:
    if frames <= 1:
        return (1, 1)
    cols = min(max(1, max_cols), frames)
    rows = (frames + cols - 1) // cols
    return (cols, rows)


def _parse_sprite_file(fp: Path) -> Optional[PreviewSprite]:
    ext = fp.suffix.lower()
    if ext not in (".webp", ".jpg"):
        return None
    stem = fp.stem
    vr_cropped = False
    if stem.endswith(".vr"):
        vr_cropped = True
        stem = stem[:-3]
    parts = stem.rsplit(".", 1)
    if len(parts) != 2:
        return None
    dims = parts[1].split("x")
    if len(dims) != 3:
        return None
    try:
        frames, cols, rows = int(dims[0]), int(dims[1]), int(dims[2])
    except ValueError:
        return None
    if frames < 1 or cols < 1 or rows < 1:
        return None
    media_type = "image/webp" if ext == ".webp" else "image/jpeg"
    return PreviewSprite(
        path=fp,
        frames=frames,
        cols=cols,
        rows=rows,
        media_type=media_type,
        vr_cropped=vr_cropped,
    )


def _lookup_preview_cache(cache_dir: Path, key: str) -> Optional[PreviewSprite]:
    index_key = f"{cache_dir}:{key}"
    with _PREVIEW_INDEX_LOCK:
        cached = _PREVIEW_CACHE_INDEX.get(index_key)
    if cached is not None:
        try:
            if cached.path.is_file() and cached.path.stat().st_size > 0:
                _touch_cache_file(cached.path)
                return cached
        except OSError:
            pass
        with _PREVIEW_INDEX_LOCK:
            _PREVIEW_CACHE_INDEX.pop(index_key, None)

    if not cache_dir.is_dir():
        return None
    try:
        for candidate in cache_dir.glob(f"{key}.*"):
            sprite = _parse_sprite_file(candidate)
            if sprite is None:
                continue
            try:
                if sprite.path.is_file() and sprite.path.stat().st_size > 0:
                    _touch_cache_file(sprite.path)
                    with _PREVIEW_INDEX_LOCK:
                        _PREVIEW_CACHE_INDEX[index_key] = sprite
                    return sprite
            except OSError:
                continue
    except OSError:
        pass
    return None


def _run_ffmpeg_video_grid(
    src: Path,
    out_tmp: Path,
    duration: float,
    frames: int,
    cols: int,
    rows: int,
    tile_w: int = 200,
    tile_h: int = 150,
    use_webp: bool = True,
    work_dir: Optional[Path] = None,
    max_workers: int = 6,
    chunk_size: int = 2,
    webp_quality: int = 65,
    webp_level: int = 1,
    vr_projection: Optional[str] = None,
) -> bool:
    frame_count = max(1, int(frames))
    crop_f = _vr_crop_filter(vr_projection)
    tile_prefix = f"{crop_f}," if crop_f else ""
    if duration >= 3.0:
        if frame_count == 1:
            timestamps = [duration * 0.5]
        else:
            timestamps = [
                duration * (0.04 + 0.92 * i / (frame_count - 1))
                for i in range(frame_count)
            ]
    elif duration > 0:
        timestamps = [max(0.0, duration * i / frame_count) for i in range(frame_count)]
    else:
        timestamps = [float(i) for i in range(frame_count)]

    enc_flags = (
        ["-c:v", "libwebp", "-quality", str(webp_quality), "-compression_level", str(webp_level)]
        if use_webp
        else ["-strict", "unofficial", "-q:v", "6"]
    )

    # Caminho rápido (1–2 linhas): processo único com xstack
    if frame_count <= 12:
        cmd = ["ffmpeg", "-nostdin", "-hide_banner", "-loglevel", "error", "-y", "-threads", "3"]
        filter_parts: List[str] = []
        inputs_labels: List[str] = []
        layout: List[str] = []
        for idx, ts in enumerate(timestamps):
            cmd += [*_FAST_VIDEO_IN_FLAGS, "-noaccurate_seek", "-ss", f"{ts:.2f}", "-i", str(src)]
            filter_parts.append(
                f"[{idx}:v]{tile_prefix}scale={tile_w}:{tile_h}:force_original_aspect_ratio=decrease:flags=fast_bilinear,"
                f"pad={tile_w}:{tile_h}:trunc((ow-iw)/2):trunc((oh-ih)/2):black,setsar=1[v{idx}]"
            )
            inputs_labels.append(f"[v{idx}]")
            c = idx % cols
            r = idx // cols
            layout.append(f"{c * tile_w}_{r * tile_h}")
        if frame_count == 1:
            filter_complex = ";".join(filter_parts) + ";[v0]copy[out]"
        else:
            filter_complex = (
                ";".join(filter_parts)
                + f";{''.join(inputs_labels)}xstack=inputs={frame_count}:layout={'|'.join(layout)}:fill=black[out]"
            )
        cmd += [
            "-filter_complex", filter_complex,
            "-map", "[out]",
            "-an", "-sn", "-dn",
            "-frames:v", "1",
            *enc_flags,
            str(out_tmp),
        ]
        try:
            res = subprocess.run(cmd, capture_output=True, timeout=25, check=False)
            return res.returncode == 0 and out_tmp.is_file() and out_tmp.stat().st_size > 0
        except Exception:
            return False

    # Caminho paralelo em micro-chunks (2 frames/worker) + montagem WebP via Pillow (~32% mais rápido e 12 decoders)
    c_size = max(1, int(chunk_size))
    chunks = [timestamps[i : i + c_size] for i in range(0, len(timestamps), c_size)]
    tmp_parent = str(work_dir) if work_dir is not None else None
    try:
        with tempfile.TemporaryDirectory(prefix=".grid.", dir=tmp_parent) as td:
            td_path = Path(td)
            chunk_files = [td_path / f"chunk_{ci}.bmp" for ci in range(len(chunks))]

            def _render_chunk(ci: int) -> bool:
                ch = chunks[ci]
                cmd_c = ["ffmpeg", "-nostdin", "-hide_banner", "-loglevel", "error", "-y", "-threads", "1"]
                fp_list: List[str] = []
                lbs: List[str] = []
                for idx, ts in enumerate(ch):
                    cmd_c += [*_FAST_VIDEO_IN_FLAGS, "-noaccurate_seek", "-ss", f"{ts:.2f}", "-i", str(src)]
                    fp_list.append(
                        f"[{idx}:v]{tile_prefix}scale={tile_w}:{tile_h}:force_original_aspect_ratio=decrease:flags=fast_bilinear,"
                        f"pad={tile_w}:{tile_h}:trunc((ow-iw)/2):trunc((oh-ih)/2):black,setsar=1[v{idx}]"
                    )
                    lbs.append(f"[v{idx}]")
                if len(ch) == 1:
                    fc_c = f"{fp_list[0]};[v0]copy[out]"
                else:
                    fc_c = ";".join(fp_list) + f";{''.join(lbs)}hstack=inputs={len(ch)}[out]"
                cmd_c += [
                    "-filter_complex", fc_c,
                    "-map", "[out]",
                    "-an", "-sn", "-dn",
                    "-frames:v", "1",
                    str(chunk_files[ci]),
                ]
                try:
                    res_c = subprocess.run(cmd_c, capture_output=True, timeout=20, check=False)
                    return res_c.returncode == 0 and chunk_files[ci].is_file() and chunk_files[ci].stat().st_size > 0
                except Exception:
                    return False

            with ThreadPoolExecutor(max_workers=max(1, max_workers)) as ex:
                results = list(ex.map(_render_chunk, range(len(chunks))))
            if not all(results):
                for ci, ok_c in enumerate(results):
                    if not ok_c:
                        results[ci] = _render_chunk(ci)
            if not all(results):
                return False

            # Montagem rápida em memória via Pillow (sem abrir um segundo ffmpeg)
            try:
                from PIL import Image
                canvas = Image.new("RGB", (cols * tile_w, rows * tile_h), (0, 0, 0))
                f_idx = 0
                for ci, ch in enumerate(chunks):
                    with Image.open(chunk_files[ci]) as strip:
                        for j in range(len(ch)):
                            tile = strip.crop((j * tile_w, 0, (j + 1) * tile_w, tile_h))
                            c = f_idx % cols
                            r = f_idx // cols
                            canvas.paste(tile, (c * tile_w, r * tile_h))
                            f_idx += 1
                if use_webp:
                    canvas.save(out_tmp, format="WEBP", quality=webp_quality, method=webp_level)
                else:
                    canvas.save(out_tmp, format="JPEG", quality=82, optimize=False)
                if out_tmp.is_file() and out_tmp.stat().st_size > 0:
                    return True
            except Exception as _exc:
                logger.debug("Ignored exception in %s: %s", __name__, _exc)

            # Fallback via ffmpeg xstack caso Pillow não esteja disponível
            cmd_final = ["ffmpeg", "-nostdin", "-hide_banner", "-loglevel", "error", "-y", "-threads", "4"]
            fp_f: List[str] = []
            lbs_f: List[str] = []
            layout_f: List[str] = []
            input_idx = 0
            f_idx = 0
            for ci, ch in enumerate(chunks):
                cmd_final += ["-i", str(chunk_files[ci])]
                for j in range(len(ch)):
                    c = f_idx % cols
                    r = f_idx // cols
                    lbl = f"[t{f_idx}]"
                    fp_f.append(f"[{input_idx}:v]crop={tile_w}:{tile_h}:{j * tile_w}:0{lbl}")
                    lbs_f.append(lbl)
                    layout_f.append(f"{c * tile_w}_{r * tile_h}")
                    f_idx += 1
                input_idx += 1
            fc_f = ";".join(fp_f) + f";{''.join(lbs_f)}xstack=inputs={f_idx}:layout={'|'.join(layout_f)}:fill=black[out]"
            cmd_final += ["-filter_complex", fc_f, "-map", "[out]", "-frames:v", "1", *enc_flags, str(out_tmp)]
            res_f = subprocess.run(cmd_final, capture_output=True, timeout=20, check=False)
            return res_f.returncode == 0 and out_tmp.is_file() and out_tmp.stat().st_size > 0
    except Exception:
        return False


def generate_video_preview_for_path(
    target: Path,
    cache_dir: Path = THUMB_CACHE_DIR,
    frames: Optional[int] = None,
    tile_w: Optional[int] = None,
    tile_h: Optional[int] = None,
) -> PreviewSprite:
    if not target.exists() or not target.is_file():
        raise HTTPException(status_code=404, detail="Vídeo não encontrado.")
    if target.suffix.lower() not in _VIDEO_EXTS:
        raise HTTPException(status_code=400, detail="Prévia disponível apenas para arquivos de vídeo.")

    cfg = load_media_settings()
    preset_w, preset_h, webp_q, webp_l, _preset_name = _resolve_preview_preset(cfg)
    tw = int(tile_w) if tile_w is not None else preset_w
    th = int(tile_h) if tile_h is not None else preset_h
    cfg_sig = str(frames) if frames is not None else _preview_cfg_sig(cfg)

    st = target.stat()
    vr_proj = _detect_vr_for_video(target, st, allow_probe=True)
    vr_sig = f"|vr:{vr_proj}" if vr_proj else ""
    key = hashlib.sha256(
        f"grid3|{target}|{st.st_mtime_ns}|{st.st_size}|{cfg_sig}|{tw}x{th}{vr_sig}".encode("utf-8")
    ).hexdigest()[:20]

    # Cache hit sem adquirir semáforo nem executar ffprobe
    cached = _lookup_preview_cache(cache_dir, key)
    if cached is not None:
        return cached

    if not shutil.which("ffmpeg"):
        raise HTTPException(status_code=404, detail="ffmpeg indisponível para gerar prévia.")

    if not _PREVIEW_SEM.acquire(timeout=25.0):
        raise HTTPException(status_code=503, detail="Gerador de prévias ocupado.")

    tmp_name = None
    tmp_jpg_name = None
    try:
        cached = _lookup_preview_cache(cache_dir, key)
        if cached is not None:
            return cached

        cache_dir.mkdir(parents=True, exist_ok=True)
        duration, max_dim, probed_vr = _probe_video_meta(target)
        vr_proj = vr_proj or probed_vr
        frame_count = frames if frames is not None else _choose_preview_frames(duration, settings=cfg)
        # Micro-chunks de 2 frames: 1080p → 6 workers (12 decoders), 4K → 3 workers (6 decoders)
        if max_dim > 2000:
            max_cols, c_size, workers = 4, 2, 3
        else:
            max_cols, c_size, workers = 6, 2, 6
        cols, rows = _choose_preview_grid(frame_count, max_cols=max_cols)
        use_webp = _has_libwebp()
        ext = "webp" if use_webp else "jpg"
        media_type = "image/webp" if use_webp else "image/jpeg"

        fd, tmp_name = tempfile.mkstemp(prefix=".strip.", suffix=f".{ext}", dir=str(cache_dir))
        os.close(fd)
        tmp_path = Path(tmp_name)
        ok = _run_ffmpeg_video_grid(
            target,
            tmp_path,
            duration=duration,
            frames=frame_count,
            cols=cols,
            rows=rows,
            tile_w=tw,
            tile_h=th,
            use_webp=use_webp,
            work_dir=cache_dir,
            max_workers=workers,
            chunk_size=c_size,
            webp_quality=webp_q,
            webp_level=webp_l,
            vr_projection=vr_proj,
        )
        if ok:
            vr_suffix = ".vr" if vr_proj else ""
            final_path = cache_dir / f"{key}.{frame_count}x{cols}x{rows}{vr_suffix}.{ext}"
            os.chmod(tmp_path, 0o600)
            os.replace(tmp_path, final_path)
            tmp_name = None
            sprite = PreviewSprite(
                path=final_path,
                frames=frame_count,
                cols=cols,
                rows=rows,
                media_type=media_type,
                vr_cropped=bool(vr_proj),
            )
            with _PREVIEW_INDEX_LOCK:
                _PREVIEW_CACHE_INDEX[f"{cache_dir}:{key}"] = sprite
        else:
            # Fallback transitório: NÃO grava no índice nem usa nome `{key}.*` para nunca envenenar o cache
            fd_j, tmp_jpg_name = tempfile.mkstemp(prefix=".stripfb.", suffix=".jpg", dir=str(cache_dir))
            os.close(fd_j)
            tmp_jpg_path = Path(tmp_jpg_name)
            if not _run_ffmpeg_thumb(target, tmp_jpg_path, tw, is_video=True, duration=duration, file_size=st.st_size, vr_projection=vr_proj):
                raise HTTPException(status_code=404, detail="Não foi possível gerar prévia do vídeo.")
            final_path = cache_dir / f".fb_{key}.jpg"
            os.chmod(tmp_jpg_path, 0o600)
            os.replace(tmp_jpg_path, final_path)
            tmp_jpg_name = None
            sprite = PreviewSprite(
                path=final_path,
                frames=1,
                cols=1,
                rows=1,
                media_type="image/jpeg",
                vr_cropped=bool(vr_proj),
            )

        _prune_thumb_cache(cache_dir=cache_dir)
        return sprite
    finally:
        for tp in (tmp_name, tmp_jpg_name):
            if tp and os.path.exists(tp):
                try:
                    os.unlink(tp)
                except OSError:
                    pass
        _PREVIEW_SEM.release()


def generate_video_preview(
    path_str: str,
    scope: str = "full",
    custom_root: Optional[str] = None,
) -> PreviewSprite:
    target = resolve_download_path(path_str, scope=scope, custom_root=custom_root)
    return generate_video_preview_for_path(target, cache_dir=THUMB_CACHE_DIR)


def _scan_cache_dir(cache_dir: Path) -> Tuple[int, int, int, int]:
    """Retorna (files_count, thumbs_count, previews_count, total_bytes) para .jpg/.webp."""
    files_count = 0
    thumbs_count = 0
    previews_count = 0
    total_bytes = 0
    if not cache_dir.is_dir():
        return (0, 0, 0, 0)
    try:
        with os.scandir(cache_dir) as it:
            for item in it:
                name = item.name
                if not name.endswith((".jpg", ".webp")):
                    continue
                try:
                    if not item.is_file(follow_symlinks=False):
                        continue
                    sz = item.stat(follow_symlinks=False).st_size
                except OSError:
                    continue
                files_count += 1
                total_bytes += sz
                if name.endswith(".webp") or name.count(".") >= 2:
                    previews_count += 1
                else:
                    thumbs_count += 1
    except OSError:
        pass
    return (files_count, thumbs_count, previews_count, total_bytes)


def get_media_cache_stats(
    include_vault: bool = False,
    cache_dir: Optional[Path] = None,
    vault_cache_dir: Optional[Path] = None,
) -> Dict[str, Any]:
    main_dir = cache_dir if cache_dir is not None else THUMB_CACHE_DIR
    v_dir = vault_cache_dir if vault_cache_dir is not None else (VAULT_DIR / ".cache" / "thumbs")
    f_cnt, t_cnt, p_cnt, main_bytes = _scan_cache_dir(main_dir)
    vf_cnt, vt_cnt, vp_cnt, v_bytes = _scan_cache_dir(v_dir) if include_vault else (0, 0, 0, 0)
    return {
        "files_count": f_cnt + vf_cnt,
        "thumbs_count": t_cnt + vt_cnt,
        "previews_count": p_cnt + vp_cnt,
        "total_bytes": main_bytes + v_bytes,
        "max_bytes": _get_cache_max_bytes(),
        "vault_files_count": vf_cnt,
        "vault_bytes": v_bytes,
    }


def _clear_single_cache_dir(target_dir: Path) -> Tuple[int, int]:
    removed = 0
    freed = 0
    removed_paths = set()
    if not target_dir.is_dir():
        return (0, 0)
    try:
        with os.scandir(target_dir) as it:
            for item in it:
                name = item.name
                if not name.endswith((".jpg", ".webp")):
                    continue
                fp = Path(item.path)
                try:
                    if not item.is_file(follow_symlinks=False):
                        continue
                    sz = item.stat(follow_symlinks=False).st_size
                    fp.unlink()
                    removed += 1
                    freed += sz
                    removed_paths.add(fp)
                except OSError:
                    continue
    except OSError:
        pass
    if removed_paths:
        with _PREVIEW_INDEX_LOCK:
            stale = [k for k, sp in _PREVIEW_CACHE_INDEX.items() if sp.path in removed_paths]
            for k in stale:
                _PREVIEW_CACHE_INDEX.pop(k, None)
    return (removed, freed)


def clear_media_cache(
    include_vault: bool = False,
    cache_dir: Optional[Path] = None,
    vault_cache_dir: Optional[Path] = None,
) -> Dict[str, Any]:
    main_dir = cache_dir if cache_dir is not None else THUMB_CACHE_DIR
    v_dir = vault_cache_dir if vault_cache_dir is not None else (VAULT_DIR / ".cache" / "thumbs")
    removed, freed = _clear_single_cache_dir(main_dir)
    if include_vault:
        vr, vf = _clear_single_cache_dir(v_dir)
        removed += vr
        freed += vf
    if cache_dir is None and (include_vault or vault_cache_dir is None):
        with _PREVIEW_INDEX_LOCK:
            _PREVIEW_CACHE_INDEX.clear()
    stats = get_media_cache_stats(
        include_vault=include_vault,
        cache_dir=cache_dir,
        vault_cache_dir=vault_cache_dir,
    )
    return {"ok": True, "removed_files": removed, "freed_bytes": freed, **stats}


def has_cached_thumbnail(
    target: Path,
    width: int = 480,
    cache_dir: Path = THUMB_CACHE_DIR,
) -> bool:
    try:
        w = max(120, min(960, int(width)))
        bucket = 240 if w <= 300 else (480 if w <= 560 else 720)
        st = target.stat()
        key = hashlib.sha256(f"thumb2|{target}|{st.st_mtime_ns}|{st.st_size}|{bucket}".encode("utf-8")).hexdigest()[:24]
        cp = cache_dir / f"{key}.jpg"
        return cp.is_file() and cp.stat().st_size > 0
    except OSError:
        return False


def has_cached_video_preview(
    target: Path,
    cache_dir: Path = THUMB_CACHE_DIR,
    tile_w: Optional[int] = None,
    tile_h: Optional[int] = None,
) -> bool:
    try:
        cfg = load_media_settings()
        preset_w, preset_h, _wq, _wl, _pn = _resolve_preview_preset(cfg)
        tw = int(tile_w) if tile_w is not None else preset_w
        th = int(tile_h) if tile_h is not None else preset_h
        st = target.stat()
        key = hashlib.sha256(
            f"grid3|{target}|{st.st_mtime_ns}|{st.st_size}|{_preview_cfg_sig(cfg)}|{tw}x{th}".encode("utf-8")
        ).hexdigest()[:20]
        return _lookup_preview_cache(cache_dir, key) is not None
    except OSError:
        return False


_PREWARM_LOCK = threading.Lock()
_PREWARM_STATE: Dict[str, Any] = {
    "running": False,
    "cancel_requested": False,
    "source": None,
    "path": "",
    "recursive": True,
    "generate_thumbs": True,
    "generate_previews": True,
    "total": 0,
    "processed": 0,
    "generated_thumbs": 0,
    "generated_previews": 0,
    "skipped": 0,
    "errors": 0,
    "current_file": None,
    "started_at": None,
    "finished_at": None,
    "last_error": None,
}


def get_media_cache_prewarm_status() -> Dict[str, Any]:
    with _PREWARM_LOCK:
        return dict(_PREWARM_STATE)


def cancel_media_cache_prewarm() -> Dict[str, Any]:
    with _PREWARM_LOCK:
        if _PREWARM_STATE["running"]:
            _PREWARM_STATE["cancel_requested"] = True
        return dict(_PREWARM_STATE)


def _collect_media_files(root_dir: Path, recursive: bool, check_forbidden: bool) -> List[Path]:
    media_files: List[Path] = []
    valid_exts = _IMAGE_EXTS | _VIDEO_EXTS
    if recursive:
        for dirpath, dirnames, filenames in os.walk(root_dir, followlinks=False):
            dp = Path(dirpath)
            dirnames[:] = sorted(
                d for d in dirnames
                if not d.startswith(".") and not (check_forbidden and _is_forbidden(dp / d))
            )
            for fname in sorted(filenames):
                if fname.startswith("."):
                    continue
                fp = dp / fname
                if fp.suffix.lower() not in valid_exts:
                    continue
                try:
                    if fp.is_symlink() or not fp.is_file():
                        continue
                except OSError:
                    continue
                if check_forbidden and _is_forbidden(fp):
                    continue
                media_files.append(fp)
    else:
        try:
            with os.scandir(root_dir) as it:
                for item in sorted(it, key=lambda e: e.name.lower()):
                    if item.name.startswith("."):
                        continue
                    fp = Path(item.path)
                    if fp.suffix.lower() not in valid_exts:
                        continue
                    try:
                        if item.is_symlink() or not item.is_file(follow_symlinks=False):
                            continue
                    except OSError:
                        continue
                    if check_forbidden and _is_forbidden(fp):
                        continue
                    media_files.append(fp)
        except OSError:
            pass
    return media_files


def start_media_cache_prewarm(
    root_dir: Path,
    cache_dir: Path,
    source: str,
    display_path: str,
    recursive: bool = True,
    generate_thumbs: bool = True,
    generate_previews: bool = True,
    thumb_width: int = 480,
) -> Dict[str, Any]:
    if not root_dir.exists() or not root_dir.is_dir():
        raise HTTPException(status_code=404, detail="Pasta não encontrada.")
    if not generate_thumbs and not generate_previews:
        raise HTTPException(status_code=400, detail="Selecione pelo menos miniaturas ou prévias.")

    with _PREWARM_LOCK:
        if _PREWARM_STATE["running"]:
            raise HTTPException(status_code=409, detail="Já existe uma pré-geração em andamento.")
        _PREWARM_STATE.update({
            "running": True,
            "cancel_requested": False,
            "source": source,
            "path": display_path,
            "recursive": bool(recursive),
            "generate_thumbs": bool(generate_thumbs),
            "generate_previews": bool(generate_previews),
            "total": 0,
            "processed": 0,
            "generated_thumbs": 0,
            "generated_previews": 0,
            "skipped": 0,
            "errors": 0,
            "current_file": "Listando arquivos...",
            "started_at": int(time.time()),
            "finished_at": None,
            "last_error": None,
        })
        snapshot = dict(_PREWARM_STATE)

    def _worker() -> None:
        try:
            cache_dir.mkdir(parents=True, exist_ok=True)
            files = _collect_media_files(root_dir, recursive=recursive, check_forbidden=(source == "server"))
            with _PREWARM_LOCK:
                _PREWARM_STATE["total"] = len(files)
                _PREWARM_STATE["current_file"] = None

            for fp in files:
                with _PREWARM_LOCK:
                    if _PREWARM_STATE["cancel_requested"]:
                        _PREWARM_STATE["last_error"] = "Cancelado pelo administrador."
                        break
                    _PREWARM_STATE["current_file"] = fp.name

                ext = fp.suffix.lower()
                is_vid = ext in _VIDEO_EXTS
                try:
                    if generate_thumbs:
                        if has_cached_thumbnail(fp, width=thumb_width, cache_dir=cache_dir):
                            with _PREWARM_LOCK:
                                _PREWARM_STATE["skipped"] += 1
                        else:
                            generate_thumbnail_for_path(fp, width=thumb_width, cache_dir=cache_dir)
                            with _PREWARM_LOCK:
                                _PREWARM_STATE["generated_thumbs"] += 1

                    if generate_previews and is_vid:
                        with _PREWARM_LOCK:
                            if _PREWARM_STATE["cancel_requested"]:
                                _PREWARM_STATE["last_error"] = "Cancelado pelo administrador."
                                break
                        if has_cached_video_preview(fp, cache_dir=cache_dir):
                            with _PREWARM_LOCK:
                                _PREWARM_STATE["skipped"] += 1
                        else:
                            generate_video_preview_for_path(fp, cache_dir=cache_dir)
                            with _PREWARM_LOCK:
                                _PREWARM_STATE["generated_previews"] += 1
                except Exception as exc:
                    detail = getattr(exc, "detail", str(exc))
                    with _PREWARM_LOCK:
                        _PREWARM_STATE["errors"] += 1
                        _PREWARM_STATE["last_error"] = f"{fp.name}: {detail}"
                finally:
                    with _PREWARM_LOCK:
                        _PREWARM_STATE["processed"] += 1

                time.sleep(0.05)
        except Exception as exc:
            with _PREWARM_LOCK:
                _PREWARM_STATE["last_error"] = str(exc)
        finally:
            with _PREWARM_LOCK:
                _PREWARM_STATE["running"] = False
                _PREWARM_STATE["current_file"] = None
                _PREWARM_STATE["finished_at"] = int(time.time())

    threading.Thread(target=_worker, name="s9-cache-prewarm", daemon=True).start()
    return snapshot


def _probe_video_codec(target: Path) -> str:
    if not shutil.which("ffprobe"):
        return ""
    try:
        res = subprocess.run(
            [
                "ffprobe",
                "-v",
                "error",
                "-select_streams",
                "v:0",
                "-show_entries",
                "stream=codec_name",
                "-of",
                "default=noprint_wrappers=1:nokey=1",
                str(target),
            ],
            capture_output=True,
            text=True,
            timeout=3.0,
            check=False,
        )
        if res.returncode == 0:
            return (res.stdout or "").strip().lower()
    except Exception as _exc:
        logger.debug("Ignored exception in %s: %s", __name__, _exc)
    return ""


_VR_180_SBS_RE = re.compile(
    r"(?:^|[\s._\-\[\(])(vr[\s._-]?180|180[\s._-]?vr|180x180|180[\s._-]?sbs|sbs[\s._-]?180|180[\s._-]?lr|lr[\s._-]?180|180[\s._-]?3d|3d[\s._-]?180|hsbs|half[\s._-]?sbs|side[\s._-]?by[\s._-]?side|mkx200|fisheye190)(?:$|[\s._\-\]\)])",
    re.IGNORECASE,
)
_VR_360_TB_RE = re.compile(
    r"(?:^|[\s._\-\[\(])(360[\s._-]?tb|tb[\s._-]?360|360[\s._-]?ou|ou[\s._-]?360|360[\s._-]?3dv|360x360|top[\s._-]?bottom|over[\s._-]?under)(?:$|[\s._\-\]\)])",
    re.IGNORECASE,
)
_VR_360_SBS_RE = re.compile(
    r"(?:^|[\s._\-\[\(])(360[\s._-]?sbs|sbs[\s._-]?360|360[\s._-]?lr|lr[\s._-]?360)(?:$|[\s._\-\]\)])",
    re.IGNORECASE,
)
_VR_360_MONO_RE = re.compile(
    r"(?:^|[\s._\-\[\(])(vr[\s._-]?360|360[\s._-]?vr|360deg|360°|equirect|equirectangular|spherical|360[\s._-]?mono)(?:$|[\s._\-\]\)])",
    re.IGNORECASE,
)


def _detect_vr_projection(filename: str, side_data_list: List[Dict[str, Any]]) -> Optional[str]:
    proj_raw = ""
    stereo_raw = ""
    for sd in side_data_list or []:
        if not isinstance(sd, dict):
            continue
        sd_type = str(sd.get("side_data_type") or "").lower()
        if "spherical" in sd_type:
            proj_raw = str(sd.get("projection") or "equirectangular").lower()
        elif "stereo" in sd_type:
            stereo_raw = str(sd.get("type") or "").lower()

    if proj_raw:
        is_half = "half" in proj_raw or "180" in proj_raw
        is_sbs = "side by side" in stereo_raw or "sbs" in stereo_raw
        is_tb = "top and bottom" in stereo_raw or "top-bottom" in stereo_raw or "tb" in stereo_raw
        if is_half:
            return "180-sbs"
        if is_tb:
            return "360-tb"
        if is_sbs:
            return "360-sbs"
        return "360-mono"

    name = str(filename or "")
    if _VR_180_SBS_RE.search(name):
        return "180-sbs"
    if _VR_360_TB_RE.search(name):
        return "360-tb"
    if _VR_360_SBS_RE.search(name):
        return "360-sbs"
    if _VR_360_MONO_RE.search(name):
        return "360-mono"
    return None


def get_video_info(
    path_str: str,
    scope: str = "full",
    custom_root: Optional[str] = None,
) -> Dict[str, Any]:
    target = resolve_download_path(path_str, scope=scope, custom_root=custom_root)
    size = target.stat().st_size
    ext = target.suffix.lower()
    duration = 0.0
    width = 0
    height = 0
    video_codec = ""
    audio_codec = ""
    side_data_list: List[Dict[str, Any]] = []
    if shutil.which("ffprobe"):
        try:
            res = subprocess.run(
                [
                    "ffprobe",
                    "-v", "error",
                    "-analyzeduration", "200000",
                    "-probesize", "500000",
                    "-show_entries", "stream=codec_type,codec_name,width,height:stream_side_data:format=duration",
                    "-of", "json",
                    str(target),
                ],
                capture_output=True,
                text=True,
                timeout=4.0,
                check=False,
            )
            if res.returncode == 0 and res.stdout.strip():
                data = json.loads(res.stdout)
                raw_dur = (data.get("format") or {}).get("duration")
                if raw_dur is not None:
                    try:
                        duration = max(0.0, float(raw_dur))
                    except (TypeError, ValueError):
                        pass
                for s in data.get("streams") or []:
                    ctype = (s.get("codec_type") or "").lower()
                    if ctype == "video" and not video_codec:
                        video_codec = (s.get("codec_name") or "").lower()
                        width = int(s.get("width") or 0)
                        height = int(s.get("height") or 0)
                        sd_raw = s.get("side_data_list")
                        if isinstance(sd_raw, list):
                            side_data_list = sd_raw
                    elif ctype == "audio" and not audio_codec:
                        audio_codec = (s.get("codec_name") or "").lower()
        except Exception as _exc:
            logger.debug("Ignored exception in %s: %s", __name__, _exc)
    vr_projection = _detect_vr_projection(target.name, side_data_list)
    needs_compat = (
        ext in (".mkv", ".avi")
        or (bool(video_codec) and video_codec not in ("h264", "vp8", "vp9", "av1"))
        or (bool(audio_codec) and audio_codec not in ("", "aac", "mp3", "opus", "vorbis"))
    )
    return {
        "duration": duration,
        "width": width,
        "height": height,
        "video_codec": video_codec,
        "audio_codec": audio_codec,
        "size": size,
        "needs_compat": needs_compat,
        "vr_projection": vr_projection,
    }


def _kill_proc_quietly(proc: Optional[subprocess.Popen]) -> None:
    if proc is None:
        return
    try:
        if proc.poll() is None:
            proc.terminate()
            try:
                proc.wait(timeout=1.5)
            except subprocess.TimeoutExpired:
                proc.kill()
                proc.wait(timeout=1.0)
    except Exception as _exc:
        logger.debug("Ignored exception in %s: %s", __name__, _exc)
    try:
        if proc.stdout:
            proc.stdout.close()
    except Exception as _exc:
        logger.debug("Ignored exception in %s: %s", __name__, _exc)


def stream_compat_video(
    path_str: str,
    start: float = 0.0,
    scope: str = "full",
    custom_root: Optional[str] = None,
) -> StreamingResponse:
    global _ACTIVE_TRANSCODE_PROC
    if not shutil.which("ffmpeg"):
        raise HTTPException(status_code=503, detail="ffmpeg não está instalado no servidor.")
    target = resolve_download_path(path_str, scope=scope, custom_root=custom_root)

    # Cancela seek/stream anterior imediatamente para nunca retornar 429 ao pular minutos
    with _TRANSCODE_LOCK:
        old_proc = _ACTIVE_TRANSCODE_PROC
        _ACTIVE_TRANSCODE_PROC = None
    _kill_proc_quietly(old_proc)

    if not _TRANSCODE_SEM.acquire(timeout=3.0):
        raise HTTPException(
            status_code=429,
            detail="Já existe uma conversão de vídeo ao vivo em andamento. Tente novamente em instantes.",
        )

    proc: Optional[subprocess.Popen] = None
    try:
        vcodec = _probe_video_codec(target)
        cmd = [
            "ffmpeg", "-nostdin", "-hide_banner", "-loglevel", "error",
            "-fflags", "+fastseek+genpts",
        ]
        if start and start > 0:
            cmd += ["-noaccurate_seek", "-ss", f"{max(0.0, float(start)):.2f}"]
        cmd += ["-i", str(target)]
        if vcodec == "h264":
            # Remux quase sem custo de CPU (converte apenas o áudio para AAC)
            cmd += ["-c:v", "copy"]
        else:
            cmd += [
                "-c:v", "libx264",
                "-preset", "ultrafast",
                "-crf", "24",
                "-pix_fmt", "yuv420p",
                "-vf", "scale='min(1280,iw)':-2",
            ]
        cmd += [
            "-c:a", "aac",
            "-b:a", "128k",
            "-ac", "2",
            "-threads", "4",
            "-avoid_negative_ts", "make_zero",
            "-max_muxing_queue_size", "1024",
            "-movflags", "frag_keyframe+empty_moov+faststart",
            "-flush_packets", "1",
            "-f", "mp4",
            "pipe:1",
        ]
        proc = subprocess.Popen(
            cmd,
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            bufsize=128 * 1024,
        )
        with _TRANSCODE_LOCK:
            _ACTIVE_TRANSCODE_PROC = proc
    except Exception:
        _TRANSCODE_SEM.release()
        raise

    def _gen() -> Iterator[bytes]:
        global _ACTIVE_TRANSCODE_PROC
        try:
            assert proc is not None and proc.stdout is not None
            while True:
                chunk = proc.stdout.read(128 * 1024)
                if not chunk:
                    break
                yield chunk
        finally:
            with _TRANSCODE_LOCK:
                if _ACTIVE_TRANSCODE_PROC is proc:
                    _ACTIVE_TRANSCODE_PROC = None
            _kill_proc_quietly(proc)
            _TRANSCODE_SEM.release()

    return StreamingResponse(
        _gen(),
        media_type="video/mp4",
        headers={"Cache-Control": "no-store", "X-Accel-Buffering": "no"},
    )


def _is_suggest_blocked(path: Path) -> bool:
    if _is_forbidden(path):
        return True
    try:
        s = str(path.resolve())
    except OSError:
        s = str(path)
    for b in _SUGGEST_BLOCKED_DIRS:
        if s == b or s.startswith(b.rstrip("/") + "/"):
            return True
    return False


def _format_suggest_path(path: Path) -> str:
    try:
        rp = path.resolve()
    except OSError:
        rp = path
    try:
        rel = rp.relative_to(HOME_DIR)
        rel_str = str(rel)
        return "~" if rel_str == "." else f"~/{rel_str}"
    except ValueError:
        return str(rp)


def suggest_directories(
    prefix: str,
    scope: str = "full",
    custom_root: Optional[str] = None,
    limit: int = 15,
) -> List[str]:
    limit = max(1, min(50, int(limit)))
    root = _effective_root(scope, custom_root)
    raw = (prefix or "").strip()

    if not raw:
        base_dir = root if root is not None else HOME_DIR
        candidates: List[Path] = []
        if not _is_suggest_blocked(base_dir):
            candidates.append(base_dir)
        try:
            with os.scandir(base_dir) as it:
                subs = []
                for item in it:
                    if item.name.startswith("."):
                        continue
                    try:
                        if not item.is_dir(follow_symlinks=True):
                            continue
                    except OSError:
                        continue
                    p = base_dir / item.name
                    if not _is_suggest_blocked(p):
                        subs.append(p)
                subs.sort(key=lambda x: x.name.lower())
                candidates.extend(subs)
        except OSError:
            pass
        return [_format_suggest_path(p) for p in candidates[:limit]]

    trailing_slash = raw.endswith("/")
    if raw == "~":
        expanded = HOME_DIR
        trailing_slash = True
    elif raw.startswith("~/"):
        expanded = HOME_DIR / raw[2:]
    else:
        expanded = Path(raw)

    if not expanded.is_absolute():
        base = root if root is not None else HOME_DIR
        expanded = base / expanded

    results: List[str] = []
    seen = set()

    def _add(p: Path) -> None:
        if len(results) >= limit:
            return
        if _is_suggest_blocked(p):
            return
        if root is not None and not _is_inside(p, root):
            return
        fmt = _format_suggest_path(p)
        if fmt not in seen:
            seen.add(fmt)
            results.append(fmt)

    def _scan_children(directory: Path, partial_low: str, show_hidden: bool) -> None:
        if _is_suggest_blocked(directory):
            return
        if root is not None and not _is_inside(directory, root):
            return
        try:
            with os.scandir(directory) as it:
                matched: List[Path] = []
                for item in it:
                    name = item.name
                    if not show_hidden and name.startswith("."):
                        continue
                    if partial_low and not name.lower().startswith(partial_low):
                        continue
                    try:
                        if not item.is_dir(follow_symlinks=True):
                            continue
                    except OSError:
                        continue
                    matched.append(directory / name)
                matched.sort(key=lambda x: x.name.lower())
                for m in matched:
                    _add(m)
                    if len(results) >= limit:
                        break
        except OSError:
            pass

    if trailing_slash:
        try:
            resolved_dir = expanded.resolve()
        except OSError:
            resolved_dir = expanded
        if resolved_dir.is_dir():
            _scan_children(resolved_dir, "", show_hidden=False)
    else:
        partial = expanded.name
        parent_raw = expanded.parent
        try:
            parent_dir = parent_raw.resolve()
        except OSError:
            parent_dir = parent_raw
        show_hidden = partial.startswith(".")
        if parent_dir.is_dir():
            _scan_children(parent_dir, partial.lower(), show_hidden=show_hidden)
        # Se o próprio caminho já é uma pasta válida, inclui subpastas para facilitar navegação
        try:
            resolved_exact = expanded.resolve()
        except OSError:
            resolved_exact = expanded
        if resolved_exact.is_dir() and len(results) < limit:
            _scan_children(resolved_exact, "", show_hidden=False)

    return results[:limit]


def read_file_content(
    path_str: str,
    scope: str = "full",
    custom_root: Optional[str] = None,
    is_admin: bool = True,
) -> Dict[str, Any]:
    target = _resolve_path(path_str, scope=scope, custom_root=custom_root, is_admin=is_admin)
    if not target.exists() or not target.is_file():
        raise HTTPException(status_code=404, detail="Arquivo não encontrado.")
    size = target.stat().st_size
    if size > MAX_EDIT_BYTES:
        raise HTTPException(
            status_code=400, detail="Arquivo maior que 1 MB. Faça download para visualizar."
        )
    try:
        raw = target.read_bytes()
        if b"\x00" in raw[:4096]:
            raise HTTPException(status_code=400, detail="Arquivo binário não editável.")
        text = raw.decode("utf-8")
    except UnicodeDecodeError:
        raise HTTPException(status_code=400, detail="Arquivo não está em UTF-8 válido.")
    except PermissionError:
        raise HTTPException(status_code=403, detail="Sem permissão para ler este arquivo.")
    return {
        "path": str(target),
        "name": target.name,
        "size": size,
        "content": text,
    }


def write_file_content(
    path_str: str,
    content: str,
    scope: str = "full",
    custom_root: Optional[str] = None,
    is_admin: bool = True,
) -> Dict[str, Any]:
    target = _resolve_path(path_str, scope=scope, custom_root=custom_root, is_admin=is_admin)
    if not target.parent.is_dir():
        raise HTTPException(status_code=404, detail="Pasta de destino não existe.")
    data = content.encode("utf-8")
    if len(data) > MAX_EDIT_BYTES:
        raise HTTPException(status_code=400, detail="Conteúdo excede o limite de 1 MB.")

    existing_mode = None
    if target.exists():
        try:
            existing_mode = stat.S_IMODE(target.stat().st_mode)
        except OSError:
            pass

    fd, tmp_name = tempfile.mkstemp(prefix=f".{target.name}.", dir=str(target.parent))
    try:
        with os.fdopen(fd, "wb") as fh:
            fh.write(data)
            fh.flush()
            os.fsync(fh.fileno())
        if existing_mode is not None:
            os.chmod(tmp_name, existing_mode)
        os.replace(tmp_name, target)
    except PermissionError:
        if os.path.exists(tmp_name):
            os.unlink(tmp_name)
        raise HTTPException(status_code=403, detail="Sem permissão para gravar este arquivo.")
    except Exception:
        if os.path.exists(tmp_name):
            os.unlink(tmp_name)
        raise
    return {"ok": True, "path": str(target), "size": len(data)}


def make_directory(
    parent_path: str,
    name: str,
    scope: str = "full",
    custom_root: Optional[str] = None,
    is_admin: bool = True,
) -> Dict[str, Any]:
    parent = _resolve_path(parent_path, scope=scope, custom_root=custom_root, is_admin=is_admin)
    if not parent.is_dir():
        raise HTTPException(status_code=404, detail="Pasta pai não encontrada.")
    clean = _validate_single_name(name)
    new_dir = parent / clean
    if new_dir.exists():
        raise HTTPException(status_code=409, detail="Já existe um item com este nome.")
    try:
        new_dir.mkdir(parents=False, exist_ok=False)
    except PermissionError:
        raise HTTPException(status_code=403, detail="Sem permissão para criar pasta aqui.")
    return {"ok": True, "path": str(new_dir)}


def move_entry(
    source_str: str,
    destination_str: str,
    scope: str = "full",
    custom_root: Optional[str] = None,
    is_admin: bool = True,
) -> Dict[str, Any]:
    root = _effective_root(scope, custom_root)
    src = _resolve_path(source_str, scope=scope, custom_root=custom_root, is_admin=is_admin)
    dst = _resolve_path(destination_str, scope=scope, custom_root=custom_root, is_admin=is_admin)
    if _is_protected_root(src) or (root is not None and src == root):
        raise HTTPException(status_code=403, detail="Não é permitido mover ou renomear esta pasta raiz.")
    if not src.exists():
        raise HTTPException(status_code=404, detail="Item de origem não encontrado.")

    final_dst = dst / src.name if dst.is_dir() else dst
    if _is_forbidden_for_user(final_dst, is_admin=is_admin):
        raise HTTPException(status_code=403, detail="Destino protegido.")
    if root is not None and not _is_inside(final_dst, root):
        raise HTTPException(status_code=403, detail="Acesso restrito à sua pasta autorizada.")
    if final_dst == src:
        return {"ok": True, "path": str(final_dst)}
    if final_dst.exists() or final_dst.is_symlink():
        raise HTTPException(status_code=409, detail="Já existe um item com o nome de destino.")
    if not final_dst.parent.is_dir():
        raise HTTPException(status_code=404, detail="Pasta de destino não existe.")

    try:
        shutil.move(str(src), str(final_dst))
    except PermissionError:
        raise HTTPException(status_code=403, detail="Sem permissão para mover este item.")
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"Erro ao mover: {exc}")
    return {"ok": True, "path": str(final_dst)}


def delete_entry(
    path_str: str,
    scope: str = "full",
    custom_root: Optional[str] = None,
    permanent: bool = False,
    owner: str = "admin",
    is_admin: bool = True,
) -> Dict[str, Any]:
    root = _effective_root(scope, custom_root)
    target = _resolve_path(path_str, scope=scope, custom_root=custom_root, is_admin=is_admin)
    if _is_protected_root(target) or (root is not None and target == root):
        raise HTTPException(status_code=403, detail="Pasta protegida não pode ser excluída.")
    if not target.exists() and not target.is_symlink():
        raise HTTPException(status_code=404, detail="Item não encontrado.")
    if not permanent and not target.is_symlink():
        from . import trash_manager

        if trash_manager.is_trash_enabled():
            entry = trash_manager.move_to_trash(
                target, is_vault=False, owner=owner, original_path=str(target)
            )
            return {
                "ok": True,
                "deleted": str(target),
                "trashed": True,
                "trash_id": entry["id"],
                "expires_at": entry["expires_at"],
            }
    try:
        if target.is_symlink() or target.is_file():
            target.unlink()
        else:
            shutil.rmtree(target)
    except PermissionError:
        raise HTTPException(status_code=403, detail="Sem permissão para excluir este item.")
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"Erro ao excluir: {exc}")
    return {"ok": True, "deleted": str(target), "trashed": False}


def batch_move_entries(
    sources: List[str],
    destination_dir: str,
    scope: str = "full",
    custom_root: Optional[str] = None,
    is_admin: bool = True,
) -> Dict[str, Any]:
    dst = _resolve_path(destination_dir, scope=scope, custom_root=custom_root, is_admin=is_admin)
    if not dst.exists() or not dst.is_dir():
        raise HTTPException(status_code=404, detail="Pasta de destino não encontrada.")
    moved = 0
    errors: List[Dict[str, str]] = []
    seen = set()
    for raw_src in sources:
        if raw_src in seen:
            continue
        seen.add(raw_src)
        try:
            src = _resolve_path(raw_src, scope=scope, custom_root=custom_root, is_admin=is_admin)
            if src.is_dir() and (dst == src or _is_inside(dst, src)):
                raise HTTPException(
                    status_code=400,
                    detail="Não é possível mover uma pasta para dentro dela mesma.",
                )
            move_entry(raw_src, str(dst), scope=scope, custom_root=custom_root, is_admin=is_admin)
            moved += 1
        except HTTPException as exc:
            errors.append({"path": raw_src, "error": str(exc.detail)})
        except Exception as exc:
            errors.append({"path": raw_src, "error": str(exc)[:180]})
    return {
        "ok": len(errors) == 0,
        "moved": moved,
        "failed": len(errors),
        "errors": errors[:20],
    }


def batch_delete_entries(
    paths: List[str],
    scope: str = "full",
    custom_root: Optional[str] = None,
    permanent: bool = False,
    owner: str = "admin",
    is_admin: bool = True,
) -> Dict[str, Any]:
    deleted = 0
    trashed_count = 0
    errors: List[Dict[str, str]] = []
    seen = set()
    for raw_p in paths:
        if raw_p in seen:
            continue
        seen.add(raw_p)
        try:
            res = delete_entry(
                raw_p,
                scope=scope,
                custom_root=custom_root,
                permanent=permanent,
                owner=owner,
                is_admin=is_admin,
            )
            deleted += 1
            if res.get("trashed"):
                trashed_count += 1
        except HTTPException as exc:
            errors.append({"path": raw_p, "error": str(exc.detail)})
        except Exception as exc:
            errors.append({"path": raw_p, "error": str(exc)[:180]})
    return {
        "ok": len(errors) == 0,
        "deleted": deleted,
        "trashed": trashed_count > 0,
        "trashed_count": trashed_count,
        "failed": len(errors),
        "errors": errors[:20],
    }


async def stream_upload(
    target_dir_str: str,
    filename: str,
    request: Request,
    scope: str = "full",
    custom_root: Optional[str] = None,
    is_admin: bool = True,
) -> Dict[str, Any]:
    target_dir = _resolve_path(target_dir_str, scope=scope, custom_root=custom_root, is_admin=is_admin)
    if not target_dir.is_dir():
        raise HTTPException(status_code=404, detail="Pasta de destino não encontrada.")
    clean_name = _validate_single_name(filename)
    dest = target_dir / clean_name
    if _is_forbidden_for_user(dest, is_admin=is_admin):
        raise HTTPException(status_code=403, detail="Não é permitido sobrescrever este arquivo.")

    total = 0
    fd, tmp_name = tempfile.mkstemp(prefix=f".upload.{clean_name}.", dir=str(target_dir))
    try:
        with os.fdopen(fd, "wb") as fh:
            async for chunk in request.stream():
                if chunk:
                    fh.write(chunk)
                    total += len(chunk)
            fh.flush()
            os.fsync(fh.fileno())
        os.chmod(tmp_name, 0o644)
        os.replace(tmp_name, dest)
        enqueue_auto_cache_file(dest, cache_dir=THUMB_CACHE_DIR, file_mode=0o600)
    except PermissionError:
        if os.path.exists(tmp_name):
            os.unlink(tmp_name)
        raise HTTPException(status_code=403, detail="Sem permissão para enviar arquivo aqui.")
    except Exception as exc:
        if os.path.exists(tmp_name):
            os.unlink(tmp_name)
        raise HTTPException(status_code=500, detail=f"Erro no upload: {exc}")
    return {"ok": True, "path": str(dest), "name": clean_name, "size": total}


# --- Fila de cache automático em segundo plano (LRU) ---

_AUTO_CACHE_LOCK = threading.Lock()
_AUTO_CACHE_EVENT = threading.Event()
_AUTO_CACHE_DEQUE: "deque[Tuple[Path, Path, int]]" = deque()
_AUTO_CACHE_PENDING: set = set()
_AUTO_CACHE_STARTED = False
_AUTO_CACHE_MAX_QUEUE = 60


def _ensure_auto_cache_worker() -> None:
    global _AUTO_CACHE_STARTED
    with _AUTO_CACHE_LOCK:
        if _AUTO_CACHE_STARTED:
            return
        _AUTO_CACHE_STARTED = True
        t = threading.Thread(target=_auto_cache_worker_loop, daemon=True, name="auto-cache-lru")
        t.start()


def _auto_cache_worker_loop() -> None:
    while True:
        _AUTO_CACHE_EVENT.wait()
        while True:
            with _PREWARM_LOCK:
                prewarm_busy = bool(_PREWARM_STATE["running"])
            if prewarm_busy:
                time.sleep(2.0)
                continue
            with _AUTO_CACHE_LOCK:
                if not _AUTO_CACHE_DEQUE:
                    _AUTO_CACHE_EVENT.clear()
                    break
                fp, cache_dir, file_mode = _AUTO_CACHE_DEQUE.popleft()
                item_key = f"{cache_dir}:{fp}"
                _AUTO_CACHE_PENDING.discard(item_key)
            try:
                if not fp.is_file() or fp.is_symlink():
                    continue
                ext = fp.suffix.lower()
                if ext not in (_IMAGE_EXTS | _VIDEO_EXTS):
                    continue
                cache_dir.mkdir(parents=True, exist_ok=True)
                if not has_cached_thumbnail(fp, width=480, cache_dir=cache_dir):
                    generate_thumbnail_for_path(fp, width=480, cache_dir=cache_dir, file_mode=file_mode)
                if ext in _VIDEO_EXTS and not has_cached_video_preview(fp, cache_dir=cache_dir):
                    generate_video_preview_for_path(fp, cache_dir=cache_dir)
                _prune_thumb_cache(cache_dir=cache_dir)
            except Exception as _exc:
                logger.debug("Ignored exception in %s: %s", __name__, _exc)
            time.sleep(0.25)


def _enqueue_auto_cache_raw(fp: Path, cache_dir: Path, file_mode: int) -> bool:
    ext = fp.suffix.lower()
    if ext not in (_IMAGE_EXTS | _VIDEO_EXTS):
        return False
    if fp.name.startswith(".") or fp.name.endswith(".part"):
        return False
    item_key = f"{cache_dir}:{fp}"
    with _AUTO_CACHE_LOCK:
        if item_key in _AUTO_CACHE_PENDING or len(_AUTO_CACHE_DEQUE) >= _AUTO_CACHE_MAX_QUEUE:
            return False
        _AUTO_CACHE_PENDING.add(item_key)
        _AUTO_CACHE_DEQUE.append((fp, cache_dir, file_mode))
    _ensure_auto_cache_worker()
    _AUTO_CACHE_EVENT.set()
    return True


def enqueue_auto_cache_file(
    fp: Path,
    cache_dir: Path = THUMB_CACHE_DIR,
    file_mode: int = 0o600,
    force: bool = False,
) -> bool:
    if not force and not load_media_settings().get("auto_cache_new_files"):
        return False
    try:
        if not fp.is_file() or fp.is_symlink():
            return False
        if cache_dir == THUMB_CACHE_DIR and _is_forbidden(fp):
            return False
    except OSError:
        return False
    return _enqueue_auto_cache_raw(fp, cache_dir, file_mode)


def enqueue_auto_cache_folder(
    folder: Path,
    cache_dir: Path = THUMB_CACHE_DIR,
    file_mode: int = 0o600,
    limit: int = 24,
) -> int:
    if not load_media_settings().get("auto_cache_on_open"):
        return 0
    if not folder.is_dir():
        return 0
    candidates: List[Tuple[float, Path]] = []
    valid_exts = _IMAGE_EXTS | _VIDEO_EXTS
    try:
        with os.scandir(folder) as it:
            for item in it:
                name = item.name
                if name.startswith(".") or name.endswith(".part"):
                    continue
                fp = folder / name
                if fp.suffix.lower() not in valid_exts:
                    continue
                try:
                    if item.is_symlink() or not item.is_file(follow_symlinks=False):
                        continue
                    if cache_dir == THUMB_CACHE_DIR and _is_forbidden(fp):
                        continue
                    st = item.stat(follow_symlinks=False)
                except OSError:
                    continue
                candidates.append((st.st_mtime, fp))
    except OSError:
        return 0

    candidates.sort(key=lambda x: x[0], reverse=True)
    queued = 0
    for _mtime, fp in candidates:
        if queued >= limit:
            break
        ext = fp.suffix.lower()
        need_thumb = not has_cached_thumbnail(fp, width=480, cache_dir=cache_dir)
        need_prev = ext in _VIDEO_EXTS and not has_cached_video_preview(fp, cache_dir=cache_dir)
        if not need_thumb and not need_prev:
            continue
        if _enqueue_auto_cache_raw(fp, cache_dir, file_mode):
            queued += 1
    return queued


def scan_recent_media_for_auto_cache(max_age_sec: int = 600, max_enqueue: int = 12) -> int:
    """Detecta mídias novas (FTP/PocketMount/Transmission) quando auto_cache_new_files está ativo."""
    if not load_media_settings().get("auto_cache_new_files"):
        return 0
    dl_root = (HOME_DIR / "Downloads").resolve()
    if not dl_root.is_dir():
        return 0
    now = time.time()
    valid_exts = _IMAGE_EXTS | _VIDEO_EXTS
    queued = 0
    base_depth = len(dl_root.parts)
    try:
        for dirpath, dirnames, filenames in os.walk(dl_root, followlinks=False):
            dp = Path(dirpath)
            if len(dp.parts) - base_depth >= 3:
                dirnames[:] = []
            else:
                dirnames[:] = [d for d in dirnames if not d.startswith(".") and not _is_forbidden(dp / d)]
            for fname in filenames:
                if queued >= max_enqueue:
                    return queued
                if fname.startswith(".") or fname.endswith(".part"):
                    continue
                fp = dp / fname
                if fp.suffix.lower() not in valid_exts:
                    continue
                try:
                    if fp.is_symlink() or not fp.is_file():
                        continue
                    st = fp.stat()
                    age = now - st.st_mtime
                    if age > max_age_sec or age < 3.0:
                        continue
                except OSError:
                    continue
                if _is_forbidden(fp):
                    continue
                ext = fp.suffix.lower()
                need_thumb = not has_cached_thumbnail(fp, width=480, cache_dir=THUMB_CACHE_DIR)
                need_prev = ext in _VIDEO_EXTS and not has_cached_video_preview(fp, cache_dir=THUMB_CACHE_DIR)
                if not need_thumb and not need_prev:
                    continue
                if _enqueue_auto_cache_raw(fp, THUMB_CACHE_DIR, 0o600):
                    queued += 1
    except OSError:
        pass
    return queued
