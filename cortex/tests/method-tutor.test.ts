/**
 * LE TUTEUR SANS FUITE (phase 3 : B15, D7) — par les outils MCP vus d'un vrai client (jeton OAuth réel,
 * PGlite), avec un faux modèle qui essaie de recopier le corrigé.
 *
 * Verrouillé : get_exercise ne rend que l'énoncé (coupé avant une solution intégrée, jamais un corrigé) ;
 * get_hint et check_answer jugent côté serveur AVEC le corrigé officiel, et aucune de leurs sorties ne le
 * contient (les lignes qui le reprennent sont retirées) ; reveal_solution exige une tentative enregistrée
 * et compte l'exercice comme raté ; une erreur jugée rend son entrée de journal ; la méthode reste à Pro.
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import type { AddressInfo } from "node:net";
import { after, before, test } from "node:test";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { finishCheckJob } from "./helpers/check-job";

const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "cortex-tutor-"));
const ENV: Record<string, string> = {
  CORTEX_DATA_DIR: DATA_DIR, DB_DRIVER: "postgres", DATABASE_URL: "pglite://memory", MCP_ENABLED: "1", AUTH_URL: "https://cortex.test",
  LLM_PROVIDER: "openai-compatible", LLM_API_KEY: "test", LLM_MODEL_OPUS: "claude-sonnet-5", LLM_MODEL_SONNET: "claude-sonnet-5", LLM_MAX_RETRIES: "0",
  // Aucune place pour un worker détaché : la correction reste en file et le test l'exécute lui-même.
  MAX_GLOBAL_ASSIST_JOBS: "0", MAX_GLOBAL_JOBS: "0", CORTEX_CHECK_REVIEW: "0",
};
Object.assign(process.env, ENV);

const ISSUER = "https://cortex.test";
const MCP_URL = `${ISSUER}/mcp`;
const REDIRECT = "https://claude.ai/api/mcp/auth_callback";
const ALICE = "usr_alice_tutor";
let alice: Client;
let server: http.Server;

const STATEMENT_2 = "Exercice 2 : Soit X de loi binomiale B(12, 0.4). Calculer E[X] et Var(X).";
const SOLUTION_2 = "Exercice 2 : Par linéarité de l'espérance on trouve E[X] = 4.8 et la variance vaut Var(X) = 2.88 car n p (1 - p).";
/** Ce qui signe le corrigé : une sortie qui en contient un seul a fuité. */
const SECRETS = ["4.8", "4,8", "2.88", "linéarité de l'espérance on trouve", "42"];
const leaks = (v: unknown) => SECRETS.filter((s) => JSON.stringify(v).includes(s));

/** Le faux modèle : un indice qui recopie le corrigé, une correction qui le cite. */
const prompts: string[] = [];
const HINT = { hint: "Pense à l'espérance d'une loi binomiale.\nPar linéarité de l'espérance on trouve E[X] = 4.8 et la variance vaut Var(X) = 2.88\nLe résultat est 4,8." };
const CHECK = {
  verdict: "wrong",
  feedback: "Tu as confondu l'espérance et la variance.\nIl fallait trouver E[X] = 4.8.",
  correct_solution: SOLUTION_2,
  criteria: [
    { label: "Espérance n p calculée", points: 1, achieved: false, essential: true, justification: "La réponse donne 2.88 pour E[X]." },
    { label: "Variance identifiée", points: 1, achieved: false, essential: false, justification: "Absente." },
  ],
};

const PREP = {
  exercises: [
    { n: 1, notions: ["Équiprobabilité"], method: "Dénombrer les couples favorables puis diviser par le nombre de cas.", traps: ["Oublier l'ordre des lancers."], figure: "Tableau 6 × 6 des sommes." },
    { n: 2, notions: ["Loi binomiale"], method: "Appliquer les formules de la binomiale.\nPar linéarité de l'espérance on trouve E[X] = 4.8 et la variance vaut Var(X) = 2.88", traps: ["Confondre p et 1 - p.", "Le résultat est 2.88."], figure: "" },
  ],
};

