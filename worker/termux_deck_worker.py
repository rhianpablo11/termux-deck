#!/usr/bin/env python3
"""
Termux Deck — Worker Externo (PC / GPU Auxiliar)
Executa upscaling de vídeo (IA Neural NCNN/Vulkan ou DSP com HW Encode) em segundo plano,
sem deixar rastros locais após o envio de volta ao servidor.

Compatível com Windows, Linux, WSL e macOS (Python 3.9+, sem dependências de rede externas).
"""

import argparse
import http.client
import json
import os
import platform
import shutil
import signal
import ssl
import subprocess
import sys
import tempfile
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
import zipfile
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

MODEL_URL = "https://github.com/xinntao/Real-ESRGAN/releases/download/v0.2.5.0/realesrgan-ncnn-vulkan-20220424-ubuntu.zip"
MODEL_BASE = "realesr-animevideov3-x2"

AI_MODELS: Dict[str, Dict[str, Any]] = {
    "lsdir_compact": {
        "base": "4xLSDIRCompactC3",
        "scale": 4,
        "tile": 160,
        "url_base": "https://raw.githubusercontent.com/upscayl/custom-models/main/models/4xLSDIRCompactC3",
    },
    "general_v3": {
        "base": "RealESRGAN_General_x4_v3",
        "scale": 4,
        "tile": 160,
        "url_base": "https://raw.githubusercontent.com/upscayl/custom-models/main/models/RealESRGAN_General_x4_v3",
    },
    "high_fidelity": {
        "base": "high-fidelity-4x",
        "scale": 4,
        "tile": 160,
        "url_base": "https://raw.githubusercontent.com/upscayl/upscayl/main/resources/models/high-fidelity-4x",
    },
    "anime_fast": {
        "base": "realesr-animevideov3-x2",
        "scale": 2,
        "tile": 200,
        "url_base": "",
    },
}
_MODEL_DL_LOCK = threading.Lock()


def _download_atomic_url(url: str, dst: Path, timeout: float = 120.0) -> None:
    tmp = dst.with_name(f".{dst.name}.tmp")
    try:
        req = urllib.request.Request(url, headers={"User-Agent": "termux-deck-worker/1.5"})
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


def _ensure_ai_model(model_key: str, model_dir: Path, auto_download: bool = True) -> Tuple[Path, Path, int, str]:
    key = (model_key or "general_v3").strip().lower()
    if key not in AI_MODELS:
        key = "general_v3"
    spec = AI_MODELS[key]
    param = model_dir / f"{spec['base']}.param"
    mbin = model_dir / f"{spec['base']}.bin"
    if param.is_file() and mbin.is_file() and mbin.stat().st_size > 1024:
        return param, mbin, int(spec["scale"]), str(spec["base"])

    url_base = str(spec.get("url_base") or "")
    if url_base and auto_download:
        with _MODEL_DL_LOCK:
            model_dir.mkdir(parents=True, exist_ok=True)
            if not (param.is_file() and mbin.is_file() and mbin.stat().st_size > 1024):
                try:
                    _log(f"  Baixando modelo IA '{spec['base']}' para {model_dir}...")
                    _download_atomic_url(f"{url_base}.param", param, timeout=60.0)
                    _download_atomic_url(f"{url_base}.bin", mbin, timeout=180.0)
                    _log(f"  Modelo '{spec['base']}' pronto!")
                    return param, mbin, int(spec["scale"]), str(spec["base"])
                except Exception as exc:
                    _log(f"  Aviso: falha ao baixar '{spec['base']}': {exc}")
            else:
                return param, mbin, int(spec["scale"]), str(spec["base"])

    fb_p, fb_b = _ensure_ncnn_model(model_dir, auto_download)
    if fb_p.is_file() and fb_b.is_file():
        return fb_p, fb_b, 2, MODEL_BASE
    raise RuntimeError(f"Modelo NCNN '{spec['base']}' ausente em {model_dir}.")

_STOP_EVENT = threading.Event()
_ACTIVE_DIR: Optional[Path] = None
_ACTIVE_PROCS: List[subprocess.Popen] = []
_ACTIVE_LOCK = threading.Lock()
_ACTIVE_SECURE_WIPE = True

PROFILE_FILTERS: Dict[str, Tuple[str, str]] = {
    "restore": (
        "veryfast",
        "deblock=filter=strong:block=4,hqdn3d=3.0:2.2:6.0:4.5,"
        "scale={w}:{h}:flags=lanczos+accurate_rnd,cas=0.22,format=yuv420p",
    ),
    "fast": ("superfast", "scale={w}:{h}:flags=lanczos,cas=0.25,format=yuv420p"),
    "cinema": (
        "veryfast",
        "hqdn3d=1.2:1.0:3.0:2.5,"
        "scale={w}:{h}:flags=lanczos+accurate_rnd+full_chroma_int,cas=0.32,format=yuv420p",
    ),
    "detail": (
        "fast",
        "hqdn3d=1.8:1.4:4.0:3.0,"
        "scale={w}:{h}:flags=spline+accurate_rnd+full_chroma_int,cas=0.38,unsharp=3:3:0.25:3:3:0.0,format=yuv420p",
    ),
}


def _configure_stdio_utf8() -> None:
    for stream in (sys.stdout, sys.stderr):
        try:
            if hasattr(stream, "reconfigure"):
                stream.reconfigure(encoding="utf-8", errors="replace")
        except Exception:
            pass


def _log(msg: str) -> None:
    ts = time.strftime("%H:%M:%S")
    line = f"[{ts}] {msg}"
    try:
        print(line, flush=True)
    except UnicodeEncodeError:
        safe = line.encode("ascii", errors="replace").decode("ascii")
        print(safe, flush=True)


def _fmt_eta(seconds: Optional[int]) -> str:
    if seconds is None or seconds < 0:
        return "--"
    s = int(seconds)
    if s < 60:
        return f"{s}s"
    m, sec = divmod(s, 60)
    if m < 60:
        return f"{m}m {sec:02d}s"
    h, m = divmod(m, 60)
    return f"{h}h {m:02d}m"


def _render_progress_bar(
    label: str,
    pct: float,
    fps: float,
    eta: Optional[int],
    is_tty: bool,
    state: Dict[str, Any],
    finish: bool = False,
) -> None:
    if finish:
        if state.get("active") and is_tty:
            pad = " " * max(0, int(state.get("last_len", 0)))
            try:
                sys.stdout.write(f"\r{pad}\r")
                sys.stdout.flush()
            except Exception:
                pass
        state["active"] = False
        state["last_len"] = 0
        return

    pct_clamped = max(0.0, min(100.0, float(pct)))
    eta_s = _fmt_eta(eta)
    fps_s = f"{fps:.2f}" if fps < 10.0 else f"{fps:.1f}"
    if is_tty:
        width = 20
        filled = int(round((pct_clamped / 100.0) * width))
        bar = "█" * filled + "░" * (width - filled)
        text = f"  [{bar}] {pct_clamped:5.1f}% | {fps_s} fps | ETA {eta_s}"
        prev_len = int(state.get("last_len", 0))
        extra_pad = " " * max(0, prev_len - len(text))
        try:
            sys.stdout.write(f"\r{text}{extra_pad}")
            sys.stdout.flush()
        except UnicodeEncodeError:
            ascii_bar = "#" * filled + "-" * (width - filled)
            text = f"  [{ascii_bar}] {pct_clamped:5.1f}% | {fps_s} fps | ETA {eta_s}"
            sys.stdout.write(f"\r{text}{extra_pad}")
            sys.stdout.flush()
        except Exception:
            pass
        state["active"] = True
        state["last_len"] = len(text)
    else:
        now = time.monotonic()
        last_pct = float(state.get("last_log_pct", -100.0))
        last_ts = float(state.get("last_log_ts", 0.0))
        if (pct_clamped - last_pct >= 10.0) or (now - last_ts >= 15.0) or (pct_clamped >= 99.0 and last_pct < 99.0):
            state["last_log_pct"] = pct_clamped
            state["last_log_ts"] = now
            _log(f"  [{label}] {pct_clamped:5.1f}% | {fps_s} fps | ETA {eta_s}")


def _drain_pipe(pipe, buf: bytearray, max_bytes: int = 4096) -> None:
    if pipe is None:
        return
    try:
        while True:
            chunk = pipe.read(1024)
            if not chunk:
                break
            if isinstance(chunk, str):
                data = chunk.encode("utf-8", errors="replace")
            else:
                data = chunk
            buf.extend(data)
            if len(buf) > max_bytes:
                del buf[: len(buf) - max_bytes]
    except Exception:
        pass


def _temp_roots() -> List[Path]:
    roots: List[Path] = []
    if platform.system() == "Linux":
        shm = Path("/dev/shm")
        if shm.is_dir() and os.access(shm, os.W_OK | os.X_OK):
            roots.append(shm)
    roots.append(Path(tempfile.gettempdir()))
    return roots


def _cleanup_orphaned_temp_dirs() -> int:
    removed = 0
    for root in _temp_roots():
        try:
            for item in root.iterdir():
                if item.is_dir() and item.name.startswith("tdw_"):
                    _destroy_tmpdir(item, secure=True)
                    removed += 1
        except OSError:
            pass
    return removed


