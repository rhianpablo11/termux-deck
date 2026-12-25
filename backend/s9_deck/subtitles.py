import gzip
import hashlib
import json
import os
import re
import shutil
import struct
import subprocess
import tempfile
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

from fastapi import HTTPException

from .config import load_media_settings

SUB_EXTS = (".srt", ".vtt", ".ass", ".ssa")
TEXT_SUB_CODECS = {"subrip", "srt", "ass", "ssa", "webvtt", "mov_text", "text"}
_VIDEO_EXTS = {".mp4", ".webm", ".m4v", ".mov", ".mkv", ".ogv", ".avi"}
_ALLOWED_SUB_HOSTS = {"dl.opensubtitles.org", "www.opensubtitles.org"}
_MAX_SUB_DOWNLOAD_BYTES = 5 * 1024 * 1024  # 5 MB
_OS_UA = "TemporaryUserAgent"

_SRT_TIME_RE = re.compile(
    r"(\d{1,2}):(\d{2}):(\d{2})[,.](\d{1,3})\s*-->\s*(\d{1,2}):(\d{2}):(\d{2})[,.](\d{1,3})(.*)"
)
_FONT_TAG_RE = re.compile(r"</?font\b[^>]*>", re.IGNORECASE)
_EP_RE = re.compile(r"(?:^|[\s._-])S(\d{1,2})[\s._-]*E(\d{1,2})(?:$|[\s._-])", re.IGNORECASE)
_EP_X_RE = re.compile(r"(?:^|[\s._-])(\d{1,2})x(\d{1,2})(?:$|[\s._-])", re.IGNORECASE)
_YEAR_RE = re.compile(r"(?:^|[\s._\-(\[])((?:19|20)\d{2})(?:$|[\s._\-)\]])")
_RELEASE_SOURCE_RE = re.compile(r"\b(web-dl|webdl|webrip|bluray|bdrip|brrip|hdtv|remux|dvdrip)\b", re.IGNORECASE)
_RES_RE = re.compile(r"\b(2160p|1080p|720p|480p|4k)\b", re.IGNORECASE)
_GROUP_RE = re.compile(r"-([A-Za-z0-9]{2,20})(?:\.[A-Za-z0-9]{2,4})?$")

_AUTO_SUB_LOCK = threading.Lock()
_AUTO_SUB_ATTEMPTED: Dict[str, float] = {}  # "path:mtime" -> ts
_AUTO_SUB_RETRY_SECONDS = 6 * 3600


def _decode_text(raw: bytes) -> str:
    for enc in ("utf-8-sig", "utf-8", "cp1252", "latin-1"):
        try:
            return raw.decode(enc)
        except UnicodeDecodeError:
            continue
    return raw.decode("utf-8", errors="replace")


def _infer_lang_meta(name: str) -> Tuple[str, str, bool]:
    low = name.lower()
    forced = "forced" in low
    sdh = "sdh" in low or ".hi." in low
    if any(k in low for k in ("pt-br", "pt_br", ".pob.", ".por.", ".pb.", "brazil")):
        label = "Português (BR)"
        lang = "pt-BR"
    elif any(k in low for k in (".pt.", "portug")):
        label = "Português"
        lang = "pt"
    elif any(k in low for k in (".en.", ".eng.", "english")):
        label = "Inglês"
        lang = "en"
    elif any(k in low for k in (".es.", ".spa.", "spanish", "espanol")):
        label = "Espanhol"
        lang = "es"
    else:
        label = "Legenda"
        lang = "und"
    if forced:
        label += " (Forçada)"
    elif sdh:
        label += " (SDH)"
    return lang, label, forced


