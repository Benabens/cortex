/**
 * ÉPREUVE MIXTE : QCM ET OUVERTES DÉCLARÉS SÉPARÉMENT (défaut vu en prod le 26/12/2026).
 *
 * Un examen mixte déclaré « 15 questions » (12 QCM + 3 ouvertes) sortait « 15 QCM + 3 ouvertes » :
 * `questionCount` d'un mixte est le nombre de QCM, rien ne le disait, et le nombre d'ouvertes ne se
 * déclarait pas (il venait des annales, bornées à 3). Verrouillé ici :
 *  - `open_count` / `openCount` se déclare (mixte seulement), et l'emporte sur les annales ;
 *  - un format déjà enregistré garde son sens (15 reste 15 QCM, ouvertes lues dans les annales) ;
 *  - examen blanc, fiche « ce qui tombe », get_study_plan et connecteur suivent.
 * Modèle factice (jamais d'appel payant) : il lit des annales à 10 QCM + 2 ouvertes.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import type { AddressInfo } from "node:net";
import { after, before, test } from "node:test";
import type { ExamFormat } from "../lib/exam-format";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cortex-format-mixte-"));
process.env.CORTEX_DATA_DIR = tmp;
process.env.LLM_PROVIDER = "openai-compatible";
process.env.LLM_API_KEY = "test";
process.env.LLM_MODEL_OPUS = "claude-sonnet-5-5";
process.env.LLM_MAX_RETRIES = "0";
process.env.MAX_COURSES_CREATED_PER_HOUR = "unlimited";
process.env.MAX_COURSES_PER_USER = "unlimited";

/** Les annales du cours : 10 QCM à réponse unique + 2 questions ouvertes. */
const MODEL_REPLY = {
  format_summary: "10 QCM + 2 questions ouvertes",
  duration_min: 120, total_points: 0, has_mcq: true, scq_vs_mcq_convention: "Une seule bonne réponse par question.",
  question_types: [
    { type: "scq", approx_count: 10, share_pct: 83, points_each: 0, note: "" },
    { type: "open", approx_count: 2, share_pct: 17, points_each: 0, note: "" },
  ],
  sections: [], topics_emphasis: [],
};
let llm: http.Server;

before(async () => {
  delete process.env.CORTEX_USER;
  llm = http.createServer((req, res) => {
    req.on("data", () => {});
    req.on("end", () => {
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(MODEL_REPLY) } }], usage: { prompt_tokens: 10, completion_tokens: 10 } }));
    });
  });
  await new Promise<void>((r) => llm.listen(0, "127.0.0.1", r));
  process.env.LLM_BASE_URL = `http://127.0.0.1:${(llm.address() as AddressInfo).port}/v1`;
  const { ensureCoursesLoaded } = await import("../lib/courses");
  await ensureCoursesLoaded();
});

after(async () => {
  await new Promise((r) => llm.close(r));
  for (const k of ["CORTEX_DATA_DIR", "LLM_PROVIDER", "LLM_API_KEY", "LLM_MODEL_OPUS", "LLM_MAX_RETRIES", "LLM_BASE_URL", "MAX_COURSES_CREATED_PER_HOUR", "MAX_COURSES_PER_USER"]) delete process.env[k];
  fs.rmSync(tmp, { recursive: true, force: true });
});

const FINAL_TEXT = [
  "Analyse III — Examen final. Durée : 2 heures. Aucun document n'est autorisé.",
  ...Array.from({ length: 10 }, (_, i) => `Question ${i + 1} : soit f définie sur le plan. Laquelle des affirmations suivantes est vraie pour son gradient ? A) nulle B) constante C) harmonique D) aucune`),
  "Question 11 : calculer la circulation du champ le long de la courbe fermée, puis la vérifier avec le théorème de Green en justifiant chaque étape.",
  "Question 12 : montrer que le champ dérive d'un potentiel et le calculer explicitement sur le domaine.",
].join("\n\n");

let seq = 0;
/** Un cours aux annales à 10 QCM + 2 ouvertes, avec le format déclaré donné (rien : pas de déclaration). */
async function course(examFormat?: Record<string, unknown>): Promise<string> {
  const { buildCourseRow } = await import("../lib/course-create");
  const { insertCourse } = await import("../db/courses-store");
  const { reloadCourses } = await import("../lib/courses");
  const row = buildCourseRow({ name: `Analyse mixte ${++seq}`, code: `MATH-${300 + seq}`, language: "fr", ...(examFormat ? { examFormat } : {}) }, "owner");
  await insertCourse(row);
  await reloadCourses();
  const { runWithCourse } = await import("../db/client");
  const { q } = await import("../db/q");
  const { detectFormat } = await import("../lib/format");
  await runWithCourse(row.id, async () => {
    await q.ensureTable("sources");
    await q.ensureTable("items");
    const sid = await q.insert(`INSERT INTO sources (type, title, path, year, recency_weight) VALUES (?,?,?,?,?)`, "final", "Final 2026", "refs/final-2026.pdf", 2026, 1);
    await q.insert(`INSERT INTO items (source_id, type, title, text) VALUES (?,?,?,?)`, sid, "exercise", "Final 2026", FINAL_TEXT);
    await detectFormat();
  });
  return row.id;
}

