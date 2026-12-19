# Serveur NEXO 3 — IA locales sur Jetson Orin Nano

Le serveur qui fait tourner **ZÉPHYR**, **OXYGÈNE** et **ELISA** pour le site NEXO, avec la sécurité,
les comptes, la modération et les statistiques pour le site **Analytique**.

```
Téléphone / PC ──HTTPS──> Cloudflare ──tunnel──> cloudflared (Jetson) ──> 127.0.0.1:8600 (serveur NEXO)
                                                                              │
                                                     ┌────────────────────────┼─────────────────────┐
                                               llama-server             llama-server          worker image
                                               ZÉPHYR (Q8)              OXYGÈNE (Q8)          ELISA (Q8)
                                       (prise Unix privée, aucun port réseau, réveillés à la demande)
```

## Les IA

| IA | Modèle | Rôle | Faible | Moyen | Élevé |
|---|---|---|---|---|---|
| ZÉPHYR 1 | Fyrra-Elia-1-200M (Q8) | discussion | réponse directe | quelques phrases de réflexion, puis réponse | objectifs + réflexion + réponse + relecture et correction |
| OXYGÈNE 1 | Qwen2.5-Coder-0.5B-Instruct (Q8) | code | code direct, aucune vérification | objectifs + réflexion + code + relecture | objectifs + réflexion + code + **vérificateur réel** : chaque erreur est signalée à la ligne exacte avec sa cause, OXYGÈNE ne corrige **que cette ligne**, puis on revérifie |
| ELISA 1 | AuroraIMG2-100M (Q8 maison) | images 256×256 | 15 étapes | 30 étapes | 60 étapes |

- Téléchargement **automatique au premier démarrage, une seule fois**, depuis Hugging Face, à une version figée
  et vérifiée (empreinte SHA-256). Conversion en Q8 automatique.
- Chaque IA est **éteinte** tant que personne ne l'utilise : elle se réveille à la première demande
  (1 à 3 s) et se rendort après 3 minutes sans requête.