def _secure_wipe_file(path: Path) -> None:
    try:
        if not path.is_file() or path.is_symlink():
            return
        size = path.stat().st_size
        if size > 0:
            # Overwrite with zeros (capped at 512 MB direct wipe for SSD longevity/speed; full for smaller files)
            limit = min(size, 512 * 1024 * 1024)
            zeros = b"\x00" * (1024 * 1024)
            with open(str(path), "r+b", buffering=0) as fh:
                remaining = limit
                while remaining > 0:
                    chunk = zeros if remaining >= len(zeros) else zeros[:remaining]
                    fh.write(chunk)
                    remaining -= len(chunk)
                try:
                    fh.flush()
                    os.fsync(fh.fileno())
                except OSError:
                    pass
    except OSError:
        pass
    try:
        path.unlink(missing_ok=True)
    except OSError:
        pass


def _destroy_tmpdir(path: Path, secure: bool = True) -> None:
    if not path.exists():
        return
    if secure:
        for root_str, _dirs, files in os.walk(str(path), topdown=False):
            for fname in files:
                _secure_wipe_file(Path(root_str) / fname)
    shutil.rmtree(str(path), ignore_errors=True)


def _create_job_tmpdir(expected_input_bytes: int) -> Tuple[Path, bool]:
    # On Linux, prefer /dev/shm (pure RAM) if it has generous free space
    if platform.system() == "Linux":
        shm = Path("/dev/shm")
        if shm.is_dir() and os.access(shm, os.W_OK | os.X_OK):
            try:
                free = shutil.disk_usage(str(shm)).free
                need = max(500 * 1024 * 1024, int(expected_input_bytes * 2.8) + 300 * 1024 * 1024)
                if free > need:
                    d = Path(tempfile.mkdtemp(prefix="tdw_", dir=str(shm)))
                    try:
                        os.chmod(d, 0o700)
                    except OSError:
                        pass
                    return d, True
            except OSError:
                pass
    d = Path(tempfile.mkdtemp(prefix="tdw_"))
    try:
        os.chmod(d, 0o700)
    except OSError:
        pass
    return d, False


def _handle_signal(_signum, _frame) -> None:
    _STOP_EVENT.set()
    with _ACTIVE_LOCK:
        for p in list(_ACTIVE_PROCS):
            if p.poll() is None:
                try:
                    p.terminate()
                except Exception:
                    pass


def _detect_cpu_name() -> str:
    if platform.system() == "Linux":
        try:
            for line in Path("/proc/cpuinfo").read_text(errors="ignore").splitlines():
                if line.lower().startswith("model name") and ":" in line:
                    return line.split(":", 1)[1].strip()[:120]
        except OSError:
            pass
    return (platform.processor() or platform.machine() or "CPU")[:120]


def _detect_gpu_name() -> str:
    if shutil.which("nvidia-smi"):
        try:
            res = subprocess.run(
                ["nvidia-smi", "--query-gpu=name,memory.total", "--format=csv,noheader"],
                capture_output=True,
                text=True,
                timeout=4.0,
                check=False,
            )
            line = (res.stdout or "").strip().splitlines()
            if res.returncode == 0 and line:
                return line[0].strip()[:120]
        except Exception:
            pass
    return ""


def _subproc_kwargs(include_stdin: bool = True) -> Dict[str, Any]:
    kw: Dict[str, Any] = {}
    if include_stdin:
        kw["stdin"] = subprocess.DEVNULL
    if platform.system() == "Windows":
        flags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
        if flags:
            kw["creationflags"] = flags
    return kw


def _find_best_ffmpeg() -> str:
    # On Windows, tools like GNU Octave may put a stripped ffmpeg.exe ahead of Winget/Gyan FFmpeg.
    candidates: List[str] = []
    if platform.system() == "Windows":
        local_app = os.environ.get("LOCALAPPDATA", "")
        if local_app:
            winget_link = Path(local_app) / "Microsoft" / "WinGet" / "Links" / "ffmpeg.exe"
            if winget_link.is_file():
                candidates.append(str(winget_link))
            pkgs = Path(local_app) / "Microsoft" / "WinGet" / "Packages"
            if pkgs.is_dir():
                for found in pkgs.glob("Gyan.FFmpeg*/**/bin/ffmpeg.exe"):
                    candidates.append(str(found))
    w = shutil.which("ffmpeg")
    if w:
        candidates.append(w)
    seen = set()
    for c in candidates:
        norm = os.path.normcase(os.path.abspath(c))
        if norm in seen or not os.path.isfile(c):
            continue
        seen.add(norm)
        # Prefer a build that supports libx264 (skip stripped builds)
        try:
            res = subprocess.run([c, "-hide_banner", "-encoders"], capture_output=True, text=True, timeout=4.0, check=False, **_subproc_kwargs())
            if "libx264" in (res.stdout or "") and "libx265" in (res.stdout or ""):
                return c
        except Exception:
            pass
    return candidates[0] if candidates else "ffmpeg"


_FFMPEG_BIN = "ffmpeg"


def _probe_hw_encoders() -> List[str]:
    if not _FFMPEG_BIN or not (os.path.isfile(_FFMPEG_BIN) or shutil.which(_FFMPEG_BIN)):
        return []
    candidates = [
        ("h264_nvenc", []),
        ("hevc_nvenc", []),
        ("h264_qsv", []),
        ("hevc_qsv", []),
        ("h264_videotoolbox", []),
        ("hevc_videotoolbox", []),
        ("h264_vaapi", ["-vaapi_device", "/dev/dri/renderD128"]),
        ("hevc_vaapi", ["-vaapi_device", "/dev/dri/renderD128"]),
    ]
    working: List[str] = []
    for enc, extra in candidates:
        if enc.endswith("_vaapi"):
            vf = "format=nv12,hwupload"
        elif enc.endswith("_qsv"):
            vf = "format=nv12"
        else:
            vf = "format=yuv420p"
        cmd = [
            _FFMPEG_BIN,
            "-hide_banner",
            "-loglevel",
            "error",
            *extra,
            "-f",
            "lavfi",
            "-i",
            "color=c=black:s=256x256:r=15:d=0.2",
            "-vf",
            vf,
            "-frames:v",
            "2",
            "-c:v",
            enc,
            "-f",
            "null",
            "-",
        ]
        try:
            res = subprocess.run(cmd, capture_output=True, timeout=6.0, check=False, **_subproc_kwargs())
            if res.returncode == 0:
                working.append(enc)
        except Exception:
            pass
    return working


def _ensure_ncnn_model(model_dir: Path, auto_download: bool) -> Tuple[Path, Path]:
    param = model_dir / f"{MODEL_BASE}.param"
    mbin = model_dir / f"{MODEL_BASE}.bin"
    if param.is_file() and mbin.is_file():
        return param, mbin
    if not auto_download:
        return param, mbin
    model_dir.mkdir(parents=True, exist_ok=True)
    _log(f"Baixando modelo leve Real-ESRGAN ({MODEL_BASE}) para {model_dir}...")
    with tempfile.NamedTemporaryFile(suffix=".zip", delete=False) as tf:
        tmp_zip = Path(tf.name)
    try:
        urllib.request.urlretrieve(MODEL_URL, str(tmp_zip))
        with zipfile.ZipFile(str(tmp_zip), "r") as zf:
            for member in zf.namelist():
                base = Path(member).name
                if base in (f"{MODEL_BASE}.param", f"{MODEL_BASE}.bin"):
                    out_p = model_dir / base
                    with zf.open(member) as src, open(str(out_p), "wb") as dst:
                        shutil.copyfileobj(src, dst)
        _log("Modelo NCNN baixado com sucesso.")
    except Exception as exc:
        _log(f"Aviso: falha ao baixar modelo NCNN: {exc}")
    finally:
        try:
            tmp_zip.unlink(missing_ok=True)
        except OSError:
            pass
    return param, mbin


_SOFTWARE_GPU_WORDS = ("llvmpipe", "swiftshader", "lavapipe", "software")
_DISCRETE_GPU_WORDS = ("nvidia", "geforce", "rtx", "gtx", "quadro", "tesla", "radeon rx", "intel arc", "arc a", "arc b")


def _list_vulkan_gpus(ncnn_mod) -> List[Tuple[int, str, bool]]:
    found: List[Tuple[int, str, bool]] = []
    try:
        count = ncnn_mod.get_gpu_count()
        for i in range(count):
            name = str(ncnn_mod.get_gpu_info(i).device_name() or "").strip()
            low = name.lower()
            if not name or any(w in low for w in _SOFTWARE_GPU_WORDS):
                continue
            is_discrete = any(w in low for w in _DISCRETE_GPU_WORDS)
            found.append((i, name, is_discrete))
    except Exception:
        pass
    return found


