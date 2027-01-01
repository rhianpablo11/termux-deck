"""Testes de "Continuar assistindo" e marca de "Visto" (per-user + isolamento do Cofre)."""

from __future__ import annotations

import json
import os
import stat
import sys
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

BACKEND_DIR = Path(__file__).resolve().parents[1]
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from s9_deck import app as app_mod
from s9_deck import auth as auth_mod
from s9_deck import file_manager as fm_mod
from s9_deck import vault as vault_mod
from s9_deck import watch_history as wh_mod


def _setup_env(monkeypatch: pytest.MonkeyPatch, tmp_path: Path):
    home = (tmp_path / "home").resolve()
    deck = (home / ".s9-deck").resolve()
    vdir = (deck / "vault").resolve()
    vopen = (vdir / "open").resolve()
    venc = (vdir / "encrypted").resolve()
    vcache = (vdir / ".cache" / "thumbs").resolve()
    media = (home / "Downloads" / "media").resolve()
    alice_dir = (home / "users" / "alice").resolve()
    bob_dir = (home / "users" / "bob").resolve()

    for d in (deck, vopen, venc, vcache, media, alice_dir, bob_dir):
        d.mkdir(parents=True, exist_ok=True)

    vid_a = alice_dir / "ep1.mp4"
    vid_b = bob_dir / "ep2.mp4"
    vid_v = vopen / "privado.mp4"
    vid_a.write_bytes(b"0" * 1024)
    vid_b.write_bytes(b"0" * 2048)
    vid_v.write_bytes(b"0" * 4096)

    monkeypatch.setattr(fm_mod, "HOME_DIR", home)
    monkeypatch.setattr(fm_mod, "DECK_DIR", deck)
    monkeypatch.setattr(fm_mod, "MEDIA_ROOT", media)
    monkeypatch.setattr(fm_mod, "FORBIDDEN_DIRS", {str(deck), str(vdir)})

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

    monkeypatch.setattr(wh_mod, "PUBLIC_HISTORY_FILE", deck / "watch_history.json")
    monkeypatch.setattr(wh_mod, "VAULT_HISTORY_FILE", vdir / ".cache" / "watch_history.json")
    wh_mod._CACHE.clear()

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
    auth_mod.create_user(
        "bob",
        "bobpass",
        role="user",
        permissions={
            "files": True,
            "files_scope": "custom",
            "files_root": str(bob_dir),
            "vault": False,
        },
    )
    return vid_a, vid_b, vid_v


