/**
 * PAGE USAGE (lib/billing/usage-history) — lecture seule du ledger :
 *  - soldes séparés : crédits Pro du mois / crédits de packs (Pro seul, packs seuls, les deux) ;
 *    propriétaire = illimité, aucune jauge ;
 *  - consommation du mois et date de remise à zéro (fin de fenêtre Pro ; sans Pro : aucune) ;
 *  - historique : action lisible, cours, coût, remboursement APPARIÉ à sa dépense, origine
 *    app / MCP (+ client OAuth), pagination par curseur ;
 *  - isolation : jamais une ligne d'un autre compte ;
 *  - rien n'est écrit (ni crédit d'inscription, ni fenêtre d'abonnement).
 * Postgres réel (PGlite), facturation active.
 */
import assert from "node:assert/strict";
import { after, before, test } from "node:test";

const ENV: Record<string, string> = {
  DB_DRIVER: "postgres",
  DATABASE_URL: "pglite://memory",
  BILLING_ENABLED: "1",
  SIGNUP_FREE_CREDITS: "5",
  DAILY_GEN_QUOTA: "unlimited",
  DAILY_ASSIST_QUOTA: "unlimited",
  RATE_LIMIT_PER_USER_MIN: "unlimited",
  MAX_ACTIVE_JOBS: "unlimited",
  CREDITS_COST_JSON: JSON.stringify({ exam: 30, qcm: 18, exercise: 8, assist: 0.5 }),
  CORTEX_OWNER_USER_ID: "boss",
};
Object.assign(process.env, ENV);

import { runWithCourse } from "../db/client";
import { runWithUser } from "../db/context";

let history: typeof import("../lib/billing/usage-history");
let reserve: typeof import("../lib/billing/reserve");
let channel: typeof import("../lib/analytics/channel");
let authRun: typeof import("../db/auth-store").authRun;
let authAll: typeof import("../db/auth-store").authAll;
let nowStr: typeof import("../db/q").nowStr;

before(async () => {
  delete process.env.CORTEX_USER;
  const { ensureCoursesLoaded } = await import("../lib/courses");
  await ensureCoursesLoaded();
  history = await import("../lib/billing/usage-history");
  reserve = await import("../lib/billing/reserve");
  channel = await import("../lib/analytics/channel");
  ({ authRun, authAll } = await import("../db/auth-store"));
  ({ nowStr } = await import("../db/q"));
});
after(async () => {
  const { closePostgres } = await import("../db/driver-postgres");
  await closePostgres?.();
  for (const k of Object.keys(ENV)) delete process.env[k];
});

const DAY = 86_400_000;

/** Ligne du ledger en centièmes, datée de `at` (défaut : maintenant). */
async function ledger(user: string, deltaCenti: number, reason: string, ref: string | null, o: { sub?: number; at?: string; share?: number; offered?: boolean } = {}) {
  await authRun(
    `INSERT INTO credit_transactions (user_id, delta, reason, ref, sub_amount, unit, share_milli, offered, created_at) VALUES (?,?,?,?,?,'centi',?,?,?)`,
    user, deltaCenti, reason, ref, o.sub ?? 0, o.share ?? null, o.offered ? 1 : null, o.at ?? nowStr(),
  );
}

/** Abonnement Pro mensuel en règle : période payée [il y a `ago` jours, dans `left` jours). */
async function pro(user: string, remainingCenti: number, o: { ago?: number; left?: number; cancel?: boolean } = {}) {
  await authRun(
    `INSERT INTO subscriptions (user_id, customer_id, subscription_id, status, status_at, plan, monthly_credits, remaining, period_start, period_end, window_anchor, month_anchor, suspended, cancel_at_period_end, updated_at)
     VALUES (?,?,?,'active',?,'pro_monthly',3000,?,?,?,?,?,0,?,?)`,
    user, `cus_${user}`, `sub_${user}`, nowStr(), remainingCenti,
    nowStr(-(o.ago ?? 5) * DAY), nowStr((o.left ?? 25) * DAY), nowStr(-(o.ago ?? 5) * DAY), nowStr().slice(0, 7),
    o.cancel ? 1 : 0, nowStr(),
  );
}

test("packs seuls : solde packs, pas de crédits Pro ni de remise à zéro, consommation du mois", async () => {
  await ledger("u-packs", 1000, "achat credits_10", "stripe:cs:packs1");
  await ledger("u-packs", -800, "génération exercise", "job:u-packs:ml:1");
  const a = await history.getUsageAccount("u-packs");
  assert.equal(a.owner, false);
  assert.deepEqual(a.balance, { pro: 0, packs: 2, pass: 0, total: 2 });
  assert.equal(a.month?.pro, null, "sans Pro : aucune remise à zéro");
  assert.equal(a.month?.packsUsed, 8);
});

