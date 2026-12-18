"""Téléchargement des modèles (une seule fois) + conversion en Q8.

- Reprise automatique si la connexion coupe (en-tête Range).
- Vérification SHA-256 de chaque fichier (refus si l'empreinte ne correspond pas).
- Écriture atomique : un fichier n'apparaît sous son vrai nom qu'une fois vérifié.
- Une fois prêt, un fichier state.json marque le modèle : au prochain démarrage,
  rien n'est retéléchargé.
"""
from __future__ import annotations

import hashlib
import json
import logging
import os
import shutil
import subprocess
import sys
import threading
import time
from pathlib import Path
from typing import Callable, Dict, Optional

import httpx

from .registry import MODELS, ModelSpec, RemoteFile

log = logging.getLogger("nexo.download")

HF = "https://huggingface.co"
CHUNK = 1 << 20


class DownloadError(RuntimeError):
    pass


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for block in iter(lambda: f.read(CHUNK * 4), b""):
            h.update(block)
    return h.hexdigest()


class ModelStore:
    """Sait où sont les modèles sur le disque et dans quel état ils sont."""

    def __init__(self, data_dir: Path):
        self.root = Path(data_dir) / "models"
        self.root.mkdir(parents=True, exist_ok=True)
        self.progress: Dict[str, dict] = {k: {"state": "absent", "pct": 0.0, "detail": ""} for k in MODELS}
        self._lock = threading.Lock()

    def dir(self, key: str) -> Path:
        return self.root / key

    def state(self, key: str) -> dict:
        p = self.dir(key) / "state.json"
        try:
            return json.loads(p.read_text())
        except Exception:
            return {}

    def is_ready(self, key: str) -> bool:
        st = self.state(key)
        spec = MODELS[key]
        if not st.get("ready") or st.get("revision") != spec.revision:
            return False
        final = self.dir(key) / spec.final
        return final.exists() and final.stat().st_size == st.get("final_size", -1)

    def final_path(self, key: str) -> Path:
        return self.dir(key) / MODELS[key].final

    def set_progress(self, key: str, state: str, pct: float = 0.0, detail: str = "") -> None:
        with self._lock:
            self.progress[key] = {"state": state, "pct": round(pct, 1), "detail": detail}

    def snapshot(self) -> Dict[str, dict]:
        with self._lock:
            out = {k: dict(v) for k, v in self.progress.items()}
        for k in out:
            if self.is_ready(k):
                out[k] = {"state": "ready", "pct": 100.0, "detail": ""}
        return out


def _download_one(client: httpx.Client, spec: ModelSpec, rf: RemoteFile, dest: Path,
                  on_bytes: Callable[[int], None], attempts: int = 6) -> None:
    if dest.exists() and dest.stat().st_size == rf.size and sha256_file(dest) == rf.sha256:
        on_bytes(rf.size)
        return
    dest.parent.mkdir(parents=True, exist_ok=True)
    part = dest.with_name(dest.name + ".part")
    url = f"{HF}/{spec.repo}/resolve/{spec.revision}/{rf.path}"
    last_err: Optional[Exception] = None
    for attempt in range(attempts):
        have = part.stat().st_size if part.exists() else 0
        if have > rf.size:
            part.unlink()
            have = 0
        headers = {"Range": f"bytes={have}-"} if have else {}
        try:
            with client.stream("GET", url, headers=headers) as r:
                if r.status_code == 416:      # déjà complet
                    pass
                elif r.status_code == 200:
                    have = 0
                    mode = "wb"
                elif r.status_code == 206:
                    mode = "ab"
                else:
                    raise DownloadError(f"HTTP {r.status_code} pour {rf.path}")
                if r.status_code != 416:
                    on_bytes(have)
                    with open(part, mode) as f:
                        for chunk in r.iter_bytes(CHUNK):
                            f.write(chunk)
                            on_bytes(len(chunk))
                            if f.tell() > rf.size:
                                raise DownloadError(f"{rf.path} : plus gros que prévu")
            if part.stat().st_size != rf.size:
                raise DownloadError(f"{rf.path} incomplet ({part.stat().st_size}/{rf.size})")
            digest = sha256_file(part)
            if digest != rf.sha256:
                part.unlink(missing_ok=True)
                raise DownloadError(f"{rf.path} : empreinte SHA-256 incorrecte ({digest[:12]}…), fichier refusé")
            os.replace(part, dest)
            return
        except (httpx.HTTPError, OSError, DownloadError) as e:
            last_err = e
            log.warning("téléchargement %s (essai %d/%d) : %s", rf.path, attempt + 1, attempts, e)
            if isinstance(e, DownloadError) and "SHA-256" in str(e) and attempt >= 1:
                break
            time.sleep(min(30, 2 ** attempt))
    raise DownloadError(f"échec du téléchargement de {rf.path} : {last_err}")


