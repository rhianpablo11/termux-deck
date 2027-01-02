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
    audio_meta,
    dup_jobs,
    image_upscaler,
    move_jobs,
    storage_tools,
    subtitles,
    torrents,
    trash_manager,
    upscaler,
    vault,
    watch_history,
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
    WatchProgressUpdate,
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

@router.post("/api/vault/open/duplicates/scan")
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


@router.get("/api/vault/open/duplicates/scan")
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


@router.post("/api/vault/open/duplicates/scan/cancel")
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


@router.delete("/api/vault/open/duplicates/scan")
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



# --- Cofre Seguro (Opção A: Espaço Isolado + Opção B: AES-256-GCM) ---

@router.get("/api/vault/status")
def api_vault_status(
    request: Request,
    user: Dict[str, Any] = Depends(require_permission("vault")),
) -> Dict[str, Any]:
    return vault.get_status(user["username"], _vault_sid(request))


@router.post("/api/vault/setup")
def api_vault_setup(
    body: VaultSetupRequest,
    request: Request,
    user: Dict[str, Any] = Depends(require_permission("vault")),
) -> Dict[str, Any]:
    return vault.setup_vault(
        user["username"], body.password, body.auto_lock_minutes, _vault_sid(request)
    )


@router.post("/api/vault/unlock")
def api_vault_unlock(
    body: VaultUnlockRequest,
    request: Request,
    user: Dict[str, Any] = Depends(require_permission("vault")),
) -> Dict[str, Any]:
    st = vault.unlock_vault(user["username"], body.password, _vault_sid(request))
    torrents.trigger_auto_encrypt_async()
    return st


@router.post("/api/vault/lock")
def api_vault_lock(
    request: Request,
    user: Dict[str, Any] = Depends(require_permission("vault")),
) -> Dict[str, Any]:
    # Vault upscale jobs and previews continue running safely in background,
    # staying strictly inaccessible (423 Locked) until the Vault is unlocked again.
    return vault.lock_vault(user["username"], _vault_sid(request))


@router.post("/api/vault/settings")
def api_vault_settings(
    body: VaultSettingsRequest,
    request: Request,
    user: Dict[str, Any] = Depends(require_permission("vault")),
) -> Dict[str, Any]:
    return vault.update_settings(user["username"], body.auto_lock_minutes, _vault_sid(request))


@router.post("/api/vault/change-password")
def api_vault_change_password(
    body: VaultChangePasswordRequest,
    request: Request,
    user: Dict[str, Any] = Depends(require_permission("vault")),
) -> Dict[str, Any]:
    return vault.change_vault_password(
        user["username"], body.current_password, body.new_password, _vault_sid(request)
    )


# Vault Option A (Espaço Isolado)
@router.get("/api/vault/open/list")
def api_vault_open_list(
    request: Request,
    path: Optional[str] = Query(default=""),
    user: Dict[str, Any] = Depends(require_permission("vault")),
) -> Dict[str, Any]:
    vault.require_unlocked_key(user["username"], _vault_sid(request))
    res = vault.open_list(path)
    watch_history.annotate_entries(res.get("entries", []), user["username"], is_vault=True)
    return res


@router.get("/api/vault/open/continue-watching")
def api_vault_open_continue_watching(
    request: Request,
    limit: int = Query(default=12, ge=1, le=50),
    user: Dict[str, Any] = Depends(require_permission("vault")),
) -> Dict[str, Any]:
    vault.require_unlocked_key(user["username"], _vault_sid(request))

    def _validate(rel: str) -> Optional[Path]:
        try:
            fp = vault._resolve_open_path(rel)
            return fp if fp.is_file() else None
        except (HTTPException, OSError):
            return None

    items = watch_history.list_continue_watching(
        user["username"], is_vault=True, limit=limit, path_validator=_validate
    )
    return {"items": items}


@router.put("/api/vault/open/watch-progress")
def api_vault_open_save_watch_progress(
    body: WatchProgressUpdate,
    request: Request,
    user: Dict[str, Any] = Depends(require_permission("vault")),
) -> Dict[str, Any]:
    vault.require_unlocked_key(user["username"], _vault_sid(request))
    target = vault._resolve_open_path(body.path)
    if not target.is_file():
        raise HTTPException(status_code=404, detail="Arquivo de vídeo não encontrado no Cofre.")
    rel = str(target.relative_to(vault.VAULT_OPEN_DIR)).replace("\\", "/")
    return watch_history.update_progress(
        user["username"],
        rel,
        position=body.position,
        duration=body.duration,
        watched=body.watched,
        is_vault=True,
    )


