/**
 * SÉRIES DÉJÀ FAITES AVANT CORTEX (chantier series-faites, 23/12/2026) — par les outils MCP vus d'un vrai client
 * (jeton OAuth réel, PGlite), sans modèle.
 *
 * Constat : un étudiant arrivé en cours de semestre avec ses 14 séries finies voyait « 0 série travaillée sur 14,
 * 42 h » et « série 1 exercice 1 » comme action du jour : sheetsProgress ne connaissait que les tentatives et les
 * sauts, et record_attempt exige un verdict par exercice. Verrouillé :
 * - mark_sheets_done déclare en UN appel des séries entières (ou des exercices précis) déjà faites : elles comptent
 *   comme finies (total, heures, prochaine série, prochaine annale), sans verdict ni score : la maîtrise ne bouge pas ;
 * - undo: true remet la série à faire ;
 * - une annale n'est pas une série : la déclaration est refusée, et rien n'est écrit (même pour les autres séries
 *   du même appel) ;
 * - get_study_plan distingue une notion VUE dans une série déclarée (« seen », jamais mesurée) d'une notion jamais vue ;
 * - le corrigé d'un exercice déclaré se demande sans tentative, et ne le compte pas comme raté.
 * La survie à la ré-ingestion est verrouillée dans tests/helpers/stable-ids-scenario.ts (SQLite + vrai Postgres).
 */
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";

const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "cortex-series-faites-"));
const ENV: Record<string, string> = {
  CORTEX_DATA_DIR: DATA_DIR, DB_DRIVER: "postgres", DATABASE_URL: "pglite://memory", MCP_ENABLED: "1", AUTH_URL: "https://cortex.test",
  LLM_BASE_URL: "http://127.0.0.1:9/v1", MAX_GLOBAL_ASSIST_JOBS: "0", MAX_GLOBAL_JOBS: "0",
};
Object.assign(process.env, ENV);

const ISSUER = "https://cortex.test";
const MCP_URL = `${ISSUER}/mcp`;
const REDIRECT = "https://claude.ai/api/mcp/auth_callback";
const ALICE = "usr_alice_series_faites";
const REF = "ANA-203";
let alice: Client;
const SERIES: number[] = [];
let FINAL = 0;

/** Série i : deux exercices ; la dernière parle de l'équation de la chaleur. */
const sheetText = (i: number) => i === 14
  ? "Exercice 1 : Résoudre l'équation de la chaleur sur un segment.\nExercice 2 : Séparer les variables de l'équation des ondes."
  : `Exercice 1 : Calculer la série de Fourier numéro ${i}.\nExercice 2 : Étudier la convergence de la série numéro ${i}.`;
const SOLUTION_1 = "Solution 1 : on développe en série de Fourier et on trouve le coefficient trois demis.\nSolution 2 : convergence normale par le critère de Weierstrass.";

before(async () => {
  delete process.env.CORTEX_USER;
  const { ensureCoursesLoaded } = await import("../lib/courses");
  await ensureCoursesLoaded();
  const { authRun } = await import("../db/auth-store");
  await authRun(`INSERT INTO users (id, email, name) VALUES (?,?,?)`, ALICE, "alice-series@example.com", "Alice");
  alice = await mcp(ALICE);
  out(await call("create_course", { name: "Analyse III", code: REF }));
  out(await call("update_course", { course: REF, exam_date: "2027-01-28" }));
  const { inCourseOf } = await import("../lib/mcp/courses");
  const { q } = await import("../db/q");
  await inCourseOf(ALICE, REF, async () => {
    await q.ensureTable("sources");
    await q.ensureTable("items");
    const add = async (type: string, title: string, file: string, text: string, year: number | null = null) => {
      const id = Number(await q.insert(`INSERT INTO sources (type, title, path, year, recency_weight) VALUES (?,?,?,?,1)`, type, title, file, year));
      await q.insert(`INSERT INTO items (source_id, type, title, text) VALUES (?,?,?,?)`, id, "page", title, text);
      return id;
    };
    for (let i = 1; i <= 14; i++) SERIES.push(await add("serie", `serie-${String(i).padStart(2, "0")}`, `series/serie-${String(i).padStart(2, "0")}.pdf`, sheetText(i)));
    await add("serie", "serie-01-corrige", "series/serie-01-corrige.pdf", SOLUTION_1);
    FINAL = await add("final", `${REF} final 2025`, `annales/final-2025.pdf`, "Exercice 1 : question d'examen.\nExercice 2 : autre question.", 2025);
    // Le programme : une notion des séries (la chaleur, série 14), une jamais vue nulle part, une déjà mesurée.
    const { ensureProgramSchema } = await import("../lib/program");
    await ensureProgramSchema();
    for (const [label, w] of [["Équation de la chaleur", 30], ["Transformée de Laplace", 20], ["Séries de Fourier", 50]] as const) {
      await q.run(`INSERT INTO topics (label, exam_weight, exam_count, source) VALUES (?,?,?,?)`, label, w, 1, "final");
    }
    const fourier = await q.get<{ id: number }>(`SELECT id FROM topics WHERE label = ?`, "Séries de Fourier");
    await q.run(`INSERT INTO mastery (topic_id, score, attempts, last_score, due_at) VALUES (?,?,?,?,?)`, fourier!.id, 6, 2, 6, "2099-01-01T00:00:00Z");
  });
});

