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

# --- Downloader / MeTube / Scraper ---

@router.get("/api/downloader/status")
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


@router.post("/api/downloader/probe", dependencies=[Depends(require_permission("downloader"))])
def downloader_probe(body: DownloadProbeRequest) -> Dict[str, Any]:
    return probe_url(body.url, allow_playlist=body.allow_playlist)


@router.post("/api/downloader/probe-images", dependencies=[Depends(require_permission("downloader"))])
def downloader_probe_images(body: DownloadImageProbeRequest) -> Dict[str, Any]:
    return probe_site_images(body.url)


@router.get("/api/downloader/image-preview", dependencies=[Depends(require_permission("downloader"))])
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


@router.post("/api/downloader/images-batch")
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


@router.post("/api/downloader/suamusica-import-zip")
async def downloader_suamusica_import_zip(
    request: Request,
    filename: str = Query(default="album.zip", max_length=255),
    title: str = Query(default="", max_length=200),
    artist: str = Query(default="", max_length=200),
    album: str = Query(default="", max_length=200),
    genre: str = Query(default="", max_length=100),
    cover_url: str = Query(default="", max_length=1000),
    destination: str = Query(default="", max_length=1000),
    vault_mode: str = Query(default="none", max_length=32),
    vault_subpath: str = Query(default="", max_length=1000),
    vault_auto_encrypt: bool = Query(default=False),
    user: Dict[str, Any] = Depends(require_permission("downloader")),
) -> Dict[str, Any]:
    import tempfile

    fname = filename or "album.zip"
    if not fname.lower().endswith(".zip"):
        raise HTTPException(status_code=400, detail="Envie um arquivo .zip do álbum.")

    vm = (vault_mode or "none").strip().lower()
    if vm not in ("none", "open", "encrypted"):
        raise HTTPException(status_code=400, detail="Modo do Cofre inválido.")
    if vm != "open" and vault_auto_encrypt:
        raise HTTPException(
            status_code=400,
            detail="A transferência automática para AES-256 só está disponível ao importar no Cofre (Opção A).",
        )

    vault_key: Optional[bytes] = None
    resolved_dest: Optional[str] = None
    if vm in ("open", "encrypted"):
        if not has_permission(user, "vault"):
            raise HTTPException(status_code=403, detail="Você não tem permissão para acessar o Cofre.")
        vault_key = vault.require_unlocked_key(user["username"], _vault_sid(request))
    else:
        if destination and destination.strip():
            try:
                cand = Path(destination.strip()).expanduser().resolve()
                vdir = vault.VAULT_DIR.resolve()
                if cand == vdir or vdir in cand.parents:
                    raise HTTPException(
                        status_code=403,
                        detail="Para salvar no Cofre, selecione a opção Cofre.",
                    )
            except HTTPException:
                raise
            except OSError:
                pass
        scope, root = _user_files_access(user)
        resolved_dest = str(
            _resolve_path(
                destination or None,
                scope=scope,
                custom_root=root,
                is_admin=(user.get("role") == "admin"),
            )
        )

    max_zip_bytes = 1024 * 1024 * 1024  # 1 GB
    tmp_fd, tmp_name = tempfile.mkstemp(prefix="s9_sm_", suffix=".zip")
    tmp_path = Path(tmp_name)
    total_written = 0
    try:
        with os.fdopen(tmp_fd, "wb") as out_fh:
            async for chunk in request.stream():
                if not chunk:
                    continue
                total_written += len(chunk)
                if total_written > max_zip_bytes:
                    raise HTTPException(status_code=413, detail="Arquivo .ZIP excede o limite de 1 GB.")
                out_fh.write(chunk)
        if total_written == 0:
            raise HTTPException(status_code=400, detail="Arquivo .ZIP vazio.")
        return download_manager.create_suamusica_zip_job(
            zip_path=tmp_path,
            original_filename=fname,
            title=title,
            artist=artist,
            album=album,
            genre=genre,
            cover_url=cover_url,
            destination=resolved_dest,
            vault_mode=vm,
            vault_subpath=vault_subpath,
            vault_auto_encrypt=vault_auto_encrypt,
            vault_key=vault_key,
        )
    except Exception:
        if tmp_path.exists():
            try:
                tmp_path.unlink()
            except OSError:
                pass
        raise


@router.get("/api/downloader/jobs")
def downloader_list_jobs(
    request: Request,
    user: Dict[str, Any] = Depends(require_permission("downloader")),
) -> List[Dict[str, Any]]:
    return download_manager.list_jobs(include_vault=_user_vault_unlocked(request, user))


@router.post("/api/downloader/jobs")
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


@router.post("/api/downloader/jobs/{job_id}/cancel")
def downloader_cancel_job(
    job_id: str,
    request: Request,
    user: Dict[str, Any] = Depends(require_permission("downloader")),
) -> Dict[str, Any]:
    if download_manager.is_job_in_vault(job_id) and not _user_vault_unlocked(request, user):
        raise HTTPException(status_code=404, detail="Download não encontrado.")
    return download_manager.cancel_job(job_id)


@router.delete("/api/downloader/jobs/{job_id}")
def downloader_delete_job(
    job_id: str,
    request: Request,
    user: Dict[str, Any] = Depends(require_permission("downloader")),
) -> Dict[str, Any]:
    if download_manager.is_job_in_vault(job_id) and not _user_vault_unlocked(request, user):
        raise HTTPException(status_code=404, detail="Download não encontrado.")
    return download_manager.delete_job(job_id)


@router.delete("/api/downloader/jobs")
def downloader_clear_history(
    request: Request,
    user: Dict[str, Any] = Depends(require_permission("downloader")),
) -> Dict[str, Any]:
    return download_manager.clear_history(include_vault=_user_vault_unlocked(request, user))


@router.post("/api/downloader/update-engine", dependencies=[Depends(require_permission("downloader"))])
def downloader_update_engine() -> Dict[str, Any]:
    return update_yt_dlp()


@router.post("/api/downloader/verify-integrity")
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


@router.post("/api/downloader/jobs/{job_id}/redownload")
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


@router.get("/api/torrents")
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


@router.post("/api/torrents/add")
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


@router.post("/api/torrents/upload")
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


@router.post("/api/torrents/{torrent_id}/action")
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


@router.post("/api/torrents/limits", dependencies=[Depends(require_permission("torrents"))])
def api_torrents_limits(body: TorrentLimitsRequest) -> Dict[str, Any]:
    return torrents.update_limits(body.dict())


@router.get("/api/torrents/security", dependencies=[Depends(require_admin)])
def api_torrents_security() -> Dict[str, Any]:
    return torrents.get_security_status()


@router.post("/api/torrents/security", dependencies=[Depends(require_admin)])
def api_torrents_configure_security(body: TorrentSecurityRequest) -> Dict[str, Any]:
    return torrents.configure_security(
        auth_required=body.auth_required,
        username=body.username,
        password=body.password,
        local_only=body.local_only,
    )


