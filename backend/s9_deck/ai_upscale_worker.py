import logging
logger = logging.getLogger(__name__)
import argparse
import os
import signal
import subprocess
import sys
import threading
import time
from pathlib import Path
from typing import Optional

import cv2
import ncnn
import numpy as np

from .ai_models import ensure_ai_model

_STOP = False


def _drain_stderr(pipe, buf: bytearray, max_bytes: int = 4096) -> None:
    if pipe is None:
        return
    try:
        while True:
            chunk = pipe.read(1024)
            if not chunk:
                break
            buf.extend(chunk)
            if len(buf) > max_bytes:
                del buf[: len(buf) - max_bytes]
    except Exception as _exc:
        logger.debug("Ignored exception in %s: %s", __name__, _exc)


def _handle_sigterm(_signum, _frame) -> None:
    global _STOP
    _STOP = True


def _pick_device() -> tuple[bool, str]:
    try:
        count = ncnn.get_gpu_count()
        for i in range(count):
            name = str(ncnn.get_gpu_info(i).device_name() or "")
            low = name.lower()
            if name and "llvmpipe" not in low and "swiftshader" not in low:
                return True, name
    except Exception as _exc:
        logger.debug("Ignored exception in %s: %s", __name__, _exc)
    return False, "CPU NEON"


def _infer_tile(net: ncnn.Net, tile_bgr: np.ndarray) -> np.ndarray:
    th, tw = tile_bgr.shape[:2]
    mat_in = ncnn.Mat.from_pixels(tile_bgr, ncnn.Mat.PixelType.PIXEL_BGR2RGB, tw, th)
    mat_in.substract_mean_normalize([], [1.0 / 255.0, 1.0 / 255.0, 1.0 / 255.0])
    ex = net.create_extractor()
    ex.input("data", mat_in)
    ret, mat_out = ex.extract("output")
    if ret != 0:
        raise RuntimeError(f"NCNN extract failed with code {ret}")
    arr = np.array(mat_out, copy=False)  # (3, th*2, tw*2) float32 RGB
    out_bgr = np.clip(arr.transpose(1, 2, 0)[:, :, ::-1] * 255.0 + 0.5, 0, 255).astype(
        np.uint8
    )
    return out_bgr


def upscale_frame_tiled(
    net: ncnn.Net,
    frame_bgr: np.ndarray,
    model_scale: int = 2,
    tile_size: int = 256,
    pad: int = 8,
) -> np.ndarray:
    h, w = frame_bgr.shape[:2]
    if w <= tile_size and h <= tile_size:
        return _infer_tile(net, frame_bgr)

    out = np.empty((h * model_scale, w * model_scale, 3), dtype=np.uint8)
    for y in range(0, h, tile_size):
        for x in range(0, w, tile_size):
            x0 = max(0, x - pad)
            y0 = max(0, y - pad)
            x1 = min(w, x + tile_size + pad)
            y1 = min(h, y + tile_size + pad)
            crop = np.ascontiguousarray(frame_bgr[y0:y1, x0:x1])
            sr = _infer_tile(net, crop)

            px0 = (x - x0) * model_scale
            py0 = (y - y0) * model_scale
            px1 = px0 + min(tile_size, w - x) * model_scale
            py1 = py0 + min(tile_size, h - y) * model_scale
            out[
                y * model_scale : y * model_scale + (py1 - py0),
                x * model_scale : x * model_scale + (px1 - px0),
            ] = sr[py0:py1, px0:px1]
    return out


def _lower_prio() -> None:
    try:
        os.nice(15)
    except Exception as _exc:
        logger.debug("Ignored exception in %s: %s", __name__, _exc)


