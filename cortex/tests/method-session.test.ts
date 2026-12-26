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
  app_reads_folder: string | null;
  instructions: string; profile_empty: boolean; next_step: string; progress: string | null; night_task: string | null; preset: string | null;
  files: Array<{ path: string; hash: string; copied_at: string; origin: string }>; to_pull: Array<{ path: string }>; courses: Array<{ course: { id: string }; app_reads_folder: string | null }>;
};
type Sync = { stored: string[]; unchanged: string[]; conflicts: Array<{ path: string; kept_as: string; winner: string }>; rejected: Array<{ path: string; code: string }>; warnings: Array<{ path: string; code: string; message: string }>; to_pull: Array<{ path: string; hash: string }> };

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

test("start_session dit quand l'app lit le dossier de l'ordinateur : l'assistant ne recopie plus les notes pour l'affichage", async () => {
  process.env.CORTEX_LOCAL_FOLDER = "1";
  try {
    const before = out<Session>(await call(alice, "start_session", { role: "exercises", course: "PROB-1" }));
    assert.equal(before.app_reads_folder, null);
    const { inCourseOf } = await import("../lib/mcp/courses");
    const { recordLocalRead, LOCAL_READ_FRESH_MS } = await import("../lib/method/local-reads");
    await inCourseOf(ALICE, "PROB-1", () => recordLocalRead(7));
    const s = out<Session>(await call(alice, "start_session", { role: "exercises", course: "PROB-1" }));
    assert.match(s.app_reads_folder ?? "", /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);
    assert.match(s.instructions, /app_reads_folder/, "le playbook dit quoi faire de ce champ");
    const all = out<Session>(await call(alice, "start_session", { role: "orchestrator" }));
    assert.equal(all.app_reads_folder, null, "sans cours : rien d'global, un cours jamais lu garde sa synchro");
    const prob = all.courses.find((c) => c.app_reads_folder);
    assert.equal(prob?.app_reads_folder, s.app_reads_folder, "la date est donnée cours par cours");
    assert.equal(all.courses.filter((c) => c.app_reads_folder).length, 1);
    const other = out<Session>(await call(bob, "start_session", { role: "orchestrator" }));
    assert.ok(other.courses.every((c) => c.app_reads_folder === null), "un autre compte ne la voit pas");
    // Une lecture ancienne ne coupe plus la synchro (l'étudiant travaille peut-être sur iPad depuis).
    const old = new Date(Date.now() - LOCAL_READ_FRESH_MS - 60_000).toISOString().slice(0, 19).replace("T", " ");
    await inCourseOf(ALICE, "PROB-1", async () => { const { q } = await import("../db/q"); await q.run(`UPDATE notes_local_reads SET at = ?`, old); });
    assert.equal(out<Session>(await call(alice, "start_session", { role: "exercises", course: "PROB-1" })).app_reads_folder, null);
    // Drapeau coupé : jamais de date (le playbook garde la synchro), et rien n'est créé en base.
    await inCourseOf(ALICE, "PROB-1", () => recordLocalRead(3));
    delete process.env.CORTEX_LOCAL_FOLDER;
    assert.equal(out<Session>(await call(alice, "start_session", { role: "exercises", course: "PROB-1" })).app_reads_folder, null);
  } finally {
    delete process.env.CORTEX_LOCAL_FOLDER;
  }
});

