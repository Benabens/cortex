/**
 * LA SYNCHRO D'UN COURS DE BOUT EN BOUT (chantier du 21/12/2026) — un seul dossier, sur le disque, rangé comme celui
 * d'un vrai cours : son nom ne dit pas le cours, les fichiers de faiblesses portent les noms de l'étudiant, des
 * annales au nom collé traînent dans `series/`, le livre d'exercices pèse 14 Mo. Contenu fictif.
 *
 *   a. l'app lit ce dossier tel quel et montre les faiblesses et la liste « à revoir » ;
 *   b. l'assistant (vrai client MCP) fait la synchro légère : la page de révision a la liste entière ; start_session
 *      tient sous son plafond pour tous les rôles, avec les consignes de cortex push ;
 *   c. la vraie commande `cortex push` envoie le lot, coupée au milieu des 14 Mo puis reprise ; relancée, rien ne part ;
 *   d. la vraie ingestion : midterm et final comptés comme annales ; après la préparation, un examen blanc reçoit un
 *      passage du livre.
 *
 * Aucun appel payant : le modèle est un serveur local qui garde les prompts. Base : un vrai Postgres quand
 * CORTEX_TEST_PG_URL est posée (`npm run ci:local`), SQLite sinon (l'ingestion est un autre processus : pas de PGlite).
 */
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import type { Client } from "@modelcontextprotocol/client";
import { NextRequest } from "next/server";
import type { DirHandle, FileHandle } from "../lib/ux/local-file";
import { ingest } from "./helpers/ingest-course";
import { callTool, mcpClient, toolOut } from "./helpers/mcp-client";
import { imagePdf, textPdf } from "./helpers/pdf";
import { sha, tokenOf } from "./helpers/push";
import { runCli, startPushServer, type PushServer } from "./helpers/push-cli";

const PG_BASE = process.env.CORTEX_TEST_PG_URL ?? "";
const REAL_PG = (() => { try { return /test/i.test(new URL(PG_BASE).pathname); } catch { return false; } })();
const DB = `cortextest_synchro_${process.pid}`;
const TMP = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "cortex-synchro-")));
const ENV: Record<string, string> = {
  CORTEX_DATA_DIR: path.join(TMP, "data"), MCP_ENABLED: "1", AUTH_URL: "https://cortex.test", PUSH_ENABLED: "1", CORTEX_LOCAL_FOLDER: "1",
  LLM_PROVIDER: "openai-compatible", LLM_API_KEY: "test", LLM_MODEL_OPUS: "simule", LLM_MODEL_SONNET: "simule", LLM_MODEL_HAIKU: "simule", LLM_MAX_RETRIES: "0",
  MAX_GLOBAL_JOBS: "0", MAX_GLOBAL_ASSIST_JOBS: "0", MCP_RATE_LIMIT_PER_MIN: "unlimited",
  ...(REAL_PG ? { DB_DRIVER: "postgres", DATABASE_URL: (() => { const u = new URL(PG_BASE); u.pathname = `/${DB}`; return u.toString(); })() } : { DB_DRIVER: "sqlite" }),
};
Object.assign(process.env, ENV);

const EVA = "usr_eva_synchro";
const HOME = path.join(TMP, "home");
const FOLDER = path.join(HOME, "Documents", "OrgaMachines");
/** Une phrase que seul le livre de 14 Mo contient. */
const WITNESS = "Le protocole Zorvaline marque une ligne partagee en etat Quillon";
/** La notion que la préparation (modèle simulé) en tire : elle ne reprend pas la phrase. */
const NOTION = "Cohérence de cache (protocole Zorvaline)";
const LAST_LINE = "dernière ligne témoin de la liste";
const MIB = 1024 * 1024;

