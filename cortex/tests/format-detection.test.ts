/**
 * DÉTECTION DU FORMAT SANS ANNALE (lib/format detectFormat).
 *
 * Un cours sans annale ne fait plus échouer sa préparation : le format est
 * cherché dans les questions d'exemple officielles, puis dans les consignes
 * d'examen, puis dans les indices du corpus (« question type QCM », « une seule
 * réponse correcte »). Le modèle doit CITER ses preuves, vérifiées mot pour mot
 * dans les sources : une affirmation sans citation retrouvée vaut « inconnu ».
 * Sans aucun indice, aucun appel au modèle.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import type { AddressInfo } from "node:net";
import { after, before, beforeEach, test } from "node:test";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cortex-format-detect-"));
process.env.CORTEX_DATA_DIR = tmp;
process.env.LLM_PROVIDER = "openai-compatible";
process.env.LLM_API_KEY = "test";
process.env.LLM_MODEL_OPUS = "claude-sonnet-5-5";
process.env.LLM_MAX_RETRIES = "0";

/** Faux fournisseur : rend `reply` et garde les prompts reçus. */
let reply: Record<string, unknown> = {};
const prompts: string[] = [];
let llm: http.Server;

before(async () => {
  delete process.env.CORTEX_USER;
  llm = http.createServer((req, res) => {
    let body = "";
    req.on("data", (c) => { body += c; });
    req.on("end", () => {
      try { prompts.push(JSON.stringify(JSON.parse(body).messages)); } catch { prompts.push(body); }
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(reply) } }], usage: { prompt_tokens: 10, completion_tokens: 10 } }));
    });
  });
  await new Promise<void>((r) => llm.listen(0, "127.0.0.1", r));
  process.env.LLM_BASE_URL = `http://127.0.0.1:${(llm.address() as AddressInfo).port}/v1`;
  const { ensureCoursesLoaded } = await import("../lib/courses");
  await ensureCoursesLoaded();
});

beforeEach(() => { prompts.length = 0; reply = {}; });

after(async () => {
  await new Promise((r) => llm.close(r));
  for (const k of ["CORTEX_DATA_DIR", "LLM_PROVIDER", "LLM_API_KEY", "LLM_MODEL_OPUS", "LLM_MAX_RETRIES", "LLM_BASE_URL"]) delete process.env[k];
  fs.rmSync(tmp, { recursive: true, force: true });
});

let seq = 0;
async function newCourse(): Promise<string> {
  const { buildCourseRow } = await import("../lib/course-create");
  const { insertCourse } = await import("../db/courses-store");
  const { reloadCourses } = await import("../lib/courses");
  const row = buildCourseRow({ name: `Cours détection ${++seq}` }, "owner");
  await insertCourse(row);
  await reloadCourses();
  return row.id;
}

async function addSource(course: string, type: string, title: string, text: string): Promise<void> {
  const { runWithCourse } = await import("../db/client");
  const { q } = await import("../db/q");
  await runWithCourse(course, async () => {
    await q.ensureTable("sources");
    await q.ensureTable("items");
    const sid = await q.insert(`INSERT INTO sources (type, title, path, year, recency_weight) VALUES (?,?,?,?,?)`, type, title, `${type}/${title}`, null, 1);
    await q.insert(`INSERT INTO items (source_id, type, title, text) VALUES (?,?,?,?)`, sid, type, title, text);
  });
}

async function inCourse<T>(course: string, fn: () => Promise<T>): Promise<T> {
  const { runWithCourse } = await import("../db/client");
  return runWithCourse(course, fn);
}

const SLIDES = "Vérifier et entreprendre. Les biais de confirmation nous poussent à chercher ce qui confirme nos croyances. " +
  "Chaque partie se termine par une question type QCM. Une seule réponse correcte. Laquelle est un nudge ? " +
  "A) Une taxe sur l'électricité B) Un mode éco activé par défaut, désactivable en un clic C) Une interdiction des chauffages D) Un mode éco imposé sans désactivation.";

