import fs from "node:fs";
import path from "node:path";
import { storage } from "@/lib/storage";
import { randomUUID } from "node:crypto";
import { authAll, authGet, authRun } from "@/db/auth-store";
import { dbDriverName } from "@/db/q";
import { OWNER_USER, userSlug, runWithUser } from "@/db/context";
import { runWithCourse } from "@/db/client";
import { dataRoot } from "@/lib/courses";
import { log } from "@/lib/metrics";
import { UserFacingError } from "@/lib/i18n/user-error";
import { stripeClient } from "@/lib/billing/stripe-client";
import { stillBilling } from "@/lib/billing/subscription-windows";

/**
 * SUPPRESSION DE COMPTE (RGPD — « Supprimer mon compte »).
 *
 * Efface TOUT ce qui appartient à un utilisateur, et rien d'autre. La garantie
 * d'isolation est structurelle : les schémas tenant et les dossiers de fichiers
 * portent un slug qui inclut un condensé de l'identifiant complet (db/context
 * userSlug) — dropper « le sien » ne peut pas toucher celui d'un autre compte.
 *
 * Ce qui est EFFACÉ :
 *  - `users`, `accounts` (OAuth), `verification_tokens` (par e-mail) → plus aucun
 *    moyen de se connecter ;
 *  - `courses` possédés, `tenants` (registre), `gen_events`, `credit_transactions`,
 *    `active_jobs` (réservations en cours), `stripe_purchases` (achats), `exam_passes` et
 *    `exam_pass_spends` (pass examens et leurs dépenses),
 *    `subscriptions` et `stripe_invoices` (abonnement Pro), `stripe_customers`
 *    et `checkout_locks` (client Stripe, checkout ouvert), `stripe_receipts` (reçus à envoyer), `stripe_payments`
 *    (montants encaissés), `terms_acceptances`,
 *    `question_reports` (signalements de questions et leurs commentaires) ;
 *  - `admin_audit` : les gestes de la console qui visaient ce compte (crédits offerts et leur motif) ;
 *  - `relance_prefs`, `relance_sends`, `relance_decisions`, `relance_overrides`, `relance_checkout_expired` (lib/relances) ;
 *  - chaque schéma tenant `t_<user>_<cours>` (Postgres, DROP … CASCADE) — donc
 *    sources, items, examens, faiblesses, planning, jobs, banque… d'un coup ;
 *  - tous les fichiers du volume sous `data/u/<slug>/` (données des cours créés +
 *    artefacts scopés : examens générés, captures). Les `refs` d'un cours partagé
 *    ne bougent pas (matériel commun, pas la propriété d'un compte).
 * Ce qui est ANONYMISÉ (pas effacé) : `llm_usage` — on garde tokens et coût pour
 *    la compta/observabilité, on retire le lien au compte (user_id → tombstone).
 *    Justification : une donnée financière agrégée n'a pas besoin de l'identité.
 * Les logs de requêtes (route.loop) ne sont pas une table : ce sont des lignes de
 *    log console (user/IP) qui expirent avec la rétention des logs — rien à purger.
 *
 * ATOMICITÉ : les schémas et fichiers ne sont pas transactionnels avec la base.
 * On efface d'abord les données lourdes best-effort (schémas, fichiers), on
 * ANNULE les jobs en cours (pour qu'aucun worker ne réécrive un fichier après
 * coup), puis on supprime les lignes globales — ce qui rend le compte inaccessible
 * quoi qu'il arrive. Un échec de drop/fichier n'annule pas la suppression : il est
 * LOGGÉ avec le nom exact (schéma/chemin) comme orphelin d'un compte supprimé
 * (rattrapage : comparer les schémas `t_*` et les dossiers `data/u/*` au registre).
 * Idempotent : un 2ᵉ appel ne trouve plus l'utilisateur → no-op.
 */

const TOMBSTONE = "__deleted__";
function legalTombstone(): string {
  return `deleted_${randomUUID()}`;
}

