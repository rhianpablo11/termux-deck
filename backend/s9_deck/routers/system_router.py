from __future__ import annotations

import asyncio
import hashlib
import json
import logging
import os
import secrets
import threading
import time
import urllib.parse
from pathlib import Path
from typing import Any, Dict, List, Optional

from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response
from fastapi.responses import FileResponse, JSONResponse, StreamingResponse
from starlette.background import BackgroundTask

from .. import __version__
from .. import (
    archives,
    dup_jobs,
    image_upscaler,
    move_jobs,
    storage_tools,
    subtitles,
    torrents,
    trash_manager,
    upscaler,
    vault,
)
from ..auth import (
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
from ..config import (
    DECK_DIR,
    ensure_dirs,
    load_media_settings,
    load_services,
    save_media_settings,
)
from ..downloader import (
    download_manager,
    fetch_image_preview_bytes,
    get_engine_status,
    probe_site_images,
    probe_url,
    update_yt_dlp,
)
from ..file_manager import (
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
from ..log_manager import append_log_line, clear_log, read_tail, stream_log_sse
from ..models import (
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
    VaultBatchImportRequest,
    VaultBatchMoveRequest,
    VaultBatchTransferRequest,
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
from ..process_manager import process_manager
from ..telemetry import collect_telemetry
from .deps import (
    FastFileResponse,
    _BATCH_DL_LOCK,
    _BATCH_DL_TOKENS,
    _BATCH_DL_TTL,
    _PUBLIC_DL_TMP,
    _VAULT_DL_TMP,
    _create_batch_dl_token,
    _consume_batch_dl_token,
    _passive_vault_context,
    _prune_batch_dl_tokens_unlocked,
    _req_host,
    _set_session_cookie,
    _user_files_access,
    _user_vault_unlocked,
    _vault_sid,
    logger,
)

router = APIRouter()

# --- Cache de miniaturas e prévias (recurso permissionado: advanced_settings) ---

@router.get("/api/system/cache")
def api_system_cache_stats(
    user: Dict[str, Any] = Depends(require_permission("advanced_settings")),
) -> Dict[str, Any]:
    include_vault = bool(user.get("permissions", {}).get("vault"))
    return get_media_cache_stats(include_vault=include_vault)


@router.post("/api/system/cache/clear")
def api_system_cache_clear(
    user: Dict[str, Any] = Depends(require_permission("advanced_settings")),
) -> Dict[str, Any]:
    include_vault = bool(user.get("permissions", {}).get("vault"))
    return clear_media_cache(include_vault=include_vault)


@router.get("/api/system/cache/prewarm")
def api_system_cache_prewarm_status(
    _user: Dict[str, Any] = Depends(require_permission("advanced_settings")),
) -> Dict[str, Any]:
    return get_media_cache_prewarm_status()


@router.post("/api/system/cache/prewarm")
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


@router.post("/api/system/cache/prewarm/cancel")
def api_system_cache_prewarm_cancel(
    _user: Dict[str, Any] = Depends(require_permission("advanced_settings")),
) -> Dict[str, Any]:
    return cancel_media_cache_prewarm()


@router.get("/api/system/media-settings")
def api_system_media_settings_get(
    _user: Dict[str, Any] = Depends(require_auth),
) -> Dict[str, Any]:
    return load_media_settings()


@router.put("/api/system/media-settings")
def api_system_media_settings_put(
    body: MediaSettingsUpdate,
    _user: Dict[str, Any] = Depends(require_permission("advanced_settings")),
) -> Dict[str, Any]:
    return save_media_settings(body.dict(exclude_none=True))


# --- Configuração do servidor FTP (pyftpdlib) — permissionado: advanced_settings ---


@router.get("/api/system/ftp-config")
def api_system_ftp_config_get(
    request: Request,
    _user: Dict[str, Any] = Depends(require_permission("advanced_settings")),
) -> Dict[str, Any]:
    return process_manager.get_ftp_config(request.headers.get("host", "localhost"))


@router.put("/api/system/ftp-config")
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


@router.get("/api/system/speedtest/download")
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


@router.post("/api/system/speedtest/upload")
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




# --- Canal SSE Unificado de Eventos (substitui polling múltiplo no frontend) ---

@router.get("/api/events/stream")
async def api_events_stream(
    request: Request,
    mode: str = Query(default="active"),
    once: bool = Query(default=False),
    user: Dict[str, Any] = Depends(require_auth),
) -> StreamingResponse:
    can_telemetry = any(
        has_permission(user, p) for p in ("dashboard", "cinema", "services", "system")
    )
    can_services = can_telemetry
    can_vault = has_permission(user, "vault")
    req_host = _req_host(request)
    vault_sid = _vault_sid(request)
    base_interval = 5.0 if mode == "active" else 15.0

    async def event_gen():
        while True:
            payload: Dict[str, Any] = {"ts": int(time.time())}
            has_starting = False
            if can_telemetry:
                try:
                    payload["telemetry"] = await asyncio.to_thread(collect_telemetry)
                except Exception as exc:
                    logger.debug("SSE telemetry tick error: %s", exc)
            if can_services:
                try:
                    svcs = await asyncio.to_thread(process_manager.list_services, req_host)
                    payload["services"] = svcs
                    has_starting = any(
                        s.get("status") == "starting"
                        or (
                            s.get("id") == "jellyfin"
                            and s.get("status") == "running"
                            and not s.get("port_open")
                        )
                        for s in svcs
                    )
                except Exception as exc:
                    logger.debug("SSE services tick error: %s", exc)
            if can_vault:
                try:
                    payload["vault_status"] = vault.get_status(user["username"], vault_sid)
                except Exception as exc:
                    logger.debug("SSE vault status tick error: %s", exc)

            yield f"event: snapshot\ndata: {json.dumps(payload, ensure_ascii=False)}\n\n"
            if once:
                return

            wait_sec = 2.0 if has_starting else base_interval
            waited = 0.0
            while waited < wait_sec:
                if await request.is_disconnected():
                    return
                step = min(0.5, wait_sec - waited)
                await asyncio.sleep(step)
                waited += step

    return StreamingResponse(
        event_gen(),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "private, no-store" if can_vault else "private, no-cache",
            "X-Accel-Buffering": "no",
        },
    )
