/**
 * FORMAT D'EXAMEN ET AIGUILLAGE UNIQUE (lib/exam-format).
 *
 * Le cas qui a motivé ce module (HUM-285, 27/10/2026) : un cours SHS sans
 * annale, dont le vrai examen est un QCM d'une vingtaine de questions, recevait
 * UN exercice d'étude de cas à 20 sous-questions. Ce qui est verrouillé ici :
 * l'ordre de confiance des sources du format (annales > format déclaré >
 * questions d'exemple officielles > infos de cours > inconnu), l'aiguillage
 * vers le bon générateur, le refus explicite quand le format est inconnu, et
 * la langue de l'examen (celle du cours, sauf annales contraires).
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import type { ExamFormat, MockExamPlan, MockExamRequest } from "../lib/exam-format";

// Le dossier de données AVANT tout chargement du moteur (lib/courses le lit à l'import) :
// d'où les imports dynamiques, jamais statiques, dans ce fichier.
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cortex-exam-format-"));
process.env.CORTEX_DATA_DIR = tmp;
// Ce fichier crée un cours par cas : la limite horaire de création n'est pas l'objet du test.
process.env.MAX_COURSES_CREATED_PER_HOUR = "unlimited";
process.env.MAX_COURSES_PER_USER = "unlimited";

let planMockExam: (f: ExamFormat, r: MockExamRequest) => MockExamPlan;

before(async () => {
  delete process.env.CORTEX_USER;
  ({ planMockExam } = await import("../lib/exam-format"));
  const { ensureCoursesLoaded } = await import("../lib/courses");
  await ensureCoursesLoaded();
});

after(() => {
  delete process.env.CORTEX_DATA_DIR;
  delete process.env.MAX_COURSES_CREATED_PER_HOUR;
  delete process.env.MAX_COURSES_PER_USER;
  fs.rmSync(tmp, { recursive: true, force: true });
});

function fmt(over: Partial<ExamFormat>): ExamFormat {
  return { basis: "declared", kind: "qcm", questionCount: null, openCount: null, durationMin: null, language: "fr", discipline: "stem", summary: "", evidence: [], ...over };
}

// ───────────────────────────── aiguillage (pur) ─────────────────────────────

test("un QCM déclaré de 20 questions part au générateur QCM avec 20 questions et aucune ouverte", () => {
  const plan = planMockExam(fmt({ kind: "qcm", questionCount: 20 }), {});
  assert.deepEqual(plan, { generator: "qcm", qcmCount: 20, openCount: 0 });
});

test("le nombre demandé l'emporte sur le format ; le focus ne change pas le générateur", () => {
  const plan = planMockExam(fmt({ kind: "qcm", questionCount: 20 }), { count: 6, focus: "QCM ~20 questions moitié Martin / moitié Leroy" });
  assert.deepEqual(plan, { generator: "qcm", qcmCount: 6, openCount: 0 });
});

test("un examen mixte garde ses questions ouvertes", () => {
  assert.deepEqual(planMockExam(fmt({ basis: "annales", kind: "mixed", questionCount: 16, openCount: 3 }), {}), { generator: "qcm", qcmCount: 16, openCount: 3 });
  assert.deepEqual(planMockExam(fmt({ kind: "mixed", questionCount: 10 }), {}), { generator: "qcm", qcmCount: 10, openCount: 2 });
});

test("un QCM sans nombre connu prend 20 questions, borné à 40", () => {
  assert.deepEqual(planMockExam(fmt({ kind: "qcm" }), {}), { generator: "qcm", qcmCount: 20, openCount: 0 });
  assert.deepEqual(planMockExam(fmt({ kind: "qcm", questionCount: 300 }), {}), { generator: "qcm", qcmCount: 40, openCount: 0 });
});

test("des exercices gardent le nombre du plan du cours quand rien n'est demandé", () => {
  assert.deepEqual(planMockExam(fmt({ basis: "annales", kind: "exercises" }), {}), { generator: "exercises", style: "problems", exerciseCount: null });
  assert.deepEqual(planMockExam(fmt({ kind: "exercises", questionCount: 5 }), { count: 3 }), { generator: "exercises", style: "problems", exerciseCount: 3 });
});

test("un essai ou un oral passent par les exercices, au style de l'épreuve", () => {
  assert.deepEqual(planMockExam(fmt({ kind: "essay", questionCount: 1 }), {}), { generator: "exercises", style: "essay", exerciseCount: 1 });
  assert.deepEqual(planMockExam(fmt({ kind: "essay" }), {}), { generator: "exercises", style: "essay", exerciseCount: 2 });
  assert.deepEqual(planMockExam(fmt({ kind: "oral" }), {}), { generator: "exercises", style: "oral", exerciseCount: 3 });
});

test("un format inconnu ne génère rien et dit quoi déclarer", () => {
  const plan = planMockExam(fmt({ basis: "unknown", kind: null }), { focus: "QCM ~20 questions" });
  assert.equal(plan.generator, "none");
  assert.ok(plan.generator === "none" && /format/i.test(plan.reason) && /QCM/.test(plan.reason) && /dur[ée]e/i.test(plan.reason));
});

// ─────────────────────── résolution (base SQLite réelle) ───────────────────────

let seq = 0;
/** Cours neuf du compte courant (owner), avec un format déclaré facultatif. */
async function newCourse(over: Record<string, unknown> = {}): Promise<string> {
  const { buildCourseRow } = await import("../lib/course-create");
  const { insertCourse } = await import("../db/courses-store");
  const { reloadCourses } = await import("../lib/courses");
  const row = buildCourseRow({ name: `Cours format ${++seq}`, ...over }, "owner");
  await insertCourse(row);
  await reloadCourses();
  return row.id;
}

