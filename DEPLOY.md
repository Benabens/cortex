# DEPLOY.md — Mettre Cortex en ligne (Railway), clic par clic

> Durée : ~45-60 min la première fois. Coût fixe : ~5 $/mois
> (Railway Hobby) + le coût API Anthropic (plafonné chaque mois par `SPEND_CAP_USD`).
> **Tout Stripe se fait d'abord en MODE TEST** (cartes factices) — la bascule
> live ne demande que le remplacement de 2 valeurs d'env
> ([docs/STRIPE-LIVE.md](docs/STRIPE-LIVE.md)).

## Ce qu'on déploie

UN conteneur (Dockerfile à la racine) = l'app Next.js **et** le worker de
génération (pompe de jobs au boot + process enfants), avec tectonic (LaTeX→PDF),
python3+matplotlib (figures), sqlite3 et poppler embarqués. À côté : un
Postgres managé (les données) et un volume persistant (PDFs, uploads, annales).
Au premier démarrage, `prod-boot` initialise le volume et migre les tenants.
Aucun contenu de cours n'est embarqué : chaque utilisateur crée ses cours et
importe ses propres documents.

**Garde-fous actifs en prod** : modèle **Sonnet** par défaut
(Opus refusé sans `LLM_ALLOW_OPUS=1`), coût de chaque appel loggé (table
`llm_usage`), **plafond global mensuel `SPEND_CAP_USD`** (kill-switch, e-mail
d'alerte à 80 % et à 100 %), génération
**derrière login** + **quota/jour** + **crédits payants**. Les inscriptions sont
ouvertes à tous, sauf lancement fermé (`INVITE_ONLY=1`, § 12).

---

## 0. Prérequis (comptes à créer, tous gratuits au départ)

| Compte | Sert à | URL |
|---|---|---|
| Railway | héberger le conteneur + Postgres + volume | railway.com |
| Anthropic Console | la clé API LLM (payante à l'usage) | console.anthropic.com |
| Resend | envoyer les magic-links de connexion | resend.com |
| Stripe | vendre les packs de crédits (mode test) | stripe.com |

---

## 1. Railway — le service

1. railway.com → **Login with GitHub**.
2. **New Project** → **Deploy from GitHub repo** → autorise Railway sur le
   dépôt → branche `main`.
3. Settings du service : builder **Dockerfile** (`Dockerfile` à la racine),
   healthcheck `/api/health` (timeout 300 s), redémarrage « On failure »
   (10 essais), **1 replica** (⚠ ne JAMAIS augmenter : la file de jobs est
   mono-conteneur par design — PID + heartbeat locaux). Ces réglages vivent
   dans Railway et sont décrits dans `.railway/railway.ts` (§ 1 bis).
   **Image de base** : le Dockerfile part de `node:22-slim` tirée du miroir AWS
   des images officielles Docker (`public.ecr.aws/docker/library`) et non de
   Docker Hub, dont une panne a fait échouer deux builds le 9 octobre 2026.
   Elle est épinglée par son condensé, le même que sur Docker Hub : c'est
   l'image officielle, à l'octet près. Contrepartie : elle ne se met plus à
   jour seule (Node et paquets Debian figés), et rien ne le rappelle. Pour la
   monter : `bash cortex/.ci/node-image-digest.sh` lit le condensé du jour sur
   Docker Hub et sur le miroir, sans Docker, et écrit la ligne `ARG NODE_IMAGE`
   à recopier dans le Dockerfile ; la CI reconstruit l'image avant le merge.
   Si le miroir ne répond plus, le job `docker` de la CI est rouge lui aussi et
   rien ne se déploie : la voie sûre est un commit qui remet
   `node:22-slim` (annuler le commit qui a introduit `NODE_IMAGE`). Voie plus
   courte, **jamais essayée** : une variable de service
   `NODE_IMAGE=node:22-slim`, que Railway dit passer au build pour toute
   variable déclarée par un `ARG`.
4. Settings du service → **Region** : la plus proche de tes utilisateurs (prod : EU West, Amsterdam).
5. Le premier build part tout seul (~5-8 min : image + warm-up tectonic).
   ⚠ **Ne laisse pas le service tourner sans les variables de l'étape 4** : il
   démarre très bien, mais SANS auth, SANS quota et SANS plafond de dépense —
   c'est-à-dire ouvert à tous. Enchaîne directement sur les étapes 2-4 avant de
   partager l'URL.

## 1 bis. Railway — la config en code (`.railway/railway.ts`)

Railway cessera de lire `railway.json` / `railway.toml` (Config as Code) le
**2026-12-01**. Le projet est décrit dans `.railway/railway.ts` (Infrastructure
as Code) : l'app (source, build Dockerfile, healthcheck, région, replica,
domaine, volume `/data`, noms des variables), Postgres et son volume, les deux
buckets. Les valeurs des variables restent sur Railway (`preserve()`).
`railway.json` a été supprimé (aucun chemin Config File n'était stocké sur le
service, donc rien ne le cherchait) : le démarrage propre aux previews de PR,
qu'il portait, est maintenant dans l'image (`cortex/scripts/start.sh`).

Ce fichier n'est lu **que par la CLI**, jamais pendant un déploiement : merger
une PR qui le modifie ne change rien sur Railway tant que personne ne lance
`railway config apply`.

```bash
cd .railway && npm ci && cd ..   # SDK railway épinglé, une fois
railway link                     # projet wonderful-creativity, env production
railway config plan              # aperçu, sans effet : « already up to date » attendu
```

⚠ **Le fichier est autoritaire.** À l'`apply`, ce qui n'y figure pas est
supprimé : une ressource (la base, un volume, un bucket) comme une **variable**
du service. Toute variable posée dans le tableau de bord ou par
`railway variable set` (scripts `setup-fiabilite.sh`, consignes des PR) doit
être ajoutée à `env` (`NOM: preserve()`) **avant** le prochain apply. Règle :
lire le plan ; une ligne `Delete` ou « destructive » = on n'applique pas.
`railway config pull --json` relit l'état réel pour comparer.

## 2. Railway — Postgres

1. Dans le projet : **+ New** → **Database** → **Add PostgreSQL**.
2. Rien d'autre à faire : on référencera son URL par variable (étape 4).

## 3. Railway — volume persistant

1. Clique le service **cortex-app** → **Settings** → **Volumes** →
   **Add Volume** → Mount path : **`/data`** → taille 5 GB (extensible).
2. C'est là que vivront PDFs générés, uploads, annales ajoutées — ils
   survivent aux redéploiements (le code le prouve : marqueur
   `.cortex-volume-initialise` + copie non-destructive au 1er boot).
3. **`RAILWAY_RUN_UID=0`** dans les variables du service (§ 4), **obligatoire** :
   l'image tourne en utilisateur `cortex` (uid 10001, sans privilège), mais
   Railway monte le volume en root. Avec cette variable, le conteneur démarre
   en root, l'entrypoint donne le volume à `cortex` (seuls les fichiers qui ne
   lui appartiennent pas encore) puis abandonne root (`setpriv`) : app,
   workers, tectonic, pdftoppm et sauvegardes tournent tous en `cortex`. Sans
   elle, le conteneur **refuse de démarrer** (« pose RAILWAY_RUN_UID=0 ») ; avec
   un volume, l'ancien conteneur est déjà arrêté : c'est une coupure, d'où la
   variable à poser **avant** de déployer cette image. Un fichier créé en root
   par `railway ssh` est rendu à `cortex` au démarrage suivant.

## 3 ter. Railway — laisser finir les jobs à chaque redéploiement

Sans réglage, Railway envoie SIGTERM à l'ancien déploiement puis SIGKILL **0 s**
plus tard : chaque fusion sur main tuait les générations en cours (constat du
14-15/11/2026 : job 20 perdu à 99 %, jobs 23 et 25 refaits de zéro).

Variable de service à poser (Settings → Variables, ou CLI) :

```
RAILWAY_DEPLOYMENT_DRAINING_SECONDS=1800
```

Ce que fait alors le conteneur (`cortex/lib/drain.ts`, activé par
`NEXT_MANUAL_SIG_HANDLE=1` dans le Dockerfile) :

1. au SIGTERM, il ne prend plus de job : un job créé ou repris pendant le drain
   reste en file, « différé », et le conteneur suivant le démarre à son boot
   (sa réservation de crédits est déjà faite) ;
2. il laisse finir les jobs en cours et continue de répondre en HTTP ;
3. 60 s avant l'échéance (`RAILWAY_DEPLOYMENT_DRAINING_SECONDS` − 60), il
   arrête ceux qui tournent encore et les remet en file lui-même, sans
   consommer de tentative ; la reprise part de leur point de reprise (un examen
   QCM repart de ses QCM déjà vérifiés, `cortex/lib/qcm-checkpoint.ts`) ;
4. il sort dès qu'il n'a plus de job, **tout de suite s'il n'en avait aucun**.

Contreparties, à connaître :
- **Volume** : Railway n'active jamais deux déploiements montés sur le même
  volume. Le nouveau conteneur attend donc la sortie de l'ancien : un
  déploiement qui tombe pendant une génération est retardé jusqu'à 30 min.
- **Trafic pendant le drain : non vérifié.** La doc Railway ne dit pas si
  l'ancien conteneur reçoit encore les requêtes après le SIGTERM quand un volume
  bloque le nouveau. S'il ne les reçoit plus, le site est coupé pendant le
  drain. À contrôler au premier déploiement qui tombe pendant un job :
  `curl -s -o /dev/null -w '%{http_code}' https://app.cortexexam.com/api/health`
  pendant que les logs montrent `[drain] … attente de leur fin`. 502 → redescendre
  à `RAILWAY_DEPLOYMENT_DRAINING_SECONDS=300` : les points de reprise rattrapent
  le reste.
- La doc Railway ne donne pas de maximum (son schéma de configuration, `railway.schema.json`, impose
  seulement ≥ 0).
