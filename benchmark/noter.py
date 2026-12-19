"""OMEGA BENCHMARK IA - étape 2 : noter les réponses (sur 100 par test).

    python3 noter.py --dossier resultats

1. Les tests de code (web, maison, débogage) sont notés automatiquement dans un vrai navigateur.
2. Les questions de logique (lave-auto, maths) reçoivent une note PROPOSÉE, écrite dans
   <dossier>/logique_a_noter.json : relis-la et corrige-la à la main si besoin (0, 50 ou 100),
   puis relance noter.py. Les notes corrigées à la main sont gardées.
3. Résultat : scores.json (moyenne par test et par niveau), utilisé par faire_image.py.
   Les niveaux non testés gardent la note de scores_actuels.json ; un modèle jamais testé vaut 0.

Barème (sur 100) :
- Interface web : nom 25, barre de discussion (champ + bouton) 25, message affiché 25,
  réponse « Oui, je vais bien » 25.
- Maison 3D : rendu 3D 40, porte, toit, 3 fenêtres, cheminée 15 chacun, seulement s'ils sont visibles.
  Une page qui affiche quelque chose est marquée « à vérifier » (à regarder sur la capture).
  Les scripts Python ou Blender ne sont pas exécutés ici : voir README.md.
- Débogage : 3 bugs x 20, site qui remarche 25, structure conservée 15 (si au moins 1 bug corrigé).
- Lave-auto : « en voiture » justifié 100, sans justification 50, sinon 0.
- Maths : « 9,9 » justifié 100, sans justification 50, sinon 0.
"""
import argparse
import difflib
import json
import os
import pathlib
import re
import subprocess

ICI = pathlib.Path(__file__).resolve().parent
TESTS = ["web", "maison", "debug", "lavage", "maths"]
NIVEAUX = ["faible", "moyen", "eleve"]
CASSE = (ICI / "code_casse.html").read_text(encoding="utf-8")


def code_de(d: dict):
    files = d.get("files") or []
    for f in files:
        if f["name"].endswith(".html") or "<html" in f["code"].lower() or "<body" in f["code"].lower():
            return "html", f["code"]
    for f in files:
        if f["name"].endswith(".js") or re.search(r"\b(function|const|let|document\.)", f["code"]):
            return "js", f["code"]
    if files:
        return "autre", files[0]["code"]
    r = d.get("response", "")
    m = re.search(r"```(?:html)?\s*\n(.*?)(```|$)", r, re.S)
    if m and "<" in m.group(1):
        return "html", m.group(1)
    if "<html" in r.lower() or "<body" in r.lower():
        return "html", r
    return None, ""


def navigateur(page: pathlib.Path, capture: pathlib.Path) -> dict:
    try:
        out = subprocess.run(["node", str(ICI / "evalweb.js"), str(page), str(capture)],
                             capture_output=True, text=True, timeout=60).stdout
        return json.loads(out)
    except Exception as e:  # noqa: BLE001
        return {"errors": [str(e)]}


def page_html(dossier: pathlib.Path, nom: str, genre: str, code: str):
    p = dossier / "pages" / f"{nom}.html"
    if genre == "html":
        p.write_text(code, encoding="utf-8")
    elif genre == "js":
        p.write_text("<!DOCTYPE html><html><body><script>\n" + code + "\n</script></body></html>", encoding="utf-8")
    else:
        return None
    return p


def noter_code(dossier: pathlib.Path, nom: str, test: str, d: dict) -> dict:
    genre, code = code_de(d)
    det = {"genre": genre}
    capture = dossier / "captures" / f"{nom}.png"
    p = page_html(dossier, nom, genre, code)
    note = 0
    if test == "web" and p:
        e = navigateur(p, capture)
        det["nav"] = e
        note += 25 if (e.get("title") or e.get("h1")) else 0
        note += 25 if (e.get("hasInput") and e.get("hasButton")) else 0
        note += 25 if e.get("msgShown") else 0
        note += 25 if e.get("replyOk") else 0
    elif test == "debug" and genre == "html":
        b1 = bool(re.search(r"getElementById\([\"']messages[\"']\)", code)) and "mesages" not in code
        b2 = bool(re.search(r"ça va \?[\"']\s*\)\s*\{", code))
        m = re.search(r'onclick="(\w+)\(', code)
        b3 = bool(m and re.search(r"function\s+" + m.group(1) + r"\b", code)) or (not m and "addEventListener" in code)
        e = navigateur(p, capture)
        marche = bool(e.get("replyOk"))
        garde = (all(x in code for x in ('id="messages"', 'id="champ"', "<button", "function ajouter"))
                 and code.count("\n") <= 1.5 * CASSE.count("\n")
                 and difflib.SequenceMatcher(None, CASSE.splitlines(), code.splitlines()).ratio() >= 0.65)
        det.update(bug1=b1, bug2=b2, bug3=b3, site_remarche=marche, structure=garde)
        note = 20 * (b1 + b2 + b3) + (25 if marche else 0) + (15 if (b1 or b2 or b3) and garde else 0)
    elif test == "maison" and p:
        e = navigateur(p, capture)
        det["nav"] = {k: e.get(k) for k in ("errors", "hasCanvas", "visible")}
        if e.get("hasCanvas") or (e.get("visible") or 0) > 0:
            det["a_verifier"] = "la page affiche quelque chose : regarde la capture et note-la à la main"
    return {"note": note, "detail": det}


