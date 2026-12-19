"""API d'administration, utilisée par le site Analytique (sur ton téléphone).

Protection :
- jeton administrateur obligatoire (en-tête Authorization: Bearer nxa_…), comparé en temps constant
- 5 essais ratés depuis une même adresse -> blocage 15 min + alerte dans les événements
- CORS : seul le site Analytique (admin_origins) peut appeler ces routes depuis un navigateur
- AUCUN mot de passe n'est jamais renvoyé (ils sont stockés chiffrés avec scrypt, irréversible)
"""
from __future__ import annotations

import re
import secrets
import time
from typing import List, Optional

from fastapi import APIRouter, Request
from pydantic import BaseModel, ConfigDict

from ..analytics import stats
from ..clock import fr_duration, now_ms
from ..models.manager import ModelUnavailable
from ..models.registry import MODELS
from ..reasoning import prompts
from ..security.sanitize import clean_text, https_url
from ..settings import Window
from .gate import Reject

router = APIRouter(prefix="/admin/api")


class _Body(BaseModel):
    model_config = ConfigDict(extra="ignore")


def auth(request: Request):
    nexo = request.app.state.nexo
    ip = request.scope.get("state", {}).get("ip", "0.0.0.0")
    tag = nexo.identity.ip_tag(ip)
    L = nexo.settings.limits
    if nexo.limiter.count("adminfail:" + tag, L.admin_lock_s) >= L.admin_fail_before_lock:
        raise Reject(429, {"error": "locked", "message": "Trop d'essais. Réessaie dans 15 minutes."}, L.admin_lock_s)
    ok, wait, _ = nexo.limiter.check([("admin:" + tag, Window(requests=300, window_s=60))])
    if not ok:
        raise Reject(429, {"error": "rate_limit"}, wait)
    h = request.headers.get("authorization", "")
    token = h[7:].strip() if h.lower().startswith("bearer ") else ""
    if not nexo.secrets.check_admin(token):
        nexo.limiter.check([("adminfail:" + tag, Window(requests=10 ** 6, window_s=L.admin_lock_s))])
        nexo.blocks["admin"] = nexo.blocks.get("admin", 0) + 1
        n = nexo.limiter.count("adminfail:" + tag, L.admin_lock_s)
        nexo.events.emit("admin_login_failed", f"Jeton admin refusé ({n}/{L.admin_fail_before_lock}) depuis le réseau {tag[:6]}",
                         data={"ip_tag": tag})
        time.sleep(0.3)      # ralentit les essais en série
        raise Reject(401, {"error": "unauthorized"})
    return nexo


# ============================================================ tableau de bord
@router.get("/overview")
def overview(request: Request):
    nexo = auth(request)
    return stats.overview(nexo)


@router.get("/stats")
def get_stats(request: Request, days: int = 30, months: int = 12):
    nexo = auth(request)
    return stats.requests_stats(nexo, max(7, min(days, 90)), max(3, min(months, 24)))


@router.get("/system")
def get_system(request: Request, minutes: int = 60):
    nexo = auth(request)
    return stats.system_series(nexo, minutes)


@router.get("/events")
def get_events(request: Request, after_id: int = 0, before_id: int = 0, limit: int = 100, types: str = ""):
    nexo = auth(request)
    tl = [t for t in re.split(r"[,\s]+", types) if re.fullmatch(r"\w{1,40}", t)][:20] if types else None
    return {"events": nexo.events.list(after_id, limit, tl, before_id or None)}


