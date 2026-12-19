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
import bisect
import difflib
import json
import os
import re
import shutil
import sys
import tempfile
import unicodedata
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


async def _check_js(code: str, off: int = 0) -> List[Issue]:
    """`off` : nombre de lignes avant ce code dans le fichier (script dans une page HTML)."""
    issues = await _check_js_raw(code, off)
    for it in issues:
        it.line += off
    return issues


async def _check_js_raw(code: str, off: int) -> List[Issue]:
    node = shutil.which("node")
    if not node:
        return _check_brackets(code) or _js_lint(code, off)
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
        return _js_lint(code, off)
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


def _js_blank(code: str) -> str:
    """Le code JS avec le contenu des chaînes et des commentaires effacé (les retours à la ligne restent)."""
    out, i, n = [], 0, len(code)
    while i < n:
        c = code[i]
        if c in "'\"`":
            j = i + 1
            while j < n and code[j] != c:
                if code[j] == "\\":
                    j += 1
                elif code[j] == "\n" and c != "`":
                    break
                j += 1
            seg = code[i + 1:j]
            out.append(c + re.sub(r"[^\n]", " ", seg) + (c if j < n and code[j] == c else ""))
            i = j + 1 if j < n and code[j] == c else j
        elif code.startswith("//", i):
            j = code.find("\n", i)
            j = n if j < 0 else j
            out.append(" " * (j - i))
            i = j
        elif code.startswith("/*", i):
            j = code.find("*/", i + 2)
            j = n if j < 0 else j + 2
            out.append(re.sub(r"[^\n]", " ", code[i:j]))
            i = j
        else:
            out.append(c)
            i += 1
    return "".join(out)


_JS_DECL_KW = re.compile(r"\b(const|let|var)\s+")
_JS_IDENT = re.compile(r"[A-Za-z_$][\w$]*")
_JS_PARAMS = re.compile(r"function\s*[\w$]*\s*\(([^)]*)\)|\(([^()]*)\)\s*=>|([A-Za-z_$][\w$]*)\s*=>|catch\s*\(([^)]*)\)"
                        r"|^[ \t]*(?:(?:async|static|get|set)\s+)*\*?[A-Za-z_$#][\w$]*\s*\(([^)]*)\)\s*\{", re.M)
_JS_WRITE = re.compile(r"(?<![\w$.#])([A-Za-z_$][\w$]*)\s*(?:\*\*|<<|>>>?|[-+*/%&|^])?=(?![=>])"
                       r"|(?<![\w$.#])([A-Za-z_$][\w$]*)\s*(?:\+\+|--)|(?:\+\+|--)\s*([A-Za-z_$][\w$]*)(?![\w$\[.])")
_JS_CONT_END = (",", "=", "+", "-", "*", "/", "?", ":", "&&", "||")
_JS_CONT_START = (",", "+", "-", "*", "/", "?", ":", ".", "&&", "||")


class _Brackets:
    """Appariement de toutes les ( [ { en UNE passe : tout le reste de l'analyse reste linéaire
    (un code piégé ne peut pas faire ramer le serveur)."""

    def __init__(self, bare: str):
        n = len(bare)
        self.match = {}                 # ouvrant -> fermant (et inversement)
        self.owner = [-1] * (n + 1)     # position -> « { » ouvrant qui la contient (-1 = niveau fichier)
        stack, braces = [], []
        for i, c in enumerate(bare):
            self.owner[i] = braces[-1] if braces else -1
            if c in "([{":
                stack.append(i)
                if c == "{":
                    braces.append(i)
            elif c in ")]}" and stack:
                j = stack.pop()
                self.match[j], self.match[i] = i, j
                if bare[j] == "{" and braces and braces[-1] == j:
                    braces.pop()
        self.owner[n] = -1
        self.n = n
        self._class = {}
        self.bare = bare

    def block_end(self, pos: int) -> int:
        o = self.owner[pos]
        return self.n if o < 0 else self.match.get(o, self.n)

    def in_class_body(self, pos: int) -> bool:
        o = self.owner[pos]
        if o < 0:
            return False
        if o not in self._class:
            self._class[o] = bool(re.search(r"\bclass\b(?:\s+[\w$]+)?(?:\s+extends\s+[\w$.()]+)?\s*$",
                                            self.bare[max(0, o - 200):o]))
        return self._class[o]


