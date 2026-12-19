"""Outils de test : un serveur NEXO complet en mémoire, avec de fausses IA.

Les fausses IA répondent instantanément ; tout le reste (sécurité, anti-spam,
comptes, bans, routes, raisonnement, vérificateur de code) est le vrai code.
"""
from __future__ import annotations

import asyncio
import base64
import sys
import types
from pathlib import Path
from typing import Callable, List, Optional

import httpx
import pytest

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from nexo.app import create_app  # noqa: E402
from nexo.models.manager import ModelManager  # noqa: E402
from nexo.security import ratelimit  # noqa: E402
from nexo.settings import Settings  # noqa: E402

SITE = "https://nexoagi.fr"
ADMIN_SITE = "https://loubax250x-code.github.io"

# plus petit JPEG valide (1x1)
TINY_JPEG = base64.b64decode(
    "/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////"
    "////////////////wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAAA//EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AN//Z")


class FakeClock:
    """Horloge contrôlée pour l'anti-spam (on avance le temps sans attendre)."""

    def __init__(self) -> None:
        self.t = 1000.0

    def __call__(self) -> float:
        return self.t

    def advance(self, s: float) -> None:
        self.t += s


class FakeWorker:
    """Remplace llama-server / le worker d'image. `script` décide de la réponse selon le prompt."""
    kind = "fake"

    def __init__(self, key: str, script: Callable[[str, str], str]):
        self.key = key
        self.script = script
        self.prompts: List[str] = []
        self._alive = False
        self.load_ms = 5
        self.pid = None

    async def start(self) -> None:
        self._alive = True

    def alive(self) -> bool:
        return self._alive

    async def stop(self) -> None:
        self._alive = False

    async def complete(self, prompt: str, n_predict: int = 256, **kw):
        self.prompts.append(prompt)
        await asyncio.sleep(0)
        out = self.script(self.key, prompt)
        return out, max(1, len(out) // 4)

    async def generate(self, prompt: str, steps: int, seed: int, guidance: float, quality: int, timeout: float):
        self.prompts.append(f"{prompt}|{steps}")
        return {"ok": True, "image": base64.b64encode(TINY_JPEG).decode(), "steps": steps}


def default_script(key: str, prompt: str) -> str:
    if key == "oxygene":
        if "Translate" in prompt or "translator" in prompt:
            return "a ginger cat on a blue sofa"
        if "liste numérotée de 3 objectifs" in prompt:
            return " Lire la liste\n2. Calculer la somme\n3. Afficher le résultat"
        if "corriges une seule ligne" in prompt:
            return "def somme(liste):"
        if "Quelles fonctions" in prompt:
            return "J'utilise une fonction somme. Elle parcourt la liste."
        if "Relis-le" in prompt:
            return "def somme(liste):\n    return sum(liste)\n\nprint(somme([1, 2, 3]))\n```"
        # code avec une erreur de syntaxe à la ligne 1 (le « : » manque)
        code = "def somme(liste)\n    return sum(liste)\n\nprint(somme([1, 2, 3]))\n```"
        if prompt.rstrip().endswith("```python"):          # la réponse a déjà été commencée par le bloc de code
            return code + "\nLa fonction additionne la liste."
        return "Voici le code :\n```python\n" + code
    # zephyr
    if "plan" in prompt.lower() and "1." in prompt[-20:]:
        return " Comprendre la question\n2. Répondre simplement"
    return "Bonjour ! Je vais très bien, merci de demander."


@pytest.fixture
def clock(monkeypatch):
    c = FakeClock()
    monkeypatch.setattr(ratelimit, "time", types.SimpleNamespace(monotonic=c, time=c))
    return c


@pytest.fixture
def settings(tmp_path) -> Settings:
    return Settings(server={"data_dir": str(tmp_path / "data"), "site_origins": [SITE], "admin_origins": [ADMIN_SITE]})


class Harness:
    def __init__(self, app, script: Callable[[str, str], str]):
        self.app = app
        self.nexo = app.state.nexo
        self.script = script
        self.workers: dict = {}
        self._ip = 1

    def worker(self, key: str) -> Optional[FakeWorker]:
        return self.workers.get(key)

    def client(self, ip: Optional[str] = None) -> httpx.AsyncClient:
        """Un « appareil » : une adresse IP différente à chaque client (via l'en-tête Cloudflare)."""
        if ip is None:
            self._ip += 1
            ip = f"198.51.{self._ip // 250}.{self._ip % 250 + 1}"
        transport = httpx.ASGITransport(app=self.app, client=("127.0.0.1", 50000))
        return httpx.AsyncClient(transport=transport, base_url="http://nexo.test",
                                 headers={"cf-connecting-ip": ip, "origin": SITE}, timeout=30)

    async def device(self, ip: Optional[str] = None) -> httpx.AsyncClient:
        c = self.client(ip)
        r = await c.get("/identity")
        assert r.status_code == 200, r.text
        c.headers["x-nexo-token"] = r.json()["token"]
        return c

    def admin(self, token: Optional[str] = None) -> httpx.AsyncClient:
        transport = httpx.ASGITransport(app=self.app, client=("127.0.0.1", 50000))
        return httpx.AsyncClient(transport=transport, base_url="http://nexo.test/admin/api",
                                 headers={"authorization": "Bearer " + (token or self.nexo.new_admin_token or ""),
                                          "origin": ADMIN_SITE, "cf-connecting-ip": "192.0.2.200"}, timeout=30)


@pytest.fixture
async def nx(settings, clock):
    app = create_app(settings, start_background=False)
    h = Harness(app, default_script)
    nexo = app.state.nexo
    nexo.manager = ModelManager(nexo)
    nexo.store.is_ready = lambda key: True

    def make(key: str):
        w = FakeWorker(key, lambda k, p: h.script(k, p))
        h.workers[key] = w
        return w

    nexo.manager._make_worker = make
    yield h
    await nexo.manager.unload_all("fin du test")
    nexo.db.close()
