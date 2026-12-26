/**
 * LA CATÉGORIE DEVINÉE D'UN PDF (lib/source-category) — module pur, partagé par le dossier lu dans le navigateur et
 * par l'envoi en ligne de commande : d'après le nom, puis le dossier. Noms de fichiers inventés.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { SOURCE_CATEGORIES } from "../lib/course-source";
import { examKind } from "../lib/exam-names";
import { GUESSED_CATEGORIES, guessCategory } from "../lib/source-category";

const CASES: Array<[string, string]> = [
  // Un sujet d'examen rangé avec les séries est une annale, même quand le nom du cours est collé au mot.
  ["series/OrgaMachinesMidterm2024.pdf", "past_exam"],
  ["series/OrgaMachinesFinal2025.pdf", "past_exam"],
  ["A imprimer/OrgaMachinesMidterm2024.pdf", "past_exam"],
  ["midterms/2022.pdf", "past_exam"],
  // annales/ : tout y est une annale, nom compris ou non.
  ["annales/sujet-A.pdf", "past_exam"],
  ["annales/ArchI/Solutions/Final 2021 solution.pdf", "past_exam"],
  // Le dossier décide quand le nom ne dit rien.
  ["series/2024-2025/Exercises 5/Caches_Solutions.pdf", "exercises"],
  ["series/_ORG_200__Exercise_Book.pdf", "exercises"],
  ["cours/2025-2026/0. Introduction.pdf", "lecture"],
  ["cours/4e. Parallélisme (solutions).pdf", "lecture"],
  ["Semestre 1/Séries/feuille-3.pdf", "exercises"],
  // Dossiers emboîtés : le plus proche du fichier dit ce que c'est, sauf annales/ qui vaut à tout niveau.
  ["cours/2025-2026/Séries/feuille-3.pdf", "exercises"],
  ["series/semaine 2/cours/rappel.pdf", "lecture"],
  ["annales/2023/series/sujet-A.pdf", "past_exam"],
  // Hors des dossiers habituels : le nom, sinon « notes » (jamais compté comme cours, série ou annale par erreur).
  ["ressources/slides-semaine-2.pdf", "lecture"],
  ["ressources/exercise-sheet-2.pdf", "exercises"],
  ["ressources/livres/Manuel.pdf", "notes"],
  ["ressources/carte de référence.pdf", "notes"],
  ["enonce.pdf", "notes"],
  // Les fiches de l'étudiant ne sont pas des sujets, même nommées d'après l'examen.
  ["fiches/fiche-final-2024.pdf", "notes"],
  ["notes/A-REVOIR-AVANT-EXAM.pdf", "notes"],
];

test("catégorie devinée : le nom d'un sujet d'abord, puis le dossier, sinon « notes »", () => {
  assert.deepEqual(CASES.map(([p]) => [p, guessCategory(p)]), CASES);
});

test("un nom décomposé (macOS) ou un chemin Windows donne la même catégorie", () => {
  assert.equal(guessCategory("Semestre 1/Séries/feuille-3.pdf".normalize("NFD")), "exercises");
  assert.equal(guessCategory("series\\OrgaMachinesMidterm2024.pdf"), "past_exam");
});

test("les catégories devinées sont celles du dépôt (/api/sources/add)", () => {
  assert.deepEqual(GUESSED_CATEGORIES.filter((c) => !(SOURCE_CATEGORIES as readonly string[]).includes(c)), []);
});

test("un PDF rangé avec les séries est une annale pour l'envoi SI ET SEULEMENT SI l'ingestion en fait un midterm ou un final", () => {
  const NAMES: Array<[string, "midterm" | "final" | null]> = [
    ["OrgaMachinesMidterm2024.pdf", "midterm"], ["OrgaMachinesFinal2024.pdf", "final"], ["ORGMidterm2023.pdf", "midterm"], ["2024FinalExam.pdf", "final"],
    ["Midterm 2022 solutions.pdf", "midterm"], ["Final_2021.pdf", "final"], ["Examen 2020.pdf", "final"],
    ["Feuille_ISA.pdf", null], ["Serie 4.pdf", null], ["Livre_exercices.pdf", null], ["ProjetFinal.pdf", null], ["Caches_Solutions.pdf", null],
  ];
  const seen = NAMES.map(([n]) => [n, examKind(`series/${n}`)]);
  assert.deepEqual(seen, NAMES);
  assert.deepEqual(NAMES.map(([n]) => [n, guessCategory(`series/${n}`)]), NAMES.map(([n, kind]) => [n, kind ? "past_exam" : "exercises"]));
});
