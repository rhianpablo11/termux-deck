import logging
logger = logging.getLogger(__name__)
import argparse
import os
import re
import shutil
import subprocess
import sys
import threading
import time
import uuid
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

from fastapi import HTTPException
from PIL import Image, ImageFilter, ImageOps

from . import upscaler
from .ai_models import AI_MODELS, ensure_ai_model, public_models_catalog, resolve_ai_model
from .config import DECK_DIR, load_json, save_json_atomic

IMAGE_EXTENSIONS = {".jpg", ".jpeg", ".png", ".webp", ".bmp"}
IMAGE_PREVIEW_DIR = (DECK_DIR / "cache" / "image_upscale_previews").resolve()
REMOTE_IMAGE_DIR = (DECK_DIR / "cache" / "remote_images").resolve()
MAX_OUT_DIM = 8192
_PREVIEW_TTL_SEC = 1800
_MAX_PREVIEWS = 12
_SAFE_ID_RE = re.compile(r"^[a-f0-9]{12}$")

_REMOTE_IMG_LOCK = threading.Lock()
_REMOTE_IMAGE_TASKS: Dict[str, Dict[str, Any]] = {}

_FORMAT_EXT = {
    "jpg": ".jpg",
    "jpeg": ".jpg",
    "png": ".png",
    "webp": ".webp",
}

_FORMAT_MIME = {
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".png": "image/png",
    ".webp": "image/webp",
}

IMAGE_PROFILES = {
    "fast": "Rápido",
    "photo": "Foto HD+",
    "ai": "IA Neural",
}


def _resolve_out_ext(src: Path, fmt: str) -> str:
    norm = (fmt or "same").strip().lower()
    if norm in _FORMAT_EXT:
        return _FORMAT_EXT[norm]
    src_ext = src.suffix.lower()
    if src_ext == ".jpeg":
        return ".jpg"
    if src_ext in (".jpg", ".png", ".webp"):
        return src_ext
    return ".png"


def _fmt_from_ext(ext: str) -> str:
    low = ext.lower()
    if low in (".jpg", ".jpeg"):
        return "jpg"
    if low == ".webp":
        return "webp"
    return "png"


def _has_alpha_channel(img: Image.Image) -> bool:
    if img.mode in ("RGBA", "LA"):
        return True
    if img.mode == "P" and "transparency" in img.info:
        return True
    return False


def _save_pil_atomic(img: Image.Image, dst: Path, fmt: str) -> None:
    ext = _FORMAT_EXT.get((fmt or "png").lower(), ".png")
    dst.parent.mkdir(parents=True, exist_ok=True)
    tmp = dst.parent / f".{dst.stem}.imgup.tmp.{uuid.uuid4().hex[:8]}{ext}"
    try:
        if ext == ".jpg":
            out_img = img.convert("RGB") if img.mode != "RGB" else img
            out_img.save(str(tmp), format="JPEG", quality=94, optimize=True, progressive=True)
        elif ext == ".webp":
            out_img = img if img.mode in ("RGB", "RGBA") else img.convert("RGBA" if _has_alpha_channel(img) else "RGB")
            out_img.save(str(tmp), format="WEBP", quality=92, method=4)
        else:
            out_img = img if img.mode in ("RGB", "RGBA", "L", "LA") else img.convert("RGBA" if _has_alpha_channel(img) else "RGB")
            out_img.save(str(tmp), format="PNG", optimize=True)
        os.replace(str(tmp), str(dst))
    except Exception:
        try:
            tmp.unlink(missing_ok=True)
        except OSError:
            pass
        raise


def probe_image(src: Path) -> Dict[str, Any]:
    if not src.is_file():
        raise HTTPException(status_code=404, detail="Imagem não encontrada.")
    try:
        file_size = src.stat().st_size
    except OSError as exc:
        raise HTTPException(status_code=500, detail=f"Erro ao ler arquivo: {exc}") from exc

    try:
        with Image.open(str(src)) as im:
            w, h = im.size
            exif_ori = 1
            try:
                exif = im.getexif()
                exif_ori = int(exif.get(274, 1) or 1)
            except Exception:
                exif_ori = 1
            if exif_ori in (5, 6, 7, 8):
                w, h = h, w
            fmt = str(im.format or src.suffix.lstrip(".")).upper()
            has_alpha = _has_alpha_channel(im)
    except Exception as exc:
        raise HTTPException(status_code=400, detail=f"Não foi possível abrir a imagem: {exc}") from exc

    if w <= 0 or h <= 0:
        raise HTTPException(status_code=400, detail="Dimensões de imagem inválidas.")
    return {
        "width": int(w),
        "height": int(h),
        "file_size": int(file_size),
        "has_alpha": bool(has_alpha),
        "format": fmt,
        "exif_ori": int(exif_ori),
    }


def _estimate_image_seconds(
    in_w: int,
    in_h: int,
    scale: int,
    profile: str,
    ai_model: str = "general_v3",
    has_alpha: bool = False,
) -> int:
    in_px = float(in_w * in_h)
    dst_px = in_px * float(scale * scale)
    if profile == "fast":
        return max(1, int(round(dst_px / 15_000_000.0)))
    if profile == "photo":
        return max(1, int(round(dst_px / 6_000_000.0)))
    spec = AI_MODELS.get(ai_model, AI_MODELS["general_v3"])
    l_mult = float(spec.get("local_mult", 0.56))
    passes = 1 if int(spec.get("scale", 4)) >= scale else 2
    base_pxs = 88_900.0 * l_mult
    alpha_mult = 1.85 if has_alpha else 1.0
    load_overhead = 4.0 if ai_model == "high_fidelity" else 2.0
    return max(2, int(round((in_px / max(1000.0, base_pxs)) * passes * alpha_mult + load_overhead)))


