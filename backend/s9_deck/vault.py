import hashlib
import hmac
import json
import os
import re
import secrets
import shutil
import stat
import struct
import tempfile
import threading
import time
import urllib.parse
import uuid
from pathlib import Path
from typing import Any, Dict, Iterator, List, Optional, Tuple

from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from fastapi import HTTPException, Request
from fastapi.responses import StreamingResponse

from .config import DECK_DIR, load_json, save_json_atomic
from .file_manager import (
    MAX_EDIT_BYTES,
    PreviewSprite,
    _AUDIO_EXTS,
    _IMAGE_EXTS,
    _TEXT_EXTS,
    _VIDEO_EXTS,
    _is_forbidden,
    build_entry_dict,
    enqueue_auto_cache_file,
    enqueue_auto_cache_folder,
    generate_thumbnail_for_path,
    generate_video_preview_for_path,
    guess_media_type,
    populate_video_durations,
)

VAULT_DIR = (DECK_DIR / "vault").resolve()
VAULT_OPEN_DIR = (VAULT_DIR / "open").resolve()
VAULT_ENC_DIR = (VAULT_DIR / "encrypted").resolve()
VAULT_CACHE_DIR = (VAULT_DIR / ".cache" / "thumbs").resolve()
VAULT_CONFIG = (VAULT_DIR / "config.json").resolve()

_PBKDF2_ITERS = 600_000
_LEGACY_PBKDF2_ITERS = 150_000
_MAGIC = b"S9VT1"
_MAGIC_V2 = b"S9VT2"
_CHUNK_SIZE = 256 * 1024  # 256 KB
_GCM_TAG_SIZE = 16
_NONCE_SIZE = 12
_HEADER_PREFIX_FMT = "<5sI12sI"  # V1: magic(5), chunk_size(4), base_nonce(12), meta_ct_len(4)
_HEADER_PREFIX_SIZE = struct.calcsize(_HEADER_PREFIX_FMT)
_HEADER_PREFIX_FMT_V2 = "<5sI12s12sI"  # V2: magic(5), chunk_size(4), body_base_nonce(12), meta_nonce(12), meta_ct_len(4)
_HEADER_PREFIX_SIZE_V2 = struct.calcsize(_HEADER_PREFIX_FMT_V2)
_META_AAD = b"S9VT1-META"
_META_AAD_V2 = b"S9VT2-META"
_SAFE_FILE_ID_RE = re.compile(r"^[a-f0-9]{12,64}$")

_LOCK = threading.RLock()
_SESSIONS: Dict[str, Dict[str, Any]] = {}  # session_id -> {"username": str, "key": bytes, "last_activity": float}
_FAILED_UNLOCKS: Dict[str, List[float]] = {}
_MAX_UNLOCK_FAILS = 8
_UNLOCK_WINDOW = 300.0


def _ensure_vault_dirs() -> None:
    for d in (VAULT_DIR, VAULT_OPEN_DIR, VAULT_ENC_DIR, VAULT_CACHE_DIR):
        d.mkdir(parents=True, exist_ok=True)
        try:
            os.chmod(d, 0o700)
        except OSError:
            pass


def open_generate_thumb(rel_path: str, width: int = 480) -> Path:
    _ensure_vault_dirs()
    target = _resolve_open_path(rel_path)
    return generate_thumbnail_for_path(
        target, width=width, cache_dir=VAULT_CACHE_DIR, file_mode=0o600
    )


def open_generate_video_preview(rel_path: str) -> PreviewSprite:
    _ensure_vault_dirs()
    target = _resolve_open_path(rel_path)
    return generate_video_preview_for_path(target, cache_dir=VAULT_CACHE_DIR)


def _derive_bytes(password: str, salt_hex: str, iterations: int = _PBKDF2_ITERS) -> bytes:
    return hashlib.pbkdf2_hmac(
        "sha256", password.encode("utf-8"), bytes.fromhex(salt_hex), int(iterations), dklen=32
    )


def _derive_chunk_nonce(base_nonce: bytes, chunk_index: int) -> bytes:
    base_int = int.from_bytes(base_nonce, "big")
    derived = (base_int ^ chunk_index) & ((1 << 96) - 1)
    return derived.to_bytes(_NONCE_SIZE, "big")


def _load_config() -> Optional[Dict[str, Any]]:
    data = load_json(VAULT_CONFIG, None)
    if not isinstance(data, dict) or not data.get("verifier_hash"):
        return None
    return data


def _save_config(cfg: Dict[str, Any]) -> None:
    _ensure_vault_dirs()
    save_json_atomic(VAULT_CONFIG, cfg, mode=0o600)


def _sanitize_name(name: str) -> str:
    clean = (name or "").strip()
    if not clean or clean in (".", "..") or "/" in clean or "\\" in clean or "\x00" in clean:
        raise HTTPException(status_code=400, detail="Nome inválido.")
    return clean[:200]


def _check_unlock_rate(key: str) -> None:
    now = time.monotonic()
    with _LOCK:
        attempts = [t for t in _FAILED_UNLOCKS.get(key, []) if (now - t) < _UNLOCK_WINDOW]
        _FAILED_UNLOCKS[key] = attempts
        if len(attempts) >= _MAX_UNLOCK_FAILS:
            raise HTTPException(
                status_code=429,
                detail="Muitas tentativas incorretas no Cofre. Aguarde 5 minutos.",
            )


def _record_unlock_fail(key: str) -> None:
    now = time.monotonic()
    with _LOCK:
        attempts = [t for t in _FAILED_UNLOCKS.get(key, []) if (now - t) < _UNLOCK_WINDOW]
        attempts.append(now)
        _FAILED_UNLOCKS[key] = attempts


def _clear_unlock_fail(key: str) -> None:
    with _LOCK:
        _FAILED_UNLOCKS.pop(key, None)


def get_status(username: str, session_id: str = "") -> Dict[str, Any]:
    _ensure_vault_dirs()
    cfg = _load_config()
    if not cfg:
        return {
            "configured": False,
            "unlocked": False,
            "auto_lock_minutes": 10,
            "expires_in_seconds": 0,
            "open_count": 0,
            "encrypted_count": 0,
        }
    auto_lock_min = int(cfg.get("auto_lock_minutes", 10))
    timeout_sec = max(60, auto_lock_min * 60)
    now = time.monotonic()
    uname_low = username.lower()
    with _LOCK:
        sess = _SESSIONS.get(session_id) if session_id else None
        if sess and sess.get("username") == uname_low:
            elapsed = now - sess["last_activity"]
            if elapsed >= timeout_sec:
                _SESSIONS.pop(session_id, None)
                unlocked = False
                expires = 0
            else:
                unlocked = True
                expires = int(timeout_sec - elapsed)
        else:
            unlocked = False
            expires = 0

    open_count = 0
    enc_count = 0
    legacy_v1_count = 0
    if unlocked:
        try:
            open_count = sum(1 for _ in os.scandir(VAULT_OPEN_DIR))
        except OSError:
            pass
        try:
            for f in os.scandir(VAULT_ENC_DIR):
                if not f.name.endswith(".s9enc"):
                    continue
                enc_count += 1
                try:
                    with open(f.path, "rb") as fh:
                        if fh.read(5) == _MAGIC:
                            legacy_v1_count += 1
                except OSError:
                    pass
        except OSError:
            pass

    return {
        "configured": True,
        "unlocked": unlocked,
        "auto_lock_minutes": auto_lock_min,
        "expires_in_seconds": expires,
        "open_count": open_count,
        "encrypted_count": enc_count,
        "legacy_v1_count": legacy_v1_count,
    }


