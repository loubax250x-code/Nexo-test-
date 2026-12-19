"""Routes utilisées par le site NEXO (index.html). Les noms et formats sont exactement
ceux qu'attend le site :

GET  /identity              -> {token}                         (jeton signé de l'appareil)
POST /chat-flash            -> {reply, ok}                     (ZÉPHYR, effort faible)
POST /chat                  -> flux NDJSON think/say/final      (ZÉPHYR, effort moyen / élevé)
POST /chat-image            -> {reply, image_url, ok}           (ELISA)
POST /chat-pro-codex        -> flux NDJSON step/think/say/final (OXYGÈNE), reprise si coupure
POST /chat-pro-codex-stop   -> arrête OXYGÈNE
POST /like, /report, /memoire, /annonce-vue
GET  /annonce
POST /account/create | /account/update | /account/delete
POST /moderation/poll | /moderation/chat
"""
from __future__ import annotations

import asyncio
import json
import logging
import re
import secrets
import time
from typing import List, Optional

from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse, StreamingResponse
from pydantic import BaseModel, ConfigDict

from ..analytics.stats import record_request
from ..clock import now_ms
from ..models.manager import ModelUnavailable
from ..models.registry import MODELS
from ..models.workers import WorkerError
from ..reasoning import elisa as elisa_mod
from ..reasoning import oxygene as oxy_mod
from ..reasoning import zephyr as zephyr_mod
from ..reasoning.common import GenContext
from ..reasoning.prompts import system_prompt
from ..reasoning.templates import get_template
from ..security.passwords import hash_password
from ..security.sanitize import clean_text, clean_username, data_image, neutralize_prompt
from .gate import Client, Reject, check_ban, gate, resolve

log = logging.getLogger("nexo.routes")
router = APIRouter()
EFFORTS = {"faible": "faible", "moyen": "moyen", "eleve": "eleve", "élevé": "eleve", "high": "eleve", "low": "faible"}
NDJSON = "application/x-ndjson; charset=utf-8"


def N(request: Request):
    return request.app.state.nexo


class _Body(BaseModel):
    model_config = ConfigDict(extra="ignore")


class HistItem(_Body):
    role: str = "user"
    content: str = ""


class Attachment(_Body):
    type: str = ""
    name: str = ""
    data: Optional[str] = None
    text: Optional[str] = None
    truncated: Optional[bool] = None


class ChatBody(_Body):
    message: str = ""
    attachment: Optional[Attachment] = None
    history: List[HistItem] = []
    max_memory: Optional[int] = None
    user_info: Optional[str] = None
    session_id: Optional[str] = None
    effort: str = "moyen"
    advanced: Optional[bool] = None
    stream: Optional[bool] = None


class CodexBody(_Body):
    message: str = ""
    session_id: str = ""
    resume: bool = False
    effort: str = "moyen"
    advanced: Optional[bool] = None


class StopBody(_Body):
    session_id: str = ""


class ImageBody(_Body):
    message: str = ""
    effort: str = "moyen"


# ======================================================================= utilitaires
def _effort(v: str) -> str:
    return EFFORTS.get((v or "").strip().lower(), "moyen")


def _user_text(nexo, s: str, limit: Optional[int] = None) -> str:
    return neutralize_prompt(clean_text(s, limit or nexo.settings.limits.max_message_chars))


def _history(nexo, body: ChatBody, message: str, max_chars: int) -> list:
    items = body.history[-(nexo.settings.limits.max_history_messages + 1):]
    if items and items[-1].role == "user" and clean_text(items[-1].content, 4000) == clean_text(body.message, 4000):
        items = items[:-1]
    keep = body.max_memory if body.max_memory and body.max_memory > 0 else 20
    items = items[-min(keep, nexo.settings.limits.max_history_messages):]
    turns, total = [], 0
    for it in reversed(items):
        txt = _user_text(nexo, it.content, 1500)
        if not txt:
            continue
        total += len(txt)
        if total > max_chars:
            break
        turns.append(("user" if it.role == "user" else "assistant", txt))
    turns.reverse()
    while turns and turns[0][0] != "user":       # le dialogue doit commencer par l'utilisateur
        turns.pop(0)
    return turns


def _attach(nexo, att: Optional[Attachment], max_chars: int) -> str:
    if not att:
        return ""
    name = clean_text(att.name, 80, multiline=False)
    if att.type == "image":
        return f"\n\n[L'utilisateur a joint une image ({name}), mais tu ne peux pas voir les images.]"
    if att.type == "file" and att.text:
        txt = _user_text(nexo, att.text, min(max_chars, nexo.settings.limits.max_attachment_chars))
        return f"\n\n[Fichier joint : {name}]\n{txt}" + ("\n[... fichier tronqué]" if att.truncated else "")
    return ""


