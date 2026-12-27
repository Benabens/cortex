/**
 * LA MÉTHODE EN ACHAT UNIQUE (16/12/2026) : un paiement Stripe one-time donne la méthode à vie,
 * sans les crédits mensuels du Pro. Prouve, sur le store SQLite réel d'un dossier jetable :
 *  - le droit (entitlements) : accordé une fois, idempotent, retiré, ré-accordé par un NOUVEL achat ;
 *  - methodAccess : achat → « purchase » ; Pro → « subscription » ; rien → « free » ; crédits seuls → « free » ;
 *  - webhook : completed / async_payment_succeeded → un seul droit, rejoué 2× ; aucun crédit ajouté ;
 *    revenu compté et reçu en file ; remboursement total / litige → retrait ; partiel → droit gardé ;
 *  - offres : « lifetime » affichée avec son prix, masquée si Stripe répond sans elle ;
 *  - checkout : métadonnées sans crédits, refus propre d'un second achat.
 */
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cortex-methode-"));
process.env.CORTEX_DATA_DIR = tmp;
process.env.BILLING_ENABLED = "1";
process.env.SIGNUP_FREE_CREDITS = "0";
process.env.AUTH_URL = "https://cortex.example.ch";
delete process.env.METHOD_FOR_ALL;
delete process.env.OWNER_EMAIL;

let ent: typeof import("../lib/billing/entitlements");
let events: typeof import("../lib/billing/stripe-events");
let access: typeof import("../lib/method/access");
let credits: typeof import("../lib/billing/credits");
let store: typeof import("../db/auth-store");

before(async () => {
  ent = await import("../lib/billing/entitlements");
  events = await import("../lib/billing/stripe-events");
  access = await import("../lib/method/access");
  credits = await import("../lib/billing/credits");
  store = await import("../db/auth-store");
});

after(() => {
  for (const k of ["CORTEX_DATA_DIR", "BILLING_ENABLED", "SIGNUP_FREE_CREDITS", "AUTH_URL", "STRIPE_PRICE_METHODE"]) delete process.env[k];
  fs.rmSync(tmp, { recursive: true, force: true });
});

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const ev = (id: string, type: string, object: unknown): any => ({ id, type, livemode: false, created: Math.floor(Date.now() / 1000), data: { object } });
const session = (sessionId: string, user: string, o: { status?: string; amount?: number } = {}) => ({
  id: sessionId, mode: "payment", payment_status: o.status ?? "paid", amount_total: o.amount ?? 1690, currency: "eur",
  payment_intent: `pi_${sessionId}`, customer: `cus_${user}`,
  metadata: { app: "cortex", cortexUserId: user, plan: "methode_lifetime" },
});
const refund = (id: string, sessionId: string, refunded: number, amount = 1690) =>
  ev(id, "charge.refunded", { id: `ch_${id}`, payment_intent: `pi_${sessionId}`, amount, amount_refunded: refunded, metadata: { app: "cortex", plan: "methode_lifetime" } });
const dispute = (id: string, sessionId: string) =>
  ev(id, "charge.dispute.created", { id: `dp_${id}`, payment_intent: `pi_${sessionId}`, amount: 1690, charge: { metadata: { app: "cortex", plan: "methode_lifetime" } } });

async function balanceCenti(user: string): Promise<number> {
  return (await credits.purchasedBalanceCenti(user)) + (await credits.subscriptionCreditsCenti(user));
}

// ─────────────────────────── le droit en base ───────────────────────────

test("droit : accordé une fois (idempotent), retiré, puis ré-accordé seulement par un AUTRE achat", async () => {
  const u = "u-ent-1";
  assert.equal(await ent.hasEntitlement(u, "methode"), false);
  assert.equal(await ent.grantEntitlement({ userId: u, kind: "methode", source: "purchase", stripeRef: "cs_a", paymentIntent: "pi_a" }), true);
  assert.equal(await ent.grantEntitlement({ userId: u, kind: "methode", source: "purchase", stripeRef: "cs_a", paymentIntent: "pi_a" }), false, "même achat : rien de neuf");
  assert.equal(await ent.hasEntitlement(u, "methode"), true);
  const rows = await store.authAll(`SELECT * FROM entitlements WHERE user_id = ?`, u);
  assert.equal(rows.length, 1);

  assert.equal(await ent.revokeEntitlement({ paymentIntent: "pi_a", why: "test" }), true);
  assert.equal(await ent.revokeEntitlement({ paymentIntent: "pi_a", why: "test" }), false, "déjà retiré");
  assert.equal(await ent.hasEntitlement(u, "methode"), false);
  assert.equal(await ent.grantEntitlement({ userId: u, kind: "methode", source: "purchase", stripeRef: "cs_a", paymentIntent: "pi_a" }), false, "l'achat remboursé ne revient pas");
  assert.equal(await ent.hasEntitlement(u, "methode"), false);

  assert.equal(await ent.grantEntitlement({ userId: u, kind: "methode", source: "purchase", stripeRef: "cs_b", paymentIntent: "pi_b" }), true, "nouvel achat");
  assert.equal(await ent.hasEntitlement(u, "methode"), true);
  assert.equal((await store.authAll(`SELECT * FROM entitlements WHERE user_id = ?`, u)).length, 1, "unicité (user_id, kind)");
});