def _js_decls(bare: str, br: Optional[_Brackets] = None) -> list:
    """(mot-clé, nom, position) pour chaque variable déclarée, y compris « let a = 1, b = 2 » et la
    déstructuration (« const {a, b} = ... », rendue comme 'pattern' : on ne la suit pas pour const)."""
    br = br or _Brackets(bare)
    out = []
    for m in _JS_DECL_KW.finditer(bare):
        kw, i, n, seg_start = m.group(1), m.end(), len(bare), True
        while i < n:
            c = bare[i]
            if seg_start and not c.isspace():
                seg_start = False
                if c in "{[":
                    j = br.match.get(i, n - 1) + 1
                    out += [("pattern", name.group(0), i) for name in _JS_IDENT.finditer(bare, i, j)]
                    i = j
                    continue
                name = _JS_IDENT.match(bare, i)
                if not name:
                    break
                out.append((kw, name.group(0), i))
                i = name.end()
                continue
            if c in "([{":
                i = br.match.get(i, n - 1) + 1          # saute le groupe d'un coup
                continue
            if c in ")]}" or c == ";":
                break
            if c == ",":
                seg_start = True
            elif c == "\n" and not bare[max(0, i - 80):i].rstrip().endswith(_JS_CONT_END) \
                    and not bare[i:i + 80].lstrip().startswith(_JS_CONT_START):
                break
            i += 1
    return out


_TODO = re.compile(r"^\s*//\s*(.*\b(?:a completer|vous pouvez|ajoutez|ajouter|ajoute ici|implementez|implementer|"
                   r"fonctionnalite|ici le code|votre code|mettre ici|placez)\b.*)$", re.I)


def _plain_fr(text: str) -> str:
    t = unicodedata.normalize("NFD", text.lower())
    return "".join(ch for ch in t if unicodedata.category(ch) != "Mn")


def _js_todos(lines: List[str], off: int) -> List[Issue]:
    """Commentaire « ajoute ici... » qui termine un bloc : le code promis n'a jamais été écrit."""
    out = []
    for i, ln in enumerate(lines):
        m = _TODO.match(_plain_fr(ln))
        if not m:
            continue
        nxt = next((x.strip() for x in lines[i + 1:] if x.strip()), "}")
        if nxt.startswith("}"):
            out.append(Issue(i + 1, f"code inachevé : la ligne n'est qu'un commentaire « {ln.strip()[2:].strip()[:80]} », "
                                    "le code qu'il annonce n'a jamais été écrit", "Remplace ce commentaire par le vrai code.",
                             kind="todo"))
    return out[:3]