test("sans annale ni indice de format : rien n'est inventé, aucun appel au modèle, la préparation continue", async () => {
  const id = await newCourse();
  await addSource(id, "course_pdf", "Séance 1", "Le leadership transformationnel s'oppose au leadership transactionnel. La motivation intrinsèque diminue avec les récompenses.");
  const { detectFormat } = await import("../lib/format");
  const { resolveExamFormat } = await import("../lib/exam-format");
  await inCourse(id, () => detectFormat());
  assert.equal(prompts.length, 0, "aucun appel au modèle sans indice");
  const f = await inCourse(id, () => resolveExamFormat());
  assert.equal(f.basis, "unknown");
});

test("les indices du corpus (slides) donnent un format « infos de cours », preuves citées", async () => {
  const id = await newCourse();
  await addSource(id, "course_pdf", "Vérifier et entreprendre", SLIDES);
  reply = { exam_kind: "qcm", question_count: null, open_count: null, duration_min: null, format_summary: "QCM, une seule réponse correcte", evidence: ["Chaque partie se termine par une question type QCM", "Une seule réponse correcte"], examples: ["Laquelle est un nudge ?"] };
  const { detectFormat } = await import("../lib/format");
  const { resolveExamFormat } = await import("../lib/exam-format");
  await inCourse(id, () => detectFormat());
  assert.equal(prompts.length, 1);
  assert.match(prompts[0], /question type QCM/, "le passage indice est montré au modèle");
  const f = await inCourse(id, () => resolveExamFormat());
  assert.equal(f.basis, "course_info");
  assert.equal(f.kind, "qcm");
  assert.deepEqual(f.evidence, ["Chaque partie se termine par une question type QCM", "Une seule réponse correcte"]);
});

test("des questions d'exemple officielles passent devant les indices du corpus", async () => {
  const id = await newCourse();
  await addSource(id, "course_pdf", "Vérifier et entreprendre", SLIDES);
  await addSource(id, "sample_questions", "Questions modèles", "Question 1. Une seule réponse correcte. Selon Vosoughi (2018), les fausses nouvelles se propagent : A) moins vite B) six fois plus vite C) aussi vite D) deux fois moins vite.");
  reply = { exam_kind: "qcm", question_count: 20, open_count: 0, duration_min: 45, format_summary: "QCM de 20 questions", evidence: ["Une seule réponse correcte"], examples: [] };
  const { detectFormat } = await import("../lib/format");
  const { resolveExamFormat } = await import("../lib/exam-format");
  await inCourse(id, () => detectFormat());
  assert.match(prompts[0], /Vosoughi/);
  const f = await inCourse(id, () => resolveExamFormat());
  assert.equal(f.basis, "sample_questions");
  assert.equal(f.questionCount, 20);
  assert.equal(f.durationMin, 45);
});

test("une affirmation du modèle sans citation retrouvée dans les sources vaut « inconnu »", async () => {
  const id = await newCourse();
  await addSource(id, "course_pdf", "Vérifier et entreprendre", SLIDES);
  reply = { exam_kind: "essay", question_count: 1, open_count: null, duration_min: 90, format_summary: "Essai de 90 minutes", evidence: ["L'examen est un essai de 90 minutes"], examples: [] };
  const { detectFormat } = await import("../lib/format");
  const { resolveExamFormat } = await import("../lib/exam-format");
  await inCourse(id, () => detectFormat());
  assert.equal((await inCourse(id, () => resolveExamFormat())).basis, "unknown");
});

