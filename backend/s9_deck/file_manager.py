import hashlib
import mimetypes
import os
import shutil
import stat
import subprocess
import tempfile
import threading
from pathlib import Path
from typing import Any, Dict, Iterator, List, Optional

from fastapi import HTTPException, Request
from fastapi.responses import StreamingResponse

from .config import AUTH_FILE, DECK_DIR, SECRETS_FILE

HOME_DIR = Path.home().resolve()
MEDIA_ROOT = (HOME_DIR / "Downloads" / "media").resolve()
VAULT_DIR = (DECK_DIR / "vault").resolve()
THUMB_CACHE_DIR = (DECK_DIR / "cache" / "thumbs").resolve()
_THUMB_MAX_CACHE_BYTES = 60 * 1024 * 1024  # 60 MB
_THUMB_SEM = threading.Semaphore(2)
_TRANSCODE_SEM = threading.Semaphore(1)
MAX_EDIT_BYTES = 1 * 1024 * 1024  # 1 MB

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


def _resolve_path(
    path_str: Optional[str], scope: str = "full", custom_root: Optional[str] = None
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

    if _is_forbidden(target):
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
        "protected": _is_protected_root(full_path),
    }


def list_directory(
    path_str: Optional[str],
    show_hidden: bool = False,
    scope: str = "full",
    custom_root: Optional[str] = None,
) -> Dict[str, Any]:
    root = _effective_root(scope, custom_root)
    target = _resolve_path(path_str, scope=scope, custom_root=custom_root)
    if not target.exists():
        raise HTTPException(status_code=404, detail="Pasta não encontrada.")
    if not target.is_dir():
        raise HTTPException(status_code=400, detail="O caminho informado não é uma pasta.")

    entries: List[Dict[str, Any]] = []
    try:
        with os.scandir(target) as it:
            for item in it:
                name = item.name
                if not show_hidden and name.startswith("."):
                    continue
                full_path = target / name
                if _is_forbidden(full_path):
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
                entries.append(build_entry_dict(full_path, name, st, is_symlink, is_dir))
    except PermissionError:
        raise HTTPException(status_code=403, detail="Sem permissão para listar esta pasta.")

    entries.sort(key=lambda e: (0 if e["is_dir"] else 1, e["name"].lower()))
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
    path_str: str, scope: str = "full", custom_root: Optional[str] = None
) -> Path:
    target = _resolve_path(path_str, scope=scope, custom_root=custom_root)
    if not target.exists() or not target.is_file():
        raise HTTPException(status_code=404, detail="Arquivo não encontrado.")
    return target


def build_etag(path: Path) -> str:
    st = path.stat()
    return f'"{st.st_mtime_ns}-{st.st_size}"'


def _prune_thumb_cache(cache_dir: Path = THUMB_CACHE_DIR, max_bytes: int = _THUMB_MAX_CACHE_BYTES) -> None:
    try:
        files = []
        total = 0
        with os.scandir(cache_dir) as it:
            for item in it:
                if not item.name.endswith(".jpg"):
                    continue
                try:
                    st = item.stat()
                    total += st.st_size
                    files.append((st.st_atime, st.st_size, Path(item.path)))
                except OSError:
                    continue
        if total <= max_bytes:
            return
        files.sort(key=lambda x: x[0])
        for _atime, sz, fp in files:
            try:
                fp.unlink()
                total -= sz
            except OSError:
                continue
            if total <= int(max_bytes * 0.75):
                break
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
    except Exception:
        pass
    return 0.0


