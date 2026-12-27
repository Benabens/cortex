/**
 * PASS EXAMENS (achat unique du 24/12/2026) sur le store SQLite réel d'un dossier jetable :
 *  - webhook : 72 crédits DATÉS (6 examens au coût courant), idempotent, revenu compté, reçu en file,
 *    pas la méthode, rien au ledger ; date d'examen des métadonnées revalidée à l'achat ;
 *  - dépense : le pass d'abord, puis l'abonnement, puis les packs ; deux pass = deux fenêtres ;
 *  - expiration (horloge simulée) : avant le début → rien ; pendant → servi ; après la fin → perdu ;
 *  - remboursement de génération : rendu au pass s'il court ; remboursement Stripe : retiré du reste,
 *    le consommé en dette ;
 *  - checkout : paramètres de session (métadonnées, facture, marque, pas de code promo) des deux offres.
 */
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cortex-pass-"));
process.env.CORTEX_DATA_DIR = tmp;
process.env.BILLING_ENABLED = "1";
process.env.SIGNUP_FREE_CREDITS = "0";
process.env.AUTH_URL = "https://cortex.example.ch";
process.env.AI_BUDGET_MARGIN = "unlimited";
process.env.DAILY_GEN_QUOTA = "unlimited";
process.env.DAILY_ASSIST_QUOTA = "unlimited";
process.env.RATE_LIMIT_PER_USER_MIN = "unlimited";
process.env.MAX_ACTIVE_JOBS = "unlimited";
delete process.env.CREDITS_COST_JSON;
delete process.env.METHOD_FOR_ALL;
delete process.env.OWNER_EMAIL;

let events: typeof import("../lib/billing/stripe-events");
let pass: typeof import("../lib/billing/exam-pass");
let credits: typeof import("../lib/billing/credits");
let reserve: typeof import("../lib/billing/reserve");
let store: typeof import("../db/auth-store");
let ent: typeof import("../lib/billing/entitlements");

before(async () => {
  events = await import("../lib/billing/stripe-events");
  pass = await import("../lib/billing/exam-pass");
  credits = await import("../lib/billing/credits");
  reserve = await import("../lib/billing/reserve");
  store = await import("../db/auth-store");
  ent = await import("../lib/billing/entitlements");
});

after(() => {
  for (const k of ["CORTEX_DATA_DIR", "BILLING_ENABLED", "SIGNUP_FREE_CREDITS", "AUTH_URL", "AI_BUDGET_MARGIN", "DAILY_GEN_QUOTA", "DAILY_ASSIST_QUOTA", "RATE_LIMIT_PER_USER_MIN", "MAX_ACTIVE_JOBS"]) delete process.env[k];
  fs.rmSync(tmp, { recursive: true, force: true });
});

/** Horloge simulée : Date.now() figé à `at` (format nowStr, UTC) le temps de `fn`. */
async function at<T>(when: string, fn: () => Promise<T>): Promise<T> {
  const real = Date.now;
  Date.now = () => new Date(`${when.replace(" ", "T")}Z`).getTime();
  try { return await fn(); } finally { Date.now = real; }
}
const unix = (s: string) => Math.floor(new Date(`${s.replace(" ", "T")}Z`).getTime() / 1000);

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const ev = (id: string, type: string, object: unknown, created = Math.floor(Date.now() / 1000)): any => ({ id, type, livemode: false, created, data: { object } });
const passSession = (sessionId: string, user: string, o: { status?: string; amount?: number; examDate?: string } = {}) => ({
  id: sessionId, mode: "payment", payment_status: o.status ?? "paid", amount_total: o.amount ?? 3900, currency: "eur",
  payment_intent: `pi_${sessionId}`, customer: `cus_${user}`, invoice: `in_${sessionId}`,
  metadata: { app: "cortex", cortexUserId: user, plan: "pass_examens", ...(o.examDate ? { examDate: o.examDate } : {}) },
});
const refund = (id: string, sessionId: string, refunded: number, amount = 3900) =>
  ev(id, "charge.refunded", { id: `ch_${id}`, payment_intent: `pi_${sessionId}`, amount, amount_refunded: refunded, metadata: { app: "cortex", plan: "pass_examens" } });

const passRow = (sessionId: string) => store.authGet<{ granted_centi: number; remaining_centi: number; starts_at: string; ends_at: string; exam_date: string | null }>(
  `SELECT granted_centi, remaining_centi, starts_at, ends_at, exam_date FROM exam_passes WHERE session_id = ?`, sessionId,
);

