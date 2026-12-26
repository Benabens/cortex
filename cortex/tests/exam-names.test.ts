/**
 * Un seul classifieur de noms d'annales, multilingue (audit ingestion du 16/11/2026) : import de
 * dossier, ingestion des annales et index des examens. Noms fictifs.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { classifyFile } from "../lib/import-folder";
import { pickEnonces } from "../lib/exam-index";
import { inferExamMeta } from "../lib/sources";
import { examKind as examKindOf, examPaperKind, examYear, isSolutionName } from "../lib/exam-names";
import { isExerciseSheet } from "../lib/method/exercises";

test("les annales nommées hors « final/midterm + année » sont reconnues, en plusieurs langues", () => {
  const cases: [string, "final" | "midterm", number | null][] = [
    ["Examen_2023.pdf", "final", 2023],
    ["Klausur_WS2023.pdf", "final", 2023],
    ["Pruefung_2024.pdf", "final", 2024],
    ["Prüfung_2024.pdf", "final", 2024],
    ["Parcial_2023.pdf", "midterm", 2023],
    ["esame_2022.pdf", "final", 2022],
    ["tentamen-2021.pdf", "final", 2021],
    ["exam1.pdf", "final", null],
    ["Final2023.pdf", "final", 2023],
    ["midterm1_2022.pdf", "midterm", 2022],
    ["past_paper_2021.pdf", "final", 2021],
    ["Exams/2022.pdf", "final", 2022],
    ["final-ws23.pdf", "final", 2023],
    ["quiz_2023.pdf", "midterm", 2023],
    ["partiel_2022.pdf", "midterm", 2022],
  ];
  for (const [name, kind, year] of cases) {
    assert.deepEqual(classifyFile(name), { bucket: "refs", type: kind, year }, name);
  }
});

test("un projet ou une révision « final » n'est pas une annale", () => {
  assert.notEqual(classifyFile("final-project-2024.pdf").bucket, "refs");
  assert.notEqual(classifyFile("final_report_2023.pdf").bucket, "refs");
});

test("l'annale enregistrée a le même type que celui du classement (partiel = midterm)", () => {
  assert.deepEqual(inferExamMeta("partiel_2022.pdf"), { kind: "midterm", year: 2022 });
  assert.deepEqual(inferExamMeta("Parcial_2023.pdf"), { kind: "midterm", year: 2023 });
  assert.deepEqual(inferExamMeta("final-ws23.pdf"), { kind: "final", year: 2023 });
});

test("un corrigé allemand ou espagnol n'évince plus l'énoncé, et un corrigé sans année est écarté", () => {
  const rows = (paths: [string, number | null][]) => paths.map(([p, year]) => ({ path: `refs/${p}`, title: p.replace(/\.pdf$/, ""), year }));
  assert.deepEqual(pickEnonces(rows([["final_2023.pdf", 2023], ["final_2023_Musterloesung.pdf", 2023]])).map((r) => r.path), ["refs/final_2023.pdf"]);
  assert.deepEqual(pickEnonces(rows([["final_2023_solucion.pdf", 2023], ["final_2023.pdf", 2023]])).map((r) => r.path), ["refs/final_2023.pdf"]);
  assert.deepEqual(pickEnonces(rows([["Final_Exam.pdf", null], ["Final_Exam_Solutions.pdf", null]])).map((r) => r.path), ["refs/Final_Exam.pdf"]);
  // Un corrigé seul reste pris : c'est tout ce qu'on a de cette épreuve.
  assert.deepEqual(pickEnonces(rows([["Klausur_2020_Loesung.pdf", 2020]])).map((r) => r.path), ["refs/Klausur_2020_Loesung.pdf"]);
});

test("plusieurs partiels d'une même année restent distincts : Midterm 1, Midterm 2, Prelim 1, Quiz 3 (audit 3, P1-9)", () => {
  const titled = (list: [string, string, number][]) => list.map(([path, title, year]) => ({ path, title, year }));
  assert.equal(pickEnonces(titled([["midterm1-2024.pdf", "Midterm 1", 2024], ["midterm2-2024.pdf", "Midterm 2", 2024], ["final-2024.pdf", "Final", 2024]])).length, 3);
  assert.equal(pickEnonces(titled([["prelim-2024.pdf", "Prelim", 2024], ["final-2024.pdf", "Final", 2024]])).length, 2, "Prelim (Cornell) est un partiel, pas un final");
  assert.equal(pickEnonces(titled([["prelim1-2024.pdf", "Prelim 1", 2024], ["prelim2-2024.pdf", "Prelim 2", 2024]])).length, 2);
  assert.equal(pickEnonces(titled([["Quiz_3_2024.pdf", "Quiz 3", 2024], ["Quiz_4_2024.pdf", "Quiz 4", 2024]])).length, 2);
  // Énoncé et corrigé d'un même partiel numéroté se rejoignent toujours.
  assert.deepEqual(pickEnonces(titled([["midterm2-2024-solutions.pdf", "Midterm 2 solutions", 2024], ["midterm2-2024.pdf", "Midterm 2", 2024]])).map((r) => r.path), ["midterm2-2024.pdf"]);
  assert.equal(examKindOf("Prelim_2_2023.pdf"), "midterm");
});

test("relecture : ni des notes « preliminary », ni un dossier qui contient « prelims » dans un mot, ni une année collée ne trompent l'index", () => {
  const titled = (list: [string, string, number][]) => list.map(([path, title, year]) => ({ path, title, year }));
  assert.equal(examKindOf("preliminary_notes.pdf"), null, "des notes préliminaires ne sont pas une annale");
  assert.equal(examKindOf("nonprelims-archive/Exam_2024.pdf"), "final");
  // « Midterm23 » : l'année courte, pas le partiel n° 23 ; il rejoint la version 2 du même partiel.
  assert.equal(pickEnonces(titled([["Midterm23.pdf", "Midterm23", 2023], ["Midterm_2023_v2.pdf", "Midterm 2023 v2", 2023]])).length, 1);
  // Un extrait sans numéro rejoint l'unique partiel numéroté de son année, au lieu d'en faire un de plus.
  assert.deepEqual(pickEnonces(titled([["extract-page-193.html", "Midterm Exam - Course Website", 2024], ["Midterm2_2024.pdf", "Midterm 2", 2024]])).map((r) => r.path), ["Midterm2_2024.pdf"]);
  // Deux partiels numérotés : l'extrait sans numéro reste à part (on ne sait pas lequel il est).
  assert.equal(pickEnonces(titled([["page.html", "Midterm", 2024], ["m1-2024.pdf", "Midterm 1", 2024], ["m2-2024.pdf", "Midterm 2", 2024]])).length, 3);
});

test("noms collés en casse chameau : « OrgaMachinesMidterm2024 » est un partiel, « ArchiFinal2023 » un final (dossier CompArch, 21/12)", () => {
  const cases: [string, "final" | "midterm" | null][] = [
    ["OrgaMachinesMidterm2024.pdf", "midterm"],
    ["ArchiFinal2023.pdf", "final"],
    ["ExamenFinal.pdf", "final"],
    ["MidtermSolutions2022.pdf", "midterm"],
    ["annales/OrgaMachinesMidterm2024.pdf", "midterm"],
    ["series/OrgaMachinesFinal2024.pdf", "final"],
    ["CS200Midterm23.pdf", "midterm"],
    ["ML2024FinalExam.pdf", "final"],
    ["XMidterm2024Solutions.pdf", "midterm"],
    // pas de nouveau faux positif
    ["FinalProject2024.pdf", null],
    ["ProjetFinal2024.pdf", null],
    ["PreliminaryNotes.pdf", null],
    ["ExampleSheet3.pdf", null],
    ["Semifinals2023.pdf", null],
    ["CoursExamples.pdf", null],
  ];
  for (const [name, kind] of cases) assert.equal(examKindOf(name), kind, name);
  // Année : la coupe ne change rien.
  assert.equal(examYear("OrgaMachinesMidterm2024.pdf"), 2024);
  assert.equal(examYear("CS200Midterm23.pdf"), null, "« 23 » collé à un mot n'est pas une année courte de semestre");
});

test("camel-case : un énoncé et son corrigé collés se rejoignent, y compris sans année ; le numéro est lu", () => {
  const rows = (paths: [string, number | null][]) => paths.map(([p, year]) => ({ path: `refs/${p}`, title: p.replace(/\.pdf$/, ""), year }));
  assert.deepEqual(pickEnonces(rows([["XMidterm2024.pdf", 2024], ["XMidterm2024Solutions.pdf", 2024]])).map((r) => r.path), ["refs/XMidterm2024.pdf"]);
  assert.deepEqual(pickEnonces(rows([["FinalExam.pdf", null], ["FinalExamSolutions.pdf", null]])).map((r) => r.path), ["refs/FinalExam.pdf"]);
  assert.equal(pickEnonces(rows([["ArchiMidterm1.pdf", 2024], ["ArchiMidterm2.pdf", 2024]])).length, 2);
  assert.equal(isSolutionName("MidtermSolutions2022.pdf"), true);
});

test("noms tout en majuscules ou tout en minuscules : inchangés", () => {
  assert.equal(examKindOf("MIDTERM2024.pdf"), "midterm");
  assert.equal(examKindOf("midterm2024.pdf"), "midterm");
  assert.equal(examKindOf("archifinal2023.pdf"), null);
  assert.equal(examKindOf("ARCHIFINAL2023.pdf"), null);
  assert.equal(examKindOf("orgamachinesmidterm2024.pdf"), null);
});

test("mi-semestre et équivalents : un partiel, dans le classement, l'enregistrement et l'index (21/12)", () => {
  const midterms: [string, number | null][] = [
    ["mi-semestre-octobre-2024-avino.pdf", 2024],
    ["mi-semestre-octobre-2025-enonce.pdf", 2025],
    ["Mi-semestre_2023.pdf", 2023],
    ["mi semestre 2023.pdf", 2023],
    ["Misemestre2022.pdf", 2022],
    ["Examen de mi-semestre 2024.pdf", 2024],
    ["mi-parcours-2024.pdf", 2024],
    ["Controle_continu_2023.pdf", 2023],
    ["Contrôle continu 2023.pdf", 2023],
    ["controle-continu-2023.pdf", 2023],
    ["Intra_2024.pdf", 2024],
    ["intra-hiver-2023.pdf", 2023],
    ["Intra2022.pdf", 2022],
    ["Examen intermédiaire 2024.pdf", 2024],
    ["examen-intermediaire-2023.pdf", 2023],
    ["Mid-semester_2023.pdf", 2023],
    ["midsem2024.pdf", 2024],
    ["Zwischenklausur_2023.pdf", 2023],
    ["Esonero_2022.pdf", 2022],
    ["prova-intermedia-2023.pdf", 2023],
    ["Compitino_2021.pdf", 2021],
    ["Tussentoets_2022.pdf", 2022],
  ];
  for (const [name, year] of midterms) {
    assert.deepEqual(classifyFile(name), { bucket: "refs", type: "midterm", year }, name);
    assert.equal(examKindOf(name), "midterm", name);
    assert.equal(inferExamMeta(name).kind, "midterm", name);
  }
  // Dossier de partiels dans un dossier d'annales (comme « annales/midterm/ »).
  assert.equal(examKindOf("annales/mi-semestre/octobre-2024.pdf"), "midterm");
  assert.equal(examKindOf("annales/Intra/2024.pdf"), "midterm");
  assert.equal(examKindOf("annales/2024.pdf"), "final");
});

test("mi-semestre : numéroté, il ne se confond pas avec l'autre ; énoncé et corrigé se rejoignent", () => {
  const rows = (paths: [string, number | null][]) => paths.map(([p, year]) => ({ path: `refs/${p}`, title: p.replace(/\.pdf$/, ""), year }));
  assert.equal(pickEnonces(rows([["mi-semestre-1-2024.pdf", 2024], ["mi-semestre-2-2024.pdf", 2024], ["final-2024.pdf", 2024]])).length, 3);
  assert.deepEqual(pickEnonces(rows([["mi-semestre-2024.pdf", 2024], ["mi-semestre-2024-corrige.pdf", 2024]])).map((r) => r.path), ["refs/mi-semestre-2024.pdf"]);
  // Un mi-semestre et un final de la même année restent deux épreuves.
  assert.equal(pickEnonces(rows([["mi-semestre-2024.pdf", 2024], ["final-2024.pdf", 2024]])).length, 2);
});

test("mi-semestre : aucun faux positif (semestre seul, final de semestre, séries, intra dans un mot…)", () => {
  const unchanged: [string, "final" | "midterm" | null][] = [
    ["semestre-2024.pdf", null],
    ["final-semestre-automne-2024.pdf", "final"],
    ["Final_semestre_automne.pdf", null],
    ["serie-examen-3.pdf", "final"],
    ["exam-style-exercises.pdf", "final"],
    ["Controle_de_gestion_2023.pdf", null],
    ["Contrôle de gestion.pdf", null],
    ["intranet-2024.pdf", null],
    ["intraveineux-2023.pdf", null],
    ["Intraday-trading.pdf", null],
    ["intra-day-notes-2024.pdf", null],
    ["intra-cellulaire.pdf", null],
    ["Intracellular signalling.pdf", null],
    ["demi-semestre.pdf", null],
    ["semi-parcours.pdf", null],
    ["parcours-etudiant.pdf", null],
    ["examen-final-2024.pdf", "final"],
    ["Examen_2023.pdf", "final"],
    ["Intermediate-calculus-notes.pdf", null],
    ["Esonerazione-fiscale.pdf", null],
  ];
  for (const [name, kind] of unchanged) assert.equal(examKindOf(name), kind, name);
  assert.equal(classifyFile("intranet-2024.pdf").type === "midterm", false);
  assert.notEqual(classifyFile("semestre-2024.pdf").bucket, "refs");
});

test("mi-semestre : un rapport, un bilan, un planning ou un règlement n'est pas un partiel ; « intra » ou « mid-sem » nu non plus", () => {
  const notExams = [
    "Rapport de mi-parcours 2024.pdf",
    "Bilan mi-parcours.pdf",
    "Modalités du contrôle continu.pdf",
    "Règlement contrôle continu 2024.pdf",
    "Planning mi-semestre.pdf",
    "Forces intra.pdf",
    "Chapitre 3 - liaisons intra.pdf",
    "mid-sem-break.pdf",
  ];
  for (const name of notExams) {
    assert.equal(examKindOf(name), null, `examKind ${name}`);
    assert.equal(examPaperKind(name), null, `examPaperKind ${name}`);
    assert.notEqual(classifyFile(name).bucket, "refs", `classifyFile ${name}`);
    assert.notEqual(classifyFile(name).type, "midterm", `classifyFile ${name}`);
    assert.notEqual(inferExamMeta(name).kind, "midterm", `inferExamMeta ${name}`);
  }
});

test("mi-semestre : « Mid Semester Exam », « Mid term », « mi-session », « Zwischenprüfungen » et les tirets Unicode sont des partiels", () => {
  const midterms: [string, number | null][] = [
    ["Mid Semester Exam 2024.pdf", 2024],
    ["mid semester 2024.pdf", 2024],
    ["Mid term 2021.pdf", 2021],
    ["examen-mi-session.pdf", null],
    ["Zwischenprüfungen.pdf", null],
    ["Zwischenpruefungen_2023.pdf", 2023],
    ["mi‑semestre 2024.pdf", 2024],
    ["mid–term 2023.pdf", 2023],
  ];
  for (const [name, year] of midterms) {
    assert.equal(examKindOf(name), "midterm", `examKind ${name}`);
    assert.equal(examPaperKind(name), "midterm", `examPaperKind ${name}`);
    assert.deepEqual(classifyFile(name), { bucket: "refs", type: "midterm", year }, `classifyFile ${name}`);
    assert.equal(inferExamMeta(name).kind, "midterm", `inferExamMeta ${name}`);
  }
});

test("casse chameau ET tirets Unicode dans le même nom (fusion de #98 et #114) (« MidTerm–2024 », « OrgaMachinesMid–Term2024 »)", () => {
  // « OrgaMachinesMid–Term2024 » a besoin des deux : sans camelSplit « mid » est collé à « machines », sans les tirets « mid–term » n'est pas lu.
  const cases: [string, "final" | "midterm", number][] = [
    ["MidTerm–2024.pdf", "midterm", 2024],
    ["OrgaMachinesMid–Term2024.pdf", "midterm", 2024],
    ["ArchiFinal—2023.pdf", "final", 2023],
  ];
  for (const [name, kind, year] of cases) {
    assert.equal(examKindOf(name), kind, `examKind ${name}`);
    assert.equal(examPaperKind(name), kind, `examPaperKind ${name}`);
    assert.equal(examYear(name), year, `examYear ${name}`);
    assert.deepEqual(classifyFile(name), { bucket: "refs", type: kind, year }, `classifyFile ${name}`);
    assert.equal(inferExamMeta(name).kind, kind, `inferExamMeta ${name}`);
  }
});

test("« code + année » rangé en série reste une annale avec un tiret Unicode ou en majuscules (#118 avec #98 et #114)", () => {
  const STATEMENTS = "Exercice 1 : énoncé.\nExercice 2 : autre énoncé.";
  const EXAM = `Examen final – Physique générale\nDurée : 3 heures\n${STATEMENTS}`;
  for (const title of ["phys-201a-2016", "PHYS-201a–2016"]) {
    const doc = (type = "serie") => ({ type, title, path: `series/${title}.pdf` });
    assert.equal(isExerciseSheet(doc(), EXAM), false, `${title} (en-tête d'examen)`);
    assert.equal(isExerciseSheet(doc("exercise"), STATEMENTS), false, `${title} (sans en-tête)`);
    assert.equal(isExerciseSheet(doc(), `Série 5 – Mécanique\n${STATEMENTS}`), true, `${title} (en-tête de série)`);
  }
});
