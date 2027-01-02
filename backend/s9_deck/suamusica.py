"""Integração sob demanda com Sua Música (adaptado de music_metadata_complete).

Usa apenas stdlib + Pillow + ffmpeg + proteção anti-SSRF pré-redirect (_SAFE_URL_OPENER).
"""

from __future__ import annotations

import io
import json
import logging
import os
import re
import shutil
import subprocess
import tempfile
import threading
import time
import unicodedata
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Any, Dict, List, Optional

from fastapi import HTTPException

from . import audio_meta
from .downloader import _SAFE_URL_OPENER, _check_public_http_url

logger = logging.getLogger(__name__)

_UA = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
    "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36"
)
_HEADERS_HTML = {
    "User-Agent": _UA,
    "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
    "Accept-Language": "pt-BR,pt;q=0.9,en;q=0.8",
}
_HEADERS_JSON = {
    "User-Agent": _UA,
    "Accept": "application/json,text/plain,*/*",
    "Referer": "https://www.suamusica.com.br/",
}
_NEXT_DATA_RE = re.compile(
    r'<script[^>]+id=["\']__NEXT_DATA__["\'][^>]*>(.*?)</script>',
    re.IGNORECASE | re.DOTALL,
)

_BUILD_LOCK = threading.Lock()
_BUILD_CACHE: Dict[str, Any] = {"id": None, "ts": 0.0}
_BUILD_TTL = 1800.0


def normalizar_texto(txt: str) -> str:
    raw = str(txt or "").strip()
    nfkd = unicodedata.normalize("NFKD", raw)
    sem_acento = "".join(c for c in nfkd if not unicodedata.combining(c))
    limpo = re.sub(r"[^a-zA-Z0-9]+", " ", sem_acento).lower().strip()
    return limpo


def _fetch_text(url: str, headers: Dict[str, str], timeout: int = 10, max_bytes: int = 4 * 1024 * 1024) -> Optional[str]:
    try:
        clean = _check_public_http_url(url)
        req = urllib.request.Request(clean, headers=headers)
        with _SAFE_URL_OPENER.open(req, timeout=timeout) as resp:
            final_url = resp.geturl() or clean
            if final_url != clean:
                _check_public_http_url(final_url)
            raw = resp.read(max_bytes)
        return raw.decode("utf-8", errors="ignore")
    except Exception as exc:
        logger.debug("suamusica fetch failed for %s: %s", url, exc)
        return None


def _extrair_next_data(html: str) -> Optional[Dict[str, Any]]:
    m = _NEXT_DATA_RE.search(html or "")
    if not m:
        return None
    try:
        data = json.loads(m.group(1))
        return data if isinstance(data, dict) else None
    except Exception as exc:
        logger.debug("suamusica __NEXT_DATA__ parse failed: %s", exc)
        return None


def _get_build_id() -> Optional[str]:
    now = time.monotonic()
    with _BUILD_LOCK:
        if _BUILD_CACHE["id"] and (now - float(_BUILD_CACHE["ts"])) < _BUILD_TTL:
            return str(_BUILD_CACHE["id"])

    html = _fetch_text("https://www.suamusica.com.br/", _HEADERS_HTML, timeout=8)
    data = _extrair_next_data(html or "")
    build_id = data.get("buildId") if isinstance(data, dict) else None
    if isinstance(build_id, str) and build_id.strip():
        with _BUILD_LOCK:
            _BUILD_CACHE["id"] = build_id.strip()
            _BUILD_CACHE["ts"] = time.monotonic()
        return build_id.strip()
    return None


def _collect_album_dicts(obj: Any, out: List[Dict[str, Any]], depth: int = 0) -> None:
    if depth > 7 or len(out) > 120:
        return
    if isinstance(obj, list):
        for item in obj:
            _collect_album_dicts(item, out, depth + 1)
        return
    if not isinstance(obj, dict):
        return
    title = obj.get("title") or obj.get("name") or obj.get("nome")
    cover = (
        obj.get("cover")
        or obj.get("coverUrl")
        or obj.get("cover_url")
        or obj.get("image")
        or obj.get("thumb")
        or obj.get("picture")
    )
    slug = obj.get("slug") or obj.get("url") or obj.get("path")
    if isinstance(title, str) and title.strip() and isinstance(cover, str) and cover.startswith("http"):
        if slug or obj.get("artist") or obj.get("owner") or obj.get("author"):
            out.append(obj)
    for v in obj.values():
        if isinstance(v, (dict, list)):
            _collect_album_dicts(v, out, depth + 1)


def _extract_artist(d: Dict[str, Any]) -> str:
    for key in ("artist", "author", "owner", "user", "cantor", "banda", "profile"):
        val = d.get(key)
        if isinstance(val, str) and val.strip():
            return val.strip()
        if isinstance(val, dict):
            for sub in ("name", "nome", "title", "username", "login"):
                sv = val.get(sub)
                if isinstance(sv, str) and sv.strip():
                    return sv.strip()
    return ""