def setup_vault(
    username: str,
    password: str,
    auto_lock_minutes: int = 10,
    session_id: str = "",
) -> Dict[str, Any]:
    _ensure_vault_dirs()
    if _load_config() is not None:
        raise HTTPException(status_code=409, detail="Cofre já configurado.")
    if len(password or "") < 4:
        raise HTTPException(status_code=400, detail="A senha do Cofre deve ter pelo menos 4 caracteres.")
    if not session_id:
        raise HTTPException(status_code=401, detail="Sessão inválida para abrir o Cofre.")
    v_salt = secrets.token_hex(16)
    e_salt = secrets.token_hex(16)
    cfg = {
        "verifier_salt": v_salt,
        "verifier_hash": _derive_bytes(password, v_salt, _PBKDF2_ITERS).hex(),
        "enc_salt": e_salt,
        "kdf_iters": _PBKDF2_ITERS,
        "auto_lock_minutes": max(1, min(240, int(auto_lock_minutes))),
    }
    _save_config(cfg)
    key = _derive_bytes(password, e_salt, _PBKDF2_ITERS)
    with _LOCK:
        _SESSIONS[session_id] = {
            "username": username.lower(),
            "key": key,
            "last_activity": time.monotonic(),
        }
    return get_status(username, session_id)


def unlock_vault(username: str, password: str, session_id: str = "") -> Dict[str, Any]:
    cfg = _load_config()
    if not cfg:
        raise HTTPException(status_code=400, detail="Cofre ainda não configurado.")
    if not session_id:
        raise HTTPException(status_code=401, detail="Sessão inválida para destrancar o Cofre.")
    rate_key = username.lower()
    _check_unlock_rate(rate_key)
    iters = int(cfg.get("kdf_iters") or _LEGACY_PBKDF2_ITERS)
    actual = _derive_bytes(password, cfg["verifier_salt"], iters).hex()
    if not hmac.compare_digest(actual, cfg["verifier_hash"]):
        _record_unlock_fail(rate_key)
        raise HTTPException(status_code=403, detail="Senha do Cofre incorreta.")
    _clear_unlock_fail(rate_key)
    key = _derive_bytes(password, cfg["enc_salt"], iters)
    with _LOCK:
        _SESSIONS[session_id] = {
            "username": rate_key,
            "key": key,
            "last_activity": time.monotonic(),
        }
    return get_status(username, session_id)


def lock_all_for_user(username: str) -> None:
    uname_low = username.lower()
    with _LOCK:
        to_remove = [sid for sid, s in _SESSIONS.items() if s.get("username") == uname_low]
        for sid in to_remove:
            _SESSIONS.pop(sid, None)


def lock_vault(username: str, session_id: Optional[str] = None) -> Dict[str, Any]:
    uname_low = username.lower()
    if session_id:
        with _LOCK:
            sess = _SESSIONS.get(session_id)
            if sess and sess.get("username") == uname_low:
                _SESSIONS.pop(session_id, None)
        return get_status(username, session_id)
    lock_all_for_user(username)
    return get_status(username, "")


def require_unlocked_key(username: str, session_id: str = "") -> bytes:
    cfg = _load_config()
    if not cfg:
        raise HTTPException(status_code=423, detail="Cofre ainda não configurado.")
    timeout_sec = max(60, int(cfg.get("auto_lock_minutes", 10)) * 60)
    now = time.monotonic()
    uname_low = username.lower()
    with _LOCK:
        sess = _SESSIONS.get(session_id) if session_id else None
        if not sess or sess.get("username") != uname_low:
            raise HTTPException(status_code=423, detail="Cofre trancado neste dispositivo.")
        if (now - sess["last_activity"]) >= timeout_sec:
            _SESSIONS.pop(session_id, None)
            raise HTTPException(status_code=423, detail="Cofre trancado por inatividade.")
        sess["last_activity"] = now
        return sess["key"]


def get_active_key_passive(username: Optional[str] = None) -> Optional[bytes]:
    """Retorna a chave ativa em memória sem renovar o timer de auto-trava."""
    cfg = _load_config()
    if not cfg:
        return None
    timeout_sec = max(60, int(cfg.get("auto_lock_minutes", 10)) * 60)
    now = time.monotonic()
    uname_low = username.lower() if username else None
    with _LOCK:
        # Remove sessões expiradas
        expired = [sid for sid, s in _SESSIONS.items() if (now - s["last_activity"]) >= timeout_sec]
        for sid in expired:
            _SESSIONS.pop(sid, None)
        if uname_low:
            for sess in _SESSIONS.values():
                if sess.get("username") == uname_low:
                    return sess["key"]
        for sess in _SESSIONS.values():
            return sess["key"]
    return None


def encrypt_path_tree(source_path: Path, key: bytes, delete_original: bool = True) -> List[str]:
    """Criptografa um arquivo ou pasta dentro da Opção A para a Opção B (AES-256-GCM)."""
    _ensure_vault_dirs()
    src = source_path.resolve()
    try:
        src.relative_to(VAULT_OPEN_DIR)
    except ValueError:
        raise ValueError("Caminho de origem fora do Espaço Isolado do Cofre.")
    if src == VAULT_OPEN_DIR:
        raise ValueError("Não é permitido criptografar a raiz inteira do Cofre.")
    if not src.exists():
        raise FileNotFoundError(f"Arquivo ou pasta não encontrado: {src.name}")

    files: List[Path] = []
    if src.is_file():
        files = [src]
    else:
        for p in sorted(src.rglob("*"), key=lambda item: str(item).lower()):
            if not p.is_file() or p.is_symlink():
                continue
            if p.name.startswith(".") or p.name.endswith(".part"):
                continue
            files.append(p)
    if not files:
        raise ValueError("Nenhum arquivo regular encontrado para criptografar.")

    def _chunks(fp: Path) -> Iterator[bytes]:
        with fp.open("rb") as fh:
            while True:
                b = fh.read(_CHUNK_SIZE)
                if not b:
                    break
                yield b

    encrypted_names: List[str] = []
    for fp in files:
        if src.is_file():
            display_name = fp.name
        else:
            rel_str = str(fp.relative_to(src)).replace("\\", "/")
            if "/" in rel_str:
                display_name = f"{src.name} - {rel_str.replace('/', ' - ')}"
            else:
                display_name = f"{src.name} - {rel_str}" if rel_str != src.name else fp.name
        safe_name = _sanitize_name(display_name.replace("/", " - ").replace("\\", " - "))
        entry = _encrypt_stream_from_iter(safe_name, _chunks(fp), key)
        encrypted_names.append(entry["name"])

    if delete_original:
        try:
            if src.is_file():
                src.unlink(missing_ok=True)
            else:
                shutil.rmtree(src, ignore_errors=True)
        except OSError:
            pass
    return encrypted_names


def update_settings(username: str, auto_lock_minutes: int, session_id: str = "") -> Dict[str, Any]:
    require_unlocked_key(username, session_id)
    cfg = _load_config()
    assert cfg is not None
    cfg["auto_lock_minutes"] = max(1, min(240, int(auto_lock_minutes)))
    _save_config(cfg)
    return get_status(username, session_id)


# --- Option A: Espaço Isolado (~/.s9-deck/vault/open) ---

def _resolve_open_path(rel_path: Optional[str]) -> Path:
    _ensure_vault_dirs()
    raw = (rel_path or "").strip().lstrip("/")
    target = (VAULT_OPEN_DIR / raw).resolve() if raw else VAULT_OPEN_DIR
    try:
        target.relative_to(VAULT_OPEN_DIR)
    except ValueError:
        raise HTTPException(status_code=403, detail="Caminho fora do Cofre.")
    return target


def _to_rel(path: Path) -> str:
    rel = path.resolve().relative_to(VAULT_OPEN_DIR)
    s = str(rel)
    return "" if s == "." else s


