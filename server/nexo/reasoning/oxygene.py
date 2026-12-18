"""OXYGÈNE : IA de code, avec 3 niveaux de réflexion.

Faible : génération directe du code, aucune réflexion ni vérification.
Moyen  : planification (objectifs) > réflexion > génération > relecture de son code.
Élevé  : planification > réflexion > génération > VÉRIFICATION réelle :
         un vérificateur analyse le code et signale chaque erreur à la ligne exacte
         avec sa cause ; OXYGÈNE corrige SEULEMENT cette ligne (pas tout le code),
         puis on revérifie, en boucle, jusqu'à ce qu'il n'y ait plus d'erreur.
"""
from __future__ import annotations

import re
from typing import List, Optional, Tuple

from . import facts
from .codecheck import Issue, check, errors_only
from .codefiles import CodeFile, extract, import_position, insert_line, numbered, replace_line
from .common import GenContext, clean_reply, numbered_items, sentences, usable

RENAME = ("Qwen", "Alibaba Cloud", "Alibaba")
FIX_SYSTEM = "Tu es OXYGÈNE, un assistant de code. Tu corriges une seule ligne de code."
MAX_FIXES = 8


def _explain(text: str) -> str:
    t = clean_reply(text, 1200, RENAME, "OXYGÈNE")
    return t


async def _write_code(ctx: GenContext, extra: str, temp: float) -> Tuple[str, List[CodeFile]]:
    system = ctx.system + ("\n" + extra if extra else "")
    raw = await ctx.gen(system, list(ctx.history) + [("user", ctx.message)], n=1800, temp=temp, rp=1.05)
    text, files = extract(raw)
    # un bloc sans langage à côté de vrai code n'est qu'un exemple d'affichage : il reste dans le texte
    real = [f for f in files if f.lang != "text"]
    if real and len(real) < len(files):
        shown = "\n\n".join("```\n" + f.code + "\n```" for f in files if f.lang == "text")
        text = (text + "\n\n" + shown).strip()
        return text, real
    return text, files


async def _errors(files: List[CodeFile]) -> List[Tuple[CodeFile, Issue]]:
    out = []
    for f in files:
        for it in errors_only(await check(f.code, f.lang)):
            out.append((f, it))
    return out


async def _fix_line(ctx: GenContext, f: CodeFile, it: Issue) -> Optional[str]:
    lines = f.lines()
    if not 1 <= it.line <= len(lines):
        return None
    old = lines[it.line - 1]
    lang = f.lang if f.lang != "text" else ""
    msg = (f"Ligne de code :\n```{lang}\n{old}\n```\nErreur : {it.message}."
           + (f" {it.hint}" if it.hint else "") + "\n\nÉcris la ligne corrigée.")
    out = await ctx.gen(FIX_SYSTEM, [("user", msg)], prefix=f"```{lang}\n", n=160, temp=0.1, rp=1.0,
                        stop=["\n```", "```", "\n"])
    new = out.split("\n")[0].rstrip()
    if not new.strip() or new == old:
        return None
    # garde l'indentation d'origine si le modèle l'a perdue
    ind_old = old[: len(old) - len(old.lstrip())]
    if not new.startswith((" ", "\t")) and ind_old:
        new = ind_old + new
    return new


async def _verify_and_fix(ctx: GenContext, files: List[CodeFile]) -> List[Tuple[CodeFile, Issue]]:
    """Boucle d'Élevé : vérifier > montrer l'erreur exacte > corriger la ligne > revérifier."""
    fixes = 0
    failed: set = set()
    while fixes < MAX_FIXES:
        errs = [(f, i) for f, i in await _errors(files) if (f.name, i.line, i.message) not in failed]
        if not errs:
            break
        f, it = errs[0]
        before = len(await _errors([f]))
        await ctx.step("check", f"Erreur ligne {it.line} : {it.message}")
        if it.fix_line and it.insert:
            pos = import_position(f.code)
            candidate = insert_line(f.code, pos, it.fix_line)
            await ctx.step("fix", f"J'ajoute « {it.fix_line} » ligne {pos}")
        else:
            new = await _fix_line(ctx, f, it)
            if new is None:
                failed.add((f.name, it.line, it.message))
                await ctx.step("fix", f"Je n'arrive pas à corriger la ligne {it.line}")
                fixes += 1
                continue
            candidate = replace_line(f.code, it.line, new)
            await ctx.step("fix", f"Je corrige seulement la ligne {it.line}")
        old_code = f.code
        f.code = candidate
        after = len(await _errors([f]))
        if after >= before:
            f.code = old_code                         # la correction n'aide pas : on annule
            failed.add((f.name, it.line, it.message))
            await ctx.step("fix", f"Correction ligne {it.line} refusée, je réessaie autrement")
        else:
            await ctx.step("check", f"Ligne {it.line} corrigée")
        fixes += 1
    return await _errors(files)