def _estimate_remote_image_seconds(
    in_w: int,
    in_h: int,
    scale: int,
    profile: str,
    worker: Optional[Dict[str, Any]],
    ai_model: str = "high_fidelity",
    has_alpha: bool = False,
) -> Optional[int]:
    if not worker:
        return None
    if profile != "ai":
        return 2
    ai_in_pxs = float(worker.get("ai_in_pxs") or 0.0)
    if ai_in_pxs <= 0:
        ai_in_pxs = 320_000.0
    spec = AI_MODELS.get(ai_model, AI_MODELS["high_fidelity"])
    r_mult = float(spec.get("remote_mult", 0.06))
    in_px = float(in_w * in_h)
    passes = 1 if int(spec.get("scale", 4)) >= scale else 2
    alpha_mult = 1.75 if has_alpha else 1.0
    load_overhead = 7.0 if ai_model == "high_fidelity" else 2.5
    return max(2, int(round((in_px / max(5000.0, ai_in_pxs * r_mult)) * passes * alpha_mult + load_overhead)))


def estimate_image(src: Path, is_vault: bool = False) -> Dict[str, Any]:
    resolved = src.resolve()
    upscaler._check_source_allowed(resolved, is_vault)
    if resolved.suffix.lower() not in IMAGE_EXTENSIONS:
        raise HTTPException(status_code=400, detail="Formato de imagem não suportado.")
    info = probe_image(resolved)
    ai = upscaler.ai_info()
    ai_ok = bool(ai["available"])
    online_workers = upscaler.list_online_workers(is_vault=None, only_enabled=False)
    best_dsp_worker = upscaler._best_online_worker(require_ai=False, is_vault=is_vault)
    best_ai_worker = upscaler._best_online_worker(require_ai=True, is_vault=is_vault)

    scales: Dict[str, Any] = {}
    for scale in (2, 4):
        dst_w = info["width"] * scale
        dst_h = info["height"] * scale
        dim_blocked = (
            f"A saída ({dst_w}×{dst_h}) ultrapassa o limite seguro de {MAX_OUT_DIM}px no lado maior."
            if max(dst_w, dst_h) > MAX_OUT_DIM
            else None
        )
        profiles: Dict[str, Any] = {}
        for prof in ("ai", "photo", "fast"):
            local_blocked = dim_blocked
            if prof == "ai" and not ai_ok and not local_blocked:
                local_blocked = "IA Neural (NCNN/Real-ESRGAN) não está instalada neste servidor."
            w_pick = best_ai_worker if prof == "ai" else best_dsp_worker
            remote_blocked = dim_blocked
            if not remote_blocked and not w_pick:
                remote_blocked = "Nenhum Worker PC compatível online."
            local_model = resolve_ai_model("auto", "image", on_remote_worker=False)
            remote_model = resolve_ai_model("auto", "image", on_remote_worker=True)
            has_a = bool(info.get("has_alpha"))
            prof_entry: Dict[str, Any] = {
                "seconds": (
                    _estimate_image_seconds(info["width"], info["height"], scale, prof, local_model, has_a)
                    if not local_blocked
                    else 0
                ),
                "blocked": local_blocked,
                "remote_seconds": (
                    _estimate_remote_image_seconds(info["width"], info["height"], scale, prof, w_pick, remote_model, has_a)
                    if not remote_blocked
                    else None
                ),
                "remote_blocked": remote_blocked,
                "remote_worker_name": str(w_pick.get("name") or "") if w_pick else "",
            }
            if prof == "ai":
                m_sec: Dict[str, int] = {}
                rm_sec: Dict[str, Optional[int]] = {}
                for mk in ("auto", "high_fidelity", "general_v3", "lsdir_compact", "anime_fast"):
                    lm = resolve_ai_model(mk, "image", on_remote_worker=False)
                    rm = resolve_ai_model(mk, "image", on_remote_worker=True)
                    m_sec[mk] = (
                        _estimate_image_seconds(info["width"], info["height"], scale, "ai", lm, has_a)
                        if not local_blocked
                        else 0
                    )
                    rm_sec[mk] = (
                        _estimate_remote_image_seconds(info["width"], info["height"], scale, "ai", w_pick, rm, has_a)
                        if not remote_blocked
                        else None
                    )
                prof_entry["model_seconds"] = m_sec
                prof_entry["remote_model_seconds"] = rm_sec
            profiles[prof] = prof_entry
        scales[str(scale)] = {
            "dst_w": dst_w,
            "dst_h": dst_h,
            "dst_res": f"{dst_w}×{dst_h}",
            "blocked": dim_blocked,
            "profiles": profiles,
        }

    return {
        "width": info["width"],
        "height": info["height"],
        "orig_res": f"{info['width']}×{info['height']}",
        "file_size": info["file_size"],
        "has_alpha": info["has_alpha"],
        "format": info["format"],
        "ai_available": ai_ok,
        "ai_device": str(ai.get("device") or ""),
        "online_workers": online_workers,
        "models": public_models_catalog("image"),
        "scales": scales,
    }


