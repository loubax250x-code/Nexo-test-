"""Extraction des fichiers de code dans une réponse d'IA, et utilitaires de lignes."""
from __future__ import annotations

import re
from dataclasses import dataclass
from typing import List, Tuple

from .codecheck import norm_lang

_FENCE = re.compile(r"```[ \t]*([\w+#.\-]*)[ \t]*(?:[:\s][ \t]*([\w./\-]+\.\w{1,8}))?[ \t]*\n(.*?)(?:\n?```|\Z)", re.S)
DEFAULT_NAMES = {"python": "main.py", "javascript": "script.js", "html": "index.html", "css": "style.css",
                 "json": "data.json", "bash": "script.sh", "java": "Main.java", "c": "main.c", "cpp": "main.cpp",
                 "typescript": "main.ts", "php": "index.php", "rust": "main.rs", "go": "main.go", "sql": "requete.sql",
                 "csharp": "Program.cs", "kotlin": "Main.kt", "swift": "main.swift", "dart": "main.dart",
                 "lua": "main.lua", "ruby": "main.rb", "yaml": "config.yaml", "markdown": "notes.md"}
EXT_LANG = {"py": "python", "js": "javascript", "html": "html", "htm": "html", "css": "css", "json": "json",
            "sh": "bash", "java": "java", "c": "c", "cpp": "cpp", "ts": "typescript", "php": "php", "rs": "rust",
            "go": "go", "sql": "sql", "cs": "csharp", "kt": "kotlin", "swift": "swift", "dart": "dart", "lua": "lua",
            "rb": "ruby", "yaml": "yaml", "yml": "yaml", "md": "markdown", "txt": "text"}


@dataclass
class CodeFile:
    name: str
    lang: str
    code: str

    def lines(self) -> List[str]:
        return self.code.split("\n")


def _safe_name(name: str) -> str:
    name = name.split("/")[-1].split("\\")[-1]
    name = re.sub(r"[^\w.\- ]", "", name).strip()[:60]
    return name


def extract(text: str) -> Tuple[str, List[CodeFile]]:
    """Renvoie (texte hors code, fichiers)."""
    files: List[CodeFile] = []
    used = set()
    seen = set()   # les petits modèles répètent parfois le même bloc : on ne le garde qu'une fois

    def repl(m: re.Match) -> str:
        lang = norm_lang(m.group(1) or "")
        name = _safe_name(m.group(2) or "")
        code = (m.group(3) or "").rstrip("\n")
        if not code.strip():
            return ""
        same = re.sub(r"\s+", " ", code).strip()
        if same in seen:
            return ""
        seen.add(same)
        first = code.split("\n", 1)[0].strip()
        fm = re.match(r"^(?:#|//|<!--|/\*)\s*(?:fichier|file)?\s*:?\s*([\w\-]+\.\w{1,8})\s*(?:-->|\*/)?$", first, re.I)
        if not name and fm:
            name = _safe_name(fm.group(1))
        if name and not lang:
            lang = EXT_LANG.get(name.rsplit(".", 1)[-1].lower(), "")
        if lang in ("", "text") and re.match(r"\s*<(!doctype html|html)\b", code, re.I):
            lang = "html"
        if not lang:
            lang = "text"
        if not name:
            name = DEFAULT_NAMES.get(lang, "code.txt")
        base, k = name, 2
        while name in used:
            stem, _, ext = base.rpartition(".")
            name = f"{stem}_{k}.{ext}" if stem else f"{base}_{k}"
            k += 1
        used.add(name)
        files.append(CodeFile(name, lang, code))
        return ""

    rest = _FENCE.sub(repl, text or "")
    rest = re.sub(r"\n{3,}", "\n\n", rest).strip()
    return rest, files


def numbered(code: str, start: int = 1, end: int = 0) -> str:
    lines = code.split("\n")
    end = end or len(lines)
    return "\n".join(f"{i:>3} | {lines[i - 1]}" for i in range(max(1, start), min(len(lines), end) + 1))


def replace_line(code: str, line_no: int, new: str) -> str:
    lines = code.split("\n")
    if 1 <= line_no <= len(lines):
        lines[line_no - 1] = new
    return "\n".join(lines)


def insert_line(code: str, before: int, new: str) -> str:
    lines = code.split("\n")
    lines.insert(max(0, min(len(lines), before - 1)), new)
    return "\n".join(lines)


def import_position(code: str) -> int:
    """Ligne (1-indexée) où insérer un import : après le shebang, la docstring et les imports existants."""
    lines = code.split("\n")
    pos = 0
    i = 0
    if lines and lines[0].startswith("#!"):
        i = pos = 1
    while i < len(lines):
        s = lines[i].strip()
        if s.startswith(("import ", "from ")):
            pos = i + 1
        elif s and not s.startswith("#") and pos:
            break
        elif s and not s.startswith("#") and not s.startswith(('"""', "'''")):
            break
        i += 1
    return pos + 1