test("Pro seul : solde Pro du mois, jauge utilisés / 30, remise à zéro = fin de période payée", async () => {
  await pro("u-pro", 1200);
  const a = await history.getUsageAccount("u-pro");
  assert.deepEqual(a.balance, { pro: 12, packs: 0, pass: 0, total: 12 });
  assert.equal(a.month?.pro?.used, 18);
  assert.equal(a.month?.pro?.granted, 30);
  assert.equal(a.month?.pro?.ends, false);
  assert.equal(a.month?.pro?.resetAt?.slice(0, 10), nowStr(25 * DAY).slice(0, 10));
  assert.equal(a.month?.packsUsed, 0);
});

test("Pro et packs : deux soldes séparés, la part packs du mois ne compte que les packs", async () => {
  await pro("u-both", 0);
  await ledger("u-both", 4000, "achat credits_40", "stripe:cs:both1");
  // Examen de 30 : 30 pris sur Pro (avant cette ligne il restait 30), puis QCM de 18 tout sur packs.
  await ledger("u-both", 0, "génération exam", "job:u-both:ml:1", { sub: 3000 });
  await ledger("u-both", -1800, "génération qcm", "job:u-both:ml:2");
  // Une dépense du mois précédent ne compte pas dans le mois en cours.
  await ledger("u-both", -800, "génération exercise", "job:u-both:ml:0", { at: nowStr(-40 * DAY) });
  const a = await history.getUsageAccount("u-both");
  assert.deepEqual(a.balance, { pro: 0, packs: 14, pass: 0, total: 14 });
  assert.equal(a.month?.pro?.used, 30);
  assert.equal(a.month?.packsUsed, 18);
});

test("résiliation programmée : plus de remise à zéro, les crédits Pro s'arrêtent à la fin de la période", async () => {
  await pro("u-cancel", 3000, { cancel: true, left: 10 });
  const a = await history.getUsageAccount("u-cancel");
  assert.equal(a.month?.pro?.ends, true);
  assert.equal(a.month?.pro?.resetAt?.slice(0, 10), nowStr(10 * DAY).slice(0, 10));
});

test("propriétaire : illimité, ni solde ni jauge", async () => {
  await ledger("boss", 1000, "achat credits_10", "stripe:cs:boss1");
  const a = await history.getUsageAccount("boss");
  assert.equal(a.owner, true);
  assert.equal(a.balance, null);
  assert.equal(a.month, null);
});

test("lecture seule : ni crédit d'inscription ni ligne écrite", async () => {
  await history.getUsageAccount("u-ghost");
  await history.getUsageHistory("u-ghost");
  const rows = await authAll(`SELECT id FROM credit_transactions WHERE user_id = ?`, "u-ghost");
  assert.equal(rows.length, 0);
});

test("historique : remboursement apparié à sa dépense, cours, coût, pas de ligne de remboursement à part", async () => {
  await ledger("u-h", 4000, "achat credits_40", "stripe:cs:h1", { at: nowStr(-3000) });
  await ledger("u-h", -3000, "génération exam", "job:u-h:ml:7", { at: nowStr(-2000) });
  await ledger("u-h", 1000, "remboursement partiel exam", "refund:job:u-h:ml:7", { share: 334, at: nowStr(-1000) });
  const h = await history.getUsageHistory("u-h");
  assert.equal(h.entries.length, 2, "achat + examen ; le remboursement est rattaché, pas listé");
  const [exam, buy] = h.entries;
  assert.equal(exam.action, "exam");
  assert.equal(exam.credits, -30);
  assert.equal(exam.fromPacks, 30);
  assert.equal(exam.course?.id, "ml");
  assert.ok(exam.course?.short, "nom court du cours");
  assert.deepEqual(exam.refund && { credits: exam.refund.credits, partial: exam.refund.partial }, { credits: 10, partial: true });
  assert.equal(buy.action, "purchase");
  assert.equal(buy.credits, 40);
  assert.equal(h.nextCursor, null);
});

test("historique : la part Pro d'une dépense revient au remboursement complet", async () => {
  await pro("u-hp", 0);
  await ledger("u-hp", -600, "génération qcm", "job:u-hp:ml:1", { sub: 1200 });
  await ledger("u-hp", 600, "remboursement qcm", "refund:job:u-hp:ml:1", { share: 1000 });
  const [qcm] = (await history.getUsageHistory("u-hp")).entries;
  assert.equal(qcm.credits, -18);
  assert.equal(qcm.fromPro, 12);
  assert.equal(qcm.fromPacks, 6);
  assert.deepEqual(qcm.refund && { credits: qcm.refund.credits, partial: qcm.refund.partial }, { credits: 18, partial: false });
});

test("historique : part Pro perdue quand la fenêtre a changé entre la dépense et le remboursement", async () => {
  await pro("u-hw", 3000, { ago: 2 });
  // Dépense de la fenêtre précédente, remboursée dans la fenêtre en cours : la part Pro n'est pas revenue.
  await ledger("u-hw", -200, "génération qcm", "job:u-hw:ml:1", { sub: 1000, at: nowStr(-5 * DAY) });
  await ledger("u-hw", 200, "remboursement qcm", "refund:job:u-hw:ml:1", { share: 1000, at: nowStr(-1 * DAY) });
  const [qcm] = (await history.getUsageHistory("u-hw")).entries;
  assert.equal(qcm.refund?.credits, 2, "seule la part packs est rendue");
});