def _score_candidate(term_norm: str, title: str, artist: str) -> float:
    if not term_norm:
        return 0.5
    hay = normalizar_texto(f"{artist} {title}")
    if not hay:
        return 0.0
    if term_norm in hay:
        return 1.0
    tokens = [t for t in term_norm.split() if len(t) >= 2]
    if not tokens:
        return 0.2
    hits = sum(1 for t in tokens if t in hay)
    return round(hits / len(tokens), 3)


def search_suamusica(query: str, limit: int = 8) -> List[Dict[str, Any]]:
    clean_q = (query or "").strip()
    if len(clean_q) < 2:
        raise HTTPException(status_code=400, detail="Informe pelo menos 2 caracteres para buscar.")
    cap = max(1, min(20, int(limit)))
    encoded = urllib.parse.quote(clean_q)
    data: Optional[Dict[str, Any]] = None

    build_id = _get_build_id()
    if build_id:
        json_url = f"https://www.suamusica.com.br/_next/data/{build_id}/pt-BR/busca/{encoded}.json"
        raw_json = _fetch_text(json_url, _HEADERS_JSON, timeout=10)
        if raw_json:
            try:
                parsed = json.loads(raw_json)
                if isinstance(parsed, dict):
                    data = parsed
            except Exception as exc:
                logger.debug("suamusica JSON parse failed: %s", exc)

    if data is None:
        html_url = f"https://www.suamusica.com.br/busca/{encoded}"
        raw_html = _fetch_text(html_url, _HEADERS_HTML, timeout=12)
        if raw_html:
            data = _extrair_next_data(raw_html)

    if not data:
        return []

    raw_items: List[Dict[str, Any]] = []
    _collect_album_dicts(data, raw_items)
    term_norm = normalizar_texto(clean_q)
    seen = set()
    results: List[Dict[str, Any]] = []

    for d in raw_items:
        title = str(d.get("title") or d.get("name") or d.get("nome") or "").strip()
        artist = _extract_artist(d)
        cover_url = str(
            d.get("cover")
            or d.get("coverUrl")
            or d.get("cover_url")
            or d.get("image")
            or d.get("thumb")
            or d.get("picture")
            or ""
        ).strip()
        if not title or not cover_url.startswith(("http://", "https://")):
            continue
        dedup_key = (normalizar_texto(title), normalizar_texto(artist))
        if dedup_key in seen:
            continue
        seen.add(dedup_key)

        slug = str(d.get("slug") or d.get("url") or "").strip()
        album_url = ""
        if slug.startswith("http"):
            album_url = slug
        elif slug:
            owner_slug = ""
            for ok in ("owner", "user", "profile"):
                ov = d.get(ok)
                if isinstance(ov, dict) and isinstance(ov.get("username"), str):
                    owner_slug = ov["username"].strip("/")
                    break
            if owner_slug and "/" not in slug:
                album_url = f"https://www.suamusica.com.br/{owner_slug}/{slug.strip('/')}"
            else:
                album_url = f"https://www.suamusica.com.br/{slug.strip('/')}"

        genre = ""
        gv = d.get("genre") or d.get("style") or d.get("genero")
        if isinstance(gv, str):
            genre = gv.strip()
        elif isinstance(gv, dict) and isinstance(gv.get("name"), str):
            genre = gv["name"].strip()

        results.append(
            {
                "title": title,
                "artist": artist,
                "album": title,
                "cover_url": cover_url,
                "album_url": album_url,
                "genre": genre,
                "score": _score_candidate(term_norm, title, artist),
            }
        )

    results.sort(key=lambda x: x["score"], reverse=True)
    return results[:cap]


def convert_cover_jpeg(
    raw_bytes: bytes, max_size: int = 500, max_bytes: int = 150_000
) -> bytes:
    from PIL import Image

    with Image.open(io.BytesIO(raw_bytes)) as im:
        rgb = im.convert("RGB")
        rgb.thumbnail((max_size, max_size), Image.Resampling.LANCZOS)
        for q in (88, 82, 76, 70, 64, 58):
            buf = io.BytesIO()
            rgb.save(
                buf,
                format="JPEG",
                quality=q,
                progressive=False,
                optimize=True,
            )
            out = buf.getvalue()
            if len(out) <= max_bytes or q == 58:
                return out
    return raw_bytes


def download_cover_bytes(url: str, max_bytes: int = 8 * 1024 * 1024) -> bytes:
    clean = _check_public_http_url(url)
    req = urllib.request.Request(clean, headers={"User-Agent": _UA, "Referer": "https://www.suamusica.com.br/"})
    with _SAFE_URL_OPENER.open(req, timeout=12) as resp:
        final_url = resp.geturl() or clean
        if final_url != clean:
            _check_public_http_url(final_url)
        data = resp.read(max_bytes + 1)
    if len(data) > max_bytes:
        raise HTTPException(status_code=400, detail="Imagem de capa excedeu o limite de 8 MB.")
    return data


