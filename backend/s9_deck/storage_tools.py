import logging
logger = logging.getLogger(__name__)
import hashlib
import io
import json
import os
import re
import shutil
import subprocess
from collections import defaultdict
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional, Tuple

from fastapi import HTTPException

from .config import DECK_DIR, load_json, save_json_atomic
from .file_manager import _AUDIO_EXTS, _IMAGE_EXTS, _VIDEO_EXTS, _is_forbidden, guess_media_type

VAULT_DIR = (DECK_DIR / "vault").resolve()
VAULT_OPEN_DIR = (VAULT_DIR / "open").resolve()
VAULT_ENC_DIR = (VAULT_DIR / "encrypted").resolve()

_ARCHIVE_EXTS = {".zip", ".rar", ".7z", ".tar", ".gz", ".tgz", ".bz2", ".xz", ".iso"}
_DOC_EXTS = {
    ".pdf", ".doc", ".docx", ".xls", ".xlsx", ".ppt", ".pptx", ".odt", ".ods",
    ".txt", ".md", ".csv", ".json", ".xml", ".yaml", ".yml", ".srt", ".vtt",
    ".ass", ".nfo", ".log", ".epub", ".rtf",
}
_COPY_HINT_RE = re.compile(
    r"(?:\s*-\s*cop(?:y|ia)(?:\s*\(\d+\))?|\s*\(\d+\)|\s+cop(?:y|ia))$",
    re.IGNORECASE,
)
_BLOCKED_WALK_DIRS = {"/proc", "/sys", "/dev"}
_MAX_EXIF_STR = 180
_PARTIAL_CHUNK = 64 * 1024
_FULL_CHUNK = 1024 * 1024


def _classify_ext(ext: str) -> str:
    low = ext.lower()
    if low in _VIDEO_EXTS:
        return "videos"
    if low in _IMAGE_EXTS:
        return "images"
    if low in _AUDIO_EXTS:
        return "audio"
    if low in _ARCHIVE_EXTS:
        return "archives"
    if low in _DOC_EXTS:
        return "documents"
    return "other"


def _safe_json_val(v: Any) -> Any:
    if v is None or isinstance(v, (bool, int, float, str)):
        if isinstance(v, str):
            return v[:_MAX_EXIF_STR]
        return v
    if isinstance(v, bytes):
        try:
            return v.decode("utf-8", errors="ignore").strip("\x00 ")[:_MAX_EXIF_STR]
        except Exception:
            return ""
    if hasattr(v, "numerator") and hasattr(v, "denominator"):
        try:
            num, den = float(v.numerator), float(v.denominator)
            return round(num / den, 4) if den != 0 else 0.0
        except Exception:
            return str(v)[:_MAX_EXIF_STR]
    if isinstance(v, (tuple, list)):
        return [_safe_json_val(x) for x in v[:8]]
    return str(v)[:_MAX_EXIF_STR]


def _ratio_to_float(val: Any) -> Optional[float]:
    if val is None:
        return None
    if isinstance(val, (int, float)):
        return float(val)
    if hasattr(val, "numerator") and hasattr(val, "denominator"):
        try:
            den = float(val.denominator)
            return float(val.numerator) / den if den != 0 else None
        except Exception:
            return None
    return None


def _gps_to_decimal(coords: Any, ref: str) -> Optional[float]:
    try:
        if not coords or len(coords) < 3:
            return None
        d = _ratio_to_float(coords[0])
        m = _ratio_to_float(coords[1])
        s = _ratio_to_float(coords[2])
        if d is None or m is None or s is None:
            return None
        dec = d + m / 60.0 + s / 3600.0
        if str(ref).upper() in ("S", "W"):
            dec = -dec
        return round(dec, 6)
    except Exception:
        return None


def _parse_fps(raw: str) -> float:
    s = (raw or "").strip()
    if not s or s == "0/0":
        return 0.0
    if "/" in s:
        a, b = s.split("/", 1)
        try:
            num, den = float(a), float(b)
            return round(num / den, 3) if den > 0 else 0.0
        except ValueError:
            return 0.0
    try:
        return round(float(s), 3)
    except ValueError:
        return 0.0


def _dir_size_fast(root: Path, skip_dir: Optional[Path] = None) -> Tuple[int, int]:
    if not root.exists() or not root.is_dir():
        return 0, 0
    total = 0
    count = 0
    skip_s = str(skip_dir.resolve()) if skip_dir is not None else ""
    for dirpath, dirnames, filenames in os.walk(root, followlinks=False):
        if skip_s:
            dirnames[:] = [
                d for d in dirnames
                if str((Path(dirpath) / d).resolve()) != skip_s
            ]
        for fname in filenames:
            fp = os.path.join(dirpath, fname)
            try:
                st = os.lstat(fp)
                if not os.path.islink(fp):
                    total += st.st_size
                    count += 1
            except OSError:
                continue
    return total, count


def _empty_categories() -> Dict[str, Dict[str, int]]:
    return {
        "videos": {"bytes": 0, "count": 0},
        "images": {"bytes": 0, "count": 0},
        "audio": {"bytes": 0, "count": 0},
        "archives": {"bytes": 0, "count": 0},
        "documents": {"bytes": 0, "count": 0},
        "other": {"bytes": 0, "count": 0},
    }


def _category_list(cats: Dict[str, Dict[str, int]], extra: Optional[List[Dict[str, Any]]] = None) -> List[Dict[str, Any]]:
    labels = [
        ("videos", "Vídeos"),
        ("images", "Imagens"),
        ("audio", "Áudios"),
        ("archives", "Compactados"),
        ("documents", "Documentos"),
        ("other", "Outros"),
    ]
    out = [
        {
            "key": key,
            "label": label,
            "bytes": int(cats[key]["bytes"]),
            "count": int(cats[key]["count"]),
        }
        for key, label in labels
    ]
    if extra:
        out.extend(extra)
    return out


# ---- 1. Media Metadata Viewer ----

def get_media_metadata(target: Path, display_path: str = "") -> Dict[str, Any]:
    if not target.exists() or not target.is_file():
        raise HTTPException(status_code=404, detail="Arquivo não encontrado.")
    try:
        st = target.stat()
    except OSError as exc:
        raise HTTPException(status_code=500, detail=f"Erro ao ler arquivo: {exc}") from exc

    ext = target.suffix.lower()
    mime = guess_media_type(target)
    if ext in _VIDEO_EXTS or mime.startswith("video/"):
        kind = "video"
    elif ext in _IMAGE_EXTS or mime.startswith("image/"):
        kind = "image"
    elif ext in _AUDIO_EXTS or mime.startswith("audio/"):
        kind = "audio"
    else:
        kind = "other"

    out: Dict[str, Any] = {
        "name": target.name,
        "path": display_path or str(target),
        "size": int(st.st_size),
        "modified": int(st.st_mtime),
        "mime": mime,
        "kind": kind,
        "container": None,
        "video_streams": [],
        "audio_streams": [],
        "subtitle_streams": [],
        "image": None,
        "exif": None,
    }

    if kind == "image":
        try:
            from PIL import ExifTags, Image

            with Image.open(str(target)) as im:
                w, h = im.size
                has_alpha = im.mode in ("RGBA", "LA") or (
                    im.mode == "P" and "transparency" in im.info
                )
                dpi_raw = im.info.get("dpi")
                dpi = (
                    [round(float(dpi_raw[0])), round(float(dpi_raw[1]))]
                    if isinstance(dpi_raw, (tuple, list)) and len(dpi_raw) >= 2
                    else None
                )
                out["image"] = {
                    "width": int(w),
                    "height": int(h),
                    "megapixels": round((w * h) / 1_000_000.0, 2),
                    "format": str(im.format or ext.lstrip(".").upper()),
                    "mode": str(im.mode),
                    "has_alpha": bool(has_alpha),
                    "dpi": dpi,
                }
                exif_out: Dict[str, Any] = {}
                try:
                    raw_exif = im.getexif()
                    if raw_exif:
                        tag_map = ExifTags.TAGS
                        kv: Dict[str, Any] = {}
                        for tid, val in raw_exif.items():
                            kv[str(tag_map.get(tid, tid))] = val
                        # Also pull Exif Sub-IFD (34665) for ExposureTime, FNumber, ISO, FocalLength, LensModel
                        try:
                            sub_ifd = raw_exif.get_ifd(34665)
                            if sub_ifd:
                                for tid, val in sub_ifd.items():
                                    kv[str(tag_map.get(tid, tid))] = val
                        except Exception as _exc:
                            logger.debug("Ignored exception in %s: %s", __name__, _exc)

                        if kv.get("Make"):
                            exif_out["make"] = _safe_json_val(kv["Make"])
                        if kv.get("Model"):
                            exif_out["model"] = _safe_json_val(kv["Model"])
                        if kv.get("LensModel"):
                            exif_out["lens"] = _safe_json_val(kv["LensModel"])
                        dt = kv.get("DateTimeOriginal") or kv.get("DateTime")
                        if dt:
                            exif_out["date_taken"] = _safe_json_val(dt)
                        exp = _ratio_to_float(kv.get("ExposureTime"))
                        if exp and exp > 0:
                            exif_out["exposure"] = (
                                f"1/{int(round(1.0 / exp))}s" if exp < 0.9 else f"{round(exp, 2)}s"
                            )
                        fn = _ratio_to_float(kv.get("FNumber"))
                        if fn and fn > 0:
                            exif_out["aperture"] = f"f/{round(fn, 1)}"
                        iso = kv.get("ISOSpeedRatings") or kv.get("PhotographicSensitivity")
                        if iso is not None:
                            exif_out["iso"] = _safe_json_val(iso)
                        fl = _ratio_to_float(kv.get("FocalLength"))
                        if fl and fl > 0:
                            exif_out["focal_length"] = f"{round(fl, 1)} mm"
                        if kv.get("Software"):
                            exif_out["software"] = _safe_json_val(kv["Software"])
                        if kv.get("Orientation"):
                            exif_out["orientation"] = _safe_json_val(kv["Orientation"])

                        # GPS IFD (34853)
                        try:
                            gps_ifd = raw_exif.get_ifd(34853)
                            if gps_ifd:
                                lat = _gps_to_decimal(gps_ifd.get(2), str(gps_ifd.get(1) or "N"))
                                lon = _gps_to_decimal(gps_ifd.get(4), str(gps_ifd.get(3) or "E"))
                                if lat is not None and lon is not None:
                                    exif_out["gps"] = {"lat": lat, "lon": lon}
                        except Exception as _exc:
                            logger.debug("Ignored exception in %s: %s", __name__, _exc)
                except Exception as _exc:
                    logger.debug("Ignored exception in %s: %s", __name__, _exc)
                out["exif"] = exif_out if exif_out else None
        except Exception as _exc:
            logger.debug("Ignored exception in %s: %s", __name__, _exc)
        return out

    if kind in ("video", "audio") and shutil.which("ffprobe"):
        try:
            res = subprocess.run(
                [
                    "ffprobe",
                    "-v",
                    "error",
                    "-show_format",
                    "-show_streams",
                    "-of",
                    "json",
                    str(target),
                ],
                capture_output=True,
                text=True,
                timeout=6.0,
                check=False,
            )
            if res.returncode == 0 and res.stdout.strip():
                data = json.loads(res.stdout)
                fmt = data.get("format") or {}
                dur = 0.0
                try:
                    dur = max(0.0, float(fmt.get("duration") or 0.0))
                except (TypeError, ValueError):
                    dur = 0.0
                br = 0
                try:
                    br = int(round(float(fmt.get("bit_rate") or 0.0) / 1000.0))
                except (TypeError, ValueError):
                    br = 0
                raw_tags = fmt.get("tags") or {}
                clean_tags = {
                    str(k): str(v)[:140]
                    for k, v in raw_tags.items()
                    if str(k).lower() in ("title", "artist", "album", "creation_time", "encoder", "comment")
                }
                out["container"] = {
                    "format_name": str(fmt.get("format_long_name") or fmt.get("format_name") or ""),
                    "duration": round(dur, 2),
                    "bitrate_kbps": br,
                    "tags": clean_tags,
                }
                for s in data.get("streams") or []:
                    ct = str(s.get("codec_type") or "")
                    stags = s.get("tags") or {}
                    s_br = 0
                    try:
                        s_br = int(round(float(s.get("bit_rate") or 0.0) / 1000.0))
                    except (TypeError, ValueError):
                        s_br = 0
                    if ct == "video":
                        rot = 0
                        try:
                            for sd in s.get("side_data_list") or []:
                                if "rotation" in sd:
                                    rot = int(round(float(sd["rotation"])))
                                    break
                            if not rot and "rotate" in stags:
                                rot = int(round(float(stags["rotate"])))
                        except Exception:
                            rot = 0
                        out["video_streams"].append(
                            {
                                "codec": str(s.get("codec_name") or "").upper(),
                                "profile": str(s.get("profile") or ""),
                                "width": int(s.get("width") or 0),
                                "height": int(s.get("height") or 0),
                                "fps": _parse_fps(str(s.get("avg_frame_rate") or s.get("r_frame_rate") or "")),
                                "pix_fmt": str(s.get("pix_fmt") or ""),
                                "bitrate_kbps": s_br,
                                "color_space": str(s.get("color_space") or ""),
                                "rotation": rot,
                            }
                        )
                    elif ct == "audio":
                        out["audio_streams"].append(
                            {
                                "codec": str(s.get("codec_name") or "").upper(),
                                "channels": int(s.get("channels") or 0),
                                "channel_layout": str(s.get("channel_layout") or ""),
                                "sample_rate": int(s.get("sample_rate") or 0),
                                "bitrate_kbps": s_br,
                                "language": str(stags.get("language") or ""),
                                "title": str(stags.get("title") or "")[:80],
                            }
                        )
                    elif ct == "subtitle":
                        out["subtitle_streams"].append(
                            {
                                "codec": str(s.get("codec_name") or "").upper(),
                                "language": str(stags.get("language") or ""),
                                "title": str(stags.get("title") or "")[:80],
                            }
                        )
        except Exception as _exc:
            logger.debug("Ignored exception in %s: %s", __name__, _exc)
    return out


