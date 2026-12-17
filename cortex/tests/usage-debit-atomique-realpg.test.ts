/**
 * DÉBIT ET REMBOURSEMENT ATOMIQUES sous CONCURRENCE RÉELLE (connexions parallèles d'un vrai
 * Postgres) — chantier usage-debit-atomique, 16/12/2026. PGlite sérialise tout sur une connexion :
 * il prouve la logique (usage-debit-atomique.test.ts), pas les courses. Activé par
 * CORTEX_TEST_PG_URL (la CI le pose), sauté sinon ; la base doit être DÉDIÉE aux tests (nom avec
 * « test »), elle est vidée.
 *
 *   CORTEX_TEST_PG_URL=postgres://postgres@localhost:55432/cortextest npx tsx --test tests/usage-debit-atomique-realpg.test.ts
 *
 * Grille réelle des prix (aucun CREDITS_COST_JSON).
 */
import assert from "node:assert/strict";
import { after, before, test } from "node:test";

const URL_ = process.env.CORTEX_TEST_PG_URL ?? "";
const dbName = (() => { try { return new URL(URL_).pathname.replace(/^\//, ""); } catch { return ""; } })();
const ENABLED = !!URL_ && /test/i.test(dbName);
const skip = ENABLED ? false : "CORTEX_TEST_PG_URL absente (ou base sans « test » dans son nom)";

const ENV: Record<string, string> = {
  DB_DRIVER: "postgres", DATABASE_URL: URL_, PG_AUTH_POOL_MAX: "8", PG_POOL_MAX: "8",
  BILLING_ENABLED: "1", SIGNUP_FREE_CREDITS: "0", AI_BUDGET_MARGIN: "unlimited",
  SPEND_CAP_USD: "unlimited", SPEND_CAP_PER_USER_USD: "unlimited",
  DAILY_GEN_QUOTA: "unlimited", DAILY_ASSIST_QUOTA: "unlimited", RATE_LIMIT_PER_USER_MIN: "unlimited", MAX_ACTIVE_JOBS: "unlimited",
};
if (ENABLED) {
  delete process.env.CREDITS_COST_JSON;
  Object.assign(process.env, ENV);
}

const N = 8;
const EXAM = 1200;

async function wipe() {
  const postgres = (await import("postgres")).default;
  const sql = postgres(URL_, { max: 1, onnotice: () => {} });
  try {
    const schemas = await sql<{ nspname: string }[]>`SELECT nspname FROM pg_namespace WHERE nspname LIKE 't\\_%'`;
    for (const s of schemas) await sql.unsafe(`DROP SCHEMA IF EXISTS "${s.nspname}" CASCADE`);
    await sql.unsafe(`DROP SCHEMA IF EXISTS public CASCADE`);
    await sql.unsafe(`CREATE SCHEMA public`);
  } finally { await sql.end(); }
}

before(async () => {
  if (!ENABLED) return;
  delete process.env.CORTEX_USER;
  await wipe();
  const { ensureCoursesLoaded } = await import("../lib/courses");
  await ensureCoursesLoaded();
});
after(async () => {
  if (!ENABLED) return;
  const { closePostgres } = await import("../db/driver-postgres");
  await closePostgres();
  for (const k of Object.keys(ENV)) delete process.env[k];
});

const inCourse = async <T,>(user: string, fn: () => Promise<T>) => {
  const { runWithUser } = await import("../db/context");
  const { runWithCourse } = await import("../db/client");
  return runWithUser(user, () => runWithCourse("ml", fn));
};

async function topUp(user: string, centi: number) {
  const { addTransaction } = await import("../lib/billing/credits");
  await addTransaction(user, centi, "test", `test:${user}:topup`);
}

async function ledgerOf(ref: string) {
  const { authAll } = await import("../db/auth-store");
  const { DELTA_CENTI } = await import("../lib/billing/credits");
  const rows = await authAll<{ ref: string; delta: number }>(
    `SELECT ref, ${DELTA_CENTI} AS delta FROM credit_transactions WHERE ref = ? OR ref LIKE ? ORDER BY id`, ref, `refund:${ref}%`,
  );
  return rows.map((r) => ({ ref: r.ref, delta: Number(r.delta) }));
}

/** Lignes journalisées pendant `fn` dont l'événement est `evt` (lib/metrics écrit warn/error sur stderr). */
async function logged<T>(evt: string, fn: () => Promise<T>): Promise<{ value: T; count: number }> {
  const orig = console.error;
  let count = 0;
  console.error = (...args: unknown[]) => { if (args.some((a) => String(a).includes(`"${evt}"`))) count++; else orig(...args); };
  try { return { value: await fn(), count }; } finally { console.error = orig; }
}

test("réservation rejouée 8 fois en parallèle avec la même ref : un seul débit", { skip }, async () => {
  const { reserveGeneration } = await import("../lib/billing/reserve");
  const user = "pg_replay";
  await topUp(user, 5000);
  const ref = `job:${user}:ml:replay`;
  const results = await inCourse(user, () => Promise.all(Array.from({ length: N }, () =>
    reserveGeneration({ bucket: "gen", kind: "exam", ref, costCenti: EXAM, jobSlot: true }))));
  assert.ok(results.every((r) => r.ok));
  assert.deepEqual(await ledgerOf(ref), [{ ref, delta: -EXAM }]);
});

test("échec signalé 8 fois en même temps (worker, réconciliation, annulation…) : remboursé une fois, sans fausse alerte « remboursement raté »", { skip }, async () => {
  const jobs = await import("../lib/jobs");
  const { ledgerBalanceCenti } = await import("../lib/billing/credits");
  const user = "pg_refund_race";
  await topUp(user, 5000);
  const { id, ref } = await inCourse(user, async () => {
    const { id } = await jobs.createJobExclusive("exam");
    const { q } = await import("../db/q");
    return { id, ref: (await q.get<{ credit_ref: string }>(`SELECT credit_ref FROM jobs WHERE id = ?`, id))!.credit_ref };
  });
  // Chaque chemin d'échec finit par refundGeneration(type, ref) : c'est là que les appels se croisent.
  const { refundGeneration } = await import("../lib/billing/credits");
  const { value: backs, count } = await logged("credits.refund_failed", () =>
    inCourse(user, () => Promise.all(Array.from({ length: N }, () => refundGeneration("exam", ref, user)))));
  assert.equal(await inCourse(user, () => jobs.refundJobCredits({ id, type: "exam" }, "failed")), 0, "le job ne rend plus rien après coup");
  assert.deepEqual(backs.filter((b) => b > 0), [EXAM], `remboursements rendus : ${backs.join(",")}`);
  assert.deepEqual(await ledgerOf(ref), [{ ref, delta: -EXAM }, { ref: `refund:${ref}`, delta: EXAM }]);
  assert.equal(await ledgerBalanceCenti(user), 5000);
  assert.equal(count, 0, "un remboursement déjà fait par un appel concurrent n'est pas un remboursement raté");
});

test("abonné : 8 remboursements simultanés d'un débit pris sur l'abonnement → la part revient une seule fois", { skip }, async () => {
  const { reserveGeneration } = await import("../lib/billing/reserve");
  const credits = await import("../lib/billing/credits");
  const user = "pg_refund_sub";
  // Abonnement en cours avec 20 crédits : le débit est pris sur cette poche.
  const { nowStr } = await import("../db/q");
  await credits.grantSubscriptionMonth({ userId: user, customerId: `cus_${user}`, subscriptionId: `sub_${user}`, plan: "cortex_pro_monthly", periodEnd: nowStr(30 * 86400_000), credits: 2000 });
  const before = await inCourse(user, () => credits.subscriptionCreditsCenti(user));
  assert.ok(before >= EXAM, `abonnement crédité : ${before}`);
  const ref = `job:${user}:ml:sub`;
  assert.ok((await inCourse(user, () => reserveGeneration({ bucket: "gen", kind: "exam", ref, costCenti: EXAM }))).ok);
  assert.equal(await inCourse(user, () => credits.subscriptionCreditsCenti(user)), before - EXAM);
  const backs = await inCourse(user, () => Promise.all(Array.from({ length: N }, () => credits.refundGeneration("exam", ref, user))));
  assert.deepEqual(backs.filter((b) => b > 0), [EXAM]);
  assert.equal(await inCourse(user, () => credits.subscriptionCreditsCenti(user)), before);
});
