"""Routes des IA : Zéphyr (3 niveaux), Oxygène (vérification ligne par ligne), Elisa (15/30/60 steps)."""
from __future__ import annotations

import json
import shutil

import pytest

from nexo import clock as nclock

from conftest import default_script


def _ndjson(text: str) -> list:
    return [json.loads(line) for line in text.split("\n") if line.strip()]


# ------------------------------------------------------------------ ZÉPHYR
async def test_zephyr_faible_direct(nx, clock):
    c = await nx.device()
    r = await c.post("/chat-flash", json={"message": "Comment vas-tu ?"})
    assert r.status_code == 200
    j = r.json()
    assert j["ok"] is True and j["reply"]
    assert len(nx.worker("zephyr").prompts) == 1          # faible : une seule génération, aucune réflexion
    assert nx.nexo.db.scalar("SELECT COUNT(*) FROM requests WHERE model='zephyr' AND status='ok'") == 1


async def test_zephyr_prompt_systeme_date_en_direct(nx, clock):
    c = await nx.device()
    await c.post("/chat-flash", json={"message": "Salut"})
    prompt = nx.worker("zephyr").prompts[-1]
    assert "ZÉPHYR" in prompt and "Lubin Lagarde" in prompt and "Maxime" in prompt
    assert "NEXO 3 ORIGINEL" in prompt
    assert nclock.fr_date() in prompt                      # la date du jour, en direct
    assert "2018" not in prompt


async def test_zephyr_heure_exacte(nx, clock):
    c = await nx.device()
    r = await c.post("/chat-flash", json={"message": "Quelle heure est-il ?"})
    reply = r.json()["reply"]
    h = nclock.local_dt(nclock.now_ms()).hour
    assert f"{h} h" in reply


async def test_zephyr_eleve_stream_planification(nx, clock):
    c = await nx.device()
    r = await c.post("/chat", json={"message": "Explique-moi pourquoi le ciel est bleu", "effort": "eleve", "stream": True})
    assert r.status_code == 200
    assert r.headers["content-type"].startswith("application/x-ndjson")
    evs = _ndjson(r.text)
    assert evs[-1]["t"] == "final" and evs[-1]["reply"]
    assert any(e["t"] in ("think", "step") for e in evs[:-1])
    assert len(nx.worker("zephyr").prompts) >= 3          # planification + réflexion + génération + relecture


async def test_zephyr_moyen_reflechit_avant(nx, clock):
    c = await nx.device()
    r = await c.post("/chat", json={"message": "Donne-moi une idée de recette", "effort": "moyen", "stream": True})
    evs = _ndjson(r.text)
    assert evs[-1]["t"] == "final"
    assert len(nx.worker("zephyr").prompts) >= 2


async def test_zephyr_historique_et_infos_perso(nx, clock):
    c = await nx.device()
    hist = [{"role": "user", "content": "Je m'appelle Noah"}, {"role": "assistant", "content": "Enchanté Noah !"}]
    await c.post("/chat-flash", json={"message": "Tu te souviens de moi ?", "history": hist,
                                      "user_info": "J'aime le foot"})
    prompt = nx.worker("zephyr").prompts[-1]
    assert "Je m'appelle Noah" in prompt and "J'aime le foot" in prompt


async def test_modele_pas_encore_installe(nx, clock):
    nx.nexo.store.is_ready = lambda key: False
    c = await nx.device()
    r = await c.post("/chat-flash", json={"message": "Salut"})
    assert r.status_code == 200
    assert r.json()["reply"] == "" and "s'installe" in r.json()["error"]


# ------------------------------------------------------------------ OXYGÈNE
async def _codex(c, msg: str, effort: str, sid: str = "s1") -> list:
    r = await c.post("/chat-pro-codex", json={"message": msg, "effort": effort, "session_id": sid})
    assert r.status_code == 200, r.text
    return _ndjson(r.text)


