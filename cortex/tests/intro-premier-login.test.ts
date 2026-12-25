/**
 * INTRO AU PREMIER LOGIN — marqueur sur le compte (users.intro_*), pas dans le navigateur :
 * posé par la seule inscription (adapter Auth.js), lu par la page d'accueil pour renvoyer
 * vers /bienvenue, consommé dès que l'intro s'affiche (plus jamais remontrée, sur aucun appareil).
 * Banc Postgres (PGlite) : les colonnes arrivent par la migration additive.
 */
import assert from "node:assert/strict";
import { before, test } from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { NextRequest } from "next/server";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cortex-intro-"));
process.env.CORTEX_DATA_DIR = tmp;
process.env.DB_DRIVER = "postgres";
process.env.DATABASE_URL = "pglite://memory";
process.env.AUTH_ENABLED = "1";
delete process.env.CORTEX_USER;
delete process.env.LOOPS_API_KEY;

let fresh = "";

before(async () => {
  const { authRun } = await import("../db/auth-store");
  // Compte créé avant la mise en ligne : aucune trace d'intro.
  await authRun(`INSERT INTO users (id, email, name) VALUES ($1, $2, $3)`, "u-old", "old@example.test", "Ancien Compte");
  const { cortexAdapter } = await import("../lib/auth");
  const created = await cortexAdapter().createUser!({ id: "", email: "lea@example.test", name: "Léa Martin", image: null, emailVerified: null });
  fresh = created.id;
});

function post(url: string, body: unknown, user: string | null): NextRequest {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (user) headers["x-cortex-user"] = user;
  return new NextRequest(`http://localhost${url}`, { method: "POST", headers, body: JSON.stringify(body) });
}

test("une inscription met l'intro en attente : l'accueil renvoie vers /bienvenue", async () => {
  const { introRedirectTarget } = await import("../lib/onboarding/intro");
  assert.equal(await introRedirectTarget(fresh), "/bienvenue");
});

test("un compte d'avant la mise en ligne n'est jamais renvoyé vers l'intro", async () => {
  const { introRedirectTarget } = await import("../lib/onboarding/intro");
  assert.equal(await introRedirectTarget("u-old"), null);
  assert.equal(await introRedirectTarget("inconnu"), null);
});

test("?intro=1 force l'intro, même pour un compte d'avant", async () => {
  const { introRedirectTarget } = await import("../lib/onboarding/intro");
  assert.equal(await introRedirectTarget("u-old", { forced: true }), "/bienvenue");
});

test("l'intro affichée une fois ne renvoie plus jamais l'accueil vers elle (deuxième appareil compris)", async () => {
  const { POST } = await import("../app/api/account/intro/route");
  const { introRedirectTarget } = await import("../lib/onboarding/intro");
  const res = await POST(post("/api/account/intro", { event: "shown" }, fresh));
  assert.equal(res.status, 200);
  // L'état est sur le compte : un autre navigateur, sans rien en local, lit la même chose.
  assert.equal(await introRedirectTarget(fresh), null);
});

test("passer l'intro : enregistré sans chemin ; un second envoi ne réécrit rien", async () => {
  const { cortexAdapter } = await import("../lib/auth");
  const { POST } = await import("../app/api/account/intro/route");
  const { introStatus } = await import("../lib/onboarding/intro");
  const u = await cortexAdapter().createUser!({ id: "", email: "skip@example.test", name: null, image: null, emailVerified: null });
  await POST(post("/api/account/intro", { event: "shown" }, u.id));
  assert.equal((await POST(post("/api/account/intro", { event: "skipped" }, u.id))).status, 200);
  assert.deepEqual(await introStatus(u.id), { state: "skipped", path: null });
  await POST(post("/api/account/intro", { event: "completed", path: "mcp" }, u.id));
  assert.deepEqual(await introStatus(u.id), { state: "skipped", path: null }, "le premier verdict reste");
});

test("terminer l'intro par un chemin : mcp ou app, gardé sur le compte", async () => {
  const { POST } = await import("../app/api/account/intro/route");
  const { introStatus } = await import("../lib/onboarding/intro");
  assert.equal((await POST(post("/api/account/intro", { event: "completed", path: "mcp" }, fresh))).status, 200);
  assert.deepEqual(await introStatus(fresh), { state: "completed", path: "mcp" });
});

test("revoir l'intro (compte d'avant) ne lui crée pas d'état", async () => {
  const { POST } = await import("../app/api/account/intro/route");
  const { introStatus } = await import("../lib/onboarding/intro");
  for (const body of [{ event: "shown" }, { event: "completed", path: "app" }, { event: "skipped" }]) {
    assert.equal((await POST(post("/api/account/intro", body, "u-old"))).status, 200);
  }
  assert.deepEqual(await introStatus("u-old"), { state: null, path: null });
});