export type DeletionResult = {
  deleted: boolean;
  schemasDropped: number;
  filesDeleted: boolean;
  llmUsageAnonymized: number;
  errors: string[];
};

function msg(e: unknown): string {
  return e instanceof Error ? e.message.slice(0, 200) : String(e).slice(0, 200);
}

/** L'utilisateur est-il le PROPRIÉTAIRE de l'instance ? (précédence identique à
 *  db/courses-store resolveOwner). Le propriétaire ne peut pas s'auto-supprimer. */
export async function isOwnerAccount(userId: string, env: Partial<NodeJS.ProcessEnv> = process.env): Promise<boolean> {
  const explicitId = env.CORTEX_OWNER_USER_ID?.trim();
  if (explicitId) return userId === explicitId;
  const email = env.CORTEX_OWNER_EMAIL?.trim();
  if (email) {
    const u = await authGet<{ email: string | null }>(`SELECT email FROM users WHERE id = ?`, userId).catch(() => undefined);
    return !!u?.email && u.email.toLowerCase() === email.toLowerCase();
  }
  return userId === OWNER_USER; // dev / défaut mono-utilisateur
}

/** Annule les jobs actifs de l'utilisateur (tue les workers) avant de dropper —
 *  sinon un worker en vol pourrait réécrire un fichier après l'effacement. */
export async function cancelUserJobs(userId: string, courses: string[], errors: string[]): Promise<void> {
  const { cancelJob } = await import("@/lib/jobs");
  for (const course of courses) {
    try {
      const ids = await runWithUser(userId, () =>
        runWithCourse(course, async () => {
          const { q } = await import("@/db/q");
          return q.all<{ id: number }>(
            `SELECT id FROM jobs WHERE status IN ('queued','running','verifying','compiling')`,
          );
        }),
      );
      for (const { id } of ids) {
        await runWithUser(userId, () => runWithCourse(course, () => cancelJob(id))).catch((e) =>
          errors.push(`cancel job ${course}#${id}: ${msg(e)}`),
        );
      }
    } catch (e) {
      // La table jobs peut être absente / le schéma inaccessible : non bloquant.
      errors.push(`enum jobs ${course}: ${msg(e)}`);
    }
  }
}

type DeletionDeps = { cancelSubscription?: (subscriptionId: string) => Promise<unknown> };

