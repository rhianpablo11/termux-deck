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
from typing import Any, Dict, List, Optional, Tuple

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

_AUDIO_EXTS = {".mp3", ".m4a", ".flac", ".ogg", ".opus", ".aac", ".wav"}
_RESERVED_FIRST_SEGMENTS = {
    "busca",
    "noticias",
    "noticia",
    "playlist",
    "playlists",
    "perfil",
    "video",
    "videos",
    "top",
    "generos",
    "genero",
    "login",
    "cadastro",
    "sobre",
    "contato",
    "privacidade",
    "termos",
    "_next",
    "api",
}
_BAD_COVER_TOKENS = ("/news/", "/avatar", "/perfil", "pl_cover")
_SKIP_DICT_KEYS = {
    "news",
    "latestNews",
    "recommendedNews",
    "profiles",
    "users",
    "playlists",
    "userVideos",
    "header",
    "messages",
}

_BUILD_LOCK = threading.Lock()
_BUILD_CACHE: Dict[str, Any] = {"id": None, "ts": 0.0}
_BUILD_TTL = 1800.0


def normalizar_texto(txt: str) -> str:
    raw = str(txt or "").strip()
    nfkd = unicodedata.normalize("NFKD", raw)
    sem_acento = "".join(c for c in nfkd if not unicodedata.combining(c))
    limpo = re.sub(r"[^a-zA-Z0-9]+", " ", sem_acento).lower().strip()
    return limpo


def clean_folder_query(name: str) -> str:
    """Limpa sufixos ruidosos de nomes de pastas de CD para melhorar busca no Sua Música."""
    s = str(name or "").strip()
    s = re.sub(r"\[[^\]]*\]", " ", s)
    s = re.sub(r"\((?:19|20)\d{2}\)", " ", s)
    s = re.sub(r"@[A-Za-z0-9_.\-]+", " ", s)
    s = re.sub(r"\b(?:cd|album|promocional|oficial|ao\s+vivo|vol\.?\s*\d+|completo|mp3|320\s*kbps)\b", " ", s, flags=re.IGNORECASE)
    s = re.sub(r"[_\-]+", " ", s)
    s = re.sub(r"\s+", " ", s).strip()
    return s


def sanitize_filename(name: str, fallback: str = "arquivo") -> str:
    s = str(name or "").strip()
    s = re.sub(r'[<>:"/\\|?*\x00-\x1f]', " ", s)
    s = re.sub(r"\s+", " ", s).strip(" .")
    return s[:120] if s else fallback


def _resolve_best_cover_url(cover_url: str, album_url: str = "") -> str:
    """Usa bigCover (500x500 assinado) quando album_url está disponível, preservando HMAC."""
    u = str(cover_url or "").strip()
    a_url = str(album_url or "").strip()
    if a_url and is_suamusica_album_url(a_url):
        try:
            alb = fetch_suamusica_album(a_url)
            bc = str(alb.get("cover_url") or "").strip()
            if bc.startswith("http"):
                return bc
        except Exception as exc:
            logger.debug("suamusica bigCover lookup fallback to %s: %s", u, exc)
    return u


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


def _looks_like_album_dict(d: Dict[str, Any]) -> bool:
    title = d.get("title") or d.get("name") or d.get("nome")
    cover = (
        d.get("bigCover")
        or d.get("cover")
        or d.get("coverUrl")
        or d.get("cover_url")
        or d.get("image")
        or d.get("thumb")
        or d.get("picture")
    )
    if not (isinstance(title, str) and title.strip() and isinstance(cover, str) and cover.startswith("http")):
        return False
    cover_low = cover.lower()
    if any(tok in cover_low for tok in _BAD_COVER_TOKENS):
        return False
    # Ignore news objects that may slip into generic traversals
    if "publicationDate" in d or "publishDate" in d or "description" in d and "slug" in d and "username" not in d and "userName" not in d:
        return False
    if str(d.get("type") or "").lower() in ("news", "playlist", "profile", "video"):
        return False
    slug = d.get("slug") or d.get("url") or d.get("path")
    has_owner = any(k in d and d.get(k) for k in ("username", "userName", "ownerId", "artist", "artistName", "owner"))
    return bool(slug and has_owner)


