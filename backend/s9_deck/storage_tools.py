import hashlib
import io
import json
import os
import re
import shutil
import subprocess
from collections import defaultdict
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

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
                        except Exception:
                            pass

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
                        except Exception:
                            pass
                except Exception:
                    pass
                out["exif"] = exif_out if exif_out else None
        except Exception:
            pass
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
        except Exception:
            pass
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
                except Exception:
                    pass
                width, height = int(w), int(h)
        except Exception:
            pass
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
        except Exception:
            pass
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


def _dhash_image_64(img: Any) -> int:
    """Computa hash perceptual dHash de 64 bits (9×8 grayscale)."""
    from PIL import Image, ImageOps

    try:
        img = ImageOps.exif_transpose(img)
    except Exception:
        pass
    gray = img.convert("L").resize((9, 8), Image.Resampling.BILINEAR)
    px = list(gray.getdata())
    bits = 0
    for row in range(8):
        off = row * 9
        for col in range(8):
            bits = (bits << 1) | (1 if px[off + col] > px[off + col + 1] else 0)
    return bits


def _hamming64(a: int, b: int) -> int:
    return (a ^ b).bit_count()


def _compute_image_dhash(fp: Path) -> Optional[Tuple[int, Optional[int], Optional[int]]]:
    try:
        from PIL import Image

        with Image.open(fp) as im:
            w, h = im.size
            try:
                orient = im.getexif().get(274)
                if orient in (5, 6, 7, 8):
                    w, h = h, w
            except Exception:
                pass
            dh = _dhash_image_64(im)
            return dh, int(w), int(h)
    except Exception:
        return None