def _upscale_image_dsp(src: Path, dst: Path, scale: int, profile: str, fmt: str) -> Tuple[str, str]:
    with Image.open(str(src)) as raw:
        img = ImageOps.exif_transpose(raw)
        orig_w, orig_h = img.size
        dst_w, dst_h = orig_w * scale, orig_h * scale
        keep_alpha = fmt in ("png", "webp") and _has_alpha_channel(img)
        alpha_up: Optional[Image.Image] = None
        if keep_alpha:
            rgba = img.convert("RGBA")
            alpha_up = rgba.getchannel("A").resize((dst_w, dst_h), Image.Resampling.LANCZOS)
            work = rgba.convert("RGB")
        else:
            work = img.convert("RGB")

        if profile == "photo":
            try:
                import cv2  # type: ignore
                import numpy as np  # type: ignore

                bgr = np.array(work, dtype=np.uint8)[:, :, ::-1]
                denoised = cv2.bilateralFilter(bgr, 5, 22, 22)
                work = Image.fromarray(denoised[:, :, ::-1])
            except Exception:
                soft = work.filter(ImageFilter.MedianFilter(3))
                work = Image.blend(work, soft, 0.25)
            up = work.resize((dst_w, dst_h), Image.Resampling.LANCZOS)
            up = up.filter(ImageFilter.UnsharpMask(radius=1.4, percent=120, threshold=3))
        else:
            up = work.resize((dst_w, dst_h), Image.Resampling.LANCZOS)
            up = up.filter(ImageFilter.UnsharpMask(radius=1.0, percent=85, threshold=3))

        if alpha_up is not None:
            import numpy as np  # type: ignore

            alpha_up = alpha_up.filter(ImageFilter.UnsharpMask(radius=1.2, percent=140, threshold=2))
            rgba_arr = np.array(up.convert("RGB"), dtype=np.uint8, copy=True)
            a_arr = np.array(alpha_up, dtype=np.uint8)
            rgba_arr[a_arr == 0] = 0
            up = Image.fromarray(np.dstack((rgba_arr, a_arr)), mode="RGBA")

        _save_pil_atomic(up, dst, fmt)
    return f"{orig_w}×{orig_h}", f"{dst_w}×{dst_h}"


def _run_ai_subprocess(
    src: Path, dst: Path, scale: int, fmt: str, threads: int = 4, ai_model: str = "general_v3"
) -> None:
    backend_dir = str(Path(__file__).resolve().parent.parent)
    env = os.environ.copy()
    env["PYTHONPATH"] = backend_dir + (":" + env["PYTHONPATH"] if env.get("PYTHONPATH") else "")
    cmd = [
        sys.executable,
        "-m",
        "s9_deck.image_upscaler",
        "--input",
        str(src),
        "--output",
        str(dst),
        "--scale",
        str(scale),
        "--fmt",
        fmt,
        "--threads",
        str(max(1, min(4, threads))),
        "--tile",
        "256",
        "--model",
        ai_model,
    ]
    def _lower_priority() -> None:
        if hasattr(os, "nice"):
            try:
                os.nice(10)
            except OSError:
                pass

    with upscaler._GPU_LOCK:
        res = subprocess.run(
            cmd,
            capture_output=True,
            text=True,
            timeout=180.0,
            env=env,
            preexec_fn=_lower_priority if hasattr(os, "nice") else None,
            check=False,
        )
    if res.returncode != 0 or not dst.is_file() or dst.stat().st_size == 0:
        msg = (res.stdout or "").strip() or (res.stderr or "").strip()
        msg = msg[-260:] if msg else f"Código de saída {res.returncode}"
        raise HTTPException(status_code=500, detail=f"Falha na IA ao ampliar imagem: {msg}")


# ---- Remote PC Worker Image Queue (zero-trace, Priority 0) ----

def claim_remote_image_task(
    worker_id: str, worker_name: str, allow_vault: bool, has_ai: bool
) -> Optional[Dict[str, Any]]:
    with _REMOTE_IMG_LOCK:
        candidates = sorted(
            [t for t in _REMOTE_IMAGE_TASKS.values() if t["status"] == "queued"],
            key=lambda x: x["created_at"],
        )
        for t in candidates:
            if t["vault"] and not allow_vault:
                continue
            if t["profile"] == "ai" and not has_ai:
                continue
            src = Path(t["source_path"])
            if not src.is_file():
                t["status"] = "error"
                t["error"] = "Imagem de origem não encontrada."
                t["event"].set()
                continue
            t["status"] = "running"
            t["assigned_worker_id"] = worker_id
            t["assigned_worker_name"] = worker_name
            t["started_at"] = time.time()
            return {
                "kind": "image",
                "job_id": t["id"],
                "display_name": f"image-{t['id']}",
                "vault": bool(t["vault"]),
                "input_ext": src.suffix.lower() or ".png",
                "scale": int(t["scale"]),
                "profile": str(t["profile"]),
                "ai_model": str(t["ai_model"]),
                "fmt": str(t["fmt"]),
                "exif_ori": int(t["exif_ori"]),
                "file_size": int(src.stat().st_size),
            }
    return None


