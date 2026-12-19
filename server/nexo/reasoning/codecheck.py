"""Vérificateur de code d'OXYGÈNE : trouve les erreurs à la ligne exacte, avec la cause en français.

Le code n'est JAMAIS exécuté : il est seulement analysé (lecture de la syntaxe).
- Python : compile() (sans exécution) + pyflakes (noms inconnus, imports manquants…)
- JavaScript : `node --check` (analyse sans exécution), sinon contrôle des parenthèses
- JSON, HTML, CSS et autres : contrôles dédiés

L'analyse Python tourne dans un processus séparé, limité en mémoire et en temps
(un code piégé ne peut ni bloquer ni faire tomber le serveur).
"""
from __future__ import annotations

import asyncio
import difflib
import json
import os
import re
import shutil
import sys
import tempfile
from dataclasses import dataclass
from html.parser import HTMLParser
from pathlib import Path
from typing import List, Optional

SERVER_DIR = Path(__file__).resolve().parents[2]
MAX_CODE = 60_000


@dataclass
class Issue:
    line: int
    message: str            # cause en français
    hint: str = ""          # piste de correction
    severity: str = "error"  # error | warning
    kind: str = ""
    fix_line: Optional[str] = None   # correction directe déjà connue (ex. ligne à insérer)
    insert: bool = False             # fix_line est à insérer AVANT la ligne `line`

    def short(self) -> str:
        return f"ligne {self.line} : {self.message}"


# ------------------------------------------------------------------ Python
_PY_SYNTAX = [
    (r"expected ':'", "il manque « : » à la fin de la ligne", "Les lignes if/for/while/def/class/else/try doivent finir par « : »."),
    (r"was never closed", "{sym} ouverte ici n'est jamais fermée", "Ajoute le symbole fermant qui manque."),
    (r"unmatched '(.)'", "« {g1} » fermante en trop", "Supprime ce symbole ou ajoute l'ouvrant qui manque."),
    (r"closing parenthesis '(.)' does not match opening parenthesis '(.)'", "« {g1} » ne correspond pas à « {g2} »", "Ferme avec le bon symbole."),
    (r"unexpected indent", "indentation inattendue (trop d'espaces au début de la ligne)", "Aligne la ligne avec celles du même bloc."),
    (r"expected an indented block", "il manque un bloc indenté (la ligne doit être décalée de 4 espaces)", "Décale cette ligne de 4 espaces vers la droite."),
    (r"unindent does not match", "l'indentation ne correspond à aucun niveau du code", "Utilise des multiples de 4 espaces."),
    (r"Maybe you meant '==' or ':=' instead of '='", "« = » sert à donner une valeur ; pour comparer il faut « == »", "Remplace « = » par « == »."),
    (r"Perhaps you forgot a comma", "il manque probablement une virgule", "Ajoute la virgule qui sépare les éléments."),
    (r"unterminated string literal|EOL while scanning", "un texte entre guillemets n'est jamais fermé", "Ajoute le guillemet fermant."),
    (r"unterminated triple-quoted string", "un texte entre triples guillemets n'est jamais fermé", "Ajoute les \"\"\" fermants."),
    (r"Missing parentheses in call to '(\w+)'", "il manque les parenthèses : {g1}(...)", "Écris {g1}(...) avec des parenthèses."),
    (r"'return' outside function", "« return » est en dehors d'une fonction", "Mets ce return dans une fonction ou retire-le."),
    (r"'break' outside loop", "« break » est en dehors d'une boucle", "Retire ce break ou mets-le dans une boucle."),
    (r"'continue' not properly in loop", "« continue » est en dehors d'une boucle", "Retire ce continue."),
    (r"invalid character '(.)'", "caractère invalide « {g1} » (souvent un guillemet ou tiret typographique)", "Remplace-le par le caractère normal (' \" -)."),
    (r"invalid decimal literal", "nombre mal écrit (un nom de variable ne peut pas commencer par un chiffre)", "Corrige le nombre ou le nom."),
    (r"cannot assign to function call", "on ne peut pas donner une valeur à un appel de fonction", "Mets la variable à gauche du « = »."),
    (r"cannot assign to literal", "on ne peut pas donner une valeur à une valeur fixe", "Mets un nom de variable à gauche du « = »."),
    (r"invalid syntax", "syntaxe invalide", "Vérifie les symboles de cette ligne."),
]

