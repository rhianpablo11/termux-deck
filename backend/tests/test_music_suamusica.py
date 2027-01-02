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


def test_suamusica_filters_news_and_extracts_artist(monkeypatch: pytest.MonkeyPatch):
    fake_next = {
        "props": {
            "pageProps": {
                "latestNews": [
                    {
                        "id": 1,
                        "title": "Notícia qualquer",
                        "slug": "noticia-qualquer",
                        "publicationDate": "2027-01-01",
                        "cover": "https://images.suamusica.com.br/abc/news/foto.jpg",
                    }
                ],
                "albums": [
                    {
                        "id": 5243571,
                        "title": "Milsinho Toque Dez - VERÃO NA MÁXIMA [OFICIAL]",
                        "nome": "TOQUE DEZ",
                        "username": "milsinhotoquedez",
                        "slug": "milsinho-toque-dez-verao-na-maxima-oficial",
                        "catName": "Arrocha",
                        "totalSongs": 20,
                        "cover": "https://images.suamusica.com.br/x/240x240/filters:format(webp)/1/2/cd_cover.jpeg",
                    },
                    {
                        "id": 5243572,
                        "title": "Banda Exemplo - Ao Vivo 2027",
                        "username": "bandaexemplo",
                        "slug": "banda-exemplo-ao-vivo-2027",
                        "cover": "https://images.suamusica.com.br/x/240x240/filters:format(webp)/1/3/cd_cover.jpeg",
                    },
                ],
            }
        }
    }
    monkeypatch.setattr(sm_mod, "_get_build_id", lambda: None)
    monkeypatch.setattr(sm_mod, "_fetch_text", lambda url, headers, **kw: "html")
    monkeypatch.setattr(sm_mod, "_extrair_next_data", lambda html: fake_next)

    res = sm_mod.search_suamusica("Toque Dez", limit=10)
    assert len(res) == 2
    assert all("noticia" not in r["album_url"] for r in res)
    by_title = {r["title"]: r for r in res}
    first = by_title["Milsinho Toque Dez - VERÃO NA MÁXIMA [OFICIAL]"]
    assert first["artist"] == "TOQUE DEZ"
    assert first["genre"] == "Arrocha"
    assert first["track_count"] == 20
    # Signed Thumbor URL must NOT be altered (changing 240x240->500x500 breaks HMAC)
    assert "/240x240/" in first["cover_url"]
    second = by_title["Banda Exemplo - Ao Vivo 2027"]
    assert second["artist"] == "Banda Exemplo"


def test_suamusica_album_url_and_fetch(monkeypatch: pytest.MonkeyPatch):
    assert sm_mod.is_suamusica_album_url("https://www.suamusica.com.br/artista/meu-cd") is True
    assert sm_mod.is_suamusica_album_url("https://www.suamusica.com.br/busca/forro") is False
    assert sm_mod.is_suamusica_album_url("https://www.suamusica.com.br/noticias/algo") is False
    assert sm_mod.is_suamusica_album_url("https://example.com/a/b") is False

    fake_album_data = {
        "props": {
            "pageProps": {
                "album": {
                    "id": 99,
                    "title": "CD Teste Ao Vivo",
                    "name": "Artista Top",
                    "userName": "artistatop",
                    "slug": "cd-teste-ao-vivo",
                    "catName": "Forró",
                    "size": 123456,
                    "bigCover": "https://images.suamusica.com.br/x/500x500/cd_cover.jpeg",
                    "files": [
                        {"file": "Faixa Um", "path": "https://web.suamusica.com.br/1/99/01.mp3"},
                        {"file": "Faixa Dois", "path": "https://web.suamusica.com.br/1/99/02.mp3"},
                    ],
                }
            }
        }
    }
    monkeypatch.setattr(sm_mod, "_check_public_http_url", lambda u: u)
    monkeypatch.setattr(sm_mod, "_fetch_text", lambda url, headers, **kw: "html")
    monkeypatch.setattr(sm_mod, "_extrair_next_data", lambda html: fake_album_data)

    alb = sm_mod.fetch_suamusica_album("https://www.suamusica.com.br/artistatop/cd-teste-ao-vivo")
    assert alb["artist"] == "Artista Top"
    assert alb["track_count"] == 2
    assert alb["tracks"][0]["filename"] == "01 - Faixa Um.mp3"


