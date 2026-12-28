# Relances : contrat du socle (lot A) pour les lots B, C, D

Règle d'or : **aucune règle de relance hors de `engine.ts`**. Planning, journal, relecture des 30 jours,
simulateur et contrôle avant envoi appellent le moteur ; jamais une copie des conditions dans une route,
un composant ou la tâche d'envoi.

## Modules

| Fichier | Rôle | Pur ? |
|---|---|---|
| `types.ts` | Formes partagées (`RuleId`, `Settings`, `StudentFacts`, `SentMail`, `Decision`, `Status`, `Reason`, `Outcome`) | oui |
| `rules.ts` | `RULES` (les 9 règles, ids stables), `RULE_ORDER`, `DEFAULT_SETTINGS` (premier démarrage), `PRESETS`, `CATEGORY_TEXT`, `MODE_TEXT`, `reasonText()`, `OUTCOME_TEXT` | oui |
| `engine.ts` | `plan()`, `checkBeforeSend()`, `canSend()`, `humanClick()`, `inHoldout()`, `ROBOT_CLICK_MS` | oui |
| `time.ts` | Heures locales (`zoneOrParis`, `localHour`, `localDay`, `atLocal`, `isLocalSunday`) | oui |
| `store.ts` | Base : réglages, accords, envois (claim unique), retours, journal, préférences, suppression | non |
| `facts.ts` | `loadStudents(now)` : faits lus dans les tables existantes, comptes internes exclus | non |
| `planning.ts` | **La porte base → moteur** : `planAll()`, `recheck()`, `replay()` | non |
| `demo.ts` | Données fictives LOCALES (`scripts/relances-seed.ts`), refus hors base locale | non |
| `send.ts`, `mails.ts`, `links.ts`, `routes.ts`, `webhook.ts`, `checkout.ts` | Lot B : envoi et retours (voir plus bas) | `mails`, `links` oui |

## Le moteur (`engine.ts`)

`plan(input: PlanInput): Decision[]`. Une `Decision` par mail appelé par un fait postérieur à la première
mise en marche (`since`, défaut `settings.firstStartedAt ?? now`) et dû avant `until`. Une règle en mode
`off` ne produit rien. Clé : `studentId|rule|factRef`, stable, unique par étudiant + règle + fait.

Statuts : `envoye` (dans `history`, ou simulé), `a_envoyer` (l'heure est venue, rien ne le retient),
`prevu` (partira à `at`), `a_valider` (mode « Avec mon accord », clé absente de `approved`), `retenu`
(raison dans `reason`, `count` pour les limites), `annule` (`deja_fait`, `regroupe`), `retire` (clé dans
`skipped`). Un mail dû depuis plus de `keepDays` sans être parti, ou dont l'examen est passé, devient
`retenu` (`trop_tard` / `pas_valide_a_temps`) : rien ne part en retard. En mode réel, un mail dû et pas
parti est jugé à `now` (fenêtre, dimanche, limites) : un accord donné en retard ne fait pas partir deux
mails d'un coup, ni la nuit ; il peut donc repasser en `prevu` au prochain créneau. `outcome` (`fait`, `clic`,
`trop_tot`, `sans_suite`) sur les `envoye` : l'interface dit « l'a fait », jamais « a marché ».

Modes : réel (`history`, `approved`, `skipped`) ou simulation (`simulate.click`) : un mail passé y compte
comme parti, même en mode accord. Le simulateur du parcours (C) appelle `plan()` directement avec un
`StudentFacts` inventé et `simulate`.

`checkBeforeSend(input, key)` : le moteur sur l'horizon `now` ; `ok` seulement si `a_envoyer`.
`canSend(settings, env)` : `settings.enabled && env.RELANCES_ENABLED === "1"`.

## La base (`store.ts`), tables de `db/auth-store.ts`

- `relance_settings` (une ligne) : `readSettings()` (défauts du premier démarrage sans ligne),
  `saveSettings(patch, actorId, now)` (trace `admin_audit` action `relances_settings` ; date
  `firstStartedAt` au premier allumage, une fois pour toutes ; bornes appliquées).
- `relance_overrides` : `setOverride(key, userId, "approve" | "skip" | null, actorId)` (trace
  `relances_override`), `readOverrides()`.
