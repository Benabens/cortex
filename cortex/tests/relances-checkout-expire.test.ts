/**
 * RELANCES : `checkout.session.expired` lu (lecture seule) par le webhook Stripe existant et gardé
 * comme fait « paiement commencé sans être fini » pour le moteur. Le webhook répond comme avant,
 * ne crédite rien et ne touche à aucune table de facturation. SQLite jetable, aucun réseau.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { NextRequest } from "next/server";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cortex-relances-expire-"));
process.env.CORTEX_DATA_DIR = tmp;
delete process.env.DB_DRIVER;
delete process.env.DATABASE_URL;
process.env.BILLING_ENABLED = "1";
process.env.STRIPE_SECRET_KEY = "sk_test_fake_key_local_only";
process.env.STRIPE_WEBHOOK_SECRET = "whsec_test_local";

const START = Date.UTC(2027, 0, 5, 14, 0);
const iso = (t: number) => new Date(t).toISOString();
let stripe: import("stripe").default;

function signed(event: Record<string, unknown>): NextRequest {
  const payload = JSON.stringify({ object: "event", livemode: false, created: Math.floor((START + 86_400_000) / 1000), ...event });
  const sig = stripe.webhooks.generateTestHeaderString({ payload, secret: "whsec_test_local" });
  return new NextRequest("http://localhost/api/billing/webhook", { method: "POST", body: payload, headers: { "stripe-signature": sig } });
}
const expired = (eventId: string, sessionId: string, metadata: Record<string, string>) => ({
  id: eventId, type: "checkout.session.expired",
  data: { object: { id: sessionId, object: "checkout.session", status: "expired", payment_status: "unpaid", created: Math.floor(START / 1000), metadata } },
});

before(async () => {
  const Stripe = (await import("stripe")).default;
  stripe = new Stripe("sk_test_fake_key_local_only");
  const { authRun } = await import("../db/auth-store");
  await authRun(`INSERT INTO users (id, email, name, created_at) VALUES ('alice', 'alice@example.test', 'Alice', ?)`, iso(START - 86_400_000));
});
after(() => {
  for (const k of ["CORTEX_DATA_DIR", "BILLING_ENABLED", "STRIPE_SECRET_KEY", "STRIPE_WEBHOOK_SECRET"]) delete process.env[k];
  fs.rmSync(tmp, { recursive: true, force: true });
});

test("session de paiement Cortex expirée : un fait « checkout » daté du début du paiement, rien d'autre ; rejouée : toujours un seul", async () => {
  const { POST } = await import("../app/api/billing/webhook/route");
  const { loadStudents } = await import("../lib/relances/facts");
  const { authAll } = await import("../db/auth-store");
  const before = await authAll<{ n: number }>(`SELECT count(*) AS n FROM credit_transactions`);
  const res = await POST(signed(expired("evt_exp_1", "cs_exp_1", { app: "cortex", cortexUserId: "alice", plan: "pack40" })));
  assert.equal(res.status, 200);
  assert.equal((await res.json()).action, "ignored:checkout.session.expired", "la réponse du webhook ne change pas");
  await POST(signed(expired("evt_exp_1", "cs_exp_1", { app: "cortex", cortexUserId: "alice" })));
  await POST(signed(expired("evt_exp_2", "cs_exp_1", { app: "cortex", cortexUserId: "alice" })));
  const alice = (await loadStudents(START + 2 * 86_400_000)).find((s) => s.id === "alice")!;
  assert.deepEqual(alice.facts.filter((f) => f.kind === "checkout").map((f) => f.at), [START]);
  assert.deepEqual(await authAll<{ n: number }>(`SELECT count(*) AS n FROM credit_transactions`), before, "aucun crédit");
});

test("session d'une autre application ou sans compte Cortex : ignorée", async () => {
  const { POST } = await import("../app/api/billing/webhook/route");
  const { loadStudents } = await import("../lib/relances/facts");
  const { authRun } = await import("../db/auth-store");
  await authRun(`INSERT INTO users (id, email, name, created_at) VALUES ('bob', 'bob@example.test', 'Bob', ?)`, iso(START - 86_400_000));
  await POST(signed(expired("evt_exp_3", "cs_exp_3", { app: "autre", cortexUserId: "bob" })));
  await POST(signed(expired("evt_exp_4", "cs_exp_4", { app: "cortex" })));
  const bob = (await loadStudents(START + 2 * 86_400_000)).find((s) => s.id === "bob")!;
  assert.equal(bob.facts.some((f) => f.kind === "checkout"), false);
});

test("export RGPD : les paiements interrompus y sont ; suppression du compte : le fait part avec les autres lignes", async () => {
  const { writeAccountExport } = await import("../lib/account-export");
  const dir = fs.mkdtempSync(path.join(tmp, "export-"));
  await writeAccountExport("alice", dir);
  const data = JSON.parse(fs.readFileSync(path.join(dir, "export", "relances.json"), "utf8"));
  assert.deepEqual(data.interruptedCheckouts.map((p: { started_at: string }) => p.started_at), [iso(START)]);
  const { deleteRelancesOf } = await import("../lib/relances/store");
  const { authAll } = await import("../db/auth-store");
  await deleteRelancesOf("alice");
  assert.deepEqual(await authAll(`SELECT session_id FROM relance_checkout_expired WHERE user_id = 'alice'`), []);
});
