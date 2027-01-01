import hashlib
import os
import secrets
import threading
import time
import urllib.parse
from pathlib import Path
from typing import Any, Dict, List, Optional

from fastapi import Depends, FastAPI, HTTPException, Query, Request, Response, WebSocket
from fastapi.middleware.gzip import GZipMiddleware
from fastapi.responses import FileResponse, JSONResponse, StreamingResponse
from fastapi.staticfiles import StaticFiles
from starlette.background import BackgroundTask

from . import __version__
from .auth import (
    COOKIE_NAME,
    SESSION_TTL_SECONDS,
    check_rate_limit,
    clear_login_failures,
    create_session_token,
    create_user,
    delete_user,
    get_current_user,
    get_user_from_cookie,
    has_permission,
    is_configured,
    is_setup_code_required,
    list_users,
    record_login_failure,
    require_admin,
    require_auth,
    require_permission,
    setup_initial_account,
    update_own_credentials,
    update_user,
    verify_credentials,
)
from .config import (
    DECK_DIR,
    ensure_dirs,
    find_frontend_dist,
    load_media_settings,
    load_services,
    save_media_settings,
)
from .downloader import (
    download_manager,
    fetch_image_preview_bytes,
    get_engine_status,
    probe_site_images,
    probe_url,
    update_yt_dlp,
)
from .file_manager import (
    THUMB_CACHE_DIR,
    _effective_root,
    _is_forbidden,
    _is_protected_root,
    _resolve_path,
    batch_delete_entries,
    batch_move_entries,
    build_etag,
    cancel_media_cache_prewarm,
    clear_media_cache,
    delete_entry,
    generate_thumbnail,
    generate_video_preview,
    get_bookmarks,
    get_media_cache_prewarm_status,
    get_media_cache_stats,
    get_video_info,
    guess_media_type,
    list_directory,
    make_directory,
    move_entry,
    read_file_content,
    resolve_download_path,
    resolve_existing_dir,
    resolve_existing_entry,
    scan_recent_media_for_auto_cache,
    start_media_cache_prewarm,
    stream_compat_video,
    stream_upload,
    suggest_directories,
    write_file_content,
)
from .log_manager import append_log_line, clear_log, read_tail, stream_log_sse
from .models import (
    ArchiveCompressRequest,
    ArchiveExtractRequest,
    AuthStatusResponse,
    AutostartPatch,
    BatchDownloadPrepareRequest,
    BatchMoveRequest,
    BatchPathsRequest,
    CachePrewarmRequest,
    ChangePasswordRequest,
    DownloadImageProbeRequest,
    DownloadImagesBatchRequest,
    DownloadJobCreate,
    DownloadProbeRequest,
    DupBgScanStartRequest,
    FileContentUpdate,
    FtpConfigUpdate,
    ImageUpscaleApplyRequest,
    ImageUpscaleEstimateRequest,
    ImageUpscalePreviewRequest,
    LoginRequest,
    MediaSettingsUpdate,
    MkdirRequest,
    MoveConflictResolveRequest,
    MoveJobStartRequest,
    MoveRequest,
    ServiceCreate,
    ServiceRuntime,
    ServiceUpdate,
    SetupRequest,
    SubtitleDownloadRequest,
    SubtitleSearchRequest,
    TorrentActionRequest,
    TorrentAddRequest,
    TorrentLimitsRequest,
    TorrentSecurityRequest,
    UpscaleConfigUpdate,
    UpscaleEnqueueRequest,
    UpscaleEstimateRequest,
    UpscalePreviewRequest,
    UpscalePreviewSaveRequest,
    UpscaleWorkerCreate,
    UpscaleWorkerFail,
    UpscaleWorkerHeartbeat,
    UpscaleWorkerProgress,
    UpscaleWorkerUpdate,
    UserCreateRequest,
    UserUpdateRequest,
    VaultBatchMoveRequest,
    VaultBatchTransferRequest,
    VaultBatchImportRequest,
    VaultChangePasswordRequest,
    VaultDecryptToOpenRequest,
    VaultEncryptFromOpenRequest,
    VaultExportToServerRequest,
    VaultImportFromServerRequest,
    VaultRenameEncryptedRequest,
    VaultSettingsRequest,
    VaultSetupRequest,
    VaultUnlockRequest,
)
from .process_manager import process_manager
from .telemetry import collect_telemetry
from .terminal import terminal_websocket
from . import archives, dup_jobs, image_upscaler, move_jobs, storage_tools, subtitles, torrents, trash_manager, upscaler, vault

ensure_dirs()

class FastFileResponse(FileResponse):
    """FileResponse com buffer de 512 KB (8x maior que o padrão 64 KB do Starlette)."""
    chunk_size = 512 * 1024


_GZIP_SKIP_PREFIXES = (
    "/api/files/download",
    "/api/files/stream-compat",
    "/api/files/thumb",
    "/api/files/video-preview",
    "/api/vault/open/download",
    "/api/vault/open/thumb",
    "/api/vault/open/video-preview",
    "/api/vault/encrypted/file",
    "/api/upscaler/preview/",
    "/api/upscaler/image/preview/",
    "/api/upscaler/worker/",
    "/api/system/speedtest",
)


class SmartGZipMiddleware:
    """Aplica GZip em JSON/HTML/JS, mas ignora mídia binária e requisições Range (seek)."""

    def __init__(self, app, minimum_size: int = 1024, compresslevel: int = 5):
        self.app = app
        self.gzip_app = GZipMiddleware(app, minimum_size=minimum_size, compresslevel=compresslevel)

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


app = FastAPI(title="Termux Deck", version=__version__)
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


def _set_session_cookie(response: Response, token: str) -> None:
    response.set_cookie(
        key=COOKIE_NAME,
        value=token,
        max_age=SESSION_TTL_SECONDS,
        httponly=True,
        samesite="lax",
        secure=False,
    )


def _user_files_access(user: Dict[str, Any]):
    if user.get("role") == "admin":
        return "full", None
    perms = user.get("permissions") or {}
    scope = perms.get("files_scope", "media")
    if scope not in ("full", "media", "custom"):
        scope = "media"
    custom_root = perms.get("files_root") if scope == "custom" else None
    return scope, custom_root


def _vault_sid(request: Request) -> str:
    raw = request.cookies.get(COOKIE_NAME) or ""
    if not raw:
        return ""
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()[:32]


def _user_vault_unlocked(request: Request, user: Dict[str, Any]) -> bool:
    return has_permission(user, "vault") and bool(
        vault.get_status(user["username"], _vault_sid(request)).get("unlocked")
    )


def _auto_encrypt_worker() -> None:
    tick = 0
    while True:
        time.sleep(15)
        tick += 1
        try:
            if torrents.has_pending_auto_encrypt():
                torrents.process_auto_encrypt_queue()
        except Exception:
            pass
        if tick % 4 == 0:
            try:
                scan_recent_media_for_auto_cache()
            except Exception:
                pass
        if tick % 4 == 2:
            try:
                upscaler.scan_watch_folders()
            except Exception:
                pass
        if tick % 20 == 0:
            try:
                subtitles.auto_fetch_missing_subtitles_for_media()
            except Exception:
                pass


_PUBLIC_DL_TMP = (DECK_DIR / ".tmp_dl").resolve()
_VAULT_DL_TMP = (vault.VAULT_DIR / ".cache" / ".tmp_dl").resolve()
_BATCH_DL_LOCK = threading.Lock()
_BATCH_DL_TOKENS: Dict[str, Dict[str, Any]] = {}
_BATCH_DL_TTL = 120.0


def _prune_batch_dl_tokens_unlocked() -> None:
    now = time.monotonic()
    stale = [k for k, v in _BATCH_DL_TOKENS.items() if (now - v["ts"]) > _BATCH_DL_TTL]
    for k in stale:
        _BATCH_DL_TOKENS.pop(k, None)


def _create_batch_dl_token(
    username: str,
    is_vault: bool,
    vault_sid: str,
    paths: List[str],
    filename: str,
) -> str:
    tok = secrets.token_urlsafe(24)
    with _BATCH_DL_LOCK:
        _prune_batch_dl_tokens_unlocked()
        _BATCH_DL_TOKENS[tok] = {
            "ts": time.monotonic(),
            "username": username,
            "is_vault": is_vault,
            "vault_sid": vault_sid,
            "paths": paths,
            "filename": filename,
        }
    return tok


def _consume_batch_dl_token(
    token: str,
    username: str,
    is_vault: bool,
    vault_sid: str,
) -> Dict[str, Any]:
    with _BATCH_DL_LOCK:
        _prune_batch_dl_tokens_unlocked()
        entry = _BATCH_DL_TOKENS.pop(token, None)
    if not entry:
        raise HTTPException(status_code=404, detail="Link de download expirado ou inválido.")
    if (
        entry["username"] != username
        or entry["is_vault"] != is_vault
        or (is_vault and entry["vault_sid"] != vault_sid)
    ):
        raise HTTPException(status_code=403, detail="Este link de download não pertence à sua sessão.")
    return entry


@app.on_event("startup")
def on_startup() -> None:
    ensure_dirs()
    for tmp_root in (_PUBLIC_DL_TMP, _VAULT_DL_TMP):
        if tmp_root.exists():
            archives.cleanup_temp_dir(tmp_root)
    append_log_line("s9-deck", f"[s9-deck] S9 Deck v{__version__} iniciado")
    process_manager.run_autostart()
    upscaler.start_worker()
    threading.Thread(target=_auto_encrypt_worker, daemon=True).start()


@app.get("/api/health")
def health() -> Dict[str, Any]:
    return {"ok": True, "version": __version__, "service": "s9-deck"}


# --- Auth (público apenas status/setup/login/logout) ---

@app.get("/api/auth/status", response_model=AuthStatusResponse)
def auth_status(request: Request) -> Dict[str, Any]:
    configured = is_configured()
    user = get_user_from_cookie(request.cookies.get(COOKIE_NAME))
    if not user:
        return {
            "configured": configured,
            "authenticated": False,
            "username": None,
            "role": None,
            "permissions": None,
            "setup_code_required": is_setup_code_required(),
        }
    return {
        "configured": configured,
        "authenticated": True,
        "username": user["username"],
        "role": user["role"],
        "permissions": user["permissions"],
        "setup_code_required": False,
    }


@app.post("/api/auth/setup", response_model=AuthStatusResponse)
def auth_setup(body: SetupRequest, response: Response) -> Dict[str, Any]:
    user = setup_initial_account(body.username, body.password, setup_code=body.setup_code)
    _set_session_cookie(response, create_session_token(user["username"]))
    return {
        "configured": True,
        "authenticated": True,
        "username": user["username"],
        "role": user["role"],
        "permissions": user["permissions"],
        "setup_code_required": False,
    }


@app.post("/api/auth/login", response_model=AuthStatusResponse)
def auth_login(body: LoginRequest, request: Request, response: Response) -> Dict[str, Any]:
    if not is_configured():
        raise HTTPException(
            status_code=400, detail="Conta ainda não configurada. Crie seu usuário primeiro."
        )
    check_rate_limit(request)
    user = verify_credentials(body.username, body.password)
    if not user:
        record_login_failure(request)
        raise HTTPException(status_code=401, detail="Usuário ou senha incorretos")
    clear_login_failures(request)
    _set_session_cookie(response, create_session_token(user["username"]))
    return {
        "configured": True,
        "authenticated": True,
        "username": user["username"],
        "role": user["role"],
        "permissions": user["permissions"],
    }


@app.post("/api/auth/logout")
def auth_logout(request: Request, response: Response) -> Dict[str, bool]:
    user = get_user_from_cookie(request.cookies.get(COOKIE_NAME))
    if user:
        vault.lock_vault(user["username"], _vault_sid(request))
    response.delete_cookie(key=COOKIE_NAME)
    return {"ok": True}


@app.post("/api/auth/change-password", response_model=AuthStatusResponse)
def auth_change_password(
    body: ChangePasswordRequest,
    response: Response,
    user: Dict[str, Any] = Depends(require_auth),
) -> Dict[str, Any]:
    old_username = user["username"]
    updated_user, new_token = update_own_credentials(
        actor_username=old_username,
        current_password=body.current_password,
        new_username=body.new_username,
        new_password=body.new_password,
    )
    if body.new_password or updated_user["username"].lower() != old_username.lower():
        vault.lock_all_for_user(old_username)
        vault.lock_all_for_user(updated_user["username"])
    _set_session_cookie(response, new_token)
    return {
        "configured": True,
        "authenticated": True,
        "username": updated_user["username"],
        "role": updated_user["role"],
        "permissions": updated_user["permissions"],
    }


# --- User Management (admin only) ---

@app.get("/api/users", dependencies=[Depends(require_admin)])
def api_list_users() -> List[Dict[str, Any]]:
    return list_users()


@app.post("/api/users", dependencies=[Depends(require_admin)])
def api_create_user(body: UserCreateRequest) -> Dict[str, Any]:
    perms = body.permissions.dict() if body.permissions is not None else None
    return create_user(
        username=body.username,
        password=body.password,
        role=body.role,
        permissions=perms,
        create_files_root=body.create_files_root,
        scaffold_user_dirs=body.scaffold_user_dirs,
    )


@app.put("/api/users/{username}", dependencies=[Depends(require_admin)])
def api_update_user(username: str, body: UserUpdateRequest) -> Dict[str, Any]:
    perms = body.permissions.dict() if body.permissions is not None else None
    updated = update_user(
        target_username=username,
        role=body.role,
        permissions=perms,
        new_password=body.password,
        create_files_root=body.create_files_root,
        scaffold_user_dirs=body.scaffold_user_dirs,
    )
    if body.password or (updated.get("role") != "admin" and not (updated.get("permissions") or {}).get("vault")):
        vault.lock_all_for_user(username)
    return updated


@app.delete("/api/users/{username}")
def api_delete_user(
    username: str,
    admin: Dict[str, Any] = Depends(require_admin),
) -> Dict[str, Any]:
    res = delete_user(username, actor_username=admin["username"])
    vault.lock_all_for_user(username)
    return res


# --- Telemetry ---

@app.get(
    "/api/telemetry",
    dependencies=[Depends(require_permission("dashboard", "cinema", "system", "services"))],
)
def get_telemetry() -> Dict[str, Any]:
    return collect_telemetry()


# --- Services ---

def _req_host(request: Request) -> str:
    return request.headers.get("x-forwarded-host") or request.headers.get("host") or "localhost"


@app.get("/api/services/discover", dependencies=[Depends(require_permission("services"))])
def discover_service(port: int = Query(..., ge=1, le=65535)) -> Dict[str, Any]:
    return process_manager.discover_service_by_port(port)


@app.get("/api/services", response_model=List[ServiceRuntime])
def list_services(
    request: Request,
    user: Dict[str, Any] = Depends(require_permission("dashboard", "services", "cinema", "system")),
) -> List[Dict[str, Any]]:
    svcs = process_manager.list_services(request_host=_req_host(request))
    if has_permission(user, "dashboard", "services", "system"):
        return svcs
    # Usuário com apenas permissão 'cinema' enxerga somente o Jellyfin
    return [s for s in svcs if s["id"] == "jellyfin"]


