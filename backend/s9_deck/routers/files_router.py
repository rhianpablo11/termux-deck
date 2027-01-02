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

# --- File Manager (com escopo media/custom/full por usuário) ---

@router.get("/api/files/suggest-dirs")
def files_suggest_dirs(
    prefix: str = Query(default=""),
    limit: int = Query(default=15, ge=1, le=50),
    user: Dict[str, Any] = Depends(require_permission("files", "downloader", "system")),
) -> List[str]:
    scope, root = _user_files_access(user)
    return suggest_directories(prefix=prefix, scope=scope, custom_root=root, limit=limit)


@router.get("/api/files/bookmarks")
def files_bookmarks(
    user: Dict[str, Any] = Depends(require_permission("files")),
) -> List[Dict[str, str]]:
    scope, root = _user_files_access(user)
    return get_bookmarks(scope=scope, custom_root=root)


@router.get("/api/files/list")
def files_list(
    request: Request,
    path: Optional[str] = Query(default=None),
    hidden: bool = Query(default=False),
    user: Dict[str, Any] = Depends(require_permission("files")),
):
    scope, root = _user_files_access(user)
    is_adm = user.get("role") == "admin"
    res = list_directory(path, show_hidden=hidden, scope=scope, custom_root=root, is_admin=is_adm)
    watch_history.annotate_entries(res.get("entries", []), user["username"], is_vault=False)
    sig_parts = [res.get("path", ""), "1" if hidden else "0"]
    for ent in res.get("entries", []):
        sig_parts.append(
            f"{ent.get('name','')}|{1 if ent.get('is_dir') else 0}|{ent.get('size',0)}|{ent.get('modified',0)}|{ent.get('duration') or 0}|{1 if ent.get('watched') else 0}|{ent.get('watch_percent') or 0}"
        )
    etag = f'W/"{hashlib.sha1(";".join(sig_parts).encode("utf-8", errors="ignore")).hexdigest()[:16]}"'
    inm = request.headers.get("if-none-match")
    if inm and inm == etag:
        return Response(status_code=304, headers={"ETag": etag, "Cache-Control": "private, no-cache"})
    return JSONResponse(content=res, headers={"ETag": etag, "Cache-Control": "private, no-cache"})


@router.get("/api/files/continue-watching")
def files_continue_watching(
    limit: int = Query(default=12, ge=1, le=50),
    user: Dict[str, Any] = Depends(require_permission("files")),
) -> Dict[str, Any]:
    scope, root = _user_files_access(user)
    is_adm = user.get("role") == "admin"

    def _validate(p: str) -> Optional[Path]:
        try:
            resolved = _resolve_path(p, scope=scope, custom_root=root, is_admin=is_adm)
            return resolved if resolved.is_file() else None
        except (HTTPException, OSError):
            return None

    items = watch_history.list_continue_watching(
        user["username"], is_vault=False, limit=limit, path_validator=_validate
    )
    return {"items": items}


@router.put("/api/files/watch-progress")
def files_save_watch_progress(
    body: WatchProgressUpdate,
    user: Dict[str, Any] = Depends(require_permission("files")),
) -> Dict[str, Any]:
    scope, root = _user_files_access(user)
    is_adm = user.get("role") == "admin"
    target = _resolve_path(body.path, scope=scope, custom_root=root, is_admin=is_adm)
    if not target.is_file():
        raise HTTPException(status_code=404, detail="Arquivo de vídeo não encontrado.")
    return watch_history.update_progress(
        user["username"],
        str(target),
        position=body.position,
        duration=body.duration,
        watched=body.watched,
        is_vault=False,
    )


@router.delete("/api/files/watch-progress")
def files_delete_watch_progress(
    path: Optional[str] = Query(default=None),
    user: Dict[str, Any] = Depends(require_permission("files")),
) -> Dict[str, Any]:
    if path and path.strip():
        scope, root = _user_files_access(user)
        is_adm = user.get("role") == "admin"
        try:
            target = _resolve_path(path, scope=scope, custom_root=root, is_admin=is_adm)
            key = str(target)
        except HTTPException as exc:
            if exc.status_code == 404:
                key = path.strip()
            else:
                raise
        return watch_history.delete_progress(user["username"], key, is_vault=False)
    return watch_history.delete_progress(user["username"], None, is_vault=False)