def _js_lint(code: str, off: int = 0) -> List[Issue]:
    """Erreurs que « node --check » ne voit pas mais qui font planter le code dès qu'il tourne."""
    bare = _js_blank(code)
    br = _Brackets(bare)
    lines = code.split("\n")
    consts, others = {}, set()
    decls_all = _js_decls(bare, br)
    decl_pos = {pos for _, _, pos in decls_all}
    for kw, name, pos in decls_all:
        if kw == "const":
            consts.setdefault(name, []).append(pos)
        else:
            others.add(name)
    for m in _JS_PARAMS.finditer(bare):
        for grp in m.groups():
            others.update(_JS_IDENT.findall(grp or ""))
    writes = {}
    for m in _JS_WRITE.finditer(bare):
        name = m.group(1) or m.group(2) or m.group(3)
        if name in consts:
            writes.setdefault(name, []).append(m.start(1) if m.group(1) else m.start(2) if m.group(2) else m.start())
    issues = []
    for name, decls in consts.items():
        if len(decls) != 1 or name in others or name not in writes:
            continue                                 # même nom dans une autre portée : on ne devine pas
        start, end = decls[0], br.block_end(decls[0])
        for w in writes[name]:
            if not start < w < end or w in decl_pos:
                continue                             # hors du bloc de la constante, ou la déclaration elle-même
            if bare[max(0, w - 12):w].rstrip().endswith(("const", "let", "var", "static")) or br.in_class_body(w):
                continue                             # champ de classe « nom = valeur »
            dline = bare.count("\n", 0, start) + 1
            uline = bare.count("\n", 0, w) + 1
            src = lines[dline - 1]
            fixed = re.sub(r"\bconst(\s+%s\b)" % re.escape(name), r"let\1", src, count=1)
            issues.append(Issue(dline, f"« {name} » est déclarée avec const, mais le code la modifie ligne {uline + off} "
                                       "(ça plante à l'exécution)", "Remplace const par let sur cette ligne.",
                                kind="runtime", fix_line=fixed if fixed != src else None))
            break
    return issues + _js_todos(lines, off)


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
_TAG = re.compile(r"<([a-zA-Z][\w-]*)\b([^<>]*)>")
_ID_ATTR = re.compile(r"""\bid\s*=\s*["']([^"']+)["']""", re.I)
_ID_SET = re.compile(r"""\.id\s*=\s*["']([\w-]+)["']|setAttribute\(\s*["']id["']\s*,\s*["']([\w-]+)["']""")
_ID_REF = re.compile(r"""getElementById\(\s*["']([\w-]+)["']|querySelector(?:All)?\(\s*["']#([\w-]+)["']""")
_LIKE = [(re.compile(r"input|saisie|texte?|champ|prompt|entree|entry|question|message$|msg$|query"),
          lambda tag, a: tag in ("input", "textarea") and _attr(a, "type") not in ("button", "submit", "checkbox", "radio")),
         (re.compile(r"btn|bouton|button|envoy|send|submit"),
          lambda tag, a: tag == "button" or (tag == "input" and _attr(a, "type") in ("button", "submit"))),
         (re.compile(r"messages|chat|discussion|conversation|historique|history|liste|list|zone|sortie|output|log"),
          lambda tag, a: tag in ("ul", "ol", "div", "section", "main"))]


_HANDLER = re.compile(r"""\bon\w+\s*=\s*["']\s*(?:return\s+)?([A-Za-z_$][\w$]*)\s*\(""", re.I)
_JS_GLOBALS = {"alert", "confirm", "prompt", "setTimeout", "setInterval", "clearTimeout", "fetch", "print", "open",
               "close", "scrollTo", "parseInt", "parseFloat", "Number", "String", "Boolean", "encodeURIComponent"}


def _attr(attrs: str, name: str) -> Optional[str]:
    m = re.search(r"""\b%s\s*=\s*["']([^"']*)["']""" % name, attrs, re.I)
    return m.group(1).strip().lower() if m else None


def _add_id(line: str, tag: str, ident: str) -> Optional[str]:
    m = re.search(r"<%s\b" % re.escape(tag), line)
    return None if not m else line[:m.end()] + f' id="{ident}"' + line[m.end():]


_ROLE_PROP = [("input", r"value|select\(|focus\("),
              ("output", r"textContent|innerHTML|innerText|appendChild|append\(|prepend\(|insertAdjacentHTML|scrollTop|scrollHeight|children"),
              ("button", r"addEventListener\(\s*['\"]click|onclick|disabled"),
              ("form", r"addEventListener\(\s*['\"]submit|onsubmit|reset\(")]
_ROLE_OK = {"input": _LIKE[0][1], "button": _LIKE[1][1], "form": lambda t, a: t == "form",
            "output": lambda t, a: t not in ("input", "textarea", "button", "select", "form")}


def _ref_role(bare: str, ref: re.Match) -> Optional[str]:
    """Ce que le script fait de l'élément : 'input' (.value), 'output' (.textContent, appendChild...),
    'button' (clic) ou 'form' (submit). Plus fiable que son nom."""
    props = r"\s*\.\s*(?:%s)" % "|".join(p for _, p in _ROLE_PROP)
    m = re.match(r"\s*\)?" + props, bare[ref.end():ref.end() + 80])
    left = bare[max(0, ref.start() - 60):ref.start()]
    v = re.search(r"([A-Za-z_$][\w$]*)\s*=\s*(?:document\s*\.\s*)?$", left)
    near = bare[ref.end():ref.end() + 800]
    for role, pat in _ROLE_PROP:
        direct = r"\s*\)?\s*\.\s*(?:%s)" % pat
        if (m and re.match(direct, bare[ref.end():ref.end() + 80])) or \
                (v and re.search(r"\b%s\s*\.\s*(?:%s)" % (re.escape(v.group(1)), pat), near)):
            return role
    return None