@app.post("/api/services", response_model=ServiceRuntime, dependencies=[Depends(require_admin)])
def create_service(body: ServiceCreate, request: Request) -> Dict[str, Any]:
    return process_manager.create_service(body.dict(), request_host=_req_host(request))


@app.put("/api/services/{service_id}", response_model=ServiceRuntime, dependencies=[Depends(require_admin)])
def update_service(
    service_id: str, body: ServiceUpdate, request: Request
) -> Dict[str, Any]:
    updates = {k: v for k, v in body.dict().items() if v is not None}
    return process_manager.update_service(
        service_id, updates, request_host=_req_host(request)
    )


@app.delete("/api/services/{service_id}", dependencies=[Depends(require_admin)])
def delete_service(service_id: str) -> Dict[str, Any]:
    return process_manager.delete_service(service_id)


@app.post("/api/services/{service_id}/start", response_model=ServiceRuntime)
def start_service(
    service_id: str,
    request: Request,
    user: Dict[str, Any] = Depends(require_auth),
) -> Dict[str, Any]:
    if not (has_permission(user, "services") or (service_id == "jellyfin" and has_permission(user, "cinema"))):
        raise HTTPException(status_code=403, detail="Você não tem permissão para iniciar este serviço.")
    return process_manager.start_service(service_id, request_host=_req_host(request))


@app.post("/api/services/{service_id}/stop", response_model=ServiceRuntime)
def stop_service(
    service_id: str,
    request: Request,
    user: Dict[str, Any] = Depends(require_auth),
) -> Dict[str, Any]:
    if not (has_permission(user, "services") or (service_id == "jellyfin" and has_permission(user, "cinema"))):
        raise HTTPException(status_code=403, detail="Você não tem permissão para parar este serviço.")
    return process_manager.stop_service(service_id, request_host=_req_host(request))


@app.post("/api/services/{service_id}/restart", response_model=ServiceRuntime, dependencies=[Depends(require_permission("services"))])
def restart_service(service_id: str, request: Request) -> Dict[str, Any]:
    return process_manager.restart_service(service_id, request_host=_req_host(request))


@app.patch("/api/services/{service_id}/autostart", response_model=ServiceRuntime, dependencies=[Depends(require_permission("services"))])
def patch_autostart(
    service_id: str, body: AutostartPatch, request: Request
) -> Dict[str, Any]:
    return process_manager.set_autostart(
        service_id, body.autostart, request_host=_req_host(request)
    )


# --- Logs ---

@app.get("/api/logs/sources", dependencies=[Depends(require_permission("logs"))])
def list_log_sources() -> List[Dict[str, str]]:
    sources = [{"id": "s9-deck", "name": "Termux Deck (Painel)"}]
    for svc in load_services():
        sources.append({"id": svc["id"], "name": svc.get("name", svc["id"])})
    return sources


@app.get("/api/logs/{source_id}", dependencies=[Depends(require_permission("logs"))])
def get_logs(source_id: str, lines: int = Query(default=200, ge=1, le=2000)) -> Dict[str, Any]:
    return read_tail(source_id, lines=lines)


@app.get("/api/logs/{source_id}/stream", dependencies=[Depends(require_permission("logs"))])
async def stream_logs(
    source_id: str,
    request: Request,
    lines: int = Query(default=120, ge=1, le=1000),
) -> StreamingResponse:
    return StreamingResponse(
        stream_log_sse(source_id, request, initial_lines=lines),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no",
        },
    )


@app.delete("/api/logs/{source_id}", dependencies=[Depends(require_permission("logs"))])
def delete_logs(source_id: str) -> Dict[str, Any]:
    return clear_log(source_id)


# --- File Manager (com escopo media/custom/full por usuário) ---

@app.get("/api/files/suggest-dirs")
def files_suggest_dirs(
    prefix: str = Query(default=""),
    limit: int = Query(default=15, ge=1, le=50),
    user: Dict[str, Any] = Depends(require_permission("files", "downloader", "system")),
) -> List[str]:
    scope, root = _user_files_access(user)
    return suggest_directories(prefix=prefix, scope=scope, custom_root=root, limit=limit)


@app.get("/api/files/bookmarks")
def files_bookmarks(
    user: Dict[str, Any] = Depends(require_permission("files")),
) -> List[Dict[str, str]]:
    scope, root = _user_files_access(user)
    return get_bookmarks(scope=scope, custom_root=root)


@app.get("/api/files/list")
def files_list(
    request: Request,
    path: Optional[str] = Query(default=None),
    hidden: bool = Query(default=False),
    user: Dict[str, Any] = Depends(require_permission("files")),
):
    scope, root = _user_files_access(user)
    is_adm = user.get("role") == "admin"
    res = list_directory(path, show_hidden=hidden, scope=scope, custom_root=root, is_admin=is_adm)
    sig_parts = [res.get("path", ""), "1" if hidden else "0"]
    for ent in res.get("entries", []):
        sig_parts.append(
            f"{ent.get('name','')}|{1 if ent.get('is_dir') else 0}|{ent.get('size',0)}|{ent.get('modified',0)}|{ent.get('duration') or 0}"
        )
    etag = f'W/"{hashlib.sha1(";".join(sig_parts).encode("utf-8", errors="ignore")).hexdigest()[:16]}"'
    inm = request.headers.get("if-none-match")
    if inm and inm == etag:
        return Response(status_code=304, headers={"ETag": etag, "Cache-Control": "private, no-cache"})
    return JSONResponse(content=res, headers={"ETag": etag, "Cache-Control": "private, no-cache"})


@app.get("/api/files/download")
def files_download(
    request: Request,
    path: str = Query(...),
    inline: bool = Query(default=False),
    m: Optional[str] = Query(default=None),
    user: Dict[str, Any] = Depends(require_permission("files")),
):
    scope, root = _user_files_access(user)
    target = resolve_download_path(path, scope=scope, custom_root=root, is_admin=(user.get("role") == "admin"))
    media_type = guess_media_type(target)
    if inline:
        etag = build_etag(target)
        st = target.stat()
        real_m = f"{int(st.st_mtime)}_{st.st_size}"
        # Só cacheia de forma imutável imagens até 25 MB; vídeos e arquivos grandes usam max-age=300
        # para nunca inflar o cache HTTP do navegador no celular.
        is_cacheable_image = media_type.startswith("image/") and st.st_size <= 25 * 1024 * 1024
        cache_hdr = (
            "private, max-age=86400, immutable"
            if (m and m == real_m and is_cacheable_image)
            else "private, max-age=300"
        )
        inm = request.headers.get("if-none-match")
        if inm and inm == etag:
            return Response(status_code=304, headers={"ETag": etag, "Cache-Control": cache_hdr})
        return FastFileResponse(
            str(target),
            media_type=media_type,
            headers={
                "ETag": etag,
                "Cache-Control": cache_hdr,
                "Accept-Ranges": "bytes",
            },
        )
    return FastFileResponse(str(target), filename=target.name, media_type=media_type)


@app.get("/api/files/video-info")
def files_video_info(
    path: str = Query(...),
    user: Dict[str, Any] = Depends(require_permission("files")),
) -> Dict[str, Any]:
    scope, root = _user_files_access(user)
    return get_video_info(path, scope=scope, custom_root=root)


@app.get("/api/files/thumb")
def files_thumb(
    request: Request,
    path: str = Query(...),
    w: int = Query(default=480, ge=120, le=960),
    m: Optional[str] = Query(default=None),
    user: Dict[str, Any] = Depends(require_permission("files")),
):
    scope, root = _user_files_access(user)
    target = resolve_download_path(path, scope=scope, custom_root=root, is_admin=(user.get("role") == "admin"))
    st = target.stat()
    real_m = f"{int(st.st_mtime)}_{st.st_size}"
    cache_hdr = (
        "private, max-age=604800, immutable"
        if (m and m == real_m)
        else "private, no-cache"
    )
    thumb_path = generate_thumbnail(path, width=w, scope=scope, custom_root=root)
    etag = f'"{thumb_path.stem}"'
    inm = request.headers.get("if-none-match")
    if inm and inm == etag:
        return Response(status_code=304, headers={"ETag": etag, "Cache-Control": cache_hdr})
    return FileResponse(
        str(thumb_path),
        media_type="image/jpeg",
        headers={"ETag": etag, "Cache-Control": cache_hdr},
    )


@app.get("/api/files/video-preview")
def files_video_preview(
    request: Request,
    path: str = Query(...),
    m: Optional[str] = Query(default=None),
    user: Dict[str, Any] = Depends(require_permission("files")),
):
    scope, root = _user_files_access(user)
    target = resolve_download_path(path, scope=scope, custom_root=root, is_admin=(user.get("role") == "admin"))
    st = target.stat()
    real_m = f"{int(st.st_mtime)}_{st.st_size}"
    cache_hdr = (
        "private, max-age=604800, immutable"
        if (m and m == real_m)
        else "private, no-cache"
    )
    sprite = generate_video_preview(path, scope=scope, custom_root=root)
    etag = f'"{sprite.path.stem}"'
    headers = {
        "ETag": etag,
        "Cache-Control": cache_hdr,
        "X-Preview-Frames": str(sprite.frames),
        "X-Preview-Cols": str(sprite.cols),
        "X-Preview-Rows": str(sprite.rows),
        "X-Preview-Vr-Cropped": "1" if sprite.vr_cropped else "0",
    }
    inm = request.headers.get("if-none-match")
    if inm and inm == etag:
        return Response(status_code=304, headers=headers)
    return FileResponse(
        str(sprite.path),
        media_type=sprite.media_type,
        headers=headers,
    )


@app.get("/api/files/stream-compat")
def files_stream_compat(
    path: str = Query(...),
    start: float = Query(default=0.0, ge=0.0),
    user: Dict[str, Any] = Depends(require_permission("files")),
) -> StreamingResponse:
    scope, root = _user_files_access(user)
    return stream_compat_video(path, start=start, scope=scope, custom_root=root)


@app.get("/api/files/content")
def files_read_content(
    path: str = Query(...),
    user: Dict[str, Any] = Depends(require_permission("files")),
) -> Dict[str, Any]:
    scope, root = _user_files_access(user)
    return read_file_content(path, scope=scope, custom_root=root, is_admin=(user.get("role") == "admin"))


@app.put("/api/files/content")
def files_write_content(
    body: FileContentUpdate,
    user: Dict[str, Any] = Depends(require_permission("files")),
) -> Dict[str, Any]:
    scope, root = _user_files_access(user)
    return write_file_content(
        body.path, body.content, scope=scope, custom_root=root, is_admin=(user.get("role") == "admin")
    )


@app.post("/api/files/upload")
async def files_upload(
    request: Request,
    path: str = Query(...),
    filename: str = Query(...),
    user: Dict[str, Any] = Depends(require_permission("files")),
) -> Dict[str, Any]:
    scope, root = _user_files_access(user)
    return await stream_upload(
        path, filename, request, scope=scope, custom_root=root, is_admin=(user.get("role") == "admin")
    )


@app.post("/api/files/mkdir")
def files_mkdir(
    body: MkdirRequest,
    user: Dict[str, Any] = Depends(require_permission("files")),
) -> Dict[str, Any]:
    scope, root = _user_files_access(user)
    return make_directory(
        body.path, body.name, scope=scope, custom_root=root, is_admin=(user.get("role") == "admin")
    )


@app.post("/api/files/move")
def files_move(
    body: MoveRequest,
    user: Dict[str, Any] = Depends(require_permission("files")),
) -> Dict[str, Any]:
    scope, root = _user_files_access(user)
    return move_entry(
        body.source, body.destination, scope=scope, custom_root=root, is_admin=(user.get("role") == "admin")
    )


@app.delete("/api/files/delete")
def files_delete(
    path: str = Query(...),
    permanent: bool = Query(default=False),
    user: Dict[str, Any] = Depends(require_permission("files")),
) -> Dict[str, Any]:
    scope, root = _user_files_access(user)
    return delete_entry(
        path,
        scope=scope,
        custom_root=root,
        permanent=permanent,
        owner=user["username"],
        is_admin=(user.get("role") == "admin"),
    )


@app.post("/api/files/batch-move")
def files_batch_move(
    body: BatchMoveRequest,
    user: Dict[str, Any] = Depends(require_permission("files")),
) -> Dict[str, Any]:
    scope, root = _user_files_access(user)
    return batch_move_entries(
        body.sources,
        body.destination,
        scope=scope,
        custom_root=root,
        is_admin=(user.get("role") == "admin"),
    )


@app.post("/api/files/batch-delete")
def files_batch_delete(
    body: BatchPathsRequest,
    user: Dict[str, Any] = Depends(require_permission("files")),
) -> Dict[str, Any]:
    scope, root = _user_files_access(user)
    return batch_delete_entries(
        body.paths,
        scope=scope,
        custom_root=root,
        permanent=body.permanent,
        owner=user["username"],
        is_admin=(user.get("role") == "admin"),
    )


@app.get("/api/files/trash")
def files_trash_list(
    user: Dict[str, Any] = Depends(require_permission("files")),
) -> Dict[str, Any]:
    trash_manager.start_auto_purge_loop()
    return trash_manager.list_trash(
        is_vault=False,
        owner=user["username"],
        is_admin=(user.get("role") == "admin"),
    )


@app.post("/api/files/trash/{item_id}/restore")
def files_trash_restore(
    item_id: str,
    user: Dict[str, Any] = Depends(require_permission("files")),
) -> Dict[str, Any]:
    scope, root = _user_files_access(user)
    return trash_manager.restore_item(
        item_id,
        is_vault=False,
        owner=user["username"],
        is_admin=(user.get("role") == "admin"),
        scope=scope,
        custom_root=root,
    )


@app.delete("/api/files/trash/{item_id}")
def files_trash_delete_one(
    item_id: str,
    user: Dict[str, Any] = Depends(require_permission("files")),
) -> Dict[str, Any]:
    return trash_manager.delete_item_permanently(
        item_id,
        is_vault=False,
        owner=user["username"],
        is_admin=(user.get("role") == "admin"),
    )


@app.delete("/api/files/trash")
def files_trash_empty(
    user: Dict[str, Any] = Depends(require_permission("files")),
) -> Dict[str, Any]:
    return trash_manager.empty_trash(
        is_vault=False,
        owner=user["username"],
        is_admin=(user.get("role") == "admin"),
    )


@app.get("/api/files/trash/{item_id}/media")
def files_trash_media(
    item_id: str,
    user: Dict[str, Any] = Depends(require_permission("files")),
):
    stored, entry = trash_manager.resolve_trash_file(
        item_id,
        is_vault=False,
        owner=user["username"],
        is_admin=(user.get("role") == "admin"),
    )
    media_type = str(entry.get("mime") or guess_media_type(stored))
    return FastFileResponse(
        str(stored),
        media_type=media_type,
        headers={
            "Cache-Control": "private, no-store",
            "Accept-Ranges": "bytes",
        },
    )


