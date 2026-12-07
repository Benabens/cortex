process.env.CREDITS_COST_JSON = JSON.stringify({ exam: 6, qcm: 4, exercise: 1, "lab-exercise": 1, blueprint: 1, format: 1, prepare: 2, assist: 0.3 });

/**
 * EXAMEN BLANC SUR UN COURS SANS ANNALES — HUM-285 (27/10/2026) : sans annales, le
 * blueprint n'avait qu'un créneau, et une demande de « ~20 QCM » produisait UN exercice.
 * Désormais l'outil suit le FORMAT du cours (lib/exam-format : annales > déclaré >
 * exemples officiels > infos de cours), ou celui demandé explicitement pour cet examen
 * (`format`) ; le focus n'est qu'un thème. Sans rien pour dire le format : refus
 * format_required, avant tout devis. Avec des annales, leur format reste la règle.
 */
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";

const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "cortex-mcp-mock-"));
const ENV: Record<string, string> = {
  CORTEX_DATA_DIR: DATA_DIR, DB_DRIVER: "postgres", DATABASE_URL: "pglite://memory", MCP_ENABLED: "1", AUTH_URL: "https://cortex.test",
  BILLING_ENABLED: "1", SIGNUP_FREE_CREDITS: "20", DAILY_GEN_QUOTA: "unlimited", DAILY_ASSIST_QUOTA: "unlimited",
  RATE_LIMIT_PER_USER_MIN: "unlimited", MAX_ACTIVE_JOBS: "unlimited",
  // Le devis applique le verdict de la réservation (lib/billing/limits), budget lié au revenu compris :
  // ce compte n'a que des crédits offerts, on lève le budget pour tester le format du devis.
  AI_BUDGET_MARGIN: "unlimited",
  LLM_PROVIDER: "openai-compatible", LLM_API_KEY: "test", LLM_BASE_URL: "http://127.0.0.1:9/v1", LLM_MODEL_OPUS: "claude-sonnet-5-5",
};
Object.assign(process.env, ENV);
delete process.env.CORTEX_OWNER_EMAIL;
delete process.env.CORTEX_OWNER_USER_ID;

const ISSUER = "https://cortex.test";
const MCP_URL = `${ISSUER}/mcp`;
const REDIRECT = "https://claude.ai/api/mcp/auth_callback";
const ALICE = "usr_alice_mock";
let withExams = "";

before(async () => {
  delete process.env.CORTEX_USER;
  const { ensureCoursesLoaded, reloadCourses } = await import("../lib/courses");
  await ensureCoursesLoaded();
  const { insertCourse } = await import("../db/courses-store");
  const { buildCourseRow } = await import("../lib/course-create");
  const a = buildCourseRow({ name: "Histoire des sciences", code: "HUM-285" }, ALICE);
  const b = buildCourseRow({ name: "Analyse", code: "MATH-101" }, ALICE);
  await insertCourse(a);
  await insertCourse(b);
  await reloadCourses();
  withExams = b.id;
  const { runWithCourse } = await import("../db/client");
  const { runWithUser } = await import("../db/context");
  const { q } = await import("../db/q");
  // Une annale lue (un passage au moins) : sans texte, elle ne compte pas comme annale.
  await runWithUser(ALICE, () => runWithCourse(withExams, async () => {
    const sid = await q.insert(`INSERT INTO sources (type, title, path, year, recency_weight) VALUES (?,?,?,?,?)`, "final", "Final 2024", "refs/final-2024.pdf", 2024, 2.5);
    await q.insert(`INSERT INTO items (source_id, type, title, text) VALUES (?,?,?,?)`, sid, "exercise", "Exercice 1", "Étudier la convergence de la série de terme général 1/n².");
  }));
});

after(async () => {
  const { closePostgres } = await import("../db/driver-postgres");
  await closePostgres();
  for (const k of Object.keys(ENV)) delete process.env[k];
  fs.rmSync(DATA_DIR, { recursive: true, force: true });
});

// ───────────────────────────── par le connecteur ─────────────────────────────

