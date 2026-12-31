import os
import shutil
import threading
import time
import uuid
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

from fastapi import HTTPException

from . import storage_tools
from .config import DECK_DIR, load_json, load_media_settings, save_json_atomic
from .file_manager import (
    _IMAGE_EXTS,
    _VIDEO_EXTS,
    _is_forbidden,
    _is_inside,
    _is_protected_root,
    _resolve_path,
)

PUBLIC_JOBS_FILE = (DECK_DIR / "move_jobs.json").resolve()
VAULT_JOBS_FILE = (DECK_DIR / "vault" / ".cache" / "move_jobs.json").resolve()

_MAX_JOBS_RETAINED = 20
_VALID_POLICIES = {"review", "rename", "overwrite"}
_VALID_RESOLUTIONS = {"replace", "rename", "keep_dest_delete_src", "ignore", "apply_recommended"}

_PUBLIC_LOCK = threading.Lock()
_VAULT_LOCK = threading.Lock()
_LOADED = {"public": False, "vault": False}
_CACHE: Dict[str, List[Dict[str, Any]]] = {"public": [], "vault": []}
_WORKERS: Dict[str, Optional[threading.Thread]] = {"public": None, "vault": None}


def _store_key(is_vault: bool) -> str:
    return "vault" if is_vault else "public"


def _store_lock(is_vault: bool) -> threading.Lock:
    return _VAULT_LOCK if is_vault else _PUBLIC_LOCK


def _store_path(is_vault: bool) -> Path:
    return VAULT_JOBS_FILE if is_vault else PUBLIC_JOBS_FILE


def _load_jobs_unlocked(is_vault: bool) -> List[Dict[str, Any]]:
    key = _store_key(is_vault)
    if _LOADED[key]:
        return _CACHE[key]
    raw = load_json(_store_path(is_vault), [])
    jobs = raw if isinstance(raw, list) else []
    dirty = False
    now = int(time.time())
    for job in jobs:
        if not isinstance(job, dict):
            continue
        if job.get("status") in ("queued", "running"):
            job["status"] = "interrupted"
            job["finished_at"] = now
            job["updated_at"] = now
            dirty = True
    jobs = [j for j in jobs if isinstance(j, dict)]
    _CACHE[key] = jobs
    _LOADED[key] = True
    if dirty:
        _save_jobs_unlocked(is_vault)
    return jobs


def _pending_conflicts_in_job(job: Dict[str, Any]) -> int:
    return sum(
        1 for c in (job.get("conflicts") or []) if isinstance(c, dict) and c.get("status") == "pending"
    )