test("droit : accordé à la main (grant), retiré par le compte", async () => {
  const u = "u-ent-grant";
  assert.equal(await ent.grantEntitlement({ userId: u, kind: "methode", source: "grant" }), true);
  assert.equal(await ent.hasEntitlement(u, "methode"), true);
  assert.equal(await ent.revokeEntitlement({ userId: u, kind: "methode", why: "test" }), true);
  assert.equal(await ent.hasEntitlement(u, "methode"), false);
});

// ─────────────────────────── qui a la méthode ───────────────────────────

test("methodAccess : achat unique → purchase ; rien → free ; crédits achetés seuls → free", async () => {
  const buyer = "u-acc-buyer";
  await ent.grantEntitlement({ userId: buyer, kind: "methode", source: "purchase", stripeRef: "cs_acc", paymentIntent: "pi_acc" });
  assert.deepEqual(await access.methodAccess(buyer), { allowed: true, reason: "purchase" });
  assert.deepEqual(await access.methodAccess("u-acc-nobody"), { allowed: false, reason: "free" });
  const packOnly = "u-acc-pack";
  await credits.addTransaction(packOnly, 1000, "achat credits_10", "stripe:cs:acc-pack");
  assert.deepEqual(await access.methodAccess(packOnly), { allowed: false, reason: "free" });
});

test("methodAccess : le Pro actif suffit (subscription passe avant purchase)", async () => {
  const pro = "u-acc-pro";
  const end = new Date(Date.now() + 20 * 86400_000).toISOString().slice(0, 19).replace("T", " ");
  await credits.grantSubscriptionMonth({ userId: pro, customerId: "cus_pro", subscriptionId: "sub_pro", plan: "cortex_pro_monthly", periodEnd: end, periodStart: null, at: null, credits: 0 });
  assert.deepEqual(await access.methodAccess(pro), { allowed: true, reason: "subscription" });
  await ent.grantEntitlement({ userId: pro, kind: "methode", source: "purchase", stripeRef: "cs_pro", paymentIntent: "pi_pro" });
  assert.deepEqual(await access.methodAccess(pro), { allowed: true, reason: "subscription" });
});

test("MethodAccessError : dit « Pro ou achat unique », sans prix ni lien", () => {
  const msg = new access.MethodAccessError().message;
  assert.match(msg, /Pro plan/);
  assert.match(msg, /one-time payment/);
  assert.doesNotMatch(msg, /€|\$|https?:\/\/|buy|purchase|upgrade|checkout/i, "ni prix, ni lien, ni appel à l'achat (règle PR #115/#130)");
});

// ─────────────────────────── webhook ───────────────────────────

test("webhook : completed → droit accordé, aucun crédit, revenu compté, reçu en file ; rejoué 2× → un seul droit", async () => {
  const u = "u-wh-1";
  const before = await balanceCenti(u);
  const r1 = await events.handleStripeEvent(ev("evt_m1", "checkout.session.completed", session("cs_m1", u)));
  assert.equal(r1.ok, true);
  assert.equal(r1.action, "methode-granted");
  assert.equal(r1.credited, false);
  assert.equal(r1.receipt, "cs_m1");
  const r2 = await events.handleStripeEvent(ev("evt_m1", "checkout.session.completed", session("cs_m1", u)));
  assert.equal(r2.action, "duplicate");
  const r3 = await events.handleStripeEvent(ev("evt_m1_bis", "checkout.session.completed", session("cs_m1", u)));
  assert.equal(r3.action, "methode-already");
  assert.equal(r3.receipt, undefined, "un seul reçu");
  assert.equal(await ent.hasEntitlement(u, "methode"), true);
  assert.equal((await store.authAll(`SELECT * FROM entitlements WHERE user_id = ?`, u)).length, 1);
  assert.equal(await balanceCenti(u), before, "aucun crédit");
  const pay = await store.authAll<{ amount_cents: number; kind: string }>(`SELECT amount_cents, kind FROM stripe_payments WHERE source_id = ?`, "cs_m1");
  assert.equal(pay.length, 1);
  assert.equal(Number(pay[0].amount_cents), 1690);
  assert.equal((await store.authAll(`SELECT * FROM stripe_receipts WHERE source_id = ?`, "cs_m1")).length, 1);
  assert.equal((await store.authAll(`SELECT * FROM stripe_purchases WHERE session_id = ?`, "cs_m1")).length, 0, "pas un pack de crédits");
});

