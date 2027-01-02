import logging
logger = logging.getLogger(__name__)
import base64
import html as html_lib
import ipaddress
import json
import os
import re
import shutil
import signal
import socket
import subprocess
import sys
import tempfile
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

from fastapi import HTTPException

from .config import DECK_DIR, load_json, save_json_atomic

HOME_DIR = Path.home().resolve()
DOWNLOADS_DB = DECK_DIR / "downloads.json"
MAX_JOBS_HISTORY = 50
_BROWSER_UA = (
    "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
)

_MEDIA_URL_RE = re.compile(
    r"""(?:https?:)?//[A-Za-z0-9._~:/?#\[\]@!$&'()*+,;=%-]+\.(?:mp4|webm|m4v|mov|mkv|m3u8|mpd|mp3|m4a|flac|ogg|wav)(?:\?[A-Za-z0-9._~:/?#\[\]@!$&'()*+,;=%-]*)?""",
    re.IGNORECASE,
)
_JS_PLAYER_URL_RE = re.compile(
    r"""(?:file|src|source|hls|hlsUrl|videoUrl|playbackUrl|stream|streamUrl|manifest)\s*["']?\s*[:=]\s*["']((?:https?:)?\\?/\\?/[^"'\s<>]{8,}\.(?:m3u8|mpd|mp4|webm|m4v|mov|mkv|mp3|m4a|flac|ogg|wav)(?:\?[^"'\s<>]*)?)["']""",
    re.IGNORECASE,
)
_JUNK_EXTS = (
    ".html", ".htm", ".js", ".mjs", ".css", ".json", ".xml", ".svg", ".ico",
    ".png", ".jpg", ".jpeg", ".gif", ".webp", ".bmp", ".woff", ".woff2",
    ".ttf", ".eot", ".vtt", ".srt", ".ass", ".txt", ".pdf", ".zip",
)
_JUNK_SUBSTRINGS = (
    "jwplayer.js",
    "jquery",
    "favicon",
    "/wp-includes/",
    "/wp-content/themes/",
    "/wp-content/plugins/",
    "google",
    "cloudflare",
    "doubleclick",
    "googlesyndication",
    "recaptcha",
    "hcaptcha",
)
_STREAM_EXTS = (".m3u8", ".mpd")
_VIDEO_EXTS = (".mp4", ".webm", ".m4v", ".mov", ".mkv")
_AUDIO_EXTS = (".mp3", ".m4a", ".flac", ".ogg", ".wav")
_PACKED_RE = re.compile(
    r"""eval\(\s*function\(\s*p\s*,\s*a\s*,\s*c\s*,\s*k\s*,\s*e\s*,\s*[dr]\s*\)\s*\{.*?\}\s*\(\s*(['"])((?:\\.|(?!\1).)*)\1\s*,\s*(\d+)\s*,\s*(\d+)\s*,\s*(['"])((?:\\.|(?!\5).)*)\5\.split\(\s*['"]\|['"]\s*\)""",
    re.DOTALL,
)
_BASE62_CHARS = "0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ"
_JW_SETUP_RE = re.compile(r"""jwplayer\s*\([^)]*\)\s*\.setup\s*\(""", re.IGNORECASE)
_JW_ARRAY_RE = re.compile(r"""\b(?:sources|playlist)\s*:\s*\[""", re.IGNORECASE)
_JW_FILE_RE = re.compile(r"""["']?(?:file|src)["']?\s*:\s*["']([^"'\s<>]{6,})["']""", re.IGNORECASE)
_ATOB_RE = re.compile(r"""atob\(\s*["']([A-Za-z0-9+/=]{12,})["']\s*\)""")
_IFRAME_RE = re.compile(
    r"""<iframe\b[^>]*?\b(?:data-lazy-src|data-litespeed-src|data-src|src)=["']([^"']+)["']""",
    re.IGNORECASE,
)
_AD_HOST_BLOCKLIST = (
    "doubleclick.net",
    "googlesyndication.com",
    "googletagmanager.com",
    "google-analytics.com",
    "facebook.com/plugins",
    "platform.twitter.com/widgets",
    "recaptcha",
    "hcaptcha",
    "disqus.com",
    "adservice.",
    "popads.",
    "exoclick.",
    "propellerads.",
    "trafficjunky.",
    "about:blank",
)
_SRC_ATTR_RE = re.compile(
    r"""<(?:video|audio|source)\b[^>]*?\bsrc=["']([^"']+)["']""",
    re.IGNORECASE,
)
_META_RE = re.compile(
    r"""<meta\b[^>]*?(?:property|name)=["']([^"']+)["'][^>]*?content=["']([^"']*)["'][^>]*?/?>""",
    re.IGNORECASE,
)
_META_REV_RE = re.compile(
    r"""<meta\b[^>]*?content=["']([^"']*)["'][^>]*?(?:property|name)=["']([^"']+)["'][^>]*?/?>""",
    re.IGNORECASE,
)
_TITLE_RE = re.compile(r"""<title[^>]*>(.*?)</title>""", re.IGNORECASE | re.DOTALL)
_PROG_RE = re.compile(
    r"^S9PROG\|([^|]*)\|([^|]*)\|([^|]*)\|([^|]*)(?:\|([^|]*)\|([^|]*)\|(.*))?$"
)
_FILE_RE = re.compile(r"^S9FILE\|(.+)$")
_RES_HINT_RE = re.compile(r"\b(4320p|2160p|4k|1440p|2k|1080p|720p|540p|480p|360p|240p)\b", re.IGNORECASE)


def _format_resolution(width: Any, height: Any, raw_res: str = "") -> Optional[str]:
    def _to_int(v: Any) -> int:
        if v is None:
            return 0
        s = str(v).strip()
        if not s or s.upper() in ("NA", "N/A", "NONE"):
            return 0
        try:
            return int(round(float(s)))
        except (TypeError, ValueError):
            return 0

    w = _to_int(width)
    h = _to_int(height)
    raw = str(raw_res or "").strip()
    if raw.lower() in ("audio only", "na", "n/a", "none"):
        raw = ""
    if (w <= 0 or h <= 0) and raw:
        m = re.search(r"(\d{2,5})\s*[x×]\s*(\d{2,5})", raw, re.IGNORECASE)
        if m:
            w, h = int(m.group(1)), int(m.group(2))
    if w > 0 and h > 0:
        short_side = min(w, h)
        if short_side >= 4000:
            tier = "8K"
        elif short_side >= 2000:
            tier = "4K"
        elif short_side >= 1350:
            tier = "1440p"
        elif short_side >= 1000:
            tier = "1080p"
        elif short_side >= 680:
            tier = "720p"
        elif short_side >= 460:
            tier = "480p"
        elif short_side >= 340:
            tier = "360p"
        else:
            tier = f"{short_side}p"
        return f"{tier} ({w}×{h})"
    return None


def _extract_available_resolutions(info: Dict[str, Any]) -> List[str]:
    formats = info.get("formats") or []
    tiers = set()
    for fmt in formats:
        if not isinstance(fmt, dict):
            continue
        vc = str(fmt.get("vcodec") or "").lower()
        if vc == "none":
            continue
        w = fmt.get("width") or 0
        h = fmt.get("height") or 0
        try:
            wi, hi = int(w), int(h)
        except (TypeError, ValueError):
            continue
        if wi <= 0 and hi <= 0:
            continue
        short_side = min(wi, hi) if (wi > 0 and hi > 0) else max(wi, hi)
        if short_side < 200:
            continue
        if short_side >= 4000:
            tiers.add((4320, "8K"))
        elif short_side >= 2000:
            tiers.add((2160, "4K"))
        elif short_side >= 1350:
            tiers.add((1440, "1440p"))
        elif short_side >= 1000:
            tiers.add((1080, "1080p"))
        elif short_side >= 680:
            tiers.add((720, "720p"))
        elif short_side >= 460:
            tiers.add((480, "480p"))
        elif short_side >= 340:
            tiers.add((360, "360p"))
        else:
            tiers.add((short_side, f"{short_side}p"))
    return [label for _val, label in sorted(tiers, key=lambda x: x[0], reverse=True)][:6]


def _probe_file_resolution(path: Path) -> Optional[str]:
    if path.suffix.lower() not in _VIDEO_EXTS:
        return None
    if not shutil.which("ffprobe") or not path.is_file():
        return None
    try:
        res = subprocess.run(
            [
                "ffprobe",
                "-v",
                "error",
                "-select_streams",
                "v:0",
                "-show_entries",
                "stream=width,height",
                "-of",
                "csv=p=0:s=x",
                str(path),
            ],
            capture_output=True,
            text=True,
            timeout=3.0,
            check=False,
        )
        if res.returncode == 0 and res.stdout.strip():
            first = res.stdout.strip().splitlines()[0].strip()
            return _format_resolution(None, None, first)
    except Exception as _exc:
        logger.debug("Ignored exception in %s: %s", __name__, _exc)
    return None


def _validate_url(url: str) -> str:
    clean = (url or "").strip()
    parsed = urllib.parse.urlparse(clean)
    if parsed.scheme not in ("http", "https") or not parsed.netloc:
        raise HTTPException(
            status_code=400, detail="Informe uma URL válida começando com http:// ou https://"
        )
    return clean


def _check_public_http_url(url: str) -> str:
    """Valida URL http/https e bloqueia IPs privados/loopback/link-local (anti-SSRF)."""
    clean = _validate_url(url)
    parsed = urllib.parse.urlparse(clean)
    host = (parsed.hostname or "").strip().lower()
    if not host or host in ("localhost", "ip6-localhost"):
        raise HTTPException(status_code=400, detail="Host local ou interno não permitido.")
    try:
        ip_literal = ipaddress.ip_address(host)
        if (
            ip_literal.is_private
            or ip_literal.is_loopback
            or ip_literal.is_link_local
            or ip_literal.is_multicast
            or ip_literal.is_reserved
            or ip_literal.is_unspecified
        ):
            raise HTTPException(status_code=400, detail="Endereço de rede interno não permitido.")
        return clean
    except ValueError:
        pass
    try:
        infos = socket.getaddrinfo(host, parsed.port or (443 if parsed.scheme == "https" else 80), proto=socket.IPPROTO_TCP)
    except OSError:
        raise HTTPException(status_code=400, detail=f"Não foi possível resolver o host: {host}")
    if not infos:
        raise HTTPException(status_code=400, detail=f"Não foi possível resolver o host: {host}")
    for info in infos:
        ip_str = info[4][0]
        try:
            ip_obj = ipaddress.ip_address(ip_str)
        except ValueError:
            continue
        if (
            ip_obj.is_private
            or ip_obj.is_loopback
            or ip_obj.is_link_local
            or ip_obj.is_multicast
            or ip_obj.is_reserved
            or ip_obj.is_unspecified
        ):
            raise HTTPException(status_code=400, detail="Destino resolve para rede interna (bloqueado).")
    return clean