async def test_oxygene_faible_code_direct_sans_verification(nx, clock):
    c = await nx.device()
    evs = await _codex(c, "Écris une fonction somme en Python", "faible")
    final = evs[-1]
    assert final["t"] == "final"
    assert final["files"][0]["name"] == "main.py"
    assert "def somme(liste)\n" in final["files"][0]["code"]       # l'erreur reste : aucune vérification
    assert "vérifié" not in final["response"]
    assert len(nx.worker("oxygene").prompts) == 1


async def test_oxygene_eleve_corrige_seulement_la_ligne_fautive(nx, clock):
    c = await nx.device()
    evs = await _codex(c, "Écris une fonction somme en Python", "eleve")
    final = evs[-1]
    code = final["files"][0]["code"]
    assert code.split("\n")[0] == "def somme(liste):"              # ligne 1 corrigée
    assert code.split("\n")[1:] == ["    return sum(liste)", "", "print(somme([1, 2, 3]))"]   # le reste intact
    assert "Code vérifié : aucune erreur détectée." in final["response"]
    steps = [e.get("v", "") for e in evs if e["t"] == "step"]
    assert any(s.startswith("Objectif 1") for s in steps)
    assert any("Erreur ligne 1" in s for s in steps)
    assert any("seulement la ligne 1" in s for s in steps)
    fix_prompts = [p for p in nx.worker("oxygene").prompts if "corriges une seule ligne" in p]
    assert fix_prompts and "def somme(liste)" in fix_prompts[0] and "print(" not in fix_prompts[0]


@pytest.mark.skipif(shutil.which("node") is None, reason="node absent")
async def test_oxygene_eleve_page_web_commence_par_le_code_et_verifie_le_script(nx, clock):
    """Pour une page web, Élevé démarre directement par un bloc HTML (pas de plan recopié, pas de React),
    puis le vérificateur trouve l'id inexistant dans le <script> et ne corrige que cette ligne."""
    page = ("<!DOCTYPE html>\n<html>\n<body>\n<h1>NEXO</h1>\n<div id=\"messages\"></div>\n"
            "<input id=\"saisie\"><button id=\"envoyer\">Envoyer</button>\n<script>\n"
            "const zone = document.getElementById('message');\n"
            "document.getElementById('envoyer').onclick = () => { zone.textContent = 'ok'; };\n"
            "</script>\n</body>\n</html>\n```\nUne page simple.")

    def script(key, prompt):
        if "corriges une seule ligne" in prompt:
            return "const zone = document.getElementById('messages');"
        if prompt.rstrip().endswith("```html"):
            return page
        if "écris directement le code" in prompt:
            return "Voici une planification :\n1. Créer la page\n2. Ajouter le style"
        return default_script(key, prompt)

    nx.script = script
    c = await nx.device()
    evs = await _codex(c, "Crée une petite interface Web de discussion avec un titre NEXO", "eleve")
    final = evs[-1]
    steps = [e.get("v", "") for e in evs if e["t"] == "step"]
    write = [p for p in nx.worker("oxygene").prompts if p.rstrip().endswith("```html")]
    assert write and "sans React" in write[0] and "sombre" not in write[0]
    assert final["files"][0]["name"] == "index.html"
    code = final["files"][0]["code"].split("\n")
    assert code[7] == "const zone = document.getElementById('messages');"
    assert code[:7] == page.split("\n")[:7]                       # le reste de la page est intact
    assert any("Erreur ligne 8" in s and "message" in s for s in steps)
    assert "Code vérifié : aucune erreur détectée." in final["response"]


