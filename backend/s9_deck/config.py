import json
import os
import re
import tempfile
from pathlib import Path
from typing import Any, Dict, List

DECK_DIR = Path(os.environ.get("S9_DECK_DIR", "~/.s9-deck")).expanduser()
SERVICES_FILE = DECK_DIR / "services.json"
SECRETS_FILE = DECK_DIR / "secrets.json"
AUTH_FILE = DECK_DIR / "auth.json"
LOGS_DIR = DECK_DIR / "logs"
BIN_DIR = DECK_DIR / "bin"

_ENV_VAR_RE = re.compile(r"\$\{([A-Za-z_][A-Za-z0-9_]*)\}")
_SAFE_SLUG_RE = re.compile(r"^[a-zA-Z0-9_-]{1,64}$")


def ensure_dirs() -> None:
    for d in (DECK_DIR, LOGS_DIR, BIN_DIR):
        d.mkdir(parents=True, exist_ok=True)
        try:
            os.chmod(d, 0o700)
        except OSError:
            pass


def is_safe_slug(value: str) -> bool:
    return bool(_SAFE_SLUG_RE.match(value))


def load_json(path: Path, default: Any) -> Any:
    if not path.exists():
        return default
    try:
        with path.open("r", encoding="utf-8") as fh:
            return json.load(fh)
    except (OSError, json.JSONDecodeError):
        return default


def save_json_atomic(path: Path, data: Any, mode: int = 0o600) -> None:
    ensure_dirs()
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp_name = tempfile.mkstemp(prefix=f".{path.name}.", dir=str(path.parent))
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as fh:
            json.dump(data, fh, indent=2, ensure_ascii=False)
            fh.write("\n")
            fh.flush()
            os.fsync(fh.fileno())
        os.chmod(tmp_name, mode)
        os.replace(tmp_name, path)
        os.chmod(path, mode)
    except Exception:
        if os.path.exists(tmp_name):
            try:
                os.unlink(tmp_name)
            except OSError:
                pass
        raise


def load_services() -> List[Dict[str, Any]]:
    data = load_json(SERVICES_FILE, [])
    return data if isinstance(data, list) else []


def save_services(services: List[Dict[str, Any]]) -> None:
    save_json_atomic(SERVICES_FILE, services, mode=0o600)


def load_secrets() -> Dict[str, str]:
    data = load_json(SECRETS_FILE, {})
    if not isinstance(data, dict):
        return {}
    return {str(k): str(v) for k, v in data.items()}


def resolve_command(command: List[str], secrets: Dict[str, str]) -> List[str]:
    """Substitui placeholders ${KEY} pelos valores reais apenas no momento do spawn."""
    resolved: List[str] = []
    for part in command:
        def _repl(match: re.Match) -> str:
            key = match.group(1)
            return secrets.get(key, match.group(0))

        resolved.append(_ENV_VAR_RE.sub(_repl, part))
    return resolved


def sanitize_command(command: List[str]) -> List[str]:
    """Oculta senhas literais em flags como -P / --password nas respostas da API."""
    sanitized: List[str] = []
    redact_next = False
    secret_flags = {"-P", "--password", "--pass", "--token", "--secret", "--rpc-password"}
    for part in command:
        if redact_next:
            if _ENV_VAR_RE.fullmatch(part):
                sanitized.append(part)
            else:
                sanitized.append("***")
            redact_next = False
            continue
        sanitized.append(part)
        if part in secret_flags:
            redact_next = True
        elif "=" in part:
            flag, val = part.split("=", 1)
            if flag in secret_flags and not _ENV_VAR_RE.fullmatch(val):
                sanitized[-1] = f"{flag}=***"
    return sanitized


def find_frontend_dist() -> Path:
    env_dist = os.environ.get("S9_DECK_FRONTEND_DIST")
    if env_dist:
        return Path(env_dist).expanduser()
    candidates = [
        DECK_DIR / "app" / "frontend" / "dist",
        Path(__file__).resolve().parents[2] / "frontend" / "dist",
    ]
    for c in candidates:
        if c.is_dir():
            return c
    return candidates[0]