def test_suamusica_apply_to_folder(tmp_path: Path):
    album_dir = tmp_path / "cd_full"
    album_dir.mkdir()
    (album_dir / "01 - A.mp3").write_bytes(b"a")
    (album_dir / "02 - B.mp3").write_bytes(b"b")
    buf = io.BytesIO()
    Image.new("RGB", (600, 600), color=(20, 120, 220)).save(buf, format="PNG")

    res = sm_mod.apply_suamusica_to_folder(
        album_dir,
        artist="Banda",
        album="CD Full",
        genre="Arrocha",
        cover_bytes=buf.getvalue(),
        save_folder_cover=True,
        write_id3=False,
    )
    assert res["ok"] is True
    assert res["folder_cover_saved"] is True
    assert res["total_tracks"] == 2
    assert (album_dir / "capa.jpg").is_file()


def test_suamusica_batch_blocks_vault(monkeypatch: pytest.MonkeyPatch, tmp_path: Path):
    vdir = (tmp_path / "vault").resolve()
    vdir.mkdir()
    monkeypatch.setattr(vault_mod, "VAULT_DIR", vdir)
    mgr = sm_mod.SuaMusicaBatchManager()
    with pytest.raises(Exception) as exc_info:
        mgr.start(vdir, recursive=True, is_admin=True)
    assert getattr(exc_info.value, "status_code", None) == 403


def test_smart_default_music_root_falls_back_to_downloads(monkeypatch: pytest.MonkeyPatch, tmp_path: Path):
    home = (tmp_path / "home").resolve()
    deck = (home / ".s9-deck").resolve()
    vdir = (deck / "vault").resolve()
    media = (home / "Downloads" / "media").resolve()
    cd_dir = (home / "Downloads" / "Meu CD").resolve()
    for d in (deck, vdir, media, cd_dir):
        d.mkdir(parents=True, exist_ok=True)
    (cd_dir / "01 - Track.mp3").write_bytes(b"mp3")

    monkeypatch.setattr(fm_mod, "HOME_DIR", home)
    monkeypatch.setattr(fm_mod, "DECK_DIR", deck)
    monkeypatch.setattr(fm_mod, "MEDIA_ROOT", media)
    monkeypatch.setattr(fm_mod, "FORBIDDEN_DIRS", {str(deck), str(vdir)})
    import s9_deck.routers.music_router as mr_mod

    monkeypatch.setattr(mr_mod, "HOME_DIR", home)
    picked = mr_mod._pick_default_music_root("full", None, True)
    assert picked == (home / "Downloads").resolve()


def test_suamusica_zip_import_blocks_zip_slip(monkeypatch: pytest.MonkeyPatch, tmp_path: Path):
    import time
    import zipfile
    import s9_deck.downloader as dl_mod

    dl_dir = (tmp_path / "downloads").resolve()
    dl_dir.mkdir()
    zpath = tmp_path / "album.zip"
    with zipfile.ZipFile(zpath, "w") as zf:
        zf.writestr("PastaUnica/01 - Boa.mp3", b"ID3fake")
        zf.writestr("../evil.txt", b"hack")
        zf.writestr("__MACOSX/._01.mp3", b"junk")

    monkeypatch.setattr(dl_mod, "DOWNLOADS_DB", tmp_path / "downloads.json")
    monkeypatch.setattr(sm_mod, "search_suamusica", lambda q, limit=3: [])
    monkeypatch.setattr(dl_mod, "_check_downloaded_files_integrity", lambda files: ("ok", None))

    mgr = dl_mod.DownloadManager()
    job = mgr.create_suamusica_zip_job(
        zip_path=zpath,
        original_filename="CD Teste.zip",
        title="CD Teste",
        artist="Artista",
        album="CD Teste",
        destination=str(dl_dir),
    )
    assert "_sm_zip_path" not in job
    for _ in range(40):
        jobs = mgr.list_jobs()
        cur = next((j for j in jobs if j["id"] == job["id"]), None)
        if cur and cur["status"] in ("done", "error", "canceled"):
            break
        time.sleep(0.05)
    assert cur is not None
    assert cur["status"] == "done"
    assert not (tmp_path / "evil.txt").exists()
    out_dir = Path(cur["filepath"])
    assert (out_dir / "01 - Boa.mp3").is_file()
    assert not zpath.exists()

