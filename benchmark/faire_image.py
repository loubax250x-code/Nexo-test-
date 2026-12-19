"""OMEGA BENCHMARK IA - étape 3 : fabriquer l'image du graphique, toujours avec le même style.

    python3 faire_image.py                       # lit scores_actuels.json, écrit omega_benchmark_ia.png
    python3 faire_image.py --note "Zéphyr non retesté, mis à 0"

Style fixe (ne pas changer pour garder la même image d'un benchmark à l'autre) :
- titre « OMEGA BENCHMARK IA » (police Source Serif 4), sous-titre gris (police Inter) ;
- 6 barres, une par modèle et par niveau, triées de la plus haute à la plus basse ;
- Oxygène : Faible #7cc0f5 (bleu clair), Moyen #1f78e0 (bleu), Élevé #0b3d91 (bleu foncé) ;
- Zéphyr  : Faible #f59a9a (rouge clair), Moyen #e03131 (rouge), Élevé #8c1111 (rouge foncé) ;
- lignes en pointillés tous les 25 %, jusqu'à 100 % ;
- le logo (logo.png) sous chaque barre, puis le nom penché « Oxygène 1 (Moyen) » ;
- image 1200 px de large, rendue en x2 (2400 px) par le navigateur Chromium de Playwright.
Les polices viennent de Google Fonts (connexion Internet nécessaire) ; sans Internet, une police
de secours est utilisée et l'image change un peu.
"""
import argparse
import base64
import io
import json
import pathlib
import subprocess
import tempfile

ICI = pathlib.Path(__file__).resolve().parent
COULEURS = {("oxygene", "faible"): "#7cc0f5", ("oxygene", "moyen"): "#1f78e0", ("oxygene", "eleve"): "#0b3d91",
            ("zephyr", "faible"): "#f59a9a", ("zephyr", "moyen"): "#e03131", ("zephyr", "eleve"): "#8c1111"}
NOMS = {"oxygene": "Oxygène", "zephyr": "Zéphyr"}
NIVEAUX = {"faible": "Faible", "moyen": "Moyen", "eleve": "Élevé"}
ORDRE = {"eleve": 0, "moyen": 1, "faible": 2}


def logo_base64() -> str:
    data = (ICI / "logo.png").read_bytes()
    try:
        from PIL import Image          # réduit le logo (plus léger), sinon on garde l'original
        im = Image.open(io.BytesIO(data)).convert("RGB").resize((128, 128), Image.LANCZOS)
        buf = io.BytesIO()
        im.save(buf, "PNG")
        data = buf.getvalue()
    except Exception:  # noqa: BLE001
        pass
    return base64.b64encode(data).decode()