_PYFLAKES = [
    (r"undefined name '(\w+)'", "le nom « {g1} » n'existe pas (utilisé sans avoir été créé ou importé)", "error", "undefined"),
    (r"local variable '(\w+)'.* referenced before assignment", "la variable « {g1} » est utilisée avant d'avoir reçu une valeur", "error", "before_assign"),
    (r"'(\w+)' imported but unused", "« {g1} » est importé mais jamais utilisé", "warning", "unused_import"),
    (r"local variable '(\w+)' is assigned to but never used", "la variable « {g1} » est créée mais jamais utilisée", "warning", "unused_var"),
    (r"redefinition of unused '(\w+)'", "« {g1} » est redéfini sans avoir servi", "warning", "redefinition"),
    (r"'return' outside function", "« return » est en dehors d'une fonction", "error", "return"),
    (r"f-string is missing placeholders", "f-string sans {…} : le « f » est inutile", "warning", "fstring"),
    (r"'(\w+)' may be undefined, or defined from star imports", "« {g1} » vient peut-être d'un import *", "warning", "star"),
    (r"is comparison with a literal|use ==/!= to compare", "« is » utilisé pour comparer une valeur : il faut « == »", "error", "is_literal"),
    (r"dictionary key .* repeated", "une clé du dictionnaire est répétée", "warning", "dict_key"),
]

_SYMBOLS = {"(": "la parenthèse « ( »", "[": "le crochet « [ »", "{": "l'accolade « { »"}


def _fmt(tpl: str, m: re.Match) -> str:
    out = tpl
    for i, g in enumerate(m.groups(), 1):
        out = out.replace("{g%d}" % i, g or "")
    return out


def _python_worker(code: str) -> List[dict]:
    """Exécuté dans le sous-processus limité. Analyse SANS exécuter."""
    issues: List[dict] = []
    try:
        compile(code, "main.py", "exec", dont_inherit=True)
    except SyntaxError as e:
        msg = str(e.msg or "")
        line = int(e.lineno or 1)
        cause, hint = f"erreur de syntaxe ({msg})", ""
        for rx, fr, h in _PY_SYNTAX:
            m = re.search(rx, msg)
            if m:
                cause, hint = _fmt(fr, m), _fmt(h, m)
                if "{sym}" in cause:
                    sm = re.search(r"'(.)' was never closed", msg)
                    cause = cause.replace("{sym}", _SYMBOLS.get(sm.group(1) if sm else "(", "une parenthèse"))
                break
        issues.append({"line": line, "message": cause, "hint": hint, "severity": "error", "kind": "syntax"})
        return issues
    except (ValueError, RecursionError, MemoryError) as e:
        return [{"line": 1, "message": f"code impossible à analyser ({type(e).__name__})", "severity": "error", "kind": "syntax"}]
    try:
        from pyflakes import api as pf_api, reporter as pf_rep
    except ImportError:
        return issues

    class Rep(pf_rep.Reporter):
        def __init__(self):
            self.items = []

        def unexpectedError(self, filename, msg):
            pass

        def syntaxError(self, filename, msg, lineno, offset, text):
            self.items.append((lineno or 1, str(msg)))

        def flake(self, message):
            self.items.append((message.lineno, message.message % message.message_args))

    rep = Rep()
    pf_api.check(code, "main.py", rep)
    for line, text in rep.items:
        for rx, fr, sev, kind in _PYFLAKES:
            m = re.search(rx, text)
            if m:
                issues.append({"line": int(line), "message": _fmt(fr, m), "severity": sev, "kind": kind,
                               "name": m.group(1) if m.groups() else ""})
                break
        else:
            issues.append({"line": int(line), "message": text, "severity": "warning", "kind": "other"})
    return issues