@app.post("/api/files/move-jobs")
def files_move_jobs_start(
    body: MoveJobStartRequest,
    user: Dict[str, Any] = Depends(require_permission("files")),
) -> Dict[str, Any]:
    scope, root = _user_files_access(user)
    return move_jobs.start_move_job(
        body.sources,
        body.destination_dir,
        policy=body.policy,
        is_vault=False,
        owner=user["username"],
        scope=scope,
        custom_root=root,
    )


@app.get("/api/files/move-jobs")
def files_move_jobs_list(
    user: Dict[str, Any] = Depends(require_permission("files")),
) -> Dict[str, Any]:
    return move_jobs.list_jobs(
        is_vault=False,
        owner=user["username"],
        is_admin=(user.get("role") == "admin"),
    )


@app.post("/api/files/move-jobs/{job_id}/resolve")
def files_move_jobs_resolve(
    job_id: str,
    body: MoveConflictResolveRequest,
    user: Dict[str, Any] = Depends(require_permission("files")),
) -> Dict[str, Any]:
    scope, root = _user_files_access(user)
    return move_jobs.resolve_conflicts(
        job_id,
        body.action,
        conflict_ids=body.conflict_ids,
        is_vault=False,
        owner=user["username"],
        is_admin=(user.get("role") == "admin"),
        scope=scope,
        custom_root=root,
    )


@app.delete("/api/files/move-jobs/{job_id}")
def files_move_jobs_delete(
    job_id: str,
    user: Dict[str, Any] = Depends(require_permission("files")),
) -> Dict[str, Any]:
    return move_jobs.delete_job(
        job_id,
        is_vault=False,
        owner=user["username"],
        is_admin=(user.get("role") == "admin"),
    )


@app.delete("/api/files/move-jobs")
def files_move_jobs_clear(
    user: Dict[str, Any] = Depends(require_permission("files")),
) -> Dict[str, Any]:
    return move_jobs.clear_finished_jobs(
        is_vault=False,
        owner=user["username"],
        is_admin=(user.get("role") == "admin"),
    )


def _passive_vault_context(request: Request, user: Dict[str, Any]):
    """Verifica se o Cofre está destrancado NESTA sessão sem renovar o timer nem vazar estado."""
    if not has_permission(user, "vault"):
        return False, None
    sid = _vault_sid(request)
    if not sid:
        return False, None
    st = vault.get_status(user["username"], sid)
    if not st.get("unlocked"):
        return False, None
    return True, vault.get_active_key_passive(user["username"])


@app.get("/api/files/metadata")
def files_metadata(
    path: str = Query(...),
    user: Dict[str, Any] = Depends(require_permission("files")),
) -> Dict[str, Any]:
    scope, root = _user_files_access(user)
    target = _resolve_path(path, scope=scope, custom_root=root, is_admin=(user.get("role") == "admin"))
    return storage_tools.get_media_metadata(target, display_path=str(target))


@app.get("/api/files/storage")
def files_storage(
    request: Request,
    path: Optional[str] = Query(default=None),
    user: Dict[str, Any] = Depends(require_permission("files")),
) -> Dict[str, Any]:
    scope, root = _user_files_access(user)
    eff_root = _effective_root(scope, root)
    if path:
        scan_root = _resolve_path(path, scope=scope, custom_root=root, is_admin=(user.get("role") == "admin"))
        eff_scope = "folder"
    else:
        scan_root = eff_root if eff_root is not None else Path.home().resolve()
        eff_scope = "full" if scope == "full" else "scoped"
    v_unlocked, v_key = _passive_vault_context(request, user) if eff_scope == "full" else (False, None)
    locked_mode = str(load_media_settings().get("vault_locked_storage_mode") or "cache")
    return storage_tools.analyze_storage(
        scan_root,
        scope=eff_scope,
        vault_unlocked=v_unlocked,
        vault_key=v_key,
        locked_vault_mode=locked_mode,
    )


@app.get("/api/files/duplicates")
def files_duplicates(
    request: Request,
    path: Optional[str] = Query(default=None),
    include_visual: bool = Query(default=False),
    vault_only: bool = Query(default=False),
    vault_subpath: Optional[str] = Query(default=None),
    recursive: bool = Query(default=True),
    exclude_dir: Optional[List[str]] = Query(default=None),
    force_refresh: bool = Query(default=False),
    detect_clips: Optional[bool] = Query(default=None),
    sensitivity: Optional[str] = Query(default=None),
    user: Dict[str, Any] = Depends(require_auth),
) -> Dict[str, Any]:
    cfg = load_media_settings()
    eff_clips = bool(cfg.get("dup_detect_clips", True)) if detect_clips is None else bool(detect_clips)
    eff_sens = str(sensitivity or cfg.get("dup_visual_sensitivity") or "balanced").lower()
    if vault_only:
        if not has_permission(user, "vault"):
            raise HTTPException(status_code=403, detail="Você não tem permissão para acessar o Cofre.")
        vault.require_unlocked_key(user["username"], _vault_sid(request))
        v_root = (
            vault._resolve_open_path(vault_subpath)
            if (vault_subpath and vault_subpath.strip())
            else vault.VAULT_OPEN_DIR
        )
        if not v_root.exists() or not v_root.is_dir():
            raise HTTPException(status_code=404, detail="Pasta do Cofre não encontrada.")
        return storage_tools.find_duplicates(
            Path.home().resolve(),
            vault_unlocked=True,
            include_visual=include_visual,
            vault_only=True,
            vault_scan_root=v_root,
            recursive=recursive,
            exclude_dirs=exclude_dir,
            force_refresh=force_refresh,
            detect_clips=eff_clips,
            sensitivity=eff_sens,
        )
    if not has_permission(user, "files"):
        raise HTTPException(status_code=403, detail="Você não tem permissão para acessar Arquivos.")
    scope, root = _user_files_access(user)
    eff_root = _effective_root(scope, root)
    if path:
        scan_root = _resolve_path(path, scope=scope, custom_root=root, is_admin=(user.get("role") == "admin"))
        check_vault = False
    else:
        scan_root = eff_root if eff_root is not None else Path.home().resolve()
        check_vault = scope == "full"
    v_unlocked, _v_key = _passive_vault_context(request, user) if check_vault else (False, None)
    return storage_tools.find_duplicates(
        scan_root,
        vault_unlocked=v_unlocked,
        include_visual=include_visual,
        vault_only=False,
        recursive=recursive,
        exclude_dirs=exclude_dir,
        force_refresh=force_refresh,
        detect_clips=eff_clips,
        sensitivity=eff_sens,
    )


@app.post("/api/files/duplicates/scan")
def files_dup_bg_scan_start(
    body: DupBgScanStartRequest,
    user: Dict[str, Any] = Depends(require_permission("files")),
) -> Dict[str, Any]:
    scope, root = _user_files_access(user)
    eff_root = _effective_root(scope, root)
    if body.path and body.path.strip():
        scan_root = _resolve_path(body.path.strip(), scope=scope, custom_root=root, is_admin=(user.get("role") == "admin"))
    else:
        scan_root = eff_root if eff_root is not None else Path.home().resolve()
    if not scan_root.exists() or not scan_root.is_dir():
        raise HTTPException(status_code=404, detail="Pasta não encontrada.")
    return dup_jobs.start_scan(
        scan_root,
        is_vault=False,
        owner=user["username"],
        recursive=body.recursive,
        exclude_dirs=body.exclude_dirs,
        detect_clips=body.detect_clips,
        sensitivity=body.sensitivity,
        force_refresh=body.force_refresh,
    )


@app.get("/api/files/duplicates/scan")
def files_dup_bg_scan_status(
    include_result: bool = Query(default=True),
    user: Dict[str, Any] = Depends(require_permission("files")),
) -> Dict[str, Any]:
    return dup_jobs.get_scan_status(
        is_vault=False,
        owner=user["username"],
        is_admin=(user.get("role") == "admin"),
        include_result=include_result,
    )


@app.post("/api/files/duplicates/scan/cancel")
def files_dup_bg_scan_cancel(
    user: Dict[str, Any] = Depends(require_permission("files")),
) -> Dict[str, Any]:
    return dup_jobs.cancel_scan(
        is_vault=False,
        owner=user["username"],
        is_admin=(user.get("role") == "admin"),
    )


@app.delete("/api/files/duplicates/scan")
def files_dup_bg_scan_clear(
    user: Dict[str, Any] = Depends(require_permission("files")),
) -> Dict[str, Any]:
    return dup_jobs.clear_scan(
        is_vault=False,
        owner=user["username"],
        is_admin=(user.get("role") == "admin"),
    )


@app.post("/api/vault/open/duplicates/scan")
def vault_dup_bg_scan_start(
    body: DupBgScanStartRequest,
    request: Request,
    user: Dict[str, Any] = Depends(require_permission("vault")),
) -> Dict[str, Any]:
    vault.require_unlocked_key(user["username"], _vault_sid(request))
    v_root = (
        vault._resolve_open_path(body.vault_subpath)
        if (body.vault_subpath and body.vault_subpath.strip())
        else vault.VAULT_OPEN_DIR
    )
    if not v_root.exists() or not v_root.is_dir():
        raise HTTPException(status_code=404, detail="Pasta do Cofre não encontrada.")
    return dup_jobs.start_scan(
        v_root,
        is_vault=True,
        vault_subpath=body.vault_subpath,
        owner=user["username"],
        recursive=body.recursive,
        exclude_dirs=body.exclude_dirs,
        detect_clips=body.detect_clips,
        sensitivity=body.sensitivity,
        force_refresh=body.force_refresh,
    )


@app.get("/api/vault/open/duplicates/scan")
def vault_dup_bg_scan_status(
    request: Request,
    include_result: bool = Query(default=True),
    user: Dict[str, Any] = Depends(require_permission("vault")),
) -> Dict[str, Any]:
    vault.require_unlocked_key(user["username"], _vault_sid(request))
    return dup_jobs.get_scan_status(
        is_vault=True,
        owner=user["username"],
        is_admin=(user.get("role") == "admin"),
        include_result=include_result,
    )


@app.post("/api/vault/open/duplicates/scan/cancel")
def vault_dup_bg_scan_cancel(
    request: Request,
    user: Dict[str, Any] = Depends(require_permission("vault")),
) -> Dict[str, Any]:
    vault.require_unlocked_key(user["username"], _vault_sid(request))
    return dup_jobs.cancel_scan(
        is_vault=True,
        owner=user["username"],
        is_admin=(user.get("role") == "admin"),
    )


@app.delete("/api/vault/open/duplicates/scan")
def vault_dup_bg_scan_clear(
    request: Request,
    user: Dict[str, Any] = Depends(require_permission("vault")),
) -> Dict[str, Any]:
    vault.require_unlocked_key(user["username"], _vault_sid(request))
    return dup_jobs.clear_scan(
        is_vault=True,
        owner=user["username"],
        is_admin=(user.get("role") == "admin"),
    )


@app.post("/api/files/extract")
def files_extract(
    body: ArchiveExtractRequest,
    user: Dict[str, Any] = Depends(require_permission("files")),
) -> Dict[str, Any]:
    scope, root = _user_files_access(user)
    target = resolve_download_path(body.path, scope=scope, custom_root=root, is_admin=(user.get("role") == "admin"))
    return archives.extract_archive(
        target,
        mode=body.mode,
        password=body.password,
        dir_mode=0o755,
        file_mode=0o644,
    )


@app.get("/api/archives/formats", dependencies=[Depends(get_current_user)])
def archives_formats() -> Dict[str, Any]:
    return {"formats": archives.get_compress_formats()}


@app.post("/api/files/compress")
def files_compress(
    body: ArchiveCompressRequest,
    user: Dict[str, Any] = Depends(require_permission("files")),
) -> Dict[str, Any]:
    scope, root = _user_files_access(user)
    is_adm = user.get("role") == "admin"
    targets = [resolve_existing_entry(p, scope=scope, custom_root=root, is_admin=is_adm) for p in body.paths]
    dest_dir = (
        resolve_existing_dir(body.destination_dir, scope=scope, custom_root=root, is_admin=is_adm)
        if body.destination_dir and body.destination_dir.strip()
        else targets[0].parent
    )
    skip = {str(DECK_DIR.resolve()), str(vault.VAULT_DIR.resolve())}
    return archives.compress_paths(
        targets,
        dest_dir=dest_dir,
        archive_name=body.name,
        fmt=body.format,
        password=body.password or None,
        file_mode=0o644,
        skip_dirs=skip,
    )


@app.get("/api/files/download-archive")
def files_download_archive(
    path: str = Query(...),
    user: Dict[str, Any] = Depends(require_permission("files")),
):
    scope, root = _user_files_access(user)
    target = resolve_existing_entry(path, scope=scope, custom_root=root, is_admin=(user.get("role") == "admin"))
    skip = {str(DECK_DIR.resolve()), str(vault.VAULT_DIR.resolve())}
    dl_name = f"{target.name}.zip" if target.is_dir() else f"{target.stem}.zip"
    tmp_dir, zip_path, clean_name = archives.build_download_zip(
        [target],
        archive_name=dl_name,
        skip_dirs=skip,
        temp_parent=_PUBLIC_DL_TMP,
        file_mode=0o600,
    )
    return FastFileResponse(
        str(zip_path),
        filename=clean_name,
        media_type="application/zip",
        headers={"Cache-Control": "private, no-store"},
        background=BackgroundTask(archives.cleanup_temp_dir, tmp_dir),
    )


@app.post("/api/files/download-batch")
def files_download_batch_prepare(
    body: BatchDownloadPrepareRequest,
    user: Dict[str, Any] = Depends(require_permission("files")),
) -> Dict[str, Any]:
    scope, root = _user_files_access(user)
    targets = [resolve_existing_entry(p, scope=scope, custom_root=root, is_admin=(user.get("role") == "admin")) for p in body.paths]
    default_label = (
        targets[0].name
        if len(targets) == 1
        else f"selecao_{len(targets)}_itens"
    )
    dl_name = archives._sanitize_archive_name(body.name or default_label, ".zip")
    tok = _create_batch_dl_token(
        username=user["username"],
        is_vault=False,
        vault_sid="",
        paths=[str(t) for t in targets],
        filename=dl_name,
    )
    return {"token": tok, "filename": dl_name}


@app.get("/api/files/download-batch/{token}")
def files_download_batch_stream(
    token: str,
    user: Dict[str, Any] = Depends(require_permission("files")),
):
    entry = _consume_batch_dl_token(token, username=user["username"], is_vault=False, vault_sid="")
    scope, root = _user_files_access(user)
    targets = [resolve_existing_entry(p, scope=scope, custom_root=root, is_admin=(user.get("role") == "admin")) for p in entry["paths"]]
    skip = {str(DECK_DIR.resolve()), str(vault.VAULT_DIR.resolve())}
    tmp_dir, zip_path, clean_name = archives.build_download_zip(
        targets,
        archive_name=entry["filename"],
        skip_dirs=skip,
        temp_parent=_PUBLIC_DL_TMP,
        file_mode=0o600,
    )
    return FastFileResponse(
        str(zip_path),
        filename=clean_name,
        media_type="application/zip",
        headers={"Cache-Control": "private, no-store"},
        background=BackgroundTask(archives.cleanup_temp_dir, tmp_dir),
    )


