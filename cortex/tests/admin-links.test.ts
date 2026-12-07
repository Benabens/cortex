/**
 * CONSOLE ADMIN — liens de la fiche d'un compte : rien d'inventé (pas de PostHog sans projet,
 * pas de Stripe sans client), mode Stripe suivi de la clé, id échappé.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { accountLinks } from "../lib/admin/links";

test("PostHog seulement avec un projet numérique, Stripe seulement avec un client cus_", () => {
  assert.deepEqual(accountLinks("u1", null, {}), []);
  assert.deepEqual(accountLinks("u1", "not-a-customer", { POSTHOG_PROJECT_ID: "abc" }), []);
  const links = accountLinks("a/b", "cus_123", { POSTHOG_PROJECT_ID: "384886", STRIPE_SECRET_KEY: "sk_test_x" });
  assert.deepEqual(links.map((l) => l.href), [
    "https://eu.posthog.com/project/384886/person/a%2Fb",
    "https://dashboard.stripe.com/test/customers/cus_123",
  ]);
  assert.equal(accountLinks("u1", "cus_9", { STRIPE_SECRET_KEY: "rk_live_x" })[0].href, "https://dashboard.stripe.com/customers/cus_9");
});
