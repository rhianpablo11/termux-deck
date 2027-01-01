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

# --- Telemetry ---

@router.get(
    "/api/telemetry",
    dependencies=[Depends(require_permission("dashboard", "cinema", "system", "services"))],
)
def get_telemetry() -> Dict[str, Any]:
    return collect_telemetry()


# --- Services ---

@router.get("/api/services/discover", dependencies=[Depends(require_permission("services"))])
def discover_service(port: int = Query(..., ge=1, le=65535)) -> Dict[str, Any]:
    return process_manager.discover_service_by_port(port)


@router.get("/api/services", response_model=List[ServiceRuntime])
def list_services(
    request: Request,
    user: Dict[str, Any] = Depends(require_permission("dashboard", "services", "cinema", "system")),
) -> List[Dict[str, Any]]:
    svcs = process_manager.list_services(request_host=_req_host(request))
    if has_permission(user, "dashboard", "services", "system"):
        return svcs
    # Usuário com apenas permissão 'cinema' enxerga somente o Jellyfin
    return [s for s in svcs if s["id"] == "jellyfin"]


@router.post("/api/services", response_model=ServiceRuntime, dependencies=[Depends(require_admin)])
def create_service(body: ServiceCreate, request: Request) -> Dict[str, Any]:
    return process_manager.create_service(body.dict(), request_host=_req_host(request))


@router.put("/api/services/{service_id}", response_model=ServiceRuntime, dependencies=[Depends(require_admin)])
def update_service(
    service_id: str, body: ServiceUpdate, request: Request
) -> Dict[str, Any]:
    updates = {k: v for k, v in body.dict().items() if v is not None}
    return process_manager.update_service(
        service_id, updates, request_host=_req_host(request)
    )


@router.delete("/api/services/{service_id}", dependencies=[Depends(require_admin)])
def delete_service(service_id: str) -> Dict[str, Any]:
    return process_manager.delete_service(service_id)


@router.post("/api/services/{service_id}/start", response_model=ServiceRuntime)
def start_service(
    service_id: str,
    request: Request,
    user: Dict[str, Any] = Depends(require_auth),
) -> Dict[str, Any]:
    if not (has_permission(user, "services") or (service_id == "jellyfin" and has_permission(user, "cinema"))):
        raise HTTPException(status_code=403, detail="Você não tem permissão para iniciar este serviço.")
    return process_manager.start_service(service_id, request_host=_req_host(request))


@router.post("/api/services/{service_id}/stop", response_model=ServiceRuntime)
def stop_service(
    service_id: str,
    request: Request,
    user: Dict[str, Any] = Depends(require_auth),
) -> Dict[str, Any]:
    if not (has_permission(user, "services") or (service_id == "jellyfin" and has_permission(user, "cinema"))):
        raise HTTPException(status_code=403, detail="Você não tem permissão para parar este serviço.")
    return process_manager.stop_service(service_id, request_host=_req_host(request))


@router.post("/api/services/{service_id}/restart", response_model=ServiceRuntime, dependencies=[Depends(require_permission("services"))])
def restart_service(service_id: str, request: Request) -> Dict[str, Any]:
    return process_manager.restart_service(service_id, request_host=_req_host(request))


@router.patch("/api/services/{service_id}/autostart", response_model=ServiceRuntime, dependencies=[Depends(require_permission("services"))])
def patch_autostart(
    service_id: str, body: AutostartPatch, request: Request
) -> Dict[str, Any]:
    return process_manager.set_autostart(
        service_id, body.autostart, request_host=_req_host(request)
    )


# --- Logs ---

@router.get("/api/logs/sources", dependencies=[Depends(require_permission("logs"))])
def list_log_sources() -> List[Dict[str, str]]:
    sources = [{"id": "s9-deck", "name": "Termux Deck (Painel)"}]
    for svc in load_services():
        sources.append({"id": svc["id"], "name": svc.get("name", svc["id"])})
    return sources


@router.get("/api/logs/{source_id}", dependencies=[Depends(require_permission("logs"))])
def get_logs(source_id: str, lines: int = Query(default=200, ge=1, le=2000)) -> Dict[str, Any]:
    return read_tail(source_id, lines=lines)


@router.get("/api/logs/{source_id}/stream", dependencies=[Depends(require_permission("logs"))])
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


@router.delete("/api/logs/{source_id}", dependencies=[Depends(require_permission("logs"))])
def delete_logs(source_id: str) -> Dict[str, Any]:
    return clear_log(source_id)


