"""Processus des IA (un par modèle), lancés à la demande et arrêtés quand ils dorment.

Isolation :
- llama-server écoute sur un SOCKET UNIX privé (dossier en 700), pas sur un port
  réseau : rien d'autre que le serveur NEXO ne peut lui parler.
- la clé d'accès est passée par un fichier en 600 (jamais visible dans `ps`).
- le worker d'images n'a aucun accès réseau : il parle par stdin/stdout.
- environnement vidé (aucune variable secrète transmise), groupe de processus à part,
  et mort automatique si le serveur principal meurt (PR_SET_PDEATHSIG).
- la sortie des IA n'est JAMAIS exécutée : c'est du texte, rien d'autre.
"""
from __future__ import annotations

import asyncio
import ctypes
import json
import logging
import os
import secrets
import signal
import sys
import time
from pathlib import Path
from typing import AsyncIterator, Optional

import httpx

log = logging.getLogger("nexo.workers")
SERVER_DIR = Path(__file__).resolve().parents[2]


def _pdeathsig() -> None:  # exécuté dans le processus enfant, juste avant exec
    try:
        libc = ctypes.CDLL("libc.so.6", use_errno=True)
        libc.prctl(1, signal.SIGKILL)       # PR_SET_PDEATHSIG
        libc.prctl(38, 1, 0, 0, 0)          # PR_SET_NO_NEW_PRIVS
    except Exception:  # noqa: BLE001
        pass


def _clean_env(extra: Optional[dict] = None) -> dict:
    keep = ("PATH", "LD_LIBRARY_PATH", "CUDA_HOME", "CUDA_VISIBLE_DEVICES", "LANG", "TZ")
    env = {k: os.environ[k] for k in keep if k in os.environ}
    env.setdefault("PATH", "/usr/local/bin:/usr/bin:/bin")
    env.update(extra or {})
    return env


class WorkerError(RuntimeError):
    pass


class BaseWorker:
    kind = "base"

    def __init__(self, key: str):
        self.key = key
        self.proc: Optional[asyncio.subprocess.Process] = None
        self.started_at = 0.0
        self.load_ms = 0

    @property
    def pid(self) -> Optional[int]:
        return self.proc.pid if self.proc else None

    def alive(self) -> bool:
        return self.proc is not None and self.proc.returncode is None

    async def stop(self) -> None:
        p = self.proc
        if not p or p.returncode is not None:
            return
        try:
            os.killpg(p.pid, signal.SIGTERM)
        except ProcessLookupError:
            return
        except PermissionError:
            p.terminate()
        try:
            await asyncio.wait_for(p.wait(), timeout=8)
        except asyncio.TimeoutError:
            try:
                os.killpg(p.pid, signal.SIGKILL)
            except ProcessLookupError:
                pass
            await p.wait()


