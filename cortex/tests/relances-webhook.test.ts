/**
 * RELANCES, webhook Resend (lib/relances/webhook) sur SQLite jetable : signature vérifiée (schéma
 * Svix de Resend), livré / rejeté / plainte, idempotent ; plaintes au-delà de 0,1 % = interrupteur
 * coupé, trace dans admin_audit et alerte. Aucun réseau.
 */
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cortex-relances-hook-"));
process.env.CORTEX_DATA_DIR = tmp;
delete process.env.DB_DRIVER;
delete process.env.DATABASE_URL;

const RAW = Buffer.from("cle-de-test-du-webhook-resend-32o").toString("base64");
const ENV = { RESEND_WEBHOOK_SECRET: `whsec_${RAW}` };
const NOW = Date.UTC(2027, 0, 6, 10, 0);
const iso = (t: number) => new Date(t).toISOString();

/** Signature telle que Resend (Svix) la pose : HMAC-SHA256 de « id.horodatage.corps », clé = base64 après « whsec_ ». */
function signed(body: unknown, o: { secret?: string; at?: number; id?: string; sig?: string | null } = {}): Request {
  const text = JSON.stringify(body);
  const id = o.id ?? `msg_${Math.random().toString(36).slice(2)}`;
  const ts = String(Math.floor((o.at ?? NOW) / 1000));
  const sig = createHmac("sha256", Buffer.from(o.secret ?? RAW, "base64")).update(`${id}.${ts}.${text}`).digest("base64");
  const headers: Record<string, string> = { "content-type": "application/json", "svix-id": id, "svix-timestamp": ts };
  if (o.sig !== null) headers["svix-signature"] = o.sig ?? `v1,${sig}`;
  return new Request("https://app.test/api/relances/webhook", { method: "POST", headers, body: text });
}
const event = (type: string, emailId: string, extra: Record<string, unknown> = {}) => ({ type, created_at: iso(NOW - 60_000), data: { email_id: emailId, created_at: iso(NOW - 120_000), ...extra } });

async function sent(key: string, userId: string, providerId: string): Promise<void> {
  const { claimSend, markSent } = await import("../lib/relances/store");
  const c = await claimSend({ key, userId, rule: "premier_cours" }, NOW - 3_600_000);
  if (c.state !== "won") throw new Error("claim");
  await markSent(key, c.token, { sentAt: NOW - 3_600_000, providerId });
}

const alerts: string[] = [];
const deps = { env: ENV, now: NOW, alert: (m: string) => { alerts.push(m); } };

before(async () => {
  const { saveSettings } = await import("../lib/relances/store");
  await saveSettings({ enabled: true }, "owner", NOW - 10 * 86_400_000);
});
after(() => {
  delete process.env.CORTEX_DATA_DIR;
  fs.rmSync(tmp, { recursive: true, force: true });
});

test("sans signature, mauvaise signature, vieux horodatage ou secret absent : refusé, rien n'est écrit", async () => {
  const { resendWebhookEndpoint } = await import("../lib/relances/webhook");
  const { readSend } = await import("../lib/relances/store");
  await sent("w1|premier_cours|a", "w1", "re_w1");
  const body = event("email.delivered", "re_w1");
  assert.equal((await resendWebhookEndpoint(signed(body, { sig: null }), deps)).status, 401);
  assert.equal((await resendWebhookEndpoint(signed(body, { secret: Buffer.from("autre-cle").toString("base64") }), deps)).status, 401);
  assert.equal((await resendWebhookEndpoint(signed(body, { sig: "v1,AAAA" }), deps)).status, 401);
  assert.equal((await resendWebhookEndpoint(signed(body, { at: NOW - 10 * 60_000 }), deps)).status, 401);
  assert.equal((await resendWebhookEndpoint(signed(body), { ...deps, env: {} })).status, 501);
  // Corps modifié après signature.
  const req = signed(body);
  const tampered = new Request(req.url, { method: "POST", headers: req.headers, body: JSON.stringify(event("email.complained", "re_w1")) });
  assert.equal((await resendWebhookEndpoint(tampered, deps)).status, 401);
  assert.equal((await readSend("w1|premier_cours|a"))?.deliveredAt, null);
  assert.equal((await readSend("w1|premier_cours|a"))?.complainedAt, null);
});

test("livré : daté une fois ; le même événement rejoué ne change rien", async () => {
  const { resendWebhookEndpoint } = await import("../lib/relances/webhook");
  const { readSend } = await import("../lib/relances/store");
  const body = event("email.delivered", "re_w1");
  assert.equal((await resendWebhookEndpoint(signed(body, { id: "msg_same" }), deps)).status, 200);
  assert.equal((await resendWebhookEndpoint(signed(body, { id: "msg_same" }), deps)).status, 200);
  assert.equal((await readSend("w1|premier_cours|a"))?.deliveredAt, NOW - 60_000);
});

