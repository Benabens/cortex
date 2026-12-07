/**
 * CONSOLE ADMIN (/admin, /api/admin) — réservée au compte propriétaire de l'instance
 * (lib/billing/owner). Tout autre compte reçoit un 404, comme une page qui n'existe pas :
 * rien ne révèle qu'il y a une console à trouver. Sans variable de propriétaire posée,
 * personne n'y entre (pas même le compte « owner » du mode mono-utilisateur).
 * Postgres réel (PGlite).
 */
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { NextRequest } from "next/server";

process.env.DB_DRIVER = "postgres";
process.env.DATABASE_URL = "pglite://memory";
process.env.CORTEX_OWNER_EMAIL = "Ben@Example.com";
delete process.env.CORTEX_OWNER_USER_ID;
delete process.env.STRIPE_SECRET_KEY;

const OWNER = "usr_admin_owner";
const OTHER = "usr_admin_other";

before(async () => {
  const { authRun } = await import("../db/auth-store");
  await authRun(`INSERT INTO users (id, email, name) VALUES (?,?,?)`, OWNER, "ben@example.com", "Ben");
  await authRun(`INSERT INTO users (id, email, name) VALUES (?,?,?)`, OTHER, "alice@example.com", "Alice");
});

after(async () => {
  const { closePostgres } = await import("../db/driver-postgres");
  await closePostgres();
  for (const k of ["DB_DRIVER", "DATABASE_URL", "CORTEX_OWNER_EMAIL"]) delete process.env[k];
});

async function getAdmin(user: string | null) {
  const { GET } = await import("../app/api/admin/route");
  const headers = new Headers({ "accept-language": "fr" });
  if (user) headers.set("x-cortex-user", user);
  return GET(new NextRequest("http://cortex.test/api/admin", { headers }));
}

test("le propriétaire lit le tableau de bord", async () => {
  const res = await getAdmin(OWNER);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.growth.total, 2);
  assert.ok(Array.isArray(body.users));
});

test("un autre compte reçoit un 404, sans aucune donnée", async () => {
  const res = await getAdmin(OTHER);
  assert.equal(res.status, 404);
  const body = await res.json();
  assert.equal(body.growth, undefined);
  assert.equal(body.users, undefined);
});

test("sans variable de propriétaire, même le compte mono-utilisateur « owner » reçoit un 404", async () => {
  const saved = process.env.CORTEX_OWNER_EMAIL;
  delete process.env.CORTEX_OWNER_EMAIL;
  try {
    assert.equal((await getAdmin(null)).status, 404);
    assert.equal((await getAdmin(OWNER)).status, 404);
  } finally {
    process.env.CORTEX_OWNER_EMAIL = saved;
  }
});

test("la page /admin répond comme une page inexistante pour un autre compte", async () => {
  const { adminViewer } = await import("../lib/admin/access");
  assert.equal(await adminViewer(OTHER), null);
  assert.equal(await adminViewer(OWNER), OWNER);
});

