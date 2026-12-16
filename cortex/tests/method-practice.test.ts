/**
 * L'ENTRAÎNEMENT DEPUIS LE DOSSIER (phase 4, couche E : B20-B23) — par les outils MCP vus d'un vrai client
 * (jeton OAuth réel, PGlite), sans modèle : aucun appel ne part (moteur injoignable, aucune place de job).
 *
 * Verrouillé : le journal d'erreurs se classe par coût (compteur, puis récence) et l'exercice ciblé vise sa
 * règle la plus coûteuse par défaut ; `target` oriente l'examen blanc et l'exercice ciblé vers le journal
 * ou « ce qui tombe » ; la recherche du cours rend aussi les notes de l'étudiant (jamais celles d'un autre,
 * jamais une copie de conflit) ; le kit d'une page de révision ne contient un corrigé que pour un exercice
 * réussi ou révélé (D7) ; la cheat sheet est composée par la chaîne LaTeX, texte échappé, et n'est servie
 * qu'à son propriétaire.
 */
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { NextRequest } from "next/server";
import { focusOf } from "../lib/method/targets";
import { rankedRules } from "../lib/method/error-log";
import { themesOfWhatComesUp } from "../lib/method/what-comes-up";
import { typeForPath } from "../lib/method/note-format";

const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "cortex-practice-"));
const ENV: Record<string, string> = {
  CORTEX_DATA_DIR: DATA_DIR, DB_DRIVER: "postgres", DATABASE_URL: "pglite://memory", MCP_ENABLED: "1", AUTH_URL: "https://cortex.test",
  LLM_BASE_URL: "http://127.0.0.1:9/v1", MAX_GLOBAL_ASSIST_JOBS: "0", MAX_GLOBAL_JOBS: "0",
  // Moteur « disponible » (adresse posée) sans dépendre d'une CLI installée sur la machine (la CI n'en a pas) :
  // aucun appel n'est fait, les outils payants s'arrêtent au devis et l'adresse est morte.
  LLM_PROVIDER: "openai-compatible",
};
Object.assign(process.env, ENV);

const ISSUER = "https://cortex.test";
const MCP_URL = `${ISSUER}/mcp`;
const REDIRECT = "https://claude.ai/api/mcp/auth_callback";
const ALICE = "usr_alice_practice";
const BOB = "usr_bob_practice";
let alice: Client;
let bob: Client;
let COURSE = "";

const SOLUTION_1 = "Exercice 1 : Six couples favorables sur 36, la probabilité vaut 1/6 exactement.";
const SOLUTION_2 = "Exercice 2 : Par linéarité on trouve E[X] = 4.8 et Var(X) = 2.88.";

const LOG = [
  "# Journal d'erreurs",
  "- 2026-11-20 · Serie 3, ex. 2 — ✗ Var = np · ✓ np(1-p) · ⇒ Variance binomiale : np(1-p), pas np (×1)",
  "- 2026-11-22 · Serie 4, ex. 1 — ✗ P(A∩B) = P(A)P(B) · ✓ dépendants · ⇒ Vérifier l'indépendance avant de multiplier (×3)",
  "- 2026-11-25 · Serie 5, ex. 3 — ✗ ? · ✓ ? · ⇒ ? (×9)",
  "- 2026-11-28 · Serie 3, ex. 4 — ✗ oubli · ✓ support · ⇒ variance binomiale : NP(1-P), pas np (×2)",
].join("\n");

const WHAT_COMES_UP = [
  "# Ce qui tombe",
  "## Format",
  "- 3 exercices, 3 h",
  "## Pièges",
  "- **Conditionnement** sur un événement de probabilité nulle",
  "- Oublier le support d'une loi continue",
].join("\n");