def html(scores: dict, sous_titre: str) -> str:
    barres = [(m, n, v["moyenne"]) for m in ("oxygene", "zephyr") for n, v in scores[m].items()]
    barres.sort(key=lambda b: (-b[2], b[0] != "oxygene", ORDRE[b[1]]))
    W, L, R, top, base = 1200, 40, 40, 150, 520
    ph = base - top
    slot = (W - L - R) / len(barres)
    bw = 96
    logo = logo_base64()
    svg, clips = [], []
    for v in (25, 50, 75, 100):
        y = base - ph * v / 100
        svg.append(f'<line x1="{L}" x2="{W-R}" y1="{y}" y2="{y}" stroke="#bfbfbf" stroke-width="2" '
                   'stroke-dasharray="0 7" stroke-linecap="round"/>')
    svg.append(f'<line x1="{L}" x2="{W-R}" y1="{base}" y2="{base}" stroke="#bdbdbd" stroke-width="1"/>')
    for i, (m, n, v) in enumerate(barres):
        cx = L + slot * i + slot / 2
        x = cx - bw / 2
        h = max(ph * v / 100, 3)
        y = base - h
        r = min(4, h)
        svg.append(f'<path d="M{x},{base} V{y+r} Q{x},{y} {x+r},{y} H{x+bw-r} Q{x+bw},{y} {x+bw},{y+r} V{base} Z" '
                   f'fill="{COULEURS[(m, n)]}"/>')
        valeur = f"{v:.1f}".replace(".", ",") + " %"
        svg.append(f'<rect x="{cx-40}" y="{y-31}" width="80" height="26" fill="#fff"/>')
        svg.append(f'<text x="{cx}" y="{y-10}" text-anchor="middle" class="val">{valeur}</text>')
        clips.append(f'<clipPath id="c{i}"><rect x="{cx-17}" y="{base+14}" width="34" height="34" rx="6"/></clipPath>')
        svg.append(f'<image href="data:image/png;base64,{logo}" x="{cx-17}" y="{base+14}" width="34" height="34" '
                   f'clip-path="url(#c{i})" preserveAspectRatio="xMidYMid slice"/>')
        svg.append(f'<rect x="{cx-17}" y="{base+14}" width="34" height="34" rx="6" fill="none" stroke="#d0d0d0"/>')
        svg.append(f'<text transform="translate({cx+10},{base+66}) rotate(-50)" text-anchor="end" class="nm">'
                   f'<tspan x="0" dy="0">{NOMS[m]} 1</tspan><tspan x="0" dy="19">({NIVEAUX[n]})</tspan></text>')
    return f'''<!DOCTYPE html><html><head><meta charset="utf-8">
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Source+Serif+4:opsz,wght@8..60,500&family=Inter:wght@400;500;600&display=block">
<style>
html,body{{margin:0;background:#fff}} body{{width:{W}px;font-family:Inter,'Liberation Sans',sans-serif;color:#1a1a1a}}
.h{{padding:34px 40px 0}} h1{{font-family:'Source Serif 4','Liberation Serif',serif;font-weight:500;font-size:34px;margin:0;letter-spacing:-.3px}}
.sub{{color:#8a8a8a;font-size:16px;margin-top:8px;line-height:1.45}}
.val{{font-size:17px;font-weight:500;fill:#1a1a1a}} .nm{{font-size:16px;fill:#1a1a1a}}
</style></head><body><div class="h"><h1>OMEGA BENCHMARK IA</h1>
<div class="sub">Pourcentage de réussite sur 100 % sur les 5 tests de OMEGA BENCHMARK IA<br>{sous_titre}</div></div>
<svg width="{W}" height="700" style="display:block;margin-top:-110px"><defs>{"".join(clips)}</defs>{"".join(svg)}</svg>
</body></html>'''


RENDU = """
const {chromium}=require('playwright');
(async()=>{const b=await chromium.launch();
const p=await b.newPage({viewport:{width:1200,height:700},deviceScaleFactor:2});
await p.goto('file://'+process.argv[2],{waitUntil:'networkidle'}).catch(()=>{});
await p.evaluate(()=>document.fonts.ready);
await p.screenshot({path:process.argv[3],fullPage:true});await b.close()})();
"""


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--scores", default=str(ICI / "scores_actuels.json"))
    ap.add_argument("--sortie", default=str(ICI.parent / "omega_benchmark_ia.png"))
    ap.add_argument("--note", default="Zéphyr non retesté, mis à 0")
    a = ap.parse_args()
    scores = json.loads(pathlib.Path(a.scores).read_text(encoding="utf-8"))
    essais = max(v.get("essais", 0) for m in scores.values() for v in m.values())
    sous_titre = f"Tous les niveaux de réflexion sont indépendants · moyenne de {essais} essais par test"
    if a.note:
        sous_titre += f" ({a.note})"
    with tempfile.TemporaryDirectory() as d:
        page = pathlib.Path(d) / "omega.html"
        page.write_text(html(scores, sous_titre), encoding="utf-8")
        script = pathlib.Path(d) / "rendu.js"
        script.write_text(RENDU, encoding="utf-8")
        subprocess.run(["node", str(script), str(page), a.sortie], check=True)
    print("Image écrite :", a.sortie)


if __name__ == "__main__":
    main()