test("événement ou chemin inconnu : 400, rien d'écrit ; sans session : 401", async () => {
  const { cortexAdapter } = await import("../lib/auth");
  const { POST } = await import("../app/api/account/intro/route");
  const { introStatus } = await import("../lib/onboarding/intro");
  const u = await cortexAdapter().createUser!({ id: "", email: "bad@example.test", name: null, image: null, emailVerified: null });
  for (const body of [{ event: "done" }, { event: "completed" }, { event: "completed", path: "web" }, {}]) {
    assert.equal((await POST(post("/api/account/intro", body, u.id))).status, 400);
  }
  assert.deepEqual(await introStatus(u.id), { state: "pending", path: null });
  assert.equal((await POST(post("/api/account/intro", { event: "shown" }, null))).status, 401);
});

// ── Premiers pas (Accueil) ─────────────────────────────────────────────────────

function get(url: string, user: string | null): NextRequest {
  const headers: Record<string, string> = {};
  if (user) headers["x-cortex-user"] = user;
  return new NextRequest(`http://localhost${url}`, { headers });
}

type Steps = { show: boolean; steps: { connected: boolean; course: boolean; annales: boolean; mockExam: boolean } };

async function firstSteps(user: string): Promise<Steps> {
  const { GET } = await import("../app/api/account/first-steps/route");
  const res = await GET(get("/api/account/first-steps", user));
  assert.equal(res.status, 200);
  return (await res.json()) as Steps;
}

test("premiers pas d'un compte neuf : rien de coché, liste affichée", async () => {
  const { cortexAdapter } = await import("../lib/auth");
  const u = await cortexAdapter().createUser!({ id: "", email: "steps0@example.test", name: null, image: null, emailVerified: null });
  assert.deepEqual(await firstSteps(u.id), { show: true, steps: { connected: false, course: false, annales: false, mockExam: false } });
});

test("premiers pas cochés depuis la base (actions faites dans l'app ou par le connecteur) ; tout fait = liste retirée", async () => {
  const { cortexAdapter } = await import("../lib/auth");
  const { authRun } = await import("../db/auth-store");
  const { buildCourseRow } = await import("../lib/course-create");
  const { insertCourse } = await import("../db/courses-store");
  const { reloadCourses } = await import("../lib/courses");
  const { runWithCourse } = await import("../db/client");
  const { runWithUser } = await import("../db/context");
  const { q } = await import("../db/q");
  const u = await cortexAdapter().createUser!({ id: "", email: "steps1@example.test", name: null, image: null, emailVerified: null });

  const row = buildCourseRow({ name: "Analyse III" }, u.id);
  await insertCourse(row);
  await reloadCourses();
  assert.deepEqual((await firstSteps(u.id)).steps, { connected: false, course: true, annales: false, mockExam: false });

  await runWithUser(u.id, () => runWithCourse(row.id, async () => {
    await q.insert(`INSERT INTO sources (type, title, path) VALUES (?,?,?)`, "final", "Final 2024", "/final-2024.pdf");
    await q.insert(`INSERT INTO jobs (type, target, status, current_step, progress) VALUES (?,?,'done','',100)`, "qcm", "");
  }));
  assert.deepEqual((await firstSteps(u.id)).steps, { connected: false, course: true, annales: true, mockExam: true });

  await authRun(
    `INSERT INTO oauth_grants (id, user_id, client_id, client_name, scope, resource, created_at) VALUES (?,?,?,?,?,?,?)`,
    "g-steps1", u.id, "client-claude", "Claude", "cortex.read", "https://localhost/mcp", "2026-11-30 12:00:00",
  );
  assert.deepEqual(await firstSteps(u.id), { show: false, steps: { connected: true, course: true, annales: true, mockExam: true } });
});

test("masquer les premiers pas : pour toujours, sur le compte", async () => {
  const { cortexAdapter } = await import("../lib/auth");
  const { POST } = await import("../app/api/account/first-steps/route");
  const u = await cortexAdapter().createUser!({ id: "", email: "steps2@example.test", name: null, image: null, emailVerified: null });
  const res = await POST(post("/api/account/first-steps", { hidden: true }, u.id));
  assert.equal(res.status, 200);
  assert.equal((await firstSteps(u.id)).show, false);
  assert.equal((await POST(post("/api/account/first-steps", { hidden: "oui" }, u.id))).status, 400);
});

test("compte d'avant la mise en ligne : pas de liste de premiers pas", async () => {
  assert.equal((await firstSteps("u-old")).show, false);
});