@router.get("/api/files/download")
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


@router.get("/api/files/video-info")
def files_video_info(
    path: str = Query(...),
    user: Dict[str, Any] = Depends(require_permission("files")),
) -> Dict[str, Any]:
    scope, root = _user_files_access(user)
    return get_video_info(path, scope=scope, custom_root=root)


@router.get("/api/files/audio-meta")
def files_audio_meta(
    path: str = Query(...),
    user: Dict[str, Any] = Depends(require_permission("files")),
) -> Dict[str, Any]:
    scope, root = _user_files_access(user)
    target = resolve_download_path(
        path, scope=scope, custom_root=root, is_admin=(user.get("role") == "admin")
    )
    return audio_meta.extract_audio_info(target)


@router.get("/api/files/audio-cover")
def files_audio_cover(
    path: str = Query(...),
    m: Optional[str] = Query(default=None),
    user: Dict[str, Any] = Depends(require_permission("files")),
):
    scope, root = _user_files_access(user)
    target = resolve_download_path(
        path, scope=scope, custom_root=root, is_admin=(user.get("role") == "admin")
    )
    cover = audio_meta.extract_audio_cover(
        target, cache_dir=THUMB_CACHE_DIR, file_mode=0o644
    )
    if cover is None:
        raise HTTPException(status_code=404, detail="Capa não encontrada.")
    st = target.stat()
    real_m = f"{int(st.st_mtime)}_{st.st_size}"
    cache_hdr = (
        "private, max-age=604800, immutable"
        if (m and m == real_m)
        else "private, max-age=3600"
    )
    return FastFileResponse(
        str(cover),
        media_type="image/jpeg",
        headers={"Cache-Control": cache_hdr},
    )


@router.get("/api/files/thumb")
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


@router.get("/api/files/video-preview")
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


@router.get("/api/files/stream-compat")
def files_stream_compat(
    path: str = Query(...),
    start: float = Query(default=0.0, ge=0.0),
    user: Dict[str, Any] = Depends(require_permission("files")),
) -> StreamingResponse:
    scope, root = _user_files_access(user)
    return stream_compat_video(path, start=start, scope=scope, custom_root=root)


@router.get("/api/files/content")
def files_read_content(
    path: str = Query(...),
    user: Dict[str, Any] = Depends(require_permission("files")),
) -> Dict[str, Any]:
    scope, root = _user_files_access(user)
    return read_file_content(path, scope=scope, custom_root=root, is_admin=(user.get("role") == "admin"))


@router.put("/api/files/content")
def files_write_content(
    body: FileContentUpdate,
    user: Dict[str, Any] = Depends(require_permission("files")),
) -> Dict[str, Any]:
    scope, root = _user_files_access(user)
    return write_file_content(
        body.path, body.content, scope=scope, custom_root=root, is_admin=(user.get("role") == "admin")
    )


@router.post("/api/files/upload")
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


@router.post("/api/files/mkdir")
def files_mkdir(
    body: MkdirRequest,
    user: Dict[str, Any] = Depends(require_permission("files")),
) -> Dict[str, Any]:
    scope, root = _user_files_access(user)
    return make_directory(
        body.path, body.name, scope=scope, custom_root=root, is_admin=(user.get("role") == "admin")
    )


@router.post("/api/files/move")
def files_move(
    body: MoveRequest,
    user: Dict[str, Any] = Depends(require_permission("files")),
) -> Dict[str, Any]:
    scope, root = _user_files_access(user)
    return move_entry(
        body.source, body.destination, scope=scope, custom_root=root, is_admin=(user.get("role") == "admin")
    )


@router.delete("/api/files/delete")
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


@router.post("/api/files/batch-move")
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


@router.post("/api/files/batch-delete")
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


@router.get("/api/files/trash")
def files_trash_list(
    user: Dict[str, Any] = Depends(require_permission("files")),
) -> Dict[str, Any]:
    trash_manager.start_auto_purge_loop()
    return trash_manager.list_trash(
        is_vault=False,
        owner=user["username"],
        is_admin=(user.get("role") == "admin"),
    )


@router.post("/api/files/trash/{item_id}/restore")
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


@router.delete("/api/files/trash/{item_id}")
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


