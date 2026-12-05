# Serveur MCP de Cortex

Le connecteur qui permet à n'importe quel compte Cortex de brancher son assistant (Claude, ChatGPT,
Claude Code, Cursor, VS Code, Codex, Gemini CLI, tout client MCP distant) sur ses propres données, avec
l'URL `https://app.cortexexam.com/mcp`. Marche à suivre par client dans l'app : `/compte/assistants`
(section 8). On se connecte avec son compte Cortex habituel (Google via Auth.js),
on accepte un écran de consentement, et c'est tout : aucune clé à copier.

Rédigé le 26/10/2026. Spec lue ce jour-là sur modelcontextprotocol.io.

---

## 1. Ce qui est servi, et pourquoi ces choix

| Sujet | Choix | Raison |
|---|---|---|
| Spec MCP | **2026-07-28** (en vigueur) + **2025-11-25 / 06-18 / 03-26** via `initialize` | claude.ai et Desktop parlent encore l'ère 2025 (`initialize`) ; Claude Code (runtime v2) négocie 2026-07-28. Les deux ères sont servies sur le même point. |
| SDK | **`@modelcontextprotocol/server` 2.4.0** (SDK officiel, ligne stable v2) | `@modelcontextprotocol/sdk` 1.x est la ligne de maintenance, plafonnée à 2025-11-25 et sans 2026-07-28 prévu. La v2 sert les deux ères **sans état** depuis un handler `Request → Response`, ce qui colle à une route Next. |
| Transport | Streamable HTTP, `POST /mcp`, **sans état** (`createMcpHandler`) | Aucune session en mémoire : rien ne se perd à un redéploiement, rien ne grossit. `GET`/`DELETE` → `405` (spec). |
| Hébergement | **dans l'app Next.js** (même conteneur Railway, même Postgres) | Réutilise sans copie les contrôles d'accès, quotas, crédits et le contexte de tenant de `lib/`. Un service séparé aurait dû dupliquer la logique métier ou l'appeler par HTTP. |
| Autorisation | Cortex est **son propre serveur OAuth 2.1** | Spec MCP « Authorization » 2026-07-28 : RFC 9728 (ressource protégée), RFC 8414 (métadonnées AS), PKCE S256 obligatoire, RFC 8707 (`resource` lié au jeton), CIMD recommandé + DCR (déprécié, gardé en compatibilité), refresh tournant, révocation RFC 7009, `iss` RFC 9207. |
| Jetons | **opaques** (`cx_at_…`, `cx_rt_…`), stockés **hachés** (SHA-256) en base | Révocables instantanément (une ligne), aucun secret de signature à gérer ; le conteneur est unique, la recherche par index suffit. |
| Activation | **`MCP_ENABLED=1`** (opt-in) | Invariant n° 6 : une fonctionnalité s'active par configuration. Sans la variable, `/mcp`, `/.well-known/oauth-*` et `/oauth/*` répondent 404. |

### Écart signalé par rapport au brief

- Le brief nomme `@modelcontextprotocol/sdk` « dernière version stable ». Le SDK officiel stable est
  désormais publié sous `@modelcontextprotocol/server` (v2) ; `@modelcontextprotocol/sdk` 1.32.2 est la
  ligne de maintenance. J'ai suivi l'intention (SDK officiel, dernière version stable), donc la v2.
- « Migration drizzle » : les tables globales de Cortex (utilisateurs, crédits, abonnements…) ne passent
  pas par drizzle mais par la DDL idempotente de `db/auth-store.ts`, appliquée au démarrage sur SQLite
  comme sur Postgres (drizzle ne décrit que le schéma SQLite d'un tenant). Les tables OAuth suivent le
  mécanisme réel du dépôt ; une migration drizzle aurait été un second mécanisme jamais appliqué en prod.

## 2. Architecture

```
claude.ai / Desktop / Claude Code
        │  POST /mcp  (Authorization: Bearer cx_at_…)
        ▼
proxy.ts ── /mcp, /.well-known/oauth-*, /oauth/{register,token,revoke} : publics (pas de cookie)
        │   /oauth/authorize (+ /decision) : derrière la session Auth.js (sinon → /login)
        ▼
app/mcp/route.ts ──► lib/mcp/http.ts  handleMcp(req)
                        1. MCP activé ? Origin autorisée ?
                        2. jeton → lib/oauth verifyAccessToken (audience = /mcp) → 401 + WWW-Authenticate
                        3. limite de débit par compte (en mémoire, conteneur unique)
                        4. createMcpHandler(factory) — une instance McpServer par requête
                              └─ lib/mcp/server.ts  buildServer({ era })
                                    pour chaque outil de lib/mcp/tools/* :
                                    portée (403 insufficient_scope) → Zod(entrée) → compte + cours
                                    (runWithUser / runWithCourse) → confirmation si coût
                                    → run() → Zod(sortie) → plafond de taille → rendu « données »
                                    → journal (sans contenu ni jeton)
                                         │
                                         ▼
                             lib/ (inchangé) : courses, program, weaknesses, search, exam,
                             jobs, generation, drill, check-solution, billing/reserve…
```

Modules, en profondeur (interface étroite, beaucoup derrière) :

| Module | Interface | Ce qu'il cache |
|---|---|---|
| `lib/oauth/server.ts` | `validateAuthorizeRequest`, `createConsentTicket`, `decideConsent`, `exchangeToken`, `revokeToken`, `verifyAccessToken`, `listConnectedApps`, `revokeConnectedApp` | PKCE, usage unique des codes/tickets/refresh (transactions), rotation et détection de vol, audience, empreintes |
| `lib/oauth/clients.ts` | `registerClient`, `findClient` (+ `redirectUriMatches`, `isPublicAddress`) | DCR, lecture CIMD durcie (SSRF), cache, règles d'URL de retour |
| `lib/oauth/routes.ts` | un handler `Request → Response` par point OAuth + `prepareConsent` | formats RFC (erreurs, CORS, no-store), lecture bornée des corps |
| `lib/mcp/http.ts` | `handleMcp(req)` | activation, Origin, bearer, débit, ères MCP |
| `lib/mcp/server.ts` | `buildServer(ctx)` | enregistrement des outils, validation, erreurs typées, rendu, journal |
| `lib/mcp/tool.ts` | `defineTool({...})` | contrat « une capacité = un fichier » |
| `lib/mcp/confirm.ts` | `confirmCost(...)` | élicitation MRTR **ou** devis à jeton unique, selon le client |
| `lib/generation.ts` | `startGenerationJob(type, target)` | séquence job actif → pré-checks → réservation → worker, partagée avec `POST /api/exams/generate` |

Aucune logique métier n'est copiée : les outils appellent les fonctions de `lib/` que les routes de
l'app appellent déjà. La seule extraction (`lib/generation.ts`) remplace le corps de
`app/api/exams/generate/route.ts`, dont la réponse HTTP est inchangée.

## 3. Outils exposés

Noms et descriptions en anglais (lus par le modèle) ; les réponses gardent la langue des contenus.
Suivi d'un job (`get_job_status`) : l'erreur et l'étape sont en anglais quand le worker a rangé leur forme sans langue (code d'erreur, fin d'examen, reprise, file d'attente) ; sinon la phrase française d'origine, que le modèle reformule pour l'étudiant (`localizeJob`, repli « raw »).
Tous les outils prennent un `course` facultatif : identifiant, code (« COMP 201 »), nom du cours ou un
morceau de son nom ou de son code (« enjeux mondiaux »), accents, casse et ponctuation ignorés ; absent, le
seul cours du compte est pris, sinon l'outil liste les cours et demande lequel. Plusieurs cours au même rang
(« CS 2 ») : l'outil les liste au lieu d'en prendre un ; introuvable : l'erreur liste les cours du compte.
`create_course` refuse un code déjà pris à la ponctuation près (« CS 250 » = « CS-250 »).
Les `job_id` sont numérotés **par cours** : la consigne de suivi des outils payants (`track_with`) nomme le
cours, et `get_job_status(job_id)` sans cours cherche le job dans chaque cours du compte (un seul l'a : pris ;
plusieurs : liste des candidats avec type et date). Sans `job_id`, un drill qui s'écrit compte comme en cours.

