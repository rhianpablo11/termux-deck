import os
import shutil
import stat
import subprocess
import tarfile
import tempfile
import uuid
import zipfile
from pathlib import Path
from typing import Any, Dict, List, Optional, Set, Tuple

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
                except NotImplementedError:
                    if dest.exists():
                        dest.unlink(missing_ok=True)
                    return _extract_via_cli(
                        "7z", archive_path, target_dir, max_bytes, password, dir_mode, file_mode
                    )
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


_INCOMPRESSIBLE_EXTS = {
    ".mp4", ".mkv", ".webm", ".mov", ".avi", ".m4v", ".ts", ".flv", ".wmv",
    ".jpg", ".jpeg", ".png", ".webp", ".gif", ".heic", ".heif", ".avif",
    ".mp3", ".m4a", ".aac", ".ogg", ".opus", ".flac", ".wma",
    ".zip", ".rar", ".7z", ".gz", ".xz", ".bz2", ".tgz", ".tbz2", ".txz",
}

_FORMAT_EXTS = {
    "zip": ".zip",
    "7z": ".7z",
    "tar.gz": ".tar.gz",
    "rar": ".rar",
}


def get_compress_formats() -> List[Dict[str, Any]]:
    has_7z = bool(_find_7z_bin())
    has_rar = bool(shutil.which("rar"))
    return [
        {
            "id": "zip",
            "label": "ZIP (.zip)",
            "ext": ".zip",
            "available": True,
            "supports_password": has_7z,
            "note": "Universal — rápido para fotos e vídeos",
        },
        {
            "id": "7z",
            "label": "7-Zip (.7z)",
            "ext": ".7z",
            "available": has_7z,
            "supports_password": has_7z,
            "note": "Alta compressão com senha opcional (AES-256)",
        },
        {
            "id": "tar.gz",
            "label": "TAR.GZ (.tar.gz)",
            "ext": ".tar.gz",
            "available": True,
            "supports_password": False,
            "note": "Padrão Linux/Unix",
        },
        {
            "id": "rar",
            "label": "RAR (.rar)",
            "ext": ".rar",
            "available": has_rar,
            "supports_password": has_rar,
            "note": (
                "Formato WinRAR"
                if has_rar
                else "Criação .rar requer o binário proprietário 'rar' (extração funciona via unrar). Use .zip ou .7z."
            ),
        },
    ]


def _sanitize_archive_name(raw_name: str, ext: str) -> str:
    clean = "".join(c for c in (raw_name or "") if c not in '<>:"/\\|?*\x00').strip(" .")
    if not clean:
        clean = "arquivo"
    low = clean.lower()
    if low.endswith(ext.lower()):
        stem = clean[: -len(ext)].strip(" .") or "arquivo"
        return f"{stem}{ext}"
    # Remove known mismatched archive suffix if user typed e.g. "fotos.zip" while choosing .7z
    for known in ARCHIVE_SUFFIXES:
        if low.endswith(known):
            stem = clean[: -len(known)].strip(" .") or "arquivo"
            return f"{stem}{ext}"
    return f"{clean}{ext}"


def _unique_archive_file(dest_dir: Path, filename: str, ext: str) -> Path:
    candidate = dest_dir / filename
    if not candidate.exists() and not candidate.is_symlink():
        return candidate
    stem = filename[: -len(ext)] if filename.lower().endswith(ext.lower()) else Path(filename).stem
    return dest_dir / f"{stem}_{uuid.uuid4().hex[:6]}{ext}"


def _is_skipped_dir(path: Path, skip_dirs: Set[str]) -> bool:
    if not skip_dirs:
        return False
    try:
        ps = str(path.resolve())
    except OSError:
        return True
    for s in skip_dirs:
        if ps == s or ps.startswith(s + os.sep):
            return True
    return False


def _unique_arc_top(name: str, used: Set[str], is_dir: bool) -> str:
    if name not in used:
        used.add(name)
        return name
    p = Path(name)
    idx = 2
    while True:
        cand = f"{name}_{idx}" if is_dir else f"{p.stem}_{idx}{p.suffix}"
        if cand not in used:
            used.add(cand)
            return cand
        idx += 1