def _run_ffmpeg_thumb(src: Path, out_tmp: Path, width: int, is_video: bool) -> bool:
    vf = f"scale='min({width},iw)':-2"
    attempts = (
        [
            ["-noaccurate_seek", "-ss", "1", "-i", str(src), "-an", "-sn", "-dn", "-threads", "2", "-vf", vf, "-q:v", "5", "-frames:v", "1"],
            ["-noaccurate_seek", "-ss", "0", "-i", str(src), "-an", "-sn", "-dn", "-threads", "2", "-vf", vf, "-q:v", "5", "-frames:v", "1"],
        ]
        if is_video
        else [["-i", str(src), "-vf", vf, "-q:v", "4", "-frames:v", "1"]]
    )
    for args in attempts:
        try:
            res = subprocess.run(
                ["ffmpeg", "-hide_banner", "-loglevel", "error", "-y", *args, str(out_tmp)],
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
    key = hashlib.sha256(f"{target}|{st.st_mtime_ns}|{st.st_size}|{bucket}".encode("utf-8")).hexdigest()[:24]
    cache_dir.mkdir(parents=True, exist_ok=True)
    cache_path = cache_dir / f"{key}.jpg"
    if cache_path.is_file() and cache_path.stat().st_size > 0:
        try:
            os.utime(cache_path, (os.stat(cache_path).st_atime, st.st_mtime))
        except OSError:
            pass
        return cache_path

    if not shutil.which("ffmpeg"):
        raise HTTPException(status_code=404, detail="ffmpeg indisponível para gerar miniaturas.")

    if not _THUMB_SEM.acquire(timeout=8.0):
        raise HTTPException(status_code=503, detail="Gerador de miniaturas ocupado.")

    tmp_name = None
    try:
        if cache_path.is_file() and cache_path.stat().st_size > 0:
            return cache_path
        fd, tmp_name = tempfile.mkstemp(prefix=".thumb.", suffix=".jpg", dir=str(cache_dir))
        os.close(fd)
        tmp_path = Path(tmp_name)
        ok = _run_ffmpeg_thumb(target, tmp_path, bucket, is_video=is_vid)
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
        _THUMB_SEM.release()


def generate_thumbnail(
    path_str: str,
    width: int = 480,
    scope: str = "full",
    custom_root: Optional[str] = None,
) -> Path:
    target = resolve_download_path(path_str, scope=scope, custom_root=custom_root)
    return generate_thumbnail_for_path(target, width=width, cache_dir=THUMB_CACHE_DIR, file_mode=0o600)


def _choose_preview_frames(duration: float) -> int:
    if duration < 30.0:
        return 6
    if duration < 300.0:
        return 10
    if duration < 1200.0:
        return 14
    return 18


def _run_ffmpeg_video_strip(
    src: Path,
    out_tmp: Path,
    duration: float,
    frames: int,
    tile_w: int = 240,
    tile_h: int = 136,
) -> bool:
    frame_count = max(1, int(frames))
    if duration >= 3.0:
        if frame_count == 1:
            timestamps = [duration * 0.5]
        else:
            timestamps = [
                duration * (0.08 + 0.84 * i / (frame_count - 1))
                for i in range(frame_count)
            ]
    elif duration > 0:
        timestamps = [max(0.0, duration * i / frame_count) for i in range(frame_count)]
    else:
        timestamps = [float(i) for i in range(frame_count)]

    cmd = ["ffmpeg", "-hide_banner", "-loglevel", "error", "-y", "-threads", "2"]
    filter_parts = []
    inputs_labels = []
    for idx, ts in enumerate(timestamps):
        cmd += ["-noaccurate_seek", "-ss", f"{ts:.2f}", "-i", str(src)]
        filter_parts.append(
            f"[{idx}:v]scale={tile_w}:{tile_h}:force_original_aspect_ratio=decrease,"
            f"pad={tile_w}:{tile_h}:(ow-iw)/2:(oh-ih)/2:black,setsar=1[v{idx}]"
        )
        inputs_labels.append(f"[v{idx}]")
    filter_complex = ";".join(filter_parts) + f";{''.join(inputs_labels)}hstack=inputs={len(timestamps)}[out]"
    cmd += [
        "-filter_complex", filter_complex,
        "-map", "[out]",
        "-an", "-sn", "-dn",
        "-frames:v", "1",
        "-q:v", "6",
        str(out_tmp),
    ]
    try:
        res = subprocess.run(cmd, capture_output=True, timeout=25, check=False)
        if res.returncode == 0 and out_tmp.is_file() and out_tmp.stat().st_size > 0:
            return True
    except Exception:
        pass
    # Fallback para container sem índice de seek: miniatura única em 0s
    return _run_ffmpeg_thumb(src, out_tmp, tile_w, is_video=True)


def generate_video_preview_for_path(
    target: Path,
    cache_dir: Path = THUMB_CACHE_DIR,
    frames: Optional[int] = None,
    tile_w: int = 240,
    tile_h: int = 136,
) -> Path:
    if not target.exists() or not target.is_file():
        raise HTTPException(status_code=404, detail="Vídeo não encontrado.")
    if target.suffix.lower() not in _VIDEO_EXTS:
        raise HTTPException(status_code=400, detail="Prévia disponível apenas para arquivos de vídeo.")

    duration = _probe_video_duration(target)
    frame_count = frames if frames is not None else _choose_preview_frames(duration)

    st = target.stat()
    key = hashlib.sha256(
        f"strip3|{target}|{st.st_mtime_ns}|{st.st_size}|{frame_count}|{tile_w}x{tile_h}".encode("utf-8")
    ).hexdigest()[:24]
    cache_dir.mkdir(parents=True, exist_ok=True)
    cache_path = cache_dir / f"{key}.jpg"
    if cache_path.is_file() and cache_path.stat().st_size > 0:
        return cache_path

    if not shutil.which("ffmpeg"):
        raise HTTPException(status_code=404, detail="ffmpeg indisponível para gerar prévia.")

    if not _THUMB_SEM.acquire(timeout=10.0):
        raise HTTPException(status_code=503, detail="Gerador de prévias ocupado.")

    tmp_name = None
    try:
        if cache_path.is_file() and cache_path.stat().st_size > 0:
            return cache_path
        fd, tmp_name = tempfile.mkstemp(prefix=".strip.", suffix=".jpg", dir=str(cache_dir))
        os.close(fd)
        tmp_path = Path(tmp_name)
        ok = _run_ffmpeg_video_strip(
            target,
            tmp_path,
            duration=duration,
            frames=frame_count,
            tile_w=tile_w,
            tile_h=tile_h,
        )
        if not ok:
            raise HTTPException(status_code=404, detail="Não foi possível gerar prévia do vídeo.")
        os.chmod(tmp_path, 0o600)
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
        _THUMB_SEM.release()


def generate_video_preview(
    path_str: str,
    scope: str = "full",
    custom_root: Optional[str] = None,
) -> Path:
    target = resolve_download_path(path_str, scope=scope, custom_root=custom_root)
    return generate_video_preview_for_path(target, cache_dir=THUMB_CACHE_DIR)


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
    except Exception:
        pass
    return ""


def stream_compat_video(
    path_str: str,
    start: float = 0.0,
    scope: str = "full",
    custom_root: Optional[str] = None,
) -> StreamingResponse:
    if not shutil.which("ffmpeg"):
        raise HTTPException(status_code=503, detail="ffmpeg não está instalado no servidor.")
    target = resolve_download_path(path_str, scope=scope, custom_root=custom_root)
    if not _TRANSCODE_SEM.acquire(timeout=2.0):
        raise HTTPException(
            status_code=429,
            detail="Já existe uma conversão de vídeo ao vivo em andamento. Feche o vídeo anterior primeiro.",
        )

    try:
        vcodec = _probe_video_codec(target)
        cmd = ["ffmpeg", "-hide_banner", "-loglevel", "error"]
        if start and start > 0:
            cmd += ["-ss", f"{max(0.0, float(start)):.2f}"]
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
            "-movflags", "frag_keyframe+empty_moov+faststart",
            "-f", "mp4",
            "pipe:1",
        ]
        proc = subprocess.Popen(
            cmd,
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            bufsize=64 * 1024,
        )
    except Exception:
        _TRANSCODE_SEM.release()
        raise

    def _gen() -> Iterator[bytes]:
        try:
            assert proc.stdout is not None
            while True:
                chunk = proc.stdout.read(64 * 1024)
                if not chunk:
                    break
                yield chunk
        finally:
            try:
                if proc.poll() is None:
                    proc.terminate()
                    try:
                        proc.wait(timeout=2.0)
                    except subprocess.TimeoutExpired:
                        proc.kill()
                        proc.wait(timeout=1.0)
            except Exception:
                pass
            try:
                if proc.stdout:
                    proc.stdout.close()
            except Exception:
                pass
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
    path_str: str, scope: str = "full", custom_root: Optional[str] = None
) -> Dict[str, Any]:
    target = _resolve_path(path_str, scope=scope, custom_root=custom_root)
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
    path_str: str, content: str, scope: str = "full", custom_root: Optional[str] = None
) -> Dict[str, Any]:
    target = _resolve_path(path_str, scope=scope, custom_root=custom_root)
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
    parent_path: str, name: str, scope: str = "full", custom_root: Optional[str] = None
) -> Dict[str, Any]:
    parent = _resolve_path(parent_path, scope=scope, custom_root=custom_root)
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
    source_str: str, destination_str: str, scope: str = "full", custom_root: Optional[str] = None
) -> Dict[str, Any]:
    root = _effective_root(scope, custom_root)
    src = _resolve_path(source_str, scope=scope, custom_root=custom_root)
    dst = _resolve_path(destination_str, scope=scope, custom_root=custom_root)
    if _is_protected_root(src) or (root is not None and src == root):
        raise HTTPException(status_code=403, detail="Não é permitido mover ou renomear esta pasta raiz.")
    if not src.exists():
        raise HTTPException(status_code=404, detail="Item de origem não encontrado.")

    final_dst = dst / src.name if dst.is_dir() else dst
    if _is_forbidden(final_dst):
        raise HTTPException(status_code=403, detail="Destino protegido.")
    if root is not None and not _is_inside(final_dst, root):
        raise HTTPException(status_code=403, detail="Acesso restrito à sua pasta autorizada.")
    if final_dst == src:
        return {"ok": True, "path": str(final_dst)}
    if final_dst.exists():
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
    path_str: str, scope: str = "full", custom_root: Optional[str] = None
) -> Dict[str, Any]:
    root = _effective_root(scope, custom_root)
    target = _resolve_path(path_str, scope=scope, custom_root=custom_root)
    if _is_protected_root(target) or (root is not None and target == root):
        raise HTTPException(status_code=403, detail="Pasta protegida não pode ser excluída.")
    if not target.exists() and not target.is_symlink():
        raise HTTPException(status_code=404, detail="Item não encontrado.")
    try:
        if target.is_symlink() or target.is_file():
            target.unlink()
        else:
            shutil.rmtree(target)
    except PermissionError:
        raise HTTPException(status_code=403, detail="Sem permissão para excluir este item.")
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"Erro ao excluir: {exc}")
    return {"ok": True, "deleted": str(target)}


async def stream_upload(
    target_dir_str: str,
    filename: str,
    request: Request,
    scope: str = "full",
    custom_root: Optional[str] = None,
) -> Dict[str, Any]:
    target_dir = _resolve_path(target_dir_str, scope=scope, custom_root=custom_root)
    if not target_dir.is_dir():
        raise HTTPException(status_code=404, detail="Pasta de destino não encontrada.")
    clean_name = _validate_single_name(filename)
    dest = target_dir / clean_name
    if _is_forbidden(dest):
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
    except PermissionError:
        if os.path.exists(tmp_name):
            os.unlink(tmp_name)
        raise HTTPException(status_code=403, detail="Sem permissão para enviar arquivo aqui.")
    except Exception as exc:
        if os.path.exists(tmp_name):
            os.unlink(tmp_name)
        raise HTTPException(status_code=500, detail=f"Erro no upload: {exc}")
    return {"ok": True, "path": str(dest), "name": clean_name, "size": total}
