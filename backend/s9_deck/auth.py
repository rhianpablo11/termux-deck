import base64
import hashlib
import hmac
import re
import secrets
import threading
import time
from typing import Any, Callable, Dict, List, Optional, Tuple

from fastapi import HTTPException, Request

from .config import AUTH_FILE, DECK_DIR, load_json, save_json_atomic

COOKIE_NAME = "s9_deck_session"
SESSION_TTL_SECONDS = 7 * 24 * 3600
_PBKDF2_ITERATIONS = 600_000
_LEGACY_PBKDF2_ITERATIONS = 120_000
SETUP_CODE_FILE = (DECK_DIR / ".setup_code").resolve()
_USERNAME_RE = re.compile(r"^[a-zA-Z0-9._-]{2,32}$")

_RATE_LOCK = threading.Lock()
_FAILED_ATTEMPTS: Dict[str, List[float]] = {}
_MAX_FAILS = 10
_FAIL_WINDOW = 300.0

ALL_ADMIN_PERMISSIONS: Dict[str, Any] = {
    "dashboard": True,
    "services": True,
    "cinema": True,
    "downloader": True,
    "torrents": True,
    "files": True,
    "music": True,
    "files_scope": "full",  # "media" | "custom" | "full"
    "files_root": None,
    "terminal": True,
    "logs": True,
    "vault": True,
    "system": True,
    "advanced_settings": True,
}

DEFAULT_USER_PERMISSIONS: Dict[str, Any] = {
    "dashboard": True,
    "services": False,
    "cinema": True,
    "downloader": False,
    "torrents": False,
    "files": True,
    "music": True,
    "files_scope": "media",
    "files_root": None,
    "terminal": False,
    "logs": False,
    "vault": False,
    "system": False,
    "advanced_settings": False,
}

_PERM_BOOL_KEYS = (
    "dashboard",
    "services",
    "cinema",
    "downloader",
    "torrents",
    "files",
    "music",
    "terminal",
    "logs",
    "vault",
    "system",
    "advanced_settings",
)


def _validate_custom_root(raw: Optional[str]) -> Optional[str]:
    if not raw or not str(raw).strip():
        return None
    from pathlib import Path
    from .config import DECK_DIR

    p = Path(str(raw).strip()).expanduser().resolve()
    s = str(p)
    deck_str = str(DECK_DIR.resolve())
    forbidden_prefixes = (
        deck_str,
        "/data/data/com.termux/files/usr",
        "/proc",
        "/sys",
        "/dev",
    )
    if s == "/":
        return None
    for pref in forbidden_prefixes:
        if s == pref or s.startswith(pref + "/"):
            raise HTTPException(
                status_code=400,
                detail=f"Pasta dedicada não pode apontar para área protegida ({pref}).",
            )
    return s


def normalize_permissions(perms: Optional[Dict[str, Any]], role: str = "user") -> Dict[str, Any]:
    if role == "admin":
        return dict(ALL_ADMIN_PERMISSIONS)
    src = perms if isinstance(perms, dict) else {}
    out = dict(DEFAULT_USER_PERMISSIONS)
    for k in _PERM_BOOL_KEYS:
        if k in src:
            out[k] = bool(src[k])
    # Retrocompatibilidade: contas criadas antes da aba 'music' herdam acesso de 'files'
    if "music" not in src:
        out["music"] = bool(out.get("files"))
    scope = src.get("files_scope", out["files_scope"])
    if scope not in ("full", "media", "custom"):
        scope = "media"
    if scope == "custom":
        validated = _validate_custom_root(src.get("files_root"))
        if validated:
            out["files_scope"] = "custom"
            out["files_root"] = validated
        else:
            out["files_scope"] = "media"
            out["files_root"] = None
    else:
        out["files_scope"] = scope
        out["files_root"] = None
    return out


def _hash_password(password: str, salt_hex: str, iterations: int = _PBKDF2_ITERATIONS) -> str:
    salt = bytes.fromhex(salt_hex)
    digest = hashlib.pbkdf2_hmac(
        "sha256", password.encode("utf-8"), salt, int(iterations)
    )
    return digest.hex()


def is_setup_code_required() -> bool:
    if is_configured():
        return False
    try:
        return SETUP_CODE_FILE.is_file() and bool(SETUP_CODE_FILE.read_text(encoding="utf-8").strip())
    except OSError:
        return False