def _collect_entries(
    targets: List[Path],
    skip_dirs: Optional[Set[str]] = None,
) -> Tuple[List[Tuple[Path, str]], List[str], int]:
    skips = {str(Path(s).resolve()) for s in (skip_dirs or set())}
    entries: List[Tuple[Path, str]] = []
    empty_dirs: List[str] = []
    total_bytes = 0
    used_tops: Set[str] = set()

    for raw_t in targets:
        try:
            lstat = raw_t.lstat()
        except OSError:
            continue
        if stat.S_ISLNK(lstat.st_mode):
            continue
        if _is_skipped_dir(raw_t, skips):
            continue

        if stat.S_ISREG(lstat.st_mode):
            arc = _unique_arc_top(raw_t.name, used_tops, is_dir=False)
            entries.append((raw_t, arc))
            total_bytes += int(lstat.st_size)
        elif stat.S_ISDIR(lstat.st_mode):
            top = _unique_arc_top(raw_t.name or "pasta", used_tops, is_dir=True)
            dir_had_file = False
            for dirpath, dirnames, filenames in os.walk(raw_t, followlinks=False):
                dp = Path(dirpath)
                safe_dirs: List[str] = []
                for d in sorted(dirnames, key=str.lower):
                    cand_d = dp / d
                    if cand_d.is_symlink() or _is_skipped_dir(cand_d, skips):
                        continue
                    safe_dirs.append(d)
                dirnames[:] = safe_dirs

                rel_dp = dp.relative_to(raw_t)
                arc_dir = f"{top}/{str(rel_dp).replace(os.sep, '/')}" if str(rel_dp) != "." else top

                has_reg = False
                for fname in sorted(filenames, key=str.lower):
                    fp = dp / fname
                    try:
                        fst = fp.lstat()
                    except OSError:
                        continue
                    if not stat.S_ISREG(fst.st_mode):
                        continue
                    has_reg = True
                    dir_had_file = True
                    entries.append((fp, f"{arc_dir}/{fname}"))
                    total_bytes += int(fst.st_size)
                    if len(entries) > MAX_FILES:
                        raise HTTPException(
                            status_code=400,
                            detail=f"A seleção excede o limite de segurança ({MAX_FILES} arquivos).",
                        )
                    if total_bytes > MAX_TOTAL_BYTES:
                        raise HTTPException(
                            status_code=400,
                            detail="O tamanho total excede o limite de segurança (4 GB).",
                        )
                if not has_reg and not safe_dirs:
                    empty_dirs.append(arc_dir)
            if not dir_had_file and top not in empty_dirs:
                empty_dirs.append(top)

        if len(entries) > MAX_FILES:
            raise HTTPException(
                status_code=400,
                detail=f"A seleção excede o limite de segurança ({MAX_FILES} arquivos).",
            )
        if total_bytes > MAX_TOTAL_BYTES:
            raise HTTPException(
                status_code=400,
                detail="O tamanho total excede o limite de segurança (4 GB).",
            )

    if not entries and not empty_dirs:
        raise HTTPException(status_code=400, detail="Nenhum arquivo válido selecionado para compactar.")
    return entries, empty_dirs, total_bytes


def _stage_entries_for_cli(
    entries: List[Tuple[Path, str]],
    empty_dirs: List[str],
    staging_parent: Path,
) -> Path:
    staging = Path(tempfile.mkdtemp(prefix=".cmp.", dir=str(staging_parent)))
    try:
        os.chmod(staging, 0o700)
    except OSError:
        pass
    try:
        for d_arc in empty_dirs:
            d_dst = staging / d_arc
            d_dst.mkdir(parents=True, exist_ok=True)
        for fp, arc in entries:
            dst = staging / arc
            dst.parent.mkdir(parents=True, exist_ok=True)
            try:
                os.link(str(fp), str(dst))
            except (AttributeError, OSError):
                shutil.copy2(str(fp), str(dst))
        return staging
    except Exception:
        shutil.rmtree(staging, ignore_errors=True)
        raise