async function resolve(id: string): Promise<ExamFormat> {
  const { runWithCourse } = await import("../db/client");
  const { resolveExamFormat } = await import("../lib/exam-format");
  return runWithCourse(id, () => resolveExamFormat());
}

async function studyPlanFormat(id: string): Promise<string | null> {
  const { default: tool } = await import("../lib/mcp/tools/get-study-plan");
  const { inCourseOf } = await import("../lib/mcp/courses");
  const ctx = { inCourse: <T,>(ref: string | undefined, fn: (c: never) => Promise<T>) => inCourseOf("owner", ref, fn as never), appOrigin: "https://cortex.test" };
  const out = await (tool as unknown as { run: (a: unknown, c: unknown) => Promise<{ exam: { format: string | null } }> }).run({ course: id }, ctx);
  return out.exam.format;
}

// ───────────────────────────── le défaut : un mixte déclaré par son total ─────────────────────────────

test("mixte, 12 QCM + 3 ouvertes déclarées, annales à 10 + 2 → 12 + 3 partout", async () => {
  const id = await course({ kind: "mixed", questionCount: 12, openCount: 3, durationMin: 180 });
  const f = await resolve(id);
  assert.deepEqual({ kind: f.kind, basis: f.basis, qcm: f.questionCount, open: f.openCount }, { kind: "mixed", basis: "declared", qcm: 12, open: 3 });

  const { planMockExam } = await import("../lib/exam-format");
  assert.deepEqual(planMockExam(f, {}), { generator: "qcm", qcmCount: 12, openCount: 3 }, "l'examen blanc : 12 QCM + 3 ouvertes");
  assert.match(f.summary, /12 QCM \+ 3 questions ouvertes/);
  assert.doesNotMatch(f.summary, /\b15\b|\b10 QCM|\b2 questions ouvertes/);

  const { renderWhatComesUp } = await import("../lib/method/what-comes-up");
  const note = renderWhatComesUp({ matiere: id, format: f, dna: null, exams: [{ title: "Final 2026", year: 2026 }], day: "2026-12-27" }) ?? "";
  assert.match(note, /12 QCM \+ 3 questions ouvertes/, "fiche « ce qui tombe »");

  const { examFormatOf } = await import("../lib/mcp/schemas");
  const mcp = examFormatOf(f);
  assert.match(mcp.summary, /12 multiple-choice \+ 3 open questions/);
  assert.deepEqual({ qcm: mcp.question_count, open: mcp.open_count }, { qcm: 12, open: 3 });
  assert.match((await studyPlanFormat(id)) ?? "", /12 multiple-choice \+ 3 open questions/, "get_study_plan");
});

test("open_count déclaré seul : les 10 QCM des annales restent, les ouvertes sont celles déclarées (3, pas 2)", async () => {
  const f = await resolve(await course({ kind: "mixed", openCount: 3 }));
  assert.deepEqual({ qcm: f.questionCount, open: f.openCount }, { qcm: 10, open: 3 });
});

test("open_count au-delà de ce que les annales plafonnent (5 > 3) : il l'emporte, dans la borne du plan", async () => {
  const f = await resolve(await course({ kind: "mixed", questionCount: 12, open_count: 5 }));
  const { planMockExam } = await import("../lib/exam-format");
  assert.deepEqual(planMockExam(f, {}), { generator: "qcm", qcmCount: 12, openCount: 5 });
});

// ───────────────────────────── les formats déjà enregistrés ─────────────────────────────

test("ancien format sans open_count inchangé : 15 reste 15 QCM, les ouvertes viennent des annales", async () => {
  const f = await resolve(await course({ kind: "mixed", questionCount: 15, durationMin: 180 }));
  assert.deepEqual({ qcm: f.questionCount, open: f.openCount }, { qcm: 15, open: 2 });
  const { planMockExam } = await import("../lib/exam-format");
  assert.deepEqual(planMockExam(f, {}), { generator: "qcm", qcmCount: 15, openCount: 2 });
  assert.match(f.summary, /15 QCM \+ 2 questions ouvertes/);
});

test("un format stocké sans le champ (JSON d'avant) se relit tel quel, sans openCount", async () => {
  const { buildCourseRow } = await import("../lib/course-create");
  const row = buildCourseRow({ name: "Ancien mixte", code: "MATH-399", language: "fr", examFormat: { kind: "mixed", questionCount: 15 } }, "owner");
  assert.equal(row.exam_format, JSON.stringify({ kind: "mixed", questionCount: 15, durationMin: null, language: null }));
});

// ───────────────────────────── validation ─────────────────────────────