def _missing_id(code: str, lines: List[str], elements: list, ids: set, ref: str, line: int,
                role: Optional[str] = None) -> Issue:
    """Un id utilisé par le script n'existe pas : on trouve la cause et, si elle est sûre, la ligne corrigée."""
    close = difflib.get_close_matches(ref, sorted(ids)[:2000], 1, 0.8)   # vraie faute de frappe seulement
    src = lines[line - 1] if 1 <= line <= len(lines) else ""
    low = ref.lower()
    # le type d'élément attendu : d'après l'usage dans le script, sinon d'après le nom
    want = _ROLE_OK.get(role) if role else next((ok for pat, ok in _LIKE[:2] if pat.search(low)), None)
    if close and want:
        # « message » ressemble à « messages », mais si le script lit .value et que « messages » est un <p>,
        # ce n'est pas le bon élément
        tag = next(((t, a) for t, a, _ in elements if _attr(a, "id") == close[0].lower()), None)
        if tag and not want(*tag):
            close = []
    if close:                                   # simple faute de frappe : on corrige le nom dans le script
        fixed = re.sub(r"""(['"])(#?)%s\1""" % re.escape(ref), lambda m: m.group(1) + m.group(2) + close[0] + m.group(1),
                       src, count=1)
        return Issue(line, f"l'élément « {ref} » n'existe pas dans la page",
                     f"Utilise l'id « {close[0]} » qui existe dans la page.", kind="dom",
                     fix_line=fixed if fixed != src else None)
    free = [e for e in elements if not _attr(e[1], "id")]
    groups = [[e for e in free if (low in (_attr(e[1], "class") or "").split() or _attr(e[1], "name") == low)
               and (not want or want(e[0], e[1]))]]
    if role == "output":
        groups.append([e for e in free if _LIKE[2][1](e[0], e[1]) and _LIKE[2][0].search((_attr(e[1], "class") or "").lower())])
    elif want:
        groups.append([e for e in free if want(e[0], e[1])])
    else:
        groups += [[e for e in free if ok(e[0], e[1])] for pat, ok in _LIKE if pat.search(low)]
    for g in groups:
        if len(g) == 1:                         # un seul élément possible : on lui donne l'id attendu
            tag, _, el_line = g[0]
            fixed = _add_id(lines[el_line - 1], tag, ref)
            if fixed:
                return Issue(el_line, f"le script (ligne {line}) cherche l'id « {ref} », mais cette balise <{tag}> n'a pas d'id",
                             f'Ajoute id="{ref}" à cette balise.', kind="dom", fix_line=fixed)
    # l'élément n'a jamais été écrit : un champ de saisie manquant s'ajoute juste avant l'unique bouton (et inversement)
    inputs = [e for e in elements if _LIKE[0][1](e[0], e[1])]
    buttons = [e for e in elements if _LIKE[1][1](e[0], e[1])]
    is_input = role == "input" or (role is None and _LIKE[0][0].search(low))
    is_button = role == "button" or (role is None and _LIKE[1][0].search(low))
    if is_input and not inputs and len(buttons) == 1:
        at, new = buttons[0][2], f'<input type="text" id="{ref}" placeholder="Écris ton message...">'
    elif is_button and not buttons and len(inputs) == 1:
        at, new = inputs[0][2] + 1, f'<button id="{ref}">Envoyer</button>'
    else:
        return Issue(line, f"l'élément « {ref} » n'existe pas dans la page",
                     f'Ajoute un élément avec id="{ref}" dans la page.', kind="dom")
    near = lines[min(at, len(lines)) - 1]
    new = near[: len(near) - len(near.lstrip())] + new
    return Issue(at, f"le script (ligne {line}) utilise l'élément « {ref} », mais il n'existe pas dans la page",
                 "Ajoute-le.", kind="dom", fix_line=new, insert=True)


_CLS_REF = re.compile(r"""querySelector\(\s*["']\.([\w-]+)["']\s*\)""")
_CLS_ATTR = re.compile(r"""\bclass(?:Name)?\s*=\s*["'`]([^"'`]*)["'`]""", re.I)
_CLS_ADD = re.compile(r"""classList\.(?:add|toggle)\(([^)]*)\)""")


