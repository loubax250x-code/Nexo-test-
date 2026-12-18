"""ELISA : génération d'images (AuroraIMG2-100M en Q8).

Faible = 15 étapes, Moyen = 30 étapes, Élevé = 60 étapes.
Elisa ne comprend que l'anglais : un prompt en français est d'abord traduit par
OXYGÈNE (si activé), puis l'image est générée en 256×256.
"""
from __future__ import annotations

import re
import secrets
import unicodedata
from typing import Optional

STEPS = {"faible": 15, "moyen": 30, "eleve": 60}

_FR_WORDS = re.compile(r"\b(le|la|les|un|une|des|du|de|avec|dans|sur|sous|et|chat|chien|maison|voiture|fleur|ciel|"
                       r"soleil|mer|arbre|rouge|bleu|vert|jaune|noir|blanc|petit|grand|belle|beau|qui|est|au|aux|"
                       r"dessine|fais|cree|genere|image|photo|montagne|foret|ville|nuit|jour)\b", re.I)

# Garde-fou minimal : pas d'images sexuelles (le modèle n'a aucun filtre de sécurité).
_BLOCK = re.compile(r"\b(nu|nue|nus|nues|naked|nude|nsfw|porn\w*|sex\w*|hentai|erotic\w*|érotique|seins?|boobs?|"
                    r"genital\w*|pénis|penis|vagin\w*|xxx)\b", re.I)


def looks_french(text: str) -> bool:
    if re.search(r"[éèêàùçôîœ]", text, re.I):
        return True
    return len(_FR_WORDS.findall(text)) >= 2


def blocked(prompt: str) -> bool:
    n = unicodedata.normalize("NFKC", prompt)
    return bool(_BLOCK.search(n))


def clean_request(prompt: str) -> str:
    """Retire les formules du type « dessine-moi », « génère une image de »."""
    p = prompt.strip()
    p = re.sub(r"^(?:peux[- ]tu\s+|est[- ]ce que tu peux\s+|stp\s+|s'il te pla[iî]t\s+)?"
               r"(?:me\s+)?(?:dessine|dessiner|g[ée]n[èe]re|g[ée]n[ée]rer|cr[ée]e|cr[ée]er|fais|faire|imagine|montre)"
               r"(?:[- ]moi)?\s+(?:une?\s+)?(?:image|photo|illustration|dessin)?\s*(?:d'|de\s+|du\s+|des\s+)?",
               "", p, flags=re.I)
    return p.strip(" .!?") or prompt.strip()


async def translate(manager, text: str) -> Optional[str]:
    """Traduit une description FR -> EN avec OXYGÈNE. Renvoie None si impossible."""
    from .templates import get_template
    from ..models.registry import MODELS
    tpl = get_template(MODELS["oxygene"].template)
    prompt = tpl.build("You translate image descriptions from French to English. Reply with the English translation only, "
                       "nothing else.", [("user", text[:600])])
    try:
        async with manager.session("oxygene") as w:
            out, _ = await w.complete(prompt, n_predict=120, temperature=0.1, repeat_penalty=1.0, stop=tpl.stops + ["\n\n"])
    except Exception:  # noqa: BLE001
        return None
    out = out.strip().strip('"').strip("«»").strip()
    out = out.split("\n")[0].strip()
    if len(out) < 3 or len(out) > 800:
        return None
    return out


def new_seed() -> int:
    return secrets.randbelow(2 ** 31 - 1)
