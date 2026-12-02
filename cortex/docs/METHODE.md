# La méthode dans l'assistant de l'étudiant

Spec : `briefs/methode-claude-mcp-v1.md` (hors dépôt). Cortex embarque une méthode de travail de semestre dans
le Claude ou le ChatGPT de l'étudiant, par le serveur MCP : consignes (playbook), mémoire (notes .md locales +
copie chez Cortex), fiche étudiant. Outils : `docs/MCP.md` § 3.

## Modules (`lib/method/`)

| Module | Interface | Brique |
|---|---|---|
| `upload` | `issueUpload`, `receiveUpload`, `putChunk` | B10 |
| `profile` | `getProfile`, `patchProfile`, `profileSummary`, `checkKey` | B0, B14 |
| `playbook` | `playbookFor(role)`, `nightTaskText()`, `presetFor(university)` | B1-B3, B19 |
| `note-format` | `checkNote`, `normalizeNotePath`, `NOTE_SCHEMA_DOC` (module pur) | B5 |
| `notes` | `listNotes`, `readNote`, `syncNotes`, `writeNote`, `toPull` (dans le cours courant) | B6-B8 |
| `session` | `courseState`, `coursesNotesOverview`, `lastEntry`, `nextOf` | B1 |
| `export` | `exportNotes(folder)`, `exportFolderName(course)` | B9 |
| `compare`, `previous` | `compareTexts`, `similarity` (module pur) ; `compareWithPrevious(item, previous?)` | B12 |
| `what-comes-up` | `renderWhatComesUp` (pur), `writeWhatComesUp(courseId)` | B13 |
| `ics`, `exam-calendar` | `parseIcs`, `looksLikeExam`, `matchCourse` (module pur) ; `importExamCalendar(userId, ics)` | B14 |
| `exercises` | `getExercise`, `revealSolution`, `judgedAttempt`, `guardText` (D7), `listSheets`, `attemptsSummary` | B15 |
| `tutor` | `hintFor(sheet, n, level, attempt?)`, `journalEntry` | B15 |
| `generated-note` | `stampGenerated`, `writeGenerated` (D3 : jamais par-dessus une note retouchée) | B13, B16 |
| `series-prep` | `prepareSeries(courseId, sheetId)` (job `series`) | B16 |
| `figure` | `figureFor({sheetRef, n} \| {notion})` → SVG | B17 |
| `overview` | `semesterOverview(userId, day?)` | B18 |

Les outils MCP (`lib/mcp/tools/*`) ne font que valider, appeler ces modules et traduire leurs erreurs.

## Le dossier matière (B5) — sur l'ordinateur de l'étudiant

`Cortex/<matière>/` : `README.md`, `cours/`, `series/`, `annales/`, `fiches/`, `notes/`. Fichiers clés de
`notes/` : `avancement.md` (lu en premier, écrit en dernier), `a-revoir.md` (cumulatif, avec compteurs),
`journal-erreurs.md` (✗ écrit · ✓ attendu · règle), `ce-qui-tombe.md`, `infos-cours.md`, `cours-sXX.md`.

Chaque .md commence par un en-tête YAML plat :

```yaml
---
matiere: <code ou nom>
type: readme | avancement | a-revoir | journal-erreurs | ce-qui-tombe | infos-cours | cours | serie | preparation | annale | fiche | autre
semaine: <numéro, ou ->
maj: <AAAA-MM-JJ>
---
```

Validateur : `checkNote` (`lib/method/note-format.ts`, dont `NOTE_SCHEMA_DOC` est le texte de référence montré à
l'assistant). Chemin relatif au dossier matière, dans un des dossiers connus, Markdown seulement (les PDF passent
par `request_upload`), 200 Ko par fichier, pas de binaire. **En-tête obligatoire** (spec B5) : absent ou incomplet,
le fichier est refusé avec l'en-tête à poser dans le message (le fichier local reste la source de vérité, rien
n'est perdu) ; seul un type inhabituel pour l'emplacement passe, avec un avertissement.

## Synchro (B6-B8) — l'ordinateur est la source de vérité (D3)