# ============================================================ comptes
@router.get("/accounts")
def accounts(request: Request, q: str = "", offset: int = 0, limit: int = 50, sort: str = "recent"):
    nexo = auth(request)
    limit = max(1, min(200, limit))
    order = {"recent": "created_at DESC", "active": "last_seen DESC", "messages": "messages DESC",
             "name": "username COLLATE NOCASE"}.get(sort, "created_at DESC")
    where, params = "", []
    if q:
        where = "WHERE username LIKE ? ESCAPE '\\'"
        params.append("%" + clean_text(q, 40, False).replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_") + "%")
    rows = nexo.db.all(f"SELECT id, username, created_at, last_seen, messages, identity, ip_tag, "
                       f"(avatar IS NOT NULL) AS has_avatar FROM accounts {where} ORDER BY {order} LIMIT ? OFFSET ?",
                       params + [limit, max(0, offset)])
    total = nexo.db.scalar(f"SELECT COUNT(*) FROM accounts {where}", params, 0)
    for r in rows:
        b = nexo.bans.find(r["identity"], r["id"], None)
        r["banned_until"] = b["ends_at"] if b else None
        r["device"] = (r.pop("identity") or "")[:6]
        r["network"] = (r.pop("ip_tag") or "")[:6]
    return {"total": total, "accounts": rows}


@router.get("/accounts/{aid}")
def account_detail(request: Request, aid: int):
    nexo = auth(request)
    a = nexo.db.one("SELECT id, username, avatar, created_at, client_created_at, updated_at, last_seen, messages, "
                    "user_info, identity, ip_tag, (pass_hash IS NOT NULL) AS has_password FROM accounts WHERE id=?", (aid,))
    if not a:
        raise Reject(404, {"error": "introuvable"})
    ident = a.pop("identity")
    a["device"] = (ident or "")[:6]
    a["network"] = (a.pop("ip_tag") or "")[:6]
    a["requests"] = nexo.db.all("SELECT model, COUNT(*) AS n FROM requests WHERE account_id=? GROUP BY model", (aid,))
    a["reports"] = nexo.db.all("SELECT id, ts, message, status FROM reports WHERE account_id=? ORDER BY id DESC LIMIT 20", (aid,))
    a["bans"] = nexo.db.all("SELECT id, created_at, ends_at, message, source, lifted_at, target_type FROM bans "
                            "WHERE (target_type='account' AND target=?) OR (target_type='identity' AND target=?) "
                            "ORDER BY id DESC LIMIT 20", (str(aid), ident or "-"))
    a["views"] = nexo.db.all("SELECT v.annonce_id, a.title, v.ts FROM annonce_views v LEFT JOIN annonces a ON a.id=v.annonce_id "
                             "WHERE v.identity=? ORDER BY v.ts DESC LIMIT 20", (ident or "-",))
    a["events"] = nexo.db.all("SELECT id, ts, type, text FROM events WHERE account_id=? ORDER BY id DESC LIMIT 30", (aid,))
    a["devices_on_network"] = nexo.db.scalar("SELECT COUNT(*) FROM identities WHERE last_ip_tag=(SELECT last_ip_tag FROM identities WHERE id=?)",
                                             (ident or "-",), 0)
    return a


class WarnBody(_Body):
    message: str


@router.post("/accounts/{aid}/warn")
def account_warn(request: Request, aid: int, body: WarnBody):
    nexo = auth(request)
    a = nexo.db.one("SELECT identity, username FROM accounts WHERE id=?", (aid,))
    if not a or not a["identity"]:
        raise Reject(404, {"error": "introuvable"})
    text = clean_text(body.message, 300)
    if not text:
        raise Reject(400, {"error": "message vide"})
    nexo.bans.warn(a["identity"], text)
    nexo.events.emit("warning", f"Avertissement envoyé à {a['username']} : « {text} »", pseudo=a["username"], account_id=aid)
    return {"ok": True}


@router.post("/accounts/{aid}/delete")
def account_delete(request: Request, aid: int):
    nexo = auth(request)
    a = nexo.db.one("SELECT identity, username FROM accounts WHERE id=?", (aid,))
    if not a:
        raise Reject(404, {"error": "introuvable"})
    nexo.db.execute("DELETE FROM accounts WHERE id=?", (aid,))
    nexo.forget_account(a["identity"])
    nexo.events.emit("account_deleted", f"Compte {a['username']} supprimé par l'administrateur", pseudo=a["username"],
                     account_id=aid)
    return {"ok": True}


# ============================================================ signalements
@router.get("/reports")
def reports(request: Request, status: str = "open", limit: int = 100):
    nexo = auth(request)
    limit = max(1, min(500, limit))
    if status == "all":
        rows = nexo.db.all("SELECT * FROM reports ORDER BY id DESC LIMIT ?", (limit,))
    else:
        rows = nexo.db.all("SELECT * FROM reports WHERE status='open' ORDER BY id DESC LIMIT ?", (limit,))
    for r in rows:
        r.pop("identity", None)
    return {"reports": rows}


@router.post("/reports/{rid}/resolve")
def report_resolve(request: Request, rid: int):
    nexo = auth(request)
    nexo.db.execute("UPDATE reports SET status='resolved' WHERE id=?", (rid,))
    return {"ok": True}


# ============================================================ bannissements
class BanBody(_Body):
    account_id: Optional[int] = None
    report_id: Optional[int] = None       # bannir l'auteur d'un signalement (même sans compte)
    minutes: Optional[float] = None        # None = permanent
    message: str = ""
    scope: List[str] = ["account", "identity"]   # account | identity | ip


@router.get("/bans")
def bans(request: Request, all: int = 0):
    nexo = auth(request)
    rows = nexo.bans.list(active_only=not all)
    for r in rows:
        r["target"] = r["target"] if r["target_type"] == "account" else r["target"][:6]
        r.pop("grp", None)
    return {"bans": rows}


@router.post("/bans")
def ban_create(request: Request, body: BanBody):
    nexo = auth(request)
    if body.report_id:
        rep = nexo.db.one("SELECT identity, account_id, pseudo FROM reports WHERE id=?", (body.report_id,))
        if not rep or not rep["identity"]:
            raise Reject(404, {"error": "signalement introuvable"})
        a = (nexo.db.one("SELECT id, identity, username FROM accounts WHERE id=?", (rep["account_id"],))
             if rep["account_id"] else None) or {"id": None, "identity": rep["identity"], "username": rep["pseudo"]}
    else:
        a = nexo.db.one("SELECT id, identity, username FROM accounts WHERE id=?", (body.account_id or 0,))
    if not a:
        raise Reject(404, {"error": "compte introuvable"})
    secs = None if body.minutes is None or body.minutes <= 0 else min(body.minutes, 60 * 24 * 3650) * 60
    msg = clean_text(body.message, 300) or "Décision interne"
    grp = nexo.bans.new_group()
    ids = []
    if "account" in body.scope and a["id"]:
        ids.append(nexo.bans.create("account", str(a["id"]), secs, msg, "admin", a["username"], grp))
    if "identity" in body.scope and a["identity"]:
        ids.append(nexo.bans.create("identity", a["identity"], secs, msg, "admin", a["username"], grp))
    if "ip" in body.scope and a["identity"]:
        tag = nexo.db.scalar("SELECT last_ip_tag FROM identities WHERE id=?", (a["identity"],))
        if tag:
            ids.append(nexo.bans.create("ip", tag, secs, msg, "admin", a["username"], grp))
    if not ids:
        raise Reject(400, {"error": "aucune cible"})
    dur = "définitivement" if secs is None else fr_duration(secs)
    nexo.events.emit("ban", f"{a['username']} banni {dur} : {msg}", pseudo=a["username"], account_id=a["id"],
                     data={"bans": ids})
    return {"ok": True, "ids": ids}


@router.post("/bans/{bid}/lift")
def ban_lift(request: Request, bid: int):
    nexo = auth(request)
    row = nexo.bans.lift(bid)
    if not row:
        raise Reject(404, {"error": "introuvable"})
    nexo.events.emit("unban", f"Bannissement levé : {row.get('pseudo') or row['target_type']}", pseudo=row.get("pseudo"))
    return {"ok": True}


# ============================================================ chat de ban
@router.get("/banchats")
def banchats(request: Request):
    nexo = auth(request)
    rows = nexo.db.all("SELECT identity, MAX(ts) AS last_ts, COUNT(*) AS n, "
                       "SUM(CASE WHEN sender='user' THEN 1 ELSE 0 END) AS from_user FROM modchat GROUP BY identity "
                       "ORDER BY last_ts DESC LIMIT 100")
    out = []
    for r in rows:
        acc = nexo.db.one("SELECT id, username FROM accounts WHERE identity=?", (r["identity"],))
        last = nexo.db.one("SELECT sender, text FROM modchat WHERE identity=? ORDER BY id DESC LIMIT 1", (r["identity"],))
        ban = nexo.bans.find(r["identity"], acc["id"] if acc else None, None)
        out.append({"key": r["identity"], "pseudo": acc["username"] if acc else f"Appareil {r['identity'][:6]}",
                    "account_id": acc["id"] if acc else None, "last_ts": r["last_ts"], "count": r["n"],
                    "last": last, "banned_until": ban["ends_at"] if ban else None,
                    "ban_message": ban["message"] if ban else None})
    return {"chats": out}


def _chat_key(nexo, key: str) -> str:
    if not re.fullmatch(r"[A-Za-z0-9_-]{22}", key):
        raise Reject(400, {"error": "clé invalide"})
    return key


@router.get("/banchats/{key}")
def banchat(request: Request, key: str):
    nexo = auth(request)
    key = _chat_key(nexo, key)
    rows = nexo.db.all("SELECT ts, sender, text, ban_id FROM modchat WHERE identity=? ORDER BY id", (key,))
    return {"messages": rows}


class ReplyBody(_Body):
    message: str


@router.post("/banchats/{key}")
def banchat_reply(request: Request, key: str, body: ReplyBody):
    nexo = auth(request)
    key = _chat_key(nexo, key)
    text = clean_text(body.message, 500)
    if not text:
        raise Reject(400, {"error": "message vide"})
    acc = nexo.db.one("SELECT id FROM accounts WHERE identity=?", (key,))
    ban = nexo.bans.find(key, acc["id"] if acc else None, None)
    ban_id = ban["id"] if ban else nexo.db.scalar("SELECT ban_id FROM modchat WHERE identity=? ORDER BY id DESC LIMIT 1", (key,))
    nexo.db.execute("INSERT INTO modchat(ts, identity, ban_id, sender, text) VALUES(?,?,?,?,?)",
                    (now_ms(), key, ban_id, "admin", text))
    return {"ok": True}


# ============================================================ annonces (nouveautés)
class AnnonceBody(_Body):
    title: str
    text: str = ""
    image: str = ""
    active: bool = True


@router.get("/annonces")
def annonces(request: Request):
    nexo = auth(request)
    rows = nexo.db.all("SELECT a.*, (SELECT COUNT(*) FROM annonce_views v WHERE v.annonce_id=a.id) AS views "
                       "FROM annonces a ORDER BY created_at DESC LIMIT 50")
    return {"annonces": rows}


@router.post("/annonces")
def annonce_create(request: Request, body: AnnonceBody):
    nexo = auth(request)
    title = clean_text(body.title, 120, False)
    if not title:
        raise Reject(400, {"error": "titre vide"})
    aid = "a" + secrets.token_hex(6)
    if body.active:
        nexo.db.execute("UPDATE annonces SET active=0")
    nexo.db.execute("INSERT INTO annonces(id, created_at, title, text, image, active) VALUES(?,?,?,?,?,?)",
                    (aid, now_ms(), title, clean_text(body.text, 2000), https_url(body.image), 1 if body.active else 0))
    nexo.events.emit("annonce", f"Nouvelle annonce publiée : « {title} »")
    return {"ok": True, "id": aid}


@router.post("/annonces/{aid}/toggle")
def annonce_toggle(request: Request, aid: str):
    nexo = auth(request)
    a = nexo.db.one("SELECT active FROM annonces WHERE id=?", (aid,))
    if not a:
        raise Reject(404, {"error": "introuvable"})
    if not a["active"]:
        nexo.db.execute("UPDATE annonces SET active=0")
    nexo.db.execute("UPDATE annonces SET active=? WHERE id=?", (0 if a["active"] else 1, aid))
    return {"ok": True}


@router.get("/annonces/{aid}/views")
def annonce_views(request: Request, aid: str):
    nexo = auth(request)
    return {"views": nexo.db.all("SELECT pseudo, ts FROM annonce_views WHERE annonce_id=? ORDER BY ts DESC LIMIT 500", (aid,))}


# ============================================================ prompts système
@router.get("/prompts")
def get_prompts(request: Request):
    nexo = auth(request)
    return {"prompts": {k: {"text": prompts.identity(k, nexo.db), "default": prompts.DEFAULTS[k],
                            "custom": nexo.db.kv_get(f"prompt:{k}") is not None,
                            "preview": prompts.system_prompt(k, nexo.db)} for k in prompts.DEFAULTS}}


class PromptBody(_Body):
    text: str


@router.put("/prompts/{key}")
def put_prompt(request: Request, key: str, body: PromptBody):
    nexo = auth(request)
    if key not in prompts.DEFAULTS:
        raise Reject(404, {"error": "introuvable"})
    text = clean_text(body.text, prompts.MAX_PROMPT_CHARS)
    if not text:
        raise Reject(400, {"error": "prompt vide"})
    nexo.db.kv_set(f"prompt:{key}", text)
    nexo.events.emit("prompt", f"Prompt système de {MODELS[key].name} modifié")
    return {"ok": True}


@router.delete("/prompts/{key}")
def reset_prompt(request: Request, key: str):
    nexo = auth(request)
    if key not in prompts.DEFAULTS:
        raise Reject(404, {"error": "introuvable"})
    nexo.db.execute("DELETE FROM kv WHERE k=?", (f"prompt:{key}",))
    nexo.events.emit("prompt", f"Prompt système de {key.upper()} remis par défaut")
    return {"ok": True}


# ============================================================ modèles & serveur
@router.get("/models")
def models(request: Request):
    nexo = auth(request)
    return {"models": nexo.manager.status(), "ai_mb": nexo.manager.last_ai_mb,
            "budget_mb": nexo.settings.memory.ai_budget_mb}


@router.post("/models/{key}/unload")
async def model_unload(request: Request, key: str):
    nexo = auth(request)
    if key not in MODELS:
        raise Reject(404, {"error": "introuvable"})
    if nexo.manager.in_use.get(key):
        raise Reject(409, {"error": "en cours d'utilisation"})
    await nexo.manager.unload(key, "éteint par l'administrateur")
    return {"ok": True}


@router.post("/models/{key}/load")
async def model_load(request: Request, key: str):
    nexo = auth(request)
    if key not in MODELS:
        raise Reject(404, {"error": "introuvable"})
    try:
        async with nexo.manager.session(key):
            pass
    except ModelUnavailable as e:
        raise Reject(503, {"error": e.message})
    return {"ok": True}


class MaintenanceBody(_Body):
    on: bool


@router.post("/maintenance")
def maintenance(request: Request, body: MaintenanceBody):
    nexo = auth(request)
    nexo.maintenance = body.on
    nexo.db.kv_set("maintenance", "1" if body.on else "0")
    nexo.events.emit("maintenance", "Maintenance activée" if body.on else "Maintenance terminée")
    return {"ok": True}


@router.get("/security")
def security(request: Request):
    nexo = auth(request)
    L = nexo.settings.limits
    return {
        "limits": {
            "per_client": L.per_client.model_dump(), "per_ip": L.per_ip.model_dump(), "per_subnet": L.per_subnet.model_dump(),
            "breaker": L.breaker.model_dump(), "breaker_cooldown_s": L.breaker_cooldown_s,
            "auto_ban": {"strikes": L.strikes_before_ban, "window_s": L.strike_window_s, "ban_s": L.auto_ban_s},
            "memory_budget_mb": nexo.settings.memory.ai_budget_mb, "memory_cooldown_s": nexo.settings.memory.trip_cooldown_s,
        },
        "blocks": dict(nexo.blocks),
        "breaker": {"remaining_s": round(nexo.breaker.remaining(), 1), "reason": nexo.breaker.reason, "load": nexo.breaker.load()},
        "recent": nexo.events.list(0, 50, ["auto_ban", "breaker", "memory_trip", "admin_login_failed"]),
    }