def _prune_jobs_unlocked(jobs: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    if len(jobs) <= _MAX_JOBS_RETAINED:
        return jobs
    # Prefer keeping active jobs and jobs with pending conflicts
    indexed = list(enumerate(jobs))
    keep_indices = set()
    for i, j in indexed:
        if j.get("status") in ("queued", "running") or _pending_conflicts_in_job(j) > 0:
            keep_indices.add(i)
    for i, _j in sorted(indexed, key=lambda pair: int(pair[1].get("updated_at") or 0), reverse=True):
        if len(keep_indices) >= _MAX_JOBS_RETAINED:
            break
        keep_indices.add(i)
    return [j for i, j in indexed if i in keep_indices]


def _save_jobs_unlocked(is_vault: bool) -> None:
    key = _store_key(is_vault)
    jobs = _prune_jobs_unlocked(_CACHE[key])
    _CACHE[key] = jobs
    path = _store_path(is_vault)
    path.parent.mkdir(parents=True, exist_ok=True)
    save_json_atomic(path, jobs, mode=0o600)
    try:
        os.chmod(path, 0o600)
    except OSError:
        pass


def _find_existing_collision(
    dest_dir: Path, name: str, case_insensitive: bool
) -> Optional[Tuple[Path, str]]:
    cand = dest_dir / name
    if cand.exists() or cand.is_symlink():
        return cand, "exact_name"
    if case_insensitive:
        target_low = name.lower()
        try:
            with os.scandir(dest_dir) as it:
                for entry in it:
                    if entry.name.lower() == target_low:
                        return Path(entry.path), "case_collision"
        except OSError:
            pass
    return None


def _unique_dest(dest_dir: Path, name: str, is_dir: bool, case_insensitive: bool) -> Path:
    if _find_existing_collision(dest_dir, name, case_insensitive) is None:
        return dest_dir / name
    existing_lower = set()
    if case_insensitive:
        try:
            with os.scandir(dest_dir) as it:
                existing_lower = {e.name.lower() for e in it}
        except OSError:
            existing_lower = set()

    if is_dir:
        stem, suffix = name, ""
    else:
        p = Path(name)
        stem, suffix = p.stem, p.suffix

    for i in range(1, 10000):
        cand_name = f"{stem} ({i}){suffix}"
        cand = dest_dir / cand_name
        if cand.exists() or cand.is_symlink():
            continue
        if case_insensitive and cand_name.lower() in existing_lower:
            continue
        return cand
    return dest_dir / f"{stem}_{uuid.uuid4().hex[:6]}{suffix}"


def _display_path(fp: Path, is_vault: bool) -> str:
    if is_vault:
        from . import vault

        try:
            return str(fp.resolve().relative_to(vault.VAULT_OPEN_DIR)).replace("\\", "/")
        except ValueError:
            return fp.name
    return str(fp)


def _remove_path(target: Path) -> None:
    if target.is_symlink() or target.is_file():
        target.unlink()
    elif target.is_dir():
        shutil.rmtree(target)


def _build_item_dict(
    fp: Path,
    st: os.stat_result,
    info: Dict[str, Any],
    is_vault: bool,
) -> Dict[str, Any]:
    disp = _display_path(fp, is_vault)
    return {
        "name": fp.name,
        "path": disp,
        "dir": str(Path(disp).parent).replace("\\", "/"),
        "size": int(st.st_size),
        "modified": int(st.st_mtime),
        "suggested_keep": False,
        "quality_reason": None,
        "ext": info.get("ext", fp.suffix.lower().lstrip(".")),
        "is_image": bool(info.get("is_image", False)),
        "is_video": bool(info.get("is_video", False)),
        "width": info.get("width"),
        "height": info.get("height"),
        "duration": info.get("duration"),
        "fps": info.get("fps"),
        "bitrate_kbps": info.get("bitrate_kbps"),
        "codec": info.get("codec"),
    }


def _analyze_conflict(
    src: Path,
    dst: Path,
    is_vault: bool,
    collision_reason: str,
) -> Dict[str, Any]:
    src_st = os.lstat(str(src))
    dst_st = os.lstat(str(dst))
    src_is_dir = src.is_dir() and not src.is_symlink()
    dst_is_dir = dst.is_dir() and not dst.is_symlink()

    if src_is_dir or dst_is_dir:
        src_item = _build_item_dict(src, src_st, {"ext": "", "is_image": False, "is_video": False}, is_vault)
        dst_item = _build_item_dict(dst, dst_st, {"ext": "", "is_image": False, "is_video": False}, is_vault)
        return {
            "collision_reason": collision_reason,
            "analysis_kind": "directory",
            "similarity_pct": None,
            "recommended_action": "rename",
            "summary": (
                "Tipo incompatível (pasta vs arquivo) no destino"
                if src_is_dir != dst_is_dir
                else "Pasta com mesmo nome já existe no destino"
            ),
            "type_mismatch": src_is_dir != dst_is_dir,
            "src": src_item,
            "dst": dst_item,
        }

    src_info = storage_tools._quick_media_info(src, src_st)
    dst_info = storage_tools._quick_media_info(dst, dst_st)
    src_item = _build_item_dict(src, src_st, src_info, is_vault)
    dst_item = _build_item_dict(dst, dst_st, dst_info, is_vault)

    # 1. Exact SHA-256 comparison when sizes match
    if src_st.st_size == dst_st.st_size:
        sp = storage_tools._partial_hash(src, int(src_st.st_size))
        dp = storage_tools._partial_hash(dst, int(dst_st.st_size))
        if sp and dp and sp == dp:
            sf = storage_tools._full_hash(src)
            df = storage_tools._full_hash(dst)
            if sf and df and sf == df:
                dst_item["suggested_keep"] = True
                dst_item["quality_reason"] = "Cópia idêntica já no destino"
                return {
                    "collision_reason": collision_reason,
                    "analysis_kind": "identical",
                    "similarity_pct": 100,
                    "recommended_action": "keep_dest_delete_src",
                    "summary": "Arquivos 100% idênticos (SHA-256)",
                    "type_mismatch": False,
                    "src": src_item,
                    "dst": dst_item,
                }

    # 2. Visual similarity (dHash) for image/image or video/video
    both_img = src_item["is_image"] and dst_item["is_image"]
    both_vid = src_item["is_video"] and dst_item["is_video"]
    matched_visual = False
    sim_pct = 0

    if both_img:
        rs = storage_tools._compute_image_dhash(src)
        rd = storage_tools._compute_image_dhash(dst)
        if rs is not None and rd is not None:
            dist = storage_tools._hamming64(rs[0], rd[0])
            if dist <= 10:
                matched_visual = True
                sim_pct = max(0, min(99, round((1.0 - dist / 64.0) * 100)))
    elif both_vid:
        hs = storage_tools._compute_video_dhashes(src, duration=src_info.get("duration"))
        hd = storage_tools._compute_video_dhashes(dst, duration=dst_info.get("duration"))
        if hs and hd:
            pair_dists = [storage_tools._hamming64(a, b) for a in hs for b in hd]
            best_d = min(pair_dists)
            close_hits = sum(1 for d in pair_dists if d <= 10)
            if best_d <= 9 or close_hits >= 2:
                matched_visual = True
                sim_pct = max(0, min(99, round((1.0 - best_d / 64.0) * 100)))

    if matched_visual:
        src_tuple = (
            src,
            src_st,
            src_info.get("width"),
            src_info.get("height"),
            src_info.get("duration"),
            src_info.get("fps"),
            src_info.get("bitrate_kbps"),
            src_info.get("codec"),
        )
        dst_tuple = (
            dst,
            dst_st,
            dst_info.get("width"),
            dst_info.get("height"),
            dst_info.get("duration"),
            dst_info.get("fps"),
            dst_info.get("bitrate_kbps"),
            dst_info.get("codec"),
        )
        ordered = sorted([src_tuple, dst_tuple], key=storage_tools._visual_keep_sort_key)
        best, other = ordered[0], ordered[1]
        reason = storage_tools._quality_reason(best, [other], is_video=both_vid)
        if best[0] == src:
            src_item["suggested_keep"] = True
            src_item["quality_reason"] = reason
            return {
                "collision_reason": collision_reason,
                "analysis_kind": "visual_similar",
                "similarity_pct": sim_pct,
                "recommended_action": "replace",
                "summary": f"Parecidos ({sim_pct}%) · Origem melhor: {reason}",
                "type_mismatch": False,
                "src": src_item,
                "dst": dst_item,
            }
        else:
            dst_item["suggested_keep"] = True
            dst_item["quality_reason"] = reason
            return {
                "collision_reason": collision_reason,
                "analysis_kind": "visual_similar",
                "similarity_pct": sim_pct,
                "recommended_action": "keep_dest_delete_src",
                "summary": f"Parecidos ({sim_pct}%) · Destino melhor: {reason}",
                "type_mismatch": False,
                "src": src_item,
                "dst": dst_item,
            }

    return {
        "collision_reason": collision_reason,
        "analysis_kind": "different",
        "similarity_pct": None,
        "recommended_action": "rename",
        "summary": "Conteúdo diferente com o mesmo nome",
        "type_mismatch": False,
        "src": src_item,
        "dst": dst_item,
    }


def _resolve_for_domain(
    raw_path: str,
    is_vault: bool,
    scope: str = "full",
    custom_root: Optional[str] = None,
) -> Path:
    if is_vault:
        from . import vault

        return vault._resolve_open_path(raw_path)
    return _resolve_path(raw_path, scope=scope, custom_root=custom_root)


def _public_job_view(job: Dict[str, Any]) -> Dict[str, Any]:
    out = dict(job)
    out.pop("_sources", None)
    out.pop("_scope", None)
    out.pop("_custom_root", None)
    out["pending_conflicts"] = _pending_conflicts_in_job(job)
    return out


def _process_single_job(job_id: str, is_vault: bool) -> None:
    lock = _store_lock(is_vault)
    with lock:
        jobs = _load_jobs_unlocked(is_vault)
        job = next((j for j in jobs if j.get("id") == job_id), None)
        if not job or job.get("status") != "queued":
            return
        job["status"] = "running"
        job["started_at"] = int(time.time())
        job["updated_at"] = int(time.time())
        sources = list(job.get("_sources") or [])
        dst_raw = str(job.get("destination_dir") or "")
        policy = str(job.get("policy") or "review")
        case_ins = bool(job.get("case_insensitive", False))
        scope = str(job.get("_scope") or "full")
        custom_root = job.get("_custom_root")
        _save_jobs_unlocked(is_vault)

    try:
        dest_dir = _resolve_for_domain(dst_raw, is_vault, scope=scope, custom_root=custom_root)
        if not dest_dir.exists() or not dest_dir.is_dir():
            raise HTTPException(status_code=404, detail="Pasta de destino não encontrada.")
    except HTTPException as exc:
        with lock:
            job["status"] = "failed"
            job["errors"].append({"path": dst_raw, "error": str(exc.detail)})
            job["error_count"] = len(job["errors"])
            job["finished_at"] = int(time.time())
            job["updated_at"] = int(time.time())
            _save_jobs_unlocked(is_vault)
        return

    last_save = time.monotonic()
    for idx, raw_src in enumerate(sources):
        conflict_obj: Optional[Dict[str, Any]] = None
        err_obj: Optional[Dict[str, str]] = None
        moved_inc = 0
        renamed_inc = 0
        replaced_inc = 0

        try:
            src = _resolve_for_domain(raw_src, is_vault, scope=scope, custom_root=custom_root)
            if is_vault:
                from . import vault

                if src == vault.VAULT_OPEN_DIR:
                    raise HTTPException(status_code=403, detail="Não é permitido mover a raiz do Cofre.")
            else:
                if _is_protected_root(src):
                    raise HTTPException(status_code=403, detail="Pasta raiz protegida não pode ser movida.")
            if not src.exists() and not src.is_symlink():
                raise HTTPException(status_code=404, detail="Item de origem não encontrado.")
            if src.is_dir() and not src.is_symlink():
                if dest_dir == src or _is_inside(dest_dir, src):
                    raise HTTPException(
                        status_code=400,
                        detail="Não é possível mover uma pasta para dentro dela mesma.",
                    )

            target_exact = dest_dir / src.name
            if not is_vault and _is_forbidden(target_exact):
                raise HTTPException(status_code=403, detail="Destino protegido.")

            # Already at destination
            if target_exact == src or (target_exact.exists() and os.path.samefile(str(target_exact), str(src))):
                pass
            else:
                collision = _find_existing_collision(dest_dir, src.name, case_ins)
                if collision is None:
                    shutil.move(str(src), str(target_exact))
                    if is_vault:
                        from . import vault

                        vault._chmod_tree(target_exact, 0o700, 0o600)
                    moved_inc = 1
                else:
                    existing_dst, col_reason = collision
                    if policy == "rename":
                        final_dst = _unique_dest(dest_dir, src.name, src.is_dir(), case_ins)
                        shutil.move(str(src), str(final_dst))
                        if is_vault:
                            from . import vault

                            vault._chmod_tree(final_dst, 0o700, 0o600)
                        moved_inc = 1
                        renamed_inc = 1
                    elif policy == "overwrite" and (src.is_dir() == existing_dst.is_dir()):
                        _remove_path(existing_dst)
                        shutil.move(str(src), str(target_exact))
                        if is_vault:
                            from . import vault

                            vault._chmod_tree(target_exact, 0o700, 0o600)
                        moved_inc = 1
                        replaced_inc = 1
                    else:
                        analysis = _analyze_conflict(src, existing_dst, is_vault, col_reason)
                        conflict_obj = {
                            "id": uuid.uuid4().hex[:12],
                            "status": "pending",
                            "resolution": None,
                            "resolved_at": None,
                            **analysis,
                        }
        except HTTPException as exc:
            err_obj = {"path": raw_src, "error": str(exc.detail)}
        except PermissionError:
            err_obj = {"path": raw_src, "error": "Sem permissão para mover este item."}
        except Exception as exc:
            err_obj = {"path": raw_src, "error": str(exc)[:200]}

        now_m = time.monotonic()
        with lock:
            job["processed"] = idx + 1
            job["moved"] = int(job.get("moved", 0)) + moved_inc
            job["renamed"] = int(job.get("renamed", 0)) + renamed_inc
            job["replaced"] = int(job.get("replaced", 0)) + replaced_inc
            if conflict_obj is not None:
                job["conflicts"].append(conflict_obj)
                job["conflict_count"] = len(job["conflicts"])
            if err_obj is not None:
                job["errors"].append(err_obj)
                job["error_count"] = len(job["errors"])
            job["updated_at"] = int(time.time())
            if conflict_obj is not None or err_obj is not None or (idx + 1) % 5 == 0 or (now_m - last_save) >= 0.5:
                _save_jobs_unlocked(is_vault)
                last_save = now_m

    with lock:
        pending = _pending_conflicts_in_job(job)
        job["status"] = "completed_with_conflicts" if pending > 0 else "completed"
        job["finished_at"] = int(time.time())
        job["updated_at"] = int(time.time())
        job.pop("_sources", None)
        _save_jobs_unlocked(is_vault)


def _worker_loop(is_vault: bool) -> None:
    key = _store_key(is_vault)
    lock = _store_lock(is_vault)
    while True:
        next_job_id: Optional[str] = None
        with lock:
            jobs = _load_jobs_unlocked(is_vault)
            for j in jobs:
                if j.get("status") == "queued":
                    next_job_id = str(j.get("id"))
                    break
            if next_job_id is None:
                _WORKERS[key] = None
                return
        _process_single_job(next_job_id, is_vault)


def _ensure_worker_unlocked(is_vault: bool) -> None:
    key = _store_key(is_vault)
    th = _WORKERS.get(key)
    if th is None or not th.is_alive():
        t = threading.Thread(
            target=_worker_loop,
            args=(is_vault,),
            daemon=True,
            name=f"move-jobs-{key}",
        )
        _WORKERS[key] = t
        t.start()


def start_move_job(
    sources: List[str],
    destination_dir: str,
    policy: str = "review",
    *,
    is_vault: bool = False,
    owner: str = "admin",
    scope: str = "full",
    custom_root: Optional[str] = None,
) -> Dict[str, Any]:
    pol = policy if policy in _VALID_POLICIES else "review"
    dest_dir = _resolve_for_domain(destination_dir, is_vault, scope=scope, custom_root=custom_root)
    if not dest_dir.exists() or not dest_dir.is_dir():
        raise HTTPException(
            status_code=404,
            detail="Pasta de destino não encontrada no Cofre." if is_vault else "Pasta de destino não encontrada.",
        )
    if not is_vault and _is_forbidden(dest_dir):
        raise HTTPException(status_code=403, detail="Pasta de destino protegida.")

    dedup_sources: List[str] = []
    seen = set()
    for s in sources:
        if not s or s in seen:
            continue
        seen.add(s)
        dedup_sources.append(s)
    if not dedup_sources:
        raise HTTPException(status_code=400, detail="Nenhum item válido selecionado.")

    case_ins = bool(load_media_settings().get("move_case_insensitive_conflict", False))
    dest_disp = (
        (f"cofre://isolado/{_display_path(dest_dir, True)}" if _display_path(dest_dir, True) not in ("", ".") else "cofre://isolado/")
        if is_vault
        else str(dest_dir)
    )
    now = int(time.time())
    job: Dict[str, Any] = {
        "id": uuid.uuid4().hex[:12],
        "status": "queued",
        "owner": owner,
        "policy": pol,
        "case_insensitive": case_ins,
        "destination_dir": _display_path(dest_dir, is_vault) if is_vault else str(dest_dir),
        "destination_display": dest_disp,
        "total": len(dedup_sources),
        "processed": 0,
        "moved": 0,
        "renamed": 0,
        "replaced": 0,
        "conflict_count": 0,
        "error_count": 0,
        "conflicts": [],
        "errors": [],
        "created_at": now,
        "updated_at": now,
        "finished_at": None,
        "_sources": dedup_sources,
        "_scope": scope,
        "_custom_root": custom_root,
    }
    if is_vault and job["destination_dir"] == ".":
        job["destination_dir"] = ""

    lock = _store_lock(is_vault)
    with lock:
        jobs = _load_jobs_unlocked(is_vault)
        jobs.insert(0, job)
        _save_jobs_unlocked(is_vault)
        _ensure_worker_unlocked(is_vault)
        return _public_job_view(job)


def list_jobs(
    *,
    is_vault: bool = False,
    owner: str = "admin",
    is_admin: bool = True,
) -> Dict[str, Any]:
    lock = _store_lock(is_vault)
    with lock:
        jobs = _load_jobs_unlocked(is_vault)
        visible = [
            _public_job_view(j)
            for j in jobs
            if is_admin or is_vault or j.get("owner") == owner
        ]
    active_count = sum(1 for j in visible if j.get("status") in ("queued", "running"))
    pending_conflicts = sum(int(j.get("pending_conflicts") or 0) for j in visible)
    return {
        "jobs": visible,
        "active_count": active_count,
        "pending_conflicts_count": pending_conflicts,
    }


def resolve_conflicts(
    job_id: str,
    action: str,
    conflict_ids: Optional[List[str]] = None,
    *,
    is_vault: bool = False,
    owner: str = "admin",
    is_admin: bool = True,
    scope: str = "full",
    custom_root: Optional[str] = None,
) -> Dict[str, Any]:
    if action not in _VALID_RESOLUTIONS:
        raise HTTPException(status_code=400, detail="Ação de resolução inválida.")

    lock = _store_lock(is_vault)
    with lock:
        jobs = _load_jobs_unlocked(is_vault)
        job = next((j for j in jobs if j.get("id") == job_id), None)
        if not job:
            raise HTTPException(status_code=404, detail="Tarefa de movimentação não encontrada.")
        if not is_admin and not is_vault and job.get("owner") != owner:
            raise HTTPException(status_code=403, detail="Sem permissão para resolver esta tarefa.")
        case_ins = bool(job.get("case_insensitive", False))
        dst_dir_raw = str(job.get("destination_dir") or "")

    dest_dir = _resolve_for_domain(dst_dir_raw, is_vault, scope=scope, custom_root=custom_root)
    if not dest_dir.exists() or not dest_dir.is_dir():
        raise HTTPException(status_code=404, detail="Pasta de destino não existe mais.")

    target_set = set(conflict_ids) if conflict_ids else None
    resolved = 0
    errors: List[Dict[str, str]] = []
    now = int(time.time())

    with lock:
        conflicts = job.get("conflicts") or []
        for conf in conflicts:
            if conf.get("status") != "pending":
                continue
            if target_set is not None and conf.get("id") not in target_set:
                continue
            eff_action = str(conf.get("recommended_action") or "rename") if action == "apply_recommended" else action
            src_raw = str((conf.get("src") or {}).get("path") or "")
            dst_raw = str((conf.get("dst") or {}).get("path") or "")
            try:
                if eff_action == "ignore":
                    conf["status"] = "resolved"
                    conf["resolution"] = "ignore"
                    conf["resolved_at"] = now
                    resolved += 1
                    continue

                src = _resolve_for_domain(src_raw, is_vault, scope=scope, custom_root=custom_root)
                existing_dst = _resolve_for_domain(dst_raw, is_vault, scope=scope, custom_root=custom_root)
                if not src.exists() and not src.is_symlink():
                    # Source already gone — mark resolved gracefully
                    conf["status"] = "resolved"
                    conf["resolution"] = "source_missing"
                    conf["resolved_at"] = now
                    resolved += 1
                    continue

                if eff_action == "keep_dest_delete_src":
                    from . import trash_manager

                    if trash_manager.is_trash_enabled() and not src.is_symlink():
                        trash_manager.move_to_trash(
                            src,
                            is_vault=is_vault,
                            owner=owner,
                            original_path=src_raw,
                        )
                    else:
                        _remove_path(src)
                elif eff_action == "rename":
                    final_dst = _unique_dest(dest_dir, src.name, src.is_dir(), case_ins)
                    shutil.move(str(src), str(final_dst))
                    if is_vault:
                        from . import vault

                        vault._chmod_tree(final_dst, 0o700, 0o600)
                elif eff_action == "replace":
                    if existing_dst.exists() or existing_dst.is_symlink():
                        if src.is_dir() != existing_dst.is_dir():
                            raise HTTPException(
                                status_code=400,
                                detail="Não é possível substituir pasta por arquivo ou vice-versa.",
                            )
                        _remove_path(existing_dst)
                    target_exact = dest_dir / src.name
                    if target_exact.exists() or target_exact.is_symlink():
                        _remove_path(target_exact)
                    shutil.move(str(src), str(target_exact))
                    if is_vault:
                        from . import vault

                        vault._chmod_tree(target_exact, 0o700, 0o600)
                else:
                    raise HTTPException(status_code=400, detail=f"Ação não suportada: {eff_action}")

                conf["status"] = "resolved"
                conf["resolution"] = eff_action
                conf["resolved_at"] = now
                resolved += 1
            except HTTPException as exc:
                errors.append({"id": str(conf.get("id")), "error": str(exc.detail)})
            except Exception as exc:
                errors.append({"id": str(conf.get("id")), "error": str(exc)[:180]})

        if job.get("status") not in ("queued", "running"):
            job["status"] = "completed_with_conflicts" if _pending_conflicts_in_job(job) > 0 else "completed"
        job["updated_at"] = int(time.time())
        _save_jobs_unlocked(is_vault)
        job_view = _public_job_view(job)

    return {
        "ok": len(errors) == 0,
        "resolved": resolved,
        "failed": len(errors),
        "errors": errors,
        "job": job_view,
    }


def delete_job(
    job_id: str,
    *,
    is_vault: bool = False,
    owner: str = "admin",
    is_admin: bool = True,
) -> Dict[str, Any]:
    lock = _store_lock(is_vault)
    with lock:
        jobs = _load_jobs_unlocked(is_vault)
        target = next((j for j in jobs if j.get("id") == job_id), None)
        if not target:
            raise HTTPException(status_code=404, detail="Tarefa não encontrada.")
        if not is_admin and not is_vault and target.get("owner") != owner:
            raise HTTPException(status_code=403, detail="Sem permissão.")
        if target.get("status") in ("queued", "running"):
            raise HTTPException(status_code=409, detail="Aguarde a tarefa finalizar antes de removê-la.")
        _CACHE[_store_key(is_vault)] = [j for j in jobs if j.get("id") != job_id]
        _save_jobs_unlocked(is_vault)
    return {"ok": True}


def clear_finished_jobs(
    *,
    is_vault: bool = False,
    owner: str = "admin",
    is_admin: bool = True,
) -> Dict[str, Any]:
    lock = _store_lock(is_vault)
    with lock:
        jobs = _load_jobs_unlocked(is_vault)
        kept: List[Dict[str, Any]] = []
        removed = 0
        for j in jobs:
            can_touch = is_admin or is_vault or j.get("owner") == owner
            is_done = j.get("status") not in ("queued", "running") and _pending_conflicts_in_job(j) == 0
            if can_touch and is_done:
                removed += 1
            else:
                kept.append(j)
        _CACHE[_store_key(is_vault)] = kept
        _save_jobs_unlocked(is_vault)
    return {"ok": True, "removed": removed}
