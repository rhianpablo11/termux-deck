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


@router.get("/api/upscaler/status")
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


@router.post("/api/upscaler/estimate")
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


@router.post("/api/upscaler/enqueue")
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


@router.post("/api/upscaler/preview")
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


@router.get("/api/upscaler/preview/{preview_id}/status")
def api_upscaler_preview_status(
    preview_id: str,
    request: Request,
    user: Dict[str, Any] = Depends(require_auth),
) -> Dict[str, Any]:
    meta = upscaler.get_preview_meta(preview_id)
    _assert_preview_access(meta, request, user)
    return upscaler.get_preview_status(preview_id)


@router.post("/api/upscaler/preview/{preview_id}/cancel")
def api_upscaler_preview_cancel(
    preview_id: str,
    request: Request,
    user: Dict[str, Any] = Depends(require_auth),
) -> Dict[str, Any]:
    meta = upscaler.get_preview_meta(preview_id)
    _assert_preview_access(meta, request, user)
    return upscaler.cancel_preview(preview_id)


@router.get("/api/upscaler/previews")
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


@router.delete("/api/upscaler/preview/{preview_id}")
def api_upscaler_preview_delete(
    preview_id: str,
    request: Request,
    user: Dict[str, Any] = Depends(require_auth),
) -> Dict[str, Any]:
    meta = upscaler.get_preview_meta(preview_id)
    _assert_preview_access(meta, request, user)
    return upscaler.delete_preview(preview_id)


@router.post("/api/upscaler/preview/{preview_id}/save")
def api_upscaler_preview_save(
    preview_id: str,
    body: UpscalePreviewSaveRequest,
    request: Request,
    user: Dict[str, Any] = Depends(require_auth),
) -> Dict[str, Any]:
    meta = upscaler.get_preview_meta(preview_id)
    _assert_preview_access(meta, request, user)
    return upscaler.save_preview_as_video(preview_id, output_mode=body.output_mode)


@router.get("/api/upscaler/preview/{preview_id}/{side}")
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


@router.post("/api/vault/open/upscaler/estimate")
def api_vault_upscaler_estimate(
    body: UpscaleEstimateRequest,
    request: Request,
    user: Dict[str, Any] = Depends(require_permission("vault")),
) -> Dict[str, Any]:
    vault.require_unlocked_key(user["username"], _vault_sid(request))
    target_path = vault._resolve_open_path(body.path)
    return upscaler.estimate_video(target_path, is_vault=True)


@router.post("/api/vault/open/upscaler/enqueue")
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


@router.post("/api/vault/open/upscaler/preview")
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


@router.post("/api/upscaler/jobs/{job_id}/cancel")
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


@router.delete("/api/upscaler/jobs/{job_id}")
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


@router.delete("/api/upscaler/jobs")
def api_upscaler_clear(
    request: Request,
    user: Dict[str, Any] = Depends(require_permission("advanced_settings")),
) -> Dict[str, Any]:
    return upscaler.clear_finished_jobs(include_vault=_user_vault_unlocked(request, user))


@router.put("/api/upscaler/config")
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


@router.post("/api/upscaler/scan")
def api_upscaler_scan(
    _user: Dict[str, Any] = Depends(require_permission("advanced_settings")),
) -> Dict[str, Any]:
    return upscaler.scan_watch_folders(force=True)


# --- Ampliação de Imagens (IA Neural + DSP) ---

@router.post("/api/upscaler/image/estimate")
def api_upscaler_image_estimate(
    body: ImageUpscaleEstimateRequest,
    user: Dict[str, Any] = Depends(require_permission("files")),
) -> Dict[str, Any]:
    scope, root_str = _user_files_access(user)
    target_path = _resolve_path(body.path, scope=scope, custom_root=root_str, is_admin=(user.get("role") == "admin"))
    return image_upscaler.estimate_image(target_path, is_vault=False)


@router.post("/api/upscaler/image/preview")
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


@router.get("/api/upscaler/image/preview/{preview_id}/{side}")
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


@router.delete("/api/upscaler/image/preview/{preview_id}")
def api_upscaler_image_preview_delete(
    preview_id: str,
    request: Request,
    user: Dict[str, Any] = Depends(require_auth),
) -> Dict[str, Any]:
    meta = image_upscaler.get_image_preview_meta(preview_id)
    _assert_img_preview_access(meta, request, user)
    return image_upscaler.delete_image_preview(preview_id)


