"""Testes automatizados de segurança, criptografia S9VT2, RBAC, SSRF, CSRF e conflitos."""

from __future__ import annotations

import hashlib
import json
import os
import secrets
import struct
import sys
import urllib.request
from pathlib import Path

import pytest
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from fastapi import HTTPException
from fastapi.testclient import TestClient

BACKEND_DIR = Path(__file__).resolve().parents[1]
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from s9_deck import app as app_mod
from s9_deck import auth as auth_mod
from s9_deck import downloader as dl_mod
from s9_deck import file_manager as fm_mod
from s9_deck import move_jobs as mj_mod
from s9_deck import process_manager as pm_mod
from s9_deck import vault as vault_mod


def _make_legacy_v1_file(path: Path, key: bytes, name: str, content: bytes) -> bytes:
    """Cria um arquivo S9VT1 válido (legado) com nonce compartilhado para testar leitura e migração."""
    base_nonce = os.urandom(12)
    aes = AESGCM(key)
    meta = {
        "name": name,
        "size": len(content),
        "modified": 1700000000,
        "mime": "text/plain",
    }
    meta_raw = json.dumps(meta, ensure_ascii=False).encode("utf-8")
    meta_ct = aes.encrypt(base_nonce, meta_raw, b"S9VT1-META")
    prefix = struct.pack("<5sI12sI", b"S9VT1", vault_mod._CHUNK_SIZE, base_nonce, len(meta_ct))
    body_ct = b""
    if content:
        nc = vault_mod._derive_chunk_nonce(base_nonce, 1)
        body_ct = aes.encrypt(nc, content, struct.pack(">Q", 0))
    path.write_bytes(prefix + meta_ct + body_ct)
    return base_nonce