const FAIBLESSES = "# Mes faiblesses\n\n## Pipeline\n- Oublier la bulle après un chargement (×3)\n- Confondre index et étiquette du cache\n";
const A_REVOIR = (() => {
  let s = "# À revoir avant l'examen\n";
  for (let i = 1; s.length < 13_000; i++) s += `\n## Partie ${i}\n- Exceptions et interruptions, cas ${i} : à refaire à la main\n- Mémoire virtuelle, défaut de page ${i}\n`;
  return `${s}\n- ${LAST_LINE}\n`;
})();
const NOTES: Record<string, string> = {
  "README.md": "# Organisation du dossier\nCarte du dossier.\n",
  "notes/avancement.md": "# Avancement\n\n## 2026-12-10\n- Fait : 1a\n- Ensuite : 1b, ex. 2\n",
  "notes/faiblesses.md": FAIBLESSES,
  "notes/A-REVOIR-AVANT-EXAM.md": A_REVOIR,
  "notes/cours-1a.md": "# 1a\nReprésentation des nombres.\n",
  "series/README.md": "# Séries\n",
};
/** Le livre d'exercices : six pages de texte entre sept pages scannées ; 14 Mo d'images, comme le vrai. */
const book = () => imagePdf(Array.from({ length: 7 }, (_, i) => [
  { width: 1450, height: 1450, pixels: crypto.randomBytes(1450 * 1450) },
  ...(i < 6 ? [{ text: `Exercice ${i + 1}. ${WITNESS} numero ${i + 1}. Justifier la transition.` }] : []),
]).flat());
const PDFS: Record<string, Buffer> = {
  "annales/PartieI/Final 2019.pdf": textPdf("Final 2019. Question 1. Decrire le pipeline."),
  "series/OrgaMachinesMidterm2024.pdf": textPdf("Midterm 2024. Question 1. Coder une boucle."),
  "series/OrgaMachinesFinal2024.pdf": textPdf("Final 2024. Question 1. Calculer un index de cache."),
  "series/Feuille_ISA.pdf": textPdf("Feuille ISA. Exercice 1. Lire un registre."),
  "series/Livre_exercices.pdf": book(),
  "cours/2025-2026/1a. Nombres.pdf": textPdf("Cours 1a. Les nombres en complement a deux."),
  "ressources/livres/Manuel.pdf": textPdf("Un manuel trouve ailleurs."),
};

let server: PushServer;
let llm: http.Server;
let eva: Client;
let course = "";
const prompts: string[] = [];
const ingests: string[] = [];

