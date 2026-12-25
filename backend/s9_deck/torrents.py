import base64
import json
import threading
import time
import urllib.error
import urllib.request
from pathlib import Path
from typing import Any, Dict, List, Optional

from fastapi import HTTPException

from .config import DECK_DIR, SECRETS_FILE, load_json, load_secrets, save_json_atomic
from .downloader import get_destinations
from .process_manager import process_manager

TRANSMISSION_RPC_URL = "http://127.0.0.1:9091/transmission/rpc"
TRANSMISSION_SETTINGS = Path.home() / ".config" / "transmission-daemon" / "settings.json"
VAULT_OPEN_DIR = (DECK_DIR / "vault" / "open").resolve()
VAULT_TORRENT_AUTO_DB = DECK_DIR / "vault_torrent_auto.json"

_SESSION_LOCK = threading.Lock()
_CACHED_SID: Optional[str] = None
_AUTO_DB_LOCK = threading.RLock()
_AUTO_RUN_LOCK = threading.Lock()

_STATUS_MAP = {
    0: "stopped",
    1: "check_wait",
    2: "check",
    3: "download_wait",
    4: "downloading",
    5: "seed_wait",
    6: "seeding",
}

_TORRENT_FIELDS = [
    "id",
    "hashString",
    "name",
    "status",
    "percentDone",
    "rateDownload",
    "rateUpload",
    "eta",
    "totalSize",
    "sizeWhenDone",
    "downloadedEver",
    "uploadedEver",
    "downloadDir",
    "errorString",
    "peersConnected",
    "peersSendingToUs",
    "peersGettingFromUs",
    "addedDate",
]


def _get_rpc_auth_header() -> Optional[str]:
    cfg = load_json(TRANSMISSION_SETTINGS, {})
    if not isinstance(cfg, dict) or not cfg.get("rpc-authentication-required"):
        return None
    secrets = load_secrets()
    user = secrets.get("TRANSMISSION_RPC_USER") or cfg.get("rpc-username") or ""
    pw = secrets.get("TRANSMISSION_RPC_PASS") or ""
    if not user and not pw:
        return None
    token = base64.b64encode(f"{user}:{pw}".encode("utf-8")).decode("ascii")
    return f"Basic {token}"