# ---- 2. Storage Manager (Vault-Stealth when locked) ----

def analyze_storage(
    scan_root: Path,
    scope: str = "full",
    vault_unlocked: bool = False,
    vault_key: Optional[bytes] = None,
    locked_vault_mode: str = "cache",
) -> Dict[str, Any]:
    root = scan_root.resolve()
    try:
        usage = shutil.disk_usage(str(root))
        disk_total, disk_used, disk_free = int(usage.total), int(usage.used), int(usage.free)
    except OSError:
        disk_total = disk_used = disk_free = 0

    cats = _empty_categories()
    top_files: List[Dict[str, Any]] = []
    folder_sizes: Dict[str, List[int]] = defaultdict(lambda: [0, 0])  # [bytes, count]
    deck_s = str(DECK_DIR.resolve())
    vault_s = str(VAULT_DIR)
    total_scanned_bytes = 0
    total_scanned_files = 0

    for dirpath, dirnames, filenames in os.walk(root, followlinks=False):
        dp = Path(dirpath)
        dp_s = str(dp.resolve())
        if dp_s in _BLOCKED_WALK_DIRS:
            dirnames[:] = []
            continue
        # Never walk into DECK_DIR or VAULT_DIR in the public pass
        next_dirs = []
        for d in dirnames:
            cand = dp / d
            try:
                cs = str(cand.resolve())
            except OSError:
                continue
            if cs in _BLOCKED_WALK_DIRS or cs == deck_s or cs == vault_s:
                continue
            if cs.startswith(deck_s + os.sep) or cs.startswith(vault_s + os.sep):
                continue
            if _is_forbidden(cand):
                continue
            next_dirs.append(d)
        dirnames[:] = next_dirs

        # Track immediate subfolder relative to root
        try:
            rel_dir = dp.relative_to(root)
            top_sub = rel_dir.parts[0] if rel_dir.parts else ""
        except ValueError:
            top_sub = ""

        for fname in filenames:
            fp = dp / fname
            try:
                st = os.lstat(str(fp))
                if os.path.islink(str(fp)) or not os.path.isfile(str(fp)):
                    continue
                sz = int(st.st_size)
            except OSError:
                continue
            total_scanned_bytes += sz
            total_scanned_files += 1
            cat = _classify_ext(fp.suffix)
            cats[cat]["bytes"] += sz
            cats[cat]["count"] += 1
            if top_sub and not top_sub.startswith("."):
                folder_sizes[top_sub][0] += sz
                folder_sizes[top_sub][1] += 1
            if sz > 0:
                if len(top_files) < 15 or sz > top_files[-1]["size"]:
                    top_files.append(
                        {
                            "name": fname,
                            "path": str(fp),
                            "size": sz,
                            "category": cat,
                        }
                    )
                    top_files.sort(key=lambda x: x["size"], reverse=True)
                    if len(top_files) > 15:
                        top_files.pop()

    top_folders = [
        {
            "name": name,
            "path": str(root / name),
            "bytes": vals[0],
            "count": vals[1],
        }
        for name, vals in sorted(folder_sizes.items(), key=lambda kv: kv[1][0], reverse=True)[:10]
    ]

    cache_system_bytes = 0
    cache_system_count = 0
    vault_payload: Optional[Dict[str, Any]] = None

    if scope == "full":
        deck_b, deck_c = _dir_size_fast(DECK_DIR.resolve(), skip_dir=VAULT_DIR)
        cache_system_bytes += deck_b
        cache_system_count += deck_c

        if not vault_unlocked:
            if locked_vault_mode != "hidden":
                # STEALTH MODE ("cache"): fold Vault size silently into "Cache & Sistema" with ZERO mention of Vault
                vb, vc = _dir_size_fast(VAULT_DIR)
                cache_system_bytes += vb
                cache_system_count += vc
            # When locked_vault_mode == "hidden", omit Vault completely (not even summed into cache)
        else:
            v_cats = _empty_categories()
            v_top: List[Dict[str, Any]] = []
            open_b = 0
            open_c = 0
            if VAULT_OPEN_DIR.is_dir():
                for dirpath, _dirnames, filenames in os.walk(VAULT_OPEN_DIR, followlinks=False):
                    dp = Path(dirpath)
                    for fname in filenames:
                        fp = dp / fname
                        try:
                            st = os.lstat(str(fp))
                            if os.path.islink(str(fp)):
                                continue
                            sz = int(st.st_size)
                        except OSError:
                            continue
                        open_b += sz
                        open_c += 1
                        cat = _classify_ext(fp.suffix)
                        v_cats[cat]["bytes"] += sz
                        v_cats[cat]["count"] += 1
                        try:
                            rel_p = str(fp.relative_to(VAULT_OPEN_DIR)).replace("\\", "/")
                        except ValueError:
                            rel_p = fname
                        if len(v_top) < 10 or sz > v_top[-1]["size"]:
                            v_top.append(
                                {"name": fname, "path": rel_p, "size": sz, "category": cat}
                            )
                            v_top.sort(key=lambda x: x["size"], reverse=True)
                            if len(v_top) > 10:
                                v_top.pop()

            enc_b = 0
            enc_c = 0
            if VAULT_ENC_DIR.is_dir():
                from . import vault as _vault_mod

                for entry in os.scandir(VAULT_ENC_DIR):
                    if not entry.name.endswith(".s9enc"):
                        continue
                    try:
                        sz = int(entry.stat(follow_symlinks=False).st_size)
                    except OSError:
                        continue
                    enc_b += sz
                    enc_c += 1
                    cat = "other"
                    if vault_key is not None:
                        try:
                            _cs, _bn, _bo, meta = _vault_mod._read_header(Path(entry.path), vault_key)
                            cat = _classify_ext(Path(str(meta.get("name") or "")).suffix)
                        except Exception:
                            cat = "other"
                    v_cats[cat]["bytes"] += sz
                    v_cats[cat]["count"] += 1

            # Include Vault internal cache in Cache & Sistema silently
            v_cache_b, v_cache_c = _dir_size_fast(VAULT_DIR / ".cache")
            cache_system_bytes += v_cache_b
            cache_system_count += v_cache_c

            vault_payload = {
                "total_bytes": open_b + enc_b,
                "total_count": open_c + enc_c,
                "open_bytes": open_b,
                "open_count": open_c,
                "encrypted_bytes": enc_b,
                "encrypted_count": enc_c,
                "categories": _category_list(v_cats),
                "top_files": v_top,
            }

    extra_cats = (
        [
            {
                "key": "cache_system",
                "label": "Cache & Sistema",
                "bytes": int(cache_system_bytes),
                "count": int(cache_system_count),
            }
        ]
        if scope == "full"
        else []
    )
    return {
        "scan_root": str(root),
        "scope": scope,
        "disk_total": disk_total,
        "disk_used": disk_used,
        "disk_free": disk_free,
        "scanned_bytes": total_scanned_bytes + cache_system_bytes + (vault_payload["total_bytes"] if vault_payload else 0),
        "scanned_files": total_scanned_files,
        "categories": _category_list(cats, extra=extra_cats),
        "top_folders": top_folders,
        "top_files": top_files,
        "vault": vault_payload,
    }


# ---- 3. Exact Duplicate File Finder (3-stage SHA-256) ----

def _partial_hash(path: Path, size: int) -> Optional[str]:
    h = hashlib.sha256()
    h.update(str(size).encode("ascii"))
    try:
        with open(str(path), "rb") as fh:
            h.update(fh.read(_PARTIAL_CHUNK))
            if size > _PARTIAL_CHUNK * 2:
                fh.seek(-_PARTIAL_CHUNK, os.SEEK_END)
                h.update(fh.read(_PARTIAL_CHUNK))
        return h.hexdigest()
    except OSError:
        return None


def _full_hash(path: Path) -> Optional[str]:
    h = hashlib.sha256()
    try:
        with open(str(path), "rb") as fh:
            while True:
                chunk = fh.read(_FULL_CHUNK)
                if not chunk:
                    break
                h.update(chunk)
        return h.hexdigest()
    except OSError:
        return None


def _keep_sort_key(item: Tuple[Path, os.stat_result]) -> Tuple[int, int, int, str]:
    fp, st = item
    is_copy = 1 if _COPY_HINT_RE.search(fp.stem) else 0
    return (is_copy, len(fp.name), int(st.st_mtime), fp.name.lower())