def _collect_album_dicts(data: Dict[str, Any]) -> List[Dict[str, Any]]:
    out: List[Dict[str, Any]] = []
    pp = data.get("props", {}).get("pageProps") if isinstance(data.get("props"), dict) else None
    if not isinstance(pp, dict):
        pp = data.get("pageProps") if isinstance(data.get("pageProps"), dict) else data

    # 1. Known priority album lists from Sua Música Next.js search pages
    if isinstance(pp, dict):
        priority_lists: List[Any] = [pp.get("albums"), pp.get("recommendedAlbums")]
        resp_mob = pp.get("responseMobile")
        if isinstance(resp_mob, dict):
            carousel = resp_mob.get("carousel")
            if isinstance(carousel, dict):
                priority_lists.append(carousel.get("items"))
            priority_lists.append(resp_mob.get("items"))
        for lst in priority_lists:
            if isinstance(lst, list):
                for item in lst:
                    if isinstance(item, dict) and _looks_like_album_dict(item):
                        out.append(item)

    if out:
        return out

    # 2. Safe recursive fallback skipping news/profiles/users/playlists keys
    def _walk(obj: Any, depth: int = 0) -> None:
        if depth > 6 or len(out) > 100:
            return
        if isinstance(obj, list):
            for item in obj:
                _walk(item, depth + 1)
            return
        if not isinstance(obj, dict):
            return
        if _looks_like_album_dict(obj):
            out.append(obj)
            return
        for k, v in obj.items():
            if k in _SKIP_DICT_KEYS:
                continue
            if isinstance(v, (dict, list)):
                _walk(v, depth + 1)

    _walk(pp, 0)
    return out


def _extract_artist(d: Dict[str, Any], title: str = "") -> str:
    title_norm = normalizar_texto(title)
    for key in ("nome", "artistName", "artist", "author", "cantor", "banda", "owner", "user", "profile", "name"):
        val = d.get(key)
        cand = ""
        if isinstance(val, str) and val.strip():
            cand = val.strip()
        elif isinstance(val, dict):
            for sub in ("nome", "name", "title", "username", "login"):
                sv = val.get(sub)
                if isinstance(sv, str) and sv.strip():
                    cand = sv.strip()
                    break
        if cand and normalizar_texto(cand) != title_norm:
            return cand

    # Split "Artista - Nome do Álbum" when artist field is absent
    if title and " - " in title:
        left = title.split(" - ", 1)[0].strip()
        if 2 <= len(left) <= 60:
            return left

    for key in ("userName", "username"):
        val = d.get(key)
        if isinstance(val, str) and val.strip():
            return val.strip()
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

    raw_items = _collect_album_dicts(data)
    term_norm = normalizar_texto(clean_q)
    seen = set()
    results: List[Dict[str, Any]] = []

    for d in raw_items:
        title = str(d.get("title") or d.get("name") or d.get("nome") or "").strip()
        artist = _extract_artist(d, title=title)
        raw_cover = str(
            d.get("bigCover")
            or d.get("cover")
            or d.get("coverUrl")
            or d.get("cover_url")
            or d.get("image")
            or d.get("thumb")
            or d.get("picture")
            or ""
        ).strip()
        if not title or not raw_cover.startswith(("http://", "https://")):
            continue
        if any(tok in raw_cover.lower() for tok in _BAD_COVER_TOKENS):
            continue
        cover_url = raw_cover

        dedup_key = (normalizar_texto(title), normalizar_texto(artist))
        if dedup_key in seen:
            continue
        seen.add(dedup_key)

        slug = str(d.get("slug") or d.get("url") or "").strip()
        owner_slug = str(d.get("userName") or d.get("username") or "").strip("/")
        if not owner_slug:
            for ok in ("owner", "user", "profile"):
                ov = d.get(ok)
                if isinstance(ov, dict) and isinstance(ov.get("username"), str):
                    owner_slug = ov["username"].strip("/")
                    break

        album_url = ""
        if slug.startswith("http"):
            album_url = slug
        elif slug:
            if owner_slug and "/" not in slug:
                album_url = f"https://www.suamusica.com.br/{owner_slug}/{slug.strip('/')}"
            else:
                album_url = f"https://www.suamusica.com.br/{slug.strip('/')}"

        genre = ""
        gv = d.get("catName") or d.get("genre") or d.get("style") or d.get("genero")
        if isinstance(gv, str):
            genre = gv.strip()
        elif isinstance(gv, dict) and isinstance(gv.get("name"), str):
            genre = gv["name"].strip()

        try:
            track_count = int(d.get("totalSongs") or d.get("musics") or 0)
        except (TypeError, ValueError):
            track_count = 0

        results.append(
            {
                "title": title,
                "artist": artist,
                "album": title,
                "cover_url": cover_url,
                "album_url": album_url,
                "genre": genre,
                "track_count": track_count,
                "score": _score_candidate(term_norm, title, artist),
            }
        )

    results.sort(key=lambda x: x["score"], reverse=True)
    return results[:cap]