/** Ajoute une source et son texte au corpus du cours. */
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

const ENGLISH_FINAL = "Final exam. Answer all the questions. For each of the following statements, choose the correct answer. The gradient of the loss is computed with respect to the weights and the model is trained on the data.";
const ANNALES_PROFILE = {
  format_summary: "~16 SCQ/MCQ + 3 open questions", duration_min: 180, total_points: 116, has_mcq: true, scq_vs_mcq_convention: "SCQ",
  question_types: [{ type: "scq", approx_count: 10, share_pct: 30 }, { type: "mcq", approx_count: 6, share_pct: 25 }, { type: "open", approx_count: 3, share_pct: 45 }],
  sections: [], topics_emphasis: [],
};

test("cours neuf sans annale ni déclaration : format inconnu, langue du cours", async () => {
  const id = await newCourse({ language: "de" });
  const f = await resolve(id);
  assert.equal(f.basis, "unknown");
  assert.equal(f.kind, null);
  assert.equal(f.language, "de");
  assert.equal(planMockExam(f, {}).generator, "none");
});

test("un format déclaré à la création est stocké sur le cours et pilote l'examen", async () => {
  const id = await newCourse({ language: "fr", examFormat: { kind: "qcm", questionCount: 20, durationMin: 45 } });
  const { getCourse } = await import("../lib/courses");
  assert.deepEqual(getCourse(id).examFormat, { kind: "qcm", questionCount: 20, durationMin: 45, language: null });
  const f = await resolve(id);
  assert.equal(f.basis, "declared");
  assert.equal(f.kind, "qcm");
  assert.equal(f.questionCount, 20);
  assert.equal(f.durationMin, 45);
  assert.equal(f.language, "fr", "sans langue déclarée : la langue du cours");
  assert.deepEqual(planMockExam(f, {}), { generator: "qcm", qcmCount: 20, openCount: 0 });
});

test("un format déclaré invalide est refusé avec un message clair", async () => {
  const { buildCourseRow, InvalidCourseError } = await import("../lib/course-create");
  assert.throws(() => buildCourseRow({ name: "Cours bancal", examFormat: { kind: "dissertation" } }, "owner"), InvalidCourseError);
  assert.throws(() => buildCourseRow({ name: "Cours bancal", examFormat: { kind: "qcm", questionCount: 0 } }, "owner"), /questions/);
  assert.throws(() => buildCourseRow({ name: "Cours bancal", examFormat: { kind: "qcm", language: "klingon" } }, "owner"), /[Ll]angue/);
});

test("la déclaration l'emporte sur les annales (type, nombre, durée) ; la langue des annales reste quand rien n'en est déclaré", async () => {
  // Avant le 23/12/2026, les annales passaient devant la déclaration (ce test disait l'inverse).
  const id = await newCourse({ language: "fr", examFormat: { kind: "essay", questionCount: 1 } });
  await addSource(id, "final", "Final 2024", ENGLISH_FINAL);
  await saveProfile(id, ANNALES_PROFILE);
  const f = await resolve(id);
  assert.equal(f.basis, "declared");
  assert.equal(f.kind, "essay");
  assert.equal(f.questionCount, 1);
  assert.equal(f.durationMin, 180, "durée non déclarée : celle de l'annale");
  assert.equal(f.language, "en");
});