def open_list(rel_path: Optional[str]) -> Dict[str, Any]:
    target = _resolve_open_path(rel_path)
    if not target.exists():
        raise HTTPException(status_code=404, detail="Pasta não encontrada no Cofre.")
    if not target.is_dir():
        raise HTTPException(status_code=400, detail="Não é uma pasta.")

    entries: List[Dict[str, Any]] = []
    video_pairs: List[Tuple[Path, os.stat_result, Dict[str, Any]]] = []
    with os.scandir(target) as it:
        for item in it:
            full_path = target / item.name
            try:
                lstat = item.stat(follow_symlinks=False)
                is_symlink = stat.S_ISLNK(lstat.st_mode)
                st = item.stat(follow_symlinks=True) if not is_symlink else lstat
                is_dir = stat.S_ISDIR(st.st_mode)
            except OSError:
                continue
            d = build_entry_dict(full_path, item.name, st, is_symlink, is_dir)
            d["path"] = _to_rel(full_path)
            d["protected"] = False
            entries.append(d)
            if d.get("is_video"):
                video_pairs.append((full_path, st, d))

    populate_video_durations(video_pairs)
    entries.sort(key=lambda e: (0 if e["is_dir"] else 1, e["name"].lower()))
    enqueue_auto_cache_folder(target, cache_dir=VAULT_CACHE_DIR, file_mode=0o600)
    cur_rel = _to_rel(target)
    parent_rel = None if target == VAULT_OPEN_DIR else _to_rel(target.parent)
    return {"path": cur_rel, "parent": parent_rel, "entries": entries}


def open_mkdir(rel_path: Optional[str], name: str) -> Dict[str, Any]:
    parent = _resolve_open_path(rel_path)
    clean = _sanitize_name(name)
    dest = parent / clean
    if dest.exists():
        raise HTTPException(status_code=409, detail="Já existe um item com esse nome.")
    dest.mkdir(parents=False, exist_ok=False)
    os.chmod(dest, 0o700)
    return {"ok": True, "path": _to_rel(dest)}


async def open_upload(rel_path: Optional[str], filename: str, request: Request) -> Dict[str, Any]:
    target_dir = _resolve_open_path(rel_path)
    if not target_dir.is_dir():
        raise HTTPException(status_code=404, detail="Pasta não encontrada.")
    clean = _sanitize_name(filename)
    dest = target_dir / clean
    total = 0
    fd, tmp_name = tempfile.mkstemp(prefix=".vup.", dir=str(target_dir))
    try:
        with os.fdopen(fd, "wb") as fh:
            async for chunk in request.stream():
                if chunk:
                    fh.write(chunk)
                    total += len(chunk)
            fh.flush()
            os.fsync(fh.fileno())
        os.chmod(tmp_name, 0o600)
        os.replace(tmp_name, dest)
        enqueue_auto_cache_file(dest, cache_dir=VAULT_CACHE_DIR, file_mode=0o600)
    except Exception as exc:
        if os.path.exists(tmp_name):
            os.unlink(tmp_name)
        raise HTTPException(status_code=500, detail=f"Erro no upload para o Cofre: {exc}")
    return {"ok": True, "path": _to_rel(dest), "name": clean, "size": total}


def open_resolve_download(rel_path: str) -> Path:
    target = _resolve_open_path(rel_path)
    if not target.is_file():
        raise HTTPException(status_code=404, detail="Arquivo não encontrado no Cofre.")
    return target


def open_resolve_existing(rel_path: str) -> Path:
    target = _resolve_open_path(rel_path)
    if not target.exists() or target.is_symlink():
        raise HTTPException(status_code=404, detail="Item não encontrado no Cofre.")
    return target


def open_resolve_dir(rel_path: str) -> Path:
    target = _resolve_open_path(rel_path or "")
    if not target.exists() or not target.is_dir():
        raise HTTPException(status_code=404, detail="Pasta não encontrada no Cofre.")
    return target


def open_read_content(rel_path: str) -> Dict[str, Any]:
    target = _resolve_open_path(rel_path)
    if not target.is_file():
        raise HTTPException(status_code=404, detail="Arquivo não encontrado.")
    size = target.stat().st_size
    if size > MAX_EDIT_BYTES:
        raise HTTPException(status_code=400, detail="Arquivo maior que 1 MB.")
    raw = target.read_bytes()
    if b"\x00" in raw[:4096]:
        raise HTTPException(status_code=400, detail="Arquivo binário não editável.")
    try:
        text = raw.decode("utf-8")
    except UnicodeDecodeError:
        raise HTTPException(status_code=400, detail="Arquivo não está em UTF-8.")
    return {"path": _to_rel(target), "name": target.name, "size": size, "content": text}


def open_write_content(rel_path: str, content: str) -> Dict[str, Any]:
    target = _resolve_open_path(rel_path)
    if not target.parent.is_dir():
        raise HTTPException(status_code=404, detail="Pasta não encontrada.")
    data = content.encode("utf-8")
    if len(data) > MAX_EDIT_BYTES:
        raise HTTPException(status_code=400, detail="Conteúdo excede 1 MB.")
    fd, tmp_name = tempfile.mkstemp(prefix=".ved.", dir=str(target.parent))
    try:
        with os.fdopen(fd, "wb") as fh:
            fh.write(data)
            fh.flush()
            os.fsync(fh.fileno())
        os.chmod(tmp_name, 0o600)
        os.replace(tmp_name, target)
    except Exception:
        if os.path.exists(tmp_name):
            os.unlink(tmp_name)
        raise
    return {"ok": True, "path": _to_rel(target), "size": len(data)}


def open_move(source_rel: str, dest_rel: str) -> Dict[str, Any]:
    src = _resolve_open_path(source_rel)
    if src == VAULT_OPEN_DIR or not src.exists():
        raise HTTPException(status_code=404, detail="Item de origem não encontrado.")
    dst = _resolve_open_path(dest_rel)
    final_dst = dst / src.name if dst.is_dir() else dst
    if final_dst == src:
        return {"ok": True, "path": _to_rel(final_dst)}
    if final_dst.exists() or final_dst.is_symlink():
        raise HTTPException(status_code=409, detail="Já existe um item com esse nome.")
    shutil.move(str(src), str(final_dst))
    return {"ok": True, "path": _to_rel(final_dst)}


def open_delete(
    rel_path: str, permanent: bool = False, owner: str = "admin"
) -> Dict[str, Any]:
    target = _resolve_open_path(rel_path)
    if target == VAULT_OPEN_DIR:
        raise HTTPException(status_code=403, detail="Não é permitido excluir a raiz do Cofre.")
    if not target.exists() and not target.is_symlink():
        raise HTTPException(status_code=404, detail="Item não encontrado.")
    if not permanent and not target.is_symlink():
        from . import trash_manager

        if trash_manager.is_trash_enabled():
            entry = trash_manager.move_to_trash(
                target, is_vault=True, owner=owner, original_path=_to_rel(target)
            )
            return {
                "ok": True,
                "trashed": True,
                "trash_id": entry["id"],
                "expires_at": entry["expires_at"],
            }
    if target.is_symlink() or target.is_file():
        target.unlink()
    else:
        shutil.rmtree(target)
    return {"ok": True, "trashed": False}


def open_batch_move(sources: List[str], dest_dir_rel: str = "") -> Dict[str, Any]:
    dst = _resolve_open_path(dest_dir_rel)
    if not dst.exists() or not dst.is_dir():
        raise HTTPException(status_code=404, detail="Pasta de destino não encontrada no Cofre.")
    moved = 0
    errors: List[Dict[str, str]] = []
    seen = set()
    for raw_src in sources:
        if raw_src in seen:
            continue
        seen.add(raw_src)
        try:
            src = _resolve_open_path(raw_src)
            if src == VAULT_OPEN_DIR:
                raise HTTPException(status_code=403, detail="Não é permitido mover a raiz do Cofre.")
            if src.is_dir() and (dst == src or dst.resolve().is_relative_to(src.resolve())):
                raise HTTPException(status_code=400, detail="Não é possível mover uma pasta para dentro dela mesma.")
            open_move(raw_src, dest_dir_rel)
            moved += 1
        except HTTPException as exc:
            errors.append({"path": raw_src, "error": str(exc.detail)})
        except Exception as exc:
            errors.append({"path": raw_src, "error": str(exc)[:180]})
    return {"ok": len(errors) == 0, "moved": moved, "failed": len(errors), "errors": errors[:20]}