def _detect_ai_backend(model_dir: Path, auto_download: bool, gpu_pref: str = "auto") -> Dict[str, Any]:
    # 1. Preferred: Python ncnn + cv2 + numpy (zero intermediate frame files on disk)
    try:
        import cv2  # noqa: F401
        import ncnn  # type: ignore
        import numpy  # noqa: F401

        param, mbin = _ensure_ncnn_model(model_dir, auto_download)
        if param.is_file() and mbin.is_file():
            gpus = _list_vulkan_gpus(ncnn)
            if gpus:
                _log("GPUs Vulkan detectadas: " + ", ".join(f"[{i}] {n}" for i, n, _d in gpus))
            pref = (gpu_pref or "auto").strip().lower()
            chosen_idx = -1
            dev_name = "CPU"
            use_vk = False
            candidates: List[Tuple[int, str]] = []
            if pref != "cpu" and gpus:
                if pref.isdigit():
                    target_i = int(pref)
                    match = [g for g in gpus if g[0] == target_i]
                    if match:
                        candidates.append((match[0][0], match[0][1]))
                else:
                    # Prefer discrete GPU (e.g. NVIDIA/RTX/GTX/RX/Arc) over integrated (Intel HD/UHD)
                    ordered = sorted(gpus, key=lambda g: (0 if g[2] else 1, g[0]))
                    candidates = [(i, n) for i, n, _d in ordered]
            if candidates:
                chosen_idx, dev_name = candidates[0]
                use_vk = True
            return {
                "available": True,
                "backend": "ncnn-vulkan" if use_vk else "ncnn-cpu",
                "gpu_name": dev_name if use_vk else _detect_gpu_name(),
                "use_vk": use_vk,
                "gpu_idx": chosen_idx,
                "fp16_vk": False,
                "vk_candidates": candidates,
                "param": str(param),
                "bin": str(mbin),
                "cli_path": "",
            }
    except ImportError:
        pass

    # 2. Fallback: realesrgan-ncnn-vulkan CLI
    cli = shutil.which("realesrgan-ncnn-vulkan") or ""
    if not cli:
        for cand in (model_dir / "realesrgan-ncnn-vulkan", model_dir / "realesrgan-ncnn-vulkan.exe"):
            if cand.is_file():
                cli = str(cand)
                break
    if cli:
        return {
            "available": True,
            "backend": "realesrgan-cli",
            "gpu_name": _detect_gpu_name() or "Vulkan GPU",
            "use_vk": True,
            "gpu_idx": 0,
            "vk_candidates": [],
            "param": "",
            "bin": "",
            "cli_path": cli,
        }

    return {
        "available": False,
        "backend": "",
        "gpu_name": _detect_gpu_name(),
        "use_vk": False,
        "gpu_idx": -1,
        "vk_candidates": [],
        "param": "",
        "bin": "",
        "cli_path": "",
    }


def _bench_ai_single(param: str, mbin: str, use_vk: bool, gpu_idx: int, threads: int, tile: int, fp16_vk: bool = False) -> float:
    import ncnn  # type: ignore
    import numpy as np  # type: ignore

    net = ncnn.Net()
    net.opt.use_vulkan_compute = use_vk
    if use_vk:
        net.opt.use_fp16_packed = fp16_vk
        net.opt.use_fp16_storage = fp16_vk
        net.opt.use_fp16_arithmetic = False
        if gpu_idx >= 0 and hasattr(net, "set_vulkan_device"):
            net.set_vulkan_device(gpu_idx)
    else:
        net.opt.use_fp16_packed = True
        net.opt.use_fp16_storage = True
        net.opt.use_fp16_arithmetic = True
    net.opt.num_threads = threads
    if net.load_param(param) != 0 or net.load_model(mbin) != 0:
        raise RuntimeError("Falha ao carregar modelo NCNN.")
    # Single 160x160 tile avoids 4x tile splitting overhead during startup calibration
    bw, bh = 160, 160
    frame = np.zeros((bh, bw, 3), dtype=np.uint8)
    _ncnn_upscale_frame(net, frame, max(tile, 160), 8, 2, ncnn, np)
    t0 = time.monotonic()
    for _ in range(4):
        _ncnn_upscale_frame(net, frame, max(tile, 160), 8, 2, ncnn, np)
    dt = max(0.02, time.monotonic() - t0)
    # Keep net alive until process termination to avoid ncnn Windows Vulkan destructor crash (0xC0000409)
    _NCNN_NET_CACHE[("bench", param, mbin, use_vk, gpu_idx, fp16_vk, threads)] = net
    return round((4.0 * float(bw) * float(bh)) / dt, 1)


def _probe_ai_subprocess(
    param: str,
    mbin: str,
    use_vk: bool,
    gpu_idx: int,
    threads: int,
    tile: int,
    fp16_vk: bool = False,
    timeout_s: float = 45.0,
) -> Optional[float]:
    cmd = [
        sys.executable,
        str(Path(__file__).resolve()),
        "--bench-ai-only",
        "--bench-param", param,
        "--bench-bin", mbin,
        "--bench-gpu-idx", str(gpu_idx if use_vk else -1),
        "--threads", str(threads),
        "--tile", str(tile),
    ]
    if fp16_vk:
        cmd.append("--bench-fp16-vk")
    env = os.environ.copy()
    env["PYTHONUTF8"] = "1"
    env["PYTHONIOENCODING"] = "utf-8"
    try:
        res = subprocess.run(cmd, capture_output=True, text=True, timeout=timeout_s, env=env, check=False, **_subproc_kwargs())
        # Accept AI_PXS even if Windows ncnn throws a tear-down exit code after successful inference
        for line in reversed((res.stdout or "").splitlines()):
            line = line.strip()
            if line.startswith("AI_PXS="):
                val = float(line.split("=", 1)[1])
                if val > 0:
                    return val
        if res.returncode != 0:
            all_lines = ((res.stderr or "") + "\n" + (res.stdout or "")).strip().splitlines()
            err_lines = [ln for ln in all_lines if ln.startswith("ERR=")]
            short = err_lines[-1][:200] if err_lines else f"rc={res.returncode}"
            _log(f"Aviso IA [{gpu_idx}] ({'fp16' if fp16_vk else 'fp32'}): {short}")
    except subprocess.TimeoutExpired:
        _log(f"Aviso: teste IA [{gpu_idx}] ({'fp16' if fp16_vk else 'fp32'}) excedeu {timeout_s:.0f}s.")
    except Exception as exc:
        _log(f"Aviso no teste IA isolado: {exc}")
    return None


def _pick_encoder(codec: str, hw_encoders: List[str], preset: str, crf: int, maxrate: int, threads: int) -> Tuple[List[str], bool]:
    # Prefer hardware encoders for speed; fallback to libx264/libx265
    order = (
        ["hevc_nvenc", "hevc_qsv", "hevc_videotoolbox", "hevc_vaapi"]
        if codec == "hevc"
        else ["h264_nvenc", "h264_qsv", "h264_videotoolbox", "h264_vaapi"]
    )
    chosen = next((e for e in order if e in hw_encoders), None)
    if chosen == "h264_nvenc":
        return ["-c:v", chosen, "-preset", "p4", "-rc", "vbr", "-cq", str(crf + 1), "-b:v", "0", "-maxrate", f"{maxrate}k", "-bufsize", f"{maxrate * 2}k", "-pix_fmt", "yuv420p"], False
    if chosen == "hevc_nvenc":
        return ["-c:v", chosen, "-preset", "p4", "-rc", "vbr", "-cq", str(crf + 2), "-b:v", "0", "-maxrate", f"{maxrate}k", "-bufsize", f"{maxrate * 2}k", "-tag:v", "hvc1", "-pix_fmt", "yuv420p"], False
    if chosen == "h264_qsv":
        return ["-c:v", chosen, "-preset", "medium", "-global_quality", str(crf + 1), "-maxrate", f"{maxrate}k", "-bufsize", f"{maxrate * 2}k", "-pix_fmt", "nv12"], False
    if chosen == "hevc_qsv":
        return ["-c:v", chosen, "-preset", "medium", "-global_quality", str(crf + 2), "-maxrate", f"{maxrate}k", "-bufsize", f"{maxrate * 2}k", "-tag:v", "hvc1", "-pix_fmt", "nv12"], False
    if chosen in ("h264_videotoolbox", "hevc_videotoolbox"):
        extra = ["-tag:v", "hvc1"] if codec == "hevc" else []
        return ["-c:v", chosen, "-b:v", f"{max(1200, int(maxrate * 0.75))}k", "-maxrate", f"{maxrate}k", *extra, "-pix_fmt", "yuv420p"], False
    if chosen in ("h264_vaapi", "hevc_vaapi"):
        extra = ["-tag:v", "hvc1"] if codec == "hevc" else []
        return ["-c:v", chosen, "-qp", str(crf + 2), *extra], True

    if codec == "hevc":
        return [
            "-c:v",
            "libx265",
            "-preset",
            preset,
            "-crf",
            str(crf),
            "-pix_fmt",
            "yuv420p",
            "-tag:v",
            "hvc1",
            "-x265-params",
            f"log-level=error:pools={threads}:rc-lookahead=10:vbv-maxrate={maxrate}:vbv-bufsize={maxrate * 2}",
        ], False
    return [
        "-c:v",
        "libx264",
        "-preset",
        preset,
        "-crf",
        str(crf),
        "-pix_fmt",
        "yuv420p",
        "-maxrate",
        f"{maxrate}k",
        "-bufsize",
        f"{maxrate * 2}k",
        "-threads",
        str(threads),
    ], False


def _bench_one_dsp(codec: str, enc_list: List[str], threads: int) -> Tuple[float, str]:
    enc_args, is_vaapi = _pick_encoder(codec, enc_list, "veryfast", 23, 4500, threads)
    chosen_name = enc_args[1] if len(enc_args) > 1 else codec
    is_qsv = chosen_name.endswith("_qsv")
    pre: List[str] = []
    if is_vaapi:
        pre = ["-vaapi_device", "/dev/dri/renderD128"]
        vf = "scale=1280:720:flags=lanczos,format=nv12,hwupload"
    elif is_qsv:
        vf = "scale=1280:720:flags=lanczos,cas=0.3,format=nv12"
    else:
        vf = "scale=1280:720:flags=lanczos,cas=0.3,format=yuv420p"
    cmd = [
        _FFMPEG_BIN,
        "-nostdin",
        "-hide_banner",
        "-loglevel",
        "error",
        *pre,
        "-f",
        "lavfi",
        "-i",
        "testsrc=size=640x360:rate=24:duration=0.5",
        "-vf",
        vf,
        *enc_args,
        "-f",
        "null",
        "-",
    ]
    t0 = time.monotonic()
    try:
        res = subprocess.run(cmd, capture_output=True, text=True, timeout=25.0, check=False, **_subproc_kwargs())
        dt = max(0.05, time.monotonic() - t0)
        if res.returncode == 0:
            return round((1280.0 * 720.0 * 12.0) / dt, 1), chosen_name
        err_line = (res.stderr or "").strip().splitlines()
        _log(f"Aviso benchmark {chosen_name}: {(err_line[-1][:180] if err_line else f'rc={res.returncode}')}")
    except subprocess.TimeoutExpired:
        _log(f"Aviso benchmark {chosen_name}: excedeu 25s.")
    except Exception as exc:
        _log(f"Aviso benchmark {chosen_name}: {exc}")
    return 0.0, chosen_name


