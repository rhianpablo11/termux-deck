import os
import threading
import time
import uuid
from pathlib import Path
from typing import Any, Dict, List, Optional

from fastapi import HTTPException

from . import storage_tools
from .config import DECK_DIR, load_json, load_media_settings, save_json_atomic

PUBLIC_STATE_FILE = (DECK_DIR / "dup_scan_state.json").resolve()
VAULT_STATE_FILE = (DECK_DIR / "vault" / ".cache" / "dup_scan_state.json").resolve()

_LOCKS = {"public": threading.Lock(), "vault": threading.Lock()}
_LOADED = {"public": False, "vault": False}
_STATES: Dict[str, Optional[Dict[str, Any]]] = {"public": None, "vault": None}
_CANCEL_EVENTS: Dict[str, threading.Event] = {
    "public": threading.Event(),
    "vault": threading.Event(),
}
_THREADS: Dict[str, Optional[threading.Thread]] = {"public": None, "vault": None}


def _key(is_vault: bool) -> str:
    return "vault" if is_vault else "public"


def _file(is_vault: bool) -> Path:
    return VAULT_STATE_FILE if is_vault else PUBLIC_STATE_FILE


def _empty_state() -> Dict[str, Any]:
    return {
        "id": None,
        "status": "idle",
        "owner": None,
        "scope_label": "",
        "target_path": None,
        "vault_subpath": None,
        "recursive": True,
        "detect_clips": True,
        "sensitivity": "balanced",
        "phase": "",
        "current_file": "",
        "processed": 0,
        "total": 0,
        "percent": 0,
        "cache_hits": 0,
        "computed": 0,
        "groups_found": 0,
        "clip_groups_found": 0,
        "started_at": None,
        "updated_at": None,
        "finished_at": None,
        "eta_seconds": None,
        "error": None,
        "result": None,
    }


def _load_unlocked(is_vault: bool) -> Dict[str, Any]:
    k = _key(is_vault)
    if _LOADED[k] and _STATES[k] is not None:
        return _STATES[k]  # type: ignore[return-value]
    raw = load_json(_file(is_vault), None)
    st = raw if isinstance(raw, dict) and raw.get("status") else _empty_state()
    if st.get("status") == "running":
        st["status"] = "interrupted"
        st["finished_at"] = int(time.time())
        st["updated_at"] = int(time.time())
        _STATES[k] = st
        _LOADED[k] = True
        _save_unlocked(is_vault)
        return st
    _STATES[k] = st
    _LOADED[k] = True
    return st


def _save_unlocked(is_vault: bool) -> None:
    k = _key(is_vault)
    st = _STATES[k] or _empty_state()
    path = _file(is_vault)
    path.parent.mkdir(parents=True, exist_ok=True)
    save_json_atomic(path, st, mode=0o600)
    try:
        os.chmod(path, 0o600)
    except OSError:
        pass


def get_scan_status(
    *,
    is_vault: bool = False,
    owner: str = "admin",
    is_admin: bool = True,
    include_result: bool = True,
) -> Dict[str, Any]:
    k = _key(is_vault)
    with _LOCKS[k]:
        st = _load_unlocked(is_vault)
        if not is_admin and not is_vault and st.get("owner") and st.get("owner") != owner:
            return _empty_state()
        out = dict(st)
        if not include_result:
            out["result"] = None
        return out