def is_suamusica_album_url(url: str) -> bool:
    """Retorna True se a URL apontar para uma página de CD/álbum no Sua Música."""
    try:
        parsed = urllib.parse.urlparse(str(url or "").strip())
    except Exception:
        return False
    if parsed.scheme not in ("http", "https"):
        return False
    host = (parsed.hostname or "").lower()
    if host not in ("suamusica.com.br", "www.suamusica.com.br", "m.suamusica.com.br"):
        return False
    segs = [s for s in parsed.path.strip("/").split("/") if s]
    if len(segs) != 2:
        return False
    if segs[0].lower() in _RESERVED_FIRST_SEGMENTS:
        return False
    return True


def fetch_suamusica_album(url: str) -> Dict[str, Any]:
    """Extrai metadados completos e lista de faixas de uma página pública de álbum do Sua Música."""
    clean = _check_public_http_url(url)
    if not is_suamusica_album_url(clean):
        raise HTTPException(status_code=400, detail="URL não parece ser uma página de álbum do Sua Música.")

    html = _fetch_text(clean, _HEADERS_HTML, timeout=14, max_bytes=6 * 1024 * 1024)
    data = _extrair_next_data(html or "")
    if not data:
        raise HTTPException(
            status_code=502,
            detail="Não foi possível ler os dados do álbum no Sua Música.",
        )

    pp = data.get("props", {}).get("pageProps") if isinstance(data.get("props"), dict) else {}
    alb = pp.get("album") if isinstance(pp, dict) else None
    if not isinstance(alb, dict) or not alb.get("title"):
        raise HTTPException(
            status_code=404,
            detail="Álbum não encontrado no Sua Música.",
        )

    title = str(alb.get("title") or "").strip()
    artist = _extract_artist(alb, title=title)
    genre = str(alb.get("catName") or alb.get("genre") or "").strip()
    cover_url = str(alb.get("bigCover") or alb.get("cover") or "").strip()
    username = str(alb.get("userName") or alb.get("username") or "").strip("/")
    slug = str(alb.get("slug") or "").strip("/")
    album_url = (
        f"https://www.suamusica.com.br/{username}/{slug}"
        if username and slug
        else str(alb.get("shareUrl") or clean)
    )
    try:
        size = int(alb.get("size") or 0)
    except (TypeError, ValueError):
        size = 0

    raw_files = alb.get("files") if isinstance(alb.get("files"), list) else []
    tracks: List[Dict[str, Any]] = []
    for idx, rf in enumerate(raw_files, start=1):
        if not isinstance(rf, dict):
            continue
        t_name = str(rf.get("file") or rf.get("title") or f"Faixa {idx:02d}").strip()
        tracks.append(
            {
                "index": idx,
                "title": t_name,
                "url": str(rf.get("path") or "").strip(),
                "filename": f"{idx:02d} - {sanitize_filename(t_name, f'Faixa {idx:02d}')}.mp3",
            }
        )

    return {
        "id": alb.get("id"),
        "title": title,
        "artist": artist,
        "genre": genre,
        "cover_url": cover_url,
        "size": size,
        "slug": slug,
        "username": username,
        "album_url": album_url,
        "zip_name": str(alb.get("file") or ""),
        "is_downloadable": bool(alb.get("isDownloadable", True)),
        "track_count": len(tracks),
        "tracks": tracks,
    }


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


