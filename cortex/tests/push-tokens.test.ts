/**
 * JETON PERSONNEL DE `cortex push` (lib/push/tokens, /api/account/push-tokens, /api/push/courses) :
 * créé depuis une session, montré une fois, empreinte seule en base, un an de vie, révocation immédiate,
 * nombre borné ; il ne sert qu'à lister ses cours et y envoyer des fichiers, aucune autre route ne l'accepte.
 */
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { NextRequest } from "next/server";

const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "cortex-push-tokens-"));
const ENV: Record<string, string> = {
  PUSH_ENABLED: "1", CORTEX_DATA_DIR: DATA_DIR, DB_DRIVER: "postgres", DATABASE_URL: "pglite://memory", MCP_ENABLED: "1", AUTH_URL: "https://cortex.test",
};
Object.assign(process.env, ENV);
const ANA = "usr_ana_push";
const LEO = "usr_leo_push";
const ORIGIN = "https://cortex.test";

before(async () => {
  delete process.env.CORTEX_USER;
  const { ensureCoursesLoaded, reloadCourses } = await import("../lib/courses");
  await ensureCoursesLoaded();
  const { authRun } = await import("../db/auth-store");
  for (const [id, name] of [[ANA, "Ana"], [LEO, "Léo"]]) await authRun(`INSERT INTO users (id, email, name) VALUES (?,?,?)`, id, `${name.toLowerCase()}@example.com`, name);
  const { buildCourseRow } = await import("../lib/course-create");
  const { insertCourse } = await import("../db/courses-store");
  await insertCourse(buildCourseRow({ name: "Computer Architecture", code: "CS-200", language: "en" }, ANA));
  await insertCourse(buildCourseRow({ name: "Physique de Léo", code: "PHYS-101", language: "fr" }, LEO));
  await reloadCourses();
});

after(async () => {
  const { closePostgres } = await import("../db/driver-postgres");
  await closePostgres();
  for (const k of Object.keys(ENV)) delete process.env[k];
  fs.rmSync(DATA_DIR, { recursive: true, force: true });
});

