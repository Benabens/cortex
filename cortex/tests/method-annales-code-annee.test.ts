/**
 * ANNALES NOMMÉES « CODE DE COURS + ANNÉE » (chantier annales-code-annee, 24/12/2026).
 * « phys-201a-2016 », « CS-202 2023 », « MATH101_2021 » rangés dans series/ n'ont aucun mot d'examen : `examKind` ne les
 * reconnaît pas et ils comptaient comme séries. Règle locale aux feuilles rangées en série (lib/method/exercises) :
 * un nom « code + année » sans numéro ni mot de série est une annale, confirmée (ou démentie) par l'en-tête du texte.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { isExerciseSheet } from "../lib/method/exercises";

const doc = (title: string, type = "serie") => ({ type, title, path: `series/${title.replace(/\s+/g, "_")}.pdf` });
const STATEMENTS = "Exercice 1 : énoncé.\nExercice 2 : autre énoncé.";
const EXAM = `Examen final – Physique générale\nDurée : 3 heures\nNom / Prénom / SCIPER :\n${STATEMENTS}`;

test("« code + année » sans numéro ni mot de série = annale (en-tête d'examen ou texte sans en-tête)", () => {
  for (const t of ["phys-201a-2016", "PHYS-201a 2022", "CS-202 2023", "MATH101_2021", "phys114_2019", "ELM-114 2018"]) {
    assert.equal(isExerciseSheet(doc(t), EXAM), false, `${t} (en-tête d'examen)`);
    assert.equal(isExerciseSheet(doc(t, "exercise"), STATEMENTS), false, `${t} (sans en-tête)`);
    assert.equal(isExerciseSheet(doc(t), ""), false, `${t} (sans texte)`);
  }
});

test("l'en-tête prime : « code + année » dont le texte est une série numérotée reste une série", () => {
  assert.equal(isExerciseSheet(doc("phys-201a-2016"), `Série 5 – Mécanique\n${STATEMENTS}`), true);
  assert.equal(isExerciseSheet(doc("CS-202 2023"), `Exercise sheet 3\n${STATEMENTS}`), true);
  assert.equal(isExerciseSheet(doc("CS-202 2023"), `Exam – Exercise sheet 3\nDuration: 2 hours\n${STATEMENTS}`), false);
});

test("noms à ne pas casser : numéro de série, mot de série, suffixe, « type examen »", () => {
  for (const t of ["serie-3-2024", "Serie 12 2024", "MATH-203 sheet 5 2023", "phys114-2024-s3", "serie-examen", "exam-style exercises", "Série 7 (type examen)",
    "week-12-2024", "lecture 05 2024", "Problem set 4 2023", "CS-202 TD 3 2023"]) {
    assert.equal(isExerciseSheet(doc(t), STATEMENTS), true, t);
  }
});

// Relecture 2 du 24/12 (#118) : des séries hebdomadaires nommées <lettres>-<NN>-<année> sortaient des séries (annale par défaut).
test("séries hebdomadaires « lettres-NN-année » : des séries avec ET sans en-tête, ana-03-2024 selon son en-tête", () => {
  const withHeader: Array<[string, string]> = [
    ["hw-12-2024", "Homework 12"], ["ex-05-2023", "Exercices semaine 5"], ["pset-3-2024", "Problem set 3"],
    ["devoir-4-2023", "Devoir 4"], ["ana-03-2024", "Analyse III — semaine 3"], ["cs-202-2023", "Série 7"],
    ["asg-02-2024", "Assignment 2"], ["blt-06-2022", "Übungsblatt 6"], ["wk-09-2024", "Week 9 exercises"],
  ];
  for (const [name, header] of withHeader) for (const type of ["serie", "exercise"]) {
    assert.equal(isExerciseSheet(doc(name, type), `${header}\n${STATEMENTS}`), true, `${name} / ${header} (${type})`);
  }
  for (const name of ["hw-12-2024", "ex-05-2023", "pset-3-2024", "devoir-4-2023", "hwk-07-2024", "tuto-02-2023", "set-08-2024"]) {
    for (const type of ["serie", "exercise"]) assert.equal(isExerciseSheet(doc(name, type), STATEMENTS), true, `${name} sans en-tête (${type})`);
  }
  // Choix assumé : « code + année » sans en-tête de série = annale.
  assert.equal(isExerciseSheet(doc("ana-03-2024"), STATEMENTS), false, "ana-03-2024 sans en-tête");
  assert.equal(isExerciseSheet(doc("ana-03-2024", "exercise"), STATEMENTS), false);
  // Les annales restent des annales, même avec « Exercice 1 » (un énoncé) ou « semaine » dans le corps.
  for (const y of [2016, 2019, 2022]) assert.equal(isExerciseSheet(doc(`phys-201a-${y}`), EXAM), false, `phys-201a-${y}`);
  assert.equal(isExerciseSheet(doc("phys-201a-2017"), `Examen de physique – semaine d'examen 3\n${STATEMENTS}`), false);
});

test("un corrigé reste un corrigé, un type non-série reste ce qu'il est", () => {
  assert.equal(isExerciseSheet(doc("phys-201a-2016-solution"), EXAM), false);
  assert.equal(isExerciseSheet(doc("phys-201a-2016", "course_pdf"), STATEMENTS), false);
});