// ── Textes de l'intro (fond du 17/12/2026) ─────────────────────────────────────
// Positionnement : les cours en simples fichiers texte que l'assistant suit ; l'examen blanc arrive en
// dernier. Démo = une vraie question de révision. Après le branchement : un premier message à copier,
// qui passe le relais à la présentation `first_contact` (lib/method/first-contact.ts).

type IntroMessages = Record<string, string>;
async function introMessages(): Promise<{ fr: IntroMessages; en: IntroMessages }> {
  const fr = (await import("../messages/fr.json")).default.intro as IntroMessages;
  const en = (await import("../messages/en.json")).default.intro as IntroMessages;
  return { fr, en };
}

test("textes de l'intro : mêmes clés et mêmes variables en français et en anglais", async () => {
  const { fr, en } = await introMessages();
  assert.deepEqual(Object.keys(fr).sort(), Object.keys(en).sort());
  const vars = (s: string) => [...s.matchAll(/\{(\w+)\}|<(\w+)>/g)].map((m) => m[1] ?? m[2]).sort();
  for (const k of Object.keys(fr)) assert.deepEqual(vars(fr[k]), vars(en[k]), k);
});

test("écran 1 : l'accroche parle des fichiers que l'assistant suit, plus des annales ni des examens blancs", async () => {
  const { fr, en } = await introMessages();
  assert.equal(fr.hello, "Salut {name}.");
  assert.equal(en.hello, "Hi {name}.");
  assert.match(fr.lead, /fichiers texte/);
  assert.match(fr.lead, /Claude ou ChatGPT/);
  assert.match(en.lead, /plain text files/);
  assert.match(en.lead, /Claude or ChatGPT/);
  for (const s of [fr.lead, fr.welcome]) assert.doesNotMatch(s, /annales|examens? blancs?/i);
  for (const s of [en.lead, en.welcome]) assert.doesNotMatch(s, /past exams|mock exams?|practice exams?/i);
});

test("écran 2 : une vraie question de révision, et la boucle faiblesses → série → examen blanc en dernier", async () => {
  const { fr, en } = await introMessages();
  // Espaces insécables : « III » et le « ? » ne se retrouvent jamais seuls en début de ligne.
  assert.equal(fr.demoPrompt, "Qu’est-ce que je dois revoir avant le midterm d’Analyse\u00a0III\u00a0?");
  assert.equal(en.demoPrompt, "What should I review before my Calc\u00a0III midterm?");
  assert.match(fr.demoWeak, /2 faiblesses/);
  assert.match(en.demoWeak, /2 weak spots/);
  assert.match(fr.demoNext, /série/);
  assert.match(en.demoNext, /problem set/i);
  assert.match(fr.demoLast, /examen blanc/);
  assert.match(en.demoLast, /mock exam/);
  // Le lecteur d'écran lit la même boucle, dans le même ordre.
  for (const [m, words] of [[fr, ["faiblesses", "série", "examen blanc"]], [en, ["weak spots", "problem set", "mock exam"]]] as const) {
    const at = words.map((w) => m.demoSr.indexOf(w));
    assert.ok(at.every((i) => i >= 0), m.demoSr);
    assert.deepEqual([...at].sort((a, b) => a - b), at, "ordre de la boucle");
  }
});

test("écran 3 : on gère ses cours dans l'assistant ; puis un premier message à copier qui passe le relais", async () => {
  const { fr, en } = await introMessages();
  assert.match(fr.connectSub, /gères tes cours directement dans Claude ou ChatGPT/);
  assert.match(en.connectSub, /manage your courses right in Claude or ChatGPT/);
  assert.doesNotMatch(fr.connectSub, /examens? blancs?/);
  assert.doesNotMatch(en.connectSub, /mock exams?/);
  assert.equal(fr.firstMessage, "Salut Cortex, on met en place mes cours.");
  assert.equal(en.firstMessage, "Hi Cortex, let’s set up my courses.");
  // Cortex se présente lui-même dans la conversation (first_contact, Pro comme gratuit) : l'intro l'annonce sans le répéter.
  assert.match(fr.firstNext, /se présentera/);
  assert.match(en.firstNext, /introduce itself/);
  for (const m of [fr, en]) for (const k of ["firstTitle", "firstSub", "firstChatgpt", "enterApp", "firstMessageLabel"]) assert.ok(m[k]?.length > 0, k);
});

test("rien dans l'intro ne vend « la méthode » ni un prix", async () => {
  const { fr, en } = await introMessages();
  for (const s of Object.values(fr)) assert.doesNotMatch(s, /méthode|\bPro\b|€|crédits?/i, s);
  for (const s of Object.values(en)) assert.doesNotMatch(s, /\bmethod\b|\bPro\b|€|\$|credits?/i, s);
});