test("webhook : paiement différé → rien à completed (unpaid), accordé à async_payment_succeeded, une seule fois", async () => {
  const u = "u-wh-async";
  const pending = await events.handleStripeEvent(ev("evt_a1", "checkout.session.completed", session("cs_async", u, { status: "unpaid" })));
  assert.equal(pending.action, "methode-unpaid");
  assert.equal(await ent.hasEntitlement(u, "methode"), false);
  const ok = await events.handleStripeEvent(ev("evt_a2", "checkout.session.async_payment_succeeded", session("cs_async", u)));
  assert.equal(ok.action, "methode-granted");
  const again = await events.handleStripeEvent(ev("evt_a3", "checkout.session.async_payment_succeeded", session("cs_async", u)));
  assert.equal(again.action, "methode-already");
  assert.equal(await ent.hasEntitlement(u, "methode"), true);
});

test("webhook : session à 0 € (code promo) → pas de méthode à vie", async () => {
  const u = "u-wh-free";
  const r = await events.handleStripeEvent(ev("evt_f1", "checkout.session.completed", session("cs_free", u, { status: "no_payment_required", amount: 0 })));
  assert.equal(r.action, "methode-unpaid");
  assert.equal(await ent.hasEntitlement(u, "methode"), false);
});

test("webhook : remboursement PARTIEL → droit gardé ; TOTAL → retiré, sans toucher aux crédits", async () => {
  const u = "u-wh-refund";
  await credits.addTransaction(u, 500, "achat credits_10", "stripe:cs:other-pack");
  await events.handleStripeEvent(ev("evt_r0", "checkout.session.completed", session("cs_ref", u)));
  const partial = await events.handleStripeEvent(refund("evt_r1", "cs_ref", 500));
  assert.equal(partial.action, "methode-partial-refund");
  assert.equal(await ent.hasEntitlement(u, "methode"), true);
  const full = await events.handleStripeEvent(refund("evt_r2", "cs_ref", 1690));
  assert.equal(full.action, "methode-revoked");
  assert.equal(full.reversed, true);
  assert.equal(await ent.hasEntitlement(u, "methode"), false);
  assert.equal(await credits.purchasedBalanceCenti(u), 500, "les crédits d'un autre achat restent");
  const again = await events.handleStripeEvent(refund("evt_r3", "cs_ref", 1690));
  assert.equal(again.action, "methode-already-revoked");
  const loss = await store.authGet<{ refunded_cents: number }>(`SELECT refunded_cents FROM stripe_payment_losses WHERE payment_intent = ?`, "pi_cs_ref");
  assert.equal(Number(loss?.refunded_cents), 1690, "revenu : remboursement imputé au paiement");
});

test("webhook : litige → droit retiré", async () => {
  const u = "u-wh-dispute";
  await events.handleStripeEvent(ev("evt_d0", "checkout.session.completed", session("cs_dis", u)));
  const r = await events.handleStripeEvent(dispute("evt_d1", "cs_dis"));
  assert.equal(r.action, "methode-revoked");
  assert.equal(await ent.hasEntitlement(u, "methode"), false);
});

test("webhook : remboursement total reçu AVANT l'achat → mémorisé (aucun crédit repris), puis droit retiré à l'arrivée de l'achat", async () => {
  const u = "u-wh-orphan";
  await credits.addTransaction(u, 1000, "achat credits_10", "stripe:cs:orphan-pack");
  const early = await events.handleStripeEvent(refund("evt_o1", "cs_orph", 1690));
  assert.equal(early.action, "reversal-orphaned");
  assert.equal(await credits.purchasedBalanceCenti(u), 1000, "pas converti en crédits repris");
  const late = await events.handleStripeEvent(ev("evt_o2", "checkout.session.completed", session("cs_orph", u)));
  assert.equal(late.action, "methode-granted-then-revoked");
  assert.equal(await ent.hasEntitlement(u, "methode"), false);
});

