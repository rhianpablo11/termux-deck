import logging
logger = logging.getLogger(__name__)
import asyncio
import codecs
import fcntl
import json
import os
import pty
import shutil
import signal
import struct
import termios
import time
import urllib.parse
from pathlib import Path

from fastapi import WebSocket, WebSocketDisconnect

from .auth import COOKIE_NAME, get_user_from_cookie, has_permission

MAX_SESSIONS = 4
_ACTIVE_SESSIONS = 0
_SESSION_LOCK = asyncio.Lock()


def _clamp(val: int, lo: int, hi: int) -> int:
    return max(lo, min(hi, val))


def _set_winsize(fd: int, rows: int, cols: int) -> None:
    try:
        winsize = struct.pack("HHHH", rows, cols, 0, 0)
        fcntl.ioctl(fd, termios.TIOCSWINSZ, winsize)
    except OSError:
        pass


def _choose_shell() -> str:
    prefix_bash = "/data/data/com.termux/files/usr/bin/bash"
    if os.path.isfile(prefix_bash) and os.access(prefix_bash, os.X_OK):
        return prefix_bash
    for candidate in ("bash", "sh"):
        found = shutil.which(candidate)
        if found:
            return found
    return "/bin/sh"


def _cleanup_child(pid: int) -> None:
    if pid <= 0:
        return
    try:
        os.killpg(pid, signal.SIGHUP)
    except OSError:
        pass
    for _ in range(5):
        try:
            done, _ = os.waitpid(pid, os.WNOHANG)
            if done == pid:
                return
        except ChildProcessError:
            return
        time.sleep(0.05)
    try:
        os.killpg(pid, signal.SIGTERM)
    except OSError:
        pass
    for _ in range(5):
        try:
            done, _ = os.waitpid(pid, os.WNOHANG)
            if done == pid:
                return
        except ChildProcessError:
            return
        time.sleep(0.05)
    try:
        os.killpg(pid, signal.SIGKILL)
    except OSError:
        pass
    try:
        os.waitpid(pid, os.WNOHANG)
    except (ChildProcessError, OSError):
        pass


async def terminal_websocket(websocket: WebSocket) -> None:
    global _ACTIVE_SESSIONS

    token = websocket.cookies.get(COOKIE_NAME)
    user = get_user_from_cookie(token)
    if not user:
        await websocket.close(code=4401)
        return
    if not has_permission(user, "terminal"):
        await websocket.close(code=4403)
        return
    # Proteção contra Cross-Site WebSocket Hijacking (CSWSH)
    origin = websocket.headers.get("origin")
    if origin:
        host = (websocket.headers.get("host") or "").lower()
        origin_host = (urllib.parse.urlparse(origin).netloc or "").lower()
        if not host or origin_host != host:
            await websocket.close(code=4403)
            return

    async with _SESSION_LOCK:
        if _ACTIVE_SESSIONS >= MAX_SESSIONS:
            await websocket.close(code=4429)
            return
        _ACTIVE_SESSIONS += 1

    master_fd = -1
    child_pid = -1
    loop = asyncio.get_running_loop()
    reader_added = False

    try:
        await websocket.accept()

        try:
            cols = _clamp(int(websocket.query_params.get("cols", 100)), 20, 300)
        except ValueError:
            cols = 100
        try:
            rows = _clamp(int(websocket.query_params.get("rows", 30)), 10, 120)
        except ValueError:
            rows = 30

        shell = _choose_shell()
        master_fd, slave_fd = pty.openpty()
        _set_winsize(master_fd, rows, cols)

        pid = os.fork()
        if pid == 0:
            try:
                os.setsid()
                fcntl.ioctl(slave_fd, termios.TIOCSCTTY, 0)
                os.dup2(slave_fd, 0)
                os.dup2(slave_fd, 1)
                os.dup2(slave_fd, 2)
                if slave_fd > 2:
                    os.close(slave_fd)
                if master_fd > 2:
                    os.close(master_fd)

                home = str(Path.home())
                os.chdir(home)

                prefix = os.environ.get("PREFIX", "/data/data/com.termux/files/usr")
                env = os.environ.copy()
                env["HOME"] = home
                env["PREFIX"] = prefix
                env["TERM"] = "xterm-256color"
                env["COLORTERM"] = "truecolor"
                env["LANG"] = env.get("LANG") or "C.UTF-8"
                bin_dir = f"{prefix}/bin"
                if bin_dir not in env.get("PATH", ""):
                    env["PATH"] = f"{bin_dir}:{env.get('PATH', '')}"

                os.execvpe(shell, [shell, "-l"], env)
            except Exception:
                os._exit(1)

        child_pid = pid
        os.close(slave_fd)
        os.set_blocking(master_fd, False)

        queue: asyncio.Queue = asyncio.Queue()

        def on_pty_readable() -> None:
            try:
                chunk = os.read(master_fd, 16384)
                if chunk:
                    queue.put_nowait(chunk)
                else:
                    queue.put_nowait(None)
            except BlockingIOError:
                return
            except OSError:
                queue.put_nowait(None)

        loop.add_reader(master_fd, on_pty_readable)
        reader_added = True

        async def pty_to_ws() -> None:
            decoder = codecs.getincrementaldecoder("utf-8")("replace")
            while True:
                chunk = await queue.get()
                if chunk is None:
                    break
                text = decoder.decode(chunk)
                if text:
                    await websocket.send_text(text)

        async def ws_to_pty() -> None:
            while True:
                raw = await websocket.receive_text()
                try:
                    msg = json.loads(raw)
                except json.JSONDecodeError:
                    continue
                mtype = msg.get("type")
                if mtype == "input":
                    data = msg.get("data")
                    if isinstance(data, str) and data:
                        os.write(master_fd, data.encode("utf-8"))
                elif mtype == "resize":
                    try:
                        c = _clamp(int(msg.get("cols", 100)), 20, 300)
                        r = _clamp(int(msg.get("rows", 30)), 10, 120)
                        _set_winsize(master_fd, r, c)
                    except (ValueError, TypeError):
                        pass

        t_out = asyncio.create_task(pty_to_ws())
        t_in = asyncio.create_task(ws_to_pty())
        done, pending = await asyncio.wait(
            {t_out, t_in}, return_when=asyncio.FIRST_COMPLETED
        )
        for task in pending:
            task.cancel()
        for task in pending:
            try:
                await task
            except (asyncio.CancelledError, WebSocketDisconnect, Exception):
                pass
        for task in done:
            try:
                task.result()
            except (WebSocketDisconnect, asyncio.CancelledError, OSError):
                pass
    except WebSocketDisconnect:
        pass
    finally:
        if reader_added and master_fd >= 0:
            try:
                loop.remove_reader(master_fd)
            except Exception as _exc:
                logger.debug("Ignored exception in %s: %s", __name__, _exc)
        if master_fd >= 0:
            try:
                os.close(master_fd)
            except OSError:
                pass
        if child_pid > 0:
            _cleanup_child(child_pid)
        async with _SESSION_LOCK:
            _ACTIVE_SESSIONS = max(0, _ACTIVE_SESSIONS - 1)
