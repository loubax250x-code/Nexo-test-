"""Le "videur" : premier filtre de TOUTES les requêtes, avant les routes.

1. méthodes HTTP autorisées seulement (GET, POST, PUT, DELETE, OPTIONS)
2. vraie adresse IP du visiteur (via Cloudflare, uniquement si la connexion vient de cloudflared en local)
3. anti-flood par IP sur toutes les requêtes
4. disjoncteur / coupure mémoire : le serveur répond 503 pendant la pause
5. taille du corps limitée + lecture du corps avec délai maximum (anti-slowloris)
6. CORS strict : seul le site NEXO (et le site Analytique pour /admin) peut appeler l'API
7. en-têtes de sécurité sur toutes les réponses
"""
from __future__ import annotations

import asyncio
import json
import time
from typing import Callable, Optional

from .identity import is_loopback, valid_ip

ALLOWED_METHODS = {"GET", "POST", "PUT", "DELETE", "OPTIONS"}
BIG_BODY_PATHS = {"/chat", "/chat-flash", "/chat-pro-codex", "/chat-image", "/account/create", "/account/update"}
SECURITY_HEADERS = [
    (b"x-content-type-options", b"nosniff"),
    (b"referrer-policy", b"no-referrer"),
    (b"x-frame-options", b"DENY"),
    (b"content-security-policy", b"default-src 'none'; frame-ancestors 'none'; base-uri 'none'"),
    (b"cache-control", b"no-store"),
    (b"cross-origin-opener-policy", b"same-origin"),
    (b"strict-transport-security", b"max-age=31536000"),
]


def _headers(scope) -> dict:
    out = {}
    for k, v in scope.get("headers", []):
        k = k.decode("latin-1").lower()
        if k not in out:
            out[k] = v.decode("latin-1")
    return out


async def send_json(send, status: int, obj, extra: Optional[list] = None) -> None:
    body = json.dumps(obj, ensure_ascii=False).encode()
    headers = [(b"content-type", b"application/json; charset=utf-8"), (b"content-length", str(len(body)).encode())]
    headers += extra or []
    await send({"type": "http.response.start", "status": status, "headers": headers})
    await send({"type": "http.response.body", "body": body})


class Guard:
    def __init__(self, app, nexo):
        self.app = app
        self.nexo = nexo            # l'état global du serveur (nexo.app.Nexo)

    def client_ip(self, scope, headers: dict) -> str:
        peer = (scope.get("client") or ("0.0.0.0", 0))[0] or "0.0.0.0"
        if self.nexo.settings.server.trust_cloudflare and is_loopback(peer):
            cf = headers.get("cf-connecting-ip", "").strip()
            if cf and valid_ip(cf):
                return cf
        return peer

    def _cors(self, path: str, origin: str) -> list:
        s = self.nexo.settings.server
        allowed = s.admin_origins if path.startswith("/admin") else s.site_origins
        if origin and origin in allowed:
            return [(b"access-control-allow-origin", origin.encode()), (b"vary", b"Origin"),
                    (b"access-control-expose-headers", b"Retry-After")]
        return []

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http":
            return await self.app(scope, receive, send)
        method = scope["method"]
        path = scope.get("path", "")
        headers = _headers(scope)
        origin = headers.get("origin", "")
        cors = self._cors(path, origin)

        started = {"v": False}

        async def send_wrapped(message):
            if message["type"] == "http.response.start":
                started["v"] = True
                hs = [(k, v) for k, v in message.get("headers", []) if k.lower() not in (b"server",)]
                hs += SECURITY_HEADERS + cors
                message = dict(message, headers=hs)
            await send(message)

        if method not in ALLOWED_METHODS or len(path) > 512 or len(scope.get("query_string", b"")) > 512:
            return await send_json(send_wrapped, 405, {"error": "method"})

        ip = self.client_ip(scope, headers)
        scope.setdefault("state", {})["ip"] = ip
        n = self.nexo

        # --- preflight CORS ---
        if method == "OPTIONS":
            if not cors:
                return await send_json(send_wrapped, 403, {"error": "origin"})
            allow_h = b"authorization, content-type" if path.startswith("/admin") else b"content-type, x-nexo-token"
            await send_wrapped({"type": "http.response.start", "status": 204, "headers": [
                (b"access-control-allow-methods", b"GET, POST, PUT, DELETE"),
                (b"access-control-allow-headers", allow_h),
                (b"access-control-max-age", b"600")]})
            return await send_wrapped({"type": "http.response.body", "body": b""})

        # --- anti-flood par IP (toutes requêtes) ---
        ok, wait, _ = n.limiter.check([("flood:" + n.identity.ip_tag(ip), n.settings.limits.flood_per_ip)])
        if not ok:
            n.note_block(ip_tag=n.identity.ip_tag(ip), identity=None, why="flood")
            return await send_json(send_wrapped, 429, {"error": "rate_limit", "retry_after": round(wait)},
                                   [(b"retry-after", str(int(wait) + 1).encode())])

        # --- pause du serveur (disjoncteur ou mémoire) : seul /admin et /health répondent ---
        if not path.startswith("/admin") and path not in ("/health",):
            rem = n.breaker.remaining()
            if rem > 0:
                msg = ("Le serveur NEXO est en pause (mémoire des IA saturée). Réessaie dans une minute."
                       if n.breaker.reason == "memory" else
                       "Trop de demandes en même temps sur NEXO. Réessaie dans quelques secondes.")
                return await send_json(send_wrapped, 503, {"error": "overload", "message": msg, "retry_after": round(rem)},
                                       [(b"retry-after", str(int(rem) + 1).encode())])
            if n.maintenance and not path.startswith("/moderation"):
                return await send_json(send_wrapped, 503, {"error": "maintenance", "message": "NEXO est en maintenance."})

        # --- corps de la requête : taille max + délai max ---
        if method in ("POST", "PUT", "DELETE"):
            limit = n.settings.limits.max_body_bytes if path in BIG_BODY_PATHS else n.settings.limits.max_small_body_bytes
            try:
                declared = int(headers.get("content-length", "0") or 0)
            except ValueError:
                return await send_json(send_wrapped, 400, {"error": "bad_request"})
            if declared > limit:
                return await send_json(send_wrapped, 413, {"error": "too_large"})
            chunks, total = [], 0
            deadline = time.monotonic() + 20
            while True:
                left = deadline - time.monotonic()
                if left <= 0:
                    return await send_json(send_wrapped, 408, {"error": "timeout"})
                try:
                    msg = await asyncio.wait_for(receive(), timeout=left)
                except asyncio.TimeoutError:
                    return await send_json(send_wrapped, 408, {"error": "timeout"})
                if msg["type"] == "http.disconnect":
                    return
                body = msg.get("body", b"")
                total += len(body)
                if total > limit:
                    return await send_json(send_wrapped, 413, {"error": "too_large"})
                chunks.append(body)
                if not msg.get("more_body"):
                    break
            full = b"".join(chunks)
            sent = {"done": False}

            async def replay():
                if not sent["done"]:
                    sent["done"] = True
                    return {"type": "http.request", "body": full, "more_body": False}
                return await receive()

            return await self._call(scope, replay, send_wrapped, started)

        return await self._call(scope, receive, send_wrapped, started)

    async def _call(self, scope, receive, send, started):
        try:
            await self.app(scope, receive, send)
        except Exception:  # noqa: BLE001
            import logging
            logging.getLogger("nexo").exception("erreur non gérée sur %s", scope.get("path"))
            if not started["v"]:
                await send_json(send, 500, {"error": "server", "message": "Le serveur NEXO a rencontré une erreur."})
