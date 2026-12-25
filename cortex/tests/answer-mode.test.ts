/**
 * RÉPONSE UNIQUE OU MULTIPLE (lib/exam-format) — banc HUM-285 du 02/11/2026 : 7 questions
 * sur 19 à réponses multiples, alors que le vrai examen est à réponse unique (« une seule
 * réponse correcte », slides de Martin). Le format déclaré « QCM » ne disait pas laquelle.
 * Verrouillé ici : le mode se déclare (fiche du cours, connecteur), vaut « réponse unique »
 * quand rien ne dit le contraire, et, avec des annales, c'est leur forme qui fait foi.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import type { ExamFormat } from "../lib/exam-format";

// Le dossier de données AVANT tout chargement du moteur : imports dynamiques seulement.
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cortex-answer-mode-"));
process.env.CORTEX_DATA_DIR = tmp;
process.env.MAX_COURSES_CREATED_PER_HOUR = "unlimited";

before(async () => {
  delete process.env.CORTEX_USER;
  const { ensureCoursesLoaded } = await import("../lib/courses");
  await ensureCoursesLoaded();
});

after(() => {
  delete process.env.CORTEX_DATA_DIR;
  delete process.env.MAX_COURSES_CREATED_PER_HOUR;
  fs.rmSync(tmp, { recursive: true, force: true });
});

let seq = 0;
async function newCourse(over: Record<string, unknown> = {}): Promise<string> {
  const { buildCourseRow } = await import("../lib/course-create");
  const { insertCourse } = await import("../db/courses-store");
  const { reloadCourses } = await import("../lib/courses");
  const row = buildCourseRow({ name: `Cours réponses ${++seq}`, ...over }, "owner");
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
    await q.insert(`INSERT INTO items (source_id, type, title, text) VALUES (?,?,?,?)`, sid, "exercise", title, text);
  });
}

async function saveProfile(course: string, json: Record<string, unknown>): Promise<void> {
  const { runWithCourse } = await import("../db/client");
  const { q } = await import("../db/q");
  await runWithCourse(course, async () => {
    await q.ensureTable("format_profile");
    await q.run(`INSERT INTO format_profile (json) VALUES (?)`, JSON.stringify(json));
  });
}

async function resolve(course: string): Promise<ExamFormat> {
  const { runWithCourse } = await import("../db/client");
  const { resolveExamFormat } = await import("../lib/exam-format");
  return runWithCourse(course, () => resolveExamFormat());
}

const profile = (types: { type: string; approx_count: number }[]) => ({
  format_summary: "QCM", duration_min: 60, total_points: 20, has_mcq: true, scq_vs_mcq_convention: "",
  question_types: types.map((t) => ({ ...t, share_pct: 50, points_each: 1, note: "" })), sections: [], topics_emphasis: [],
});

test("un QCM déclaré sans mode de réponse est à réponse unique, et le résumé le dit", async () => {
  const id = await newCourse({ examFormat: { kind: "qcm", questionCount: 20 } });
  const f = await resolve(id);
  assert.equal(f.answerMode, "single");
  assert.match(f.summary, /réponse unique/);
});

test("le mode déclaré (fiche : answerMode, connecteur : answer_mode) est stocké et appliqué", async () => {
  const many = await newCourse({ examFormat: { kind: "qcm", answerMode: "multiple" } });
  const { getCourse } = await import("../lib/courses");
  assert.equal(getCourse(many).examFormat?.answerMode, "multiple");
  assert.equal((await resolve(many)).answerMode, "multiple");
  const mixed = await newCourse({ examFormat: { kind: "mixed", answer_mode: "mixed" } });
  assert.equal((await resolve(mixed)).answerMode, "mixed");
});

test("un mode de réponse inconnu est refusé ; un format sans choix n'a pas de mode", async () => {
  const { parseDeclaredFormat, InvalidFormatError } = await import("../lib/exam-format");
  assert.throws(() => parseDeclaredFormat({ kind: "qcm", answerMode: "plusieurs" }), InvalidFormatError);
  const essay = await newCourse({ examFormat: { kind: "essay", questionCount: 1 } });
  assert.equal((await resolve(essay)).answerMode, null);
});

test("avec des annales, leur forme fait foi sauf mode déclaré : QCM à réponse unique, à réponses multiples, ou les deux", async () => {
  // Avant le 23/12/2026, l'annale passait devant le mode déclaré (« single » ici) : la déclaration l'emporte désormais.
  const declared = await newCourse({ examFormat: { kind: "qcm", answerMode: "multiple" } });
  await addSource(declared, "final", "Final 2024", "Examen final. Pour chaque question, une seule réponse est correcte.");
  await saveProfile(declared, profile([{ type: "scq", approx_count: 20 }]));
  const d = await resolve(declared);
  assert.equal(d.basis, "declared");
  assert.equal(d.answerMode, "multiple", "le mode déclaré l'emporte sur l'annale");
  assert.equal(d.questionCount, 20, "le nombre non déclaré vient de l'annale");

  const single = await newCourse({ examFormat: { kind: "qcm" } });
  await addSource(single, "final", "Final 2024", "Examen final. Pour chaque question, une seule réponse est correcte.");
  await saveProfile(single, profile([{ type: "mcq", approx_count: 20 }]));
  assert.equal((await resolve(single)).answerMode, "multiple", "mode non déclaré : celui de l'annale");

  const multi = await newCourse();
  await addSource(multi, "final", "Final 2023", "Examen final. Cochez toutes les réponses correctes.");
  await saveProfile(multi, profile([{ type: "mcq", approx_count: 16 }]));
  assert.equal((await resolve(multi)).answerMode, "multiple");

  const both = await newCourse();
  await addSource(both, "midterm", "Midterm 2023", "Examen intermédiaire. Questions à choix unique puis à choix multiple.");
  await saveProfile(both, profile([{ type: "scq", approx_count: 10 }, { type: "mcq", approx_count: 6 }, { type: "open", approx_count: 2 }]));
  assert.equal((await resolve(both)).answerMode, "mixed");
});

test("sans annale ni déclaration : le mode lu dans les sources, sinon réponse unique", async () => {
  const info = await newCourse();
  await saveProfile(info, { ...profile([{ type: "mcq", approx_count: 20 }]), basis: "course_info", exam_kind: "qcm", answer_mode: "multiple", evidence: ["Une ou plusieurs réponses sont correctes."] });
  assert.equal((await resolve(info)).answerMode, "multiple");

  const silent = await newCourse();
  await saveProfile(silent, { ...profile([{ type: "scq", approx_count: 20 }]), basis: "course_info", exam_kind: "qcm", evidence: ["L'examen est un QCM."] });
  assert.equal((await resolve(silent)).answerMode, "single");

  // Une déclaration sans mode laisse parler les sources ; une déclaration avec mode l'emporte.
  const declared = await newCourse({ examFormat: { kind: "qcm" } });
  await saveProfile(declared, { ...profile([]), basis: "course_info", exam_kind: "qcm", answer_mode: "multiple", evidence: ["Plusieurs réponses possibles."] });
  assert.equal((await resolve(declared)).answerMode, "multiple");
  const forced = await newCourse({ examFormat: { kind: "qcm", answerMode: "single" } });
  await saveProfile(forced, { ...profile([]), basis: "course_info", exam_kind: "qcm", answer_mode: "multiple", evidence: ["Plusieurs réponses possibles."] });
  assert.equal((await resolve(forced)).answerMode, "single");
});

test("annales dont la détection n'a pas compté les types de QCM : la déclaration décide, sinon aucune contrainte", async () => {
  const declared = await newCourse({ examFormat: { kind: "qcm", answerMode: "single" } });
  await addSource(declared, "final", "Final 2022", "Examen final. Répondez aux questions suivantes.");
  await saveProfile(declared, profile([]));
  assert.equal((await resolve(declared)).answerMode, "single");

  const silent = await newCourse();
  await addSource(silent, "final", "Final 2022", "Examen final. Répondez aux questions suivantes.");
  await saveProfile(silent, profile([]));
  assert.equal((await resolve(silent)).answerMode, "mixed");
});

test("composeur sans annale : la composition proposée suit le mode de réponse (QCM à réponses multiples → MCQ)", async () => {
  const { runWithCourse } = await import("../db/client");
  const { getComposition } = await import("../lib/composer");
  const many = await newCourse({ examFormat: { kind: "qcm", questionCount: 12, answerMode: "multiple" } });
  const m = await runWithCourse(many, () => getComposition());
  assert.deepEqual([m.scq, m.mcq], [0, 12]);
  const one = await newCourse({ examFormat: { kind: "qcm", questionCount: 12 } });
  const o = await runWithCourse(one, () => getComposition());
  assert.deepEqual([o.scq, o.mcq], [12, 0]);
});