@app.get("/api/files/subtitles")
def files_subtitles_list(
    path: str = Query(...),
    user: Dict[str, Any] = Depends(require_permission("files")),
) -> List[Dict[str, Any]]:
    scope, root = _user_files_access(user)
    target = resolve_download_path(path, scope=scope, custom_root=root, is_admin=(user.get("role") == "admin"))
    return subtitles.list_video_subtitles(target)


@app.get("/api/files/subtitle-vtt")
def files_subtitle_vtt(
    path: str = Query(...),
    source: str = Query(...),
    ref: str = Query(...),
    offset_ms: int = Query(default=0, ge=-300000, le=300000),
    user: Dict[str, Any] = Depends(require_permission("files")),
) -> Response:
    scope, root = _user_files_access(user)
    target = resolve_download_path(path, scope=scope, custom_root=root, is_admin=(user.get("role") == "admin"))
    vtt = subtitles.render_subtitle_vtt(
        target, source=source, ref=ref, offset_ms=offset_ms, cache_dir=THUMB_CACHE_DIR
    )
    return Response(
        content=vtt,
        media_type="text/vtt; charset=utf-8",
        headers={"Cache-Control": "private, no-cache"},
    )


@app.post("/api/files/subtitles/search")
def files_subtitles_search(
    body: SubtitleSearchRequest,
    user: Dict[str, Any] = Depends(require_permission("files")),
) -> Dict[str, Any]:
    scope, root = _user_files_access(user)
    target = resolve_download_path(body.path, scope=scope, custom_root=root, is_admin=(user.get("role") == "admin"))
    return subtitles.search_online_subtitles(target, lang=body.lang)


@app.post("/api/files/subtitles/download")
def files_subtitles_download(
    body: SubtitleDownloadRequest,
    user: Dict[str, Any] = Depends(require_permission("files")),
) -> Dict[str, Any]:
    scope, root = _user_files_access(user)
    target = resolve_download_path(body.path, scope=scope, custom_root=root, is_admin=(user.get("role") == "admin"))
    return subtitles.download_online_subtitle(
        target, body.download_url, lang_tag=body.lang_tag, file_mode=0o644
    )


# --- Downloader / MeTube / Scraper ---

@app.get("/api/downloader/status")
def downloader_status(
    request: Request,
    user: Dict[str, Any] = Depends(require_permission("downloader")),
) -> Dict[str, Any]:
    st = get_engine_status()
    can_vault = has_permission(user, "vault")
    st["can_vault"] = can_vault
    if can_vault:
        vs = vault.get_status(user["username"], _vault_sid(request))
        st["vault_unlocked"] = bool(vs.get("unlocked"))
        st["vault_configured"] = bool(vs.get("configured"))
    else:
        st["vault_unlocked"] = False
        st["vault_configured"] = False
    return st


@app.post("/api/downloader/probe", dependencies=[Depends(require_permission("downloader"))])
def downloader_probe(body: DownloadProbeRequest) -> Dict[str, Any]:
    return probe_url(body.url, allow_playlist=body.allow_playlist)


@app.post("/api/downloader/probe-images", dependencies=[Depends(require_permission("downloader"))])
def downloader_probe_images(body: DownloadImageProbeRequest) -> Dict[str, Any]:
    return probe_site_images(body.url)


@app.get("/api/downloader/image-preview", dependencies=[Depends(require_permission("downloader"))])
def downloader_image_preview(
    url: str = Query(..., min_length=4, max_length=2048),
    referer: Optional[str] = Query(default=None, max_length=2048),
) -> Response:
    data, ctype = fetch_image_preview_bytes(url, referer=referer)
    return Response(
        content=data,
        media_type=ctype,
        headers={"Cache-Control": "private, max-age=300"},
    )


@app.post("/api/downloader/images-batch")
def downloader_images_batch(
    body: DownloadImagesBatchRequest,
    request: Request,
    user: Dict[str, Any] = Depends(require_permission("downloader")),
) -> Dict[str, Any]:
    data = body.dict()
    vault_mode = data.get("vault_mode") or "none"
    if vault_mode != "open" and data.get("vault_auto_encrypt"):
        raise HTTPException(
            status_code=400,
            detail="A transferência automática para AES-256 só está disponível ao baixar no Cofre (Opção A).",
        )
    vault_key: Optional[bytes] = None
    if vault_mode in ("open", "encrypted"):
        if not has_permission(user, "vault"):
            raise HTTPException(status_code=403, detail="Você não tem permissão para acessar o Cofre.")
        vault_key = vault.require_unlocked_key(user["username"], _vault_sid(request))
    else:
        dest_raw = data.get("destination")
        if dest_raw and str(dest_raw).strip():
            try:
                cand = Path(str(dest_raw).strip()).expanduser().resolve()
                vdir = vault.VAULT_DIR.resolve()
                if cand == vdir or vdir in cand.parents:
                    raise HTTPException(
                        status_code=403,
                        detail="Para baixar direto no Cofre, selecione a opção Cofre.",
                    )
            except HTTPException:
                raise
            except OSError:
                pass
        scope, root = _user_files_access(user)
        resolved = _resolve_path(
            data.get("destination"),
            scope=scope,
            custom_root=root,
            is_admin=(user.get("role") == "admin"),
        )
        data["destination"] = str(resolved)
    return download_manager.create_image_batch_job(data, vault_key=vault_key)


@app.get("/api/downloader/jobs")
def downloader_list_jobs(
    request: Request,
    user: Dict[str, Any] = Depends(require_permission("downloader")),
) -> List[Dict[str, Any]]:
    return download_manager.list_jobs(include_vault=_user_vault_unlocked(request, user))


@app.post("/api/downloader/jobs")
def downloader_create_job(
    body: DownloadJobCreate,
    request: Request,
    user: Dict[str, Any] = Depends(require_permission("downloader")),
) -> Dict[str, Any]:
    data = body.dict()
    vault_mode = data.get("vault_mode") or "none"
    if vault_mode != "open" and data.get("vault_auto_encrypt"):
        raise HTTPException(
            status_code=400,
            detail="A transferência automática para AES-256 só está disponível ao baixar no Cofre (Opção A).",
        )
    vault_key: Optional[bytes] = None
    if vault_mode in ("open", "encrypted"):
        if not has_permission(user, "vault"):
            raise HTTPException(status_code=403, detail="Você não tem permissão para acessar o Cofre.")
        vault_key = vault.require_unlocked_key(user["username"], _vault_sid(request))
    else:
        dest_raw = data.get("destination")
        if dest_raw and str(dest_raw).strip():
            try:
                cand = Path(str(dest_raw).strip()).expanduser().resolve()
                vdir = vault.VAULT_DIR.resolve()
                if cand == vdir or vdir in cand.parents:
                    raise HTTPException(
                        status_code=403,
                        detail="Para baixar direto no Cofre, selecione a opção Cofre.",
                    )
            except HTTPException:
                raise
            except OSError:
                pass
        scope, root = _user_files_access(user)
        resolved = _resolve_path(
            data.get("destination"),
            scope=scope,
            custom_root=root,
            is_admin=(user.get("role") == "admin"),
        )
        data["destination"] = str(resolved)
    return download_manager.create_job(data, vault_key=vault_key)


@app.post("/api/downloader/jobs/{job_id}/cancel")
def downloader_cancel_job(
    job_id: str,
    request: Request,
    user: Dict[str, Any] = Depends(require_permission("downloader")),
) -> Dict[str, Any]:
    if download_manager.is_job_in_vault(job_id) and not _user_vault_unlocked(request, user):
        raise HTTPException(status_code=404, detail="Download não encontrado.")
    return download_manager.cancel_job(job_id)


@app.delete("/api/downloader/jobs/{job_id}")
def downloader_delete_job(
    job_id: str,
    request: Request,
    user: Dict[str, Any] = Depends(require_permission("downloader")),
) -> Dict[str, Any]:
    if download_manager.is_job_in_vault(job_id) and not _user_vault_unlocked(request, user):
        raise HTTPException(status_code=404, detail="Download não encontrado.")
    return download_manager.delete_job(job_id)


@app.delete("/api/downloader/jobs")
def downloader_clear_history(
    request: Request,
    user: Dict[str, Any] = Depends(require_permission("downloader")),
) -> Dict[str, Any]:
    return download_manager.clear_history(include_vault=_user_vault_unlocked(request, user))


@app.post("/api/downloader/update-engine", dependencies=[Depends(require_permission("downloader"))])
def downloader_update_engine() -> Dict[str, Any]:
    return update_yt_dlp()


@app.post("/api/downloader/verify-integrity")
def downloader_verify_integrity(
    request: Request,
    job_id: Optional[str] = Query(default=None),
    user: Dict[str, Any] = Depends(require_permission("downloader")),
) -> Dict[str, Any]:
    v_unlocked, _v_key = _passive_vault_context(request, user)
    return download_manager.verify_history_integrity(
        include_vault=v_unlocked,
        job_id=job_id,
    )


@app.post("/api/downloader/jobs/{job_id}/redownload")
def downloader_redownload_job(
    job_id: str,
    request: Request,
    user: Dict[str, Any] = Depends(require_permission("downloader")),
) -> Dict[str, Any]:
    in_vault = download_manager.is_job_in_vault(job_id)
    vault_key: Optional[bytes] = None
    if in_vault:
        if not has_permission(user, "vault"):
            raise HTTPException(status_code=403, detail="Você não tem permissão para acessar o Cofre.")
        vault_key = vault.require_unlocked_key(user["username"], _vault_sid(request))
    spec = download_manager.prepare_redownload(
        job_id,
        allow_vault=in_vault,
        owner=user["username"],
    )
    payload: Dict[str, Any] = {
        "url": spec["url"],
        "quality": spec["quality"],
        "destination": None if spec.get("in_vault") else (spec.get("destination") or None),
        "vault_mode": spec.get("in_vault") or "none",
        "vault_subpath": spec.get("vault_subpath") or "",
        "vault_auto_encrypt": bool(spec.get("vault_auto_encrypt")),
    }
    if not spec.get("in_vault"):
        scope, root = _user_files_access(user)
        resolved = _resolve_path(
            payload.get("destination"),
            scope=scope,
            custom_root=root,
            is_admin=(user.get("role") == "admin"),
        )
        payload["destination"] = str(resolved)
    return download_manager.create_job(payload, vault_key=vault_key)


# --- Torrents (Transmission RPC com controle de permissão e segurança da porta 9091) ---

def _resolve_torrent_download_dir(
    request: Request,
    user: Dict[str, Any],
    download_dir: Optional[str],
    to_vault: bool = False,
    vault_subpath: str = "",
) -> Optional[str]:
    if to_vault:
        if not has_permission(user, "vault"):
            raise HTTPException(
                status_code=403,
                detail="Você não tem permissão para salvar torrents no Cofre.",
            )
        vault.require_unlocked_key(user["username"], _vault_sid(request))
        target_dir = vault._resolve_open_path(vault_subpath)
        target_dir.mkdir(parents=True, exist_ok=True)
        try:
            os.chmod(target_dir, 0o700)
        except OSError:
            pass
        return str(target_dir)
    if download_dir and download_dir.strip():
        try:
            cand = Path(download_dir.strip()).expanduser().resolve()
            vdir = vault.VAULT_DIR.resolve()
            if cand == vdir or vdir in cand.parents:
                raise HTTPException(
                    status_code=403,
                    detail="Para baixar direto no Cofre, selecione a opção Cofre (Opção A).",
                )
            if _is_forbidden(cand):
                raise HTTPException(status_code=403, detail="Pasta de destino protegida.")
        except HTTPException:
            raise
        except OSError:
            pass
        scope, root = _user_files_access(user)
        resolved = _resolve_path(
            download_dir,
            scope=scope,
            custom_root=root,
            is_admin=(user.get("role") == "admin"),
        )
        return str(resolved)
    return download_dir


@app.get("/api/torrents")
def api_torrents_overview(
    request: Request,
    user: Dict[str, Any] = Depends(require_permission("torrents")),
) -> Dict[str, Any]:
    can_v = has_permission(user, "vault")
    if can_v:
        vs = vault.get_status(user["username"], _vault_sid(request))
        v_unlocked = bool(vs.get("unlocked"))
        v_configured = bool(vs.get("configured"))
    else:
        v_unlocked = False
        v_configured = False
    return torrents.get_overview(
        can_vault=can_v,
        vault_unlocked=v_unlocked,
        vault_configured=v_configured,
    )


@app.post("/api/torrents/add")
def api_torrents_add(
    body: TorrentAddRequest,
    request: Request,
    user: Dict[str, Any] = Depends(require_permission("torrents")),
) -> Dict[str, Any]:
    ddir = _resolve_torrent_download_dir(
        request,
        user,
        body.download_dir,
        to_vault=body.to_vault,
        vault_subpath=body.vault_subpath,
    )
    res = torrents.add_torrent_url(body.url, ddir)
    if body.to_vault and body.auto_encrypt:
        torrents.register_auto_encrypt(res, user["username"])
    return res


@app.post("/api/torrents/upload")
async def api_torrents_upload(
    request: Request,
    download_dir: Optional[str] = Query(default=None),
    to_vault: bool = Query(default=False),
    vault_subpath: str = Query(default=""),
    auto_encrypt: bool = Query(default=False),
    user: Dict[str, Any] = Depends(require_permission("torrents")),
) -> Dict[str, Any]:
    ddir = _resolve_torrent_download_dir(
        request,
        user,
        download_dir,
        to_vault=to_vault,
        vault_subpath=vault_subpath,
    )
    raw = await request.body()
    res = torrents.add_torrent_bytes(raw, ddir)
    if to_vault and auto_encrypt:
        torrents.register_auto_encrypt(res, user["username"])
    return res


@app.post("/api/torrents/{torrent_id}/action")
def api_torrents_action(
    torrent_id: int,
    body: TorrentActionRequest,
    request: Request,
    user: Dict[str, Any] = Depends(require_permission("torrents")),
) -> Dict[str, Any]:
    if torrents.is_torrent_in_vault(torrent_id):
        if not has_permission(user, "vault") or not vault.get_status(
            user["username"], _vault_sid(request)
        ).get("unlocked"):
            raise HTTPException(status_code=404, detail="Torrent não encontrado.")
    return torrents.torrent_action(torrent_id, body.action)


@app.post("/api/torrents/limits", dependencies=[Depends(require_permission("torrents"))])
def api_torrents_limits(body: TorrentLimitsRequest) -> Dict[str, Any]:
    return torrents.update_limits(body.dict())


@app.get("/api/torrents/security", dependencies=[Depends(require_admin)])
def api_torrents_security() -> Dict[str, Any]:
    return torrents.get_security_status()


