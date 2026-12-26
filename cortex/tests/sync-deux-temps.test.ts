/**
 * SYNCHRO EN DEUX TEMPS (sync_course : plan, puis envoi) — par l'outil MCP vu d'un vrai client (PGlite).
 *
 * Verrouillé : un appel dont aucun fichier n'a de `content` est un PLAN (chemin + hash) : aucune note n'est
 * copiée, la réponse dit `to_send` (absents ou différents chez Cortex), `unchanged` et `to_pull` ; une copie
 * écrite par Cortex et pas encore rapatriée reste dans `to_pull`, et le fichier local différent est AUSSI dans `to_send`
 * (l'envoi passe par le conflit : les deux versions gardées, jamais de perte) ; l'app qui lit le dossier ne se voit jamais demander un fichier hors
 * `sync_only` ; un appel qui mélange plan et contenu est refusé ; l'ancien format (contenu partout) rend
 * exactement la même réponse qu'avant, sans `to_send`.
 */
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";

const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "cortex-plan-"));
process.env.CORTEX_DATA_DIR = DATA_DIR;
process.env.DB_DRIVER = "postgres";
process.env.DATABASE_URL = "pglite://memory";
process.env.MCP_ENABLED = "1";
process.env.AUTH_URL = "https://cortex.test";
process.env.LLM_BASE_URL = "http://127.0.0.1:9/v1";

const ISSUER = "https://cortex.test";
const MCP_URL = `${ISSUER}/mcp`;
const REDIRECT = "https://claude.ai/api/mcp/auth_callback";
const ALICE = "usr_alice_plan";
const BOB = "usr_bob_plan";
const ENV_KEYS = ["CORTEX_DATA_DIR", "DB_DRIVER", "DATABASE_URL", "MCP_ENABLED", "AUTH_URL", "LLM_BASE_URL"];
let alice: Client;
let bob: Client;

before(async () => {
  delete process.env.CORTEX_USER;
  const { ensureCoursesLoaded } = await import("../lib/courses");
  await ensureCoursesLoaded();
  const { authRun } = await import("../db/auth-store");
  await authRun(`INSERT INTO users (id, email, name) VALUES (?,?,?)`, ALICE, "alice@example.com", "Alice");
  await authRun(`INSERT INTO users (id, email, name) VALUES (?,?,?)`, BOB, "bob@example.com", "Bob");
  alice = await mcp(ALICE);
  bob = await mcp(BOB);
  assert.equal((await call(alice, "create_course", { name: "Probabilités", code: "PROB-1" })).isError, undefined);
  assert.equal((await call(alice, "create_course", { name: "Statistique", code: "STAT-2" })).isError, undefined);
  assert.equal((await call(alice, "create_course", { name: "Analyse", code: "ANA-3" })).isError, undefined);
  assert.equal((await call(alice, "create_course", { name: "Algèbre", code: "ALG-4" })).isError, undefined);
});

after(async () => {
  await alice?.close();
  await bob?.close();
  const { closePostgres } = await import("../db/driver-postgres");
  await closePostgres();
  for (const k of ENV_KEYS) delete process.env[k];
  fs.rmSync(DATA_DIR, { recursive: true, force: true });
});

const formPost = (p: string, fields: Record<string, string>, headers: Record<string, string> = {}) =>
  new Request(`${ISSUER}${p}`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", ...headers }, body: new URLSearchParams(fields).toString() });

async function tokenFor(user: string): Promise<string> {
  const { registerEndpoint, prepareConsent, consentDecisionEndpoint, tokenEndpoint } = await import("../lib/oauth/routes");
  const reg = await (await registerEndpoint(new Request(`${ISSUER}/oauth/register`, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ client_name: "Claude (test)", redirect_uris: [REDIRECT] }),
  }))).json();
  const verifier = crypto.randomBytes(32).toString("base64url");
  const params = new URLSearchParams({
    response_type: "code", client_id: reg.client_id, redirect_uri: REDIRECT, scope: "cortex.read cortex.generate cortex.write",
    code_challenge: crypto.createHash("sha256").update(verifier).digest("base64url"), code_challenge_method: "S256", state: "s", resource: MCP_URL,
  });
  const view = await prepareConsent(new Request(`${ISSUER}/oauth/authorize`), params, user);
  if (view.kind !== "consent") throw new Error("consentement attendu");
  const decided = await consentDecisionEndpoint(formPost("/oauth/authorize/decision", { ticket: view.ticket, decision: "approve", generate: "on", write: "on" }, { origin: ISSUER }), user);
  const code = new URL(decided.headers.get("location")!).searchParams.get("code")!;
  const t = await (await tokenEndpoint(formPost("/oauth/token", {
    grant_type: "authorization_code", code, code_verifier: verifier, client_id: reg.client_id, redirect_uri: REDIRECT, resource: MCP_URL,
  }))).json();
  return t.access_token as string;
}

