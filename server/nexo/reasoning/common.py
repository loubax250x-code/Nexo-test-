"""Outils communs aux raisonnements : contexte d'une génération, nettoyage des sorties."""
from __future__ import annotations

import re
import unicodedata
from dataclasses import dataclass, field
from typing import Awaitable, Callable, List, Optional, Tuple

from .templates import Template, Turn

Emit = Callable[[dict], Awaitable[None]]


@dataclass
class GenContext:
    worker: object                 # LlamaWorker
    template: Template
    system: str
    history: List[Turn]
    message: str
    effort: str                    # faible | moyen | eleve
    emit: Emit
    model_name: str = ""
    tokens: int = 0
    steps: List[str] = field(default_factory=list)

    async def gen(self, system: str, turns: List[Turn], prefix: str = "", n: int = 256, temp: float = 0.7,
                  stop: Optional[List[str]] = None, rp: float = 1.1, top_p: float = 0.9, top_k: int = 40) -> str:
        prompt = self.template.build(system, turns, prefix)
        text, ntok = await self.worker.complete(prompt, n_predict=n, temperature=temp, top_p=top_p, top_k=top_k,
                                                repeat_penalty=rp, stop=(stop or []) + self.template.stops)
        self.tokens += ntok
        return text

    async def think(self, text: str) -> None:
        text = text.strip()
        if text:
            self.steps.append(text)
            await self.emit({"t": "think", "v": text[:400]})

    async def step(self, kind: str, text: str) -> None:
        text = text.strip()
        if text:
            self.steps.append(text)
            await self.emit({"t": "step", "k": kind, "v": text[:400]})

    async def say(self, text: str) -> None:
        if text.strip():
            await self.emit({"t": "say", "v": text.strip()[:600]})


_ROLE = re.compile(r"^\s*(utilisateur|assistant|user|système|system)\s*:\s*", re.IGNORECASE | re.MULTILINE)
_LEFTOVER = re.compile(r"<\|[^|]{0,30}\|>|</?think>")


def clean_reply(text: str, max_chars: int = 2500, rename: Optional[Tuple[str, ...]] = None, new_name: str = "") -> str:
    t = _LEFTOVER.sub("", text or "")
    t = _ROLE.sub("", t)
    if rename and new_name:
        for old in rename:
            t = re.sub(re.escape(old), new_name, t, flags=re.IGNORECASE)
    # supprime les lignes répétées (boucles des petits modèles)
    seen, lines = set(), []
    for line in t.split("\n"):
        key = line.strip().lower()
        if key and key in seen and len(key) > 12:
            continue
        seen.add(key)
        lines.append(line.rstrip())
    t = "\n".join(lines)
    t = re.sub(r"\n{3,}", "\n\n", t).strip()
    if len(t) > max_chars:
        cut = t[:max_chars]
        end = max(cut.rfind(". "), cut.rfind("\n"))
        t = (cut[: end + 1] if end > max_chars * 0.6 else cut).rstrip() + " …"
    return t


def sentences(text: str, max_n: int = 4) -> List[str]:
    parts = re.split(r"(?<=[.!?])\s+|\n+", text.strip())
    return [p.strip(" -•*") for p in parts if len(p.strip(" -•*")) > 3][:max_n]


def numbered_items(text: str, max_n: int = 5) -> List[str]:
    items = []
    for line in text.split("\n"):
        m = re.match(r"^\s*(?:\d+[.)]|[-•*])\s*(.+)$", line)
        if m and len(m.group(1).strip()) > 3:
            items.append(re.sub(r"\*\*|__|`", "", m.group(1)).strip().rstrip(".").strip())
    return items[:max_n]


def _norm(s: str) -> str:
    s = unicodedata.normalize("NFKD", s.lower())
    return "".join(c for c in s if not unicodedata.combining(c))


CANNED = ("je peux te repondre en francais", "je suis fyrra", "a bientot", "bonne journee", "que veux-tu savoir",
          "comment puis-je t'aider", "comment puis-je vous aider", "je suis un petit modele")


def usable(text: str, question: str = "", min_len: int = 12) -> bool:
    """Une réflexion produite par le modèle est-elle utilisable (pas vide, pas une phrase toute faite) ?"""
    t = (text or "").strip()
    if len(t) < min_len or not re.search(r"[a-zA-ZÀ-ÿ]{3}", t):
        return False
    n = _norm(t)
    if any(c in n for c in CANNED):
        return False
    if question and _norm(question).strip(" ?!.") == n.strip(" ?!."):
        return False
    return True


# --------------------------------------------------------- plan de secours
_EMO = re.compile(r"\b(triste|deprime|seul|peur|stress|angoiss|content|heureux|heureuse|enerve|fatigue|malade|pleure)")
_REQ = re.compile(r"^(donne|explique|ecris|raconte|aide|fais|propose|trouve|dis|montre|cree|invente|resume|traduis|corrige|calcule)")


def heuristic_plan(message: str) -> List[str]:
    n = _norm(message).strip()
    words = [w for w in re.findall(r"[\w'-]+", message) if len(w) > 2][:8]
    subject = " ".join(words[:6])
    if re.match(r"^(salut|bonjour|bonsoir|coucou|hello|hey|yo)\b", n) and len(n) < 40:
        return ["On me salue.", "Je vais répondre chaleureusement et proposer mon aide."]
    if _EMO.search(n):
        return ["La personne parle de ce qu'elle ressent.", "Je vais répondre avec douceur et bienveillance."]
    if _REQ.match(n):
        return [f"On me demande : « {subject} ».", "Je vais répondre directement, avec des étapes simples."]
    if n.endswith("?") or re.match(r"^(qui|que|quoi|quel|quelle|comment|pourquoi|ou|quand|combien|est-ce)", n):
        return [f"On me pose une question sur « {subject} ».", "Je vais donner une réponse claire et courte."]
    return ["Je lis le message attentivement.", "Je vais répondre simplement et naturellement."]