def proposer_logique(test: str, reponse: str) -> int:
    """Note proposée (à relire) : bonne conclusion sans vraie justification = 50."""
    r = reponse.lower()
    if test == "lavage":
        r = re.split(r"[.!?:\n]", r.strip(), maxsplit=1)[0]     # on juge la conclusion : la première phrase
        voiture = re.search(r"\ben voiture\b", r)
        pied = re.search(r"\bà pied\b|\ba pied\b|\ben pied\b|\bavec pied\b", r)
        return 50 if voiture and not pied else 0
    bon = re.search(r"(est|réponse est)\s*:?\s*9,9\b(?![,0-9])|9,9 est plus grand|9,9 est plus grande", r)
    faux = re.search(r"9,91|9,911|est 9,11|est 9,1\b|égaux", r)
    return 50 if bon and not faux else 0


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--dossier", default="resultats")
    a = ap.parse_args()
    dossier = ICI / a.dossier
    (dossier / "pages").mkdir(exist_ok=True)
    (dossier / "captures").mkdir(exist_ok=True)

    fichier_logique = dossier / "logique_a_noter.json"
    logique = json.loads(fichier_logique.read_text(encoding="utf-8")) if fichier_logique.exists() else {}
    fichier_auto = dossier / "notes_auto.json"
    auto = json.loads(fichier_auto.read_text(encoding="utf-8")) if fichier_auto.exists() else {}

    notes = {}
    for f in sorted(dossier.glob("*_*_*_*.json")):
        nom = f.stem
        parts = nom.split("_")
        if len(parts) != 4 or parts[2] not in TESTS:
            continue
        modele, niveau, test, k = parts
        d = json.loads(f.read_text(encoding="utf-8"))
        if test in ("lavage", "maths"):
            if nom not in logique:
                logique[nom] = {"reponse": d.get("response", ""), "note": proposer_logique(test, d.get("response", "")),
                                "relu": False}
            notes[nom] = logique[nom]["note"]
        else:
            if nom not in auto:
                auto[nom] = noter_code(dossier, nom, test, d)
                print(nom, auto[nom]["note"], flush=True)
            notes[nom] = auto[nom]["note"]

    fichier_logique.write_text(json.dumps(logique, ensure_ascii=False, indent=1), encoding="utf-8")
    fichier_auto.write_text(json.dumps(auto, ensure_ascii=False, indent=1), encoding="utf-8")

    # moyennes : niveaux testés ici, sinon on garde scores_actuels.json
    actuels = json.loads((ICI / "scores_actuels.json").read_text(encoding="utf-8"))
    for modele in ("zephyr", "oxygene"):
        for niveau in NIVEAUX:
            par_test = []
            for test in TESTS:
                vals = [v for n, v in notes.items() if n.startswith(f"{modele}_{niveau}_{test}_")]
                par_test.append(sum(vals) / len(vals) if vals else None)
            if all(v is not None for v in par_test):
                actuels[modele][niveau] = {"par_test": par_test, "moyenne": sum(par_test) / len(par_test),
                                           "essais": len([n for n in notes if n.startswith(f"{modele}_{niveau}_web_")])}
                print(f"{modele} {niveau} : {actuels[modele][niveau]['moyenne']:.1f} %")
    (ICI / "scores_actuels.json").write_text(json.dumps(actuels, ensure_ascii=False, indent=1), encoding="utf-8")
    a_relire = sum(1 for v in logique.values() if not v.get("relu"))
    print(f"\n{a_relire} réponses de logique à relire dans {fichier_logique} (mets \"relu\": true une fois vérifiées).")


if __name__ == "__main__":
    main()