def _run_benchmark(ai_info: Dict[str, Any], hw_encoders: List[str], threads: int, tile: int) -> Tuple[float, float, float]:
    ai_pxs = 0.0
    dsp_h264 = 0.0
    dsp_hevc = 0.0

    # Race CPU vs HW encoder for each codec and prune HW encoders that are slower than CPU
    for codec in ("h264", "hevc"):
        cpu_pxs, cpu_name = _bench_one_dsp(codec, [], threads)
        best_pxs = cpu_pxs
        codec_hws = [e for e in hw_encoders if e.startswith(f"{codec}_")]
        if codec_hws:
            hw_pxs, hw_name = _bench_one_dsp(codec, codec_hws, threads)
            if hw_pxs > cpu_pxs:
                best_pxs = hw_pxs
                _log(f"Encoder {codec.upper()} escolhido: {hw_name} ({hw_pxs / 1e6:.1f}M vs CPU {cpu_pxs / 1e6:.1f}M px/s)")
            else:
                _log(f"Encoder {codec.upper()} escolhido: {cpu_name} ({cpu_pxs / 1e6:.1f}M > {hw_name} {hw_pxs / 1e6:.1f}M px/s)")
                for e in codec_hws:
                    if e in hw_encoders:
                        hw_encoders.remove(e)
        if codec == "h264":
            dsp_h264 = best_pxs
        else:
            dsp_hevc = best_pxs

    # Crash-proof AI benchmark in isolated subprocess (auto-falls back across GPUs -> CPU)
    if ai_info.get("available") and ai_info.get("backend", "").startswith("ncnn-"):
        vk_candidates: List[Tuple[int, str]] = list(ai_info.get("vk_candidates") or [])
        if ai_info.get("use_vk") and vk_candidates:
            picked = False
            for idx, name in vk_candidates:
                # Try FP16-storage (fp16_arithmetic=False) first — ~3s load & 400k+ px/s on Maxwell 940MX and newer GPUs!
                _log(f"Testando IA Vulkan (FP16-storage) em [{idx}] {name}...")
                pxs = _probe_ai_subprocess(ai_info["param"], ai_info["bin"], True, idx, threads, tile, fp16_vk=True, timeout_s=45.0)
                used_fp16 = True
                if not pxs:
                    _log(f"Testando IA Vulkan (FP32) em [{idx}] {name}...")
                    pxs = _probe_ai_subprocess(ai_info["param"], ai_info["bin"], True, idx, threads, tile, fp16_vk=False, timeout_s=45.0)
                    used_fp16 = False
                if pxs and pxs > 0:
                    ai_pxs = pxs
                    ai_info["gpu_idx"] = idx
                    ai_info["gpu_name"] = name
                    ai_info["use_vk"] = True
                    ai_info["fp16_vk"] = used_fp16
                    ai_info["backend"] = "ncnn-vulkan"
                    picked = True
                    break
                _log(f"Aviso: [{idx}] {name} falhou ou travou no Vulkan — tentando próxima opção...")
            if not picked:
                _log("Usando fallback seguro: IA em CPU (ncnn-cpu).")
                ai_info["use_vk"] = False
                ai_info["gpu_idx"] = -1
                ai_info["gpu_name"] = "CPU"
                ai_info["backend"] = "ncnn-cpu"
                pxs = _probe_ai_subprocess(ai_info["param"], ai_info["bin"], False, -1, threads, tile, timeout_s=35.0)
                if pxs:
                    ai_pxs = pxs
        else:
            pxs = _probe_ai_subprocess(ai_info["param"], ai_info["bin"], False, -1, threads, tile, timeout_s=35.0)
            if pxs:
                ai_pxs = pxs

    return ai_pxs, dsp_h264, dsp_hevc


def _ncnn_infer_tile(net, tile_bgr, ncnn_mod, np_mod):
    th, tw = tile_bgr.shape[:2]
    mat_in = ncnn_mod.Mat.from_pixels(tile_bgr, ncnn_mod.Mat.PixelType.PIXEL_BGR2RGB, tw, th)
    mat_in.substract_mean_normalize([], [1.0 / 255.0, 1.0 / 255.0, 1.0 / 255.0])
    ex = net.create_extractor()
    ex.input("data", mat_in)
    ret, mat_out = ex.extract("output")
    if ret != 0:
        raise RuntimeError(f"NCNN extract failed ({ret})")
    arr = np_mod.array(mat_out, copy=False)
    return np_mod.clip(arr.transpose(1, 2, 0)[:, :, ::-1] * 255.0 + 0.5, 0, 255).astype(np_mod.uint8)


def _ncnn_upscale_frame(net, frame_bgr, tile_size: int, pad: int, model_scale: int, ncnn_mod, np_mod):
    h, w = frame_bgr.shape[:2]
    eff_tile = min(tile_size, 160) if model_scale >= 4 else tile_size
    if w <= eff_tile and h <= eff_tile:
        return _ncnn_infer_tile(net, frame_bgr, ncnn_mod, np_mod)
    out = np_mod.empty((h * model_scale, w * model_scale, 3), dtype=np_mod.uint8)
    for y in range(0, h, eff_tile):
        for x in range(0, w, eff_tile):
            x0 = max(0, x - pad)
            y0 = max(0, y - pad)
            x1 = min(w, x + eff_tile + pad)
            y1 = min(h, y + eff_tile + pad)
            crop = np_mod.ascontiguousarray(frame_bgr[y0:y1, x0:x1])
            sr = _ncnn_infer_tile(net, crop, ncnn_mod, np_mod)
            px0 = (x - x0) * model_scale
            py0 = (y - y0) * model_scale
            px1 = px0 + min(eff_tile, w - x) * model_scale
            py1 = py0 + min(eff_tile, h - y) * model_scale
            out[
                y * model_scale : y * model_scale + (py1 - py0),
                x * model_scale : x * model_scale + (px1 - px0),
            ] = sr[py0:py1, px0:px1]
    return out


class DeckClient:
    def __init__(self, server_url: str, token: str):
        parsed = urllib.parse.urlparse(server_url.rstrip("/"))
        if parsed.scheme not in ("http", "https") or not parsed.netloc:
            raise ValueError(f"URL de servidor inválida: {server_url}")
        self.scheme = parsed.scheme
        self.host = parsed.hostname or ""
        self.port = parsed.port or (443 if self.scheme == "https" else 80)
        self.base_path = parsed.path.rstrip("/")
        self.token = token

    def _conn(self, timeout: float = 30.0) -> http.client.HTTPConnection:
        if self.scheme == "https":
            return http.client.HTTPSConnection(self.host, self.port, timeout=timeout, context=ssl.create_default_context())
        return http.client.HTTPConnection(self.host, self.port, timeout=timeout)

    def _headers(self, extra: Optional[Dict[str, str]] = None) -> Dict[str, str]:
        h = {"Authorization": f"Bearer {self.token}"}
        if extra:
            h.update(extra)
        return h

    def json_req(self, method: str, path: str, body: Optional[Dict[str, Any]] = None, timeout: float = 20.0) -> Dict[str, Any]:
        conn = self._conn(timeout=timeout)
        try:
            data = json.dumps(body).encode("utf-8") if body is not None else None
            hdrs = self._headers({"Content-Type": "application/json"} if data is not None else None)
            conn.request(method, f"{self.base_path}{path}", body=data, headers=hdrs)
            resp = conn.getresponse()
            raw = resp.read()
            if resp.status >= 400:
                raise RuntimeError(f"HTTP {resp.status}: {raw.decode('utf-8', errors='ignore')[:200]}")
            return json.loads(raw.decode("utf-8")) if raw else {}
        finally:
            conn.close()

    def download_stream(self, path: str, dest: Path, cancel_cb) -> int:
        conn = self._conn(timeout=120.0)
        total = 0
        try:
            conn.request("GET", f"{self.base_path}{path}", headers=self._headers())
            resp = conn.getresponse()
            if resp.status >= 400:
                raw = resp.read().decode("utf-8", errors="ignore")[:200]
                raise RuntimeError(f"Falha no download (HTTP {resp.status}): {raw}")
            with open(str(dest), "wb") as fh:
                while True:
                    if cancel_cb():
                        raise RuntimeError("CANCELLED")
                    chunk = resp.read(512 * 1024)
                    if not chunk:
                        break
                    fh.write(chunk)
                    total += len(chunk)
            return total
        finally:
            conn.close()

    def upload_stream(self, path: str, src: Path) -> Dict[str, Any]:
        size = src.stat().st_size
        conn = self._conn(timeout=300.0)
        try:
            conn.putrequest("POST", f"{self.base_path}{path}")
            conn.putheader("Authorization", f"Bearer {self.token}")
            conn.putheader("Content-Type", "application/octet-stream")
            conn.putheader("Content-Length", str(size))
            conn.endheaders()
            with open(str(src), "rb") as fh:
                while True:
                    chunk = fh.read(512 * 1024)
                    if not chunk:
                        break
                    conn.send(chunk)
            resp = conn.getresponse()
            raw = resp.read()
            if resp.status >= 400:
                raise RuntimeError(f"Falha no upload (HTTP {resp.status}): {raw.decode('utf-8', errors='ignore')[:200]}")
            return json.loads(raw.decode("utf-8")) if raw else {"ok": True}
        finally:
            conn.close()