async function admin(sql: string): Promise<void> {
  const postgres = (await import("postgres")).default;
  const c = postgres(PG_BASE, { max: 1, onnotice: () => {} });
  try { await c.unsafe(sql); } finally { await c.end(); }
}
async function inCourse<T>(fn: () => Promise<T>): Promise<T> {
  const { runWithUser } = await import("../db/context");
  const { runWithCourse } = await import("../db/client");
  return runWithUser(EVA, () => runWithCourse(course, fn));
}
/** Le dossier du disque sous la forme que `showDirectoryPicker` donne au navigateur. */
const picked = (dir: string): DirHandle => ({
  kind: "directory", name: path.basename(dir),
  values: async function* (): AsyncGenerator<DirHandle | FileHandle> {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const abs = path.join(dir, e.name);
      yield e.isDirectory() ? picked(abs) : { kind: "file", name: e.name, getFile: async () => new File([fs.readFileSync(abs)], e.name, { lastModified: fs.statSync(abs).mtimeMs }) };
    }
  },
});
const asEva = (url: string, body?: unknown) => new NextRequest(`https://cortex.test${url}`, {
  method: body ? "POST" : "GET", headers: { "x-cortex-user": EVA, "content-type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}),
});

/** Question composée valable rendue par le modèle simulé ; `n` la distingue des autres. */
const question = (n: number) => ({
  title: `Machine ${n}`, scenario: `Un atelier compare la machine ${n} et ses ${n + 3} unités.`,
  parts: [
    { kind: "scq", prompt: `Quel composant limite la machine ${n} ?`, code: "", options: ["La mémoire partagée", "Le banc de registres", "Le décodeur", "Le bus externe"], correct: 0, answer: "", criteria: [], points: 1, explanation: "Le cours le montre." },
    { kind: "short", prompt: `Expliquer en deux phrases le rôle de l'unité ${n}.`, code: "", options: [], correct: -1, answer: "Elle ordonne les accès.", criteria: [{ label: "Nomme les accès", points: 1 }, { label: "Dit l'ordre", points: 1 }], points: 2, explanation: "" },
    { kind: "scq", prompt: `Que devient la ligne écrite par l'unité ${n} ?`, code: "", options: ["Elle change d'état", "Elle est dupliquée", "Elle est ignorée", "Elle est compressée"], correct: 0, answer: "", criteria: [], points: 1, explanation: "Le cours le montre." },
  ],
});

before(async () => {
  delete process.env.CORTEX_USER;
  if (REAL_PG) await admin(`CREATE DATABASE "${DB}"`);
  for (const [rel, data] of Object.entries({ ...NOTES, ...PDFS })) {
    fs.mkdirSync(path.dirname(path.join(FOLDER, rel)), { recursive: true });
    fs.writeFileSync(path.join(FOLDER, rel), data);
  }
  llm = http.createServer((req, res) => {
    let body = "";
    req.on("data", (c) => { body += c; });
    req.on("end", () => {
      const prompt = (JSON.parse(body) as { messages: { content: unknown }[] }).messages.map((m) => (typeof m.content === "string" ? m.content : JSON.stringify(m.content))).join("\n");
      prompts.push(prompt);
      // La carte d'examen rend la notion du livre SEULEMENT si le texte du livre lui est parvenu.
      const reply = /CARTE D'EXAMEN/.test(prompt) ? { topics: [{ label: NOTION, method: "suivre les états d'une ligne", category: "Mémoire", exam_weight: 100, exam_count: 0, source: "serie" }].filter(() => prompt.includes(WITNESS)) }
        : /"parts"/.test(prompt) && /"scenario"/.test(prompt) ? question(prompts.length) : {};
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(reply) }, finish_reason: "stop" }], usage: { prompt_tokens: 10, completion_tokens: 10 } }));
    });
  });
  await new Promise<void>((r) => llm.listen(0, "127.0.0.1", r));
  process.env.LLM_BASE_URL = `http://127.0.0.1:${(llm.address() as AddressInfo).port}/v1`;

  const { ensureCoursesLoaded, reloadCourses } = await import("../lib/courses");
  await ensureCoursesLoaded();
  const { setStatfsForTests } = await import("../lib/storage-quota");
  setStatfsForTests(() => ({ free: 100 * 1024 ** 3, total: 200 * 1024 ** 3 }));
  // Une vraie ligne de job, sans processus détaché : le test lance lui-même le vrai script d'ingestion.
  const { setIngestStarterForTests } = await import("../lib/method/upload");
  setIngestStarterForTests(async (id) => {
    const { createJob } = await import("../lib/jobs");
    await createJob("ingest");
    ingests.push(id);
    return "started";
  });
  const { authRun } = await import("../db/auth-store");
  await authRun(`INSERT INTO users (id, email, name) VALUES (?,?,?)`, EVA, "eva@example.com", "Eva");
  const { buildCourseRow } = await import("../lib/course-create");
  const { insertCourse } = await import("../db/courses-store");
  const row = buildCourseRow({ name: "Architecture des ordinateurs", code: "INF-210", language: "fr", examFormat: { kind: "composite", questionCount: 5 } }, EVA);
  await insertCourse(row);
  await reloadCourses();
  course = row.id;
  eva = await mcpClient(EVA);
  server = await startPushServer();
});

after(async () => {
  await eva?.close();
  await server?.close();
  llm?.closeAllConnections();
  llm?.close();
  const { setStatfsForTests } = await import("../lib/storage-quota");
  setStatfsForTests(null);
  const { setIngestStarterForTests } = await import("../lib/method/upload");
  setIngestStarterForTests(null);
  if (REAL_PG) {
    const { closePostgres } = await import("../db/driver-postgres");
    await closePostgres();
    await admin(`DROP DATABASE IF EXISTS "${DB}" WITH (FORCE)`);
  }
  for (const k of [...Object.keys(ENV), "LLM_BASE_URL"]) delete process.env[k];
  fs.rmSync(TMP, { recursive: true, force: true });
});