def _patch_vault_dirs(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> Path:
    vdir = (tmp_path / "vault").resolve()
    open_d = vdir / "open"
    enc_d = vdir / "enc"
    cache_d = vdir / ".cache" / "thumbs"
    cfg_f = vdir / "config.json"
    monkeypatch.setattr(vault_mod, "VAULT_DIR", vdir)
    monkeypatch.setattr(vault_mod, "VAULT_OPEN_DIR", open_d)
    monkeypatch.setattr(vault_mod, "VAULT_ENC_DIR", enc_d)
    monkeypatch.setattr(vault_mod, "VAULT_CACHE_DIR", cache_d)
    monkeypatch.setattr(vault_mod, "VAULT_CONFIG", cfg_f)
    vault_mod._SESSIONS.clear()
    vault_mod._FAILED_UNLOCKS.clear()
    return vdir


def test_vault_s9vt2_rename_rotates_meta_nonce(monkeypatch: pytest.MonkeyPatch, tmp_path: Path):
    _patch_vault_dirs(monkeypatch, tmp_path)
    st = vault_mod.setup_vault("admin", "1234", auto_lock_minutes=10, session_id="sid1")
    assert st["configured"] is True
    assert st["unlocked"] is True

    cfg = json.loads(vault_mod.VAULT_CONFIG.read_text(encoding="utf-8"))
    assert cfg["kdf_iters"] == 600_000

    # Grava arquivo no Espaço Isolado (Opção A) e cifra para Opção B (S9VT2)
    src = vault_mod.VAULT_OPEN_DIR / "segredo.txt"
    payload = b"conteudo-confidencial-s9vt2-ok"
    src.write_bytes(payload)
    key = vault_mod.require_unlocked_key("admin", "sid1")
    created = vault_mod.encrypt_path_tree(src, key, delete_original=True)
    assert len(created) == 1
    enc_items = vault_mod.enc_list(key)
    assert len(enc_items) == 1
    fid = enc_items[0]["id"]
    enc_fp = vault_mod.VAULT_ENC_DIR / f"{fid}.s9enc"
    raw_before = enc_fp.read_bytes()
    assert raw_before[:5] == b"S9VT2"
    body_nonce_before = raw_before[9:21]
    meta_nonce_before = raw_before[21:33]

    # Renomear deve trocar meta_nonce (zero reuso de nonce AES-GCM) preservando conteúdo
    renamed = vault_mod.enc_rename(fid, "novo_nome.txt", key)
    assert renamed["name"] == "novo_nome.txt"
    raw_after = enc_fp.read_bytes()
    assert raw_after[:5] == b"S9VT2"
    assert raw_after[9:21] == body_nonce_before
    assert raw_after[21:33] != meta_nonce_before

    content = vault_mod.enc_read_content(fid, key)
    assert content["content"] == payload.decode("utf-8")


def test_vault_s9vt1_backward_read_rename_upgrade_and_migrate(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
):
    _patch_vault_dirs(monkeypatch, tmp_path)
    # Config legado sem kdf_iters (150k iterações)
    v_salt = secrets.token_hex(16)
    e_salt = secrets.token_hex(16)
    vault_mod._ensure_vault_dirs()
    legacy_cfg = {
        "verifier_salt": v_salt,
        "verifier_hash": hashlib.pbkdf2_hmac("sha256", b"abcd", bytes.fromhex(v_salt), 150_000, dklen=32).hex(),
        "enc_salt": e_salt,
        "auto_lock_minutes": 10,
    }
    vault_mod.VAULT_CONFIG.write_text(json.dumps(legacy_cfg), encoding="utf-8")

    st = vault_mod.unlock_vault("admin", "abcd", session_id="sid-leg")
    assert st["unlocked"] is True
    key = vault_mod.require_unlocked_key("admin", "sid-leg")

    id_rename = "a" * 24
    id_migrate = "b" * 24
    fp1 = vault_mod.VAULT_ENC_DIR / f"{id_rename}.s9enc"
    fp2 = vault_mod.VAULT_ENC_DIR / f"{id_migrate}.s9enc"
    old_nonce_1 = _make_legacy_v1_file(fp1, key, "antigo1.txt", b"dados-v1-um")
    _make_legacy_v1_file(fp2, key, "antigo2.txt", b"dados-v1-dois")

    st2 = vault_mod.get_status("admin", "sid-leg")
    assert st2["legacy_v1_count"] == 2

    # Leitura compatível de S9VT1
    assert vault_mod.enc_read_content(id_rename, key)["content"] == "dados-v1-um"

    # Rename em S9VT1 deve recifrar para S9VT2 com nonces novos
    vault_mod.enc_rename(id_rename, "atualizado1.txt", key)
    raw1 = fp1.read_bytes()
    assert raw1[:5] == b"S9VT2"
    assert raw1[9:21] != old_nonce_1
    assert raw1[21:33] != old_nonce_1
    assert vault_mod.enc_read_content(id_rename, key)["content"] == "dados-v1-um"

    # Migração em lote deve atualizar o restante
    mig = vault_mod.enc_migrate_legacy(key)
    assert mig["migrated"] == 1
    assert mig["errors"] == []
    assert fp2.read_bytes()[:5] == b"S9VT2"
    assert vault_mod.enc_read_content(id_migrate, key)["content"] == "dados-v1-dois"
    assert vault_mod.get_status("admin", "sid-leg")["legacy_v1_count"] == 0


def test_file_manager_path_isolation(monkeypatch: pytest.MonkeyPatch, tmp_path: Path):
    home = (tmp_path / "home").resolve()
    deck = (home / ".s9-deck").resolve()
    vdir = (deck / "vault").resolve()
    ssh_dir = (home / ".ssh").resolve()
    boot_dir = (home / ".termux" / "boot").resolve()
    bashrc = (home / ".bashrc").resolve()
    custom = (home / "users" / "alice").resolve()
    media = (home / "Downloads" / "media").resolve()

    for d in (deck, vdir, ssh_dir, boot_dir, custom, media):
        d.mkdir(parents=True, exist_ok=True)
    bashrc.write_text("# bashrc\n", encoding="utf-8")
    (home / ".bash_profile").write_text("# bp\n", encoding="utf-8")
    (home / ".profile").write_text("# p\n", encoding="utf-8")
    (home / ".zshrc").write_text("# z\n", encoding="utf-8")
    (ssh_dir / "authorized_keys").write_text("ssh-ed25519 TEST\n", encoding="utf-8")
    (boot_dir / "start.sh").write_text("#!/bin/sh\n", encoding="utf-8")
    (deck / "auth.json").write_text("{}\n", encoding="utf-8")

    monkeypatch.setattr(fm_mod, "HOME_DIR", home)
    monkeypatch.setattr(fm_mod, "DECK_DIR", deck)
    monkeypatch.setattr(fm_mod, "MEDIA_ROOT", media)
    monkeypatch.setattr(fm_mod, "FORBIDDEN_DIRS", {str(deck.resolve()), str(vdir.resolve())})
    monkeypatch.setattr(fm_mod, "_NON_ADMIN_FORBIDDEN_DIRS", {ssh_dir.resolve(), boot_dir.resolve()})
    monkeypatch.setattr(
        fm_mod,
        "_NON_ADMIN_FORBIDDEN_FILES",
        {
            (home / ".bashrc").resolve(),
            (home / ".bash_profile").resolve(),
            (home / ".profile").resolve(),
            (home / ".zshrc").resolve(),
            (home / ".zprofile").resolve(),
        },
    )

    # DECK_DIR e VAULT_DIR bloqueados para admin e não-admin
    for is_adm in (True, False):
        with pytest.raises(HTTPException) as exc1:
            fm_mod._resolve_path(str(deck / "auth.json"), scope="full", is_admin=is_adm)
        assert exc1.value.status_code == 403
        with pytest.raises(HTTPException) as exc2:
            fm_mod._resolve_path(str(vdir), scope="full", is_admin=is_adm)
        assert exc2.value.status_code == 403

    # Arquivos sensíveis bloqueados para não-admin
    for blocked in (
        ssh_dir,
        ssh_dir / "authorized_keys",
        boot_dir,
        boot_dir / "start.sh",
        bashrc,
        home / ".bash_profile",
        home / ".profile",
        home / ".zshrc",
    ):
        with pytest.raises(HTTPException) as exc:
            fm_mod._resolve_path(str(blocked), scope="full", is_admin=False)
        assert exc.value.status_code == 403

    # Admin mantém acesso normal a ~/.ssh e ~/.bashrc
    assert fm_mod._resolve_path(str(ssh_dir / "authorized_keys"), scope="full", is_admin=True) == (
        ssh_dir / "authorized_keys"
    )
    assert fm_mod._resolve_path(str(bashrc), scope="full", is_admin=True) == bashrc

    # Escopo custom bloqueia traversal fora da pasta dedicada
    with pytest.raises(HTTPException) as exc_trav:
        fm_mod._resolve_path(str(custom / ".." / ".." / ".bashrc"), scope="custom", custom_root=str(custom), is_admin=False)
    assert exc_trav.value.status_code == 403


def test_auth_pbkdf2_setup_code_and_workspace(monkeypatch: pytest.MonkeyPatch, tmp_path: Path):
    deck = (tmp_path / ".s9-deck").resolve()
    deck.mkdir(parents=True, exist_ok=True)
    auth_file = deck / "auth.json"
    setup_file = deck / ".setup_code"
    setup_file.write_text("DECK-AB12-CD34\n", encoding="utf-8")

    monkeypatch.setattr(auth_mod, "DECK_DIR", deck)
    monkeypatch.setattr(auth_mod, "AUTH_FILE", auth_file)
    monkeypatch.setattr(auth_mod, "SETUP_CODE_FILE", setup_file)

    assert auth_mod.is_setup_code_required() is True

    # Sem código ou código errado -> 403
    with pytest.raises(HTTPException) as exc_missing:
        auth_mod.setup_initial_account("admin", "senha123", setup_code="")
    assert exc_missing.value.status_code == 403
    with pytest.raises(HTTPException) as exc_bad:
        auth_mod.setup_initial_account("admin", "senha123", setup_code="WRONG-CODE")
    assert exc_bad.value.status_code == 403

    # Código válido -> cria admin com 600k e remove .setup_code
    user = auth_mod.setup_initial_account("admin", "senha123", setup_code="DECK-AB12-CD34")
    assert user["role"] == "admin"
    assert not setup_file.exists()
    raw = json.loads(auth_file.read_text(encoding="utf-8"))
    assert raw["users"]["admin"]["kdf_iters"] == 600_000

    # Simula usuário legado 120k e valida upgrade transparente no login
    leg_salt = secrets.token_hex(16)
    leg_hash = hashlib.pbkdf2_hmac("sha256", b"legpass", bytes.fromhex(leg_salt), 120_000).hex()
    raw["users"]["maria"] = {
        "username": "maria",
        "role": "user",
        "salt": leg_salt,
        "password_hash": leg_hash,
        "token_version": 1,
        "permissions": auth_mod.normalize_permissions({"files": True}, role="user"),
    }
    auth_file.write_text(json.dumps(raw), encoding="utf-8")

    assert auth_mod.verify_credentials("maria", "legpass") is not None
    upgraded = json.loads(auth_file.read_text(encoding="utf-8"))
    assert upgraded["users"]["maria"]["kdf_iters"] == 600_000

    # Scaffold da pasta exclusiva de usuário
    ws = tmp_path / "users" / "joao"
    auth_mod.scaffold_user_workspace(ws, include_subfolders=True)
    for rel in ("Downloads", "media/filmes", "media/series", "media/musicas"):
        assert (ws / rel).is_dir()


@pytest.mark.parametrize(
    "bad_url",
    [
        "http://127.0.0.1:9091/",
        "http://localhost:8000/",
        "http://192.168.1.1/",
        "http://10.0.0.1/",
        "http://169.254.169.254/",
    ],
)
def test_downloader_ssrf_blocked(bad_url: str):
    with pytest.raises(HTTPException) as exc:
        dl_mod._check_public_http_url(bad_url)
    assert exc.value.status_code == 400


@pytest.mark.parametrize(
    "redir_target",
    [
        "http://127.0.0.1:9091/secret",
        "http://192.168.0.1/admin",
    ],
)
def test_downloader_safe_redirect_handler(redir_target: str):
    handler = dl_mod._SafeRedirectHandler()
    req = urllib.request.Request("https://example.com/start")
    with pytest.raises(HTTPException) as exc:
        handler.redirect_request(req, None, 302, "Found", {}, redir_target)
    assert exc.value.status_code == 400


def test_ftp_sensitive_root_detection(monkeypatch: pytest.MonkeyPatch, tmp_path: Path):
    home = (tmp_path / "home").resolve()
    deck = (home / ".s9-deck").resolve()
    home.mkdir(parents=True, exist_ok=True)
    deck.mkdir(parents=True, exist_ok=True)
    monkeypatch.setenv("HOME", str(home))
    import s9_deck.config as cfg_mod

    monkeypatch.setattr(cfg_mod, "DECK_DIR", deck)

    assert pm_mod.ProcessManager.is_sensitive_ftp_dir("/") is True
    assert pm_mod.ProcessManager.is_sensitive_ftp_dir("~") is True
    assert pm_mod.ProcessManager.is_sensitive_ftp_dir(str(deck)) is True
    assert pm_mod.ProcessManager.is_sensitive_ftp_dir(str(home / "users" / "alice")) is False


def test_csrf_and_rbac_endpoints(monkeypatch: pytest.MonkeyPatch, tmp_path: Path):
    deck = (tmp_path / ".s9-deck").resolve()
    deck.mkdir(parents=True, exist_ok=True)
    auth_file = deck / "auth.json"
    monkeypatch.setattr(auth_mod, "DECK_DIR", deck)
    monkeypatch.setattr(auth_mod, "AUTH_FILE", auth_file)
    monkeypatch.setattr(auth_mod, "SETUP_CODE_FILE", deck / ".setup_code")

    auth_mod.setup_initial_account("admin", "adminpass")
    auth_mod.create_user(
        "operador",
        "operpass",
        role="user",
        permissions={"services": True, "system": True, "files": True},
    )

    client = TestClient(app_mod.app)

    # CSRF: Origin com porta diferente no mesmo IP -> 403
    r_bad_origin = client.post(
        "/api/auth/login",
        json={"username": "admin", "password": "adminpass"},
        headers={"Origin": "http://192.168.1.10:9091", "Host": "192.168.1.10:8000"},
    )
    assert r_bad_origin.status_code == 403

    # CSRF: Sec-Fetch-Site: cross-site sem Origin -> 403
    r_cross = client.post(
        "/api/auth/login",
        json={"username": "admin", "password": "adminpass"},
        headers={"Sec-Fetch-Site": "cross-site"},
    )
    assert r_cross.status_code == 403

    # Origin compatível -> permitido
    r_ok_origin = client.post(
        "/api/auth/login",
        json={"username": "operador", "password": "operpass"},
        headers={"Origin": "http://testserver"},
    )
    assert r_ok_origin.status_code == 200

    # Bearer token ignora checagem de Origin CSRF
    r_bearer = client.post(
        "/api/auth/login",
        json={"username": "operador", "password": "operpass"},
        headers={"Authorization": "Bearer tdw_fake", "Origin": "http://other.local:9999"},
    )
    assert r_bearer.status_code == 200

    # RBAC: usuário comum com services=True não pode criar serviço nem editar FTP
    r_svc = client.post(
        "/api/services",
        json={"id": "evil", "name": "Evil", "command": ["id"]},
        headers={"Origin": "http://testserver"},
    )
    assert r_svc.status_code == 403

    r_ftp = client.put(
        "/api/system/ftp-config",
        json={
            "port": 2121,
            "username": "u",
            "directory": "/",
            "write_enabled": True,
            "autostart": False,
        },
        headers={"Origin": "http://testserver"},
    )
    assert r_ftp.status_code == 403


def test_move_jobs_collision_detection(tmp_path: Path):
    dest = tmp_path / "dest"
    dest.mkdir()
    existing = dest / "Video.mp4"
    existing.write_bytes(b"abc")

    hit_exact = mj_mod._find_existing_collision(dest, "Video.mp4", case_insensitive=False)
    assert hit_exact is not None and hit_exact[1] == "exact_name"

    hit_case_off = mj_mod._find_existing_collision(dest, "video.mp4", case_insensitive=False)
    assert hit_case_off is None

    hit_case_on = mj_mod._find_existing_collision(dest, "video.mp4", case_insensitive=True)
    assert hit_case_on is not None and hit_case_on[1] == "case_collision"