- `relance_sends` (clé UNIQUE = le claim) : `claimSend({ key, userId, rule })` → `won` (avec `token`,
  `idempotencyKey`) ou `taken` ; `markSent(key, token, { sentAt, providerId, detail })` ;
  `releaseSend(key, token)` sur refus net du transport ; `recordSendEvent(key, "delivered" | "clicked" |
  "bounced" | "complained", at)` (premier clic humain gardé ; rebond ou plainte = `bounced_at` dans les
  préférences : plus rien ne part) ; `readHistory(userIds?)`. Reprise d'un claim mort après 15 min, même
  clé d'idempotence.
- `relance_decisions` (une ligne par clé : « une décision = une ligne ») : `recordDecision(decision, now)`
  (la plus récente remplace, sauf un `envoye` ; les reports successifs restent dans `detail.log`),
  `readJournal({ userId, since, limit })`, le plus récent d'abord.
- `relance_prefs` : `readPrefs()`, `savePrefs(userId, { remindersOff, tipsOff, offersOptIn, offersOff,
  timezone, paused })`. Offres non cochées par défaut ; `offersOff` (refus explicite) l'emporte sur la
  case et sur le statut de client. `paused` (admin) retient tout ce qui n'est pas encore parti.
- `deleteRelancesOf(userId)` : appelé par `lib/account-deletion` ; l'export RGPD écrit `relances.json`.

## Lot B (envoi et retours) : livré