def _compute_video_dhashes(fp: Path, duration: Optional[float] = None) -> List[int]:
    """Extrai assinatura dHash multi-quadro em timestamps determinísticos (ignora -vf thumbnail)."""
    if not shutil.which("ffmpeg"):
        return []
    try:
        from PIL import Image

        if duration is not None and duration >= 6.0:
            timestamps = [round(duration * 0.25, 2), round(duration * 0.50, 2), round(duration * 0.75, 2)]
        elif duration is not None and duration >= 1.5:
            timestamps = [round(duration * 0.50, 2)]
        else:
            timestamps = [0.5]

        hashes: List[int] = []
        for ts in timestamps:
            res = subprocess.run(
                [
                    "ffmpeg",
                    "-v",
                    "error",
                    "-ss",
                    str(ts),
                    "-i",
                    str(fp),
                    "-frames:v",
                    "1",
                    "-vf",
                    "scale=32:32",
                    "-f",
                    "image2pipe",
                    "-vcodec",
                    "png",
                    "-",
                ],
                capture_output=True,
                timeout=2.5,
                check=False,
            )
            if res.returncode == 0 and res.stdout:
                with Image.open(io.BytesIO(res.stdout)) as im:
                    hashes.append(_dhash_image_64(im))
        if not hashes and timestamps != [0.0]:
            res = subprocess.run(
                [
                    "ffmpeg",
                    "-v",
                    "error",
                    "-i",
                    str(fp),
                    "-frames:v",
                    "1",
                    "-vf",
                    "scale=32:32",
                    "-f",
                    "image2pipe",
                    "-vcodec",
                    "png",
                    "-",
                ],
                capture_output=True,
                timeout=2.5,
                check=False,
            )
            if res.returncode == 0 and res.stdout:
                with Image.open(io.BytesIO(res.stdout)) as im:
                    hashes.append(_dhash_image_64(im))
        return hashes
    except Exception:
        return []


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
    except Exception:
        pass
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
    except Exception:
        pass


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
) -> Tuple[List[Dict[str, Any]], int, int, List[Dict[str, Any]], int, int, List[str], int, int]:
    if not root_dir.exists() or not root_dir.is_dir():
        return [], 0, 0, [], 0, 0, [], 0, 0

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
                "dhs": None,
                "w": None,
                "h": None,
                "dur": None,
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

    for sha, items in by_full.items():
        if len(items) < 2:
            continue
        items.sort(key=_keep_sort_key)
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
            files_out.append(
                {
                    "name": fp.name,
                    "path": disp_path,
                    "dir": str(Path(disp_path).parent).replace("\\", "/"),
                    "size": sz,
                    "modified": int(st.st_mtime),
                    "suggested_keep": idx == 0,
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
                "similarity_pct": 100,
                "files": files_out,
            }
        )

    groups.sort(key=lambda g: g["wasted_bytes"], reverse=True)
    exact_groups_out = groups[:max_groups]

    # Stage 4: Visual similarity (64-bit dHash perceptual clustering, cached!)
    visual_groups_out: List[Dict[str, Any]] = []
    visual_wasted = 0
    visual_scanned = 0

    if include_visual and all_visual_candidates:
        img_entries: List[Tuple[Path, os.stat_result, List[int], Optional[int], Optional[int]]] = []
        vid_entries: List[Tuple[Path, os.stat_result, List[int]]] = []
        seen_exact_rep = set()
        img_limit = 600
        vid_limit = 150
        ffmpeg_budget = 150
        for fp, st in all_visual_candidates:
            eg = exact_group_map.get(fp)
            if eg is not None:
                if eg in seen_exact_rep:
                    continue
                seen_exact_rep.add(eg)
            suf = fp.suffix.lower()
            _ck, centry, _wh = _cache_entry(fp, st)
            if suf in _IMAGE_EXTS and len(img_entries) < img_limit:
                dh_hex = centry.get("dh")
                if isinstance(dh_hex, str) and dh_hex:
                    try:
                        dh_val = int(dh_hex, 16)
                        img_entries.append((fp, st, [dh_val], centry.get("w"), centry.get("h")))
                        visual_scanned += 1
                        cache_hits += 1
                        continue
                    except ValueError:
                        pass
                res = _compute_image_dhash(fp)
                if res is not None:
                    dh, w, h = res
                    centry["dh"] = f"{dh:016x}"
                    centry["w"] = w
                    centry["h"] = h
                    cache_computed += 1
                    cache_dirty = True
                    img_entries.append((fp, st, [dh], w, h))
                    visual_scanned += 1
            elif suf in _VIDEO_EXTS and len(vid_entries) < vid_limit:
                dhs_hex = centry.get("dhs")
                if isinstance(dhs_hex, list) and dhs_hex:
                    try:
                        dhs_vals = [int(h_s, 16) for h_s in dhs_hex if isinstance(h_s, str)]
                        if dhs_vals:
                            vid_entries.append((fp, st, dhs_vals))
                            visual_scanned += 1
                            cache_hits += 1
                            continue
                    except ValueError:
                        pass
                if ffmpeg_budget <= 0:
                    continue
                dur_val = centry.get("dur")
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
                    media_info_cache[fp] = q_info
                dhs = _compute_video_dhashes(fp, duration=dur_val)
                ffmpeg_budget -= 1
                if dhs:
                    centry["dhs"] = [f"{h_v:016x}" for h_v in dhs]
                    cache_computed += 1
                    cache_dirty = True
                    vid_entries.append((fp, st, dhs))
                    visual_scanned += 1

        def _cluster_by_dhash(
            entries: List[Tuple[Path, os.stat_result, List[int], Optional[int], Optional[int]]],
            kind_label: str,
        ) -> None:
            nonlocal visual_wasted, cache_dirty
            n = len(entries)
            if n < 2:
                return
            parent = list(range(n))
            min_dist_seen: Dict[Tuple[int, int], int] = {}

            def _find(x: int) -> int:
                while parent[x] != x:
                    parent[x] = parent[parent[x]]
                    x = parent[x]
                return x

            for i in range(n):
                hi_list = entries[i][2]
                for j in range(i + 1, n):
                    hj_list = entries[j][2]
                    if kind_label == "videos":
                        pair_dists = [_hamming64(a, b) for a in hi_list for b in hj_list]
                        if not pair_dists:
                            continue
                        best_d = min(pair_dists)
                        close_hits = sum(1 for d in pair_dists if d <= 9)
                        matched = best_d <= 6 or close_hits >= 2
                    else:
                        best_d = _hamming64(hi_list[0], hj_list[0])
                        matched = best_d <= max_distance
                    if matched:
                        min_dist_seen[(i, j)] = best_d
                        ri, rj = _find(i), _find(j)
                        if ri != rj:
                            parent[ri] = rj

            clusters: Dict[int, List[int]] = defaultdict(list)
            for idx in range(n):
                clusters[_find(idx)].append(idx)

            for idxs in clusters.values():
                if len(idxs) < 2:
                    continue
                dists = [
                    min_dist_seen[(a, b)]
                    for ii, a in enumerate(idxs)
                    for b in idxs[ii + 1 :]
                    if (a, b) in min_dist_seen
                ]
                score_d = (min(dists) if kind_label == "videos" else (sum(dists) / len(dists))) if dists else 0.0
                sim_pct = max(0, min(99, round((1.0 - score_d / 64.0) * 100)))

                detailed: List[Tuple[Path, os.stat_result, Optional[int], Optional[int], Optional[float], Optional[float], Optional[int], Optional[str]]] = []
                for idx in idxs:
                    fp, st, _dh, w, h = entries[idx]
                    info = media_info_cache.get(fp)
                    if kind_label == "videos":
                        _ck, ce, _wh = _cache_entry(fp, st)
                        needs_probe = info is None or info.get("fps") is None
                        if needs_probe:
                            if ce.get("dur") is not None and ce.get("fps") is not None:
                                fps_cached = ce.get("fps")
                                info = {
                                    "ext": fp.suffix.lower().lstrip("."),
                                    "is_image": False,
                                    "is_video": True,
                                    "width": ce.get("w"),
                                    "height": ce.get("h"),
                                    "duration": ce.get("dur"),
                                    "fps": fps_cached if (fps_cached and fps_cached > 0) else None,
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
                            "width": w if w is not None else ce.get("w"),
                            "height": h if h is not None else ce.get("h"),
                            "duration": None,
                            "fps": None,
                            "bitrate_kbps": None,
                            "codec": None,
                        }
                        media_info_cache[fp] = info
                    fps_out = info.get("fps")
                    if isinstance(fps_out, (int, float)) and fps_out <= 0:
                        fps_out = None
                    detailed.append(
                        (
                            fp,
                            st,
                            info.get("width"),
                            info.get("height"),
                            info.get("duration"),
                            fps_out,
                            info.get("bitrate_kbps"),
                            info.get("codec"),
                        )
                    )

                detailed.sort(key=_visual_keep_sort_key)
                best_reason = _quality_reason(detailed[0], detailed[1:], kind_label == "videos")
                wasted = sum(int(item[1].st_size) for item in detailed[1:])
                visual_wasted += wasted
                files_out = []
                for pos, (fp, st, w, h, dur, fps_v, br_v, vc_v) in enumerate(detailed):
                    disp_path = _display_path(fp)
                    files_out.append(
                        {
                            "name": fp.name,
                            "path": disp_path,
                            "dir": str(Path(disp_path).parent).replace("\\", "/"),
                            "size": int(st.st_size),
                            "modified": int(st.st_mtime),
                            "suggested_keep": pos == 0,
                            "quality_reason": best_reason if pos == 0 else None,
                            "ext": fp.suffix.lower().lstrip("."),
                            "is_image": kind_label == "images",
                            "is_video": kind_label == "videos",
                            "width": w,
                            "height": h,
                            "duration": dur,
                            "fps": fps_v,
                            "bitrate_kbps": br_v,
                            "codec": vc_v,
                        }
                    )
                gid = hashlib.sha256("|".join(sorted(f["path"] for f in files_out)).encode("utf-8")).hexdigest()[:14]
                visual_groups_out.append(
                    {
                        "hash": f"vis-{gid}",
                        "size": int(detailed[0][1].st_size),
                        "count": len(files_out),
                        "wasted_bytes": wasted,
                        "category": kind_label,
                        "match_type": "visual",
                        "similarity_pct": sim_pct,
                        "files": files_out,
                    }
                )

        _cluster_by_dhash(img_entries, "images")
        _cluster_by_dhash([(fp, st, dh, None, None) for fp, st, dh in vid_entries], "videos")
        visual_groups_out.sort(key=lambda g: g["wasted_bytes"], reverse=True)
        visual_groups_out = visual_groups_out[:50]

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
        ) = _scan_dup_root(
            scan_root.resolve(),
            is_vault=False,
            min_size=min_size_bytes,
            max_groups=max_groups,
            include_visual=include_visual,
            recursive=recursive,
            exclude_dirs=exclude_dirs,
            force_refresh=force_refresh,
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
    v_root = (vault_scan_root or VAULT_OPEN_DIR).resolve()
    if vault_unlocked:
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
        ) = _scan_dup_root(
            v_root,
            is_vault=True,
            min_size=min_size_bytes,
            max_groups=max_groups,
            include_visual=include_visual,
            recursive=recursive,
            exclude_dirs=exclude_dirs if vault_only else None,
            force_refresh=force_refresh,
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
        "subfolders": v_subfolders if vault_only else pub_subfolders,
        "recursive": recursive,
        "cache_hits": vc_hits if vault_only else (c_hits + vc_hits),
        "cache_computed": vc_comp if vault_only else (c_comp + vc_comp),
    }
