import logging
logger = logging.getLogger(__name__)
import datetime
import importlib.util
import os
import re
import shutil
import signal
import socket
import subprocess
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

import psutil
from fastapi import HTTPException

from .config import (
    load_json,
    load_secrets,
    load_services,
    resolve_command,
    sanitize_command,
    save_secrets,
    save_services,
)
from .log_manager import append_log_line, get_log_path, read_tail, rotate_log_if_needed

_IGNORED_NAMES = {"pgrep", "pkill", "ps", "grep"}
_SHELL_NAMES = {"sh", "bash", "zsh", "dash", "ash", "fish", "login", "su"}
_STARTING_TIMEOUT = 90.0

_KNOWN_SERVICES: List[Dict[str, Any]] = [
    {"id": "sshd", "name": "SSH Server", "ports": (8022, 22), "keywords": ("sshd",), "protocol": "ssh", "url_path": "/", "category": "system", "mode": "exact", "pattern": "sshd", "cmd": ["sshd"]},
    {"id": "transmission", "name": "Transmission", "ports": (9091,), "keywords": ("transmission",), "protocol": "http", "url_path": "/transmission/web/", "category": "media", "mode": "exact", "pattern": "transmission-daemon", "cmd": ["transmission-daemon"]},
    {"id": "jellyfin", "name": "Jellyfin", "ports": (8096,), "keywords": ("jellyfin",), "protocol": "http", "url_path": "/", "category": "cinema", "mode": "exact", "pattern": "jellyfin", "cmd": []},
    {"id": "ftp", "name": "FTP (pyftpdlib)", "ports": (2121,), "keywords": ("pyftpdlib",), "protocol": "ftp", "url_path": "/", "category": "storage", "mode": "cmdline", "pattern": "pyftpdlib", "cmd": []},
    {"id": "syncthing", "name": "Syncthing", "ports": (8384,), "keywords": ("syncthing",), "protocol": "http", "url_path": "/", "category": "storage", "mode": "exact", "pattern": "syncthing", "cmd": ["syncthing", "--no-browser"]},
    {"id": "navidrome", "name": "Navidrome", "ports": (4533,), "keywords": ("navidrome",), "protocol": "http", "url_path": "/", "category": "media", "mode": "exact", "pattern": "navidrome", "cmd": ["navidrome"]},
    {"id": "prowlarr", "name": "Prowlarr", "ports": (9696,), "keywords": ("prowlarr",), "protocol": "http", "url_path": "/", "category": "media", "mode": "cmdline", "pattern": "prowlarr", "cmd": []},
    {"id": "jackett", "name": "Jackett", "ports": (9117,), "keywords": ("jackett",), "protocol": "http", "url_path": "/", "category": "media", "mode": "cmdline", "pattern": "jackett", "cmd": []},
    {"id": "sonarr", "name": "Sonarr", "ports": (8989,), "keywords": ("sonarr",), "protocol": "http", "url_path": "/", "category": "media", "mode": "cmdline", "pattern": "sonarr", "cmd": []},
    {"id": "radarr", "name": "Radarr", "ports": (7878,), "keywords": ("radarr",), "protocol": "http", "url_path": "/", "category": "media", "mode": "cmdline", "pattern": "radarr", "cmd": []},
    {"id": "nginx", "name": "Nginx", "ports": (80, 8080), "keywords": ("nginx",), "protocol": "http", "url_path": "/", "category": "system", "mode": "exact", "pattern": "nginx", "cmd": ["nginx"]},
    {"id": "caddy", "name": "Caddy", "ports": (2019, 80, 443), "keywords": ("caddy",), "protocol": "http", "url_path": "/", "category": "system", "mode": "exact", "pattern": "caddy", "cmd": ["caddy", "run"]},
    {"id": "filebrowser", "name": "FileBrowser", "ports": (8080,), "keywords": ("filebrowser",), "protocol": "http", "url_path": "/", "category": "storage", "mode": "exact", "pattern": "filebrowser", "cmd": ["filebrowser"]},
    {"id": "code-server", "name": "Code Server", "ports": (8080, 8443), "keywords": ("code-server",), "protocol": "http", "url_path": "/", "category": "custom", "mode": "cmdline", "pattern": "code-server", "cmd": ["code-server"]},
    {"id": "redis", "name": "Redis", "ports": (6379,), "keywords": ("redis-server", "redis"), "protocol": "tcp", "url_path": "/", "category": "system", "mode": "exact", "pattern": "redis-server", "cmd": ["redis-server"]},
    {"id": "mariadb", "name": "MariaDB / MySQL", "ports": (3306,), "keywords": ("mariadbd", "mysqld"), "protocol": "tcp", "url_path": "/", "category": "system", "mode": "exact", "pattern": "mariadbd", "cmd": ["mariadbd"]},
    {"id": "postgres", "name": "PostgreSQL", "ports": (5432,), "keywords": ("postgres",), "protocol": "tcp", "url_path": "/", "category": "system", "mode": "exact", "pattern": "postgres", "cmd": ["postgres"]},
    {"id": "node", "name": "Node.js App", "ports": (3000, 5173), "keywords": ("vite", "next-server", "node"), "protocol": "http", "url_path": "/", "category": "custom", "mode": "cmdline", "pattern": "node", "cmd": []},
    {"id": "python-web", "name": "Python Web App", "ports": (5000, 8001, 8008), "keywords": ("uvicorn", "gunicorn", "flask", "http.server"), "protocol": "http", "url_path": "/", "category": "custom", "mode": "cmdline", "pattern": "uvicorn", "cmd": []},
]