test("a. l'app lit le dossier tel quel : faiblesses classées, liste « à revoir » entière, tous les PDF avec leur catégorie", async () => {
  const { localFolderView, readCourseFolder, sendPlan } = await import("../lib/local-folder");
  const folder = await readCourseFolder(picked(FOLDER));
  assert.deepEqual([folder.name, folder.notes.length, folder.truncated], ["OrgaMachines", Object.keys(NOTES).length, false]);
  const weak = localFolderView(folder, "notes/faiblesses.md").file;
  assert.deepEqual(weak?.rules?.map((r) => [r.rule, r.count]), [["Oublier la bulle après un chargement", 3], ["Confondre index et étiquette du cache", 1]]);
  const review = localFolderView(folder, "notes/A-REVOIR-AVANT-EXAM.md");
  assert.ok(review.notes.find((n) => n.path === "notes/A-REVOIR-AVANT-EXAM.md")?.key, "rangée avec les notes clés");
  assert.ok(JSON.stringify(review.file?.blocks).includes(LAST_LINE), "jusqu'à la dernière ligne");
  const category = Object.fromEntries(sendPlan(folder.sources, []).map((s) => [s.path, s.category]));
  assert.deepEqual(category, {
    "annales/PartieI/Final 2019.pdf": "past_exam", "series/OrgaMachinesMidterm2024.pdf": "past_exam", "series/OrgaMachinesFinal2024.pdf": "past_exam",
    "series/Feuille_ISA.pdf": "exercises", "series/Livre_exercices.pdf": "exercises", "cours/2025-2026/1a. Nombres.pdf": "lecture", "ressources/livres/Manuel.pdf": "notes",
  });
  const { POST } = await import("../app/api/notes/local/route");
  assert.equal((await POST(asEva(`/api/notes/local?course=${course}`, { files: folder.notes.length }))).status, 200);
});

test("b. la synchro légère ne copie que trois fichiers, et la page de révision a la liste entière", async () => {
  type Sync = { stored: string[]; to_send?: string[]; rejected: Array<{ path: string; code: string }> };
  const light = ["notes/A-REVOIR-AVANT-EXAM.md", "notes/avancement.md", "notes/faiblesses.md"];
  const plan = toolOut<Sync>(await callTool(eva, "sync_course", { course: "INF-210", files: Object.entries(NOTES).map(([p, c]) => ({ path: p, hash: sha(c) })) }));
  assert.deepEqual([...plan.to_send!].sort(), light);
  assert.deepEqual([...new Set(plan.rejected.map((r) => r.code))], ["local_only"], "le reste ne quitte pas l'ordinateur");
  const sent = toolOut<Sync>(await callTool(eva, "sync_course", { course: "INF-210", files: light.map((p) => ({ path: p, content: NOTES[p] })) }));
  assert.deepEqual([...sent.stored].sort(), light);

  const { GET } = await import("../app/api/revision/route");
  const page = (await (await GET(asEva(`/api/revision?course=${course}`))).json()) as { to_review: { path: string; chars: number; blocks: unknown[] } | null };
  assert.equal(page.to_review?.path, "notes/A-REVOIR-AVANT-EXAM.md");
  assert.equal(page.to_review?.chars, A_REVOIR.trim().length);
  assert.ok(JSON.stringify(page.to_review?.blocks).includes(LAST_LINE));
  const weak = toolOut<{ from_notes?: { path: string; total: number } | null }>(await callTool(eva, "get_weak_points", { course: "INF-210" }));
  assert.deepEqual([weak.from_notes?.path, weak.from_notes?.total], ["notes/faiblesses.md", 2]);
});