def worker_get_image_input(worker_id: str, task_id: str) -> Path:
    with _REMOTE_IMG_LOCK:
        t = _REMOTE_IMAGE_TASKS.get(task_id)
        if not t:
            raise HTTPException(status_code=404, detail="Tarefa de imagem não encontrada.")
        if t.get("assigned_worker_id") != worker_id or t.get("status") != "running":
            raise HTTPException(status_code=403, detail="Esta imagem não pertence a este worker.")
        src = Path(str(t["source_path"]))
    upscaler._check_source_allowed(src, bool(t["vault"]))
    if not src.is_file():
        raise HTTPException(status_code=404, detail="Imagem de origem não encontrada.")
    return src


def worker_prepare_image_upload(worker_id: str, task_id: str) -> Tuple[Path, int]:
    with _REMOTE_IMG_LOCK:
        t = _REMOTE_IMAGE_TASKS.get(task_id)
        if not t:
            raise HTTPException(status_code=404, detail="Tarefa de imagem não encontrada.")
        if t.get("assigned_worker_id") != worker_id or t.get("status") != "running":
            raise HTTPException(status_code=403, detail="Esta imagem não pertence a este worker.")
        tmp_up = Path(str(t["tmp_up"]))
        tmp_up.parent.mkdir(parents=True, exist_ok=True)
        try:
            free_bytes = shutil.disk_usage(str(tmp_up.parent)).free
        except OSError:
            free_bytes = 256 * 1024 * 1024
        return tmp_up, free_bytes


def worker_complete_image_upload(worker_id: str, task_id: str) -> Dict[str, Any]:
    with _REMOTE_IMG_LOCK:
        t = _REMOTE_IMAGE_TASKS.get(task_id)
        if not t:
            raise HTTPException(status_code=404, detail="Tarefa de imagem não encontrada.")
        if t.get("assigned_worker_id") != worker_id or t.get("status") != "running":
            raise HTTPException(status_code=403, detail="Esta imagem não pertence a este worker.")
        tmp_up = Path(str(t["tmp_up"]))
        if not tmp_up.is_file() or tmp_up.stat().st_size < 100:
            tmp_up.unlink(missing_ok=True)
            t["status"] = "error"
            t["error"] = "Imagem enviada está vazia."
            t["event"].set()
            raise HTTPException(status_code=400, detail="Imagem enviada está vazia.")
        t["status"] = "done"
        t["event"].set()
    return {"ok": True, "task_id": task_id}


def worker_fail_image(worker_id: str, task_id: str, error: str) -> Dict[str, Any]:
    with _REMOTE_IMG_LOCK:
        t = _REMOTE_IMAGE_TASKS.get(task_id)
        if not t:
            raise HTTPException(status_code=404, detail="Tarefa de imagem não encontrada.")
        if t.get("assigned_worker_id") != worker_id:
            raise HTTPException(status_code=403, detail="Esta imagem não pertence a este worker.")
        tmp_up = Path(str(t["tmp_up"]))
        tmp_up.unlink(missing_ok=True)
        t["status"] = "error"
        t["error"] = (error or "Falha no Worker externo.").strip()[:300]
        t["event"].set()
    return {"ok": True, "status": "error"}


def _run_image_on_remote_worker(
    src: Path,
    dst: Path,
    scale: int,
    profile: str,
    ai_model: str,
    out_fmt: str,
    exif_ori: int,
    is_vault: bool,
    timeout: float = 120.0,
) -> str:
    REMOTE_IMAGE_DIR.mkdir(parents=True, exist_ok=True)
    try:
        os.chmod(REMOTE_IMAGE_DIR, 0o700)
    except OSError:
        pass
    tid = uuid.uuid4().hex[:12]
    tmp_up = REMOTE_IMAGE_DIR / f"{tid}.out.{out_fmt}"
    evt = threading.Event()
    task: Dict[str, Any] = {
        "id": tid,
        "source_path": str(src),
        "vault": bool(is_vault),
        "scale": int(scale),
        "profile": str(profile),
        "ai_model": str(ai_model),
        "fmt": str(out_fmt),
        "exif_ori": int(exif_ori),
        "tmp_up": str(tmp_up),
        "status": "queued",
        "assigned_worker_id": None,
        "assigned_worker_name": "",
        "error": None,
        "created_at": time.time(),
        "event": evt,
    }
    with _REMOTE_IMG_LOCK:
        _REMOTE_IMAGE_TASKS[tid] = task
    try:
        signaled = evt.wait(timeout=timeout)
        with _REMOTE_IMG_LOCK:
            st = task["status"]
            err = task["error"]
            w_name = str(task.get("assigned_worker_name") or "Worker PC")
        if not signaled:
            raise HTTPException(
                status_code=504,
                detail="Tempo esgotado aguardando o Worker PC processar a imagem.",
            )
        if st != "done" or not tmp_up.is_file():
            raise HTTPException(
                status_code=500,
                detail=f"Worker PC falhou na imagem: {err or 'erro desconhecido'}",
            )
        dst.parent.mkdir(parents=True, exist_ok=True)
        os.replace(str(tmp_up), str(dst))
        return w_name
    finally:
        with _REMOTE_IMG_LOCK:
            _REMOTE_IMAGE_TASKS.pop(tid, None)
        try:
            tmp_up.unlink(missing_ok=True)
        except OSError:
            pass


