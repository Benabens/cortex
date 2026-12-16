/**
 * LA COLLECTE PAR LE MCP (phase 2 : B9, B12-B14) — par l'outil MCP vu d'un vrai client (jeton OAuth
 * réel, PGlite) et par la route d'export.
 *
 * Verrouillé : l'export rend toute la copie des notes au chemin du dossier matière, pour son seul
 * propriétaire ; une série recyclée est reconnue et ses nombres changés listés, une série neuve dite
 * « nouvelle » ; un calendrier d'examens remplit la fiche en « déduit » sans toucher une date dite ;
 * « ce qui tombe » arrive à rapatrier, et une version de l'étudiant n'est jamais écrasée.
 */
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { unzipSync, strFromU8 } from "fflate";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";

const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "cortex-collect-"));
process.env.CORTEX_DATA_DIR = DATA_DIR;
process.env.DB_DRIVER = "postgres";
process.env.DATABASE_URL = "pglite://memory";
process.env.MCP_ENABLED = "1";
process.env.AUTH_URL = "https://cortex.test";
process.env.LLM_BASE_URL = "http://127.0.0.1:9/v1";

const ISSUER = "https://cortex.test";
const MCP_URL = `${ISSUER}/mcp`;
const REDIRECT = "https://claude.ai/api/mcp/auth_callback";
const ALICE = "usr_alice_collect";
const BOB = "usr_bob_collect";
const ENV_KEYS = ["CORTEX_DATA_DIR", "DB_DRIVER", "DATABASE_URL", "MCP_ENABLED", "AUTH_URL", "LLM_BASE_URL"];
let alice: Client;
let bob: Client;
let COURSE_ID = "";

