import os
import shutil
import stat
import subprocess
import tarfile
import tempfile
import uuid
import zipfile
from pathlib import Path
from typing import Any, Dict, Optional

from fastapi import HTTPException

ARCHIVE_SUFFIXES = (
    ".tar.gz",
    ".tar.bz2",
    ".tar.xz",
    ".tgz",
    ".tbz2",
    ".txz",
    ".tar",
    ".zip",
    ".rar",
    ".7z",
)

MAX_FILES = 2000
MAX_TOTAL_BYTES = 4 * 1024 * 1024 * 1024  # 4 GB
MIN_FREE_DISK_BYTES = 512 * 1024 * 1024   # 512 MB safety reserve
_CHUNK = 256 * 1024


def is_archive_name(name: str) -> bool:
    low = (name or "").lower()
    return any(low.endswith(suf) for suf in ARCHIVE_SUFFIXES)


def archive_stem(name: str) -> str:
    low = (name or "").lower()
    for suf in ARCHIVE_SUFFIXES:
        if low.endswith(suf):
            stem = name[: len(name) - len(suf)].strip(" .")
            return stem or "extraido"
    return Path(name).stem or "extraido"


def _is_safe_member_name(raw_name: str) -> bool:
    if not raw_name or "\x00" in raw_name:
        return False
    norm = raw_name.replace("\\", "/")
    if norm.startswith("/") or (len(norm) >= 2 and norm[1] == ":"):
        return False
    parts = norm.split("/")
    for p in parts:
        if p == "..":
            return False
    return True


def _safe_join(base_dir: Path, raw_name: str) -> Path:
    if not _is_safe_member_name(raw_name):
        raise HTTPException(
            status_code=400, detail=f"Arquivo compacto contém caminho inseguro: {raw_name}"
        )
    rel = raw_name.replace("\\", "/").lstrip("/")
    target = (base_dir / rel).resolve()
    try:
        target.relative_to(base_dir.resolve())
    except ValueError:
        raise HTTPException(
            status_code=400, detail=f"Tentativa de path traversal bloqueada: {raw_name}"
        )
    return target


def _max_allowed_bytes(parent_dir: Path) -> int:
    try:
        free = shutil.disk_usage(parent_dir).free
    except OSError:
        return MAX_TOTAL_BYTES
    if free <= MIN_FREE_DISK_BYTES:
        raise HTTPException(
            status_code=507,
            detail="Espaço livre insuficiente no servidor (menos de 512 MB disponíveis).",
        )
    return min(MAX_TOTAL_BYTES, max(0, free - MIN_FREE_DISK_BYTES))


def _unique_extract_dir(parent_dir: Path, base_name: str) -> Path:
    clean = "".join(c for c in base_name if c not in '<>:"/\\|?*\x00').strip(" .") or "extraido"
    candidate = parent_dir / clean
    if not candidate.exists() and not candidate.is_symlink():
        return candidate
    return parent_dir / f"{clean}_{uuid.uuid4().hex[:6]}"


def _find_7z_bin() -> Optional[str]:
    for cand in ("7zz", "7z", "7za"):
        found = shutil.which(cand)
        if found:
            return found
    return None


def _extract_zip(
    archive_path: Path,
    target_dir: Path,
    max_bytes: int,
    password: Optional[str],
    dir_mode: int,
    file_mode: int,
) -> Dict[str, Any]:
    pwd_bytes = password.encode("utf-8") if password else None
    extracted_files = 0
    total_bytes = 0
    skipped = 0

    try:
        with zipfile.ZipFile(archive_path, "r") as zf:
            infos = zf.infolist()
            if len(infos) > MAX_FILES:
                raise HTTPException(
                    status_code=400,
                    detail=f"O arquivo contém mais de {MAX_FILES} itens (limite de segurança).",
                )
            for info in infos:
                # Bloqueia symlinks POSIX armazenados em ZIP
                unix_mode = info.external_attr >> 16
                if stat.S_ISLNK(unix_mode):
                    skipped += 1
                    continue
                if info.is_dir():
                    _safe_join(target_dir, info.filename)
                    continue
                _safe_join(target_dir, info.filename)
                if info.file_size < 0:
                    raise HTTPException(status_code=400, detail="Entrada ZIP inválida.")
                if (total_bytes + info.file_size) > max_bytes:
                    raise HTTPException(
                        status_code=400,
                        detail="Conteúdo extraído excederia o limite de espaço seguro.",
                    )

            for info in infos:
                unix_mode = info.external_attr >> 16
                if stat.S_ISLNK(unix_mode):
                    continue
                dest = _safe_join(target_dir, info.filename)
                if info.is_dir():
                    dest.mkdir(parents=True, exist_ok=True)
                    try:
                        os.chmod(dest, dir_mode)
                    except OSError:
                        pass
                    continue

                dest.parent.mkdir(parents=True, exist_ok=True)
                try:
                    with zf.open(info, "r", pwd=pwd_bytes) as src, dest.open("wb") as dst:
                        while True:
                            chunk = src.read(_CHUNK)
                            if not chunk:
                                break
                            total_bytes += len(chunk)
                            if total_bytes > max_bytes:
                                raise HTTPException(
                                    status_code=400,
                                    detail="Extração interrompida: limite de tamanho/espaço excedido.",
                                )
                            dst.write(chunk)
                    os.chmod(dest, file_mode)
                    extracted_files += 1
                except RuntimeError as exc:
                    if dest.exists():
                        dest.unlink(missing_ok=True)
                    msg = str(exc).lower()
                    if "password" in msg or "encrypted" in msg:
                        raise HTTPException(
                            status_code=400,
                            detail="Este arquivo é protegido por senha. Informe a senha para extrair.",
                        )
                    raise HTTPException(status_code=400, detail=f"Falha ao extrair ZIP: {exc}")
    except zipfile.BadZipFile:
        raise HTTPException(status_code=400, detail="Arquivo .zip corrompido ou inválido.")

    return {
        "extracted_files": extracted_files,
        "extracted_bytes": total_bytes,
        "skipped": skipped,
    }


