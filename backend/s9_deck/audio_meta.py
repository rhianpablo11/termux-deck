"""Extração leve de metadados e capas de áudio (ID3/tags + capa da pasta + cache LRU).

Usa apenas stdlib + ffprobe/ffmpeg (se disponíveis) + Pillow para redimensionamento JPEG.
"""

from __future__ import annotations

import hashlib
import json
import logging
import os
import re
import shutil
import subprocess
import tempfile
import threading
from collections import OrderedDict
from pathlib import Path
from typing import Any, Dict, Optional, Tuple

logger = logging.getLogger(__name__)

_FOLDER_COVER_NAMES = ("cover", "folder", "capa", "front", "album", "artwork")
_FOLDER_COVER_EXTS = (".jpg", ".jpeg", ".png", ".webp")
_MAX_CACHE_ENTRIES = 512
_BRACKET_ID_RE = re.compile(r"\s*\[[^\]]{4,24}\]\s*$")

_LOCK = threading.RLock()
_META_CACHE: "OrderedDict[Tuple[str, int, int], Dict[str, Any]]" = OrderedDict()
_NO_COVER_CACHE: "OrderedDict[Tuple[str, int, int], bool]" = OrderedDict()


def _lru_put(cache: OrderedDict, key: Tuple[str, int, int], value: Any) -> None:
    cache[key] = value
    cache.move_to_end(key)
    while len(cache) > _MAX_CACHE_ENTRIES:
        cache.popitem(last=False)


def parse_filename_fallback(name: str) -> Tuple[str, str]:
    stem = Path(name).stem.strip()
    stem = _BRACKET_ID_RE.sub("", stem).strip()
    if " - " in stem:
        left, right = stem.split(" - ", 1)
        artist = left.strip()
        title = right.strip()
        if artist and title:
            return artist, title
    return "", stem or name


def find_folder_cover(target: Path) -> Optional[Path]:
    parent = target.parent
    try:
        candidates = list(os.scandir(parent))
    except OSError:
        return None
    best: Optional[Tuple[int, Path]] = None
    for entry in candidates:
        try:
            if not entry.is_file(follow_symlinks=False):
                continue
        except OSError:
            continue
        p = Path(entry.path)
        ext = p.suffix.lower()
        if ext not in _FOLDER_COVER_EXTS:
            continue
        stem = p.stem.lower()
        if stem in _FOLDER_COVER_NAMES:
            prio = _FOLDER_COVER_NAMES.index(stem)
            if best is None or prio < best[0]:
                best = (prio, p)
    return best[1] if best is not None else None


def extract_audio_info(target: Path) -> Dict[str, Any]:
    st = target.stat()
    cache_key = (str(target.resolve()), int(st.st_mtime_ns), int(st.st_size))
    with _LOCK:
        hit = _META_CACHE.get(cache_key)
        if hit is not None:
            _META_CACHE.move_to_end(cache_key)
            return dict(hit)

    fb_artist, fb_title = parse_filename_fallback(target.name)
    title = ""
    artist = ""
    album = ""
    genre = ""
    duration = 0.0
    has_embedded_cover = False

    if shutil.which("ffprobe"):
        try:
            res = subprocess.run(
                [
                    "ffprobe",
                    "-v",
                    "error",
                    "-show_entries",
                    "format=duration:format_tags=title,artist,album,album_artist,genre,date,track:stream=codec_type,disposition",
                    "-of",
                    "json",
                    str(target),
                ],
                capture_output=True,
                text=True,
                timeout=5,
                check=False,
            )
            if res.returncode == 0 and res.stdout:
                data = json.loads(res.stdout)
                fmt = data.get("format") or {}
                try:
                    duration = float(fmt.get("duration") or 0.0)
                except (TypeError, ValueError):
                    duration = 0.0
                raw_tags = fmt.get("tags") or {}
                tags = {str(k).lower(): str(v).strip() for k, v in raw_tags.items() if v is not None}
                title = tags.get("title", "")
                artist = tags.get("artist") or tags.get("album_artist", "")
                album = tags.get("album", "")
                genre = tags.get("genre", "")
                for stream in data.get("streams") or []:
                    disp = stream.get("disposition") or {}
                    if int(disp.get("attached_pic") or 0) == 1:
                        has_embedded_cover = True
                        break
        except Exception as exc:
            logger.debug("audio_meta ffprobe failed for %s: %s", target.name, exc)

    has_folder_cover = find_folder_cover(target) is not None
    info: Dict[str, Any] = {
        "title": title or fb_title,
        "artist": artist or fb_artist,
        "album": album,
        "genre": genre,
        "duration": round(max(0.0, duration), 2),
        "has_embedded_cover": has_embedded_cover,
        "has_folder_cover": has_folder_cover,
        "has_cover": bool(has_embedded_cover or has_folder_cover),
    }

    with _LOCK:
        _lru_put(_META_CACHE, cache_key, info)
    return dict(info)