def _busy(nexo, client: Client) -> None:
    if client.identity in nexo.active_gen:
        raise Reject(429, {"error": "busy", "message": "Une réponse est déjà en cours. Attends qu'elle se termine."})


def _unavailable(e: ModelUnavailable) -> dict:
    # 200 + {error} : le site affiche alors directement ce message à l'utilisateur
    return {"reply": "", "error": e.message}


async def _keepalive_stream(queue: "asyncio.Queue", task: asyncio.Task):
    """Envoie les événements au fil de l'eau + une ligne vide toutes les 15 s (Cloudflare coupe après 100 s de silence)."""
    try:
        while True:
            try:
                ev = await asyncio.wait_for(queue.get(), timeout=15)
            except asyncio.TimeoutError:
                yield b"\n"
                continue
            if ev is None:
                break
            yield (json.dumps(ev, ensure_ascii=False) + "\n").encode()
    finally:
        if not task.done():
            task.cancel()


# ======================================================================= identité
@router.get("/identity")
async def identity(request: Request):
    nexo = N(request)
    c = resolve(nexo, request)
    ok, wait, _ = nexo.limiter.check([("ident:" + c.ip_tag, nexo.settings.limits.identity_per_ip),
                                      ("light:" + c.ip_tag, nexo.settings.limits.light_per_ip)])
    if not ok:
        nexo.note_block(c.ip_tag, None, "light")
        raise Reject(429, {"error": "rate_limit", "retry_after": round(wait)}, wait)
    token, ident = nexo.identity.mint()
    nexo.db.execute("INSERT INTO identities(id, created_at, ip_tag, last_seen, last_ip_tag) VALUES(?,?,?,?,?)",
                    (ident, now_ms(), c.ip_tag, now_ms(), c.ip_tag))
    return {"token": token}


@router.get("/health")
async def health():
    return {"ok": True}


# ======================================================================= ZÉPHYR
async def _zephyr(request: Request, body: ChatBody, flash: bool):
    nexo = N(request)
    c = gate(nexo, request, "heavy")
    _busy(nexo, c)
    effort = "faible" if flash else _effort(body.effort)
    spec = MODELS["zephyr"]
    small = spec.template == "fyrra"
    message = _user_text(nexo, body.message) + _attach(nexo, body.attachment, 3000 if small else 8000)
    message = message.strip() or "Bonjour"
    fallback = False
    if effort != "faible" and nexo.manager.queue_len("zephyr") >= 3:
        effort, fallback = "faible", True
    user_info = _user_text(nexo, body.user_info or "", 300)
    system = system_prompt("zephyr", nexo.db, user_name=c.pseudo, user_info=user_info)
    history = _history(nexo, body, body.message, 2500 if small else 9000)
    stream = bool(body.stream) and effort != "faible"
    t0 = time.time()
    queue: asyncio.Queue = asyncio.Queue()

    async def emit(ev):
        await queue.put(ev)

    async def job() -> dict:
        nexo.active_gen.add(c.identity)
        status, tokens = "error", 0
        try:
            async with nexo.manager.session("zephyr") as w:
                ctx = GenContext(w, get_template(spec.template), system, history, message, effort, emit, "ZÉPHYR")
                reply = await asyncio.wait_for(zephyr_mod.run(ctx), timeout=nexo.settings.model_cfg("zephyr").timeout_s)
                tokens = ctx.tokens
            status = "ok"
            out = {"reply": reply, "ok": True}
            if fallback:
                out.update(fallback=True, notice="ZÉPHYR est très demandé : passage en effort faible.")
            return out
        except ModelUnavailable as e:
            status = "unavailable"
            return {"reply": "", "error": e.message}
        except asyncio.TimeoutError:
            status = "timeout"
            return {"reply": "", "error": "ZÉPHYR a mis trop de temps à répondre. Réessaie."}
        except asyncio.CancelledError:
            status = "cancelled"
            raise
        except (WorkerError, OSError) as e:
            log.warning("zephyr : %s", e)
            return {"reply": "", "error": "ZÉPHYR a rencontré un problème. Réessaie dans un instant."}
        finally:
            nexo.active_gen.discard(c.identity)
            record_request(nexo.db, "zephyr", effort, "/chat-flash" if flash else "/chat", c.identity, c.account_id,
                           status, int((time.time() - t0) * 1000), tokens)

    if not stream:
        return await job()

    async def runner():
        try:
            res = await job()
            await queue.put(dict(res, t="final"))
        finally:
            await queue.put(None)

    task = asyncio.create_task(runner())
    return StreamingResponse(_keepalive_stream(queue, task), media_type=NDJSON,
                             headers={"X-Accel-Buffering": "no", "Cache-Control": "no-store"})


