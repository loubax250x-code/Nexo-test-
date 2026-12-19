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
import unicodedata
from typing import List, Optional, Tuple

from . import facts
from .codecheck import Issue, _js_blank, check, checkable, errors_only, js_wired
from .codefiles import CodeFile, extract, import_position, insert_line, replace_line
from .common import GenContext, clean_reply, numbered_items, sentences, usable

RENAME = ("Qwen", "Alibaba Cloud", "Alibaba")
FIX_SYSTEM = "Tu es OXYGÈNE, un assistant de code. Tu corriges une seule ligne de code."
MAX_FIXES = 8


def _explain(text: str) -> str:
    t = clean_reply(text, 1200, RENAME, "OXYGÈNE")
    return t


def _plain(text: str) -> str:
    t = unicodedata.normalize("NFD", (text or "").lower())
    return "".join(ch for ch in t if unicodedata.category(ch) != "Mn")


_WANTS_CODE = re.compile(r"\b(cree|creer|ecris|ecrire|fais|fait|faire|genere|generer|code|coder|programme|programmer|"
                         r"developpe|construis|realise|implemente|corrige|corriger|script|fonction|application|appli|"
                         r"interface|page|site|jeu|formulaire|calculatrice|bot)\b")
_LANG_WORDS = [("html", r"\b(html|css|page web|interface web|site web|site|page|navigateur|bouton|formulaire)\b"),
               ("python", r"\b(python|py|pygame|flask|django)\b"),
               ("javascript", r"\b(javascript|js|node|nodejs|typescript)\b"),
               ("java", r"\bjava\b"), ("cpp", r"c\+\+|\bcpp\b"), ("csharp", r"c#|\bcsharp\b"),
               ("php", r"\bphp\b"), ("rust", r"\brust\b"), ("go", r"\b(golang|en go)\b"),
               ("sql", r"\b(sql|requete)\b"), ("bash", r"\b(bash|shell|terminal)\b")]


_LANG_NAME = {"html": "page web HTML", "python": "Python", "javascript": "JavaScript", "cpp": "C++", "csharp": "C#",
              "bash": "Bash", "sql": "SQL", "php": "PHP", "rust": "Rust", "go": "Go", "java": "Java"}
_LANG_GUIDE = {"html": "\nÉcris une seule page HTML complète : le CSS dans <style> et le JavaScript dans <script>, "
                       "sans React ni bibliothèque externe, pour qu'elle marche en l'ouvrant dans un navigateur."}


_STYLE_HINTS = [(re.compile(r"\b(sombre|dark|noir|nuit)\b"),
                 "\nLe design doit être sombre : fond très foncé (par exemple #121212) et texte clair (#f1f1f1)."),
                (re.compile(r"\b(clair|light|blanc)\b"), "\nLe design doit être clair : fond blanc et texte foncé.")]


def _style_hint(message: str) -> str:
    """Rappelle explicitement le style demandé : un petit modèle oublie souvent ce détail de la demande."""
    m = _plain(message)
    return next((hint for pat, hint in _STYLE_HINTS if pat.search(m)), "")


def _code_lang(message: str) -> Optional[str]:
    """Langage attendu si la demande consiste à écrire du code, sinon None (question, explication...)."""
    m = _plain(message)
    if "```" in m or not _WANTS_CODE.search(m):
        return None
    for lang, pat in _LANG_WORDS[1:]:          # un langage nommé passe avant le web (« site en python »)
        if re.search(pat, m):
            return lang
    return "html" if re.search(_LANG_WORDS[0][1], m) else "python"


async def _write_code(ctx: GenContext, extra: str, temp: float,
                      lang: Optional[str] = None) -> Tuple[str, List[CodeFile]]:
    system = ctx.system + ("\n" + extra if extra else "")
    prefix = f"```{lang}\n" if lang else ""     # force la réponse à commencer par le code
    raw = prefix + await ctx.gen(system, list(ctx.history) + [("user", ctx.message)], prefix=prefix,
                                 n=1800, temp=temp, rp=1.05)
    text, files = extract(raw)
    # un bloc sans langage à côté de vrai code n'est qu'un exemple d'affichage : il reste dans le texte
    real = [f for f in files if f.lang != "text"]
    if real and len(real) < len(files):
        shown = "\n\n".join("```\n" + f.code + "\n```" for f in files if f.lang == "text")
        text = (text + "\n\n" + shown).strip()
        return text, real
    return text, files


_LOCAL_SRC = re.compile(r"""<script\b[^>]*\bsrc\s*=\s*["'](?!https?:|//|data:)([^"']+)["'][^>]*>\s*</script\s*>""", re.I)