class _SafeRedirectHandler(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        resolved = urllib.parse.urljoin(req.full_url, newurl)
        _check_public_http_url(resolved)
        return super().redirect_request(req, fp, code, msg, headers, resolved)


_SAFE_URL_OPENER = urllib.request.build_opener(_SafeRedirectHandler)
_SITE_IMG_EXTS = (".jpg", ".jpeg", ".png", ".webp", ".gif", ".avif")
_IMG_TAG_RE = re.compile(r"<img\b([^>]*)>", re.IGNORECASE | re.DOTALL)
_SOURCE_TAG_RE = re.compile(r"<source\b([^>]*)>", re.IGNORECASE | re.DOTALL)
_ANCHOR_IMG_RE = re.compile(
    r"""<a\b[^>]*?\bhref=["']([^"']+\.(?:jpe?g|png|webp|gif|avif)(?:\?[^"']*)?)["']""",
    re.IGNORECASE,
)
_CSS_URL_IMG_RE = re.compile(
    r"""url\(\s*['"]?([^'")\s]+\.(?:jpe?g|png|webp|gif|avif)(?:\?[^'")\s]*)?)['"]?\s*\)""",
    re.IGNORECASE,
)
_ATTR_KV_RE = re.compile(r"""([a-zA-Z0-9_:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))""")
_IMG_NOISE_RE = re.compile(r"(?:1x1|spacer|blank\.gif|pixel\.|tracking|favicon|sprite)", re.IGNORECASE)


def _parse_html_attrs(attr_str: str) -> Dict[str, str]:
    attrs: Dict[str, str] = {}
    for m in _ATTR_KV_RE.finditer(attr_str or ""):
        k = m.group(1).lower()
        v = m.group(2) if m.group(2) is not None else (m.group(3) if m.group(3) is not None else (m.group(4) or ""))
        attrs[k] = html_lib.unescape(v).strip()
    return attrs


def _best_from_srcset(srcset: str) -> Optional[str]:
    if not srcset:
        return None
    best_url: Optional[str] = None
    best_score = -1.0
    for part in srcset.split(","):
        tok = part.strip()
        if not tok:
            continue
        pieces = tok.split()
        cand = pieces[0]
        score = 1.0
        if len(pieces) >= 2:
            desc = pieces[1].lower()
            m_w = re.match(r"^(\d+)w$", desc)
            m_x = re.match(r"^(\d+(?:\.\d+)?)x$", desc)
            if m_w:
                score = float(m_w.group(1))
            elif m_x:
                score = float(m_x.group(1)) * 1000.0
        if score >= best_score:
            best_score = score
            best_url = cand
    return best_url


def _detect_image_ext(url: str, ctype: str = "", head: bytes = b"") -> str:
    if head.startswith(b"\xff\xd8\xff"):
        return "jpg"
    if head.startswith(b"\x89PNG\r\n\x1a\n"):
        return "png"
    if head.startswith((b"GIF87a", b"GIF89a")):
        return "gif"
    if len(head) >= 12 and head[:4] == b"RIFF" and head[8:12] == b"WEBP":
        return "webp"
    if len(head) >= 12 and head[4:8] == b"ftyp" and b"avif" in head[8:16]:
        return "avif"
    low_ct = (ctype or "").split(";", 1)[0].strip().lower()
    if low_ct in ("image/jpeg", "image/jpg"):
        return "jpg"
    if low_ct == "image/png":
        return "png"
    if low_ct == "image/webp":
        return "webp"
    if low_ct == "image/gif":
        return "gif"
    if low_ct == "image/avif":
        return "avif"
    p_ext = os.path.splitext(urllib.parse.urlparse(url).path)[1].lower().lstrip(".")
    if p_ext == "jpeg":
        return "jpg"
    if p_ext in ("jpg", "png", "webp", "gif", "avif"):
        return p_ext
    return "jpg"


def _is_valid_image_bytes(ctype: str, head: bytes) -> bool:
    low_ct = (ctype or "").split(";", 1)[0].strip().lower()
    if low_ct.startswith("image/") and "svg" not in low_ct and "icon" not in low_ct:
        return True
    if head.startswith((b"\xff\xd8\xff", b"\x89PNG\r\n\x1a\n", b"GIF87a", b"GIF89a")):
        return True
    if len(head) >= 12 and head[:4] == b"RIFF" and head[8:12] == b"WEBP":
        return True
    if len(head) >= 12 and head[4:8] == b"ftyp" and b"avif" in head[8:16]:
        return True
    return False


def probe_site_images(url: str, max_images: int = 150) -> Dict[str, Any]:
    clean_url = _check_public_http_url(url)
    try:
        resp = _fetch_html(clean_url, timeout=12, max_bytes=1536 * 1024)
    except urllib.error.HTTPError as exc:
        raise HTTPException(
            status_code=400, detail=f"Não foi possível acessar a página (HTTP {exc.code})."
        )
    except Exception as exc:
        raise HTTPException(status_code=400, detail=f"Falha ao acessar a página: {exc}")

    with resp:
        final_url = resp.geturl() or clean_url
        _check_public_http_url(final_url)
        ctype = (resp.headers.get("Content-Type") or "").split(";", 1)[0].strip().lower()
        if ctype.startswith("image/"):
            ext = _detect_image_ext(final_url, ctype)
            fname = _sanitize_filename(os.path.basename(urllib.parse.urlparse(final_url).path) or f"imagem.{ext}")
            host = urllib.parse.urlparse(final_url).netloc
            return {
                "url": final_url,
                "title": fname,
                "suggested_subfolder": _sanitize_filename(host, "imagens")[:80],
                "total": 1,
                "images": [
                    {
                        "url": final_url,
                        "filename": fname,
                        "ext": ext,
                        "alt": "",
                        "width": None,
                        "height": None,
                        "referer": final_url,
                    }
                ],
            }
        raw_html = resp.read(1536 * 1024).decode("utf-8", errors="replace")

    metas: Dict[str, str] = {}
    for k, v in _META_RE.findall(raw_html):
        metas[k.lower()] = html_lib.unescape(v).strip()
    for v, k in _META_REV_RE.findall(raw_html):
        metas.setdefault(k.lower(), html_lib.unescape(v).strip())
    m_title = _TITLE_RE.search(raw_html)
    title = (
        metas.get("og:title")
        or metas.get("twitter:title")
        or (html_lib.unescape(re.sub(r"\s+", " ", m_title.group(1))).strip() if m_title else "")
        or urllib.parse.urlparse(final_url).netloc
    )

    items: List[Dict[str, Any]] = []
    seen = set()

    def _add_candidate(raw_src: Optional[str], alt: str = "", w: Optional[int] = None, h: Optional[int] = None):
        if not raw_src or len(items) >= max_images:
            return
        u = raw_src.strip()
        if not u or u.startswith(("data:", "blob:", "javascript:")):
            return
        full = _normalize_candidate_url(u, final_url)
        parsed = urllib.parse.urlparse(full)
        if parsed.scheme not in ("http", "https") or not parsed.netloc:
            return
        low_path = parsed.path.lower()
        if low_path.endswith((".svg", ".ico", ".cur", ".woff", ".woff2", ".js", ".css")):
            return
        if _IMG_NOISE_RE.search(full):
            return
        if w is not None and h is not None and (w <= 48 or h <= 48):
            return
        if full in seen:
            return
        seen.add(full)
        ext = _detect_image_ext(full)
        base_fn = os.path.basename(parsed.path) or f"img_{len(items) + 1}.{ext}"
        fname = _sanitize_filename(urllib.parse.unquote(base_fn), f"img_{len(items) + 1}.{ext}")
        if "." not in fname:
            fname = f"{fname}.{ext}"
        items.append(
            {
                "url": full,
                "filename": fname[:120],
                "ext": ext,
                "alt": (alt or "")[:120],
                "width": w,
                "height": h,
                "referer": final_url,
            }
        )

    def _to_dim(val: Optional[str]) -> Optional[int]:
        if not val:
            return None
        m = re.match(r"^\s*(\d+)", val)
        if not m:
            return None
        n = int(m.group(1))
        return n if 1 <= n <= 20000 else None

    for meta_key in ("og:image:secure_url", "og:image", "twitter:image"):
        if metas.get(meta_key):
            _add_candidate(metas[meta_key], alt=title)

    for m in _IMG_TAG_RE.finditer(raw_html):
        attrs = _parse_html_attrs(m.group(1))
        w = _to_dim(attrs.get("width"))
        h = _to_dim(attrs.get("height"))
        alt = attrs.get("alt") or attrs.get("title") or ""
        src_cand = (
            attrs.get("data-full-url")
            or attrs.get("data-original")
            or attrs.get("data-url")
            or _best_from_srcset(attrs.get("data-srcset") or "")
            or _best_from_srcset(attrs.get("srcset") or "")
            or attrs.get("data-lazy-src")
            or attrs.get("data-src")
            or attrs.get("src")
        )
        _add_candidate(src_cand, alt=alt, w=w, h=h)

    for m in _SOURCE_TAG_RE.finditer(raw_html):
        attrs = _parse_html_attrs(m.group(1))
        s_url = _best_from_srcset(attrs.get("srcset") or attrs.get("data-srcset") or "")
        _add_candidate(s_url)

    for m in _ANCHOR_IMG_RE.finditer(raw_html):
        _add_candidate(m.group(1))

    for m in _CSS_URL_IMG_RE.finditer(raw_html):
        _add_candidate(m.group(1))

    if not items:
        raise HTTPException(
            status_code=400,
            detail="Nenhuma imagem encontrada nesta página.",
        )

    return {
        "url": final_url,
        "title": title[:160],
        "suggested_subfolder": _sanitize_filename(title, "imagens")[:80],
        "total": len(items),
        "images": items,
    }


def fetch_image_preview_bytes(url: str, referer: Optional[str] = None, max_bytes: int = 2 * 1024 * 1024) -> Tuple[bytes, str]:
    clean = _check_public_http_url(url)
    headers = {
        "User-Agent": _BROWSER_UA,
        "Accept": "image/avif,image/webp,image/apng,image/*,*/*;q=0.8",
    }
    if referer:
        headers["Referer"] = referer
        origin = _origin_from_url(referer)
        if origin:
            headers["Origin"] = origin
    req = urllib.request.Request(clean, headers=headers)
    try:
        with _SAFE_URL_OPENER.open(req, timeout=8) as resp:
            final_url = resp.geturl() or clean
            if final_url != clean:
                _check_public_http_url(final_url)
            ctype = (resp.headers.get("Content-Type") or "").split(";", 1)[0].strip().lower()
            data = resp.read(max_bytes + 1)
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(status_code=400, detail=f"Falha ao carregar prévia da imagem: {exc}")
    if len(data) > max_bytes:
        raise HTTPException(status_code=413, detail="Imagem excede o limite de prévia.")
    if not _is_valid_image_bytes(ctype, data[:32]):
        raise HTTPException(status_code=400, detail="O destino não retornou uma imagem válida.")
    if not ctype.startswith("image/"):
        ext = _detect_image_ext(clean, ctype, data[:32])
        ctype = f"image/{'jpeg' if ext == 'jpg' else ext}"
    return data, ctype


def _sanitize_filename(name: str, fallback: str = "download") -> str:
    base = re.sub(r'[<>:"/\\|?*\x00-\x1f]+', "_", (name or "").strip())
    base = base.strip(" .")
    return base[:180] if base else fallback


def _format_bytes(num: float) -> str:
    for unit in ("B", "KB", "MB", "GB"):
        if num < 1024.0:
            return f"{num:.1f} {unit}" if unit != "B" else f"{int(num)} B"
        num /= 1024.0
    return f"{num:.2f} TB"


def _clean_metric(val: str) -> Optional[str]:
    v = (val or "").strip()
    if not v or v.lower() in ("na", "n/a", "none", "unknown"):
        return None
    return v


def _first_existing_dir(*paths: Path) -> Path:
    for p in paths:
        if p.is_dir():
            return p
    return paths[0]


def get_destinations() -> List[Dict[str, str]]:
    media_root = HOME_DIR / "Downloads" / "media"
    return [
        {"id": "downloads", "label": "Downloads", "path": str(HOME_DIR / "Downloads")},
        {"id": "media", "label": "Mídia", "path": str(media_root)},
        {
            "id": "filmes",
            "label": "Filmes",
            "path": str(_first_existing_dir(media_root / "filmes", media_root / "Filmes")),
        },
        {
            "id": "series",
            "label": "Séries",
            "path": str(_first_existing_dir(media_root / "series", media_root / "Series")),
        },
        {
            "id": "musicas",
            "label": "Músicas",
            "path": str(_first_existing_dir(media_root / "musicas", media_root / "Musicas")),
        },
    ]


def _get_yt_dlp_version() -> Optional[str]:
    try:
        import yt_dlp  # type: ignore

        return getattr(yt_dlp.version, "__version__", None)
    except Exception as _exc:
        logger.debug("Ignored exception in %s: %s", __name__, _exc)
    try:
        res = subprocess.run(
            [sys.executable, "-m", "yt_dlp", "--version"],
            capture_output=True,
            text=True,
            timeout=5,
            check=False,
        )
        if res.returncode == 0 and res.stdout.strip():
            return res.stdout.strip()
    except Exception as _exc:
        logger.debug("Ignored exception in %s: %s", __name__, _exc)
    return None


def get_engine_status() -> Dict[str, Any]:
    ver = _get_yt_dlp_version()
    return {
        "yt_dlp_available": bool(ver),
        "yt_dlp_version": ver,
        "ffmpeg_available": shutil.which("ffmpeg") is not None,
        "node_available": shutil.which("node") is not None,
        "destinations": get_destinations(),
    }


def _env_with_termux() -> Dict[str, str]:
    env = os.environ.copy()
    prefix_bin = "/data/data/com.termux/files/usr/bin"
    if prefix_bin not in env.get("PATH", ""):
        env["PATH"] = f"{prefix_bin}:{env.get('PATH', '')}"
    return env


def _js_runtime_args() -> List[str]:
    if shutil.which("node"):
        return ["--js-runtimes", "node", "--remote-components", "ejs:github"]
    return []


def _is_youtube_url(url: str) -> bool:
    try:
        host = (urllib.parse.urlparse(url).netloc or "").lower()
    except Exception:
        return False
    return any(d in host for d in ("youtube.com", "youtu.be", "youtube-nocookie.com"))


def _is_blocked_iframe(u: str) -> bool:
    low = u.lower()
    if not low.startswith(("http://", "https://")):
        return True
    return any(b in low for b in _AD_HOST_BLOCKLIST)


def _origin_from_url(url: Optional[str]) -> Optional[str]:
    if not url:
        return None
    try:
        p = urllib.parse.urlparse(url)
        if p.scheme in ("http", "https") and p.netloc:
            return f"{p.scheme}://{p.netloc}"
    except Exception as _exc:
        logger.debug("Ignored exception in %s: %s", __name__, _exc)
    return None


def _is_junk_url(u: str) -> bool:
    low = u.lower()
    if not low.startswith(("http://", "https://")):
        return True
    if any(sub in low for sub in _JUNK_SUBSTRINGS):
        return True
    parsed = urllib.parse.urlparse(low)
    path_low = parsed.path or ""
    if any(path_low.endswith(ext) for ext in _JUNK_EXTS):
        return True
    return False


def _classify_known_media_url(u: str) -> Optional[tuple]:
    if _is_junk_url(u):
        return None
    parsed = urllib.parse.urlparse(u.lower())
    path_low = parsed.path or ""
    full_low = u.lower()
    if any(ext in path_low for ext in _STREAM_EXTS) or ".m3u8" in full_low or ".mpd" in full_low:
        return ("stream", "yt-dlp")
    if any(path_low.endswith(ext) for ext in _VIDEO_EXTS):
        return ("video", "direct")
    if any(path_low.endswith(ext) for ext in _AUDIO_EXTS):
        return ("audio", "direct")
    return None


def _base_n_to_int(token: str, radix: int) -> Optional[int]:
    if radix < 2 or radix > 62:
        return None
    val = 0
    for ch in token:
        idx = _BASE62_CHARS.find(ch)
        if idx < 0 or idx >= radix:
            return None
        val = val * radix + idx
    return val


def _unescape_js_string(s: str, quote: str) -> str:
    out: List[str] = []
    i = 0
    n = len(s)
    while i < n:
        c = s[i]
        if c == "\\" and i + 1 < n:
            nxt = s[i + 1]
            if nxt == "n":
                out.append("\n")
            elif nxt == "r":
                out.append("\r")
            elif nxt == "t":
                out.append("\t")
            else:
                out.append(nxt)
            i += 2
        else:
            out.append(c)
            i += 1
    return "".join(out)


def _unpack_packed_js(raw_html: str, max_blocks: int = 10, max_depth: int = 2) -> str:
    """Desempacota blocos Dean Edwards eval(function(p,a,c,k,e,d){...}) em Python puro (sem eval)."""
    collected: List[str] = []
    source = raw_html
    for _depth in range(max_depth):
        round_out: List[str] = []
        for idx, m in enumerate(_PACKED_RE.finditer(source)):
            if idx >= max_blocks:
                break
            p_quote, p_raw, a_raw, c_raw, k_quote, k_raw = m.groups()
            try:
                radix = int(a_raw)
                count = int(c_raw)
            except ValueError:
                continue
            if radix < 2 or radix > 62 or count <= 0 or count > 20000:
                continue
            payload = _unescape_js_string(p_raw, p_quote)
            symtab = _unescape_js_string(k_raw, k_quote).split("|")
            if len(payload) > 400_000:
                continue

            def _repl(tok_m: re.Match) -> str:
                tok = tok_m.group(0)
                num = _base_n_to_int(tok, radix)
                if num is not None and 0 <= num < len(symtab) and symtab[num]:
                    return symtab[num]
                return tok

            unpacked = re.sub(r"\b[0-9A-Za-z]+\b", _repl, payload)
            round_out.append(unpacked)
        if not round_out:
            break
        collected.extend(round_out)
        source = "\n".join(round_out)
    return "\n".join(collected)


def _extract_balanced_block(text: str, start_idx: int, open_ch: str, close_ch: str, max_len: int = 20000) -> str:
    depth = 0
    in_str: Optional[str] = None
    escaped = False
    end_limit = min(len(text), start_idx + max_len)
    for i in range(start_idx, end_limit):
        ch = text[i]
        if in_str:
            if escaped:
                escaped = False
            elif ch == "\\":
                escaped = True
            elif ch == in_str:
                in_str = None
            continue
        if ch in ("'", '"'):
            in_str = ch
        elif ch == open_ch:
            depth += 1
        elif ch == close_ch:
            depth -= 1
            if depth == 0:
                return text[start_idx : i + 1]
    return text[start_idx:end_limit]


def _verify_media_url(url: str, referer: Optional[str]) -> Optional[tuple]:
    """Confirma se uma URL ambígua (ex.: .php?token=...) realmente entrega mídia e não HTML/JS."""
    if _is_junk_url(url):
        return None
    headers = {
        "User-Agent": _BROWSER_UA,
        "Range": "bytes=0-511",
        "Accept": "*/*",
    }
    if referer:
        headers["Referer"] = referer
        origin = _origin_from_url(referer)
        if origin:
            headers["Origin"] = origin
    req = urllib.request.Request(url, headers=headers)
    try:
        with _SAFE_URL_OPENER.open(req, timeout=5) as resp:
            ctype = (resp.headers.get("Content-Type") or "").split(";", 1)[0].strip().lower()
            head = resp.read(512)
    except Exception:
        return None

    head_low = head.lstrip().lower()
    if (
        "html" in ctype
        or "javascript" in ctype
        or "text/css" in ctype
        or ctype.startswith("image/")
        or head_low.startswith((b"<!doctype", b"<html", b"<script", b"<head"))
    ):
        return None

    if "mpegurl" in ctype or head.lstrip().startswith(b"#EXTM3U"):
        return ("stream", "yt-dlp")
    if "dash+xml" in ctype or b"<mpd" in head_low[:200]:
        return ("stream", "yt-dlp")
    if ctype.startswith("video/") or (len(head) >= 12 and b"ftyp" in head[4:16]):
        return ("video", "direct")
    if ctype.startswith("audio/"):
        return ("audio", "direct")
    return None


def _normalize_candidate_url(raw_u: str, base_url: str) -> str:
    u = html_lib.unescape(raw_u.replace("\\u002F", "/").replace("\\u002f", "/").replace("\\/", "/")).strip()
    if u.startswith("//"):
        return f"https:{u}"
    if u.startswith(("http://", "https://")):
        return u
    return urllib.parse.urljoin(base_url, u)


def _extract_jwplayer_sources(text: str, base_url: str) -> List[Dict[str, Any]]:
    blocks: List[str] = []
    for m in _JW_SETUP_RE.finditer(text):
        blocks.append(_extract_balanced_block(text, m.end() - 1, "(", ")"))
    for m in _JW_ARRAY_RE.finditer(text):
        blocks.append(_extract_balanced_block(text, m.end() - 1, "[", "]"))

    items: List[Dict[str, Any]] = []
    seen = set()
    ambiguous_checks = 0
    for blk in blocks:
        for raw_u in _JW_FILE_RE.findall(blk):
            u = _normalize_candidate_url(raw_u, base_url)
            if u in seen or _is_junk_url(u):
                continue
            seen.add(u)
            cls = _classify_known_media_url(u)
            if cls is None:
                if ambiguous_checks >= 5:
                    continue
                ambiguous_checks += 1
                cls = _verify_media_url(u, referer=base_url)
            if cls is None:
                continue
            kind, eng = cls
            label = os.path.basename(urllib.parse.urlparse(u).path) or u
            items.append({"url": u, "label": label[:90], "kind": kind, "engine": eng, "referer": base_url})
    return items


def _extract_media_from_html(raw_html: str, base_url: str) -> List[Dict[str, Any]]:
    unpacked = _unpack_packed_js(raw_html)
    combined = f"{raw_html}\n{unpacked}" if unpacked else raw_html
    # Normaliza barras escapadas em JSON/JS (https:\/\/...)
    normalized = combined.replace("\\u002F", "/").replace("\\u002f", "/").replace("\\/", "/")

    items: List[Dict[str, Any]] = []
    seen = set()

    # 1) Blocos explícitos JWPlayer / sources / playlist (inclui verificação Range para .php?tok=...)
    for it in _extract_jwplayer_sources(normalized, base_url):
        if it["url"] not in seen:
            seen.add(it["url"])
            items.append(it)

    metas: Dict[str, str] = {}
    for k, v in _META_RE.findall(raw_html):
        metas[k.lower()] = html_lib.unescape(v).strip()
    for v, k in _META_REV_RE.findall(raw_html):
        metas.setdefault(k.lower(), html_lib.unescape(v).strip())

    candidates: List[str] = []
    for meta_key in ("og:video:secure_url", "og:video:url", "og:video", "twitter:player:stream"):
        if metas.get(meta_key):
            candidates.append(_normalize_candidate_url(metas[meta_key], base_url))
    for src in _SRC_ATTR_RE.findall(raw_html):
        candidates.append(_normalize_candidate_url(src, base_url))
    for m_url in _MEDIA_URL_RE.findall(normalized):
        candidates.append(_normalize_candidate_url(m_url, base_url))
    for m_js in _JS_PLAYER_URL_RE.findall(normalized):
        candidates.append(_normalize_candidate_url(m_js, base_url))
    for b64 in _ATOB_RE.findall(normalized):
        try:
            decoded = base64.b64decode(b64 + "=" * (-len(b64) % 4)).decode("utf-8", errors="ignore").strip()
            if decoded.startswith(("http://", "https://")) and _classify_known_media_url(decoded):
                candidates.append(decoded)
        except Exception as _exc:
            logger.debug("Ignored exception in %s: %s", __name__, _exc)

    for u in candidates:
        if u in seen:
            continue
        cls = _classify_known_media_url(u)
        if cls is None:
            continue
        seen.add(u)
        kind, eng = cls
        label = os.path.basename(urllib.parse.urlparse(u).path) or u
        items.append({"url": u, "label": label[:90], "kind": kind, "engine": eng, "referer": base_url})
    return items


def _try_yt_dlp_embed(embed_url: str, referer: str) -> Optional[Dict[str, Any]]:
    cmd = [
        sys.executable,
        "-m",
        "yt_dlp",
        "--dump-single-json",
        "--no-warnings",
        "--skip-download",
        "--no-playlist",
        "--referer",
        referer,
        "--user-agent",
        _BROWSER_UA,
        *_js_runtime_args(),
    ]
    origin = _origin_from_url(referer)
    if origin:
        cmd += ["--add-header", f"Origin:{origin}"]
    cmd.append(embed_url)
    try:
        res = subprocess.run(
            cmd, capture_output=True, text=True, timeout=10, env=_env_with_termux(), check=False
        )
        if res.returncode == 0 and res.stdout.strip():
            info = json.loads(res.stdout.strip().splitlines()[-1])
            return {
                "url": info.get("webpage_url") or embed_url,
                "label": f"{info.get('title') or embed_url} ({info.get('extractor_key') or 'embed'})"[:100],
                "kind": "embed",
                "engine": "yt-dlp",
                "referer": referer,
            }
    except Exception as _exc:
        logger.debug("Ignored exception in %s: %s", __name__, _exc)
    return None


def _fetch_html(url: str, referer: Optional[str] = None, timeout: int = 10, max_bytes: int = 512 * 1024):
    headers = {
        "User-Agent": _BROWSER_UA,
        "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        "Accept-Language": "pt-BR,pt;q=0.9,en;q=0.8",
    }
    if referer:
        headers["Referer"] = referer
        origin = _origin_from_url(referer)
        if origin:
            headers["Origin"] = origin
    req = urllib.request.Request(url, headers=headers)
    return _SAFE_URL_OPENER.open(req, timeout=timeout)


def _scan_iframes(
    raw_html: str,
    parent_url: str,
    visited: set,
    depth: int,
    max_iframes: int = 6,
) -> List[Dict[str, Any]]:
    if depth <= 0 or len(visited) >= max_iframes + 1:
        return []
    found: List[Dict[str, Any]] = []
    iframe_urls: List[str] = []
    for raw_src in _IFRAME_RE.findall(raw_html):
        src = html_lib.unescape(raw_src).strip()
        if src.startswith("//"):
            src = f"https:{src}"
        full = urllib.parse.urljoin(parent_url, src)
        if _is_blocked_iframe(full) or full in visited or full in iframe_urls:
            continue
        iframe_urls.append(full)
        if len(iframe_urls) >= max_iframes:
            break

    for if_url in iframe_urls:
        visited.add(if_url)
        # 1) Tenta reconhecer o embed diretamente com yt-dlp (passando Referer)
        embed_item = _try_yt_dlp_embed(if_url, referer=parent_url)
        if embed_item:
            found.append(embed_item)
            continue
        # 2) Caso contrário, baixa o HTML do iframe com Referer e varre .m3u8/.mp4/JS + 1 nível extra
        try:
            with _fetch_html(if_url, referer=parent_url, timeout=8, max_bytes=384 * 1024) as resp:
                ctype = (resp.headers.get("Content-Type") or "").lower()
                if "html" not in ctype:
                    continue
                if_final = resp.geturl() or if_url
                if_html = resp.read(384 * 1024).decode("utf-8", errors="replace")
            found.extend(_extract_media_from_html(if_html, if_final))
            if depth > 1:
                found.extend(_scan_iframes(if_html, if_final, visited, depth - 1, max_iframes=3))
        except Exception:
            continue
    return found


def _scraper_probe(url: str) -> Dict[str, Any]:
    try:
        resp = _fetch_html(url, timeout=12)
    except urllib.error.HTTPError as exc:
        raise HTTPException(
            status_code=400, detail=f"Não foi possível acessar a URL (HTTP {exc.code})."
        )
    except Exception as exc:
        raise HTTPException(status_code=400, detail=f"Falha ao acessar a URL: {exc}")

    with resp:
        ctype = (resp.headers.get("Content-Type") or "").split(";", 1)[0].strip().lower()
        clen_raw = resp.headers.get("Content-Length")
        clen = int(clen_raw) if clen_raw and clen_raw.isdigit() else None
        final_url = resp.geturl() or url

        # Caso 1: arquivo direto
        if ctype and not ctype.startswith("text/html") and "xhtml" not in ctype:
            cd = resp.headers.get("Content-Disposition") or ""
            m_fn = re.search(r'filename\*?=(?:UTF-8\'\')?["\']?([^";\r\n]+)', cd, re.IGNORECASE)
            if m_fn:
                name = urllib.parse.unquote(m_fn.group(1).strip())
            else:
                name = os.path.basename(urllib.parse.urlparse(final_url).path) or "arquivo"
            kind = "video" if ctype.startswith("video/") else (
                "audio" if ctype.startswith("audio/") else (
                    "image" if ctype.startswith("image/") else "file"
                )
            )
            return {
                "engine": "direct",
                "url": final_url,
                "title": name,
                "uploader": urllib.parse.urlparse(final_url).netloc,
                "extractor": "Link Direto",
                "thumbnail": final_url if kind == "image" else None,
                "duration": None,
                "is_playlist": False,
                "playlist_count": None,
                "content_type": ctype,
                "content_length": clen,
                "qualities": ["direct"],
                "media_items": [
                    {
                        "url": final_url,
                        "label": f"{name} ({ctype})",
                        "kind": kind,
                        "engine": "direct",
                        "referer": final_url,
                    }
                ],
            }

        raw_html = resp.read(512 * 1024).decode("utf-8", errors="replace")

    metas: Dict[str, str] = {}
    for k, v in _META_RE.findall(raw_html):
        metas[k.lower()] = html_lib.unescape(v).strip()
    for v, k in _META_REV_RE.findall(raw_html):
        metas.setdefault(k.lower(), html_lib.unescape(v).strip())

    m_title = _TITLE_RE.search(raw_html)
    title = (
        metas.get("og:title")
        or metas.get("twitter:title")
        or (html_lib.unescape(re.sub(r"\s+", " ", m_title.group(1))).strip() if m_title else "")
        or urllib.parse.urlparse(final_url).netloc
    )
    thumb = metas.get("og:image") or metas.get("twitter:image")
    if thumb:
        thumb = urllib.parse.urljoin(final_url, thumb)

    raw_items = _extract_media_from_html(raw_html, final_url)
    visited = {final_url}
    raw_items.extend(_scan_iframes(raw_html, final_url, visited, depth=2, max_iframes=6))

    # Deduplica priorizando embeds e streams HLS/DASH
    prio = {"embed": 0, "stream": 1, "video": 2, "audio": 3}
    seen = set()
    items: List[Dict[str, Any]] = []
    for it in raw_items:
        u = it["url"]
        if u in seen:
            continue
        seen.add(u)
        items.append(it)
    items.sort(key=lambda x: prio.get(x.get("kind", "video"), 4))
    items = items[:25]

    if not items:
        raise HTTPException(
            status_code=400,
            detail="Nenhuma mídia encontrada nesta página (nem em iframes). Alguns players usam DRM ou tokens dinâmicos.",
        )

    hints = set()
    for it in items:
        m = _RES_HINT_RE.search(f"{it.get('label', '')} {it.get('url', '')}")
        if m:
            hints.add(m.group(1).upper() if m.group(1).lower() in ("4k", "2k") else m.group(1).lower())
    return {
        "engine": "scraper",
        "url": final_url,
        "title": title,
        "uploader": urllib.parse.urlparse(final_url).netloc,
        "extractor": "Scraper + Iframe",
        "thumbnail": thumb,
        "duration": None,
        "resolution": None,
        "available_resolutions": sorted(hints, reverse=True)[:6],
        "is_playlist": False,
        "playlist_count": len(items),
        "content_type": ctype,
        "content_length": None,
        "qualities": ["best", "direct"],
        "media_items": items,
    }


def probe_url(url: str, allow_playlist: bool = False) -> Dict[str, Any]:
    clean_url = _check_public_http_url(url)

    from . import suamusica

    if suamusica.is_suamusica_album_url(clean_url):
        alb = suamusica.fetch_suamusica_album(clean_url)
        t_count = int(alb.get("track_count") or len(alb.get("tracks") or []))
        genre_label = alb.get("genre") or "MP3"
        return {
            "engine": "suamusica",
            "url": alb.get("album_url") or clean_url,
            "title": alb.get("title") or clean_url,
            "uploader": alb.get("artist") or "Sua Música",
            "extractor": "Sua Música",
            "thumbnail": alb.get("cover_url") or None,
            "duration": None,
            "resolution": f"{t_count} faixas · {genre_label} · Capa + ID3v2.3",
            "available_resolutions": [],
            "is_playlist": True,
            "playlist_count": t_count,
            "content_type": "application/zip",
            "content_length": alb.get("size") or None,
            "qualities": ["mp3"],
            "media_items": [],
            "suamusica_album": {
                "title": alb.get("title") or "",
                "artist": alb.get("artist") or "",
                "genre": alb.get("genre") or "",
                "cover_url": alb.get("cover_url") or "",
                "album_url": alb.get("album_url") or clean_url,
                "zip_name": alb.get("zip_name") or "",
                "track_count": t_count,
                "tracks": [t.get("title") or "" for t in (alb.get("tracks") or [])[:50]],
            },
        }

    cmd = [
        sys.executable,
        "-m",
        "yt_dlp",
        "--dump-single-json",
        "--no-warnings",
        "--skip-download",
        *_js_runtime_args(),
    ]
    if allow_playlist:
        cmd.append("--flat-playlist")
    else:
        cmd.append("--no-playlist")
    cmd.append(clean_url)

    try:
        res = subprocess.run(
            cmd,
            capture_output=True,
            text=True,
            timeout=25,
            env=_env_with_termux(),
            check=False,
        )
        if res.returncode == 0 and res.stdout.strip():
            info = json.loads(res.stdout.strip().splitlines()[-1])
            is_playlist = info.get("_type") == "playlist"
            entries = info.get("entries") or []
            thumb = info.get("thumbnail")
            if not thumb and info.get("thumbnails"):
                thumb = info["thumbnails"][-1].get("url")
            res_label = _format_resolution(
                info.get("width"), info.get("height"), str(info.get("resolution") or "")
            )
            avail_res = _extract_available_resolutions(info)
            if not res_label and avail_res:
                res_label = avail_res[0]
            return {
                "engine": "yt-dlp",
                "url": info.get("webpage_url") or clean_url,
                "title": info.get("title") or clean_url,
                "uploader": info.get("uploader") or info.get("channel") or info.get("extractor_key"),
                "extractor": info.get("extractor_key") or info.get("extractor") or "yt-dlp",
                "thumbnail": thumb,
                "duration": info.get("duration"),
                "resolution": res_label,
                "available_resolutions": avail_res,
                "is_playlist": is_playlist,
                "playlist_count": info.get("playlist_count") or (len(entries) if is_playlist else None),
                "content_type": None,
                "content_length": info.get("filesize_approx") or info.get("filesize"),
                "qualities": ["best", "1080", "720", "480", "mp3", "m4a"],
                "media_items": [],
            }
    except subprocess.TimeoutExpired:
        pass
    except Exception as _exc:
        logger.debug("Ignored exception in %s: %s", __name__, _exc)

    return _scraper_probe(clean_url)


def update_yt_dlp() -> Dict[str, Any]:
    try:
        res = subprocess.run(
            [sys.executable, "-m", "pip", "install", "-U", "--only-binary=:all:", "yt-dlp"],
            capture_output=True,
            text=True,
            timeout=90,
            env=_env_with_termux(),
            check=False,
        )
        if res.returncode != 0:
            raise HTTPException(
                status_code=500,
                detail=f"Falha ao atualizar yt-dlp: {(res.stderr or res.stdout)[-300:]}",
            )
    except subprocess.TimeoutExpired:
        raise HTTPException(status_code=504, detail="Tempo esgotado ao atualizar o yt-dlp.")
    return get_engine_status()


def _check_downloaded_files_integrity(files: List[Path]) -> Tuple[str, Optional[str]]:
    if not files:
        return "unchecked", None
    from . import storage_tools

    for fp in files:
        if not fp.is_file():
            continue
        res = storage_tools.check_media_integrity(fp)
        if not res.get("ok", True):
            return "corrupted", f"{fp.name}: {res.get('reason') or 'Arquivo corrompido'}"
    return "ok", None


class DownloadManager:
    def __init__(self) -> None:
        self._lock = threading.RLock()
        self._sem = threading.Semaphore(2)
        self._procs: Dict[str, subprocess.Popen] = {}
        self._canceled: set = set()
        self._vault_keys: Dict[str, bytes] = {}
        self._disk_dests: Dict[str, Path] = {}
        self._jobs: List[Dict[str, Any]] = self._load_initial_jobs()

    def _load_initial_jobs(self) -> List[Dict[str, Any]]:
        data = load_json(DOWNLOADS_DB, [])
        if not isinstance(data, list):
            return []
        changed = False
        for job in data:
            if job.get("status") in ("queued", "downloading", "processing"):
                job["status"] = "canceled"
                job["error"] = "Interrompido ao reiniciar o S9 Deck"
                job["finished_at"] = int(time.time())
                changed = True
        if changed:
            save_json_atomic(DOWNLOADS_DB, data[:MAX_JOBS_HISTORY], mode=0o600)
        return data[:MAX_JOBS_HISTORY]

    def _save_locked(self) -> None:
        self._jobs = self._jobs[:MAX_JOBS_HISTORY]
        save_json_atomic(DOWNLOADS_DB, self._jobs, mode=0o600)

    def _find_locked(self, job_id: str) -> Optional[Dict[str, Any]]:
        for j in self._jobs:
            if j.get("id") == job_id:
                return j
        return None

    def list_jobs(self, include_vault: bool = True) -> List[Dict[str, Any]]:
        with self._lock:
            items = self._jobs if include_vault else [j for j in self._jobs if not j.get("in_vault")]
            return [{k: v for k, v in j.items() if not k.startswith("_sm_")} for j in items]

    def is_job_in_vault(self, job_id: str) -> bool:
        with self._lock:
            j = self._find_locked(job_id)
            return bool(j and j.get("in_vault"))

    def mark_path_moved_to_vault(
        self,
        source_path: Path,
        target_mode: str,
        dest_rel_dir: str,
        new_name: str,
    ) -> int:
        try:
            src_resolved = source_path.resolve()
        except OSError:
            return 0
        rel_base = (dest_rel_dir or "").strip().strip("/")
        updated = 0
        with self._lock:
            for j in self._jobs:
                if j.get("in_vault"):
                    continue
                fp_raw = j.get("filepath")
                if not fp_raw:
                    continue
                try:
                    fp_res = Path(str(fp_raw)).resolve()
                except OSError:
                    continue
                matched = False
                is_exact = False
                rel_inside = ""
                if fp_res == src_resolved:
                    matched = True
                    is_exact = True
                elif src_resolved in fp_res.parents:
                    matched = True
                    try:
                        rel_inside = str(fp_res.relative_to(src_resolved)).replace("\\", "/")
                    except ValueError:
                        rel_inside = fp_res.name
                if not matched:
                    continue

                j["in_vault"] = target_mode
                j["filepath"] = None
                j["filename"] = None
                if target_mode == "open":
                    if is_exact:
                        sub = rel_base
                        v_fname = new_name
                    else:
                        parent_rel = str(Path(rel_inside).parent).replace("\\", "/")
                        parts = [p for p in (rel_base, new_name, "" if parent_rel == "." else parent_rel) if p]
                        sub = "/".join(parts)
                        v_fname = Path(rel_inside).name
                    j["vault_subpath"] = sub
                    j["vault_filename"] = v_fname
                    j["destination"] = f"Cofre (Isolado)/{sub}" if sub else "Cofre (Isolado)"
                else:
                    j["vault_subpath"] = ""
                    j["vault_filename"] = None
                    j["destination"] = "Cofre (AES-256)"
                updated += 1
            if updated > 0:
                self._save_locked()
        return updated

    @staticmethod
    def _file_chunks(path: Path, chunk_size: int = 256 * 1024):
        with path.open("rb") as fh:
            while True:
                data = fh.read(chunk_size)
                if not data:
                    break
                yield data

    def _encrypt_dir_into_vault(self, job_id: str, temp_dir: Path, key: bytes) -> List[str]:
        from . import vault as vault_mod

        encrypted_names: List[str] = []
        files = sorted(
            (p for p in temp_dir.rglob("*") if p.is_file() and not p.name.startswith(".")),
            key=lambda p: p.name.lower(),
        )
        if not files:
            raise RuntimeError("Nenhum arquivo encontrado para criptografar no Cofre.")
        for fp in files:
            entry = vault_mod._encrypt_stream_from_iter(fp.name, self._file_chunks(fp), key)
            encrypted_names.append(entry["name"])
        return encrypted_names

    def create_job(self, payload: Dict[str, Any], vault_key: Optional[bytes] = None) -> Dict[str, Any]:
        clean_url = _check_public_http_url(payload["url"])
        from . import suamusica

        if suamusica.is_suamusica_album_url(clean_url):
            raise HTTPException(
                status_code=400,
                detail=(
                    "O Sua Música exige verificação anti-bot (reCAPTCHA) no navegador para liberar o .ZIP. "
                    "Clique em 'Analisar' para abrir o álbum oficial e importar o .ZIP aqui com extração + capa 500×500 + ID3v2.3 automáticos."
                ),
            )
        raw_source_url = payload.get("source_url")
        source_url = _check_public_http_url(raw_source_url) if raw_source_url else clean_url
        vault_mode = (payload.get("vault_mode") or "none").strip().lower()
        vault_subpath = (payload.get("vault_subpath") or "").strip().strip("/")
        if vault_mode not in ("none", "open", "encrypted"):
            raise HTTPException(status_code=400, detail="Modo do Cofre inválido.")

        quality = payload.get("quality") or "best"
        if quality not in ("best", "1080", "720", "480", "mp3", "m4a", "direct"):
            raise HTTPException(status_code=400, detail="Formato/qualidade inválido.")
        engine = payload.get("engine") or ("direct" if quality == "direct" else "yt-dlp")
        if engine not in ("yt-dlp", "direct", "scraper", "scraper_all"):
            engine = "yt-dlp"
        low_url = clean_url.lower()
        if engine != "scraper_all" and (".m3u8" in low_url or ".mpd" in low_url):
            engine = "yt-dlp"
            if quality == "direct":
                quality = "best"

        job_id = uuid.uuid4().hex[:12]
        in_vault: Optional[str] = None
        disk_dest: Path
        auto_encrypt = vault_mode == "open" and bool(payload.get("vault_auto_encrypt"))

        if vault_mode == "open":
            from . import vault as vault_mod

            if vault_key is None:
                raise HTTPException(status_code=423, detail="Cofre trancado.")
            disk_dest = vault_mod._resolve_open_path(vault_subpath)
            in_vault = "open"
            display_dest = f"Cofre (Isolado)/{vault_subpath}" if vault_subpath else "Cofre (Isolado)"
        elif vault_mode == "encrypted":
            from . import vault as vault_mod

            if vault_key is None:
                raise HTTPException(status_code=423, detail="Cofre trancado.")
            vault_mod._ensure_vault_dirs()
            disk_dest = (vault_mod.VAULT_DIR / ".tmp" / job_id).resolve()
            in_vault = "encrypted"
            display_dest = "Cofre (AES-256)"
        else:
            dest_raw = payload.get("destination") or str(HOME_DIR / "Downloads")
            disk_dest = Path(dest_raw).expanduser().resolve()
            display_dest = str(disk_dest)

        job = {
            "id": job_id,
            "url": clean_url,
            "source_url": source_url,
            "auto_scrape_fallback": bool(payload.get("auto_scrape_fallback", True)),
            "title": (payload.get("title") or clean_url)[:200],
            "thumbnail": payload.get("thumbnail"),
            "extractor": payload.get("extractor") or engine,
            "engine": engine,
            "quality": quality,
            "resolution": (str(payload.get("resolution")).strip()[:64] if payload.get("resolution") else None),
            "filename": None,
            "destination": display_dest,
            "in_vault": in_vault,
            "vault_subpath": vault_subpath if in_vault == "open" else "",
            "vault_filename": None,
            "vault_auto_encrypt": auto_encrypt,
            "auto_encrypted": False,
            "allow_playlist": bool(payload.get("allow_playlist", False)),
            "subtitles": bool(payload.get("subtitles", False)),
            "referer": payload.get("referer"),
            "status": "queued",
            "progress": 0.0,
            "speed": None,
            "eta": None,
            "size": None,
            "filepath": None,
            "downloaded_count": 0,
            "total_items": 1,
            "error": None,
            "created_at": int(time.time()),
            "finished_at": None,
        }

        with self._lock:
            self._disk_dests[job_id] = disk_dest
            if (vault_mode == "encrypted" or auto_encrypt) and vault_key is not None:
                self._vault_keys[job_id] = vault_key
            self._jobs.insert(0, job)
            self._save_locked()

        t = threading.Thread(target=self._run_job, args=(job_id,), daemon=True)
        t.start()
        return dict(job)

    def _run_job(self, job_id: str) -> None:
        temp_enc_dir: Optional[Path] = None
        is_encrypted = False
        try:
            with self._sem:
                with self._lock:
                    job = self._find_locked(job_id)
                    if not job or job_id in self._canceled:
                        return
                    dest = self._disk_dests.get(job_id) or Path(job["destination"])
                    is_encrypted = job.get("in_vault") == "encrypted"
                    if is_encrypted:
                        temp_enc_dir = dest
                    try:
                        dest.mkdir(parents=True, exist_ok=True)
                        if job.get("in_vault"):
                            os.chmod(dest, 0o700)
                    except OSError as exc:
                        job["status"] = "error"
                        job["error"] = f"Não foi possível criar pasta destino: {exc}"
                        job["finished_at"] = int(time.time())
                        self._save_locked()
                        return
                    engine = job["engine"]
                    quality = job["quality"]
                    job["status"] = "downloading"
                    job["progress"] = 0.0
                    self._save_locked()

                if engine == "suamusica_zip":
                    self._run_suamusica_zip(job_id)
                elif engine == "images_batch":
                    self._run_image_batch(job_id)
                elif engine == "scraper_all":
                    self._run_scraper_fallback(job_id, "", force_all=True)
                elif engine == "direct" and quality == "direct":
                    self._run_direct(job_id)
                else:
                    self._run_yt_dlp(job_id)
        finally:
            with self._lock:
                self._vault_keys.pop(job_id, None)
                self._disk_dests.pop(job_id, None)
            if is_encrypted and temp_enc_dir and temp_enc_dir.exists():
                shutil.rmtree(temp_enc_dir, ignore_errors=True)

    def _resolve_playlist_subfolder(self, url: str) -> Optional[str]:
        """Retorna o nome sanitizado da playlist caso a URL seja uma playlist real."""
        cmd = [
            sys.executable,
            "-m",
            "yt_dlp",
            "--flat-playlist",
            "--playlist-items",
            "1",
            "--no-warnings",
            "--skip-download",
            "--print",
            "%(playlist_title)s",
            *_js_runtime_args(),
            url,
        ]
        try:
            res = subprocess.run(
                cmd,
                capture_output=True,
                text=True,
                timeout=10,
                env=_env_with_termux(),
                check=False,
            )
            if res.returncode == 0 and res.stdout.strip():
                first = res.stdout.strip().splitlines()[0].strip()
                if first and first.upper() not in ("NA", "N/A", "NONE"):
                    return _sanitize_filename(first, "playlist")[:90]
        except Exception as _exc:
            logger.debug("Ignored exception in %s: %s", __name__, _exc)
        return None

    def _build_yt_dlp_cmd(
        self, job: Dict[str, Any], dest_dir: Path, is_playlist_folder: bool = False
    ) -> List[str]:
        dest = str(dest_dir)
        quality = job["quality"]
        out_tpl = (
            "%(playlist_index&{:02d}_|)s%(title).140s [%(id)s].%(ext)s"
            if is_playlist_folder
            else "%(title).150s [%(id)s].%(ext)s"
        )
        cmd = [
            sys.executable,
            "-m",
            "yt_dlp",
            "--newline",
            "--no-color",
            "--progress",
            "--no-warnings",
            "--restrict-filenames",
            *_js_runtime_args(),
            "-P",
            dest,
            "-o",
            out_tpl,
            "--progress-template",
            "download:S9PROG|%(progress._percent_str)s|%(progress._speed_str)s|%(progress._eta_str)s|%(progress._total_bytes_estimate_str)s|%(info.width)s|%(info.height)s|%(info.resolution)s",
            "--print",
            "after_move:S9FILE|%(filepath)s",
        ]

        if not job.get("allow_playlist"):
            cmd.append("--no-playlist")
        ref = job.get("referer")
        if ref and ref != job["url"] and not _is_youtube_url(job["url"]):
            cmd += ["--referer", ref, "--user-agent", _BROWSER_UA]
            origin = _origin_from_url(ref)
            if origin:
                cmd += ["--add-header", f"Origin:{origin}"]

        if quality == "mp3":
            cmd += ["-f", "bestaudio/best", "-x", "--audio-format", "mp3", "--audio-quality", "0"]
        elif quality == "m4a":
            cmd += ["-f", "bestaudio/best", "-x", "--audio-format", "m4a", "--audio-quality", "0"]
        elif quality == "1080":
            cmd += ["-f", "bv*[height<=1080]+ba/b[height<=1080]/best", "--merge-output-format", "mp4"]
        elif quality == "720":
            cmd += ["-f", "bv*[height<=720]+ba/b[height<=720]/best", "--merge-output-format", "mp4"]
        elif quality == "480":
            cmd += ["-f", "bv*[height<=480]+ba/b[height<=480]/best", "--merge-output-format", "mp4"]
        else:
            cmd += ["-f", "bv*+ba/b", "--merge-output-format", "mp4"]

        if job.get("subtitles") and quality not in ("mp3", "m4a"):
            cmd += [
                "--write-subs",
                "--write-auto-subs",
                "--sub-langs",
                "pt,pt-BR,en",
                "--convert-subs",
                "srt",
            ]

        cmd.append(job["url"])
        return cmd

    def _run_yt_dlp(self, job_id: str) -> None:
        with self._lock:
            job = self._find_locked(job_id)
            if not job:
                return
            base_dest_dir = self._disk_dests.get(job_id) or Path(job["destination"])
            in_vault = job.get("in_vault")
            vault_key = self._vault_keys.get(job_id)
            allow_pl = bool(job.get("allow_playlist"))
            job_url = job["url"]
            job_snapshot = dict(job)

        pl_folder: Optional[str] = None
        dest_dir = base_dest_dir
        if allow_pl:
            pl_folder = self._resolve_playlist_subfolder(job_url)
            if pl_folder:
                dest_dir = (base_dest_dir / pl_folder).resolve()
                try:
                    dest_dir.mkdir(parents=True, exist_ok=True)
                    if in_vault:
                        os.chmod(dest_dir, 0o700)
                except OSError:
                    dest_dir = base_dest_dir
                    pl_folder = None
        cmd = self._build_yt_dlp_cmd(job_snapshot, dest_dir, is_playlist_folder=bool(pl_folder))

        last_err_lines: List[str] = []
        downloaded_files: List[Path] = []
        last_save = 0.0
        proc: Optional[subprocess.Popen] = None
        try:
            proc = subprocess.Popen(
                cmd,
                stdout=subprocess.PIPE,
                stderr=subprocess.STDOUT,
                text=True,
                bufsize=1,
                env=_env_with_termux(),
                start_new_session=True,
            )
            with self._lock:
                self._procs[job_id] = proc

            assert proc.stdout is not None
            for raw_line in proc.stdout:
                line = raw_line.strip()
                if not line:
                    continue

                m_prog = _PROG_RE.match(line)
                if m_prog:
                    pct_raw, spd, eta, sz, pw, ph, pres = m_prog.groups()
                    pct = 0.0
                    try:
                        pct = float(pct_raw.strip().rstrip("%"))
                    except ValueError:
                        pass
                    live_res = _format_resolution(pw, ph, pres or "")
                    with self._lock:
                        j = self._find_locked(job_id)
                        if j and j["status"] == "downloading":
                            j["progress"] = max(0.0, min(100.0, round(pct, 1)))
                            j["speed"] = _clean_metric(spd)
                            j["eta"] = _clean_metric(eta)
                            j["size"] = _clean_metric(sz) or j["size"]
                            if live_res and j.get("quality") not in ("mp3", "m4a"):
                                j["resolution"] = live_res
                    continue

                m_file = _FILE_RE.match(line)
                if m_file:
                    fp = m_file.group(1).strip()
                    p_obj = Path(fp)
                    if p_obj not in downloaded_files:
                        downloaded_files.append(p_obj)
                    with self._lock:
                        j = self._find_locked(job_id)
                        if j:
                            if not in_vault:
                                j["filepath"] = fp
                            if not j.get("title") or j["title"] == j["url"]:
                                j["title"] = p_obj.name
                            if os.path.isfile(fp):
                                j["size"] = _format_bytes(os.path.getsize(fp))
                    continue

                if line.startswith(("[Merger]", "[ExtractAudio]", "[VideoConvertor]", "[EmbedSubtitle]")):
                    with self._lock:
                        j = self._find_locked(job_id)
                        if j:
                            j["status"] = "processing"
                            j["progress"] = 100.0
                    continue

                if "ERROR:" in line or "error:" in line:
                    last_err_lines.append(line)
                    if len(last_err_lines) > 5:
                        last_err_lines.pop(0)

                now = time.monotonic()
                if now - last_save > 3.0:
                    with self._lock:
                        self._save_locked()
                    last_save = now

            rc = proc.wait()
            int_status = "unchecked"
            int_err: Optional[str] = None
            if job_id not in self._canceled and rc == 0 and downloaded_files:
                int_status, int_err = _check_downloaded_files_integrity(downloaded_files)
                if int_status == "corrupted":
                    with self._lock:
                        self._procs.pop(job_id, None)
                        j = self._find_locked(job_id)
                        if j:
                            j["status"] = "done"
                            j["progress"] = 100.0
                            j["speed"] = None
                            j["eta"] = None
                            j["integrity"] = "corrupted"
                            j["integrity_error"] = int_err
                            j["integrity_checked_at"] = int(time.time())
                            j["error"] = f"Arquivo corrompido detectado ({int_err}). Use 'Baixar de novo'."[:300]
                            if in_vault:
                                j["filepath"] = None
                                j["vault_filename"] = downloaded_files[0].name
                            else:
                                j["filename"] = downloaded_files[0].name
                            j["finished_at"] = int(time.time())
                            self._save_locked()
                    return

            if job_id not in self._canceled and rc == 0 and in_vault == "encrypted":
                with self._lock:
                    j = self._find_locked(job_id)
                    if j:
                        j["status"] = "processing"
                        j["progress"] = 100.0
                        j["speed"] = None
                        j["eta"] = None
                        self._save_locked()
                if vault_key is None:
                    raise RuntimeError("Chave do Cofre indisponível em memória.")
                enc_names = self._encrypt_dir_into_vault(job_id, dest_dir, vault_key)
                with self._lock:
                    self._procs.pop(job_id, None)
                    j = self._find_locked(job_id)
                    if j:
                        j["status"] = "done"
                        j["progress"] = 100.0
                        j["filepath"] = None
                        if len(enc_names) == 1:
                            j["title"] = enc_names[0]
                        elif len(enc_names) > 1:
                            j["title"] = f"{enc_names[0]} (+{len(enc_names) - 1} arquivos)"
                        j["finished_at"] = int(time.time())
                        self._save_locked()
                return

            if job_id not in self._canceled and rc == 0 and in_vault == "open":
                with self._lock:
                    j = self._find_locked(job_id)
                    wants_auto_enc = bool(j and j.get("vault_auto_encrypt"))
                if wants_auto_enc:
                    from . import vault as vault_mod

                    with self._lock:
                        j = self._find_locked(job_id)
                        if j:
                            j["status"] = "processing"
                            j["progress"] = 100.0
                            j["speed"] = None
                            j["eta"] = None
                            self._save_locked()
                    key_use = vault_key or vault_mod.get_active_key_passive()
                    try:
                        enc_names: List[str] = []
                        if key_use is None:
                            raise RuntimeError("Chave do Cofre indisponível em memória.")
                        existing = [p for p in downloaded_files if p.is_file()]
                        if not existing:
                            raise RuntimeError("Arquivo baixado não encontrado para criptografar.")
                        for fp_item in existing:
                            enc_names.extend(vault_mod.encrypt_path_tree(fp_item, key_use, delete_original=True))
                        if pl_folder and dest_dir != base_dest_dir:
                            try:
                                if dest_dir.is_dir() and not any(dest_dir.iterdir()):
                                    dest_dir.rmdir()
                            except OSError:
                                pass
                        with self._lock:
                            self._procs.pop(job_id, None)
                            j = self._find_locked(job_id)
                            if j:
                                j["status"] = "done"
                                j["progress"] = 100.0
                                j["filepath"] = None
                                j["in_vault"] = "encrypted"
                                j["auto_encrypted"] = True
                                j["destination"] = "Cofre (AES-256) ← auto"
                                if len(enc_names) == 1:
                                    j["title"] = enc_names[0]
                                elif len(enc_names) > 1:
                                    j["title"] = f"{enc_names[0]} (+{len(enc_names) - 1} arquivos)"
                                j["finished_at"] = int(time.time())
                                self._save_locked()
                        return
                    except Exception as exc:
                        with self._lock:
                            self._procs.pop(job_id, None)
                            j = self._find_locked(job_id)
                            if j:
                                j["status"] = "done"
                                j["progress"] = 100.0
                                j["filepath"] = None
                                j["error"] = f"Baixado na Opção A, mas não foi possível mover para AES-256: {exc}"[:300]
                                j["finished_at"] = int(time.time())
                                self._save_locked()
                        return

            should_fallback = False
            orig_err = ""
            with self._lock:
                self._procs.pop(job_id, None)
                j = self._find_locked(job_id)
                if not j:
                    return
                if job_id in self._canceled:
                    j["status"] = "canceled"
                    j["error"] = "Cancelado pelo usuário"
                    j["finished_at"] = int(time.time())
                    self._save_locked()
                    return
                if rc == 0:
                    probed_res = None
                    if downloaded_files:
                        probed_res = _probe_file_resolution(downloaded_files[0])
                    j["status"] = "done"
                    j["progress"] = 100.0
                    j["speed"] = None
                    j["eta"] = None
                    j["integrity"] = int_status
                    j["integrity_error"] = int_err
                    j["integrity_checked_at"] = int(time.time())
                    j["downloaded_count"] = max(1, len(downloaded_files))
                    actual_parent = downloaded_files[0].parent.resolve() if downloaded_files else dest_dir.resolve()
                    if pl_folder and actual_parent != base_dest_dir.resolve():
                        if in_vault == "open":
                            prev_sub = (j.get("vault_subpath") or "").strip("/")
                            new_sub = f"{prev_sub}/{pl_folder}" if prev_sub else pl_folder
                            j["vault_subpath"] = new_sub
                            j["destination"] = f"Cofre (Isolado)/{new_sub}"
                        elif not in_vault:
                            j["destination"] = str(actual_parent)
                        if len(downloaded_files) > 1:
                            j["title"] = f"{pl_folder} ({len(downloaded_files)} itens)"
                    if probed_res and j.get("quality") not in ("mp3", "m4a"):
                        j["resolution"] = probed_res
                    if in_vault:
                        j["filepath"] = None
                        if downloaded_files:
                            j["vault_filename"] = downloaded_files[0].name
                    elif downloaded_files:
                        j["filename"] = downloaded_files[0].name
                    if downloaded_files and in_vault != "encrypted":
                        try:
                            from .file_manager import THUMB_CACHE_DIR, enqueue_auto_cache_file

                            if in_vault == "open":
                                from . import vault as vault_mod

                                cdir, fmode = vault_mod.VAULT_CACHE_DIR, 0o600
                            else:
                                cdir, fmode = THUMB_CACHE_DIR, 0o600
                            for dfp in downloaded_files:
                                enqueue_auto_cache_file(dfp, cache_dir=cdir, file_mode=fmode)
                        except Exception as _exc:
                            logger.debug("Ignored exception in %s: %s", __name__, _exc)
                    j["finished_at"] = int(time.time())
                    self._save_locked()
                    return
                orig_err = (" | ".join(last_err_lines) or f"yt-dlp saiu com código {rc}")[-300:]
                if j.get("auto_scrape_fallback", True) and not _is_youtube_url(j.get("url", "")):
                    j["auto_scrape_fallback"] = False
                    should_fallback = True
                else:
                    j["status"] = "error"
                    j["error"] = orig_err
                    j["finished_at"] = int(time.time())
                    self._save_locked()
                    return

            if should_fallback:
                self._run_scraper_fallback(job_id, orig_err, force_all=False)
        except Exception as exc:
            with self._lock:
                self._procs.pop(job_id, None)
                j = self._find_locked(job_id)
                if j:
                    j["status"] = "canceled" if job_id in self._canceled else "error"
                    j["error"] = str(exc)[:300]
                    j["finished_at"] = int(time.time())
                    self._save_locked()

    def _run_scraper_fallback(self, job_id: str, original_err: str, force_all: bool = False) -> None:
        with self._lock:
            job = self._find_locked(job_id)
            if not job or job_id in self._canceled:
                return
            probe_target = job.get("source_url") or job["url"]
            dest_dir = self._disk_dests.get(job_id) or Path(job["destination"])
            in_vault = job.get("in_vault")
            vault_key = self._vault_keys.get(job_id)
            job["status"] = "downloading"
            job["extractor"] = "Scraper (Auto)"
            job["speed"] = None
            job["eta"] = None
            self._save_locked()

        try:
            scraped = _scraper_probe(probe_target)
        except Exception as exc:
            detail = getattr(exc, "detail", str(exc))
            with self._lock:
                j = self._find_locked(job_id)
                if j:
                    j["status"] = "canceled" if job_id in self._canceled else "error"
                    msg = f"{original_err} | Scraper: {detail}" if original_err else f"Scraper: {detail}"
                    j["error"] = msg[-300:]
                    j["finished_at"] = int(time.time())
                    self._save_locked()
            return

        if job_id in self._canceled:
            with self._lock:
                j = self._find_locked(job_id)
                if j:
                    j["status"] = "canceled"
                    j["error"] = "Cancelado pelo usuário"
                    j["finished_at"] = int(time.time())
                    self._save_locked()
            return

        engine_found = scraped.get("engine")
        items = scraped.get("media_items") or []

        # Caso 1: arquivo direto
        if engine_found == "direct":
            with self._lock:
                j = self._find_locked(job_id)
                if not j:
                    return
                j["url"] = scraped["url"]
                j["title"] = (scraped.get("title") or j["title"])[:200]
                j["thumbnail"] = scraped.get("thumbnail") or j.get("thumbnail")
                j["extractor"] = "Link Direto"
                j["engine"] = "direct"
                j["quality"] = "direct"
                j["referer"] = scraped.get("url")
                j["auto_scrape_fallback"] = False
                self._save_locked()
            self._run_direct(job_id)
            return

        if not items:
            with self._lock:
                j = self._find_locked(job_id)
                if j:
                    j["status"] = "error"
                    j["error"] = (original_err or "Nenhuma mídia encontrada pelo scraper.")[-300:]
                    j["finished_at"] = int(time.time())
                    self._save_locked()
            return

        # Caso 2: 1 única mídia encontrada (e não forçou lote)
        if len(items) == 1 and not force_all:
            item = items[0]
            item_url = item["url"]
            low_u = item_url.lower()
            use_ytdlp = item.get("engine") == "yt-dlp" or ".m3u8" in low_u or ".mpd" in low_u
            with self._lock:
                j = self._find_locked(job_id)
                if not j:
                    return
                j["url"] = item_url
                j["title"] = (scraped.get("title") or j["title"])[:200]
                j["thumbnail"] = scraped.get("thumbnail") or j.get("thumbnail")
                j["extractor"] = "Scraper + Iframe"
                j["engine"] = "yt-dlp" if use_ytdlp else "direct"
                if use_ytdlp and j.get("quality") == "direct":
                    j["quality"] = "best"
                elif not use_ytdlp:
                    j["quality"] = "direct"
                j["referer"] = item.get("referer") or scraped.get("url")
                j["auto_scrape_fallback"] = False
                self._save_locked()
            if use_ytdlp:
                self._run_yt_dlp(job_id)
            else:
                self._run_direct(job_id)
            return

        # Caso 3: múltiplas mídias (baixa todas numa pasta com o nome da página)
        page_title = (scraped.get("title") or f"pagina_{job_id[:6]}").strip()
        folder_name = _sanitize_filename(page_title, fallback=f"pagina_{job_id[:6]}")[:80]
        batch_dir = dest_dir / folder_name
        try:
            batch_dir.mkdir(parents=True, exist_ok=True)
            if in_vault:
                os.chmod(batch_dir, 0o700)
        except OSError as exc:
            with self._lock:
                j = self._find_locked(job_id)
                if j:
                    j["status"] = "error"
                    j["error"] = f"Não foi possível criar pasta do lote: {exc}"[:300]
                    j["finished_at"] = int(time.time())
                    self._save_locked()
            return

        with self._lock:
            self._disk_dests[job_id] = batch_dir
            j = self._find_locked(job_id)
            if not j:
                return
            if in_vault == "open":
                old_sub = (j.get("vault_subpath") or "").strip("/")
                new_sub = f"{old_sub}/{folder_name}" if old_sub else folder_name
                j["vault_subpath"] = new_sub
                j["destination"] = f"Cofre (Isolado)/{new_sub}"
            elif not in_vault:
                j["destination"] = str(batch_dir)
            j["extractor"] = "Scraper (Lote)"
            j["title"] = f"{page_title[:160]} (0/{len(items)})"
            j["thumbnail"] = scraped.get("thumbnail") or j.get("thumbnail")
            j["total_items"] = len(items)
            j["progress"] = 0.0
            j["auto_scrape_fallback"] = False
            self._save_locked()

        self._run_batch_scraped_items(job_id, batch_dir, items, page_title, in_vault, vault_key, scraped.get("url"))

    def _download_single_direct_to_dir(
        self,
        job_id: str,
        item_url: str,
        batch_dir: Path,
        prefix: str,
        referer: Optional[str],
        in_vault: Optional[str],
        idx: int,
        total: int,
    ) -> Path:
        dl_headers = {"User-Agent": _BROWSER_UA}
        if referer:
            dl_headers["Referer"] = referer
            origin = _origin_from_url(referer)
            if origin:
                dl_headers["Origin"] = origin
        req = urllib.request.Request(item_url, headers=dl_headers)
        tmp_name = None
        try:
            with urllib.request.urlopen(req, timeout=20) as resp:
                total_raw = resp.headers.get("Content-Length")
                item_total = int(total_raw) if total_raw and total_raw.isdigit() else 0
                raw_name = os.path.basename(urllib.parse.urlparse(resp.geturl() or item_url).path)
                base_name = _sanitize_filename(raw_name, fallback=f"midia_{idx + 1}.mp4")
                filename = f"{prefix}_{base_name}"
                final_path = batch_dir / filename
                if final_path.exists():
                    final_path = batch_dir / f"{final_path.stem}_{uuid.uuid4().hex[:4]}{final_path.suffix}"

                fd, tmp_name = tempfile.mkstemp(prefix=".s9dl.", dir=str(batch_dir))
                downloaded = 0
                t0 = time.monotonic()
                with os.fdopen(fd, "wb") as fh:
                    while True:
                        if job_id in self._canceled:
                            raise RuntimeError("Cancelado pelo usuário")
                        chunk = resp.read(128 * 1024)
                        if not chunk:
                            break
                        fh.write(chunk)
                        downloaded += len(chunk)
                        elapsed = max(0.1, time.monotonic() - t0)
                        spd = downloaded / elapsed
                        sub_pct = (downloaded / item_total) if item_total > 0 else 0.5
                        overall = round(min(99.9, ((idx + sub_pct) / max(1, total)) * 100.0), 1)
                        with self._lock:
                            j = self._find_locked(job_id)
                            if j:
                                j["progress"] = overall
                                j["speed"] = f"{_format_bytes(spd)}/s"
                    fh.flush()
                    os.fsync(fh.fileno())
                os.chmod(tmp_name, 0o600 if in_vault else 0o644)
                os.replace(tmp_name, final_path)
                tmp_name = None
                return final_path
        finally:
            if tmp_name and os.path.exists(tmp_name):
                try:
                    os.unlink(tmp_name)
                except OSError:
                    pass

    def _download_single_ytdlp_to_dir(
        self,
        job_id: str,
        item_url: str,
        batch_dir: Path,
        prefix: str,
        referer: Optional[str],
        quality: str,
        subtitles: bool,
        idx: int,
        total: int,
    ) -> List[Path]:
        q_use = "best" if quality == "direct" else quality
        cmd = [
            sys.executable,
            "-m",
            "yt_dlp",
            "--newline",
            "--no-color",
            "--progress",
            "--no-warnings",
            "--restrict-filenames",
            "--no-playlist",
            *_js_runtime_args(),
            "-P",
            str(batch_dir),
            "-o",
            f"{prefix}_%(title).120s [%(id)s].%(ext)s",
            "--progress-template",
            "download:S9PROG|%(progress._percent_str)s|%(progress._speed_str)s|%(progress._eta_str)s|%(progress._total_bytes_estimate_str)s|%(info.width)s|%(info.height)s|%(info.resolution)s",
            "--print",
            "after_move:S9FILE|%(filepath)s",
        ]
        if referer:
            cmd += ["--referer", referer, "--user-agent", _BROWSER_UA]
            origin = _origin_from_url(referer)
            if origin:
                cmd += ["--add-header", f"Origin:{origin}"]
        if q_use == "mp3":
            cmd += ["-x", "--audio-format", "mp3", "--audio-quality", "0"]
        elif q_use == "m4a":
            cmd += ["-x", "--audio-format", "m4a", "--audio-quality", "0"]
        elif q_use == "1080":
            cmd += ["-f", "bv*[height<=1080]+ba/b[height<=1080]/best", "--merge-output-format", "mp4"]
        elif q_use == "720":
            cmd += ["-f", "bv*[height<=720]+ba/b[height<=720]/best", "--merge-output-format", "mp4"]
        elif q_use == "480":
            cmd += ["-f", "bv*[height<=480]+ba/b[height<=480]/best", "--merge-output-format", "mp4"]
        else:
            cmd += ["-f", "bv*+ba/b", "--merge-output-format", "mp4"]
        if subtitles and q_use not in ("mp3", "m4a"):
            cmd += ["--write-subs", "--write-auto-subs", "--sub-langs", "pt,pt-BR,en", "--convert-subs", "srt"]
        cmd.append(item_url)

        found_files: List[Path] = []
        last_err: List[str] = []
        proc = subprocess.Popen(
            cmd,
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            text=True,
            bufsize=1,
            env=_env_with_termux(),
            start_new_session=True,
        )
        with self._lock:
            self._procs[job_id] = proc
        try:
            assert proc.stdout is not None
            for raw_line in proc.stdout:
                if job_id in self._canceled:
                    break
                line = raw_line.strip()
                if not line:
                    continue
                m_prog = _PROG_RE.match(line)
                if m_prog:
                    pct_raw, spd, eta, _sz, pw, ph, pres = m_prog.groups()
                    pct = 0.0
                    try:
                        pct = float(pct_raw.strip().rstrip("%"))
                    except ValueError:
                        pass
                    live_res = _format_resolution(pw, ph, pres or "")
                    overall = round(min(99.9, ((idx + max(0.0, min(100.0, pct)) / 100.0) / max(1, total)) * 100.0), 1)
                    with self._lock:
                        j = self._find_locked(job_id)
                        if j and j["status"] == "downloading":
                            j["progress"] = overall
                            j["speed"] = _clean_metric(spd)
                            j["eta"] = _clean_metric(eta)
                            if live_res and j.get("quality") not in ("mp3", "m4a"):
                                j["resolution"] = live_res
                    continue
                m_file = _FILE_RE.match(line)
                if m_file:
                    fp = Path(m_file.group(1).strip())
                    if fp not in found_files:
                        found_files.append(fp)
                    continue
                if "ERROR:" in line or "error:" in line:
                    last_err.append(line)
            rc = proc.wait()
        finally:
            with self._lock:
                self._procs.pop(job_id, None)

        if rc != 0 and job_id not in self._canceled:
            raise RuntimeError((" | ".join(last_err) or f"yt-dlp retornou código {rc}")[-220:])
        return found_files

    def _run_batch_scraped_items(
        self,
        job_id: str,
        batch_dir: Path,
        items: List[Dict[str, Any]],
        page_title: str,
        in_vault: Optional[str],
        vault_key: Optional[bytes],
        page_url: Optional[str],
    ) -> None:
        with self._lock:
            j = self._find_locked(job_id)
            if not j:
                return
            quality = j.get("quality") or "best"
            subtitles = bool(j.get("subtitles", False))

        downloaded_files: List[Path] = []
        last_err = ""
        total = len(items)
        ok_count = 0

        for idx, item in enumerate(items):
            if job_id in self._canceled:
                break
            item_url = item["url"]
            ref = item.get("referer") or page_url
            low_u = item_url.lower()
            use_ytdlp = item.get("engine") == "yt-dlp" or ".m3u8" in low_u or ".mpd" in low_u
            prefix = f"{idx + 1:02d}"
            try:
                if use_ytdlp:
                    fps = self._download_single_ytdlp_to_dir(
                        job_id, item_url, batch_dir, prefix, ref, quality, subtitles, idx, total
                    )
                    downloaded_files.extend(fps)
                    if fps:
                        ok_count += 1
                else:
                    fp = self._download_single_direct_to_dir(
                        job_id, item_url, batch_dir, prefix, ref, in_vault, idx, total
                    )
                    downloaded_files.append(fp)
                    ok_count += 1
            except Exception as exc:
                last_err = str(exc)[:220]
            with self._lock:
                j = self._find_locked(job_id)
                if j:
                    j["title"] = f"{page_title[:160]} ({ok_count}/{total})"
                    j["downloaded_count"] = ok_count
                    j["progress"] = round(min(99.9, ((idx + 1) / max(1, total)) * 100.0), 1)
                    self._save_locked()

        if job_id in self._canceled:
            with self._lock:
                j = self._find_locked(job_id)
                if j:
                    j["status"] = "canceled"
                    j["error"] = "Cancelado pelo usuário"
                    j["finished_at"] = int(time.time())
                    self._save_locked()
            return

        if not downloaded_files:
            with self._lock:
                j = self._find_locked(job_id)
                if j:
                    j["status"] = "error"
                    j["error"] = (f"Nenhuma das {total} mídias pôde ser baixada. {last_err}")[:300]
                    j["finished_at"] = int(time.time())
                    self._save_locked()
            return

        total_bytes = sum(p.stat().st_size for p in downloaded_files if p.exists())
        size_label = _format_bytes(total_bytes)

        batch_int_status, batch_int_err = _check_downloaded_files_integrity(downloaded_files)
        if batch_int_status == "corrupted":
            with self._lock:
                j = self._find_locked(job_id)
                if j:
                    j["status"] = "done"
                    j["progress"] = 100.0
                    j["size"] = size_label
                    j["integrity"] = "corrupted"
                    j["integrity_error"] = batch_int_err
                    j["integrity_checked_at"] = int(time.time())
                    j["error"] = f"Arquivo corrompido no lote ({batch_int_err}). Use 'Baixar de novo'."[:300]
                    j["filepath"] = None if in_vault else str(batch_dir)
                    j["downloaded_count"] = len(downloaded_files)
                    j["finished_at"] = int(time.time())
                    self._save_locked()
            return

        if in_vault == "encrypted":
            try:
                with self._lock:
                    j = self._find_locked(job_id)
                    if j:
                        j["status"] = "processing"
                        j["progress"] = 100.0
                        j["speed"] = None
                        j["eta"] = None
                        self._save_locked()
                if vault_key is None:
                    raise RuntimeError("Chave do Cofre indisponível em memória.")
                enc_names = self._encrypt_dir_into_vault(job_id, batch_dir, vault_key)
                with self._lock:
                    j = self._find_locked(job_id)
                    if j:
                        j["status"] = "done"
                        j["progress"] = 100.0
                        j["size"] = size_label
                        j["filepath"] = None
                        j["downloaded_count"] = len(enc_names)
                        j["title"] = f"{page_title[:150]} ({len(enc_names)} criptografados)"
                        j["finished_at"] = int(time.time())
                        self._save_locked()
                return
            except Exception as exc:
                with self._lock:
                    j = self._find_locked(job_id)
                    if j:
                        j["status"] = "error"
                        j["error"] = f"Erro ao criptografar lote: {exc}"[:300]
                        j["finished_at"] = int(time.time())
                        self._save_locked()
                return

        if in_vault == "open":
            with self._lock:
                j = self._find_locked(job_id)
                wants_auto_enc = bool(j and j.get("vault_auto_encrypt"))
            if wants_auto_enc:
                from . import vault as vault_mod

                with self._lock:
                    j = self._find_locked(job_id)
                    if j:
                        j["status"] = "processing"
                        j["progress"] = 100.0
                        j["speed"] = None
                        j["eta"] = None
                        self._save_locked()
                key_use = vault_key or vault_mod.get_active_key_passive()
                try:
                    if key_use is None:
                        raise RuntimeError("Chave do Cofre indisponível em memória.")
                    enc_names: List[str] = []
                    for fp_item in [p for p in downloaded_files if p.is_file()]:
                        enc_names.extend(vault_mod.encrypt_path_tree(fp_item, key_use, delete_original=True))
                    try:
                        if batch_dir.exists() and not any(batch_dir.iterdir()):
                            batch_dir.rmdir()
                    except OSError:
                        pass
                    with self._lock:
                        j = self._find_locked(job_id)
                        if j:
                            j["status"] = "done"
                            j["progress"] = 100.0
                            j["size"] = size_label
                            j["filepath"] = None
                            j["in_vault"] = "encrypted"
                            j["auto_encrypted"] = True
                            j["destination"] = "Cofre (AES-256) ← auto"
                            j["downloaded_count"] = len(enc_names)
                            j["title"] = f"{page_title[:150]} ({len(enc_names)} criptografados)"
                            j["finished_at"] = int(time.time())
                            self._save_locked()
                    return
                except Exception as exc:
                    with self._lock:
                        j = self._find_locked(job_id)
                        if j:
                            j["status"] = "done"
                            j["progress"] = 100.0
                            j["size"] = size_label
                            j["filepath"] = None
                            j["error"] = f"Baixado na Opção A, mas erro ao mover para AES-256: {exc}"[:300]
                            j["finished_at"] = int(time.time())
                            self._save_locked()
                    return

        probed_batch_res = _probe_file_resolution(downloaded_files[0]) if downloaded_files else None
        with self._lock:
            j = self._find_locked(job_id)
            if j and probed_batch_res and not j.get("resolution") and j.get("quality") not in ("mp3", "m4a"):
                j["resolution"] = probed_batch_res
        with self._lock:
            j = self._find_locked(job_id)
            if j:
                j["status"] = "done"
                j["progress"] = 100.0
                j["speed"] = None
                j["eta"] = None
                j["size"] = size_label
                j["downloaded_count"] = ok_count
                j["title"] = f"{page_title[:160]} ({ok_count}/{total})"
                if in_vault:
                    j["filepath"] = None
                    j["vault_filename"] = downloaded_files[0].name if len(downloaded_files) == 1 else None
                else:
                    j["filepath"] = str(batch_dir)
                if ok_count < total:
                    j["error"] = f"{total - ok_count} mídia(s) falharam. Último erro: {last_err}"[:300]
                j["finished_at"] = int(time.time())
                self._save_locked()

        try:
            from .file_manager import THUMB_CACHE_DIR, enqueue_auto_cache_file

            if in_vault == "open":
                from . import vault as vault_mod

                cdir, fmode = vault_mod.VAULT_CACHE_DIR, 0o600
            else:
                cdir, fmode = THUMB_CACHE_DIR, 0o600
            for dfp in downloaded_files:
                enqueue_auto_cache_file(dfp, cache_dir=cdir, file_mode=fmode)
        except Exception as _exc:
            logger.debug("Ignored exception in %s: %s", __name__, _exc)

    def _run_direct(self, job_id: str) -> None:
        with self._lock:
            job = self._find_locked(job_id)
            if not job:
                return
            url = job["url"]
            dest_dir = self._disk_dests.get(job_id) or Path(job["destination"])
            in_vault = job.get("in_vault")
            vault_key = self._vault_keys.get(job_id)
            hint_title = job.get("title") or ""
            referer = job.get("referer")

        tmp_name = None
        try:
            dl_headers = {"User-Agent": _BROWSER_UA}
            if referer:
                dl_headers["Referer"] = referer
                origin = _origin_from_url(referer)
                if origin:
                    dl_headers["Origin"] = origin
            req = urllib.request.Request(url, headers=dl_headers)
            with urllib.request.urlopen(req, timeout=20) as resp:
                total_raw = resp.headers.get("Content-Length")
                total = int(total_raw) if total_raw and total_raw.isdigit() else 0
                raw_name = os.path.basename(urllib.parse.urlparse(resp.geturl() or url).path)
                filename = _sanitize_filename(raw_name or hint_title, fallback=f"download_{job_id}")
                final_path = dest_dir / filename
                if final_path.exists():
                    final_path = dest_dir / f"{final_path.stem}_{job_id[:6]}{final_path.suffix}"

                fd, tmp_name = tempfile.mkstemp(prefix=".s9dl.", dir=str(dest_dir))
                downloaded = 0
                t0 = time.monotonic()
                with os.fdopen(fd, "wb") as fh:
                    while True:
                        if job_id in self._canceled:
                            raise RuntimeError("Cancelado pelo usuário")
                        chunk = resp.read(128 * 1024)
                        if not chunk:
                            break
                        fh.write(chunk)
                        downloaded += len(chunk)
                        elapsed = max(0.1, time.monotonic() - t0)
                        spd = downloaded / elapsed
                        with self._lock:
                            j = self._find_locked(job_id)
                            if j:
                                j["size"] = _format_bytes(total if total > 0 else downloaded)
                                j["speed"] = f"{_format_bytes(spd)}/s"
                                if total > 0:
                                    j["progress"] = round(min(100.0, (downloaded / total) * 100.0), 1)
                    fh.flush()
                    os.fsync(fh.fileno())

                os.chmod(tmp_name, 0o600 if in_vault else 0o644)
                os.replace(tmp_name, final_path)
                tmp_name = None

                direct_int_status, direct_int_err = _check_downloaded_files_integrity([final_path])
                if direct_int_status == "corrupted":
                    with self._lock:
                        j = self._find_locked(job_id)
                        if j:
                            j["status"] = "done"
                            j["progress"] = 100.0
                            j["speed"] = None
                            j["eta"] = None
                            j["size"] = _format_bytes(downloaded)
                            j["integrity"] = "corrupted"
                            j["integrity_error"] = direct_int_err
                            j["integrity_checked_at"] = int(time.time())
                            j["error"] = f"Arquivo corrompido detectado ({direct_int_err}). Use 'Baixar de novo'."[:300]
                            j["filepath"] = None if in_vault else str(final_path)
                            if in_vault == "open":
                                j["vault_filename"] = final_path.name
                            elif not in_vault:
                                j["filename"] = final_path.name
                            j["downloaded_count"] = 1
                            j["title"] = final_path.name
                            j["finished_at"] = int(time.time())
                            self._save_locked()
                    return

                if vault_key is None and in_vault == "encrypted":
                    raise RuntimeError("Chave do Cofre indisponível em memória.")
                if in_vault == "encrypted":
                    with self._lock:
                        j = self._find_locked(job_id)
                        if j:
                            j["status"] = "processing"
                            j["progress"] = 100.0
                            j["speed"] = None
                            j["eta"] = None
                            self._save_locked()
                    if vault_key is None:
                        raise RuntimeError("Chave do Cofre indisponível em memória.")
                    self._encrypt_dir_into_vault(job_id, dest_dir, vault_key)
                elif in_vault == "open":
                    with self._lock:
                        j = self._find_locked(job_id)
                        wants_auto_enc = bool(j and j.get("vault_auto_encrypt"))
                    if wants_auto_enc:
                        from . import vault as vault_mod

                        with self._lock:
                            j = self._find_locked(job_id)
                            if j:
                                j["status"] = "processing"
                                j["progress"] = 100.0
                                j["speed"] = None
                                j["eta"] = None
                                self._save_locked()
                        key_use = vault_key or vault_mod.get_active_key_passive()
                        try:
                            if key_use is None:
                                raise RuntimeError("Chave do Cofre indisponível em memória.")
                            vault_mod.encrypt_path_tree(final_path, key_use, delete_original=True)
                            with self._lock:
                                j = self._find_locked(job_id)
                                if j:
                                    j["status"] = "done"
                                    j["progress"] = 100.0
                                    j["speed"] = None
                                    j["eta"] = None
                                    j["size"] = _format_bytes(downloaded)
                                    j["filepath"] = None
                                    j["in_vault"] = "encrypted"
                                    j["auto_encrypted"] = True
                                    j["destination"] = "Cofre (AES-256) ← auto"
                                    j["title"] = final_path.name
                                    j["finished_at"] = int(time.time())
                                    self._save_locked()
                            return
                        except Exception as exc:
                            with self._lock:
                                j = self._find_locked(job_id)
                                if j:
                                    j["status"] = "done"
                                    j["progress"] = 100.0
                                    j["speed"] = None
                                    j["eta"] = None
                                    j["size"] = _format_bytes(downloaded)
                                    j["filepath"] = None
                                    j["title"] = final_path.name
                                    j["error"] = f"Baixado na Opção A, mas não foi possível mover para AES-256: {exc}"[:300]
                                    j["finished_at"] = int(time.time())
                                    self._save_locked()
                            return

                probed_direct_res = _probe_file_resolution(final_path)
                with self._lock:
                    j = self._find_locked(job_id)
                    if j:
                        j["status"] = "done"
                        j["progress"] = 100.0
                        j["speed"] = None
                        j["eta"] = None
                        j["size"] = _format_bytes(downloaded)
                        j["integrity"] = direct_int_status
                        j["integrity_error"] = direct_int_err
                        j["integrity_checked_at"] = int(time.time())
                        if probed_direct_res:
                            j["resolution"] = probed_direct_res
                        j["filepath"] = None if in_vault else str(final_path)
                        if in_vault == "open":
                            j["vault_filename"] = final_path.name
                        elif not in_vault:
                            j["filename"] = final_path.name
                        j["downloaded_count"] = 1
                        j["title"] = final_path.name
                        j["finished_at"] = int(time.time())
                        self._save_locked()
                if in_vault != "encrypted":
                    try:
                        from .file_manager import THUMB_CACHE_DIR, enqueue_auto_cache_file

                        if in_vault == "open":
                            from . import vault as vault_mod

                            cdir, fmode = vault_mod.VAULT_CACHE_DIR, 0o600
                        else:
                            cdir, fmode = THUMB_CACHE_DIR, 0o600
                        enqueue_auto_cache_file(final_path, cache_dir=cdir, file_mode=fmode)
                    except Exception as _exc:
                        logger.debug("Ignored exception in %s: %s", __name__, _exc)
        except Exception as exc:
            if tmp_name and os.path.exists(tmp_name):
                try:
                    os.unlink(tmp_name)
                except OSError:
                    pass
            with self._lock:
                j = self._find_locked(job_id)
                if j:
                    j["status"] = "canceled" if job_id in self._canceled else "error"
                    j["error"] = str(exc)[:300]
                    j["finished_at"] = int(time.time())
                    self._save_locked()

    def create_image_batch_job(
        self, payload: Dict[str, Any], vault_key: Optional[bytes] = None
    ) -> Dict[str, Any]:
        source_url = _check_public_http_url(payload["source_url"])
        raw_images = payload.get("images") or []
        clean_images: List[str] = []
        seen = set()
        for raw_u in raw_images:
            if len(clean_images) >= 150:
                break
            u = _check_public_http_url(str(raw_u))
            if u not in seen:
                seen.add(u)
                clean_images.append(u)
        if not clean_images:
            raise HTTPException(status_code=400, detail="Selecione pelo menos uma imagem válida.")

        vault_mode = (payload.get("vault_mode") or "none").strip().lower()
        vault_subpath = (payload.get("vault_subpath") or "").strip().strip("/")
        if vault_mode not in ("none", "open", "encrypted"):
            raise HTTPException(status_code=400, detail="Modo do Cofre inválido.")

        subfolder = _sanitize_filename(payload.get("subfolder") or "", "")[:80] if (payload.get("subfolder") or "").strip() else ""
        job_id = uuid.uuid4().hex[:12]
        in_vault: Optional[str] = None
        auto_encrypt = vault_mode == "open" and bool(payload.get("vault_auto_encrypt"))

        if vault_mode == "open":
            from . import vault as vault_mod

            if vault_key is None:
                raise HTTPException(status_code=423, detail="Cofre trancado.")
            base_sub = f"{vault_subpath}/{subfolder}".strip("/") if subfolder else vault_subpath
            disk_dest = vault_mod._resolve_open_path(base_sub)
            in_vault = "open"
            vault_subpath = base_sub
            display_dest = f"Cofre (Isolado)/{base_sub}" if base_sub else "Cofre (Isolado)"
        elif vault_mode == "encrypted":
            from . import vault as vault_mod

            if vault_key is None:
                raise HTTPException(status_code=423, detail="Cofre trancado.")
            vault_mod._ensure_vault_dirs()
            disk_dest = (vault_mod.VAULT_DIR / ".tmp" / job_id).resolve()
            in_vault = "encrypted"
            display_dest = "Cofre (AES-256)"
        else:
            dest_raw = payload.get("destination") or str(HOME_DIR / "Downloads")
            base_dir = Path(dest_raw).expanduser().resolve()
            disk_dest = (base_dir / subfolder).resolve() if subfolder else base_dir
            display_dest = str(disk_dest)

        title_base = (payload.get("title") or subfolder or urllib.parse.urlparse(source_url).netloc).strip()
        job = {
            "id": job_id,
            "url": source_url,
            "source_url": source_url,
            "auto_scrape_fallback": False,
            "title": f"{title_base[:140]} ({len(clean_images)} imagens)",
            "thumbnail": None,
            "extractor": "Imagens (Lote)",
            "engine": "images_batch",
            "quality": "images",
            "resolution": None,
            "filename": None,
            "destination": display_dest,
            "in_vault": in_vault,
            "vault_subpath": vault_subpath if in_vault == "open" else "",
            "vault_filename": None,
            "vault_auto_encrypt": auto_encrypt,
            "auto_encrypted": False,
            "allow_playlist": False,
            "subtitles": False,
            "referer": payload.get("referer") or source_url,
            "batch_images": clean_images,
            "status": "queued",
            "progress": 0.0,
            "speed": None,
            "eta": None,
            "size": None,
            "filepath": None,
            "downloaded_count": 0,
            "total_items": len(clean_images),
            "error": None,
            "created_at": int(time.time()),
            "finished_at": None,
        }

        with self._lock:
            self._disk_dests[job_id] = disk_dest
            if (vault_mode == "encrypted" or auto_encrypt) and vault_key is not None:
                self._vault_keys[job_id] = vault_key
            self._jobs.insert(0, job)
            self._save_locked()

        t = threading.Thread(target=self._run_job, args=(job_id,), daemon=True)
        t.start()
        return {k: v for k, v in job.items() if k != "batch_images"}

    def create_suamusica_zip_job(
        self,
        *,
        zip_path: Path,
        original_filename: str,
        title: str = "",
        artist: str = "",
        album: str = "",
        genre: str = "",
        cover_url: str = "",
        destination: Optional[str] = None,
        vault_mode: str = "none",
        vault_subpath: str = "",
        vault_auto_encrypt: bool = False,
        vault_key: Optional[bytes] = None,
    ) -> Dict[str, Any]:
        from . import suamusica

        vm = (vault_mode or "none").strip().lower()
        vsub = (vault_subpath or "").strip().strip("/")
        if vm not in ("none", "open", "encrypted"):
            raise HTTPException(status_code=400, detail="Modo do Cofre inválido.")

        stem = Path(original_filename or "album.zip").stem
        clean_album = (album or title or stem).strip()
        clean_artist = (artist or "").strip()
        if clean_artist and suamusica.normalizar_texto(clean_artist) not in suamusica.normalizar_texto(clean_album):
            folder_label = f"{clean_artist} - {clean_album}"
        else:
            folder_label = clean_album
        subfolder = suamusica.sanitize_filename(folder_label, "Album Sua Musica")[:100]

        job_id = uuid.uuid4().hex[:12]
        in_vault: Optional[str] = None
        auto_encrypt = vm == "open" and bool(vault_auto_encrypt)

        if vm == "open":
            from . import vault as vault_mod

            if vault_key is None:
                raise HTTPException(status_code=423, detail="Cofre trancado.")
            base_sub = f"{vsub}/{subfolder}".strip("/") if vsub else subfolder
            disk_dest = vault_mod._resolve_open_path(base_sub)
            in_vault = "open"
            vsub = base_sub
            display_dest = f"Cofre (Isolado)/{base_sub}" if base_sub else "Cofre (Isolado)"
        elif vm == "encrypted":
            from . import vault as vault_mod

            if vault_key is None:
                raise HTTPException(status_code=423, detail="Cofre trancado.")
            vault_mod._ensure_vault_dirs()
            disk_dest = (vault_mod.VAULT_DIR / ".tmp" / job_id).resolve()
            in_vault = "encrypted"
            display_dest = "Cofre (AES-256)"
        else:
            dest_raw = destination or str(HOME_DIR / "Downloads")
            base_dir = Path(dest_raw).expanduser().resolve()
            disk_dest = (base_dir / subfolder).resolve()
            display_dest = str(disk_dest)

        job = {
            "id": job_id,
            "url": "",
            "source_url": "",
            "auto_scrape_fallback": False,
            "title": (folder_label or subfolder)[:160],
            "thumbnail": cover_url.strip() or None,
            "extractor": "Sua Música (.ZIP)",
            "engine": "suamusica_zip",
            "quality": "mp3",
            "resolution": "Capa 500×500 + ID3v2.3",
            "filename": subfolder,
            "destination": display_dest,
            "in_vault": in_vault,
            "vault_subpath": vsub if in_vault == "open" else "",
            "vault_filename": None,
            "vault_auto_encrypt": auto_encrypt,
            "auto_encrypted": False,
            "allow_playlist": True,
            "subtitles": False,
            "referer": None,
            "_sm_zip_path": str(zip_path),
            "_sm_artist": clean_artist,
            "_sm_album": clean_album,
            "_sm_genre": (genre or "").strip(),
            "_sm_cover_url": (cover_url or "").strip(),
            "status": "queued",
            "progress": 0.0,
            "speed": None,
            "eta": None,
            "size": _format_bytes(zip_path.stat().st_size) if zip_path.is_file() else None,
            "filepath": None,
            "downloaded_count": 0,
            "total_items": 1,
            "error": None,
            "created_at": int(time.time()),
            "finished_at": None,
        }

        with self._lock:
            self._disk_dests[job_id] = disk_dest
            if (vm == "encrypted" or auto_encrypt) and vault_key is not None:
                self._vault_keys[job_id] = vault_key
            self._jobs.insert(0, job)
            self._save_locked()

        t = threading.Thread(target=self._run_job, args=(job_id,), daemon=True)
        t.start()
        return {k: v for k, v in job.items() if not k.startswith("_sm_")}

    def _run_suamusica_zip(self, job_id: str) -> None:
        import zipfile
        from . import suamusica

        with self._lock:
            job = self._find_locked(job_id)
            if not job:
                return
            zip_raw = str(job.pop("_sm_zip_path", "") or "")
            artist = str(job.pop("_sm_artist", "") or "")
            album_title = str(job.pop("_sm_album", "") or "")
            genre = str(job.pop("_sm_genre", "") or "")
            cover_url = str(job.pop("_sm_cover_url", "") or "")
            dest_dir = self._disk_dests.get(job_id) or Path(job["destination"])
            in_vault = job.get("in_vault")
            auto_encrypt = bool(job.get("vault_auto_encrypt"))
            vault_key = self._vault_keys.get(job_id)
            job["status"] = "processing"
            job["progress"] = 10.0
            self._save_locked()

        zip_path = Path(zip_raw) if zip_raw else None
        extracted_files: List[Path] = []
        audio_exts = {".mp3", ".m4a", ".flac", ".ogg", ".opus", ".aac", ".wav"}

        try:
            if not zip_path or not zip_path.is_file():
                raise RuntimeError("Arquivo .ZIP temporário não encontrado.")

            dest_dir.mkdir(parents=True, exist_ok=True)
            if in_vault:
                os.chmod(dest_dir, 0o700)
            dest_resolved = dest_dir.resolve()

            with zipfile.ZipFile(zip_path, "r") as zf:
                members = []
                for info in zf.infolist():
                    if info.is_dir():
                        continue
                    raw_name = info.filename.replace("\\", "/")
                    if not raw_name or raw_name.startswith("/") or "__MACOSX" in raw_name.split("/"):
                        continue
                    parts = [p for p in raw_name.split("/") if p and p != "."]
                    if not parts or any(p == ".." for p in parts):
                        continue
                    if any(p.startswith(".") for p in parts):
                        continue
                    # Reject symlinks inside zip archives
                    unix_mode = (info.external_attr >> 16) & 0o170000
                    if unix_mode == 0o120000:
                        continue
                    members.append((info, parts))

                if not members:
                    raise RuntimeError("O arquivo .ZIP não contém faixas válidas.")

                # Flatten single top-level directory inside the zip
                first_parts = {p[0] for _, p in members if len(p) > 1}
                all_nested = all(len(p) > 1 for _, p in members)
                strip_root = all_nested and len(first_parts) == 1

                max_total_bytes = 2 * 1024 * 1024 * 1024
                written_bytes = 0
                total = len(members)
                for idx, (info, parts) in enumerate(members, start=1):
                    if job_id in self._canceled:
                        raise RuntimeError("Cancelado pelo usuário")
                    rel_parts = parts[1:] if strip_root else parts
                    target_path = (dest_resolved / Path(*rel_parts)).resolve()
                    if dest_resolved not in target_path.parents and target_path != dest_resolved:
                        continue
                    target_path.parent.mkdir(parents=True, exist_ok=True)
                    with zf.open(info, "r") as src_fh, target_path.open("wb") as dst_fh:
                        while True:
                            chunk = src_fh.read(64 * 1024)
                            if not chunk:
                                break
                            written_bytes += len(chunk)
                            if written_bytes > max_total_bytes:
                                raise RuntimeError("Conteúdo extraído excedeu o limite de 2 GB.")
                            dst_fh.write(chunk)
                    if in_vault:
                        try:
                            os.chmod(target_path, 0o600)
                        except OSError:
                            pass
                    extracted_files.append(target_path)
                    with self._lock:
                        j = self._find_locked(job_id)
                        if j:
                            j["progress"] = round(10.0 + (idx / total) * 55.0, 1)

            audio_files = [p for p in extracted_files if p.suffix.lower() in audio_exts]
            if not audio_files:
                raise RuntimeError("Nenhum arquivo de áudio encontrado dentro do .ZIP.")

            # If cover_url wasn't provided, try a best-effort Sua Música search (outside Vault only)
            if not cover_url and in_vault is None:
                try:
                    q = suamusica.clean_folder_query(album_title or dest_dir.name)
                    if len(q) >= 2:
                        cands = suamusica.search_suamusica(q, limit=3)
                        if cands and float(cands[0].get("score") or 0) >= 0.45:
                            best = cands[0]
                            cover_url = best.get("cover_url") or ""
                            if not artist:
                                artist = best.get("artist") or ""
                            if not genre:
                                genre = best.get("genre") or ""
                except Exception as exc:
                    logger.debug("suamusica_zip auto cover lookup skipped: %s", exc)

            # Group audio files by parent directory and apply cover + ID3v2.3
            audio_dirs = sorted({p.parent for p in audio_files}, key=lambda p: str(p))
            updated_tracks = 0
            cover_saved = False
            for idx, adir in enumerate(audio_dirs, start=1):
                try:
                    res = suamusica.apply_suamusica_to_folder(
                        adir,
                        artist=artist,
                        album=album_title,
                        genre=genre,
                        cover_url=cover_url,
                        save_folder_cover=True,
                        write_id3=True,
                    )
                    updated_tracks += int(res.get("updated_tracks") or 0)
                    cover_saved = cover_saved or bool(res.get("folder_cover_saved"))
                except Exception as exc:
                    logger.debug("suamusica_zip tag skipped for %s: %s", adir, exc)
                with self._lock:
                    j = self._find_locked(job_id)
                    if j:
                        j["progress"] = round(65.0 + (idx / max(1, len(audio_dirs))) * 25.0, 1)

            int_status, int_err = _check_downloaded_files_integrity(audio_files)

            if in_vault == "encrypted" and vault_key is not None:
                enc_names = self._encrypt_dir_into_vault(job_id, dest_dir, vault_key)
                with self._lock:
                    j = self._find_locked(job_id)
                    if j:
                        j["status"] = "done"
                        j["progress"] = 100.0
                        j["filepath"] = None
                        j["downloaded_count"] = len(audio_files)
                        j["total_items"] = len(audio_files)
                        j["integrity"] = int_status
                        j["integrity_error"] = int_err
                        j["title"] = f"{album_title} ({len(enc_names)} arquivos · AES-256)"
                        j["finished_at"] = int(time.time())
                        self._save_locked()
                return

            if in_vault == "open" and auto_encrypt and vault_key is not None:
                enc_names = self._encrypt_dir_into_vault(job_id, dest_dir, vault_key)
                shutil.rmtree(dest_dir, ignore_errors=True)
                with self._lock:
                    j = self._find_locked(job_id)
                    if j:
                        j["status"] = "done"
                        j["progress"] = 100.0
                        j["filepath"] = None
                        j["in_vault"] = "encrypted"
                        j["auto_encrypted"] = True
                        j["destination"] = "Cofre (AES-256)"
                        j["downloaded_count"] = len(audio_files)
                        j["total_items"] = len(audio_files)
                        j["integrity"] = int_status
                        j["integrity_error"] = int_err
                        j["title"] = f"{album_title} ({len(enc_names)} arquivos · AES-256)"
                        j["finished_at"] = int(time.time())
                        self._save_locked()
                return

            with self._lock:
                j = self._find_locked(job_id)
                if j:
                    j["status"] = "done"
                    j["progress"] = 100.0
                    j["downloaded_count"] = len(audio_files)
                    j["total_items"] = len(audio_files)
                    j["integrity"] = int_status
                    j["integrity_error"] = int_err
                    j["integrity_checked_at"] = int(time.time())
                    j["resolution"] = (
                        f"{len(audio_files)} faixas · "
                        f"{'capa.jpg + ' if cover_saved else ''}"
                        f"ID3v2.3 ({updated_tracks}/{len(audio_files)})"
                    )
                    if in_vault == "open":
                        j["filepath"] = None
                        j["vault_filename"] = audio_files[0].name
                    else:
                        j["filepath"] = str(dest_dir)
                        j["filename"] = dest_dir.name
                    j["finished_at"] = int(time.time())
                    self._save_locked()
        except Exception as exc:
            with self._lock:
                j = self._find_locked(job_id)
                if j:
                    j["status"] = "canceled" if job_id in self._canceled else "error"
                    j["error"] = str(exc)[:300]
                    j["finished_at"] = int(time.time())
                    self._save_locked()
        finally:
            if zip_path and zip_path.exists():
                try:
                    zip_path.unlink()
                except OSError:
                    pass

    def _run_image_batch(self, job_id: str) -> None:
        with self._lock:
            job = self._find_locked(job_id)
            if not job:
                return
            dest_dir = self._disk_dests.get(job_id) or Path(job["destination"])
            urls = list(job.get("batch_images") or [])
            referer = job.get("referer") or job.get("source_url") or job.get("url")
            in_vault = job.get("in_vault")
            wants_auto_enc = bool(job.get("vault_auto_encrypt"))
            vault_key = self._vault_keys.get(job_id)

        dest_dir.mkdir(parents=True, exist_ok=True)
        if in_vault:
            try:
                os.chmod(dest_dir, 0o700)
            except OSError:
                pass

        max_file_bytes = 50 * 1024 * 1024
        used_names = set()
        name_lock = threading.Lock()
        done_count = 0
        ok_files: List[Path] = []
        total_bytes = 0
        fail_count = 0
        last_err = ""

        def _download_one(idx_url: Tuple[int, str]) -> Tuple[Optional[Path], int, Optional[str]]:
            idx, img_url = idx_url
            if job_id in self._canceled:
                return None, 0, "cancelado"
            try:
                clean_u = _check_public_http_url(img_url)
                headers = {
                    "User-Agent": _BROWSER_UA,
                    "Accept": "image/avif,image/webp,image/apng,image/*,*/*;q=0.8",
                }
                if referer:
                    headers["Referer"] = referer
                    orig = _origin_from_url(referer)
                    if orig:
                        headers["Origin"] = orig
                req = urllib.request.Request(clean_u, headers=headers)
                with _SAFE_URL_OPENER.open(req, timeout=15) as resp:
                    final_u = resp.geturl() or clean_u
                    if final_u != clean_u:
                        _check_public_http_url(final_u)
                    ctype = (resp.headers.get("Content-Type") or "").split(";", 1)[0].strip().lower()
                    head = resp.read(64)
                    if not _is_valid_image_bytes(ctype, head):
                        return None, 0, "não é imagem válida"
                    ext = _detect_image_ext(final_u, ctype, head)
                    raw_bn = urllib.parse.unquote(os.path.basename(urllib.parse.urlparse(final_u).path))
                    stem = _sanitize_filename(os.path.splitext(raw_bn)[0] if raw_bn else f"img_{idx + 1}", f"img_{idx + 1}")[:90]
                    with name_lock:
                        cand_name = f"{stem}.{ext}"
                        if cand_name.lower() in used_names or (dest_dir / cand_name).exists():
                            cand_name = f"{idx + 1:03d}_{stem}.{ext}"
                        used_names.add(cand_name.lower())
                    final_path = dest_dir / cand_name
                    tmp_path = dest_dir / f".{cand_name}.{job_id}.part"
                    size = 0
                    try:
                        with tmp_path.open("wb") as fh:
                            fh.write(head)
                            size += len(head)
                            while True:
                                if job_id in self._canceled:
                                    raise RuntimeError("cancelado")
                                chunk = resp.read(64 * 1024)
                                if not chunk:
                                    break
                                size += len(chunk)
                                if size > max_file_bytes:
                                    raise RuntimeError("imagem > 50 MB")
                                fh.write(chunk)
                        os.chmod(tmp_path, 0o600 if in_vault else 0o644)
                        tmp_path.replace(final_path)
                        return final_path, size, None
                    except Exception:
                        try:
                            tmp_path.unlink(missing_ok=True)
                        except OSError:
                            pass
                        raise
            except Exception as exc:
                return None, 0, str(exc)[:120]

        with ThreadPoolExecutor(max_workers=3) as pool:
            for fp_out, sz_out, err_out in pool.map(_download_one, enumerate(urls)):
                done_count += 1
                if fp_out is not None:
                    ok_files.append(fp_out)
                    total_bytes += sz_out
                else:
                    fail_count += 1
                    if err_out and err_out != "cancelado":
                        last_err = err_out
                pct = round((done_count / max(1, len(urls))) * 100.0, 1)
                with self._lock:
                    j = self._find_locked(job_id)
                    if j and j["status"] == "downloading":
                        j["progress"] = pct
                        j["downloaded_count"] = len(ok_files)
                        j["size"] = _format_bytes(total_bytes)
                        j["speed"] = f"{done_count}/{len(urls)}"

        if job_id in self._canceled:
            with self._lock:
                j = self._find_locked(job_id)
                if j:
                    j["status"] = "canceled"
                    j["error"] = "Cancelado pelo usuário"
                    j["finished_at"] = int(time.time())
                    self._save_locked()
            return

        if not ok_files:
            with self._lock:
                j = self._find_locked(job_id)
                if j:
                    j["status"] = "error"
                    j["error"] = last_err or "Nenhuma imagem pôde ser baixada."
                    j["finished_at"] = int(time.time())
                    self._save_locked()
            return

        if in_vault == "encrypted" or (in_vault == "open" and wants_auto_enc):
            from . import vault as vault_mod

            with self._lock:
                j = self._find_locked(job_id)
                if j:
                    j["status"] = "processing"
                    j["progress"] = 100.0
                    self._save_locked()
            key_use = vault_key or vault_mod.get_active_key_passive()
            if key_use is not None:
                enc_names: List[str] = []
                for fp_item in ok_files:
                    if in_vault == "encrypted":
                        entry = vault_mod._encrypt_stream_from_iter(fp_item.name, self._file_chunks(fp_item), key_use)
                        enc_names.append(entry["name"])
                    else:
                        enc_names.extend(vault_mod.encrypt_path_tree(fp_item, key_use, delete_original=True))
                if in_vault == "open":
                    try:
                        if dest_dir.is_dir() and not any(dest_dir.iterdir()):
                            dest_dir.rmdir()
                    except OSError:
                        pass
                with self._lock:
                    j = self._find_locked(job_id)
                    if j:
                        j.pop("batch_images", None)
                        j["status"] = "done"
                        j["progress"] = 100.0
                        j["filepath"] = None
                        j["in_vault"] = "encrypted"
                        if wants_auto_enc:
                            j["auto_encrypted"] = True
                            j["destination"] = "Cofre (AES-256) ← auto"
                        j["downloaded_count"] = len(enc_names)
                        j["size"] = _format_bytes(total_bytes)
                        if fail_count:
                            j["error"] = f"{fail_count} imagem(ns) ignorada(s)/falharam."
                        j["finished_at"] = int(time.time())
                        self._save_locked()
                return

        try:
            from .file_manager import THUMB_CACHE_DIR, enqueue_auto_cache_file

            if in_vault == "open":
                from . import vault as vault_mod

                cdir, fmode = vault_mod.VAULT_CACHE_DIR, 0o600
            else:
                cdir, fmode = THUMB_CACHE_DIR, 0o600
            for dfp in ok_files:
                enqueue_auto_cache_file(dfp, cache_dir=cdir, file_mode=fmode)
        except Exception as _exc:
            logger.debug("Ignored exception in %s: %s", __name__, _exc)

        with self._lock:
            j = self._find_locked(job_id)
            if j:
                j.pop("batch_images", None)
                j["status"] = "done"
                j["progress"] = 100.0
                j["speed"] = None
                j["eta"] = None
                j["size"] = _format_bytes(total_bytes)
                j["downloaded_count"] = len(ok_files)
                j["filepath"] = None if in_vault else str(dest_dir)
                if in_vault == "open" and len(ok_files) == 1:
                    j["vault_filename"] = ok_files[0].name
                elif not in_vault and len(ok_files) == 1:
                    j["filename"] = ok_files[0].name
                if fail_count:
                    j["error"] = f"{fail_count} imagem(ns) não puderam ser baixadas."
                j["finished_at"] = int(time.time())
                self._save_locked()

    def cancel_job(self, job_id: str) -> Dict[str, Any]:
        with self._lock:
            job = self._find_locked(job_id)
            if not job:
                raise HTTPException(status_code=404, detail="Download não encontrado.")
            self._canceled.add(job_id)
            proc = self._procs.get(job_id)
            if job["status"] == "queued":
                job["status"] = "canceled"
                job["error"] = "Cancelado pelo usuário"
                job["finished_at"] = int(time.time())
                self._save_locked()

        if proc and proc.poll() is None:
            try:
                os.killpg(proc.pid, signal.SIGTERM)
                for _ in range(10):
                    if proc.poll() is not None:
                        break
                    time.sleep(0.1)
                if proc.poll() is None:
                    os.killpg(proc.pid, signal.SIGKILL)
            except OSError:
                pass

        with self._lock:
            job = self._find_locked(job_id)
            return dict(job) if job else {"id": job_id, "status": "canceled"}

    def delete_job(self, job_id: str) -> Dict[str, Any]:
        self.cancel_job(job_id) if any(
            j.get("id") == job_id and j.get("status") in ("queued", "downloading", "processing")
            for j in self._jobs
        ) else None
        with self._lock:
            before = len(self._jobs)
            self._jobs = [j for j in self._jobs if j.get("id") != job_id]
            if len(self._jobs) == before:
                raise HTTPException(status_code=404, detail="Download não encontrado.")
            self._canceled.discard(job_id)
            self._save_locked()
        return {"deleted": True, "id": job_id}

    def _resolve_job_disk_file(self, job: Dict[str, Any]) -> Optional[Path]:
        in_v = job.get("in_vault")
        if in_v == "encrypted":
            return None
        if in_v == "open":
            from . import vault as vault_mod

            sub = str(job.get("vault_subpath") or "").strip("/")
            fname = str(job.get("vault_filename") or "")
            if not fname:
                return None
            rel = f"{sub}/{fname}" if sub else fname
            try:
                p = vault_mod._resolve_open_path(rel)
                return p if p.is_file() else None
            except Exception:
                try:
                    p2 = vault_mod._resolve_open_path(fname)
                    return p2 if p2.is_file() else None
                except Exception:
                    return None
        fp_raw = job.get("filepath")
        if fp_raw:
            p = Path(str(fp_raw))
            if p.is_file():
                return p
            if p.is_dir() and job.get("filename"):
                cand = p / str(job["filename"])
                if cand.is_file():
                    return cand
        dest = str(job.get("destination") or "")
        fname = str(job.get("filename") or "")
        if dest and fname:
            cand = Path(dest) / fname
            if cand.is_file():
                return cand
        return None

    def verify_history_integrity(
        self,
        *,
        include_vault: bool = False,
        job_id: Optional[str] = None,
    ) -> Dict[str, Any]:
        from . import storage_tools

        with self._lock:
            targets = [
                dict(j)
                for j in self._jobs
                if j.get("status") == "done"
                and (job_id is None or j.get("id") == job_id)
                and (include_vault or not j.get("in_vault"))
            ]

        checked = 0
        ok_count = 0
        corrupted_count = 0
        missing_count = 0
        encrypted_count = 0
        corrupted_ids: List[str] = []
        now = int(time.time())

        for snap in targets:
            jid = str(snap.get("id") or "")
            if snap.get("in_vault") == "encrypted":
                encrypted_count += 1
                with self._lock:
                    j = self._find_locked(jid)
                    if j:
                        j["integrity"] = "encrypted"
                        j["integrity_error"] = None
                        j["integrity_checked_at"] = now
                continue
            checked += 1
            fp = self._resolve_job_disk_file(snap)
            if fp is None:
                status_i = "missing"
                err_i = "Arquivo não encontrado no destino"
                missing_count += 1
            else:
                res = storage_tools.check_media_integrity(fp)
                if res.get("ok", True):
                    status_i = "ok"
                    err_i = None
                    ok_count += 1
                else:
                    status_i = "corrupted"
                    err_i = str(res.get("reason") or "Arquivo corrompido")
                    corrupted_count += 1
                    corrupted_ids.append(jid)
            with self._lock:
                j = self._find_locked(jid)
                if j:
                    j["integrity"] = status_i
                    j["integrity_error"] = err_i
                    j["integrity_checked_at"] = now

        with self._lock:
            self._save_locked()

        return {
            "ok": True,
            "checked": checked,
            "ok_count": ok_count,
            "corrupted_count": corrupted_count,
            "missing_count": missing_count,
            "encrypted_count": encrypted_count,
            "corrupted_ids": corrupted_ids,
        }

    def prepare_redownload(
        self,
        job_id: str,
        *,
        allow_vault: bool = False,
        owner: str = "admin",
    ) -> Dict[str, Any]:
        with self._lock:
            job = self._find_locked(job_id)
            if not job:
                raise HTTPException(status_code=404, detail="Download não encontrado.")
            snap = dict(job)
        if snap.get("in_vault") and not allow_vault:
            raise HTTPException(status_code=423, detail="Destranque o Cofre para rebaixar este item.")
        src_url = str(snap.get("source_url") or snap.get("url") or "").strip()
        if not src_url:
            raise HTTPException(status_code=400, detail="Este registro não possui link salvo para rebaixar.")

        # Move corrupted old file to Trash (or remove) before re-downloading
        if snap.get("integrity") == "corrupted":
            old_fp = self._resolve_job_disk_file(snap)
            if old_fp is not None and old_fp.is_file():
                from . import trash_manager

                is_v = snap.get("in_vault") == "open"
                try:
                    if trash_manager.is_trash_enabled():
                        orig_disp = str(snap.get("vault_filename") or old_fp.name) if is_v else str(old_fp)
                        if is_v and snap.get("vault_subpath"):
                            orig_disp = f"{str(snap['vault_subpath']).strip('/')}/{orig_disp}"
                        trash_manager.move_to_trash(
                            old_fp, is_vault=is_v, owner=owner, original_path=orig_disp
                        )
                    else:
                        old_fp.unlink()
                except Exception:
                    try:
                        old_fp.unlink()
                    except OSError:
                        pass
        return {
            "url": src_url,
            "quality": str(snap.get("quality") or "best"),
            "destination": str(snap.get("destination") or ""),
            "in_vault": snap.get("in_vault"),
            "vault_subpath": str(snap.get("vault_subpath") or ""),
            "vault_auto_encrypt": bool(snap.get("vault_auto_encrypt")),
        }

    def clear_history(self, include_vault: bool = True) -> Dict[str, Any]:
        with self._lock:
            before = len(self._jobs)
            self._jobs = [
                j
                for j in self._jobs
                if j.get("status") in ("queued", "downloading", "processing")
                or (not include_vault and j.get("in_vault"))
            ]
            removed = before - len(self._jobs)
            self._save_locked()
        return {"removed": removed}


download_manager = DownloadManager()