test("parseDeclaredFormat : open_count (snake_case du connecteur) et openCount (app) ; mixte seulement (sinon refusé) ; 1 à 6", async () => {
  const { parseDeclaredFormat, InvalidFormatError } = await import("../lib/exam-format");
  assert.equal(parseDeclaredFormat({ kind: "mixed", questionCount: 12, open_count: 3 })?.openCount, 3);
  assert.equal(parseDeclaredFormat({ kind: "mixed", openCount: "4" })?.openCount, 4);
  assert.equal("openCount" in (parseDeclaredFormat({ kind: "mixed", questionCount: 12 }) ?? {}), false, "absent = rien de déclaré");
  assert.throws(() => parseDeclaredFormat({ kind: "qcm", questionCount: 12, open_count: 3 }), InvalidFormatError, "hors d'un mixte : refusé, jamais perdu en silence");
  assert.throws(() => parseDeclaredFormat({ kind: "exercises", openCount: 2 }), InvalidFormatError);
  assert.equal(parseDeclaredFormat({ kind: "qcm", questionCount: 12, open_count: null })?.questionCount, 12, "null ou vide = rien de déclaré, pas une erreur");
  for (const bad of [0, 7, 2.5, -1, "abc"]) {
    assert.throws(() => parseDeclaredFormat({ kind: "mixed", open_count: bad }), InvalidFormatError, String(bad));
  }
});

test("le format déclaré relu depuis la colonne garde openCount (cours rechargé)", async () => {
  const id = await course({ kind: "mixed", questionCount: 12, openCount: 3 });
  const { getCourse } = await import("../lib/courses");
  assert.equal(getCourse(id).examFormat?.openCount, 3);
});

// ───────────────────────────── connecteur MCP ─────────────────────────────

test("set_exam_format : open_count enregistré, 12 QCM + 3 ouvertes rendus ; la description dit que question_count = QCM seuls", async () => {
  const { default: tool } = await import("../lib/mcp/tools/set-exam-format");
  const { inCourseOf } = await import("../lib/mcp/courses");
  const id = await course();
  const ctx = { principal: { userId: "owner" }, inCourse: <T,>(ref: string | undefined, fn: (c: never) => Promise<T>) => inCourseOf("owner", ref, fn as never), appOrigin: "https://cortex.test" };
  const out = await (tool as unknown as { run: (a: unknown, c: unknown) => Promise<{ exam_format: { question_count: number | null; open_count: number | null; summary: string } }> }).run(
    { course: id, kind: "mixed", question_count: 12, open_count: 3 }, ctx);
  assert.deepEqual({ qcm: out.exam_format.question_count, open: out.exam_format.open_count }, { qcm: 12, open: 3 });
  assert.match(out.exam_format.summary, /12 multiple-choice \+ 3 open questions/);

  const { examFormatInput } = await import("../lib/mcp/schemas");
  assert.match(examFormatInput.question_count.description ?? "", /mixed[^.]*multiple-choice[^.]*only|only[^.]*mixed/i);
  assert.match(examFormatInput.open_count.description ?? "", /mixed/i);
  assert.match((tool as unknown as { description: string }).description, /open_count/);
});

// ───────────────────────────── fiche profil de l'étudiant ─────────────────────────────

test("fiche profil (exam.format) : un mixte se dit « 12 multiple-choice + 3 open questions », jamais « 12 questions »", async () => {
  const { formatText } = await import("../lib/method/profile");
  assert.equal(formatText({ kind: "mixed", questionCount: 12, openCount: 3, durationMin: 180, language: null }), "multiple choice and open questions, 12 multiple-choice + 3 open questions, 180 min");
  assert.equal(formatText({ kind: "mixed", questionCount: 15, durationMin: null, language: null }), "multiple choice and open questions, 15 multiple-choice", "ancien format : QCM seuls, ouvertes inconnues");
  assert.equal(formatText({ kind: "exercises", questionCount: 4, durationMin: 180, language: null }), "written exercises, 4 questions, 180 min", "hors mixte : inchangé");
});

test("open_count déclaré sans nombre de QCM : les ouvertes se lisent dans le résumé et le connecteur", async () => {
  const f = await resolve(await course({ kind: "mixed", open_count: 3 }));
  assert.equal(f.openCount, 3);
  assert.match(f.summary, /3 questions ouvertes/);
  const { examFormatOf } = await import("../lib/mcp/schemas");
  assert.match(examFormatOf({ ...f, questionCount: null }).summary, /3 open questions/);
});

test("requestedFormat « mixed » (même type) garde les ouvertes déclarées au lieu du défaut", async () => {
  const f = await resolve(await course({ kind: "mixed", questionCount: 12, openCount: 3 }));
  const { requestedFormat, planMockExam } = await import("../lib/exam-format");
  assert.deepEqual(planMockExam(requestedFormat(f, "mixed"), {}), { generator: "qcm", qcmCount: 12, openCount: 3 });
  assert.equal(requestedFormat(f, "qcm").openCount, 0, "« QCM seulement » demandé : aucune ouverte");
});