export async function deleteAccount(userId: string, deps: DeletionDeps = {}): Promise<DeletionResult> {
  const errors: string[] = [];
  const empty: DeletionResult = { deleted: false, schemasDropped: 0, filesDeleted: false, llmUsageAnonymized: 0, errors };

  const user = await authGet<{ id: string; email: string | null }>(`SELECT id, email FROM users WHERE id = ?`, userId);
  if (!user) return empty; // déjà supprimé → idempotent

  // Aucun effacement ne commence tant que l'abonnement n'est pas annulé chez
  // Stripe. En cas d'échec, le compte et toutes ses données restent intacts.
  // « Vivant » et pas seulement « en règle » : en retard de paiement, Stripe
  // relance la carte pendant des semaines et débiterait un compte disparu.
  const subscription = await authGet<{ subscription_id: string | null; status: string }>(
    `SELECT subscription_id, status FROM subscriptions WHERE user_id = ?`, userId,
  );
  if (subscription?.subscription_id && stillBilling(subscription.status)) {
    const cancel = deps.cancelSubscription ?? (async (id: string) => {
      const key = process.env.STRIPE_SECRET_KEY;
      if (!key) throw new Error("STRIPE_SECRET_KEY manquante");
      return stripeClient(key).subscriptions.cancel(id);
    });
    try { await cancel(subscription.subscription_id); }
    catch (e) {
      // Abonnement inconnu de Stripe (déjà résilié, ou créé avec d'autres clés) :
      // il n'y a rien à résilier, et le droit à l'effacement ne doit pas en dépendre.
      if ((e as { code?: string } | null)?.code !== "resource_missing") {
        throw new UserFacingError({ code: "account_delete_stripe_cancel_failed", params: { detail: msg(e) } }, 500);
      }
      log("warn", "account.delete_subscription_unknown", { subscription: subscription.subscription_id });
    }
  }

  // 1. Schémas tenant de l'utilisateur (registre = source de vérité).
  const tenants = await authAll<{ schema_name: string; course: string }>(
    `SELECT schema_name, course FROM tenants WHERE user_id = ?`, userId,
  );

  // 2. Arrêter proprement ses jobs en cours (best-effort).
  await cancelUserJobs(userId, [...new Set(tenants.map((t) => t.course))], errors);

  // 3. Dropper les schémas tenant (Postgres) — CASCADE efface toutes leurs tables.
  let schemasDropped = 0;
  if (dbDriverName() === "postgres") {
    for (const t of tenants) {
      try {
        await authRun(`DROP SCHEMA IF EXISTS "${t.schema_name}" CASCADE`);
        schemasDropped++;
      } catch (e) {
        errors.push(`drop schema ${t.schema_name}: ${msg(e)} (orphelin d'un compte supprimé — à balayer)`);
      }
    }
  }

  // 4. Effacer les fichiers du volume : data/u/<slug>/ (cours créés + artefacts).
  let filesDeleted = false;
  const userDir = path.join(dataRoot(), "u", userSlug(userId));
  try {
    await storage().remove(userDir); // disque et, en stockage objet, seau
    filesDeleted = true;
  } catch (e) {
    errors.push(`rm ${userDir}: ${msg(e)} (orphelin d'un compte supprimé — à balayer)`);
  }
  // Ses images de pages rendues (lib/page-cache) : un cache, sa perte ne bloque rien.
  try {
    const { userCacheDir } = await import("@/lib/page-cache");
    fs.rmSync(userCacheDir(userId), { recursive: true, force: true });
  } catch (e) {
    errors.push(`rm cache des pages: ${msg(e)}`);
  }

  // 5. Lignes globales : anonymiser l'usage, effacer le reste. La suppression de
  //    `users`/`accounts` rend le compte inaccessible quoi qu'il arrive plus haut.
  let llmUsageAnonymized = 0;
  try {
    const n = await authGet<{ n: number }>(`SELECT count(*) n FROM llm_usage WHERE user_id = ?`, userId);
    await authRun(`UPDATE llm_usage SET user_id = ? WHERE user_id = ?`, TOMBSTONE, userId);
    llmUsageAnonymized = Number(n?.n ?? 0);
    await authRun(`DELETE FROM accounts WHERE user_id = ?`, userId);
    if (user.email) await authRun(`DELETE FROM verification_tokens WHERE lower(identifier) = lower(?)`, user.email);
    await authRun(`DELETE FROM gen_events WHERE user_id = ?`, userId);
    await authRun(`DELETE FROM credit_transactions WHERE user_id = ?`, userId);
    // Réservations en cours et achats Stripe : portent l'identité, effacés aussi.
    // (Un remboursement Stripe postérieur ne trouvera plus d'achat à reprendre :
    // le compte n'existe plus, il n'y a plus de solde à reprendre.)
    await authRun(`DELETE FROM active_jobs WHERE user_id = ?`, userId);
    await authRun(`DELETE FROM job_queue WHERE user_id = ?`, userId);
    await authRun(`DELETE FROM stripe_purchases WHERE user_id = ?`, userId);
    await authRun(`DELETE FROM entitlements WHERE user_id = ?`, userId);
    // Pass examens : leurs dépenses d'abord (rattachées par la session du pass), puis les pass.
    await authRun(`DELETE FROM exam_pass_spends WHERE session_id IN (SELECT session_id FROM exam_passes WHERE user_id = ?)`, userId);
    await authRun(`DELETE FROM exam_passes WHERE user_id = ?`, userId);
    // Abonnement et factures : l'abonnement Stripe lui-même est résilié par le
    // propriétaire depuis le tableau de bord (le portail n'est plus accessible sans compte).
    await authRun(`DELETE FROM subscriptions WHERE user_id = ?`, userId);
    await authRun(`DELETE FROM stripe_customers WHERE user_id = ?`, userId);
    await authRun(`DELETE FROM checkout_locks WHERE user_id = ?`, userId);
    await authRun(`DELETE FROM stripe_invoices WHERE user_id = ?`, userId);
    await authRun(`DELETE FROM stripe_payment_losses WHERE payment_intent IN (SELECT payment_intent FROM stripe_payments WHERE user_id = ?)`, userId);
    await authRun(`DELETE FROM stripe_payments WHERE user_id = ?`, userId);
    await authRun(`DELETE FROM stripe_receipts WHERE user_id = ?`, userId);
    await authRun(`DELETE FROM index_usage WHERE user_id = ?`, userId);
    const legalId = legalTombstone();
    const retainedUntil = new Date(Date.now() + 5 * 365.25 * 86400_000).toISOString().slice(0, 19).replace("T", " ");
    await authRun(`UPDATE terms_acceptances SET user_id = ?, retained_until = ? WHERE user_id = ?`, legalId, retainedUntil, userId);
    await authRun(`UPDATE purchase_consents SET user_id = ?, retained_until = ? WHERE user_id = ?`, legalId, retainedUntil, userId);
    await authRun(`UPDATE withdrawal_requests SET user_id = ?, email = NULL, retained_until = ? WHERE user_id = ?`, legalId, retainedUntil, userId);
    // Connecteur MCP : applications connectées, jetons, codes, tickets de consentement, devis.
    // Effacer les jetons rend aussitôt inutilisable tout accès encore détenu par un client.
    // Signalements de questions : leurs commentaires sont du texte de l'utilisateur.
    await authRun(`DELETE FROM question_reports WHERE user_id = ?`, userId);
    await authRun(`DELETE FROM admin_audit WHERE target_user_id = ?`, userId);
    // Fiche étudiant (lib/method/profile) : ce que l'assistant sait de la personne.
    await authRun(`DELETE FROM student_profiles WHERE user_id = ?`, userId);
    // Relances (lib/relances) : préférences, envois, journal, accords de l'admin.
    const { deleteRelancesOf } = await import("@/lib/relances/store");
    await deleteRelancesOf(userId);
    // Morceaux d'un envoi en cours (lib/method/upload) : du contenu de cours, rattaché par le ticket.
    await authRun(`DELETE FROM upload_chunks WHERE token_hash IN (SELECT token_hash FROM upload_tickets WHERE user_id = ?)`, userId);
    for (const table of ["oauth_tokens", "oauth_codes", "oauth_requests", "oauth_grants", "mcp_quotes", "upload_tickets", "mcp_conversations", "push_tokens", "push_pending"]) {
      await authRun(`DELETE FROM ${table} WHERE user_id = ?`, userId);
    }
    await authRun(`DELETE FROM courses WHERE owner_user_id = ?`, userId);
    const { touchCourses } = await import("@/db/courses-store");
    await touchCourses();
    await authRun(`DELETE FROM tenants WHERE user_id = ?`, userId);
    await authRun(`DELETE FROM users WHERE id = ?`, userId);
  } catch (e) {
    // Échec du cœur transactionnel : le compte n'est PAS supprimé → on relève
    // pour que la route renvoie une erreur et que l'utilisateur réessaie (idempotent).
    log("error", "account.delete_failed", { message: msg(e) });
    throw new Error(`Suppression du compte échouée : ${msg(e)}`);
  }

  if (errors.length) log("warn", "account.delete_residue", { schemasDropped, filesDeleted, errors });
  log("info", "account.deleted", { schemasDropped, filesDeleted, llmUsageAnonymized, residues: errors.length });
  return { deleted: true, schemasDropped, filesDeleted, llmUsageAnonymized, errors };
}
