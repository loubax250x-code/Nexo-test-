"""Comptes, signalements, annonces, avertissements, bannissements et chat de ban (site <-> Analytique)."""
from __future__ import annotations

import base64
import uuid

from conftest import TINY_JPEG


def _seed() -> str:
    return str(uuid.uuid4())        # même format que le site (crypto.randomUUID)


async def _account(c, name="noah", password="mon.chien.2023", seed=None) -> str:
    seed = seed or _seed()
    r = await c.post("/account/create", json={"email": "noah@example.com", "password": password, "username": name,
                                              "avatar": None, "seed": seed, "created_at": 1797000000000})
    assert r.status_code == 200, r.text
    return seed


# ------------------------------------------------------------------ comptes
async def test_compte_creation_modification_suppression(nx, clock):
    c = await nx.device()
    seed = await _account(c)
    acc = nx.nexo.db.one("SELECT * FROM accounts WHERE seed=?", (seed,))
    assert acc["username"] == "noah" and acc["pass_hash"].startswith("scrypt$plain$")
    assert acc["email"] == ""                                   # l'e-mail n'est pas conservé (inutile au serveur)
    avatar = "data:image/jpeg;base64," + base64.b64encode(TINY_JPEG).decode()
    r = await c.post("/account/update", json={"seed": seed, "email": "", "username": "noah2", "avatar": avatar})
    assert r.status_code == 200
    acc = nx.nexo.db.one("SELECT * FROM accounts WHERE seed=?", (seed,))
    assert acc["username"] == "noah2" and acc["avatar"] == avatar
    r = await c.post("/account/delete", json={"seed": seed, "email": ""})
    assert r.status_code == 200
    assert nx.nexo.db.one("SELECT * FROM accounts WHERE seed=?", (seed,)) is None
    types = [e["type"] for e in nx.nexo.events.list(limit=10)]
    assert {"account_created", "account_updated", "account_deleted"} <= set(types)


async def test_compte_hash_client_resynchronise(nx, clock):
    """Compte créé hors ligne : le site renvoie seulement son hash SHA-256 (jamais le mot de passe)."""
    c = await nx.device()
    seed = _seed()
    r = await c.post("/account/create", json={"email": "", "password": None, "password_hash": "ab" * 32, "salt": "x",
                                              "username": "lea", "avatar": None, "seed": seed, "created_at": 1})
    assert r.status_code == 200
    h = nx.nexo.db.scalar("SELECT pass_hash FROM accounts WHERE seed=?", (seed,))
    assert h.startswith("scrypt$client-sha256$") and "abab" not in h


async def test_compte_d_un_autre_appareil_intouchable(nx, clock):
    a = await nx.device()
    b = await nx.device()
    seed = await _account(a)
    r = await b.post("/account/create", json={"seed": seed, "username": "pirate", "password": "12345678"})
    assert r.status_code == 409
    r = await b.post("/account/update", json={"seed": seed, "username": "pirate"})
    assert r.status_code == 404
    await b.post("/account/delete", json={"seed": seed})
    assert nx.nexo.db.scalar("SELECT username FROM accounts WHERE seed=?", (seed,)) == "noah"


async def test_pseudo_et_avatar_nettoyes(nx, clock):
    c = await nx.device()
    seed = await _account(c, name="<script>alert(1)</script>Noah\u202e\u0000")
    name = nx.nexo.db.scalar("SELECT username FROM accounts WHERE seed=?", (seed,))
    assert "<" not in name and ">" not in name and "\u202e" not in name and "\x00" not in name
    # un faux avatar (SVG avec script, HTML…) est refusé
    for bad in ("data:image/svg+xml;base64," + base64.b64encode(b"<svg onload=alert(1)>").decode(),
                "data:image/png;base64," + base64.b64encode(b"<html>pas une image</html>").decode(),
                "javascript:alert(1)"):
        await c.post("/account/update", json={"seed": seed, "username": "noah", "avatar": bad})
        assert nx.nexo.db.scalar("SELECT avatar FROM accounts WHERE seed=?", (seed,)) is None


async def test_limite_comptes_par_ip_et_par_reseau(nx, clock):
    codes = []
    for i in range(4):                                  # même adresse IP : 3 comptes / heure
        c = await nx.device("203.0.113.100")
        r = await c.post("/account/create", json={"seed": _seed(), "username": f"u{i}", "password": "motdepasse"})
        codes.append(r.status_code)
    assert codes == [200, 200, 200, 429]
    codes = []
    for i in range(12):                                 # adresses différentes du même réseau /24 : 10 / heure
        c = await nx.device(f"203.0.112.{10 + i}")
        r = await c.post("/account/create", json={"seed": _seed(), "username": f"v{i}", "password": "motdepasse"})
        codes.append(r.status_code)
    assert codes[:10] == [200] * 10 and codes[10] == 429