after(async () => {
  await alice?.close();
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
const call = async (name: string, args: Record<string, unknown> = {}) => (await alice.callTool({ name, arguments: args })) as ToolResult;
const errorCode = (r: ToolResult) => (r._meta?.["com.cortexexam/error"] as { code?: string } | undefined)?.code;
const out = <T>(r: ToolResult) => { assert.equal(r.isError, undefined, r.content?.[0]?.text); return r.structuredContent as T; };

type Overview = { courses: Array<{ course: { code: string | null }; hours_needed: number | null; sheets: { total: number; worked: number; declared_done: number; next_sheet: { id: number; title: string; next_exercise: number } | null; next_past_exam?: { id: number } | null; past_exams?: Array<{ id: number }> } | null }>; today: string[] };
const overview = async () => {
  const o = out<Overview>(await call("get_semester_overview", { day: "2026-12-23" }));
  return { o, c: o.courses.find((x) => x.course.code === REF)! };
};
type Topic = { label: string; status: string; mastery: number | null };
type Plan = { stats: { practised: number; mastered: number; coverage_pct: number; mastery_pct: number }; topics: Topic[] };
const plan = async () => out<Plan>(await call("get_study_plan", { course: REF }));
const topic = (p: Plan, label: string) => p.topics.find((t) => t.label === label)!;
const ALL = Array.from({ length: 14 }, (_, i) => `serie-${String(i + 1).padStart(2, "0")}`);

test("une annale n'est pas une série : la déclaration est refusée, et rien n'est écrit", async () => {
  const r = await call("mark_sheets_done", { course: REF, sheets: ["serie-01", `${REF} final 2025`] });
  assert.equal(errorCode(r), "invalid_input", r.content?.[0]?.text);
  assert.match(r.content?.[0]?.text ?? "", /past exam/i);
  const { c } = await overview();
  assert.equal(c.sheets?.declared_done, 0, "serie-01 n'a pas été déclarée non plus");
  assert.equal(c.sheets?.next_sheet?.id, SERIES[0]);
});

test("14 séries déclarées faites en un appel : 0 h restante, aucune série proposée, la prochaine annale ; maîtrise inchangée", async () => {
  const before = await plan();
  const { c: start } = await overview();
  assert.equal(start.hours_needed, 42);
  assert.equal(start.sheets?.worked, 0);

  const r = out<{ undone: boolean; sheets: Array<{ sheet: { id: number }; exercises: number[] | null }>; progress: { total: number; done: number; declared: number; next_sheet: unknown } }>(
    await call("mark_sheets_done", { course: REF, sheets: ALL }),
  );
  assert.equal(r.undone, false);
  assert.deepEqual(r.sheets.map((s) => s.sheet.id), SERIES);
  assert.ok(r.sheets.every((s) => s.exercises === null), "séries entières");
  assert.deepEqual({ total: r.progress.total, done: r.progress.done, declared: r.progress.declared, next: r.progress.next_sheet }, { total: 14, done: 14, declared: 14, next: null });

  const { o, c } = await overview();
  assert.equal(c.hours_needed, 0);
  assert.equal(c.sheets?.total, 14);
  assert.equal(c.sheets?.declared_done, 14);
  assert.equal(c.sheets?.worked, 14, "une série faite avant Cortex est une série travaillée");
  assert.equal(c.sheets?.next_sheet, null);
  assert.deepEqual(c.sheets?.past_exams?.map((e) => e.id), [FINAL], "toutes les séries faites : le plan passe aux annales");
  assert.equal(c.sheets?.next_past_exam, null, "aucun ordre choisi : Cortex n'en souffle pas à l'assistant");
  assert.doesNotMatch(o.today.join("\n"), /serie-01/);

  // Rejouable : déclarer deux fois ne change rien.
  out(await call("mark_sheets_done", { course: REF, sheets: ["serie-02"] }));
  assert.equal((await overview()).c.sheets?.declared_done, 14);

  const after = await plan();
  assert.deepEqual(after.stats, before.stats, "aucune preuve : couverture et maîtrise ne bougent pas");
  assert.equal(topic(after, "Séries de Fourier").mastery, 6);
  assert.equal(topic(after, "Équation de la chaleur").mastery, null);
  assert.equal(topic(after, "Équation de la chaleur").status, "seen", "vue dans la série 14 déclarée, jamais mesurée");
  assert.equal(topic(after, "Transformée de Laplace").status, "never", "dans aucune série : jamais vue");
  assert.equal(topic(before, "Équation de la chaleur").status, "never");
});

test("le corrigé d'un exercice déclaré se demande sans tentative et ne le compte pas comme raté", async () => {
  const shown = out<{ solution: string }>(await call("reveal_solution", { course: REF, sheet: "serie-01", exercise: 1 }));
  assert.match(shown.solution, /trois demis/);
  const { o } = await overview();
  const c = o.courses.find((x) => x.course.code === REF)!;
  assert.equal((c.sheets as unknown as { missed_exercises: number }).missed_exercises, 0);
  // Un exercice d'une série non déclarée exige toujours une tentative.
  out(await call("mark_sheets_done", { course: REF, sheets: ["serie-03"], undo: true }));
  assert.equal(errorCode(await call("reveal_solution", { course: REF, sheet: "serie-03", exercise: 1 })), "conflict");
});

test("annuler une déclaration remet la série à faire ; des exercices précis se déclarent aussi", async () => {
  // serie-03 a été annulée au test précédent.
  let { c } = await overview();
  assert.equal(c.sheets?.next_sheet?.id, SERIES[2]);
  assert.equal(c.hours_needed, 3);
  assert.equal(c.sheets?.declared_done, 13);
  assert.equal(c.sheets?.next_past_exam ?? null, null, "une série reste à faire : pas encore d'annale");

  const r = out<{ sheets: Array<{ exercises: number[] | null }> }>(await call("mark_sheets_done", { course: REF, sheets: [{ sheet: "serie-03", exercises: [1] }] }));
  assert.deepEqual(r.sheets[0].exercises, [1]);
  ({ c } = await overview());
  assert.equal(c.sheets?.next_sheet?.id, SERIES[2]);
  assert.equal(c.sheets?.next_sheet?.next_exercise, 2, "l'exercice 1 est déjà fait");

  assert.equal(errorCode(await call("mark_sheets_done", { course: REF, sheets: [{ sheet: "serie-03", exercises: [7] }] })), "not_found");
  out(await call("mark_sheets_done", { course: REF, sheets: [{ sheet: "serie-03", exercises: [2] }] }));
  ({ c } = await overview());
  assert.equal(c.sheets?.next_sheet, null);
  assert.equal(c.hours_needed, 0);

  // Annuler un exercice d'une série déclarée entière : seul cet exercice redevient à faire.
  out(await call("mark_sheets_done", { course: REF, sheets: [{ sheet: "serie-05", exercises: [2] }], undo: true }));
  ({ c } = await overview());
  assert.equal(c.sheets?.next_sheet?.id, SERIES[4]);
  assert.equal(c.sheets?.next_sheet?.next_exercise, 2, "l'exercice 1 reste déclaré fait");
});

test("l'état d'un exercice déclaré : « done_before » (get_exercise, page série) ; une tentative l'emporte, un saut non", async () => {
  type Ex = { status: string };
  const status = async (sheet: string, exercise: number) => out<Ex>(await call("get_exercise", { course: REF, sheet, exercise })).status;
  // serie-07 déclarée entière ; serie-05 : exercice 2 annulé, exercice 1 resté déclaré.
  assert.equal(await status("serie-07", 1), "done_before", "déclaré fait avant Cortex, jamais mesuré");
  assert.equal(await status("serie-05", 1), "done_before");
  assert.equal(await status("serie-05", 2), "todo");

  const skipped = out<{ status: string }>(await call("skip_exercise", { course: REF, sheet: "serie-07", exercise: 2 }));
  assert.equal(skipped.status, "done_before", "un saut ne l'emporte pas sur une déclaration");
  out(await call("record_attempt", { course: REF, sheet: "serie-07", exercise: 1, verdict: "correct" }));
  assert.equal(await status("serie-07", 1), "attempted", "une tentative l'emporte");

  const { inCourseOf } = await import("../lib/mcp/courses");
  const { sheetPage } = await import("../lib/method/exercises");
  const page = await inCourseOf(ALICE, REF, () => sheetPage("serie-07"));
  assert.deepEqual(page.exercises.map((e) => e.status), ["attempted", "done_before"]);
  assert.equal(page.sheets.find((s) => s.id === SERIES[6])?.finished, true);
});

test("annulation groupée d'une série déclarée entière : deux entrées sur la même série retirent tout ce qu'elles nomment", async () => {
  const status = async (sheet: string, exercise: number) => out<{ status: string }>(await call("get_exercise", { course: REF, sheet, exercise })).status;
  // serie-09 et serie-10 sont déclarées entières depuis le deuxième test.
  out(await call("mark_sheets_done", { course: REF, sheets: [{ sheet: "serie-09", exercises: [1] }, { sheet: "serie-09", exercises: [2] }], undo: true }));
  assert.deepEqual([await status("serie-09", 1), await status("serie-09", 2)], ["todo", "todo"], "les deux exercices nommés sont retirés");
  out(await call("mark_sheets_done", { course: REF, sheets: ["serie-10", { sheet: "serie-10", exercises: [2] }], undo: true }));
  assert.deepEqual([await status("serie-10", 1), await status("serie-10", 2)], ["todo", "todo"], "la série entière est retirée");
  // Et une déclaration groupée garde ce qu'elle nomme.
  out(await call("mark_sheets_done", { course: REF, sheets: [{ sheet: "serie-10", exercises: [1] }, { sheet: "serie-10", exercises: [2] }] }));
  assert.deepEqual([await status("serie-10", 1), await status("serie-10", 2)], ["done_before", "done_before"]);
});

test("build_revision_page : un exercice déclaré fait avant Cortex compte comme fait, sans score", async () => {
  type Kit = { exercises: Array<{ n: number; status: string; solution: string | null }> | null; next_step: string };
  // serie-01 est déclarée entière ; son corrigé est serie-01-corrige.
  const kit = out<Kit>(await call("build_revision_page", { course: REF, format: "commented_solution", sheet: "serie-01" }));
  assert.deepEqual(kit.exercises?.map((e) => e.status), ["done_before", "done_before"], "ni « not_attempted » ni « solved »");
  assert.match(kit.exercises?.[0].solution ?? "", /trois demis/, "fait avant Cortex : son corrigé s'ouvre, comme reveal_solution, sans compter de raté");
  assert.doesNotMatch(kit.next_step, /withheld/, "aucune tentative n'est demandée pour un exercice déjà fait");
});

test("feuille, sheet, tutorial, esercitazione : des séries, que mark_sheets_done accepte (même avec un mot d'examen)", async () => {
  const NAMES = ["feuille-3", "sheet 2", "tutorial-4", "esercitazione-1", "feuille-5 (type examen)", "sheet 6 - exam questions", "tutorial-7 exam practice", "esercitazione-8 esame 2020"];
  const { inCourseOf } = await import("../lib/mcp/courses");
  const { q } = await import("../db/q");
  await inCourseOf(ALICE, REF, async () => {
    for (const name of NAMES) {
      const id = Number(await q.insert(`INSERT INTO sources (type, title, path, year, recency_weight) VALUES (?,?,?,?,1)`, "serie", name, `series/${name}.pdf`, null));
      await q.insert(`INSERT INTO items (source_id, type, title, text) VALUES (?,?,?,?)`, id, "page", name, "Exercice 1 : Intégrer par parties.\nExercice 2 : Changer de variable.");
    }
  });
  for (const name of NAMES) {
    const r = await call("mark_sheets_done", { course: REF, sheets: [name] });
    assert.equal(r.isError, undefined, `${name} : ${r.content?.[0]?.text}`);
  }
});