// ─────────── déclaré d'abord, puis annales du même genre (PHYS-114, 23/12/2026) ───────────
// Cortex annonçait 3 exercices / 75 points (le format d'un mi-semestre) alors que l'étudiant avait
// déclaré 4 exercices en 180 min pour son final. Les partiels sont nommés « midterm-… ».
const MIDTERM_PROFILE = {
  format_summary: "3 exercices de calcul, 75 points", duration_min: 105, total_points: 75, has_mcq: false, scq_vs_mcq_convention: "",
  question_types: [{ type: "calc", approx_count: 3, share_pct: 100, points_each: 25 }], sections: [], topics_emphasis: [],
};
const FINAL_PROFILE = {
  format_summary: "4 exercices de calcul, 100 points", duration_min: 180, total_points: 100, has_mcq: false, scq_vs_mcq_convention: "",
  question_types: [{ type: "calc", approx_count: 4, share_pct: 100, points_each: 25 }], sections: [], topics_emphasis: [],
};

async function finalAndTwoMidterms(over: Record<string, unknown> = {}): Promise<string> {
  const id = await newCourse({ language: "fr", ...over });
  // Barèmes écrits dans les énoncés : le code les lit (lib/exam-scale), le profil du modèle ne les donne plus.
  await addSource(id, "final", "final-2025", "Examen final. Total : 100 points. Exercice 1 : on considère un champ électrique et on calcule son flux.");
  await addSource(id, "midterm", "midterm-octobre-2024", "Examen de mi-parcours. Total : 75 points. Exercice 1 : on calcule le potentiel d'une sphère chargée.");
  await addSource(id, "midterm", "midterm-octobre-2025", "Examen de mi-parcours. Total : 75 points. Exercice 1 : on calcule le champ d'un fil infini.");
  return id;
}

test("déclaré 4 exercices / 180 min + 1 final + 2 partiels : 4 exercices, 180 min, genre final, barème du final", async () => {
  const id = await finalAndTwoMidterms({ examFormat: { kind: "exercises", questionCount: 4, durationMin: 180 } });
  await saveProfile(id, { ...FINAL_PROFILE, duration_min: 150, annales_genre: "final" });
  const f = await resolve(id);
  assert.deepEqual({ kind: f.kind, n: f.questionCount, min: f.durationMin, genre: f.genre }, { kind: "exercises", n: 4, min: 180, genre: undefined });
  assert.equal(f.totalPoints, 100, "le barème vient du final, qui a autant d'exercices que la déclaration");
  assert.deepEqual(planMockExam(f, {}), { generator: "exercises", style: "problems", exerciseCount: 4 });
  assert.match(f.summary, /4/);
  assert.match(f.summary, /180 min/);
  assert.doesNotMatch(f.summary, /\b3 exercices|75/);
});

test("déclaré 4 exercices, annale finale à 3 sur 100 points : aucun total (note de revue de #102)", async () => {
  // Décision du 23/12/2026 : le barème d'une annale ne vaut que pour son nombre de questions. Un
  // barème fixe (100 quel que soit le nombre) reste possible, mais rien dans l'annale ne le dit :
  // annoncer 100 points pour 4 exercices serait un total qui ne correspond pas aux questions.
  const id = await finalAndTwoMidterms({ examFormat: { kind: "exercises", questionCount: 4, durationMin: 180 } });
  await saveProfile(id, { ...FINAL_PROFILE, question_types: [{ type: "calc", approx_count: 3, share_pct: 100 }], annales_genre: "final" });
  const f = await resolve(id);
  assert.deepEqual({ n: f.questionCount, pts: f.totalPoints, with: f.withAnnales }, { n: 4, pts: undefined, with: true });
  assert.doesNotMatch(f.summary, /100/);
  // Un QCM déclaré face à une annale mixte du même nombre de QCM : le total compte ses ouvertes, il ne vaut pas.
  const qcm = await newCourse({ language: "en", examFormat: { kind: "qcm", questionCount: 16 } });
  await addSource(qcm, "final", "Final 2024", `${ENGLISH_FINAL} Total: 116 points`);
  await saveProfile(qcm, ANNALES_PROFILE);
  assert.equal((await resolve(qcm)).totalPoints, undefined);
  const mixed = await newCourse({ language: "en", examFormat: { kind: "mixed", questionCount: 16 } });
  await addSource(mixed, "final", "Final 2024", `${ENGLISH_FINAL} Total: 116 points`);
  await saveProfile(mixed, ANNALES_PROFILE);
  assert.equal((await resolve(mixed)).totalPoints, 116, "même épreuve (mixte, 16 QCM) : le total de l'annale vaut");
});