@router.post("/chat-flash")
async def chat_flash(request: Request, body: ChatBody):
    return await _zephyr(request, body, flash=True)


@router.post("/chat")
async def chat(request: Request, body: ChatBody):
    return await _zephyr(request, body, flash=False)


# ======================================================================= ELISA
@router.post("/chat-image")
async def chat_image(request: Request, body: ImageBody):
    nexo = N(request)
    c = gate(nexo, request, "heavy")
    _busy(nexo, c)
    effort = _effort(body.effort)
    steps = elisa_mod.STEPS[effort]
    prompt = _user_text(nexo, body.message, 600)
    if not prompt:
        raise Reject(400, {"error": "Décris l'image que tu veux."})
    if elisa_mod.blocked(prompt):
        record_request(nexo.db, "elisa", effort, "/chat-image", c.identity, c.account_id, "refused", 0)
        return {"reply": "Je ne peux pas créer ce genre d'image. Essaie une autre idée !", "ok": True}
    t0 = time.time()
    nexo.active_gen.add(c.identity)
    status = "error"
    try:
        req = elisa_mod.clean_request(prompt)
        english = req
        if nexo.settings.image.translate_prompt and elisa_mod.looks_french(req) and nexo.store.is_ready("oxygene"):
            english = await elisa_mod.translate(nexo.manager, req) or req
        async with nexo.manager.session("elisa") as w:
            res = await w.generate(english, steps=steps, seed=elisa_mod.new_seed(), guidance=nexo.settings.image.guidance,
                                   quality=nexo.settings.image.jpeg_quality,
                                   timeout=nexo.settings.model_cfg("elisa").timeout_s)
        if not res.get("ok"):
            raise WorkerError(res.get("error", "échec"))
        status = "ok"
        return {"reply": "Voici ton image.", "image_url": "data:image/jpeg;base64," + res["image"], "ok": True,
                "steps": steps}
    except ModelUnavailable as e:
        status = "unavailable"
        return _unavailable(e)
    except (WorkerError, OSError, asyncio.TimeoutError) as e:
        log.warning("elisa : %s", e)
        return {"reply": "", "error": "ELISA n'a pas réussi à créer l'image. Réessaie dans un instant."}
    finally:
        nexo.active_gen.discard(c.identity)
        record_request(nexo.db, "elisa", effort, "/chat-image", c.identity, c.account_id, status,
                       int((time.time() - t0) * 1000), steps)


# ======================================================================= OXYGÈNE
class CodexJob:
    def __init__(self, key: str, identity: str):
        self.key, self.identity = key, identity
        self.events: list = []
        self.final_index: Optional[int] = None
        self.done = False
        self.finished_at = 0.0
        self.last_seen = time.time()
        self.listeners = 0
        self.sent = 0
        self.changed = asyncio.Event()
        self.task: Optional[asyncio.Task] = None

    def push(self, ev: dict) -> None:
        if ev.get("t") == "final":
            self.final_index = len(self.events)
        self.events.append(ev)
        self.changed.set()

    def cancel(self) -> None:
        if self.task and not self.task.done():
            self.task.cancel()


async def _codex_stream(job: CodexJob, start: int):
    job.listeners += 1
    i = start
    try:
        while True:
            while i < len(job.events):
                ev = job.events[i]
                i += 1
                job.sent = max(job.sent, i)
                yield (json.dumps(ev, ensure_ascii=False) + "\n").encode()
            if job.done:
                break
            job.changed.clear()
            try:
                await asyncio.wait_for(job.changed.wait(), timeout=15)
            except asyncio.TimeoutError:
                yield b"\n"
            job.last_seen = time.time()
    finally:
        job.listeners -= 1
        job.last_seen = time.time()


