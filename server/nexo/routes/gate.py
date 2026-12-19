"""Contrôle d'accès de chaque route : identité, bannissement, anti-spam."""
from __future__ import annotations

import time
from dataclasses import dataclass
from typing import Optional

from fastapi import Request

from ..clock import now_ms


class Reject(Exception):
    def __init__(self, status: int, body: dict, retry_after: Optional[float] = None):
        self.status, self.body, self.retry_after = status, body, retry_after


@dataclass
class Client:
    ip: str
    ip_tag: str
    subnet: str
    identity: Optional[str]
    account: Optional[dict]

    @property
    def account_id(self) -> Optional[int]:
        return self.account["id"] if self.account else None

    @property
    def pseudo(self) -> str:
        return self.account["username"] if self.account else ""

    def display(self, fallback: str = "") -> str:
        if self.account:
            return self.account["username"]
        if fallback:
            return f"{fallback} (sans compte)"
        return f"Anonyme ({(self.identity or self.ip_tag)[:6]})"


_seen_cache: dict = {}


def resolve(nexo, request: Request) -> Client:
    ip = request.scope.get("state", {}).get("ip") or (request.client.host if request.client else "0.0.0.0")
    ident = nexo.identity.verify(request.headers.get("x-nexo-token"))
    ip_tag = nexo.identity.ip_tag(ip)
    account = None
    if ident:
        now = now_ms()
        last = _seen_cache.get(ident, 0)
        if now - last > 60_000:          # au plus une écriture par minute et par appareil
            _seen_cache[ident] = now
            if len(_seen_cache) > 100_000:
                _seen_cache.clear()
            nexo.db.execute(
                "INSERT INTO identities(id, created_at, ip_tag, last_seen, last_ip_tag) VALUES(?,?,?,?,?) "
                "ON CONFLICT(id) DO UPDATE SET last_seen=excluded.last_seen, last_ip_tag=excluded.last_ip_tag",
                (ident, now, ip_tag, now, ip_tag))
        account = nexo.accounts_by_identity(ident)
    return Client(ip=ip, ip_tag=ip_tag, subnet=nexo.identity.subnet_tag(ip), identity=ident, account=account)


def _limit(nexo, client: Client, items, why: str) -> None:
    ok, wait, _key = nexo.limiter.check(items)
    if not ok:
        nexo.note_block(client.ip_tag, client.identity, why, client)
        raise Reject(429, {"error": "rate_limit", "retry_after": round(wait),
                           "message": "Trop de messages d'un coup. Patiente quelques secondes puis réessaie."}, wait)


def check_ban(nexo, client: Client) -> None:
    ban = nexo.bans.find(client.identity, client.account_id, client.ip_tag)
    if ban:
        raise Reject(403, nexo.bans.payload(ban, client.identity or ""))


def gate(nexo, request: Request, kind: str, allow_banned: bool = False) -> Client:
    """kind : heavy (message à une IA) | action (compte, signalement…) | light (lecture) | resume.
    allow_banned : une personne bannie peut quand même supprimer son compte (ses données lui appartiennent) ;
    le ban de l'appareil et du réseau reste actif."""
    c = resolve(nexo, request)
    L = nexo.settings.limits
    if kind == "light":
        _limit(nexo, c, [("light:" + c.ip_tag, L.light_per_ip)], "light")
        return c
    if not c.identity:
        raise Reject(401, {"error": "identity", "message": "Identité de l'appareil manquante. Recharge la page."})
    if not allow_banned:
        check_ban(nexo, c)
    if kind == "resume":
        _limit(nexo, c, [("resume:" + c.identity, L.light_per_ip)], "resume")
        return c
    if kind == "action":
        _limit(nexo, c, [("act:" + c.identity, L.actions_per_client),
                         ("acti:" + c.ip_tag, type(L.actions_per_client)(requests=L.actions_per_client.requests * 3,
                                                                          window_s=L.actions_per_client.window_s))], "action")
        return c
    # heavy
    _limit(nexo, c, [("cli:" + c.identity, L.per_client), ("ip:" + c.ip_tag, L.per_ip),
                     ("net:" + c.subnet, L.per_subnet)], "heavy")
    if nexo.breaker.record():
        nexo.events.emit("breaker", f"Disjoncteur : plus de {L.breaker.requests} requêtes en "
                                    f"{int(L.breaker.window_s)} s, serveur en pause {int(L.breaker_cooldown_s)} s",
                         data={"limit": L.breaker.requests})
        raise Reject(503, {"error": "overload", "retry_after": round(L.breaker_cooldown_s),
                           "message": "Trop de demandes en même temps sur NEXO. Réessaie dans quelques secondes."},
                     L.breaker_cooldown_s)
    return c


def monotonic() -> float:
    return time.monotonic()