/** Requête de l'app, compte posé par le proxy après la session. */
const session = (user: string, method: string, url: string, body?: unknown) =>
  new NextRequest(`${ORIGIN}${url}`, { method, headers: { "x-cortex-user": user, "accept-language": "fr" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
const bearer = (token: string | null, url: string, headers: Record<string, string> = {}) =>
  new NextRequest(`${ORIGIN}${url}`, { headers: { "accept-language": "fr", ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers } });

type Created = { token: string; id: string; name: string; expiresAt: string };
async function create(user: string, name = "MacBook"): Promise<Created> {
  const { POST } = await import("../app/api/account/push-tokens/route");
  const res = await POST(session(user, "POST", "/api/account/push-tokens", { name }));
  assert.equal(res.status, 201);
  assert.equal(res.headers.get("cache-control"), "no-store");
  return res.json() as Promise<Created>;
}
type Listed = { id: string; name: string; createdAt: string; lastUsedAt: string | null; expiresAt: string; expired: boolean };
async function list(user: string): Promise<Listed[]> {
  const { GET } = await import("../app/api/account/push-tokens/route");
  return ((await (await GET(session(user, "GET", "/api/account/push-tokens"))).json()) as { tokens: Listed[] }).tokens;
}
async function revoke(user: string, id: string) {
  const { DELETE } = await import("../app/api/account/push-tokens/route");
  return DELETE(session(user, "DELETE", `/api/account/push-tokens?id=${encodeURIComponent(id)}`));
}
async function courses(token: string | null, headers: Record<string, string> = {}) {
  const { GET } = await import("../app/api/push/courses/route");
  return GET(bearer(token, "/api/push/courses", headers));
}

test("le jeton est montré à la création, jamais relu : empreinte seule en base, un an de vie", async () => {
  const t = await create(ANA, "  Mac de bureau  ");
  assert.match(t.token, /^cx_push_[A-Za-z0-9_-]{43}$/);
  assert.equal(t.name, "Mac de bureau");
  const days = (Date.parse(`${t.expiresAt.replace(" ", "T")}Z`) - Date.now()) / 86400_000;
  assert.ok(days > 364 && days < 366, `expire dans ${days} jours`);
  const listed = await list(ANA);
  assert.equal(listed[0].name, "Mac de bureau");
  assert.equal(listed[0].lastUsedAt, null);
  assert.ok(!JSON.stringify(listed).includes(t.token));
  const { authAll } = await import("../db/auth-store");
  const rows = JSON.stringify(await authAll(`SELECT * FROM push_tokens`));
  assert.ok(!rows.includes(t.token), "le jeton en clair n'est jamais écrit");
  assert.ok(rows.includes(crypto.createHash("sha256").update(t.token).digest("hex")));
  assert.deepEqual(await list(LEO), [], "un autre compte ne le voit pas");
  await revoke(ANA, t.id);
});

test("le jeton ouvre la liste de SES cours (id, code, nom, rien d'autre) et date sa dernière utilisation", async () => {
  const t = await create(ANA);
  const res = await courses(t.token);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("cache-control"), "no-store");
  const body = (await res.json()) as { courses: Array<Record<string, unknown>> };
  assert.equal(body.courses.length, 1);
  assert.deepEqual(Object.keys(body.courses[0]).sort(), ["code", "id", "name"]);
  assert.equal(body.courses[0].code, "CS-200");
  assert.ok((await list(ANA))[0].lastUsedAt, "dernière utilisation relevée");
  await revoke(ANA, t.id);
});

test("refusés, même réponse 401 : absent, inventé, révoqué, expiré, ou un jeton d'un autre usage", async () => {
  const t = await create(ANA);
  const { newSecret } = await import("../lib/oauth/secrets");
  const refused = async (token: string | null, why: string) => {
    const res = await courses(token);
    assert.equal(res.status, 401, why);
    const body = (await res.json()) as { error: string; message: string };
    assert.equal(body.error, "push_token_invalid", why);
    assert.match(body.message, /jeton/i, why);
    assert.match(res.headers.get("www-authenticate") ?? "", /^Bearer/, why);
  };
  await refused(null, "absent");
  await refused(newSecret("push"), "inventé");
  await refused(newSecret("at"), "jeton du connecteur MCP");
  // L'en-tête interne du proxy ne remplace pas le jeton.
  assert.equal((await courses(null, { "x-cortex-user": ANA })).status, 401);
  const { authRun } = await import("../db/auth-store");
  await authRun(`UPDATE push_tokens SET expires_at = ? WHERE id = ?`, "2026-01-01 00:00:00", t.id);
  await refused(t.token, "expiré");
  assert.equal((await list(ANA)).find((x) => x.id === t.id)?.expired, true, "un jeton expiré reste visible, dit expiré");
  await authRun(`UPDATE push_tokens SET expires_at = ? WHERE id = ?`, "2099-01-01 00:00:00", t.id);
  assert.equal((await courses(t.token)).status, 200);
  assert.equal((await revoke(LEO, t.id)).status, 404, "le jeton d'un autre compte est inconnu");
  assert.equal((await courses(t.token)).status, 200);
  assert.equal((await revoke(ANA, t.id)).status, 200);
  await refused(t.token, "révoqué");
});

test("cinq jetons actifs au plus par compte ; un nom vide ou trop long est refusé", async () => {
  const { POST } = await import("../app/api/account/push-tokens/route");
  for (const name of ["", "   ", "x".repeat(61), 12]) {
    const res = await POST(session(LEO, "POST", "/api/account/push-tokens", { name }));
    assert.equal(res.status, 400, String(name));
    assert.equal(((await res.json()) as { code: string }).code, "push_token_name_invalid");
  }
  const made: Created[] = [];
  for (let i = 0; i < 5; i++) made.push(await create(LEO, `poste ${i}`));
  const over = await POST(session(LEO, "POST", "/api/account/push-tokens", { name: "de trop" }));
  assert.equal(over.status, 409);
  assert.equal(((await over.json()) as { code: string }).code, "push_token_limit");
  // Un jeton expiré ne compte plus.
  const { authRun } = await import("../db/auth-store");
  await authRun(`UPDATE push_tokens SET expires_at = ? WHERE id = ?`, "2026-12-01 00:00:00", made[0].id);
  await create(LEO, "remplaçant");
});

test("le jeton n'ouvre rien d'autre : ni /mcp, ni les routes de l'app derrière la session", async () => {
  const t = await create(ANA);
  const { POST } = await import("../app/mcp/route");
  const res = await POST(new Request(`${ORIGIN}/mcp`, {
    method: "POST", headers: { authorization: `Bearer ${t.token}`, "content-type": "application/json", accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
  }));
  assert.equal(res.status, 401);
  const { publicPath } = await import("../proxy");
  assert.equal(publicPath("/api/push/courses"), true);
  for (const p of ["/api/push", "/api/pushx/courses", "/api/account/push-tokens", "/api/courses", "/api/sources"]) assert.equal(publicPath(p), false, p);
  await revoke(ANA, t.id);
});

test("une panne écrite dans un journal ou chez Sentry ne montre pas le jeton", async () => {
  const { newSecret } = await import("../lib/oauth/secrets");
  const { redactMessage } = await import("../lib/observability-scrub");
  const secret = newSecret("push");
  assert.equal(redactMessage(`refus Bearer ${secret}`), "refus Bearer cx_push_<secret>");
});

test("sans PUSH_ENABLED=1, rien n'est servi : ni l'API, ni la création d'un jeton ; révoquer reste possible", async () => {
  for (const t of await list(LEO)) await revoke(LEO, t.id);
  const { id, token } = await create(LEO, "avant coupure");
  delete process.env.PUSH_ENABLED;
  try {
    const { GET, POST } = await import("../app/api/account/push-tokens/route");
    for (const res of [
      await courses(token), await courses(null),
      await GET(session(LEO, "GET", "/api/account/push-tokens")),
      await POST(session(LEO, "POST", "/api/account/push-tokens", { name: "x" })),
    ]) {
      assert.equal(res.status, 404);
      const body = (await res.json()) as { error: string; code?: string };
      assert.equal(body.code ?? body.error, "push_disabled");
    }
    assert.equal((await revoke(LEO, id)).status, 200);
  } finally {
    process.env.PUSH_ENABLED = "1";
  }
  assert.equal((await courses(token)).status, 401);
});