test("webhook : remboursement partiel PUIS total, tous deux AVANT l'achat → le total l'emporte, droit retiré à l'arrivée", async () => {
  const u = "u-wh-orphan-cumul";
  assert.equal((await events.handleStripeEvent(refund("evt_oc1", "cs_orph_cumul", 500))).action, "reversal-orphaned");
  assert.equal((await events.handleStripeEvent(refund("evt_oc2", "cs_orph_cumul", 1690))).action, "reversal-orphaned");
  const late = await events.handleStripeEvent(ev("evt_oc3", "checkout.session.completed", session("cs_orph_cumul", u)));
  assert.equal(late.action, "methode-granted-then-revoked");
  assert.equal(await ent.hasEntitlement(u, "methode"), false, "remboursé en entier : pas d'accès à vie");
});

test("webhook : deux remboursements partiels AVANT l'achat → le cumul reste partiel, le droit est gardé", async () => {
  const u = "u-wh-orphan-partial";
  await events.handleStripeEvent(refund("evt_op1", "cs_orph_partial", 300));
  await events.handleStripeEvent(refund("evt_op2", "cs_orph_partial", 600));
  const late = await events.handleStripeEvent(ev("evt_op3", "checkout.session.completed", session("cs_orph_partial", u)));
  assert.equal(late.action, "methode-granted");
  assert.equal(await ent.hasEntitlement(u, "methode"), true);
});

test("webhook : second paiement d'un compte qui a déjà la méthode → compté et reçu, un seul droit ; son remboursement ne retire rien", async () => {
  const u = "u-wh-twice";
  await events.handleStripeEvent(ev("evt_t1", "checkout.session.completed", session("cs_t1", u)));
  const second = await events.handleStripeEvent(ev("evt_t2", "checkout.session.completed", session("cs_t2", u)));
  assert.equal(second.action, "methode-already");
  assert.equal(second.receipt, "cs_t2", "argent encaissé : reçu");
  assert.equal((await store.authAll(`SELECT * FROM stripe_payments WHERE source_id = ?`, "cs_t2")).length, 1, "revenu compté");
  const replay = await events.handleStripeEvent(ev("evt_t2_bis", "checkout.session.async_payment_succeeded", session("cs_t2", u)));
  assert.equal(replay.receipt, undefined, "pas de second reçu");
  const refunded = await events.handleStripeEvent(refund("evt_t3", "cs_t2", 1690));
  assert.equal(refunded.action, "methode-extra-payment-reversed");
  assert.equal(await ent.hasEntitlement(u, "methode"), true, "le droit du premier achat reste");
  assert.equal((await store.authAll(`SELECT * FROM stripe_orphan_reversals WHERE payment_intent = ?`, "pi_cs_t2")).length, 0, "rien de mémorisé");
});

test("webhook : litige AVANT l'achat, charge non dépliée → session retrouvée chez Stripe, retrait mémorisé puis appliqué", async () => {
  const u = "u-wh-dispute-early";
  const bare = ev("evt_de1", "charge.dispute.created", { id: "dp_de1", payment_intent: "pi_cs_de", amount: 1690, charge: "ch_de" });
  const lookup = { sessionByPaymentIntent: async () => ({ id: "cs_de", userId: u, credits: null, plan: "methode_lifetime" }) };
  const early = await events.handleStripeEvent(bare, { lookup });
  assert.equal(early.action, "reversal-orphaned");
  const late = await events.handleStripeEvent(ev("evt_de2", "checkout.session.completed", session("cs_de", u)));
  assert.equal(late.action, "methode-granted-then-revoked");
  assert.equal(await ent.hasEntitlement(u, "methode"), false);
});

// ─────────────────────────── offres ───────────────────────────

