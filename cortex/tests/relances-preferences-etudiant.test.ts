/**
 * RELANCES, LOT D : préférences de l'étudiant (Compte, accueil, fuseau du navigateur).
 * Seams : la route POST/GET /api/account/relances (session, CSRF, corps validé), la lecture
 * `readPrefs()` du lot A (ce que le moteur relit avant chaque envoi), et le rendu de l'accueil.
 * Banc Postgres (PGlite).
 */
import assert from "node:assert/strict";
import { before, test } from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { NextRequest } from "next/server";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cortex-relances-d-"));
process.env.CORTEX_DATA_DIR = tmp;
process.env.DB_DRIVER = "postgres";
process.env.DATABASE_URL = "pglite://memory";
process.env.AUTH_ENABLED = "1";
delete process.env.CORTEX_USER;

before(async () => {
  const { authRun } = await import("../db/auth-store");
  await authRun(`INSERT INTO users (id, email) VALUES ($1, $2)`, "u-a", "a@example.test");
  await authRun(`INSERT INTO users (id, email) VALUES ($1, $2)`, "u-b", "b@example.test");
});

const URL_ = "http://localhost/api/account/relances";

function post(body: unknown, user: string | null, extra: Record<string, string> = {}): NextRequest {
  const headers: Record<string, string> = { "content-type": "application/json", ...extra };
  if (user) headers["x-cortex-user"] = user;
  return new NextRequest(URL_, { method: "POST", headers, body: JSON.stringify(body) });
}
function get(user: string | null): NextRequest {
  return new NextRequest(URL_, { method: "GET", headers: user ? { "x-cortex-user": user } : {} });
}

test("sans session : refusé, rien d'écrit", async () => {
  const { POST, GET } = await import("../app/api/account/relances/route");
  assert.equal((await POST(post({ tipsOff: true }, null))).status, 401);
  assert.equal((await GET(get(null))).status, 401);
  const { readPrefs } = await import("../lib/relances/store");
  assert.equal((await readPrefs()).size, 0);
});

test("un compte sans choix : offres NON cochées par défaut, et la simple lecture n'écrit rien", async () => {
  const { GET } = await import("../app/api/account/relances/route");
  const res = await GET(get("u-a"));
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { remindersOff: false, tipsOff: false, offersOptIn: false, offersOff: false, timezone: null, paid: false });
  const { readPrefs } = await import("../lib/relances/store");
  assert.equal((await readPrefs()).has("u-a"), false);
});

test("l'étudiant refuse les rappels, les conseils, et accepte les offres : le moteur relit tout de suite", async () => {
  const { POST, GET } = await import("../app/api/account/relances/route");
  const { readPrefs } = await import("../lib/relances/store");
  const res = await POST(post({ remindersOff: true, tipsOff: true, offersOptIn: true }, "u-a"));
  assert.equal(res.status, 200);
  const p = (await readPrefs()).get("u-a");
  assert.ok(p);
  assert.ok(p.remindersOffAt && p.tipsOffAt);
  assert.equal(p.offersOptIn, true);
  assert.equal(p.offersOffAt, null);
  assert.deepEqual(await (await GET(get("u-a"))).json(), { remindersOff: true, tipsOff: true, offersOptIn: true, offersOff: false, timezone: null, paid: false });

  // Les relever : les dates s'effacent.
  await POST(post({ remindersOff: false, tipsOff: false }, "u-a"));
  const q = (await readPrefs()).get("u-a");
  assert.equal(q?.remindersOffAt, null);
  assert.equal(q?.tipsOffAt, null);
  assert.equal(q?.offersOptIn, true, "un champ absent ne change rien");
});

test("refuser les offres depuis le Compte : refus explicite, la case se décoche", async () => {
  const { POST } = await import("../app/api/account/relances/route");
  const { readPrefs } = await import("../lib/relances/store");
  await POST(post({ offersOptIn: false, offersOff: true }, "u-a"));
  const p = (await readPrefs()).get("u-a");
  assert.equal(p?.offersOptIn, false);
  assert.ok(p?.offersOffAt);
  // Cocher de nouveau lève le refus.
  await POST(post({ offersOptIn: true, offersOff: false }, "u-a"));
  const q = (await readPrefs()).get("u-a");
  assert.equal(q?.offersOptIn, true);
  assert.equal(q?.offersOffAt, null);
});

