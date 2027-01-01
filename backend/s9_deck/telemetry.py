import logging
logger = logging.getLogger(__name__)
import ipaddress
import os
import platform
import re
import socket
import subprocess
import threading
import time
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

import psutil

from . import __version__

_BATTERY_CACHE: Dict[str, Any] = {"ts": 0.0, "data": None}
_NETWORK_CACHE: Dict[str, Any] = {"ts": 0.0, "data": None}
_DOWNLOADS_CACHE: Dict[str, Any] = {"ts": 0.0, "bytes": None, "refreshing": False}
_TELEMETRY_CACHE: Dict[str, Any] = {"ts": 0.0, "data": None}
_TELEMETRY_LOCK = threading.Lock()
_DEVICE_CACHE: Optional[Dict[str, Any]] = None
_CPU_PRIMED = False
_PROC_STAT_BLOCKED = False

_UPTIME_RE = re.compile(
    r"up\s+(?P<uptime>.+?),\s+(?:\d+\s+user[s]?,\s+)?load average:\s*"
    r"(?P<l1>[0-9.,]+),\s*(?P<l5>[0-9.,]+),\s*(?P<l15>[0-9.,]+)"
)
_IP_LINE_RE = re.compile(r"^\d+:\s+([^:@]+)")
_INET_RE = re.compile(r"inet\s+([0-9]+\.[0-9]+\.[0-9]+\.[0-9]+)")


def _run_cmd(cmd: List[str], timeout: float = 2.0) -> Optional[str]:
    try:
        res = subprocess.run(
            cmd,
            capture_output=True,
            text=True,
            timeout=timeout,
            check=False,
        )
        if res.returncode == 0:
            return res.stdout.strip()
    except Exception as _exc:
        logger.debug("Ignored exception in %s: %s", __name__, _exc)
    return None


def _get_device_info() -> Dict[str, Any]:
    global _DEVICE_CACHE
    if _DEVICE_CACHE is not None:
        return _DEVICE_CACHE
    model = _run_cmd(["getprop", "ro.product.model"]) or "Android Device"
    android_ver = _run_cmd(["getprop", "ro.build.version.release"]) or "?"
    sdk = _run_cmd(["getprop", "ro.build.version.sdk"]) or "?"
    _DEVICE_CACHE = {
        "model": model,
        "android_version": android_ver,
        "android_sdk": sdk,
        "arch": platform.machine(),
        "kernel": platform.release(),
        "python_version": platform.python_version(),
        "hostname": socket.gethostname(),
        "cpu_cores": os.cpu_count() or 8,
    }
    return _DEVICE_CACHE


def _get_uptime_and_load() -> Tuple[Optional[str], List[float]]:
    out = _run_cmd(["uptime"], timeout=2.0)
    if not out:
        return None, [0.0, 0.0, 0.0]
    m = _UPTIME_RE.search(out)
    if not m:
        return out, [0.0, 0.0, 0.0]
    uptime_str = m.group("uptime").strip()
    loads = []
    for k in ("l1", "l5", "l15"):
        try:
            loads.append(float(m.group(k).replace(",", ".")))
        except ValueError:
            loads.append(0.0)
    return uptime_str, loads


def _get_cpu_percent(load_1m: float, cores: int) -> Tuple[float, str]:
    global _CPU_PRIMED, _PROC_STAT_BLOCKED
    if not _PROC_STAT_BLOCKED:
        try:
            if not _CPU_PRIMED:
                psutil.cpu_percent(interval=None)
                _CPU_PRIMED = True
            pct = psutil.cpu_percent(interval=None)
            if pct is not None:
                return round(float(pct), 1), "proc_stat"
        except (PermissionError, OSError):
            _PROC_STAT_BLOCKED = True
        except Exception:
            _PROC_STAT_BLOCKED = True
    est = min(100.0, round((load_1m / max(1, cores)) * 100.0, 1))
    return est, "load_estimate"