test("le mode de réponse que disent les sources est gardé ; un mode inventé ou absent laisse la réponse unique", async () => {
  const MANY = "Examen : QCM de 20 questions. Pour chaque question, une ou plusieurs réponses peuvent être correctes. Cochez toutes les bonnes réponses.";
  const id = await newCourse();
  await addSource(id, "exam_info", "Consignes d'examen", MANY);
  reply = { exam_kind: "qcm", answer_mode: "multiple", question_count: 20, open_count: 0, duration_min: null, format_summary: "QCM à réponses multiples", evidence: ["une ou plusieurs réponses peuvent être correctes"], examples: [] };
  const { detectFormat } = await import("../lib/format");
  const { resolveExamFormat } = await import("../lib/exam-format");
  await inCourse(id, () => detectFormat());
  assert.match(prompts[prompts.length - 1], /answer_mode/);
  assert.equal((await inCourse(id, () => resolveExamFormat())).answerMode, "multiple");

  const odd = await newCourse();
  await addSource(odd, "course_pdf", "Vérifier et entreprendre", SLIDES);
  reply = { exam_kind: "qcm", answer_mode: "several", question_count: null, open_count: null, duration_min: null, format_summary: "QCM", evidence: ["Une seule réponse correcte"], examples: [] };
  await inCourse(odd, () => detectFormat());
  assert.equal((await inCourse(odd, () => resolveExamFormat())).answerMode, "single");
});

// ─────────── annales : le format d'un final se lit dans les finals (PHYS-114, 23/12/2026) ───────────
// Les partiels sont nommés « midterm-… » : le classement par nom (lib/exam-names) n'est pas l'objet ici.
const FINAL_TEXT = "Examen final. Exercice 4 (25 points) : une onde plane se propage dans le vide ; calculer son vecteur de Poynting.";
const MIDTERM_A = "Examen de mi-parcours. Exercice 3 (25 points) : potentiel d'une sphère chargée uniformément.";
const MIDTERM_B = "Examen de mi-parcours. Exercice 2 (25 points) : champ d'un fil infini par le théorème de Gauss.";
const DETECTED = { format_summary: "4 exercices", duration_min: 180, total_points: 100, has_mcq: false, scq_vs_mcq_convention: "", question_types: [{ type: "calc", approx_count: 4, share_pct: 100 }], sections: [], topics_emphasis: [] };

test("un final et des partiels : le format se lit dans le final seul, et le profil dit qu'il vient d'un final", async () => {
  const id = await newCourse();
  await addSource(id, "midterm", "midterm-octobre-2025", MIDTERM_A);
  await addSource(id, "final", "final-2025", FINAL_TEXT);
  await addSource(id, "midterm", "midterm-octobre-2024", MIDTERM_B);
  reply = DETECTED;
  const { detectFormat } = await import("../lib/format");
  const { readStoredProfile } = await import("../lib/exam-format");
  await inCourse(id, () => detectFormat());
  assert.equal(prompts.length, 1);
  assert.match(prompts[0], /Poynting/, "le final est lu");
  assert.doesNotMatch(prompts[0], /sphère chargée|fil infini/, "aucun partiel ne donne son barème à un final");
  assert.equal((await inCourse(id, () => readStoredProfile()))?.annales_genre, "final");
});

test("des partiels seuls : leur format est lu, marqué « partiel »", async () => {
  const id = await newCourse();
  await addSource(id, "midterm", "midterm-octobre-2025", MIDTERM_A);
  await addSource(id, "midterm", "midterm-octobre-2024", MIDTERM_B);
  reply = { ...DETECTED, total_points: 75 };
  const { detectFormat } = await import("../lib/format");
  const { readStoredProfile, resolveExamFormat } = await import("../lib/exam-format");
  await inCourse(id, () => detectFormat());
  assert.match(prompts[0], /sphère chargée/);
  assert.match(prompts[0], /fil infini/);
  assert.equal((await inCourse(id, () => readStoredProfile()))?.annales_genre, "midterm");
  // Un final ajouté ensuite : le profil du partiel ne vaut plus, jusqu'à la prochaine préparation.
  await addSource(id, "final", "final-2025", FINAL_TEXT);
  assert.equal(await inCourse(id, () => readStoredProfile()), null);
  assert.equal((await inCourse(id, () => resolveExamFormat())).totalPoints, undefined);
});