@app.post("/api/torrents/security", dependencies=[Depends(require_admin)])
def api_torrents_configure_security(body: TorrentSecurityRequest) -> Dict[str, Any]:
    return torrents.configure_security(
        auth_required=body.auth_required,
        username=body.username,
        password=body.password,
        local_only=body.local_only,
    )


# --- Cofre Seguro (Opção A: Espaço Isolado + Opção B: AES-256-GCM) ---

@app.get("/api/vault/status")
def api_vault_status(
    request: Request,
    user: Dict[str, Any] = Depends(require_permission("vault")),
) -> Dict[str, Any]:
    return vault.get_status(user["username"], _vault_sid(request))


@app.post("/api/vault/setup")
def api_vault_setup(
    body: VaultSetupRequest,
    request: Request,
    user: Dict[str, Any] = Depends(require_permission("vault")),
) -> Dict[str, Any]:
    return vault.setup_vault(
        user["username"], body.password, body.auto_lock_minutes, _vault_sid(request)
    )


@app.post("/api/vault/unlock")
def api_vault_unlock(
    body: VaultUnlockRequest,
    request: Request,
    user: Dict[str, Any] = Depends(require_permission("vault")),
) -> Dict[str, Any]:
    st = vault.unlock_vault(user["username"], body.password, _vault_sid(request))
    torrents.trigger_auto_encrypt_async()
    return st


@app.post("/api/vault/lock")
def api_vault_lock(
    request: Request,
    user: Dict[str, Any] = Depends(require_permission("vault")),
) -> Dict[str, Any]:
    # Vault upscale jobs and previews continue running safely in background,
    # staying strictly inaccessible (423 Locked) until the Vault is unlocked again.
    return vault.lock_vault(user["username"], _vault_sid(request))


@app.post("/api/vault/settings")
def api_vault_settings(
    body: VaultSettingsRequest,
    request: Request,
    user: Dict[str, Any] = Depends(require_permission("vault")),
) -> Dict[str, Any]:
    return vault.update_settings(user["username"], body.auto_lock_minutes, _vault_sid(request))


@app.post("/api/vault/change-password")
def api_vault_change_password(
    body: VaultChangePasswordRequest,
    request: Request,
    user: Dict[str, Any] = Depends(require_permission("vault")),
) -> Dict[str, Any]:
    return vault.change_vault_password(
        user["username"], body.current_password, body.new_password, _vault_sid(request)
    )


# Vault Option A (Espaço Isolado)
@app.get("/api/vault/open/list")
def api_vault_open_list(
    request: Request,
    path: Optional[str] = Query(default=""),
    user: Dict[str, Any] = Depends(require_permission("vault")),
) -> Dict[str, Any]:
    vault.require_unlocked_key(user["username"], _vault_sid(request))
    return vault.open_list(path)


@app.get("/api/vault/open/dirs")
def api_vault_open_dirs(
    request: Request,
    user: Dict[str, Any] = Depends(require_permission("vault")),
) -> List[str]:
    vault.require_unlocked_key(user["username"], _vault_sid(request))
    return vault.open_list_dirs()


@app.post("/api/vault/open/mkdir")
def api_vault_open_mkdir(
    body: MkdirRequest,
    request: Request,
    user: Dict[str, Any] = Depends(require_permission("vault")),
) -> Dict[str, Any]:
    vault.require_unlocked_key(user["username"], _vault_sid(request))
    return vault.open_mkdir(body.path, body.name)


@app.post("/api/vault/open/upload")
async def api_vault_open_upload(
    request: Request,
    path: Optional[str] = Query(default=""),
    filename: str = Query(...),
    user: Dict[str, Any] = Depends(require_permission("vault")),
) -> Dict[str, Any]:
    vault.require_unlocked_key(user["username"], _vault_sid(request))
    return await vault.open_upload(path, filename, request)


@app.get("/api/vault/open/thumb")
def api_vault_open_thumb(
    request: Request,
    path: str = Query(...),
    w: int = Query(default=480, ge=120, le=960),
    user: Dict[str, Any] = Depends(require_permission("vault")),
) -> FileResponse:
    vault.require_unlocked_key(user["username"], _vault_sid(request))
    thumb_path = vault.open_generate_thumb(path, width=w)
    return FileResponse(
        str(thumb_path),
        media_type="image/jpeg",
        headers={"Cache-Control": "private, no-store"},
    )


@app.get("/api/vault/open/video-preview")
def api_vault_open_video_preview(
    request: Request,
    path: str = Query(...),
    user: Dict[str, Any] = Depends(require_permission("vault")),
) -> FileResponse:
    vault.require_unlocked_key(user["username"], _vault_sid(request))
    sprite = vault.open_generate_video_preview(path)
    return FileResponse(
        str(sprite.path),
        media_type=sprite.media_type,
        headers={
            "Cache-Control": "private, no-store",
            "X-Preview-Frames": str(sprite.frames),
            "X-Preview-Cols": str(sprite.cols),
            "X-Preview-Rows": str(sprite.rows),
            "X-Preview-Vr-Cropped": "1" if sprite.vr_cropped else "0",
        },
    )


@app.get("/api/vault/open/download")
def api_vault_open_download(
    request: Request,
    path: str = Query(...),
    inline: bool = Query(default=False),
    user: Dict[str, Any] = Depends(require_permission("vault")),
) -> FileResponse:
    vault.require_unlocked_key(user["username"], _vault_sid(request))
    target = vault.open_resolve_download(path)
    media_type = guess_media_type(target)
    if inline:
        return FastFileResponse(str(target), media_type=media_type, headers={"Cache-Control": "no-store", "Accept-Ranges": "bytes"})
    return FastFileResponse(str(target), filename=target.name, media_type=media_type, headers={"Cache-Control": "no-store"})


@app.get("/api/vault/open/content")
def api_vault_open_read_content(
    request: Request,
    path: str = Query(...),
    user: Dict[str, Any] = Depends(require_permission("vault")),
) -> Dict[str, Any]:
    vault.require_unlocked_key(user["username"], _vault_sid(request))
    return vault.open_read_content(path)


@app.put("/api/vault/open/content")
def api_vault_open_write_content(
    body: FileContentUpdate,
    request: Request,
    user: Dict[str, Any] = Depends(require_permission("vault")),
) -> Dict[str, Any]:
    vault.require_unlocked_key(user["username"], _vault_sid(request))
    return vault.open_write_content(body.path, body.content)


@app.post("/api/vault/open/move")
def api_vault_open_move(
    body: MoveRequest,
    request: Request,
    user: Dict[str, Any] = Depends(require_permission("vault")),
) -> Dict[str, Any]:
    vault.require_unlocked_key(user["username"], _vault_sid(request))
    return vault.open_move(body.source, body.destination)


@app.delete("/api/vault/open/delete")
def api_vault_open_delete(
    request: Request,
    path: str = Query(...),
    permanent: bool = Query(default=False),
    user: Dict[str, Any] = Depends(require_permission("vault")),
) -> Dict[str, Any]:
    vault.require_unlocked_key(user["username"], _vault_sid(request))
    return vault.open_delete(path, permanent=permanent, owner=user["username"])


@app.get("/api/vault/open/metadata")
def api_vault_open_metadata(
    request: Request,
    path: str = Query(...),
    user: Dict[str, Any] = Depends(require_permission("vault")),
) -> Dict[str, Any]:
    vault.require_unlocked_key(user["username"], _vault_sid(request))
    target = vault._resolve_open_path(path)
    return storage_tools.get_media_metadata(target, display_path=path)


@app.post("/api/vault/open/batch-move")
def api_vault_open_batch_move(
    body: VaultBatchMoveRequest,
    request: Request,
    user: Dict[str, Any] = Depends(require_permission("vault")),
) -> Dict[str, Any]:
    vault.require_unlocked_key(user["username"], _vault_sid(request))
    return vault.open_batch_move(body.sources, body.destination)


@app.post("/api/vault/open/batch-delete")
def api_vault_open_batch_delete(
    body: BatchPathsRequest,
    request: Request,
    user: Dict[str, Any] = Depends(require_permission("vault")),
) -> Dict[str, Any]:
    vault.require_unlocked_key(user["username"], _vault_sid(request))
    return vault.open_batch_delete(
        body.paths, permanent=body.permanent, owner=user["username"]
    )


@app.get("/api/vault/open/trash")
def api_vault_open_trash_list(
    request: Request,
    user: Dict[str, Any] = Depends(require_permission("vault")),
) -> Dict[str, Any]:
    vault.require_unlocked_key(user["username"], _vault_sid(request))
    trash_manager.start_auto_purge_loop()
    return trash_manager.list_trash(
        is_vault=True,
        owner=user["username"],
        is_admin=(user.get("role") == "admin"),
    )


@app.post("/api/vault/open/trash/{item_id}/restore")
def api_vault_open_trash_restore(
    item_id: str,
    request: Request,
    user: Dict[str, Any] = Depends(require_permission("vault")),
) -> Dict[str, Any]:
    vault.require_unlocked_key(user["username"], _vault_sid(request))
    return trash_manager.restore_item(
        item_id,
        is_vault=True,
        owner=user["username"],
        is_admin=(user.get("role") == "admin"),
    )


@app.delete("/api/vault/open/trash/{item_id}")
def api_vault_open_trash_delete_one(
    item_id: str,
    request: Request,
    user: Dict[str, Any] = Depends(require_permission("vault")),
) -> Dict[str, Any]:
    vault.require_unlocked_key(user["username"], _vault_sid(request))
    return trash_manager.delete_item_permanently(
        item_id,
        is_vault=True,
        owner=user["username"],
        is_admin=(user.get("role") == "admin"),
    )


@app.delete("/api/vault/open/trash")
def api_vault_open_trash_empty(
    request: Request,
    user: Dict[str, Any] = Depends(require_permission("vault")),
) -> Dict[str, Any]:
    vault.require_unlocked_key(user["username"], _vault_sid(request))
    return trash_manager.empty_trash(
        is_vault=True,
        owner=user["username"],
        is_admin=(user.get("role") == "admin"),
    )


@app.get("/api/vault/open/trash/{item_id}/media")
def api_vault_open_trash_media(
    item_id: str,
    request: Request,
    user: Dict[str, Any] = Depends(require_permission("vault")),
):
    vault.require_unlocked_key(user["username"], _vault_sid(request))
    stored, entry = trash_manager.resolve_trash_file(
        item_id,
        is_vault=True,
        owner=user["username"],
        is_admin=(user.get("role") == "admin"),
    )
    media_type = str(entry.get("mime") or guess_media_type(stored))
    return FastFileResponse(
        str(stored),
        media_type=media_type,
        headers={
            "Cache-Control": "private, no-store",
            "Accept-Ranges": "bytes",
        },
    )


@app.post("/api/vault/open/move-jobs")
def api_vault_open_move_jobs_start(
    body: MoveJobStartRequest,
    request: Request,
    user: Dict[str, Any] = Depends(require_permission("vault")),
) -> Dict[str, Any]:
    vault.require_unlocked_key(user["username"], _vault_sid(request))
    return move_jobs.start_move_job(
        body.sources,
        body.destination_dir,
        policy=body.policy,
        is_vault=True,
        owner=user["username"],
    )


@app.get("/api/vault/open/move-jobs")
def api_vault_open_move_jobs_list(
    request: Request,
    user: Dict[str, Any] = Depends(require_permission("vault")),
) -> Dict[str, Any]:
    vault.require_unlocked_key(user["username"], _vault_sid(request))
    return move_jobs.list_jobs(
        is_vault=True,
        owner=user["username"],
        is_admin=(user.get("role") == "admin"),
    )


@app.post("/api/vault/open/move-jobs/{job_id}/resolve")
def api_vault_open_move_jobs_resolve(
    job_id: str,
    body: MoveConflictResolveRequest,
    request: Request,
    user: Dict[str, Any] = Depends(require_permission("vault")),
) -> Dict[str, Any]:
    vault.require_unlocked_key(user["username"], _vault_sid(request))
    return move_jobs.resolve_conflicts(
        job_id,
        body.action,
        conflict_ids=body.conflict_ids,
        is_vault=True,
        owner=user["username"],
        is_admin=(user.get("role") == "admin"),
    )


@app.delete("/api/vault/open/move-jobs/{job_id}")
def api_vault_open_move_jobs_delete(
    job_id: str,
    request: Request,
    user: Dict[str, Any] = Depends(require_permission("vault")),
) -> Dict[str, Any]:
    vault.require_unlocked_key(user["username"], _vault_sid(request))
    return move_jobs.delete_job(
        job_id,
        is_vault=True,
        owner=user["username"],
        is_admin=(user.get("role") == "admin"),
    )


@app.delete("/api/vault/open/move-jobs")
def api_vault_open_move_jobs_clear(
    request: Request,
    user: Dict[str, Any] = Depends(require_permission("vault")),
) -> Dict[str, Any]:
    vault.require_unlocked_key(user["username"], _vault_sid(request))
    return move_jobs.clear_finished_jobs(
        is_vault=True,
        owner=user["username"],
        is_admin=(user.get("role") == "admin"),
    )


@app.post("/api/vault/open/batch-encrypt")
def api_vault_open_batch_encrypt(
    body: VaultBatchTransferRequest,
    request: Request,
    user: Dict[str, Any] = Depends(require_permission("vault")),
) -> Dict[str, Any]:
    key = vault.require_unlocked_key(user["username"], _vault_sid(request))
    return vault.open_batch_encrypt(body.sources, key, delete_original=body.delete_original)


@app.post("/api/vault/encrypted/batch-delete")
def api_vault_enc_batch_delete(
    body: BatchPathsRequest,
    request: Request,
    user: Dict[str, Any] = Depends(require_permission("vault")),
) -> Dict[str, Any]:
    vault.require_unlocked_key(user["username"], _vault_sid(request))
    return vault.enc_batch_delete(body.paths)


@app.post("/api/vault/encrypted/batch-decrypt")
def api_vault_enc_batch_decrypt(
    body: VaultBatchTransferRequest,
    request: Request,
    user: Dict[str, Any] = Depends(require_permission("vault")),
) -> Dict[str, Any]:
    key = vault.require_unlocked_key(user["username"], _vault_sid(request))
    return vault.enc_batch_decrypt(
        body.sources, key, dest_dir_rel=body.dest_dir, delete_original=body.delete_original
    )


@app.post("/api/vault/open/extract")
def api_vault_open_extract(
    body: ArchiveExtractRequest,
    request: Request,
    user: Dict[str, Any] = Depends(require_permission("vault")),
) -> Dict[str, Any]:
    vault.require_unlocked_key(user["username"], _vault_sid(request))
    target = vault.open_resolve_download(body.path)
    res = archives.extract_archive(
        target,
        mode=body.mode,
        password=body.password,
        dir_mode=0o700,
        file_mode=0o600,
    )
    try:
        res["destination"] = vault._to_rel(Path(res["destination"]))
    except Exception:
        pass
    return res


