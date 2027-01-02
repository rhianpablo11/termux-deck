"""Testes da aba Música, Sua Música (metadados/capas) e retrocompatibilidade da permissão 'music'."""

from __future__ import annotations

import io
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
from s9_deck import auth as auth_mod
from s9_deck import file_manager as fm_mod
from s9_deck import suamusica as sm_mod
from s9_deck import vault as vault_mod


def test_suamusica_normalizar_and_convert_cover():
    assert sm_mod.normalizar_texto("Aviões do Forró — Ao Vivo!") == "avioes do forro ao vivo"

    buf = io.BytesIO()
    Image.new("RGB", (900, 900), color=(230, 120, 40)).save(buf, format="PNG")
    out = sm_mod.convert_cover_jpeg(buf.getvalue(), max_size=500, max_bytes=150_000)
    assert len(out) <= 150_000
    with Image.open(io.BytesIO(out)) as im:
        assert im.format == "JPEG"
        assert max(im.size) <= 500


def test_suamusica_apply_saves_folder_cover(tmp_path: Path):
    album_dir = tmp_path / "cd"
    album_dir.mkdir()
    mp3 = album_dir / "01 - Faixa.mp3"
    mp3.write_bytes(b"fake-mp3")

    buf = io.BytesIO()
    Image.new("RGB", (700, 700), color=(30, 180, 140)).save(buf, format="PNG")

    res = sm_mod.apply_suamusica_metadata(
        mp3,
        artist="Banda Teste",
        album="CD Teste",
        genre="Forró",
        cover_bytes=buf.getvalue(),
        save_folder_cover=True,
        write_id3=False,
    )
    assert res["ok"] is True
    assert res["folder_cover_saved"] is True
    capa = album_dir / "capa.jpg"
    assert capa.is_file()
    assert stat.S_IMODE(os.stat(capa).st_mode) == 0o644


def test_music_permission_legacy_migration():
    perms = auth_mod.normalize_permissions({"files": True}, role="user")
    assert perms["music"] is True
    perms_no_files = auth_mod.normalize_permissions({"files": False}, role="user")
    assert perms_no_files["music"] is False
    perms_explicit = auth_mod.normalize_permissions({"files": True, "music": False}, role="user")
    assert perms_explicit["music"] is False


def test_music_library_and_suamusica_scope(monkeypatch: pytest.MonkeyPatch, tmp_path: Path):
    home = (tmp_path / "home").resolve()
    deck = (home / ".s9-deck").resolve()
    vdir = (deck / "vault").resolve()
    media = (home / "Downloads" / "media").resolve()
    musicas = media / "musicas" / "Album Teste"
    alice_dir = (home / "users" / "alice").resolve()
    bob_dir = (home / "users" / "bob").resolve()

    for d in (deck, vdir, musicas, alice_dir, bob_dir):
        d.mkdir(parents=True, exist_ok=True)
    (musicas / "01 - Som.mp3").write_bytes(b"audio1")
    (alice_dir / "01 - Alice.mp3").write_bytes(b"audio2")
    (bob_dir / "01 - Bob.mp3").write_bytes(b"audio3")

    monkeypatch.setattr(fm_mod, "HOME_DIR", home)
    monkeypatch.setattr(fm_mod, "DECK_DIR", deck)
    monkeypatch.setattr(fm_mod, "MEDIA_ROOT", media)
    monkeypatch.setattr(fm_mod, "FORBIDDEN_DIRS", {str(deck), str(vdir)})
    import s9_deck.routers.music_router as mr_mod

    monkeypatch.setattr(mr_mod, "HOME_DIR", home)

    monkeypatch.setattr(auth_mod, "DECK_DIR", deck)
    monkeypatch.setattr(auth_mod, "AUTH_FILE", deck / "auth.json")
    monkeypatch.setattr(auth_mod, "SETUP_CODE_FILE", deck / ".setup_code")
    monkeypatch.setattr(vault_mod, "VAULT_DIR", vdir)

    auth_mod.setup_initial_account("admin", "adminpass")
    auth_mod.create_user(
        "alice",
        "alicepass",
        role="user",
        permissions={
            "files": True,
            "music": True,
            "files_scope": "custom",
            "files_root": str(alice_dir),
        },
    )

    client = TestClient(app_mod.app)
    hdr = {"Origin": "http://testserver"}

    # Anônimo -> 401
    assert client.get("/api/music/library").status_code == 401

    # Alice vê só a própria pasta e é bloqueada fora dela
    assert client.post("/api/auth/login", json={"username": "alice", "password": "alicepass"}, headers=hdr).status_code == 200
    r_al = client.get("/api/music/library")
    assert r_al.status_code == 200
    assert r_al.json()["track_count"] == 1
    assert r_al.json()["tracks"][0]["name"] == "01 - Alice.mp3"

    assert client.get(f"/api/music/library?path={bob_dir}").status_code == 403
    assert client.post(
        "/api/music/suamusica/apply",
        json={"path": str(bob_dir / "01 - Bob.mp3"), "artist": "X"},
        headers=hdr,
    ).status_code == 403
    assert client.post(
        "/api/music/suamusica/apply",
        json={"path": str(deck / "auth.json"), "artist": "X"},
        headers=hdr,
    ).status_code == 403

    # Admin acessa biblioteca padrão ~/Downloads/media/musicas
    assert client.post("/api/auth/login", json={"username": "admin", "password": "adminpass"}, headers=hdr).status_code == 200
    r_adm = client.get("/api/music/library")
    assert r_adm.status_code == 200
    assert r_adm.json()["track_count"] == 1
    assert r_adm.json()["albums"][0]["name"] == "Album Teste"