class LlamaWorker(BaseWorker):
    kind = "llama"

    def __init__(self, key: str, model_path: Path, run_dir: Path, log_dir: Path, server_bin: str,
                 ctx: int, threads: int, gpu_layers: int, start_timeout: float):
        super().__init__(key)
        self.model_path = model_path
        self.run_dir = run_dir
        self.log_dir = log_dir
        self.server_bin = server_bin
        self.ctx, self.threads, self.gpu_layers = ctx, threads, gpu_layers
        self.start_timeout = start_timeout
        self.sock = run_dir / f"{key}.sock"
        self.client: Optional[httpx.AsyncClient] = None

    async def start(self) -> None:
        t0 = time.time()
        self.run_dir.mkdir(parents=True, exist_ok=True)
        os.chmod(self.run_dir, 0o700)
        self.sock.unlink(missing_ok=True)
        api_key = secrets.token_urlsafe(32)
        key_file = self.run_dir / f"{self.key}.key"
        fd = os.open(key_file, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
        with os.fdopen(fd, "w") as f:
            f.write(api_key + "\n")
        cmd = [self.server_bin, "-m", str(self.model_path), "--host", str(self.sock),
               "-c", str(self.ctx), "-np", "1", "-t", str(self.threads), "-ngl", str(self.gpu_layers),
               "--api-key-file", str(key_file), "--no-webui", "--cache-ram", "0", "--no-slots",
               "--timeout", "600", "--threads-http", "2"]
        self.log_dir.mkdir(parents=True, exist_ok=True)
        logf = open(self.log_dir / f"{self.key}.log", "ab")
        try:
            self.proc = await asyncio.create_subprocess_exec(
                *cmd, stdin=asyncio.subprocess.DEVNULL, stdout=logf, stderr=logf, env=_clean_env({"HOME": str(self.run_dir)}),
                cwd=str(self.run_dir), start_new_session=True, preexec_fn=_pdeathsig)
        finally:
            logf.close()
        transport = httpx.AsyncHTTPTransport(uds=str(self.sock))
        self.client = httpx.AsyncClient(transport=transport, base_url="http://llama",
                                        headers={"Authorization": f"Bearer {api_key}"},
                                        timeout=httpx.Timeout(10, read=600))
        deadline = time.time() + self.start_timeout
        while time.time() < deadline:
            if self.proc.returncode is not None:
                raise WorkerError(f"llama-server ({self.key}) s'est arrêté au démarrage (code {self.proc.returncode})")
            if self.sock.exists():
                try:
                    r = await self.client.get("/health")
                    if r.status_code == 200:
                        key_file.unlink(missing_ok=True)   # déjà lu par llama-server
                        self.started_at = time.time()
                        self.load_ms = int((time.time() - t0) * 1000)
                        return
                except httpx.HTTPError:
                    pass
            await asyncio.sleep(0.25)
        await self.stop()
        raise WorkerError(f"llama-server ({self.key}) ne répond pas après {self.start_timeout:.0f} s")

    async def stream(self, prompt: str, n_predict: int = 256, temperature: float = 0.7, top_p: float = 0.9,
                     repeat_penalty: float = 1.1, stop: Optional[list] = None, seed: int = -1,
                     top_k: int = 40) -> AsyncIterator[dict]:
        """Génère morceau par morceau. Chaque élément : {"content": str, "stop": bool, ...}."""
        if not self.client or not self.alive():
            raise WorkerError("modèle non chargé")
        body = {"prompt": prompt, "n_predict": int(n_predict), "temperature": float(temperature), "top_p": float(top_p),
                "top_k": int(top_k), "repeat_penalty": float(repeat_penalty), "stop": stop or [], "stream": True,
                "cache_prompt": True, "seed": int(seed)}
        async with self.client.stream("POST", "/completion", json=body) as r:
            if r.status_code != 200:
                txt = (await r.aread())[:300]
                raise WorkerError(f"llama-server HTTP {r.status_code}: {txt!r}")
            async for line in r.aiter_lines():
                if not line.startswith("data:"):
                    continue
                data = line[5:].strip()
                if not data or data == "[DONE]":
                    continue
                try:
                    ev = json.loads(data)
                except json.JSONDecodeError:
                    continue
                yield ev
                if ev.get("stop"):
                    break

    async def complete(self, prompt: str, **kw) -> tuple[str, int]:
        out, ntok = [], 0
        async for ev in self.stream(prompt, **kw):
            out.append(ev.get("content", ""))
            if ev.get("stop"):
                ntok = int(ev.get("tokens_predicted") or 0)
        return "".join(out), ntok

    async def stop(self) -> None:
        if self.client:
            await self.client.aclose()
            self.client = None
        await super().stop()
        self.sock.unlink(missing_ok=True)


class ImageWorker(BaseWorker):
    kind = "image"

    def __init__(self, key: str, model_dir: Path, log_dir: Path, python: str, device: str, threads: int,
                 start_timeout: float):
        super().__init__(key)
        self.model_dir = model_dir
        self.log_dir = log_dir
        self.python = python or sys.executable
        self.device, self.threads = device, threads
        self.start_timeout = start_timeout
        self._lock = asyncio.Lock()
        self.device_used = ""

    async def start(self) -> None:
        t0 = time.time()
        self.log_dir.mkdir(parents=True, exist_ok=True)
        logf = open(self.log_dir / f"{self.key}.log", "ab")
        try:
            self.proc = await asyncio.create_subprocess_exec(
                self.python, "-s", "-m", "nexo.workers.image_worker", "--serve", str(self.model_dir),
                "--device", self.device, "--threads", str(self.threads),
                stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE, stderr=logf,
                env=_clean_env({"HOME": str(self.model_dir), "PYTHONPATH": str(SERVER_DIR), "HF_HUB_OFFLINE": "1",
                                "PYTHONDONTWRITEBYTECODE": "1"}),
                cwd=str(SERVER_DIR), start_new_session=True, preexec_fn=_pdeathsig, limit=8 * 1024 * 1024)
        finally:
            logf.close()
        try:
            line = await asyncio.wait_for(self.proc.stdout.readline(), timeout=self.start_timeout)
        except asyncio.TimeoutError:
            await self.stop()
            raise WorkerError("Elisa ne démarre pas (délai dépassé)")
        try:
            msg = json.loads(line or b"{}")
        except json.JSONDecodeError:
            msg = {}
        if not msg.get("ready"):
            await self.stop()
            raise WorkerError("Elisa ne démarre pas : " + str(msg.get("error", "processus arrêté"))[:300])
        self.device_used = msg.get("device", "")
        self.started_at = time.time()
        self.load_ms = int((time.time() - t0) * 1000)

    async def generate(self, prompt: str, steps: int, seed: int, guidance: float, quality: int,
                       timeout: float) -> dict:
        if not self.alive():
            raise WorkerError("Elisa n'est pas chargée")
        async with self._lock:
            rid = secrets.token_hex(6)
            req = {"id": rid, "prompt": prompt, "steps": steps, "seed": seed, "guidance": guidance, "quality": quality}
            self.proc.stdin.write((json.dumps(req) + "\n").encode())
            await self.proc.stdin.drain()
            deadline = time.time() + timeout
            while True:
                left = deadline - time.time()
                if left <= 0:
                    await self.stop()          # bloquée : on la tue, elle sera relancée à la prochaine demande
                    raise WorkerError("Elisa a mis trop de temps")
                line = await asyncio.wait_for(self.proc.stdout.readline(), timeout=left)
                if not line:
                    raise WorkerError("Elisa s'est arrêtée pendant la génération")
                try:
                    msg = json.loads(line)
                except json.JSONDecodeError:
                    continue
                if msg.get("id") == rid:
                    return msg