/** Réserve un examen blanc (coût courant) pour `user` à l'instant `when`. */
const reserveExam = (user: string, ref: string, when: string) =>
  at(when, () => reserve.reserveGeneration({ bucket: "gen", kind: "exam", ref, userId: user, course: "cs-101" }));

// ─────────────────────────── offre ───────────────────────────

test("PLANS : pass_examens en paiement unique, lookup_key cortex_pass_examens ; 72 crédits (6 examens à la grille du 07/12)", () => {
  const spec = events.PLANS.pass_examens;
  assert.equal(spec.mode, "payment");
  assert.equal(spec.lookupKey, "cortex_pass_examens");
  assert.equal(events.planOfLookupKey("cortex_pass_examens"), "pass_examens");
  assert.equal(credits.creditCost("exam"), 1200, "grille du 07/12/2026 : 12 crédits l'examen blanc");
  assert.equal(pass.passCreditsCenti(), 7200);
});

test("72 crédits FIGÉS : la grille des coûts (CREDITS_COST_JSON, exam=15) ne change ni l'offre ni le pass accordé", async () => {
  const before = process.env.CREDITS_COST_JSON;
  process.env.CREDITS_COST_JSON = JSON.stringify({ exam: 15 });
  try {
    assert.equal(credits.creditCost("exam"), 1500, "la grille a bien changé");
    assert.equal(pass.PASS_CREDITS, 72);
    assert.equal(pass.passCreditsCenti(), 7200);
    const { offersFrom } = await import("../lib/billing/offers");
    assert.equal(offersFrom({ cortex_pass_examens: { amount: 39, currency: "EUR" } }, 30).find((o) => o.plan === "pass_examens")?.credits, 72);
    await events.handleStripeEvent(ev("evt_p72", "checkout.session.completed", passSession("cs_p72", "u-pass-72"), unix("2027-01-04 09:00:00")));
    assert.equal((await passRow("cs_p72"))?.granted_centi, 7200);
  } finally {
    if (before === undefined) delete process.env.CREDITS_COST_JSON; else process.env.CREDITS_COST_JSON = before;
  }
});

test("offres : le pass a son propre genre « pass » (72 crédits, prix Stripe), à côté des packs ; lookup_keys ≤ 10 ; masqué si Stripe répond sans lui", async () => {
  const { offersFrom, offerLookupKeys } = await import("../lib/billing/offers");
  const all = offersFrom({
    cortex_pro_monthly: { amount: 14.9, currency: "EUR" }, cortex_credits_10: { amount: 9, currency: "EUR" },
    cortex_pass_examens: { amount: 39, currency: "EUR" }, cortex_methode: { amount: 16.9, currency: "EUR" },
  }, 30);
  const p = all.find((o) => o.plan === "pass_examens");
  assert.ok(p);
  assert.equal(p.kind, "pass");
  assert.equal(p.credits, 72);
  assert.equal(p.interval, null);
  assert.deepEqual(p.price, { amount: 39, currency: "EUR" });
  assert.equal(all.find((o) => o.plan === "methode_lifetime")?.kind, "lifetime");
  assert.equal(all.find((o) => o.plan === "credits_10")?.kind, "pack");
  const without = offersFrom({ cortex_pro_monthly: { amount: 14.9, currency: "EUR" } }, 30);
  assert.equal(without.some((o) => o.plan === "pass_examens"), false);
  assert.equal(offersFrom({}, 30).find((o) => o.plan === "pass_examens")?.price, null, "Stripe injoignable : prix indisponible, l'interface le dit");
  // Stripe refuse plus de 10 lookup_keys par prices.list : seules les clés principales sont demandées.
  const keys = offerLookupKeys();
  assert.ok(keys.length <= 10, `${keys.length} clés`);
  assert.ok(keys.includes("cortex_pass_examens") && keys.includes("cortex_methode"));
  assert.equal(keys.includes("cortex_methode_lifetime"), false);
});

// ─────────────────────────── webhook ───────────────────────────