- Toutes les IA reçoivent la **date et l'heure exactes** (heure de Paris) dans leur prompt système.
- Les demandes d'images en français sont traduites en anglais par OXYGÈNE (ELISA ne lit que l'anglais).
- Ce que le vérificateur d'OXYGÈNE Élevé contrôle :
  - Python (compilation + pyflakes), JavaScript (`node --check`), JSON, HTML (balises), CSS, accolades des autres langages ;
  - pour une page web : le JavaScript des `<script>` et le CSS des `<style>` (lignes exactes du fichier),
    les `id`/classes utilisés par le script mais absents de la page, les `onclick` vers une fonction absente,
    un bouton qui ne fait rien (aucun script qui réagit au clic, `script.js` jamais écrit), un formulaire qui
    recharge la page, une `const` modifiée, un commentaire « ajoutez ici... » à la place du code.
  - Quand la correction est sûre (ex. ajouter l'id sur la balise), elle est faite directement sur cette ligne ;
    sinon OXYGÈNE réécrit seulement la ligne. Ce qu'il n'arrive pas à corriger est annoncé dans sa réponse,
    et il ne dit jamais « vérifié » pour un langage qu'il ne sait pas contrôler.
  - Mesure réelle (demande « petite interface de discussion NEXO », 5 essais chacun, testés dans un navigateur) :
    pages qui marchent **Faible 1/5, Élevé 3/5**. Les erreurs de logique (ex. le modèle choisit d'envoyer le
    message à une API qui n'existe pas) restent hors de portée d'un vérificateur et d'un modèle de 0,5 B.
- Prompts système modifiables depuis le site Analytique (sans redémarrer).

> **Conseil pour ZÉPHYR.** Fyrra-Elia-1-200M est très petit et répond souvent à côté (il dit par exemple
> « 2 + 4 = 5 »). Le serveur l'aide (heure, date, calculs et questions sur NEXO sont traités par un outil
> exact), mais pour de vraies conversations, la variante **Qwen3-0.6B** est bien meilleure en français.
> Pour l'activer : `models: zephyr: variant: qwen3` dans `config.yaml` (≈ 0,9 Go de mémoire).

## Mémoire : 6,5 Go maximum pour les IA

- Avant de réveiller une IA, le serveur vérifie qu'elle rentre dans les 6,5 Go ; sinon il éteint d'abord
  celles qui dorment.
- Surveillance chaque seconde : si les IA dépassent **6,5 Go** (deux mesures d'affilée), **toutes les IA
  sont coupées et le serveur ne répond plus pendant 1 minute**.
- Ordre de grandeur : ZÉPHYR ≈ 0,45 Go, OXYGÈNE ≈ 1,1 Go, ELISA ≈ 1,8 Go → les trois ensemble ≈ 3,4 Go.

## Anti-spam et sécurité

| Protection | Valeur |
|---|---|
| Messages par appareil | 5 / 30 s |
| Messages par adresse IP (plusieurs appareils) | 8 / 30 s |
| Messages par réseau (/24) | 24 / 30 s |
| Disjoncteur global | plus de 20 messages / minute → le serveur ne répond plus pendant 10 s |
| Récidive | 3 blocages en 10 min → bannissement automatique 10 min (appareil + réseau) |
| Création de comptes | 3 / heure par IP, 10 / heure par réseau |
| Anti-flood (toutes requêtes) | 120 / minute par IP |

- Le serveur n'écoute que sur `127.0.0.1` : seul le tunnel Cloudflare peut entrer (aucun port ouvert sur la box).
- Chaque appareil a un jeton signé (HMAC) ; un faux jeton est refusé.
- CORS strict : seul le site NEXO peut appeler l'API, seul le site Analytique peut appeler l'admin.
- Taille des requêtes limitée, lecture du corps avec délai maximum (anti-slowloris), méthodes HTTP filtrées,
  en-têtes de sécurité partout, pas de page de documentation exposée.
- **Les IA sont enfermées** : chaque modèle tourne dans son propre processus, sans réseau (prise Unix privée
  avec clé secrète), sans variables d'environnement du serveur, et meurt avec le serveur. Le code écrit par
  OXYGÈNE n'est **jamais exécuté** : il est seulement analysé, dans un processus séparé limité en mémoire et
  en temps.
- Injections dans les prompts neutralisées (faux jetons `<|im_start|>`, fausses lignes « Système : »…).
- Mots de passe hachés avec **scrypt** (irréversible) ; les adresses IP ne sont jamais stockées en clair.
- Service systemd verrouillé (utilisateur dédié sans droits, système en lecture seule, etc.).

## Installation sur le Jetson

1. JetPack en mode headless, connecté à internet.
2. Récupérer le code et lancer l'installation :
   ```bash
   git clone https://github.com/loubax250x-code/Nexo-test-.git
   cd Nexo-test-/server
   sudo bash scripts/install_jetson.sh
   ```
   Le script installe les paquets, crée l'utilisateur `nexo`, compile llama.cpp avec CUDA (Orin),
   installe Python et PyTorch, puis démarre le service `nexo`.
   Pour PyTorch avec le GPU, donne l'adresse des roues NVIDIA de ta version de JetPack
   (voir https://pypi.jetson-ai-lab.io) : `sudo TORCH_INDEX=<adresse> bash scripts/install_jetson.sh`.
   Sans elle, ELISA utilise le processeur (ça marche, plus lentement).
3. Suivre le premier démarrage (téléchargement des modèles : environ 2,3 Go, puis 1,1 Go sur le disque une fois en Q8) :
   ```bash
   journalctl -u nexo -f
   ```
4. Récupérer le jeton administrateur (pour le site Analytique) :
   ```bash
   sudo cat /opt/nexo/server/data/ADMIN_TOKEN.txt
   ```
   Nouveau jeton (l'ancien ne marche plus) :
   ```bash
   sudo -u nexo /opt/nexo/venv/bin/python -m nexo admin-token --reset --config /opt/nexo/server/config.yaml
   ```

## Tunnel Cloudflare

Exemple prêt à copier : `deploy/cloudflared-config.example.yml` (`api.nexoagi.fr` → `http://127.0.0.1:8600`).
Il contient aussi les réglages conseillés dans le tableau de bord Cloudflare (limitation de débit,
Bot Fight Mode, mode « Under Attack » en cas d'attaque). Aucun identifiant n'est nécessaire dans ce dépôt.

## Site Analytique

Dossier `../analytique/` (à publier avec GitHub Pages). Au premier lancement : adresse du serveur
(`https://api.nexoagi.fr`), jeton administrateur, et un **code de verrouillage** qui chiffre le jeton sur
le téléphone. On y voit : requêtes par jour / mois / heure, RAM partagée et limite de 6,5 Go, processeur,
GPU, températures, événements en direct (comptes créés ou supprimés, signalements, vues des nouveautés,
chats de ban, bans, incidents…), la liste des comptes, les signalements, les bans et le chat de ban,
les annonces et leurs vues, l'état des IA, les prompts système, la maintenance et la sécurité.

Les **mots de passe ne sont jamais affichés** : ils sont hachés (scrypt) et personne, même l'administrateur,
ne peut les relire. Pour un compte, tu vois son pseudo, son activité, et tu peux l'avertir, le bannir ou le
supprimer.

Notifications sur le téléphone même quand le site est fermé : installe l'appli **ntfy**, choisis un sujet
long et secret, et mets son adresse dans `admin: ntfy_url` du `config.yaml`.

## Configuration

Copier `config.example.yaml` en `config.yaml` (le script le fait). Tout ce qui n'est pas écrit garde sa
valeur par défaut (`nexo/settings.py`). Après une modification : `sudo systemctl restart nexo`.

## Commandes utiles

```bash
sudo systemctl status nexo           # état
journalctl -u nexo -n 100            # derniers messages
sudo systemctl restart nexo          # redémarrer
curl http://127.0.0.1:8600/health    # le serveur répond ?
```

## Tests

```bash
python3 -m venv .venv && .venv/bin/pip install -r requirements-dev.txt
.venv/bin/python -m pytest
```

83 tests : anti-spam (5/30 s, IP, réseau), disjoncteur (20/min → 10 s), ban automatique, jetons falsifiés,
CORS, tailles, injections de prompt, mémoire (6,5 Go → coupure 1 min, mise en veille, place mémoire),
comptes, signalements, annonces, bans et chat de ban, prompts, les trois niveaux de chaque IA et le
vérificateur de code. Ils utilisent de fausses IA instantanées ; le serveur a aussi été testé avec les
vrais modèles et le vrai site.