@router.post("/chat-pro-codex")
async def chat_codex(request: Request, body: CodexBody):
    nexo = N(request)
    sid = re.sub(r"[^\w:.-]", "", body.session_id)[:200] or "default"
    if body.resume:
        c = gate(nexo, request, "resume")
        job = nexo.codex_jobs.get(f"{c.identity}|{sid}")
        if not job:
            return {"lost": True}
        start = job.final_index if job.done and job.final_index is not None and job.sent > job.final_index else job.sent
        return StreamingResponse(_codex_stream(job, start), media_type=NDJSON, headers={"X-Accel-Buffering": "no"})

    c = gate(nexo, request, "heavy")
    key = f"{c.identity}|{sid}"
    old = nexo.codex_jobs.pop(key, None)
    if old:
        old.cancel()
        if old.task:
            await asyncio.wait([old.task], timeout=3)
    _busy(nexo, c)
    effort = _effort(body.effort)
    message = _user_text(nexo, body.message, 16000).strip()
    if not message:
        raise Reject(400, {"error": "Message vide."})
    spec = MODELS["oxygene"]
    system = system_prompt("oxygene", nexo.db, user_name=c.pseudo)
    job = CodexJob(key, c.identity)
    nexo.codex_jobs[key] = job

    async def emit(ev):
        job.push(ev)

    async def run():
        t0 = time.time()
        nexo.active_gen.add(c.identity)
        status, tokens = "error", 0
        try:
            async with nexo.manager.session("oxygene") as w:
                ctx = GenContext(w, get_template(spec.template), system, [], message, effort, emit, "OXYGÈNE")
                response, files = await asyncio.wait_for(oxy_mod.run(ctx), timeout=nexo.settings.model_cfg("oxygene").timeout_s)
                tokens = ctx.tokens
            status = "ok"
            job.push({"t": "final", "response": response, "files": [{"name": f.name, "code": f.code} for f in files],
                      "ok": True})
        except ModelUnavailable as e:
            status = "unavailable"
            job.push({"t": "final", "response": e.message, "files": []})
        except asyncio.TimeoutError:
            status = "timeout"
            job.push({"t": "final", "response": "OXYGÈNE a mis trop de temps. Essaie une demande plus simple ou un effort plus bas.",
                      "files": []})
        except asyncio.CancelledError:
            status = "cancelled"
            raise
        except (WorkerError, OSError) as e:
            log.warning("oxygene : %s", e)
            job.push({"t": "final", "response": "OXYGÈNE a rencontré un problème. Réessaie dans un instant.", "files": []})
        finally:
            job.done = True
            job.finished_at = time.time()
            job.changed.set()
            nexo.active_gen.discard(c.identity)
            record_request(nexo.db, "oxygene", effort, "/chat-pro-codex", c.identity, c.account_id, status,
                           int((time.time() - t0) * 1000), tokens)

    job.task = asyncio.create_task(run())
    return StreamingResponse(_codex_stream(job, 0), media_type=NDJSON, headers={"X-Accel-Buffering": "no"})


@router.post("/chat-pro-codex-stop")
async def chat_codex_stop(request: Request, body: StopBody):
    nexo = N(request)
    c = gate(nexo, request, "resume")
    sid = re.sub(r"[^\w:.-]", "", body.session_id)[:200] or "default"
    job = nexo.codex_jobs.pop(f"{c.identity}|{sid}", None)
    if job:
        job.cancel()
    return {"ok": True}


# ======================================================================= petites actions
class LikeBody(_Body):
    event: str = "like"


@router.post("/like")
async def like(request: Request, body: LikeBody):
    nexo = N(request)
    c = gate(nexo, request, "action")
    nexo.db.execute("INSERT INTO likes(ts, identity) VALUES(?, ?)", (now_ms(), c.identity))
    nexo.events.emit("like", f"{c.display()} a aimé une réponse", pseudo=c.pseudo or None, identity=c.identity,
                     account_id=c.account_id)
    return {"ok": True}


class ReportBody(_Body):
    message: str = ""
    session_id: Optional[str] = None
    user: Optional[str] = None


@router.post("/report")
async def report(request: Request, body: ReportBody):
    nexo = N(request)
    c = gate(nexo, request, "action")
    from ..settings import Window
    ok, wait, _ = nexo.limiter.check([("rep:" + c.identity, Window(requests=1, window_s=15)),
                                      ("repday:" + c.identity, Window(requests=20, window_s=86400))])
    if not ok:
        raise Reject(429, {"error": "rate_limit", "retry_after": round(wait)}, wait)
    msg = clean_text(body.message, 50, multiline=False)
    if not msg:
        raise Reject(400, {"error": "Signalement vide."})
    who = c.display(clean_username(body.user or ""))
    nexo.db.execute("INSERT INTO reports(ts, identity, account_id, pseudo, message) VALUES(?,?,?,?,?)",
                    (now_ms(), c.identity, c.account_id, who, msg))
    nexo.events.emit("report", f"Signalement de {who} : « {msg} »", pseudo=who, identity=c.identity, account_id=c.account_id)
    return {"ok": True}


