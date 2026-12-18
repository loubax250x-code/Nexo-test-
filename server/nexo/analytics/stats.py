"""Statistiques pour le site Analytique : requêtes par jour/mois, RAM partagée, températures…"""
from __future__ import annotations

import asyncio
import json
import time
from datetime import timedelta
from typing import Optional

from ..clock import day_key, local_dt, local_now, month_key, now_ms
from ..models import memory
from ..models.registry import MODELS


class Sampler:
    """Relève la RAM, le CPU, le GPU et les températures toutes les quelques secondes."""

    def __init__(self, nexo):
        self.nexo = nexo
        self.last: dict = {}
        self._task: Optional[asyncio.Task] = None
        self._n = 0

    def start(self) -> None:
        memory.cpu_percent()
        self._task = asyncio.create_task(self._run(), name="nexo-sampler")

    def stop(self) -> None:
        if self._task:
            self._task.cancel()

    def sample(self) -> dict:
        m = memory.meminfo()
        mgr = self.nexo.manager
        temps = memory.temperatures()
        s = {
            "ts": now_ms(),
            "mem_total": m.get("MemTotal", 0),
            "mem_used": m.get("MemTotal", 0) - m.get("MemAvailable", 0),
            "ai_used": mgr.last_ai_mb if mgr else 0,
            "ai_budget": self.nexo.settings.memory.ai_budget_mb,
            "swap_used": m.get("SwapTotal", 0) - m.get("SwapFree", 0),
            "cpu": memory.cpu_percent(),
            "gpu": memory.gpu_load(),
            "temp_cpu": temps.get("cpu"),
            "temp_gpu": temps.get("gpu"),
            "loaded": [k for k, w in (mgr.workers.items() if mgr else []) if w.alive()],
            "jetson": memory.IS_JETSON,
        }
        return s

    async def _run(self) -> None:
        interval = max(2.0, self.nexo.settings.memory.sample_interval_s)
        while True:
            try:
                s = self.sample()
                self.last = s
                self._n += 1
                if self._n % max(1, int(15 / interval)) == 0:     # en base : un point toutes les ~15 s
                    self.nexo.db.execute(
                        "INSERT OR REPLACE INTO samples(ts, mem_total, mem_used, ai_used, swap_used, cpu, gpu, temp_cpu, temp_gpu, loaded) "
                        "VALUES(?,?,?,?,?,?,?,?,?,?)",
                        (s["ts"], s["mem_total"], s["mem_used"], s["ai_used"], s["swap_used"], s["cpu"], s["gpu"],
                         s["temp_cpu"], s["temp_gpu"], json.dumps(s["loaded"])))
                if self._n % 2000 == 1:
                    keep = self.nexo.settings.memory.history_keep_days * 86400 * 1000
                    self.nexo.db.execute("DELETE FROM samples WHERE ts < ?", (now_ms() - keep,))
            except Exception:  # noqa: BLE001
                pass
            await asyncio.sleep(interval)


def record_request(db, model: str, effort: str, endpoint: str, identity: Optional[str], account_id: Optional[int],
                   status: str, ms: int, tokens: int = 0) -> None:
    ts = now_ms()
    db.execute("INSERT INTO requests(ts, day, month, model, effort, endpoint, identity, account_id, status, ms, tokens) "
               "VALUES(?,?,?,?,?,?,?,?,?,?,?)",
               (ts, day_key(ts), month_key(ts), model, effort, endpoint, identity, account_id, status, ms, tokens))
    if account_id and status == "ok":
        db.execute("UPDATE accounts SET messages = messages + 1, last_seen=? WHERE id=?", (ts, account_id))


def overview(nexo) -> dict:
    db = nexo.db
    today, month = day_key(), month_key()
    s = nexo.sampler.last if nexo.sampler else {}
    return {
        "version": __import__("nexo").__version__,
        "uptime_s": int(time.time() - nexo.started_at),
        "now": now_ms(),
        "maintenance": nexo.maintenance,
        "breaker": {"remaining_s": round(nexo.breaker.remaining(), 1), "reason": nexo.breaker.reason,
                    "load": nexo.breaker.load(), "limit": nexo.settings.limits.breaker.requests},
        "requests": {
            "today": db.scalar("SELECT COUNT(*) FROM requests WHERE day=?", (today,), 0),
            "month": db.scalar("SELECT COUNT(*) FROM requests WHERE month=?", (month,), 0),
            "total": db.scalar("SELECT COUNT(*) FROM requests", (), 0),
            "errors_today": db.scalar("SELECT COUNT(*) FROM requests WHERE day=? AND status!='ok'", (today,), 0),
        },
        "accounts": {
            "total": db.scalar("SELECT COUNT(*) FROM accounts", (), 0),
            "today": db.scalar("SELECT COUNT(*) FROM accounts WHERE created_at >= ?", (_day_start_ms(),), 0),
            "active_today": db.scalar("SELECT COUNT(DISTINCT identity) FROM requests WHERE day=?", (today,), 0),
            "devices": db.scalar("SELECT COUNT(*) FROM identities", (), 0),
        },
        "reports_open": db.scalar("SELECT COUNT(*) FROM reports WHERE status='open'", (), 0),
        "bans_active": len(nexo.bans.list(True)),
        "likes": db.scalar("SELECT COUNT(*) FROM likes", (), 0),
        "system": s,
        "models": nexo.manager.status() if nexo.manager else {},
        "blocks": dict(nexo.blocks),
    }