def _extract_tar(
    archive_path: Path,
    target_dir: Path,
    max_bytes: int,
    dir_mode: int,
    file_mode: int,
) -> Dict[str, Any]:
    extracted_files = 0
    total_bytes = 0
    skipped = 0

    try:
        with tarfile.open(archive_path, "r:*") as tf:
            members = tf.getmembers()
            if len(members) > MAX_FILES:
                raise HTTPException(
                    status_code=400,
                    detail=f"O arquivo contém mais de {MAX_FILES} itens (limite de segurança).",
                )
            for m in members:
                if m.issym() or m.islnk() or m.isdev():
                    skipped += 1
                    continue
                _safe_join(target_dir, m.name)
                if m.isfile() and (total_bytes + max(0, m.size)) > max_bytes:
                    raise HTTPException(
                        status_code=400,
                        detail="Conteúdo extraído excederia o limite de espaço seguro.",
                    )

            for m in members:
                if m.issym() or m.islnk() or m.isdev():
                    continue
                dest = _safe_join(target_dir, m.name)
                if m.isdir():
                    dest.mkdir(parents=True, exist_ok=True)
                    try:
                        os.chmod(dest, dir_mode)
                    except OSError:
                        pass
                    continue
                if not m.isfile():
                    skipped += 1
                    continue
                dest.parent.mkdir(parents=True, exist_ok=True)
                src = tf.extractfile(m)
                if src is None:
                    skipped += 1
                    continue
                with src, dest.open("wb") as dst:
                    while True:
                        chunk = src.read(_CHUNK)
                        if not chunk:
                            break
                        total_bytes += len(chunk)
                        if total_bytes > max_bytes:
                            raise HTTPException(
                                status_code=400,
                                detail="Extração interrompida: limite de tamanho/espaço excedido.",
                            )
                        dst.write(chunk)
                os.chmod(dest, file_mode)
                extracted_files += 1
    except tarfile.TarError as exc:
        raise HTTPException(status_code=400, detail=f"Arquivo tar inválido ou corrompido: {exc}")

    return {
        "extracted_files": extracted_files,
        "extracted_bytes": total_bytes,
        "skipped": skipped,
    }


