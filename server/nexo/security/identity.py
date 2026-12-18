"""Jetons d'identité signés (en-tête X-Nexo-Token envoyé par le site).

Format : nx1.<id>.<signature>   (signature = HMAC-SHA256 avec la clé secrète du serveur)
Personne ne peut fabriquer ou modifier un jeton sans la clé : un faux est rejeté
avant même de toucher la base de données.
"""
from __future__ import annotations

import base64
import hashlib
import hmac
import ipaddress
import re
import secrets
from typing import Optional

_TOKEN_RE = re.compile(r"^nx1\.([A-Za-z0-9_-]{22})\.([A-Za-z0-9_-]{22})$")


def _b64(b: bytes) -> str:
    return base64.urlsafe_b64encode(b).decode().rstrip("=")


class Identity:
    def __init__(self, token_key: bytes, ip_key: bytes):
        self._tk = token_key
        self._ik = ip_key

    def _sig(self, ident: str) -> str:
        return _b64(hmac.new(self._tk, ("nx1." + ident).encode(), hashlib.sha256).digest())[:22]

    def mint(self) -> tuple[str, str]:
        ident = _b64(secrets.token_bytes(16))[:22]
        return f"nx1.{ident}.{self._sig(ident)}", ident

    def verify(self, token: Optional[str]) -> Optional[str]:
        if not token or len(token) > 64:
            return None
        m = _TOKEN_RE.match(token)
        if not m:
            return None
        ident, sig = m.group(1), m.group(2)
        if not hmac.compare_digest(sig, self._sig(ident)):
            return None
        return ident

    # --- adresses IP : jamais stockées en clair ---
    def ip_tag(self, ip: str) -> str:
        return hmac.new(self._ik, ("ip:" + ip).encode(), hashlib.sha256).hexdigest()[:16]

    def subnet_tag(self, ip: str) -> str:
        try:
            addr = ipaddress.ip_address(ip)
            net = ipaddress.ip_network(f"{ip}/24" if addr.version == 4 else f"{ip}/56", strict=False)
            key = str(net)
        except ValueError:
            key = ip
        return hmac.new(self._ik, ("net:" + key).encode(), hashlib.sha256).hexdigest()[:16]


def valid_ip(s: str) -> bool:
    try:
        ipaddress.ip_address(s)
        return True
    except ValueError:
        return False


def is_loopback(s: str) -> bool:
    try:
        return ipaddress.ip_address(s).is_loopback
    except ValueError:
        return False