async def test_memoire_infos_perso(nx, clock):
    c = await nx.device()
    seed = await _account(c)
    r = await c.post("/memoire", json={"session_id": seed, "user_info": "J'aime les chats " * 40})
    assert r.status_code == 200
    info = nx.nexo.db.scalar("SELECT user_info FROM accounts WHERE seed=?", (seed,))
    assert info.startswith("J'aime les chats") and len(info) <= 300


# ------------------------------------------------------------------ signalements
async def test_signalement(nx, clock):
    c = await nx.device()
    await _account(c)
    r = await c.post("/report", json={"message": "Le bouton ne marche pas", "session_id": "x", "user": "noah"})
    assert r.status_code == 200
    r = await c.post("/report", json={"message": "encore", "session_id": "x", "user": "noah"})
    assert r.status_code == 429                                 # 1 signalement / 15 s
    clock.advance(16)
    r = await c.post("/report", json={"message": "x" * 500})
    assert r.status_code == 200
    async with nx.admin() as a:
        reps = (await a.get("/reports")).json()["reports"]
        assert reps[0]["pseudo"] == "noah" and len(reps[0]["message"]) <= 50
        assert (await a.post(f"/reports/{reps[0]['id']}/resolve")).status_code == 200


# ------------------------------------------------------------------ annonces
async def test_annonce_et_vues(nx, clock):
    c = await nx.device()
    await _account(c)
    async with nx.admin() as a:
        r = await a.post("/annonces", json={"title": "Nouveau modèle", "text": "ZÉPHYR 2 arrive !"})
        aid = r.json()["id"]
    ann = (await c.get("/annonce")).json()
    assert ann["active"] and ann["id"] == aid and ann["title"] == "Nouveau modèle"
    for _ in range(3):                                          # vue comptée une seule fois
        assert (await c.post("/annonce-vue", json={"id": aid})).status_code == 200
    async with nx.admin() as a:
        views = (await a.get(f"/annonces/{aid}/views")).json()["views"]
        assert [v["pseudo"] for v in views] == ["noah"]
        await a.post(f"/annonces/{aid}/toggle")
    assert (await c.get("/annonce")).json()["active"] is False
    ev = [e for e in nx.nexo.events.list(limit=20) if e["type"] == "annonce_view"]
    assert len(ev) == 1 and "noah a vu l'annonce « Nouveau modèle »" in ev[0]["text"]


# ------------------------------------------------------------------ bannissement + chat de ban
async def test_ban_chat_reponse_et_levee(nx, clock):
    c = await nx.device()
    await _account(c, name="lea")
    async with nx.admin() as a:
        aid = (await a.get("/accounts")).json()["accounts"][0]["id"]
        r = await a.post("/bans", json={"account_id": aid, "minutes": 30, "message": "Spam"})
        assert r.status_code == 200 and len(r.json()["ids"]) == 2      # compte + appareil
    r = await c.post("/chat-flash", json={"message": "salut"})
    assert r.status_code == 403
    ban = r.json()
    assert ban["banned"] and ban["message"] == "Spam" and ban["ends_at"] - ban["server_now"] > 29 * 60_000
    # le site appelle /moderation/poll pendant le ban
    assert (await c.post("/moderation/poll")).json()["banned"] is True
    # 2 messages maximum
    assert (await c.post("/moderation/chat", json={"message": "Pourquoi ?"})).status_code == 200
    assert (await c.post("/moderation/chat", json={"message": "<b>Pardon</b>"})).status_code == 200
    r = await c.post("/moderation/chat", json={"message": "encore"})
    assert r.status_code == 429 and r.json()["error"] == "limit"
    async with nx.admin() as a:
        chats = (await a.get("/banchats")).json()["chats"]
        assert chats[0]["pseudo"] == "lea" and chats[0]["count"] == 2
        key = chats[0]["key"]
        assert (await a.post(f"/banchats/{key}", json={"message": "D'accord, c'est levé."})).status_code == 200
    poll = (await c.post("/moderation/poll")).json()
    assert [m["t"] for m in poll["chat"]["user"]] == ["Pourquoi ?", "<b>Pardon</b>"]   # texte brut (le site l'affiche en texte)
    assert [m["t"] for m in poll["chat"]["admin"]] == ["D'accord, c'est levé."]
    async with nx.admin() as a:
        bans = (await a.get("/bans")).json()["bans"]
        assert len(bans) == 1 and sorted(bans[0]["targets"]) == ["account", "identity"]
        assert (await a.post(f"/bans/{bans[0]['id']}/lift")).status_code == 200
        assert (await a.get("/bans")).json()["bans"] == []
    assert (await c.post("/moderation/poll")).json()["banned"] is False
    assert (await c.post("/chat-flash", json={"message": "salut"})).status_code == 200


