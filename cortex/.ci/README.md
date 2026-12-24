# Budget ESLint

Depuis le dossier cortex :

```sh
node --test .ci/check-lint.test.mjs
node .ci/check-lint.mjs
```

Le budget reste défini dans lint-budget. Les diagnostics ordinaires sont admis dans ce budget ; une erreur d’exécution, un rapport invalide ou une erreur fatale bloque le contrôle. Les tests utilisent des résultats simulés, sans réseau ni dépendance ESLint réelle ; le deuxième appel vérifie le vrai projet.

# Images de base

`pull-official.sh <image:tag>` tire une image officielle Docker depuis la première source qui répond (miroir AWS, miroir Google, Docker Hub), avec trois essais par source, et la nomme comme sur Docker Hub. Le job `ci` s'en sert pour le Postgres des tests. Le job `docker` ne s'en sert pas : le Dockerfile nomme sa base (miroir AWS, épinglée par son condensé, voir `DEPLOY.md` § 1) et la CI construit exactement ce que l'hébergeur construira.

`node-image-digest.sh` lit le condensé du tag `node:22-slim` sur Docker Hub et sur le miroir AWS, sans Docker, et écrit la ligne `ARG NODE_IMAGE` à recopier dans le Dockerfile quand on monte la base.

# CI locale et tests rapides

La CI GitHub ne joue à chaque PR que typecheck, lint et les tests de `tests-rapides.txt` (forfait Actions gratuit). Le reste tourne sur la machine de dev, sur la tête de la PR :

```sh
npm run ci:local                 # tout, commentaire « CI locale : OK/KO » sur la PR + statut ci-locale exigé par main
npm run ci:local -- --sans-e2e   # pour itérer ; --sans-commentaire pour ne rien poster
```

`scripts/ci-local.sh` démarre un Postgres temporaire (Homebrew, port libre, effacé à la fin), vide l'environnement de la session (clés, fournisseur LLM, base) et remplace la CLI `claude` par `/usr/bin/false`. Les tests unitaires tournent en parallèle, sauf ceux de `tests-en-serie.txt` et ceux qui utilisent le vrai Postgres, rejoués ensuite un par un. Le reporter `duree-tests.mjs` écrit la durée de chaque fichier dans `.ci-local/<sha>-<date>/durees-tests.json`.

Le commentaire n'est « valable » que si l'arbre était propre et le sha égal à la tête de la PR ; sinon il porte un avertissement.

`node .ci/tests-rapides.mjs .ci-local/<run>/durees-tests.json` régénère `tests-rapides.txt` : les fichiers sans échec ni dépendance système (Postgres réel, poppler, tesseract, tectonic, Python…), du plus rapide au plus lent, dans un budget de 45 s mesurées.