def _register_proc(p: subprocess.Popen) -> None:
    with _ACTIVE_LOCK:
        _ACTIVE_PROCS.append(p)


def _unregister_proc(p: subprocess.Popen) -> None:
    with _ACTIVE_LOCK:
        if p in _ACTIVE_PROCS:
            _ACTIVE_PROCS.remove(p)


def _run_dsp_job(
    job: Dict[str, Any],
    in_path: Path,
    out_path: Path,
    hw_encoders: List[str],
    threads: int,
    report_cb,
) -> None:
    profile = job["profile"]
    preset, vf_tmpl = PROFILE_FILTERS.get(profile, PROFILE_FILTERS["cinema"])
    dst_w, dst_h = int(job["dst_w"]), int(job["dst_h"])
    codec = job["codec"]
    crf = int(job["crf"])
    maxrate = int(job["maxrate_kbps"])
    duration = float(job.get("duration") or 0.0)
    eff_hw = [e for e in hw_encoders if not (e.endswith("_qsv") and (dst_w > 3840 or dst_h > 2160))]
    enc_args, is_vaapi = _pick_encoder(codec, eff_hw, preset, crf, maxrate, threads)
    chosen_enc = enc_args[1] if len(enc_args) > 1 else ""
    vf = vf_tmpl.format(w=dst_w, h=dst_h)
    pre: List[str] = []
    if is_vaapi:
        pre = ["-vaapi_device", "/dev/dri/renderD128"]
        vf = vf.replace("format=yuv420p", "format=nv12,hwupload")
    elif chosen_enc.endswith("_qsv"):
        vf = vf.replace("format=yuv420p", "format=nv12")

    audio_codec = str(job.get("audio_codec") or "").lower()
    audio_args = ["-c:a", "copy"] if audio_codec == "aac" else ["-c:a", "aac", "-b:a", "192k", "-ac", "2"]

    cmd = [
        _FFMPEG_BIN,
        "-y",
        "-hide_banner",
        *pre,
        "-i",
        str(in_path),
        "-map",
        "0:v:0",
        "-map",
        "0:a:0?",
        "-vf",
        vf,
        *enc_args,
        *audio_args,
        "-movflags",
        "+faststart",
        "-progress",
        "pipe:1",
        "-nostats",
        str(out_path),
    ]
    proc = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, bufsize=1, **_subproc_kwargs())
    _register_proc(proc)
    fps = 0.0
    speed = ""
    last_report = 0.0
    cancelled = False
    try:
        assert proc.stdout is not None
        for line in proc.stdout:
            line = line.strip()
            if "=" not in line:
                continue
            k, v = line.split("=", 1)
            if k == "fps":
                try:
                    fps = float(v)
                except ValueError:
                    pass
            elif k == "speed":
                speed = v.strip()
            elif k == "out_time_us" and duration > 0:
                try:
                    cur_s = max(0.0, int(v) / 1_000_000.0)
                    now = time.monotonic()
                    if now - last_report >= 2.0:
                        last_report = now
                        pct = min(99.0, (cur_s / duration) * 100.0)
                        sp_num = 0.0
                        try:
                            sp_num = float(speed.lower().rstrip("x"))
                        except ValueError:
                            pass
                        eta = int((duration - cur_s) / sp_num) if sp_num > 0 and duration > cur_s else None
                        if report_cb(pct, fps, speed, eta):
                            cancelled = True
                            proc.terminate()
                            break
                except ValueError:
                    pass
        rc = proc.wait(timeout=10.0)
        if cancelled or _STOP_EVENT.is_set():
            raise RuntimeError("CANCELLED")
        if rc != 0:
            err = (proc.stderr.read() if proc.stderr else "")[-300:]
            raise RuntimeError(f"FFmpeg falhou (rc={rc}): {err.strip()}")
    finally:
        if proc.poll() is None:
            proc.kill()
        _unregister_proc(proc)


_NCNN_NET_CACHE: Dict[Tuple[Any, ...], Any] = {}


def _get_cached_ncnn_net(
    ai_info: Dict[str, Any],
    threads: int,
    ncnn_mod,
    model_key: str = "general_v3",
    model_dir: Optional[Path] = None,
    auto_download: bool = True,
) -> Tuple[Any, int, str]:
    use_vk = bool(ai_info["use_vk"])
    gpu_idx = int(ai_info.get("gpu_idx", -1))
    fp16_vk = bool(ai_info.get("fp16_vk", True))
    if model_dir is not None:
        p_path, b_path, model_scale, model_name = _ensure_ai_model(model_key, model_dir, auto_download)
    else:
        p_path, b_path, model_scale, model_name = Path(ai_info["param"]), Path(ai_info["bin"]), 2, MODEL_BASE
    key = (str(p_path), str(b_path), use_vk, gpu_idx, fp16_vk, threads)
    net = _NCNN_NET_CACHE.get(key)
    if net is not None:
        return net, model_scale, model_name
    if use_vk:
        _log(f"  Carregando modelo '{model_name}' ({model_scale}×) na GPU [{gpu_idx}] {ai_info.get('gpu_name', '')} (1ª vez pode levar ~10-20s)...")
    else:
        _log(f"  Carregando modelo '{model_name}' ({model_scale}×) na CPU...")
    net = ncnn_mod.Net()
    net.opt.use_vulkan_compute = use_vk
    if use_vk and gpu_idx >= 0 and hasattr(net, "set_vulkan_device"):
        net.set_vulkan_device(gpu_idx)
    if use_vk:
        net.opt.use_fp16_packed = fp16_vk
        net.opt.use_fp16_storage = fp16_vk
        net.opt.use_fp16_arithmetic = False
    else:
        net.opt.use_fp16_packed = True
        net.opt.use_fp16_storage = True
        net.opt.use_fp16_arithmetic = True
    net.opt.num_threads = threads
    if net.load_param(str(p_path)) != 0 or net.load_model(str(b_path)) != 0:
        raise RuntimeError(f"Falha ao carregar modelo NCNN '{model_name}'.")
    _NCNN_NET_CACHE[key] = net
    return net, model_scale, model_name


def _apply_exif_cv2(img, exif_ori: int, cv2_mod):
    if exif_ori == 2:
        return cv2_mod.flip(img, 1)
    if exif_ori == 3:
        return cv2_mod.rotate(img, cv2_mod.ROTATE_180)
    if exif_ori == 4:
        return cv2_mod.flip(img, 0)
    if exif_ori == 5:
        return cv2_mod.flip(cv2_mod.rotate(img, cv2_mod.ROTATE_90_CLOCKWISE), 1)
    if exif_ori == 6:
        return cv2_mod.rotate(img, cv2_mod.ROTATE_90_CLOCKWISE)
    if exif_ori == 7:
        return cv2_mod.flip(cv2_mod.rotate(img, cv2_mod.ROTATE_90_COUNTERCLOCKWISE), 1)
    if exif_ori == 8:
        return cv2_mod.rotate(img, cv2_mod.ROTATE_90_COUNTERCLOCKWISE)
    return img


def _run_image_job(
    job: Dict[str, Any],
    in_path: Path,
    out_path: Path,
    ai_info: Dict[str, Any],
    threads: int,
    tile: int,
    model_dir: Path,
    auto_download: bool,
) -> None:
    import cv2  # type: ignore
    import numpy as np  # type: ignore

    scale = int(job.get("scale") or 2)
    profile = str(job.get("profile") or "ai").lower()
    fmt = str(job.get("fmt") or "png").lower()
    exif_ori = int(job.get("exif_ori") or 1)
    model_key = str(job.get("ai_model") or "high_fidelity")

    img = cv2.imread(str(in_path), cv2.IMREAD_UNCHANGED)
    if img is None:
        raise RuntimeError("Não foi possível ler a imagem recebida.")
    img = _apply_exif_cv2(img, exif_ori, cv2)

    alpha = None
    keep_alpha = fmt in ("png", "webp") and img.ndim == 3 and img.shape[2] == 4
    if img.ndim == 2:
        bgr = cv2.cvtColor(img, cv2.COLOR_GRAY2BGR)
    elif img.shape[2] == 4:
        if keep_alpha:
            alpha = img[:, :, 3]
        bgr = img[:, :, :3]
    else:
        bgr = img

    h, w = bgr.shape[:2]
    dst_w, dst_h = w * scale, h * scale

    if profile == "ai":
        import ncnn  # type: ignore
        net, model_scale, model_name = _get_cached_ncnn_net(
            ai_info, threads, ncnn, model_key=model_key, model_dir=model_dir, auto_download=auto_download
        )
        _log(f"  Imagem IA: modelo='{model_name}' ({model_scale}×) · {w}×{h} → {dst_w}×{dst_h}")
        passes = 1 if model_scale >= scale else 2
        cur = np.ascontiguousarray(bgr)
        for _ in range(passes):
            cur = _ncnn_upscale_frame(net, cur, tile, 8, model_scale, ncnn, np)
        if cur.shape[1] != dst_w or cur.shape[0] != dst_h:
            interp = cv2.INTER_AREA if (dst_w < cur.shape[1] or dst_h < cur.shape[0]) else cv2.INTER_CUBIC
            cur = cv2.resize(cur, (dst_w, dst_h), interpolation=interp)
        out_bgr = cur
    else:
        work = cv2.bilateralFilter(bgr, 5, 22, 22) if profile == "photo" else bgr
        up = cv2.resize(work, (dst_w, dst_h), interpolation=cv2.INTER_LANCZOS4)
        sigma = 1.4 if profile == "photo" else 1.0
        amount = 1.2 if profile == "photo" else 0.85
        blur = cv2.GaussianBlur(up, (0, 0), sigma)
        out_bgr = cv2.addWeighted(up, 1.0 + amount, blur, -amount, 0)

    if alpha is not None:
        alpha_up = cv2.resize(alpha, (dst_w, dst_h), interpolation=cv2.INTER_LANCZOS4)
        final_img = cv2.merge([out_bgr[:, :, 0], out_bgr[:, :, 1], out_bgr[:, :, 2], alpha_up])
    else:
        final_img = out_bgr

    params: List[int] = []
    if fmt in ("jpg", "jpeg"):
        params = [int(cv2.IMWRITE_JPEG_QUALITY), 94]
    elif fmt == "webp":
        params = [int(cv2.IMWRITE_WEBP_QUALITY), 92]
    ok = cv2.imwrite(str(out_path), final_img, params)
    if not ok or not out_path.is_file() or out_path.stat().st_size < 100:
        raise RuntimeError("Falha ao gravar imagem ampliada.")