test("un profil lu dans des partiels ne donne ni barème ni forme à un final : rien plutôt que le barème d'un partiel", async () => {
  const declared = await finalAndTwoMidterms({ examFormat: { kind: "exercises", questionCount: 4, durationMin: 180 } });
  await saveProfile(declared, { ...MIDTERM_PROFILE, annales_genre: "midterm" });
  const f = await resolve(declared);
  assert.deepEqual({ kind: f.kind, n: f.questionCount, min: f.durationMin, genre: f.genre, pts: f.totalPoints }, { kind: "exercises", n: 4, min: 180, genre: undefined, pts: undefined });
  assert.doesNotMatch(f.summary, /75/);
  // Sans déclaration : pas le format du partiel non plus.
  const bare = await finalAndTwoMidterms();
  await saveProfile(bare, { ...MIDTERM_PROFILE, annales_genre: "midterm" });
  const g = await resolve(bare);
  assert.deepEqual({ n: g.questionCount, min: g.durationMin, pts: g.totalPoints, genre: g.genre }, { n: null, min: null, pts: undefined, genre: undefined });
  const { runWithCourse } = await import("../db/client");
  const { readStoredProfile } = await import("../lib/exam-format");
  assert.equal(await runWithCourse(bare, () => readStoredProfile()), null, "aucun consommateur ne lit le barème du partiel");
});

test("une déclaration d'une autre famille que l'annale n'en prend ni nombre ni barème, et ne se dit pas complétée par elle", async () => {
  const id = await finalAndTwoMidterms({ examFormat: { kind: "qcm", questionCount: 20, durationMin: 60 } });
  await saveProfile(id, { ...FINAL_PROFILE, annales_genre: "final" });
  const f = await resolve(id);
  assert.deepEqual({ kind: f.kind, n: f.questionCount, min: f.durationMin, pts: f.totalPoints, with: f.withAnnales }, { kind: "qcm", n: 20, min: 60, pts: undefined, with: undefined });
  assert.doesNotMatch(f.summary, /annales/);
});

test("des annales toutes partielles gardent leur profil de partiel (genre midterm)", async () => {
  const id = await newCourse({ language: "fr" });
  await addSource(id, "midterm", "midterm-octobre-2025", "Examen de mi-parcours. Total : 75 points. Exercice 1 : on calcule le champ d'un fil infini.");
  await saveProfile(id, { ...MIDTERM_PROFILE, annales_genre: "midterm" });
  const f = await resolve(id);
  assert.deepEqual({ n: f.questionCount, pts: f.totalPoints, genre: f.genre }, { n: 3, pts: 75, genre: "midterm" });
});

test("des annales dont le format n'est pas encore détecté gardent le comportement historique (exercices)", async () => {
  const id = await newCourse({ language: "fr" });
  await addSource(id, "final", "Final 2023", "Examen final. Exercice 1 : on considère la fonction f définie sur les réels et on étudie sa dérivée.");
  const f = await resolve(id);
  assert.equal(f.basis, "annales");
  assert.equal(f.kind, "exercises");
  assert.equal(f.language, "fr");
});

test("…sauf si l'étudiant a déclaré le format : sa déclaration vaut mieux qu'un défaut", async () => {
  const id = await newCourse({ examFormat: { kind: "qcm", questionCount: 12 } });
  await addSource(id, "midterm", "Midterm 2023", "Examen intermédiaire. Pour chaque question, une seule réponse est correcte.");
  const f = await resolve(id);
  assert.equal(f.basis, "declared");
  assert.equal(f.kind, "qcm");
});

