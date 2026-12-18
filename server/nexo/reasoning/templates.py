"""Formats de dialogue propres à chaque modèle.

Le texte des utilisateurs passe toujours par sanitize.neutralize_prompt avant d'arriver
ici : il ne peut contenir aucun jeton spécial (<|im_start|>, <|eos|>…).
"""
from __future__ import annotations

from typing import List, Sequence, Tuple

Turn = Tuple[str, str]   # ("user" | "assistant", texte)


class Template:
    name = "base"
    stops: List[str] = []

    def build(self, system: str, turns: Sequence[Turn], prefix: str = "") -> str:
        raise NotImplementedError


class FyrraTemplate(Template):
    """Format de Fyrra-Elia (pas de rôle système dans son format : le contexte est mis en tête)."""
    name = "fyrra"
    stops = ["Utilisateur :", "<|eos|>", "\nUtilisateur", "Assistant :"]

    def build(self, system: str, turns: Sequence[Turn], prefix: str = "") -> str:
        out = [system.strip() + "\n"] if system else []
        for role, text in turns:
            if role == "user":
                out.append(f"Utilisateur : {text.strip()}\n")
            else:
                out.append(f"Assistant :\n{text.strip()}<|eos|>\n")
        out.append("Assistant :\n" + prefix)
        return "".join(out)


class ChatMLTemplate(Template):
    name = "chatml"
    stops = ["<|im_end|>", "<|endoftext|>", "<|im_start|>"]

    def __init__(self, no_think_prefill: bool = False):
        self.no_think = no_think_prefill

    def build(self, system: str, turns: Sequence[Turn], prefix: str = "") -> str:
        out = []
        if system:
            out.append(f"<|im_start|>system\n{system.strip()}<|im_end|>\n")
        for role, text in turns:
            r = "user" if role == "user" else "assistant"
            out.append(f"<|im_start|>{r}\n{text.strip()}<|im_end|>\n")
        out.append("<|im_start|>assistant\n")
        if self.no_think:
            out.append("<think>\n\n</think>\n\n")    # Qwen3 : pas de pensée interne, on gère la réflexion nous-mêmes
        out.append(prefix)
        return "".join(out)


def get_template(name: str) -> Template:
    if name == "fyrra":
        return FyrraTemplate()
    if name == "qwen3":
        return ChatMLTemplate(no_think_prefill=True)
    return ChatMLTemplate()