def _write_python_zip(
    out_path: Path,
    entries: List[Tuple[Path, str]],
    empty_dirs: List[str],
    compress_level: int = 6,
) -> None:
    with zipfile.ZipFile(out_path, "w", allowZip64=True) as zf:
        for d_arc in empty_dirs:
            arc_d = d_arc.rstrip("/") + "/"
            zf.writestr(zipfile.ZipInfo(arc_d), b"")
        for fp, arc in entries:
            comp = (
                zipfile.ZIP_STORED
                if fp.suffix.lower() in _INCOMPRESSIBLE_EXTS
                else zipfile.ZIP_DEFLATED
            )
            if comp == zipfile.ZIP_DEFLATED:
                zf.write(fp, arcname=arc, compress_type=comp, compresslevel=compress_level)
            else:
                zf.write(fp, arcname=arc, compress_type=comp)


def compress_paths(
    targets: List[Path],
    dest_dir: Path,
    archive_name: str,
    fmt: str = "zip",
    password: Optional[str] = None,
    file_mode: int = 0o644,
    skip_dirs: Optional[Set[str]] = None,
) -> Dict[str, Any]:
    fmt_clean = (fmt or "zip").strip().lower()
    if fmt_clean not in _FORMAT_EXTS:
        raise HTTPException(status_code=400, detail="Formato inválido. Use zip, 7z, tar.gz ou rar.")
    if not dest_dir.exists() or not dest_dir.is_dir():
        raise HTTPException(status_code=404, detail="Pasta de destino não encontrada.")

    ext = _FORMAT_EXTS[fmt_clean]
    clean_name = _sanitize_archive_name(archive_name, ext)
    out_path = _unique_archive_file(dest_dir, clean_name, ext)

    entries, empty_dirs, total_bytes = _collect_entries(targets, skip_dirs=skip_dirs)
    max_bytes = _max_allowed_bytes(dest_dir)
    if total_bytes > max_bytes:
        raise HTTPException(
            status_code=507,
            detail="Espaço livre insuficiente no servidor para criar este arquivo compactado.",
        )

    tmp_path = dest_dir / f".compress.{uuid.uuid4().hex[:8]}.tmp{ext}"
    staging: Optional[Path] = None
    try:
        if fmt_clean == "zip" and not password:
            _write_python_zip(tmp_path, entries, empty_dirs, compress_level=6)
        elif fmt_clean == "tar.gz":
            with tarfile.open(tmp_path, "w:gz", compresslevel=6) as tf:
                for d_arc in empty_dirs:
                    ti = tarfile.TarInfo(name=d_arc.rstrip("/"))
                    ti.type = tarfile.DIRTYPE
                    ti.mode = 0o755
                    tf.addfile(ti)
                for fp, arc in entries:
                    tf.add(str(fp), arcname=arc, recursive=False)
        elif fmt_clean == "zip" and password:
            seven_bin = _find_7z_bin()
            if not seven_bin:
                raise HTTPException(
                    status_code=501,
                    detail="ZIP com senha requer o utilitário '7z' instalado no servidor.",
                )
            staging = _stage_entries_for_cli(entries, empty_dirs, dest_dir)
            cmd = [seven_bin, "a", "-tzip", "-y", "-mmt=2", "-mem=AES256", f"-p{password}", str(tmp_path), "."]
            res = subprocess.run(cmd, cwd=str(staging), stdin=subprocess.DEVNULL, capture_output=True, text=True, timeout=300, check=False)
            if res.returncode != 0:
                err_txt = ((res.stderr or "") + " " + (res.stdout or "")).strip()
                raise HTTPException(status_code=400, detail=f"Falha ao criar ZIP protegido: {err_txt[-220:] or f'código {res.returncode}'}")
        elif fmt_clean == "7z":
            seven_bin = _find_7z_bin()
            if not seven_bin:
                raise HTTPException(
                    status_code=501,
                    detail="Utilitário '7z' não está instalado neste servidor.",
                )
            staging = _stage_entries_for_cli(entries, empty_dirs, dest_dir)
            cmd = [seven_bin, "a", "-t7z", "-y", "-mmt=2"]
            if password:
                cmd += [f"-p{password}", "-mhe=on"]
            cmd += [str(tmp_path), "."]
            res = subprocess.run(cmd, cwd=str(staging), stdin=subprocess.DEVNULL, capture_output=True, text=True, timeout=300, check=False)
            if res.returncode != 0:
                err_txt = ((res.stderr or "") + " " + (res.stdout or "")).strip()
                raise HTTPException(status_code=400, detail=f"Falha ao criar .7z: {err_txt[-220:] or f'código {res.returncode}'}")
        elif fmt_clean == "rar":
            rar_bin = shutil.which("rar")
            if not rar_bin:
                raise HTTPException(
                    status_code=501,
                    detail="Criação de arquivos .rar requer o utilitário proprietário 'rar' (não instalado neste servidor). Use .zip ou .7z.",
                )
            staging = _stage_entries_for_cli(entries, empty_dirs, dest_dir)
            cmd = [rar_bin, "a", "-r", "-y"]
            if password:
                cmd.append(f"-hp{password}")
            cmd += [str(tmp_path), "."]
            res = subprocess.run(cmd, cwd=str(staging), stdin=subprocess.DEVNULL, capture_output=True, text=True, timeout=300, check=False)
            if res.returncode != 0:
                err_txt = ((res.stderr or "") + " " + (res.stdout or "")).strip()
                raise HTTPException(status_code=400, detail=f"Falha ao criar .rar: {err_txt[-220:] or f'código {res.returncode}'}")

        if not tmp_path.exists():
            raise HTTPException(status_code=500, detail="Arquivo compactado não foi gerado.")
        os.replace(str(tmp_path), str(out_path))
        try:
            os.chmod(out_path, file_mode)
        except OSError:
            pass
        return {
            "ok": True,
            "path": str(out_path),
            "name": out_path.name,
            "size": int(out_path.stat().st_size),
            "format": fmt_clean,
            "files_count": len(entries),
        }
    except subprocess.TimeoutExpired:
        raise HTTPException(status_code=504, detail="Tempo esgotado ao compactar os arquivos.")
    finally:
        if staging is not None:
            shutil.rmtree(staging, ignore_errors=True)
        if tmp_path.exists():
            tmp_path.unlink(missing_ok=True)


