/**
 * START_SESSION COMPACT + DOSSIER LOCAL, PREMIER CONTACT D'UNE FICHE COMPLÈTE (points 7 et 8 du retour CompArch) :
 * - la fiche connaît le dossier de l'ordinateur (`tech.local_folder`) : un cours sans copie Cortex renvoie vers
 *   ce dossier au lieu de faire créer `notes/avancement.md` ;
 * - `compact: true` : une synchro n'a besoin ni du rôle ni du texte de la méthode, seulement de l'état des fichiers ;
 * - une fiche complète (essentiel renseigné) sans le drapeau d'onboarding : plus de bloc first_contact, et le
 *   drapeau est enregistré une fois.
 *
 * Vu d'un vrai client (jeton OAuth réel, PGlite), aucun appel de modèle.
 */
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";

const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "cortex-session-compact-"));
const ENV: Record<string, string> = {
  CORTEX_DATA_DIR: DATA_DIR, DB_DRIVER: "postgres", DATABASE_URL: "pglite://memory", MCP_ENABLED: "1", AUTH_URL: "https://cortex.test",
  // Un texte libre de format déclenche sa conversion (tests/format-libre-cours) : ici le fournisseur est
  // injoignable (port 9), la conversion échoue tout de suite et le texte reste. Jamais la CLI claude.
  LLM_PROVIDER: "anthropic", LLM_API_KEY: "sk-ant-test", LLM_MAX_RETRIES: "0", LLM_BASE_URL: "http://127.0.0.1:9",
};
Object.assign(process.env, ENV);

const ISSUER = "https://cortex.test";
const MCP_URL = `${ISSUER}/mcp`;
const REDIRECT = "https://claude.ai/api/mcp/auth_callback";
const ALICE = "usr_alice_compact";
const BOB = "usr_bob_compact";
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
});