def _quick_media_info(fp: Path, st: Optional[os.stat_result] = None) -> Dict[str, Any]:
    """Obtém extensão, tipo, resolução, duração, FPS, bitrate e codec sem decodificar o arquivo inteiro."""
    ext = fp.suffix.lower().lstrip(".")
    is_img = fp.suffix.lower() in _IMAGE_EXTS
    is_vid = fp.suffix.lower() in _VIDEO_EXTS
    width: Optional[int] = None
    height: Optional[int] = None
    duration: Optional[float] = None
    fps: Optional[float] = None
    bitrate_kbps: Optional[int] = None
    codec: Optional[str] = None
    if is_img:
        try:
            from PIL import Image

            with Image.open(fp) as im:
                w, h = im.size
                try:
                    orient = im.getexif().get(274)
                    if orient in (5, 6, 7, 8):
                        w, h = h, w
                except Exception as _exc:
                    logger.debug("Ignored exception in %s: %s", __name__, _exc)
                width, height = int(w), int(h)
        except Exception as _exc:
            logger.debug("Ignored exception in %s: %s", __name__, _exc)
    elif is_vid and shutil.which("ffprobe"):
        try:
            res = subprocess.run(
                [
                    "ffprobe",
                    "-v",
                    "error",
                    "-select_streams",
                    "v:0",
                    "-show_entries",
                    "stream=width,height,avg_frame_rate,r_frame_rate,codec_name,bit_rate:format=duration,bit_rate",
                    "-of",
                    "json",
                    str(fp),
                ],
                capture_output=True,
                text=True,
                timeout=2.0,
                check=False,
            )
            if res.returncode == 0 and res.stdout.strip():
                obj = json.loads(res.stdout)
                streams = obj.get("streams") or []
                fmt = obj.get("format") or {}
                s_br_raw = None
                if streams:
                    s0 = streams[0]
                    width = int(s0.get("width") or 0) or None
                    height = int(s0.get("height") or 0) or None
                    raw_fps = _parse_fps(str(s0.get("avg_frame_rate") or ""))
                    if raw_fps <= 0 or raw_fps > 240:
                        raw_fps = _parse_fps(str(s0.get("r_frame_rate") or ""))
                    if 0 < raw_fps <= 240:
                        fps = round(raw_fps, 2)
                    codec = str(s0.get("codec_name") or "").upper() or None
                    s_br_raw = s0.get("bit_rate")
                d_raw = fmt.get("duration")
                if d_raw is not None:
                    duration = round(float(d_raw), 1)
                br_raw = s_br_raw if s_br_raw not in (None, "", "N/A") else fmt.get("bit_rate")
                if br_raw not in (None, "", "N/A"):
                    try:
                        val_br = int(round(float(br_raw) / 1000.0))
                        if val_br > 0:
                            bitrate_kbps = val_br
                    except (TypeError, ValueError):
                        pass
                if bitrate_kbps is None and duration and duration > 0:
                    try:
                        fsize = int(st.st_size) if st is not None else int(fp.stat().st_size)
                        est_br = int(round((fsize * 8.0) / duration / 1000.0))
                        if est_br > 0:
                            bitrate_kbps = est_br
                    except OSError:
                        pass
        except Exception as _exc:
            logger.debug("Ignored exception in %s: %s", __name__, _exc)
    return {
        "ext": ext,
        "is_image": is_img,
        "is_video": is_vid,
        "width": width,
        "height": height,
        "duration": duration,
        "fps": fps,
        "bitrate_kbps": bitrate_kbps,
        "codec": codec,
    }


_VISUAL_THRESHOLDS: Dict[str, Dict[str, int]] = {
    "strict": {"max_struct": 12, "max_color": 24, "min_pct": 92},
    "balanced": {"max_struct": 18, "max_color": 34, "min_pct": 86},
    "broad": {"max_struct": 24, "max_color": 46, "min_pct": 80},
}


def _get_visual_threshold(sensitivity: str) -> Dict[str, int]:
    return _VISUAL_THRESHOLDS.get((sensitivity or "balanced").lower(), _VISUAL_THRESHOLDS["balanced"])


def _dhash_image_64(img: Any) -> int:
    """Computa hash perceptual horizontal dHash de 64 bits (9×8 grayscale)."""
    from PIL import Image, ImageOps

    try:
        img = ImageOps.exif_transpose(img)
    except Exception as _exc:
        logger.debug("Ignored exception in %s: %s", __name__, _exc)
    gray = img.convert("L").resize((9, 8), Image.Resampling.BILINEAR)
    px = list(gray.getdata())
    bits = 0
    for row in range(8):
        off = row * 9
        for col in range(8):
            bits = (bits << 1) | (1 if px[off + col] > px[off + col + 1] else 0)
    return bits


def _dhash_vertical_64(img: Any) -> int:
    """Computa hash perceptual vertical dHash de 64 bits (8×9 grayscale)."""
    from PIL import Image, ImageOps

    try:
        img = ImageOps.exif_transpose(img)
    except Exception as _exc:
        logger.debug("Ignored exception in %s: %s", __name__, _exc)
    gray = img.convert("L").resize((8, 9), Image.Resampling.BILINEAR)
    px = list(gray.getdata())
    bits = 0
    for row in range(8):
        off = row * 8
        for col in range(8):
            bits = (bits << 1) | (1 if px[off + col] > px[off + 8 + col] else 0)
    return bits


def _color_sig_hex(img: Any) -> str:
    """Assinatura compacta de cor média RGB 2×2 (12 bytes = 24 chars hex)."""
    from PIL import Image, ImageOps

    try:
        img = ImageOps.exif_transpose(img)
    except Exception as _exc:
        logger.debug("Ignored exception in %s: %s", __name__, _exc)
    rgb = img.convert("RGB").resize((2, 2), Image.Resampling.BILINEAR)
    return bytes(v for px in rgb.getdata() for v in px[:3]).hex()


def _is_informative_frame(img: Any) -> bool:
    """Ignora quadros pretos, brancos ou totalmente sólidos que geram falsos positivos."""
    gray = img.convert("L")
    px = list(gray.getdata())
    if not px:
        return False
    lo, hi = min(px), max(px)
    if (hi - lo) < 18:
        return False
    mean = sum(px) / len(px)
    var = sum((v - mean) ** 2 for v in px) / len(px)
    return (var ** 0.5) >= 6.0


def _parse_color_bytes(col_hex: Optional[str]) -> Optional[bytes]:
    if not isinstance(col_hex, str) or len(col_hex) != 24:
        return None
    try:
        return bytes.fromhex(col_hex)
    except ValueError:
        return None


def _hamming64(a: int, b: int) -> int:
    return (a ^ b).bit_count()


def _frame_similarity(
    dh1: int,
    dv1: Optional[int],
    col1: Optional[bytes],
    dh2: int,
    dv2: Optional[int],
    col2: Optional[bytes],
) -> Tuple[int, int, int, int]:
    """Retorna (combined_pct, struct_pct, color_pct, struct_dist_equiv128)."""
    if dv1 is not None and dv2 is not None:
        struct_dist = _hamming64(dh1, dh2) + _hamming64(dv1, dv2)
        struct_pct = max(0, min(100, round((1.0 - struct_dist / 128.0) * 100)))
    else:
        d64 = _hamming64(dh1, dh2)
        struct_dist = d64 * 2
        struct_pct = max(0, min(100, round((1.0 - d64 / 64.0) * 100)))

    if col1 is not None and col2 is not None and len(col1) == 12 and len(col2) == 12:
        color_diff = sum(abs(a - b) for a, b in zip(col1, col2)) / 12.0
        color_pct = max(0, min(100, round((1.0 - color_diff / 128.0) * 100)))
        combined = max(0, min(99, round(0.75 * struct_pct + 0.25 * color_pct)))
    else:
        color_pct = struct_pct
        combined = max(0, min(99, struct_pct))
    return combined, struct_pct, color_pct, struct_dist


def _compute_image_fingerprint(
    fp: Path,
) -> Optional[Tuple[int, int, str, Optional[int], Optional[int]]]:
    try:
        from PIL import Image

        with Image.open(fp) as im:
            w, h = im.size
            try:
                orient = im.getexif().get(274)
                if orient in (5, 6, 7, 8):
                    w, h = h, w
            except Exception as _exc:
                logger.debug("Ignored exception in %s: %s", __name__, _exc)
            dh = _dhash_image_64(im)
            dv = _dhash_vertical_64(im)
            col_hex = _color_sig_hex(im)
            return dh, dv, col_hex, int(w), int(h)
    except Exception:
        return None


def _compute_image_dhash(fp: Path) -> Optional[Tuple[int, Optional[int], Optional[int]]]:
    res = _compute_image_fingerprint(fp)
    if res is None:
        return None
    dh, _dv, _col, w, h = res
    return dh, w, h


def _extract_video_frame_fp(
    fp: Path, ts: float, check_informative: bool = True
) -> Optional[Tuple[float, int, int, str]]:
    """Extrai um quadro 32×32 via pipe rawvideo rgb24 (muito mais rápido que PNG no Android)."""
    if not shutil.which("ffmpeg"):
        return None
    from PIL import Image

    raw_size = 32 * 32 * 3
    attempts = [max(0.0, float(ts))]
    if check_informative:
        attempts.append(max(0.0, float(ts) + 1.5))

    last_fp: Optional[Tuple[float, int, int, str]] = None
    for cand_ts in attempts:
        try:
            res = subprocess.run(
                [
                    "ffmpeg",
                    "-v",
                    "error",
                    "-ss",
                    f"{cand_ts:.2f}",
                    "-i",
                    str(fp),
                    "-frames:v",
                    "1",
                    "-vf",
                    "scale=32:32",
                    "-f",
                    "rawvideo",
                    "-pix_fmt",
                    "rgb24",
                    "-",
                ],
                capture_output=True,
                timeout=3.5,
                check=False,
            )
            if res.returncode != 0 or len(res.stdout) < raw_size:
                continue
            im = Image.frombytes("RGB", (32, 32), res.stdout[:raw_size])
            dh = _dhash_image_64(im)
            dv = _dhash_vertical_64(im)
            col_hex = _color_sig_hex(im)
            last_fp = (round(cand_ts, 2), dh, dv, col_hex)
            if not check_informative or _is_informative_frame(im):
                return last_fp
        except Exception:
            continue
    return last_fp


def _timeline_timestamps(duration: Optional[float], deep: bool = False) -> List[float]:
    if duration is None or duration <= 1.2:
        return [0.3]
    if duration < 15.0:
        n = 5
    elif duration < 90.0:
        n = 8
    elif duration < 300.0:
        n = 16 if deep else 12
    elif duration < 1200.0:
        n = 24 if deep else 16
    else:
        n = 30 if deep else 20
    # Spread uniformly while avoiding very start/end black fades
    lo = min(0.5, duration * 0.08)
    hi = max(lo + 0.2, duration - min(0.5, duration * 0.08))
    if n == 1:
        return [round(duration * 0.5, 2)]
    step = (hi - lo) / (n - 1)
    return [round(lo + i * step, 2) for i in range(n)]