Copie par cours dans le schéma du tenant (`course_notes`), avec empreinte sha256 et date. Chaque copie a une
origine : `local` (arrivée par `sync_course`, l'ordinateur l'a) ou `cortex` (écrite par `write_course_file`
sans fichiers locaux, ou mise de côté par un conflit : à rapatrier, listée dans `to_pull`).

- **Début de séance** : `start_session` rend la date de chaque copie et `to_pull`. Rattrapage d'une séance
  interrompue sans synchro de fin : les fichiers locaux plus récents que leur copie repartent par `sync_course`.
- **Fin de séance** : `sync_course` des fichiers modifiés. Même contenu = inchangé (rejouable).
- **Rapatriement** : `get_course_file` (par tranches), écriture locale, puis `sync_course` du même contenu :
  la copie repasse `local`.
- **Conflit** (copie `cortex` jamais rapatriée ET version locale différente) : la plus récente garde le chemin,
  l'autre est gardée en `<nom>.conflit-AAAA-MM-JJ.md` (« -2 », « -3 » si pris). Jamais de perte. Une version
  locale faite à partir de la copie (`base_hash` = empreinte de la copie) n'est pas un conflit.
- **App en lecture seule** (D8) : elle affiche la copie, ne la modifie pas.

## Collecte (phase 2 : B9, B11-B14)

- **Export (B9)** : `export_course` donne un lien vers `/api/notes/export` (session de l'app, tous les plans) :
  une archive .zip de la copie, rangée `<matière>/<chemin>`.
- **Série N / N−1 (B12)** : `compare_with_previous` compare deux énoncés ingérés du cours, sans modèle ; un corrigé
  n'est jamais comparé (son texte ne sort pas par là, D7). L'année vient de la colonne ou, à défaut, du nom.
  Le préparateur s'en sert pour la ligne « diff avec l'an dernier » de `serieN-preparation.md`.
- **Ce qui tombe (B13)** : en fin de préparation du cours (`scripts/run-job.ts`, job `prepare`), Cortex écrit
  `notes/ce-qui-tombe.md` depuis le format résolu, l'ADN d'examen, la liste des annales et les règles dites dans
  la fiche (`courses.<id>.exam.grading|penalty|…`) ; aucun appel de modèle, jamais une raison d'échouer la
  préparation. En-tête `genere_par: cortex` + `empreinte:` (sha256 du reste) : la note arrive dans `to_pull`, et
  n'est remplacée que si elle est encore exactement celle de Cortex. Retouchée (même en gardant l'en-tête), elle ne
  l'est jamais : l'analyse va dans `notes/ce-qui-tombe-cortex.md` (même règle pour lui). Même contenu à la date
  près : rien de réécrit. Un cours déjà préparé l'obtient à sa prochaine préparation.
- **Calendrier d'examens (B14)** : `import_exam_calendar` lit un .ics (heure murale du fuseau du calendrier ; les
  heures UTC dans `timezone` ou `student.timezone`) et écrit les dates en `deduced`, à faire confirmer.
- **Checklist de collecte (B11)** : dans le playbook d'onboarding.

## Les agents (phase 3 : B15-B19)

- **Tuteur sans fuite (B15, D7)** : le corrigé officiel d'une feuille rangée sur Cortex ne sort que par
  `reveal_solution`, après une tentative notée (table `exercise_attempts` du cours). `get_hint` et `check_answer`
  (avec `sheet` + `exercise`) le donnent au modèle, puis `guardText` retire de la sortie toute ligne qui en reprend
  un morceau de 5 mots, un nombre distinctif, ou un résultat posé (« = 3 », « vaut 1/6 », une formule comme
  `np(1-p)`) absent de l'énoncé : la garantie ne dépend pas de la consigne. Sans corrigé officiel, `get_hint`
  garde contre la réponse que le modèle écrit pour lui seul (champ `answer`, jamais rendu), `check_answer`
  contre sa `correct_solution`. Un corrigé non apparié exercice par exercice garde chaque exercice en entier.
  Découpage : un numéro d'exercice déjà vu (corrigé recopié en fin de feuille) clôt l'exercice ; « Solution »,
  « Corrigé », « Correction » ou « Exercice 2 (corrigé) » coupent l'énoncé. `search_course_materials` ne rend
  jamais un corrigé de feuille. L'indice est compris dans Pro (D9) : 0 crédit, compté dans le quota d'assistance
  du jour (`DAILY_ASSIST_QUOTA`). Une erreur jugée rend son `journal_entry` (✗ ce que l'étudiant a écrit · ✓
  attendu · règle) pour `notes/journal-erreurs.md`.