def _cleanup_old_previews() -> None:
    if not IMAGE_PREVIEW_DIR.is_dir():
        return
    now = time.time()
    items: List[Tuple[float, Path]] = []
    for d in IMAGE_PREVIEW_DIR.iterdir():
        if not d.is_dir() or not _SAFE_ID_RE.match(d.name):
            continue
        mf = d / "meta.json"
        created = d.stat().st_mtime
        if mf.is_file():
            meta = load_json(mf, {})
            created = float(meta.get("created_at") or created)
        if now - created > _PREVIEW_TTL_SEC:
            shutil.rmtree(d, ignore_errors=True)
        else:
            items.append((created, d))
    items.sort(key=lambda x: x[0], reverse=True)
    for _ts, d in items[_MAX_PREVIEWS:]:
        shutil.rmtree(d, ignore_errors=True)


def _public_preview(meta: Dict[str, Any]) -> Dict[str, Any]:
    is_v = bool(meta.get("vault", False))
    pid = str(meta.get("preview_id") or "")
    return {
        "preview_id": pid,
        "source_name": str(meta.get("source_name") or ""),
        "source_path": "" if is_v else str(meta.get("source_path") or ""),
        "vault": is_v,
        "vault_rel_path": str(meta.get("vault_rel_path") or "") if is_v else "",
        "scale": int(meta.get("scale") or 2),
        "profile": str(meta.get("profile") or "ai"),
        "ai_model": str(meta.get("ai_model") or "auto"),
        "worker_name": str(meta.get("worker_name") or ""),
        "fmt": str(meta.get("fmt") or "same"),
        "orig_res": str(meta.get("orig_res") or ""),
        "dst_res": str(meta.get("dst_res") or ""),
        "orig_bytes": int(meta.get("orig_bytes") or 0),
        "up_bytes": int(meta.get("up_bytes") or 0),
        "elapsed_seconds": round(float(meta.get("elapsed_seconds") or 0.0), 2),
        "orig_url": f"/api/upscaler/image/preview/{pid}/orig",
        "up_url": f"/api/upscaler/image/preview/{pid}/up",
        "created_at": float(meta.get("created_at") or 0.0),
    }


def _validate_image_request(
    src: Path,
    scale: int,
    profile: str,
    is_vault: bool,
    execution_target: str = "auto",
) -> Tuple[Dict[str, Any], bool]:
    if src.suffix.lower() not in IMAGE_EXTENSIONS:
        raise HTTPException(status_code=400, detail="Formato de imagem não suportado.")
    if scale not in (2, 4):
        raise HTTPException(status_code=400, detail="Escala deve ser 2 ou 4.")
    if profile not in IMAGE_PROFILES:
        raise HTTPException(status_code=400, detail="Perfil deve ser 'ai', 'photo' ou 'fast'.")
    exec_t = (execution_target or "auto").strip().lower()
    if exec_t not in ("auto", "local", "remote"):
        raise HTTPException(status_code=400, detail="Destino de processamento inválido.")
    upscaler._check_source_allowed(src, is_vault)
    info = probe_image(src)
    dst_w, dst_h = info["width"] * scale, info["height"] * scale
    if max(dst_w, dst_h) > MAX_OUT_DIM:
        raise HTTPException(
            status_code=400,
            detail=f"Saída ({dst_w}×{dst_h}) ultrapassa o limite seguro de {MAX_OUT_DIM}px.",
        )
    has_remote = upscaler._best_online_worker(require_ai=(profile == "ai"), is_vault=is_vault) is not None
    if exec_t == "remote":
        if not has_remote:
            raise HTTPException(
                status_code=400,
                detail="Nenhum Worker PC compatível está online no momento.",
            )
        return info, True
    if exec_t == "auto" and has_remote:
        return info, True
    if profile == "ai" and not upscaler.ai_info()["available"]:
        raise HTTPException(
            status_code=400,
            detail="IA Neural (NCNN/Real-ESRGAN) não está instalada neste servidor.",
        )
    return info, False


