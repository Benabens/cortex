/**
 * PROFIL GÉNÉRIQUE SELON LA DISCIPLINE ET LA LANGUE (lib/profiles/generic).
 *
 * Avant : un seul archétype « exercice d'examen » orienté final STEM (artefact
 * concret, nombres non ronds, ~180 pts), donc UN slot qui absorbait tout
 * l'examen, et des consignes « 100 % ANGLAIS » quelle que soit la langue du
 * cours. Verrouillé ici : la langue de l'examen (celle du cours, sauf annales
 * contraires), des archétypes propres aux matières non-STEM (argumentation
 * avec grille, critique de texte, compréhension fine), et plusieurs sujets
 * couvrant des notions différentes.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cortex-generic-profile-"));
process.env.CORTEX_DATA_DIR = tmp;

before(async () => {
  delete process.env.CORTEX_USER;
  const { ensureCoursesLoaded } = await import("../lib/courses");
  await ensureCoursesLoaded();
});

after(() => {
  delete process.env.CORTEX_DATA_DIR;
  fs.rmSync(tmp, { recursive: true, force: true });
});

let seq = 0;
async function newCourse(over: Record<string, unknown> = {}): Promise<string> {
  const { buildCourseRow } = await import("../lib/course-create");
  const { insertCourse } = await import("../db/courses-store");
  const { reloadCourses } = await import("../lib/courses");
  const row = buildCourseRow({ name: `Cours profil ${++seq}`, ...over }, "owner");
  await insertCourse(row);
  await reloadCourses();
  return row.id;
}

async function seed(course: string, sources: [type: string, title: string, text: string][], topics: string[] = []): Promise<void> {
  const { runWithCourse } = await import("../db/client");
  const { q } = await import("../db/q");
  await runWithCourse(course, async () => {
    for (const t of ["sources", "items", "topics"]) await q.ensureTable(t);
    for (const [type, title, text] of sources) {
      const sid = await q.insert(`INSERT INTO sources (type, title, path, year, recency_weight) VALUES (?,?,?,?,?)`, type, title, `${type}/${title}`, null, 1);
      await q.insert(`INSERT INTO items (source_id, type, title, text) VALUES (?,?,?,?)`, sid, type, title, text);
    }
    for (const [i, label] of topics.entries()) await q.run(`INSERT INTO topics (label, exam_weight, exam_count) VALUES (?,?,?)`, label, 10 - i, 1);
  });
}

/** Résout le format (comme le worker avant de générer), puis rend le profil du cours. */
async function profileOf(course: string, opts: { count?: number; focus?: string } = {}) {
  const { runWithCourse } = await import("../db/client");
  const { resolveExamFormat } = await import("../lib/exam-format");
  const { getProfile } = await import("../lib/course-profile");
  return runWithCourse(course, async () => {
    await resolveExamFormat();
    const p = getProfile(course);
    return { p, slots: await p.buildBlueprint(opts) };
  });
}

const PROSE = "Le nudge est une intervention qui modifie l'architecture du choix sans interdire aucune option ni changer significativement les incitations économiques. " +
  "Thaler et Sunstein parlent de paternalisme libéral. Les biais cognitifs, comme l'ancrage ou le cadrage, expliquent pourquoi l'option par défaut est si puissante.";
const MATHS = "Soit f(x) = 3x^2 + 2x - 5. On calcule f'(x) = 6x + 2 = 0 donc x = -1/3. La matrice A = [[2, 1], [1, 3]] a pour valeurs propres λ = (5 ± √5)/2. " +
  "∑_{k=1}^{n} k = n(n+1)/2 et ∫_0^1 x^2 dx = 1/3, σ^2 = E[X^2] - E[X]^2 = 0.25.";

test("discipline : le code du cours tranche, sinon la densité mathématique du corpus", async () => {
  const { inferDiscipline } = await import("../lib/exam-format");
  assert.equal(inferDiscipline({ code: "HUM-285", sample: MATHS }), "humanities");
  assert.equal(inferDiscipline({ code: "MATH-111", sample: PROSE }), "stem");
  assert.equal(inferDiscipline({ code: "", sample: MATHS.repeat(3) }), "stem");
  assert.equal(inferDiscipline({ code: "", sample: PROSE.repeat(3) }), "humanities");
  assert.equal(inferDiscipline({ code: "", sample: "" }), "stem", "sans rien pour trancher : comportement historique");
});