def _defined_names(code: str) -> List[str]:
    names = {a or b for a, b in re.findall(r"\b(?:def|class)\s+(\w+)|\b(\w+)\s*=(?!=)", code)}
    names |= set(re.findall(r"\bfor\s+(\w+)\s+in\b", code))
    names |= set(re.findall(r"\bimport\s+(\w+)", code)) | set(re.findall(r"\bas\s+(\w+)", code))
    for params in re.findall(r"\bdef\s+\w+\s*\(([^)]*)\)", code):
        names |= set(re.findall(r"(\w+)\s*(?:[:=,]|$)", params))
    return sorted(n for n in names if n and not n[0].isdigit())


async def _run_python_check(code: str) -> List[Issue]:
    env = {"PATH": os.environ.get("PATH", "/usr/bin:/bin"), "PYTHONPATH": str(SERVER_DIR), "PYTHONDONTWRITEBYTECODE": "1"}
    proc = await asyncio.create_subprocess_exec(
        sys.executable, "-s", "-m", "nexo.reasoning.codecheck", stdin=asyncio.subprocess.PIPE,
        stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.DEVNULL, env=env, cwd=str(SERVER_DIR),
        preexec_fn=_limits, limit=4 * 1024 * 1024)
    try:
        out, _ = await asyncio.wait_for(proc.communicate(code.encode("utf-8", "replace")), timeout=8)
    except asyncio.TimeoutError:
        proc.kill()
        await proc.wait()
        return [Issue(1, "analyse trop longue (code trop complexe)", severity="warning", kind="timeout")]
    try:
        raw = json.loads(out or b"[]")
    except json.JSONDecodeError:
        return [Issue(1, "analyse impossible", severity="warning", kind="crash")]
    import builtins
    issues: List[Issue] = []
    builtins_names = set(dir(builtins))
    defined = _defined_names(code)
    for d in raw:
        it = Issue(line=d["line"], message=d["message"], hint=d.get("hint", ""), severity=d["severity"], kind=d["kind"])
        name = d.get("name", "")
        if it.kind == "undefined" and name:
            if name in getattr(sys, "stdlib_module_names", ()):
                it.message = f"le module « {name} » est utilisé mais jamais importé"
                it.hint = f"Il faut ajouter « import {name} » en haut du fichier."
                it.fix_line, it.insert = f"import {name}", True
            else:
                close = difflib.get_close_matches(name, defined, n=1, cutoff=0.6) or difflib.get_close_matches(
                    name, sorted(n for n in builtins_names if not n.startswith("_")), n=1, cutoff=0.6)
                if close:
                    it.hint = f"Tu voulais sûrement écrire « {close[0]} »."
        issues.append(it)
    return issues


def _limits() -> None:
    try:
        import resource
        resource.setrlimit(resource.RLIMIT_AS, (512 << 20, 512 << 20))
        resource.setrlimit(resource.RLIMIT_CPU, (5, 5))
        resource.setrlimit(resource.RLIMIT_FSIZE, (0, 0))      # interdit d'écrire des fichiers
        resource.setrlimit(resource.RLIMIT_NPROC, (64, 64))
    except Exception:  # noqa: BLE001
        pass


# ------------------------------------------------------------------ JavaScript
_JS_MSG = [
    (r"missing \) after argument list", "il manque « ) » pour fermer les arguments"),
    (r"Unexpected end of input", "fin du code inattendue : une accolade ou parenthèse n'est jamais fermée"),
    (r"Unexpected token '?(.+?)'?$", "symbole inattendu « {g1} »"),
    (r"Unexpected identifier '?(\w+)'?", "mot inattendu « {g1} » (il manque peut-être une virgule, un point-virgule ou un opérateur)"),
    (r"Invalid or unexpected token", "caractère invalide ou texte mal fermé"),
    (r"Unexpected string", "texte inattendu (il manque peut-être un « + » ou une virgule)"),
    (r"Identifier '(\w+)' has already been declared", "« {g1} » est déclaré deux fois"),
    (r"Missing initializer in const declaration", "une constante (const) doit recevoir une valeur"),
    (r"Unexpected number", "nombre inattendu"),
]