const formPost = (p: string, fields: Record<string, string>, headers: Record<string, string> = {}) =>
  new Request(`${ISSUER}${p}`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", ...headers }, body: new URLSearchParams(fields).toString() });

async function client(write = false): Promise<Client> {
  const { registerEndpoint, prepareConsent, consentDecisionEndpoint, tokenEndpoint } = await import("../lib/oauth/routes");
  const reg = await (await registerEndpoint(new Request(`${ISSUER}/oauth/register`, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ client_name: "Claude (test)", redirect_uris: [REDIRECT] }),
  }))).json();
  const verifier = crypto.randomBytes(32).toString("base64url");
  const view = await prepareConsent(new Request(`${ISSUER}/oauth/authorize`), new URLSearchParams({
    response_type: "code", client_id: reg.client_id, redirect_uri: REDIRECT, resource: MCP_URL, state: "s",
    code_challenge: crypto.createHash("sha256").update(verifier).digest("base64url"), code_challenge_method: "S256",
  }), ALICE);
  if (view.kind !== "consent") throw new Error(JSON.stringify(view));
  const decided = await consentDecisionEndpoint(formPost("/oauth/authorize/decision", { ticket: view.ticket, decision: "approve", generate: "on", ...(write ? { write: "on" } : {}) }, { origin: ISSUER }), ALICE);
  const code = new URL(decided.headers.get("location")!).searchParams.get("code")!;
  const token = (await (await tokenEndpoint(formPost("/oauth/token", {
    grant_type: "authorization_code", code, code_verifier: verifier, client_id: reg.client_id, redirect_uri: REDIRECT, resource: MCP_URL,
  }))).json()).access_token as string;
  const { POST } = await import("../app/mcp/route");
  const c = new Client({ name: "claude-ai", version: "1.0.0" }, { capabilities: {} });
  await c.connect(new StreamableHTTPClientTransport(new URL(MCP_URL), { fetch: (url, init) => POST(new Request(url, init)), authProvider: { token: async () => token } }));
  return c;
}

type ToolResult = { isError?: boolean; content?: Array<{ text?: string }>; structuredContent?: Record<string, unknown> };
const text = (r: ToolResult) => (r.content ?? []).map((x) => x.text ?? "").join("\n");

const errorCode = (r: ToolResult & { _meta?: Record<string, unknown> }) => (r._meta?.["com.cortexexam/error"] as { code?: string } | undefined)?.code;

test("sans annales ni format : « ~20 QCM » dans le focus ne décide pas du format — refus format_required, sans devis", async () => {
  const c = await client();
  const r = (await c.callTool({ name: "generate_mock_exam", arguments: { course: "HUM-285", focus: "~20 QCM sur la révolution scientifique" } })) as ToolResult;
  assert.equal(r.isError, true);
  assert.equal(errorCode(r), "format_required");
  assert.match(text(r), /set_exam_format/);
  await c.close();
});

test("format demandé pour CET examen : QCM au nombre voulu et au tarif du QCM ; écrit borné à 12 exercices", async () => {
  const { costForJob } = await import("../lib/jobs");
  const { fromCenti } = await import("../lib/billing/credits");
  const c = await client();
  const r = (await c.callTool({ name: "generate_mock_exam", arguments: { course: "HUM-285", format: "mcq", exercise_count: 15, focus: "Galilée" } })) as ToolResult;
  assert.equal(r.isError, undefined, text(r));
  const sc = r.structuredContent as { status: string; format: string; exercise_count: number; note: string | null; confirmation: { cost_credits: number } };
  assert.deepEqual([sc.status, sc.format, sc.exercise_count], ["confirmation_required", "mcq", 15]);
  assert.equal(sc.confirmation.cost_credits, fromCenti(costForJob("qcm", JSON.stringify({ count: 15, openCount: 0, focus: "Galilée" }))));
  assert.match(sc.note ?? "", /past exams/);
  const tooMany = (await c.callTool({ name: "generate_mock_exam", arguments: { course: "HUM-285", format: "written", exercise_count: 20 } })) as ToolResult;
  assert.equal(errorCode(tooMany), "invalid_input");
  // « written » sur un cours au format inconnu : devis d'un écrit, et la demande voyage dans la cible du job
  // (sans elle, le lancement relirait le format du cours, inconnu, et refuserait après confirmation).
  const written = (await c.callTool({ name: "generate_mock_exam", arguments: { course: "HUM-285", format: "written", exercise_count: 3 } })) as ToolResult;
  assert.equal(written.isError, undefined, text(written));
  const w = written.structuredContent as { format: string; exercise_count: number; confirmation: { cost_credits: number } };
  assert.deepEqual([w.format, w.exercise_count], ["written", 3]);
  assert.equal(w.confirmation.cost_credits, fromCenti(costForJob("exam", JSON.stringify({ count: 3, kind: "exercises" }))));
  await c.close();
});