async def _errors(files: List[CodeFile]) -> List[Tuple[CodeFile, Issue]]:
    names = {f.name.lower() for f in files}
    out = []
    for f in files:
        code = f.code
        missing = [m for m in _LOCAL_SRC.finditer(code) if f.lang == "html"
                   and m.group(1).split("/")[-1].split("?")[0].lower() not in names]
        if not missing:
            out += [(f, it) for it in errors_only(await check(code, f.lang))]
            continue
        # <script src="script.js"> alors que script.js n'a jamais été écrit : la page est vérifiée comme si
        # cette balise n'existait pas, et le fichier manquant est signalé sur sa ligne
        for m in missing:
            code = code[:m.start()] + re.sub(r"[^\n]", " ", m.group(0)) + code[m.end():]
        issues = [it for it in errors_only(await check(code, f.lang)) if it.kind != "no_script"]
        for m in missing:
            ln = f.code.count("\n", 0, m.start()) + 1
            issues.insert(0, Issue(ln, f"le fichier « {m.group(1)} » n'a jamais été écrit : ce script n'est pas chargé "
                                       "et la page ne réagit pas", "Écris le script directement dans la page.",
                                   kind="no_script", insert=False))
        out += [(f, it) for it in issues]
    return out


_CLASS_ID = re.compile(r"""\b(id|class)\s*=\s*["']([^"']+)["']""", re.I)


async def _fix_line(ctx: GenContext, f: CodeFile, it: Issue) -> Optional[str]:
    lines = f.lines()
    if not 1 <= it.line <= len(lines):
        return None
    old = lines[it.line - 1]
    lang = f.lang if f.lang != "text" else ""
    if it.kind == "todo":
        # le code annoncé par le commentaire dépend de ce qui l'entoure : on montre les lignes voisines
        # et les éléments de la page, mais OXYGÈNE ne réécrit toujours QUE cette ligne
        a, b = max(1, it.line - 10), min(len(lines), it.line + 3)
        ctx_lines = "\n".join(f"{i:>3} | {lines[i - 1]}" for i in range(a, b + 1))
        els = sorted({("#" if k.lower() == "id" else ".") + v.split()[0] for k, v in _CLASS_ID.findall(f.code) if v.strip()})[:20]
        js = "javascript" if lang == "html" else lang
        msg = (f"Code autour de la ligne {it.line} :\n```\n{ctx_lines}\n```\n"
               + (f"Éléments de la page : {', '.join(els)}\n" if els and lang == "html" else "")
               + f"Problème ligne {it.line} : {it.message}.\nÉcris en UNE seule ligne de code {js} ce que ce commentaire "
                 "annonce, avec les variables et les éléments qui existent déjà.")
        lang = js
    else:
        msg = (f"Ligne de code :\n```{lang}\n{old}\n```\nErreur : {it.message}."
               + (f" {it.hint}" if it.hint else "") + "\n\nÉcris la ligne corrigée.")
    out = await ctx.gen(FIX_SYSTEM, [("user", msg)], prefix=f"```{lang}\n", n=200, temp=0.1, rp=1.0,
                        stop=["\n```", "```", "\n"])
    new = out.split("\n")[0].rstrip()
    if not new.strip() or new == old or (it.kind == "todo" and new.lstrip().startswith(("//", "#", "/*"))):
        return None
    # garde l'indentation d'origine si le modèle l'a perdue
    ind_old = old[: len(old) - len(old.lstrip())]
    if not new.startswith((" ", "\t")) and ind_old:
        new = ind_old + new
    return new


