"""OMEGA BENCHMARK IA - étape 1 : envoyer les 5 tests au serveur NEXO.

    python3 lancer_tests.py --essais 20 --modeles oxygene --niveaux faible,moyen,eleve --dossier resultats

Le serveur NEXO doit tourner (python3 server.py run) et accepter beaucoup de messages :
voir README.md (config.yaml du benchmark). Chaque réponse est enregistrée dans
<dossier>/<modele>_<niveau>_<test>_<essai>.json. Si on relance, les tests déjà faits sont sautés.
"""
import argparse
import json
import pathlib
import time

import httpx

ICI = pathlib.Path(__file__).resolve().parent


def charger_tests() -> dict:
    tests = json.loads((ICI / "prompts.json").read_text(encoding="utf-8"))
    code = (ICI / "code_casse.html").read_text(encoding="utf-8")
    return {k: v.replace("{CODE_CASSE}", code) for k, v in tests.items()}


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--serveur", default="http://127.0.0.1:8600")
    ap.add_argument("--essais", type=int, default=20)
    ap.add_argument("--modeles", default="oxygene,zephyr")
    ap.add_argument("--niveaux", default="faible,moyen,eleve")
    ap.add_argument("--dossier", default="resultats")
    a = ap.parse_args()

    out = ICI / a.dossier
    out.mkdir(exist_ok=True)
    tests = charger_tests()
    jeton = httpx.get(a.serveur + "/identity").json()["token"]
    entetes = {"x-nexo-token": jeton, "content-type": "application/json"}
    c = httpx.Client(timeout=httpx.Timeout(30, read=3000))

    for modele in a.modeles.split(","):
        for niveau in a.niveaux.split(","):
            effort = "élevé" if niveau == "eleve" else niveau
            for test, message in tests.items():
                for k in range(1, a.essais + 1):
                    f = out / f"{modele}_{niveau}_{test}_{k}.json"
                    if f.exists():
                        continue
                    t0 = time.time()
                    if modele == "zephyr":
                        r = c.post(a.serveur + "/chat", headers=entetes,
                                   json={"message": message, "effort": effort, "stream": False}).json()
                        res = {"response": r.get("reply") or r.get("error", ""), "files": [], "raw": r}
                    else:
                        final, etapes = None, []
                        with c.stream("POST", a.serveur + "/chat-pro-codex", headers=entetes,
                                      json={"message": message, "effort": effort,
                                            "session_id": f"bench-{niveau}-{test}-{k}-{int(t0)}"}) as s:
                            for ligne in s.iter_lines():
                                if not ligne.strip():
                                    continue
                                ev = json.loads(ligne)
                                if ev.get("t") == "final":
                                    final = ev
                                else:
                                    etapes.append(ev)
                        final = final or {}
                        res = {"response": final.get("response", ""), "files": final.get("files", []), "steps": etapes}
                    res["seconds"] = round(time.time() - t0, 1)
                    f.write_text(json.dumps(res, ensure_ascii=False, indent=1), encoding="utf-8")
                    print(modele, niveau, test, k, res["seconds"], "s", flush=True)


if __name__ == "__main__":
    main()