test("b. start_session tient sous son plafond sur un cours rempli comme un vrai, pour chaque rôle, avec les consignes de cortex push", async (t) => {
  // Le pire cas permis : 70 notes déjà copiées, un avancement et une fiche à leur plafond, le préréglage de l'établissement, dix cours.
  const { buildCourseRow } = await import("../lib/course-create");
  const { insertCourse } = await import("../db/courses-store");
  const { reloadCourses } = await import("../lib/courses");
  for (let i = 1; i <= 9; i++) await insertCourse(buildCourseRow({ name: `Matière fictive numéro ${i}`, code: `FIC-${100 + i}`, language: "fr" }, EVA));
  await reloadCourses();
  const files = [
    { path: "notes/avancement.md", content: `# Avancement\n\n## 2026-12-12 — lecture\n**Next**: 1b, ex. 2\n**Done**: ${"« partie » relue, \"exercices\" refaits ; ".repeat(110)}\n` },
    ...Array.from({ length: 70 }, (_, i) => ({ path: `cours/2025-2026/semaine-${i + 1}/notes-du-cours-partie-${i + 1}a.md`, content: `# Partie ${i + 1}a\nPipeline et caches.\n` })),
  ];
  for (let i = 0; i < files.length; i += 20) toolOut(await callTool(eva, "sync_course", { course: "FIC-101", files: files.slice(i, i + 20) }));
  const d = (key: string, value: string) => ({ key, value, provenance: "declared" });
  const long = "mode d'emploi noté par l'étudiant ".repeat(17);
  toolOut(await callTool(eva, "update_student_profile", { changes: [
    d("student.university", "EPFL"), d("tech.local_folder", "~/Documents/Cours/OrgaMachines"), d("courses.fic.name", "Matière fictive numéro 1"), d("courses.fic.cortex_course", "FIC-101"),
    ...["exam.grading", "exam.penalty", "exam.allowed_documents", "exam.calculator", "exam.rules", "sources.archive", "sources.forum", "sources.collected", "lectures_schedule", "exercises_schedule"].map((k) => d(`courses.fic.${k}`, long)),
  ] }));
  const { POST } = await import("../app/api/notes/local/route");
  const { getProfile } = await import("../lib/method/profile");
  assert.ok(Object.keys((await getProfile(EVA)).fields).length >= 13);
  const filled = (await import("../lib/courses")).activeCoursesOf(EVA).find((c) => c.examCode === "FIC-101")!;
  assert.equal((await POST(asEva(`/api/notes/local?course=${filled.id}`, { files: files.length }))).status, 200);

  const { MAX_RESULT_CHARS } = await import("../lib/mcp/content");
  type Session = { instructions: string; progress: string | null; files: unknown[]; files_total: number; sync_only: string[] | null; courses: unknown[] };
  for (const role of ["orchestrator", "lecture", "exercises", "preparer", "onboarding"]) for (const at of ["FIC-101", null]) {
    const r = await callTool(eva, "start_session", { role, ...(at ? { course: at } : {}) });
    const s = toolOut<Session>(r);
    const size = Math.max(r.content![0].text!.length, JSON.stringify(r.structuredContent).length);
    t.diagnostic(`${role}${at ? "" : ", sans cours"} : ${size} caractères sur ${MAX_RESULT_CHARS}, ${s.files.length} fichiers listés`);
    assert.ok(size <= MAX_RESULT_CHARS, `${role} : ${size}`);
    assert.match(s.instructions, /cortex push/, role);
    if (!at) { assert.equal(s.courses.length, 10); continue; }
    assert.deepEqual(s.sync_only, ["notes/avancement.md", "notes/journal-erreurs.md", "notes/a-revoir.md"]);
    assert.ok(s.progress && s.files.length > 0, role);
    assert.equal(s.files_total, files.length, "le compte dit combien de fichiers ne sont pas listés");
  }
  const own = toolOut<Session>(await callTool(eva, "start_session", { role: "lecture", course: "INF-210" }));
  assert.deepEqual(own.sync_only, ["notes/avancement.md", "notes/faiblesses.md", "notes/A-REVOIR-AVANT-EXAM.md"], "sous leurs vrais noms");
});

type Pushed = { exit_code: number; sent: number; unchanged: number; ignored: number; refused: number; sent_bytes: number; indexing: string | null; prepared: boolean | null; files: Array<{ path: string; status: string; stored_as?: string }> };

