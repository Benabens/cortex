/**
 * ANNALES LUES AVEC LEURS LIGNES, DE BOUT EN BOUT (27/12/2026). En prod (PHYS-114, préparation du 26/12, job 21),
 * « Champ électrique de distributions continues » sortait à 50 %, la loi de Gauss à 30 %, les ondes (25 points
 * sur 100 au final) à moins de 3 %, sur 4 exercices comptés pour 4 épreuves qui en ont une douzaine. Cause :
 * l'ingestion recollait chaque page d'annale sur UNE ligne (lib/sources `clean`), l'en-tête de page passait
 * avant « Exercice n » et le découpage (en début de ligne, lib/annale-exercises) ne reconnaissait rien : chaque
 * épreuve n'était qu'un bloc, rangé sous une seule notion. Les tests de #104/#109 partaient de textes qui avaient
 * déjà leurs sauts de ligne, pas de la sortie réelle de l'ingestion.
 *
 * Ici, tout le chemin réel : PDF fabriqué (aucun texte de cours réel) → extraction → nettoyage → base → analyse
 * résumée, avec un faux modèle local qui range chaque bloc sous la PREMIÈRE notion qu'il y lit. Aucun appel réel.
 *
 * Les tests de bout en bout partagent UN cours et s'enchaînent (ingestion, puis cours aplati comme avant le
 * correctif, puis reprise) : ils se lancent ensemble, pas un par un (`--test-name-pattern` sur la reprise seule échoue).
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { tinyPdfPages } from "./helpers/tiny-pdf";
import { FAKE_MODEL_ENV, createCourse, startFakeModel } from "./helpers/annales-poids";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cortex-annales-lignes-"));
process.env.CORTEX_DATA_DIR = tmp;
process.env.MAX_COURSES_CREATED_PER_HOUR = "unlimited";

/** Notions du cours fictif (mots ASCII : le petit PDF n'encode pas les accents). */
const NOTIONS: [string, RegExp][] = [
  ["Champ de distributions continues", /distribution continue/],
  ["Loi de Gauss", /loi de Gauss/],
  ["Induction - loi de Faraday", /loi de Faraday/],
  ["Ondes electromagnetiques", /onde plane progressive/],
  ["Circuits - lois de Kirchhoff", /lois de Kirchhoff/],
  ["Magnetostatique - theoreme d'Ampere", /theoreme d'Ampere/],
];

let model: Awaited<ReturnType<typeof startFakeModel>>;
let course = "";

before(async () => {
  model = await startFakeModel({ notions: NOTIONS, onePerExercise: true });
  course = await createCourse();
});

after(() => {
  model.close();
  for (const k of ["CORTEX_DATA_DIR", "MAX_COURSES_CREATED_PER_HOUR", ...FAKE_MODEL_ENV]) delete process.env[k];
  fs.rmSync(tmp, { recursive: true, force: true });
});

/** Quelques lignes de calcul sans mot de notion. */
const filler = (seed: string) => [1, 2, 3].map((k) => `${seed}, question ${k} : on pose les grandeurs et on simplifie le bilan ${k}.`);

/** Une page d'épreuve : l'en-tête de page d'abord (comme sur un vrai PDF), puis ses exercices. */
const page = (header: string, exos: [number, string][]) => [
  header,
  ...exos.flatMap(([n, notion]) => [`Exercice ${n} (25 points)`, notion, ...filler(`Exercice ${n}`)]),
];

/** 1 final 4 × 25 (un exercice par page, tableau de barème en page de garde) + 2 partiels 3 × 25 (deux exercices sur la 1re page). */
function writeAnnales(refs: string): void {
  fs.mkdirSync(refs, { recursive: true });
  const head = (what: string, k: number, n: number) => `Universite fictive - Section de physique - ${what} - page ${k}/${n}`;
  fs.writeFileSync(path.join(refs, "final-2025.pdf"), tinyPdfPages([
    // Page de garde : un tableau de barème (« Exercice 1 /25 » par ligne) avant le 1er exercice.
    [head("Examen final 2025", 1, 4), "Nom / Prenom :", "Exercice 1 /25", "Exercice 2 /25", "Exercice 3 /25", "Exercice 4 /25", "Total /100",
      ...page(head("Examen final 2025", 1, 4), [[1, "Un anneau porte une distribution continue de charge : calculer E sur l'axe."]]).slice(1)],
    page(head("Examen final 2025", 2, 4), [[2, "Une sphere chargee : appliquer la loi de Gauss."]]),
    page(head("Examen final 2025", 3, 4), [[3, "Une spire mobile dans un champ : loi de Faraday."]]),
    page(head("Examen final 2025", 4, 4), [[4, "Une onde plane progressive se propage dans le vide : trouver B."]]),
  ]));
  fs.writeFileSync(path.join(refs, "midterm-2024.pdf"), tinyPdfPages([
    page(head("Test de mi-semestre 2024", 1, 2), [[1, "Un disque porte une distribution continue de charge."], [2, "Un reseau RC : lois de Kirchhoff."]]),
    page(head("Test de mi-semestre 2024", 2, 2), [[3, "Un solenoide : theoreme d'Ampere."]]),
  ]));
  fs.writeFileSync(path.join(refs, "midterm-2025.pdf"), tinyPdfPages([
    page(head("Test de mi-semestre 2025", 1, 2), [[1, "Un cylindre charge : loi de Gauss."], [2, "Un fil infini : theoreme d'Ampere."]]),
    page(head("Test de mi-semestre 2025", 2, 2), [[3, "Un pont de resistances : lois de Kirchhoff."]]),
  ]));
}

function ingest(id: string): void {
  const r = spawnSync(path.join(process.cwd(), "node_modules", ".bin", "tsx"), ["scripts/ingest.ts", `--course=${id}`], { env: { ...process.env, CORTEX_COURSE: id }, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr || r.stdout);
}

test("de bout en bout : PDF d'annales avec en-tête de page → 10 exercices reconnus, la notion du 4e exercice du final pèse sa part, aucune notion à 50 %", async () => {
  const { coursePaths } = await import("../lib/courses");
  writeAnnales(coursePaths(course).refsDir);
  ingest(course);

  model.prompts.length = 0;
  const steps: string[] = [];
  const { runWithCourse } = await import("../db/client");
  const { analyzeBlueprint } = await import("../lib/program");
  const res = await runWithCourse(course, () => analyzeBlueprint({ onStep: (m) => { steps.push(m); } }));

  const annales = model.prompts[0].slice(model.prompts[0].indexOf("EXERCICES DES VRAIS FINALS"), model.prompts[0].indexOf("SÉRIES D'EXERCICES"));
  const marks = new Set([...annales.matchAll(/\[(A\d+-E\d+)[^\]]*\]/g)].map((m) => m[1]));
  assert.equal(marks.size, 10, `exercices reconnus : ${[...marks].join(", ")}`);

  const w = (label: string) => res.topics.find((t) => t.label === label)?.examWeight ?? 0;
  // Final préparé (3/4 du poids, 4 × 25 points) : 18,75 % par exercice ; chaque partiel 12,5 %, 4,17 % par exercice.
  assert.ok(Math.abs(w("Ondes electromagnetiques") - 18.75) < 1.5, `Ondes (4e exercice du final) : ${w("Ondes electromagnetiques")} %`);
  assert.ok(Math.abs(w("Champ de distributions continues") - 22.9) < 1.5, `distributions continues : ${w("Champ de distributions continues")} %`);
  const max = Math.max(...res.topics.map((t) => t.examWeight));
  assert.ok(max < 50, `aucune notion à 50 % (max ${max} %) : ${res.topics.map((t) => `${t.label} ${t.examWeight}`).join(" · ")}`);
  assert.ok(!steps.some((s) => /poids du modèle/.test(s)), `aucun repli signalé : ${steps.join(" | ")}`);
});

test("garde-fou : une épreuve lue d'un bloc ne donne sa part à aucune notion ; trop peu d'exercices découpés et cités → poids du modèle", async () => {
  const { annaleTopicWeights, MIN_CITED_SHARE } = await import("../lib/annale-exercises");
  const split = (id: string, n: number) => Array.from({ length: n }, (_, k) => ({ id: `${id}-E${k + 1}`, points: 25 }));
  // Final découpé (4 × 25, cités), un partiel d'un bloc (rangé sous une seule notion), un partiel découpé.
  const annales = [
    { id: "A1", kind: "final" as const, exercises: split("A1", 4) },
    { id: "A2", kind: "midterm" as const, exercises: split("A2", 1) },
    { id: "A3", kind: "midterm" as const, exercises: split("A3", 3) },
  ];
  const v = annaleTopicWeights([
    { exercises: ["A2-E1"], modelWeight: 30 },
    { exercises: ["A1-E1", "A1-E2", "A3-E1"], modelWeight: 30 },
    { exercises: ["A1-E3", "A1-E4", "A3-E2", "A3-E3"], modelWeight: 30 },
  ], annales, "final");
  assert.deepEqual(v.blocks, ["A2"]);
  assert.ok(v.weights, "assez d'exercices découpés et cités : poids calculés");
  assert.ok(v.weights.weights[0].weight <= 3, `la notion du bloc n'en prend pas la part : ${v.weights.weights[0].weight} %`);
  assert.equal(v.weights.weights[0].count, 0);
  assert.ok(Math.abs(v.weights.weights.reduce((s, x) => s + x.weight, 0) - 100) < 0.5);

  // Toutes les épreuves d'un bloc (la prod du 26/12) : aucun poids calculé, le modèle garde les siens.
  const blocks = annaleTopicWeights([{ exercises: ["A1-E1", "A2-E1"], modelWeight: 50 }, { exercises: ["A3-E1"], modelWeight: 50 }],
    [{ id: "A1", kind: "final", exercises: split("A1", 1) }, { id: "A2", kind: "midterm", exercises: split("A2", 1) }, { id: "A3", kind: "midterm", exercises: split("A3", 1) }], "final");
  assert.equal(blocks.weights, null);
  assert.equal(blocks.citedShare, 0);
  // Découpées mais trop peu citées (un exercice du final sur quatre) : repli aussi.
  const few = annaleTopicWeights([{ exercises: ["A1-E1"], modelWeight: 50 }, { exercises: [], modelWeight: 50 }], [annales[0]], "final");
  assert.equal(few.weights, null);
  assert.ok(few.citedShare < MIN_CITED_SHARE);
});

test("garde-fou de bout en bout : un cours préparé avant le correctif (annales recollées sur une ligne) → aucune notion à 50 %, repli signalé dans l'étape", async () => {
  const { runWithCourse } = await import("../db/client");
  const { q } = await import("../db/q");
  // Le texte que l'ancienne ingestion écrivait : chaque page d'annale sur une ligne.
  await runWithCourse(course, () => q.run(`UPDATE items SET text = replace(text, char(10), ' ') WHERE source_id IN (SELECT id FROM sources WHERE type IN ('final','midterm'))`));
  const steps: string[] = [];
  const { analyzeBlueprint } = await import("../lib/program");
  const res = await runWithCourse(course, () => analyzeBlueprint({ onStep: (m) => { steps.push(m); } }));
  const max = Math.max(...res.topics.map((t) => t.examWeight));
  assert.ok(max < 50, `aucune notion à 50 % (max ${max} %) : ${res.topics.map((t) => `${t.label} ${t.examWeight}`).join(" · ")}`);
  assert.ok(steps.some((s) => /poids du modèle/.test(s)), `repli signalé : ${steps.join(" | ")}`);
});

test("reprise : relancer la préparation réécrit le texte aplati d'un cours déjà préparé, sans changer les identifiants ni perdre les tentatives", async () => {
  const { runWithCourse } = await import("../db/client");
  const { q } = await import("../db/q");
  const { recordAttempt, attemptsOf, splitExercises } = await import("../lib/method/exercises");
  type Row = { sid: number; iid: number; path: string; text: string };
  const rows = () => runWithCourse(course, () => q.all<Row>(`SELECT s.id AS sid, i.id AS iid, s.path AS path, i.text AS text FROM items i JOIN sources s ON s.id = i.source_id WHERE s.type IN ('final','midterm') ORDER BY i.id`));
  // Le cours tel que l'ancienne ingestion l'a laissé (test précédent : pages recollées sur une ligne).
  const before = await rows();
  assert.ok(before.length >= 8 && before.every((r) => !r.text.includes("\n")), "annales aplaties avant la reprise");
  const finalId = Number(before.find((r) => r.path.endsWith("final-2025.pdf"))!.sid);
  await runWithCourse(course, () => recordAttempt(finalId, 1, { kind: "attempt", answer: "ma réponse" }));
  // Ce que la méthode (get_exercise, record_attempt) montre derrière chaque numéro : la notion de l'énoncé.
  const notionsOf = (text: string) => splitExercises(text).map((p) => [p.n, NOTIONS.find(([, re]) => re.test(p.text))?.[0] ?? null]);
  const flatFinal = before.filter((r) => Number(r.sid) === finalId).map((r) => r.text).join("\n");

  ingest(course); // l'étape d'ingestion de la préparation (scripts/prepare.ts la lance toujours)

  const after = await rows();
  assert.deepEqual(after.map((r) => [Number(r.sid), Number(r.iid)]), before.map((r) => [Number(r.sid), Number(r.iid)]), "mêmes supports, mêmes passages");
  assert.ok(after.every((r) => r.text.includes("\n")), "le texte des annales a retrouvé ses lignes");
  const finalText = after.filter((r) => Number(r.sid) === finalId).map((r) => r.text).join("\n");
  assert.deepEqual(splitExercises(finalText).map((p) => p.n), [1, 2, 3, 4], "l'épreuve se découpe à nouveau en ses 4 exercices");
  assert.deepEqual(notionsOf(finalText), notionsOf(flatFinal), "chaque numéro garde le même énoncé : une tentative sur l'exercice n reste sur le même exercice");
  assert.ok(notionsOf(finalText).every(([, notion]) => notion), "aucun énoncé fantôme (ligne du tableau de barème)");
  const kept = await runWithCourse(course, () => attemptsOf(finalId, 1));
  assert.equal(kept.length, 1, "la tentative reste rattachée à l'épreuve");
  assert.equal(kept[0].answer, "ma réponse");
});

test("thèmes non couverts : une annale rangée en série (nom d'examen, ou « code + année » au texte d'examen) n'est pas un thème du programme", async () => {
  const { runWithCourse } = await import("../db/client");
  const { q } = await import("../db/q");
  const add = (title: string, file: string, text: string) => runWithCourse(course, async () => {
    const sid = await q.insert(`INSERT INTO sources (type, title, path, year, recency_weight) VALUES (?,?,?,?,?)`, "serie", title, `series/${file}`, null, 1);
    await q.insert(`INSERT INTO items (source_id, type, title, text) VALUES (?,?,?,?)`, sid, "serie", title, text);
  });
  await add("serie-01", "serie-01.pdf", "Serie 1 : champ electrique\nExercice 1\nUn anneau charge.\nExercice 2\nUn disque charge.");
  await add("fic-114-final-2017", "fic-114-final-2017.pdf", "Examen final 2017\nExercice 1 (25 points)\nUne sphere.\nExercice 2 (25 points)\nUne spire.");
  await add("fic-201a-2020", "fic-201a-2020.pdf", "Examen du 20 janvier 2020, duree 3 heures\nExercice 1\nUn condensateur.\nExercice 2\nUne bobine.");
  const { analyzeBlueprint } = await import("../lib/program");
  await runWithCourse(course, () => analyzeBlueprint());
  const shown = await runWithCourse(course, () => q.all<{ kind: string; title: string }>(`SELECT kind AS kind, title AS title FROM program_supports ORDER BY seq`));
  assert.deepEqual(shown.filter((s) => s.kind === "series").map((s) => s.title), ["serie-01"], `séries montrées : ${shown.map((s) => s.title).join(", ")}`);
});

test("en-tête numéroté par LaTeX : « 1 Exercice 1 (25 points) » (numéro de section devant le titre, tel que le lit unpdf) est un exercice", async () => {
  const { splitExercises } = await import("../lib/annale-exercises");
  const t = ["Universite fictive - Test de mi-semestre", "1 Exercice 1 (25 points)", "Un anneau.", "2 Exercice 2 (25 points)", "Un disque.", "3 Exercice 3 (25 points)", "Une sphere."].join("\n");
  assert.deepEqual(splitExercises(t).map((e) => [e.n, e.points]), [[1, 25], [2, 25], [3, 25]]);
  assert.deepEqual(splitExercises("1. Exercice 1\na\n2. Exercice 2\nb").map((e) => e.n), [1, 2]);
  // Un nombre suivi d'un mot d'exercice en minuscule, dans une phrase, n'est pas un en-tête.
  assert.deepEqual(splitExercises("Consignes\n1 exercice 1 a traiter en premier.\n2 exercices 2 au choix.\nTexte."), []);
});

test("annale dont le nom ne dit rien (« test-blanc-octobre-2026 ») : l'en-tête « mi-semestre » en fait un partiel ; un nom d'examen garde son type", async () => {
  const { coursePaths } = await import("../lib/courses");
  const refs = coursePaths(course).refsDir;
  const exos: [number, string][] = [[1, "Un anneau."], [2, "Un disque."], [3, "Une sphere."]];
  fs.writeFileSync(path.join(refs, "test-blanc-octobre-2026.pdf"), tinyPdfPages([page("Universite fictive - Test de mi-semestre blanc - octobre 2026", exos)]));
  fs.writeFileSync(path.join(refs, "rattrapage-2026.pdf"), tinyPdfPages([page("Universite fictive - Examen de rattrapage 2026", exos)]));
  fs.writeFileSync(path.join(refs, "examen-2023.pdf"), tinyPdfPages([page("Universite fictive - mi-semestre ? non : examen final 2023", exos)]));
  ingest(course);
  const { runWithCourse } = await import("../db/client");
  const { q } = await import("../db/q");
  const type = async (file: string) => (await runWithCourse(course, () => q.get<{ type: string }>(`SELECT type FROM sources WHERE path = ?`, `refs/${file}`)))?.type;
  assert.equal(await type("test-blanc-octobre-2026.pdf"), "midterm", "l'en-tête dit mi-semestre");
  assert.equal(await type("rattrapage-2026.pdf"), "final", "rien dans le nom ni dans l'en-tête : final, comme avant");
  assert.equal(await type("examen-2023.pdf"), "final", "le nom (« examen ») décide avant l'en-tête");
  const listed = await runWithCourse(course, async () => (await import("../lib/sources")).listExamSources());
  assert.equal(listed.find((e) => e.path === "refs/test-blanc-octobre-2026.pdf")?.kind, "midterm");
});

test("page de garde avec tableau de barème (« Exercice 1 /25 » … « Total /100 ») : ni exercice fantôme pour les poids, ni énoncé fantôme pour la méthode", async () => {
  const { splitExercises } = await import("../lib/annale-exercises");
  const method = (await import("../lib/method/exercises")).splitExercises;
  const t = [
    "Universite fictive - Examen final", "Nom / Prenom :", "Exercice 1 /25", "Exercice 2 /25", "Exercice 3 /50", "Total /100",
    "Exercice 1 (25 points)", "Un anneau charge : calculer E.", "Exercice 2 (25 points)", "Un disque charge.", "Exercice 3 (50 points)", "Une onde plane.",
  ].join("\n");
  const a = splitExercises(t);
  assert.deepEqual(a.map((e) => [e.n, e.points]), [[1, 25], [2, 25], [3, 50]], "trois exercices, ceux de l'énoncé");
  assert.match(a[0].text, /anneau/);
  const m = method(t);
  assert.deepEqual(m.map((p) => p.n), [1, 2, 3]);
  assert.match(m[0].text, /anneau/, "l'énoncé du 1er exercice, pas la ligne du tableau");
  assert.match(m[2].text, /onde plane/);
  // Une vraie partie B (exercices avec énoncé) reste : rien n'est retiré.
  assert.equal(splitExercises("Exercise 1 (10 marks)\na\nExercise 2\nb\nPart B\nExercise 1\nc\nExercise 2\nd").length, 4);
});

test("énoncés : le genre rangé en base décide (un partiel blanc au nom muet ne disparaît pas derrière le final de la même année)", async () => {
  const { pickEnonces, examKindFromHeader } = await import("../lib/exam-names");
  const rows = [
    { path: "refs/final-2026.pdf", title: "final-2026", year: 2026, kind: "final" as const },
    { path: "refs/test-blanc-octobre-2026.pdf", title: "test-blanc-octobre-2026", year: 2026, kind: "midterm" as const },
  ];
  assert.deepEqual(pickEnonces(rows).map((r) => r.path).sort(), ["refs/final-2026.pdf", "refs/test-blanc-octobre-2026.pdf"]);
  // En-tête : le premier mot d'épreuve trouvé décide (« Final exam … after the midterm » reste un final).
  assert.equal(examKindFromHeader("Final exam. This exam covers all chapters, including those after the midterm."), "final");
  assert.equal(examKindFromHeader("Test de mi-semestre blanc. Examen de 2 heures."), "midterm");
  assert.equal(examKindFromHeader("Examen du 20 janvier, duree 3 heures."), "final");
  // Zone de titre seulement : un « partiel » cité dans les consignes ne change pas le genre.
  assert.equal(examKindFromHeader("Physique generale II\nExamen ecrit\n20 janvier 2027\nDuree : 3 heures\nNom :\nConsignes : les questions du partiel ne sont pas reprises."), "final");
});