class MemoireBody(_Body):
    session_id: Optional[str] = None
    user_info: str = ""


@router.post("/memoire")
async def memoire(request: Request, body: MemoireBody):
    nexo = N(request)
    c = gate(nexo, request, "action")
    if c.account_id:
        nexo.db.execute("UPDATE accounts SET user_info=? WHERE id=?", (clean_text(body.user_info, 300), c.account_id))
        nexo.forget_account(c.identity)
    return {"ok": True}


# ======================================================================= annonces
@router.get("/annonce")
async def annonce(request: Request):
    nexo = N(request)
    gate(nexo, request, "light")
    a = nexo.db.one("SELECT id, title, text, image FROM annonces WHERE active=1 ORDER BY created_at DESC LIMIT 1")
    if not a:
        return {"active": False}
    return {"active": True, "id": a["id"], "title": a["title"], "text": a["text"] or "", "image": a["image"] or ""}


class VueBody(_Body):
    id: str = ""
    session_id: Optional[str] = None
    user: Optional[str] = None


@router.post("/annonce-vue")
async def annonce_vue(request: Request, body: VueBody):
    nexo = N(request)
    c = gate(nexo, request, "action")
    aid = re.sub(r"[^\w-]", "", body.id)[:40]
    a = nexo.db.one("SELECT id, title FROM annonces WHERE id=?", (aid,))
    if not a:
        return {"ok": True}
    who = c.display(clean_username(body.user or ""))
    cur = nexo.db.execute("INSERT OR IGNORE INTO annonce_views(annonce_id, identity, pseudo, ts) VALUES(?,?,?,?)",
                          (aid, c.identity, who, now_ms()))
    if cur.rowcount:
        nexo.events.emit("annonce_view", f"{who} a vu l'annonce « {a['title']} »", pseudo=who, identity=c.identity,
                         account_id=c.account_id, data={"annonce": aid})
    return {"ok": True}


# ======================================================================= comptes
class AccountBody(_Body):
    seed: str = ""
    email: Optional[str] = ""
    username: Optional[str] = ""
    avatar: Optional[str] = None
    password: Optional[str] = None
    password_hash: Optional[str] = None
    salt: Optional[str] = None
    created_at: Optional[int] = None


_SEED = re.compile(r"^[\w-]{8,80}$")


@router.post("/account/create")
async def account_create(request: Request, body: AccountBody):
    nexo = N(request)
    c = gate(nexo, request, "action")
    seed = body.seed.strip()
    if not _SEED.match(seed):
        raise Reject(400, {"error": "Compte invalide."})
    name = clean_username(body.username or "")
    if not name:
        raise Reject(400, {"error": "Pseudo invalide."})
    existing = nexo.db.one("SELECT id, identity, username FROM accounts WHERE seed=?", (seed,))
    if existing and existing["identity"] != c.identity:
        raise Reject(409, {"error": "Ce compte appartient à un autre appareil."})
    if not existing:
        ok, wait, _ = nexo.limiter.check([("acc:" + c.ip_tag, nexo.settings.limits.accounts_per_ip),
                                          ("accn:" + c.subnet, nexo.settings.limits.accounts_per_subnet)])
        if not ok:
            nexo.note_block(c.ip_tag, c.identity, "action", c)
            raise Reject(429, {"error": "rate_limit", "message": "Trop de comptes créés depuis ce réseau. Réessaie plus tard.",
                               "retry_after": round(wait)}, wait)
    pw = None
    if body.password and 8 <= len(body.password) <= 200:
        pw = await asyncio.get_running_loop().run_in_executor(None, hash_password, body.password, "plain")
    elif body.password_hash and re.fullmatch(r"[0-9a-f]{64}", body.password_hash or ""):
        pw = await asyncio.get_running_loop().run_in_executor(None, hash_password, body.password_hash, "client-sha256")
    avatar = data_image(body.avatar, 200_000)
    now = now_ms()
    created_client = body.created_at if isinstance(body.created_at, int) and 0 < body.created_at < now + 86400_000 else None
    if existing:
        nexo.db.execute("UPDATE accounts SET username=?, avatar=COALESCE(?, avatar), pass_hash=COALESCE(?, pass_hash), "
                        "updated_at=? WHERE id=?", (name, avatar, pw, now, existing["id"]))
        nexo.forget_account(c.identity)
        return {"ok": True}
    old = nexo.db.one("SELECT id, username FROM accounts WHERE identity=?", (c.identity,))
    if old:          # le même appareil recrée un compte : l'ancien est remplacé
        nexo.db.execute("DELETE FROM accounts WHERE id=?", (old["id"],))
        nexo.events.emit("account_deleted", f"{old['username']} a été remplacé par un nouveau compte ({name})",
                         pseudo=old["username"], identity=c.identity, account_id=old["id"])
    aid = nexo.db.insert("INSERT INTO accounts(seed, identity, username, email, avatar, pass_hash, created_at, "
                         "client_created_at, updated_at, last_seen, ip_tag) VALUES(?,?,?,?,?,?,?,?,?,?,?)",
                         (seed, c.identity, name, "", avatar, pw, now, created_client, now, now, c.ip_tag))
    nexo.forget_account(c.identity)
    nexo.events.emit("account_created", f"Nouveau compte : {name}", pseudo=name, identity=c.identity, account_id=aid)
    return {"ok": True}


