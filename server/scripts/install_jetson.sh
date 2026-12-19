#!/usr/bin/env bash
# Installation du serveur NEXO sur le Jetson Orin Nano (JetPack 7, Ubuntu 24.04, mode headless).
#
#   git clone https://github.com/loubax250x-code/Nexo-test-.git
#   cd Nexo-test-/server
#   sudo bash scripts/install_jetson.sh
#
# Le script peut être relancé sans risque (mise à jour du code, rien n'est effacé).
# Les modèles se téléchargent ensuite tout seuls au premier démarrage du serveur (une seule fois).
set -euo pipefail

PREFIX=/opt/nexo
SRC_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
LLAMA_COMMIT="${LLAMA_COMMIT:-e922afc6eaafefa3aafe1ef5a806643171b46841}"   # version testée
# Roues PyTorch NVIDIA pour Jetson. Vérifie l'adresse pour ta version de JetPack sur https://pypi.jetson-ai-lab.io
TORCH_INDEX="${TORCH_INDEX:-}"

say() { printf '\n\033[1;36m==> %s\033[0m\n' "$*"; }
warn() { printf '\033[1;33m[!] %s\033[0m\n' "$*"; }

if [[ $EUID -ne 0 ]]; then
  echo "Lance ce script avec sudo : sudo bash scripts/install_jetson.sh"; exit 1
fi

say "Paquets système"
apt-get update -y
apt-get install -y --no-install-recommends git cmake build-essential python3-venv python3-dev \
  ca-certificates curl nodejs
timedatectl set-timezone Europe/Paris || true

say "Utilisateur système « nexo » (sans mot de passe, sans shell)"
if ! id nexo >/dev/null 2>&1; then
  useradd --system --home-dir "$PREFIX" --no-create-home --shell /usr/sbin/nologin nexo
fi
for g in video render; do getent group "$g" >/dev/null && usermod -aG "$g" nexo; done   # accès au GPU

say "Code du serveur -> $PREFIX/server"
mkdir -p "$PREFIX/server"
# le code appartient à root (le serveur ne peut pas se modifier lui-même), les données à nexo
rsync_like() { tar -C "$SRC_DIR" --exclude=./data --exclude=./config.yaml --exclude='*/__pycache__' -cf - . | tar -C "$PREFIX/server" -xf -; }
rsync_like
chown -R root:root "$PREFIX/server"
chmod -R go-w "$PREFIX/server"
mkdir -p "$PREFIX/server/data"
chown nexo:nexo "$PREFIX/server/data"
chmod 700 "$PREFIX/server/data"

if [[ ! -f "$PREFIX/server/config.yaml" ]]; then
  cp "$PREFIX/server/config.example.yaml" "$PREFIX/server/config.yaml"
fi
chown root:nexo "$PREFIX/server/config.yaml"
chmod 640 "$PREFIX/server/config.yaml"

say "llama.cpp (moteur de ZÉPHYR et OXYGÈNE)"
if [[ ! -d "$PREFIX/llama.cpp/.git" ]]; then
  git clone https://github.com/ggml-org/llama.cpp.git "$PREFIX/llama.cpp"
fi
git -C "$PREFIX/llama.cpp" fetch --depth 1 origin "$LLAMA_COMMIT" || git -C "$PREFIX/llama.cpp" fetch origin
git -C "$PREFIX/llama.cpp" checkout -q "$LLAMA_COMMIT"
CUDA_FLAGS=(-DGGML_CUDA=OFF)
if [[ -x /usr/local/cuda/bin/nvcc ]]; then
  export PATH=/usr/local/cuda/bin:$PATH
  CUDA_FLAGS=(-DGGML_CUDA=ON -DCMAKE_CUDA_ARCHITECTURES=87)      # 87 = Orin
else
  warn "nvcc introuvable : llama.cpp sera compilé sans GPU (plus lent). Installe « nvidia-jetpack » puis relance."
fi
cmake -S "$PREFIX/llama.cpp" -B "$PREFIX/llama.cpp/build" -DCMAKE_BUILD_TYPE=Release -DLLAMA_CURL=OFF \
  -DLLAMA_BUILD_TESTS=OFF -DLLAMA_BUILD_EXAMPLES=OFF "${CUDA_FLAGS[@]}"
cmake --build "$PREFIX/llama.cpp/build" --config Release -j "$(nproc)" --target llama-server llama-quantize

say "Environnement Python"
if [[ ! -x "$PREFIX/venv/bin/python" ]]; then
  python3 -m venv "$PREFIX/venv"
fi
PIP="$PREFIX/venv/bin/pip"
"$PIP" install --upgrade pip wheel
"$PIP" install -r "$PREFIX/server/requirements.txt"

say "PyTorch (pour ELISA)"
if ! "$PREFIX/venv/bin/python" -c "import torch" 2>/dev/null; then
  if [[ -n "$TORCH_INDEX" ]] && "$PIP" install torch --index-url "$TORCH_INDEX"; then
    :
  else
    warn "Roue PyTorch GPU non installée (TORCH_INDEX vide ou introuvable) : installation de la version CPU."
    warn "ELISA marchera, mais plus lentement. Pour le GPU : sudo TORCH_INDEX=<adresse> bash scripts/install_jetson.sh"
    "$PIP" install torch
  fi
fi
"$PIP" install -r "$PREFIX/server/requirements-image.txt"
"$PREFIX/venv/bin/python" -c "import torch; print('PyTorch', torch.__version__, '| GPU :', torch.cuda.is_available())" || true

say "Service systemd"
install -m 644 "$PREFIX/server/deploy/nexo.service" /etc/systemd/system/nexo.service
systemctl daemon-reload
systemctl enable nexo.service
systemctl restart nexo.service

sleep 4
if curl -fsS http://127.0.0.1:8600/health >/dev/null; then
  say "Le serveur NEXO tourne sur http://127.0.0.1:8600"
else
  warn "Le serveur ne répond pas encore. Regarde : journalctl -u nexo -n 80"
fi

cat <<EOF

  Téléchargement des modèles : automatique au premier démarrage (suivi : journalctl -u nexo -f)
  Jeton administrateur (pour le site Analytique) :
      sudo cat $PREFIX/server/data/ADMIN_TOKEN.txt
  Nouveau jeton si besoin :
      sudo -u nexo $PREFIX/venv/bin/python -m nexo admin-token --reset --config $PREFIX/server/config.yaml
  Tunnel Cloudflare : voir $PREFIX/server/deploy/cloudflared-config.example.yml

EOF