def open_batch_delete(
    paths: List[str], permanent: bool = False, owner: str = "admin"
) -> Dict[str, Any]:
    deleted = 0
    trashed_count = 0
    errors: List[Dict[str, str]] = []
    seen = set()
    for raw_p in paths:
        if raw_p in seen:
            continue
        seen.add(raw_p)
        try:
            res = open_delete(raw_p, permanent=permanent, owner=owner)
            deleted += 1
            if res.get("trashed"):
                trashed_count += 1
        except HTTPException as exc:
            errors.append({"path": raw_p, "error": str(exc.detail)})
        except Exception as exc:
            errors.append({"path": raw_p, "error": str(exc)[:180]})
    return {
        "ok": len(errors) == 0,
        "deleted": deleted,
        "trashed": trashed_count > 0,
        "trashed_count": trashed_count,
        "failed": len(errors),
        "errors": errors[:20],
    }


# --- Option B: Criptografado AES-256-GCM em blocos (~/.s9-deck/vault/encrypted) ---

def _enc_file_path(file_id: str) -> Path:
    if not _SAFE_FILE_ID_RE.match(file_id or ""):
        raise HTTPException(status_code=400, detail="Identificador de arquivo inválido.")
    return VAULT_ENC_DIR / f"{file_id}.s9enc"


def _read_header_versioned(fp: Path, key: bytes) -> Tuple[int, int, bytes, int, Dict[str, Any]]:
    """Retorna (version, chunk_size, body_base_nonce, body_offset, meta_dict)."""
    with fp.open("rb") as fh:
        magic = fh.read(5)
        if len(magic) < 5:
            raise ValueError("Arquivo criptografado truncado")
        if magic == _MAGIC_V2:
            rest = fh.read(_HEADER_PREFIX_SIZE_V2 - 5)
            if len(rest) < (_HEADER_PREFIX_SIZE_V2 - 5):
                raise ValueError("Arquivo criptografado S9VT2 truncado")
            _m, chunk_size, body_base_nonce, meta_nonce, meta_len = struct.unpack(
                _HEADER_PREFIX_FMT_V2, magic + rest
            )
            meta_ct = fh.read(meta_len)
            if len(meta_ct) < meta_len:
                raise ValueError("Cabeçalho S9VT2 truncado")
            aes = AESGCM(key)
            meta_raw = aes.decrypt(meta_nonce, meta_ct, _META_AAD_V2)
            meta = json.loads(meta_raw.decode("utf-8"))
            return 2, chunk_size, body_base_nonce, fh.tell(), meta
        if magic == _MAGIC:
            rest = fh.read(_HEADER_PREFIX_SIZE - 5)
            if len(rest) < (_HEADER_PREFIX_SIZE - 5):
                raise ValueError("Arquivo criptografado S9VT1 truncado")
            _m, chunk_size, base_nonce, meta_len = struct.unpack(
                _HEADER_PREFIX_FMT, magic + rest
            )
            meta_ct = fh.read(meta_len)
            if len(meta_ct) < meta_len:
                raise ValueError("Cabeçalho S9VT1 truncado")
            aes = AESGCM(key)
            meta_raw = aes.decrypt(base_nonce, meta_ct, _META_AAD)
            meta = json.loads(meta_raw.decode("utf-8"))
            return 1, chunk_size, base_nonce, fh.tell(), meta
        raise ValueError("Formato S9VT inválido")


def _read_header(fp: Path, key: bytes) -> Tuple[int, bytes, int, Dict[str, Any]]:
    """Retorna (chunk_size, body_base_nonce, body_offset, meta_dict)."""
    _ver, chunk_size, body_base_nonce, body_offset, meta = _read_header_versioned(fp, key)
    return chunk_size, body_base_nonce, body_offset, meta


def _encode_header(
    chunk_size: int,
    body_base_nonce: bytes,
    meta: Dict[str, Any],
    key: bytes,
    meta_nonce: Optional[bytes] = None,
) -> bytes:
    """Sempre grava no formato S9VT2 com nonce exclusivo para os metadados."""
    aes = AESGCM(key)
    m_nonce = meta_nonce if (meta_nonce is not None and len(meta_nonce) == _NONCE_SIZE) else os.urandom(_NONCE_SIZE)
    meta_raw = json.dumps(meta, ensure_ascii=False).encode("utf-8")
    meta_ct = aes.encrypt(m_nonce, meta_raw, _META_AAD_V2)
    prefix = struct.pack(
        _HEADER_PREFIX_FMT_V2, _MAGIC_V2, chunk_size, body_base_nonce, m_nonce, len(meta_ct)
    )
    return prefix + meta_ct


def _reencrypt_file_to_v2(
    fp: Path, key: bytes, meta_override: Optional[Dict[str, Any]] = None
) -> Dict[str, Any]:
    """Recifra um arquivo S9VT1/S9VT2 para um novo S9VT2 com nonces independentes novos."""
    _ver, chunk_size, old_base_nonce, body_offset, old_meta = _read_header_versioned(fp, key)
    meta = dict(meta_override) if meta_override is not None else dict(old_meta)
    size = int(meta.get("size", 0))
    new_body_nonce = os.urandom(_NONCE_SIZE)
    new_meta_nonce = os.urandom(_NONCE_SIZE)
    aes = AESGCM(key)
    header = _encode_header(_CHUNK_SIZE, new_body_nonce, meta, key, meta_nonce=new_meta_nonce)
    fd, tmp_name = tempfile.mkstemp(prefix=".encv2.", dir=str(VAULT_ENC_DIR))
    try:
        with os.fdopen(fd, "wb") as out_fh:
            out_fh.write(header)
            if size > 0:
                idx = 0
                buf = bytearray()
                for pt in _iter_decrypted_range(fp, key, chunk_size, old_base_nonce, body_offset, 0, size - 1):
                    buf.extend(pt)
                    while len(buf) >= _CHUNK_SIZE:
                        nc = _derive_chunk_nonce(new_body_nonce, idx + 1)
                        out_fh.write(aes.encrypt(nc, bytes(buf[:_CHUNK_SIZE]), struct.pack(">Q", idx)))
                        del buf[:_CHUNK_SIZE]
                        idx += 1
                if buf:
                    nc = _derive_chunk_nonce(new_body_nonce, idx + 1)
                    out_fh.write(aes.encrypt(nc, bytes(buf), struct.pack(">Q", idx)))
            out_fh.flush()
            os.fsync(out_fh.fileno())
        os.chmod(tmp_name, 0o600)
        os.replace(tmp_name, fp)
    finally:
        if os.path.exists(tmp_name):
            try:
                os.unlink(tmp_name)
            except OSError:
                pass
    return meta


def _build_enc_entry(file_id: str, meta: Dict[str, Any]) -> Dict[str, Any]:
    name = meta.get("name", file_id)
    size = int(meta.get("size", 0))
    ext = Path(name).suffix.lower()
    mime = meta.get("mime") or guess_media_type(Path(name))
    is_image = ext in _IMAGE_EXTS or mime.startswith("image/")
    is_video = ext in _VIDEO_EXTS or mime.startswith("video/")
    is_audio = ext in _AUDIO_EXTS or mime.startswith("audio/")
    editable = size <= MAX_EDIT_BYTES and (
        ext in _TEXT_EXTS or mime.startswith("text/")
    )
    return {
        "id": file_id,
        "name": name,
        "size": size,
        "modified": int(meta.get("modified", 0)),
        "mime": mime,
        "is_image": is_image,
        "is_video": is_video,
        "is_audio": is_audio,
        "editable": editable,
    }


