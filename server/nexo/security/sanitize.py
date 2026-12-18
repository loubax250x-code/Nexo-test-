"""Nettoyage de tout ce qui arrive des utilisateurs.

- caractères de contrôle et caractères d'inversion de texte (bidi) retirés
- jetons spéciaux des IA (<|im_start|>, <|eos|>…) neutralisés : impossible de
  "sortir" de son message pour se faire passer pour le système ou l'assistant
- longueurs limitées partout
"""
from __future__ import annotations

import base64
import re
import unicodedata

_CTRL = re.compile(r"[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]")
_BIDI = re.compile(r"[\u202a-\u202e\u2066-\u2069\u200e\u200f\u061c]")
_INVISIBLE = re.compile(r"[\u200b\u2060\ufeff\u00ad]")
# jetons spéciaux de tous les formats courants (ChatML, Llama, Mistral, Fyrra…)
_SPECIAL = re.compile(
    r"<\s*\|[^|<>]{0,48}\|\s*>"            # <|im_start|> <|eos|> <|endoftext|> <|fim_prefix|>...
    r"|</?s>|\[/?INST\]|<<\s*/?SYS\s*>>"   # Llama 2 / Mistral
    r"|<\s*/?(?:bos|eos|pad|unk|mask|im_start|im_end|think|tool_call)\s*>",
    re.IGNORECASE,
)
_ROLE_LINE = re.compile(r"^(\s*)(utilisateur|assistant|système|systeme|system|user|ia|nexo)(\s*):", re.IGNORECASE | re.MULTILINE)
_DATA_IMG = re.compile(r"^data:image/(jpeg|png|webp);base64,([A-Za-z0-9+/]+={0,2})$")


def clean_text(s, max_len: int, multiline: bool = True) -> str:
    if s is None:
        return ""
    s = str(s)
    if len(s) > max_len * 4:
        s = s[: max_len * 4]
    s = unicodedata.normalize("NFC", s)
    s = _CTRL.sub("", s)
    s = _BIDI.sub("", s)
    s = _INVISIBLE.sub("", s)
    s = s.replace("\r\n", "\n").replace("\r", "\n")
    if not multiline:
        s = re.sub(r"\s+", " ", s)
    return s.strip()[:max_len]


def clean_username(s, max_len: int = 24) -> str:
    s = clean_text(s, max_len * 2, multiline=False)
    s = unicodedata.normalize("NFKC", s)
    s = re.sub(r"[<>\"`]", "", s)
    s = re.sub(r"\s+", " ", s).strip()
    return s[:max_len]


def neutralize_prompt(s: str) -> str:
    """À appliquer sur tout texte utilisateur avant de l'envoyer à une IA."""
    s = unicodedata.normalize("NFKC", s)           # ｜ pleine chasse -> |, etc.
    prev = None
    while prev != s:                                  # boucle : "<|<|eos|>eos|>" ne survit pas
        prev = s
        s = _SPECIAL.sub(" ", s)
    s = _ROLE_LINE.sub(lambda m: f"{m.group(1)}{m.group(2)}{m.group(3)}—", s)
    return s


def data_image(s, max_bytes: int):
    """Valide une image en data-URL (avatar). Renvoie la chaîne ou None."""
    if not s or not isinstance(s, str) or len(s) > max_bytes * 4 // 3 + 64:
        return None
    m = _DATA_IMG.match(s)
    if not m:
        return None
    try:
        raw = base64.b64decode(m.group(2), validate=True)
    except Exception:  # noqa: BLE001
        return None
    if len(raw) > max_bytes:
        return None
    sig = {"jpeg": b"\xff\xd8\xff", "png": b"\x89PNG\r\n\x1a\n", "webp": b"RIFF"}[m.group(1)]
    if not raw.startswith(sig):
        return None
    return s


def https_url(s, max_len: int = 500) -> str:
    s = clean_text(s, max_len, multiline=False)
    return s if re.match(r"^https://[^\s<>\"'`]+$", s) else ""
