import datetime
import os
import shutil
import signal
import socket
import subprocess
import threading
import time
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
    save_services,
)
from .log_manager import append_log_line, get_log_path, read_tail, rotate_log_if_needed

_IGNORED_NAMES = {"pgrep", "pkill", "ps", "grep"}
_STARTING_TIMEOUT = 90.0


class ProcessManager:
    def __init__(self) -> None:
        self._lock = threading.RLock()
        self._starting_since: Dict[str, float] = {}
        self._last_errors: Dict[str, str] = {}

    @staticmethod
    def is_port_open(port: Optional[int], timeout: float = 0.3) -> bool:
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

    def _snapshot_processes(self) -> List[Dict[str, Any]]:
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
                        "rss": rss,
                        "create_time": p.info.get("create_time"),
                        "proc": p,
                    }
                )
            except (psutil.NoSuchProcess, psutil.AccessDenied, psutil.ZombieProcess):
                continue
        return procs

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
