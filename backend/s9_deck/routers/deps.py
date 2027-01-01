"""Dependências e helpers compartilhados entre os APIRouters."""

from __future__ import annotations

import hashlib
import logging
import secrets
import threading
import time
from typing import Any, Dict, List, Optional, Tuple

from fastapi import HTTPException, Request, Response
from fastapi.responses import FileResponse

from .. import vault
from ..auth import COOKIE_NAME, SESSION_TTL_SECONDS, has_permission
from ..config import DECK_DIR

logger = logging.getLogger("s9_deck")


class FastFileResponse(FileResponse):
    """FileResponse com buffer de 512 KB (8x maior que o padrão 64 KB do Starlette)."""

    chunk_size = 512 * 1024


def _set_session_cookie(response: Response, token: str) -> None:
    response.set_cookie(
        key=COOKIE_NAME,
        value=token,
        max_age=SESSION_TTL_SECONDS,
        httponly=True,
        samesite="lax",
        secure=False,
    )


def _req_host(request: Request) -> str:
    return request.headers.get("x-forwarded-host") or request.headers.get("host") or "localhost"


def _user_files_access(user: Dict[str, Any]) -> Tuple[str, Optional[str]]:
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


def _passive_vault_context(request: Request, user: Dict[str, Any]) -> Tuple[bool, Optional[bytes]]:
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