test("les chiffres viennent de l'existant : coûts, encaissé, marge, perte, canal MCP, abonnement", async () => {
  const { authRun } = await import("../db/auth-store");
  const now = new Date();
  const iso = (daysAgo: number) => new Date(now.getTime() - daysAgo * 86_400_000).toISOString();
  const stamp = (daysAgo: number) => iso(daysAgo).slice(0, 19).replace("T", " ");
  // Un payant rentable (Pro mensuel), un gratuit qui coûte (en perte), le propriétaire qui dépense beaucoup.
  await authRun(`INSERT INTO users (id, email, created_at, country, signup_method) VALUES (?,?,?,?,?)`, "usr_pay", "pay@example.com", iso(3), "CH", "google");
  await authRun(`INSERT INTO users (id, email, created_at) VALUES (?,?,?)`, "usr_free", "free@example.com", iso(10));
  // Compte d'avant la colonne : sa date est estimée par sa première trace ; ici, une acceptation des CGV d'il y a 90 jours.
  await authRun(`INSERT INTO terms_acceptances (user_id, version, accepted_at) VALUES (?,?,?)`, OWNER, "v1", stamp(90));
  await authRun(`INSERT INTO oauth_grants (id, user_id, client_id, scope, resource, created_at) VALUES (?,?,?,?,?,?)`, "g1", "usr_pay", "c1", "read", "r", stamp(2));
  const cost = `INSERT INTO llm_usage (user_id, course, provider, model, cost_usd, created_at) VALUES (?,?,?,?,?,?)`;
  await authRun(cost, "usr_pay", "ml", "anthropic", "m", 2.5, stamp(0));
  await authRun(cost, "usr_free", "ml", "anthropic", "m", 0.75, stamp(0));
  await authRun(cost, OWNER, "ml", "anthropic", "m", 40, stamp(0));
  await authRun(
    `INSERT INTO stripe_payments (source_id, kind, user_id, currency, amount_cents, tax_cents, fee_cents, fee_estimated, paid_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)`,
    "in_1", "subscription", "usr_pay", "eur", 1490, 0, 0, 0, stamp(2), stamp(2),
  );
  await authRun(`INSERT INTO subscriptions (user_id, status, plan, updated_at) VALUES (?,?,?,?)`, "usr_pay", "active", "pro_monthly", stamp(2));
  const gen = `INSERT INTO gen_events (user_id, bucket, kind, course, day, created_at, via) VALUES (?,?,?,?,?,?,?)`;
  await authRun(gen, "usr_pay", "gen", "exam", "ml", stamp(1).slice(0, 10), stamp(1), "mcp");
  await authRun(gen, "usr_free", "gen", "qcm", "ml", stamp(1).slice(0, 10), stamp(1), "web");

  // Dépense du mois : cache de 30 s du fusible (lib/billing/usage), rempli par les tests précédents.
  (await import("../lib/billing/usage")).resetSpendCache();
  const body = await (await getAdmin(OWNER)).json();
  assert.equal(body.growth.total, 4);
  assert.equal(body.growth.last7d, 1, "seul usr_pay s'est inscrit dans les 7 jours");
  assert.equal(body.growth.mcp, 1);
  const pay = body.users.find((u: { id: string }) => u.id === "usr_pay");
  const free = body.users.find((u: { id: string }) => u.id === "usr_free");
  const ben = body.users.find((u: { id: string }) => u.id === OWNER);
  assert.equal(pay.country, "CH");
  assert.equal(pay.plan, "pro_monthly");
  assert.equal(pay.aiCostUsd, 2.5);
  // 14,90 € (1 € = 1 $ par défaut) − frais Stripe Billing 0,7 % arrondis au centime supérieur (11 c) = 14,79 $.
  assert.equal(pay.netRevenueUsd, 14.79);
  assert.equal(pay.marginUsd, 12.29);
  assert.equal(pay.loss, false);
  assert.equal(free.loss, true, "un compte gratuit qui coûte est en perte");
  assert.equal(ben.owner, true);
  assert.equal(ben.createdEstimated, true);
  assert.equal(ben.loss, false, "le propriétaire n'est jamais marqué en perte");
  assert.equal(body.costs.lossAccounts, 1);
  assert.equal(body.costs.monthUsd, 43.25);
  assert.equal(body.revenue.mrr.monthly, 1);
  assert.equal(body.revenue.mrr.missingPrice, true, "sans clé Stripe, le prix n'est pas inventé");
  assert.equal(body.revenue.payers, 1);
  assert.equal(body.usage.mcpShare, 0.5);
});

// ── console v2 : chaque route /api/admin/* passe par la même porte ─────────────────────────────

async function call(path: string, user: string | null, method = "GET") {
  const headers = new Headers({ "accept-language": "fr" });
  if (user) headers.set("x-cortex-user", user);
  const req = new NextRequest(`http://cortex.test${path}`, { headers, method });
  if (path.startsWith("/api/admin/activity")) return (await import("../app/api/admin/activity/route")).GET(req);
  if (path.startsWith("/api/admin/refresh")) return (await import("../app/api/admin/refresh/route")).POST(req);
  throw new Error(`route inconnue ${path}`);
}

