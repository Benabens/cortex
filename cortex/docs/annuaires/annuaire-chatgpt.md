# Dossier : ChatGPT (plugins)

Rédigé le 16/11/2026. Chez OpenAI, les « apps » s'appellent désormais **plugins**. Sources :

- ajout par un utilisateur : https://developers.openai.com/apps-sdk/deploy/connect-chatgpt
- soumission à l'annuaire : https://developers.openai.com/apps-sdk/deploy/submission
- règles de revue : https://developers.openai.com/plugins/plugin-guidelines
- format du paquet : https://developers.openai.com/plugins/build/plugins

Deux usages distincts : **n'importe qui peut déjà brancher Cortex** comme serveur MCP personnalisé (rien à
soumettre), et **la publication dans l'annuaire** demande une soumission relue.

---

## 1. Brancher Cortex sans soumission (dès que MCP_ENABLED=1 en prod)

chatgpt.com → **Plugins** → **+** → **Add custom MCP server** → nom « Cortex » → **Connection** : URL
`https://app.cortexexam.com/mcp`, authentification OAuth → « I understand and want to continue » → **Create as
a plugin**. ChatGPT ouvre l'écran de consentement de Cortex, qui affiche « ChatGPT · chatgpt.com » (client
reconnu). Selon l'offre et l'espace de travail, l'ajout de serveurs personnalisés peut être réservé (mode
développeur, administrateur d'un espace Business/Enterprise) : c'est écrit sur la page Assistants.

## 2. Écarts ChatGPT trouvés et corrigés dans cette PR