def _run_ai_ncnn_job(
    job: Dict[str, Any],
    in_path: Path,
    out_path: Path,
    ai_info: Dict[str, Any],
    hw_encoders: List[str],
    threads: int,
    tile: int,
    report_cb,
    model_dir: Optional[Path] = None,
    auto_download: bool = True,
) -> None:
    import cv2  # type: ignore
    import ncnn  # type: ignore
    import numpy as np  # type: ignore

    src_w, src_h = int(job["src_w"]), int(job["src_h"])
    dst_w, dst_h = int(job["dst_w"]), int(job["dst_h"])
    fps = float(job.get("fps") or 24.0)
    duration = float(job.get("duration") or 0.0)
    codec = job["codec"]
    crf = int(job["crf"])
    maxrate = int(job["maxrate_kbps"])
    audio_codec = str(job.get("audio_codec") or "").lower()
    model_key = str(job.get("ai_model") or "general_v3")

    net, model_scale, model_name = _get_cached_ncnn_net(
        ai_info, threads, ncnn, model_key=model_key, model_dir=model_dir, auto_download=auto_download
    )
    if ai_info.get("use_vk"):
        mode_lbl = "FP16-storage" if ai_info.get("fp16_vk", True) else "FP32"
        _log(f"  IA [{model_name} · {model_scale}×] em GPU Vulkan [{ai_info.get('gpu_idx', 0)}] {ai_info.get('gpu_name', '')} ({mode_lbl})")
    else:
        _log(f"  IA [{model_name} · {model_scale}×] em CPU (ncnn-cpu)")

    # Always encode AI output with software libx264/libx265: CPU sits idle during GPU inference,
    # and Kaby Lake/older QSV rejects tall vertical resolutions (>2160px) or raw bgr24 pipe edge cases.
    # Reserve 1 CPU thread so the Vulkan GPU driver & OS aren't starved at 100% CPU during encoding.
    enc_threads = max(1, threads - 1)
    enc_args, _ = _pick_encoder(codec, [], "veryfast", crf, maxrate, enc_threads)

    dec_cmd = [
        _FFMPEG_BIN, "-hide_banner", "-loglevel", "error",
        "-i", str(in_path), "-map", "0:v:0",
        "-f", "rawvideo", "-pix_fmt", "bgr24", "-",
    ]
    enc_cmd = [
        _FFMPEG_BIN, "-y", "-hide_banner", "-loglevel", "error",
        "-f", "rawvideo", "-pix_fmt", "bgr24", "-s", f"{dst_w}x{dst_h}", "-r", f"{fps:.6f}", "-i", "-",
    ]
    if audio_codec:
        enc_cmd += ["-i", str(in_path), "-map", "0:v:0", "-map", "1:a:0?"]
        enc_cmd += ["-c:a", "copy"] if audio_codec == "aac" else ["-c:a", "aac", "-b:a", "192k", "-ac", "2"]
    else:
        enc_cmd += ["-map", "0:v:0"]
    enc_cmd += [*enc_args, "-movflags", "+faststart", str(out_path)]

    frame_bytes = src_w * src_h * 3
    total_frames = max(1, int(round(duration * fps))) if duration > 0 else 0

    dec_proc = subprocess.Popen(dec_cmd, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, **_subproc_kwargs())
    enc_proc = subprocess.Popen(enc_cmd, stdin=subprocess.PIPE, stderr=subprocess.PIPE, **_subproc_kwargs(include_stdin=False))
    _register_proc(dec_proc)
    _register_proc(enc_proc)
    stderr_buf = bytearray()
    stderr_thread = threading.Thread(target=_drain_pipe, args=(enc_proc.stderr, stderr_buf, 4096), daemon=True)
    stderr_thread.start()
    done = 0
    t0 = time.monotonic()
    last_report = 0.0
    cancelled = False
    try:
        assert dec_proc.stdout is not None and enc_proc.stdin is not None
        while not _STOP_EVENT.is_set():
            raw = dec_proc.stdout.read(frame_bytes)
            if len(raw) < frame_bytes:
                break
            frame = np.frombuffer(raw, dtype=np.uint8).reshape((src_h, src_w, 3))
            sr = _ncnn_upscale_frame(net, frame, tile, 8, model_scale, ncnn, np)
            sh, sw = sr.shape[:2]
            if sw != dst_w or sh != dst_h:
                interp = cv2.INTER_AREA if (dst_w < sw or dst_h < sh) else cv2.INTER_CUBIC
                sr = cv2.resize(sr, (dst_w, dst_h), interpolation=interp)
            try:
                enc_proc.stdin.write(sr.tobytes())
            except (BrokenPipeError, OSError):
                break
            done += 1
            now = time.monotonic()
            if now - last_report >= 2.0 or done == 1:
                last_report = now
                cur_fps = done / max(0.001, now - t0)
                pct = min(99.0, (done / total_frames) * 100.0) if total_frames > 0 else 0.0
                eta = int((total_frames - done) / cur_fps) if cur_fps > 0 and total_frames > done else None
                sp = f"{cur_fps / fps:.2f}x" if fps > 0 else ""
                if report_cb(pct, cur_fps, sp, eta):
                    cancelled = True
                    break

        try:
            enc_proc.stdin.close()
        except Exception:
            pass
        report_cb(99.0, done / max(0.001, time.monotonic() - t0), "", 1, finish_bar=True)
        _log("  Finalizando codificação (ffmpeg)...")
        enc_rc = enc_proc.wait(timeout=300.0)
        stderr_thread.join(timeout=2.0)
        dec_proc.wait(timeout=5.0)
        if cancelled or _STOP_EVENT.is_set():
            raise RuntimeError("CANCELLED")
        if enc_rc != 0:
            err = bytes(stderr_buf).decode("utf-8", errors="ignore")[-400:]
            raise RuntimeError(f"Encoder falhou (rc={enc_rc}): {err.strip()}")
        if done == 0:
            raise RuntimeError("Nenhum quadro foi decodificado.")
    finally:
        for p in (dec_proc, enc_proc):
            if p.poll() is None:
                p.kill()
            _unregister_proc(p)
        stderr_thread.join(timeout=1.0)