def main() -> int:
    signal.signal(signal.SIGTERM, _handle_sigterm)
    signal.signal(signal.SIGINT, _handle_sigterm)

    ap = argparse.ArgumentParser()
    ap.add_argument("--input", required=True)
    ap.add_argument("--output", required=True)
    ap.add_argument("--src-w", type=int, required=True)
    ap.add_argument("--src-h", type=int, required=True)
    ap.add_argument("--dst-w", type=int, required=True)
    ap.add_argument("--dst-h", type=int, required=True)
    ap.add_argument("--fps", type=float, default=24.0)
    ap.add_argument("--duration", type=float, default=0.0)
    ap.add_argument("--start", type=float, default=0.0)
    ap.add_argument("--codec", choices=("h264", "hevc"), default="h264")
    ap.add_argument("--crf", type=int, default=22)
    ap.add_argument("--maxrate", type=int, default=4500)
    ap.add_argument("--threads", type=int, default=4)
    ap.add_argument("--audio-copy", action="store_true")
    ap.add_argument("--no-audio", action="store_true")
    ap.add_argument("--tile", type=int, default=256)
    ap.add_argument("--model", default="lsdir_compact")
    args = ap.parse_args()

    try:
        param_path, bin_path, model_scale = ensure_ai_model(args.model)
    except Exception as exc:
        print(f"ERROR {exc}", flush=True)
        return 2

    eff_tile = min(args.tile, 160) if model_scale == 4 else args.tile

    use_vk, dev_name = _pick_device()
    print(f"DEVICE {dev_name} (vulkan={int(use_vk)}, model={param_path.stem}, scale={model_scale}x)", flush=True)

    net = ncnn.Net()
    net.opt.use_vulkan_compute = use_vk
    net.opt.use_fp16_packed = True
    net.opt.use_fp16_storage = not use_vk
    net.opt.use_fp16_arithmetic = not use_vk
    net.opt.num_threads = max(1, min(6, args.threads))
    if net.load_param(str(param_path)) != 0 or net.load_model(str(bin_path)) != 0:
        print("ERROR Falha ao carregar modelo NCNN.", flush=True)
        return 3

    in_args = ["ffmpeg", "-hide_banner", "-loglevel", "error"]
    if args.start > 0:
        in_args += ["-ss", f"{args.start:.3f}"]
    in_args += ["-i", args.input]
    if args.duration > 0:
        in_args += ["-t", f"{args.duration:.3f}"]
    in_args += [
        "-map",
        "0:v:0",
        "-f",
        "rawvideo",
        "-pix_fmt",
        "bgr24",
        "-",
    ]

    enc_args = [
        "ffmpeg",
        "-y",
        "-hide_banner",
        "-loglevel",
        "error",
        "-f",
        "rawvideo",
        "-pix_fmt",
        "bgr24",
        "-s",
        f"{args.dst_w}x{args.dst_h}",
        "-r",
        f"{args.fps:.6f}",
        "-i",
        "-",
    ]
    if not args.no_audio:
        if args.start > 0:
            enc_args += ["-ss", f"{args.start:.3f}"]
        enc_args += ["-i", args.input]
        if args.duration > 0:
            enc_args += ["-t", f"{args.duration:.3f}"]
        enc_args += ["-map", "0:v:0", "-map", "1:a:0?"]
    else:
        enc_args += ["-map", "0:v:0"]

    if args.codec == "hevc":
        enc_args += [
            "-c:v",
            "libx265",
            "-preset",
            "veryfast",
            "-crf",
            str(args.crf),
            "-pix_fmt",
            "yuv420p",
            "-tag:v",
            "hvc1",
            "-x265-params",
            (
                f"log-level=error:pools={max(1, min(6, args.threads))}:"
                f"vbv-maxrate={args.maxrate}:vbv-bufsize={args.maxrate * 2}"
            ),
        ]
    else:
        enc_args += [
            "-c:v",
            "libx264",
            "-preset",
            "veryfast",
            "-crf",
            str(args.crf),
            "-pix_fmt",
            "yuv420p",
            "-maxrate",
            f"{args.maxrate}k",
            "-bufsize",
            f"{args.maxrate * 2}k",
            "-threads",
            str(max(1, min(6, args.threads))),
        ]

    if not args.no_audio:
        if args.audio_copy:
            enc_args += ["-c:a", "copy"]
        else:
            enc_args += ["-c:a", "aac", "-b:a", "192k", "-ac", "2"]

    enc_args += ["-movflags", "+faststart", args.output]

    frame_bytes = args.src_w * args.src_h * 3
    total_frames = max(1, int(round(args.duration * args.fps))) if args.duration > 0 else 0

    dec_proc: Optional[subprocess.Popen] = None
    enc_proc: Optional[subprocess.Popen] = None
    stderr_buf = bytearray()
    stderr_thread: Optional[threading.Thread] = None
    done = 0
    t_start = time.monotonic()

    try:
        dec_proc = subprocess.Popen(
            in_args, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, preexec_fn=_lower_prio
        )
        enc_proc = subprocess.Popen(
            enc_args, stdin=subprocess.PIPE, stderr=subprocess.PIPE, preexec_fn=_lower_prio
        )
        stderr_thread = threading.Thread(target=_drain_stderr, args=(enc_proc.stderr, stderr_buf, 4096), daemon=True)
        stderr_thread.start()
        assert dec_proc.stdout is not None and enc_proc.stdin is not None

        while not _STOP:
            raw = dec_proc.stdout.read(frame_bytes)
            if len(raw) < frame_bytes:
                break
            frame = np.frombuffer(raw, dtype=np.uint8).reshape((args.src_h, args.src_w, 3))
            sr = upscale_frame_tiled(net, frame, model_scale=model_scale, tile_size=eff_tile, pad=8)
            sh, sw = sr.shape[:2]
            if sw != args.dst_w or sh != args.dst_h:
                interp = cv2.INTER_AREA if (args.dst_w < sw or args.dst_h < sh) else cv2.INTER_CUBIC
                sr = cv2.resize(sr, (args.dst_w, args.dst_h), interpolation=interp)
            enc_proc.stdin.write(sr.tobytes())
            done += 1
            elapsed = max(0.001, time.monotonic() - t_start)
            cur_fps = done / elapsed
            print(f"PROGRESS {done} {total_frames} {cur_fps:.3f}", flush=True)

        try:
            enc_proc.stdin.close()
        except Exception as _exc:
            logger.debug("Ignored exception in %s: %s", __name__, _exc)
        enc_rc = enc_proc.wait(timeout=180.0)
        if stderr_thread is not None:
            stderr_thread.join(timeout=2.0)
        enc_err = ""
        if enc_rc != 0:
            try:
                enc_err = bytes(stderr_buf).decode("utf-8", errors="ignore").strip()[-300:]
            except Exception as _exc:
                logger.debug("Ignored exception in %s: %s", __name__, _exc)
        dec_proc.wait(timeout=5.0)

        if _STOP:
            try:
                Path(args.output).unlink(missing_ok=True)
            except Exception as _exc:
                logger.debug("Ignored exception in %s: %s", __name__, _exc)
            return 143
        if enc_rc != 0:
            print(f"ERROR Encoder falhou ({enc_rc}): {enc_err or 'sem detalhes'}", flush=True)
            return enc_rc
        if done == 0:
            print("ERROR Nenhum quadro foi decodificado do vídeo.", flush=True)
            return 1
        return 0
    except Exception as exc:
        print(f"ERROR {exc}", flush=True)
        return 1
    finally:
        for p in (dec_proc, enc_proc):
            if p is not None and p.poll() is None:
                try:
                    p.terminate()
                    p.wait(timeout=3.0)
                except Exception:
                    try:
                        p.kill()
                    except Exception as _exc:
                        logger.debug("Ignored exception in %s: %s", __name__, _exc)


if __name__ == "__main__":
    sys.exit(main())
