"""Chef d'orchestre des IA.

- Une IA n'est chargée qu'à la première demande, puis "éteinte" (processus arrêté,
  mémoire rendue) après quelques minutes sans requête.
- Budget mémoire total des IA : 6,5 Go. Avant de charger une IA, on vérifie qu'elle
  rentre ; sinon on éteint d'abord celles qui dorment.
- Surveillance continue : si les IA dépassent 6,5 Go, tout est coupé et le serveur
  se met en pause 1 minute.
- File d'attente : une génération à la fois par IA, et un nombre maximum en parallèle.
"""
from __future__ import annotations

import asyncio
import logging
import time
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Dict, Optional

from . import memory
from .download import ModelStore
from .registry import MODELS
from .workers import BaseWorker, ImageWorker, LlamaWorker, WorkerError

log = logging.getLogger("nexo.manager")


class ModelUnavailable(Exception):
    def __init__(self, key: str, message: str, status: int = 503):
        super().__init__(message)
        self.key, self.message, self.status = key, message, status


class ModelManager:
    def __init__(self, nexo):
        self.nexo = nexo
        self.settings = nexo.settings
        self.store: ModelStore = nexo.store
        self.workers: Dict[str, BaseWorker] = {}
        self.in_use: Dict[str, int] = {k: 0 for k in MODELS}
        self.waiting: Dict[str, int] = {k: 0 for k in MODELS}
        self.last_used: Dict[str, float] = {k: 0.0 for k in MODELS}
        self._load_locks: Dict[str, asyncio.Lock] = {k: asyncio.Lock() for k in MODELS}
        self._gen: Dict[str, asyncio.Semaphore] = {k: asyncio.Semaphore(1) for k in MODELS}
        self._global = asyncio.Semaphore(max(1, self.settings.limits.max_concurrent_generations))
        self.baseline_used = memory.used_mb()
        self.last_ai_mb = 0
        self._over = 0
        self._tasks: list[asyncio.Task] = []
        self.run_dir = self._run_dir()

    def _run_dir(self) -> Path:
        d = self.settings.data_path / "run"
        if len(str(d)) > 80:                       # un socket Unix est limité à ~108 caractères
            import tempfile
            d = Path(tempfile.mkdtemp(prefix="nexo-run-"))
        d.mkdir(parents=True, exist_ok=True)
        return d

    # ------------------------------------------------------------------ état
    def ai_usage_mb(self) -> int:
        pids = [w.pid for w in self.workers.values() if w.alive() and w.pid]
        if not pids:
            return 0
        rss = memory.proc_tree_rss_mb(pids)
        delta = memory.used_mb() - self.baseline_used
        return max(rss, delta)

    def status(self) -> dict:
        now = time.time()
        out = {}
        dl = self.store.snapshot()
        for k, spec in MODELS.items():
            w = self.workers.get(k)
            loaded = bool(w and w.alive())
            out[k] = {
                "name": spec.name, "params": spec.params, "enabled": self.settings.model_cfg(k).enabled,
                "download": dl.get(k), "loaded": loaded, "in_use": self.in_use[k], "waiting": self.waiting[k],
                "idle_s": int(now - self.last_used[k]) if loaded and self.last_used[k] else None,
                "load_ms": w.load_ms if loaded else None,
                "rss_mb": memory.proc_tree_rss_mb([w.pid]) if loaded and w.pid else 0,
                "sleep_after_s": self.settings.idle_for(k),
            }
        return out

    def queue_len(self, key: str) -> int:
        return self.waiting.get(key, 0) + self.in_use.get(key, 0)

    # ------------------------------------------------------------- chargement
    def _make_worker(self, key: str) -> BaseWorker:
        s = self.settings
        spec = MODELS[key]
        logs = s.data_path / "logs"
        if spec.kind == "llama":
            return LlamaWorker(key, self.store.final_path(key), self.run_dir, logs, s.llama.server_bin,
                               ctx=s.model_cfg(key).ctx, threads=s.llama.threads, gpu_layers=s.llama.gpu_layers,
                               start_timeout=s.llama.start_timeout_s)
        return ImageWorker(key, self.store.dir(key), logs, s.image.python, s.image.device, s.llama.threads,
                           start_timeout=max(60.0, s.llama.start_timeout_s * 2))

    async def _free_for(self, key: str, need_mb: int) -> None:
        budget = self.settings.memory.ai_budget_mb
        while self.ai_usage_mb() + need_mb > budget:
            idle = [(self.last_used[k], k) for k, w in self.workers.items()
                    if k != key and w.alive() and self.in_use[k] == 0]
            if not idle:
                raise ModelUnavailable(key, "La mémoire des IA est pleine pour le moment. Réessaie dans un instant.")
            _, victim = min(idle)
            await self.unload(victim, "place mémoire")

    async def ensure_loaded(self, key: str) -> BaseWorker:
        w = self.workers.get(key)
        if w and w.alive():
            return w
        async with self._load_locks[key]:
            w = self.workers.get(key)
            if w and w.alive():
                return w
            if w:
                await w.stop()
                self.workers.pop(key, None)
            await self._free_for(key, self.settings.model_cfg(key).estimate_mb)
            if not self.workers:
                self.baseline_used = memory.used_mb()
            w = self._make_worker(key)
            try:
                await w.start()
            except (WorkerError, OSError) as e:
                log.error("chargement de %s : %s", key, e)
                self.nexo.events.emit("model_error", f"{MODELS[key].name} n'a pas pu démarrer : {str(e)[:200]}",
                                      data={"model": key})
                raise ModelUnavailable(key, f"{MODELS[key].name} n'a pas pu démarrer. Réessaie dans un instant.")
            self.workers[key] = w
            self.last_used[key] = time.time()
            self.nexo.events.emit("model_loaded", f"{MODELS[key].name} réveillé en {w.load_ms / 1000:.1f} s",
                                  data={"model": key, "ms": w.load_ms})
            return w

    async def unload(self, key: str, reason: str = "inactif") -> None:
        w = self.workers.pop(key, None)
        if not w:
            return
        await w.stop()
        self.nexo.events.emit("model_unloaded", f"{MODELS[key].name} éteint ({reason})", data={"model": key})

    async def unload_all(self, reason: str) -> None:
        for k in list(self.workers):
            await self.unload(k, reason)

    @asynccontextmanager
    async def session(self, key: str):
        """Réserve une IA pour une génération : file d'attente, chargement, puis libération."""
        if key not in MODELS or not self.settings.model_cfg(key).enabled:
            raise ModelUnavailable(key, "Ce modèle n'est pas disponible sur le serveur pour le moment.", 404)
        if not self.store.is_ready(key):
            p = self.store.snapshot().get(key, {})
            if p.get("state") == "error":
                raise ModelUnavailable(key, f"{MODELS[key].name} n'a pas pu être installé sur le serveur.")
            raise ModelUnavailable(key, f"{MODELS[key].name} s'installe sur le serveur ({p.get('pct', 0):.0f} %). "
                                        "Réessaie dans quelques minutes.")
        if self.queue_len(key) >= self.settings.limits.max_queue:
            raise ModelUnavailable(key, f"{MODELS[key].name} est très demandé. Réessaie dans un instant.")
        self.waiting[key] += 1
        acquired = False
        try:
            await self._global.acquire()
            try:
                await self._gen[key].acquire()
            except BaseException:
                self._global.release()
                raise
            acquired = True
        finally:
            self.waiting[key] -= 1
        try:
            self.in_use[key] += 1
            w = await self.ensure_loaded(key)
            yield w
        finally:
            self.in_use[key] -= 1
            self.last_used[key] = time.time()
            if acquired:
                self._gen[key].release()
                self._global.release()

    # ------------------------------------------------------ tâches de fond
    def start_background(self) -> None:
        self._tasks.append(asyncio.create_task(self._reaper(), name="nexo-reaper"))
        self._tasks.append(asyncio.create_task(self._watchdog(), name="nexo-watchdog"))

    async def _reaper(self) -> None:
        while True:
            await asyncio.sleep(5)
            try:
                await self.reap_once()
            except Exception:  # noqa: BLE001
                log.exception("reaper")

    async def reap_once(self, now: Optional[float] = None) -> None:
        """Éteint les IA qui ne servent plus et repère celles qui se sont arrêtées toutes seules."""
        now = time.time() if now is None else now
        for k, w in list(self.workers.items()):
            if not w.alive():
                self.workers.pop(k, None)
                self.nexo.events.emit("model_crash", f"{MODELS[k].name} s'est arrêté tout seul (relancé à la prochaine demande)",
                                      data={"model": k})
                continue
            if self.in_use[k] == 0 and now - self.last_used[k] > self.settings.idle_for(k):
                await self.unload(k, "aucune requête, mise en veille")
        if not self.workers:
            self.baseline_used = memory.used_mb()

    async def _watchdog(self) -> None:
        while True:
            await asyncio.sleep(1.0)
            try:
                await self.check_memory()
            except Exception:  # noqa: BLE001
                log.exception("watchdog")

    async def check_memory(self) -> bool:
        """Une mesure. Deux mesures d'affilée au-dessus de 6,5 Go : tout est coupé et le serveur
        se met en pause (1 min). Renvoie True si la coupure a eu lieu."""
        budget = self.settings.memory.ai_budget_mb
        ai = self.ai_usage_mb() if self.workers else 0
        self.last_ai_mb = ai
        self._over = self._over + 1 if ai > budget else 0
        if self._over < 2:
            return False
        self._over = 0
        cool = self.settings.memory.trip_cooldown_s
        self.nexo.breaker.trip(cool, "memory")
        await self.unload_all("mémoire dépassée")
        self.nexo.events.emit("memory_trip",
                              f"Mémoire des IA dépassée ({ai / 1024:.2f} Go > {budget / 1024:.2f} Go) : "
                              f"toutes les IA coupées, serveur en pause {int(cool)} s",
                              data={"ai_mb": ai, "budget_mb": budget})
        return True

    async def shutdown(self) -> None:
        for t in self._tasks:
            t.cancel()
        await self.unload_all("arrêt du serveur")