test("webhook : pass payé → 72 crédits datés (examen dans 10 semaines : les 6 semaines avant), rien au ledger, pas la méthode, revenu et reçu ; rejoué → rien de plus", async () => {
  const u = "u-pass-1";
  const bought = "2027-01-04 09:00:00";
  const r = await events.handleStripeEvent(ev("evt_p1", "checkout.session.completed", passSession("cs_p1", u, { examDate: "2027-03-15" }), unix(bought)));
  assert.equal(r.ok, true);
  assert.equal(r.action, "pass-granted");
  assert.equal(r.receipt, "cs_p1");
  const row = await passRow("cs_p1");
  assert.ok(row);
  assert.equal(row.granted_centi, 7200);
  assert.equal(row.remaining_centi, 7200);
  assert.equal(row.exam_date, "2027-03-15");
  assert.equal(row.ends_at, "2027-03-15 23:00:00");
  assert.equal(row.starts_at, "2027-02-01 23:00:00");
  assert.equal(await credits.ledgerBalanceCenti(u), 0, "aucun crédit permanent");
  assert.equal(await ent.hasEntitlement(u, "methode"), false, "le pass ne donne pas la méthode");
  const pay = await store.authGet<{ amount_cents: number }>(`SELECT amount_cents FROM stripe_payments WHERE source_id = ?`, "cs_p1");
  assert.equal(pay?.amount_cents, 3900, "le pass compte comme revenu");
  const receipt = await store.authGet<{ plan: string }>(`SELECT plan FROM stripe_receipts WHERE source_id = ?`, "cs_p1");
  assert.equal(receipt?.plan, "pass_examens");

  // Rejeu (même événement) puis l'autre événement de la même session : rien de neuf.
  assert.equal((await events.handleStripeEvent(ev("evt_p1", "checkout.session.completed", passSession("cs_p1", u, { examDate: "2027-03-15" }), unix(bought)))).duplicate, true);
  const again = await events.handleStripeEvent(ev("evt_p1b", "checkout.session.async_payment_succeeded", passSession("cs_p1", u, { examDate: "2027-03-15" }), unix(bought)));
  assert.equal(again.action, "pass-already");
  assert.equal((await store.authAll(`SELECT * FROM exam_passes WHERE user_id = ?`, u)).length, 1);
  assert.equal((await store.authAll(`SELECT * FROM stripe_payments WHERE source_id = ?`, "cs_p1")).length, 1);
});

test("webhook : session non payée (moyen différé) ou à 0 € → pas de pass", async () => {
  const u = "u-pass-unpaid";
  const r = await events.handleStripeEvent(ev("evt_pu", "checkout.session.completed", passSession("cs_pu", u, { status: "unpaid" })));
  assert.equal(r.action, "pass-unpaid");
  const z = await events.handleStripeEvent(ev("evt_pz", "checkout.session.completed", passSession("cs_pz", u, { status: "no_payment_required", amount: 0 })));
  assert.equal(z.action, "pass-unpaid");
  assert.equal(await passRow("cs_pu"), undefined);
  assert.equal(await passRow("cs_pz"), undefined);
});

test("webhook : examen à moins de 6 semaines → du paiement à la fin du jour d'examen ; inconnu ou passé → 42 jours dès le paiement", async () => {
  const bought = "2027-01-04 09:00:00";
  await events.handleStripeEvent(ev("evt_ps", "checkout.session.completed", passSession("cs_ps", "u-pass-soon", { examDate: "2027-01-20" }), unix(bought)));
  const soon = await passRow("cs_ps");
  assert.equal(soon?.starts_at, bought);
  assert.equal(soon?.ends_at, "2027-01-20 23:00:00");
  await events.handleStripeEvent(ev("evt_pn", "checkout.session.completed", passSession("cs_pn", "u-pass-none"), unix(bought)));
  const none = await passRow("cs_pn");
  assert.equal(none?.exam_date, null);
  assert.equal(none?.starts_at, bought);
  assert.equal(none?.ends_at, "2027-02-15 09:00:00");
  // Date des métadonnées devenue passée au paiement (session ouverte la veille) : revalidée, repli.
  await events.handleStripeEvent(ev("evt_pp", "checkout.session.completed", passSession("cs_pp", "u-pass-past", { examDate: "2027-01-03" }), unix(bought)));
  const past = await passRow("cs_pp");
  assert.equal(past?.exam_date, null);
  assert.equal(past?.ends_at, "2027-02-15 09:00:00");
});

// ─────────────────────────── dépense et expiration ───────────────────────────