def enc_list(key: bytes) -> List[Dict[str, Any]]:
    _ensure_vault_dirs()
    items: List[Dict[str, Any]] = []
    for entry in os.scandir(VAULT_ENC_DIR):
        if not entry.name.endswith(".s9enc"):
            continue
        fid = entry.name[:-6]
        if not _SAFE_FILE_ID_RE.match(fid):
            continue
        try:
            _cs, _bn, _bo, meta = _read_header(Path(entry.path), key)
            items.append(_build_enc_entry(fid, meta))
        except Exception:
            continue
    items.sort(key=lambda x: x["name"].lower())
    return items


def _encrypt_stream_from_iter(filename: str, byte_chunks: Iterator[bytes], key: bytes) -> Dict[str, Any]:
    _ensure_vault_dirs()
    clean_name = _sanitize_name(filename)
    file_id = uuid.uuid4().hex
    dest = _enc_file_path(file_id)
    base_nonce = os.urandom(_NONCE_SIZE)
    aes = AESGCM(key)

    body_fd, body_tmp = tempfile.mkstemp(prefix=".encbody.", dir=str(VAULT_ENC_DIR))
    final_fd = None
    final_tmp = None
    total_plain = 0
    buf = bytearray()
    chunk_idx = 0

    try:
        with os.fdopen(body_fd, "wb") as bf:
            for data in byte_chunks:
                if not data:
                    continue
                buf.extend(data)
                total_plain += len(data)
                while len(buf) >= _CHUNK_SIZE:
                    plain_chunk = bytes(buf[:_CHUNK_SIZE])
                    del buf[:_CHUNK_SIZE]
                    nonce = _derive_chunk_nonce(base_nonce, chunk_idx + 1)
                    aad = struct.pack(">Q", chunk_idx)
                    bf.write(aes.encrypt(nonce, plain_chunk, aad))
                    chunk_idx += 1
            if buf:
                nonce = _derive_chunk_nonce(base_nonce, chunk_idx + 1)
                aad = struct.pack(">Q", chunk_idx)
                bf.write(aes.encrypt(nonce, bytes(buf), aad))
            bf.flush()
            os.fsync(bf.fileno())

        meta = {
            "name": clean_name,
            "size": total_plain,
            "modified": int(time.time()),
            "mime": guess_media_type(Path(clean_name)),
        }
        header = _encode_header(_CHUNK_SIZE, base_nonce, meta, key)

        final_fd, final_tmp = tempfile.mkstemp(prefix=".encfin.", dir=str(VAULT_ENC_DIR))
        with os.fdopen(final_fd, "wb") as ff, open(body_tmp, "rb") as bf:
            final_fd = None
            ff.write(header)
            shutil.copyfileobj(bf, ff, length=256 * 1024)
            ff.flush()
            os.fsync(ff.fileno())
        os.chmod(final_tmp, 0o600)
        os.replace(final_tmp, dest)
        final_tmp = None
    finally:
        if os.path.exists(body_tmp):
            try:
                os.unlink(body_tmp)
            except OSError:
                pass
        if final_fd is not None:
            try:
                os.close(final_fd)
            except OSError:
                pass
        if final_tmp and os.path.exists(final_tmp):
            try:
                os.unlink(final_tmp)
            except OSError:
                pass

    return _build_enc_entry(file_id, meta)


async def enc_upload_stream(filename: str, request: Request, key: bytes) -> Dict[str, Any]:
    _ensure_vault_dirs()
    clean_name = _sanitize_name(filename)
    file_id = uuid.uuid4().hex
    dest = _enc_file_path(file_id)
    base_nonce = os.urandom(_NONCE_SIZE)
    aes = AESGCM(key)

    body_fd, body_tmp = tempfile.mkstemp(prefix=".encbody.", dir=str(VAULT_ENC_DIR))
    final_tmp = None
    total_plain = 0
    buf = bytearray()
    chunk_idx = 0

    try:
        with os.fdopen(body_fd, "wb") as bf:
            async for data in request.stream():
                if not data:
                    continue
                buf.extend(data)
                total_plain += len(data)
                while len(buf) >= _CHUNK_SIZE:
                    plain_chunk = bytes(buf[:_CHUNK_SIZE])
                    del buf[:_CHUNK_SIZE]
                    nonce = _derive_chunk_nonce(base_nonce, chunk_idx + 1)
                    aad = struct.pack(">Q", chunk_idx)
                    bf.write(aes.encrypt(nonce, plain_chunk, aad))
                    chunk_idx += 1
            if buf:
                nonce = _derive_chunk_nonce(base_nonce, chunk_idx + 1)
                aad = struct.pack(">Q", chunk_idx)
                bf.write(aes.encrypt(nonce, bytes(buf), aad))
            bf.flush()
            os.fsync(bf.fileno())

        meta = {
            "name": clean_name,
            "size": total_plain,
            "modified": int(time.time()),
            "mime": guess_media_type(Path(clean_name)),
        }
        header = _encode_header(_CHUNK_SIZE, base_nonce, meta, key)

        final_fd, final_tmp = tempfile.mkstemp(prefix=".encfin.", dir=str(VAULT_ENC_DIR))
        with os.fdopen(final_fd, "wb") as ff, open(body_tmp, "rb") as bf:
            ff.write(header)
            shutil.copyfileobj(bf, ff, length=256 * 1024)
            ff.flush()
            os.fsync(ff.fileno())
        os.chmod(final_tmp, 0o600)
        os.replace(final_tmp, dest)
        final_tmp = None
    finally:
        if os.path.exists(body_tmp):
            try:
                os.unlink(body_tmp)
            except OSError:
                pass
        if final_tmp and os.path.exists(final_tmp):
            try:
                os.unlink(final_tmp)
            except OSError:
                pass

    return _build_enc_entry(file_id, meta)


def _iter_decrypted_range(
    fp: Path, key: bytes, chunk_size: int, base_nonce: bytes, body_offset: int, start: int, end: int
) -> Iterator[bytes]:
    if start > end:
        return
    enc_chunk_size = chunk_size + _GCM_TAG_SIZE
    first_idx = start // chunk_size
    last_idx = end // chunk_size
    aes = AESGCM(key)

    with fp.open("rb") as fh:
        fh.seek(body_offset + first_idx * enc_chunk_size)
        for idx in range(first_idx, last_idx + 1):
            ct = fh.read(enc_chunk_size)
            if not ct:
                break
            nonce = _derive_chunk_nonce(base_nonce, idx + 1)
            aad = struct.pack(">Q", idx)
            pt = aes.decrypt(nonce, ct, aad)
            c_start = idx * chunk_size
            slice_start = max(0, start - c_start)
            slice_end = min(len(pt), (end - c_start) + 1)
            if slice_start < slice_end:
                yield pt[slice_start:slice_end]


def _parse_range_header(range_header: Optional[str], total_size: int) -> Optional[Tuple[int, int]]:
    if not range_header or total_size <= 0:
        return None
    m = re.match(r"bytes=(\d*)-(\d*)", range_header.strip())
    if not m:
        return None
    s_raw, e_raw = m.groups()
    if s_raw == "" and e_raw == "":
        return None
    if s_raw == "":
        suffix = int(e_raw)
        start = max(0, total_size - suffix)
        end = total_size - 1
    else:
        start = int(s_raw)
        end = int(e_raw) if e_raw else total_size - 1
    if start >= total_size or start > end:
        raise HTTPException(status_code=416, detail="Range Not Satisfiable")
    end = min(end, total_size - 1)
    return start, end


