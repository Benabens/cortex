/**
 * Le pass examens dans « Mon usage » (lib/billing/usage-history, store SQLite d'un dossier jetable) :
 * poche du pass dans le solde avec son dernier jour, part du pass dans chaque dépense, remboursement
 * d'une génération rattaché à sa dépense, pass fini à 0 (horloge simulée).
 */
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createElement } from "react";
import { renderIntl } from "./helpers/intl";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cortex-pass-usage-"));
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
delete process.env.OWNER_EMAIL;

let events: typeof import("../lib/billing/stripe-events");
let credits: typeof import("../lib/billing/credits");
let reserve: typeof import("../lib/billing/reserve");
let usage: typeof import("../lib/billing/usage-history");

before(async () => {
  events = await import("../lib/billing/stripe-events");
  credits = await import("../lib/billing/credits");
  reserve = await import("../lib/billing/reserve");
  usage = await import("../lib/billing/usage-history");
});
after(() => {
  for (const k of ["CORTEX_DATA_DIR", "BILLING_ENABLED", "SIGNUP_FREE_CREDITS", "AUTH_URL", "AI_BUDGET_MARGIN", "DAILY_GEN_QUOTA", "DAILY_ASSIST_QUOTA", "RATE_LIMIT_PER_USER_MIN", "MAX_ACTIVE_JOBS"]) delete process.env[k];
  fs.rmSync(tmp, { recursive: true, force: true });
});

async function at<T>(when: string, fn: () => Promise<T>): Promise<T> {
  const real = Date.now;
  Date.now = () => new Date(`${when.replace(" ", "T")}Z`).getTime();
  try { return await fn(); } finally { Date.now = real; }
}
const unix = (s: string) => Math.floor(new Date(`${s.replace(" ", "T")}Z`).getTime() / 1000);
const U = "u-pass-usage";

test("usage : poche du pass (reste, dernier jour), dépense prise sur le pass, remboursement rattaché ; pass fini à 0", async () => {
  await events.handleStripeEvent({
    id: "evt_pu", type: "checkout.session.completed", livemode: false, created: unix("2027-01-04 09:00:00"),
    data: { object: {
      id: "cs_pu", mode: "payment", payment_status: "paid", amount_total: 3900, currency: "eur", payment_intent: "pi_pu",
      customer: "cus_pu", metadata: { app: "cortex", cortexUserId: U, plan: "pass_examens", examDate: "2027-01-25" },
    } },
  } as never);
  const r = await at("2027-01-10 10:00:00", () => reserve.reserveGeneration({ bucket: "gen", kind: "exam", ref: `job:${U}:cs-101:1`, userId: U, course: "cs-101" }));
  assert.equal(r.ok, true);

  const acc = await usage.getUsageAccount(U, "2027-01-10 12:00:00");
  assert.equal(acc.balance?.pass, 60);
  assert.equal(acc.balance?.total, 60);
  assert.equal(acc.balance?.packs, 0);
  assert.deepEqual(acc.passes?.map((p) => [p.remaining, p.lastDay, p.status]), [[60, "2027-01-25", "active"]]);

  let h = await usage.getUsageHistory(U);
  const spend = h.entries.find((e) => e.action === "exam");
  assert.ok(spend, JSON.stringify(h.entries));
  assert.equal(spend.credits, -12);
  assert.equal(spend.fromPass, 12);
  assert.equal(spend.fromPro, 0);
  assert.equal(spend.fromPacks, 0);

  await at("2027-01-10 11:00:00", () => credits.refundGeneration("exam", `job:${U}:cs-101:1`, U));
  h = await usage.getUsageHistory(U);
  assert.equal(h.entries.length, 1, "le remboursement est rattaché à sa dépense, pas une ligne à part");
  assert.deepEqual(h.entries[0].refund && [h.entries[0].refund.credits, h.entries[0].refund.partial], [12, false]);

  const later = await usage.getUsageAccount(U, "2027-01-26 08:00:00");
  assert.equal(later.balance?.pass, 0, "fini le 25 : rien ne reste");
  assert.equal(later.passes?.[0].status, "expired");
});