@router.delete("/api/files/trash")
def files_trash_empty(
    user: Dict[str, Any] = Depends(require_permission("files")),
) -> Dict[str, Any]:
    return trash_manager.empty_trash(
        is_vault=False,
        owner=user["username"],
        is_admin=(user.get("role") == "admin"),
    )


@router.get("/api/files/trash/{item_id}/media")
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


@router.post("/api/files/move-jobs")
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


@router.get("/api/files/move-jobs")
def files_move_jobs_list(
    user: Dict[str, Any] = Depends(require_permission("files")),
) -> Dict[str, Any]:
    return move_jobs.list_jobs(
        is_vault=False,
        owner=user["username"],
        is_admin=(user.get("role") == "admin"),
    )


@router.post("/api/files/move-jobs/{job_id}/resolve")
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


@router.delete("/api/files/move-jobs/{job_id}")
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


@router.delete("/api/files/move-jobs")
def files_move_jobs_clear(
    user: Dict[str, Any] = Depends(require_permission("files")),
) -> Dict[str, Any]:
    return move_jobs.clear_finished_jobs(
        is_vault=False,
        owner=user["username"],
        is_admin=(user.get("role") == "admin"),
    )



@router.get("/api/files/metadata")
def files_metadata(
    path: str = Query(...),
    user: Dict[str, Any] = Depends(require_permission("files")),
) -> Dict[str, Any]:
    scope, root = _user_files_access(user)
    target = _resolve_path(path, scope=scope, custom_root=root, is_admin=(user.get("role") == "admin"))
    return storage_tools.get_media_metadata(target, display_path=str(target))


@router.get("/api/files/storage")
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


@router.get("/api/files/duplicates")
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


@router.post("/api/files/duplicates/scan")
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


@router.get("/api/files/duplicates/scan")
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


@router.post("/api/files/duplicates/scan/cancel")
def files_dup_bg_scan_cancel(
    user: Dict[str, Any] = Depends(require_permission("files")),
) -> Dict[str, Any]:
    return dup_jobs.cancel_scan(
        is_vault=False,
        owner=user["username"],
        is_admin=(user.get("role") == "admin"),
    )


@router.delete("/api/files/duplicates/scan")
def files_dup_bg_scan_clear(
    user: Dict[str, Any] = Depends(require_permission("files")),
) -> Dict[str, Any]:
    return dup_jobs.clear_scan(
        is_vault=False,
        owner=user["username"],
        is_admin=(user.get("role") == "admin"),
    )



@router.post("/api/files/extract")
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


@router.get("/api/archives/formats", dependencies=[Depends(get_current_user)])
def archives_formats() -> Dict[str, Any]:
    return {"formats": archives.get_compress_formats()}


@router.post("/api/files/compress")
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


@router.get("/api/files/download-archive")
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


@router.post("/api/files/download-batch")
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


@router.get("/api/files/download-batch/{token}")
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


@router.get("/api/files/subtitles")
def files_subtitles_list(
    path: str = Query(...),
    user: Dict[str, Any] = Depends(require_permission("files")),
) -> List[Dict[str, Any]]:
    scope, root = _user_files_access(user)
    target = resolve_download_path(path, scope=scope, custom_root=root, is_admin=(user.get("role") == "admin"))
    return subtitles.list_video_subtitles(target)


@router.get("/api/files/subtitle-vtt")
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


@router.post("/api/files/subtitles/search")
def files_subtitles_search(
    body: SubtitleSearchRequest,
    user: Dict[str, Any] = Depends(require_permission("files")),
) -> Dict[str, Any]:
    scope, root = _user_files_access(user)
    target = resolve_download_path(body.path, scope=scope, custom_root=root, is_admin=(user.get("role") == "admin"))
    return subtitles.search_online_subtitles(target, lang=body.lang)


@router.post("/api/files/subtitles/download")
def files_subtitles_download(
    body: SubtitleDownloadRequest,
    user: Dict[str, Any] = Depends(require_permission("files")),
) -> Dict[str, Any]:
    scope, root = _user_files_access(user)
    target = resolve_download_path(body.path, scope=scope, custom_root=root, is_admin=(user.get("role") == "admin"))
    return subtitles.download_online_subtitle(
        target, body.download_url, lang_tag=body.lang_tag, file_mode=0o644
    )


