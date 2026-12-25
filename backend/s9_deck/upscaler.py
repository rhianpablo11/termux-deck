import json
import os
import re
import shutil
import signal
import subprocess
import threading
import time
import uuid
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

from fastapi import HTTPException

from .config import DECK_DIR, load_json, save_json_atomic
from .file_manager import _is_forbidden
from .telemetry import _get_battery_info

UPSCALE_CONFIG_FILE = DECK_DIR / "upscale_config.json"
UPSCALE_JOBS_FILE = DECK_DIR / "upscale_jobs.json"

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

TARGET_SPECS: Dict[str, Dict[str, Any]] = {
    "1080p": {
        "max_w": 1920,
        "max_h": 1080,
        "tag": "[1080p-HD+]",
        "label": "Full HD 1080p",
    },
    "1440p": {
        "max_w": 2560,
        "max_h": 1440,
        "tag": "[1440p-HD+]",
        "label": "2K 1440p",
    },
    "4k": {
        "max_w": 3840,
        "max_h": 2160,
        "tag": "[4K-HD+]",
        "label": "4K 2160p",
    },
}

PROFILE_SPECS: Dict[str, Dict[str, Any]] = {
    "fast": {
        "label": "Rápido",
        "preset": "superfast",
        "crf": 21,
        "vf": "scale={w}:{h}:flags=lanczos,cas=0.30,format=yuv420p",
    },
    "cinema": {
        "label": "Cinema HD+",
        "preset": "veryfast",
        "crf": 19,
        "vf": (
            "hqdn3d=1.2:1.0:3.0:2.5,"
            "scale={w}:{h}:flags=lanczos+accurate_rnd+full_chroma_int,"
            "cas=0.38,format=yuv420p"
        ),
    },
    "detail": {
        "label": "Máxima Nitidez",
        "preset": "fast",
        "crf": 18,
        "vf": (
            "hqdn3d=1.8:1.4:4.0:3.0,"
            "scale={w}:{h}:flags=spline+accurate_rnd+full_chroma_int,"
            "cas=0.45,unsharp=3:3:0.35:3:3:0.0,format=yuv420p"
        ),
    },
}

DEFAULT_UPSCALE_CONFIG: Dict[str, Any] = {
    "enabled": False,
    "threads": 4,
    "max_temp_c": 44.0,
    "copy_subtitles": True,
    "min_free_gb": 1.5,
    "watch_folders": [],
}