def _classes(code: str) -> set:
    """Toutes les classes de la page, y compris celles posées par le script (classList.add, className, gabarits)."""
    out = set()
    for m in _CLS_ATTR.finditer(code):
        out.update(m.group(1).split())
    for m in _CLS_ADD.finditer(code):
        out.update(re.findall(r"""["']([\w-]+)["']""", m.group(1)))
    return out


def _add_class(line: str, tag: str, cls: str) -> Optional[str]:
    m = re.search(r"<%s\b[^>]*" % re.escape(tag), line)
    if not m:
        return None
    seg = m.group(0)
    c = re.search(r"""\bclass\s*=\s*(["'])""", seg, re.I)
    if c:
        new = seg[:c.end()] + cls + " " + seg[c.end():]
    else:
        new = f'<{tag} class="{cls}"' + seg[len(tag) + 1:]
    return line[:m.start()] + new + line[m.end():]


def _missing_class(lines: List[str], elements: list, cls: str, line: int, role: Optional[str]) -> Issue:
    """querySelector('.x') sans balise de classe x : il renvoie null et le script plante dès qu'il s'en sert."""
    low = cls.lower()
    want = _ROLE_OK.get(role) if role else next((ok for pat, ok in _LIKE if pat.search(low)), None)
    cands = [e for e in elements if e[0] not in ("html", "head", "body", "meta", "link", "title", "style", "script")
             and want and want(e[0], e[1])]
    if role == "output":
        cands = [e for e in cands if _LIKE[2][1](e[0], e[1])]
    if len(cands) == 1:
        tag, _, el_line = cands[0]
        fixed = _add_class(lines[el_line - 1], tag, cls)
        if fixed:
            return Issue(el_line, f"le script (ligne {line}) cherche la classe « {cls} », mais cette balise <{tag}> ne l'a pas "
                                  "(querySelector renvoie null et le script plante)",
                         f'Ajoute la classe « {cls} » à cette balise.', kind="dom", fix_line=fixed)
    return Issue(line, f"aucune balise n'a la classe « {cls} » : querySelector renvoie null et le script plante",
                 f"Ajoute class=\"{cls}\" à la bonne balise.", kind="dom")


def _guarded(bare: str, ref: re.Match) -> bool:
    """getElementById(...) suivi de ?. , ou rangé dans une variable testée (if (!el), el &&, !!el, el ?.)."""
    after = bare[ref.end():ref.end() + 4]
    if re.match(r"[\s\S]?\)?\s*\?\.", after):
        return True
    left = bare[max(0, ref.start() - 60):ref.start()]
    v = re.search(r"(?:const|let|var)?\s*([A-Za-z_$][\w$]*)\s*=\s*(?:document\s*\.\s*)?$", left)
    if not v:
        return False
    n = re.escape(v.group(1))
    near = bare[ref.end():ref.end() + 400]
    return bool(re.search(r"if\s*\(\s*!?\s*%s\b|\b%s\s*(?:&&|\?\.|\?\s)|!!\s*%s\b|\b%s\s*[!=]==?\s*null" % (n, n, n, n), near))


_WIRED = re.compile(r"addEventListener\s*\(|\.on(?:click|submit|key\w+|input|change)\s*=")
_SUBMIT_HEAD = re.compile(r"""addEventListener\(\s*['"]submit['"]\s*,\s*(?:(?:async\s+)?function\s*[\w$]*\s*\(\s*([\w$]*)\s*\)|"""
                          r"""(?:async\s*)?\(\s*([\w$]*)\s*\)\s*=>|(?:async\s+)?([\w$]+)\s*=>)\s*\{""")


def js_wired(js_bare: str) -> bool:
    """Le script réagit-il à un clic, un envoi, une touche... ? (sinon les boutons ne font rien)"""
    return bool(_WIRED.search(js_bare))