test("HUM-285 au format déclaré (QCM, 20 questions) : devis pour 20 QCM au tarif du QCM, et la raison dans la réponse", async () => {
  const { costForJob } = await import("../lib/jobs");
  const { fromCenti } = await import("../lib/billing/credits");
  const { updateCourseRow } = await import("../db/courses-store");
  const { listCoursesOf, reloadCourses } = await import("../lib/courses");
  const hum = listCoursesOf(ALICE).find((x) => x.examCode === "HUM-285")!;
  await updateCourseRow(hum.id, ALICE, { exam_format: JSON.stringify({ kind: "qcm", questionCount: 20, durationMin: 45, language: null }) });
  await reloadCourses();
  const c = await client();
  const r = (await c.callTool({ name: "generate_mock_exam", arguments: { course: "HUM-285", focus: "moitié Martin, moitié Leroy" } })) as ToolResult;
  assert.equal(r.isError, undefined, text(r));
  const sc = r.structuredContent as { status: string; format: string; exercise_count: number; note: string | null; confirmation: { cost_credits: number } };
  assert.deepEqual([sc.status, sc.format, sc.exercise_count], ["confirmation_required", "mcq", 20]);
  assert.match(sc.note ?? "", /no past exams/);
  assert.match(sc.note ?? "", /declared by the student/, "la note dit d'où vient le format");
  const target = JSON.stringify({ count: 20, openCount: 0, focus: "moitié Martin, moitié Leroy" });
  assert.equal(sc.confirmation.cost_credits, fromCenti(costForJob("qcm", target)));
  assert.match(text(r), /past exams/, "le résumé lu par le modèle le dit aussi");

  // Avec des annales : la demande explicite l'emporte, leur format n'est qu'un défaut — et c'est dit.
  const exam = (await c.callTool({ name: "generate_mock_exam", arguments: { course: "MATH-101", focus: "les séries", format: "mcq", exercise_count: 12 } })) as ToolResult;
  const ex = exam.structuredContent as { format: string; exercise_count: number | null; note: string | null; confirmation: { cost_credits: number } };
  assert.deepEqual([ex.format, ex.exercise_count], ["mcq", 12], "QCM demandés : QCM, même avec des annales");
  assert.match(ex.note ?? "", /past-exam[\s\S]*default/);
  assert.equal(ex.confirmation.cost_credits, fromCenti(costForJob("qcm", JSON.stringify({ count: 12, openCount: 0, focus: "les séries" }))), "aucune question ouverte");
  await c.close();
});