test("rejet définitif : l'adresse est marquée, plus rien ne part ; rejet passager : rien ; inconnu : ignoré", async () => {
  const { resendWebhookEndpoint } = await import("../lib/relances/webhook");
  const { readPrefs } = await import("../lib/relances/store");
  await sent("w2|premier_cours|a", "w2", "re_w2");
  await sent("w3|premier_cours|a", "w3", "re_w3");
  assert.equal((await resendWebhookEndpoint(signed(event("email.bounced", "re_w2", { bounce: { type: "Transient" } })), deps)).status, 200);
  assert.equal((await readPrefs()).get("w2")?.bouncedAt ?? null, null);
  assert.equal((await resendWebhookEndpoint(signed(event("email.bounced", "re_w3", { bounce: { type: "Permanent" } })), deps)).status, 200);
  assert.equal((await readPrefs()).get("w3")?.bouncedAt, NOW - 60_000);
  const r = await resendWebhookEndpoint(signed(event("email.delivered", "re_pas_a_nous")), deps);
  assert.equal(r.status, 200);
});

test("retrouvé par l'étiquette quand l'identifiant manque (nouvel essai idempotent)", async () => {
  const { resendWebhookEndpoint } = await import("../lib/relances/webhook");
  const { readSend, claimSend, markSent, idempotencyKey } = await import("../lib/relances/store");
  const key = "w4|premier_cours|a";
  const c = await claimSend({ key, userId: "w4", rule: "premier_cours" }, NOW - 3_600_000);
  if (c.state === "won") await markSent(key, c.token, { sentAt: NOW - 3_600_000 });
  await resendWebhookEndpoint(signed(event("email.delivered", "re_inconnu", { tags: { relance: idempotencyKey(key) } })), deps);
  assert.equal((await readSend(key))?.deliveredAt, NOW - 60_000);
});

test("verdict des plaintes : une seule prévient, deux coupent au-delà de 0,1 %", async () => {
  const { complaintVerdict } = await import("../lib/relances/rules");
  assert.equal(complaintVerdict(0, 0), "ok");
  assert.equal(complaintVerdict(4, 1), "notice", "petit volume : une plainte ne coupe plus");
  assert.equal(complaintVerdict(4, 2), "cut");
  assert.equal(complaintVerdict(2000, 2), "ok", "0,1 % pile : pas au-delà");
  assert.equal(complaintVerdict(2000, 3), "cut");
});

test("première plainte : alerte sans coupure ; seconde au-delà de 0,1 % : interrupteur coupé, trace et alerte, une seule fois", async () => {
  const { resendWebhookEndpoint } = await import("../lib/relances/webhook");
  const { readSettings, readPrefs } = await import("../lib/relances/store");
  const { authAll, authTx } = await import("../db/auth-store");
  // 1 000 mails partis ces 30 jours (dont les 4 des cas précédents), puis une plainte : 0,1 % pile.
  await authTx(async (tx) => {
    for (let i = 0; i < 996; i++) {
      await tx.run(`INSERT INTO relance_sends (key, user_id, rule, idempotency_key, status, claimed_at, sent_at) VALUES (?, ?, 'premier_cours', ?, 'sent', ?, ?)`,
        `bulk${i}|premier_cours|a`, `bulk${i}`, `relance-bulk${i}`, iso(NOW - 86_400_000), iso(NOW - 86_400_000));
    }
  });
  assert.equal((await resendWebhookEndpoint(signed(event("email.complained", "re_w1")), deps)).status, 200);
  assert.equal((await readPrefs()).get("w1")?.complainedAt, NOW - 60_000, "la plainte est gardée et vaut un rejet");
  assert.equal((await readSettings()).enabled, true, "première plainte : pas de coupure");
  assert.equal(alerts.length, 1);
  assert.match(alerts[0], /première plainte/);
  // Le même retour rejoué : pas de seconde alerte.
  await resendWebhookEndpoint(signed(event("email.complained", "re_w1")), deps);
  assert.equal(alerts.length, 1);
  // Une seconde plainte : 2 / 1 000 = 0,2 %.
  await resendWebhookEndpoint(signed(event("email.complained", "re_w2")), deps);
  assert.equal((await readSettings()).enabled, false);
  assert.equal(alerts.length, 2);
  assert.match(alerts[1], /Relances coupées/);
  const audit = await authAll<{ actor_id: string; detail_json: string }>(`SELECT actor_id, detail_json FROM admin_audit WHERE action = 'relances_settings' ORDER BY id DESC LIMIT 1`);
  assert.equal(audit[0].actor_id, "system:plaintes");
  // Une plainte de plus, interrupteur déjà coupé : pas de seconde alerte.
  await resendWebhookEndpoint(signed(event("email.complained", "re_w3")), deps);
  assert.equal(alerts.length, 2);
});