@pytest.mark.skipif(shutil.which("node") is None, reason="node absent")
async def test_oxygene_eleve_ajoute_seulement_le_script_manquant(nx, clock):
    """Page sans <script> : Élevé écrit seulement le script (avant </body>), puis le revérifie :
    l'id utilisé par ce script est ajouté sur la balise, le reste de la page ne bouge pas."""
    page = ("<!DOCTYPE html>\n<html>\n<body>\n    <h1>NEXO</h1>\n    <ul class=\"messages\"></ul>\n"
            "    <input type=\"text\">\n    <button id=\"envoyer\">Envoyer</button>\n</body>\n</html>\n```\nVoilà.")
    script = ("document.getElementById('envoyer').addEventListener('click', () => {\n"
              "  const li = document.createElement('li');\n  li.textContent = document.querySelector('input').value;\n"
              "  document.getElementById('messages').appendChild(li);\n});\n")

    def fake(key, prompt):
        if prompt.rstrip().endswith("<script>"):
            return script
        if prompt.rstrip().endswith("```html"):
            return page
        return default_script(key, prompt)

    nx.script = fake
    c = await nx.device()
    evs = await _codex(c, "Crée une page web avec un titre NEXO et un bouton Envoyer", "eleve")
    final = evs[-1]
    steps = [e.get("v", "") for e in evs if e["t"] == "step"]
    code = final["files"][0]["code"].split("\n")
    assert any("aucun <script>" in s for s in steps)
    assert any("J'ajoute seulement le <script>" in s for s in steps)
    assert code[4] == '    <ul id="messages" class="messages"></ul>'          # id ajouté sur la balise
    assert code[7].strip() == "<script>" and code[-3:] == ["    </script>", "</body>", "</html>"]
    avant = page.split("\n")[:7]
    assert [l for i, l in enumerate(code[:7]) if i != 4] == [l for i, l in enumerate(avant) if i != 4]   # le reste intact
    assert "Code vérifié : aucune erreur détectée." in final["response"]


async def test_oxygene_rappelle_le_style_demande(nx, clock):
    c = await nx.device()
    await _codex(c, "Crée une page web de discussion. Design sombre et moderne.", "eleve")
    write = [p for p in nx.worker("oxygene").prompts if p.rstrip().endswith("```html")]
    assert write and "fond très foncé" in write[0]


@pytest.mark.skipif(shutil.which("node") is None, reason="node absent")
async def test_oxygene_eleve_fichier_script_jamais_ecrit_et_commentaire_inacheve(nx, clock):
    """<script src="script.js"> sans script.js : la ligne est remplacée par le script. Puis le commentaire
    « ajoutez ici » en fin de bloc est remplacé par le vrai code, avec les lignes voisines montrées au modèle."""
    page = ("<!DOCTYPE html>\n<html>\n<body>\n    <ul id=\"messages\"></ul>\n    <input id=\"m\" type=\"text\">\n"
            "    <button id=\"go\">Envoyer</button>\n    <script src=\"script.js\"></script>\n</body>\n</html>\n```")
    script = ("document.getElementById('go').addEventListener('click', () => {\n"
              "  const t = document.getElementById('m').value;\n"
              "  // Ajoutez ici une fonctionnalité pour afficher le message\n});\n")
    ligne = "  document.getElementById('messages').append(t);"

    def fake(key, prompt):
        if prompt.rstrip().endswith("<script>"):
            return script
        if "Écris en UNE seule ligne" in prompt:
            assert "#messages" in prompt and "const t =" in prompt     # le contexte est bien montré
            return ligne
        if prompt.rstrip().endswith("```html"):
            return page
        return default_script(key, prompt)

    nx.script = fake
    c = await nx.device()
    evs = await _codex(c, "Crée une page web avec un bouton Envoyer", "eleve")
    final = evs[-1]
    steps = [e.get("v", "") for e in evs if e["t"] == "step"]
    code = final["files"][0]["code"]
    assert any("script.js" in s and "jamais été écrit" in s for s in steps)
    assert any("Je remplace seulement la ligne 7 par le <script>" in s for s in steps)
    assert any("code inachevé" in s for s in steps)
    assert "script.js" not in code and ligne.strip() in code and "Ajoutez ici" not in code
    assert code.split("\n")[:6] == page.split("\n")[:6]                      # le début de la page est intact
    assert "Code vérifié : aucune erreur détectée." in final["response"]