async def _check_js(code: str) -> List[Issue]:
    node = shutil.which("node")
    if not node:
        return _check_brackets(code)
    with tempfile.TemporaryDirectory(prefix="nexo-chk-") as d:
        p = Path(d) / "code.js"
        p.write_text(code, encoding="utf-8")
        proc = await asyncio.create_subprocess_exec(
            node, "--max-old-space-size=64", "--check", str(p), stdout=asyncio.subprocess.DEVNULL,
            stderr=asyncio.subprocess.PIPE, env={"PATH": os.environ.get("PATH", "/usr/bin:/bin")}, cwd=d)
        try:
            _, err = await asyncio.wait_for(proc.communicate(), timeout=8)
        except asyncio.TimeoutError:
            proc.kill()
            await proc.wait()
            return []
    if proc.returncode == 0:
        return []
    text = err.decode("utf-8", "replace")
    m = re.search(r"code\.js:(\d+)", text)
    line = int(m.group(1)) if m else 1
    m2 = re.search(r"SyntaxError: (.+)", text)
    raw = m2.group(1).strip() if m2 else "erreur de syntaxe"
    msg = f"erreur de syntaxe ({raw})"
    for rx, fr in _JS_MSG:
        mm = re.search(rx, raw)
        if mm:
            msg = _fmt(fr, mm)
            break
    if "Unexpected end of input" in raw:
        br = _check_brackets(code)
        if br:
            return br
    return [Issue(line, msg, kind="syntax")]


# ------------------------------------------------------------------ autres langages
def _check_brackets(code: str, hash_comments: bool = False) -> List[Issue]:
    """Équilibre ( [ {. « # » n'est un commentaire qu'en C/C++/PHP (en CSS c'est une couleur ou un id)."""
    pairs = {")": "(", "]": "[", "}": "{"}
    stack = []
    line, i, n = 1, 0, len(code)
    in_str = None
    while i < n:
        c = code[i]
        if c == "\n":
            line += 1
            if in_str in ("'", '"'):
                in_str = None
        elif in_str:
            if c == "\\":
                i += 1
            elif c == in_str:
                in_str = None
        elif c in "'\"`":
            in_str = c
        elif code.startswith("//", i) or (hash_comments and c == "#"):
            j = code.find("\n", i)
            i = n if j < 0 else j
            continue
        elif code.startswith("/*", i):
            j = code.find("*/", i + 2)
            line += code[i:j if j >= 0 else n].count("\n")
            i = n if j < 0 else j + 2
            continue
        elif c in "([{":
            stack.append((c, line))
        elif c in ")]}":
            if not stack or stack[-1][0] != pairs[c]:
                return [Issue(line, f"« {c} » fermant sans ouvrant correspondant", "Supprime-le ou ajoute l'ouvrant.", kind="syntax")]
            stack.pop()
        i += 1
    if stack:
        c, ln = stack[-1]
        return [Issue(ln, f"« {c} » ouvert ici n'est jamais fermé", "Ajoute le symbole fermant.", kind="syntax")]
    return []


def _check_json(code: str) -> List[Issue]:
    try:
        json.loads(code)
        return []
    except json.JSONDecodeError as e:
        return [Issue(e.lineno, f"JSON invalide ({e.msg})", kind="syntax")]