- **Préparateur (B16)** : `prepare_series` (job `series`, au prix de la préparation de cours : pas de nouvelle
  ligne de grille, D9) écrit `series/<feuille>-preparation.md`, filtré exercice par exercice, avec le diff N−1 de
  `compare_with_previous` ; en-tête `genere_par` + `empreinte` comme « ce qui tombe » (`lib/method/generated-note` :
  à côté si l'étudiant a retouché la sienne, puis datée `-cortex-AAAA-MM-JJ.md` : toujours livrée).
- **Schémas (B17)** : `generate_figure` reprend le format FIGURE SPEC du moteur, rendu en SVG par
  `lib/figure-svg.ts` (TypeScript pur, sans exécuter de code : la prod n'a pas de bac à sable noyau, et les
  expressions passent par un analyseur fermé) ; le modèle ne voit que l'énoncé, les étiquettes sont filtrées
  contre le corrigé.
- **Point du semestre (B18)** : `get_semester_overview`, sans modèle. Heures nécessaires = feuilles non travaillées
  × 3 h ; risque = ces heures face à `work.weekly_availability` × semaines restantes, partagées entre les
  matières encore à passer (> 100 % élevé, > 70 % moyen) ; points par heure = poids du cours × part des feuilles
  non travaillées ÷ heures nécessaires (un classement, pas une note). `get_study_plan` reste le plan d'un cours.
- **Tâche de nuit (B19)** : texte `lib/method/playbook/night-task.md`, proposé à l'onboarding ; jamais d'outil
  payant la nuit ; plan du lendemain par `get_semester_overview`.

## Qui a la méthode (D9, décision par défaut à confirmer par Ben)

`lib/method/access.ts` : avec la facturation (`BILLING_ENABLED=1`), la méthode est réservée à **Pro** (propriétaire
de l'instance ou abonnement en règle) : `start_session`, `sync_course`, `write_course_file`, `update_student_profile`,
`compare_with_previous`, `import_exam_calendar`, `get_exercise`, `get_hint`, `reveal_solution`, `prepare_series`,
`generate_figure`, `get_semester_overview` répondent `plan_required` au plan gratuit, sans lien ni appel à l'achat. Lire sa fiche et ses notes
(`get_student_profile`, `get_course_file`, l'export) reste toujours permis. `METHOD_FOR_ALL=1` ouvre la méthode au
gratuit sans changer de code. Sans facturation (dev local, instance perso) : tout le monde l'a.

## Fiche étudiant (B0)

Une ligne JSON par compte (`student_profiles`, store global, effacée avec le compte). Champs plats
`student.*`, `work.*`, `tech.*`, `courses.<id>.*` (liste fermée dans `lib/method/profile.ts`, aucun
établissement nommé). L'identifiant `<id>` est choisi à l'onboarding, souvent avant que le cours existe chez
Cortex ; `courses.<id>.cortex_course` le relie au cours Cortex (`profileCoursesFor`), un même nom relie aussi. Provenance par champ : `declared`, `deduced` (jamais sûr), `confirmed`. Une déduction
n'écrase pas un champ dit ou confirmé ; réécrire la même valeur ne change rien (ni date, ni provenance rétrogradée).

## Playbook (B2) et préréglages (D6)

`lib/method/playbook/*.md` : principes communs, un fichier par rôle, les 8 formats de révision, la tâche de
nuit. Générique : aucun établissement, aucun enseignant. Un établissement = un préréglage dans `presets/`
(ligne `aliases:` + texte), servi à l'onboarding seulement quand l'université déclarée en est un alias.
`tests/method-playbook.test.ts` vérifie que chaque rôle a son contenu minimal et que tout outil cité existe.
