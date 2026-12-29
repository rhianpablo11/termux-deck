import hashlib
import json
import os
import re
import shutil
import subprocess
from collections import defaultdict
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

from fastapi import HTTPException

from .config import DECK_DIR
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


def _scan_dup_root(
    root_dir: Path,
    is_vault: bool,
    min_size: int = 1024,
    max_groups: int = 100,
) -> Tuple[List[Dict[str, Any]], int, int]:
    if not root_dir.exists() or not root_dir.is_dir():
        return [], 0, 0
    by_size: Dict[int, List[Tuple[Path, os.stat_result]]] = defaultdict(list)
    deck_s = str(DECK_DIR.resolve())
    vault_s = str(VAULT_DIR)
    scanned = 0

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
            dirnames[:] = next_dirs
        else:
            dirnames[:] = [d for d in dirnames if not d.startswith(".")]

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

    # Stage 2: partial SHA-256 on colliding sizes
    by_partial: Dict[Tuple[int, str], List[Tuple[Path, os.stat_result]]] = defaultdict(list)
    for sz, items in by_size.items():
        if len(items) < 2:
            continue
        for fp, st in items:
            ph = _partial_hash(fp, sz)
            if ph:
                by_partial[(sz, ph)].append((fp, st))

    # Stage 3: full SHA-256 on partial-hash collisions
    by_full: Dict[str, List[Tuple[Path, os.stat_result]]] = defaultdict(list)
    for (_sz, _ph), items in by_partial.items():
        if len(items) < 2:
            continue
        for fp, st in items:
            fh = _full_hash(fp)
            if fh:
                by_full[fh].append((fp, st))

    groups: List[Dict[str, Any]] = []
    wasted_total = 0
    for sha, items in by_full.items():
        if len(items) < 2:
            continue
        items.sort(key=_keep_sort_key)
        sz = int(items[0][1].st_size)
        wasted = sz * (len(items) - 1)
        wasted_total += wasted
        files_out = []
        for idx, (fp, st) in enumerate(items):
            if is_vault:
                try:
                    disp_path = str(fp.relative_to(VAULT_OPEN_DIR)).replace("\\", "/")
                except ValueError:
                    disp_path = fp.name
            else:
                disp_path = str(fp)
            files_out.append(
                {
                    "name": fp.name,
                    "path": disp_path,
                    "dir": str(Path(disp_path).parent).replace("\\", "/"),
                    "size": sz,
                    "modified": int(st.st_mtime),
                    "suggested_keep": idx == 0,
                }
            )
        groups.append(
            {
                "hash": sha[:16],
                "size": sz,
                "count": len(items),
                "wasted_bytes": wasted,
                "category": _classify_ext(items[0][0].suffix),
                "files": files_out,
            }
        )

    groups.sort(key=lambda g: g["wasted_bytes"], reverse=True)
    return groups[:max_groups], wasted_total, scanned


def find_duplicates(
    scan_root: Path,
    vault_unlocked: bool = False,
    min_size_bytes: int = 1024,
    max_groups: int = 100,
) -> Dict[str, Any]:
    groups, wasted, scanned = _scan_dup_root(
        scan_root.resolve(), is_vault=False, min_size=min_size_bytes, max_groups=max_groups
    )
    v_groups: List[Dict[str, Any]] = []
    v_wasted = 0
    if vault_unlocked:
        v_groups, v_wasted, _v_scanned = _scan_dup_root(
            VAULT_OPEN_DIR, is_vault=True, min_size=min_size_bytes, max_groups=max_groups
        )
    return {
        "scan_root": str(scan_root.resolve()),
        "scanned_files": scanned,
        "group_count": len(groups),
        "wasted_bytes": wasted,
        "groups": groups,
        "vault_wasted_bytes": v_wasted,
        "vault_groups": v_groups,
    }
