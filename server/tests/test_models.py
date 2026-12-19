"""Gestion des IA : réveil à la demande, mise en veille, budget mémoire de 6,5 Go, coupure d'1 minute."""
from __future__ import annotations

import time

import pytest

from nexo.models.manager import ModelUnavailable


async def test_ia_eteinte_au_depart_puis_reveillee(nx, clock):
    m = nx.nexo.manager
    assert m.workers == {}                                     # rien ne tourne sans requête
    c = await nx.device()
    await c.post("/chat-flash", json={"message": "Salut"})
    assert list(m.workers) == ["zephyr"]                       # seule l'IA demandée est réveillée


async def test_mise_en_veille_apres_inactivite(nx, clock):
    m = nx.nexo.manager
    c = await nx.device()
    await c.post("/chat-flash", json={"message": "Salut"})
    await m.reap_once(now=time.time() + 10)
    assert "zephyr" in m.workers                               # encore utilisée récemment
    await m.reap_once(now=time.time() + nx.nexo.settings.idle_for("zephyr") + 1)
    assert m.workers == {}                                     # éteinte : mémoire rendue
    assert any(e["type"] == "model_unloaded" for e in nx.nexo.events.list(limit=5))


async def test_crash_detecte_et_relance(nx, clock):
    m = nx.nexo.manager
    c = await nx.device()
    await c.post("/chat-flash", json={"message": "Salut"})
    nx.worker("zephyr")._alive = False                         # le processus meurt
    await m.reap_once()
    assert m.workers == {}
    clock.advance(31)
    r = await c.post("/chat-flash", json={"message": "Re"})
    assert r.status_code == 200 and r.json()["ok"]             # relancé automatiquement


async def test_depassement_6_5_go_coupe_tout_1_minute(nx, clock):
    m = nx.nexo.manager
    c = await nx.device()
    await c.post("/chat-flash", json={"message": "Salut"})
    m.ai_usage_mb = lambda: 7000                               # 6,8 Go > 6,5 Go
    assert await m.check_memory() is False                     # une seule mesure : on confirme d'abord
    assert await m.check_memory() is True                      # deuxième mesure : coupure
    assert m.workers == {}
    r = await c.post("/chat-flash", json={"message": "Salut"})
    assert r.status_code == 503 and "mémoire" in r.json()["message"]
    assert 55 <= nx.nexo.breaker.remaining() <= 60
    clock.advance(59)
    assert (await c.post("/chat-flash", json={"message": "Salut"})).status_code == 503
    clock.advance(2)
    m.ai_usage_mb = lambda: 500
    assert (await c.post("/chat-flash", json={"message": "Salut"})).status_code == 200
    assert any(e["type"] == "memory_trip" for e in nx.nexo.events.list(limit=10))


async def test_pic_isole_ne_coupe_pas(nx, clock):
    m = nx.nexo.manager
    c = await nx.device()
    await c.post("/chat-flash", json={"message": "Salut"})
    values = iter([7000, 3000, 7000, 3000])
    m.ai_usage_mb = lambda: next(values)
    for _ in range(4):
        assert await m.check_memory() is False
    assert "zephyr" in m.workers


async def test_place_memoire_eteint_les_ia_endormies(nx, clock):
    m = nx.nexo.manager
    s = nx.nexo.settings
    s.memory.ai_budget_mb = 3000
    m.ai_usage_mb = lambda: sum(s.model_cfg(k).estimate_mb for k in m.workers)
    async with m.session("zephyr"):            # 450 Mo
        pass
    async with m.session("oxygene"):           # 1100 Mo
        pass
    # Elisa (1,8 Go) ne rentre pas (1550 + 1800 > 3000) : on éteint d'abord l'IA inactive la plus ancienne
    async with m.session("elisa"):
        pass
    assert "zephyr" not in m.workers and set(m.workers) == {"oxygene", "elisa"}


async def test_memoire_pleine_ia_occupee_refus_propre(nx, clock):
    m = nx.nexo.manager
    s = nx.nexo.settings
    s.memory.ai_budget_mb = 1000
    m.ai_usage_mb = lambda: sum(s.model_cfg(k).estimate_mb for k in m.workers)
    async with m.session("zephyr"):            # Zéphyr travaille : on ne peut pas l'éteindre
        with pytest.raises(ModelUnavailable) as e:
            async with m.session("elisa"):
                pass
        assert "mémoire" in e.value.message.lower()


async def test_file_d_attente_limitee(nx, clock):
    m = nx.nexo.manager
    m.waiting["oxygene"] = nx.nexo.settings.limits.max_queue
    with pytest.raises(ModelUnavailable):
        async with m.session("oxygene"):
            pass


async def test_modele_desactive(nx, clock):
    nx.nexo.settings.models["elisa"].enabled = False
    c = await nx.device()
    r = await c.post("/chat-image", json={"message": "a cat"})
    assert r.status_code == 200 and "pas disponible" in r.json()["error"]