test("fiche : provenance gardée, une déduction n'écrase pas ce que l'étudiant a dit, clé inconnue = rejetée seule, le reste écrit", async () => {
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
  // Retour d'un agent du 16/12 : plus de tout-ou-rien, la clé inconnue revient seule dans `rejected`.
  const partial = out<{ changed: string[]; rejected: Array<{ key: string }> }>(await call(alice, "update_student_profile", { changes: [
    { key: "student.work_rhythm", value: "x", provenance: "declared" },
    { key: "work.rhythm", value: "2 h par jour", provenance: "declared" },
  ] }));
  assert.deepEqual(partial.rejected.map((r) => r.key), ["student.work_rhythm"]);
  assert.deepEqual(partial.changed, ["work.rhythm"]);
  const p = out<{ fields: Array<{ key: string; value: unknown; provenance: string }> }>(await call(alice, "get_student_profile"));
  // Source unique (16/12) : la date est sur le cours PROB-1 (même nom) ; la fiche garde le lien vers lui, par son id.
  assert.deepEqual(p.fields.map((f) => [f.key, f.value, f.provenance]), [
    ["courses.prob-1.cortex_course", "probabilites", "deduced"],
    ["courses.prob-1.exam.date", "2027-01-22", "confirmed"],
    ["student.first_name", "Alice", "declared"],
    ["work.rhythm", "2 h par jour", "declared"],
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

test("synchro légère : quand l'app lit le dossier, avancement.md et journal-erreurs.md partent chez Cortex, une note de cours reste sur le disque", async () => {
  assert.equal((await call(alice, "create_course", { name: "Statistique", code: "STAT-2" })).isError, undefined);
  const avancement = note("avancement", "## 2026-12-16 — exercises\n**Done**: série 3\n**Next**: série 4").replace("PROB-1", "STAT-2");
  const journal = note("journal-erreurs", "- ✗ E[XY] = E[X]E[Y] · ✓ seulement si indépendants · règle : vérifier l'indépendance").replace("PROB-1", "STAT-2");
  const cours = note("cours", "Semaine 12 : tests d'hypothèses.").replace("PROB-1", "STAT-2");
  process.env.CORTEX_LOCAL_FOLDER = "1";
  try {
    const { inCourseOf } = await import("../lib/mcp/courses");
    const { recordLocalRead } = await import("../lib/method/local-reads");
    const plain = out<Session & { sync_only: string[] | null }>(await call(alice, "start_session", { role: "exercises", course: "STAT-2" }));
    assert.equal(plain.sync_only, null, "sans lecture du dossier : toutes les notes changées partent, comme avant");
    await inCourseOf(ALICE, "STAT-2", () => recordLocalRead(3));
    const s = out<Session & { sync_only: string[] | null }>(await call(alice, "start_session", { role: "exercises", course: "STAT-2" }));
    assert.deepEqual(s.sync_only, ["notes/avancement.md", "notes/journal-erreurs.md", "notes/a-revoir.md"]);
    assert.match(s.instructions, /sync_only/, "le playbook dit quoi en faire");
    const all = out<{ sync_only: string[] | null; courses: Array<{ course: { id: string }; sync_only: string[] | null }> }>(await call(alice, "start_session", { role: "orchestrator" }));
    const stat = await inCourseOf(ALICE, "STAT-2", async (c) => c.id);
    assert.deepEqual(all.courses.find((c) => c.course.id === stat)?.sync_only, ["notes/avancement.md", "notes/journal-erreurs.md", "notes/a-revoir.md"], "dit cours par cours");
    assert.equal(all.sync_only, null, "sans cours : rien de global");

    const r = out<Sync>(await call(alice, "sync_course", { course: "STAT-2", files: [
      { path: "notes/avancement.md", content: avancement },
      { path: "notes/journal-erreurs.md", content: journal },
      { path: "notes/cours-s12.md", content: cours },
    ] }));
    assert.deepEqual(r.stored.sort(), ["notes/avancement.md", "notes/journal-erreurs.md"]);
    assert.deepEqual(r.rejected.map((p) => [p.path, p.code]), [["notes/cours-s12.md", "local_only"]]);
    const after = out<Session>(await call(alice, "start_session", { role: "exercises", course: "STAT-2" }));
    assert.deepEqual(after.files.map((f) => f.path).sort(), ["notes/avancement.md", "notes/journal-erreurs.md"], "la note de cours n'est pas chez Cortex");
    assert.match(after.progress ?? "", /\*\*Next\*\*: série 4/, "l'avancement suit toujours");
  } finally {
    delete process.env.CORTEX_LOCAL_FOLDER;
  }
});

test("synchro légère : une note écrite sans fichiers locaux, rapatriée, sort de to_pull sans que sa version locale reparte", async () => {
  assert.equal((await call(alice, "create_course", { name: "Analyse", code: "ANA-3" })).isError, undefined);
  const phone = note("cours", "Semaine 13 : séries entières, notes prises sur le téléphone.").replace("PROB-1", "ANA-3");
  out(await call(alice, "write_course_file", { course: "ANA-3", path: "notes/cours-s13.md", content: phone }));
  out(await call(alice, "write_course_file", { course: "ANA-3", path: "notes/cours-s14.md", content: note("cours", "- rayon : ×1").replace("PROB-1", "ANA-3") }));
  process.env.CORTEX_LOCAL_FOLDER = "1";
  try {
    const { inCourseOf } = await import("../lib/mcp/courses");
    const { recordLocalRead } = await import("../lib/method/local-reads");
    await inCourseOf(ALICE, "ANA-3", () => recordLocalRead(2));
    const s = out<Session>(await call(alice, "start_session", { role: "lecture", course: "ANA-3" }));
    assert.deepEqual(s.to_pull.map((f) => f.path).sort(), ["notes/cours-s13.md", "notes/cours-s14.md"]);
    const copy = s.files.find((f) => f.path === "notes/cours-s14.md")!;
    const edited = `${note("cours", "- rayon : ×2").replace("PROB-1", "ANA-3")}`;
    const ack = out<Sync>(await call(alice, "sync_course", { course: "ANA-3", files: [
      { path: "notes/cours-s13.md", content: phone },
      { path: "notes/cours-s14.md", content: edited, base_hash: copy.hash },
    ] }));
    assert.deepEqual(ack.unchanged.sort(), ["notes/cours-s13.md", "notes/cours-s14.md"], "accusés reçus, rien de recopié");
    assert.equal(ack.to_pull.length, 0, "plus rien à rapatrier");
    const g = out<{ file: { content: string } }>(await call(alice, "get_course_file", { course: "ANA-3", path: "notes/cours-s14.md" }));
    assert.doesNotMatch(g.file.content, /×2/, "la version retouchée en local n'est pas partie");
    const later = out<Sync>(await call(alice, "sync_course", { course: "ANA-3", files: [{ path: "notes/cours-s14.md", content: `${edited}- Abel : ×1\n` }] }));
    assert.deepEqual(later.rejected.map((p) => p.code), ["local_only"], "rapatriée, elle redevient une note locale comme les autres");
    assert.equal(later.rejected[0]?.path, "notes/cours-s14.md");
  } finally {
    delete process.env.CORTEX_LOCAL_FOLDER;
  }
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
  assert.deepEqual(s.files.map((f) => f.path).sort(), ["notes/a-revoir.md", "notes/avancement.md"]);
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

test("refus fichier par fichier : chemin hors du dossier, PDF, binaire ; un en-tête absent ou invalide ne refuse plus (valeur déduite, avertissement si invalide)", async () => {
  const r = out<Sync & { rejected: Array<{ message: string }> }>(await call(alice, "sync_course", { course: "PROB-1", files: [
    { path: "../secret.md", content: "x" },
    { path: "series/serie9.pdf", content: "%PDF-1.4" },
    { path: "fiches/bayes.md", content: "\u0000\u0001\u0002\u0003\u0004binaire" },
    { path: "/Users/alice/Cortex/PROB-1/notes/x.md", content: "x" },
    { path: "fiches/bayes-v2.md", content: "# Bayes\nsans en-tête" },
    { path: "fiches/bayes-v3.md", content: "---\nmatiere: PROB-1\ntype: fiche\nsemaine: la troisième\nmaj: 2026-12-01\n---\n\n# Bayes\n" },
    { path: "notes/ce-qui-tombe.md", content: note("fiche", "- Bayes à chaque examen") },
  ] }));
  assert.deepEqual(r.rejected.map((p) => p.code), ["path_invalid", "not_markdown", "binary", "path_invalid"]);
  assert.deepEqual(r.stored, ["fiches/bayes-v2.md", "fiches/bayes-v3.md", "notes/ce-qui-tombe.md"], "en-tête absent ou invalide : copié, type du dossier");
  assert.deepEqual(r.warnings.map((w) => [w.path, w.code]), [["fiches/bayes-v3.md", "header_invalid"], ["notes/ce-qui-tombe.md", "header_invalid"]]);
  assert.match(r.warnings[0].message, /semaine/);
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

test("fiche ↔ cours : l'identifiant choisi à l'onboarding est relié au cours Cortex par cortex_course", async () => {
  out(await call(alice, "update_student_profile", { changes: [
    { key: "courses.proba.name", value: "Probabilités et statistique", provenance: "declared" },
    { key: "courses.proba.cortex_course", value: "PROB-1", provenance: "declared" },
    { key: "courses.analyse.name", value: "Analyse", provenance: "declared" },
  ] }));
  const s = out<{ profile_summary: string }>(await call(alice, "start_session", { role: "lecture", course: "PROB-1" }));
  assert.match(s.profile_summary, /^courses\.proba\.name: Probabilités et statistique$/m, "relié par cortex_course");
  assert.match(s.profile_summary, /^courses\.prob-1\.exam\.date: /m, "relié par le même nom que le code");
  assert.doesNotMatch(s.profile_summary, /courses\.analyse\./, "un autre cours n'y est pas");
});

test("listes bornées : la liste des notes vient par pages, start_session ne donne que les plus récentes", async () => {
  out(await call(alice, "create_course", { name: "Pagination", code: "PAG-1" }));
  for (let b = 0; b < 4; b++) {
    const files = Array.from({ length: 35 }, (_, i) => ({ path: `fiches/f-${b * 35 + i}.md`, content: note("fiche", `fiche ${b * 35 + i}`) }));
    assert.equal(out<Sync>(await call(alice, "sync_course", { course: "PAG-1", files })).stored.length, 35);
  }
  type List = { files: Array<{ path: string }>; files_total: number; files_next_offset: number | null };
  const p1 = out<List>(await call(alice, "get_course_file", { course: "PAG-1" }));
  assert.deepEqual([p1.files.length, p1.files_total, p1.files_next_offset], [120, 140, 120]);
  const p2 = out<List>(await call(alice, "get_course_file", { course: "PAG-1", offset: p1.files_next_offset }));
  assert.deepEqual([p2.files.length, p2.files_total, p2.files_next_offset], [20, 140, null]);
  assert.equal(new Set([...p1.files, ...p2.files].map((f) => f.path)).size, 140, "chaque note une fois");
  const s = out<{ files: unknown[]; files_total: number }>(await call(alice, "start_session", { role: "lecture", course: "PAG-1" }));
  assert.deepEqual([s.files.length, s.files_total], [60, 140]);
});

test("méthode du rôle donnée une seule fois dans le texte : en clair avant les données, pas recopiée dans le bloc de données", async () => {
  const r = await call(alice, "start_session", { role: "orchestrator" });
  const s = out<Session>(r);
  const text = r.content?.[0]?.text ?? "";
  const firstLine = s.instructions.split("\n").find((l) => l.trim().length > 20)!;
  assert.equal(text.split(firstLine).length, 2, "la méthode n'apparaît qu'une fois dans le texte");
  const data = JSON.parse(text.slice(text.indexOf("<cortex_data>") + "<cortex_data>".length, text.lastIndexOf("</cortex_data>"))) as { instructions: string };
  assert.match(data.instructions, /above/, "le bloc de données renvoie au texte au-dessus");
  assert.ok(s.instructions.length > 1000, "structuredContent garde la méthode entière");
});

test("D9 : avec la facturation, la méthode est réservée à Pro ; lire sa fiche et ses notes reste permis ; METHOD_FOR_ALL l'ouvre", async () => {
  process.env.BILLING_ENABLED = "1";
  try {
    const gated: Array<[string, Record<string, unknown>]> = [
      ["start_session", { role: "lecture", course: "PROB-1" }],
      ["sync_course", { course: "PROB-1", files: [{ path: "fiches/d9.md", content: note("fiche", "x") }] }],
      ["write_course_file", { course: "PROB-1", path: "fiches/d9.md", content: note("fiche", "x") }],
      ["update_student_profile", { changes: [{ key: "work.notes", value: "x", provenance: "declared" }] }],
    ];
    for (const [name, args] of gated) {
      const r = await call(alice, name, args);
      assert.equal(errorCode(r), "plan_required", name);
      // Message utile (ce qui est Pro, ce que fait le gratuit) avec un seul lien : la page du compte, jamais un paiement.
      const msg = r.content?.[0]?.text ?? "";
      assert.match(msg, /On the free plan/);
      assert.deepEqual(msg.match(/https?:\/\/\S+/g)?.map((u) => u.replace(/["”.]+$/, "")), [`${ISSUER}/compte`], "seul lien : la page du compte");
      assert.doesNotMatch(msg, /buy|purchase|upgrade|checkout|compte#/i, "aucun appel à l'achat vers l'assistant");
    }
    assert.ok(out<{ fields: unknown[] }>(await call(alice, "get_student_profile")).fields.length > 0, "sa fiche reste lisible");
    assert.ok(out<{ files_total: number }>(await call(alice, "get_course_file", { course: "PROB-1" })).files_total > 0, "ses notes restent lisibles");
    const { grantSubscriptionMonth } = await import("../lib/billing/credits");
    await grantSubscriptionMonth({ userId: ALICE, customerId: "cus_alice_m", subscriptionId: "sub_alice_m", plan: "pro_monthly", periodStart: "2026-11-01 00:00:00", periodEnd: "2099-01-01 00:00:00" });
    out(await call(alice, "start_session", { role: "lecture", course: "PROB-1" }));
    assert.equal(errorCode(await call(bob, "start_session", { role: "orchestrator" })), "plan_required");
    process.env.METHOD_FOR_ALL = "1";
    out(await call(bob, "start_session", { role: "orchestrator" }));
  } finally {
    delete process.env.BILLING_ENABLED;
    delete process.env.METHOD_FOR_ALL;
  }
});

test("suppression du compte : la fiche part avec lui", async () => {
  const { authGet } = await import("../db/auth-store");
  const { deleteAccount } = await import("../lib/account-deletion");
  await deleteAccount(BOB);
  assert.equal(await authGet(`SELECT 1 FROM student_profiles WHERE user_id = ?`, BOB), undefined);
});

test("sync_course : un journal d'erreurs non vide dont Cortex ne lit aucune règle est copié avec un avertissement et la ligne modèle", async () => {
  const { ERROR_LOG_LINE } = await import("../lib/method/error-log");
  const unreadable = note("journal-erreurs", "# Journal\n- ✗ L = 0 · ✓ L = 6 · recopier toute la récurrence\n");
  const r = out<Omit<Sync, "warnings"> & { warnings: Array<{ path: string; code: string; message: string }> }>(await call(alice, "sync_course", { course: "PROB-1", files: [{ path: "notes/journal-erreurs.md", content: unreadable }] }));
  assert.deepEqual(r.stored, ["notes/journal-erreurs.md"], "copié quand même : le fichier local reste la source de vérité");
  const w = r.warnings.find((x) => x.code === "error_log_unreadable");
  assert.ok(w, "avertissement attendu");
  assert.ok(w.message.includes(ERROR_LOG_LINE), "avec la ligne modèle exacte");
  const readable = note("journal-erreurs", `# Journal\n${ERROR_LOG_LINE}\n`);
  const ok = out<Sync>(await call(alice, "sync_course", { course: "PROB-1", files: [{ path: "notes/journal-erreurs.md", content: readable }] }));
  assert.ok(!ok.warnings.some((x) => x.code === "error_log_unreadable"));
  const empty = out<Sync>(await call(alice, "sync_course", { course: "PROB-1", files: [{ path: "notes/journal-erreurs.md", content: note("journal-erreurs", "# Journal d'erreurs\n\n(vide pour l'instant)") }] }));
  assert.ok(!empty.warnings.some((x) => x.code === "error_log_unreadable"), "un journal encore vide ne déclenche rien");
});

test("sync_course tolérant (chantier sync-format) : sous-dossier libre, README.md de annales/ typé readme, fichier sans en-tête (type, matière, maj déduits)", async () => {
  const r = out<Sync & { rejected: unknown[] }>(await call(alice, "sync_course", { course: "PROB-1", files: [
    { path: "entrainement-asm/README.md", content: "# Entraînement assembleur\n" },
    { path: "entrainement-asm/exo1.md", content: "# Exo 1\n", mtime: "2026-11-20T09:00:00Z" },
    { path: "annales/README.md", content: note("readme", "# Annales") },
    { path: "series/README.md", content: note("readme", "# Séries") },
    { path: "notes/cours-s05.md", content: "# Semaine 5\n", mtime: "2026-12-02T08:00:00Z" },
  ] }));
  assert.deepEqual(r.rejected, []);
  assert.deepEqual(r.warnings, [], "aucun avertissement : ni « type attendu annale », ni en-tête absent");
  assert.equal(r.stored.length, 5);
  const view = out<{ files: Array<{ path: string; type: string; semaine: number | null; maj: string }> }>(await call(alice, "get_course_file", { course: "PROB-1" }));
  const byPath = new Map(view.files.map((f) => [f.path, f]));
  assert.deepEqual(
    ["entrainement-asm/README.md", "entrainement-asm/exo1.md", "annales/README.md", "series/README.md", "notes/cours-s05.md"].map((p) => byPath.get(p)?.type),
    ["readme", "autre", "readme", "readme", "cours"],
  );
  assert.equal(byPath.get("entrainement-asm/exo1.md")?.maj, "2026-11-20", "maj = date de modification envoyée");
  assert.equal(byPath.get("notes/cours-s05.md")?.maj, "2026-12-02");
  assert.equal(byPath.get("notes/cours-s05.md")?.semaine, null);
});

test("en-tête : « semaine » absent, vide ou « - » est accepté (pas de semaine) ; le premier sync ne refuse plus les notes (test d'installation du 14/12)", async () => {
  const head = (semaine: string | null) => `---\nmatiere: PROB-1\ntype: avancement\n${semaine === null ? "" : `semaine: ${semaine}\n`}maj: 2026-12-01\n---\n\n# Avancement\n`;
  for (const [i, semaine] of [null, "", "-", "7"].entries()) {
    const r = out<Sync & { rejected: unknown[] }>(await call(alice, "sync_course", { course: "PROB-1", files: [{ path: `notes/sem-${i}.md`, content: head(semaine) }] }));
    assert.deepEqual(r.rejected, [], `semaine ${JSON.stringify(semaine)}`);
    assert.deepEqual(r.stored, [`notes/sem-${i}.md`]);
  }
  const { checkNote } = await import("../lib/method/note-format");
  const sem = (c: string) => { const r = checkNote("notes/x.md", c); return "header" in r ? r.header.semaine : r.problem.code; };
  assert.deepEqual([null, "", "-", "7"].map((v) => sem(head(v))), [null, null, null, 7]);
});

test("fin d'installation : tech.onboarding_steps_done n'est posé que quand plus rien d'essentiel ne manque ; sinon update_student_profile rend ce qui manque (test d'installation du 14/12, rejeu du 15/12)", async () => {
  type Upd = { changed: string[]; kept: string[]; missing: string[] };
  type Fiche = { fields: Array<{ key: string; value: unknown }> };
  const stepsDone = async () => out<Fiche>(await call(alice, "get_student_profile", {})).fields.find((f) => f.key === "tech.onboarding_steps_done")?.value;
  const before = out<Upd>(await call(alice, "update_student_profile", { changes: [
    { key: "courses.ana-1.name", value: "Analyse I", provenance: "declared" },
    { key: "courses.ana-1.credits", value: 6, provenance: "declared" },
    { key: "courses.phy-1.name", value: "Physique", provenance: "declared" },
    { key: "courses.phy-1.status", value: "audit", provenance: "declared" },
    { key: "courses.old-1.name", value: "Ancien cours", provenance: "declared" },
    { key: "courses.old-1.status", value: "dropped", provenance: "declared" },
    { key: "student.semester_start", value: "2026-09-08", provenance: "declared" },
    { key: "work.hint_level", value: "light", provenance: "declared" },
  ] }));
  assert.deepEqual(before.missing, [], "rien à signaler tant que l'installation n'est pas déclarée finie");
  const done = await call(alice, "update_student_profile", { changes: [
    { key: "work.figures", value: "oui", provenance: "declared" },
    { key: "tech.onboarding_steps_done", value: true, provenance: "declared" },
  ] });
  const r = out<Upd>(done);
  for (const k of ["student.semester_end", "work.weekly_availability", "tech.night_task", "courses.ana-1.exam.date", "courses.ana-1.exam.weight", "courses.ana-1.cortex_course"]) {
    assert.ok(r.missing.includes(k), `${k} manque : ${r.missing.join(", ")}`);
  }
  for (const k of ["student.semester_start", "work.hint_level", "courses.ana-1.credits"]) assert.ok(!r.missing.includes(k), `${k} est rempli`);
  assert.ok(!r.missing.some((k) => k.startsWith("courses.phy-1.exam.") || k === "courses.phy-1.credits"), "suivi sans examen : ni examen ni crédits");
  assert.ok(!r.missing.some((k) => k.startsWith("courses.old-1.")), "cours abandonné : rien à demander");
  assert.deepEqual(r.changed, ["work.figures"], "le reste de l'appel est écrit");
  assert.ok(r.kept.includes("tech.onboarding_steps_done"), "l'installation n'est pas marquée finie");
  assert.equal(await stepsDone(), undefined, "le premier contact et l'état « en cours » restent actifs");
  assert.match(done.content?.[0]?.text ?? "", /not finished[\s\S]*student\.semester_end[\s\S]*Do not tell the student[\s\S]*"unknown"/i);

  // Ce que l'étudiant ne sait pas se note « unknown » : l'installation peut alors finir.
  // Un cours sans cours Cortex (pas encore créé) : « unknown » aussi ; une valeur qui ne désigne aucun cours est rejetée (16/12).
  const fill = r.missing.map((key) => ({ key, value: key.endsWith(".exam.weight") || key.endsWith(".cortex_course") || key === "student.timezone" ? "unknown" : "2027-01-18", provenance: "declared" }));
  const finished = out<Upd>(await call(alice, "update_student_profile", { changes: [...fill, { key: "tech.onboarding_steps_done", value: true, provenance: "declared" }] }));
  assert.deepEqual(finished.missing, []);
  assert.ok(finished.changed.includes("tech.onboarding_steps_done"));
  assert.equal(await stepsDone(), true);
});

test("jour de l'étudiant : 23 h 30 UTC le 14/12 est déjà le 15/12 à Zurich ; le fuseau de la fiche s'il est valide, sinon celui de l'app (test d'installation du 14/12)", async (t) => {
  const { today } = await import("../lib/method/note-format");
  const { studentToday } = await import("../lib/method/profile");
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-12-14T23:30:00Z") });
  try {
    assert.equal(today(), "2026-12-15", "fuseau de l'app, plus l'UTC");
    assert.equal(today("America/New_York"), "2026-12-14");
    assert.equal(today("Pas/UnFuseau"), "2026-12-15");
    type Fiche = Parameters<typeof studentToday>[0];
    const fiche = (tz?: string): Fiche => ({ fields: tz ? { "student.timezone": { value: tz, provenance: "declared", at: "2026-12-01" } } : {}, updated_at: null });
    assert.equal(studentToday(fiche("Asia/Tokyo")), "2026-12-15");
    assert.equal(studentToday(fiche("America/Los_Angeles")), "2026-12-14");
    assert.equal(studentToday(fiche()), "2026-12-15");
    // Écritures datées hors d'un outil (jobs : correction, série, ce-qui-tombe) : jour de l'utilisateur courant.
    const { currentStudentToday, patchProfile } = await import("../lib/method/profile");
    const { runWithUser } = await import("../db/context");
    await patchProfile(ALICE, [{ key: "student.timezone", value: "America/Los_Angeles", provenance: "declared" }]);
    assert.equal(await runWithUser(ALICE, () => currentStudentToday()), "2026-12-14");
    assert.equal(await runWithUser("personne-sans-fiche", () => currentStudentToday()), "2026-12-15");
  } finally {
    t.mock.timers.reset();
  }
});

test("« Ensuite » (étiquette française des notes) donne la suite de la séance, comme « Next » et « Suite »", async () => {
  const { nextOf } = await import("../lib/method/session");
  const entry = (label: string) => `## 2026-12-15 — séance\n**Fait** : série 1, ex. 1-2\n**${label}** : série 1, ex. 3\n**Blocages** : aucun`;
  for (const label of ["Ensuite", "Next", "Suite", "Prochaine étape"]) assert.equal(nextOf(entry(label)), "série 1, ex. 3", label);
  assert.equal(nextOf("- Ensuite : réviser les suites"), "réviser les suites");
});

