"""Testes de metadados e capas de áudio (ID3/tags + capa da pasta + isolamento Cofre)."""

from __future__ import annotations

import os
import stat
import sys
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from PIL import Image

BACKEND_DIR = Path(__file__).resolve().parents[1]
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from s9_deck import app as app_mod
from s9_deck import audio_meta as am_mod
from s9_deck import auth as auth_mod
from s9_deck import file_manager as fm_mod
from s9_deck import vault as vault_mod


def test_parse_filename_fallback():
    assert am_mod.parse_filename_fallback("Artista Teste - Minha Musica [abc12345].mp3") == (
        "Artista Teste",
        "Minha Musica",
    )
    assert am_mod.parse_filename_fallback("Faixa Sem Hifen.flac") == ("", "Faixa Sem Hifen")


def test_extract_audio_cover_from_folder_image(tmp_path: Path):
    album_dir = tmp_path / "album"
    cache_dir = tmp_path / "cache"
    album_dir.mkdir()
    mp3 = album_dir / "01 - Som.mp3"
    mp3.write_bytes(b"fake-mp3-data")

    cover_src = album_dir / "capa.png"
    img = Image.new("RGB", (900, 900), color=(20, 140, 210))
    img.save(cover_src, format="PNG")

    info = am_mod.extract_audio_info(mp3)
    assert info["has_folder_cover"] is True
    assert info["has_cover"] is True
    assert info["artist"] == "01"
    assert info["title"] == "Som"

    out = am_mod.extract_audio_cover(mp3, cache_dir=cache_dir, file_mode=0o600)
    assert out is not None and out.is_file()
    with Image.open(out) as saved:
        assert saved.format == "JPEG"
        assert max(saved.size) <= 500
    assert stat.S_IMODE(os.stat(out).st_mode) == 0o600


def test_audio_meta_and_cover_endpoints_and_vault_isolation(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
):
    home = (tmp_path / "home").resolve()
    deck = (home / ".s9-deck").resolve()
    vdir = (deck / "vault").resolve()
    vopen = (vdir / "open").resolve()
    venc = (vdir / "encrypted").resolve()
    vcache = (vdir / ".cache" / "thumbs").resolve()
    pub_cache = (deck / "cache" / "thumbs").resolve()
    alice_dir = (home / "users" / "alice").resolve()
    bob_dir = (home / "users" / "bob").resolve()
    media = (home / "Downloads" / "media").resolve()

    for d in (deck, vopen, venc, vcache, pub_cache, alice_dir, bob_dir, media):
        d.mkdir(parents=True, exist_ok=True)

    a_mp3 = alice_dir / "Cantor - Hit.mp3"
    b_mp3 = bob_dir / "Outro - Segredo.mp3"
    v_mp3 = vopen / "Privado - Faixa.mp3"
    for f in (a_mp3, b_mp3, v_mp3):
        f.write_bytes(b"fake-audio")
    for folder in (alice_dir, vopen):
        Image.new("RGB", (600, 600), color=(40, 200, 120)).save(folder / "cover.jpg", format="JPEG")

    monkeypatch.setattr(fm_mod, "HOME_DIR", home)
    monkeypatch.setattr(fm_mod, "DECK_DIR", deck)
    monkeypatch.setattr(fm_mod, "MEDIA_ROOT", media)
    monkeypatch.setattr(fm_mod, "FORBIDDEN_DIRS", {str(deck), str(vdir)})
    monkeypatch.setattr(fm_mod, "THUMB_CACHE_DIR", pub_cache)
    import s9_deck.routers.files_router as files_router_mod

    monkeypatch.setattr(files_router_mod, "THUMB_CACHE_DIR", pub_cache)

    monkeypatch.setattr(auth_mod, "DECK_DIR", deck)
    monkeypatch.setattr(auth_mod, "AUTH_FILE", deck / "auth.json")
    monkeypatch.setattr(auth_mod, "SETUP_CODE_FILE", deck / ".setup_code")

    monkeypatch.setattr(vault_mod, "VAULT_DIR", vdir)
    monkeypatch.setattr(vault_mod, "VAULT_OPEN_DIR", vopen)
    monkeypatch.setattr(vault_mod, "VAULT_ENC_DIR", venc)
    monkeypatch.setattr(vault_mod, "VAULT_CACHE_DIR", vcache)
    monkeypatch.setattr(vault_mod, "VAULT_CONFIG", vdir / "config.json")
    vault_mod._SESSIONS.clear()
    vault_mod._FAILED_UNLOCKS.clear()

    auth_mod.setup_initial_account("admin", "adminpass")
    auth_mod.create_user(
        "alice",
        "alicepass",
        role="user",
        permissions={
            "files": True,
            "files_scope": "custom",
            "files_root": str(alice_dir),
            "vault": False,
        },
    )

    client = TestClient(app_mod.app)
    hdr = {"Origin": "http://testserver"}

    # Alice acessa própria faixa e capa; bloqueada na do Bob
    assert client.post("/api/auth/login", json={"username": "alice", "password": "alicepass"}, headers=hdr).status_code == 200
    rm = client.get(f"/api/files/audio-meta?path={a_mp3}")
    assert rm.status_code == 200
    assert rm.json()["artist"] == "Cantor"
    assert rm.json()["has_cover"] is True

    rc = client.get(f"/api/files/audio-cover?path={a_mp3}")
    assert rc.status_code == 200
    assert "image/jpeg" in rc.headers.get("content-type", "")

    assert client.get(f"/api/files/audio-meta?path={b_mp3}").status_code == 403
    assert client.get(f"/api/files/audio-cover?path={b_mp3}").status_code == 403

    # Admin + Cofre trancado -> 423; destrancado -> 200 + no-store
    assert client.post("/api/auth/login", json={"username": "admin", "password": "adminpass"}, headers=hdr).status_code == 200
    assert client.get(f"/api/vault/open/audio-meta?path={v_mp3.name}").status_code == 423
    assert client.get(f"/api/vault/open/audio-cover?path={v_mp3.name}").status_code == 423

    assert client.post("/api/vault/setup", json={"password": "1234", "auto_lock_minutes": 10}, headers=hdr).status_code == 200
    rvm = client.get(f"/api/vault/open/audio-meta?path={v_mp3.name}")
    assert rvm.status_code == 200
    assert "no-store" in rvm.headers.get("cache-control", "")
    assert rvm.json()["artist"] == "Privado"

    rvc = client.get(f"/api/vault/open/audio-cover?path={v_mp3.name}")
    assert rvc.status_code == 200
    assert "no-store" in rvc.headers.get("cache-control", "")
    assert "image/jpeg" in rvc.headers.get("content-type", "")
