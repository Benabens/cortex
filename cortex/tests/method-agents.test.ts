/**
 * LES AGENTS DE LA MÉTHODE (phase 3 : B15-B18, D7, D9) — par les outils MCP vus d'un vrai client (jeton
 * OAuth réel, PGlite), avec un faux modèle qui essaie de recopier le corrigé.
 *
 * Verrouillé : get_exercise ne rend que l'énoncé (coupé avant une solution intégrée ou un corrigé recopié en
 * fin de feuille, jamais un corrigé) ; get_hint et check_answer jugent côté serveur AVEC le corrigé officiel,
 * et aucune de leurs sorties ne le contient (les lignes qui le reprennent sont retirées) — sans corrigé,
 * get_hint garde contre la réponse que le modèle a écrite pour lui seul ; la recherche ne rend jamais un
 * corrigé de feuille ; reveal_solution exige une tentative enregistrée et compte l'exercice comme raté ; une
 * erreur jugée rend son entrée de journal ; l'indice est compris dans Pro (0 crédit, quota du jour).
 */
import assert from "node:assert/strict";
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
  LLM_PROVIDER: "openai-compatible", LLM_API_KEY: "test", LLM_MODEL_OPUS: "claude-sonnet-5-5", LLM_MODEL_SONNET: "claude-sonnet-5-5", LLM_MAX_RETRIES: "0",
  // Aucune place pour un worker détaché : la correction reste en file et le test l'exécute lui-même.
  MAX_GLOBAL_ASSIST_JOBS: "0", MAX_GLOBAL_JOBS: "0", CORTEX_CHECK_REVIEW: "0",
};
Object.assign(process.env, ENV);

const ISSUER = "https://cortex.test";
const MCP_URL = `${ISSUER}/mcp`;
const REDIRECT = "https://claude.ai/api/mcp/auth_callback";
const ALICE = "usr_alice_tutor";
const BOB = "usr_bob_tutor";
let alice: Client;
let bob: Client;
let server: http.Server;

const STATEMENT_2 = "Exercice 2 : Soit X de loi binomiale B(12, 0.4). Calculer E[X] et Var(X).";
const SOLUTION_2 = "Exercice 2 : Par linéarité de l'espérance on trouve E[X] = 4.8 et la variance vaut Var(X) = 2.88 car n p (1 - p).";
/** Ce qui signe le corrigé : une sortie qui en contient un seul a fuité. */
const SECRETS = ["4.8", "4,8", "2.88", "linéarité de l'espérance on trouve", "42"];
/** Horodatages retirés : « 02:35:42 » dans `created_at` n'est pas le « 42 » du corrigé. */
const leaks = (v: unknown) => SECRETS.filter((s) => JSON.stringify(v).replace(/\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d+)?Z?/g, "").includes(s));
/**
 * Fiche écrite dans les notes : son en-tête porte `empreinte:`, 16 caractères hexadécimaux tirés de la note
 * ENTIÈRE, date comprise — « 42 » y tombe certains jours (la CI du 12/12). Cette seule ligne est retirée.
 */
const noteLeaks = (note: string) => leaks(note.replace(/^empreinte: [0-9a-f]{16}\n/m, ""));

/** Le faux modèle : un indice qui recopie le corrigé, une correction qui le cite. */
const prompts: string[] = [];
const HINT = { hint: "Pense à l'espérance d'une loi binomiale.\nPar linéarité de l'espérance on trouve E[X] = 4.8 et la variance vaut Var(X) = 2.88\nLe résultat est 4,8.", answer: "E[X] = 4.8 ; Var(X) = 2.88" };
/** Sans corrigé officiel : le modèle écrit sa réponse à part, puis la recopie dans l'indice. */
const HINT_ALONE = { hint: "Isole l'inconnue d'un côté.\nOn trouve x = 3.", answer: "x = 3" };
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