test("l'étudiant n'écrit que SES préférences : l'identité vient de la session, jamais du corps", async () => {
  const { POST } = await import("../app/api/account/relances/route");
  const { readPrefs } = await import("../lib/relances/store");
  const before = (await readPrefs()).get("u-b");
  assert.equal(before, undefined);
  // Un corps qui vise un autre compte est refusé net.
  for (const body of [{ userId: "u-b", tipsOff: true }, { user_id: "u-b", tipsOff: true }, { for: "u-b", tipsOff: true }]) {
    const res = await POST(post(body, "u-a"));
    assert.equal(res.status, 400);
  }
  assert.equal((await readPrefs()).has("u-b"), false);
  // Et ce qui écrit pour u-b s'écrit sous u-b seulement.
  await POST(post({ tipsOff: true }, "u-b"));
  const prefs = await readPrefs();
  assert.ok(prefs.get("u-b")?.tipsOffAt);
  assert.equal(prefs.get("u-a")?.tipsOffAt, null);
});

test("la suspension (admin) et les rebonds ne se règlent pas depuis le compte étudiant", async () => {
  const { POST } = await import("../app/api/account/relances/route");
  const { readPrefs } = await import("../lib/relances/store");
  for (const body of [{ paused: true }, { bouncedAt: 1 }, { complainedAt: 1 }]) {
    assert.equal((await POST(post(body, "u-a"))).status, 400);
  }
  assert.equal((await readPrefs()).get("u-a")?.pausedAt, null);
});

test("contradiction : accepter et refuser les offres dans le même corps est refusé", async () => {
  const { POST } = await import("../app/api/account/relances/route");
  assert.equal((await POST(post({ offersOptIn: true, offersOff: true }, "u-a"))).status, 400);
});

test("types : un non-booléen ou un corps absurde est refusé", async () => {
  const { POST } = await import("../app/api/account/relances/route");
  for (const body of [{ tipsOff: "oui" }, { remindersOff: 1 }, { offersOptIn: null }, [], "x", {}]) {
    assert.equal((await POST(post(body, "u-a"))).status, 400, JSON.stringify(body));
  }
});

test("fuseau : IANA connu enregistré, inconnu refusé, rien d'écrit", async () => {
  const { POST } = await import("../app/api/account/relances/route");
  const { readPrefs } = await import("../lib/relances/store");
  assert.equal((await POST(post({ timezone: "Europe/Zurich" }, "u-b"))).status, 200);
  assert.equal((await readPrefs()).get("u-b")?.timezone, "Europe/Zurich");
  for (const timezone of ["Mars/Olympus", "", "UTC+2", "<script>", 12, "x".repeat(200)]) {
    const res = await POST(post({ timezone }, "u-b"));
    assert.equal(res.status, 400, String(timezone));
    const body = await res.json();
    assert.equal(body.code, "relances_prefs_invalid");
  }
  assert.equal((await readPrefs()).get("u-b")?.timezone, "Europe/Zurich", "le refus n'écrase pas");
});

test("fuseau : le moteur lit l'heure locale de l'étudiant, et retombe sur Paris si rien n'est connu", async () => {
  const { zoneOrParis } = await import("../lib/relances/time");
  assert.equal(zoneOrParis("America/Montreal"), "America/Montreal");
  assert.equal(zoneOrParis("Mars/Olympus"), "Europe/Paris");
  assert.equal(zoneOrParis(null), "Europe/Paris");
});

test("CSRF : une Origin croisée est refusée, la même origine passe", async () => {
  const { POST } = await import("../app/api/account/relances/route");
  const { readPrefs } = await import("../lib/relances/store");
  const bad = await POST(post({ remindersOff: true }, "u-b", { origin: "https://evil.example" }));
  assert.equal(bad.status, 403);
  assert.equal((await readPrefs()).get("u-b")?.remindersOffAt, null);
  const ok = await POST(post({ remindersOff: true }, "u-b", { origin: "http://localhost" }));
  assert.equal(ok.status, 200);
});

test("le mail de service et celui de résiliation ne se refusent pas : aucune préférence ne les touche", async () => {
  const { RULES } = await import("../lib/relances/rules");
  const categories = new Set(Object.values(RULES).map((r) => r.category));
  assert.ok(categories.has("service"));
  const { STUDENT_PREF_KEYS } = await import("../lib/relances/student-prefs");
  assert.deepEqual([...STUDENT_PREF_KEYS].sort(), ["offersOff", "offersOptIn", "remindersOff", "timezone", "tipsOff"]);
});