def test_watch_history_per_user_and_no_watch_count(monkeypatch: pytest.MonkeyPatch, tmp_path: Path):
    vid_a, vid_b, _vid_v = _setup_env(monkeypatch, tmp_path)
    client = TestClient(app_mod.app)
    hdr = {"Origin": "http://testserver"}

    # Login Alice -> salva progresso parcial (<90%)
    assert client.post("/api/auth/login", json={"username": "alice", "password": "alicepass"}, headers=hdr).status_code == 200
    r_save = client.put(
        "/api/files/watch-progress",
        json={"path": str(vid_a), "position": 120.0, "duration": 600.0},
        headers=hdr,
    )
    assert r_save.status_code == 200
    saved = r_save.json()
    assert saved["watched"] is False
    assert saved["percent"] == 20.0
    assert "watch_count" not in saved

    # Alice vê em continue-watching
    r_cw_a = client.get("/api/files/continue-watching")
    assert r_cw_a.status_code == 200
    items_a = r_cw_a.json()["items"]
    assert len(items_a) == 1
    assert items_a[0]["name"] == "ep1.mp4"

    # Alice não pode salvar progresso fora da pasta dedicada dela (bob/ep2.mp4)
    r_forb = client.put(
        "/api/files/watch-progress",
        json={"path": str(vid_b), "position": 30.0, "duration": 100.0},
        headers=hdr,
    )
    assert r_forb.status_code == 403

    # Listagem anota watched/watch_percent/watch_position
    r_list = client.get(f"/api/files/list?path={vid_a.parent}")
    assert r_list.status_code == 200
    ent = [e for e in r_list.json()["entries"] if e["name"] == "ep1.mp4"][0]
    assert ent["watch_position"] == 120.0
    assert ent["watch_percent"] == 20.0
    assert ent["watched"] is False

    # Bob não enxerga progresso da Alice
    assert client.post("/api/auth/login", json={"username": "bob", "password": "bobpass"}, headers=hdr).status_code == 200
    assert client.get("/api/files/continue-watching").json()["items"] == []

    # Alice passa de 90% -> marca automaticamente como Visto e sai do continue-watching
    assert client.post("/api/auth/login", json={"username": "alice", "password": "alicepass"}, headers=hdr).status_code == 200
    r_done = client.put(
        "/api/files/watch-progress",
        json={"path": str(vid_a), "position": 550.0, "duration": 600.0},
        headers=hdr,
    )
    assert r_done.status_code == 200
    assert r_done.json()["watched"] is True
    assert r_done.json()["percent"] == 100.0
    assert client.get("/api/files/continue-watching").json()["items"] == []

    # Arquivo persistido não contém watch_count
    raw_store = json.loads(wh_mod.PUBLIC_HISTORY_FILE.read_text(encoding="utf-8"))
    assert "watch_count" not in json.dumps(raw_store)

    # Desmarcar manualmente e remover histórico
    r_un = client.put(
        "/api/files/watch-progress",
        json={"path": str(vid_a), "watched": False},
        headers=hdr,
    )
    assert r_un.status_code == 200
    assert r_un.json()["watched"] is False
    assert r_un.json()["percent"] == 0.0

    r_del = client.delete(f"/api/files/watch-progress?path={vid_a}")
    assert r_del.status_code == 200
    assert r_del.json()["removed"] == 1


def test_watch_history_vault_isolation(monkeypatch: pytest.MonkeyPatch, tmp_path: Path):
    _vid_a, _vid_b, vid_v = _setup_env(monkeypatch, tmp_path)
    client = TestClient(app_mod.app)
    hdr = {"Origin": "http://testserver"}

    assert client.post("/api/auth/login", json={"username": "admin", "password": "adminpass"}, headers=hdr).status_code == 200

    # Cofre não configurado / trancado -> 423 Locked
    assert client.get("/api/vault/open/continue-watching").status_code == 423
    assert client.put(
        "/api/vault/open/watch-progress",
        json={"path": vid_v.name, "position": 40.0, "duration": 200.0},
        headers=hdr,
    ).status_code == 423

    # Configura e destranca o Cofre
    assert client.post("/api/vault/setup", json={"password": "1234", "auto_lock_minutes": 10}, headers=hdr).status_code == 200

    r_vsave = client.put(
        "/api/vault/open/watch-progress",
        json={"path": vid_v.name, "position": 60.0, "duration": 240.0},
        headers=hdr,
    )
    assert r_vsave.status_code == 200
    assert "no-store" in r_vsave.headers.get("cache-control", "")
    assert r_vsave.json()["percent"] == 25.0

    # Cofre guarda em vault/.cache/watch_history.json (chmod 600) e NÃO vaza para /api/files/continue-watching
    assert wh_mod.VAULT_HISTORY_FILE.is_file()
    mode = stat.S_IMODE(os.stat(wh_mod.VAULT_HISTORY_FILE).st_mode)
    assert mode == 0o600
    assert client.get("/api/files/continue-watching").json()["items"] == []

    r_vcw = client.get("/api/vault/open/continue-watching")
    assert r_vcw.status_code == 200
    assert "no-store" in r_vcw.headers.get("cache-control", "")
    assert len(r_vcw.json()["items"]) == 1
    assert r_vcw.json()["items"][0]["name"] == "privado.mp4"

    # Tranca o Cofre -> volta a dar 423
    assert client.post("/api/vault/lock", headers=hdr).status_code == 200
    assert client.get("/api/vault/open/continue-watching").status_code == 423