before(async () => {
  delete process.env.CORTEX_USER;
  server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (c) => { body += c; });
    req.on("end", () => {
      const prompt = (JSON.parse(body).messages as Array<{ role: string; content: string }>).map((m) => m.content).join("\n");
      prompts.push(prompt);
      const content = JSON.stringify(prompt.includes("Tu es le tuteur") ? (prompt.includes("2x + 1 = 7") ? HINT_ALONE : HINT)
        : prompt.includes("Tu prépares un étudiant") ? PREP : prompt.includes("Tu dessines UN schéma") ? FIG : CHECK);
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
  await authRun(`INSERT INTO users (id, email, name) VALUES (?,?,?)`, BOB, "bob@example.com", "Bob");
  alice = await mcp(ALICE);
  bob = await mcp(BOB);
  out(await call(alice, "create_course", { name: "Probabilités", code: "PROB-1" }));
  out(await call(bob, "create_course", { name: "Algèbre", code: "ALG-1" }));
  await seedSources(ALICE, "PROB-1", [
    { title: "Serie 3 2026", text: ["Exercice 1 : On lance un dé deux fois. Probabilité d'une somme égale à 7 ?", STATEMENT_2].join("\n") },
    { title: "Serie 3 2026 corrige", text: ["Exercice 1 : Six couples favorables sur 36, donc 1/6.", SOLUTION_2].join("\n") },
    { title: "Serie 4 2026", text: "Exercice 1 : Combien vaut le produit 6 × 7 ?\nSolution : la réponse est 42." },
  ]);
  await seedSources(BOB, "ALG-1", [
    { title: "Serie 5 2026", text: "Exercice 1 : Résoudre 2x + 1 = 7." },
    { title: "Serie 6 2026", text: "Exercice 1 : Calculer 6 × 7.\nExercice 2 : Calculer 9 + 8.\nExercice 1 (corrigé)\n6 × 7 = 42.\nExercice 2 (corrigé)\n9 + 8 = 17." },
  ]);
});

after(async () => {
  await alice?.close();
  await bob?.close();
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

/** Feuilles du cours telles que l'ingestion réelle les laisse : type « serie », année vide, une page = un item indexé. */
async function seedSources(user: string, course: string, docs: Array<{ title: string; text: string; type?: string; path?: string }>): Promise<number[]> {
  const { inCourseOf } = await import("../lib/mcp/courses");
  const { q } = await import("../db/q");
  const { indexItemForSearch } = await import("../lib/search");
  const ids: number[] = [];
  await inCourseOf(user, course, async () => {
    await q.ensureTable("sources");
    await q.ensureTable("items");
    for (const d of docs) {
      const sid = Number(await q.insert(`INSERT INTO sources (type, title, path, year, recency_weight) VALUES (?,?,?,?,1)`, d.type ?? "serie", d.title, d.path ?? `series/${d.title}.pdf`, null));
      const iid = await q.insert(`INSERT INTO items (source_id, type, title, text) VALUES (?,?,?,?)`, sid, "page", d.title, d.text);
      await indexItemForSearch(iid, sid, d.title, d.text);
      ids.push(sid);
    }
  });
  return ids;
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
  // Corrigé recopié en fin de feuille (« Exercice 1 (corrigé) ») : un numéro déjà vu clôt l'exercice, rien n'en sort.
  for (const n of [1, 2]) {
    const appended = out<Exercise>(await call(bob, "get_exercise", { course: "ALG-1", sheet: "Serie 6", exercise: n }));
    assert.equal(appended.statement, n === 1 ? "Exercice 1 : Calculer 6 × 7." : "Exercice 2 : Calculer 9 + 8.");
    assert.deepEqual(appended.exercises, [1, 2]);
    assert.ok(!/42|17/.test(JSON.stringify(appended)), JSON.stringify(appended));
  }
});

test("garde D7 : résultats courts, fractions et formules du corrigé retirés ; l'énoncé et la méthode restent", async () => {
  const { guardText } = await import("../lib/method/exercises");
  const statement = "Exercice 3 : On lance un dé. Calculer P(A) pour A = {6}, puis la variance de X ~ B(n, p).";
  const solution = "P(A) = 1/6 car un seul cas favorable.\nVar(X) = n p (1 - p).\nDonc x = 3.";
  const g = (line: string) => guardText(line, solution, statement).removed;
  for (const line of ["La probabilité vaut 1/6.", "On trouve P(A) = 1 / 6", "La variance est np(1-p)", "c'est égal à 3", "Le résultat : 3", "x = 3", "You should get 1/6 in the end.", "Tu obtiens 1/6"]) assert.equal(g(line), 1, line);
  for (const line of ["Pense à compter les cas favorables.", "Étape 1 : écris la définition de la variance.", "A = {6} est l'événement visé.", "Exercice 3 : relis l'énoncé.", "You get 6 outcomes in total."]) assert.equal(g(line), 0, line);
  assert.deepEqual(guardText("Une ligne.\nUne autre.", null, statement), { text: "Une ligne.\nUne autre.", removed: 0 }, "sans corrigé, rien à garder");
});

test("get_hint : écrit avec le corrigé, rendu sans lui (les lignes qui le recopient sont retirées) ; le travail de l'étudiant compte comme tentative", async () => {
  prompts.length = 0;
  const r = await call(alice, "get_hint", { course: "PROB-1", sheet: "Serie 3 2026", exercise: 2, level: 1, attempt: "J'ai trouvé E[X] = 2.88." });
  const hint = out<{ hint: string; withheld_lines: number; attempt_recorded: boolean }>(r);
  assert.ok(prompts.some((p) => p.includes("2.88") && p.includes("CORRIGÉ OFFICIEL")), "le modèle voit le corrigé officiel");
  assert.equal(hint.hint, "Pense à l'espérance d'une loi binomiale.");
  assert.equal(hint.withheld_lines, 2);
  assert.equal(hint.attempt_recorded, true);
  assert.deepEqual(leaks(r.structuredContent), [], "aucune sortie structurée ne contient le corrigé");
  assert.deepEqual(leaks(r.content), [], "ni le texte rendu au modèle");
  assert.equal(out<Exercise>(await call(alice, "get_exercise", { course: "PROB-1", sheet: "Serie 3 2026", exercise: 2 })).attempts, 1);
});

test("get_hint sans corrigé officiel : la réponse que le modèle écrit pour lui seul garde l'indice", async () => {
  const r = await call(bob, "get_hint", { course: "ALG-1", sheet: "Serie 5", exercise: 1, level: 3 });
  const hint = out<{ hint: string; withheld_lines: number; attempt_recorded: boolean }>(r);
  assert.equal(hint.hint, "Isole l'inconnue d'un côté.");
  assert.equal(hint.withheld_lines, 1);
  assert.equal(hint.attempt_recorded, false, "sans travail de l'étudiant, pas de tentative");
  assert.ok(!JSON.stringify(r).includes("x = 3"));
  assert.equal(errorCode(await call(bob, "reveal_solution", { course: "ALG-1", sheet: "Serie 5", exercise: 1 })), "conflict", "un indice seul n'ouvre pas le corrigé");
});

test("search_course_materials : le corrigé d'une feuille n'est jamais rendu, l'énoncé oui", async () => {
  type Hits = { hits: Array<{ source_title: string; snippet: string }> };
  const r = out<Hits>(await call(alice, "search_course_materials", { course: "PROB-1", query: "binomiale" }));
  assert.ok(r.hits.some((h) => h.source_title === "Serie 3 2026"), JSON.stringify(r.hits));
  assert.ok(!r.hits.some((h) => /corrige/.test(h.source_title)), "le corrigé reste sur Cortex");
  assert.deepEqual(out<Hits>(await call(alice, "search_course_materials", { course: "PROB-1", query: "linéarité" })).hits, []);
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
  assert.deepEqual(noteLeaks(note), [], "aucune ligne du corrigé, aucun résultat dans la fiche");
  // Sur la fiche du 12/12 : l'empreinte ne compte pas, le même « 42 » dans le corps reste une fuite.
  const stamped = "---\nempreinte: 0de2a5d1f24f4238\n---\n";
  assert.deepEqual(noteLeaks(stamped), []);
  assert.deepEqual(noteLeaks(`${stamped}Le résultat est 42.\n`), ["42"]);
  // Retouchée par l'étudiant : une nouvelle préparation va à côté, la sienne reste.
  const mine = note.replace("Tableau 6 × 6", "Mon tableau 6 × 6");
  out(await call(alice, "sync_course", { course: "PROB-1", files: [{ path: started.file, content: mine }] }));
  PREP.exercises[0].traps.push("Compter (1,6) une seule fois.");
  const beside = "series/serie-3-2026-preparation-cortex.md";
  assert.equal(await inCourseOf(ALICE, "PROB-1", (c) => prepareSeries(c.id, sheetId)), beside);
  assert.equal(out<{ file: { content: string } }>(await call(alice, "get_course_file", { course: "PROB-1", path: started.file })).file.content, mine);
  // Celle d'à côté retouchée aussi : la fiche de Cortex est quand même livrée, datée.
  const besideMine = out<{ file: { content: string } }>(await call(alice, "get_course_file", { course: "PROB-1", path: beside })).file.content.replace("Mon", "Notre");
  out(await call(alice, "sync_course", { course: "PROB-1", files: [{ path: beside, content: `${besideMine}\nÀ refaire.\n` }] }));
  assert.equal(await inCourseOf(ALICE, "PROB-1", (c) => prepareSeries(c.id, sheetId, undefined, "2026-12-02")), "series/serie-3-2026-preparation-cortex-2026-12-02.md");
});

test("generate_figure : le schéma de l'énoncé, en SVG, sans les résultats du corrigé", async () => {
  prompts.length = 0;
  const r = await confirmed(alice, "generate_figure", { course: "PROB-1", sheet: "Serie 3 2026", exercise: 2 });
  assert.ok(prompts.some((p) => p.includes("Tu dessines UN schéma") && p.includes("B(12, 0.4)")), "le modèle voit l'énoncé");
  assert.ok(!prompts.some((p) => p.includes("Tu dessines UN schéma") && p.includes("2.88")), "jamais le corrigé");
  const fig = out<{ result: { svg: string; file: string; withheld_labels: number } }>(r).result;
  assert.match(fig.svg, /^<svg [\s\S]*<\/svg>$/);
  assert.match(fig.svg, />n = 12</, "l'étiquette de l'énoncé reste");
  assert.equal((fig.svg.match(/class="bar"/g) ?? []).length, 3);
  assert.equal(fig.withheld_labels, 2, "titre et annotation qui recopient le corrigé retirés");
  assert.equal(fig.file, "fiches/schema-serie-3-2026-ex2.svg");
  // Les nombres du SVG sont des coordonnées : on cherche le corrigé dans son texte affiché et dans le reste du résultat.
  const shown = [...fig.svg.matchAll(/>([^<]+)</g)].map((m) => m[1]);
  assert.deepEqual(leaks(shown), [], shown.join(" | "));
  assert.deepEqual(leaks({ ...r.structuredContent, result: { ...fig, svg: "" } }), []);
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
    sheets: { total: number; worked: number; missed_exercises: number; next_sheet: { id: number; title: string; next_exercise: number; exercises_done: number; exercises_total: number } | null } | null;
  }> };
  const o = out<Overview>(await call(alice, "get_semester_overview", { day: "2026-12-10" }));
  assert.equal(o.semester_week, 13);
  assert.equal(o.rhythm, "matin");
  assert.equal(o.weekly_hours, 10);
  assert.deepEqual(o.courses.map((c) => c.course.name), ["Probabilités", "Analyse"], "la matière abandonnée sort du point");
  const [prob, ana] = o.courses;
  // Feuilles : Serie 3 et Serie 4 (le corrigé n'en est pas une). Serie 3 commencée (exercice 2 tenté, corrigé
  // révélé) mais pas finie : son exercice 1 n'a jamais été tenté, elle passe avant Serie 4 (décision du 15/12).
  assert.deepEqual(prob.sheets, { total: 2, worked: 0, declared_done: 0, missed_exercises: 1, next_sheet: prob.sheets!.next_sheet });
  assert.deepEqual(prob.sheets!.next_sheet, { id: prob.sheets!.next_sheet!.id, title: "Serie 3 2026", next_exercise: 1, exercises_done: 1, exercises_skipped: 0, exercises_total: 2 });
  assert.equal(prob.exam.days_left, 41);
  assert.equal(prob.hours_needed, 6, "deux feuilles pas finies × 3 h");
  assert.equal(prob.risk, "low", "6 h pour 41 jours à 10 h par semaine");
  assert.equal(prob.points_per_hour, 1, "6 crédits ÷ (2 feuilles × 3 h)");
  assert.equal(ana.course.cortex_id, null);
  assert.equal(ana.risk, "unknown");
  assert.equal(o.today.length, 2);
  assert.match(o.today[0], /sheet “Serie 3 2026” in progress, 1 of its 2 exercises tried — exercise 1 \(get_exercise\)/, "le titre de la feuille, pas son numéro interne (test d'installation du 14/12)");
  assert.doesNotMatch(o.today[0], /Serie 4|prepare_series/, "ni la feuille suivante, ni la préparation payante d'une feuille commencée");
  assert.doesNotMatch(o.today[0], /#\d/);
  assert.match(o.today[1], /not on Cortex yet/);
});

test("get_semester_overview : en synchro légère, la semaine de l'en-tête d'avancement.md donne la semaine couverte (cours-sXX.md reste sur le disque)", async () => {
  const avancement = "---\nmatiere: PROB-1\ntype: avancement\nsemaine: 11\nmaj: 2026-12-09\n---\n\n## 2026-12-09 — lecture\n**Done**: cours 11\n**Next**: série 11\n";
  out(await call(alice, "sync_course", { course: "PROB-1", files: [{ path: "notes/avancement.md", content: avancement }] }));
  type Ov = { courses: Array<{ course: { name: string }; weeks: { current: number | null; covered: number | null; behind: number | null } }> };
  const prob = out<Ov>(await call(alice, "get_semester_overview", { day: "2026-12-10" })).courses.find((c) => c.course.name === "Probabilités")!;
  assert.deepEqual(prob.weeks, { current: 13, covered: 11, behind: 2 });
});

test("get_semester_overview : un cours découpé en parties — plan 1a:1,1b:1,2a:2,2b:3, semaine 5, notes jusqu'à 2b → retard de 2 semaines ; sans plan, aucun retard inventé", async () => {
  const d = (key: string, value: string | number | null) => ({ key, value, provenance: "declared" });
  out(await call(alice, "create_course", { name: "Parties", code: "PART-1" }));
  out(await call(alice, "update_student_profile", { changes: [
    d("student.semester_start", "2026-09-14"), d("courses.parties.cortex_course", "PART-1"), d("courses.parties.exam.date", "2027-01-18"),
    d("courses.parties.parts_plan", "1a:1, 1b:1, 2a:2, 2b:3"),
  ] }));
  // Une note de cours dont seul le nom dit la partie (sans en-tête), et l'avancement avec « partie: 2a » puis « semaine: 2b ».
  out(await call(alice, "sync_course", { course: "PART-1", files: [
    { path: "cours/2a-derivees.md", content: "# Dérivées\n" },
    { path: "notes/avancement.md", content: "---\ntype: avancement\nsemaine: 2b\nmaj: 2026-10-13\n---\n\n## 2026-10-13 — lecture\n**Done**: partie 2b\n" },
  ] }));
  type Ov = { courses: Array<{ course: { name: string }; weeks: { current: number | null; covered: number | null; behind: number | null };
    parts: { covered: string; expected: string | null; behind: number | null } | null }> };
  const find = async () => out<Ov>(await call(alice, "get_semester_overview", { day: "2026-10-14" })).courses.find((c) => c.course.name === "Parties")!;
  const withPlan = await find();
  assert.deepEqual(withPlan.weeks, { current: 5, covered: 3, behind: 2 });
  assert.deepEqual(withPlan.parts, { covered: "2b", expected: "2b", behind: 0 });
  // Sans plan : on sait la partie couverte, pas la semaine : jamais un faux retard.
  out(await call(alice, "update_student_profile", { changes: [d("courses.parties.parts_plan", null)] }));
  const noPlan = await find();
  assert.deepEqual(noPlan.weeks, { current: 5, covered: null, behind: null });
  assert.deepEqual(noPlan.parts, { covered: "2b", expected: null, behind: null });
});

test("get_semester_overview sans date d'examen ni fiche : une fiche, une checklist, une visualisation ne sont pas des séries ; l'onboarding d'abord, aucun job payant", async () => {
  out(await call(bob, "create_course", { name: "Visualisations", code: "VIZ-1" }));
  // Tels que la prod les avait : le type fourre-tout `exercise`, des pages web, avant la vraie série.
  await seedSources(BOB, "VIZ-1", [
    { title: "FICHES — révision VIZ-1", type: "exercise", path: "fiches/index.html", text: "FICHES Révision active. Exercise 1 vu en TD. Exercise 2 à revoir." },
    { title: "Checklist — taper une URL → quels paquets ?", type: "exercise", path: "exercices/checklist_url_to_packets.html", text: "Question 1 DNS ? Question 2 ARP ?" },
    { title: "Algo Viz — visualisations interactives", type: "exercise", path: "ressources/algo_viz.html", text: "DFS BFS Dijkstra" },
    { title: "Serie 1 2026", text: "Exercice 1 : Tracer y = x².\nExercice 2 : Tracer y = 1/x." },
  ]);
  type Overview = { today: string[]; courses: Array<{ course: { code: string | null }; risk: string; hours_needed: number | null; sheets: { total: number; next_sheet: { title: string } | null } | null }> };
  const o = out<Overview>(await call(bob, "get_semester_overview", { day: "2026-12-10" }));
  const viz = o.courses.find((c) => c.course.code === "VIZ-1")!;
  assert.equal(viz.sheets!.total, 1, "seule la série compte");
  assert.equal(viz.sheets!.next_sheet!.title, "Serie 1 2026");
  assert.equal(viz.hours_needed, 3);
  // Aucune date : pas d'ordre inventé (par code), et la première action est l'onboarding, sans job payant.
  assert.deepEqual(o.courses.map((c) => c.course.code), ["ALG-1", "VIZ-1"]);
  assert.match(o.today[0], /onboarding/);
  assert.match(o.today[0], /import_exam_calendar/);
  assert.ok(o.today.every((l) => !/prepare_series|generate_mock_exam/.test(l)), o.today.join("\n"));
  // prepare_series (payant) refuse un document qui n'est pas une série, avant tout devis.
  assert.equal(errorCode(await call(bob, "prepare_series", { course: "VIZ-1", sheet: "FICHES" })), "invalid_input");
  assert.equal(errorCode(await call(bob, "prepare_series", { course: "VIZ-1", sheet: "Algo Viz" })), "invalid_input");
  // Une seule matière datée : le plan se fait, mais la matière sans date ne reçoit aucun job payant.
  out(await call(bob, "update_student_profile", { changes: [
    { key: "courses.alg.cortex_course", value: "ALG-1", provenance: "declared" }, { key: "courses.alg.exam.date", value: "2027-01-20", provenance: "declared" },
  ] }));
  const mixed = out<Overview>(await call(bob, "get_semester_overview", { day: "2026-12-10" }));
  const vizLine = mixed.today.find((l) => l.startsWith("VIZ-1"))!;
  assert.ok(vizLine, mixed.today.join("\n"));
  assert.doesNotMatch(vizLine, /prepare_series|generate_mock_exam/);
  assert.match(vizLine, /get_exercise/);
  assert.match(vizLine, /import_exam_calendar/);
});

test("get_semester_overview sur un compte sans aucune matière : l'onboarding comme première action", async () => {
  const { authRun } = await import("../db/auth-store");
  await authRun(`INSERT INTO users (id, email, name) VALUES (?,?,?)`, "usr_new_overview", "new@example.com", "New");
  const fresh = await mcp("usr_new_overview");
  try {
    const o = out<{ today: string[]; courses: unknown[] }>(await call(fresh, "get_semester_overview", { day: "2026-12-10" }));
    assert.deepEqual(o.courses, []);
    assert.equal(o.today.length, 1);
    assert.match(o.today[0], /onboarding/);
  } finally {
    await fresh.close();
  }
});

test("D9 : l'indice est compris dans Pro — aucun crédit, aucun devis, mais compté dans le quota d'assistance du jour", async () => {
  const { authRun, authGet } = await import("../db/auth-store");
  await authRun(
    `INSERT INTO subscriptions (user_id, customer_id, subscription_id, status, plan, monthly_credits, remaining, period_end, updated_at) VALUES (?,?,?,?,?,?,?,?,?)`,
    BOB, "cus_bob", "sub_bob", "active", "cortex_pro_monthly", 2000, 0, "2099-01-01 00:00:00", "2026-11-01 00:00:00",
  );
  Object.assign(process.env, { BILLING_ENABLED: "1", DAILY_ASSIST_QUOTA: "2" });
  const assists = async () => Number((await authGet<{ n: number }>(`SELECT count(*) n FROM gen_events WHERE user_id = ? AND bucket = 'assist'`, BOB))?.n ?? 0);
  try {
    const before = await assists();
    const r = await call(bob, "get_hint", { course: "ALG-1", sheet: "Serie 5", exercise: 1, level: 1 });
    assert.equal(out<{ hint: string }>(r).hint, "Isole l'inconnue d'un côté.", "0 crédit sur le compte : l'indice passe quand même");
    assert.equal(await assists(), before + 1, "compté dans le quota d'assistance");
    assert.equal(errorCode(await call(bob, "generate_figure", { course: "ALG-1", notion: "droite" })), "insufficient_credits", "un schéma, lui, coûte des crédits");
    while ((await assists()) < 2) out(await call(bob, "get_hint", { course: "ALG-1", sheet: "Serie 5", exercise: 1, level: 2 }));
    assert.equal(errorCode(await call(bob, "get_hint", { course: "ALG-1", sheet: "Serie 5", exercise: 1, level: 3 })), "quota_exceeded", "quota du jour atteint");
  } finally {
    delete process.env.BILLING_ENABLED;
    delete process.env.DAILY_ASSIST_QUOTA;
    await authRun(`DELETE FROM subscriptions WHERE user_id = ?`, BOB);
  }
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

test("D7, banque d'exercices en PDF sans retours à la ligne : reveal_solution de l'exercice 1 ne livre que son corrigé, l'exercice 2 a le sien", async () => {
  await seedSources(ALICE, "PROB-1", [
    { title: "Banque 9", text: "Banque 9 Exercise 1 Combien de mots de passe de 8 symboles parmi 66 ? Exercise 2 Combien de plaques à deux lettres et trois chiffres ?" },
    { title: "Banque 9 solutions", text: "Banque 9 Solution 1 Le produit cartésien donne 66 puissance 8 mots de passe distincts. Solution 2 Par la règle du produit on obtient 26 au carré fois 10 au cube plaques." },
  ]);
  const BANK_SECRETS = ["66 puissance 8 mots", "produit cartésien", "26 au carré", "10 au cube"];
  const bankLeaks = (v: unknown) => BANK_SECRETS.filter((x) => JSON.stringify(v).includes(x));
  const ex1 = await call(alice, "get_exercise", { course: "PROB-1", sheet: "Banque 9", exercise: 1 });
  const ex2r = await call(alice, "get_exercise", { course: "PROB-1", sheet: "Banque 9", exercise: 2 });
  const ex2 = out<Exercise>(ex2r);
  assert.deepEqual(ex2.exercises, [1, 2]);
  assert.equal(ex2.official_solution_on_cortex, true, "l'exercice 2 a son corrigé");
  assert.deepEqual([...bankLeaks(ex1.structuredContent), ...bankLeaks(ex1.content), ...bankLeaks(ex2r.structuredContent), ...bankLeaks(ex2r.content)], [], "aucun énoncé ne contient de corrigé");
  const hint = await call(alice, "get_hint", { course: "PROB-1", sheet: "Banque 9", exercise: 1, level: 1, attempt: "J'ai trouvé 8 puissance 66." });
  assert.deepEqual([...bankLeaks(hint.structuredContent), ...bankLeaks(hint.content)], [], "ni l'indice");
  const r = out<{ solution: string }>(await call(alice, "reveal_solution", { course: "PROB-1", sheet: "Banque 9", exercise: 1 }));
  assert.match(r.solution, /66 puissance 8/);
  assert.doesNotMatch(r.solution, /10 au cube/, "le corrigé de l'exercice 2 reste sur Cortex");
});

test("feuille ajoutée en texte : retrouvée par le titre que l'assistant lui a donné (« Feuille 4 proba » pour Feuille_4_proba.md)", async () => {
  await seedSources(ALICE, "PROB-1", [{ title: "Feuille_4_proba.md", text: "Exercice 1\nCalculer Var(X).\nExercice 2\nCalculer Cov(X, Y)." }]);
  const ex = out<Exercise>(await call(alice, "get_exercise", { course: "PROB-1", sheet: "Feuille 4 proba", exercise: 2 }));
  assert.match(ex.statement, /Cov\(X, Y\)/);
});

test("D7, feuille d'un seul exercice dont le corrigé a des parties « Solution 1 / Solution 2 » : le corrigé entier est révélé et sert de garde", async () => {
  await seedSources(ALICE, "PROB-1", [
    { title: "Probleme unique 11", text: "Exercice 1 : Une urne contient 3 boules. a) Probabilité de tirer la rouge ? b) Espérance du nombre de tirages ?" },
    { title: "Probleme unique 11 corrige", text: "Solution 1 La probabilité vaut un tiers par symétrie des boules.\nSolution 2 L'espérance du nombre de tirages vaut deux exactement." },
  ]);
  await call(alice, "get_hint", { course: "PROB-1", sheet: "Probleme unique 11", exercise: 1, level: 1, attempt: "Je pense 1/2." });
  const r = out<{ solution: string }>(await call(alice, "reveal_solution", { course: "PROB-1", sheet: "Probleme unique 11", exercise: 1 }));
  assert.match(r.solution, /un tiers[\s\S]*deux exactement/);
});

test("une feuille « Serie 3.12 » ne désigne pas Serie_3.4.md", async () => {
  await seedSources(ALICE, "PROB-1", [{ title: "Serie_3.4.md", text: "Exercice 1\nCalculer P(A)." }]);
  assert.equal(errorCode(await call(alice, "get_exercise", { course: "PROB-1", sheet: "Serie 3.12", exercise: 1 })), "not_found");
});

test("D7, check_answer sur un exercice mal apparié : la solution écrite par le correcteur est aussi filtrée, pas seulement le corrigé apparié", async () => {
  prompts.length = 0;
  const started = out<unknown>(await confirmed(alice, "check_answer", { course: "PROB-1", sheet: "Banque 9", exercise: 2, answer: "26 fois 10" }));
  assert.equal((await finishCheckJob(ALICE, started)).ok, true);
  const st = await call(alice, "get_job_status", { course: "PROB-1", job_id: (started as { job: { job_id: number } }).job.job_id });
  assert.ok(!JSON.stringify(st.structuredContent).includes("4.8"), "la ligne « Il fallait trouver E[X] = 4.8 » du correcteur est retirée");
});

test("record_attempt : la tentative corrigée par l'assistant est notée sans modèle, sans crédit ni quota ; le point du semestre la compte ; une erreur rend sa ligne de journal", async () => {
  const { authGet } = await import("../db/auth-store");
  const { rankedRules } = await import("../lib/method/error-log");
  type Ov = { today: string[]; courses: Array<{ course: { name: string }; sheets: { total: number; worked: number } | null; last_exercise: { sheet_id: number; exercise: number } | null }> };
  const algebra = async () => out<Ov>(await call(bob, "get_semester_overview", {})).courses.find((c) => c.course.name === "Algèbre")!;
  const events = async () => Number((await authGet<{ n: number }>(`SELECT count(*) n FROM gen_events WHERE user_id = ?`, BOB))?.n ?? 0);
  const before = await algebra();
  const eventsBefore = await events();
  prompts.length = 0;

  type Recorded = { sheet: { id: number; title: string }; exercise: number; verdict: string; attempts: number; journal_entry: string | null };
  const ok = out<Recorded>(await call(bob, "record_attempt", { course: "ALG-1", sheet: "Serie 6 2026", exercise: 1, verdict: "correct" }));
  assert.equal(ok.verdict, "correct");
  assert.equal(ok.journal_entry, null, "rien à noter pour une réponse juste");
  const wrong = out<Recorded>(await call(bob, "record_attempt", {
    course: "ALG-1", sheet: "Serie 6 2026", exercise: 2, verdict: "wrong", mistake: "a additionné 9 et 8 en 18", rule: "Poser l'addition en colonnes avant de conclure",
  }));
  assert.match(wrong.journal_entry!, /^- \d{4}-\d{2}-\d{2} · Serie 6 2026, ex\. 2 — ✗ a additionné 9 et 8 en 18 · ✓ \(reveal_solution\) · ⇒ Poser l'addition en colonnes avant de conclure \(×1\)$/, "la ligne modèle du journal, ✓ compris");
  assert.deepEqual(rankedRules(wrong.journal_entry!).map((r) => r.rule), ["Poser l'addition en colonnes avant de conclure"], "la ligne rendue compte dans le journal");
  // Décision du 15/12 : c'est l'assistant qui écrit l'entrée, règle comprise ; une erreur sans règle est refusée (plus de « ⇒ ? »).
  const noRule = await call(bob, "record_attempt", { course: "ALG-1", sheet: "Serie 6 2026", exercise: 2, verdict: "partial", mistake: "unité oubliée" });
  assert.equal(errorCode(noRule), "invalid_input");
  assert.match(noRule.content?.[0]?.text ?? "", /rule/);
  const partial = out<Recorded>(await call(bob, "record_attempt", { course: "ALG-1", sheet: "Serie 6 2026", exercise: 2, verdict: "partial", mistake: "unité oubliée", rule: "Écrire l'unité à côté de chaque résultat" }));
  assert.match(partial.journal_entry!, /· ⇒ Écrire l'unité à côté de chaque résultat \(×1\)$/, "l'entrée complète, prête à coller");
  assert.equal(partial.attempts, 2, "le refus n'a pas compté de tentative");
  // Aucun outil ne demande plus que l'étudiant formule ou valide la règle.
  const { tools } = await bob.listTools();
  const journalTools = JSON.stringify(tools.filter((t) => ["record_attempt", "reveal_solution", "check_answer"].includes(t.name)));
  assert.doesNotMatch(journalTools, /rule[^"]{0,80}with the student|with the student[^"]{0,40}rule|agreed with the student/i);

  assert.deepEqual(prompts, [], "aucun appel au modèle");
  assert.equal(await events(), eventsBefore, "ni crédit ni quota du jour");
  const after = await algebra();
  assert.equal(after.sheets!.worked, before.sheets!.worked + 1, "la feuille compte comme travaillée");
  assert.deepEqual([after.last_exercise!.sheet_id, after.last_exercise!.exercise], [wrong.sheet.id, 2]);
  assert.equal(out<Exercise>(await call(bob, "get_exercise", { course: "ALG-1", sheet: "Serie 6 2026", exercise: 2 })).attempts, 2);

  assert.equal(errorCode(await call(bob, "record_attempt", { course: "ALG-1", sheet: "Serie 6 2026", exercise: 2, verdict: "wrong" })), "invalid_input", "une erreur sans dire laquelle");
  assert.equal(errorCode(await call(bob, "record_attempt", { course: "ALG-1", sheet: "Serie 6 2026", exercise: 9, verdict: "correct" })), "not_found");
  process.env.BILLING_ENABLED = "1";
  try {
    assert.equal(errorCode(await call(alice, "record_attempt", { course: "PROB-1", sheet: "Serie 3 2026", exercise: 1, verdict: "correct" })), "plan_required", "réservé à Pro, comme la méthode");
    assert.equal(errorCode(await call(alice, "record_attempt", { course: "PROB-1", sheet: "Serie 3 2026", exercise: 1, verdict: "wrong" })), "plan_required", "le plan avant la validation des arguments");
  } finally {
    delete process.env.BILLING_ENABLED;
  }
});

test("feuille finie = tous ses exercices tentés : la feuille suivante n'arrive qu'après la dernière tentative (décision de Ben du 15/12)", async () => {
  out(await call(bob, "create_course", { name: "Mécanique", code: "MEC-1" }));
  await seedSources(BOB, "MEC-1", [
    { title: "serie-01.md", path: "series/serie-01.md", text: "Exercice 1 : Chute libre d'une bille.\nExercice 2 : Bloc sur un plan incliné.\nExercice 3 : Masse au bout d'un ressort." },
    // Numérotation continue d'une série à l'autre : la série 2 commence à l'exercice 4.
    { title: "serie-02.md", path: "series/serie-02.md", text: "Exercice 4 : Pendule simple.\nExercice 5 : Collision élastique." },
  ]);
  const d = (key: string, value: string | number) => ({ key, value, provenance: "declared" });
  out(await call(bob, "update_student_profile", { changes: [d("courses.mec.cortex_course", "MEC-1"), d("courses.mec.exam.date", "2027-01-25"), d("courses.mec.credits", 30)] }));
  type Next = { title: string; next_exercise: number; exercises_done: number; exercises_total: number };
  type Ov = { today: string[]; courses: Array<{ course: { code: string | null }; hours_needed: number | null; sheets: { total: number; worked: number; next_sheet: Next | null } | null }> };
  const overview = async () => {
    const o = out<Ov>(await call(bob, "get_semester_overview", { day: "2026-12-16" }));
    return { c: o.courses.find((c) => c.course.code === "MEC-1")!, line: o.today.find((l) => l.startsWith("MEC-1")) ?? o.today.join("\n") };
  };
  const tried = (sheet: string, exercise: number) => call(bob, "record_attempt", { course: "MEC-1", sheet, exercise, verdict: "correct" });
  const next = (n: Next | null) => n && [n.title, n.next_exercise, n.exercises_done, n.exercises_total];

  // Constat du rejeu du 15/12 : après un exercice sur trois, le plan proposait déjà la série 2.
  out(await tried("serie-01", 1));
  let { c, line } = await overview();
  assert.equal(c.sheets!.worked, 0, "une tentative sur trois exercices : la feuille n'est pas finie");
  assert.deepEqual(next(c.sheets!.next_sheet), ["serie-01", 2, 1, 3], "la feuille en cours, au premier exercice pas encore tenté");
  assert.equal(c.hours_needed, 6, "deux feuilles pas finies × 3 h");
  assert.match(line, /^MEC-1 .*“serie-01”.*exercise 2 \(get_exercise\)/);
  assert.doesNotMatch(line, /serie-02|prepare_series/, "ni la série suivante, ni une préparation payante de la feuille déjà commencée");

  // Le 3 avant le 2 : c'est le 2, le premier pas encore tenté, qui est proposé.
  out(await tried("serie-01", 3));
  ({ c } = await overview());
  assert.deepEqual(next(c.sheets!.next_sheet), ["serie-01", 2, 2, 3]);

  // Une erreur est une tentative comme une autre : la feuille est finie quand chaque exercice a été tenté.
  out(await call(bob, "record_attempt", { course: "MEC-1", sheet: "serie-01", exercise: 2, verdict: "wrong", mistake: "Composante du poids prise en cos au lieu de sin.", rule: "Placer l'angle du plan sur le schéma avant de projeter le poids." }));
  ({ c, line } = await overview());
  assert.equal(c.sheets!.worked, 1, "les trois exercices tentés : la feuille est finie");
  assert.deepEqual(next(c.sheets!.next_sheet), ["serie-02", 4, 0, 2]);
  assert.equal(c.hours_needed, 3);
  assert.match(line, /next sheet “serie-02” — prepare it \(prepare_series\), then exercise 4 \(get_exercise\)/, "son premier exercice, pas « exercise 1 » qui n'existe pas");
});

test("exercice sauté : il ne bloque plus la série, n'est jamais compté comme fait, se dé-saute ; une tentative l'emporte (décision de Ben du 16/12)", async () => {
  out(await call(bob, "create_course", { name: "Thermodynamique", code: "THE-1" }));
  await seedSources(BOB, "THE-1", [
    // L'exercice 3 est un bonus que l'étudiant ne fera pas : depuis la règle du 15/12, il bloquait la série.
    { title: "serie-01.md", path: "series/serie-01.md", text: "Exercice 1 : Gaz parfait.\nExercice 2 : Détente isotherme.\nExercice 3 (bonus) : Cycle de Stirling." },
    { title: "serie-02.md", path: "series/serie-02.md", text: "Exercice 4 : Machine de Carnot.\nExercice 5 : Entropie d'un mélange." },
  ]);
  const d = (key: string, value: string | number) => ({ key, value, provenance: "declared" });
  out(await call(bob, "update_student_profile", { changes: [d("courses.the.cortex_course", "THE-1"), d("courses.the.exam.date", "2027-01-26"), d("courses.the.credits", 5)] }));
  type Next = { title: string; next_exercise: number; exercises_done: number; exercises_skipped: number; exercises_total: number };
  type Ov = { today: string[]; courses: Array<{ course: { code: string | null }; hours_needed: number | null; sheets: { total: number; worked: number; next_sheet: Next | null } | null }> };
  const overview = async () => {
    const o = out<Ov>(await call(bob, "get_semester_overview", { day: "2026-12-16" }));
    return { c: o.courses.find((c) => c.course.code === "THE-1")!, line: o.today.find((l) => l.startsWith("THE-1")) ?? o.today.join("\n") };
  };
  const next = (n: Next | null) => n && [n.title, n.next_exercise, n.exercises_done, n.exercises_skipped, n.exercises_total];
  const skip = (exercise: number, skipped?: boolean) => call(bob, "skip_exercise", { course: "THE-1", sheet: "serie-01", exercise, ...(skipped === undefined ? {} : { skip: skipped }) });
  const status = async (exercise: number) => out<{ status: string }>(await call(bob, "get_exercise", { course: "THE-1", sheet: "serie-01", exercise })).status;

  out(await call(bob, "record_attempt", { course: "THE-1", sheet: "serie-01", exercise: 1, verdict: "correct" }));
  // Sauté avant d'être tenté : le 2 est passé, le plan propose le 3 ; un sauté n'est pas un fait.
  assert.equal(out<{ status: string }>(await skip(2)).status, "skipped");
  const first = await overview();
  let c = first.c;
  const line = first.line;
  assert.deepEqual(next(c.sheets!.next_sheet), ["serie-01", 3, 1, 1, 3]);
  assert.match(line, /1 of its 3 exercises tried, 1 skipped/);
  assert.equal(await status(2), "skipped", "il reste affiché sauté");

  // Le bonus sauté : la série est finie, la suivante arrive, et la série finie ne compte que le travail fait.
  out(await skip(3));
  ({ c } = await overview());
  assert.equal(c.sheets!.worked, 1, "plus rien à faire dans la série 1 : finie");
  assert.deepEqual(next(c.sheets!.next_sheet), ["serie-02", 4, 0, 0, 2]);
  assert.equal(c.hours_needed, 3);

  // Dé-sauter : l'exercice redevient à faire et bloque de nouveau la série.
  assert.equal(out<{ status: string }>(await skip(3, false)).status, "todo");
  ({ c } = await overview());
  assert.equal(c.sheets!.worked, 0);
  assert.deepEqual(next(c.sheets!.next_sheet), ["serie-01", 3, 1, 1, 3]);

  // Une tentative après un saut : l'exercice est tenté (le travail fait l'emporte sur la marque).
  out(await call(bob, "record_attempt", { course: "THE-1", sheet: "serie-01", exercise: 2, verdict: "wrong", mistake: "Travail du gaz pris positif.", rule: "Orienter le travail reçu par le système avant de signer." }));
  assert.equal(await status(2), "attempted");
  assert.equal(await status(3), "todo");
  ({ c } = await overview());
  assert.deepEqual(next(c.sheets!.next_sheet), ["serie-01", 3, 2, 0, 3]);

  // Une série entièrement sautée ne bloque plus rien, mais n'est pas une série travaillée (revue du 16/12).
  out(await skip(3));
  for (const exercise of [4, 5]) out(await call(bob, "skip_exercise", { course: "THE-1", sheet: "serie-02", exercise }));
  ({ c } = await overview());
  assert.equal(c.sheets!.next_sheet, null);
  assert.equal(c.hours_needed, 0, "plus aucune série à faire");
  assert.equal(c.sheets!.worked, 1, "la série 2, toute sautée, ne compte pas comme travaillée");

  // Un numéro qui n'existe pas dans la série : refusé, rien n'est marqué.
  const missing = await call(bob, "skip_exercise", { course: "THE-1", sheet: "serie-01", exercise: 9 });
  assert.equal(errorCode(missing), "not_found");
});

test("titre de feuille sans extension : « serie-07.md » s'affiche « serie-07 » et se retrouve par ce titre (test d'installation du 14/12)", async () => {
  await seedSources(BOB, "ALG-1", [{ title: "serie-07.md", path: "series/serie-07.md", text: "Exercice 1 : Calculer 2 + 2.\nExercice 2 : Calculer 3 × 3." }]);
  const ex = out<{ sheet: { id: number; title: string } }>(await call(bob, "get_exercise", { course: "ALG-1", sheet: "serie-07", exercise: 1 }));
  assert.equal(ex.sheet.title, "serie-07");
  // La ligne de journal de record_attempt aussi (rejeu du 15/12 : « serie-01.md, ex. 1 »).
  const rec = out<{ journal_entry: string }>(await call(bob, "record_attempt", { course: "ALG-1", sheet: "serie-07", exercise: 1, verdict: "wrong", mistake: "Somme fausse.", rule: "Vérifier la somme par un ordre de grandeur." }));
  assert.match(rec.journal_entry, / · serie-07, ex\. 1 — /);
});

test("« série 1 » demandée par son numéro alors que le document #1 est le polycopié : c'est la série 1 qui est rendue (rejeu du 15/12)", async () => {
  out(await call(bob, "create_course", { name: "Programmation", code: "PROG-1" }));
  const [poly] = await seedSources(BOB, "PROG-1", [{ title: "poly-programmation.md", type: "course_pdf", path: "cours/poly-programmation.md", text: "# Polycopié\n## Chapitre 1. Listes\nUne liste s'indexe à partir de 0." }]);
  const [, other] = await seedSources(BOB, "PROG-1", [
    { title: `serie-0${poly}.md`, path: `series/serie-0${poly}.md`, text: "Exercice 1 : Valeur de [10, 20, 30][1:2] ?\nExercice 2 : Écrire somme(l)." },
    { title: "serie-99.md", path: "series/serie-99.md", text: "Exercice 1 : Écrire maxi(l).\nExercice 2 : Écrire mini(l)." },
  ]);
  const ex = out<Exercise & { sheet: { title: string } }>(await call(bob, "get_exercise", { course: "PROG-1", sheet: String(poly), exercise: 1 }));
  assert.equal(ex.sheet.title, `serie-0${poly}`);
  assert.match(ex.statement, /\[10, 20, 30\]\[1:2\]/);
  // Le numéro d'une vraie feuille reste son numéro de document ; « #n » désigne toujours le document n.
  assert.equal(out<Exercise & { sheet: { title: string } }>(await call(bob, "get_exercise", { course: "PROG-1", sheet: String(other), exercise: 1 })).sheet.title, "serie-99");
  assert.equal(out<Exercise & { sheet: { title: string } }>(await call(bob, "get_exercise", { course: "PROG-1", sheet: `#${poly}`, exercise: 1 })).sheet.title, "poly-programmation");
});

test("numéro nu : une annale reste l'annale (dissected_exam), le numéro peut suivre un code de cours, deux feuilles du même numéro font choisir", async () => {
  type Titled = Exercise & { sheet: { title: string } };
  const [exam] = await seedSources(BOB, "PROG-1", [{ title: "examen-janvier-2026.pdf", type: "final", path: "annales/examen-janvier-2026.pdf", text: "Exercice 1 : Trier une liste.\nExercice 2 : Inverser une liste." }]);
  await seedSources(BOB, "PROG-1", [{ title: `serie-${exam}.md`, path: `series/serie-${exam}.md`, text: "Exercice 1 : Écrire f.\nExercice 2 : Écrire g." }]);
  assert.equal(out<Titled>(await call(bob, "get_exercise", { course: "PROG-1", sheet: String(exam), exercise: 1 })).sheet.title, "examen-janvier-2026");

  const [notes] = await seedSources(BOB, "PROG-1", [{ title: "notes-chapitre-2.md", type: "note", path: "notes/notes-chapitre-2.md", text: "Récursivité : un cas de base." }]);
  await seedSources(BOB, "PROG-1", [{ title: `CS-111 serie ${notes}.pdf`, path: `series/CS-111 serie ${notes}.pdf`, text: "Exercice 1 : Écrire fact(n).\nExercice 2 : Écrire fib(n)." }]);
  assert.equal(out<Titled>(await call(bob, "get_exercise", { course: "PROG-1", sheet: String(notes), exercise: 1 })).sheet.title, `CS-111 serie ${notes}`);

  const [slides] = await seedSources(BOB, "PROG-1", [{ title: "slides-semaine-3.pdf", type: "course_pdf", path: "cours/slides-semaine-3.pdf", text: "Tris : insertion, fusion." }]);
  await seedSources(BOB, "PROG-1", [
    { title: `serie${slides}_2025.pdf`, path: `series/serie${slides}_2025.pdf`, text: "Exercice 1 : Tri par insertion.\nExercice 2 : Tri fusion." },
    { title: `serie${slides}_2026.pdf`, path: `series/serie${slides}_2026.pdf`, text: "Exercice 1 : Tri rapide.\nExercice 2 : Tri par tas." },
  ]);
  const both = await call(bob, "get_exercise", { course: "PROG-1", sheet: String(slides), exercise: 1 });
  assert.equal(errorCode(both), "conflict", both.content?.[0]?.text);
  assert.match(both.content?.[0]?.text ?? "", new RegExp(`serie${slides}_2025.*serie${slides}_2026`));
});
