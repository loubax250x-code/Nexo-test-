"""Clés secrètes du serveur (créées au premier lancement, jamais envoyées nulle part).

data/secrets.json (droits 600) contient :
- token_key : signe les jetons d'identité des appareils (impossible d'en fabriquer un faux)
- ip_key    : sert à "hacher" les adresses IP (on ne stocke jamais une IP en clair)
- admin_hash: empreinte du jeton administrateur (le jeton lui-même n'est pas stocké)
"""
from __future__ import annotations

import base64
import hashlib
import hmac
import json
import os
import secrets
from dataclasses import dataclass
from pathlib import Path
from typing import Optional, Tuple


def _b64(b: bytes) -> str:
    return base64.urlsafe_b64encode(b).decode().rstrip("=")


def _write_private(path: Path, text: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(path.name + ".tmp")
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w") as f:
        f.write(text)
    os.replace(tmp, path)
    os.chmod(path, 0o600)


def new_admin_token() -> str:
    return "nxa_" + _b64(secrets.token_bytes(32))


def hash_admin(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


@dataclass
class Secrets:
    token_key: bytes
    ip_key: bytes
    admin_hash: str
    path: Path

    def check_admin(self, token: Optional[str]) -> bool:
        if not token or len(token) > 200:
            return False
        return hmac.compare_digest(hash_admin(token), self.admin_hash)

    def save(self) -> None:
        _write_private(self.path, json.dumps({
            "token_key": _b64(self.token_key),
            "ip_key": _b64(self.ip_key),
            "admin_hash": self.admin_hash,
        }, indent=2))

    def reset_admin(self) -> str:
        tok = new_admin_token()
        self.admin_hash = hash_admin(tok)
        self.save()
        _write_private(self.path.parent / "ADMIN_TOKEN.txt", tok + "\n")
        return tok


def _unb64(s: str) -> bytes:
    return base64.urlsafe_b64decode(s + "=" * (-len(s) % 4))


def load_or_create(data_dir: Path) -> Tuple[Secrets, Optional[str]]:
    """Renvoie (secrets, nouveau_jeton_admin_ou_None)."""
    path = Path(data_dir) / "secrets.json"
    if path.exists():
        d = json.loads(path.read_text())
        s = Secrets(_unb64(d["token_key"]), _unb64(d["ip_key"]), d["admin_hash"], path)
        if (path.stat().st_mode & 0o077) != 0:
            os.chmod(path, 0o600)
        return s, None
    s = Secrets(secrets.token_bytes(32), secrets.token_bytes(32), "", path)
    tok = s.reset_admin()
    return s, tok