def _day_start_ms() -> int:
    d = local_now().replace(hour=0, minute=0, second=0, microsecond=0)
    return int(d.timestamp() * 1000)


def requests_stats(nexo, days: int = 30, months: int = 12) -> dict:
    db = nexo.db
    since = now_ms() - days * 86400 * 1000
    per_day = db.all("SELECT day, model, COUNT(*) AS n FROM requests WHERE ts >= ? GROUP BY day, model ORDER BY day", (since,))
    start = local_now() - timedelta(days=days - 1)
    day_list = [(start + timedelta(days=i)).strftime("%Y-%m-%d") for i in range(days)]
    now = local_now()
    month_list = []
    y, m = now.year, now.month
    for _ in range(months):
        month_list.append(f"{y:04d}-{m:02d}")
        m -= 1
        if m == 0:
            y, m = y - 1, 12
    month_list.reverse()
    per_month = db.all("SELECT month, model, COUNT(*) AS n FROM requests WHERE month >= ? GROUP BY month, model",
                       (month_list[0],))

    def table(rows, keys, col):
        out = {k: {mk: 0 for mk in keys} for k in MODELS}
        for r in rows:
            if r["model"] in out and r[col] in out[r["model"]]:
                out[r["model"]][r[col]] = r["n"]
        return {k: [v[x] for x in keys] for k, v in out.items()}

    by_effort = db.all("SELECT model, effort, COUNT(*) AS n, AVG(ms) AS ms FROM requests WHERE ts >= ? AND status='ok' "
                       "GROUP BY model, effort", (since,))
    status = db.all("SELECT status, COUNT(*) AS n FROM requests WHERE ts >= ? GROUP BY status", (since,))
    hours_count = [0] * 24
    for r in db.all("SELECT ts FROM requests WHERE ts >= ?", (since,)):
        hours_count[local_dt(r["ts"]).hour] += 1
    acc_day = db.all("SELECT created_at FROM accounts WHERE created_at >= ?", (since,))
    acc_counts = {d: 0 for d in day_list}
    for r in acc_day:
        k = day_key(r["created_at"])
        if k in acc_counts:
            acc_counts[k] += 1
    return {
        "days": day_list, "per_day": table(per_day, day_list, "day"),
        "months": month_list, "per_month": table(per_month, month_list, "month"),
        "by_effort": by_effort, "status": status,
        "hours": hours_count,
        "accounts_per_day": [acc_counts[d] for d in day_list],
    }


def system_series(nexo, minutes: int = 60, points: int = 240) -> dict:
    minutes = max(5, min(minutes, 60 * 24 * 30))
    since = now_ms() - minutes * 60 * 1000
    rows = nexo.db.all("SELECT ts, mem_total, mem_used, ai_used, swap_used, cpu, gpu, temp_cpu, temp_gpu FROM samples "
                       "WHERE ts >= ? ORDER BY ts", (since,))
    if len(rows) > points:          # moyenne par paquets pour garder des graphiques légers
        size = len(rows) / points
        out = []
        for i in range(points):
            chunk = rows[int(i * size): int((i + 1) * size)] or [rows[min(len(rows) - 1, int(i * size))]]
            agg = {"ts": chunk[-1]["ts"]}
            for k in ("mem_total", "mem_used", "ai_used", "swap_used", "cpu", "gpu", "temp_cpu", "temp_gpu"):
                vals = [c[k] for c in chunk if c[k] is not None]
                agg[k] = round(sum(vals) / len(vals), 1) if vals else None
            out.append(agg)
        rows = out
    return {"minutes": minutes, "budget_mb": nexo.settings.memory.ai_budget_mb, "rows": rows}
