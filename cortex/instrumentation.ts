import type { Instrumentation } from "next";

/**
 * ZÉRO JOB ZOMBIE, ZÉRO RUN PERDU au démarrage du serveur.
 *
 * `register()` tourne UNE fois au boot (Next.js instrumentation). On balaie TOUTES les DB de cours
 * et on réconcilie les jobs « actifs » dont le worker (PID) est mort : un redémarrage du serveur
 * tue les workers détachés mais laisse leurs jobs en `running`.
 *
 * La réconciliation RE-MET EN FILE les jobs interrompus (tant que attempts < max —
 * checkpoint conservé), puis la POMPE relance leurs workers : au boot, et toutes les 60 s
 * (filet quand personne ne regarde l'UI ; le polling des routes jobs pompe aussi).
 */
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return; // pas en edge runtime
  // Même intention que prod-boot : un `next start` direct (hors entrypoint
  // Docker) chez l'hébergeur ou avec facturation, sans AUTH_ENABLED=1, ne sert
  // personne — chaque visiteur serait « owner ». (`next start` force
  // NODE_ENV=production même en local : on ne s'appuie pas sur lui ici.)
  const { assertAuthRequiredHosted, assertE2ETestAuthAllowed, assertLlmProviderAllowed, assertStorageBucketIsolated, assertTrustProxyHosted } = await import("@/lib/boot-guards");
  assertAuthRequiredHosted();
  assertTrustProxyHosted();
  assertStorageBucketIsolated();
  assertE2ETestAuthAllowed();
  assertLlmProviderAllowed();
  // Avant la première requête : l'arrêt gracieux attend celles qui sont en cours (lib/drain).
  if (process.env.NEXT_MANUAL_SIG_HANDLE) (await import("@/lib/drain")).trackHttpRequests();
  // Suivi d'erreurs optionnel (SENTRY_DSN) : sans la variable, rien n'est chargé.
  const { initErrorTracking } = await import("@/lib/observability");
  await initErrorTracking({ service: "web" });
  try {
    const { warnIfSpendAlertsBlocked } = await import("@/lib/billing/usage");
    warnIfSpendAlertsBlocked();
  } catch { /* un avertissement ne doit jamais empêcher le serveur de démarrer */ }
  const g = globalThis as { __cortexJobsPump?: ReturnType<typeof setInterval> };
  try {
    const { runWithCourse } = await import("@/db/client");
    const { runWithUser } = await import("@/db/context");
    const { ensureCoursesLoaded, listCourses, watchCourses } = await import("@/lib/courses");
    // Les cours vivent en base : en postgres, rien ne peut les lire de
    // façon synchrone → on remplit le cache ICI, avant la première requête.
    await ensureCoursesLoaded();
    // Puis on le garde à jour : un cours écrit par un autre processus (script lancé
    // dans le conteneur, worker) apparaît dans les pages sans redémarrage.
    watchCourses();
    const { reconcileStaleJobs, pumpQueuedJobs } = await import("@/lib/jobs");
    const { dbDriverName } = await import("@/db/q");

    const sweep = async (): Promise<{ fixed: number; resumed: number }> => {
      let fixed = 0;
      let resumed = 0;
      // Postgres multi-tenant : balaie les tenants CONNUS (registre public.tenants,
      // alimenté par ensureTenant) — sinon les jobs interrompus des users non-owner
      // ne seraient jamais repris après un redéploiement. SQLite : cours seuls
      // (mono-user owner, comportement historique).
      let tenants: Array<{ user_id: string; course: string }> = [];
      if (dbDriverName() === "postgres") {
        try {
          const { authAll } = await import("@/db/auth-store");
          tenants = await authAll<{ user_id: string; course: string }>(
            "SELECT user_id, course FROM tenants"
          );
        } catch { /* registre indisponible → balayage historique */ }
      }
      if (!tenants.length) tenants = listCourses().map((c) => ({ user_id: "", course: c.id }));
      for (const t of tenants) {
        const run = <T,>(fn: () => Promise<T>): Promise<T> =>
          t.user_id
            ? runWithUser(t.user_id, () => runWithCourse(t.course, fn))
            : runWithCourse(t.course, fn);
        try {
          fixed += await run(() => reconcileStaleJobs());
          resumed += await run(() => pumpQueuedJobs());
        } catch { /* DB du cours absente : rien à faire */ }
      }
      // File de l'instance (MAX_GLOBAL_JOBS) : les places libérées par des workers d'un autre
      // conteneur, ou mortes sans état terminal, reviennent aux suivants.
      try {
        const { dispatchQueue } = await import("@/lib/job-queue");
        resumed += await dispatchQueue();
      } catch { /* file indisponible : la pompe suivante réessaie */ }
      return { fixed, resumed };
    };

    // SANS l'attendre : Next ne répond à rien (sonde comprise) avant la fin de register(), et ce
    // balayage visite chaque tenant (13 s pour 60 tenants, mesure du 27/12/2026) — autant de coupure
    // à chaque mise en ligne. Une page qui liste des jobs réconcilie déjà ceux de son tenant.
    void sweep().then(({ fixed, resumed }) => {
      if (fixed) console.log(`[instrumentation] ${fixed} job(s) interrompu(s) réconcilié(s) au démarrage.`);
      if (resumed) console.log(`[instrumentation] ${resumed} job(s) repris (workers relancés, checkpoint conservé).`);
    }).catch((e) => console.error("[instrumentation] réconciliation des jobs ignorée :", (e as Error)?.message));

    // Filet périodique (hot-reload safe : une seule minuterie par process).
    if (g.__cortexJobsPump) clearInterval(g.__cortexJobsPump);
    g.__cortexJobsPump = setInterval(() => {
      sweep().then(({ resumed: n }) => {
        if (n) console.log(`[instrumentation] ${n} job(s) repris par la pompe.`);
      }).catch(() => {});
    }, 60_000);
    g.__cortexJobsPump.unref?.();
  } catch (e) {
    console.error("[instrumentation] réconciliation des jobs ignorée :", (e as Error)?.message);
  }
  // ARRÊT GRACIEUX (lib/drain) : un redéploiement laisse finir les jobs en cours au lieu de les
  // tuer. Seulement quand Next nous laisse les signaux (NEXT_MANUAL_SIG_HANDLE=1, posé par le
  // Dockerfile) : sans elle, `next start` sort de lui-même au SIGTERM et `next dev` garde son Ctrl-C.
  if (process.env.NEXT_MANUAL_SIG_HANDLE) {
    try {
      const { installGracefulShutdown, refundPaidAids } = await import("@/lib/drain");
      const { handOffJobs } = await import("@/lib/jobs");
      installGracefulShutdown({
        handOff: async (workers) => { await handOffJobs(workers); },
        // La pompe périodique s'arrête : un job repris maintenant mourrait avec le conteneur.
        onDrainStart: () => { if (g.__cortexJobsPump) clearInterval(g.__cortexJobsPump); },
        refund: refundPaidAids,
      });
    } catch (e) {
      console.error("[instrumentation] arrêt gracieux non installé :", (e as Error)?.message);
    }
  }
  // Sauvegarde quotidienne hors site (BACKUP_S3_*) : marqueur en base, une
  // seule instance par jour même pendant un redéploiement chevauchant.
  // Indépendante de la réconciliation : un échec amont ne la prive pas de démarrer.
  try {
    const { startBackupScheduler } = await import("@/lib/backup-schedule");
    startBackupScheduler();
    // pg_dump plus ancien que le serveur = sauvegarde impossible : le dire maintenant, pas à 3 h.
    const { warnIfPgDumpTooOld } = await import("@/lib/pg-dump-version");
    void warnIfPgDumpTooOld().catch(() => {});
  } catch (e) {
    console.error("[instrumentation] planificateur de sauvegardes non démarré :", (e as Error)?.message);
  }
  // Originaux d'un compte gratuit (décision du 17/11/2026) : transit échu, et originaux d'un
  // ancien Premium 30 jours après la fin, supprimés ; l'index reste (lib/originals/retention).
  try {
    const { startOriginalsSweep } = await import("@/lib/originals/retention");
    startOriginalsSweep();
  } catch (e) {
    console.error("[instrumentation] balayage des originaux non démarré :", (e as Error)?.message);
  }
  // Stockage objet : le volume n'est qu'un cache, ses plus vieilles copies partent quand il se
  // remplit (lib/storage/cache-sweep).
  try {
    const { startCacheSweep } = await import("@/lib/storage/cache-sweep");
    startCacheSweep();
  } catch (e) {
    console.error("[instrumentation] éviction des copies locales non démarrée :", (e as Error)?.message);
  }
  // Dossiers envoyés par `cortex push` : indexe un lot dont la commande a disparu avant la fin, et
  // efface les envois abandonnés (lib/push/batch).
  try {
    const { pushEnabled } = await import("@/lib/push/config");
    if (pushEnabled()) (await import("@/lib/push/batch")).startPushSweep();
  } catch (e) {
    console.error("[instrumentation] balayage de push non démarré :", (e as Error)?.message);
  }
  // Rappel de reconduction de l'abonnement annuel (art. L215-1 C. conso) : un
  // passage par jour, une seule instance, actif avec la facturation.
  try {
    const { startRenewalReminderScheduler } = await import("@/lib/billing/renewal-reminders");
    startRenewalReminderScheduler();
  } catch (e) {
    console.error("[instrumentation] rappels de reconduction non démarrés :", (e as Error)?.message);
  }
  // Relances (lib/relances/send) : passage toutes les 30 min, planning du moteur, journal, envoi.
  // Toujours armé ; rien ne part sans RELANCES_ENABLED=1 ET l'interrupteur de /admin/relances.
  try {
    const { startRelancesScheduler } = await import("@/lib/relances/send");
    startRelancesScheduler();
  } catch (e) {
    console.error("[instrumentation] relances non démarrées :", (e as Error)?.message);
  }
  // Bilan d'exploitation par e-mail (25/11/2026) et mail immédiat (06/12) : bilan du matin à 8 h
  // (Zurich), bilan de la semaine le lundi, alertes regroupées entre deux. SQL seul, aucun appel
  // au modèle ; un seul envoi par clé (app_meta). Passage toujours armé, mais rien ne part tant que
  // /admin/alertes ou OPS_DIGEST_ENABLED=1 n'allument pas les e-mails.
  try {
    const { startOpsDigestScheduler } = await import("@/lib/ops-digest");
    startOpsDigestScheduler();
  } catch (e) {
    console.error("[instrumentation] bilan d'exploitation non démarré :", (e as Error)?.message);
  }
  // Reçus Cortex après paiement (le reçu Stripe porte la marque du compte partagé) :
  // reprise toutes les 5 minutes de ce que le webhook n'a pas pu envoyer.
  try {
    const { startReceiptScheduler } = await import("@/lib/billing/receipts");
    const { stripeClient } = await import("@/lib/billing/stripe-client");
    startReceiptScheduler(() => stripeClient(process.env.STRIPE_SECRET_KEY ?? ""));
  } catch (e) {
    console.error("[instrumentation] reçus Cortex non démarrés :", (e as Error)?.message);
  }
}

/**
 * Erreur NON gérée d'un rendu, d'une route ou d'une action serveur : Next la
 * passe ici. Sans SENTRY_DSN, captureRequestError ne fait rien.
 */
export const onRequestError: Instrumentation.onRequestError = async (error, _request, context) => {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const { captureRequestError } = await import("@/lib/observability");
  captureRequestError(error, context);
};
