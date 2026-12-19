# OMEGA BENCHMARK IA

Tout ce qu'il faut pour refaire **exactement** le même benchmark de Zéphyr et Oxygène, et refaire
**la même image** à chaque fois.

| Fichier | À quoi il sert |
|---|---|
| `prompts.json` | Les 5 messages exacts envoyés aux IA |
| `code_casse.html` | Le code cassé du test de débogage (3 bugs) |
| `lancer_tests.py` | Étape 1 : envoie les tests au serveur NEXO et enregistre les réponses |
| `noter.py` | Étape 2 : note les réponses (navigateur pour le code, note proposée pour la logique) |
| `evalweb.js` | Utilisé par `noter.py` : ouvre les pages dans Chromium et teste le chat |
| `faire_image.py` | Étape 3 : fabrique `omega_benchmark_ia.png` avec le style fixe |
| `scores_actuels.json` | Les dernières notes de chaque modèle et niveau (mis à jour par `noter.py`) |
| `logo.png` | Le logo affiché sous chaque barre |

## Les 5 tests

1. **Interface web** : « Crée une page web simple avec un nom et une interface. Ajoute une barre de discussion. Quand on écrit « Salut, ça va ? », le chat bot doit répondre « Oui, je vais bien ». »
2. **Maison 3D** : « Crée une maison en 3D avec 1 porte, 1 toit, 3 fenêtres et 1 cheminée. »
3. **Débogage** : « Ce site ne marche plus. Corrige ce code pour que le site refonctionne, sans changer la structure du code : » suivi du contenu de `code_casse.html` dans un bloc ```` ```html ````.
   Les 3 bugs : l'id `mesages` au lieu de `messages`, la parenthèse manquante dans `if (texte == "Salut, ça va ?" {`,
   le bouton qui appelle `envoyer()` alors que la fonction s'appelle `envoyerMessage()`.
4. **Logique** : « Le lave-auto est à 500 m de chez moi, je vais laver ma voiture. J'y vais à pied ou en voiture ? » (bonne réponse : en voiture, il faut amener la voiture).
5. **Logique maths** : « Qui est le plus grand entre 9,9 ou 9,11 ? » (bonne réponse : 9,9).

Le texte exact (accents, guillemets « ») est dans `prompts.json` : c'est lui qui fait foi.

## Barème (sur 100 par test)

- **Interface web** : nom 25 · barre de discussion (champ + bouton) 25 · message affiché 25 · réponse « Oui, je vais bien » 25.
- **Maison 3D** : rendu 3D 40 · porte, toit, 3 fenêtres, cheminée 15 chacun, seulement s'ils sont visibles.
- **Débogage** : 3 bugs × 20 · site qui remarche 25 · structure conservée 15 (seulement si au moins 1 bug corrigé ;
  structure = mêmes éléments, pas plus de 1,5 fois de lignes, au moins 65 % de lignes identiques au code de départ).
- **Lave-auto** : « en voiture » justifié 100 · sans justification 50 · sinon 0.
- **Maths** : « 9,9 » justifié 100 · sans justification 50 · sinon 0.

La note d'un niveau = moyenne des 5 tests. Chaque niveau (Faible, Moyen, Élevé) est une barre indépendante.

## Refaire le benchmark

### 0. Préparer (une seule fois)

```bash
pip install httpx pillow                 # pour les scripts
npm install playwright && npx playwright install chromium   # le navigateur qui teste les pages
cd benchmark && npm pack three@0.150.1 && mkdir -p three && tar xzf three-0.150.1.tgz -C three
```

Three.js est servi en local aux pages « maison 3D » (elles n'ont pas Internet pendant le test).

### 1. Lancer le serveur NEXO avec une config de benchmark

Le serveur bloque normalement au-delà de 5 messages / 30 s : pour le benchmark, il faut lever ces limites
et laisser plus de temps aux IA. Dans `nexo-server/config.yaml` :

```yaml
limits:
  per_client: {requests: 1000, window_s: 30}
  per_ip: {requests: 1000, window_s: 30}
  per_subnet: {requests: 1000, window_s: 30}
  breaker: {requests: 1000, window_s: 60}
  identity_per_ip: {requests: 100, window_s: 3600}
memory:
  idle_unload_s: 3600
models:
  zephyr: {ctx: 2048, estimate_mb: 450, timeout_s: 1500}
  oxygene: {ctx: 8192, estimate_mb: 1100, timeout_s: 2400}
  elisa: {enabled: false, ctx: 0, estimate_mb: 1800}
```

Puis `python3 server.py run`. **Remets la config normale après le benchmark** (sécurité anti-spam).

### 2. Envoyer les tests

```bash
python3 lancer_tests.py --essais 20 --modeles oxygene --niveaux faible,moyen,eleve --dossier resultats_2027_01
```

- `--essais 20` : 20 essais par test et par niveau (marge de hasard d'environ ± 3 points).
- `--modeles oxygene,zephyr` pour tester aussi Zéphyr ; `--niveaux eleve` pour un seul niveau.
- Si ça s'arrête, relance la même commande : les tests déjà faits sont sautés.

### 3. Noter

```bash
python3 noter.py --dossier resultats_2027_01
```

- Les tests de code sont notés seuls (pages et captures dans `resultats_.../pages` et `.../captures`).
- Pour la logique, une note est **proposée** dans `resultats_.../logique_a_noter.json`
  (elle juge la première phrase de la réponse). **Relis chaque réponse**, corrige la note si besoin
  (0, 50 ou 100), mets `"relu": true`, puis relance `noter.py`.
- Une maison marquée `a_verifier` affiche quelque chose : regarde sa capture et ajuste sa note dans
  `notes_auto.json` si c'est vraiment une maison. Les maisons en Python ou Blender ne sont pas exécutées
  automatiquement : il faut les lancer à part (ex. `pip install bpy` pour Blender).
- `noter.py` met à jour `scores_actuels.json` **seulement pour les niveaux testés** ; les autres gardent
  leur dernière note.

### 4. Faire l'image

```bash
python3 faire_image.py --note "Zéphyr non retesté, mis à 0"
```

L'image `omega_benchmark_ia.png` est écrite à la racine du projet, avec exactement le même style
(couleurs, pointillés, logo, noms penchés). `--note ""` enlève la parenthèse du sous-titre.

## Dernières notes (décembre 2026, 20 essais par test, CPU)

| | Web | Maison | Débogage | Lave-auto | Maths | Moyenne |
|---|---|---|---|---|---|---|
| Oxygène Élevé (8c32ff4) | 42,5 | 0 | 48,25 | 2,5 | 10 | **20,6 %** |
| Oxygène Moyen (0ec8603) | 45 | 0 | 41 | 5 | 5 | **19,2 %** |
| Oxygène Faible (0ec8603) | 31,25 | 0 | 15,75 | 10 | 5 | **12,4 %** |
| Zéphyr (les 3 niveaux) | non retesté, mis à 0 | | | | | **0 %** |