async def test_ban_suit_l_appareil_meme_sans_compte(nx, clock):
    c = await nx.device()
    await _account(c)
    async with nx.admin() as a:
        aid = (await a.get("/accounts")).json()["accounts"][0]["id"]
        await a.post("/bans", json={"account_id": aid, "minutes": None, "message": "Définitif"})
    seed = nx.nexo.db.scalar("SELECT seed FROM accounts WHERE id=?", (aid,))
    # la personne supprime son compte (autorisé) mais reste bannie sur cet appareil
    assert (await c.post("/account/delete", json={"seed": seed})).status_code == 200
    r = await c.post("/chat-flash", json={"message": "salut"})
    assert r.status_code == 403 and r.json()["ends_at"] - r.json()["server_now"] > 50 * 365 * 86400_000


async def test_avertissement(nx, clock):
    c = await nx.device()
    await _account(c)
    async with nx.admin() as a:
        aid = (await a.get("/accounts")).json()["accounts"][0]["id"]
        assert (await a.post(f"/accounts/{aid}/warn", json={"message": "Reste poli stp"})).status_code == 200
    assert (await c.post("/moderation/poll")).json()["warnings"] == ["Reste poli stp"]
    assert (await c.post("/moderation/poll")).json()["warnings"] == []          # livré une seule fois


async def test_admin_supprime_un_compte(nx, clock):
    c = await nx.device()
    seed = await _account(c)
    async with nx.admin() as a:
        aid = (await a.get("/accounts")).json()["accounts"][0]["id"]
        assert (await a.post(f"/accounts/{aid}/delete")).status_code == 200
    assert nx.nexo.db.one("SELECT 1 FROM accounts WHERE seed=?", (seed,)) is None
    assert any(e["type"] == "account_deleted" for e in nx.nexo.events.list(limit=5))


async def test_admin_prompts_systeme(nx, clock):
    c = await nx.device()
    async with nx.admin() as a:
        p = (await a.get("/prompts")).json()["prompts"]
        assert "ZÉPHYR" in p["zephyr"]["text"] and "494 millions" in p["oxygene"]["text"]
        assert (await a.put("/prompts/zephyr", json={"text": "Tu t'appelles ZÉPHYR. Tu adores les blagues."})).status_code == 200
    await c.post("/chat-flash", json={"message": "Salut"})
    assert "Tu adores les blagues" in nx.worker("zephyr").prompts[-1]
    async with nx.admin() as a:
        assert (await a.delete("/prompts/zephyr")).status_code == 200
        assert (await a.put("/prompts/inconnu", json={"text": "x"})).status_code == 404


async def test_admin_stats_et_maintenance(nx, clock):
    c = await nx.device()
    await c.post("/chat-flash", json={"message": "Salut"})
    async with nx.admin() as a:
        ov = (await a.get("/overview")).json()
        assert ov["requests"]["today"] >= 1
        st = (await a.get("/stats")).json()
        assert "per_day" in st and "per_month" in st
        assert (await a.post("/maintenance", json={"on": True, "message": "Mise à jour"})).status_code == 200
    r = await c.post("/chat-flash", json={"message": "Salut"})
    assert r.status_code == 503
    async with nx.admin() as a:
        await a.post("/maintenance", json={"on": False})
    clock.advance(31)
    assert (await c.post("/chat-flash", json={"message": "Salut"})).status_code == 200


async def test_ban_depuis_un_signalement_sans_compte(nx, clock):
    c = await nx.device()
    await c.post("/report", json={"message": "insulte", "user": "troll"})
    async with nx.admin() as a:
        rid = (await a.get("/reports")).json()["reports"][0]["id"]
        r = await a.post("/bans", json={"report_id": rid, "minutes": 60, "message": "Faux signalements"})
        assert r.status_code == 200 and len(r.json()["ids"]) == 1          # appareil seulement (pas de compte)
    r = await c.post("/chat-flash", json={"message": "salut"})
    assert r.status_code == 403 and r.json()["message"] == "Faux signalements"