def _save_folder_cover_atomic(folder: Path, jpg_bytes: bytes) -> str:
    dest = folder / "capa.jpg"
    fd, tmp_name = tempfile.mkstemp(prefix=".capa.", suffix=".jpg", dir=str(folder))
    try:
        with os.fdopen(fd, "wb") as fh:
            fh.write(jpg_bytes)
            fh.flush()
        try:
            os.chmod(tmp_name, 0o644)
        except OSError:
            pass
        os.replace(tmp_name, dest)
        return str(dest)
    finally:
        if os.path.exists(tmp_name):
            try:
                os.unlink(tmp_name)
            except OSError:
                pass


def _write_id3_with_ffmpeg(
    target: Path,
    *,
    jpg_bytes: Optional[bytes],
    title: str = "",
    artist: str = "",
    album: str = "",
    genre: str = "",
) -> bool:
    if not shutil.which("ffmpeg") or target.suffix.lower() not in (".mp3", ".m4a", ".flac", ".ogg"):
        return False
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
            cmd.extend(
                [
                    "-id3v2_version",
                    "3",
                    "-metadata:s:v",
                    "title=Album cover",
                    "-metadata:s:v",
                    "comment=Cover (front)",
                ]
            )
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
            return True
        logger.debug("suamusica ffmpeg tag failed for %s: %s", target.name, res.stderr[:300])
        return False
    except Exception as exc:
        logger.debug("suamusica id3 write exception for %s: %s", target.name, exc)
        return False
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


def _clear_audiocover_thumbs() -> None:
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


def apply_suamusica_metadata(
    target: Path,
    *,
    title: str = "",
    artist: str = "",
    album: str = "",
    genre: str = "",
    cover_url: str = "",
    album_url: str = "",
    cover_bytes: Optional[bytes] = None,
    save_folder_cover: bool = True,
    write_id3: bool = True,
) -> Dict[str, Any]:
    if not target.is_file():
        raise HTTPException(status_code=404, detail="Arquivo de áudio não encontrado.")

    jpg_bytes: Optional[bytes] = None
    if cover_bytes:
        jpg_bytes = convert_cover_jpeg(cover_bytes)
    elif (cover_url and cover_url.strip()) or (album_url and album_url.strip()):
        best_url = _resolve_best_cover_url(cover_url, album_url)
        if best_url:
            raw_img = download_cover_bytes(best_url)
            jpg_bytes = convert_cover_jpeg(raw_img)

    folder_cover_saved = False
    folder_cover_path = ""
    if save_folder_cover and jpg_bytes:
        folder_cover_path = _save_folder_cover_atomic(target.parent, jpg_bytes)
        folder_cover_saved = True

    id3_written = False
    if write_id3:
        id3_written = _write_id3_with_ffmpeg(
            target,
            jpg_bytes=jpg_bytes,
            title=title,
            artist=artist,
            album=album,
            genre=genre,
        )

    _clear_audiocover_thumbs()
    _invalidate_audio_cache()
    return {
        "ok": True,
        "folder_cover_saved": folder_cover_saved,
        "folder_cover_path": folder_cover_path,
        "id3_written": id3_written,
        "updated_tracks": 1 if id3_written else 0,
        "total_tracks": 1,
    }


