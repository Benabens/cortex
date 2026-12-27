/**
 * BARÈME LU PAR LE CODE ET ÉPREUVE MIXTE (MATH-203, 23/12/2026).
 *
 * `notes/ce-qui-tombe.md` annonçait « 12 questions, 64 points (44 de QCM + 20) » pour un final de
 * 62 points (42 + 20) en 15 questions (12 QCM + 3 ouvertes). Deux défauts : le total était une
 * addition du modèle, jamais recoupée avec l'énoncé ; et le nombre affiché ne comptait que les QCM.
 *
 * Verrouillé ici, sans aucun appel modèle de vérification : quand l'annale écrit ses points
 * (« (3 points) », « /5 », « 4 pts », « Total : 62 points »), le total vient du CODE et remplace
 * celui du modèle ; points illisibles ou en désaccord → aucun total plutôt qu'un faux ; une épreuve
 * mixte se dit « 12 QCM + 3 questions ouvertes » dans la fiche, get_study_plan et le plan d'examen.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import type { AddressInfo } from "node:net";
import { after, before, test } from "node:test";
import type { ExamFormat } from "../lib/exam-format";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cortex-bareme-mixte-"));
process.env.CORTEX_DATA_DIR = tmp;
process.env.LLM_PROVIDER = "openai-compatible";
process.env.LLM_API_KEY = "test";
process.env.LLM_MODEL_OPUS = "claude-sonnet-5-5";
process.env.LLM_MAX_RETRIES = "0";
process.env.MAX_COURSES_CREATED_PER_HOUR = "unlimited";
process.env.MAX_COURSES_PER_USER = "unlimited";

/** Le modèle factice : il se trompe d'addition (64 au lieu de 62) et ne compte que les QCM. */
const MODEL_REPLY = {
  format_summary: "12 questions à choix multiples (44 points) + 3 questions ouvertes (20 points), 64 points au total",
  duration_min: 180, total_points: 64, has_mcq: true, scq_vs_mcq_convention: "Une seule bonne réponse par question.",
  question_types: [
    { type: "scq", approx_count: 12, share_pct: 69, points_each: 3.67, note: "" },
    { type: "open", approx_count: 3, share_pct: 31, points_each: 6.67, note: "" },
  ],
  sections: [], topics_emphasis: [],
};
let calls = 0;
/** Corps des requêtes reçues par le modèle factice (prompts). */
const prompts: string[] = [];
let llm: http.Server;