| Fichier | Rôle |
|---|---|
| `send.ts` | `relancesTick({ now, env, transport, plan })` (le passage), `startRelancesScheduler()` (30 min, `instrumentation.ts`), `relancesBlocker()`, `resendTransport`. Transport injectable : faux dans tous les tests. |
| `mails.ts` | `renderMail(input)` → `{ subject, text, html, version }`, `mailVersion(rule, locale)` (« règle/langue/vN », gardée dans `relance_sends.detail_json.version`). Les 9 textes FR/EN du prototype ; changer un mot = incrémenter `v`. |
| `links.ts` | Jetons signés (clé dérivée d'`AUTH_SECRET`) : `clickToken` / `readClickToken` (chemin interne seulement, `internalPath`), `unsubToken` / `readUnsubToken` (pas de désinscription pour le service). |
| `routes.ts` | `clickEndpoint` (`/api/relances/clic`, 303 vers le chemin, clic de robot ignoré, chemin d'un clic humain gardé : `detail.clickPath`), `unsubscribeEndpoint` (`/api/relances/desinscription` : GET → page `/desinscription` sans effet ; POST formulaire ou un clic RFC 8058 → `savePrefs`). |
| `webhook.ts` | `resendWebhookEndpoint` (`/api/relances/webhook`, signature Svix, `RESEND_WEBHOOK_SECRET`) : livré, rejet définitif, plainte → `recordSendEvent` ; plaintes > 0,1 % sur 30 jours → `saveSettings({ enabled: false }, "system:plaintes")` + alerte Sentry. |
| `checkout.ts` | `checkout.session.expired` (webhook Stripe, lecture seule) → table `relance_checkout_expired` → fait `checkout` dans `facts.ts`. |

Ordre d'un envoi : `planAll` → journal des décisions finales → si `canSend` et rien ne bloque : pour chaque
`a_envoyer`, `claimSend` → `readSettings` + `canSend` relus → `recheck` → transport (clé d'idempotence,
`List-Unsubscribe`, étiquette `relance` = clé d'idempotence) → `markSent` + `recordDecision(envoye)` ;
refus net : `releaseSend` ; issue inconnue : la réclamation reste (reprise après 15 min, même clé).
Ajouts au store : `readSend(key, by)`, `noteClickPath()`, et `recordDecision` ne réécrit plus une
décision inchangée (même statut, même raison) : sa date reste celle de la première fois.
Variables : `RELANCES_ENABLED`, `RESEND_WEBHOOK_SECRET`, `RELANCES_FROM`, `RELANCES_REPLY_TO` (`.env.example`).
Points faibles dans les mails (`{{weak}}`) : `MailInput.weak` existe, la tâche ne le remplit pas encore
(base par cours, contexte de tenant) ; sans eux, la phrase qui les cite disparaît.

## Lot C (console)

Lit : `planAll()` (À venir, fiche de l'étudiant), `readJournal()` (Journal), `readSettings()` /
`saveSettings()` (Réglages), `replay({ settings })` (aperçu avant d'enregistrer), `plan()` + `simulate`
(Parcours), `setOverride()` (valider, retirer, remettre), `savePrefs(id, { paused })` (suspendre un
étudiant). Libellés : `RULES[id].name`, `reasonText()`, `OUTCOME_TEXT`, `CATEGORY_TEXT`, `MODE_TEXT`, en
français (console du propriétaire) ; si l'écran vit sous `app/`, `tests/i18n-hardcoded.test.ts` s'applique :
passer par `messages/` en reprenant ces textes, avec `reason` / `status` comme clés.
Données fictives : `node_modules/.bin/tsx scripts/relances-seed.ts` (base locale seulement).

## Lot D (côté étudiant)

Écrit `savePrefs(userId, { remindersOff, tipsOff, offersOptIn, offersOff, timezone })` : refus séparés,
case offres jamais pré-cochée, fuseau du navigateur (IANA ; inconnu = Paris). Lit `readPrefs().get(userId)`.

### Ce que le lot D a posé (`student-prefs.ts`, `student-client.ts`)

`POST/GET /api/account/relances` : session obligatoire (compte = en-tête du proxy, jamais le corps), Origin croisée
refusée, liste blanche `STUDENT_PREF_KEYS` (`remindersOff`, `tipsOff`, `offersOptIn`, `offersOff`, `timezone`),
`paused` et les rebonds restent à l'admin et au transport. Fuseau : `isKnownTimeZone` (refus si inconnu d'Intl) ;
le moteur retombe sur Paris sans fuseau. Offres : jamais cochées sans choix ; l'accueil n'écrit rien tant que la
case n'a pas été cochée (`offersConsentPatch`) ; décocher dans le Compte = `offersOff` (refus de toutes les offres,
clients compris).

## Lot E (intégration) : ajouts

- `readPrefsOf(userId)` (store) : les préférences d'un seul compte, une ligne lue (`null` sans ligne).
  `readStudentPrefs` (Compte, accueil) l'utilise au lieu de lire toute la table.
- Fait `cancel` (facts) : daté à sa **première observation**, gardée dans `relance_cancels` (table additive,
  effacée avec le compte). `subscriptions.status_at` est réécrit à chaque événement Stripe : sans cette
  mémoire, la fin de période changeait la clé (second « Pro résilié ») et une résiliation programmée avant la
  première mise en marche devenait un fait récent.
- Envoi à l'issue inconnue : un retour Resend (livré, rejeté, plainte) sur une réclamation restée ouverte la
  passe à « parti » (limites, journal) ; plus aucune reprise 20 h après le premier essai
  (`UNCERTAIN_RESEND_MAX_MS`, colonne additive `relance_sends.first_claimed_at`), la clé d'idempotence de
  Resend ne valant que 24 h.
- `complaintVerdict` vit dans `rules.ts` : le webhook (alerte à la première plainte, coupure à partir de deux au-delà de 0,1 %) et la console lisent le même verdict.
- **Pause générale** (consigne du 27/12, prototype + règle dure 2) : `saveSettings` ouvre une ligne
  `relance_pauses` quand l'interrupteur se coupe et la ferme quand il se rallume (`readPauses()`).
  `PlanInput.pauses` : un conseil, une offre ou un rappel **en attente à un moment d'une pause** (devenu dû
  pendant, ou déjà dû et encore valable quand elle a commencé) est `retenu` / `en_pause` et ne part pas à la
  reprise ; pause en cours et pas encore dû : rien n'est émis (comme le prototype) ; expiré avant la pause :
  sa propre raison (`engine.pauseVerdict`). Le service (« Pro résilié ») suit son propre mode, la pause ne l'arrête pas :
  `canSend(settings, env, rule)` = `RELANCES_ENABLED=1` puis interrupteur allumé ou règle de service.
  Variable absente : rien du tout ne part. `planAll`, `recheck` et `replay` passent les pauses ; le
  simulateur (étudiant inventé) n'en a pas.
- **Validité** : 4 jours après la date due pour toutes les règles (`keepDays`), service compris ; un rappel
  d'examen perd son sens dès que le palier suivant est dû (J-14 avant J-7, J-7 avant J-2, J-2 avant l'examen).
- Données de démonstration : laissées **allumées** (une pause retiendrait tout ce qui devient dû).
