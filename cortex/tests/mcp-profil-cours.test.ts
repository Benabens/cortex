/**
 * FICHE ↔ COURS PAR LES OUTILS MCP — retours d'un agent qui a utilisé Cortex sur un vrai compte (16/12) :
 * - update_student_profile applique ce qui est valide et rend les champs rejetés (plus de tout-ou-rien), dit les
 *   statuts permis d'un cours (enrolled, audit, dropped, completed) et la limite de 40 changements ; un cours
 *   terminé porte sa note finale et sort du plan.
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

const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "cortex-profil-cours-"));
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
const ALICE = "usr_alice_profil";
const BOB = "usr_bob_profil";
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

test("update_student_profile : ce qui est valide est appliqué, chaque champ rejeté revient avec sa raison", async () => {
  const r = out<Updated>(await call(alice, "update_student_profile", { changes: [
    d("student.first_name", "Alice"),
    d("student.work_rhythm", "2 h par jour"),
    d("courses.algo.status", "graduated"),
    d("work.rhythm", "2 h par jour"),
  ] }));
  assert.deepEqual(r.changed.sort(), ["student.first_name", "work.rhythm"]);
  assert.deepEqual(r.rejected.map((x) => x.key), ["student.work_rhythm", "courses.algo.status"]);
  assert.match(r.rejected[0].reason, /unknown field/);
  assert.match(r.rejected[1].reason, /enrolled, audit, dropped or completed/);
  const keys = (await fieldsOf(alice)).map((f) => f.key);
  assert.ok(keys.includes("student.first_name") && keys.includes("work.rhythm"));
  assert.ok(!keys.includes("courses.algo.status"), "un champ rejeté n'est pas écrit");
});

test("update_student_profile : la description et le schéma disent les statuts permis, la note finale et la limite de 40 changements", async () => {
  const { tools } = await alice.listTools();
  const tool = tools.find((t) => t.name === "update_student_profile")!;
  assert.match(tool.description!, /enrolled \| audit \| dropped \| completed/);
  assert.match(tool.description!, /final_grade/);
  assert.match(tool.description!, /40 changes/);
  const schema = JSON.stringify(tool.inputSchema);
  assert.match(schema, /enrolled \| audit \| dropped \| completed/, "les valeurs permises sont aussi dans le schéma");
});

test("cours terminé : statut completed avec sa note finale ; il sort du point du semestre et n'a plus rien d'essentiel à remplir", async () => {
  const r = out<Updated>(await call(bob, "update_student_profile", { changes: [
    d("courses.histoire.name", "Histoire des sciences"),
    d("courses.histoire.status", "completed"),
    d("courses.histoire.final_grade", "5.5"),
    d("courses.histoire.exam.date", "2026-06-20"),
    d("courses.physique.name", "Physique"),
    d("courses.physique.exam.date", "2027-01-30"),
  ] }));
  assert.deepEqual(r.rejected, []);
  const fields = await fieldsOf(bob);
  assert.equal(fields.find((f) => f.key === "courses.histoire.final_grade")?.value, "5.5");
  const o = out<{ courses: Array<{ course: { profile_id: string | null } }> }>(await call(bob, "get_semester_overview", { day: "2026-12-16" }));
  assert.deepEqual(o.courses.map((c) => c.course.profile_id), ["physique"], "un cours terminé n'est plus dans le plan");

  const { missingAfterOnboarding, getProfile } = await import("../lib/method/profile");
  const missing = missingAfterOnboarding(await getProfile(BOB));
  assert.ok(!missing.some((k) => k.startsWith("courses.histoire.")), `rien d'essentiel n'est réclamé à un cours terminé : ${missing.join(", ")}`);
  assert.ok(missing.includes("courses.physique.credits"), "un cours suivi, oui");
});

const errorCode = (r: ToolResult) => (r._meta?.["com.cortexexam/error"] as { code?: string } | undefined)?.code;
type Listed = { courses: Array<{ id: string; code: string; name: string; exam_date: string | null; archived: boolean }> };
type UpdatedCourse = {
  status: string; course: { id: string; label: string }; name: string; code: string | null;
  exam_date: string | null; exam_format: { kind: string | null; summary: string }; archived: boolean;
};

test("update_course : renomme, change le code, la date et le format d'examen, gratuitement et sans confirmation", async () => {
  const created = out<{ course: { id: string } }>(await call(alice, "create_course", { name: "Analyse 3", code: "MATH-203" }));
  const id = created.course.id;
  const r = out<UpdatedCourse>(await call(alice, "update_course", {
    course: "MATH-203", name: "Analyse III", code: "MATH 203", exam_date: "2027-01-22",
    exam_format: { kind: "exercises", question_count: 4, duration_min: 180, language: "fr" },
  }));
  assert.equal(r.status, "updated");
  assert.equal(r.course.id, id, "l'id ne bouge jamais");
  assert.deepEqual([r.name, r.code, r.exam_date, r.exam_format.kind, r.archived], ["Analyse III", "MATH 203", "2027-01-22", "exercises", false]);
  const listed = out<Listed>(await call(alice, "list_courses")).courses.find((c) => c.id === id)!;
  assert.deepEqual([listed.name, listed.code, listed.exam_date], ["Analyse III", "MATH 203", "2027-01-22"]);

  // null efface la date et le format ; ce qui n'est pas donné ne bouge pas.
  const cleared = out<UpdatedCourse>(await call(alice, "update_course", { course: id, exam_date: null, exam_format: null }));
  assert.deepEqual([cleared.name, cleared.exam_date, cleared.exam_format.kind], ["Analyse III", null, null]);

  const { tools } = await alice.listTools();
  const tool = tools.find((t) => t.name === "update_course")!;
  assert.match(tool.description!, /Free/);
  assert.equal(tool.annotations?.readOnlyHint, false);
});

test("update_course : seul le propriétaire modifie son cours ; un code déjà pris, une date mal formée ou rien à changer sont refusés", async () => {
  out(await call(alice, "create_course", { name: "Probabilités", code: "MATH-232" }));
  const other = await call(bob, "update_course", { course: "MATH-232", name: "Volé" });
  assert.equal(other.isError, true);
  assert.equal(errorCode(other), "not_found", "le cours d'un autre compte n'existe pas pour Bob");
  const taken = await call(alice, "update_course", { course: "MATH-232", code: "MATH 203" });
  assert.equal(errorCode(taken), "conflict");
  assert.match(taken.content?.[0]?.text ?? "", /Analyse III/);
  const badDate = await call(alice, "update_course", { course: "MATH-232", exam_date: "22/01/2027" });
  assert.equal(badDate.isError, true, "refusée par le schéma, avant tout changement");
  assert.match(badDate.content?.[0]?.text ?? "", /exam_date/);
  assert.equal(errorCode(await call(alice, "update_course", { course: "MATH-232" })), "invalid_input");
  const still = out<Listed>(await call(alice, "list_courses")).courses.find((c) => c.code === "MATH-232")!;
  assert.equal(still.name, "Probabilités", "rien n'a bougé");
});

test("update_course : archiver retire le cours de list_courses et du point du semestre ; désarchiver le rend", async () => {
  const id = out<{ course: { id: string } }>(await call(bob, "create_course", { name: "Chimie générale", code: "CH-110", exam_date: "2027-01-25" })).course.id;
  out(await call(bob, "update_student_profile", { changes: [d("courses.chimie.cortex_course", id), d("courses.chimie.credits", 4)] }));
  const inOverview = async () => out<{ courses: Array<{ course: { cortex_id: string | null; profile_id: string | null } }> }>(
    await call(bob, "get_semester_overview", { day: "2026-12-16" })).courses.some((c) => c.course.cortex_id === id || c.course.profile_id === "chimie");
  assert.equal(await inOverview(), true);

  assert.equal(out<UpdatedCourse>(await call(bob, "update_course", { course: "CH-110", archived: true })).archived, true);
  assert.ok(!out<Listed>(await call(bob, "list_courses")).courses.some((c) => c.id === id), "archivé : absent de la liste");
  const all = out<Listed>(await call(bob, "list_courses", { include_archived: true })).courses.find((c) => c.id === id);
  assert.equal(all?.archived, true, "include_archived le montre, marqué archivé");
  assert.equal(await inOverview(), false, "ni le cours ni sa ligne de fiche ne restent dans le plan");

  // Toujours joignable par son code : on le désarchive.
  assert.equal(out<UpdatedCourse>(await call(bob, "update_course", { course: "CH-110", archived: false })).archived, false);
  assert.ok(out<Listed>(await call(bob, "list_courses")).courses.some((c) => c.id === id));
  assert.equal(await inOverview(), true);
});

test("start_session sans cours : un cours archivé n'est ni listé ni proposé au choix (réponse de Ben du 16/12)", async () => {
  const kept = out<{ course: { id: string } }>(await call(bob, "create_course", { name: "Thermodynamique", code: "PHYS-105" })).course.id;
  const id = out<{ course: { id: string } }>(await call(bob, "create_course", { name: "Optique", code: "PHYS-210" })).course.id;
  out(await call(bob, "update_course", { course: id, archived: true }));
  type Session = { courses: Array<{ course: { id: string } }>; next_step: string };
  const s = out<Session>(await call(bob, "start_session", { role: "lecture" }));
  assert.ok(s.courses.some((c) => c.course.id === kept));
  assert.ok(!s.courses.some((c) => c.course.id === id), "l'archivé n'est pas dans la liste des cours");
  assert.match(s.next_step, /PHYS-105/);
  assert.doesNotMatch(s.next_step, /PHYS-210/, "ni dans les cours à choisir");
  out(await call(bob, "update_course", { course: id, archived: false }));
  assert.match(out<Session>(await call(bob, "start_session", { role: "lecture" })).next_step, /PHYS-210/);
});

test("outil sans « course » : le cours actif est choisi seul, un archivé n'est ni choisi ni proposé, mais reste joignable par son id ou son code", async () => {
  const GUS = "usr_gus_archives";
  const { authRun } = await import("../db/auth-store");
  await authRun(`INSERT INTO users (id, email, name) VALUES (?,?,?)`, GUS, "gus.archives@example.com", "Gus");
  const gus = await mcp(GUS);
  try {
    const kept = out<{ course: { id: string } }>(await call(gus, "create_course", { name: "Mécanique des fluides", code: "ME-201" })).course.id;
    const gone = out<{ course: { id: string } }>(await call(gus, "create_course", { name: "Mécanique quantique", code: "PHYS-311" })).course.id;
    out(await call(gus, "update_course", { course: gone, archived: true }));
    type Weak = { course: { id: string } };
    assert.equal(out<Weak>(await call(gus, "get_weak_points")).course.id, kept, "seul cours actif : choisi sans « course »");
    assert.equal(out<Weak>(await call(gus, "get_weak_points", { course: "mécanique" })).course.id, kept, "un morceau du nom ne bute pas sur l'archivé");
    assert.equal(out<Weak>(await call(gus, "get_weak_points", { course: "PHYS-311" })).course.id, gone, "l'archivé reste joignable par son code");
    assert.equal(out<Weak>(await call(gus, "get_weak_points", { course: gone })).course.id, gone, "et par son id");
    const missing = await call(gus, "get_weak_points", { course: "chimie" });
    assert.equal(missing.isError, true);
    assert.doesNotMatch(missing.content?.[0]?.text ?? "", /PHYS-311/, "l'archivé n'est pas proposé");
  } finally {
    await gus.close();
  }
});

const fieldValue = async (client: Client, key: string) => (await fieldsOf(client)).find((f) => f.key === key);
const listedCourse = async (client: Client, id: string) => out<Listed>(await call(client, "list_courses", { include_archived: true })).courses.find((c) => c.id === id)!;

test("source unique : la date et le format écrits dans la fiche d'un cours lié vont sur le cours, et la fiche les relit depuis le cours", async () => {
  const id = out<{ course: { id: string } }>(await call(alice, "create_course", { name: "Topologie", code: "MATH-310" })).course.id;
  const r = out<Updated>(await call(alice, "update_student_profile", { changes: [
    d("courses.topo.cortex_course", "MATH 310"),
    d("courses.topo.exam.date", "2027-01-28"),
    d("courses.topo.exam.format", "écrit, 3 h, 4 exercices, sans documents"),
  ] }));
  assert.deepEqual(r.rejected, []);
  assert.equal((await fieldValue(alice, "courses.topo.cortex_course"))?.value, id, "le code est résolu : la fiche garde l'id du cours");
  assert.equal((await listedCourse(alice, id)).exam_date, "2027-01-28", "la date est sur le cours");

  // Changée sur le cours (app, update_course) : la fiche la relit, aucune copie à tenir à jour.
  out(await call(alice, "update_course", { course: id, exam_date: "2027-02-02" }));
  assert.equal((await fieldValue(alice, "courses.topo.exam.date"))?.value, "2027-02-02");
  assert.equal((await fieldValue(alice, "courses.topo.exam.format"))?.value, "écrit, 3 h, 4 exercices, sans documents");
  // Le format structuré changé sur le cours remplace la description libre : la fiche ne montre plus l'ancien texte.
  out(await call(alice, "update_course", { course: id, exam_format: { kind: "qcm", question_count: 30, duration_min: 90 } }));
  assert.equal((await fieldValue(alice, "courses.topo.exam.format"))?.value, "multiple choice, 30 questions, 90 min");

  // Une déduction ne remplace pas une date dite : elle reste dans kept, le cours ne bouge pas.
  const deduced = out<Updated>(await call(alice, "update_student_profile", { changes: [d("courses.topo.exam.date", "2027-03-01", "deduced")] }));
  assert.deepEqual(deduced.kept, ["courses.topo.exam.date"]);
  assert.equal((await listedCourse(alice, id)).exam_date, "2027-02-02");

  // Un cours qui n'existe pas dans le compte : rejeté avec la marche à suivre ; une date illisible pour un cours lié aussi.
  const bad = out<Updated>(await call(alice, "update_student_profile", { changes: [
    d("courses.inconnu.cortex_course", "XYZ-999"), d("courses.topo.exam.date", "fin janvier"),
  ] }));
  assert.deepEqual(bad.rejected.map((x) => x.key), ["courses.inconnu.cortex_course", "courses.topo.exam.date"]);
  assert.match(bad.rejected[0].reason, /list_courses/);
  assert.match(bad.rejected[1].reason, /YYYY-MM-DD/);

  // Le point du semestre lit la date du cours, même sans aucune ligne de fiche pour lui.
  const solo = out<{ course: { id: string } }>(await call(alice, "create_course", { name: "Géométrie", code: "MATH-320", exam_date: "2027-01-19" })).course.id;
  const o = out<{ courses: Array<{ course: { cortex_id: string | null }; exam: { date: string | null } }> }>(await call(alice, "get_semester_overview", { day: "2026-12-16" }));
  assert.equal(o.courses.find((c) => c.course.cortex_id === solo)?.exam.date, "2027-01-19");
  assert.equal(o.courses.find((c) => c.course.cortex_id === id)?.exam.date, "2027-02-02");
});

test("source unique : migration — une date ou un format gardé dans la fiche passe sur le cours qui n'en a pas ; sinon le cours l'emporte", async () => {
  const DAVE = "usr_dave_profil";
  const { authRun } = await import("../db/auth-store");
  await authRun(`INSERT INTO users (id, email, name) VALUES (?,?,?)`, DAVE, "dave@example.com", "Dave");
  const dave = await mcp(DAVE);
  try {
    const geo = out<{ course: { id: string } }>(await call(dave, "create_course", { name: "Géologie", code: "GEO-1" })).course.id;
    const bio = out<{ course: { id: string } }>(await call(dave, "create_course", { name: "Biologie", code: "BIO-1", exam_date: "2027-01-12" })).course.id;
    const chi = out<{ course: { id: string } }>(await call(dave, "create_course", { name: "Chimie", code: "CHI-1" })).course.id;
    const eco = out<{ course: { id: string } }>(await call(dave, "create_course", { name: "Économie", code: "ECO-1", exam_format: { kind: "qcm", question_count: 30, duration_min: 90 } })).course.id;
    // La fiche d'avant le 16/12 : date et format en texte dans la fiche, lien par le code.
    const at = "2026-12-01 10:00:00";
    const f = (value: string) => ({ value, provenance: "declared", at });
    await authRun(`INSERT INTO student_profiles (user_id, data, updated_at) VALUES (?,?,?)`, DAVE, JSON.stringify({
      "courses.geo.cortex_course": f("GEO-1"), "courses.geo.exam.date": f("2027-01-15"), "courses.geo.exam.format": f("QCM, 2 h"),
      "courses.bio.cortex_course": f(bio), "courses.bio.exam.date": f("2027-01-10"),
      "courses.chi.cortex_course": f("CHI-1"), "courses.chi.exam.date": f("fin janvier"),
      "courses.eco.cortex_course": f(eco), "courses.eco.exam.format": f("oral, 20 min"),
    }), at);

    assert.equal((await fieldValue(dave, "courses.geo.exam.date"))?.value, "2027-01-15");
    assert.equal((await listedCourse(dave, geo)).exam_date, "2027-01-15", "migrée sur le cours qui n'en avait pas");
    assert.equal((await fieldValue(dave, "courses.geo.exam.format"))?.value, "QCM, 2 h");
    assert.equal((await fieldValue(dave, "courses.bio.exam.date"))?.value, "2027-01-12", "le cours avait déjà sa date : il l'emporte");
    assert.equal((await listedCourse(dave, bio)).exam_date, "2027-01-12");
    // Une ancienne date en texte libre ne peut pas aller sur le cours : elle reste lisible dans la fiche, rien ne se perd.
    assert.equal((await fieldValue(dave, "courses.chi.exam.date"))?.value, "fin janvier");
    assert.equal((await listedCourse(dave, chi)).exam_date, null);
    // Le cours a un format déclaré : il l'emporte sur l'ancien texte de la fiche, qui n'est plus montré.
    assert.equal((await fieldValue(dave, "courses.eco.exam.format"))?.value, "multiple choice, 30 questions, 90 min");
    // Et un nouveau texte libre ne le contredit pas : rejeté, avec l'outil qui change le format.
    const r = out<Updated>(await call(dave, "update_student_profile", { changes: [d("courses.eco.exam.format", "écrit, 5 exercices")] }));
    assert.deepEqual(r.rejected.map((x) => x.key), ["courses.eco.exam.format"]);
    assert.match(r.rejected[0].reason, /update_course|set_exam_format/);
    assert.equal((await fieldValue(dave, "courses.eco.exam.format"))?.value, "multiple choice, 30 questions, 90 min");

    // Une fois migrée, la date ne vit plus que sur le cours : la changer là suffit.
    out(await call(dave, "update_course", { course: geo, exam_date: "2027-01-16" }));
    assert.equal((await fieldValue(dave, "courses.geo.exam.date"))?.value, "2027-01-16");
  } finally {
    await dave.close();
  }
});

test("source unique : un appel sans clé courses.* relit quand même le cours (la fin d'installation ne réclame pas une date que le cours a)", async () => {
  const EVE = "usr_eve_profil";
  const { authRun } = await import("../db/auth-store");
  await authRun(`INSERT INTO users (id, email, name) VALUES (?,?,?)`, EVE, "eve@example.com", "Eve");
  const eve = await mcp(EVE);
  try {
    const id = out<{ course: { id: string } }>(await call(eve, "create_course", { name: "Statique", code: "MEC-1" })).course.id;
    out(await call(eve, "update_student_profile", { changes: [
      d("courses.mec.cortex_course", id), d("courses.mec.credits", 4), d("courses.mec.exam.weight", "100 %"), d("courses.mec.exam.date", "2027-01-26"),
    ] }));
    type Done = { missing: string[] };
    const r = out<Done>(await call(eve, "update_student_profile", { changes: [d("student.semester_start", "2026-09-14"), d("tech.onboarding_steps_done", true)] }));
    assert.ok(!r.missing.includes("courses.mec.exam.date"), `la date est sur le cours : ${r.missing.join(", ")}`);
  } finally {
    await eve.close();
  }
});

test("lien fiche → cours : une seule règle partout ; un ancien lien par le code est réécrit en id", async () => {
  const FAY = "usr_fay_profil";
  const { authRun } = await import("../db/auth-store");
  await authRun(`INSERT INTO users (id, email, name) VALUES (?,?,?)`, FAY, "fay@example.com", "Fay");
  const fay = await mcp(FAY);
  try {
    const id = out<{ course: { id: string } }>(await call(fay, "create_course", { name: "Analyse IV", code: "MATH-203" })).course.id;
    const at = "2026-12-01 10:00:00";
    // Lien d'avant le 16/12, par le code écrit sans tiret : le point du semestre doit le reconnaître comme la fiche.
    await authRun(`INSERT INTO student_profiles (user_id, data, updated_at) VALUES (?,?,?)`, FAY, JSON.stringify({
      "courses.ana.cortex_course": { value: "MATH203", provenance: "declared", at }, "courses.ana.credits": { value: 5, provenance: "declared", at },
    }), at);
    type Row = { course: { cortex_id: string | null; profile_id: string | null } };
    const o = out<{ courses: Row[] }>(await call(fay, "get_semester_overview", { day: "2026-12-16" }));
    assert.deepEqual(o.courses.map((c) => [c.course.cortex_id, c.course.profile_id]), [[id, "ana"]], "un seul cours, relié à sa fiche");
    assert.equal((await fieldValue(fay, "courses.ana.cortex_course"))?.value, id, "rangé en id");
  } finally {
    await fay.close();
  }
});