test("expiration (horloge simulée) : avant le début → dépense refusée sur le pass ; pendant → servie ; après la fin → crédits perdus", async () => {
  const u = "u-pass-clock";
  await events.handleStripeEvent(ev("evt_pc", "checkout.session.completed", passSession("cs_pc", u, { examDate: "2027-03-15" }), unix("2027-01-04 09:00:00")));
  // Avant le début (01/02 23 h UTC) : le pass ne sert pas, et le compte n'a rien d'autre.
  assert.equal(await pass.passBalanceCenti(u, "2027-01-10 12:00:00"), 0);
  const early = await reserveExam(u, "job:u-pass-clock:cs-101:1", "2027-01-10 12:00:00");
  assert.equal(early.ok, false, "avant le début : refusé (402)");
  // Pendant : servi, pris sur le pass.
  assert.equal(await pass.passBalanceCenti(u, "2027-02-10 12:00:00"), 7200);
  const during = await reserveExam(u, "job:u-pass-clock:cs-101:2", "2027-02-10 12:00:00");
  assert.equal(during.ok, true);
  assert.equal((await passRow("cs_pc"))?.remaining_centi, 6000);
  const debit = await store.authGet<{ delta: number; sub_amount: number; pass_amount: number }>(`SELECT delta, sub_amount, pass_amount FROM credit_transactions WHERE ref = ?`, "job:u-pass-clock:cs-101:2");
  assert.deepEqual({ ...debit }, { delta: 0, sub_amount: 0, pass_amount: 1200 }, "débit noté sur le pass, rien sur le ledger");
  // Dernière seconde du jour d'examen : encore servi. Minuit à Zurich : perdu.
  assert.equal(await pass.passBalanceCenti(u, "2027-03-15 22:59:59"), 6000);
  assert.equal(await pass.passBalanceCenti(u, "2027-03-15 23:00:00"), 0);
  const late = await reserveExam(u, "job:u-pass-clock:cs-101:3", "2027-03-16 08:00:00");
  assert.equal(late.ok, false, "après la fin : les 60 crédits restants sont perdus, dépense refusée");
  assert.equal(await credits.ledgerBalanceCenti(u), 0, "jamais reportés au ledger");
  const view = await at("2027-03-16 08:00:00", () => pass.accountPasses(u));
  assert.equal(view[0].status, "expired");
  assert.equal(view[0].remaining, 0);
  assert.equal(view[0].lastDay, "2027-03-15");
});

test("ordre de dépense : pass d'abord, puis abonnement, puis packs", async () => {
  const u = "u-pass-order";
  const now = "2027-01-05 10:00:00";
  await events.handleStripeEvent(ev("evt_po", "checkout.session.completed", passSession("cs_po", u), unix("2027-01-04 09:00:00")));
  await credits.addTransaction(u, 1000, "achat credits_10", "stripe:cs:order-pack");
  await at(now, () => credits.grantSubscriptionMonth({ userId: u, customerId: "cus_order", subscriptionId: "sub_order", plan: "cortex_pro_monthly", periodEnd: "2027-02-01 00:00:00", periodStart: "2027-01-01 00:00:00", credits: 3000 }));
  // 6 examens : tout sur le pass.
  for (let i = 1; i <= 6; i++) assert.equal((await reserveExam(u, `job:u-pass-order:cs-101:${i}`, now)).ok, true);
  assert.equal((await passRow("cs_po"))?.remaining_centi, 0);
  assert.equal((await credits.getSubscription(u))?.remaining, 3000, "abonnement intact tant que le pass sert");
  assert.equal(await credits.ledgerBalanceCenti(u), 1000, "packs intacts");
  // 7e : abonnement.
  assert.equal((await reserveExam(u, "job:u-pass-order:cs-101:7", now)).ok, true);
  assert.equal((await credits.getSubscription(u))?.remaining, 1800);
  assert.equal(await credits.ledgerBalanceCenti(u), 1000);
  // 8e : reste de l'abonnement (18) puis rien des packs ; 9e : abonnement à 6, packs à 10 → 6 + 6 des packs.
  assert.equal((await reserveExam(u, "job:u-pass-order:cs-101:8", now)).ok, true);
  assert.equal((await credits.getSubscription(u))?.remaining, 600);
  assert.equal((await reserveExam(u, "job:u-pass-order:cs-101:9", now)).ok, true);
  assert.equal((await credits.getSubscription(u))?.remaining, 0);
  assert.equal(await credits.ledgerBalanceCenti(u), 400);
});

test("deux pass : deux fenêtres distinctes ; celui qui finit le plus tôt sert d'abord ; aucun cumul au-delà de la fin de chacun", async () => {
  const u = "u-pass-two";
  const bought = "2027-01-04 09:00:00";
  await events.handleStripeEvent(ev("evt_pa", "checkout.session.completed", passSession("cs_pa", u, { examDate: "2027-01-25" }), unix(bought)));
  await events.handleStripeEvent(ev("evt_pb", "checkout.session.completed", passSession("cs_pb", u, { examDate: "2027-02-10" }), unix(bought)));
  assert.equal(await pass.passBalanceCenti(u, "2027-01-10 10:00:00"), 14400, "deux pass actifs ensemble");
  assert.equal((await reserveExam(u, "job:u-pass-two:cs-101:1", "2027-01-10 10:00:00")).ok, true);
  assert.equal((await passRow("cs_pa"))?.remaining_centi, 6000, "le pass qui finit le 25/01 d'abord");
  assert.equal((await passRow("cs_pb"))?.remaining_centi, 7200);
  // Après le 25/01 : le reste du premier est perdu, seul le second sert.
  assert.equal(await pass.passBalanceCenti(u, "2027-01-28 10:00:00"), 7200);
  assert.equal(await pass.passBalanceCenti(u, "2027-02-11 10:00:00"), 0);
});