def _check_wiring(code: str, lines: List[str], elements: list, scripts: list, line_of) -> List[Issue]:
    """Ce que « fonctionnelle » veut dire pour une page : le bouton fait quelque chose, et l'envoi
    du formulaire ne recharge pas la page (ce qui effacerait aussitôt le message affiché)."""
    out = []
    interactive = [e for e in elements if e[0] in ("button", "form") or (e[0] == "input" and _attr(e[1], "type") in ("submit", "button"))]
    js = "\n".join(bare for _, bare, _ in scripts)
    handlers = any(_HANDLER.search(e[1]) for e in elements)
    if interactive and not handlers and not js_wired(js):
        end = re.search(r"</body\s*>", code, re.I)
        at = line_of(end.start()) if end else len(lines) + 1
        what = "aucun <script>" if not scripts else "un <script> qui ne réagit jamais au clic"
        out.append(Issue(at, f"la page a un <{interactive[0][0]}> (ligne {interactive[0][2]}) mais {what} : "
                             "il ne fait rien quand on clique", "Ajoute le <script> qui le fait marcher.",
                         kind="no_script", insert=True))
        return out
    forms = [e for e in elements if e[0] == "form"]
    if not forms or "preventDefault" in js or any(re.search(r"onsubmit\s*=\s*[\"']\s*return\s+false", e[1], re.I) for e in forms):
        return out
    raw = "\n".join(body for body, _, _ in scripts)       # les noms d'événements sont des chaînes : texte brut
    for body, bare, off in scripts:
        m = _SUBMIT_HEAD.search(body)
        if m and bare[m.start():m.start() + 16] == body[m.start():m.start() + 16]:   # pas dans un commentaire
            ln = off + bare.count("\n", 0, m.start()) + 1
            src = lines[ln - 1]
            param = m.group(1) or m.group(2) or m.group(3) or "event"
            head = re.compile(r"""(addEventListener\(\s*['"]submit['"]\s*,\s*)(.*?\{)""")
            hm = head.search(src)
            fixed = None
            if hm:
                h = hm.group(2)
                if not (m.group(1) or m.group(2) or m.group(3)):
                    h = re.sub(r"\(\s*\)", f"({param})", h, count=1)
                fixed = src[:hm.start(2)] + h + f" {param}.preventDefault();" + src[hm.end(2):]
            out.append(Issue(ln, "à l'envoi du formulaire la page se recharge et efface le message",
                             f"Ajoute {param}.preventDefault(); au début de la fonction.", kind="reload", fix_line=fixed))
            return out
    # clic sur un bouton d'envoi placé dans un <form> : le formulaire part et recharge la page
    spans = [(line_of(m.start()), line_of(m.end())) for m in re.finditer(r"<form\b.*?</form\s*>", code, re.S | re.I)]
    if re.search(r"""addEventListener\(\s*['"]click|\.onclick\s*=""", raw):
        for tag, attrs, ln in elements:
            if tag == "button" and _attr(attrs, "type") in (None, "submit") and any(a <= ln <= b for a, b in spans):
                src = lines[ln - 1]
                if re.search(r"""\btype\s*=\s*["']submit["']""", src, re.I):
                    fixed = re.sub(r"""\btype\s*=\s*["']submit["']""", 'type="button"', src, count=1, flags=re.I)
                else:
                    fixed = re.sub(r"<button\b", '<button type="button"', src, count=1)
                out.append(Issue(ln, "ce bouton est dans un <form> : un clic envoie le formulaire, ce qui recharge "
                                     "la page et efface le message", 'Mets type="button" sur ce bouton.', kind="reload",
                                 fix_line=fixed if fixed != src else None))
                return out
    return out


MAX_SCRIPTS = 8          # au-delà, les <script> suivants ne sont pas lancés dans node (coût borné)
MAX_ISSUES = 12