def _invalidate_audio_cache() -> None:
    with audio_meta._LOCK:
        audio_meta._META_CACHE.clear()
        audio_meta._NO_COVER_CACHE.clear()


def apply_suamusica_metadata(
    target: Path,
    *,
    title: str = "",
    artist: str = "",
    album: str = "",
    genre: str = "",
    cover_url: str = "",
    cover_bytes: Optional[bytes] = None,
    save_folder_cover: bool = True,
    write_id3: bool = True,
) -> Dict[str, Any]:
    if not target.is_file():
        raise HTTPException(status_code=404, detail="Arquivo de áudio não encontrado.")

    jpg_bytes: Optional[bytes] = None
    if cover_bytes:
        jpg_bytes = convert_cover_jpeg(cover_bytes)
    elif cover_url and cover_url.strip():
        raw_img = download_cover_bytes(cover_url.strip())
        jpg_bytes = convert_cover_jpeg(raw_img)

    folder_cover_saved = False
    folder_cover_path = ""
    if save_folder_cover and jpg_bytes:
        dest = target.parent / "capa.jpg"
        fd, tmp_name = tempfile.mkstemp(prefix=".capa.", suffix=".jpg", dir=str(target.parent))
        try:
            with os.fdopen(fd, "wb") as fh:
                fh.write(jpg_bytes)
                fh.flush()
            try:
                os.chmod(tmp_name, 0o644)
            except OSError:
                pass
            os.replace(tmp_name, dest)
            folder_cover_saved = True
            folder_cover_path = str(dest)
        finally:
            if os.path.exists(tmp_name):
                try:
                    os.unlink(tmp_name)
                except OSError:
                    pass

    id3_written = False
    if write_id3 and shutil.which("ffmpeg") and target.suffix.lower() in (".mp3", ".m4a", ".flac", ".ogg"):
        orig_mode = target.stat().st_mode & 0o777
        tmp_cov: Optional[Path] = None
        fd_out, tmp_out_name = tempfile.mkstemp(
            prefix=".tag.", suffix=target.suffix.lower(), dir=str(target.parent)
        )
        os.close(fd_out)
        tmp_out = Path(tmp_out_name)
        try:
            cmd = ["ffmpeg", "-y", "-v", "error", "-i", str(target)]
            can_embed = bool(jpg_bytes) and target.suffix.lower() in (".mp3", ".m4a")
            if can_embed and jpg_bytes:
                fd_c, tmp_cov_name = tempfile.mkstemp(prefix=".tcov.", suffix=".jpg", dir=str(target.parent))
                with os.fdopen(fd_c, "wb") as cfh:
                    cfh.write(jpg_bytes)
                tmp_cov = Path(tmp_cov_name)
                cmd.extend(["-i", str(tmp_cov), "-map", "0:a:0", "-map", "1:v:0", "-disposition:v:0", "attached_pic"])
            else:
                cmd.extend(["-map", "0:a:0"])
            cmd.extend(["-c", "copy"])
            if target.suffix.lower() == ".mp3":
                cmd.extend(["-id3v2_version", "3", "-metadata:s:v", "title=Album cover", "-metadata:s:v", "comment=Cover (front)"])
            if title.strip():
                cmd.extend(["-metadata", f"title={title.strip()}"])
            if artist.strip():
                cmd.extend(["-metadata", f"artist={artist.strip()}"])
            if album.strip():
                cmd.extend(["-metadata", f"album={album.strip()}"])
            if genre.strip():
                cmd.extend(["-metadata", f"genre={genre.strip()}"])
            cmd.append(str(tmp_out))

            res = subprocess.run(cmd, capture_output=True, text=True, timeout=25, check=False)
            if res.returncode == 0 and tmp_out.is_file() and tmp_out.stat().st_size > 0:
                try:
                    os.chmod(tmp_out, orig_mode)
                except OSError:
                    pass
                os.replace(tmp_out, target)
                id3_written = True
            else:
                logger.debug("suamusica ffmpeg tag failed for %s: %s", target.name, res.stderr[:300])
        except Exception as exc:
            logger.debug("suamusica id3 write exception for %s: %s", target.name, exc)
        finally:
            if tmp_cov and tmp_cov.exists():
                try:
                    tmp_cov.unlink()
                except OSError:
                    pass
            if tmp_out.exists():
                try:
                    tmp_out.unlink()
                except OSError:
                    pass

    # Remove stale cached cover thumbnails for this file so next load reflects the new artwork
    try:
        from .file_manager import THUMB_CACHE_DIR

        if THUMB_CACHE_DIR.is_dir():
            for f in os.scandir(THUMB_CACHE_DIR):
                if f.name.startswith("audiocover_"):
                    try:
                        os.unlink(f.path)
                    except OSError:
                        pass
    except Exception as exc:
        logger.debug("suamusica cache clear skipped: %s", exc)

    _invalidate_audio_cache()
    return {
        "ok": True,
        "folder_cover_saved": folder_cover_saved,
        "folder_cover_path": folder_cover_path,
        "id3_written": id3_written,
    }