test("cours en français sans annale : les consignes sont en français, plus jamais « 100% ANGLAIS »", async () => {
  const id = await newCourse({ code: "HUM-285", language: "fr", examFormat: { kind: "essay", questionCount: 2 } });
  await seed(id, [["course_pdf", "Nudges", PROSE]]);
  const { p } = await profileOf(id);
  assert.match(p.directivesBlock(), /LANGUE : 100% FRANÇAIS/);
  assert.doesNotMatch(p.directivesBlock(), /ANGLAIS/);
  assert.match(p.promptIntroBatch(2).join("\n"), /EN FRANÇAIS/);
  assert.doesNotMatch(p.promptIntroBatch(2).join("\n"), /EN ANGLAIS/);
});

test("des annales en anglais gardent des consignes en anglais, à l'identique", async () => {
  const id = await newCourse({ code: "MATH-999", language: "fr" });
  await seed(id, [["final", "Final 2024", "Final exam. Answer all the questions. For each of the following statements, choose the correct answer. The gradient of the loss is computed with respect to the weights and the model is trained on the data. " + MATHS]]);
  const { p } = await profileOf(id);
  assert.match(p.directivesBlock(), /  - LANGUE : 100% ANGLAIS — titres ET corps de tous les énoncés et corrigés en anglais\./);
  assert.match(p.directivesBlock(), /nombres NON RONDS/);
});

test("matière SHS en essai : argumentation avec grille et critique de texte, plusieurs sujets, rien de STEM", async () => {
  const id = await newCourse({ code: "HUM-286", language: "fr", examFormat: { kind: "essay", questionCount: 2 } });
  await seed(id, [["course_pdf", "Nudges", PROSE]], ["Nudges et architecture du choix", "Biais cognitifs", "Leadership transformationnel", "Désinformation générative"]);
  const { p, slots } = await profileOf(id);
  assert.ok(slots.length >= 2, `plusieurs sujets (${slots.length})`);
  const briefs = slots.map((s) => s.brief).join("\n");
  assert.match(briefs, /argument/i);
  assert.match(briefs, /grille/i);
  assert.doesNotMatch(briefs + p.directivesBlock(), /NON RONDS|artefact concret/i);
  assert.ok(p.archetypes.some((a) => /critique/.test(a.id)), p.archetypes.map((a) => a.id).join(", "));
});

test("cours générique à exercices : jamais un slot unique, chaque exercice sur une notion différente", async () => {
  const id = await newCourse({ code: "PHYS-777", language: "fr", examFormat: { kind: "exercises" } });
  await seed(id, [["course_pdf", "Mécanique", MATHS]], ["Cinématique du point", "Oscillateur harmonique", "Travail et énergie", "Moment cinétique"]);
  const { slots } = await profileOf(id);
  assert.ok(slots.length >= 3, `plusieurs exercices (${slots.length})`);
  const themes = slots.map((s) => /THÈME : « ([^»]+) »/.exec(s.brief)?.[1]);
  assert.ok(themes.every(Boolean), slots.map((s) => s.brief).join("\n"));
  assert.equal(new Set(themes).size, themes.length, `notions distinctes : ${themes.join(" | ")}`);
});

/**
 * Plan de cours à chapitres pondérés : chaque notion rattachée à son chapitre (topics.plan_chapter_id),
 * poids d'examen en % comme les rend l'analyse du programme.
 */
async function seedPlan(course: string, chapters: [title: string, notions: [label: string, weight: number][]][]): Promise<void> {
  const { runWithCourse } = await import("../db/client");
  const { q } = await import("../db/q");
  await runWithCourse(course, async () => {
    for (const t of ["sources", "items", "topics", "plan_chapters"]) await q.ensureTable(t);
    for (const [seq, [title, notions]] of chapters.entries()) {
      const cid = await q.insert(`INSERT INTO plan_chapters (seq, lecture_no, title) VALUES (?,?,?)`, seq, seq + 1, title);
      for (const [label, weight] of notions) await q.run(`INSERT INTO topics (label, exam_weight, exam_count, plan_chapter_id) VALUES (?,?,?,?)`, label, weight, 1, cid);
    }
  });
}