test("c. cortex push : coupée au milieu des 14 Mo, reprise au morceau manquant ; relancée, rien ne part", async () => {
  const token = (await tokenOf(EVA)).token;
  const push = async (...more: string[]) => {
    const r = await runCli(["push", FOLDER, "--json", ...more], HOME, { env: { CORTEX_URL: server.origin, CORTEX_PUSH_TOKEN: token } });
    return JSON.parse(r.out) as Pushed;
  };
  const size = PDFS["series/Livre_exercices.pdf"].length;
  assert.ok(size > 14 * MIB && size < 16 * MIB, `${size}`);
  // Le réseau tombe au troisième morceau du livre (le seul fichier qui en a plusieurs), et ne revient pas.
  server.fault = (req, res) => { if (req.method === "PUT" && req.path.endsWith("/2")) { res.socket!.destroy(); return true; } };
  assert.equal((await push("--course", "INF-210")).exit_code, 5);
  assert.deepEqual(ingests, [], "rien n'est indexé tant que le lot n'est pas fini");

  server.reset();
  const resumed = await push();
  assert.equal(resumed.exit_code, 0, JSON.stringify(resumed));
  const puts = server.seen.filter((r) => r.method === "PUT");
  assert.ok(!puts.some((r) => /\/parts\/1$/.test(r.path)), "les morceaux déjà reçus ne repartent pas");
  assert.ok(puts.reduce((n, r) => n + r.bytes, 0) < size - 4 * MIB, "la reprise coûte moins que le fichier");
  assert.deepEqual(resumed.files.filter((f) => f.status === "ignored").map((f) => f.path).sort(), [...Object.keys(NOTES), "ressources/livres/Manuel.pdf"].sort(), "ni notes, ni PDF hors des dossiers du cours");
  assert.deepEqual(ingests, [course], "une seule indexation pour le lot");

  server.reset();
  const again = await push();
  assert.deepEqual([again.exit_code, again.sent, again.sent_bytes, again.unchanged, again.refused], [0, 0, 0, 6, 0]);
  assert.deepEqual([resumed.prepared, again.prepared], [false, false], "envoyer n'est pas préparer : la commande le dit");
  assert.equal(server.seen.filter((r) => r.method === "PUT").length, 0);
});

test("d. ingestion réelle : midterm et final au nom collé sont des annales, et l'examen blanc reçoit un passage du livre de 14 Mo", async () => {
  const r = ingest(course, { CORTEX_USER: EVA });
  assert.equal(r.status, 0, r.output);
  const { listExamSources } = await import("../lib/sources");
  const exams = await inCourse(listExamSources);
  assert.deepEqual(exams.map((e) => `${e.kind} ${e.year}`).sort(), ["final 2019", "final 2024", "midterm 2024"]);

  // Avant toute préparation : chaque question a son passage des supports, et le livre en donne.
  const { generateMockExam } = await import("../lib/mock-exam");
  prompts.length = 0;
  await inCourse(() => generateMockExam({ onStep: () => {} }));
  const unprepared = prompts.filter((p) => /"scenario"/.test(p) && p.includes("QUESTION "));
  const read = unprepared.map((p) => [...p.matchAll(/^• \([^\n]*\) .*$/gm)].map((m) => m[0]).join("\n"));
  assert.ok(unprepared.length >= 5 && read.every((t) => t.length > 0), "chaque question reçoit un passage du cours");
  assert.ok(read.some((t) => t.includes(WITNESS)), "le livre de 14 Mo est lu");
  for (const p of unprepared) assert.doesNotMatch(/^THÈME : .*$/m.exec(p)?.[0] ?? "", /Livre_exercices|Feuille_ISA|Nombres/, "un nom de fichier n'est pas un sujet");

  // La préparation du cours, comme le job « prepare » : c'est elle qui donne ses notions à l'examen.
  const { rebuildBlueprintFromIndex } = await import("../lib/program");
  assert.equal((await inCourse(() => rebuildBlueprintFromIndex())).types, 1);

  prompts.length = 0;
  const steps: string[] = [];
  const exam = await inCourse(() => generateMockExam({ onStep: (s) => { steps.push(s); } }));
  assert.ok((exam.produced ?? 0) > 0, steps.join("\n"));
  const written = prompts.filter((p) => /"scenario"/.test(p) && p.includes("QUESTION "));
  assert.ok(written.length >= 5 && written.every((p) => p.includes(WITNESS)), "chaque question est écrite avec un passage du livre");
});
