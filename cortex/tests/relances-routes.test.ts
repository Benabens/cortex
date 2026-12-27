/**
 * RELANCES, routes publiques des mails (lib/relances/routes) sur SQLite jetable : redirection du
 * clic vers un chemin interne seulement (clic de robot ignoré) et désinscription signée (un GET seul
 * ne désinscrit pas ; POST du formulaire ou désinscription en un clic de la messagerie, RFC 8058).
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cortex-relances-routes-"));
process.env.CORTEX_DATA_DIR = tmp;
delete process.env.DB_DRIVER;
delete process.env.DATABASE_URL;
after(() => {
  delete process.env.CORTEX_DATA_DIR;
  fs.rmSync(tmp, { recursive: true, force: true });
});

const ENV = { AUTH_SECRET: "secret-de-test-relances", AUTH_URL: "https://app.test" };
const T0 = Date.UTC(2027, 0, 6, 10, 0);
const iso = (t: number) => new Date(t).toISOString();

async function sentMail(key: string, userId: string): Promise<void> {
  const { authRun } = await import("../db/auth-store");
  const { claimSend, markSent, recordSendEvent } = await import("../lib/relances/store");
  await authRun(`INSERT INTO users (id, email, name, created_at) VALUES (?, ?, ?, ?) ON CONFLICT (id) DO NOTHING`, userId, `${userId}@example.test`, userId, iso(T0 - 86_400_000));
  const c = await claimSend({ key, userId, rule: "pro_resilie" }, T0);
  if (c.state !== "won") throw new Error("claim");
  await markSent(key, c.token, { sentAt: T0 });
  await recordSendEvent(key, "delivered", T0 + 1000);
}

test("clic : redirige vers le chemin interne signé ; jeton faux ou URL externe = accueil, rien n'est compté", async () => {
  const { clickEndpoint } = await import("../lib/relances/routes");
  const { clickToken } = await import("../lib/relances/links");
  const { readSend } = await import("../lib/relances/store");
  const key = "c1|pro_resilie|a";
  await sentMail(key, "c1");
  const tok = clickToken({ key, path: "/compte?pourquoi=trop_cher" }, ENV)!;
  const res = await clickEndpoint(new Request(`https://app.test/api/relances/clic?t=${tok}`), { env: ENV, now: T0 + 60_000 });
  assert.equal(res.status, 303);
  assert.equal(res.headers.get("location"), "https://app.test/compte?pourquoi=trop_cher");
  const row = await readSend(key);
  assert.equal(row?.clickedAt, T0 + 60_000);
  assert.equal(row?.detail?.clickPath, "/compte?pourquoi=trop_cher", "la réponse « pourquoi » est gardée");

  for (const bad of ["abc.def", "", Buffer.from(JSON.stringify({ k: key, p: "//evil.example" })).toString("base64url") + ".x"]) {
    const r = await clickEndpoint(new Request(`https://app.test/api/relances/clic?t=${encodeURIComponent(bad)}`), { env: ENV, now: T0 + 90_000 });
    assert.equal(r.status, 303);
    assert.equal(r.headers.get("location"), "https://app.test/");
  }
  assert.equal((await readSend(key))?.clickedAt, T0 + 60_000);
});

test("clic de robot (quelques secondes après la livraison) : ne compte pas ; le clic humain suivant, si", async () => {
  const { clickEndpoint } = await import("../lib/relances/routes");
  const { clickToken } = await import("../lib/relances/links");
  const { readHistory, readSend } = await import("../lib/relances/store");
  const { humanClick } = await import("../lib/relances/engine");
  const key = "c2|pro_resilie|a";
  await sentMail(key, "c2");
  const scan = clickToken({ key, path: "/compte?pourquoi=autre" }, ENV)!;
  await clickEndpoint(new Request(`https://app.test/api/relances/clic?t=${scan}`), { env: ENV, now: T0 + 3000 });
  let mail = (await readHistory(["c2"])).get("c2")![0];
  assert.equal(humanClick(mail), false);
  assert.equal((await readSend(key))?.detail?.clickPath ?? null, null, "le robot ne répond pas à la place de l'étudiant");
  const human = clickToken({ key, path: "/compte?pourquoi=trop_cher" }, ENV)!;
  await clickEndpoint(new Request(`https://app.test/api/relances/clic?t=${human}`), { env: ENV, now: T0 + 5 * 60_000 });
  mail = (await readHistory(["c2"])).get("c2")![0];
  assert.equal(humanClick(mail), true);
  assert.equal((await readSend(key))?.detail?.clickPath, "/compte?pourquoi=trop_cher");
  // HEAD (aperçu de lien) : redirection, rien n'est compté.
  const head = await clickEndpoint(new Request(`https://app.test/api/relances/clic?t=${human}`, { method: "HEAD" }), { env: ENV, now: T0 + 6 * 60_000 });
  assert.equal(head.status, 303);
  assert.equal((await readSend(key))?.clickedAt, T0 + 5 * 60_000);
});

test("désinscription : un GET seul (scanner de lien) ne désinscrit pas, il mène à la page de confirmation", async () => {
  const { unsubscribeEndpoint } = await import("../lib/relances/routes");
  const { unsubToken } = await import("../lib/relances/links");
  const { readPrefs } = await import("../lib/relances/store");
  await sentMail("u1|sept_jours|a", "u1");
  const tok = unsubToken({ userId: "u1", category: "conseil", locale: "fr" }, ENV)!;
  const res = await unsubscribeEndpoint(new Request(`https://app.test/api/relances/desinscription?t=${tok}`), { env: ENV, now: T0 });
  assert.equal(res.status, 303);
  assert.equal(res.headers.get("location"), `https://app.test/desinscription?t=${tok}`);
  assert.equal((await readPrefs()).get("u1")?.tipsOffAt ?? null, null);
});

test("désinscription en un clic (POST de la messagerie) : effet immédiat, seulement la catégorie du mail", async () => {
  const { unsubscribeEndpoint } = await import("../lib/relances/routes");
  const { unsubToken } = await import("../lib/relances/links");
  const { readPrefs } = await import("../lib/relances/store");
  const tok = unsubToken({ userId: "u1", category: "conseil", locale: "fr" }, ENV)!;
  const res = await unsubscribeEndpoint(new Request(`https://app.test/api/relances/desinscription?t=${tok}`, {
    method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", origin: "https://mail.google.com" }, body: "List-Unsubscribe=One-Click",
  }), { env: ENV, now: T0 + 1000 });
  assert.equal(res.status, 200);
  const p = (await readPrefs()).get("u1")!;
  assert.equal(p.tipsOffAt, T0 + 1000);
  assert.equal(p.remindersOffAt, null);
  assert.equal(p.offersOffAt, null);
});

test("désinscription par la page (formulaire) : rappels coupés, retour à la page « c'est fait » ; jeton faux ou origine étrangère refusés", async () => {
  const { unsubscribeEndpoint } = await import("../lib/relances/routes");
  const { unsubToken } = await import("../lib/relances/links");
  const { readPrefs } = await import("../lib/relances/store");
  await sentMail("u2|examen_proche|a", "u2");
  const tok = unsubToken({ userId: "u2", category: "rappel", locale: "en" }, ENV)!;
  const form = (t: string, origin = "https://app.test") => new Request("https://app.test/api/relances/desinscription", {
    method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", origin }, body: `t=${encodeURIComponent(t)}`,
  });
  assert.equal((await unsubscribeEndpoint(form(tok, "https://evil.example"), { env: ENV, now: T0 })).status, 403);
  assert.equal((await unsubscribeEndpoint(form("faux.jeton"), { env: ENV, now: T0 })).status, 400);
  assert.equal((await readPrefs()).get("u2")?.remindersOffAt ?? null, null);
  const res = await unsubscribeEndpoint(form(tok), { env: ENV, now: T0 + 2000 });
  assert.equal(res.status, 303);
  assert.equal(res.headers.get("location"), `https://app.test/desinscription?t=${tok}&fait=1`);
  assert.equal((await readPrefs()).get("u2")?.remindersOffAt, T0 + 2000);
});

test("désinscription d'un compte supprimé : réponse normale, aucune ligne recréée", async () => {
  const { unsubscribeEndpoint } = await import("../lib/relances/routes");
  const { unsubToken } = await import("../lib/relances/links");
  const { readPrefs } = await import("../lib/relances/store");
  const tok = unsubToken({ userId: "parti", category: "offre", locale: "fr" }, ENV)!;
  const res = await unsubscribeEndpoint(new Request(`https://app.test/api/relances/desinscription?t=${tok}`, {
    method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: "List-Unsubscribe=One-Click",
  }), { env: ENV, now: T0 });
  assert.equal(res.status, 200);
  assert.equal((await readPrefs()).has("parti"), false);
});