def _compute_video_timeline(
    fp: Path, duration: Optional[float] = None, deep: bool = False
) -> List[List[Any]]:
    """Extrai timeline visual [[ts, dh_hex, dv_hex, col_hex], ...] do vídeo."""
    if not shutil.which("ffmpeg"):
        return []
    ts_list = _timeline_timestamps(duration, deep=deep)
    timeline: List[List[Any]] = []
    for ts in ts_list:
        res = _extract_video_frame_fp(fp, ts, check_informative=True)
        if res is not None:
            t_used, dh, dv, col_hex = res
            if duration and t_used > duration:
                t_used = ts
            timeline.append([round(t_used, 2), f"{dh:016x}", f"{dv:016x}", col_hex])
    if not timeline:
        res = _extract_video_frame_fp(fp, 0.0, check_informative=False)
        if res is not None:
            t_used, dh, dv, col_hex = res
            timeline.append([round(t_used, 2), f"{dh:016x}", f"{dv:016x}", col_hex])
    return timeline


def _compute_video_dhashes(fp: Path, duration: Optional[float] = None) -> List[int]:
    """Compatibilidade p/ chamadas simples (retorna apenas os dHash horizontais)."""
    tl = _compute_video_timeline(fp, duration=duration, deep=False)
    out: List[int] = []
    for item in tl:
        try:
            out.append(int(item[1], 16))
        except Exception as _exc:
            logger.debug("Ignored exception in %s: %s", __name__, _exc)
    return out


def _fmt_offset_short(sec: float) -> str:
    s = max(0, int(round(sec)))
    h = s // 3600
    m = (s % 3600) // 60
    r = s % 60
    if h > 0:
        return f"{h}:{m:02d}:{r:02d}"
    return f"{m}:{r:02d}"


def check_media_integrity(fp: Path) -> Dict[str, Any]:
    """Verifica rapidamente se arquivo de imagem, vídeo ou áudio está íntegro e decodificável."""
    if not fp.exists() or not fp.is_file():
        return {"ok": False, "reason": "Arquivo não encontrado"}
    try:
        sz = int(fp.stat().st_size)
    except OSError as exc:
        return {"ok": False, "reason": f"Erro ao ler arquivo: {exc}"}
    if sz <= 0:
        return {"ok": False, "reason": "Arquivo vazio (0 bytes)"}

    ext = fp.suffix.lower()
    if ext in _IMAGE_EXTS:
        try:
            from PIL import Image

            with Image.open(fp) as im:
                im.load()
            return {"ok": True, "reason": None}
        except Exception:
            return {"ok": False, "reason": "Imagem corrompida ou truncada"}

    if ext in _VIDEO_EXTS:
        if not shutil.which("ffprobe"):
            return {"ok": True, "reason": None}
        try:
            res = subprocess.run(
                [
                    "ffprobe",
                    "-v",
                    "error",
                    "-show_entries",
                    "format=duration:stream=codec_type,codec_name,width,height",
                    "-of",
                    "json",
                    str(fp),
                ],
                capture_output=True,
                text=True,
                timeout=4.0,
                check=False,
            )
            if res.returncode != 0 or not res.stdout.strip():
                return {"ok": False, "reason": "Arquivo/cabeçalho de vídeo corrompido"}
            obj = json.loads(res.stdout)
            streams = obj.get("streams") or []
            has_v = any(s.get("codec_type") == "video" for s in streams)
            has_a = any(s.get("codec_type") == "audio" for s in streams)
            if not has_v and not has_a:
                return {"ok": False, "reason": "Sem trilha de vídeo ou áudio válida"}
            dur = float((obj.get("format") or {}).get("duration") or 0.0)
            if dur <= 0.0:
                return {"ok": False, "reason": "Duração inválida (possível download incompleto)"}
        except subprocess.TimeoutExpired:
            return {"ok": False, "reason": "Tempo esgotado ao ler metadados do vídeo"}
        except Exception:
            return {"ok": False, "reason": "Falha ao ler container de vídeo"}

        if shutil.which("ffmpeg") and has_v:
            start_ts = round(min(0.5, dur * 0.1), 2)
            try:
                r1 = subprocess.run(
                    [
                        "ffmpeg",
                        "-v",
                        "error",
                        "-ss",
                        str(start_ts),
                        "-i",
                        str(fp),
                        "-frames:v",
                        "1",
                        "-f",
                        "null",
                        "-",
                    ],
                    capture_output=True,
                    timeout=3.5,
                    check=False,
                )
                if r1.returncode != 0:
                    return {"ok": False, "reason": "Falha ao decodificar início do vídeo"}
            except subprocess.TimeoutExpired:
                return {"ok": False, "reason": "Timeout ao decodificar início do vídeo"}

            # Check tail for truncated downloads on videos up to 30 min (long films skip tail seek to avoid false timeouts)
            if 3.0 <= dur <= 1800.0:
                tail_ts = round(max(0.0, dur - 1.5), 2)
                try:
                    r2 = subprocess.run(
                        [
                            "ffmpeg",
                            "-v",
                            "error",
                            "-ss",
                            str(tail_ts),
                            "-i",
                            str(fp),
                            "-frames:v",
                            "1",
                            "-f",
                            "null",
                            "-",
                        ],
                        capture_output=True,
                        timeout=3.5,
                        check=False,
                    )
                    if r2.returncode != 0:
                        return {"ok": False, "reason": "Vídeo truncado/incompleto no final"}
                except subprocess.TimeoutExpired:
                    pass
        return {"ok": True, "reason": None}

    if ext in _AUDIO_EXTS:
        if not shutil.which("ffprobe"):
            return {"ok": True, "reason": None}
        try:
            res = subprocess.run(
                [
                    "ffprobe",
                    "-v",
                    "error",
                    "-show_entries",
                    "format=duration:stream=codec_type",
                    "-of",
                    "json",
                    str(fp),
                ],
                capture_output=True,
                text=True,
                timeout=3.5,
                check=False,
            )
            if res.returncode != 0 or not res.stdout.strip():
                return {"ok": False, "reason": "Arquivo de áudio corrompido"}
            obj = json.loads(res.stdout)
            if not any(s.get("codec_type") == "audio" for s in (obj.get("streams") or [])):
                return {"ok": False, "reason": "Sem trilha de áudio válida"}
            if float((obj.get("format") or {}).get("duration") or 0.0) <= 0.0:
                return {"ok": False, "reason": "Duração de áudio inválida"}
        except Exception:
            return {"ok": False, "reason": "Falha ao validar áudio"}
        if shutil.which("ffmpeg"):
            try:
                r = subprocess.run(
                    ["ffmpeg", "-v", "error", "-t", "1", "-i", str(fp), "-f", "null", "-"],
                    capture_output=True,
                    timeout=3.5,
                    check=False,
                )
                if r.returncode != 0:
                    return {"ok": False, "reason": "Falha ao decodificar áudio"}
            except subprocess.TimeoutExpired:
                pass
        return {"ok": True, "reason": None}

    return {"ok": True, "reason": None}


_DUP_CACHE_VERSION = 2
_DUP_CACHE_PUBLIC = (DECK_DIR / "dup_index.json").resolve()
_DUP_CACHE_VAULT = (VAULT_DIR / ".cache" / "dup_index.json").resolve()
_DUP_CACHE_MAX_ENTRIES = 12000


def _load_dup_cache(cache_path: Path) -> Dict[str, Dict[str, Any]]:
    try:
        data = load_json(cache_path, {})
        if (
            isinstance(data, dict)
            and data.get("version") == _DUP_CACHE_VERSION
            and isinstance(data.get("entries"), dict)
        ):
            return data["entries"]
    except Exception as _exc:
        logger.debug("Ignored exception in %s: %s", __name__, _exc)
    return {}


def _save_dup_cache(cache_path: Path, entries: Dict[str, Dict[str, Any]]) -> None:
    try:
        cache_path.parent.mkdir(parents=True, exist_ok=True)
        if len(entries) > _DUP_CACHE_MAX_ENTRIES:
            keep_keys = list(entries.keys())[-_DUP_CACHE_MAX_ENTRIES:]
            entries = {k: entries[k] for k in keep_keys}
        save_json_atomic(cache_path, {"version": _DUP_CACHE_VERSION, "entries": entries})
        try:
            os.chmod(cache_path, 0o600)
        except OSError:
            pass
    except Exception as _exc:
        logger.debug("Ignored exception in %s: %s", __name__, _exc)


def _res_tag(w: Optional[int], h: Optional[int]) -> str:
    if not w or not h:
        return ""
    long_side, short_side = max(w, h), min(w, h)
    if long_side >= 3840 or short_side >= 2160:
        return "4K"
    if long_side >= 2560 or short_side >= 1440:
        return "1440p"
    if long_side >= 1920 or short_side >= 1080:
        return "1080p"
    if long_side >= 1280 or short_side >= 720:
        return "720p"
    return f"{w}×{h}"


def _quality_reason(
    best: Tuple[Path, os.stat_result, Optional[int], Optional[int], Optional[float], Optional[float], Optional[int], Optional[str]],
    others: List[Tuple[Path, os.stat_result, Optional[int], Optional[int], Optional[float], Optional[float], Optional[int], Optional[str]]],
    is_video: bool,
) -> str:
    if not others:
        return "Melhor qualidade"
    _bfp, bst, bw, bh, _bdur, bfps, bbr, _bvc = best
    best_px = (bw or 0) * (bh or 0)
    max_other_px = max(((o[2] or 0) * (o[3] or 0)) for o in others)
    best_fps = float(bfps or 0.0)
    max_other_fps = max(float(o[5] or 0.0) for o in others)
    best_br = int(bbr or 0)
    max_other_br = max(int(o[6] or 0) for o in others)
    best_sz = int(bst.st_size)
    max_other_sz = max(int(o[1].st_size) for o in others)

    if best_px > max_other_px:
        tag = _res_tag(bw, bh)
        msg = f"Maior resolução ({tag})" if tag else "Maior resolução"
        if is_video and best_fps >= max_other_fps + 5:
            msg += f" · {round(best_fps)} fps"
        return msg
    if is_video and best_fps >= max_other_fps + 5:
        if max_other_fps > 0:
            return f"Maior FPS ({round(best_fps)} vs {round(max_other_fps)} fps)"
        return f"Maior FPS ({round(best_fps)} fps)"
    if is_video and best_br > max_other_br * 1.12 and best_br > 0:
        br_lbl = f"{best_br / 1000:.1f} Mbps" if best_br >= 1000 else f"{best_br} kbps"
        return f"Maior bitrate ({br_lbl})"
    if best_sz > max_other_sz:
        return "Menor compressão / maior tamanho"
    return "Melhor qualidade"


def _visual_keep_sort_key(
    item: Tuple[Path, os.stat_result, Optional[int], Optional[int], Optional[float], Optional[float], Optional[int], Optional[str]]
):
    fp, st, w, h, _dur, fps, bitrate_kbps, _codec = item
    pixels = (w or 0) * (h or 0)
    is_copy = 1 if _COPY_HINT_RE.search(fp.stem) else 0
    return (
        -pixels,
        -round(fps or 0),
        -(bitrate_kbps or 0),
        -int(st.st_size),
        is_copy,
        len(fp.name),
        int(st.st_mtime),
    )