async def _write_script(ctx: GenContext, f: CodeFile, it: Issue) -> Optional[str]:
    """Page sans script : OXYGÈNE écrit SEULEMENT le <script> manquant (le reste de la page ne bouge pas)."""
    body = ""
    for temp in (0.2, 0.6):                       # deux essais au plus
        out = await ctx.gen(ctx.system, [("user",
                            f"Voici ta page :\n```html\n{f.code[:6000]}\n```\nProblème : {it.message}.\n"
                            f"Demande de départ : {ctx.message[:600]}\n"
                            "Écris seulement la balise <script> qui fait marcher cette page avec les éléments qui existent "
                            "déjà : document.querySelector pour les trouver, addEventListener pour réagir au clic. "
                            "N'écris rien d'autre.")],
                            prefix="```html\n<script>\n", n=700, temp=temp, rp=1.05, stop=["</script>", "```"])
        if js_wired(_js_blank(out)):              # un vrai script, pas juste un commentaire
            body = out.rstrip()
            break
    if not body:
        return None
    lines = f.lines()
    near = lines[min(it.line, len(lines)) - 1] if lines else ""
    ind = near[: len(near) - len(near.lstrip())] + ("    " if it.insert else "")   # dans <body>, ou à la place de la balise
    inner = [ind + "    " + ln if ln.strip() and not ln.startswith(ind + "    ") else ln for ln in body.split("\n")]
    return "\n".join([ind + "<script>"] + inner + [ind + "</script>"])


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
        if it.kind == "no_script":
            script = await _write_script(ctx, f, it)
            if script is None:
                failed.add((f.name, it.line, it.message))
                await ctx.step("fix", "Je n'arrive pas à écrire le script")
                fixes += 1
                continue
            old_code = f.code
            f.code = insert_line(f.code, it.line, script) if it.insert else replace_line(f.code, it.line, script)
            errs_after = errors_only(await check(f.code, f.lang))
            # le script ajouté doit être du JavaScript valide ; ses id manquants seront corrigés juste après
            if any(e.kind in ("syntax", "no_script") for e in errs_after):
                f.code = old_code
                failed.add((f.name, it.line, it.message))
                await ctx.step("fix", "Mon script avait une erreur, je ne l'ajoute pas")
            else:
                n = script.count("\n") + 1
                what = "J'ajoute seulement le <script>" if it.insert else f"Je remplace seulement la ligne {it.line} par le <script>"
                await ctx.step("fix", f"{what} (lignes {it.line} à {it.line + n - 1}), sans réécrire la page")
            fixes += 1
            continue
        if it.fix_line and it.insert:
            pos = it.line if it.kind == "dom" else import_position(f.code)
            candidate = insert_line(f.code, pos, it.fix_line)
            await ctx.step("fix", f"J'ajoute « {it.fix_line.strip()} » ligne {pos}")
        elif it.fix_line:                             # correction certaine déjà trouvée par le vérificateur
            candidate = replace_line(f.code, it.line, it.fix_line)
            await ctx.step("fix", f"Je corrige seulement la ligne {it.line}")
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
        unchecked = [f.name for f in files if not checkable(f.lang)]
        if remaining:
            lst = "; ".join(f"{f.name} {i.short()}" for f, i in remaining[:3])
            resp += f"\n\nVérification : il reste {len(remaining)} erreur(s) que je n'ai pas su corriger ({lst})."
        elif len(unchecked) == len(files):
            resp += "\n\nJe ne sais pas encore vérifier ce langage automatiquement : relis le code avant de l'utiliser."
        elif unchecked:
            resp += f"\n\nCode vérifié : aucune erreur détectée (sauf {', '.join(unchecked[:3])}, que je ne sais pas vérifier)."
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
    refl = [r for r in sentences(clean_reply(refl_raw, 600, RENAME, "OXYGÈNE"), 3) if not r.rstrip().endswith(":")]
    for r in refl:
        await ctx.think(r)

    guide = ("Tu as déjà préparé ton travail. Tes objectifs : " + " ; ".join(objectifs) + "."
             + (" Ta réflexion : " + " ".join(refl) if refl else "")
             + "\nMaintenant écris directement le code complet et fonctionnel dans un bloc de code, "
               "puis explique-le en deux ou trois phrases. Ne réécris pas ton plan.")
    # le petit modèle a tendance à réécrire son plan au lieu de coder : quand la demande est d'écrire du code,
    # sa réponse commence directement par un bloc de code dans le bon langage
    want = _code_lang(ctx.message)
    guide += _LANG_GUIDE.get(want or "", "") + (_style_hint(ctx.message) if want == "html" else "")
    await ctx.step("write", "J'écris le code" + (f" ({_LANG_NAME.get(want, want)})" if want else ""))
    text, files = await _write_code(ctx, guide, temp=0.4 if effort == "moyen" else 0.2, lang=want)

    if not files:
        return _final_response(text, files), files

    # ----------------------------------------------------------- MOYEN : relecture
    if effort == "moyen":
        await _self_review(ctx, files)
        return _final_response(text, files), files

    # ----------------------------------------------------------- ÉLEVÉ : vérification
    await ctx.step("check", "Je vérifie mon code ligne par ligne")
    remaining = await _verify_and_fix(ctx, files)
    if not any(checkable(f.lang) for f in files):
        await ctx.step("check", "Je ne sais pas vérifier ce langage automatiquement")
    elif not remaining:
        await ctx.step("check", "Vérification finale : aucune erreur")
    return _final_response(text, files, remaining, verified=True), files
