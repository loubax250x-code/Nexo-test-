"""Base de données SQLite (un seul fichier, data/nexo.db).

Toutes les requêtes passent par des paramètres liés (`?`) : aucune donnée venant
d'un utilisateur n'est jamais collée dans du SQL, donc pas d'injection SQL possible.
"""
from __future__ import annotations

import sqlite3
import threading
from contextlib import contextmanager
from pathlib import Path
from typing import Any, Iterable, List, Optional

SCHEMA = """
CREATE TABLE IF NOT EXISTS identities (
    id TEXT PRIMARY KEY,
    created_at INTEGER NOT NULL,
    ip_tag TEXT,
    last_seen INTEGER,
    last_ip_tag TEXT
);
CREATE TABLE IF NOT EXISTS accounts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    seed TEXT UNIQUE NOT NULL,
    identity TEXT UNIQUE,
    username TEXT NOT NULL,
    email TEXT DEFAULT '',
    avatar TEXT,
    pass_hash TEXT,
    user_info TEXT DEFAULT '',
    created_at INTEGER NOT NULL,
    client_created_at INTEGER,
    updated_at INTEGER,
    last_seen INTEGER,
    messages INTEGER DEFAULT 0,
    ip_tag TEXT
);
CREATE TABLE IF NOT EXISTS requests (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    ts INTEGER NOT NULL,
    day TEXT NOT NULL,
    month TEXT NOT NULL,
    model TEXT NOT NULL,
    effort TEXT,
    endpoint TEXT,
    identity TEXT,
    account_id INTEGER,
    status TEXT NOT NULL,
    ms INTEGER,
    tokens INTEGER DEFAULT 0
);
CREATE INDEX IF NOT EXISTS requests_ts ON requests(ts);
CREATE INDEX IF NOT EXISTS requests_day ON requests(day);
CREATE TABLE IF NOT EXISTS events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    ts INTEGER NOT NULL,
    type TEXT NOT NULL,
    text TEXT NOT NULL,
    pseudo TEXT,
    identity TEXT,
    account_id INTEGER,
    data TEXT
);
CREATE INDEX IF NOT EXISTS events_type ON events(type, id);
CREATE TABLE IF NOT EXISTS reports (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    ts INTEGER NOT NULL,
    identity TEXT,
    account_id INTEGER,
    pseudo TEXT,
    message TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'open'
);
CREATE TABLE IF NOT EXISTS bans (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    created_at INTEGER NOT NULL,
    ends_at INTEGER NOT NULL,
    target_type TEXT NOT NULL,
    target TEXT NOT NULL,
    message TEXT,
    source TEXT NOT NULL,
    pseudo TEXT,
    lifted_at INTEGER,
    grp TEXT
);
CREATE INDEX IF NOT EXISTS bans_target ON bans(target_type, target);
CREATE TABLE IF NOT EXISTS modchat (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    ts INTEGER NOT NULL,
    identity TEXT NOT NULL,
    ban_id INTEGER,
    sender TEXT NOT NULL,
    text TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS modchat_identity ON modchat(identity);
CREATE TABLE IF NOT EXISTS warnings (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    ts INTEGER NOT NULL,
    identity TEXT NOT NULL,
    text TEXT NOT NULL,
    delivered_at INTEGER
);
CREATE TABLE IF NOT EXISTS annonces (
    id TEXT PRIMARY KEY,
    created_at INTEGER NOT NULL,
    title TEXT NOT NULL,
    text TEXT,
    image TEXT,
    active INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE IF NOT EXISTS annonce_views (
    annonce_id TEXT NOT NULL,
    identity TEXT NOT NULL,
    pseudo TEXT,
    ts INTEGER NOT NULL,
    PRIMARY KEY (annonce_id, identity)
);
CREATE TABLE IF NOT EXISTS likes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    ts INTEGER NOT NULL,
    identity TEXT
);
CREATE TABLE IF NOT EXISTS samples (
    ts INTEGER PRIMARY KEY,
    mem_total INTEGER, mem_used INTEGER, ai_used INTEGER, swap_used INTEGER,
    cpu REAL, gpu REAL, temp_cpu REAL, temp_gpu REAL, loaded TEXT
);
CREATE TABLE IF NOT EXISTS kv (
    k TEXT PRIMARY KEY,
    v TEXT
);
"""


class DB:
    def __init__(self, path: Path | str):
        self.path = str(path)
        if self.path != ":memory:":
            Path(self.path).parent.mkdir(parents=True, exist_ok=True)
        self.conn = sqlite3.connect(self.path, check_same_thread=False, isolation_level=None, timeout=10)
        self.conn.row_factory = sqlite3.Row
        self.lock = threading.RLock()
        with self.lock:
            self.conn.execute("PRAGMA journal_mode=WAL")
            self.conn.execute("PRAGMA synchronous=NORMAL")
            self.conn.execute("PRAGMA foreign_keys=ON")
            self.conn.execute("PRAGMA secure_delete=ON")   # un compte supprimé est vraiment effacé du fichier
            self.conn.executescript(SCHEMA)
            self._migrate()

    def _migrate(self) -> None:
        """Ajoute les colonnes apparues après la première version (bases déjà créées)."""
        cols = {r[1] for r in self.conn.execute("PRAGMA table_info(bans)")}
        if "grp" not in cols:
            self.conn.execute("ALTER TABLE bans ADD COLUMN grp TEXT")

    def execute(self, sql: str, params: Iterable[Any] = ()) -> sqlite3.Cursor:
        with self.lock:
            return self.conn.execute(sql, tuple(params))

    def insert(self, sql: str, params: Iterable[Any] = ()) -> int:
        with self.lock:
            return int(self.conn.execute(sql, tuple(params)).lastrowid)

    def one(self, sql: str, params: Iterable[Any] = ()) -> Optional[dict]:
        with self.lock:
            r = self.conn.execute(sql, tuple(params)).fetchone()
        return dict(r) if r else None

    def all(self, sql: str, params: Iterable[Any] = ()) -> List[dict]:
        with self.lock:
            return [dict(r) for r in self.conn.execute(sql, tuple(params)).fetchall()]

    def scalar(self, sql: str, params: Iterable[Any] = (), default: Any = None) -> Any:
        with self.lock:
            r = self.conn.execute(sql, tuple(params)).fetchone()
        return r[0] if r and r[0] is not None else default

    @contextmanager
    def tx(self):
        with self.lock:
            self.conn.execute("BEGIN IMMEDIATE")
            try:
                yield self
                self.conn.execute("COMMIT")
            except BaseException:
                self.conn.execute("ROLLBACK")
                raise

    def kv_get(self, k: str, default: str | None = None) -> str | None:
        return self.scalar("SELECT v FROM kv WHERE k=?", (k,), default)

    def kv_set(self, k: str, v: str) -> None:
        self.execute("INSERT INTO kv(k, v) VALUES(?, ?) ON CONFLICT(k) DO UPDATE SET v=excluded.v", (k, v))

    def close(self) -> None:
        with self.lock:
            self.conn.close()