test("remboursement d'une génération : la part du pass revient au pass s'il court ; en crédits offerts s'il est fini", async () => {
  const u = "u-pass-refund";
  await events.handleStripeEvent(ev("evt_pr", "checkout.session.completed", passSession("cs_pr", u, { examDate: "2027-01-25" }), unix("2027-01-04 09:00:00")));
  assert.equal((await reserveExam(u, "job:u-pass-refund:cs-101:1", "2027-01-10 10:00:00")).ok, true);
  assert.equal((await reserveExam(u, "job:u-pass-refund:cs-101:2", "2027-01-10 10:00:00")).ok, true);
  assert.equal((await passRow("cs_pr"))?.remaining_centi, 4800);
  const back = await at("2027-01-10 11:00:00", () => credits.refundGeneration("exam", "job:u-pass-refund:cs-101:1", u));
  assert.equal(back, 1200);
  assert.equal((await passRow("cs_pr"))?.remaining_centi, 6000);
  assert.equal(await at("2027-01-10 11:00:00", () => credits.refundGeneration("exam", "job:u-pass-refund:cs-101:1", u)), 0, "idempotent");
  // Pass fini au remboursement : la dépense datait de SA fenêtre, ses crédits reviennent — en crédits
  // offerts au ledger (le pass ne sert plus), jamais au pass expiré.
  assert.equal(await at("2027-01-27 10:00:00", () => credits.refundGeneration("exam", "job:u-pass-refund:cs-101:2", u)), 1200);
  assert.equal(await credits.ledgerBalanceCenti(u), 1200);
  assert.equal((await passRow("cs_pr"))?.remaining_centi, 6000, "le pass fini n'est pas rechargé");
  const line = await store.authGet<{ offered: number | null }>(`SELECT offered FROM credit_transactions WHERE ref = ?`, "offered-pass:refund:job:u-pass-refund:cs-101:2");
  assert.equal(Number(line?.offered), 1);
});

test("remboursements partiels successifs d'une même prise : jamais plus que ce qui a été pris sur le pass (arrondis cumulés bornés)", async () => {
  const u = "u-pass-round";
  await events.handleStripeEvent(ev("evt_prd", "checkout.session.completed", passSession("cs_prd", u, { examDate: "2027-01-25" }), unix("2027-01-04 09:00:00")));
  await store.authRun(`UPDATE exam_passes SET remaining_centi = 601 WHERE session_id = ?`, "cs_prd");
  await credits.addTransaction(u, 599, "achat (test)", "test:prd-pack");
  const ref = "job:u-pass-round:cs-101:1";
  assert.equal((await reserveExam(u, ref, "2027-01-10 10:00:00")).ok, true);
  assert.equal((await passRow("cs_prd"))?.remaining_centi, 0, "601 pris sur le pass, 599 sur le pack");
  await at("2027-01-10 11:00:00", () => credits.refundGeneration("exam", ref, u, 0.5, `refund:${ref}:q1`));
  await at("2027-01-10 11:00:00", () => credits.refundGeneration("exam", ref, u, 0.5, `refund:${ref}:q2`));
  assert.equal((await passRow("cs_prd"))?.remaining_centi, 601, "301 + 300, pas 301 + 301");
});

test("examen lancé le dernier jour à 23:59 (Zurich), échoué à 00:05 : ses crédits reviennent (décidé à l'heure du DÉBIT)", async () => {
  const u = "u-pass-minuit";
  await events.handleStripeEvent(ev("evt_pmn", "checkout.session.completed", passSession("cs_pmn", u, { examDate: "2027-01-25" }), unix("2027-01-04 09:00:00")));
  const ref = "job:u-pass-minuit:cs-101:1";
  assert.equal((await reserveExam(u, ref, "2027-01-25 22:59:00")).ok, true, "23:59 à Zurich : encore dans le pass");
  assert.equal(await at("2027-01-25 23:05:00", () => credits.refundGeneration("exam", ref, u)), 1200);
  assert.equal(await credits.ledgerBalanceCenti(u), 1200, "rendus en crédits offerts, utilisables après la fin du pass");
});

