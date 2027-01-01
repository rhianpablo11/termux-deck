import logging
logger = logging.getLogger(__name__)
import hashlib
import hmac
import json
import os
import re
import secrets
import shutil
import signal
import subprocess
import sys
import threading
import time
import uuid
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

from fastapi import HTTPException

from .ai_models import public_models_catalog, resolve_ai_model
from .config import DECK_DIR, load_json, save_json_atomic
from .file_manager import _is_forbidden
from .telemetry import _get_battery_info

UPSCALE_CONFIG_FILE = DECK_DIR / "upscale_config.json"
UPSCALE_JOBS_FILE = DECK_DIR / "upscale_jobs.json"
UPSCALE_WORKERS_FILE = DECK_DIR / "upscale_workers.json"
UPSCALE_PREVIEWS_FILE = DECK_DIR / "upscale_previews.json"
UPSCALE_PREVIEW_DIR = (DECK_DIR / "cache" / "upscale_previews").resolve()
VAULT_OPEN_DIR = (DECK_DIR / "vault" / "open").resolve()
AI_MODEL_DIR = DECK_DIR / "models" / "upscaler"
AI_MODEL_PARAM = AI_MODEL_DIR / "realesr-animevideov3-x2.param"
AI_MODEL_BIN = AI_MODEL_DIR / "realesr-animevideov3-x2.bin"

VIDEO_EXTENSIONS = {
    ".mp4",
    ".mkv",
    ".avi",
    ".mov",
    ".webm",
    ".m4v",
    ".wmv",
    ".flv",
    ".ts",
}
SUBTITLE_EXTENSIONS = {".srt", ".vtt", ".ass", ".ssa"}

UPSCALED_TAG_RE = re.compile(r"\[(?:1080p|1440p|4K)-HD\+\]", re.IGNORECASE)
_TEMP_MARKER = ".upscale.tmp."
_SAFE_PREVIEW_ID_RE = re.compile(r"^[a-f0-9]{12}$")

TARGET_SPECS: Dict[str, Dict[str, Any]] = {
    "1080p": {
        "max_w": 1920,
        "max_h": 1080,
        "tag": "[1080p-HD+]",
        "label": "Full HD 1080p",
        "abs_ceil_h264": 5500,
        "rel_mult": 2.4,
        "floor_h264": 1100,
    },
    "1440p": {
        "max_w": 2560,
        "max_h": 1440,
        "tag": "[1440p-HD+]",
        "label": "2K 1440p",
        "abs_ceil_h264": 9000,
        "rel_mult": 3.2,
        "floor_h264": 1800,
    },
    "4k": {
        "max_w": 3840,
        "max_h": 2160,
        "tag": "[4K-HD+]",
        "label": "4K 2160p",
        "abs_ceil_h264": 15000,
        "rel_mult": 4.2,
        "floor_h264": 3200,
    },
}

PROFILE_SPECS: Dict[str, Dict[str, Any]] = {
    "restore": {
        "label": "Restauração SD",
        "preset": "veryfast",
        "crf_h264": 23,
        "crf_hevc": 25,
        "vf": (
            "deblock=filter=strong:block=4,"
            "hqdn3d=3.0:2.2:6.0:4.5,"
            "scale={w}:{h}:flags=lanczos+accurate_rnd,"
            "cas=0.22,format=yuv420p"
        ),
    },
    "fast": {
        "label": "Rápido",
        "preset": "superfast",
        "crf_h264": 23,
        "crf_hevc": 26,
        "vf": "scale={w}:{h}:flags=lanczos,cas=0.25,format=yuv420p",
    },
    "cinema": {
        "label": "Cinema HD+",
        "preset": "veryfast",
        "crf_h264": 22,
        "crf_hevc": 24,
        "vf": (
            "hqdn3d=1.2:1.0:3.0:2.5,"
            "scale={w}:{h}:flags=lanczos+accurate_rnd+full_chroma_int,"
            "cas=0.32,format=yuv420p"
        ),
    },
    "detail": {
        "label": "Máxima Nitidez",
        "preset": "fast",
        "crf_h264": 21,
        "crf_hevc": 23,
        "vf": (
            "hqdn3d=1.8:1.4:4.0:3.0,"
            "scale={w}:{h}:flags=spline+accurate_rnd+full_chroma_int,"
            "cas=0.38,unsharp=3:3:0.25:3:3:0.0,format=yuv420p"
        ),
    },
    "ai": {
        "label": "IA Neural 2×",
        "preset": "veryfast",
        "crf_h264": 22,
        "crf_hevc": 24,
        "vf": "",
    },
}

# Calibrated S9 throughput (output px/s for DSP h264 @ 4 threads; input px/s for AI Adreno 630)
_DSP_OUT_PXS_H264: Dict[str, float] = {
    "fast": 45_000_000.0,
    "cinema": 30_000_000.0,
    "restore": 22_000_000.0,
    "detail": 18_000_000.0,
}
_HEVC_SPEED_MULT = 0.62
_AI_IN_PXS = 90_000.0

DEFAULT_UPSCALE_CONFIG: Dict[str, Any] = {
    "enabled": False,
    "threads": 4,
    "max_temp_c": 44.0,
    "copy_subtitles": True,
    "min_free_gb": 1.5,
    "watch_folders": [],
}

_MAX_JOBS_KEPT = 60
_MAX_PREVIEWS_KEPT = 10
_PREVIEW_TTL_SEC = 2 * 3600
_WORKER_ONLINE_TTL = 30.0
_REMOTE_HEARTBEAT_TIMEOUT = 180.0
_AUTO_REMOTE_GRACE_SEC = 8.0
_PROFILE_WORKER_FACTOR: Dict[str, float] = {
    "fast": 1.25,
    "cinema": 1.0,
    "restore": 0.78,
    "detail": 0.65,
}
_SAFE_WORKER_ID_RE = re.compile(r"^[a-f0-9]{12}$")
_LOCK = threading.RLock()
_GPU_LOCK = threading.Lock()
_WAKE_EVENT = threading.Event()
_PREVIEW_WAKE = threading.Event()
_WORKER_STARTED = False
_ACTIVE_PROC: Optional[subprocess.Popen] = None
_ACTIVE_JOB_ID: Optional[str] = None
_THERMAL_PAUSED = False
_CONFIG_CACHE: Optional[Dict[str, Any]] = None
_JOBS_CACHE: Optional[List[Dict[str, Any]]] = None
_WORKERS_CACHE: Optional[List[Dict[str, Any]]] = None
_PREVIEWS_LOADED = False
_AI_INFO_CACHE: Optional[Dict[str, Any]] = None
_ALREADY_TARGET_CACHE: Dict[Tuple[str, float, str], bool] = {}

_PREVIEW_TASKS: Dict[str, Dict[str, Any]] = {}
_PREVIEW_PROCS: Dict[str, subprocess.Popen] = {}


def _is_inside_vault_open(path: Path) -> bool:
    try:
        path.resolve().relative_to(VAULT_OPEN_DIR)
        return True
    except (ValueError, OSError):
        return False


def _check_source_allowed(src: Path, is_vault: bool) -> None:
    if is_vault:
        if not _is_inside_vault_open(src):
            raise HTTPException(status_code=403, detail="Acesso restrito ao Espaço Isolado do Cofre.")
    else:
        if _is_forbidden(src):
            raise HTTPException(status_code=403, detail="Acesso a este caminho é bloqueado.")


def ai_info() -> Dict[str, Any]:
    global _AI_INFO_CACHE
    if _AI_INFO_CACHE is not None:
        return dict(_AI_INFO_CACHE)
    available = False
    device = ""
    vulkan = False
    if AI_MODEL_PARAM.is_file() and AI_MODEL_BIN.is_file():
        probe_code = (
            "import json, ncnn, cv2, numpy\n"
            "name='CPU NEON'; vk=False\n"
            "try:\n"
            "  n=ncnn.get_gpu_count()\n"
            "  for i in range(n):\n"
            "    d=str(ncnn.get_gpu_info(i).device_name() or '')\n"
            "    if d and 'llvmpipe' not in d.lower() and 'swiftshader' not in d.lower():\n"
            "      name=d; vk=True; break\n"
            "except Exception: pass\n"
            "print(json.dumps({'ok':True,'device':name,'vulkan':vk}))\n"
        )
        try:
            res = subprocess.run(
                [sys.executable, "-c", probe_code],
                capture_output=True,
                text=True,
                timeout=8.0,
                check=False,
            )
            if res.returncode == 0:
                for line in reversed((res.stdout or "").splitlines()):
                    line = line.strip()
                    if line.startswith("{"):
                        data = json.loads(line)
                        if data.get("ok"):
                            available = True
                            device = str(data.get("device") or "CPU NEON")
                            vulkan = bool(data.get("vulkan"))
                            break
        except Exception as _exc:
            logger.debug("Ignored exception in %s: %s", __name__, _exc)
    _AI_INFO_CACHE = {"available": available, "device": device, "vulkan": vulkan}
    return dict(_AI_INFO_CACHE)


def _clamp_int(val: Any, default: int, lo: int, hi: int) -> int:
    try:
        n = int(val)
    except (TypeError, ValueError):
        return default
    return max(lo, min(hi, n))


def _clamp_float(val: Any, default: float, lo: float, hi: float) -> float:
    try:
        n = float(val)
    except (TypeError, ValueError):
        return default
    return round(max(lo, min(hi, n)), 1)


def _normalize_watch_folder(item: Any) -> Optional[Dict[str, Any]]:
    if not isinstance(item, dict):
        return None
    raw_path = str(item.get("path") or "").strip()
    if not raw_path:
        return None
    try:
        p = Path(raw_path).expanduser().resolve()
    except Exception:
        return None
    if _is_forbidden(p) or not p.is_dir():
        return None
    target = str(item.get("target") or "1080p").lower()
    if target not in TARGET_SPECS:
        target = "1080p"
    profile = str(item.get("profile") or "cinema").lower()
    if profile not in PROFILE_SPECS:
        profile = "cinema"
    codec = str(item.get("codec") or "h264").lower()
    if codec not in ("h264", "hevc"):
        codec = "h264"
    output_mode = str(item.get("output_mode") or "alongside").lower()
    if output_mode not in ("alongside", "subfolder"):
        output_mode = "alongside"
    fid = str(item.get("id") or "").strip() or uuid.uuid4().hex[:10]
    return {
        "id": fid[:32],
        "path": str(p),
        "target": target,
        "profile": profile,
        "codec": codec,
        "recursive": bool(item.get("recursive", True)),
        "enabled": bool(item.get("enabled", True)),
        "output_mode": output_mode,
    }


