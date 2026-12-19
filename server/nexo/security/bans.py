"""Bannissements (appareil, compte ou adresse IP), avertissements et chat de ban.

Réponse envoyée au site quand quelqu'un est banni (format attendu par index.html) :
    403 {banned: true, message, ends_at, server_now, chat: {user: [...], admin: [...]}}
"""
from __future__ import annotations

import secrets
import threading
from typing import Dict, List, Optional, Tuple

from ..clock import now_ms
from ..db import DB

PERMANENT_MS = 100 * 365 * 24 * 3600 * 1000      # "permanent" = 100 ans (le site affiche "Permanent")
TARGETS = ("identity", "account", "ip")


class Bans:
    def __init__(self, db: DB):
        self.db = db
        self._lock = threading.Lock()
        self._active: Dict[Tuple[str, str], dict] = {}
        self.reload()

    def reload(self) -> None:
        rows = self.db.all("SELECT * FROM bans WHERE lifted_at IS NULL AND ends_at > ?", (now_ms(),))
        with self._lock:
            self._active = {}
            for r in rows:
                k = (r["target_type"], r["target"])
                if k not in self._active or self._active[k]["ends_at"] < r["ends_at"]:
                    self._active[k] = r

    def find(self, identity: Optional[str], account_id: Optional[int], ip_tag: Optional[str]) -> Optional[dict]:
        now = now_ms()
        best = None
        with self._lock:
            for k in (("identity", identity), ("account", str(account_id) if account_id else None), ("ip", ip_tag)):
                if not k[1]:
                    continue
                b = self._active.get(k)
                if b and b["ends_at"] > now and (best is None or b["ends_at"] > best["ends_at"]):
                    best = b
        return best

    @staticmethod
    def new_group() -> str:
        return secrets.token_hex(6)

    def create(self, target_type: str, target: str, seconds: Optional[float], message: str, source: str,
               pseudo: Optional[str] = None, group: Optional[str] = None) -> int:
        """Un même bannissement peut viser plusieurs cibles (compte + appareil + réseau) :
        elles partagent le même groupe, et lever le ban les lève toutes."""
        if target_type not in TARGETS:
            raise ValueError("cible de ban inconnue")
        now = now_ms()
        ends = now + (PERMANENT_MS if seconds is None else int(seconds * 1000))
        bid = self.db.insert(
            "INSERT INTO bans(created_at, ends_at, target_type, target, message, source, pseudo, grp) "
            "VALUES(?,?,?,?,?,?,?,?)",
            (now, ends, target_type, target, message, source, pseudo, group or self.new_group()))
        self.reload()
        return bid

    def lift(self, ban_id: int) -> Optional[dict]:
        row = self.db.one("SELECT * FROM bans WHERE id=?", (ban_id,))
        if not row:
            return None
        if row.get("grp"):
            self.db.execute("UPDATE bans SET lifted_at=? WHERE grp=? AND lifted_at IS NULL", (now_ms(), row["grp"]))
        else:
            self.db.execute("UPDATE bans SET lifted_at=? WHERE id=?", (now_ms(), ban_id))
        self.reload()
        return row

    def list(self, active_only: bool = True, limit: int = 200) -> List[dict]:
        """Un élément par bannissement (les cibles d'un même groupe sont réunies)."""
        if active_only:
            rows = self.db.all("SELECT * FROM bans WHERE lifted_at IS NULL AND ends_at > ? ORDER BY id DESC LIMIT ?",
                               (now_ms(), limit * 3))
        else:
            rows = self.db.all("SELECT * FROM bans ORDER BY id DESC LIMIT ?", (limit * 3,))
        groups: Dict[str, dict] = {}
        out: List[dict] = []
        for r in rows:
            key = r.get("grp") or f"id{r['id']}"
            g = groups.get(key)
            if g is None:
                g = dict(r)
                g["targets"] = []
                g["ids"] = []
                groups[key] = g
                out.append(g)
            g["ids"].append(r["id"])
            g["targets"].append(r["target_type"])
            g["id"] = min(g["ids"])
        return out[:limit]

    # --- chat de ban (2 messages max par bannissement côté utilisateur) ---
    def chat(self, identity: str, ban: Optional[dict]) -> dict:
        """Messages échangés depuis le début du bannissement en cours."""
        since = ban["created_at"] if ban else 0
        rows = self.db.all("SELECT ts, sender, text FROM modchat WHERE identity=? AND ts>=? ORDER BY id",
                           (identity, since))
        return {"user": [{"t": r["text"], "ts": r["ts"]} for r in rows if r["sender"] == "user"],
                "admin": [{"t": r["text"], "ts": r["ts"]} for r in rows if r["sender"] == "admin"]}

    def payload(self, ban: dict, identity: str) -> dict:
        return {"banned": True, "error": "banned", "message": ban.get("message") or "Décision interne",
                "ends_at": ban["ends_at"], "server_now": now_ms(), "chat": self.chat(identity, ban)}

    # --- avertissements ---
    def warn(self, identity: str, text: str) -> int:
        return self.db.insert("INSERT INTO warnings(ts, identity, text) VALUES(?,?,?)", (now_ms(), identity, text))

    def pop_warnings(self, identity: str) -> List[str]:
        rows = self.db.all("SELECT id, text FROM warnings WHERE identity=? AND delivered_at IS NULL ORDER BY id LIMIT 5",
                           (identity,))
        if rows:
            self.db.execute("UPDATE warnings SET delivered_at=? WHERE id IN (%s)" % ",".join("?" * len(rows)),
                            [now_ms()] + [r["id"] for r in rows])
        return [r["text"] for r in rows]