def _slugify(value: str) -> str:
    slug = re.sub(r"[^a-zA-Z0-9_-]+", "-", (value or "").strip().lower()).strip("-_")
    return slug[:48] or "servico"


class ProcessManager:
    def __init__(self) -> None:
        self._lock = threading.RLock()
        self._starting_since: Dict[str, float] = {}
        self._last_errors: Dict[str, str] = {}
        self._snap_ts: float = 0.0
        self._snap_cache: List[Dict[str, Any]] = []

    @staticmethod
    def is_port_open(port: Optional[int], timeout: float = 0.15) -> bool:
        if not port:
            return False
        s = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        s.settimeout(timeout)
        try:
            return s.connect_ex(("127.0.0.1", int(port))) == 0
        except OSError:
            return False
        finally:
            try:
                s.close()
            except OSError:
                pass

    @staticmethod
    def executable_exists(command: List[str]) -> bool:
        if not command:
            return False
        exe = command[0]
        if "/" in exe:
            return os.path.isfile(exe) and os.access(exe, os.X_OK)
        return shutil.which(exe) is not None

    @staticmethod
    def extract_hostname(host_header: str) -> str:
        raw = (host_header or "localhost").strip()
        if raw.startswith("["):
            # IPv6 literal: [::1]:8000
            end = raw.find("]")
            if end != -1:
                return raw[: end + 1]
            return raw
        if ":" in raw:
            return raw.rsplit(":", 1)[0]
        return raw

    @staticmethod
    def _is_transmission_local_only() -> bool:
        settings_path = Path.home() / ".config" / "transmission-daemon" / "settings.json"
        cfg = load_json(settings_path, {})
        if not isinstance(cfg, dict):
            return False
        addr = str(cfg.get("rpc-bind-address") or "").strip().lower()
        return addr in ("127.0.0.1", "localhost", "::1")

    def build_service_url(
        self, service: Dict[str, Any], request_host: str
    ) -> Optional[str]:
        protocol = service.get("protocol", "http")
        port = service.get("port")
        if protocol not in ("http", "https") or not port:
            return None
        host = self.extract_hostname(request_host)
        url_path = service.get("url_path") or "/"
        if not url_path.startswith("/"):
            url_path = "/" + url_path
        return f"{protocol}://{host}:{port}{url_path}"

    def _snapshot_processes(self, force: bool = False) -> List[Dict[str, Any]]:
        now = time.monotonic()
        if not force and self._snap_cache and (now - self._snap_ts) < 1.5:
            return self._snap_cache
        own_pid = os.getpid()
        procs: List[Dict[str, Any]] = []
        for p in psutil.process_iter(
            ["pid", "name", "cmdline", "memory_info", "create_time"]
        ):
            try:
                pid = p.info["pid"]
                if pid == own_pid:
                    continue
                name = p.info.get("name") or ""
                if name in _IGNORED_NAMES:
                    continue
                cmdline_list = p.info.get("cmdline") or []
                cmdline = " ".join(cmdline_list)
                # Nunca confundir o próprio servidor S9 Deck com serviços gerenciados
                if "s9_deck.app:app" in cmdline:
                    continue
                mem_info = p.info.get("memory_info")
                rss = mem_info.rss if mem_info else 0
                procs.append(
                    {
                        "pid": pid,
                        "name": name,
                        "cmdline": cmdline,
                        "cmdline_list": cmdline_list,
                        "rss": rss,
                        "create_time": p.info.get("create_time"),
                        "proc": p,
                    }
                )
            except (psutil.NoSuchProcess, psutil.AccessDenied, psutil.ZombieProcess):
                continue
        self._snap_ts = now
        self._snap_cache = procs
        return procs

    @staticmethod
    def _probe_http(port: int, use_https: bool = False) -> Dict[str, Any]:
        scheme = "https" if use_https else "http"
        url = f"{scheme}://127.0.0.1:{port}/"
        req = urllib.request.Request(url, headers={"User-Agent": "TermuxDeck-Probe/1.0"})
        try:
            with urllib.request.urlopen(req, timeout=2.0) as resp:
                ctype = (resp.headers.get("Content-Type") or "").lower()
                server_hdr = (resp.headers.get("Server") or "").strip()
                final_path = urllib.parse.urlparse(resp.geturl() or url).path or "/"
                body = resp.read(16384).decode("utf-8", errors="ignore") if "html" in ctype or "xml" in ctype else ""
                m_title = re.search(r"<title[^>]*>(.*?)</title>", body, re.IGNORECASE | re.DOTALL)
                title = re.sub(r"\s+", " ", m_title.group(1)).strip()[:80] if m_title else ""
                return {"ok": True, "protocol": scheme, "url_path": final_path, "title": title, "server": server_hdr}
        except urllib.error.HTTPError as exc:
            server_hdr = (exc.headers.get("Server") or "").strip() if exc.headers else ""
            raw = ""
            try:
                raw = exc.read(4096).decode("utf-8", errors="ignore")
            except Exception as _exc:
                logger.debug("Ignored exception in %s: %s", __name__, _exc)
            if not use_https and exc.code == 400 and "https" in raw.lower():
                return {"ok": False, "needs_https": True}
            m_title = re.search(r"<title[^>]*>(.*?)</title>", raw, re.IGNORECASE | re.DOTALL)
            title = re.sub(r"\s+", " ", m_title.group(1)).strip()[:80] if m_title else ""
            return {"ok": True, "protocol": scheme, "url_path": "/", "title": title, "server": server_hdr, "status": exc.code}
        except Exception:
            return {"ok": False}

    @staticmethod
    def _probe_tcp_banner(port: int) -> str:
        s = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        s.settimeout(1.0)
        try:
            s.connect(("127.0.0.1", port))
            try:
                data = s.recv(128)
                return data.decode("utf-8", errors="ignore").strip()
            except socket.timeout:
                return ""
        except OSError:
            return ""
        finally:
            try:
                s.close()
            except OSError:
                pass

    def discover_service_by_port(self, port: int) -> Dict[str, Any]:
        port_open = self.is_port_open(port, timeout=0.35)
        snapshot = self._snapshot_processes(force=True)

        protocol = "http"
        url_path = "/"
        detected_title = ""
        server_header = ""
        banner = ""
        probe_kind = "none"

        if port_open:
            http_res = self._probe_http(port, use_https=False)
            if http_res.get("needs_https"):
                http_res = self._probe_http(port, use_https=True)
            if http_res.get("ok"):
                protocol = http_res.get("protocol", "http")
                url_path = http_res.get("url_path") or "/"
                detected_title = http_res.get("title") or ""
                server_header = http_res.get("server") or ""
                probe_kind = "http"
            else:
                banner = self._probe_tcp_banner(port)
                b_low = banner.lower()
                if b_low.startswith("ssh-"):
                    protocol = "ssh"
                    probe_kind = "banner"
                elif b_low.startswith("220") and ("ftp" in b_low or "pyftpdlib" in b_low):
                    protocol = "ftp"
                    probe_kind = "banner"
                else:
                    protocol = "tcp"
                    probe_kind = "banner" if banner else "none"

        port_re = re.compile(
            rf"(?:^|\s)(?:-p|--port|--bind|--listen|--http-port)(?:\s+|=)[^\s]*\b{port}\b"
            rf"|:{port}(?:\b|/|\s|$)"
            rf"|\b{port}\b"
        )
        matched_proc: Optional[Dict[str, Any]] = None
        known_fp: Optional[Dict[str, Any]] = None

        # 1) Procura processo com a porta explícita na linha de comando
        for entry in snapshot:
            name_low = entry["name"].lower()
            if name_low in _SHELL_NAMES:
                continue
            cmd = entry["cmdline"]
            if cmd and port_re.search(cmd):
                matched_proc = entry
                break

        # 2) Procura fingerprint conhecido pelo título/Server/banner ou porta padrão
        haystack = f"{detected_title} {server_header} {banner} {matched_proc['cmdline'] if matched_proc else ''} {matched_proc['name'] if matched_proc else ''}".lower()
        for fp in _KNOWN_SERVICES:
            if any(kw in haystack for kw in fp["keywords"]):
                known_fp = fp
                break
        if known_fp is None:
            for fp in _KNOWN_SERVICES:
                if port in fp["ports"]:
                    known_fp = fp
                    break

        # 3) Se ainda não achou processo mas temos fingerprint, tenta casar pelo nome do processo
        if matched_proc is None and known_fp is not None:
            for entry in snapshot:
                if entry["name"].lower() in _SHELL_NAMES:
                    continue
                if any(kw in entry["name"].lower() or kw in entry["cmdline"].lower() for kw in known_fp["keywords"]):
                    matched_proc = entry
                    break

        # Monta sugestão final
        working_dir: Optional[str] = None
        pid: Optional[int] = None
        memory_mb = 0.0
        command_list: List[str] = []
        match_pattern = ""
        match_mode = "cmdline"
        category = "custom"
        name = f"Serviço {port}"
        svc_id = f"svc-{port}"
        description = ""
        confidence = "none"

        if matched_proc is not None:
            pid = matched_proc["pid"]
            memory_mb = round((matched_proc.get("rss") or 0) / (1024 * 1024), 1)
            command_list = sanitize_command(matched_proc.get("cmdline_list") or [matched_proc["name"]])
            try:
                working_dir = matched_proc["proc"].cwd()
            except Exception:
                working_dir = None
            match_pattern = known_fp["pattern"] if known_fp else matched_proc["name"]
            match_mode = known_fp["mode"] if known_fp else "exact"
            confidence = "process"

        if known_fp is not None:
            svc_id = known_fp["id"]
            name = known_fp["name"]
            category = known_fp["category"]
            if probe_kind == "none":
                protocol = known_fp["protocol"]
            if url_path == "/" and known_fp.get("url_path"):
                url_path = known_fp["url_path"]
            if not command_list and known_fp.get("cmd"):
                command_list = list(known_fp["cmd"])
            if not match_pattern:
                match_pattern = known_fp["pattern"]
                match_mode = known_fp["mode"]
            if confidence == "none":
                confidence = "known_port" if port in known_fp["ports"] else probe_kind
            description = f"Serviço {name} detectado na porta {port}"
        elif detected_title:
            name = detected_title[:60]
            svc_id = _slugify(detected_title)
            description = f"Aplicação web detectada na porta {port}"
            if confidence == "none":
                confidence = "http"
        elif server_header:
            name = server_header.split("/")[0][:40] or name
            svc_id = _slugify(name)
            description = f"Servidor ({server_header}) detectado na porta {port}"
            if confidence == "none":
                confidence = "http"
        elif probe_kind == "banner" and banner:
            description = f"Serviço {protocol.upper()} detectado na porta {port}"
            if confidence == "none":
                confidence = "banner"

        if matched_proc is not None and known_fp is None and not detected_title:
            name = matched_proc["name"]
            svc_id = _slugify(name)
            description = f"Processo '{name}' detectado na porta {port}"

        # Lista compacta de processos candidatos (máx 12) para seleção manual em 1 clique
        running_candidates: List[Dict[str, Any]] = []
        seen_names = set()
        for entry in sorted(snapshot, key=lambda x: x.get("rss") or 0, reverse=True):
            n = entry["name"]
            if not n or n.lower() in _SHELL_NAMES or n in seen_names:
                continue
            seen_names.add(n)
            running_candidates.append({
                "pid": entry["pid"],
                "name": n,
                "command": sanitize_command(entry.get("cmdline_list") or [n]),
                "memory_mb": round((entry.get("rss") or 0) / (1024 * 1024), 1),
            })
            if len(running_candidates) >= 12:
                break

        return {
            "port": port,
            "port_open": port_open,
            "confidence": confidence,
            "id": svc_id,
            "name": name,
            "description": description,
            "command": command_list,
            "match_pattern": match_pattern,
            "match_mode": match_mode,
            "protocol": protocol,
            "url_path": url_path,
            "category": category,
            "working_dir": working_dir,
            "pid": pid,
            "memory_mb": memory_mb,
            "detected_title": detected_title or None,
            "server_header": server_header or None,
            "banner": banner[:80] if banner else None,
            "running_processes": running_candidates,
        }

    @staticmethod
    def _match_processes(
        service: Dict[str, Any], snapshot: List[Dict[str, Any]]
    ) -> List[Dict[str, Any]]:
        pattern = (service.get("match_pattern") or "").strip()
        mode = service.get("match_mode", "cmdline")
        if not pattern:
            return []
        matched: List[Dict[str, Any]] = []
        pat_low = pattern.lower()
        for entry in snapshot:
            if mode == "exact":
                if entry["name"] == pattern:
                    matched.append(entry)
            else:
                if pat_low in entry["cmdline"].lower() or pat_low in entry["name"].lower():
                    matched.append(entry)
        return matched

    def _build_runtime(
        self,
        service: Dict[str, Any],
        snapshot: List[Dict[str, Any]],
        request_host: str,
    ) -> Dict[str, Any]:
        svc_id = service["id"]
        port = service.get("port")
        matched = self._match_processes(service, snapshot)
        port_open = self.is_port_open(port)

        # Deduplica PIDs mantendo ordem
        seen_pids = set()
        pids: List[int] = []
        total_rss = 0
        earliest_ct: Optional[float] = None
        for m in matched:
            pid = m["pid"]
            if pid in seen_pids:
                continue
            seen_pids.add(pid)
            pids.append(pid)
            total_rss += m["rss"] or 0
            ct = m.get("create_time")
            if ct and (earliest_ct is None or ct < earliest_ct):
                earliest_ct = ct

        main_pid = min(pids) if pids else None
        memory_mb = round(total_rss / (1024 * 1024), 1)
        uptime_seconds: Optional[int] = None
        if earliest_ct:
            uptime_seconds = max(0, int(time.time() - earliest_ct))

        now = time.monotonic()
        starting_at = self._starting_since.get(svc_id)

        if matched or port_open:
            if port and not port_open and starting_at and (now - starting_at) < _STARTING_TIMEOUT:
                status = "starting"
            else:
                status = "running"
                if port_open or not starting_at:
                    self._starting_since.pop(svc_id, None)
                    self._last_errors.pop(svc_id, None)
        else:
            if starting_at and (now - starting_at) < _STARTING_TIMEOUT:
                status = "starting"
            elif svc_id in self._last_errors:
                self._starting_since.pop(svc_id, None)
                status = "error"
            else:
                self._starting_since.pop(svc_id, None)
                status = "stopped"

        internal_tab: Optional[str] = None
        url = self.build_service_url(service, request_host)
        if svc_id == "transmission" and self._is_transmission_local_only():
            internal_tab = "torrents"
            url = None

        return {
            "id": svc_id,
            "name": service.get("name", svc_id),
            "description": service.get("description"),
            "command": sanitize_command(service.get("command", [])),
            "match_pattern": service.get("match_pattern", ""),
            "match_mode": service.get("match_mode", "cmdline"),
            "port": port,
            "url_path": service.get("url_path"),
            "protocol": service.get("protocol", "http"),
            "autostart": bool(service.get("autostart", False)),
            "protected": bool(service.get("protected", False)),
            "category": service.get("category", "custom"),
            "has_secrets": bool(service.get("has_secrets", False)),
            "working_dir": service.get("working_dir"),
            "status": status,
            "port_open": port_open,
            "pid": main_pid,
            "pids": sorted(pids),
            "memory_mb": memory_mb,
            "uptime_seconds": uptime_seconds,
            "url": url,
            "internal_tab": internal_tab,
            "executable_exists": self.executable_exists(service.get("command", [])),
            "last_error": self._last_errors.get(svc_id),
        }

    def list_services(self, request_host: str = "localhost") -> List[Dict[str, Any]]:
        services = load_services()
        snapshot = self._snapshot_processes()
        return [self._build_runtime(svc, snapshot, request_host) for svc in services]

    def get_service_config(self, service_id: str) -> Tuple[int, Dict[str, Any], List[Dict[str, Any]]]:
        services = load_services()
        for idx, svc in enumerate(services):
            if svc.get("id") == service_id:
                return idx, svc, services
        raise HTTPException(status_code=404, detail=f"Serviço '{service_id}' não encontrado")

    def get_service_runtime(self, service_id: str, request_host: str = "localhost") -> Dict[str, Any]:
        _idx, svc, _all = self.get_service_config(service_id)
        snapshot = self._snapshot_processes()
        return self._build_runtime(svc, snapshot, request_host)

    def start_service(self, service_id: str, request_host: str = "localhost") -> Dict[str, Any]:
        with self._lock:
            _idx, svc, _all = self.get_service_config(service_id)
            snapshot = self._snapshot_processes()
            matched = self._match_processes(svc, snapshot)
            if matched or self.is_port_open(svc.get("port")):
                return self._build_runtime(svc, snapshot, request_host)

            raw_cmd = svc.get("command", [])
            if not raw_cmd:
                raise HTTPException(status_code=400, detail="Comando do serviço vazio")
            if not self.executable_exists(raw_cmd):
                msg = f"Executável não encontrado: {raw_cmd[0]}"
                self._last_errors[service_id] = msg
                append_log_line(service_id, f"[s9-deck] ERROR: {msg}")
                raise HTTPException(status_code=400, detail=msg)

            secrets = load_secrets()
            cmd = resolve_command(raw_cmd, secrets)
            cwd = svc.get("working_dir") or str(Path.home())
            if not os.path.isdir(cwd):
                cwd = str(Path.home())

            log_path = get_log_path(service_id)
            rotate_log_if_needed(log_path)
            ts = datetime.datetime.now().strftime("%Y-%m-%d %H:%M:%S")
            append_log_line(service_id, f"\n[s9-deck {ts}] Iniciando serviço '{svc.get('name', service_id)}'...")

            env = os.environ.copy()
            prefix_bin = "/data/data/com.termux/files/usr/bin"
            if prefix_bin not in env.get("PATH", ""):
                env["PATH"] = f"{prefix_bin}:{env.get('PATH', '')}"

            self._last_errors.pop(service_id, None)
            self._starting_since[service_id] = time.monotonic()
            self._snap_ts = 0.0

            try:
                log_fh = log_path.open("a", encoding="utf-8", errors="replace")
                proc = subprocess.Popen(
                    cmd,
                    cwd=cwd,
                    env=env,
                    stdin=subprocess.DEVNULL,
                    stdout=log_fh,
                    stderr=subprocess.STDOUT,
                    start_new_session=True,
                    close_fds=True,
                )
                log_fh.close()
            except Exception as exc:
                self._starting_since.pop(service_id, None)
                msg = f"Falha ao iniciar processo: {exc}"
                self._last_errors[service_id] = msg
                append_log_line(service_id, f"[s9-deck] ERROR: {msg}")
                raise HTTPException(status_code=500, detail=msg)

            # Aguarda um instante para detectar crash imediato
            time.sleep(0.6)
            rc = proc.poll()
            if rc is not None and rc != 0:
                self._starting_since.pop(service_id, None)
                tail = read_tail(service_id, lines=5)["lines"]
                err_detail = f"Processo encerrou imediatamente (código {rc})"
                if tail:
                    err_detail += ": " + " | ".join(t for t in tail if t.strip())[-220:]
                self._last_errors[service_id] = err_detail
                raise HTTPException(status_code=500, detail=err_detail)

            return self.get_service_runtime(service_id, request_host)

    def stop_service(self, service_id: str, request_host: str = "localhost") -> Dict[str, Any]:
        with self._lock:
            _idx, svc, _all = self.get_service_config(service_id)
            if svc.get("protected"):
                raise HTTPException(
                    status_code=403,
                    detail="Serviço protegido: não pode ser parado pelo painel",
                )

            snapshot = self._snapshot_processes()
            matched = self._match_processes(svc, snapshot)
            targets: Dict[int, psutil.Process] = {}
            for entry in matched:
                proc = entry["proc"]
                targets[proc.pid] = proc
                try:
                    for child in proc.children(recursive=True):
                        targets[child.pid] = child
                except (psutil.NoSuchProcess, psutil.AccessDenied):
                    pass

            ts = datetime.datetime.now().strftime("%Y-%m-%d %H:%M:%S")
            if targets:
                append_log_line(
                    service_id,
                    f"[s9-deck {ts}] Parando PIDs {sorted(targets.keys())} (SIGTERM)...",
                )
                for proc in list(targets.values()):
                    try:
                        proc.send_signal(signal.SIGTERM)
                    except (psutil.NoSuchProcess, psutil.AccessDenied):
                        pass

                deadline = time.monotonic() + 5.0
                alive: List[psutil.Process] = []
                while time.monotonic() < deadline:
                    alive = []
                    for proc in targets.values():
                        try:
                            if proc.is_running() and proc.status() != psutil.STATUS_ZOMBIE:
                                alive.append(proc)
                        except (psutil.NoSuchProcess, psutil.AccessDenied):
                            pass
                    if not alive:
                        break
                    time.sleep(0.2)

                if alive:
                    append_log_line(
                        service_id,
                        f"[s9-deck {ts}] Forçando encerramento (SIGKILL) em {[p.pid for p in alive]}...",
                    )
                    for proc in alive:
                        try:
                            proc.kill()
                        except (psutil.NoSuchProcess, psutil.AccessDenied):
                            pass
                    time.sleep(0.4)

                # Garante que a porta TCP liberou antes de retornar
                port = svc.get("port")
                if port:
                    port_deadline = time.monotonic() + 2.0
                    while time.monotonic() < port_deadline and self.is_port_open(port, timeout=0.15):
                        time.sleep(0.2)

            self._starting_since.pop(service_id, None)
            self._last_errors.pop(service_id, None)
            self._snap_ts = 0.0
            return self.get_service_runtime(service_id, request_host)

    def restart_service(self, service_id: str, request_host: str = "localhost") -> Dict[str, Any]:
        with self._lock:
            _idx, svc, _all = self.get_service_config(service_id)
            if svc.get("protected"):
                raise HTTPException(
                    status_code=403,
                    detail="Serviço protegido: não pode ser reiniciado pelo painel",
                )
            self.stop_service(service_id, request_host)
            time.sleep(0.3)
            self._snap_ts = 0.0
            return self.start_service(service_id, request_host)

    def set_autostart(
        self, service_id: str, enabled: bool, request_host: str = "localhost"
    ) -> Dict[str, Any]:
        with self._lock:
            idx, svc, services = self.get_service_config(service_id)
            svc["autostart"] = bool(enabled)
            services[idx] = svc
            save_services(services)
            return self.get_service_runtime(service_id, request_host)

    def create_service(self, payload: Dict[str, Any], request_host: str = "localhost") -> Dict[str, Any]:
        with self._lock:
            services = load_services()
            svc_id = payload["id"]
            if any(s.get("id") == svc_id for s in services):
                raise HTTPException(
                    status_code=409, detail=f"Já existe um serviço com id '{svc_id}'"
                )
            new_svc = {
                "id": svc_id,
                "name": payload["name"],
                "description": payload.get("description"),
                "command": payload["command"],
                "match_pattern": payload["match_pattern"],
                "match_mode": payload.get("match_mode", "cmdline"),
                "port": payload.get("port"),
                "url_path": payload.get("url_path"),
                "protocol": payload.get("protocol", "http"),
                "autostart": bool(payload.get("autostart", False)),
                "protected": False,
                "category": payload.get("category", "custom"),
                "has_secrets": bool(payload.get("has_secrets", False)),
                "working_dir": payload.get("working_dir") or str(Path.home()),
            }
            services.append(new_svc)
            save_services(services)
            return self.get_service_runtime(svc_id, request_host)

    def update_service(
        self, service_id: str, updates: Dict[str, Any], request_host: str = "localhost"
    ) -> Dict[str, Any]:
        with self._lock:
            idx, svc, services = self.get_service_config(service_id)
            for key, value in updates.items():
                if key in ("id", "protected"):
                    continue
                if value is not None:
                    svc[key] = value
            services[idx] = svc
            save_services(services)
            return self.get_service_runtime(service_id, request_host)

    def delete_service(self, service_id: str) -> Dict[str, Any]:
        with self._lock:
            idx, svc, services = self.get_service_config(service_id)
            if svc.get("protected"):
                raise HTTPException(
                    status_code=403,
                    detail="Serviço protegido: não pode ser removido",
                )
            services.pop(idx)
            save_services(services)
            self._starting_since.pop(service_id, None)
            self._last_errors.pop(service_id, None)
            return {"deleted": True, "id": service_id}

    @staticmethod
    def _find_ftp_service(services: List[Dict[str, Any]]) -> Tuple[int, Optional[Dict[str, Any]]]:
        for idx, svc in enumerate(services):
            svc_id = str(svc.get("id") or "")
            if svc_id in ("ftp-pocketmount", "ftp"):
                return idx, svc
        for idx, svc in enumerate(services):
            pattern = str(svc.get("match_pattern") or "").lower()
            cmd_str = " ".join(str(x) for x in (svc.get("command") or [])).lower()
            if "pyftpdlib" in pattern or "pyftpdlib" in cmd_str:
                return idx, svc
        return -1, None

    @staticmethod
    def _parse_pyftpdlib_cmd(command: List[str], fallback_port: Optional[int] = None) -> Dict[str, Any]:
        port = int(fallback_port) if fallback_port else 2121
        username = os.environ.get("USER") or "termux"
        directory = "/"
        write_enabled = False
        secret_key = "FTP_PASSWORD"
        has_password_flag = False
        has_literal_password = False

        i = 0
        n = len(command)
        while i < n:
            tok = str(command[i])
            if tok in ("-w", "--write"):
                write_enabled = True
            elif tok in ("-p", "--port") and i + 1 < n:
                i += 1
                try:
                    p = int(command[i])
                    if 1 <= p <= 65535:
                        port = p
                except ValueError:
                    pass
            elif tok.startswith("--port="):
                try:
                    p = int(tok.split("=", 1)[1])
                    if 1 <= p <= 65535:
                        port = p
                except ValueError:
                    pass
            elif tok in ("-u", "--user") and i + 1 < n:
                i += 1
                username = str(command[i])
            elif tok.startswith("--user="):
                username = tok.split("=", 1)[1]
            elif tok in ("-d", "--directory") and i + 1 < n:
                i += 1
                directory = str(command[i])
            elif tok.startswith("--directory="):
                directory = tok.split("=", 1)[1]
            elif tok in ("-P", "--password") and i + 1 < n:
                i += 1
                val = str(command[i])
                has_password_flag = True
                m = re.fullmatch(r"\$\{([A-Za-z_][A-Za-z0-9_]*)\}", val)
                if m:
                    secret_key = m.group(1)
                elif val:
                    has_literal_password = True
            elif tok.startswith("--password="):
                val = tok.split("=", 1)[1]
                has_password_flag = True
                m = re.fullmatch(r"\$\{([A-Za-z_][A-Za-z0-9_]*)\}", val)
                if m:
                    secret_key = m.group(1)
                elif val:
                    has_literal_password = True
            i += 1

        return {
            "port": port,
            "username": username,
            "directory": directory or "/",
            "write_enabled": write_enabled,
            "secret_key": secret_key,
            "has_password_flag": has_password_flag,
            "has_literal_password": has_literal_password,
        }

    @staticmethod
    def is_sensitive_ftp_dir(path_str: str) -> bool:
        from .config import DECK_DIR

        raw = (path_str or "").strip() or "/"
        target = Path("/" if raw == "/" else os.path.abspath(os.path.expanduser(raw))).resolve()
        home_p = Path.home().resolve()
        deck_p = DECK_DIR.resolve()
        if str(target) in ("/", str(home_p)):
            return True
        if target == deck_p or deck_p in target.parents or target in deck_p.parents:
            return True
        return False

    def get_ftp_config(self, request_host: str = "localhost") -> Dict[str, Any]:
        installed = importlib.util.find_spec("pyftpdlib") is not None
        services = load_services()
        secrets = load_secrets()
        host = self.extract_hostname(request_host)
        _idx, svc = self._find_ftp_service(services)
        user_name = os.environ.get("USER") or "termux"
        default_safe = str((Path.home() / "users" / user_name).resolve())

        if svc is None:
            return {
                "installed": installed,
                "configured": False,
                "service_id": None,
                "service_name": "FTP (pyftpdlib)",
                "running": False,
                "status": "stopped",
                "pid": None,
                "memory_mb": 0.0,
                "port": 2121,
                "username": user_name,
                "directory": default_safe,
                "write_enabled": True,
                "autostart": False,
                "has_password": bool(secrets.get("FTP_PASSWORD")),
                "host": host,
                "url": f"ftp://{host}:2121/",
                "is_sensitive_root": False,
                "default_safe_dir": default_safe,
            }

        svc_id = str(svc.get("id"))
        parsed = self._parse_pyftpdlib_cmd(svc.get("command") or [], svc.get("port"))
        runtime = self.get_service_runtime(svc_id, request_host)
        secret_key = parsed["secret_key"]
        has_password = bool(secrets.get(secret_key)) or bool(parsed["has_literal_password"])
        port = int(parsed["port"])
        cur_dir = parsed["directory"]
        return {
            "installed": installed,
            "configured": True,
            "service_id": svc_id,
            "service_name": str(svc.get("name") or svc_id),
            "running": runtime.get("status") == "running",
            "status": runtime.get("status", "stopped"),
            "pid": runtime.get("pid"),
            "memory_mb": runtime.get("memory_mb", 0.0),
            "port": port,
            "username": parsed["username"],
            "directory": cur_dir,
            "write_enabled": bool(parsed["write_enabled"]),
            "autostart": bool(svc.get("autostart", False)),
            "has_password": has_password,
            "host": host,
            "url": f"ftp://{host}:{port}/",
            "is_sensitive_root": self.is_sensitive_ftp_dir(cur_dir),
            "default_safe_dir": default_safe,
        }

    def update_ftp_config(
        self,
        cfg: Dict[str, Any],
        request_host: str = "localhost",
        *,
        actor_username: Optional[str] = None,
    ) -> Dict[str, Any]:
        with self._lock:
            if importlib.util.find_spec("pyftpdlib") is None:
                raise HTTPException(
                    status_code=400,
                    detail="pyftpdlib não está instalado. Instale com: pip install pyftpdlib",
                )

            port = int(cfg["port"])
            username = str(cfg["username"]).strip()
            new_password = cfg.get("password")
            raw_dir = str(cfg.get("directory") or "/").strip()
            write_enabled = bool(cfg.get("write_enabled", True))
            autostart = bool(cfg.get("autostart", False))
            enabled = cfg.get("enabled")

            if raw_dir == "/":
                resolved_dir = "/"
            else:
                expanded = os.path.expanduser(raw_dir)
                resolved_dir = os.path.abspath(expanded)
            if not os.path.isdir(resolved_dir):
                raise HTTPException(
                    status_code=400,
                    detail=f"Diretório não encontrado no servidor: {resolved_dir}",
                )

            services = load_services()
            idx, existing = self._find_ftp_service(services)
            existing_id = str(existing.get("id")) if existing else None

            prev_dir = None
            if existing is not None:
                prev_dir = self._parse_pyftpdlib_cmd(existing.get("command") or [], existing.get("port"))["directory"]
            if self.is_sensitive_ftp_dir(resolved_dir) and (
                prev_dir is None or os.path.abspath(prev_dir) != os.path.abspath(resolved_dir)
            ):
                from . import auth as auth_mod

                confirm_pw = str(cfg.get("confirm_password") or "")
                if not actor_username or not auth_mod.verify_user_password(actor_username, confirm_pw):
                    raise HTTPException(
                        status_code=403,
                        detail="Para apontar o FTP para uma pasta raiz que inclui o sistema (~/.s9-deck ou /), confirme com a senha da sua conta Admin.",
                    )

            # Verifica conflito de porta com outro serviço cadastrado
            for other in services:
                if existing_id and str(other.get("id")) == existing_id:
                    continue
                if other.get("port") == port:
                    raise HTTPException(
                        status_code=409,
                        detail=f"A porta {port} já está em uso pelo serviço '{other.get('name', other.get('id'))}'.",
                    )

            secrets = load_secrets()
            secret_key = "FTP_PASSWORD"
            if existing is not None:
                parsed_prev = self._parse_pyftpdlib_cmd(existing.get("command") or [], existing.get("port"))
                secret_key = parsed_prev["secret_key"]

            if new_password:
                secrets[secret_key] = str(new_password)
                save_secrets(secrets)
            elif not secrets.get(secret_key):
                raise HTTPException(
                    status_code=400,
                    detail="Defina uma senha para o servidor FTP (mín. 4 caracteres).",
                )

            cmd = ["python", "-m", "pyftpdlib"]
            if write_enabled:
                cmd.append("-w")
            cmd += [
                "-p",
                str(port),
                "-u",
                username,
                "-P",
                f"${{{secret_key}}}",
                "-d",
                resolved_dir,
            ]

            was_running = False
            if existing is not None and existing_id is not None:
                prev_runtime = self.get_service_runtime(existing_id, request_host)
                was_running = prev_runtime.get("status") in ("running", "starting")
                prev_cmd = list(existing.get("command") or [])
                config_changed = prev_cmd != cmd
                if was_running and (config_changed or enabled is False):
                    self.stop_service(existing_id, request_host)
                    time.sleep(0.2)
                    self._snap_ts = 0.0

                services = load_services()
                idx, existing = self._find_ftp_service(services)
                if existing is None or idx < 0:
                    raise HTTPException(status_code=500, detail="Erro interno ao localizar serviço FTP.")
                existing["command"] = cmd
                existing["match_pattern"] = "pyftpdlib"
                existing["match_mode"] = "cmdline"
                existing["port"] = port
                existing["protocol"] = "ftp"
                existing["autostart"] = autostart
                existing["has_secrets"] = True
                services[idx] = existing
                save_services(services)
                svc_id = existing_id
            else:
                svc_id = "ftp"
                if any(s.get("id") == svc_id for s in services):
                    svc_id = "ftp-server"
                new_svc = {
                    "id": svc_id,
                    "name": "FTP (pyftpdlib)",
                    "description": "Servidor FTP compatível com clientes móveis e desktop",
                    "command": cmd,
                    "match_pattern": "pyftpdlib",
                    "match_mode": "cmdline",
                    "port": port,
                    "url_path": "/",
                    "protocol": "ftp",
                    "autostart": autostart,
                    "protected": False,
                    "category": "storage",
                    "has_secrets": True,
                    "working_dir": str(Path.home()),
                }
                services.append(new_svc)
                save_services(services)
                config_changed = True

            self._snap_ts = 0.0
            should_run = enabled is True or (enabled is None and was_running)
            if should_run:
                curr_rt = self.get_service_runtime(svc_id, request_host)
                if curr_rt.get("status") != "running":
                    self.start_service(svc_id, request_host)
            elif enabled is False:
                curr_rt = self.get_service_runtime(svc_id, request_host)
                if curr_rt.get("status") in ("running", "starting"):
                    self.stop_service(svc_id, request_host)

            return self.get_ftp_config(request_host)

    def run_autostart(self) -> None:
        services = load_services()
        snapshot = self._snapshot_processes()
        for svc in services:
            svc_id = svc.get("id", "")
            if not svc.get("autostart") or svc.get("protected"):
                continue
            matched = self._match_processes(svc, snapshot)
            if matched or self.is_port_open(svc.get("port")):
                continue
            if not self.executable_exists(svc.get("command", [])):
                append_log_line(
                    "s9-deck",
                    f"[autostart] Ignorando '{svc_id}': executável ausente",
                )
                continue
            try:
                append_log_line("s9-deck", f"[autostart] Iniciando '{svc_id}'...")
                self.start_service(svc_id)
            except Exception as exc:
                append_log_line(
                    "s9-deck", f"[autostart] Erro ao iniciar '{svc_id}': {exc}"
                )


process_manager = ProcessManager()