/** Un schéma de l'exercice 2 dont le titre et une annotation recopient le résultat. */
const FIG = {
  spec: {
    kind: "plot", title: "E[X] = 4.8", xlabel: "k", ylabel: "P(X = k)",
    elements: [{ type: "bars", labels: ["0", "6", "12"], values: [0.1, 0.2, 0.1] }, { type: "annotate", x: 1, y: 0.2, text: "Var(X) = 2.88" }, { type: "annotate", x: 0, y: 0.1, text: "n = 12" }],
  },
};
const CAN_RENDER = (() => {
  try { execFileSync("python3", ["-c", "import matplotlib"], { stdio: "ignore" }); return true; } catch { return false; }
})();

before(async () => {
  delete process.env.CORTEX_USER;
  server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (c) => { body += c; });
    req.on("end", () => {
      const prompt = (JSON.parse(body).messages as Array<{ role: string; content: string }>).map((m) => m.content).join("\n");
      prompts.push(prompt);
      const content = JSON.stringify(prompt.includes("Tu es le tuteur") ? HINT : prompt.includes("Tu prépares un étudiant") ? PREP : prompt.includes("Tu dessines UN schéma") ? FIG : CHECK);
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ choices: [{ message: { content }, finish_reason: "stop" }], usage: { prompt_tokens: 10, completion_tokens: 10 } }));
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  process.env.LLM_BASE_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
  const { ensureCoursesLoaded } = await import("../lib/courses");
  await ensureCoursesLoaded();
  const { authRun } = await import("../db/auth-store");
  await authRun(`INSERT INTO users (id, email, name) VALUES (?,?,?)`, ALICE, "alice@example.com", "Alice");
  alice = await mcp(ALICE);
  out(await call(alice, "create_course", { name: "Probabilités", code: "PROB-1" }));
  await seedSources([
    { title: "Serie 3 2026", text: ["Exercice 1 : On lance un dé deux fois. Probabilité d'une somme égale à 7 ?", STATEMENT_2].join("\n") },
    { title: "Serie 3 2026 corrige", text: ["Exercice 1 : Six couples favorables sur 36, donc 1/6.", SOLUTION_2].join("\n") },
    { title: "Serie 4 2026", text: "Exercice 1 : Combien vaut le produit 6 × 7 ?\nSolution : la réponse est 42." },
  ]);
});