def scaffold_user_workspace(root_dir, include_subfolders: bool = True) -> None:
    from pathlib import Path
    import os

    root = Path(root_dir).expanduser().resolve()
    root.mkdir(parents=True, exist_ok=True)
    try:
        os.chmod(root, 0o700)
    except OSError:
        pass
    if include_subfolders:
        for rel in ("Downloads", "media/filmes", "media/series", "media/musicas"):
            sub = root / rel
            sub.mkdir(parents=True, exist_ok=True)
            try:
                os.chmod(sub, 0o700)
            except OSError:
                pass


def _load_auth() -> Dict[str, Any]:
    """Carrega ~/.s9-deck/auth.json fresco (sem cache) migrando v1 -> v2 automaticamente."""
    data = load_json(AUTH_FILE, None)
    if not isinstance(data, dict):
        default = {
            "version": 2,
            "session_secret": secrets.token_hex(32),
            "users": {},
        }
        save_json_atomic(AUTH_FILE, default, mode=0o600)
        return default

    changed = False
    if not data.get("session_secret"):
        data["session_secret"] = secrets.token_hex(32)
        changed = True

    # Migração automática do formato v1 (conta única) para v2 (multi-usuário RBAC)
    if data.get("version") != 2 or "users" not in data or not isinstance(data.get("users"), dict):
        users: Dict[str, Dict[str, Any]] = {}
        pw_hash = data.get("password_hash") or data.get("pin_hash") or ""
        salt = data.get("salt") or ""
        uname = (data.get("username") or "admin").strip()
        if pw_hash and salt and uname:
            key = uname.lower()
            users[key] = {
                "username": uname,
                "role": "admin",
                "salt": salt,
                "password_hash": pw_hash,
                "permissions": dict(ALL_ADMIN_PERMISSIONS),
            }
        migrated = {
            "version": 2,
            "session_secret": data["session_secret"],
            "users": users,
        }
        save_json_atomic(AUTH_FILE, migrated, mode=0o600)
        return migrated

    # Garante normalização de permissões para todos os usuários
    for key, u in list(data["users"].items()):
        if not isinstance(u, dict):
            continue
        role = u.get("role", "user")
        if role not in ("admin", "user"):
            role = "user"
            u["role"] = role
            changed = True
        norm = normalize_permissions(u.get("permissions"), role=role)
        if u.get("permissions") != norm:
            u["permissions"] = norm
            changed = True
        if not u.get("username"):
            u["username"] = key
            changed = True

    if changed:
        save_json_atomic(AUTH_FILE, data, mode=0o600)
    return data


def _sanitize_user(u: Dict[str, Any]) -> Dict[str, Any]:
    role = u.get("role", "user")
    return {
        "username": u["username"],
        "role": role,
        "permissions": normalize_permissions(u.get("permissions"), role=role),
    }


def _find_user(data: Dict[str, Any], username: str) -> Optional[Tuple[str, Dict[str, Any]]]:
    target = (username or "").strip().lower()
    if not target:
        return None
    users = data.get("users", {})
    if target in users:
        return target, users[target]
    for k, u in users.items():
        if (u.get("username") or "").strip().lower() == target:
            return k, u
    return None


def is_configured() -> bool:
    data = _load_auth()
    users = data.get("users", {})
    return any(bool(u.get("password_hash") and u.get("salt")) for u in users.values())


def _client_ip(request: Request) -> str:
    peer = request.client.host if request.client else "unknown"
    # Só confia em X-Forwarded-For quando a conexão vem de um proxy reverso local
    if peer in ("127.0.0.1", "::1"):
        fwd = request.headers.get("x-forwarded-for")
        if fwd:
            return fwd.split(",")[0].strip()
    return peer


def check_rate_limit(request: Request) -> None:
    ip = _client_ip(request)
    now = time.monotonic()
    with _RATE_LOCK:
        attempts = [t for t in _FAILED_ATTEMPTS.get(ip, []) if (now - t) < _FAIL_WINDOW]
        _FAILED_ATTEMPTS[ip] = attempts
        if len(attempts) >= _MAX_FAILS:
            raise HTTPException(
                status_code=429,
                detail="Muitas tentativas inválidas. Aguarde 5 minutos e tente novamente.",
            )


def record_login_failure(request: Request) -> None:
    ip = _client_ip(request)
    now = time.monotonic()
    with _RATE_LOCK:
        attempts = [t for t in _FAILED_ATTEMPTS.get(ip, []) if (now - t) < _FAIL_WINDOW]
        attempts.append(now)
        _FAILED_ATTEMPTS[ip] = attempts