test("pass remboursé en entier chez Stripe, puis échec de la génération : le pass reste à 0, la dette du consommé s'efface", async () => {
  const u = "u-pass-revfail";
  await events.handleStripeEvent(ev("evt_prf", "checkout.session.completed", passSession("cs_prf", u, { examDate: "2027-01-25" }), unix("2027-01-04 09:00:00")));
  const ref = "job:u-pass-revfail:cs-101:1";
  assert.equal((await reserveExam(u, ref, "2027-01-10 10:00:00")).ok, true);
  await at("2027-01-10 11:00:00", () => events.handleStripeEvent(refund("evt_prf_r", "cs_prf", 3900)));
  assert.equal((await passRow("cs_prf"))?.remaining_centi, 0);
  assert.equal(await credits.ledgerBalanceCenti(u), -1200, "le consommé en dette");
  assert.equal(await at("2027-01-10 12:00:00", () => credits.refundGeneration("exam", ref, u)), 1200);
  assert.equal((await passRow("cs_prf"))?.remaining_centi, 0, "rien ne réapparaît sur un pass remboursé");
  assert.equal(await credits.ledgerBalanceCenti(u), 0, "la dette est effacée, pas un crédit de plus");
  assert.equal(await at("2027-01-10 12:00:00", () => credits.refundGeneration("exam", ref, u)), 0, "idempotent");
  assert.equal(await credits.ledgerBalanceCenti(u), 0);
});

test("pass remboursé à moitié chez Stripe, puis échec : la part revient au pass, sans dépasser ce que le compte a gardé", async () => {
  const u = "u-pass-halffail";
  await events.handleStripeEvent(ev("evt_phf", "checkout.session.completed", passSession("cs_phf", u, { examDate: "2027-01-25" }), unix("2027-01-04 09:00:00")));
  const ref = "job:u-pass-halffail:cs-101:1";
  assert.equal((await reserveExam(u, ref, "2027-01-10 10:00:00")).ok, true);
  await at("2027-01-10 11:00:00", () => events.handleStripeEvent(refund("evt_phf_r", "cs_phf", 1950)));
  assert.equal((await passRow("cs_phf"))?.remaining_centi, 2400, "72 − 12 consommés − 36 remboursés");
  assert.equal(await at("2027-01-10 12:00:00", () => credits.refundGeneration("exam", ref, u)), 1200);
  assert.equal((await passRow("cs_phf"))?.remaining_centi, 3600, "la moitié gardée, entière");
  assert.equal(await credits.ledgerBalanceCenti(u), 0);
});

const near = (a: number | null, b: number, what: string) => assert.ok(a !== null && Math.abs(a - b) < 1e-6, `${what} : ${a} ≠ ${b}`);

test("plafond d'un job payé par le pass : la valeur ENCAISSÉE d'un crédit de pass (net de TVA et de frais Stripe ÷ 72), pas celle d'un pack", async () => {
  const u = "u-pass-cap";
  // 39 € payés, TVA 0, frais Stripe estimés 3,25 % + 0,25 € = 1,52 € → 37,48 € nets, euro au pair (FX_USD_JSON par défaut).
  await events.handleStripeEvent(ev("evt_pcap", "checkout.session.completed", passSession("cs_pcap", u, { examDate: "2027-01-25" }), unix("2027-01-04 09:00:00")));
  assert.equal((await reserveExam(u, "job:u-pass-cap:cs-101:1", "2027-01-10 10:00:00")).ok, true);
  const { reservationCapUsd, spendCapUsdPerCredit } = await import("../lib/billing/usage");
  const perCredit = spendCapUsdPerCredit()!;
  const cap = await reservationCapUsd("job:u-pass-cap:cs-101:1");
  near(cap, (12 * 37.48) / 72, "12 crédits de pass × 37,48 $ / 72");
  assert.ok(cap! > 0, "jamais 0 $ : le job peut tourner");
  assert.ok(cap! < 12 * perCredit, "sous le plafond d'un pack (0,9 $ le crédit)");
  // Scénario de la relecture : 6 examens relancés jusqu'au plafond ne dépensent jamais plus que l'encaissé net.
  assert.ok(6 * cap! <= 37.48 + 1e-9);
});