def stream_decrypted_response(
    file_id: str, key: bytes, range_header: Optional[str], inline: bool = False
) -> StreamingResponse:
    fp = _enc_file_path(file_id)
    if not fp.is_file():
        raise HTTPException(status_code=404, detail="Arquivo criptografado não encontrado.")
    try:
        chunk_size, base_nonce, body_offset, meta = _read_header(fp, key)
    except Exception:
        raise HTTPException(status_code=500, detail="Falha ao descriptografar cabeçalho.")

    total_size = int(meta.get("size", 0))
    name = meta.get("name", file_id)
    mime = meta.get("mime") or guess_media_type(Path(name))
    byte_range = _parse_range_header(range_header, total_size)

    headers: Dict[str, str] = {"Accept-Ranges": "bytes", "Cache-Control": "no-store"}
    if not inline:
        encoded = urllib.parse.quote(name)
        headers["Content-Disposition"] = f"attachment; filename*=UTF-8''{encoded}"

    if byte_range is not None:
        start, end = byte_range
        headers["Content-Range"] = f"bytes {start}-{end}/{total_size}"
        headers["Content-Length"] = str(end - start + 1)
        status_code = 206
    else:
        start, end = 0, max(0, total_size - 1)
        headers["Content-Length"] = str(total_size)
        status_code = 200

    gen = _iter_decrypted_range(fp, key, chunk_size, base_nonce, body_offset, start, end) if total_size > 0 else iter(())
    return StreamingResponse(gen, status_code=status_code, media_type=mime, headers=headers)


def enc_read_content(file_id: str, key: bytes) -> Dict[str, Any]:
    fp = _enc_file_path(file_id)
    if not fp.is_file():
        raise HTTPException(status_code=404, detail="Arquivo não encontrado.")
    chunk_size, base_nonce, body_offset, meta = _read_header(fp, key)
    size = int(meta.get("size", 0))
    if size > MAX_EDIT_BYTES:
        raise HTTPException(status_code=400, detail="Arquivo maior que 1 MB.")
    raw = b"".join(_iter_decrypted_range(fp, key, chunk_size, base_nonce, body_offset, 0, max(0, size - 1))) if size > 0 else b""
    if b"\x00" in raw[:4096]:
        raise HTTPException(status_code=400, detail="Arquivo binário não editável.")
    return {"id": file_id, "name": meta.get("name", file_id), "size": size, "content": raw.decode("utf-8")}


def enc_write_content(file_id: str, content: str, key: bytes) -> Dict[str, Any]:
    fp = _enc_file_path(file_id)
    if not fp.is_file():
        raise HTTPException(status_code=404, detail="Arquivo não encontrado.")
    _cs, _bn, _bo, old_meta = _read_header(fp, key)
    data = content.encode("utf-8")
    if len(data) > MAX_EDIT_BYTES:
        raise HTTPException(status_code=400, detail="Conteúdo excede 1 MB.")

    base_nonce = os.urandom(_NONCE_SIZE)
    aes = AESGCM(key)
    meta = {
        "name": old_meta.get("name", file_id),
        "size": len(data),
        "modified": int(time.time()),
        "mime": guess_media_type(Path(old_meta.get("name", file_id))),
    }
    header = _encode_header(_CHUNK_SIZE, base_nonce, meta, key)
    fd, tmp_name = tempfile.mkstemp(prefix=".encedit.", dir=str(VAULT_ENC_DIR))
    try:
        with os.fdopen(fd, "wb") as fh:
            fh.write(header)
            idx = 0
            for off in range(0, len(data), _CHUNK_SIZE):
                nonce = _derive_chunk_nonce(base_nonce, idx + 1)
                aad = struct.pack(">Q", idx)
                fh.write(aes.encrypt(nonce, data[off : off + _CHUNK_SIZE], aad))
                idx += 1
            fh.flush()
            os.fsync(fh.fileno())
        os.chmod(tmp_name, 0o600)
        os.replace(tmp_name, fp)
    finally:
        if os.path.exists(tmp_name):
            try:
                os.unlink(tmp_name)
            except OSError:
                pass
    return _build_enc_entry(file_id, meta)


def enc_rename(file_id: str, new_name: str, key: bytes) -> Dict[str, Any]:
    fp = _enc_file_path(file_id)
    if not fp.is_file():
        raise HTTPException(status_code=404, detail="Arquivo não encontrado.")
    clean = _sanitize_name(new_name)
    version, chunk_size, body_base_nonce, body_offset, meta = _read_header_versioned(fp, key)
    meta["name"] = clean
    meta["mime"] = guess_media_type(Path(clean))
    meta["modified"] = int(time.time())
    if version < 2:
        # Legado S9VT1: recifra o arquivo inteiro para S9VT2 eliminando qualquer reuso de nonce
        meta = _reencrypt_file_to_v2(fp, key, meta_override=meta)
        return _build_enc_entry(file_id, meta)
    # S9VT2: gera um novo meta_nonce exclusivo (instantâneo, zero reuso de nonce)
    new_header = _encode_header(
        chunk_size, body_base_nonce, meta, key, meta_nonce=os.urandom(_NONCE_SIZE)
    )
    fd, tmp_name = tempfile.mkstemp(prefix=".encren.", dir=str(VAULT_ENC_DIR))
    try:
        with os.fdopen(fd, "wb") as dst_fh, fp.open("rb") as src_fh:
            dst_fh.write(new_header)
            src_fh.seek(body_offset)
            shutil.copyfileobj(src_fh, dst_fh, length=256 * 1024)
            dst_fh.flush()
            os.fsync(dst_fh.fileno())
        os.chmod(tmp_name, 0o600)
        os.replace(tmp_name, fp)
    finally:
        if os.path.exists(tmp_name):
            try:
                os.unlink(tmp_name)
            except OSError:
                pass
    return _build_enc_entry(file_id, meta)


def enc_migrate_legacy(key: bytes) -> Dict[str, Any]:
    """Migra todos os arquivos S9VT1 da Opção B para S9VT2 com novos nonces independentes."""
    _ensure_vault_dirs()
    migrated = 0
    skipped = 0
    errors: List[str] = []
    for entry in os.scandir(VAULT_ENC_DIR):
        if not entry.name.endswith(".s9enc"):
            continue
        fp = Path(entry.path)
        try:
            with fp.open("rb") as fh:
                magic = fh.read(5)
            if magic == _MAGIC_V2:
                skipped += 1
                continue
            if magic != _MAGIC:
                skipped += 1
                continue
            _reencrypt_file_to_v2(fp, key)
            migrated += 1
        except Exception as exc:
            errors.append(f"{entry.name}: {str(exc)[:120]}")
    return {"migrated": migrated, "skipped": skipped, "errors": errors[:20]}


def enc_delete(file_id: str) -> Dict[str, Any]:
    fp = _enc_file_path(file_id)
    if not fp.is_file():
        raise HTTPException(status_code=404, detail="Arquivo não encontrado.")
    fp.unlink()
    return {"ok": True, "id": file_id}


def enc_batch_delete(file_ids: List[str]) -> Dict[str, Any]:
    deleted = 0
    errors: List[Dict[str, str]] = []
    seen = set()
    for fid in file_ids:
        if fid in seen:
            continue
        seen.add(fid)
        try:
            enc_delete(fid)
            deleted += 1
        except HTTPException as exc:
            errors.append({"path": fid, "error": str(exc.detail)})
        except Exception as exc:
            errors.append({"path": fid, "error": str(exc)[:180]})
    return {"ok": len(errors) == 0, "deleted": deleted, "failed": len(errors), "errors": errors[:20]}


def open_batch_encrypt(paths: List[str], key: bytes, delete_original: bool = True) -> Dict[str, Any]:
    moved = 0
    errors: List[Dict[str, str]] = []
    seen = set()
    for raw_p in paths:
        if raw_p in seen:
            continue
        seen.add(raw_p)
        try:
            encrypt_from_open(raw_p, key, delete_original=delete_original)
            moved += 1
        except HTTPException as exc:
            errors.append({"path": raw_p, "error": str(exc.detail)})
        except Exception as exc:
            errors.append({"path": raw_p, "error": str(exc)[:180]})
    return {"ok": len(errors) == 0, "moved": moved, "failed": len(errors), "errors": errors[:20]}