async def test_oxygene_ne_pretend_pas_verifier_un_langage_inconnu(nx, clock):
    nx.script = lambda k, p: ("Voici :\n```\nLIGNE 10 AFFICHER BONJOUR\n```" if "écris directement le code" in p
                              else default_script(k, p))
    c = await nx.device()
    evs = await _codex(c, "Explique-moi comment marche un ordinateur", "eleve")
    final = evs[-1]
    assert final["files"] and "vérifié" not in final["response"]
    assert "ne sais pas encore vérifier" in final["response"]


async def test_oxygene_moyen_planifie_reflechit_relit(nx, clock):
    c = await nx.device()
    evs = await _codex(c, "Écris une fonction somme en Python", "moyen")
    kinds = [e.get("k") for e in evs if e["t"] == "step"]
    assert "plan" in kinds and "write" in kinds and "review" in kinds
    assert any(e["t"] == "think" for e in evs)
    final = evs[-1]
    assert final["files"][0]["code"].startswith("def somme(liste):")   # la relecture a corrigé l'erreur


async def test_oxygene_prompt_systeme(nx, clock):
    c = await nx.device()
    await _codex(c, "Écris un hello world", "faible")
    p = nx.worker("oxygene").prompts[-1]
    assert "OXYGÈNE" in p and "494 millions" in p and nclock.fr_date() in p


async def test_oxygene_reprise_et_stop(nx, clock):
    c = await nx.device()
    await _codex(c, "Écris un hello world", "faible", sid="abc")
    r = await c.post("/chat-pro-codex", json={"session_id": "abc", "resume": True})
    evs = _ndjson(r.text)
    assert evs and evs[-1]["t"] == "final"                      # la réponse est retrouvée après coupure réseau
    r = await c.post("/chat-pro-codex", json={"session_id": "inconnue", "resume": True})
    assert r.json() == {"lost": True}
    r = await c.post("/chat-pro-codex-stop", json={"session_id": "abc"})
    assert r.json() == {"ok": True}
    # un autre appareil ne peut pas lire la session de quelqu'un d'autre
    other = await nx.device()
    await _codex(c, "Écris un hello world", "faible", sid="secret")
    r = await other.post("/chat-pro-codex", json={"session_id": "secret", "resume": True})
    assert r.json() == {"lost": True}


# ------------------------------------------------------------------ ELISA
async def test_elisa_steps_par_niveau_et_traduction(nx, clock):
    c = await nx.device()
    for effort, steps in (("faible", 15), ("moyen", 30), ("eleve", 60)):
        clock.advance(31)
        r = await c.post("/chat-image", json={"message": "un chat roux sur un canapé bleu", "effort": effort})
        j = r.json()
        assert r.status_code == 200 and j["ok"] is True, j
        assert j["steps"] == steps
        assert j["image_url"].startswith("data:image/jpeg;base64,")
    sent = nx.worker("elisa").prompts
    assert sent[0] == "a ginger cat on a blue sofa|15"          # traduit en anglais par OXYGÈNE
    assert sent[2].endswith("|60")


async def test_elisa_sans_effort_moyen_par_defaut(nx, clock):
    c = await nx.device()
    r = await c.post("/chat-image", json={"message": "a red car"})
    assert r.json()["steps"] == 30


async def test_elisa_refuse_contenu_interdit(nx, clock):
    c = await nx.device()
    r = await c.post("/chat-image", json={"message": "une femme nue"})
    assert r.status_code == 200 and "image_url" not in r.json()
    assert nx.worker("elisa") is None                           # le modèle n'a même pas été réveillé


async def test_elisa_message_vide(nx, clock):
    c = await nx.device()
    r = await c.post("/chat-image", json={"message": "   "})
    assert r.status_code == 400