Annotations (16/11/2026) : **les quatre indications sont explicites sur chaque outil** (`annotations`
de `ToolDef`, obligatoire ; le registre refuse de démarrer sans elles). Les annuaires l'exigent
(Claude : `title` + `readOnlyHint`/`destructiveHint` ; ChatGPT : les trois booléens), et les valeurs par
défaut de la spec (destructif, monde ouvert) seraient fausses. Règles, vérifiées par
`tests/mcp-identity.test.ts` :

| Outils | readOnly | destructive | idempotent | openWorld | Pourquoi |
|---|---|---|---|---|---|
| lecture (`list_courses`, `get_*`, `search_course_materials`) | true | false | true | false | ne change rien, ni crédits ni quota |
| payants (`generate_mock_exam`, `generate_drill`, `check_answer`, `prepare_course`, `prepare_series`, `generate_figure`) | false | **true** | false | false | dépense de crédits irréversible (ChatGPT : « effets potentiellement irréversibles ») |
| `set_exam_format` | false | **true** | true | false | remplace ou efface le format déclaré |
| `report_question` | false | **true** | false | false | retire la question des révisions de l'élève |
| `create_course` | false | false | false | false | ajout pur (code déjà pris refusé) |
| `add_course_source` | false | false | false | **true** | ajout pur (jamais d'écrasement) ; lit une URL fournie |
| `request_upload` | false | false | false | false | ajout pur : rend un ticket d'envoi à usage unique |
| `send_upload_chunk` | false | false | **true** | false | renvoyer un morceau le remplace ; le dernier range le fichier |
| `start_session`, `get_student_profile`, `get_course_file` | true | false | true | false | lecture (méthode, fiche, copie des notes) |
| `export_course`, `compare_with_previous` | true | false | true | false | lecture (archive des notes, comparaison de deux documents du cours) |
| `get_exercise`, `get_semester_overview`, `build_revision_page` | true | false | true | false | lecture (énoncé sans corrigé, point du semestre, kit d'une page de révision) |
| `render_cheat_sheet` | false | false | false | false | ajout pur : chaque appel compose un nouveau PDF (`fiche-<id>.pdf`) |
| `reveal_solution` | false | false | true | false | ajoute une tentative « révélée » (l'exercice compte comme raté) ; rejouable |
| `update_student_profile`, `sync_course`, `write_course_file`, `import_exam_calendar` | false | **true** | true | false | remplacent un champ ou la copie d'une note (jamais sans garder l'autre version en cas de conflit) ; rejouables |

Chaque outil porte aussi un `userSummary` (une phrase en français) affiché par la page Assistants.
Seuls les outils d'ajout écrivent (créer un cours, y ranger un fichier, l'envoyer par ticket, lancer sa
préparation), plus ceux de la méthode (fiche étudiant, copie des notes .md : remplacées, jamais perdues) ;
aucun outil ne supprime un cours ou un document, ni ne touche au paiement.

Schémas de sortie : chaque `outputSchema` est publié **tolérant aux champs en plus** (pas de
`additionalProperties: false`), et la sortie est validée strictement côté serveur avant l'envoi.
claude.ai garde la liste d'outils en cache et rejetait une réponse portant un champ ajouté depuis
(« data must NOT have additional properties », 28/10/2026, `format` et `note` de `generate_mock_exam`).
Testé contre le validateur des clients MCP : `tests/mcp-output-schema.test.ts`.
**Seule la racine est tolérante** : les objets imbriqués (ex. `costs` de `get_account_status`) sont
encore publiés fermés. Un champ nouveau va donc à la racine (`costs_by_type`, 13/11), jamais dans
un objet imbriqué existant ; `tests/mcp-tools.test.ts` montre qu'un ajout dans `costs` serait rejeté.

### Lecture (portée `cortex.read`, gratuites)

| Outil | Entrée | Sortie |
|---|---|---|
| `list_courses` | — | cours du compte : id, code, nom, établissement, langue, date d'examen, jours restants, lien vers l'app |
| `get_study_plan` | `course?` | maîtrise et couverture pondérées, notions à revoir, répétition espacée, chapitres du plan, notion prioritaire + 3 suivantes, notions (40 max, par priorité), compte à rebours |
| `get_weak_points` | `course?`, `limit?` (≤ 50) | points faibles par gravité (sujet, thème, description bornée), regroupement par thème, concepts dus en répétition espacée |
| `get_results` | `course?`, `limit?` (≤ 30) | examens blancs générés (date, statut, nb de questions, vérification), scores de maîtrise par notion, retours notés |
| `search_course_materials` | `course?`, `query` (2-200 car.), `limit?` (≤ 30) | passages des sources du cours (titre, type, extrait d'environ 300 caractères autour du passage, termes entre « ») ; une source marquée hors programme (titre ou début de note) passe après les supports du cours, type suffixé « (hors programme) » ; les notes .md synchronisées de l'étudiant (`course_notes`, colonne `text_norm`, jamais une copie de conflit) entre les deux, `source_title` = leur chemin ; jamais le corrigé d'une feuille (D7, `isSheetSolution`) |
| `get_account_status` | — | solde (achetés + abonnement), coûts (`costs`, figé depuis #52 ; détail par type, QCM compris, dans `costs_by_type`, lu dans `CREDITS_COST_JSON`), quotas du jour utilisés / plafonds |
| `get_job_status` | `course?`, `job_id?` | état d'une génération (statut, avancement, étape, erreur) ; terminée : énoncés de l'examen (+ corrigés si `include_solutions`) et liens vers l'app ; drill terminé : `drill` (énoncé, indices, corrigé) ; correction terminée : `check` ; sans `job_id` : job en cours + récents |

### Génération (portée `cortex.generate`, coût annoncé puis confirmé)

| Outil | Entrée | Coût | Sortie |
|---|---|---|---|
| `generate_mock_exam` | `course?`, `chapter?` (numéro ou titre du plan), `focus?` (≤ 400, un **thème**, jamais un format), `target?` (`error_log` : les 3 règles les plus coûteuses du journal d'erreurs, `what_comes_up` : les pièges de « ce qui tombe », ajoutés au thème), `format?` (`written` / `mcq`, pour cet examen seulement), `exercise_count?` (écrit 1-12, QCM 1-40), `confirmation_token?` | `exam` (8 exercices inclus, puis la moitié du tarif par tranche de 4) ; QCM au tarif de `qcm` par tranche de 26 points (`costForJob`) ; 1 génération du quota du jour (`DAILY_GEN_QUOTA`) | `job_id` → suivre avec `get_job_status` (10-20 min ; un QCM terminé y rend ses questions et options). Le format vient de `lib/exam-format` : annales > format déclaré (`set_exam_format`, `create_course`) > questions d'exemple officielles > consignes d'examen > **inconnu → refus `format_required` avant tout devis**, avec ce qu'il faut demander. `format` vaut déclaration pour cet examen, sauf face à des annales (leur format fait la règle, `note` le dit). Le focus ne change jamais le format (« ~20 QCM » dans le focus ne fait pas un QCM). `note` dit le format suivi et d'où il vient (pas de nouveau champ de sortie : un client en cache le rejetterait) |
| `generate_drill` | `course?`, `concept?` (≤ 500 ; défaut : la règle la plus coûteuse de `notes/journal-erreurs.md`, puis le point faible le plus grave, puis un piège de « ce qui tombe », puis le concept en retard), `target?` (`error_log` / `what_comes_up` : cette source seule), `confirmation_token?` | `assist` ; 1 assistance du quota du jour (`DAILY_ASSIST_QUOTA`) | `job_id` (champ `job`, statut `started`) → `get_job_status` rend la question type examen, 5 indices progressifs (le 5e = l'étape décisive) et le corrigé, en 1-3 min. Job « drill » (`lib/drill-job`, Opus 5.5 à l'effort haut si `LLM_ALLOW_OPUS=assist` ou `1`) : le prix d'une aide réservé AVANT le job (rafale, quota, solde : refus immédiat sans job), worker sous preuve d'aide, exercice rangé dans `checkpoint_json` ; un drill à la fois par cours (`already_running`, sans débit) ; remboursé selon la règle des aides (réponse illisible ou coupée, indisponible : rendu ; panne du fournisseur : due). File à part `MAX_GLOBAL_ASSIST_JOBS` (défaut 4), jamais derrière les examens. L'app web garde son drill synchrone (`/api/drill`). Une réponse coupée est relancée UNE fois, plus petite (corrigé abrégé, 6 000 jetons, effort bas), jamais à l'identique |
| `check_answer` | `course?`, `statement` (≤ 8000) **ou** `sheet` + `exercise` (feuille rangée sur Cortex), `answer` (≤ 8000), `confirmation_token?` | `assist` ; 1 assistance du quota du jour | `job_id` (champ `job`, statut `started`) → `get_job_status` rend `check` : verdict, barème critère par critère, score, retour, solution. Avec `sheet` + `exercise` (méthode, Pro) : jugé avec le corrigé officiel, `solution_withheld`, retour et critères filtrés (D7), solution vide, tentative notée, `journal_entry` si ce n'est pas juste. Job « check » (`lib/check-job`, depuis le 22/11 : « opus » — Opus 5.5 à l'effort haut si `LLM_ALLOW_OPUS=assist` ou `1`, sinon Sonnet 5 — avec 200 s de délai dans la requête, 56 s mesurées en prod) : même règle que le drill (réservé avant le job, worker sous preuve d'aide, remboursé selon la règle des aides, file `MAX_GLOBAL_ASSIST_JOBS`). Une correction à la fois par cours : une seconde est refusée (`conflict`) AVANT le devis, jamais rendue comme « déjà en cours » (ce serait la note d'une autre réponse). La correction de l'app web reste synchrone |

Les coûts viennent des mêmes fonctions que l'app (`creditCost`, `costForJob`, `CREDITS_COST_JSON`) :
changer un tarif change le devis MCP. Un examen déjà en cours est réutilisé sans devis ni débit, comme
dans l'app. Les pré-checks propres à l'examen (corpus ingéré, moteur LaTeX, place disque) s'exécutent à la
confirmation, dans `startGenerationJob` : un refus à ce stade ne débite rien.

**Compte du propriétaire** (`CORTEX_OWNER_EMAIL`, ou `CORTEX_OWNER_USER_ID`) : rien n'est débité ni compté
contre lui, dans l'app comme ici (`lib/billing/owner.ts`, un seul point de décision consulté par la
réservation et les pré-contrôles ; `dailyLimit` pour l'affichage). Son devis annonce donc 0 crédit et
aucun quota, et la confirmation reste demandée. Il est aussi exempt du fusible du jour par compte
(`SPEND_CAP_PER_USER_USD`, décision du 15/11). Restent actifs pour lui : le fusible global de **dépense**
réelle (`SPEND_CAP_USD` du mois, qui borne aussi une boucle d'agent ou un jeton volé sur son compte), la
limite par compte du point MCP, l'enregistrement des coûts dans `llm_usage` et le quota de stockage.

**Limites d'usage** : `get_account_status` renvoie `usage_limits`, calculé par la même fonction que
la page « Mon usage » et que la réservation (`lib/billing/limits` `getUsageLimits`) : pour chaque type
de génération, combien il en reste, la limite qui borne et sa remise à zéro ; et chaque limite
(utilisé, plafond, restant, unité, remise à zéro). Jamais de montant en dollars. Les outils payants
refusent AVANT le devis et avant tout job, avec le message que l'app afficherait ; le devis ajoute
« Après celle-ci, il te restera… ».
Sans variable de propriétaire, personne n'est exempté.

### Ajout de cours et de supports (portée `cortex.write`, tous les comptes)

Proposée à **tout** compte à l'écran de consentement (case « Ajouter des cours et des supports », cochée
par défaut et décochable comme « Générer »). Sans elle, ces outils répondent `403 insufficient_scope`.
Mêmes règles que l'app : créer un cours et ranger un support sont gratuits, mais comptent dans le quota de
stockage (150 Mo par défaut pour un compte gratuit, davantage avec les achats). L'app n'a ni limite de nombre de cours ni paywall sur ces deux gestes. La
préparation coûte ses crédits habituels (`prepare`) et une génération du quota du jour, annoncés puis
confirmés comme `generate_mock_exam` ; elle exige donc aussi `cortex.generate`. Le compte du propriétaire
garde son seul privilège : rien ne lui est débité ni compté (devis à 0 crédit). Pas d'outil de suppression.

| Outil | Entrée | Effet |
|---|---|---|
| `create_course` | `name` (2-80), `code?` (≤ 24), `university?`, `language?` (fr, en, de, it, es, pt, nl ; absente : détectée sur les annales puis les supports, anglais en attendant), `exam_date?` (AAAA-MM-JJ), `exam_format?` (`kind` qcm/exercises/mixed/essay/oral, `question_count?`, `duration_min?`, `language?`, `answer_mode?` single/multiple/mixed) | crée le cours comme « Nouveau cours » (`buildCourseRow`), avec son format d'examen déclaré s'il est donné ; refuse un second cours au même code (`conflict`) |
| `set_exam_format` | `course?`, `kind?`, `question_count?`, `duration_min?`, `language?`, `answer_mode?` (single : une seule bonne réponse, défaut quand rien ne dit le contraire ; multiple ; mixed), `clear?` | déclare (ou efface) le format d'examen du cours (colonne `courses.exam_format`, comme la fiche du cours dans l'app) et rend le format que suivra le générateur ; le mode de réponse est dit dans `summary` (pas de nouveau champ de sortie) ; gratuit ; des annales analysées restent prioritaires |
| `add_course_source` | `course?`, `url?` **ou** `text?` (≤ 200 000 car.) **ou** `file?` (fichier de la conversation passé par ChatGPT : `_meta["openai/fileParams"] = ["file"]`, son `download_url` est lu comme une URL publique ; les autres clients ignorent l'indication), `title?`, `category?` (`past_exam`, `lecture`, `exercises`, `notes`, `sample_questions` = questions d'exemple officielles, `exam_info` = consignes d'examen ; défaut : deviné du nom comme l'import) | range le fichier dans le cours (`lib/course-source.ts`) et lance tout de suite son indexation, gratuite et sans modèle, comme un dépôt par ticket (`indexNewMaterial` ; au-delà de `DAILY_INGEST_QUOTA` (gratuit, défaut 20) ou `DAILY_INGEST_QUOTA_PRO` (défaut 100, D9), elle attend `prepare_course`) ; URL : https publique seulement, lue par `lib/public-https` (IP littérales et résolues vérifiées, y compris une IPv4 portée par une IPv6 ; aucune redirection suivie, seul l'hôte de destination est rapporté ; 30 s au total, 30 Mo), PDF (signature `%PDF-` exigée), HTML ou texte ; quota de stockage vérifié **avant** de télécharger, au plus `SOURCE_FETCH_PER_HOUR` lectures d'URL par compte et par heure (30 par défaut en déploiement gardé ; c'est le serveur qui télécharge), chemin confiné, jamais d'écrasement (`-2`, `-3`…) |
| `request_upload` | `course?`, `filename` (.pdf, .md, .txt, .html), `category?` (comme `add_course_source`) | rend une URL **à usage unique**, valable 30 min, liée au compte, au cours, au nom et à la catégorie (`lib/method/upload.ts`, table globale `upload_tickets`, empreinte seule) ; le fichier est envoyé par `PUT` (corps brut, `curl -T`) ou `POST` multipart (champ `file`, `curl -F`) à `/api/upload/<ticket>`, puis rangé par `addFileSource` (mêmes gardes que l'app : quota de stockage et d'index, signature PDF, dédoublonnage) et l'ingestion du cours démarre comme après un dépôt dans l'app. Un fichier refusé (format, PDF invalide, corps vide, trop gros) **ne brûle pas** le ticket. `how_to` donne la commande shell, le code navigateur et les secours |
| `send_upload_chunk` | `upload_url`, `part`, `parts`, `data_base64` (≤ 16 000 car.) | secours sans shell ni navigateur, pour les **petits** fichiers (256 Ko au plus : le modèle recopie chaque caractère, ≈ 5 000 jetons par morceau) : base64 par morceaux, dans le désordre et renvoyables ; le dernier morceau manquant range le fichier par le même chemin que l'envoi HTTP. Ticket d'un autre compte = « introuvable ». Morceaux en table globale `upload_chunks`, effacés à l'assemblage, avec le cours ou le compte, et dès que leur ticket n'est plus ouvert (purge au fil des envois) |
| | | **Ce qui marche selon le client** (preuves du 01/12/2026, `docs/plans/methode-mcp.md` côté Ben) : shell local (Claude Code) : `curl -T` et `curl -F` → 201, fichier indexé ; Codex CLI : bac à sable réseau coupé par défaut (curl code 7), 201 dès que `sandbox_workspace_write.network_access=true` ; navigateur d'une autre origine (Chromium headless, `fetch` PUT) : 201, CORS respecté. Non prouvés sans Ben : bac à sable de claude.ai / Claude desktop (le domaine de Cortex doit être ajouté aux domaines autorisés), Claude in Chrome réel (une page avec une politique `connect-src` stricte bloquerait le PUT : repli `how_to.small_files` ou `how_to.app`), ChatGPT (fichier joint passé à `add_course_source.file`). `how_to.if_blocked` dit à l'assistant quoi faire dans chaque cas |
| `prepare_course` | `course?`, `confirmation_token?` | devis puis confirmation (tarif `prepare`, 1 génération du jour), puis le job `prepare` (ingestion → format → plan), le même que le bouton de l'app (`startPrepareJob`) ; une préparation déjà en cours est réutilisée sans devis ni débit ; suivi avec `get_job_status` |

### La méthode (portées `cortex.read` / `cortex.write`, sans crédit ; Pro avec la facturation, D9) — `docs/METHODE.md`

La méthode de travail embarquée dans l'assistant de l'étudiant (spec `methode-claude-mcp-v1`, phases 1-2).
Le métier vit dans `lib/method/` ; les outils n'en sont que des adaptateurs. Avec `BILLING_ENABLED=1`,
`start_session`, `sync_course`, `write_course_file`, `update_student_profile`, `compare_with_previous`,
`import_exam_calendar` et les outils de la phase 3 (tuteur, préparateur, schémas, point du semestre) répondent `plan_required` au plan gratuit (`lib/method/access.ts`, `METHOD_FOR_ALL=1` pour
l'ouvrir) ; lire sa fiche et ses notes, et les exporter, reste permis. Ce refus n'est pas sec : il dit ce qui
est réservé à Pro, ce que fait le gratuit, et donne la page du compte (`<app>/compte`, jamais une page de paiement).

**Premier contact** (`lib/method/first-contact.ts`, 05/12/2026) : tant que l'onboarding n'est pas fait
(`tech.onboarding_steps_done` ≠ `true`), le premier appel d'outil d'une conversation, quel qu'il soit, porte en tête
un bloc `[first_contact]` (et `structuredContent.first_contact`) : présenter Cortex en 3-4 lignes puis proposer
l'installation (`start_session` role `onboarding`) ; fiche commencée → proposer de reprendre ; compte gratuit → même
présentation + ce qui est Pro. Le serveur étant sans état, une conversation = suite d'appels d'un même grant sans
trou de plus de `MCP_CONVERSATION_IDLE_MIN` (30 min) ; réclamation atomique dans `mcp_conversations`, faite quand
le résultat part (pas sur une élicitation). Le bloc dit au modèle de l'ignorer s'il a déjà présenté Cortex dans la
conversation (pause longue). Gratuit (ne peut pas finir l'onboarding) : au plus une présentation par semaine et par connecteur. Textes :
`messages/*.json` → `mcpFirstContact` (copie à retoucher : vault `projet/Cortex/Premier contact MCP - textes.md`).

| Outil | Arguments | Comportement |
|---|---|---|
| `start_session` | `role` (orchestrator, lecture, exercises, preparer, onboarding), `course?` | consigne du rôle (playbook `lib/method/playbook/*.md`), résumé de la fiche, dernier compte rendu de `notes/avancement.md` et sa ligne « Next », date de la copie de chaque note, `to_pull` ; à l'onboarding : le préréglage de l'établissement déclaré et le texte de la tâche de nuit |
| `get_student_profile` / `update_student_profile` | — / `changes[{key, value, provenance}]` | fiche par compte (table globale `student_profiles`), clés fixées dans `lib/method/profile.ts`, chaque champ avec sa provenance (`declared`, `deduced`, `confirmed`) et sa date ; une déduction n'écrase jamais un champ dit ou confirmé (`kept`) ; tout ou rien |
| `sync_course` | `course`, `files[{path, content, hash?, mtime?, base_hash?}]` (40 fichiers, 200 Ko par appel) | copie des notes .md du dossier matière dans le schéma du cours (`course_notes`), idempotente, fichier par fichier (un refus n'empêche pas les autres) ; conflit = les deux versions gardées (`.conflit-AAAA-MM-JJ.md`) |
| `write_course_file` | `course`, `path`, `content` | écriture sans fichiers locaux (téléphone, web) : la copie devient « à rapatrier » (`to_pull`) |
| `get_course_file` | `course`, `path?`, `offset?` | liste **par pages** de 120, ou un fichier **par tranches** de 12 000 caractères (un résultat d'outil est borné : tronquer perdrait des données au rapatriement) ; `start_session` ne liste que les 60 copies les plus récentes |
| `export_course` | `course` | lien vers `GET /api/notes/export?course=` : archive .zip de toute la copie (`<matière>/<chemin>`), autorisée par la seule session de l'app (aucun secret dans l'URL) ; tous les plans |
| `compare_with_previous` | `course`, `item`, `previous?` | compare un document du cours (numéro, ou morceau de titre / nom de fichier) à sa version d'une année précédente, sur le texte extrait (`items`) : `identical` / `edited` / `new`, similarité (trigrammes de mots), différences ligne à ligne avec les nombres changés ; sans `previous`, l'énoncé le plus proche du même type, d'une année antérieure ou inconnue (année de la colonne, sinon du nom) ; corrigés jamais comparés ; déterministe, sans modèle |
| `import_exam_calendar` | `ics`, `timezone?`, `all_events?` | lit un calendrier .ics, garde les événements d'examen, les rapproche des cours de la fiche et des cours Cortex (code = 3 points, nom = 2, égalité = sans cours) et écrit `courses.<id>.exam.{date,time,room,duration_min}` en `deduced` (+ `cortex_course` pour un cours Cortex) ; une date dite ou confirmée est gardée ; rejouable |
| `get_exercise` | `course`, `sheet`, `exercise?` | l'énoncé d'un exercice d'une feuille (`type` serie ou exercise, jamais un corrigé), coupé avant une solution intégrée ou un corrigé recopié en fin de feuille ; liste des exercices, tentatives, corrigé présent ou non ; gratuit |
| `get_hint` | `course`, `sheet`, `exercise`, `level` 1-3, `attempt?` (≥ 3 car.) | compris dans Pro (D9) : 0 crédit, pas de devis, compté dans le quota d'assistance du jour ; indice / méthode / schéma des étapes écrit côté serveur AVEC le corrigé (sinon contre la réponse privée du modèle), filtré (`guardText`) avant de sortir ; `attempt` est noté comme tentative une fois l'indice écrit |
| `reveal_solution` | `course`, `sheet`, `exercise` | le corrigé, seulement après une tentative notée (sinon `conflict`) ; l'exercice compte comme raté ; `journal_entry` à compléter ; gratuit |
| `prepare_series` | `course`, `sheet` | payant (job `series`, prix de la préparation de cours) : `series/<feuille>-preparation.md` dans les notes (sections du cours, méthode sans résultats, pièges, schéma proposé, diff N−1), filtrée contre le corrigé ; jamais par-dessus la version de l'étudiant |
| `generate_figure` | `course`, `sheet` + `exercise` **ou** `notion` | payant (`assist`, kind `figure`) : un FIGURE SPEC (modèle) rendu en SVG par `lib/figure-svg.ts` (TypeScript, aucun code exécuté, expressions par un analyseur fermé, texte échappé) ; étiquettes qui reprennent le corrigé retirées |
| `get_semester_overview` | `day?` | toutes les matières (comptes Cortex + fiche) : date d'examen, jours restants, feuilles travaillées, dernier exercice, semaines non couvertes, heures nécessaires, risque, points par heure, « aujourd'hui » en 3 lignes ; déterministe, règles rendues avec le résultat ; gratuit |
| `build_revision_page` | `course`, `format` (les 8 formats de `formats.md`), `topic?` / `chapter?` / `sheet?` + `exercise?` selon le format | gratuit, lecture seule (Pro, D9) : chemin et en-tête B5 de la page dans le dossier matière, gabarit, consigne du format, matière en DONNÉES (passages du cours sans corrigé, énoncés, top 5 du journal classé par coût, fiches de l'étudiant et règles de l'examen pour la cheat sheet) ; un corrigé n'entre dans le kit que pour un exercice réussi (`check_answer` correct) ou révélé (D7). L'assistant écrit la page chez l'étudiant (D3) |
| `render_cheat_sheet` | `course`, `markdown` (≤ 60 000 car.), `title?` | aucun modèle, 0 crédit (Pro) ; 20 par cours et par jour : Markdown → LaTeX (texte échappé, formules par `mathTex`, sinon en texte), `assertTexSafe` avant écriture, préambule 10 pt deux colonnes, `compileExamPdf` ; `pdf_url` = `/exam/fiche-<id>.pdf?course=`, servi seulement si la ligne `cheat_sheets` existe dans le tenant du demandeur |

Prompts MCP (B3, `lib/mcp/prompts.ts`) : `onboarding`, `semestre`, `cours`, `serie`, `preparer-matiere`,
`point-du-jour` ; chacun ne fait qu'appeler `start_session` avec son rôle, donc un client sans prompts
(ChatGPT) obtient le même effet par l'outil seul.

### Confirmation d'un coût

Toute action qui coûte des crédits ou une unité de quota **annonce d'abord le coût exact** (crédits,
solde avant/après, quota du jour utilisé/plafond) et attend une confirmation explicite. Avant même le
devis, les gardes lecture seule de l'app (`generationGate` : rafale + quota du jour ; `creditsGate` :
solde ; moteur disponible) refusent ce qui serait refusé de toute façon — on ne fait pas confirmer
une dépense impossible.

1. **Compte du propriétaire** : rien ne lui est facturé, rien à confirmer, l'action part directement
   (décision de Ben, 27/10/2026). Une instance sans facturation ne suffit pas : l'action consomme
   quand même du quota, un compte ordinaire confirme.
2. **Par défaut : devis en deux temps.** Premier appel = **devis** sans aucun effet, avec un
   `confirmation_token` (usage unique, 10 min, haché en base, lié au compte, à l'autorisation OAuth, à
   l'outil, aux arguments et au coût). Claude montre le coût dans la conversation, attend l'accord
   explicite, puis rappelle l'outil avec ce jeton = exécution. Les instructions du serveur et les
   descriptions d'outils l'imposent. C'est le flux de claude.ai, Claude Desktop et Cowork : ils
   **annoncent** l'élicitation sans l'afficher, et un dialogue y laissait l'appel pendre jusqu'à
   expirer (230 s, 27/10/2026).
3. **Élicitation, seulement pour les clients qui l'affichent** : ère 2026-07-28, capacité déclarée, et
   nom `clientInfo` dans `MCP_ELICITATION_CLIENTS` (défaut `claude-code` ; vide = personne). L'outil
   répond `input_required` avec un formulaire « Confirmer — N crédits » ; le client le montre et relance
   l'appel avec la réponse. Le `requestState` signé (10 min) porte la **référence** du devis (son
   empreinte, jamais le jeton, car le codec signe sans chiffrer). Un état expiré ou falsifié fait
   redemander, un refus brûle **tous** les devis ouverts de cette action. **Repli** : si une demande pour
   la même action est restée plus de 30 s sans réponse, l'appel suivant reçoit le devis à jeton au lieu
   d'un nouveau dialogue. Le serveur, sans état, ne peut pas interrompre un dialogue déjà envoyé : un
   client qui ne l'affiche pas garde le premier appel en suspens jusqu'à son propre délai, et les
   instructions du serveur disent alors au modèle de rappeler l'outil.
   Si la personne refuse (`decline`) ou ferme la confirmation (`cancel`), l'outil rend
   `status: "declined"` sans jeton de repli.

Dans tous les cas la dépense passe ensuite par la **réservation atomique** de l'app
(`reserveGeneration` : rafale par minute, quota du jour, places en cours, solde, plafond global
`SPEND_CAP_USD` au niveau `lib/llm`) : un devis confirmé n'est pas un passe-droit, il peut encore être
refusé (402 solde, 429 quota) et rien n'est alors débité.

## 4. Flux OAuth

```
Client MCP                         Cortex (AS + ressource)                    Personne
──────────                         ───────────────────────                    ────────
POST /mcp (sans jeton) ──────────► 401  WWW-Authenticate: Bearer
                                   resource_metadata=".../.well-known/oauth-protected-resource/mcp",
                                   scope="cortex.read cortex.generate cortex.write"
GET /.well-known/oauth-protected-resource/mcp ─► { resource: ".../mcp", authorization_servers: [issuer] }
GET /.well-known/oauth-authorization-server ───► endpoints, S256, CIMD supporté, iss RFC 9207
(CIMD : client_id = URL https de ses métadonnées — sinon POST /oauth/register, DCR)
navigateur → GET /oauth/authorize?response_type=code&client_id&redirect_uri
             &code_challenge(S256)&state&resource&scope
                                   session Auth.js absente → /login (Google) → retour ici
                                   demande validée → ticket de consentement (10 min) ─────► écran :
                                                                                          application,
                                                                                          domaine, accès
                                   POST /oauth/authorize/decision (ticket, approve) ◄──── Autoriser
                                   303 → redirect_uri?code&state&iss
POST /oauth/token (code, code_verifier, resource) ─► jeton d'accès 1 h + refresh 30 j
POST /mcp (Bearer) ───────────────► outils, au nom du compte
POST /oauth/token (refresh_token) ─► nouveau couple ; l'ancien refresh est mort
```

Règles :

- **PKCE S256 obligatoire** (`plain` refusé, `code_challenge` de 43 caractères base64url).
- **URL de retour** : égalité exacte avec une URL enregistrée ; seule exception, le port d'une adresse
  de bouclage (`localhost`, `127.0.0.1`, `[::1]`, RFC 8252 §7.3) — Claude Code ouvre un port différent à
  chaque connexion. URL non enregistrée ou client inconnu : erreur **affichée**, jamais de redirection
  (pas de redirecteur ouvert). Les autres erreurs repartent au client avec `state` et `iss`.
- **Ressource** : absente = `/mcp` de l'instance ; toute autre valeur → `invalid_target`. Le jeton est
  lié à la ressource ; `/mcp` refuse un jeton émis pour une autre (pas de « token passthrough »).
- **Codes** : 60 s, usage unique, consommés avant vérification ; un code rejoué révoque les jetons émis
  à partir de **ce** code (sa lignée), pas ceux des autres appareils du même compte.
- **Refresh tournant** : chaque usage émet un nouveau couple. Le même refresh représenté dans les 30 s
  (réessai après coupure réseau, `OAUTH_REFRESH_GRACE_S`) est servi ; au-delà, c'est un vol présumé →
  sa lignée est révoquée. Une portée demandée au refresh ne peut que restreindre.
- **Portées** : celles d'un jeton sont toujours bornées par l'autorisation **en vigueur** — décocher
  « Générer » en reconnectant l'application retire aussi la génération aux jetons déjà émis. La lecture
  est toujours accordée (sans elle aucun outil ne répond).
- **Clients publics seulement** (PKCE) : aucun secret client n'est émis ; une demande DCR de secret est
  enregistrée en client public (`token_endpoint_auth_method: "none"`, RFC 7591 §3.2.1).
- **Consentement** : affiché à chaque connexion (aucune approbation automatique), avec le domaine
  vérifié pour un client CIMD (hôte du `client_id`) ou l'hôte de l'URL de retour pour un client DCR
  (nom déclaré, non vérifié). Case « Générer (coûte des crédits) » décochable : le jeton ne porte alors
  pas `cortex.generate`, et un outil qui dépense des crédits répond `403 insufficient_scope` (le client
  relance une connexion pour la portée manquante). Case « Ajouter des cours et des supports »
  (`cortex.write`), décochable de la même façon : non cochée, les outils d'ajout répondent `403
  insufficient_scope`. `prepare_course` exige les deux (il ajoute et il dépense) ; l'écran le dit.
- **Autorisations** : une par (compte, client), listées dans *Mon compte → Applications connectées* ;
  « Révoquer » coupe immédiatement tous ses jetons.
- **CIMD** : document lu en HTTPS uniquement par la lecture durcie commune (`lib/public-https.ts`) :
  IP littérale vérifiée avant connexion (Node ne passe pas par le `lookup` pour une IP : avant le
  27/10/2026, `https://127.0.0.1/…` échappait au contrôle ; une IPv4 portée par une IPv6 — mappée,
  compatible, traduite, NAT64, 6to4 — est jugée sur l'IPv4), résolution DNS vérifiée au moment de la
  connexion (IP privées, bouclage, lien local, CGNAT, ULA refusées), aucune redirection suivie, 5 s au
  total (et non plus seulement d'inactivité), 5 Ko, cache
  5 min-24 h ; le document doit se désigner lui-même (`client_id` = son URL), déclarer `client_name` et
  des `redirect_uris` valides, et être un client public (`none`).
- **DCR** : ouvert (spec), toujours en client public. Un client jamais autorisé au bout de 7 jours est
  supprimé.

## 5. Modèle de menace

| Menace | Parade |
|---|---|
| Accès aux données d'un autre compte | Le compte vient **du jeton** (jamais d'un argument) ; chaque appel s'exécute sous `runWithUser(compte)` ; le cours passe par `ownsCourse` (cours d'un autre = « introuvable », comme les routes) avant toute requête au tenant ; schéma Postgres par (compte, cours). Testé : `tests/mcp-tools.test.ts`. |
| Jeton volé | Accès 1 h ; refresh tournant avec détection de réutilisation (révocation de la lignée) ; révocation depuis le compte (toute l'application) ou RFC 7009 (la lignée) ; empreintes seules en base ; jamais journalisés (préfixes `cx_at_`/`cx_rt_` reconnaissables). |
| Phishing de consentement (client DCR qui se fait appeler « Claude ») | Domaine affiché (vérifié pour CIMD, URL de retour pour DCR), mention « nom déclaré par l'application » ; URL de retour exacte ; consentement à chaque connexion. |
| CSRF sur la décision | Cookie de session SameSite=Lax, `Origin` = l'app, ticket opaque lié au compte, usage unique. |
| Code d'autorisation intercepté | PKCE S256 obligatoire ; code 60 s, usage unique, lié au client et à l'URL de retour. |
| SSRF via un `client_id` CIMD ou `add_course_source` | Une seule porte, `lib/public-https.ts` : HTTPS seulement, sans identifiants dans l'URL, IP littérale vérifiée avant connexion, IP résolues vérifiées à la connexion (pas de fenêtre de rebinding), pas de redirection, taille et durée totale bornées. Testé : `tests/mcp-write.test.ts`. |
| Serveur utilisé comme relais de téléchargement | `add_course_source` est un GET sortant vers une URL choisie par le modèle, pour tout compte `cortex.write`. Bornes : https public seulement, 30 Mo et 30 s par lecture, `SOURCE_FETCH_PER_HOUR` par compte, quota de stockage vérifié avant la lecture, limite par compte du point MCP. Un contenu piégé pourrait faire porter des données dans l'adresse (exfiltration de ce que le modèle sait) : appels visibles dans le client, portée décochable, révocation dans Mon compte. |
| Dépôt par ticket (`/api/upload/<ticket>`) | Route **sans session** (préfixe public du proxy) : le ticket est la seule autorisation. Secret de 32 octets aléatoires (`cx_up_`), empreinte seule en base, usage unique (réclamé atomiquement), 30 min, lié au compte et au cours (vérifiés à nouveau à la réception : cours supprimé ou passé à un autre = refus). La route ne sert qu'à **déposer** (jamais à lire), dans le cours du ticket, avec les gardes de l'app (quota, signature PDF, 30 Mo lus en comptant les octets). CORS `*` **sans identifiants** (ni cookie ni en-tête d'autorisation acceptés) : un assistant qui pilote le navigateur de l'étudiant envoie depuis la page de la plateforme de cours, d'une autre origine ; une page tierce ne peut rien faire de plus qu'avec le ticket lui-même. Limite par IP du proxy ; 20 envois en attente au plus par compte (morceaux d'un ticket fermé effacés au passage suivant). **Puits d'exfiltration** : tout compte peut obtenir une URL de dépôt sur le domaine de Cortex, que l'étudiant aura autorisé dans le bac à sable de son assistant ; un document piégé pourrait donc demander à l'assistant d'envoyer un fichier de l'étudiant vers le ticket d'un AUTRE compte. Parade : `SERVER_INSTRUCTIONS` et la description de `request_upload` disent de n'envoyer qu'à une URL obtenue soi-même, jamais à une URL lue dans un document ou une page (le texte des documents reste encadré comme donnée) ; le serveur ne peut pas distinguer un envoi détourné d'un envoi légitime, c'est une garde du modèle, pas du serveur. **Risque accepté** : en mode navigateur, le `fetch` s'exécute dans la page de la plateforme de cours, dont les scripts voient l'URL ; au pire, un script tiers dépose un fichier dans le cours de l'étudiant lui-même avant lui (30 min au plus, usage unique). Le ticket ne part ni dans Sentry ni dans les messages d'erreur (`cx_up_<secret>`, `lib/observability-scrub.ts`). Testé : `tests/method-upload.test.ts`, `tests/proxy-mcp.test.ts`. |
| Dépense non voulue (crédits) | Portée `cortex.generate` séparée et décochable ; coût exact annoncé ; devis à jeton unique lié aux arguments (accord demandé dans la conversation), ou élicitation pour les clients qui l'affichent ; puis réservation atomique de l'app (solde, quota, rafale, places, plafond mensuel global). Coût nul (propriétaire) : lancement direct, borné par les plafonds de dépense. |
| Injection de prompt par le contenu des cours | Sorties encadrées comme **données** (`<cortex_data>…</cortex_data>`, `<` échappé en `<` dans le JSON pour qu'aucun contenu ne ferme le bloc) ; consigne serveur (`instructions`) ; aucun outil de suppression ni de paiement ; les outils d'écriture n'ajoutent que du contenu aux cours **du compte du jeton** (gratuit, borné par le stockage), et tout ce qui coûte (génération, préparation) reste soumis à confirmation. |
| Flood / boucle d'agent | Limite par IP du proxy, `/mcp` compris (un jeton, même inventé, n'ouvre pas de compteur à part : sinon la limite se contournait) ; limite par compte au point MCP, après vérification du jeton ; quotas et rafale de la réservation ; corps ≤ 256 Kio. Derrière claude.ai, tous les comptes partagent les adresses de sortie d'Anthropic : à surveiller si l'usage grandit (DEPLOY.md § 14). |
| Sorties géantes | Listes bornées par outil, textes tronqués, plafond global ~40 000 caractères par résultat (sous les limites de claude.ai et de Claude Code). |
| Fuite par les journaux | Journal : outil, empreinte tronquée du compte, durée, code d'erreur. Jamais d'argument, de contenu de cours, de jeton ni d'e-mail. Les erreurs inattendues donnent un message générique au client. |
| DNS rebinding / origine | `Origin` présente et hors liste (`AUTH_URL`, claude.ai, claude.com, bouclage, `MCP_ALLOWED_ORIGINS`) → 403 ; requêtes sans `Origin` (serveur à serveur) acceptées. La même liste borne le CORS (origine reflétée, jamais `*`) des points OAuth et de `/mcp` (`lib/oauth/cors.ts`). |
| Texte forgé sur le domaine Cortex | L'écran d'erreur du consentement n'affiche que des messages connus, choisis par code ; aucun texte lu dans l'URL. |
| Émetteur falsifié par l'en-tête Host | En déploiement gardé l'émetteur vient d'`AUTH_URL` ; sans elle, MCP indisponible. |

## 6. Tests (coutures convenues)

Les coutures testées sont celles du brief : flux OAuth complet par les points HTTP, isolation entre
comptes, quota, devis/confirmation, jeton révoqué.

- `tests/mcp-oauth.test.ts` — par les handlers OAuth, Postgres réel (PGlite) : découverte, DCR, CIMD
  (document lu, imposteur refusé, SSRF), consentement (ticket d'un autre compte, origine étrangère, refus),
  code + PKCE, code rejoué, refresh tournant et vol, révocation, applications connectées.
- `tests/mcp-tools.test.ts` — par `POST /mcp` avec un vrai client MCP v2 (`@modelcontextprotocol/client`)
  dont le `fetch` appelle la route en mémoire : 401 + `WWW-Authenticate`, outils listés et annotés,
  lecture au nom du compte, cours d'un autre compte introuvable, devis puis confirmation (et jeton
  rejoué, autre argument, autre compte), quota du jour dépassé, solde insuffisant, élicitation (ère
  2026-07-28), portée manquante → 403, jeton révoqué → 401.
- `tests/mcp-write.test.ts` — portée `cortex.write` annoncée (métadonnées, défi 401) et proposée à tout
  compte, décochable, non obtenable au refresh ; sans elle → 403 `insufficient_scope` ; un compte normal
  crée un cours et range des supports gratuitement (texte, SSRF par URL, types, redirection, stockage
  vérifié avant lecture, débit horaire) et paie la préparation (refus sans solde, devis au tarif `prepare`,
  débit à la confirmation, jeton à usage unique) ; le propriétaire ne paie rien.
- `tests/owner-mode.test.ts` — mode propriétaire côté facturation : réservation et pré-contrôles levés
  pour lui seul ; plafonds de dépense (par compte, global) maintenus ; limites affichées dans Mon compte ;
  autres comptes inchangés ; opt-in.
- `tests/mcp-identity.test.ts` — `server.json` identique à `lib/mcp/identity` et conforme au schéma du
  registre (copié dans `tests/fixtures/mcp-schemas`) ; carte du serveur conforme au schéma v1 de
  SEP-2127, servie sans session aux deux adresses, 404 connecteur coupé ; icônes présentes aux tailles
  annoncées, publiques au proxy, cache long ; annotations complètes et cohérentes (un outil sans
  indication fait échouer le registre) ; descriptions sans consigne cachée ; instructions génériques.
- `tests/mcp-oauth-clients.test.ts` — document CIMD réel de ChatGPT accepté, jeton par assertion JWT
  seule, retours ChatGPT stable et par connecteur reconnus, contournements refusés (sous-domaine,
  `@`, port, http, chemin), nom « ChatGPT » imité signalé ; DCR de Cursor (`cursor://` écarté) ;
  métadonnées doc/politique ; origines admises ; aucune marque en dur au consentement.
- `tests/mcp-install-guide.test.ts` — liens Cursor et VS Code décodés, commandes exactes, consigne.
- Vérification réelle : inspecteur MCP (`npx @modelcontextprotocol/inspector`) contre le serveur local
  et `claude mcp add --transport http` dans un Claude Code de test (compte rendu dans la PR).

## 7. Mise en service (ce que Ben fait)

Voir DEPLOY.md, section « Connecteur MCP ». En bref : `MCP_ENABLED=1` sur Railway (avec `AUTH_URL`
déjà posée), redéployer, puis dans claude.ai → Paramètres → Connecteurs → Ajouter un connecteur
personnalisé → `https://app.cortexexam.com/mcp`. Rien à changer côté Google : la connexion réutilise
le login existant de l'app.

**Outils d'ajout (`cortex.write`)** : un connecteur branché avant leur arrivée garde son ancien jeton, et
un jeton ne gagne jamais de portée au refresh. Les outils apparaissent dans la liste, mais un appel
répond `403 insufficient_scope`. Un client qui gère ce 403 relance la connexion de lui-même ; sinon,
dans claude.ai → Paramètres → Connecteurs → Cortex → **Déconnecter**, puis **Connecter**, et laisser
cochée « Ajouter des cours et des supports ». Vaut pour chaque utilisateur déjà connecté. Les outils
apparaissent ensuite dans une nouvelle conversation.

## 8. Distribution : identité, découverte, annuaires (16/11/2026)

**Identité** (`lib/mcp/identity.ts`, source unique) : `serverInfo` = `name: "cortex"` (stable : des
clients en font une clé), `title: "Cortex"`, `version` (1.1.0, celle de `server.json`), `description`
(≤ 100 caractères), `websiteUrl: https://cortexexam.com/mcp` (page publique de la landing),
`icons` absolues (PNG 512, 128, 64 puis SVG, `public/mcp-icon*` : tuile sombre du kit bleu, lisible
sur fond clair comme sombre, cache 30 jours). Les instructions du serveur ne nomment aucun client.

**Carte du serveur** (SEP-2127, statut Final) : `GET /mcp/server-card` (emplacement recommandé) et
`/.well-known/mcp/server-card.json` (chemin des outils de découverte antérieurs), même document, sans
session, CORS `*`, cache 1 h. Elle ne liste pas les outils (le SEP les exclut : `tools/list` après
connexion) ; `_meta["com.cortexexam/connection"]` dit l'essentiel avant connexion (OAuth, CIMD/DCR,
aucune clé, documentation, confidentialité). **Choix : elle suit `MCP_ENABLED`** (404 sinon), comme
les métadonnées OAuth : une carte qui annonce un `/mcp` répondant 404 contredirait l'exigence de
cohérence du SEP. Publique dès que le connecteur l'est.

**Clients autres que Claude** (relevé le 16/11/2026) :
- ChatGPT, CIMD `https://chatgpt.com/oauth/client.json` : son document déclare `private_key_jwt` comme
  méthode préférée et `none` dans `token_endpoint_auth_methods_supported`. Il était **refusé** (on
  n'acceptait que `none`) : un document qui liste `none` est maintenant accepté comme client public, et
  une assertion JWT jointe au point de jeton sert seulement à lire le `client_id` (jamais vérifiée,
  jamais suffisante : PKCE et le code lié au client et au retour font foi).
- ChatGPT, retours : `https://chatgpt.com/connector_platform_oauth_redirect` (stable, utilisé parce que
  l'AS annonce `authorization_response_iss_parameter_supported` et renvoie `iss`) ou
  `/connector/oauth/{id}` en DCR : tous deux https, donc acceptés par la règle générale.
- Cursor (DCR) : enregistre `http://localhost:8787/callback` ET `cursor://…` ; **tout le lot était refusé**.
  Les URL inacceptables sont désormais écartées (RFC 7591 §3.2.1), la réponse ne rend que les retenues ;
  aucune URL acceptable → refus comme avant.
- Consentement : nom affiché d'après l'identité vérifiable (`lib/oauth/known-clients.ts` : client_id CIMD
  publié par l'éditeur, ou URL de retour https exacte), jamais d'après le nom déclaré ; un nom qui imite
  Claude ou ChatGPT sans cette identité est signalé. Plus aucune marque écrite en dur dans la page.
- Origines admises (CORS, garde anti-rebinding) : la même table ajoute `chatgpt.com`, `vscode.dev`,
  `insiders.vscode.dev`. Les clients serveur ou bureau (Claude Code, Codex, Gemini CLI, Cursor)
  n'envoient pas d'Origin.
- Métadonnées : `service_documentation`, `op_policy_uri`, `op_tos_uri` (RFC 8414) et
  `resource_documentation`, `resource_policy_uri`, `resource_tos_uri` (RFC 9728).
- **Aucun lien d'achat vers l'assistant** : ChatGPT interdit la vente de crédits et les liens vers un
  paiement. `errorResult` passe tout message d'erreur d'outil par `assistantSafeMessage`
  (`lib/mcp/tool.ts`), qui retire « Acheter : <lien> » des refus de l'app (solde insuffisant) ; l'app web
  garde son lien. Un outil ne doit jamais renvoyer d'URL de paiement, dans une erreur comme dans un résultat.

**Page `/compte/assistants`** : adresse + copie, marche à suivre par client (`lib/mcp/install-guide.ts`,
sources en tête de fichier), message à coller dans n'importe quel assistant, outils lus dans le registre
(payants marqués). Accès : carte en haut de Mon compte, lien dans « Applications connectées », lien sur
l'écran de consentement.

**Sonde** : `npx tsx scripts/oauth-probe.ts --base <url> [--preset chatgpt,cursor,…] [--no-register]`
rejoue découverte, carte, icônes, CORS et enregistrement de chaque client sans compte ni jeton. Seule
écriture : un client DCR « cortex-probe … » jamais autorisé, purgé en 7 jours.

**Annuaires** : dossiers prêts à copier dans `docs/annuaires/` (`annuaire-claude.md`,
`annuaire-chatgpt.md`, `registre-mcp.md`). `server.json` (racine de `cortex/`) se régénère par
`npx tsx -e 'import("./lib/mcp/identity").then(m => console.log(JSON.stringify(m.registryServerJson(), null, 2)))' > server.json`.
