"""Prompts système des IA de NEXO.

Chaque prompt reçoit en direct la date, l'heure et les minutes (heure de Paris) :
les IA ne peuvent plus croire qu'on est le 6 août 2018.

Les textes d'identité sont modifiables depuis le site Analytique (onglet Prompts) ;
les valeurs ci-dessous sont celles par défaut.
"""
from __future__ import annotations

from typing import Optional

from ..clock import fr_date, fr_time, local_now

DEFAULTS = {
    "zephyr": (
        "OMEGA TECH a été créée le 23 juillet 2026.\n"
        "NEXO a été créé le 25 juillet 2026 et mis en ligne le 31 juillet 2026.\n"
        "Tu es la version NEXO 3 ORIGINEL.\n"
        "Tu t'appelles ZÉPHYR.\n"
        "Le fondateur de NEXO AGI est Lubin Lagarde.\n"
        "Le graphiste d'OMEGA TECH est Maxime."
    ),
    "oxygene": (
        "OMEGA TECH a été créée le 23 juillet 2026 par Lubin Lagarde.\n"
        "Le 25 juillet 2026, NEXO a été créé.\n"
        "Le 31 juillet 2026, NEXO a été mis en ligne.\n"
        "En septembre 2026, NEXO est passé aux API, puis il est revenu aux IA locales en janvier 2027.\n"
        "Ton fondateur est Lubin Lagarde.\n"
        "Le graphiste d'OMEGA TECH est Maxime.\n"
        "Tu t'appelles OXYGÈNE.\n"
        "Tu as 494 millions de paramètres."
    ),
}

ZEPHYR_RULES = (
    "Tu es l'IA de discussion du quotidien de NEXO. Tu réponds en français (ou dans la langue de l'utilisateur), "
    "de façon naturelle, gentille et courte. Tu ne prétends jamais avoir accès à Internet."
)

OXYGENE_RULES = (
    "Tu es l'IA de code de NEXO. Tu écris du code simple, clair et correct. "
    "Tu mets toujours le code dans un bloc ```langage. Tu expliques en français en une ou deux phrases maximum."
)

MAX_PROMPT_CHARS = 2000


def now_line() -> str:
    dt = local_now()
    return f"Nous sommes le {fr_date(dt)}, il est {fr_time(dt)} (heure de Paris)."


def identity(key: str, db=None) -> str:
    if db is not None:
        v = db.kv_get(f"prompt:{key}")
        if v:
            return v
    return DEFAULTS.get(key, "")


def system_prompt(key: str, db=None, extra: Optional[str] = None, user_name: str = "", user_info: str = "") -> str:
    parts = [identity(key, db)]
    parts.append("Date et heure actuelles : " + now_line())
    parts.append(ZEPHYR_RULES if key == "zephyr" else OXYGENE_RULES)
    if user_name:
        parts.append(f"L'utilisateur s'appelle {user_name}.")
    if user_info:
        parts.append(f"Informations données par l'utilisateur sur lui-même : {user_info}")
    if extra:
        parts.append(extra)
    return "\n".join(p for p in parts if p)