async function mcp(user: string): Promise<Client> {
  const token = await tokenFor(user);
  const { POST, GET, DELETE } = await import("../app/mcp/route");
  const client = new Client({ name: "cortex-test", version: "1.0.0" }, { capabilities: {} });
  await client.connect(new StreamableHTTPClientTransport(new URL(MCP_URL), {
    fetch: (url, init) => { const req = new Request(url, init); return (req.method === "POST" ? POST : req.method === "GET" ? GET : DELETE)(req); },
    authProvider: { token: async () => token },
  }));
  return client;
}

type ToolResult = { isError?: boolean; content?: Array<{ type: string; text?: string }>; structuredContent?: Record<string, unknown>; _meta?: Record<string, unknown> };
const call = async (client: Client, name: string, args: Record<string, unknown> = {}) => (await client.callTool({ name, arguments: args })) as ToolResult;
const errorCode = (r: ToolResult) => (r._meta?.["com.cortexexam/error"] as { code?: string } | undefined)?.code;
const out = <T>(r: ToolResult) => { assert.equal(r.isError, undefined, r.content?.[0]?.text); return r.structuredContent as T; };
const sha = (s: string) => crypto.createHash("sha256").update(s, "utf8").digest("hex");
const note = (type: string, body: string, day = "2026-12-01") => `---\nmatiere: PROB-1\ntype: ${type}\nsemaine: -\nmaj: ${day}\n---\n\n${body}\n`;

type Plan = {
  stored: string[]; unchanged: string[]; rejected: Array<{ path: string; code: string }>; conflicts: unknown[];
  to_pull: Array<{ path: string; hash: string }>; to_send?: string[];
};
type Listed = { files: Array<{ path: string; hash: string; origin: string }> };
const sync = (course: string, files: Array<Record<string, unknown>>) => call(alice, "sync_course", { course, files });
const copies = async (course: string) => out<Listed>(await call(alice, "start_session", { role: "exercises", course })).files;

test("plan sur 3 fichiers (1 identique, 1 modifié, 1 nouveau) : to_send = le modifié et le nouveau, rien n'est écrit", async () => {
  const same = note("fiche", "# Bayes");
  const old = note("fiche", "# Loi normale");
  out<Plan>(await sync("PROB-1", [{ path: "fiches/bayes.md", content: same }, { path: "fiches/normale.md", content: old }]));
  const before = await copies("PROB-1");
  const edited = note("fiche", "# Loi normale\n\nCentrée réduite.");
  const fresh = note("fiche", "# Poisson");
  const plan = out<Plan>(await sync("PROB-1", [
    { path: "fiches/bayes.md", hash: sha(same) },
    { path: "fiches/normale.md", hash: sha(edited) },
    { path: "fiches/poisson.md", hash: sha(fresh) },
  ]));
  assert.deepEqual(plan.to_send, ["fiches/normale.md", "fiches/poisson.md"]);
  assert.deepEqual(plan.unchanged, ["fiches/bayes.md"]);
  assert.deepEqual(plan.stored, []);
  assert.deepEqual(plan.rejected, []);
  assert.deepEqual(await copies("PROB-1"), before, "un plan ne copie ni ne modifie aucune note");
  // Deuxième temps : on n'envoie que to_send, et le plan suivant est vide.
  const sent = out<Plan>(await sync("PROB-1", [
    { path: "fiches/normale.md", content: edited }, { path: "fiches/poisson.md", content: fresh },
  ]));
  assert.deepEqual(sent.stored, ["fiches/normale.md", "fiches/poisson.md"]);
  assert.equal(sent.to_send, undefined, "l'envoi garde la forme d'avant : pas de to_send");
  const again = out<Plan>(await sync("PROB-1", [
    { path: "fiches/bayes.md", hash: sha(same) }, { path: "fiches/normale.md", hash: sha(edited) }, { path: "fiches/poisson.md", hash: sha(fresh) },
  ]));
  assert.deepEqual(again.to_send, []);
  assert.deepEqual(again.unchanged, ["fiches/bayes.md", "fiches/normale.md", "fiches/poisson.md"]);
});