def build_download_zip(
    targets: List[Path],
    archive_name: str,
    skip_dirs: Optional[Set[str]] = None,
    temp_parent: Optional[Path] = None,
    file_mode: int = 0o600,
) -> Tuple[Path, Path, str]:
    base_tmp = (temp_parent or Path(tempfile.gettempdir())).resolve()
    base_tmp.mkdir(parents=True, exist_ok=True)
    try:
        os.chmod(base_tmp, 0o700)
    except OSError:
        pass

    entries, empty_dirs, total_bytes = _collect_entries(targets, skip_dirs=skip_dirs)
    max_bytes = _max_allowed_bytes(base_tmp)
    if total_bytes > max_bytes:
        raise HTTPException(
            status_code=507,
            detail="Espaço livre insuficiente no servidor para empacotar este download.",
        )

    clean_name = _sanitize_archive_name(archive_name, ".zip")
    tmp_dir = Path(tempfile.mkdtemp(prefix="dlzip.", dir=str(base_tmp)))
    try:
        os.chmod(tmp_dir, 0o700)
    except OSError:
        pass
    zip_path = tmp_dir / "bundle.zip"
    try:
        _write_python_zip(zip_path, entries, empty_dirs, compress_level=1)
        try:
            os.chmod(zip_path, file_mode)
        except OSError:
            pass
        return tmp_dir, zip_path, clean_name
    except Exception:
        shutil.rmtree(tmp_dir, ignore_errors=True)
        raise


def cleanup_temp_dir(tmp_dir: Path) -> None:
    shutil.rmtree(tmp_dir, ignore_errors=True)
