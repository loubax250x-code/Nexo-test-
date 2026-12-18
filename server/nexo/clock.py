"""Heure en direct (Europe/Paris) et dates en français, pour les prompts et les statistiques."""
from __future__ import annotations

import time
from datetime import datetime
from zoneinfo import ZoneInfo

JOURS = ["lundi", "mardi", "mercredi", "jeudi", "vendredi", "samedi", "dimanche"]
MOIS = ["janvier", "février", "mars", "avril", "mai", "juin", "juillet", "août",
        "septembre", "octobre", "novembre", "décembre"]

_TZ = ZoneInfo("Europe/Paris")


def set_timezone(name: str) -> None:
    global _TZ
    _TZ = ZoneInfo(name)


def tz() -> ZoneInfo:
    return _TZ


def now_ms() -> int:
    return int(time.time() * 1000)


def local_now() -> datetime:
    return datetime.now(_TZ)


def local_dt(ts_ms: int) -> datetime:
    return datetime.fromtimestamp(ts_ms / 1000, _TZ)


def fr_date(dt: datetime | None = None) -> str:
    dt = dt or local_now()
    jour = "1er" if dt.day == 1 else str(dt.day)
    return f"{JOURS[dt.weekday()]} {jour} {MOIS[dt.month - 1]} {dt.year}"


def fr_time(dt: datetime | None = None) -> str:
    dt = dt or local_now()
    return f"{dt.hour} h {dt.minute:02d}"


def fr_datetime(dt: datetime | None = None) -> str:
    dt = dt or local_now()
    return f"{fr_date(dt)}, {fr_time(dt)}"


def day_key(ts_ms: int | None = None) -> str:
    return local_dt(ts_ms if ts_ms is not None else now_ms()).strftime("%Y-%m-%d")


def month_key(ts_ms: int | None = None) -> str:
    return local_dt(ts_ms if ts_ms is not None else now_ms()).strftime("%Y-%m")


def fr_duration(seconds: float) -> str:
    s = int(max(0, seconds))
    if s >= 315_000_000:
        return "définitivement"
    d, s = divmod(s, 86400)
    h, s = divmod(s, 3600)
    m, s = divmod(s, 60)
    parts = []
    if d:
        parts.append(f"{d} j")
    if h:
        parts.append(f"{h} h")
    if m:
        parts.append(f"{m} min")
    if s and not d:
        parts.append(f"{s} s")
    return " ".join(parts) or "0 s"