test("usage : pass remboursé chez Stripe puis génération échouée → le remboursement (qui efface la dette) est rattaché à sa dépense, sans ligne à part", async () => {
  const V = "u-pass-usage-debt";
  await events.handleStripeEvent({
    id: "evt_pud", type: "checkout.session.completed", livemode: false, created: unix("2027-01-04 09:00:00"),
    data: { object: {
      id: "cs_pud", mode: "payment", payment_status: "paid", amount_total: 3900, currency: "eur", payment_intent: "pi_pud",
      customer: "cus_pud", metadata: { app: "cortex", cortexUserId: V, plan: "pass_examens", examDate: "2027-01-25" },
    } },
  } as never);
  const ref = `job:${V}:cs-101:1`;
  assert.equal((await at("2027-01-10 10:00:00", () => reserve.reserveGeneration({ bucket: "gen", kind: "exam", ref, userId: V, course: "cs-101" }))).ok, true);
  await at("2027-01-10 11:00:00", () => events.handleStripeEvent({
    id: "evt_pud_r", type: "charge.refunded", livemode: false, created: unix("2027-01-10 11:00:00"),
    data: { object: { id: "ch_pud", payment_intent: "pi_pud", amount: 3900, amount_refunded: 3900, metadata: { app: "cortex", plan: "pass_examens" } } },
  } as never));
  await at("2027-01-10 12:00:00", () => credits.refundGeneration("exam", ref, V));
  const h = await usage.getUsageHistory(V);
  const spend = h.entries.find((e) => e.action === "exam");
  assert.ok(spend, JSON.stringify(h.entries));
  assert.deepEqual(spend.refund && [spend.refund.credits, spend.refund.partial], [12, false]);
  assert.ok(!h.entries.some((e) => /pass-debt/.test(JSON.stringify(e))), "la ligne qui efface la dette n'est pas une entrée à part");
  assert.equal((await usage.getUsageAccount(V, "2027-01-10 13:00:00")).balance?.total, 0);
});

test("usage (rendu) : poche « Pass examens » avec son dernier jour ; dépense « pass examens »", async () => {
  const { UsageBalanceView, UsageHistoryView } = await import("../app/compte/UsageAccount");
  const account = await usage.getUsageAccount(U, "2027-01-10 12:00:00");
  // Le solde lu plus haut a été rendu : on rejoue une dépense pour l'affichage.
  const html = renderIntl(createElement(UsageBalanceView, { account: { ...account, balance: { pro: 0, packs: 0, pass: 60, total: 60 }, passes: [{ id: "cs_pu", credits: 72, remaining: 60, startsAt: "2027-01-04 09:00:00", endsAt: "2027-01-25 23:00:00", lastDay: "2027-01-25", examDate: "2027-01-25", status: "active" }] } }));
  assert.match(html, /data-pocket="pass"/);
  assert.match(html, /Pass examens/);
  assert.match(html, /jusqu’au 25 janvier 2027 inclus/);
  const entry = { id: 1, at: "2027-01-10T10:00:00Z", action: "exam" as const, course: null, credits: -12, fromPro: 0, fromPacks: 0, fromPass: 12, refund: null, origin: null };
  const hist = renderIntl(createElement(UsageHistoryView, { entries: [entry], hasMore: false, loading: false, failed: false, onMore: () => {} }));
  assert.match(hist, /pass examens/);
  const mixed = renderIntl(createElement(UsageHistoryView, { entries: [{ ...entry, fromPass: 4, fromPacks: 8 }], hasMore: false, loading: false, failed: false, onMore: () => {} }));
  assert.match(mixed, /4 pass · 8 packs/);
});