def _process_job(
    client: DeckClient,
    job: Dict[str, Any],
    ai_info: Dict[str, Any],
    hw_encoders: List[str],
    threads: int,
    tile: int,
    force_secure_wipe: bool,
    hb_payload: Optional[Dict[str, Any]] = None,
    model_dir: Optional[Path] = None,
    auto_download: bool = True,
) -> None:
    global _ACTIVE_DIR, _ACTIVE_SECURE_WIPE
    job_id = str(job["job_id"])
    kind = str(job.get("kind") or "job")
    is_preview = kind == "preview"
    is_image = kind == "image"
    if is_image:
        api_prefix = f"/api/upscaler/worker/images/{job_id}"
        kind_label = "Imagem"
    elif is_preview:
        api_prefix = f"/api/upscaler/worker/previews/{job_id}"
        kind_label = "Prévia"
    else:
        api_prefix = f"/api/upscaler/worker/jobs/{job_id}"
        kind_label = "Job"
    is_vault = bool(job.get("vault", False))
    display = str(job.get("display_name") or job_id)
    secure_wipe = is_vault or force_secure_wipe
    in_ext = str(job.get("input_ext") or (".png" if is_image else ".mp4"))
    out_ext = f".{str(job.get('fmt') or 'png').lower()}" if is_image else ".mp4"
    tmpdir, in_ram = _create_job_tmpdir(int(job.get("file_size") or 0))
    _ACTIVE_DIR = tmpdir
    _ACTIVE_SECURE_WIPE = secure_wipe
    in_path = tmpdir / f"in{in_ext}"
    out_path = tmpdir / f"out{out_ext}"

    if is_image:
        _log(
            f"▶ {kind_label} {display} ({job.get('scale', 2)}× · "
            f"{job.get('profile', 'ai')} · model={job.get('ai_model', 'auto')} · temp={'RAM' if in_ram else 'disk'})"
        )
    else:
        _log(
            f"▶ {kind_label} {display} ({job['src_w']}×{job['src_h']} → {job['dst_w']}×{job['dst_h']} · "
            f"{job['profile']} · {job['codec'].upper()} · temp={'RAM' if in_ram else 'disk'})"
        )

    cancel_flag = False
    is_tty = bool(hasattr(sys.stdout, "isatty") and sys.stdout.isatty())
    bar_state: Dict[str, Any] = {"active": False, "last_len": 0, "last_log_pct": -100.0, "last_log_ts": 0.0}
    busy_key = f"preview:{job_id}" if is_preview else job_id

    hb_stop = threading.Event()

    def _job_heartbeat_loop() -> None:
        nonlocal cancel_flag
        while not hb_stop.wait(timeout=15.0):
            if _STOP_EVENT.is_set():
                break
            try:
                body = dict(hb_payload) if hb_payload is not None else {}
                body["busy_job_id"] = busy_key
                hb_res = client.json_req("POST", "/api/upscaler/worker/heartbeat", body, timeout=10.0)
                if hb_res.get("active_job_cancelled"):
                    cancel_flag = True
                    with _ACTIVE_LOCK:
                        for p in list(_ACTIVE_PROCS):
                            if p.poll() is None:
                                try:
                                    p.terminate()
                                except Exception:
                                    pass
                    break
            except Exception:
                pass

    hb_thread = threading.Thread(target=_job_heartbeat_loop, daemon=True)
    hb_thread.start()

    def _report(pct: float, fps: float, speed: str, eta: Optional[int], finish_bar: bool = False) -> bool:
        nonlocal cancel_flag
        if finish_bar:
            _render_progress_bar(kind_label, pct, fps, eta, is_tty, bar_state, finish=True)
        elif fps > 0:
            _render_progress_bar(kind_label, pct, fps, eta, is_tty, bar_state, finish=False)
        try:
            res = client.json_req(
                "POST",
                f"{api_prefix}/progress",
                {"progress_pct": pct, "fps": fps, "speed": speed, "eta_seconds": eta},
                timeout=10.0,
            )
            if res.get("cancel_requested"):
                cancel_flag = True
        except Exception:
            pass
        return cancel_flag or _STOP_EVENT.is_set()

    try:
        client.download_stream(
            f"{api_prefix}/input",
            in_path,
            lambda: _STOP_EVENT.is_set() or cancel_flag,
        )
        if is_image:
            _run_image_job(
                job,
                in_path,
                out_path,
                ai_info,
                threads,
                tile,
                model_dir or (Path.home() / ".termux-deck-worker" / "models"),
                auto_download,
            )
            if not out_path.is_file() or out_path.stat().st_size < 100:
                raise RuntimeError("Imagem de saída está vazia.")
            client.upload_stream(f"{api_prefix}/upload", out_path)
            _log(f"✔ {kind_label} concluída e enviada: {display} (rastro local apagado)")
            return

        _report(1.0, 0.0, "", None)

        if job["profile"] == "ai":
            if not ai_info.get("available"):
                raise RuntimeError("IA Neural indisponível neste worker.")
            if ai_info.get("backend", "").startswith("ncnn-"):
                _run_ai_ncnn_job(
                    job,
                    in_path,
                    out_path,
                    ai_info,
                    hw_encoders,
                    threads,
                    tile,
                    _report,
                    model_dir=model_dir or (Path.home() / ".termux-deck-worker" / "models"),
                    auto_download=auto_download,
                )
            else:
                raise RuntimeError("Backend realesrgan-cli para vídeo não configurado — instale 'ncnn opencv-python-headless numpy'.")
        else:
            _run_dsp_job(job, in_path, out_path, hw_encoders, threads, _report)

        _render_progress_bar(kind_label, 100.0, 0.0, 0, is_tty, bar_state, finish=True)
        if not out_path.is_file() or out_path.stat().st_size <= (500 if is_preview else 1024):
            raise RuntimeError("Saída gerada está vazia.")
        _report(99.5, 0.0, "", 1, finish_bar=True)
        client.upload_stream(f"{api_prefix}/upload", out_path)
        _log(f"✔ {kind_label} concluído e enviado: {display} (rastro local apagado)")
    except Exception as exc:
        _render_progress_bar(kind_label, 0.0, 0.0, None, is_tty, bar_state, finish=True)
        msg = str(exc)
        cancelled = msg == "CANCELLED" or cancel_flag or _STOP_EVENT.is_set()
        _log(f"{'■ Cancelado' if cancelled else '✖ Erro'} ({kind_label}): {display}" + ("" if cancelled else f" — {msg}"))
        try:
            client.json_req(
                "POST",
                f"{api_prefix}/fail",
                {"error": "" if cancelled else msg[:400], "cancelled": cancelled},
                timeout=10.0,
            )
        except Exception:
            pass
    finally:
        hb_stop.set()
        hb_thread.join(timeout=2.0)
        _render_progress_bar(kind_label, 0.0, 0.0, None, is_tty, bar_state, finish=True)
        _destroy_tmpdir(tmpdir, secure=secure_wipe)
        _ACTIVE_DIR = None


def _load_worker_config() -> Dict[str, Any]:
    cfg_path = Path.home() / ".termux-deck-worker" / "config.json"
    if not cfg_path.is_file():
        return {}
    try:
        # utf-8-sig transparently handles BOM written by Windows PowerShell 5.1
        data = json.loads(cfg_path.read_text(encoding="utf-8-sig"))
        return data if isinstance(data, dict) else {}
    except Exception as exc:
        _log(f"Aviso ao ler {cfg_path}: {exc}")
        return {}


def _bench_cache_path() -> Path:
    return Path.home() / ".termux-deck-worker" / "benchmark.json"


def _bench_cache_key(ffmpeg_bin: str, gpu_pref: str, tile: int, threads: int, ai_info: Dict[str, Any]) -> Dict[str, Any]:
    return {
        "ffmpeg_bin": ffmpeg_bin,
        "gpu_pref": (gpu_pref or "auto").strip().lower(),
        "tile": int(tile),
        "threads": int(threads),
        "vk_candidates": [[int(i), str(n)] for i, n in (ai_info.get("vk_candidates") or [])],
    }


def _load_bench_cache(key: Dict[str, Any]) -> Optional[Dict[str, Any]]:
    p = _bench_cache_path()
    if not p.is_file():
        return None
    try:
        data = json.loads(p.read_text(encoding="utf-8-sig"))
        if not isinstance(data, dict) or data.get("key") != key:
            return None
        if float(data.get("ai_in_pxs") or 0.0) <= 0 and float(data.get("dsp_out_pxs_h264") or 0.0) <= 0:
            return None
        return data
    except Exception:
        return None


def _save_bench_cache(key: Dict[str, Any], ai_info: Dict[str, Any], hw_encoders: List[str], ai_pxs: float, dsp_h264: float, dsp_hevc: float) -> None:
    if ai_pxs <= 0 and dsp_h264 <= 0:
        return
    p = _bench_cache_path()
    try:
        p.parent.mkdir(parents=True, exist_ok=True)
        payload = {
            "key": key,
            "saved_at": time.time(),
            "gpu_idx": int(ai_info.get("gpu_idx", -1)),
            "gpu_name": str(ai_info.get("gpu_name") or ""),
            "use_vk": bool(ai_info.get("use_vk", False)),
            "fp16_vk": bool(ai_info.get("fp16_vk", True)),
            "backend": str(ai_info.get("backend") or ""),
            "hw_encoders": list(hw_encoders),
            "ai_in_pxs": float(ai_pxs),
            "dsp_out_pxs_h264": float(dsp_h264),
            "dsp_out_pxs_hevc": float(dsp_hevc),
        }
        p.write_text(json.dumps(payload, indent=2), encoding="utf-8")
        try:
            os.chmod(p, 0o600)
        except OSError:
            pass
    except Exception:
        pass