test("plan : copie écrite par Cortex et pas rapatriée + version locale différente, sans base_hash → to_send ET to_pull ; l'envoi garde les deux versions (jamais de perte)", async () => {
  const web = note("fiche", "# Écrit depuis le téléphone");
  out(await call(alice, "write_course_file", { course: "PROB-1", path: "fiches/telephone.md", content: web }));
  const local = note("fiche", "# Autre version locale, modifiée à l'ordinateur");
  const plan = out<Plan>(await sync("PROB-1", [{ path: "fiches/telephone.md", hash: sha(local) }]));
  assert.deepEqual(plan.to_send, ["fiches/telephone.md"], "les fichiers locaux font foi : la version locale est demandée, sinon le rapatriement l'écraserait");
  assert.ok(plan.to_pull.some((p) => p.path === "fiches/telephone.md"), "et la copie de Cortex reste à rapatrier, après l'envoi");
  assert.deepEqual(plan.conflicts, [], "un plan ne tranche rien");
  // Premier envoi (to_send d'abord) : le conflit garde les deux versions.
  const sent = out<Plan & { conflicts: Array<{ path: string; kept_as: string }> }>(await sync("PROB-1", [
    { path: "fiches/telephone.md", content: local, mtime: new Date(Date.now() + 60_000).toISOString() },
  ]));
  assert.equal(sent.conflicts.length, 1, JSON.stringify(sent));
  const kept = sent.conflicts[0].kept_as;
  assert.match(kept, /^fiches\/telephone\.conflit-\d{4}-\d{2}-\d{2}\.md$/);
  const got = async (p: string) => (out<{ file: { content: string } }>(await call(alice, "get_course_file", { course: "PROB-1", path: p }))).file.content;
  assert.equal(await got("fiches/telephone.md"), local, "la plus récente (la locale) garde le chemin");
  assert.equal(await got(kept), web, "la version de Cortex est gardée à côté, rien n'est perdu");
  // Ensuite seulement, to_pull contient le .conflit à rapatrier.
  assert.ok(sent.to_pull.some((p) => p.path === kept));
});

test("plan : même version que la copie de Cortex → accusé de rapatriement (plus à rapatrier) ; rapatriée puis modifiée (base_hash) → to_send sans conflit", async () => {
  const web = note("fiche", "# Écrit depuis le web");
  out(await call(alice, "write_course_file", { course: "PROB-1", path: "fiches/web.md", content: web }));
  const edited = note("fiche", "# Écrit depuis le web\n\nRepris à l'ordinateur.");
  const based = out<Plan>(await sync("PROB-1", [{ path: "fiches/web.md", hash: sha(edited), base_hash: sha(web) }]));
  assert.deepEqual(based.to_send, ["fiches/web.md"]);
  const sent = out<Plan>(await sync("PROB-1", [{ path: "fiches/web.md", content: edited, base_hash: sha(web) }]));
  assert.deepEqual(sent.conflicts, [], "faite à partir de la copie de Cortex : pas de conflit");
  assert.deepEqual(sent.stored, ["fiches/web.md"]);

  const web2 = note("fiche", "# Écrit depuis le web (2)");
  out(await call(alice, "write_course_file", { course: "PROB-1", path: "fiches/web2.md", content: web2 }));
  const ack = out<Plan>(await sync("PROB-1", [{ path: "fiches/web2.md", hash: sha(web2) }]));
  assert.deepEqual(ack.to_send, []);
  assert.deepEqual(ack.unchanged, ["fiches/web2.md"]);
  assert.ok(!ack.to_pull.some((p) => p.path === "fiches/web2.md"), "même version qu'ici : rapatriée, elle n'est plus à rapatrier");
  assert.equal((await copies("PROB-1")).find((f) => f.path === "fiches/web2.md")?.origin, "local");
});