@app.post("/api/vault/open/compress")
def api_vault_open_compress(
    body: ArchiveCompressRequest,
    request: Request,
    user: Dict[str, Any] = Depends(require_permission("vault")),
) -> Dict[str, Any]:
    vault.require_unlocked_key(user["username"], _vault_sid(request))
    targets = [vault.open_resolve_existing(p) for p in body.paths]
    dest_dir = (
        vault.open_resolve_dir(body.destination_dir)
        if body.destination_dir is not None and body.destination_dir.strip() != ""
        else targets[0].parent
    )
    skip = {
        str((vault.VAULT_DIR / ".cache").resolve()),
        str((vault.VAULT_DIR / ".trash").resolve()),
    }
    res = archives.compress_paths(
        targets,
        dest_dir=dest_dir,
        archive_name=body.name,
        fmt=body.format,
        password=body.password or None,
        file_mode=0o600,
        skip_dirs=skip,
    )
    try:
        res["path"] = vault._to_rel(Path(res["path"]))
    except Exception:
        res["path"] = res["name"]
    return res


@app.get("/api/vault/open/download-archive")
def api_vault_open_download_archive(
    request: Request,
    path: str = Query(...),
    user: Dict[str, Any] = Depends(require_permission("vault")),
):
    vault.require_unlocked_key(user["username"], _vault_sid(request))
    target = vault.open_resolve_existing(path)
    skip = {
        str((vault.VAULT_DIR / ".cache").resolve()),
        str((vault.VAULT_DIR / ".trash").resolve()),
    }
    dl_name = f"{target.name}.zip" if target.is_dir() else f"{target.stem}.zip"
    tmp_dir, zip_path, clean_name = archives.build_download_zip(
        [target],
        archive_name=dl_name,
        skip_dirs=skip,
        temp_parent=_VAULT_DL_TMP,
        file_mode=0o600,
    )
    return FastFileResponse(
        str(zip_path),
        filename=clean_name,
        media_type="application/zip",
        headers={"Cache-Control": "private, no-store"},
        background=BackgroundTask(archives.cleanup_temp_dir, tmp_dir),
    )


@app.post("/api/vault/open/download-batch")
def api_vault_open_download_batch_prepare(
    body: BatchDownloadPrepareRequest,
    request: Request,
    user: Dict[str, Any] = Depends(require_permission("vault")),
) -> Dict[str, Any]:
    sid = _vault_sid(request)
    vault.require_unlocked_key(user["username"], sid)
    targets = [vault.open_resolve_existing(p) for p in body.paths]
    default_label = (
        targets[0].name
        if len(targets) == 1
        else f"cofre_{len(targets)}_itens"
    )
    dl_name = archives._sanitize_archive_name(body.name or default_label, ".zip")
    tok = _create_batch_dl_token(
        username=user["username"],
        is_vault=True,
        vault_sid=sid,
        paths=[vault._to_rel(t) for t in targets],
        filename=dl_name,
    )
    return {"token": tok, "filename": dl_name}


@app.get("/api/vault/open/download-batch/{token}")
def api_vault_open_download_batch_stream(
    token: str,
    request: Request,
    user: Dict[str, Any] = Depends(require_permission("vault")),
):
    sid = _vault_sid(request)
    vault.require_unlocked_key(user["username"], sid)
    entry = _consume_batch_dl_token(token, username=user["username"], is_vault=True, vault_sid=sid)
    targets = [vault.open_resolve_existing(p) for p in entry["paths"]]
    skip = {
        str((vault.VAULT_DIR / ".cache").resolve()),
        str((vault.VAULT_DIR / ".trash").resolve()),
    }
    tmp_dir, zip_path, clean_name = archives.build_download_zip(
        targets,
        archive_name=entry["filename"],
        skip_dirs=skip,
        temp_parent=_VAULT_DL_TMP,
        file_mode=0o600,
    )
    return FastFileResponse(
        str(zip_path),
        filename=clean_name,
        media_type="application/zip",
        headers={"Cache-Control": "private, no-store"},
        background=BackgroundTask(archives.cleanup_temp_dir, tmp_dir),
    )


@app.get("/api/vault/open/subtitles")
def api_vault_open_subtitles(
    request: Request,
    path: str = Query(...),
    user: Dict[str, Any] = Depends(require_permission("vault")),
) -> List[Dict[str, Any]]:
    vault.require_unlocked_key(user["username"], _vault_sid(request))
    target = vault.open_resolve_download(path)
    return subtitles.list_video_subtitles(target)


@app.get("/api/vault/open/subtitle-vtt")
def api_vault_open_subtitle_vtt(
    request: Request,
    path: str = Query(...),
    source: str = Query(...),
    ref: str = Query(...),
    offset_ms: int = Query(default=0, ge=-300000, le=300000),
    user: Dict[str, Any] = Depends(require_permission("vault")),
) -> Response:
    vault.require_unlocked_key(user["username"], _vault_sid(request))
    target = vault.open_resolve_download(path)
    vtt = subtitles.render_subtitle_vtt(
        target, source=source, ref=ref, offset_ms=offset_ms, cache_dir=vault.VAULT_CACHE_DIR
    )
    return Response(
        content=vtt,
        media_type="text/vtt; charset=utf-8",
        headers={"Cache-Control": "private, no-store"},
    )


# Vault Option B (Criptografado AES-256-GCM)
@app.get("/api/vault/encrypted/list")
def api_vault_enc_list(
    request: Request,
    user: Dict[str, Any] = Depends(require_permission("vault")),
) -> List[Dict[str, Any]]:
    key = vault.require_unlocked_key(user["username"], _vault_sid(request))
    return vault.enc_list(key)


@app.post("/api/vault/encrypted/upload")
async def api_vault_enc_upload(
    request: Request,
    filename: str = Query(...),
    user: Dict[str, Any] = Depends(require_permission("vault")),
) -> Dict[str, Any]:
    key = vault.require_unlocked_key(user["username"], _vault_sid(request))
    return await vault.enc_upload_stream(filename, request, key)


@app.get("/api/vault/encrypted/file/{file_id}")
def api_vault_enc_file(
    file_id: str,
    request: Request,
    inline: bool = Query(default=False),
    user: Dict[str, Any] = Depends(require_permission("vault")),
) -> StreamingResponse:
    key = vault.require_unlocked_key(user["username"], _vault_sid(request))
    return vault.stream_decrypted_response(file_id, key, request.headers.get("range"), inline=inline)


@app.get("/api/vault/encrypted/content/{file_id}")
def api_vault_enc_read_content(
    file_id: str,
    request: Request,
    user: Dict[str, Any] = Depends(require_permission("vault")),
) -> Dict[str, Any]:
    key = vault.require_unlocked_key(user["username"], _vault_sid(request))
    return vault.enc_read_content(file_id, key)


@app.put("/api/vault/encrypted/content/{file_id}")
def api_vault_enc_write_content(
    file_id: str,
    body: FileContentUpdate,
    request: Request,
    user: Dict[str, Any] = Depends(require_permission("vault")),
) -> Dict[str, Any]:
    key = vault.require_unlocked_key(user["username"], _vault_sid(request))
    return vault.enc_write_content(file_id, body.content, key)


@app.post("/api/vault/encrypted/rename/{file_id}")
def api_vault_enc_rename(
    file_id: str,
    body: VaultRenameEncryptedRequest,
    request: Request,
    user: Dict[str, Any] = Depends(require_permission("vault")),
) -> Dict[str, Any]:
    key = vault.require_unlocked_key(user["username"], _vault_sid(request))
    return vault.enc_rename(file_id, body.name, key)


@app.post("/api/vault/encrypted/migrate-v2")
def api_vault_enc_migrate_v2(
    request: Request,
    user: Dict[str, Any] = Depends(require_permission("vault")),
) -> Dict[str, Any]:
    key = vault.require_unlocked_key(user["username"], _vault_sid(request))
    return vault.enc_migrate_legacy(key)


@app.delete("/api/vault/encrypted/file/{file_id}")
def api_vault_enc_delete(
    file_id: str,
    request: Request,
    user: Dict[str, Any] = Depends(require_permission("vault")),
) -> Dict[str, Any]:
    vault.require_unlocked_key(user["username"], _vault_sid(request))
    return vault.enc_delete(file_id)


# Transferências A <-> B
@app.post("/api/vault/encrypt-from-open")
def api_vault_encrypt_from_open(
    body: VaultEncryptFromOpenRequest,
    request: Request,
    user: Dict[str, Any] = Depends(require_permission("vault")),
) -> Dict[str, Any]:
    key = vault.require_unlocked_key(user["username"], _vault_sid(request))
    return vault.encrypt_from_open(body.path, key, delete_original=body.delete_original)


@app.post("/api/vault/decrypt-to-open")
def api_vault_decrypt_to_open(
    body: VaultDecryptToOpenRequest,
    request: Request,
    user: Dict[str, Any] = Depends(require_permission("vault")),
) -> Dict[str, Any]:
    key = vault.require_unlocked_key(user["username"], _vault_sid(request))
    return vault.decrypt_to_open(
        body.file_id,
        key,
        delete_encrypted=body.delete_encrypted,
        dest_rel_dir=body.dest_rel_dir,
    )


# Transferências Servidor <-> Cofre
@app.post("/api/vault/import-from-server")
def api_vault_import_from_server(
    body: VaultImportFromServerRequest,
    request: Request,
    user: Dict[str, Any] = Depends(require_permission("vault")),
) -> Dict[str, Any]:
    if not has_permission(user, "files"):
        raise HTTPException(
            status_code=403, detail="Você não tem permissão para acessar arquivos do servidor."
        )
    key = vault.require_unlocked_key(user["username"], _vault_sid(request))
    scope, root_str = _user_files_access(user)
    src = _resolve_path(body.source_path, scope=scope, custom_root=root_str, is_admin=(user.get("role") == "admin"))
    eff_root = _effective_root(scope, root_str)
    if body.delete_original and (
        _is_protected_root(src) or (eff_root is not None and src == eff_root)
    ):
        raise HTTPException(
            status_code=403,
            detail="Não é permitido mover esta pasta raiz protegida; use Copiar.",
        )
    res = vault.import_from_server(
        src,
        body.target_mode,
        key,
        dest_rel_dir=body.dest_rel_dir,
        delete_original=body.delete_original,
    )
    if body.delete_original and res.get("ok"):
        try:
            download_manager.mark_path_moved_to_vault(
                src,
                body.target_mode,
                body.dest_rel_dir,
                str(res.get("name") or src.name),
            )
        except Exception:
            pass
    return res


@app.post("/api/vault/import-batch")
def api_vault_import_batch(
    body: VaultBatchImportRequest,
    request: Request,
    user: Dict[str, Any] = Depends(require_permission("vault")),
) -> Dict[str, Any]:
    if not has_permission(user, "files"):
        raise HTTPException(
            status_code=403, detail="Você não tem permissão para acessar arquivos do servidor."
        )
    key = vault.require_unlocked_key(user["username"], _vault_sid(request))
    scope, root_str = _user_files_access(user)
    eff_root = _effective_root(scope, root_str)
    imported = 0
    failed = 0
    errors: List[str] = []
    for raw_path in body.source_paths:
        try:
            src = _resolve_path(raw_path, scope=scope, custom_root=root_str, is_admin=(user.get("role") == "admin"))
            if body.delete_original and (
                _is_protected_root(src) or (eff_root is not None and src == eff_root)
            ):
                raise HTTPException(
                    status_code=403,
                    detail="Não é permitido mover pasta raiz protegida; use Copiar.",
                )
            res = vault.import_from_server(
                src,
                body.target_mode,
                key,
                dest_rel_dir=body.dest_rel_dir,
                delete_original=body.delete_original,
            )
            if body.delete_original and res.get("ok"):
                try:
                    download_manager.mark_path_moved_to_vault(
                        src,
                        body.target_mode,
                        body.dest_rel_dir,
                        str(res.get("name") or src.name),
                    )
                except Exception:
                    pass
            imported += 1
        except HTTPException as exc:
            failed += 1
            if len(errors) < 10:
                errors.append(f"{Path(raw_path).name or raw_path}: {exc.detail}")
        except Exception as exc:
            failed += 1
            if len(errors) < 10:
                errors.append(f"{Path(raw_path).name or raw_path}: {exc}")
    return {
        "ok": failed == 0,
        "imported": imported,
        "failed": failed,
        "moved": body.delete_original,
        "mode": body.target_mode,
        "errors": errors,
    }


@app.post("/api/vault/export-to-server")
def api_vault_export_to_server(
    body: VaultExportToServerRequest,
    request: Request,
    user: Dict[str, Any] = Depends(require_permission("vault")),
) -> Dict[str, Any]:
    if not has_permission(user, "files"):
        raise HTTPException(
            status_code=403, detail="Você não tem permissão para acessar arquivos do servidor."
        )
    key = vault.require_unlocked_key(user["username"], _vault_sid(request))
    scope, root_str = _user_files_access(user)
    dest_dir = _resolve_path(body.dest_dir, scope=scope, custom_root=root_str, is_admin=(user.get("role") == "admin"))
    return vault.export_to_server(
        body.source_mode,
        body.source_id,
        dest_dir,
        key,
        delete_vault_item=body.delete_vault_item,
    )


# --- Cache de miniaturas e prévias (recurso permissionado: advanced_settings) ---

@app.get("/api/system/cache")
def api_system_cache_stats(
    user: Dict[str, Any] = Depends(require_permission("advanced_settings")),
) -> Dict[str, Any]:
    include_vault = bool(user.get("permissions", {}).get("vault"))
    return get_media_cache_stats(include_vault=include_vault)


@app.post("/api/system/cache/clear")
def api_system_cache_clear(
    user: Dict[str, Any] = Depends(require_permission("advanced_settings")),
) -> Dict[str, Any]:
    include_vault = bool(user.get("permissions", {}).get("vault"))
    return clear_media_cache(include_vault=include_vault)


@app.get("/api/system/cache/prewarm")
def api_system_cache_prewarm_status(
    _user: Dict[str, Any] = Depends(require_permission("advanced_settings")),
) -> Dict[str, Any]:
    return get_media_cache_prewarm_status()


@app.post("/api/system/cache/prewarm")
def api_system_cache_prewarm_start(
    body: CachePrewarmRequest,
    request: Request,
    user: Dict[str, Any] = Depends(require_permission("advanced_settings")),
) -> Dict[str, Any]:
    if body.source == "vault":
        if not has_permission(user, "vault"):
            raise HTTPException(status_code=403, detail="Você não tem permissão para acessar o Cofre.")
        vault.require_unlocked_key(user["username"], _vault_sid(request))
        root_dir = vault._resolve_open_path(body.path)
        cache_dir = vault.VAULT_CACHE_DIR
        display_path = body.path or "/"
    elif body.source == "server":
        scope, root_str = _user_files_access(user)
        root_dir = _resolve_path(body.path, scope=scope, custom_root=root_str, is_admin=(user.get("role") == "admin"))
        cache_dir = THUMB_CACHE_DIR
        display_path = str(root_dir)
    else:
        raise HTTPException(status_code=400, detail="Fonte inválida (use 'server' ou 'vault').")
    return start_media_cache_prewarm(
        root_dir=root_dir,
        cache_dir=cache_dir,
        source=body.source,
        display_path=display_path,
        recursive=body.recursive,
        generate_thumbs=body.generate_thumbs,
        generate_previews=body.generate_previews,
    )