def _probe_embedded_subtitles(video_path: Path) -> List[Dict[str, Any]]:
    if not shutil.which("ffprobe"):
        return []
    try:
        res = subprocess.run(
            [
                "ffprobe",
                "-v",
                "error",
                "-analyzeduration",
                "500000",
                "-probesize",
                "1000000",
                "-select_streams",
                "s",
                "-show_entries",
                "stream=index,codec_name:stream_tags=language,title:stream_disposition=forced,default",
                "-of",
                "json",
                str(video_path),
            ],
            capture_output=True,
            text=True,
            timeout=3.0,
            check=False,
        )
        if res.returncode != 0 or not res.stdout.strip():
            return []
        data = json.loads(res.stdout)
        streams = data.get("streams") or []
        out: List[Dict[str, Any]] = []
        sub_ord = 0
        for st in streams:
            codec = str(st.get("codec_name") or "").lower()
            if codec not in TEXT_SUB_CODECS:
                sub_ord += 1
                continue
            tags = st.get("tags") or {}
            disp = st.get("disposition") or {}
            lang_raw = str(tags.get("language") or "und").lower()
            title_raw = str(tags.get("title") or "").strip()
            forced = bool(disp.get("forced")) or "forced" in title_raw.lower()
            if lang_raw in ("pob", "pb", "pt-br", "pt_br"):
                lang = "pt-BR"
                label = title_raw or "Português (BR)"
            elif lang_raw in ("por", "pt"):
                lang = "pt"
                label = title_raw or "Português"
            elif lang_raw in ("eng", "en"):
                lang = "en"
                label = title_raw or "Inglês"
            elif lang_raw in ("spa", "es"):
                lang = "es"
                label = title_raw or "Espanhol"
            else:
                lang = lang_raw
                label = title_raw or f"Faixa #{sub_ord + 1} ({lang_raw})"
            if forced and "forç" not in label.lower() and "forced" not in label.lower():
                label += " (Forçada)"
            out.append(
                {
                    "id": f"emb:{sub_ord}",
                    "source": "embedded",
                    "ref": str(sub_ord),
                    "label": f"{label} [embutida]",
                    "lang": lang,
                    "forced": forced,
                    "default": False,
                }
            )
            sub_ord += 1
        return out
    except Exception:
        return []


def list_video_subtitles(video_path: Path) -> List[Dict[str, Any]]:
    if not video_path.exists() or not video_path.is_file():
        raise HTTPException(status_code=404, detail="Vídeo não encontrado.")

    tracks: List[Dict[str, Any]] = []
    parent = video_path.parent
    stem_low = video_path.stem.lower()

    # Verifica quantos vídeos existem na mesma pasta para permitir .srt solto quando só há 1 filme
    sibling_videos = 0
    try:
        with os.scandir(parent) as it:
            for item in it:
                if item.name.startswith("."):
                    continue
                if Path(item.name).suffix.lower() in _VIDEO_EXTS:
                    sibling_videos += 1
                    if sibling_videos > 1:
                        break
    except OSError:
        pass

    try:
        sidecars: List[Path] = []
        with os.scandir(parent) as it:
            for item in it:
                name = item.name
                if name.startswith("."):
                    continue
                p = Path(item.path)
                if p.suffix.lower() not in SUB_EXTS:
                    continue
                try:
                    if not item.is_file(follow_symlinks=False):
                        continue
                except OSError:
                    continue
                name_low = name.lower()
                if name_low.startswith(stem_low) or sibling_videos <= 1:
                    sidecars.append(p)
        sidecars.sort(key=lambda p: p.name.lower())
        for sp in sidecars:
            lang, label, forced = _infer_lang_meta(sp.name)
            tracks.append(
                {
                    "id": f"side:{sp.name}",
                    "source": "sidecar",
                    "ref": sp.name,
                    "label": label,
                    "lang": lang,
                    "forced": forced,
                    "default": False,
                }
            )
    except OSError:
        pass

    tracks.extend(_probe_embedded_subtitles(video_path))

    # Seleciona melhor faixa padrão (prioriza PT-BR/PT completa, depois PT forçada)
    best_idx = -1
    best_score = -1
    for i, tr in enumerate(tracks):
        sc = 0
        if tr["lang"] == "pt-BR":
            sc += 50
        elif tr["lang"] == "pt":
            sc += 40
        elif tr["lang"] == "und" and tr["source"] == "sidecar":
            sc += 20
        elif tr["lang"] == "en":
            sc += 10
        if not tr["forced"]:
            sc += 15
        if tr["source"] == "sidecar":
            sc += 5
        if sc > best_score:
            best_score = sc
            best_idx = i
    if best_idx >= 0:
        tracks[best_idx]["default"] = True

    return tracks