def _read_sysfs_text(path: str) -> Optional[str]:
    try:
        p = Path(path)
        if p.exists():
            return p.read_text(encoding="utf-8", errors="ignore").strip()
    except OSError:
        pass
    return None


def _get_battery_info() -> Dict[str, Any]:
    now = time.monotonic()
    if _BATTERY_CACHE["data"] is not None and (now - _BATTERY_CACHE["ts"]) < 10.0:
        return _BATTERY_CACHE["data"]

    cap = _read_sysfs_text("/sys/class/power_supply/battery/capacity")
    status = _read_sysfs_text("/sys/class/power_supply/battery/status")
    temp_raw = _read_sysfs_text("/sys/class/power_supply/battery/temp")

    if cap is not None:
        temp_c: Optional[float] = None
        if temp_raw is not None:
            try:
                val = float(temp_raw)
                temp_c = round(val / 10.0 if val > 100 else val, 1)
            except ValueError:
                temp_c = None
        try:
            pct = int(float(cap))
        except ValueError:
            pct = None
        data = {
            "available": True,
            "source": "sysfs",
            "percent": pct,
            "status": status or "Unknown",
            "temperature_c": temp_c,
        }
        _BATTERY_CACHE["ts"] = now
        _BATTERY_CACHE["data"] = data
        return data

    # Fallback: termux-battery-status
    tb = _run_cmd(["termux-battery-status"], timeout=2.5)
    if tb:
        try:
            import json
            parsed = json.loads(tb)
            data = {
                "available": True,
                "source": "termux-api",
                "percent": parsed.get("percentage"),
                "status": parsed.get("status", "Unknown"),
                "temperature_c": round(float(parsed["temperature"]), 1)
                if parsed.get("temperature") is not None
                else None,
            }
            _BATTERY_CACHE["ts"] = now
            _BATTERY_CACHE["data"] = data
            return data
        except Exception as _exc:
            logger.debug("Ignored exception in %s: %s", __name__, _exc)

    data = {
        "available": False,
        "source": None,
        "percent": None,
        "status": "Unavailable",
        "temperature_c": None,
    }
    _BATTERY_CACHE["ts"] = now
    _BATTERY_CACHE["data"] = data
    return data


def _is_tailscale_ip(ip_str: str) -> bool:
    try:
        ip = ipaddress.ip_address(ip_str)
        return ip in ipaddress.ip_network("100.64.0.0/10")
    except ValueError:
        return False


def _get_network_info() -> Dict[str, Any]:
    now = time.monotonic()
    if _NETWORK_CACHE["data"] is not None and (now - _NETWORK_CACHE["ts"]) < 20.0:
        return _NETWORK_CACHE["data"]

    out = _run_cmd(["ip", "-4", "addr", "show"], timeout=2.0) or ""
    interfaces: List[Dict[str, str]] = []
    lan_ip: Optional[str] = None
    tailscale_ip: Optional[str] = None

    current_iface: Optional[str] = None
    for line in out.splitlines():
        m_iface = _IP_LINE_RE.match(line)
        if m_iface:
            current_iface = m_iface.group(1).strip()
            continue
        m_inet = _INET_RE.search(line)
        if m_inet and current_iface:
            ip = m_inet.group(1)
            if ip.startswith("127."):
                continue
            interfaces.append({"name": current_iface, "ip": ip})
            if _is_tailscale_ip(ip) or "tailscale" in current_iface.lower() or current_iface.startswith("tun"):
                if tailscale_ip is None:
                    tailscale_ip = ip
            elif lan_ip is None:
                lan_ip = ip

    data = {
        "interfaces": interfaces,
        "lan_ip": lan_ip,
        "tailscale_ip": tailscale_ip,
    }
    _NETWORK_CACHE["ts"] = now
    _NETWORK_CACHE["data"] = data
    return data