test("sans annale : questions d'exemple officielles > infos de cours, et la déclaration passe devant les deux", async () => {
  const samples = await newCourse();
  await saveProfile(samples, { ...ANNALES_PROFILE, basis: "sample_questions", exam_kind: "qcm", question_count: 20, evidence: ["« Une seule réponse correcte »"] });
  const s = await resolve(samples);
  assert.equal(s.basis, "sample_questions");
  assert.equal(s.kind, "qcm");
  assert.equal(s.questionCount, 20);
  assert.deepEqual(s.evidence, ["« Une seule réponse correcte »"]);

  const info = await newCourse();
  await saveProfile(info, { ...ANNALES_PROFILE, has_mcq: false, basis: "course_info", exam_kind: "essay", question_count: 1, duration_min: 45, evidence: ["Essai de 45 minutes"] });
  const i = await resolve(info);
  assert.equal(i.basis, "course_info");
  assert.equal(i.kind, "essay");
  assert.equal(i.durationMin, 45);

  const declared = await newCourse({ examFormat: { kind: "oral" } });
  await saveProfile(declared, { ...ANNALES_PROFILE, basis: "sample_questions", exam_kind: "qcm", evidence: ["x"] });
  assert.equal((await resolve(declared)).kind, "oral");
});

test("une détection sans annale qui n'a rien trouvé laisse le format inconnu", async () => {
  const id = await newCourse();
  await saveProfile(id, { basis: "unknown", exam_kind: null, evidence: [], format_summary: "", has_mcq: false, question_types: [] });
  assert.equal((await resolve(id)).basis, "unknown");
});

test("CS-202 garde son format historique (exercices de calcul et de trace)", async () => {
  const f = await resolve("cs-202");
  assert.equal(f.basis, "annales");
  assert.equal(f.kind, "exercises");
});

// ─────────────────────── lancement (app et connecteur) ───────────────────────