def clear_login_failures(request: Request) -> None:
    ip = _client_ip(request)
    with _RATE_LOCK:
        _FAILED_ATTEMPTS.pop(ip, None)


def verify_credentials(username: str, password: str) -> Optional[Dict[str, Any]]:
    data = _load_auth()
    found = _find_user(data, username)
    if not found:
        return None
    key, u = found
    salt_hex = u.get("salt") or ""
    expected_hash = u.get("password_hash") or ""
    if not salt_hex or not expected_hash:
        return None
    iters = int(u.get("kdf_iters") or _LEGACY_PBKDF2_ITERATIONS)
    if not hmac.compare_digest(_hash_password(password, salt_hex, iters), expected_hash):
        return None
    # Migração transparente para PBKDF2 600k no login bem-sucedido
    if iters < _PBKDF2_ITERATIONS:
        new_salt = secrets.token_hex(16)
        u["salt"] = new_salt
        u["password_hash"] = _hash_password(password, new_salt, _PBKDF2_ITERATIONS)
        u["kdf_iters"] = _PBKDF2_ITERATIONS
        data["users"][key] = u
        save_json_atomic(AUTH_FILE, data, mode=0o600)
    return _sanitize_user(u)


def verify_user_password(username: str, password: str) -> bool:
    if not username or not password:
        return False
    return verify_credentials(username, password) is not None


def create_session_token(username: Optional[str] = None) -> str:
    data = _load_auth()
    if username is None:
        # Compatibilidade para testes internos: pega primeiro admin
        for u in data.get("users", {}).values():
            if u.get("role") == "admin":
                username = u["username"]
                break
        if not username and data.get("users"):
            username = next(iter(data["users"].values()))["username"]
    if not username:
        raise RuntimeError("Nenhum usuário configurado para criar sessão")
    found = _find_user(data, username)
    tv = int(found[1].get("token_version", 1)) if found else 1
    secret = data["session_secret"].encode("utf-8")
    exp = int(time.time()) + SESSION_TTL_SECONDS
    nonce = secrets.token_hex(8)
    payload = f"{exp}.{username}.{nonce}.{tv}".encode("utf-8")
    b64_payload = base64.urlsafe_b64encode(payload).rstrip(b"=").decode("ascii")
    sig = hmac.new(secret, b64_payload.encode("ascii"), hashlib.sha256).hexdigest()
    return f"{b64_payload}.{sig}"


def verify_session_token(token: str) -> Optional[str]:
    if not token or "." not in token:
        return None
    try:
        b64_payload, sig = token.rsplit(".", 1)
        data = _load_auth()
        secret = data["session_secret"].encode("utf-8")
        expected_sig = hmac.new(
            secret, b64_payload.encode("ascii"), hashlib.sha256
        ).hexdigest()
        if not hmac.compare_digest(sig, expected_sig):
            return None
        padded = b64_payload + "=" * (-len(b64_payload) % 4)
        payload = base64.urlsafe_b64decode(padded).decode("utf-8")
        parts = payload.split(".")
        if len(parts) < 3:
            return None
        exp_str, username, _nonce = parts[0], parts[1], parts[2]
        token_tv = int(parts[3]) if len(parts) >= 4 else 1
        if int(exp_str) <= int(time.time()):
            return None
        found = _find_user(data, username)
        if not found:
            return None
        user_tv = int(found[1].get("token_version", 1))
        if token_tv != user_tv:
            return None
        return found[1]["username"]
    except Exception:
        return None


def get_user_from_cookie(cookie_val: Optional[str]) -> Optional[Dict[str, Any]]:
    if not cookie_val:
        return None
    username = verify_session_token(cookie_val)
    if not username:
        return None
    data = _load_auth()
    found = _find_user(data, username)
    if not found:
        return None
    return _sanitize_user(found[1])


def get_current_user(request: Request) -> Dict[str, Any]:
    user = get_user_from_cookie(request.cookies.get(COOKIE_NAME))
    if not user:
        raise HTTPException(status_code=401, detail="Autenticação necessária")
    return user


def is_request_authenticated(request: Request) -> bool:
    return get_user_from_cookie(request.cookies.get(COOKIE_NAME)) is not None


def has_permission(user: Dict[str, Any], *perms: str) -> bool:
    if not user:
        return False
    if user.get("role") == "admin":
        return True
    up = user.get("permissions") or {}
    return any(bool(up.get(p)) for p in perms)


