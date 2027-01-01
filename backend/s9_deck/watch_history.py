"""Histórico de reprodução ("Continuar assistindo" & marca de "Visto").

- Por usuário, sincronizado entre dispositivos.
- Sem contador de vezes assistidas (apenas posição, duração, percentual e visto).
- Armazenamento totalmente isolado para o Cofre Opção A (vault/.cache/watch_history.json, chmod 600).
"""

from __future__ import annotations

import logging
import os
import threading
import time
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional, Tuple

from .config import DECK_DIR, load_json, save_json_atomic
from .vault import VAULT_DIR

logger = logging.getLogger(__name__)

PUBLIC_HISTORY_FILE = (DECK_DIR / "watch_history.json").resolve()
VAULT_HISTORY_FILE = (VAULT_DIR / ".cache" / "watch_history.json").resolve()

_MAX_ITEMS_PER_USER = 500
_WATCHED_THRESHOLD = 0.90
_MIN_RESUME_SECONDS = 5.0
_END_MARGIN_SECONDS = 20.0
_END_MARGIN_MIN_DURATION = 120.0

_LOCK = threading.RLock()
_CACHE: Dict[str, Tuple[float, Dict[str, Any]]] = {}


def _history_file(is_vault: bool) -> Path:
    return VAULT_HISTORY_FILE if is_vault else PUBLIC_HISTORY_FILE


def _norm_key(path_str: str, is_vault: bool) -> str:
    raw = str(path_str or "").strip()
    if is_vault:
        return raw.replace("\\", "/").strip("/")
    if not raw:
        return ""
    try:
        return str(Path(raw).expanduser().resolve())
    except OSError:
        return raw


def _parent_for_key(key: str, is_vault: bool) -> str:
    if is_vault:
        p = str(Path(key).parent).replace("\\", "/")
        return "" if p in (".", "/", "") else p.strip("/")
    return str(Path(key).parent)


def _load_store_unlocked(is_vault: bool) -> Dict[str, Any]:
    fp = _history_file(is_vault)
    fp_key = str(fp)
    try:
        st = fp.stat()
        mtime = st.st_mtime
    except OSError:
        _CACHE.pop(fp_key, None)
        return {"version": 1, "users": {}}

    cached = _CACHE.get(fp_key)
    if cached and cached[0] == mtime:
        return cached[1]

    data = load_json(fp, None)
    if not isinstance(data, dict) or not isinstance(data.get("users"), dict):
        data = {"version": 1, "users": {}}
    _CACHE[fp_key] = (mtime, data)
    return data


def _save_store_unlocked(data: Dict[str, Any], is_vault: bool) -> None:
    fp = _history_file(is_vault)
    fp.parent.mkdir(parents=True, exist_ok=True)
    try:
        os.chmod(fp.parent, 0o700)
    except OSError:
        pass
    save_json_atomic(fp, data, mode=0o600)
    try:
        mtime = fp.stat().st_mtime
        _CACHE[str(fp)] = (mtime, data)
    except OSError:
        _CACHE.pop(str(fp), None)


def _prune_user_items_unlocked(user_map: Dict[str, Dict[str, Any]]) -> None:
    if len(user_map) <= _MAX_ITEMS_PER_USER:
        return
    ordered = sorted(
        user_map.items(),
        key=lambda kv: int(kv[1].get("updated_at") or 0),
        reverse=True,
    )
    keep = dict(ordered[:_MAX_ITEMS_PER_USER])
    user_map.clear()
    user_map.update(keep)


def update_progress(
    username: str,
    path_key: str,
    *,
    position: float = 0.0,
    duration: float = 0.0,
    watched: Optional[bool] = None,
    is_vault: bool = False,
) -> Dict[str, Any]:
    uname = (username or "").strip().lower()
    key = _norm_key(path_key, is_vault)
    if not uname or not key:
        raise ValueError("Usuário ou caminho inválido para salvar progresso.")

    with _LOCK:
        store = _load_store_unlocked(is_vault)
        users = store.setdefault("users", {})
        user_map: Dict[str, Dict[str, Any]] = users.setdefault(uname, {})
        prev = user_map.get(key) or {}

        dur = max(0.0, float(duration or 0.0))
        if dur <= 0.0:
            dur = max(0.0, float(prev.get("duration") or 0.0))

        pos = max(0.0, float(position or 0.0))
        if watched is True:
            is_watched = True
            pos = 0.0
            pct = 100.0
        elif watched is False:
            is_watched = False
            pos = 0.0
            pct = 0.0
        else:
            if dur > 0.0 and pos > dur:
                pos = dur
            pct = round(min(100.0, (pos / dur) * 100.0), 1) if dur > 0.0 else 0.0
            is_watched = dur > 0.0 and (
                (pos / dur) >= _WATCHED_THRESHOLD
                or (dur >= _END_MARGIN_MIN_DURATION and (dur - pos) <= _END_MARGIN_SECONDS)
            )
            if is_watched:
                pos = 0.0
                pct = 100.0

        entry: Dict[str, Any] = {
            "path": key,
            "name": Path(key).name,
            "parent": _parent_for_key(key, is_vault),
            "position": round(pos, 2),
            "duration": round(dur, 2),
            "percent": pct,
            "watched": is_watched,
            "updated_at": int(time.time()),
        }
        user_map[key] = entry
        _prune_user_items_unlocked(user_map)
        _save_store_unlocked(store, is_vault)
        return dict(entry)