test("lancer un examen blanc sans format connu est refusé (409) avec ce qu'il faut déclarer, sans créer de job", async () => {
  const id = await newCourse();
  await addSource(id, "course_pdf", "Séance 1", "Le leadership transformationnel motive par le sens.");
  const { runWithCourse } = await import("../db/client");
  const { startGenerationJob } = await import("../lib/generation");
  const { q } = await import("../db/q");
  const r = await runWithCourse(id, () => startGenerationJob("exam"));
  assert.equal(r.ok, false);
  assert.ok(!r.ok && r.status === 409 && /Format d'examen inconnu/.test(r.error), JSON.stringify(r));
  const jobs = await runWithCourse(id, async () => { await q.ensureTable("jobs"); return q.get<{ n: number }>(`SELECT count(*) n FROM jobs`); });
  assert.equal(Number(jobs?.n), 0);
});

test("un format demandé pour CET examen suit le job jusqu'au worker : ni refus au lancement, ni retour au format du cours", async () => {
  const { requestedFormat, planMockExam: plan, resolveExamFormat } = await import("../lib/exam-format");
  const { runWithCourse } = await import("../db/client");
  // Cours sans format : « written » demandé → exercices, pas de refus.
  const unknown = await newCourse();
  const f = await runWithCourse(unknown, () => resolveExamFormat());
  assert.equal(plan(requestedFormat(f, "exercises"), {}).generator, "exercises");
  // Cours déclaré QCM : « written » demandé → exercices (pas le générateur QCM au prix d'un écrit).
  const qcm = await newCourse({ examFormat: { kind: "qcm", questionCount: 20 } });
  const g = await runWithCourse(qcm, () => resolveExamFormat());
  assert.equal(plan(requestedFormat(g, "exercises"), {}).generator, "exercises");
  // Des annales : leur format n'est qu'un DÉFAUT, une demande explicite l'emporte (job 9 de
  // CS-290 : « QCM seulement » demandé, 3 ouvertes imposées par l'annale mixte).
  const withAnnales = await newCourse();
  await addSource(withAnnales, "final", "Final 2022", "Examen final. Exercice 1 : on considère la fonction f et on étudie sa dérivée.");
  const h = await runWithCourse(withAnnales, () => resolveExamFormat());
  assert.equal(requestedFormat(h, "qcm").kind, "qcm");
  assert.deepEqual(plan(requestedFormat({ ...h, kind: "mixed", questionCount: 17, openCount: 3 }, "qcm"), {}), { generator: "qcm", qcmCount: 17, openCount: 0 }, "QCM demandés : aucune ouverte, le nombre de QCM du format reste");
  // Le pré-check de lancement lit la demande dans la cible du job.
  const { startGenerationJob } = await import("../lib/generation");
  await addSource(unknown, "course_pdf", "Séance 1", "Le leadership transformationnel motive par le sens.");
  const r = await runWithCourse(unknown, () => startGenerationJob("exam", JSON.stringify({ kind: "exercises" })));
  assert.ok(!(r.ok === false && /Format d'examen inconnu/.test(r.error)), JSON.stringify(r));
});

// ─────────── C — questions COMPOSÉES (format mid-term de CS-290) ───────────
// L'annale modèle : 7 questions, chacune un scénario ou un extrait de code suivi de 3 à 6
// sous-questions mêlées. Le profil le disait (sections, résumé) mais n'en gardait que
// « has_mcq » et les comptes par type : 17 QCM indépendants + 3 ouvertes.
const COMPOSITE_PROFILE = {
  format_summary: "7 questions de 6 à 9 points ; chaque question = un court scénario ou un extrait de code suivi de 3 à 6 sous-questions mêlant choix unique, lecture de code et réponses courtes.",
  duration_min: 90, total_points: 50, has_mcq: true, scq_vs_mcq_convention: "single choice",
  question_types: [{ type: "scq", approx_count: 17, share_pct: 34 }, { type: "open", approx_count: 9, share_pct: 32 }, { type: "calc", approx_count: 7, share_pct: 34 }],
  sections: [
    { name: "Q1 — Introduction", description: "Théories éthiques, parties prenantes." },
    { name: "Q2 — Safety 1", description: "Code de modération, métriques." },
    { name: "Q3 — Safety 2", description: "Recommandation, boucles de rétroaction." },
  ],
  topics_emphasis: [],
};

test("C — annale modèle à questions composées : format composite, une question par section, 3 à 6 sous-questions", async () => {
  const id = await newCourse({ language: "en" });
  // Le total vient du texte de l'annale (lib/exam-scale), pas du profil du modèle.
  await addSource(id, "final", "Mid-term format reference", `${ENGLISH_FINAL} Total: 50 points`);
  await saveProfile(id, COMPOSITE_PROFILE);
  const f = await resolve(id);
  assert.equal(f.kind, "composite");
  assert.equal(f.questionCount, 3);
  assert.deepEqual(f.blocks?.sections.map((s) => s.name), ["Q1 — Introduction", "Q2 — Safety 1", "Q3 — Safety 2"]);
  assert.deepEqual([f.blocks?.partsMin, f.blocks?.partsMax, f.blocks?.totalPoints], [3, 6, 50]);
  const plan = planMockExam(f, {});
  assert.equal(plan.generator, "blocks");
  assert.equal(plan.generator === "blocks" && plan.blockCount, 3);
  // Le champ explicite de la détection l'emporte sur le résumé.
  const explicit = await newCourse({ language: "en" });
  await addSource(explicit, "final", "Midterm", ENGLISH_FINAL);
  await saveProfile(explicit, { ...ANNALES_PROFILE, composite: { block_count: 5, parts_min: 2, parts_max: 4 } });
  const g = await resolve(explicit);
  assert.deepEqual([g.kind, g.questionCount, g.blocks?.partsMin, g.blocks?.partsMax], ["composite", 5, 2, 4]);
  // Des QCM indépendants restent des QCM.
  const plain = await newCourse({ language: "en" });
  await addSource(plain, "final", "Final", ENGLISH_FINAL);
  await saveProfile(plain, ANNALES_PROFILE);
  assert.equal((await resolve(plain)).kind, "mixed");
});

test("C — format composite déclaré (set_exam_format) : N questions composées ; « QCM seulement » reste possible", async () => {
  const { parseDeclaredFormat, requestedFormat } = await import("../lib/exam-format");
  assert.deepEqual(parseDeclaredFormat({ kind: "composite", question_count: 5 }), { kind: "composite", questionCount: 5, durationMin: null, language: null });
  const id = await newCourse({ examFormat: { kind: "composite", questionCount: 4 } });
  const f = await resolve(id);
  assert.deepEqual([f.basis, f.kind, f.questionCount, f.blocks?.partsMin, f.blocks?.partsMax], ["declared", "composite", 4, 3, 6]);
  const plan = planMockExam(f, { count: 2 });
  assert.deepEqual(plan.generator === "blocks" ? [plan.blockCount, plan.sections.length] : plan, [2, 0]);
  assert.equal(planMockExam(requestedFormat(f, "qcm"), {}).generator, "qcm");
  assert.match(f.summary, /questions composées/);
});

test("C — un examen d'exercices à sous-questions, sans choix, reste un examen d'exercices", async () => {
  const id = await newCourse({ language: "en" });
  await addSource(id, "final", "Final", ENGLISH_FINAL);
  await saveProfile(id, {
    ...COMPOSITE_PROFILE, has_mcq: false,
    format_summary: "4 problems, each with 3 to 5 sub-questions (derivations and proofs).",
    question_types: [{ type: "calc", approx_count: 12, share_pct: 60 }, { type: "proof", approx_count: 4, share_pct: 40 }],
    composite: { block_count: 4, parts_min: 3, parts_max: 5 },
  });
  assert.equal((await resolve(id)).kind, "exercises");
});

// ─────────────── fidélité au format de l'annale (audit 3, P0-3 / P0-4) ───────────────

/** Annale fictive 100 % QCM : `n` questions à réponse unique, aucune question ouverte. */
function allQcmProfile(n: number, over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    format_summary: `${n} single-answer multiple-choice questions`, duration_min: 0, total_points: n, has_mcq: true, scq_vs_mcq_convention: "",
    question_types: [{ type: "scq", approx_count: n, share_pct: 100 }], sections: [], topics_emphasis: [], ...over,
  };
}

test("une annale 100 % QCM de 40 questions donne un examen 100 % QCM de 40 questions, sans ouverte inventée", async () => {
  const id = await newCourse({ language: "en" });
  await addSource(id, "final", "Final 2025", ENGLISH_FINAL);
  await saveProfile(id, allQcmProfile(40));
  const f = await resolve(id);
  assert.deepEqual({ kind: f.kind, n: f.questionCount, open: f.openCount }, { kind: "qcm", n: 40, open: 0 });
  assert.deepEqual(planMockExam(f, {}), { generator: "qcm", qcmCount: 40, openCount: 0 });
});

test("un quiz de 5 QCM reste à 5 questions ; au-delà de QCM_MAX (40), l'annale est bornée à 40", async () => {
  const quiz = await newCourse({ language: "en" });
  await addSource(quiz, "midterm", "Quiz 1", ENGLISH_FINAL);
  await saveProfile(quiz, allQcmProfile(5));
  assert.equal((await resolve(quiz)).questionCount, 5);
  const long = await newCourse({ language: "en" });
  await addSource(long, "final", "Final 2025", ENGLISH_FINAL);
  await saveProfile(long, allQcmProfile(60));
  const f = await resolve(long);
  assert.equal(f.questionCount, 40);
  assert.deepEqual(planMockExam(f, {}), { generator: "qcm", qcmCount: 40, openCount: 0 });
});

test("la composition proposée suit le même plan : 60 QCM d'annale → 40, aucune ouverte", async () => {
  const id = await newCourse({ language: "en" });
  await addSource(id, "final", "Final 2025", ENGLISH_FINAL);
  await saveProfile(id, allQcmProfile(60));
  const { runWithCourse } = await import("../db/client");
  const { getComposition } = await import("../lib/composer");
  const c = await runWithCourse(id, () => getComposition());
  assert.deepEqual({ kind: c.kind, qcm: c.qcm, open: c.open }, { kind: "qcm", qcm: 40, open: 0 });
});

test("annale mixte : ses exercices de calcul et de preuve restent des questions ouvertes", async () => {
  const id = await newCourse({ language: "en" });
  await addSource(id, "final", "Final 2025", ENGLISH_FINAL);
  await saveProfile(id, allQcmProfile(10, { question_types: [{ type: "scq", approx_count: 10, share_pct: 50 }, { type: "calc", approx_count: 2, share_pct: 30 }, { type: "proof", approx_count: 1, share_pct: 20 }] }));
  const f = await resolve(id);
  assert.deepEqual({ kind: f.kind, n: f.questionCount, open: f.openCount }, { kind: "mixed", n: 10, open: 3 });
});

const SPANISH = "La probabilidad de que el evento ocurra depende de la distribución. En este capítulo se estudian las variables aleatorias y sus propiedades, que son la base del curso. Cuando la muestra es grande, la media se acerca al valor esperado, pero hay que comprobar las hipótesis del teorema.";

test("langue : l'espagnol est reconnu, sans brouiller le français, l'italien ni le portugais", async () => {
  const { detectLanguage } = await import("../lib/exam-format");
  assert.equal(detectLanguage(SPANISH), "es");
  // Les mots les plus fréquents de l'espagnol (de, la, que, en) : avant, le néerlandais l'emportait.
  assert.equal(detectLanguage("En la teoría de la medida, la integral de la función que se define en el espacio de probabilidad es la esperanza de la variable. En la práctica, la convergencia de la serie que aparece en la prueba depende de la cota que se obtiene en la sección anterior."), "es");
  assert.equal(detectLanguage("La probabilité que l'événement se produise dépend de la loi. Dans ce chapitre, nous étudions les variables aléatoires et leurs propriétés, qui sont la base du cours. Quand l'échantillon est grand, la moyenne se rapproche de l'espérance."), "fr");
  assert.equal(detectLanguage("La probabilità che l'evento si verifichi dipende dalla distribuzione. In questo capitolo si studiano le variabili aleatorie e le loro proprietà, che sono la base del corso. Quando il campione è grande, la media si avvicina al valore atteso, ma non sempre."), "it");
  assert.equal(detectLanguage("A probabilidade de que o evento ocorra depende da distribuição. Neste capítulo estudamos as variáveis aleatórias e as suas propriedades, que são a base do curso. Quando a amostra é grande, a média aproxima-se do valor esperado, mas não sempre."), "pt");
});

test("sans annale ni langue déclarée, la langue des supports l'emporte sur le français par défaut", async () => {
  const id = await newCourse();
  await addSource(id, "course_pdf", "Capítulo 1", SPANISH.repeat(3));
  const f = await resolve(id);
  assert.equal(f.language, "es");
});

// Cours et supports FICTIFS (aucun contenu de cours réel) : coréen, hébreu, arabe — leur propre
// écriture suffit à les distinguer, sans mot-outil latin (lib/exam-format.ts SCRIPT_LANGUAGES).
const KOREAN = "이 가상의 강의는 정렬 알고리즘의 기초를 다룹니다. 학생들은 버블 정렬과 병합 정렬의 차이를 이해하고, 각 알고리즘의 시간 복잡도를 분석하는 방법을 배웁니다. 간단한 예제를 통해 알고리즘이 어떻게 동작하는지 살펴봅니다.";
const HEBREW = "הקורס הדמיוני הזה עוסק ביסודות של תורת הגרפים. הסטודנטים לומדים להבדיל בין גרף מכוון לגרף לא מכוון, ובודקים כיצד למצוא את המסלול הקצר ביותר בין שני צמתים. בכל שבוע נפתרת בעיה חדשה ונבנה אלגוריתם פשוט.";
const ARABIC = "هذا المقرر الخيالي يتناول أساسيات الشبكات الحاسوبية. يتعرف الطلاب على الفرق بين البروتوكولات المختلفة، ويتعلمون كيفية تتبع مسار البيانات بين جهازين. في كل أسبوع يُحل تمرين جديد ويُبنى نموذج مبسط.";

test("langue : coréen, hébreu et arabe reconnus par leur écriture", async () => {
  const { detectLanguage } = await import("../lib/exam-format");
  assert.equal(detectLanguage(KOREAN), "ko");
  assert.equal(detectLanguage(HEBREW), "he");
  assert.equal(detectLanguage(ARABIC), "ar");
});

test("sans annale ni langue déclarée, des supports en coréen/hébreu/arabe sont détectés comme tels", async () => {
  for (const [text, lang] of [[KOREAN, "ko"], [HEBREW, "he"], [ARABIC, "ar"]] as const) {
    const id = await newCourse();
    await addSource(id, "course_pdf", "Chapitre 1", text.repeat(3));
    const f = await resolve(id);
    assert.equal(f.language, lang);
  }
});

test("un cours peut déclarer sa langue en coréen, hébreu ou arabe (course-create)", async () => {
  const { buildCourseRow } = await import("../lib/course-create");
  for (const lang of ["ko", "he", "ar"] as const) {
    const row = buildCourseRow({ name: `Cours ${lang} ${++seq}`, language: lang }, "owner");
    assert.equal(row.language, lang);
  }
});
