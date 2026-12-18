"""ZÉPHYR : discussion du quotidien, avec 3 niveaux de réflexion.

Faible : réponse directe, aucune réflexion (génération immédiate).
Moyen  : réflexion > génération  (quelques phrases pour planifier, puis la réponse).
Élevé  : planification (liste d'objectifs) > réflexion > brouillon > relecture > correction.

Pour l'heure, la date, son identité et les calculs, Zéphyr utilise ses outils
(facts.py) : réponses toujours justes.
"""
from __future__ import annotations

import re
from typing import List

from . import facts
from .common import GenContext, clean_reply, heuristic_plan, numbered_items, sentences, usable

RENAME = ("Fyrra Elia", "Fyrra-Elia", "Fyrra", "Qwen", "Alibaba Cloud", "Alibaba")
FALLBACK = "Je n'ai pas bien compris. Tu peux reformuler ta demande autrement ?"


def _final(ctx: GenContext, text: str) -> str:
    out = clean_reply(text, rename=RENAME, new_name="ZÉPHYR")
    return out if usable(out, ctx.message, min_len=1) or out else FALLBACK


def _turns(ctx: GenContext) -> list:
    return list(ctx.history) + [("user", ctx.message)]


async def _direct(ctx: GenContext, extra_system: str = "", temp: float = 0.7, n: int = 400) -> str:
    system = ctx.system + ("\n" + extra_system if extra_system else "")
    return await ctx.gen(system, _turns(ctx), n=n, temp=temp, rp=1.12)


async def run(ctx: GenContext) -> str:
    effort = ctx.effort
    intent = facts.detect_intent(ctx.message)
    tool = facts.answer(intent, ctx.message, "ZÉPHYR") if intent else None

    # ----------------------------------------------------------- FAIBLE
    if effort == "faible":
        if tool:
            return tool[0]
        return _final(ctx, await _direct(ctx)) or FALLBACK

    # ----------------------------------------------------------- MOYEN
    if effort == "moyen":
        await ctx.think("Je lis ton message")
        if tool:
            await ctx.think(tool[1])
            return tool[0]
        plan_raw = await ctx.gen(
            ctx.system,
            [("user", "Avant de répondre, explique en deux phrases courtes comment tu vas répondre à ce message "
                      f"(sans y répondre) : « {ctx.message[:600]} »")],
            n=90, temp=0.4, rp=1.15)
        plan = sentences(clean_reply(plan_raw, 400, RENAME, "ZÉPHYR"), 2)
        if not plan or not usable(" ".join(plan), ctx.message):
            plan = heuristic_plan(ctx.message)
        for p in plan:
            await ctx.think(p)
        await ctx.think("J'écris ma réponse")
        reply = _final(ctx, await _direct(ctx, "Ton plan pour cette réponse : " + " ".join(plan), temp=0.6))
        return reply or FALLBACK

    # ----------------------------------------------------------- ÉLEVÉ
    await ctx.think("Je planifie ma réponse")
    if tool:
        await ctx.think("Objectif : donner une information exacte")
        await ctx.think(tool[1])
        await ctx.think("Je vérifie la réponse avec mes outils : elle est exacte")
        return tool[0]

    # 1. liste d'objectifs
    obj_raw = await ctx.gen(
        ctx.system,
        [("user", "Fais une liste numérotée de 3 objectifs très courts pour bien répondre à ce message "
                  f"(sans y répondre) : « {ctx.message[:600]} »")],
        prefix="1.", n=120, temp=0.4, rp=1.15)
    objectifs = numbered_items("1." + obj_raw, 4)
    if len(objectifs) < 2 or not usable(" ".join(objectifs), ctx.message):
        objectifs = heuristic_plan(ctx.message) + ["Vérifier que la réponse est juste et utile."]
    for i, o in enumerate(objectifs, 1):
        await ctx.think(f"Objectif {i} : {o}")

    # 2. réflexion
    refl_raw = await ctx.gen(
        ctx.system,
        [("user", f"Message reçu : « {ctx.message[:600]} »\nObjectifs : " + " ; ".join(objectifs) +
                  "\nRéfléchis en deux ou trois phrases à la meilleure façon de répondre (sans écrire la réponse).")],
        n=120, temp=0.5, rp=1.15)
    refl = sentences(clean_reply(refl_raw, 500, RENAME, "ZÉPHYR"), 3)
    if not refl or not usable(" ".join(refl), ctx.message):
        refl = ["Je veux une réponse courte, claire et exacte."]
    for r in refl:
        await ctx.think(r)

    # 3. brouillon
    await ctx.think("J'écris un premier brouillon")
    guide = "Tes objectifs : " + " ; ".join(objectifs) + ". Ta réflexion : " + " ".join(refl)
    draft = _final(ctx, await _direct(ctx, guide, temp=0.6))

    # 4. relecture + correction
    await ctx.think("Je relis mon brouillon")
    review = await ctx.gen(
        ctx.system,
        [("user", f"Message : « {ctx.message[:600]} »\nBrouillon de réponse : « {draft[:1500]} »\n"
                  "Relis ce brouillon. S'il est correct et répond bien au message, écris seulement OK. "
                  "Sinon, écris directement la réponse corrigée et améliorée.")],
        n=400, temp=0.3, rp=1.1)
    review = clean_reply(review, rename=RENAME, new_name="ZÉPHYR")
    if review.strip().upper().startswith("OK") or not usable(review, ctx.message):
        await ctx.think("Mon brouillon est correct, je le garde")
        return draft or FALLBACK
    if draft and not (0.3 * len(draft) <= len(review) <= 3 * len(draft) + 200):
        await ctx.think("Ma correction n'est pas meilleure, je garde le brouillon")
        return draft
    await ctx.think("Je corrige et j'améliore ma réponse")
    return review or draft or FALLBACK