- `CORTEX_DRAIN_SECONDS` (optionnel) impose le délai d'attente du conteneur
  indépendamment de Railway ; à ne poser que pour un test.

## 3 bis. Stockage objet des fichiers (optionnel, recommandé avant l'ouverture)

Sans variable `STORAGE_S3_*`, les fichiers de cours (annales, uploads, examens
générés) vivent sur le volume. Avec, ils vivent dans un seau S3-compatible
(Railway Buckets, Cloudflare R2, MinIO) sous **la même arborescence**
(`u/<compte>/<cours>/…`) : aucune ligne de base ne change. Le volume ne sert
plus que de cache (bases SQLite de dev, cache des images de pages, temporaires).

1. Projet Railway → **+ New** → **Bucket** (nommé `Bucket` ci-dessous).
2. Service **cortex-app** → **Variables**, en références vers le seau :
   ```env
   STORAGE_S3_BUCKET=${{Bucket.BUCKET}}
   STORAGE_S3_ENDPOINT=${{Bucket.ENDPOINT}}
   STORAGE_S3_ACCESS_KEY_ID=${{Bucket.ACCESS_KEY_ID}}
   STORAGE_S3_SECRET_ACCESS_KEY=${{Bucket.SECRET_ACCESS_KEY}}
   STORAGE_S3_REGION=${{Bucket.REGION}}
   # STORAGE_S3_PATH_STYLE=1   # seulement un seau ancien (adressage par chemin)
   ```
   Pose-les avec « skip deploys » : migre **avant** que l'app ne bascule.