def _rpc_call(method: str, arguments: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
    global _CACHED_SID
    payload = json.dumps({"method": method, "arguments": arguments or {}}).encode("utf-8")
    auth_hdr = _get_rpc_auth_header()

    for attempt in range(2):
        headers = {"Content-Type": "application/json"}
        if auth_hdr:
            headers["Authorization"] = auth_hdr
        with _SESSION_LOCK:
            if _CACHED_SID:
                headers["X-Transmission-Session-Id"] = _CACHED_SID

        req = urllib.request.Request(TRANSMISSION_RPC_URL, data=payload, method="POST", headers=headers)
        try:
            with urllib.request.urlopen(req, timeout=8) as resp:
                data = json.loads(resp.read().decode("utf-8"))
                if data.get("result") != "success":
                    raise HTTPException(
                        status_code=502,
                        detail=f"Transmission retornou erro: {data.get('result')}",
                    )
                return data.get("arguments", {})
        except urllib.error.HTTPError as exc:
            if exc.code == 409 and attempt == 0:
                new_sid = exc.headers.get("X-Transmission-Session-Id")
                if new_sid:
                    with _SESSION_LOCK:
                        _CACHED_SID = new_sid
                    continue
            if exc.code == 401:
                raise HTTPException(
                    status_code=401,
                    detail="Credenciais RPC do Transmission não conferem. Reconfigure em Torrents > Segurança.",
                )
            raise HTTPException(
                status_code=502, detail=f"Erro HTTP {exc.code} ao falar com Transmission."
            )
        except (urllib.error.URLError, ConnectionRefusedError, OSError):
            raise HTTPException(
                status_code=503,
                detail="Transmission está parado. Inicie o serviço na aba Dashboard ou Serviços.",
            )

    raise HTTPException(status_code=502, detail="Falha ao negociar sessão RPC com Transmission.")


def _is_in_vault_open(path_str: str) -> bool:
    if not path_str:
        return False
    try:
        rp = Path(path_str).resolve()
        return rp == VAULT_OPEN_DIR or VAULT_OPEN_DIR in rp.parents
    except OSError:
        return False


def _load_auto_encrypt_map() -> Dict[str, Dict[str, Any]]:
    with _AUTO_DB_LOCK:
        data = load_json(VAULT_TORRENT_AUTO_DB, {})
        if not isinstance(data, dict):
            return {}
        return data


def _save_auto_encrypt_map(data: Dict[str, Dict[str, Any]]) -> None:
    with _AUTO_DB_LOCK:
        save_json_atomic(VAULT_TORRENT_AUTO_DB, data, mode=0o600)


def register_auto_encrypt(rpc_result: Dict[str, Any], username: str) -> Optional[str]:
    if not isinstance(rpc_result, dict):
        return None
    item = rpc_result.get("torrent-added") or rpc_result.get("torrent-duplicate")
    if not isinstance(item, dict):
        return None
    h = (item.get("hashString") or "").strip().lower()
    if not h:
        return None
    with _AUTO_DB_LOCK:
        amap = _load_auto_encrypt_map()
        amap[h] = {"requested_by": username, "created_at": int(time.time())}
        _save_auto_encrypt_map(amap)
    return h


def _remove_auto_encrypt_hash(hash_str: Optional[str]) -> None:
    h = (hash_str or "").strip().lower()
    if not h:
        return
    with _AUTO_DB_LOCK:
        amap = _load_auto_encrypt_map()
        if h in amap:
            amap.pop(h, None)
            _save_auto_encrypt_map(amap)


def has_pending_auto_encrypt() -> bool:
    return bool(_load_auto_encrypt_map())


def process_auto_encrypt_queue() -> int:
    """Move torrents concluídos da Opção A para AES-256 (Opção B) quando o Cofre está destrancado."""
    if not _AUTO_RUN_LOCK.acquire(blocking=False):
        return 0
    try:
        auto_map = _load_auto_encrypt_map()
        if not auto_map:
            return 0
        try:
            res = _rpc_call(
                "torrent-get",
                {
                    "fields": [
                        "id",
                        "hashString",
                        "name",
                        "downloadDir",
                        "percentDone",
                        "leftUntilDone",
                        "sizeWhenDone",
                        "status",
                    ]
                },
            )
        except HTTPException:
            return 0

        from . import vault as vault_mod
        from .log_manager import append_log_line

        tor_list = res.get("torrents", [])
        present_hashes = set()
        moved = 0
        dirty_map = False

        for t in tor_list:
            h = (t.get("hashString") or "").strip().lower()
            if not h:
                continue
            present_hashes.add(h)
            entry = auto_map.get(h)
            if not entry:
                continue
            raw_dir = t.get("downloadDir", "")
            if not _is_in_vault_open(raw_dir):
                auto_map.pop(h, None)
                dirty_map = True
                continue
            pct = float(t.get("percentDone", 0.0))
            left = int(t.get("leftUntilDone", 1))
            size_done = int(t.get("sizeWhenDone", 0))
            st_code = int(t.get("status", 0))
            # Aguarda concluir e sair de verificação
            if pct < 1.0 or left != 0 or size_done <= 0 or st_code in (1, 2):
                continue

            key = vault_mod.get_active_key_passive(entry.get("requested_by"))
            if key is None:
                continue

            tid = t.get("id")
            name = t.get("name", "")
            target = (Path(raw_dir) / name).resolve()
            try:
                _rpc_call("torrent-stop", {"ids": [tid]})
                time.sleep(0.3)
                if target.exists():
                    enc_names = vault_mod.encrypt_path_tree(target, key, delete_original=True)
                    _rpc_call("torrent-remove", {"ids": [tid], "delete-local-data": False})
                    append_log_line(
                        "s9-deck",
                        f"[vault-auto] Torrent '{name}' movido para AES-256 ({len(enc_names)} arquivo(s)).",
                    )
                    moved += 1
                else:
                    append_log_line(
                        "s9-deck",
                        f"[vault-auto] Torrent '{name}' concluído, mas caminho não encontrado: {target}",
                    )
                auto_map.pop(h, None)
                dirty_map = True
            except Exception as exc:
                append_log_line(
                    "s9-deck",
                    f"[vault-auto] Erro ao criptografar torrent '{name}': {exc}",
                )

        # Limpa hashes que não existem mais no Transmission
        stale = [h for h in list(auto_map.keys()) if h not in present_hashes]
        for h in stale:
            auto_map.pop(h, None)
            dirty_map = True

        if dirty_map:
            _save_auto_encrypt_map(auto_map)
        return moved
    finally:
        _AUTO_RUN_LOCK.release()


def trigger_auto_encrypt_async() -> None:
    if not has_pending_auto_encrypt():
        return
    threading.Thread(target=process_auto_encrypt_queue, daemon=True).start()


def get_overview(
    can_vault: bool = False,
    vault_unlocked: bool = False,
    vault_configured: bool = False,
) -> Dict[str, Any]:
    sess = _rpc_call("session-get")
    tor_res = _rpc_call("torrent-get", {"fields": _TORRENT_FIELDS})
    raw_list = tor_res.get("torrents", [])
    auto_map = _load_auto_encrypt_map()

    if can_vault and vault_unlocked and auto_map:
        trigger_auto_encrypt_async()

    torrents: List[Dict[str, Any]] = []
    for t in raw_list:
        raw_dir = t.get("downloadDir", "")
        in_vault = _is_in_vault_open(raw_dir)
        # Oculta COMPLETAMENTE torrents do Cofre quando o usuário não tem permissão ou o Cofre está trancado
        if in_vault and (not can_vault or not vault_unlocked):
            continue
        t_hash = (t.get("hashString") or "").strip().lower()
        visible_dir = raw_dir
        torrents.append(
            {
                "id": t.get("id"),
                "name": t.get("name", ""),
                "status": _STATUS_MAP.get(t.get("status", 0), "stopped"),
                "percent": round(float(t.get("percentDone", 0.0)) * 100.0, 1),
                "rate_download": int(t.get("rateDownload", 0)),
                "rate_upload": int(t.get("rateUpload", 0)),
                "eta": int(t.get("eta", -1)),
                "total_size": int(t.get("totalSize", 0)),
                "size_when_done": int(t.get("sizeWhenDone", 0)),
                "downloaded": int(t.get("downloadedEver", 0)),
                "uploaded": int(t.get("uploadedEver", 0)),
                "download_dir": visible_dir,
                "in_vault": in_vault,
                "auto_encrypt": bool(in_vault and t_hash in auto_map),
                "error": t.get("errorString") or None,
                "peers_connected": int(t.get("peersConnected", 0)),
                "peers_sending": int(t.get("peersSendingToUs", 0)),
                "peers_getting": int(t.get("peersGettingFromUs", 0)),
                "added_date": int(t.get("addedDate", 0)),
            }
        )
    torrents.sort(key=lambda x: x["added_date"], reverse=True)

    return {
        "version": sess.get("version"),
        "download_dir": sess.get("download-dir"),
        "limits": {
            "speed_limit_down": int(sess.get("speed-limit-down", 100)),
            "speed_limit_down_enabled": bool(sess.get("speed-limit-down-enabled", False)),
            "speed_limit_up": int(sess.get("speed-limit-up", 100)),
            "speed_limit_up_enabled": bool(sess.get("speed-limit-up-enabled", False)),
            "alt_speed_enabled": bool(sess.get("alt-speed-enabled", False)),
            "download_queue_size": int(sess.get("download-queue-size", 5)),
            "download_queue_enabled": bool(sess.get("download-queue-enabled", True)),
        },
        "destinations": get_destinations(),
        "can_vault": can_vault,
        "vault_unlocked": vault_unlocked,
        "vault_configured": vault_configured,
        "torrents": torrents,
    }


def _prepare_dir(download_dir: Optional[str]) -> Optional[str]:
    if not download_dir or not download_dir.strip():
        return None
    p = Path(download_dir.strip()).expanduser().resolve()
    try:
        p.mkdir(parents=True, exist_ok=True)
    except OSError as exc:
        raise HTTPException(status_code=400, detail=f"Pasta destino inválida: {exc}")
    return str(p)


def add_torrent_url(url: str, download_dir: Optional[str] = None) -> Dict[str, Any]:
    clean = (url or "").strip()
    if not (clean.startswith("magnet:") or clean.startswith("http://") or clean.startswith("https://")):
        raise HTTPException(
            status_code=400, detail="Use um magnet link (magnet:?) ou URL http(s):// de arquivo .torrent."
        )
    args: Dict[str, Any] = {"filename": clean}
    ddir = _prepare_dir(download_dir)
    if ddir:
        args["download-dir"] = ddir
    return _rpc_call("torrent-add", args)


def add_torrent_bytes(raw_bytes: bytes, download_dir: Optional[str] = None) -> Dict[str, Any]:
    if not raw_bytes or len(raw_bytes) > 10 * 1024 * 1024:
        raise HTTPException(status_code=400, detail="Arquivo .torrent inválido ou maior que 10 MB.")
    args: Dict[str, Any] = {"metainfo": base64.b64encode(raw_bytes).decode("ascii")}
    ddir = _prepare_dir(download_dir)
    if ddir:
        args["download-dir"] = ddir
    return _rpc_call("torrent-add", args)


def is_torrent_in_vault(torrent_id: int) -> bool:
    try:
        res = _rpc_call("torrent-get", {"ids": [torrent_id], "fields": ["id", "downloadDir"]})
        for t in res.get("torrents", []):
            if _is_in_vault_open(t.get("downloadDir", "")):
                return True
    except HTTPException:
        pass
    return False


def torrent_action(torrent_id: int, action: str) -> Dict[str, Any]:
    if action in ("remove", "remove_data"):
        try:
            r = _rpc_call("torrent-get", {"ids": [torrent_id], "fields": ["id", "hashString"]})
            for t in r.get("torrents", []):
                _remove_auto_encrypt_hash(t.get("hashString"))
        except HTTPException:
            pass
    if action == "start":
        _rpc_call("torrent-start", {"ids": [torrent_id]})
    elif action == "stop":
        _rpc_call("torrent-stop", {"ids": [torrent_id]})
    elif action == "remove":
        _rpc_call("torrent-remove", {"ids": [torrent_id], "delete-local-data": False})
    elif action == "remove_data":
        _rpc_call("torrent-remove", {"ids": [torrent_id], "delete-local-data": True})
    else:
        raise HTTPException(status_code=400, detail="Ação inválida.")
    return {"ok": True, "id": torrent_id, "action": action}


def update_limits(payload: Dict[str, Any]) -> Dict[str, Any]:
    mapping = {
        "speed_limit_down": "speed-limit-down",
        "speed_limit_down_enabled": "speed-limit-down-enabled",
        "speed_limit_up": "speed-limit-up",
        "speed_limit_up_enabled": "speed-limit-up-enabled",
        "alt_speed_enabled": "alt-speed-enabled",
        "download_queue_size": "download-queue-size",
        "download_queue_enabled": "download-queue-enabled",
    }
    args: Dict[str, Any] = {}
    for k, rpc_key in mapping.items():
        if payload.get(k) is not None:
            args[rpc_key] = payload[k]
    if args:
        _rpc_call("session-set", args)
    return get_overview()["limits"]


def get_security_status() -> Dict[str, Any]:
    cfg = load_json(TRANSMISSION_SETTINGS, {})
    if not isinstance(cfg, dict):
        cfg = {}
    bind_addr = str(cfg.get("rpc-bind-address", "0.0.0.0"))
    return {
        "auth_required": bool(cfg.get("rpc-authentication-required", False)),
        "username": str(cfg.get("rpc-username", "")),
        "local_only": bind_addr in ("127.0.0.1", "localhost", "::1"),
        "rpc_port": int(cfg.get("rpc-port", 9091)),
    }


def configure_security(
    auth_required: bool,
    username: Optional[str] = None,
    password: Optional[str] = None,
    local_only: bool = False,
) -> Dict[str, Any]:
    if not TRANSMISSION_SETTINGS.exists():
        raise HTTPException(status_code=404, detail="settings.json do Transmission não encontrado.")

    secrets = load_secrets()
    clean_user = (username or "").strip()
    clean_pass = password or ""

    if auth_required:
        if not clean_user:
            clean_user = secrets.get("TRANSMISSION_RPC_USER") or "admin"
        if not clean_pass:
            clean_pass = secrets.get("TRANSMISSION_RPC_PASS") or ""
        if len(clean_pass) < 4:
            raise HTTPException(
                status_code=400, detail="Informe uma senha de pelo menos 4 caracteres para o Transmission."
            )

    # CRÍTICO: parar o transmission-daemon ANTES de editar settings.json (senão ele sobrescreve ao sair)
    process_manager.stop_service("transmission")
    time.sleep(0.4)

    cfg = load_json(TRANSMISSION_SETTINGS, {})
    if not isinstance(cfg, dict):
        raise HTTPException(status_code=500, detail="Falha ao ler settings.json do Transmission.")

    cfg["rpc-bind-address"] = "127.0.0.1" if local_only else "0.0.0.0"
    if auth_required:
        cfg["rpc-authentication-required"] = True
        cfg["rpc-username"] = clean_user
        cfg["rpc-password"] = clean_pass  # Transmission faz hash automático no startup
        secrets["TRANSMISSION_RPC_USER"] = clean_user
        secrets["TRANSMISSION_RPC_PASS"] = clean_pass
    else:
        cfg["rpc-authentication-required"] = False
        cfg["rpc-username"] = ""
        secrets.pop("TRANSMISSION_RPC_USER", None)
        secrets.pop("TRANSMISSION_RPC_PASS", None)

    save_json_atomic(TRANSMISSION_SETTINGS, cfg, mode=0o600)
    save_json_atomic(SECRETS_FILE, secrets, mode=0o600)

    global _CACHED_SID
    with _SESSION_LOCK:
        _CACHED_SID = None

    process_manager.start_service("transmission")
    for _ in range(20):
        if process_manager.is_port_open(int(cfg.get("rpc-port", 9091)), timeout=0.25):
            break
        time.sleep(0.25)

    return get_security_status()
