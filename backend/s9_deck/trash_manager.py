import logging
logger = logging.getLogger(__name__)
import errno
import os
import shutil
import threading
import time
import uuid
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

from fastapi import HTTPException

from .config import DECK_DIR, load_json, load_media_settings, save_json_atomic

PUBLIC_TRASH_DIR = (DECK_DIR / "trash").resolve()
VAULT_TRASH_DIR = (DECK_DIR / "vault" / ".trash").resolve()

_LOCKS = {"public": threading.Lock(), "vault": threading.Lock()}
_PURGE_STARTED = False
_PURGE_START_LOCK = threading.Lock()
_PURGE_INTERVAL_SEC = 6 * 3600


def _key(is_vault: bool) -> str:
    return "vault" if is_vault else "public"


def _root_dir(is_vault: bool) -> Path:
    return VAULT_TRASH_DIR if is_vault else PUBLIC_TRASH_DIR


def _items_dir(is_vault: bool) -> Path:
    return _root_dir(is_vault) / "items"


def _index_file(is_vault: bool) -> Path:
    return _root_dir(is_vault) / "index.json"


def _ensure_dirs(is_vault: bool) -> None:
    rd = _root_dir(is_vault)
    it = _items_dir(is_vault)
    rd.mkdir(parents=True, exist_ok=True)
    it.mkdir(parents=True, exist_ok=True)
    for p in (rd, it):
        try:
            os.chmod(p, 0o700)
        except OSError:
            pass


def _load_index_unlocked(is_vault: bool) -> List[Dict[str, Any]]:
    raw = load_json(_index_file(is_vault), [])
    if not isinstance(raw, list):
        return []
    return [x for x in raw if isinstance(x, dict) and x.get("id")]


def _save_index_unlocked(is_vault: bool, items: List[Dict[str, Any]]) -> None:
    _ensure_dirs(is_vault)
    save_json_atomic(_index_file(is_vault), items, mode=0o600)
    try:
        os.chmod(_index_file(is_vault), 0o600)
    except OSError:
        pass


def _calc_size(path: Path) -> int:
    try:
        if path.is_symlink():
            return 0
        if path.is_file():
            return int(path.stat().st_size)
        total = 0
        for dirpath, _dirnames, filenames in os.walk(path, followlinks=False):
            for fname in filenames:
                fp = os.path.join(dirpath, fname)
                try:
                    if not os.path.islink(fp):
                        total += int(os.lstat(fp).st_size)
                except OSError:
                    continue
        return total
    except OSError:
        return 0


def _remove_fs(path: Path) -> None:
    try:
        if path.is_symlink() or path.is_file():
            path.unlink()
        elif path.is_dir():
            shutil.rmtree(path)
    except FileNotFoundError:
        pass


def _unique_restore_dest(target: Path) -> Path:
    if not target.exists() and not target.is_symlink():
        return target
    parent = target.parent
    is_dir = target.is_dir() and not target.is_symlink()
    if is_dir:
        stem, suffix = target.name, ""
    else:
        stem, suffix = target.stem, target.suffix
    cand = parent / f"{stem} (restaurado){suffix}"
    if not cand.exists() and not cand.is_symlink():
        return cand
    for i in range(2, 10000):
        cand = parent / f"{stem} (restaurado {i}){suffix}"
        if not cand.exists() and not cand.is_symlink():
            return cand
    return parent / f"{stem}_{uuid.uuid4().hex[:6]}{suffix}"


def _retention_days() -> int:
    cfg = load_media_settings()
    try:
        d = int(cfg.get("trash_retention_days", 30))
    except (TypeError, ValueError):
        d = 30
    return max(1, min(365, d))


def is_trash_enabled() -> bool:
    return bool(load_media_settings().get("trash_enabled", True))


def purge_expired(is_vault: bool) -> int:
    """Remove definitivamente itens expirados (ou órfãos) da Lixeira."""
    k = _key(is_vault)
    now = int(time.time())
    removed = 0
    with _LOCKS[k]:
        if not _index_file(is_vault).exists():
            return 0
        items = _load_index_unlocked(is_vault)
        kept: List[Dict[str, Any]] = []
        idir = _items_dir(is_vault)
        for entry in items:
            iid = str(entry.get("id") or "")
            stored = idir / iid
            exp = int(entry.get("expires_at") or 0)
            if (exp > 0 and exp <= now) or not (stored.exists() or stored.is_symlink()):
                if stored.exists() or stored.is_symlink():
                    _remove_fs(stored)
                removed += 1
            else:
                kept.append(entry)
        if removed > 0:
            _save_index_unlocked(is_vault, kept)
    return removed