test("offres : « lifetime » sans crédits avec son prix ; masquée si Stripe répond sans elle ; indisponible sans Stripe", async () => {
  const { offersFrom } = await import("../lib/billing/offers");
  const all = offersFrom({
    cortex_pro_monthly: { amount: 14.9, currency: "EUR" }, cortex_methode: { amount: 16.9, currency: "EUR" },
  }, 30);
  const m = all.find((o) => o.plan === "methode_lifetime");
  assert.ok(m);
  assert.equal(m.kind, "lifetime");
  assert.equal(m.credits, 0);
  assert.equal(m.interval, null);
  assert.deepEqual(m.price, { amount: 16.9, currency: "EUR" });
  const without = offersFrom({ cortex_pro_monthly: { amount: 14.9, currency: "EUR" } }, 30);
  assert.equal(without.some((o) => o.plan === "methode_lifetime"), false);
  const offline = offersFrom({}, 30).find((o) => o.plan === "methode_lifetime");
  assert.equal(offline?.price, null);
});

test("PLANS : methode_lifetime en paiement unique, lookup_key cortex_methode (prix live du 23/12), SANS crédits", () => {
  const spec = events.PLANS.methode_lifetime;
  assert.equal(spec.mode, "payment");
  assert.equal(spec.lookupKey, "cortex_methode");
  assert.equal(spec.credits, undefined);
  assert.equal(events.planOfLookupKey("cortex_methode"), "methode_lifetime");
  // Ancienne clé (PR #73, avant le prix live) : toujours reconnue en lecture (facture, remboursement d'un achat éventuel).
  assert.equal(events.planOfLookupKey("cortex_methode_lifetime"), "methode_lifetime");
  assert.equal(events.planOfLookupKey("cortex_inconnu"), null);
});

// ─────────────────────────── checkout ───────────────────────────

test("checkout : métadonnées plan=methode_lifetime sans credits, paiement unique avec facture", async () => {
  const { checkoutParams } = await import("../lib/billing/checkout-params");
  const p = checkoutParams({ plan: "methode_lifetime", priceId: "price_m", userId: "u-co", customer: "cus_co" });
  assert.equal(p.mode, "payment");
  assert.equal(p.metadata.plan, "methode_lifetime");
  assert.equal(p.metadata.credits, undefined);
  assert.deepEqual(p.invoice_creation, { enabled: true });
});

test("checkout : un compte qui a déjà la méthode à vie est refusé (409 methode_already_owned)", async () => {
  const { methodePurchaseRefusal } = await import("../lib/billing/entitlements");
  assert.equal(await methodePurchaseRefusal("u-co-new", "methode_lifetime"), null);
  await ent.grantEntitlement({ userId: "u-co-owner", kind: "methode", source: "purchase", stripeRef: "cs_co", paymentIntent: "pi_co" });
  assert.equal(await methodePurchaseRefusal("u-co-owner", "methode_lifetime"), "methode_already_owned");
  assert.equal(await methodePurchaseRefusal("u-co-owner", "credits_10"), null, "un pack reste achetable");
});

test("prix de la méthode : STRIPE_PRICE_METHODE prime, sinon lookup_key", async () => {
  const { priceIdFor } = await import("../lib/billing/offers");
  let asked: string[] = [];
  let active = true;
  const stripe = { prices: {
    list: async (p: { lookup_keys: string[] }) => { asked = p.lookup_keys; return { data: [{ id: "price_from_lookup" }] }; },
    retrieve: async (id: string) => ({ id, active }),
  } };
  delete process.env.STRIPE_PRICE_METHODE;
  assert.equal(await priceIdFor(stripe, "methode_lifetime"), "price_from_lookup");
  assert.deepEqual(asked, ["cortex_methode"]);
  process.env.STRIPE_PRICE_METHODE = "price_env";
  asked = [];
  assert.equal(await priceIdFor(stripe, "methode_lifetime"), "price_env");
  assert.deepEqual(asked, [], "pas d'appel Stripe");
  assert.equal(await priceIdFor(stripe, "credits_10"), "price_from_lookup", "les autres offres restent par lookup_key");
  active = false;
  // Variable périmée : la liste des offres montre alors le prix du lookup_key (stripePrices) ; le
  // Checkout doit vendre CE prix-là, pas refuser une offre affichée.
  assert.equal(await priceIdFor(stripe, "methode_lifetime"), "price_from_lookup", "variable périmée : repli sur le lookup_key, comme l'affichage");
  const none = { prices: { list: async () => ({ data: [] as Array<{ id: string }> }), retrieve: async (id: string) => ({ id, active: false }) } };
  assert.equal(await priceIdFor(none, "methode_lifetime"), null, "aucun prix actif : pas de Checkout");
  delete process.env.STRIPE_PRICE_METHODE;
});
