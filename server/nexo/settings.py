"""Réglages du serveur, lus depuis config.yaml (voir config.example.yaml).

Toutes les valeurs ont un défaut raisonnable : un config.yaml vide suffit.
Une clé inconnue fait échouer le démarrage (évite les fautes de frappe silencieuses).
"""
from __future__ import annotations

import os
from pathlib import Path
from typing import Dict, List, Optional

import yaml
from pydantic import BaseModel, ConfigDict, Field

SERVER_DIR = Path(__file__).resolve().parent.parent


class _Strict(BaseModel):
    model_config = ConfigDict(extra="forbid")


class ServerCfg(_Strict):
    host: str = "127.0.0.1"          # jamais 0.0.0.0 : seul cloudflared (local) doit pouvoir entrer
    port: int = 8600
    data_dir: str = str(SERVER_DIR / "data")
    timezone: str = "Europe/Paris"
    # Origines autorisées (CORS) pour le site et pour le site Analytique
    site_origins: List[str] = ["https://nexoagi.fr", "https://www.nexoagi.fr", "https://loubax250x-code.github.io"]
    admin_origins: List[str] = ["https://loubax250x-code.github.io"]
    # Faire confiance à l'en-tête CF-Connecting-IP (seulement si la connexion vient de 127.0.0.1 = cloudflared)
    trust_cloudflare: bool = True
    log_level: str = "info"


class Window(_Strict):
    requests: int
    window_s: float


class LimitsCfg(_Strict):
    # Requêtes "lourdes" (messages aux IA) : 5 par 30 s par appareil
    per_client: Window = Window(requests=5, window_s=30)
    # Même limite côté adresse IP (plusieurs appareils / onglets) et sous-réseau
    per_ip: Window = Window(requests=8, window_s=30)
    per_subnet: Window = Window(requests=24, window_s=30)
    # Actions (signalement, compte, like, chat de ban...) par appareil
    actions_per_client: Window = Window(requests=10, window_s=30)
    # Requêtes légères (annonce, poll de modération) par IP
    light_per_ip: Window = Window(requests=60, window_s=60)
    # Toutes requêtes confondues, par IP (anti-flood)
    flood_per_ip: Window = Window(requests=120, window_s=60)
    # Disjoncteur global : plus de 20 requêtes lourdes en 1 min -> pause de 10 s
    breaker: Window = Window(requests=20, window_s=60)
    breaker_cooldown_s: float = 10
    # Création d'identité / de compte par IP
    identity_per_ip: Window = Window(requests=6, window_s=3600)
    accounts_per_ip: Window = Window(requests=3, window_s=3600)
    accounts_per_subnet: Window = Window(requests=10, window_s=3600)
    # Escalade : 3 blocages en 10 min -> bannissement auto de 10 min
    strikes_before_ban: int = 3
    strike_window_s: float = 600
    auto_ban_s: float = 600
    # Tailles maximales
    max_body_bytes: int = 2_500_000      # pièce jointe image incluse
    max_small_body_bytes: int = 65_536
    max_message_chars: int = 4000
    max_attachment_chars: int = 12_000
    max_history_messages: int = 40
    # File d'attente des générations
    max_concurrent_generations: int = 2
    max_queue: int = 8
    admin_fail_before_lock: int = 5
    admin_lock_s: float = 900


class MemoryCfg(_Strict):
    ai_budget_mb: int = 6656            # 6,5 Go pour toutes les IA
    trip_cooldown_s: float = 60         # dépassement -> serveur coupé 1 min
    sample_interval_s: float = 5
    idle_unload_s: float = 180          # IA "éteinte" après 3 min sans requête
    history_keep_days: int = 30


class ModelCfg(_Strict):
    enabled: bool = True
    variant: str = "default"                # zephyr : "default" (Fyrra-Elia 200M) ou "qwen3" (Qwen3-0.6B)
    idle_unload_s: Optional[float] = None   # remplace memory.idle_unload_s pour ce modèle
    ctx: int = 2048
    estimate_mb: int = 512                  # estimation avant chargement (budget mémoire)
    timeout_s: float = 180


class LlamaCfg(_Strict):
    server_bin: str = "/opt/nexo/llama.cpp/build/bin/llama-server"
    quantize_bin: str = "/opt/nexo/llama.cpp/build/bin/llama-quantize"
    gpu_layers: int = 99                  # tout sur le GPU du Jetson (mémoire unifiée)
    threads: int = 4
    start_timeout_s: float = 90


class ImageCfg(_Strict):
    python: str = ""                      # python du venv (vide = celui du serveur)
    device: str = "auto"                  # auto | cuda | cpu
    translate_prompt: bool = True         # traduit le prompt FR -> EN avec Oxygène (Elisa ne lit que l'anglais)
    guidance: float = 4.0
    jpeg_quality: int = 92


class AdminCfg(_Strict):
    # Notification sur le téléphone (optionnel) : URL ntfy (ex. https://ntfy.sh/mon-sujet-secret-123)
    ntfy_url: str = ""
    notify_types: List[str] = ["account_created", "account_deleted", "report", "ban_chat", "auto_ban",
                               "breaker", "memory_trip", "admin_login_failed"]


class Settings(_Strict):
    server: ServerCfg = ServerCfg()
    limits: LimitsCfg = LimitsCfg()
    memory: MemoryCfg = MemoryCfg()
    llama: LlamaCfg = LlamaCfg()
    image: ImageCfg = ImageCfg()
    admin: AdminCfg = AdminCfg()
    models: Dict[str, ModelCfg] = Field(default_factory=lambda: {
        "zephyr": ModelCfg(ctx=2048, estimate_mb=450, timeout_s=120),
        "oxygene": ModelCfg(ctx=8192, estimate_mb=1100, timeout_s=300),
        "elisa": ModelCfg(ctx=0, estimate_mb=1800, timeout_s=240),
    })

    @property
    def data_path(self) -> Path:
        return Path(self.server.data_dir)

    def model_cfg(self, name: str) -> ModelCfg:
        return self.models.get(name) or ModelCfg()

    def idle_for(self, name: str) -> float:
        m = self.model_cfg(name)
        return m.idle_unload_s if m.idle_unload_s is not None else self.memory.idle_unload_s


def load_settings(path: Optional[str] = None) -> Settings:
    path = path or os.environ.get("NEXO_CONFIG") or str(SERVER_DIR / "config.yaml")
    raw = {}
    p = Path(path)
    if p.exists():
        raw = yaml.safe_load(p.read_text(encoding="utf-8")) or {}
    if not isinstance(raw, dict):
        raise ValueError(f"{path} : configuration invalide")
    # modèles : chaque champ absent du fichier garde sa valeur par défaut
    defaults = Settings().models
    user_models = raw.get("models") or {}
    merged = {k: v.model_dump() for k, v in defaults.items()}
    for k, v in user_models.items():
        base = merged.get(k, ModelCfg().model_dump())
        if k == "zephyr" and (v or {}).get("variant") == "qwen3":
            base.update(ctx=4096, estimate_mb=900)          # Qwen3-0.6B est un peu plus gros
        base.update(v or {})
        merged[k] = base
    raw["models"] = merged
    return Settings(**raw)