test("get_job_status sur un examen QCM terminé : les questions et leurs options, les réponses seulement sur demande", async () => {
  const { runWithCourse } = await import("../db/client");
  const { runWithUser } = await import("../db/context");
  const { q } = await import("../db/q");
  const { getQcmExam } = await import("../lib/qcm");
  const jobs = await import("../lib/jobs");
  const { listCoursesOf } = await import("../lib/courses");
  const course = listCoursesOf(ALICE).find((x) => x.examCode === "HUM-285")!.id;
  const jobId = await runWithUser(ALICE, () => runWithCourse(course, async () => {
    await getQcmExam(0); // amorce le schéma QCM du cours
    const examId = await q.insert(`INSERT INTO exams (format_template, status) VALUES ('qcm','ready')`);
    for (const [idx, stem, options, correct] of [[0, "Qui a publié le Sidereus Nuncius ?", ["Galilée", "Kepler", "Newton"], [0]], [1, "En quelle année ?", ["1543", "1610", "1687"], [1]]] as const) {
      await q.run(`INSERT INTO qcm_items (exam_id, idx, topic, type, stem, options_json, correct_json, misconceptions_json, explanation, verified) VALUES (?,?,?,?,?,?,?,?,?,?)`,
        examId, idx, "Galilée", "scq", stem, JSON.stringify(options), JSON.stringify(correct), "[]", "Publié à Venise en 1610.", 1);
    }
    // Partie ouverte de l'examen QCM (job 8 de CS-290 : le connecteur ne la rendait pas).
    await q.run(`INSERT INTO exam_questions (exam_id, concept, statement_html, solution_html, source_inspiration) VALUES (?,?,?,?,?)`,
      examId, "Lunette de Galilée", "\\textbf{Scénario.} Expliquer ce que Galilée observe de Jupiter en 1610.", "Quatre satellites : un système en orbite autour d'une autre planète que la Terre.", "qcm-open");
    const id = await jobs.createJob("qcm");
    await jobs.setJob(id, { status: "done", progress: 100, resultId: examId, resultPath: `/mock/${examId}` });
    return id;
  }));
  const c = await client();
  type Status = { exam: { questions: { statement: string; solution: string | null; kind?: string }[] } | null; job: { result_link: string | null } };
  const plain = (await c.callTool({ name: "get_job_status", arguments: { course: "HUM-285", job_id: jobId } })) as ToolResult;
  const sc = plain.structuredContent as Status;
  assert.equal(sc.exam?.questions.length, 3, `QCM + partie ouverte : ${text(plain)}`);
  assert.deepEqual(sc.exam!.questions.map((x) => x.kind), ["single_choice", "single_choice", "open"]);
  assert.match(sc.exam!.questions[2].statement, /Jupiter en 1610/);
  assert.equal(sc.exam!.questions[2].solution, null, "pas de corrigé sans include_solutions");
  assert.match(sc.exam!.questions[0].statement, /Sidereus Nuncius[\s\S]*A\) Galilée[\s\S]*B\) Kepler/);
  assert.equal(sc.exam!.questions[0].solution, null, "pas de réponse sans include_solutions");
  assert.match(sc.job.result_link ?? "", /\/mock\//);
  const keys = ((await c.callTool({ name: "get_job_status", arguments: { course: "HUM-285", job_id: jobId, include_solutions: true } })) as ToolResult).structuredContent as Status;
  assert.match(keys.exam!.questions[1].solution ?? "", /B[\s\S]*1610/);
  assert.match(keys.exam!.questions[2].solution ?? "", /Quatre satellites/);
  // get_results comptait les seules questions ouvertes (« questions: 1 » pour chaque examen QCM).
  const results = ((await c.callTool({ name: "get_results", arguments: { course: "HUM-285" } })) as ToolResult).structuredContent as { mock_exams: { questions: number }[] };
  assert.equal(results.mock_exams[0]?.questions, 3);
  await c.close();
});

test("report_question : un agent remonte la relecture d'un examen, question par question", async () => {
  const { runWithCourse } = await import("../db/client");
  const { runWithUser } = await import("../db/context");
  const { q } = await import("../db/q");
  const { getQcmExam } = await import("../lib/qcm");
  const { listCoursesOf } = await import("../lib/courses");
  const course = listCoursesOf(ALICE).find((x) => x.examCode === "HUM-285")!.id;
  const examId = await runWithUser(ALICE, () => runWithCourse(course, async () => {
    await getQcmExam(0);
    const id = await q.insert(`INSERT INTO exams (format_template, status) VALUES ('qcm','ready')`);
    for (const idx of [0, 1]) {
      await q.run(`INSERT INTO qcm_items (exam_id, idx, topic, type, stem, options_json, correct_json, misconceptions_json, explanation, verified) VALUES (?,?,?,?,?,?,?,?,?,?)`,
        id, idx, "Galilée", "scq", `Question ${idx} sur Galilée ?`, JSON.stringify(["a", "b"]), "[0]", "[]", "…", 1);
    }
    return id;
  }));
  // Signaler modifie les données de l'étudiant (révisions, remboursement) : droit d'écriture.
  const c = await client(true);
  const r = (await c.callTool({ name: "report_question", arguments: { course: "HUM-285", exam_id: examId, question_number: 2, reason: "duplicate", comment: "Même question que la 1." } })) as ToolResult;
  assert.ok(!r.isError, text(r));
  const sc = r.structuredContent as { report_id: number; status: string; refunded_credits: number };
  assert.ok(sc.report_id > 0);
  assert.equal(sc.status, "open");
  const { listReports } = await import("../lib/question-reports");
  assert.ok((await listReports(10)).some((x) => x.id === sc.report_id && /Question 1 sur Galilée/.test(x.stem) && x.userId === ALICE));
  const missing = (await c.callTool({ name: "report_question", arguments: { course: "HUM-285", exam_id: examId, question_number: 9, reason: "ambiguous" } })) as ToolResult & { _meta?: Record<string, unknown> };
  assert.equal(errorCode(missing), "not_found");
  await c.close();
});