@app.post("/api/system/cache/prewarm/cancel")
def api_system_cache_prewarm_cancel(
    _user: Dict[str, Any] = Depends(require_permission("advanced_settings")),
) -> Dict[str, Any]:
    return cancel_media_cache_prewarm()


@app.get("/api/system/media-settings")
def api_system_media_settings_get(
    _user: Dict[str, Any] = Depends(require_auth),
) -> Dict[str, Any]:
    return load_media_settings()


@app.put("/api/system/media-settings")
def api_system_media_settings_put(
    body: MediaSettingsUpdate,
    _user: Dict[str, Any] = Depends(require_permission("advanced_settings")),
) -> Dict[str, Any]:
    return save_media_settings(body.dict(exclude_none=True))


# --- Configuração do servidor FTP (pyftpdlib) — permissionado: advanced_settings ---


@app.get("/api/system/ftp-config")
def api_system_ftp_config_get(
    request: Request,
    _user: Dict[str, Any] = Depends(require_permission("advanced_settings")),
) -> Dict[str, Any]:
    return process_manager.get_ftp_config(request.headers.get("host", "localhost"))


@app.put("/api/system/ftp-config")
def api_system_ftp_config_put(
    body: FtpConfigUpdate,
    request: Request,
    admin: Dict[str, Any] = Depends(require_admin),
) -> Dict[str, Any]:
    return process_manager.update_ftp_config(
        body.dict(),
        request.headers.get("host", "localhost"),
        actor_username=admin["username"],
    )


# --- Teste de velocidade da rede (LAN / Tailscale) ---

_SPEEDTEST_CHUNK = bytes(range(256)) * 1024  # 256 KB pré-alocado em RAM


@app.get("/api/system/speedtest/download")
def api_system_speedtest_download(
    mb: int = Query(default=16, ge=4, le=32),
    _user: Dict[str, Any] = Depends(require_auth),
) -> StreamingResponse:
    total_bytes = int(mb) * 1024 * 1024
    chunk_len = len(_SPEEDTEST_CHUNK)

    def _gen():
        remaining = total_bytes
        while remaining > 0:
            if remaining >= chunk_len:
                yield _SPEEDTEST_CHUNK
                remaining -= chunk_len
            else:
                yield _SPEEDTEST_CHUNK[:remaining]
                remaining = 0

    return StreamingResponse(
        _gen(),
        media_type="application/octet-stream",
        headers={
            "Cache-Control": "no-store",
            "Content-Length": str(total_bytes),
            "X-Accel-Buffering": "no",
        },
    )


@app.post("/api/system/speedtest/upload")
async def api_system_speedtest_upload(
    request: Request,
    _user: Dict[str, Any] = Depends(require_auth),
) -> Dict[str, Any]:
    max_bytes = 32 * 1024 * 1024
    total = 0
    t0 = time.monotonic()
    async for chunk in request.stream():
        if not chunk:
            continue
        total += len(chunk)
        if total > max_bytes:
            raise HTTPException(status_code=413, detail="Payload de teste excede 32 MB.")
    elapsed = max(0.001, time.monotonic() - t0)
    return {
        "bytes": total,
        "seconds": round(elapsed, 4),
        "mbps": round((total * 8) / elapsed / 1_000_000, 2),
        "mb_per_sec": round(total / elapsed / (1024 * 1024), 2),
    }


# --- Upscaling de Vídeo em Segundo Plano (HD → Full HD / 2K / 4K) ---

def _upscale_path_in_scope(path_str: str, user: Dict[str, Any]) -> bool:
    if has_permission(user, "advanced_settings"):
        return True
    scope, root_str = _user_files_access(user)
    try:
        _resolve_path(path_str, scope=scope, custom_root=root_str, is_admin=(user.get("role") == "admin"))
        return True
    except HTTPException:
        return False


def _assert_preview_access(meta: Dict[str, Any], request: Request, user: Dict[str, Any]) -> None:
    if meta.get("vault"):
        if not has_permission(user, "vault"):
            raise HTTPException(status_code=403, detail="Você não tem permissão para acessar o Cofre.")
        vault.require_unlocked_key(user["username"], _vault_sid(request))
        return
    if not has_permission(user, "files"):
        raise HTTPException(status_code=403, detail="Sem permissão para acessar Arquivos.")
    if not _upscale_path_in_scope(str(meta.get("source_path") or ""), user):
        raise HTTPException(status_code=403, detail="Sem permissão para acessar esta prévia.")


@app.get("/api/upscaler/status")
def api_upscaler_status(
    request: Request,
    user: Dict[str, Any] = Depends(require_auth),
) -> Dict[str, Any]:
    can_adv = has_permission(user, "advanced_settings")
    can_files = has_permission(user, "files")
    can_vault = has_permission(user, "vault")
    if not can_adv and not can_files and not can_vault:
        raise HTTPException(status_code=403, detail="Sem permissão para acessar o upscaler.")
    vault_unlocked = _user_vault_unlocked(request, user)
    st = upscaler.get_status(include_config=can_adv, include_vault=vault_unlocked)
    if not can_adv:
        st["jobs"] = [
            j
            for j in st["jobs"]
            if (j.get("vault") and vault_unlocked)
            or (not j.get("vault") and can_files and _upscale_path_in_scope(j["source_path"], user))
        ]
    return st


@app.post("/api/upscaler/estimate")
def api_upscaler_estimate(
    body: UpscaleEstimateRequest,
    user: Dict[str, Any] = Depends(require_permission("files")),
) -> Dict[str, Any]:
    scope, root_str = _user_files_access(user)
    target_path = _resolve_path(body.path, scope=scope, custom_root=root_str, is_admin=(user.get("role") == "admin"))
    return upscaler.estimate_video(target_path, is_vault=False)


def _require_worker(request: Request) -> Dict[str, Any]:
    auth = request.headers.get("authorization") or ""
    if not auth.lower().startswith("bearer "):
        raise HTTPException(status_code=401, detail="Token de worker ausente.")
    raw = auth[7:].strip()
    return upscaler.authenticate_worker_token(raw)


def _assert_img_preview_access(meta: Dict[str, Any], request: Request, user: Dict[str, Any]) -> None:
    if meta.get("vault"):
        if not has_permission(user, "vault"):
            raise HTTPException(status_code=403, detail="Você não tem permissão para acessar o Cofre.")
        vault.require_unlocked_key(user["username"], _vault_sid(request))
        return
    if not has_permission(user, "files"):
        raise HTTPException(status_code=403, detail="Sem permissão para acessar Arquivos.")
    if not _upscale_path_in_scope(str(meta.get("source_path") or ""), user):
        raise HTTPException(status_code=403, detail="Sem permissão para acessar esta prévia.")


@app.post("/api/upscaler/enqueue")
def api_upscaler_enqueue(
    body: UpscaleEnqueueRequest,
    user: Dict[str, Any] = Depends(require_permission("files")),
) -> Dict[str, Any]:
    scope, root_str = _user_files_access(user)
    target_path = _resolve_path(body.path, scope=scope, custom_root=root_str, is_admin=(user.get("role") == "admin"))
    return upscaler.enqueue_job(
        target_path,
        target=body.target,
        profile=body.profile,
        codec=body.codec,
        output_mode=body.output_mode,
        origin="manual",
        is_vault=False,
        execution_target=body.execution_target,
        ai_model=body.ai_model,
        segment_start=body.segment_start,
        segment_end=body.segment_end,
        segment_mode=body.segment_mode,
    )


@app.post("/api/upscaler/preview")
def api_upscaler_preview(
    body: UpscalePreviewRequest,
    user: Dict[str, Any] = Depends(require_permission("files")),
) -> Dict[str, Any]:
    scope, root_str = _user_files_access(user)
    target_path = _resolve_path(body.path, scope=scope, custom_root=root_str, is_admin=(user.get("role") == "admin"))
    return upscaler.start_preview(
        target_path,
        target=body.target,
        profile=body.profile,
        codec=body.codec,
        start_sec=body.start_sec,
        clip_seconds=body.clip_seconds,
        is_vault=False,
        execution_target=body.execution_target,
        ai_model=body.ai_model,
    )


@app.get("/api/upscaler/preview/{preview_id}/status")
def api_upscaler_preview_status(
    preview_id: str,
    request: Request,
    user: Dict[str, Any] = Depends(require_auth),
) -> Dict[str, Any]:
    meta = upscaler.get_preview_meta(preview_id)
    _assert_preview_access(meta, request, user)
    return upscaler.get_preview_status(preview_id)


@app.post("/api/upscaler/preview/{preview_id}/cancel")
def api_upscaler_preview_cancel(
    preview_id: str,
    request: Request,
    user: Dict[str, Any] = Depends(require_auth),
) -> Dict[str, Any]:
    meta = upscaler.get_preview_meta(preview_id)
    _assert_preview_access(meta, request, user)
    return upscaler.cancel_preview(preview_id)


@app.get("/api/upscaler/previews")
def api_upscaler_previews_list(
    request: Request,
    path: Optional[str] = Query(default=None),
    vault_only: bool = Query(default=False, alias="vault"),
    user: Dict[str, Any] = Depends(require_auth),
) -> List[Dict[str, Any]]:
    if vault_only:
        if not has_permission(user, "vault"):
            raise HTTPException(status_code=403, detail="Sem permissão para acessar o Cofre.")
        vault.require_unlocked_key(user["username"], _vault_sid(request))
        resolved_str = str(vault._resolve_open_path(path)) if path else None
        return upscaler.list_previews(include_vault=True, only_vault=True, source_path=resolved_str)
    can_adv = has_permission(user, "advanced_settings")
    if not can_adv and not has_permission(user, "files"):
        raise HTTPException(status_code=403, detail="Sem permissão para acessar Arquivos.")
    resolved_str = None
    if path:
        scope, root_str = _user_files_access(user)
        resolved_str = str(_resolve_path(path, scope=scope, custom_root=root_str, is_admin=(user.get("role") == "admin")))
    items = upscaler.list_previews(include_vault=False, only_vault=False, source_path=resolved_str)
    if not can_adv:
        items = [
            it for it in items if _upscale_path_in_scope(str(it.get("source_path") or ""), user)
        ]
    return items


@app.delete("/api/upscaler/preview/{preview_id}")
def api_upscaler_preview_delete(
    preview_id: str,
    request: Request,
    user: Dict[str, Any] = Depends(require_auth),
) -> Dict[str, Any]:
    meta = upscaler.get_preview_meta(preview_id)
    _assert_preview_access(meta, request, user)
    return upscaler.delete_preview(preview_id)


@app.post("/api/upscaler/preview/{preview_id}/save")
def api_upscaler_preview_save(
    preview_id: str,
    body: UpscalePreviewSaveRequest,
    request: Request,
    user: Dict[str, Any] = Depends(require_auth),
) -> Dict[str, Any]:
    meta = upscaler.get_preview_meta(preview_id)
    _assert_preview_access(meta, request, user)
    return upscaler.save_preview_as_video(preview_id, output_mode=body.output_mode)


@app.get("/api/upscaler/preview/{preview_id}/{side}")
def api_upscaler_preview_file(
    preview_id: str,
    side: str,
    request: Request,
    user: Dict[str, Any] = Depends(require_auth),
):
    meta, vid_file = upscaler.get_preview_meta_and_file(preview_id, side)
    _assert_preview_access(meta, request, user)
    return FastFileResponse(
        str(vid_file),
        media_type="video/mp4",
        headers={"Cache-Control": "private, no-store" if meta.get("vault") else "private, max-age=600"},
    )


@app.post("/api/vault/open/upscaler/estimate")
def api_vault_upscaler_estimate(
    body: UpscaleEstimateRequest,
    request: Request,
    user: Dict[str, Any] = Depends(require_permission("vault")),
) -> Dict[str, Any]:
    vault.require_unlocked_key(user["username"], _vault_sid(request))
    target_path = vault._resolve_open_path(body.path)
    return upscaler.estimate_video(target_path, is_vault=True)


@app.post("/api/vault/open/upscaler/enqueue")
def api_vault_upscaler_enqueue(
    body: UpscaleEnqueueRequest,
    request: Request,
    user: Dict[str, Any] = Depends(require_permission("vault")),
) -> Dict[str, Any]:
    vault.require_unlocked_key(user["username"], _vault_sid(request))
    target_path = vault._resolve_open_path(body.path)
    return upscaler.enqueue_job(
        target_path,
        target=body.target,
        profile=body.profile,
        codec=body.codec,
        output_mode=body.output_mode,
        origin="manual",
        is_vault=True,
        vault_rel_path=body.path,
        execution_target=body.execution_target,
        ai_model=body.ai_model,
        segment_start=body.segment_start,
        segment_end=body.segment_end,
        segment_mode=body.segment_mode,
    )


@app.post("/api/vault/open/upscaler/preview")
def api_vault_upscaler_preview(
    body: UpscalePreviewRequest,
    request: Request,
    user: Dict[str, Any] = Depends(require_permission("vault")),
) -> Dict[str, Any]:
    vault.require_unlocked_key(user["username"], _vault_sid(request))
    target_path = vault._resolve_open_path(body.path)
    return upscaler.start_preview(
        target_path,
        target=body.target,
        profile=body.profile,
        codec=body.codec,
        start_sec=body.start_sec,
        clip_seconds=body.clip_seconds,
        is_vault=True,
        vault_rel_path=body.path,
        execution_target=body.execution_target,
        ai_model=body.ai_model,
    )


@app.post("/api/upscaler/jobs/{job_id}/cancel")
def api_upscaler_cancel(
    job_id: str,
    request: Request,
    user: Dict[str, Any] = Depends(require_auth),
) -> Dict[str, Any]:
    job = upscaler.get_job(job_id)
    if not job:
        raise HTTPException(status_code=404, detail="Tarefa não encontrada.")
    if job.get("vault"):
        if not has_permission(user, "vault"):
            raise HTTPException(status_code=403, detail="Sem permissão para o Cofre.")
        vault.require_unlocked_key(user["username"], _vault_sid(request))
    else:
        if not has_permission(user, "files") or not _upscale_path_in_scope(job["source_path"], user):
            raise HTTPException(status_code=403, detail="Sem permissão para cancelar esta tarefa.")
    return upscaler.cancel_job(job_id)


@app.delete("/api/upscaler/jobs/{job_id}")
def api_upscaler_delete(
    job_id: str,
    request: Request,
    user: Dict[str, Any] = Depends(require_auth),
) -> Dict[str, Any]:
    job = upscaler.get_job(job_id)
    if not job:
        raise HTTPException(status_code=404, detail="Tarefa não encontrada.")
    if job.get("vault"):
        if not has_permission(user, "vault"):
            raise HTTPException(status_code=403, detail="Sem permissão para o Cofre.")
        vault.require_unlocked_key(user["username"], _vault_sid(request))
    else:
        if not has_permission(user, "files") or not _upscale_path_in_scope(job["source_path"], user):
            raise HTTPException(status_code=403, detail="Sem permissão para remover esta tarefa.")
    return upscaler.delete_job(job_id)