test("accueil : la case « offres » n'est pas cochée par défaut, et rien n'est écrit sans la cocher", async () => {
  const { offersConsentPatch } = await import("../lib/relances/student-client");
  assert.equal(offersConsentPatch(false, false), null, "pas cochée au départ, pas cochée : aucune écriture");
  assert.deepEqual(offersConsentPatch(true, false), { offersOptIn: true, offersOff: false });
  assert.deepEqual(offersConsentPatch(false, true), { offersOptIn: false }, "décochée après avoir coché : on retire l'accord");
});

test("accueil : le rendu montre la case non cochée, libellée, avec un texte clair", async () => {
  const { createElement } = await import("react");
  const { renderIntl } = await import("./helpers/intl");
  const { OffersConsent } = await import("../app/bienvenue/OffersConsent");
  const html = renderIntl(createElement(OffersConsent, { checked: false, onChange: () => undefined }));
  const m = /<input[^>]*type="checkbox"[^>]*>/.exec(html);
  assert.ok(m, "une case à cocher");
  assert.doesNotMatch(m[0], /checked/);
  assert.match(m[0], /id="intro-offers"/);
  assert.match(html, /<label[^>]*for="intro-offers"[^>]*>[^<]*offres/i);
  assert.match(html, /facultatif/);
  const en = renderIntl(createElement(OffersConsent, { checked: true, onChange: () => undefined }), "en");
  assert.match(/<input[^>]*>/.exec(en)?.[0] ?? "", /checked/);
  assert.match(en, /optional/);
});

test("Compte : la section Relances se rend avec ses libellés liés et sa zone d'annonce", async () => {
  const { createElement } = await import("react");
  const { renderIntl } = await import("./helpers/intl");
  const { RelancesSetting } = await import("../app/compte/RelancesSetting");
  const initial = { remindersOff: false, tipsOff: true, offersOptIn: false, offersOff: false, timezone: null, paid: false };
  const html = renderIntl(createElement(RelancesSetting, { initial }));
  const ids = [...html.matchAll(/<input(?=[^>]*type="checkbox")[^>]*\sid="([^"]+)"/g)].map((x) => x[1]);
  assert.equal(ids.length, 3);
  for (const id of ids) assert.match(html, new RegExp(`<label[^>]*for="${id}"`));
  assert.match(html, /aria-live="polite"/);
  // Les deux refus se lisent « cochée = je reçois » : rappels coché, conseils décoché, offres décoché.
  const boxes = [...html.matchAll(/<input[^>]*type="checkbox"[^>]*>/g)].map((x) => /checked/.test(x[0]));
  assert.deepEqual(boxes, [true, false, false]);
  assert.match(html, /service/i);
  const en = renderIntl(createElement(RelancesSetting, { initial }), "en");
  assert.match(en, /Reminders|reminders/);
});

test("un client reçoit les offres sans case cochée : le Compte l'affiche cochée, et un refus la décoche", async () => {
  const { authRun } = await import("../db/auth-store");
  await authRun(`INSERT INTO users (id, email) VALUES ($1, $2)`, "u-paid", "paid@example.test");
  await authRun(`INSERT INTO stripe_payments (source_id, kind, user_id, currency, amount_cents, paid_at, updated_at) VALUES ($1, $2, $3, $4, $5, $6, $6)`, "pay-1", "pack", "u-paid", "eur", 3600, new Date().toISOString());
  const { GET, POST } = await import("../app/api/account/relances/route");
  const view = await (await GET(get("u-paid"))).json();
  assert.equal(view.paid, true);
  assert.equal(view.offersOptIn, false);
  const { createElement } = await import("react");
  const { renderIntl } = await import("./helpers/intl");
  const { RelancesSetting } = await import("../app/compte/RelancesSetting");
  const offersBox = (v: object) => /<input[^>]*id="relances-offers"[^>]*>/.exec(renderIntl(createElement(RelancesSetting, { initial: v as never })))?.[0] ?? "";
  assert.match(offersBox(view), /checked/, "le moteur enverrait : la case le dit");
  assert.doesNotMatch(offersBox({ ...view, offersOff: true }), /checked/);
  await POST(post({ offersOptIn: false, offersOff: true }, "u-paid"));
  const after = await (await GET(get("u-paid"))).json();
  assert.equal(after.offersOff, true);
  assert.doesNotMatch(offersBox(after), /checked/);
  // Un non-client sans choix : décochée, et le texte ne parle pas d'achat.
  const free = await (await GET(get("u-a"))).json();
  assert.equal(free.paid, false);
});
