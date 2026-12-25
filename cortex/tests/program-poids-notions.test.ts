/**
 * POIDS DES NOTIONS (23/12/2026) : en préparant un cours d'électromagnétisme, la notion « Ondes »
 * sortait à 4 %, « vue 0 fois », alors que le dernier exercice du final (25 points sur 100) porte
 * dessus. « 0 fois » (times_in_exams = occurrences de l'index, sinon exam_count) ne s'écrit que par
 * l'analyse résumée (`analyzeBlueprint`, repli quand l'index exercice par exercice est vide) : elle
 * remplissait 16 000 caractères d'annales dans l'ordre des sources, corrigés compris ; le long
 * corrigé du final passait avant son énoncé et mangeait le budget, la fin de l'épreuve et les
 * mi-semestres n'étaient jamais lus, et le modèle donnait un petit poids « au programme, pas encore
 * tombé » à la notion du 4e exercice. Le chemin par l'index, lui, pondérait au simple nombre
 * d'exercices. Un faux fournisseur local enregistre le prompt ; cours fictif, aucun appel réel.
 * Même scénario sur Postgres réel : tests/program-poids-notions-pg.test.ts.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { FAKE_MODEL_ENV, assertIndexPath, assertSummaryPath, createCourse, seedAnnales, startFakeModel } from "./helpers/annales-poids";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cortex-poids-notions-"));
process.env.CORTEX_DATA_DIR = tmp;
process.env.MAX_COURSES_CREATED_PER_HOUR = "unlimited";

let model: Awaited<ReturnType<typeof startFakeModel>>;
let course = "";

before(async () => {
  model = await startFakeModel();
  course = await createCourse();
});

after(() => {
  model.close();
  for (const k of ["CORTEX_DATA_DIR", "MAX_COURSES_CREATED_PER_HOUR", ...FAKE_MODEL_ENV]) delete process.env[k];
  fs.rmSync(tmp, { recursive: true, force: true });
});

test("final de 4 × 25 points + long corrigé + 2 mi-semestres : le 4e exercice est lu par le modèle et sa notion n'est pas marginale", async () => {
  await assertSummaryPath(course, model.prompts);
});

test("chemin par l'index exercice par exercice : le barème et le genre de l'épreuve font le poids, pas le seul nombre d'exercices", async () => {
  await assertIndexPath(course, model.prompts);
});

test("deux finals de la même année sans numéro (« Final 2025 », « rattrapage ») : les deux sont lus comme des énoncés, exercice par exercice", async () => {
  model.prompts.length = 0;
  await seedAnnales(course, { rattrapage: true });
  const { runWithCourse } = await import("../db/client");
  const { analyzeBlueprint } = await import("../lib/program");
  const res = await runWithCourse(course, () => analyzeBlueprint());
  assert.match(model.prompts[0], /\[A\d-E2 · 50 pts\] Exercice 2 \(50 points\)\nImage par un miroir sphérique/, "le rattrapage a ses repères d'exercice");
  assert.doesNotMatch(model.prompts[0], /rattrapage · corrigé/);
  const optique = res.topics.find((t) => t.label.startsWith("Optique"));
  assert.ok(optique && optique.examCount === 1 && optique.examWeight > 10, `notion du rattrapage : ${optique?.examWeight} %`);
});

test("découpe d'un énoncé : en-têtes numérotés à la suite, la plus grosse unité l'emporte, barème lu dans l'en-tête seulement", async () => {
  const { splitExercises } = await import("../lib/annale-exercises");
  const text = [
    "EXAMEN FINAL — durée 3 h — total 100 points",
    "Exercice 1 (30 points)",
    "Question 1 (10 points) : calculer E.",
    "Question 2 : en déduire V. Voir aussi l'exercice 3.",
    "Exercice 2 — 20 pts",
    "Question 1 : bilan.",
    "  ## Exercice 3",
    "[/50]",
    "Une onde plane.",
    "Exercice 3 bis : rappel (même numéro, ne coupe rien)",
  ].join("\n");
  const exos = splitExercises(text);
  assert.deepEqual(exos.map((e) => [e.n, e.points]), [[1, 30], [2, 20], [3, 50]]);
  assert.match(exos[2].text, /Exercice 3 bis/);
  assert.doesNotMatch(exos[0].text, /EXAMEN FINAL/, "la page de garde n'est pas un exercice");
  // En-tête sans barème : celui de sa première sous-question n'est pas le sien.
  assert.deepEqual(splitExercises("Exercice 1\nQuestion 1 (10 points)\nExercice 2\n(25 points)\nb").map((e) => e.points), [null, 25]);
  assert.deepEqual(splitExercises("Exercice 1\n(a) Calculer f'(x) [5 points]\nExercice 2\nOn considère 4 points distincts.").map((e) => e.points), [null, null]);
  // Une numérotation qui repart à 1 (partie B) ouvre une nouvelle série, rien n'est avalé.
  assert.equal(splitExercises("Exercise 1 (10 marks)\na\nExercise 2\nb\nPart B\nExercise 1\nc\nExercise 2\nd").length, 4);
  assert.equal(splitExercises("Exercise 1 (10 marks)\na\nExercise 2\nb")[0].points, 10);
  // Seules des questions : elles font les exercices.
  assert.deepEqual(splitExercises("Question 1\nfoo\nQuestion 2 (4 Punkte)\nbar").map((e) => [e.n, e.points]), [[1, null], [2, 4]]);
  // Numérotation romaine ; rien de reconnu → [] (l'épreuve se lit d'un bloc).
  assert.deepEqual(splitExercises("Problem I\na\nProblem II\nb").map((e) => e.n), [1, 2]);
  assert.deepEqual(splitExercises("Un texte sans en-tête.\nExercice 4 cité seul."), []);
  assert.deepEqual(splitExercises("Aufgabe 1\na\nAufgabe 2 (12,5 Punkte)\nb\nAufgabe 3\nc").map((e) => e.points), [null, 12.5, null]);
});

test("poids calculés : un exercice partagé entre deux notions se partage, une notion jamais tombée reste petite, sans repère le modèle décide", async () => {
  const { exerciseShares, topicWeights, UNSEEN_TOTAL_MAX, UNSEEN_WEIGHT_MAX } = await import("../lib/annale-exercises");
  const shares = exerciseShares([
    { id: "A1", kind: "final", exercises: [{ id: "A1-E1", points: 60 }, { id: "A1-E2", points: 40 }] },
    { id: "A2", kind: "midterm", exercises: [{ id: "A2-E1", points: null }, { id: "A2-E2", points: null }] },
  ], "final");
  assert.deepEqual([...shares.values()], [45, 30, 12.5, 12.5]);
  const { weights: w, uncited } = topicWeights([
    { exercises: ["A1-E1"], modelWeight: 10 },
    { exercises: ["[A1-E2 · 40 pts]", "A2-E1"], modelWeight: 10 },
    { exercises: ["A1-E2", "A2-E1"], modelWeight: 10 },
    { exercises: [], modelWeight: 70 },
    { exercises: ["Z9-E9"], modelWeight: 1 },
  ], shares)!;
  assert.deepEqual(w.map((x) => x.count), [1, 2, 2, 0, 0]);
  assert.equal(w[3].weight, UNSEEN_WEIGHT_MAX, "notion jamais tombée : plafonnée");
  assert.ok(w[0].weight > w[1].weight && w[1].weight === w[2].weight);
  assert.ok(Math.abs(w.reduce((s, x) => s + x.weight, 0) - 100) < 0.5);
  assert.deepEqual(uncited, ["A2-E2"], "l'exercice qu'aucune notion ne cite est signalé");
  // Trente notions « au programme » ne prennent pas le poids des annales.
  const many = topicWeights([{ exercises: ["A1-E1", "A1-E2", "A2-E1", "A2-E2"], modelWeight: 1 }, ...Array.from({ length: 30 }, () => ({ exercises: [], modelWeight: 10 }))], shares)!;
  assert.ok(many.weights[0].weight >= 100 - UNSEEN_TOTAL_MAX - 0.5, `notion tombée : ${many.weights[0].weight} %`);
  assert.equal(topicWeights([{ exercises: undefined, modelWeight: 50 }], shares), null);
});

test("barème d'un en-tête lu par le lecteur unique de lib/exam-scale : formes du texte à plat, jamais un nombre de l'énoncé", async () => {
  const { splitExercises } = await import("../lib/annale-exercises");
  const { headingMark } = await import("../lib/exam-scale");
  const pts = (t: string) => splitExercises(t).map((e) => e.points);
  // « Exercice 4 (25 points) », avec ou sans titre entre le numéro et le barème.
  assert.deepEqual(pts("Exercice 1 (25 points)\na\nExercice 2\nb\nExercice 3\n(25 points)\nc\nExercice 4 (25 points)\nd"), [25, null, 25, 25]);
  assert.deepEqual(pts("Exercice 1 : Électrostatique (30 points)\na\nExercice 2 — Ondes [20 pts]\nb"), [30, 20]);
  assert.deepEqual(pts("Aufgabe 1\na\nAufgabe 2 (12,5 Punkte)\nb"), [null, 12.5]);
  // Formes que le lecteur à plat connaît : « : /7 », « — 2 pts », « worth 3 points », « notée sur 5 points ».
  assert.deepEqual(pts("Exercice 1 : /7\na\nExercice 2 — 2 pts\nb"), [7, 2]);
  assert.deepEqual(pts("Question 1: This question is worth 3 points.\na\nQuestion 2 (cette question est notée sur 5 points)\nb"), [3, 5]);
  assert.deepEqual(pts("Exercice 1 – Électrostatique – 25 points\na\nExercice 2 — Ondes — 25 pts\nb"), [25, 25]);
  // Un nombre de l'énoncé sur la ligne d'en-tête n'est pas un barème (l'ancien lecteur lisait 4).
  assert.deepEqual(pts("Exercice 1 : on place 4 points distincts\na\nExercice 2\nb"), [null, null]);
  // Le même lecteur, à plat (lib/exam-scale) : un titre entre l'en-tête et son barème.
  const { readPrintedScale } = await import("../lib/exam-scale");
  assert.equal(readPrintedScale("Exercice 1 : Électrostatique (25 points) Sphère. Exercice 2 : Ondes (25 points) Onde plane.").total, 50);
  assert.equal(headingMark(" (25 points)"), 25);
  assert.equal(headingMark(" : on place 4 points distincts"), null);
  // Une phrase d'énoncé puis le barème d'une sous-question (texte à plat) : pas le barème de l'en-tête.
  assert.equal(headingMark(" Soit f continue. Montrer que f est bornée (3 points)"), null);
  assert.equal(headingMark(" Soit f… Partie 1 : calculer (3 points)"), null);
  assert.equal(headingMark(" Consider a particle of mass m. 1. Compute v [2 pts]"), null);
  assert.equal(readPrintedScale("Question 1 Soit f continue. Montrer que f est bornée (3 points) Question 2 Calculer l'intégrale (2 points)").total, null);
});

test("genre préparé : le genre DÉCLARÉ l'emporte sur les annales (partiel déclaré + 1 final + 2 partiels → poids des partiels en tête) ; sans déclaration, le final", async () => {
  const { examGenreOf, parseDeclaredFormat } = await import("../lib/exam-format");
  assert.equal(examGenreOf({ count: 3, finals: 1 }, null), "final");
  assert.equal(examGenreOf({ count: 3, finals: 1 }, parseDeclaredFormat({ kind: "exercises", genre: "midterm" })), "midterm");
  assert.equal(examGenreOf({ count: 0, finals: 0 }, parseDeclaredFormat({ kind: "exercises", exam_genre: "midterm" })), "midterm");
  assert.equal(examGenreOf({ count: 2, finals: 0 }, parseDeclaredFormat({ kind: "exercises", genre: "final" })), "final");
  assert.throws(() => parseDeclaredFormat({ kind: "exercises", genre: "quiz" }));

  const { runWithCourse } = await import("../db/client");
  const { updateCourseRow } = await import("../db/courses-store");
  const { declaredFormatColumn } = await import("../lib/course-create");
  const { reloadCourses } = await import("../lib/courses");
  const declare = async (genre: "midterm" | null) => {
    await updateCourseRow(course, "owner", { exam_format: genre ? declaredFormatColumn({ kind: "exercises", genre }) : null });
    await reloadCourses();
  };
  try {
    await declare("midterm");
    // Chemin par l'index (sans modèle) : les partiels ont la grosse part, le final la petite.
    const { aggregateTopicsFromIndex, programOverview, analyzeBlueprint } = await import("../lib/program");
    const { q } = await import("../db/q");
    const { ensureIndexSchema } = await import("../lib/exam-index");
    await seedAnnales(course);
    const overview = await runWithCourse(course, async () => {
      await ensureIndexSchema();
      await q.exec(`DELETE FROM exam_exercises`);
      const exo = (title: string, year: number, page: number, topic: string, points: number | null) =>
        q.run(`INSERT INTO exam_exercises (exam_title, exam_year, exam_page, topic, statement, points) VALUES (?,?,?,?,?,?)`, title, year, page, topic, `Énoncé ${topic}`, points);
      for (const [k, topic] of ["Électrostatique", "Magnétostatique", "Induction", "Ondes électromagnétiques"].entries()) await exo("Final 2025", 2025, k + 1, topic, 25);
      for (const [title, year] of [["Mi-semestre octobre 2024", 2024], ["Mi-semestre octobre 2025", 2025]] as const)
        for (let k = 1; k <= 4; k++) await exo(title, year, k, k <= 2 ? "Électrostatique" : "Circuits", null);
      await aggregateTopicsFromIndex({ clusters: [] });
      return programOverview();
    });
    const w = (label: string) => overview.topics.find((t) => t.label.startsWith(label))?.examWeight ?? 0;
    assert.ok(Math.abs(w("Circuits") - 37.5) < 0.5, `Circuits (moitié des deux partiels, préparés) : ${w("Circuits")} %`);
    assert.ok(Math.abs(w("Ondes") - 6.3) < 0.5, `Ondes (1/4 du final, autre genre) : ${w("Ondes")} %`);

    // Chemin résumé : les partiels passent devant le final dans ce que lit le modèle.
    model.prompts.length = 0;
    await runWithCourse(course, () => analyzeBlueprint());
    const p = model.prompts[0];
    assert.ok(p.indexOf("Mi-semestre octobre 2025 · partiel") < p.indexOf("Final 2025 · final"), "partiels en tête quand un partiel est déclaré");
  } finally {
    await declare(null);
  }
  // Sans déclaration : le final en tête (règle inchangée).
  model.prompts.length = 0;
  await seedAnnales(course);
  await runWithCourse(course, async () => (await import("../lib/program")).analyzeBlueprint());
  assert.ok(model.prompts[0].indexOf("Final 2025 · final") < model.prompts[0].indexOf("Mi-semestre octobre 2025 · partiel"), "final en tête sans déclaration");
});

test("poids des exercices : « (1) » sans unité n'est pas un barème, « 3 points A, B, C » non plus ; le poids des notions n'en est pas faussé", async () => {
  const { splitExercises, exerciseShares } = await import("../lib/annale-exercises");
  const text = [
    "Exercice 1. (1) Calculer la dérivée de f.",
    "Exercice 2 (2 points)",
    "Résoudre l'équation.",
    "Exercice 3 (20 points)",
    "Une onde plane progressive.",
  ].join("\n");
  const exos = splitExercises(text);
  assert.deepEqual(exos.map((e) => e.points), [null, 2, 20], "« (1) » est un renvoi d'équation, pas 1 point");
  const shares = exerciseShares([{ id: "A1", kind: "final", exercises: exos.map((e, k) => ({ id: `A1-E${k + 1}`, points: e.points })) }], "final");
  // Sans barème lu, l'exercice 1 prend le barème moyen des autres (11) : 11/33, 2/33, 20/33.
  assert.deepEqual([...shares.values()].map((v) => Math.round(v * 10) / 10), [33.3, 6.1, 60.6]);
  assert.deepEqual(splitExercises("Exercice 1 (5 points)\na\nExercice 2 : 3 points A, B, C sont alignés.\nb").map((e) => e.points), [5, null]);
  const { headingMark } = await import("../lib/exam-scale");
  assert.equal(headingMark(". (1) Calculer"), null);
  assert.equal(headingMark(" : 3 points A, B, C sont alignés"), null);
  assert.equal(headingMark(" (/5)"), 5, "« (/5) » reste un barème sans unité");
  // Titre puis tiret : des points géométriques restent un énoncé, un vrai barème reste lu.
  assert.equal(headingMark(" Géométrie – 3 points A, B, C sont alignés"), null);
  assert.equal(headingMark(" : Triangle – 4 points distincts du plan"), null);
  assert.equal(headingMark(" – Ondes – 25 points"), 25);
  // Texte à plat : le barème d'une sous-question n'est pas celui de l'exercice, un total sûr reste sûr.
  const { readPrintedScale } = await import("../lib/exam-scale");
  assert.equal(readPrintedScale("Exercice 1 : Ondes Question 1 (3 points) Calculer. Exercice 2 : Optique Question 1 (2 points) Tracer.").total, null);
  assert.equal(readPrintedScale("Exercice 1 : Ondes Question 1 (3 points) Calculer. Exercice 2 (10 points) Tracer. Total : 20 points").total, 20);
  assert.equal(readPrintedScale("Exercice 1 Soit n — 4 points distincts du plan. Exercice 2 — 6 points").total, null);
});
