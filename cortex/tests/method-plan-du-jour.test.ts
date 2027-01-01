/**
 * LE PLAN DU JOUR NE PREND PAS UNE ANNALE POUR UNE SÉRIE (chantier plan-du-jour, 23/12/2026).
 *
 * Constat : un cours dont les annales étaient rangées dans le dossier séries (ou typées serie / exercise à
 * l'ingestion) comptait 28 « séries » pour 13 vraies, proposait « final-2014 » comme prochaine série, et gonflait
 * les heures. Verrouillé, par la vraie base (PGlite), sans modèle :
 * - une épreuve reconnue par son NOM (lib/exam-names) n'est jamais une série : ni dans le total, ni dans les
 *   heures, ni comme prochaine série ; « serie-examen », « exam-style exercises », « Série 7 (type examen) »
 *   restent des séries ;
 * - on peut quand même la travailler (get_exercise, record_attempt sur son id), et ses tentatives comptent ;
 * - les séries d'abord ; toutes faites, le plan nomme UNE annale : un final avant un partiel, la plus récente
 *   d'abord, jamais un vieux QCM avant un final récent, au format déclaré quand il y en a un.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";

const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "cortex-plan-jour-"));
const ENV: Record<string, string> = {
  CORTEX_DATA_DIR: DATA_DIR, DB_DRIVER: "postgres", DATABASE_URL: "pglite://memory", AUTH_ENABLED: "1",
  LLM_BASE_URL: "http://127.0.0.1:9/v1", MAX_GLOBAL_ASSIST_JOBS: "0", MAX_GLOBAL_JOBS: "0",
};
Object.assign(process.env, ENV);

const ALICE = "usr_alice_plan_jour";
const REF = "ELM-114";
const REAL: number[] = [];
const EXAMS = new Map<string, number>();

const sheetText = (a: number) => `Exercice ${a} : premier énoncé.\nExercice ${a + 1} : second énoncé.`;
const examText = "Exercice 1 : énoncé d'examen.\nExercice 2 : autre énoncé.";
// Annales nommées « code de cours + année » (prod 24/12 : PHYS-114 affichait 20 séries ; le plan proposait « phys-201a-2016 »).
const CODE_YEAR = [2016, 2017, 2018, 2019, 2020, 2021, 2022].map((y) => `phys-201a-${y}`);
const CODE_YEAR_IDS: number[] = [];
const codeYearText = (y: number) => `EPFL – Examen de physique générale (${y})\nDurée : 3 heures. Nom / Prénom / SCIPER :\nExercice 1 (10 points) : énoncé.\nExercice 2 (10 points) : autre énoncé.`;

before(async () => {
  delete process.env.CORTEX_USER;
  const { ensureCoursesLoaded, reloadCourses } = await import("../lib/courses");
  await ensureCoursesLoaded();
  const { authRun } = await import("../db/auth-store");
  await authRun(`INSERT INTO users (id, email, name) VALUES (?,?,?)`, ALICE, "alice-plan@example.com", "Alice");
  const { buildCourseRow } = await import("../lib/course-create");
  const { insertCourse } = await import("../db/courses-store");
  await insertCourse(buildCourseRow({ name: "Électromagnétisme", code: REF, language: "fr", examDate: "2027-02-01" }, ALICE));
  await reloadCourses();
  const { inCourseOf } = await import("../lib/mcp/courses");
  const { q } = await import("../db/q");
  await inCourseOf(ALICE, REF, async () => {
    await q.ensureTable("sources");
    await q.ensureTable("items");
    const add = async (type: string, title: string, file: string, text: string, year: number | null = null) => {
      const id = Number(await q.insert(`INSERT INTO sources (type, title, path, year, recency_weight) VALUES (?,?,?,?,1)`, type, title, file, year));
      await q.insert(`INSERT INTO items (source_id, type, title, text) VALUES (?,?,?,?)`, id, "page", title, text);
      return id;
    };
    // 10 séries ordinaires + les trois noms qui contiennent « examen » mais restent des séries = 13 vraies séries.
    for (let i = 1; i <= 10; i++) REAL.push(await add("serie", `Série ${i}`, `series/serie-${String(i).padStart(2, "0")}.pdf`, sheetText(2 * i - 1)));
    REAL.push(await add("serie", "serie-examen", "series/serie-examen.pdf", sheetText(21)));
    REAL.push(await add("exercise", "exam-style exercises", "series/exam-style-exercises.pdf", sheetText(23)));
    REAL.push(await add("serie", "Série 7 (type examen)", "series/serie-7-type-examen.pdf", sheetText(25)));
    // Les annales rangées en série : finals 2014→2025, partiels, un vieux QCM ; un énoncé et son corrigé.
    for (let y = 2014; y <= 2025; y++) EXAMS.set(`final-${y}`, await add(y % 2 ? "serie" : "exercise", `${REF} final ${y}`, `series/${REF.toLowerCase()}-final-${y}.pdf`, examText));
    for (const [i, name] of CODE_YEAR.entries()) CODE_YEAR_IDS.push(await add(i % 2 ? "exercise" : "serie", name, `series/${name}.pdf`, codeYearText(2016 + i)));
    await add("serie", `${REF} final 2025 solution`, `series/${REF.toLowerCase()}-final-2025-solution.pdf`, "Solution 1 : réponse.\nSolution 2 : réponse.");
    EXAMS.set("mid-2024", await add("serie", `${REF} mi-semestre 2024`, `series/${REF.toLowerCase()}-mi-semestre-2024.pdf`, examText));
    EXAMS.set("mid-2019", await add("serie", `${REF} midterm 2019`, `series/${REF.toLowerCase()}-midterm-2019.pdf`, examText));
    EXAMS.set("qcm-2012", await add("serie", `${REF} examen QCM 2012`, `series/${REF.toLowerCase()}-examen-qcm-2012.pdf`, examText));
  });
});

after(async () => {
  const { closePostgres } = await import("../db/driver-postgres");
  await closePostgres();
  for (const k of Object.keys(ENV)) delete process.env[k];
  fs.rmSync(DATA_DIR, { recursive: true, force: true });
});

async function inCourse<T>(fn: () => Promise<T>): Promise<T> {
  const { inCourseOf } = await import("../lib/mcp/courses");
  return inCourseOf(ALICE, REF, fn);
}

async function progress() {
  const { attemptsSummary, sheetsProgress } = await import("../lib/method/exercises");
  return inCourse(async () => {
    const att = await attemptsSummary();
    return sheetsProgress(att.attempted, att.skipped);
  });
}

async function overviewOf() {
  const { semesterOverview } = await import("../lib/method/overview");
  const o = await semesterOverview(ALICE, "2026-12-23");
  return { o, c: o.courses.find((x) => x.course.code === REF)! };
}

test("13 vraies séries : les annales rangées en série ne comptent ni dans le total, ni dans les heures, ni comme prochaine série", async () => {
  const p = await progress();
  assert.equal(p.total, 13);
  assert.equal(p.next?.id, REAL[0], "la prochaine série est la première vraie série");
  const { o, c } = await overviewOf();
  assert.equal(c.sheets?.total, 13);
  const { HOURS_PER_SHEET } = await import("../lib/method/overview");
  assert.equal(c.hours_needed, 13 * HOURS_PER_SHEET);
  assert.equal(o.rules.hours_per_sheet, HOURS_PER_SHEET);
  assert.ok(REAL.includes(c.sheets!.next_sheet!.id));
  assert.match(o.today.join("\n"), /Série 1/);
});

test("7 annales « code de cours + année » dans series/ : toujours 13 séries, la série suivante est une vraie série", async () => {
  const p = await progress();
  assert.equal(p.total, 13);
  assert.ok(REAL.includes(p.next!.id));
  for (const id of CODE_YEAR_IDS) assert.ok(!REAL.includes(id));
  const { c } = await overviewOf();
  assert.equal(c.sheets?.total, 13, "le total de l'aperçu");
});

test("une annale se travaille quand même : get_exercise, record_attempt, et la tentative compte dans les stats", async () => {
  const { getExercise, recordAttempt, attemptsSummary } = await import("../lib/method/exercises");
  const id = EXAMS.get("final-2014")!;
  const view = await inCourse(() => getExercise(id, 1));
  assert.equal(view.sheet.id, id);
  await inCourse(() => recordAttempt(id, 1, { kind: "self", verdict: "wrong" }));
  const att = await inCourse(() => attemptsSummary());
  assert.deepEqual([...(att.attempted.get(id) ?? [])], [1]);
  assert.equal(att.last?.sheet_id, id);
  assert.equal((await progress()).total, 13, "la tentative sur une annale ne la transforme pas en série");
});

test("séries toutes faites : le plan nomme UNE annale, le final 2025 (avant 2014, avant le partiel et le QCM), par son titre", async () => {
  const { recordAttempt } = await import("../lib/method/exercises");
  await inCourse(async () => {
    for (const id of REAL) for (const n of [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26]) {
      // Les exercices sont numérotés en continu d'une série à l'autre : on tente ceux que le découpage connaît.
      await recordAttempt(id, n, { kind: "self", verdict: "correct" });
    }
  });
  const p = await progress();
  assert.equal(p.next, null);
  assert.equal(p.done, 13);
  assert.equal(p.exam?.id, EXAMS.get("final-2025"), "le final le plus récent, pas son corrigé");
  assert.equal(p.exam?.title, `${REF} final 2025`);
  assert.equal(p.exam?.kind, "final");
  const { o, c } = await overviewOf();
  assert.equal(c.hours_needed, 0);
  assert.equal(c.sheets?.next_past_exam?.title, `${REF} final 2025`);
  const { nextAction } = await import("../lib/method/overview");
  assert.deepEqual(nextAction(c), { kind: "past_exams", exam: { id: EXAMS.get("final-2025"), title: `${REF} final 2025`, kind: "final", year: 2025 } });
  assert.match(o.today.join("\n"), /practise on a past exam \(past_exams lists them; no order has been chosen/);
  assert.doesNotMatch(o.today.join("\n"), /final 2025/, "l'ordre mécanique reste à l'app : l'assistant réfléchit sans lui");
});

test("annale à faire : celle qu'on a tentée passe son tour, le plan propose la suivante (final 2024)", async () => {
  const { recordAttempt } = await import("../lib/method/exercises");
  await inCourse(() => recordAttempt(EXAMS.get("final-2025")!, 1, { kind: "self", verdict: "partial" }));
  const p = await progress();
  assert.equal(p.exam?.id, EXAMS.get("final-2024"));
  assert.equal(p.total, 13);
});

test("choix de l'annale : final avant partiel, le plus récent d'abord, au format déclaré (QCM déclaré : le QCM passe avant)", async () => {
  const { pickPastExam } = await import("../lib/method/exercises");
  const mk = (id: number, title: string, kind: "final" | "midterm", year: number | null) => ({ id, title, kind, year });
  const all = [
    mk(1, "final 2014", "final", 2014), mk(2, "partiel 2025", "midterm", 2025), mk(3, "QCM examen 2012", "final", 2012),
    mk(4, "final 2025", "final", 2025), mk(5, "final sans année", "final", null),
  ];
  assert.equal(pickPastExam(all, null)?.id, 4);
  assert.equal(pickPastExam(all, "exercises")?.id, 4);
  assert.equal(pickPastExam(all, "qcm")?.id, 3, "format déclaré QCM : l'annale QCM d'abord, même ancienne");
  assert.equal(pickPastExam(all.filter((e) => e.id !== 4 && e.id !== 3), "exercises")?.id, 1, "un final, même ancien, avant un partiel récent");
  assert.equal(pickPastExam(all.filter((e) => e.kind === "midterm"), null)?.id, 2);
  assert.equal(pickPastExam([], null), null);
});

// Relecture finale du 23/12 : une vraie série qui parle d'examen dans son nom restait prise pour une annale
// (SERIES_MARKER ne connaissait ni feuille, ni sheet, ni tutorial, ni esercitazione). Un mot de série par langue.
const SERIES_WITH_EXAM_WORDS = [
  "Feuille 7 (type examen)", "Feuilles d'exercices 3 - questions d'examen", "Problem Sheet 3 - exam questions", "Sheet 2 exam practice",
  "Tutorial 5 - exam practice", "Tutorials 1-4 (exam style)", "Esercitazione esame 2020", "Esercitazioni 3 - tipo esame",
  "Übung 4 – Klausurfragen", "Uebungsblatt 2 Klausur 2023", "Aufgaben 6 Klausur",
];

test("un mot de série dans le nom (feuille, sheet, tutorial, esercitazione, Übung) : jamais une annale", async () => {
  const { examPaperKind } = await import("../lib/exam-names");
  const { isExerciseSheet } = await import("../lib/method/exercises");
  const text = "Exercice 1 : énoncé.\nExercice 2 : autre énoncé.";
  for (const title of SERIES_WITH_EXAM_WORDS) {
    assert.equal(examPaperKind(title), null, title);
    assert.equal(isExerciseSheet({ type: "serie", title, path: `series/${title.replace(/\s+/g, "_")}.pdf` }, text), true, `${title} reste une série du plan`);
  }
});

test("les vraies annales gardent leur type malgré ce garde-fou (« final exam » sans mot de série)", async () => {
  const { examPaperKind } = await import("../lib/exam-names");
  assert.equal(examPaperKind("ELM-114 final 2025"), "final");
  assert.equal(examPaperKind("Midterm 2019"), "midterm");
  assert.equal(examPaperKind("Esame finale 2022"), "final");
  assert.equal(examPaperKind("Klausur WS23"), "final");
  // Décision : un nom ambigu reste une série (on ne retire jamais une vraie série du plan). « Final exam sheet 2019 »
  // porte un mot de série : il n'est pas proposé comme annale.
  assert.equal(examPaperKind("Final exam sheet 2019"), null);
});