def _extract_via_cli(
    kind: str,
    archive_path: Path,
    target_dir: Path,
    max_bytes: int,
    password: Optional[str],
    dir_mode: int,
    file_mode: int,
) -> Dict[str, Any]:
    parent_dir = target_dir.parent
    if kind == "rar":
        unrar_bin = shutil.which("unrar")
        if not unrar_bin:
            raise HTTPException(
                status_code=501,
                detail="Utilitário 'unrar' não está instalado no servidor.",
            )
    else:
        seven_bin = _find_7z_bin()
        if not seven_bin:
            raise HTTPException(
                status_code=501,
                detail="Utilitário '7zip' (7zz/7z) não está instalado no servidor.",
            )

    staging = Path(tempfile.mkdtemp(prefix=".ext.", dir=str(parent_dir)))
    try:
        try:
            os.chmod(staging, 0o700)
        except OSError:
            pass

        if kind == "rar":
            cmd = [unrar_bin, "x", "-o+", "-y", "-idq"]
            cmd.append(f"-p{password}" if password else "-p-")
            cmd += [str(archive_path), str(staging) + "/"]
        else:
            cmd = [seven_bin, "x", "-y", "-aoa", f"-o{staging}"]
            cmd.append(f"-p{password}" if password else "-p-")
            cmd.append(str(archive_path))

        try:
            res = subprocess.run(
                cmd,
                stdin=subprocess.DEVNULL,
                capture_output=True,
                text=True,
                timeout=180,
                check=False,
            )
        except subprocess.TimeoutExpired:
            raise HTTPException(status_code=504, detail="Tempo esgotado ao extrair o arquivo.")

        if res.returncode != 0:
            err_txt = ((res.stderr or "") + " " + (res.stdout or "")).strip()
            low_err = err_txt.lower()
            if "password" in low_err or "wrong password" in low_err or "encrypted" in low_err:
                raise HTTPException(
                    status_code=400,
                    detail="Senha incorreta ou arquivo protegido por senha.",
                )
            raise HTTPException(
                status_code=400,
                detail=f"Falha ao extrair ({kind}): {err_txt[-220:] or f'código {res.returncode}'}",
            )

        extracted_files = 0
        total_bytes = 0
        skipped = 0

        for dirpath, dirnames, filenames in os.walk(staging, followlinks=False):
            dp = Path(dirpath)
            rel_dir = dp.relative_to(staging)
            # Evita seguir symlinks de diretório
            safe_dirs = []
            for d in dirnames:
                sub = dp / d
                if sub.is_symlink():
                    skipped += 1
                else:
                    safe_dirs.append(d)
            dirnames[:] = safe_dirs

            for d in safe_dirs:
                rel_d = str(rel_dir / d) if str(rel_dir) != "." else d
                dst_d = _safe_join(target_dir, rel_d)
                dst_d.mkdir(parents=True, exist_ok=True)
                try:
                    os.chmod(dst_d, dir_mode)
                except OSError:
                    pass

            for fname in filenames:
                src_f = dp / fname
                try:
                    lstat = src_f.lstat()
                except OSError:
                    skipped += 1
                    continue
                if not stat.S_ISREG(lstat.st_mode):
                    skipped += 1
                    continue
                extracted_files += 1
                if extracted_files > MAX_FILES:
                    raise HTTPException(
                        status_code=400,
                        detail=f"O arquivo contém mais de {MAX_FILES} itens (limite de segurança).",
                    )
                total_bytes += lstat.st_size
                if total_bytes > max_bytes:
                    raise HTTPException(
                        status_code=400,
                        detail="Conteúdo extraído excederia o limite de espaço seguro.",
                    )
                rel_f = str(rel_dir / fname) if str(rel_dir) != "." else fname
                dst_f = _safe_join(target_dir, rel_f)
                dst_f.parent.mkdir(parents=True, exist_ok=True)
                shutil.move(str(src_f), str(dst_f))
                try:
                    os.chmod(dst_f, file_mode)
                except OSError:
                    pass

        return {
            "extracted_files": extracted_files,
            "extracted_bytes": total_bytes,
            "skipped": skipped,
        }
    finally:
        shutil.rmtree(staging, ignore_errors=True)


def extract_archive(
    archive_path: Path,
    mode: str = "subfolder",
    password: Optional[str] = None,
    dir_mode: int = 0o755,
    file_mode: int = 0o644,
) -> Dict[str, Any]:
    if not archive_path.exists() or not archive_path.is_file():
        raise HTTPException(status_code=404, detail="Arquivo compacto não encontrado.")
    if not is_archive_name(archive_path.name):
        raise HTTPException(
            status_code=400,
            detail="Formato não suportado. Use .zip, .rar, .7z, .tar, .tar.gz, .tgz, .tar.bz2 ou .tar.xz.",
        )

    parent_dir = archive_path.parent
    max_bytes = _max_allowed_bytes(parent_dir)

    if mode == "here":
        target_dir = parent_dir
    else:
        target_dir = _unique_extract_dir(parent_dir, archive_stem(archive_path.name))
        target_dir.mkdir(parents=True, exist_ok=True)
        try:
            os.chmod(target_dir, dir_mode)
        except OSError:
            pass

    low = archive_path.name.lower()
    try:
        if low.endswith(".zip"):
            stats = _extract_zip(archive_path, target_dir, max_bytes, password, dir_mode, file_mode)
        elif low.endswith((".tar.gz", ".tar.bz2", ".tar.xz", ".tgz", ".tbz2", ".txz", ".tar")):
            stats = _extract_tar(archive_path, target_dir, max_bytes, dir_mode, file_mode)
        elif low.endswith(".rar"):
            stats = _extract_via_cli("rar", archive_path, target_dir, max_bytes, password, dir_mode, file_mode)
        elif low.endswith(".7z"):
            stats = _extract_via_cli("7z", archive_path, target_dir, max_bytes, password, dir_mode, file_mode)
        else:
            raise HTTPException(status_code=400, detail="Formato de arquivo compacto não suportado.")
    except HTTPException:
        if mode != "here" and target_dir.exists():
            try:
                if not any(target_dir.iterdir()):
                    target_dir.rmdir()
            except OSError:
                pass
        raise

    return {
        "ok": True,
        "destination": str(target_dir),
        **stats,
    }