| Écart | Effet avant | Correctif |
|---|---|---|
| Le document CIMD de ChatGPT (`https://chatgpt.com/oauth/client.json`) déclare `token_endpoint_auth_method: private_key_jwt` | client refusé, connexion impossible en CIMD | accepté quand `none` figure dans `token_endpoint_auth_methods_supported` (c'est le cas) ; Cortex reste un serveur à clients publics, PKCE obligatoire |
| ChatGPT s'identifie au point de jeton par `client_assertion` seule, sans `client_id` | `invalid_client` | identifiant lu dans l'assertion (`sub`, sinon `iss`) ; la sécurité repose sur PKCE et le retour enregistré, comme pour tout client public |
| Retours `https://chatgpt.com/connector/oauth/<id>` | refusés à l'enregistrement | acceptés et reconnus |
| Origine `https://chatgpt.com` absente du CORS | appels depuis le navigateur bloqués | ajoutée (avec claude.ai, claude.com, vscode.dev) |
| Consentement : « Claude Code » écrit en dur, rien pour reconnaître ChatGPT ni repérer une imitation | | « ChatGPT · chatgpt.com » quand le retour ou le CIMD le prouvent ; une application qui se nomme « ChatGPT » sans venir de chatgpt.com est signalée |
| Refus « solde insuffisant » : « Acheter : https://app.cortexexam.com/compte#credits » renvoyé à l'assistant | lien vers un paiement, interdit par les règles | le lien est retiré de tout message d'erreur d'outil ; l'app web le garde |
| Métadonnées OAuth sans documentation, politique ni conditions | | `service_documentation`, `op_policy_uri`, `op_tos_uri`, `resource_documentation`… |

Vérifié par `tests/mcp-oauth-clients.test.ts` et la sonde (`--preset chatgpt,chatgpt-cimd`), jamais contre la
prod depuis ce chantier.

## 3. Règles de revue : où en est Cortex

| Règle (plugin-guidelines) | État |
|---|---|
| Les trois indications `readOnlyHint`, `destructiveHint`, `openWorldHint` en booléens explicites, justes | ✓ sur les 26 outils (plus `idempotentHint`) ; test bloquant |
| `destructiveHint: true` pour les effets irréversibles, `false` seulement pour les ajouts purs | ✓ payants, `set_exam_format`, `report_question` à `true` ; `create_course`, `add_course_source`, `request_upload`, `send_upload_chunk` à `false` |
| Descriptions exactes, sans incitation à appeler l'outil ni consigne cachée | ✓ test anti-injection et anti-marketing |
| **Pas de vente de produits numériques** (abonnements, crédits, jetons) | ✓ le plugin ne vend rien et ne contient plus de lien d'achat ; il dépense des crédits déjà achetés dans l'app, après accord dans la conversation |
| Pas de lien direct vers un paiement | ✓ voir § 2 ; reste `get_account_status` qui renvoie un lien vers `/compte#usage` (page d'usage, pas de paiement : à expliquer si le relecteur demande) |
| Politique de confidentialité : catégories, finalités, destinataires, durées | `https://cortexexam.com/privacy-en` : catégories, finalités, sous-traitants (dont Anthropic) et durées présents ; à relire par l'éditeur avant soumission |
| Convenable pour les 13-17 ans | ✓ outil d'étude, aucun contenu sensible |
| Compte de démo complet, **identifiant + mot de passe**, sans inscription, sans 2FA, sans lien magique | ✓ connexion relecteur (PR « connexion-relecteur ») : à activer après fusion, voir § 5 |

## 4. Champs de soumission (platform.openai.com/plugins)

Le paquet est prêt dans `docs/annuaires/chatgpt-plugin/` (`plugin.json`, `mcp.json`), d'après le format
documenté ; `plugin.json` et `mcp.json` validés contre les schémas agent-plugins 1.0.0, à l'exception du bloc
`extensions["com.openai"].auth` de `mcp.json` que la doc d'OpenAI place dans le serveur alors que le schéma
générique ne le prévoit pas (la doc d'OpenAI fait foi pour ChatGPT). Reste un seul `TODO` : la vidéo
de démo (`demo_recording_url`).

| Champ | Limite | Valeur |
|---|---|---|
| Display Name | 30 | `Cortex Exam` (11) : même nom que la fiche Claude, où « Cortex » était déjà pris |
| Short Description | 30 | `Mock exams from your courses` (28) |
| Long Description | 4000 | dans `plugin.json` (≈ 1 200 caractères) |
| Developer Name | 80 | `Benjamin Abensur EI (Benabens)` |
| Category | | Education |
| Website / Support | https | `https://cortexexam.com/mcp` ; contact support : `support@cortexexam.com` (décision de l'éditeur, 16/11) |
| Privacy / Terms | https | `https://cortexexam.com/privacy-en`, `https://cortexexam.com/terms-en` |
| Logo | carré ≥ 48 px | `public/mcp-icon-512.png` copié en `assets/logo.png` |
| Couleur | | `#2764EC` (accent de l'app) |
| Prompts par défaut | 3 × 128 | dans `plugin.json` |
| Cas de test | 5 positifs, 3 négatifs | dans `plugin.json` (`review.test_cases`) |
| Commerce | | `false`, avec l'explication dans `commerce_description` |
| Pays | | à choisir (la France et la Suisse au minimum) |
| Traductions | | fr-FR possible plus tard : la page et l'app sont en français |

Construire le ZIP (fichiers à la racine de l'archive, logo copié depuis `public/mcp-icon-512.png`) :

```
cd cortex && bash scripts/build-chatgpt-plugin.sh
```

L'archive `cortex/cortex-chatgpt-plugin.zip` est ignorée par git (elle se reconstruit). Le script refuse un
manifeste illisible, une limite du formulaire dépassée, une version différente de `MCP_SERVER_VERSION` ou un
`TODO` ailleurs que dans `demo_recording_url` (simple avertissement pour celui-là). Il est reproductible : mêmes
sources, même archive ; l'empreinte sha256 affichée à la fin identifie ce qui a été téléversé.


Les cas de test supposent le compte démo du § 5 (cours `DEMO-101`). Le cas « generate_drill » montre le devis
(le coût exact annoncé par le premier appel), puis, après un « oui », un `job_id` : `get_job_status` rend la question
(en 1 à 3 minutes en général).

## 5. Compte de démo : connexion par mot de passe réservée à la revue (voie retenue)

La revue ChatGPT exige un identifiant et un mot de passe utilisables tels quels : **pas de lien magique, pas de
code par e-mail, pas de 2FA, pas d'inscription**. Un compte Google dédié a été écarté (Google défie souvent une
connexion depuis un appareil inconnu, ce qui ferait échouer la revue).

Voie retenue (décision de l'éditeur, 16/11) : la **connexion relecteur** (`lib/review-login`), commune aux deux
annuaires. Sur `/login`, un lien discret « Accès relecteur » ouvre un formulaire e-mail + mot de passe ; elle
n'existe que si `REVIEW_LOGIN_EMAIL` et `REVIEW_LOGIN_PASSWORD_HASH` sont posées, n'ouvre que ce compte, jamais
propriétaire, limitée en débit, et se coupe à `REVIEW_LOGIN_UNTIL` avec les sessions ouvertes par elle. Le
consentement OAuth du plugin passe par elle (`/oauth/authorize` → `/login` → retour, `e2e/review-login.spec.ts`).

**Activer, préparer le compte (80 crédits, cours DEMO-101) et couper après la revue** : `annuaire-claude.md`, § 4
(mêmes commandes, même compte). Les identifiants se saisissent dans le formulaire de soumission, jamais dans le
paquet ni dans le dépôt.

## 6. Ce que l'éditeur doit faire lui-même

État au 27/11/2026 : **publié** sous « Cortex Exam » 1.2.0 (id `asdk_app_6afc9440175c819188601425ad740f98`), fiche
publique https://chatgpt.com/plugins/plugin_asdk_app_6afc9440175c819188601425ad740f98 (lien ajouté en tête de
l'installation sur `/mcp`, `/mcp-fr` et de `/compte/assistants`, PR « annuaires-liens », 29/11/2026).

1. Faire vérifier l'organisation OpenAI (individuelle ou entreprise, au nom de l'éditeur) ; soumettre depuis le
   compte propriétaire ou un membre avec « Apps Management Write ».
2. ~~Compte démo~~ : actif depuis le 17/11 (`scripts/review-account.ts` lancé en prod), **mêmes identifiants que
   pour la revue Claude** ; ils se saisissent dans le formulaire, jamais dans le paquet ni dans le dépôt. Vérifier
   avant de soumettre que `REVIEW_LOGIN_UNTIL` couvre aussi la revue ChatGPT, souvent plus longue.
3. **Vidéo de démo** (seul `TODO` restant) : connexion par « Accès relecteur », consentement, liste des cours,
   devis puis génération, contre la prod. Mettre son URL dans `demo_recording_url` de `plugin.json` (PR), puis
   reconstruire le ZIP.
4. ~~Raison sociale~~ : « Benjamin Abensur EI (Benabens) » (`author.name`, `developerName`), nom affiché
   « Cortex Exam ». Restent : relire la politique de confidentialité, choisir les pays (France et Suisse au minimum).
5. Construire le ZIP (`cd cortex && bash scripts/build-chatgpt-plugin.sh`, § 4), noter l'empreinte sha256 affichée,
   le téléverser sur platform.openai.com/plugins et remplir les identifiants relecteur.
6. Savoir qu'OpenAI rescanne le serveur chaque jour : un outil ajouté ou une description changée se relit (la
   1.2.0 a retiré tout coût chiffré des descriptions, PR #130).

Non vérifié : la page du format de manifeste citée en premier par OpenAI (`/plugins/build/manifest`) renvoyait
404 le 16/11 ; le format ci-dessus vient de `/plugins/build/plugins`. Vérifier au moment de soumettre.