async def _check_html_page(code: str) -> List[Issue]:
    """Page web complète : balises, JavaScript des <script> (lignes exactes dans le fichier),
    accolades des <style>, et éléments utilisés par le script mais absents de la page.
    Chaque étape est linéaire et bornée : une page piégée ne peut pas bloquer le serveur."""
    issues = _check_html(code)
    lines = code.split("\n")
    nl = [i for i, c in enumerate(code) if c == "\n"]          # position -> numéro de ligne par bisect

    def line_of(pos: int) -> int:
        return bisect.bisect_left(nl, pos) + 1

    skip = []
    for m in _STYLE.finditer(code):
        skip.append(m.span())
        if len(skip) <= MAX_SCRIPTS:
            for it in _check_brackets(m.group(1)):
                it.line += line_of(m.start(1)) - 1
                issues.append(it)
    scripts, external = [], False
    for m in _SCRIPT.finditer(code):
        skip.append(m.span())
        attrs = m.group(1).lower()
        if "src=" in attrs:
            external = True
            continue
        if "type=" in attrs and "javascript" not in attrs and "module" not in attrs:
            continue
        body = m.group(2)
        scripts.append((body, _js_blank(body), line_of(m.start(2)) - 1))
    skip.sort()
    starts = [a for a, _ in skip]

    def skipped(pos: int) -> bool:
        k = bisect.bisect_right(starts, pos) - 1
        return k >= 0 and skip[k][0] < pos < skip[k][1]

    elements = [(t.group(1).lower(), t.group(2), line_of(t.start())) for t in _TAG.finditer(code) if not skipped(t.start())]
    ids = set(_ID_ATTR.findall(code)) | {a or b for a, b in _ID_SET.findall(code)}
    if not external:
        issues.extend(_check_wiring(code, lines, elements, scripts, line_of))
    if scripts and not external:
        js = "\n".join(bare for _, bare, _ in scripts)
        defined = set(re.findall(r"\bfunction\s+([A-Za-z_$][\w$]*)", js)) | {d[1] for d in _js_decls(js)}
        defined |= set(re.findall(r"\bwindow\.([A-Za-z_$][\w$]*)\s*=", js))
        names = sorted(defined)[:2000]
        missing = set()
        for tag, attrs, el_line in elements:
            for h in _HANDLER.finditer(attrs):
                fn = h.group(1)
                if fn in defined or fn in _JS_GLOBALS or fn in missing or len(issues) >= MAX_ISSUES:
                    continue
                missing.add(fn)
                close = difflib.get_close_matches(fn, names, 1, 0.8)
                src = lines[el_line - 1]
                fixed = re.sub(r"(\bon\w+\s*=\s*[\"']\s*)%s\(" % re.escape(fn), lambda m: m.group(1) + close[0] + "(", src,
                               count=1) if close else src
                issues.append(Issue(el_line, f"la fonction « {fn}() » appelée par cette balise n'existe pas dans le script",
                                    f"Tu voulais sûrement « {close[0]}() »." if close else "Écris cette fonction dans le <script>.",
                                    kind="dom", fix_line=fixed if fixed != src else None))
    seen = set()
    classes = _classes(code)
    for k, (body, bare, off) in enumerate(scripts):
        if k < MAX_SCRIPTS:
            issues.extend(await _check_js(body, off))
        for r in _ID_REF.finditer(body):
            ref = r.group(1) or r.group(2)
            if ref in ids or ref in seen or len(issues) >= MAX_ISSUES:
                continue
            seen.add(ref)
            it = _missing_id(code, lines, elements, ids, ref, off + body.count("\n", 0, r.start()) + 1, _ref_role(bare, r))
            if it.fix_line is None and _guarded(bare, r):
                it.severity = "warning"          # le code vérifie que l'élément existe avant de s'en servir
            issues.append(it)
        for r in _CLS_REF.finditer(body):
            cls = r.group(1)
            if cls in classes or "." + cls in seen or len(issues) >= MAX_ISSUES or bare[r.start():r.start() + 5] != "query":
                continue
            seen.add("." + cls)
            it = _missing_class(lines, elements, cls, off + body.count("\n", 0, r.start()) + 1, _ref_role(bare, r))
            if it.fix_line is None and _guarded(bare, r):
                it.severity = "warning"
            issues.append(it)
    return issues[:MAX_ISSUES]


LANG_ALIASES = {"py": "python", "python3": "python", "js": "javascript", "node": "javascript", "mjs": "javascript",
                "ts": "typescript", "htm": "html", "sh": "bash", "shell": "bash",
                "c++": "cpp", "cs": "csharp", "c#": "csharp", "json5": "json"}
CHECKED_LANGS = {"python", "javascript", "json", "html", "css", "java", "c", "cpp", "csharp", "typescript", "php",
                 "rust", "go", "kotlin", "swift", "dart"}


def checkable(lang: str) -> bool:
    """Le vérificateur sait-il contrôler ce langage ? (sinon on ne prétend pas l'avoir vérifié)"""
    return norm_lang(lang) in CHECKED_LANGS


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