def _scan_dup_root(
    root_dir: Path,
    is_vault: bool,
    min_size: int = 1024,
    max_groups: int = 100,
    include_visual: bool = False,
    max_distance: int = 8,
    recursive: bool = True,
    exclude_dirs: Optional[List[str]] = None,
    force_refresh: bool = False,
    detect_clips: bool = True,
    sensitivity: str = "balanced",
    deep_visual: bool = False,
    progress_cb: Optional[Callable[[Dict[str, Any]], None]] = None,
    cancel_check: Optional[Callable[[], bool]] = None,
) -> Tuple[List[Dict[str, Any]], int, int, List[Dict[str, Any]], int, int, List[str], int, int, int]:
    if not root_dir.exists() or not root_dir.is_dir():
        return [], 0, 0, [], 0, 0, [], 0, 0, 0

    thr = _get_visual_threshold(sensitivity)
    max_struct = thr["max_struct"]
    max_color = thr["max_color"]
    min_pct = thr["min_pct"]
    max_color_pct = max(0, round((1.0 - max_color / 128.0) * 100))

    cache_path = _DUP_CACHE_VAULT if is_vault else _DUP_CACHE_PUBLIC
    dup_cache = _load_dup_cache(cache_path)
    cache_hits = 0
    cache_computed = 0
    cache_dirty = False
    exclude_set = {d.strip().strip("/") for d in (exclude_dirs or []) if d and d.strip()}
    subfolders: List[str] = []
    seen_cache_keys = set()

    by_size: Dict[int, List[Tuple[Path, os.stat_result]]] = defaultdict(list)
    all_visual_candidates: List[Tuple[Path, os.stat_result]] = []
    deck_s = str(DECK_DIR.resolve())
    vault_s = str(VAULT_DIR)
    scanned = 0

    def _display_path(fp: Path) -> str:
        if is_vault:
            try:
                return str(fp.relative_to(VAULT_OPEN_DIR)).replace("\\", "/")
            except ValueError:
                return fp.name
        return str(fp)

    refreshed_keys = set()

    def _cache_entry(fp: Path, st: os.stat_result) -> Tuple[str, Dict[str, Any], bool]:
        key = _display_path(fp)
        seen_cache_keys.add(key)
        if force_refresh and key not in refreshed_keys:
            refreshed_keys.add(key)
            fresh_forced: Dict[str, Any] = {
                "s": int(st.st_size),
                "m": int(st.st_mtime_ns),
                "ph": None,
                "fh": None,
                "dh": None,
                "dv": None,
                "col": None,
                "dhs": None,
                "vtl": None,
                "w": None,
                "h": None,
                "dur": None,
                "fps": None,
                "br": None,
                "vc": None,
                "int_ok": None,
                "int_err": None,
            }
            dup_cache[key] = fresh_forced
            return key, fresh_forced, False
        cur = dup_cache.get(key)
        if cur and cur.get("s") == int(st.st_size) and cur.get("m") == int(st.st_mtime_ns):
            return key, cur, True
        fresh: Dict[str, Any] = {
            "s": int(st.st_size),
            "m": int(st.st_mtime_ns),
            "ph": None,
            "fh": None,
            "dh": None,
            "dhs": None,
            "w": None,
            "h": None,
            "dur": None,
        }
        dup_cache[key] = fresh
        return key, fresh, False

    for dirpath, dirnames, filenames in os.walk(root_dir, followlinks=False):
        dp = Path(dirpath)
        if not is_vault:
            next_dirs = []
            for d in dirnames:
                if d.startswith("."):
                    continue
                cand = dp / d
                try:
                    cs = str(cand.resolve())
                except OSError:
                    continue
                if cs in _BLOCKED_WALK_DIRS or cs == deck_s or cs == vault_s:
                    continue
                if cs.startswith(deck_s + os.sep) or cs.startswith(vault_s + os.sep):
                    continue
                if _is_forbidden(cand):
                    continue
                next_dirs.append(d)
            dirnames[:] = sorted(next_dirs, key=str.lower)
        else:
            dirnames[:] = sorted((d for d in dirnames if not d.startswith(".")), key=str.lower)

        if dp == root_dir:
            subfolders = list(dirnames)
            if not recursive:
                dirnames[:] = []
            elif exclude_set:
                dirnames[:] = [d for d in dirnames if d not in exclude_set]

        for fname in filenames:
            if fname.startswith(".") or ".upscale.tmp." in fname:
                continue
            fp = dp / fname
            try:
                st = os.lstat(str(fp))
                if os.path.islink(str(fp)) or not os.path.isfile(str(fp)):
                    continue
                sz = int(st.st_size)
            except OSError:
                continue
            if sz < min_size:
                continue
            scanned += 1
            by_size[sz].append((fp, st))
            if include_visual:
                suf = fp.suffix.lower()
                if suf in _IMAGE_EXTS or suf in _VIDEO_EXTS:
                    all_visual_candidates.append((fp, st))

    # Stage 2: partial SHA-256 on colliding sizes (cached!)
    by_partial: Dict[Tuple[int, str], List[Tuple[Path, os.stat_result]]] = defaultdict(list)
    for sz, items in by_size.items():
        if len(items) < 2:
            continue
        for fp, st in items:
            _k, centry, _was_hit = _cache_entry(fp, st)
            ph = centry.get("ph")
            if ph:
                cache_hits += 1
            else:
                ph = _partial_hash(fp, sz)
                if ph:
                    centry["ph"] = ph
                    cache_computed += 1
                    cache_dirty = True
            if ph:
                by_partial[(sz, ph)].append((fp, st))

    # Stage 3: full SHA-256 on partial-hash collisions (cached!)
    by_full: Dict[str, List[Tuple[Path, os.stat_result]]] = defaultdict(list)
    for (_sz, _ph), items in by_partial.items():
        if len(items) < 2:
            continue
        for fp, st in items:
            _k, centry, _was_hit = _cache_entry(fp, st)
            fh = centry.get("fh")
            if fh:
                cache_hits += 1
            else:
                fh = _full_hash(fp)
                if fh:
                    centry["fh"] = fh
                    cache_computed += 1
                    cache_dirty = True
            if fh:
                by_full[fh].append((fp, st))

    groups: List[Dict[str, Any]] = []
    wasted_total = 0
    exact_group_map: Dict[Path, str] = {}
    media_info_cache: Dict[Path, Dict[str, Any]] = {}

    def _check_integrity_cached(fp: Path, st: os.stat_result) -> Tuple[bool, Optional[str]]:
        nonlocal cache_dirty
        _k, ce, _wh = _cache_entry(fp, st)
        cached_ok = ce.get("int_ok")
        if isinstance(cached_ok, bool):
            return cached_ok, (str(ce.get("int_err")) if ce.get("int_err") else None)
        res_i = check_media_integrity(fp)
        ok_i = bool(res_i.get("ok", True))
        err_i = res_i.get("reason")
        ce["int_ok"] = ok_i
        ce["int_err"] = err_i
        cache_dirty = True
        return ok_i, err_i

    for sha, items in by_full.items():
        if len(items) < 2:
            continue
        if progress_cb is not None:
            progress_cb({
                "phase": "Verificando integridade dos duplicados",
                "processed": 0,
                "total": len(all_visual_candidates) or 1,
                "current_file": items[0][0].name,
                "cache_hits": cache_hits,
                "computed": cache_computed,
            })
        int_map: Dict[Path, Tuple[bool, Optional[str]]] = {
            fp: _check_integrity_cached(fp, st) for fp, st in items
        }
        items.sort(key=lambda pair: (0 if int_map[pair[0]][0] else 1, _keep_sort_key(pair)))
        any_healthy = any(v[0] for v in int_map.values())
        any_corrupt = any(not v[0] for v in int_map.values())
        sz = int(items[0][1].st_size)
        wasted = sz * (len(items) - 1)
        wasted_total += wasted
        files_out = []
        # Reuse cached dimensions/duration when available
        rep_fp, rep_st = items[0]
        _rk, rep_ce, _wh = _cache_entry(rep_fp, rep_st)
        ext_rep = rep_fp.suffix.lower().lstrip(".")
        is_img_rep = rep_fp.suffix.lower() in _IMAGE_EXTS
        is_vid_rep = rep_fp.suffix.lower() in _VIDEO_EXTS
        if (
            (is_img_rep and rep_ce.get("w") is not None)
            or (is_vid_rep and rep_ce.get("dur") is not None and rep_ce.get("fps") is not None)
            or (not is_img_rep and not is_vid_rep)
        ):
            rep_info = {
                "ext": ext_rep,
                "is_image": is_img_rep,
                "is_video": is_vid_rep,
                "width": rep_ce.get("w"),
                "height": rep_ce.get("h"),
                "duration": rep_ce.get("dur"),
                "fps": rep_ce.get("fps"),
                "bitrate_kbps": rep_ce.get("br"),
                "codec": rep_ce.get("vc"),
            }
        else:
            rep_info = _quick_media_info(rep_fp, rep_st)
            if rep_info.get("width") is not None:
                rep_ce["w"] = rep_info["width"]
                rep_ce["h"] = rep_info["height"]
                cache_dirty = True
            if rep_info.get("duration") is not None:
                rep_ce["dur"] = rep_info["duration"]
                cache_dirty = True
            if is_vid_rep:
                rep_ce["fps"] = rep_info.get("fps") if rep_info.get("fps") is not None else 0.0
                if rep_info.get("bitrate_kbps") is not None:
                    rep_ce["br"] = rep_info["bitrate_kbps"]
                if rep_info.get("codec") is not None:
                    rep_ce["vc"] = rep_info["codec"]
                cache_dirty = True
        for idx, (fp, st) in enumerate(items):
            exact_group_map[fp] = sha[:16]
            media_info_cache[fp] = rep_info
            disp_path = _display_path(fp)
            ok_i, err_i = int_map[fp]
            keep_flag = (idx == 0) and any_healthy
            q_reason = (
                "Cópia íntegra (outra corrompida)"
                if (keep_flag and any_corrupt)
                else None
            )
            files_out.append(
                {
                    "name": fp.name,
                    "path": disp_path,
                    "dir": str(Path(disp_path).parent).replace("\\", "/"),
                    "size": sz,
                    "modified": int(st.st_mtime),
                    "suggested_keep": keep_flag,
                    "quality_reason": q_reason,
                    "corrupted": not ok_i,
                    "integrity_error": err_i,
                    **rep_info,
                }
            )
        groups.append(
            {
                "hash": sha[:16],
                "size": sz,
                "count": len(items),
                "wasted_bytes": wasted,
                "category": _classify_ext(items[0][0].suffix),
                "match_type": "exact",
                "match_subtype": "exact",
                "similarity_pct": 100,
                "files": files_out,
            }
        )

    groups.sort(key=lambda g: g["wasted_bytes"], reverse=True)
    exact_groups_out = groups[:max_groups]

    # Stage 4: Visual similarity (128-bit H+V dHash + RGB color + clip/cut detection, cached!)
    visual_groups_out: List[Dict[str, Any]] = []
    visual_wasted = 0
    visual_scanned = 0
    visual_pending_videos = 0

    def _parse_vtl(raw_vtl: Any) -> List[Tuple[float, int, Optional[int], Optional[bytes]]]:
        parsed: List[Tuple[float, int, Optional[int], Optional[bytes]]] = []
        if not isinstance(raw_vtl, list):
            return parsed
        for row in raw_vtl:
            if not isinstance(row, list) or len(row) < 2:
                continue
            try:
                ts_v = float(row[0])
                dh_v = int(str(row[1]), 16)
                dv_v = int(str(row[2]), 16) if len(row) >= 3 and row[2] else None
                col_b = _parse_color_bytes(str(row[3])) if len(row) >= 4 and row[3] else None
                parsed.append((ts_v, dh_v, dv_v, col_b))
            except Exception:
                continue
        return parsed

    if include_visual and all_visual_candidates:
        img_entries: List[Tuple[Path, os.stat_result, int, Optional[int], Optional[bytes], Optional[int], Optional[int]]] = []
        vid_entries: List[Tuple[Path, os.stat_result, List[Tuple[float, int, Optional[int], Optional[bytes]]], Optional[float]]] = []
        seen_exact_rep = set()
        img_limit = 2000 if deep_visual else 600
        vid_limit = 1000 if deep_visual else 200
        vtl_new_budget = 10000 if deep_visual else 25
        total_vis_cands = len(all_visual_candidates)

        if progress_cb is not None:
            progress_cb({
                "phase": "Analisando impressões visuais",
                "processed": 0,
                "total": total_vis_cands,
                "current_file": "",
                "cache_hits": cache_hits,
                "computed": cache_computed,
            })

        for c_idx, (fp, st) in enumerate(all_visual_candidates):
            if cancel_check is not None and cancel_check():
                break
            eg = exact_group_map.get(fp)
            if eg is not None:
                if eg in seen_exact_rep:
                    continue
                seen_exact_rep.add(eg)
            suf = fp.suffix.lower()
            _ck, centry, _wh = _cache_entry(fp, st)

            if suf in _IMAGE_EXTS and len(img_entries) < img_limit:
                dh_hex = centry.get("dh")
                dv_hex = centry.get("dv")
                col_hex = centry.get("col")
                if isinstance(dh_hex, str) and dh_hex and isinstance(dv_hex, str) and dv_hex and isinstance(col_hex, str):
                    try:
                        img_entries.append((
                            fp, st,
                            int(dh_hex, 16),
                            int(dv_hex, 16),
                            _parse_color_bytes(col_hex),
                            centry.get("w"),
                            centry.get("h"),
                        ))
                        visual_scanned += 1
                        cache_hits += 1
                    except ValueError:
                        pass
                else:
                    res = _compute_image_fingerprint(fp)
                    if res is not None:
                        dh, dv, col_h, w, h = res
                        centry["dh"] = f"{dh:016x}"
                        centry["dv"] = f"{dv:016x}"
                        centry["col"] = col_h
                        centry["w"] = w
                        centry["h"] = h
                        cache_computed += 1
                        cache_dirty = True
                        img_entries.append((fp, st, dh, dv, _parse_color_bytes(col_h), w, h))
                        visual_scanned += 1
            elif suf in _VIDEO_EXTS and len(vid_entries) < vid_limit:
                dur_val = centry.get("dur")
                parsed_vtl = _parse_vtl(centry.get("vtl"))
                needs_deep_upgrade = deep_visual and dur_val is not None and dur_val >= 90.0 and len(parsed_vtl) < 12
                if parsed_vtl and not needs_deep_upgrade:
                    vid_entries.append((fp, st, parsed_vtl, dur_val))
                    visual_scanned += 1
                    cache_hits += 1
                elif vtl_new_budget > 0:
                    if dur_val is None:
                        q_info = _quick_media_info(fp, st)
                        dur_val = q_info.get("duration")
                        if q_info.get("width") is not None:
                            centry["w"] = q_info["width"]
                            centry["h"] = q_info["height"]
                            cache_dirty = True
                        if dur_val is not None:
                            centry["dur"] = dur_val
                            cache_dirty = True
                        centry["fps"] = q_info.get("fps") if q_info.get("fps") is not None else 0.0
                        if q_info.get("bitrate_kbps") is not None:
                            centry["br"] = q_info["bitrate_kbps"]
                        if q_info.get("codec") is not None:
                            centry["vc"] = q_info["codec"]
                        media_info_cache[fp] = q_info
                    raw_tl = _compute_video_timeline(fp, duration=dur_val, deep=deep_visual)
                    vtl_new_budget -= 1
                    if raw_tl:
                        centry["vtl"] = raw_tl
                        centry["dhs"] = [r[1] for r in raw_tl[:5]]
                        cache_computed += 1
                        cache_dirty = True
                        vid_entries.append((fp, st, _parse_vtl(raw_tl), dur_val))
                        visual_scanned += 1
                        if deep_visual and cache_computed % 4 == 0:
                            _save_dup_cache(cache_path, dup_cache)
                            cache_dirty = False
                else:
                    # Fallback to legacy cached dhs so interactive mode stays fast
                    dhs_hex = centry.get("dhs")
                    visual_pending_videos += 1
                    if isinstance(dhs_hex, list) and dhs_hex:
                        legacy_tl: List[Tuple[float, int, Optional[int], Optional[bytes]]] = []
                        for idx_h, h_s in enumerate(dhs_hex):
                            try:
                                est_ts = round((dur_val or 0.0) * ((idx_h + 1) / (len(dhs_hex) + 1)), 2) if dur_val else 0.0
                                legacy_tl.append((est_ts, int(str(h_s), 16), None, None))
                            except ValueError:
                                continue
                        if legacy_tl:
                            vid_entries.append((fp, st, legacy_tl, dur_val))
                            visual_scanned += 1
                            cache_hits += 1

            if progress_cb is not None:
                progress_cb({
                    "phase": "Analisando impressões visuais",
                    "processed": c_idx + 1,
                    "total": total_vis_cands,
                    "current_file": fp.name,
                    "cache_hits": cache_hits,
                    "computed": cache_computed,
                })

        if cancel_check is not None and cancel_check():
            if cache_dirty:
                _save_dup_cache(cache_path, dup_cache)
            return exact_groups_out, wasted_total, scanned, [], 0, visual_scanned, subfolders, cache_hits, cache_computed, visual_pending_videos

        def _get_media_info_cached(fp: Path, st: os.stat_result, is_vid: bool, fallback_w: Optional[int] = None, fallback_h: Optional[int] = None) -> Dict[str, Any]:
            nonlocal cache_dirty
            info = media_info_cache.get(fp)
            if is_vid:
                _ck, ce, _wh = _cache_entry(fp, st)
                if info is None or info.get("fps") is None:
                    if ce.get("dur") is not None and ce.get("fps") is not None:
                        fps_c = ce.get("fps")
                        info = {
                            "ext": fp.suffix.lower().lstrip("."),
                            "is_image": False,
                            "is_video": True,
                            "width": ce.get("w"),
                            "height": ce.get("h"),
                            "duration": ce.get("dur"),
                            "fps": fps_c if (fps_c and fps_c > 0) else None,
                            "bitrate_kbps": ce.get("br"),
                            "codec": ce.get("vc"),
                        }
                    else:
                        info = _quick_media_info(fp, st)
                        if info.get("width") is not None:
                            ce["w"] = info["width"]
                            ce["h"] = info["height"]
                            cache_dirty = True
                        if info.get("duration") is not None:
                            ce["dur"] = info["duration"]
                            cache_dirty = True
                        ce["fps"] = info.get("fps") if info.get("fps") is not None else 0.0
                        if info.get("bitrate_kbps") is not None:
                            ce["br"] = info["bitrate_kbps"]
                        if info.get("codec") is not None:
                            ce["vc"] = info["codec"]
                        cache_dirty = True
                    media_info_cache[fp] = info
            elif info is None:
                _ck, ce, _wh = _cache_entry(fp, st)
                info = {
                    "ext": fp.suffix.lower().lstrip("."),
                    "is_image": True,
                    "is_video": False,
                    "width": fallback_w if fallback_w is not None else ce.get("w"),
                    "height": fallback_h if fallback_h is not None else ce.get("h"),
                    "duration": None,
                    "fps": None,
                    "bitrate_kbps": None,
                    "codec": None,
                }
                media_info_cache[fp] = info
            return info

        def _build_detailed_item(fp: Path, st: os.stat_result, is_vid: bool, fw: Optional[int] = None, fh: Optional[int] = None):
            info = _get_media_info_cached(fp, st, is_vid, fw, fh)
            fps_out = info.get("fps")
            if isinstance(fps_out, (int, float)) and fps_out <= 0:
                fps_out = None
            return (
                fp,
                st,
                info.get("width"),
                info.get("height"),
                info.get("duration"),
                fps_out,
                info.get("bitrate_kbps"),
                info.get("codec"),
            )

        # --- Stage 4A: Images (128-bit H+V dHash + RGB 2x2 color) ---
        if len(img_entries) >= 2:
            n_img = len(img_entries)
            parent = list(range(n_img))
            pair_metrics: Dict[Tuple[int, int], Tuple[int, int, int]] = {}

            def _find_img(x: int) -> int:
                while parent[x] != x:
                    parent[x] = parent[parent[x]]
                    x = parent[x]
                return x

            for i in range(n_img):
                _f1, _s1, dh1, dv1, col1, _w1, _h1 = img_entries[i]
                for j in range(i + 1, n_img):
                    _f2, _s2, dh2, dv2, col2, _w2, _h2 = img_entries[j]
                    comb, spct, cpct, sdist = _frame_similarity(dh1, dv1, col1, dh2, dv2, col2)
                    if comb >= min_pct and sdist <= max_struct and cpct >= max_color_pct:
                        pair_metrics[(i, j)] = (comb, spct, cpct)
                        ri, rj = _find_img(i), _find_img(j)
                        if ri != rj:
                            parent[ri] = rj

            clusters_img: Dict[int, List[int]] = defaultdict(list)
            for idx in range(n_img):
                clusters_img[_find_img(idx)].append(idx)

            for idxs in clusters_img.values():
                if len(idxs) < 2:
                    continue
                ms = [
                    pair_metrics[(a, b)]
                    for ii, a in enumerate(idxs)
                    for b in idxs[ii + 1 :]
                    if (a, b) in pair_metrics
                ]
                avg_comb = round(sum(m[0] for m in ms) / len(ms)) if ms else min_pct
                avg_spct = round(sum(m[1] for m in ms) / len(ms)) if ms else avg_comb
                avg_cpct = round(sum(m[2] for m in ms) / len(ms)) if ms else avg_comb

                detailed = [
                    _build_detailed_item(img_entries[idx][0], img_entries[idx][1], False, img_entries[idx][5], img_entries[idx][6])
                    for idx in idxs
                ]
                img_int_map: Dict[Path, Tuple[bool, Optional[str]]] = {
                    item[0]: _check_integrity_cached(item[0], item[1]) for item in detailed
                }
                detailed.sort(key=lambda item: (0 if img_int_map[item[0]][0] else 1, _visual_keep_sort_key(item)))
                any_healthy_img = any(v[0] for v in img_int_map.values())
                any_corrupt_img = any(not v[0] for v in img_int_map.values())
                best_reason = (
                    "Cópia íntegra (outra corrompida)"
                    if (any_healthy_img and any_corrupt_img)
                    else _quality_reason(detailed[0], detailed[1:], False)
                )
                wasted = sum(int(item[1].st_size) for item in detailed[1:])
                visual_wasted += wasted
                files_out = []
                for pos, (fp, st, w, h, dur, fps_v, br_v, vc_v) in enumerate(detailed):
                    disp_path = _display_path(fp)
                    ok_i, err_i = img_int_map[fp]
                    keep_flag = (pos == 0) and any_healthy_img
                    files_out.append({
                        "name": fp.name,
                        "path": disp_path,
                        "dir": str(Path(disp_path).parent).replace("\\", "/"),
                        "size": int(st.st_size),
                        "modified": int(st.st_mtime),
                        "suggested_keep": keep_flag,
                        "quality_reason": best_reason if keep_flag else None,
                        "corrupted": not ok_i,
                        "integrity_error": err_i,
                        "ext": fp.suffix.lower().lstrip("."),
                        "is_image": True,
                        "is_video": False,
                        "width": w,
                        "height": h,
                        "duration": dur,
                        "fps": fps_v,
                        "bitrate_kbps": br_v,
                        "codec": vc_v,
                    })
                gid = hashlib.sha256("|".join(sorted(f["path"] for f in files_out)).encode("utf-8")).hexdigest()[:14]
                visual_groups_out.append({
                    "hash": f"vis-{gid}",
                    "size": int(detailed[0][1].st_size),
                    "count": len(files_out),
                    "wasted_bytes": wasted,
                    "category": "images",
                    "match_type": "visual",
                    "match_subtype": "visual_duplicate",
                    "similarity_pct": min(99, avg_comb),
                    "struct_pct": avg_spct,
                    "color_pct": avg_cpct,
                    "visual_detail": f"Estrutura {avg_spct}% · Cor {avg_cpct}%",
                    "files": files_out,
                })

        # --- Stage 4B: Videos (visual duplicates + 2-stage surgical clip/cut detection) ---
        if len(vid_entries) >= 2:
            if progress_cb is not None:
                progress_cb({
                    "phase": "Comparando vídeos e cortes",
                    "processed": len(all_visual_candidates),
                    "total": len(all_visual_candidates),
                    "current_file": "",
                    "cache_hits": cache_hits,
                    "computed": cache_computed,
                })
            n_vid = len(vid_entries)
            parent_v = list(range(n_vid))
            vid_pair_metrics: Dict[Tuple[int, int], Tuple[int, int, int, str]] = {}
            clip_matches: List[Tuple[int, int, float, int, int, int, int, int]] = []
            # clip_matches tuple: (long_idx, short_idx, offset_sec, sim_pct, struct_pct, color_pct, confirmed, coverage_pct)
            probe_budget = 60 if deep_visual else 10

            def _find_v(x: int) -> int:
                while parent_v[x] != x:
                    parent_v[x] = parent_v[parent_v[x]]
                    x = parent_v[x]
                return x

            for i in range(n_vid):
                if cancel_check is not None and cancel_check():
                    break
                fp_i, st_i, tl_i, dur_i = vid_entries[i]
                if not tl_i:
                    continue
                for j in range(i + 1, n_vid):
                    fp_j, st_j, tl_j, dur_j = vid_entries[j]
                    if not tl_j:
                        continue

                    has_durs = bool(dur_i and dur_j and dur_i > 0 and dur_j > 0)
                    if has_durs:
                        if dur_i >= dur_j:
                            long_idx, short_idx = i, j
                            fp_l, tl_l, dur_l = fp_i, tl_i, float(dur_i)
                            fp_s, tl_s, dur_s = fp_j, tl_j, float(dur_j)
                        else:
                            long_idx, short_idx = j, i
                            fp_l, tl_l, dur_l = fp_j, tl_j, float(dur_j)
                            fp_s, tl_s, dur_s = fp_i, tl_i, float(dur_i)
                        dur_ratio = dur_s / dur_l
                    else:
                        dur_ratio = 1.0
                        long_idx, short_idx = i, j
                        fp_l, tl_l, dur_l = fp_i, tl_i, float(dur_i or 0.0)
                        fp_s, tl_s, dur_s = fp_j, tl_j, float(dur_j or 0.0)

                    # Fast timeline comparison
                    if dur_ratio >= 0.82 or not has_durs:
                        hits_dup: List[Tuple[int, int, int, int, float]] = []
                        best_tuple: Optional[Tuple[int, int, int, int]] = None
                        for ts_s, dhs, dvs, cols in tl_s:
                            for ts_l, dhl, dvl, coll in tl_l:
                                comb, spct, cpct, sdist = _frame_similarity(dhs, dvs, cols, dhl, dvl, coll)
                                if best_tuple is None or comb > best_tuple[0]:
                                    best_tuple = (comb, spct, cpct, sdist)
                                if comb >= min_pct and sdist <= max_struct and cpct >= max_color_pct:
                                    hits_dup.append((comb, spct, cpct, sdist, ts_l - ts_s))
                        if hits_dup and best_tuple is not None:
                            matched_ok = len(hits_dup) >= 2 or best_tuple[3] <= max(4, max_struct - 4)
                            if matched_ok:
                                hits_dup.sort(key=lambda x: x[0], reverse=True)
                                top_k = hits_dup[: min(4, len(hits_dup))]
                                avg_comb = min(99, round(sum(x[0] for x in top_k) / len(top_k)))
                                avg_spct = round(sum(x[1] for x in top_k) / len(top_k))
                                avg_cpct = round(sum(x[2] for x in top_k) / len(top_k))
                                offsets = sorted(x[4] for x in hits_dup)
                                med_off = offsets[len(offsets) // 2]
                                detail = f"Estrutura {avg_spct}% · Cor {avg_cpct}% ({len(hits_dup)} quadros)"
                                if abs(med_off) >= 1.2:
                                    detail += f" · desl. {med_off:+.1f}s"
                                vid_pair_metrics[(i, j)] = (avg_comb, avg_spct, avg_cpct, detail)
                                ri, rj = _find_v(i), _find_v(j)
                                if ri != rj:
                                    parent_v[ri] = rj
                    elif detect_clips and dur_s >= 3.0 and probe_budget > 0:
                        # Stage 1: gather candidate clip offsets (Δt = t_long - t_short)
                        cand_offsets: List[Tuple[int, float]] = []
                        for ts_s, dhs, dvs, cols in tl_s:
                            for ts_l, dhl, dvl, coll in tl_l:
                                dt = ts_l - ts_s
                                if dt < -2.0 or dt > (dur_l - dur_s + 4.0):
                                    continue
                                comb, spct, cpct, sdist = _frame_similarity(dhs, dvs, cols, dhl, dvl, coll)
                                if comb >= max(74, min_pct - 8) and sdist <= (max_struct + 8) and cpct >= max(55, max_color_pct - 12):
                                    cand_offsets.append((comb, max(0.0, dt)))
                        if not cand_offsets:
                            continue
                        # Cluster offsets within 3s bucket and test up to 2 best candidates
                        cand_offsets.sort(key=lambda x: x[0], reverse=True)
                        chosen_dts: List[float] = []
                        for _sc, dt in cand_offsets:
                            if all(abs(dt - ex) > 3.5 for ex in chosen_dts):
                                chosen_dts.append(dt)
                            if len(chosen_dts) >= 2:
                                break

                        # Stage 2: surgical 3-point verification at exact timestamps (20%, 50%, 80% of short clip)
                        probe_budget -= 1
                        best_confirmed: Optional[Tuple[float, int, int, int, int]] = None
                        for dt_cand in chosen_dts:
                            probe_pts = [
                                max(0.2, min(dur_s - 0.2, dur_s * frac))
                                for frac in (0.20, 0.50, 0.80)
                            ]
                            ok_hits: List[Tuple[int, int, int, float]] = []
                            for t_s in probe_pts:
                                fp_b = _extract_video_frame_fp(fp_s, t_s, check_informative=False)
                                if fp_b is None:
                                    continue
                                _tb, dhb, dvb, colb_h = fp_b
                                colb = _parse_color_bytes(colb_h)
                                best_local: Optional[Tuple[int, int, int, int, float]] = None
                                for shift in (0.0, -1.0, 1.0):
                                    t_l = max(0.0, min(dur_l - 0.1, dt_cand + t_s + shift))
                                    fp_a = _extract_video_frame_fp(fp_l, t_l, check_informative=False)
                                    if fp_a is None:
                                        continue
                                    _ta, dha, dva, cola_h = fp_a
                                    comb, spct, cpct, sdist = _frame_similarity(dhb, dvb, colb, dha, dva, _parse_color_bytes(cola_h))
                                    if best_local is None or comb > best_local[0]:
                                        best_local = (comb, spct, cpct, sdist, t_l - t_s)
                                    if comb >= min_pct + 4 and sdist <= max(6, max_struct - 4):
                                        break
                                if best_local and best_local[0] >= min_pct and best_local[3] <= max_struct and best_local[2] >= max_color_pct:
                                    ok_hits.append((best_local[0], best_local[1], best_local[2], best_local[4]))
                            if len(ok_hits) >= 2:
                                avg_c = min(99, round(sum(x[0] for x in ok_hits) / len(ok_hits)))
                                avg_s = round(sum(x[1] for x in ok_hits) / len(ok_hits))
                                avg_col = round(sum(x[2] for x in ok_hits) / len(ok_hits))
                                avg_dt = max(0.0, sum(x[3] for x in ok_hits) / len(ok_hits))
                                if best_confirmed is None or (len(ok_hits), avg_c) > (best_confirmed[4], best_confirmed[1]):
                                    best_confirmed = (round(avg_dt, 1), avg_c, avg_s, avg_col, len(ok_hits))
                        if best_confirmed is not None:
                            off_s, sim_c, spct_c, cpct_c, conf_n = best_confirmed
                            cov_pct = max(1, min(99, round(dur_ratio * 100)))
                            clip_matches.append((long_idx, short_idx, off_s, sim_c, spct_c, cpct_c, conf_n, cov_pct))

            # Build video visual duplicate clusters
            clusters_v: Dict[int, List[int]] = defaultdict(list)
            for idx in range(n_vid):
                clusters_v[_find_v(idx)].append(idx)

            for idxs in clusters_v.values():
                if len(idxs) < 2:
                    continue
                ms = [
                    vid_pair_metrics[(a, b)]
                    for ii, a in enumerate(idxs)
                    for b in idxs[ii + 1 :]
                    if (a, b) in vid_pair_metrics
                ]
                avg_comb = min(99, round(sum(m[0] for m in ms) / len(ms))) if ms else min_pct
                avg_spct = round(sum(m[1] for m in ms) / len(ms)) if ms else avg_comb
                avg_cpct = round(sum(m[2] for m in ms) / len(ms)) if ms else avg_comb
                det_txt = ms[0][3] if ms else f"Estrutura {avg_spct}% · Cor {avg_cpct}%"

                detailed = [
                    _build_detailed_item(vid_entries[idx][0], vid_entries[idx][1], True)
                    for idx in idxs
                ]
                vid_int_map: Dict[Path, Tuple[bool, Optional[str]]] = {
                    item[0]: _check_integrity_cached(item[0], item[1]) for item in detailed
                }
                detailed.sort(key=lambda item: (0 if vid_int_map[item[0]][0] else 1, _visual_keep_sort_key(item)))
                any_healthy_vid = any(v[0] for v in vid_int_map.values())
                any_corrupt_vid = any(not v[0] for v in vid_int_map.values())
                best_reason = (
                    "Cópia íntegra (outra corrompida)"
                    if (any_healthy_vid and any_corrupt_vid)
                    else _quality_reason(detailed[0], detailed[1:], True)
                )
                wasted = sum(int(item[1].st_size) for item in detailed[1:])
                visual_wasted += wasted
                files_out = []
                for pos, (fp, st, w, h, dur, fps_v, br_v, vc_v) in enumerate(detailed):
                    disp_path = _display_path(fp)
                    ok_i, err_i = vid_int_map[fp]
                    keep_flag = (pos == 0) and any_healthy_vid
                    files_out.append({
                        "name": fp.name,
                        "path": disp_path,
                        "dir": str(Path(disp_path).parent).replace("\\", "/"),
                        "size": int(st.st_size),
                        "modified": int(st.st_mtime),
                        "suggested_keep": keep_flag,
                        "quality_reason": best_reason if keep_flag else None,
                        "corrupted": not ok_i,
                        "integrity_error": err_i,
                        "ext": fp.suffix.lower().lstrip("."),
                        "is_image": False,
                        "is_video": True,
                        "width": w,
                        "height": h,
                        "duration": dur,
                        "fps": fps_v,
                        "bitrate_kbps": br_v,
                        "codec": vc_v,
                    })
                gid = hashlib.sha256("|".join(sorted(f["path"] for f in files_out)).encode("utf-8")).hexdigest()[:14]
                visual_groups_out.append({
                    "hash": f"vis-{gid}",
                    "size": int(detailed[0][1].st_size),
                    "count": len(files_out),
                    "wasted_bytes": wasted,
                    "category": "videos",
                    "match_type": "visual",
                    "match_subtype": "visual_duplicate",
                    "similarity_pct": avg_comb,
                    "struct_pct": avg_spct,
                    "color_pct": avg_cpct,
                    "visual_detail": det_txt,
                    "files": files_out,
                })

            # Build video clip/cut groups (grouped by long video)
            clips_by_long: Dict[int, List[Tuple[int, float, int, int, int, int, int]]] = defaultdict(list)
            for long_idx, short_idx, off_s, sim_c, spct_c, cpct_c, conf_n, cov_pct in clip_matches:
                # Skip if already inside the exact same visual duplicate cluster
                if _find_v(long_idx) == _find_v(short_idx):
                    continue
                clips_by_long[long_idx].append((short_idx, off_s, sim_c, spct_c, cpct_c, conf_n, cov_pct))

            for long_idx, cuts in clips_by_long.items():
                long_fp, long_st, _tl_l, long_dur = vid_entries[long_idx]
                long_det = _build_detailed_item(long_fp, long_st, True)
                long_disp = _display_path(long_fp)
                long_dur_txt = _fmt_offset_short(long_dur or long_det[4] or 0.0)

                long_ok, long_err = _check_integrity_cached(long_fp, long_st)
                cuts.sort(key=lambda x: x[1])
                best_cut = max(cuts, key=lambda x: x[2])
                files_out = [{
                    "name": long_fp.name,
                    "path": long_disp,
                    "dir": str(Path(long_disp).parent).replace("\\", "/"),
                    "size": int(long_st.st_size),
                    "modified": int(long_st.st_mtime),
                    "suggested_keep": long_ok,
                    "quality_reason": f"Vídeo completo ({long_dur_txt})" if long_ok else None,
                    "corrupted": not long_ok,
                    "integrity_error": long_err,
                    "ext": long_fp.suffix.lower().lstrip("."),
                    "is_image": False,
                    "is_video": True,
                    "width": long_det[2],
                    "height": long_det[3],
                    "duration": long_det[4],
                    "fps": long_det[5],
                    "bitrate_kbps": long_det[6],
                    "codec": long_det[7],
                    "clip_offset_sec": 0.0,
                    "clip_coverage_pct": 100,
                }]
                wasted = 0
                for short_idx, off_s, _sim_c, _spct_c, _cpct_c, _conf_n, cov_pct in cuts:
                    s_fp, s_st, _tl_s, _s_dur = vid_entries[short_idx]
                    s_det = _build_detailed_item(s_fp, s_st, True)
                    s_disp = _display_path(s_fp)
                    s_ok, s_err = _check_integrity_cached(s_fp, s_st)
                    wasted += int(s_st.st_size)
                    files_out.append({
                        "name": s_fp.name,
                        "path": s_disp,
                        "dir": str(Path(s_disp).parent).replace("\\", "/"),
                        "size": int(s_st.st_size),
                        "modified": int(s_st.st_mtime),
                        "suggested_keep": False,
                        "quality_reason": None,
                        "corrupted": not s_ok,
                        "integrity_error": s_err,
                        "ext": s_fp.suffix.lower().lstrip("."),
                        "is_image": False,
                        "is_video": True,
                        "width": s_det[2],
                        "height": s_det[3],
                        "duration": s_det[4],
                        "fps": s_det[5],
                        "bitrate_kbps": s_det[6],
                        "codec": s_det[7],
                        "clip_offset_sec": off_s,
                        "clip_coverage_pct": cov_pct,
                    })
                visual_wasted += wasted
                gid = hashlib.sha256("|".join(sorted(f["path"] for f in files_out)).encode("utf-8")).hexdigest()[:14]
                detail_clip = (
                    f"{best_cut[5]}/3 quadros confirmados · Estrutura {best_cut[3]}% · Cor {best_cut[4]}% · ~{best_cut[6]}% da duração"
                )
                visual_groups_out.append({
                    "hash": f"clip-{gid}",
                    "size": int(long_st.st_size),
                    "count": len(files_out),
                    "wasted_bytes": wasted,
                    "category": "videos",
                    "match_type": "visual",
                    "match_subtype": "clip_match",
                    "similarity_pct": best_cut[2],
                    "struct_pct": best_cut[3],
                    "color_pct": best_cut[4],
                    "visual_detail": detail_clip,
                    "clip_offset_sec": best_cut[1],
                    "coverage_pct": best_cut[6],
                    "files": files_out,
                })

        visual_groups_out.sort(key=lambda g: (0 if g.get("match_subtype") == "clip_match" else 1, -g["wasted_bytes"]))
        visual_groups_out = visual_groups_out[:60]

    # Prune deleted paths under root_dir on full recursive scans
    if recursive and not exclude_set:
        if is_vault:
            try:
                v_rel = str(root_dir.relative_to(VAULT_OPEN_DIR)).replace("\\", "/")
            except ValueError:
                v_rel = ""
            vault_rel_prefix = "" if (not v_rel or v_rel == ".") else (v_rel.rstrip("/") + "/")
            stale_keys = [
                k
                for k in list(dup_cache.keys())
                if k not in seen_cache_keys
                and (not vault_rel_prefix or k.startswith(vault_rel_prefix))
                and not (VAULT_OPEN_DIR / k).exists()
            ]
        else:
            root_prefix = str(root_dir).rstrip(os.sep) + os.sep
            stale_keys = [
                k
                for k in list(dup_cache.keys())
                if k not in seen_cache_keys
                and k.startswith(root_prefix)
                and not Path(k).exists()
            ]
        if stale_keys:
            for sk in stale_keys:
                dup_cache.pop(sk, None)
            cache_dirty = True

    if cache_dirty:
        _save_dup_cache(cache_path, dup_cache)

    return (
        exact_groups_out,
        wasted_total,
        scanned,
        visual_groups_out,
        visual_wasted,
        visual_scanned,
        subfolders,
        cache_hits,
        cache_computed,
        visual_pending_videos,
    )


def find_duplicates(
    scan_root: Path,
    vault_unlocked: bool = False,
    include_visual: bool = False,
    vault_only: bool = False,
    vault_scan_root: Optional[Path] = None,
    recursive: bool = True,
    exclude_dirs: Optional[List[str]] = None,
    force_refresh: bool = False,
    detect_clips: bool = True,
    sensitivity: str = "balanced",
    deep_visual: bool = False,
    progress_cb: Optional[Callable[[Dict[str, Any]], None]] = None,
    cancel_check: Optional[Callable[[], bool]] = None,
    min_size_bytes: int = 1024,
    max_groups: int = 100,
) -> Dict[str, Any]:
    groups: List[Dict[str, Any]] = []
    wasted = 0
    scanned = 0
    vis_groups: List[Dict[str, Any]] = []
    vis_wasted = 0
    vis_scanned = 0
    pub_subfolders: List[str] = []
    c_hits = 0
    c_comp = 0
    pub_pending_v = 0

    if not vault_only:
        (
            groups,
            wasted,
            scanned,
            vis_groups,
            vis_wasted,
            vis_scanned,
            pub_subfolders,
            c_hits,
            c_comp,
            pub_pending_v,
        ) = _scan_dup_root(
            scan_root.resolve(),
            is_vault=False,
            min_size=min_size_bytes,
            max_groups=max_groups,
            include_visual=include_visual,
            recursive=recursive,
            exclude_dirs=exclude_dirs,
            force_refresh=force_refresh,
            detect_clips=detect_clips,
            sensitivity=sensitivity,
            deep_visual=deep_visual,
            progress_cb=progress_cb,
            cancel_check=cancel_check,
        )

    v_groups: List[Dict[str, Any]] = []
    v_wasted = 0
    v_scanned = 0
    v_vis_groups: List[Dict[str, Any]] = []
    v_vis_wasted = 0
    v_vis_scanned = 0
    v_subfolders: List[str] = []
    vc_hits = 0
    vc_comp = 0
    v_pending_v = 0
    v_root = (vault_scan_root or VAULT_OPEN_DIR).resolve()
    if vault_unlocked and not (cancel_check is not None and cancel_check()):
        (
            v_groups,
            v_wasted,
            v_scanned,
            v_vis_groups,
            v_vis_wasted,
            v_vis_scanned,
            v_subfolders,
            vc_hits,
            vc_comp,
            v_pending_v,
        ) = _scan_dup_root(
            v_root,
            is_vault=True,
            min_size=min_size_bytes,
            max_groups=max_groups,
            include_visual=include_visual,
            recursive=recursive,
            exclude_dirs=exclude_dirs if vault_only else None,
            force_refresh=force_refresh,
            detect_clips=detect_clips,
            sensitivity=sensitivity,
            deep_visual=deep_visual,
            progress_cb=progress_cb if vault_only else None,
            cancel_check=cancel_check,
        )

    if vault_only:
        try:
            v_rel = str(v_root.relative_to(VAULT_OPEN_DIR)).replace("\\", "/")
        except ValueError:
            v_rel = ""
        disp_root = "cofre://isolado" if (not v_rel or v_rel == ".") else f"cofre://isolado/{v_rel}"
    else:
        disp_root = str(scan_root.resolve())

    return {
        "schema_version": 2,
        "scan_root": disp_root,
        "scanned_files": v_scanned if vault_only else scanned,
        "group_count": len(groups),
        "wasted_bytes": wasted,
        "groups": groups,
        "vault_wasted_bytes": v_wasted,
        "vault_groups": v_groups,
        "visual_scanned": (v_vis_scanned if vault_only else (vis_scanned + v_vis_scanned)),
        "visual_wasted_bytes": vis_wasted,
        "visual_groups": vis_groups,
        "vault_visual_wasted_bytes": v_vis_wasted,
        "vault_visual_groups": v_vis_groups,
        "visual_pending_videos": (v_pending_v if vault_only else (pub_pending_v + v_pending_v)),
        "subfolders": v_subfolders if vault_only else pub_subfolders,
        "recursive": recursive,
        "cache_hits": vc_hits if vault_only else (c_hits + vc_hits),
        "cache_computed": vc_comp if vault_only else (c_comp + vc_comp),
    }