before(async () => {
  delete process.env.CORTEX_USER;
  llm = http.createServer((req, res) => {
    let body = "";
    req.on("data", (c) => { body += c; });
    req.on("end", () => {
      prompts.push(body);
      calls++;
      res.setHeader("content-type", "application/json");
      res.setHeader("connection", "close"); // une socket gardée ouverte se fait fermer pendant sa réutilisation → « fetch failed »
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

// ───────────────────────────── l'épreuve de test ─────────────────────────────

/** Le vrai final 2026 de MATH-203 : 12 QCM de points inégaux (= 42), 3 ouvertes (3 + 7 + 10 = 20) ; `total` imprimé en tête. */
const QCM_POINTS = [5, 2, 3, 3, 6, 3, 4, 4, 2, 4, 3, 3];
const OPEN_POINTS = [3, 7, 10];

function mixedFinal(opts: { marks?: boolean; total?: number | null } = {}): string {
  const marks = opts.marks ?? true;
  const total = opts.total === undefined ? 62 : opts.total;
  const head = [
    "Analyse III — Examen final, 22 janvier 2026. Durée : 3 heures. Aucun document n'est autorisé.",
    "Pour chaque question à choix multiple, il y a une seule bonne réponse. Une réponse fausse ne retire aucun point.",
    total ? `Total : ${total} points` : "",
  ].filter(Boolean);
  const qcm = QCM_POINTS.map((p, i) => [
    `Question ${i + 1} :${marks ? ` (${p} points)` : ""}`,
    `Soit la fonction définie sur le plan par une expression polynomiale de degré ${i + 2}. Laquelle des affirmations suivantes est vraie pour son gradient et sa divergence dans le domaine considéré ?`,
    "A) elle est nulle  B) elle est constante  C) elle est harmonique  D) aucune des réponses",
  ].join("\n"));
  const open = OPEN_POINTS.map((p, i) => [
    `Question ${13 + i}:${marks ? ` This question is worth ${p} points.` : ""}`,
    `On considère le champ de vecteurs du plan et la courbe fermée qui borde le domaine. Calculer la circulation du champ le long de la courbe, puis vérifier le résultat avec le théorème de Green et justifier chaque étape du calcul dans la partie ${i + 1}.`,
  ].join("\n"));
  return [...head, ...qcm, ...open].join("\n\n");
}

let seq = 0;
async function courseWithFinal(text: string): Promise<string> {
  const { buildCourseRow } = await import("../lib/course-create");
  const { insertCourse } = await import("../db/courses-store");
  const { reloadCourses } = await import("../lib/courses");
  const row = buildCourseRow({ name: `Analyse barème ${++seq}`, code: `MATH-${200 + seq}`, language: "fr" }, "owner");
  await insertCourse(row);
  await reloadCourses();
  const { runWithCourse } = await import("../db/client");
  const { q } = await import("../db/q");
  const { detectFormat } = await import("../lib/format");
  await runWithCourse(row.id, async () => {
    await q.ensureTable("sources");
    await q.ensureTable("items");
    const sid = await q.insert(`INSERT INTO sources (type, title, path, year, recency_weight) VALUES (?,?,?,?,?)`, "final", "Final 2026", "refs/final-2026.pdf", 2026, 1);
    await q.insert(`INSERT INTO items (source_id, type, title, text) VALUES (?,?,?,?)`, sid, "exercise", "Final 2026", text);
    // La préparation détecte le format avec le modèle (factice ici) : c'est lui qui annonce 64.
    await detectFormat();
  });
  return row.id;
}

async function resolve(course: string): Promise<ExamFormat> {
  const { runWithCourse } = await import("../db/client");
  const { resolveExamFormat } = await import("../lib/exam-format");
  return runWithCourse(course, () => resolveExamFormat());
}

async function studyPlanFormat(course: string): Promise<string | null> {
  const { default: tool } = await import("../lib/mcp/tools/get-study-plan");
  const { inCourseOf } = await import("../lib/mcp/courses");
  const ctx = { inCourse: <T,>(ref: string | undefined, fn: (c: never) => Promise<T>) => inCourseOf("owner", ref, fn as never), appOrigin: "https://cortex.test" };
  const out = await (tool as unknown as { run: (a: unknown, c: unknown) => Promise<{ exam: { format: string | null } }> }).run({ course }, ctx);
  return out.exam.format;
}

async function whatComesUp(course: string, format: ExamFormat): Promise<string> {
  const { renderWhatComesUp } = await import("../lib/method/what-comes-up");
  return renderWhatComesUp({ matiere: course, format, dna: null, exams: [{ title: "Final 2026", year: 2026 }], day: "2026-12-23" }) ?? "";
}

// ───────────────────────────── le cas MATH-203 ─────────────────────────────

test("épreuve mixte aux points écrits : 62 points et « 12 QCM + 3 questions ouvertes » partout, malgré le 64 du modèle", async () => {
  const id = await courseWithFinal(mixedFinal());
  assert.equal(calls > 0, true, "la détection a bien interrogé le modèle factice");
  const f = await resolve(id);
  assert.deepEqual({ kind: f.kind, qcm: f.questionCount, open: f.openCount, pts: f.totalPoints }, { kind: "mixed", qcm: 12, open: 3, pts: 62 });

  const { planMockExam } = await import("../lib/exam-format");
  assert.deepEqual(planMockExam(f, {}), { generator: "qcm", qcmCount: 12, openCount: 3 }, "l'examen blanc suit : 12 QCM + 3 ouvertes");

  // Résumé du format (plan de l'examen blanc dans l'app, prompt du générateur QCM).
  assert.match(f.summary, /12 QCM \+ 3 questions ouvertes/);
  assert.match(f.summary, /62 points/);
  assert.doesNotMatch(f.summary, /64|44|\b12 questions\b/);

  // Fiche « ce qui tombe ».
  const note = await whatComesUp(id, f);
  assert.match(note, /12 QCM \+ 3 questions ouvertes/);
  assert.match(note, /62 points/);
  assert.doesNotMatch(note, /64|44|\b12 questions\b/);

  // Connecteur : plan de l'examen blanc (generate_mock_exam, set_exam_format…) et get_study_plan.
  const { examFormatOf } = await import("../lib/mcp/schemas");
  const mcp = examFormatOf(f);
  assert.match(mcp.summary, /12 multiple-choice \+ 3 open questions/);
  assert.match(mcp.summary, /62 points/);
  assert.doesNotMatch(mcp.summary, /64|\b12 questions\b/);
  assert.deepEqual({ open: mcp.open_count, pts: mcp.total_points }, { open: 3, pts: 62 });
  const plan = await studyPlanFormat(id);
  assert.match(plan ?? "", /12 multiple-choice \+ 3 open questions/);
  assert.match(plan ?? "", /62 points/);
});

test("points illisibles dans le texte de l'annale : aucun total, jamais celui du modèle", async () => {
  const id = await courseWithFinal(mixedFinal({ marks: false, total: null }));
  const f = await resolve(id);
  assert.equal(f.totalPoints, undefined);
  assert.doesNotMatch(f.summary, /64|points/);
  const note = await whatComesUp(id, f);
  assert.doesNotMatch(note, /64|\d+ points/);
  const { examFormatOf } = await import("../lib/mcp/schemas");
  assert.equal(examFormatOf(f).total_points, null);
  const { runWithCourse } = await import("../db/client");
  const { annaleExercisePoints } = await import("../lib/exam-points");
  const { examBudgetFor } = await import("../lib/exam-format");
  assert.equal(await runWithCourse(id, () => annaleExercisePoints()), null);
  assert.equal(examBudgetFor(id).points, 180, "budget de génération : un point par minute, pas le 64 du modèle");
});

test("somme des questions ≠ total imprimé : désaccord, aucun total affiché", async () => {
  const id = await courseWithFinal(mixedFinal({ total: 60 }));
  const f = await resolve(id);
  assert.equal(f.totalPoints, undefined);
  assert.doesNotMatch(await whatComesUp(id, f), /\d+ points/);
});

test("points par question sans total imprimé : la somme du code (62)", async () => {
  const id = await courseWithFinal(mixedFinal({ total: null }));
  assert.equal((await resolve(id)).totalPoints, 62);
});

test("total imprimé seul : il l'emporte sur le modèle", async () => {
  const id = await courseWithFinal(mixedFinal({ marks: false }));
  assert.equal((await resolve(id)).totalPoints, 62);
});

// ───────────────────────────── lecture du barème (pur) ─────────────────────────────
// Texte tel que l'ingestion le stocke (lib/sources) : une page par passage, plus aucun saut de ligne.
// Les formes viennent des vraies annales de MATH-203 passées par pdftotext.

test("Final 2026 : « Question 1 : (5 points) » et « This question is worth 3 points » donnent la somme 62", async () => {
  const { readPrintedScale } = await import("../lib/exam-scale");
  const qcm = [5, 2, 3, 3, 6, 3, 4, 4, 2, 4, 3, 3].map((p, i) => `Question ${i + 1} : (${p} points) Let f be a function. Which of the following holds?`);
  const open = [3, 7, 10].map((p, i) => `Question ${13 + i}: This question is worth ${p} points. Compute the flux through the surface.`);
  const text = ["Instructions: the number of indicated points if your answer is correct, 0 points if you give no answer or more than one, minus a third of the indicated points if your answer is incorrect.", ...qcm, ...open].join(" ");
  assert.deepEqual(readPrintedScale(text), { total: 62, printed: null, sum: 62, marks: 15 });
});

test("Final 2025 : « 1. [2 points] » numérotés et le tableau « Total: 77 » de la garde s'accordent", async () => {
  const { readPrintedScale } = await import("../lib/exam-scale");
  const pts = [2, 3, 4, 4, 3, 2, 2, 2, 4, 2, 5, 4, 6, 2, 4, 5, 3, 6, 9, 5];
  const table = `Question Points Score ${pts.map((p, i) => `${i + 1} ${p}`).join(" ")} Total: 77 MATH-203(d) Final Exam, Page 2 of 8`;
  const body = pts.map((p, i) => `${i + 1}. [${p} points] Let F(x, y, z) = (yz, −xz, xy) on t ∈ [0, 1].`).join(" ");
  assert.deepEqual(readPrintedScale(`${table} ${body}`), { total: 77, printed: 77, sum: 77, marks: 20 });
});

test("Examen 2022-23 : 10 QCM sans barème écrit puis des questions notées, sans total imprimé → aucun total", async () => {
  const { readPrintedScale } = await import("../lib/exam-scale");
  const qcm = Array.from({ length: 10 }, (_, i) => `Question ${i + 1} Soit la série de Fourier de f.`);
  const open = [5, 4, 10, 4, 12, 14, 7].map((p, i) => `Question ${11 + i} (cette question est notée sur ${p} points) : Calculer.`);
  const text = ["+1 point si la réponse est correcte, 0 point si il n'y a aucune réponse. +1/1/60+", ...qcm, ...open].join(" ");
  const s = readPrintedScale(text);
  assert.equal(s.total, null);
  assert.equal(s.marks, 7);
});

test("autres écritures du barème : « [4 pts] », « (/5) », « — 2 pts », « : /7 », « (1,5 point) »", async () => {
  const { readPrintedScale } = await import("../lib/exam-scale");
  const text = "Exercice 1 [4 pts] Calculer. Exercice 2 (/5) Étudier la série. Exercice 3 — 2 pts Montrer. Exercice 4 : /7 Résoudre. Exercice 5 (1,5 point) Conclure.";
  assert.deepEqual(readPrintedScale(text), { total: 19.5, printed: null, sum: 19.5, marks: 5 });
});

test("dates, fractions, pénalités, sous-totaux et nombres de l'énoncé ne sont pas des barèmes ; un total répété reste un total", async () => {
  const { readPrintedScale } = await import("../lib/exam-scale");
  const text = "Examen du 12/01/2026, page 1/8. Chaque bonne réponse rapporte 3 points ; une réponse fausse retire 1 point. Total : 10 points " +
    "Question 1 (4 points) On pose x = 1/2. Sous-total : 4 points Question 2 (6 points) On place 4 points distincts. TOTAL /10";
  assert.deepEqual(readPrintedScale(text), { total: 10, printed: 10, sum: 10, marks: 2 });
  // « 4 points distincts » dans l'énoncé de l'exercice 1 n'est pas son barème : il n'en a pas.
  assert.equal(readPrintedScale("Exercice 1 : On place 4 points distincts. Exercice 2 (3 points) Calculer.").total, null);
});

test("deux totaux imprimés différents, une seule question notée, rien d'écrit : aucun total", async () => {
  const { readPrintedScale } = await import("../lib/exam-scale");
  assert.equal(readPrintedScale("Total : 40 points Question 1 (20 points) Question 2 (20 points) Total : 50 points").total, null);
  assert.equal(readPrintedScale("Pas un seul point écrit dans cet énoncé.").total, null);
  assert.equal(readPrintedScale("Question 1 (5 points) seulement").total, null, "une seule question notée ne fait pas un barème");
});

test("le barème d'une question ne se lit jamais chez la suivante ni dans son énoncé (« for 4 points »)", async () => {
  const { readPrintedScale } = await import("../lib/exam-scale");
  // Question 1 sans barème, courte : le « worth 3 points » est celui de la question 2.
  assert.equal(readPrintedScale("Question 1 Short? Question 2: This question is worth 3 points. Question 3: This question is worth 4 points.").total, null);
  assert.equal(readPrintedScale("Exercise 1 Find the line for 4 points in the plane. Exercise 2 (3 points) Compute.").total, null);
});

test("l'examen généré suit : ses QCM se partagent le total lu moins ses ouvertes, quand il a la composition de l'annale", async () => {
  const { fitQcmPoints } = await import("../lib/qcm-latex");
  const fmt = { totalPoints: 62, questionCount: 12, openCount: 3 };
  // Le modèle disait 3,67 par QCM (12 × 3,67 = 44) : la garde annonçait 64.
  const pts = fitQcmPoints(Array(12).fill(3.67), 20, 3, fmt);
  assert.ok(pts, "composition de l'annale : points recalés");
  assert.equal(pts!.reduce((s, p) => s + p, 0), 42);
  assert.ok(pts!.every((p) => p * 2 === Math.round(p * 2)), `demi-points au plus : ${pts!.join(", ")}`);
  assert.equal(fitQcmPoints(Array(10).fill(3.67), 20, 3, fmt), null, "autre composition : le total de l'annale ne vaut pas");
  assert.equal(fitQcmPoints(Array(12).fill(3.67), 20, 3, { ...fmt, totalPoints: null }), null, "total inconnu : rien à recaler");
  assert.equal(fitQcmPoints(Array(12).fill(3.67), 70, 3, fmt), null, "ouvertes au-delà du total : rien d'inventé");
});

// ───────── relecture finale de #106 : quatre totaux faux présentés comme sûrs ─────────

test("un nombre entre parenthèses sans unité n'est pas un barème (« Exercice 1. (1) Calculer », renvois d'équation)", async () => {
  const { readPrintedScale } = await import("../lib/exam-scale");
  const four = [1, 2, 3, 4].map((n) => `Exercice ${n}. (1) Calculer l'intégrale de f sur [0,1].`).join(" ");
  assert.equal(readPrintedScale(four).total, null);
  assert.equal(readPrintedScale("Exercise 1 (25) holds for all x. Exercise 2 (12) gives the bound.").total, null);
  // La forme « (/5) » reste un barème, l'unité y est sous-entendue.
  assert.equal(readPrintedScale("Question 1 (/5) Calculer. Question 2 (/3) Montrer.").total, 8);
  // « (4 P.) » : l'abréviation allemande est une unité.
  assert.equal(readPrintedScale("Aufgabe 1 (4 P.) Berechnen. Aufgabe 2 (6 P.) Zeigen.").total, 10);
});

test("de bout en bout : 4 exercices numérotés « (1) » ne donnent pas « 4 points » au format ni aux prompts", async () => {
  const four = [1, 2, 3, 4].map((n) => `Exercice ${n}. (1) Calculer l'intégrale de f sur [0,1] et justifier.`).join(" ");
  const id = await courseWithFinal(four);
  const f = await resolve(id);
  assert.equal(f.totalPoints, undefined);
  assert.doesNotMatch(f.summary, /\d+ points/);
  const { runWithCourse } = await import("../db/client");
  const { formatContextFor } = await import("../lib/exam-format");
  const ctx = await runWithCourse(id, () => formatContextFor(id));
  assert.ok(!ctx || !ctx.totalPoints, `aucun total dans les prompts (${JSON.stringify(ctx?.totalPoints)})`);
});

test("une numérotation qui repart à 1 : les parties sont additionnées si elles sont écrites, sinon aucun total (jamais 10)", async () => {
  const { readPrintedScale } = await import("../lib/exam-scale");
  assert.equal(readPrintedScale("Partie A Question 1 (5 pts) Calculer. Question 2 (5 pts) Montrer. Partie B Question 1 (10 pts) Calculer. Question 2 (10 pts) Montrer.").total, 30);
  assert.equal(readPrintedScale("Part I 1. [5 points] Compute. 2. [5 points] Show. Part II 1. [10 points] Compute. 2. [10 points] Show.").total, 30);
  assert.equal(readPrintedScale("Question 1 (5 pts) Calculer. Question 2 (5 pts) Montrer. Question 1 (10 pts) Calculer. Question 2 (10 pts) Montrer.").total, null);
  assert.equal(readPrintedScale("1. [5 points] Compute. 2. [5 points] Show. 1. [10 points] Compute. 2. [10 points] Show.").total, null);
});

test("« 3 points A, B, C » ou « 3 points distincts » après un en-tête est un énoncé, pas un barème", async () => {
  const { readPrintedScale } = await import("../lib/exam-scale");
  assert.equal(readPrintedScale("Exercice 1 : 5 points Calculer l'aire. Exercice 2 : 3 points A, B, C sont non alignés. Montrer…").total, null);
  assert.equal(readPrintedScale("Exercice 1 : 5 points Calculer. Exercice 2 : 3 points distincts du plan sont donnés.").total, null);
  // Le barème annoncé reste lu quand l'énoncé commence par un mot.
  assert.equal(readPrintedScale("Question 1 — 2 pts Calculer f. Question 2 — 3 points. Soit g.").total, 5);
});

test("« Total : 4 exercices » n'est pas un total de points", async () => {
  const { readPrintedScale } = await import("../lib/exam-scale");
  assert.equal(readPrintedScale("Durée : 3 heures. Total : 4 exercices. Exercice 1 Calculer. Exercice 2 Montrer.").total, null);
  assert.equal(readPrintedScale("Total : 4 exercices, documents interdits.").printed, null);
  // Les totaux de points restent lus.
  assert.equal(readPrintedScale("Total : 62 points").total, 62);
  assert.equal(readPrintedScale("Note finale. Total: 77").total, 77);
  assert.equal(readPrintedScale("TOTAL /10 Exercice 1 (4 pts) a. b. Exercice 2 (6 pts)").total, 10);
});

test("un lot de QCM sans résumé résolu ne cite jamais le résumé du modèle (« 64 points au total »)", async () => {
  const id = await courseWithFinal(mixedFinal());
  const { runWithCourse } = await import("../db/client");
  const { generateQcmBatch } = await import("../lib/qcm");
  const from = prompts.length;
  await runWithCourse(id, () => generateQcmBatch([{ label: "gradient" } as never], 1, () => {}, undefined, undefined, {
    passages: [{ src: "cours", text: "Le gradient d'une fonction polynomiale." }],
  })).catch(() => []);
  const systems = prompts.slice(from).flatMap((b) => (JSON.parse(b) as { messages: { role: string; content: string }[] }).messages.filter((m) => m.role === "system").map((m) => m.content));
  assert.ok(systems.length > 0, "le lot a interrogé le modèle");
  const sent = systems.join("\n");
  const line = sent.split("\n").find((l) => l.startsWith("Format du cours")) ?? "";
  assert.equal(/64 points|44 points/.test(sent), false, line);
  assert.match(line, /12 QCM \+ 3 questions ouvertes/, "le résumé du format résolu par le code");
});

// ───────── contre-exemples de la relecture des corrections (mp-code-review) ─────────

test("énumérations géométriques sous toutes leurs formes : jamais un barème ; une sous-question « a) », « A) », « I. » après le barème, si", async () => {
  const { readPrintedScale } = await import("../lib/exam-scale");
  for (const geo of ["3 points ABC sont alignés", "3 points (A, B, C) du plan", "3 points, A, B, C sont donnés", "3 points M, N et P"]) {
    assert.equal(readPrintedScale(`Exercice 1 : 5 points Calculer l'aire. Exercice 2 : ${geo}.`).total, null, geo);
  }
  assert.equal(readPrintedScale("Exercice 1 : 5 points a) Calculer. b) Montrer. Exercice 2 : 6 points I. Calcul. II. Preuve.").total, 11);
  assert.equal(readPrintedScale("Question 1 — 4 points A) Montrer. Question 2 — 2 pts. calculer f.").total, 6);
});

test("« Total : 20 QCM », « Total: 4 Aufgaben », « 4 Fragen », « 4 Ex. » ne sont pas des totaux de points", async () => {
  const { readPrintedScale } = await import("../lib/exam-scale");
  for (const t of ["Total: 20 QCM", "Total: 4 Aufgaben", "Total: 4 Fragen", "Total : 4 Ex. au choix", "Total : 12 MCQ"]) {
    assert.equal(readPrintedScale(`${t}. Durée 3 h.`).printed, null, t);
  }
  assert.equal(readPrintedScale("Total: 77 MATH-203(d) Final Exam").printed, 77, "un en-tête de page après le total ne l'annule pas");
});

test("une partie citée dans un énoncé n'ouvre pas une nouvelle suite ; un renvoi en minuscule n'est pas un en-tête", async () => {
  const { readPrintedScale } = await import("../lib/exam-scale");
  assert.equal(readPrintedScale("Question 1 (5 points) Calculer. Question 2 (5 points) Montrer. Question 3 (5 points) Voir la partie 2 : question 1 (3 points) du cours.").total, 15);
  assert.equal(readPrintedScale("Question 1 (5 points) Calculer. Question 2 (5 points) dans la section 2, la question 1 (3 pts) est reprise.").total, 10);
  assert.equal(readPrintedScale("Question 1 (5 points) a. Question 2 (5 points) b. Question 3 (5 points) Dans la question 4 (2 points) on change f.").total, 15);
  assert.equal(readPrintedScale("Exercice 1 (5 pts) Calculer. Exercice 2 (5 pts) Comme dans l'exercice 1, montrer.").total, 10);
  // Les parties réelles s'additionnent toujours, en capitales comme en titre.
  assert.equal(readPrintedScale("PARTIE A Question 1 (5 pts) x. Question 2 (5 pts) y. PARTIE B — Algèbre Question 1 (10 pts) z. Question 2 (10 pts) t.").total, 30);
});

test("une consigne de notation (« une bonne réponse vaut 1 point », « out of 4 marks ») n'est pas le barème d'une question", async () => {
  const { readPrintedScale } = await import("../lib/exam-scale");
  assert.equal(readPrintedScale("Question 1 Chaque réponse fausse out of 4 marks est ignorée. Question 2 (3 points) Calculer.").total, null);
  assert.equal(readPrintedScale("Question 1 Une bonne réponse vaut 1 point. Question 2 (3 points) Calculer.").total, null);
  assert.equal(readPrintedScale("Question 1: This question is worth 3 points. Question 2 (cette question est notée sur 4 points) Calculer.").total, 7);
});