@router.post("/api/upscaler/image/apply")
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


@router.post("/api/vault/open/upscaler/image/estimate")
def api_vault_upscaler_image_estimate(
    body: ImageUpscaleEstimateRequest,
    request: Request,
    user: Dict[str, Any] = Depends(require_permission("vault")),
) -> Dict[str, Any]:
    vault.require_unlocked_key(user["username"], _vault_sid(request))
    target_path = vault._resolve_open_path(body.path)
    return image_upscaler.estimate_image(target_path, is_vault=True)


@router.post("/api/vault/open/upscaler/image/preview")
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


@router.post("/api/vault/open/upscaler/image/apply")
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

@router.get("/api/upscaler/workers")
def api_upscaler_workers_list(
    _user: Dict[str, Any] = Depends(require_permission("advanced_settings")),
) -> List[Dict[str, Any]]:
    return upscaler.list_workers()


@router.post("/api/upscaler/workers")
def api_upscaler_workers_create(
    body: UpscaleWorkerCreate,
    _user: Dict[str, Any] = Depends(require_permission("advanced_settings")),
) -> Dict[str, Any]:
    return upscaler.create_worker(name=body.name, allow_vault=body.allow_vault)


@router.patch("/api/upscaler/workers/{worker_id}")
def api_upscaler_workers_update(
    worker_id: str,
    body: UpscaleWorkerUpdate,
    _user: Dict[str, Any] = Depends(require_permission("advanced_settings")),
) -> Dict[str, Any]:
    return upscaler.update_worker(
        worker_id, name=body.name, allow_vault=body.allow_vault, enabled=body.enabled
    )


@router.delete("/api/upscaler/workers/{worker_id}")
def api_upscaler_workers_delete(
    worker_id: str,
    _user: Dict[str, Any] = Depends(require_permission("advanced_settings")),
) -> Dict[str, Any]:
    return upscaler.delete_worker(worker_id)


# --- Protocolo do Worker Externo (Bearer token com privilégio mínimo) ---

@router.post("/api/upscaler/worker/heartbeat")
def api_upscaler_worker_heartbeat(
    body: UpscaleWorkerHeartbeat,
    worker: Dict[str, Any] = Depends(_require_worker),
) -> Dict[str, Any]:
    return upscaler.worker_heartbeat(worker["id"], body.dict())


@router.post("/api/upscaler/worker/claim")
def api_upscaler_worker_claim(
    worker: Dict[str, Any] = Depends(_require_worker),
) -> Dict[str, Any]:
    job = upscaler.worker_claim_job(worker)
    return {"job": job}


@router.get("/api/upscaler/worker/jobs/{job_id}/input")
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


@router.post("/api/upscaler/worker/jobs/{job_id}/progress")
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


@router.post("/api/upscaler/worker/jobs/{job_id}/upload")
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


@router.post("/api/upscaler/worker/jobs/{job_id}/fail")
def api_upscaler_worker_job_fail(
    job_id: str,
    body: UpscaleWorkerFail,
    worker: Dict[str, Any] = Depends(_require_worker),
) -> Dict[str, Any]:
    return upscaler.worker_fail_job(worker["id"], job_id, error=body.error, cancelled=body.cancelled)


@router.get("/api/upscaler/worker/previews/{preview_id}/input")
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


@router.post("/api/upscaler/worker/previews/{preview_id}/progress")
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


@router.post("/api/upscaler/worker/previews/{preview_id}/upload")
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


@router.post("/api/upscaler/worker/previews/{preview_id}/fail")
def api_upscaler_worker_preview_fail(
    preview_id: str,
    body: UpscaleWorkerFail,
    worker: Dict[str, Any] = Depends(_require_worker),
) -> Dict[str, Any]:
    return upscaler.worker_fail_preview(worker["id"], preview_id, error=body.error, cancelled=body.cancelled)


@router.get("/api/upscaler/worker/images/{task_id}/input")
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


@router.post("/api/upscaler/worker/images/{task_id}/upload")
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


@router.post("/api/upscaler/worker/images/{task_id}/fail")
def api_upscaler_worker_image_fail(
    task_id: str,
    body: UpscaleWorkerFail,
    worker: Dict[str, Any] = Depends(_require_worker),
) -> Dict[str, Any]:
    return image_upscaler.worker_fail_image(worker["id"], task_id, error=body.error)


