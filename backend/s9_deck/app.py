"""Termux Deck — Aplicação principal FastAPI (routers modulares + middlewares + lifespan)."""

from __future__ import annotations

import logging
import os
import threading
import time
import urllib.parse
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI, HTTPException, Request, WebSocket
from fastapi.middleware.gzip import GZipMiddleware
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles

from . import __version__, archives, subtitles, torrents, upscaler
from .config import ensure_dirs, find_frontend_dist
from .file_manager import scan_recent_media_for_auto_cache
from .log_manager import append_log_line
from .process_manager import process_manager
from .routers import ALL_ROUTERS
from .routers.deps import (
    _PUBLIC_DL_TMP,
    _VAULT_DL_TMP,
    FastFileResponse,
    _create_batch_dl_token,
    _consume_batch_dl_token,
    _passive_vault_context,
    _req_host,
    _set_session_cookie,
    _user_files_access,
    _user_vault_unlocked,
    _vault_sid,
)
from .terminal import terminal_websocket

_log_level_name = (os.environ.get("S9_DECK_LOG_LEVEL") or "INFO").upper()
logging.basicConfig(
    level=getattr(logging, _log_level_name, logging.INFO),
    format="%(asctime)s %(levelname)s [%(name)s] %(message)s",
)
logger = logging.getLogger("s9_deck")

ensure_dirs()

_GZIP_SKIP_PREFIXES = (
    "/api/events/stream",
    "/api/logs/",
    "/api/files/download",
    "/api/files/stream-compat",
    "/api/files/thumb",
    "/api/files/video-preview",
    "/api/files/audio-cover",
    "/api/vault/open/download",
    "/api/vault/open/thumb",
    "/api/vault/open/video-preview",
    "/api/vault/open/audio-cover",
    "/api/vault/encrypted/file",
    "/api/upscaler/preview/",
    "/api/upscaler/image/preview/",
    "/api/upscaler/worker/",
    "/api/system/speedtest",
)


class SmartGZipMiddleware:
    """Aplica GZip em JSON/HTML/JS, mas ignora mídia binária, SSE e requisições Range (seek)."""

    def __init__(self, app, minimum_size: int = 1024, compresslevel: int = 5):
        self.app = app
        self.gzip_app = GZipMiddleware(
            app, minimum_size=minimum_size, compresslevel=compresslevel
        )

    async def __call__(self, scope, receive, send):
        if scope["type"] == "http":
            path = scope.get("path", "")
            if path.startswith(_GZIP_SKIP_PREFIXES):
                await self.app(scope, receive, send)
                return
            for k, _v in scope.get("headers") or ():
                if k == b"range":
                    await self.app(scope, receive, send)
                    return
        await self.gzip_app(scope, receive, send)


def _auto_encrypt_worker() -> None:
    tick = 0
    while True:
        time.sleep(15)
        tick += 1
        try:
            if torrents.has_pending_auto_encrypt():
                torrents.process_auto_encrypt_queue()
        except Exception as exc:
            logger.warning("auto_encrypt_queue tick failed: %s", exc)
        if tick % 4 == 0:
            try:
                scan_recent_media_for_auto_cache()
            except Exception as exc:
                logger.warning("auto_cache scan tick failed: %s", exc)
        if tick % 4 == 2:
            try:
                upscaler.scan_watch_folders()
            except Exception as exc:
                logger.warning("upscaler watch scan tick failed: %s", exc)
        if tick % 20 == 0:
            try:
                subtitles.auto_fetch_missing_subtitles_for_media()
            except Exception as exc:
                logger.warning("auto_subtitles tick failed: %s", exc)


@asynccontextmanager
async def lifespan(_app: FastAPI):
    ensure_dirs()
    for tmp_root in (_PUBLIC_DL_TMP, _VAULT_DL_TMP):
        if tmp_root.exists():
            archives.cleanup_temp_dir(tmp_root)
    append_log_line("s9-deck", f"[s9-deck] S9 Deck v{__version__} iniciado")
    process_manager.run_autostart()
    upscaler.start_worker()
    threading.Thread(target=_auto_encrypt_worker, daemon=True).start()
    yield


app = FastAPI(title="Termux Deck", version=__version__, lifespan=lifespan)
app.add_middleware(SmartGZipMiddleware, minimum_size=1024, compresslevel=5)


@app.middleware("http")
async def security_and_cache_middleware(request: Request, call_next):
    path = request.url.path
    # Proteção anti-CSRF entre portas no mesmo IP/host (cookie não é isolado por porta)
    if path.startswith("/api/") and request.method in ("POST", "PUT", "PATCH", "DELETE"):
        auth_hdr = (request.headers.get("authorization") or "").lower()
        if not auth_hdr.startswith("bearer "):
            expected_host = (
                (request.headers.get("x-forwarded-host") or request.headers.get("host") or "")
                .split(",")[0]
                .strip()
                .lower()
            )
            origin = request.headers.get("origin")
            referer = request.headers.get("referer")
            sec_fetch_site = (request.headers.get("sec-fetch-site") or "").lower()
            if origin:
                origin_host = (urllib.parse.urlparse(origin).netloc or "").lower()
                if not expected_host or origin_host != expected_host:
                    return JSONResponse(
                        {"detail": "Origem inválida (proteção CSRF)."}, status_code=403
                    )
            elif referer:
                ref_host = (urllib.parse.urlparse(referer).netloc or "").lower()
                if not expected_host or ref_host != expected_host:
                    return JSONResponse(
                        {"detail": "Origem inválida (proteção CSRF)."}, status_code=403
                    )
            elif sec_fetch_site == "cross-site":
                return JSONResponse(
                    {"detail": "Requisição cross-site bloqueada (proteção CSRF)."},
                    status_code=403,
                )
    response = await call_next(request)
    response.headers.setdefault("X-Content-Type-Options", "nosniff")
    response.headers.setdefault("X-Frame-Options", "SAMEORIGIN")
    response.headers.setdefault("Referrer-Policy", "same-origin")
    if path.startswith("/api/vault/"):
        response.headers["Cache-Control"] = "private, no-store"
    elif path.startswith("/assets/") and response.status_code == 200:
        response.headers.setdefault("Cache-Control", "public, max-age=31536000, immutable")
    return response


for _router in ALL_ROUTERS:
    app.include_router(_router)


# --- Terminal WebSocket (autenticado + permissão 'terminal') ---

@app.websocket("/api/terminal/ws")
async def ws_terminal(websocket: WebSocket) -> None:
    await terminal_websocket(websocket)


# --- Frontend SPA ---

FRONTEND_DIST: Path = find_frontend_dist()
_ASSETS_DIR = FRONTEND_DIST / "assets"
if _ASSETS_DIR.is_dir():
    app.mount("/assets", StaticFiles(directory=str(_ASSETS_DIR)), name="assets")


@app.get("/{full_path:path}")
def serve_spa(full_path: str):
    if full_path.startswith("api/"):
        raise HTTPException(status_code=404, detail="Endpoint não encontrado")
    index_file = FRONTEND_DIST / "index.html"
    if full_path:
        candidate = (FRONTEND_DIST / full_path).resolve()
        try:
            candidate.relative_to(FRONTEND_DIST.resolve())
            if candidate.is_file():
                return FileResponse(str(candidate))
        except ValueError:
            pass
    if index_file.is_file():
        return FileResponse(str(index_file))
    return {
        "ok": True,
        "message": "S9 Deck backend ativo. Frontend ainda não foi compilado.",
    }