def _auto_purge_worker() -> None:
    while True:
        try:
            purge_expired(False)
            purge_expired(True)
        except Exception as _exc:
            logger.debug("Ignored exception in %s: %s", __name__, _exc)
        time.sleep(_PURGE_INTERVAL_SEC)


def start_auto_purge_loop() -> None:
    global _PURGE_STARTED
    with _PURGE_START_LOCK:
        if _PURGE_STARTED:
            return
        _PURGE_STARTED = True
        t = threading.Thread(target=_auto_purge_worker, daemon=True, name="trash-auto-purge")
        t.start()


def move_to_trash(
    target: Path,
    *,
    is_vault: bool,
    owner: str = "admin",
    original_path: str,
) -> Dict[str, Any]:
    from .file_manager import _AUDIO_EXTS, _IMAGE_EXTS, _VIDEO_EXTS, guess_media_type

    _ensure_dirs(is_vault)
    if not target.exists() and not target.is_symlink():
        raise HTTPException(status_code=404, detail="Item não encontrado.")
    is_dir = target.is_dir() and not target.is_symlink()
    size = _calc_size(target)
    ext = target.suffix.lower()
    mime = "inode/directory" if is_dir else guess_media_type(target)
    now = int(time.time())
    days = _retention_days()
    expires_at = now + days * 86400
    item_id = uuid.uuid4().hex[:16]
    stored_path = _items_dir(is_vault) / item_id

    try:
        shutil.move(str(target), str(stored_path))
    except OSError as exc:
        if exc.errno == errno.ENOSPC:
            raise HTTPException(
                status_code=507,
                detail="Espaço insuficiente para mover para a Lixeira. Use 'Apagar permanentemente'.",
            )
        raise HTTPException(status_code=500, detail=f"Erro ao mover para a Lixeira: {exc}")
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"Erro ao mover para a Lixeira: {exc}")

    if is_vault:
        if stored_path.is_dir():
            from . import vault

            vault._chmod_tree(stored_path, 0o700, 0o600)
        else:
            try:
                os.chmod(stored_path, 0o600)
            except OSError:
                pass

    orig_parent = str(Path(original_path).parent).replace("\\", "/")
    if orig_parent == ".":
        orig_parent = ""
    entry: Dict[str, Any] = {
        "id": item_id,
        "name": target.name,
        "original_path": original_path,
        "original_dir": orig_parent,
        "is_dir": is_dir,
        "size": size,
        "owner": owner,
        "deleted_at": now,
        "expires_at": expires_at,
        "mime": mime,
        "is_image": (not is_dir) and (ext in _IMAGE_EXTS or mime.startswith("image/")),
        "is_video": (not is_dir) and (ext in _VIDEO_EXTS or mime.startswith("video/")),
        "is_audio": (not is_dir) and (ext in _AUDIO_EXTS or mime.startswith("audio/")),
    }
    k = _key(is_vault)
    with _LOCKS[k]:
        items = _load_index_unlocked(is_vault)
        items.insert(0, entry)
        _save_index_unlocked(is_vault, items)
    return entry


def list_trash(
    *,
    is_vault: bool,
    owner: str = "admin",
    is_admin: bool = True,
) -> Dict[str, Any]:
    purge_expired(is_vault)
    k = _key(is_vault)
    with _LOCKS[k]:
        items = _load_index_unlocked(is_vault)
        visible = [
            it
            for it in items
            if is_admin or is_vault or (it.get("owner") == owner)
        ]
    visible.sort(key=lambda x: int(x.get("deleted_at") or 0), reverse=True)
    total_bytes = sum(int(x.get("size") or 0) for x in visible)
    return {
        "items": visible,
        "count": len(visible),
        "total_bytes": total_bytes,
        "retention_days": _retention_days(),
        "enabled": is_trash_enabled(),
    }


