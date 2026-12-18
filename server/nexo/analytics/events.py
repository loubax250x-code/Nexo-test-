"""Journal d'événements : tout ce qui se passe sur NEXO, envoyé au site Analytique.

Création / suppression de compte, signalements, bans, chat de ban, vues des
annonces, anti-spam, disjoncteur, modèles chargés… Chaque événement a un texte
en français prêt à afficher, par exemple :  « noah a vu l'annonce « ZÉPHYR 2 » ».
"""
from __future__ import annotations

import json
import logging
import queue
import threading
from typing import Iterable, List, Optional

import httpx

from ..clock import now_ms
from ..db import DB

log = logging.getLogger("nexo.events")


class Notifier:
    """Notification push optionnelle vers le téléphone (ntfy). Désactivée si aucune URL."""

    def __init__(self, url: str, types: Iterable[str]):
        self.url = url.strip()
        self.types = set(types)
        self.q: "queue.Queue[tuple[str, str]]" = queue.Queue(maxsize=200)
        if self.url:
            threading.Thread(target=self._run, daemon=True, name="nexo-notify").start()

    def push(self, etype: str, text: str) -> None:
        if self.url and etype in self.types:
            try:
                self.q.put_nowait((etype, text))
            except queue.Full:
                pass

    def _run(self) -> None:
        with httpx.Client(timeout=10) as c:
            while True:
                etype, text = self.q.get()
                try:
                    c.post(self.url, content=text.encode("utf-8"),
                           headers={"Title": f"NEXO - {etype}", "Tags": "robot"})
                except Exception as e:  # noqa: BLE001
                    log.debug("notification impossible : %s", e)


class Events:
    def __init__(self, db: DB, notifier: Optional[Notifier] = None):
        self.db = db
        self.notifier = notifier

    def emit(self, etype: str, text: str, pseudo: Optional[str] = None, identity: Optional[str] = None,
             account_id: Optional[int] = None, data: Optional[dict] = None) -> int:
        eid = self.db.insert(
            "INSERT INTO events(ts, type, text, pseudo, identity, account_id, data) VALUES(?,?,?,?,?,?,?)",
            (now_ms(), etype, text[:1000], pseudo, identity, account_id,
             json.dumps(data, ensure_ascii=False)[:4000] if data else None))
        if self.notifier:
            self.notifier.push(etype, text)
        log.info("[%s] %s", etype, text)
        return eid

    def list(self, after_id: int = 0, limit: int = 100, types: Optional[List[str]] = None,
             before_id: Optional[int] = None) -> List[dict]:
        limit = max(1, min(500, limit))
        q = "SELECT id, ts, type, text, pseudo, account_id, data FROM events WHERE id > ?"
        params: list = [after_id]
        if before_id:
            q += " AND id < ?"
            params.append(before_id)
        if types:
            q += " AND type IN (%s)" % ",".join("?" * len(types))
            params += types
        q += " ORDER BY id DESC LIMIT ?"
        params.append(limit)
        rows = self.db.all(q, params)
        for r in rows:
            r["data"] = json.loads(r["data"]) if r["data"] else None
        return rows