def create_image_preview(
    source_path: Path,
    scale: int = 2,
    profile: str = "ai",
    fmt: str = "same",
    ai_model: str = "auto",
    execution_target: str = "auto",
    is_vault: bool = False,
    vault_rel_path: str = "",
) -> Dict[str, Any]:
    src = source_path.resolve()
    profile = (profile or "ai").strip().lower()
    fmt = (fmt or "same").strip().lower()
    info, use_remote = _validate_image_request(src, int(scale), profile, is_vault, execution_target)
    resolved_model = resolve_ai_model(ai_model, "image", on_remote_worker=use_remote)

    _cleanup_old_previews()
    IMAGE_PREVIEW_DIR.mkdir(parents=True, exist_ok=True)
    try:
        os.chmod(IMAGE_PREVIEW_DIR, 0o700)
    except OSError:
        pass

    pid = uuid.uuid4().hex[:12]
    pdir = IMAGE_PREVIEW_DIR / pid
    pdir.mkdir(parents=True, exist_ok=True)
    try:
        os.chmod(pdir, 0o700)
    except OSError:
        pass

    out_ext = _resolve_out_ext(src, fmt)
    out_fmt = _fmt_from_ext(out_ext)
    orig_ext = ".png" if info["has_alpha"] else ".jpg"
    orig_fmt = _fmt_from_ext(orig_ext)
    orig_file = pdir / f"orig{orig_ext}"
    up_file = pdir / f"up{out_ext}"

    t0 = time.monotonic()
    worker_name = ""
    try:
        with Image.open(str(src)) as raw:
            norm = ImageOps.exif_transpose(raw)
            _save_pil_atomic(norm, orig_file, orig_fmt)

        cfg = upscaler.load_config()
        if use_remote:
            worker_name = _run_image_on_remote_worker(
                src, up_file, int(scale), profile, resolved_model, out_fmt, int(info.get("exif_ori", 1)), is_vault
            )
            orig_res = f"{info['width']}×{info['height']}"
            dst_res = f"{info['width'] * int(scale)}×{info['height'] * int(scale)}"
        elif profile == "ai":
            _run_ai_subprocess(
                src, up_file, int(scale), out_fmt, threads=int(cfg.get("threads", 4)), ai_model=resolved_model
            )
            orig_res = f"{info['width']}×{info['height']}"
            dst_res = f"{info['width'] * int(scale)}×{info['height'] * int(scale)}"
        else:
            orig_res, dst_res = _upscale_image_dsp(src, up_file, int(scale), profile, out_fmt)

        elapsed = time.monotonic() - t0
        meta: Dict[str, Any] = {
            "preview_id": pid,
            "source_path": str(src),
            "source_name": src.name,
            "vault": bool(is_vault),
            "vault_rel_path": vault_rel_path if is_vault else "",
            "scale": int(scale),
            "profile": profile,
            "ai_model": resolved_model,
            "execution_target": execution_target,
            "worker_name": worker_name,
            "fmt": fmt,
            "orig_res": orig_res,
            "dst_res": dst_res,
            "orig_bytes": info["file_size"],
            "up_bytes": up_file.stat().st_size,
            "orig_ext": orig_ext,
            "up_ext": out_ext,
            "elapsed_seconds": round(elapsed, 2),
            "created_at": time.time(),
        }
        save_json_atomic(pdir / "meta.json", meta, mode=0o600)
        return _public_preview(meta)
    except Exception:
        shutil.rmtree(pdir, ignore_errors=True)
        raise


def get_image_preview_meta_and_file(preview_id: str, side: str) -> Tuple[Dict[str, Any], Path]:
    if not _SAFE_ID_RE.match(preview_id or ""):
        raise HTTPException(status_code=400, detail="ID de prévia inválido.")
    if side not in ("orig", "up"):
        raise HTTPException(status_code=400, detail="Lado inválido (use orig ou up).")
    pdir = IMAGE_PREVIEW_DIR / preview_id
    mf = pdir / "meta.json"
    if not mf.is_file():
        raise HTTPException(status_code=404, detail="Prévia expirada ou não encontrada.")
    meta = load_json(mf, {})
    ext = str(meta.get("orig_ext") if side == "orig" else meta.get("up_ext") or ".png")
    target = pdir / f"{side}{ext}"
    if not target.is_file():
        raise HTTPException(status_code=404, detail="Arquivo de prévia não encontrado.")
    return meta, target


def get_image_preview_meta(preview_id: str) -> Dict[str, Any]:
    if not _SAFE_ID_RE.match(preview_id or ""):
        raise HTTPException(status_code=400, detail="ID de prévia inválido.")
    mf = IMAGE_PREVIEW_DIR / preview_id / "meta.json"
    if not mf.is_file():
        raise HTTPException(status_code=404, detail="Prévia não encontrada.")
    return load_json(mf, {})


def delete_image_preview(preview_id: str) -> Dict[str, Any]:
    if not _SAFE_ID_RE.match(preview_id or ""):
        raise HTTPException(status_code=400, detail="ID de prévia inválido.")
    pdir = IMAGE_PREVIEW_DIR / preview_id
    if pdir.is_dir():
        shutil.rmtree(pdir, ignore_errors=True)
        return {"deleted": True, "preview_id": preview_id}
    return {"deleted": False, "preview_id": preview_id}


def _build_image_output_path(
    src: Path, scale: int, profile: str, out_ext: str, output_mode: str
) -> Path:
    suffix_kind = "IA" if profile == "ai" else "HD+"
    tag = f"[{scale}x-{suffix_kind}]"
    dest_dir = src.parent / "Upscaled" if output_mode == "subfolder" else src.parent
    dest_dir.mkdir(parents=True, exist_ok=True)
    base = f"{src.stem} {tag}"
    candidate = dest_dir / f"{base}{out_ext}"
    if candidate.exists():
        for idx in range(2, 100):
            nxt = dest_dir / f"{base} ({idx}){out_ext}"
            if not nxt.exists():
                candidate = nxt
                break
    return candidate


