/**
 * PASS EXAMENS EN VRAI POSTGRES (connexions réellement parallèles ; PGlite n'en a qu'une) :
 *  - webhook du même achat livré plusieurs fois en même temps → un seul pass, 72 crédits ;
 *  - générations lancées ensemble → le pass ne sert jamais plus que son reste (jamais négatif) ;
 *  - remboursement total PENDANT une génération → le reste retiré, le consommé en dette, jamais
 *    un reste négatif ni une double reprise ;
 *  - après la fin du pass (horloge simulée) → plus rien à dépenser.
 * Événements FICTIFS, aucun appel Stripe. Base réelle requise : CORTEX_TEST_PG_URL (nom contenant
 * « test »), sinon sauté ; base DÉDIÉE créée puis supprimée.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";

const BASE_URL = process.env.CORTEX_TEST_PG_URL ?? "";
const baseDb = (() => { try { return new URL(BASE_URL).pathname.replace(/^\//, ""); } catch { return ""; } })();
const ENABLED = !!BASE_URL && /test/i.test(baseDb);
const skip = ENABLED ? false : "CORTEX_TEST_PG_URL absente (ou base sans « test » dans son nom)";
const DB = `cortextest_pass_${process.pid}`;
const DB_URL = (() => { try { const u = new URL(BASE_URL); u.pathname = `/${DB}`; return u.toString(); } catch { return ""; } })();
const DATA_DIR = ENABLED ? fs.mkdtempSync(path.join(os.tmpdir(), "cortex-pass-pg-")) : "";
const ENV: Record<string, string> = {
  CORTEX_DATA_DIR: DATA_DIR, DB_DRIVER: "postgres", DATABASE_URL: DB_URL, PG_AUTH_POOL_MAX: "8", PG_POOL_MAX: "8",
  BILLING_ENABLED: "1", SIGNUP_FREE_CREDITS: "0", AI_BUDGET_MARGIN: "unlimited", DAILY_GEN_QUOTA: "unlimited",
  RATE_LIMIT_PER_USER_MIN: "unlimited", MAX_ACTIVE_JOBS: "unlimited",
};
if (ENABLED) { Object.assign(process.env, ENV); delete process.env.CREDITS_COST_JSON; }

async function admin<T>(fn: (sql: import("postgres").Sql) => Promise<T>): Promise<T> {
  const postgres = (await import("postgres")).default;
  const sql = postgres(BASE_URL, { max: 1, onnotice: () => {} });
  try { return await fn(sql); } finally { await sql.end(); }
}

before(async () => {
  if (!ENABLED) return;
  delete process.env.CORTEX_USER;
  await admin((sql) => sql.unsafe(`CREATE DATABASE "${DB}"`));
  // Schéma créé par un premier appel SEUL : des appels parallèles sur une base vide se disputeraient la DDL.
  const { handleStripeEvent } = await import("../lib/billing/stripe-events");
  await handleStripeEvent(bought("evt_warmup", "warmup"));
  await reserveExam("warmup", "job:warmup:cs-101:0");
});
after(async () => {
  if (!ENABLED) return;
  const { closePostgres } = await import("../db/driver-postgres");
  await closePostgres();
  await admin((sql) => sql.unsafe(`DROP DATABASE IF EXISTS "${DB}" WITH (FORCE)`));
  for (const k of Object.keys(ENV)) delete process.env[k];
  fs.rmSync(DATA_DIR, { recursive: true, force: true });
});

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const ev = (id: string, type: string, object: unknown): any => ({ id, type, object: "event", livemode: false, created: Math.floor(Date.now() / 1000), data: { object } });
const bought = (evt: string, user: string) => ev(evt, "checkout.session.completed", {
  id: `cs_${user}`, mode: "payment", payment_status: "paid", amount_total: 3900, currency: "eur",
  payment_intent: `pi_${user}`, customer: `cus_${user}`, metadata: { app: "cortex", cortexUserId: user, plan: "pass_examens" },
});
const refund = (evt: string, user: string) =>
  ev(evt, "charge.refunded", { id: `ch_${user}`, payment_intent: `pi_${user}`, amount: 3900, amount_refunded: 3900, metadata: { app: "cortex", plan: "pass_examens" } });
const passOf = async (user: string) => {
  const { authGet } = await import("../db/auth-store");
  const r = await authGet<{ n: number | string; remaining: number | string; reversed: number | string }>(
    `SELECT count(*) n, coalesce(sum(remaining_centi), 0) remaining, coalesce(sum(reversed_centi), 0) reversed FROM exam_passes WHERE user_id = ?`, user,
  );
  return { n: Number(r?.n), remaining: Number(r?.remaining), reversed: Number(r?.reversed) };
};
const reserveExam = async (user: string, ref: string) => {
  const reserve = await import("../lib/billing/reserve");
  return reserve.reserveGeneration({ bucket: "gen", kind: "exam", ref, userId: user, course: "cs-101" });
};

test("vrai Postgres : achat livré 4 fois en même temps → un pass de 72 crédits ; 8 examens lancés ensemble → 6 servis, reste 0", { skip }, async () => {
  const { handleStripeEvent } = await import("../lib/billing/stripe-events");
  const credits = await import("../lib/billing/credits");
  const rs = await Promise.all([1, 2, 3, 4].map((i) => handleStripeEvent(bought(`evt_par_${i}`, "par"))));
  assert.equal(rs.filter((r) => r.action === "pass-granted").length, 1, JSON.stringify(rs));
  assert.deepEqual(await passOf("par"), { n: 1, remaining: 7200, reversed: 0 });
  const runs = await Promise.all([1, 2, 3, 4, 5, 6, 7, 8].map((i) => reserveExam("par", `job:par:cs-101:${i}`)));
  assert.equal(runs.filter((r) => r.ok).length, 6, JSON.stringify(runs.map((r) => r.ok)));
  assert.equal((await passOf("par")).remaining, 0, "jamais négatif");
  assert.equal(await credits.ledgerBalanceCenti("par"), 0, "rien pris ailleurs que sur le pass");
});

test("vrai Postgres : remboursement total PENDANT une génération → reste retiré, consommé en dette, jamais négatif ni repris deux fois", { skip }, async () => {
  const { handleStripeEvent } = await import("../lib/billing/stripe-events");
  const credits = await import("../lib/billing/credits");
  for (let round = 0; round < Number(process.env.PASS_RACE_ROUNDS ?? 20); round++) {
    const user = `race${round}`;
    await handleStripeEvent(bought(`evt_${user}`, user));
    const [spent, ...refunds] = await Promise.all([
      reserveExam(user, `job:${user}:cs-101:1`),
      handleStripeEvent(refund(`evt_${user}_r1`, user)),
      handleStripeEvent(refund(`evt_${user}_r2`, user)),
    ]);
    const p = await passOf(user);
    assert.equal(p.remaining, 0, `${user} : ${JSON.stringify(p)}`);
    assert.equal(p.reversed, 7200);
    assert.equal(refunds.filter((r) => r.action === "pass-reversed").length, 1, JSON.stringify(refunds));
    // Servie avant la reprise : ses 12 crédits deviennent une dette ; servie après : refusée, aucune dette.
    assert.equal(await credits.ledgerBalanceCenti(user), spent.ok ? -1200 : 0, `${user} : ${JSON.stringify(spent)}`);
  }
});

test("vrai Postgres : après la fin du pass (horloge simulée), plus rien à dépenser", { skip }, async () => {
  const { handleStripeEvent } = await import("../lib/billing/stripe-events");
  await handleStripeEvent(bought("evt_fin", "fin"));
  const real = Date.now;
  Date.now = () => real() + 43 * 86_400_000;
  try {
    const r = await reserveExam("fin", "job:fin:cs-101:1");
    assert.equal(r.ok, false, "42 jours passés : le pass ne sert plus");
  } finally { Date.now = real; }
  assert.equal((await passOf("fin")).remaining, 7200, "rien n'a été pris");
});