@router.delete("/api/vault/open/watch-progress")
def api_vault_open_delete_watch_progress(
    request: Request,
    path: Optional[str] = Query(default=None),
    user: Dict[str, Any] = Depends(require_permission("vault")),
) -> Dict[str, Any]:
    vault.require_unlocked_key(user["username"], _vault_sid(request))
    key = path.replace("\\", "/").strip("/") if path and path.strip() else None
    return watch_history.delete_progress(user["username"], key, is_vault=True)


@router.get("/api/vault/open/audio-meta")
def api_vault_open_audio_meta(
    request: Request,
    path: str = Query(...),
    user: Dict[str, Any] = Depends(require_permission("vault")),
) -> Dict[str, Any]:
    vault.require_unlocked_key(user["username"], _vault_sid(request))
    target = vault._resolve_open_path(path)
    if not target.is_file():
        raise HTTPException(status_code=404, detail="Arquivo de áudio não encontrado no Cofre.")
    return audio_meta.extract_audio_info(target)


@router.get("/api/vault/open/audio-cover")
def api_vault_open_audio_cover(
    request: Request,
    path: str = Query(...),
    user: Dict[str, Any] = Depends(require_permission("vault")),
):
    vault.require_unlocked_key(user["username"], _vault_sid(request))
    target = vault._resolve_open_path(path)
    if not target.is_file():
        raise HTTPException(status_code=404, detail="Arquivo de áudio não encontrado no Cofre.")
    cover = audio_meta.extract_audio_cover(
        target, cache_dir=vault.VAULT_CACHE_DIR, file_mode=0o600
    )
    if cover is None:
        raise HTTPException(status_code=404, detail="Capa não encontrada.")
    return FastFileResponse(
        str(cover),
        media_type="image/jpeg",
        headers={"Cache-Control": "private, no-store"},
    )


@router.get("/api/vault/open/dirs")
def api_vault_open_dirs(
    request: Request,
    user: Dict[str, Any] = Depends(require_permission("vault")),
) -> List[str]:
    vault.require_unlocked_key(user["username"], _vault_sid(request))
    return vault.open_list_dirs()


@router.post("/api/vault/open/mkdir")
def api_vault_open_mkdir(
    body: MkdirRequest,
    request: Request,
    user: Dict[str, Any] = Depends(require_permission("vault")),
) -> Dict[str, Any]:
    vault.require_unlocked_key(user["username"], _vault_sid(request))
    return vault.open_mkdir(body.path, body.name)


@router.post("/api/vault/open/upload")
async def api_vault_open_upload(
    request: Request,
    path: Optional[str] = Query(default=""),
    filename: str = Query(...),
    user: Dict[str, Any] = Depends(require_permission("vault")),
) -> Dict[str, Any]:
    vault.require_unlocked_key(user["username"], _vault_sid(request))
    return await vault.open_upload(path, filename, request)


@router.get("/api/vault/open/thumb")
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


@router.get("/api/vault/open/video-preview")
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


@router.get("/api/vault/open/download")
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


@router.get("/api/vault/open/content")
def api_vault_open_read_content(
    request: Request,
    path: str = Query(...),
    user: Dict[str, Any] = Depends(require_permission("vault")),
) -> Dict[str, Any]:
    vault.require_unlocked_key(user["username"], _vault_sid(request))
    return vault.open_read_content(path)


@router.put("/api/vault/open/content")
def api_vault_open_write_content(
    body: FileContentUpdate,
    request: Request,
    user: Dict[str, Any] = Depends(require_permission("vault")),
) -> Dict[str, Any]:
    vault.require_unlocked_key(user["username"], _vault_sid(request))
    return vault.open_write_content(body.path, body.content)