3. Copie le volume dans le seau (depuis le service, où `CORTEX_DATA_DIR` = `/data`) :
   ```bash
   railway ssh -s cortex-app -- "cd /app/cortex && npm run storage:migrate"              # à blanc : ce qui serait envoyé
   railway ssh -s cortex-app -- "cd /app/cortex && npm run storage:migrate -- --write"   # envoie + vérifie les empreintes
   railway ssh -s cortex-app -- "cd /app/cortex && npm run storage:migrate -- --verify"  # re-vérifie seule (SHA-256 objet par objet)
   ```
   Idempotent (relancé, n'envoie que ce qui manque ou a changé), ne supprime
   rien, code de sortie 1 si une empreinte diffère. Puis redéploie.
4. Le volume reste monté (cache, et tes fichiers d'avant la migration y sont
   toujours) : ne le supprime qu'après quelques jours sans incident.

Les PDF ouverts dans un onglet sont servis par une URL présignée (5 min) ; les
aperçus intégrés passent par le serveur, en flux avec `Range` (CSP `'self'`).
Railway Buckets n'a **ni versionnage ni corbeille** : c'est la sauvegarde
quotidienne hors site (§ 10, `BACKUP_S3_*`) qui en garde la copie, objet
supprimé compris pendant 14 jours. Sans `BACKUP_S3_*`, une suppression dans le
seau est définitive : pose les deux avant d'ouvrir.

## 4. Railway — variables d'environnement

Service **cortex-app** → **Variables** → **Raw Editor** → colle ce bloc, puis
remplace chaque `⟨…⟩` :

```env
# — base —
DB_DRIVER=postgres
DATABASE_URL=${{Postgres.DATABASE_URL}}
CORTEX_DATA_DIR=/data
# Volume monté en root : l'entrypoint en fait le chown puis abandonne root (§ 3).
RAILWAY_RUN_UID=0

# — moteur LLM (PAYANT → éco par défaut) —
LLM_PROVIDER=anthropic
LLM_API_KEY=⟨sk-ant-… (étape 5)⟩
# Appels modèle simultanés PAR JOB (défaut 4) : chaque job est un process séparé,
# avec son propre compteur. 6 en prod depuis le 13/11/2026.
LLM_MAX_CONCURRENCY=6
# Jobs (workers) simultanés pour TOUTE l'instance (défaut 4) ; au-delà, file
# d'attente FIFO, l'étudiant voit sa place. Appels au modèle simultanés au plus :
# MAX_GLOBAL_JOBS × LLM_MAX_CONCURRENCY (24). Monter selon la mémoire du conteneur
# (onglet Metrics de Railway, un job en cours) et la limite de débit du palier Anthropic.
MAX_GLOBAL_JOBS=4

# — auth (génération DERRIÈRE login) —
AUTH_ENABLED=1
AUTH_SECRET=⟨sortie de : openssl rand -base64 32⟩
AUTH_URL=https://⟨ton-domaine-railway⟩
GOOGLE_CLIENT_ID=⟨… (console Google Cloud)⟩
GOOGLE_CLIENT_SECRET=⟨…⟩
# Lien magique par e-mail (étape 6) : désactivé par défaut. ACTIF en prod depuis le
# 13/11/2026 (domaine Resend vérifié, DKIM + SPF en DNS) : sans lui, Google est
# la seule porte d'entrée.
AUTH_EMAIL_ENABLED=1
RESEND_API_KEY=⟨re_… (étape 6)⟩
AUTH_EMAIL_FROM=Cortex <⟨adresse du domaine vérifié⟩>

# — garde-fous de coût (OBLIGATOIRES) —
# Fusible global du MOIS calendaire (UTC), remis à zéro le 1er, propriétaire
# compris : c'est lui qui borne la consommation des crédits ACHETÉS (toujours
# servis). La dépense des crédits offerts suit en plus le revenu encaissé
# (SPEND_CAP_BASE_USD + marge × revenu). Pose-le au plafond de la console Anthropic.
SPEND_CAP_USD=⟨plafond mensuel de la console Anthropic, en $⟩
DAILY_GEN_QUOTA=3
DAILY_ASSIST_QUOTA=20
RATE_LIMIT_PER_MIN=120
MAX_COURSES_PER_USER=20
MAX_COURSES_CREATED_PER_HOUR=10
TRUST_PROXY=1

# — lancement FERMÉ (optionnel ; sans ces lignes, tout compte Google s'inscrit : § 12) —
# INVITE_ONLY=1
# INVITE_EMAILS=toi@exemple.com
# Ne PAS poser PUBLIC_DEMO en production : un visiteur anonyme y lirait les
# données du compte propriétaire.

# — crédits Stripe (mode TEST, étape 7) —
BILLING_ENABLED=1
SIGNUP_FREE_CREDITS=0
STRIPE_SECRET_KEY=⟨sk_test_…⟩
STRIPE_WEBHOOK_SECRET=⟨whsec_…⟩
# Prix référencés par lookup_key dans Stripe (étape 7) — rien d'autre à poser.
SUBSCRIPTION_MONTHLY_CREDITS=20

# — pages légales (OBLIGATOIRES pour vendre : sans elles, l'achat est désactivé) —
# Déclarer la vitrine lie ses quatre pages françaises (/terms, /privacy,
# /remboursement, /mentions-legales) et leur version anglaise (/terms-en).
# Un LEGAL_TERMS_URL / _PRIVACY_ / _REFUND_ / _NOTICE_URL explicite prime.
LANDING_URL=https://⟨landing⟩
# Version des CGV tracée à l'acceptation (change-la à chaque révision des CGV).
LEGAL_TERMS_VERSION=2026-11-18
# Adresse de contact affichée dans l'app (défaut : celle de l'éditeur).
# CONTACT_EMAIL=support@⟨ton-domaine⟩
# Adresse qui reçoit les demandes de rétractation (et, à défaut de
# CORTEX_OWNER_EMAIL, les alertes de dépense et celles du rappel de reconduction).
PUBLISHER_EMAIL=⟨ton adresse⟩
# Facture PDF Cortex (Mon compte, lien du reçu) : vendeur imprimé sur la facture
# seulement. Sans ces trois variables, aucune facture n'est émise (docs/STRIPE-LIVE.md § 7).
INVOICE_SELLER_NAME=Benjamin Abensur EI
INVOICE_SELLER_ADDRESS=⟨rue⟩|⟨code postal et ville⟩|France
INVOICE_SELLER_SIRET=⟨14 chiffres⟩
# Reçu Cortex après paiement (webhook + reprise toutes les 5 min) : 0 le coupe.
# CORTEX_RECEIPTS=0

# — stockage : quota par compte lié au revenu (base gratuite, + 100 Mo par $ net,
#   plafond 3 Go, borné par le volume), + refus sous 10 % d'espace libre —
STORAGE_QUOTA_MB=150

# — budget IA lié au revenu (cortex/.env.example § « Budget IA ») : défauts
#   AI_BUDGET_MARGIN=0.6, SPEND_CAP_BASE_USD=20 ; rien à poser pour les appliquer.
#   Après le premier déploiement : npm run billing:backfill (dry-run), puis --write.

# — sauvegardes quotidiennes hors site (S3-compatible : R2, B2, MinIO…) —
BACKUP_S3_ENDPOINT=https://⟨account⟩.r2.cloudflarestorage.com
BACKUP_S3_BUCKET=cortex-backups
BACKUP_S3_ACCESS_KEY_ID=⟨…⟩
BACKUP_S3_SECRET_ACCESS_KEY=⟨…⟩
# BACKUP_S3_REGION=auto        # défaut auto (R2) ; eu-central-003 (B2), etc.
# BACKUP_S3_PREFIX=cortex      # dossier racine dans le bucket
# BACKUP_KEEP_DAYS=14          # rétention ; le dernier complet est toujours gardé
# BACKUP_HOUR_UTC=3            # heure (UTC) à partir de laquelle le jour est sauvegardé

# — observabilité —
METRICS_TOKEN=⟨openssl rand -hex 16⟩
LOG_LEVEL=info
```

> Variables **implicites** : Railway pose `RAILWAY_ENVIRONMENT`/`RAILWAY_PROJECT_ID`,
> ce qui active la garde « hébergé ⇒ `AUTH_ENABLED=1` obligatoire » au boot
> (`CORTEX_HOSTED=1` force la même garde ailleurs). `PG_AUTH_POOL_MAX` (défaut 4)
> = connexions dédiées aux réservations de crédits ; monte-le si tu passes à
> plusieurs replicas ou si `MAX_ACTIVE_JOBS` grandit.
>
> `MAX_COURSES_PER_USER` borne les cours présents d'un compte (défaut 20) et
> `MAX_COURSES_CREATED_PER_HOUR` borne leur création (défaut 10/h, suppressions
> comprises). Le compte `CORTEX_OWNER_EMAIL`/`CORTEX_OWNER_USER_ID` est exempté.
> `off` ou `unlimited` désactive explicitement la limite correspondante.

Le domaine : Settings → **Networking** → **Generate Domain** (type
`cortex-app-production.up.railway.app`) → reporte-le dans `AUTH_URL`.
Pour un nom de domaine à toi : § 13.

## 5. Anthropic — la clé API

1. console.anthropic.com → **API Keys** → **Create Key** → copie `sk-ant-…`
   dans `LLM_API_KEY`.
2. **Billing** : mets un budget/alerte côté Anthropic aussi (ceinture ET
   bretelles — le kill-switch `SPEND_CAP_USD` est côté app).
3. Modèles utilisés : **Sonnet par défaut** (l'alias interne « opus » est
   résolu vers Sonnet tant que `LLM_ALLOW_OPUS≠1`) ; Haiku pour ce qui le
   demande. N'active `LLM_ALLOW_OPUS=1` qu'en connaissance de cause (~2×
   l'entrée, ~1,7× la sortie de Sonnet).

## 6. Resend — l'e-mail de connexion (optionnel)

Le lien magique est **désactivé par défaut** (Google seul) : c'est une seconde
voie d'inscription et n'importe qui peut déclencher des envois. Pour l'activer,
pose `AUTH_EMAIL_ENABLED=1` puis :

1. resend.com → **API Keys** → **Create** → copie `re_…` dans
   `RESEND_API_KEY`.
2. Pour démarrer, `AUTH_EMAIL_FROM=Cortex <onboarding@resend.dev>` marche tel
   quel (domaine de test Resend). Pour un vrai domaine : **Domains** → Add →
   pose les 2-3 enregistrements DNS affichés → puis
   `AUTH_EMAIL_FROM=Cortex <cortex@ton-domaine.ch>`.

Resend sert aussi, sans `AUTH_EMAIL_ENABLED`, aux e-mails que l'app envoie
d'elle-même (accusé de rétractation). Pour l'instance `cortexexam.com`, le
vrai domaine se pose en une commande guidée, où il ne reste qu'à coller des
clés :

```bash
bash scripts/resend-ben.sh            # tout le parcours, étape par étape
bash scripts/resend-ben.sh --dry-run  # essai à blanc : n'ouvre rien, ne demande aucune clé, n'écrit rien
bash scripts/resend-ben.sh --etape=4  # reprendre à la vérification du domaine
```

Elle crée (ou réutilise) le domaine chez Resend en `eu-west-1`, ajoute ses
enregistrements à la zone chez Spaceship par l'API sans toucher aux
enregistrements existants (à défaut : un par un, presse-papiers), attend la
vérification, crée une clé « Sending access » limitée au domaine, la pose sur
Railway comme `RESEND_API_KEY` avec
`AUTH_EMAIL_FROM=Cortex <noreply@cortexexam.com>`, redéploie une fois et envoie
un e-mail de test. Aucune clé n'est affichée, écrite sur disque ni passée en
argument. Banc d'essai, sans rien de réel : `bash scripts/resend-ben.test.sh`.

## 7. Stripe — packs de crédits (MODE TEST)

1. stripe.com → crée le compte → reste en **mode Test** (interrupteur en haut
   à droite).
2. **Développeurs → Clés API** → copie la **clé secrète** `sk_test_…` dans
   `STRIPE_SECRET_KEY`.
3. **Catalogue de produits → + Ajouter un produit**, 3 prix avec leur
   **lookup_key** (Prix → « Clé de recherche ») — c'est la clé, pas l'id, que
   l'app référence :
   | Produit / prix | Suggestion | lookup_key |
   |---|---|---|
   | Cortex Pro — mensuel (récurrent) | 14,90 €/mois | `cortex_pro_monthly` |
   | Cortex Pro — annuel (récurrent) | 149 €/an | `cortex_pro_yearly` |
   | Pack de 40 crédits (paiement unique) | 36 € | `cortex_credits_40` |
   | Pack de 10 crédits (paiement unique) | 9 € | `cortex_credits_10` |
   Pro = 30 crédits par mois, non reportables (`SUBSCRIPTION_MONTHLY_CREDITS`),
   consommés avant les crédits achetés ; les packs sont permanents. Active aussi le
   **portail client** (Paramètres → Facturation → Portail client) pour la
   résiliation en fin de période.
4. **Développeurs → Webhooks → Ajouter une destination** :
   - URL : `https://⟨ton-domaine⟩/api/billing/webhook`
   - Événements : **`checkout.session.completed`**,
     **`checkout.session.async_payment_succeeded`** (confirme les moyens de
     paiement différés), **`invoice.paid`** (ouvre la période payée et remet le
     mois à 20 crédits, idempotent par facture),
     **`customer.subscription.updated`** (statut seulement : en règle, retard
     de paiement, résiliation programmée — la période qu'il annonce n'est pas
     reprise, seule une facture payée en ouvre une),
     **`customer.subscription.deleted`** (fin : crédits du mois à 0),
     **`charge.refunded`** et **`charge.dispute.created`** (reprennent les
     crédits d'un pack ou d'une facture remboursés ou contestés — ce qui a déjà
     été consommé passe en dette : solde négatif, toute génération bloquée)
   - Copie le **secret de signature** `whsec_…` dans `STRIPE_WEBHOOK_SECRET`.
   - **Version d'API** : le SDK est épinglé (`lib/billing/stripe-client.ts`,
     `STRIPE_API_VERSION`, celle que `stripe@22` type) pour les appels sortants ;
     les événements ENTRANTS arrivent au format de la version choisie à la
     création de l'endpoint (ou de la version par défaut du compte) — le
     webhook lit les deux familles (ancien format et « basil » 2025+ où
     `invoice.subscription`, `invoice.payment_intent`, `line.price` et
     `charge.invoice` n'existent plus). Une montée du SDK doit mettre à jour la
     constante ; un test le vérifie.
   - Garanties : crédit du pack et enregistrement de l'achat dans **une**
     transaction (échec → 500, Stripe rejoue, rien de crédité à moitié) ; une
     session **gratuite** (`no_payment_required`, montant 0) ne crédite pas,
     sauf si son code promo est sur la liste blanche `STRIPE_FREE_PROMO_CODES`
     (voir « Codes promo » ci-dessous) ;
     un remboursement dont l'achat est **inconnu** en base remonte à la session
     Checkout via l'API Stripe, puis aux métadonnées de la charge, puis au
     client/e-mail avec le montant converti en crédits (`CREDIT_PRICE_CENTS`,
     défaut 90) ; sinon il est **mémorisé** (`stripe_orphan_reversals`), journalisé
     en `error` (`stripe.reversal_unresolved`) et appliqué dès que l'achat
     arrive. Surveille ce journal : c'est le seul cas à contrôler à la main.
5. Test de paiement : carte `4242 4242 4242 4242`, n'importe quelle date
   future/CVC. Le webhook crédite le solde (idempotent — un retry Stripe ne
   crédite jamais deux fois, c'est testé). Circuit complet en local, sans
   frais : `~/Projects/cortex/briefs/paiement-sans-frais.txt` (partie 1).
   **Codes promo** : le Checkout affiche toujours le champ « code promo »
   (`allow_promotion_codes`) ; seuls les codes créés dans le tableau de bord
   (Catalogue → Coupons → code promotionnel) fonctionnent. Une réduction
   partielle crédite normalement. Un code à **100 %** donne une session à
   0 € : l'abonnement est crédité par `invoice.paid` comme d'habitude, le pack
   **seulement** si l'id `promo_…` du code figure dans
   `STRIPE_FREE_PROMO_CODES` (liste séparée par des virgules, vide par
   défaut). Ces crédits sont un **cadeau** utilisable comme des crédits achetés
   (le budget lié au revenu, nul sans paiement, ne les bloque pas) tant que
   `JOB_SPEND_CAP_USD_PER_CREDIT` est posé : coût IA max d'un pack de N crédits
   = N × ce plafond (0,9 $ → 9 $ pour 10 crédits), plus les appels déjà en vol.
   Plafond levé (`unlimited`) : ils retombent sous le budget, donc bloqués.
   Borne le total avec `max_redemptions` sur le code. Leur dépense compte, comme
   celle de tout client, dans la capacité du mois et le fusible `SPEND_CAP_USD`.
   Sert aussi à vérifier la chaîne live sans frais Stripe : crée un code à
   100 % limité à 1 utilisation, pose son id, fais l'achat, puis retire l'id et
   désactive le code.
6. **Bascule LIVE plus tard** : [docs/STRIPE-LIVE.md](docs/STRIPE-LIVE.md)
   (produits et prix exacts, webhook, portail, pied de facture, variables,
   nettoyage des données de test, test réel avec remboursement). **Aucun
   changement de code**, deux variables à remplacer. Tant que la clé est une
   clé de test et que l'instance est ouverte au public, la vente reste fermée.

### Tarification — le prix d'un crédit doit couvrir le coût API

- Coûts par génération (crédits) : **examen = 2**, préparation de cours = 2,
  QCM/exercice/labs/format = 1, **assistance = 0,1** (drill, correction,
  analyses — débitée avant chaque appel, rendue seulement si l'appel n'est pas
  parti ou si la réponse est restée illisible). Le prix suit la
  taille : mock QCM standard (20 + 3 ouvertes) = 1 unité, +1 par tranche ;
  examen : 8 exercices inclus puis +1 crédit par 4. (Surcharge :
  `CREDITS_COST_JSON`, décimales acceptées.)
- **Mesure avant de fixer les prix** : `npm run cost:report` (dans le
  conteneur ou avec `DATABASE_URL`) sort le coût réel moyen/max par type de
  job et par appel d'assistance depuis `llm_usage`, face au prix en crédits
  (revenu net d'un crédit `CREDIT_NET_USD`, prix minimal à la marge
  `AI_BUDGET_MARGIN`). En lecture seule : aucune écriture, aucune migration.
- Garde-fous : une génération n'existe qu'après une **réservation atomique**
  (solde, quota du jour, rafale, `MAX_ACTIVE_JOBS` = 2 générations
  simultanées par compte) ; pour toute l'instance, `MAX_GLOBAL_JOBS` (défaut 4)
  workers au plus, les suivants attendent en file FIFO (`cortex/lib/job-queue.ts`) ; un job échoué (rien livré) est remboursé en
  entier, un job annulé seulement s'il n'a rien coûté au fournisseur, un
  examen incomplet au prorata des questions manquantes ; un achat remboursé ou
  contesté est repris (solde négatif → tout est bloqué).
- Estimation Sonnet (tarifs 07/2026 : 3 $/MTok entrée, 15 $/MTok sortie) : un
  examen complet multi-passes ≈ 200-400k tokens entrée + 60-120k sortie ≈
  **1,2 à 3,0 $** → un examen (2 crédits) vendu 6 CHF au pack le plus petit
  couvre large ; le gros pack (25 CHF / 12 crédits ≈ 2,08 CHF/crédit) reste
  au-dessus du coût moyen attendu (~0,6-1,5 $/crédit). Marge ~×1,5-3.
- **Recalibre avec le RÉEL** après quelques générations (dans Railway :
  Postgres → **Data** → Query) :
  ```sql
  -- coût moyen par type de génération (7 derniers jours)
  SELECT model, count(*) appels, round(sum(cost_usd)::numeric, 2) total_usd
  FROM llm_usage WHERE created_at > to_char(now() - interval '7 days', 'YYYY-MM-DD')
  GROUP BY model ORDER BY total_usd DESC;
  -- dépense globale du mois en cours, UTC (celle que compare SPEND_CAP_USD)
  SELECT round(sum(cost_usd)::numeric, 2) FROM llm_usage
  WHERE substr(created_at, 1, 7) = to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM');
  -- dépense par user
  SELECT user_id, round(sum(cost_usd)::numeric, 2) usd FROM llm_usage GROUP BY user_id ORDER BY usd DESC;
  ```
  Si le coût moyen d'un examen dépasse ~2 $ : monte les prix des packs ou le
  coût en crédits (`CREDITS_COST_JSON={"exam":3}`) — jamais d'illimité.

## 8. Déployer et vérifier

1. **Deployments → Redeploy** (pour prendre les variables). Suis les logs :
   `[prod-boot] volume initialisé` → `migrations` → `next start` (2-3 min la
   première fois).
2. Checklist post-déploiement, depuis l'URL publique :
   - [ ] `/api/health` → `{"status":"ok"}` (réponse publique, rien d'autre) ;
         le détail se lit avec le jeton des métriques :
         `curl -H "Authorization: Bearer $METRICS_TOKEN" …/api/health`. Regarde
         `checks.sandbox` : s'il est `false`, les figures matplotlib et la
         vérification de code seront désactivées (les examens restent produits,
         sans figures générées) ;
   - [ ] `/` en navigation privée → redirection vers `/login` ;
   - [ ] **Se connecter** avec ton compte Google → session ;
   - [ ] en lancement fermé (`INVITE_ONLY=1`) seulement : un compte NON invité
         → « accès refusé » ;
   - [ ] premier lancement → écran vide → **créer un cours** → importer une
         annale → la préparation s'exécute ;
   - [ ] Examens → **Générer** → le job tourne (10-20 min) → PDF
         téléchargeable ; recharge la page → le PDF est toujours là ;
   - [ ] `/api/billing` → solde 2 (palier gratuit), coût débité après la
         génération ;
   - [ ] achat d'un pack avec la carte `4242…` → solde crédité ;
   - [ ] requête SQL `llm_usage` → l'appel de la génération est loggé avec son
         coût ;
   - [ ] pose `SPEND_CAP_USD=0.01` → Redeploy → générer → refus 503 « Plafond
         de dépense global du mois atteint » → remets la vraie valeur. (Le kill-switch
         d'urgence, c'est `SPEND_CAP_USD=0`.)

## 9. Surveiller / réagir

- **Dépense** : requêtes SQL ci-dessus, à regarder les premiers jours ;
  `SPEND_CAP_USD` est le filet ultime (les hits de cache LLM restent servis
  même plafond atteint ; le reste du site marche toujours). Il porte sur le
  **mois calendaire en cours (UTC)** : atteint, il coupe la génération jusqu'au
  1er du mois suivant, ou jusqu'à ce qu'on le relève.
- **Alertes de dépense** : un e-mail part à `CORTEX_OWNER_EMAIL` (à défaut
  `PUBLISHER_EMAIL`) quand la dépense du mois franchit **80 %** du plafond,
  puis un second à **100 %** (franchis d'un coup : seul celui du plafond
  atteint part). Une seule fois par seuil et par mois, même avec plusieurs
  instances (marqueur `spend_alert:…` dans `app_meta`) ; relever le plafond en
  cours de mois réarme les deux seuils sur la nouvelle valeur.
  L'envoi passe par Resend : sans `RESEND_API_KEY` (ou sans destinataire),
  rien ne part. Le serveur l'écrit à son démarrage (`spend_alert.disabled`),
  puis à chaque seuil franchi (`spend_alert.not_sent`, au plus une fois par
  heure et par process ; la sortie des workers de jobs n'est pas conservée,
  seuls les avertissements du serveur web se lisent dans Railway). Pas
  d'alerte sans plafond (`unlimited`) ni sur le kill-switch `0`.
- **Rappel de reconduction de l'abonnement annuel** (art. L215-1 du Code de la
  consommation) : avec la facturation, le serveur écrit chaque jour, à partir de
  7 h UTC, aux abonnés annuels dont l'échéance arrive dans 60 jours. Un e-mail
  par abonnement et par période (marqueur `renewal_reminder:…` dans
  `app_meta`), via Resend. `renewal_reminder.missed` et
  `renewal_reminder.disabled` ne doivent jamais apparaître dans les logs.
  Détail : `docs/STRIPE-LIVE.md` § 12.
- **Alertes du rappel de reconduction** : quand le rappel échoue, un e-mail part
  à la même adresse que les alertes de dépense (`CORTEX_OWNER_EMAIL`, à défaut
  `PUBLISHER_EMAIL`). Trois cas : rappel **hors délai**
  (`renewal_reminder.missed`), rappel **en échec** que réessayer ne réparera pas
  (`renewal_reminder.not_sent` en erreur : clé Stripe, refus 4xx de Resend,
  compte sans adresse), rappels **désactivés** au démarrage
  (`renewal_reminder.disabled`). Au plus un e-mail par cas et par jour, même
  avec plusieurs instances (clé `renewal_alert:…` dans `app_meta`) ; il nomme
  chaque abonné concerné (adresse, compte, abonnement), sa date de reconduction,
  et dit quoi faire. Un échec qui dure, ou des rappels désactivés, sont
  rappelés chaque jour ; un rappel hors délai est dit une fois, et retenté à
  chaque passage tant que l'e-mail n'est pas parti (deux fois au pire, si un
  envoi resté sans réponse la veille avait en fait été accepté). Aucune
  variable à ajouter. Sans destinataire ou sans `RESEND_API_KEY`, aucune alerte
  ne part : le serveur l'écrit à son démarrage (`renewal_alert.disabled`). Sans
  `RESEND_API_KEY`, les rappels eux-mêmes sont désactivés
  (`renewal_reminder.disabled`). **Limite** : l'alerte passe par Resend. Si
  c'est Resend qui refuse (clé révoquée, domaine non vérifié), elle ne part
  pas, et il ne reste que `renewal_alert.not_sent` dans les logs.
- **Bilan d'exploitation par e-mail et mail immédiat** (`lib/ops-digest`, sans appel au modèle) :
  **tout se règle dans la console, page `/admin/alertes`** (06/12/2026) :
  - interrupteur ;
  - destinataire ;
  - bilan « tous les jours » ou « s'il y a une alerte » ;
  - heure du bilan ;
  - seuils de chaque règle ;
  - règles coupées ;
  - règles en mail immédiat et fenêtre de silence ;
  - bouton « Envoyer un test ».

  Ces réglages sont gardés dans `app_meta` (`admin_alert_settings`) et chaque
  enregistrement est noté dans `admin_audit`. Les variables ci-dessous restent les
  défauts : une console jamais réglée s'en sert, et elle ne garde que ce qui s'en
  écarte. Rien ne part tant que ni la console ni `OPS_DIGEST_ENABLED=1` n'ont
  allumé les e-mails. Si la console a réglé l'interrupteur, c'est lui qui
  compte, et la variable n'est plus lue.

  Chaque jour à l'heure réglée (8 h, heure de Zurich, `OPS_DIGEST_HOUR`, par
  défaut), le serveur fait un passage :
  - en mode « tous les jours » (défaut de la console), le bilan part chaque matin
    avec les alertes et les chiffres des dernières 24 h ;
  - en mode « alertes », il part seulement si un seuil est franchi ;
  - le lundi, il part toujours, avec le bilan des 7 derniers jours : volumes,
    échecs, remboursements, examens incomplets par cause, coût du modèle face au
    facturé, durées, étudiants touchés, pistes d'optimisation.

  Le mail compte aussi deux règles reprises du bandeau du cockpit : un compte payant
  à perte, et le plafond IA du mois (`SPEND_CAP_USD`). Si les faits de la console
  sont illisibles, le mail le dit au lieu de taire ces deux règles.

  Toutes les 10 minutes, les règles en mail immédiat (par défaut : compte à perte,
  plafond, bloqués, volume, base) envoient un seul mail regroupé dès qu'elles
  s'allument. Chaque règle prévient au plus une fois par fenêtre de silence (6 h par
  défaut), avec une clé `ops_instant:<règle>:<tranche>` dans `app_meta`, oubliée
  après 7 jours.

  Destinataire : celui de la console, sinon `OPS_DIGEST_TO`, sinon celui des
  alertes de dépense. Un seul bilan par jour, même avec plusieurs instances (clé
  `ops_digest:<jour>` dans `app_meta`). Agrégats tous comptes confondus : ni
  adresse, ni compte, ni nom de cours dans le mail. Seuils (défauts) :

  | Variable | Défaut | Alerte quand |
  |---|---|---|
  | `OPS_ALERT_FAIL_RATE` / `OPS_ALERT_FAIL_MIN_JOBS` | `0.05` / `5` | plus de 5 % d'échecs sur au moins 5 jobs terminés |
  | `OPS_ALERT_REFUNDS_MIN` | `1` | au moins un remboursement automatique |
  | `OPS_ALERT_INCOMPLETE_RATE` / `OPS_ALERT_INCOMPLETE_MIN_JOBS` | `0.1` / `5` | plus de 10 % d'examens livrés incomplets sur au moins 5 examens livrés ; le mail cite les causes du manque (`llm_timeout`, `llm_bad_output`, `llm_refusal`, `llm_provider_unreachable`, `spend_cap`, `verification_failed`…, lib/shortfall-cause) |
  | `OPS_ALERT_SLOW_FACTOR` / `OPS_ALERT_SLOW_MIN_JOBS` | `2` / `3` | un job plus de 2 × la médiane de son type (7 jours, au moins 3 jobs) |
  | `OPS_ALERT_COST_CAP_RATIO` | `0.8` | coût du modèle d'un job > 80 % de crédits × `JOB_SPEND_CAP_USD_PER_CREDIT` |
  | `OPS_ALERT_STUCK_MIN` | `60` | un job « running » sans mise à jour depuis 60 min |
  | (aucune) | 2 × `STORAGE_MIN_FREE_PERCENT` | volume sous 20 % libres, même seuil que l'alerte Sentry |
  | `OPS_DB_LIMIT_MB` / `OPS_ALERT_DB_RATIO` | `0` (non mesuré) / `0.8` | base Postgres au-delà de 80 % de la limite déclarée |
  | (aucune, console seulement) | `0.8` / `1` | dépense IA du mois à 80 % (attention) puis 100 % (critique) de `SPEND_CAP_USD` |
  | (aucune) | dès un compte | un compte qui a payé coûte plus en modèle que son encaissé net |

  Les mêmes seuils servent au bandeau du cockpit et à la page santé. Le taux
  d'échec y déclenche au-delà du seuil, comme dans le bilan. Une règle coupée dans
  la console disparaît du bandeau et des mails.

  Liens du mail : `OPS_SENTRY_URL`, `OPS_RAILWAY_URL`. Essai à la main, dans le
  conteneur : `railway ssh --service cortex-app -- npx tsx scripts/ops-digest.ts --test`
  (`--dry-run` affiche le mail sans l'envoyer).
- **Alerte Railway immédiate** (`lib/railway-webhook`, sans appel au modèle) :
  `POST /api/ops/railway-webhook?token=⟨RAILWAY_WEBHOOK_TOKEN⟩`. Sans
  `RAILWAY_WEBHOOK_TOKEN`, le point répond 404 ; jeton faux, 401. Railway →
  projet → Settings → Webhooks : coller cette URL (jeton long et aléatoire, propre
  à ce point : il peut apparaître dans les journaux d'accès). Sur
  `Deployment.failed`, `Deployment.crashed`, `Deployment.oom_killed` et
  `Monitor.triggered`, un mail court part aussitôt au destinataire du bilan
  (service, environnement, événement, heure, lien Railway) ; les autres
  événements sont ignorés. Corps borné à 64 ko. Au plus un mail par
  environnement, service et type toutes les 15 min, même avec plusieurs
  instances (clés `railway_webhook:…` dans `app_meta`, purgées après un jour).
  Exempté du rate-limit par IP. Limite : un plantage de `cortex-app` est signalé
  par `cortex-app` lui-même ; Railway réessaie 3 fois, mais pendant une boucle de
  plantages le mail peut ne pas partir (Sentry et le bilan du lendemain restent).
  Le bouton « Test Webhook » de Railway envoie un `Deployment.failed` fictif : un
  mail doit partir.
- **Kill-switch immédiat** : Variables → `SPEND_CAP_USD=0` → Redeploy
  (~1 min). Toute génération payante est coupée avec un message propre.
- **Métriques** : `curl -H 'Authorization: Bearer ⟨METRICS_TOKEN⟩' https://⟨domaine⟩/api/metrics` (le jeton n'est plus accepté en `?token=`)
  (Prometheus/JSON). Logs : onglet **Observability** de Railway.
- **Quota trop lâche/serré** : ajuste `DAILY_GEN_QUOTA` (et les prix Stripe).

### Suivi d'erreurs (optionnel, recommandé avant l'ouverture)

Les journaux Railway sont purgés au bout de 7 jours et le healthcheck redémarre
le conteneur sans prévenir personne : un plantage de nuit passe inaperçu. Pose
`SENTRY_DSN` (offre gratuite Developer suffisante) et les erreurs du serveur,
des workers **et du navigateur** remontent, avec alerte e-mail. Sans la
variable, **rien ne change** : aucun SDK n'est chargé, ni côté serveur ni côté
navigateur. Tout se fait par le script guidé (compte, DSN, alerte « nouvelle
erreur en production », IP non stockées, erreur de test) :
`bash cortex/scripts/setup-fiabilite.sh` (étapes 1 et 2).

Sans Sentry, deux choses arrivent quand même par e-mail : les alertes de
dépense et celles du rappel de reconduction (ci-dessus). Tout le reste (un
plantage, une génération en erreur) ne se lit que dans les logs.

Ce que Sentry signale en plus des plantages (étiquette `area`) :

- `jobs` : un job abandonné par la réconciliation (worker mort, tentatives
  épuisées, ou jamais démarré). Un job en échec dans son worker l'était déjà
  (`service: worker`) ; l'envoi est désormais attendu avant la sortie du
  process, sinon il partait avec lui ;
- `billing` (`step: webhook`, `event_type`) : un webhook Stripe en 500. Stripe
  réessaie pendant 3 jours puis abandonne : c'est un paiement peut-être non
  crédité ;
- `storage` (`alert: volume_full`) : le volume n'a plus la marge d'espace
  libre, envois et générations sont refusés à tout le monde. Une alerte par
  heure au plus. Le quota d'un seul compte n'alerte pas.

Complément côté Stripe : Stripe envoie lui-même un e-mail au compte quand un
endpoint de webhook échoue de façon répétée, même si Cortex ne répond plus du
tout. Vérifier que cette adresse est lue (Paramètres → Communications).

À savoir avant de compter sur Sentry pour le rappel de reconduction : ses
échecs (`renewal_reminder.missed`, `.not_sent`, `.disabled`) sont des lignes de
journal, écrites sans passer par `captureError`. Poser `SENTRY_DSN` ne les
ferait pas remonter.

Ce qui part : type et message d'erreur, pile, service (`web` / `worker` /
`browser`), URL **sans paramètres**, navigateur et système. Chaque événement
porte le **commit déployé** (`release` = `RAILWAY_GIT_COMMIT_SHA`) et
l'environnement (`production`, ou `preview` pour une preview de PR). Ce qui ne
part **jamais** : e-mail, identifiant de compte, en-têtes, cookies, corps de
requête, prompt, énoncé, miettes de navigation (clics, console), sessions,
replay — l'événement est nettoyé avant envoi (`cortex/lib/observability-scrub.ts`,
testé).

Comment c'est branché : `@sentry/node` côté serveur (plus le crochet
`onRequestError` de Next pour les erreurs de rendu et de route non gérées) et
`@sentry/browser` côté navigateur, chargé seulement si `GET /api/relais`
renvoie une configuration (204 sans DSN). Le navigateur envoie ses erreurs à
`/api/relais` (même origine), qui ne relaie qu'au projet du DSN configuré :
la CSP garde `connect-src 'self'`. Pas de `@sentry/nextjs` : il tire webpack et
le binaire sentry-cli (~100 Mo dans l'image) pour des source maps qu'on
n'envoie pas.

```env
SENTRY_DSN=https://…@oNNN.ingest.sentry.io/NNN
# SENTRY_ENVIRONMENT : inutile sur Railway (déduit de l'environnement)
```

Complément indispensable : un **moniteur externe** (Better Stack, UptimeRobot…)
sur `/api/health` — Sentry voit les erreurs, pas un conteneur qui ne répond plus.

### Après chaque déploiement : smoke de la prod et rollback automatique

`.github/workflows/post-deploy.yml` démarre quand Railway signale à GitHub un
déploiement de production réussi (statut de déploiement, pas un push sur main :
avec « Wait for CI », une workflow sur push qui attendrait la prod bloquerait le
déploiement qu'elle attend). Elle :

1. attend que `/api/health` serve le commit déployé (`commit`, 15 min au plus) ;
2. lance le smoke Playwright en **lecture seule** (`cortex/e2e/smoke.spec.ts`) :
   santé (base, LLM, LaTeX), landing → `/login`, redirection OAuth Google,
   métadonnées OAuth du MCP, manifeste et robots. Aucune écriture en base ;
3. si le smoke casse ou si la prod ne répond plus : **rollback** vers le
   déploiement précédent (`cortex/scripts/railway-rollback.ts`, API Railway),
   puis échoue en rouge avec la raison. Un rollback remet l'image **et les
   variables** de ce déploiement-là. Jamais de rollback en cascade : un commit
   qui n'est plus la tête de main, un déploiement qui n'est plus le dernier de
   la production, ou un déploiement qui est déjà un rollback, est vérifié mais
   laissé tel quel. La cible saute aussi tout déploiement dont on a déjà dû
   revenir (A, B cassé, rollback, C cassé : retour sur A, pas sur B).

Il lui faut le secret GitHub `RAILWAY_TOKEN` (jeton de **projet** limité à
production) : `bash cortex/scripts/setup-fiabilite.sh --etape=3`. Sans lui, le
smoke tourne, seul le rollback manque. Essai sans risque après le merge :
Actions → post-deploy → Run workflow (rollback simulé coché par défaut).

### Previews de PR (désactivées : payantes)

Tout est prêt mais **rien n'est activé** : sur le plan Hobby (5 $ inclus, prod
déjà estimée au-dessus), chaque PR ouverte ferait tourner une copie de l'app et
une Postgres neuve, facturées à l'usage. Le filet gratuit reste la workflow
`e2e` : les parcours Playwright sur chaque PR, contre un build local de la PR.

Si tu les actives (`setup-fiabilite.sh --etape=4`, qui fait poser un plafond de
dépense d'abord) : l'image démarre chaque preview par
`cortex/scripts/preview-entrypoint.sh` (aiguillage de `scripts/start.sh`, CMD
du Dockerfile, sur le nom d'environnement `…-pr-<n>`), qui retire les secrets copiés de la
prod (clés LLM, Resend, S3, Google, Stripe live), régénère `AUTH_SECRET`, pose
le LLM hermétique et l'auth persona E2E ; la garde de démarrage
(`railwayPreviewViolations`) refuse de servir s'il reste un trou, et refuse
toujours `E2E_TEST_AUTH` en production. `.github/workflows/preview.yml` joue
alors les parcours desktop contre l'URL de la preview, en check de la PR.

Le dépôt est **public** : l'URL de chaque preview l'est aussi (commentaire du
bot Railway). La connexion persona y exige donc `E2E_PERSONA_KEY` (64 caractères
hexadécimaux, générée par l'étape 4, posée en variable Railway et en secret
GitHub) ; sans elle, la preview refuse de démarrer. La workflow ne publie aucune
trace Playwright (elle contiendrait la clé).

**Seau de fichiers (audit fuites I15).** Railway recopie aussi `STORAGE_S3_*` :
la preview pointerait sur le seau de la prod (PDF des vrais comptes, en lecture
comme en écriture). `preview-entrypoint.sh` retire ces variables, la preview
range ses fichiers sur son propre volume. Filet en code, sur tous les chemins de
démarrage (`assertStorageBucketIsolated`, `prod-boot` et `instrumentation`) :
sur Railway, hors de l'environnement `production`, un `STORAGE_S3_BUCKET` posé
fait refuser le démarrage. Un environnement persistant (staging) qui aurait son
propre seau le déclare avec `STORAGE_S3_ENVIRONMENT=<nom de l'environnement>` ;
la valeur recopiée de la prod ne peut pas passer cette garde.

## 10. Sauvegardes et restauration

Deux choses à sauvegarder, **indépendantes** : la **base** (comptes, crédits
**déjà payés**, faiblesses, planning, examens, banque de questions) et le
**volume** `CORTEX_DATA_DIR` (PDF d'annales, uploads, bases SQLite en dev).
Perdre l'un ou l'autre = perte irréversible.

### Lancer une sauvegarde

```bash
cd cortex
npm run backup                       # → ./backups/cortex-backup-<horodatage>/
BACKUP_DIR=/mnt/backups npm run backup
npm run backup -- --label=avant-migration
```

Chaque exécution crée un dossier horodaté distinct (jamais d'écrasement)
contenant :
- `data.tar.gz` — archive complète du volume `CORTEX_DATA_DIR` (WAL SQLite
  **inclus** : on capture l'état exact, contrairement à git) ;
- `postgres.dump` — dump `pg_dump -Fc` de **tous** les schémas tenant
  (`t_<user>_<cours>`) + `public`, **uniquement** si `DATABASE_URL=postgres://…`
  ou `postgresql://…` (forme fournie par Railway) — avec `DB_DRIVER=postgres`,
  une sauvegarde sans dump est **refusée** (aucun manifeste)
  (nécessite `pg_dump` sur l'hôte — présent sur une image avec `libpq`) ;
- `manifest.json` — horodatage, driver, empreintes SHA-256, versions d'outils.
  **Aucun secret** n'y figure (jamais `DATABASE_URL`).

En dev (SQLite, aucune `DATABASE_URL`), la base vit **dans** le volume : elle
est déjà capturée par `data.tar.gz`.

### Restaurer

```bash
npm run restore -- ./backups/cortex-backup-<horodatage> --yes
npm run restore -- <dossier> --yes --force   # écrase une cible NON vide
```

Garde-fous (opération destructrice) : refus **sans `--yes`** ; refus si le
volume **ou** la base Postgres cible n'est **pas vide** (sauf `--force`) ;
vérification des empreintes SHA-256 avant toute écriture. La restauration
Postgres utilise `pg_restore --clean --if-exists`.

> **Preuve** : le cycle dump → wipe → restore est vérifié automatiquement par
> `tests/backup-restore.test.ts` (round-trip des fichiers **et** d'un jeu de
> données d'un vrai moteur Postgres via PGlite, + les garde-fous). Le chemin
> `pg_dump`/`pg_restore` réseau (Postgres managé) n'est pas exerçable hors d'un
> hôte doté de `libpq` — à valider une fois sur Railway (voir ci-dessous).

### Sauvegarde quotidienne hors site (automatique)

Railway ne snapshotte **pas** les volumes et ses snapshots Postgres restent
chez Railway. Dès que les quatre variables `BACKUP_S3_ENDPOINT`,
`BACKUP_S3_BUCKET`, `BACKUP_S3_ACCESS_KEY_ID`, `BACKUP_S3_SECRET_ACCESS_KEY`
sont posées, **le serveur lui-même** lance chaque jour (à partir de
`BACKUP_HOUR_UTC`, défaut 3 h UTC) `npm run backup -- --push --prune --no-local` :
dump `pg_dump` + archive du volume → bucket S3-compatible (Cloudflare R2 :
10 Go gratuits, sans frais de sortie ; Backblaze B2 ; MinIO…), puis rétention
`BACKUP_KEEP_DAYS` (défaut 14, comptés depuis qu'une sauvegarde a été
**remplacée** par la suivante ; **le dernier dossier complet n'est jamais
supprimé**). Un marqueur en base (`app_meta.backup:daily`) garantit **une seule
exécution par jour** même avec deux instances pendant un redéploiement ; un
échec rend le marqueur et le tick suivant (30 min) réessaie. Une configuration
partielle est refusée au boot avec la liste des variables manquantes
(sauvegardes désactivées, l'app démarre). L'image embarque le client PostgreSQL
**18** (dépôt PGDG, `ARG PG_CLIENT_MAJOR=18` dans le Dockerfile) : `pg_dump`
**refuse** un serveur plus récent que lui (« server version mismatch »), donc
la version majeure du client doit être **≥ celle du Postgres managé** (Railway :
18 aujourd'hui). Si Railway passe en 19 : `--build-arg PG_CLIENT_MAJOR=19` ou
change le défaut. Le serveur le vérifie **au démarrage** et journalise un
`[backup] AVERTISSEMENT — pg_dump N est plus ancien que le serveur M` : à lire
après chaque déploiement, avant d'attendre la sauvegarde de 3 h.

Disposition distante : `<BACKUP_S3_PREFIX>/cortex-backup-<horodatage>/{data.tar.gz,
postgres.dump,manifest.json}` — `manifest.json` est envoyé **en dernier** : un
dossier sans manifeste est incomplet (envoi coupé) et sera purgé.

```bash
npm run backup -- --push                  # envoi manuel (depuis un poste avec pg_dump)
npm run backup:verify -- --list           # ce que contient le bucket
npm run backup:verify -- --latest         # rapatrie la dernière et la vérifie
```

### Vérifier une sauvegarde

```bash
npm run backup:verify -- ./backups/cortex-backup-<horodatage>
npm run backup:verify -- --latest                 # la plus récente du bucket
npm run backup:verify -- --remote=<dossier>       # une sauvegarde distante précise
```

Contrôles : empreintes SHA-256, listage de `data.tar.gz`, et `pg_restore -l`
sur `postgres.dump` (la table des matières doit se lire et contenir au moins
une table — un dump tronqué échoue **ici**, pas le jour de la restauration).
Rien n'est restauré. Code de sortie ≠ 0 = sauvegarde inutilisable.

### Avec le stockage objet (§ 3 bis)

Quand `STORAGE_S3_*` est posé, `data.tar.gz` ne contient plus que ce qui reste
sur le disque (bases SQLite, fichiers pas encore dans le seau) ; une archive vide
est alors valide. Le seau, lui, est couvert par la sauvegarde **hors site**
(`--push`, donc la quotidienne) :

- chaque objet du seau est copié dans le bucket de sauvegarde, **une fois par
  contenu** (`<BACKUP_S3_PREFIX>/_objets/<sha256[0:2]>/<sha256>`) : un objet inchangé n'est
  ni relu ni renvoyé, la copie quotidienne est incrémentale ;
- chaque sauvegarde porte l'index du seau à son instant (`objects.json`, clé →
  empreinte, couvert par le manifeste) ;
- **suppressions différées** : un objet supprimé du seau sort des index suivants
  mais reste dans ceux des jours retenus. Il se restaure donc pendant
  `BACKUP_KEEP_DAYS` (14 j) pleins après sa suppression ; son contenu est effacé
  quand plus aucune sauvegarde retenue ne le cite. Seule limite : un objet créé
  **et** supprimé entre deux sauvegardes quotidiennes n'a jamais été copié.

```bash
npm run backup:verify -- --latest --keep=/tmp/b   # + présence de chaque contenu indexé
npm run backup:objects -- /tmp/b/<dossier> --to=/tmp/objets            # essai, empreintes vérifiées
npm run backup:objects -- /tmp/b/<dossier> --to-bucket --yes [--force] # sinistre : remplit le seau STORAGE_S3_*
```

Un fichier supprimé par erreur : `npm run backup:verify -- --list`, puis
`--remote=<dossier d'avant la suppression> --keep=…`, puis `backup:objects --to=…`
et remets le fichier voulu. `bash scripts/restauration-ben.sh` restaure aussi les
objets (étape 7) et échoue si un contenu manque ou si une empreinte diffère.

### Où et à quelle fréquence

- **Automatique** : la sauvegarde quotidienne ci-dessus, dès qu'il y a des
  paiements. Active en plus les **snapshots** du service Postgres dans Railway
  (bretelles).
- **Manuel** : avant chaque migration de schéma et avant tout `restore --force`
  (`npm run backup -- --push --label=avant-migration`).
- **Tester une restauration** de temps en temps sur une base jetable
  (`npm run backup:verify -- --latest` chaque semaine ne remplace pas un vrai
  `restore`) — une sauvegarde jamais restaurée n'est pas une sauvegarde.
- `tests/backup-s3.test.ts` prouve envoi/rétention/planification sur un faux
  magasin S3 et, avec `CORTEX_TEST_PG_URL` + `pg_dump`, le cycle réel
  `pg_dump` → `pg_restore -l`.

## Limites connues

- **`AUTH_ENABLED=1` exige `DB_DRIVER=postgres`** : en SQLite il n'y a qu'une
  base par cours, donc aucune isolation entre comptes. Le démarrage refuse
  désormais cette combinaison — c'est voulu.
- **Solde légèrement négatif possible** sous rafale : le contrôle du solde et
  le débit ne sont pas dans la même transaction. Plusieurs générations lancées
  à la même seconde peuvent toutes passer. Le plafond `SPEND_CAP_USD` reste le
  filet ; à durcir (verrou par utilisateur) si l'usage le justifie.
- **Coût forfaitaire par type** : un QCM de 40 questions coûte le même crédit
  qu'un QCM de 4. Si tu ouvres largement, plafonne les tailles demandées ou
  indexe le coût sur le volume.
- **Annulation** : les crédits ne sont rendus que si la génération n'avait pas
  réellement démarré (au-delà, le fournisseur a déjà été payé). Un échec, lui,
  est toujours remboursé.

- **1 replica obligatoire** (file de jobs PID-based mono-conteneur).
- **Bibliothèque d'annales partagée par cours** : les PDF déposés dans
  Sources (`data/<cours>/refs/`) sont visibles par tous les utilisateurs de ce
  cours — c'est voulu (le matériel d'un cours est commun), mais ne dépose pas
  là un document que tu ne veux pas partager. Les examens générés et les
  screenshots, eux, sont isolés par utilisateur (`data/u/<user>/…`).
- **Isolation (décision)** : le runtime Railway refuse `unshare`, donc aucun
  bac à sable noyau n'est disponible et l'exécution reste désactivée par
  défaut. La vérification Python WebAssembly/Pyodide est prête derrière
  `CORTEX_PYTHON_WASM=1` (banc de charge : `npm run pyodide:load`, borne
  globale `CORTEX_PYTHON_WASM_CONCURRENCY`, défaut 4). Avant de l'activer,
  vérifier dans les logs de build Railway la ligne « ✓ paquets Pyodide en
  local » (sinon pandas serait téléchargé du CDN au premier usage). Le banc
  a tourné sur un Mac, pas sur Railway : après activation, surveiller la
  mémoire et le CPU du service pendant les premières générations. Elle ne
  réactive ni C, ni sympy, ni matplotlib.
  `/api/health` (avec `METRICS_TOKEN`) expose alors `checks.pythonWasm: true` et
  `verification.mode: "python-wasm"` ; sans le flag le mode reste `disabled`.
- Génération d'un examen complet : **10-20 min** (multi-passes + vérification)
  — c'est le prix de la qualité ; l'UI suit le job en direct.
- Magic-link (`AUTH_EMAIL_ENABLED=1`) sans `RESEND_API_KEY` : en production la
  demande de lien **échoue** plutôt que d'écrire un jeton de session dans les
  logs ; hors production le lien est loggé en console (dev).
- Le conteneur **refuse de démarrer** si `AUTH_ENABLED≠1` alors que
  `NODE_ENV=production` (posé par l'image) ou `BILLING_ENABLED=1` : impossible
  d'ouvrir une instance où chaque visiteur serait « owner ».

## Dev local : rien ne change

Sans variable posée, l'app tourne en mode développement : SQLite dans `data/`,
moteur = CLI `claude` locale (`claude -p`), sans authentification —
`cd cortex && npm install && npm run dev`.

---

## 11. Workflow Git et production

- `main` est la seule branche permanente, et la seule qui déploie.
- Les branches de travail partent de `main`, sont fusionnées par pull request
  avec CI verte, puis supprimées.
- Railway est connecté à `main` avec **auto-deploy**. **« Wait for CI » doit
  être activé** (service → Settings → Source) : un déploiement attend alors la
  fin des workflows GitHub Actions du commit, et un workflow en échec le fait
  sauter. Sans ce réglage, tout push sur `main` part en production pendant que
  la CI tourne encore. À vérifier après chaque reconnexion du dépôt : un
  déploiement en attente s'affiche `WAITING` tant que la CI n'a pas fini.
- La CI (`.github/workflows/ci.yml`) joue sur chaque pull request et sur
  `main` : typecheck, build, lint, tests (avec un vrai Postgres), puis build de
  l'image, garde de démarrage, test de fumée et compilation LaTeX réelle.

---

## 12. Ouvrir les inscriptions au public

Le lancement fermé tient à une variable. Pour ouvrir :

| Variable Railway | Avant | Après |
|---|---|---|
| `INVITE_ONLY` | `1` | **supprimée** (ou `0`) |
| `INVITE_EMAILS` | la liste des invités | sans effet, peut rester |

Tout compte Google peut alors s'inscrire : il reçoit `SIGNUP_FREE_CREDITS`
crédits (2), de quoi préparer son premier cours, et il est soumis aux quotas
quotidiens (`DAILY_GEN_QUOTA`, `DAILY_ASSIST_QUOTA`).

À vérifier **avant** de retirer la variable :

- [ ] `TRUST_PROXY=1` : sans elle, la limite de requêtes est commune à tous
      les visiteurs et quelques sessions suffisent à mettre tout le monde en 429.
- [ ] `PUBLIC_DEMO` absente.
- [ ] `SPEND_CAP_USD` au-dessus de la dépense déjà faite ce mois-ci. Ce plafond
      porte sur le **mois calendaire en cours (UTC)** et repart de zéro le 1er :
      atteint, il coupe la génération pour tout le monde jusqu'au mois suivant,
      ou jusqu'à ce qu'on le relève. Dépense du mois : requête du § 7.
      (`SPEND_CAP_PER_USER_USD`, lui, est par compte et par jour.)
- [ ] `SPEND_CAP_PER_USER_USD=15` en prod (ou variable absente : 15 par défaut).
      Le compte propriétaire en est exempté par le code depuis la PR « limites
      d'usage » : si la valeur avait été relevée pour lui, la remettre à 15. Il
      reste soumis au fusible global `SPEND_CAP_USD`. Les étudiants voient leurs
      limites dans **Mon compte › Mon usage** et à côté de chaque bouton de
      génération (`GET /api/usage`), jamais en dollars.
- [ ] Alerte par compte et par heure : `SPEND_ALERT_PER_USER_HOUR_USD` absente (5 $ par
      défaut) ou sous `SPEND_CAP_PER_USER_USD` ; posée, la déclarer aussi dans
      `.railway/railway.ts` (sinon l'apply la supprime). Elle écrit au propriétaire (même
      destinataire que les alertes du mois, ci-dessous) et lève un événement Sentry
      `alert=account_spend_hour` ; le compte est dans l'e-mail et le journal
      `spend_alert.account_hour`, jamais chez Sentry.
- [ ] `RESEND_API_KEY` posée, et `CORTEX_OWNER_EMAIL` ou `PUBLISHER_EMAIL` :
      sans elles, ni les alertes de dépense à 80 % et 100 %, ni celles du rappel
      de reconduction ne partent. Au démarrage, les logs ne doivent montrer ni
      `spend_alert.disabled`, ni `renewal_alert.disabled`, ni
      `renewal_reminder.disabled`.
- [ ] Un plafond de dépense dur côté Anthropic.
- [ ] Console Google Cloud → écran de consentement OAuth : état **« En
      production »**. En « Test », seuls les comptes de test passent, et un
      inconnu voit « accès bloqué » chez Google, avant même d'arriver sur l'app.
- [ ] `LANDING_URL` (ou les quatre `LEGAL_*_URL`) posée : les liens légaux
      apparaissent en pied de page et sur l'écran de connexion.

**Paiements.** Avec une clé Stripe de **test**, une instance ouverte au public
ferme la vente d'elle-même (une carte de test donnerait de vrais crédits) : la
page « Abonnement & crédits » affiche « Les achats ouvrent bientôt ». Laisse
`BILLING_ENABLED=1` : c'est lui qui fait payer les générations en crédits. La
vente ouvre en collant la clé live ([docs/STRIPE-LIVE.md](docs/STRIPE-LIVE.md)).

À vérifier **après** : un compte Google jamais vu se connecte, arrive sur
l'écran de premier lancement, crée un cours, et « Mon compte » affiche un solde
de 2 crédits.

### Mise en ligne commerciale : état au 13/11/2026

Audit du 13/11 (`PRELAUNCH-AUDIT-2026-11-13-commercialisation.md`, hors git ;
copie dans le vault, `projet/Cortex/`). Fait en prod :

- [x] Annales de plus de 10 Mo : le proxy laisse passer tout corps sous le plus
      grand plafond d'envoi + 1 Mio (`lib/body-size-limits.ts`, PR #71).
- [x] `/api/health` public réduit à `{ status }` ; le détail demande
      `Authorization: Bearer $METRICS_TOKEN` (PR #72).
- [x] `AUTH_EMAIL_ENABLED=1` (domaine Resend vérifié, DKIM et SPF en DNS) :
      `/api/auth/providers` doit lister `email` en plus de `google`.
- [x] `LLM_MAX_CONCURRENCY=6`.

Reste, côté Ben (guide pas à pas : `~/Projects/cortex/briefs/ben-actions.sh`) :

- [ ] Écran de consentement Google « En production » (voir la liste ci-dessus).
- [ ] Plafond dur de dépense chez Anthropic, alerte et limite d'usage chez Railway.
- [ ] Avis de situation SIRENE à jour, médiateur de la consommation choisi et
      nommé dans les CGV et les mentions légales.
- [ ] Coût réel par génération (`bash scripts/cout-reel-ben.sh`, lecture seule)
      et essai de restauration chronométré (`bash scripts/restauration-ben.sh`).
- [ ] Premier achat live de bout en bout sans frais : code promo à 100 %
      (§ 7, « Codes promo »), puis retrait des crédits de test.

## 13. Nom de domaine

Tout ce qui dépend de l'adresse publique se lit dans `AUTH_URL` : redirections
OAuth, retours de paiement, portail Stripe, image de partage. La politique de
sécurité (CSP) et les cookies de session ne nomment aucun domaine. Changer de
domaine, c'est donc : des enregistrements DNS, une variable indispensable
(`AUTH_URL`), deux de confort (`LANDING_URL` si la vitrine déménage aussi,
`REDIRECT_FROM_HOSTS` pour renvoyer l'ancienne adresse), et trois réglages chez
des tiers.

Répartition conseillée pour `cortexexam.com` :

| Hôte | Sert | Hébergeur |
|---|---|---|
| `cortexexam.com` et `www.cortexexam.com` | la vitrine | Vercel |
| `app.cortexexam.com` | l'app | Railway |

L'app sur un sous-domaine évite la question du CNAME à la racine, que tous les
DNS n'acceptent pas. (L'app à la racine reste possible si le DNS propose un
enregistrement ALIAS ou l'aplatissement de CNAME.)

### Enregistrements DNS

Les valeurs exactes sont **affichées par chaque service** quand tu y ajoutes le
domaine : copie-les telles quelles. Dans le champ « hôte », saisis seulement la
partie avant `cortexexam.com`.

**App (Railway)** : service `cortex-app` → Settings → Networking → **+ Custom
Domain** → `app.cortexexam.com`. Railway donne **deux** enregistrements, tous
deux obligatoires (sans le TXT, le domaine répond 404) :

| Type | Hôte | Valeur |
|---|---|---|
| CNAME | `app` | celle affichée par Railway (`….up.railway.app`) |
| TXT | celui affiché par Railway | la valeur de vérification affichée par Railway |

Le certificat TLS est émis automatiquement, en général dans l'heure.

**Vitrine (Vercel)** : projet `cortex-landing` → Settings → Domains → ajouter
`cortexexam.com` et `www.cortexexam.com`. Vercel affiche :

| Type | Hôte | Valeur |
|---|---|---|
| A | `@` | l'adresse IP affichée par Vercel |
| CNAME | `www` | la cible affichée par Vercel |

**E-mail (Resend)**, seulement si l'app envoie du courrier (accusés de
rétractation, lien magique) : Resend → Domains → Add Domain. Un sous-domaine
d'envoi est conseillé, par exemple `mail.cortexexam.com` ; les hôtes ci-dessous
s'écrivent alors `send.mail`, `resend._domainkey.mail` et `_dmarc.mail`.

| Type | Hôte | Valeur | Priorité |
|---|---|---|---|
| MX | `send` | `feedback-smtp.⟨région⟩.amazonses.com` (affichée par Resend) | 10 |
| TXT | `send` | `v=spf1 include:amazonses.com ~all` | |
| TXT | `resend._domainkey` | la clé DKIM affichée par Resend (`p=…`) | |
| TXT | `_dmarc` | `v=DMARC1; p=none; rua=mailto:⟨ton adresse⟩;` | |

Une fois le domaine vérifié chez Resend : `AUTH_EMAIL_FROM=Cortex <no-reply@mail.cortexexam.com>`.
Recevoir du courrier sur `support@cortexexam.com` demande un service de
messagerie ou de redirection en plus : tant qu'il n'existe pas, garde l'adresse
de contact actuelle.

### Bascule, dans l'ordre

`bash scripts/golive-ben.sh` déroule ces étapes en guidant (pages ouvertes,
valeurs dans le presse-papiers, variables Railway posées et vérifiées). Ce
qu'il fait, et dans quel ordre :

1. **DNS** : crée les enregistrements, attends que Railway et Vercel affichent
   le domaine comme vérifié. `https://app.cortexexam.com/api/health` doit
   répondre `ok` — l'ancienne adresse marche toujours, rien n'est cassé.
2. **Google Cloud** → Identifiants → client OAuth de l'app : **ajoute** sans
   retirer l'ancien
   - Origine JavaScript autorisée : `https://app.cortexexam.com`
   - URI de redirection autorisée : `https://app.cortexexam.com/api/auth/callback/google`

   Puis écran de consentement : domaine autorisé `cortexexam.com`, page
   d'accueil `https://cortexexam.com`, confidentialité
   `https://cortexexam.com/privacy`, conditions `https://cortexexam.com/terms`.
3. **Railway**, les trois variables ensemble :

   | Variable | Valeur |
   |---|---|
   | `AUTH_URL` | `https://app.cortexexam.com` |
   | `LANDING_URL` | `https://cortexexam.com` |
   | `REDIRECT_FROM_HOSTS` | l'ancien hôte, par ex. `cortex-app-production-6a65.up.railway.app` |

   `REDIRECT_FROM_HOSTS` renvoie l'ancienne adresse vers la nouvelle. Sans
   elle, une connexion commencée sur l'ancienne adresse échoue : ses cookies
   d'état OAuth n'appartiennent pas au domaine que Google rappelle. Le
   healthcheck et le webhook Stripe ne sont jamais redirigés.
4. **Stripe** → Développeurs → Webhooks → l'endpoint → modifier l'URL :
   `https://app.cortexexam.com/api/billing/webhook` (le secret de signature ne
   change pas). Informations publiques : site `https://cortexexam.com`.
5. **Vitrine** : ses liens « ouvrir l'app » pointent sur l'ancienne adresse ;
   remplace-les par `https://app.cortexexam.com` et redéploie (dépôt
   `cortex-landing`). En attendant, l'étape 3 les redirige.
6. **Vérifier** : `https://app.cortexexam.com/login` répond 200 ; l'ancienne
   adresse renvoie vers la nouvelle ; une connexion Google aboutit ; « Gérer
   mon abonnement » et un retour de paiement reviennent sur le nouveau domaine.

Les sessions ouvertes sur l'ancienne adresse ne suivent pas : chacun se
reconnecte une fois. Garde l'ancienne URI de redirection Google et le domaine
Railway quelques semaines, puis retire-les.

## 14. Connecteur MCP (Claude ↔ compte Cortex)

Chaque compte Cortex peut brancher Claude (claude.ai « Connecteurs
personnalisés », Claude Desktop, Claude Code) sur ses propres données avec
l'URL `https://app.cortexexam.com/mcp` : connexion avec le compte Cortex
habituel, écran de consentement, c'est tout. Conception, outils, coûts et
modèle de menace : [cortex/docs/MCP.md](cortex/docs/MCP.md).

**Mise en service** — `bash scripts/mcp-ben.sh` déroule tout (variable, vérifs,
claude.ai, Claude Code). À la main :

1. Railway → service `cortex-app` → variable `MCP_ENABLED=1` (avec `AUTH_URL`
   déjà posée : c'est l'émetteur OAuth et l'adresse publique de `/mcp`).
   Railway redéploie.
2. Vérifier :
   - `https://app.cortexexam.com/.well-known/oauth-protected-resource/mcp` → JSON
     avec `"resource": "https://app.cortexexam.com/mcp"` ;
   - `POST /mcp` sans jeton → `401` avec un en-tête `WWW-Authenticate: Bearer resource_metadata=…`.
3. claude.ai → Paramètres → Connecteurs → Ajouter un connecteur personnalisé →
   URL `https://app.cortexexam.com/mcp` → Se connecter → Autoriser.
4. Claude Code : `claude mcp add --transport http cortex https://app.cortexexam.com/mcp`,
   puis `/mcp` → Authenticate.

Rien à faire dans Google Cloud ni dans Stripe : le connecteur réutilise la
connexion Google de l'app, et toute dépense passe par la même réservation de
crédits que l'interface.

**Réglages** (facultatifs) : `MCP_RATE_LIMIT_PER_MIN` (débit par compte sur
`/mcp`, défaut 120), `MCP_ALLOWED_ORIGINS` (origines de navigateur admises en
plus de l'app, claude.ai, claude.com et localhost).

**Couper** : supprimer `MCP_ENABLED` puis redéployer — `/mcp` et les points
OAuth répondent 404, tous les clients perdent l'accès. Pour une seule
application : Mon compte → Applications connectées → Révoquer.

**À savoir**

- Les jetons sont opaques et stockés hachés (tables `oauth_*` du schéma
  public, créées au démarrage comme les autres tables globales) ; un jeton
  d'accès vit 1 h, le refresh 30 jours et tourne à chaque usage.
- claude.ai appelle depuis des adresses de sortie partagées par tous ses
  utilisateurs (`160.79.104.0/21`) : le rate-limit de bordure (par IP,
  `RATE_LIMIT_PER_MIN`, 240/min par défaut) compte donc tous les comptes
  claude.ai ensemble sur `/mcp` et `/oauth/*`. Sans importance avec quelques
  comptes ; si l'usage grandit et que des 429 apparaissent, relever
  `RATE_LIMIT_PER_MIN`. La limite par compte (`MCP_RATE_LIMIT_PER_MIN`), elle,
  reste individuelle.
- La confirmation par élicitation n'existe que pour les clients 2026-07-28
  (Claude Code) ; claude.ai reçoit un devis puis confirme avec un jeton à
  usage unique (docs/MCP.md § 3).
