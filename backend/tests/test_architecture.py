"""Testes de arquitetura (APIRouters modulares + canal SSE unificado /api/events/stream)."""

from __future__ import annotations

import json
import sys
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

BACKEND_DIR = Path(__file__).resolve().parents[1]
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from s9_deck import app as app_mod
from s9_deck import auth as auth_mod
from s9_deck import vault as vault_mod


EXPECTED_ROUTER_PATHS = {
    "/api/health",
    "/api/auth/status",
    "/api/users",
    "/api/telemetry",
    "/api/services",
    "/api/logs/sources",
    "/api/files/list",
    "/api/downloader/status",
    "/api/torrents",
    "/api/vault/status",
    "/api/system/ftp-config",
    "/api/upscaler/status",
    "/api/events/stream",
}


def test_all_modular_routers_mounted():
    paths = {getattr(r, "path", "") for r in app_mod.app.routes}
    missing = sorted(EXPECTED_ROUTER_PATHS - paths)
    assert not missing, f"Rotas ausentes após refatoração em APIRouters: {missing}"


def _parse_sse_snapshot(body: str) -> dict:
    assert "event: snapshot" in body
    for line in body.splitlines():
        if line.startswith("data: "):
            return json.loads(line[len("data: ") :])
    raise AssertionError(f"Snapshot SSE não encontrado em: {body[:200]}")


def test_sse_events_stream_auth_and_permissions(monkeypatch: pytest.MonkeyPatch, tmp_path: Path):
    deck = (tmp_path / ".s9-deck").resolve()
    vdir = deck / "vault"
    deck.mkdir(parents=True, exist_ok=True)
    monkeypatch.setattr(auth_mod, "DECK_DIR", deck)
    monkeypatch.setattr(auth_mod, "AUTH_FILE", deck / "auth.json")
    monkeypatch.setattr(auth_mod, "SETUP_CODE_FILE", deck / ".setup_code")
    monkeypatch.setattr(vault_mod, "VAULT_DIR", vdir)
    monkeypatch.setattr(vault_mod, "VAULT_OPEN_DIR", vdir / "open")
    monkeypatch.setattr(vault_mod, "VAULT_ENC_DIR", vdir / "encrypted")
    monkeypatch.setattr(vault_mod, "VAULT_CACHE_DIR", vdir / ".cache" / "thumbs")
    monkeypatch.setattr(vault_mod, "VAULT_CONFIG", vdir / "config.json")

    auth_mod.setup_initial_account("admin", "adminpass")
    auth_mod.create_user(
        "viewer",
        "viewerpass",
        role="user",
        permissions={"dashboard": True, "services": True, "vault": False},
    )

    client = TestClient(app_mod.app)

    # Anônimo -> 401
    r_anon = client.get("/api/events/stream?once=true")
    assert r_anon.status_code == 401

    # Usuário sem permissão de Cofre -> telemetry + services, SEM vault_status
    r_login_v = client.post(
        "/api/auth/login",
        json={"username": "viewer", "password": "viewerpass"},
        headers={"Origin": "http://testserver"},
    )
    assert r_login_v.status_code == 200
    r_v = client.get("/api/events/stream?once=true&mode=active")
    assert r_v.status_code == 200
    assert "text/event-stream" in r_v.headers.get("content-type", "")
    snap_v = _parse_sse_snapshot(r_v.text)
    assert "telemetry" in snap_v
    assert "services" in snap_v
    assert "vault_status" not in snap_v

    # Admin -> telemetry + services + vault_status
    r_login_a = client.post(
        "/api/auth/login",
        json={"username": "admin", "password": "adminpass"},
        headers={"Origin": "http://testserver"},
    )
    assert r_login_a.status_code == 200
    r_a = client.get("/api/events/stream?once=true&mode=idle")
    assert r_a.status_code == 200
    assert "text/event-stream" in r_a.headers.get("content-type", "")
    assert "no-store" in r_a.headers.get("cache-control", "")
    snap_a = _parse_sse_snapshot(r_a.text)
    assert "telemetry" in snap_a
    assert "services" in snap_a
    assert "vault_status" in snap_a
