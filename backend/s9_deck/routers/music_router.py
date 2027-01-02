"""Rotas da aba dedicada Música e integração Sua Música."""

from __future__ import annotations

import os
import re
import urllib.parse
from pathlib import Path
from typing import Any, Dict, List, Optional

from fastapi import APIRouter, Depends, HTTPException, Query

from .. import suamusica
from ..auth import require_permission
from ..file_manager import HOME_DIR, _is_forbidden_for_user, _resolve_path
from ..models import (
    SuaMusicaApplyRequest,
    SuaMusicaBatchStartRequest,
    SuaMusicaSearchRequest,
)
from .deps import _user_files_access

router = APIRouter()

_AUDIO_EXTS = {".mp3", ".flac", ".m4a", ".aac", ".ogg", ".opus", ".wav", ".wma"}
_MAX_LIBRARY_TRACKS = 1000
_MAX_SCAN_DEPTH = 4
_NAT_SPLIT_RE = re.compile(r"(\d+)")


def _nat_key(name: str):
    return [int(p) if p.isdigit() else p.lower() for p in _NAT_SPLIT_RE.split(name)]


def _dir_has_audio(root: Path, *, max_depth: int = 3, is_admin: bool = False) -> bool:
    def _walk(cur: Path, depth: int) -> bool:
        if depth > max_depth or _is_forbidden_for_user(cur, is_admin=is_admin):
            return False
        try:
            entries = list(os.scandir(cur))
        except OSError:
            return False
        subdirs: List[Path] = []
        for entry in entries:
            if entry.name.startswith("."):
                continue
            p = Path(entry.path)
            if _is_forbidden_for_user(p, is_admin=is_admin):
                continue
            try:
                if entry.is_file(follow_symlinks=False) and p.suffix.lower() in _AUDIO_EXTS:
                    return True
                if entry.is_dir(follow_symlinks=False):
                    subdirs.append(p)
            except OSError:
                continue
        for sd in subdirs:
            if _walk(sd, depth + 1):
                return True
        return False

    return _walk(root, 0)


def _pick_default_music_root(scope: str, custom_root: Optional[str], is_admin: bool) -> Path:
    if scope == "custom" and custom_root:
        return _resolve_path(custom_root, scope=scope, custom_root=custom_root, is_admin=is_admin)
    first_valid: Optional[Path] = None
    for rel in ("Downloads/media/musicas", "Downloads/media", "Downloads"):
        cand = HOME_DIR / rel
        if cand.is_dir():
            try:
                resolved = _resolve_path(str(cand), scope=scope, custom_root=custom_root, is_admin=is_admin)
            except HTTPException:
                continue
            if first_valid is None:
                first_valid = resolved
            if _dir_has_audio(resolved, max_depth=3, is_admin=is_admin):
                return resolved
    if first_valid is not None:
        return first_valid
    return _resolve_path(None, scope=scope, custom_root=custom_root, is_admin=is_admin)


