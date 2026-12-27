import assert from "node:assert/strict";
import { test } from "node:test";
import { actionOf, isRefundLine } from "../lib/billing/ledger-action";

const row = (delta: number, reason: string, ref: string | null) => ({ delta, reason, ref });

test("historique des crédits : chaque ligne du ledger a une étiquette, jamais sa raison brute", () => {
  assert.equal(actionOf(row(10, "achat credits_10", "stripe:cs:cs_1"), null), "purchase");
  assert.equal(actionOf(row(-2, "génération exam", "job:u1:cs-202:9"), null), "exam");
  assert.equal(actionOf(row(1, "signup", "signup:u1"), null), "signup");
  assert.equal(actionOf(row(5, "admin_grant", "admin:1"), null), "grant");
  assert.equal(actionOf(row(-10, "remboursement Stripe", "stripe:reversal:pi_1"), null), "reversal");
});

test("historique des crédits : une génération remboursée n'est pas un cadeau", () => {
  assert.equal(isRefundLine("refund:job:u1:cs-202:9"), true);
  assert.equal(isRefundLine("offered:refund:job:u1:cs-202:9"), true);
  assert.equal(isRefundLine("stripe:cs:cs_1"), false);
  assert.equal(isRefundLine(null), false);
});