def main() -> int:
    _configure_stdio_utf8()
    signal.signal(signal.SIGINT, _handle_signal)
    signal.signal(signal.SIGTERM, _handle_signal)

    saved_cfg = _load_worker_config()
    default_server = os.environ.get("DECK_WORKER_SERVER") or str(saved_cfg.get("server") or "")
    default_token = os.environ.get("DECK_WORKER_TOKEN") or str(saved_cfg.get("token") or "")
    default_threads = int(saved_cfg.get("threads") or max(2, min(8, os.cpu_count() or 4)))
    default_tile = int(saved_cfg.get("tile") or 200)
    default_secure = bool(saved_cfg.get("secure_wipe", True))
    default_gpu = str(saved_cfg.get("gpu") or "auto")
    default_model_dir = str(saved_cfg.get("model_dir") or (Path.home() / ".termux-deck-worker" / "models"))

    ap = argparse.ArgumentParser(description="Termux Deck — Worker Externo (PC / GPU Auxiliar)")
    ap.add_argument("--server", default=default_server, help="URL do Termux Deck (ex.: http://192.168.1.100:8000)")
    ap.add_argument("--token", default=default_token, help="Token do worker (tdw_...)")
    ap.add_argument("--threads", type=int, default=default_threads)
    ap.add_argument("--tile", type=int, default=default_tile, help="Tamanho do tile IA (200 recomendado para GPUs 2 GB)")
    ap.add_argument("--gpu", default=default_gpu, help="Seleção de GPU Vulkan: auto, cpu ou índice (ex.: 1)")
    ap.add_argument("--poll", type=float, default=2.0, help="Intervalo de verificação da fila (s)")
    ap.add_argument("--secure-wipe", action="store_true", default=default_secure, help="Sobrescreve arquivos temp com zeros em todos os jobs (sempre ativo no Cofre)")
    ap.add_argument("--skip-benchmark", action="store_true")
    ap.add_argument("--rebenchmark", action="store_true", help="Ignora o cache de benchmark e recalibra o hardware")
    ap.add_argument("--no-auto-download", action="store_true")
    ap.add_argument("--model-dir", default=default_model_dir)
    ap.add_argument("--once", action="store_true", help="Executa no máximo 1 job e encerra")
    ap.add_argument("--self-test", action="store_true", help="Testa hardware, codecs e IA sem conectar ao servidor")
    ap.add_argument("--bench-ai-only", action="store_true", help=argparse.SUPPRESS)
    ap.add_argument("--bench-param", default="", help=argparse.SUPPRESS)
    ap.add_argument("--bench-bin", default="", help=argparse.SUPPRESS)
    ap.add_argument("--bench-gpu-idx", type=int, default=-1, help=argparse.SUPPRESS)
    ap.add_argument("--bench-fp16-vk", action="store_true", help=argparse.SUPPRESS)
    args = ap.parse_args()

    if args.bench_ai_only:
        rc = 0
        try:
            pxs = _bench_ai_single(
                args.bench_param,
                args.bench_bin,
                args.bench_gpu_idx >= 0,
                args.bench_gpu_idx,
                args.threads,
                args.tile,
                fp16_vk=args.bench_fp16_vk,
            )
            print(f"AI_PXS={pxs}", flush=True)
        except Exception as exc:
            print(f"ERR={exc}", file=sys.stderr, flush=True)
            rc = 1
        # Bypass Windows ncnn DllMain vkDestroyInstance deadlock on process exit
        sys.stdout.flush()
        sys.stderr.flush()
        os._exit(rc)

    global _FFMPEG_BIN
    _FFMPEG_BIN = _find_best_ffmpeg()
    cleaned = _cleanup_orphaned_temp_dirs()
    if cleaned:
        _log(f"Limpeza inicial: {cleaned} pasta(s) temporária(s) órfã(s) removida(s).")

    os_name = f"{platform.system()} {platform.release()}"
    cpu_name = _detect_cpu_name()
    _log(f"FFmpeg: {_FFMPEG_BIN}")
    hw_encoders = _probe_hw_encoders()
    ai_info = _detect_ai_backend(Path(args.model_dir), auto_download=not args.no_auto_download, gpu_pref=args.gpu)
    gpu_name = ai_info.get("gpu_name") or _detect_gpu_name()

    _log(f"Sistema: {os_name} | CPU: {cpu_name}")
    _log(f"GPU preferida: {gpu_name or 'N/A'} | IA: {ai_info.get('backend') or 'indisponível'}")
    _log(f"HW Encoders ativos: {', '.join(hw_encoders) if hw_encoders else 'nenhum (usará CPU libx264/libx265)'}")

    client: Optional[DeckClient] = None
    hb_payload: Dict[str, Any] = {
        "hostname": platform.node()[:120],
        "os_name": os_name[:120],
        "cpu_name": cpu_name[:160],
        "gpu_name": gpu_name[:160],
        "ai_available": bool(ai_info.get("available")),
        "ai_backend": str(ai_info.get("backend") or ""),
        "hw_encoders": hw_encoders,
        "ai_in_pxs": 0.0,
        "dsp_out_pxs_h264": 0.0,
        "dsp_out_pxs_hevc": 0.0,
        "busy_job_id": None,
    }

    ffmpeg_ok = bool(_FFMPEG_BIN and (os.path.isfile(_FFMPEG_BIN) or shutil.which(_FFMPEG_BIN)))

    # Send initial heartbeat IMMEDIATELY before benchmark so the PC shows ONLINE in ~1s!
    if not args.self_test:
        if not args.server or not args.token:
            ap.error("--server e --token são obrigatórios (ou defina DECK_WORKER_SERVER / DECK_WORKER_TOKEN).")
        if not ffmpeg_ok:
            _log("ERRO: ffmpeg não encontrado no PATH.")
            return 2
        client = DeckClient(args.server, args.token)
        _log(f"Conectando ao Termux Deck em {args.server}...")
        try:
            client.json_req("POST", "/api/upscaler/worker/heartbeat", hb_payload)
            _log("● Online no painel! Calibrando velocidade em segurança...")
        except Exception as exc:
            _log(f"Aviso na conexão inicial: {exc}")

    ai_pxs = dsp_h264 = dsp_hevc = 0.0
    if not args.skip_benchmark and ffmpeg_ok:
        cache_key = _bench_cache_key(_FFMPEG_BIN, args.gpu, args.tile, args.threads, ai_info)
        cached = None if (args.rebenchmark or args.self_test) else _load_bench_cache(cache_key)
        if cached is not None:
            ai_info["gpu_idx"] = int(cached.get("gpu_idx", ai_info.get("gpu_idx", -1)))
            ai_info["gpu_name"] = str(cached.get("gpu_name") or ai_info.get("gpu_name") or "")
            ai_info["use_vk"] = bool(cached.get("use_vk", False))
            ai_info["fp16_vk"] = bool(cached.get("fp16_vk", True))
            ai_info["backend"] = str(cached.get("backend") or ai_info.get("backend") or "")
            hw_encoders[:] = list(cached.get("hw_encoders") or [])
            ai_pxs = float(cached.get("ai_in_pxs") or 0.0)
            dsp_h264 = float(cached.get("dsp_out_pxs_h264") or 0.0)
            dsp_hevc = float(cached.get("dsp_out_pxs_hevc") or 0.0)
            gpu_name = ai_info.get("gpu_name") or gpu_name
            _log(
                f"Calibração carregada do cache (use --rebenchmark p/ refazer): "
                f"IA={ai_pxs / 1000:.0f}k px/s ({ai_info.get('backend') or 'off'} · {gpu_name or 'CPU'}) | "
                f"H.264={dsp_h264 / 1e6:.1f}M px/s | HEVC={dsp_hevc / 1e6:.1f}M px/s"
            )
        else:
            _log("Calibrando velocidade neste hardware (benchmark isolado)...")
            ai_pxs, dsp_h264, dsp_hevc = _run_benchmark(ai_info, hw_encoders, args.threads, args.tile)
            gpu_name = ai_info.get("gpu_name") or gpu_name
            _save_bench_cache(cache_key, ai_info, hw_encoders, ai_pxs, dsp_h264, dsp_hevc)
            _log(
                f"Benchmark: IA={ai_pxs / 1000:.0f}k px/s ({ai_info.get('backend') or 'off'} · {gpu_name or 'CPU'}) | "
                f"H.264={dsp_h264 / 1e6:.1f}M px/s | HEVC={dsp_hevc / 1e6:.1f}M px/s"
            )
        hb_payload.update(
            {
                "gpu_name": gpu_name[:160],
                "ai_backend": str(ai_info.get("backend") or ""),
                "hw_encoders": list(hw_encoders),
                "ai_in_pxs": ai_pxs,
                "dsp_out_pxs_h264": dsp_h264,
                "dsp_out_pxs_hevc": dsp_hevc,
            }
        )

    if args.self_test:
        return 0
    assert client is not None
    _log("Aguardando tarefas da fila (Ctrl+C ou 'stop' para encerrar)...")
    last_hb = 0.0
    remote_enabled = True
    try:
        while not _STOP_EVENT.is_set():
            now = time.monotonic()
            if now - last_hb >= 10.0:
                last_hb = now
                try:
                    hb_res = client.json_req("POST", "/api/upscaler/worker/heartbeat", hb_payload)
                    new_enabled = bool(hb_res.get("enabled", True))
                    if new_enabled != remote_enabled:
                        remote_enabled = new_enabled
                        if not remote_enabled:
                            _log("Worker pausado pelo painel — em standby (0% CPU/GPU)...")
                        else:
                            _log("Worker reativado pelo painel — aguardando tarefas.")
                except Exception as exc:
                    _log(f"Aviso heartbeat: {exc}")
                    time.sleep(min(10.0, args.poll * 2))
                    continue

            if not remote_enabled:
                _STOP_EVENT.wait(timeout=args.poll)
                continue

            try:
                res = client.json_req("POST", "/api/upscaler/worker/claim")
            except Exception as exc:
                _log(f"Aviso claim: {exc}")
                time.sleep(args.poll)
                continue

            job = res.get("job")
            if job:
                if job.get("kind") == "image":
                    hb_payload["busy_job_id"] = f"image:{job['job_id']}"
                elif job.get("kind") == "preview":
                    hb_payload["busy_job_id"] = f"preview:{job['job_id']}"
                else:
                    hb_payload["busy_job_id"] = job["job_id"]
                _process_job(
                    client,
                    job,
                    ai_info,
                    hw_encoders,
                    args.threads,
                    args.tile,
                    args.secure_wipe,
                    hb_payload=hb_payload,
                    model_dir=Path(args.model_dir),
                    auto_download=not args.no_auto_download,
                )
                hb_payload["busy_job_id"] = None
                try:
                    client.json_req("POST", "/api/upscaler/worker/heartbeat", hb_payload)
                except Exception:
                    pass
                if args.once:
                    return 0
                continue

            if args.once:
                _log("Nenhum job pendente na fila (--once).")
                return 0
            _STOP_EVENT.wait(timeout=args.poll)
    finally:
        if _ACTIVE_DIR is not None:
            _destroy_tmpdir(_ACTIVE_DIR, secure=_ACTIVE_SECURE_WIPE)
        _log("Worker encerrado sem rastros locais.")
        sys.stdout.flush()
        sys.stderr.flush()
        if platform.system() == "Windows" and _NCNN_NET_CACHE:
            os._exit(0)
    return 0


if __name__ == "__main__":
    sys.exit(main())