def delete_progress(
    username: str,
    path_key: Optional[str] = None,
    *,
    is_vault: bool = False,
) -> Dict[str, Any]:
    uname = (username or "").strip().lower()
    if not uname:
        return {"ok": True, "removed": 0}

    with _LOCK:
        store = _load_store_unlocked(is_vault)
        users = store.get("users") or {}
        user_map = users.get(uname)
        if not isinstance(user_map, dict) or not user_map:
            return {"ok": True, "removed": 0}

        if path_key is not None and str(path_key).strip():
            key = _norm_key(path_key, is_vault)
            removed = 1 if user_map.pop(key, None) is not None else 0
            if removed:
                _save_store_unlocked(store, is_vault)
            return {"ok": True, "removed": removed}

        removed = len(user_map)
        users.pop(uname, None)
        _save_store_unlocked(store, is_vault)
        return {"ok": True, "removed": removed}


def get_user_map(username: str, *, is_vault: bool = False) -> Dict[str, Dict[str, Any]]:
    uname = (username or "").strip().lower()
    if not uname:
        return {}
    with _LOCK:
        store = _load_store_unlocked(is_vault)
        raw = (store.get("users") or {}).get(uname)
        if not isinstance(raw, dict):
            return {}
        return raw


def annotate_entries(
    entries: List[Dict[str, Any]],
    username: str,
    *,
    is_vault: bool = False,
) -> List[Dict[str, Any]]:
    user_map = get_user_map(username, is_vault=is_vault)
    if not user_map:
        return entries
    for entry in entries:
        if entry.get("is_dir") or not entry.get("is_video"):
            continue
        key = _norm_key(str(entry.get("path") or ""), is_vault)
        rec = user_map.get(key)
        if not rec:
            continue
        entry["watch_position"] = float(rec.get("position") or 0.0)
        entry["watch_percent"] = float(rec.get("percent") or 0.0)
        entry["watched"] = bool(rec.get("watched"))
    return entries


def list_continue_watching(
    username: str,
    *,
    is_vault: bool = False,
    limit: int = 12,
    path_validator: Optional[Callable[[str], Optional[Path]]] = None,
) -> List[Dict[str, Any]]:
    user_map = get_user_map(username, is_vault=is_vault)
    if not user_map:
        return []

    candidates = [
        item
        for item in user_map.values()
        if isinstance(item, dict)
        and not item.get("watched")
        and float(item.get("position") or 0.0) >= _MIN_RESUME_SECONDS
        and float(item.get("percent") or 0.0) < (_WATCHED_THRESHOLD * 100.0)
    ]
    candidates.sort(key=lambda x: int(x.get("updated_at") or 0), reverse=True)

    results: List[Dict[str, Any]] = []
    cap = max(1, min(50, int(limit)))
    for rec in candidates:
        key = str(rec.get("path") or "")
        if not key:
            continue
        size: Optional[int] = None
        modified: Optional[int] = None
        if path_validator is not None:
            try:
                resolved = path_validator(key)
            except Exception as exc:
                logger.debug("watch_history validator error for %s: %s", key, exc)
                resolved = None
            if resolved is None or not resolved.is_file():
                continue
            try:
                st = resolved.stat()
                size = int(st.st_size)
                modified = int(st.st_mtime)
            except OSError:
                continue
        item = {
            "path": key,
            "name": str(rec.get("name") or Path(key).name),
            "parent": str(rec.get("parent") or _parent_for_key(key, is_vault)),
            "position": float(rec.get("position") or 0.0),
            "duration": float(rec.get("duration") or 0.0),
            "percent": float(rec.get("percent") or 0.0),
            "watched": False,
            "updated_at": int(rec.get("updated_at") or 0),
        }
        if size is not None:
            item["size"] = size
        if modified is not None:
            item["modified"] = modified
        results.append(item)
        if len(results) >= cap:
            break
    return results
