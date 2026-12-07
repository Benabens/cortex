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
