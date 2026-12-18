"""Lancement du serveur NEXO.

    python -m nexo                     # démarre le serveur (télécharge les modèles au 1er lancement)
    python -m nexo download            # télécharge + convertit les modèles, puis s'arrête
    python -m nexo admin-token         # affiche le jeton admin du 1er lancement (s'il existe encore)
    python -m nexo admin-token --reset # crée un nouveau jeton admin (l'ancien ne marche plus)
"""
from __future__ import annotations

import argparse
import logging
import sys
from pathlib import Path


def main() -> None:
    ap = argparse.ArgumentParser(prog="nexo")
    ap.add_argument("command", nargs="?", default="serve", choices=["serve", "download", "admin-token"])
    ap.add_argument("--config", default=None)
    ap.add_argument("--reset", action="store_true")
    a = ap.parse_args()

    from .settings import load_settings
    settings = load_settings(a.config)
    logging.basicConfig(level=getattr(logging, settings.server.log_level.upper(), logging.INFO),
                        format="%(asctime)s %(levelname)s %(name)s : %(message)s")

    if a.command == "admin-token":
        from .security.secrets import load_or_create
        s, new = load_or_create(settings.data_path)
        if a.reset:
            tok = s.reset_admin()
            print(f"Nouveau jeton administrateur :\n\n  {tok}\n\n(copié aussi dans {settings.data_path}/ADMIN_TOKEN.txt)")
            return
        p = Path(settings.data_path) / "ADMIN_TOKEN.txt"
        if p.exists():
            print(p.read_text().strip())
            print(f"\nPense à supprimer {p} une fois le jeton enregistré dans le site Analytique.", file=sys.stderr)
        else:
            print("Le jeton n'est plus stocké. Utilise : python -m nexo admin-token --reset", file=sys.stderr)
        return

    if a.command == "download":
        from .models import registry
        from .models.download import ModelStore, prepare_all
        registry.select_variants({k: m.variant for k, m in settings.models.items() if m.variant != "default"})
        store = ModelStore(settings.data_path)
        prepare_all(store, {k: m.enabled for k, m in settings.models.items()}, settings.llama.quantize_bin,
                    settings.image.python, lambda t, text, d: print(text, flush=True))
        for k, v in store.snapshot().items():
            print(f"  {k:8s} {v['state']:12s} {v.get('detail', '')}")
        return

    import uvicorn
    from .app import create_app
    if settings.server.host not in ("127.0.0.1", "::1", "localhost"):
        logging.getLogger("nexo").warning("ATTENTION : le serveur écoute sur %s. Recommandé : 127.0.0.1 (seul cloudflared entre).",
                                          settings.server.host)
    app = create_app(settings)
    uvicorn.run(app, host=settings.server.host, port=settings.server.port, workers=1, proxy_headers=False,
                server_header=False, date_header=False, timeout_keep_alive=10, limit_concurrency=256,
                h11_max_incomplete_event_size=16 * 1024, log_level=settings.server.log_level, access_log=False)


if __name__ == "__main__":
    main()