def apply_image_upscale(
    source_path: Path,
    scale: int = 2,
    profile: str = "ai",
    fmt: str = "same",
    output_mode: str = "alongside",
    preview_id: Optional[str] = None,
    ai_model: str = "auto",
    execution_target: str = "auto",
    is_vault: bool = False,
) -> Dict[str, Any]:
    src = source_path.resolve()
    profile = (profile or "ai").strip().lower()
    fmt = (fmt or "same").strip().lower()
    output_mode = (output_mode or "alongside").strip().lower()
    if output_mode not in ("alongside", "subfolder"):
        raise HTTPException(status_code=400, detail="Destino inválido.")
    info, use_remote = _validate_image_request(src, int(scale), profile, is_vault, execution_target)
    resolved_model = resolve_ai_model(ai_model, "image", on_remote_worker=use_remote)

    out_ext = _resolve_out_ext(src, fmt)
    out_fmt = _fmt_from_ext(out_ext)
    output_path = _build_image_output_path(src, int(scale), profile, out_ext, output_mode)

    cfg = upscaler.load_config()
    min_free_bytes = float(cfg.get("min_free_gb", 1.5)) * (1024 ** 3)
    try:
        free_bytes = shutil.disk_usage(str(output_path.parent)).free
    except OSError:
        free_bytes = min_free_bytes + 1
    if free_bytes < min_free_bytes:
        raise HTTPException(status_code=507, detail="Espaço em disco insuficiente.")

    t0 = time.monotonic()
    reused = False
    tmp_path = output_path.parent / f".{output_path.stem}.imgup.tmp.{uuid.uuid4().hex[:8]}{out_ext}"
    try:
        if preview_id and _SAFE_ID_RE.match(preview_id):
            mf = IMAGE_PREVIEW_DIR / preview_id / "meta.json"
            if mf.is_file():
                meta = load_json(mf, {})
                cand = IMAGE_PREVIEW_DIR / preview_id / f"up{meta.get('up_ext', out_ext)}"
                model_ok = (ai_model or "auto").lower() == "auto" or str(meta.get("ai_model") or "") == resolved_model
                if (
                    cand.is_file()
                    and str(meta.get("source_path")) == str(src)
                    and int(meta.get("scale") or 0) == int(scale)
                    and str(meta.get("profile") or "") == profile
                    and str(meta.get("fmt") or "") == fmt
                    and model_ok
                    and bool(meta.get("vault", False)) == bool(is_vault)
                ):
                    shutil.copy2(str(cand), str(tmp_path))
                    os.replace(str(tmp_path), str(output_path))
                    reused = True

        if not reused:
            if use_remote:
                _run_image_on_remote_worker(
                    src, tmp_path, int(scale), profile, resolved_model, out_fmt, int(info.get("exif_ori", 1)), is_vault
                )
            elif profile == "ai":
                _run_ai_subprocess(
                    src, tmp_path, int(scale), out_fmt, threads=int(cfg.get("threads", 4)), ai_model=resolved_model
                )
            else:
                _upscale_image_dsp(src, tmp_path, int(scale), profile, out_fmt)
            os.replace(str(tmp_path), str(output_path))
    except Exception:
        try:
            tmp_path.unlink(missing_ok=True)
        except OSError:
            pass
        raise

    return {
        "output_path": str(output_path),
        "output_name": output_path.name,
        "output_bytes": int(output_path.stat().st_size),
        "orig_res": f"{info['width']}×{info['height']}",
        "dst_res": f"{info['width'] * int(scale)}×{info['height'] * int(scale)}",
        "elapsed_seconds": round(time.monotonic() - t0, 2),
        "reused_preview": reused,
    }


def _pick_ai_model(scale: int) -> Tuple[Path, Path, int]:
    if scale == 4:
        for base in ("realesrgan-x4plus", "realesr-animevideov3-x4"):
            p = AI_MODEL_DIR / f"{base}.param"
            b = AI_MODEL_DIR / f"{base}.bin"
            if p.is_file() and b.is_file():
                return p, b, 4
    p2 = AI_MODEL_DIR / "realesr-animevideov3-x2.param"
    b2 = AI_MODEL_DIR / "realesr-animevideov3-x2.bin"
    return p2, b2, 2


def _infer_tile_ncnn(net, tile_bgr, ncnn_mod, np_mod):
    th, tw = tile_bgr.shape[:2]
    mat_in = ncnn_mod.Mat.from_pixels(tile_bgr, ncnn_mod.Mat.PixelType.PIXEL_BGR2RGB, tw, th)
    mat_in.substract_mean_normalize([], [1.0 / 255.0, 1.0 / 255.0, 1.0 / 255.0])
    ex = net.create_extractor()
    ex.input("data", mat_in)
    ret, mat_out = ex.extract("output")
    if ret != 0:
        raise RuntimeError(f"NCNN extract failed with code {ret}")
    arr = np_mod.array(mat_out, copy=False)
    return np_mod.clip(arr.transpose(1, 2, 0)[:, :, ::-1] * 255.0 + 0.5, 0, 255).astype(
        np_mod.uint8
    )


def _upscale_array_tiled(net, img_bgr, model_scale: int, tile_size: int, pad: int, ncnn_mod, np_mod):
    h, w = img_bgr.shape[:2]
    if w <= tile_size and h <= tile_size:
        return _infer_tile_ncnn(net, img_bgr, ncnn_mod, np_mod)
    out = np_mod.empty((h * model_scale, w * model_scale, 3), dtype=np_mod.uint8)
    for y in range(0, h, tile_size):
        for x in range(0, w, tile_size):
            x0 = max(0, x - pad)
            y0 = max(0, y - pad)
            x1 = min(w, x + tile_size + pad)
            y1 = min(h, y + tile_size + pad)
            crop = np_mod.ascontiguousarray(img_bgr[y0:y1, x0:x1])
            sr = _infer_tile_ncnn(net, crop, ncnn_mod, np_mod)
            px0 = (x - x0) * model_scale
            py0 = (y - y0) * model_scale
            px1 = px0 + min(tile_size, w - x) * model_scale
            py1 = py0 + min(tile_size, h - y) * model_scale
            out[
                y * model_scale : y * model_scale + (py1 - py0),
                x * model_scale : x * model_scale + (px1 - px0),
            ] = sr[py0:py1, px0:px1]
    return out


