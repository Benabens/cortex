/**
 * LA MÉTHODE PAR LE MCP (phase 1 : B0-B8) — par la seule couture qui compte, l'outil MCP vu d'un
 * vrai client (jeton OAuth réel, PGlite) : start_session, la fiche étudiant, la copie des notes.
 *
 * Verrouillé : la consigne du rôle vient du playbook ; une déduction n'écrase pas ce que
 * l'étudiant a dit ; ce qui est écrit sans fichiers locaux revient dans `to_pull` jusqu'au
 * rapatriement ; un conflit garde les deux versions (`.conflit-<date>.md`) ; un chemin hors du
 * format ou un binaire est refusé sans bloquer les autres fichiers ; un compte ne voit que les siens.
 */
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";

const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "cortex-method-"));
process.env.CORTEX_DATA_DIR = DATA_DIR;
process.env.DB_DRIVER = "postgres";
process.env.DATABASE_URL = "pglite://memory";
process.env.MCP_ENABLED = "1";
process.env.AUTH_URL = "https://cortex.test";
process.env.LLM_BASE_URL = "http://127.0.0.1:9/v1";

const ISSUER = "https://cortex.test";
const MCP_URL = `${ISSUER}/mcp`;
const REDIRECT = "https://claude.ai/api/mcp/auth_callback";
const ALICE = "usr_alice_method";
const BOB = "usr_bob_method";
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

type Session = {
  instructions: string; profile_empty: boolean; next_step: string; progress: string | null; night_task: string | null; preset: string | null;
  files: Array<{ path: string; hash: string; copied_at: string; origin: string }>; to_pull: Array<{ path: string }>; courses: Array<{ course: { id: string } }>;
};
type Sync = { stored: string[]; unchanged: string[]; conflicts: Array<{ path: string; kept_as: string; winner: string }>; rejected: Array<{ path: string; code: string }>; warnings: Array<{ code: string }>; to_pull: Array<{ path: string; hash: string }> };

test("start_session sans fiche : consigne du rôle (playbook), fiche vide → onboarding ; l'onboarding donne la tâche de nuit", async () => {
  const s = out<Session>(await call(alice, "start_session", { role: "orchestrator" }));
  assert.match(s.instructions, /Never give the answer/);
  assert.equal(s.profile_empty, true);
  assert.match(s.next_step, /onboarding/);
  assert.equal(s.night_task, null);
  assert.ok(s.courses.some((c) => c.course.id));
  const o = out<Session>(await call(alice, "start_session", { role: "onboarding" }));
  assert.ok(o.night_task && o.night_task.length > 100);
  assert.equal(o.preset, null, "aucun établissement déclaré : pas de préréglage");
  assert.equal((await call(alice, "start_session", { role: "tutor" })).isError, true, "rôle inconnu refusé par le schéma");
});

test("fiche : provenance gardée, une déduction n'écrase pas ce que l'étudiant a dit, clé inconnue = refus sans rien écrire", async () => {
  out(await call(alice, "update_student_profile", { changes: [
    { key: "student.first_name", value: "Alice", provenance: "declared" },
    { key: "courses.prob-1.exam.date", value: "2027-01-20", provenance: "deduced" },
  ] }));
  const kept = out<{ changed: string[]; kept: string[] }>(await call(alice, "update_student_profile", { changes: [
    { key: "student.first_name", value: "Alicia", provenance: "deduced" },
    { key: "courses.prob-1.exam.date", value: "2027-01-22", provenance: "confirmed" },
  ] }));
  assert.deepEqual(kept.kept, ["student.first_name"]);
  assert.deepEqual(kept.changed, ["courses.prob-1.exam.date"]);
  assert.equal(errorCode(await call(alice, "update_student_profile", { changes: [
    { key: "student.work_rhythm", value: "x", provenance: "declared" },
    { key: "work.rhythm", value: "2 h par jour", provenance: "declared" },
  ] })), "invalid_input");
  const p = out<{ fields: Array<{ key: string; value: unknown; provenance: string }> }>(await call(alice, "get_student_profile"));
  assert.deepEqual(p.fields.map((f) => [f.key, f.value, f.provenance]), [
    ["courses.prob-1.exam.date", "2027-01-22", "confirmed"],
    ["student.first_name", "Alice", "declared"],
  ]);
  assert.equal(out<{ fields: unknown[] }>(await call(bob, "get_student_profile")).fields.length, 0, "la fiche d'Alice n'est pas celle de Bob");
});

