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

@router.get("/api/health")
def health() -> Dict[str, Any]:
    return {"ok": True, "version": __version__, "service": "s9-deck"}


# --- Auth (público apenas status/setup/login/logout) ---

@router.get("/api/auth/status", response_model=AuthStatusResponse)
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


@router.post("/api/auth/setup", response_model=AuthStatusResponse)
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


@router.post("/api/auth/login", response_model=AuthStatusResponse)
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


@router.post("/api/auth/logout")
def auth_logout(request: Request, response: Response) -> Dict[str, bool]:
    user = get_user_from_cookie(request.cookies.get(COOKIE_NAME))
    if user:
        vault.lock_vault(user["username"], _vault_sid(request))
    response.delete_cookie(key=COOKIE_NAME)
    return {"ok": True}


@router.post("/api/auth/change-password", response_model=AuthStatusResponse)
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

@router.get("/api/users", dependencies=[Depends(require_admin)])
def api_list_users() -> List[Dict[str, Any]]:
    return list_users()


@router.post("/api/users", dependencies=[Depends(require_admin)])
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


@router.put("/api/users/{username}", dependencies=[Depends(require_admin)])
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


@router.delete("/api/users/{username}")
def api_delete_user(
    username: str,
    admin: Dict[str, Any] = Depends(require_admin),
) -> Dict[str, Any]:
    res = delete_user(username, actor_username=admin["username"])
    vault.lock_all_for_user(username)
    return res