@router.post("/api/vault/open/move")
def api_vault_open_move(
    body: MoveRequest,
    request: Request,
    user: Dict[str, Any] = Depends(require_permission("vault")),
) -> Dict[str, Any]:
    vault.require_unlocked_key(user["username"], _vault_sid(request))
    return vault.open_move(body.source, body.destination)


@router.delete("/api/vault/open/delete")
def api_vault_open_delete(
    request: Request,
    path: str = Query(...),
    permanent: bool = Query(default=False),
    user: Dict[str, Any] = Depends(require_permission("vault")),
) -> Dict[str, Any]:
    vault.require_unlocked_key(user["username"], _vault_sid(request))
    return vault.open_delete(path, permanent=permanent, owner=user["username"])


@router.get("/api/vault/open/metadata")
def api_vault_open_metadata(
    request: Request,
    path: str = Query(...),
    user: Dict[str, Any] = Depends(require_permission("vault")),
) -> Dict[str, Any]:
    vault.require_unlocked_key(user["username"], _vault_sid(request))
    target = vault._resolve_open_path(path)
    return storage_tools.get_media_metadata(target, display_path=path)


@router.post("/api/vault/open/batch-move")
def api_vault_open_batch_move(
    body: VaultBatchMoveRequest,
    request: Request,
    user: Dict[str, Any] = Depends(require_permission("vault")),
) -> Dict[str, Any]:
    vault.require_unlocked_key(user["username"], _vault_sid(request))
    return vault.open_batch_move(body.sources, body.destination)


@router.post("/api/vault/open/batch-delete")
def api_vault_open_batch_delete(
    body: BatchPathsRequest,
    request: Request,
    user: Dict[str, Any] = Depends(require_permission("vault")),
) -> Dict[str, Any]:
    vault.require_unlocked_key(user["username"], _vault_sid(request))
    return vault.open_batch_delete(
        body.paths, permanent=body.permanent, owner=user["username"]
    )


@router.get("/api/vault/open/trash")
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


@router.post("/api/vault/open/trash/{item_id}/restore")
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


@router.delete("/api/vault/open/trash/{item_id}")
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


@router.delete("/api/vault/open/trash")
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


@router.get("/api/vault/open/trash/{item_id}/media")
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


@router.post("/api/vault/open/move-jobs")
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


@router.get("/api/vault/open/move-jobs")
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


@router.post("/api/vault/open/move-jobs/{job_id}/resolve")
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


@router.delete("/api/vault/open/move-jobs/{job_id}")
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


@router.delete("/api/vault/open/move-jobs")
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


@router.post("/api/vault/open/batch-encrypt")
def api_vault_open_batch_encrypt(
    body: VaultBatchTransferRequest,
    request: Request,
    user: Dict[str, Any] = Depends(require_permission("vault")),
) -> Dict[str, Any]:
    key = vault.require_unlocked_key(user["username"], _vault_sid(request))
    return vault.open_batch_encrypt(body.sources, key, delete_original=body.delete_original)


@router.post("/api/vault/encrypted/batch-delete")
def api_vault_enc_batch_delete(
    body: BatchPathsRequest,
    request: Request,
    user: Dict[str, Any] = Depends(require_permission("vault")),
) -> Dict[str, Any]:
    vault.require_unlocked_key(user["username"], _vault_sid(request))
    return vault.enc_batch_delete(body.paths)


@router.post("/api/vault/encrypted/batch-decrypt")
def api_vault_enc_batch_decrypt(
    body: VaultBatchTransferRequest,
    request: Request,
    user: Dict[str, Any] = Depends(require_permission("vault")),
) -> Dict[str, Any]:
    key = vault.require_unlocked_key(user["username"], _vault_sid(request))
    return vault.enc_batch_decrypt(
        body.sources, key, dest_dir_rel=body.dest_dir, delete_original=body.delete_original
    )


@router.post("/api/vault/open/extract")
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
    except Exception as _exc:
        logger.debug("Ignored exception in %s: %s", __name__, _exc)
    return res


@router.post("/api/vault/open/compress")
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


@router.get("/api/vault/open/download-archive")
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


@router.post("/api/vault/open/download-batch")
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


@router.get("/api/vault/open/download-batch/{token}")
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