@router.post("/account/update")
async def account_update(request: Request, body: AccountBody):
    nexo = N(request)
    c = gate(nexo, request, "action")
    acc = nexo.db.one("SELECT id, identity, username FROM accounts WHERE seed=?", (body.seed.strip(),))
    if not acc or acc["identity"] != c.identity:
        raise Reject(404, {"error": "Compte introuvable."})
    name = clean_username(body.username or "") or acc["username"]
    avatar = data_image(body.avatar, 200_000)
    nexo.db.execute("UPDATE accounts SET username=?, avatar=?, updated_at=? WHERE id=?",
                    (name, avatar, now_ms(), acc["id"]))
    nexo.forget_account(c.identity)
    if name != acc["username"]:
        nexo.events.emit("account_updated", f"{acc['username']} s'appelle maintenant {name}", pseudo=name,
                         identity=c.identity, account_id=acc["id"])
    return {"ok": True}


@router.post("/account/delete")
async def account_delete(request: Request, body: AccountBody):
    nexo = N(request)
    c = gate(nexo, request, "action", allow_banned=True)
    acc = nexo.db.one("SELECT id, identity, username FROM accounts WHERE seed=?", (body.seed.strip(),))
    if not acc or acc["identity"] != c.identity:
        return {"ok": True}
    nexo.db.execute("DELETE FROM accounts WHERE id=?", (acc["id"],))
    nexo.forget_account(c.identity)
    nexo.events.emit("account_deleted", f"{acc['username']} a supprimé son compte", pseudo=acc["username"],
                     identity=c.identity, account_id=acc["id"])
    return {"ok": True}


# ======================================================================= modération
@router.post("/moderation/poll")
async def moderation_poll(request: Request):
    nexo = N(request)
    c = gate(nexo, request, "light")
    if not c.identity:
        return {"banned": False, "warnings": []}
    ban = nexo.bans.find(c.identity, c.account_id, c.ip_tag)
    if ban:
        return nexo.bans.payload(ban, c.identity)
    return {"banned": False, "warnings": nexo.bans.pop_warnings(c.identity), "server_now": now_ms()}


class ModChatBody(_Body):
    message: str = ""


@router.post("/moderation/chat")
async def moderation_chat(request: Request, body: ModChatBody):
    nexo = N(request)
    c = gate(nexo, request, "light")
    if not c.identity:
        raise Reject(401, {"error": "identity"})
    ban = nexo.bans.find(c.identity, c.account_id, c.ip_tag)
    if not ban:
        raise Reject(403, {"error": "not_banned"})
    chat = nexo.bans.chat(c.identity, ban)
    if len(chat["user"]) >= 2:
        return JSONResponse({"error": "limit", "chat": chat}, status_code=429)
    text = clean_text(body.message, 500)
    if not text:
        raise Reject(400, {"error": "Message vide.", "chat": chat})
    nexo.db.execute("INSERT INTO modchat(ts, identity, ban_id, sender, text) VALUES(?,?,?,?,?)",
                    (now_ms(), c.identity, ban["id"], "user", text))
    who = c.display()
    nexo.events.emit("ban_chat", f"{who} (banni) écrit : « {text[:200]} »", pseudo=who, identity=c.identity,
                     account_id=c.account_id, data={"ban_id": ban["id"]})
    return {"ok": True, "chat": nexo.bans.chat(c.identity, ban)}