@router.get("/api/music/library")
def api_music_library(
    path: Optional[str] = Query(default=None),
    user: Dict[str, Any] = Depends(require_permission("music", "files")),
) -> Dict[str, Any]:
    scope, custom_root = _user_files_access(user)
    is_adm = user.get("role") == "admin"
    root = (
        _resolve_path(path, scope=scope, custom_root=custom_root, is_admin=is_adm)
        if path and path.strip()
        else _pick_default_music_root(scope, custom_root, is_adm)
    )
    if not root.is_dir():
        raise HTTPException(status_code=404, detail="Pasta de músicas não encontrada.")

    tracks: List[Dict[str, Any]] = []
    albums_map: Dict[str, Dict[str, Any]] = {}

    def _walk(cur: Path, depth: int) -> None:
        if depth > _MAX_SCAN_DEPTH or len(tracks) >= _MAX_LIBRARY_TRACKS:
            return
        if _is_forbidden_for_user(cur, is_admin=is_adm):
            return
        try:
            items = sorted(os.scandir(cur), key=lambda e: _nat_key(e.name))
        except OSError:
            return
        subdirs: List[Path] = []
        for entry in items:
            if entry.name.startswith("."):
                continue
            p = Path(entry.path)
            if _is_forbidden_for_user(p, is_admin=is_adm):
                continue
            try:
                if entry.is_dir(follow_symlinks=False):
                    subdirs.append(p)
                    continue
                if not entry.is_file(follow_symlinks=False):
                    continue
            except OSError:
                continue
            if p.suffix.lower() not in _AUDIO_EXTS:
                continue
            try:
                st = entry.stat(follow_symlinks=False)
            except OSError:
                continue
            sig = f"{int(st.st_mtime)}_{int(st.st_size)}"
            enc_p = urllib.parse.quote(str(p), safe="")
            album_name = cur.name if cur != root else "Raiz"
            t = {
                "path": str(p),
                "name": p.name,
                "parent": str(cur),
                "album_folder": album_name,
                "size": int(st.st_size),
                "modified": int(st.st_mtime),
                "inline_url": f"/api/files/download?path={enc_p}&inline=true",
                "download_url": f"/api/files/download?path={enc_p}",
                "cover_url": f"/api/files/audio-cover?path={enc_p}&m={sig}",
                "meta_url": f"/api/files/audio-meta?path={enc_p}",
            }
            tracks.append(t)
            alb_key = str(cur)
            if alb_key not in albums_map:
                albums_map[alb_key] = {
                    "name": album_name,
                    "path": alb_key,
                    "track_count": 0,
                    "cover_url": t["cover_url"],
                }
            albums_map[alb_key]["track_count"] += 1
            if len(tracks) >= _MAX_LIBRARY_TRACKS:
                return
        for sd in subdirs:
            _walk(sd, depth + 1)
            if len(tracks) >= _MAX_LIBRARY_TRACKS:
                return

    _walk(root, 0)
    albums = sorted(albums_map.values(), key=lambda a: _nat_key(a["name"]))
    return {
        "root": str(root),
        "track_count": len(tracks),
        "truncated": len(tracks) >= _MAX_LIBRARY_TRACKS,
        "albums": albums,
        "tracks": tracks,
    }


@router.post("/api/music/suamusica/search")
def api_music_suamusica_search(
    body: SuaMusicaSearchRequest,
    _user: Dict[str, Any] = Depends(require_permission("music", "files")),
) -> Dict[str, Any]:
    return {"items": suamusica.search_suamusica(body.query, limit=body.limit)}


@router.post("/api/music/suamusica/apply")
def api_music_suamusica_apply(
    body: SuaMusicaApplyRequest,
    user: Dict[str, Any] = Depends(require_permission("music", "files")),
) -> Dict[str, Any]:
    scope, custom_root = _user_files_access(user)
    is_adm = user.get("role") == "admin"
    target = _resolve_path(body.path, scope=scope, custom_root=custom_root, is_admin=is_adm)
    if not target.is_file():
        raise HTTPException(status_code=404, detail="Arquivo de áudio não encontrado.")
    if body.apply_folder:
        return suamusica.apply_suamusica_to_folder(
            target.parent,
            artist=body.artist,
            album=body.album,
            genre=body.genre,
            cover_url=body.cover_url,
            album_url=body.album_url,
            save_folder_cover=body.save_folder_cover,
            write_id3=body.write_id3,
        )
    return suamusica.apply_suamusica_metadata(
        target,
        title=body.title,
        artist=body.artist,
        album=body.album,
        genre=body.genre,
        cover_url=body.cover_url,
        album_url=body.album_url,
        save_folder_cover=body.save_folder_cover,
        write_id3=body.write_id3,
    )


@router.get("/api/music/suamusica/batch")
def api_music_suamusica_batch_status(
    _user: Dict[str, Any] = Depends(require_permission("advanced_settings", "music")),
) -> Dict[str, Any]:
    return suamusica.batch_manager.get_status()


@router.post("/api/music/suamusica/batch")
def api_music_suamusica_batch_start(
    body: SuaMusicaBatchStartRequest,
    user: Dict[str, Any] = Depends(require_permission("advanced_settings", "music")),
) -> Dict[str, Any]:
    scope, custom_root = _user_files_access(user)
    is_adm = user.get("role") == "admin"
    root = _resolve_path(body.path, scope=scope, custom_root=custom_root, is_admin=is_adm)
    return suamusica.batch_manager.start(
        root,
        recursive=body.recursive,
        save_folder_cover=body.save_folder_cover,
        write_id3=body.write_id3,
        overwrite_existing=body.overwrite_existing,
        is_admin=is_adm,
    )


@router.post("/api/music/suamusica/batch/cancel")
def api_music_suamusica_batch_cancel(
    _user: Dict[str, Any] = Depends(require_permission("advanced_settings", "music")),
) -> Dict[str, Any]:
    return suamusica.batch_manager.cancel()