def _cli_main() -> int:
    import ncnn  # type: ignore
    import numpy as np  # type: ignore

    ap = argparse.ArgumentParser()
    ap.add_argument("--input", required=True)
    ap.add_argument("--output", required=True)
    ap.add_argument("--scale", type=int, choices=(2, 4), default=2)
    ap.add_argument("--fmt", choices=("jpg", "png", "webp"), default="png")
    ap.add_argument("--threads", type=int, default=4)
    ap.add_argument("--tile", type=int, default=256)
    ap.add_argument("--model", default="general_v3")
    args = ap.parse_args()

    try:
        param_path, bin_path, model_scale = ensure_ai_model(args.model)
    except Exception as exc:
        print(f"Modelo NCNN ausente: {exc}", file=sys.stderr)
        return 2
    eff_tile = min(args.tile, 160) if model_scale == 4 else args.tile

    use_vk = False
    try:
        for i in range(ncnn.get_gpu_count()):
            name = str(ncnn.get_gpu_info(i).device_name() or "").lower()
            if name and "llvmpipe" not in name and "swiftshader" not in name:
                use_vk = True
                break
    except Exception as _exc:
        logger.debug("Ignored exception in %s: %s", __name__, _exc)

    net = ncnn.Net()
    net.opt.use_vulkan_compute = use_vk
    net.opt.use_fp16_packed = True
    net.opt.use_fp16_storage = not use_vk
    net.opt.use_fp16_arithmetic = not use_vk
    net.opt.num_threads = max(1, min(6, args.threads))
    if net.load_param(str(param_path)) != 0 or net.load_model(str(bin_path)) != 0:
        print("Falha ao carregar modelo NCNN.", file=sys.stderr)
        return 3

    with Image.open(args.input) as raw:
        im = ImageOps.exif_transpose(raw)
        orig_w, orig_h = im.size
        dst_w, dst_h = orig_w * args.scale, orig_h * args.scale
        keep_alpha = args.fmt in ("png", "webp") and _has_alpha_channel(im)
        alpha_np: Optional[Any] = None
        if keep_alpha:
            rgba = im.convert("RGBA")
            alpha_cand = np.array(rgba.getchannel("A"), dtype=np.uint8)
            rgb_arr = np.array(rgba.convert("RGB"), dtype=np.uint8, copy=True)
            if int(alpha_cand.min()) < 255:
                alpha_np = alpha_cand
                # Fill fully transparent pixels with visible mean RGB so Real-ESRGAN avoids dark halos
                vis_mask = alpha_np > 16
                if bool(vis_mask.any()):
                    mean_rgb = rgb_arr[vis_mask].mean(axis=0).astype(np.uint8)
                    rgb_arr[alpha_np == 0] = mean_rgb
                else:
                    rgb_arr[alpha_np == 0] = 0
            rgb = Image.fromarray(rgb_arr, mode="RGB")
        else:
            rgb = im.convert("RGB")

    bgr = np.ascontiguousarray(np.array(rgb, dtype=np.uint8)[:, :, ::-1])
    passes = 1 if (model_scale >= args.scale) else 2
    cur = bgr
    for _ in range(passes):
        cur = _upscale_array_tiled(net, cur, model_scale, eff_tile, 8, ncnn, np)

    out_rgb = cur[:, :, ::-1]
    out_img = Image.fromarray(out_rgb)
    if out_img.size != (dst_w, dst_h):
        out_img = out_img.resize((dst_w, dst_h), Image.Resampling.LANCZOS)

    if alpha_np is not None:
        # Upscale Alpha channel through the SAME AI model so sticker/text/logo edges are crisp!
        alpha_bgr = np.ascontiguousarray(np.repeat(alpha_np[:, :, None], 3, axis=2))
        cur_a = alpha_bgr
        for _ in range(passes):
            cur_a = _upscale_array_tiled(net, cur_a, model_scale, eff_tile, 8, ncnn, np)
        alpha_up = Image.fromarray(cur_a[:, :, 0], mode="L")
        if alpha_up.size != (dst_w, dst_h):
            alpha_up = alpha_up.resize((dst_w, dst_h), Image.Resampling.LANCZOS)
        rgb_out_arr = np.array(out_img.convert("RGB"), dtype=np.uint8, copy=True)
        a_out_arr = np.array(alpha_up, dtype=np.uint8)
        # Zero RGB under fully transparent pixels to remove fringe & shrink PNG size drastically
        rgb_out_arr[a_out_arr == 0] = 0
        out_img = Image.fromarray(np.dstack((rgb_out_arr, a_out_arr)), mode="RGBA")

    _save_pil_atomic(out_img, Path(args.output), args.fmt)
    return 0


if __name__ == "__main__":
    sys.exit(_cli_main())