def apply_suamusica_to_folder(
    folder: Path,
    *,
    artist: str = "",
    album: str = "",
    genre: str = "",
    cover_url: str = "",
    album_url: str = "",
    cover_bytes: Optional[bytes] = None,
    save_folder_cover: bool = True,
    write_id3: bool = True,
) -> Dict[str, Any]:
    """Salva capa.jpg (500x500 Baseline <=150KB) e aplica tags ID3v2.3 + capa em todas as faixas da pasta."""
    if not folder.is_dir():
        raise HTTPException(status_code=404, detail="Pasta de áudio não encontrada.")

    jpg_bytes: Optional[bytes] = None
    if cover_bytes:
        jpg_bytes = convert_cover_jpeg(cover_bytes)
    elif (cover_url and cover_url.strip()) or (album_url and album_url.strip()):
        best_url = _resolve_best_cover_url(cover_url, album_url)
        if best_url:
            raw_img = download_cover_bytes(best_url)
            jpg_bytes = convert_cover_jpeg(raw_img)

    folder_cover_saved = False
    folder_cover_path = ""
    if save_folder_cover and jpg_bytes:
        folder_cover_path = _save_folder_cover_atomic(folder, jpg_bytes)
        folder_cover_saved = True

    audio_files = sorted(
        (
            Path(e.path)
            for e in os.scandir(folder)
            if not e.name.startswith(".") and e.is_file(follow_symlinks=False) and Path(e.name).suffix.lower() in _AUDIO_EXTS
        ),
        key=lambda p: p.name.lower(),
    )

    updated = 0
    if write_id3:
        for fp in audio_files:
            if _write_id3_with_ffmpeg(
                fp,
                jpg_bytes=jpg_bytes,
                title="",  # preserva título individual de cada faixa
                artist=artist,
                album=album,
                genre=genre,
            ):
                updated += 1

    _clear_audiocover_thumbs()
    _invalidate_audio_cache()
    return {
        "ok": True,
        "folder_cover_saved": folder_cover_saved,
        "folder_cover_path": folder_cover_path,
        "id3_written": updated > 0,
        "updated_tracks": updated,
        "total_tracks": len(audio_files),
    }


def _collect_audio_folders(root_dir: Path, *, recursive: bool, is_admin: bool) -> List[Path]:
    from .file_manager import _is_forbidden_for_user
    from .vault import VAULT_DIR

    vdir = VAULT_DIR.resolve()
    folders: List[Path] = []
    seen = set()

    def _has_direct_audio(d: Path) -> bool:
        try:
            for e in os.scandir(d):
                if e.name.startswith("."):
                    continue
                if e.is_file(follow_symlinks=False) and Path(e.name).suffix.lower() in _AUDIO_EXTS:
                    return True
        except OSError:
            return False
        return False

    def _walk(cur: Path, depth: int) -> None:
        if depth > 6 or len(folders) >= 500:
            return
        try:
            resolved = cur.resolve()
        except OSError:
            return
        if resolved in seen:
            return
        seen.add(resolved)
        if resolved == vdir or vdir in resolved.parents:
            return
        if _is_forbidden_for_user(resolved, is_admin=is_admin):
            return
        if _has_direct_audio(resolved):
            folders.append(resolved)
        if not recursive:
            return
        try:
            entries = sorted(os.scandir(resolved), key=lambda e: e.name.lower())
        except OSError:
            return
        for e in entries:
            if e.name.startswith("."):
                continue
            try:
                if e.is_dir(follow_symlinks=False):
                    _walk(Path(e.path), depth + 1)
            except OSError:
                continue

    _walk(root_dir, 0)
    return folders