test("C — questions composées au connecteur : une entrée par sous-question (scénario en tête), et chacune se signale", async () => {
  const { runWithCourse } = await import("../db/client");
  const { runWithUser } = await import("../db/context");
  const { q } = await import("../db/q");
  const { getBlockExam } = await import("../lib/blocks");
  const jobs = await import("../lib/jobs");
  const { listCoursesOf } = await import("../lib/courses");
  const course = listCoursesOf(ALICE).find((x) => x.examCode === "HUM-285")!.id;
  const { jobId, examId } = await runWithUser(ALICE, () => runWithCourse(course, async () => {
    await getBlockExam(0); // amorce le schéma des questions composées
    const examId = await q.insert(`INSERT INTO exams (format_template, status) VALUES ('blocks','ready')`);
    const blockId = await q.insert(`INSERT INTO exam_blocks (exam_id, idx, title, section, scenario, points, verified) VALUES (?,?,?,?,?,?,?)`, examId, 0, "Le procès de Galilée", "Q1", "En 1633, Galilée comparaît devant l'Inquisition.", 3, 1);
    await q.run(`INSERT INTO block_parts (block_id, exam_id, idx, kind, prompt, options_json, correct, answer, criteria_json, points, explanation) VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
      blockId, examId, 0, "scq", "Quel ouvrage est en cause ?", JSON.stringify(["Le Dialogue", "Le Sidereus Nuncius"]), 0, "", "[]", 1, "Le Dialogue de 1632.");
    await q.run(`INSERT INTO block_parts (block_id, exam_id, idx, kind, prompt, options_json, correct, answer, criteria_json, points, explanation) VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
      blockId, examId, 1, "short", "Pourquoi le livre dérange-t-il ?", "[]", -1, "Il défend l'héliocentrisme.", JSON.stringify([{ label: "Nomme l'héliocentrisme", points: 2 }]), 2, "");
    const id = await jobs.createJob("exam");
    await jobs.setJob(id, { status: "done", progress: 100, resultId: examId, resultPath: `/mock/${examId}` });
    return { jobId: id, examId };
  }));
  const c = await client(true);
  type Status = { exam: { questions: { statement: string; solution: string | null; kind?: string }[] } | null };
  const sc = ((await c.callTool({ name: "get_job_status", arguments: { course: "HUM-285", job_id: jobId, include_solutions: true } })) as ToolResult).structuredContent as Status;
  assert.deepEqual(sc.exam?.questions.map((x) => x.kind), ["single_choice", "written"]);
  assert.match(sc.exam!.questions[1].statement, /Inquisition[\s\S]*\(b\)[\s\S]*Pourquoi le livre/);
  assert.match(sc.exam!.questions[1].solution ?? "", /héliocentrisme[\s\S]*Rubric/);
  const r = (await c.callTool({ name: "report_question", arguments: { course: "HUM-285", exam_id: examId, question_number: 2, reason: "ambiguous" } })) as ToolResult;
  assert.ok(!r.isError, text(r));
  const { listReports } = await import("../lib/question-reports");
  const id = (r.structuredContent as { report_id: number }).report_id;
  assert.ok((await listReports(20)).some((x) => x.id === id && x.kind === "part" && /Pourquoi le livre/.test(x.stem)));
  await c.close();
});
