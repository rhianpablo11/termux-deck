import asyncio
import json
import os
from collections import deque
from pathlib import Path
from typing import AsyncIterator, Dict, List

from fastapi import HTTPException, Request

from .config import LOGS_DIR, ensure_dirs, is_safe_slug

MAX_LOG_BYTES = 2 * 1024 * 1024  # 2 MB
MAX_BACKUPS = 3


def get_log_path(service_id: str) -> Path:
    if not is_safe_slug(service_id):
        raise HTTPException(status_code=400, detail="Identificador de log inválido")
    ensure_dirs()
    return LOGS_DIR / f"{service_id}.log"


def rotate_log_if_needed(
    path: Path, max_bytes: int = MAX_LOG_BYTES, backups: int = MAX_BACKUPS
) -> None:
    try:
        if not path.exists() or path.stat().st_size < max_bytes:
            return
    except OSError:
        return

    for idx in range(backups, 0, -1):
        src = path if idx == 1 else path.with_name(f"{path.name}.{idx - 1}")
        dst = path.with_name(f"{path.name}.{idx}")
        if src.exists():
            try:
                if dst.exists():
                    dst.unlink()
                src.replace(dst)
            except OSError:
                pass


def append_log_line(service_id: str, line: str) -> None:
    path = get_log_path(service_id)
    rotate_log_if_needed(path)
    try:
        with path.open("a", encoding="utf-8", errors="replace") as fh:
            fh.write(line.rstrip("\n") + "\n")
    except OSError:
        pass


def read_tail(service_id: str, lines: int = 200) -> Dict:
    path = get_log_path(service_id)
    if not path.exists():
        return {
            "service_id": service_id,
            "exists": False,
            "size_bytes": 0,
            "lines": [],
        }
    lines = max(1, min(2000, lines))
    tail: deque = deque(maxlen=lines)
    size_bytes = 0
    try:
        size_bytes = path.stat().st_size
        with path.open("r", encoding="utf-8", errors="replace") as fh:
            for line in fh:
                tail.append(line.rstrip("\r\n"))
    except OSError:
        pass

    return {
        "service_id": service_id,
        "exists": True,
        "size_bytes": size_bytes,
        "lines": list(tail),
    }


def clear_log(service_id: str) -> Dict:
    path = get_log_path(service_id)
    try:
        with path.open("w", encoding="utf-8") as fh:
            fh.truncate(0)
        os.chmod(path, 0o600)
    except OSError as exc:
        raise HTTPException(status_code=500, detail=f"Falha ao limpar log: {exc}")
    return {"service_id": service_id, "cleared": True}


async def stream_log_sse(
    service_id: str, request: Request, initial_lines: int = 120
) -> AsyncIterator[str]:
    path = get_log_path(service_id)

    # Envia últimas linhas imediatamente
    snapshot = read_tail(service_id, lines=initial_lines)
    init_payload = json.dumps(
        {"type": "init", "lines": snapshot["lines"], "size_bytes": snapshot["size_bytes"]},
        ensure_ascii=False,
    )
    yield f"data: {init_payload}\n\n"

    last_pos = snapshot["size_bytes"]
    last_inode = None
    if path.exists():
        try:
            st = path.stat()
            last_inode = st.st_ino
            last_pos = st.st_size
        except OSError:
            pass

    keepalive_counter = 0
    while True:
        if await request.is_disconnected():
            break

        await asyncio.sleep(0.4)
        keepalive_counter += 1

        if path.exists():
            try:
                st = path.stat()
                if (last_inode is not None and st.st_ino != last_inode) or st.st_size < last_pos:
                    # Log truncado ou rotacionado
                    last_inode = st.st_ino
                    last_pos = 0
                    yield f"data: {json.dumps({'type': 'reset'}, ensure_ascii=False)}\n\n"
                if st.st_size > last_pos:
                    new_lines: List[str] = []
                    with path.open("r", encoding="utf-8", errors="replace") as fh:
                        fh.seek(last_pos)
                        for line in fh:
                            new_lines.append(line.rstrip("\r\n"))
                        last_pos = fh.tell()
                        last_inode = st.st_ino
                    if new_lines:
                        payload = json.dumps(
                            {"type": "lines", "lines": new_lines, "size_bytes": last_pos},
                            ensure_ascii=False,
                        )
                        yield f"data: {payload}\n\n"
                        keepalive_counter = 0
            except OSError:
                pass
        else:
            last_pos = 0
            last_inode = None

        if keepalive_counter >= 35:  # ~14s
            yield ": keepalive\n\n"
            keepalive_counter = 0