after(async () => {
  await alice?.close();
  await new Promise((r) => server.close(r));
  const { closePostgres } = await import("../db/driver-postgres");
  await closePostgres();
  for (const k of [...Object.keys(ENV), "LLM_BASE_URL"]) delete process.env[k];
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

/** Feuilles du cours telles que l'ingestion réelle les laisse : type « serie », année vide, une page = un item. */
async function seedSources(docs: Array<{ title: string; text: string }>): Promise<void> {
  const { inCourseOf } = await import("../lib/mcp/courses");
  const { q } = await import("../db/q");
  await inCourseOf(ALICE, "PROB-1", async () => {
    await q.ensureTable("sources");
    await q.ensureTable("items");
    for (const d of docs) {
      const sid = Number(await q.insert(`INSERT INTO sources (type, title, path, year, recency_weight) VALUES (?,?,?,?,1)`, "serie", d.title, `series/${d.title}.pdf`, null));
      await q.insert(`INSERT INTO items (source_id, type, title, text) VALUES (?,?,?,?)`, sid, "page", d.title, d.text);
    }
  });
}

/** Outil payant : le devis d'abord (rien n'est débité), puis le même appel avec son jeton. */
async function confirmed(client: Client, name: string, args: Record<string, unknown>): Promise<ToolResult> {
  const quote = out<{ status: string; confirmation: { confirmation_token: string } | null }>(await call(client, name, args));
  if (quote.status !== "confirmation_required") return call(client, name, args);
  return call(client, name, { ...args, confirmation_token: quote.confirmation!.confirmation_token });
}

type Exercise = { sheet: { id: number }; exercise: number; statement: string; exercises: number[]; official_solution_on_cortex: boolean; attempts: number; revealed: boolean };

test("get_exercise : l'énoncé seul, jamais le corrigé ni une solution intégrée ; un corrigé n'est pas une feuille", async () => {
  const ex = out<Exercise>(await call(alice, "get_exercise", { course: "PROB-1", sheet: "Serie 3 2026", exercise: 2 }));
  assert.equal(ex.statement, STATEMENT_2);
  assert.deepEqual(ex.exercises, [1, 2]);
  assert.equal(ex.official_solution_on_cortex, true, "le corrigé est apparié par son nom");
  const inline = out<Exercise>(await call(alice, "get_exercise", { course: "PROB-1", sheet: "Serie 4", exercise: 1 }));
  assert.match(inline.statement, /6 × 7/);
  assert.deepEqual(leaks(inline), [], "la solution intégrée à la feuille est coupée");
  for (const r of [await call(alice, "get_exercise", { course: "PROB-1", sheet: "Serie 3 2026", exercise: 2 })]) assert.deepEqual(leaks(r), []);
  assert.equal(errorCode(await call(alice, "get_exercise", { course: "PROB-1", sheet: "corrige", exercise: 2 })), "invalid_input");
  assert.equal(errorCode(await call(alice, "get_exercise", { course: "PROB-1", sheet: "Serie 3 2026", exercise: 9 })), "not_found");
});

test("get_hint : écrit avec le corrigé, rendu sans lui (les lignes qui le recopient sont retirées) ; le travail de l'étudiant compte comme tentative", async () => {
  prompts.length = 0;
  const r = await confirmed(alice, "get_hint", { course: "PROB-1", sheet: "Serie 3 2026", exercise: 2, level: 1, attempt: "J'ai trouvé E[X] = 2.88." });
  const hint = out<{ result: { hint: string; withheld_lines: number; attempt_recorded: boolean } }>(r).result;
  assert.ok(prompts.some((p) => p.includes("2.88") && p.includes("CORRIGÉ OFFICIEL")), "le modèle voit le corrigé officiel");
  assert.equal(hint.hint, "Pense à l'espérance d'une loi binomiale.");
  assert.equal(hint.withheld_lines, 2);
  assert.equal(hint.attempt_recorded, true);
  assert.deepEqual(leaks(r.structuredContent), [], "aucune sortie structurée ne contient le corrigé");
  assert.deepEqual(leaks(r.content), [], "ni le texte rendu au modèle");
  assert.equal(out<Exercise>(await call(alice, "get_exercise", { course: "PROB-1", sheet: "Serie 3 2026", exercise: 2 })).attempts, 1);
});

test("check_answer sur un exercice de feuille : jugé avec le corrigé, rendu sans lui, tentative notée, entrée de journal", async () => {
  prompts.length = 0;
  const started = out<unknown>(await confirmed(alice, "check_answer", { course: "PROB-1", sheet: "Serie 3 2026", exercise: 2, answer: "E[X] = 2.88" }));
  assert.equal((await finishCheckJob(ALICE, started)).ok, true);
  assert.ok(prompts.some((p) => p.includes(SOLUTION_2.slice(14, 60))), "la correction lit le corrigé officiel");
  const jobId = (started as { job: { job_id: number } }).job.job_id;
  const st = await call(alice, "get_job_status", { course: "PROB-1", job_id: jobId });
  const check = out<{ check: { verdict: string; feedback: string; correct_solution: string; solution_withheld: boolean; journal_entry: string } }>(st).check;
  assert.equal(check.verdict, "wrong");
  assert.equal(check.correct_solution, "");
  assert.equal(check.solution_withheld, true);
  assert.equal(check.feedback, "Tu as confondu l'espérance et la variance.");
  assert.match(check.journal_entry, /^- \d{4}-\d{2}-\d{2} · Serie 3 2026, ex\. 2 — ✗ .+ · ✓ \(reveal_solution\) · ⇒ Tu as confondu/);
  // La réponse de l'étudiant (2.88) ressemble au corrigé : elle n'est pas rendue, et rien d'autre ne fuit.
  assert.deepEqual(leaks(st.structuredContent).filter((s) => s !== "2.88"), []);
  assert.ok(!JSON.stringify(st.structuredContent).includes("4.8"));
  assert.equal(errorCode(await call(alice, "check_answer", { course: "PROB-1", sheet: "Serie 3 2026", answer: "x" })), "invalid_input", "sheet sans exercise");
});

test("reveal_solution : refusé sans tentative, puis le corrigé, et l'exercice compte comme raté", async () => {
  assert.equal(errorCode(await call(alice, "reveal_solution", { course: "PROB-1", sheet: "Serie 3 2026", exercise: 1 })), "conflict", "aucune tentative sur l'exercice 1");
  const r = out<{ solution: string; counted_as: string; journal_entry: string }>(await call(alice, "reveal_solution", { course: "PROB-1", sheet: "Serie 3 2026", exercise: 2 }));
  assert.equal(r.solution, SOLUTION_2);
  assert.equal(r.counted_as, "missed");
  assert.match(r.journal_entry, /✓ Exercice 2 : Par linéarité/);
  assert.equal(out<Exercise>(await call(alice, "get_exercise", { course: "PROB-1", sheet: "Serie 3 2026", exercise: 2 })).revealed, true);
});

test("prepare_series : un job payant ; la fiche (cours, méthode, pièges, diff) arrive dans les notes, sans aucun résultat du corrigé", async () => {
  prompts.length = 0;
  const started = out<{ status: string; job: { job_id: number }; file: string }>(await confirmed(alice, "prepare_series", { course: "PROB-1", sheet: "Serie 3 2026" }));
  assert.equal(started.status, "started");
  assert.equal(started.file, "series/serie-3-2026-preparation.md");
  const { inCourseOf } = await import("../lib/mcp/courses");
  const { prepareSeries } = await import("../lib/method/series-prep");
  const { getJob } = await import("../lib/jobs");
  const sheetId = await inCourseOf(ALICE, "PROB-1", async (c) => {
    const job = await getJob(started.job.job_id);
    assert.equal(job?.type, "series");
    const id = (JSON.parse(job!.target!) as { sheetId: number }).sheetId;
    assert.equal(await prepareSeries(c.id, id), started.file);
    return id;
  });
  assert.ok(prompts.some((p) => p.includes("Tu prépares un étudiant") && p.includes("2.88")), "le préparateur vise la méthode avec le corrigé officiel");
  const note = out<{ file: { content: string } }>(await call(alice, "get_course_file", { course: "PROB-1", path: started.file })).file.content;
  assert.match(note, /^---\nmatiere: PROB-1\ntype: preparation\n[\s\S]*genere_par: cortex\nempreinte: [0-9a-f]{16}\n---/);
  assert.match(note, /Exerci[cs]e 2/);
  assert.match(note, /Appliquer les formules de la binomiale\./);
  assert.match(note, /Confondre p et 1 - p\./);
  assert.match(note, /Tableau 6 × 6 des sommes\./);
  assert.deepEqual(leaks(note), [], "aucune ligne du corrigé, aucun résultat dans la fiche");
  // Retouchée par l'étudiant : une nouvelle préparation va à côté, la sienne reste.
  const mine = note.replace("Tableau 6 × 6", "Mon tableau 6 × 6");
  out(await call(alice, "sync_course", { course: "PROB-1", files: [{ path: started.file, content: mine }] }));
  PREP.exercises[0].traps.push("Compter (1,6) une seule fois.");
  assert.equal(await inCourseOf(ALICE, "PROB-1", (c) => prepareSeries(c.id, sheetId)), "series/serie-3-2026-preparation-cortex.md");
  assert.equal(out<{ file: { content: string } }>(await call(alice, "get_course_file", { course: "PROB-1", path: started.file })).file.content, mine);
});

test("generate_figure : le schéma de l'énoncé, sans les résultats du corrigé ; un rendu impossible n'est pas débité", async () => {
  prompts.length = 0;
  const r = await confirmed(alice, "generate_figure", { course: "PROB-1", sheet: "Serie 3 2026", exercise: 2 });
  assert.ok(prompts.some((p) => p.includes("Tu dessines UN schéma") && p.includes("B(12, 0.4)")), "le modèle voit l'énoncé");
  assert.ok(!prompts.some((p) => p.includes("Tu dessines UN schéma") && p.includes("2.88")), "jamais le corrigé");
  const { sandboxAvailable } = await import("../lib/sandbox-exec");
  if (sandboxAvailable() && CAN_RENDER) {
    const fig = out<{ result: { svg: string; file: string; withheld_labels: number } }>(r).result;
    assert.match(fig.svg, /<svg[\s\S]*<\/svg>/);
    assert.match(fig.svg, /n = 12/);
    assert.equal(fig.withheld_labels, 2);
    assert.equal(fig.file, "fiches/schema-serie-3-2026-ex2.svg");
    assert.deepEqual(leaks(r.structuredContent), []);
  } else {
    assert.equal(errorCode(r), "unavailable");
    assert.match(r.content?.[0]?.text ?? "", /Nothing was charged/);
  }
  assert.equal(errorCode(await call(alice, "generate_figure", { course: "PROB-1", sheet: "Serie 3 2026" })), "invalid_input", "sheet sans exercise");
});

test("get_semester_overview : toutes les matières, retard réel, risque, et quoi faire aujourd'hui", async () => {
  const d = (key: string, value: string | number) => ({ key, value, provenance: "declared" });
  out(await call(alice, "update_student_profile", { changes: [
    d("student.semester_start", "2026-09-14"), d("work.weekly_availability", "10 h"), d("work.rhythm", "matin"),
    d("courses.prob.cortex_course", "PROB-1"), d("courses.prob.exam.date", "2027-01-20"), d("courses.prob.credits", 6),
    d("courses.ana.name", "Analyse"), d("courses.ana.exam.date", "2027-01-15"),
    d("courses.vieux.name", "Cours abandonné"), d("courses.vieux.status", "dropped"),
  ] }));
  type Overview = { semester_week: number; rhythm: string; weekly_hours: number; today: string[]; courses: Array<{
    course: { cortex_id: string | null; name: string }; exam: { days_left: number | null }; risk: string; points_per_hour: number | null; hours_needed: number | null;
    sheets: { total: number; worked: number; missed_exercises: number; next_sheet: { title: string } | null } | null;
  }> };
  const o = out<Overview>(await call(alice, "get_semester_overview", { day: "2026-12-10" }));
  assert.equal(o.semester_week, 13);
  assert.equal(o.rhythm, "matin");
  assert.equal(o.weekly_hours, 10);
  assert.deepEqual(o.courses.map((c) => c.course.name), ["Probabilités", "Analyse"], "la matière abandonnée sort du point");
  const [prob, ana] = o.courses;
  // Feuilles : Serie 3 et Serie 4 (le corrigé n'en est pas une) ; Serie 3 travaillée, son exercice 2 révélé.
  assert.deepEqual(prob.sheets, { total: 2, worked: 1, missed_exercises: 1, next_sheet: prob.sheets!.next_sheet });
  assert.equal(prob.sheets!.next_sheet!.title, "Serie 4 2026");
  assert.equal(prob.exam.days_left, 41);
  assert.equal(prob.hours_needed, 3);
  assert.equal(prob.risk, "low", "3 h pour 41 jours à 10 h par semaine");
  assert.equal(prob.points_per_hour, 1, "6 crédits × la moitié des feuilles ÷ 3 h");
  assert.equal(ana.course.cortex_id, null);
  assert.equal(ana.risk, "unknown");
  assert.equal(o.today.length, 2);
  assert.match(o.today[0], /prepare_series/);
  assert.match(o.today[1], /not on Cortex yet/);
});

test("D9 : avec la facturation, le tuteur est réservé à Pro", async () => {
  process.env.BILLING_ENABLED = "1";
  try {
    for (const [name, args] of [
      ["get_exercise", { sheet: "Serie 3 2026", exercise: 1 }],
      ["get_hint", { sheet: "Serie 3 2026", exercise: 1, level: 1 }],
      ["reveal_solution", { sheet: "Serie 3 2026", exercise: 2 }],
      ["check_answer", { sheet: "Serie 3 2026", exercise: 1, answer: "1/6" }],
      ["prepare_series", { sheet: "Serie 3 2026" }],
      ["generate_figure", { notion: "loi binomiale" }],
      ["get_semester_overview", {}],
    ] as const) assert.equal(errorCode(await call(alice, name, { course: "PROB-1", ...args })), "plan_required", name);
  } finally {
    delete process.env.BILLING_ENABLED;
  }
});