def restore_item(
    item_id: str,
    *,
    is_vault: bool,
    owner: str = "admin",
    is_admin: bool = True,
    scope: str = "full",
    custom_root: Optional[str] = None,
) -> Dict[str, Any]:
    k = _key(is_vault)
    with _LOCKS[k]:
        items = _load_index_unlocked(is_vault)
        entry = next((x for x in items if x.get("id") == item_id), None)
        if not entry:
            raise HTTPException(status_code=404, detail="Item não encontrado na Lixeira.")
        if not is_admin and not is_vault and entry.get("owner") != owner:
            raise HTTPException(status_code=403, detail="Sem permissão para restaurar este item.")
        stored = _items_dir(is_vault) / item_id
        if not (stored.exists() or stored.is_symlink()):
            items = [x for x in items if x.get("id") != item_id]
            _save_index_unlocked(is_vault, items)
            raise HTTPException(status_code=404, detail="Arquivo já foi removido da Lixeira.")

        orig_path_str = str(entry.get("original_path") or entry.get("name") or "")
        if is_vault:
            from . import vault

            target = vault._resolve_open_path(orig_path_str)
        else:
            from .file_manager import _resolve_path

            target = _resolve_path(orig_path_str, scope=scope, custom_root=custom_root)

        target.parent.mkdir(parents=True, exist_ok=True)
        final_dst = _unique_restore_dest(target)
        renamed = final_dst != target
        try:
            shutil.move(str(stored), str(final_dst))
        except OSError as exc:
            raise HTTPException(status_code=500, detail=f"Erro ao restaurar item: {exc}")
        if is_vault:
            from . import vault

            vault._chmod_tree(final_dst, 0o700, 0o600)

        items = [x for x in items if x.get("id") != item_id]
        _save_index_unlocked(is_vault, items)

        disp_path = orig_path_str
        if is_vault:
            from . import vault

            try:
                disp_path = str(final_dst.resolve().relative_to(vault.VAULT_OPEN_DIR)).replace("\\", "/")
            except ValueError:
                disp_path = final_dst.name
        else:
            disp_path = str(final_dst)
        return {
            "ok": True,
            "path": disp_path,
            "name": final_dst.name,
            "renamed": renamed,
        }


def delete_item_permanently(
    item_id: str,
    *,
    is_vault: bool,
    owner: str = "admin",
    is_admin: bool = True,
) -> Dict[str, Any]:
    k = _key(is_vault)
    with _LOCKS[k]:
        items = _load_index_unlocked(is_vault)
        entry = next((x for x in items if x.get("id") == item_id), None)
        if not entry:
            raise HTTPException(status_code=404, detail="Item não encontrado na Lixeira.")
        if not is_admin and not is_vault and entry.get("owner") != owner:
            raise HTTPException(status_code=403, detail="Sem permissão para excluir este item.")
        stored = _items_dir(is_vault) / item_id
        _remove_fs(stored)
        items = [x for x in items if x.get("id") != item_id]
        _save_index_unlocked(is_vault, items)
    return {"ok": True}


def resolve_trash_file(
    item_id: str,
    *,
    is_vault: bool,
    owner: str = "admin",
    is_admin: bool = True,
) -> Tuple[Path, Dict[str, Any]]:
    k = _key(is_vault)
    with _LOCKS[k]:
        items = _load_index_unlocked(is_vault)
        entry = next((x for x in items if x.get("id") == item_id), None)
        if not entry:
            raise HTTPException(status_code=404, detail="Item não encontrado na Lixeira.")
        if not is_admin and not is_vault and entry.get("owner") != owner:
            raise HTTPException(status_code=403, detail="Sem permissão para acessar este item.")
        if entry.get("is_dir"):
            raise HTTPException(status_code=400, detail="Pastas não possuem pré-visualização direta.")
        stored = _items_dir(is_vault) / item_id
        if not stored.is_file():
            raise HTTPException(status_code=404, detail="Arquivo não encontrado na Lixeira.")
        return stored, dict(entry)


def empty_trash(
    *,
    is_vault: bool,
    owner: str = "admin",
    is_admin: bool = True,
) -> Dict[str, Any]:
    k = _key(is_vault)
    removed = 0
    freed = 0
    with _LOCKS[k]:
        items = _load_index_unlocked(is_vault)
        kept: List[Dict[str, Any]] = []
        idir = _items_dir(is_vault)
        for entry in items:
            can_touch = is_admin or is_vault or (entry.get("owner") == owner)
            if can_touch:
                iid = str(entry.get("id") or "")
                _remove_fs(idir / iid)
                removed += 1
                freed += int(entry.get("size") or 0)
            else:
                kept.append(entry)
        _save_index_unlocked(is_vault, kept)
    return {"ok": True, "removed": removed, "freed_bytes": freed}
