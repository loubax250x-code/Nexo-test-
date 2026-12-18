"""Anti-spam : fenêtres glissantes, disjoncteur global, compteur de récidive.

Tout est en mémoire (très rapide). Le nombre de clés suivies est plafonné pour
qu'un attaquant ne puisse pas remplir la RAM en changeant d'adresse à chaque requête.
"""
from __future__ import annotations

import threading
import time
from collections import OrderedDict, deque
from typing import Deque, Iterable, List, Optional, Tuple

from ..settings import Window


class SlidingWindow:
    def __init__(self, max_keys: int = 200_000):
        self._b: "OrderedDict[str, Deque[float]]" = OrderedDict()
        self._max = max_keys
        self._lock = threading.Lock()

    def _bucket(self, key: str, window: float, now: float) -> Deque[float]:
        d = self._b.get(key)
        if d is None:
            d = deque()
            self._b[key] = d
            if len(self._b) > self._max:
                self._b.popitem(last=False)
        else:
            self._b.move_to_end(key)
        cut = now - window
        while d and d[0] <= cut:
            d.popleft()
        return d

    def check(self, items: Iterable[Tuple[str, Window]], now: Optional[float] = None) -> Tuple[bool, float, str]:
        """Vérifie plusieurs limites d'un coup. Si toutes passent, la requête est comptée partout.
        Renvoie (autorisé, secondes à attendre, clé qui bloque)."""
        now = time.monotonic() if now is None else now
        items = list(items)
        with self._lock:
            buckets: List[Tuple[Deque[float], Window, str]] = []
            for key, w in items:
                d = self._bucket(key, w.window_s, now)
                if len(d) >= w.requests:
                    return False, max(0.5, d[0] + w.window_s - now), key
                buckets.append((d, w, key))
            for d, _, _ in buckets:
                d.append(now)
        return True, 0.0, ""

    def count(self, key: str, window: float, now: Optional[float] = None) -> int:
        now = time.monotonic() if now is None else now
        with self._lock:
            return len(self._bucket(key, window, now))

    def reset(self) -> None:
        with self._lock:
            self._b.clear()


class Breaker:
    """Disjoncteur : au-delà de N requêtes lourdes par fenêtre, le serveur se met en pause."""

    def __init__(self, limit: Window, cooldown_s: float):
        self.limit = limit
        self.cooldown = cooldown_s
        self._hits: Deque[float] = deque()
        self._open_until = 0.0
        self.reason = ""
        self._lock = threading.Lock()

    def remaining(self, now: Optional[float] = None) -> float:
        now = time.monotonic() if now is None else now
        return max(0.0, self._open_until - now)

    def trip(self, seconds: float, reason: str, now: Optional[float] = None) -> None:
        now = time.monotonic() if now is None else now
        with self._lock:
            self._open_until = max(self._open_until, now + seconds)
            self.reason = reason
            self._hits.clear()

    def record(self, now: Optional[float] = None) -> bool:
        """Compte une requête lourde acceptée. Renvoie True si cette requête fait sauter le disjoncteur."""
        now = time.monotonic() if now is None else now
        with self._lock:
            cut = now - self.limit.window_s
            while self._hits and self._hits[0] <= cut:
                self._hits.popleft()
            if len(self._hits) >= self.limit.requests:
                self._open_until = now + self.cooldown
                self.reason = "breaker"
                self._hits.clear()
                return True
            self._hits.append(now)
            return False

    def load(self, now: Optional[float] = None) -> int:
        now = time.monotonic() if now is None else now
        with self._lock:
            cut = now - self.limit.window_s
            return sum(1 for t in self._hits if t > cut)


class Strikes:
    """Compte les blocages anti-spam : trop de blocages rapprochés = bannissement temporaire."""

    def __init__(self, window_s: float, max_keys: int = 100_000):
        self.window = window_s
        self._sw = SlidingWindow(max_keys)

    def add(self, key: str, now: Optional[float] = None) -> int:
        now = time.monotonic() if now is None else now
        self._sw.check([(key, Window(requests=10 ** 9, window_s=self.window))], now)
        return self._sw.count(key, self.window, now)

    def reset(self) -> None:
        self._sw.reset()