def _free_mb(path: Path) -> int:
    return shutil.disk_usage(path).free // (1 << 20)


def prepare_model(store: ModelStore, key: str, quantize_bin: str, image_python: str,
                  keep_sources: bool = False) -> None:
    """Télécharge + convertit un modèle. Ne fait rien s'il est déjà prêt."""
    spec = MODELS[key]
    if store.is_ready(key):
        store.set_progress(key, "ready", 100)
        return
    mdir = store.dir(key)
    mdir.mkdir(parents=True, exist_ok=True)
    total = sum(f.size for f in spec.files)
    need_mb = total * 2 // (1 << 20) + 200
    if _free_mb(mdir) < need_mb:
        raise DownloadError(f"pas assez de place disque pour {spec.name} ({need_mb} Mo nécessaires)")

    done = {"n": 0}

    def on_bytes(n: int) -> None:
        done["n"] += n
        store.set_progress(key, "downloading", 100.0 * done["n"] / max(1, total), spec.name)

    store.set_progress(key, "downloading", 0, spec.name)
    headers = {"User-Agent": "nexo-server/3"}
    with httpx.Client(follow_redirects=True, timeout=httpx.Timeout(60, read=120), headers=headers) as client:
        for rf in spec.files:
            _download_one(client, spec, rf, mdir / (rf.dest or rf.path), on_bytes)

    # ---- conversion Q8 ----
    if spec.convert == "quantize_q8":
        store.set_progress(key, "converting", 100, "conversion en Q8_0")
        src = mdir / spec.files[0].dest
        out = mdir / spec.final
        tmp = out.with_name(out.name + ".tmp")
        cmd = [quantize_bin, str(src), str(tmp), "Q8_0"]
        log.info("quantification : %s", " ".join(cmd))
        r = subprocess.run(cmd, capture_output=True, text=True, timeout=3600)
        if r.returncode != 0 or not tmp.exists():
            raise DownloadError("llama-quantize a échoué : " + (r.stderr or r.stdout)[-800:])
        os.replace(tmp, out)
        if not keep_sources:
            src.unlink(missing_ok=True)
    elif spec.convert == "image_q8":
        store.set_progress(key, "converting", 100, "conversion en Q8 (int8)")
        py = image_python or sys.executable
        env = {"PATH": os.environ.get("PATH", "/usr/bin:/bin"), "PYTHONPATH": str(Path(__file__).resolve().parents[2]),
               "HOME": str(mdir), "HF_HUB_OFFLINE": "1", "TRANSFORMERS_OFFLINE": "1", "DIFFUSERS_OFFLINE": "1"}
        r = subprocess.run([py, "-s", "-m", "nexo.workers.image_worker", "--convert", str(mdir)],
                           capture_output=True, text=True, timeout=3600, env=env,
                           cwd=str(Path(__file__).resolve().parents[2]))
        if r.returncode != 0:
            raise DownloadError("conversion Q8 d'Elisa impossible : " + (r.stderr or r.stdout)[-1200:])
        if not keep_sources:
            for rf in spec.files:
                if rf.path.endswith(".safetensors"):
                    (mdir / rf.path).unlink(missing_ok=True)

    final = mdir / spec.final
    if not final.exists():
        raise DownloadError(f"{spec.name} : fichier final introuvable après conversion")
    state = {"ready": True, "revision": spec.revision, "final": spec.final,
             "final_size": final.stat().st_size, "final_sha256": sha256_file(final),
             "prepared_at": int(time.time())}
    (mdir / "state.json").write_text(json.dumps(state, indent=2))
    store.set_progress(key, "ready", 100)
    log.info("%s prêt (%s Mo)", spec.name, final.stat().st_size // (1 << 20))


def prepare_all(store: ModelStore, enabled: Dict[str, bool], quantize_bin: str, image_python: str,
                on_event: Optional[Callable[[str, str, dict], None]] = None) -> None:
    """Prépare tous les modèles activés, l'un après l'autre. Une erreur sur un modèle n'empêche pas les autres."""
    for key in ("zephyr", "oxygene", "elisa"):
        if not enabled.get(key, True):
            continue
        if store.is_ready(key):
            store.set_progress(key, "ready", 100)
            continue
        t0 = time.time()
        try:
            if on_event:
                on_event("model_download", f"Téléchargement de {MODELS[key].name}…", {"model": key})
            prepare_model(store, key, quantize_bin, image_python)
            if on_event:
                on_event("model_ready", f"{MODELS[key].name} est prêt (installé en {int(time.time() - t0)} s)", {"model": key})
        except Exception as e:  # noqa: BLE001
            log.exception("préparation de %s", key)
            store.set_progress(key, "error", 0, str(e)[:300])
            if on_event:
                on_event("model_error", f"{MODELS[key].name} : {str(e)[:200]}", {"model": key})
