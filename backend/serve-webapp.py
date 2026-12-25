#!/usr/bin/env python3
"""Servidor HTTP estático leve (stdlib Python) para webapps WASM/SPA (VERT, BentoPDF, Squoosh)."""

import argparse
import functools
import http.server
import mimetypes
import os
import urllib.parse
from pathlib import Path

_EXTRA_MIMES = {
    ".wasm": "application/wasm",
    ".mjs": "application/javascript",
    ".js": "application/javascript",
    ".css": "text/css; charset=utf-8",
    ".json": "application/json",
    ".svg": "image/svg+xml",
    ".webp": "image/webp",
    ".avif": "image/avif",
    ".woff": "font/woff",
    ".woff2": "font/woff2",
    ".ico": "image/x-icon",
    ".manifest": "application/manifest+json",
    ".webmanifest": "application/manifest+json",
}

for ext, mime in _EXTRA_MIMES.items():
    mimetypes.add_type(mime, ext)

_IMMUTABLE_EXTS = {
    ".js", ".mjs", ".css", ".wasm", ".png", ".jpg", ".jpeg",
    ".gif", ".webp", ".avif", ".svg", ".ico", ".woff", ".woff2",
}


class StaticSPAHandler(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *args, directory: str, coop: bool = False, **kwargs):
        self._coop = coop
        self._root = Path(directory).resolve()
        super().__init__(*args, directory=directory, **kwargs)

    def end_headers(self) -> None:
        if self._coop:
            self.send_header("Cross-Origin-Opener-Policy", "same-origin")
            self.send_header("Cross-Origin-Embedder-Policy", "require-corp")
        parsed_path = urllib.parse.urlparse(self.path).path
        ext = os.path.splitext(parsed_path)[1].lower()
        if parsed_path in ("/", "/index.html") or ext in (".html", ""):
            self.send_header("Cache-Control", "no-cache")
        elif ext in _IMMUTABLE_EXTS:
            self.send_header("Cache-Control", "public, max-age=3600")
        self.send_header("X-Content-Type-Options", "nosniff")
        super().end_headers()

    def do_GET(self) -> None:
        parsed = urllib.parse.urlparse(self.path)
        rel = urllib.parse.unquote(parsed.path).lstrip("/")
        candidate = (self._root / rel).resolve() if rel else self._root / "index.html"
        try:
            candidate.relative_to(self._root)
        except ValueError:
            self.send_error(403, "Forbidden")
            return
        if rel and not candidate.exists() and not os.path.splitext(rel)[1]:
            self.path = "/index.html"
        elif rel and candidate.is_dir() and not (candidate / "index.html").is_file():
            self.path = "/index.html"
        super().do_GET()

    def log_message(self, format: str, *args) -> None:  # noqa: A002
        # Mantém logs enxutos
        pass


def main() -> None:
    parser = argparse.ArgumentParser(description="Servidor estático leve para webapps WASM/SPA.")
    parser.add_argument("--dir", required=True, help="Diretório raiz com index.html.")
    parser.add_argument("--port", type=int, required=True, help="Porta TCP.")
    parser.add_argument("--host", default="0.0.0.0", help="Endereço de bind.")
    parser.add_argument("--coop", action="store_true", help="Ativa headers COOP/COEP para SharedArrayBuffer.")
    args = parser.parse_args()

    target_dir = str(Path(args.dir).expanduser().resolve())
    if not os.path.isdir(target_dir):
        raise SystemExit(f"Diretório não encontrado: {target_dir}")

    handler = functools.partial(StaticSPAHandler, directory=target_dir, coop=args.coop)
    server = http.server.ThreadingHTTPServer((args.host, args.port), handler)
    print(f"Serving {target_dir} on http://{args.host}:{args.port} (coop={args.coop})", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