class SuaMusicaBatchManager:
    """Organizador em 2º plano que busca capa/tags no Sua Música para todas as pastas de áudio."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._cancel_event = threading.Event()
        self._thread: Optional[threading.Thread] = None
        self._state: Dict[str, Any] = self._empty_state()

    @staticmethod
    def _empty_state() -> Dict[str, Any]:
        return {
            "status": "idle",
            "root_path": "",
            "recursive": True,
            "total_folders": 0,
            "processed_folders": 0,
            "updated_folders": 0,
            "skipped_folders": 0,
            "updated_tracks": 0,
            "current_folder": "",
            "percent": 0.0,
            "errors": [],
            "started_at": None,
            "finished_at": None,
        }

    def get_status(self) -> Dict[str, Any]:
        with self._lock:
            st = dict(self._state)
            st["errors"] = list(self._state["errors"])
            return st

    def cancel(self) -> Dict[str, Any]:
        self._cancel_event.set()
        return self.get_status()

    def start(
        self,
        root_dir: Path,
        *,
        recursive: bool = True,
        save_folder_cover: bool = True,
        write_id3: bool = True,
        overwrite_existing: bool = False,
        is_admin: bool = False,
    ) -> Dict[str, Any]:
        from .vault import VAULT_DIR

        resolved = root_dir.resolve()
        vdir = VAULT_DIR.resolve()
        if resolved == vdir or vdir in resolved.parents:
            raise HTTPException(
                status_code=403,
                detail="O organizador Sua Música não pode acessar o Cofre.",
            )
        if not resolved.is_dir():
            raise HTTPException(status_code=404, detail="Pasta de músicas não encontrada.")

        with self._lock:
            if self._state.get("status") == "running":
                raise HTTPException(status_code=409, detail="Já existe uma organização em andamento.")
            self._cancel_event.clear()
            self._state = {
                **self._empty_state(),
                "status": "running",
                "root_path": str(resolved),
                "recursive": bool(recursive),
                "started_at": int(time.time()),
            }

        t = threading.Thread(
            target=self._run,
            args=(resolved, recursive, save_folder_cover, write_id3, overwrite_existing, is_admin),
            daemon=True,
        )
        self._thread = t
        t.start()
        return self.get_status()

    def _run(
        self,
        root_dir: Path,
        recursive: bool,
        save_folder_cover: bool,
        write_id3: bool,
        overwrite_existing: bool,
        is_admin: bool,
    ) -> None:
        try:
            folders = _collect_audio_folders(root_dir, recursive=recursive, is_admin=is_admin)
            with self._lock:
                self._state["total_folders"] = len(folders)
                if not folders:
                    self._state["status"] = "completed"
                    self._state["percent"] = 100.0
                    self._state["finished_at"] = int(time.time())
                    return

            for idx, folder in enumerate(folders, start=1):
                if self._cancel_event.is_set():
                    with self._lock:
                        self._state["status"] = "cancelled"
                        self._state["current_folder"] = ""
                        self._state["finished_at"] = int(time.time())
                    return

                with self._lock:
                    self._state["current_folder"] = folder.name

                cover_file = folder / "capa.jpg"
                if not overwrite_existing and cover_file.is_file():
                    with self._lock:
                        self._state["skipped_folders"] += 1
                        self._state["processed_folders"] = idx
                        self._state["percent"] = round((idx / len(folders)) * 100.0, 1)
                    continue

                query = clean_folder_query(folder.name) or folder.name
                if len(query) < 2:
                    with self._lock:
                        self._state["skipped_folders"] += 1
                        self._state["processed_folders"] = idx
                        self._state["percent"] = round((idx / len(folders)) * 100.0, 1)
                    continue

                try:
                    cands = search_suamusica(query, limit=5)
                    best = cands[0] if cands and float(cands[0].get("score") or 0) >= 0.45 else None
                    if not best:
                        with self._lock:
                            self._state["skipped_folders"] += 1
                            if len(self._state["errors"]) < 25:
                                self._state["errors"].append(f"{folder.name}: sem correspondência forte no Sua Música.")
                    else:
                        res = apply_suamusica_to_folder(
                            folder,
                            artist=best.get("artist") or "",
                            album=best.get("album") or best.get("title") or folder.name,
                            genre=best.get("genre") or "",
                            cover_url=best.get("cover_url") or "",
                            album_url=best.get("album_url") or "",
                            save_folder_cover=save_folder_cover,
                            write_id3=write_id3,
                        )
                        with self._lock:
                            self._state["updated_folders"] += 1
                            self._state["updated_tracks"] += int(res.get("updated_tracks") or 0)
                except Exception as exc:
                    with self._lock:
                        self._state["skipped_folders"] += 1
                        if len(self._state["errors"]) < 25:
                            self._state["errors"].append(f"{folder.name}: {getattr(exc, 'detail', exc)}")

                with self._lock:
                    self._state["processed_folders"] = idx
                    self._state["percent"] = round((idx / len(folders)) * 100.0, 1)

                if idx < len(folders) and not self._cancel_event.is_set():
                    time.sleep(0.5)

            with self._lock:
                self._state["status"] = "cancelled" if self._cancel_event.is_set() else "completed"
                self._state["current_folder"] = ""
                self._state["percent"] = 100.0 if self._state["status"] == "completed" else self._state["percent"]
                self._state["finished_at"] = int(time.time())
        except Exception as exc:
            logger.debug("suamusica batch failed: %s", exc)
            with self._lock:
                self._state["status"] = "failed"
                self._state["current_folder"] = ""
                if len(self._state["errors"]) < 25:
                    self._state["errors"].append(str(exc)[:200])
                self._state["finished_at"] = int(time.time())


batch_manager = SuaMusicaBatchManager()
