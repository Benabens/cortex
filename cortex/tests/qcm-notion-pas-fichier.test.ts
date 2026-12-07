/**
 * NOTION = CONTENU, JAMAIS LE NOM DU FICHIER (validation de la méthode MCP, 02/12/2026) : un cours
 * dont le seul support est une banque d'exercices sans chapitres (`series/Exercises.pdf`) donnait un
 * examen blanc dont 4 questions sur 5 portaient la notion « Exercises ». Sans notion analysée, les
 * titres des supports servent de sujets ; un titre qui n'est que le nom du fichier ne s'affiche
 * plus : la notion est celle que le concepteur tire du passage, sinon celle que nomme la revue finale.
 * Fournisseur LLM simulé (openai-compatible), PGlite : aucune dépense. Cours fictif.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import type { AddressInfo } from "node:net";
import { after, before, beforeEach, test } from "node:test";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cortex-qcm-notion-fichier-"));
const ENV: Record<string, string> = {
  CORTEX_DATA_DIR: tmp, DB_DRIVER: "postgres", DATABASE_URL: "pglite://memory", QCM_FACTS: "0",
  LLM_PROVIDER: "openai-compatible", LLM_API_KEY: "test", LLM_MODEL_OPUS: "claude-sonnet-5-5", LLM_MAX_RETRIES: "0",
  MAX_COURSES_CREATED_PER_HOUR: "unlimited", MAX_COURSES_PER_USER: "unlimited",
};
Object.assign(process.env, ENV);

const EXERCISES = [
  "Exercise 1. Une urne contient 3 boules rouges et 2 vertes ; on tire deux boules sans remise. Probabilité conditionnelle d'une rouge au second tirage sachant une verte au premier.",
  "Exercise 2. Soit X de loi exponentielle de paramètre 2. Calculer l'espérance et la variance de X.",
  "Exercise 3. Un échantillon de taille n suit une loi de Poisson ; estimer le paramètre par la méthode des moments.",
];
/** Notion que la revue finale nomme pour la question i (tirée de son contenu). */
const REVIEW_NOTIONS = ["Probabilité conditionnelle", "Loi exponentielle", "Méthode des moments"];

/** Sujets d'un prompt de conception : lignes « 1) sujet [méthode] ». */
const subjects = (p: string) => [...p.matchAll(/^ {2}(\d+)\) (.+?)(?: \[| —|$)/gm)].map((m) => m[2].trim());

/** `topicOf` : ce que le concepteur simulé écrit dans « topic » (le sujet recopié, comme le vrai modèle le 02/12). */
let topicOf: (subject: string, i: number) => string = (s) => s;
const designPrompts: string[] = [];

function item(topic: string, k: string) {
  return {
    topic, type: "scq", stem: `Question ${k} : que vaut la grandeur demandée ?`,
    options: ["La valeur calculée séparément pour chaque cas.", "La valeur calculée sans distinction.", "Le nombre de cas, sans calcul.", "La somme des valeurs de chaque cas."],
    correct: [0], misconceptions: ["", "[sur-généralisation] ignore les cas", "[notion voisine] confond valeur et nombre", "[notion voisine] confond valeur et somme"],
    explanation: "La valeur se calcule séparément pour chaque cas.",
  };
}

function verifyReply(prompt: string): string {
  const blocks = prompt.split(/^(?=Q\d+\.)/m).filter((b) => /^Q\d+\./.test(b));
  const results = blocks.map((b) => {
    const i = Number(/^Q(\d+)\./.exec(b)![1]);
    const opt = [...b.matchAll(/^\s+\((\d+)\) (.*)$/gm)].find((m) => /calculée séparément/.test(m[2]));
    return { index: i, correct: [opt ? Number(opt[1]) : 0], ok: true, discrimination: 4, name_only: false, issue: "", course_terms: ["espérance"], off_course: "", off_matter: "", trivial_distractors: [], definition_mismatch: "" };
  });
  return JSON.stringify({ results });
}

let llm: http.Server;
before(async () => {
  delete process.env.CORTEX_USER;
  let designCalls = 0;
  llm = http.createServer((req, res) => {
    let body = "";
    req.on("data", (c) => { body += c; });
    req.on("end", () => {
      const parsed = JSON.parse(body) as { messages: { content: unknown }[] };
      const content = parsed.messages.map((m) => (typeof m.content === "string" ? m.content : JSON.stringify(m.content))).join("\n");
      let text = "{}";
      if (/"replacements"/.test(content)) text = JSON.stringify({ replacements: [] });
      else if (/"duplicates"/.test(content)) {
        const qs = [...content.matchAll(/^Q(\d+)\./gm)].map((m) => Number(m[1]));
        text = JSON.stringify({
          verdicts: qs.map((index) => ({ index, key: true, offCourse: false, trivial: [] })),
          notions: qs.map((index) => ({ index, notion: REVIEW_NOTIONS[index % REVIEW_NOTIONS.length], angle: "calcul", regle: `règle ${index}`, programme: 0 })),
          duplicates: [], repeats: [],
        });
      } else if (/"results"/.test(content)) text = verifyReply(content);
      else if (/"items"/.test(content) && /\(\d+ QCM\)/.test(content)) {
        designCalls++;
        designPrompts.push(content);
        text = JSON.stringify({ items: subjects(content).map((s, i) => item(topicOf(s, i), `${designCalls}-${i}`)) });
      }
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ choices: [{ message: { content: text }, finish_reason: "stop" }], usage: { prompt_tokens: 10, completion_tokens: 10 } }));
    });
  });
  await new Promise<void>((r) => llm.listen(0, "127.0.0.1", r));
  process.env.LLM_BASE_URL = `http://127.0.0.1:${(llm.address() as AddressInfo).port}/v1`;
  const { ensureCoursesLoaded } = await import("../lib/courses");
  await ensureCoursesLoaded();
});

