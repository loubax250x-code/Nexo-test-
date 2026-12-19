"""Création de l'application : état global, tâches de fond, assemblage des routes."""
from __future__ import annotations

import asyncio
import logging
import time
from contextlib import asynccontextmanager
from typing import Optional

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse

from . import __version__, clock
from .analytics.events import Events, Notifier
from .analytics.stats import Sampler
from .db import DB
from .models import registry
from .models.download import ModelStore, prepare_all
from .models.manager import ModelManager
from .routes.gate import Client, Reject
from .security.bans import Bans
from .security.guard import Guard
from .security.identity import Identity
from .security.ratelimit import Breaker, SlidingWindow, Strikes
from .security.secrets import load_or_create
from .settings import Settings, load_settings

log = logging.getLogger("nexo")


class Nexo:
    """Tout l'état du serveur, partagé par les routes."""

    def __init__(self, settings: Settings):
        self.settings = settings
        clock.set_timezone(settings.server.timezone)
        registry.select_variants({k: m.variant for k, m in settings.models.items() if m.variant != "default"})
        data = settings.data_path
        data.mkdir(parents=True, exist_ok=True)
        self.db = DB(data / "nexo.db")
        self.secrets, self.new_admin_token = load_or_create(data)
        self.identity = Identity(self.secrets.token_key, self.secrets.ip_key)
        self.limiter = SlidingWindow()
        L = settings.limits
        self.breaker = Breaker(L.breaker, L.breaker_cooldown_s)
        self.strikes = Strikes(L.strike_window_s)
        self.bans = Bans(self.db)
        self.events = Events(self.db, Notifier(settings.admin.ntfy_url, settings.admin.notify_types))
        self.store = ModelStore(data)
        self.manager: Optional[ModelManager] = None
        self.sampler: Optional[Sampler] = None
        self.maintenance = self.db.kv_get("maintenance") == "1"
        self.started_at = time.time()
        self.codex_jobs: dict = {}
        self.active_gen: set = set()
        self._acc_cache: dict = {}
        self.blocks = {"heavy": 0, "action": 0, "light": 0, "flood": 0, "resume": 0, "admin": 0}

    # ---------------------------------------------------------------- comptes
    def accounts_by_identity(self, ident: str) -> Optional[dict]:
        hit = self._acc_cache.get(ident)
        if hit and hit[0] > time.time():
            return hit[1]
        acc = self.db.one("SELECT id, seed, username, created_at, user_info, ip_tag FROM accounts WHERE identity=?", (ident,))
        self._acc_cache[ident] = (time.time() + 30, acc)
        if len(self._acc_cache) > 50_000:
            self._acc_cache.clear()
        return acc

    def forget_account(self, ident: Optional[str]) -> None:
        if ident:
            self._acc_cache.pop(ident, None)

    # ------------------------------------------------------------ anti-spam
    def note_block(self, ip_tag: str, identity: Optional[str], why: str, client: Optional[Client] = None) -> None:
        """Un blocage anti-spam = un avertissement. Trop d'avertissements rapprochés = ban automatique."""
        self.blocks[why] = self.blocks.get(why, 0) + 1
        L = self.settings.limits
        key = identity or ("ip:" + ip_tag)
        n = self.strikes.add(key)
        if n < L.strikes_before_ban:
            return
        if self.bans.find(identity, client.account_id if client else None, ip_tag):
            return
        msg = "Envoi de requêtes beaucoup trop rapide (protection anti-spam automatique)."
        pseudo = client.display() if client else None
        grp = self.bans.new_group()
        if identity:
            self.bans.create("identity", identity, L.auto_ban_s, msg, "auto", pseudo, grp)
        self.bans.create("ip", ip_tag, L.auto_ban_s, msg, "auto", pseudo, grp)
        self.events.emit("auto_ban", f"{pseudo or 'Un appareil'} banni automatiquement {clock.fr_duration(L.auto_ban_s)} "
                                     f"(anti-spam : {n} blocages en {int(L.strike_window_s / 60)} min)",
                         pseudo=pseudo, identity=identity, data={"why": why, "ip_tag": ip_tag})

    # --------------------------------------------------------- démarrage
    async def start(self) -> None:
        self.manager = ModelManager(self)
        self.manager.start_background()
        self.sampler = Sampler(self)
        self.sampler.start()
        self.events.emit("server_start", f"Serveur NEXO {__version__} démarré")
        enabled = {k: m.enabled for k, m in self.settings.models.items()}
        loop = asyncio.get_running_loop()

        def on_event(t, text, data):
            loop.call_soon_threadsafe(lambda: self.events.emit(t, text, data=data))

        loop.run_in_executor(None, prepare_all, self.store, enabled, self.settings.llama.quantize_bin,
                             self.settings.image.python, on_event)
        self._janitor = asyncio.create_task(self._codex_janitor())

    async def stop(self) -> None:
        if self.sampler:
            self.sampler.stop()
        for job in list(self.codex_jobs.values()):
            job.cancel()
        if self.manager:
            await self.manager.shutdown()
        self.db.close()

    async def _codex_janitor(self) -> None:
        while True:
            await asyncio.sleep(20)
            now = time.time()
            for key, job in list(self.codex_jobs.items()):
                if job.done and now - job.finished_at > 600:
                    self.codex_jobs.pop(key, None)
                elif not job.done and job.listeners == 0 and now - job.last_seen > 180:
                    job.cancel()
                    self.codex_jobs.pop(key, None)


def create_app(settings: Optional[Settings] = None, start_background: bool = True) -> FastAPI:
    settings = settings or load_settings()
    nexo = Nexo(settings)

    @asynccontextmanager
    async def lifespan(app: FastAPI):
        if start_background:
            await nexo.start()
        if nexo.new_admin_token:
            log.warning("Premier lancement : jeton administrateur écrit dans %s/ADMIN_TOKEN.txt", settings.data_path)
        try:
            yield
        finally:
            await nexo.stop() if start_background else None

    app = FastAPI(title="NEXO", version=__version__, docs_url=None, redoc_url=None, openapi_url=None, lifespan=lifespan)
    app.state.nexo = nexo

    @app.exception_handler(Reject)
    async def _reject(request: Request, exc: Reject):
        headers = {"Retry-After": str(int(exc.retry_after) + 1)} if exc.retry_after else None
        return JSONResponse(exc.body, status_code=exc.status, headers=headers)

    @app.exception_handler(RequestValidationError)
    async def _bad(request: Request, exc: RequestValidationError):
        return JSONResponse({"error": "bad_request", "message": "Requête invalide."}, status_code=400)

    @app.exception_handler(Exception)
    async def _crash(request: Request, exc: Exception):
        log.exception("erreur sur %s", request.url.path)
        return JSONResponse({"error": "server", "message": "Le serveur NEXO a rencontré une erreur."}, status_code=500)

    from .routes import admin, public
    app.include_router(public.router)
    app.include_router(admin.router)

    # le "videur" passe avant tout le reste
    app.add_middleware(Guard, nexo=nexo)
    return app