test("plan : un chemin refusé est rejeté sans bloquer les autres ; le hash est obligatoire ; deux fois le même chemin refusé", async () => {
  const good = note("fiche", "# Bon");
  const plan = out<Plan>(await sync("STAT-2", [
    { path: "../evil.md", hash: sha(good) },
    { path: "fiches/sans-hash.md" },
    { path: "fiches/bon.md", hash: sha(good) },
    { path: "fiches/bon.md", hash: sha(good) },
    { path: "photo.png", hash: sha(good) },
  ]));
  assert.deepEqual(plan.rejected.map((r) => [r.path, r.code]), [
    ["../evil.md", "path_invalid"], ["fiches/sans-hash.md", "hash_invalid"], ["fiches/bon.md", "path_invalid"], ["photo.png", "not_markdown"],
  ]);
  assert.deepEqual(plan.to_send, ["fiches/bon.md"]);
});

test("plan : plus d'entrées qu'un envoi (jusqu'à 500), pas de contenu à peser", async () => {
  const files = Array.from({ length: 120 }, (_, i) => ({ path: `fiches/f${i}.md`, hash: sha(`x${i}`) }));
  const plan = out<Plan>(await sync("STAT-2", files));
  assert.equal(plan.to_send?.length, 120);
  assert.equal((await sync("STAT-2", Array.from({ length: 501 }, (_, i) => ({ path: `fiches/g${i}.md`, hash: sha(`y${i}`) })))).isError, true, "au-delà de 500 : refusé");
  assert.equal(errorCode(await sync("STAT-2", Array.from({ length: 41 }, (_, i) => ({ path: `fiches/h${i}.md`, content: "x" })))), "invalid_input", "l'envoi garde sa limite de 40 fichiers");
});

test("plan mélangé à du contenu : refusé en entier, rien n'est copié", async () => {
  const a = note("fiche", "# A");
  const r = await sync("STAT-2", [{ path: "fiches/m1.md", content: a }, { path: "fiches/m2.md", hash: sha("autre") }]);
  assert.equal(r.isError, true);
  assert.equal(errorCode(r), "invalid_input");
  assert.ok(!(await copies("STAT-2")).some((f) => f.path === "fiches/m1.md"));
});

test("plan quand l'app lit le dossier : jamais de to_send hors sync_only ; l'accusé d'une copie rapatriée reste reçu", async () => {
  process.env.CORTEX_LOCAL_FOLDER = "1";
  try {
    const { inCourseOf } = await import("../lib/mcp/courses");
    const { recordLocalRead } = await import("../lib/method/local-reads");
    await inCourseOf(ALICE, "ANA-3", () => recordLocalRead(3));
    const journal = note("fiche", "# Avancement");
    const pulled = note("fiche", "# Rapatriée");
    out(await call(alice, "write_course_file", { course: "ANA-3", path: "notes/cours-s1.md", content: pulled }));
    const plan = out<Plan>(await sync("ANA-3", [
      { path: "notes/avancement.md", hash: sha(journal) },
      { path: "fiches/dehors.md", hash: sha("dehors") },
      { path: "notes/cours-s1.md", hash: sha(pulled) },
    ]));
    assert.deepEqual(plan.to_send, ["notes/avancement.md"], "seuls les fichiers de sync_only peuvent être demandés");
    assert.deepEqual(plan.rejected.map((r) => [r.path, r.code]), [["fiches/dehors.md", "local_only"]]);
    assert.deepEqual(plan.unchanged, ["notes/cours-s1.md"], "l'accusé de rapatriement passe, sans copier de contenu");
  } finally {
    delete process.env.CORTEX_LOCAL_FOLDER;
  }
});

test("ancien client (contenu partout) : même réponse qu'avant, sans to_send ni autre clé nouvelle", async () => {
  const c = note("fiche", "# Ancien");
  const first = out<Plan>(await sync("ALG-4", [{ path: "fiches/ancien.md", content: c, hash: sha(c) }]));
  assert.deepEqual(Object.keys(first).sort(), ["conflicts", "course", "data_notice", "rejected", "stored", "to_pull", "unchanged", "warnings"]);
  assert.deepEqual(first.stored, ["fiches/ancien.md"]);
  const second = out<Plan>(await sync("ALG-4", [{ path: "fiches/ancien.md", content: c }]));
  assert.deepEqual(second.unchanged, ["fiches/ancien.md"]);
  assert.equal(second.to_send, undefined);
});