/** Poids réels de l'analyse de PHYS-114 (prod du 27/12, job 23), en données synthétiques. */
const PHYS_PLAN: [string, [string, number][]][] = [
  ["Électrostatique", [["Champ électrique et loi de Gauss", 24.4], ["Potentiel électrique et condensateurs", 21.9], ["Dipôle électrique", 2.5]]],
  ["Circuits électriques", [["Circuits RC en régime transitoire", 5], ["Lois de Kirchhoff", 3]]],
  ["Force magnétique et induction", [["Force de Lorentz et loi de Faraday", 16.9]]],
  ["Ondes", [["Ondes mécaniques et interférences", 16.9]]],
  ["Optique géométrique", [["Lentilles minces", 2]]],
];
const chapterOf = (label: string) => PHYS_PLAN.find(([, ns]) => ns.some(([l]) => l === label))?.[0] ?? `?${label}`;
const themesOf = (slots: { brief: string }[]) => slots.map((s) => /THÈME : « ([^»]+) »/.exec(s.brief)?.[1] ?? "");

test("petit examen écrit : un exercice par chapitre, par poids décroissant, avant d'en doubler un (PHYS-114, job 23)", async () => {
  const id = await newCourse({ code: "PHYS-778", language: "fr", examFormat: { kind: "exercises" } });
  await seed(id, [["course_pdf", "Électromagnétisme", MATHS]]);
  await seedPlan(id, PHYS_PLAN);
  const { slots } = await profileOf(id, { count: 4 });
  const blocks = themesOf(slots).map(chapterOf);
  assert.equal(slots.length, 4);
  assert.deepEqual(blocks, ["Électrostatique", "Force magnétique et induction", "Ondes", "Circuits électriques"], themesOf(slots).join(" | "));
  // Plus d'exercices que de chapitres : chacun au moins une fois, puis le plus lourd doublé.
  const six = themesOf((await profileOf(id, { count: 6 })).slots).map(chapterOf);
  assert.equal(six.length, 6);
  assert.equal(new Set(six).size, 5, six.join(" | "));
  assert.equal(six.filter((b) => b === "Électrostatique").length, 2, six.join(" | "));
});

test("focus qui nomme des blocs : chaque bloc nommé a son exercice, le focus ne remplace plus 1-2 sujets (PHYS-114, job 23)", async () => {
  const { focusSlots } = await import("../lib/exam");
  const id = await newCourse({ code: "PHYS-779", language: "fr", examFormat: { kind: "exercises" } });
  await seed(id, [["course_pdf", "Électromagnétisme", MATHS]]);
  await seedPlan(id, PHYS_PLAN);
  const focus = "un exercice par bloc : électrostatique, circuits, magnétisme et induction, ondes";
  const { slots } = await profileOf(id, { count: 4, focus });
  const { slots: final } = focusSlots(slots, focus, { architect: false });
  const blocks = themesOf(final).map(chapterOf);
  assert.deepEqual([...blocks].sort(), ["Circuits électriques", "Force magnétique et induction", "Ondes", "Électrostatique"], themesOf(final).join(" | "));
  // Le reste de la demande accompagne chaque sujet.
  for (const s of final) assert.match(s.brief, /Demande de l'étudiant pour l'examen : « un exercice par bloc : électrostatique/, s.brief);
  // Un bloc nommé qu'aucun chapitre ne reconnaît garde sa place : le dernier sujet libre prend le focus pour thème.
  const partial = "électrostatique, ondes et thermodynamique";
  const part = themesOf((await profileOf(id, { count: 4, focus: partial })).slots);
  assert.deepEqual(part.slice(0, 3).map(chapterOf), ["Électrostatique", "Ondes", "Force magnétique et induction"], part.join(" | "));
  assert.equal(part[3], partial);
  // Un focus qui ne nomme aucun bloc reste un accent sur 1-2 sujets, comme avant.
  const vague = await profileOf(id, { count: 4, focus: "exercices difficiles et calculs numériques" });
  assert.ok(vague.slots.every((s) => !s.focusBlock), themesOf(vague.slots).join(" | "));
  assert.equal(focusSlots(vague.slots, "exercices difficiles et calculs numériques", { architect: false }).targeted, 2);
  // Un bloc peu pesant, nommé par l'étudiant, passe avant un bloc plus lourd qu'il n'a pas nommé.
  const optique = themesOf((await profileOf(id, { count: 3, focus: "optique géométrique et ondes" })).slots).map(chapterOf);
  assert.deepEqual(optique, ["Ondes", "Optique géométrique", "Électrostatique"], optique.join(" | "));
});