before(async () => {
  delete process.env.CORTEX_USER;
  const { ensureCoursesLoaded } = await import("../lib/courses");
  await ensureCoursesLoaded();
  const { authRun } = await import("../db/auth-store");
  await authRun(`INSERT INTO users (id, email, name) VALUES (?,?,?)`, ALICE, "alice@example.com", "Alice");
  await authRun(`INSERT INTO users (id, email, name) VALUES (?,?,?)`, BOB, "bob@example.com", "Bob");
  alice = await mcp(ALICE);
  bob = await mcp(BOB);
  COURSE = out<{ course: { id: string } }>(await call(alice, "create_course", { name: "Probabilités", code: "PROB-1" })).course.id;
  out(await call(bob, "create_course", { name: "Algèbre", code: "ALG-1" }));
  await seedSources(ALICE, "PROB-1", [
    { title: "Serie 3 2026", text: "Exercice 1 : On lance un dé deux fois. Probabilité d'une somme égale à 7 ?\nExercice 2 : Soit X de loi binomiale B(12, 0.4). Calculer E[X] et Var(X)." },
    { title: "Serie 3 2026 corrige", text: [SOLUTION_1, SOLUTION_2].join("\n") },
    { title: "Cours 4 lois discrètes", text: "La loi binomiale compte les succès de n épreuves de Bernoulli indépendantes ; son espérance vaut n p." },
  ]);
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
const errorCode = (r: ToolResult) => (r._meta?.["com.cortexexam/error"] as { code?: string } | undefined)?.code;
const out = <T>(r: ToolResult) => { assert.equal(r.isError, undefined, r.content?.[0]?.text); return r.structuredContent as T; };
const note = (p: string, body: string) => `---\nmatiere: PROB-1\ntype: ${typeForPath(p)}\nsemaine: -\nmaj: 2026-12-01\n---\n\n${body}\n`;
const sync = (client: Client, course: string, files: Record<string, string>) =>
  call(client, "sync_course", { course, files: Object.entries(files).map(([p, body]) => ({ path: p, content: note(p, body) })) });

/** Feuilles du cours telles que l'ingestion réelle les laisse : type « serie », une page = un item indexé. */
async function seedSources(user: string, course: string, docs: Array<{ title: string; text: string }>): Promise<void> {
  const { inCourseOf } = await import("../lib/mcp/courses");
  const { q } = await import("../db/q");
  const { indexItemForSearch } = await import("../lib/search");
  await inCourseOf(user, course, async () => {
    await q.ensureTable("sources");
    await q.ensureTable("items");
    for (const d of docs) {
      const type = d.title.startsWith("Cours") ? "lecture" : d.title.startsWith("Final") ? "final" : "serie";
      const sid = Number(await q.insert(`INSERT INTO sources (type, title, path, year, recency_weight) VALUES (?,?,?,?,1)`, type, d.title, `series/${d.title}.pdf`, null));
      const iid = await q.insert(`INSERT INTO items (source_id, type, title, text) VALUES (?,?,?,?)`, sid, "page", d.title, d.text);
      await indexItemForSearch(iid, sid, d.title, d.text);
    }
  });
}

test("journal d'erreurs : classé par coût, règles identiques additionnées, lignes sans règle ou hors liste ignorées", () => {
  const rules = rankedRules(LOG);
  assert.deepEqual(rules.map((r) => [r.rule, r.count]), [
    ["Variance binomiale : np(1-p), pas np", 3],
    ["Vérifier l'indépendance avant de multiplier", 3],
  ], "×1 + ×2 de la même règle = 3, et à coût égal la plus récente d'abord");
  assert.equal(rules[1].where, "Serie 4, ex. 1");
  assert.deepEqual(rankedRules("- 2026-12-01 · Feuille, ex. 1 — ✗ a · ✓ b · ⇒ Poser le support"), [{ rule: "Poser le support", count: 1, where: "Feuille, ex. 1", line: 0 }]);
  // Le modèle du kit « journal d'erreurs » cite le format dans un titre : ce n'est pas une règle.
  assert.deepEqual(rankedRules("# Journal\n## Entrées (✗ écrit · ✓ attendu · ⇒ règle (×N))\nUn paragraphe ⇒ pas une entrée"), []);
});

test("ce qui tombe : les pièges et les sections de l'étudiant, jamais le format", () => {
  assert.deepEqual(themesOfWhatComesUp(WHAT_COMES_UP), ["Conditionnement sur un événement de probabilité nulle", "Oublier le support d'une loi continue"]);
  assert.deepEqual(themesOfWhatComesUp(`${WHAT_COMES_UP}\n## Mes ajouts\n- Les fonctions génératrices`).at(-1), "Les fonctions génératrices");
});

test("focus : des thèmes entiers dans la limite, seul un premier thème trop long est coupé", () => {
  assert.equal(focusOf(["aaa", "bbb", "ccc"], 8), "aaa; bbb");
  assert.equal(focusOf(["x".repeat(20)], 10), `${"x".repeat(9)}…`);
  assert.equal(focusOf([], 10), null);
});

test("target sans note synchronisée : refus clair qui renvoie à sync_course", async () => {
  for (const tool of ["generate_drill", "generate_mock_exam"]) {
    const r = await call(alice, tool, { course: "PROB-1", target: "error_log", format: tool === "generate_mock_exam" ? "mcq" : undefined });
    assert.equal(errorCode(r), "invalid_input", tool);
    assert.match(r.content?.[0]?.text ?? "", /sync_course/);
  }
});

type Drill = { concept: string };
type Mock = { focus: string | null };

test("exercice ciblé et examen blanc visent le journal (par défaut) ou « ce qui tombe » (target)", async () => {
  out(await sync(alice, "PROB-1", { "notes/journal-erreurs.md": LOG, "notes/ce-qui-tombe.md": WHAT_COMES_UP }));
  assert.equal(out<Drill>(await call(alice, "generate_drill", { course: "PROB-1" })).concept, "Variance binomiale : np(1-p), pas np", "sans concept : la règle la plus coûteuse");
  assert.equal(out<Drill>(await call(alice, "generate_drill", { course: "PROB-1", target: "what_comes_up" })).concept, "Conditionnement sur un événement de probabilité nulle");
  assert.equal(out<Drill>(await call(alice, "generate_drill", { course: "PROB-1", concept: "Loi de Poisson", target: "error_log" })).concept, "Loi de Poisson", "un concept explicite gagne");

  const mock = out<Mock>(await call(alice, "generate_mock_exam", { course: "PROB-1", format: "mcq", exercise_count: 5, target: "error_log" }));
  assert.equal(mock.focus, "Variance binomiale : np(1-p), pas np; Vérifier l'indépendance avant de multiplier");
  const both = out<Mock>(await call(alice, "generate_mock_exam", { course: "PROB-1", format: "mcq", exercise_count: 5, focus: "lois discrètes", target: "what_comes_up" }));
  assert.equal(both.focus, "lois discrètes, Conditionnement sur un événement de probabilité nulle; Oublier le support d'une loi continue");
  assert.equal(out<Mock>(await call(alice, "generate_mock_exam", { course: "PROB-1", format: "mcq", exercise_count: 5 })).focus, null, "sans target, l'examen reste fidèle au format");
});

type Search = { hits: Array<{ source_type: string; source_title: string; snippet: string }> };
const isNote = (h: { source_title: string }) => h.source_title.endsWith(".md");

test("recherche : les notes de l'étudiant après le cours, jamais celles d'un autre ni une copie de conflit", async () => {
  out(await sync(alice, "PROB-1", { "fiches/loi-binomiale.md": "# Loi binomiale\nVariance de la binomiale : n p (1 - p). Espérance n p." }));
  // Une copie de conflit (sync_course la crée quand le dossier et la copie divergent) qui contient les mêmes mots.
  const { inCourseOf } = await import("../lib/mcp/courses");
  const { q } = await import("../db/q");
  await inCourseOf(ALICE, "PROB-1", () => q.run(
    `UPDATE course_notes SET path = 'fiches/loi-binomiale.conflit-2026-12-01.md', type = 'conflit', content = 'binomiale espérance (ancienne version)', text_norm = NULL WHERE path = 'notes/journal-erreurs.md'`,
  ));
  const r = out<Search>(await call(alice, "search_course_materials", { course: "PROB-1", query: "binomiale espérance" }));
  const notes = r.hits.filter(isNote);
  assert.deepEqual(notes.map((h) => h.source_title), ["fiches/loi-binomiale.md"], "la copie de conflit n'est pas rendue");
  assert.doesNotMatch(notes[0].snippet, /matiere:/, "l'en-tête YAML n'est pas un extrait");
  assert.equal(r.hits[0].source_title, "Cours 4 lois discrètes", "le cours d'abord");
  out(await sync(alice, "PROB-1", { "notes/journal-erreurs.md": LOG }));
  const other = out<Search>(await call(bob, "search_course_materials", { course: "ALG-1", query: "binomiale espérance" }));
  assert.equal(other.hits.filter(isNote).length, 0);
});

type Kit = {
  path: string; header: string; template: string; guide: string;
  material: Array<{ kind: string; source: string; text: string }>;
  exercises: Array<{ n: number; solution: string | null; status: string }> | null;
  error_log: Array<{ rule: string; count: number }>;
};

test("kit d'une page : chemin et en-tête B5, matière du cours sans corrigé, top du journal", async () => {
  const box = out<Kit>(await call(alice, "build_revision_page", { course: "PROB-1", format: "box", topic: "loi binomiale" }));
  assert.equal(box.path, "fiches/box-loi-binomiale.md");
  assert.match(box.header, /^---\nmatiere: PROB-1\ntype: fiche\nsemaine: -\nmaj: \d{4}-\d{2}-\d{2}\n---$/);
  assert.ok(box.template.startsWith(box.header));
  assert.match(box.guide, /box/i);
  assert.ok(box.material.some((m) => /Bernoulli/.test(m.text)), "le passage du cours");
  assert.ok(!JSON.stringify(box.material).includes("4.8") && !JSON.stringify(box.material).includes("1/6"), "jamais un corrigé de feuille");
  assert.deepEqual(box.error_log.map((e) => e.count), [3, 3]);
  assert.equal(errorCode(await call(alice, "build_revision_page", { course: "PROB-1", format: "visualiser" })), "invalid_input", "le sujet manque");
});

test("D7 : le kit cours + méthodes montre les annales sans leur corrigé, ni séparé ni intégré", async () => {
  await seedSources(ALICE, "PROB-1", [
    { title: "Final 2024", text: "Exercice 1 : Soit X de loi binomiale B(10, 0.3). Calculer la variance de X.\nSolution : Var(X) = 2.1 exactement." },
    { title: "Final 2024 solutions", text: "Exercice 1 : la variance de la loi binomiale vaut 2.1 exactement, par np(1-p)." },
  ]);
  const kit = out<Kit>(await call(alice, "build_revision_page", { course: "PROB-1", format: "lecture_methods", chapter: "loi binomiale variance" }));
  const exams = kit.material.filter((m) => m.kind === "past_exam");
  assert.ok(exams.some((m) => m.source === "Final 2024" && /B\(10, 0\.3\)/.test(m.text)), "l'énoncé de l'annale");
  assert.ok(!exams.some((m) => m.source === "Final 2024 solutions"), "jamais le corrigé d'annale");
  assert.ok(!JSON.stringify(kit.material).includes("2.1 exactement"), "ni la solution intégrée à l'énoncé");
});

test("une page qui existe déjà se met à jour sur place (D3) ; une page neuve s'écrit", async () => {
  const log = out<Kit & { next_step: string }>(await call(alice, "build_revision_page", { course: "PROB-1", format: "error_log" }));
  assert.match(log.next_step, /already exists[\s\S]*update it in place, keeping every entry/);
  const fresh = out<Kit & { next_step: string }>(await call(alice, "build_revision_page", { course: "PROB-1", format: "box", topic: "inégalité de Markov" }));
  assert.match(fresh.next_step, /^Write the page at fiches\/box-inegalite-de-markov\.md/);
});

test("D7 : le corrigé commenté ne contient un corrigé qu'après réussite ou révélation", async () => {
  const leaks = (v: unknown) => ["4.8", "2.88", "1/6 exactement"].filter((s) => JSON.stringify(v).includes(s));
  const before = out<Kit>(await call(alice, "build_revision_page", { course: "PROB-1", format: "commented_solution", sheet: "Serie 3 2026" }));
  assert.equal(before.path, "series/serie-3-2026-corrige-commente.md");
  assert.deepEqual(before.exercises?.map((e) => [e.n, e.status, e.solution]), [[1, "not_attempted", null], [2, "not_attempted", null]]);
  assert.deepEqual(leaks(before), []);

  // Exercice 2 : une tentative, puis le corrigé révélé (compté raté) → il entre dans le kit, pas l'exercice 1.
  const { inCourseOf } = await import("../lib/mcp/courses");
  const { q } = await import("../db/q");
  const sheet = await inCourseOf(ALICE, "PROB-1", () => q.get<{ id: number }>(`SELECT id FROM sources WHERE title = 'Serie 3 2026'`));
  await inCourseOf(ALICE, "PROB-1", () => q.run(`INSERT INTO exercise_attempts (sheet_id, n, kind, answer) VALUES (?, 2, 'attempt', 'np')`, sheet!.id));
  out(await call(alice, "reveal_solution", { course: "PROB-1", sheet: "Serie 3 2026", exercise: 2 }));
  const after = out<Kit>(await call(alice, "build_revision_page", { course: "PROB-1", format: "commented_solution", sheet: "Serie 3 2026" }));
  assert.equal(after.exercises?.[0].solution, null);
  assert.equal(after.exercises?.[1].status, "revealed");
  assert.match(after.exercises?.[1].solution ?? "", /4\.8/);
  assert.deepEqual(leaks(after.exercises?.[0]), []);

  // Exercice 1 sauté : le kit le dit « skipped » (jamais fait), et son corrigé reste fermé (D7).
  out(await call(alice, "skip_exercise", { course: "PROB-1", sheet: "Serie 3 2026", exercise: 1 }));
  const skipped = out<Kit>(await call(alice, "build_revision_page", { course: "PROB-1", format: "commented_solution", sheet: "Serie 3 2026" }));
  assert.deepEqual(skipped.exercises?.map((e) => [e.n, e.status]), [[1, "skipped"], [2, "revealed"]]);
  assert.equal(skipped.exercises?.[0].solution, null);
  assert.deepEqual(leaks(skipped.exercises?.[0]), []);
  out(await call(alice, "skip_exercise", { course: "PROB-1", sheet: "Serie 3 2026", exercise: 1, skip: false }));

  const dissected = out<Kit>(await call(alice, "build_revision_page", { course: "PROB-1", format: "dissected_exam", sheet: "Serie 3 2026", exercise: 1 }));
  assert.equal(dissected.path, "annales/serie-3-2026-ex1-dissequee.md");
  assert.deepEqual(leaks(dissected), []);
});

test("kit de la cheat sheet : les fiches de l'étudiant et ce qui tombe, pour itérer", async () => {
  const kit = out<Kit>(await call(alice, "build_revision_page", { course: "PROB-1", format: "cheat_sheet" }));
  assert.equal(kit.path, "fiches/cheat-sheet.md");
  assert.ok(kit.material.some((m) => m.kind === "student_fiche" && m.source === "fiches/loi-binomiale.md"));
  assert.ok(kit.material.some((m) => m.kind === "what_comes_up" && /support/.test(m.text)));
});

test("cheat sheet : le texte est échappé, la garde passe, et un LaTeX brut ne devient jamais une commande", async () => {
  const { cheatSheetTex } = await import("../lib/method/cheat-sheet");
  const { parseMarkdown } = await import("../lib/method/md-blocks");
  const { assertTexSafe } = await import("../lib/tex-guard");
  const tex = cheatSheetTex(parseMarkdown("# T\n\\input{/etc/passwd} \\write18{ls} 100 % & _ #\n\n$\\immediate\\write18{x}$ et $E[X] = np$"), "Fiche", "2026-12-02");
  assertTexSafe(tex);
  assert.doesNotMatch(tex, /\\input\{\/etc/);
  assert.doesNotMatch(tex, /(^|[^\\])\\write18/);
  assert.match(tex, /\$E\[X\] = np\$/, "une formule sûre reste une formule");
});

test("cheat sheet : un échec de composition compte dans le quota du jour et ne renvoie rien du compilateur", async () => {
  const { inCourseOf } = await import("../lib/mcp/courses");
  const { examsDir } = await import("../lib/paths");
  const { CHEAT_SHEETS_PER_DAY } = await import("../lib/method/cheat-sheet");
  const { today } = await import("../lib/method/note-format");
  const { q } = await import("../db/q");
  // Un fichier à la place du dossier des PDF : la composition échoue à coup sûr, avec ou sans tectonic.
  const dir = await inCourseOf(ALICE, "PROB-1", async () => examsDir());
  const aside = fs.existsSync(dir) ? `${dir}.aside` : null;
  if (aside) fs.renameSync(dir, aside);
  fs.mkdirSync(path.dirname(dir), { recursive: true });
  fs.writeFileSync(dir, "pas un dossier");
  try {
    await inCourseOf(ALICE, "PROB-1", async () => {
      await q.ensureTable("cheat_sheets");
      for (let i = 1; i < CHEAT_SHEETS_PER_DAY; i++) await q.insert(`INSERT INTO cheat_sheets (title, created_at) VALUES ('ancienne', ?)`, `${today()} 00:00:00`);
    });
    const failed = await call(alice, "render_cheat_sheet", { course: "PROB-1", markdown: "# Lois\n- $E[X] = np$" });
    assert.equal(failed.isError, true);
    assert.match(failed.content?.[0]?.text ?? "", /could not be composed/);
    assert.doesNotMatch(JSON.stringify(failed), /EEXIST|ENOTDIR|compilation|\/u\/|exams/, "ni chemin ni message du compilateur");
    assert.equal(errorCode(await call(alice, "render_cheat_sheet", { course: "PROB-1", markdown: "# Lois" })), "quota_exceeded", "la tentative ratée a compté");
  } finally {
    fs.rmSync(dir, { force: true });
    if (aside) fs.renameSync(aside, dir);
    await inCourseOf(ALICE, "PROB-1", () => q.run(`DELETE FROM cheat_sheets`));
  }
});

test("cheat sheet en PDF : servie à son propriétaire seulement (sauté sans tectonic)", async (t) => {
  const { texAvailable } = await import("../lib/exam-latex");
  if (!texAvailable()) return t.skip("tectonic/pdflatex absent");
  const r = out<{ cheat_sheet_id: number; pdf_url: string }>(await call(alice, "render_cheat_sheet", { course: "PROB-1", markdown: "# Lois\n- $E[X] = np$\n- Var : $np(1-p)$" }));
  const file = `fiche-${r.cheat_sheet_id}.pdf`;
  assert.equal(r.pdf_url, `https://cortex.test/exam/${file}?course=${encodeURIComponent(COURSE)}`);
  const { GET } = await import("../app/exam/[file]/route");
  process.env.AUTH_ENABLED = "1";
  try {
    const as = (user: string) => GET(new NextRequest(`http://cortex.test/exam/${file}?course=${COURSE}`, { headers: { "x-cortex-user": user } }), { params: Promise.resolve({ file }) });
    const mine = await as(ALICE);
    assert.equal(mine.status, 200);
    assert.equal(Buffer.from(await mine.arrayBuffer()).subarray(0, 4).toString(), "%PDF");
    assert.notEqual((await as(BOB)).status, 200, "un autre compte ne lit pas la fiche");
  } finally {
    delete process.env.AUTH_ENABLED;
  }
});