test("historique : marque de remboursement suffixée et sa part Pro offerte, rattachées à la dépense", async () => {
  await ledger("u-hs", -0, "génération exam", "job:u-hs:ml:1", { sub: 3000 });
  await ledger("u-hs", 0, "remboursement partiel exam (crédits offerts)", "refund:job:u-hs:ml:1:q3", { share: 100, offered: true });
  await ledger("u-hs", 300, "remboursement partiel exam (crédits offerts), part d'abonnement", "offered:refund:job:u-hs:ml:1:q3", { offered: true });
  const h = await history.getUsageHistory("u-hs");
  assert.equal(h.entries.length, 1, "aucune ligne de remboursement à part");
  assert.deepEqual(h.entries[0].refund && { credits: h.entries[0].refund.credits, partial: h.entries[0].refund.partial }, { credits: 3, partial: true });
});

test("remise à zéro à l'heure exacte de la fin de période payée", async () => {
  await pro("u-exact", 3000, { left: 3 });
  const a = await history.getUsageAccount("u-exact");
  const end = nowStr(3 * DAY);
  assert.equal(a.month?.pro?.resetAt, `${end.replace(" ", "T")}Z`);
});

test("origine : app vs MCP, avec le nom du client OAuth (réservation réelle)", async () => {
  await ledger("u-o", 10_000, "achat credits_40", "stripe:cs:o1");
  await authRun(
    `INSERT INTO oauth_clients (client_id, kind, client_name, client_uri, redirect_uris, created_at) VALUES (?,?,?,?,?,?)`,
    "cid-claude", "dcr", "Claude", null, "[]", nowStr(),
  );
  const inMl = <T,>(fn: () => Promise<T>) => runWithUser("u-o", () => runWithCourse("ml", fn));
  const web = await inMl(() => reserve.reserveGeneration({ bucket: "gen", kind: "exam", ref: "job:u-o:ml:1", jobSlot: false }));
  const mcp = await inMl(() => channel.runVia("mcp", () => reserve.reserveGeneration({ bucket: "gen", kind: "qcm", ref: "job:u-o:ml:2", jobSlot: false }), "cid-claude"));
  const other = await inMl(() => channel.runVia("mcp", () => reserve.reserveGeneration({ bucket: "assist", kind: "drill", ref: "assist:u-o:x", costCenti: 50 }), "cid-unknown"));
  assert.ok(web.ok && mcp.ok && other.ok);
  const { entries } = await history.getUsageHistory("u-o");
  const by = Object.fromEntries(entries.map((e) => [e.action, e]));
  assert.deepEqual(by.exam.origin, { channel: "web", client: null });
  assert.deepEqual(by.qcm.origin, { channel: "mcp", client: "Claude" });
  assert.deepEqual(by.drill.origin, { channel: "mcp", client: null }, "client inconnu : MCP sans nom");
  assert.equal(by.purchase.origin, null);
  assert.equal(by.exam.credits, -30);
  assert.equal(by.drill.credits, -0.5);
});

test("isolation : jamais l'historique ni le solde d'un autre compte, même avec une ref qui le cite", async () => {
  await ledger("u-a", 1000, "achat credits_10", "stripe:cs:a1");
  await ledger("u-b", 4000, "achat credits_40", "stripe:cs:b1");
  await ledger("u-b", -800, "génération exercise", "job:u-b:ml:1");
  // Remboursement d'une dépense de u-a écrit (à tort) sur u-b : ne s'apparie pas chez u-a.
  await ledger("u-a", -800, "génération exercise", "job:u-a:ml:1");
  await ledger("u-b", 800, "remboursement exercise", "refund:job:u-a:ml:1");
  const a = await history.getUsageHistory("u-a");
  assert.deepEqual(a.entries.map((e) => e.credits).sort(), [-8, 10]);
  assert.equal(a.entries.find((e) => e.action === "exercise")?.refund, null);
  assert.equal((await history.getUsageAccount("u-a")).balance?.packs, 2);
});

test("pagination : curseur, pages sans doublon ni trou", async () => {
  for (let i = 0; i < 7; i++) await ledger("u-p", -50, "génération drill", `assist:u-p:${i}`);
  const p1 = await history.getUsageHistory("u-p", { limit: 3 });
  const p2 = await history.getUsageHistory("u-p", { limit: 3, cursor: p1.nextCursor });
  const p3 = await history.getUsageHistory("u-p", { limit: 3, cursor: p2.nextCursor });
  const ids = [...p1.entries, ...p2.entries, ...p3.entries].map((e) => e.id);
  assert.equal(ids.length, 7);
  assert.equal(new Set(ids).size, 7);
  assert.deepEqual(ids, [...ids].sort((x, y) => y - x));
  assert.equal(p3.nextCursor, null);
  assert.equal(p1.entries[0].action, "drill");
});