def enc_batch_decrypt(
    file_ids: List[str],
    key: bytes,
    dest_dir_rel: str = "",
    delete_original: bool = True,
) -> Dict[str, Any]:
    moved = 0
    errors: List[Dict[str, str]] = []
    seen = set()
    for fid in file_ids:
        if fid in seen:
            continue
        seen.add(fid)
        try:
            decrypt_to_open(fid, key, delete_encrypted=delete_original, dest_rel_dir=dest_dir_rel)
            moved += 1
        except HTTPException as exc:
            errors.append({"path": fid, "error": str(exc.detail)})
        except Exception as exc:
            errors.append({"path": fid, "error": str(exc)[:180]})
    return {"ok": len(errors) == 0, "moved": moved, "failed": len(errors), "errors": errors[:20]}


# --- Transferências A <-> B ---

def encrypt_from_open(rel_path: str, key: bytes, delete_original: bool = True) -> Dict[str, Any]:
    src = _resolve_open_path(rel_path)
    if not src.is_file():
        raise HTTPException(status_code=404, detail="Arquivo de origem não encontrado no espaço isolado.")

    def _file_iter() -> Iterator[bytes]:
        with src.open("rb") as fh:
            while True:
                b = fh.read(_CHUNK_SIZE)
                if not b:
                    break
                yield b

    entry = _encrypt_stream_from_iter(src.name, _file_iter(), key)
    if delete_original:
        src.unlink()
    return entry


def open_list_dirs() -> List[str]:
    _ensure_vault_dirs()
    dirs = [""]
    for root, subdirs, _files in os.walk(VAULT_OPEN_DIR):
        subdirs.sort(key=str.lower)
        rel_root = _to_rel(Path(root))
        depth = 0 if not rel_root else rel_root.count("/") + 1
        if depth >= 3:
            subdirs[:] = []
            continue
        for sd in subdirs:
            if sd.startswith("."):
                continue
            dirs.append(f"{rel_root}/{sd}" if rel_root else sd)
    return dirs


def decrypt_to_open(
    file_id: str,
    key: bytes,
    delete_encrypted: bool = False,
    dest_rel_dir: str = "",
) -> Dict[str, Any]:
    fp = _enc_file_path(file_id)
    if not fp.is_file():
        raise HTTPException(status_code=404, detail="Arquivo criptografado não encontrado.")
    dest_dir = _resolve_open_path(dest_rel_dir)
    if not dest_dir.is_dir():
        raise HTTPException(status_code=404, detail="Pasta de destino não encontrada no Espaço Isolado.")
    chunk_size, base_nonce, body_offset, meta = _read_header(fp, key)
    size = int(meta.get("size", 0))
    name = _sanitize_name(meta.get("name", file_id))
    dest = dest_dir / name
    if dest.exists():
        dest = dest_dir / f"{dest.stem}_{file_id[:6]}{dest.suffix}"
    fd, tmp_name = tempfile.mkstemp(prefix=".vdec.", dir=str(dest_dir))
    try:
        with os.fdopen(fd, "wb") as fh:
            if size > 0:
                for chunk in _iter_decrypted_range(fp, key, chunk_size, base_nonce, body_offset, 0, size - 1):
                    fh.write(chunk)
            fh.flush()
            os.fsync(fh.fileno())
        os.chmod(tmp_name, 0o600)
        os.replace(tmp_name, dest)
        enqueue_auto_cache_file(dest, cache_dir=VAULT_CACHE_DIR, file_mode=0o600)
    except Exception:
        if os.path.exists(tmp_name):
            os.unlink(tmp_name)
        raise
    if delete_encrypted:
        fp.unlink()
    return {"ok": True, "path": _to_rel(dest), "name": dest.name, "size": size}


def _unique_dest_path(dest_dir: Path, name: str, is_dir: bool) -> Path:
    candidate = dest_dir / name
    if not candidate.exists() and not candidate.is_symlink():
        return candidate
    suffix = uuid.uuid4().hex[:6]
    if is_dir:
        return dest_dir / f"{name}_{suffix}"
    p = Path(name)
    return dest_dir / f"{p.stem}_{suffix}{p.suffix}"


def _chmod_tree(path: Path, dir_mode: int, file_mode: int) -> None:
    try:
        if path.is_symlink():
            return
        if path.is_dir():
            os.chmod(path, dir_mode)
            for root, dirs, files in os.walk(path):
                rp = Path(root)
                for d in dirs:
                    dp = rp / d
                    if not dp.is_symlink():
                        try:
                            os.chmod(dp, dir_mode)
                        except OSError:
                            pass
                for f in files:
                    fp = rp / f
                    if not fp.is_symlink():
                        try:
                            os.chmod(fp, file_mode)
                        except OSError:
                            pass
        elif path.is_file():
            os.chmod(path, file_mode)
    except OSError:
        pass


def import_from_server(
    source_path: Path,
    target_mode: str,
    key: bytes,
    dest_rel_dir: str = "",
    delete_original: bool = True,
) -> Dict[str, Any]:
    _ensure_vault_dirs()
    if not source_path.exists() and not source_path.is_symlink():
        raise HTTPException(status_code=404, detail="Item de origem não encontrado no servidor.")
    if source_path.is_symlink():
        raise HTTPException(status_code=400, detail="Links simbólicos não são suportados na importação para o Cofre.")
    if _is_forbidden(source_path):
        raise HTTPException(status_code=403, detail="Acesso a este caminho é bloqueado.")

    if target_mode == "open":
        dest_dir = _resolve_open_path(dest_rel_dir)
        if not dest_dir.is_dir():
            raise HTTPException(status_code=404, detail="Pasta de destino não encontrada no Espaço Isolado.")
        clean_name = _sanitize_name(source_path.name)
        is_dir = source_path.is_dir()
        final_dst = _unique_dest_path(dest_dir, clean_name, is_dir)
        try:
            if delete_original:
                shutil.move(str(source_path), str(final_dst))
            elif is_dir:
                shutil.copytree(source_path, final_dst)
            else:
                shutil.copy2(source_path, final_dst)
        except PermissionError:
            raise HTTPException(status_code=403, detail="Sem permissão para mover/copiar este item.")
        except Exception as exc:
            raise HTTPException(status_code=500, detail=f"Erro ao importar para o Cofre: {exc}")
        _chmod_tree(final_dst, 0o700, 0o600)
        if final_dst.is_dir():
            enqueue_auto_cache_folder(final_dst, cache_dir=VAULT_CACHE_DIR, file_mode=0o600)
        elif final_dst.is_file():
            enqueue_auto_cache_file(final_dst, cache_dir=VAULT_CACHE_DIR, file_mode=0o600)
        return {
            "ok": True,
            "mode": "open",
            "path": _to_rel(final_dst),
            "name": final_dst.name,
            "is_dir": final_dst.is_dir(),
            "moved": delete_original,
        }

    if target_mode == "encrypted":
        if source_path.is_dir():
            raise HTTPException(
                status_code=400,
                detail="O modo AES-256 aceita arquivos individuais. Para pastas, importe para o Espaço Isolado (Opção A).",
            )
        if not source_path.is_file():
            raise HTTPException(status_code=400, detail="O item de origem não é um arquivo regular.")

        def _chunks() -> Iterator[bytes]:
            with source_path.open("rb") as fh:
                while True:
                    b = fh.read(_CHUNK_SIZE)
                    if not b:
                        break
                    yield b

        try:
            entry = _encrypt_stream_from_iter(source_path.name, _chunks(), key)
        except PermissionError:
            raise HTTPException(status_code=403, detail="Sem permissão para ler este arquivo.")
        except Exception as exc:
            raise HTTPException(status_code=500, detail=f"Erro ao criptografar arquivo: {exc}")

        if delete_original:
            try:
                source_path.unlink()
            except OSError as exc:
                raise HTTPException(
                    status_code=500,
                    detail=f"Arquivo criptografado no Cofre, mas não foi possível remover o original: {exc}",
                )
        return {
            "ok": True,
            "mode": "encrypted",
            "id": entry["id"],
            "name": entry["name"],
            "size": entry["size"],
            "moved": delete_original,
        }

    raise HTTPException(status_code=400, detail="Modo de destino do Cofre inválido.")