def normalize_config(raw: Any, existing: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
    base = dict(DEFAULT_UPSCALE_CONFIG)
    if existing:
        base.update(existing)
    src = raw if isinstance(raw, dict) else {}
    enabled = bool(src.get("enabled", base["enabled"]))
    threads = _clamp_int(src.get("threads", base["threads"]), 4, 1, 6)
    max_temp_c = _clamp_float(src.get("max_temp_c", base["max_temp_c"]), 44.0, 38.0, 55.0)
    copy_subtitles = bool(src.get("copy_subtitles", base["copy_subtitles"]))
    min_free_gb = _clamp_float(src.get("min_free_gb", base["min_free_gb"]), 1.5, 0.5, 20.0)

    raw_folders = src.get("watch_folders", base["watch_folders"])
    folders: List[Dict[str, Any]] = []
    seen_keys = set()
    if isinstance(raw_folders, list):
        for item in raw_folders:
            norm = _normalize_watch_folder(item)
            if not norm:
                continue
            dedupe_key = (norm["path"], norm["target"])
            if dedupe_key in seen_keys:
                continue
            seen_keys.add(dedupe_key)
            folders.append(norm)

    return {
        "enabled": enabled,
        "threads": threads,
        "max_temp_c": max_temp_c,
        "copy_subtitles": copy_subtitles,
        "min_free_gb": min_free_gb,
        "watch_folders": folders,
    }


def load_config() -> Dict[str, Any]:
    global _CONFIG_CACHE
    with _LOCK:
        if _CONFIG_CACHE is None:
            raw = load_json(UPSCALE_CONFIG_FILE, {})
            _CONFIG_CACHE = normalize_config(raw)
        return {
            **_CONFIG_CACHE,
            "watch_folders": [dict(f) for f in _CONFIG_CACHE["watch_folders"]],
        }


def update_config(patch: Dict[str, Any]) -> Dict[str, Any]:
    global _CONFIG_CACHE
    with _LOCK:
        current = load_config()
        updated = normalize_config(patch, existing=current)
        save_json_atomic(UPSCALE_CONFIG_FILE, updated, mode=0o600)
        _CONFIG_CACHE = updated
        _WAKE_EVENT.set()
        return {
            **updated,
            "watch_folders": [dict(f) for f in updated["watch_folders"]],
        }


def _load_jobs_unlocked() -> List[Dict[str, Any]]:
    global _JOBS_CACHE
    if _JOBS_CACHE is None:
        raw = load_json(UPSCALE_JOBS_FILE, [])
        _JOBS_CACHE = [j for j in raw if isinstance(j, dict)] if isinstance(raw, list) else []
    return _JOBS_CACHE


def _save_jobs_unlocked() -> None:
    jobs = _load_jobs_unlocked()
    if len(jobs) > _MAX_JOBS_KEPT:
        active = [j for j in jobs if j.get("status") in ("running", "queued")]
        finished = [j for j in jobs if j.get("status") not in ("running", "queued")]
        keep_finished = max(0, _MAX_JOBS_KEPT - len(active))
        trimmed = active + finished[-keep_finished:]
        trimmed.sort(key=lambda x: x.get("created_at", 0))
        _JOBS_CACHE[:] = trimmed
    save_json_atomic(UPSCALE_JOBS_FILE, jobs, mode=0o600)


def _parse_fps(rate_str: str) -> float:
    s = (rate_str or "").strip()
    if not s or s == "0/0":
        return 24.0
    if "/" in s:
        num_s, den_s = s.split("/", 1)
        try:
            num, den = float(num_s), float(den_s)
            if den > 0 and num > 0:
                val = num / den
                return val if 1.0 <= val <= 120.0 else 24.0
        except ValueError:
            return 24.0
    try:
        val = float(s)
        return val if 1.0 <= val <= 120.0 else 24.0
    except ValueError:
        return 24.0


def probe_video(path: Path) -> Dict[str, Any]:
    if not shutil.which("ffprobe"):
        raise HTTPException(status_code=500, detail="ffprobe não encontrado no servidor.")
    cmd = [
        "ffprobe",
        "-v",
        "error",
        "-show_entries",
        "format=duration,bit_rate,size:stream=codec_type,codec_name,width,height,r_frame_rate,avg_frame_rate,bit_rate:stream_side_data=rotation:stream_tags=rotate",
        "-of",
        "json",
        str(path),
    ]
    try:
        res = subprocess.run(cmd, capture_output=True, text=True, timeout=12.0, check=False)
    except subprocess.TimeoutExpired:
        raise HTTPException(status_code=504, detail="Tempo esgotado ao analisar vídeo com ffprobe.")
    if res.returncode != 0:
        raise HTTPException(status_code=400, detail="Não foi possível ler os metadados deste vídeo.")
    try:
        data = json.loads(res.stdout or "{}")
    except json.JSONDecodeError:
        raise HTTPException(status_code=400, detail="Resposta inválida do ffprobe.")

    src_w = 0
    src_h = 0
    video_codec = ""
    audio_codec = ""
    fps = 24.0
    v_bitrate = 0
    for st in data.get("streams") or []:
        ctype = st.get("codec_type")
        if ctype == "video" and not src_w:
            src_w = int(st.get("width") or 0)
            src_h = int(st.get("height") or 0)
            rot = 0
            try:
                for sd in st.get("side_data_list") or []:
                    if "rotation" in sd:
                        rot = int(round(float(sd["rotation"])))
                        break
                if rot == 0:
                    tag_rot = (st.get("tags") or {}).get("rotate")
                    if tag_rot is not None:
                        rot = int(round(float(tag_rot)))
            except (TypeError, ValueError):
                rot = 0
            if abs(rot) % 180 == 90:
                src_w, src_h = src_h, src_w
            video_codec = str(st.get("codec_name") or "")
            fps = _parse_fps(st.get("avg_frame_rate") or st.get("r_frame_rate") or "")
            try:
                v_bitrate = int(st.get("bit_rate") or 0)
            except (TypeError, ValueError):
                v_bitrate = 0
        elif ctype == "audio" and not audio_codec:
            audio_codec = str(st.get("codec_name") or "")

    fmt = data.get("format") or {}
    try:
        duration = float(fmt.get("duration") or 0.0)
    except (TypeError, ValueError):
        duration = 0.0
    try:
        file_size = int(fmt.get("size") or path.stat().st_size)
    except (TypeError, ValueError, OSError):
        file_size = 0
    if v_bitrate <= 0:
        try:
            fmt_br = int(fmt.get("bit_rate") or 0)
        except (TypeError, ValueError):
            fmt_br = 0
        if fmt_br > 0:
            v_bitrate = fmt_br
        elif duration > 0 and file_size > 0:
            v_bitrate = int((file_size * 8) / duration)

    if src_w <= 0 or src_h <= 0:
        raise HTTPException(status_code=400, detail="O arquivo não contém uma faixa de vídeo válida.")

    return {
        "width": src_w,
        "height": src_h,
        "duration": duration,
        "fps": round(fps, 3),
        "video_codec": video_codec,
        "audio_codec": audio_codec,
        "file_size": file_size,
        "bitrate_kbps": max(0, v_bitrate // 1000),
    }


def _even(value: float) -> int:
    return max(2, (int(round(value)) // 2) * 2)


def compute_target_dims(src_w: int, src_h: int, target: str) -> Dict[str, Any]:
    spec = TARGET_SPECS[target]
    max_w, max_h = spec["max_w"], spec["max_h"]
    if src_h > src_w:
        max_w, max_h = max_h, max_w
    scale = min(max_w / src_w, max_h / src_h)
    already_target = scale <= 1.03
    dst_w = _even(src_w * scale)
    dst_h = _even(src_h * scale)
    return {
        "dst_w": dst_w,
        "dst_h": dst_h,
        "scale": round(scale, 3),
        "already_target": already_target,
    }


def _compute_encode_params(
    codec: str, profile: str, target: str, src_bitrate_kbps: int
) -> Dict[str, Any]:
    t_spec = TARGET_SPECS[target]
    p_spec = PROFILE_SPECS[profile]
    is_hevc = codec == "hevc"
    crf = int(p_spec["crf_hevc"] if is_hevc else p_spec["crf_h264"])
    abs_ceil = int(t_spec["abs_ceil_h264"] * (0.65 if is_hevc else 1.0))
    floor_kbps = int(t_spec["floor_h264"] * (0.70 if is_hevc else 1.0))
    rel_mult = float(t_spec["rel_mult"]) * (0.70 if is_hevc else 1.0)
    if src_bitrate_kbps > 0:
        est = int(src_bitrate_kbps * rel_mult)
        maxrate = max(floor_kbps, min(abs_ceil, est))
    else:
        maxrate = abs_ceil
    return {"crf": crf, "maxrate_kbps": maxrate}


def _hash_worker_token(raw: str) -> str:
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()


def _load_workers_unlocked() -> List[Dict[str, Any]]:
    global _WORKERS_CACHE
    if _WORKERS_CACHE is None:
        raw = load_json(UPSCALE_WORKERS_FILE, [])
        _WORKERS_CACHE = [w for w in raw if isinstance(w, dict) and _SAFE_WORKER_ID_RE.match(str(w.get("id") or ""))] if isinstance(raw, list) else []
    return _WORKERS_CACHE


def _save_workers_unlocked() -> None:
    if _WORKERS_CACHE is None:
        return
    save_json_atomic(UPSCALE_WORKERS_FILE, _WORKERS_CACHE, mode=0o600)


def _public_worker(w: Dict[str, Any]) -> Dict[str, Any]:
    now = time.time()
    last_seen = float(w.get("last_seen") or 0.0)
    online = last_seen > 0 and (now - last_seen) <= _WORKER_ONLINE_TTL
    return {
        "id": str(w["id"]),
        "name": str(w.get("name") or "Worker"),
        "allow_vault": bool(w.get("allow_vault", True)),
        "enabled": bool(w.get("enabled", True)),
        "online": online,
        "busy": bool(w.get("busy_job_id")) if online else False,
        "created_at": float(w.get("created_at") or 0.0),
        "last_seen": last_seen,
        "hostname": str(w.get("hostname") or ""),
        "os_name": str(w.get("os_name") or ""),
        "cpu_name": str(w.get("cpu_name") or ""),
        "gpu_name": str(w.get("gpu_name") or ""),
        "ai_available": bool(w.get("ai_available", False)),
        "ai_backend": str(w.get("ai_backend") or ""),
        "hw_encoders": list(w.get("hw_encoders") or []),
        "ai_in_pxs": float(w.get("ai_in_pxs") or 0.0),
        "dsp_out_pxs_h264": float(w.get("dsp_out_pxs_h264") or 0.0),
        "dsp_out_pxs_hevc": float(w.get("dsp_out_pxs_hevc") or 0.0),
    }


def create_worker(name: str, allow_vault: bool = True) -> Dict[str, Any]:
    clean_name = (name or "").strip()[:60]
    if not clean_name:
        raise HTTPException(status_code=400, detail="Informe um nome para o worker.")
    raw_token = "tdw_" + secrets.token_urlsafe(32)
    wid = uuid.uuid4().hex[:12]
    entry: Dict[str, Any] = {
        "id": wid,
        "name": clean_name,
        "token_hash": _hash_worker_token(raw_token),
        "allow_vault": bool(allow_vault),
        "enabled": True,
        "created_at": time.time(),
        "last_seen": 0.0,
        "hostname": "",
        "os_name": "",
        "cpu_name": "",
        "gpu_name": "",
        "ai_available": False,
        "ai_backend": "",
        "hw_encoders": [],
        "ai_in_pxs": 0.0,
        "dsp_out_pxs_h264": 0.0,
        "dsp_out_pxs_hevc": 0.0,
        "busy_job_id": None,
    }
    with _LOCK:
        workers = _load_workers_unlocked()
        workers.append(entry)
        _save_workers_unlocked()
    return {"worker": _public_worker(entry), "token": raw_token}


def list_workers() -> List[Dict[str, Any]]:
    with _LOCK:
        return [_public_worker(w) for w in _load_workers_unlocked()]


def list_online_workers(
    is_vault: Optional[bool] = None, only_enabled: bool = True
) -> List[Dict[str, Any]]:
    items = [w for w in list_workers() if w["online"]]
    if only_enabled:
        items = [w for w in items if w.get("enabled", True)]
    if is_vault is True:
        items = [w for w in items if w["allow_vault"]]
    return items


def update_worker(
    worker_id: str,
    name: Optional[str] = None,
    allow_vault: Optional[bool] = None,
    enabled: Optional[bool] = None,
) -> Dict[str, Any]:
    with _LOCK:
        for w in _load_workers_unlocked():
            if w.get("id") != worker_id:
                continue
            if name is not None:
                clean = name.strip()[:60]
                if not clean:
                    raise HTTPException(status_code=400, detail="Nome inválido.")
                w["name"] = clean
            if allow_vault is not None:
                w["allow_vault"] = bool(allow_vault)
            if enabled is not None:
                w["enabled"] = bool(enabled)
            _save_workers_unlocked()
            return _public_worker(w)
    raise HTTPException(status_code=404, detail="Worker não encontrado.")


def delete_worker(worker_id: str) -> Dict[str, Any]:
    with _LOCK:
        workers = _load_workers_unlocked()
        idx = next((i for i, w in enumerate(workers) if w.get("id") == worker_id), None)
        if idx is None:
            raise HTTPException(status_code=404, detail="Worker não encontrado.")
        workers.pop(idx)
        _save_workers_unlocked()

        jobs_changed = False
        for j in _load_jobs_unlocked():
            if j.get("status") == "running" and j.get("assigned_worker_id") == worker_id:
                _cleanup_tmp(j.get("tmp_path"))
                retries = int(j.get("remote_retries") or 0) + 1
                j["remote_retries"] = retries
                j["assigned_worker_id"] = None
                j["assigned_worker_name"] = ""
                j["worker_heartbeat_at"] = None
                if retries <= 2:
                    j["status"] = "queued"
                    j["progress_pct"] = 0.0
                    j["eta_seconds"] = None
                    j["error"] = "Worker removido — tarefa reenfileirada."
                else:
                    j["status"] = "error"
                    j["eta_seconds"] = None
                    j["finished_at"] = time.time()
                    j["error"] = "Worker removido após falhas repetidas."
                jobs_changed = True
        if jobs_changed:
            _save_jobs_unlocked()
            _WAKE_EVENT.set()
    return {"deleted": True, "id": worker_id}


def authenticate_worker_token(raw_token: str) -> Dict[str, Any]:
    tok = (raw_token or "").strip()
    if not tok.startswith("tdw_") or len(tok) < 20:
        raise HTTPException(status_code=401, detail="Token de worker inválido.")
    digest = _hash_worker_token(tok)
    with _LOCK:
        matched: Optional[Dict[str, Any]] = None
        for w in _load_workers_unlocked():
            stored = str(w.get("token_hash") or "")
            if stored and hmac.compare_digest(stored, digest):
                matched = w
        if matched is None:
            raise HTTPException(status_code=401, detail="Token de worker inválido ou revogado.")
        return dict(matched)


def worker_heartbeat(worker_id: str, payload: Dict[str, Any]) -> Dict[str, Any]:
    now = time.time()
    cancel_active = False
    with _LOCK:
        w = next((item for item in _load_workers_unlocked() if item.get("id") == worker_id), None)
        if w is None:
            raise HTTPException(status_code=401, detail="Worker revogado.")
        prev_caps = (
            w.get("hostname"),
            w.get("os_name"),
            w.get("gpu_name"),
            w.get("ai_available"),
            w.get("ai_backend"),
            tuple(w.get("hw_encoders") or []),
            round(float(w.get("ai_in_pxs") or 0.0), 0),
            round(float(w.get("dsp_out_pxs_h264") or 0.0), 0),
            round(float(w.get("dsp_out_pxs_hevc") or 0.0), 0),
        )
        was_offline = (now - float(w.get("last_seen") or 0.0)) > _WORKER_ONLINE_TTL
        w["last_seen"] = now
        w["hostname"] = str(payload.get("hostname") or w.get("hostname") or "")[:120]
        w["os_name"] = str(payload.get("os_name") or w.get("os_name") or "")[:120]
        w["cpu_name"] = str(payload.get("cpu_name") or w.get("cpu_name") or "")[:160]
        w["gpu_name"] = str(payload.get("gpu_name") or w.get("gpu_name") or "")[:160]
        w["ai_available"] = bool(payload.get("ai_available", w.get("ai_available", False)))
        w["ai_backend"] = str(payload.get("ai_backend") or w.get("ai_backend") or "")[:80]
        if isinstance(payload.get("hw_encoders"), list):
            w["hw_encoders"] = [str(x)[:32] for x in payload["hw_encoders"][:16]]
        ai_pxs = float(payload.get("ai_in_pxs") or 0.0)
        if ai_pxs > 0:
            w["ai_in_pxs"] = min(50_000_000.0, ai_pxs)
        dsp_h = float(payload.get("dsp_out_pxs_h264") or 0.0)
        if dsp_h > 0:
            w["dsp_out_pxs_h264"] = min(2_000_000_000.0, dsp_h)
        dsp_hevc = float(payload.get("dsp_out_pxs_hevc") or 0.0)
        if dsp_hevc > 0:
            w["dsp_out_pxs_hevc"] = min(2_000_000_000.0, dsp_hevc)
        busy_id = payload.get("busy_job_id")
        w["busy_job_id"] = str(busy_id)[:32] if busy_id else None

        if busy_id:
            if str(busy_id).startswith("preview:"):
                pid = str(busy_id).split(":", 1)[1]
                pt = _load_previews_unlocked().get(pid)
                if pt and pt.get("assigned_worker_id") == worker_id:
                    pt["worker_heartbeat_at"] = now
                    cancel_active = bool(pt.get("cancel_requested"))
            else:
                for j in _load_jobs_unlocked():
                    if j.get("id") == busy_id and j.get("assigned_worker_id") == worker_id:
                        j["worker_heartbeat_at"] = now
                        cancel_active = bool(j.get("cancel_requested"))
                        break

        new_caps = (
            w.get("hostname"),
            w.get("os_name"),
            w.get("gpu_name"),
            w.get("ai_available"),
            w.get("ai_backend"),
            tuple(w.get("hw_encoders") or []),
            round(float(w.get("ai_in_pxs") or 0.0), 0),
            round(float(w.get("dsp_out_pxs_h264") or 0.0), 0),
            round(float(w.get("dsp_out_pxs_hevc") or 0.0), 0),
        )
        if was_offline or new_caps != prev_caps:
            _save_workers_unlocked()
        enabled_now = bool(w.get("enabled", True))
    return {"ok": True, "enabled": enabled_now, "active_job_cancelled": cancel_active}


def _best_online_worker(require_ai: bool = False, is_vault: bool = False) -> Optional[Dict[str, Any]]:
    now = time.time()
    best: Optional[Dict[str, Any]] = None
    best_score = -1.0
    with _LOCK:
        for w in _load_workers_unlocked():
            last_seen = float(w.get("last_seen") or 0.0)
            if last_seen <= 0 or (now - last_seen) > _WORKER_ONLINE_TTL:
                continue
            if not w.get("enabled", True):
                continue
            if is_vault and not w.get("allow_vault", True):
                continue
            if require_ai and not w.get("ai_available", False):
                continue
            score = float(w.get("ai_in_pxs") or 0.0) if require_ai else float(w.get("dsp_out_pxs_h264") or 0.0)
            if w.get("busy_job_id"):
                score *= 0.5
            if score > best_score:
                best_score = score
                best = dict(w)
    return best


def _estimate_worker_seconds(
    worker: Dict[str, Any],
    info: Dict[str, Any],
    dims: Dict[str, Any],
    profile: str,
    codec: str,
) -> int:
    dur = float(info.get("duration") or 0.0)
    if dur <= 0:
        return 0
    fps = float(info.get("fps") or 24.0)
    frames = max(1.0, dur * fps)
    file_size = float(info.get("file_size") or 0.0)
    # Conservative LAN transfer overhead (~12 MB/s for download + upload)
    transfer_s = (file_size * 1.6) / 12_000_000.0 if file_size > 0 else 2.0
    if profile == "ai":
        ai_pxs = float(worker.get("ai_in_pxs") or 0.0)
        if ai_pxs <= 0:
            ai_pxs = 260_000.0
        in_px = float(info["width"] * info["height"])
        sec_per_frame = max(0.03, in_px / ai_pxs)
        return max(1, int(round(4.0 + transfer_s + frames * sec_per_frame)))
    out_px_total = float(dims["dst_w"] * dims["dst_h"]) * frames
    base_pxs = float(
        (worker.get("dsp_out_pxs_hevc") if codec == "hevc" else worker.get("dsp_out_pxs_h264"))
        or (worker.get("dsp_out_pxs_h264") or 0.0) * (0.68 if codec == "hevc" else 1.0)
        or (75_000_000.0 if codec == "h264" else 52_000_000.0)
    )
    eff_pxs = max(1_000_000.0, base_pxs * _PROFILE_WORKER_FACTOR.get(profile, 1.0))
    return max(1, int(round(3.0 + transfer_s + out_px_total / eff_pxs)))


def _combo_block_reason(
    info: Dict[str, Any],
    dims: Dict[str, Any],
    target: str,
    profile: str,
    codec: str,
    check_local_ai: bool = True,
) -> Optional[str]:
    if target not in TARGET_SPECS:
        return "Resolução alvo inválida."
    if profile not in PROFILE_SPECS:
        return "Perfil inválido."
    if codec not in ("h264", "hevc"):
        return "Codec inválido."
    if dims["already_target"]:
        return (
            f"Este vídeo já está em {info['width']}×{info['height']} "
            f"(igual ou acima de {TARGET_SPECS[target]['label']})."
        )
    if profile != "ai" and max(info["width"], info["height"]) <= 900 and target == "4k":
        return (
            "Vídeos SD (≤480p) para 4K via DSP desperdiçam espaço sem criar detalhes reais. "
            "Escolha Full HD 1080p (ex.: Restauração SD) ou o perfil IA Neural 2×."
        )
    if profile == "ai":
        if check_local_ai and not ai_info()["available"]:
            return "IA Neural (NCNN/Real-ESRGAN) não está disponível neste aparelho."
        if dims["scale"] > 2.6:
            return (
                "O modelo IA 2× entrega o melhor resultado dobrando a resolução "
                "(ex.: 480p → 1080p ou 720p → 1440p). Escolha um alvo menor."
            )
    return None


def _validate_request_combo(
    info: Dict[str, Any], dims: Dict[str, Any], target: str, profile: str, codec: str
) -> None:
    reason = _combo_block_reason(info, dims, target, profile, codec)
    if reason:
        raise HTTPException(status_code=400, detail=reason)


def _estimate_seconds(
    info: Dict[str, Any],
    dims: Dict[str, Any],
    profile: str,
    codec: str,
    threads: int,
    duration_override: Optional[float] = None,
) -> int:
    dur = float(duration_override if duration_override is not None else (info.get("duration") or 0.0))
    if dur <= 0:
        return 0
    fps = float(info.get("fps") or 24.0)
    frames = max(1.0, dur * fps)
    thread_factor = max(0.35, min(1.35, threads / 4.0))
    if profile == "ai":
        in_px = float(info["width"] * info["height"])
        sec_per_frame = max(0.35, in_px / _AI_IN_PXS)
        enc_overhead = (float(dims["dst_w"] * dims["dst_h"]) * frames) / (
            35_000_000.0 * (_HEVC_SPEED_MULT if codec == "hevc" else 1.0) * thread_factor
        )
        return max(1, int(round(4.0 + frames * sec_per_frame + enc_overhead)))

    out_px_total = float(dims["dst_w"] * dims["dst_h"]) * frames
    px_per_sec = _DSP_OUT_PXS_H264.get(profile, 28_000_000.0) * thread_factor
    if codec == "hevc":
        px_per_sec *= _HEVC_SPEED_MULT
    return max(1, int(round(out_px_total / max(1.0, px_per_sec))))


def _choose_preview_clip_seconds(info: Dict[str, Any], profile: str) -> float:
    dur = float(info.get("duration") or 0.0)
    if profile == "ai":
        px = info["width"] * info["height"]
        if px <= 500_000:
            want = 2.0
        elif px <= 1_000_000:
            want = 1.0
        else:
            want = 0.5
    else:
        want = 5.0
    return min(want, dur) if dur > 0.3 else want


def estimate_video(source_path: Path, is_vault: bool = False) -> Dict[str, Any]:
    src = source_path.resolve()
    _check_source_allowed(src, is_vault)
    if not src.is_file():
        raise HTTPException(status_code=404, detail="Vídeo não encontrado.")
    if src.suffix.lower() not in VIDEO_EXTENSIONS:
        raise HTTPException(status_code=400, detail="Formato de arquivo não suportado.")

    info = probe_video(src)
    cfg = load_config()
    threads = int(cfg["threads"])
    ai_ok = ai_info()["available"]
    online_workers = list_online_workers(is_vault=None, only_enabled=False)
    best_dsp_worker = _best_online_worker(require_ai=False, is_vault=is_vault)
    best_ai_worker = _best_online_worker(require_ai=True, is_vault=is_vault)

    estimates_by_codec: Dict[str, Dict[str, Any]] = {}
    for codec in ("h264", "hevc"):
        by_target: Dict[str, Any] = {}
        for target in ("1080p", "1440p", "4k"):
            dims = compute_target_dims(info["width"], info["height"], target)
            profiles_out: Dict[str, Any] = {}
            for profile in ("restore", "fast", "cinema", "detail", "ai"):
                base_blocked = _combo_block_reason(info, dims, target, profile, codec, check_local_ai=False)
                local_blocked = base_blocked or (
                    "IA Neural não disponível neste servidor." if (profile == "ai" and not ai_ok) else None
                )
                est_s = _estimate_seconds(info, dims, profile, codec, threads) if not local_blocked else 0
                prev_clip = _choose_preview_clip_seconds(info, profile)
                prev_s = _estimate_seconds(info, dims, profile, codec, threads, duration_override=prev_clip) if not local_blocked else 0

                w_pick = best_ai_worker if profile == "ai" else best_dsp_worker
                remote_s: Optional[int] = None
                remote_blocked: Optional[str] = base_blocked
                remote_worker_name = ""
                if not remote_blocked:
                    if w_pick is not None:
                        remote_s = _estimate_worker_seconds(w_pick, info, dims, profile, codec)
                        remote_worker_name = str(w_pick.get("name") or "Worker PC")
                    elif profile == "ai":
                        remote_blocked = (
                            "Nenhum Worker PC com IA e acesso ao Cofre está online."
                            if is_vault
                            else "Nenhum Worker PC com IA está online."
                        )
                    else:
                        remote_blocked = (
                            "Nenhum Worker PC com acesso ao Cofre está online."
                            if is_vault
                            else "Nenhum Worker PC está online."
                        )
                profiles_out[profile] = {
                    "seconds": est_s,
                    "preview_seconds": prev_s,
                    "preview_clip_seconds": round(prev_clip, 1),
                    "blocked": local_blocked,
                    "remote_seconds": remote_s,
                    "remote_blocked": remote_blocked,
                    "remote_worker_name": remote_worker_name,
                }
            by_target[target] = {
                "dst_res": f"{dims['dst_w']}×{dims['dst_h']}",
                "already_target": dims["already_target"],
                "profiles": profiles_out,
            }
        estimates_by_codec[codec] = by_target

    return {
        "width": info["width"],
        "height": info["height"],
        "orig_res": f"{info['width']}×{info['height']}",
        "duration": round(info["duration"], 1),
        "fps": info["fps"],
        "file_size": info["file_size"],
        "bitrate_kbps": info["bitrate_kbps"],
        "local_ai_available": ai_ok,
        "online_workers": online_workers,
        "estimates_by_codec": estimates_by_codec,
    }


def _build_output_paths(
    source: Path, target: str, output_mode: str, allow_suffix: bool
) -> Tuple[Path, Path]:
    tag = TARGET_SPECS[target]["tag"]
    dest_dir = source.parent / "Upscaled" if output_mode == "subfolder" else source.parent
    base_name = f"{source.stem} {tag}"
    output_path = dest_dir / f"{base_name}.mp4"
    if allow_suffix and output_path.exists():
        idx = 2
        while (dest_dir / f"{base_name} ({idx}).mp4").exists() and idx < 100:
            idx += 1
        output_path = dest_dir / f"{base_name} ({idx}).mp4"
    tmp_path = dest_dir / f".{output_path.stem}{_TEMP_MARKER}mp4"
    return output_path, tmp_path


def _copy_sidecar_subtitles(source: Path, output_path: Path) -> int:
    copied = 0
    src_stem = source.stem
    out_stem = output_path.stem
    dest_dir = output_path.parent
    try:
        for item in source.parent.iterdir():
            if not item.is_file() or item.is_symlink():
                continue
            if item.suffix.lower() not in SUBTITLE_EXTENSIONS:
                continue
            if not item.name.startswith(src_stem):
                continue
            rest = item.name[len(src_stem) :]
            if rest and not rest.startswith((".", "_", "-", " ")):
                continue
            dest_sub = dest_dir / f"{out_stem}{rest}"
            if dest_sub.exists():
                continue
            shutil.copy2(str(item), str(dest_sub))
            copied += 1
    except Exception as _exc:
        logger.debug("Ignored exception in %s: %s", __name__, _exc)
    return copied


def _current_temp_c() -> Optional[float]:
    try:
        info = _get_battery_info()
        t = info.get("temperature_c") if isinstance(info, dict) else None
        return float(t) if t is not None else None
    except Exception:
        return None


def _build_ffmpeg_dsp_cmd(
    src: Path,
    dst_path: Path,
    dst_w: int,
    dst_h: int,
    profile: str,
    codec: str,
    crf: int,
    maxrate_kbps: int,
    threads: int,
    audio_codec: str,
    start_sec: float = 0.0,
    clip_sec: float = 0.0,
) -> List[str]:
    profile_spec = PROFILE_SPECS.get(profile, PROFILE_SPECS["cinema"])
    vf = profile_spec["vf"].format(w=dst_w, h=dst_h)
    cmd = ["ffmpeg", "-y", "-hide_banner"]
    if start_sec > 0:
        cmd += ["-ss", f"{start_sec:.3f}"]
    cmd += ["-i", str(src)]
    if clip_sec > 0:
        cmd += ["-t", f"{clip_sec:.3f}"]
    cmd += ["-map", "0:v:0", "-map", "0:a:0?", "-vf", vf]

    if codec == "hevc":
        cmd += [
            "-c:v",
            "libx265",
            "-preset",
            profile_spec["preset"],
            "-crf",
            str(crf),
            "-tag:v",
            "hvc1",
            "-x265-params",
            (
                f"log-level=error:pools={threads}:"
                f"vbv-maxrate={maxrate_kbps}:vbv-bufsize={maxrate_kbps * 2}"
            ),
        ]
    else:
        cmd += [
            "-c:v",
            "libx264",
            "-preset",
            profile_spec["preset"],
            "-crf",
            str(crf),
            "-maxrate",
            f"{maxrate_kbps}k",
            "-bufsize",
            f"{maxrate_kbps * 2}k",
            "-threads",
            str(threads),
        ]

    if audio_codec.lower() == "aac":
        cmd += ["-c:a", "copy"]
    else:
        cmd += ["-c:a", "aac", "-b:a", "192k", "-ac", "2"]

    cmd += ["-movflags", "+faststart", "-progress", "pipe:1", "-nostats", str(dst_path)]
    return cmd


def _build_ai_worker_cmd(
    src: Path,
    dst_path: Path,
    src_w: int,
    src_h: int,
    dst_w: int,
    dst_h: int,
    fps: float,
    duration: float,
    codec: str,
    crf: int,
    maxrate_kbps: int,
    threads: int,
    audio_codec: str,
    start_sec: float = 0.0,
    clip_sec: float = 0.0,
    ai_model: str = "lsdir_compact",
) -> List[str]:
    cmd = [
        sys.executable,
        "-m",
        "s9_deck.ai_upscale_worker",
        "--input",
        str(src),
        "--output",
        str(dst_path),
        "--src-w",
        str(src_w),
        "--src-h",
        str(src_h),
        "--dst-w",
        str(dst_w),
        "--dst-h",
        str(dst_h),
        "--fps",
        f"{fps:.4f}",
        "--duration",
        f"{clip_sec if clip_sec > 0 else duration:.3f}",
        "--start",
        f"{start_sec:.3f}",
        "--codec",
        codec,
        "--crf",
        str(crf),
        "--maxrate",
        str(maxrate_kbps),
        "--threads",
        str(threads),
        "--model",
        str(ai_model or "lsdir_compact"),
    ]
    if audio_codec.lower() == "aac":
        cmd.append("--audio-copy")
    elif not audio_codec:
        cmd.append("--no-audio")
    return cmd


def _public_job(job: Dict[str, Any]) -> Dict[str, Any]:
    exec_target = str(job.get("execution_target") or "auto")
    status = job["status"]
    assigned_name = str(job.get("assigned_worker_name") or "")
    waiting_worker = status == "queued" and exec_target == "remote"
    return {
        "id": job["id"],
        "source_path": job["source_path"],
        "source_name": job["source_name"],
        "output_path": job["output_path"],
        "output_name": job["output_name"],
        "target": job["target"],
        "profile": job["profile"],
        "ai_model": str(job.get("ai_model") or "auto"),
        "segment_start": job.get("segment_start"),
        "segment_end": job.get("segment_end"),
        "segment_mode": str(job.get("segment_mode") or "merged") if job.get("segment_start") is not None else "",
        "codec": job.get("codec", "h264"),
        "output_mode": job["output_mode"],
        "execution_target": exec_target,
        "assigned_worker_name": assigned_name,
        "waiting_worker": waiting_worker,
        "origin": job.get("origin", "manual"),
        "vault": bool(job.get("vault", False)),
        "vault_rel_path": str(job.get("vault_rel_path") or ""),
        "status": status,
        "progress_pct": round(float(job.get("progress_pct") or 0.0), 1),
        "fps": round(float(job.get("fps") or 0.0), 1),
        "speed": str(job.get("speed") or ""),
        "eta_seconds": job.get("eta_seconds"),
        "src_res": job.get("src_res", ""),
        "dst_res": job.get("dst_res", ""),
        "duration": round(float(job.get("duration") or 0.0), 1),
        "subtitles_copied": int(job.get("subtitles_copied") or 0),
        "error": job.get("error"),
        "created_at": job.get("created_at", 0),
        "started_at": job.get("started_at"),
        "finished_at": job.get("finished_at"),
    }


def get_status(include_config: bool = True, include_vault: bool = False) -> Dict[str, Any]:
    ai = ai_info()
    with _LOCK:
        raw_jobs = _load_jobs_unlocked()
        if include_vault:
            jobs = [_public_job(j) for j in reversed(raw_jobs)]
            active_job_id = _ACTIVE_JOB_ID
        else:
            visible = [j for j in raw_jobs if not j.get("vault")]
            jobs = [_public_job(j) for j in reversed(visible)]
            active_job_id = (
                _ACTIVE_JOB_ID
                if any(j.get("id") == _ACTIVE_JOB_ID for j in visible)
                else None
            )
        thermal_paused = _THERMAL_PAUSED
    resp: Dict[str, Any] = {
        "active_job_id": active_job_id,
        "thermal_paused": thermal_paused,
        "battery_temp_c": _current_temp_c(),
        "ffmpeg_available": bool(shutil.which("ffmpeg") and shutil.which("ffprobe")),
        "ai_available": ai["available"],
        "ai_device": ai["device"],
        "online_workers": list_online_workers(),
        "jobs": jobs,
    }
    if include_config:
        resp["config"] = load_config()
    return resp


def _load_previews_unlocked() -> Dict[str, Dict[str, Any]]:
    global _PREVIEWS_LOADED
    if not _PREVIEWS_LOADED:
        _PREVIEWS_LOADED = True
        raw = load_json(UPSCALE_PREVIEWS_FILE, [])
        if isinstance(raw, list):
            for item in raw:
                if isinstance(item, dict) and _SAFE_PREVIEW_ID_RE.match(str(item.get("preview_id") or "")):
                    _PREVIEW_TASKS[item["preview_id"]] = item
        # Also import legacy meta.json completed entries if absent
        if UPSCALE_PREVIEW_DIR.is_dir():
            for d in UPSCALE_PREVIEW_DIR.iterdir():
                if not d.is_dir() or d.name in _PREVIEW_TASKS or not _SAFE_PREVIEW_ID_RE.match(d.name):
                    continue
                mf = d / "meta.json"
                if mf.is_file() and (d / "orig.mp4").is_file() and (d / "up.mp4").is_file():
                    meta = load_json(mf, {})
                    if meta.get("status") == "done":
                        _PREVIEW_TASKS[d.name] = meta
    return _PREVIEW_TASKS


def _save_previews_unlocked() -> None:
    tasks = _load_previews_unlocked()
    ordered = sorted(tasks.values(), key=lambda x: float(x.get("created_at") or 0.0), reverse=True)
    save_json_atomic(UPSCALE_PREVIEWS_FILE, ordered[:30], mode=0o600)


def _cleanup_old_previews() -> None:
    now = time.time()
    removed_ids: List[str] = []
    with _LOCK:
        tasks = _load_previews_unlocked()
        active_ids = [
            pid for pid, t in tasks.items() if t.get("status") in ("queued", "running")
        ]
        finished = sorted(
            [
                (float(t.get("created_at") or 0.0), pid, t)
                for pid, t in tasks.items()
                if t.get("status") not in ("queued", "running")
            ],
            reverse=True,
        )
        kept_finished = 0
        for created, pid, t in finished:
            ttl = _PREVIEW_TTL_SEC if t.get("status") == "done" else 30 * 60
            if (now - created) > ttl or kept_finished >= _MAX_PREVIEWS_KEPT:
                tasks.pop(pid, None)
                removed_ids.append(pid)
            else:
                kept_finished += 1
        if removed_ids:
            _save_previews_unlocked()
        known_ids = set(tasks.keys()) | set(active_ids)

    for pid in removed_ids:
        shutil.rmtree(UPSCALE_PREVIEW_DIR / pid, ignore_errors=True)

    # Remove orphaned directories left behind on disk (e.g. from aborted runs)
    if UPSCALE_PREVIEW_DIR.is_dir():
        for d in UPSCALE_PREVIEW_DIR.iterdir():
            if not d.is_dir():
                continue
            if d.name not in known_ids:
                shutil.rmtree(d, ignore_errors=True)


def clear_vault_previews() -> None:
    to_kill: List[subprocess.Popen] = []
    to_rm: List[str] = []
    with _LOCK:
        for pid, task in list(_PREVIEW_TASKS.items()):
            if task.get("vault"):
                task["cancel_requested"] = True
                proc = _PREVIEW_PROCS.get(pid)
                if proc is not None:
                    to_kill.append(proc)
                if task.get("status") != "running":
                    _PREVIEW_TASKS.pop(pid, None)
                to_rm.append(pid)
    for proc in to_kill:
        try:
            proc.send_signal(signal.SIGTERM)
        except Exception as _exc:
            logger.debug("Ignored exception in %s: %s", __name__, _exc)
    if UPSCALE_PREVIEW_DIR.is_dir():
        for d in UPSCALE_PREVIEW_DIR.iterdir():
            if not d.is_dir():
                continue
            mf = d / "meta.json"
            if mf.is_file():
                meta = load_json(mf, {})
                if meta.get("vault"):
                    to_rm.append(d.name)
    for pid in set(to_rm):
        shutil.rmtree(UPSCALE_PREVIEW_DIR / pid, ignore_errors=True)


def _public_preview_task(t: Dict[str, Any]) -> Dict[str, Any]:
    is_v = bool(t.get("vault", False))
    exec_t = str(t.get("execution_target") or "auto")
    status = t["status"]
    out: Dict[str, Any] = {
        "preview_id": t["preview_id"],
        "source_name": str(t.get("source_name") or Path(str(t.get("source_path") or "")).name),
        "source_path": "" if is_v else str(t.get("source_path") or ""),
        "vault": is_v,
        "vault_rel_path": str(t.get("vault_rel_path") or "") if is_v else "",
        "created_at": t.get("created_at", 0),
        "status": status,
        "execution_target": exec_t,
        "assigned_worker_name": str(t.get("assigned_worker_name") or ""),
        "waiting_worker": status == "queued" and exec_t == "remote",
        "progress_pct": round(float(t.get("progress_pct") or 0.0), 1),
        "fps": round(float(t.get("fps") or 0.0), 1),
        "eta_seconds": t.get("eta_seconds"),
        "clip_seconds": t["clip_seconds"],
        "start_seconds": t["start_seconds"],
        "orig_res": t["orig_res"],
        "dst_res": t["dst_res"],
        "src_size_bytes": t["src_size_bytes"],
        "maxrate_kbps": t["maxrate_kbps"],
        "codec": t["codec"],
        "profile": t["profile"],
        "ai_model": str(t.get("ai_model") or "auto"),
        "target": t["target"],
        "error": t.get("error"),
    }
    if t["status"] == "done":
        out.update(
            {
                "orig_url": f"/api/upscaler/preview/{t['preview_id']}/orig",
                "up_url": f"/api/upscaler/preview/{t['preview_id']}/up",
                "elapsed_seconds": round(float(t.get("elapsed_seconds") or 0.0), 1),
                "clip_orig_bytes": int(t.get("clip_orig_bytes") or 0),
                "clip_up_bytes": int(t.get("clip_up_bytes") or 0),
                "est_output_bytes": int(t.get("est_output_bytes") or 0),
                "est_total_seconds": int(t.get("est_total_seconds") or 0),
            }
        )
    return out


def _run_preview_task(preview_id: str) -> None:
    with _LOCK:
        task = _load_previews_unlocked().get(preview_id)
        if not task or task.get("cancel_requested"):
            if task and task.get("cancel_requested"):
                task["status"] = "cancelled"
                task["eta_seconds"] = None
                _save_previews_unlocked()
            return
        src = Path(task["source_path"])
        is_vault = bool(task.get("vault", False))
        target = str(task["target"])
        profile = str(task["profile"])
        codec = str(task["codec"])
        st = float(task.get("start_seconds") or 0.0)
        clip_sec = float(task.get("clip_seconds") or 5.0)
        task["status"] = "running"
        task["progress_pct"] = 0.0
        task["fps"] = 0.0
        task["error"] = None
        _save_previews_unlocked()

    pdir = UPSCALE_PREVIEW_DIR / preview_id
    pdir.mkdir(parents=True, exist_ok=True)
    orig_out = pdir / "orig.mp4"
    up_out = pdir / "up.mp4"
    err_log = pdir / "ffmpeg.err"

    def _lower_prio() -> None:
        try:
            os.nice(14)
        except Exception as _exc:
            logger.debug("Ignored exception in %s: %s", __name__, _exc)

    def _finish_error(msg: str) -> None:
        # Remove heavy broken media files, but keep entry persisted so user sees the error.
        for f in (orig_out, up_out, pdir / "up_view.mp4", err_log):
            try:
                f.unlink(missing_ok=True)
            except OSError:
                pass
        with _LOCK:
            _PREVIEW_PROCS.pop(preview_id, None)
            t = _load_previews_unlocked().get(preview_id)
            if t:
                t["status"] = "cancelled" if t.get("cancel_requested") else "error"
                t["error"] = None if t.get("cancel_requested") else msg
                t["eta_seconds"] = None
                _save_previews_unlocked()

    is_ai = profile == "ai"
    gpu_acquired = False
    try:
        _check_source_allowed(src, is_vault)
        if not src.is_file():
            _finish_error("Arquivo de vídeo não encontrado.")
            return
        info = probe_video(src)
        dims = compute_target_dims(info["width"], info["height"], target)
        enc = _compute_encode_params(codec, profile, target, info["bitrate_kbps"])
        dur = float(info.get("duration") or 0.0)
        src_fps = float(info.get("fps") or 24.0)
        cfg = load_config()
        threads = int(cfg["threads"])
        if not is_ai:
            with _LOCK:
                if _ACTIVE_JOB_ID is not None:
                    threads = min(2, threads)

        orig_cmd = [
            "ffmpeg",
            "-y",
            "-hide_banner",
            "-loglevel",
            "error",
            "-ss",
            f"{st:.3f}",
            "-i",
            str(src),
            "-t",
            f"{clip_sec:.3f}",
            "-map",
            "0:v:0",
            "-map",
            "0:a:0?",
            "-c:v",
            "libx264",
            "-preset",
            "ultrafast",
            "-crf",
            "20",
            "-pix_fmt",
            "yuv420p",
            "-c:a",
            "aac",
            "-b:a",
            "128k",
            "-ac",
            "2",
            "-movflags",
            "+faststart",
            str(orig_out),
        ]
        res_orig = subprocess.run(
            orig_cmd,
            capture_output=True,
            text=True,
            timeout=90.0,
            check=False,
            preexec_fn=_lower_prio,
        )
        with _LOCK:
            t = _load_previews_unlocked().get(preview_id)
            if not t or t.get("cancel_requested"):
                _finish_error("Cancelado.")
                return

        if res_orig.returncode != 0 or not orig_out.is_file() or orig_out.stat().st_size < 500:
            detail = (res_orig.stderr or "").strip()[-240:]
            _finish_error(f"Falha ao extrair trecho original: {detail or 'erro ffmpeg'}")
            return

        if is_ai:
            _GPU_LOCK.acquire()
            gpu_acquired = True
            with _LOCK:
                t = _load_previews_unlocked().get(preview_id)
                if not t or t.get("cancel_requested"):
                    _finish_error("Cancelado.")
                    return

        env = os.environ.copy()
        if is_ai:
            backend_dir = str(Path(__file__).resolve().parent.parent)
            env["PYTHONPATH"] = backend_dir + (
                ":" + env["PYTHONPATH"] if env.get("PYTHONPATH") else ""
            )
            local_ai_model = resolve_ai_model(str(task.get("ai_model") or "auto"), "video", on_remote_worker=False)
            up_cmd = _build_ai_worker_cmd(
                src,
                up_out,
                info["width"],
                info["height"],
                dims["dst_w"],
                dims["dst_h"],
                src_fps,
                dur,
                codec,
                enc["crf"],
                enc["maxrate_kbps"],
                threads,
                info["audio_codec"],
                start_sec=st,
                clip_sec=clip_sec,
                ai_model=local_ai_model,
            )
        else:
            up_cmd = _build_ffmpeg_dsp_cmd(
                src,
                up_out,
                dims["dst_w"],
                dims["dst_h"],
                profile,
                codec,
                enc["crf"],
                enc["maxrate_kbps"],
                threads,
                info["audio_codec"],
                start_sec=st,
                clip_sec=clip_sec,
            )

        last_ai_error = ""
        t0 = time.monotonic()
        with open(err_log, "wb") as err_fh:
            proc = subprocess.Popen(
                up_cmd,
                stdout=subprocess.PIPE,
                stderr=err_fh,
                text=True,
                bufsize=1,
                env=env,
                preexec_fn=_lower_prio,
            )
            with _LOCK:
                _PREVIEW_PROCS[preview_id] = proc
                if (_load_previews_unlocked().get(preview_id) or {}).get("cancel_requested"):
                    try:
                        proc.send_signal(signal.SIGTERM)
                    except Exception as _exc:
                        logger.debug("Ignored exception in %s: %s", __name__, _exc)

            assert proc.stdout is not None
            for raw_line in proc.stdout:
                line = raw_line.strip()
                if not line:
                    continue
                if is_ai and line.startswith("ERROR "):
                    last_ai_error = line[6:].strip()
                    continue
                with _LOCK:
                    t = _load_previews_unlocked().get(preview_id)
                    if not t or t.get("cancel_requested"):
                        try:
                            proc.send_signal(signal.SIGTERM)
                        except Exception as _exc:
                            logger.debug("Ignored exception in %s: %s", __name__, _exc)
                        break
                    if is_ai and line.startswith("PROGRESS "):
                        parts = line.split()
                        if len(parts) >= 4:
                            try:
                                done_f = int(parts[1])
                                total_f = max(1, int(parts[2]))
                                cur_fps = float(parts[3])
                                t["progress_pct"] = min(99.0, (done_f / total_f) * 100.0)
                                t["fps"] = cur_fps
                                t["eta_seconds"] = (
                                    int((total_f - done_f) / cur_fps)
                                    if cur_fps > 0 and total_f > done_f
                                    else None
                                )
                            except ValueError:
                                pass
                    elif "=" in line:
                        key, val = line.split("=", 1)
                        if key == "out_time_us" and clip_sec > 0:
                            try:
                                cur_s = max(0.0, int(val) / 1_000_000.0)
                                pct = min(99.0, (cur_s / clip_sec) * 100.0)
                                elapsed_now = max(0.1, time.monotonic() - t0)
                                t["progress_pct"] = pct
                                if cur_s > 0.05:
                                    t["eta_seconds"] = max(
                                        0, int(elapsed_now * (clip_sec - cur_s) / cur_s)
                                    )
                            except ValueError:
                                pass
                        elif key == "fps":
                            try:
                                t["fps"] = float(val)
                            except ValueError:
                                pass

            try:
                rc = proc.wait(timeout=8.0)
            except subprocess.TimeoutExpired:
                proc.kill()
                rc = proc.wait(timeout=4.0)
        elapsed = max(0.1, time.monotonic() - t0)

        err_detail = last_ai_error
        if not err_detail and err_log.is_file():
            try:
                err_detail = err_log.read_text(encoding="utf-8", errors="ignore").strip()[-280:]
            except OSError:
                err_detail = ""
        try:
            err_log.unlink(missing_ok=True)
        except OSError:
            pass

        with _LOCK:
            _PREVIEW_PROCS.pop(preview_id, None)
            t = _load_previews_unlocked().get(preview_id)
            if not t or t.get("cancel_requested"):
                shutil.rmtree(pdir, ignore_errors=True)
                if t:
                    t["status"] = "cancelled"
                    t["eta_seconds"] = None
                    _save_previews_unlocked()
                return

        if rc != 0 or not up_out.is_file() or up_out.stat().st_size < 500:
            _finish_error(err_detail or f"Falha ao processar prévia (código {rc}).")
            return

        clip_orig_bytes = orig_out.stat().st_size
        clip_up_bytes = up_out.stat().st_size
        ratio = (dur / clip_sec) if (dur > 0 and clip_sec > 0) else 1.0
        est_output_bytes = int(clip_up_bytes * ratio)
        est_total_seconds = int(elapsed * ratio)

        # Generate a visually lossless H.264 mirror for HEVC previews so every browser
        # (desktop & mobile) plays the comparison cleanly without silent decode fallback.
        if codec == "hevc":
            up_view = pdir / "up_view.mp4"
            try:
                subprocess.run(
                    [
                        "ffmpeg",
                        "-y",
                        "-hide_banner",
                        "-loglevel",
                        "error",
                        "-i",
                        str(up_out),
                        "-map",
                        "0:v:0",
                        "-an",
                        "-c:v",
                        "libx264",
                        "-preset",
                        "ultrafast",
                        "-crf",
                        "16",
                        "-pix_fmt",
                        "yuv420p",
                        "-movflags",
                        "+faststart",
                        str(up_view),
                    ],
                    timeout=60.0,
                    check=False,
                    preexec_fn=_lower_prio,
                )
            except Exception as _exc:
                logger.debug("Ignored exception in %s: %s", __name__, _exc)

        with _LOCK:
            t = _load_previews_unlocked().get(preview_id)
            if t:
                t.update(
                    {
                        "status": "done",
                        "progress_pct": 100.0,
                        "eta_seconds": 0,
                        "elapsed_seconds": elapsed,
                        "clip_orig_bytes": clip_orig_bytes,
                        "clip_up_bytes": clip_up_bytes,
                        "est_output_bytes": est_output_bytes,
                        "est_total_seconds": est_total_seconds,
                        "error": None,
                    }
                )
                persisted = {
                    **_public_preview_task(t),
                    "source_path": t["source_path"],
                    "vault_rel_path": t.get("vault_rel_path", ""),
                }
                save_json_atomic(pdir / "meta.json", persisted, mode=0o600)
                _save_previews_unlocked()
    except HTTPException as exc:
        _finish_error(str(exc.detail))
    except Exception as exc:
        _finish_error(f"Erro ao gerar prévia: {exc}")
    finally:
        if gpu_acquired:
            _GPU_LOCK.release()


def _generate_preview_view_mirror(pdir: Path, up_out: Path) -> None:
    up_view = pdir / "up_view.mp4"
    try:
        def _lp() -> None:
            try:
                os.nice(14)
            except Exception as _exc:
                logger.debug("Ignored exception in %s: %s", __name__, _exc)
        subprocess.run(
            [
                "ffmpeg", "-y", "-hide_banner", "-loglevel", "error",
                "-i", str(up_out), "-map", "0:v:0", "-an",
                "-c:v", "libx264", "-preset", "ultrafast", "-crf", "16",
                "-pix_fmt", "yuv420p", "-movflags", "+faststart", str(up_view),
            ],
            timeout=120.0,
            check=False,
            preexec_fn=_lp,
        )
    except Exception as _exc:
        logger.debug("Ignored exception in %s: %s", __name__, _exc)


def _prepare_preview_orig_clip(task: Dict[str, Any]) -> Path:
    pid = str(task["preview_id"])
    src = Path(str(task["source_path"]))
    is_v = bool(task.get("vault", False))
    _check_source_allowed(src, is_v)
    if not src.is_file():
        raise HTTPException(status_code=404, detail="Vídeo de origem não encontrado.")
    pdir = UPSCALE_PREVIEW_DIR / pid
    pdir.mkdir(parents=True, exist_ok=True)
    try:
        os.chmod(pdir, 0o700)
    except OSError:
        pass
    orig_out = pdir / "orig.mp4"
    if orig_out.is_file() and orig_out.stat().st_size > 1024:
        return orig_out
    st = float(task.get("start_seconds") or 0.0)
    clip_sec = float(task.get("clip_seconds") or 5.0)
    tmp_orig = pdir / ".orig.tmp.mp4"
    cmd = [
        "ffmpeg", "-y", "-hide_banner", "-loglevel", "error",
        "-ss", f"{st:.3f}", "-i", str(src), "-t", f"{clip_sec:.3f}",
        "-map", "0:v:0", "-an",
        "-c:v", "libx264", "-preset", "veryfast", "-crf", "18",
        "-pix_fmt", "yuv420p", "-movflags", "+faststart", str(tmp_orig),
    ]
    res = subprocess.run(cmd, capture_output=True, text=True, timeout=90.0, check=False)
    if res.returncode != 0 or not tmp_orig.is_file() or tmp_orig.stat().st_size < 500:
        tmp_orig.unlink(missing_ok=True)
        detail = (res.stderr or "").strip()[-240:] or f"código {res.returncode}"
        raise RuntimeError(f"Falha ao recortar clipe original da prévia: {detail}")
    os.replace(str(tmp_orig), str(orig_out))
    return orig_out


def _requeue_stale_remote_previews() -> None:
    now = time.time()
    changed = False
    with _LOCK:
        for t in _load_previews_unlocked().values():
            if t.get("status") != "running" or not t.get("assigned_worker_id"):
                continue
            hb = float(t.get("worker_heartbeat_at") or t.get("started_at") or now)
            if (now - hb) > _REMOTE_HEARTBEAT_TIMEOUT:
                wid = str(t.get("assigned_worker_id") or "")
                _clear_worker_busy_unlocked(wid, f"preview:{t['preview_id']}")
                retries = int(t.get("remote_retries") or 0) + 1
                t["remote_retries"] = retries
                t["assigned_worker_id"] = None
                t["assigned_worker_name"] = ""
                t["worker_heartbeat_at"] = None
                if retries <= 2:
                    t["status"] = "queued"
                    t["progress_pct"] = 0.0
                    t["fps"] = 0.0
                    t["error"] = "Worker desconectou — prévia reenfileirada."
                else:
                    t["status"] = "error"
                    t["error"] = "Worker externo perdeu conexão repetidamente na prévia."
                changed = True
        if changed:
            _save_previews_unlocked()


def _preview_worker_loop() -> None:
    while True:
        _requeue_stale_remote_previews()
        next_id: Optional[str] = None
        now = time.time()
        local_ai_ok = ai_info()["available"]
        with _LOCK:
            tasks = _load_previews_unlocked()
            queued = sorted(
                [t for t in tasks.values() if t.get("status") == "queued" and not t.get("cancel_requested")],
                key=lambda x: float(x.get("created_at") or 0.0),
            )
            for t in queued:
                exec_t = str(t.get("execution_target") or "auto")
                if exec_t == "remote":
                    continue
                prof = str(t.get("profile") or "cinema")
                is_v = bool(t.get("vault", False))
                if exec_t == "auto":
                    if prof == "ai" and not local_ai_ok:
                        continue
                    compat_w = _best_online_worker(require_ai=(prof == "ai"), is_vault=is_v)
                    if compat_w is not None and (now - float(t.get("created_at") or 0.0)) < _AUTO_REMOTE_GRACE_SEC:
                        continue
                next_id = t["preview_id"]
                break
        if next_id is None:
            _PREVIEW_WAKE.wait(timeout=4.0)
            _PREVIEW_WAKE.clear()
            continue
        _run_preview_task(next_id)


def start_preview(
    source_path: Path,
    target: str = "1080p",
    profile: str = "cinema",
    codec: str = "h264",
    start_sec: Optional[float] = None,
    clip_seconds: Optional[float] = None,
    is_vault: bool = False,
    vault_rel_path: str = "",
    execution_target: str = "auto",
    ai_model: str = "auto",
) -> Dict[str, Any]:
    if not shutil.which("ffmpeg") or not shutil.which("ffprobe"):
        raise HTTPException(status_code=500, detail="ffmpeg/ffprobe não está instalado no servidor.")
    src = source_path.resolve()
    _check_source_allowed(src, is_vault)
    if not src.is_file():
        raise HTTPException(status_code=404, detail="Vídeo não encontrado.")
    if src.suffix.lower() not in VIDEO_EXTENSIONS:
        raise HTTPException(status_code=400, detail="Formato de arquivo não suportado.")

    target = (target or "1080p").lower()
    profile = (profile or "cinema").lower()
    codec = (codec or "h264").lower()
    execution_target = (execution_target or "auto").lower()
    if execution_target not in ("auto", "local", "remote"):
        raise HTTPException(status_code=400, detail="Destino de processamento inválido.")

    info = probe_video(src)
    dims = compute_target_dims(info["width"], info["height"], target)
    base_reason = _combo_block_reason(info, dims, target, profile, codec, check_local_ai=False)
    if base_reason:
        raise HTTPException(status_code=400, detail=base_reason)
    if profile == "ai":
        local_ai = ai_info()["available"]
        remote_ai = _best_online_worker(require_ai=True, is_vault=is_vault) is not None
        if execution_target == "local" and not local_ai:
            raise HTTPException(status_code=400, detail="IA Neural não está instalada neste servidor.")
        if execution_target == "auto" and not local_ai and not remote_ai:
            raise HTTPException(
                status_code=400,
                detail="IA Neural indisponível aqui e nenhum Worker PC com IA está online.",
            )

    dur = float(info["duration"] or 0.0)
    if clip_seconds is not None:
        want = max(0.5, min(15.0, float(clip_seconds)))
        clip_sec = min(want, dur) if dur > 0.3 else want
    else:
        clip_sec = _choose_preview_clip_seconds(info, profile)
    if start_sec is None:
        st = max(0.0, (dur * 0.25) if dur > clip_sec + 1.0 else 0.0)
    else:
        st = max(0.0, min(float(start_sec), max(0.0, dur - clip_sec)))
    clip_sec_r = round(clip_sec, 1)
    st_r = round(st, 1)

    ai_model = (ai_model or "auto").strip().lower()
    # Deduplicate if identical preview (same segment & model) is already queued or running
    with _LOCK:
        for existing in _load_previews_unlocked().values():
            if (
                existing.get("source_path") == str(src)
                and existing.get("target") == target
                and existing.get("profile") == profile
                and existing.get("codec") == codec
                and str(existing.get("ai_model") or "auto") == ai_model
                and str(existing.get("execution_target") or "auto") == execution_target
                and abs(float(existing.get("clip_seconds") or 0.0) - clip_sec_r) < 0.15
                and abs(float(existing.get("start_seconds") or 0.0) - st_r) < 0.5
                and existing.get("status") in ("queued", "running")
            ):
                return _public_preview_task(existing)

    enc = _compute_encode_params(codec, profile, target, info["bitrate_kbps"])
    cfg = load_config()
    threads = int(cfg["threads"])
    est_prev_sec = _estimate_seconds(info, dims, profile, codec, threads, duration_override=clip_sec)

    UPSCALE_PREVIEW_DIR.mkdir(parents=True, exist_ok=True)
    _cleanup_old_previews()
    preview_id = uuid.uuid4().hex[:12]
    pdir = UPSCALE_PREVIEW_DIR / preview_id
    pdir.mkdir(parents=True, exist_ok=True)
    created_at = time.time()
    meta = {
        "preview_id": preview_id,
        "source_path": str(src),
        "source_name": src.name,
        "vault": bool(is_vault),
        "vault_rel_path": vault_rel_path if is_vault else "",
        "created_at": created_at,
    }
    save_json_atomic(pdir / "meta.json", meta, mode=0o600)

    task: Dict[str, Any] = {
        "preview_id": preview_id,
        "source_path": str(src),
        "source_name": src.name,
        "vault": bool(is_vault),
        "vault_rel_path": vault_rel_path if is_vault else "",
        "created_at": created_at,
        "status": "queued",
        "execution_target": execution_target,
        "assigned_worker_id": None,
        "assigned_worker_name": "",
        "worker_heartbeat_at": None,
        "remote_retries": 0,
        "progress_pct": 0.0,
        "fps": 0.0,
        "eta_seconds": est_prev_sec,
        "clip_seconds": round(clip_sec, 1),
        "start_seconds": round(st, 1),
        "src_w": int(info["width"]),
        "src_h": int(info["height"]),
        "dst_w": int(dims["dst_w"]),
        "dst_h": int(dims["dst_h"]),
        "src_fps": float(info["fps"]),
        "duration": round(dur, 2),
        "crf": int(enc["crf"]),
        "orig_res": f"{info['width']}×{info['height']}",
        "dst_res": f"{dims['dst_w']}×{dims['dst_h']}",
        "src_size_bytes": info["file_size"],
        "maxrate_kbps": enc["maxrate_kbps"],
        "codec": codec,
        "profile": profile,
        "ai_model": ai_model,
        "target": target,
        "cancel_requested": False,
        "error": None,
    }
    with _LOCK:
        _load_previews_unlocked()[preview_id] = task
        _save_previews_unlocked()
        snapshot = _public_preview_task(task)
    _PREVIEW_WAKE.set()
    return snapshot


def get_preview_meta(preview_id: str) -> Dict[str, Any]:
    if not _SAFE_PREVIEW_ID_RE.match(preview_id or ""):
        raise HTTPException(status_code=400, detail="Prévia inválida.")
    with _LOCK:
        task = _load_previews_unlocked().get(preview_id)
        if task:
            return {
                "source_path": task["source_path"],
                "vault": bool(task.get("vault")),
                "vault_rel_path": task.get("vault_rel_path", ""),
            }
    meta_file = (UPSCALE_PREVIEW_DIR / preview_id / "meta.json").resolve()
    try:
        meta_file.relative_to(UPSCALE_PREVIEW_DIR)
    except ValueError:
        raise HTTPException(status_code=403, detail="Acesso bloqueado.")
    if not meta_file.is_file():
        raise HTTPException(status_code=404, detail="Prévia expirada ou não encontrada.")
    return load_json(meta_file, {})


def get_preview_status(preview_id: str) -> Dict[str, Any]:
    if not _SAFE_PREVIEW_ID_RE.match(preview_id or ""):
        raise HTTPException(status_code=400, detail="Prévia inválida.")
    with _LOCK:
        task = _load_previews_unlocked().get(preview_id)
        if task:
            return _public_preview_task(task)
    raise HTTPException(status_code=404, detail="Prévia expirada ou não encontrada.")


def list_previews(
    include_vault: bool = False,
    only_vault: bool = False,
    source_path: Optional[str] = None,
) -> List[Dict[str, Any]]:
    _cleanup_old_previews()
    result: List[Dict[str, Any]] = []
    norm_src = str(Path(source_path).resolve()) if source_path else None
    with _LOCK:
        for task in _load_previews_unlocked().values():
            if task.get("status") not in ("queued", "running", "done", "error"):
                continue
            is_v = bool(task.get("vault", False))
            if only_vault and not is_v:
                continue
            if is_v and not include_vault:
                continue
            if norm_src and str(task.get("source_path") or "") != norm_src:
                continue
            pub = _public_preview_task(task)
            if not is_v:
                pub["source_path"] = str(task.get("source_path") or "")
            result.append(pub)
    result.sort(key=lambda x: float(x.get("created_at") or 0), reverse=True)
    return result


def delete_preview(preview_id: str) -> Dict[str, Any]:
    if not _SAFE_PREVIEW_ID_RE.match(preview_id or ""):
        raise HTTPException(status_code=400, detail="Prévia inválida.")
    proc: Optional[subprocess.Popen] = None
    with _LOCK:
        task = _load_previews_unlocked().pop(preview_id, None)
        if task:
            task["cancel_requested"] = True
            proc = _PREVIEW_PROCS.pop(preview_id, None)
            _save_previews_unlocked()
    if proc is not None:
        try:
            proc.send_signal(signal.SIGTERM)
        except Exception as _exc:
            logger.debug("Ignored exception in %s: %s", __name__, _exc)
    pdir = (UPSCALE_PREVIEW_DIR / preview_id).resolve()
    try:
        pdir.relative_to(UPSCALE_PREVIEW_DIR)
        shutil.rmtree(pdir, ignore_errors=True)
    except ValueError:
        raise HTTPException(status_code=403, detail="Acesso bloqueado.")
    return {"deleted": True, "preview_id": preview_id}


def save_preview_as_video(preview_id: str, output_mode: str = "alongside") -> Dict[str, Any]:
    if not _SAFE_PREVIEW_ID_RE.match(preview_id or ""):
        raise HTTPException(status_code=400, detail="Prévia inválida.")
    with _LOCK:
        task = _load_previews_unlocked().get(preview_id)
        if not task:
            raise HTTPException(status_code=404, detail="Prévia não encontrada.")
        if task.get("status") != "done":
            raise HTTPException(status_code=409, detail="Esta prévia ainda não está concluída.")
        snap = dict(task)

    pdir = (UPSCALE_PREVIEW_DIR / preview_id).resolve()
    try:
        pdir.relative_to(UPSCALE_PREVIEW_DIR)
    except ValueError:
        raise HTTPException(status_code=403, detail="Acesso bloqueado.")
    up_out = pdir / "up.mp4"
    if not up_out.is_file() or up_out.stat().st_size < 500:
        raise HTTPException(status_code=404, detail="Arquivo da prévia não encontrado.")

    src = Path(str(snap.get("source_path") or "")).resolve()
    is_vault = bool(snap.get("vault", False))
    _check_source_allowed(src, is_vault)

    mode = "subfolder" if (output_mode or "").strip().lower() == "subfolder" else "alongside"
    dst_dir = (src.parent / "Upscaled") if mode == "subfolder" else src.parent
    dst_dir.mkdir(parents=True, exist_ok=True)

    st = max(0.0, float(snap.get("start_seconds") or 0.0))
    clip_sec = max(0.1, float(snap.get("clip_seconds") or 5.0))
    end_s = st + clip_sec
    m1, s1 = divmod(int(round(st)), 60)
    m2, s2 = divmod(int(round(end_s)), 60)
    time_tag = f"{m1}m{s1:02d}s-{m2}m{s2:02d}s"
    tag = str(TARGET_SPECS.get(str(snap.get("target") or "1080p"), {}).get("tag") or "[HD+]")

    base_name = f"{src.stem} {tag} Trecho {time_tag}"
    dst = dst_dir / f"{base_name}.mp4"
    idx = 2
    while dst.exists():
        dst = dst_dir / f"{base_name} ({idx}).mp4"
        idx += 1

    tmp_out = dst_dir / f".{dst.stem}.save.tmp.{uuid.uuid4().hex[:6]}.mp4"
    try:
        copied = False
        if src.is_file() and shutil.which("ffmpeg"):
            cmd = [
                "ffmpeg", "-y", "-hide_banner", "-loglevel", "error",
                "-i", str(up_out),
                "-ss", f"{st:.3f}", "-t", f"{clip_sec:.3f}", "-i", str(src),
                "-map", "0:v:0", "-map", "1:a:0?",
                "-c:v", "copy",
                "-c:a", "aac", "-b:a", "192k", "-ac", "2",
                "-shortest", "-movflags", "+faststart",
                str(tmp_out),
            ]
            try:
                res = subprocess.run(cmd, capture_output=True, text=True, timeout=45.0, check=False)
                if res.returncode == 0 and tmp_out.is_file() and tmp_out.stat().st_size >= 500:
                    copied = True
            except Exception:
                copied = False
        if not copied:
            tmp_out.unlink(missing_ok=True)
            shutil.copy2(str(up_out), str(tmp_out))
        os.replace(str(tmp_out), str(dst))
    except Exception as exc:
        try:
            tmp_out.unlink(missing_ok=True)
        except OSError:
            pass
        raise HTTPException(status_code=500, detail=f"Falha ao salvar prévia como vídeo: {exc}") from exc

    return {
        "ok": True,
        "output_name": dst.name,
        "output_path": "" if is_vault else str(dst),
        "size_bytes": int(dst.stat().st_size),
        "orig_res": str(snap.get("orig_res") or ""),
        "dst_res": str(snap.get("dst_res") or ""),
    }


def cancel_preview(preview_id: str) -> Dict[str, Any]:
    if not _SAFE_PREVIEW_ID_RE.match(preview_id or ""):
        raise HTTPException(status_code=400, detail="Prévia inválida.")
    proc: Optional[subprocess.Popen] = None
    with _LOCK:
        task = _load_previews_unlocked().get(preview_id)
        if not task:
            raise HTTPException(status_code=404, detail="Prévia não encontrada.")
        task["cancel_requested"] = True
        if task.get("status") == "queued":
            task["status"] = "cancelled"
            task["eta_seconds"] = None
            _save_previews_unlocked()
            return _public_preview_task(task)
        if task.get("status") == "running":
            proc = _PREVIEW_PROCS.get(preview_id)
        else:
            return _public_preview_task(task)
    if proc is not None:
        try:
            proc.send_signal(signal.SIGTERM)
        except Exception as _exc:
            logger.debug("Ignored exception in %s: %s", __name__, _exc)
    return get_preview_status(preview_id)


def get_preview_meta_and_file(preview_id: str, side: str) -> Tuple[Dict[str, Any], Path]:
    if not _SAFE_PREVIEW_ID_RE.match(preview_id or "") or side not in ("orig", "up"):
        raise HTTPException(status_code=400, detail="Prévia inválida.")
    pdir = (UPSCALE_PREVIEW_DIR / preview_id).resolve()
    try:
        pdir.relative_to(UPSCALE_PREVIEW_DIR)
    except ValueError:
        raise HTTPException(status_code=403, detail="Acesso bloqueado.")
    meta_file = pdir / "meta.json"
    vid_file = pdir / f"{side}.mp4"
    if side == "up" and (pdir / "up_view.mp4").is_file():
        vid_file = pdir / "up_view.mp4"
    if not meta_file.is_file() or not vid_file.is_file():
        raise HTTPException(status_code=404, detail="Prévia expirada ou não encontrada.")
    meta = load_json(meta_file, {})
    return meta, vid_file


def _merge_upscaled_segment(
    src: Path,
    seg_up: Path,
    dst_tmp: Path,
    seg_start: float,
    seg_end: float,
    dur: float,
    dst_w: int,
    dst_h: int,
    codec: str,
    crf: int,
    maxrate_kbps: int,
    threads: int,
    audio_codec: str,
) -> None:
    parts: List[str] = []
    inputs: List[str] = []
    if seg_start > 0.05:
        parts.append(
            f"[0:v]trim=0:{seg_start:.3f},setpts=PTS-STARTPTS,"
            f"scale={dst_w}:{dst_h}:flags=bilinear,format=yuv420p[v0]"
        )
        inputs.append("[v0]")
    parts.append(
        f"[1:v]setpts=PTS-STARTPTS,"
        f"scale={dst_w}:{dst_h}:flags=lanczos,format=yuv420p[v1]"
    )
    inputs.append("[v1]")
    if seg_end < dur - 0.05:
        parts.append(
            f"[0:v]trim={seg_end:.3f},setpts=PTS-STARTPTS,"
            f"scale={dst_w}:{dst_h}:flags=bilinear,format=yuv420p[v2]"
        )
        inputs.append("[v2]")
    filter_complex = ";".join(parts) + f";{''.join(inputs)}concat=n={len(inputs)}:v=1:a=0[vout]"

    cmd = [
        "ffmpeg", "-y", "-hide_banner", "-loglevel", "error",
        "-i", str(src),
        "-i", str(seg_up),
        "-filter_complex", filter_complex,
        "-map", "[vout]",
        "-map", "0:a:0?",
    ]
    if codec == "hevc":
        cmd += [
            "-c:v", "libx265", "-preset", "superfast", "-crf", str(crf),
            "-tag:v", "hvc1",
            "-x265-params", f"log-level=error:pools={threads}:vbv-maxrate={maxrate_kbps}:vbv-bufsize={maxrate_kbps * 2}",
        ]
    else:
        cmd += [
            "-c:v", "libx264", "-preset", "superfast", "-crf", str(crf),
            "-maxrate", f"{maxrate_kbps}k", "-bufsize", f"{maxrate_kbps * 2}k",
            "-threads", str(threads),
        ]
    if audio_codec.lower() == "aac":
        cmd += ["-c:a", "copy"]
    else:
        cmd += ["-c:a", "aac", "-b:a", "192k", "-ac", "2"]
    cmd += ["-movflags", "+faststart", str(dst_tmp)]

    res = subprocess.run(cmd, capture_output=True, text=True, timeout=600.0, check=False)
    if res.returncode != 0 or not dst_tmp.is_file() or dst_tmp.stat().st_size < 1024:
        dst_tmp.unlink(missing_ok=True)
        detail = (res.stderr or "").strip()[-280:]
        raise RuntimeError(f"Falha ao mesclar trecho no vídeo: {detail or f'código {res.returncode}'}")


def _extract_segment_input(src: Path, seg_start: float, seg_end: float, dst_clip: Path) -> Path:
    dst_clip.parent.mkdir(parents=True, exist_ok=True)
    clip_dur = max(0.5, seg_end - seg_start)
    cmd = [
        "ffmpeg", "-y", "-hide_banner", "-loglevel", "error",
        "-ss", f"{seg_start:.3f}", "-i", str(src), "-t", f"{clip_dur:.3f}",
        "-map", "0:v:0", "-an",
        "-c:v", "libx264", "-preset", "veryfast", "-crf", "16",
        "-pix_fmt", "yuv420p", "-movflags", "+faststart", str(dst_clip),
    ]
    res = subprocess.run(cmd, capture_output=True, text=True, timeout=120.0, check=False)
    if res.returncode != 0 or not dst_clip.is_file() or dst_clip.stat().st_size < 500:
        dst_clip.unlink(missing_ok=True)
        detail = (res.stderr or "").strip()[-240:]
        raise RuntimeError(f"Falha ao extrair trecho A→B: {detail or f'código {res.returncode}'}")
    return dst_clip


def enqueue_job(
    source_path: Path,
    target: str = "1080p",
    profile: str = "cinema",
    codec: str = "h264",
    output_mode: str = "alongside",
    origin: str = "manual",
    is_vault: bool = False,
    vault_rel_path: str = "",
    execution_target: str = "auto",
    ai_model: str = "auto",
    segment_start: Optional[float] = None,
    segment_end: Optional[float] = None,
    segment_mode: str = "merged",
) -> Dict[str, Any]:
    if not shutil.which("ffmpeg") or not shutil.which("ffprobe"):
        raise HTTPException(status_code=500, detail="ffmpeg/ffprobe não está instalado no servidor.")

    src = source_path.resolve()
    _check_source_allowed(src, is_vault)
    if not src.exists() or not src.is_file():
        raise HTTPException(status_code=404, detail="Vídeo não encontrado.")
    if src.suffix.lower() not in VIDEO_EXTENSIONS:
        raise HTTPException(status_code=400, detail="Formato de arquivo não suportado para upscaling.")

    target = (target or "1080p").lower()
    profile = (profile or "cinema").lower()
    codec = (codec or "h264").lower()
    output_mode = (output_mode or "alongside").lower()
    execution_target = (execution_target or "auto").lower()
    ai_model = (ai_model or "auto").strip().lower()
    segment_mode = "clip" if (segment_mode or "merged").strip().lower() == "clip" else "merged"
    if output_mode not in ("alongside", "subfolder"):
        raise HTTPException(status_code=400, detail="Destino inválido (use alongside ou subfolder).")
    if execution_target not in ("auto", "local", "remote"):
        raise HTTPException(status_code=400, detail="Destino de processamento inválido.")

    info = probe_video(src)
    dur_total = float(info["duration"] or 0.0)
    seg_s: Optional[float] = None
    seg_e: Optional[float] = None
    if segment_start is not None or segment_end is not None:
        if segment_start is None or segment_end is None:
            raise HTTPException(status_code=400, detail="Informe início (A) e fim (B) do trecho.")
        seg_s = max(0.0, min(float(segment_start), dur_total if dur_total > 0 else float(segment_start)))
        seg_e = max(0.0, min(float(segment_end), dur_total if dur_total > 0 else float(segment_end)))
        if seg_e - seg_s < 0.5:
            raise HTTPException(status_code=400, detail="O trecho A→B deve ter pelo menos 0.5 segundo.")

    dims = compute_target_dims(info["width"], info["height"], target)
    base_reason = _combo_block_reason(info, dims, target, profile, codec, check_local_ai=False)
    if base_reason:
        raise HTTPException(status_code=400, detail=base_reason)
    if profile == "ai":
        local_ai = ai_info()["available"]
        remote_ai = _best_online_worker(require_ai=True, is_vault=is_vault) is not None
        if execution_target == "local" and not local_ai:
            raise HTTPException(status_code=400, detail="IA Neural não está instalada neste servidor.")
        if execution_target == "auto" and not local_ai and not remote_ai:
            raise HTTPException(
                status_code=400,
                detail="IA Neural indisponível aqui e nenhum Worker PC com IA está online.",
            )
    enc = _compute_encode_params(codec, profile, target, info["bitrate_kbps"])

    if seg_s is not None and seg_e is not None:
        dest_dir = (src.parent / "Upscaled") if output_mode == "subfolder" else src.parent
        dest_dir.mkdir(parents=True, exist_ok=True)
        m1, s1 = divmod(int(round(seg_s)), 60)
        m2, s2 = divmod(int(round(seg_e)), 60)
        t_tag = f"{m1}m{s1:02d}s-{m2}m{s2:02d}s"
        res_tag = str(TARGET_SPECS.get(target, {}).get("tag") or "[HD+]").strip("[]")
        suffix = "Mesclado" if segment_mode == "merged" else "Trecho"
        base_name = f"{src.stem} [{res_tag} Trecho {t_tag} {suffix}]" if segment_mode == "merged" else f"{src.stem} [{res_tag} {suffix} {t_tag}]"
        output_path = dest_dir / f"{base_name}.mp4"
        idx = 2
        while output_path.exists():
            output_path = dest_dir / f"{base_name} ({idx}).mp4"
            idx += 1
        tmp_path = dest_dir / f".{output_path.stem}{_TEMP_MARKER}{uuid.uuid4().hex[:6]}.mp4"
    else:
        output_path, tmp_path = _build_output_paths(
            src, target, output_mode, allow_suffix=(origin == "manual")
        )

    with _LOCK:
        jobs = _load_jobs_unlocked()
        if seg_s is None:
            for j in jobs:
                if (
                    j.get("source_path") == str(src)
                    and j.get("target") == target
                    and j.get("segment_start") is None
                    and j.get("status") in ("queued", "running")
                ):
                    raise HTTPException(
                        status_code=409,
                        detail="Este vídeo já está na fila ou sendo processado para essa resolução.",
                    )

        job: Dict[str, Any] = {
            "id": uuid.uuid4().hex[:12],
            "source_path": str(src),
            "source_name": src.name,
            "output_path": str(output_path),
            "output_name": output_path.name,
            "tmp_path": str(tmp_path),
            "target": target,
            "profile": profile,
            "ai_model": ai_model,
            "segment_start": round(seg_s, 2) if seg_s is not None else None,
            "segment_end": round(seg_e, 2) if seg_e is not None else None,
            "segment_mode": segment_mode if seg_s is not None else "",
            "codec": codec,
            "crf": enc["crf"],
            "maxrate_kbps": enc["maxrate_kbps"],
            "output_mode": output_mode,
            "execution_target": execution_target,
            "assigned_worker_id": None,
            "assigned_worker_name": "",
            "worker_heartbeat_at": None,
            "remote_retries": 0,
            "origin": origin,
            "vault": bool(is_vault),
            "vault_rel_path": vault_rel_path if is_vault else "",
            "status": "queued",
            "progress_pct": 0.0,
            "fps": 0.0,
            "speed": "",
            "eta_seconds": None,
            "src_w": info["width"],
            "src_h": info["height"],
            "dst_w": dims["dst_w"],
            "dst_h": dims["dst_h"],
            "src_res": f"{info['width']}×{info['height']}",
            "dst_res": f"{dims['dst_w']}×{dims['dst_h']}",
            "src_fps": info["fps"],
            "duration": info["duration"],
            "audio_codec": info["audio_codec"],
            "subtitles_copied": 0,
            "cancel_requested": False,
            "error": None,
            "created_at": time.time(),
            "started_at": None,
            "finished_at": None,
        }
        jobs.append(job)
        _save_jobs_unlocked()
        _WAKE_EVENT.set()
        return _public_job(job)


def get_job(job_id: str) -> Optional[Dict[str, Any]]:
    with _LOCK:
        for j in _load_jobs_unlocked():
            if j.get("id") == job_id:
                return dict(j)
    return None


def cancel_job(job_id: str) -> Dict[str, Any]:
    proc_to_kill: Optional[subprocess.Popen] = None
    with _LOCK:
        for j in _load_jobs_unlocked():
            if j.get("id") != job_id:
                continue
            status = j.get("status")
            if status == "queued":
                j["status"] = "cancelled"
                j["finished_at"] = time.time()
                j["eta_seconds"] = None
                _save_jobs_unlocked()
                return _public_job(j)
            if status == "running":
                j["cancel_requested"] = True
                if _ACTIVE_JOB_ID == job_id and _ACTIVE_PROC is not None:
                    proc_to_kill = _ACTIVE_PROC
                _save_jobs_unlocked()
                result = _public_job(j)
                break
            raise HTTPException(status_code=400, detail="Esta tarefa já foi finalizada.")
        else:
            raise HTTPException(status_code=404, detail="Tarefa não encontrada.")

    if proc_to_kill is not None:
        try:
            proc_to_kill.send_signal(signal.SIGTERM)
        except Exception as _exc:
            logger.debug("Ignored exception in %s: %s", __name__, _exc)
    return result


def delete_job(job_id: str) -> Dict[str, Any]:
    with _LOCK:
        jobs = _load_jobs_unlocked()
        for idx, j in enumerate(jobs):
            if j.get("id") != job_id:
                continue
            if j.get("status") in ("running", "queued"):
                raise HTTPException(
                    status_code=400, detail="Cancele a tarefa antes de removê-la."
                )
            jobs.pop(idx)
            _save_jobs_unlocked()
            return {"deleted": True, "id": job_id}
    raise HTTPException(status_code=404, detail="Tarefa não encontrada.")


def clear_finished_jobs(include_vault: bool = False) -> Dict[str, Any]:
    with _LOCK:
        jobs = _load_jobs_unlocked()
        kept = [
            j
            for j in jobs
            if j.get("status") in ("running", "queued")
            or (j.get("vault") and not include_vault)
        ]
        removed = len(jobs) - len(kept)
        _JOBS_CACHE[:] = kept
        _save_jobs_unlocked()
        return {"removed": removed}


def _cleanup_tmp(tmp_path_str: Optional[str]) -> None:
    if not tmp_path_str:
        return
    try:
        p = Path(tmp_path_str)
        if p.exists() and _TEMP_MARKER in p.name:
            p.unlink()
    except OSError:
        pass


def _parse_speed_ratio(speed_str: str) -> Optional[float]:
    s = (speed_str or "").strip().lower().rstrip("x")
    if not s or s == "n/a":
        return None
    try:
        val = float(s)
        return val if val > 0 else None
    except ValueError:
        return None


def _run_job(job: Dict[str, Any]) -> None:
    global _ACTIVE_PROC, _ACTIVE_JOB_ID, _THERMAL_PAUSED

    job_id = job["id"]
    cfg = load_config()
    src = Path(job["source_path"])
    output_path = Path(job["output_path"])
    tmp_path = Path(job["tmp_path"])
    is_vault = bool(job.get("vault", False))

    try:
        _check_source_allowed(src, is_vault)
    except HTTPException:
        with _LOCK:
            job["status"] = "error"
            job["error"] = "Arquivo de origem bloqueado."
            job["finished_at"] = time.time()
            _save_jobs_unlocked()
        return

    if not src.exists() or not src.is_file():
        with _LOCK:
            job["status"] = "error"
            job["error"] = "Arquivo de origem não encontrado."
            job["finished_at"] = time.time()
            _save_jobs_unlocked()
        return

    dest_dir = output_path.parent
    try:
        dest_dir.mkdir(parents=True, exist_ok=True)
    except OSError as exc:
        with _LOCK:
            job["status"] = "error"
            job["error"] = f"Não foi possível criar pasta de destino: {exc}"
            job["finished_at"] = time.time()
            _save_jobs_unlocked()
        return

    min_free_bytes = float(cfg["min_free_gb"]) * (1024 ** 3)
    try:
        free_bytes = shutil.disk_usage(str(dest_dir)).free
    except OSError:
        free_bytes = min_free_bytes + 1
    if free_bytes < min_free_bytes:
        free_gb = free_bytes / (1024 ** 3)
        with _LOCK:
            job["status"] = "error"
            job["error"] = (
                f"Espaço em disco insuficiente ({free_gb:.1f} GB livres; "
                f"mínimo {cfg['min_free_gb']:.1f} GB)."
            )
            job["finished_at"] = time.time()
            _save_jobs_unlocked()
        return

    codec = job.get("codec", "h264")
    profile = job.get("profile", "cinema")
    enc_fallback = _compute_encode_params(codec, profile, job["target"], 0)
    crf = int(job.get("crf") or enc_fallback["crf"])
    maxrate_kbps = int(job.get("maxrate_kbps") or enc_fallback["maxrate_kbps"])
    audio_codec = str(job.get("audio_codec") or "")
    src_fps = float(job.get("src_fps") or 24.0)
    duration = float(job.get("duration") or 0.0)
    is_ai = profile == "ai"
    local_ai_model = resolve_ai_model(str(job.get("ai_model") or "auto"), "video", on_remote_worker=False)

    seg_s = job.get("segment_start")
    seg_e = job.get("segment_end")
    seg_mode = str(job.get("segment_mode") or "merged")
    is_segment = seg_s is not None and seg_e is not None
    is_merged_seg = is_segment and seg_mode == "merged"
    seg_start_f = float(seg_s) if is_segment else 0.0
    seg_dur_f = max(0.5, float(seg_e) - float(seg_s)) if is_segment else duration
    seg_tmp = (dest_dir / f".{output_path.stem}.segup.{job_id}.mp4") if is_merged_seg else tmp_path
    work_crf = max(14, crf - 3) if is_merged_seg else crf
    work_audio = "" if is_merged_seg else audio_codec

    env = os.environ.copy()
    if is_ai:
        backend_dir = str(Path(__file__).resolve().parent.parent)
        env["PYTHONPATH"] = backend_dir + (":" + env["PYTHONPATH"] if env.get("PYTHONPATH") else "")
        cmd = _build_ai_worker_cmd(
            src,
            seg_tmp,
            int(job["src_w"]),
            int(job["src_h"]),
            int(job["dst_w"]),
            int(job["dst_h"]),
            src_fps,
            seg_dur_f,
            codec,
            work_crf,
            maxrate_kbps,
            int(cfg["threads"]),
            work_audio,
            start_sec=seg_start_f,
            clip_sec=seg_dur_f if is_segment else 0.0,
            ai_model=local_ai_model,
        )
    else:
        cmd = _build_ffmpeg_dsp_cmd(
            src,
            seg_tmp,
            int(job["dst_w"]),
            int(job["dst_h"]),
            profile,
            codec,
            work_crf,
            maxrate_kbps,
            int(cfg["threads"]),
            work_audio,
            start_sec=seg_start_f,
            clip_sec=seg_dur_f if is_segment else 0.0,
        )

    _cleanup_tmp(str(tmp_path))
    if is_merged_seg:
        _cleanup_tmp(str(seg_tmp))

    with _LOCK:
        if job.get("cancel_requested"):
            job["status"] = "cancelled"
            job["finished_at"] = time.time()
            _save_jobs_unlocked()
            return
        job["status"] = "running"
        job["started_at"] = time.time()
        job["error"] = None
        job["progress_pct"] = 0.0
        job["eta_seconds"] = None
        _ACTIVE_JOB_ID = job_id
        _save_jobs_unlocked()

    def _lower_prio() -> None:
        try:
            os.nice(15)
        except Exception as _exc:
            logger.debug("Ignored exception in %s: %s", __name__, _exc)

    proc: Optional[subprocess.Popen] = None
    requeued_thermal = False
    cancelled = False
    last_temp_check = time.monotonic()
    crit_temp = float(cfg["max_temp_c"]) + 4.0
    gpu_acquired = False

    try:
        if is_ai:
            _GPU_LOCK.acquire()
            gpu_acquired = True
            with _LOCK:
                if job.get("cancel_requested"):
                    cancelled = True
            if cancelled:
                return
        proc = subprocess.Popen(
            cmd,
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            text=True,
            bufsize=1,
            env=env,
            preexec_fn=_lower_prio,
        )
        with _LOCK:
            _ACTIVE_PROC = proc

        assert proc.stdout is not None
        for raw_line in proc.stdout:
            line = raw_line.strip()
            if not line:
                continue
            if is_ai and line.startswith("PROGRESS "):
                parts = line.split()
                if len(parts) >= 4:
                    try:
                        done_f = int(parts[1])
                        total_f = max(1, int(parts[2]))
                        cur_fps = float(parts[3])
                        pct = min(99.5, (done_f / total_f) * 100.0)
                        sp = cur_fps / src_fps if src_fps > 0 else 0.0
                        eta = int((total_f - done_f) / cur_fps) if cur_fps > 0 and total_f > done_f else None
                        with _LOCK:
                            job["progress_pct"] = pct
                            job["fps"] = cur_fps
                            job["speed"] = f"{sp:.2f}x"
                            job["eta_seconds"] = eta
                    except ValueError:
                        pass
            elif "=" in line:
                key, val = line.split("=", 1)
                if key == "out_time_us" and duration > 0:
                    try:
                        cur_s = max(0.0, int(val) / 1_000_000.0)
                        pct = min(99.5, (cur_s / duration) * 100.0)
                        with _LOCK:
                            job["progress_pct"] = pct
                            sp_ratio = _parse_speed_ratio(job.get("speed", ""))
                            if sp_ratio and duration > cur_s:
                                job["eta_seconds"] = int((duration - cur_s) / sp_ratio)
                    except ValueError:
                        pass
                elif key == "fps":
                    try:
                        with _LOCK:
                            job["fps"] = float(val)
                    except ValueError:
                        pass
                elif key == "speed":
                    with _LOCK:
                        job["speed"] = val.strip()

            now = time.monotonic()
            if now - last_temp_check >= 20.0:
                last_temp_check = now
                with _LOCK:
                    if job.get("cancel_requested"):
                        cancelled = True
                if cancelled:
                    try:
                        proc.send_signal(signal.SIGTERM)
                    except Exception as _exc:
                        logger.debug("Ignored exception in %s: %s", __name__, _exc)
                    break
                cur_temp = _current_temp_c()
                if cur_temp is not None and cur_temp >= crit_temp:
                    requeued_thermal = True
                    try:
                        proc.send_signal(signal.SIGTERM)
                    except Exception as _exc:
                        logger.debug("Ignored exception in %s: %s", __name__, _exc)
                    break

        try:
            rc = proc.wait(timeout=6.0)
        except subprocess.TimeoutExpired:
            proc.kill()
            rc = proc.wait(timeout=3.0)

        with _LOCK:
            if job.get("cancel_requested"):
                cancelled = True
    except Exception as exc:
        _cleanup_tmp(str(tmp_path))
        with _LOCK:
            _ACTIVE_PROC = None
            _ACTIVE_JOB_ID = None
            job["status"] = "error"
            job["error"] = f"Falha ao executar upscaling: {exc}"
            job["eta_seconds"] = None
            job["finished_at"] = time.time()
            _save_jobs_unlocked()
        return
    finally:
        if gpu_acquired:
            _GPU_LOCK.release()
        with _LOCK:
            _ACTIVE_PROC = None
            _ACTIVE_JOB_ID = None

    if cancelled:
        _cleanup_tmp(str(tmp_path))
        with _LOCK:
            job["status"] = "cancelled"
            job["eta_seconds"] = None
            job["finished_at"] = time.time()
            _save_jobs_unlocked()
        return

    if requeued_thermal:
        _cleanup_tmp(str(tmp_path))
        with _LOCK:
            _THERMAL_PAUSED = True
            job["status"] = "queued"
            job["progress_pct"] = 0.0
            job["fps"] = 0.0
            job["speed"] = ""
            job["eta_seconds"] = None
            job["error"] = f"Pausado por temperatura crítica da bateria (>{crit_temp:.0f} °C)."
            _save_jobs_unlocked()
        return

    if rc == 0 and seg_tmp.exists() and seg_tmp.stat().st_size > 1024:
        if is_merged_seg:
            with _LOCK:
                job["progress_pct"] = 92.0
                job["speed"] = "mesclando"
                _save_jobs_unlocked()
            try:
                _merge_upscaled_segment(
                    src,
                    seg_tmp,
                    tmp_path,
                    float(seg_s),
                    float(seg_e),
                    duration,
                    int(job["dst_w"]),
                    int(job["dst_h"]),
                    codec,
                    crf,
                    maxrate_kbps,
                    int(cfg["threads"]),
                    audio_codec,
                )
            except Exception as exc:
                _cleanup_tmp(str(seg_tmp))
                _cleanup_tmp(str(tmp_path))
                with _LOCK:
                    job["status"] = "error"
                    job["error"] = str(exc)[:300]
                    job["eta_seconds"] = None
                    job["finished_at"] = time.time()
                    _save_jobs_unlocked()
                return
            finally:
                _cleanup_tmp(str(seg_tmp))
        try:
            os.replace(str(tmp_path), str(output_path))
        except OSError as exc:
            _cleanup_tmp(str(tmp_path))
            with _LOCK:
                job["status"] = "error"
                job["error"] = f"Erro ao salvar arquivo final: {exc}"
                job["finished_at"] = time.time()
                _save_jobs_unlocked()
            return

        subs_copied = 0
        if cfg.get("copy_subtitles", True):
            subs_copied = _copy_sidecar_subtitles(src, output_path)

        with _LOCK:
            job["status"] = "done"
            job["progress_pct"] = 100.0
            job["eta_seconds"] = 0
            job["subtitles_copied"] = subs_copied
            job["error"] = None
            job["finished_at"] = time.time()
            _save_jobs_unlocked()
    else:
        if is_merged_seg:
            _cleanup_tmp(str(seg_tmp))
        _cleanup_tmp(str(tmp_path))
        with _LOCK:
            job["status"] = "error"
            job["eta_seconds"] = None
            job["error"] = f"Processo encerrou com código {rc}."
            job["finished_at"] = time.time()
            _save_jobs_unlocked()


def _wait_thermal_if_needed() -> None:
    global _THERMAL_PAUSED
    cfg = load_config()
    max_temp = float(cfg["max_temp_c"])
    resume_temp = max_temp - 2.0
    cur = _current_temp_c()
    if cur is None or cur < max_temp:
        with _LOCK:
            _THERMAL_PAUSED = False
        return
    with _LOCK:
        _THERMAL_PAUSED = True
    while True:
        time.sleep(20.0)
        cfg = load_config()
        max_temp = float(cfg["max_temp_c"])
        resume_temp = max_temp - 2.0
        cur = _current_temp_c()
        if cur is None or cur <= resume_temp:
            with _LOCK:
                _THERMAL_PAUSED = False
            return


def worker_claim_job(worker: Dict[str, Any]) -> Optional[Dict[str, Any]]:
    wid = str(worker["id"])
    now = time.time()

    # Priority 0: interactive remote image upscaling (fast, zero-trace)
    with _LOCK:
        w_chk = next((item for item in _load_workers_unlocked() if item.get("id") == wid), None)
        if w_chk is None:
            raise HTTPException(status_code=401, detail="Worker revogado.")
        if not w_chk.get("enabled", True):
            return None
        w_name = str(w_chk.get("name") or "Worker")
        w_vault = bool(w_chk.get("allow_vault", True))
        w_ai = bool(w_chk.get("ai_available", False))
    try:
        from . import image_upscaler as _img_up
        img_task = _img_up.claim_remote_image_task(wid, w_name, w_vault, w_ai)
        if img_task is not None:
            return img_task
    except Exception as _exc:
        logger.debug("Ignored exception in %s: %s", __name__, _exc)

    # Priority 1: queued previews (fast interactive feedback)
    candidate_pv: Optional[Dict[str, Any]] = None
    with _LOCK:
        w_ref = next((item for item in _load_workers_unlocked() if item.get("id") == wid), None)
        if w_ref is None:
            raise HTTPException(status_code=401, detail="Worker revogado.")
        if not w_ref.get("enabled", True):
            return None
        allow_vault = bool(w_ref.get("allow_vault", True))
        has_ai = bool(w_ref.get("ai_available", False))
        pv_sorted = sorted(
            [
                t
                for t in _load_previews_unlocked().values()
                if t.get("status") == "queued" and not t.get("cancel_requested")
            ],
            key=lambda x: float(x.get("created_at") or 0.0),
        )
        for t in pv_sorted:
            exec_t = str(t.get("execution_target") or "auto")
            if exec_t == "local":
                continue
            is_v = bool(t.get("vault", False))
            if is_v and not allow_vault:
                continue
            if t.get("profile") == "ai" and not has_ai:
                continue
            if not Path(str(t.get("source_path") or "")).is_file():
                continue
            candidate_pv = dict(t)
            break

    if candidate_pv is not None:
        pid = candidate_pv["preview_id"]
        try:
            orig_clip = _prepare_preview_orig_clip(candidate_pv)
        except Exception as exc:
            with _LOCK:
                t_err = _load_previews_unlocked().get(pid)
                if t_err and t_err.get("status") == "queued":
                    t_err["status"] = "error"
                    t_err["error"] = str(exc)[:300]
                    _save_previews_unlocked()
            orig_clip = None
        if orig_clip is not None:
            with _LOCK:
                w_ref = next((item for item in _load_workers_unlocked() if item.get("id") == wid), None)
                t_live = _load_previews_unlocked().get(pid)
                if w_ref and w_ref.get("enabled", True) and t_live and t_live.get("status") == "queued" and not t_live.get("cancel_requested"):
                    t_live["status"] = "running"
                    t_live["started_at"] = now
                    t_live["worker_heartbeat_at"] = now
                    t_live["assigned_worker_id"] = wid
                    t_live["assigned_worker_name"] = str(w_ref.get("name") or "Worker")
                    t_live["progress_pct"] = 0.0
                    t_live["fps"] = 0.0
                    t_live["error"] = None
                    w_ref["busy_job_id"] = f"preview:{pid}"
                    w_ref["last_seen"] = now
                    _save_previews_unlocked()
                    _save_workers_unlocked()
                    is_v = bool(t_live.get("vault", False))
                    # Fallback dims if legacy queued entry lacked them
                    if "src_w" not in t_live:
                        p_info = probe_video(Path(t_live["source_path"]))
                        p_dims = compute_target_dims(p_info["width"], p_info["height"], str(t_live["target"]))
                        src_w, src_h = p_info["width"], p_info["height"]
                        dst_w, dst_h = p_dims["dst_w"], p_dims["dst_h"]
                        src_fps = p_info["fps"]
                        crf = int(_compute_encode_params(str(t_live["codec"]), str(t_live["profile"]), str(t_live["target"]), p_info["bitrate_kbps"])["crf"])
                    else:
                        src_w, src_h = int(t_live["src_w"]), int(t_live["src_h"])
                        dst_w, dst_h = int(t_live["dst_w"]), int(t_live["dst_h"])
                        src_fps = float(t_live.get("src_fps") or 24.0)
                        crf = int(t_live.get("crf") or 22)
                    return {
                        "kind": "preview",
                        "preview_id": pid,
                        "job_id": pid,
                        "display_name": f"preview-{pid}",
                        "vault": is_v,
                        "input_ext": ".mp4",
                        "src_w": src_w,
                        "src_h": src_h,
                        "dst_w": dst_w,
                        "dst_h": dst_h,
                        "fps": src_fps,
                        "duration": float(t_live.get("clip_seconds") or 5.0),
                        "target": t_live["target"],
                        "profile": t_live["profile"],
                        "ai_model": resolve_ai_model(str(t_live.get("ai_model") or "auto"), "video", on_remote_worker=True),
                        "codec": t_live["codec"],
                        "crf": crf,
                        "maxrate_kbps": int(t_live.get("maxrate_kbps") or 4500),
                        "audio_codec": "",
                        "file_size": int(orig_clip.stat().st_size),
                    }

    # Priority 2: queued video jobs (full or A->B segment)
    cand_seg: Optional[Dict[str, Any]] = None
    with _LOCK:
        w_ref = next((item for item in _load_workers_unlocked() if item.get("id") == wid), None)
        if w_ref is None:
            raise HTTPException(status_code=401, detail="Worker revogado.")
        if not w_ref.get("enabled", True):
            return None
        allow_vault = bool(w_ref.get("allow_vault", True))
        has_ai = bool(w_ref.get("ai_available", False))
        for j in _load_jobs_unlocked():
            if j.get("status") != "queued" or j.get("cancel_requested"):
                continue
            exec_t = str(j.get("execution_target") or "auto")
            if exec_t == "local":
                continue
            is_v = bool(j.get("vault", False))
            if is_v and not allow_vault:
                continue
            if j.get("profile") == "ai" and not has_ai:
                continue
            src = Path(str(j.get("source_path") or ""))
            if not src.is_file():
                continue
            if j.get("segment_start") is not None and j.get("segment_end") is not None:
                cand_seg = dict(j)
                break
            j["status"] = "running"
            j["started_at"] = now
            j["worker_heartbeat_at"] = now
            j["assigned_worker_id"] = wid
            j["assigned_worker_name"] = str(w_ref.get("name") or "Worker")
            j["progress_pct"] = 0.0
            j["fps"] = 0.0
            j["speed"] = ""
            j["eta_seconds"] = None
            j["error"] = None
            w_ref["busy_job_id"] = j["id"]
            w_ref["last_seen"] = now
            _save_jobs_unlocked()
            _save_workers_unlocked()
            return {
                "kind": "job",
                "job_id": j["id"],
                "display_name": f"job-{j['id']}",
                "vault": is_v,
                "input_ext": src.suffix.lower() or ".mp4",
                "src_w": int(j["src_w"]),
                "src_h": int(j["src_h"]),
                "dst_w": int(j["dst_w"]),
                "dst_h": int(j["dst_h"]),
                "fps": float(j.get("src_fps") or 24.0),
                "duration": float(j.get("duration") or 0.0),
                "target": j["target"],
                "profile": j["profile"],
                "ai_model": resolve_ai_model(str(j.get("ai_model") or "auto"), "video", on_remote_worker=True),
                "codec": j.get("codec", "h264"),
                "crf": int(j.get("crf") or 22),
                "maxrate_kbps": int(j.get("maxrate_kbps") or 4500),
                "audio_codec": str(j.get("audio_codec") or ""),
                "file_size": int(src.stat().st_size),
            }

    if cand_seg is not None:
        jid = cand_seg["id"]
        seg_dir = UPSCALE_PREVIEW_DIR / f"seg_{jid}"
        seg_in = seg_dir / "seg_in.mp4"
        try:
            _extract_segment_input(
                Path(str(cand_seg["source_path"])),
                float(cand_seg["segment_start"]),
                float(cand_seg["segment_end"]),
                seg_in,
            )
        except Exception as exc:
            shutil.rmtree(seg_dir, ignore_errors=True)
            with _LOCK:
                j_err = next((x for x in _load_jobs_unlocked() if x.get("id") == jid), None)
                if j_err and j_err.get("status") == "queued":
                    j_err["status"] = "error"
                    j_err["error"] = str(exc)[:300]
                    j_err["finished_at"] = time.time()
                    _save_jobs_unlocked()
            return None
        with _LOCK:
            w_ref = next((item for item in _load_workers_unlocked() if item.get("id") == wid), None)
            j_live = next((x for x in _load_jobs_unlocked() if x.get("id") == jid), None)
            if w_ref and w_ref.get("enabled", True) and j_live and j_live.get("status") == "queued" and not j_live.get("cancel_requested"):
                seg_dur = max(0.5, float(j_live["segment_end"]) - float(j_live["segment_start"]))
                is_merged = str(j_live.get("segment_mode") or "merged") == "merged"
                j_live["status"] = "running"
                j_live["started_at"] = now
                j_live["worker_heartbeat_at"] = now
                j_live["assigned_worker_id"] = wid
                j_live["assigned_worker_name"] = str(w_ref.get("name") or "Worker")
                j_live["remote_seg_in"] = str(seg_in)
                j_live["progress_pct"] = 0.0
                j_live["fps"] = 0.0
                j_live["speed"] = ""
                j_live["eta_seconds"] = None
                j_live["error"] = None
                w_ref["busy_job_id"] = jid
                w_ref["last_seen"] = now
                _save_jobs_unlocked()
                _save_workers_unlocked()
                return {
                    "kind": "job",
                    "job_id": jid,
                    "display_name": f"job-{jid}",
                    "vault": bool(j_live.get("vault", False)),
                    "input_ext": ".mp4",
                    "src_w": int(j_live["src_w"]),
                    "src_h": int(j_live["src_h"]),
                    "dst_w": int(j_live["dst_w"]),
                    "dst_h": int(j_live["dst_h"]),
                    "fps": float(j_live.get("src_fps") or 24.0),
                    "duration": seg_dur,
                    "target": j_live["target"],
                    "profile": j_live["profile"],
                    "ai_model": resolve_ai_model(str(j_live.get("ai_model") or "auto"), "video", on_remote_worker=True),
                    "codec": j_live.get("codec", "h264"),
                    "crf": max(14, int(j_live.get("crf") or 22) - 3) if is_merged else int(j_live.get("crf") or 22),
                    "maxrate_kbps": int(j_live.get("maxrate_kbps") or 4500),
                    "audio_codec": "" if is_merged else "",
                    "file_size": int(seg_in.stat().st_size),
                }
        shutil.rmtree(seg_dir, ignore_errors=True)
    return None


def worker_get_preview_input(worker_id: str, preview_id: str) -> Path:
    with _LOCK:
        t = _load_previews_unlocked().get(preview_id)
        if not t:
            raise HTTPException(status_code=404, detail="Prévia não encontrada.")
        if t.get("assigned_worker_id") != worker_id or t.get("status") != "running":
            raise HTTPException(status_code=403, detail="Esta prévia não pertence a este worker.")
        orig_clip = UPSCALE_PREVIEW_DIR / preview_id / "orig.mp4"
        if not orig_clip.is_file():
            raise HTTPException(status_code=404, detail="Clipe original da prévia não encontrado.")
        t["worker_heartbeat_at"] = time.time()
        return orig_clip


def worker_update_preview_progress(
    worker_id: str,
    preview_id: str,
    progress_pct: float,
    fps: float,
    speed: str,
    eta_seconds: Optional[int],
) -> Dict[str, Any]:
    with _LOCK:
        t = _load_previews_unlocked().get(preview_id)
        if not t:
            raise HTTPException(status_code=404, detail="Prévia não encontrada.")
        if t.get("assigned_worker_id") != worker_id:
            raise HTTPException(status_code=403, detail="Esta prévia não pertence a este worker.")
        t["worker_heartbeat_at"] = time.time()
        t["progress_pct"] = max(0.0, min(99.9, float(progress_pct)))
        t["fps"] = max(0.0, float(fps))
        t["eta_seconds"] = eta_seconds
        return {"ok": True, "cancel_requested": bool(t.get("cancel_requested"))}


def worker_prepare_preview_upload(worker_id: str, preview_id: str) -> Tuple[Path, int]:
    with _LOCK:
        t = _load_previews_unlocked().get(preview_id)
        if not t:
            raise HTTPException(status_code=404, detail="Prévia não encontrada.")
        if t.get("assigned_worker_id") != worker_id or t.get("status") != "running":
            raise HTTPException(status_code=403, detail="Esta prévia não pertence a este worker.")
        if t.get("cancel_requested"):
            raise HTTPException(status_code=409, detail="Prévia cancelada pelo usuário.")
        pdir = UPSCALE_PREVIEW_DIR / preview_id
        pdir.mkdir(parents=True, exist_ok=True)
        try:
            free_bytes = shutil.disk_usage(str(pdir)).free
        except OSError:
            free_bytes = 512 * 1024 * 1024
        t["worker_heartbeat_at"] = time.time()
        return pdir / ".up.tmp.mp4", free_bytes


def worker_complete_preview_upload(worker_id: str, preview_id: str) -> Dict[str, Any]:
    with _LOCK:
        t = _load_previews_unlocked().get(preview_id)
        if not t:
            raise HTTPException(status_code=404, detail="Prévia não encontrada.")
        if t.get("assigned_worker_id") != worker_id or t.get("status") != "running":
            raise HTTPException(status_code=403, detail="Esta prévia não pertence a este worker.")
        pdir = UPSCALE_PREVIEW_DIR / preview_id
        tmp_up = pdir / ".up.tmp.mp4"
        up_out = pdir / "up.mp4"
        orig_out = pdir / "orig.mp4"
        if t.get("cancel_requested"):
            shutil.rmtree(pdir, ignore_errors=True)
            t["status"] = "cancelled"
            t["eta_seconds"] = None
            _clear_worker_busy_unlocked(worker_id, f"preview:{preview_id}")
            _save_previews_unlocked()
            return {"ok": False, "cancelled": True}
        if not tmp_up.is_file() or tmp_up.stat().st_size < 500:
            tmp_up.unlink(missing_ok=True)
            raise HTTPException(status_code=400, detail="Prévia enviada está vazia ou incompleta.")
        os.replace(str(tmp_up), str(up_out))
        codec = str(t.get("codec") or "h264")
        elapsed = max(0.2, time.time() - float(t.get("started_at") or time.time()))
        dur = float(t.get("duration") or 0.0)
        clip_sec = float(t.get("clip_seconds") or 5.0)
        clip_orig_bytes = orig_out.stat().st_size if orig_out.is_file() else 0
        clip_up_bytes = up_out.stat().st_size
        ratio = (dur / clip_sec) if (dur > 0 and clip_sec > 0) else 1.0

    if codec == "hevc":
        _generate_preview_view_mirror(pdir, up_out)

    with _LOCK:
        t = _load_previews_unlocked().get(preview_id)
        if t:
            t.update(
                {
                    "status": "done",
                    "progress_pct": 100.0,
                    "eta_seconds": 0,
                    "elapsed_seconds": round(elapsed, 1),
                    "clip_orig_bytes": clip_orig_bytes,
                    "clip_up_bytes": clip_up_bytes,
                    "est_output_bytes": int(clip_up_bytes * ratio),
                    "est_total_seconds": int(elapsed * ratio),
                    "error": None,
                }
            )
            persisted = {
                **_public_preview_task(t),
                "source_path": t["source_path"],
                "vault_rel_path": t.get("vault_rel_path", ""),
            }
            save_json_atomic(pdir / "meta.json", persisted, mode=0o600)
            _clear_worker_busy_unlocked(worker_id, f"preview:{preview_id}")
            _save_previews_unlocked()
    return {"ok": True, "preview_id": preview_id}


def worker_fail_preview(worker_id: str, preview_id: str, error: str, cancelled: bool = False) -> Dict[str, Any]:
    with _LOCK:
        t = _load_previews_unlocked().get(preview_id)
        if not t:
            raise HTTPException(status_code=404, detail="Prévia não encontrada.")
        if t.get("assigned_worker_id") != worker_id:
            raise HTTPException(status_code=403, detail="Esta prévia não pertence a este worker.")
        tmp_up = UPSCALE_PREVIEW_DIR / preview_id / ".up.tmp.mp4"
        tmp_up.unlink(missing_ok=True)
        t["status"] = "cancelled" if (cancelled or t.get("cancel_requested")) else "error"
        t["error"] = None if t["status"] == "cancelled" else (error.strip()[:400] or "Falha no Worker externo.")
        t["eta_seconds"] = None
        _clear_worker_busy_unlocked(worker_id, f"preview:{preview_id}")
        _save_previews_unlocked()
        return {"ok": True, "status": t["status"]}


def worker_get_job_input(worker_id: str, job_id: str) -> Tuple[Path, bool]:
    with _LOCK:
        for j in _load_jobs_unlocked():
            if j.get("id") != job_id:
                continue
            if j.get("assigned_worker_id") != worker_id or j.get("status") != "running":
                raise HTTPException(status_code=403, detail="Este job não pertence a este worker.")
            seg_in = str(j.get("remote_seg_in") or "")
            if seg_in and Path(seg_in).is_file():
                j["worker_heartbeat_at"] = time.time()
                return Path(seg_in), bool(j.get("vault", False))
            src = Path(str(j.get("source_path") or ""))
            is_v = bool(j.get("vault", False))
            _check_source_allowed(src, is_v)
            if not src.is_file():
                raise HTTPException(status_code=404, detail="Arquivo de origem não encontrado.")
            j["worker_heartbeat_at"] = time.time()
            return src, is_v
    raise HTTPException(status_code=404, detail="Tarefa não encontrada.")


def worker_prepare_upload(worker_id: str, job_id: str) -> Tuple[Path, int]:
    cfg = load_config()
    min_free_bytes = int(float(cfg["min_free_gb"]) * (1024 ** 3))
    with _LOCK:
        for j in _load_jobs_unlocked():
            if j.get("id") != job_id:
                continue
            if j.get("assigned_worker_id") != worker_id or j.get("status") != "running":
                raise HTTPException(status_code=403, detail="Este job não pertence a este worker.")
            if j.get("cancel_requested"):
                raise HTTPException(status_code=409, detail="Tarefa cancelada pelo usuário.")
            tmp_path = Path(str(j.get("tmp_path") or ""))
            tmp_path.parent.mkdir(parents=True, exist_ok=True)
            try:
                free_bytes = shutil.disk_usage(str(tmp_path.parent)).free
            except OSError:
                free_bytes = min_free_bytes + 1
            if free_bytes < min_free_bytes:
                raise HTTPException(status_code=507, detail="Espaço em disco insuficiente no servidor.")
            j["worker_heartbeat_at"] = time.time()
            return tmp_path, free_bytes
    raise HTTPException(status_code=404, detail="Tarefa não encontrada.")


def worker_update_progress(
    worker_id: str,
    job_id: str,
    progress_pct: float,
    fps: float,
    speed: str,
    eta_seconds: Optional[int],
) -> Dict[str, Any]:
    now = time.time()
    with _LOCK:
        for j in _load_jobs_unlocked():
            if j.get("id") != job_id:
                continue
            if j.get("assigned_worker_id") != worker_id:
                raise HTTPException(status_code=403, detail="Este job não pertence a este worker.")
            j["worker_heartbeat_at"] = now
            j["progress_pct"] = max(0.0, min(99.9, float(progress_pct)))
            j["fps"] = max(0.0, float(fps))
            j["speed"] = str(speed or "")[:32]
            j["eta_seconds"] = eta_seconds
            return {"ok": True, "cancel_requested": bool(j.get("cancel_requested"))}
    raise HTTPException(status_code=404, detail="Tarefa não encontrada.")


def worker_complete_job_from_tmp(worker_id: str, job_id: str) -> Dict[str, Any]:
    cfg = load_config()
    with _LOCK:
        job = next((j for j in _load_jobs_unlocked() if j.get("id") == job_id), None)
        if job is None:
            raise HTTPException(status_code=404, detail="Tarefa não encontrada.")
        if job.get("assigned_worker_id") != worker_id or job.get("status") != "running":
            raise HTTPException(status_code=403, detail="Este job não pertence a este worker.")
        tmp_path = Path(str(job.get("tmp_path") or ""))
        output_path = Path(str(job.get("output_path") or ""))
        src = Path(str(job.get("source_path") or ""))
        if job.get("cancel_requested"):
            _cleanup_tmp(str(tmp_path))
            job["status"] = "cancelled"
            job["eta_seconds"] = None
            job["finished_at"] = time.time()
            _clear_worker_busy_unlocked(worker_id, job_id)
            _save_jobs_unlocked()
            return {"ok": False, "cancelled": True}
        if not tmp_path.is_file() or tmp_path.stat().st_size <= 1024:
            _cleanup_tmp(str(tmp_path))
            raise HTTPException(status_code=400, detail="Arquivo enviado está vazio ou incompleto.")
        seg_in_str = str(job.pop("remote_seg_in", "") or "")
        if seg_in_str:
            shutil.rmtree(Path(seg_in_str).parent, ignore_errors=True)
        seg_s = job.get("segment_start")
        seg_e = job.get("segment_end")
        is_merged_seg = (
            seg_s is not None and seg_e is not None and str(job.get("segment_mode") or "merged") == "merged"
        )
        if is_merged_seg:
            seg_up_tmp = output_path.parent / f".{output_path.stem}.segup.{job_id}.mp4"
            output_path.parent.mkdir(parents=True, exist_ok=True)
            os.replace(str(tmp_path), str(seg_up_tmp))
            job["progress_pct"] = 93.0
            job["speed"] = "mesclando"
            job["worker_heartbeat_at"] = time.time()
            _clear_worker_busy_unlocked(worker_id, job_id)
            _save_jobs_unlocked()
            job_snap = dict(job)
            cfg_snap = dict(cfg)

            def _bg_merge() -> None:
                try:
                    _merge_upscaled_segment(
                        src,
                        seg_up_tmp,
                        tmp_path,
                        float(seg_s),
                        float(seg_e),
                        float(job_snap.get("duration") or 0.0),
                        int(job_snap["dst_w"]),
                        int(job_snap["dst_h"]),
                        str(job_snap.get("codec") or "h264"),
                        int(job_snap.get("crf") or 22),
                        int(job_snap.get("maxrate_kbps") or 4500),
                        int(cfg_snap.get("threads", 4)),
                        str(job_snap.get("audio_codec") or ""),
                    )
                    os.replace(str(tmp_path), str(output_path))
                    subs_c = _copy_sidecar_subtitles(src, output_path) if cfg_snap.get("copy_subtitles", True) else 0
                    with _LOCK:
                        j2 = next((x for x in _load_jobs_unlocked() if x.get("id") == job_id), None)
                        if j2:
                            j2["status"] = "done"
                            j2["progress_pct"] = 100.0
                            j2["eta_seconds"] = 0
                            j2["speed"] = ""
                            j2["subtitles_copied"] = subs_c
                            j2["error"] = None
                            j2["finished_at"] = time.time()
                            _save_jobs_unlocked()
                except Exception as exc:
                    _cleanup_tmp(str(tmp_path))
                    with _LOCK:
                        j2 = next((x for x in _load_jobs_unlocked() if x.get("id") == job_id), None)
                        if j2:
                            j2["status"] = "error"
                            j2["error"] = str(exc)[:300]
                            j2["eta_seconds"] = None
                            j2["finished_at"] = time.time()
                            _save_jobs_unlocked()
                finally:
                    _cleanup_tmp(str(seg_up_tmp))

            threading.Thread(target=_bg_merge, daemon=True).start()
            return {"ok": True, "job_id": job_id, "merging": True}

        output_path.parent.mkdir(parents=True, exist_ok=True)
        os.replace(str(tmp_path), str(output_path))
        subs_copied = 0
        if cfg.get("copy_subtitles", True):
            subs_copied = _copy_sidecar_subtitles(src, output_path)
        job["status"] = "done"
        job["progress_pct"] = 100.0
        job["eta_seconds"] = 0
        job["subtitles_copied"] = subs_copied
        job["error"] = None
        job["finished_at"] = time.time()
        _clear_worker_busy_unlocked(worker_id, job_id)
        _save_jobs_unlocked()
        return {"ok": True, "job_id": job_id}


def worker_fail_job(worker_id: str, job_id: str, error: str, cancelled: bool = False) -> Dict[str, Any]:
    with _LOCK:
        job = next((j for j in _load_jobs_unlocked() if j.get("id") == job_id), None)
        if job is None:
            raise HTTPException(status_code=404, detail="Tarefa não encontrada.")
        if job.get("assigned_worker_id") != worker_id:
            raise HTTPException(status_code=403, detail="Este job não pertence a este worker.")
        _cleanup_tmp(job.get("tmp_path"))
        seg_in_str = str(job.pop("remote_seg_in", "") or "")
        if seg_in_str:
            shutil.rmtree(Path(seg_in_str).parent, ignore_errors=True)
        job["status"] = "cancelled" if (cancelled or job.get("cancel_requested")) else "error"
        job["error"] = None if job["status"] == "cancelled" else (error.strip()[:400] or "Falha no Worker externo.")
        job["eta_seconds"] = None
        job["finished_at"] = time.time()
        _clear_worker_busy_unlocked(worker_id, job_id)
        _save_jobs_unlocked()
        return {"ok": True, "status": job["status"]}


def _clear_worker_busy_unlocked(worker_id: str, job_id: str) -> None:
    for w in _load_workers_unlocked():
        if w.get("id") == worker_id and w.get("busy_job_id") == job_id:
            w["busy_job_id"] = None
            _save_workers_unlocked()
            break


def _requeue_stale_remote_jobs() -> None:
    now = time.time()
    changed = False
    with _LOCK:
        for j in _load_jobs_unlocked():
            if j.get("status") != "running" or not j.get("assigned_worker_id"):
                continue
            hb = float(j.get("worker_heartbeat_at") or j.get("started_at") or now)
            if (now - hb) > _REMOTE_HEARTBEAT_TIMEOUT:
                wid = str(j.get("assigned_worker_id") or "")
                _cleanup_tmp(j.get("tmp_path"))
                _clear_worker_busy_unlocked(wid, str(j.get("id") or ""))
                retries = int(j.get("remote_retries") or 0) + 1
                j["remote_retries"] = retries
                j["assigned_worker_id"] = None
                j["assigned_worker_name"] = ""
                j["worker_heartbeat_at"] = None
                if retries <= 2:
                    j["status"] = "queued"
                    j["progress_pct"] = 0.0
                    j["eta_seconds"] = None
                    j["error"] = "Worker externo desconectou — reenfileirado automaticamente."
                else:
                    j["status"] = "error"
                    j["eta_seconds"] = None
                    j["finished_at"] = now
                    j["error"] = "Worker externo perdeu conexão repetidamente."
                changed = True
        if changed:
            _save_jobs_unlocked()


def _worker_loop() -> None:
    while True:
        _requeue_stale_remote_jobs()
        next_job: Optional[Dict[str, Any]] = None
        now = time.time()
        local_ai_ok = ai_info()["available"]
        with _LOCK:
            for j in _load_jobs_unlocked():
                if j.get("status") != "queued":
                    continue
                if j.get("cancel_requested"):
                    j["status"] = "cancelled"
                    j["finished_at"] = now
                    _save_jobs_unlocked()
                    continue
                exec_t = str(j.get("execution_target") or "auto")
                if exec_t == "remote":
                    continue
                prof = str(j.get("profile") or "cinema")
                is_v = bool(j.get("vault", False))
                if exec_t == "auto":
                    if prof == "ai" and not local_ai_ok:
                        continue
                    compat_worker = _best_online_worker(require_ai=(prof == "ai"), is_vault=is_v)
                    if compat_worker is not None and (now - float(j.get("created_at") or 0.0)) < _AUTO_REMOTE_GRACE_SEC:
                        continue
                next_job = j
                break
        if next_job is None:
            _WAKE_EVENT.wait(timeout=5.0)
            _WAKE_EVENT.clear()
            continue

        _wait_thermal_if_needed()
        with _LOCK:
            if next_job.get("status") != "queued" or next_job.get("cancel_requested"):
                if next_job.get("cancel_requested") and next_job.get("status") == "queued":
                    next_job["status"] = "cancelled"
                    next_job["finished_at"] = time.time()
                    _save_jobs_unlocked()
                continue
        _run_job(next_job)


def start_worker() -> None:
    global _WORKER_STARTED
    with _LOCK:
        if _WORKER_STARTED:
            return
        _WORKER_STARTED = True
        changed = False
        for j in _load_jobs_unlocked():
            if j.get("status") == "running":
                _cleanup_tmp(j.get("tmp_path"))
                if j.get("assigned_worker_id"):
                    _clear_worker_busy_unlocked(str(j["assigned_worker_id"]), str(j["id"]))
                    j["status"] = "queued"
                    j["assigned_worker_id"] = None
                    j["assigned_worker_name"] = ""
                    j["worker_heartbeat_at"] = None
                    j["progress_pct"] = 0.0
                    j["eta_seconds"] = None
                    j["error"] = "Reenfileirado após reinício do painel."
                else:
                    j["status"] = "error"
                    j["error"] = "Interrompido ao reiniciar o painel."
                    j["eta_seconds"] = None
                    j["finished_at"] = time.time()
                changed = True
        if changed:
            _save_jobs_unlocked()

        pv_changed = False
        for t in _load_previews_unlocked().values():
            if t.get("status") == "running":
                sp = Path(str(t.get("source_path") or ""))
                if sp.is_file():
                    if t.get("assigned_worker_id"):
                        _clear_worker_busy_unlocked(str(t["assigned_worker_id"]), f"preview:{t['preview_id']}")
                        t["assigned_worker_id"] = None
                        t["assigned_worker_name"] = ""
                        t["worker_heartbeat_at"] = None
                    t["status"] = "queued"
                    t["progress_pct"] = 0.0
                    t["fps"] = 0.0
                else:
                    t["status"] = "error"
                    t["error"] = "Arquivo de origem não encontrado após reinício."
                pv_changed = True
        if pv_changed:
            _save_previews_unlocked()
    _cleanup_old_previews()
    threading.Thread(target=_worker_loop, name="s9-upscaler", daemon=True).start()
    threading.Thread(target=_preview_worker_loop, name="s9-upscaler-preview", daemon=True).start()


def scan_watch_folders(force: bool = False) -> Dict[str, int]:
    cfg = load_config()
    if not cfg["enabled"] and not force:
        return {"queued": 0, "scanned": 0}

    now = time.time()
    scanned = 0
    queued = 0
    max_per_scan = 10

    with _LOCK:
        existing_pairs = {
            (j.get("source_path"), j.get("target"))
            for j in _load_jobs_unlocked()
            if j.get("status") in ("queued", "running", "done")
        }

    for wf in cfg["watch_folders"]:
        if queued >= max_per_scan:
            break
        if not wf.get("enabled", True):
            continue
        folder = Path(wf["path"])
        if _is_forbidden(folder) or not folder.is_dir():
            continue
        target = wf["target"]
        profile = wf["profile"]
        codec = wf.get("codec", "h264")
        output_mode = wf["output_mode"]
        recursive = bool(wf.get("recursive", True))

        try:
            iterator = folder.rglob("*") if recursive else folder.iterdir()
            candidates = list(iterator)
        except OSError:
            continue

        for p in candidates:
            if queued >= max_per_scan:
                break
            if not p.is_file() or p.is_symlink():
                continue
            if p.name.startswith(".") or _TEMP_MARKER in p.name:
                continue
            if p.suffix.lower() not in VIDEO_EXTENSIONS:
                continue
            if UPSCALED_TAG_RE.search(p.stem):
                continue
            if output_mode == "subfolder" and p.parent.name == "Upscaled":
                continue

            scanned += 1
            try:
                st = p.stat()
            except OSError:
                continue
            if (now - st.st_mtime) < 30.0:
                continue

            resolved = p.resolve()
            if _is_forbidden(resolved):
                continue
            pair = (str(resolved), target)
            if pair in existing_pairs:
                continue

            out_path, _ = _build_output_paths(
                resolved, target, output_mode, allow_suffix=False
            )
            if out_path.exists():
                continue

            cache_key = (str(resolved), st.st_mtime, target)
            if _ALREADY_TARGET_CACHE.get(cache_key):
                continue

            try:
                info = probe_video(resolved)
                dims = compute_target_dims(info["width"], info["height"], target)
                if dims["already_target"]:
                    _ALREADY_TARGET_CACHE[cache_key] = True
                    continue
                enqueue_job(
                    resolved,
                    target=target,
                    profile=profile,
                    codec=codec,
                    output_mode=output_mode,
                    origin="watch",
                )
                existing_pairs.add(pair)
                queued += 1
            except HTTPException:
                continue
            except Exception:
                continue

    return {"queued": queued, "scanned": scanned}