def require_auth(request: Request) -> Dict[str, Any]:
    return get_current_user(request)


def require_admin(request: Request) -> Dict[str, Any]:
    user = get_current_user(request)
    if user.get("role") != "admin":
        raise HTTPException(status_code=403, detail="Acesso restrito a administradores")
    return user


def require_permission(*perms: str) -> Callable[[Request], Dict[str, Any]]:
    def _dep(request: Request) -> Dict[str, Any]:
        user = get_current_user(request)
        if not has_permission(user, *perms):
            raise HTTPException(
                status_code=403, detail="Você não tem permissão para acessar este recurso."
            )
        return user

    return _dep


def _validate_username(username: str) -> str:
    clean = (username or "").strip()
    if not _USERNAME_RE.match(clean):
        raise HTTPException(
            status_code=400,
            detail="Usuário deve ter 2–32 caracteres (letras, números, '.', '_' ou '-').",
        )
    return clean


def _validate_password(password: str) -> str:
    if len(password or "") < 4:
        raise HTTPException(
            status_code=400,
            detail="A senha deve ter pelo menos 4 caracteres.",
        )
    return password


def _count_admins(users: Dict[str, Dict[str, Any]]) -> int:
    return sum(1 for u in users.values() if u.get("role") == "admin")


def setup_initial_account(
    username: str, password: str, setup_code: Optional[str] = None
) -> Dict[str, Any]:
    if is_configured():
        raise HTTPException(
            status_code=409,
            detail="Conta já configurada. Faça login ou use 's9-deck-passwd' no terminal.",
        )
    if SETUP_CODE_FILE.is_file():
        try:
            expected_code = SETUP_CODE_FILE.read_text(encoding="utf-8").strip().upper()
        except OSError:
            expected_code = ""
        if expected_code:
            provided = (setup_code or "").strip().upper()
            if not provided or not hmac.compare_digest(provided, expected_code):
                raise HTTPException(
                    status_code=403,
                    detail="Código de instalação inválido. Verifique o código exibido pelo install.sh no Termux.",
                )
    clean_user = _validate_username(username)
    clean_pass = _validate_password(password)
    salt_hex = secrets.token_hex(16)
    data = {
        "version": 2,
        "session_secret": secrets.token_hex(32),
        "users": {
            clean_user.lower(): {
                "username": clean_user,
                "role": "admin",
                "salt": salt_hex,
                "password_hash": _hash_password(clean_pass, salt_hex, _PBKDF2_ITERATIONS),
                "kdf_iters": _PBKDF2_ITERATIONS,
                "permissions": dict(ALL_ADMIN_PERMISSIONS),
            }
        },
    }
    save_json_atomic(AUTH_FILE, data, mode=0o600)
    try:
        SETUP_CODE_FILE.unlink(missing_ok=True)
    except OSError:
        pass
    return _sanitize_user(data["users"][clean_user.lower()])


def list_users() -> List[Dict[str, Any]]:
    data = _load_auth()
    items = [_sanitize_user(u) for u in data.get("users", {}).values()]
    items.sort(key=lambda u: (0 if u["role"] == "admin" else 1, u["username"].lower()))
    return items


def _maybe_create_custom_root(
    perms: Dict[str, Any], create_flag: bool, scaffold_flag: bool = False
) -> None:
    if not create_flag:
        return
    if perms.get("files_scope") == "custom" and perms.get("files_root"):
        from pathlib import Path
        try:
            scaffold_user_workspace(Path(perms["files_root"]), include_subfolders=scaffold_flag)
        except OSError as exc:
            raise HTTPException(
                status_code=400, detail=f"Não foi possível criar a pasta dedicada: {exc}"
            )


def create_user(
    username: str,
    password: str,
    role: str = "user",
    permissions: Optional[Dict[str, Any]] = None,
    create_files_root: bool = False,
    scaffold_user_dirs: bool = False,
) -> Dict[str, Any]:
    data = _load_auth()
    clean_user = _validate_username(username)
    clean_pass = _validate_password(password)
    clean_role = "admin" if role == "admin" else "user"
    if _find_user(data, clean_user):
        raise HTTPException(status_code=409, detail=f"Usuário '{clean_user}' já existe.")
    norm_perms = normalize_permissions(permissions, role=clean_role)
    _maybe_create_custom_root(norm_perms, create_files_root, scaffold_flag=scaffold_user_dirs)
    salt_hex = secrets.token_hex(16)
    entry = {
        "username": clean_user,
        "role": clean_role,
        "salt": salt_hex,
        "password_hash": _hash_password(clean_pass, salt_hex, _PBKDF2_ITERATIONS),
        "kdf_iters": _PBKDF2_ITERATIONS,
        "permissions": norm_perms,
    }
    data["users"][clean_user.lower()] = entry
    save_json_atomic(AUTH_FILE, data, mode=0o600)
    return _sanitize_user(entry)