before(async () => {
  delete process.env.CORTEX_USER;
  const { ensureCoursesLoaded } = await import("../lib/courses");
  await ensureCoursesLoaded();
  const { authRun } = await import("../db/auth-store");
  await authRun(`INSERT INTO users (id, email, name) VALUES (?,?,?)`, ALICE, "alice@example.com", "Alice");
  await authRun(`INSERT INTO users (id, email, name) VALUES (?,?,?)`, BOB, "bob@example.com", "Bob");
  alice = await mcp(ALICE);
  bob = await mcp(BOB);
  COURSE_ID = out<{ course: { id: string } }>(await call(alice, "create_course", { name: "Probabilités", code: "PROB-1" })).course.id;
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
const note = (type: string, body: string, day = "2026-12-01") => `---\nmatiere: PROB-1\ntype: ${type}\nsemaine: -\nmaj: ${day}\n---\n\n${body}\n`;

type Sync = { stored: string[]; rejected: Array<{ path: string; code: string }> };

/** Documents du cours tels que l'ingestion les laisse (sources + texte extrait). */
async function seedSources(docs: Array<{ type: string; title: string; year: number | null; text: string }>): Promise<number[]> {
  const { inCourseOf } = await import("../lib/mcp/courses");
  const { q } = await import("../db/q");
  return inCourseOf(ALICE, "PROB-1", async () => {
    await q.ensureTable("sources");
    await q.ensureTable("items");
    const ids: number[] = [];
    for (const d of docs) {
      const sid = Number(await q.insert(`INSERT INTO sources (type, title, path, year, recency_weight) VALUES (?,?,?,?,1)`, d.type, d.title, `series/${d.title}.pdf`, d.year));
      await q.insert(`INSERT INTO items (source_id, type, title, text) VALUES (?,?,?,?)`, sid, "exercise", d.title, d.text);
      ids.push(sid);
    }
    return ids;
  });
}

test("export : une archive .zip de toute la copie, au chemin du dossier matière, pour son seul propriétaire", async () => {
  const files = [
    { path: "notes/avancement.md", content: note("avancement", "Semaine 3 faite.") },
    { path: "fiches/loi-binomiale.md", content: note("fiche", "B(n, p) : n p, n p (1 - p).") },
  ];
  assert.equal(out<Sync>(await call(alice, "sync_course", { course: "PROB-1", files })).stored.length, 2);
  const ex = out<{ download_url: string; files: number; bytes: number }>(await call(alice, "export_course", { course: "PROB-1" }));
  assert.equal(ex.files, 2);
  assert.match(ex.download_url, /^https:\/\/cortex\.test\/api\/notes\/export\?course=/);
  assert.doesNotMatch(ex.download_url, /token|key|sig=/i, "aucun secret dans le lien");

  const { GET } = await import("../app/api/notes/export/route");
  const { NextRequest } = await import("next/server");
  const res = await GET(new NextRequest(ex.download_url, { headers: { "x-cortex-user": ALICE } }));
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("content-type"), "application/zip");
  assert.match(res.headers.get("content-disposition") ?? "", /attachment; filename="cortex-notes-prob-1-\d{4}-\d{2}-\d{2}\.zip"/);
  const zip = unzipSync(new Uint8Array(await res.arrayBuffer()));
  assert.deepEqual(Object.keys(zip).sort(), ["PROB-1/fiches/loi-binomiale.md", "PROB-1/notes/avancement.md"]);
  assert.equal(strFromU8(zip["PROB-1/notes/avancement.md"]), files[0].content);

  const other = await GET(new NextRequest(ex.download_url, { headers: { "x-cortex-user": BOB } }));
  assert.equal(other.status, 404, "le cours d'un autre compte n'existe pas pour lui");
  assert.equal(errorCode(await call(bob, "export_course", { course: COURSE_ID })), "not_found");
});

test("série N / N−1 : recyclée → nombres changés listés ; neuve → nouvelle ; corrigé jamais comparé ; désignation ambiguë refusée", async () => {
  const base = [
    "Exercice 1 : loi binomiale",
    "On lance une pièce équilibrée plusieurs fois de suite.",
    "Soit X le nombre de faces obtenues au cours des lancers.",
    "Donner la loi de X et justifier chaque étape du raisonnement.",
    "Calculer l'espérance et la variance de X à partir de la loi.",
    "Exercice 2 : inégalité de Markov",
    "Majorer la probabilité que X dépasse un seuil donné.",
    "Comparer la majoration obtenue avec la valeur exacte de la probabilité.",
  ];
  // Comme à l'ingestion réelle : `year` vide, l'année n'est que dans le nom ; le corrigé de cette année
  // ressemble plus à la série que celle de l'an dernier, et une série plus récente existe.
  const thisYear = [...base, "On lance la pièce 12 fois avec p = 0.4.", "Exercice 3 : comparer avec la loi de Poisson."];
  const [old, cur, fresh, solution] = await seedSources([
    { type: "serie", title: "Serie 3 2025", year: null, text: [...base, "On lance la pièce 10 fois avec p = 0.5."].join("\n") },
    { type: "serie", title: "Serie 3 2026", year: null, text: thisYear.join("\n") },
    { type: "serie", title: "Serie 9 2026", year: null, text: "Chaînes de Markov : écrire la matrice de transition puis chercher la loi stationnaire du graphe donné.\nÉtudier la périodicité de chaque état." },
    { type: "serie", title: "Serie 3 2026 corrige", year: null, text: [...thisYear, "Réponse : E[X] = 4.8 et Var(X) = 2.88."].join("\n") },
    { type: "serie", title: "Serie 3 2027", year: null, text: thisYear.join("\n") },
  ]);
  type Cmp = { verdict: string; similarity: number; previous: { id: number } | null; differences: Array<{ kind: string; numbers: string[]; after: string | null }>; differences_total: number };
  const r = out<Cmp>(await call(alice, "compare_with_previous", { course: "PROB-1", item: String(cur) }));
  assert.equal(r.verdict, "edited");
  assert.equal(r.previous?.id, old, "la version d'une année antérieure, ni le corrigé ni la série plus récente");
  assert.ok(!JSON.stringify(r).includes("2.88"), "rien du corrigé ne sort");
  assert.ok(r.differences.some((d) => d.kind === "changed" && d.numbers.includes("10 → 12") && d.numbers.includes("0.5 → 0.4")), JSON.stringify(r.differences));
  assert.ok(r.differences.some((d) => d.kind === "added" && /Poisson/.test(d.after ?? "")));

  const n = out<Cmp>(await call(alice, "compare_with_previous", { course: "PROB-1", item: "serie 9" }));
  assert.deepEqual([n.verdict, n.previous], ["new", null]);
  assert.equal(errorCode(await call(alice, "compare_with_previous", { course: "PROB-1", item: "Serie" })), "conflict", "plusieurs documents : demander le numéro");
  assert.equal(errorCode(await call(alice, "compare_with_previous", { course: "PROB-1", item: "Serie 42" })), "not_found");
  assert.equal(errorCode(await call(alice, "compare_with_previous", { course: "PROB-1", item: String(fresh), previous: String(fresh) })), "invalid_input");
  for (const args of [{ item: String(solution) }, { item: String(cur), previous: String(solution) }]) {
    const e = await call(alice, "compare_with_previous", { course: "PROB-1", ...args });
    assert.equal(errorCode(e), "invalid_input", "un corrigé n'est jamais comparé");
    assert.doesNotMatch(e.content?.[0]?.text ?? "", /2\.88/);
  }
});

test("calendrier d'examens : dates déduites, cours Cortex relié, une date dite n'est pas remplacée", async () => {
  out(await call(alice, "update_student_profile", { changes: [
    { key: "courses.analyse.name", value: "Analyse III", provenance: "declared" },
    { key: "courses.analyse.exam.date", value: "2027-01-25", provenance: "declared" },
  ] }));
  const ics = [
    "BEGIN:VCALENDAR", "VERSION:2.0",
    "BEGIN:VEVENT", "SUMMARY:Examen écrit PROB-1", "LOCATION:Salle B 101", "DTSTART;TZID=Europe/Paris:20270122T091500", "DTEND;TZID=Europe/Paris:20270122T121500", "END:VEVENT",
    "BEGIN:VEVENT", "SUMMARY:Examen Analyse III", "DTSTART:20270128T130000Z", "DURATION:PT2H", "END:VEVENT",
    "BEGIN:VEVENT", "SUMMARY:Cours magistral PROB-1", "DTSTART:20270110T080000Z", "END:VEVENT",
    "BEGIN:VEVENT", "SUMMARY:Examen Chimie organique", "DTSTART:20270201T080000Z", "END:VEVENT",
    "END:VCALENDAR",
  ].join("\r\n");
  type Imp = { events_read: number; matched: Array<{ course: string; date: string }>; unmatched: Array<{ summary: string; reason: string }>; changed: string[]; kept: string[] };
  const r = out<Imp>(await call(alice, "import_exam_calendar", { ics, timezone: "Europe/Paris" }));
  assert.equal(r.events_read, 4);
  assert.deepEqual(r.matched.map((m) => [m.course, m.date]).sort(), [["analyse", "2027-01-28"], ["prob-1", "2027-01-22"]]);
  assert.deepEqual(r.unmatched.map((u) => [u.summary, u.reason]), [["Examen Chimie organique", "no_course"]], "le cours magistral n'est pas un examen");
  assert.ok(r.kept.includes("courses.analyse.exam.date"), "date dite par l'étudiant gardée");

  type Field = { key: string; value: unknown; provenance: string };
  const fields = out<{ fields: Field[] }>(await call(alice, "get_student_profile")).fields;
  const f = (k: string) => fields.find((x) => x.key === k);
  assert.deepEqual([f("courses.analyse.exam.date")?.value, f("courses.analyse.exam.date")?.provenance], ["2027-01-25", "declared"]);
  assert.deepEqual([f("courses.prob-1.exam.date")?.value, f("courses.prob-1.exam.date")?.provenance], ["2027-01-22", "deduced"]);
  assert.equal(f("courses.prob-1.exam.time")?.value, "09:15 (Europe/Paris)");
  assert.equal(f("courses.prob-1.exam.room")?.value, "Salle B 101");
  assert.equal(f("courses.prob-1.exam.duration_min")?.value, 180);
  assert.equal(f("courses.prob-1.cortex_course")?.value, COURSE_ID, "relié au cours Cortex par son id (16/12)");
  assert.equal(f("courses.analyse.exam.duration_min")?.value, 120);

  const again = out<Imp>(await call(alice, "import_exam_calendar", { ics, timezone: "Europe/Paris" }));
  assert.deepEqual(again.changed, [], "rejouable");
});

test("ce qui tombe : écrit par Cortex à la préparation, à rapatrier ; la version de l'étudiant n'est jamais écrasée", async () => {
  out(await call(alice, "set_exam_format", { course: "PROB-1", kind: "exercises", question_count: 5, duration_min: 180, language: "fr" }));
  out(await call(alice, "update_student_profile", { changes: [{ key: "courses.prob-1.exam.penalty", value: "-0,5 par réponse fausse", provenance: "declared" }] }));
  await seedSources([{ type: "final", title: "Final 2025", year: 2025, text: "Exercice 1. Loi binomiale." }]);
  const { inCourseOf } = await import("../lib/mcp/courses");
  const { writeWhatComesUp } = await import("../lib/method/what-comes-up");
  const first = await inCourseOf(ALICE, "PROB-1", (c) => writeWhatComesUp(c.id, "2026-12-01"));
  assert.equal(first, "notes/ce-qui-tombe.md");
  type Pull = { to_pull: Array<{ path: string }> };
  assert.ok(out<Pull>(await call(alice, "start_session", { role: "lecture", course: "PROB-1" })).to_pull.some((p) => p.path === "notes/ce-qui-tombe.md"));
  const got = out<{ file: { content: string } }>(await call(alice, "get_course_file", { course: "PROB-1", path: "notes/ce-qui-tombe.md" })).file.content;
  assert.match(got, /^---\nmatiere: PROB-1\ntype: ce-qui-tombe\nsemaine: -\nmaj: 2026-12-01\ngenere_par: cortex\nempreinte: [0-9a-f]{16}\n---/);
  assert.match(got, /# Ce qui tombe/);
  assert.match(got, /exercices · 5 questions ou exercices · 180 min/);
  assert.match(got, /- Pénalité : -0,5 par réponse fausse/, "le barème dit par l'étudiant");
  assert.match(got, /- Final 2025 \(2025\)/);
  assert.equal(await inCourseOf(ALICE, "PROB-1", (c) => writeWhatComesUp(c.id, "2026-12-02")), null, "rien de neuf : pas de nouvelle version à rapatrier");

  // Rapatriée telle quelle puis renvoyée : encore celle de Cortex, qu'une nouvelle analyse remplace.
  out(await call(alice, "sync_course", { course: "PROB-1", files: [{ path: "notes/ce-qui-tombe.md", content: got }] }));
  out(await call(alice, "set_exam_format", { course: "PROB-1", kind: "exercises", question_count: 6, duration_min: 180, language: "fr" }));
  assert.equal(await inCourseOf(ALICE, "PROB-1", (c) => writeWhatComesUp(c.id, "2026-12-03")), "notes/ce-qui-tombe.md");

  // Retouchée par l'étudiant en gardant l'en-tête de Cortex : jamais remplacée, l'analyse va à côté.
  const pulled = out<{ file: { content: string } }>(await call(alice, "get_course_file", { course: "PROB-1", path: "notes/ce-qui-tombe.md" })).file.content;
  const mine = pulled.replace("# Ce qui tombe", "# Ce qui tombe\n\nMa note : le prof aime les variances.");
  out(await call(alice, "sync_course", { course: "PROB-1", files: [{ path: "notes/ce-qui-tombe.md", content: mine }] }));
  out(await call(alice, "set_exam_format", { course: "PROB-1", kind: "exercises", question_count: 7, duration_min: 180, language: "fr" }));
  assert.equal(await inCourseOf(ALICE, "PROB-1", (c) => writeWhatComesUp(c.id, "2026-12-04")), "notes/ce-qui-tombe-cortex.md");
  assert.equal(out<{ file: { content: string } }>(await call(alice, "get_course_file", { course: "PROB-1", path: "notes/ce-qui-tombe.md" })).file.content, mine);
});

test("D9 : comparer et importer un calendrier font partie de Pro ; l'export reste à tous", async () => {
  process.env.BILLING_ENABLED = "1";
  try {
    assert.equal(errorCode(await call(bob, "compare_with_previous", { item: "1" })), "plan_required");
    assert.equal(errorCode(await call(bob, "import_exam_calendar", { ics: "BEGIN:VCALENDAR\r\nEND:VCALENDAR" })), "plan_required");
    assert.notEqual(errorCode(await call(bob, "export_course", {})), "plan_required");
  } finally {
    delete process.env.BILLING_ENABLED;
  }
});