test("plafond d'un débit mixte : la part prise sur le pass à sa valeur encaissée, le reste (packs) au plafond par crédit", async () => {
  const u = "u-pass-mix";
  await events.handleStripeEvent(ev("evt_pmix", "checkout.session.completed", passSession("cs_pmix", u, { examDate: "2027-01-25" }), unix("2027-01-04 09:00:00")));
  await store.authRun(`UPDATE exam_passes SET remaining_centi = 600 WHERE session_id = ?`, "cs_pmix");
  await credits.addTransaction(u, 600, "achat de 6 crédits (test)", "test:pmix-pack");
  assert.equal((await reserveExam(u, "job:u-pass-mix:cs-101:1", "2027-01-10 10:00:00")).ok, true);
  const { reservationCapUsd, spendCapUsdPerCredit } = await import("../lib/billing/usage");
  near(await reservationCapUsd("job:u-pass-mix:cs-101:1"), (6 * 37.48) / 72 + 6 * spendCapUsdPerCredit()!, "6 pass + 6 packs");
});

test("plafond d'un pass payé dans une devise sans taux (CHF, FX_USD_JSON sans chf) ou sans paiement retrouvé : jamais 0 $ (le pass payé reste utilisable)", async () => {
  const u = "u-pass-nofx";
  await events.handleStripeEvent(ev("evt_pnofx", "checkout.session.completed", passSession("cs_pnofx", u, { examDate: "2027-01-25" }), unix("2027-01-04 09:00:00")));
  assert.equal((await reserveExam(u, "job:u-pass-nofx:cs-101:1", "2027-01-10 10:00:00")).ok, true);
  const { reservationCapUsd, spendCapUsdPerCredit } = await import("../lib/billing/usage");
  const perCredit = spendCapUsdPerCredit()!;
  // Devise sans taux : comptée au pair (1 unité = 1 $), bornée au plafond d'un pack.
  await store.authRun(`UPDATE stripe_payments SET currency = 'chf' WHERE source_id = ?`, "cs_pnofx");
  near(await reservationCapUsd("job:u-pass-nofx:cs-101:1"), (12 * 37.48) / 72, "CHF au pair");
  // Paiement introuvable (ligne absente) : le plafond d'un pack, jamais 0 $.
  await store.authRun(`DELETE FROM stripe_payments WHERE source_id = ?`, "cs_pnofx");
  near(await reservationCapUsd("job:u-pass-nofx:cs-101:1"), 12 * perCredit, "repli sur le plafond d'un pack");
});

// ─────────────────────────── remboursement Stripe ───────────────────────────

test("remboursement Stripe : total → reste du pass retiré, le consommé en dette ; rejoué → rien ; partiel → au prorata", async () => {
  const u = "u-pass-rev";
  await events.handleStripeEvent(ev("evt_prv", "checkout.session.completed", passSession("cs_prv", u), unix("2027-01-04 09:00:00")));
  assert.equal((await reserveExam(u, "job:u-pass-rev:cs-101:1", "2027-01-05 10:00:00")).ok, true);
  const r = await events.handleStripeEvent(refund("evt_prv_r", "cs_prv", 3900));
  assert.equal(r.action, "pass-reversed");
  assert.equal(r.retiredCenti, 7200);
  assert.equal(r.debtCenti, 1200, "l'examen consommé passe en dette");
  assert.equal((await passRow("cs_prv"))?.remaining_centi, 0);
  assert.equal(await credits.ledgerBalanceCenti(u), -1200);
  const again = await events.handleStripeEvent(refund("evt_prv_r2", "cs_prv", 3900));
  assert.equal(again.reversed, false);
  assert.equal(await credits.ledgerBalanceCenti(u), -1200);

  const v = "u-pass-rev-partial";
  await events.handleStripeEvent(ev("evt_prp", "checkout.session.completed", passSession("cs_prp", v), unix("2027-01-04 09:00:00")));
  const half = await events.handleStripeEvent(refund("evt_prp_r", "cs_prp", 1950));
  assert.equal(half.retiredCenti, 3600);
  assert.equal(half.debtCenti, 0);
  assert.equal((await passRow("cs_prp"))?.remaining_centi, 3600);
});

test("remboursement Stripe arrivé AVANT le paiement : mémorisé, appliqué à l'arrivée du pass", async () => {
  const u = "u-pass-orphan";
  const early = await events.handleStripeEvent(refund("evt_po_r", "cs_por", 3900));
  assert.equal(early.action, "reversal-orphaned");
  const r = await events.handleStripeEvent(ev("evt_por", "checkout.session.completed", passSession("cs_por", u), unix("2027-01-04 09:00:00")));
  assert.equal(r.action, "pass-granted-then-reversed");
  assert.equal((await passRow("cs_por"))?.remaining_centi, 0);
  assert.equal(await credits.ledgerBalanceCenti(u), 0);
});

// ─────────────────────────── checkout ───────────────────────────