def _refresh_downloads_bg(dl_dir: Path) -> None:
    try:
        out = _run_cmd(["du", "-sk", str(dl_dir)], timeout=8.0)
        total_bytes: Optional[int] = None
        if out:
            try:
                kb = int(out.split()[0])
                total_bytes = kb * 1024
            except (ValueError, IndexError):
                total_bytes = None
        _DOWNLOADS_CACHE["bytes"] = total_bytes
        _DOWNLOADS_CACHE["ts"] = time.monotonic()
    finally:
        _DOWNLOADS_CACHE["refreshing"] = False


def _get_downloads_bytes() -> Optional[int]:
    now = time.monotonic()
    if _DOWNLOADS_CACHE["ts"] > 0 and (now - _DOWNLOADS_CACHE["ts"]) < 90.0:
        return _DOWNLOADS_CACHE["bytes"]

    media_dir = Path.home() / "Downloads" / "media"
    dl_dir = media_dir if media_dir.exists() else (Path.home() / "Downloads")
    if not dl_dir.exists():
        _DOWNLOADS_CACHE["ts"] = now
        _DOWNLOADS_CACHE["bytes"] = 0
        return 0

    if not _DOWNLOADS_CACHE["refreshing"]:
        _DOWNLOADS_CACHE["refreshing"] = True
        threading.Thread(target=_refresh_downloads_bg, args=(dl_dir,), daemon=True).start()
    return _DOWNLOADS_CACHE["bytes"]


def collect_telemetry() -> Dict[str, Any]:
    now = time.monotonic()
    cached = _TELEMETRY_CACHE["data"]
    if cached is not None and (now - _TELEMETRY_CACHE["ts"]) < 2.5:
        return cached

    with _TELEMETRY_LOCK:
        now = time.monotonic()
        cached = _TELEMETRY_CACHE["data"]
        if cached is not None and (now - _TELEMETRY_CACHE["ts"]) < 2.5:
            return cached

        device = _get_device_info()
        uptime_human, loads = _get_uptime_and_load()
        cpu_pct, cpu_source = _get_cpu_percent(loads[0], device["cpu_cores"])

        vm = psutil.virtual_memory()
        try:
            sm = psutil.swap_memory()
            swap = {
                "total_mb": round(sm.total / (1024 * 1024), 1),
                "used_mb": round(sm.used / (1024 * 1024), 1),
                "free_mb": round(sm.free / (1024 * 1024), 1),
                "percent": round(sm.percent, 1),
            }
        except Exception:
            swap = {"total_mb": 0.0, "used_mb": 0.0, "free_mb": 0.0, "percent": 0.0}

        du = psutil.disk_usage(str(Path.home()))
        dl_bytes = _get_downloads_bytes()

        data = {
            "timestamp": int(time.time()),
            "app_version": __version__,
            "device": device,
            "cpu": {
                "percent": cpu_pct,
                "source": cpu_source,
                "cores": device["cpu_cores"],
                "load_1m": loads[0],
                "load_5m": loads[1],
                "load_15m": loads[2],
            },
            "memory": {
                "total_mb": round(vm.total / (1024 * 1024), 1),
                "used_mb": round((vm.total - vm.available) / (1024 * 1024), 1),
                "available_mb": round(vm.available / (1024 * 1024), 1),
                "percent": round(((vm.total - vm.available) / vm.total) * 100.0, 1)
                if vm.total
                else 0.0,
            },
            "swap": swap,
            "disk": {
                "total_gb": round(du.total / (1024 ** 3), 1),
                "used_gb": round(du.used / (1024 ** 3), 1),
                "free_gb": round(du.free / (1024 ** 3), 1),
                "percent": round(du.percent, 1),
                "downloads_gb": round(dl_bytes / (1024 ** 3), 2)
                if dl_bytes is not None
                else None,
            },
            "uptime": {
                "human": uptime_human or "—",
            },
            "battery": _get_battery_info(),
            "network": _get_network_info(),
        }
        _TELEMETRY_CACHE["ts"] = now
        _TELEMETRY_CACHE["data"] = data
        return data