beforeEach(() => { topicOf = (s) => s; designPrompts.length = 0; });

after(async () => {
  await new Promise((r) => llm.close(r));
  const { closePostgres } = await import("../db/driver-postgres");
  await closePostgres();
  for (const k of [...Object.keys(ENV), "LLM_BASE_URL"]) delete process.env[k];
  fs.rmSync(tmp, { recursive: true, force: true });
});

let courseN = 0;
/** Un cours dont le seul support est une banque d'exercices d'un seul tenant : titre = nom du fichier. */
async function bankCourse(): Promise<string> {
  const { buildCourseRow } = await import("../lib/course-create");
  const { insertCourse } = await import("../db/courses-store");
  const { reloadCourses } = await import("../lib/courses");
  const { runWithCourse, ensureFts } = await import("../db/client");
  const { q } = await import("../db/q");
  const { indexItemForSearch } = await import("../lib/search");
  const row = buildCourseRow({ name: `Probabilités fictives ${++courseN}`, code: "FIC-232", language: "fr", examFormat: { kind: "qcm", questionCount: 3 } }, "owner");
  await insertCourse(row);
  await reloadCourses();
  await runWithCourse(row.id, async () => {
    ensureFts();
    for (const t of ["sources", "items", "topics"]) await q.ensureTable(t);
    const sid = await q.insert(`INSERT INTO sources (type, title, path, year, recency_weight) VALUES (?,?,?,?,?)`, "serie", "Exercises", "series/Exercises.pdf", null, 1);
    for (const [k, text] of EXERCISES.entries()) {
      const iid = await q.insert(`INSERT INTO items (source_id, type, title, text) VALUES (?,?,?,?)`, sid, "serie", `Exercises — p.${k + 1}`, text);
      await indexItemForSearch(iid, sid, "Exercises", text);
    }
  });
  return row.id;
}

async function examTopics(id: string, examId: number): Promise<string[]> {
  const { runWithCourse } = await import("../db/client");
  const { q } = await import("../db/q");
  return runWithCourse(id, async () => (await q.all<{ topic: string | null }>(`SELECT topic FROM qcm_items WHERE exam_id = ? ORDER BY idx`, examId)).map((r) => r.topic ?? ""));
}

test("règle : un titre qui n'est que le nom de son fichier n'est pas un sujet ; un chapitre l'est", async () => {
  const { isFileNameTitle } = await import("../lib/source-scope");
  assert.equal(isFileNameTitle("Exercises", "series/Exercises.pdf"), true);
  assert.equal(isFileNameTitle("exercises ", "u/owner/c/series/Exercises.PDF"), true);
  assert.equal(isFileNameTitle("Serie 3 thermo", "series/Serie_3_thermo.md"), true);
  assert.equal(isFileNameTitle("Exercises — Estimation", "series/Exercises.pdf"), false);
  assert.equal(isFileNameTitle("Cours 4 — souveraineté numérique", "course_pdf/1/Cours 4 — souveraineté numérique"), false, "titre écrit à l'ajout d'un texte : gardé");
  assert.equal(isFileNameTitle("Chapter 1.10", "notes/Chapter 1.pdf"), false, "« .10 » est un numéro, pas une extension");
});

test("une notion analysée du cours n'est jamais écartée parce qu'un fichier porte son nom", async () => {
  const id = await bankCourse();
  const { runWithCourse } = await import("../db/client");
  const { q } = await import("../db/q");
  const { fileNameTitles, isFileTitleLabel } = await import("../lib/source-scope");
  const before = await runWithCourse(id, () => fileNameTitles());
  assert.ok(isFileTitleLabel("Exercises", before));
  await runWithCourse(id, () => q.run(`INSERT INTO topics (label, method, exam_weight, exam_count) VALUES (?,?,?,?)`, "Exercises", null, 1, 1));
  const after = await runWithCourse(id, () => fileNameTitles());
  assert.equal(isFileTitleLabel("Exercises", after), false);
});

test("le concepteur recopie le nom du fichier : la notion affichée est celle que la revue tire du contenu", async () => {
  const id = await bankCourse();
  const { runWithCourse } = await import("../db/client");
  const { generateQcmExam } = await import("../lib/qcm");
  const r = await runWithCourse(id, () => generateQcmExam({ count: 3, openCount: 0 }));
  assert.equal(r.count, 3);
  const topics = await examTopics(id, r.id);
  assert.ok(!topics.some((t) => /exercises/i.test(t)), `notions : ${topics.join(" | ")}`);
  assert.deepEqual(new Set(topics), new Set(REVIEW_NOTIONS), `notions : ${topics.join(" | ")}`);
  // Le sujet donné au concepteur demande la notion du passage, pas le nom du support.
  assert.ok(designPrompts.some((p) => /jamais le nom du support/.test(p)), "consigne absente du prompt de conception");
});

test("le concepteur nomme la notion de son passage : elle est gardée", async () => {
  const id = await bankCourse();
  topicOf = (_s, i) => ["Variable aléatoire discrète", "Espérance", "Estimateur sans biais"][i % 3];
  const { runWithCourse } = await import("../db/client");
  const { generateQcmExam } = await import("../lib/qcm");
  const r = await runWithCourse(id, () => generateQcmExam({ count: 3, openCount: 0 }));
  const topics = await examTopics(id, r.id);
  assert.ok(!topics.some((t) => /exercises/i.test(t)), `notions : ${topics.join(" | ")}`);
  assert.ok(topics.every((t) => t.trim()), `notion vide : ${topics.join(" | ")}`);
});
