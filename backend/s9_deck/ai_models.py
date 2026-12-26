import os
import threading
import urllib.request
from pathlib import Path
from typing import Any, Dict, List, Tuple

from .config import DECK_DIR

AI_MODEL_DIR = DECK_DIR / "models" / "upscaler"
_DOWNLOAD_LOCK = threading.Lock()

AI_MODELS: Dict[str, Dict[str, Any]] = {
    "lsdir_compact": {
        "key": "lsdir_compact",
        "base": "4xLSDIRCompactC3",
        "scale": 4,
        "size_mb": 1.2,
        "label": "Realista Leve",
        "desc": "Rápido para vídeos no celular",
        "url_base": "https://raw.githubusercontent.com/upscayl/custom-models/main/models/4xLSDIRCompactC3",
        "tile": 160,
        "images_only": False,
        "local_mult": 0.80,
        "remote_mult": 0.45,
    },
    "general_v3": {
        "key": "general_v3",
        "base": "RealESRGAN_General_x4_v3",
        "scale": 4,
        "size_mb": 2.3,
        "label": "Realista Padrão",
        "desc": "Melhor p/ vídeos no PC e fotos no celular",
        "url_base": "https://raw.githubusercontent.com/upscayl/custom-models/main/models/RealESRGAN_General_x4_v3",
        "tile": 160,
        "images_only": False,
        "local_mult": 0.56,
        "remote_mult": 0.75,
    },
    "high_fidelity": {
        "key": "high_fidelity",
        "base": "high-fidelity-4x",
        "scale": 4,
        "size_mb": 31.9,
        "label": "Máximo Detalhe",
        "desc": "Fotos em altíssima fidelidade (ideal no PC)",
        "url_base": "https://raw.githubusercontent.com/upscayl/upscayl/main/resources/models/high-fidelity-4x",
        "tile": 160,
        "images_only": True,
        "local_mult": 0.05,
        "remote_mult": 0.06,
    },
    "anime_fast": {
        "key": "anime_fast",
        "base": "realesr-animevideov3-x2",
        "scale": 2,
        "size_mb": 1.2,
        "label": "Anime / Rápido",
        "desc": "Animações ou velocidade máxima",
        "url_base": "",
        "tile": 256,
        "images_only": False,
        "local_mult": 1.0,
        "remote_mult": 1.0,
    },
}


def resolve_ai_model(
    requested: str, media_kind: str = "video", on_remote_worker: bool = False
) -> str:
    req = (requested or "auto").strip().lower()
    if req in AI_MODELS:
        if media_kind == "video" and AI_MODELS[req]["images_only"]:
            return "general_v3"
        return req
    if media_kind == "image":
        return "high_fidelity" if on_remote_worker else "general_v3"
    return "general_v3" if on_remote_worker else "lsdir_compact"


def _download_atomic(url: str, dst: Path, timeout: float = 60.0) -> None:
    tmp = dst.with_name(f".{dst.name}.tmp")
    try:
        req = urllib.request.Request(url, headers={"User-Agent": "termux-deck/1.5"})
        with urllib.request.urlopen(req, timeout=timeout) as resp, open(str(tmp), "wb") as out:
            while True:
                chunk = resp.read(64 * 1024)
                if not chunk:
                    break
                out.write(chunk)
        if not tmp.is_file() or tmp.stat().st_size < 128:
            raise RuntimeError(f"Download vazio: {url}")
        os.replace(str(tmp), str(dst))
    except Exception:
        try:
            tmp.unlink(missing_ok=True)
        except OSError:
            pass
        raise


def ensure_ai_model(
    model_key: str, model_dir: Path = AI_MODEL_DIR
) -> Tuple[Path, Path, int]:
    key = resolve_ai_model(model_key, media_kind="image", on_remote_worker=False) if (model_key or "").lower() not in AI_MODELS else model_key.lower()
    spec = AI_MODELS[key]
    param_path = model_dir / f"{spec['base']}.param"
    bin_path = model_dir / f"{spec['base']}.bin"
    if param_path.is_file() and bin_path.is_file() and bin_path.stat().st_size > 1024:
        return param_path, bin_path, int(spec["scale"])

    url_base = str(spec.get("url_base") or "")
    if url_base:
        with _DOWNLOAD_LOCK:
            model_dir.mkdir(parents=True, exist_ok=True)
            if not (param_path.is_file() and bin_path.is_file() and bin_path.stat().st_size > 1024):
                try:
                    _download_atomic(f"{url_base}.param", param_path, timeout=60.0)
                    _download_atomic(f"{url_base}.bin", bin_path, timeout=120.0)
                    return param_path, bin_path, int(spec["scale"])
                except Exception as exc:
                    fb_p = model_dir / "realesr-animevideov3-x2.param"
                    fb_b = model_dir / "realesr-animevideov3-x2.bin"
                    if fb_p.is_file() and fb_b.is_file():
                        return fb_p, fb_b, 2
                    raise RuntimeError(f"Falha ao baixar modelo {spec['base']}: {exc}") from exc
            return param_path, bin_path, int(spec["scale"])

    fb_p = model_dir / "realesr-animevideov3-x2.param"
    fb_b = model_dir / "realesr-animevideov3-x2.bin"
    if fb_p.is_file() and fb_b.is_file():
        return fb_p, fb_b, 2
    raise RuntimeError(f"Modelo NCNN {spec['base']} não encontrado em {model_dir}.")


def public_models_catalog(media_kind: str = "video") -> List[Dict[str, Any]]:
    out: List[Dict[str, Any]] = []
    for key, spec in AI_MODELS.items():
        if media_kind == "video" and spec["images_only"]:
            continue
        p = AI_MODEL_DIR / f"{spec['base']}.param"
        b = AI_MODEL_DIR / f"{spec['base']}.bin"
        out.append(
            {
                "key": key,
                "label": spec["label"],
                "desc": spec["desc"],
                "scale": int(spec["scale"]),
                "size_mb": float(spec["size_mb"]),
                "images_only": bool(spec["images_only"]),
                "downloaded": bool(p.is_file() and b.is_file() and b.stat().st_size > 1024),
            }
        )
    return out