def _ts_to_ms(h: str, m: str, s: str, ms: str) -> int:
    ms_padded = ms.ljust(3, "0")[:3]
    return ((int(h) * 3600 + int(m) * 60 + int(s)) * 1000) + int(ms_padded)


def _ms_to_vtt_ts(total_ms: int) -> str:
    clamped = max(0, int(total_ms))
    h = clamped // 3_600_000
    clamped %= 3_600_000
    m = clamped // 60_000
    clamped %= 60_000
    s = clamped // 1000
    ms = clamped % 1000
    return f"{h:02d}:{m:02d}:{s:02d}.{ms:03d}"


def _convert_text_to_vtt(raw_text: str, offset_ms: int = 0) -> str:
    text = raw_text.replace("\r\n", "\n").replace("\r", "\n").lstrip("\ufeff")
    lines = text.split("\n")
    out: List[str] = ["WEBVTT", ""]
    start_idx = 0
    if lines and lines[0].strip().upper().startswith("WEBVTT"):
        start_idx = 1

    for line in lines[start_idx:]:
        m = _SRT_TIME_RE.match(line.strip())
        if m:
            h1, m1, s1, ms1, h2, m2, s2, ms2, rest = m.groups()
            t1 = _ts_to_ms(h1, m1, s1, ms1) + offset_ms
            t2 = _ts_to_ms(h2, m2, s2, ms2) + offset_ms
            if t2 < 0:
                t2 = 0
            out.append(f"{_ms_to_vtt_ts(t1)} --> {_ms_to_vtt_ts(t2)}{rest}")
        else:
            cleaned = _FONT_TAG_RE.sub("", line)
            out.append(cleaned)
    return "\n".join(out) + "\n"


def _extract_vtt_via_ffmpeg(
    src: Path,
    map_spec: Optional[str],
    cache_dir: Path,
    file_mode: int = 0o600,
) -> str:
    if not shutil.which("ffmpeg"):
        raise HTTPException(status_code=501, detail="ffmpeg indisponível para converter legenda.")
    st = src.stat()
    key = hashlib.sha256(
        f"subvtt1|{src}|{st.st_mtime_ns}|{st.st_size}|{map_spec or '0'}".encode("utf-8")
    ).hexdigest()[:24]
    cache_dir.mkdir(parents=True, exist_ok=True)
    cp = cache_dir / f"{key}.vtt"
    if cp.is_file() and cp.stat().st_size > 0:
        return cp.read_text(encoding="utf-8", errors="replace")

    cmd = ["ffmpeg", "-nostdin", "-hide_banner", "-loglevel", "error", "-i", str(src)]
    if map_spec:
        cmd += ["-map", map_spec]
    cmd += ["-f", "webvtt", "pipe:1"]

    try:
        res = subprocess.run(cmd, capture_output=True, timeout=25, check=False)
    except subprocess.TimeoutExpired:
        raise HTTPException(status_code=504, detail="Tempo esgotado ao extrair legenda embutida.")

    if res.returncode != 0 or not res.stdout:
        raise HTTPException(status_code=404, detail="Não foi possível extrair esta faixa de legenda.")

    vtt = _decode_text(res.stdout)
    try:
        fd, tmp = tempfile.mkstemp(prefix=".sub.", suffix=".vtt", dir=str(cache_dir))
        with os.fdopen(fd, "wb") as fh:
            fh.write(vtt.encode("utf-8"))
        os.chmod(tmp, file_mode)
        os.replace(tmp, cp)
    except OSError:
        pass
    return vtt