test("préréglage : servi à l'onboarding quand l'établissement déclaré en est un alias", async () => {
  const dir = path.join(process.cwd(), "lib", "method", "playbook", "presets");
  const file = fs.readdirSync(dir).find((f) => f.endsWith(".md"))!;
  const alias = /^aliases:\s*([^,\n]+)/m.exec(fs.readFileSync(path.join(dir, file), "utf8"))![1].trim();
  out(await call(bob, "update_student_profile", { changes: [{ key: "student.university", value: alias.toUpperCase(), provenance: "declared" }] }));
  const o = out<Session>(await call(bob, "start_session", { role: "onboarding" }));
  assert.ok(o.preset && o.preset.length > 100);
  assert.doesNotMatch(o.preset!, /^aliases:/m);
});

test("synchro : le dernier compte rendu de l'avancement et sa ligne Next arrivent dans start_session", async () => {
  const avancement = note("avancement", "## 2026-11-28 — lecture\n**Done**: cours 9\n**Next**: série 9, ex. 3\n\n## 2026-11-30 — exercises\n**Done**: série 9\n**Next**: préparer le cours 10\n**Blockers**: none");
  const r = out<Sync>(await call(alice, "sync_course", { course: "PROB-1", files: [
    { path: "notes/avancement.md", content: avancement, mtime: "2026-11-30T20:00:00Z" },
    { path: "notes/a-revoir.md", content: note("a-revoir", "- Bayes : ×3") },
  ] }));
  assert.deepEqual(r.stored.sort(), ["notes/a-revoir.md", "notes/avancement.md"]);
  const again = out<Sync>(await call(alice, "sync_course", { course: "PROB-1", files: [{ path: "notes/avancement.md", content: avancement }] }));
  assert.deepEqual(again.unchanged, ["notes/avancement.md"], "même contenu = inchangé (rejouable)");
  const s = out<Session>(await call(alice, "start_session", { role: "lecture", course: "PROB-1" }));
  assert.match(s.progress!, /^## 2026-11-30 — exercises/);
  assert.doesNotMatch(s.progress!, /2026-11-28/);
  assert.equal(s.next_step, "préparer le cours 10");
  assert.deepEqual(s.files.map((f) => f.path), ["notes/a-revoir.md", "notes/avancement.md"]);
  assert.equal(s.to_pull.length, 0);
});

test("rattrapage : écrit sans fichiers locaux → to_pull jusqu'à ce que l'ordinateur renvoie la même version", async () => {
  const phone = note("cours", "Semaine 10 : lois conditionnelles, notes prises sur le téléphone.");
  const w = out<{ created: boolean }>(await call(alice, "write_course_file", { course: "PROB-1", path: "notes/cours-s10.md", content: phone }));
  assert.equal(w.created, true);
  const s = out<Session>(await call(alice, "start_session", { role: "exercises", course: "PROB-1" }));
  assert.deepEqual(s.to_pull.map((f) => f.path), ["notes/cours-s10.md"]);
  assert.match(s.next_step, /get_course_file/);
  const g = out<{ file: { content: string; hash: string } }>(await call(alice, "get_course_file", { course: "PROB-1", path: "notes/cours-s10.md" }));
  assert.equal(g.file.content, phone);
  assert.equal(g.file.hash, sha(phone));
  const ack = out<Sync>(await call(alice, "sync_course", { course: "PROB-1", files: [{ path: "notes/cours-s10.md", content: phone }] }));
  assert.deepEqual(ack.unchanged, ["notes/cours-s10.md"]);
  assert.equal(ack.to_pull.length, 0, "rapatrié : plus rien à ramener");
});

test("séance interrompue sans synchro de fin : la suivante voit la copie en retard, renvoie, sans faux conflit", async () => {
  const v1 = note("journal-erreurs", "- ✗ P(A|B) = P(B|A) · ✓ Bayes · règle : écrire le conditionnement", "2026-11-29");
  out(await call(alice, "sync_course", { course: "PROB-1", files: [{ path: "notes/journal-erreurs.md", content: v1, mtime: "2026-11-29T18:00:00Z" }] }));
  // Séance suivante : le fichier change sur l'ordinateur, puis la conversation s'arrête avant sync_course.
  const v2 = `${v1}- ✗ Var(X+Y) = Var X + Var Y · ✓ + 2 Cov · règle : indépendance d'abord\n`;
  // Séance d'après : start_session donne l'empreinte et la date de la copie, qui ne correspondent plus au fichier local.
  const s = out<Session & { files: Array<{ path: string; hash: string; copied_at: string }> }>(await call(alice, "start_session", { role: "exercises", course: "PROB-1" }));
  const copy = s.files.find((f) => f.path === "notes/journal-erreurs.md")!;
  assert.equal(copy.hash, sha(v1), "la copie est restée à la version de la séance d'avant");
  assert.notEqual(copy.hash, sha(v2));
  const r = out<Sync>(await call(alice, "sync_course", { course: "PROB-1", files: [{ path: "notes/journal-erreurs.md", content: v2, mtime: "2026-11-30T21:00:00Z", base_hash: copy.hash }] }));
  assert.deepEqual([r.stored, r.conflicts.length, r.to_pull.filter((f) => f.path === "notes/journal-erreurs.md").length], [["notes/journal-erreurs.md"], 0, 0]);
  const after = out<Session & { files: Array<{ path: string; hash: string }> }>(await call(alice, "start_session", { role: "exercises", course: "PROB-1" }));
  assert.equal(after.files.find((f) => f.path === "notes/journal-erreurs.md")!.hash, sha(v2), "rattrapé");
});

test("conflit : les deux versions gardées (.conflit-<date>.md) ; base_hash connu = pas de faux conflit", async () => {
  const web = note("a-revoir", "- Bayes : ×4 (écrit depuis le web)");
  out(await call(alice, "write_course_file", { course: "PROB-1", path: "notes/a-revoir.md", content: web }));
  const local = note("a-revoir", "- Bayes : ×3\n- Variance : ×1 (écrit sur l'ordinateur)");
  const c = out<Sync>(await call(alice, "sync_course", { course: "PROB-1", files: [{ path: "notes/a-revoir.md", content: local, mtime: new Date(Date.now() + 60_000).toISOString() }] }));
  assert.equal(c.conflicts.length, 1);
  assert.equal(c.conflicts[0].winner, "local");
  assert.match(c.conflicts[0].kept_as, /^notes\/a-revoir\.conflit-\d{4}-\d{2}-\d{2}\.md$/);
  const kept = out<{ file: { content: string } }>(await call(alice, "get_course_file", { course: "PROB-1", path: c.conflicts[0].kept_as }));
  assert.equal(kept.file.content, web, "la version du web n'est pas perdue");
  const cur = out<{ file: { content: string } }>(await call(alice, "get_course_file", { course: "PROB-1", path: "notes/a-revoir.md" }));
  assert.equal(cur.file.content, local);
  assert.deepEqual(c.to_pull.map((f) => f.path), [c.conflicts[0].kept_as]);

  const web2 = note("a-revoir", "- Bayes : ×5");
  out(await call(alice, "write_course_file", { course: "PROB-1", path: "notes/a-revoir.md", content: web2 }));
  const edited = `${web2}- Markov : ×1\n`;
  const ok = out<Sync>(await call(alice, "sync_course", { course: "PROB-1", files: [{ path: "notes/a-revoir.md", content: edited, base_hash: sha(web2) }] }));
  assert.deepEqual([ok.stored, ok.conflicts.length], [["notes/a-revoir.md"], 0]);
});

test("conflit où la copie est la plus récente : elle garde le chemin, la version locale part en .conflit, les deux à rapatrier", async () => {
  const phone = note("infos-cours", "Examen : 20 janvier, salle déclarée au téléphone");
  out(await call(alice, "write_course_file", { course: "PROB-1", path: "notes/infos-cours.md", content: phone }));
  const old = note("infos-cours", "Examen : date inconnue (version de l'ordinateur, plus ancienne)");
  const c = out<Sync>(await call(alice, "sync_course", { course: "PROB-1", files: [{ path: "notes/infos-cours.md", content: old, mtime: "2020-01-01T00:00:00Z" }] }));
  assert.deepEqual(c.conflicts.map((x) => x.winner), ["cortex"]);
  const keptAs = c.conflicts[0].kept_as;
  const read = async (p: string) => out<{ file: { content: string } }>(await call(alice, "get_course_file", { course: "PROB-1", path: p })).file.content;
  assert.equal(await read("notes/infos-cours.md"), phone);
  assert.equal(await read(keptAs), old, "la version de l'ordinateur n'est pas perdue");
  assert.deepEqual(c.to_pull.map((f) => f.path).filter((p) => p.startsWith("notes/infos-cours")).sort(), ["notes/infos-cours.conflit-" + keptAs.slice(-13, -3) + ".md", "notes/infos-cours.md"].sort());
});

test("refus fichier par fichier : chemin hors du dossier, PDF, binaire ; en-tête absent = copié avec un avertissement", async () => {
  const r = out<Sync>(await call(alice, "sync_course", { course: "PROB-1", files: [
    { path: "../secret.md", content: "x" },
    { path: "series/serie9.pdf", content: "%PDF-1.4" },
    { path: "fiches/bayes.md", content: "\u0000\u0001\u0002\u0003\u0004binaire" },
    { path: "/Users/alice/Cortex/PROB-1/notes/x.md", content: "x" },
    { path: "fiches/bayes-v2.md", content: "# Bayes\nsans en-tête" },
  ] }));
  assert.deepEqual(r.rejected.map((p) => p.code), ["path_invalid", "not_markdown", "binary", "path_invalid"]);
  assert.deepEqual(r.stored, ["fiches/bayes-v2.md"]);
  assert.ok(r.warnings.some((w) => w.code === "header_missing"));
  const big = "a".repeat(120 * 1024);
  assert.equal(errorCode(await call(alice, "sync_course", { course: "PROB-1", files: [
    { path: "fiches/a.md", content: big }, { path: "fiches/b.md", content: big },
  ] })), "invalid_input", "au-delà de 200 Ko par appel : découper");
});

test("isolation : le cours d'Alice est introuvable pour Bob, par chaque outil de notes", async () => {
  for (const [name, args] of [
    ["get_course_file", { course: "PROB-1" }],
    ["sync_course", { course: "PROB-1", files: [{ path: "notes/x.md", content: "x" }] }],
    ["write_course_file", { course: "PROB-1", path: "notes/x.md", content: "x" }],
    ["start_session", { role: "lecture", course: "PROB-1" }],
  ] as const) {
    assert.equal(errorCode(await call(bob, name, args)), "not_found", name);
  }
});

test("prompts MCP (B3) : les commandes de la spec, chacune démarre par start_session avec son rôle", async () => {
  const list = await alice.listPrompts();
  const names = list.prompts.map((p) => p.name).sort();
  assert.deepEqual(names, ["cours", "onboarding", "point-du-jour", "preparer-matiere", "semestre", "serie"]);
  const text = async (name: string, args: Record<string, string> = {}) =>
    (await alice.getPrompt({ name, arguments: args })).messages.map((m) => (m.content.type === "text" ? m.content.text : "")).join("\n");
  const cours = await text("cours", { course: "PROB-1" });
  assert.match(cours, /start_session with role "lecture" and course "PROB-1"/);
  assert.match(await text("serie", { course: "PROB-1", detail: "série 9" }), /role "exercises"[\s\S]*série 9/);
  assert.match(await text("point-du-jour"), /role "orchestrator"[\s\S]*three lines/);
});

test("rapatriement d'un long fichier : par tranches, rien de perdu, l'empreinte du tout concorde", async () => {
  const lines = Array.from({ length: 2500 }, (_, i) => `- ligne ${i} : ∑ 𝔼[X] = μ, ${"é".repeat(i % 7)}`);
  const long = note("cours", lines.join("\n"));
  assert.ok(long.length > 40_000, "plus long qu'un résultat d'outil");
  out(await call(alice, "write_course_file", { course: "PROB-1", path: "notes/cours-s11.md", content: long }));
  let got = "";
  let offset: number | null = 0;
  let hash = "";
  for (let i = 0; offset !== null && i < 20; i++) {
    const r: { file: { content: string; next_offset: number | null; hash: string } } = out(await call(alice, "get_course_file", { course: "PROB-1", path: "notes/cours-s11.md", offset }));
    got += r.file.content;
    hash = r.file.hash;
    offset = r.file.next_offset;
  }
  assert.equal(offset, null);
  assert.equal(got, long);
  assert.equal(sha(got), hash);
});

test("suppression du compte : la fiche part avec lui", async () => {
  const { authGet } = await import("../db/auth-store");
  const { deleteAccount } = await import("../lib/account-deletion");
  await deleteAccount(BOB);
  assert.equal(await authGet(`SELECT 1 FROM student_profiles WHERE user_id = ?`, BOB), undefined);
});