_MAX_JOBS_KEPT = 60
_LOCK = threading.RLock()
_WAKE_EVENT = threading.Event()
_WORKER_STARTED = False
_ACTIVE_PROC: Optional[subprocess.Popen] = None
_ACTIVE_JOB_ID: Optional[str] = None
_THERMAL_PAUSED = False
_CONFIG_CACHE: Optional[Dict[str, Any]] = None
_JOBS_CACHE: Optional[List[Dict[str, Any]]] = None
_ALREADY_TARGET_CACHE: Dict[Tuple[str, float, str], bool] = {}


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
    output_mode = str(item.get("output_mode") or "alongside").lower()
    if output_mode not in ("alongside", "subfolder"):
        output_mode = "alongside"
    fid = str(item.get("id") or "").strip() or uuid.uuid4().hex[:10]
    return {
        "id": fid[:32],
        "path": str(p),
        "target": target,
        "profile": profile,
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


def probe_video(path: Path) -> Dict[str, Any]:
    if not shutil.which("ffprobe"):
        raise HTTPException(status_code=500, detail="ffprobe não encontrado no servidor.")
    cmd = [
        "ffprobe",
        "-v",
        "error",
        "-show_entries",
        "format=duration:stream=codec_type,codec_name,width,height",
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
    for st in data.get("streams") or []:
        ctype = st.get("codec_type")
        if ctype == "video" and not src_w:
            src_w = int(st.get("width") or 0)
            src_h = int(st.get("height") or 0)
            video_codec = str(st.get("codec_name") or "")
        elif ctype == "audio" and not audio_codec:
            audio_codec = str(st.get("codec_name") or "")

    duration = 0.0
    try:
        duration = float((data.get("format") or {}).get("duration") or 0.0)
    except (TypeError, ValueError):
        duration = 0.0

    if src_w <= 0 or src_h <= 0:
        raise HTTPException(status_code=400, detail="O arquivo não contém uma faixa de vídeo válida.")

    return {
        "width": src_w,
        "height": src_h,
        "duration": duration,
        "video_codec": video_codec,
        "audio_codec": audio_codec,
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
    except Exception:
        pass
    return copied


def _current_temp_c() -> Optional[float]:
    try:
        info = _get_battery_info()
        t = info.get("temperature_c") if isinstance(info, dict) else None
        return float(t) if t is not None else None
    except Exception:
        return None


def _public_job(job: Dict[str, Any]) -> Dict[str, Any]:
    return {
        "id": job["id"],
        "source_path": job["source_path"],
        "source_name": job["source_name"],
        "output_path": job["output_path"],
        "output_name": job["output_name"],
        "target": job["target"],
        "profile": job["profile"],
        "output_mode": job["output_mode"],
        "origin": job.get("origin", "manual"),
        "status": job["status"],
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


def get_status(include_config: bool = True) -> Dict[str, Any]:
    with _LOCK:
        jobs = [_public_job(j) for j in reversed(_load_jobs_unlocked())]
        active_job_id = _ACTIVE_JOB_ID
        thermal_paused = _THERMAL_PAUSED
    resp: Dict[str, Any] = {
        "active_job_id": active_job_id,
        "thermal_paused": thermal_paused,
        "battery_temp_c": _current_temp_c(),
        "ffmpeg_available": bool(shutil.which("ffmpeg") and shutil.which("ffprobe")),
        "jobs": jobs,
    }
    if include_config:
        resp["config"] = load_config()
    return resp


def enqueue_job(
    source_path: Path,
    target: str = "1080p",
    profile: str = "cinema",
    output_mode: str = "alongside",
    origin: str = "manual",
) -> Dict[str, Any]:
    if not shutil.which("ffmpeg") or not shutil.which("ffprobe"):
        raise HTTPException(status_code=500, detail="ffmpeg/ffprobe não está instalado no servidor.")

    src = source_path.resolve()
    if _is_forbidden(src):
        raise HTTPException(status_code=403, detail="Acesso a este caminho é bloqueado.")
    if not src.exists() or not src.is_file():
        raise HTTPException(status_code=404, detail="Vídeo não encontrado.")
    if src.suffix.lower() not in VIDEO_EXTENSIONS:
        raise HTTPException(status_code=400, detail="Formato de arquivo não suportado para upscaling.")

    target = (target or "1080p").lower()
    if target not in TARGET_SPECS:
        raise HTTPException(status_code=400, detail="Resolução alvo inválida (use 1080p, 1440p ou 4k).")
    profile = (profile or "cinema").lower()
    if profile not in PROFILE_SPECS:
        raise HTTPException(status_code=400, detail="Perfil inválido (use fast, cinema ou detail).")
    output_mode = (output_mode or "alongside").lower()
    if output_mode not in ("alongside", "subfolder"):
        raise HTTPException(status_code=400, detail="Destino inválido (use alongside ou subfolder).")

    info = probe_video(src)
    dims = compute_target_dims(info["width"], info["height"], target)
    if dims["already_target"]:
        raise HTTPException(
            status_code=400,
            detail=(
                f"Este vídeo já está em {info['width']}×{info['height']} "
                f"(igual ou acima de {TARGET_SPECS[target]['label']})."
            ),
        )

    output_path, tmp_path = _build_output_paths(
        src, target, output_mode, allow_suffix=(origin == "manual")
    )

    with _LOCK:
        jobs = _load_jobs_unlocked()
        for j in jobs:
            if (
                j.get("source_path") == str(src)
                and j.get("target") == target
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
            "output_mode": output_mode,
            "origin": origin,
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
        except Exception:
            pass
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


def clear_finished_jobs() -> Dict[str, Any]:
    with _LOCK:
        jobs = _load_jobs_unlocked()
        kept = [j for j in jobs if j.get("status") in ("running", "queued")]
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

    if not src.exists() or not src.is_file() or _is_forbidden(src):
        with _LOCK:
            job["status"] = "error"
            job["error"] = "Arquivo de origem não encontrado ou bloqueado."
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

    profile_spec = PROFILE_SPECS.get(job["profile"], PROFILE_SPECS["cinema"])
    vf = profile_spec["vf"].format(w=job["dst_w"], h=job["dst_h"])
    audio_codec = str(job.get("audio_codec") or "").lower()
    audio_args = ["-c:a", "copy"] if audio_codec == "aac" else ["-c:a", "aac", "-b:a", "192k", "-ac", "2"]

    cmd = [
        "ffmpeg",
        "-y",
        "-hide_banner",
        "-i",
        str(src),
        "-map",
        "0:v:0",
        "-map",
        "0:a:0?",
        "-vf",
        vf,
        "-c:v",
        "libx264",
        "-preset",
        profile_spec["preset"],
        "-crf",
        str(profile_spec["crf"]),
        "-threads",
        str(cfg["threads"]),
        *audio_args,
        "-movflags",
        "+faststart",
        "-progress",
        "pipe:1",
        "-nostats",
        str(tmp_path),
    ]

    _cleanup_tmp(str(tmp_path))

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
        except Exception:
            pass

    proc: Optional[subprocess.Popen] = None
    requeued_thermal = False
    cancelled = False
    last_temp_check = time.monotonic()
    duration = float(job.get("duration") or 0.0)
    crit_temp = float(cfg["max_temp_c"]) + 4.0

    try:
        proc = subprocess.Popen(
            cmd,
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            text=True,
            bufsize=1,
            preexec_fn=_lower_prio,
        )
        with _LOCK:
            _ACTIVE_PROC = proc

        assert proc.stdout is not None
        for raw_line in proc.stdout:
            line = raw_line.strip()
            if not line or "=" not in line:
                continue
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
                    except Exception:
                        pass
                    break
                cur_temp = _current_temp_c()
                if cur_temp is not None and cur_temp >= crit_temp:
                    requeued_thermal = True
                    try:
                        proc.send_signal(signal.SIGTERM)
                    except Exception:
                        pass
                    break

        try:
            rc = proc.wait(timeout=4.0)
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
            job["error"] = f"Falha ao executar ffmpeg: {exc}"
            job["eta_seconds"] = None
            job["finished_at"] = time.time()
            _save_jobs_unlocked()
        return
    finally:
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

    if rc == 0 and tmp_path.exists() and tmp_path.stat().st_size > 1024:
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
        _cleanup_tmp(str(tmp_path))
        with _LOCK:
            job["status"] = "error"
            job["eta_seconds"] = None
            job["error"] = f"ffmpeg encerrou com código {rc}."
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


def _worker_loop() -> None:
    while True:
        next_job: Optional[Dict[str, Any]] = None
        with _LOCK:
            for j in _load_jobs_unlocked():
                if j.get("status") == "queued":
                    next_job = j
                    break
        if next_job is None:
            _WAKE_EVENT.wait(timeout=15.0)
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
                j["status"] = "error"
                j["error"] = "Interrompido ao reiniciar o painel."
                j["eta_seconds"] = None
                j["finished_at"] = time.time()
                changed = True
        if changed:
            _save_jobs_unlocked()
    t = threading.Thread(target=_worker_loop, name="s9-upscaler", daemon=True)
    t.start()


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