def render_subtitle_vtt(
    video_path: Path,
    source: str,
    ref: str,
    offset_ms: int = 0,
    cache_dir: Optional[Path] = None,
) -> str:
    from .file_manager import THUMB_CACHE_DIR

    cdir = cache_dir if cache_dir is not None else THUMB_CACHE_DIR
    safe_offset = max(-300_000, min(300_000, int(offset_ms)))

    if source == "sidecar":
        if not ref or "/" in ref or "\\" in ref or ".." in ref or "\x00" in ref:
            raise HTTPException(status_code=400, detail="Nome de legenda inválido.")
        sub_path = (video_path.parent / ref).resolve()
        if sub_path.parent != video_path.parent.resolve():
            raise HTTPException(status_code=403, detail="Legenda fora da pasta do vídeo.")
        if not sub_path.is_file() or sub_path.suffix.lower() not in SUB_EXTS:
            raise HTTPException(status_code=404, detail="Arquivo de legenda não encontrado.")
        if sub_path.suffix.lower() in (".ass", ".ssa"):
            raw_vtt = _extract_vtt_via_ffmpeg(sub_path, None, cdir)
            return _convert_text_to_vtt(raw_vtt, offset_ms=safe_offset)
        raw_text = _decode_text(sub_path.read_bytes())
        return _convert_text_to_vtt(raw_text, offset_ms=safe_offset)

    if source == "embedded":
        try:
            idx = int(ref)
        except ValueError:
            raise HTTPException(status_code=400, detail="Índice de legenda embutida inválido.")
        if idx < 0 or idx > 50:
            raise HTTPException(status_code=400, detail="Índice de legenda fora do intervalo.")
        raw_vtt = _extract_vtt_via_ffmpeg(video_path, f"0:s:{idx}", cdir)
        return _convert_text_to_vtt(raw_vtt, offset_ms=safe_offset)

    raise HTTPException(status_code=400, detail="Fonte de legenda inválida.")