def _save_folder_cover_jpeg(src: Path, tmp_out: Path) -> bool:
    try:
        from PIL import Image

        with Image.open(src) as im:
            im = im.convert("RGB")
            im.thumbnail((500, 500))
            im.save(tmp_out, format="JPEG", quality=85, optimize=True)
        return tmp_out.is_file() and tmp_out.stat().st_size > 0
    except Exception as exc:
        logger.debug("audio_meta Pillow cover convert failed for %s: %s", src.name, exc)
        if src.suffix.lower() in (".jpg", ".jpeg"):
            try:
                shutil.copyfile(src, tmp_out)
                return tmp_out.is_file() and tmp_out.stat().st_size > 0
            except OSError:
                return False
        return False


def _save_embedded_cover_jpeg(target: Path, tmp_out: Path) -> bool:
    if not shutil.which("ffmpeg"):
        return False
    try:
        res = subprocess.run(
            [
                "ffmpeg",
                "-y",
                "-v",
                "error",
                "-i",
                str(target),
                "-an",
                "-map",
                "0:v:0",
                "-frames:v",
                "1",
                "-vf",
                "scale='min(500,iw)':-2",
                "-q:v",
                "4",
                str(tmp_out),
            ],
            capture_output=True,
            timeout=6,
            check=False,
        )
        return res.returncode == 0 and tmp_out.is_file() and tmp_out.stat().st_size > 0
    except Exception as exc:
        logger.debug("audio_meta ffmpeg cover extract failed for %s: %s", target.name, exc)
        return False


def extract_audio_cover(
    target: Path,
    *,
    cache_dir: Path,
    file_mode: int = 0o644,
) -> Optional[Path]:
    st = target.stat()
    cache_key = (str(target.resolve()), int(st.st_mtime_ns), int(st.st_size))
    digest = hashlib.sha1(f"{cache_key[0]}|{cache_key[1]}|{cache_key[2]}".encode("utf-8")).hexdigest()[:20]
    out_path = cache_dir / f"audiocover_{digest}.jpg"

    if out_path.is_file() and out_path.stat().st_size > 0:
        return out_path

    with _LOCK:
        if cache_key in _NO_COVER_CACHE:
            _NO_COVER_CACHE.move_to_end(cache_key)
            return None

    cache_dir.mkdir(parents=True, exist_ok=True)
    fd, tmp_name = tempfile.mkstemp(prefix=".acover.", suffix=".jpg", dir=str(cache_dir))
    os.close(fd)
    tmp_out = Path(tmp_name)
    ok = False
    try:
        ok = _save_embedded_cover_jpeg(target, tmp_out)
        if not ok:
            folder_cov = find_folder_cover(target)
            if folder_cov is not None:
                ok = _save_folder_cover_jpeg(folder_cov, tmp_out)
        if ok:
            try:
                os.chmod(tmp_out, file_mode)
            except OSError:
                pass
            os.replace(tmp_out, out_path)
            return out_path
    finally:
        if tmp_out.exists():
            try:
                tmp_out.unlink()
            except OSError:
                pass

    with _LOCK:
        _lru_put(_NO_COVER_CACHE, cache_key, True)
    return None