def start_scan(
    scan_root: Path,
    *,
    is_vault: bool = False,
    vault_subpath: Optional[str] = None,
    owner: str = "admin",
    recursive: bool = True,
    exclude_dirs: Optional[List[str]] = None,
    detect_clips: Optional[bool] = None,
    sensitivity: Optional[str] = None,
    force_refresh: bool = False,
) -> Dict[str, Any]:
    cfg = load_media_settings()
    if not bool(cfg.get("dup_bg_scan_enabled", True)):
        raise HTTPException(
            status_code=403,
            detail="Varredura visual em segundo plano está desativada nas Configurações Avançadas.",
        )
    eff_clips = bool(cfg.get("dup_detect_clips", True)) if detect_clips is None else bool(detect_clips)
    eff_sens = str(sensitivity or cfg.get("dup_visual_sensitivity") or "balanced").lower()
    if eff_sens not in ("strict", "balanced", "broad"):
        eff_sens = "balanced"

    k = _key(is_vault)
    lock = _LOCKS[k]
    with lock:
        cur = _load_unlocked(is_vault)
        th = _THREADS.get(k)
        if cur.get("status") == "running" and th is not None and th.is_alive():
            raise HTTPException(status_code=409, detail="Já existe uma varredura visual em andamento.")

        scan_id = uuid.uuid4().hex[:12]
        now = int(time.time())
        clean_sub = (vault_subpath or "").strip().strip("/")
        if is_vault:
            scope_label = f"Cofre / {clean_sub}" if clean_sub else "Cofre (completo)"
        else:
            scope_label = str(scan_root.resolve())

        st: Dict[str, Any] = {
            "id": scan_id,
            "status": "running",
            "owner": owner,
            "scope_label": scope_label,
            "target_path": None if is_vault else str(scan_root.resolve()),
            "vault_subpath": clean_sub if is_vault else None,
            "recursive": bool(recursive),
            "detect_clips": eff_clips,
            "sensitivity": eff_sens,
            "phase": "Iniciando varredura...",
            "current_file": "",
            "processed": 0,
            "total": 0,
            "percent": 0,
            "cache_hits": 0,
            "computed": 0,
            "groups_found": 0,
            "clip_groups_found": 0,
            "started_at": now,
            "updated_at": now,
            "finished_at": None,
            "eta_seconds": None,
            "error": None,
            "result": None,
        }
        _STATES[k] = st
        _LOADED[k] = True
        _save_unlocked(is_vault)
        _CANCEL_EVENTS[k].clear()

        def _worker() -> None:
            t_start = time.monotonic()
            last_save = t_start

            def _progress_cb(info: Dict[str, Any]) -> None:
                nonlocal last_save
                now_m = time.monotonic()
                proc = int(info.get("processed") or 0)
                tot = int(info.get("total") or 0)
                pct = min(99, round((proc / tot) * 100)) if tot > 0 else 0
                eta: Optional[int] = None
                if proc >= 2 and tot > proc:
                    elapsed = max(0.1, now_m - t_start)
                    rate = proc / elapsed
                    if rate > 0:
                        eta = int(round((tot - proc) / rate))
                with lock:
                    if (_STATES[k] or {}).get("id") != scan_id:
                        return
                    cur_st = _STATES[k]
                    assert cur_st is not None
                    cur_st["phase"] = str(info.get("phase") or cur_st["phase"])
                    cur_st["current_file"] = str(info.get("current_file") or "")[:120]
                    cur_st["processed"] = proc
                    cur_st["total"] = tot
                    cur_st["percent"] = pct
                    cur_st["cache_hits"] = int(info.get("cache_hits") or 0)
                    cur_st["computed"] = int(info.get("computed") or 0)
                    cur_st["eta_seconds"] = eta
                    cur_st["updated_at"] = int(time.time())
                    if (now_m - last_save) >= 1.2:
                        _save_unlocked(is_vault)
                        last_save = now_m

            def _cancel_check() -> bool:
                return _CANCEL_EVENTS[k].is_set()

            try:
                result = storage_tools.find_duplicates(
                    scan_root.resolve(),
                    vault_unlocked=is_vault,
                    include_visual=True,
                    vault_only=is_vault,
                    vault_scan_root=scan_root.resolve() if is_vault else None,
                    recursive=recursive,
                    exclude_dirs=exclude_dirs,
                    force_refresh=force_refresh,
                    detect_clips=eff_clips,
                    sensitivity=eff_sens,
                    deep_visual=True,
                    progress_cb=_progress_cb,
                    cancel_check=_cancel_check,
                )
                cancelled = _cancel_check()
                vis_all = (result.get("vault_visual_groups") or []) if is_vault else (result.get("visual_groups") or [])
                ex_all = (result.get("vault_groups") or []) if is_vault else (result.get("groups") or [])
                clips_n = sum(1 for g in vis_all if g.get("match_subtype") == "clip_match")
                with lock:
                    if (_STATES[k] or {}).get("id") != scan_id:
                        return
                    cur_st = _STATES[k]
                    assert cur_st is not None
                    cur_st["status"] = "cancelled" if cancelled else "completed"
                    cur_st["phase"] = "Cancelado" if cancelled else "Concluído"
                    cur_st["current_file"] = ""
                    cur_st["percent"] = cur_st["percent"] if cancelled else 100
                    cur_st["eta_seconds"] = 0
                    cur_st["cache_hits"] = int(result.get("cache_hits") or 0)
                    cur_st["computed"] = int(result.get("cache_computed") or 0)
                    cur_st["groups_found"] = len(ex_all) + len(vis_all)
                    cur_st["clip_groups_found"] = clips_n
                    cur_st["finished_at"] = int(time.time())
                    cur_st["updated_at"] = int(time.time())
                    cur_st["result"] = None if cancelled else result
                    _save_unlocked(is_vault)
            except Exception as exc:
                with lock:
                    if (_STATES[k] or {}).get("id") != scan_id:
                        return
                    cur_st = _STATES[k]
                    assert cur_st is not None
                    cur_st["status"] = "failed"
                    cur_st["phase"] = "Erro"
                    cur_st["error"] = str(exc)[:240]
                    cur_st["finished_at"] = int(time.time())
                    cur_st["updated_at"] = int(time.time())
                    _save_unlocked(is_vault)
            finally:
                with lock:
                    _THREADS[k] = None

        t = threading.Thread(target=_worker, daemon=True, name=f"dup-bg-scan-{k}")
        _THREADS[k] = t
        t.start()
        return dict(st)


def cancel_scan(
    *,
    is_vault: bool = False,
    owner: str = "admin",
    is_admin: bool = True,
) -> Dict[str, Any]:
    k = _key(is_vault)
    with _LOCKS[k]:
        st = _load_unlocked(is_vault)
        if not is_admin and not is_vault and st.get("owner") and st.get("owner") != owner:
            raise HTTPException(status_code=403, detail="Sem permissão.")
        if st.get("status") == "running":
            _CANCEL_EVENTS[k].set()
            st["phase"] = "Cancelando..."
            st["updated_at"] = int(time.time())
            _save_unlocked(is_vault)
        return dict(st)


def clear_scan(
    *,
    is_vault: bool = False,
    owner: str = "admin",
    is_admin: bool = True,
) -> Dict[str, Any]:
    k = _key(is_vault)
    with _LOCKS[k]:
        st = _load_unlocked(is_vault)
        if not is_admin and not is_vault and st.get("owner") and st.get("owner") != owner:
            raise HTTPException(status_code=403, detail="Sem permissão.")
        if st.get("status") == "running":
            raise HTTPException(status_code=409, detail="Cancele a varredura em andamento antes de limpar.")
        empty = _empty_state()
        _STATES[k] = empty
        _save_unlocked(is_vault)
        return dict(empty)