@app.delete("/api/upscaler/jobs")
def api_upscaler_clear(
    request: Request,
    user: Dict[str, Any] = Depends(require_permission("advanced_settings")),
) -> Dict[str, Any]:
    return upscaler.clear_finished_jobs(include_vault=_user_vault_unlocked(request, user))


@app.put("/api/upscaler/config")
def api_upscaler_config_put(
    body: UpscaleConfigUpdate,
    _user: Dict[str, Any] = Depends(require_permission("advanced_settings")),
) -> Dict[str, Any]:
    patch = body.dict(exclude_none=True)
    if "watch_folders" in patch and patch["watch_folders"] is not None:
        validated: List[Dict[str, Any]] = []
        for wf in patch["watch_folders"]:
            resolved = _resolve_path(wf["path"], scope="full")
            if not resolved.is_dir():
                raise HTTPException(
                    status_code=400,
                    detail=f"Pasta monitorada não existe: {wf['path']}",
                )
            validated.append({**wf, "path": str(resolved)})
        patch["watch_folders"] = validated
    return upscaler.update_config(patch)


@app.post("/api/upscaler/scan")
def api_upscaler_scan(
    _user: Dict[str, Any] = Depends(require_permission("advanced_settings")),
) -> Dict[str, Any]:
    return upscaler.scan_watch_folders(force=True)


# --- Ampliação de Imagens (IA Neural + DSP) ---

@app.post("/api/upscaler/image/estimate")
def api_upscaler_image_estimate(
    body: ImageUpscaleEstimateRequest,
    user: Dict[str, Any] = Depends(require_permission("files")),
) -> Dict[str, Any]:
    scope, root_str = _user_files_access(user)
    target_path = _resolve_path(body.path, scope=scope, custom_root=root_str, is_admin=(user.get("role") == "admin"))
    return image_upscaler.estimate_image(target_path, is_vault=False)


@app.post("/api/upscaler/image/preview")
def api_upscaler_image_preview(
    body: ImageUpscalePreviewRequest,
    user: Dict[str, Any] = Depends(require_permission("files")),
) -> Dict[str, Any]:
    scope, root_str = _user_files_access(user)
    target_path = _resolve_path(body.path, scope=scope, custom_root=root_str, is_admin=(user.get("role") == "admin"))
    return image_upscaler.create_image_preview(
        target_path,
        scale=body.scale,
        profile=body.profile,
        fmt=body.fmt,
        ai_model=body.ai_model,
        execution_target=body.execution_target,
        is_vault=False,
    )


@app.get("/api/upscaler/image/preview/{preview_id}/{side}")
def api_upscaler_image_preview_file(
    preview_id: str,
    side: str,
    request: Request,
    user: Dict[str, Any] = Depends(require_auth),
):
    meta, img_file = image_upscaler.get_image_preview_meta_and_file(preview_id, side)
    _assert_img_preview_access(meta, request, user)
    ext = img_file.suffix.lower()
    mime = image_upscaler._FORMAT_MIME.get(ext, "image/png")
    return FastFileResponse(
        str(img_file),
        media_type=mime,
        headers={"Cache-Control": "private, no-store" if meta.get("vault") else "private, max-age=600"},
    )


@app.delete("/api/upscaler/image/preview/{preview_id}")
def api_upscaler_image_preview_delete(
    preview_id: str,
    request: Request,
    user: Dict[str, Any] = Depends(require_auth),
) -> Dict[str, Any]:
    meta = image_upscaler.get_image_preview_meta(preview_id)
    _assert_img_preview_access(meta, request, user)
    return image_upscaler.delete_image_preview(preview_id)


@app.post("/api/upscaler/image/apply")
def api_upscaler_image_apply(
    body: ImageUpscaleApplyRequest,
    user: Dict[str, Any] = Depends(require_permission("files")),
) -> Dict[str, Any]:
    scope, root_str = _user_files_access(user)
    target_path = _resolve_path(body.path, scope=scope, custom_root=root_str, is_admin=(user.get("role") == "admin"))
    return image_upscaler.apply_image_upscale(
        target_path,
        scale=body.scale,
        profile=body.profile,
        fmt=body.fmt,
        output_mode=body.output_mode,
        preview_id=body.preview_id,
        ai_model=body.ai_model,
        execution_target=body.execution_target,
        is_vault=False,
    )


@app.post("/api/vault/open/upscaler/image/estimate")
def api_vault_upscaler_image_estimate(
    body: ImageUpscaleEstimateRequest,
    request: Request,
    user: Dict[str, Any] = Depends(require_permission("vault")),
) -> Dict[str, Any]:
    vault.require_unlocked_key(user["username"], _vault_sid(request))
    target_path = vault._resolve_open_path(body.path)
    return image_upscaler.estimate_image(target_path, is_vault=True)


@app.post("/api/vault/open/upscaler/image/preview")
def api_vault_upscaler_image_preview(
    body: ImageUpscalePreviewRequest,
    request: Request,
    user: Dict[str, Any] = Depends(require_permission("vault")),
) -> Dict[str, Any]:
    vault.require_unlocked_key(user["username"], _vault_sid(request))
    target_path = vault._resolve_open_path(body.path)
    return image_upscaler.create_image_preview(
        target_path,
        scale=body.scale,
        profile=body.profile,
        fmt=body.fmt,
        ai_model=body.ai_model,
        execution_target=body.execution_target,
        is_vault=True,
        vault_rel_path=body.path,
    )


@app.post("/api/vault/open/upscaler/image/apply")
def api_vault_upscaler_image_apply(
    body: ImageUpscaleApplyRequest,
    request: Request,
    user: Dict[str, Any] = Depends(require_permission("vault")),
) -> Dict[str, Any]:
    vault.require_unlocked_key(user["username"], _vault_sid(request))
    target_path = vault._resolve_open_path(body.path)
    return image_upscaler.apply_image_upscale(
        target_path,
        scale=body.scale,
        profile=body.profile,
        fmt=body.fmt,
        output_mode=body.output_mode,
        preview_id=body.preview_id,
        ai_model=body.ai_model,
        execution_target=body.execution_target,
        is_vault=True,
    )


# --- Workers Externos (PC / GPU Auxiliar) — Gestão (Admin) ---

@app.get("/api/upscaler/workers")
def api_upscaler_workers_list(
    _user: Dict[str, Any] = Depends(require_permission("advanced_settings")),
) -> List[Dict[str, Any]]:
    return upscaler.list_workers()


@app.post("/api/upscaler/workers")
def api_upscaler_workers_create(
    body: UpscaleWorkerCreate,
    _user: Dict[str, Any] = Depends(require_permission("advanced_settings")),
) -> Dict[str, Any]:
    return upscaler.create_worker(name=body.name, allow_vault=body.allow_vault)


@app.patch("/api/upscaler/workers/{worker_id}")
def api_upscaler_workers_update(
    worker_id: str,
    body: UpscaleWorkerUpdate,
    _user: Dict[str, Any] = Depends(require_permission("advanced_settings")),
) -> Dict[str, Any]:
    return upscaler.update_worker(
        worker_id, name=body.name, allow_vault=body.allow_vault, enabled=body.enabled
    )


@app.delete("/api/upscaler/workers/{worker_id}")
def api_upscaler_workers_delete(
    worker_id: str,
    _user: Dict[str, Any] = Depends(require_permission("advanced_settings")),
) -> Dict[str, Any]:
    return upscaler.delete_worker(worker_id)


# --- Protocolo do Worker Externo (Bearer token com privilégio mínimo) ---

@app.post("/api/upscaler/worker/heartbeat")
def api_upscaler_worker_heartbeat(
    body: UpscaleWorkerHeartbeat,
    worker: Dict[str, Any] = Depends(_require_worker),
) -> Dict[str, Any]:
    return upscaler.worker_heartbeat(worker["id"], body.dict())


@app.post("/api/upscaler/worker/claim")
def api_upscaler_worker_claim(
    worker: Dict[str, Any] = Depends(_require_worker),
) -> Dict[str, Any]:
    job = upscaler.worker_claim_job(worker)
    return {"job": job}


@app.get("/api/upscaler/worker/jobs/{job_id}/input")
def api_upscaler_worker_job_input(
    job_id: str,
    worker: Dict[str, Any] = Depends(_require_worker),
):
    src, _is_v = upscaler.worker_get_job_input(worker["id"], job_id)
    return FastFileResponse(
        str(src),
        media_type="application/octet-stream",
        headers={"Cache-Control": "private, no-store"},
    )


@app.post("/api/upscaler/worker/jobs/{job_id}/progress")
def api_upscaler_worker_job_progress(
    job_id: str,
    body: UpscaleWorkerProgress,
    worker: Dict[str, Any] = Depends(_require_worker),
) -> Dict[str, Any]:
    return upscaler.worker_update_progress(
        worker["id"],
        job_id,
        progress_pct=body.progress_pct,
        fps=body.fps,
        speed=body.speed,
        eta_seconds=body.eta_seconds,
    )


@app.post("/api/upscaler/worker/jobs/{job_id}/upload")
async def api_upscaler_worker_job_upload(
    job_id: str,
    request: Request,
    worker: Dict[str, Any] = Depends(_require_worker),
) -> Dict[str, Any]:
    tmp_path, free_bytes = upscaler.worker_prepare_upload(worker["id"], job_id)
    written = 0
    max_allowed = max(10 * 1024 * 1024, free_bytes - 256 * 1024 * 1024)
    try:
        with open(str(tmp_path), "wb") as fh:
            async for chunk in request.stream():
                if not chunk:
                    continue
                written += len(chunk)
                if written > max_allowed:
                    raise HTTPException(status_code=507, detail="Upload excede espaço livre seguro.")
                fh.write(chunk)
    except HTTPException:
        upscaler._cleanup_tmp(str(tmp_path))
        raise
    except Exception as exc:
        upscaler._cleanup_tmp(str(tmp_path))
        raise HTTPException(status_code=500, detail=f"Falha ao gravar upload: {exc}") from exc
    return upscaler.worker_complete_job_from_tmp(worker["id"], job_id)


@app.post("/api/upscaler/worker/jobs/{job_id}/fail")
def api_upscaler_worker_job_fail(
    job_id: str,
    body: UpscaleWorkerFail,
    worker: Dict[str, Any] = Depends(_require_worker),
) -> Dict[str, Any]:
    return upscaler.worker_fail_job(worker["id"], job_id, error=body.error, cancelled=body.cancelled)


@app.get("/api/upscaler/worker/previews/{preview_id}/input")
def api_upscaler_worker_preview_input(
    preview_id: str,
    worker: Dict[str, Any] = Depends(_require_worker),
):
    orig = upscaler.worker_get_preview_input(worker["id"], preview_id)
    return FastFileResponse(
        str(orig),
        media_type="video/mp4",
        headers={"Cache-Control": "private, no-store"},
    )


@app.post("/api/upscaler/worker/previews/{preview_id}/progress")
def api_upscaler_worker_preview_progress(
    preview_id: str,
    body: UpscaleWorkerProgress,
    worker: Dict[str, Any] = Depends(_require_worker),
) -> Dict[str, Any]:
    return upscaler.worker_update_preview_progress(
        worker["id"],
        preview_id,
        progress_pct=body.progress_pct,
        fps=body.fps,
        speed=body.speed,
        eta_seconds=body.eta_seconds,
    )


@app.post("/api/upscaler/worker/previews/{preview_id}/upload")
async def api_upscaler_worker_preview_upload(
    preview_id: str,
    request: Request,
    worker: Dict[str, Any] = Depends(_require_worker),
) -> Dict[str, Any]:
    tmp_path, free_bytes = upscaler.worker_prepare_preview_upload(worker["id"], preview_id)
    written = 0
    max_allowed = max(10 * 1024 * 1024, min(200 * 1024 * 1024, free_bytes - 128 * 1024 * 1024))
    try:
        with open(str(tmp_path), "wb") as fh:
            async for chunk in request.stream():
                if not chunk:
                    continue
                written += len(chunk)
                if written > max_allowed:
                    raise HTTPException(status_code=507, detail="Prévia excede limite seguro.")
                fh.write(chunk)
    except HTTPException:
        tmp_path.unlink(missing_ok=True)
        raise
    except Exception as exc:
        tmp_path.unlink(missing_ok=True)
        raise HTTPException(status_code=500, detail=f"Falha ao gravar prévia: {exc}") from exc
    return upscaler.worker_complete_preview_upload(worker["id"], preview_id)


@app.post("/api/upscaler/worker/previews/{preview_id}/fail")
def api_upscaler_worker_preview_fail(
    preview_id: str,
    body: UpscaleWorkerFail,
    worker: Dict[str, Any] = Depends(_require_worker),
) -> Dict[str, Any]:
    return upscaler.worker_fail_preview(worker["id"], preview_id, error=body.error, cancelled=body.cancelled)


@app.get("/api/upscaler/worker/images/{task_id}/input")
def api_upscaler_worker_image_input(
    task_id: str,
    worker: Dict[str, Any] = Depends(_require_worker),
):
    src = image_upscaler.worker_get_image_input(worker["id"], task_id)
    return FastFileResponse(
        str(src),
        media_type="application/octet-stream",
        headers={"Cache-Control": "private, no-store"},
    )


@app.post("/api/upscaler/worker/images/{task_id}/upload")
async def api_upscaler_worker_image_upload(
    task_id: str,
    request: Request,
    worker: Dict[str, Any] = Depends(_require_worker),
) -> Dict[str, Any]:
    tmp_path, free_bytes = image_upscaler.worker_prepare_image_upload(worker["id"], task_id)
    written = 0
    max_allowed = max(10 * 1024 * 1024, min(150 * 1024 * 1024, free_bytes - 64 * 1024 * 1024))
    try:
        with open(str(tmp_path), "wb") as fh:
            async for chunk in request.stream():
                if not chunk:
                    continue
                written += len(chunk)
                if written > max_allowed:
                    raise HTTPException(status_code=507, detail="Imagem excede limite seguro.")
                fh.write(chunk)
    except HTTPException:
        tmp_path.unlink(missing_ok=True)
        raise
    except Exception as exc:
        tmp_path.unlink(missing_ok=True)
        raise HTTPException(status_code=500, detail=f"Falha ao gravar imagem: {exc}") from exc
    return image_upscaler.worker_complete_image_upload(worker["id"], task_id)


@app.post("/api/upscaler/worker/images/{task_id}/fail")
def api_upscaler_worker_image_fail(
    task_id: str,
    body: UpscaleWorkerFail,
    worker: Dict[str, Any] = Depends(_require_worker),
) -> Dict[str, Any]:
    return image_upscaler.worker_fail_image(worker["id"], task_id, error=body.error)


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