@router.get("/api/vault/open/subtitles")
def api_vault_open_subtitles(
    request: Request,
    path: str = Query(...),
    user: Dict[str, Any] = Depends(require_permission("vault")),
) -> List[Dict[str, Any]]:
    vault.require_unlocked_key(user["username"], _vault_sid(request))
    target = vault.open_resolve_download(path)
    return subtitles.list_video_subtitles(target)


@router.get("/api/vault/open/subtitle-vtt")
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
@router.get("/api/vault/encrypted/list")
def api_vault_enc_list(
    request: Request,
    user: Dict[str, Any] = Depends(require_permission("vault")),
) -> List[Dict[str, Any]]:
    key = vault.require_unlocked_key(user["username"], _vault_sid(request))
    return vault.enc_list(key)


@router.post("/api/vault/encrypted/upload")
async def api_vault_enc_upload(
    request: Request,
    filename: str = Query(...),
    user: Dict[str, Any] = Depends(require_permission("vault")),
) -> Dict[str, Any]:
    key = vault.require_unlocked_key(user["username"], _vault_sid(request))
    return await vault.enc_upload_stream(filename, request, key)


@router.get("/api/vault/encrypted/file/{file_id}")
def api_vault_enc_file(
    file_id: str,
    request: Request,
    inline: bool = Query(default=False),
    user: Dict[str, Any] = Depends(require_permission("vault")),
) -> StreamingResponse:
    key = vault.require_unlocked_key(user["username"], _vault_sid(request))
    return vault.stream_decrypted_response(file_id, key, request.headers.get("range"), inline=inline)


@router.get("/api/vault/encrypted/content/{file_id}")
def api_vault_enc_read_content(
    file_id: str,
    request: Request,
    user: Dict[str, Any] = Depends(require_permission("vault")),
) -> Dict[str, Any]:
    key = vault.require_unlocked_key(user["username"], _vault_sid(request))
    return vault.enc_read_content(file_id, key)


@router.put("/api/vault/encrypted/content/{file_id}")
def api_vault_enc_write_content(
    file_id: str,
    body: FileContentUpdate,
    request: Request,
    user: Dict[str, Any] = Depends(require_permission("vault")),
) -> Dict[str, Any]:
    key = vault.require_unlocked_key(user["username"], _vault_sid(request))
    return vault.enc_write_content(file_id, body.content, key)


@router.post("/api/vault/encrypted/rename/{file_id}")
def api_vault_enc_rename(
    file_id: str,
    body: VaultRenameEncryptedRequest,
    request: Request,
    user: Dict[str, Any] = Depends(require_permission("vault")),
) -> Dict[str, Any]:
    key = vault.require_unlocked_key(user["username"], _vault_sid(request))
    return vault.enc_rename(file_id, body.name, key)


@router.post("/api/vault/encrypted/migrate-v2")
def api_vault_enc_migrate_v2(
    request: Request,
    user: Dict[str, Any] = Depends(require_permission("vault")),
) -> Dict[str, Any]:
    key = vault.require_unlocked_key(user["username"], _vault_sid(request))
    return vault.enc_migrate_legacy(key)


@router.delete("/api/vault/encrypted/file/{file_id}")
def api_vault_enc_delete(
    file_id: str,
    request: Request,
    user: Dict[str, Any] = Depends(require_permission("vault")),
) -> Dict[str, Any]:
    vault.require_unlocked_key(user["username"], _vault_sid(request))
    return vault.enc_delete(file_id)


# Transferências A <-> B
@router.post("/api/vault/encrypt-from-open")
def api_vault_encrypt_from_open(
    body: VaultEncryptFromOpenRequest,
    request: Request,
    user: Dict[str, Any] = Depends(require_permission("vault")),
) -> Dict[str, Any]:
    key = vault.require_unlocked_key(user["username"], _vault_sid(request))
    return vault.encrypt_from_open(body.path, key, delete_original=body.delete_original)


@router.post("/api/vault/decrypt-to-open")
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
@router.post("/api/vault/import-from-server")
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
        except Exception as _exc:
            logger.debug("Ignored exception in %s: %s", __name__, _exc)
    return res


@router.post("/api/vault/import-batch")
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
                except Exception as _exc:
                    logger.debug("Ignored exception in %s: %s", __name__, _exc)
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


@router.post("/api/vault/export-to-server")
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