def export_to_server(
    source_mode: str,
    source_id: str,
    dest_dir: Path,
    key: bytes,
    delete_vault_item: bool = False,
) -> Dict[str, Any]:
    _ensure_vault_dirs()
    if not dest_dir.exists() or not dest_dir.is_dir():
        raise HTTPException(status_code=404, detail="Pasta de destino não encontrada no servidor.")
    if _is_forbidden(dest_dir):
        raise HTTPException(status_code=403, detail="Destino protegido.")

    if source_mode == "open":
        src = _resolve_open_path(source_id)
        if src == VAULT_OPEN_DIR or not src.exists():
            raise HTTPException(status_code=404, detail="Item não encontrado no Espaço Isolado.")
        is_dir = src.is_dir()
        clean_name = _sanitize_name(src.name)
        final_dst = _unique_dest_path(dest_dir, clean_name, is_dir)
        if _is_forbidden(final_dst):
            raise HTTPException(status_code=403, detail="Destino protegido.")
        try:
            if delete_vault_item:
                shutil.move(str(src), str(final_dst))
            elif is_dir:
                shutil.copytree(src, final_dst)
            else:
                shutil.copy2(src, final_dst)
        except PermissionError:
            raise HTTPException(status_code=403, detail="Sem permissão para gravar na pasta de destino.")
        except Exception as exc:
            raise HTTPException(status_code=500, detail=f"Erro ao exportar do Cofre: {exc}")
        _chmod_tree(final_dst, 0o755, 0o644)
        return {
            "ok": True,
            "path": str(final_dst),
            "name": final_dst.name,
            "is_dir": final_dst.is_dir(),
            "moved": delete_vault_item,
        }

    if source_mode == "encrypted":
        fp = _enc_file_path(source_id)
        if not fp.is_file():
            raise HTTPException(status_code=404, detail="Arquivo criptografado não encontrado.")
        chunk_size, base_nonce, body_offset, meta = _read_header(fp, key)
        size = int(meta.get("size", 0))
        clean_name = _sanitize_name(meta.get("name", source_id))
        final_dst = _unique_dest_path(dest_dir, clean_name, False)
        if _is_forbidden(final_dst):
            raise HTTPException(status_code=403, detail="Destino protegido.")
        fd, tmp_name = tempfile.mkstemp(prefix=".vexp.", dir=str(dest_dir))
        try:
            with os.fdopen(fd, "wb") as fh:
                if size > 0:
                    for chunk in _iter_decrypted_range(fp, key, chunk_size, base_nonce, body_offset, 0, size - 1):
                        fh.write(chunk)
                fh.flush()
                os.fsync(fh.fileno())
            os.chmod(tmp_name, 0o644)
            os.replace(tmp_name, final_dst)
        except PermissionError:
            if os.path.exists(tmp_name):
                os.unlink(tmp_name)
            raise HTTPException(status_code=403, detail="Sem permissão para gravar na pasta de destino.")
        except Exception as exc:
            if os.path.exists(tmp_name):
                os.unlink(tmp_name)
            raise HTTPException(status_code=500, detail=f"Erro ao descriptografar para o servidor: {exc}")
        if delete_vault_item:
            try:
                fp.unlink()
            except OSError:
                pass
        return {
            "ok": True,
            "path": str(final_dst),
            "name": final_dst.name,
            "size": size,
            "moved": delete_vault_item,
        }

    raise HTTPException(status_code=400, detail="Modo de origem do Cofre inválido.")


def change_vault_password(
    username: str,
    current_password: str,
    new_password: str,
    session_id: str = "",
) -> Dict[str, Any]:
    cfg = _load_config()
    if not cfg:
        raise HTTPException(status_code=400, detail="Cofre ainda não configurado.")
    old_iters = int(cfg.get("kdf_iters") or _LEGACY_PBKDF2_ITERS)
    actual = _derive_bytes(current_password, cfg["verifier_salt"], old_iters).hex()
    if not hmac.compare_digest(actual, cfg["verifier_hash"]):
        raise HTTPException(status_code=403, detail="Senha atual do Cofre incorreta.")
    if len(new_password or "") < 4:
        raise HTTPException(status_code=400, detail="A nova senha deve ter pelo menos 4 caracteres.")

    old_key = _derive_bytes(current_password, cfg["enc_salt"], old_iters)
    new_v_salt = secrets.token_hex(16)
    new_e_salt = secrets.token_hex(16)
    new_key = _derive_bytes(new_password, new_e_salt, _PBKDF2_ITERS)

    # Re-criptografa todos os arquivos *.s9enc para temporários antes de trocar
    swaps: List[Tuple[Path, Path]] = []
    try:
        for entry in os.scandir(VAULT_ENC_DIR):
            if not entry.name.endswith(".s9enc"):
                continue
            fp = Path(entry.path)
            chunk_size, base_nonce, body_offset, meta = _read_header(fp, old_key)
            size = int(meta.get("size", 0))
            new_nonce = os.urandom(_NONCE_SIZE)
            aes_new = AESGCM(new_key)
            header = _encode_header(_CHUNK_SIZE, new_nonce, meta, new_key)
            fd, tmp_name = tempfile.mkstemp(prefix=".reenc.", dir=str(VAULT_ENC_DIR))
            with os.fdopen(fd, "wb") as out_fh:
                out_fh.write(header)
                if size > 0:
                    idx = 0
                    buf = bytearray()
                    for pt in _iter_decrypted_range(fp, old_key, chunk_size, base_nonce, body_offset, 0, size - 1):
                        buf.extend(pt)
                        while len(buf) >= _CHUNK_SIZE:
                            nc = _derive_chunk_nonce(new_nonce, idx + 1)
                            out_fh.write(aes_new.encrypt(nc, bytes(buf[:_CHUNK_SIZE]), struct.pack(">Q", idx)))
                            del buf[:_CHUNK_SIZE]
                            idx += 1
                    if buf:
                        nc = _derive_chunk_nonce(new_nonce, idx + 1)
                        out_fh.write(aes_new.encrypt(nc, bytes(buf), struct.pack(">Q", idx)))
                out_fh.flush()
                os.fsync(out_fh.fileno())
            os.chmod(tmp_name, 0o600)
            swaps.append((Path(tmp_name), fp))

        for tmp_p, dst_p in swaps:
            os.replace(tmp_p, dst_p)
    except Exception as exc:
        for tmp_p, _dst_p in swaps:
            if tmp_p.exists():
                try:
                    tmp_p.unlink()
                except OSError:
                    pass
        raise HTTPException(status_code=500, detail=f"Falha ao re-criptografar o Cofre: {exc}")

    cfg["verifier_salt"] = new_v_salt
    cfg["verifier_hash"] = _derive_bytes(new_password, new_v_salt, _PBKDF2_ITERS).hex()
    cfg["enc_salt"] = new_e_salt
    cfg["kdf_iters"] = _PBKDF2_ITERS
    _save_config(cfg)

    with _LOCK:
        _SESSIONS.clear()
        if session_id:
            _SESSIONS[session_id] = {
                "username": username.lower(),
                "key": new_key,
                "last_activity": time.monotonic(),
            }
    return get_status(username, session_id)