test("checkout : pass = paiement unique, facture, marque Cortex, pas de code promo, date d'examen en métadonnées (sans crédits)", async () => {
  const { checkoutParams } = await import("../lib/billing/checkout-params");
  const p = checkoutParams({ plan: "pass_examens", priceId: "price_p", userId: "u-co-pass", customer: "cus_co", examDate: "2027-03-15" });
  assert.equal(p.mode, "payment");
  assert.deepEqual(p.metadata, { app: "cortex", cortexUserId: "u-co-pass", plan: "pass_examens", examDate: "2027-03-15" });
  assert.deepEqual(p.invoice_creation, { enabled: true });
  assert.equal(p.allow_promotion_codes, false, "un code promo ferait des crédits payés sans revenu");
  assert.equal(p.branding_settings?.display_name, "Cortex");
  assert.deepEqual(p.payment_intent_data?.metadata, p.metadata, "le remboursement retrouve le pass par la charge");
  assert.equal(p.payment_intent_data?.statement_descriptor_suffix, "CORTEX");
  const none = checkoutParams({ plan: "pass_examens", priceId: "price_p", userId: "u-co-pass", customer: "cus_co" });
  assert.equal(none.metadata.examDate, undefined);
  const m = checkoutParams({ plan: "methode_lifetime", priceId: "price_m", userId: "u-co-m", customer: "cus_co" });
  assert.equal(m.allow_promotion_codes, false);
  assert.equal(m.branding_settings?.display_name, "Cortex");
  assert.deepEqual(m.invoice_creation, { enabled: true });
  assert.equal(m.metadata.examDate, undefined, "la date d'examen ne concerne que le pass");
});

test("checkout : date d'examen fixée côté serveur — saisie validée, sinon la prochaine date d'examen du compte (cours, fiche), sinon aucune", async () => {
  const { ensureCoursesLoaded, reloadCourses } = await import("../lib/courses");
  await ensureCoursesLoaded();
  const { buildCourseRow } = await import("../lib/course-create");
  const { insertCourse } = await import("../db/courses-store");
  const { patchProfile } = await import("../lib/method/profile");
  const u = "u-pass-date";
  const now = "2027-01-04 09:00:00";
  await at(now, async () => {
    assert.deepEqual(await pass.passExamDateFor(u, undefined), { ok: true, examDate: null }, "aucune date connue");
    await insertCourse(buildCourseRow({ name: "Analyse fictive", code: "FIC-101", examDate: "2027-03-20" }, u));
    await insertCourse(buildCourseRow({ name: "Ancien cours fictif", code: "FIC-099", examDate: "2026-12-01" }, u));
    await reloadCourses();
    assert.deepEqual(await pass.passExamDateFor(u, undefined), { ok: true, examDate: "2027-03-20" }, "date du cours ; la passée est ignorée");
    await patchProfile(u, [{ key: "courses.fic-200.exam.date", value: "2027-02-10", provenance: "deduced" }]);
    assert.deepEqual(await pass.passExamDateFor(u, ""), { ok: true, examDate: "2027-02-10" }, "calendrier importé (fiche) : la plus proche à venir");
    assert.deepEqual(await pass.passExamDateFor(u, "2027-04-01"), { ok: true, examDate: "2027-04-01" }, "la date saisie prime");
    assert.deepEqual(await pass.passExamDateFor(u, "2026-12-31"), { ok: false }, "date passée saisie : refus, pas de repli silencieux");
    assert.deepEqual(await pass.passExamDateFor(u, "pas une date"), { ok: false });
  });
});

test("openCheckout : le pass part avec la date d'examen dans les métadonnées de la session et du paiement", async () => {
  const { openCheckout } = await import("../lib/billing/checkout-session");
  const created: Array<Record<string, unknown>> = [];
  const stripe = {
    customers: { create: async () => ({ id: "cus_open_pass" }) },
    subscriptions: { list: async () => ({ data: [] }) },
    checkout: { sessions: {
      create: async (p: Record<string, unknown>) => { created.push(p); return { id: `cs_open_${created.length}`, url: "https://checkout.stripe.test/x" }; },
      retrieve: async () => ({ status: "open" }), expire: async () => ({}),
    } },
  };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const r = await openCheckout({ stripe: stripe as any, userId: "u-open-pass", plan: "pass_examens", priceId: "price_p", email: null, examDate: "2027-03-15" });
  assert.equal(r.ok, true);
  const md = created[0].metadata as Record<string, string>;
  assert.equal(md.examDate, "2027-03-15");
  assert.equal((created[0].payment_intent_data as { metadata: Record<string, string> }).metadata.examDate, "2027-03-15");
});