test("fil d'activité et actualisation : 404 pour un autre compte et pour un anonyme, sans donnée", async () => {
  for (const [path, method] of [["/api/admin/activity", "GET"], ["/api/admin/refresh", "POST"]] as const) {
    for (const user of [OTHER, null]) {
      const res = await call(path, user, method);
      assert.equal(res.status, 404, `${method} ${path} (${user ?? "anonyme"})`);
      const body = await res.json();
      assert.equal(body.events, undefined);
    }
  }
});

test("le propriétaire lit le fil d'activité, du plus récent au plus ancien, et peut l'actualiser", async () => {
  assert.equal((await call("/api/admin/refresh", OWNER, "POST")).status, 200);
  const res = await call("/api/admin/activity", OWNER);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.ok(Array.isArray(body.events));
  const signups = body.events.filter((e: { kind: string }) => e.kind === "signup").map((e: { userId: string }) => e.userId);
  assert.ok(signups.includes("usr_pay"), "l'inscription de usr_pay figure au fil");
  assert.ok(!body.events.some((e: { userId: string }) => e.userId === OWNER), "jamais le propriétaire");
  const times = body.events.map((e: { at: number }) => e.at);
  assert.deepEqual(times, [...times].sort((a: number, b: number) => b - a));
});

// ── page « Données » : la requête SQL passe par la porte d'écriture (même origine, JSON) ───────

async function sqlCall(user: string | null, body: unknown, init: { method?: string; origin?: string; type?: string } = {}) {
  const headers = new Headers({ "accept-language": "fr", origin: init.origin ?? "http://cortex.test", "content-type": init.type ?? "application/json" });
  if (user) headers.set("x-cortex-user", user);
  const method = init.method ?? "POST";
  const req = new NextRequest("http://cortex.test/api/admin/sql", { headers, method, body: method === "POST" ? JSON.stringify(body) : undefined });
  const route = await import("../app/api/admin/sql/route");
  return method === "POST" ? route.POST(req) : route.GET(req);
}

test("requête SQL : 404 pour un autre compte, un anonyme et toute autre méthode, sans rien lire", async () => {
  for (const user of [OTHER, null]) {
    const res = await sqlCall(user, { sql: "SELECT email FROM users" });
    assert.equal(res.status, 404, user ?? "anonyme");
    assert.equal((await res.json()).result, undefined);
  }
  assert.equal((await sqlCall(OWNER, null, { method: "GET" })).status, 404);
});

test("requête SQL : autre origine refusée (403), corps non JSON refusé (415), champ absent (400)", async () => {
  assert.equal((await sqlCall(OWNER, { sql: "SELECT 1" }, { origin: "https://ailleurs.test" })).status, 403);
  assert.equal((await sqlCall(OWNER, { sql: "SELECT 1" }, { type: "text/plain" })).status, 415);
  assert.equal((await sqlCall(OWNER, { requete: "SELECT 1" })).status, 400);
});

test("requête SQL : le propriétaire lit, une écriture est refusée en 422, chaque requête est notée au journal", async () => {
  const ok = await sqlCall(OWNER, { sql: "SELECT email FROM users WHERE id = 'usr_admin_other'" });
  assert.equal(ok.status, 200);
  assert.equal(ok.headers.get("cache-control"), "no-store");
  const read = await ok.json();
  assert.deepEqual(read.result.rows, [["alice@example.com"]]);

  const refused = await sqlCall(OWNER, { sql: "WITH x AS (DELETE FROM users RETURNING id) SELECT * FROM x" });
  assert.equal(refused.status, 422);
  assert.equal((await refused.json()).stage, "guard");
  const { authAll } = await import("../db/auth-store");
  assert.equal((await authAll(`SELECT id FROM users WHERE id = ?`, OTHER)).length, 1, "rien n'a été effacé");

  const audit = await authAll<{ actor_id: string; detail_json: string }>(`SELECT actor_id, detail_json FROM admin_audit WHERE action = 'sql_query' ORDER BY id`);
  assert.equal(audit.length, 2);
  assert.ok(audit.every((a) => a.actor_id === OWNER));
  assert.equal(JSON.parse(audit[1].detail_json).ok, false);
});