after(async () => {
  await alice?.close();
  await bob?.close();
  const { closePostgres } = await import("../db/driver-postgres");
  await closePostgres();
  for (const k of Object.keys(ENV)) delete process.env[k];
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
const out = <T>(r: ToolResult) => { assert.equal(r.isError, undefined, r.content?.[0]?.text); return r.structuredContent as T; };
const d = (key: string, value: string | number | boolean | null, provenance = "declared") => ({ key, value, provenance });
type Field = { key: string; value: unknown; provenance: string };
const fieldsOf = async (client: Client) => out<{ fields: Field[] }>(await call(client, "get_student_profile")).fields;
type Updated = { changed: string[]; kept: string[]; rejected: Array<{ key: string; reason: string }>; missing: string[] };


type Session = {
  role: string | null; instructions: string; profile_summary: string; next_step: string; course: { id: string } | null;
  files: Array<{ path: string; hash: string; origin: string }>; files_total: number; to_pull_total: number;
  courses: Array<{ course: { id: string }; files: number }>; app_reads_folder: string | null; sync_only: string[] | null; local_folder: string | null;
};
const ESSENTIALS = ["student.semester_start", "student.semester_end", "student.exam_session_start", "student.timezone", "work.weekly_availability", "work.hint_level", "tech.night_task"];

test("7a. fiche avec dossier local et aucune copie : le message cite le dossier, plus « create notes/avancement.md »", async () => {
  out(await call(alice, "update_student_profile", { changes: [d("tech.local_folder", "~/Cortex")] }));
  const id = out<{ course: { id: string } }>(await call(alice, "create_course", { name: "Architecture des ordinateurs", code: "CS-200" })).course.id;
  const s = out<Session>(await call(alice, "start_session", { role: "lecture", course: id }));
  assert.equal(s.files_total, 0);
  assert.equal(s.local_folder, "~/Cortex");
  assert.match(s.next_step, /~\/Cortex/);
  assert.doesNotMatch(s.next_step, /create notes\/avancement\.md/);
  assert.match(s.next_step, /sync_course/);
});

test("7a bis. sans dossier local connu, le message d'avant reste", async () => {
  out(await call(bob, "update_student_profile", { changes: [d("student.first_name", "Bob")] }));
  const id = out<{ course: { id: string } }>(await call(bob, "create_course", { name: "Réseaux", code: "CS-233" })).course.id;
  const s = out<Session>(await call(bob, "start_session", { role: "lecture", course: id }));
  assert.equal(s.local_folder, null);
  assert.match(s.next_step, /create notes\/avancement\.md/);
});

test("7b. mode compact sans rôle : l'état des fichiers seulement, pas la méthode", async () => {
  const id = out<{ course: { id: string } }>(await call(bob, "create_course", { name: "Probabilités", code: "MATH-232" })).course.id;
  out(await call(bob, "write_course_file", { course: id, path: "notes/avancement.md", content: "---\nmatiere: MATH-232\ntype: avancement\nmaj: 2026-12-18\n---\n\n## 2026-12-18\nfait\n\nNext: série 3\n" }));
  const r = await call(bob, "start_session", { course: id, compact: true });
  const s = out<Session>(r);
  assert.equal(s.role, null);
  assert.equal(s.instructions, "");
  assert.equal(s.profile_summary, "");
  assert.equal(s.files_total, 1);
  assert.equal(s.files[0].path, "notes/avancement.md");
  assert.ok(s.files[0].hash);
  assert.equal(s.to_pull_total, 1, "écrit sans fichier local : à rapatrier");
  assert.match(s.next_step, /get_course_file/);
  assert.ok("app_reads_folder" in s && "sync_only" in s);
  assert.doesNotMatch(r.content?.map((x) => x.text ?? "").join("\n") ?? "", /Method to follow/);

  // Sans cours : l'état de chaque cours, toujours sans méthode.
  const all = out<Session>(await call(bob, "start_session", { compact: true }));
  assert.equal(all.role, null);
  assert.ok(all.courses.some((c) => c.course.id === id && c.files === 1));
});

test("7b bis. sans rôle et sans compact : refusé comme avant (le rôle reste obligatoire)", async () => {
  const r = await call(bob, "start_session", {});
  assert.equal(r.isError, true);
});

test("8. fiche complète sans le drapeau d'onboarding : plus de first_contact, et le drapeau est enregistré", async () => {
  const CARL = "usr_carl_compact";
  const { authRun } = await import("../db/auth-store");
  await authRun(`INSERT INTO users (id, email, name) VALUES (?,?,?)`, CARL, "carl@example.com", "Carl");
  const carl = await mcp(CARL);
  try {
    // Tout l'essentiel est renseigné, mais l'assistant n'a jamais posé tech.onboarding_steps_done.
    out(await call(carl, "update_student_profile", { changes: [d("student.first_name", "Carl"), ...ESSENTIALS.map((k) => d(k, "unknown"))] }));
    process.env.MCP_CONVERSATION_IDLE_MIN = "0"; // nouvelle conversation : le prochain appel est « le premier »
    const first = await call(carl, "list_courses");
    assert.equal(first.isError, undefined);
    assert.ok(!(first.content?.map((x) => x.text ?? "").join("\n") ?? "").startsWith("[first_contact]"));
    assert.equal(first.structuredContent?.first_contact, undefined);
    const f = (await fieldsOf(carl)).find((x) => x.key === "tech.onboarding_steps_done");
    assert.equal(f?.value, true);
  } finally {
    delete process.env.MCP_CONVERSATION_IDLE_MIN;
    await carl.close();
  }
});

test("8 bis. fiche incomplète : le bloc first_contact reste et rien n'est enregistré", async () => {
  const DAN = "usr_dan_compact";
  const { authRun } = await import("../db/auth-store");
  await authRun(`INSERT INTO users (id, email, name) VALUES (?,?,?)`, DAN, "dan@example.com", "Dan");
  const dan = await mcp(DAN);
  try {
    out(await call(dan, "update_student_profile", { changes: [d("student.first_name", "Dan")] }));
    process.env.MCP_CONVERSATION_IDLE_MIN = "0";
    const first = await call(dan, "list_courses");
    assert.ok((first.content?.map((x) => x.text ?? "").join("\n") ?? "").startsWith("[first_contact]"));
    assert.equal((await fieldsOf(dan)).some((x) => x.key === "tech.onboarding_steps_done"), false);
  } finally {
    delete process.env.MCP_CONVERSATION_IDLE_MIN;
    await dan.close();
  }
});