async def _self_review(ctx: GenContext, files: List[CodeFile]) -> None:
    """Moyen : OXYGÈNE relit son propre code et le réécrit s'il voit une erreur."""
    for f in files:
        await ctx.step("review", f"Je relis {f.name}")
        lang = f.lang if f.lang != "text" else ""
        raw = await ctx.gen(ctx.system, [("user",
                            f"Voici ton code ({f.name}) :\n```{lang}\n{f.code}\n```\n"
                            "Relis-le attentivement ligne par ligne. Réécris le code complet en corrigeant les erreurs "
                            "éventuelles. S'il n'y a aucune erreur, recopie-le à l'identique.")],
                            prefix=f"```{lang}\n", n=1800, temp=0.2, rp=1.02)
        _, new_files = extract(f"```{lang}\n" + raw)
        if not new_files:
            continue
        new = new_files[0].code
        if new.strip() == f.code.strip():
            await ctx.step("review", "Mon code me semble correct")
            continue
        old_err = len(errors_only(await check(f.code, f.lang)))
        new_err = len(errors_only(await check(new, f.lang)))
        if new_err < old_err or (new_err == old_err == 0 and len(new) >= 0.6 * len(f.code)):
            f.code = new
            await ctx.step("fix", "J'ai amélioré mon code en le relisant")
        else:
            await ctx.step("review", "Je garde ma première version")


def _final_response(text: str, files: List[CodeFile], remaining: Optional[List[Tuple[CodeFile, Issue]]] = None,
                    verified: bool = False) -> str:
    resp = _explain(text) if usable(text, min_len=4) else ""
    if not resp:
        resp = "Voici ton code." if files else "Je n'ai pas réussi à écrire de code pour cette demande. Tu peux la préciser ?"
    if verified and files:
        if remaining:
            lst = "; ".join(f"{f.name} {i.short()}" for f, i in remaining[:3])
            resp += f"\n\nVérification : il reste {len(remaining)} erreur(s) que je n'ai pas su corriger ({lst})."
        else:
            resp += "\n\nCode vérifié : aucune erreur détectée."
    return resp


async def run(ctx: GenContext) -> Tuple[str, List[CodeFile]]:
    effort = ctx.effort
    short = len(ctx.message) < 120 and "```" not in ctx.message
    intent = facts.detect_intent(ctx.message) if short else None
    if intent in ("time", "date", "year", "name", "creator", "version", "calc"):
        tool = facts.answer(intent, ctx.message, "OXYGÈNE", "l'IA de code de NEXO")
        if tool:
            if effort != "faible":
                await ctx.step("think", tool[1])
            return tool[0], []

    # ----------------------------------------------------------- FAIBLE
    if effort == "faible":
        await ctx.step("write", "J'écris le code")
        text, files = await _write_code(ctx, "", temp=0.8)
        return _final_response(text, files), files

    # ------------------------------------------- MOYEN / ÉLEVÉ : planification
    await ctx.step("plan", "Je planifie mon objectif")
    plan_raw = await ctx.gen(ctx.system, [("user",
                             "Avant d'écrire le code, fais une liste numérotée de 3 objectifs courts pour répondre à "
                             f"cette demande. N'écris pas de code.\nDemande : {ctx.message[:1500]}")],
                             prefix="1.", n=200, temp=0.3, rp=1.1)
    objectifs = [o.rstrip(" :") for o in numbered_items("1." + plan_raw, 4) if "```" not in o]
    objectifs = [o for o in objectifs if len(o) > 3] or ["Comprendre la demande", "Écrire un code simple", "Vérifier le code"]
    for i, o in enumerate(objectifs, 1):
        await ctx.step("plan", f"Objectif {i} : {o}")

    # réflexion
    refl_raw = await ctx.gen(ctx.system, [("user",
                             f"Demande : {ctx.message[:1500]}\nObjectifs : " + " ; ".join(objectifs) +
                             "\nQuelles fonctions et quelles variables vas-tu utiliser, et dans quel ordre ? "
                             "Réponds en deux phrases, sans écrire de code.")],
                             n=160, temp=0.3, rp=1.1)
    refl = sentences(clean_reply(refl_raw, 600, RENAME, "OXYGÈNE"), 3)
    for r in refl:
        await ctx.think(r)

    guide = "Plan à suivre : " + " ; ".join(objectifs) + ("\nRéflexion : " + " ".join(refl) if refl else "")
    await ctx.step("write", "J'écris le code")
    text, files = await _write_code(ctx, guide, temp=0.4 if effort == "moyen" else 0.2)

    if not files:
        return _final_response(text, files), files

    # ----------------------------------------------------------- MOYEN : relecture
    if effort == "moyen":
        await _self_review(ctx, files)
        return _final_response(text, files), files

    # ----------------------------------------------------------- ÉLEVÉ : vérification
    await ctx.step("check", "Je vérifie mon code ligne par ligne")
    remaining = await _verify_and_fix(ctx, files)
    if not remaining:
        await ctx.step("check", "Vérification finale : aucune erreur")
    return _final_response(text, files, remaining, verified=True), files