def compute_opensubtitles_hash(video_path: Path) -> Tuple[Optional[str], int]:
    try:
        sz = video_path.stat().st_size
        block = 65536
        if sz < block * 2:
            return None, sz
        h = sz
        with video_path.open("rb") as f:
            for _ in range(block // 8):
                h = (h + struct.unpack("<q", f.read(8))[0]) & 0xFFFFFFFFFFFFFFFF
            f.seek(max(0, sz - block))
            for _ in range(block // 8):
                h = (h + struct.unpack("<q", f.read(8))[0]) & 0xFFFFFFFFFFFFFFFF
        return f"{h:016x}", sz
    except OSError:
        return None, 0


def parse_media_filename(name: str) -> Dict[str, Any]:
    stem = Path(name).stem
    season: Optional[int] = None
    episode: Optional[int] = None
    year: Optional[str] = None

    m_ep = _EP_RE.search(stem) or _EP_X_RE.search(stem)
    if m_ep:
        season = int(m_ep.group(1))
        episode = int(m_ep.group(2))
        title_part = stem[: m_ep.start()]
    else:
        m_yr = _YEAR_RE.search(stem)
        if m_yr:
            year = m_yr.group(1)
            title_part = stem[: m_yr.start()]
        else:
            title_part = stem

    title = re.sub(r"[._]+", " ", title_part).strip(" -_()[]")
    src_match = _RELEASE_SOURCE_RE.search(stem)
    res_match = _RES_RE.search(stem)
    grp_match = _GROUP_RE.search(stem)

    return {
        "title": title or stem,
        "season": season,
        "episode": episode,
        "year": year,
        "source_token": src_match.group(1).lower().replace("-", "") if src_match else "",
        "res_token": res_match.group(1).lower() if res_match else "",
        "group_token": grp_match.group(1).lower() if grp_match else "",
    }


def _fetch_os_json(url: str) -> List[Dict[str, Any]]:
    req = urllib.request.Request(url, headers={"User-Agent": _OS_UA})
    try:
        with urllib.request.urlopen(req, timeout=8) as resp:
            raw = resp.read()
            if not raw:
                return []
            data = json.loads(raw.decode("utf-8", errors="replace"))
            return data if isinstance(data, list) else []
    except Exception:
        return []


def _is_allowed_os_url(url: str) -> bool:
    try:
        p = urllib.parse.urlparse(url)
        return p.scheme == "https" and (p.hostname or "").lower() in _ALLOWED_SUB_HOSTS
    except Exception:
        return False


def search_online_subtitles(video_path: Path, lang: str = "pob") -> Dict[str, Any]:
    if not video_path.exists() or not video_path.is_file():
        raise HTTPException(status_code=404, detail="Vídeo não encontrado.")
    clean_lang = lang if lang in ("pob", "por", "eng", "spa") else "pob"
    parsed = parse_media_filename(video_path.name)
    mh, sz = compute_opensubtitles_hash(video_path)

    raw_items: List[Dict[str, Any]] = []
    if mh and sz > 0:
        raw_items.extend(
            _fetch_os_json(
                f"https://rest.opensubtitles.org/search/moviebytesize-{sz}/moviehash-{mh}/sublanguageid-{clean_lang}"
            )
        )

    title_q = urllib.parse.quote(parsed["title"])
    if parsed["season"] is not None and parsed["episode"] is not None:
        url_q = (
            f"https://rest.opensubtitles.org/search/episode-{parsed['episode']}"
            f"/query-{title_q}/season-{parsed['season']}/sublanguageid-{clean_lang}"
        )
    else:
        url_q = f"https://rest.opensubtitles.org/search/query-{title_q}/sublanguageid-{clean_lang}"
    raw_items.extend(_fetch_os_json(url_q))

    seen = set()
    scored: List[Tuple[int, Dict[str, Any]]] = []
    for it in raw_items:
        sid = str(it.get("IDSubtitleFile") or "")
        dl_url = str(it.get("SubDownloadLink") or "").strip()
        if not sid or sid in seen or not _is_allowed_os_url(dl_url):
            continue
        fmt = str(it.get("SubFormat") or "").lower()
        if fmt and fmt not in ("srt", "vtt", "ass", "ssa"):
            continue
        seen.add(sid)

        matched_by = str(it.get("MatchedBy") or "").lower()
        rel_name = str(it.get("MovieReleaseName") or it.get("SubFileName") or "")
        rel_low = rel_name.lower()
        score = 0
        if matched_by == "moviehash":
            score += 1000
            sync_quality = "exact"
        else:
            sync_quality = "normal"

        if parsed["group_token"] and parsed["group_token"] in rel_low:
            score += 150
            if sync_quality != "exact":
                sync_quality = "high"
        if parsed["source_token"] and parsed["source_token"] in rel_low.replace("-", ""):
            score += 120
            if sync_quality != "exact":
                sync_quality = "high"
        if parsed["res_token"] and parsed["res_token"] in rel_low:
            score += 40

        try:
            dls = int(it.get("SubDownloadsCnt") or 0)
        except (TypeError, ValueError):
            dls = 0
        score += min(30, dls // 500)

        lang_tag = "pt-BR" if clean_lang == "pob" else ("pt" if clean_lang == "por" else ("en" if clean_lang == "eng" else "es"))
        scored.append(
            (
                score,
                {
                    "id": sid,
                    "filename": str(it.get("SubFileName") or rel_name or "legenda.srt"),
                    "release": rel_name,
                    "language": str(it.get("LanguageName") or clean_lang),
                    "lang_code": lang_tag,
                    "matched_by": matched_by or "query",
                    "sync_quality": sync_quality,
                    "downloads": dls,
                    "download_url": dl_url,
                },
            )
        )

    scored.sort(key=lambda pair: pair[0], reverse=True)
    return {
        "parsed": parsed,
        "hash": mh,
        "candidates": [item for _sc, item in scored[:12]],
    }


def download_online_subtitle(
    video_path: Path,
    download_url: str,
    lang_tag: str = "pt-BR",
    file_mode: int = 0o644,
) -> Dict[str, Any]:
    if not video_path.exists() or not video_path.is_file():
        raise HTTPException(status_code=404, detail="Vídeo não encontrado.")
    clean_url = (download_url or "").strip()
    if not _is_allowed_os_url(clean_url):
        raise HTTPException(
            status_code=400,
            detail="URL de legenda inválida ou domínio não autorizado.",
        )

    safe_tag = re.sub(r"[^A-Za-z0-9_-]", "", lang_tag or "pt-BR")[:12] or "pt-BR"
    req = urllib.request.Request(clean_url, headers={"User-Agent": _OS_UA})
    try:
        with urllib.request.urlopen(req, timeout=12) as resp:
            raw = resp.read(_MAX_SUB_DOWNLOAD_BYTES + 1)
            if len(raw) > _MAX_SUB_DOWNLOAD_BYTES:
                raise HTTPException(status_code=400, detail="Arquivo de legenda excede 5 MB.")
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"Falha ao baixar legenda: {exc}")

    if raw[:2] == b"\x1f\x8b":
        try:
            raw = gzip.decompress(raw)
        except Exception:
            raise HTTPException(status_code=502, detail="Arquivo de legenda compactado inválido.")
        if len(raw) > _MAX_SUB_DOWNLOAD_BYTES:
            raise HTTPException(status_code=400, detail="Legenda descompactada excede 5 MB.")

    text = _decode_text(raw).replace("\r\n", "\n").replace("\r", "\n")
    if "-->" not in text:
        raise HTTPException(status_code=400, detail="Conteúdo baixado não parece ser uma legenda válida.")

    dest = video_path.parent / f"{video_path.stem}.{safe_tag}.srt"
    fd, tmp_name = tempfile.mkstemp(prefix=".subdl.", suffix=".srt", dir=str(video_path.parent))
    try:
        with os.fdopen(fd, "w", encoding="utf-8", newline="\n") as fh:
            fh.write(text)
            fh.flush()
            os.fsync(fh.fileno())
        os.chmod(tmp_name, file_mode)
        os.replace(tmp_name, dest)
    except Exception:
        if os.path.exists(tmp_name):
            os.unlink(tmp_name)
        raise

    return {
        "ok": True,
        "filename": dest.name,
        "path": str(dest),
        "lang": safe_tag,
    }


def auto_fetch_missing_subtitles_for_media(max_per_run: int = 3) -> int:
    """Busca automaticamente legendas ausentes em ~/Downloads/media quando ativado."""
    cfg = load_media_settings()
    if not cfg.get("auto_subtitles"):
        return 0
    lang = str(cfg.get("auto_subtitles_lang") or "pob")
    if lang not in ("pob", "por", "eng", "spa"):
        lang = "pob"
    target_tag = "pt-BR" if lang == "pob" else ("pt" if lang == "por" else ("en" if lang == "eng" else "es"))

    media_root = (Path.home() / "Downloads" / "media").resolve()
    if not media_root.is_dir():
        return 0

    now = time.time()
    fetched = 0
    base_depth = len(media_root.parts)

    for dirpath, dirnames, filenames in os.walk(media_root, followlinks=False):
        dp = Path(dirpath)
        if len(dp.parts) - base_depth >= 3:
            dirnames[:] = []
        else:
            dirnames[:] = sorted(d for d in dirnames if not d.startswith("."))

        for fname in sorted(filenames):
            if fetched >= max_per_run:
                return fetched
            if fname.startswith("."):
                continue
            vp = dp / fname
            if vp.suffix.lower() not in _VIDEO_EXTS:
                continue
            try:
                st = vp.stat()
            except OSError:
                continue
            attempt_key = f"{vp}:{st.st_mtime_ns}:{lang}"
            with _AUTO_SUB_LOCK:
                last_try = _AUTO_SUB_ATTEMPTED.get(attempt_key, 0.0)
                if (now - last_try) < _AUTO_SUB_RETRY_SECONDS:
                    continue
                _AUTO_SUB_ATTEMPTED[attempt_key] = now

            existing = list_video_subtitles(vp)
            has_non_forced = any(
                (tr["lang"] in (target_tag, "pt-BR", "pt") if target_tag.startswith("pt") else tr["lang"] == target_tag)
                and not tr["forced"]
                for tr in existing
            )
            if has_non_forced:
                continue

            try:
                res = search_online_subtitles(vp, lang=lang)
                cands = res.get("candidates") or []
                if cands:
                    download_online_subtitle(vp, cands[0]["download_url"], lang_tag=target_tag)
                    fetched += 1
            except Exception:
                continue
    return fetched