_VOID = {"area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "source", "track", "wbr", "!doctype"}


class _HTMLCheck(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.stack: list = []
        self.issues: List[Issue] = []

    def handle_starttag(self, tag, attrs):
        if tag not in _VOID:
            self.stack.append((tag, self.getpos()[0]))

    def handle_endtag(self, tag):
        if tag in _VOID:
            return
        for k in range(len(self.stack) - 1, -1, -1):
            if self.stack[k][0] == tag:
                for t, ln in self.stack[k + 1:]:
                    if t not in ("p", "li", "td", "tr", "th", "option"):
                        self.issues.append(Issue(ln, f"la balise <{t}> n'est jamais fermée", f"Ajoute </{t}>.", kind="html"))
                del self.stack[k:]
                return
        self.issues.append(Issue(self.getpos()[0], f"</{tag}> fermée sans avoir été ouverte", f"Supprime </{tag}> ou ajoute <{tag}>.", kind="html"))


def _check_html(code: str) -> List[Issue]:
    p = _HTMLCheck()
    try:
        p.feed(code)
        p.close()
    except Exception:  # noqa: BLE001
        return []
    for t, ln in p.stack:
        if t not in ("html", "body", "head", "p", "li", "td", "tr", "th", "option"):
            p.issues.append(Issue(ln, f"la balise <{t}> n'est jamais fermée", f"Ajoute </{t}>.", kind="html"))
    return p.issues[:10]


_SCRIPT = re.compile(r"<script\b([^>]*)>(.*?)</script\s*>", re.S | re.I)
_STYLE = re.compile(r"<style\b[^>]*>(.*?)</style\s*>", re.S | re.I)
_ID_ATTR = re.compile(r"""\bid\s*=\s*["']([^"']+)["']""", re.I)
_ID_REF = re.compile(r"""getElementById\(\s*["']([\w-]+)["']|querySelector(?:All)?\(\s*["']#([\w-]+)["']""")


async def _check_html_page(code: str) -> List[Issue]:
    """Page web complète : balises, JavaScript des <script> (lignes exactes dans le fichier),
    accolades des <style>, et éléments utilisés par le script mais absents de la page."""
    issues = _check_html(code)
    for m in _STYLE.finditer(code):
        off = code.count("\n", 0, m.start(1))
        for it in _check_brackets(m.group(1)):
            it.line += off
            issues.append(it)
    ids = set(_ID_ATTR.findall(code))
    for m in _SCRIPT.finditer(code):
        attrs = m.group(1).lower()
        if "src=" in attrs or ("type=" in attrs and "javascript" not in attrs and "module" not in attrs):
            continue
        body = m.group(2)
        off = code.count("\n", 0, m.start(2))
        for it in await _check_js(body):
            it.line += off
            issues.append(it)
        for r in _ID_REF.finditer(body):
            ref = r.group(1) or r.group(2)
            if ref in ids or not ids:
                continue
            line = off + body.count("\n", 0, r.start()) + 1
            close = difflib.get_close_matches(ref, list(ids), 1, 0.4)
            hint = f"Utilise l'id « {close[0]} » qui existe dans la page." if close else "Ajoute cet élément dans la page."
            issues.append(Issue(line, f"l'élément « {ref} » n'existe pas dans la page", hint, kind="dom"))
    return issues[:12]


LANG_ALIASES = {"py": "python", "python3": "python", "js": "javascript", "node": "javascript", "mjs": "javascript",
                "jsx": "javascript", "ts": "typescript", "htm": "html", "sh": "bash", "shell": "bash",
                "c++": "cpp", "cs": "csharp", "c#": "csharp", "json5": "json"}


def norm_lang(lang: str) -> str:
    lang = (lang or "").strip().lower()
    return LANG_ALIASES.get(lang, lang)


async def check(code: str, lang: str) -> List[Issue]:
    code = code[:MAX_CODE]
    lang = norm_lang(lang)
    if lang == "python":
        issues = await _run_python_check(code)
    elif lang == "javascript":
        issues = await _check_js(code)
    elif lang == "json":
        issues = _check_json(code)
    elif lang == "html":
        issues = await _check_html_page(code)
    elif lang in ("css", "java", "c", "cpp", "csharp", "typescript", "php", "rust", "go", "kotlin", "swift", "dart"):
        issues = _check_brackets(code, hash_comments=lang in ("c", "cpp", "php"))
    else:
        issues = []
    nlines = max(1, code.count("\n") + 1)
    for it in issues:
        it.line = max(1, min(nlines, it.line))
    issues.sort(key=lambda i: (i.severity != "error", i.line))
    return issues


def errors_only(issues: List[Issue]) -> List[Issue]:
    return [i for i in issues if i.severity == "error"]


# ------------------------------------------------------------------ sous-processus
if __name__ == "__main__":
    src = sys.stdin.buffer.read(MAX_CODE * 4).decode("utf-8", "replace")
    sys.setrecursionlimit(3000)
    try:
        res = _python_worker(src)
    except Exception as e:  # noqa: BLE001
        res = [{"line": 1, "message": f"analyse impossible ({type(e).__name__})", "severity": "warning", "kind": "crash"}]
    sys.stdout.write(json.dumps(res))
