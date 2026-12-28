/**
 * ÉPREUVES D'UN COURS (lib/exam-sessions, module pur) : cas limites du regroupement, de la date de page de
 * garde, des blancs et de la comparaison des noms d'enseignants. Le scénario complet (index, page,
 * get_study_plan, ce-qui-tombe.md) est dans tests/ce-qui-tombe.test.ts.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { coverDate, courseTeachersIn, findRepeats, groupSessions, isMockName, sameTeacher } from "../lib/exam-sessions";

const words = (seed: number, n = 60) => Array.from({ length: n }, (_, i) => `mot${(seed * 7919 + i * 104729) % 100003}`).join(" ");

test("même enseignant : sans accents, sans titre ni initiales ; deux personnes différentes restent deux", () => {
  assert.equal(sameTeacher("Prof. C. Martin", "Claire Martin"), true);
  assert.equal(sameTeacher("Dr Hélène Müller", "helene muller"), true);
  assert.equal(sameTeacher("Martin Dupont", "Claire Martin"), false);
  assert.equal(sameTeacher("Prof.", "Claire Martin"), false, "un titre seul n'est personne");
  assert.deepEqual(courseTeachersIn("Final_2023_Martin.pdf", ["Claire Martin", "Paul Li"]), ["Claire Martin"]);
  assert.deepEqual(courseTeachersIn("final-2023-li.pdf", ["Paul Li"]), [], "un nom de moins de 3 lettres ne se cherche pas dans un nom de fichier");
});

test("date de page de garde : chiffrée, ISO, en toutes lettres (FR, EN, DE) ; rien d'inventé", () => {
  assert.equal(coverDate("Examen final\nLausanne, le 18.01.2022"), "2022-01-18");
  assert.equal(coverDate("Final exam — 2022-01-18"), "2022-01-18");
  assert.equal(coverDate("Examen du 3 février 2023"), "2023-02-03");
  assert.equal(coverDate("Final Exam, January 18, 2022"), "2022-01-18");
  assert.equal(coverDate("Klausur vom 18. Januar 2022"), "2022-01-18");
  assert.equal(coverDate("Examen final 2021, durée 3 h"), null, "une année seule n'est pas une date");
  assert.equal(coverDate("31.31.2022"), null);
});

test("examen blanc : dans le nom ou le titre ; « laisser en blanc » n'en fait pas un", () => {
  assert.equal(isMockName("examen-blanc-2024.pdf"), true);
  assert.equal(isMockName("Mock_Exam_2023"), true);
  assert.equal(isMockName("Probeklausur WS23"), true);
  assert.equal(isMockName("Final 2024 — laisser la case en blanc si vous ne savez pas"), false);
  assert.equal(isMockName("final-2024.pdf"), false);
});

test("regroupement : versions et corrigé ensemble, deux examens différents de la même année séparés, scan sans texte dans sa case", () => {
  const a = words(1), b = words(2), c = words(3);
  const s = groupSessions([
    { path: "exams/final-2024-b.pdf", title: "Final 2024 b", year: 2024, kind: "final", pages: ["Garde", a] },
    { path: "exams/final-2024-c.pdf", title: "Final 2024 c", year: 2024, kind: "final", pages: ["Garde", b] },
    { path: "exams/final-2024-b-retranscrit.pdf", title: "Final 2024 b (retranscription)", year: 2024, kind: "final", pages: [`${a} ${words(9, 10)}`] },
    { path: "exams/final-2024-c-solutions.pdf", title: "Final 2024 c solutions", year: 2024, kind: "final", pages: [`${b} solution ${c}`] },
    { path: "exams/final-2019.pdf", title: "Final 2019", year: 2019, kind: "final", pages: [] },
    { path: "exams/final-2019-scan.pdf", title: "Final 2019 scan", year: 2019, kind: "final", pages: [] },
  ]);
  const by = Object.fromEntries(s.map((x) => [x.rep.title, x]));
  assert.equal(s.length, 3, JSON.stringify(s.map((x) => x.versions.map((v) => v.title))));
  assert.equal(by["Final 2024 b"].versions.length, 2, "la retranscription rejoint son examen");
  assert.deepEqual(by["Final 2024 c"].solutions.map((v) => v.title), ["Final 2024 c solutions"]);
  assert.equal(s.filter((x) => x.year === 2019).length, 1, "sans texte : l'ancienne règle (une épreuve par case)");
});

test("exercices repris : seulement entre épreuves différentes, jamais sur un texte trop court", () => {
  const x = words(5), y = words(6);
  const groups = findRepeats([
    { session: "A", page: 2, text: x }, { session: "B", page: 3, text: `${x} fin` }, { session: "B", page: 4, text: y },
    { session: "A", page: 1, text: "Durée 3 heures" }, { session: "C", page: 1, text: "Durée 3 heures" }, { session: "A", page: 5, text: y },
  ]);
  assert.deepEqual(groups.map((g) => g.map((u) => `${u.session}${u.page}`).sort().join("=")).sort(), ["A2=B3", "A5=B4"]);
});

test("corrigé au nom différent (« … solutions par X ») : rejoint l'énoncé qu'il reprend, même quand la date de garde a changé l'année de l'énoncé", () => {
  const stmt = words(11, 80);
  const s = groupSessions([
    { path: "exams/Final 2020.pdf", title: "Final 2020", year: 2020, kind: "final", pages: ["Examen final, 12.01.2021", stmt] },
    { path: "exams/Revision 2020.pdf", title: "Revision 2020", year: 2020, kind: "final", pages: [words(12, 80)] },
    { path: "exams/Final 2020 solutions par A. Auteur.pdf", title: "Final 2020 solutions par A. Auteur", year: 2020, kind: "final", pages: [`${stmt} ${words(13, 40)}`] },
  ]);
  const f = s.find((x) => x.rep.title === "Final 2020")!;
  assert.equal(f.year, 2021);
  assert.deepEqual(f.solutions.map((v) => v.title), ["Final 2020 solutions par A. Auteur"]);
});

test("relecture : prénom ≠ nom de famille, date de version ignorée, mois abrégé, versions de part et d'autre d'une date de garde, corrigé signé par un autre", () => {
  assert.equal(sameTeacher("Prof. Martin", "Martin Hairer"), false, "Martin y est le prénom");
  assert.equal(sameTeacher("M. Hairer", "Martin Hairer"), true);
  assert.equal(sameTeacher("Marc Hairer", "Martin Hairer"), false, "deux prénoms écrits en entier qui diffèrent");
  assert.equal(coverDate("Version du 03.12.2021\nExamen final du 18 janv. 2022"), "2022-01-18");
  const stmt = words(21, 80);
  const s = groupSessions([
    { path: "exams/Final 2021.pdf", title: "Final 2021", year: 2021, kind: "final", pages: ["Examen final\n18.01.2022", stmt] },
    { path: "exams/Final 2021 retranscription.pdf", title: "Final 2021 retranscription", year: 2021, kind: "final", pages: [stmt] },
    { path: "exams/Final 2021 corrigé Martin.pdf", title: "Final 2021 corrigé Martin", year: 2021, kind: "final", pages: [`${stmt} ${words(22, 30)}`] },
  ], ["Claire Martin"]);
  assert.equal(s.length, 1, JSON.stringify(s.map((x) => x.versions.map((v) => v.title))));
  assert.equal(s[0].year, 2022);
  assert.deepEqual(s[0].teachers, [], "un corrigé signé « Martin » ne fait pas de l'épreuve celle de Claire Martin");
});