def update_user(
    target_username: str,
    role: Optional[str] = None,
    permissions: Optional[Dict[str, Any]] = None,
    new_password: Optional[str] = None,
    create_files_root: bool = False,
    scaffold_user_dirs: bool = False,
) -> Dict[str, Any]:
    data = _load_auth()
    found = _find_user(data, target_username)
    if not found:
        raise HTTPException(status_code=404, detail="Usuário não encontrado.")
    key, u = found

    if role is not None:
        new_role = "admin" if role == "admin" else "user"
        if u.get("role") == "admin" and new_role != "admin" and _count_admins(data["users"]) <= 1:
            raise HTTPException(
                status_code=400, detail="Não é possível remover o último administrador."
            )
        u["role"] = new_role

    if permissions is not None or role is not None:
        norm_perms = normalize_permissions(
            permissions if permissions is not None else u.get("permissions"),
            role=u["role"],
        )
        _maybe_create_custom_root(norm_perms, create_files_root, scaffold_flag=scaffold_user_dirs)
        u["permissions"] = norm_perms

    if new_password is not None and new_password != "":
        clean_pass = _validate_password(new_password)
        salt_hex = secrets.token_hex(16)
        u["salt"] = salt_hex
        u["password_hash"] = _hash_password(clean_pass, salt_hex, _PBKDF2_ITERATIONS)
        u["kdf_iters"] = _PBKDF2_ITERATIONS
        u["token_version"] = int(u.get("token_version", 1)) + 1

    data["users"][key] = u
    save_json_atomic(AUTH_FILE, data, mode=0o600)
    return _sanitize_user(u)


def delete_user(target_username: str, actor_username: str) -> Dict[str, Any]:
    data = _load_auth()
    found = _find_user(data, target_username)
    if not found:
        raise HTTPException(status_code=404, detail="Usuário não encontrado.")
    key, u = found
    if u["username"].lower() == actor_username.lower():
        raise HTTPException(status_code=400, detail="Você não pode excluir sua própria conta.")
    if u.get("role") == "admin" and _count_admins(data["users"]) <= 1:
        raise HTTPException(status_code=400, detail="Não é possível excluir o último administrador.")
    data["users"].pop(key, None)
    save_json_atomic(AUTH_FILE, data, mode=0o600)
    return {"deleted": True, "username": u["username"]}


def update_own_credentials(
    actor_username: str,
    current_password: str,
    new_username: Optional[str] = None,
    new_password: Optional[str] = None,
) -> Tuple[Dict[str, Any], str]:
    data = _load_auth()
    found = _find_user(data, actor_username)
    if not found:
        raise HTTPException(status_code=404, detail="Usuário não encontrado.")
    old_key, u = found

    cur_iters = int(u.get("kdf_iters") or _LEGACY_PBKDF2_ITERATIONS)
    if not hmac.compare_digest(
        _hash_password(current_password, u["salt"], cur_iters), u["password_hash"]
    ):
        raise HTTPException(status_code=403, detail="Senha atual incorreta.")

    if new_username is not None and new_username.strip():
        clean_user = _validate_username(new_username)
        new_key = clean_user.lower()
        if new_key != old_key and new_key in data["users"]:
            raise HTTPException(status_code=409, detail=f"Usuário '{clean_user}' já está em uso.")
        u["username"] = clean_user
        if new_key != old_key:
            data["users"].pop(old_key, None)
            data["users"][new_key] = u
            old_key = new_key

    if new_password is not None and new_password != "":
        clean_pass = _validate_password(new_password)
        new_salt = secrets.token_hex(16)
        u["salt"] = new_salt
        u["password_hash"] = _hash_password(clean_pass, new_salt, _PBKDF2_ITERATIONS)
        u["kdf_iters"] = _PBKDF2_ITERATIONS
        u["token_version"] = int(u.get("token_version", 1)) + 1

    data["users"][old_key] = u
    data["session_secret"] = secrets.token_hex(32)
    save_json_atomic(AUTH_FILE, data, mode=0o600)
    return _sanitize_user(u), create_session_token(u["username"])
