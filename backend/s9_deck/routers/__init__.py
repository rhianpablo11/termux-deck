"""Pacote de APIRouters modulares do Termux Deck."""

from . import (
    auth_router,
    downloader_router,
    files_router,
    music_router,
    services_router,
    system_router,
    upscaler_router,
    vault_router,
)

ALL_ROUTERS = (
    auth_router.router,
    services_router.router,
    files_router.router,
    music_router.router,
    downloader_router.router,
    vault_router.router,
    system_router.router,
    upscaler_router.router,
)
