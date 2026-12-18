"""Outils fiables pour Zéphyr : horloge, identité, calculatrice.

Les tout petits modèles se trompent facilement sur la date, leur nom ou un simple
calcul (Fyrra-Elia répond « 5 » à « 2 + 4 »). Pour ces questions précises, Zéphyr
utilise ces outils au lieu de deviner : la réponse est toujours juste.
"""
from __future__ import annotations

import ast
import operator
import re
import unicodedata
from typing import Optional, Tuple

from ..clock import fr_date, fr_time, local_now


def _norm(s: str) -> str:
    s = unicodedata.normalize("NFKD", s.lower())
    s = "".join(c for c in s if not unicodedata.combining(c))
    s = s.replace("’", "'").replace("`", "'")
    return re.sub(r"\s+", " ", s).strip()


_GREET = re.compile(r"^(salut|bonjour|bonsoir|coucou|hello|hey|yo|wesh)\b")

INTENTS = [
    ("time", re.compile(r"quelle heure|l'heure qu'il|il est quelle heure|what time|heure actuelle")),
    ("date", re.compile(r"quel jour|quelle date|on est le combien|on est quel jour|date d'aujourd|date du jour|"
                        r"what day|today's date|nous sommes quel|on est en quel mois|quel mois")),
    ("year", re.compile(r"quelle annee|en quelle annee|what year")),
    ("creator", re.compile(r"qui t'a (cree|fait|concu|developpe|code)|ton (createur|fondateur|createur)|"
                           r"qui (a|as) cree (nexo|zephyr)|fondateur de nexo|who (made|created|built) you|qui est lubin")),
    ("name", re.compile(r"comment tu t'appel|comment t'appel|tu t'appelles comment|ton (nom|prenom)\b|"
                        r"qui es[- ]tu|tu es qui|t'es qui|what is your name|what's your name|who are you|"
                        r"t'appelles comment|c'est quoi ton nom")),
    ("version", re.compile(r"quelle version|ta version|which version|nexo 3")),
    ("graphist", re.compile(r"graphiste|qui est maxime")),
    ("omega", re.compile(r"omega tech")),
    ("nexo_dates", re.compile(r"(quand|date).{0,30}nexo.{0,30}(cree|creation|en ligne|lance|sorti)|"
                              r"nexo.{0,20}(cree|mis en ligne|lance).{0,10}quand")),
]


def detect_intent(message: str) -> Optional[str]:
    n = _norm(message)
    if len(n) > 300:
        return None
    for name, rx in INTENTS:
        if rx.search(n):
            return name
    if calc_expression(message):
        return "calc"
    return None


# ---------------------------------------------------------------- calculatrice
_OPS = {ast.Add: operator.add, ast.Sub: operator.sub, ast.Mult: operator.mul, ast.Div: operator.truediv,
        ast.FloorDiv: operator.floordiv, ast.Mod: operator.mod, ast.Pow: operator.pow,
        ast.USub: operator.neg, ast.UAdd: operator.pos}
_EXPR = re.compile(r"(?<![\w.])(\(?\s*-?\d+(?:[.,]\d+)?(?:\s*[-+*/x×÷^%]\s*\(?\s*-?\d+(?:[.,]\d+)?\s*\)?)+\s*\)?)")


def calc_expression(message: str) -> Optional[str]:
    n = _norm(message)
    if not re.search(r"combien|calcule|fait|font|egal|=|\?|resultat|what is|how much", n) and not re.fullmatch(r"[\d\s+\-*/x×÷^%().,=?]+", n):
        return None
    m = _EXPR.search(message.replace("÷", "/").replace("×", "*"))
    if not m:
        return None
    expr = m.group(1).strip()
    if not re.search(r"[-+*/x^%]", expr.lstrip("-")):
        return None
    return expr


def safe_eval(expr: str) -> Optional[float]:
    e = expr.replace(",", ".").replace("x", "*").replace("^", "**")
    try:
        tree = ast.parse(e, mode="eval")
    except SyntaxError:
        return None

    def ev(node):
        if isinstance(node, ast.Expression):
            return ev(node.body)
        if isinstance(node, ast.Constant) and isinstance(node.value, (int, float)):
            return node.value
        if isinstance(node, ast.BinOp) and type(node.op) in _OPS:
            a, b = ev(node.left), ev(node.right)
            if isinstance(node.op, ast.Pow) and (abs(b) > 100 or abs(a) > 1e6):
                raise ValueError("trop grand")
            return _OPS[type(node.op)](a, b)
        if isinstance(node, ast.UnaryOp) and type(node.op) in _OPS:
            return _OPS[type(node.op)](ev(node.operand))
        raise ValueError("non autorisé")

    try:
        v = ev(tree)
    except (ValueError, ZeroDivisionError, OverflowError, TypeError):
        return None
    if isinstance(v, float) and (v != v or abs(v) > 1e15):
        return None
    return v


def _fmt_num(v: float) -> str:
    if isinstance(v, float) and v.is_integer():
        v = int(v)
    if isinstance(v, float):
        return f"{v:.6g}".replace(".", ",")
    return f"{v:,}".replace(",", " ")


# ---------------------------------------------------------------- réponses
def answer(intent: str, message: str, model_name: str = "ZÉPHYR",
           role: str = "l'IA de discussion de NEXO") -> Optional[Tuple[str, str]]:
    """Renvoie (réponse, étape de réflexion à afficher) ou None."""
    dt = local_now()
    greet = ""
    m = _GREET.match(_norm(message))
    if m:
        greet = m.group(1).capitalize() + " ! "
    if intent == "time":
        return greet + f"Il est {fr_time(dt)} (heure de Paris).", "Je regarde l'horloge du serveur"
    if intent == "date":
        return greet + f"Nous sommes le {fr_date(dt)}.", "Je regarde le calendrier du serveur"
    if intent == "year":
        return greet + f"Nous sommes en {dt.year}.", "Je regarde le calendrier du serveur"
    if intent == "name":
        return (greet + f"Je m'appelle {model_name}, {role} (version NEXO 3 ORIGINEL). "
                "Je suis là pour t'aider !"), "Je consulte mes informations d'identité"
    if intent == "creator":
        return greet + "J'ai été créé par Lubin Lagarde, le fondateur de NEXO AGI et d'OMEGA TECH.", \
            "Je consulte mes informations d'identité"
    if intent == "version":
        return greet + f"Je suis {model_name}, en version NEXO 3 ORIGINEL.", "Je consulte mes informations d'identité"
    if intent == "graphist":
        return greet + "Le graphiste d'OMEGA TECH est Maxime.", "Je consulte mes informations sur OMEGA TECH"
    if intent == "omega":
        return (greet + "OMEGA TECH a été créée le 23 juillet 2026 par Lubin Lagarde. "
                "C'est l'entreprise derrière NEXO, et son graphiste est Maxime."), "Je consulte mes informations sur OMEGA TECH"
    if intent == "nexo_dates":
        return greet + "NEXO a été créé le 25 juillet 2026 et mis en ligne le 31 juillet 2026.", \
            "Je consulte l'histoire de NEXO"
    if intent == "calc":
        expr = calc_expression(message)
        v = safe_eval(expr) if expr else None
        if v is None:
            return None
        shown = expr.replace("**", "^").replace("*", " × ").replace("/", " ÷ ").replace("+", " + ")
        shown = re.sub(r"(?<=\d)\s*-\s*(?=\d)", " - ", shown)
        shown = re.sub(r"\s+", " ", shown).strip()
        return greet + f"{shown} = {_fmt_num(v)}", f"Je calcule {shown} avec ma calculatrice"
    return None
